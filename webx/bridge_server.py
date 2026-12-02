"""Unified Local Bridge Server on http://127.0.0.1:8766 (Step 5 live Brave fix).

Exposes:
- GET  /health  -> {ok: true, llm: ..., tts: "woof_local", tts_ok: ..., stt: ...}
- POST /explain -> {text, tag, href, hostname, context} -> 2-line Cursor Explain JSON
- POST /tts     -> {text, voice} -> audio/wav bytes via Underdog Woof
- POST /stt     -> audio/webm or audio/wav bytes -> {ok: true, text} via local Whisper
"""

from __future__ import annotations

import base64
from collections import OrderedDict
import hashlib
import inspect
import json
import os
import queue
import re
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs
import uuid

from webx.canvas_gen import CanvasComposer
from webx.community_lists import validate_community_trap_list
from webx.cursor_explain import CursorExplainEngine
from webx.doc_dropzone import DocDropzoneEngine
from webx.dryrun_audit import (
    audit_dryrun_plan,
    mint_dryrun_receipt,
    verify_dryrun_receipt_payload,
)
from webx.explain_beats import generate_explain_beats
from webx.memory_store import LocalMemoryStore
from webx.mindmap_gen import MindmapGenerator
from webx.observability import collector as obs_collector, extract_client_identity, is_ignored_path
from webx.observability_ui import render_observability_html
from webx.pocket_export import PocketBundleStore
from webx.prereq_learning import explain_prerequisite, extract_prereq_graph, extract_prerequisites
from webx.providers.llm_adapters import OpenAICompatibleLLMProvider
from webx.providers.stt_adapters import WhisperLocalSTTProvider, elevenlabs_transcribe_indic
from webx.providers.elevenlabs_tts import HybridTTSProvider, resolve_tts_lang
from webx.providers.tts_woof import WoofLocalTTSProvider, format_for_speech, strip_think_blocks
from webx.skills_pack import sign_skill_pack, verify_skill_pack
from webx.tab_briefing import TabBriefingEngine
from webx.tab_comparator import compare_tabs_with_reasoning
from webx.vision_explain import VisionExplainEngine
from webx.video_timemachine import VideoTimeMachineEngine
from webx.visual_explainer import VisualExplainerEngine, clean_topic_query
from webx.xray_analyzer import analyze_xray
from webx.voice_router import (
    act_on_screen,
    generate_jarvis_briefing,
    generate_spoken_page_brief,
    resolve_default_ollama_model,
    resolve_voice_target,
    route_voice_utterance,
)
import httpx


DEFAULT_BRIDGE_HOST = "127.0.0.1"
DEFAULT_BRIDGE_PORT = int(os.getenv("WEBX_BRIDGE_PORT", "8766"))
DEFAULT_OLLAMA_OPENAI_URL = os.getenv("WEBX_OLLAMA_V1_URL", "http://127.0.0.1:11434/v1")
DEFAULT_OLLAMA_MODEL = resolve_default_ollama_model()
DEFAULT_CACHE_DIR = Path(os.getenv("WEBX_CACHE_DIR") or (Path(__file__).resolve().parent.parent / ".webx_cache"))


def load_dotenv_file(env_path: Path | None = None) -> None:
    """Auto-load repo .env into os.environ (setdefault) without overwriting explicit env vars."""
    p = env_path or (Path(__file__).resolve().parent.parent / ".env")
    if not p.is_file():
        return
    try:
        for raw_line in p.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip().strip("'\"")
            if key and val:
                os.environ.setdefault(key, val)
    except Exception:
        pass


load_dotenv_file()


