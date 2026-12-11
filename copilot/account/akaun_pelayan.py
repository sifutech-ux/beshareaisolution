"""Pelayan HTTP akaun sahaja.

Tidak memuatkan bot.py, dagangan, HATA, Moomoo, atau pengundian Telegram.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import urllib.parse

from pelanggan_akaun import account_secret, cors_origin, dispatch


def _tulis(handler, status, body):
    handler.send_response(status)
    handler.send_header('Content-type', 'application/json')
    handler.send_header('Cache-Control', 'no-store')
    allowed = cors_origin(handler.headers.get('Origin'))
    if allowed:
        handler.send_header('Access-Control-Allow-Origin', allowed)
        handler.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key')
        handler.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
        handler.send_header('Vary', 'Origin')
    handler.end_headers()
    if body is not None and status != 204:
        handler.wfile.write(json.dumps(body).encode('utf-8'))


class AkaunHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        return

    def _connect(self):
        raise RuntimeError('Sambungan akaun tidak diikat.')

    def _postgres(self):
        return True

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if path == '/healthz':
            _tulis(self, 200, {'status': 'ok', 'service': 'beshare-akaun'})
            return
        if path.startswith('/api/akaun/'):
            self._akaun('GET')
            return
        _tulis(self, 404, {'error': 'Endpoint tidak ditemui.'})

    def do_POST(self):
        self._kaedah('POST')

    def do_HEAD(self):
        from marketing_media import PUBLIC_PREFIX
        if urllib.parse.urlsplit(self.path).path.startswith(PUBLIC_PREFIX):
            self._marketing_media('HEAD')
            return
        _tulis(self, 404, None)

    def do_PUT(self):
        self._kaedah('PUT')

    def do_PATCH(self):
        self._kaedah('PATCH')

    def do_DELETE(self):
        self._kaedah('DELETE')

    def do_OPTIONS(self):
        self._kaedah('OPTIONS')

    def _kaedah(self, method):
        path = urllib.parse.urlparse(self.path).path
        if path.startswith('/api/akaun/'):
            self._akaun(method)
            return
        _tulis(self, 404, {'error': 'Endpoint tidak ditemui.'})

    def _akaun(self, method):
        from marketing_media import PREFIX as MEDIA_PREFIX
        if urllib.parse.urlsplit(self.path).path.startswith(MEDIA_PREFIX + '/'):
            self._marketing_media(method)
            return
        from marketing_lifecycle import is_provider_path
        if is_provider_path(urllib.parse.urlsplit(self.path).path):
            self._marketing_provider(method)
            return
        try:
            length = int(self.headers.get('Content-Length', 0) or 0)
        except ValueError:
            _tulis(self, 400, {'error': 'Saiz permintaan tidak sah.'})
            return
        if length < 0 or length > 500_000:
            _tulis(self, 413, {'error': 'Permintaan terlalu besar.'})
            return
        raw = b''
        if method not in {'GET', 'OPTIONS'} and length:
            raw = self.rfile.read(length)
        if urllib.parse.urlparse(self.path).path == '/api/akaun/bil/webhook':
            self._billing_webhook(method, raw)
            return
        ip = (self.headers.get('X-Forwarded-For') or '').split(',')[0].strip() or self.client_address[0]
        parsed = urllib.parse.urlparse(self.path)
        try:
            status, body = dispatch(
                method, parsed.path, self.headers.get('Origin'), self.headers.get('Authorization'),
                raw, self._connect, self._postgres(), account_secret(), ip,
                kuta_headers={
                    'masa': self.headers.get('X-Copilot-Masa'),
                    'nonce': self.headers.get('X-Copilot-Nonce'),
                    'tandatangan': self.headers.get('X-Copilot-Tandatangan'),
                },
                query=urllib.parse.parse_qs(parsed.query),
                idempotency_key=self.headers.get('Idempotency-Key'),
            )
        except Exception:
            status, body = 503, {'error': 'Akaun tidak dapat dihubungi. Cuba semula.'}
        _tulis(self, status, body)


    def _marketing_media(self, method):
        from marketing_media import (PUBLIC_PREFIX, MediaError, byte_range,
                                     dispatch_media, error_body, public_file)
        parsed = urllib.parse.urlsplit(self.path)
        # Never interpret unread bytes from an early rejected binary request as
        # another HTTP request on the same connection.
        self.close_connection = True
        if parsed.path.startswith(PUBLIC_PREFIX):
            if method not in {'GET', 'HEAD'}:
                _tulis(self, 405, {'ok': False, 'error': 'Kaedah media tidak disokong.'})
                return
            reader = None
            try:
                reader, row = public_file(parsed.path, self._connect, self._postgres())
                size = row['size_bytes']
                ranges = self.headers.get_all('Range') or []
                try:
                    if len(ranges) > 1:
                        raise MediaError('Julat media tidak sah.', 416, 'invalid_range')
                    start, end, partial = byte_range(ranges[0] if ranges else None, size)
                except MediaError:
                    self.send_response(416)
                    self.send_header('Content-Range', 'bytes */' + str(size))
                    self.send_header('Content-Length', '0')
                    self.send_header('Cache-Control', 'no-store')
                    self.end_headers()
                    return
                self.send_response(206 if partial else 200)
                self.send_header('Content-Type', row['mime_type'])
                self.send_header('Content-Length', str(end - start + 1))
                self.send_header('Accept-Ranges', 'bytes')
                if partial:
                    self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('X-Content-Type-Options', 'nosniff')
                self.send_header('Referrer-Policy', 'no-referrer')
                self.send_header('Content-Disposition', 'inline')
                self.send_header('Content-Security-Policy', "default-src 'none'; sandbox")
                self.end_headers()
                if method != 'HEAD':
                    self.connection.settimeout(30)
                    reader.seek(start)
                    remaining = end - start + 1
                    while remaining:
                        block = reader.read(min(65536, remaining))
                        if not block:
                            break
                        self.wfile.write(block)
                        remaining -= len(block)
            except MediaError as error:
                _tulis(self, error.status, None if method == 'HEAD' else error_body(error))
            except (BrokenPipeError, ConnectionResetError, TimeoutError):
                pass
            except Exception:
                if reader is None:
                    _tulis(self, 503, None if method == 'HEAD' else {'ok': False, 'error': 'Media tidak tersedia.'})
            finally:
                if reader:
                    reader.close()
            return
        try:
            lengths = self.headers.get_all('Content-Length') or []
            if self.headers.get('Transfer-Encoding') or len(lengths) > 1:
                raise ValueError()
            length = int(lengths[0]) if lengths else 0
            if length < 0 or method == 'PUT' and not lengths:
                raise ValueError()
        except (ValueError, OverflowError):
            _tulis(self, 400, {'ok': False, 'code': 'invalid_media', 'error': 'Saiz muat naik tidak sah.'})
            return
        self.connection.settimeout(30)
        status, body = dispatch_media(method, parsed.path, parsed.query,
            self.headers.get('Origin'), self.headers.get('Authorization'),
            self.headers.get('Content-Type'), length, self.rfile,
            self._connect, self._postgres(), account_secret(), set_timeout=self.connection.settimeout)
        _tulis(self, status, body)


    def _marketing_provider(self, method):
        from marketing_lifecycle import MAX_BODY, STATUS_PATH, dispatch_provider, status_html
        parsed = urllib.parse.urlsplit(self.path)
        raw = b''
        try:
            lengths = self.headers.get_all('Content-Length') or []
            if self.headers.get('Transfer-Encoding') or len(lengths) > 1:
                raise ValueError()
            length = int(lengths[0]) if lengths else 0
            if length < 0 or length > MAX_BODY:
                _tulis(self, 413, {'ok': False, 'error': 'Permintaan platform terlalu besar.'})
                return
            if method == 'POST':
                self.connection.settimeout(10)
                raw = self.rfile.read(length)
                if len(raw) != length:
                    raise ValueError()
        except (ValueError, TimeoutError, OSError):
            _tulis(self, 400, {'ok': False, 'error': 'Permintaan platform tidak sah.'})
            return
        status, body = dispatch_provider(method, parsed.path, raw, self.headers.get('Content-Type'),
                                         parsed.query, self._connect, self._postgres())
        if method == 'GET' and parsed.path == STATUS_PATH:
            rendered = status_html(status)
            self.send_response(status)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(rendered)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Referrer-Policy', 'no-referrer')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
            self.end_headers()
            self.wfile.write(rendered)
            return
        _tulis(self, status, body)


    def _billing_webhook(self, method, raw):
        from pelanggan_bil import BillingError, config, schema, verify_event, exchange_webhook
        from pelanggan_akses import schema as access_schema
        import time
        if method != 'POST':
            _tulis(self, 405, {'ok': False})
            return
        conn = None
        try:
            cfg = config(None)
            event = verify_event(raw, self.headers.get('Stripe-Signature'), cfg['webhook'], cfg['mode']=='live', time.time())
            conn = self._connect()
            access_schema(conn)
            schema(conn)
            conn.commit()
            result = exchange_webhook(conn, self._postgres(), event)
            _tulis(self, 200, result)
        except BillingError as error:
            _tulis(self, error.status, {'ok': False, 'error': str(error)})
        except Exception:
            _tulis(self, 503, {'ok': False, 'error': 'Webhook akan dicuba semula.'})
        finally:
            if conn:
                conn.close()


def ikat(connect, postgres=True):
    class Terikat(AkaunHandler):
        def _connect(self):
            return connect()

        def _postgres(self):
            return postgres

    return Terikat


def utama():
    from pelanggan_pangkalan import buka
    from marketing_media import start_cleanup
    port = int(os.environ.get('ACCOUNT_PORT') or os.environ.get('PORT') or '8767')
    server = ThreadingHTTPServer(('0.0.0.0', port), ikat(buka, True))
    start_cleanup(buka, True)
    server.serve_forever()


if __name__ == '__main__':
    utama()

