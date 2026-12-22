# -*- coding: utf-8 -*-
"""
B站实时悬浮字幕 Pro — Chrome/Edge Native Messaging 自动拉起宿主
==============================================================
当浏览器扩展点击「开启直播字幕」且检测到本地 Whisper Server 未运行时，
自动在后台无黑框静默启动 server/whisper_server.py，等待 /health 就绪后返回。
"""
import json
import os
import struct
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER_SCRIPT = os.path.join(HERE, "whisper_server.py")
PID_FILE = os.path.join(HERE, "whisper_server.pid")
LOG_FILE = os.path.join(HERE, "whisper_server.log")


def read_native_message():
    raw_len = sys.stdin.buffer.read(4)
    if not raw_len or len(raw_len) < 4:
        return None
    msg_len = struct.unpack("<I", raw_len)[0]
    if msg_len == 0 or msg_len > 1024 * 1024:
        return None
    raw_msg = sys.stdin.buffer.read(msg_len)
    return json.loads(raw_msg.decode("utf-8"))


def write_native_message(payload: dict):
    encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def get_health_info(host: str, port: int, timeout: float = 0.8):
    url = f"http://{host}:{port}/health"
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            if 200 <= resp.status < 300:
                raw = resp.read().decode("utf-8", errors="replace")
                try:
                    return json.loads(raw)
                except Exception:
                    return {"status": "ok"}
    except Exception:
        return None
    return None


def check_health(host: str, port: int, timeout: float = 0.8) -> bool:
    return get_health_info(host, port, timeout=timeout) is not None


def start_whisper_detached(host: str, port: int, model: str, device: str, lang: str):
    cmd = [
        sys.executable,
        SERVER_SCRIPT,
        "--host",
        str(host),
        "--port",
        str(port),
        "--model",
        str(model),
        "--device",
        str(device),
        "--lang",
        str(lang),
    ]

    creationflags = 0
    if sys.platform == "win32":
        creationflags = (
            getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
            | getattr(subprocess, "DETACHED_PROCESS", 0x00000008)
            | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
        )

    log_fp = open(LOG_FILE, "a", encoding="utf-8", errors="replace")
    try:
        proc = subprocess.Popen(
            cmd,
            cwd=HERE,
            stdin=subprocess.DEVNULL,
            stdout=log_fp,
            stderr=log_fp,
            creationflags=creationflags,
            close_fds=True,
        )
    finally:
        log_fp.close()

    try:
        with open(PID_FILE, "w", encoding="utf-8") as f:
            f.write(str(proc.pid))
    except OSError:
        pass
    return proc


def handle_ensure_running(req: dict) -> dict:
    host = str(req.get("host") or "127.0.0.1")
    port = int(req.get("port") or 8000)
    model = str(req.get("model") or "sensevoice")
    device = str(req.get("device") or "auto")
    lang = str(req.get("lang") or "zh")
    wait_sec = float(req.get("waitSec") or 25.0)

    want_engine = "sensevoice" if "sense" in model.lower() else "whisper"
    want_speaker = bool(req.get("speakerDiarization", True))
    health = get_health_info(host, port, timeout=0.8)
    if health:
        running_engine = str(health.get("engine") or "whisper").lower()
        has_speaker = bool(health.get("speaker_diarization"))
        speaker_dir = os.path.join(HERE, "models", "speaker")
        local_spk_available = os.path.isdir(speaker_dir) and any(
            f.lower().endswith(".onnx") for f in os.listdir(speaker_dir)
        )
        speaker_ok = (not want_speaker) or (not local_spk_available) or has_speaker
        if running_engine == want_engine and speaker_ok:
            return {"ok": True, "alreadyRunning": True, "port": port, "engine": running_engine}
        # 端口上正在运行旧版本或另一引擎，自动重启升级
        handle_stop_server()
        time.sleep(0.5)

    if not os.path.exists(SERVER_SCRIPT):
        return {"ok": False, "error": f"未找到服务脚本: {SERVER_SCRIPT}"}

    try:
        proc = start_whisper_detached(host, port, model, device, lang)
    except Exception as err:
        return {"ok": False, "error": f"启动 Whisper Server 失败: {err}"}

    deadline = time.time() + wait_sec
    while time.time() < deadline:
        if check_health(host, port, timeout=0.6):
            return {"ok": True, "started": True, "pid": proc.pid, "port": port}
        if proc.poll() is not None:
            tail = ""
            try:
                with open(LOG_FILE, "r", encoding="utf-8", errors="replace") as f:
                    tail = f.read()[-300:].strip()
            except OSError:
                pass
            return {
                "ok": False,
                "error": f"Whisper Server 异常退出 (code={proc.returncode}): {tail}",
            }
        time.sleep(0.4)

    return {
        "ok": False,
        "error": f"Whisper Server 启动超过 {int(wait_sec)}s 仍未就绪，请查看 server/whisper_server.log",
    }


def handle_stop_server() -> dict:
    if not os.path.exists(PID_FILE):
        return {"ok": True, "stopped": False, "message": "未找到托管进程 PID"}
    try:
        pid = int(open(PID_FILE, "r", encoding="utf-8").read().strip())
        if sys.platform == "win32":
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/F", "/T"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000),
            )
        else:
            os.kill(pid, 15)
        try:
            os.remove(PID_FILE)
        except OSError:
            pass
        return {"ok": True, "stopped": True, "pid": pid}
    except Exception as err:
        return {"ok": False, "error": str(err)}


def main():
    req = read_native_message()
    if not req:
        return
    action = req.get("action")
    if action == "ensure_running":
        resp = handle_ensure_running(req)
    elif action == "stop_server":
        resp = handle_stop_server()
    elif action == "status":
        host = str(req.get("host") or "127.0.0.1")
        port = int(req.get("port") or 8000)
        resp = {"ok": True, "running": check_health(host, port, timeout=0.8), "port": port}
    else:
        resp = {"ok": False, "error": f"Unknown action: {action}"}
    write_native_message(resp)


if __name__ == "__main__":
    main()