def _sha256_hex(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


class _CachedTTSProxy:
    """Thread-safe memory + disk LRU cache around a TTS provider."""

    def __init__(self, inner: Any, max_entries: int = 64, cache_dir: str | Path | None = None) -> None:
        self._inner = inner
        self._max = max_entries
        self._lock = threading.Lock()
        self._synth_lock = threading.Lock()
        self._cache: OrderedDict[tuple[str, str, str, str], dict[str, Any]] = OrderedDict()
        self._disk_dir = (Path(cache_dir) if cache_dir is not None else DEFAULT_CACHE_DIR) / "tts"

    def health(self) -> dict[str, Any]:
        return self._inner.health() if hasattr(self._inner, "health") else {"ok": False}

    def warmup(self, voice: str = "") -> bool:
        return self._inner.warmup(voice=voice) if hasattr(self._inner, "warmup") else False

    def _disk_path(self, norm_voice: str, norm_text: str, ext: str = "wav") -> Path:
        return self._disk_dir / f"{_sha256_hex(f'{norm_voice}:{norm_text}')}.{ext}"

    def _put_mem(self, key: tuple[str, str, str, str], entry: dict[str, Any]) -> None:
        with self._lock:
            self._cache[key] = entry
            self._cache.move_to_end(key)
            while len(self._cache) > self._max:
                self._cache.popitem(last=False)

    def get_cached_meta(self, text: str, voice: str = "", tts_mode: str | None = None, language: str = "en") -> dict[str, Any] | None:
        norm_voice = (voice or getattr(self._inner, "voice", "Juno") or "Juno").strip().lower()
        norm_lang = (language or "en").strip().lower()
        norm_text = format_for_speech(str(text or "")) or "Done."
        mode = (tts_mode or "auto").strip().lower()
        prov_order = ("woof_local",) if mode == "local_only" else ("elevenlabs", "woof_local")
        for prov in prov_order:
            key = (prov, norm_voice, norm_lang, norm_text)
            with self._lock:
                cached = self._cache.get(key)
                if cached is not None:
                    self._cache.move_to_end(key)
                    return cached
            ext = "mp3" if prov == "elevenlabs" else "wav"
            disk_file = self._disk_path(f"{prov}:{norm_voice}:{norm_lang}" if prov == "elevenlabs" else norm_voice, norm_text, ext=ext)
            if disk_file.is_file():
                try:
                    raw = disk_file.read_bytes()
                    if raw:
                        entry = {
                            "audio_bytes": raw,
                            "audio_b64": base64.b64encode(raw).decode("ascii"),
                            "mime_type": "audio/mpeg" if ext == "mp3" else "audio/wav",
                            "provider": prov,
                            "model": "elevenlabs/eleven_flash_v2_5" if prov == "elevenlabs" else f"Underdog-Woof-{norm_voice.capitalize()}",
                            "fallback_used": False,
                        }
                        self._put_mem(key, entry)
                        return entry
                except Exception:
                    pass
        return None

    def get_cached(self, text: str, voice: str = "") -> bytes | None:
        meta = self.get_cached_meta(text, voice=voice)
        return meta["audio_bytes"] if meta else None

    def synthesize_with_meta(self, text: str, voice: str = "", tts_mode: str | None = None, language: str = "en") -> dict[str, Any]:
        cached = self.get_cached_meta(text, voice=voice, tts_mode=tts_mode, language=language)
        if cached is not None:
            return cached
        norm_voice = (voice or getattr(self._inner, "voice", "Juno") or "Juno").strip().lower()
        norm_lang = (language or "en").strip().lower()
        norm_text = format_for_speech(str(text or "")) or "Done."
        with self._synth_lock:
            cached_again = self.get_cached_meta(text, voice=voice, tts_mode=tts_mode, language=language)
            if cached_again is not None:
                return cached_again
            if hasattr(self._inner, "synthesize_with_meta"):
                try:
                    res = self._inner.synthesize_with_meta(norm_text, voice=voice, tts_mode=tts_mode, language=norm_lang)
                except TypeError:
                    res = self._inner.synthesize_with_meta(norm_text, voice=voice, tts_mode=tts_mode)
                raw = res["audio_bytes"]
                mime = res.get("mime_type", "audio/wav")
                prov = res.get("provider", "woof_local")
                model = res.get("model", f"Underdog-Woof-{norm_voice.capitalize()}")
                fallback_used = bool(res.get("fallback_used", False))
            else:
                raw = self._inner.synthesize(norm_text, voice=voice)
                mime = "audio/wav"
                prov = getattr(self._inner, "name", "woof_local")
                model = getattr(self._inner, "model", f"Underdog-Woof-{norm_voice.capitalize()}")
                fallback_used = False
        entry = {
            "audio_bytes": raw,
            "audio_b64": base64.b64encode(raw).decode("ascii"),
            "mime_type": mime,
            "provider": prov,
            "model": model,
            "fallback_used": fallback_used,
        }
        key = (prov, norm_voice, norm_lang, norm_text)
        self._put_mem(key, entry)
        try:
            self._disk_dir.mkdir(parents=True, exist_ok=True)
            ext = "mp3" if mime == "audio/mpeg" else "wav"
            dpath = self._disk_path(f"{prov}:{norm_voice}:{norm_lang}" if prov == "elevenlabs" else norm_voice, norm_text, ext=ext)
            dpath.write_bytes(raw)
        except Exception:
            pass
        return entry

    def synthesize(self, text: str, voice: str = "") -> bytes:
        return self.synthesize_with_meta(text, voice=voice)["audio_bytes"]


class _BridgeLLMRouter:
    """Thin router wrapper matching CursorExplainEngine's router.generate_structured()."""

    def __init__(self, provider: Any) -> None:
        self.provider = provider

    def generate_structured(self, messages, json_schema, max_tokens: int = 80, timeout: float = 4.0):
        return self.provider.generate_structured(
            messages,
            json_schema,
            max_tokens=max_tokens,
            timeout=timeout,
        )


def _extract_audio_bytes(raw_body: bytes, content_type: str) -> tuple[bytes, str]:
    ct = (content_type or "").lower()
    suffix = ".wav" if "wav" in ct else ".webm"
    if "multipart/form-data" in ct and b"boundary=" in content_type.encode("utf-8", errors="ignore"):
        # Minimal multipart parser for FormData uploads if sent
        boundary = content_type.split("boundary=", 1)[1].strip().strip('"').encode("utf-8")
        parts = raw_body.split(b"--" + boundary)
        for part in parts:
            if b"\r\n\r\n" in part:
                hdr, body = part.split(b"\r\n\r\n", 1)
                if b"filename=" in hdr:
                    if b".wav" in hdr.lower():
                        suffix = ".wav"
                    return body.rstrip(b"\r\n--"), suffix
    return raw_body, suffix


def create_bridge_server(
    host: str = DEFAULT_BRIDGE_HOST,
    port: int = DEFAULT_BRIDGE_PORT,
    *,
    llm_provider: Any | None = None,
    tts_provider: Any | None = None,
    stt_provider: Any | None = None,
    vision_engine: Any | None = None,
    briefing_engine: Any | None = None,
    canvas_composer: Any | None = None,
    visual_explainer: Any | None = None,
    video_timemachine: Any | None = None,
    mindmap_generator: Any | None = None,
    doc_dropzone: Any | None = None,
    cache_dir: str | Path | None = None,
) -> ThreadingHTTPServer:
    """Create the unified Webx local bridge HTTP server."""
    load_dotenv_file()
    llm = llm_provider or OpenAICompatibleLLMProvider(
        name="ollama_v1",
        base_url=DEFAULT_OLLAMA_OPENAI_URL,
        model=DEFAULT_OLLAMA_MODEL,
        scope="local",
        num_ctx=4096,
    )
    resolved_cache_dir = Path(cache_dir) if cache_dir is not None else DEFAULT_CACHE_DIR
    raw_tts = tts_provider or HybridTTSProvider()
    tts = _CachedTTSProxy(raw_tts, max_entries=64, cache_dir=resolved_cache_dir)
    stt = stt_provider or WhisperLocalSTTProvider()
    explain_engine = CursorExplainEngine(router=_BridgeLLMRouter(llm))
    vision = vision_engine or VisionExplainEngine()
    briefing = briefing_engine or TabBriefingEngine(model=DEFAULT_OLLAMA_MODEL, tts_provider=tts)
    canvas = canvas_composer or CanvasComposer(model=DEFAULT_OLLAMA_MODEL)
    visual = visual_explainer or VisualExplainerEngine(model=DEFAULT_OLLAMA_MODEL, tts_provider=tts)
    video_tm = video_timemachine or VideoTimeMachineEngine(model=DEFAULT_OLLAMA_MODEL)
    mindmap_gen = mindmap_generator or MindmapGenerator(model=DEFAULT_OLLAMA_MODEL)
    dropzone = doc_dropzone or DocDropzoneEngine(model=DEFAULT_OLLAMA_MODEL)
    memory_store = LocalMemoryStore(db_path=resolved_cache_dir / "webx_memory.db")
    pocket_store = PocketBundleStore()
    visual_cache: OrderedDict[tuple[str, str], dict[str, Any]] = OrderedDict()
    visual_cache_lock = threading.Lock()
    visual_disk_dir = resolved_cache_dir / "visual"
    VISUAL_CACHE_MAX = 16
    mcp_lock = threading.Lock()
    mcp_queue: list[dict[str, Any]] = []
    mcp_results: dict[str, dict[str, Any]] = {}
    latest_receipt_info: dict[str, Any] = {
        "ok": True,
        "final_hash": None,
        "signature": None,
        "local_only": True,
        "events_count": 0,
    }

    class BridgeHandler(BaseHTTPRequestHandler):
        def send_response(self, code: int, message: str | None = None) -> None:
            self._obs_status = int(code)
            super().send_response(code, message)

        def _send_cors_headers(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Webx-Client-Id, X-Webx-Device")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Access-Control-Expose-Headers", "X-Webx-TTS-Provider, X-Webx-TTS-Model, X-Webx-TTS-Fallback")

        def _send_json(self, status: int, payload: dict[str, Any]) -> None:
            if int(status) >= 400 and isinstance(payload, dict) and payload.get("error"):
                self._obs_error = str(payload.get("error"))
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self._send_cors_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_body(self) -> bytes:
            length = int(self.headers.get("Content-Length") or "0")
            return self.rfile.read(length) if length > 0 else b""

        def _handle_tts_stream(
            self,
            *,
            text: str,
            voice: str = "Juno",
            speed: float = 1.15,
            tts_mode: str | None = None,
            lang: str = "en",
        ) -> None:
            t0 = time.perf_counter()
            try:
                eff_lang = resolve_tts_lang(text, lang)
                if hasattr(raw_tts, "stream_synthesize_chunks"):
                    mime, chunk_iter = raw_tts.stream_synthesize_chunks(
                        text,
                        voice=voice,
                        speed=speed,
                        tts_mode=tts_mode,
                        language=eff_lang,
                    )
                else:
                    wav = tts.synthesize(text, voice=voice)
                    mime, chunk_iter = "audio/wav", iter([wav])

                is_el = mime == "audio/mpeg"
                provider_used = "elevenlabs" if is_el else "woof"
                el_prov = getattr(raw_tts, "elevenlabs", None)
                el_model = el_prov.model_for_language(eff_lang) if el_prov and hasattr(el_prov, "model_for_language") else "eleven_flash_v2_5"
                model_used = f"elevenlabs/{el_model}" if is_el else f"Underdog-Woof-{(voice or 'Juno').strip().capitalize()}"
                el_configured = bool(getattr(el_prov, "api_key", ""))
                mode_norm = (tts_mode or getattr(raw_tts, "tts_mode", "auto") or "auto").strip().lower()
                fallback_used = (not is_el) and (mode_norm != "local_only") and el_configured

                self.send_response(200)
                self._send_cors_headers()
                self.send_header("Content-Type", mime)
                self.send_header("X-Webx-TTS-Provider", provider_used)
                self.send_header("X-Webx-TTS-Model", model_used)
                self.send_header("X-Webx-TTS-Fallback", "true" if fallback_used else "false")
                self.send_header("X-Accel-Buffering", "no")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "close")
                self.end_headers()
                first_logged = False
                for chunk in chunk_iter:
                    if not chunk:
                        continue
                    if not first_logged:
                        first_logged = True
                        fb_ms = int((time.perf_counter() - t0) * 1000)
                        print(f"[Webx Timing] /tts/stream tts_first_byte_ms={fb_ms} provider_used={provider_used}", flush=True)
                    self.wfile.write(chunk)
                    self.wfile.flush()
            except BrokenPipeError:
                return
            except Exception as exc:
                try:
                    self._send_json(503, {"ok": False, "error": str(exc)})
                except Exception:
                    pass

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self._send_cors_headers()
            self.end_headers()

        def _record_bridge_call(self, method: str, path: str, t0: float) -> None:
            if is_ignored_path(path):
                return
            lat_ms = (time.perf_counter() - t0) * 1000.0
            client_ip = self.client_address[0] if self.client_address else "127.0.0.1"
            cid, dev = extract_client_identity(self.headers, client_ip)
            status_code = int(getattr(self, "_obs_status", 200) or 200)
            err = str(getattr(self, "_obs_error", "") or "")
            obs_collector.record_event(
                source="bridge",
                method=method,
                route=path,
                action=path,
                status_code=status_code,
                ok=(status_code < 400),
                latency_ms=lat_ms,
                client_id=cid,
                device_label=dev,
                error_detail=err,
            )

        def do_GET(self) -> None:
            path = self.path.split("?", 1)[0]
            t0 = time.perf_counter()
            self._obs_status = 200
            self._obs_error = ""
            try:
                self._dispatch_GET()
            except Exception as exc:
                self._obs_status = 500
                self._obs_error = str(exc)
                try:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                except Exception:
                    pass
            finally:
                self._record_bridge_call("GET", path, t0)

        def _dispatch_GET(self) -> None:
            path = self.path.split("?", 1)[0]
            qs = parse_qs(self.path.split("?", 1)[1]) if "?" in self.path else {}
            if path == "/observability":
                html_path = Path(__file__).resolve().parent / "static" / "observability.html"
                body = html_path.read_bytes() if html_path.exists() else render_observability_html().encode("utf-8")
                self.send_response(200)
                self._send_cors_headers()
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if path.startswith("/observability/assets/"):
                asset_name = path[len("/observability/assets/"):].strip("/")
                if asset_name not in {"observability_3d.js", "observability_charts.js"}:
                    self._send_json(404, {"ok": False, "error": f"Unknown asset: {asset_name}"})
                    return
                asset_path = Path(__file__).resolve().parent / "static" / asset_name
                if not asset_path.exists():
                    self._send_json(404, {"ok": False, "error": f"Missing asset: {asset_name}"})
                    return
                body = asset_path.read_bytes()
                self.send_response(200)
                self._send_cors_headers()
                self.send_header("Content-Type", "application/javascript; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if path == "/api/observability/metrics":
                self._send_json(200, obs_collector.snapshot())
                return
            if path == "/metrics":
                body = obs_collector.render_prometheus().encode("utf-8")
                self.send_response(200)
                self._send_cors_headers()
                self.send_header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if path == "/api/observability/stream":
                sub_q = obs_collector.subscribe()
                try:
                    self.send_response(200)
                    self._send_cors_headers()
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    init_payload = {"type": "snapshot", "data": obs_collector.snapshot()}
                    init_msg = f"data: {json.dumps(init_payload)}\n\n".encode("utf-8")
                    self.wfile.write(init_msg)
                    self.wfile.flush()
                    while True:
                        try:
                            msg_obj = sub_q.get(timeout=2.0)
                            payload = f"data: {json.dumps(msg_obj)}\n\n".encode("utf-8")
                        except queue.Empty:
                            payload = b": keepalive\n\n"
                        self.wfile.write(payload)
                        self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, OSError):
                    return
                finally:
                    obs_collector.unsubscribe(sub_q)
                return
            if path == "/tts/stream":
                text = str((qs.get("text") or [""])[0]).strip()
                voice = str((qs.get("voice") or ["Juno"])[0]).strip()
                try:
                    speed = float((qs.get("speed") or ["1.15"])[0])
                except Exception:
                    speed = 1.15
                tts_mode = str((qs.get("tts_mode") or [""])[0]).strip() or None
                lang = str((qs.get("lang") or qs.get("language") or ["en"])[0]).strip() or "en"
                if not text:
                    self._send_json(400, {"ok": False, "error": "Missing text parameter"})
                    return
                self._handle_tts_stream(text=text, voice=voice, speed=speed, tts_mode=tts_mode, lang=lang)
                return

            if path == "/health":
                llm_h = llm.health() if hasattr(llm, "health") else {"ok": True}
                tts_h = tts.health() if hasattr(tts, "health") else {"ok": False}
                stt_h = stt.health() if hasattr(stt, "health") else {"ok": False}
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "llm": llm_h,
                        "tts": "woof_local",
                        "tts_mode": tts_h.get("tts_mode", "auto"),
                        "tts_provider": tts_h.get("provider", "woof_local"),
                        "active_tts_provider": tts_h.get("provider", "woof_local"),
                        "elevenlabs_configured": bool(tts_h.get("elevenlabs_configured", False)),
                        "tts_ok": bool(tts_h.get("ok")),
                        "tts_detail": tts_h.get("detail", ""),
                        "stt": stt_h,
                    },
                )
                return
            if path == "/mcp/poll":
                with mcp_lock:
                    task = mcp_queue.pop(0) if mcp_queue else None
                self._send_json(200, {"ok": True, "task": task})
                return
            if path == "/mcp/result":
                tid = (qs.get("task_id") or [""])[0]
                with mcp_lock:
                    res = mcp_results.get(tid)
                self._send_json(200, res or {"ok": True, "task_id": tid, "status": "pending"})
                return
            if path == "/mcp/latest_receipt":
                with mcp_lock:
                    info = dict(latest_receipt_info)
                self._send_json(200, info)
                return
            if path.startswith("/api/deep_research/status/"):
                from webx.deep_research import get_deep_research_job

                job_id = path[len("/api/deep_research/status/"):].strip("/")
                job = get_deep_research_job(job_id)
                if not job:
                    self._send_json(404, {"ok": False, "error": f"Unknown research job: {job_id}"})
                    return
                self._send_json(200, job)
                return

            if path.startswith("/pocket/") and path.endswith(".wav"):
                token = path[len("/pocket/"):-len(".wav")]
                found = pocket_store.get_bundle(token)
                if not found:
                    self._send_json(404, {"ok": False, "error": "Pocket bundle expired or not found"})
                    return
                fname, wav_bytes = found
                self.send_response(200)
                self._send_cors_headers()
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Disposition", f'attachment; filename="{fname}"')
                self.send_header("Content-Length", str(len(wav_bytes)))
                self.end_headers()
                self.wfile.write(wav_bytes)
                return
            self._send_json(404, {"ok": False, "error": f"Unknown GET route: {path}"})

        def do_POST(self) -> None:
            path = self.path.split("?", 1)[0]
            t0 = time.perf_counter()
            self._obs_status = 200
            self._obs_error = ""
            try:
                self._dispatch_POST()
            except Exception as exc:
                self._obs_status = 500
                self._obs_error = str(exc)
                try:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                except Exception:
                    pass
            finally:
                self._record_bridge_call("POST", path, t0)

        def _dispatch_POST(self) -> None:
            path = self.path.split("?", 1)[0]
            raw = self._read_body()

            if path == "/api/observability/event":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    self._send_json(400, {"ok": False, "error": "Invalid JSON body"})
                    return
                client_ip = self.client_address[0] if self.client_address else "127.0.0.1"
                hdr_cid, hdr_dev = extract_client_identity(self.headers, client_ip)
                cid = str(data.get("clientId") or hdr_cid).strip() or hdr_cid
                dev = str(data.get("deviceLabel") or hdr_dev).strip() or hdr_dev
                act = str(data.get("action") or data.get("route") or "extension/action").strip()
                rt = str(data.get("route") or act).strip()
                ok_val = data.get("ok")
                is_ok = True if ok_val is None else bool(ok_val)
                code = int(data.get("statusCode") or (200 if is_ok else 500))
                lat_ms = float(data.get("latencyMs") or 0.0)
                err = str(data.get("errorDetail") or "")
                entry = obs_collector.record_event(
                    source="extension",
                    method="ACTION",
                    route=rt,
                    action=act,
                    status_code=code,
                    ok=is_ok,
                    latency_ms=lat_ms,
                    client_id=cid,
                    device_label=dev,
                    error_detail=err,
                )
                self._send_json(200, {"ok": True, "id": entry["id"]})
                return

            if path == "/explain":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                page_url = str(data.get("pageUrl") or "")
                hostname = str(data.get("hostname") or "")
                if not page_url and hostname:
                    page_url = f"https://{hostname}/"
                t0 = time.perf_counter()
                explain_text = str(data.get("text") or "")
                explain_lang = str(data.get("lang") or "en")
                res = explain_engine.explain(
                    tag=str(data.get("tag") or "p"),
                    text=explain_text,
                    role=str(data.get("role") or ""),
                    href=str(data.get("href") or ""),
                    page_url=page_url,
                    form_context=str(data.get("context") or data.get("formContext") or ""),
                    title_attr=str(data.get("titleAttr") or ""),
                    input_type=str(data.get("inputType") or ""),
                )
                beats_res = generate_explain_beats(
                    text=explain_text or str(res.get("line1") or ""),
                    title=str(data.get("title") or ""),
                    url=page_url,
                    lang=explain_lang,
                )
                llm_ms = round((time.perf_counter() - t0) * 1000, 1)
                print(
                    f"[Webx Timing] /explain llm_ms={llm_ms} provider_used={res.get('provider', 'local')}",
                    flush=True,
                )
                summary_text = f"{res.get('line1', '')} {res.get('line2', '')}".strip()
                self._send_json(200, {
                    "ok": True,
                    "explanation": res,
                    "text": summary_text,
                    "summary": summary_text,
                    "lang": beats_res["lang"],
                    "beats": beats_res["beats"],
                })
                return

            if path == "/vision_explain":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                explain_kwargs: dict[str, Any] = {
                    "image_base64": str(data.get("image_base64") or ""),
                    "prompt": str(data.get("prompt") or ""),
                    "selected_text": str(data.get("selected_text") or ""),
                    "surrounding_context": str(data.get("surrounding_context") or ""),
                }
                try:
                    sig = inspect.signature(vision.explain)
                    has_kwargs = any(
                        p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
                    )
                    optional_fields = {
                        "lang": str(data.get("lang") or "en"),
                        "img_alt": str(data.get("img_alt") or ""),
                        "img_title": str(data.get("img_title") or ""),
                        "nearby_caption": str(data.get("nearby_caption") or ""),
                        "page_title": str(data.get("page_title") or ""),
                        "offline_only": bool(data.get("offline_only", False)),
                    }
                    for k, v in optional_fields.items():
                        if k in sig.parameters or has_kwargs:
                            explain_kwargs[k] = v
                except (TypeError, ValueError):
                    pass
                res = vision.explain(**explain_kwargs)
                if not res.get("ok"):
                    print(
                        f"[Webx :: Bridge] /vision_explain failed (model={res.get('model')}): {res.get('error') or res.get('summary')}",
                        flush=True,
                    )
                status = 200 if (res.get("ok") or res.get("empty_result")) else (502 if res.get("offline") else 400)
                self._send_json(status, res)
                return

            if path == "/tab_briefing":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                tabs = data.get("tabs") if isinstance(data.get("tabs"), list) else []
                eager_tts = bool(data.get("eager_tts", False))
                res = briefing.generate(tabs, eager_tts=eager_tts)
                self._send_json(200, res)
                return

            if path == "/compose_canvas":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                tabs = data.get("tabs") if isinstance(data.get("tabs"), list) else []
                goal = str(data.get("goal") or "")
                res = canvas.compose(goal=goal, tabs=tabs)
                self._send_json(200, res)
                return

            if path == "/visual_explain":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                topic = str(data.get("topic") or "").strip()
                context = str(data.get("context") or "")
                follow_up = str(data.get("follow_up") or "")
                nocache = bool(data.get("nocache"))
                eager_tts = bool(data.get("eager_tts", False))
                if not topic:
                    self._send_json(400, {"ok": False, "error": "Missing topic"})
                    return
                cache_key = (clean_topic_query(topic).lower(), follow_up.strip().lower())
                disk_file = visual_disk_dir / f"{_sha256_hex(f'{cache_key[0]}::{cache_key[1]}')}.json"
                if not nocache:
                    cached_res: dict[str, Any] | None = None
                    with visual_cache_lock:
                        hit = visual_cache.get(cache_key)
                        if hit is not None:
                            visual_cache.move_to_end(cache_key)
                            cached_res = hit
                    if cached_res is None and disk_file.is_file():
                        try:
                            disk_obj = json.loads(disk_file.read_text(encoding="utf-8"))
                            if isinstance(disk_obj, dict) and disk_obj.get("ok"):
                                cached_res = disk_obj
                                with visual_cache_lock:
                                    visual_cache[cache_key] = cached_res
                                    visual_cache.move_to_end(cache_key)
                                    while len(visual_cache) > VISUAL_CACHE_MAX:
                                        visual_cache.popitem(last=False)
                        except Exception:
                            cached_res = None
                    if cached_res is not None:
                        turns_list = cached_res.get("turns") or []
                        has_all_audio = bool(turns_list) and all(isinstance(t, dict) and t.get("audio_b64") for t in turns_list)
                        if (not eager_tts) or has_all_audio:
                            self._send_json(200, {**cached_res, "cached": True})
                            return
                res = visual.explain(topic=topic, context=context, follow_up=follow_up, eager_tts=eager_tts)
                if res.get("ok") and not nocache:
                    with visual_cache_lock:
                        visual_cache[cache_key] = res
                        visual_cache.move_to_end(cache_key)
                        while len(visual_cache) > VISUAL_CACHE_MAX:
                            visual_cache.popitem(last=False)
                    try:
                        visual_disk_dir.mkdir(parents=True, exist_ok=True)
                        disk_file.write_text(json.dumps(res), encoding="utf-8")
                    except Exception:
                        pass
                self._send_json(200, res)
                return

            if path == "/video_jump":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                query = str(data.get("query") or "").strip()
                video_url = str(data.get("video_url") or "")
                captions = data.get("captions") if isinstance(data.get("captions"), list) else []
                transcript_source = str(data.get("transcript_source") or "")
                if not query:
                    self._send_json(400, {"ok": False, "error": "Missing query"})
                    return
                res = video_tm.jump(
                    query=query,
                    video_url=video_url,
                    captions=captions,
                    transcript_source=transcript_source,
                )
                self._send_json(200, res)
                return

            if path == "/video_chapters":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                video_url = str(data.get("video_url") or "")
                captions = data.get("captions") if isinstance(data.get("captions"), list) else []
                transcript_source = str(data.get("transcript_source") or "")
                title = str(data.get("title") or "")
                duration = float(data.get("duration") or 0.0)
                max_chapters = int(data.get("max_chapters") or 8)
                res = video_tm.chapters(
                    video_url=video_url,
                    captions=captions,
                    transcript_source=transcript_source,
                    title=title,
                    duration=duration,
                    max_chapters=max_chapters,
                )
                self._send_json(200, res)
                return

            if path == "/link_peek":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                target_url = str(data.get("url") or "").strip()
                if not target_url.startswith(("http://", "https://")):
                    self._send_json(400, {"ok": False, "error": "Invalid HTTP(S) URL"})
                    return
                try:
                    r = httpx.get(
                        target_url,
                        headers={"User-Agent": "WebxLinkPeek/1.0"},
                        timeout=4.0,
                        follow_redirects=True,
                    )
                    html = r.text[:120000]
                    title_m = re.search(r"<title[^>]*>(.*?)</title>", html, re.I | re.S)
                    title = re.sub(r"\s+", " ", title_m.group(1)).strip()[:100] if title_m else target_url
                    cleaned = re.sub(r"<(?:script|style|noscript)[^>]*>[\s\S]*?</(?:script|style|noscript)>", " ", html, flags=re.I)
                    text = re.sub(r"<[^>]+>", " ", cleaned)
                    text = re.sub(r"\s+", " ", text).strip()
                    sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if len(s.strip()) > 20]
                    bullets = [s[:140] for s in sents[:3]] or [text[:140] or "Preview loaded."]
                    words = len(text.split())
                    read_min = max(1, round(words / 220))
                    from urllib.parse import urlparse
                    host = urlparse(str(r.url)).hostname or ""
                    self._send_json(200, {
                        "ok": True,
                        "url": str(r.url),
                        "title": title,
                        "bullets": bullets,
                        "read_time_min": read_min,
                        "hostname": host,
                        "safety": "HTTPS Verified" if str(r.url).startswith("https://") else "HTTP (Unencrypted)",
                    })
                except Exception as exc:
                    self._send_json(200, {
                        "ok": False,
                        "url": target_url,
                        "title": target_url,
                        "bullets": [f"Offline or unreachable ({str(exc)[:80]})."],
                        "read_time_min": 1,
                        "hostname": "",
                        "safety": "Unverified",
                    })
                return

            if path == "/mindmap":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                tabs = data.get("tabs") if isinstance(data.get("tabs"), list) else []
                goal = str(data.get("goal") or "")
                doc_title = str(data.get("doc_title") or "")
                doc_text = str(data.get("doc_text") or "")
                res = mindmap_gen.generate(goal=goal, tabs=tabs, doc_title=doc_title, doc_text=doc_text)
                self._send_json(200, res)
                return

            if path == "/ingest_file":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                filename = str(data.get("filename") or "upload.txt")
                content_b64 = str(data.get("content_b64") or "")
                mime_type = str(data.get("mime_type") or "")
                if not content_b64:
                    self._send_json(400, {"ok": False, "error": "Missing content_b64"})
                    return
                res = dropzone.ingest(filename=filename, content_b64=content_b64, mime_type=mime_type)
                self._send_json(200 if res.get("ok") else 400, res)
                return

            if path == "/memory/record":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = memory_store.record(
                    title=str(data.get("title") or ""),
                    url=str(data.get("url") or ""),
                    domain=str(data.get("domain") or ""),
                    kind=str(data.get("kind") or "page_brief"),
                    summary=str(data.get("summary") or ""),
                    prices=data.get("prices") if isinstance(data.get("prices"), list) else [],
                    shared_fields=data.get("shared_fields") if isinstance(data.get("shared_fields"), list) else [],
                )
                self._send_json(200, res)
                return

            if path == "/memory/search":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                q = str(data.get("query") or "")
                items = memory_store.search(q, limit=int(data.get("limit") or 12))
                self._send_json(200, {"ok": True, "items": items})
                return

            if path == "/memory/clear":
                res = memory_store.clear()
                self._send_json(200, res)
                return

            if path == "/pocket/bundle":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                topic = str(data.get("topic") or "briefing")
                turns = data.get("turns") if isinstance(data.get("turns"), list) else []
                try:
                    base = f"http://{server.server_address[0]}:{server.server_address[1]}"
                    fallback_local = raw_tts.local_woof if hasattr(raw_tts, "local_woof") else raw_tts
                    res = pocket_store.create_bundle(topic=topic, turns=turns, base_url=base, fallback_tts=fallback_local)
                    self._send_json(200, res)
                except Exception as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            if path == "/community/validate":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                    res = validate_community_trap_list(data)
                    self._send_json(200, res)
                except Exception as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            if path == "/mcp/dispatch":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                action = str(data.get("action") or "").strip()
                if action not in ("organize_tabs", "scan_traps", "run_skill", "page_brief"):
                    self._send_json(400, {"ok": False, "error": f"Unsupported MCP action: {action}"})
                    return
                tid = str(uuid.uuid4())
                task = {"task_id": tid, "action": action, "params": data.get("params") or {}}
                with mcp_lock:
                    mcp_queue.append(task)
                    mcp_results[tid] = {"ok": True, "task_id": tid, "status": "pending"}
                self._send_json(200, {"ok": True, "task_id": tid, "status": "queued"})
                return

            if path == "/mcp/result":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                tid = str(data.get("task_id") or "").strip()
                if not tid:
                    self._send_json(400, {"ok": False, "error": "Missing task_id"})
                    return
                rec = {
                    "ok": bool(data.get("ok", True)),
                    "task_id": tid,
                    "status": "done",
                    "action": data.get("action"),
                    "receipt_hash": data.get("receipt_hash"),
                    "signature": data.get("signature"),
                    "local_only": bool(data.get("local_only", True)),
                    "result": data.get("result") or {},
                    "error": data.get("error"),
                }
                with mcp_lock:
                    mcp_results[tid] = rec
                    if data.get("receipt_hash"):
                        latest_receipt_info.update({
                            "ok": True,
                            "final_hash": data.get("receipt_hash"),
                            "signature": data.get("signature"),
                            "local_only": bool(data.get("local_only", True)),
                            "events_count": int(data.get("events_count") or 0),
                        })
                self._send_json(200, {"ok": True, "task_id": tid})
                return

            if path == "/skills/sign":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                    pack = sign_skill_pack(data)
                    self._send_json(200, {"ok": True, "pack": pack})
                except ValueError as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            if path == "/skills/verify":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                    res = verify_skill_pack(data)
                    self._send_json(200, res)
                except Exception as exc:
                    self._send_json(400, {"ok": False, "valid_signature": False, "pii_clean": False, "errors": [str(exc)]})
                return

            if path == "/tts/stream":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                text = strip_think_blocks(str(data.get("text") or ""))
                if not text:
                    self._send_json(400, {"ok": False, "error": "Missing text field"})
                    return
                voice = str(data.get("voice") or "Juno")
                try:
                    speed = float(data.get("speed") or 1.08)
                except Exception:
                    speed = 1.08
                tts_mode = str(data.get("tts_mode") or "").strip() or None
                lang = str(data.get("lang") or data.get("language") or "en").strip() or "en"
                self._handle_tts_stream(text=text, voice=voice, speed=speed, tts_mode=tts_mode, lang=lang)
                return

            if path == "/tts":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                text = format_for_speech(str(data.get("text") or ""))
                voice = str(data.get("voice") or "Juno")
                tts_mode = data.get("tts_mode")
                language = str(data.get("lang") or data.get("language") or "en")
                if not text:
                    text = "Done."
                try:
                    t0 = time.perf_counter()
                    meta = tts.synthesize_with_meta(text, voice=voice, tts_mode=tts_mode, language=language)
                    tts_first_byte_ms = round((time.perf_counter() - t0) * 1000, 1)
                    provider_used = str(meta.get("provider", "woof_local"))
                    print(
                        f"[Webx Timing] /tts tts_first_byte_ms={tts_first_byte_ms} provider_used={provider_used}",
                        flush=True,
                    )
                    audio_bytes = meta["audio_bytes"]
                    mime = meta.get("mime_type", "audio/wav")
                    self.send_response(200)
                    self._send_cors_headers()
                    self.send_header("Content-Type", mime)
                    self.send_header("X-Webx-TTS-Provider", provider_used)
                    self.send_header("X-Webx-TTS-Model", str(meta.get("model", "Underdog-Woof-Juno")))
                    self.send_header("X-Webx-TTS-Fallback", "true" if meta.get("fallback_used") else "false")
                    self.send_header("Content-Length", str(len(audio_bytes)))
                    self.end_headers()
                    self.wfile.write(audio_bytes)
                except Exception as exc:
                    self._send_json(503, {"ok": False, "error": str(exc)})
                return

            if path == "/tabs/compare":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = compare_tabs_with_reasoning(
                    items=data.get("items") if isinstance(data.get("items"), list) else [],
                    priority=str(data.get("priority") or "best_overall"),
                    custom_preference=str(data.get("custom_preference") or ""),
                    query=str(data.get("query") or ""),
                    price_weight=data.get("price_weight"),
                )
                self._send_json(200, res)
                return

            if path == "/xray/analyze":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = analyze_xray(
                    url=str(data.get("url") or ""),
                    title=str(data.get("title") or ""),
                    text=str(data.get("text") or ""),
                    dom_findings=data.get("dom_findings") if isinstance(data.get("dom_findings"), list) else [],
                    memory_store=memory_store,
                )
                self._send_json(200, res)
                return

            if path == "/stt":
                qs_stt = parse_qs(self.path.split("?", 1)[1]) if "?" in self.path else {}
                stt_lang = str((qs_stt.get("lang") or [self.headers.get("X-Webx-Lang") or "en"])[0]).strip().lower() or "en"
                audio_bytes, suffix = _extract_audio_bytes(raw, self.headers.get("Content-Type") or "")
                if not audio_bytes:
                    self._send_json(400, {"ok": False, "error": "Empty audio payload"})
                    return
                tmp_path: Path | None = None
                try:
                    if stt_lang and stt_lang != "en":
                        indic_text = elevenlabs_transcribe_indic(audio_bytes, suffix=suffix, lang=stt_lang)
                        if indic_text:
                            self._send_json(200, {"ok": True, "text": indic_text, "provider": "elevenlabs/scribe_v3", "lang": stt_lang})
                            return
                    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tf:
                        tf.write(audio_bytes)
                        tmp_path = Path(tf.name)
                    try:
                        text = stt.transcribe(str(tmp_path), lang=stt_lang)
                    except TypeError:
                        text = stt.transcribe(str(tmp_path))
                    self._send_json(200, {"ok": True, "text": text, "lang": stt_lang})
                except Exception as exc:
                    self._send_json(503, {"ok": False, "error": str(exc)})
                finally:
                    if tmp_path and tmp_path.exists():
                        tmp_path.unlink(missing_ok=True)
                return

            if path == "/voice_route":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                utterance = str(data.get("utterance") or "").strip()
                active_url = str(data.get("active_url") or "")
                active_title = str(data.get("active_title") or "")
                open_tab_count = int(data.get("open_tab_count") or 1)
                history = data.get("history") if isinstance(data.get("history"), list) else []
                lang = str(data.get("lang") or "en")
                res = route_voice_utterance(
                    utterance=utterance,
                    active_url=active_url,
                    active_title=active_title,
                    open_tab_count=open_tab_count,
                    history=history,
                    lang=lang,
                )
                self._send_json(200, res)
                return

            if path == "/voice/resolve-target":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = resolve_voice_target(
                    command=str(data.get("command") or ""),
                    elements=data.get("elements") if isinstance(data.get("elements"), list) else [],
                )
                self._send_json(200, res)
                return

            if path == "/voice/act-on-screen":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = act_on_screen(
                    utterance=str(data.get("utterance") or ""),
                    elements=data.get("elements") if isinstance(data.get("elements"), list) else [],
                    active_url=str(data.get("active_url") or ""),
                    active_title=str(data.get("active_title") or ""),
                    lang=str(data.get("lang") or "en"),
                )
                self._send_json(200, res)
                return

            if path == "/jarvis_briefing":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = generate_jarvis_briefing(data, memory_store=memory_store)
                self._send_json(200, res)
                return

            if path == "/voice_explain_page":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                lang = str(data.get("lang") or "en")
                res = generate_spoken_page_brief(
                    page_text=str(data.get("page_text") or ""),
                    title=str(data.get("title") or ""),
                    url=str(data.get("url") or ""),
                    duration_mins=data.get("duration_mins"),
                    lang=lang,
                )
                if not data.get("skip_beats"):
                    beats_res = generate_explain_beats(
                        text=str(data.get("page_text") or res.get("spoken_text") or ""),
                        title=str(data.get("title") or ""),
                        url=str(data.get("url") or ""),
                        lang=lang,
                    )
                    res["beats"] = beats_res["beats"]
                    res["lang"] = beats_res["lang"]
                self._send_json(200, res)
                return

            if path == "/prereq/extract":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = extract_prerequisites(
                    title=str(data.get("title") or ""),
                    text=str(data.get("text") or ""),
                )
                self._send_json(200, res)
                return

            if path == "/prereq/explain":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = explain_prerequisite(
                    term=str(data.get("term") or ""),
                    parent_topic=str(data.get("parent_topic") or ""),
                    context_snippet=str(data.get("context_snippet") or ""),
                    lang=str(data.get("lang") or "en"),
                )
                self._send_json(200 if res.get("ok") else 400, res)
                return

            if path == "/prereq/graph":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = extract_prereq_graph(
                    title=str(data.get("title") or ""),
                    url=str(data.get("url") or ""),
                    text=str(data.get("text") or ""),
                    memory_store=memory_store,
                )
                self._send_json(200, res)
                return

            if path == "/prereq/mark_known":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = memory_store.mark_concept_known(
                    term=str(data.get("term") or ""),
                    source_url=str(data.get("url") or data.get("source_url") or ""),
                )
                self._send_json(200 if res.get("ok") else 400, res)
                return

            if path == "/dryrun/audit":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = audit_dryrun_plan(data)
                self._send_json(200, res)
                return

            if path == "/dryrun/receipt/mint":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                try:
                    res = mint_dryrun_receipt(data)
                    latest_receipt_info.update({
                        "ok": True,
                        "final_hash": res["receipt"].get("final_hash"),
                        "signature": res["receipt"].get("signature"),
                        "local_only": True,
                        "events_count": len(res["receipt"].get("events") or []),
                    })
                    self._send_json(200, res)
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            if path == "/dryrun/receipt/verify":
                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = verify_dryrun_receipt_payload(data)
                self._send_json(200 if res.get("ok") else 400, res)
                return

            if path == "/whackiest/classify":
                from whackiest.commit_classifier import classify_diff, get_staged_diff

                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                repo_dir = str(data.get("repo_dir") or ".")
                diff_text = data.get("diff")
                stat_text = str(data.get("stat") or "")
                files = data.get("files") if isinstance(data.get("files"), list) else None
                added_files = None
                if not diff_text:
                    staged = get_staged_diff(repo_dir=repo_dir)
                    diff_text = staged["diff"]
                    stat_text = stat_text or staged["stat"]
                    files = files if files is not None else staged["files"]
                    added_files = staged["added_files"]
                res = classify_diff(
                    diff_text=str(diff_text or ""),
                    stat_text=stat_text,
                    files=files,
                    added_files=added_files,
                    use_bridge=False,
                    use_ollama=True,
                )
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "primary": res["primary"],
                        "alternatives": res.get("alternatives", []),
                        "is_ambiguous": bool(res.get("is_ambiguous", False)),
                        "engine": res.get("engine", "heuristic"),
                    },
                )
                return

            if path == "/whackiest/readme-preview":
                import re as _re
                from whackiest.readme_generator import generate_readme, inspect_repository

                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                repo_dir = Path(str(data.get("repo_dir") or ".")).resolve()
                problem_file = data.get("problem_file")
                offline = bool(data.get("offline", True))
                meta = inspect_repository(
                    repo_dir,
                    problem_file=Path(problem_file).resolve() if problem_file else None,
                )
                markdown = generate_readme(
                    repo_dir=repo_dir,
                    problem_file=problem_file,
                    use_llm=not offline,
                )
                sections = _re.findall(r"^##\s+(.+)$", markdown, _re.MULTILINE)
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "project_name": meta["project_name"],
                        "category": meta["category"],
                        "active_categories": meta["active_categories"],
                        "tech_stack": meta["tech_stack"],
                        "sections": sections,
                        "markdown": markdown,
                    },
                )
                return

            if path == "/scamshield/analyze":
                from webx.scamshield import score_page

                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = score_page(
                    url=str(data.get("url") or ""),
                    text=str(data.get("text") or ""),
                    html=str(data.get("html") or ""),
                    inputs=data.get("inputs") if isinstance(data.get("inputs"), list) else None,
                    forms=data.get("forms") if isinstance(data.get("forms"), list) else None,
                    iframes=data.get("iframes") if isinstance(data.get("iframes"), list) else None,
                )
                self._send_json(200, {"ok": True, **res})
                return

            if path == "/scamshield/family_alert/test":
                from webx.family_alert import send_family_alert

                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = send_family_alert(
                    domain=str(data.get("domain") or "example-test.xyz"),
                    brand=str(data.get("brand") or "SBI"),
                    config=data.get("config") if isinstance(data.get("config"), dict) else None,
                    passphrase=str(data.get("passphrase") or ""),
                )
                self._send_json(200 if res.get("ok") else 400, res)
                return

            if path == "/diagram/generate":
                from webx.narrated_diagram import generate_diagram

                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = generate_diagram(
                    intent=str(data.get("intent") or "explain"),
                    page_context=data.get("page_context") if isinstance(data.get("page_context"), dict) else {},
                    lang=str(data.get("lang") or "en"),
                    cache_dir=resolved_cache_dir,
                    use_ollama=bool(data.get("use_ollama", True)),
                )
                self._send_json(200, res)
                return

            if path == "/api/deep_research/start":
                from webx.deep_research import start_deep_research_job

                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                q = str(data.get("query") or "").strip()
                pc = data.get("pageContext") if isinstance(data.get("pageContext"), dict) else None
                if not q and pc:
                    q = str(pc.get("title") or "").strip()
                if not q:
                    self._send_json(400, {"ok": False, "error": "empty_query"})
                    return
                job_id = start_deep_research_job(
                    query=q,
                    page_context=pc,
                    open_tabs_context=data.get("openTabsContext") if isinstance(data.get("openTabsContext"), list) else None,
                    mode=str(data.get("mode") or "hybrid"),
                    use_ollama=bool(data.get("use_ollama", True)),
                )
                self._send_json(200, {"ok": True, "jobId": job_id})
                return

            if path == "/api/deep_research":
                from webx.deep_research import run_deep_research

                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = run_deep_research(
                    query=str(data.get("query") or ""),
                    page_context=data.get("pageContext") if isinstance(data.get("pageContext"), dict) else None,
                    open_tabs_context=data.get("openTabsContext") if isinstance(data.get("openTabsContext"), list) else None,
                    mode=str(data.get("mode") or "hybrid"),
                    use_ollama=bool(data.get("use_ollama", True)),
                )
                self._send_json(200 if res.get("ok") else 400, res)
                return

            if path == "/api/review_comments":
                from webx.deep_research import review_comments

                try:
                    data = json.loads(raw.decode("utf-8") or "{}")
                except Exception:
                    data = {}
                res = review_comments(
                    url=str(data.get("url") or ""),
                    page_title=str(data.get("pageTitle") or ""),
                    comments=data.get("comments") if isinstance(data.get("comments"), list) else [],
                )
                self._send_json(200 if res.get("ok") else 400, res)
                return

            self._send_json(404, {"ok": False, "error": f"Unknown POST route: {path}"})

        def log_message(self, format: str, *args: Any) -> None:
            return

    server = ThreadingHTTPServer((host, port), BridgeHandler)
    server.bridge_services = {  # type: ignore[attr-defined]
        "llm": llm,
        "tts": tts,
        "stt": stt,
    }
    return server
