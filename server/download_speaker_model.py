# -*- coding: utf-8 -*-
"""
下载中文 3D-Speaker 声纹提取 ONNX 模型（用于 sherpa-onnx SpeakerEmbeddingExtractor）
目标目录：server/models/speaker/
"""
import os
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
TARGET_DIR = os.path.join(HERE, "models", "speaker")
os.makedirs(TARGET_DIR, exist_ok=True)

MODEL_FILENAME = "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx"
URLS = [
    "https://hf-mirror.com/csukuangfj/speaker-embedding-models/resolve/main/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx",
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx",
    "https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/main/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx",
]


def download_model():
    dest = os.path.join(TARGET_DIR, MODEL_FILENAME)
    if os.path.isfile(dest) and os.path.getsize(dest) >= 15_000_000:
        print(f"✔ 声纹模型已存在: {dest} ({os.path.getsize(dest) / 1024 / 1024:.1f} MB)", flush=True)
        return dest

    tmp = dest + ".part"
    last_err = None
    for url in URLS:
        try:
            print(f"正在下载声纹模型 <- {url}", flush=True)
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=60) as resp, open(tmp, "wb") as out:
                total = int(resp.headers.get("Content-Length") or 0)
                done = 0
                last_pct = -1
                while True:
                    chunk = resp.read(1024 * 256)
                    if not chunk:
                        break
                    out.write(chunk)
                    done += len(chunk)
                    if total > 0:
                        pct = int(done * 100 / total)
                        if pct >= last_pct + 20 or pct == 100:
                            last_pct = pct
                            print(f"  {MODEL_FILENAME}: {pct}% ({done / 1024 / 1024:.1f}/{total / 1024 / 1024:.1f} MB)", flush=True)
            if os.path.getsize(tmp) < 15_000_000:
                raise RuntimeError(f"文件过小: {os.path.getsize(tmp)} bytes")
            os.replace(tmp, dest)
            print(f"✔ 声纹模型下载完成: {dest} ({os.path.getsize(dest) / 1024 / 1024:.1f} MB)", flush=True)
            return dest
        except Exception as err:
            last_err = err
            print(f"  源失败 ({err})，尝试下一个源...", flush=True)
            if os.path.exists(tmp):
                try:
                    os.remove(tmp)
                except OSError:
                    pass
    raise RuntimeError(f"下载声纹模型失败: {last_err}")


if __name__ == "__main__":
    download_model()
    print("SPEAKER_MODEL_READY", flush=True)
