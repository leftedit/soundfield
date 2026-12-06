#!/usr/bin/env python3
"""Local dev server with cross-origin isolation headers (enables SharedArrayBuffer / WASM threads later)."""
import http.server, sys
class H(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'credentialless')
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()
H.extensions_map['.js'] = 'text/javascript'
H.extensions_map['.webmanifest'] = 'application/manifest+json'
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
http.server.ThreadingHTTPServer(('', port), H).serve_forever()
