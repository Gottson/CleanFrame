"""Serve the actual TV UI and the retained design gallery on this Mac."""
import argparse
import io
import json
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit
import urllib.request
from font_assets import font_overlay

ROOT = Path(__file__).resolve().parents[1]
HA_LOCK = threading.Lock()
HA_CACHE = {'ts': 0.0, 'ttl': 0.0, 'payload': b'{}'}
OVERLAY_LOCK = threading.Lock()
OVERLAY_CACHE = {'key': None, 'data': {}}


def _stat_mtime(path):
    try:
        return path.stat().st_mtime_ns
    except OSError:
        return 0


def cached_overlay(include_private):
    """Cacha font/foto/HA-overlay efter filernas ändringstid så preview inte skannar disk per request."""
    key = (
        bool(include_private),
        _stat_mtime(ROOT / '.local/wallpapers/catalog.json'),
        _stat_mtime(ROOT / '.local/ha.json'),
        _stat_mtime(ROOT / '.local/research/font-candidates'),
    )
    with OVERLAY_LOCK:
        if OVERLAY_CACHE['key'] == key:
            return OVERLAY_CACHE['data']
    data = font_overlay(include_private=include_private)
    with OVERLAY_LOCK:
        OVERLAY_CACHE['key'] = key
        OVERLAY_CACHE['data'] = data
    return data


def _fetch_ha_payload(cfg):
    json_url = str(cfg.get('jsonUrl', '')).strip()
    parsed = urlsplit(json_url)
    if parsed.scheme not in ('http', 'https') or not parsed.netloc:
        return b'{}', False
    try:
        with urllib.request.urlopen(json_url, timeout=2.5) as resp:
            data = json.loads(resp.read().decode())
            if isinstance(data, dict):
                return json.dumps(data).encode(), True
    except Exception:
        pass
    return b'{}', False


def read_ha_pulse():
    """Read-only proxy for .local/ha.json so browser preview shows live Home Assistant data."""
    now = time.monotonic()
    with HA_LOCK:
        if HA_CACHE['ts'] > 0 and (now - HA_CACHE['ts']) < HA_CACHE['ttl']:
            return HA_CACHE['payload']
    cfg_path = ROOT / '.local/ha.json'
    if not cfg_path.is_file() or cfg_path.is_symlink():
        return b'{}'
    try:
        cfg = json.loads(cfg_path.read_text())
    except Exception:
        return b'{}'
    if not isinstance(cfg, dict):
        return b'{}'
    payload, ok = _fetch_ha_payload(cfg)
    with HA_LOCK:
        HA_CACHE['ts'] = time.monotonic()
        HA_CACHE['ttl'] = 30.0 if ok else 4.0
        HA_CACHE['payload'] = payload
    return payload


class PreviewServer(ThreadingHTTPServer):
    request_queue_size = 128


class Preview(SimpleHTTPRequestHandler):
    def send_head(self):
        route = unquote(urlsplit(self.path).path)
        if route == '/home/ha-pulse.json':
            content = read_ha_pulse() if self.server.include_private_fonts else b'{}'
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(content)))
            self.end_headers()
            return io.BytesIO(content)
        if route.startswith('/home/assets/'):
            overlay_key = route[len('/home/'):]
            source = cached_overlay(self.server.include_private_fonts).get(overlay_key)
            if source is not None:
                content = source.read_bytes() if isinstance(source, Path) else source
                self.send_response(200)
                self.send_header('Content-Type', self.guess_type(route))
                self.send_header('Content-Length', str(len(content)))
                self.end_headers()
                return io.BytesIO(content)
            if route.startswith('/home/assets/private-fonts/'):
                self.send_error(404, 'File not found')
                return None
        return super().send_head()

    def translate_path(self, path):
        route = urlsplit(path).path
        # Serve only the packaged UI and offline material-builder inputs.
        if route == '/' or route == '/home':
            return str(ROOT / 'app/index.html')
        if route.startswith('/home/'):
            self.directory = str(ROOT / 'app')
            return super().translate_path(route[5:])
        if route.startswith('/build/'):
            self.directory = str(ROOT / 'scripts/materials')
            return super().translate_path(route[6:])
        self.directory = str(ROOT / 'app')
        return super().translate_path(route)

    def do_GET(self):
        if urlsplit(self.path).path == '/':
            self.send_response(302)
            self.send_header('Location', '/home/')
            self.end_headers()
            return
        super().do_GET()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=4795)
    parser.add_argument('--public-fonts', action='store_true', help='Use only public assets (skip .local/ fonts and HA pulse)')
    args = parser.parse_args()
    server = PreviewServer(('127.0.0.1', args.port), Preview)
    server.include_private_fonts = not args.public_fonts
    print('CleanFrame preview: http://127.0.0.1:' + str(server.server_port) + '/home/', flush=True)
    server.serve_forever()
