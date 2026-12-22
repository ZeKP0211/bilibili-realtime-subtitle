(function (root) {
  'use strict';

  const BiliSub = (root.BiliSub = root.BiliSub || {});

  const STORAGE_KEY = 'biliSubSettingsV1';
  const NATIVE_HOST_NAME = 'com.bilisub.whisper_host';

  const SOURCE_MODE = {
    AUTO: 'auto',         // 优先 B 站自带字幕，无字幕时提示或按设置自动切换 ASR
    BILIBILI: 'bilibili', // 仅使用 B 站自带 CC / AI 字幕
    ASR: 'asr',           // 实时语音识别转写
  };

  const ASR_ENGINE = {
    OPENAI_COMPAT: 'openai_compat', // OpenAI Whisper / Groq / SiliconFlow SenseVoice / 本地 Whisper Server
    GEMINI: 'gemini',               // Google Gemini Audio 多模态直出转写（支持一步双语）
    WEB_SPEECH: 'web_speech',       // 浏览器原生 Web Speech API（免费免 Key，使用麦克风/系统混音）
  };

  const BILINGUAL_MODE = {
    BOTH: 'both',           // 主 + 副双语上下显示
    PRIMARY: 'primary',     // 仅显示主字幕
    SECONDARY: 'secondary', // 仅显示副字幕
  };

  const ASR_PRESETS = {
    local_sensevoice: {
      label: '本地 SenseVoiceSmall（CPU ~100ms 极速免Key）',
      engine: ASR_ENGINE.OPENAI_COMPAT,
      apiUrl: 'http://127.0.0.1:8000/v1/audio/transcriptions',
      model: 'sensevoice',
    },
    local_whisper: {
      label: '本地 Whisper Server (faster-whisper / OpenAI 兼容)',
      engine: ASR_ENGINE.OPENAI_COMPAT,
      apiUrl: 'http://127.0.0.1:8000/v1/audio/transcriptions',
      model: 'whisper-1',
    },
    whisper_cpp: {
      label: '本地 whisper.cpp Server (/inference)',
      engine: ASR_ENGINE.OPENAI_COMPAT,
      apiUrl: 'http://127.0.0.1:8080/inference',
      model: 'whisper-1',
    },
    whisper_asr_webservice: {
      label: '本地 whisper-asr-webservice (/asr)',
      engine: ASR_ENGINE.OPENAI_COMPAT,
      apiUrl: 'http://127.0.0.1:9000/asr',
      model: 'whisper-1',
    },
    groq: {
      label: 'Groq Whisper（云端极速）',
      engine: ASR_ENGINE.OPENAI_COMPAT,
      apiUrl: 'https://api.groq.com/openai/v1/audio/transcriptions',
      model: 'whisper-large-v3-turbo',
    },
    siliconflow: {
      label: '硅基流动 SenseVoice（云端中文极快）',
      engine: ASR_ENGINE.OPENAI_COMPAT,
      apiUrl: 'https://api.siliconflow.cn/v1/audio/transcriptions',
      model: 'FunAudioLLM/SenseVoiceSmall',
    },
    openai: {
      label: 'OpenAI Whisper（云端）',
      engine: ASR_ENGINE.OPENAI_COMPAT,
      apiUrl: 'https://api.openai.com/v1/audio/transcriptions',
      model: 'whisper-1',
    },
    gemini: {
      label: 'Google Gemini Flash（支持直出双语）',
      engine: ASR_ENGINE.GEMINI,
      apiUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-flash',
    },
    web_speech: {
      label: '浏览器原生语音识别（需麦克风/系统混音）',
      engine: ASR_ENGINE.WEB_SPEECH,
      apiUrl: '',
      model: '',
    },
  };

  const DEFAULT_SETTINGS = {
    enabled: true,
    sourceMode: SOURCE_MODE.AUTO,
    autoFallbackToAsr: false, // 当视频无 B 站字幕且已配置 ASR 时是否自动启动语音识别
    hideNativeSubtitle: true, // 开启悬浮字幕时自动隐藏 B 站原生字幕条避免重叠
    bilingualMode: BILINGUAL_MODE.BOTH,
    preferredPrimaryLang: 'zh',
    preferredSecondaryLang: 'en',
    timeOffsetSec: 0,

    // 悬浮字幕条外观与位置
    style: {
      xPct: 50,            // 中心点 X 百分比（0-100）
      yPct: 84,            // 底部对齐基准 Y 百分比（0-100）
      maxWidthPct: 82,     // 自动宽度模式下的最大占比
      boxWidthPct: 0,      // 字幕框固定宽度占比（0=自动适应文字，25~96=自定义宽度%）
      boxMinHeightPx: 0,   // 字幕框最小高度 px（0=自动适应文字，48~240=自定义高度）
      boxPadding: 10,      // 字幕框内边距系数 px（影响上下/左右留白）
      fontSize: 24,        // 主字幕字号 px
      secondaryFontSize: 18, // 副字幕字号 px
      primaryColor: '#FFFFFF',
      secondaryColor: '#FFD56B',
      bgColor: '#0E1118',
      bgOpacity: 0.68,     // 背景透明度 0 ~ 1
      backdropBlur: 8,     // 毛玻璃模糊 px
      borderRadius: 12,    // 圆角 px
      lineHeight: 1.38,
      textStroke: true,    // 文字描边/阴影增强对比度
      fontWeight: 600,
      locked: false,       // 锁定位置防止误拖拽
      keepBgWhenEmpty: true, // 无语音/字幕空档时保持背景框不消失
    },

    // 实时语音识别 (ASR) 配置（默认本地极速 SenseVoiceSmall，同步支持 Groq / 硅基云端 / 本地 Whisper）
    asr: {
      preset: 'local_sensevoice',
      engine: ASR_ENGINE.OPENAI_COMPAT,
      apiUrl: 'http://127.0.0.1:8000/v1/audio/transcriptions',
      apiKey: '',
      model: 'sensevoice',
      language: 'zh',           // 'auto' | 'zh' | 'en' | 'ja' | 'ko'
      prompt: '以下是普通话直播的简体中文字幕。', // 引导输出简体中文与标点
      geminiBilingual: true,    // Gemini 模式下直接输出原文 + 译文双语
      geminiTargetLang: '中文',  // Gemini 双语翻译目标语言
      chunkMinSec: 2.0,         // 最短语音分片时长
      chunkMaxSec: 5.5,         // 最长语音分片时长
      silenceMs: 480,           // 静音断句阈值 ms
      overlapMs: 450,           // 连续语音分片重叠时长 ms（防跨段吞字）
      vadThreshold: 0.012,      // 静音能量阈值 RMS
      vocalEnhance: true,       // 人声频段滤波 + 动态增益压缩（抗游戏音效/BGM 干扰）
      speakerDiarization: true, // 本地中文声纹识别：按音色不同自动断行，并在行首显示说话人轻色点与编号
      customDictionary: '',     // 自定义热词与纠错本（支持纯词条或 错词=正词，换行/逗号分隔）
      llmRefine: {
        enabled: true,          // 极速小模型上下文实时纠错（复用当前云端 Key，无 Key 时自动跳过）
        provider: 'auto',       // 'auto' | 'custom'
        apiUrl: '',
        apiKey: '',
        model: '',
      },
      webSpeechLang: 'zh-CN',   // Web Speech 识别语言
    },

    // 可选副字幕实时翻译（仅在单轨 B 站字幕或非 Gemini ASR 模式下，用户主动开启时生效）
    translate: {
      enabled: false,
      targetLang: 'zh-CN',      // 目标语言代码：zh-CN / en / ja / ko
      provider: 'google_free',  // 'google_free' | 'openai_compat'
      apiUrl: 'https://api.openai.com/v1/chat/completions',
      apiKey: '',
      model: 'gpt-4o-mini',
    },

    // 直播与视频实时字幕低延迟配置
    liveSubtitle: {
      latencyPreset: 'ultra_fast', // 'ultra_fast' | 'fast' | 'balanced' | 'accurate'
      partialPreview: true,        // 边说边出流式预览：说话中途先出草稿，停顿/切分后定稿
      silentWatch: false,          // 静音看播内录：关闭扬声器出声，仍持续满电平内录直播音频转字幕
      smartContextBoost: true,     // 自动识别直播间分区与弹幕高频词，动态增强 Prompt 与同音词纠错
      autoStartOnLive: false,      // 进入直播间后自动开启实时字幕
      showPrevLine: true,          // 双行滚动：上方淡显上一句，防止直播语速快漏看
      showAudioMeter: true,        // 在悬浮字幕条显示实时音频电平指示器
      fallbackToWebSpeech: false,  // 仅在用户主动启用时降级为浏览器麦克风识别，默认纯内录零弹窗
      liveHoldSec: 8.5,            // 单句字幕最长停留秒数
    },
  };

  const LIVE_LATENCY_PRESETS = {
    ultra_fast: {
      label: '流式整句 (0.5s 边说边出 · 整句定稿)',
      chunkMinSec: 1.6,
      chunkMaxSec: 5.5,
      silenceMs: 520,
      overlapMs: 320,
      preRollMs: 220,
      partialMinMs: 450,
      partialIntervalMs: 480,
    },
    fast: {
      label: '均衡整句 (1.9~6.5s · 减少换行)',
      chunkMinSec: 1.9,
      chunkMaxSec: 6.5,
      silenceMs: 600,
      overlapMs: 350,
      preRollMs: 220,
      partialMinMs: 550,
      partialIntervalMs: 620,
    },
    balanced: {
      label: '长句连贯 (2.3~7.5s)',
      chunkMinSec: 2.3,
      chunkMaxSec: 7.5,
      silenceMs: 680,
      overlapMs: 380,
      preRollMs: 240,
      partialMinMs: 700,
      partialIntervalMs: 800,
    },
    accurate: {
      label: '超长精修 (2.8~9.0s · 仅整句上屏)',
      chunkMinSec: 2.8,
      chunkMaxSec: 9.0,
      silenceMs: 800,
      overlapMs: 420,
      preRollMs: 280,
      partialMinMs: 0,
      partialIntervalMs: 0,
    },
  };

  const MSG = {
    // Content -> Background
    FETCH_BILIBILI_SUBTITLE_LIST: 'FETCH_BILIBILI_SUBTITLE_LIST',
    FETCH_SUBTITLE_JSON: 'FETCH_SUBTITLE_JSON',
    ASR_TRANSCRIBE_WAV: 'ASR_TRANSCRIBE_WAV',
    TEST_ASR_CONNECTION: 'TEST_ASR_CONNECTION',
    ENSURE_LOCAL_WHISPER: 'ENSURE_LOCAL_WHISPER',
    STOP_LOCAL_WHISPER: 'STOP_LOCAL_WHISPER',
    RESET_LOCAL_SPEAKERS: 'RESET_LOCAL_SPEAKERS',
    TRANSLATE_TEXT: 'TRANSLATE_TEXT',
    REFINE_SUBTITLE_TEXT: 'REFINE_SUBTITLE_TEXT',
    START_TAB_CAPTURE_ASR: 'START_TAB_CAPTURE_ASR',
    STOP_TAB_CAPTURE_ASR: 'STOP_TAB_CAPTURE_ASR',
    SET_TAB_CAPTURE_SILENT: 'SET_TAB_CAPTURE_SILENT',
    UPDATE_LIVE_CONTEXT_PROMPT: 'UPDATE_LIVE_CONTEXT_PROMPT',

    // Popup -> Content / Background
    GET_PAGE_STATUS: 'GET_PAGE_STATUS',
    UPDATE_SETTINGS: 'UPDATE_SETTINGS',
    SWITCH_TRACK: 'SWITCH_TRACK',
    TOGGLE_ASR: 'TOGGLE_ASR',
    RESET_POSITION: 'RESET_POSITION',
    EXPORT_SUBTITLES: 'EXPORT_SUBTITLES',
    REFRESH_SUBTITLES: 'REFRESH_SUBTITLES',
    CLEAR_LIVE_HISTORY: 'CLEAR_LIVE_HISTORY',
    TOGGLE_HISTORY_DRAWER: 'TOGGLE_HISTORY_DRAWER',
    OFFSCREEN_AUDIO_LEVEL: 'OFFSCREEN_AUDIO_LEVEL',

    // Background / Offscreen -> Content
    OFFSCREEN_START_CAPTURE: 'OFFSCREEN_START_CAPTURE',
    OFFSCREEN_STOP_CAPTURE: 'OFFSCREEN_STOP_CAPTURE',
    OFFSCREEN_SET_SILENT: 'OFFSCREEN_SET_SILENT',
    OFFSCREEN_AUDIO_CHUNK: 'OFFSCREEN_AUDIO_CHUNK',
    OFFSCREEN_CAPTURE_ERROR: 'OFFSCREEN_CAPTURE_ERROR',
    ASR_LIVE_RESULT: 'ASR_LIVE_RESULT',
    ASR_STATUS_UPDATE: 'ASR_STATUS_UPDATE',
  };

  function deepMerge(base, patch) {
    if (!patch || typeof patch !== 'object') return structuredCloneFallback(base);
    const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
    for (const key of Object.keys(patch)) {
      const val = patch[key];
      if (val && typeof val === 'object' && !Array.isArray(val) && base && typeof base[key] === 'object' && !Array.isArray(base[key])) {
        out[key] = deepMerge(base[key], val);
      } else if (val !== undefined) {
        out[key] = val;
      }
    }
    return out;
  }

  function structuredCloneFallback(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  BiliSub.STORAGE_KEY = STORAGE_KEY;
  BiliSub.NATIVE_HOST_NAME = NATIVE_HOST_NAME;
  BiliSub.SOURCE_MODE = SOURCE_MODE;
  BiliSub.ASR_ENGINE = ASR_ENGINE;
  BiliSub.BILINGUAL_MODE = BILINGUAL_MODE;
  BiliSub.ASR_PRESETS = ASR_PRESETS;
  BiliSub.LIVE_LATENCY_PRESETS = LIVE_LATENCY_PRESETS;
  BiliSub.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
  BiliSub.MSG = MSG;
  BiliSub.deepMerge = deepMerge;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      STORAGE_KEY,
      NATIVE_HOST_NAME,
      SOURCE_MODE,
      ASR_ENGINE,
      BILINGUAL_MODE,
      ASR_PRESETS,
      LIVE_LATENCY_PRESETS,
      DEFAULT_SETTINGS,
      MSG,
      deepMerge,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
