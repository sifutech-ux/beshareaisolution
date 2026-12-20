"""First-week paid Copilot image rollout. No subscription writes or image/prompt storage."""
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import re

from pelanggan_studio_visual import MAX_PHOTOS, OPENAI_MODEL, call_openai, prepare

MONTHLY = 10
SEN = 50_000  # Micro-USD reserved per uncertain or in-flight attempt ($0.05).
WEEK = 7 * 86_400
MYT = timezone(timedelta(hours=8))
ID = re.compile(r'[a-f0-9]{32}')

def setting():
    """Fail closed if launch, grounds for exemptions, budget or dedicated key is missing."""
    if os.getenv('COPILOT_VISUAL_LAUNCH_ENABLED') != '1':
        return None
    try:
        start = int(os.environ['COPILOT_VISUAL_LAUNCH_START'])
        cap = int(os.environ['COPILOT_VISUAL_LAUNCH_BUDGET_MICRO_USD'])
        max_calls = int(os.environ['COPILOT_VISUAL_LAUNCH_MAX_ATTEMPTS'])
        campaign = os.environ['COPILOT_VISUAL_LAUNCH_ID']
        free = set(os.environ['COPILOT_VISUAL_LAUNCH_COMPLIMENTARY_IDS'].split(','))
        org = os.environ['COPILOT_VISUAL_OPENAI_ORGANIZATION']
        project = os.environ['COPILOT_VISUAL_OPENAI_PROJECT']
        if (not 1_700_000_000 <= start <= 2_500_000_000 or not SEN <= cap <= 1_000_000_000
                or not 1 <= max_calls <= 10_000
                or not re.fullmatch(r'launch-[a-z0-9-]{1,32}', campaign)
                or len(free) != 3 or not all(ID.fullmatch(x) for x in free)
                or not re.fullmatch(r'org-[a-zA-Z0-9]+', org)
                or not re.fullmatch(r'proj_[a-zA-Z0-9]+', project)):
            return None
        with Path(os.environ['COPILOT_VISUAL_LAUNCH_OPENAI_KEY_FILE']).open(encoding='ascii') as f:
            key = f.read(512).strip()
    except (KeyError, ValueError, OSError, UnicodeError):
        return None
    if not 30 <= len(key) < 512 or any(c.isspace() for c in key):
        return None
    return campaign, start, cap, max_calls, free, key

def schema(conn):
    """Run once during install, never modify account/billing tables."""
    cur = conn.cursor()
    cur.execute('''CREATE TABLE IF NOT EXISTS studio_launch_budget (
        campaign TEXT PRIMARY KEY, attempts INTEGER NOT NULL, reserved BIGINT NOT NULL)''')
    cur.execute('''CREATE TABLE IF NOT EXISTS studio_launch_requests (
        campaign TEXT NOT NULL, owner_id TEXT NOT NULL, request_id TEXT NOT NULL,
        month_key TEXT NOT NULL, reserved BIGINT NOT NULL, outcome TEXT NOT NULL,
        PRIMARY KEY(campaign,owner_id,request_id))''')
    cur.execute('''CREATE INDEX IF NOT EXISTS studio_launch_month
        ON studio_launch_requests(owner_id,month_key)''')
    conn.commit()

def entitled(cur, ph, owner, now, free):
    cur.execute(f"SELECT state,until_at FROM pelanggan_akses WHERE owner={ph} AND product='copilot'", (owner,))
    row = cur.fetchone()
    # Exemptions waive the image add-on only; this never unlocks a suspended/unpaid Copilot seat.
    return bool(row and (row[0] == 'paid' and row[1] > now or row[0] == 'free' and owner in free))

def measured_usage(usage):
    """Conservative micro-USD from API-reported tokens, not an invoice amount."""
    if not isinstance(usage, dict):
        return None
    inputs, outputs = usage.get('input_tokens'), usage.get('output_tokens')
    if (type(inputs) is not int or type(outputs) is not int
            or not 0 <= inputs <= 1_000_000 or not 1 <= outputs <= 1_000_000):
        return None
    details = usage.get('input_tokens_details')
    texts = details.get('text_tokens') if isinstance(details, dict) else None
    images = details.get('image_tokens') if isinstance(details, dict) else None
    if type(texts) is int and type(images) is int and min(texts, images) >= 0 and texts + images == inputs:
        return texts * 5 + images * 8 + outputs * 30
    return inputs * 8 + outputs * 30

