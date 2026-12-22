(function () {
  'use strict';

  const {
    STORAGE_KEY,
    DEFAULT_SETTINGS,
    ASR_PRESETS,
    ASR_ENGINE,
    MSG,
    deepMerge,
  } = globalThis.BiliSub;

  const $ = (id) => document.getElementById(id);

  let settings = deepMerge(DEFAULT_SETTINGS, {});
  let activeTab = null;
  let pageStatus = null;
  let toastTimer = null;

  function showToast(msg) {
    if (!msg) return;
    const el = $('popupToast');
    el.textContent = msg;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function hexToRgba(hex, alpha) {
    const clean = String(hex || '#0E1118').replace('#', '');
    const r = parseInt(clean.slice(0, 2), 16) || 14;
    const g = parseInt(clean.slice(2, 4), 16) || 17;
    const b = parseInt(clean.slice(4, 6), 16) || 24;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  async function getActiveTab() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs[0] || null;
  }

  function isBilibiliSupportedUrl(url) {
    if (!url) return false;
    return (
      /^https:\/\/www\.bilibili\.com\/(video|bangumi\/play|list|festival)\//i.test(url) ||
      /^https:\/\/live\.bilibili\.com\/(?:blanc\/)?\d+/i.test(url)
    );
  }

  function isLiveUrl(url) {
    return Boolean(url && /^https:\/\/live\.bilibili\.com\/(?:blanc\/)?\d+/i.test(url));
  }

  async function sendToTab(msg) {
    if (!activeTab || !activeTab.id) return { ok: false, error: '未检测到 B 站视频或直播标签页' };
    try {
      return await chrome.tabs.sendMessage(activeTab.id, msg);
    } catch (err) {
      return { ok: false, error: '当前页面未就绪，请刷新 B 站页面后重试' };
    }
  }

  async function saveSettingsPatch(patch) {
    settings = deepMerge(settings, patch);
    await chrome.storage.local.set({ [STORAGE_KEY]: settings });
    if (activeTab && isBilibiliSupportedUrl(activeTab.url)) {
      sendToTab({ type: MSG.UPDATE_SETTINGS, payload: patch }).catch(() => {});
    }
    syncUiFromSettings();
  }

  function populateAsrPresets() {
    const sel = $('selAsrPreset');
    sel.innerHTML = '';
    for (const [key, preset] of Object.entries(ASR_PRESETS)) {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = preset.label;
      sel.appendChild(opt);
    }
  }

  function syncUiFromSettings() {
    $('chkEnabled').checked = Boolean(settings.enabled);
    $('chkHideNative').checked = Boolean(settings.hideNativeSubtitle);

    // 双语模式分段按钮
    document.querySelectorAll('#bilingualSegment .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.val === settings.bilingualMode);
    });

    // 外观滑块与颜色
    const s = settings.style;
    $('rngFontSize').value = s.fontSize;
    $('valFontSize').textContent = `${s.fontSize}px`;
    $('rngSecFontSize').value = s.secondaryFontSize;
    $('valSecFontSize').textContent = `${s.secondaryFontSize}px`;

    const opPct = Math.round((s.bgOpacity ?? 0.68) * 100);
    $('rngBgOpacity').value = opPct;
    $('valBgOpacity').textContent = `${opPct}%`;

    $('rngBlur').value = s.backdropBlur ?? 8;
    $('valBlur').textContent = `${s.backdropBlur ?? 8}px`;

    const boxW = Number(s.boxWidthPct || 0);
    $('rngBoxWidth').value = boxW >= 24 ? boxW : 20;
    $('valBoxWidth').textContent = boxW >= 24 ? `${boxW}%` : '自适应';

    const boxH = Number(s.boxMinHeightPx || 0);
    $('rngBoxHeight').value = boxH >= 44 ? boxH : 36;
    if (boxH >= 44) {
      const padY = Number(s.boxPadding ?? 10);
      const fs = Number(s.fontSize || 24);
      const primaryH = fs * Number(s.lineHeight || 1.38);
      const prevH = Math.max(12, Math.round(fs * 0.78)) * 1.32 + 2;
      const innerH = Math.max(0, boxH - padY * 2 - 2);
      const estLines =
        innerH < primaryH + prevH * 0.72 ? 1 : Math.max(1, Math.min(10, 1 + Math.floor((innerH - primaryH) / prevH)));
      $('valBoxHeight').textContent = `${boxH}px · ${estLines}行`;
    } else {
      $('valBoxHeight').textContent = '自适应';
    }

    const boxPad = Number(s.boxPadding ?? 10);
    $('rngBoxPadding').value = boxPad;
    $('valBoxPadding').textContent = `${boxPad}px`;

    const offset = Number(settings.timeOffsetSec || 0);
    $('rngOffset').value = offset;
    $('valOffset').textContent = `${offset > 0 ? '+' : ''}${offset.toFixed(1)}s`;

    $('clrPrimary').value = s.primaryColor || '#FFFFFF';
    $('clrSecondary').value = s.secondaryColor || '#FFD56B';
    $('clrBg').value = s.bgColor || '#0E1118';
    $('chkKeepBgEmpty').checked = s.keepBgWhenEmpty !== false;
    $('chkStroke').checked = Boolean(s.textStroke);
    $('chkLocked').checked = Boolean(s.locked);

    // 实时预览框
    const pill = $('previewPill');
    pill.style.background = hexToRgba(s.bgColor, s.bgOpacity ?? 0.68);
    pill.style.backdropFilter = s.backdropBlur > 0 ? `blur(${s.backdropBlur}px)` : 'none';
    pill.style.borderRadius = `${s.borderRadius ?? 12}px`;
    pill.style.width = boxW >= 24 ? `${Math.min(100, Math.round(boxW * 1.04))}%` : 'auto';
    pill.style.minHeight = boxH >= 44 ? `${Math.min(90, Math.round(boxH * 0.45))}px` : '';
    const previewPadY = Math.max(4, Math.round(boxPad * 0.7));
    const previewPadX = Math.round(previewPadY * 1.8);
    pill.style.padding = `${previewPadY}px ${previewPadX}px`;

    const pEl = $('previewPrimary');
    const sEl = $('previewSecondary');
    pEl.style.fontSize = `${Math.min(20, Math.round(s.fontSize * 0.68))}px`;
    pEl.style.color = s.primaryColor;
    sEl.style.fontSize = `${Math.min(16, Math.round(s.secondaryFontSize * 0.68))}px`;
    sEl.style.color = s.secondaryColor;
    const shadow = s.textStroke ? '0 1px 3px rgba(0,0,0,0.9), 0 0 6px rgba(0,0,0,0.65)' : 'none';
    pEl.style.textShadow = shadow;
    sEl.style.textShadow = shadow;
    sEl.classList.toggle('hidden', settings.bilingualMode === 'primary');

    // ASR 设置表单
    const asr = settings.asr;
    $('selAsrPreset').value = asr.preset || 'local_whisper';
    $('inpAsrUrl').value = asr.apiUrl || '';
    $('inpAsrKey').value = asr.apiKey || '';
    $('inpAsrModel').value = asr.model || '';
    $('selAsrLang').value = asr.language || 'zh';
    $('inpAsrPrompt').value = asr.prompt || '';
    $('chkGeminiBilingual').checked = Boolean(asr.geminiBilingual);
    $('inpGeminiTarget').value = asr.geminiTargetLang || '中文';
    $('selWebSpeechLang').value = asr.webSpeechLang || 'zh-CN';
    $('chkAutoFallback').checked = Boolean(settings.autoFallbackToAsr);
    $('chkVocalEnhance').checked = asr.vocalEnhance !== false;
    $('chkLlmRefine').checked = asr.llmRefine ? asr.llmRefine.enabled !== false : true;
    if (document.activeElement !== $('txtCustomDict')) {
      $('txtCustomDict').value = asr.customDictionary || '';
    }

    const isWebSpeech = asr.engine === ASR_ENGINE.WEB_SPEECH;
    const isGemini = asr.engine === ASR_ENGINE.GEMINI;
    $('asrApiFields').classList.toggle('hidden', isWebSpeech);
    $('geminiExtraFields').classList.toggle('hidden', !isGemini);
    $('webSpeechFields').classList.toggle('hidden', !isWebSpeech);

    const presetInfo = ASR_PRESETS[asr.preset];
    $('asrQuickHint').textContent = `当前引擎：${presetInfo ? presetInfo.label : asr.engine}`;

    // 翻译设置
    const tr = settings.translate;
    $('chkTranslateEnabled').checked = Boolean(tr.enabled);
    $('selTranslateProvider').value = tr.provider || 'google_free';
    $('selTranslateTarget').value = tr.targetLang || 'zh-CN';
    $('inpTrUrl').value = tr.apiUrl || '';
    $('inpTrKey').value = tr.apiKey || '';
    $('inpTrModel').value = tr.model || 'gpt-4o-mini';
    $('translateFields').classList.toggle('hidden', !tr.enabled);
    $('translateOpenAiFields').classList.toggle('hidden', tr.provider !== 'openai_compat');

    // 直播实时字幕设置同步
    const ls = settings.liveSubtitle || DEFAULT_SETTINGS.liveSubtitle;
    $('selLiveLatency').value = ls.latencyPreset || 'ultra_fast';
    $('chkSpeakerDiarization').checked = asr.speakerDiarization !== false;
    $('chkLivePartialPreview').checked = ls.partialPreview !== false;
    $('chkLiveSilentWatch').checked = Boolean(ls.silentWatch);
    $('chkLiveSmartBoost').checked = ls.smartContextBoost !== false;
    $('chkLivePrevLine').checked = ls.showPrevLine !== false;
    $('chkLiveAudioMeter').checked = ls.showAudioMeter !== false;
    $('chkLiveFallbackWs').checked = Boolean(ls.fallbackToWebSpeech);
    $('chkLiveAutoStart').checked = Boolean(ls.autoStartOnLive);
    $('chkLiveTranslate').checked = Boolean(tr.enabled);
    if (document.activeElement !== $('inpLiveWhisperUrl')) {
      $('inpLiveWhisperUrl').value = asr.apiUrl || '';
    }
    if (document.activeElement !== $('inpLiveApiKey')) {
      $('inpLiveApiKey').value = asr.apiKey || '';
    }

    const isLocalUrl = /^http:\/\/(127\.0\.0\.1|localhost|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/i.test(
      String(asr.apiUrl || '').trim()
    );
    const activeQuickPreset = isLocalUrl
      ? 'local_sensevoice'
      : asr.preset === 'siliconflow'
      ? 'siliconflow'
      : asr.preset === 'groq'
      ? 'groq'
      : '';
    document.querySelectorAll('#liveEngineSegment .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === activeQuickPreset);
    });

    $('liveLocalUrlBox').classList.toggle('hidden', !isLocalUrl);
    $('liveCloudKeyBox').classList.toggle('hidden', isLocalUrl || asr.engine === ASR_ENGINE.WEB_SPEECH);

    if (isLocalUrl && (asr.preset === 'local_sensevoice' || /sense[-_]?voice/i.test(asr.model || ''))) {
      $('liveEngineHint').textContent = '本地 SenseVoiceSmall：CPU ~100ms 极速出字、不限流、免 Key 自动拉起';
      $('liveKeyLinkHint').textContent = '';
    } else if (asr.preset === 'groq') {
      $('liveEngineHint').textContent = 'Groq whisper-large-v3-turbo：免费额度高、中英混杂顶级准确率（~0.3s）';
      $('lblLiveApiKey').textContent = 'Groq API Key（以 gsk_ 开头，填完即生效）';
      $('liveKeyLinkHint').innerHTML =
        '免费获取 Key：<a href="https://console.groq.com/keys" target="_blank" style="color:#7cd8ff;">console.groq.com/keys</a>';
    } else if (asr.preset === 'siliconflow') {
      $('liveEngineHint').textContent = '硅基流动 SenseVoiceSmall：国内直连、中文直播口语极准且免费';
      $('lblLiveApiKey').textContent = '硅基流动 API Key（以 sk- 开头，填完即生效）';
      $('liveKeyLinkHint').innerHTML =
        '免费获取 Key：<a href="https://cloud.siliconflow.cn/account/ak" target="_blank" style="color:#7cd8ff;">cloud.siliconflow.cn/account/ak</a>';
    } else if (isLocalUrl) {
      $('liveEngineHint').textContent = '本地 Whisper Server：完全离线免 Key，支持自动拉起';
      $('liveKeyLinkHint').textContent = '';
    } else {
      $('liveEngineHint').textContent = `当前引擎：${presetInfo ? presetInfo.label : asr.engine}`;
      $('lblLiveApiKey').textContent = 'API Key';
      $('liveKeyLinkHint').textContent = '';
    }
  }

  function renderPageStatus() {
    const dot = $('statusDot');
    const title = $('statusTitle');
    const desc = $('statusDesc');
    const trackSection = $('trackSection');
    const btnAsr = $('btnToggleAsr');

    // 直播实时字幕标签页状态卡
    const liveDot = $('liveDot');
    const liveTitle = $('liveStatusTitle');
    const liveDesc = $('liveStatusDesc');
    const btnLiveToggle = $('btnLiveToggleAsr');

    if (pageStatus && pageStatus.asrRunning) {
      btnLiveToggle.textContent = '停止直播实时字幕';
      btnLiveToggle.classList.add('running');
    } else {
      btnLiveToggle.textContent = '开启直播实时字幕';
      btnLiveToggle.classList.remove('running');
    }

    if (pageStatus && pageStatus.isLivePage) {
      $('valDetectedCategory').textContent = pageStatus.detectedCategoryName || '通用直播';
      const chipsEl = $('hotwordChips');
      chipsEl.innerHTML = '';
      const liveWords = Array.isArray(pageStatus.liveHotwords) ? pageStatus.liveHotwords.slice(0, 8) : [];
      const domainWords = Array.isArray(pageStatus.categoryHotwords) ? pageStatus.categoryHotwords.slice(0, 6) : [];
      for (const w of liveWords) {
        const sp = document.createElement('span');
        sp.className = 'chip';
        sp.title = '从当前直播弹幕动态挖掘的高频词';
        sp.textContent = w;
        chipsEl.appendChild(sp);
      }
      for (const w of domainWords) {
        if (liveWords.includes(w)) continue;
        const sp = document.createElement('span');
        sp.className = 'chip domain';
        sp.title = '当前直播品类内置领域词';
        sp.textContent = w;
        chipsEl.appendChild(sp);
      }
      if (chipsEl.children.length === 0) {
        chipsEl.innerHTML = '<span class="chip muted">正在收集直播弹幕高频词…</span>';
      }

      if (pageStatus.asrRunning) {
        liveDot.className = 'dot asr';
        const modeMap = {
          video_capture: '直播内录实时字幕中',
          tab_capture: '标签页捕获实时字幕中',
          web_speech: '浏览器实时语音字幕中',
        };
        liveTitle.textContent = `直播间 #${pageStatus.liveRoomId || ''} · ${modeMap[pageStatus.asrCaptureMode] || '实时转写中'}`;
        liveDesc.textContent = `已实时转写 ${pageStatus.asrCueCount || 0} 句 · 字幕条可在直播画面内自由拖拽`;
      } else {
        liveDot.className = 'dot bilibili';
        liveTitle.textContent = `直播间 #${pageStatus.liveRoomId || ''} · 实时字幕就绪`;
        liveDesc.textContent = '点击下方「开启直播实时字幕」或直播画面右上角按钮立即出字。';
      }
    } else if (activeTab && isLiveUrl(activeTab.url)) {
      liveDot.className = 'dot error';
      liveTitle.textContent = '直播间未连接';
      liveDesc.textContent = '如刚刚更新或重载了插件，请刷新当前 B 站直播间页面。';
    } else {
      liveDot.className = 'dot';
      liveTitle.textContent = '未在 B 站直播间';
      liveDesc.textContent = '打开 live.bilibili.com 直播间后可一键开启低延迟实时字幕。';
    }

    if (!activeTab || !isBilibiliSupportedUrl(activeTab.url)) {
      dot.className = 'dot';
      title.textContent = '非 B 站视频或直播页';
      desc.textContent = '请打开 bilibili.com/video/... 或 live.bilibili.com/... 后使用。';
      trackSection.classList.add('hidden');
      return;
    }

    if (!pageStatus) {
      dot.className = 'dot error';
      title.textContent = '未连接到播放器';
      desc.textContent = '如果你刚刚安装或重载了插件，请刷新当前 B 站标签页。';
      trackSection.classList.add('hidden');
      return;
    }

    // 更新 ASR 按钮状态
    if (pageStatus.asrRunning) {
      btnAsr.textContent = '停止实时语音识别';
      btnAsr.classList.add('running');
    } else {
      btnAsr.textContent = '启动实时语音识别';
      btnAsr.classList.remove('running');
    }

    if (pageStatus.asrRunning) {
      dot.className = 'dot asr';
      const modeMap = {
        video_capture: '视频内录音频实时转写中',
        tab_capture: '标签页音频实时转写中',
        web_speech: '浏览器原生语音识别中',
      };
      title.textContent = modeMap[pageStatus.asrCaptureMode] || '实时语音识别运行中';
      desc.textContent = `已转写 ${pageStatus.asrCueCount || 0} 句 · 字幕实时显示在视频画面内`;
    } else if (pageStatus.isLivePage) {
      dot.className = 'dot bilibili';
      title.textContent = `B 站直播间 #${pageStatus.liveRoomId || ''}`;
      desc.textContent = '直播实时字幕就绪，点击下方按钮或切换「直播字幕」标签页立即开启';
    } else if (pageStatus.primaryCueCount > 0) {
      dot.className = 'dot bilibili';
      title.textContent = `已加载 B 站字幕（${pageStatus.tracks.length} 条轨道）`;
      desc.textContent = `主轨 ${pageStatus.primaryCueCount} 句${
        pageStatus.secondaryCueCount > 0 ? ` · 副轨 ${pageStatus.secondaryCueCount} 句` : ''
      }`;
    } else if (pageStatus.needLoginSubtitle) {
      dot.className = 'dot error';
      title.textContent = '需要登录 B 站查看 AI 字幕';
      desc.textContent = '当前未登录 B 站账号，可登录 B 站或直接开启下方实时语音识别。';
    } else {
      dot.className = 'dot';
      title.textContent = '该视频暂无 B 站官方/AI 字幕';
      desc.textContent = '可点击下方「启动实时语音识别」或「标签页捕获」实时生成字幕。';
    }

    // 渲染轨道下拉框
    const tracks = pageStatus.tracks || [];
    if (tracks.length > 0) {
      trackSection.classList.remove('hidden');
      const selP = $('selPrimaryTrack');
      const selS = $('selSecondaryTrack');
      selP.innerHTML = '';
      selS.innerHTML = '';

      const noneOpt = document.createElement('option');
      noneOpt.value = '';
      noneOpt.textContent = '无（关闭副字幕）';
      selS.appendChild(noneOpt);

      for (const t of tracks) {
        const label = `${t.lanDoc}${t.isAi ? ' (AI)' : ''}`;
        const opt1 = document.createElement('option');
        opt1.value = t.id;
        opt1.textContent = label;
        selP.appendChild(opt1);

        const opt2 = document.createElement('option');
        opt2.value = t.id;
        opt2.textContent = label;
        selS.appendChild(opt2);
      }

      selP.value = pageStatus.primaryTrackId || '';
      selS.value = pageStatus.secondaryTrackId || '';
    } else {
      trackSection.classList.add('hidden');
    }
  }

  async function refreshPageStatus() {
    if (!activeTab || !isBilibiliSupportedUrl(activeTab.url)) {
      pageStatus = null;
      renderPageStatus();
      return;
    }
    const res = await sendToTab({ type: MSG.GET_PAGE_STATUS });
    pageStatus = res && res.ok ? res.status : null;
    renderPageStatus();
  }

  function bindEvents() {
    // Tabs 切换
    document.querySelectorAll('.tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
        tabBtn.classList.add('active');
        $(`tab-${tabBtn.dataset.tab}`).classList.add('active');
      });
    });

    // 主开关 & 原生字幕隐藏
    $('chkEnabled').addEventListener('change', (e) => {
      saveSettingsPatch({ enabled: e.target.checked });
    });

    $('chkHideNative').addEventListener('change', (e) => {
      saveSettingsPatch({ hideNativeSubtitle: e.target.checked });
    });

    // 双语模式切换
    document.querySelectorAll('#bilingualSegment .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        saveSettingsPatch({ bilingualMode: btn.dataset.val });
      });
    });

    // 轨道切换
    $('selPrimaryTrack').addEventListener('change', async (e) => {
      await sendToTab({ type: MSG.SWITCH_TRACK, payload: { primaryTrackId: e.target.value } });
      await refreshPageStatus();
      showToast('已切换主字幕轨道');
    });

    $('selSecondaryTrack').addEventListener('change', async (e) => {
      await sendToTab({ type: MSG.SWITCH_TRACK, payload: { secondaryTrackId: e.target.value } });
      await refreshPageStatus();
      showToast('已切换副字幕轨道');
    });

    // 刷新字幕
    $('btnRefresh').addEventListener('click', async () => {
      await sendToTab({ type: MSG.REFRESH_SUBTITLES });
      await refreshPageStatus();
      showToast('已刷新字幕状态');
    });

    // 实时语音识别（页面内捕获或 Web Speech）
    $('btnToggleAsr').addEventListener('click', async () => {
      if (!activeTab || !isBilibiliSupportedUrl(activeTab.url)) {
        showToast('请先打开 B 站视频或直播页');
        return;
      }
      const res = await sendToTab({ type: MSG.TOGGLE_ASR });
      if (res && !res.ok && res.error) {
        showToast(res.error);
      }
      await refreshPageStatus();
    });

    // MV3 tabCapture 标签页音频捕获（绕过视频流限制）
    $('btnTabCaptureAsr').addEventListener('click', async () => {
      if (!activeTab || !activeTab.id || !isBilibiliSupportedUrl(activeTab.url)) {
        showToast('请先打开 B 站视频或直播页');
        return;
      }
      if (settings.asr.engine === ASR_ENGINE.WEB_SPEECH) {
        showToast('标签页捕获需配合 Whisper 或 Gemini 引擎使用');
        return;
      }
      if (pageStatus && pageStatus.asrRunning && pageStatus.asrCaptureMode === 'tab_capture') {
        await chrome.runtime.sendMessage({ type: MSG.STOP_TAB_CAPTURE_ASR });
        showToast('已停止标签页音频捕获');
      } else {
        const res = await chrome.runtime.sendMessage({
          type: MSG.START_TAB_CAPTURE_ASR,
          payload: { tabId: activeTab.id },
        });
        if (res && res.ok) {
          showToast('标签页实时语音识别已启动');
        } else {
          showToast((res && res.error) || '启动标签页捕获失败');
        }
      }
      setTimeout(refreshPageStatus, 300);
    });

    // 重置位置 & 导出字幕
    $('btnResetPos').addEventListener('click', async () => {
      await sendToTab({ type: MSG.RESET_POSITION });
      showToast('悬浮字幕位置已重置');
    });

    const handleExport = async (format) => {
      const res = await sendToTab({ type: MSG.EXPORT_SUBTITLES, payload: { format } });
      if (!res || !res.ok || !res.content) {
        showToast((res && res.error) || '暂无可导出的字幕');
        return;
      }
      const blob = new Blob([res.content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename || `bilibili-subtitle.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`已导出 ${format.toUpperCase()} 字幕`);
    };

    $('btnExportSrt').addEventListener('click', () => handleExport('srt'));
    $('btnExportTxt').addEventListener('click', () => handleExport('txt'));

    // 直播实时字幕标签页事件
    $('btnLiveToggleAsr').addEventListener('click', async () => {
      if (!activeTab || !isBilibiliSupportedUrl(activeTab.url)) {
        showToast('请先打开 B 站直播间或视频页');
        return;
      }
      const res = await sendToTab({ type: MSG.TOGGLE_ASR });
      if (res && !res.ok && res.error) {
        showToast(res.error);
      }
      await refreshPageStatus();
    });

    $('btnLiveTabCapture').addEventListener('click', async () => {
      if (!activeTab || !activeTab.id || !isBilibiliSupportedUrl(activeTab.url)) {
        showToast('请先打开 B 站直播间');
        return;
      }
      if (settings.asr.engine === ASR_ENGINE.WEB_SPEECH) {
        showToast('标签页捕获需配合 Whisper 或 Gemini 引擎使用');
        return;
      }
      if (pageStatus && pageStatus.asrRunning && pageStatus.asrCaptureMode === 'tab_capture') {
        await chrome.runtime.sendMessage({ type: MSG.STOP_TAB_CAPTURE_ASR });
        showToast('已停止直播标签页音频捕获');
      } else {
        const res = await chrome.runtime.sendMessage({
          type: MSG.START_TAB_CAPTURE_ASR,
          payload: { tabId: activeTab.id, isLive: true },
        });
        showToast(res && res.ok ? '直播标签页实时字幕已启动' : (res && res.error) || '启动失败');
      }
      setTimeout(refreshPageStatus, 300);
    });

    $('btnLiveHistory').addEventListener('click', async () => {
      await sendToTab({ type: MSG.TOGGLE_HISTORY_DRAWER });
    });

    $('selLiveLatency').addEventListener('change', (e) => {
      saveSettingsPatch({ liveSubtitle: { latencyPreset: e.target.value } });
      showToast('已实时切换分片延迟策略');
    });
    $('chkSpeakerDiarization').addEventListener('change', (e) => {
      saveSettingsPatch({ asr: { speakerDiarization: e.target.checked } });
      showToast(e.target.checked ? '已开启按音色自动断行与说话人编号' : '已关闭说话人音色区分');
    });
    $('chkLivePartialPreview').addEventListener('change', (e) => {
      saveSettingsPatch({ liveSubtitle: { partialPreview: e.target.checked } });
      showToast(e.target.checked ? '已开启边说边出流式预览（首字延迟最低）' : '已关闭流式预览，仅在断句后上屏');
    });
    $('chkLiveSilentWatch').addEventListener('change', (e) => {
      saveSettingsPatch({ liveSubtitle: { silentWatch: e.target.checked } });
      showToast(e.target.checked ? '已开启静音看播内录（扬声器静音，持续内录）' : '已恢复直播正常出声');
    });
    $('chkLiveSmartBoost').addEventListener('change', (e) => {
      saveSettingsPatch({ liveSubtitle: { smartContextBoost: e.target.checked } });
      showToast(e.target.checked ? '已开启场景词库与弹幕高频词增强' : '已关闭场景与热词增强');
    });

    // 直播标签页一键切换云端免费预设 / 本地 Whisper
    document.querySelectorAll('#liveEngineSegment .seg-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const presetKey = btn.dataset.preset;
        const preset = ASR_PRESETS[presetKey];
        if (!preset) return;
        await saveSettingsPatch({
          asr: {
            preset: presetKey,
            engine: preset.engine,
            apiUrl: preset.apiUrl,
            model: preset.model,
          },
        });
        if (presetKey !== 'local_whisper' && presetKey !== 'local_sensevoice') {
          chrome.runtime.sendMessage({ type: MSG.STOP_LOCAL_WHISPER }).catch(() => {});
        }
        showToast(`已切换为：${preset.label.split('（')[0]}`);
      });
    });

    $('inpLiveApiKey').addEventListener('change', async (e) => {
      const key = e.target.value.trim();
      await saveSettingsPatch({ asr: { apiKey: key } });
      showToast(key ? 'API Key 已保存，可点击「测试连接」验证' : '已清空 API Key');
    });

    $('btnLiveTestCloud').addEventListener('click', async () => {
      const key = $('inpLiveApiKey').value.trim();
      if (!key) {
        showToast('请先粘贴免费 API Key');
        return;
      }
      if (key !== settings.asr.apiKey) {
        await saveSettingsPatch({ asr: { apiKey: key } });
      }
      await runConnectionTest();
    });
    $('inpLiveWhisperUrl').addEventListener('change', (e) => {
      const nextUrl = e.target.value.trim();
      if (!nextUrl) return;
      saveSettingsPatch({
        asr: {
          preset: nextUrl.includes('/inference')
            ? 'whisper_cpp'
            : /\/asr(\?|$)/i.test(nextUrl)
            ? 'whisper_asr_webservice'
            : 'local_whisper',
          engine: ASR_ENGINE.OPENAI_COMPAT,
          apiUrl: nextUrl,
        },
      });
      showToast('已保存本地 Whisper Server 地址');
    });

    async function runConnectionTest(customUrl) {
      const testCfg = Object.assign({}, settings.asr, customUrl ? { apiUrl: customUrl, engine: ASR_ENGINE.OPENAI_COMPAT } : {});
      showToast('正在测试 Whisper Server 连接…');
      const res = await chrome.runtime.sendMessage({
        type: MSG.TEST_ASR_CONNECTION,
        payload: { asrConfig: testCfg },
      });
      if (res && res.ok) {
        showToast(`连接成功！响应耗时 ${res.latencyMs}ms`);
      } else {
        showToast((res && res.error) || '连接失败，请确认本地 Whisper Server 已启动');
      }
    }

    $('btnLiveTestWhisper').addEventListener('click', async () => {
      const url = $('inpLiveWhisperUrl').value.trim();
      if (url && url !== settings.asr.apiUrl) {
        await saveSettingsPatch({
          asr: { engine: ASR_ENGINE.OPENAI_COMPAT, apiUrl: url },
        });
      }
      await runConnectionTest(url);
    });
    $('chkLivePrevLine').addEventListener('change', (e) => {
      saveSettingsPatch({ liveSubtitle: { showPrevLine: e.target.checked } });
    });
    $('chkLiveAudioMeter').addEventListener('change', (e) => {
      saveSettingsPatch({ liveSubtitle: { showAudioMeter: e.target.checked } });
    });
    $('chkLiveFallbackWs').addEventListener('change', (e) => {
      saveSettingsPatch({ liveSubtitle: { fallbackToWebSpeech: e.target.checked } });
    });
    $('chkLiveAutoStart').addEventListener('change', (e) => {
      saveSettingsPatch({ liveSubtitle: { autoStartOnLive: e.target.checked } });
    });
    $('chkLiveTranslate').addEventListener('change', (e) => {
      saveSettingsPatch({ translate: { enabled: e.target.checked } });
    });
    $('btnLiveClearHistory').addEventListener('click', async () => {
      await sendToTab({ type: MSG.CLEAR_LIVE_HISTORY });
      showToast('已清空直播字幕记录');
      await refreshPageStatus();
    });
    $('btnLiveExportSrt').addEventListener('click', () => handleExport('srt'));
    $('btnLiveExportTxt').addEventListener('click', () => handleExport('txt'));

    // 外观滑块实时生效
    $('rngFontSize').addEventListener('input', (e) => {
      saveSettingsPatch({ style: { fontSize: Number(e.target.value) } });
    });
    $('rngSecFontSize').addEventListener('input', (e) => {
      saveSettingsPatch({ style: { secondaryFontSize: Number(e.target.value) } });
    });
    $('rngBgOpacity').addEventListener('input', (e) => {
      saveSettingsPatch({ style: { bgOpacity: Number(e.target.value) / 100 } });
    });
    $('rngBlur').addEventListener('input', (e) => {
      saveSettingsPatch({ style: { backdropBlur: Number(e.target.value) } });
    });
    $('rngBoxWidth').addEventListener('input', (e) => {
      const val = Number(e.target.value);
      saveSettingsPatch({ style: { boxWidthPct: val <= 20 ? 0 : val } });
    });
    $('rngBoxHeight').addEventListener('input', (e) => {
      const val = Number(e.target.value);
      saveSettingsPatch({ style: { boxMinHeightPx: val <= 36 ? 0 : val } });
    });
    $('rngBoxPadding').addEventListener('input', (e) => {
      saveSettingsPatch({ style: { boxPadding: Number(e.target.value) } });
    });
    $('btnResetBoxSize').addEventListener('click', () => {
      saveSettingsPatch({ style: { boxWidthPct: 0, boxMinHeightPx: 0, boxPadding: 10 } });
      showToast('字幕框大小已恢复自适应');
    });
    $('btnResetPosStyle').addEventListener('click', async () => {
      await sendToTab({ type: MSG.RESET_POSITION });
      showToast('悬浮字幕位置已重置');
    });
    $('rngOffset').addEventListener('input', (e) => {
      saveSettingsPatch({ timeOffsetSec: Number(e.target.value) });
    });

    $('clrPrimary').addEventListener('input', (e) => {
      saveSettingsPatch({ style: { primaryColor: e.target.value } });
    });
    $('clrSecondary').addEventListener('input', (e) => {
      saveSettingsPatch({ style: { secondaryColor: e.target.value } });
    });
    $('clrBg').addEventListener('input', (e) => {
      saveSettingsPatch({ style: { bgColor: e.target.value } });
    });
    $('chkKeepBgEmpty').addEventListener('change', (e) => {
      saveSettingsPatch({ style: { keepBgWhenEmpty: e.target.checked } });
    });
    $('chkStroke').addEventListener('change', (e) => {
      saveSettingsPatch({ style: { textStroke: e.target.checked } });
    });
    $('chkLocked').addEventListener('change', (e) => {
      saveSettingsPatch({ style: { locked: e.target.checked } });
    });

    // ASR 预设切换
    $('selAsrPreset').addEventListener('change', (e) => {
      const presetKey = e.target.value;
      const preset = ASR_PRESETS[presetKey];
      if (!preset) return;
      settings.asr.preset = presetKey;
      settings.asr.engine = preset.engine;
      settings.asr.apiUrl = preset.apiUrl;
      settings.asr.model = preset.model;
      syncUiFromSettings();
    });

    $('chkTranslateEnabled').addEventListener('change', (e) => {
      settings.translate.enabled = e.target.checked;
      syncUiFromSettings();
    });

    $('selTranslateProvider').addEventListener('change', (e) => {
      settings.translate.provider = e.target.value;
      syncUiFromSettings();
    });

    $('chkVocalEnhance').addEventListener('change', (e) => {
      saveSettingsPatch({ asr: { vocalEnhance: e.target.checked } });
      showToast(e.target.checked ? '已开启人声增强滤波与重叠防吞字' : '已关闭人声增强滤波');
    });
    $('chkLlmRefine').addEventListener('change', (e) => {
      saveSettingsPatch({ asr: { llmRefine: { enabled: e.target.checked } } });
      showToast(e.target.checked ? '已开启极速小模型上下文纠错' : '已关闭小模型上下文纠错');
    });
    $('txtCustomDict').addEventListener('change', (e) => {
      saveSettingsPatch({ asr: { customDictionary: e.target.value.trim() } });
      showToast('自定义热词与纠错本已保存并生效');
    });

    $('btnSaveAsr').addEventListener('click', async () => {
      const presetKey = $('selAsrPreset').value;
      const preset = ASR_PRESETS[presetKey] || {};
      await saveSettingsPatch({
        autoFallbackToAsr: $('chkAutoFallback').checked,
        asr: {
          preset: presetKey,
          engine: preset.engine || settings.asr.engine,
          apiUrl: $('inpAsrUrl').value.trim(),
          apiKey: $('inpAsrKey').value.trim(),
          model: $('inpAsrModel').value.trim(),
          language: $('selAsrLang').value,
          prompt: $('inpAsrPrompt').value.trim(),
          vocalEnhance: $('chkVocalEnhance').checked,
          customDictionary: $('txtCustomDict').value.trim(),
          llmRefine: {
            enabled: $('chkLlmRefine').checked,
          },
          geminiBilingual: $('chkGeminiBilingual').checked,
          geminiTargetLang: $('inpGeminiTarget').value.trim() || '中文',
          webSpeechLang: $('selWebSpeechLang').value,
        },
        translate: {
          enabled: $('chkTranslateEnabled').checked,
          provider: $('selTranslateProvider').value,
          targetLang: $('selTranslateTarget').value,
          apiUrl: $('inpTrUrl').value.trim(),
          apiKey: $('inpTrKey').value.trim(),
          model: $('inpTrModel').value.trim() || 'gpt-4o-mini',
        },
      });
      showToast('语音识别与翻译配置已保存');
    });

    $('btnTestAsr').addEventListener('click', async () => {
      await $('btnSaveAsr').click();
      await runConnectionTest();
    });
  }

  async function init() {
    populateAsrPresets();
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    settings = deepMerge(DEFAULT_SETTINGS, stored[STORAGE_KEY] || {});
    activeTab = await getActiveTab();
    syncUiFromSettings();
    bindEvents();
    // 在直播间打开 Popup 时自动切换到「直播弹幕」标签页
    if (activeTab && isLiveUrl(activeTab.url)) {
      document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'live'));
      document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-live'));
    }
    await refreshPageStatus();
  }

  init();
})();
