"""Thread-safe real-time observability collector, SSE broadcaster, and Prometheus exporter."""

from __future__ import annotations

import hashlib
import math
import queue
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any


IGNORED_PREFIXES = ("/observability", "/api/observability")
IGNORED_EXACT = {"/metrics", "/favicon.ico"}

SUBSYSTEM_KEYS = (
    "bridge",
    "polyskill",
    "deep_research",
    "comments",
    "policygate",
    "lenses",
    "ollama",
)

LATENCY_BUCKET_LABELS = ("<50ms", "50-250ms", "250ms-1s", "1s-5s", ">5s")


def is_ignored_path(path: str) -> bool:
    clean = (path or "").split("?", 1)[0].strip()
    if clean in IGNORED_EXACT:
        return True
    return any(clean == p or clean.startswith(p + "/") for p in IGNORED_PREFIXES)


def classify_subsystem(
    route: str = "",
    action: str = "",
    source: str = "bridge",
    error_detail: str = "",
    status_code: int = 200,
) -> str:
    blob = f"{route} {action} {error_detail}".lower()
    if "policygate" in blob or "guardian" in blob or int(status_code or 200) == 403:
        return "policygate"
    if "polyskill" in blob or "/skills/" in blob:
        return "polyskill"
    if "deep_research" in blob or "research" in blob:
        return "deep_research"
    if "comment" in blob or "review_comments" in blob:
        return "comments"
    if "xray" in blob or "comfort" in blob or "explain" in blob or "lens/" in blob or "vault/" in blob:
        return "lenses"
    if "ollama" in blob or "llm" in blob:
        return "ollama"
    return "bridge"


def latency_bucket_for(ms: float) -> str:
    if ms < 50.0:
        return "<50ms"
    if ms < 250.0:
        return "50-250ms"
    if ms < 1000.0:
        return "250ms-1s"
    if ms < 5000.0:
        return "1s-5s"
    return ">5s"


def parse_device_label(user_agent: str, explicit_device: str = "") -> str:
    if explicit_device and explicit_device.strip():
        return explicit_device.strip()[:48]
    ua = (user_agent or "").strip()
    low = ua.lower()
    if not low:
        return "Local Client"
    if "curl" in low:
        return "curl / CLI"
    if "python" in low or "urllib" in low or "httpx" in low or "requests" in low:
        return "Python / API"
    browser = "Browser"
    if "brave" in low:
        browser = "Brave"
    elif "edg/" in low:
        browser = "Edge"
    elif "firefox" in low:
        browser = "Firefox"
    elif "chrome" in low or "chromium" in low:
        browser = "Chrome"
    elif "safari" in low:
        browser = "Safari"
    os_name = ""
    if "linux" in low:
        os_name = "Linux"
    elif "mac os" in low or "macintosh" in low:
        os_name = "macOS"
    elif "windows" in low:
        os_name = "Windows"
    elif "android" in low:
        os_name = "Android"
    return f"{browser} · {os_name}" if os_name else browser


def extract_client_identity(headers: Any, client_ip: str = "127.0.0.1") -> tuple[str, str]:
    get_h = headers.get if hasattr(headers, "get") else (lambda _k, d="": d)
    explicit_id = str(get_h("X-Webx-Client-Id", "") or "").strip()
    explicit_dev = str(get_h("X-Webx-Device", "") or "").strip()
    ua = str(get_h("User-Agent", "") or "").strip()
    if explicit_id:
        return explicit_id[:64], parse_device_label(ua, explicit_dev)
    digest = hashlib.sha256(f"{client_ip}|{ua}".encode("utf-8")).hexdigest()[:10]
    return f"client_{digest}", parse_device_label(ua, explicit_dev)