def dispatch(method, conn, postgres, owner, payload, now):
    if method not in {'GET', 'POST'}:
        return 405, {'error': 'Kaedah tidak disokong.'}
    c = setting()
    off = (200, {'ok': True, 'available': False, 'remaining': 0}) if method == 'GET' else (
        403, {'error': 'Akses gambar belum aktif untuk akaun ini.'})
    if c is None:
        return off
    campaign, start, cap, max_calls, free, key = c
    ph = '%s' if postgres else '?'
    cur = conn.cursor()
    if not entitled(cur, ph, owner, now, free):
        conn.rollback()
        return off
    # A single existing complimentary seat may be exempt from the per-account counter.
    # This does not bypass the operational date, shared budget, auth, or duplicate protection.
    exempt = os.getenv('COPILOT_VISUAL_LAUNCH_MONTHLY_EXEMPT_ID', '')
    unlimited = bool(exempt and owner == exempt and owner in free)
    month = datetime.fromtimestamp(now, MYT).strftime('%Y-%m')
    def count():
        cur.execute(f'SELECT COUNT(*) FROM studio_launch_requests WHERE owner_id={ph} AND month_key={ph}', (owner, month))
        return cur.fetchone()[0]
    def balance():
        return None if unlimited else MONTHLY-count()

    if not start <= now < start + WEEK:
        if method == 'GET':
            return 200, {'ok': True, 'eligible': True, 'available': False, 'remaining': balance() if unlimited else max(0, balance()), 'unlimited': unlimited,
                         'provider': 'openai', 'reason': 'paused'}
        return 429, {'error': 'Penjana gambar dijeda sementara. Chat masih boleh digunakan.'}
    if method == 'GET':
        cur.execute(f'SELECT attempts,reserved FROM studio_launch_budget WHERE campaign={ph}', (campaign,))
        attempts, reserved = cur.fetchone() or (0,0)
        remaining = balance() if unlimited else max(0, balance())
        reason = 'month_limit' if remaining == 0 else ('paused' if attempts >= max_calls or reserved + SEN > cap else '')
        return 200, {'ok': True, 'eligible': True, 'available': not reason,
                     'remaining': remaining, 'unlimited': unlimited, 'provider': 'openai', 'reason': reason, 'max_photos': MAX_PHOTOS}
    try:
        if payload.get('ratio') != '1:1':
            raise ValueError
        rid, outbound = prepare(payload, max_photos=MAX_PHOTOS)
    except ValueError:
        return 400, {'error': 'Semak arahan atau gambar asal. Fasa ini menyokong gambar segi empat sama.'}
    # Lock the shared budget row first so contenders cannot reserve the same remaining capacity.
    cur.execute(f'INSERT INTO studio_launch_budget VALUES ({ph},0,0) ON CONFLICT DO NOTHING', (campaign,))
    cur.execute(f'''UPDATE studio_launch_budget SET attempts=attempts+1, reserved=reserved+{ph}
                    WHERE campaign={ph} AND attempts<{ph} AND reserved+{ph}<={ph}''',
                (SEN, campaign, max_calls, SEN, cap))
    if cur.rowcount != 1:
        conn.rollback()
        return 429, {'error': 'Had penggunaan gambar sementara telah dicapai. Chat masih boleh digunakan.'}
    cur.execute(f'''INSERT INTO studio_launch_requests VALUES ({ph},{ph},{ph},{ph},{ph},'pending')
                    ON CONFLICT DO NOTHING''', (campaign,owner,rid,month,SEN))
    if cur.rowcount != 1:
        conn.rollback()
        return 409, {'error': 'Permintaan gambar ini sudah diterima. Sistem tidak akan menghantarnya dua kali.'}
    # Count includes this reservation; rollback drops both the reservation and the global increment.
    remaining = balance()
    if remaining is not None and remaining < 0:
        conn.rollback()
        return 429, {'error': '10 kredit gambar bulan ini sudah digunakan.'}
    conn.commit()
    try:
        image, usage = call_openai(OPENAI_MODEL, key, outbound, with_usage=True)
    except Exception:
        return 502, {'error': 'Gambar tidak siap. Percubaan dikira dan sistem tidak mencuba semula secara automatik.',
                     'remaining': remaining, 'unlimited': unlimited}
    billed = measured_usage(usage)
    if billed is not None:
        try:
            cur.execute(f'UPDATE studio_launch_budget SET reserved=reserved+{ph} WHERE campaign={ph}', (billed-SEN,campaign))
            cur.execute(f'''UPDATE studio_launch_requests SET reserved={ph},outcome='measured'
                            WHERE campaign={ph} AND owner_id={ph} AND request_id={ph}''',
                        (billed,campaign,owner,rid))
            conn.commit()
        except Exception:
            conn.rollback()  # Original reserve remains intact even if measured settlement is unavailable.
    return 200, {'ok': True, 'image': image, 'remaining': remaining, 'unlimited': unlimited}
