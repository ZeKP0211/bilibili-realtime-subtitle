(function (root) {
  'use strict';

  const BiliSub = (root.BiliSub = root.BiliSub || {});

  function hexToRgba(hex, alpha) {
    const clean = String(hex || '#0E1118').replace('#', '').trim();
    let r = 14, g = 17, b = 24;
    if (clean.length === 3) {
      r = parseInt(clean[0] + clean[0], 16);
      g = parseInt(clean[1] + clean[1], 16);
      b = parseInt(clean[2] + clean[2], 16);
    } else if (clean.length >= 6) {
      r = parseInt(clean.slice(0, 2), 16);
      g = parseInt(clean.slice(2, 4), 16);
      b = parseInt(clean.slice(4, 6), 16);
    }
    const a = Math.max(0, Math.min(1, Number(alpha ?? 0.68)));
    return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
  }

  function findPlayerContainer() {
    if (document.fullscreenElement) {
      return document.fullscreenElement;
    }
    const selectors = [
      '.bpx-player-video-area',
      '.bpx-player-primary-area',
      '#bilibili-player .bpx-player-container',
      '#bilibili-player',
      '.bilibili-player-video-wrap',
      '#live-player',
      '.live-player-mounter',
      '.bilibili-live-player-video-area',
      '.web-player-inject-wrap',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.clientWidth > 120 && el.clientHeight > 80) {
        return el;
      }
    }
    return null;
  }

  class SubtitleOverlayUI {
    constructor(callbacks = {}) {
      this.cb = callbacks;
      this.isLivePage = Boolean(callbacks.isLivePage);
      this.host = null;
      this.shadow = null;
      this.container = null;
      this.settings = BiliSub.deepMerge(BiliSub.DEFAULT_SETTINGS, {});
      this.currentPrimary = '';
      this.currentSecondary = '';
      this.currentPrimarySpeakerId = 0;
      this.currentPrevLines = [];
      this.liveBannerState = {
        active: false,
      };
      this.historyItems = [];
      this.historyOpen = false;
      this.badgeState = {
        mode: 'idle', // 'bilibili' | 'asr' | 'empty' | 'error' | 'idle'
        label: '字幕',
        asrRunning: false,
      };
      this.toastTimer = null;

      this.dragging = false;
      this.dragStartX = 0;
      this.dragStartY = 0;
      this.dragStartXPct = 50;
      this.dragStartYPct = 84;

      this.resizing = false;
      this.resizeDir = ''; // 'w' | 'e' | 'n' | 's' | 'se' | 'sw'
      this.resizeStartX = 0;
      this.resizeStartY = 0;
      this.resizeStartWidthPx = 0;
      this.resizeStartHeightPx = 0;

      this._mountTimer = null;
      this._boundFullscreen = () => this.ensureMounted();
      this._nativeStyleEl = null;

      this._createHost();
      document.addEventListener('fullscreenchange', this._boundFullscreen);
      document.addEventListener('webkitfullscreenchange', this._boundFullscreen);
    }

    _createHost() {
      const host = document.createElement('div');
      host.id = 'bili-sub-pro-overlay-host';
      host.style.cssText =
        'position:absolute;inset:0;pointer-events:none;z-index:68;overflow:hidden;user-select:none;';

      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `
        <style>
          :host {
            all: initial;
            position: absolute;
            inset: 0;
            pointer-events: none;
            z-index: 68;
            font-family: "PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          }

          * {
            box-sizing: border-box;
          }

          /* 悬浮状态胶囊（播放器右上角，平时极淡，悬停高亮） */
          .corner-dock {
            position: absolute;
            top: 14px;
            right: 16px;
            display: flex;
            align-items: center;
            gap: 6px;
            pointer-events: auto;
            opacity: 0.28;
            transition: opacity 0.2s ease, transform 0.2s ease;
            z-index: 20;
          }
          .corner-dock:hover,
          .corner-dock.prominent {
            opacity: 0.96;
          }
          .dock-chip {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 5px 10px;
            border-radius: 999px;
            background: rgba(15, 18, 26, 0.78);
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            border: 1px solid rgba(255, 255, 255, 0.16);
            color: #f3f6fc;
            font-size: 12px;
            font-weight: 500;
            line-height: 1;
            cursor: pointer;
            box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);
            transition: background 0.15s ease, border-color 0.15s ease, transform 0.12s ease;
          }
          .dock-chip:hover {
            background: rgba(24, 29, 42, 0.92);
            border-color: rgba(251, 114, 153, 0.65);
          }
          .dock-chip:active {
            transform: scale(0.96);
          }
          .dock-dot {
            width: 7px;
            height: 7px;
            border-radius: 50%;
            background: #9aa4b8;
            flex-shrink: 0;
          }
          .dock-dot.bilibili { background: #23ade5; box-shadow: 0 0 6px #23ade5; }
          .dock-dot.asr { background: #fb7299; box-shadow: 0 0 8px #fb7299; animation: pulse 1.4s infinite; }
          .dock-dot.error { background: #ff5c5c; }
          @keyframes pulse {
            0%, 100% { opacity: 1; transform: scale(1); }
            50% { opacity: 0.45; transform: scale(0.8); }
          }

          /* 悬浮字幕主容器（以中心 X、底部 Y 百分比定位） */
          .subtitle-wrap {
            position: absolute;
            left: 50%;
            top: 84%;
            transform: translate(-50%, -100%);
            max-width: 82%;
            display: flex;
            flex-direction: column;
            align-items: center;
            pointer-events: none;
            transition: opacity 0.16s ease;
            z-index: 10;
          }
          .subtitle-wrap.hidden {
            display: none !important;
          }
          .subtitle-wrap.empty:not(.show-empty):not(.dragging):not(.resizing):not(.live-active):not(.keep-bg) {
            opacity: 0;
          }
          .subtitle-wrap.keep-bg.auto-width {
            min-width: 36%;
          }
          .subtitle-wrap.keep-bg .subtitle-box {
            min-width: 100%;
          }
          .subtitle-wrap.dragging,
          .subtitle-wrap.resizing {
            transition: none;
          }

          /* 字幕框右上角极简实时声轨电平指示器 */
          .audio-meter {
            position: absolute;
            top: 7px;
            right: 10px;
            display: none;
            align-items: flex-end;
            gap: 2.5px;
            height: 13px;
            pointer-events: none;
            opacity: 0.88;
            z-index: 4;
          }
          .subtitle-wrap.live-active .audio-meter {
            display: inline-flex;
          }
          .subtitle-wrap.live-active .audio-meter.hidden {
            display: none;
          }
          .meter-bar {
            width: 3px;
            height: 3px;
            border-radius: 2px;
            background: #23ade5;
            transition: height 0.09s ease;
          }

          .prev-lines {
            width: 100%;
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 2px;
            margin-bottom: 3px;
            padding: 0 22px;
          }
          .subtitle-box.has-prev {
            justify-content: flex-end;
          }
          .prev-lines:empty {
            display: none;
          }
          .line-prev-item {
            margin: 0;
            max-width: 100%;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            line-height: 1.32;
            font-size: 16px;
            color: rgba(226, 234, 248, 0.66);
          }

          /* 轻量说话人颜色小圆点 + 编号（行首低干扰区分不同音色说话人） */
          .spk-badge {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            margin-right: 7px;
            padding: 1px 6px 1px 5px;
            border-radius: 999px;
            background: rgba(255, 255, 255, 0.09);
            border: 1px solid rgba(255, 255, 255, 0.12);
            font-size: 0.52em;
            font-weight: 600;
            line-height: 1.2;
            vertical-align: 0.12em;
            color: rgba(235, 242, 255, 0.82);
            text-shadow: none !important;
            font-variant-numeric: tabular-nums;
          }
          .spk-badge.sm {
            margin-right: 5px;
            padding: 0 5px 0 4px;
            font-size: 0.66em;
            opacity: 0.85;
          }
          .spk-dot {
            width: 6px;
            height: 6px;
            border-radius: 50%;
            flex-shrink: 0;
            display: inline-block;
          }
          .spk-badge.sm .spk-dot {
            width: 5px;
            height: 5px;
          }
          .spk-1 .spk-dot { background: #38bdf8; box-shadow: 0 0 6px rgba(56, 189, 248, 0.75); }
          .spk-2 .spk-dot { background: #fb7299; box-shadow: 0 0 6px rgba(251, 114, 153, 0.75); }
          .spk-3 .spk-dot { background: #facc15; box-shadow: 0 0 6px rgba(250, 204, 21, 0.75); }
          .spk-4 .spk-dot { background: #4ade80; box-shadow: 0 0 6px rgba(74, 222, 128, 0.75); }
          .spk-5 .spk-dot { background: #c084fc; box-shadow: 0 0 6px rgba(192, 132, 252, 0.75); }
          .spk-6 .spk-dot { background: #fb923c; box-shadow: 0 0 6px rgba(251, 146, 60, 0.75); }

          /* 直播字幕历史记录抽屉 */
          .history-drawer {
            position: absolute;
            right: 16px;
            bottom: 66px;
            width: 340px;
            max-width: 82%;
            max-height: 280px;
            display: none;
            flex-direction: column;
            border-radius: 14px;
            background: rgba(14, 18, 28, 0.88);
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            border: 1px solid rgba(255, 255, 255, 0.14);
            box-shadow: 0 12px 32px rgba(0, 0, 0, 0.48);
            pointer-events: auto;
            overflow: hidden;
            z-index: 26;
          }
          .history-drawer.open {
            display: flex;
          }
          .history-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 8px 11px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.09);
            background: rgba(255, 255, 255, 0.04);
            font-size: 12px;
            font-weight: 600;
            color: #eef3fc;
          }
          .history-actions {
            display: inline-flex;
            gap: 4px;
          }
          .history-list {
            overflow-y: auto;
            padding: 8px 10px;
            display: flex;
            flex-direction: column;
            gap: 7px;
            max-height: 230px;
          }
          .history-list::-webkit-scrollbar {
            width: 4px;
          }
          .history-list::-webkit-scrollbar-thumb {
            background: rgba(255, 255, 255, 0.2);
            border-radius: 99px;
          }
          .history-row {
            font-size: 12.5px;
            line-height: 1.4;
            color: #eef3fc;
            word-break: break-word;
          }
          .history-time {
            font-size: 10.5px;
            color: #7cd8ff;
            margin-right: 6px;
            font-variant-numeric: tabular-nums;
          }
          .history-sec {
            display: block;
            margin-top: 2px;
            color: #ffd56b;
            font-size: 11.5px;
          }
          .history-empty {
            text-align: center;
            font-size: 12px;
            color: rgba(215, 226, 244, 0.65);
            padding: 18px 8px;
          }

          /* 鼠标悬停字幕条时浮现的微控制栏 */
          .mini-toolbar {
            display: flex;
            align-items: center;
            gap: 4px;
            margin-bottom: 6px;
            padding: 4px 7px;
            border-radius: 999px;
            background: rgba(14, 18, 27, 0.88);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            border: 1px solid rgba(255, 255, 255, 0.16);
            box-shadow: 0 6px 20px rgba(0, 0, 0, 0.36);
            pointer-events: auto;
            opacity: 0;
            transform: translateY(4px);
            transition: opacity 0.16s ease, transform 0.16s ease;
          }
          .subtitle-wrap:hover .mini-toolbar,
          .subtitle-wrap.dragging .mini-toolbar,
          .subtitle-wrap.resizing .mini-toolbar,
          .subtitle-wrap.show-empty .mini-toolbar {
            opacity: 1;
            transform: translateY(0);
          }

          .tb-btn {
            appearance: none;
            border: none;
            background: transparent;
            color: #e6ecf7;
            font-size: 11px;
            font-weight: 500;
            padding: 4px 7px;
            border-radius: 999px;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            gap: 3px;
            white-space: nowrap;
            transition: background 0.14s ease, color 0.14s ease;
          }
          .tb-btn:hover {
            background: rgba(255, 255, 255, 0.14);
            color: #ffffff;
          }
          .tb-btn.active {
            background: rgba(251, 114, 153, 0.25);
            color: #ff9ab7;
          }
          .tb-sep {
            width: 1px;
            height: 12px;
            background: rgba(255, 255, 255, 0.15);
            margin: 0 1px;
          }
          .drag-handle {
            cursor: grab;
            color: #9fb0cc;
            padding: 4px 6px;
            font-size: 12px;
            letter-spacing: -1px;
          }
          .drag-handle:active {
            cursor: grabbing;
          }

          /* 字幕卡片本体 */
          .subtitle-box {
            position: relative;
            pointer-events: auto;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            padding: 10px 20px;
            border-radius: 12px;
            background: rgba(14, 17, 24, 0.68);
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            border: 1px solid rgba(255, 255, 255, 0.08);
            text-align: center;
            cursor: grab;
            transition: border-color 0.15s ease, box-shadow 0.15s ease;
            max-width: 100%;
            word-break: break-word;
          }
          .subtitle-box:hover {
            border-color: rgba(255, 255, 255, 0.28);
            box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
          }
          .subtitle-box.locked {
            cursor: default;
          }
          .subtitle-wrap.dragging .subtitle-box,
          .subtitle-wrap.resizing .subtitle-box {
            border-color: #fb7299;
            box-shadow: 0 0 0 2px rgba(251, 114, 153, 0.35), 0 10px 30px rgba(0, 0, 0, 0.45);
          }
          .subtitle-wrap.dragging .subtitle-box {
            cursor: grabbing;
          }

          /* 字幕框拖拽缩放手柄（悬停或缩放时显示，锁定时隐藏） */
          .resize-handle {
            position: absolute;
            z-index: 6;
            opacity: 0;
            transition: opacity 0.15s ease, background 0.15s ease;
            pointer-events: auto;
          }
          .subtitle-box:hover .resize-handle,
          .subtitle-wrap.resizing .resize-handle {
            opacity: 1;
          }
          .subtitle-box.locked .resize-handle {
            display: none !important;
          }

          .rh-w,
          .rh-e {
            top: 18%;
            bottom: 18%;
            width: 8px;
            cursor: ew-resize;
            display: flex;
            align-items: center;
            justify-content: center;
          }
          .rh-w { left: -3px; }
          .rh-e { right: -3px; }
          .rh-w::after,
          .rh-e::after {
            content: "";
            width: 3px;
            height: 24px;
            max-height: 60%;
            border-radius: 99px;
            background: rgba(255, 255, 255, 0.48);
          }
          .rh-w:hover::after,
          .rh-e:hover::after {
            background: #fb7299;
          }

          .rh-s {
            left: 22%;
            right: 22%;
            bottom: -3px;
            height: 8px;
            cursor: ns-resize;
            display: flex;
            align-items: center;
            justify-content: center;
          }
          .rh-s::after {
            content: "";
            height: 3px;
            width: 28px;
            border-radius: 99px;
            background: rgba(255, 255, 255, 0.45);
          }
          .rh-s:hover::after {
            background: #fb7299;
          }

          .rh-se {
            right: 2px;
            bottom: 2px;
            width: 14px;
            height: 14px;
            cursor: nwse-resize;
          }
          .rh-se::after {
            content: "";
            position: absolute;
            right: 2px;
            bottom: 2px;
            width: 8px;
            height: 8px;
            border-right: 2.5px solid rgba(255, 255, 255, 0.65);
            border-bottom: 2.5px solid rgba(255, 255, 255, 0.65);
            border-radius: 0 0 3px 0;
          }
          .rh-se:hover::after {
            border-color: #fb7299;
          }

          .rh-sw {
            left: 2px;
            bottom: 2px;
            width: 14px;
            height: 14px;
            cursor: nesw-resize;
          }
          .rh-sw::after {
            content: "";
            position: absolute;
            left: 2px;
            bottom: 2px;
            width: 8px;
            height: 8px;
            border-left: 2.5px solid rgba(255, 255, 255, 0.65);
            border-bottom: 2.5px solid rgba(255, 255, 255, 0.65);
            border-radius: 0 0 0 3px;
          }
          .rh-sw:hover::after {
            border-color: #fb7299;
          }

          .size-badge {
            position: absolute;
            top: -24px;
            right: 4px;
            padding: 2px 7px;
            border-radius: 999px;
            background: rgba(15, 19, 30, 0.92);
            border: 1px solid rgba(251, 114, 153, 0.6);
            color: #ffd1df;
            font-size: 10.5px;
            font-weight: 600;
            white-space: nowrap;
            pointer-events: none;
            display: none;
          }
          .subtitle-wrap.resizing .size-badge {
            display: inline-block;
          }

          .line-primary,
          .line-secondary {
            margin: 0;
            white-space: pre-wrap;
            line-height: 1.38;
          }
          .line-primary {
            font-size: 24px;
            font-weight: 600;
            color: #ffffff;
          }
          .line-secondary {
            font-size: 18px;
            font-weight: 500;
            color: #ffd56b;
            margin-top: 4px;
          }
          .line-primary:empty,
          .line-secondary:empty {
            display: none;
          }
          .with-stroke .line-primary,
          .with-stroke .line-secondary {
            text-shadow:
              0 1px 3px rgba(0, 0, 0, 0.92),
              0 0 8px rgba(0, 0, 0, 0.72),
              1px 1px 0 rgba(0, 0, 0, 0.78),
              -1px -1px 0 rgba(0, 0, 0, 0.78);
          }

          .empty-placeholder {
            font-size: 13px;
            color: rgba(235, 241, 252, 0.85);
            display: none;
          }
          .subtitle-wrap.empty.show-empty .empty-placeholder {
            display: block;
          }

          /* 轻提示 Toast */
          .toast {
            position: absolute;
            top: 52px;
            right: 16px;
            max-width: 300px;
            padding: 8px 13px;
            border-radius: 10px;
            background: rgba(15, 18, 28, 0.9);
            border: 1px solid rgba(251, 114, 153, 0.42);
            color: #f4f7fc;
            font-size: 12px;
            line-height: 1.45;
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
            opacity: 0;
            transform: translateY(-6px);
            pointer-events: none;
            transition: opacity 0.2s ease, transform 0.2s ease;
            z-index: 30;
          }
          .toast.show {
            opacity: 1;
            transform: translateY(0);
          }
        </style>

        <div class="corner-dock" id="cornerDock">
          <button class="dock-chip" id="btnDockToggle" title="显示/隐藏悬浮字幕 (Alt+S)">
            <span class="dock-dot" id="dockDot"></span>
            <span id="dockLabel">字幕</span>
          </button>
          <button class="dock-chip" id="btnDockAsr" title="开启/关闭实时语音识别 (Alt+R)">
            <span id="dockAsrLabel">语音识别</span>
          </button>
        </div>

        <div class="toast" id="toast"></div>

        <div class="subtitle-wrap empty" id="subtitleWrap">
          <div class="mini-toolbar" id="miniToolbar">
            <span class="drag-handle" id="dragHandle" title="按住拖拽字幕位置">⋮⋮</span>
            <span class="tb-sep"></span>
            <button class="tb-btn" id="btnBilingual" title="切换双语/主/副显示 (Alt+B)">双语</button>
            <button class="tb-btn" id="btnFontDown" title="减小字号">A-</button>
            <button class="tb-btn" id="btnFontUp" title="增大字号">A+</button>
            <span class="tb-sep"></span>
            <button class="tb-btn" id="btnOffsetDown" title="字幕提前 0.5 秒 (Alt+[)">-0.5s</button>
            <button class="tb-btn" id="btnOffsetUp" title="字幕延后 0.5 秒 (Alt+])">+0.5s</button>
            <span class="tb-sep"></span>
            <button class="tb-btn" id="btnLock" title="锁定/解锁拖拽位置">解锁</button>
            <button class="tb-btn" id="btnHistory" title="查看实时字幕历史记录">记录</button>
            <button class="tb-btn" id="btnAsrToggle" title="切换实时语音识别 (Alt+R)">语音识别</button>
            <button class="tb-btn" id="btnHide" title="隐藏字幕条 (Alt+S)">隐藏</button>
          </div>
          <div class="subtitle-box with-stroke" id="subtitleBox">
            <span class="audio-meter" id="audioMeter" title="实时声轨电平">
              <span class="meter-bar" id="mBar0"></span>
              <span class="meter-bar" id="mBar1"></span>
              <span class="meter-bar" id="mBar2"></span>
              <span class="meter-bar" id="mBar3"></span>
            </span>
            <div class="prev-lines" id="prevLines"></div>
            <p class="line-primary" id="linePrimary"></p>
            <p class="line-secondary" id="lineSecondary"></p>
            <div class="empty-placeholder" id="emptyPlaceholder">拖动此字幕条可调整位置，拖拽边缘可调整大小与行数</div>
            <span class="size-badge" id="sizeBadge"></span>
            <div class="resize-handle rh-w" data-dir="w" title="左右拖拽调整字幕框宽度（双击恢复自动）"></div>
            <div class="resize-handle rh-e" data-dir="e" title="左右拖拽调整字幕框宽度（双击恢复自动）"></div>
            <div class="resize-handle rh-s" data-dir="s" title="上下拖拽调整字幕框高度（双击恢复自动）"></div>
            <div class="resize-handle rh-se" data-dir="se" title="拖拽角落同时调整字幕框宽高（双击恢复自动）"></div>
            <div class="resize-handle rh-sw" data-dir="sw" title="拖拽角落同时调整字幕框宽高（双击恢复自动）"></div>
          </div>
        </div>

        <div class="history-drawer" id="historyDrawer">
          <div class="history-head">
            <span id="historyTitle">实时字幕记录 (0)</span>
            <div class="history-actions">
              <button class="tb-btn" id="btnHistoryCopy">复制</button>
              <button class="tb-btn" id="btnHistoryClear">清空</button>
              <button class="tb-btn" id="btnHistoryClose">关闭</button>
            </div>
          </div>
          <div class="history-list" id="historyList">
            <div class="history-empty">暂无实时转写记录</div>
          </div>
        </div>
      `;

      this.host = host;
      this.shadow = shadow;
      this._cacheElements();
      this._bindEvents();
    }

    _cacheElements() {
      const $ = (id) => this.shadow.getElementById(id);
      this.els = {
        cornerDock: $('cornerDock'),
        btnDockToggle: $('btnDockToggle'),
        dockDot: $('dockDot'),
        dockLabel: $('dockLabel'),
        btnDockAsr: $('btnDockAsr'),
        dockAsrLabel: $('dockAsrLabel'),
        toast: $('toast'),
        subtitleWrap: $('subtitleWrap'),
        miniToolbar: $('miniToolbar'),
        dragHandle: $('dragHandle'),
        subtitleBox: $('subtitleBox'),
        audioMeter: $('audioMeter'),
        meterBars: [$('mBar0'), $('mBar1'), $('mBar2'), $('mBar3')],
        prevLines: $('prevLines'),
        linePrimary: $('linePrimary'),
        lineSecondary: $('lineSecondary'),
        emptyPlaceholder: $('emptyPlaceholder'),
        sizeBadge: $('sizeBadge'),
        resizeHandles: Array.from(this.shadow.querySelectorAll('.resize-handle')),
        btnBilingual: $('btnBilingual'),
        btnFontDown: $('btnFontDown'),
        btnFontUp: $('btnFontUp'),
        btnOffsetDown: $('btnOffsetDown'),
        btnOffsetUp: $('btnOffsetUp'),
        btnLock: $('btnLock'),
        btnHistory: $('btnHistory'),
        btnAsrToggle: $('btnAsrToggle'),
        btnHide: $('btnHide'),
        historyDrawer: $('historyDrawer'),
        historyTitle: $('historyTitle'),
        historyList: $('historyList'),
        btnHistoryCopy: $('btnHistoryCopy'),
        btnHistoryClear: $('btnHistoryClear'),
        btnHistoryClose: $('btnHistoryClose'),
      };
    }

    _bindEvents() {
      const stopBubble = (e) => {
        e.stopPropagation();
      };

      // 阻止事件穿透给 B 站播放器（避免点击工具栏或拖拽字幕触发视频暂停/全屏）
      for (const el of [this.els.subtitleBox, this.els.miniToolbar, this.els.cornerDock, this.els.historyDrawer]) {
        el.addEventListener('click', stopBubble);
        el.addEventListener('dblclick', stopBubble);
        el.addEventListener('mousedown', stopBubble);
      }
      this.els.historyDrawer.addEventListener('wheel', stopBubble, { passive: true });

      // 拖拽逻辑（字幕框本体 + 拖拽手柄均可拖动）
      const startDrag = (e) => {
        if (e.button !== 0) return;
        if (this.settings.style.locked) return;
        if (e.target && e.target.closest && e.target.closest('.resize-handle')) return;
        e.preventDefault();
        e.stopPropagation();

        const rect = this.host.getBoundingClientRect();
        if (!rect.width || !rect.height) return;

        this.dragging = true;
        this.dragStartX = e.clientX;
        this.dragStartY = e.clientY;
        this.dragStartXPct = Number(this.settings.style.xPct ?? 50);
        this.dragStartYPct = Number(this.settings.style.yPct ?? 84);
        this.els.subtitleWrap.classList.add('dragging');
        e.currentTarget.setPointerCapture(e.pointerId);
      };

      const onDragMove = (e) => {
        if (!this.dragging) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = this.host.getBoundingClientRect();
        if (!rect.width || !rect.height) return;

        const dxPct = ((e.clientX - this.dragStartX) / rect.width) * 100;
        const dyPct = ((e.clientY - this.dragStartY) / rect.height) * 100;
        const nextX = Math.max(8, Math.min(92, this.dragStartXPct + dxPct));
        const nextY = Math.max(12, Math.min(97, this.dragStartYPct + dyPct));

        this.settings.style.xPct = Number(nextX.toFixed(2));
        this.settings.style.yPct = Number(nextY.toFixed(2));
        this._applyPosition();
      };

      const endDrag = (e) => {
        if (!this.dragging) return;
        this.dragging = false;
        this.els.subtitleWrap.classList.remove('dragging');
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch (_) {}
        if (this.cb.onStyleChange) {
          this.cb.onStyleChange({
            xPct: this.settings.style.xPct,
            yPct: this.settings.style.yPct,
          });
        }
      };

      for (const handle of [this.els.subtitleBox, this.els.dragHandle]) {
        handle.addEventListener('pointerdown', startDrag);
        handle.addEventListener('pointermove', onDragMove);
        handle.addEventListener('pointerup', endDrag);
        handle.addEventListener('pointercancel', endDrag);
      }

      // 字幕框边缘/角落拖拽缩放逻辑
      const startResize = (e) => {
        if (e.button !== 0 || this.settings.style.locked) return;
        e.preventDefault();
        e.stopPropagation();

        const boxRect = this.els.subtitleBox.getBoundingClientRect();
        const hostRect = this.host.getBoundingClientRect();
        if (!hostRect.width || !hostRect.height) return;

        this.resizing = true;
        this.resizeDir = e.currentTarget.dataset.dir || 'se';
        this.resizeStartX = e.clientX;
        this.resizeStartY = e.clientY;
        this.resizeStartWidthPx = boxRect.width;
        this.resizeStartHeightPx = boxRect.height;
        this.els.subtitleWrap.classList.add('resizing');
        e.currentTarget.setPointerCapture(e.pointerId);
        this._updateSizeBadge();
      };

      const onResizeMove = (e) => {
        if (!this.resizing) return;
        e.preventDefault();
        e.stopPropagation();

        const hostRect = this.host.getBoundingClientRect();
        if (!hostRect.width || !hostRect.height) return;

        const dx = e.clientX - this.resizeStartX;
        const dy = e.clientY - this.resizeStartY;
        const dir = this.resizeDir;

        if (dir.includes('e') || dir.includes('w')) {
          // 居中字幕框对称缩放：单边拖 dx，总宽变化 2 * dx
          const deltaW = dir.includes('e') ? dx * 2 : -dx * 2;
          const nextWidthPx = Math.max(hostRect.width * 0.24, Math.min(hostRect.width * 0.96, this.resizeStartWidthPx + deltaW));
          this.settings.style.boxWidthPct = Math.round((nextWidthPx / hostRect.width) * 100);
        }

        if (dir.includes('s')) {
          const nextHeightPx = Math.round(Math.max(44, Math.min(360, this.resizeStartHeightPx + dy)));
          this.settings.style.boxMinHeightPx = nextHeightPx;
        }

        this._applyBoxSize();
        this._renderText();
        this._updateSizeBadge();
      };

      const endResize = (e) => {
        if (!this.resizing) return;
        this.resizing = false;
        this.els.subtitleWrap.classList.remove('resizing');
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch (_) {}
        if (this.cb.onStyleChange) {
          this.cb.onStyleChange({
            boxWidthPct: this.settings.style.boxWidthPct,
            boxMinHeightPx: this.settings.style.boxMinHeightPx,
          });
        }
      };

      const resetResizeOnDblClick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.settings.style.boxWidthPct = 0;
        this.settings.style.boxMinHeightPx = 0;
        this._applyBoxSize();
        this._renderText();
        if (this.cb.onStyleChange) {
          this.cb.onStyleChange({ boxWidthPct: 0, boxMinHeightPx: 0 });
        }
        this.showToast('字幕框尺寸与行数已恢复自动适应');
      };

      for (const rh of this.els.resizeHandles) {
        rh.addEventListener('pointerdown', startResize);
        rh.addEventListener('pointermove', onResizeMove);
        rh.addEventListener('pointerup', endResize);
        rh.addEventListener('pointercancel', endResize);
        rh.addEventListener('dblclick', resetResizeOnDblClick);
      }

      // 顶部 Dock 按钮
      this.els.btnDockToggle.addEventListener('click', () => {
        if (this.cb.onToggleEnabled) this.cb.onToggleEnabled();
      });

      this.els.btnDockAsr.addEventListener('click', () => {
        if (this.cb.onToggleAsr) this.cb.onToggleAsr();
      });

      // 微控制栏按钮
      this.els.btnBilingual.addEventListener('click', () => {
        if (this.cb.onCycleBilingual) this.cb.onCycleBilingual();
      });

      this.els.btnFontDown.addEventListener('click', () => {
        const next = Math.max(14, (this.settings.style.fontSize || 24) - 2);
        const nextSec = Math.max(12, (this.settings.style.secondaryFontSize || 18) - 2);
        if (this.cb.onStyleChange) this.cb.onStyleChange({ fontSize: next, secondaryFontSize: nextSec });
      });

      this.els.btnFontUp.addEventListener('click', () => {
        const next = Math.min(48, (this.settings.style.fontSize || 24) + 2);
        const nextSec = Math.min(38, (this.settings.style.secondaryFontSize || 18) + 2);
        if (this.cb.onStyleChange) this.cb.onStyleChange({ fontSize: next, secondaryFontSize: nextSec });
      });

      this.els.btnOffsetDown.addEventListener('click', () => {
        if (this.cb.onOffsetDelta) this.cb.onOffsetDelta(-0.5);
      });

      this.els.btnOffsetUp.addEventListener('click', () => {
        if (this.cb.onOffsetDelta) this.cb.onOffsetDelta(0.5);
      });

      this.els.btnLock.addEventListener('click', () => {
        const locked = !this.settings.style.locked;
        if (this.cb.onStyleChange) this.cb.onStyleChange({ locked });
        this.showToast(locked ? '已锁定字幕位置' : '已解锁字幕位置，可自由拖拽');
      });

      this.els.btnAsrToggle.addEventListener('click', () => {
        if (this.cb.onToggleAsr) this.cb.onToggleAsr();
      });

      this.els.btnHistory.addEventListener('click', () => {
        this.toggleHistoryDrawer();
      });

      this.els.btnHistoryClose.addEventListener('click', () => {
        this.setHistoryDrawerOpen(false);
      });

      this.els.btnHistoryClear.addEventListener('click', () => {
        if (this.cb.onClearHistory) this.cb.onClearHistory();
      });

      this.els.btnHistoryCopy.addEventListener('click', () => {
        const text = this.historyItems
          .map((item) => (item.secondary ? `${item.primary}\n${item.secondary}` : item.primary))
          .join('\n');
        if (!text) {
          this.showToast('当前没有可复制的字幕记录');
          return;
        }
        navigator.clipboard
          ?.writeText(text)
          .then(() => this.showToast(`已复制 ${this.historyItems.length} 条实时字幕`))
          .catch(() => this.showToast('复制失败，请使用弹窗「导出 TXT」'));
      });

      this.els.btnHide.addEventListener('click', () => {
        if (this.cb.onToggleEnabled) this.cb.onToggleEnabled();
      });
    }

    ensureMounted() {
      const target = findPlayerContainer();
      if (!target) return false;
      if (this.host.parentElement !== target) {
        const computed = window.getComputedStyle(target);
        if (computed.position === 'static') {
          target.style.position = 'relative';
        }
        target.appendChild(this.host);
        this.container = target;
      }
      return true;
    }

    startMountWatcher() {
      this.ensureMounted();
      if (this._mountTimer) clearInterval(this._mountTimer);
      this._mountTimer = setInterval(() => {
        this.ensureMounted();
      }, 1500);
    }

    applySettings(settings) {
      this.settings = BiliSub.deepMerge(BiliSub.DEFAULT_SETTINGS, settings || {});
      const s = this.settings.style;

      this._applyPosition();
      this._syncKeepBgClass();
      this._applyBoxSize();

      this.els.subtitleWrap.classList.toggle('hidden', !this.settings.enabled);

      const box = this.els.subtitleBox;
      const padY = Number(s.boxPadding ?? 10);
      const padX = Math.round(padY * 1.9);
      box.style.padding = `${padY}px ${padX}px`;
      box.style.background = hexToRgba(s.bgColor, s.bgOpacity);
      box.style.backdropFilter = s.backdropBlur > 0 ? `blur(${s.backdropBlur}px)` : 'none';
      box.style.webkitBackdropFilter = box.style.backdropFilter;
      box.style.borderRadius = `${s.borderRadius ?? 12}px`;
      box.classList.toggle('with-stroke', Boolean(s.textStroke));
      box.classList.toggle('locked', Boolean(s.locked));

      this.els.linePrimary.style.fontSize = `${s.fontSize || 24}px`;
      this.els.linePrimary.style.color = s.primaryColor || '#FFFFFF';
      this.els.linePrimary.style.fontWeight = String(s.fontWeight || 600);
      this.els.linePrimary.style.lineHeight = String(s.lineHeight || 1.38);

      this.els.lineSecondary.style.fontSize = `${s.secondaryFontSize || 18}px`;
      this.els.lineSecondary.style.color = s.secondaryColor || '#FFD56B';
      this.els.lineSecondary.style.lineHeight = String(s.lineHeight || 1.38);

      const showMeter = this.settings.liveSubtitle ? this.settings.liveSubtitle.showAudioMeter !== false : true;
      this.els.audioMeter.classList.toggle('hidden', !showMeter);

      // 更新工具栏按钮标签
      const modeMap = {
        [BiliSub.BILINGUAL_MODE.BOTH]: '双语',
        [BiliSub.BILINGUAL_MODE.PRIMARY]: '仅主语',
        [BiliSub.BILINGUAL_MODE.SECONDARY]: '仅副语',
      };
      this.els.btnBilingual.textContent = modeMap[this.settings.bilingualMode] || '双语';
      this.els.btnLock.textContent = s.locked ? '已锁定' : '可拖拽';
      this.els.btnLock.classList.toggle('active', Boolean(s.locked));

      this._renderText();
      this._syncHideNativeStyle();
    }

    _applyPosition() {
      const s = this.settings.style;
      this.els.subtitleWrap.style.left = `${s.xPct ?? 50}%`;
      this.els.subtitleWrap.style.top = `${s.yPct ?? 84}%`;
    }

    _isKeepBgActive() {
      const s = this.settings.style || {};
      return s.keepBgWhenEmpty !== false && (!this.isLivePage || this.liveBannerState.active);
    }

    _syncKeepBgClass() {
      this.els.subtitleWrap.classList.toggle('keep-bg', this._isKeepBgActive());
    }

    _applyBoxSize() {
      const s = this.settings.style;
      const fixedW = Number(s.boxWidthPct || 0);
      const minH = Number(s.boxMinHeightPx || 0);
      const padY = Number(s.boxPadding ?? 10);
      const fontSize = Number(s.fontSize || 24);
      const lineHeight = Number(s.lineHeight || 1.38);
      const keepBg = this._isKeepBgActive();

      if (fixedW >= 20) {
        this.els.subtitleWrap.classList.remove('auto-width');
        this.els.subtitleWrap.style.width = `${Math.min(96, fixedW)}%`;
        this.els.subtitleWrap.style.maxWidth = '96%';
        this.els.subtitleBox.style.width = '100%';
      } else {
        this.els.subtitleWrap.classList.add('auto-width');
        this.els.subtitleWrap.style.width = 'auto';
        this.els.subtitleWrap.style.maxWidth = `${s.maxWidthPct || 82}%`;
        this.els.subtitleBox.style.width = keepBg ? '100%' : 'auto';
      }

      if (minH >= 40) {
        this.els.subtitleBox.style.minHeight = `${minH}px`;
      } else if (keepBg) {
        const singleLineH = Math.max(42, Math.round(fontSize * lineHeight + padY * 2));
        this.els.subtitleBox.style.minHeight = `${singleLineH}px`;
      } else {
        this.els.subtitleBox.style.minHeight = '';
      }
    }

    getMaxVisibleLines() {
      const s = this.settings.style || {};
      const boxMinH = Number(s.boxMinHeightPx || 0);
      const padY = Number(s.boxPadding ?? 10);
      const fontSize = Number(s.fontSize || 24);
      const lineHeight = Number(s.lineHeight || 1.38);
      const primaryH = fontSize * lineHeight;
      const prevFontSize = Math.max(12, Math.round(fontSize * 0.78));
      const prevH = prevFontSize * 1.32 + 2;

      if (boxMinH < 40) {
        const wantPrev = this.liveBannerState.active && this.settings.liveSubtitle?.showPrevLine !== false;
        return wantPrev ? 2 : 1;
      }

      const innerH = Math.max(0, boxMinH - padY * 2 - 2);
      if (innerH < primaryH + prevH * 0.72) {
        return 1;
      }
      const prevCount = Math.floor((innerH - primaryH) / prevH);
      return Math.max(1, Math.min(10, 1 + prevCount));
    }

    _updateSizeBadge() {
      const w = Number(this.settings.style.boxWidthPct || 0);
      const h = Number(this.settings.style.boxMinHeightPx || 0);
      const lines = this.getMaxVisibleLines();
      const wText = w >= 20 ? `宽 ${w}%` : '宽 自动';
      const hText = h >= 40 ? `高 ${h}px` : '高 自动';
      this.els.sizeBadge.textContent = `${wText} · ${hText} · ${lines} 行`;
    }

    _syncHideNativeStyle() {
      const shouldHide = Boolean(this.settings.enabled && this.settings.hideNativeSubtitle);
      if (shouldHide) {
        if (!this._nativeStyleEl) {
          const style = document.createElement('style');
          style.id = 'bili-sub-hide-native-style';
          style.textContent = `
            .bpx-player-subtitle-panel-wrap,
            .bili-subtitle-x-subtitle-panel-text {
              opacity: 0 !important;
              pointer-events: none !important;
            }
          `;
          (document.head || document.documentElement).appendChild(style);
          this._nativeStyleEl = style;
        }
      } else if (this._nativeStyleEl) {
        this._nativeStyleEl.remove();
        this._nativeStyleEl = null;
      }
    }

    _createSpeakerBadge(speakerId, small = false) {
      const id = Number(speakerId || 0);
      if (id <= 0 || this.settings.asr?.speakerDiarization === false) return null;
      const colorIdx = ((id - 1) % 6) + 1;
      const badge = document.createElement('span');
      badge.className = `spk-badge spk-${colorIdx}${small ? ' sm' : ''}`;
      const dot = document.createElement('span');
      dot.className = 'spk-dot';
      badge.appendChild(dot);
      badge.appendChild(document.createTextNode(String(id)));
      return badge;
    }

    setSubtitleText(primary, secondary = '', prevLines = [], primarySpeakerId = 0) {
      const p = String(primary || '').trim();
      const s = String(secondary || '').trim();
      const pSpk = Number(primarySpeakerId || 0);
      const normalizedPrev = Array.isArray(prevLines)
        ? prevLines
            .map((x) => {
              if (x && typeof x === 'object') {
                const txt = String(x.text || '').trim();
                return txt ? { text: txt, speakerId: Number(x.speakerId || 0) } : null;
              }
              const txt = String(x || '').trim();
              return txt ? { text: txt, speakerId: 0 } : null;
            })
            .filter(Boolean)
            .slice(-10)
        : String(prevLines || '').trim()
        ? [{ text: String(prevLines).trim(), speakerId: 0 }]
        : [];
      const samePrev =
        normalizedPrev.length === this.currentPrevLines.length &&
        normalizedPrev.every(
          (v, idx) =>
            v.text === this.currentPrevLines[idx].text &&
            v.speakerId === this.currentPrevLines[idx].speakerId
        );
      if (p === this.currentPrimary && s === this.currentSecondary && pSpk === this.currentPrimarySpeakerId && samePrev) {
        return;
      }
      this.currentPrimary = p;
      this.currentSecondary = s;
      this.currentPrimarySpeakerId = pSpk;
      this.currentPrevLines = normalizedPrev;
      this._renderText();
    }

    _renderText() {
      const mode = this.settings.bilingualMode || BiliSub.BILINGUAL_MODE.BOTH;
      let showPrimary = this.currentPrimary;
      let showSecondary = this.currentSecondary;

      if (mode === BiliSub.BILINGUAL_MODE.PRIMARY) {
        showSecondary = '';
      } else if (mode === BiliSub.BILINGUAL_MODE.SECONDARY) {
        showPrimary = this.currentSecondary || this.currentPrimary;
        showSecondary = '';
      }

      if (showSecondary && showSecondary === showPrimary) {
        showSecondary = '';
      }

      // 根据字幕框高度动态决定显示的历史行数（总行数 = 历史行数 + 当前行）
      const maxLines = this.getMaxVisibleLines();
      const s = this.settings.style || {};
      const hasCustomHeight = Number(s.boxMinHeightPx || 0) >= 40;
      const allowPrev = hasCustomHeight
        ? maxLines > 1
        : this.liveBannerState.active && this.settings.liveSubtitle?.showPrevLine !== false && maxLines > 1;

      const prevCandidates = allowPrev
        ? this.currentPrevLines.filter((item) => item && item.text && item.text !== showPrimary)
        : [];
      const maxPrevCount = showSecondary ? Math.max(0, maxLines - 2) : Math.max(0, maxLines - 1);
      const visiblePrev = maxPrevCount > 0 ? prevCandidates.slice(-maxPrevCount) : [];

      const prevFontSize = Math.max(12, Math.round((s.fontSize || 24) * 0.78));
      const frag = document.createDocumentFragment();
      const totalPrev = visiblePrev.length;
      for (let i = 0; i < totalPrev; i++) {
        const pEl = document.createElement('p');
        pEl.className = 'line-prev-item';
        pEl.style.fontSize = `${prevFontSize}px`;
        // 越早的字幕越淡，越靠近当前句越清晰
        const alpha = totalPrev === 1 ? 0.68 : 0.46 + (i / (totalPrev - 1)) * 0.28;
        pEl.style.color = `rgba(226, 234, 248, ${alpha.toFixed(2)})`;
        const spkBadge = this._createSpeakerBadge(visiblePrev[i].speakerId, true);
        if (spkBadge) pEl.appendChild(spkBadge);
        pEl.appendChild(document.createTextNode(visiblePrev[i].text));
        frag.appendChild(pEl);
      }
      this.els.prevLines.replaceChildren(frag);
      this.els.subtitleBox.classList.toggle('has-prev', totalPrev > 0);

      if (showPrimary) {
        const primaryBadge = this._createSpeakerBadge(this.currentPrimarySpeakerId, false);
        if (primaryBadge) {
          this.els.linePrimary.replaceChildren(primaryBadge, document.createTextNode(showPrimary));
        } else {
          this.els.linePrimary.textContent = showPrimary;
        }
      } else {
        this.els.linePrimary.textContent = '';
      }
      this.els.lineSecondary.textContent = showSecondary;

      const isEmpty = !showPrimary && !showSecondary && visiblePrev.length === 0;
      this.els.subtitleWrap.classList.toggle('empty', isEmpty);
    }

    setLiveBannerState({ active }) {
      this.liveBannerState = {
        active: Boolean(active),
      };
      this.els.subtitleWrap.classList.toggle('live-active', this.liveBannerState.active);
      this._syncKeepBgClass();
      this._applyBoxSize();
      if (!active) {
        this.setAudioLevel(0);
      }
      this._renderText();
    }

    setAudioLevel(level01) {
      const lv = Math.max(0, Math.min(1, Number(level01) || 0));
      const weights = [0.65, 1.0, 0.85, 0.5];
      for (let i = 0; i < this.els.meterBars.length; i++) {
        const bar = this.els.meterBars[i];
        if (!bar) continue;
        const h = Math.round(3 + lv * 10 * weights[i]);
        bar.style.height = `${h}px`;
        bar.style.background = lv > 0.14 ? '#fb7299' : '#23ade5';
      }
    }

    setHistoryItems(items) {
      this.historyItems = Array.isArray(items) ? items : [];
      this.els.historyTitle.textContent = `实时字幕记录 (${this.historyItems.length})`;
      this.els.btnHistory.textContent = this.historyItems.length > 0 ? `记录(${this.historyItems.length})` : '记录';
      if (!this.historyOpen) return;
      this._renderHistoryList();
    }

    toggleHistoryDrawer() {
      this.setHistoryDrawerOpen(!this.historyOpen);
    }

    setHistoryDrawerOpen(open) {
      this.historyOpen = Boolean(open);
      this.els.historyDrawer.classList.toggle('open', this.historyOpen);
      this.els.btnHistory.classList.toggle('active', this.historyOpen);
      if (this.historyOpen) this._renderHistoryList();
    }

    _renderHistoryList() {
      const list = this.els.historyList;
      if (this.historyItems.length === 0) {
        list.innerHTML = '<div class="history-empty">暂无实时转写记录</div>';
        return;
      }
      const frag = document.createDocumentFragment();
      for (const item of this.historyItems.slice(-80)) {
        const row = document.createElement('div');
        row.className = 'history-row';
        const timeEl = document.createElement('span');
        timeEl.className = 'history-time';
        timeEl.textContent = item.clockTime || '';
        row.appendChild(timeEl);
        const histSpk = this._createSpeakerBadge(item.speakerId, true);
        if (histSpk) row.appendChild(histSpk);
        row.appendChild(document.createTextNode(item.primary || ''));
        if (item.secondary) {
          const secEl = document.createElement('span');
          secEl.className = 'history-sec';
          secEl.textContent = item.secondary;
          row.appendChild(secEl);
        }
        frag.appendChild(row);
      }
      list.replaceChildren(frag);
      list.scrollTop = list.scrollHeight;
    }

    setBadgeState({ mode, label, asrRunning, prominent, asrBtnLabel }) {
      this.badgeState = { mode, label, asrRunning: Boolean(asrRunning) };
      this.els.dockDot.className = `dock-dot ${mode || ''}`;
      this.els.dockLabel.textContent = this.settings.enabled ? label || '字幕' : '字幕已隐藏';
      const defaultAsrText = asrBtnLabel || (asrRunning ? '停止字幕' : '语音识别');
      this.els.dockAsrLabel.textContent = defaultAsrText;
      this.els.btnAsrToggle.textContent = defaultAsrText;
      this.els.btnAsrToggle.classList.toggle('active', Boolean(asrRunning));
      this.els.cornerDock.classList.toggle('prominent', Boolean(prominent || asrRunning));
    }

    flashEmptyHint(text) {
      this.els.emptyPlaceholder.textContent = text || '拖动此字幕条可调整位置';
      this.els.subtitleWrap.classList.add('show-empty');
      setTimeout(() => {
        this.els.subtitleWrap.classList.remove('show-empty');
      }, 2600);
    }

    showToast(message, durationMs = 2600) {
      if (!message) return;
      this.els.toast.textContent = String(message);
      this.els.toast.classList.add('show');
      if (this.toastTimer) clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => {
        this.els.toast.classList.remove('show');
      }, durationMs);
    }

    destroy() {
      if (this._mountTimer) clearInterval(this._mountTimer);
      document.removeEventListener('fullscreenchange', this._boundFullscreen);
      document.removeEventListener('webkitfullscreenchange', this._boundFullscreen);
      if (this._nativeStyleEl) this._nativeStyleEl.remove();
      if (this.host) this.host.remove();
    }
  }

  BiliSub.SubtitleOverlayUI = SubtitleOverlayUI;
})(typeof globalThis !== 'undefined' ? globalThis : this);
