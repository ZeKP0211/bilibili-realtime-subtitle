(function () {
  'use strict';

  const BiliSub = globalThis.BiliSub;
  const isLivePage = location.hostname === 'live.bilibili.com';

  // all_frames 守卫：普通视频页仅顶层运行；直播页避免在无播放器的装饰 iframe 中重复挂载
  if (!isLivePage && window !== window.top) return;
  if (isLivePage) {
    const isRoomPath = /^\/(?:blanc\/)?\d+/.test(location.pathname);
    if (!isRoomPath) return;
    // 主题活动直播间外层壳页如果嵌套了 live.bilibili.com/blanc/ iframe，则交给内层真实播放页运行
    if (window === window.top && document.querySelector('iframe[src*="live.bilibili.com/blanc/"]')) {
      return;
    }
  }

  const {
    STORAGE_KEY,
    SOURCE_MODE,
    ASR_ENGINE,
    BILINGUAL_MODE,
    LIVE_LATENCY_PRESETS,
    ASR_PRESETS,
    DEFAULT_SETTINGS,
    MSG,
    deepMerge,
    normalizeTrackList,
    pickDefaultTracks,
    parseBilibiliSubtitleJson,
    findActiveCue,
    exportToSrt,
    exportToTxt,
    detectRoomCategory,
    LiveHotwordTracker,
    parseCustomDictionary,
    isHallucinationText,
    collapseRepetitions,
    dedupeOverlapText,
    shouldMergeSentenceFragments,
    joinSentenceFragments,
    buildSmartAsrPrompt,
    applyCategoryCorrections,
    PageAudioCapturer,
    SubtitleOverlayUI,
  } = BiliSub;

  const BRIDGE_SOURCE = 'bili-sub-bridge';
  const CONTENT_SOURCE = 'bili-sub-content';

  const state = {
    settings: deepMerge(DEFAULT_SETTINGS, {}),
    videoMeta: { bvid: '', aid: '', cid: '', title: '', p: 1, url: location.href },
    tracks: [],
    primaryTrackId: '',
    secondaryTrackId: '',
    primaryCues: [],
    secondaryCues: [],
    asrCues: [],
    activeSource: 'none', // 'bilibili' | 'asr' | 'none'
    needLoginSubtitle: false,
    lastError: '',
    asrRunning: false,
    asrCaptureMode: null, // 'video_capture' | 'web_speech' | 'tab_capture'
    asrEffectiveEngine: '',
    asrLivePrimary: '',
    asrLiveSecondary: '',
    asrLiveSpeakerId: 0,
    asrPrevPrimary: '',
    asrLastFinalPrimary: '',
    asrLastFinalSpeakerId: 0,
    asrLiveExpiresAt: 0,
    asrLastAcceptTs: 0,
    asrInFlightCount: 0,
    asrPartialInFlight: 0,
    asrLlmInFlight: 0,
    asrFinalUtteranceId: 0,
    liveTextTrackText: '',
    lastInterceptedCid: '',
    pendingFetchTimer: null,
    translateInFlightKey: '',
    translatedByCueKey: new Map(),
    detectedCategory: null,
    liveHotwords: [],
    videoSessionId: 1,
    lastKnownUrl: location.href,
  };

  const hotwordTracker = new LiveHotwordTracker({ windowSize: 150, minFreq: 2, maxHotwords: 12 });
  let chatHotwordObserver = null;
  let observedChatEl = null;

  function getParsedCustomDict() {
    return parseCustomDictionary(state.settings.asr?.customDictionary || '');
  }

  function refreshRoomContext() {
    state.detectedCategory = detectRoomCategory(state.videoMeta);
    const titleSeed = isLivePage
      ? state.videoMeta.title
      : [state.videoMeta.title, state.videoMeta.partTitle, state.videoMeta.tags].filter(Boolean).join(' ');
    hotwordTracker.setRoomTitle(titleSeed, state.videoMeta.anchorName, state.videoMeta.tags);
    // 普通视频页：从简介分段吸收高价值专有名词，辅助视频 ASR 识别
    if (!isLivePage && state.videoMeta.desc) {
      const descLines = String(state.videoMeta.desc)
        .split(/[\r\n。！？]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 4 && s.length <= 60)
        .slice(0, 6);
      for (const line of descLines) {
        hotwordTracker.ingestText(line);
      }
    }
    state.liveHotwords = hotwordTracker.getTopHotwords(12);
    if (state.asrRunning && state.asrCaptureMode === 'tab_capture') {
      sendMessageAsync({
        type: MSG.UPDATE_LIVE_CONTEXT_PROMPT,
        payload: { prompt: buildCurrentSmartPrompt() },
      });
    }
  }

  function buildCurrentSmartPrompt() {
    const basePrompt = String(state.settings.asr.prompt || '').trim();
    const customDict = getParsedCustomDict();
    if (state.settings.liveSubtitle?.smartContextBoost === false && customDict.hotwords.length === 0) {
      const prevTail = String(state.asrLivePrimary || '').trim().slice(-32);
      return prevTail ? (basePrompt ? `${basePrompt} ${prevTail}` : prevTail) : basePrompt;
    }
    state.liveHotwords = hotwordTracker.getTopHotwords(12);
    return buildSmartAsrPrompt({
      basePrompt,
      category: state.settings.liveSubtitle?.smartContextBoost === false ? null : state.detectedCategory,
      meta: Object.assign({ isLive: isLivePage }, state.videoMeta),
      customHotwords: customDict.hotwords,
      liveHotwords: state.settings.liveSubtitle?.smartContextBoost === false ? [] : state.liveHotwords,
      prevSentence: state.asrLivePrimary,
    });
  }

  function attachSilentHotwordMiner() {
    const selector = isLivePage
      ? '#chat-items, .chat-items'
      : '.bpx-player-row-dm-wrap, .b-danmaku';
    const chatList = document.querySelector(selector);
    if (!chatList || chatList === observedChatEl) return;
    if (chatHotwordObserver) chatHotwordObserver.disconnect();
    observedChatEl = chatList;

    const ingestNode = (node) => {
      if (!node || node.nodeType !== 1) return;
      const dm = isLivePage
        ? (node.getAttribute && node.getAttribute('data-danmaku')) ||
          (node.querySelector && node.querySelector('.danmaku-item-right, .danmaku-content')?.textContent) ||
          ''
        : node.textContent || '';
      if (dm && dm.trim().length >= 2 && dm.trim().length <= 60) {
        hotwordTracker.ingestText(dm.trim());
      }
    };

    // 吸收现有近期弹幕建立初始高频词
    Array.from(chatList.children).slice(-40).forEach(ingestNode);
    refreshRoomContext();

    chatHotwordObserver = new MutationObserver((mutations) => {
      let added = false;
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          ingestNode(node);
          added = true;
        }
      }
      if (added) {
        state.liveHotwords = hotwordTracker.getTopHotwords(12);
      }
    });
    chatHotwordObserver.observe(chatList, { childList: true });
  }

  let videoEl = null;
  let rafId = null;
  let lastRenderStamp = 0;
  let styleSaveTimer = null;
  let liveAutoStarted = false;

  function formatClockNow() {
    const d = new Date();
    return (
      String(d.getHours()).padStart(2, '0') +
      ':' +
      String(d.getMinutes()).padStart(2, '0') +
      ':' +
      String(d.getSeconds()).padStart(2, '0')
    );
  }

  function getEffectiveAsrConfig() {
    const base = Object.assign({}, state.settings.asr);
    // 视频页与直播间统一走低延迟分片策略（默认 ultra_fast 0.65~1.6s），彻底消除视频页 5.5s 憋句延迟
    const presetKey = state.settings.liveSubtitle?.latencyPreset || 'ultra_fast';
    const preset = LIVE_LATENCY_PRESETS[presetKey] || LIVE_LATENCY_PRESETS.ultra_fast;
    base.chunkMinSec = preset.chunkMinSec;
    base.chunkMaxSec = preset.chunkMaxSec;
    base.silenceMs = preset.silenceMs;
    base.overlapMs = preset.overlapMs ?? base.overlapMs ?? 260;
    base.preRollMs = preset.preRollMs ?? 180;

    // 边说边出流式预览：本地 SenseVoiceSmall (~100ms) 与云端极速接口默认开启；慢速本地 CPU Whisper 跳过防过载
    const isSlowLocalWhisper =
      isLocalWhisperUrl(base.apiUrl) &&
      base.preset !== 'local_sensevoice' &&
      !/sense[-_]?voice/i.test(base.model || '');
    const enablePartial =
      state.settings.liveSubtitle?.partialPreview !== false &&
      base.engine !== ASR_ENGINE.WEB_SPEECH &&
      !isSlowLocalWhisper;
    base.partialMinMs = enablePartial ? preset.partialMinMs || 0 : 0;
    base.partialIntervalMs = enablePartial ? preset.partialIntervalMs || 0 : 0;
    return base;
  }

  function applyLiveLatencyToActiveVad() {
    if (!state.asrRunning || !capturer || !capturer.vad) return;
    const cfg = getEffectiveAsrConfig();
    const vad = capturer.vad;
    vad.minSpeechMs = (cfg.chunkMinSec || 0.65) * 1000;
    vad.maxSpeechMs = (cfg.chunkMaxSec || 1.6) * 1000;
    vad.silenceMsLimit = cfg.silenceMs || 220;
    vad.overlapMs = cfg.overlapMs ?? 260;
    vad.preRollMs = cfg.preRollMs ?? 180;
    vad.partialMinMs = cfg.partialMinMs || 0;
    vad.partialIntervalMs = cfg.partialIntervalMs || 0;
  }

  function getEngineShortLabel(engineOverride) {
    const engine = engineOverride || state.asrEffectiveEngine || state.settings.asr.engine;
    if (engine === ASR_ENGINE.WEB_SPEECH) return '浏览器实时语音';
    if (engine === ASR_ENGINE.GEMINI) return 'Gemini 实时转写';
    const presetInfo = ASR_PRESETS[state.settings.asr.preset];
    return presetInfo ? presetInfo.label.split('（')[0] : 'Whisper 实时转写';
  }

  const overlay = new SubtitleOverlayUI({
    isLivePage,
    onToggleEnabled: () => {
      updateSettings({ enabled: !state.settings.enabled });
    },
    onToggleAsr: () => {
      toggleAsr();
    },
    onCycleBilingual: () => {
      const order = [BILINGUAL_MODE.BOTH, BILINGUAL_MODE.PRIMARY, BILINGUAL_MODE.SECONDARY];
      const idx = order.indexOf(state.settings.bilingualMode);
      const next = order[(idx + 1) % order.length];
      updateSettings({ bilingualMode: next });
      const labels = { both: '双语对照', primary: '仅主字幕', secondary: '仅副字幕' };
      overlay.showToast(`显示模式：${labels[next]}`);
    },
    onOffsetDelta: (delta) => {
      const next = Number(((state.settings.timeOffsetSec || 0) + delta).toFixed(1));
      updateSettings({ timeOffsetSec: next });
      overlay.showToast(`字幕时间偏移：${next > 0 ? '+' : ''}${next}s`);
    },
    onStyleChange: (stylePatch) => {
      state.settings = deepMerge(state.settings, { style: stylePatch });
      overlay.applySettings(state.settings);
      if (styleSaveTimer) clearTimeout(styleSaveTimer);
      styleSaveTimer = setTimeout(() => {
        saveSettings(state.settings);
      }, 220);
    },
    onClearHistory: () => {
      clearAsrHistory();
      overlay.showToast('已清空实时字幕记录');
    },
  });

  function clearAsrHistory() {
    state.asrCues = [];
    state.asrPrevPrimary = '';
    state.asrLastFinalPrimary = '';
    state.asrLastFinalSpeakerId = 0;
    state.asrLivePrimary = '';
    state.asrLiveSecondary = '';
    state.asrLiveSpeakerId = 0;
    overlay.setHistoryItems([]);
    sendMessageAsync({ type: MSG.RESET_LOCAL_SPEAKERS }).catch(() => {});
    renderNow();
  }

  const capturer = new PageAudioCapturer({
    onChunkReady: ({ wavBase64, timestampSec, durationSec, utteranceId }) => {
      sendWavChunkForTranscription(wavBase64, timestampSec, durationSec, utteranceId);
    },
    onPartialChunk: ({ wavBase64, utteranceId }) => {
      sendPartialChunkForPreview(wavBase64, utteranceId);
    },
    onInterimText: (text) => {
      if (!state.asrRunning) return;
      state.asrLivePrimary = text;
      state.asrLiveSecondary = '';
      const holdMs = Math.max(4000, (state.settings.liveSubtitle?.liveHoldSec || 8.5) * 1000);
      state.asrLiveExpiresAt = Date.now() + holdMs;
      renderNow();
    },
    onFinalText: (text, timestampSec) => {
      if (!state.asrRunning) return;
      acceptAsrResult(text, '', timestampSec, 2.5);
    },
    onAudioLevel: (level) => {
      if (state.asrRunning) {
        overlay.setAudioLevel(level);
      }
    },
    onStatusChange: (status) => {
      state.asrRunning = Boolean(status.running);
      state.asrCaptureMode = status.mode || null;
      if (status.running) {
        state.activeSource = 'asr';
        state.lastError = '';
      }
      syncLiveBanner();
      refreshBadge();
      if (status.message) overlay.showToast(status.message);
    },
    onError: (msg) => {
      state.lastError = msg;
      overlay.showToast(msg, 3600);
      refreshBadge();
    },
  });

  function syncLiveBanner() {
    if (!state.asrRunning) {
      overlay.setLiveBannerState({ active: false });
      return;
    }
    const modeSuffix =
      state.asrCaptureMode === 'tab_capture'
        ? '标签页音频'
        : state.asrCaptureMode === 'web_speech'
        ? '免Key识别'
        : isLivePage
        ? '直播内录'
        : '视频内录';
    overlay.setLiveBannerState({
      active: true,
      engineLabel: `${getEngineShortLabel()} · ${modeSuffix}`,
      listeningText: isLivePage
        ? '正在实时聆听直播间语音，主播说话后将自动显示字幕…'
        : '正在实时监听视频语音，说话后将自动显示字幕…',
    });
  }

  function sendMessageAsync(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            resolve(resp || { ok: false, error: '后台无响应' });
          }
        });
      } catch (err) {
        resolve({ ok: false, error: err.message });
      }
    });
  }

  async function loadSettings() {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    state.settings = deepMerge(DEFAULT_SETTINGS, stored[STORAGE_KEY] || {});
    overlay.applySettings(state.settings);
  }

  async function saveSettings(nextSettings) {
    await chrome.storage.local.set({ [STORAGE_KEY]: nextSettings });
  }

  async function updateSettings(patch) {
    state.settings = deepMerge(state.settings, patch || {});
    overlay.applySettings(state.settings);
    await saveSettings(state.settings);
    syncLiveBanner();
    refreshBadge();
    renderNow();
  }

  function findVideoElement() {
    const candidates = Array.from(document.querySelectorAll('video'));
    if (candidates.length === 0) return null;
    // 优先 B 站播放器内部的非空 video（兼容普通视频与直播间）
    const primary = candidates.find(
      (v) =>
        v.closest('.bpx-player-video-wrap, #bilibili-player, #live-player, .live-player-mounter') &&
        (v.readyState > 0 || v.src || v.currentSrc)
    );
    return primary || candidates[0];
  }

  function bindLiveTextTracks(video) {
    if (!video || !video.textTracks) return;
    const readActiveTracks = () => {
      const texts = [];
      for (let i = 0; i < video.textTracks.length; i++) {
        const track = video.textTracks[i];
        if (track.mode === 'disabled') track.mode = 'hidden';
        if (track.activeCues && track.activeCues.length > 0) {
          for (let j = 0; j < track.activeCues.length; j++) {
            const cueText = String(track.activeCues[j].text || '').trim();
            if (cueText) texts.push(cueText);
          }
        }
      }
      state.liveTextTrackText = texts.join('\n');
      renderNow();
    };

    for (let i = 0; i < video.textTracks.length; i++) {
      video.textTracks[i].addEventListener('cuechange', readActiveTracks);
    }
    video.textTracks.addEventListener('addtrack', (e) => {
      if (e.track) e.track.addEventListener('cuechange', readActiveTracks);
    });
  }

  function resetForNewVideo(nextMeta = {}) {
    state.videoSessionId += 1;
    state.lastKnownUrl = nextMeta.url || location.href;
    state.videoMeta = Object.assign(
      { bvid: '', aid: '', cid: '', title: '', p: 1, url: location.href },
      nextMeta
    );
    state.tracks = [];
    state.primaryTrackId = '';
    state.secondaryTrackId = '';
    state.primaryCues = [];
    state.secondaryCues = [];
    state.asrCues = [];
    state.asrLivePrimary = '';
    state.asrLiveSecondary = '';
    state.asrLiveSpeakerId = 0;
    state.asrPrevPrimary = '';
    state.asrLastFinalPrimary = '';
    state.asrLastFinalSpeakerId = 0;
    state.asrLiveExpiresAt = 0;
    state.asrLastAcceptTs = 0;
    state.asrFinalUtteranceId = 0;
    state.liveTextTrackText = '';
    state.translatedByCueKey.clear();
    state.translateInFlightKey = '';
    state.lastInterceptedCid = '';
    state.needLoginSubtitle = false;
    state.lastError = '';
    if (!state.asrRunning) {
      state.activeSource = 'none';
    }
    if (capturer && capturer.vad) {
      capturer.vad.reset();
    }
    sendMessageAsync({ type: MSG.RESET_LOCAL_SPEAKERS }).catch(() => {});
    hotwordTracker.reset();
    overlay.setHistoryItems([]);
    overlay.setSubtitleText('', '', '');
    refreshRoomContext();
    bindVideoElement();
    overlay.ensureMounted();
    refreshBadge();
    renderNow();
    scheduleActiveFallbackFetch(state.videoMeta);

    // 若切视频时正在使用视频内录 ASR，等新视频流就绪后强制重挂采集管线（防止 B 站复用同一 <video> 导致旧 captureStream 音轨失效）
    if (state.asrRunning && state.asrCaptureMode === 'video_capture') {
      const targetSession = state.videoSessionId;
      setTimeout(() => {
        if (targetSession !== state.videoSessionId || !state.asrRunning || state.asrCaptureMode !== 'video_capture') return;
        bindVideoElement();
        if (videoEl) {
          capturer
            .reattachVideo(videoEl, getEffectiveAsrConfig(), {
              silentWatch: Boolean(state.settings.liveSubtitle?.silentWatch),
              force: true,
            })
            .catch(() => {});
        }
      }, 650);
    }
  }

  function bindVideoElement() {
    const found = findVideoElement();
    if (!found || found === videoEl) return;
    const prevVideo = videoEl;
    videoEl = found;
    videoEl.addEventListener('timeupdate', () => renderNow());
    videoEl.addEventListener('seeked', () => renderNow());
    videoEl.addEventListener('play', () => startRenderLoop());
    videoEl.addEventListener('pause', () => renderNow());
    // 普通视频页或直播间切视频/切画质导致 <video> 元素重建时，自动无缝重新挂载音频采集
    if (prevVideo && state.asrRunning && state.asrCaptureMode === 'video_capture') {
      capturer
        .reattachVideo(videoEl, getEffectiveAsrConfig(), {
          silentWatch: Boolean(state.settings.liveSubtitle?.silentWatch),
        })
        .catch(() => {});
    }
    if (isLivePage) {
      bindLiveTextTracks(videoEl);
      // 如果用户设置了进入直播间自动开启实时字幕
      if (!liveAutoStarted && state.settings.liveSubtitle?.autoStartOnLive && !state.asrRunning) {
        liveAutoStarted = true;
        setTimeout(() => {
          if (!state.asrRunning) startAsr().catch(() => {});
        }, 1200);
      }
    }
    startRenderLoop();
  }

  function startRenderLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    const tick = (now) => {
      if (now - lastRenderStamp >= 65) {
        lastRenderStamp = now;
        renderNow();
      }
      if (videoEl && !videoEl.paused && !videoEl.ended) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = null;
      }
    };
    rafId = requestAnimationFrame(tick);
  }

  function renderNow() {
    if (!state.settings.enabled) {
      overlay.setSubtitleText('', '', '');
      return;
    }

    // 实时语音识别模式（视频无字幕兜底 + 直播实时字幕）
    if (state.activeSource === 'asr' || state.asrRunning) {
      if (state.asrLivePrimary && Date.now() <= state.asrLiveExpiresAt) {
        // 收集最近最多 10 条已定稿字幕作为多行上下文，由字幕框高度动态决定展示行数
        const recentPrev = [];
        const liveCore = String(state.asrLivePrimary || '');
        for (let i = Math.max(0, state.asrCues.length - 12); i < state.asrCues.length; i++) {
          const cue = state.asrCues[i];
          const line = cue && cue.primary;
          if (!line || line === liveCore) continue;
          // 若当前流式草稿正在原地续写最后一条未完句（且同一说话人），避免该半句同时出现在上方历史行里
          if (
            i === state.asrCues.length - 1 &&
            (!state.asrLiveSpeakerId || !cue.speakerId || state.asrLiveSpeakerId === cue.speakerId) &&
            liveCore.startsWith(line.replace(/[。\.]+$/, ''))
          ) {
            continue;
          }
          recentPrev.push({ text: line, speakerId: cue.speakerId || 0 });
        }
        if (recentPrev.length === 0 && state.asrPrevPrimary && state.asrPrevPrimary !== state.asrLivePrimary) {
          recentPrev.push({ text: state.asrPrevPrimary, speakerId: 0 });
        }
        overlay.setSubtitleText(
          state.asrLivePrimary,
          state.asrLiveSecondary,
          recentPrev.slice(-10),
          state.asrLiveSpeakerId
        );
      } else {
        overlay.setSubtitleText('', '', []);
      }
      return;
    }

    // 直播间原生 <video>.textTracks 字幕（如官方赛事/发布会流）
    if (isLivePage && state.liveTextTrackText) {
      overlay.setSubtitleText(state.liveTextTrackText, '', []);
      return;
    }

    // B 站自带 CC / AI 字幕模式
    if (!videoEl || state.primaryCues.length === 0) {
      overlay.setSubtitleText('', '', []);
      return;
    }

    const t = videoEl.currentTime;
    const offset = state.settings.timeOffsetSec || 0;
    const pCue = findActiveCue(state.primaryCues, t, offset);
    const sCue = state.secondaryCues.length > 0 ? findActiveCue(state.secondaryCues, t, offset) : null;

    let primaryText = pCue ? pCue.text : '';
    let secondaryText = sCue ? sCue.text : '';

    // 收集当前句之前的若干条原生字幕，拉高字幕框时自动多行展开上下文
    const prevVodLines = [];
    if (pCue) {
      const activeIdx = state.primaryCues.indexOf(pCue);
      if (activeIdx > 0) {
        const startIdx = Math.max(0, activeIdx - 9);
        for (let i = startIdx; i < activeIdx; i++) {
          const txt = state.primaryCues[i] && state.primaryCues[i].text;
          if (txt) prevVodLines.push(txt);
        }
      }
    }

    // 如果未选中原生副轨道，且用户开启了自动翻译，则实时翻译当前主字幕
    if (primaryText && !secondaryText && state.settings.translate.enabled && state.settings.bilingualMode !== BILINGUAL_MODE.PRIMARY) {
      const cueKey = `${state.settings.translate.targetLang}|${primaryText}`;
      if (state.translatedByCueKey.has(cueKey)) {
        secondaryText = state.translatedByCueKey.get(cueKey);
      } else if (state.translateInFlightKey !== cueKey) {
        state.translateInFlightKey = cueKey;
        sendMessageAsync({
          type: MSG.TRANSLATE_TEXT,
          payload: { text: primaryText, translateConfig: state.settings.translate },
        }).then((res) => {
          if (state.translateInFlightKey === cueKey) state.translateInFlightKey = '';
          if (res && res.ok && res.translated) {
            state.translatedByCueKey.set(cueKey, res.translated);
            if (state.translatedByCueKey.size > 300) {
              const oldest = state.translatedByCueKey.keys().next().value;
              state.translatedByCueKey.delete(oldest);
            }
            renderNow();
          }
        });
      }
    }

    overlay.setSubtitleText(primaryText, secondaryText, prevVodLines);
  }

  function refreshBadge() {
    if (state.asrRunning) {
      const modeName = isLivePage
        ? state.asrCaptureMode === 'tab_capture'
          ? '直播字幕·标签页'
          : state.asrCaptureMode === 'web_speech'
          ? '直播字幕·浏览器'
          : '直播字幕中'
        : state.asrCaptureMode === 'tab_capture'
        ? '标签页识别中'
        : state.asrCaptureMode === 'web_speech'
        ? '浏览器识别中'
        : '语音识别中';
      overlay.setBadgeState({
        mode: 'asr',
        label: modeName,
        asrRunning: true,
        prominent: true,
        asrBtnLabel: isLivePage ? '停止直播字幕' : '停止识别',
      });
      return;
    }

    if (state.primaryCues.length > 0) {
      const primaryTrack = state.tracks.find((t) => t.id === state.primaryTrackId);
      const secondaryTrack = state.tracks.find((t) => t.id === state.secondaryTrackId);
      let label = primaryTrack ? primaryTrack.lanDoc : 'B站字幕';
      if (secondaryTrack && state.settings.bilingualMode === BILINGUAL_MODE.BOTH) {
        label = `${primaryTrack?.lan || '主'} / ${secondaryTrack.lan || '副'}`;
      }
      overlay.setBadgeState({ mode: 'bilibili', label, asrRunning: false, prominent: false });
      return;
    }

    if (state.needLoginSubtitle) {
      overlay.setBadgeState({ mode: 'error', label: '登录可看AI字幕', asrRunning: false, prominent: true });
      return;
    }

    if (isLivePage) {
      overlay.setBadgeState({
        mode: 'bilibili',
        label: state.liveTextTrackText ? '直播官方字幕' : '直播实时字幕',
        asrRunning: false,
        prominent: true,
        asrBtnLabel: '开启直播字幕',
      });
      return;
    }

    overlay.setBadgeState({ mode: 'idle', label: '无官方字幕', asrRunning: false, prominent: false });
  }

  async function applySubtitleTrackList(rawSubtitles, metaPatch = {}) {
    state.videoMeta = Object.assign({}, state.videoMeta, metaPatch);
    const tracks = normalizeTrackList(rawSubtitles);
    state.tracks = tracks;

    if (tracks.length === 0) {
      state.primaryTrackId = '';
      state.secondaryTrackId = '';
      state.primaryCues = [];
      state.secondaryCues = [];
      if (!state.asrRunning) {
        state.activeSource = 'none';
      }
      refreshBadge();
      renderNow();

      // 如果用户设置了「无字幕时自动启动语音识别」且配置了 ASR，则自动切换
      if (
        state.settings.enabled &&
        state.settings.sourceMode === SOURCE_MODE.AUTO &&
        state.settings.autoFallbackToAsr &&
        !state.asrRunning &&
        isAsrConfigured()
      ) {
        startAsr().catch(() => {});
      }
      return;
    }

    const picked = pickDefaultTracks(
      tracks,
      state.settings.preferredPrimaryLang,
      state.settings.preferredSecondaryLang
    );
    state.primaryTrackId = picked.primaryId;
    state.secondaryTrackId = picked.secondaryId;

    await loadSelectedTracks();
  }

  async function loadSelectedTracks() {
    const sessionId = state.videoSessionId;
    const pTrack = state.tracks.find((t) => t.id === state.primaryTrackId);
    const sTrack = state.tracks.find((t) => t.id === state.secondaryTrackId);

    const [pRes, sRes] = await Promise.all([
      pTrack ? sendMessageAsync({ type: MSG.FETCH_SUBTITLE_JSON, payload: { url: pTrack.url } }) : Promise.resolve(null),
      sTrack ? sendMessageAsync({ type: MSG.FETCH_SUBTITLE_JSON, payload: { url: sTrack.url } }) : Promise.resolve(null),
    ]);

    if (sessionId !== state.videoSessionId) return;

    state.primaryCues = pRes && pRes.ok ? parseBilibiliSubtitleJson(pRes.data) : [];
    state.secondaryCues = sRes && sRes.ok ? parseBilibiliSubtitleJson(sRes.data) : [];

    if (state.primaryCues.length > 0 && state.settings.sourceMode !== SOURCE_MODE.ASR) {
      if (state.asrRunning) {
        await stopAsr();
      }
      state.activeSource = 'bilibili';
      state.lastError = '';
    }
    refreshBadge();
    renderNow();
  }

  function isLocalWhisperUrl(url) {
    if (!url) return false;
    return /^http:\/\/(127\.0\.0\.1|localhost|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/i.test(url.trim());
  }

  function isAsrConfigured() {
    const asr = state.settings.asr;
    if (!asr) return false;
    if (asr.engine === ASR_ENGINE.WEB_SPEECH) return true;
    if (asr.engine === ASR_ENGINE.GEMINI) return Boolean(asr.apiKey && asr.apiKey.trim());
    // 本地 / 局域网 Whisper Server 允许不填 API Key
    if (isLocalWhisperUrl(asr.apiUrl)) return true;
    return Boolean(asr.apiUrl && asr.apiKey && asr.apiKey.trim());
  }

  function applyLiveSilentWatch() {
    const silentWatch = Boolean(state.settings.liveSubtitle?.silentWatch);
    if (!state.asrRunning) return;
    if (state.asrCaptureMode === 'video_capture') {
      capturer.setSilentWatch(silentWatch).catch(() => {});
    } else if (state.asrCaptureMode === 'tab_capture') {
      sendMessageAsync({
        type: MSG.SET_TAB_CAPTURE_SILENT,
        payload: { silentWatch },
      });
    }
  }

  async function sendPartialChunkForPreview(wavBase64, utteranceId = 0) {
    if (!state.asrRunning) return;
    // 同时只允许 1 个流式预览在途，不阻塞定稿通道、不排队发旧草稿
    if (state.asrPartialInFlight >= 1) return;
    const sessionId = state.videoSessionId;
    state.asrPartialInFlight++;
    try {
      const reqAsrConfig = getEffectiveAsrConfig();
      reqAsrConfig.timeoutMs = 2600;
      reqAsrConfig.isPartial = true;
      if (reqAsrConfig.engine === ASR_ENGINE.OPENAI_COMPAT) {
        reqAsrConfig.prompt = buildCurrentSmartPrompt();
      }
      const res = await sendMessageAsync({
        type: MSG.ASR_TRANSCRIBE_WAV,
        payload: { wavBase64, asrConfig: reqAsrConfig },
      });
      if (!state.asrRunning || sessionId !== state.videoSessionId || !res || !res.ok || !res.result) return;
      acceptPartialPreview(res.result.primary, utteranceId, {
        speakerId: res.result.speakerId || 0,
        speakerChanged: Boolean(res.result.speakerChanged),
      });
    } finally {
      state.asrPartialInFlight = Math.max(0, state.asrPartialInFlight - 1);
    }
  }

  function acceptPartialPreview(primary, utteranceId = 0, speakerMeta = {}) {
    if (!state.asrRunning) return;
    // 若该句或更新的句子已经定稿，直接丢弃迟到的草稿避免回退闪烁
    if (utteranceId && utteranceId <= state.asrFinalUtteranceId) return;

    let pText = collapseRepetitions(primary);
    if (!pText || isHallucinationText(pText)) return;

    const spkId = Number(speakerMeta.speakerId || 0);
    const spkChanged =
      Boolean(speakerMeta.speakerChanged) ||
      (spkId > 0 && state.asrLastFinalSpeakerId > 0 && spkId !== state.asrLastFinalSpeakerId);

    const nowTs = Date.now();
    if (!spkChanged && state.asrLastFinalPrimary && nowTs - state.asrLastAcceptTs <= 6500) {
      pText = dedupeOverlapText(state.asrLastFinalPrimary, pText);
      if (!pText) return;
    }

    const customDict = getParsedCustomDict();
    const smartEnabled = state.settings.liveSubtitle?.smartContextBoost !== false;
    pText = applyCategoryCorrections(
      pText,
      smartEnabled ? state.detectedCategory : null,
      customDict.corrections
    );
    if (!pText) return;

    // 检测到音色/说话人切换时禁止与上一句合并，立刻起新行预览；同一说话人且未说完则原地续写
    const gapMs = state.asrLastAcceptTs ? nowTs - state.asrLastAcceptTs : 99999;
    let displayText = pText;
    if (
      !spkChanged &&
      state.asrLastFinalPrimary &&
      shouldMergeSentenceFragments(state.asrLastFinalPrimary, pText, gapMs)
    ) {
      displayText = joinSentenceFragments(state.asrLastFinalPrimary, pText, gapMs);
    } else if (state.asrLastFinalPrimary && state.asrLastFinalPrimary !== pText) {
      state.asrPrevPrimary = state.asrLastFinalPrimary;
    }

    const holdMs = isLivePage
      ? Math.max(4000, (state.settings.liveSubtitle?.liveHoldSec || 8.5) * 1000)
      : 6500;
    state.asrLivePrimary = displayText;
    state.asrLiveSpeakerId = spkId || state.asrLastFinalSpeakerId || 0;
    state.asrLiveExpiresAt = nowTs + holdMs;
    renderNow();
  }

  async function sendWavChunkForTranscription(wavBase64, timestampSec, durationSec, utteranceId = 0) {
    if (!state.asrRunning) return;
    // 放宽并发至 3，适配硅基流动/本地 SenseVoice 极速连续切片，避免丢句
    if (state.asrInFlightCount >= 3) return;
    const sessionId = state.videoSessionId;
    state.asrInFlightCount++;
    try {
      const reqAsrConfig = getEffectiveAsrConfig();
      reqAsrConfig.timeoutMs = 9000;
      reqAsrConfig.isPartial = false;
      // 场景词库 + 直播弹幕高频词 + 上下文滚动 Prompt
      if (reqAsrConfig.engine === ASR_ENGINE.OPENAI_COMPAT) {
        reqAsrConfig.prompt = buildCurrentSmartPrompt();
      }
      const res = await sendMessageAsync({
        type: MSG.ASR_TRANSCRIBE_WAV,
        payload: { wavBase64, asrConfig: reqAsrConfig },
      });
      if (!state.asrRunning || sessionId !== state.videoSessionId) return;
      if (res && res.ok && res.result) {
        const segs = Array.isArray(res.result.segments) && res.result.segments.length > 1 ? res.result.segments : null;
        if (segs) {
          const perDur = (Number(durationSec) || 2.0) / segs.length;
          for (const seg of segs) {
            await acceptAsrResult(seg.primary, '', timestampSec, perDur, utteranceId, {
              speakerId: seg.speakerId || 0,
              speakerChanged: Boolean(seg.speakerChanged),
            });
          }
        } else {
          acceptAsrResult(res.result.primary, res.result.secondary, timestampSec, durationSec, utteranceId, {
            speakerId: res.result.speakerId || 0,
            speakerChanged: Boolean(res.result.speakerChanged),
          });
        }
      } else if (res && res.error) {
        state.lastError = res.error;
        overlay.showToast(`语音识别失败：${res.error}`, 3800);
      }
    } finally {
      state.asrInFlightCount = Math.max(0, state.asrInFlightCount - 1);
    }
  }

  async function acceptAsrResult(primary, secondary, timestampSec, durationSec = 3.0, utteranceId = 0, speakerMeta = {}) {
    if (utteranceId && utteranceId > state.asrFinalUtteranceId) {
      state.asrFinalUtteranceId = utteranceId;
    }

    let pText = collapseRepetitions(primary);
    let sText = String(secondary || '').trim();
    if (pText && isHallucinationText(pText)) {
      pText = '';
    }
    if (!pText && !sText) return;

    const spkId = Number(speakerMeta.speakerId || 0);
    const spkChanged =
      Boolean(speakerMeta.speakerChanged) ||
      (spkId > 0 && state.asrLastFinalSpeakerId > 0 && spkId !== state.asrLastFinalSpeakerId);

    const customDict = getParsedCustomDict();
    const smartEnabled = state.settings.liveSubtitle?.smartContextBoost !== false;

    // 1. 跨段重叠切片防吞字：仅在同一说话人续说时做重叠去重；换人时完整保留新说话人首词
    const nowTs = Date.now();
    const prevFinal = state.asrLastFinalPrimary;
    if (!spkChanged && pText && prevFinal && nowTs - state.asrLastAcceptTs <= 6500) {
      pText = dedupeOverlapText(prevFinal, pText);
      if (!pText) return;
    }

    // 2. 自定义纠错表 + 领域同音错词自动纠错（同时提升 Whisper 与 SenseVoice 准确率）
    if (pText) {
      pText = applyCategoryCorrections(
        pText,
        smartEnabled ? state.detectedCategory : null,
        customDict.corrections
      );
    }

    const endSec = Number.isFinite(timestampSec) ? timestampSec : videoEl ? videoEl.currentTime : 0;
    const startSec = Math.max(0, endSec - (Number(durationSec) || 1.6));
    const gapMs = state.asrLastAcceptTs ? nowTs - state.asrLastAcceptTs : 99999;
    const lastCue = state.asrCues.length > 0 ? state.asrCues[state.asrCues.length - 1] : null;
    const canMergeIntoLast =
      !spkChanged &&
      Boolean(lastCue && prevFinal && lastCue.primary === prevFinal) &&
      shouldMergeSentenceFragments(prevFinal, pText, gapMs);

    let cueObj;
    let effectivePrimary = pText;
    const effectiveSpeakerId = spkId || (canMergeIntoLast && lastCue ? lastCue.speakerId : 0) || 0;
    if (canMergeIntoLast) {
      // 原地合句：同一说话人未说完，不新增行、不触发换行滚动
      effectivePrimary = joinSentenceFragments(lastCue.primary, pText, gapMs);
      lastCue.primary = effectivePrimary;
      lastCue.text = effectivePrimary;
      lastCue.to = Math.max(lastCue.to, endSec);
      if (effectiveSpeakerId) lastCue.speakerId = effectiveSpeakerId;
      if (sText) {
        lastCue.secondary = lastCue.secondary ? `${lastCue.secondary} ${sText}` : sText;
      }
      cueObj = lastCue;
    } else {
      if (prevFinal && prevFinal !== pText) {
        state.asrPrevPrimary = prevFinal;
      }
      const clockTime = formatClockNow();
      cueObj = {
        index: state.asrCues.length,
        from: startSec,
        to: Math.max(endSec, startSec + 0.8),
        text: pText,
        primary: pText,
        secondary: sText,
        speakerId: effectiveSpeakerId,
        clockTime,
      };
      state.asrCues.push(cueObj);
      if (state.asrCues.length > 500) {
        state.asrCues.shift();
      }
    }
    state.asrLastFinalPrimary = effectivePrimary;
    if (effectiveSpeakerId) state.asrLastFinalSpeakerId = effectiveSpeakerId;
    overlay.setHistoryItems(state.asrCues);

    const holdMs = isLivePage
      ? Math.max(4000, (state.settings.liveSubtitle?.liveHoldSec || 8.5) * 1000)
      : 6500;
    state.asrLivePrimary = effectivePrimary;
    state.asrLiveSecondary = cueObj.secondary || sText;
    state.asrLiveSpeakerId = effectiveSpeakerId;
    state.asrLiveExpiresAt = nowTs + holdMs;
    state.asrLastAcceptTs = nowTs;
    // 主字幕 0ms 立刻上屏（绝不被翻译或小模型纠错阻塞）
    renderNow();

    const sessionId = state.videoSessionId;

    // 3. 异步副字幕实时翻译（不阻塞主字幕上屏，返回后原地补齐副字幕）
    if (effectivePrimary && !sText && state.settings.translate.enabled && state.settings.bilingualMode !== BILINGUAL_MODE.PRIMARY) {
      sendMessageAsync({
        type: MSG.TRANSLATE_TEXT,
        payload: { text: effectivePrimary, translateConfig: state.settings.translate },
      }).then((trRes) => {
        if (sessionId !== state.videoSessionId) return;
        if (!trRes || !trRes.ok || !trRes.translated || trRes.translated === cueObj.primary) return;
        cueObj.secondary = trRes.translated;
        if (state.asrLastFinalPrimary === cueObj.primary && state.asrRunning) {
          state.asrLiveSecondary = trRes.translated;
          renderNow();
        }
        overlay.setHistoryItems(state.asrCues);
      });
    }

    // 4. 异步极速小模型上下文纠错（限流 2 并发，避免抢占 ASR 通道）
    if (
      effectivePrimary &&
      effectivePrimary.length >= 4 &&
      state.asrLlmInFlight < 2 &&
      state.settings.asr?.llmRefine?.enabled !== false
    ) {
      state.asrLlmInFlight++;
      const hotwordsForLlm = [
        ...customDict.hotwords.slice(0, 8),
        ...(smartEnabled ? state.liveHotwords.slice(0, 8) : []),
        ...(smartEnabled && state.detectedCategory ? state.detectedCategory.hotwords.slice(0, 8) : []),
      ];
      sendMessageAsync({
        type: MSG.REFINE_SUBTITLE_TEXT,
        payload: {
          text: effectivePrimary,
          prevSentence: canMergeIntoLast ? state.asrPrevPrimary : prevFinal,
          categoryName: smartEnabled && state.detectedCategory ? state.detectedCategory.name : '',
          hotwords: hotwordsForLlm,
        },
      })
        .then((refRes) => {
          if (sessionId !== state.videoSessionId) return;
          if (!refRes || !refRes.ok || !refRes.changed || !refRes.refined) return;
          const finalText = applyCategoryCorrections(
            collapseRepetitions(refRes.refined),
            smartEnabled ? state.detectedCategory : null,
            customDict.corrections
          );
          if (!finalText || finalText === cueObj.primary || isHallucinationText(finalText)) return;
          const wasCurrent = state.asrLivePrimary === cueObj.primary;
          const wasLastFinal = state.asrLastFinalPrimary === cueObj.primary;
          cueObj.primary = finalText;
          cueObj.text = finalText;
          if (wasLastFinal) state.asrLastFinalPrimary = finalText;
          if (wasCurrent && state.asrRunning) {
            state.asrLivePrimary = finalText;
            renderNow();
          }
          overlay.setHistoryItems(state.asrCues);
        })
        .finally(() => {
          state.asrLlmInFlight = Math.max(0, state.asrLlmInFlight - 1);
        });
    }
  }

  async function startAsr() {
    let asrConfig = getEffectiveAsrConfig();
    let autoFellBackToWebSpeech = false;

    if (!isAsrConfigured()) {
      if (isLivePage && state.settings.liveSubtitle?.fallbackToWebSpeech !== false) {
        asrConfig = Object.assign({}, asrConfig, { engine: ASR_ENGINE.WEB_SPEECH });
        autoFellBackToWebSpeech = true;
      } else {
        const msg = '请先点击浏览器右上角插件图标，配置语音识别引擎或切换为「浏览器原生语音识别」';
        state.lastError = msg;
        overlay.showToast(msg, 4200);
        return { ok: false, error: msg };
      }
    }

    bindVideoElement();
    if (!state.settings.enabled) {
      await updateSettings({ enabled: true });
    }

    // 如果配置的是本机 Whisper Server，自动检测并在后台静默拉起服务
    if (asrConfig.engine !== ASR_ENGINE.WEB_SPEECH && isLocalWhisperUrl(asrConfig.apiUrl)) {
      overlay.showToast('正在检测并自动连接本地 Whisper Server…', 2500);
      const ensureRes = await sendMessageAsync({
        type: MSG.ENSURE_LOCAL_WHISPER,
        payload: { asrConfig },
      });
      if (ensureRes && ensureRes.started) {
        overlay.showToast('已自动在后台启动本地 Whisper Server！', 2800);
      } else if (ensureRes && !ensureRes.ok && !ensureRes.skipped) {
        overlay.showToast(ensureRes.error || '本地 Whisper Server 未启动', 5000);
      }
    }

    try {
      state.asrEffectiveEngine = asrConfig.engine;
      await capturer.start(videoEl, asrConfig, {
        silentWatch: Boolean(state.settings.liveSubtitle?.silentWatch),
      });
      state.asrCaptureMode = capturer.mode;
      state.activeSource = 'asr';
      state.asrRunning = true;
      state.lastError = '';
      syncLiveBanner();
      refreshBadge();
      if (autoFellBackToWebSpeech) {
        overlay.showToast('未配置云端 API Key，已自动启用浏览器实时字幕；如需内录直播音频可在弹窗配置 Whisper/Gemini', 4800);
      }
      return { ok: true };
    } catch (err) {
      state.lastError = err.message || '启动实时字幕失败';
      overlay.showToast(state.lastError, 4200);
      syncLiveBanner();
      refreshBadge();
      return { ok: false, error: state.lastError, code: err.code };
    }
  }

  async function stopAsr() {
    capturer.stop();
    if (state.asrCaptureMode === 'tab_capture') {
      await sendMessageAsync({ type: MSG.STOP_TAB_CAPTURE_ASR });
    }
    state.asrRunning = false;
    state.asrCaptureMode = null;
    state.asrEffectiveEngine = '';
    state.asrLivePrimary = '';
    state.asrLiveSecondary = '';
    state.asrPrevPrimary = '';
    state.asrLastFinalPrimary = '';
    state.asrFinalUtteranceId = 0;
    state.activeSource = state.primaryCues.length > 0 ? 'bilibili' : 'none';
    syncLiveBanner();
    refreshBadge();
    renderNow();
    return { ok: true };
  }

  async function toggleAsr() {
    if (state.asrRunning) {
      return stopAsr();
    }
    return startAsr();
  }

  async function fetchSubtitlesActively(meta) {
    const sessionId = state.videoSessionId;
    const res = await sendMessageAsync({
      type: MSG.FETCH_BILIBILI_SUBTITLE_LIST,
      payload: meta || state.videoMeta,
    });
    if (!res || sessionId !== state.videoSessionId) return;
    state.needLoginSubtitle = Boolean(res.needLogin);
    if (res.ok) {
      if (res.meta && res.meta.cid) {
        state.lastInterceptedCid = String(res.meta.cid);
      }
      if (res.meta && res.meta.title && !state.videoMeta.title) {
        state.videoMeta.title = res.meta.title;
        refreshRoomContext();
      }
      await applySubtitleTrackList(res.subtitles || [], res.meta || {});
    } else {
      state.lastError = res.error || '';
      refreshBadge();
    }
  }

  function requestVideoMetaFromBridge() {
    window.postMessage({ source: CONTENT_SOURCE, type: 'REQUEST_VIDEO_META' }, '*');
  }

  function scheduleActiveFallbackFetch(meta) {
    if (isLivePage) return;
    if (state.pendingFetchTimer) clearTimeout(state.pendingFetchTimer);
    state.pendingFetchTimer = setTimeout(() => {
      const targetCid = meta && meta.cid ? String(meta.cid) : '';
      if (targetCid && targetCid === state.lastInterceptedCid && state.tracks.length > 0) {
        return;
      }
      fetchSubtitlesActively(meta || state.videoMeta);
    }, 650);
  }

  // 接收 MAIN world page-bridge.js 消息
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== BRIDGE_SOURCE) return;
    const { type, payload } = event.data;

    if (type === 'PLAYER_V2_DATA' && payload) {
      const incomingCid = payload.cid ? String(payload.cid) : '';
      const incomingBvid = payload.bvid || '';
      // 若拦截到的播放器响应属于新视频/新分P，先清理旧视频字幕防止残留
      if (
        (incomingCid && state.videoMeta.cid && incomingCid !== String(state.videoMeta.cid)) ||
        (incomingBvid && state.videoMeta.bvid && incomingBvid.toLowerCase() !== String(state.videoMeta.bvid).toLowerCase())
      ) {
        resetForNewVideo({
          aid: payload.aid ? String(payload.aid) : '',
          bvid: incomingBvid,
          cid: incomingCid,
          url: location.href,
        });
      }
      state.lastInterceptedCid = incomingCid || state.lastInterceptedCid;
      if (state.pendingFetchTimer) {
        clearTimeout(state.pendingFetchTimer);
        state.pendingFetchTimer = null;
      }
      state.needLoginSubtitle = false;
      applySubtitleTrackList(payload.subtitles || [], {
        aid: payload.aid ? String(payload.aid) : state.videoMeta.aid,
        bvid: incomingBvid || state.videoMeta.bvid,
        cid: incomingCid || state.videoMeta.cid,
      });
    } else if (type === 'VIDEO_META' && payload) {
      const isDifferentVideo =
        (payload.bvid && state.videoMeta.bvid && payload.bvid.toLowerCase() !== String(state.videoMeta.bvid).toLowerCase()) ||
        (payload.cid && state.videoMeta.cid && String(payload.cid) !== String(state.videoMeta.cid)) ||
        (payload.p && state.videoMeta.p && Number(payload.p) !== Number(state.videoMeta.p));
      if (isDifferentVideo) {
        resetForNewVideo(payload);
      } else {
        state.videoMeta = Object.assign({}, state.videoMeta, payload);
        refreshRoomContext();
        scheduleActiveFallbackFetch(payload);
      }
    } else if (type === 'ROUTE_CHANGED' && payload) {
      const isNewVideo =
        (payload.cid && payload.cid !== state.videoMeta.cid) ||
        (payload.bvid && payload.bvid.toLowerCase() !== String(state.videoMeta.bvid || '').toLowerCase()) ||
        (payload.p && Number(payload.p) !== Number(state.videoMeta.p || 1)) ||
        normalizeVideoRouteKey(payload.url) !== normalizeVideoRouteKey(state.videoMeta.url);
      if (isNewVideo) {
        resetForNewVideo(payload);
        // B 站 SPA 切换后 DOM 和 __INITIAL_STATE__ 往往延迟 400~1200ms 才更新，补采一次最新元数据
        setTimeout(requestVideoMetaFromBridge, 700);
      }
    }
  });

  // 接收 Popup 和 Background Service Worker 消息
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === MSG.GET_PAGE_STATUS) {
      const roomMatch = location.pathname.match(/\/(?:blanc\/)?(\d+)/);
      state.liveHotwords = hotwordTracker.getTopHotwords(12);
      const catHotwords = (state.detectedCategory && state.detectedCategory.hotwords) || [];
      sendResponse({
        ok: true,
        status: {
          isLivePage,
          liveRoomId: state.videoMeta.roomId || (roomMatch ? roomMatch[1] : ''),
          detectedCategoryName: (state.detectedCategory && state.detectedCategory.name) || '通用直播',
          liveHotwords: state.liveHotwords,
          categoryHotwords: catHotwords.slice(0, 8),
          videoMeta: state.videoMeta,
          tracks: state.tracks,
          primaryTrackId: state.primaryTrackId,
          secondaryTrackId: state.secondaryTrackId,
          primaryCueCount: state.primaryCues.length,
          secondaryCueCount: state.secondaryCues.length,
          asrCueCount: state.asrCues.length,
          activeSource: state.activeSource,
          asrRunning: state.asrRunning,
          asrCaptureMode: state.asrCaptureMode,
          asrEffectiveEngine: state.asrEffectiveEngine,
          needLoginSubtitle: state.needLoginSubtitle,
          lastError: state.lastError,
        },
      });
      return false;
    }

    if (message.type === MSG.UPDATE_SETTINGS) {
      state.settings = deepMerge(state.settings, message.payload || {});
      overlay.applySettings(state.settings);
      applyLiveSilentWatch();
      applyLiveLatencyToActiveVad();
      syncLiveBanner();
      refreshBadge();
      renderNow();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MSG.CLEAR_LIVE_HISTORY) {
      clearAsrHistory();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MSG.TOGGLE_HISTORY_DRAWER) {
      overlay.toggleHistoryDrawer();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MSG.OFFSCREEN_AUDIO_LEVEL && message.payload) {
      if (state.asrRunning) {
        overlay.setAudioLevel(message.payload.level);
      }
      return false;
    }

    if (message.type === MSG.SWITCH_TRACK) {
      const { primaryTrackId, secondaryTrackId } = message.payload || {};
      if (primaryTrackId !== undefined) state.primaryTrackId = primaryTrackId;
      if (secondaryTrackId !== undefined) state.secondaryTrackId = secondaryTrackId;
      loadSelectedTracks().then(() => sendResponse({ ok: true }));
      return true;
    }

    if (message.type === MSG.TOGGLE_ASR) {
      const wantStart = message.payload && typeof message.payload.enable === 'boolean' ? message.payload.enable : !state.asrRunning;
      (wantStart ? startAsr() : stopAsr()).then(sendResponse);
      return true;
    }

    if (message.type === MSG.RESET_POSITION) {
      updateSettings({ style: { xPct: 50, yPct: 84, locked: false } }).then(() => {
        overlay.flashEmptyHint('字幕位置已重置为底部居中');
        sendResponse({ ok: true });
      });
      return true;
    }

    if (message.type === MSG.REFRESH_SUBTITLES) {
      state.lastInterceptedCid = '';
      requestVideoMetaFromBridge();
      fetchSubtitlesActively(state.videoMeta).then(() => sendResponse({ ok: true }));
      return true;
    }

    if (message.type === MSG.EXPORT_SUBTITLES) {
      const format = (message.payload && message.payload.format) || 'srt';
      const useAsr = state.activeSource === 'asr' || (state.primaryCues.length === 0 && state.asrCues.length > 0);
      const pCues = useAsr ? state.asrCues : state.primaryCues;
      const sCues = useAsr
        ? state.asrCues
            .filter((c) => c.secondary)
            .map((c) => ({ index: c.index, from: c.from, to: c.to, text: c.secondary }))
        : state.secondaryCues;
      const content = format === 'txt' ? exportToTxt(pCues, sCues) : exportToSrt(pCues, sCues);
      const baseName = (state.videoMeta.title || state.videoMeta.bvid || 'bilibili-subtitle')
        .replace(/[\\/:*?"<>|]/g, '_')
        .slice(0, 60);
      sendResponse({
        ok: Boolean(content),
        content,
        filename: `${baseName}.${format}`,
        error: content ? '' : '当前没有可导出的字幕内容',
      });
      return false;
    }

    if (message.type === MSG.ASR_LIVE_RESULT && message.payload) {
      if (message.payload.isPartial) {
        acceptPartialPreview(message.payload.primary, message.payload.utteranceId || 0, {
          speakerId: message.payload.speakerId || 0,
          speakerChanged: Boolean(message.payload.speakerChanged),
        });
      } else if (Array.isArray(message.payload.segments) && message.payload.segments.length > 1) {
        const segs = message.payload.segments;
        const perDur = (Number(message.payload.durationSec) || 2.0) / segs.length;
        (async () => {
          for (const seg of segs) {
            await acceptAsrResult(seg.primary, '', videoEl ? videoEl.currentTime : 0, perDur, message.payload.utteranceId || 0, {
              speakerId: seg.speakerId || 0,
              speakerChanged: Boolean(seg.speakerChanged),
            });
          }
        })();
      } else {
        acceptAsrResult(
          message.payload.primary,
          message.payload.secondary,
          videoEl ? videoEl.currentTime : 0,
          message.payload.durationSec,
          message.payload.utteranceId || 0,
          {
            speakerId: message.payload.speakerId || 0,
            speakerChanged: Boolean(message.payload.speakerChanged),
          }
        );
      }
      return false;
    }

    if (message.type === MSG.ASR_STATUS_UPDATE && message.payload) {
      state.asrRunning = Boolean(message.payload.running);
      state.asrCaptureMode = message.payload.mode || null;
      if (state.asrRunning) {
        state.activeSource = 'asr';
        state.asrEffectiveEngine = state.settings.asr.engine;
      } else if (state.primaryCues.length > 0) {
        state.activeSource = 'bilibili';
      } else {
        state.activeSource = 'none';
      }
      if (message.payload.error) {
        state.lastError = message.payload.error;
        overlay.showToast(message.payload.error, 3600);
      } else if (message.payload.message) {
        overlay.showToast(message.payload.message);
      }
      syncLiveBanner();
      refreshBadge();
      renderNow();
      return false;
    }

    return false;
  });

  // 跨标签页设置同步
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
    state.settings = deepMerge(DEFAULT_SETTINGS, changes[STORAGE_KEY].newValue || {});
    overlay.applySettings(state.settings);
    applyLiveSilentWatch();
    applyLiveLatencyToActiveVad();
    syncLiveBanner();
    refreshBadge();
    renderNow();
  });

  // 快捷键支持（输入框内自动忽略）
  document.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;

    const key = e.key.toLowerCase();
    if (key === 'h') {
      e.preventDefault();
      overlay.toggleHistoryDrawer();
    } else if (key === 's') {
      e.preventDefault();
      updateSettings({ enabled: !state.settings.enabled });
      overlay.showToast(state.settings.enabled ? '已显示悬浮字幕' : '已隐藏悬浮字幕');
    } else if (key === 'b') {
      e.preventDefault();
      const order = [BILINGUAL_MODE.BOTH, BILINGUAL_MODE.PRIMARY, BILINGUAL_MODE.SECONDARY];
      const next = order[(order.indexOf(state.settings.bilingualMode) + 1) % order.length];
      updateSettings({ bilingualMode: next });
      const labels = { both: '双语对照', primary: '仅主字幕', secondary: '仅副字幕' };
      overlay.showToast(`显示模式：${labels[next]}`);
    } else if (key === 'r') {
      e.preventDefault();
      toggleAsr();
    } else if (key === '[') {
      e.preventDefault();
      const next = Number(((state.settings.timeOffsetSec || 0) - 0.5).toFixed(1));
      updateSettings({ timeOffsetSec: next });
      overlay.showToast(`字幕时间偏移：${next > 0 ? '+' : ''}${next}s`);
    } else if (key === ']') {
      e.preventDefault();
      const next = Number(((state.settings.timeOffsetSec || 0) + 0.5).toFixed(1));
      updateSettings({ timeOffsetSec: next });
      overlay.showToast(`字幕时间偏移：${next > 0 ? '+' : ''}${next}s`);
    }
  });

  function normalizeVideoRouteKey(rawUrl) {
    try {
      const u = new URL(rawUrl || location.href);
      const p = u.searchParams.get('p') || '1';
      const bvidParam = u.searchParams.get('bvid') || '';
      return `${u.pathname}|p=${p}|bvid=${bvidParam}`;
    } catch (_) {
      return String(rawUrl || '');
    }
  }

  function checkUrlChangeFallback() {
    if (normalizeVideoRouteKey(location.href) !== normalizeVideoRouteKey(state.lastKnownUrl)) {
      state.lastKnownUrl = location.href;
      const bvMatch = location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/i);
      const pVal = Number(new URLSearchParams(location.search).get('p') || '1') || 1;
      resetForNewVideo({
        url: location.href,
        bvid: bvMatch ? bvMatch[1] : '',
        p: pVal,
      });
      requestVideoMetaFromBridge();
      setTimeout(requestVideoMetaFromBridge, 800);
    }
  }

  // 初始化入口
  async function init() {
    await loadSettings();
    overlay.startMountWatcher();
    bindVideoElement();
    attachSilentHotwordMiner();
    // B 站 SPA 播放器 / 直播间画质切换可能重建 <video>、静默切 URL 或延迟挂载弹幕容器
    setInterval(() => {
      checkUrlChangeFallback();
      bindVideoElement();
      attachSilentHotwordMiner();
    }, 900);
    requestVideoMetaFromBridge();
    if (isLivePage) {
      // 延迟补采一次，防止直播间标题/分区 DOM 晚于 document_idle 渲染
      setTimeout(requestVideoMetaFromBridge, 2200);
    }
    refreshBadge();
  }

  init();
})();
