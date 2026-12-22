importScripts('../shared/constants.js', '../shared/md5.js', '../shared/audio-utils.js', '../shared/context-booster.js');

(function () {
  'use strict';

  const {
    STORAGE_KEY,
    NATIVE_HOST_NAME,
    DEFAULT_SETTINGS,
    LIVE_LATENCY_PRESETS,
    ASR_ENGINE,
    MSG,
    deepMerge,
    extractWbiKey,
    signWbiParams,
    encodeWav16kMono,
    arrayBufferToBase64,
    base64ToUint8Array,
    cleanAsrRawText,
    isHallucinationText,
    collapseRepetitions,
  } = globalThis.BiliSub;

  // WBI key cache (refresh every 30 min)
  let wbiCache = { imgKey: '', subKey: '', fetchedAt: 0 };

  // Lightweight translation LRU cache
  const translateCache = new Map();
  const MAX_TRANSLATE_CACHE = 400;

  // Active tab-capture session state
  let tabCaptureState = { active: false, tabId: null, dynamicPrompt: '', partialInFlight: 0 };

  function cleanAsrOutput(text) {
    return collapseRepetitions(cleanAsrRawText(text));
  }

  function isLikelyHallucination(text) {
    return isHallucinationText(text);
  }

  async function getSettings() {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    return deepMerge(DEFAULT_SETTINGS, stored[STORAGE_KEY] || {});
  }

  async function getWbiKeys() {
    const now = Date.now();
    if (wbiCache.imgKey && wbiCache.subKey && now - wbiCache.fetchedAt < 30 * 60 * 1000) {
      return wbiCache;
    }
    const resp = await fetch('https://api.bilibili.com/x/web-interface/nav', {
      credentials: 'include',
    });
    if (!resp.ok) throw new Error(`获取 WBI 密钥失败 (${resp.status})`);
    const json = await resp.json();
    const wbiImg = json && json.data && json.data.wbi_img;
    if (!wbiImg || !wbiImg.img_url || !wbiImg.sub_url) {
      throw new Error('WBI 密钥字段缺失');
    }
    wbiCache = {
      imgKey: extractWbiKey(wbiImg.img_url),
      subKey: extractWbiKey(wbiImg.sub_url),
      fetchedAt: now,
    };
    return wbiCache;
  }

  async function resolveCidIfNeeded({ bvid, aid, cid, p = 1 }) {
    if (cid) return { bvid, aid, cid };
    if (!bvid && !aid) return { bvid, aid, cid: '' };
    const q = bvid ? `bvid=${encodeURIComponent(bvid)}` : `aid=${encodeURIComponent(aid)}`;
    const resp = await fetch(`https://api.bilibili.com/x/web-interface/view?${q}`, {
      credentials: 'include',
    });
    if (!resp.ok) return { bvid, aid, cid: '' };
    const json = await resp.json();
    if (json && json.code === 0 && json.data) {
      const d = json.data;
      const pages = Array.isArray(d.pages) ? d.pages : [];
      const pageObj = pages.find((pg) => Number(pg.page) === Number(p)) || pages[Math.max(0, Number(p) - 1)] || pages[0];
      return {
        bvid: d.bvid || bvid,
        aid: d.aid ? String(d.aid) : aid,
        cid: String((pageObj && pageObj.cid) || d.cid || ''),
        title: d.title || '',
      };
    }
    return { bvid, aid, cid: '' };
  }

  async function fetchBilibiliSubtitleList(meta) {
    const resolved = await resolveCidIfNeeded(meta || {});
    if (!resolved.cid) {
      return { ok: false, error: '无法解析视频 CID', subtitles: [], meta: resolved };
    }

    const params = { cid: resolved.cid };
    if (resolved.bvid) params.bvid = resolved.bvid;
    else if (resolved.aid) params.aid = resolved.aid;

    // 优先使用 WBI 签名接口 /x/player/wbi/v2
    try {
      const { imgKey, subKey } = await getWbiKeys();
      const signedQuery = signWbiParams(params, imgKey, subKey);
      const resp = await fetch(`https://api.bilibili.com/x/player/wbi/v2?${signedQuery}`, {
        credentials: 'include',
      });
      if (resp.ok) {
        const json = await resp.json();
        if (json && json.code === 0 && json.data) {
          const subtitles = (json.data.subtitle && json.data.subtitle.subtitles) || [];
          const needLogin = Boolean(json.data.need_login_subtitle);
          return { ok: true, subtitles, needLogin, meta: resolved };
        }
      }
    } catch (_) {
      // fallback below
    }

    // 兜底：无 WBI 签名老接口
    const fallbackQuery = new URLSearchParams(params).toString();
    const resp2 = await fetch(`https://api.bilibili.com/x/player/v2?${fallbackQuery}`, {
      credentials: 'include',
    });
    if (!resp2.ok) {
      return { ok: false, error: `B 站字幕接口 HTTP ${resp2.status}`, subtitles: [], meta: resolved };
    }
    const json2 = await resp2.json();
    if (json2 && json2.code === 0 && json2.data) {
      const subtitles = (json2.data.subtitle && json2.data.subtitle.subtitles) || [];
      const needLogin = Boolean(json2.data.need_login_subtitle);
      return { ok: true, subtitles, needLogin, meta: resolved };
    }
    return {
      ok: false,
      error: (json2 && json2.message) || '获取 B 站字幕失败',
      subtitles: [],
      meta: resolved,
    };
  }

  async function fetchSubtitleJson(url) {
    if (!url) return { ok: false, error: '字幕链接为空' };
    let normalized = String(url).trim();
    if (normalized.startsWith('//')) normalized = 'https:' + normalized;
    if (normalized.startsWith('http://')) normalized = 'https://' + normalized.slice('http://'.length);

    const resp = await fetch(normalized);
    if (!resp.ok) {
      return { ok: false, error: `下载字幕 JSON 失败 (${resp.status})` };
    }
    const json = await resp.json();
    return { ok: true, data: json };
  }

  async function transcribeWavWithOpenAiCompat(wavBase64, asrConfig) {
    let apiUrl = String(asrConfig.apiUrl || '').trim();
    if (!apiUrl) throw new Error('请先配置本地 Whisper Server 或语音识别 API 地址');

    const bytes = base64ToUint8Array(wavBase64);
    const blob = new Blob([bytes], { type: 'audio/wav' });
    const form = new FormData();

    const lowerUrl = apiUrl.toLowerCase();
    const isWhisperCpp = lowerUrl.endsWith('/inference') || lowerUrl.includes('/inference?');
    const isAsrWebservice = /\/asr(\?|$)/i.test(lowerUrl);

    if (isAsrWebservice) {
      // onerahmet/openai-whisper-asr-webservice 协议 (/asr?output=json&language=zh)
      form.append('audio_file', blob, 'chunk.wav');
      const u = new URL(apiUrl);
      if (!u.searchParams.has('output')) u.searchParams.set('output', 'json');
      if (asrConfig.language && asrConfig.language !== 'auto' && !u.searchParams.has('language')) {
        u.searchParams.set('language', asrConfig.language);
      }
      if (asrConfig.prompt && !u.searchParams.has('initial_prompt')) {
        u.searchParams.set('initial_prompt', asrConfig.prompt);
      }
      apiUrl = u.toString();
    } else if (isWhisperCpp) {
      // whisper.cpp server 协议 (/inference)
      form.append('file', blob, 'chunk.wav');
      form.append('temperature', '0.0');
      form.append('response_format', 'json');
      if (asrConfig.language && asrConfig.language !== 'auto') {
        form.append('language', asrConfig.language);
      }
      if (asrConfig.prompt && asrConfig.prompt.trim()) {
        form.append('prompt', asrConfig.prompt.trim());
      }
    } else {
      // 标准 OpenAI / faster-whisper-server / Speaches / Groq / SiliconFlow 协议 (/v1/audio/transcriptions)
      form.append('file', blob, 'chunk.wav');
      form.append('model', asrConfig.model || 'whisper-1');
      if (asrConfig.language && asrConfig.language !== 'auto') {
        form.append('language', asrConfig.language);
      }
      if (asrConfig.prompt && asrConfig.prompt.trim()) {
        form.append('prompt', asrConfig.prompt.trim());
      }
      form.append('response_format', 'json');
      if (parseLocalhostTarget(apiUrl)) {
        if (asrConfig.isPartial) form.append('is_partial', '1');
        form.append('speaker_diarization', asrConfig.speakerDiarization === false ? '0' : '1');
      }
    }

    const headers = {};
    if (asrConfig.apiKey && asrConfig.apiKey.trim()) {
      headers.Authorization = `Bearer ${asrConfig.apiKey.trim()}`;
    }

    const controller = new AbortController();
    const reqTimeoutMs = Number(asrConfig.timeoutMs) > 0 ? Number(asrConfig.timeoutMs) : 9500;
    const timeoutId = setTimeout(() => controller.abort(), reqTimeoutMs);
    let resp;
    try {
      resp = await fetch(apiUrl, {
        method: 'POST',
        headers,
        body: form,
        signal: controller.signal,
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('本地/远端 Whisper Server 响应超时 (>15s)');
      }
      throw new Error(`无法连接 Whisper Server (${apiUrl})，请确认本地服务已启动`);
    } finally {
      clearTimeout(timeoutId);
    }

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Whisper 接口返回 ${resp.status}: ${errText.slice(0, 160)}`);
    }

    const contentType = resp.headers.get('content-type') || '';
    let text = '';
    let speakerId = 0;
    let speakerChanged = false;
    let parsedSegments = null;
    if (contentType.includes('application/json')) {
      const json = await resp.json();
      speakerId = Number(json.speaker_id || 0);
      speakerChanged = Boolean(json.speaker_changed);
      if (Array.isArray(json.segments) && json.segments.length > 1 && json.segments[0] && 'speaker_id' in json.segments[0]) {
        const cleanedSegs = [];
        for (const seg of json.segments) {
          const segText = cleanAsrOutput(seg.text || '');
          if (segText && !isLikelyHallucination(segText)) {
            cleanedSegs.push({
              primary: segText,
              speakerId: Number(seg.speaker_id || 0),
              speakerChanged: Boolean(seg.speaker_changed),
            });
          }
        }
        if (cleanedSegs.length > 0) {
          parsedSegments = cleanedSegs;
          text = cleanedSegs[0].primary;
          speakerId = cleanedSegs[0].speakerId;
          speakerChanged = cleanedSegs[0].speakerChanged;
        }
      } else {
        text = String(json.text || (Array.isArray(json.segments) ? json.segments.map((s) => s.text || '').join('') : '') || '');
      }
    } else {
      text = String(await resp.text());
    }

    if (!parsedSegments) {
      text = cleanAsrOutput(text);
      if (isLikelyHallucination(text)) {
        return { primary: '', secondary: '', speakerId: 0, speakerChanged: false };
      }
    }
    return {
      primary: text,
      secondary: '',
      speakerId,
      speakerChanged,
      ...(parsedSegments ? { segments: parsedSegments } : {}),
    };
  }

  function parseLocalhostTarget(apiUrl) {
    try {
      const u = new URL(String(apiUrl || '').trim());
      if (u.protocol !== 'http:') return null;
      const host = u.hostname.toLowerCase();
      if (host !== '127.0.0.1' && host !== 'localhost') return null;
      const port = Number(u.port || 80);
      return { host: '127.0.0.1', port };
    } catch (_) {
      return null;
    }
  }

  async function probeLocalHealth(host, port) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 900);
    try {
      const resp = await fetch(`http://${host}:${port}/health`, { signal: controller.signal });
      if (!resp.ok) return null;
      return await resp.json().catch(() => ({ status: 'ok' }));
    } catch (_) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function sendNativeMessageAsync(payload) {
    return new Promise((resolve) => {
      if (!chrome.runtime || typeof chrome.runtime.sendNativeMessage !== 'function') {
        resolve({ ok: false, notInstalled: true, error: '当前浏览器不支持 Native Messaging' });
        return;
      }
      chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, payload, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({
            ok: false,
            notInstalled: true,
            error: chrome.runtime.lastError.message || '未安装本地自动拉起宿主',
          });
        } else {
          resolve(resp || { ok: false, error: '本地宿主无响应' });
        }
      });
    });
  }

  async function ensureLocalWhisperServer(overrideConfig) {
    const settings = await getSettings();
    const asrConfig = deepMerge(settings.asr, overrideConfig || {});
    const target = parseLocalhostTarget(asrConfig.apiUrl);
    if (!target) {
      return { ok: true, skipped: true };
    }

    const rawModel = String(asrConfig.model || '').trim();
    const wantSenseVoice =
      asrConfig.preset === 'local_sensevoice' || /sense[-_]?voice/i.test(rawModel);
    const localModel = wantSenseVoice ? 'sensevoice' : !rawModel || rawModel === 'whisper-1' ? 'small' : rawModel;
    const wantEngine = wantSenseVoice ? 'sensevoice' : 'whisper';

    const health = await probeLocalHealth(target.host, target.port);
    const wantSpeaker = asrConfig.speakerDiarization !== false;
    if (health) {
      const runningEngine = String(health.engine || 'whisper').toLowerCase();
      if (runningEngine === wantEngine && (!wantSpeaker || health.speaker_diarization === true)) {
        return { ok: true, alreadyRunning: true, port: target.port, engine: runningEngine };
      }
    }

    const nativeRes = await sendNativeMessageAsync({
      action: 'ensure_running',
      host: target.host,
      port: target.port,
      model: localModel,
      device: 'auto',
      lang: asrConfig.language || 'zh',
      speakerDiarization: wantSpeaker,
    });

    if (nativeRes && nativeRes.ok) {
      return nativeRes;
    }

    return {
      ok: false,
      notInstalled: Boolean(nativeRes && nativeRes.notInstalled),
      error:
        nativeRes && nativeRes.notInstalled
          ? '本地 Whisper Server 未启动。可双击 server/install_native_host.bat 启用自动拉起，或双击 server/start_whisper_server.bat 手动启动'
          : (nativeRes && nativeRes.error) || '自动启动本地 Whisper Server 失败',
    };
  }

  async function testAsrConnection(overrideConfig) {
    const start = Date.now();
    // 若指向本地服务且尚未启动，先尝试通过 Native Host 自动拉起
    const ensureRes = await ensureLocalWhisperServer(overrideConfig);
    if (!ensureRes.ok && !ensureRes.skipped && !ensureRes.notInstalled) {
      throw new Error(ensureRes.error);
    }
    // 构造 0.4 秒 16kHz 极小测试 WAV，直接向目标 Whisper / Gemini 发送真实探活请求
    const sampleCount = 6400;
    const silentSamples = new Float32Array(sampleCount);
    const wavBuf = encodeWav16kMono(silentSamples, 16000);
    const wavBase64 = arrayBufferToBase64(wavBuf);
    await handleAsrTranscribe(wavBase64, overrideConfig);
    return {
      ok: true,
      latencyMs: Date.now() - start,
      autoStarted: Boolean(ensureRes.started),
    };
  }

  async function transcribeWavWithGemini(wavBase64, asrConfig) {
    const apiKey = String(asrConfig.apiKey || '').trim();
    if (!apiKey) throw new Error('请先在设置中填写 Gemini API Key');

    const baseUrl = String(asrConfig.apiUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
    const model = String(asrConfig.model || 'gemini-2.5-flash').trim();
    const endpoint = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const langHint =
      asrConfig.language && asrConfig.language !== 'auto'
        ? `音频主要语言为 ${asrConfig.language}。`
        : '自动识别音频语言。';

    const wantBilingual = Boolean(asrConfig.geminiBilingual);
    const targetLang = asrConfig.geminiTargetLang || '中文';

    const prompt = wantBilingual
      ? `请精确转写这段视频音频中的人声对话，并将其自然翻译为${targetLang}。${langHint}如果音频中没有人声或只有背景音乐/噪音，返回 {"primary":"","secondary":""}。只输出严格 JSON，格式为 {"primary":"原文转写","secondary":"译文"}，不要包含 Markdown 代码块或任何额外解释。`
      : `请精确转写这段视频音频中的人声对话。${langHint}如果音频中没有人声或只有背景音乐/噪音，返回空字符串。只输出纯转写文本，不要任何解释。`;

    const body = {
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: 'audio/wav',
                data: wavBase64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 256,
        ...(wantBilingual ? { responseMimeType: 'application/json' } : {}),
      },
    };

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Gemini API 返回 ${resp.status}: ${errText.slice(0, 160)}`);
    }

    const json = await resp.json();
    const rawText =
      (json.candidates &&
        json.candidates[0] &&
        json.candidates[0].content &&
        Array.isArray(json.candidates[0].content.parts) &&
        json.candidates[0].content.parts.map((p) => p.text || '').join('')) ||
      '';

    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    if (!cleaned) return { primary: '', secondary: '' };

    if (wantBilingual) {
      try {
        const parsed = JSON.parse(cleaned);
        const primary = String(parsed.primary || '').trim();
        const secondary = String(parsed.secondary || '').trim();
        if (isLikelyHallucination(primary)) return { primary: '', secondary: '' };
        return { primary, secondary: secondary === primary ? '' : secondary };
      } catch (_) {
        if (isLikelyHallucination(cleaned)) return { primary: '', secondary: '' };
        return { primary: cleaned, secondary: '' };
      }
    }

    if (isLikelyHallucination(cleaned)) return { primary: '', secondary: '' };
    return { primary: cleaned, secondary: '' };
  }

  async function handleAsrTranscribe(wavBase64, overrideConfig) {
    const settings = await getSettings();
    const asrConfig = deepMerge(settings.asr, overrideConfig || {});
    if (asrConfig.engine === ASR_ENGINE.GEMINI) {
      return transcribeWavWithGemini(wavBase64, asrConfig);
    }
    return transcribeWavWithOpenAiCompat(wavBase64, asrConfig);
  }

  /**
   * 自动解析极速小模型上下文纠错端点（自动复用现有云端 Key，无 Key 或本地模式自动跳过）
   */
  function resolveLlmRefineTarget(settings) {
    const asr = settings.asr || {};
    const cfg = asr.llmRefine || {};
    if (cfg.enabled === false) return null;

    if (cfg.provider === 'custom') {
      const url = String(cfg.apiUrl || '').trim();
      const key = String(cfg.apiKey || '').trim();
      if (!url || !key) return null;
      return {
        kind: 'openai_compat',
        apiUrl: url,
        apiKey: key,
        model: String(cfg.model || 'gpt-4o-mini').trim(),
      };
    }

    const asrKey = String(asr.apiKey || '').trim();
    const asrUrl = String(asr.apiUrl || '').trim().toLowerCase();
    const preset = String(asr.preset || '');

    if (asrKey) {
      if (preset === 'groq' || asrUrl.includes('groq.com') || asrKey.startsWith('gsk_')) {
        return {
          kind: 'openai_compat',
          apiUrl: 'https://api.groq.com/openai/v1/chat/completions',
          apiKey: asrKey,
          model: 'llama-3.1-8b-instant',
        };
      }
      if (preset === 'siliconflow' || asrUrl.includes('siliconflow.cn')) {
        return {
          kind: 'openai_compat',
          apiUrl: 'https://api.siliconflow.cn/v1/chat/completions',
          apiKey: asrKey,
          model: 'Qwen/Qwen2.5-7B-Instruct',
        };
      }
      if (asr.engine === ASR_ENGINE.GEMINI || preset === 'gemini') {
        const base = String(asr.apiUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
        return {
          kind: 'gemini',
          apiUrl: base,
          apiKey: asrKey,
          model: 'gemini-2.5-flash-lite',
        };
      }
      if (preset === 'openai' || asrUrl.includes('api.openai.com')) {
        return {
          kind: 'openai_compat',
          apiUrl: 'https://api.openai.com/v1/chat/completions',
          apiKey: asrKey,
          model: 'gpt-4o-mini',
        };
      }
    }

    // 兜底：若翻译模块已配置 OpenAI 兼容 API Key，也可复用
    const tr = settings.translate || {};
    if (tr.provider === 'openai_compat' && tr.apiKey && tr.apiUrl) {
      return {
        kind: 'openai_compat',
        apiUrl: String(tr.apiUrl).trim(),
        apiKey: String(tr.apiKey).trim(),
        model: String(tr.model || 'gpt-4o-mini').trim(),
      };
    }

    return null;
  }

  function sanitizeRefinedSubtitle(original, candidate) {
    const orig = String(original || '').trim();
    let cand = String(candidate || '')
      .replace(/^```[\s\S]*?\n|```$/g, '')
      .replace(/^(?:修正后|校对后|纠错后|结果|字幕)[：:]\s*/i, '')
      .replace(/^["“「『]+|["”」』]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cand) return orig;
    if (cand.includes('\n')) cand = cand.split('\n')[0].trim();
    // 防止模型输出对话腔、解释或胡乱扩写
    if (/^(抱歉|好的|当然|以下是|无法|对不起|原句|这句话)/.test(cand)) return orig;
    if (cand.length > Math.max(orig.length * 1.65 + 8, orig.length + 14)) return orig;
    if (cand.length < Math.max(1, Math.floor(orig.length * 0.45))) return orig;
    return cand;
  }

  async function refineSubtitleText({ text, prevSentence = '', categoryName = '', hotwords = [] }) {
    const orig = String(text || '').trim();
    if (!orig || orig.length < 4) return { refined: orig, changed: false, skipped: true };

    const settings = await getSettings();
    const target = resolveLlmRefineTarget(settings);
    if (!target) return { refined: orig, changed: false, skipped: true };

    const sysPrompt =
      '你是实时字幕极速校对员。根据场景、热词表和上一句语境，仅修正当前字幕的同音错字、专有名词拼写和标点。严禁增删语义、严禁扩写或解释、严禁输出任何前缀。若原句准确则原样返回。';
    const ctxLines = [];
    if (categoryName) ctxLines.push(`场景：${categoryName}`);
    if (Array.isArray(hotwords) && hotwords.length > 0) {
      ctxLines.push(`热词：${hotwords.slice(0, 18).join('、')}`);
    }
    if (prevSentence) ctxLines.push(`上一句：${String(prevSentence).slice(-48)}`);
    ctxLines.push(`当前字幕：${orig}`);
    const userMsg = ctxLines.join('\n');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2600);

    try {
      let rawOut = '';
      if (target.kind === 'gemini') {
        const endpoint = `${target.apiUrl}/models/${encodeURIComponent(target.model)}:generateContent?key=${encodeURIComponent(
          target.apiKey
        )}`;
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: sysPrompt }] },
            contents: [{ parts: [{ text: userMsg }] }],
            generationConfig: { temperature: 0.0, maxOutputTokens: 128 },
          }),
        });
        if (!resp.ok) return { refined: orig, changed: false };
        const json = await resp.json();
        rawOut =
          (json.candidates?.[0]?.content?.parts || [])
            .map((p) => p.text || '')
            .join('') || '';
      } else {
        const resp = await fetch(target.apiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${target.apiKey}`,
          },
          signal: controller.signal,
          body: JSON.stringify({
            model: target.model,
            temperature: 0.0,
            max_tokens: 128,
            messages: [
              { role: 'system', content: sysPrompt },
              { role: 'user', content: userMsg },
            ],
          }),
        });
        if (!resp.ok) return { refined: orig, changed: false };
        const json = await resp.json();
        rawOut = String(json?.choices?.[0]?.message?.content || '');
      }

      const refined = sanitizeRefinedSubtitle(orig, rawOut);
      return { refined, changed: refined !== orig };
    } catch (_) {
      return { refined: orig, changed: false };
    } finally {
      clearTimeout(timer);
    }
  }

  async function translateText(text, overrideConfig) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return '';

    const settings = await getSettings();
    const tr = deepMerge(settings.translate, overrideConfig || {});
    const targetLang = tr.targetLang || 'zh-CN';
    const cacheKey = `${tr.provider}|${targetLang}|${trimmed}`;
    if (translateCache.has(cacheKey)) {
      return translateCache.get(cacheKey);
    }

    let result = '';
    if (tr.provider === 'openai_compat' && tr.apiKey && tr.apiUrl) {
      const resp = await fetch(tr.apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tr.apiKey.trim()}`,
        },
        body: JSON.stringify({
          model: tr.model || 'gpt-4o-mini',
          temperature: 0.1,
          messages: [
            {
              role: 'system',
              content: `You are a concise subtitle translator. Translate the user subtitle line into ${targetLang}. Output ONLY the translated text.`,
            },
            { role: 'user', content: trimmed },
          ],
        }),
      });
      if (resp.ok) {
        const json = await resp.json();
        result = String(json?.choices?.[0]?.message?.content || '').trim();
      }
    } else {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
        targetLang
      )}&dt=t&q=${encodeURIComponent(trimmed)}`;
      const resp = await fetch(url);
      if (resp.ok) {
        const json = await resp.json();
        if (Array.isArray(json) && Array.isArray(json[0])) {
          result = json[0].map((seg) => (Array.isArray(seg) ? seg[0] : '')).join('').trim();
        }
      }
    }

    if (result) {
      if (translateCache.size >= MAX_TRANSLATE_CACHE) {
        const firstKey = translateCache.keys().next().value;
        translateCache.delete(firstKey);
      }
      translateCache.set(cacheKey, result);
    }
    return result;
  }

  // Offscreen Document 管理（MV3 tabCapture 音频兜底捕获）
  async function ensureOffscreenDocument() {
    const offscreenUrl = chrome.runtime.getURL('src/offscreen/offscreen.html');
    if (chrome.runtime.getContexts) {
      const existing = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [offscreenUrl],
      });
      if (existing.length > 0) return;
    }
    await chrome.offscreen.createDocument({
      url: 'src/offscreen/offscreen.html',
      reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK'],
      justification: '捕获当前 B 站标签页音频用于实时语音识别，并同步回放音频避免静音。',
    });
  }

  async function startTabCaptureAsr(tabId, isLive = false) {
    if (!tabId) throw new Error('无效的标签页 ID');
    await stopTabCaptureAsr();

    const settings = await getSettings();
    // 若使用本地 Whisper Server 且尚未启动，自动拉起
    await ensureLocalWhisperServer(settings.asr).catch(() => {});

    let effectiveAsr = Object.assign({}, settings.asr);
    const presetKey = settings.liveSubtitle?.latencyPreset || 'ultra_fast';
    const preset = LIVE_LATENCY_PRESETS[presetKey] || LIVE_LATENCY_PRESETS.ultra_fast;
    const isLocal = Boolean(parseLocalhostTarget(effectiveAsr.apiUrl));
    const isLocalSenseVoice =
      isLocal && (effectiveAsr.preset === 'local_sensevoice' || /sense[-_]?voice/i.test(effectiveAsr.model || ''));
    const enablePartial = settings.liveSubtitle?.partialPreview !== false && (!isLocal || isLocalSenseVoice);
    effectiveAsr = Object.assign(effectiveAsr, {
      chunkMinSec: preset.chunkMinSec,
      chunkMaxSec: preset.chunkMaxSec,
      silenceMs: preset.silenceMs,
      overlapMs: preset.overlapMs ?? 260,
      preRollMs: preset.preRollMs ?? 180,
      partialMinMs: enablePartial ? preset.partialMinMs || 0 : 0,
      partialIntervalMs: enablePartial ? preset.partialIntervalMs || 0 : 0,
    });

    const streamId = await new Promise((resolve, reject) => {
      chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (id) => {
        if (chrome.runtime.lastError || !id) {
          reject(new Error(chrome.runtime.lastError?.message || '获取标签页音频权限失败'));
        } else {
          resolve(id);
        }
      });
    });

    await ensureOffscreenDocument();
    const res = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: MSG.OFFSCREEN_START_CAPTURE,
      payload: {
        streamId,
        tabId,
        asrConfig: effectiveAsr,
        silentWatch: Boolean(settings.liveSubtitle?.silentWatch),
      },
    });

    if (!res || !res.ok) {
      throw new Error((res && res.error) || '启动 Offscreen 捕获失败');
    }

    tabCaptureState = { active: true, tabId, dynamicPrompt: tabCaptureState.dynamicPrompt || '', partialInFlight: 0 };
    chrome.tabs
      .sendMessage(tabId, {
        type: MSG.ASR_STATUS_UPDATE,
        payload: { running: true, mode: 'tab_capture', message: isLive ? '直播间标签页实时字幕已启动…' : '标签页音频实时识别中…' },
      })
      .catch(() => {});

    return { ok: true };
  }

  async function stopTabCaptureAsr() {
    const prevTabId = tabCaptureState.tabId;
    tabCaptureState = { active: false, tabId: null, dynamicPrompt: '', partialInFlight: 0 };
    try {
      await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: MSG.OFFSCREEN_STOP_CAPTURE,
      });
    } catch (_) {}

    if (prevTabId) {
      chrome.tabs
        .sendMessage(prevTabId, {
          type: MSG.ASR_STATUS_UPDATE,
          payload: { running: false, mode: null, message: '' },
        })
        .catch(() => {});
    }
    return { ok: true };
  }

  // 升级迁移到 v1.11.0：自动启用本地极速 SenseVoiceSmall（~100ms、0 网络延迟、免排队）并保持闪电超低延迟
  chrome.runtime.onInstalled.addListener(async () => {
    try {
      const data = await chrome.storage.local.get(STORAGE_KEY);
      const saved = data[STORAGE_KEY];
      if (!saved) return;
      let changed = false;
      if (!saved._migratedLocalSenseVoice111) {
        saved.asr = Object.assign({}, saved.asr || {}, {
          preset: 'local_sensevoice',
          engine: ASR_ENGINE.OPENAI_COMPAT,
          apiUrl: 'http://127.0.0.1:8000/v1/audio/transcriptions',
          model: 'sensevoice',
          language: (saved.asr && saved.asr.language) || 'zh',
        });
        saved.liveSubtitle = Object.assign({}, saved.liveSubtitle || {}, {
          latencyPreset: 'ultra_fast',
          partialPreview: true,
        });
        saved._migratedLocalSenseVoice111 = true;
        changed = true;
      }
      if (changed) {
        await chrome.storage.local.set({ [STORAGE_KEY]: saved });
      }
      // 重载扩展升级时，若后台运行的是不含声纹能力的旧版服务进程，自动停止以便下次拉起新版
      const curTarget = parseLocalhostTarget(saved.asr && saved.asr.apiUrl);
      if (curTarget) {
        const h = await probeLocalHealth(curTarget.host, curTarget.port);
        if (h && h.speaker_diarization !== true) {
          sendNativeMessageAsync({ action: 'stop_server' }).catch(() => {});
        }
      }
    } catch (_) {}
  });

  // 当标签页关闭时自动清理 tabCapture
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (tabCaptureState.active && tabCaptureState.tabId === tabId) {
      stopTabCaptureAsr();
    }
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === MSG.FETCH_BILIBILI_SUBTITLE_LIST) {
      fetchBilibiliSubtitleList(message.payload)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message, subtitles: [] }));
      return true;
    }

    if (message.type === MSG.FETCH_SUBTITLE_JSON) {
      fetchSubtitleJson(message.payload && message.payload.url)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (message.type === MSG.ASR_TRANSCRIBE_WAV) {
      handleAsrTranscribe(message.payload.wavBase64, message.payload.asrConfig)
        .then((result) => sendResponse({ ok: true, result }))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (message.type === MSG.TEST_ASR_CONNECTION) {
      testAsrConnection(message.payload && message.payload.asrConfig)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (message.type === MSG.ENSURE_LOCAL_WHISPER) {
      ensureLocalWhisperServer(message.payload && message.payload.asrConfig)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (message.type === MSG.STOP_LOCAL_WHISPER) {
      sendNativeMessageAsync({ action: 'stop_server' })
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (message.type === MSG.RESET_LOCAL_SPEAKERS) {
      getSettings()
        .then((settings) => {
          const target = parseLocalhostTarget(settings.asr && settings.asr.apiUrl);
          if (!target) return { ok: true, skipped: true };
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 600);
          return fetch(`http://${target.host}:${target.port}/reset_speakers`, {
            method: 'POST',
            signal: ctrl.signal,
          })
            .then(() => ({ ok: true }))
            .catch(() => ({ ok: false }))
            .finally(() => clearTimeout(t));
        })
        .then(sendResponse);
      return true;
    }

    if (message.type === MSG.SET_TAB_CAPTURE_SILENT) {
      chrome.runtime
        .sendMessage({
          target: 'offscreen',
          type: MSG.OFFSCREEN_SET_SILENT,
          payload: { silentWatch: Boolean(message.payload && message.payload.silentWatch) },
        })
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (message.type === MSG.TRANSLATE_TEXT) {
      translateText(message.payload.text, message.payload.translateConfig)
        .then((translated) => sendResponse({ ok: true, translated }))
        .catch((err) => sendResponse({ ok: false, error: err.message, translated: '' }));
      return true;
    }

    if (message.type === MSG.REFINE_SUBTITLE_TEXT) {
      refineSubtitleText(message.payload || {})
        .then((res) => sendResponse(Object.assign({ ok: true }, res)))
        .catch(() => sendResponse({ ok: false, refined: (message.payload && message.payload.text) || '', changed: false }));
      return true;
    }

    if (message.type === MSG.START_TAB_CAPTURE_ASR) {
      const tabId = (message.payload && message.payload.tabId) || (sender.tab && sender.tab.id);
      const isLive = Boolean(message.payload && message.payload.isLive);
      startTabCaptureAsr(tabId, isLive)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (message.type === MSG.OFFSCREEN_AUDIO_LEVEL) {
      const tabId = message.tabId || tabCaptureState.tabId;
      if (tabId) {
        chrome.tabs
          .sendMessage(tabId, {
            type: MSG.OFFSCREEN_AUDIO_LEVEL,
            payload: { level: message.level },
          })
          .catch(() => {});
      }
      return false;
    }

    if (message.type === MSG.STOP_TAB_CAPTURE_ASR) {
      stopTabCaptureAsr()
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (message.type === MSG.UPDATE_LIVE_CONTEXT_PROMPT) {
      if (message.payload && typeof message.payload.prompt === 'string') {
        tabCaptureState.dynamicPrompt = message.payload.prompt;
      }
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MSG.OFFSCREEN_AUDIO_CHUNK) {
      const tabId = message.tabId || tabCaptureState.tabId;
      const isPartial = Boolean(message.isPartial);
      if (isPartial) {
        if (tabCaptureState.partialInFlight >= 1) return false;
        tabCaptureState.partialInFlight += 1;
      }
      const overrideCfg = Object.assign(
        {},
        tabCaptureState.dynamicPrompt ? { prompt: tabCaptureState.dynamicPrompt } : {},
        isPartial ? { timeoutMs: 2600, isPartial: true } : { timeoutMs: 9000, isPartial: false }
      );
      handleAsrTranscribe(message.wavBase64, overrideCfg)
        .then((result) => {
          if (tabId && (result.primary || result.secondary || (result.segments && result.segments.length))) {
            chrome.tabs
              .sendMessage(tabId, {
                type: MSG.ASR_LIVE_RESULT,
                payload: {
                  primary: result.primary,
                  secondary: result.secondary,
                  speakerId: result.speakerId || 0,
                  speakerChanged: Boolean(result.speakerChanged),
                  segments: result.segments || null,
                  durationSec: message.durationSec,
                  utteranceId: message.utteranceId || 0,
                  isPartial,
                },
              })
              .catch(() => {});
          }
        })
        .catch((err) => {
          if (!isPartial && tabId) {
            chrome.tabs
              .sendMessage(tabId, {
                type: MSG.ASR_STATUS_UPDATE,
                payload: { running: true, mode: 'tab_capture', error: err.message },
              })
              .catch(() => {});
          }
        })
        .finally(() => {
          if (isPartial) {
            tabCaptureState.partialInFlight = Math.max(0, (tabCaptureState.partialInFlight || 1) - 1);
          }
        });
      return false;
    }

    if (message.type === MSG.OFFSCREEN_CAPTURE_ERROR) {
      const tabId = message.tabId || tabCaptureState.tabId;
      tabCaptureState = { active: false, tabId: null };
      if (tabId) {
        chrome.tabs
          .sendMessage(tabId, {
            type: MSG.ASR_STATUS_UPDATE,
            payload: { running: false, mode: null, error: message.error },
          })
          .catch(() => {});
      }
      return false;
    }

    return false;
  });
})();
