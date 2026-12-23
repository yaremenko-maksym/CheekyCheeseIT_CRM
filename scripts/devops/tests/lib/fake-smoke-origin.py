#!/usr/bin/env python3
"""Tiny HTTP fixture server for test-check-post-deploy-smoke.sh.

Routes come from <root>/routes.json, re-read on every request so a test can
swap fixtures between cases without restarting the server:

  {"/path": {"status": 200, "type": "text/html", "body": "...",
             "bodies": ["first", "second"], "headers": {"X": "y"}}}

`bodies` (optional) is served in order, one per request, the last one
repeating: it models a health endpoint that lags behind the deploy. An
unknown path answers 404 text/plain. Requests are counted per path in
<root>/hits.json so a test can assert how often a route was polled.
"""
import argparse
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOCK = threading.Lock()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", required=True)
    ap.add_argument("--port-file", required=True)
    args = ap.parse_args()
    root = args.root

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_a):  # keep test output quiet
            pass

        def do_GET(self):  # noqa: N802 (http.server naming)
            path = self.path.split("?", 1)[0]
            with LOCK:
                with open(os.path.join(root, "routes.json"), encoding="utf-8") as f:
                    routes = json.load(f)
                # hits.json is the counter's only state: deleting it resets
                # the counts (and the `bodies` sequences) between test cases.
                hits_file = os.path.join(root, "hits.json")
                hits = {}
                if os.path.exists(hits_file):
                    with open(hits_file, encoding="utf-8") as f:
                        hits = json.load(f)
                n = hits.get(path, 0)
                hits[path] = n + 1
                with open(hits_file, "w", encoding="utf-8") as f:
                    json.dump(hits, f)
            route = routes.get(path)
            if route is None:
                route = {"status": 404, "type": "text/plain", "body": "not found"}
            body = route.get("body", "")
            if "bodies" in route:
                seq = route["bodies"]
                body = seq[min(n, len(seq) - 1)]
            data = body.encode("utf-8")
            self.send_response(int(route.get("status", 200)))
            if route.get("type"):
                self.send_header("Content-Type", route["type"])
            for k, v in route.get("headers", {}).items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    with open(args.port_file + ".tmp", "w", encoding="utf-8") as f:
        f.write(str(srv.server_address[1]))
    os.replace(args.port_file + ".tmp", args.port_file)
    srv.serve_forever()


if __name__ == "__main__":
    main()
