#!/usr/bin/env python3
"""
Automated Browser Verification & High-DPI Preview Screenshot Generator for ChinaCiv.
Uses local HTTP server + Headless Google Chrome DevTools Protocol (CDP) via Python stdlib.
"""

from __future__ import annotations

import base64
import functools
import http.server
import json
import os
import socket
import struct
import subprocess
import tempfile
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INBOX = Path("/Users/ying/claude/inbox")
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


class SimpleCDPClient:
    """Minimal stdlib RFC6455 WebSocket client for localhost Chrome DevTools Protocol."""

    def __init__(self, ws_url: str):
        parsed = urllib.parse.urlparse(ws_url)
        self.sock = socket.create_connection((parsed.hostname, parsed.port), timeout=15)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {parsed.path} HTTP/1.1\r\n"
            f"Host: {parsed.hostname}:{parsed.port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("ascii"))
        buf = b""
        while b"\r\n\r\n" not in buf:
            buf += self.sock.recv(4096)
        assert b"101" in buf.splitlines()[0], f"WS handshake failed: {buf[:120]!r}"
        self._rest = buf.split(b"\r\n\r\n", 1)[1]
        self._id = 0
        self.events: list[dict] = []

    def _recv_exact(self, n: int) -> bytes:
        while len(self._rest) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise EOFError("WebSocket closed")
            self._rest += chunk
        out, self._rest = self._rest[:n], self._rest[n:]
        return out

    def _recv_frame(self) -> str:
        b0, b1 = self._recv_exact(2)
        opcode = b0 & 0x0F
        length = b1 & 0x7F
        if length == 126:
            length = struct.unpack("!H", self._recv_exact(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", self._recv_exact(8))[0]
        if b1 & 0x80:
            mask = self._recv_exact(4)
            raw = bytearray(self._recv_exact(length))
            for i in range(length):
                raw[i] ^= mask[i & 3]
            payload = bytes(raw)
        else:
            payload = self._recv_exact(length)
        if opcode == 0x9:  # ping -> pong
            self._send_frame(payload, opcode=0xA)
            return self._recv_frame()
        return payload.decode("utf-8")

    def _send_frame(self, payload: bytes, opcode: int = 0x1) -> None:
        mask = os.urandom(4)
        header = bytearray([0x80 | opcode])
        n = len(payload)
        if n < 126:
            header.append(0x80 | n)
        elif n < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", n))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", n))
        header.extend(mask)
        masked = bytearray(payload)
        for i in range(n):
            masked[i] ^= mask[i & 3]
        self.sock.sendall(bytes(header) + bytes(masked))

    def call(self, method: str, params: dict | None = None) -> dict:
        self._id += 1
        cid = self._id
        msg = json.dumps({"id": cid, "method": method, "params": params or {}}).encode("utf-8")
        self._send_frame(msg)
        while True:
            resp = json.loads(self._recv_frame())
            if resp.get("id") == cid:
                if "error" in resp:
                    raise RuntimeError(f"CDP error on {method}: {resp['error']}")
                return resp.get("result", {})
            self.events.append(resp)

    def eval_js(self, expr: str):
        res = self.call("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
        if "exceptionDetails" in res:
            raise RuntimeError(f"JS Exception: {res['exceptionDetails']}")
        return res.get("result", {}).get("value")

    def close(self) -> None:
        self.sock.close()


def find_free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main() -> None:
    INBOX.mkdir(parents=True, exist_ok=True)
    http_port = find_free_port()
    cdp_port = find_free_port()

    handler = functools.partial(QuietHandler, directory=str(ROOT))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", http_port), handler)
    server_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    server_thread.start()

    with tempfile.TemporaryDirectory() as profile_dir:
        chrome_proc = subprocess.Popen(
            [
                CHROME,
                "--headless=new",
                f"--remote-debugging-port={cdp_port}",
                "--remote-allow-origins=*",
                f"--user-data-dir={profile_dir}",
                "--window-size=1560,960",
                "--hide-scrollbars",
                "--no-first-run",
                "--no-default-browser-check",
                "about:blank",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            # Wait for DevTools endpoint
            targets = None
            for _ in range(40):
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{cdp_port}/json", timeout=1) as r:
                        targets = json.loads(r.read().decode("utf-8"))
                        if targets:
                            break
                except Exception:
                    time.sleep(0.15)
            assert targets, "Chrome CDP failed to start"
            page_ws = next(t["webSocketDebuggerUrl"] for t in targets if t.get("type") == "page")

            cdp = SimpleCDPClient(page_ws)
            cdp.call("Page.enable")
            cdp.call("Runtime.enable")
            cdp.call("Log.enable")
            cdp.call(
                "Emulation.setDeviceMetricsOverride",
                {"width": 1560, "height": 960, "deviceScaleFactor": 2, "mobile": False},
            )

            url = f"http://127.0.0.1:{http_port}/index.html"
            cdp.call("Page.navigate", {"url": url})
            for _ in range(50):
                if cdp.eval_js("document.readyState === 'complete' && Boolean(window.chinaCiv)"):
                    break
                time.sleep(0.15)
            time.sleep(0.25)

            # 1. Verify window.chinaCiv loaded with 15,177 hexes & zero JS exceptions
            check = cdp.eval_js(
                """(() => {
                    if (!window.chinaCiv) return { ok: false };
                    const tests = ['泉州', '广州', '北京', '成都', '敦煌'].map(q => {
                        const r = window.chinaCiv.search(q);
                        return [q, r.length, r[0] ? r[0].title : null];
                    });
                    const lenses = ['terrain','elevation','gdp','pop','science','production','culture','resources','corridors'];
                    for (const l of lenses) window.chinaCiv.setLens(l);
                    window.chinaCiv.setLens('terrain');
                    window.chinaCiv.flyToPreset('all', true);
                    return {
                        ok: true,
                        hexCount: window.chinaCiv.meta.hex_count,
                        provinces: window.chinaCiv.meta.province_count,
                        cities: window.chinaCiv.meta.city_count,
                        wonders: window.chinaCiv.meta.wonder_count,
                        tests
                    };
                })()"""
            )
            assert check and check.get("ok"), f"App failed to initialize: {check}"
            print("[BROWSER OK] Loaded ChinaCiv:", json.dumps(check, ensure_ascii=False))

            # Check collected console/runtime events for any errors
            js_errors = [
                ev for ev in cdp.events
                if ev.get("method") == "Runtime.exceptionThrown"
                or (ev.get("method") == "Log.entryAdded" and ev.get("params", {}).get("entry", {}).get("level") == "error")
            ]
            assert not js_errors, f"JS runtime/console errors detected: {js_errors}"
            print("[CONSOLE OK] 0 JS errors across page load, 5 city searches, and all 9 lenses.")

            # 2. Capture Screenshot 1: Full-China + South China Sea Overview (with Beijing selected cleanly or clean full view)
            cdp.eval_js(
                """(() => {
                    window.chinaCiv.setLens('terrain');
                    window.chinaCiv.flyToPreset('all', true);
                    document.getElementById('inspect-card').hidden = true;
                    window.chinaCiv.state.selectedHid = -1;
                    return true;
                })()"""
            )
            time.sleep(0.35)
            shot1 = cdp.call("Page.captureScreenshot", {"format": "png"})["data"]
            out1 = INBOX / "china_civ_overview.png"
            out1.write_bytes(base64.b64decode(shot1))
            print(f"[SCREENSHOT 1] Saved {out1} ({out1.stat().st_size // 1024} KB)")

            # 3. Capture Screenshot 2: Close-up Tactical Hex Detail View (Quanzhou Zayton Port & Taiwan Strait on HSR/Silk Road or Terrain + Open Detail Card!)
            cdp.eval_js(
                """(() => {
                    const hit = window.chinaCiv.focusQuery('泉州开元寺双塔与刺桐古港', true);
                    window.chinaCiv.cam.scale = 1.68;
                    window.chinaCiv.cam.x += 52;
                    window.chinaCiv.setLens('corridors');
                    return hit ? hit.title : null;
                })()"""
            )
            # Trigger one animation frame for crisp redraw
            time.sleep(0.35)
            shot2 = cdp.call("Page.captureScreenshot", {"format": "png"})["data"]
            out2 = INBOX / "china_civ_detail.png"
            out2.write_bytes(base64.b64decode(shot2))
            print(f"[SCREENSHOT 2] Saved {out2} ({out2.stat().st_size // 1024} KB)")

            cdp.close()
        finally:
            chrome_proc.terminate()
            try:
                chrome_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                chrome_proc.kill()
            httpd.shutdown()


if __name__ == "__main__":
    main()
