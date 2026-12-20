"""Controlled image rollout. Off unless configured. No image, prompt or provider response stored."""
import base64
import binascii
import json
import os
import re
import secrets
import urllib.request
from pathlib import Path

PATH = '/api/akaun/copilot/studio-visual'
PER_ACCOUNT = 3
PER_PILOT = 15
RATIOS = {'1:1', '4:5', '9:16'}
MIMES = {'image/jpeg', 'image/png', 'image/webp'}
MAX_OUTPUT = 10_000_000
MAX_PHOTOS = 4
MAX_PHOTO_PAYLOAD = 440_000
SMOKE_MODEL = 'gemini-3.1-flash-image'
SMOKE_BRIEF = 'Cipta gambar latte ais rekaan tanpa logo atau teks.'
OPENAI_MODEL = 'gpt-image-2.5-sunburst'
COMBO_BRIEF = 'Ubah latar poster combo rekaan kepada champagne. Kekalkan dua produk dan kotak masing-masing tanpa menambah tulisan.'
OPENAI_SIZES = {'1:1': '1024x1024', '4:5': '1024x1536', '9:16': '1024x1536'}


def settings(owner):
    if os.getenv('COPILOT_VISUAL_ENABLED') != '1':
        return None
    allow = {x.strip() for x in os.getenv('COPILOT_VISUAL_ALLOWLIST', '').split(',') if x.strip()}
    model = os.getenv('COPILOT_VISUAL_MODEL', '')
    provider = os.getenv('COPILOT_VISUAL_PROVIDER', 'gemini')
    pilot = os.getenv('COPILOT_VISUAL_PILOT', '')
    mode = os.getenv('COPILOT_VISUAL_MODE', 'pilot')
    if (owner not in allow or len(allow) > 5
            or not re.fullmatch(r'[A-Za-z0-9_-]{1,48}', pilot)):
        return None
    if provider == 'gemini':
        key = os.getenv('COPILOT_VISUAL_GOOGLE_KEY', '').strip()
        if not re.fullmatch(r'gemini-[a-z0-9.-]+', model) or mode not in {'pilot', 'one-shot-latte'}:
            return None
        if mode == 'one-shot-latte' and (model != SMOKE_MODEL or len(allow) != 1 or not pilot.startswith('smoke-')):
            return None
    elif provider == 'openai':
        # Only accept an explicit restricted studio credential; never fall back to the chat/production key.
        key = os.getenv('COPILOT_VISUAL_OPENAI_KEY', '').strip()
        if model != OPENAI_MODEL or len(allow) != 1:
            return None
        prefix = {'one-shot-combo': 'smoke-openai-', 'owner-preview': 'owner-openai-'}.get(mode)
        if not prefix or not pilot.startswith(prefix):
            return None
        if mode == 'owner-preview':
            # The production preview uses a separately provisioned secret, without fallback.
            key_path = os.getenv('COPILOT_VISUAL_PREVIEW_OPENAI_KEY_FILE')
            if key_path:
                try:
                    with Path(key_path).open(encoding='ascii') as f:
                        key = f.read(512).strip()
                except (OSError, UnicodeError):
                    return None
            else:
                key = os.getenv('COPILOT_VISUAL_PREVIEW_OPENAI_KEY', '').strip()
    else:
        return None
    if not key or any(ch.isspace() for ch in key):
        return None
    return pilot, model, key, provider, mode


def image_part(value, limit, allowed=MIMES):
    if not isinstance(value, dict):
        raise ValueError
    mime, data = value.get('mime'), value.get('data')
    if not isinstance(mime, str) or mime not in allowed or not isinstance(data, str) or not 16 <= len(data) <= limit:
        raise ValueError
    try:
        raw = base64.b64decode(data, validate=True)
    except (ValueError, binascii.Error):
        raise ValueError from None
    if not ((mime == 'image/png' and raw.startswith(b'\x89PNG\r\n\x1a\n'))
            or (mime == 'image/jpeg' and raw.startswith(b'\xff\xd8\xff'))
            or (mime == 'image/webp' and raw.startswith(b'RIFF') and raw[8:12] == b'WEBP')):
        raise ValueError
    return {'mime': mime, 'data': data}


