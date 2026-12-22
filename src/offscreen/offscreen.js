(function () {
  'use strict';

  const { MSG, VadChunker, encodeWav16kMono, arrayBufferToBase64, computeRms } = globalThis.BiliSub;

  let active = false;
  let targetTabId = null;
  let mediaStream = null;
  let audioCtx = null;
  let sourceNode = null;
  let playbackGain = null;
  let filterNodes = [];
  let processorNode = null;
  let vad = null;
  let lastMeterTs = 0;

  async function startCapture({ streamId, tabId, asrConfig, silentWatch }) {
    stopCapture();
    targetTabId = tabId;

    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: {
            chromeMediaSource: 'tab',
            chromeMediaSourceId: streamId,
          },
        },
        video: false,
      });

      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioContextCtor();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      const sampleRate = audioCtx.sampleRate;
      vad = new VadChunker({
        sampleRate,
        vadThreshold: asrConfig?.vadThreshold ?? 0.012,
        chunkMinSec: asrConfig?.chunkMinSec ?? 0.65,
        chunkMaxSec: asrConfig?.chunkMaxSec ?? 1.6,
        silenceMs: asrConfig?.silenceMs ?? 220,
        overlapMs: asrConfig?.overlapMs ?? 260,
        preRollMs: asrConfig?.preRollMs ?? 180,
        partialMinMs: asrConfig?.partialMinMs ?? 0,
        partialIntervalMs: asrConfig?.partialIntervalMs ?? 0,
      });

      sourceNode = audioCtx.createMediaStreamSource(mediaStream);

      // 通过独立 playbackGain 控制扬声器输出：正常模式回放不静音；静音看播模式(silentWatch=true)静默出声但仍持续满电平内录
      playbackGain = audioCtx.createGain();
      playbackGain.gain.value = silentWatch ? 0 : 1;
      sourceNode.connect(playbackGain);
      playbackGain.connect(audioCtx.destination);

      // 人声增强预处理链（仅接 ASR 分支，不影响用户听到的原音质）
      filterNodes = [];
      let captureEntry = sourceNode;
      if (asrConfig?.vocalEnhance !== false && typeof audioCtx.createBiquadFilter === 'function') {
        try {
          const hp = audioCtx.createBiquadFilter();
          hp.type = 'highpass';
          hp.frequency.value = 85;
          hp.Q.value = 0.7;

          const peak = audioCtx.createBiquadFilter();
          peak.type = 'peaking';
          peak.frequency.value = 1800;
          peak.Q.value = 0.9;
          peak.gain.value = 3.5;

          const lp = audioCtx.createBiquadFilter();
          lp.type = 'lowpass';
          lp.frequency.value = 7200;
          lp.Q.value = 0.7;

          const comp = typeof audioCtx.createDynamicsCompressor === 'function' ? audioCtx.createDynamicsCompressor() : null;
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
          filterNodes = [hp, peak, lp];
          if (comp) {
            lp.connect(comp);
            filterNodes.push(comp);
            captureEntry = comp;
          } else {
            captureEntry = lp;
          }
        } catch (_) {
          filterNodes = [];
          captureEntry = sourceNode;
        }
      }

      processorNode = audioCtx.createScriptProcessor(2048, 1, 1);
      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;

      processorNode.onaudioprocess = (event) => {
        if (!active) return;
        const input = event.inputBuffer.getChannelData(0);

        const now = performance.now();
        if (now - lastMeterTs >= 140) {
          lastMeterTs = now;
          const level = Math.min(1, computeRms(input) * 10);
          chrome.runtime.sendMessage({
            type: MSG.OFFSCREEN_AUDIO_LEVEL,
            tabId: targetTabId,
            level,
          });
        }

        const currentUttId = vad.utteranceId;
        const segment = vad.push(input);
        if (segment) {
          const wavBuf = encodeWav16kMono(segment, sampleRate);
          const wavBase64 = arrayBufferToBase64(wavBuf);
          chrome.runtime.sendMessage({
            type: MSG.OFFSCREEN_AUDIO_CHUNK,
            tabId: targetTabId,
            wavBase64,
            durationSec: segment.length / sampleRate,
            utteranceId: currentUttId,
            isPartial: false,
          });
        } else {
          const partial = vad.pollPartial();
          if (partial) {
            const wavBuf = encodeWav16kMono(partial.samples, sampleRate);
            const wavBase64 = arrayBufferToBase64(wavBuf);
            chrome.runtime.sendMessage({
              type: MSG.OFFSCREEN_AUDIO_CHUNK,
              tabId: targetTabId,
              wavBase64,
              durationSec: partial.samples.length / sampleRate,
              utteranceId: partial.utteranceId,
              isPartial: true,
            });
          }
        }
      };

      captureEntry.connect(processorNode);
      processorNode.connect(silentGain);
      silentGain.connect(audioCtx.destination);

      mediaStream.getTracks().forEach((track) => {
        track.addEventListener('ended', () => {
          stopCapture();
        });
      });

      active = true;
      return { ok: true };
    } catch (err) {
      stopCapture();
      chrome.runtime.sendMessage({
        type: MSG.OFFSCREEN_CAPTURE_ERROR,
        tabId: targetTabId,
        error: err?.message || '标签页音频捕获失败',
      });
      return { ok: false, error: err?.message || '标签页音频捕获失败' };
    }
  }

  function stopCapture() {
    active = false;
    if (filterNodes.length > 0) {
      for (const n of filterNodes) {
        try {
          n.disconnect();
        } catch (_) {}
      }
      filterNodes = [];
    }
    if (processorNode) {
      try {
        processorNode.onaudioprocess = null;
        processorNode.disconnect();
      } catch (_) {}
      processorNode = null;
    }
    if (playbackGain) {
      try {
        playbackGain.disconnect();
      } catch (_) {}
      playbackGain = null;
    }
    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch (_) {}
      sourceNode = null;
    }
    if (audioCtx) {
      try {
        audioCtx.close();
      } catch (_) {}
      audioCtx = null;
    }
    if (mediaStream) {
      try {
        mediaStream.getTracks().forEach((t) => t.stop());
      } catch (_) {}
      mediaStream = null;
    }
    vad = null;
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== 'offscreen') return false;
    if (message.type === MSG.OFFSCREEN_START_CAPTURE) {
      startCapture(message.payload).then(sendResponse);
      return true;
    }
    if (message.type === MSG.OFFSCREEN_STOP_CAPTURE) {
      stopCapture();
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === MSG.OFFSCREEN_SET_SILENT) {
      if (playbackGain) {
        playbackGain.gain.value = message.payload?.silentWatch ? 0 : 1;
      }
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });
})();
