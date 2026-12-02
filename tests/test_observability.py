"""Tests for real-time Webx Application Observability Dashboard & collector."""

from __future__ import annotations

import json
import math
import threading
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from webx.bridge_server import create_bridge_server
from webx.observability import collector as obs_collector


def _http_get(url: str, headers: dict[str, str] | None = None) -> tuple[int, str]:
    req = Request(url, headers=headers or {}, method="GET")
    try:
        with urlopen(req, timeout=5) as resp:
            return resp.status, resp.read().decode("utf-8")
    except HTTPError as err:
        return err.code, err.read().decode("utf-8")


def _http_post(url: str, payload: dict, headers: dict[str, str] | None = None) -> tuple[int, str]:
    hdrs = {"Content-Type": "application/json", **(headers or {})}
    req = Request(url, data=json.dumps(payload).encode("utf-8"), headers=hdrs, method="POST")
    try:
        with urlopen(req, timeout=5) as resp:
            return resp.status, resp.read().decode("utf-8")
    except HTTPError as err:
        return err.code, err.read().decode("utf-8")


def test_observability_zero_self_pollution_and_real_metrics() -> None:
    obs_collector.reset()
    srv = create_bridge_server(host="127.0.0.1", port=0)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    base = f"http://127.0.0.1:{port}"

    try:
        # 1. Viewing /observability, /observability/assets/*, /api/observability/metrics, /metrics must NOT inflate counters
        st_html, html = _http_get(f"{base}/observability")
        assert st_html == 200
        assert "Webx Observability Command Deck" in html
        assert "three@0.187.0" in html
        assert "/observability/assets/observability_3d.js" in html
        assert "/observability/assets/observability_charts.js" in html

        st_3d, js_3d = _http_get(f"{base}/observability/assets/observability_3d.js")
        assert st_3d == 200 and "createObservability3DStage" in js_3d
        st_ch, js_ch = _http_get(f"{base}/observability/assets/observability_charts.js")
        assert st_ch == 200 and "createChartsController" in js_ch

        st_prom, prom0 = _http_get(f"{base}/metrics")
        assert st_prom == 200
        assert "webx_requests_total 0" in prom0

        st_m, raw_m0 = _http_get(f"{base}/api/observability/metrics")
        assert st_m == 200
        m0 = json.loads(raw_m0)
        assert m0["totalRequests"] == 0
        assert m0["requestsPerMin"] == 0
        assert m0["failedRequests"] == 0
        assert m0["activeDevicesCount"] == 0
        assert m0["recentEvents"] == []

        # 2. Perform 5 distinct real actions across 2 devices (including 1 real 404 + 1 failed extension action)
        st1, _ = _http_get(f"{base}/health", {"X-Webx-Client-Id": "device_alpha", "X-Webx-Device": "Brave · Linux"})
        assert st1 == 200

        st2, _ = _http_post(
            f"{base}/explain",
            {"text": "Continue", "tag": "button", "hostname": "example.com"},
            {"X-Webx-Client-Id": "device_beta", "X-Webx-Device": "Chrome · macOS"},
        )
        assert st2 == 200

        st3, _ = _http_get(f"{base}/nonexistent-route-404", {"X-Webx-Client-Id": "device_alpha", "X-Webx-Device": "Brave · Linux"})
        assert st3 == 404

        st4, _ = _http_post(
            f"{base}/api/observability/event",
            {
                "action": "polyskill/shopping-cheapest-under",
                "route": "polyskill/shopping-cheapest-under",
                "ok": True,
                "latencyMs": 42.5,
                "clientId": "device_alpha",
                "deviceLabel": "Brave · Linux",
            },
        )
        assert st4 == 200

        st5, _ = _http_post(
            f"{base}/api/observability/event",
            {
                "action": "polyskill/safe-form-guard",
                "route": "polyskill/safe-form-guard",
                "ok": False,
                "statusCode": 403,
                "latencyMs": 120.0,
                "clientId": "device_beta",
                "deviceLabel": "Chrome · macOS",
                "errorDetail": "PolicyGate halted",
            },
        )
        assert st5 == 200

        # 3. Verify exact aggregated metrics
        _, raw_m1 = _http_get(f"{base}/api/observability/metrics")
        m1 = json.loads(raw_m1)
        assert m1["totalRequests"] == 5
        assert m1["requestsPerMin"] == 5
        assert m1["failedRequests"] == 2
        assert m1["errorRatePct"] == 40.0
        assert m1["activeDevicesCount"] == 2
        assert {d["clientId"] for d in m1["activeDevices"]} == {"device_alpha", "device_beta"}
        assert len(m1["recentEvents"]) == 5

        # Reverse chronological order
        assert m1["recentEvents"][0]["action"] == "polyskill/safe-form-guard"
        assert m1["recentEvents"][1]["action"] == "polyskill/shopping-cheapest-under"
        assert m1["recentEvents"][2]["route"] == "/nonexistent-route-404"

        # Exact P95 & Avg latency check
        lats = sorted(e["latencyMs"] for e in m1["recentEvents"])
        expected_avg = round(sum(lats) / len(lats), 2)
        expected_p95 = round(lats[math.ceil(0.95 * len(lats)) - 1], 2)
        assert m1["avgLatencyMs"] > 0
        assert m1["avgLatencyMs"] == expected_avg
        assert m1["p95LatencyMs"] == expected_p95
        assert sum(m1["latencyBuckets"].values()) == 5
        assert m1["subsystemCounts"]["polyskill"]["count"] >= 1
        assert m1["subsystemCounts"]["policygate"]["errors"] >= 1
        assert len(m1["trafficSeries"]) == 24

        # 4. Prometheus exposition matches
        _, prom1 = _http_get(f"{base}/metrics")
        assert "webx_requests_total 5" in prom1
        assert "webx_requests_per_minute 5" in prom1
        assert "webx_errors_total 2" in prom1
        assert "webx_active_devices 2" in prom1
        assert f"webx_latency_p95_ms {expected_p95}" in prom1

        # 5. SSE stream emits initial live JSON snapshot
        req_sse = Request(f"{base}/api/observability/stream", method="GET")
        with urlopen(req_sse, timeout=5) as resp_sse:
            assert resp_sse.status == 200
            assert "text/event-stream" in resp_sse.headers.get("Content-Type", "")
            first_line = resp_sse.readline().decode("utf-8").strip()
            assert first_line.startswith("data: ")
            sse_msg = json.loads(first_line[len("data: "):])
            assert sse_msg["type"] == "snapshot"
            assert sse_msg["data"]["totalRequests"] == 5
    finally:
        srv.shutdown()
        srv.server_close()