def prepare(payload, *, max_photos=1):
    req, brief = payload.get('request_id'), payload.get('brief')
    mode, ratio, kind = payload.get('mode'), payload.get('ratio'), payload.get('kind')
    if (not all(isinstance(x, str) for x in (req, brief, mode, ratio, kind))
            or not re.fullmatch(r'[a-f0-9-]{36}', req)
            or not 1 <= len(brief.strip()) <= 600
            or ratio not in RATIOS or mode not in {'edit', 'create'} or kind not in {'poster', 'product'}):
        raise ValueError
    photo = payload.get('photo')
    photos = payload.get('photos')
    parts = []
    if mode == 'edit':
        if photos is not None:
            if (photo is not None or not isinstance(photos, list)
                    or not 2 <= len(photos) <= min(max_photos, MAX_PHOTOS)):
                raise ValueError
            if any(not isinstance(x, dict) or not isinstance(x.get('data'), str) for x in photos):
                raise ValueError
            if sum(len(x['data']) for x in photos) > MAX_PHOTO_PAYLOAD:
                raise ValueError
        else:
            photos = [photo]
        for value in photos:
            image = image_part(value, MAX_PHOTO_PAYLOAD, {'image/jpeg'})
            parts.append({'inlineData': {'mimeType': image['mime'], 'data': image['data']}})
    elif photo is not None or photos is not None:
        raise ValueError
    frame = 'Keep the bottom third clear for editable text.' if kind == 'poster' else 'Use an uncluttered product-photo composition.'
    task = 'Edit the supplied photo. Preserve the product unless explicitly asked otherwise.' if mode == 'edit' else 'Create a fresh commercial visual.'
    if len(parts) > 1:
        task = ('Use all supplied photos in their numbered input order as references for one finished visual. '
                'Preserve each distinct product, colour and packaging; do not drop or duplicate products unless the brief says so.')
    parts.append({'text': (task + ' ' + frame + ' Do not add prices, new logos, text or claims. '
                           'Do not remove any watermark. User brief: ' + brief.strip())})
    return req, {'contents': [{'role': 'user', 'parts': parts}],
                 'generationConfig': {'responseModalities': ['IMAGE'], 'candidateCount': 1,
                                      'imageConfig': {'aspectRatio': ratio}}}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def call_model(model, key, payload):
    url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent'
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), method='POST',
                                 headers={'Content-Type': 'application/json', 'x-goog-api-key': key})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=75) as response:
        raw = response.read(MAX_OUTPUT + 1)
    if len(raw) > MAX_OUTPUT:
        raise ValueError
    return extract(json.loads(raw))


def openai_request(model, key, payload):
    config = payload['generationConfig']['imageConfig']
    if config['aspectRatio'] != '1:1':
        raise ValueError
    parts = payload['contents'][0]['parts']
    photos = [item['inlineData'] for item in parts[:-1]]
    prompt = parts[-1]['text']
    opts = {'model': model, 'prompt': prompt, 'quality': 'medium',
            'size': OPENAI_SIZES[config['aspectRatio']], 'n': 1, 'output_format': 'png'}
    if photos:
        # File is already checked by prepare(); never accept a URL, file ID or remote fetch.
        path = 'edits'
        boundary = 'beshare-' + secrets.token_hex(24)
        encoded = []
        for field, value in opts.items():
            encoded.extend((f'--{boundary}\r\n'.encode(),
                            f'Content-Disposition: form-data; name="{field}"\r\n\r\n'.encode(),
                            str(value).encode('utf-8'), b'\r\n'))
        for number, photo in enumerate(photos, 1):
            encoded.extend((f'--{boundary}\r\n'.encode(),
                            f'Content-Disposition: form-data; name="image[]"; filename="photo-{number}.jpg"\r\n'.encode(),
                            b'Content-Type: image/jpeg\r\n\r\n',
                            base64.b64decode(photo['data'], validate=True), b'\r\n'))
        encoded.append(f'--{boundary}--\r\n'.encode())
        body = b''.join(encoded)
        content_type = f'multipart/form-data; boundary={boundary}'
    else:
        path = 'generations'
        body = json.dumps(opts).encode()
        content_type = 'application/json'
    headers = {'Authorization': 'Bearer ' + key, 'Content-Type': content_type}
    org = os.getenv('COPILOT_VISUAL_OPENAI_ORGANIZATION', '')
    project = os.getenv('COPILOT_VISUAL_OPENAI_PROJECT', '')
    if org or project:
        if not re.fullmatch(r'org-[a-zA-Z0-9]+', org) or not re.fullmatch(r'proj_[a-zA-Z0-9]+', project):
            raise ValueError
        headers.update({'OpenAI-Organization': org, 'OpenAI-Project': project})
    return urllib.request.Request('https://api.openai.com/v1/images/' + path, data=body, method='POST', headers=headers)


def call_openai(model, key, payload, *, with_usage=False):
    req = openai_request(model, key, payload)
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=100) as response:
        raw = response.read(MAX_OUTPUT + 65_536)
    if len(raw) >= MAX_OUTPUT + 65_536:
        raise ValueError
    answer = json.loads(raw)
    items = answer.get('data')
    if not isinstance(items, list) or len(items) != 1 or not isinstance(items[0], dict):
        raise ValueError
    result = image_part({'mime': 'image/png', 'data': items[0].get('b64_json')}, MAX_OUTPUT, {'image/png'})
    return (result, answer.get('usage')) if with_usage else result


def extract(response):
    for candidate in response.get('candidates', [])[:1]:
        for part in candidate.get('content', {}).get('parts', []):
            item = part.get('inlineData')
            if isinstance(item, dict):
                return image_part({'mime': item.get('mimeType'), 'data': item.get('data')}, MAX_OUTPUT)
    raise ValueError


