#!/usr/bin/env python3
"""Local test server for the viewer (mock mode): static files with HTTP Range support, HEAD, no caching.
Usage: python3 serve.py [port]   then open http://localhost:<port>/?mock=1  (archive/ -> the archive folder)"""
import os, sys, re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

class H(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Accept-Ranges", "bytes")
        super().end_headers()
    def do_GET(self):
        path = self.translate_path(self.path.split("?", 1)[0])
        rng = self.headers.get("Range")
        if not rng or not os.path.isfile(path):
            return super().do_GET()
        m = re.match(r"bytes=(\d*)-(\d*)", rng)
        size = os.path.getsize(path)
        if not m or not (m.group(1) or m.group(2)):
            return super().do_GET()
        if m.group(1):
            a = int(m.group(1)); b = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
        else:
            a = max(0, size - int(m.group(2))); b = size - 1
        if a > b or a >= size:
            self.send_response(416); self.send_header("Content-Range", "bytes */%d" % size); self.end_headers(); return
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", "bytes %d-%d/%d" % (a, b, size))
        self.send_header("Content-Length", str(b - a + 1))
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(a); left = b - a + 1
            while left > 0:
                chunk = f.read(min(1 << 20, left))
                if not chunk: break
                self.wfile.write(chunk); left -= len(chunk)
    def log_message(self, *a): pass

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
