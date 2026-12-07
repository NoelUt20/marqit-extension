#!/usr/bin/env python3
"""marqit pen bridge: passes text from the pen (or any script) to the extension.

The extension's side panel asks this program for new text every 1.5 seconds
while "Listen for the pen" is on in its settings. Nothing leaves your computer:
it only listens on 127.0.0.1.

Run it:
    python3 marqit_bridge.py            # then type a line and press Enter to send it
    python3 marqit_bridge.py --quiet    # no typing, only HTTP

Send text from another program (for example the DIY prototype's OCR script):
    curl -X POST http://127.0.0.1:8765/capture \\
         -H 'Content-Type: application/json' \\
         -d '{"text": "It is emphatically the province and duty of the judicial department to say what the law is."}'

    # Python
    requests.post("http://127.0.0.1:8765/capture", json={"text": text, "battery": 80})

Optional fields in the JSON: "page", "source" (see README), "battery" (0-100, shown in the panel).

Only uses the Python standard library.
"""
import argparse
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

LOCK = threading.Lock()
CAPTURES = []          # [{id, text, at, page?, source?}]
PEN = {"connected": True, "battery": None}
MAX_KEEP = 500


def add_capture(text, source=None, page=None):
    text = " ".join(str(text).split())
    if not text:
        return None
    with LOCK:
        cid = (CAPTURES[-1]["id"] + 1) if CAPTURES else 1
        item = {"id": cid, "text": text, "at": int(time.time() * 1000)}
        if isinstance(source, dict):
            item["source"] = source
        if page not in (None, ""):
            item["page"] = str(page)
        CAPTURES.append(item)
        del CAPTURES[:-MAX_KEEP]
    return item


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self._send(204, {})

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/captures":
            try:
                after = int(parse_qs(url.query).get("after", ["0"])[0])
            except ValueError:
                after = 0
            with LOCK:
                items = [c for c in CAPTURES if c["id"] > after]
                latest = CAPTURES[-1]["id"] if CAPTURES else 0
            pen = {k: v for k, v in PEN.items() if v is not None}
            self._send(200, {"captures": items, "latest": latest, "pen": pen})
        elif url.path == "/status":
            self._send(200, {"ok": True, "pen": PEN})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if urlparse(self.path).path != "/capture":
            self._send(404, {"error": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            raw = self.rfile.read(length).decode("utf-8")
            if "json" in (self.headers.get("Content-Type") or ""):
                body = json.loads(raw or "{}")
            else:
                body = {"text": raw}
        except (ValueError, UnicodeDecodeError):
            self._send(400, {"error": "send JSON like {\"text\": \"...\"}"})
            return
        if "battery" in body:
            try:
                PEN["battery"] = max(0, min(100, float(body["battery"])))
            except (TypeError, ValueError):
                pass
        item = add_capture(body.get("text", ""), body.get("source"), body.get("page"))
        if not item:
            self._send(400, {"error": "text is empty"})
            return
        print(f"  -> sent #{item['id']}: {item['text'][:70]}")
        self._send(200, {"ok": True, "id": item["id"]})

    def log_message(self, *args):
        pass  # keep the terminal quiet


def main():
    ap = argparse.ArgumentParser(description="marqit pen bridge")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--quiet", action="store_true", help="don't read lines from the keyboard")
    args = ap.parse_args()

    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print(f"marqit bridge listening on http://127.0.0.1:{args.port}")
    print("In the extension: Settings > Pen bridge > Listen for the pen.")

    try:
        if args.quiet or not sys.stdin.isatty():
            while True:
                time.sleep(3600)
        print("Type a passage and press Enter to send it. Ctrl+C to stop.")
        for line in sys.stdin:
            item = add_capture(line)
            if item:
                print(f"  -> sent #{item['id']}")
    except KeyboardInterrupt:
        pass
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