def init(cur):
    cur.execute('CREATE TABLE IF NOT EXISTS studio_visual_pilot (pilot TEXT PRIMARY KEY, used INTEGER NOT NULL)')
    cur.execute('''CREATE TABLE IF NOT EXISTS studio_visual_attempt (
        pilot TEXT NOT NULL, owner_id TEXT NOT NULL, request_id TEXT NOT NULL,
        PRIMARY KEY (pilot, owner_id, request_id))''')


def dispatch_visual(method, conn, postgres, owner, payload, now=None):
    if os.getenv('COPILOT_VISUAL_LAUNCH_ENABLED') == '1':
        from pelanggan_studio_launch import dispatch as launch
        import time
        return launch(method, conn, postgres, owner, payload, int(time.time()) if now is None else int(now))
    if method not in {'GET', 'POST'}:
        return 405, {'error': 'Kaedah tidak disokong.'}
    cfg = settings(owner)
    if not cfg:
        return ((200, {'ok': True, 'available': False, 'remaining': 0}) if method == 'GET'
                else (403, {'error': 'Studio Visual belum aktif untuk akaun ini.'}))
    pilot, model, key, provider, mode = cfg
    owner_cap, pilot_cap = {'owner-preview': (2, 2), 'pilot': (PER_ACCOUNT, PER_PILOT)}.get(mode, (1, 1))
    ph = '%s' if postgres else '?'
    if method == 'POST':
        try:
            if mode == 'one-shot-latte' and (payload.get('mode') != 'create' or payload.get('ratio') != '1:1'
                          or payload.get('brief') != SMOKE_BRIEF or payload.get('photo') is not None):
                return 400, {'error': 'Percubaan ini dikhaskan untuk satu gambar latte rekaan tanpa lampiran.'}
            if mode == 'owner-preview' and payload.get('ratio') != '1:1':
                return 400, {'error': 'Pratonton gambar menyokong gambar segi empat sama sahaja.'}
            if mode == 'one-shot-combo' and (payload.get('mode') != 'edit' or payload.get('ratio') != '1:1'
                                             or payload.get('brief') != COMBO_BRIEF):
                return 400, {'error': 'Percubaan OpenAI ini dikhaskan untuk satu poster combo rekaan.'}
            rid, outbound = prepare(payload)
            if mode == 'one-shot-latte':
                outbound['generationConfig']['imageConfig']['imageSize'] = '1K'
        except ValueError:
            return 400, {'error': 'Semak arahan, saiz atau gambar asal.'}
    cur = conn.cursor()
    init(cur)
    if method == 'POST':
        # One transaction locks the global pilot row before touching owner counters.
        # Reserve and commit before the provider call; errors are not retried automatically.
        cur.execute(f'INSERT INTO studio_visual_pilot VALUES ({ph}, 0) ON CONFLICT DO NOTHING', (pilot,))
        cur.execute(f'UPDATE studio_visual_pilot SET used=used+1 WHERE pilot={ph} AND used<{ph}', (pilot, pilot_cap))
        if cur.rowcount != 1:
            conn.rollback()
            return 429, {'error': 'Kuota percubaan keseluruhan telah habis.'}
    cur.execute(f'SELECT COUNT(*) FROM studio_visual_attempt WHERE pilot={ph} AND owner_id={ph}', (pilot, owner))
    owner_used = cur.fetchone()[0]
    if method == 'GET':
        cur.execute(f'SELECT used FROM studio_visual_pilot WHERE pilot={ph}', (pilot,))
        row = cur.fetchone()
        remaining = max(0, min(owner_cap - owner_used, pilot_cap - (row[0] if row else 0)))
        conn.commit()
        status = {'ok': True, 'available': remaining > 0, 'remaining': remaining, 'provider': provider}
        if mode == 'owner-preview' and remaining:
            status['next_operation'] = 'create' if owner_used == 0 else 'edit'
        return 200, status
    if owner_used >= owner_cap:
        conn.rollback()
        return 429, {'error': 'Kuota percubaan akaun telah habis.'}
    if mode == 'owner-preview':
        cur.execute(f'SELECT 1 FROM studio_visual_attempt WHERE pilot={ph} AND owner_id={ph} AND request_id={ph}',
                    (pilot, owner, rid))
        if cur.fetchone():
            conn.rollback()
            return 409, {'error': 'Permintaan visual ini telah diterima. Ia tidak akan dihantar dua kali.'}
        if owner_used != (0 if payload['mode'] == 'create' else 1):
            conn.rollback()
            return 409, {'error': 'Pratonton ini untuk satu Cipta gambar, diikuti satu suntingan.'}
    cur.execute(f'INSERT INTO studio_visual_attempt VALUES ({ph},{ph},{ph}) ON CONFLICT DO NOTHING', (pilot, owner, rid))
    if cur.rowcount != 1:
        conn.rollback()
        return 409, {'error': 'Permintaan visual ini telah diterima. Ia tidak akan dihantar dua kali.'}
    conn.commit()
    try:
        invoke = call_openai if provider == 'openai' else call_model
        result = invoke(model, key, outbound)
    except Exception:
        return 502, {'error': 'Model tidak memulangkan gambar. Percubaan ini direkod dan tidak dicuba semula secara automatik.'}
    return 200, {'ok': True, 'image': result}
