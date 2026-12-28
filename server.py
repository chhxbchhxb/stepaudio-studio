#!/usr/bin/env python3
"""StepAudio Studio — 本地版 StepAudio Playground（走 Step Plan 套餐额度）。

只依赖 Python 标准库（3.9+）。所有模型请求由本进程加上 STEPFUN_API_KEY 后
转发到 api.stepfun.com/step_plan/v1。

Key 读取顺序：
  1. 环境变量 STEPFUN_API_KEY / STEP_API_KEY
  2. ~/.hermes/.env 里的 STEPFUN_API_KEY
  3. 本目录 .env

可选认证（外网暴露时启用）：
  STEPAUDIO_AUTH=user:pass                      直接给账号口令
  STEPAUDIO_AUTH_USER + STEPAUDIO_AUTH_PASS_ENV 口令变量名，从 ~/.hermes/.env 读
  两者都不配 → 不启用认证。启用后除 /api/health 外全部要求 HTTP Basic。

用法：
    python3 server.py                       # 默认 127.0.0.1:8188
    python3 server.py --host 0.0.0.0        # 给 Lucky 反代用（外网入口 18996）
    python3 server.py --port 9000
"""
from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import os
import random
import re
import secrets
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"

API_BASE = "https://api.stepfun.com/step_plan/v1"
REALTIME_WS = "wss://api.stepfun.com/step_plan/v1/realtime"
REALTIME_MODEL = "stepaudio-3-realtime"
REALTIME_VOICES = [
    "elegantgentle-female",
    "magnetic-voiced-male",
    "lively-girl",
    "livelybreezy-female",
    "soft-spoken-gentleman",
    "vibrant-youth",
]
MAX_BODY = 64 * 1024 * 1024  # 音频上传上限（base64 后）
DATA_DIR = ROOT / "data" / "music"  # 「我的创作」落盘目录（.gitignore 已排除）


def _load_key() -> str:
    for name in ("STEPFUN_API_KEY", "STEP_API_KEY"):
        v = os.environ.get(name, "").strip()
        if v:
            return v
    for path in (Path.home() / ".hermes" / ".env", ROOT / ".env"):
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for line in text.splitlines():
            m = re.match(
                r"\s*(?:export\s+)?(STEPFUN_API_KEY|STEP_API_KEY)\s*=\s*(.+?)\s*$", line
            )
            if m:
                return m.group(2).strip().strip('"').strip("'")
    return ""


KEY = _load_key()


# ---------------------------------------------------------------- auth (外网暴露时启用)
# 优先级：STEPAUDIO_AUTH=user:pass → STEPAUDIO_AUTH_USER + STEPAUDIO_AUTH_PASS_ENV（指向 ~/.hermes/.env 里的变量名）。
# 两者都没有 → 不启用认证（本机 127.0.0.1 直接访问时的默认状态）。
AUTH_USER = os.environ.get("STEPAUDIO_AUTH_USER", "admin")


