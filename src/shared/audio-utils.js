(function (root) {
  'use strict';

  const BiliSub = (root.BiliSub = root.BiliSub || {});

  function computeRms(samples) {
    if (!samples || samples.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      sum += s * s;
    }
    return Math.sqrt(sum / samples.length);
  }

  function downsampleTo16k(float32Samples, inputSampleRate) {
    const targetRate = 16000;
    if (!inputSampleRate || inputSampleRate === targetRate) {
      return float32Samples;
    }
    const ratio = inputSampleRate / targetRate;
    const outLen = Math.max(1, Math.floor(float32Samples.length / ratio));
    const result = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = float32Samples[idx] || 0;
      const s1 = float32Samples[Math.min(idx + 1, float32Samples.length - 1)] || 0;
      result[i] = s0 + (s1 - s0) * frac;
    }
    return result;
  }

  function encodeWav16kMono(float32Samples, inputSampleRate = 16000) {
    const samples = downsampleTo16k(float32Samples, inputSampleRate);
    const sampleRate = 16000;
    const numChannels = 1;
    const bitsPerSample = 16;
    const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
    const blockAlign = (numChannels * bitsPerSample) / 8;
    const dataSize = samples.length * 2;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    writeAscii(view, 0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeAscii(view, 8, 'WAVE');
    writeAscii(view, 12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true);  // AudioFormat = PCM
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    writeAscii(view, 36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let i = 0; i < samples.length; i++) {
      const clamped = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
      offset += 2;
    }
    return buffer;
  }

  function writeAscii(view, offset, str) {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(bytes).toString('base64');
    }
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
      binary += String.fromCharCode.apply(null, slice);
    }
    return btoa(binary);
  }

  function base64ToUint8Array(base64) {
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(base64, 'base64'));
    }
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  /**
   * 能量检测智能断句器 (VAD Chunker)
   * 在说话停顿处自动切分完整语音片段，避免强行切词和静音幻觉
   */
  class VadChunker {
    constructor(options = {}) {
      this.sampleRate = options.sampleRate || 16000;
      this.vadThreshold = options.vadThreshold ?? 0.012;
      this.minSpeechMs = (options.chunkMinSec ?? 2.0) * 1000;
      this.maxSpeechMs = (options.chunkMaxSec ?? 5.5) * 1000;
      this.silenceMsLimit = options.silenceMs ?? 480;
      this.preRollMs = options.preRollMs ?? 240;
      this.overlapMs = options.overlapMs ?? 320;
      this.partialMinMs = options.partialMinMs ?? 0;
      this.partialIntervalMs = options.partialIntervalMs ?? 0;

      this.preRoll = [];
      this.preRollSamples = 0;
      this.activeChunks = [];
      this.activeSamples = 0;
      this.hasSpeech = false;
      this.trailingSilenceMs = 0;
      this.noiseFloor = 0;
      this.lastEmitHadOverlap = false;
      this.utteranceId = 1;
      this._lastPartialSamples = 0;
    }

    reset() {
      this.preRoll = [];
      this.preRollSamples = 0;
      this.activeChunks = [];
      this.activeSamples = 0;
      this.hasSpeech = false;
      this.trailingSilenceMs = 0;
      this.noiseFloor = 0;
      this.lastEmitHadOverlap = false;
      this.utteranceId += 1;
      this._lastPartialSamples = 0;
    }

    /**
     * 在持续说话尚未切分时，按间隔返回当前已录音频快照（用于“边说边出”超低延迟草稿预览）
     * 不清空当前缓冲，真正停顿或满时长时仍由 push() 输出完整定稿音频
     */
    pollPartial() {
      if (!this.hasSpeech || !this.partialMinMs || !this.partialIntervalMs) return null;
      const activeMs = (this.activeSamples / this.sampleRate) * 1000;
      if (activeMs < this.partialMinMs) return null;
      // 距离 maxSpeechMs 太近（<220ms）时不重复发预览，马上就会出定稿
      if (this.maxSpeechMs - activeMs < 220) return null;
      const deltaMs = ((this.activeSamples - this._lastPartialSamples) / this.sampleRate) * 1000;
      if (this._lastPartialSamples > 0 && deltaMs < this.partialIntervalMs) return null;
      // 刚进入尾部静音时优先等它直接触发定稿，避免多发一次
      if (this.trailingSilenceMs >= Math.max(120, this.silenceMsLimit * 0.65)) return null;

      this._lastPartialSamples = this.activeSamples;
      return {
        samples: concatFloat32(this.activeChunks, this.activeSamples),
        utteranceId: this.utteranceId,
      };
    }

    /**
     * 推入一帧 PCM Float32 音频，如果触发切分则返回拼接好的 Float32Array，否则返回 null
     */
    push(frame) {
      if (!frame || frame.length === 0) return null;
      const copy = new Float32Array(frame);
      const frameMs = (copy.length / this.sampleRate) * 1000;
      const rms = computeRms(copy);

      // 自适应底噪跟踪（仅在较低音量段缓慢更新，防止纯 BGM/环境噪音导致永不断句）
      const adaptiveThreshold = Math.max(
        this.vadThreshold,
        Math.min(this.vadThreshold * 2.2, this.noiseFloor * 1.45)
      );
      const isVoice = rms >= adaptiveThreshold;

      if (!this.hasSpeech) {
        if (rms < this.vadThreshold * 1.6) {
          this.noiseFloor = this.noiseFloor === 0 ? rms * 0.5 : this.noiseFloor * 0.92 + rms * 0.08;
        }
        // 维护前置缓冲（pre-roll），确保句子开头不被截断
        this.preRoll.push(copy);
        this.preRollSamples += copy.length;
        const maxPreSamples = Math.floor((this.preRollMs / 1000) * this.sampleRate);
        while (this.preRollSamples > maxPreSamples && this.preRoll.length > 1) {
          const removed = this.preRoll.shift();
          this.preRollSamples -= removed.length;
        }

        if (isVoice) {
          this.hasSpeech = true;
          this.trailingSilenceMs = 0;
          this._lastPartialSamples = 0;
          this.activeChunks = this.preRoll.slice();
          this.activeSamples = this.preRollSamples;
          this.preRoll = [];
          this.preRollSamples = 0;
        }
        return null;
      }

      // 已进入说话状态
      this.activeChunks.push(copy);
      this.activeSamples += copy.length;

      if (isVoice) {
        this.trailingSilenceMs = 0;
      } else {
        this.trailingSilenceMs += frameMs;
        this.noiseFloor = this.noiseFloor * 0.95 + rms * 0.05;
      }

      const activeMs = (this.activeSamples / this.sampleRate) * 1000;

      // 条件 1：达到最短时长且检测到明显停顿
      if (activeMs >= this.minSpeechMs && this.trailingSilenceMs >= this.silenceMsLimit) {
        return this._emit(false);
      }

      // 条件 2：持续说话超过最长分片时长，保留尾部重叠防止跨段吞字
      if (activeMs >= this.maxSpeechMs) {
        return this._emit(true);
      }

      return null;
    }

    flush() {
      if (!this.hasSpeech || this.activeSamples < this.sampleRate * 0.45) {
        this.reset();
        return null;
      }
      return this._emit(false);
    }

    _emit(keepOverlap) {
      const merged = concatFloat32(this.activeChunks, this.activeSamples);
      this.activeChunks = [];
      this.activeSamples = 0;
      this.trailingSilenceMs = 0;
      this._lastPartialSamples = 0;
      this.lastEmitHadOverlap = Boolean(keepOverlap);
      this.utteranceId += 1;

      if (keepOverlap) {
        const overlapCount = Math.min(merged.length, Math.floor((this.overlapMs / 1000) * this.sampleRate));
        if (overlapCount > 0) {
          const tail = merged.slice(merged.length - overlapCount);
          this.activeChunks = [tail];
          this.activeSamples = tail.length;
          this.hasSpeech = true;
          return merged;
        }
      }

      this.hasSpeech = false;
      return merged;
    }
  }

  function concatFloat32(chunks, totalLen) {
    const out = new Float32Array(totalLen);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].length;
    }
    return out;
  }

  BiliSub.computeRms = computeRms;
  BiliSub.downsampleTo16k = downsampleTo16k;
  BiliSub.encodeWav16kMono = encodeWav16kMono;
  BiliSub.arrayBufferToBase64 = arrayBufferToBase64;
  BiliSub.base64ToUint8Array = base64ToUint8Array;
  BiliSub.VadChunker = VadChunker;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      computeRms,
      downsampleTo16k,
      encodeWav16kMono,
      arrayBufferToBase64,
      base64ToUint8Array,
      VadChunker,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
