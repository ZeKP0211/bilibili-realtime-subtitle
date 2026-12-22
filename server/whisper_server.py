# -*- coding: utf-8 -*-
"""
B站实时悬浮字幕 Pro — 本地极速语音识别服务（支持 SenseVoiceSmall ONNX & faster-whisper）
=====================================================================================
默认优先支持阿里 SenseVoiceSmall INT8（基于 sherpa-onnx），纯 CPU 识别 2 秒中文音频仅需 ~80-150ms，
零网络延迟、不限速、不排队；同时完整兼容 faster-whisper 引擎，无需 fastapi / uvicorn / ffmpeg。

用法：
  python server/whisper_server.py --model sensevoice --port 8000
  python server/whisper_server.py --model small --port 8000 --device auto
"""
import argparse
import io
import json
import os
import sys
import threading
import time
import wave
from email.parser import BytesParser
from email.policy import default as email_default_policy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def log(msg: str) -> None:
    print(time.strftime("[%H:%M:%S] ") + msg, flush=True)


def parse_multipart(content_type: str, body: bytes):
    """使用 Python 3.12 标准库解析 multipart/form-data，无需 cgi / python-multipart。"""
    header = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("utf-8")
    msg = BytesParser(policy=email_default_policy).parsebytes(header + body)
    fields = {}
    files = {}
    if msg.is_multipart():
        for part in msg.iter_parts():
            name = part.get_param("name", header="content-disposition")
            filename = part.get_filename()
            payload = part.get_payload(decode=True) or b""
            if not name:
                continue
            if filename is not None:
                files[name] = payload
            else:
                fields[name] = payload.decode("utf-8", errors="replace")
    return fields, files


def decode_wav_to_float32(wav_bytes: bytes):
    """零 ffmpeg 直接将 PCM WAV 解码为 (float32 numpy 数组, 采样率)。"""
    import numpy as np

    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        n_channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        sample_rate = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)

    if sampwidth != 2:
        raise ValueError(f"Unsupported WAV sample width: {sampwidth * 8} bits")

    pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if n_channels > 1:
        pcm = pcm.reshape(-1, n_channels).mean(axis=1)
    return pcm, sample_rate


def find_sensevoice_model_dir(custom_dir: str = ""):
    """查找本地已下载的 sherpa-onnx SenseVoiceSmall 模型目录（包含 model.int8.onnx/model.onnx 与 tokens.txt）。"""
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = []
    if custom_dir:
        candidates.append(custom_dir)
    candidates.extend(
        [
            os.path.join(here, "models", "sense-voice"),
            os.path.join(here, "models", "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"),
            os.path.join(here, "models", "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17"),
        ]
    )
    models_root = os.path.join(here, "models")
    if os.path.isdir(models_root):
        for entry in os.listdir(models_root):
            full = os.path.join(models_root, entry)
            if os.path.isdir(full) and "sense" in entry.lower():
                candidates.append(full)

    for d in candidates:
        if not d or not os.path.isdir(d):
            continue
        tokens_path = os.path.join(d, "tokens.txt")
        int8_path = os.path.join(d, "model.int8.onnx")
        fp32_path = os.path.join(d, "model.onnx")
        if os.path.isfile(tokens_path) and (os.path.isfile(int8_path) or os.path.isfile(fp32_path)):
            return d, (int8_path if os.path.isfile(int8_path) else fp32_path), tokens_path
    return None, None, None


