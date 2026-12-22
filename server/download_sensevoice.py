# -*- coding: utf-8 -*-
"""
下载本地 SenseVoiceSmall INT8 ONNX 模型（用于 sherpa-onnx 极速 CPU 推理）
目标目录：server/models/sense-voice/
"""
import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
TARGET_DIR = os.path.join(HERE, "models", "sense-voice")
os.makedirs(TARGET_DIR, exist_ok=True)

FILES = [
    (
        "tokens.txt",
        [
            "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt",
            "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt",
        ],
        10_000,
    ),
    (
        "model.int8.onnx",
        [
            "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx",
            "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx",
        ],
        100_000_000,
    ),
]


def download_file(filename: str, urls: list[str], min_bytes: int):
    dest = os.path.join(TARGET_DIR, filename)
    if os.path.isfile(dest) and os.path.getsize(dest) >= min_bytes:
        print(f"✔ 已存在: {dest} ({os.path.getsize(dest) / 1024 / 1024:.1f} MB)", flush=True)
        return

    tmp = dest + ".part"
    last_err = None
    for url in urls:
        try:
            print(f"正在下载 {filename} <- {url}", flush=True)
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
                        if pct >= last_pct + 10 or pct == 100:
                            last_pct = pct
                            print(f"  {filename}: {pct}% ({done / 1024 / 1024:.1f}/{total / 1024 / 1024:.1f} MB)", flush=True)
            if os.path.getsize(tmp) < min_bytes:
                raise RuntimeError(f"下载文件过小: {os.path.getsize(tmp)} bytes")
            os.replace(tmp, dest)
            print(f"✔ 下载完成: {dest}", flush=True)
            return
        except Exception as err:
            last_err = err
            print(f"  镜像失败 ({err})，尝试下一个源...", flush=True)
            if os.path.exists(tmp):
                try:
                    os.remove(tmp)
                except OSError:
                    pass
    raise RuntimeError(f"下载 {filename} 失败: {last_err}")


if __name__ == "__main__":
    for name, urls, min_size in FILES:
        download_file(name, urls, min_size)
    print("ALL_READY", flush=True)
