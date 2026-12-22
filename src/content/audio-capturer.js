(function (root) {
  'use strict';

  const BiliSub = (root.BiliSub = root.BiliSub || {});

  // 每个 <video> 元素只允许创建一次 MediaElementAudioSourceNode，使用 WeakMap 复用避免 InvalidStateError
  const mediaElementGraphMap = new WeakMap();

  /**
   * 页面内实时语音识别采集器
   * 支持：
   * 1) 直接静默内录 B 站 <video> 音频（零麦克风弹窗）：
   *    - 普通模式：优先 video.captureStream()（非侵入，不改变原播放器音频路由）
   *    - 静音看播内录模式（silentWatch=true）：通过 MediaElementAudioSourceNode + GainNode(0) 实现
   *      「扬声器完全静音 + 持续满电平内录直播音频」
   * 2) 浏览器原生 Web Speech API
   */
  class PageAudioCapturer {
    constructor(callbacks) {
      this.onChunkReady = callbacks.onChunkReady || (() => {});
      this.onPartialChunk = callbacks.onPartialChunk || (() => {});
      this.onInterimText = callbacks.onInterimText || (() => {});
      this.onFinalText = callbacks.onFinalText || (() => {});
      this.onStatusChange = callbacks.onStatusChange || (() => {});
      this.onAudioLevel = callbacks.onAudioLevel || (() => {});
      this.onError = callbacks.onError || (() => {});

      this.active = false;
      this.mode = null; // 'video_capture' | 'web_speech'
      this.usingMediaElementGraph = false;
      this.silentWatch = false;

      this.audioCtx = null;
      this.sourceNode = null;
      this.playbackGain = null;
      this.filterNodes = [];
      this.processorNode = null;
      this.silentGain = null;
      this.mediaStream = null;
      this.vad = null;
      this.video = null;
      this.recognition = null;
      this.lastConfig = null;
      this._lastMeterTs = 0;
      this._warnedMuted = false;
      this._boundPause = null;
      this._boundSeeked = null;
    }

    isRunning() {
      return this.active;
    }

    async start(video, asrConfig, options = {}) {
      this.stop();
      this.video = video;
      this.lastConfig = asrConfig;
      this.silentWatch = Boolean(options.silentWatch);
      this._warnedMuted = false;

      if (asrConfig.engine === BiliSub.ASR_ENGINE.WEB_SPEECH) {
        return this._startWebSpeech(asrConfig);
      }
      return this._startVideoCapture(video, asrConfig, this.silentWatch);
    }

    async setSilentWatch(enabled) {
      const next = Boolean(enabled);
      if (this.silentWatch === next) return;
      this.silentWatch = next;
      if (!this.active || this.mode !== 'video_capture' || !this.video) return;

      if (this.usingMediaElementGraph && this.playbackGain) {
        this.playbackGain.gain.value = next ? 0 : 1;
        if (next && this.video.muted) {
          this.video.muted = false;
        }
        return;
      }

      // 若此前使用的是 video.captureStream()，开启静音看播时无缝切到 MediaElementAudioSourceNode 管线
      if (next) {
        await this.start(this.video, this.lastConfig, { silentWatch: true });
      }
    }

    async reattachVideo(newVideo, asrConfig, options = {}) {
      if (!this.active || this.mode !== 'video_capture' || !newVideo) return;
      if (!options.force && newVideo === this.video) return;
      return this.start(newVideo, asrConfig || this.lastConfig, {
        silentWatch: options.silentWatch !== undefined ? options.silentWatch : this.silentWatch,
      });
    }

    async _startVideoCapture(video, asrConfig, silentWatch) {
      if (!video) {
        throw new Error('未找到 B 站视频/直播播放器元素');
      }

      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;

      // 如果已有缓存的 MediaElement 图或开启了静音看播，直接使用 MediaElementAudioSourceNode
      if (silentWatch || mediaElementGraphMap.has(video)) {
        try {
          return await this._startViaMediaElement(video, asrConfig, silentWatch, AudioContextCtor);
        } catch (err) {
          if (silentWatch) {
            const e = new Error('静音看播内录受限，请在弹窗点击「标签页捕获」并开启静音看播');
            e.code = 'NEED_TAB_CAPTURE';
            throw e;
          }
          // 回退到 captureStream
        }
      }

      return this._startViaCaptureStream(video, asrConfig, AudioContextCtor);
    }

    async _startViaMediaElement(video, asrConfig, silentWatch, AudioContextCtor) {
      let graph = mediaElementGraphMap.get(video);
      if (!graph) {
        const ctx = new AudioContextCtor();
        const source = ctx.createMediaElementSource(video);
        const playbackGain = ctx.createGain();
        source.connect(playbackGain);
        playbackGain.connect(ctx.destination);
        graph = { ctx, source, playbackGain };
        mediaElementGraphMap.set(video, graph);
      }

      if (graph.ctx.state === 'suspended') {
        await graph.ctx.resume();
      }

      // 关键：保证 <video> 本身非静音才能产出 PCM 音频，由 playbackGain 控制扬声器是否出声
      if (silentWatch) {
        if (video.muted) video.muted = false;
        if (video.volume === 0) video.volume = 1;
        graph.playbackGain.gain.value = 0;
      } else {
        graph.playbackGain.gain.value = 1;
      }

      this.audioCtx = graph.ctx;
      this.sourceNode = graph.source;
      this.playbackGain = graph.playbackGain;
      this.usingMediaElementGraph = true;

      this._wireProcessor(video, asrConfig, graph.ctx, graph.source);
      this.active = true;
      this.mode = 'video_capture';
      this.onStatusChange({
        running: true,
        mode: 'video_capture',
        message: silentWatch ? '已开启静音看播内录（扬声器静音，持续内录转写中…）' : '已开启直播/视频直接内录…',
      });
    }

    async _startViaCaptureStream(video, asrConfig, AudioContextCtor) {
      const captureFn = video.captureStream || video.mozCaptureStream || video.webkitCaptureStream;
      if (typeof captureFn !== 'function') {
        const err = new Error('当前浏览器不支持 video.captureStream，请在扩展弹窗点击「标签页捕获」');
        err.code = 'NEED_TAB_CAPTURE';
        throw err;
      }

      let stream;
      try {
        stream = captureFn.call(video);
      } catch (_) {
        const err = new Error('无法直接捕获视频流（可能受跨源限制），请在扩展弹窗点击「标签页捕获」');
        err.code = 'NEED_TAB_CAPTURE';
        throw err;
      }

      const audioTracks = stream.getAudioTracks();
      if (!audioTracks || audioTracks.length === 0) {
        if (video.paused) {
          throw new Error('请先点击播放视频/直播，再开启实时字幕');
        }
        const err = new Error('视频流暂未暴露音轨，请在扩展弹窗点击「标签页捕获」');
        err.code = 'NEED_TAB_CAPTURE';
        throw err;
      }

      const audioOnlyStream = new MediaStream(audioTracks);
      this.audioCtx = new AudioContextCtor();
      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }

      this.mediaStream = audioOnlyStream;
      this.sourceNode = this.audioCtx.createMediaStreamSource(audioOnlyStream);
      this.usingMediaElementGraph = false;

      this._wireProcessor(video, asrConfig, this.audioCtx, this.sourceNode);
      this.active = true;
      this.mode = 'video_capture';
      this.onStatusChange({
        running: true,
        mode: 'video_capture',
        message: '已静默内录播放器音频（无需麦克风）…',
      });
    }

    _wireProcessor(video, asrConfig, ctx, sourceNode) {
      const sampleRate = ctx.sampleRate;
      this.vad = new BiliSub.VadChunker({
        sampleRate,
        vadThreshold: asrConfig.vadThreshold,
        chunkMinSec: asrConfig.chunkMinSec,
        chunkMaxSec: asrConfig.chunkMaxSec,
        silenceMs: asrConfig.silenceMs,
        overlapMs: asrConfig.overlapMs ?? 320,
        preRollMs: asrConfig.preRollMs ?? 200,
        partialMinMs: asrConfig.partialMinMs ?? 0,
        partialIntervalMs: asrConfig.partialIntervalMs ?? 0,
      });

      // 人声增强预处理链（仅用于 ASR 内录分支，完全不影响原视频/直播扬声器音质）
      this.filterNodes = [];
      let captureEntryNode = sourceNode;
      if (asrConfig.vocalEnhance !== false && typeof ctx.createBiquadFilter === 'function') {
        try {
          const hp = ctx.createBiquadFilter();
          hp.type = 'highpass';
          hp.frequency.value = 85;
          hp.Q.value = 0.7;

          const peak = ctx.createBiquadFilter();
          peak.type = 'peaking';
          peak.frequency.value = 1800;
          peak.Q.value = 0.9;
          peak.gain.value = 3.5;

          const lp = ctx.createBiquadFilter();
          lp.type = 'lowpass';
          lp.frequency.value = 7200;
          lp.Q.value = 0.7;

          const comp = typeof ctx.createDynamicsCompressor === 'function' ? ctx.createDynamicsCompressor() : null;
          if (comp) {
            comp.threshold.value = -24;
            comp.knee.value = 20;
            comp.ratio.value = 4;
            comp.attack.value = 0.005;
            comp.release.value = 0.15;
          }

          sourceNode.connect(hp);
          hp.connect(peak);
          peak.connect(lp);
          this.filterNodes = [hp, peak, lp];
          if (comp) {
            lp.connect(comp);
            this.filterNodes.push(comp);
            captureEntryNode = comp;
          } else {
            captureEntryNode = lp;
          }
        } catch (_) {
          this.filterNodes = [];
          captureEntryNode = sourceNode;
        }
      }

      // 使用 2048 采样点（48kHz 下约 42ms），比 4096 帧粒度更细、断句更快
      this.processorNode = ctx.createScriptProcessor(2048, 1, 1);
      // 静音路由维持 Web Audio 处理链路活跃，不产生回声
      this.silentGain = ctx.createGain();
      this.silentGain.gain.value = 0;

      this.processorNode.onaudioprocess = (event) => {
        if (!this.active || !this.video || this.video.paused || this.video.ended) return;
        const input = event.inputBuffer.getChannelData(0);

        const now = performance.now();
        if (now - this._lastMeterTs >= 110) {
          this._lastMeterTs = now;
          const rms = BiliSub.computeRms(input);
          const normalized = Math.min(1, rms * 10);
          this.onAudioLevel(normalized);
          if (this.video.muted && !this.silentWatch && !this._warnedMuted) {
            this._warnedMuted = true;
            this.onError('播放器当前处于静音状态，取消静音或开启「静音看播内录」即可采集音频');
          } else if (!this.video.muted && this._warnedMuted) {
            this._warnedMuted = false;
          }
        }

        const currentUttId = this.vad.utteranceId;
        const segment = this.vad.push(input);
        if (segment) {
          this._emitSegment(segment, sampleRate, currentUttId);
        } else {
          const partial = this.vad.pollPartial();
          if (partial) {
            this._emitPartial(partial.samples, sampleRate, partial.utteranceId);
          }
        }
      };

      captureEntryNode.connect(this.processorNode);
      this.processorNode.connect(this.silentGain);
      this.silentGain.connect(ctx.destination);

      this._boundPause = () => {
        if (!this.vad || !this.audioCtx) return;
        const leftover = this.vad.flush();
        if (leftover) this._emitSegment(leftover, this.audioCtx.sampleRate);
      };
      this._boundSeeked = () => {
        if (this.vad) this.vad.reset();
      };
      video.addEventListener('pause', this._boundPause);
      video.addEventListener('seeked', this._boundSeeked);
    }

    _emitSegment(float32Samples, sampleRate, utteranceId = 0) {
      try {
        const wavBuf = BiliSub.encodeWav16kMono(float32Samples, sampleRate);
        const wavBase64 = BiliSub.arrayBufferToBase64(wavBuf);
        const timestampSec = this.video ? this.video.currentTime : 0;
        const durationSec = float32Samples.length / sampleRate;
        this.onChunkReady({ wavBase64, timestampSec, durationSec, utteranceId });
      } catch (err) {
        this.onError(err.message || '音频切片编码失败');
      }
    }

    _emitPartial(float32Samples, sampleRate, utteranceId = 0) {
      try {
        const wavBuf = BiliSub.encodeWav16kMono(float32Samples, sampleRate);
        const wavBase64 = BiliSub.arrayBufferToBase64(wavBuf);
        const timestampSec = this.video ? this.video.currentTime : 0;
        const durationSec = float32Samples.length / sampleRate;
        this.onPartialChunk({ wavBase64, timestampSec, durationSec, utteranceId });
      } catch (_) {
        // 预览失败静默忽略，不影响定稿
      }
    }

    _startWebSpeech(asrConfig) {
      const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRecognitionCtor) {
        throw new Error('当前浏览器不支持 Web Speech API，请切换为本地 Whisper 或 Gemini 引擎');
      }

      const rec = new SpeechRecognitionCtor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = asrConfig.webSpeechLang || 'zh-CN';

      rec.onstart = () => {
        this.onStatusChange({
          running: true,
          mode: 'web_speech',
          message: '浏览器语音识别已启动（监听麦克风/系统混音）',
        });
      };

      rec.onresult = (event) => {
        if (!this.active) return;
        let interim = '';
        let finalText = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const txt = (res[0] && res[0].transcript) || '';
          if (res.isFinal) finalText += txt;
          else interim += txt;
        }
        const nowSec = this.video ? this.video.currentTime : 0;
        if (interim.trim()) {
          this.onInterimText(interim.trim(), nowSec);
        }
        if (finalText.trim()) {
          this.onFinalText(finalText.trim(), nowSec);
        }
      };

      rec.onerror = (event) => {
        if (!this.active) return;
        if (event.error === 'no-speech' || event.error === 'aborted') return;
        this.onError(`浏览器语音识别错误: ${event.error}`);
      };

      rec.onend = () => {
        if (this.active && this.mode === 'web_speech') {
          try {
            rec.start();
          } catch (_) {}
        }
      };

      this.recognition = rec;
      this.active = true;
      this.mode = 'web_speech';
      rec.start();
    }

    stop() {
      this.active = false;
      this.mode = null;

      if (this.video && this._boundPause) {
        this.video.removeEventListener('pause', this._boundPause);
        this.video.removeEventListener('seeked', this._boundSeeked);
      }
      this._boundPause = null;
      this._boundSeeked = null;

      if (this.recognition) {
        try {
          this.recognition.onend = null;
          this.recognition.stop();
        } catch (_) {}
        this.recognition = null;
      }

      if (this.filterNodes && this.filterNodes.length > 0) {
        for (const node of this.filterNodes) {
          try {
            node.disconnect();
          } catch (_) {}
        }
        this.filterNodes = [];
      }

      if (this.processorNode) {
        try {
          this.processorNode.onaudioprocess = null;
          this.processorNode.disconnect();
        } catch (_) {}
        this.processorNode = null;
      }
      if (this.silentGain) {
        try {
          this.silentGain.disconnect();
        } catch (_) {}
        this.silentGain = null;
      }

      if (this.usingMediaElementGraph) {
        // 停止识别时恢复播放器正常出声，不销毁缓存的 MediaElementAudioSourceNode
        if (this.playbackGain) {
          this.playbackGain.gain.value = 1;
        }
        try {
          if (this.sourceNode && this.processorNode) {
            this.sourceNode.disconnect(this.processorNode);
          }
        } catch (_) {}
        this.audioCtx = null;
        this.sourceNode = null;
        this.playbackGain = null;
        this.usingMediaElementGraph = false;
      } else {
        if (this.sourceNode) {
          try {
            this.sourceNode.disconnect();
          } catch (_) {}
          this.sourceNode = null;
        }
        if (this.audioCtx) {
          try {
            this.audioCtx.close();
          } catch (_) {}
          this.audioCtx = null;
        }
      }

      this.mediaStream = null;
      this.vad = null;
      this.onStatusChange({ running: false, mode: null, message: '' });
    }
  }

  BiliSub.PageAudioCapturer = PageAudioCapturer;
})(typeof globalThis !== 'undefined' ? globalThis : this);