def _read_env_var(name: str) -> str:
    try:
        for line in (Path.home() / ".hermes" / ".env").read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if line.startswith(name + "="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    except OSError:
        pass
    return ""


def _resolve_auth() -> str:
    raw = os.environ.get("STEPAUDIO_AUTH", "").strip()
    if raw:
        return raw
    env_name = os.environ.get("STEPAUDIO_AUTH_PASS_ENV", "").strip()
    if env_name:
        pw = _read_env_var(env_name)
        if pw:
            return f"{AUTH_USER}:{pw}"
    return ""


AUTH = _resolve_auth()


# ---------------------------------------------------------------- upstream


def _upstream(method, path, body=None, content_type=None, timeout=180, accept=None):
    """Call api.stepfun.com/step_plan/v1. Returns (status, content_type, bytes)."""
    req = urllib.request.Request(API_BASE + path, data=body, method=method)
    req.add_header("Authorization", "Bearer " + KEY)
    if body is not None:
        req.add_header("Content-Type", content_type or "application/json; charset=utf-8")
    if accept:
        req.add_header("Accept", accept)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return (
                resp.status,
                resp.headers.get("Content-Type", "application/octet-stream"),
                resp.read(),
            )
    except urllib.error.HTTPError as e:
        body_bytes = e.read() if e.fp else b""
        ct = e.headers.get("Content-Type", "application/json") if e.headers else "application/json"
        return e.code, ct, body_bytes
    except Exception as e:  # noqa: BLE001 — surface as a JSON error for the page
        return 502, "application/json", json.dumps(
            {"error": {"message": "无法连接 StepFun：%s" % e}}
        ).encode("utf-8")


def _asr_sse(payload: dict) -> dict:
    """POST /audio/asr/sse 并聚合 SSE 事件为 {text, segments, usage}。"""
    req = urllib.request.Request(
        API_BASE + "/audio/asr/sse",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        method="POST",
    )
    req.add_header("Authorization", "Bearer " + KEY)
    req.add_header("Content-Type", "application/json")
    req.add_header("Accept", "text/event-stream")

    text = ""
    segments = []  # [{"start_ms": int, "text": str}]
    usage = None
    error = None
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            for raw in resp:
                line = raw.decode("utf-8", "ignore").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if not data or data == "[DONE]":
                    continue
                try:
                    ev = json.loads(data)
                except json.JSONDecodeError:
                    continue
                etype = ev.get("type")
                if etype == "transcript.text.delta":
                    delta = ev.get("delta") or ""
                    if delta:
                        text += delta
                        start = ev.get("start_time")
                        if segments and start is not None and segments[-1].get("start_ms") is not None:
                            # 同一口气的碎字并成一条（间隔 < 1500ms）
                            if start - segments[-1]["start_ms"] < 1500:
                                segments[-1]["text"] += delta
                            else:
                                segments.append({"start_ms": start, "text": delta})
                        else:
                            segments.append(
                                {"start_ms": start if start is not None else None, "text": delta}
                            )
                elif etype == "transcript.text.done":
                    text = ev.get("text") or text
                    usage = ev.get("usage")
                elif etype == "error":
                    error = ev.get("error") or ev
    except urllib.error.HTTPError as e:
        body = e.read() if e.fp else b""
        return {"error": {"status": e.code, "message": body.decode("utf-8", "ignore")[:1500]}}
    except Exception as e:  # noqa: BLE001
        return {"error": {"message": "ASR 流式请求失败：%s" % e}}

    if error:
        return {"error": error}
    return {"text": text, "segments": segments, "usage": usage}


def _unescape_lyrics(s):
    """StepFun 返回的歌词里换行是字面量 \\n（双转义），转回真换行。"""
    if not s:
        return ""
    return s.replace("\\n", "\n")


def _music_audio_path(mid, meta):
    """meta 里的 format 只留短字母数字，再拼音频文件路径（GET / DELETE 共用）。"""
    fmt = re.sub(r"[^a-z0-9]", "", str(meta.get("format") or "mp3").lower())[:6] or "mp3"
    return DATA_DIR / (mid + "." + fmt)


def _music_library():
    """列出 data/music 下已保存歌曲的元数据（新 → 旧）。"""
    items = []
    if DATA_DIR.is_dir():
        for mp in DATA_DIR.glob("*.json"):
            try:
                items.append(json.loads(mp.read_text(encoding="utf-8")))
            except (OSError, ValueError):
                continue
    items.sort(key=lambda x: x.get("created", 0), reverse=True)
    return items


def _music_autotitle(caption, lyrics):
    """用文本模型给歌起个短名；失败返回空串。"""
    prompt = (
        "根据下面的音乐描述和歌词，给这首歌起一个简短的中文歌名（不超过 12 个字）。"
        "只输出歌名本身，不要书名号、引号或任何解释。\n\n"
        "描述：" + (caption or "")[:300] + "\n"
        "歌词：\n" + (lyrics or "")[:1200]
    )
    payload = {
        "model": "step-3.5-flash",
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": 1000,  # 该模型先输出 reasoning，300 会把正文挤没
        "temperature": 0.8,
    }
    for _ in range(2):
        status, _, body = _upstream(
            "POST", "/chat/completions",
            body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            content_type="application/json; charset=utf-8", timeout=60,
        )
        if status != 200:
            continue
        try:
            d = json.loads(body.decode("utf-8"))
            content = (((d.get("choices") or [{}])[0].get("message") or {}).get("content") or "").strip()
        except (ValueError, UnicodeDecodeError, AttributeError, IndexError):
            continue
        if not content:
            continue
        line = content.splitlines()[0].strip()
        for ch in "《》\"'“”‘’「」":
            line = line.strip(ch)
        if line.strip():
            return line.strip()[:30]
    return ""


def _music_write_lyrics(caption, topic):
    """用文本模型按描述写一版歌词；失败返回 None。"""
    prompt = (
        "你是一位中文流行歌曲作词人。根据下面的音乐描述写一首完整歌词，"
        "带结构标签（如 [Intro] [Verse 1] [Chorus] [Bridge] [Outro]），标签独占一行。"
        "歌词 12–24 行，押韵自然、适合演唱。只输出歌词本身，不要解释、不要标题、不要代码块。\n\n"
        "音乐描述：" + (caption or "")[:500] + "\n"
        + (("主题：" + topic[:200] + "\n") if topic else "")
    )
    payload = {
        "model": "step-3.7-flash",
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": 2000,
        "temperature": 0.9,
        "reasoning_effort": "low",
    }
    for _ in range(2):
        status, _, body = _upstream(
            "POST", "/chat/completions",
            body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            content_type="application/json; charset=utf-8", timeout=90,
        )
        if status != 200:
            continue
        try:
            d = json.loads(body.decode("utf-8"))
            content = (((d.get("choices") or [{}])[0].get("message") or {}).get("content") or "").strip()
        except (ValueError, UnicodeDecodeError, AttributeError, IndexError):
            continue
        if not content:
            continue
        content = re.sub(r"^```[a-zA-Z]*\s*", "", content)
        content = re.sub(r"\s*```$", "", content).strip()
        if content:
            return _unescape_lyrics(content)[:4000]
    return None


MUSIC_IDEA_SEEDS = [
    "雨后的城市夜景", "深夜的便利店", "海边清晨", "老城区的午后", "霓虹夜市",
    "山顶的日落", "旧书店的角落", "雪夜里的列车", "夏夜的阳台", "加班的写字楼",
    "校园操场", "异乡的车站", "海边公路", "山间小屋", "秋天的梧桐道",
]


def _chat_text(prompt, max_tokens=800, temperature=0.9, timeout=60):
    """POST /chat/completions（step-3.7-flash），返回清理后的纯文本；失败返回 None。"""
    payload = {
        "model": "step-3.7-flash",
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": temperature,
        "reasoning_effort": "low",
    }
    for _ in range(2):
        status, _, body = _upstream(
            "POST", "/chat/completions",
            body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            content_type="application/json; charset=utf-8", timeout=timeout,
        )
        if status != 200:
            continue
        try:
            d = json.loads(body.decode("utf-8"))
            content = (((d.get("choices") or [{}])[0].get("message") or {}).get("content") or "").strip()
        except (ValueError, UnicodeDecodeError, AttributeError, IndexError):
            continue
        if not content:
            continue
        content = re.sub(r"^```[a-zA-Z]*\s*", "", content)
        content = re.sub(r"\s*```$", "", content).strip()
        content = re.sub(r"\s+", " ", content).strip("《》\"'“”‘’「」")
        if content:
            return content
    return None


def _music_idea():
    """用文本模型写一条音乐描述（随机灵感）；失败返回 None。"""
    prompt = (
        "你是音乐制作人。写一条给 AI 音乐生成器的中文音乐描述（一段话，不分行，60–140 字），"
        "要包含：流派风格、人声类型（男声/女声/纯音乐）、主要乐器、氛围与节奏，可带调式或 BPM。"
        "只输出描述本身，不要引号、书名号、解释或代码块。\n"
        "这次请围绕这个场景：" + random.choice(MUSIC_IDEA_SEEDS)
    )
    text = _chat_text(prompt, temperature=1.0)
    return text[:400] if text else None


def _music_optimize(caption):
    """把用户自己写的音乐描述改写成更适合音乐生成的版本；失败返回 None。"""
    prompt = (
        "你是 AI 音乐生成提示词专家。把下面这条音乐描述改写成更适合 AI 音乐生成器的中文描述"
        "（一段话，不分行，60–160 字）：保留用户原意与关键元素，补齐流派风格、人声类型"
        "（男声/女声/纯音乐）、主要乐器、氛围与节奏，可带调式或 BPM。"
        "只输出改写后的描述，不要引号、书名号、解释或代码块。\n\n"
        "原描述：" + caption[:500]
    )
    text = _chat_text(prompt, temperature=0.7)
    return text[:400] if text else None


def _music_save(task_id, q):
    """把 SUCCESS 的音乐结果落盘到 data/music/（音频 + meta json），返回 meta。"""
    mid = re.sub(r"[^A-Za-z0-9_-]", "", str(task_id or ""))[:64]
    if not mid or not q.get("audio"):
        return None
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    fmt = str(q.get("response_format") or "mp3").lower()
    if fmt not in ("mp3", "wav", "flac", "opus", "pcm"):
        fmt = "mp3"
    audio = base64.b64decode(q["audio"])
    (DATA_DIR / (mid + "." + fmt)).write_bytes(audio)
    meta_path = DATA_DIR / (mid + ".json")
    lyrics = _unescape_lyrics(q.get("rewritten_lyrics") or q.get("lyrics") or "")
    if re.sub(r"\[[^\]]*\]", "", lyrics).strip() == "":
        lyrics = ""  # 纯音乐只有 [Instrumental] 占位
    meta = {}
    if meta_path.is_file():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            meta = {}
    meta.update(
        {
            "id": mid,
            "title": meta.get("title") or "",
            "caption": q.get("caption") or "",
            "rewritten_caption": q.get("rewritten_caption") or "",
            "lyrics": lyrics,
            "task": q.get("task") or "",
            "format": fmt,
            "size": len(audio),
            "sample_rate": q.get("sample_rate"),
            "created": meta.get("created") or int(time.time()),
        }
    )
    meta_path.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    return meta


# ---------------------------------------------------------------- handler


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "StepAudioStudio/1.0"

    def log_message(self, fmt, *args):  # quieter, structured-ish
        sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    # ---------- helpers

    def _send(self, status, content_type, body):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send(status, "application/json; charset=utf-8", body)

    def _read_body(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n > MAX_BODY:
            return None
        return self.rfile.read(n) if n else b""

    def _auth_guard(self) -> bool:
        """True = 放行。配了认证时，除 /api/health 外所有路径都要 HTTP Basic。"""
        if not AUTH:
            return True
        header = self.headers.get("Authorization", "")
        if header.startswith("Basic "):
            try:
                raw = base64.b64decode(header[6:].strip(), validate=True).decode("utf-8")
                user, sep, pw = raw.partition(":")
                want_user, _, want_pw = AUTH.partition(":")
                if sep and secrets.compare_digest(user.encode("utf-8"), want_user.encode("utf-8")) \
                        and secrets.compare_digest(pw.encode("utf-8"), want_pw.encode("utf-8")):
                    return True
            except Exception:
                pass
        body = json.dumps({"error": {"message": "auth required"}}).encode("utf-8")
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="StepAudio Studio"')
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)
        return False

    def _serve_static(self, path):
        rel = path.lstrip("/")
        if rel.startswith("static/"):
            rel = rel[len("static/"):]
        candidate = (STATIC / rel).resolve()
        try:
            candidate.relative_to(STATIC.resolve())
        except ValueError:
            return self._json(404, {"error": {"message": "not found"}})
        if not candidate.is_file():
            return self._json(404, {"error": {"message": "not found"}})
        ctype = mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        self._send(200, ctype, candidate.read_bytes())

    # ---------- GET

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path != "/api/health" and not self._auth_guard():
            return
        if path in ("/", "/index.html"):
            return self._serve_static("index.html")
        if path.startswith("/static/"):
            return self._serve_static(path)
        if path == "/favicon.ico":
            return self._send(204, "image/x-icon", b"")
        if path == "/api/health":
            return self._json(
                200,
                {
                    "ok": True,
                    "key_configured": bool(KEY),
                    "key_tail": KEY[-4:] if KEY else "",
                    "base": API_BASE,
                    "realtime_model": REALTIME_MODEL,
                    "time": datetime.now().isoformat(timespec="seconds"),
                },
            )
        if path == "/api/realtime/session":
            if not KEY:
                return self._json(500, {"error": {"message": "缺少 STEPFUN_API_KEY"}})
            return self._json(
                200,
                {
                    "url": "%s?model=%s" % (REALTIME_WS, REALTIME_MODEL),
                    # 浏览器 WebSocket 不能带 Authorization 头，StepFun 走 OpenAI 风格的子协议认证
                    "protocols": ["realtime", "openai-insecure-api-key." + KEY],
                    "model": REALTIME_MODEL,
                    "voices": REALTIME_VOICES,
                },
            )
        if path == "/api/usage":
            status, rct, body = _upstream("GET", "/usage", timeout=20)
            return self._send(status, rct, body)
        if path == "/api/music/library":
            return self._json(200, {"items": _music_library()})
        if path.startswith("/api/music/library/"):
            mid = path[len("/api/music/library/"):]
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", mid):
                return self._json(404, {"error": {"message": "not found"}})
            mp = DATA_DIR / (mid + ".json")
            if not mp.is_file():
                return self._json(404, {"error": {"message": "not found"}})
            try:
                meta = json.loads(mp.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return self._json(404, {"error": {"message": "not found"}})
            ap = _music_audio_path(mid, meta)
            if not ap.is_file():
                return self._json(404, {"error": {"message": "not found"}})
            ctype = mimetypes.guess_type(ap.name)[0] or "audio/mpeg"
            return self._send(200, ctype, ap.read_bytes())
        return self._json(404, {"error": {"message": "not found"}})

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        raw = self._read_body()
        if raw is None:
            return self._json(413, {"error": {"message": "请求体过大（限 64MB）"}})
        if not self._auth_guard():
            return

        if path == "/api/tts":
            return self._forward_json(raw, "/audio/speech")
        if path == "/api/gen":
            return self._forward_json(raw, "/audio/generate")
        if path == "/api/music/submit":
            return self._forward_json(raw, "/audio/music/submit", timeout=60)
        if path == "/api/music/query":
            return self._music_query(raw)
        if path == "/api/music/lyrics":
            return self._music_lyrics(raw)
        if path == "/api/music/idea":
            idea = _music_idea()
            if idea is None:
                return self._json(502, {"error": {"message": "灵感生成失败：模型没有返回内容"}})
            return self._json(200, {"idea": idea})
        if path == "/api/music/optimize":
            try:
                payload = json.loads(raw.decode("utf-8")) if raw else {}
            except (ValueError, UnicodeDecodeError):
                return self._json(400, {"error": {"message": "JSON 解析失败"}})
            caption = str(payload.get("caption") or "").strip()
            if not caption:
                return self._json(400, {"error": {"message": "先写点描述，AI 帮你优化"}})
            out = _music_optimize(caption)
            if out is None:
                return self._json(502, {"error": {"message": "优化失败：模型没有返回内容"}})
            return self._json(200, {"caption": out})
        if path == "/api/chat":
            return self._forward_json(raw, "/chat/completions")
        if path == "/api/asr":
            ctype = self.headers.get("Content-Type", "")
            status, rct, body = _upstream(
                "POST", "/audio/transcriptions", body=raw, content_type=ctype, timeout=300
            )
            return self._send(status, rct, body)
        if path == "/api/asr/sse":
            try:
                payload = json.loads(raw.decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                return self._json(400, {"error": {"message": "JSON 解析失败"}})
            result = _asr_sse(payload)
            if "error" in result:
                return self._json(502, result)
            return self._json(200, result)
        return self._json(404, {"error": {"message": "not found"}})

    def do_DELETE(self):
        path = self.path.split("?", 1)[0]
        if not self._auth_guard():
            return
        if path.startswith("/api/music/library/"):
            mid = path[len("/api/music/library/"):]
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", mid):
                return self._json(404, {"error": {"message": "not found"}})
            mp = DATA_DIR / (mid + ".json")
            if not mp.is_file():
                return self._json(404, {"error": {"message": "not found"}})
            try:
                meta = json.loads(mp.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                meta = {}
            removed = []
            for p in (mp, _music_audio_path(mid, meta)):
                try:
                    if p.is_file():
                        p.unlink()
                        removed.append(p.name)
                except OSError:
                    pass
            if not removed:
                return self._json(500, {"error": {"message": "删除失败"}})
            return self._json(200, {"deleted": mid, "files": removed})
        return self._json(404, {"error": {"message": "not found"}})

    def _music_lyrics(self, raw):
        """POST /api/music/lyrics：按描述/主题让文本模型写一版歌词。"""
        if not raw:
            return self._json(400, {"error": {"message": "空请求体"}})
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return self._json(400, {"error": {"message": "JSON 解析失败"}})
        caption = str(payload.get("caption") or "").strip()
        topic = str(payload.get("topic") or "").strip()
        if not caption and not topic:
            return self._json(400, {"error": {"message": "先写音乐描述或主题"}})
        lyrics = _music_write_lyrics(caption, topic)
        if lyrics is None:
            return self._json(502, {"error": {"message": "写词失败：模型没有返回内容"}})
        return self._json(200, {"lyrics": lyrics})

    def _music_query(self, raw):
        """转发 /audio/music/query；SUCCESS 时落盘 + 自动起歌名，响应里带上 title/id。"""
        if not raw:
            return self._json(400, {"error": {"message": "空请求体"}})
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return self._json(400, {"error": {"message": "JSON 解析失败"}})
        status, rct, body = _upstream(
            "POST", "/audio/music/query", body=raw,
            content_type="application/json; charset=utf-8", timeout=30,
        )
        if status == 200:
            try:
                q = json.loads(body.decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                q = None
            if isinstance(q, dict) and q.get("status") == "SUCCESS" and q.get("audio"):
                for k in ("lyrics", "rewritten_lyrics"):
                    if isinstance(q.get(k), str):
                        q[k] = _unescape_lyrics(q[k])
                try:
                    meta = _music_save(payload.get("task_id"), q)
                except Exception as e:  # noqa: BLE001 — 落盘失败不影响播放
                    meta = None
                    sys.stderr.write("[music] save failed: %s\n" % e)
                if meta is not None:
                    if not meta.get("title"):
                        meta["title"] = _music_autotitle(meta.get("caption"), meta.get("lyrics"))
                        mp = DATA_DIR / (meta["id"] + ".json")
                        try:
                            mp.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
                        except OSError:
                            pass
                    q["title"] = meta.get("title") or ""
                    q["saved_id"] = meta["id"]
                    body = json.dumps(q, ensure_ascii=False).encode("utf-8")
                    rct = "application/json; charset=utf-8"
        self._send(status, rct, body)

    def _forward_json(self, raw, upstream_path, timeout=180):
        if not raw:
            return self._json(400, {"error": {"message": "空请求体"}})
        try:
            json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return self._json(400, {"error": {"message": "JSON 解析失败"}})
        status, rct, body = _upstream(
            "POST", upstream_path, body=raw, content_type="application/json; charset=utf-8",
            timeout=timeout,
        )
        self._send(status, rct, body)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8188)
    args = ap.parse_args()

    if not KEY:
        print(
            "!! 未找到 STEPFUN_API_KEY（环境变量或 ~/.hermes/.env）— 页面能开，但无法调用模型。",
            file=sys.stderr,
        )
    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    print("StepAudio Studio → http://%s:%d  (key …%s)" % (args.host, args.port, KEY[-4:] if KEY else "----"))
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")


if __name__ == "__main__":
    main()