def _percentile(sorted_vals: list[float], pct: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = max(0, min(len(sorted_vals) - 1, math.ceil((pct / 100.0) * len(sorted_vals)) - 1))
    return round(float(sorted_vals[idx]), 2)


class ObservabilityCollector:
    """Thread-safe rolling telemetry collector with 60s/5m windows and SSE pub/sub."""

    def __init__(self, maxlen: int = 2000) -> None:
        self._lock = threading.Lock()
        self._start_ts = time.time()
        self._events: deque[dict[str, Any]] = deque(maxlen=maxlen)
        self._total_requests = 0
        self._failed_requests = 0
        self._clients: dict[str, dict[str, Any]] = {}
        self._route_stats: dict[tuple[str, str], dict[str, Any]] = {}
        self._subscribers: set[queue.Queue[dict[str, Any]]] = set()

    def reset(self) -> None:
        with self._lock:
            self._start_ts = time.time()
            self._events.clear()
            self._total_requests = 0
            self._failed_requests = 0
            self._clients.clear()
            self._route_stats.clear()

    def subscribe(self) -> queue.Queue[dict[str, Any]]:
        q: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=128)
        with self._lock:
            self._subscribers.add(q)
        return q

    def unsubscribe(self, q: queue.Queue[dict[str, Any]]) -> None:
        with self._lock:
            self._subscribers.discard(q)

    def record_event(
        self,
        *,
        source: str = "bridge",
        method: str = "GET",
        route: str = "/",
        action: str = "",
        status_code: int = 200,
        ok: bool | None = None,
        latency_ms: float = 0.0,
        client_id: str = "local",
        device_label: str = "Local Client",
        error_detail: str = "",
        ts: float | None = None,
    ) -> dict[str, Any]:
        now = float(ts if ts is not None else time.time())
        iso_time = datetime.fromtimestamp(now, tz=timezone.utc).strftime("%H:%M:%S")
        src = "extension" if source == "extension" else "bridge"
        code = int(status_code or (200 if ok is not False else 500))
        is_ok = bool(ok) if ok is not None else (code < 400)
        if code >= 400:
            is_ok = False
        lat = max(0.0, round(float(latency_ms or 0.0), 2))
        clean_route = str(route or action or "/").split("?", 1)[0][:120]
        clean_action = str(action or clean_route)[:120]
        cid = str(client_id or "local")[:64]
        dlabel = str(device_label or "Local Client")[:48]
        err = str(error_detail or "")[:240]
        subsystem = classify_subsystem(clean_route, clean_action, src, err, code)

        entry = {
            "id": uuid.uuid4().hex[:12],
            "ts": now,
            "isoTime": iso_time,
            "source": src,
            "subsystem": subsystem,
            "method": str(method or ("ACTION" if src == "extension" else "GET")).upper(),
            "route": clean_route,
            "action": clean_action,
            "statusCode": code,
            "ok": is_ok,
            "latencyMs": lat,
            "clientId": cid,
            "deviceLabel": dlabel,
            "errorDetail": err,
        }

        subs: list[queue.Queue[dict[str, Any]]] = []
        with self._lock:
            self._events.append(entry)
            self._total_requests += 1
            if not is_ok:
                self._failed_requests += 1

            cinfo = self._clients.get(cid)
            if cinfo is None:
                self._clients[cid] = {
                    "clientId": cid,
                    "deviceLabel": dlabel,
                    "firstSeen": now,
                    "lastSeen": now,
                    "requestCount": 1,
                    "lastAction": clean_action,
                }
            else:
                cinfo["lastSeen"] = max(cinfo["lastSeen"], now)
                if dlabel and dlabel != "Local Client":
                    cinfo["deviceLabel"] = dlabel
                cinfo["requestCount"] += 1
                cinfo["lastAction"] = clean_action

            rkey = (src, clean_action if src == "extension" else clean_route)
            rstat = self._route_stats.get(rkey)
            if rstat is None:
                rstat = {
                    "key": rkey[1],
                    "route": rkey[1],
                    "source": src,
                    "subsystem": subsystem,
                    "count": 0,
                    "errors": 0,
                    "latencies": deque(maxlen=500),
                    "lastStatus": code,
                    "lastOk": is_ok,
                    "lastSeen": now,
                }
                self._route_stats[rkey] = rstat
            rstat["count"] += 1
            if not is_ok:
                rstat["errors"] += 1
            rstat["latencies"].append(lat)
            rstat["lastStatus"] = code
            rstat["lastOk"] = is_ok
            rstat["lastSeen"] = now

            snap = self._build_snapshot_locked(now)
            subs = list(self._subscribers)

        msg = {"type": "event", "event": entry, "snapshot": snap}
        for q in subs:
            try:
                q.put_nowait(msg)
            except queue.Full:
                try:
                    q.get_nowait()
                    q.put_nowait(msg)
                except Exception:
                    pass
        return entry

    def _build_snapshot_locked(self, now: float) -> dict[str, Any]:
        events_list = list(self._events)
        rpm_cutoff = now - 60.0
        active_cutoff = now - 300.0

        rpm = sum(1 for e in events_list if e["ts"] >= rpm_cutoff)
        latencies = sorted(e["latencyMs"] for e in events_list)
        total = self._total_requests
        failed = self._failed_requests
        err_pct = round((failed / total) * 100.0, 2) if total > 0 else 0.0
        avg_ms = round(sum(latencies) / len(latencies), 2) if latencies else 0.0
        p50_ms = _percentile(latencies, 50.0)
        p95_ms = _percentile(latencies, 95.0)
        max_ms = round(max(latencies), 2) if latencies else 0.0

        active_devices = [
            dict(c) for c in self._clients.values() if c["lastSeen"] >= active_cutoff
        ]
        active_devices.sort(key=lambda c: c["lastSeen"], reverse=True)

        # 24 rolling 15s buckets (trailing 6 minutes)
        bucket_sec = 15.0
        num_buckets = 24
        end_bucket = math.floor(now / bucket_sec) * bucket_sec
        start_bucket = end_bucket - (num_buckets - 1) * bucket_sec
        buckets = []
        for i in range(num_buckets):
            b_start = start_bucket + i * bucket_sec
            b_end = b_start + bucket_sec
            in_b = [e for e in events_list if b_start <= e["ts"] < b_end]
            cnt = len(in_b)
            errs = sum(1 for e in in_b if not e["ok"])
            buckets.append({
                "ts": b_start,
                "label": datetime.fromtimestamp(b_start, tz=timezone.utc).strftime("%H:%M:%S"),
                "total": cnt,
                "count": cnt,
                "errors": errs,
            })

        # Last 40 individual requests with rolling avg & p95
        tail_40 = events_list[-40:]
        lat_series = []
        running_lats: list[float] = []
        for e in tail_40:
            running_lats.append(e["latencyMs"])
            sorted_run = sorted(running_lats)
            lat_series.append({
                "ts": e["ts"],
                "label": e["isoTime"],
                "latencyMs": e["latencyMs"],
                "ok": e["ok"],
                "action": e["action"],
                "subsystem": e["subsystem"],
                "avgMs": round(sum(sorted_run) / len(sorted_run), 2),
                "p95Ms": _percentile(sorted_run, 95.0),
            })

        # 5 latency histogram buckets
        latency_buckets = {k: 0 for k in LATENCY_BUCKET_LABELS}
        for e in events_list:
            latency_buckets[latency_bucket_for(e["latencyMs"])] += 1

        # Subsystem counts
        subsystem_counts = {k: {"count": 0, "errors": 0, "avgMs": 0.0, "_sum": 0.0} for k in SUBSYSTEM_KEYS}
        for e in events_list:
            sk = e.get("subsystem") or "bridge"
            if sk not in subsystem_counts:
                subsystem_counts[sk] = {"count": 0, "errors": 0, "avgMs": 0.0, "_sum": 0.0}
            subsystem_counts[sk]["count"] += 1
            subsystem_counts[sk]["_sum"] += e["latencyMs"]
            if not e["ok"]:
                subsystem_counts[sk]["errors"] += 1
        for sk, sv in subsystem_counts.items():
            cnt = sv["count"]
            sv["avgMs"] = round(sv["_sum"] / cnt, 2) if cnt > 0 else 0.0
            del sv["_sum"]

        route_rows = []
        for r in self._route_stats.values():
            rlats = sorted(r["latencies"])
            route_rows.append({
                "key": r["key"],
                "route": r["route"],
                "source": r["source"],
                "subsystem": r["subsystem"],
                "count": r["count"],
                "errors": r["errors"],
                "avgMs": round(sum(rlats) / len(rlats), 2) if rlats else 0.0,
                "p95Ms": _percentile(rlats, 95.0),
                "lastStatus": r["lastStatus"],
                "lastOk": r["lastOk"],
                "lastSeen": r["lastSeen"],
            })
        route_rows.sort(key=lambda r: (r["lastSeen"], r["count"]), reverse=True)

        recent = list(reversed(events_list[-100:]))
        recent_errors = [e for e in recent if not e["ok"]][:25]

        return {
            "uptimeSec": round(max(0.0, now - self._start_ts), 1),
            "totalRequests": total,
            "requestsPerMin": rpm,
            "failedRequests": failed,
            "errorRatePct": err_pct,
            "avgLatencyMs": avg_ms,
            "p50LatencyMs": p50_ms,
            "p95LatencyMs": p95_ms,
            "maxLatencyMs": max_ms,
            "activeDevicesCount": len(active_devices),
            "activeDevices": active_devices,
            "subsystemCounts": subsystem_counts,
            "latencyBuckets": latency_buckets,
            "routeStats": route_rows[:40],
            "trafficSeries": buckets,
            "latencySeries": lat_series,
            "recentEvents": recent,
            "recentErrors": recent_errors,
            "generatedAt": now,
        }

    def snapshot(self, now: float | None = None) -> dict[str, Any]:
        ts = float(now if now is not None else time.time())
        with self._lock:
            return self._build_snapshot_locked(ts)

    def render_prometheus(self) -> str:
        s = self.snapshot()
        lines = [
            "# HELP webx_requests_total Total real bridge and extension requests recorded",
            "# TYPE webx_requests_total counter",
            f"webx_requests_total {s['totalRequests']}",
            "# HELP webx_requests_per_minute Requests in trailing 60-second window",
            "# TYPE webx_requests_per_minute gauge",
            f"webx_requests_per_minute {s['requestsPerMin']}",
            "# HELP webx_errors_total Total failed requests or errors",
            "# TYPE webx_errors_total counter",
            f"webx_errors_total {s['failedRequests']}",
            "# HELP webx_error_rate_percent Percentage of failed requests",
            "# TYPE webx_error_rate_percent gauge",
            f"webx_error_rate_percent {s['errorRatePct']}",
            "# HELP webx_latency_avg_ms Average request latency in milliseconds",
            "# TYPE webx_latency_avg_ms gauge",
            f"webx_latency_avg_ms {s['avgLatencyMs']}",
            "# HELP webx_latency_p95_ms 95th percentile request latency in milliseconds",
            "# TYPE webx_latency_p95_ms gauge",
            f"webx_latency_p95_ms {s['p95LatencyMs']}",
            "# HELP webx_active_devices Distinct active client IDs in trailing 5-minute window",
            "# TYPE webx_active_devices gauge",
            f"webx_active_devices {s['activeDevicesCount']}",
        ]
        return "\n".join(lines) + "\n"


collector = ObservabilityCollector()