def load_sensevoice_model(model_dir: str, default_lang: str, num_threads: int):
    import sherpa_onnx

    found_dir, model_path, tokens_path = find_sensevoice_model_dir(model_dir)
    if not model_path:
        raise FileNotFoundError(
            "未找到本地 SenseVoiceSmall 模型文件（需包含 model.int8.onnx 与 tokens.txt），请放在 server/models/sense-voice/ 目录下"
        )

    lang = "" if (not default_lang or default_lang == "auto") else default_lang
    threads = num_threads if num_threads > 0 else max(2, min(8, (os.cpu_count() or 4) // 2))
    log(f"正在加载本地 SenseVoiceSmall ONNX 模型: {os.path.basename(model_path)} (threads={threads}, lang={lang or 'auto'}) ...")
    t0 = time.time()
    recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=model_path,
        tokens=tokens_path,
        num_threads=threads,
        use_itn=True,
        language=lang,
        debug=False,
    )
    log(f"✔ 本地 SenseVoiceSmall 加载完成 ({time.time() - t0:.2f}s) · 目录: {found_dir}")
    return recognizer


def load_whisper_model(model_name: str, device: str, compute_type: str):
    from faster_whisper import WhisperModel

    chosen_device = device
    chosen_compute = compute_type

    if chosen_device == "auto":
        try:
            import ctranslate2
            has_cuda = ctranslate2.get_cuda_device_count() > 0
        except Exception:
            has_cuda = False
        chosen_device = "cuda" if has_cuda else "cpu"

    if not chosen_compute or chosen_compute == "auto":
        chosen_compute = "float16" if chosen_device == "cuda" else "int8"

    log(f"正在加载 faster-whisper 模型: {model_name} (device={chosen_device}, compute_type={chosen_compute}) ...")
    t0 = time.time()
    try:
        # 优先离线读取本地缓存，秒级启动且不访问外网
        model = WhisperModel(
            model_name,
            device=chosen_device,
            compute_type=chosen_compute,
            local_files_only=True,
        )
        log(f"✔ 已从本地缓存加载模型 ({time.time() - t0:.2f}s)")
        return model
    except Exception:
        log("本地缓存未找到该模型，尝试通过国内镜像 hf-mirror.com 下载...")
        model = WhisperModel(
            model_name,
            device=chosen_device,
            compute_type=chosen_compute,
            local_files_only=False,
        )
        log(f"✔ 模型加载完成 ({time.time() - t0:.2f}s)")
        return model


def find_speaker_model_path(custom_path: str = ""):
    """查找本地中文声纹提取 ONNX 模型（3D-Speaker CAM++ / ERes2Net）。"""
    here = os.path.dirname(os.path.abspath(__file__))
    if custom_path and os.path.isfile(custom_path):
        return custom_path
    speaker_dir = os.path.join(here, "models", "speaker")
    if not os.path.isdir(speaker_dir):
        return None
    onnx_files = [
        os.path.join(speaker_dir, f)
        for f in os.listdir(speaker_dir)
        if f.lower().endswith(".onnx") and os.path.isfile(os.path.join(speaker_dir, f))
    ]
    if not onnx_files:
        return None
    # 优先选用 3D-Speaker CAM++ / ERes2Net
    onnx_files.sort(key=lambda p: (0 if "campplus" in p.lower() else (1 if "eres2net" in p.lower() else 2), p))
    return onnx_files[0]


class SpeakerTracker:
    """基于 sherpa-onnx 中文 3D-Speaker 声纹向量的实时说话人追踪与句内换人检测器。"""

    def __init__(self, model_path: str, num_threads: int = 4, sim_threshold: float = 0.56):
        import sherpa_onnx

        threads = num_threads if num_threads > 0 else max(2, min(6, (os.cpu_count() or 4) // 2))
        cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
            model=model_path,
            num_threads=threads,
            debug=False,
        )
        t0 = time.time()
        self.extractor = sherpa_onnx.SpeakerEmbeddingExtractor(cfg)
        self.sim_threshold = sim_threshold
        self.max_speakers = 6
        self.expire_sec = 300.0
        self.speakers = {}  # id -> {"emb": np.ndarray, "last_seen": float, "count": int}
        self.next_id = 1
        self.last_speaker_id = None
        log(f"✔ 本地声纹模型加载完成 ({time.time() - t0:.2f}s, dim={self.extractor.dim}): {os.path.basename(model_path)}")

    def reset(self):
        self.speakers.clear()
        self.next_id = 1
        self.last_speaker_id = None

    def _trim_voiced(self, audio, sample_rate: int):
        import numpy as np

        frame_len = max(160, int(sample_rate * 0.03))
        if len(audio) <= frame_len * 2:
            return audio
        n_frames = len(audio) // frame_len
        frames = audio[: n_frames * frame_len].reshape(n_frames, frame_len)
        rms = np.sqrt(np.mean(frames * frames, axis=1))
        voiced = np.where(rms >= 0.006)[0]
        if len(voiced) == 0:
            return audio[:0]
        start = max(0, int(voiced[0]) * frame_len)
        end = min(len(audio), (int(voiced[-1]) + 1) * frame_len)
        return audio[start:end]

    def extract_embedding(self, audio, sample_rate: int):
        import numpy as np

        voiced = self._trim_voiced(audio, sample_rate)
        if len(voiced) < int(sample_rate * 0.55):
            return None
        stream = self.extractor.create_stream()
        stream.accept_waveform(sample_rate, voiced)
        stream.input_finished()
        if not self.extractor.is_ready(stream):
            return None
        emb = np.asarray(self.extractor.compute(stream), dtype=np.float32)
        norm = float(np.linalg.norm(emb))
        if norm <= 1e-6:
            return None
        return emb / norm

    def _prune_expired(self, now: float):
        stale = [sid for sid, info in self.speakers.items() if now - info["last_seen"] > self.expire_sec]
        for sid in stale:
            del self.speakers[sid]
            if self.last_speaker_id == sid:
                self.last_speaker_id = None

    def identify(self, audio, sample_rate: int, is_partial: bool = False):
        """返回 (speaker_id: int, speaker_changed: bool, similarity: float)"""
        import numpy as np

        now = time.time()
        self._prune_expired(now)
        emb = self.extract_embedding(audio, sample_rate)
        if emb is None:
            return (self.last_speaker_id or 0), False, 1.0

        best_id = None
        best_raw_sim = -1.0
        best_score = -1.0
        for sid, info in self.speakers.items():
            raw_sim = float(np.dot(emb, info["emb"]))
            # 对刚说完的同一位说话人加轻微粘滞（+0.03），避免语气起伏导致误换人
            score = raw_sim + (0.03 if sid == self.last_speaker_id else 0.0)
            if score > best_score:
                best_score = score
                best_raw_sim = raw_sim
                best_id = sid

        if best_id is not None and best_score >= self.sim_threshold:
            changed = self.last_speaker_id is not None and best_id != self.last_speaker_id
            if not is_partial:
                info = self.speakers[best_id]
                if best_raw_sim >= 0.60:
                    blended = info["emb"] * 0.8 + emb * 0.2
                    norm = float(np.linalg.norm(blended))
                    if norm > 1e-6:
                        info["emb"] = blended / norm
                info["last_seen"] = now
                info["count"] += 1
                self.last_speaker_id = best_id
            return best_id, changed, round(best_raw_sim, 3)

        # 未匹配到已有声纹：新说话人出现
        if is_partial:
            preview_id = self.next_id if len(self.speakers) < self.max_speakers else (self.last_speaker_id or 1)
            return preview_id, bool(self.last_speaker_id is not None), round(best_raw_sim, 3)

        if len(self.speakers) >= self.max_speakers:
            # 复用最久未发声且非当前说话人的槽位
            oldest_id = min(
                (sid for sid in self.speakers if sid != self.last_speaker_id),
                key=lambda sid: self.speakers[sid]["last_seen"],
                default=min(self.speakers, key=lambda sid: self.speakers[sid]["last_seen"]),
            )
            spk_id = oldest_id
        else:
            spk_id = self.next_id
            self.next_id += 1

        changed = self.last_speaker_id is not None and spk_id != self.last_speaker_id
        self.speakers[spk_id] = {"emb": emb, "last_seen": now, "count": 1}
        self.last_speaker_id = spk_id
        return spk_id, changed, round(max(0.0, best_raw_sim), 3)

    def split_if_speaker_changed_inside(self, audio, sample_rate: int):
        """若单段长音频（>=2.6s）前后明显换人（无停顿接话），在最佳能量谷点切为两段。"""
        import numpy as np

        dur = len(audio) / float(sample_rate)
        if dur < 2.6:
            return [audio]

        probe_len = int(sample_rate * 1.1)
        emb_head = self.extract_embedding(audio[:probe_len], sample_rate)
        emb_tail = self.extract_embedding(audio[-probe_len:], sample_rate)
        if emb_head is None or emb_tail is None:
            return [audio]

        end_sim = float(np.dot(emb_head, emb_tail))
        if end_sim >= 0.50:
            return [audio]

        # 确认段内音色明显变化：扫描候选切点找到左右声纹相似度最低处
        min_side = int(sample_rate * 0.9)
        step = int(sample_rate * 0.35)
        best_idx = len(audio) // 2
        best_sim = 2.0
        for idx in range(min_side, len(audio) - min_side + 1, step):
            left_seg = audio[max(0, idx - int(sample_rate * 1.2)) : idx]
            right_seg = audio[idx : min(len(audio), idx + int(sample_rate * 1.2))]
            e_l = self.extract_embedding(left_seg, sample_rate)
            e_r = self.extract_embedding(right_seg, sample_rate)
            if e_l is None or e_r is None:
                continue
            sim = float(np.dot(e_l, e_r))
            if sim < best_sim:
                best_sim = sim
                best_idx = idx

        if best_sim >= 0.52:
            return [audio]

        # 在切点附近 ±140ms 内对齐到音量最低的 40ms 帧，避免把单个字切碎
        radius = int(sample_rate * 0.14)
        win = int(sample_rate * 0.04)
        lo = max(min_side, best_idx - radius)
        hi = min(len(audio) - min_side, best_idx + radius)
        snapped = best_idx
        min_rms = float("inf")
        for pos in range(lo, hi, max(1, win // 2)):
            chunk = audio[pos : pos + win]
            if len(chunk) < win:
                continue
            rms = float(np.sqrt(np.mean(chunk * chunk)))
            if rms < min_rms:
                min_rms = rms
                snapped = pos + win // 2

        return [audio[:snapped], audio[snapped:]]


class WhisperServerState:
    def __init__(self, model, engine: str, model_name: str, default_lang: str, beam_size: int, speaker_tracker=None):
        self.model = model
        self.engine = engine  # "sensevoice" | "whisper"
        self.model_name = model_name
        self.default_lang = default_lang
        self.beam_size = beam_size
        self.speaker_tracker = speaker_tracker
        self.lock = threading.Lock()


def transcribe_pcm(state: WhisperServerState, audio, sample_rate: int, lang, prompt):
    if len(audio) < int(sample_rate * 0.12):
        return ""
    if state.engine == "sensevoice":
        stream = state.model.create_stream()
        stream.accept_waveform(sample_rate, audio)
        state.model.decode_stream(stream)
        return (stream.result.text or "").strip()
    segments, _info = state.model.transcribe(
        audio,
        language=lang,
        initial_prompt=prompt,
        beam_size=state.beam_size,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 300},
        condition_on_previous_text=False,
    )
    return "".join(seg.text for seg in segments).strip()


def make_handler(state: WhisperServerState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass  # 保持控制台输出清爽，仅打印转写日志

        def _send_json(self, code: int, payload: dict):
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.end_headers()
            self.wfile.write(data)

        def do_OPTIONS(self):
            self._send_json(200, {"ok": True})

        def do_GET(self):
            if self.path.startswith("/health") or self.path == "/":
                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "engine": state.engine,
                        "model": state.model_name,
                        "speaker_diarization": state.speaker_tracker is not None,
                        "endpoint": "/v1/audio/transcriptions",
                    },
                )
                return
            self._send_json(404, {"error": "Not found"})

        def do_POST(self):
            if self.path.startswith("/reset_speakers"):
                with state.lock:
                    if state.speaker_tracker is not None:
                        state.speaker_tracker.reset()
                self._send_json(200, {"ok": True})
                return

            if not (
                self.path.startswith("/v1/audio/transcriptions")
                or self.path.startswith("/inference")
                or self.path.startswith("/asr")
            ):
                self._send_json(404, {"error": f"Unknown endpoint: {self.path}"})
                return

            try:
                content_len = int(self.headers.get("Content-Length", "0"))
                if content_len <= 0:
                    self._send_json(400, {"error": "Empty request body"})
                    return
                body = self.rfile.read(content_len)
                content_type = self.headers.get("Content-Type", "")
                fields, files = parse_multipart(content_type, body)
                wav_bytes = files.get("file") or files.get("audio_file")
                if not wav_bytes:
                    self._send_json(400, {"error": "Missing audio file field ('file')"})
                    return

                lang = (fields.get("language") or state.default_lang or "").strip()
                if not lang or lang == "auto":
                    lang = None
                prompt = (fields.get("prompt") or "").strip() or None
                is_partial = str(fields.get("is_partial") or "").strip().lower() in ("1", "true", "yes")
                want_speaker = str(fields.get("speaker_diarization") or "1").strip().lower() not in ("0", "false", "no")

                t0 = time.time()
                sample_rate = 16000
                try:
                    audio, sample_rate = decode_wav_to_float32(wav_bytes)
                except Exception:
                    from faster_whisper.audio import decode_audio
                    audio = decode_audio(io.BytesIO(wav_bytes), sampling_rate=16000)
                    sample_rate = 16000

                if len(audio) < int(sample_rate * 0.1):
                    self._send_json(200, {"text": ""})
                    return

                out_segments = []
                with state.lock:
                    tracker = state.speaker_tracker if want_speaker else None
                    if tracker is not None and not is_partial:
                        sub_audios = tracker.split_if_speaker_changed_inside(audio, sample_rate)
                    else:
                        sub_audios = [audio]

                    for sub in sub_audios:
                        seg_text = transcribe_pcm(state, sub, sample_rate, lang, prompt)
                        if not seg_text:
                            continue
                        if tracker is not None:
                            spk_id, spk_changed, spk_sim = tracker.identify(sub, sample_rate, is_partial=is_partial)
                        else:
                            spk_id, spk_changed, spk_sim = 0, False, 1.0
                        out_segments.append(
                            {
                                "text": seg_text,
                                "speaker_id": spk_id,
                                "speaker_changed": spk_changed,
                                "speaker_sim": spk_sim,
                            }
                        )

                cost_ms = int((time.time() - t0) * 1000)
                if not out_segments:
                    self._send_json(200, {"text": "", "latency_ms": cost_ms, "engine": state.engine})
                    return

                first = out_segments[0]
                combined_text = " ".join(s["text"] for s in out_segments)
                if not is_partial:
                    spk_tag = f" [S{first['speaker_id']}{'*' if first['speaker_changed'] else ''}]" if first["speaker_id"] else ""
                    split_note = f" (段内换人切分x{len(out_segments)})" if len(out_segments) > 1 else ""
                    log(f"[{state.engine} {cost_ms}ms]{spk_tag}{split_note} {combined_text}")

                payload = {
                    "text": first["text"] if len(out_segments) == 1 else combined_text,
                    "speaker_id": first["speaker_id"],
                    "speaker_changed": first["speaker_changed"],
                    "latency_ms": cost_ms,
                    "engine": state.engine,
                }
                if len(out_segments) > 1:
                    payload["segments"] = out_segments
                self._send_json(200, payload)
            except Exception as err:
                log(f"转写异常: {err}")
                self._send_json(500, {"error": str(err)})

    return Handler


def main():
    ap = argparse.ArgumentParser(description="B站实时悬浮字幕 Pro — 本地极速 ASR Server (SenseVoiceSmall / faster-whisper)")
    ap.add_argument("--engine", default="auto", choices=["auto", "sensevoice", "whisper"], help="识别引擎（默认 auto）")
    ap.add_argument("--model", default="sensevoice", help="模型名（sensevoice 或 faster-whisper 模型如 small/base）")
    ap.add_argument("--model-dir", default="", help="本地 SenseVoiceSmall 模型目录（可选）")
    ap.add_argument("--speaker-model", default="", help="中文声纹 ONNX 模型路径（可选，默认自动查找 server/models/speaker/）")
    ap.add_argument("--no-speaker", action="store_true", help="禁用声纹说话人区分")
    ap.add_argument("--threads", type=int, default=0, help="ONNX CPU 线程数（0=自动）")
    ap.add_argument("--host", default="127.0.0.1", help="监听地址（默认 127.0.0.1）")
    ap.add_argument("--port", type=int, default=8000, help="监听端口（默认 8000）")
    ap.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda"], help="计算设备（仅 whisper 生效）")
    ap.add_argument("--compute-type", default="auto", help="量化精度（auto/int8/float16/float32）")
    ap.add_argument("--lang", default="zh", help="默认语言（zh/en/ja/ko/yue/auto）")
    ap.add_argument("--beam-size", type=int, default=1, help="解码 beam_size（仅 whisper 生效）")
    args = ap.parse_args()

    model_lower = str(args.model or "").lower()
    want_sensevoice = args.engine == "sensevoice" or (
        args.engine == "auto" and ("sensevoice" in model_lower or "sense-voice" in model_lower)
    )

    if want_sensevoice:
        engine = "sensevoice"
        model_label = "SenseVoiceSmall"
        model = load_sensevoice_model(args.model_dir, args.lang, args.threads)
    else:
        engine = "whisper"
        model_label = args.model
        model = load_whisper_model(args.model, args.device, args.compute_type)

    speaker_tracker = None
    if not args.no_speaker:
        spk_model = find_speaker_model_path(args.speaker_model)
        if spk_model:
            try:
                speaker_tracker = SpeakerTracker(spk_model, num_threads=args.threads)
            except Exception as err:
                log(f"声纹模型加载失败（已降级关闭说话人区分）: {err}")

    state = WhisperServerState(model, engine, model_label, args.lang, args.beam_size, speaker_tracker=speaker_tracker)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(state))

    log("==========================================================")
    log(
        f"本地极速 ASR 服务已就绪 ({engine} / {model_label}"
        f"{' + 3D-Speaker 声纹断句' if speaker_tracker else ''}): "
        f"http://{args.host}:{args.port}/v1/audio/transcriptions"
    )
    log(f"健康检查地址:               http://{args.host}:{args.port}/health")
    log("按 Ctrl+C 停止服务")
    log("==========================================================")

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log("正在关闭本地 ASR 服务...")
        server.server_close()


if __name__ == "__main__":
    main()
