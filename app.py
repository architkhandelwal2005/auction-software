from flask import Flask, render_template, request, jsonify, send_from_directory, session, redirect, url_for, g, abort, has_request_context
from itsdangerous import URLSafeSerializer, BadSignature
import sqlite3, os, webbrowser, csv, io, uuid, json, re, threading, datetime, functools, time, hashlib, hmac, secrets
import urllib.request as _ureq
import urllib.error as _uerr
import contextlib, mimetypes
from threading import Timer
mimetypes.add_type('application/manifest+json', '.webmanifest')   # the installable app's manifest

# Under gunicorn's gevent worker (Procfile) every request is a greenlet, so a
# screen can hold a stream open (/api/live_stream) without holding a thread.
# psycopg2 must then wait for the database cooperatively, or one query would
# stall every other request. Under threads (the local server, or the gthread
# worker) there is no stream and screens poll instead.
try:
    from gevent import monkey as _gevent_monkey
    STREAMING = _gevent_monkey.is_module_patched('socket')
except ImportError:
    STREAMING = False
if STREAMING:
    from psycogreen.gevent import patch_psycopg
    patch_psycopg()

# ── Load .env (DATABASE_URL, etc.) ──────────────────────────────────────────
try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), '.env'))
except ImportError:
    pass

# Values pasted into a hosting dashboard often carry a stray space or line
# break. On Render, SUPABASE_URL ended in "\n": every upload to Supabase failed
# ("URL can't contain control characters") and photos lived only on a disk
# Render wipes. Settings are trimmed before anything reads them.
for _key in ('DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'SUPABASE_BUCKET',
             'SECRET_KEY', 'ADMIN_PASSWORD', 'WIPE_PASSWORD'):
    if _key in os.environ:
        os.environ[_key] = os.environ[_key].strip()

def _normalize_database_url(url):
    """Supabase's connection pooler logs in as postgres.<project-ref>, not plain
    postgres. The direct-connection string copied from a .env carries the plain
    form, which the pooler rejects with "password authentication failed", so
    add the project ref (taken from SUPABASE_URL) when it is missing."""
    match = re.match(r'^(postgres(?:ql)?://)postgres(:.*@[^/@]*\.pooler\.supabase\.com[:/])', url or '')
    ref = re.match(r'https?://([a-z0-9]+)\.supabase\.co', os.environ.get('SUPABASE_URL', ''))
    if match and ref:
        return url.replace(match.group(0), match.group(1) + 'postgres.' + ref.group(1) + match.group(2), 1)
    return url


DATABASE_URL = _normalize_database_url(os.environ.get('DATABASE_URL', ''))
USE_PG = bool(DATABASE_URL)

# ── PostgreSQL thin wrapper (speaks the same API as sqlite3) ─────────────────
def _pg_sql(sql):
    """Convert SQLite SQL dialect → PostgreSQL."""
    sql = sql.replace('?', '%s')
    def _upsert(m):
        tbl, cols_raw, vals = m.group(1), m.group(2), m.group(3)
        cols = [c.strip() for c in cols_raw.split(',')]
        updates = ', '.join(f'{c}=EXCLUDED.{c}' for c in cols[1:])
        tail = f'UPDATE SET {updates}' if updates else 'NOTHING'
        return f'INSERT INTO {tbl} ({cols_raw}) VALUES ({vals}) ON CONFLICT ({cols[0]}) DO {tail}'
    sql = re.sub(
        r'INSERT\s+OR\s+REPLACE\s+INTO\s+(\w+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)',
        _upsert, sql, flags=re.IGNORECASE)
    # Double-quoted string literals → single-quoted (SQLite allows both; PG does not)
    sql = re.sub(r'"([^"]*)"', r"'\1'", sql)
    return sql

class _PGCur:
    def __init__(self, raw):
        self._c = raw
        self.lastrowid = None

    def execute(self, sql, params=()):
        converted = _pg_sql(sql)
        # Without parameters, psycopg2 must get none at all: given even an
        # empty tuple it treats every % in the SQL as a placeholder, so a
        # LIKE '%drive.google.com%' fails ("%d") and the Drive photo download
        # died before fetching a single photo.
        if params:
            self._c.execute(converted, params)
        else:
            self._c.execute(converted)
        return self

    # Rows the last statement changed. SELL relies on it to refuse a sale
    # another device already made; without it every sale on PostgreSQL
    # failed with a 500 while SQLite (and the tests) worked.
    @property
    def rowcount(self): return self._c.rowcount

    def fetchone(self):  return self._c.fetchone()
    def fetchall(self):  return self._c.fetchall()
    def __iter__(self):  return iter(self.fetchall())
    def __getitem__(self, k): return self.fetchall()[k]

class _PGConn:
    def __init__(self, raw):
        self._r = raw
        self._closed = False

    def cursor(self):
        import psycopg2.extras
        return _PGCur(self._r.cursor(cursor_factory=psycopg2.extras.RealDictCursor))

    def execute(self, sql, params=()):
        c = self.cursor(); c.execute(sql, params); return c

    def commit(self):   self._r.commit()
    def rollback(self): self._r.rollback()
    def close(self):
        # No-op: pooled connections are returned to the pool by the request
        # teardown (close_db), never closed by endpoint code. Closing here would
        # drain the pool one connection at a time.
        self._closed = True

# ── Google Sheets async push ─────────────────────────────────────────────────
def _sheets_push(webhook, payload):
    try:
        data = json.dumps(payload).encode()
        req = _ureq.Request(webhook, data=data,
                            headers={'Content-Type': 'application/json'}, method='POST')
        _ureq.urlopen(req, timeout=10)
    except Exception as e:
        print(f'[Sheets] sync error: {e}', flush=True)

def sheets_push_async(webhook, payload):
    """The webhook belongs to one auction and is resolved by the caller while
    still in request context. Empty means the integration is off."""
    if not webhook:
        return
    threading.Thread(target=_sheets_push, args=(webhook, payload), daemon=True).start()

def auction_sheets_webhook(conn):
    """This auction's Google Sheets webhook, or '' when it has none."""
    try:
        row = conn.execute("SELECT value FROM config WHERE key = 'sheets_webhook'").fetchone()
        return (row['value'] if row else '') or ''
    except Exception:
        return ''

# ── Local Excel backup ──────────────────────────────────────────────────────
# Whenever running locally (no cloud DB, or even with one — this is a belt-
# and-braces backup), rewrite a full snapshot of the auction to a local .xlsx
# after every sale/undo/edit/reset. Runs in a background thread with its own
# DB connection so it never blocks or breaks the actual auction action, and
# a failure here is only logged, never surfaced to the user.
def excel_backup_path(auction_id):
    # Tests on a data folder of their own keep their backups there too.
    folder = DATA_DIR if os.environ.get('AUCTION_DATA_DIR') else BASE_DIR
    return os.path.join(folder, 'auction_backup_%s.xlsx' % auction_id)

def archive_excel_backup(auction_id, reason='archive'):
    """Preserve the current backup under a timestamped name before a reset or
    wipe. Without this, resetting an auction overwrites the only record of a
    completed one with an empty snapshot."""
    try:
        path = excel_backup_path(auction_id)
        if not os.path.exists(path):
            return
        import shutil, datetime
        stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
        dest = path.replace('.xlsx', '-%s-%s.xlsx' % (reason, stamp))
        shutil.copy2(path, dest)
        print('[Excel Backup] archived to %s' % dest, flush=True)
    except Exception as e:
        print(f'[Excel Backup] archive failed: {e}', flush=True)

_EXCEL_BACKUP_LOCK = threading.Lock()

def _write_excel_backup(auction_id):
    # Two changes in quick succession start two of these. One at a time, each
    # reading the auction only once it has the lock, so the later snapshot is
    # also the one written last; saved beside the backup and swapped in, so
    # the file is never half-written.
    with _EXCEL_BACKUP_LOCK:
        _save_excel_backup(auction_id)

def _save_excel_backup(auction_id):
    try:
        import openpyxl
        conn = open_auction_conn(auction_id)
        cur = conn.cursor()

        cur.execute('SELECT * FROM teams ORDER BY id')
        teams = [dict(r) for r in cur.fetchall()]
        cur.execute('SELECT * FROM players ORDER BY id')
        players = [dict(r) for r in cur.fetchall()]
        conn.close()
        team_by_id = {t['id']: t for t in teams}

        wb = openpyxl.Workbook()

        ws1 = wb.active
        ws1.title = 'Sold Players'
        ws1.append(['Name', 'Category', 'Base Price', 'Sold Price', 'Team', 'Team Role', 'Sold At'])
        sold = [p for p in players if p.get('status') == 'sold']
        for p in sorted(sold, key=lambda x: str(x.get('sold_at') or '')):
            ws1.append([p.get('name'), p.get('category') or '', p.get('base_price') or 0,
                        p.get('sold_price') or 0, team_by_id.get(p.get('team_id'), {}).get('name', ''),
                        p.get('team_role') or '', str(p.get('sold_at') or '')])

        ws2 = wb.create_sheet('All Players')
        ws2.append(['Name', 'Category', 'Base Price', 'Status', 'Team', 'Sold Price'])
        for p in players:
            ws2.append([p.get('name'), p.get('category') or '', p.get('base_price') or 0,
                        p.get('status') or '', team_by_id.get(p.get('team_id'), {}).get('name', ''),
                        p.get('sold_price') or ''])

        ws3 = wb.create_sheet('Teams')
        ws3.append(['Team', 'Total Budget', 'Remaining Budget', 'Spent', 'Players Bought'])
        for t in teams:
            spent = (t.get('total_budget') or 0) - (t.get('remaining_budget') or 0)
            count = sum(1 for p in players if p.get('team_id') == t['id'] and p.get('status') == 'sold')
            ws3.append([t.get('name'), t.get('total_budget') or 0, t.get('remaining_budget') or 0, spent, count])

        for ws in (ws1, ws2, ws3):
            for col_cells in ws.columns:
                length = max((len(str(c.value)) for c in col_cells if c.value is not None), default=10)
                ws.column_dimensions[col_cells[0].column_letter].width = min(40, max(10, length + 2))

        path = excel_backup_path(auction_id)
        saving = path[:-len('.xlsx')] + '.saving.xlsx'
        wb.save(saving)
        os.replace(saving, path)
    except Exception as e:
        print(f'[Excel Backup] failed: {e}', flush=True)

def excel_backup_async(auction_id):
    """The auction id is passed in by the caller, never read from flask g: the
    request context is already gone by the time the thread runs."""
    if USE_PG:
        # The local .xlsx is a laptop-only safety net. On a hosted deployment
        # the filesystem is ephemeral, so writing it there buys nothing.
        return
    threading.Thread(target=_write_excel_backup, args=(auction_id,), daemon=True).start()

app = Flask(__name__, static_folder='static', template_folder='templates')
app.secret_key = os.environ.get('SECRET_KEY', 'super_secret_auction_pro_key_2026')
WIPE_PASSWORD = os.environ.get('WIPE_PASSWORD', 'Wipe@123')
ADMIN_PASSWORD = os.environ.get('ADMIN_PASSWORD', 'admin@123')

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
UPLOAD_FOLDER = os.path.join(BASE_DIR, 'uploads')
os.makedirs(UPLOAD_FOLDER, exist_ok=True)

# ─── Multi-auction storage layout ────────────────────────────────────────────
# Every auction owns its data physically, rather than sharing tables behind an
# auction_id column. On SQLite that means one database file per auction; on
# PostgreSQL, one schema per auction selected with SET search_path. The ~160
# existing SQL statements are then correctly scoped without being touched, and
# a forgotten WHERE clause cannot leak one auction's players into another.
#
# A small registry — the auctions table — lives outside that isolation and
# holds the list of auctions, their credentials and their lifecycle status.
# AUCTION_DATA_DIR lets the tests run on an empty data folder of their own.
DATA_DIR = os.environ.get('AUCTION_DATA_DIR') or os.path.join(BASE_DIR, 'data')
os.makedirs(DATA_DIR, exist_ok=True)
REGISTRY_DB = os.path.join(DATA_DIR, 'registry.db')

def auction_db_path(auction_id):
    return os.path.join(DATA_DIR, 'auction_%d.db' % int(auction_id))

def auction_schema(auction_id):
    return 'auction_%d' % int(auction_id)



# ─── Media storage (Supabase Storage, with a local-disk fallback) ────────────
# Render's disk is ephemeral: a file written to uploads/ disappears at the next
# deploy or restart. Player photos, team logos, org logos and the event banner
# all used to be written there, so every one of them was silently lost on a
# hosted deployment. They now go to a public Supabase Storage bucket, keyed by
# auction so purging one auction's photos never touches another's.
#
# The fallback to local disk keeps `python app.py` on a laptop working exactly
# as before, with no Supabase account required — the auction still runs fully
# offline if SUPABASE_URL/SUPABASE_SERVICE_KEY are unset.

SUPABASE_URL = (os.environ.get('SUPABASE_URL') or '').rstrip('/')
SUPABASE_SERVICE_KEY = os.environ.get('SUPABASE_SERVICE_KEY') or ''
SUPABASE_BUCKET = os.environ.get('SUPABASE_BUCKET') or 'auction-media'
USE_SUPABASE_STORAGE = bool(SUPABASE_URL and SUPABASE_SERVICE_KEY)
# Render sets RENDER=true. There, uploads/ is wiped by every deploy and
# restart, so a file saved to local disk is a file about to be lost.
EPHEMERAL_DISK = bool(os.environ.get('RENDER'))
if EPHEMERAL_DISK and not USE_SUPABASE_STORAGE:
    print('[storage] WARNING: SUPABASE_URL / SUPABASE_SERVICE_KEY are not set. Photos and logos '
          'are saved to the server disk and will be lost at the next deploy.', flush=True)

# The last Supabase upload failure in this process, shown to the organiser
# on the dashboard so a misconfigured key is found before the event, not by
# photos vanishing after a redeploy.
_STORAGE_LAST_ERROR = {'message': '', 'at': None}
# The last upload self-test in this process (see storage_selftest).
_SELFTEST = {'at': 0, 'error': ''}

_MEDIA_CONTENT_TYPES = {
    'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'png': 'image/png',
    'webp': 'image/webp', 'gif': 'image/gif', 'heic': 'image/heic',
}


def _storage_headers(content_type):
    return {
        'Authorization': 'Bearer %s' % SUPABASE_SERVICE_KEY,
        'apikey': SUPABASE_SERVICE_KEY,
        'Content-Type': content_type,
        'x-upsert': 'true',
    }


def storage_put(path, data, ext):
    """Upload bytes to the bucket and return the public URL. Raises on
    failure — callers fall back to local disk rather than silently losing
    the file."""
    content_type = _MEDIA_CONTENT_TYPES.get(ext.lower(), 'application/octet-stream')
    url = '%s/storage/v1/object/%s/%s' % (SUPABASE_URL, SUPABASE_BUCKET, path)
    req = _ureq.Request(url, data=data, method='POST', headers=_storage_headers(content_type))
    last_exc = None
    for attempt in range(2):   # urllib has no built-in retry
        try:
            with _ureq.urlopen(req, timeout=20):
                pass
            _STORAGE_LAST_ERROR.update(message='', at=None)
            # Cache-bust: a stable path plus CDN caching would otherwise keep
            # serving the old image after a re-upload.
            return '%s/storage/v1/object/public/%s/%s?v=%s' % (
                SUPABASE_URL, SUPABASE_BUCKET, path, uuid.uuid4().hex[:8])
        except _uerr.HTTPError as exc:
            # Supabase explains itself in the body ("Bucket not found",
            # "Invalid Compact JWS", a row-level security refusal...).
            try:
                detail = exc.read().decode('utf-8', 'replace')[:200]
            except Exception:
                detail = ''
            last_exc = RuntimeError('HTTP %s %s' % (exc.code, detail or exc.reason))
        except Exception as exc:
            last_exc = exc
    raise last_exc


# ─── Two copies of every file ───────────────────────────────────────────────
# Each photo and logo is written to this server's disk AND to Supabase
# Storage, and stored in the database as one URL, /media/<path>, that serves
# whichever copy exists:
#   - the server's own copy when it has one: fastest, and the event keeps
#     running if Supabase is slow or down;
#   - otherwise Supabase's copy, fetched once and kept on the server again.
# Render wipes the disk at every deploy, so Supabase is the copy that lasts;
# the disk copy covers Supabase failing during an event. A file Supabase did
# not accept stays on the disk and is uploaded again by sync_media().

MEDIA_DIR = os.path.join(UPLOAD_FOLDER, 'media')
_BACKED_DIR = os.path.join(UPLOAD_FOLDER, 'media-backed')   # empty marker per file in Supabase


def _media_local(path):
    from werkzeug.utils import safe_join
    return safe_join(MEDIA_DIR, path)


def _media_write(path, data):
    local = _media_local(path)
    os.makedirs(os.path.dirname(local), exist_ok=True)
    # Written aside and moved into place in one step: after a restart several
    # screens and the background sync restore the same photo at once, and a
    # request must never serve a file still being written (browsers keep a
    # photo for a day, so a half-written one stayed broken).
    tmp = '%s.%s.part' % (local, uuid.uuid4().hex[:8])
    with open(tmp, 'wb') as fh:
        fh.write(data)
    os.replace(tmp, local)


def _media_mark_backed(path):
    from werkzeug.utils import safe_join
    marker = safe_join(_BACKED_DIR, path)
    os.makedirs(os.path.dirname(marker), exist_ok=True)
    open(marker, 'wb').close()


def _media_is_backed(path):
    from werkzeug.utils import safe_join
    marker = safe_join(_BACKED_DIR, path)
    return bool(marker) and os.path.exists(marker)


def media_backup(path, data, ext):
    """Copy a file to Supabase. False when not configured or refused; the
    reason is kept for the dashboard."""
    if not USE_SUPABASE_STORAGE:
        return False
    import time
    try:
        storage_put(path, data, ext)
        _media_mark_backed(path)
        # A real upload is the best self-test: record its outcome both ways.
        _SELFTEST.update(at=time.time(), error='')
        _STORAGE_LAST_ERROR.update(message='', at=None)
        return True
    except Exception as exc:
        print('[storage] Supabase copy failed, kept on this server only: %s' % exc, flush=True)
        _STORAGE_LAST_ERROR.update(message=str(exc)[:240], at=str(datetime.datetime.now()))
        _SELFTEST.update(at=time.time(), error=str(exc)[:240])
        return False


def storage_get(path):
    """Supabase's copy of a file, or None."""
    if not USE_SUPABASE_STORAGE:
        return None
    url = '%s/storage/v1/object/public/%s/%s' % (SUPABASE_URL, SUPABASE_BUCKET, path)
    try:
        with _ureq.urlopen(_ureq.Request(url, headers={'User-Agent': 'auction'}), timeout=15) as resp:
            return resp.read()
    except Exception:
        return None


def media_restore(path):
    """Bring a file back onto this server's disk from Supabase. True when the
    server has it afterwards."""
    local = _media_local(path)
    if local and os.path.isfile(local):
        return True
    data = storage_get(path)
    if not data:
        return False
    _media_write(path, data)
    _media_mark_backed(path)
    return True


def media_path(url):
    """The storage path inside a /media URL, or None for any other URL."""
    if not url or not url.startswith('/media/'):
        return None
    return url[len('/media/'):].split('?', 1)[0] or None


def media_lost(urls):
    """The URLs whose file is gone from both copies: an old /uploads file the
    disk lost, or a /media file Supabase does not have either. A file only
    this server lost is brought back from Supabase on the way, several at a
    time, so a pool of a hundred photos after a deploy takes seconds."""
    from concurrent.futures import ThreadPoolExecutor
    urls = [u for u in dict.fromkeys(urls) if u]
    lost = {u for u in urls if u.startswith('/uploads/')
            and not os.path.exists(os.path.join(UPLOAD_FOLDER, os.path.basename(u)))}
    media = [u for u in urls if media_path(u)]
    if media:
        with ThreadPoolExecutor(max_workers=8) as pool:
            for url, ok in zip(media, pool.map(lambda u: media_restore(media_path(u)), media)):
                if not ok:
                    lost.add(url)
    return lost


# Per auction: whether a sync is running and what the last one found.
_MEDIA_SYNC = {}
_MEDIA_SYNC_LOCK = threading.Lock()


def auction_media_urls(conn):
    urls = [r['photo_url'] for r in conn.execute('SELECT photo_url FROM players').fetchall()]
    urls += [r['logo_url'] for r in conn.execute('SELECT logo_url FROM teams').fetchall()]
    urls += [r['value'] for r in conn.execute(
        "SELECT value FROM config WHERE key IN ('org_logo', 'sponsor_logo', 'event_banner')").fetchall()]
    return [u for u in urls if u]


def sync_media(auction_id):
    """Make both copies whole for one auction: download what this server's
    disk lost from Supabase, upload what Supabase is missing from the disk.
    Runs in the background; the dashboard starts it and reads the result."""
    with _MEDIA_SYNC_LOCK:
        state = _MEDIA_SYNC.setdefault(str(auction_id), {'running': False, 'lost': 0, 'unbacked': 0, 'at': 0})
        if state['running']:
            return
        state['running'] = True
    lost = unbacked = 0
    try:
        conn = open_auction_conn(auction_id)
        urls = auction_media_urls(conn)
        conn.close()
        gone = media_lost(urls)
        lost = len(gone)
        for url in urls:
            path = media_path(url)
            if not path or url in gone:
                continue
            if not _media_is_backed(path):
                with open(_media_local(path), 'rb') as fh:
                    data = fh.read()
                if not media_backup(path, data, path.rsplit('.', 1)[-1]):
                    unbacked += 1
    except Exception as exc:
        print('[storage] sync for auction %s failed: %s' % (auction_id, exc), flush=True)
    finally:
        with _MEDIA_SYNC_LOCK:
            state.update(running=False, lost=lost, unbacked=unbacked, at=__import__('time').time())


def sync_media_async(auction_id, min_gap=60):
    """Start sync_media unless one ran in the last `min_gap` seconds."""
    state = _MEDIA_SYNC.get(str(auction_id)) or {}
    if state.get('running') or __import__('time').time() - state.get('at', 0) < min_gap:
        return
    threading.Thread(target=sync_media, args=(auction_id,), daemon=True).start()


def storage_selftest(max_age=600):
    """Upload a tiny file to Supabase and report the failure, or ''. Each
    server process runs it for itself (at most every `max_age` seconds), so
    the dashboard shows the real reason whichever process answers, rather
    than an error only the process that hit it remembers."""
    import time
    if not USE_SUPABASE_STORAGE:
        return ''
    if time.time() - _SELFTEST['at'] < max_age:
        return _SELFTEST['error']
    try:
        storage_put('_healthcheck/process-%s.txt' % os.getpid(), b'ok', 'txt')
        error = ''
    except Exception as exc:
        error = str(exc)[:240]
    _SELFTEST.update(at=time.time(), error=error)
    return error


def storage_problem(conn=None):
    """What the organiser must fix so photos and logos are kept, or ''."""
    failure = storage_selftest()
    if failure:
        return ('Supabase refuses uploads (%s), so photos and logos are kept only on the server, '
                'and Render wipes it at every deploy or restart. In Render > Environment, check '
                'SUPABASE_URL, SUPABASE_SERVICE_KEY (the service_role key) and SUPABASE_BUCKET ("%s"), '
                'then redeploy.' % (failure, SUPABASE_BUCKET))
    if EPHEMERAL_DISK and not USE_SUPABASE_STORAGE:
        return ('Photos and logos are saved only on the server\'s disk, which Render wipes on every '
                'deploy. In Render > Environment, set SUPABASE_URL and SUPABASE_SERVICE_KEY so a second '
                'copy goes to Supabase, then redeploy.')
    if _STORAGE_LAST_ERROR['message']:
        return ('Supabase did not accept a copy (%s). Those files are only on the server, and Render '
                'wipes it at the next deploy. In Render > Environment, check SUPABASE_SERVICE_KEY is the '
                'service_role key and SUPABASE_BUCKET is "%s", then redeploy; the copies are retried '
                'whenever the dashboard opens.' % (_STORAGE_LAST_ERROR['message'], SUPABASE_BUCKET))
    return ''


def storage_object_path(url):
    """The bucket-relative path inside one of our own /media URLs or public
    storage URLs, or None. Used to delete exactly the files a purge should remove, rather than
    trusting Storage's list endpoint — which was found to lag noticeably
    behind a write (a file fetched fine by direct URL immediately after
    upload, yet did not appear in list for the same prefix), making list-then-
    delete an unreliable way to find what a purge should remove.
    """
    if media_path(url):
        return media_path(url)
    marker = '/storage/v1/object/public/%s/' % SUPABASE_BUCKET
    if not url or not SUPABASE_URL or SUPABASE_URL not in url or marker not in url:
        return None
    path = url.split(marker, 1)[1]
    return path.split('?', 1)[0] or None


def storage_delete_paths(paths):
    """Delete exact object paths. Best-effort: failure is logged, not raised,
    since the caller still marks the auction purged either way — an orphaned
    object costs storage space, not correctness."""
    paths = [p for p in dict.fromkeys(paths) if p]   # de-dupe, keep order
    if not paths or not USE_SUPABASE_STORAGE:
        return
    try:
        del_url = '%s/storage/v1/object/%s' % (SUPABASE_URL, SUPABASE_BUCKET)
        req = _ureq.Request(del_url, data=json.dumps({'prefixes': paths}).encode(),
                            method='DELETE', headers=_storage_headers('application/json'))
        with _ureq.urlopen(req, timeout=20):
            pass
    except Exception as exc:
        print('[storage] could not delete %d object(s): %s' % (len(paths), exc), flush=True)


def save_media(auction_id, kind, key, data, ext):
    """Store one file on this server's disk and in Supabase Storage, and
    return its /media URL for the database (see "Two copies" above).

    kind is a folder under the auction (players, logos, banner); key names the
    file within it. A unique suffix makes each upload a new file, so a
    replaced photo never shows a cached old one.
    """
    ext = (ext or 'jpg').lower().lstrip('.')
    path = '%s/%s/%s-%s.%s' % (auction_id, kind, key, uuid.uuid4().hex[:8], ext)
    _media_write(path, data)
    media_backup(path, data, ext)
    return '/media/' + path


# ─── Google Drive photo links ────────────────────────────────────────────────
# A Google Form file-upload question stores its answer as a Drive link, e.g.
# https://drive.google.com/open?id=FILE_ID. That URL serves an HTML page, not
# an image, so <img src="..."> renders nothing — which is why photos imported
# from a Forms response sheet never appear on the roster or the stage.
#
# The fix is to resolve each link to the image bytes once, at import time, and
# save them under uploads/. The auction then runs entirely off local files: no
# Drive dependency, no network dependency, and no per-image latency during the
# event itself.
#
# This works only for files whose sharing is "Anyone with the link can view".
# Google Forms uploads are private to the form owner by default, so the
# response folder in Drive must be shared before importing.

_DRIVE_ID_PATTERNS = [
    r'/file/d/([A-Za-z0-9_-]{10,})',      # .../file/d/ID/view
    r'[?&]id=([A-Za-z0-9_-]{10,})',       # /open?id=ID, /uc?id=ID, /thumbnail?id=ID
    r'/d/([A-Za-z0-9_-]{10,})',           # lh3.googleusercontent.com/d/ID
]

# Content types we accept back. Anything else (usually text/html — a sign-in
# page, a permission error, or the large-file virus-scan interstitial) means
# the link did not resolve to an image and the next candidate URL is tried.
_DRIVE_IMG_EXT = {
    'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png',
    'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic',
}

_DRIVE_MAX_BYTES = 12 * 1024 * 1024


def drive_file_id(url):
    """The Drive file id inside a share link, or None if this is not one."""
    if not url:
        return None
    if 'drive.google.com' not in url and 'googleusercontent.com' not in url:
        return None
    for pattern in _DRIVE_ID_PATTERNS:
        match = re.search(pattern, url)
        if match:
            return match.group(1)
    return None


def drive_direct_url(url):
    """A Drive share link rewritten to a URL a browser can put in <img src>.

    Used when the file cannot be copied into uploads/ — on a host with an
    ephemeral disk, for instance. The image then loads straight from Google,
    which needs the file to stay shared and the venue to have internet, so a
    local copy is still preferred where storage exists."""
    file_id = drive_file_id(url)
    if not file_id:
        return None
    if 'googleusercontent.com' in url:
        return url
    return 'https://lh3.googleusercontent.com/d/%s=w1400' % file_id


def pdf_first_image(data):
    """The largest picture on the first page of a PDF, as (bytes, ext), or
    None when the data is not a PDF or holds no picture. A photo stored as
    JPEG is used as it is; any other encoding is saved as PNG."""
    if not data or not data[:5] == b'%PDF-':
        return None
    try:
        from pypdf import PdfReader
        page = PdfReader(io.BytesIO(data)).pages[0]
        best = max(page.images, key=lambda im: len(im.data), default=None)
        if best is None:
            return None
        ext = best.name.rsplit('.', 1)[-1].lower() if '.' in best.name else ''
        if ext in ('jpg', 'jpeg', 'png'):
            return best.data, 'jpg' if ext == 'jpeg' else ext
        out = io.BytesIO()
        best.image.save(out, 'PNG')
        return out.getvalue(), 'png'
    except Exception as exc:
        print('[drive-photos] could not read a picture from a PDF: %s' % exc, flush=True)
        return None


def download_drive_photo(url, auction_id, player_id):
    """Save a Drive-hosted photo into uploads/ and return its local /uploads
    path. Returns None when the link is not a Drive link, the file is not
    shared, or it is not an image — the caller then keeps the original URL."""
    file_id = drive_file_id(url)
    if not file_id:
        return None

    # Three endpoints, in order of image quality. The first serves the original
    # file; the other two serve Drive's own rendered copies, which still work
    # for some files the direct download refuses.
    candidates = [
        'https://drive.google.com/uc?export=download&id=%s' % file_id,
        'https://lh3.googleusercontent.com/d/%s=w1400' % file_id,
        'https://drive.google.com/thumbnail?id=%s&sz=w1400' % file_id,
    ]
    for source in candidates:
        try:
            req = _ureq.Request(source, headers={'User-Agent': 'Mozilla/5.0'})
            with _ureq.urlopen(req, timeout=25) as resp:
                # A Google sign-in page means the file is not shared publicly;
                # the other endpoints would ask for the same sign-in.
                if 'accounts.google.com' in (resp.geturl() or ''):
                    return None
                ctype = (resp.headers.get('Content-Type') or '').split(';')[0].strip().lower()
                # Drive serves a PDF as application/pdf or as a plain download.
                maybe_pdf = ctype in ('application/pdf', 'application/octet-stream')
                if ctype not in _DRIVE_IMG_EXT and not maybe_pdf:
                    continue
                data = resp.read(_DRIVE_MAX_BYTES)
            if not data:
                continue
            if ctype in _DRIVE_IMG_EXT:
                ext = _DRIVE_IMG_EXT[ctype]
            else:
                # Some players upload their photo saved as a PDF: use the
                # picture inside it.
                found = pdf_first_image(data)
                if not found:
                    continue
                data, ext = found
            return save_media(auction_id, 'players', 'p%s_%s' % (player_id, file_id[:12]), data, ext)
        except Exception:
            continue
    return None


def _hydrate_drive_photos(auction_id):
    """Replace every Drive link in players.photo_url with a stored file.

    Runs on its own connection in a background thread, so a 70-player import
    returns immediately instead of waiting on 70 downloads. Photos appear on
    the roster as each one lands. The auction id is passed in by the caller,
    never read from flask g — the request context is gone by the time this runs.
    """
    placeholder = '%s' if USE_PG else '?'
    try:
        conn = open_auction_conn(auction_id)
        cur = conn.cursor()
        cur.execute("SELECT id, photo_url FROM players "
                    "WHERE photo_url LIKE '%drive.google.com%' "
                    "   OR photo_url LIKE '%googleusercontent.com%'")
        rows = [dict(r) for r in cur.fetchall()]

        done = linked = failed = 0
        for row in rows:
            local = download_drive_photo(row['photo_url'], auction_id, row['id'])
            # Each update applies only while the player still has the link
            # that was downloaded: a photo the admin uploaded meanwhile wins.
            if local:
                cur.execute('UPDATE players SET photo_url=' + placeholder +
                            ' WHERE id=' + placeholder + ' AND photo_url=' + placeholder,
                            (local, row['id'], row['photo_url']))
                conn.commit()
                shared_reads_changed()   # screens show it now
                done += 1
            else:
                # Could not store the bytes. Rewrite the link to a form the
                # browser can render, so the photo still shows as long as the
                # file is shared. Counted as a fallback, not a success.
                direct = drive_direct_url(row['photo_url'])
                if direct and direct != row['photo_url']:
                    cur.execute('UPDATE players SET photo_url=' + placeholder +
                                ' WHERE id=' + placeholder + ' AND photo_url=' + placeholder,
                                (direct, row['id'], row['photo_url']))
                    conn.commit()
                    shared_reads_changed()
                    linked += 1
                else:
                    failed += 1
        conn.close()
        if rows:
            print('[drive-photos] auction %s: %d saved, %d linked directly, %d failed '
                  '(a failure usually means the Drive folder is not shared with '
                  '"Anyone with the link")' % (auction_id, done, linked, failed))
        _set_hydrate_state(auction_id, running=False, done=done, linked=linked,
                           failed=failed, total=len(rows))
    except Exception as exc:
        _set_hydrate_state(auction_id, running=False, error=str(exc))
        print('[drive-photos] auction %s failed: %s' % (auction_id, exc))


# Progress is tracked per auction: two admins setting up two auctions at once
# must not see each other's import running.
_DRIVE_HYDRATE_STATE = {}
_DRIVE_HYDRATE_LOCK = threading.Lock()

def _blank_hydrate_state():
    return {'running': False, 'done': 0, 'linked': 0, 'failed': 0, 'total': 0, 'error': ''}

def _set_hydrate_state(auction_id, **fields):
    with _DRIVE_HYDRATE_LOCK:
        state = _DRIVE_HYDRATE_STATE.setdefault(str(auction_id), _blank_hydrate_state())
        state.update(fields)

def get_hydrate_state(auction_id):
    with _DRIVE_HYDRATE_LOCK:
        return dict(_DRIVE_HYDRATE_STATE.get(str(auction_id), _blank_hydrate_state()))


def hydrate_drive_photos_async(auction_id):
    """Kick off the download pass for one auction unless it is already running."""
    if get_hydrate_state(auction_id).get('running'):
        return
    _set_hydrate_state(auction_id, **dict(_blank_hydrate_state(), running=True))
    threading.Thread(target=_hydrate_drive_photos, args=(auction_id,), daemon=True).start()

# Cache-busting version for front-end assets. Uses the newest mtime of the JSX
# bundles so every deploy serves a fresh URL and browsers never run stale JS
# (e.g. an old "Start Over" without the wipe-password prompt).
def _asset_version():
    base = os.path.dirname(os.path.abspath(__file__))
    latest = 0.0
    for rel in ('static/app.jsx', 'static/team_app.jsx', 'static/auction_display.js', 'static/auction_display.css',
                'static/bidding.js', 'static/player_details.js'):
        try:
            latest = max(latest, os.path.getmtime(os.path.join(base, rel)))
        except OSError:
            pass
    return str(int(latest))

@app.context_processor
def inject_asset_version():
    # auction_pin: the auction a page was opened for (static/auction_guard.js).
    return {'asset_v': _asset_version(), 'auction_pin': g.get('auction_id') or '',
            'brand': brand_for_auction(g.get('auction'))}

# ── PostgreSQL connection pool ──
# Reuse warm connections instead of opening a fresh one per request (a fresh
# connect to the remote database costs ~0.5s).
#
# psycopg2's ThreadedConnectionPool did neither job well here. It keeps only
# `minconn` idle connections and closes the rest when they are returned, so
# with minconn=1 nearly every request opened a new connection; and when all
# are in use it fails at once instead of waiting. During the live auction a
# burst of polling screens hit "connection pool exhausted" and putting a
# player on the block failed.
#
# This pool keeps up to PG_POOL_SIZE connections open for reuse, and a request
# that finds them all busy waits for one. The size stays under the 15 clients
# Supabase's session-mode pooler allows on its smallest plan, leaving room for
# the background jobs, which open their own connections.
PG_POOL_SIZE = 12
PG_POOL_WAIT_SECONDS = 30


class _BlockingPool:
    def __init__(self, size, connect):
        self._connect = connect
        self._idle = []
        self._lock = threading.Lock()
        self._slots = threading.BoundedSemaphore(size)

    def getconn(self):
        import psycopg2.pool
        if not self._slots.acquire(timeout=PG_POOL_WAIT_SECONDS):
            raise psycopg2.pool.PoolError('database busy: no connection free for %ds' % PG_POOL_WAIT_SECONDS)
        try:
            with self._lock:
                raw = self._idle.pop() if self._idle else None
            if raw is None or raw.closed:
                raw = self._connect()
            return raw
        except Exception:
            self._slots.release()
            raise

    def putconn(self, raw, close=False):
        """Return a connection. Never raises: its slot is always given back."""
        try:
            import psycopg2.extensions as ext
            if not close and not raw.closed:
                status = raw.info.transaction_status
                if status == ext.TRANSACTION_STATUS_UNKNOWN:
                    close = True                       # the server went away
                elif status != ext.TRANSACTION_STATUS_IDLE:
                    raw.rollback()
            if close or raw.closed:
                try: raw.close()
                except Exception: pass
            else:
                with self._lock:
                    self._idle.append(raw)
        except Exception:
            try: raw.close()
            except Exception: pass
        finally:
            self._slots.release()


_pg_pool = None
_pg_pool_lock = threading.Lock()
def _get_pg_pool():
    global _pg_pool
    with _pg_pool_lock:
        if _pg_pool is None:
            import psycopg2
            _pg_pool = _BlockingPool(PG_POOL_SIZE, lambda: psycopg2.connect(DATABASE_URL))
    return _pg_pool


def _pg_checkout(prepare):
    """A pooled connection with `prepare(raw)` run on it. A connection the
    server dropped while it sat idle fails there; it is discarded and a fresh
    one used, rather than failing the request."""
    import psycopg2
    pool = _get_pg_pool()
    raw = pool.getconn()
    try:
        prepare(raw)
        return raw
    except (psycopg2.OperationalError, psycopg2.InterfaceError):
        pool.putconn(raw, close=True)
    raw = pool.getconn()
    try:
        prepare(raw)
        return raw
    except Exception:
        pool.putconn(raw, close=True)
        raise

class _PGOwnedConn(_PGConn):
    """A PostgreSQL connection this caller owns outright, rather than one
    borrowed from the request pool. Background threads and the purge sweep use
    these, so close() must really close instead of being the pool's no-op."""
    def close(self):
        try: self._r.close()
        except Exception: pass
        self._closed = True


def _pg_scope(raw, auction_id):
    """Point a raw PostgreSQL connection at one auction's schema.

    Issued unconditionally on every checkout and never cached: close_db()
    rolls back before returning a connection to the pool, and a SET inside
    that transaction is rolled back with it, so a cached "already scoped" flag
    would drift out of step with reality and read the wrong auction.

    The search path deliberately omits public, so auction code that reaches
    for the registry fails loudly instead of succeeding quietly.
    """
    cur = raw.cursor()
    cur.execute('SET search_path TO %s' % auction_schema(auction_id))
    cur.close()


def open_auction_conn(auction_id):
    """A standalone connection scoped to one auction, owned by the caller.

    Used by background threads and by work that runs after a route has already
    closed g.db — 50 routes call conn.close() mid-request, which on SQLite
    really closes the connection, so g.db cannot be reused afterwards.
    """
    if USE_PG:
        import psycopg2
        raw = psycopg2.connect(DATABASE_URL)
        _pg_scope(raw, auction_id)
        conn = _PGOwnedConn(raw)
    else:
        conn = sqlite3.connect(auction_db_path(auction_id), timeout=20, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute('PRAGMA foreign_keys = ON')
    upgrade_auction_schema(conn, auction_id)
    return conn


def open_registry_conn():
    """A standalone registry connection, owned by the caller."""
    if USE_PG:
        import psycopg2
        raw = psycopg2.connect(DATABASE_URL)
        cur = raw.cursor()
        cur.execute('SET search_path TO public')
        cur.close()
        return _PGOwnedConn(raw)
    conn = sqlite3.connect(REGISTRY_DB, timeout=20, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def get_registry_db():
    """The registry connection for this request. Kept in its own slot so it can
    never be confused with, or closed by, the auction connection."""
    if 'registry_db' not in g:
        if USE_PG:
            def to_public(raw):
                cur = raw.cursor()
                cur.execute('SET search_path TO public')
                cur.close()
            raw = _pg_checkout(to_public)
            g.registry_db = (_PGConn(raw), raw)
        else:
            conn = sqlite3.connect(REGISTRY_DB, timeout=20, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            g.registry_db = (conn, None)
    return g.registry_db[0]


def get_db():
    """The auction connection for this request, already scoped to g.auction_id.

    The guard below is the most important line in the multi-auction change: it
    turns "silently read the wrong auction" into a stack trace.
    """
    auction_id = getattr(g, 'auction_id', None)
    if not auction_id:
        raise RuntimeError('unscoped database access: no auction bound to this request')
    if 'db' not in g:
        if USE_PG:
            raw = _pg_checkout(lambda r: _pg_scope(r, auction_id))
            g.db = _PGConn(raw)
        else:
            g.db = sqlite3.connect(auction_db_path(auction_id), timeout=20, check_same_thread=False)
            g.db.row_factory = sqlite3.Row
            g.db.execute("PRAGMA foreign_keys = ON")
        upgrade_auction_schema(g.db, auction_id)
        if has_request_context() and request.endpoint in TAKES_TURNS:
            wait_turn(g.db, auction_id)
    return g.db


def wait_turn(conn, auction_id):
    """Hold this auction's turn until the request commits or ends (see
    TAKES_TURNS)."""
    try:
        if USE_PG:
            # A transaction lock: released by the commit, or by the rollback
            # every request ends with, so it can never be left held.
            conn.execute("SET LOCAL lock_timeout = '20s'")
            conn.execute('SELECT pg_advisory_xact_lock(?, ?)', (_TURN_LOCK_SPACE, int(auction_id)))
        else:
            if conn.in_transaction:
                conn.commit()
            conn.execute('BEGIN IMMEDIATE')   # waits up to the connection's 20s timeout
    except Exception as exc:
        # Waited 20s: something is holding the auction far longer than any
        # change takes. Nothing was changed; the screen can simply try again.
        if not USE_PG and 'locked' not in str(exc):
            raise
        if USE_PG and getattr(exc, 'pgcode', None) != '55P03':   # lock_not_available
            raise
        conn.rollback()
        abort(app.response_class(json.dumps({
            'error': 'busy',
            'message': 'Another change to this auction is still being saved. Try again in a moment.'}),
            status=503, mimetype='application/json'))
    # The auction may have ended while this waited for its turn.
    row = auction_row(auction_id)
    release_registry_db()
    if row is not None:
        g.auction = dict(row)
        if g.auction['status'] in ('ended', 'purged') and request.endpoint in MUTATING_ENDPOINTS:
            abort(app.response_class(json.dumps({
                'error': 'auction_ended',
                'message': 'This auction has ended and is read-only. Reopen it to make changes.'}),
                status=403, mimetype='application/json'))


def _pg_return(raw):
    """Give a pooled auction connection back. The transaction is always ended
    first, so a connection is never handed back "idle in transaction" (which
    would hold locks and stall the next request), and the search path reset,
    so it never carries one auction's scope into the next use."""
    try: raw.rollback()
    except Exception: pass
    try:
        cur = raw.cursor(); cur.execute('SET search_path TO public'); cur.close()
        raw.commit()
    except Exception: pass
    _get_pg_pool().putconn(raw)


@contextlib.contextmanager
def auction_conn(auction_id):
    """A pooled connection to one auction, for work that is not tied to a
    request's own connection (the live snapshot, which a stream builds after
    its request has ended), returned as soon as the work is done."""
    if USE_PG:
        raw = _pg_checkout(lambda r: _pg_scope(r, auction_id))
        try:
            conn = _PGConn(raw)
            upgrade_auction_schema(conn, auction_id)
            yield conn
        finally:
            _pg_return(raw)
    else:
        conn = open_auction_conn(auction_id)
        try:
            yield conn
        finally:
            conn.close()


def release_registry_db():
    """Give the request's registry connection back before the request ends."""
    reg = g.pop('registry_db', None)
    if reg is None:
        return
    conn, raw = reg
    if USE_PG:
        try: raw.rollback()
        except Exception: pass
        _get_pg_pool().putconn(raw)
    else:
        try: conn.close()
        except Exception: pass


@app.teardown_appcontext
def close_db(exception=None):
    release_registry_db()

    db = g.pop('db', None)
    if db is None:
        return
    if USE_PG:
        _pg_return(db._r)
    else:
        if exception:
            try: db.rollback()
            except Exception: pass
        try: db.close()
        except Exception: pass


# ─── Registry schema ─────────────────────────────────────────────────────────

def init_registry():
    """Create the auctions table. This is the only schema built at import time;
    per-auction tables are created when an auction is created, because under
    gunicorn every worker runs import-time initialisation."""
    conn = open_registry_conn()
    c = conn.cursor()
    if USE_PG:
        c.execute("""CREATE TABLE IF NOT EXISTS public.auctions (
            id SERIAL PRIMARY KEY, name TEXT NOT NULL, slug TEXT,
            login_id TEXT, password_hash TEXT,
            status TEXT NOT NULL DEFAULT 'setup',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            ended_at TIMESTAMP, purge_after TIMESTAMP,
            logo_url TEXT, sheet_url TEXT, report_json TEXT)""")
    else:
        c.execute("""CREATE TABLE IF NOT EXISTS auctions (
            id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, slug TEXT,
            login_id TEXT, password_hash TEXT,
            status TEXT NOT NULL DEFAULT 'setup',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            ended_at TIMESTAMP, purge_after TIMESTAMP,
            logo_url TEXT, sheet_url TEXT, report_json TEXT)""")
    # Any number of auctions may be live at once, each followed through its
    # own event link (event_token). Until then only one could be, which this
    # index enforced.
    c.execute('DROP INDEX IF EXISTS %sux_auctions_one_live' % ('public.' if USE_PG else ''))

    # The client an auction was sold to (accounts.id); empty for the owner's
    # and the agency's own auctions.
    if USE_PG:
        c.execute('ALTER TABLE public.auctions ADD COLUMN IF NOT EXISTS client_id INTEGER')
    elif 'client_id' not in [r[1] for r in c.execute('PRAGMA table_info(auctions)').fetchall()]:
        c.execute('ALTER TABLE auctions ADD COLUMN client_id INTEGER')

    # Who may sign in besides the owner: the agency's staff ('partner') and
    # its clients ('client'), plus what each client has paid, and a record of
    # every change made from the admin console.
    key = 'SERIAL PRIMARY KEY' if USE_PG else 'INTEGER PRIMARY KEY AUTOINCREMENT'
    pre = 'public.' if USE_PG else ''
    c.execute("""CREATE TABLE IF NOT EXISTS %saccounts (
        id %s, kind TEXT NOT NULL, name TEXT NOT NULL,
        login_id TEXT, password_hash TEXT,
        contact TEXT, phone TEXT, email TEXT, notes TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        valid_until TEXT, auction_limit INTEGER DEFAULT 1, retention_days INTEGER DEFAULT 10,
        session_version INTEGER NOT NULL DEFAULT 1,
        created_by TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        last_login_at TIMESTAMP, is_demo INTEGER NOT NULL DEFAULT 0)""" % (pre, key))
    # Added later: demo logins, and a client's own brand (white-labelling).
    added = (('is_demo', 'INTEGER NOT NULL DEFAULT 0'), ('brand_name', 'TEXT'), ('brand_logo', 'TEXT'),
             ('white_label', 'INTEGER NOT NULL DEFAULT 0'))
    have = None if USE_PG else [r[1] for r in c.execute('PRAGMA table_info(accounts)').fetchall()]
    for col, decl in added:
        if USE_PG:
            c.execute('ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS %s %s' % (col, decl))
        elif col not in have:
            c.execute('ALTER TABLE accounts ADD COLUMN %s %s' % (col, decl))
    # What the console sets for everyone: the training video, and who clients
    # contact for help or more events.
    c.execute('CREATE TABLE IF NOT EXISTS %ssettings (key TEXT PRIMARY KEY, value TEXT)' % pre)
    c.execute("""CREATE TABLE IF NOT EXISTS %spayments (
        id %s, account_id INTEGER NOT NULL, amount INTEGER NOT NULL,
        paid_on TEXT NOT NULL, note TEXT, recorded_by TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)""" % (pre, key))
    c.execute("""CREATE TABLE IF NOT EXISTS %saudit_log (
        id %s, at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        actor TEXT, action TEXT, detail TEXT)""" % (pre, key))
    conn.commit()
    conn.close()


# ─── Per-auction schema ──────────────────────────────────────────────────────

DEFAULT_CONFIG = {
    'event_name': 'Premier Auction 2026', 'common_base_price': '10',
    'min_players_per_team': '10', 'bid_increment': '2.5', 'setup_done': 'false',
}

def _create_auction_tables_sqlite(conn):
    c = conn.cursor()
    c.execute('''CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT)''')
    c.execute('''CREATE TABLE IF NOT EXISTS category_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT, category TEXT NOT NULL,
        base_price REAL DEFAULT 0, min_per_team INTEGER DEFAULT 0, max_per_team INTEGER DEFAULT 99)''')
    c.execute('''CREATE TABLE IF NOT EXISTS teams (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
        total_budget REAL NOT NULL, remaining_budget REAL NOT NULL,
        color TEXT DEFAULT '#3b82f6', logo_url TEXT, pin TEXT)''')
    c.execute('''CREATE TABLE IF NOT EXISTS players (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, category TEXT,
        base_price REAL DEFAULT 0, status TEXT DEFAULT 'unsold', team_id INTEGER,
        sold_price REAL, photo_url TEXT, sold_at TIMESTAMP, attributes TEXT,
        team_role TEXT,
        FOREIGN KEY (team_id) REFERENCES teams (id))''')
    c.execute('''CREATE TABLE IF NOT EXISTS auction_state (key TEXT PRIMARY KEY, value TEXT)''')
    c.execute('''CREATE TABLE IF NOT EXISTS action_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, action_type TEXT NOT NULL,
        player_id INTEGER NOT NULL, player_name TEXT, old_team_id INTEGER, new_team_id INTEGER,
        old_sold_price REAL, new_sold_price REAL, old_status TEXT, new_status TEXT,
        base_price REAL, category TEXT, photo_url TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        batch TEXT)''')
    for k, v in DEFAULT_CONFIG.items():
        c.execute("INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)", (k, v))


def _create_auction_tables_pg(cur, schema):
    cur.execute('CREATE SCHEMA IF NOT EXISTS %s' % schema)
    cur.execute('SET search_path TO %s' % schema)
    cur.execute("CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT)")
    cur.execute("""CREATE TABLE IF NOT EXISTS category_rules (
        id SERIAL PRIMARY KEY, category TEXT NOT NULL,
        base_price DOUBLE PRECISION DEFAULT 0,
        min_per_team INTEGER DEFAULT 0, max_per_team INTEGER DEFAULT 99)""")
    cur.execute("""CREATE TABLE IF NOT EXISTS teams (
        id SERIAL PRIMARY KEY, name TEXT NOT NULL,
        total_budget DOUBLE PRECISION NOT NULL, remaining_budget DOUBLE PRECISION NOT NULL,
        color TEXT DEFAULT '#3b82f6', logo_url TEXT, pin TEXT)""")
    cur.execute("""CREATE TABLE IF NOT EXISTS players (
        id SERIAL PRIMARY KEY, name TEXT NOT NULL, category TEXT,
        base_price DOUBLE PRECISION DEFAULT 0, status TEXT DEFAULT 'unsold',
        team_id INTEGER REFERENCES teams(id), sold_price DOUBLE PRECISION,
        photo_url TEXT, sold_at TIMESTAMP, attributes TEXT, team_role TEXT)""")
    cur.execute("CREATE TABLE IF NOT EXISTS auction_state (key TEXT PRIMARY KEY, value TEXT)")
    cur.execute("""CREATE TABLE IF NOT EXISTS action_history (
        id SERIAL PRIMARY KEY, action_type TEXT NOT NULL, player_id INTEGER NOT NULL,
        player_name TEXT, old_team_id INTEGER, new_team_id INTEGER,
        old_sold_price DOUBLE PRECISION, new_sold_price DOUBLE PRECISION,
        old_status TEXT, new_status TEXT, base_price DOUBLE PRECISION,
        category TEXT, photo_url TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, batch TEXT)""")
    for k, v in DEFAULT_CONFIG.items():
        cur.execute("INSERT INTO config (key, value) VALUES (%s, %s) "
                    "ON CONFLICT (key) DO NOTHING", (k, v))


# Auctions whose tables this process has already brought up to date.
_SCHEMA_CURRENT = set()

def upgrade_auction_schema(conn, auction_id):
    """Add columns introduced after an auction's tables were created.

    Tables are built once, when the auction is created, so an auction made
    before a column existed lacks it. Each step is idempotent; the check runs
    once per auction per process. A failure is logged and retried on the next
    connection rather than failing the request.
    """
    key = str(auction_id)
    if key in _SCHEMA_CURRENT:
        return
    try:
        if USE_PG:
            # A savepoint keeps the connection's search_path (set earlier in
            # this transaction) if the ALTER fails; the lock timeout stops a
            # busy table from stalling the request.
            conn.execute('SAVEPOINT schema_upgrade')
            try:
                conn.execute("SET LOCAL lock_timeout = '3s'")
                conn.execute('ALTER TABLE players ADD COLUMN IF NOT EXISTS team_role TEXT')
                conn.execute('ALTER TABLE teams ADD COLUMN IF NOT EXISTS pin TEXT')
                conn.execute('ALTER TABLE action_history ADD COLUMN IF NOT EXISTS batch TEXT')
                conn.execute('RELEASE SAVEPOINT schema_upgrade')
            except Exception:
                conn.execute('ROLLBACK TO SAVEPOINT schema_upgrade')
                raise
        else:
            cols = [r['name'] for r in conn.execute('PRAGMA table_info(players)').fetchall()]
            if not cols:
                return  # tables not built yet
            if 'team_role' not in cols:
                conn.execute('ALTER TABLE players ADD COLUMN team_role TEXT')
            if 'pin' not in [r['name'] for r in conn.execute('PRAGMA table_info(teams)').fetchall()]:
                conn.execute('ALTER TABLE teams ADD COLUMN pin TEXT')
            if 'batch' not in [r['name'] for r in conn.execute('PRAGMA table_info(action_history)').fetchall()]:
                conn.execute('ALTER TABLE action_history ADD COLUMN batch TEXT')
        conn.commit()
        _SCHEMA_CURRENT.add(key)
    except Exception as exc:
        print('[schema] auction %s upgrade failed: %s' % (auction_id, exc), flush=True)


def create_auction_storage(auction_id):
    """Build one auction's tables. Runs synchronously during auction creation so
    a failure surfaces there rather than halfway through the setup wizard."""
    if USE_PG:
        import psycopg2
        raw = psycopg2.connect(DATABASE_URL)
        cur = raw.cursor()
        _create_auction_tables_pg(cur, auction_schema(auction_id))
        raw.commit()
        raw.close()
    else:
        conn = sqlite3.connect(auction_db_path(auction_id), timeout=20)
        conn.row_factory = sqlite3.Row
        try: conn.execute('PRAGMA journal_mode=WAL')
        except Exception: pass
        _create_auction_tables_sqlite(conn)
        conn.commit()
        conn.close()


def destroy_auction_storage(auction_id):
    """Remove one auction's tables entirely. Used by the retention purge."""
    if USE_PG:
        import psycopg2
        raw = psycopg2.connect(DATABASE_URL)
        cur = raw.cursor()
        cur.execute('DROP SCHEMA IF EXISTS %s CASCADE' % auction_schema(auction_id))
        raw.commit()
        raw.close()
    else:
        for suffix in ('', '-wal', '-shm'):
            try: os.remove(auction_db_path(auction_id) + suffix)
            except OSError: pass


# Build the registry on load. Per-auction tables are created on demand.
init_registry()





# ─── Who may call what ───────────────────────────────────────────────────────
# Every endpoint is classified here, in one place, rather than by scattering
# checks through fifty route bodies. Four levels:
#
#   'public'  no session needed — the audience screens and the login page
#   'viewer'  any signed-in role, including a spectator: read-only data
#   'team'    a team owner or the admin
#   'admin'   the auctioneer only — anything that changes the auction
#
# Spectator login takes no password, so a spectator session must never reach a
# write endpoint. Before this table it could: a spectator could clear the whole
# player pool of the live auction.
ROUTE_POLICY = {
    # Public: the screens an audience opens, and the way in.
    'static': 'public', 'uploaded_file': 'public', 'media_file': 'public', 'log_error': 'public',
    'login_portal': 'public', 'logout': 'public', 'auth_login': 'public',
    'auth_me': 'public',
    'live_view': 'public', 'presentation_view': 'public',
    'cricket_auction_view': 'public', 'roster_view': 'public', 'overlay_view': 'public',
    'card_view': 'public', 'get_card': 'public',
    'cards_view': 'public', 'cards_card_view': 'public', 'get_cards': 'public', 'get_cards_card': 'public',
    'service_worker': 'public',
    'register_view': 'public', 'get_registration': 'public', 'submit_registration': 'public',
    'get_live_data': 'public', 'get_live_state': 'public', 'get_live_stream': 'public',
    # The login page lists the live auction's teams before anyone signs in.
    'get_teams': 'public', 'get_config': 'public',

    # Read-only for anyone signed in.
    'get_players': 'viewer', 'get_stats': 'viewer', 'get_auction_state': 'viewer',
    'auction_status': 'viewer', 'list_presets': 'viewer', 'storage_status': 'admin',
    'report_view': 'viewer', 'final_report': 'viewer', 'export_csv': 'viewer',
    'fetch_drive_photos_status': 'viewer',

    # A team owner's own dashboard.
    'team_dashboard': 'team', 'get_team_data': 'team', 'team_bid': 'team',
    'answer_bid': 'admin', 'record_trade': 'admin',
    'get_team_pins': 'admin', 'renew_team_pin': 'admin',

    # The auctioneer's console: everything that writes.
    'admin_dashboard': 'admin', 'control_view': 'admin',
    'list_auctions': 'admin', 'create_auction': 'admin', 'open_auction': 'admin',
    'delete_auction': 'admin', 'go_live_auction': 'admin', 'end_auction': 'admin',
    'reopen_auction': 'admin',
    # The admin console: the owner and the agency's staff only (require_console).
    'console_view': 'admin', 'list_accounts': 'admin', 'create_account': 'admin',
    'update_account': 'admin', 'reset_account_password': 'admin', 'set_account_status': 'admin',
    'delete_account': 'admin', 'suspend_all_partners': 'admin',
    'list_payments': 'admin', 'add_payment': 'admin', 'delete_payment': 'admin',
    'list_activity': 'admin', 'create_demo': 'admin', 'save_settings': 'admin',
    'set_account_logo': 'admin',
    # The help page: the training video and whom to contact, for anyone
    # running an auction.
    'get_help': 'viewer',
    'save_config': 'admin', 'restart_setup': 'admin', 'reset_auction': 'admin',
    'add_team': 'admin', 'edit_team': 'admin',
    'add_player': 'admin', 'edit_player': 'admin', 'upload_photo': 'admin',
    'delete_player': 'admin', 'analyze_pool': 'admin',
    'import_players': 'admin', 'clear_player_pool': 'admin', 'load_preset': 'admin',
    'load_test_data': 'admin', 'smart_analyze': 'admin',
    'import_from_sheet': 'admin', 'resync_sheet': 'admin', 'apply_sheet_changes': 'admin',
    'set_auction_state': 'admin', 'sell_player': 'admin', 'undo_last_sale': 'admin',
    'edit_player_sale': 'admin', 'pass_player': 'admin', 'revive_player': 'admin',
    'bargain_bin': 'admin', 'set_common_base_price': 'admin', 'save_pricing': 'admin',
    'sheets_sync_all': 'admin', 'fetch_drive_photos': 'admin',
    'upload_banner': 'admin', 'upload_org_logo': 'admin', 'upload_sponsor_logo': 'admin', 'upload_team_logo': 'admin',
}

# Everyone who runs auctions ranks equal to 'admin' for anything scoped to the
# auction they have open — selling, editing, ending it:
#   'admin'       the owner (ADMIN_PASSWORD): everything
#   'partner'     the agency's staff: every client and auction, the console
#   'client'      a customer's own login: only their own auctions
#   'auctioneer'  one auction's own login, bound to it
# What separates them is require_registry(), require_console() and
# require_owner() below, and enforce_account_standing().
_ROLE_RANK = {'viewer': 1, 'team': 2, 'auctioneer': 3, 'client': 3, 'partner': 3, 'admin': 3}
RUNS_AUCTIONS = ('admin', 'partner', 'client', 'auctioneer')


def _assert_every_route_classified():
    """Refuse to start if a route is missing from the table.

    Without this, adding a route and forgetting to classify it would leave it
    silently open. A boot failure is the right way to find that out.
    """
    known = {rule.endpoint for rule in app.url_map.iter_rules()}
    missing = sorted(known - set(ROUTE_POLICY))
    if missing:
        raise RuntimeError(
            'These routes have no entry in ROUTE_POLICY, so it is not defined who '
            'may call them: %s' % ', '.join(missing))


@app.before_request
def enforce_route_policy():
    endpoint = request.endpoint
    if endpoint is None:
        return None
    required = ROUTE_POLICY.get(endpoint)
    if required is None:
        # _assert_every_route_classified stops this at boot; refuse anyway
        # rather than fall open if it is ever reached.
        return jsonify({'error': 'forbidden'}), 403
    if required == 'public':
        return None

    role = session.get('role')
    if not role:
        if request.path.startswith('/api/'):
            return jsonify({'error': 'login_required',
                            'message': 'This browser is not signed in. Sign in as the auctioneer, then try again.'}), 401
        return redirect('/login')

    if _ROLE_RANK.get(role, 0) < _ROLE_RANK[required]:
        if request.path.startswith('/api/'):
            who = {'viewer': 'a spectator', 'team': 'a team owner'}.get(role, role)
            return jsonify({'error': 'forbidden',
                            'message': 'This browser is signed in as %s, not the auctioneer. '
                                       'Sign in as the auctioneer again, then retry.' % who}), 403
        return redirect('/login')

    # A team owner may only open their own dashboard.
    if endpoint in ('team_dashboard', 'get_team_data') and role == 'team':
        requested = request.view_args.get('team_id') if request.view_args else None
        if requested is not None and str(requested) != str(session.get('team_id')):
            return jsonify({'error': 'forbidden'}), 403
    return None

# ─── Binding each request to one auction ─────────────────────────────────────
# Endpoints that work outside any auction: the registry itself, login, static
# files. Everything else needs an auction bound, and get_db() raises if one is
# not — so a route accidentally left off this list fails loudly rather than
# reading whichever auction happens to be around.
AUCTION_FREE_ENDPOINTS = {
    'static', 'uploaded_file', 'media_file', 'log_error', 'login_portal', 'logout',
    'auth_login', 'auth_me',
    # The admin shell hosts the auction chooser, so it must load before any
    # auction is bound.
    'admin_dashboard',
    'list_auctions', 'create_auction', 'open_auction', 'delete_auction',
    'list_presets',
    'console_view', 'list_accounts', 'create_account', 'update_account', 'reset_account_password',
    'set_account_status', 'delete_account', 'suspend_all_partners',
    'list_payments', 'add_payment', 'delete_payment', 'list_activity',
    'create_demo', 'save_settings', 'get_help', 'set_account_logo',
    # A cards link names its own auction (bind_cards_link).
    'cards_view', 'cards_card_view', 'get_cards', 'get_cards_card',
    'service_worker',
    # So does a registration link (bind_registration_link).
    'register_view', 'get_registration', 'submit_registration',
}

# Screens and feeds an audience opens with no login. These bind to whichever
# auction is currently live.
PUBLIC_LIVE_ENDPOINTS = {
    'live_view', 'presentation_view', 'cricket_auction_view', 'roster_view', 'overlay_view',
    'card_view', 'get_card',
    'get_live_data', 'get_live_state', 'get_live_stream', 'report_view',
    # The login page lists the live auction's teams before anyone has a session.
    'get_teams', 'get_config',
}

# Endpoints that change auction data. Refused once an auction has ended, so a
# finished event's record cannot be altered by accident.
MUTATING_ENDPOINTS = {
    'save_config', 'restart_setup', 'add_team', 'edit_team', 'add_player',
    'edit_player', 'upload_photo', 'delete_player', 'analyze_pool', 'import_players', 'clear_player_pool',
    'load_preset', 'load_test_data', 'set_auction_state', 'sell_player',
    'undo_last_sale', 'edit_player_sale', 'reset_auction', 'sheets_sync_all',
    'upload_banner', 'upload_org_logo', 'upload_sponsor_logo', 'upload_team_logo', 'fetch_drive_photos',
    'set_common_base_price', 'save_pricing', 'smart_analyze', 'pass_player', 'revive_player',
    'bargain_bin', 'go_live_auction',
    'import_from_sheet', 'resync_sheet', 'apply_sheet_changes', 'renew_team_pin',
    'team_bid', 'answer_bid', 'record_trade',
}

# Changes to one auction take turns. A change reads, decides, then writes: a
# sale checks the team's purse, an undo reads the last action, a pass checks
# the player is still unsold. Two at once (a double tap, the stage and a phone
# both in use) would each decide on what the other is about to change: two
# sales passing one purse check, one undo refunding twice. Each waits for the
# one before it to be saved, then reads. Screens only reading never wait.
# Uploads are left out: they write one row, and hold no turn while a file
# travels to storage.
TAKES_TURNS = (MUTATING_ENDPOINTS | {'end_auction'}) - {
    'upload_photo', 'upload_banner', 'upload_org_logo', 'upload_sponsor_logo',
    'upload_team_logo', 'fetch_drive_photos'}
_TURN_LOCK_SPACE = 0x41554354   # "AUCT": PostgreSQL advisory locks for auctions


def sole_live_auction():
    """The auction live right now, when it is the only one; None when none or
    several are. A screen opened without an event link follows it, as every
    screen did when only one auction could be live."""
    conn = get_registry_db()
    tbl = 'public.auctions' if USE_PG else 'auctions'
    rows = conn.execute("SELECT * FROM %s WHERE status = 'live' LIMIT 2" % tbl).fetchall()
    return rows[0] if len(rows) == 1 else None


# ─── Event links ─────────────────────────────────────────────────────────────
# Each auction's audience screens, stream overlay and team sign-in are opened
# from links that name the auction: ?e=<token> on the page, which the page
# then sends with every request it makes (X-Event, static/auction_guard.js;
# ?e= on its live stream). Several auctions can be live at once, each with
# its own screens. The token is the auction's id signed with the server's
# secret key, so it cannot be guessed, or made for another auction.
_EVENT_LINK = URLSafeSerializer(app.secret_key, salt='event-screens')


def event_token(auction_id):
    return _EVENT_LINK.dumps(int(auction_id))


def event_auction_id(token):
    """The auction an event token names, or None when it is not one."""
    try:
        return int(_EVENT_LINK.loads(token))
    except (BadSignature, TypeError, ValueError):
        return None


def request_event_token():
    return request.args.get('e') or request.headers.get('X-Event') or ''


def auction_row(auction_id):
    conn = get_registry_db()
    tbl = 'public.auctions' if USE_PG else 'auctions'
    return conn.execute('SELECT * FROM %s WHERE id = ?' % tbl, (auction_id,)).fetchone()


@app.before_request
def resolve_auction():
    endpoint = request.endpoint
    if endpoint is None or endpoint in AUCTION_FREE_ENDPOINTS:
        return None

    row = None
    token = request_event_token() if endpoint in PUBLIC_LIVE_ENDPOINTS else ''
    if token:
        # An audience screen opened from its event link follows that event,
        # whatever else this browser is signed in to.
        auction_id = event_auction_id(token)
        row = auction_row(auction_id) if auction_id is not None else None
        if row is None:
            if request.path.startswith('/api/'):
                return jsonify({'error': 'bad_link', 'message': 'This event link is not complete, or the '
                                'event no longer exists. Ask the organiser to send it again.'}), 404
            return redirect('/login')
    elif session.get('auction_id'):
        row = auction_row(session['auction_id'])
        if row is None:
            # The bound auction was deleted or purged out from under the session.
            session.pop('auction_id', None)
    if row is None and endpoint in PUBLIC_LIVE_ENDPOINTS:
        row = sole_live_auction()

    if row is None:
        if request.path.startswith('/api/'):
            if endpoint in PUBLIC_LIVE_ENDPOINTS:
                return jsonify({'error': 'no_auction',
                                'message': 'Open the event link the organiser sent you.'}), 409
            return jsonify({'error': 'no_auction',
                            'message': 'No auction is open. Choose or create one first.'}), 409
        return redirect('/login')

    g.auction = dict(row)
    g.auction_id = g.auction['id']
    # Every request, every screen's poll included, looks its auction up in
    # the registry. Return that connection now, so a request holds one
    # connection while it works rather than two.
    release_registry_db()

    # A page sends the auction it was opened for (static/auction_guard.js).
    # Opening another auction in a second tab moves this browser's session to
    # it: a sale from the first tab would land in the wrong auction, so it is
    # refused instead, and the page reloads.
    pinned = request.headers.get('X-Auction-Id')
    if pinned and pinned != str(g.auction_id):
        return jsonify({'error': 'auction_switched', 'notify': bool(session.get('auction_id')),
                        'message': '"%s" was opened in another tab of this browser, so this page '
                                   'now reloads onto it. Nothing was changed.' % g.auction['name']}), 409

    if g.auction['status'] in ('ended', 'purged') and endpoint in MUTATING_ENDPOINTS:
        return jsonify({'error': 'auction_ended',
                        'message': 'This auction has ended and is read-only. Reopen it to make changes.'}), 403
    if g.auction['status'] == 'purged' and endpoint not in (
            'report_view', 'final_report', 'auction_status', 'reopen_auction'):
        return jsonify({'error': 'auction_purged',
                        'message': 'This auction\'s data has been purged. Only its report remains.'}), 410
    return None


# ─── Shared reads for the polling screens ────────────────────────────────────
# Every open screen polls: team phones ask for /api/live_data every second, the
# stage and spectator views every two seconds, the console every 1.5. One
# /api/live_data reads every player with their sheet details from the database
# (about 75 KB), so a dozen screens pulled gigabytes an hour out of Supabase,
# whose free plan allows 5 GB of egress a month. These answers are the same for
# everyone, so one is built and shared until something changes. Every write
# request clears them the moment it finishes, and so does the app's own
# background work (a photo finishing its download: shared_reads_changed).
# SHARED_READ_SECONDS only bounds how long a change made outside this server
# altogether (an edit straight in the database) takes to show; each rebuild
# reads the whole auction again, so it is not short. Only for views whose
# answer depends on the auction alone: not on the viewer, nor on query
# arguments.
SHARED_READ_SECONDS = 30
_shared_reads = {}
_shared_reads_gen = [0]
_shared_reads_lock = threading.Lock()


_shared_builds = {}   # key -> the lock held while that answer is being built

def _shared(key, build):
    """The shared answer under key, built by build() when there is none, or
    when a write or SHARED_READ_SECONDS has passed since it was built.

    One build at a time per answer: after a sale every open screen asks at
    once, and one database read serves them all. The others wait for it,
    then take what it built."""
    while True:
        started = time.monotonic()
        with _shared_reads_lock:
            gen = _shared_reads_gen[0]
            hit = _shared_reads.get(key)
            if hit and hit[0] == gen and started - hit[1] < SHARED_READ_SECONDS:
                return hit[2]
            building = _shared_builds.setdefault(key, threading.Lock())
        if not building.acquire(blocking=False):
            with building:   # another request is building it: wait, then look again
                pass
            continue
        try:
            value = build()
            if value is not None:
                with _shared_reads_lock:
                    # A write that finished while this was being built may
                    # have been missed by it: keep the answer only if none did.
                    if _shared_reads_gen[0] == gen:
                        _shared_reads[key] = (gen, started, value)
            return value
        finally:
            building.release()


def conditional_json(body, headers=None):
    """A JSON body the browser may keep: with an ETag and "no-cache", each poll
    revalidates, and an unchanged answer is a bodyless 304 rather than the
    same kilobytes again. (A proxy that compresses may weaken the tag to W/.)"""
    etag = '"%s"' % hashlib.sha1(body).hexdigest()[:24]
    sent = [t.strip().replace('W/', '', 1) for t in request.headers.get('If-None-Match', '').split(',')]
    resp = app.response_class(status=304) if etag in sent else app.response_class(body, mimetype='application/json')
    resp.headers['ETag'] = etag
    resp.headers['Cache-Control'] = 'no-cache'
    for k, v in (headers or {}).items():
        resp.headers[k] = v
    return resp


def shared_read(view):
    @functools.wraps(view)
    def wrapper(*args, **kwargs):
        failed = []
        def build():
            resp = app.make_response(view(*args, **kwargs))
            if resp.status_code == 200:
                return resp.get_data()
            failed.append(resp)   # an error is answered, never shared
        # The console and every other screen get different answers (see
        # sees_private), so each is shared only within its own audience.
        body = _shared((g.auction_id, request.path, sees_private()), build)
        return failed[0] if failed else conditional_json(body)
    return wrapper


def live_snapshot(auction_id):
    """The live screens' data, built once per change: (the full /api/live_data
    body, a revision of everything in it but the stage state, the
    /api/live_state body). A bid changes the stage state only, so the screens
    poll (or are sent) the small state and fetch the full body only when the
    revision moves (static/live_feed.js). Needs no request: a stream builds it
    after its request has ended."""
    def build():
        with auction_conn(auction_id) as conn:
            data = build_live_report(conn)
        full = app.json.dumps(data).encode()
        state = data.pop('auction_state', {})
        rev = hashlib.sha1(app.json.dumps(data).encode()).hexdigest()[:16]
        return full, rev, app.json.dumps({'rev': rev, 'auction_state': state}).encode()
    return _shared((auction_id, '__live__'), build)


# Woken after every change, so open streams send it at once.
_live_changed = threading.Condition()
STREAM_PING_SECONDS = 15     # a comment line now and then keeps proxies from closing a quiet stream
STREAM_MAX_SECONDS = 600     # then the browser reconnects, picking up a newly live auction


@app.after_request
def name_the_auction(response):
    # The auction this answer is about, so a page can keep to it.
    if g.get('auction_id') and request.path.startswith('/api/'):
        response.headers['X-Auction-Id'] = str(g.auction_id)
    return response


def shared_reads_changed():
    """Something changed: drop the shared answers, and wake the open streams
    to send it."""
    with _shared_reads_lock:
        _shared_reads_gen[0] += 1
        _shared_reads.clear()
    with _live_changed:
        _live_changed.notify_all()


@app.after_request
def clear_shared_reads(response):
    if request.method not in ('GET', 'HEAD', 'OPTIONS'):
        shared_reads_changed()
    return response


# ─── Auctions registry ───────────────────────────────────────────────────────
# Create, list, open and end auctions. These routes are the only ones that talk
# to the registry rather than to an auction's own tables.

RETENTION_DAYS = 10

def _registry_table():
    return 'public.auctions' if USE_PG else 'auctions'

def _slugify(name):
    slug = re.sub(r'[^a-z0-9]+', '-', (name or '').lower()).strip('-')
    return slug[:60] or 'auction'

def _auction_summary(row):
    row = dict(row)
    report = {}
    if row.get('report_json'):
        try: report = json.loads(row['report_json'])
        except Exception: report = {}
    return {
        'id': row['id'], 'name': row['name'], 'status': row['status'],
        'created_at': str(row.get('created_at') or ''),
        'ended_at': str(row.get('ended_at') or ''),
        'purge_after': str(row.get('purge_after') or ''),
        'logo_url': row.get('logo_url') or '',
        'login_id': row.get('login_id') or '',
        'client_id': row.get('client_id'),
        'players': report.get('player_count'),
        'teams': report.get('team_count'),
        'cards_path': cards_path(row['id']),
        'registration_path': registration_path(row['id']),
        'event_token': event_token(row['id']),
    }

# ─── Accounts: the agency's staff and its clients ────────────────────────────
# The owner signs in with ADMIN_PASSWORD and can never be locked out. Everyone
# else who runs auctions has a row in the accounts table:
#   partner  the agency's staff: the admin console, every client, payment and
#            auction. Made, suspended and deleted by the owner only.
#   client   a customer, sold events by the agency. Sees only their own
#            auctions, may create up to auction_limit of them, and may sign in
#            until valid_until (that whole day, Indian time). After that, an
#            auction already live can still be finished and finished ones
#            read, but nothing new is started.
# A password is shown once, when it is made, and kept only as a hash. Making a
# new one, suspending or deleting the account bumps session_version, which
# signs out every browser still holding the old sign-in.

CONSOLE_ROLES = ('admin', 'partner')
REGISTRY_ROLES = ('admin', 'partner', 'client')
IST = datetime.timedelta(hours=5, minutes=30)
LOGIN_ID_RE = re.compile(r'^[A-Za-z0-9._-]{3,40}$')
ACCOUNT_CACHE_SECONDS = 30


def _tbl(name):
    return ('public.' if USE_PG else '') + name


def now_local():
    """Now in India, where the events are, whatever the server's own clock."""
    return datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None) + IST


def today_local():
    return now_local().date()


def _as_date(text):
    try:
        return datetime.date.fromisoformat(str(text or '')[:10])
    except ValueError:
        return None


def _insert(table, fields):
    """Insert one row into a registry table; returns its id."""
    conn = get_registry_db()
    cols = ', '.join(fields)
    marks = ', '.join('?' for _ in fields)
    if USE_PG:
        cur = conn.execute('INSERT INTO %s (%s) VALUES (%s) RETURNING id' % (_tbl(table), cols, marks),
                           tuple(fields.values()))
        new_id = cur.fetchone()['id']
    else:
        cur = conn.cursor()
        cur.execute('INSERT INTO %s (%s) VALUES (%s)' % (_tbl(table), cols, marks), tuple(fields.values()))
        new_id = cur.lastrowid
    conn.commit()
    return new_id


_account_cache = {}


def account_row(account_id):
    """One account, cached briefly: every request from a signed-in client or
    partner checks its account. Every change clears the cache
    (account_changed), and the app runs as one process (Procfile), so a
    suspension applies to the very next request."""
    if not account_id:
        return None
    now = time.monotonic()
    hit = _account_cache.get(account_id)
    if hit and now - hit[0] < ACCOUNT_CACHE_SECONDS:
        return hit[1]
    row = get_registry_db().execute('SELECT * FROM %s WHERE id = ?' % _tbl('accounts'),
                                    (account_id,)).fetchone()
    row = dict(row) if row else None
    _account_cache[account_id] = (now, row)
    return row


def account_changed():
    _account_cache.clear()
    shared_reads_changed()   # /api/config carries the client's brand


DEFAULT_BRAND = {'name': '', 'logo': '', 'powered_by': True}


def brand_of(acct):
    """How a client's screens are branded: its own name and logo, if it has
    them, and whether the small "Powered by Auction Pro Suite" line shows.
    Only the owner can hide that line (white_label)."""
    if not acct or acct.get('kind') != 'client':
        return dict(DEFAULT_BRAND)
    return {'name': acct.get('brand_name') or '', 'logo': acct.get('brand_logo') or '',
            'powered_by': not acct.get('white_label')}


def brand_for_auction(auction):
    return brand_of(account_row(auction.get('client_id')) if auction else None)


def account_by_login(login_id):
    row = get_registry_db().execute("SELECT * FROM %s WHERE LOWER(login_id) = ? AND status != 'deleted'"
                                    % _tbl('accounts'), (login_id.lower(),)).fetchone()
    return dict(row) if row else None


def login_id_taken(login_id, except_account=None):
    """Login IDs are one namespace, case-insensitive, across accounts and the
    per-auction logins: the sign-in form has one Login ID box for both."""
    reg = get_registry_db()
    low = login_id.lower()
    for r in reg.execute("SELECT id FROM %s WHERE LOWER(login_id) = ? AND status != 'deleted'"
                         % _tbl('accounts'), (low,)).fetchall():
        if dict(r)['id'] != except_account:
            return True
    return reg.execute('SELECT id FROM %s WHERE LOWER(login_id) = ?' % _registry_table(),
                       (low,)).fetchone() is not None


def client_standing(acct):
    """('active' | 'expiring' | 'expired' | 'suspended', days left or None).
    'expiring' is the last week, so the agency can follow up."""
    if acct.get('status') == 'suspended':
        return 'suspended', None
    end = _as_date(acct.get('valid_until'))
    if end is None:
        return 'active', None
    left = (end - today_local()).days
    if left < 0:
        return 'expired', left
    return ('expiring' if left <= 7 else 'active'), left


def events_used(account_id):
    row = get_registry_db().execute('SELECT COUNT(*) AS n FROM %s WHERE client_id = ?' % _registry_table(),
                                    (account_id,)).fetchone()
    return int(dict(row)['n'])


def new_password():
    """Twelve letters and digits in three groups, without look-alikes (0/o,
    1/l): easy to read out or type from a WhatsApp message."""
    alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
    return '-'.join(''.join(secrets.choice(alphabet) for _ in range(4)) for _ in range(3))


def actor_name():
    return 'Owner' if session.get('role') == 'admin' else (session.get('user') or session.get('role') or '?')


def audit(action, detail=''):
    """One line in the activity log the owner and the agency both read. Never
    stops the change it records."""
    try:
        reg = get_registry_db()
        reg.execute('INSERT INTO %s (at, actor, action, detail) VALUES (?, ?, ?, ?)' % _tbl('audit_log'),
                    (now_local(), actor_name(), action, (detail or '')[:500]))
        reg.commit()
    except Exception as e:
        print('[audit] could not record %r: %s' % (action, e), flush=True)


def _signed_out(message):
    session.clear()
    if request.path.startswith('/api/'):
        return jsonify({'error': 'login_required', 'message': message}), 401
    return redirect('/login')


def _expired_message(acct):
    return ('Your access ended on %s. You can still finish an auction that is live, and open '
            'finished ones. To start a new one, ask for your access to be extended.'
            % _as_date(acct.get('valid_until')).strftime('%d %b %Y'))


# What a client whose access has ended may still do, besides working in an
# auction that is live or finished: see their list of auctions, and open one.
_EXPIRED_CLIENT_OK = {'logout', 'auth_me', 'admin_dashboard', 'list_auctions', 'open_auction'}


@app.before_request
def enforce_account_standing():
    """Partners, clients, and the per-auction logins of a client's auctions are
    checked on every request, so suspending or deleting a login, making it a
    new password, or its access ending, applies at once rather than when the
    browser's session runs out."""
    endpoint = request.endpoint
    role = session.get('role')
    if endpoint is None or ROUTE_POLICY.get(endpoint) == 'public' or \
            role not in ('partner', 'client', 'auctioneer'):
        return None
    auction = g.get('auction')

    if role == 'auctioneer':
        if auction is None and session.get('auction_id'):
            row = auction_row(session['auction_id'])
            auction = dict(row) if row else None
        if not auction or not auction.get('client_id'):
            return None
        client = account_row(auction['client_id'])
        if client is None or client['status'] != 'active':
            return _signed_out('This event\'s login has been suspended. Contact the team that gave it to you.')
        if client_standing(client)[0] == 'expired' and auction['status'] == 'setup':
            return jsonify({'error': 'access_expired', 'message': _expired_message(client)}), 403
        return None

    acct = account_row(session.get('account_id'))
    if acct is None or acct['status'] != 'active' or acct['session_version'] != session.get('sv'):
        return _signed_out('Your login was changed or suspended. Sign in again, or contact the team that gave it to you.')
    if role == 'client':
        if auction is not None and auction.get('client_id') != acct['id']:
            session.pop('auction_id', None)
            return jsonify({'error': 'forbidden', 'message': 'That auction belongs to another account.'}), 403
        if client_standing(acct)[0] == 'expired' and endpoint not in _EXPIRED_CLIENT_OK and not (
                auction and auction['status'] in ('live', 'ended', 'purged') and endpoint != 'reopen_auction'):
            return jsonify({'error': 'access_expired', 'message': _expired_message(acct)}), 403
    return None


def require_registry():
    """None for whoever may use the auction chooser: the owner, the agency's
    staff, and clients (who see only their own auctions)."""
    if session.get('role') in REGISTRY_ROLES:
        return None
    return jsonify({'error': 'admin_required'}), 401


def require_console():
    """None for the owner and the agency's staff."""
    if session.get('role') in CONSOLE_ROLES:
        return None
    return jsonify({'error': 'admin_required', 'message': 'Only the admin console may do this.'}), 403


def require_owner():
    if session.get('role') == 'admin':
        return None
    return jsonify({'error': 'owner_required', 'message': 'Only the owner may do this.'}), 403


def require_admin_or_auctioneer():
    """None for anyone running the auction that is open. Used by the lifecycle
    actions (go live, end, reopen) an auctioneer needs for their own event,
    unlike registry management."""
    if session.get('role') in RUNS_AUCTIONS:
        return None
    return jsonify({'error': 'admin_required'}), 401


def _own_auction(row):
    """A client may only touch their own auctions."""
    return session.get('role') != 'client' or dict(row).get('client_id') == session.get('account_id')


def _client_names():
    rows = get_registry_db().execute("SELECT id, name FROM %s WHERE kind = 'client'" % _tbl('accounts')).fetchall()
    return {dict(r)['id']: dict(r)['name'] for r in rows}


@app.route('/api/auctions', methods=['GET'])
def list_auctions():
    guard = require_registry()
    if guard: return guard
    # Retention runs here rather than on a timer: a hosted instance idles, so a
    # scheduled sweep would fire unpredictably. The chooser is opened every time
    # the admin returns, which makes this deterministic and free of extra moving
    # parts.
    purge_expired()
    sweep_demos()
    conn = get_registry_db()
    if session.get('role') == 'client':
        rows = conn.execute('SELECT * FROM %s WHERE client_id = ? ORDER BY id DESC' % _registry_table(),
                            (session.get('account_id'),)).fetchall()
    else:
        rows = conn.execute('SELECT * FROM %s ORDER BY id DESC' % _registry_table()).fetchall()
    names = _client_names() if session.get('role') in CONSOLE_ROLES else {}
    out = []
    for r in rows:
        summary = _auction_summary(r)
        summary['client_name'] = names.get(summary['client_id'], '')
        out.append(summary)
    return jsonify({'auctions': out})


@app.route('/api/auctions', methods=['POST'])
def create_auction():
    guard = require_registry()
    if guard: return guard
    data = request.json or {}
    name = (data.get('name') or '').strip()
    if not name:
        return jsonify({'error': 'Auction name is required'}), 400
    login_id = (data.get('login_id') or '').strip()
    password = (data.get('password') or '').strip()
    if bool(login_id) != bool(password):
        return jsonify({'error': 'Give both a login ID and a password for this auction, '
                                 'or leave both blank.'}), 400

    # Whose event this is. A client's own; the console may make one for a
    # client too. Either way it is one of the events the client bought.
    client = None
    if session.get('role') == 'client':
        client = account_row(session.get('account_id'))
        if client_standing(client)[0] == 'expired':
            return jsonify({'error': _expired_message(client)}), 403
    elif data.get('client_id'):
        client = account_row(int(data['client_id']))
        if client is None or client['kind'] != 'client' or client['status'] == 'deleted':
            return jsonify({'error': 'That client was not found.'}), 400
    if client is not None and events_used(client['id']) >= int(client.get('auction_limit') or 0):
        if session.get('role') == 'client':
            return jsonify({'error': 'You have used all %d of your events. To run another, ask for one '
                                     'more to be added to your login.' % int(client.get('auction_limit') or 0)}), 403
        return jsonify({'error': '%s has used all %d events allowed. Raise "Events allowed" in the '
                                 'console first.' % (client['name'], int(client.get('auction_limit') or 0))}), 400

    conn = get_registry_db()
    tbl = _registry_table()
    if login_id and login_id_taken(login_id):
        return jsonify({'error': 'That login ID is already in use. Pick a different one.'}), 400

    from werkzeug.security import generate_password_hash
    pw_hash = generate_password_hash(password) if password else ''
    auction_id = _insert('auctions', {'name': name, 'slug': _slugify(name), 'login_id': login_id,
                                      'password_hash': pw_hash, 'status': 'setup',
                                      'client_id': client['id'] if client else None})

    # Synchronous, so a schema failure surfaces here and not halfway through
    # the setup wizard.
    try:
        create_auction_storage(auction_id)
    except Exception as exc:
        conn.execute('DELETE FROM %s WHERE id = ?' % tbl, (auction_id,))
        conn.commit()
        return jsonify({'error': 'Could not create auction storage: %s' % exc}), 500

    conn2 = open_auction_conn(auction_id)
    conn2.execute("INSERT OR REPLACE INTO config (key, value) VALUES ('event_name', ?)", (name,))
    if client is not None:
        copy_brand_into_auction(conn2, auction_id, brand_of(client))
    conn2.commit()
    conn2.close()

    audit('Created auction', name + (' for %s' % client['name'] if client and session.get('role') != 'client' else ''))
    session['auction_id'] = auction_id
    return jsonify({'success': True, 'auction': _auction_summary(auction_row(auction_id))})


@app.route('/api/auctions/<int:auction_id>/open', methods=['POST'])
def open_auction(auction_id):
    guard = require_registry()
    if guard: return guard
    row = auction_row(auction_id)
    if row is None or not _own_auction(row):
        return jsonify({'error': 'Auction not found'}), 404
    row = dict(row)
    if session.get('role') == 'client' and row['status'] == 'setup':
        client = account_row(session.get('account_id'))
        if client_standing(client)[0] == 'expired':
            return jsonify({'error': _expired_message(client)}), 403
    if session.get('role') in CONSOLE_ROLES and row.get('client_id'):
        audit('Opened a client\'s auction', '%s (%s)' % (row['name'], _client_names().get(row['client_id'], '?')))
    session['auction_id'] = auction_id
    return jsonify({'success': True, 'auction': _auction_summary(row)})


@app.route('/api/auctions/<int:auction_id>', methods=['DELETE'])
def delete_auction(auction_id):
    """Discard an auction that was never finished. Ended auctions are kept
    until the retention sweep removes them."""
    guard = require_registry()
    if guard: return guard
    row = auction_row(auction_id)
    if row is None or not _own_auction(row):
        return jsonify({'error': 'Auction not found'}), 404
    if row['status'] != 'setup':
        return jsonify({'error': 'Only an auction still in setup can be deleted.'}), 400
    destroy_auction_storage(auction_id)
    conn = get_registry_db()
    conn.execute('DELETE FROM %s WHERE id = ?' % _registry_table(), (auction_id,))
    conn.commit()
    audit('Deleted auction', row['name'])
    if session.get('auction_id') == auction_id:
        session.pop('auction_id', None)
    return jsonify({'success': True})


# ─── The admin console's API ─────────────────────────────────────────────────

@app.route('/console')
def console_view():
    if session.get('role') not in CONSOLE_ROLES:
        return redirect('/login')
    return render_template('console.html')


def _account_out(acct):
    out = {k: acct.get(k) for k in ('id', 'kind', 'name', 'login_id', 'contact', 'phone', 'email', 'notes',
                                    'status', 'valid_until', 'auction_limit', 'retention_days', 'created_by')}
    out['created_at'] = str(acct.get('created_at') or '')
    out['last_login_at'] = str(acct.get('last_login_at') or '')
    out['is_demo'] = bool(acct.get('is_demo'))
    if acct['kind'] == 'client':
        out['standing'], out['days_left'] = client_standing(acct)
        out['brand_name'] = acct.get('brand_name') or ''
        out['brand_logo'] = acct.get('brand_logo') or ''
        out['white_label'] = bool(acct.get('white_label'))
    return out


def _account_fields(data, kind, account_id=None):
    """The editable fields of an account from a console form, checked.
    Returns (fields, None) or (None, error message)."""
    def text(key, limit):
        return str(data.get(key) or '').strip()[:limit]
    f = {'name': text('name', 80), 'login_id': text('login_id', 40), 'phone': text('phone', 30),
         'email': text('email', 120), 'notes': text('notes', 1000)}
    if not f['name']:
        return None, 'Give a name.'
    if not LOGIN_ID_RE.match(f['login_id']):
        return None, 'The login ID needs 3 to 40 letters, numbers, dots, dashes or underscores, and no spaces.'
    if login_id_taken(f['login_id'], except_account=account_id):
        return None, 'That login ID is already in use. Pick a different one.'
    if kind == 'client':
        f['contact'] = text('contact', 80)
        end = _as_date(data.get('valid_until'))
        if end is None:
            return None, 'Give the last day this client may sign in.'
        f['valid_until'] = end.isoformat()
        try:
            f['auction_limit'] = int(data.get('auction_limit'))
            f['retention_days'] = int(data.get('retention_days') or RETENTION_DAYS)
        except (TypeError, ValueError):
            return None, 'Events allowed and days to keep data must be whole numbers.'
        if not 0 <= f['auction_limit'] <= 999:
            return None, 'Events allowed must be between 0 and 999.'
        if not 1 <= f['retention_days'] <= 365:
            return None, 'Days to keep data must be between 1 and 365.'
        f['brand_name'] = text('brand_name', 60)
        # Hiding "Powered by Auction Pro Suite" is the owner's call alone.
        if session.get('role') == 'admin' and 'white_label' in data:
            f['white_label'] = 1 if data.get('white_label') else 0
    return f, None


def _editable_account(account_id):
    """(account, None) when the caller may change it, else (None, response).
    Agency logins are the owner's to manage."""
    acct = account_row(account_id)
    if acct is None or acct['status'] == 'deleted':
        return None, (jsonify({'error': 'Account not found'}), 404)
    if acct['kind'] == 'partner' and session.get('role') != 'admin':
        return None, require_owner()
    return acct, None


def _update_account(account_id, fields):
    sets = ', '.join('%s = ?' % k for k in fields)
    reg = get_registry_db()
    reg.execute('UPDATE %s SET %s WHERE id = ?' % (_tbl('accounts'), sets), tuple(fields.values()) + (account_id,))
    reg.commit()
    account_changed()


_KIND_LABEL = {'client': 'client', 'partner': 'agency login'}


@app.route('/api/console/accounts', methods=['GET'])
def list_accounts():
    guard = require_console()
    if guard: return guard
    kind = request.args.get('kind', 'client')
    if kind == 'partner':
        guard = require_owner()
        if guard: return guard
    elif kind != 'client':
        return jsonify({'error': 'Unknown kind'}), 400
    sweep_demos()
    reg = get_registry_db()
    rows = [dict(r) for r in reg.execute("SELECT * FROM %s WHERE kind = ? AND status != 'deleted' ORDER BY name"
                                         % _tbl('accounts'), (kind,)).fetchall()]
    out = [_account_out(r) for r in rows]
    if kind == 'client':
        used = {dict(r)['client_id']: int(dict(r)['n']) for r in reg.execute(
            'SELECT client_id, COUNT(*) AS n FROM %s WHERE client_id IS NOT NULL GROUP BY client_id'
            % _registry_table()).fetchall()}
        paid = {dict(r)['account_id']: int(dict(r)['total'] or 0) for r in reg.execute(
            'SELECT account_id, SUM(amount) AS total FROM %s GROUP BY account_id' % _tbl('payments')).fetchall()}
        for o in out:
            o['events_used'] = used.get(o['id'], 0)
            o['total_paid'] = paid.get(o['id'], 0)
    return jsonify({'accounts': out})


@app.route('/api/console/accounts', methods=['POST'])
def create_account():
    guard = require_console()
    if guard: return guard
    data = request.json or {}
    kind = data.get('kind')
    if kind not in ('client', 'partner'):
        return jsonify({'error': 'Unknown kind'}), 400
    if kind == 'partner':
        guard = require_owner()
        if guard: return guard
    fields, error = _account_fields(data, kind)
    if error:
        return jsonify({'error': error}), 400
    amount = 0
    if kind == 'client' and str(data.get('amount') or '').strip():
        try:
            amount = int(float(data['amount']))
        except (TypeError, ValueError):
            return jsonify({'error': 'The amount received must be a number.'}), 400
        if not 0 <= amount <= 100000000:
            return jsonify({'error': 'The amount received is out of range.'}), 400
    from werkzeug.security import generate_password_hash
    password = new_password()
    fields.update(kind=kind, password_hash=generate_password_hash(password), status='active',
                  session_version=1, created_by=actor_name(), created_at=now_local())
    account_id = _insert('accounts', fields)
    if amount:
        _insert('payments', {'account_id': account_id, 'amount': amount, 'paid_on': today_local().isoformat(),
                             'note': 'When the login was made', 'recorded_by': actor_name(),
                             'created_at': now_local()})
    account_changed()
    audit('Created %s' % _KIND_LABEL[kind], '%s (%s)%s' % (
        fields['name'], fields['login_id'],
        ', valid until %s, %d event(s)' % (fields['valid_until'], fields['auction_limit']) if kind == 'client' else ''))
    if amount:
        audit('Recorded payment', '₹%s from %s' % (format(amount, ','), fields['name']))
    return jsonify({'success': True, 'account': _account_out(account_row(account_id)), 'password': password})


@app.route('/api/console/accounts/<int:account_id>', methods=['POST'])
def update_account(account_id):
    guard = require_console()
    if guard: return guard
    acct, refused = _editable_account(account_id)
    if refused: return refused
    fields, error = _account_fields(request.json or {}, acct['kind'], account_id)
    if error:
        return jsonify({'error': error}), 400
    labels = {'valid_until': 'valid until', 'auction_limit': 'events allowed', 'retention_days': 'data kept (days)',
              'login_id': 'login ID', 'name': 'name', 'brand_name': 'brand name',
              'white_label': 'hide "Powered by" (1 = hidden)'}
    changes = ['%s %s → %s' % (labels[k], acct.get(k), v) for k, v in fields.items()
               if k in labels and str(acct.get(k) or '') != str(v or '')]
    others = [k for k in fields if k not in labels and str(acct.get(k) or '') != str(fields[k] or '')]
    _update_account(account_id, fields)
    if changes or others:
        audit('Updated %s' % _KIND_LABEL[acct['kind']],
              '%s: %s' % (acct['name'], ', '.join(changes + (['contact details'] if others else []))))
    return jsonify({'success': True, 'account': _account_out(account_row(account_id))})


BRAND_LOGO_TYPES = {'png', 'jpg', 'jpeg', 'webp', 'gif'}   # no SVG: it could carry script
BRAND_LOGO_MAX = 3 * 1024 * 1024


@app.route('/api/console/accounts/<int:account_id>/logo', methods=['POST', 'DELETE'])
def set_account_logo(account_id):
    """A client's logo, shown on its sign-in page and auctions. DELETE
    removes it."""
    guard = require_console()
    if guard: return guard
    acct, refused = _editable_account(account_id)
    if refused: return refused
    if acct['kind'] != 'client':
        return jsonify({'error': 'Only a client has a logo.'}), 400
    url = ''
    if request.method == 'POST':
        file = request.files.get('logo')
        ext = file.filename.rsplit('.', 1)[-1].lower() if file and '.' in file.filename else ''
        if ext not in BRAND_LOGO_TYPES:
            return jsonify({'error': 'Pick a PNG, JPG, WEBP or GIF image.'}), 400
        data = file.read(BRAND_LOGO_MAX + 1)
        if not data or len(data) > BRAND_LOGO_MAX:
            return jsonify({'error': 'The logo must be under 3 MB.'}), 400
        url = save_media('brands', 'client', str(account_id), data, ext)
    _update_account(account_id, {'brand_logo': url})
    audit('Changed logo' if url else 'Removed logo', acct['name'])
    return jsonify({'success': True, 'account': _account_out(account_row(account_id))})


def copy_brand_into_auction(conn, auction_id, brand):
    """A new auction of a branded client starts with the client's name and
    logo as its organiser. The logo is copied into the auction's own files,
    so ending and purging the auction never removes the client's logo."""
    if brand['name']:
        conn.execute("INSERT OR REPLACE INTO config (key, value) VALUES ('organisation_name', ?)", (brand['name'],))
    path = media_path(brand['logo'])
    if path and media_restore(path):
        try:
            with open(_media_local(path), 'rb') as fh:
                data = fh.read()
            url = save_media(auction_id, 'logos', 'org', data, path.rsplit('.', 1)[-1])
            conn.execute("INSERT OR REPLACE INTO config (key, value) VALUES ('org_logo', ?)", (url,))
        except OSError as exc:
            print('[brand] could not copy the logo of auction %s: %s' % (auction_id, exc), flush=True)


@app.route('/api/console/accounts/<int:account_id>/password', methods=['POST'])
def reset_account_password(account_id):
    guard = require_console()
    if guard: return guard
    acct, refused = _editable_account(account_id)
    if refused: return refused
    from werkzeug.security import generate_password_hash
    password = new_password()
    _update_account(account_id, {'password_hash': generate_password_hash(password),
                                 'session_version': int(acct['session_version']) + 1})
    audit('Made a new password', acct['name'])
    return jsonify({'success': True, 'account': _account_out(account_row(account_id)), 'password': password})


@app.route('/api/console/accounts/<int:account_id>/status', methods=['POST'])
def set_account_status(account_id):
    guard = require_console()
    if guard: return guard
    acct, refused = _editable_account(account_id)
    if refused: return refused
    status = (request.json or {}).get('status')
    if status not in ('active', 'suspended'):
        return jsonify({'error': 'Unknown status'}), 400
    if status != acct['status']:
        fields = {'status': status}
        if status == 'suspended':
            fields['session_version'] = int(acct['session_version']) + 1
        _update_account(account_id, fields)
        audit('Suspended' if status == 'suspended' else 'Reactivated', acct['name'])
    return jsonify({'success': True, 'account': _account_out(account_row(account_id))})


@app.route('/api/console/accounts/<int:account_id>', methods=['DELETE'])
def delete_account(account_id):
    """The login stops working for good, and its login ID is free again. The
    row stays, so payments and finished auctions still show whose they were."""
    guard = require_console()
    if guard: return guard
    acct, refused = _editable_account(account_id)
    if refused: return refused
    if acct['kind'] == 'client' and get_registry_db().execute(
            "SELECT id FROM %s WHERE client_id = ? AND status = 'live'" % _registry_table(),
            (account_id,)).fetchone():
        return jsonify({'error': '%s has an auction live right now. End it first.' % acct['name']}), 400
    _update_account(account_id, {'status': 'deleted', 'login_id': None, 'password_hash': '',
                                 'session_version': int(acct['session_version']) + 1})
    audit('Deleted %s' % _KIND_LABEL[acct['kind']], '%s (%s)' % (acct['name'], acct['login_id']))
    return jsonify({'success': True})


@app.route('/api/console/partners/suspend_all', methods=['POST'])
def suspend_all_partners():
    """The owner's safety switch: every agency login signed out and stopped at
    once. Clients keep working."""
    guard = require_owner()
    if guard: return guard
    reg = get_registry_db()
    n = len(reg.execute("SELECT id FROM %s WHERE kind = 'partner' AND status = 'active'" % _tbl('accounts')).fetchall())
    reg.execute("UPDATE %s SET status = 'suspended', session_version = session_version + 1 "
                "WHERE kind = 'partner' AND status = 'active'" % _tbl('accounts'))
    reg.commit()
    account_changed()
    audit('Suspended every agency login', '%d login(s)' % n)
    return jsonify({'success': True, 'suspended': n})


@app.route('/api/console/payments', methods=['GET'])
def list_payments():
    guard = require_console()
    if guard: return guard
    reg = get_registry_db()
    names = {dict(r)['id']: dict(r)['name'] for r in reg.execute('SELECT id, name FROM %s' % _tbl('accounts')).fetchall()}
    rows = [dict(r) for r in reg.execute('SELECT * FROM %s ORDER BY paid_on DESC, id DESC' % _tbl('payments')).fetchall()]
    payments = [{'id': r['id'], 'account_id': r['account_id'], 'client_name': names.get(r['account_id'], '?'),
                 'amount': int(r['amount']), 'paid_on': str(r['paid_on'])[:10], 'note': r.get('note') or '',
                 'recorded_by': r.get('recorded_by') or ''} for r in rows]
    month = today_local().isoformat()[:7]
    by_month = {}
    for p in payments:
        by_month[p['paid_on'][:7]] = by_month.get(p['paid_on'][:7], 0) + p['amount']
    totals = {'total': sum(p['amount'] for p in payments), 'this_month': by_month.get(month, 0),
              'by_month': [{'month': m, 'amount': a} for m, a in sorted(by_month.items(), reverse=True)]}
    return jsonify({'payments': payments, 'totals': totals})


@app.route('/api/console/payments', methods=['POST'])
def add_payment():
    guard = require_console()
    if guard: return guard
    data = request.json or {}
    try:
        acct = account_row(int(data.get('account_id')))
    except (TypeError, ValueError):
        acct = None
    if acct is None or acct['kind'] != 'client' or acct['status'] == 'deleted':
        return jsonify({'error': 'Choose the client who paid.'}), 400
    try:
        amount = int(float(data.get('amount')))
    except (TypeError, ValueError):
        return jsonify({'error': 'Give the amount received.'}), 400
    if not 1 <= amount <= 100000000:
        return jsonify({'error': 'The amount must be at least ₹1.'}), 400
    paid_on = _as_date(data.get('paid_on')) or today_local()
    note = str(data.get('note') or '').strip()[:200]
    _insert('payments', {'account_id': acct['id'], 'amount': amount, 'paid_on': paid_on.isoformat(),
                         'note': note, 'recorded_by': actor_name(), 'created_at': now_local()})
    audit('Recorded payment', '₹%s from %s, received %s' % (format(amount, ','), acct['name'], paid_on.isoformat()))
    return jsonify({'success': True})


@app.route('/api/console/payments/<int:payment_id>', methods=['DELETE'])
def delete_payment(payment_id):
    guard = require_console()
    if guard: return guard
    reg = get_registry_db()
    row = reg.execute('SELECT * FROM %s WHERE id = ?' % _tbl('payments'), (payment_id,)).fetchone()
    if row is None:
        return jsonify({'error': 'Payment not found'}), 404
    row = dict(row)
    reg.execute('DELETE FROM %s WHERE id = ?' % _tbl('payments'), (payment_id,))
    reg.commit()
    acct = account_row(row['account_id']) or {}
    audit('Deleted payment', '₹%s from %s, received %s' % (format(int(row['amount']), ','),
                                                           acct.get('name', '?'), str(row['paid_on'])[:10]))
    return jsonify({'success': True})


# ─── Demo logins ─────────────────────────────────────────────────────────────
# For someone the agency is showing the software to: a client login made in
# one click, with one auction already set up and launched (a cricket league,
# 8 teams, 100 players), ready to draw and bid. It works until the end of the
# next day, and is removed with its auction the day after that.
DEMO_DAYS = 2
DEMO_TEAMS = [('Royal Strikers', '#ef4444'), ('Thunder Kings', '#3b82f6'), ('Coastal Warriors', '#10b981'),
              ('Desert Hawks', '#f59e0b'), ('Mountain Lions', '#8b5cf6'), ('River Rhinos', '#ec4899'),
              ('City Titans', '#06b6d4'), ('Valley Vipers', '#84cc16')]


def seed_demo_auction(auction_id):
    """Set a new auction up as the wizard would: players and their
    categories from the sample sheet, squad rules, eight teams with purses,
    and the cricket stage."""
    with open(os.path.join(BASE_DIR, 'test_players.csv'), encoding='utf-8') as f:
        rows = [r for r in csv.reader(f)][1:]
    players = [(r[0].strip(), r[1].strip(), float(r[2]), r[3].strip()) for r in rows if r and r[0].strip()]
    teams = len(DEMO_TEAMS)
    counts = {}
    for _, cat, _, _ in players:
        counts[cat] = counts.get(cat, 0) + 1
    squad = len(players) // teams
    purse = int(round(sum(p[2] for p in players) / teams * 2.5, -2))
    conn = open_auction_conn(auction_id)
    try:
        for row in players:
            conn.execute('INSERT INTO players (name, category, base_price, photo_url) VALUES (?, ?, ?, ?)', row)
        for cat, n in counts.items():
            conn.execute('INSERT INTO category_rules (category, base_price, min_per_team, max_per_team) '
                         'VALUES (?, ?, ?, ?)', (cat, min(p[2] for p in players if p[1] == cat), n // teams,
                                                 -(-n // teams)))
        for name, color in DEMO_TEAMS:
            conn.execute('INSERT INTO teams (name, total_budget, remaining_budget, color, pin) VALUES (?, ?, ?, ?, ?)',
                         (name, purse, purse, color, new_pin()))
        for key, value in {'event_name': 'Demo Premier League', 'organisation_name': 'Auction Pro Suite',
                           'sport_theme': 'cricket', 'setup_done': 'true', 'display_fields': '[]',
                           'min_players_per_team': str(squad), 'bid_increment': '5'}.items():
            conn.execute('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)', (key, value))
        conn.commit()
    finally:
        conn.close()


def sweep_demos():
    """Remove demo logins whose last day has passed, with their auctions.
    Run when the console or the chooser lists things, like purge_expired."""
    reg = get_registry_db()
    yesterday = (today_local() - datetime.timedelta(days=1)).isoformat()
    try:
        demos = [dict(r) for r in reg.execute(
            "SELECT * FROM %s WHERE is_demo = 1 AND status != 'deleted' AND valid_until < ?"
            % _tbl('accounts'), (yesterday,)).fetchall()]
    except Exception:
        return
    for acct in demos:
        auctions = [dict(r) for r in reg.execute('SELECT id FROM %s WHERE client_id = ?' % _registry_table(),
                                                 (acct['id'],)).fetchall()]
        for a in auctions:
            destroy_auction_storage(a['id'])
            reg.execute('DELETE FROM %s WHERE id = ?' % _registry_table(), (a['id'],))
        reg.execute("UPDATE %s SET status = 'deleted', login_id = NULL, password_hash = '', "
                    'session_version = session_version + 1 WHERE id = ?' % _tbl('accounts'), (acct['id'],))
        reg.commit()
        account_changed()


@app.route('/api/console/demos', methods=['POST'])
def create_demo():
    guard = require_console()
    if guard: return guard
    data = request.json or {}
    name = str(data.get('name') or '').strip()[:80] or 'Demo'
    login_id = ''
    for _ in range(20):
        candidate = 'demo-' + ''.join(secrets.choice('abcdefghjkmnpqrstuvwxyz23456789') for _ in range(5))
        if not login_id_taken(candidate):
            login_id = candidate
            break
    from werkzeug.security import generate_password_hash
    password = new_password()
    valid_until = (today_local() + datetime.timedelta(days=DEMO_DAYS - 1)).isoformat()
    account_id = _insert('accounts', {
        'kind': 'client', 'name': name, 'login_id': login_id, 'password_hash': generate_password_hash(password),
        'phone': str(data.get('phone') or '').strip()[:30], 'notes': 'Demo login', 'status': 'active',
        'valid_until': valid_until, 'auction_limit': 1, 'retention_days': 1, 'session_version': 1,
        'is_demo': 1, 'created_by': actor_name(), 'created_at': now_local()})
    # Live, as the wizard leaves an auction it launches: the dashboard opens
    # on it, ready to draw.
    auction_id = _insert('auctions', {'name': 'Demo Premier League', 'slug': 'demo-premier-league',
                                      'login_id': '', 'password_hash': '', 'status': 'live',
                                      'client_id': account_id})
    try:
        create_auction_storage(auction_id)
        seed_demo_auction(auction_id)
    except Exception as exc:
        destroy_auction_storage(auction_id)
        reg = get_registry_db()
        reg.execute('DELETE FROM %s WHERE id = ?' % _registry_table(), (auction_id,))
        reg.execute('DELETE FROM %s WHERE id = ?' % _tbl('accounts'), (account_id,))
        reg.commit()
        account_changed()
        return jsonify({'error': 'Could not set the demo up: %s' % exc}), 500
    account_changed()
    audit('Made a demo login', '%s (%s), until %s' % (name, login_id, valid_until))
    return jsonify({'success': True, 'account': _account_out(account_row(account_id)), 'password': password})


# ─── Help: the training video and whom to contact ────────────────────────────
HELP_KEYS = ('help_video_url', 'support_name', 'support_phone', 'support_email')


def read_settings():
    rows = get_registry_db().execute('SELECT key, value FROM %s' % _tbl('settings')).fetchall()
    have = {dict(r)['key']: dict(r)['value'] for r in rows}
    return {k: have.get(k) or '' for k in HELP_KEYS}


@app.route('/api/help', methods=['GET'])
def get_help():
    return jsonify(read_settings())


@app.route('/api/console/settings', methods=['POST'])
def save_settings():
    guard = require_console()
    if guard: return guard
    data = request.json or {}
    video = str(data.get('help_video_url') or '').strip()[:500]
    if video and not re.match(r'^https://', video):
        return jsonify({'error': 'The video link must start with https://'}), 400
    values = {'help_video_url': video, 'support_name': str(data.get('support_name') or '').strip()[:80],
              'support_phone': str(data.get('support_phone') or '').strip()[:30],
              'support_email': str(data.get('support_email') or '').strip()[:120]}
    reg = get_registry_db()
    before = read_settings()
    for key, value in values.items():
        reg.execute('DELETE FROM %s WHERE key = ?' % _tbl('settings'), (key,))
        reg.execute('INSERT INTO %s (key, value) VALUES (?, ?)' % _tbl('settings'), (key, value))
    reg.commit()
    changed = [k.replace('_', ' ') for k in HELP_KEYS if before[k] != values[k]]
    if changed:
        audit('Changed help settings', ', '.join(changed))
    return jsonify({'success': True, 'settings': values})


@app.route('/api/console/activity', methods=['GET'])
def list_activity():
    guard = require_console()
    if guard: return guard
    rows = get_registry_db().execute('SELECT * FROM %s ORDER BY id DESC LIMIT 300' % _tbl('audit_log')).fetchall()
    return jsonify({'entries': [{'id': dict(r)['id'], 'at': str(dict(r)['at'] or ''), 'actor': dict(r)['actor'],
                                 'action': dict(r)['action'], 'detail': dict(r)['detail'] or ''} for r in rows]})


@app.route('/api/auction/go_live', methods=['POST'])
def go_live_auction():
    """Setup complete: the auction goes live, and its event link's screens
    follow it. Other auctions may be live at the same time."""
    guard = require_admin_or_auctioneer()
    if guard: return guard
    conn = get_registry_db()
    if g.auction['status'] == 'live':
        return jsonify({'success': True, 'already_live': True})
    conn.execute("UPDATE %s SET status = 'live', ended_at = NULL, purge_after = NULL "
                 'WHERE id = ?' % _registry_table(), (g.auction_id,))
    conn.commit()
    audit('Took auction live', g.auction['name'])
    return jsonify({'success': True})


def build_final_report(conn, auction):
    """The record kept forever, once the bulky data is purged.

    A thin wrapper around build_live_report(): same teams, rosters, and
    analytics, minus what the purge actually deletes. Player photo files are
    deleted with the auction's tables, so a photo_url captured here would 404
    within days — stripped rather than kept as a link to nothing, so the
    permanent report falls back to initials cleanly instead of a broken
    image. Team/org logos are NOT deleted by the purge and are kept as-is.
    The organisation's own branding (name, logo, banner) lives in the
    per-auction config table, which the purge does drop — captured here into
    its own small block so a purged auction's report still carries it.
    """
    live = build_live_report(conn)
    cfg = live.get('config') or {}

    def strip_photo(p):
        d = dict(p)
        d.pop('photo_url', None)
        return d

    teams = [{**t, 'players': [strip_photo(p) for p in (t.get('players') or [])]}
             for t in live.get('teams') or []]
    stats = dict(live.get('stats') or {})
    stats['top_buys'] = [strip_photo(b) for b in stats.get('top_buys') or []]

    return {
        'name': auction['name'],
        'ended_at': str(datetime.datetime.now()),
        'config': {
            'event_name': cfg.get('event_name') or auction['name'],
            'organisation_name': cfg.get('organisation_name') or '',
            'org_logo': cfg.get('org_logo') or '',
            'sponsor_name': cfg.get('sponsor_name') or '',
            'sponsor_logo': cfg.get('sponsor_logo') or '',
            'event_banner': cfg.get('event_banner') or '',
        },
        'teams': teams,
        'unsold_players': [strip_photo(p) for p in live.get('unsold_players') or []],
        'stats': stats,
    }


@app.route('/api/auction/end', methods=['POST'])
def end_auction():
    """Close the auction and unlock the report.

    The auction's own data is read first and the registry updated once, last.
    A crash before that single update leaves the auction live and completely
    intact — there is no half-ended state to recover from.
    """
    guard = require_admin_or_auctioneer()
    if guard: return guard
    if g.auction['status'] in ('ended', 'purged'):
        return jsonify({'success': True, 'already_ended': True})

    # Waits for a change still being saved, and rereads the status. The turn
    # is held until the request ends, past the registry update below: a sale
    # waiting for it then finds the auction ended, rather than slipping in
    # after the report was built.
    conn = get_db()
    if g.auction['status'] in ('ended', 'purged'):
        return jsonify({'success': True, 'already_ended': True})
    report = build_final_report(conn, g.auction)

    # A client's data is kept as long as the agency set for them.
    client = account_row(g.auction.get('client_id'))
    keep_days = int((client or {}).get('retention_days') or RETENTION_DAYS)
    purge_after = datetime.datetime.now() + datetime.timedelta(days=keep_days)
    reg = get_registry_db()
    # PostgreSQL returns sale times as datetime objects (SQLite as text), and
    # json.dumps refuses them: on the live site End Auction failed with a 500
    # and the report stayed locked. Stored as text, the same as SQLite's.
    reg.execute("UPDATE %s SET status = 'ended', ended_at = ?, purge_after = ?, report_json = ? "
                'WHERE id = ?' % _registry_table(),
                (datetime.datetime.now(), purge_after, json.dumps(report, default=str), g.auction_id))
    reg.commit()
    audit('Ended auction', g.auction['name'])
    return jsonify({'success': True, 'purge_after': str(purge_after),
                    'retention_days': keep_days})


@app.route('/api/auction/reopen', methods=['POST'])
def reopen_auction():
    guard = require_admin_or_auctioneer()
    if guard: return guard
    if g.auction['status'] == 'purged':
        return jsonify({'error': 'This auction\'s data has been purged and cannot be reopened.'}), 400
    if g.auction['status'] != 'ended':
        return jsonify({'success': True, 'already_open': True})
    reg = get_registry_db()
    reg.execute("UPDATE %s SET status = 'live', ended_at = NULL, purge_after = NULL "
                'WHERE id = ?' % _registry_table(), (g.auction_id,))
    reg.commit()
    return jsonify({'success': True})


@app.route('/api/auction/status', methods=['GET'])
def auction_status():
    return jsonify(_auction_summary(g.auction))


@app.route('/api/storage/status', methods=['GET'])
def storage_status():
    """Whether photos and logos are stored where they survive a deploy, and
    how many of this auction's are already lost."""
    sync_media_async(g.auction_id)
    state = _MEDIA_SYNC.get(str(g.auction_id)) or {}
    return jsonify({'mode': 'server+supabase' if USE_SUPABASE_STORAGE else 'server only',
                    'problem': storage_problem(),
                    'syncing': bool(state.get('running')),
                    'missing_files': state.get('lost', 0),
                    'server_only_files': state.get('unbacked', 0)})


def purge_expired():
    """Delete the bulky data of auctions whose retention window has passed.

    Order matters: the storage goes first and the status flag last, because
    flipping the flag first would orphan the tables forever if the drop failed.
    Every step is idempotent, so a crashed sweep simply retries next time.
    """
    conn = get_registry_db()
    tbl = _registry_table()
    now = datetime.datetime.now()
    try:
        rows = conn.execute("SELECT id FROM %s WHERE status = 'ended' AND purge_after IS NOT NULL "
                            'AND purge_after <= ?' % tbl, (now,)).fetchall()
    except Exception:
        return 0
    purged = 0
    for row in rows:
        auction_id = dict(row)['id']
        try:
            # Read the exact photo URLs before the tables disappear. Player
            # photos are the bulk of what a retained report does not need;
            # logos are kept, negligible cost, so the report still carries the
            # event's branding after the rest is gone.
            try:
                acon = open_auction_conn(auction_id)
                urls = [dict(r)['photo_url'] for r in
                        acon.execute("SELECT photo_url FROM players WHERE photo_url IS NOT NULL").fetchall()]
                acon.close()
            except Exception:
                urls = []
            paths = [p for p in (storage_object_path(u) for u in urls) if p]
            destroy_auction_storage(auction_id)
            storage_delete_paths(paths)
            for path in filter(None, (media_path(u) for u in urls)):
                for root in (MEDIA_DIR, _BACKED_DIR):
                    try:
                        os.remove(os.path.join(root, *path.split('/')))
                    except OSError:
                        pass
            conn.execute("UPDATE %s SET status = 'purged' WHERE id = ?" % tbl, (auction_id,))
            conn.commit()
            purged += 1
            print('[retention] purged auction %s' % auction_id, flush=True)
        except Exception as exc:
            print('[retention] auction %s purge failed: %s' % (auction_id, exc), flush=True)
    return purged


@app.route('/api/report/final', methods=['GET'])
def final_report():
    """Report data. Live-shaped while the auction's tables exist, and from the
    retained record once they have been purged, so the report page renders the
    same either way."""
    if g.auction['status'] not in ('ended', 'purged'):
        return jsonify({'error': 'auction_not_ended',
                        'message': 'End the auction before generating the report.'}), 403
    if g.auction['status'] == 'purged' or not g.auction.get('report_json'):
        stored = {}
        if g.auction.get('report_json'):
            try: stored = json.loads(g.auction['report_json'])
            except Exception: stored = {}
        return jsonify({'retained': True, 'report': public_report(stored)})
    # Ended but not yet purged: the tables still exist, so serve the full rich
    # shape (photos, every analytic) rather than the frozen snapshot — that
    # only gets used once the tables are actually gone.
    conn = get_db()
    report = build_live_report(conn)
    conn.close()
    return jsonify({'retained': False, 'report': report})


# ─── Serve uploads ───
@app.route('/uploads/<path:filename>')
def uploaded_file(filename):
    return send_from_directory(UPLOAD_FOLDER, filename)


@app.route('/media/<path:path>')
def media_file(path):
    """A stored photo or logo: this server's copy, or Supabase's when the
    server lost its own in a deploy (then kept here again)."""
    if not _media_local(path) or not media_restore(path):
        return jsonify({'error': 'not_found'}), 404
    return send_from_directory(MEDIA_DIR, path, max_age=86400)

# ─── Authentication ───

@app.route('/log_error', methods=['POST'])
def log_error():
    print('BROWSER ERROR:', request.json, flush=True)
    return jsonify({'status': 'ok'})

@app.route('/login')
@app.route('/')
def login_portal():
    return render_template('login.html')

@app.route('/admin')
def admin_dashboard():
    if session.get('role') not in RUNS_AUCTIONS:
        return redirect('/login')
    return render_template('index.html')

@app.route('/control')
def control_view():
    """Dedicated auctioneer control screen. Click a franchise to raise the bid
    and mark them the leader; sell to the leader; pass; draw the next player.
    Meant for a second device while the stage/spectator screens display only."""
    if session.get('role') not in RUNS_AUCTIONS:
        return redirect('/login')
    return render_template('control.html')

@app.route('/team/<int:team_id>')
def team_dashboard(team_id):
    if session.get('role') not in RUNS_AUCTIONS + ('team',):
        return redirect('/login')
    return render_template('team_view.html', team_id=team_id)

@app.route('/live')
@app.route('/view')
def live_view():
    return render_template('live_view.html')

@app.route('/presentation')
@app.route('/stage')
def presentation_view():
    return render_template('presentation.html')

@app.route('/cricket_auction')
def cricket_auction_view():
    return render_template('cricket_auction.html')

# ─── Sold cards ───
# A sold player's card: an image drawn in the browser (static/sold_card.js)
# for a WhatsApp status or an Instagram post. The console, the stage and team
# phones open it at /card/<player>, for the auction they are on.
#
# The players themselves get one link, /cards/<token>, which the organiser
# shares (in the players' WhatsApp group, say): each finds their name and
# downloads their card. It must work without a login, and after End Auction
# when no screen follows the auction any more, so the link names its auction
# itself, signed with the server's secret key: it cannot be guessed, or made
# for another auction. Cards last as long as the auction's data
# (RETENTION_DAYS after it ends).
CARD_EVENT_KEYS = ('event_name', 'organisation_name', 'org_logo', 'sponsor_name', 'sponsor_logo', 'display_fields')
_CARDS_LINK = URLSafeSerializer(app.secret_key, salt='player-cards')


def cards_path(auction_id):
    return '/cards/' + _CARDS_LINK.dumps(int(auction_id))


def card_payload(conn, player_id):
    """What a sold player's card shows, and nothing private: the player, the
    team that bought them, the event, where the price ranks, and every sold
    player in sale order, so the card page can step through them. None when
    the player was not sold."""
    p = conn.execute('SELECT p.id, p.name, p.category, p.photo_url, p.base_price, p.sold_price, p.team_role, '
                     'p.attributes, t.name AS team_name, t.color AS team_color, t.logo_url AS team_logo '
                     "FROM players p JOIN teams t ON p.team_id = t.id WHERE p.id = ? AND p.status = 'sold'",
                     (player_id,)).fetchone()
    if not p:
        return None
    cfg = {r['key']: r['value'] for r in conn.execute('SELECT key, value FROM config').fetchall()}
    sold = conn.execute("SELECT id, sold_price FROM players WHERE status = 'sold' ORDER BY sold_at, id").fetchall()
    card = dict(p)
    card['attributes'] = public_attributes(card['attributes'])
    return {
        'player': card,
        'event': {**{k: cfg.get(k) or '' for k in CARD_EVENT_KEYS},
                  'powered_by': brand_for_auction(g.get('auction'))['powered_by']},
        'sold_ids': [r['id'] for r in sold],
        # 1 for the most expensive buy; players sold for the same price share
        # it, and tied counts how many do.
        'rank': 1 + sum(1 for r in sold if (r['sold_price'] or 0) > (p['sold_price'] or 0)),
        'tied': sum(1 for r in sold if (r['sold_price'] or 0) == (p['sold_price'] or 0)),
    }


def card_answer(player_id):
    conn = get_db()
    card = card_payload(conn, player_id)
    conn.close()
    if card is None:
        return jsonify({'error': 'not_sold', 'message': 'That player has not been sold.'}), 404
    return jsonify(card)


def bind_cards_link(token):
    """Bind this request to the auction a cards link names; or the answer
    saying why the link does not work."""
    try:
        auction_id = _CARDS_LINK.loads(token)
    except BadSignature:
        return jsonify({'error': 'bad_link',
                        'message': 'This link is not complete. Ask the organiser to send it again.'}), 404
    row = auction_row(auction_id)
    release_registry_db()
    if row is None:
        return jsonify({'error': 'no_auction', 'message': 'This auction no longer exists.'}), 404
    if row['status'] == 'purged':
        return jsonify({'error': 'auction_purged',
                        'message': 'These cards were available for %d days after the auction, and have '
                                   'now been cleared.' % RETENTION_DAYS}), 410
    g.auction = dict(row)
    g.auction_id = g.auction['id']
    return None


@app.route('/card/<int:player_id>')
def card_view(player_id):
    return render_template('card.html', player_id=player_id, api_base='/api/card/', page_base='/card/',
                           back_url='')


@app.route('/api/card/<int:player_id>', methods=['GET'])
def get_card(player_id):
    return card_answer(player_id)


@app.route('/cards/<token>')
def cards_view(token):
    """Every sold player, to find your own card."""
    return render_template('cards.html', token=token)


@app.route('/cards/<token>/<int:player_id>')
def cards_card_view(token, player_id):
    return render_template('card.html', player_id=player_id, api_base='/api/cards/%s/' % token,
                           page_base='/cards/%s/' % token, back_url='/cards/%s' % token)


@app.route('/api/cards/<token>', methods=['GET'])
def get_cards(token):
    """The players a cards link offers: every sold player, by name."""
    refused = bind_cards_link(token)
    if refused:
        return refused
    conn = get_db()
    rows = conn.execute('SELECT p.id, p.name, p.category, p.photo_url, p.sold_price, p.team_role, '
                        't.name AS team_name, t.color AS team_color, t.logo_url AS team_logo '
                        "FROM players p JOIN teams t ON p.team_id = t.id WHERE p.status = 'sold' "
                        'ORDER BY LOWER(p.name)').fetchall()
    cfg = {r['key']: r['value'] for r in conn.execute('SELECT key, value FROM config').fetchall()}
    conn.close()
    return jsonify({'event': {**{k: cfg.get(k) or '' for k in CARD_EVENT_KEYS},
                              'powered_by': brand_for_auction(g.auction)['powered_by']},
                    'players': [dict(r) for r in rows]})


@app.route('/api/cards/<token>/<int:player_id>', methods=['GET'])
def get_cards_card(token, player_id):
    refused = bind_cards_link(token)
    if refused:
        return refused
    return card_answer(player_id)


# ─── Player registration ───
# Players sign themselves up from one link the organiser shares, instead of a
# Google Form whose answers then have to be imported: each answer becomes a
# player in the pool at once, photo included. Like the cards link, the link
# names its auction and is signed, so it works without a login. The
# organiser opens and closes it (config registration_open), and may add
# questions of their own (registration_questions, one per line). Phone and
# email are stored like any sheet's, so they stay private (public_attributes).
_REGISTER_LINK = URLSafeSerializer(app.secret_key, salt='player-registration')
REGISTER_FIXED = ('Playing Role', 'Age', 'City')   # asked of everyone, after name and contact
REGISTER_PHOTO_MAX = 1600                           # pixels on the long side, as stored
REGISTER_PER_HOUR = 20                              # sign-ups from one address
_register_times = {}
_register_lock = threading.Lock()


def registration_path(auction_id):
    return '/register/' + _REGISTER_LINK.dumps(int(auction_id))


def registration_questions(cfg):
    return [q.strip()[:80] for q in (cfg.get('registration_questions') or '').splitlines() if q.strip()][:10]


def bind_registration_link(token):
    """Bind this request to the auction a registration link names; or the
    answer saying why the link does not work."""
    try:
        auction_id = _REGISTER_LINK.loads(token)
    except BadSignature:
        return jsonify({'error': 'bad_link',
                        'message': 'This link is not complete. Ask the organiser to send it again.'}), 404
    row = auction_row(auction_id)
    release_registry_db()
    if row is None or row['status'] in ('ended', 'purged'):
        return jsonify({'error': 'closed', 'message': 'This auction is over: registration has closed.'}), 410
    g.auction = dict(row)
    g.auction_id = g.auction['id']
    return None


def registration_photo(file):
    """A sign-up's photo as stored: a real image, turned upright, at most
    REGISTER_PHOTO_MAX pixels, re-encoded as JPEG, which also drops what the
    phone recorded inside it (where it was taken). None when it is not an
    image."""
    from PIL import Image, ImageOps
    try:
        img = Image.open(file.stream)
        img.load()
    except Exception:
        return None
    img = ImageOps.exif_transpose(img).convert('RGB')
    img.thumbnail((REGISTER_PHOTO_MAX, REGISTER_PHOTO_MAX))
    out = io.BytesIO()
    img.save(out, 'JPEG', quality=86, optimize=True)
    return out.getvalue()


def registration_allowed(address):
    now = time.monotonic()
    with _register_lock:
        recent = [t for t in _register_times.get(address, []) if now - t < 3600]
        if len(recent) >= REGISTER_PER_HOUR:
            _register_times[address] = recent
            return False
        _register_times[address] = recent + [now]
        return True


@app.route('/register/<token>')
def register_view(token):
    return render_template('register.html', token=token)


@app.route('/api/register/<token>', methods=['GET'])
def get_registration(token):
    """What the sign-up form asks, and whether it is open."""
    refused = bind_registration_link(token)
    if refused:
        return refused
    conn = get_db()
    cfg = {r['key']: r['value'] for r in conn.execute('SELECT key, value FROM config').fetchall()}
    conn.close()
    return jsonify({'event': {k: cfg.get(k) or '' for k in ('event_name', 'organisation_name', 'org_logo', 'event_banner')},
                    'open': cfg.get('registration_open') == '1',
                    'fixed': list(REGISTER_FIXED),
                    'questions': registration_questions(cfg)})


@app.route('/api/register/<token>', methods=['POST'])
def submit_registration(token):
    """One player signing up."""
    refused = bind_registration_link(token)
    if refused:
        return refused
    form = request.form
    if form.get('website'):   # a field people never see: only a spam robot fills it
        return jsonify({'success': True})
    address = (request.headers.get('X-Forwarded-For') or request.remote_addr or '').split(',')[0].strip()
    if not registration_allowed(address):
        return jsonify({'error': 'too_many', 'message': 'Too many sign-ups from this connection. Try again in an hour.'}), 429
    name = ' '.join((form.get('name') or '').split())[:80]
    phone = re.sub(r'[^\d+]', '', form.get('phone') or '')
    email = (form.get('email') or '').strip()[:120]
    if not name:
        return jsonify({'error': 'invalid', 'message': 'Enter your full name.'}), 400
    if len(re.sub(r'\D', '', phone)) < 10:
        return jsonify({'error': 'invalid', 'message': 'Enter your phone number, with at least 10 digits.'}), 400
    if email and not re.match(r'^[^@\s]+@[^@\s]+\.[^@\s]+$', email):
        return jsonify({'error': 'invalid', 'message': 'That email address does not look right.'}), 400
    if form.get('consent') != 'yes':
        return jsonify({'error': 'invalid', 'message': 'Tick the box to agree to your details being shown.'}), 400
    photo = request.files.get('photo')
    data = registration_photo(photo) if photo and photo.filename else None
    if photo and photo.filename and data is None:
        return jsonify({'error': 'invalid', 'message': 'The photo could not be read. Choose a JPG or PNG picture.'}), 400

    conn = get_db()
    cfg = {r['key']: r['value'] for r in conn.execute('SELECT key, value FROM config').fetchall()}
    if cfg.get('registration_open') != '1':
        return jsonify({'error': 'closed', 'message': 'Registration is closed. Ask the organiser.'}), 409
    if data is None and cfg.get('registration_photo_optional') != '1':
        return jsonify({'error': 'invalid', 'message': 'Add a photo of yourself: it is shown when you come up in the auction.'}), 400
    # One sign-up per phone number: the same player twice would be auctioned twice.
    last10 = re.sub(r'\D', '', phone)[-10:]
    for r in conn.execute('SELECT name, attributes FROM players').fetchall():
        try:
            attrs = json.loads(r['attributes'] or '{}')
        except Exception:
            continue
        if any(re.sub(r'\D', '', str(v))[-10:] == last10 for k, v in attrs.items() if _PRIVATE_COLUMN.search(str(k))):
            return jsonify({'error': 'duplicate', 'message': 'This phone number is already registered (as %s).' % r['name']}), 409
    attrs = {'Phone': phone}
    if email:
        attrs['Email'] = email
    for q in list(REGISTER_FIXED) + registration_questions(cfg):
        answer = ' '.join((form.get('q:' + q) or '').split())[:120]
        if answer:
            attrs[q] = answer
    attrs['Registered'] = datetime.datetime.now().strftime('%d %b %Y')
    photo_url = save_media(g.auction_id, 'players', 'reg_' + uuid.uuid4().hex[:10], data, 'jpg') if data else ''
    base = pricing_rule(pricing_from_config(cfg), None)['base']
    c = conn.cursor()
    sql = 'INSERT INTO players (name, category, base_price, photo_url, attributes) VALUES (?, ?, ?, ?, ?)'
    args = (name, '', base, photo_url, json.dumps(attrs))
    if USE_PG:
        c.execute(sql + ' RETURNING id', args)
        pid = c.fetchone()['id']
    else:
        c.execute(sql, args)
        pid = c.lastrowid
    conn.commit()
    conn.close()
    excel_backup_async(g.auction_id)
    return jsonify({'success': True, 'id': pid, 'name': name})


@app.route('/sw.js')
def service_worker():
    """The installed app's service worker (static/sw.js), served from the
    root so it covers every page."""
    resp = send_from_directory(app.static_folder, 'sw.js', mimetype='application/javascript', max_age=0)
    resp.headers['Cache-Control'] = 'no-cache'
    return resp


@app.route('/overlay')
def overlay_view():
    """A broadcast graphic for a live stream: added to OBS, vMix or a
    streaming studio as a 1920x1080 browser source (static/overlay.js)."""
    return render_template('overlay.html')

@app.route('/roster')
def roster_view():
    """Themed player-roster confirmation page. Also reachable from the setup
    wizard's review step; kept as a standalone URL for reprinting later."""
    return render_template('roster.html')

LOGIN_TRIES = 8             # wrong passwords allowed per login ID and address...
LOGIN_WINDOW_SECONDS = 600  # ...within this long
_login_failures = {}
_login_failures_lock = threading.Lock()


def _login_key(login_id):
    # Behind Render's proxy the caller is the last address it appended; the
    # earlier ones are whatever the caller claimed.
    forwarded = request.headers.get('X-Forwarded-For', '')
    ip = forwarded.split(',')[-1].strip() if forwarded else (request.remote_addr or '')
    return (login_id.lower(), ip)


def login_locked(key):
    now = time.monotonic()
    with _login_failures_lock:
        recent = [t for t in _login_failures.get(key, []) if now - t < LOGIN_WINDOW_SECONDS]
        _login_failures[key] = recent
        return len(recent) >= LOGIN_TRIES


def login_failed(key):
    with _login_failures_lock:
        _login_failures.setdefault(key, []).append(time.monotonic())


@app.route('/logout')
def logout():
    session.clear()
    return redirect('/login')

@app.route('/api/auth/login', methods=['POST'])
def auth_login():
    """Three doors. The super-admin opens the auction chooser and picks from
    there. Team owners and spectators join whichever auction is live, and their
    session is bound to it — a team password is only ever checked against its
    own auction's teams table.

    The admin door takes a login ID and password. The ID is an agency login
    (to the admin console), a client's login (to their own auctions), or one
    auction's own login (signed in as its auctioneer, bound to it directly
    with no chooser). Left blank, the password is the owner's, to the console.
    Wrong passwords are limited per login ID and address."""
    data = request.json or {}
    role = data.get('role')
    password = data.get('password', '').strip()

    if role == 'admin':
        from werkzeug.security import check_password_hash
        login_id = (data.get('login_id') or '').strip()
        key = _login_key(login_id)
        if login_locked(key):
            return jsonify({'error': 'Too many wrong passwords. Wait 10 minutes and try again.'}), 429
        if login_id:
            acct = account_by_login(login_id)
            if acct:
                if not (acct.get('password_hash') and check_password_hash(acct['password_hash'], password)):
                    login_failed(key)
                    return jsonify({'error': 'Incorrect login ID or password'}), 401
                if acct['status'] != 'active':
                    return jsonify({'error': 'This login is suspended. Contact the team that gave it to you.'}), 403
                session.clear()
                session['user'] = acct['name']
                session['role'] = acct['kind']
                session['account_id'] = acct['id']
                session['sv'] = acct['session_version']
                _update_account(acct['id'], {'last_login_at': now_local()})
                return jsonify({'success': True, 'url': '/console' if acct['kind'] == 'partner' else '/admin'})

            reg = get_registry_db()
            match = reg.execute("SELECT * FROM %s WHERE LOWER(login_id) = ?" % _registry_table(),
                                (login_id.lower(),)).fetchone()
            match = dict(match) if match else None
            if match and match.get('password_hash') and \
                    check_password_hash(match['password_hash'], password):
                # One of a client's events: open only while the client is.
                client = account_row(match.get('client_id')) if match.get('client_id') else None
                if match.get('client_id') and (client is None or client['status'] != 'active'):
                    return jsonify({'error': 'This login is suspended. Contact the team that gave it to you.'}), 403
                if client and client_standing(client)[0] == 'expired' and match['status'] == 'setup':
                    return jsonify({'error': _expired_message(client)}), 403
                session.clear()
                session['user'] = login_id
                session['role'] = 'auctioneer'
                session['auction_id'] = match['id']
                return jsonify({'success': True, 'url': '/admin'})
            login_failed(key)
            return jsonify({'error': 'Incorrect login ID or password'}), 401

        if hmac.compare_digest(password.encode(), ADMIN_PASSWORD.encode()):
            session.clear()
            session['user'] = 'admin'
            session['role'] = 'admin'
            return jsonify({'success': True, 'url': '/console'})
        login_failed(key)
        return jsonify({'error': 'Incorrect admin password'}), 401

    # One browser holds one sign-in. Opening the team or spectator view on the
    # auctioneer's own browser used to replace the auctioneer's sign-in, and
    # the next SOLD or PASS was refused (403). The auctioneer can already see
    # every team page and the live view, so their sign-in is kept.
    keep_auctioneer = session.get('role') in RUNS_AUCTIONS

    # Team owners and spectators join the event their link names (the login
    # page passes on its ?e=), or else the one auction live right now.
    event = None
    if role in ('team', 'spectator'):
        token = data.get('event') or ''
        if token:
            event_id = event_auction_id(token)
            event = auction_row(event_id) if event_id is not None else None
            if event is None or event['status'] in ('ended', 'purged'):
                return jsonify({'error': 'This event link is not valid any more. Ask the organiser for the current one.'}), 409
        else:
            event = sole_live_auction()
            if event is None:
                return jsonify({'error': 'Open the event link the organiser sent you, then sign in.'}), 409
        event = dict(event)
    screen_query = '?e=' + event_token(event['id']) if event else ''

    if role == 'team':
        auction_id = event['id']
        team_id = data.get('team_id')
        conn = open_auction_conn(auction_id)
        row = conn.execute('SELECT name, pin FROM teams WHERE id=?', (team_id,)).fetchone()
        conn.close()

        if not row:
            return jsonify({'error': 'Team not found'}), 404

        team_name = row['name']
        if not row['pin']:
            return jsonify({'error': "Ask the auctioneer for your team's PIN: it is on their Share Links."}), 401
        if pin_locked(auction_id, team_id):
            return jsonify({'error': 'Too many wrong PINs. Wait a few minutes, or ask the auctioneer.'}), 429
        if hmac.compare_digest(re.sub(r'\D', '', password), row['pin']):
            if keep_auctioneer:
                return jsonify({'success': True, 'url': f'/team/{team_id}'})
            session['user'] = team_name
            session['role'] = 'team'
            session['team_id'] = team_id
            session['auction_id'] = auction_id
            return jsonify({'success': True, 'url': f'/team/{team_id}'})
        pin_failed(auction_id, team_id)
        return jsonify({'error': "Incorrect PIN. It is the 6 digits the auctioneer sent your team."}), 401

    elif role == 'spectator':
        if keep_auctioneer:
            return jsonify({'success': True, 'url': '/live' + screen_query})
        session['user'] = 'spectator'
        session['role'] = 'viewer'
        session['auction_id'] = event['id']
        return jsonify({'success': True, 'url': '/live' + screen_query})

    return jsonify({'error': 'Invalid role'}), 400

# A team signs in with a PIN the console shows the auctioneer: six random
# digits, not the team's name, which everyone in the room knows. Wrong guesses
# are limited per team, so trying every PIN would take years.
PIN_TRIES = 8               # wrong PINs allowed per team...
PIN_WINDOW_SECONDS = 600    # ...within this long
_pin_failures = {}
_pin_failures_lock = threading.Lock()


def new_pin():
    return '%06d' % secrets.randbelow(10 ** 6)


def pin_locked(auction_id, team_id):
    now = time.monotonic()
    with _pin_failures_lock:
        recent = [t for t in _pin_failures.get((auction_id, str(team_id)), []) if now - t < PIN_WINDOW_SECONDS]
        _pin_failures[(auction_id, str(team_id))] = recent
        return len(recent) >= PIN_TRIES


def pin_failed(auction_id, team_id):
    with _pin_failures_lock:
        _pin_failures.setdefault((auction_id, str(team_id)), []).append(time.monotonic())


def team_pins(conn):
    """Every team's PIN, made now for any team without one (teams made before
    PINs existed)."""
    out = []
    for r in conn.execute('SELECT id, name, pin FROM teams ORDER BY id').fetchall():
        pin = r['pin']
        if not pin:
            pin = new_pin()
            conn.execute('UPDATE teams SET pin = ? WHERE id = ?', (pin, r['id']))
        out.append({'id': r['id'], 'name': r['name'], 'pin': pin})
    conn.commit()
    return out


@app.route('/api/teams/pins', methods=['GET'])
def get_team_pins():
    conn = get_db()
    pins = team_pins(conn)
    conn.close()
    return jsonify(pins)


@app.route('/api/teams/<int:team_id>/pin', methods=['POST'])
def renew_team_pin(team_id):
    """A new PIN for a team, when the old one went to the wrong person. Their
    phones already signed in stay signed in."""
    conn = get_db()
    pin = new_pin()
    c = conn.execute('UPDATE teams SET pin = ? WHERE id = ?', (pin, team_id))
    if c.rowcount == 0:
        conn.rollback()
        return jsonify({'error': 'Team not found'}), 404
    conn.commit()
    conn.close()
    with _pin_failures_lock:
        _pin_failures.pop((g.auction_id, str(team_id)), None)
    return jsonify({'success': True, 'id': team_id, 'pin': pin})


@app.route('/api/auth/me')
def auth_me():
    out = {
        'logged_in': bool(session.get('user')),
        'username': session.get('user'),
        'role': session.get('role'),
        'team_id': session.get('team_id'),
        'is_owner': session.get('role') == 'admin',
    }
    # A client's chooser shows how long their access lasts and how many of
    # their events are left.
    if session.get('role') == 'client':
        acct = account_row(session.get('account_id'))
        if acct:
            standing, left = client_standing(acct)
            out['account'] = {'name': acct['name'], 'valid_until': acct.get('valid_until'),
                              'standing': standing, 'days_left': left, 'is_demo': bool(acct.get('is_demo')),
                              'auction_limit': int(acct.get('auction_limit') or 0),
                              'events_used': events_used(acct['id']), 'brand': brand_of(acct)}
    return jsonify(out)


@app.route('/report')
def report_view():
    """The report is a record of a finished auction, so it stays locked until
    the organiser has clicked End Auction."""
    if not session.get('role'):
        return redirect('/login')
    if g.auction['status'] not in ('ended', 'purged'):
        return render_template('report_locked.html', auction=g.auction), 403
    return render_template('report.html')

@app.route('/api/config', methods=['GET'])
@shared_read
def get_config():
    conn = get_db()
    rows = conn.execute('SELECT * FROM config').fetchall()
    config = {r['key']: r['value'] for r in rows}
    if not sees_private():
        config = public_config(config)
    rules = conn.execute('SELECT * FROM category_rules').fetchall()
    conn.close()
    return jsonify({'config': config, 'category_rules': [dict(r) for r in rules],
                    'brand': brand_for_auction(g.auction)})

@app.route('/api/config', methods=['POST'])
def save_config():
    data = request.json
    conn = get_db()
    c = conn.cursor()
    for key, val in data.get('config', {}).items():
        c.execute('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)', (key, str(val)))
    rename_categories(c, data.get('category_renames') or {})
    # Category rules
    if 'category_rules' in data:
        c.execute('DELETE FROM category_rules')
        for rule in data['category_rules']:
            c.execute('INSERT INTO category_rules (category, base_price, min_per_team, max_per_team) VALUES (?, ?, ?, ?)',
                      (rule['category'], rule.get('base_price', 0), rule.get('min_per_team', 0), rule.get('max_per_team', 99)))
    # Teams sync if provided in wizard
    if 'teams' in data and data['teams']:
        existing = c.execute('SELECT id, name FROM teams').fetchall()
        existing_names = {t['name']: t['id'] for t in existing}
        for t in data['teams']:
            if t['name'] in existing_names:
                c.execute('UPDATE teams SET total_budget=?, color=? WHERE id=?',
                          (t['total_budget'], t.get('color', '#3b82f6'), existing_names[t['name']]))
            else:
                c.execute('INSERT INTO teams (name, total_budget, remaining_budget, color) VALUES (?, ?, ?, ?)',
                          (t['name'], t['total_budget'], t['total_budget'], t.get('color', '#3b82f6')))
    conn.commit()
    conn.close()
    return jsonify({'success': True})

def rename_categories(c, renames):
    """Categories renamed on the setup wizard's rules step ("72+" to
    "Platinum"). The players carry the analysis' label, so they are renamed
    with their category; otherwise no rule, price or quota matched them. The
    saved split remembers the names, so players a re-sync adds get them too."""
    renames = {str(old): str(new).strip() for old, new in renames.items()
               if str(new).strip() and str(old) != str(new).strip()}
    if not renames:
        return
    # In two passes, so swapping two names ("Gold" <-> "Silver") works.
    tmp = 'renaming-%s-' % uuid.uuid4().hex
    for i, old in enumerate(renames):
        c.execute('UPDATE players SET category = ? WHERE category = ?', (tmp + str(i), old))
    for i, new in enumerate(renames.values()):
        c.execute('UPDATE players SET category = ? WHERE category = ?', (new, tmp + str(i)))
    recipe = load_category_recipe(c)
    if recipe:
        # Keep one step from the analysis label to the latest name.
        prior = recipe.get('renames') or {}
        merged = {label: renames.get(name, name) for label, name in prior.items()}
        for old, new in renames.items():
            if old not in prior.values():
                merged.setdefault(old, new)
        recipe['renames'] = merged
        c.execute('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)', ('category_recipe', json.dumps(recipe)))


def confirms_wipe(password):
    """A password that allows clearing recorded sales: the wipe password, or
    the caller's own login password (an auction's own login, a client, or an
    agency login)."""
    password = password or ''
    if hmac.compare_digest(password.encode(), WIPE_PASSWORD.encode()):
        return True
    from werkzeug.security import check_password_hash
    if session.get('role') == 'auctioneer' and (g.auction or {}).get('password_hash'):
        return check_password_hash(g.auction['password_hash'], password)
    # A client or an agency login confirms with its own password: the wipe
    # password is the owner's.
    if session.get('role') in ('client', 'partner'):
        acct = account_row(session.get('account_id'))
        return bool(acct and acct.get('password_hash')) and check_password_hash(acct['password_hash'], password)
    return False


def has_sales(conn):
    return conn.execute("SELECT 1 FROM players WHERE status = 'sold' LIMIT 1").fetchone() is not None


@app.route('/api/setup/restart', methods=['POST'])
def restart_setup():
    data = request.get_json(silent=True) or {}
    wipe_all = data.get('wipe_all', False)
    if wipe_all and not confirms_wipe(data.get('password')):
        return jsonify({'error': 'Incorrect password'}), 403
    # Going back to setup undoes the sales too: once there are any, that
    # needs the password as well.
    if not wipe_all and has_sales(get_db()) and not confirms_wipe(data.get('password')):
        return jsonify({'error': 'password_required',
                        'message': 'This undoes every sale. Enter the wipe password to confirm.'}), 403
    # Keep a dated copy of the outgoing auction before erasing it.
    archive_excel_backup(g.auction_id, 'wipe' if wipe_all else 'restart')
    conn = get_db()
    c = conn.cursor()
    c.execute('INSERT OR REPLACE INTO config (key, value) VALUES ("setup_done", "false")')
    c.execute('DELETE FROM auction_state')
    c.execute('DELETE FROM action_history')
    if wipe_all:
        c.execute('DELETE FROM players')
        c.execute('DELETE FROM teams')
        c.execute('DELETE FROM category_rules')
        forget_category_recipe(c)
    else:
        c.execute('UPDATE players SET status="unsold", team_id=NULL, sold_price=NULL, sold_at=NULL')
        c.execute('UPDATE teams SET remaining_budget=total_budget')
    conn.commit()
    conn.close()
    return jsonify({'success': True})

# ─── Pricing: base price and bid increments, overall or per category ───
# Stored as JSON in the config key "pricing". Amounts are in lakhs.
#   {"mode": "same" | "category",
#    "same":       {"base": 10, "increment": 5, "steps": [{"from": 50, "increment": 10}]},
#    "categories": {"Platinum": {"base": 1, "increment": 0.5, "steps": [...]}}}
# A step applies once the bid reaches its "from" amount. static/bidding.js
# holds the same rules for the screens; keep the two in step.

def fmt_lakhs(v):
    """₹50K below one lakh, ₹1.5L from one lakh up (as static/bidding.js)."""
    v = float(v or 0)
    if v and abs(v) < 1:
        return '₹%gK' % round(v * 100, 1)
    return '₹%gL' % round(v, 2)


def _num(v, default):
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _clean_rule(rule, fallback):
    rule = rule if isinstance(rule, dict) else {}
    steps = []
    for s in rule.get('steps') or []:
        if isinstance(s, dict):
            frm, inc = _num(s.get('from'), 0), _num(s.get('increment'), 0)
            if frm > 0 and inc > 0:
                steps.append({'from': frm, 'increment': inc})
    inc = _num(rule.get('increment'), 0)
    return {'base': max(0.0, _num(rule.get('base'), fallback['base'])),
            'increment': inc if inc > 0 else fallback['increment'],
            'steps': sorted(steps, key=lambda s: s['from'])}


def bid_step_at(rule, bid):
    """The increment that raises a bid standing at `bid` (BidRules.stepAt)."""
    inc = rule['increment']
    for s in rule['steps']:
        if bid >= s['from'] - 1e-9:
            inc = s['increment']
    return inc


def next_bid(rule, bid):
    """One step up from `bid` (BidRules.up)."""
    return round(bid + bid_step_at(rule, bid), 2)


def pricing_from_config(cfg):
    """The auction's pricing. Auctions set up before per-category pricing
    fall back to their single base price and increment."""
    raw = cfg.get('pricing')
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            raw = None
    raw = raw if isinstance(raw, dict) else {}
    legacy = {'base': _num(cfg.get('common_base_price') or cfg.get('default_base_price'), 10.0),
              'increment': _num(cfg.get('bid_increment'), 2.5) or 2.5}
    same = _clean_rule(raw.get('same'), legacy)
    cats = raw.get('categories') if isinstance(raw.get('categories'), dict) else {}
    return {'mode': 'category' if raw.get('mode') == 'category' else 'same',
            'same': same,
            'categories': {str(k): _clean_rule(v, same) for k, v in cats.items()}}


def pricing_rule(pricing, category):
    """The rule a player of this category is auctioned under."""
    if pricing['mode'] == 'category' and category and category in pricing['categories']:
        return pricing['categories'][category]
    return pricing['same']


def pricing_floor(pricing):
    """The lowest base price any player is auctioned at."""
    if pricing['mode'] == 'category' and pricing['categories']:
        return min(r['base'] for r in pricing['categories'].values())
    return pricing['same']['base']


def block_player(conn, state):
    """The stored row of the player on the block. Found by id: two players
    may share a name. States saved before the id was recorded fall back to
    the name."""
    pid = str(state.get('current_player_id') or '')
    if pid.isdigit():
        row = conn.execute('SELECT * FROM players WHERE id = ?', (int(pid),)).fetchone()
        if row:
            return row
    if state.get('current_player'):
        return conn.execute('SELECT * FROM players WHERE name = ?', (state['current_player'],)).fetchone()
    return None


# auction_state keys that are console settings rather than the player on the
# block: kept when a sale, pass, undo or reset clears the stage.
STAGE_SETTINGS = ('auction_sport', 'auction_template_mode', 'auction_template', 'draw_category')
TIMER_KEYS = ('timer_seconds', 'timer_ends_at')   # the bid timer (set_auction_state)


def clear_stage(c):
    """Clear the player on the block and their result, keeping the settings."""
    c.execute('DELETE FROM auction_state WHERE key NOT IN (%s)' % ','.join('?' * len(STAGE_SETTINGS)),
              STAGE_SETTINGS)


def block_category(conn):
    """The category of the player on the block, or None between players."""
    state = {r['key']: r['value'] for r in conn.execute(
        "SELECT key, value FROM auction_state WHERE key IN ('current_player', 'category')").fetchall()}
    return (state.get('category') or None) if state.get('current_player') else None


def apply_pricing(conn, pricing=None):
    """Give every player not yet sold the base price of their category's rule.
    Does nothing for an auction that never saved pricing, so a sheet's own
    base prices stay until the admin sets prices."""
    if pricing is None:
        row = conn.execute("SELECT value FROM config WHERE key = 'pricing'").fetchone()
        if not row or not row['value']:
            return
        pricing = pricing_from_config({'pricing': row['value']})
    cats = pricing['categories'] if pricing['mode'] == 'category' else {}
    for cat, rule in cats.items():
        conn.execute("UPDATE players SET base_price = ? WHERE status != 'sold' AND category = ?",
                     (rule['base'], cat))
    if cats:
        conn.execute("UPDATE players SET base_price = ? WHERE status != 'sold' AND "
                     "(category IS NULL OR category NOT IN (%s))" % ','.join(['?'] * len(cats)),
                     [pricing['same']['base']] + list(cats))
    else:
        conn.execute("UPDATE players SET base_price = ? WHERE status != 'sold'", (pricing['same']['base'],))
    for r in conn.execute('SELECT id, category FROM category_rules').fetchall():
        conn.execute('UPDATE category_rules SET base_price = ? WHERE id = ?',
                     (pricing_rule(pricing, r['category'])['base'], r['id']))


# ─── Helper: Max Allowed Bid (reserve enough purse for remaining required slots) ───
def compute_max_bid(rem_budget, cat_counts, rules_list, config_dict, category=None):
    """A team must keep enough purse to fill its remaining squad slots at base
    price. Max bid on the current player = purse − the cost of the slots left
    after this one.

    Each slot a category minimum still requires is priced at that category's
    base price; any other slot at the lowest base price. `cat_counts` maps
    category to players the team holds. `category` is the player being bid
    on, who fills one of their own category's required slots; when it is not
    known (no player on the block) the player is assumed to fill the costliest
    one. With one base price for everyone this reduces to slots × base price.

    Returns (max_bid, target_squad, needed_players, reserved_spots,
    reserved_purse, base_price), where base_price is the current player's base
    price, or the lowest base price when no player is given."""
    pricing = pricing_from_config(config_dict)
    current_count = sum(cat_counts.values())
    total_min_required = sum(r['min_per_team'] for r in rules_list)
    configured_min = int(config_dict.get('min_players_per_team') or config_dict.get('target_squad_size') or 0)
    target_squad = configured_min if configured_min > 0 else (total_min_required if total_min_required > 0 else 10)
    floor_bp = pricing_floor(pricing)
    player_bp = pricing_rule(pricing, category)['base'] if category else floor_bp
    needed_players = max(0, target_squad - current_count)
    if needed_players <= 1:
        return round(rem_budget, 2), target_squad, needed_players, 0, 0.0, player_bp
    reserved_spots = needed_players - 1

    # Base prices of the slots category minimums still require.
    owed = {}
    for r in rules_list:
        short = max(0, (r['min_per_team'] or 0) - cat_counts.get(r['category'], 0))
        if short:
            owed[r['category']] = short
    if category in owed:
        owed[category] -= 1
    owed_prices = sorted((pricing_rule(pricing, c)['base'] for c, n in owed.items() for _ in range(n)), reverse=True)
    if not category and owed_prices:
        owed_prices = owed_prices[1:]
    owed_prices = owed_prices[:reserved_spots]
    reserved_purse = round(sum(owed_prices) + (reserved_spots - len(owed_prices)) * floor_bp, 2)
    max_bid = max(0.0, round(rem_budget - reserved_purse, 2))
    # Feasibility floor: a team must always be able to buy the current player at
    # (at least) base price if it can afford it — otherwise a budget that is too
    # small for the full squad makes every player unsellable. When the reserve
    # would push the cap below base price, allow up to base price instead.
    if rem_budget >= player_bp and max_bid < player_bp:
        max_bid = player_bp
        reserved_purse = round(rem_budget - max_bid, 2)
    return max_bid, target_squad, needed_players, reserved_spots, reserved_purse, player_bp


# ─── Helper: Format Team Metrics with Max Allowed Bid & Reserved Purse ───
def format_team_metrics(team_dict, players_list, rules_list, config_dict, category=None):
    td = dict(team_dict)
    td.pop('pin', None)   # the team's sign-in; only the console sees it (/api/teams/pins)
    players = [dict(p) for p in players_list]
    td['players'] = players
    td['player_count'] = len(players)

    cat_counts = {}
    for p in players:
        cat = p['category'] or 'Unknown'
        cat_counts[cat] = cat_counts.get(cat, 0) + 1

    fulfillment = []
    total_min_required = 0
    for rule in rules_list:
        have = cat_counts.get(rule['category'], 0)
        min_req = rule['min_per_team']
        max_req = rule['max_per_team']
        total_min_required += min_req
        fulfillment.append({
            'category': rule['category'],
            'have': have,
            'min': min_req,
            'max': max_req,
            'met': have >= min_req,
            'exceeded': have > min_req,
            'at_max': have >= max_req
        })
    td['fulfillment'] = fulfillment
    # The player on the block's category is already at this team's maximum:
    # screens show the team cannot bid, and a sale to it is refused.
    td['category_full'] = bool(category) and any(f['at_max'] for f in fulfillment if f['category'] == category)

    # Max Allowed Bid — single source of truth (shared with sell enforcement)
    rem_budget = float(td['remaining_budget'])
    max_bid, target_squad, needed_players, reserved_spots, reserved_purse, common_bp = \
        compute_max_bid(rem_budget, cat_counts, rules_list, config_dict, category)

    td['target_squad_size'] = target_squad
    td['needed_players'] = needed_players
    td['common_base_price'] = common_bp
    td['max_allowed_bid'] = max_bid
    td['reserved_spots'] = reserved_spots
    td['reserved_purse'] = reserved_purse
    td['max_bid_explanation'] = f"Purse ₹{rem_budget}L − Reserved for {reserved_spots} more spots (₹{reserved_purse}L) = Max Bid: ₹{max_bid}L"
    return td

# ─── Teams ───
def team_squad(conn, team_id):
    """A team's players: those with a team role (Captain, Owner...) first,
    then the most recent buys."""
    return conn.execute(
        "SELECT id, name, category, sold_price, photo_url, sold_at, team_role FROM players "
        "WHERE team_id = ? ORDER BY CASE WHEN COALESCE(team_role, '') = '' THEN 1 ELSE 0 END, sold_at DESC",
        (team_id,)).fetchall()

@app.route('/api/teams', methods=['GET'])
@shared_read
def get_teams():
    conn = get_db()
    teams = conn.execute('SELECT * FROM teams').fetchall()
    rules = conn.execute('SELECT * FROM category_rules').fetchall()
    rows = conn.execute('SELECT * FROM config').fetchall()
    config = {r['key']: r['value'] for r in rows}
    result = []
    for t in teams:
        result.append(format_team_metrics(t, team_squad(conn, t['id']), rules, config, block_category(conn)))
    conn.close()
    return jsonify(result)

@app.route('/api/teams', methods=['POST'])
def add_team():
    data = request.json or {}
    name = str(data.get('name') or '').strip()
    if not name:
        return jsonify({'error': 'Team name is required'}), 400
    data['name'] = name
    conn = get_db()
    c = conn.cursor()
    # A team name is unique within an auction. Setup can be submitted twice (a
    # retried or double-clicked Launch, or a reopened wizard); answering with
    # the team that already exists keeps that from creating duplicates.
    existing = c.execute('SELECT id FROM teams WHERE LOWER(name) = LOWER(?)', (name,)).fetchone()
    if existing:
        conn.close()
        return jsonify({'id': existing['id'], 'success': True, 'existing': True})
    if USE_PG:
        c.execute('INSERT INTO teams (name, total_budget, remaining_budget, color) VALUES (?, ?, ?, ?) RETURNING id',
                  (data['name'], data['total_budget'], data['total_budget'], data.get('color', '#3b82f6')))
        tid = c.fetchone()['id']
    else:
        c.execute('INSERT INTO teams (name, total_budget, remaining_budget, color) VALUES (?, ?, ?, ?)',
                  (data['name'], data['total_budget'], data['total_budget'], data.get('color', '#3b82f6')))
        tid = c.lastrowid
    conn.commit()
    conn.close()
    return jsonify({'id': tid, 'success': True})

@app.route('/api/teams/edit', methods=['POST'])
def edit_team():
    data = request.json or {}
    # Accept either `id` or `team_id`; a mismatch used to return a 500.
    tid = data.get('id', data.get('team_id'))
    if tid is None:
        return jsonify({'error': 'Team id required'}), 400

    conn = get_db()
    c = conn.cursor()
    row = c.execute('SELECT * FROM teams WHERE id=?', (tid,)).fetchone()
    if not row:
        conn.close()
        return jsonify({'error': 'Team not found'}), 404

    name = data.get('name', row['name'])
    if not str(name or '').strip():
        conn.close()
        return jsonify({'error': 'Name cannot be empty'}), 400
    try:
        total = float(data['total_budget']) if data.get('total_budget') is not None else row['total_budget']
    except (TypeError, ValueError):
        conn.close()
        return jsonify({'error': 'total_budget must be a number'}), 400
    color = data.get('color', row['color'] or '#3b82f6')

    # Changing the total purse shifts the remaining purse by the same delta,
    # so money already committed to signed players is preserved.
    c.execute('UPDATE teams SET name=?, remaining_budget=remaining_budget+(? - total_budget), total_budget=?, color=? WHERE id=?',
              (name, total, total, color, tid))
    conn.commit()
    conn.close()
    return jsonify({'success': True})

# ─── Players ───
@app.route('/api/players', methods=['GET'])
@shared_read
def get_players():
    conn = get_db()
    players = conn.execute('SELECT p.*, t.name as team_name FROM players p LEFT JOIN teams t ON p.team_id = t.id').fetchall()
    conn.close()
    private = sees_private()
    res = []
    for p in players:
        pd = dict(p)
        if private:
            try:
                pd['attributes'] = json.loads(pd['attributes']) if pd.get('attributes') else {}
            except Exception:
                pd['attributes'] = {}
        else:
            pd['attributes'] = public_attributes(pd.get('attributes'))
        res.append(pd)
    return jsonify(res)

@app.route('/api/players', methods=['POST'])
def add_player():
    data = request.json
    conn = get_db()
    c = conn.cursor()
    if data.get('base_price') in (None, ''):
        cfg = {r['key']: r['value'] for r in conn.execute('SELECT * FROM config').fetchall()}
        data['base_price'] = pricing_rule(pricing_from_config(cfg), data.get('category'))['base']
    if USE_PG:
        c.execute('INSERT INTO players (name, category, base_price, photo_url) VALUES (?, ?, ?, ?) RETURNING id',
                  (data['name'], data.get('category', ''), data.get('base_price', 0), data.get('photo_url', '')))
        pid = c.fetchone()['id']
    else:
        c.execute('INSERT INTO players (name, category, base_price, photo_url) VALUES (?, ?, ?, ?)',
                  (data['name'], data.get('category', ''), data.get('base_price', 0), data.get('photo_url', '')))
        pid = c.lastrowid
    conn.commit()
    conn.close()
    return jsonify({'id': pid, 'success': True})

@app.route('/api/players/edit', methods=['POST'])
def edit_player():
    data = request.json or {}
    # Accept either `id` or `player_id` — the rest of the API uses `player_id`,
    # and a mismatch used to raise a KeyError and return a 500.
    pid = data.get('id', data.get('player_id'))
    if pid is None:
        return jsonify({'error': 'Player id required'}), 400

    conn = get_db()
    row = conn.execute('SELECT * FROM players WHERE id=?', (pid,)).fetchone()
    if not row:
        conn.close()
        return jsonify({'error': 'Player not found'}), 404

    # Only overwrite the fields actually supplied; leave the rest untouched.
    name = data.get('name', row['name'])
    category = data.get('category', row['category'])
    try:
        base_price = float(data['base_price']) if data.get('base_price') is not None else row['base_price']
    except (TypeError, ValueError):
        conn.close()
        return jsonify({'error': 'base_price must be a number'}), 400
    if not str(name or '').strip():
        conn.close()
        return jsonify({'error': 'Name cannot be empty'}), 400

    if data.get('photo_url') is not None:
        conn.execute('UPDATE players SET name=?, category=?, base_price=?, photo_url=? WHERE id=?',
                     (name, category, base_price, data['photo_url'], pid))
    else:
        conn.execute('UPDATE players SET name=?, category=?, base_price=? WHERE id=?',
                     (name, category, base_price, pid))
    conn.commit()
    conn.close()
    return jsonify({'success': True})

@app.route('/api/players/photo/<int:player_id>', methods=['POST'])
def upload_photo(player_id):
    if 'photo' not in request.files:
        return jsonify({'error': 'No photo'}), 400
    file = request.files['photo']
    if file.filename == '':
        return jsonify({'error': 'No file'}), 400
    ext = file.filename.rsplit('.', 1)[-1].lower() if '.' in file.filename else 'jpg'
    url = save_media(g.auction_id, 'players', str(player_id), file.read(), ext)
    conn = get_db()
    conn.execute('UPDATE players SET photo_url=? WHERE id=?', (url, player_id))
    conn.commit()
    conn.close()
    return jsonify({'success': True, 'photo_url': url})

@app.route('/api/players/<int:player_id>', methods=['DELETE'])
def delete_player(player_id):
    conn = get_db()
    row = conn.execute('SELECT status FROM players WHERE id=?', (player_id,)).fetchone()
    if not row:
        conn.close()
        return jsonify({'error': 'Player not found'}), 404
    # A sold player is tied to a team's purse and squad. Refuse deletion so no
    # budget silently changes; the admin unsells first, then deletes.
    if row['status'] == 'sold':
        conn.close()
        return jsonify({'error': 'Player is sold. Unsell them first, then delete.'}), 409
    conn.execute('DELETE FROM players WHERE id=?', (player_id,))
    conn.commit()
    conn.close()
    excel_backup_async(g.auction_id)
    return jsonify({'success': True})

def read_raw_auction_file(file_storage_or_path):
    """
    Reads an Excel (.xlsx, .xls) or CSV (.csv) file.
    Returns (headers, dict_rows, raw_rows).
    """
    if isinstance(file_storage_or_path, str):
        filename = file_storage_or_path.lower()
        fileobj = open(file_storage_or_path, 'rb')
    else:
        filename = (file_storage_or_path.filename or '').lower()
        fileobj = file_storage_or_path

    raw_rows = []
    if filename.endswith('.xlsx') or filename.endswith('.xls'):
        import openpyxl
        wb = openpyxl.load_workbook(fileobj, data_only=True)
        sheet = wb.active
        for row in sheet.iter_rows(values_only=True):
            if row and any(c is not None and str(c).strip() != '' for c in row):
                raw_rows.append([c if c is not None else '' for c in row])
        if isinstance(file_storage_or_path, str):
            fileobj.close()
    else:
        if isinstance(file_storage_or_path, str):
            fileobj.close()
            with open(file_storage_or_path, 'r', encoding='utf-8', errors='ignore') as f:
                reader = csv.reader(f)
                for row in reader:
                    if row and any(str(c).strip() != '' for c in row):
                        raw_rows.append(row)
        else:
            content = fileobj.read().decode('utf-8', errors='ignore')
            stream = io.StringIO(content)
            reader = csv.reader(stream)
            for row in reader:
                if row and any(str(c).strip() != '' for c in row):
                    raw_rows.append(row)

    if not raw_rows:
        return [], [], []

    # First row as headers. A blank header becomes "Column N" and a repeated
    # one gets " (2)", so no column can overwrite another: a sheet whose own
    # header read "Column 44" once lost its photo links to an empty, unnamed
    # 44th column given the same name. Columns with no data at all are
    # dropped; they are leftovers of the form, not player details.
    headers, taken = [], set()
    for i, h in enumerate(raw_rows[0]):
        name = str(h).strip() if h is not None and str(h).strip() != '' else 'Column %d' % (i + 1)
        base, n = name, 2
        while name.lower() in taken:
            name = '%s (%d)' % (base, n)
            n += 1
        taken.add(name.lower())
        headers.append(name)
    data_rows = raw_rows[1:]
    keep = [i for i in range(len(headers))
            if any(i < len(r) and r[i] is not None and str(r[i]).strip() != '' for r in data_rows)]
    headers = [headers[i] for i in keep]

    dict_rows = []
    for r in data_rows:
        dict_rows.append({headers[j]: (r[i] if i < len(r) else '') for j, i in enumerate(keep)})

    return headers, dict_rows, data_rows


_PHOTO_LINK_RE = re.compile(
    r'(drive\.google\.com/(open\?id=|file/d/|uc\?)|googleusercontent\.com|'
    r'^https?://\S+\.(jpe?g|png|webp|gif)(\?\S*)?$)', re.I)


def pick_photo_column(headers, dict_rows, col_details):
    """The column holding player photos. Chosen by its values first: the
    column where most answers are Drive or image links, whatever its header
    says (a form's upload question can export under any heading). Failing
    that, the first header that names a photo."""
    best, best_hits = None, 0
    for h in headers:
        vals = [str(r.get(h) or '').strip() for r in dict_rows]
        vals = [v for v in vals if v]
        hits = sum(1 for v in vals if _PHOTO_LINK_RE.search(v))
        if vals and hits * 2 >= len(vals) and hits > best_hits:
            best, best_hits = h, hits
    if best:
        return best
    return next((h for h in headers if col_details[h].get('is_photo_candidate')
                 and any(str(r.get(h) or '').strip() for r in dict_rows)), None)


def pick_name_column(headers, col_details):
    """The column holding player names. A header that says "name" wins, so a
    "Player ID" column ahead of "Name" is never read as the name; an ID or
    number column is never chosen, nor a company or team name."""
    not_a_person = re.compile(r'company|organi[sz]ation|team|club|father|mother|parent|guardian|reference', re.I)
    for h in headers:
        if 'name' in h.lower() and not not_a_person.search(h):
            return h
    for h in headers:
        if 'name' in h.lower():
            return h
    looks_like_id = re.compile(r'\b(id|no|number|code|serial|sr)\b', re.I)
    return next((h for h in headers if col_details[h].get('is_name_candidate') and not looks_like_id.search(h)),
                headers[0])


def inspect_file_data(headers, dict_rows):
    """
    Inspects column types, numeric ranges, unique values, and suggestions.
    """
    column_details = {}

    for h in headers:
        values = [r.get(h) for r in dict_rows if r.get(h) is not None and str(r.get(h)).strip() != '']
        num_count = 0
        numeric_vals = []
        for v in values:
            try:
                numeric_vals.append(float(v))
                num_count += 1
            except (ValueError, TypeError):
                pass

        is_numeric = len(values) > 0 and (num_count / len(values)) >= 0.70
        h_lower = h.lower()

        detail = {
            'name': h,
            'type': 'numeric' if is_numeric else 'text',
            'sample_values': [str(v) for v in values[:6]],
            'non_empty_count': len(values),
            'is_name_candidate': any(k in h_lower for k in ['name', 'player', 'item', 'athlete', 'title', 'lot']),
            'is_age_candidate': any(k in h_lower for k in ['age', 'yr', 'dob', 'birth']) or (is_numeric and numeric_vals and 10 <= min(numeric_vals) and max(numeric_vals) <= 100),
            'is_gender_candidate': any(k in h_lower for k in ['gender', 'sex']),
            'is_role_candidate': any(k in h_lower for k in ['role', 'cat', 'position', 'type', 'class', 'dept', 'genre', 'tier']),
            'is_price_candidate': any(k in h_lower for k in ['price', 'base', 'cost', 'reserve', 'starting', 'bid', 'value']),
            'is_photo_candidate': any(k in h_lower for k in ['photo', 'image', 'picture', 'pic', 'avatar', 'img', 'selfie', 'headshot', 'url', 'link'])
        }

        if is_numeric and numeric_vals:
            detail['min'] = min(numeric_vals)
            detail['max'] = max(numeric_vals)
            detail['has_decimals'] = any(v % 1 != 0 for v in numeric_vals)
        else:
            unique_vals = []
            seen = set()
            for v in values:
                s = str(v).strip()
                if s and s not in seen:
                    seen.add(s)
                    unique_vals.append(s)
            detail['unique_values'] = unique_vals[:60]
            detail['unique_count'] = len(seen)

        column_details[h] = detail

    return column_details


def check_single_condition(row_dict, cond):
    col = cond.get('column')
    op = cond.get('operator', '==')
    target_val = cond.get('value')
    if not col or col not in row_dict:
        return False
    row_val = row_dict.get(col)
    if row_val is None or str(row_val).strip() == '':
        return False

    if op in ['==', 'equals']:
        return str(row_val).strip().lower() == str(target_val).strip().lower()
    elif op in ['!=', 'not_equals']:
        return str(row_val).strip().lower() != str(target_val).strip().lower()
    elif op == 'contains':
        return str(target_val).strip().lower() in str(row_val).strip().lower()
    elif op in ['>=', 'gte', '<=', 'lte', '>', 'gt', '<', 'lt']:
        try:
            num_r = float(row_val)
            num_t = float(target_val)
            if op in ['>=', 'gte']: return num_r >= num_t
            elif op in ['<=', 'lte']: return num_r <= num_t
            elif op in ['>', 'gt']: return num_r > num_t
            elif op in ['<', 'lt']: return num_r < num_t
        except (ValueError, TypeError):
            return False
    elif op in ['range', 'between']:
        try:
            num_r = float(row_val)
            min_v = float(cond.get('min', -999999))
            max_v = float(cond.get('max', 999999))
            return min_v <= num_r <= max_v
        except (ValueError, TypeError):
            return False
    return False


def evaluate_row_category(row_dict, rule_config, default_category='General'):
    mode = (rule_config or {}).get('mode', 'column')
    fallback = (rule_config or {}).get('fallback', default_category) or default_category

    if mode in ['multi_attribute', 'priority_rules', 'custom_rules']:
        rules = (rule_config or {}).get('rules', [])
        for r in rules:
            target_cat = (r.get('category') or r.get('name') or '').strip()
            if not target_cat:
                continue

            conditions = r.get('conditions')
            if not conditions:
                if r.get('column'):
                    conditions = [{
                        'column': r.get('column'),
                        'operator': r.get('operator', '=='),
                        'value': r.get('value'),
                        'min': r.get('min'),
                        'max': r.get('max')
                    }]
                else:
                    continue

            if all(check_single_condition(row_dict, c) for c in conditions):
                return target_cat

        return fallback

    elif mode == 'column':
        col = (rule_config or {}).get('column')
        if not col or col not in row_dict:
            return fallback
        val = str(row_dict.get(col) or '').strip()
        return val if val else fallback

    elif mode == 'numeric_brackets':
        col = (rule_config or {}).get('column')
        if not col or col not in row_dict:
            return fallback
        try:
            val = float(row_dict.get(col))
        except (ValueError, TypeError):
            return fallback

        brackets = (rule_config or {}).get('brackets', [])
        for b in brackets:
            b_name = b.get('name', '').strip()
            if not b_name:
                continue
            try:
                min_v = float(b.get('min', -999999))
            except (ValueError, TypeError):
                min_v = -999999
            try:
                max_v = float(b.get('max', 999999))
            except (ValueError, TypeError):
                max_v = 999999
            if min_v <= val <= max_v:
                return b_name
        return fallback

    elif mode == 'manual':
        return (rule_config or {}).get('default_category', default_category) or default_category

    return fallback


def parse_auction_file(file_storage, default_base_price=10.0):
    """Legacy parser preserved for simple imports"""
    headers, dict_rows, _ = read_raw_auction_file(file_storage)
    if not dict_rows:
        return []

    col_details = inspect_file_data(headers, dict_rows)
    name_col = pick_name_column(headers, col_details)
    cat_col = next((h for h in headers if col_details[h]['is_role_candidate'] and h != name_col), None)
    bp_col = next((h for h in headers if col_details[h]['is_price_candidate']), None)
    photo_col = pick_photo_column(headers, dict_rows, col_details)

    items = []
    for r in dict_rows:
        name = str(r.get(name_col) or '').strip()
        if not name:
            continue
        cat = str(r.get(cat_col) or 'General').strip() if cat_col else 'General'
        bp = default_base_price
        if bp_col and r.get(bp_col) is not None:
            try:
                bp = float(r.get(bp_col))
            except (ValueError, TypeError):
                bp = default_base_price
        photo = str(r.get(photo_col) or '').strip() if photo_col else ''
        attrs = {k: v for k, v in r.items() if v is not None and str(v).strip() != '' and k not in [name_col, photo_col]}
        items.append({'name': name, 'category': cat, 'base_price': bp, 'photo_url': photo, 'attributes': attrs})

    return items


# ─── New Dynamic File Ingestion & Category Rule Endpoints ───

# ─── Google Sheet as a player source ─────────────────────────────────────────
# A Form's responses land in a Google Sheet. Rather than exporting it to Excel
# and uploading that, the organiser pastes the sheet's link once. The sheet is
# read a single time, its rows are stored as players and its photos are pulled
# in, and the auction then runs entirely from stored data — the sheet is never
# consulted again while bidding, so a slow network or a revoked share cannot
# interrupt an event.
#
# Public-link only. Reading a private sheet needs a Google service account and
# a Cloud project, which is setup the organiser should not have to do.

_SHEET_ID_RE = re.compile(r'/spreadsheets/d/([A-Za-z0-9_-]{20,})')
_SHEET_GID_RE = re.compile(r'[#&?]gid=([0-9]+)')


class _SheetUpload:
    """Presents fetched CSV bytes the way read_raw_auction_file expects a
    Werkzeug upload to look, so the whole existing parse pipeline is reused."""
    def __init__(self, data, filename='sheet.csv'):
        self.filename = filename
        self._data = data
    def read(self):
        return self._data


def sheet_csv_urls(url):
    """The addresses to read a public sheet's tab as CSV, best first.

    /export returns every row. gviz is only the fallback: it returns just the
    rows a filter in the sheet leaves visible (a "Retained" filter once cut a
    98-player sheet to 14, and a re-sync would have offered to delete the
    rest), but it answers for some Forms response sheets where /export gives
    400."""
    match = _SHEET_ID_RE.search(url or '')
    if not match:
        return []
    gid = _SHEET_GID_RE.search(url or '')
    sid, tab = match.group(1), (gid.group(1) if gid else '0')
    return ['https://docs.google.com/spreadsheets/d/%s/export?format=csv&gid=%s' % (sid, tab),
            'https://docs.google.com/spreadsheets/d/%s/gviz/tq?tqx=out:csv&gid=%s' % (sid, tab)]


def fetch_public_sheet(url):
    """The sheet's rows as CSV bytes, every row whatever filter the sheet
    shows. Raises ValueError with a message the organiser can act on."""
    urls = sheet_csv_urls(url)
    if not urls:
        raise ValueError('That does not look like a Google Sheet link. Copy the '
                         'address from the browser while the sheet is open.')
    try:
        return _fetch_sheet_csv(urls[0])
    except ValueError:
        return _fetch_sheet_csv(urls[1])


def _fetch_sheet_csv(csv_url):
    req = _ureq.Request(csv_url, headers={
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        'Accept': 'text/csv,text/plain,*/*',
    })
    # Google occasionally drops the first connection; one retry costs a second
    # and saves the organiser from a failure they cannot act on.
    last = None
    for attempt in range(3):
        try:
            with _ureq.urlopen(req, timeout=30) as resp:
                ctype = (resp.headers.get('Content-Type') or '').split(';')[0].strip().lower()
                data = resp.read(20 * 1024 * 1024)
            break
        except _uerr.HTTPError as exc:
            if exc.code in (401, 403, 404):
                raise ValueError('That sheet is not shared publicly, or the link is wrong. '
                                 'Open it in Google Sheets, click Share, and set '
                                 '"Anyone with the link" to Viewer.')
            last = exc
        except Exception as exc:
            last = exc
    else:
        raise ValueError('Could not reach the sheet: %s' % last)
    # Google answers a private sheet with a sign-in page, not an error status,
    # so the content type is what decides this — never the status code.
    if ctype != 'text/csv':
        raise ValueError('That sheet is not shared publicly. Open it in Google '
                         'Sheets, click Share, and set "Anyone with the link" to '
                         'Viewer. Then try again.')
    if not data:
        raise ValueError('The sheet came back empty.')
    return data


def snapshot_path(auction_id, which='latest'):
    return os.path.join(DATA_DIR, 'auction_%s_source_%s.csv' % (auction_id, which))


def save_sheet_snapshot(auction_id, data):
    """Keep the fetched rows so the wizard can re-analyse without re-uploading,
    and so a later re-sync has something to compare against."""
    latest = snapshot_path(auction_id, 'latest')
    if os.path.exists(latest):
        try:
            import shutil
            shutil.copy2(latest, snapshot_path(auction_id, 'prev'))
        except Exception:
            pass
    with open(latest, 'wb') as fh:
        fh.write(data)


def load_sheet_snapshot(auction_id, which='latest'):
    path = snapshot_path(auction_id, which)
    if not os.path.exists(path):
        return None
    with open(path, 'rb') as fh:
        return fh.read()


def _norm_name(name):
    return ' '.join((name or '').split()).lower()


def parse_sheet_items(data, default_base_price):
    """Sheet rows as player dicts. Two players may share a name."""
    return parse_auction_file(_SheetUpload(data), default_base_price=default_base_price)


def occurrence_keys(names):
    """A key per row that tells same-name players apart: the name plus how
    many times it has appeared before. The second "Rahul Sharma" in a sheet
    matches the second one stored (players are stored in sheet order), so
    duplicate names line up between the sheet, the analysis and the database.
    """
    seen, keys = {}, []
    for n in names:
        base = _norm_name(n)
        keys.append('%s#%d' % (base, seen.get(base, 0)))
        seen[base] = seen.get(base, 0) + 1
    return keys


def stored_players_by_key(conn):
    """Every stored player keyed as occurrence_keys() keys sheet rows."""
    rows = [dict(r) for r in conn.execute('SELECT * FROM players ORDER BY id').fetchall()]
    return dict(zip(occurrence_keys([r['name'] for r in rows]), rows))


def _default_base_price(conn):
    row = conn.execute("SELECT value FROM config WHERE key = 'common_base_price'").fetchone()
    try:
        return float(row['value']) if row else 10.0
    except (TypeError, ValueError):
        return 10.0


def _insert_items(conn, items):
    c = conn.cursor()
    for it in items:
        c.execute('INSERT INTO players (name, category, base_price, photo_url, attributes) '
                  'VALUES (?, ?, ?, ?, ?)',
                  (it['name'], it['category'], it['base_price'], it['photo_url'],
                   json.dumps(it.get('attributes') or {})))
    existing = {r['category'] for r in conn.execute('SELECT category FROM category_rules').fetchall()}
    for cat in {it['category'] or 'General' for it in items} - existing:
        c.execute('INSERT INTO category_rules (category, base_price, min_per_team, max_per_team) '
                  'VALUES (?, ?, ?, ?)', (cat, items[0]['base_price'], 0, 99))
    conn.commit()


@app.route('/api/auction/source/import', methods=['POST'])
def import_from_sheet():
    """First read of a sheet: store the rows as players and start pulling the
    photos. Replaces whatever player pool the auction currently has."""
    url = ((request.json or {}).get('sheet_url') or '').strip()
    try:
        data = fetch_public_sheet(url)
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400

    conn = get_db()
    try:
        items = parse_sheet_items(data, _default_base_price(conn))
    except ValueError as exc:
        conn.close()
        return jsonify({'error': str(exc)}), 400
    if not items:
        conn.close()
        return jsonify({'error': 'The sheet has no player rows.'}), 400

    sold = conn.execute("SELECT COUNT(*) AS n FROM players WHERE status = 'sold'").fetchone()
    if sold and sold['n']:
        conn.close()
        return jsonify({'error': 'Players have already been sold in this auction. '
                                 'Use Re-sync to bring in changes instead.'}), 409

    conn.execute('DELETE FROM players')
    conn.execute('DELETE FROM category_rules')
    forget_category_recipe(conn)
    _insert_items(conn, items)
    conn.close()

    save_sheet_snapshot(g.auction_id, data)
    reg = get_registry_db()
    reg.execute('UPDATE %s SET sheet_url = ? WHERE id = ?' % _registry_table(), (url, g.auction_id))
    reg.commit()

    hydrate_drive_photos_async(g.auction_id)
    return jsonify({'success': True, 'count': len(items)})


@app.route('/api/auction/source/resync', methods=['POST'])
def resync_sheet():
    """Read the sheet again and report what changed, without writing anything.

    The organiser sees the differences first and applies them deliberately,
    because a sheet edited after an auction has started can contradict sales
    that have already happened.
    """
    url = ((request.json or {}).get('sheet_url') or g.auction.get('sheet_url') or '').strip()
    if not url:
        return jsonify({'error': 'This auction has no sheet linked yet.'}), 400
    try:
        data = fetch_public_sheet(url)
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400

    conn = get_db()
    try:
        items = parse_sheet_items(data, _default_base_price(conn))
    except ValueError as exc:
        conn.close()
        return jsonify({'error': str(exc)}), 400

    current = stored_players_by_key(conn)
    # Once prices are set per category, a sheet's base price column no longer
    # decides anything, so a difference there is not a change to review.
    priced = conn.execute("SELECT value FROM config WHERE key = 'pricing'").fetchone()
    # Categories made by Smart Analysis are kept, so the sheet's own category
    # column is not a change either.
    analysed = load_category_recipe(conn) is not None
    conn.close()

    incoming = dict(zip(occurrence_keys([it['name'] for it in items]), items))
    added   = [incoming[k]['name'] for k in incoming.keys() - current.keys()]
    removed_keys = current.keys() - incoming.keys()
    gone = media_lost([p.get('photo_url') for p in current.values()])
    changed, blocked = [], []
    for key in incoming.keys() & current.keys():
        new, old = incoming[key], current[key]
        diffs = []
        if not analysed and (new['category'] or '') != (old.get('category') or ''):
            diffs.append({'field': 'category', 'old': old.get('category') or '', 'new': new['category'] or ''})
        if not priced and abs(float(new['base_price'] or 0) - float(old.get('base_price') or 0)) > 0.001:
            diffs.append({'field': 'base price', 'old': old.get('base_price'), 'new': new['base_price']})
        if (new['photo_url'] or '') and not (old.get('photo_url') or ''):
            diffs.append({'field': 'photo', 'old': '', 'new': 'added'})
        elif (new['photo_url'] or '') and old.get('photo_url') in gone:
            diffs.append({'field': 'photo', 'old': 'lost in a redeploy', 'new': 'restored from sheet'})
        if not diffs:
            continue
        entry = {'name': old['name'], 'changes': diffs}
        # A sold player's terms are already settled; the sheet does not get to
        # rewrite them behind the organiser's back.
        (blocked if old.get('status') == 'sold' else changed).append(entry)

    removed = [current[k]['name'] for k in removed_keys if current[k].get('status') != 'sold']
    removed_blocked = [current[k]['name'] for k in removed_keys if current[k].get('status') == 'sold']
    for name in removed_blocked:
        blocked.append({'name': name, 'changes': [{'field': 'removed from sheet',
                                                   'old': 'in auction', 'new': 'sold, so kept'}]})

    save_sheet_snapshot(g.auction_id, data)
    return jsonify({'success': True, 'added': added, 'removed': removed,
                    'changed': changed, 'blocked': blocked,
                    'unchanged': len(incoming) - len(changed) - len(blocked)})


@app.route('/api/auction/source/apply', methods=['POST'])
def apply_sheet_changes():
    """Write the differences the organiser has just reviewed."""
    data = load_sheet_snapshot(g.auction_id)
    if data is None:
        return jsonify({'error': 'Run Re-sync first.'}), 400

    conn = get_db()
    try:
        items = parse_sheet_items(data, _default_base_price(conn))
    except ValueError as exc:
        conn.close()
        return jsonify({'error': str(exc)}), 400

    current = stored_players_by_key(conn)
    incoming = dict(zip(occurrence_keys([it['name'] for it in items]), items))
    # After Smart Analysis, players keep their analysed category and a new
    # player gets the one the same split gives them.
    recipe = load_category_recipe(conn)
    if recipe:
        for key, it in incoming.items():
            it['category'] = (current[key].get('category') if key in current
                              else category_from_recipe(recipe, it.get('attributes') or {}))
    gone = media_lost([p.get('photo_url') for p in current.values()])
    c = conn.cursor()
    added = updated = removed = 0

    for key in incoming.keys() - current.keys():
        it = incoming[key]
        c.execute('INSERT INTO players (name, category, base_price, photo_url, attributes) '
                  'VALUES (?, ?, ?, ?, ?)',
                  (it['name'], it['category'], it['base_price'], it['photo_url'],
                   json.dumps(it.get('attributes') or {})))
        added += 1

    for key in incoming.keys() & current.keys():
        old, new = current[key], incoming[key]
        if old.get('status') == 'sold':
            continue
        # A stored photo is kept (it may have been uploaded by hand); the
        # sheet's link fills in only a missing one, or one lost from disk.
        kept = old.get('photo_url') or ''
        photo = kept if kept and kept not in gone else (new['photo_url'] or kept)
        c.execute('UPDATE players SET category=?, base_price=?, photo_url=?, attributes=? WHERE id=?',
                  (new['category'], new['base_price'], photo,
                   json.dumps(new.get('attributes') or {}), old['id']))
        updated += 1

    for key in current.keys() - incoming.keys():
        if current[key].get('status') == 'sold':
            continue
        c.execute('DELETE FROM players WHERE id=?', (current[key]['id'],))
        removed += 1

    existing = {r['category'] for r in conn.execute('SELECT category FROM category_rules').fetchall()}
    for cat in {it['category'] or 'General' for it in items} - existing:
        c.execute('INSERT INTO category_rules (category, base_price, min_per_team, max_per_team) '
                  'VALUES (?, ?, ?, ?)', (cat, _default_base_price(conn), 0, 99))
    apply_pricing(conn)
    conn.commit()
    conn.close()

    hydrate_drive_photos_async(g.auction_id)
    excel_backup_async(g.auction_id)
    return jsonify({'success': True, 'added': added, 'updated': updated, 'removed': removed})


@app.route('/api/players/import', methods=['POST'])
def import_players():
    if 'file' not in request.files:
        return jsonify({'error': 'No file uploaded'}), 400
    file = request.files['file']
    if not file.filename:
        return jsonify({'error': 'Empty filename'}), 400

    conn = get_db()
    c = conn.cursor()
    cfg_bp_row = c.execute('SELECT value FROM config WHERE key="common_base_price"').fetchone()
    default_bp = float(cfg_bp_row['value']) if cfg_bp_row else 10.0

    try:
        items = parse_auction_file(file, default_base_price=default_bp)
    except Exception as e:
        conn.close()
        return jsonify({'error': f'Failed to parse file: {str(e)}'}), 400

    if not items:
        conn.close()
        return jsonify({'error': 'No valid items found in file'}), 400

    cat_counts = {}
    for it in items:
        cat = it['category'] or 'General'
        cat_counts[cat] = cat_counts.get(cat, 0) + 1

    count = 0
    for it in items:
        c.execute('INSERT INTO players (name, category, base_price, photo_url, attributes) VALUES (?, ?, ?, ?, ?)',
                  (it['name'], it['category'], it['base_price'], it['photo_url'], json.dumps(it.get('attributes') or {})))
        count += 1

    existing_rules = {r['category']: dict(r) for r in c.execute('SELECT * FROM category_rules').fetchall()}
    detected_rules = []

    for cat_name, c_cnt in cat_counts.items():
        if cat_name in existing_rules:
            rule = existing_rules[cat_name]
            rule['count'] = c_cnt
            detected_rules.append(rule)
        else:
            c.execute('INSERT INTO category_rules (category, base_price, min_per_team, max_per_team) VALUES (?, ?, ?, ?)',
                      (cat_name, default_bp, 0, 99))
            detected_rules.append({
                'category': cat_name,
                'base_price': default_bp,
                'min_per_team': 0,
                'max_per_team': 99,
                'count': c_cnt
            })

    all_rules = [dict(r) for r in c.execute('SELECT * FROM category_rules').fetchall()]

    conn.commit()
    conn.close()
    hydrate_drive_photos_async(g.auction_id)
    return jsonify({
        'success': True,
        'count': count,
        'detected_categories': detected_rules,
        'all_category_rules': all_rules
    })


@app.route('/api/players/clear_pool', methods=['POST'])
def clear_player_pool():
    conn = get_db()
    c = conn.cursor()
    c.execute('DELETE FROM players')
    c.execute('DELETE FROM category_rules')
    forget_category_recipe(c)
    conn.commit()
    conn.close()
    return jsonify({'success': True})


@app.route('/api/presets/list', methods=['GET'])
def list_presets():
    presets = [
        {'id': 'multi_age', 'name': '⭐ Multi-Sport with Age & Gender (38 Stars)', 'file': 'test_multi_sport_and_age.xlsx', 'event_name': 'Superstars All-Star Auction 2026', 'columns': ['Name', 'Age', 'Gender', 'Role', 'Base Price', 'Experience (Yrs)', 'City', 'Photo URL']},
        {'id': 'football', 'name': '⚽ Football (Soccer)', 'file': 'test_football.xlsx', 'event_name': 'Super Football League 2026', 'categories': ['Forward', 'Midfielder', 'Defender', 'Goalkeeper', 'Winger']},
        {'id': 'basketball', 'name': '🏀 Basketball', 'file': 'test_basketball.xlsx', 'event_name': 'Pro Basketball Draft 2026', 'categories': ['Point Guard', 'Shooting Guard', 'Small Forward', 'Power Forward', 'Center']},
        {'id': 'esports', 'name': '🎮 Esports / Gaming', 'file': 'test_esports.xlsx', 'event_name': 'Champions Esports Auction 2026', 'categories': ['Duelist', 'Initiator', 'Controller', 'Sentinel', 'IGL']},
        {'id': 'art', 'name': '🎨 Fine Art & Antiques', 'file': 'test_art_antiques.xlsx', 'event_name': 'Grand Heritage Art & Antiques', 'categories': ['Oil Painting', 'Sculpture', 'Vintage Watch', 'Rare Coin', 'Antique Furniture']},
        {'id': 'cricket', 'name': '🏏 Cricket 100 Players', 'file': 'test_players.csv', 'event_name': 'Premier Cricket League 2026', 'categories': ['Batsman', 'Bowler', 'All-Rounder', 'Wicket-Keeper', 'Female', '50+', 'Under-19']}
    ]
    return jsonify({'presets': presets})

@app.route('/api/presets/load', methods=['POST'])
def load_preset():
    preset_id = (request.json or {}).get('preset_id', 'football')
    preset_files = {
        'football': ('test_football.xlsx', 'Super Football League 2026'),
        'basketball': ('test_basketball.xlsx', 'Pro Basketball Draft 2026'),
        'esports': ('test_esports.xlsx', 'Champions Esports Auction 2026'),
        'art': ('test_art_antiques.xlsx', 'Grand Heritage Art & Antiques'),
        'cricket': ('test_players.csv', 'Premier Cricket League 2026')
    }

    if preset_id not in preset_files:
        return jsonify({'error': 'Preset not found'}), 404

    fname, event_name = preset_files[preset_id]
    fpath = os.path.join(os.path.dirname(os.path.abspath(__file__)), fname)
    if not os.path.exists(fpath):
        return jsonify({'error': f'File {fname} not found'}), 404

    conn = get_db()
    c = conn.cursor()

    # Clear old pool and categories for a clean preset load
    c.execute('DELETE FROM players')
    c.execute('DELETE FROM category_rules')
    forget_category_recipe(c)
    c.execute('UPDATE config SET value=? WHERE key="event_name"', (event_name,))

    cfg_bp_row = c.execute('SELECT value FROM config WHERE key="common_base_price"').fetchone()
    default_bp = float(cfg_bp_row['value']) if cfg_bp_row else 10.0

    count = 0
    cat_counts = {}

    if fname.endswith('.xlsx'):
        import openpyxl
        wb = openpyxl.load_workbook(fpath, data_only=True)
        sheet = wb.active
        rows = list(sheet.iter_rows(values_only=True))
        for r in rows[1:]:
            if not r or not r[0]: continue
            name = str(r[0]).strip()
            cat = str(r[1]).strip() if len(r) > 1 and r[1] else 'General'
            bp = float(r[2]) if len(r) > 2 and r[2] is not None else default_bp
            photo = str(r[3]).strip() if len(r) > 3 and r[3] else ''
            c.execute('INSERT INTO players (name, category, base_price, photo_url) VALUES (?, ?, ?, ?)', (name, cat, bp, photo))
            count += 1
            cat_counts[cat] = cat_counts.get(cat, 0) + 1
    elif fname.endswith('.csv'):
        with open(fpath, 'r', encoding='utf-8') as f:
            reader = csv.reader(f)
            next(reader, None)
            for r in reader:
                if not r or not r[0].strip(): continue
                name = r[0].strip()
                cat = r[1].strip() if len(r) > 1 else 'General'
                bp = float(r[2].strip()) if len(r) > 2 and r[2].strip() else default_bp
                photo = r[3].strip() if len(r) > 3 else ''
                c.execute('INSERT INTO players (name, category, base_price, photo_url) VALUES (?, ?, ?, ?)', (name, cat, bp, photo))
                count += 1
                cat_counts[cat] = cat_counts.get(cat, 0) + 1

    # Auto-populate category_rules
    detected_rules = []
    for cat_name, c_cnt in cat_counts.items():
        c.execute('INSERT INTO category_rules (category, base_price, min_per_team, max_per_team) VALUES (?, ?, ?, ?)',
                  (cat_name, default_bp, 0, 99))
        detected_rules.append({
            'category': cat_name,
            'base_price': default_bp,
            'min_per_team': 0,
            'max_per_team': 99,
            'count': c_cnt
        })

    all_rules = [dict(r) for r in c.execute('SELECT * FROM category_rules').fetchall()]

    conn.commit()
    conn.close()
    return jsonify({
        'success': True,
        'count': count,
        'event_name': event_name,
        'detected_categories': detected_rules,
        'all_category_rules': all_rules
    })

@app.route('/api/players/load_test_data', methods=['POST'])
def load_test_data():
    return load_preset()

# ─── Auction Actions ───
def add_team_logos(conn, state):
    """Add the leading bidder's and the last buyer's logo to an auction-state
    dict. Every screen that names one of those teams shows its logo beside the
    name, so it is resolved here once instead of in each screen."""
    state['bidder_team_logo'] = ''
    state['last_sold_team_logo'] = ''
    if state.get('bidder_team_id'):
        t = conn.execute('SELECT logo_url FROM teams WHERE id = ?', (state['bidder_team_id'],)).fetchone()
        state['bidder_team_logo'] = (t['logo_url'] if t else '') or ''
    if state.get('last_sold_team_name'):
        t = conn.execute('SELECT logo_url FROM teams WHERE name = ?', (state['last_sold_team_name'],)).fetchone()
        state['last_sold_team_logo'] = (t['logo_url'] if t else '') or ''
    return state


@app.route('/api/auction/state', methods=['GET'])
def get_auction_state():
    conn = get_db()
    rows = conn.execute('SELECT * FROM auction_state').fetchall()
    state = {r['key']: r['value'] for r in rows}
    if state.get('current_player'):
        p_row = block_player(conn, state)
        if p_row and p_row['attributes']:
            if sees_private():
                try:
                    state['attributes'] = json.loads(p_row['attributes'])
                except Exception:
                    state['attributes'] = {}
            else:
                state['attributes'] = public_attributes(p_row['attributes'])
    add_team_logos(conn, state)
    conn.close()
    return jsonify(state)

@app.route('/api/auction/state', methods=['POST'])
def set_auction_state():
    data = dict(request.json or {})
    # A bid names the player it was made for. One that arrives after that
    # player was sold or replaced (a slow phone, a second screen) is refused,
    # so it can never land on the next player.
    bid_for = data.pop('for_player_id', None)
    # The bid timer: {"timer": 15} starts a 15-second countdown, {"timer": 0}
    # stops it. The server keeps the moment it ends, by its own clock, so
    # every screen counts down to the same moment. A new bid restarts it; a
    # new player, a sale or a pass clears it.
    timer = data.pop('timer', None)
    for key in TIMER_KEYS:
        data.pop(key, None)   # set only from "timer", never directly
    conn = get_db()
    c = conn.cursor()
    if bid_for is not None and 'current_player' not in data:
        on_block = {r['key']: r['value'] for r in c.execute(
            "SELECT key, value FROM auction_state WHERE key IN ('current_player', 'current_player_id')").fetchall()}
        if not on_block.get('current_player') or str(on_block.get('current_player_id') or '') != str(bid_for):
            conn.rollback()
            return jsonify({'error': 'stale_bid',
                            'message': 'That bid was for a player no longer on the block.'}), 409
    # Nor does a late request put a player back on the block after their sale.
    if str(data.get('current_player_id') or '').isdigit():
        row = c.execute('SELECT name, status FROM players WHERE id = ?', (int(data['current_player_id']),)).fetchone()
        if row and row['status'] == 'sold':
            conn.rollback()
            return jsonify({'error': 'already_sold', 'message': '%s is already sold.' % row['name']}), 409
    if 'current_player' in data:
        # A new player, or none: a phone bid waiting for the last one is gone.
        c.execute("DELETE FROM auction_state WHERE key = 'bid_request'")
    now_ms = int(time.time() * 1000)
    if timer is not None:
        try:
            seconds = max(0, min(300, int(float(timer or 0))))
        except (TypeError, ValueError):
            return jsonify({'error': 'timer must be a number of seconds'}), 400
        if seconds:
            data.update(timer_seconds=seconds, timer_ends_at=now_ms + seconds * 1000)
        else:
            c.execute("DELETE FROM auction_state WHERE key IN ('timer_seconds', 'timer_ends_at')")
    elif 'current_player' in data:
        c.execute("DELETE FROM auction_state WHERE key IN ('timer_seconds', 'timer_ends_at')")
    elif 'current_bid' in data:
        running = c.execute("SELECT value FROM auction_state WHERE key = 'timer_seconds'").fetchone()
        if running:
            data['timer_ends_at'] = now_ms + int(running['value']) * 1000
        # A bid from a phone waiting for the auctioneer is overtaken by a room
        # bid at least as high.
        waiting = c.execute("SELECT value FROM auction_state WHERE key = 'bid_request'").fetchone()
        try:
            if waiting and float(json.loads(waiting['value'])['amount']) <= float(data['current_bid']) + 1e-9:
                c.execute("DELETE FROM auction_state WHERE key = 'bid_request'")
        except (ValueError, TypeError, KeyError):
            c.execute("DELETE FROM auction_state WHERE key = 'bid_request'")
    for k, v in data.items():
        c.execute('INSERT OR REPLACE INTO auction_state (key, value) VALUES (?, ?)', (k, str(v)))
    # Clear sold/passed overlay and any previous leading bidder when a new
    # player goes on the block (unless this same request sets a bidder).
    if data.get('current_player'):
        keys = ['auction_status', 'last_sold_player', 'last_sold_price', 'last_sold_team_name',
                'last_sold_team_color', 'last_sold_photo', 'last_passed_player', 'last_passed_photo',
                'bid_request']
        if 'bidder_team_id' not in data:
            keys += ['bidder_team_id', 'bidder_team_name', 'bidder_team_color']
        c.execute("DELETE FROM auction_state WHERE key IN (%s)" % ','.join(['?'] * len(keys)), keys)
    # A new player (or none) without an id must not inherit the last one's.
    if 'current_player' in data and 'current_player_id' not in data:
        c.execute("DELETE FROM auction_state WHERE key = 'current_player_id'")
    conn.commit()
    conn.close()
    return jsonify({'success': True})

# ─── Trades ───
# Sold players move between two teams at their sale prices, purses
# rebalanced: a swap, or one team passing players to another, after the
# auction or between rounds. One undo reverses a whole trade.
def move_sold_player(c, pid, from_team, to_team, price):
    """A sold player changes team at the same price: the team losing them is
    refunded it, the team gaining them pays it."""
    c.execute('UPDATE teams SET remaining_budget = remaining_budget + ? WHERE id = ?', (price, from_team))
    c.execute('UPDATE teams SET remaining_budget = remaining_budget - ? WHERE id = ?', (price, to_team))
    c.execute('UPDATE players SET team_id = ?, team_role = NULL WHERE id = ?', (to_team, pid))


def trade_problem(c, team, gets, gives, check_categories=True):
    """Why `team` cannot make this trade, as (error, message), or None: its
    purse would go below zero ("short"), or a category past its maximum
    ("category_full", which the auctioneer may override)."""
    left = float(team['remaining_budget']) + sum(p['sold_price'] or 0 for p in gives) - sum(p['sold_price'] or 0 for p in gets)
    if left < -1e-6:
        return 'short', '%s would be %s short.' % (team['name'], fmt_lakhs(-left))
    if not check_categories:
        return None
    rules = {r['category']: r['max_per_team'] for r in c.execute('SELECT category, max_per_team FROM category_rules').fetchall()}
    leaving = {p['id'] for p in gives}
    counts = {}
    for r in c.execute("SELECT id, category FROM players WHERE team_id = ? AND status = 'sold'", (team['id'],)).fetchall():
        if r['id'] not in leaving:
            counts[r['category']] = counts.get(r['category'], 0) + 1
    for p in gets:
        cap = rules.get(p['category'])
        if cap is not None and counts.get(p['category'], 0) >= cap:
            return 'category_full', '%s already has %d of %d %s players.' % (team['name'], counts.get(p['category'], 0), cap, p['category'])
        counts[p['category']] = counts.get(p['category'], 0) + 1
    return None


@app.route('/api/trade', methods=['POST'])
def record_trade():
    """Two teams swap sold players, or one passes players to the other, at
    their sale prices; each purse pays for what it gains and is refunded what
    it gives. Checked against both purses and category maximums."""
    data = request.get_json(silent=True) or {}
    try:
        a_id, b_id = int(data.get('team_a')), int(data.get('team_b'))
        give_a = [int(x) for x in data.get('from_a') or []]
        give_b = [int(x) for x in data.get('from_b') or []]
    except (TypeError, ValueError):
        return jsonify({'error': 'Choose two teams and the players they trade'}), 400
    if a_id == b_id or not (give_a or give_b):
        return jsonify({'error': 'Choose two different teams and at least one player'}), 400
    conn = get_db()
    c = conn.cursor()
    a = c.execute('SELECT * FROM teams WHERE id = ?', (a_id,)).fetchone()
    b = c.execute('SELECT * FROM teams WHERE id = ?', (b_id,)).fetchone()
    if not a or not b:
        return jsonify({'error': 'Team not found'}), 404
    def sold_to(ids, team):
        rows = [dict(r) for r in c.execute('SELECT * FROM players WHERE id IN (%s)' % ','.join('?' * len(ids)), ids).fetchall()] if ids else []
        if len(rows) != len(set(ids)) or any(r['status'] != 'sold' or int(r['team_id'] or 0) != int(team['id']) for r in rows):
            return None
        return rows
    out_a, out_b = sold_to(give_a, a), sold_to(give_b, b)
    if out_a is None or out_b is None:
        return jsonify({'error': 'Each player must be in the squad of the team giving them'}), 400
    check = not data.get('override_category_max')
    why = trade_problem(c, a, out_b, out_a, check) or trade_problem(c, b, out_a, out_b, check)
    if why:
        return jsonify({'error': why[0], 'message': why[1]}), 409
    batch = uuid.uuid4().hex
    for p, frm, to in [(p, a, b) for p in out_a] + [(p, b, a) for p in out_b]:
        move_sold_player(c, p['id'], frm['id'], to['id'], p['sold_price'] or 0)
        c.execute('''INSERT INTO action_history
            (action_type, player_id, player_name, old_team_id, new_team_id, old_sold_price, new_sold_price, old_status, new_status, base_price, category, photo_url, batch)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
            ('trade', p['id'], p['name'], frm['id'], to['id'], p['sold_price'], p['sold_price'], 'sold', 'sold',
             p['base_price'], p['category'], p['photo_url'], batch))
    conn.commit()
    conn.close()
    excel_backup_async(g.auction_id)
    return jsonify({'success': True})


# ─── Bids from team owners' phones ───
# The auctioneer chooses (config team_bidding): "off", phones only watch;
# "confirm", a phone's bid waits for the auctioneer to accept it on the stage
# or the control phone (only the highest waiting bid is kept); "auto", it
# stands at once. The server decides what a bid may be: always the next step
# above the standing bid (or, with no bid yet, the base price), never past
# the team's limit or into a full category. Changes take turns, so two teams
# tapping the same amount at once cannot both win: the second is told the
# bid moved.
TEAM_BIDDING_MODES = ('off', 'confirm', 'auto')


def bid_standing(state):
    """(the amount a phone bid must be, the waiting phone bid or None)."""
    waiting = None
    try:
        waiting = json.loads(state['bid_request']) if state.get('bid_request') else None
    except ValueError:
        waiting = None
    return waiting


def apply_bid(c, amount, team):
    """Make `team` the leader at `amount`, restarting a running timer."""
    for k, v in (('current_bid', amount), ('bidder_team_id', team['id']), ('bidder_team_name', team['name']),
                 ('bidder_team_color', team['color'] or '#3b82f6')):
        c.execute('INSERT OR REPLACE INTO auction_state (key, value) VALUES (?, ?)', (k, str(v)))
    running = c.execute("SELECT value FROM auction_state WHERE key = 'timer_seconds'").fetchone()
    if running:
        c.execute("INSERT OR REPLACE INTO auction_state (key, value) VALUES ('timer_ends_at', ?)",
                  (str(int(time.time() * 1000) + int(running['value']) * 1000),))
    c.execute("DELETE FROM auction_state WHERE key = 'bid_request'")


def check_phone_bid(c, cfg, state, team, amount):
    """Why `team` may not bid `amount` on the player on the block now, as
    (error, message, next amount) — or None when it may."""
    if not state.get('current_player'):
        return 'no_player', 'Nobody is on the block.', None
    rule = pricing_rule(pricing_from_config(cfg), state.get('category') or None)
    current = _num(state.get('current_bid'), 0.0)
    waiting = bid_standing(state)
    if waiting:
        current = max(current, _num(waiting.get('amount'), 0.0))
    opening = not state.get('bidder_team_id') and not waiting
    expected = round(current, 2) if opening else next_bid(rule, current)
    if str(state.get('bidder_team_id') or '') == str(team['id']):
        return 'leading', 'You already lead this bid.', expected
    if waiting and str(waiting.get('team_id')) == str(team['id']) and abs(_num(waiting.get('amount'), 0) - current) < 1e-6:
        return 'waiting', 'Your bid is waiting for the auctioneer.', expected
    if abs(amount - expected) > 1e-6:
        return 'bid_moved', 'The bid moved: the next bid is %s.' % fmt_lakhs(expected), expected
    rules = c.execute('SELECT * FROM category_rules').fetchall()
    metrics = format_team_metrics(team, team_squad(c, team['id']), rules, cfg, state.get('category') or None)
    if metrics['category_full']:
        return 'category_full', 'Your %s slots are full.' % state.get('category'), expected
    if amount > metrics['max_allowed_bid'] + 1e-6:
        return 'over_limit', '%s is above your limit of %s.' % (fmt_lakhs(amount), fmt_lakhs(metrics['max_allowed_bid'])), expected
    return None


@app.route('/api/bid', methods=['POST'])
def team_bid():
    """A team owner bids from their phone, for their own team."""
    data = request.get_json(silent=True) or {}
    team_id = session.get('team_id') if session.get('role') == 'team' else data.get('team_id')
    try:
        amount = round(float(data.get('amount')), 2)
    except (TypeError, ValueError):
        return jsonify({'error': 'invalid', 'message': 'A bid needs an amount.'}), 400
    conn = get_db()
    c = conn.cursor()
    cfg = {r['key']: r['value'] for r in c.execute('SELECT key, value FROM config').fetchall()}
    mode = cfg.get('team_bidding') or 'off'
    if mode not in ('confirm', 'auto'):
        return jsonify({'error': 'off', 'message': 'Bidding from phones is off: raise your paddle in the room.'}), 403
    team = c.execute('SELECT * FROM teams WHERE id = ?', (team_id,)).fetchone()
    if not team:
        return jsonify({'error': 'invalid', 'message': 'Team not found.'}), 404
    state = {r['key']: r['value'] for r in c.execute('SELECT key, value FROM auction_state').fetchall()}
    if str(data.get('for_player_id') or '') != str(state.get('current_player_id') or ''):
        return jsonify({'error': 'stale_bid', 'message': 'That player is no longer on the block.'}), 409
    refused = check_phone_bid(c, cfg, state, team, amount)
    if refused:
        conn.rollback()
        return jsonify({'error': refused[0], 'message': refused[1], 'next': refused[2]}), 409
    if mode == 'auto':
        apply_bid(c, amount, team)
    else:
        c.execute("INSERT OR REPLACE INTO auction_state (key, value) VALUES ('bid_request', ?)", (json.dumps({
            'team_id': team['id'], 'team_name': team['name'], 'team_color': team['color'] or '#3b82f6',
            'team_logo': team['logo_url'] or '', 'amount': amount, 'player_id': state.get('current_player_id')}),))
    conn.commit()
    conn.close()
    return jsonify({'success': True, 'mode': mode, 'amount': amount})


@app.route('/api/bid/answer', methods=['POST'])
def answer_bid():
    """The auctioneer accepts or rejects the phone bid waiting for them."""
    data = request.get_json(silent=True) or {}
    conn = get_db()
    c = conn.cursor()
    state = {r['key']: r['value'] for r in c.execute('SELECT key, value FROM auction_state').fetchall()}
    waiting = bid_standing(state)
    if not waiting or str(waiting.get('player_id')) != str(data.get('for_player_id') or ''):
        conn.rollback()
        return jsonify({'error': 'none', 'message': 'That bid is no longer waiting.'}), 409
    if data.get('accept'):
        team = c.execute('SELECT * FROM teams WHERE id = ?', (waiting['team_id'],)).fetchone()
        amount = _num(waiting.get('amount'), 0.0)
        cfg = {r['key']: r['value'] for r in c.execute('SELECT key, value FROM config').fetchall()}
        rules = c.execute('SELECT * FROM category_rules').fetchall()
        metrics = format_team_metrics(team, team_squad(c, team['id']), rules, cfg, state.get('category') or None) if team else None
        if not team or amount <= _num(state.get('current_bid'), 0.0) - 1e-6 and state.get('bidder_team_id') \
                or metrics['category_full'] or amount > metrics['max_allowed_bid'] + 1e-6:
            c.execute("DELETE FROM auction_state WHERE key = 'bid_request'")
            conn.commit()
            return jsonify({'error': 'invalid', 'message': 'That bid no longer stands, so it was dropped.'}), 409
        apply_bid(c, amount, team)
    else:
        c.execute("DELETE FROM auction_state WHERE key = 'bid_request'")
    conn.commit()
    conn.close()
    return jsonify({'success': True})


@app.route('/api/sell_player', methods=['POST'])
def sell_player():
    data = request.json or {}
    pid, tid = data.get('player_id'), data.get('team_id')
    if pid is None or tid is None:
        return jsonify({'error': 'player_id and team_id are required'}), 400
    try:
        price = float(data.get('sold_price'))
    except (TypeError, ValueError):
        return jsonify({'error': 'sold_price must be a number'}), 400
    if price < 0:
        return jsonify({'error': 'sold_price cannot be negative'}), 400

    conn = get_db()
    c = conn.cursor()
    player = c.execute('SELECT * FROM players WHERE id=?', (pid,)).fetchone()
    if not player:
        conn.close()
        return jsonify({'error': 'Player not found'}), 404
    team = c.execute('SELECT * FROM teams WHERE id=?', (tid,)).fetchone()
    if not team:
        conn.close()
        return jsonify({'error': 'Team not found'}), 404
    # Selling an already-sold player would double-charge and corrupt undo history
    if player['status'] == 'sold':
        conn.close()
        return jsonify({'error': '%s is already sold. Undo the previous sale first.' % player['name']}), 409

    # ── Enforce Max Allowed Bid (reserve purse for remaining required slots) ──
    # This also guarantees the team's purse can never go negative.
    rules = c.execute('SELECT * FROM category_rules').fetchall()
    cfg_rows = c.execute('SELECT * FROM config').fetchall()
    cfg = {r['key']: r['value'] for r in cfg_rows}
    cat_counts = {r['category'] or 'Unknown': r['n'] for r in c.execute(
        "SELECT category, COUNT(*) as n FROM players WHERE team_id=? AND status='sold' GROUP BY category", (tid,)).fetchall()}
    rem_budget = float(team['remaining_budget'])
    max_bid, _tsq, _need, reserved_spots, reserved_purse, _bp = \
        compute_max_bid(rem_budget, cat_counts, [dict(r) for r in rules], cfg, player['category'])
    if price > max_bid + 1e-6:
        conn.close()
        if reserved_purse > 0:
            msg = ('%s is above the %s limit for %s: %s must stay in their purse to fill '
                   '%d more squad %s at base price.'
                   % (fmt_lakhs(price), fmt_lakhs(max_bid), team['name'], fmt_lakhs(reserved_purse),
                      reserved_spots, 'slot' if reserved_spots == 1 else 'slots'))
        else:
            msg = ('%s is above what %s has left: %s.'
                   % (fmt_lakhs(price), team['name'], fmt_lakhs(max_bid)))
        return jsonify({'error': msg}), 400

    # A category's maximum per team. The hammer may already have fallen in the
    # room, so the console can still record such a sale, but only on purpose
    # (override_category_max, after the auctioneer confirms), never by a slip.
    rule = next((r for r in rules if r['category'] == player['category']), None)
    if rule and rule['max_per_team'] is not None and not data.get('override_category_max'):
        have = cat_counts.get(player['category'] or 'Unknown', 0)
        if have >= rule['max_per_team']:
            conn.close()
            return jsonify({'error': 'category_full',
                            'message': '%s already has %d of %d %s players.'
                                       % (team['name'], have, rule['max_per_team'], player['category'])}), 409

    # Record in action_history for multi-level undo
    c.execute('''INSERT INTO action_history 
        (action_type, player_id, player_name, old_team_id, new_team_id, old_sold_price, new_sold_price, old_status, new_status, base_price, category, photo_url)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
        ('sell', pid, player['name'], player['team_id'], tid, player['sold_price'], price, player['status'], 'sold', player['base_price'], player['category'], player['photo_url']))

    # Conditional on still-unsold to close the check-then-act race: two SOLD
    # taps (double-tap, or two control devices) could otherwise both pass the
    # status check above and double-charge the team. If another action won the
    # race, this updates 0 rows — roll back (discarding the history row too).
    c.execute('UPDATE players SET status="sold", team_id=?, sold_price=?, sold_at=CURRENT_TIMESTAMP WHERE id=? AND status != \'sold\'', (tid, price, pid))
    if c.rowcount == 0:
        conn.rollback()
        conn.close()
        return jsonify({'error': '%s was just sold by another action. Refresh and try again.' % player['name']}), 409
    c.execute('UPDATE teams SET remaining_budget=remaining_budget-? WHERE id=?', (price, tid))
    # Clear player-specific auction state but preserve stage settings (sport, template mode)
    clear_stage(c)
    # Write SOLD state so Cinematic Stage can show the sold overlay
    c.execute("INSERT OR REPLACE INTO auction_state (key, value) VALUES ('auction_status', 'sold')")
    c.execute("INSERT OR REPLACE INTO auction_state (key, value) VALUES ('last_sold_player', ?)", (player['name'],))
    c.execute("INSERT OR REPLACE INTO auction_state (key, value) VALUES ('last_sold_price', ?)", (str(price),))
    c.execute("INSERT OR REPLACE INTO auction_state (key, value) VALUES ('last_sold_team_name', ?)", (team['name'] if team else '',))
    c.execute("INSERT OR REPLACE INTO auction_state (key, value) VALUES ('last_sold_team_color', ?)", (team['color'] if team else '#3b82f6',))
    c.execute("INSERT OR REPLACE INTO auction_state (key, value) VALUES ('last_sold_photo', ?)", (player['photo_url'] or '',))
    c.execute("INSERT OR REPLACE INTO auction_state (key, value) VALUES ('last_sold_player_id', ?)", (str(pid),))
    conn.commit()
    webhook = auction_sheets_webhook(conn)
    conn.close()
    excel_backup_async(g.auction_id)
    # Push to Google Sheets in background (non-blocking)
    sheets_push_async(webhook, {
        'player_name': player['name'],
        'category':    player['category'] or '',
        'base_price':  player['base_price'],
        'sold_price':  price,
        'team_name':   team['name'] if team else '',
        'sold_at':     str(__import__('datetime').datetime.now()),
    })
    return jsonify({'success': True})

@app.route('/api/undo', methods=['POST'])
def undo_last_sale():
    conn = get_db()
    c = conn.cursor()

    # Check action_history stack first
    last_action = c.execute('SELECT * FROM action_history ORDER BY id DESC LIMIT 1').fetchone()

    # A trade is undone whole: every player it moved goes back.
    if last_action and dict(last_action).get('batch'):
        batch = dict(last_action)['batch']
        moved = [dict(r) for r in c.execute('SELECT * FROM action_history WHERE batch = ? ORDER BY id DESC', (batch,)).fetchall()]
        for act in moved:
            move_sold_player(c, act['player_id'], act['new_team_id'], act['old_team_id'], act['new_sold_price'] or 0)
        c.execute('DELETE FROM action_history WHERE batch = ?', (batch,))
        rem_history = c.execute('SELECT COUNT(*) as c FROM action_history').fetchone()['c']
        conn.commit()
        conn.close()
        excel_backup_async(g.auction_id)
        names = ', '.join(a['player_name'] or '' for a in reversed(moved))
        return jsonify({'success': True, 'player_name': 'the trade of ' + names, 'remaining_undos': rem_history})

    if last_action:
        act = dict(last_action)
        pid = act['player_id']

        if act['action_type'] in ('sell',):
            # Refund buying team
            if act['new_team_id'] and act['new_sold_price']:
                c.execute('UPDATE teams SET remaining_budget=remaining_budget+? WHERE id=?', (act['new_sold_price'], act['new_team_id']))
            # Restore player old status/team/price
            c.execute('UPDATE players SET status=?, team_id=?, sold_price=?, sold_at=NULL WHERE id=?',
                      (act['old_status'] or 'unsold', act['old_team_id'], act['old_sold_price'], pid))

        elif act['action_type'] == 'pass':
            # Restore player to unsold — no money involved
            c.execute('UPDATE players SET status="unsold", team_id=NULL, sold_price=NULL WHERE id=?', (pid,))

        elif act['action_type'] == 'edit_sale':
            # Revert team balances
            if act['new_team_id'] and act['new_sold_price']:
                c.execute('UPDATE teams SET remaining_budget=remaining_budget+? WHERE id=?', (act['new_sold_price'], act['new_team_id']))
            if act['old_team_id'] and act['old_sold_price']:
                c.execute('UPDATE teams SET remaining_budget=remaining_budget-? WHERE id=?', (act['old_sold_price'], act['old_team_id']))
            # Restore player. A player who was not with a team has no role.
            c.execute('UPDATE players SET status=?, team_id=?, sold_price=?, '
                      "team_role = CASE WHEN ? = 'sold' THEN team_role ELSE NULL END WHERE id=?",
                      (act['old_status'], act['old_team_id'], act['old_sold_price'], act['old_status'], pid))

        # Remove this action from history stack
        c.execute('DELETE FROM action_history WHERE id=?', (act['id'],))

        restored_bid = act['new_sold_price'] if act['new_sold_price'] is not None else act['base_price'] or 0
        # Undoing a SOLD or PASS puts the player back under the hammer. Undoing
        # a squad correction or allotment only reverts it: the player being
        # auctioned right now stays on the stage.
        if act['action_type'] != 'edit_sale':
            clear_stage(c)
            c.execute('INSERT OR REPLACE INTO auction_state (key, value) VALUES ("current_player", ?)', (act['player_name'] or '',))
            c.execute('INSERT OR REPLACE INTO auction_state (key, value) VALUES ("current_player_id", ?)', (str(pid),))
            c.execute('INSERT INTO auction_state (key, value) VALUES ("current_bid", ?)', (str(restored_bid),))
            c.execute('INSERT INTO auction_state (key, value) VALUES ("category", ?)', (act['category'] or '',))
            c.execute('INSERT INTO auction_state (key, value) VALUES ("base_price", ?)', (str(act['base_price'] or 0),))
            c.execute('INSERT INTO auction_state (key, value) VALUES ("photo_url", ?)', (act['photo_url'] or '',))

        player_row = c.execute('SELECT * FROM players WHERE id=?', (pid,)).fetchone()
        player_dict = dict(player_row) if player_row else {'id': pid, 'name': act['player_name'], 'category': act['category'], 'base_price': act['base_price'], 'photo_url': act['photo_url']}

        rem_history = c.execute('SELECT COUNT(*) as c FROM action_history').fetchone()['c']
        conn.commit()
        conn.close()
        excel_backup_async(g.auction_id)
        return jsonify({
            'success': True,
            'player': player_dict,
            'restored_bid': restored_bid,
            'player_name': act['player_name'],
            'remaining_undos': rem_history
        })
    else:
        # Fallback to last sold player in players table
        last = c.execute('SELECT * FROM players WHERE status="sold" AND sold_at IS NOT NULL ORDER BY sold_at DESC LIMIT 1').fetchone()
        if not last:
            conn.close()
            return jsonify({'success': False, 'error': 'Nothing to undo'})

        c.execute('UPDATE teams SET remaining_budget=remaining_budget+? WHERE id=?', (last['sold_price'], last['team_id']))
        c.execute('UPDATE players SET status="unsold", team_id=NULL, sold_price=NULL, sold_at=NULL WHERE id=?', (last['id'],))

        # Restore to auction state
        clear_stage(c)
        c.execute('INSERT OR REPLACE INTO auction_state (key, value) VALUES ("current_player", ?)', (last['name'],))
        c.execute('INSERT OR REPLACE INTO auction_state (key, value) VALUES ("current_player_id", ?)', (str(last['id']),))
        restored_bid = last['sold_price'] or last['base_price'] or 0
        c.execute('INSERT INTO auction_state (key, value) VALUES ("current_bid", ?)', (str(restored_bid),))
        c.execute('INSERT INTO auction_state (key, value) VALUES ("category", ?)', (last['category'] or '',))
        c.execute('INSERT INTO auction_state (key, value) VALUES ("base_price", ?)', (str(last['base_price'] or 0),))
        c.execute('INSERT INTO auction_state (key, value) VALUES ("photo_url", ?)', (last['photo_url'] or '',))

        player_dict = dict(last)
        player_dict['status'] = 'unsold'
        player_dict['team_id'] = None
        player_dict['sold_price'] = None

        conn.commit()
        conn.close()
        excel_backup_async(g.auction_id)
        return jsonify({
            'success': True,
            'player': player_dict,
            'restored_bid': restored_bid,
            'player_name': last['name'],
            'remaining_undos': 0
        })

@app.route('/api/players/edit_sale', methods=['POST'])
def edit_player_sale():
    """Set a player's team and price directly, outside the bidding: allot a
    retained player to a team before the auction, move a sale, or return a
    player to the pool. Purses are rebalanced and the change can be undone."""
    data = request.json or {}
    pid = data.get('player_id')
    name = data.get('name')
    category = data.get('category')
    photo_url = data.get('photo_url')
    new_status = data.get('status', 'unsold')  # 'sold' or 'unsold'
    # Free text the admin types: Captain, Owner, Mentor... Kept only while
    # the player is with a team.
    team_role = str(data.get('team_role') or '').strip()[:40] or None
    if new_status not in ('sold', 'unsold'):
        return jsonify({'error': "status must be 'sold' or 'unsold'"}), 400
    try:
        base_price = float(data['base_price']) if data.get('base_price') is not None else None
        new_sold_price = float(data['sold_price']) if data.get('sold_price') not in (None, '') else None
        new_team_id = int(data['team_id']) if data.get('team_id') else None
    except (TypeError, ValueError):
        return jsonify({'error': 'team_id, base_price and sold_price must be numbers'}), 400

    conn = get_db()
    c = conn.cursor()
    old_p = c.execute('SELECT * FROM players WHERE id=?', (pid,)).fetchone()
    if not old_p:
        conn.close()
        return jsonify({'error': 'Player not found'}), 404

    old_status = old_p['status']
    old_team_id = old_p['team_id'] if old_status == 'sold' else None
    old_sold_price = (old_p['sold_price'] or 0) if old_status == 'sold' else 0
    if base_price is None:
        base_price = old_p['base_price'] or 0

    if new_status == 'sold':
        if new_team_id is None or new_sold_price is None:
            conn.close()
            return jsonify({'error': 'Choose a team and a price'}), 400
        if new_sold_price < 0:
            conn.close()
            return jsonify({'error': 'Price cannot be negative'}), 400
        team = c.execute('SELECT * FROM teams WHERE id=?', (new_team_id,)).fetchone()
        if not team:
            conn.close()
            return jsonify({'error': 'Team not found'}), 404
        # The purse may not go negative. A move within the same team only
        # charges the difference, since the old price is refunded first.
        available = float(team['remaining_budget'] or 0)
        if old_team_id == new_team_id:
            available += old_sold_price
        if new_sold_price > available + 1e-6:
            conn.close()
            return jsonify({'error': '%s has only %s left in the purse.' % (team['name'], fmt_lakhs(available))}), 400
    else:
        new_team_id, new_sold_price, team_role = None, None, None

    # Record in history for undo
    c.execute('''INSERT INTO action_history 
        (action_type, player_id, player_name, old_team_id, new_team_id, old_sold_price, new_sold_price, old_status, new_status, base_price, category, photo_url)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
        ('edit_sale', pid, name or old_p['name'], old_team_id, new_team_id, old_sold_price, new_sold_price, old_status, new_status, base_price, category or old_p['category'], photo_url or old_p['photo_url']))

    # Rebalance team budgets: refund the old team, then charge the new one.
    if old_team_id and old_sold_price > 0:
        c.execute('UPDATE teams SET remaining_budget = remaining_budget + ? WHERE id = ?', (old_sold_price, old_team_id))
    if new_team_id and new_sold_price > 0:
        c.execute('UPDATE teams SET remaining_budget = remaining_budget - ? WHERE id = ?', (new_sold_price, new_team_id))

    c.execute('''UPDATE players SET 
        name = ?, 
        category = ?, 
        base_price = ?, 
        photo_url = COALESCE(?, photo_url),
        status = ?, 
        team_id = ?, 
        sold_price = ?,
        team_role = ?,
        sold_at = CASE WHEN ? = 'sold' THEN COALESCE(sold_at, CURRENT_TIMESTAMP) ELSE NULL END
        WHERE id = ?''',
        (name or old_p['name'], category if category is not None else old_p['category'], base_price, photo_url,
         new_status, new_team_id, new_sold_price, team_role, new_status, pid))

    conn.commit()
    conn.close()
    excel_backup_async(g.auction_id)
    return jsonify({'success': True})

@app.route('/api/reset', methods=['POST'])
def reset_auction():
    """Undo every sale and refill every purse. One mistaken click would wipe
    an auction's results, so once there are sales it needs the password."""
    conn = get_db()
    if has_sales(conn) and not confirms_wipe((request.get_json(silent=True) or {}).get('password')):
        return jsonify({'error': 'password_required',
                        'message': 'Resetting undoes every sale. Enter the wipe password to confirm.'}), 403
    # Archive first: clearing every sale would otherwise overwrite the backup
    # of a finished auction with an empty snapshot.
    archive_excel_backup(g.auction_id, 'reset')
    c = conn.cursor()
    c.execute('UPDATE players SET status="unsold", team_id=NULL, sold_price=NULL, sold_at=NULL, team_role=NULL')
    c.execute('UPDATE teams SET remaining_budget=total_budget')
    clear_stage(c)
    c.execute('DELETE FROM action_history')
    conn.commit()
    conn.close()
    excel_backup_async(g.auction_id)
    return jsonify({'success': True})

# ─── Google Sheets sync ───
@app.route('/api/sheets/sync_all', methods=['POST'])
def sheets_sync_all():
    """Push every sold player to Google Sheets (full re-sync)."""
    conn = get_db()
    rows = conn.execute('''
        SELECT p.name, p.category, p.base_price, p.sold_price, t.name as team_name, p.sold_at
        FROM players p JOIN teams t ON p.team_id = t.id
        WHERE p.status = 'sold' ORDER BY p.sold_at
    ''').fetchall()
    webhook = auction_sheets_webhook(conn)
    conn.close()
    count = 0
    for r in rows:
        rd = dict(r)
        sheets_push_async(webhook, {
            'player_name': rd['name'],
            'category':    rd['category'] or '',
            'base_price':  rd['base_price'],
            'sold_price':  rd['sold_price'],
            'team_name':   rd['team_name'] or '',
            'sold_at':     str(rd['sold_at'] or ''),
        })
        count += 1
    return jsonify({'success': True, 'synced': count})

@app.route('/api/stats', methods=['GET'])
def get_stats():
    conn = get_db()
    total = conn.execute('SELECT COUNT(*) as c FROM players').fetchone()['c']
    sold = conn.execute('SELECT COUNT(*) as c FROM players WHERE status="sold"').fetchone()['c']
    unsold = conn.execute("SELECT COUNT(*) as c FROM players WHERE status IN ('unsold','passed')").fetchone()['c']
    spent = conn.execute('SELECT COALESCE(SUM(sold_price),0) as s FROM players WHERE status="sold"').fetchone()['s']
    
    # Category spending analytics
    cats = conn.execute('''
        SELECT category, 
               COUNT(*) as total, 
               SUM(CASE WHEN status="sold" THEN 1 ELSE 0 END) as sold_count,
               COALESCE(SUM(CASE WHEN status="sold" THEN sold_price ELSE 0 END), 0) as total_spent,
               COALESCE(AVG(CASE WHEN status="sold" THEN sold_price ELSE NULL END), 0) as avg_price
        FROM players 
        WHERE category IS NOT NULL AND category != ''
        GROUP BY category
    ''').fetchall()
    
    cat_analytics = []
    for c in cats:
        cd = dict(c)
        cd['percent_of_total'] = round((cd['total_spent'] / spent * 100), 1) if spent > 0 else 0
        cd['avg_price'] = round(cd['avg_price'], 1)
        cat_analytics.append(cd)
        
    conn.close()
    return jsonify({
        'total_players': total,
        'sold': sold,
        'unsold': unsold,
        'total_spent': spent,
        # `live_data.stats` reports the same figures as `total`/`spent`.
        # Both spellings are served here so either convention works.
        'total': total,
        'spent': spent,
        'categories': cat_analytics
    })

# ─── Logo / Banner Uploads ───
@app.route('/api/config/banner', methods=['POST'])
def upload_banner():
    if 'banner' not in request.files:
        return jsonify({'error': 'No file'}), 400
    file = request.files['banner']
    if file.filename == '':
        return jsonify({'error': 'No selected file'}), 400
    ext = file.filename.rsplit('.', 1)[-1].lower() if '.' in file.filename else 'png'
    url = save_media(g.auction_id, 'logos', 'banner', file.read(), ext)
    conn = get_db()
    conn.execute('INSERT OR REPLACE INTO config (key, value) VALUES ("event_banner", ?)', (url,))
    conn.commit()
    conn.close()
    return jsonify({'success': True, 'banner_url': url})

@app.route('/api/config/sponsor_logo', methods=['POST'])
def upload_sponsor_logo():
    """Sponsor logo — optional. Stored under the config key `sponsor_logo`;
    every screen shows a sponsor only when this or `sponsor_name` is set."""
    if 'logo' not in request.files:
        return jsonify({'error': 'No file'}), 400
    file = request.files['logo']
    if file.filename == '':
        return jsonify({'error': 'No selected file'}), 400
    ext = file.filename.rsplit('.', 1)[-1].lower() if '.' in file.filename else 'png'
    url = save_media(g.auction_id, 'logos', 'sponsor', file.read(), ext)
    conn = get_db()
    conn.execute('INSERT OR REPLACE INTO config (key, value) VALUES ("sponsor_logo", ?)', (url,))
    conn.commit()
    conn.close()
    return jsonify({'success': True, 'logo_url': url})

@app.route('/api/config/logo', methods=['POST'])
def upload_org_logo():
    """Organisation logo — shown in the header of every page. Mirrors the
    banner uploader; stored under the config key `org_logo`."""
    if 'logo' not in request.files:
        return jsonify({'error': 'No file'}), 400
    file = request.files['logo']
    if file.filename == '':
        return jsonify({'error': 'No selected file'}), 400
    ext = file.filename.rsplit('.', 1)[-1].lower() if '.' in file.filename else 'png'
    url = save_media(g.auction_id, 'logos', 'org', file.read(), ext)
    conn = get_db()
    conn.execute('INSERT OR REPLACE INTO config (key, value) VALUES ("org_logo", ?)', (url,))
    conn.commit()
    conn.close()
    return jsonify({'success': True, 'logo_url': url})

@app.route('/api/teams/logo/<int:team_id>', methods=['POST'])
def upload_team_logo(team_id):
    if 'logo' not in request.files:
        return jsonify({'error': 'No file'}), 400
    file = request.files['logo']
    if file.filename == '':
        return jsonify({'error': 'No selected file'}), 400
    ext = file.filename.rsplit('.', 1)[-1].lower() if '.' in file.filename else 'png'
    url = save_media(g.auction_id, 'logos', 'team_%d' % team_id, file.read(), ext)
    conn = get_db()
    conn.execute('UPDATE teams SET logo_url = ? WHERE id = ?', (url, team_id))
    conn.commit()
    conn.close()
    return jsonify({'success': True, 'logo_url': url})

# ─── Team-specific view data ───
@app.route('/api/team/<int:team_id>', methods=['GET'])
def get_team_data(team_id):
    conn = get_db()
    team = conn.execute('SELECT * FROM teams WHERE id=?', (team_id,)).fetchone()
    if not team:
        conn.close()
        return jsonify({'error': 'Team not found'}), 404
    rules = conn.execute('SELECT * FROM category_rules').fetchall()
    rows = conn.execute('SELECT * FROM config').fetchall()
    config = {r['key']: r['value'] for r in rows}
    players = team_squad(conn, team_id)   # without the sheet's private columns
    on_block = block_category(conn)
    td = format_team_metrics(team, players, rules, config, on_block)

    # Current auction state
    state = {r['key']: r['value'] for r in conn.execute('SELECT * FROM auction_state').fetchall()}
    td['auction_state'] = add_team_logos(conn, state)

    # All teams summary with metrics
    all_teams = conn.execute('SELECT * FROM teams').fetchall()
    all_teams_result = []
    for t in all_teams:
        t_players = conn.execute('SELECT id, name, category, sold_price, photo_url FROM players WHERE team_id = ?', (t['id'],)).fetchall()
        all_teams_result.append(format_team_metrics(t, t_players, rules, config, on_block))
    td['all_teams'] = all_teams_result
    td['config'] = public_config(config)
    conn.close()
    return jsonify(td)

# ─── Private details ───
# A player sheet carries more than the screens show: phone numbers, email,
# address, date of birth, payment details. Screens only showed the useful
# columns, but every column was in the data they download, which anyone can
# read from the browser, and team owners could fetch the full player list.
# Only the auctioneer's console receives these now. A column is private by
# its name, or by holding a phone number or email address whatever its name.
_PRIVATE_COLUMN = re.compile(
    r'phone|mobile|\bmob\b|\btel\b|\bph\.?\s*no|contact|e-?mail|\bmail\b|whats\s*app|address|'
    r'aadh?a?r|passport|\bpan\b|birth|\bd\.?o\.?b\b|guardian|parent|father|mother|emergency|'
    r'\bupi\b|\butr\b|transaction|payment|\bpaid\b|\bfees?\b|bank|ifsc|account\s*(no|number)|password',
    re.I)
_PRIVATE_VALUE = re.compile(r'[\w.+-]+@[\w-]+\.[\w.]+|(?<!\d)(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)')
# Settings no screen but the console needs: the Google Sheets webhook takes
# writes from anyone who has its address.
PRIVATE_CONFIG = {'sheets_webhook'}


def sees_private():
    """The auctioneer's console sees everything; every other screen (the
    audience, the stage, team phones, the roster and the report) does not."""
    return session.get('role') in RUNS_AUCTIONS


def public_attributes(attributes):
    """A player's sheet columns without the private ones. Takes the stored
    JSON text or a dict; returns a dict."""
    if isinstance(attributes, str):
        try:
            attributes = json.loads(attributes)
        except Exception:
            return {}
    if not isinstance(attributes, dict):
        return {}
    return {k: v for k, v in attributes.items()
            if not _PRIVATE_COLUMN.search(str(k)) and not _PRIVATE_VALUE.search(str(v))}


def public_config(config):
    return {k: v for k, v in config.items() if k not in PRIVATE_CONFIG}


def public_report(report):
    """A stored report without private details. Reports kept before details
    were filtered still carry them; this cleans them as they are served."""
    if isinstance(report, list):
        return [public_report(v) for v in report]
    if not isinstance(report, dict):
        return report
    return {k: (public_attributes(v) if k == 'attributes' else public_report(v))
            for k, v in report.items() if k not in PRIVATE_CONFIG}


# ─── Live Spectator Data API ───
def build_live_report(conn):
    """Everything a live view of the auction needs: config, state, team
    rosters (with photos), sold/unsold lists, and analytics.

    This is the one source of truth for that data — /api/live_data, the
    report page while an auction is live, and (via build_final_report, which
    wraps this and strips what the purge deletes) the permanently retained
    report all read from here, rather than each keeping its own copy of the
    same queries to drift out of sync.
    """
    # Everything here reaches screens anyone can open: no private details.
    config = public_config({r['key']: r['value'] for r in conn.execute('SELECT * FROM config').fetchall()})
    state = add_team_logos(conn, {r['key']: r['value'] for r in conn.execute('SELECT * FROM auction_state').fetchall()})

    # Teams with Max Allowed Bid & Reserved Purse
    teams = conn.execute('SELECT * FROM teams').fetchall()
    rules = conn.execute('SELECT * FROM category_rules').fetchall()
    teams_result = []
    for t in teams:
        teams_result.append(format_team_metrics(t, team_squad(conn, t['id']), rules, config, block_category(conn)))

    if state.get('current_player'):
        p_row = block_player(conn, state)
        if p_row and p_row['attributes']:
            # Parsed to an object, not left as the raw JSON string from the DB —
            # the spectator screen's PlayerAttributesBadges checks
            # `typeof attributes === 'object'` and silently renders nothing
            # otherwise, so the on-stage attributes row never showed up.
            state['attributes'] = public_attributes(p_row['attributes'])

    # Sold players
    sold = conn.execute('''
        SELECT p.id, p.name, p.category, p.sold_price, p.base_price, p.photo_url, p.attributes, p.sold_at, p.team_role, t.name as team_name, t.color as team_color, t.logo_url as team_logo
        FROM players p JOIN teams t ON p.team_id = t.id
        WHERE p.status = 'sold'
        ORDER BY p.sold_at DESC
    ''').fetchall()

    # Unsold + passed players (both available for re-auction)
    unsold = conn.execute('''
        SELECT id, name, category, base_price, photo_url, attributes, status
        FROM players WHERE status IN ('unsold', 'passed')
        ORDER BY status ASC, name ASC
    ''').fetchall()

    # Stats & Top Highlights
    total_count = conn.execute('SELECT COUNT(*) as c FROM players').fetchone()['c']
    passed_count = conn.execute("SELECT COUNT(*) as c FROM players WHERE status='passed'").fetchone()['c']
    total_spent = conn.execute('SELECT COALESCE(SUM(sold_price), 0) as s FROM players WHERE status="sold"').fetchone()['s']
    top_buys = conn.execute('''
        SELECT p.name, p.sold_price, p.category, p.photo_url, p.attributes, t.name as team_name, t.color as team_color, t.logo_url as team_logo
        FROM players p JOIN teams t ON p.team_id = t.id
        WHERE p.status = 'sold'
        ORDER BY p.sold_price DESC LIMIT 5
    ''').fetchall()

    # Category spending analytics — highest_price is "the highest bid in this
    # category", the per-category counterpart to top_buys[0] (highest overall).
    cats = conn.execute('''
        SELECT category,
               COUNT(*) as total,
               SUM(CASE WHEN status="sold" THEN 1 ELSE 0 END) as sold_count,
               COALESCE(SUM(CASE WHEN status="sold" THEN sold_price ELSE 0 END), 0) as total_spent,
               COALESCE(AVG(CASE WHEN status="sold" THEN sold_price ELSE NULL END), 0) as avg_price,
               COALESCE(MAX(CASE WHEN status="sold" THEN sold_price ELSE NULL END), 0) as highest_price
        FROM players
        WHERE category IS NOT NULL AND category != ''
        GROUP BY category
    ''').fetchall()

    cat_analytics = []
    for c in cats:
        cd = dict(c)
        cd['percent_of_total'] = round((cd['total_spent'] / total_spent * 100), 1) if total_spent > 0 else 0
        cd['avg_price'] = round(cd['avg_price'], 1)
        cat_analytics.append(cd)

    # Biggest spender — the team that has committed the most of its budget so
    # far. Derived from teams_result, which already carries total/remaining
    # budget per team, so no extra query is needed.
    most_spent_team = None
    best_spend = -1
    for t in teams_result:
        spend = (t.get('total_budget') or 0) - (t.get('remaining_budget') or 0)
        if spend > best_spend:
            best_spend = spend
            most_spent_team = t
    most_spent_team_summary = None
    if most_spent_team and best_spend > 0:
        most_spent_team_summary = {
            'name': most_spent_team['name'], 'color': most_spent_team.get('color') or '#3b82f6',
            'logo_url': most_spent_team.get('logo_url') or '', 'spent': round(best_spend, 2),
        }

    def parse_p(p):
        d = dict(p)
        d['attributes'] = public_attributes(d.get('attributes'))
        return d

    return {
        'config': config,
        'auction_state': state,
        # Category quotas — the live display uses these to warn when a team has
        # already filled its maximum slots for the player's category.
        'category_rules': [dict(r) for r in rules],
        'teams': teams_result,
        'sold_players': [parse_p(p) for p in sold],
        'unsold_players': [parse_p(p) for p in unsold],
        'stats': {
            'total': total_count,
            'sold': len(sold),
            'unsold': len(unsold),
            'passed': passed_count,
            'spent': total_spent,
            'top_buys': [parse_p(b) for b in top_buys],
            'categories': cat_analytics,
            'most_spent_team': most_spent_team_summary,
        }
    }


@app.route('/api/live_data', methods=['GET'])
def get_live_data():
    full, rev, _ = live_snapshot(g.auction_id)
    return conditional_json(full, {'X-Live-Rev': rev})


@app.route('/api/live_state', methods=['GET'])
def get_live_state():
    """What changes on every bid: the stage state, with the revision of the
    rest of /api/live_data. A few hundred bytes, polled every second.
    X-Now is the server's clock in milliseconds, which the bid timer counts by."""
    return conditional_json(live_snapshot(g.auction_id)[2], {'X-Now': str(int(time.time() * 1000))})


@app.route('/api/live_stream', methods=['GET'])
def get_live_stream():
    """/api/live_state pushed as it changes (server-sent events), instead of
    each screen asking every second. Each message is {"now": the server's
    clock in ms, "live": the /api/live_state body}. Only where a stream costs
    no thread (STREAMING); elsewhere 204, which tells the browser not to
    retry, and the screen polls instead."""
    if not STREAMING:
        return ('', 204)
    auction_id = g.auction_id

    def events():
        yield 'retry: 3000\n\n'
        sent, quiet_since, opened = None, time.monotonic(), time.monotonic()
        while time.monotonic() - opened < STREAM_MAX_SECONDS:
            seen = _shared_reads_gen[0]
            with app.app_context():
                body = live_snapshot(auction_id)[2]
            if body != sent:
                sent, quiet_since = body, time.monotonic()
                yield 'data: {"now":%d,"live":%s}\n\n' % (int(time.time() * 1000), body.decode())
            elif time.monotonic() - quiet_since >= STREAM_PING_SECONDS:
                quiet_since = time.monotonic()
                yield ': ping\n\n'
            # Wait for the next change, unless one came while this was sending;
            # otherwise look again in time to ping, or once the shared answer
            # may have expired.
            with _live_changed:
                if _shared_reads_gen[0] == seen:
                    _live_changed.wait(min(SHARED_READ_SECONDS, STREAM_PING_SECONDS))

    return app.response_class(events(), mimetype='text/event-stream', headers={
        'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})

# ─── Set Common Base Price for All Unsold Players ───
@app.route('/api/players/fetch_photos', methods=['POST'])
def fetch_drive_photos():
    """Re-run the Drive photo download for any player still holding a Drive
    link. Use it after sharing the Drive folder, or if some photos failed the
    first time. GET the same path for progress."""
    hydrate_drive_photos_async(g.auction_id)
    return jsonify({'success': True, 'status': get_hydrate_state(g.auction_id)})


@app.route('/api/players/fetch_photos', methods=['GET'])
def fetch_drive_photos_status():
    conn = get_db()
    pending = conn.execute(
        "SELECT COUNT(*) AS n FROM players "
        "WHERE photo_url LIKE '%drive.google.com%' "
        "   OR photo_url LIKE '%googleusercontent.com%'").fetchone()
    conn.close()
    status = get_hydrate_state(g.auction_id)
    status['pending'] = pending['n'] if pending else 0
    return jsonify(status)


@app.route('/api/pricing', methods=['POST'])
def save_pricing():
    """Save base prices and bid increments, the same for everyone or per
    category, and give every player not yet sold their new base price."""
    data = request.json or {}
    if not isinstance(data.get('pricing'), dict):
        return jsonify({'error': 'pricing is required'}), 400
    conn = get_db()
    cfg = {r['key']: r['value'] for r in conn.execute('SELECT * FROM config').fetchall()}
    pricing = pricing_from_config(dict(cfg, pricing=data['pricing']))
    for key, val in (('pricing', json.dumps(pricing)),
                     # Read by screens and code that predate per-category pricing.
                     ('bid_increment', str(pricing['same']['increment'])),
                     ('common_base_price', str(pricing['same']['base']))):
        conn.execute('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)', (key, val))
    apply_pricing(conn, pricing)
    conn.commit()
    conn.close()
    excel_backup_async(g.auction_id)
    return jsonify({'success': True, 'pricing': pricing})


@app.route('/api/players/set_common_base_price', methods=['POST'])
def set_common_base_price():
    data = request.json or {}
    price = float(data.get('base_price', 50))
    conn = get_db()
    c = conn.cursor()
    c.execute('UPDATE players SET base_price = ? WHERE status = "unsold"', (price,))
    c.execute('INSERT OR REPLACE INTO config (key, value) VALUES ("common_base_price", ?)', (str(price),))
    conn.commit()
    conn.close()
    return jsonify({'success': True, 'common_base_price': price})

# ─── Export CSV ───
@app.route('/api/export/csv', methods=['GET'])
def export_csv():
    conn = get_db()
    players = conn.execute('''
        SELECT p.name, p.category, p.status, p.base_price, p.sold_price, COALESCE(t.name, 'Unsold') as team_name, p.team_role, p.sold_at
        FROM players p LEFT JOIN teams t ON p.team_id = t.id
        ORDER BY p.status DESC, p.sold_price DESC
    ''').fetchall()
    conn.close()
    
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(['Player Name', 'Category', 'Status', 'Base Price (Lakhs)', 'Sold Price (Lakhs)', 'Team', 'Team Role', 'Sold At'])
    for p in players:
        writer.writerow([p['name'], p['category'], p['status'], p['base_price'], p['sold_price'] or '', p['team_name'], p['team_role'] or '', p['sold_at'] or ''])
    
    output.seek(0)
    return app.response_class(
        output.getvalue(),
        mimetype='text/csv',
        headers={'Content-Disposition': 'attachment;filename=auction_summary.csv'}
    )






@app.route('/api/file/smart_analyze', methods=['POST'])
def smart_analyze():
    from_snapshot = request.form.get('source') == 'snapshot'
    if not from_snapshot and 'file' not in request.files:
        return jsonify({'error': 'No file uploaded'}), 400

    num_teams  = max(1, int(request.form.get('num_teams', 4)))
    num_splits = max(2, min(4, int(request.form.get('num_splits', 3))))
    base_price_val = float(request.form.get('base_price', 10.0))

    if from_snapshot:
        data = load_sheet_snapshot(g.auction_id)
        if data is None:
            return jsonify({'error': 'No stored sheet for this auction. Import it first.'}), 400
        source_file = _SheetUpload(data)
    else:
        source_file = request.files['file']
    try:
        headers, dict_rows, _ = read_raw_auction_file(source_file)
    except Exception as e:
        return jsonify({'error': 'Failed to parse file: ' + str(e)}), 400

    if not dict_rows:
        return jsonify({'error': 'No valid rows found in file'}), 400

    try:
        _sb = json.loads(request.form.get('split_by', '[]')) or []
    except Exception:
        _sb = []
    try:
        _bins = json.loads(request.form.get('bins', '{}')) or {}
    except Exception:
        _bins = {}
    return jsonify(_run_pool_analysis(headers, dict_rows, num_teams, num_splits, base_price_val, _sb, _bins))


# ─── Category labels ─────────────────────────────────────────────────────────
# Smart Analysis splits players by column values and age ranges. The split is
# saved as a "recipe" (config key category_recipe), so a sheet re-sync keeps
# every analysed category and gives a newly added player the category the
# same split would have given them.

def _bucket_label(raw, thresholds):
    """One column's part of a split label. `thresholds` is a list for a
    numeric column cut into ranges, None for a column used as-is."""
    if raw is None or str(raw).strip() == '':
        return 'N/A'
    if thresholds is not None:
        try:
            a = int(float(raw))
        except Exception:
            return 'N/A'
        boundaries = [None] + list(thresholds) + [None]
        for i in range(len(boundaries) - 1):
            lo, hi = boundaries[i], boundaries[i + 1]
            if (lo is None or a >= lo) and (hi is None or a < hi):
                if lo is None:   return 'Under ' + str(hi)
                if hi is None:   return str(lo) + '+'
                return str(lo) + u'–' + str(hi - 1)
        return str(a)
    return str(raw).strip().title()


def _age_label(age, thresholds, prefix):
    """A gender (or "Open"/"Players") group, with an age range when split."""
    if not thresholds or age is None:
        return prefix
    boundaries = [None] + list(thresholds) + [None]
    for i in range(len(boundaries) - 1):
        lo, hi = boundaries[i], boundaries[i + 1]
        if (lo is None or age >= lo) and (hi is None or age < hi):
            if lo is None:  return prefix + ' (Under ' + str(hi) + ')'
            if hi is None:  return prefix + ' (' + str(lo) + '+)'
            return prefix + ' (' + str(lo) + u'–' + str(hi - 1) + ')'
    return prefix


def _row_age(row, age_col):
    try:
        return int(float(row.get(age_col))) if age_col and row.get(age_col) is not None else None
    except Exception:
        return None


def category_from_recipe(recipe, row):
    """The category a sheet row gets under a saved analysis split, under the
    name the organiser gave it on the rules step."""
    label = _recipe_label(recipe, row)
    return (recipe.get('renames') or {}).get(label, label)


def _recipe_label(recipe, row):
    """The label the analysis itself gives a row ("72+", "Male · 18–26")."""
    if recipe.get('mode') == 'split':
        return u' · '.join(_bucket_label(row.get(c['col']), c.get('thresholds')) for c in recipe['columns'])
    age = _row_age(row, recipe.get('age_col'))
    if recipe.get('mode') == 'gender_age':
        gender = str(row.get(recipe.get('gender_col')) or '').strip().title() if recipe.get('gender_col') else ''
        if gender:
            return _age_label(age, (recipe.get('genders') or {}).get(gender) or [], gender)
        return _age_label(age, recipe.get('open') or [], 'Open')
    return _age_label(age, recipe.get('thresholds') or [], 'Players')


def load_category_recipe(conn):
    """The saved analysis split, or None when categories came from the sheet."""
    row = conn.execute("SELECT value FROM config WHERE key = 'category_recipe'").fetchone()
    try:
        return json.loads(row['value']) if row and row['value'] else None
    except ValueError:
        return None


def forget_category_recipe(conn):
    """A new player pool brings its own categories; the old split no longer applies."""
    conn.execute("DELETE FROM config WHERE key = 'category_recipe'")


def _run_pool_analysis(headers, dict_rows, num_teams, num_splits, base_price_val, split_by, bins_map, row_ids=None):
    """Shared category/quota analysis. Used by the wizard (file/sheet) and the
    live Player Pool re-analysis (rows rebuilt from the database). Computes the
    category suggestions + per-team quotas, persists each player's assigned
    category label and the split that produced it, and returns the review
    payload.

    `row_ids` gives the player id of each row when the rows come from the
    database; rows read from a file are matched to stored players by name and
    occurrence, so two players with one name keep their own categories."""
    total = len(dict_rows)
    col_details = inspect_file_data(headers, dict_rows)

    age_col    = next((h for h in headers if col_details[h].get('is_age_candidate')), None)
    gender_col = next((h for h in headers if col_details[h].get('is_gender_candidate')), None)
    name_col   = pick_name_column(headers, col_details)

    player_data = []
    for row in dict_rows:
        gender = str(row.get(gender_col) or '').strip().title() if gender_col else None
        age = None
        if age_col and row.get(age_col) is not None:
            try:
                age = int(float(row[age_col]))
            except Exception:
                pass
        pname = str(row.get(name_col) or '').strip()
        player_data.append({'gender': gender or None, 'age': age, 'name': pname, 'i': len(player_data)})

    # row index -> assigned category label, persisted to the DB so player records
    # match the quota rules (this is what makes squad/quota counting work during
    # the auction). Keyed by row, not name: two players may share a name.
    player_labels = {}

    def find_best_splits(ages, n_splits, n_teams):
        from itertools import combinations
        ages_sorted = sorted(ages)
        L = len(ages_sorted)
        split_options = [n_splits]
        for alt in [n_splits - 1, n_splits + 1]:
            if 2 <= alt <= 4 and alt not in split_options and L >= alt * n_teams:
                split_options.append(alt)

        best_tuple = None
        best_thr = []
        for s_count in split_options:
            if L < s_count * n_teams:
                continue
            n_thr = s_count - 1
            unique = sorted(set(ages_sorted))
            if len(unique) < n_thr + 1:
                continue
            for combo in combinations(range(1, len(unique)), n_thr):
                thresholds = [unique[i] for i in combo]
                boundaries = [None] + thresholds + [None]
                groups = []
                for k in range(len(boundaries) - 1):
                    lo, hi = boundaries[k], boundaries[k + 1]
                    if lo is None:
                        groups.append(sum(1 for a in ages_sorted if a < hi))
                    elif hi is None:
                        groups.append(sum(1 for a in ages_sorted if a >= lo))
                    else:
                        groups.append(sum(1 for a in ages_sorted if lo <= a < hi))
                if any(g < n_teams for g in groups):
                    continue
                remainder_sum = sum(g % n_teams for g in groups)
                unequal_count = sum(1 for g in groups if g % n_teams != 0)
                imbalance = max(groups) - min(groups)
                is_req = 1 if s_count == n_splits else 0
                # Strict prioritization: 1. remainder_sum, 2. unequal_count, 3. requested splits, 4. imbalance
                score_key = (remainder_sum, unequal_count, -is_req, imbalance)
                if best_tuple is None or score_key < best_tuple:
                    best_tuple = score_key
                    best_thr = thresholds
        return list(best_thr) if best_thr else []

    GENDER_COLORS = {
        'Male':   ['#3b82f6', '#60a5fa', '#93c5fd', '#bfdbfe'],
        'Female': ['#ec4899', '#f472b6', '#f9a8d4', '#fce7f3'],
        'Other':  ['#8b5cf6', '#a78bfa', '#c4b5fd', '#ddd6fe'],
    }
    DEFAULT_COLORS = ['#f59e0b', '#10b981', '#ef4444', '#06b6d4', '#f97316']

    def make_suggestions(ages_list, label_prefix, colors, thresholds):
        import math
        results = []
        
        def create_entry(label, cnt, color_idx):
            if cnt == 0:
                return None
            remainder = cnt % num_teams
            min_t = cnt // num_teams
            # If there is a remainder, allow 1 flex slot (min_t + 1)
            max_t = (min_t + 1) if remainder > 0 else min_t
            is_exact = (remainder == 0)
            
            if is_exact:
                desc = f"{cnt} players ÷ {num_teams} teams = Exactly {min_t} per team"
            else:
                desc = f"{cnt} players ÷ {num_teams} teams = {min_t} required (+{remainder} flex slots across teams)"
            
            return {
                'category': label,
                'count': cnt,
                'is_exact': is_exact,
                'remainder': remainder,
                'per_team_min': min_t,
                'per_team_max': max_t,
                'base_price': base_price_val,
                'color': colors[color_idx % len(colors)],
                'description': desc,
                'auto': True,
            }

        if thresholds:
            boundaries = [None] + thresholds + [None]
            for i in range(len(boundaries) - 1):
                lo, hi = boundaries[i], boundaries[i + 1]
                if lo is None:
                    label = label_prefix + ' (Under ' + str(hi) + ')'
                    cnt = sum(1 for a in ages_list if a < hi)
                elif hi is None:
                    label = label_prefix + ' (' + str(lo) + '+)'
                    cnt = sum(1 for a in ages_list if a >= lo)
                else:
                    label = label_prefix + ' (' + str(lo) + u'–' + str(hi - 1) + ')'
                    cnt = sum(1 for a in ages_list if lo <= a < hi)
                
                entry = create_entry(label, cnt, i)
                if entry: results.append(entry)
        else:
            cnt = len(ages_list) if ages_list else 0
            entry = create_entry(label_prefix, cnt, 0)
            if entry: results.append(entry)
            
        return results

    from collections import Counter, OrderedDict
    suggestions = []

    # ── Generic multi-column split: the organiser chooses which column(s) to
    # divide players by (gender, age, skill level, role, …). Numeric columns
    # (e.g. age) are binned; categorical columns use their distinct values.
    # Multiple columns produce the cross-product (e.g. "Male · 18–26"). ──
    split_by = [c for c in split_by if c in headers]

    if split_by:
        col_thresholds, col_is_numeric = {}, {}
        for col in split_by:
            det = col_details.get(col, {})
            vals_num, numeric_ok = [], True
            for row in dict_rows:
                v = row.get(col)
                if v is None or str(v).strip() == '':
                    continue
                try:
                    vals_num.append(int(float(v)))
                except Exception:
                    numeric_ok = False
                    break
            # Treat as numeric (bin it) only when it's an age-like / continuous column
            treat_numeric = numeric_ok and vals_num and (det.get('is_age_candidate') or len(set(vals_num)) > 6)
            if treat_numeric:
                nb = max(2, min(4, int(bins_map.get(col, num_splits))))
                col_thresholds[col] = find_best_splits(vals_num, nb, num_teams) if len(vals_num) >= nb * num_teams else find_best_splits(vals_num, nb, 1)
                col_is_numeric[col] = True
            else:
                col_thresholds[col] = None
                col_is_numeric[col] = False

        recipe = {'mode': 'split', 'columns': [
            {'col': col, 'thresholds': list(col_thresholds[col] or []) if col_is_numeric[col] else None}
            for col in split_by]}

        groups = OrderedDict()
        for i, row in enumerate(dict_rows):
            key = category_from_recipe(recipe, row)
            groups[key] = groups.get(key, 0) + 1
            nm = str(row.get(name_col) or '').strip()
            if nm:
                player_labels[i] = key

        # Order groups sensibly: known skill/level words in logical order, age
        # ranges low→high, else alphabetical — so the stage never shows a jumbled
        # "Intermediate, Beginner, Advanced".
        RANK = {w: i for i, w in enumerate([
            'novice', 'beginner', 'basic', 'amateur', 'rookie', 'intermediate',
            'medium', 'average', 'advanced', 'expert', 'pro', 'professional', 'elite', 'master',
            # Auction tiers, top tier first: the order players go under the hammer.
            'marquee', 'icon', 'diamond', 'platinum', 'gold', 'silver', 'bronze', 'retained'])}
        def order_key(label):
            parts = label.split(u' · ')
            key = []
            for p in parts:
                pl = p.strip().lower()
                if pl in RANK:
                    key.append((0, RANK[pl]))
                elif pl.startswith('under '):
                    key.append((1, -1))
                elif pl.endswith('+'):
                    key.append((1, 9999))
                elif pl[:2].isdigit():
                    key.append((1, int(''.join(ch for ch in pl.split(u'–')[0] if ch.isdigit()) or 0)))
                else:
                    key.append((2, p.lower()))
            return key
        groups = OrderedDict(sorted(groups.items(), key=lambda kv: order_key(kv[0])))

        PALETTE = ['#f59e0b', '#10b981', '#3b82f6', '#ec4899', '#8b5cf6', '#ef4444', '#06b6d4', '#f97316', '#84cc16', '#a855f7']
        for idx, (label, cnt) in enumerate(groups.items()):
            remainder = cnt % num_teams
            min_t = cnt // num_teams
            max_t = (min_t + 1) if remainder > 0 else min_t
            is_exact = (remainder == 0)
            desc = (f"{cnt} players ÷ {num_teams} teams = Exactly {min_t} per team" if is_exact
                    else f"{cnt} players ÷ {num_teams} teams = {min_t} required (+{remainder} flex slots across teams)")
            suggestions.append({
                'category': label, 'count': cnt, 'is_exact': is_exact,
                'remainder': remainder, 'per_team_min': min_t, 'per_team_max': max_t,
                'base_price': base_price_val, 'color': PALETTE[idx % len(PALETTE)],
                'description': desc, 'auto': True,
            })
        gender_counts = {}  # skip the auto gender/age branch below
    else:
        gender_counts = Counter(p['gender'] for p in player_data if p['gender'])

    age_label = _age_label

    if gender_counts:
        recipe = {'mode': 'gender_age', 'gender_col': gender_col, 'age_col': age_col, 'genders': {}, 'open': []}
        for gender, g_count in sorted(gender_counts.items(), key=lambda x: -x[1]):
            ages_g = [p['age'] for p in player_data if p['gender'] == gender and p['age'] is not None]
            colors = GENDER_COLORS.get(gender, DEFAULT_COLORS)
            thresholds = find_best_splits(ages_g, num_splits, num_teams) if len(ages_g) >= num_splits * num_teams else []
            recipe['genders'][gender] = list(thresholds) if ages_g else []
            for p in player_data:
                if p['gender'] == gender and p['name']:
                    player_labels[p['i']] = age_label(p['age'], thresholds, gender) if ages_g else gender
            if ages_g:
                suggestions.extend(make_suggestions(ages_g, gender, colors, thresholds))
            else:
                per_team = g_count // num_teams
                rem = g_count % num_teams
                is_exact = (rem == 0)
                max_t = (per_team + 1) if rem > 0 else per_team
                suggestions.append({
                    'category': gender, 'count': g_count,
                    'is_exact': is_exact, 'remainder': rem,
                    'per_team_min': per_team, 'per_team_max': max_t,
                    'base_price': base_price_val, 'color': colors[0],
                    'description': f"{g_count} players ÷ {num_teams} teams = {'Exactly ' + str(per_team) if is_exact else str(per_team) + ' required (+' + str(rem) + ' flex)'}/team",
                    'auto': True,
                })
        no_gender = [p for p in player_data if not p['gender']]
        if no_gender:
            ng_ages = [p['age'] for p in no_gender if p['age'] is not None]
            thresholds = find_best_splits(ng_ages, num_splits, num_teams) if len(ng_ages) >= num_splits * num_teams else []
            recipe['open'] = list(thresholds)
            for p in no_gender:
                if p['name']:
                    player_labels[p['i']] = age_label(p['age'], thresholds, 'Open')
            suggestions.extend(make_suggestions(ng_ages, 'Open', DEFAULT_COLORS, thresholds))
    elif not split_by:
        all_ages = [p['age'] for p in player_data if p['age'] is not None]
        thresholds = find_best_splits(all_ages, num_splits, num_teams) if len(all_ages) >= num_splits * num_teams else []
        recipe = {'mode': 'age', 'age_col': age_col, 'thresholds': list(thresholds)}
        for p in player_data:
            if p['name']:
                player_labels[p['i']] = age_label(p['age'], thresholds, 'Players')
        suggestions.extend(make_suggestions(all_ages, 'Players', DEFAULT_COLORS, thresholds))

    # Unequal division detection & prompts
    unequal_categories = [s for s in suggestions if not s.get('is_exact', True)]
    is_perfect_division = (len(unequal_categories) == 0)
    
    unequal_prompt = None
    if not is_perfect_division:
        total_rem = sum(s.get('remainder', 0) for s in unequal_categories)
        cat_names = ", ".join([f"'{s['category']}' ({s['count']} players, +{s['remainder']} extra)" for s in unequal_categories])
        unequal_prompt = {
            'title': '⚠️ Unequal Division Alert',
            'summary': f"{len(unequal_categories)} category/categories cannot be split equally across {num_teams} teams.",
            'details': f"Categories with remainders: {cat_names}. Total unallocated flex slots: {total_rem}.",
            'recommendation': f"Allowing 1 extra player (+1 flex slot) in affected categories ensures 100% of players are sold to a team."
        }

    # Persist the computed categories onto the imported player rows so that quota
    # counting, squad fulfilment and max-bid reserves all line up during the auction.
    # Batch by label — one UPDATE per category (a handful) instead of one per
    # player (hundreds). Hundreds of round-trips to a remote DB would otherwise
    # time out the request ("Failed to fetch").
    if player_labels:
        from collections import defaultdict
        conn = get_db()
        if row_ids is None:
            stored = stored_players_by_key(conn)
            row_ids = [(stored.get(k) or {}).get('id')
                       for k in occurrence_keys([p['name'] for p in player_data])]
        by_label = defaultdict(list)
        for i, lbl in player_labels.items():
            if row_ids[i] is not None:
                by_label[lbl].append(row_ids[i])
        cc = conn.cursor()
        for lbl, ids in by_label.items():
            placeholders = ','.join(['?'] * len(ids))
            cc.execute('UPDATE players SET category=? WHERE id IN (%s)' % placeholders, [lbl] + ids)
        cc.execute('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)', ('category_recipe', json.dumps(recipe)))
        conn.commit()
        conn.close()

    photo_cols = {h for h in headers if col_details[h].get('is_photo_candidate')} | {pick_photo_column(headers, dict_rows, col_details)}
    visible_cols = [h for h in headers if h not in photo_cols]
    preview = [{k: v for k, v in row.items() if k not in photo_cols} for row in dict_rows[:6]]

    return {
        'success': True,
        'total_players': total,
        'num_teams': num_teams,
        'num_splits': num_splits,
        'is_perfect_division': is_perfect_division,
        'has_unequal': not is_perfect_division,
        'unequal_categories': unequal_categories,
        'unequal_prompt': unequal_prompt,
        'age_col': age_col,
        'gender_col': gender_col,
        'split_by': split_by,
        'suggestions': suggestions,
        'preview': preview,
        'columns': visible_cols,
    }


@app.route('/api/players/analyze', methods=['POST'])
def analyze_pool():
    """Re-run the category/quota analysis on the CURRENT database pool (after
    the admin has added, removed or amended players), not on the original
    uploaded file. Rows are rebuilt from each player's stored attributes."""
    body = request.json or {}
    num_teams  = max(1, int(body.get('num_teams', 4)))
    num_splits = max(2, min(4, int(body.get('num_splits', 3))))
    base_price_val = float(body.get('base_price', 10.0))
    split_by = list(body.get('split_by') or [])
    bins_map = body.get('bins') or {}

    # Read from the shared request connection; do NOT close it — _run_pool_analysis
    # re-acquires get_db() to persist the labels and closing here would leave it
    # pointing at a closed handle.
    conn = get_db()
    players = conn.execute('SELECT id, name, base_price, attributes FROM players ORDER BY id').fetchall()
    if not players:
        return jsonify({'error': 'No players in the pool to analyze.'}), 400

    headers, dict_rows = [], []
    for p in players:
        try:
            attrs = json.loads(p['attributes']) if p['attributes'] else {}
        except Exception:
            attrs = {}
        row = dict(attrs) if isinstance(attrs, dict) else {}
        # Guarantee a name column the analysis can key on, even if the sheet
        # had none in the stored attributes.
        if not any(str(k).strip().lower() in ('name', 'player name', 'full name') for k in row):
            row['Name'] = p['name']
        dict_rows.append(row)
        for k in row:
            if k not in headers:
                headers.append(k)

    return jsonify(_run_pool_analysis(headers, dict_rows, num_teams, num_splits, base_price_val, split_by, bins_map,
                                      row_ids=[p['id'] for p in players]))



@app.route('/api/action/pass', methods=['POST'])
def pass_player():
    data = request.json or {}
    player_id = data.get('player_id')
    if not player_id:
        return jsonify({'error': 'Player ID required'}), 400

    conn = get_db()
    c = conn.cursor()
    player = c.execute('SELECT * FROM players WHERE id=?', (player_id,)).fetchone()
    if not player:
        conn.close()
        return jsonify({'error': 'Player not found'}), 404
    # Passing a sold player would free them while their team stays charged.
    if player['status'] == 'sold':
        conn.close()
        return jsonify({'error': '%s is already sold.' % player['name']}), 409
    if player['status'] == 'passed':   # a second tap: already done
        conn.close()
        return jsonify({'success': True, 'player_name': player['name'], 'already': True})

    c.execute('''INSERT INTO action_history
        (action_type, player_id, player_name, old_status, new_status, base_price, category, photo_url)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
        ('pass', player_id, player['name'], player['status'], 'passed',
         player['base_price'], player['category'], player['photo_url']))

    c.execute('UPDATE players SET status="passed", team_id=NULL, sold_price=NULL WHERE id=?', (player_id,))
    # Clear current player from stage + write UNSOLD state for Cinematic Stage overlay
    clear_stage(c)
    c.execute("INSERT OR REPLACE INTO auction_state (key, value) VALUES ('auction_status', 'passed')")
    c.execute("INSERT OR REPLACE INTO auction_state (key, value) VALUES ('last_passed_player', ?)", (player['name'],))
    c.execute("INSERT OR REPLACE INTO auction_state (key, value) VALUES ('last_passed_photo', ?)", (player['photo_url'] or '',))
    conn.commit()
    conn.close()
    excel_backup_async(g.auction_id)
    return jsonify({'success': True, 'player_name': player['name']})

@app.route('/api/action/revive', methods=['POST'])
def revive_player():
    """Put passed players back in the pool to be auctioned again: one
    (player_id) or every passed player (all_passed).

    half_price halves the base price, for a bargain round. Otherwise the
    player goes back at full price: their category's base price, so a player
    halved in an earlier round gets it back, or their own price when that is
    higher (a player priced above their category keeps it). Auctions that
    never set category prices keep the player's price as it is."""
    data = request.json or {}
    half_price = data.get('half_price', False)
    conn = get_db()
    c = conn.cursor()
    if data.get('all_passed'):
        rows = c.execute("SELECT id, category, base_price FROM players WHERE status = 'passed'").fetchall()
    elif data.get('player_id'):
        # Still passed: a sold player brought back would be free while their
        # team stays charged, and a second tap would halve the price again.
        rows = c.execute("SELECT id, category, base_price FROM players WHERE id = ? AND status = 'passed'",
                         (data['player_id'],)).fetchall()
    else:
        conn.close()
        return jsonify({'error': 'Player ID required'}), 400
    cfg = {r['key']: r['value'] for r in c.execute('SELECT key, value FROM config').fetchall()}
    pricing = pricing_from_config(cfg) if cfg.get('pricing') else None
    revived = []
    for r in rows:
        base = float(r['base_price'] or 0)
        if half_price:
            base = round(base / 2.0, 2)
        elif pricing:
            base = max(base, pricing_rule(pricing, r['category'])['base'])
        c.execute("UPDATE players SET status = 'unsold', base_price = ? WHERE id = ?", (base, r['id']))
        revived.append({'id': r['id'], 'base_price': base})
    conn.commit()
    conn.close()
    excel_backup_async(g.auction_id)
    return jsonify({'success': True, 'count': len(revived), 'players': revived})

@app.route('/api/action/bargain_bin', methods=['POST'])
def bargain_bin():
    conn = get_db()
    try:
        c = conn.cursor()
        unsold = c.execute("SELECT id, base_price FROM players WHERE status='unsold'").fetchall()
        count = 0
        for p in unsold:
            new_price = round((p['base_price'] or 0) / 2.0, 2)
            c.execute("UPDATE players SET base_price=? WHERE id=?", (new_price, p['id']))
            count += 1
        conn.commit()
        excel_backup_async(g.auction_id)
        return jsonify({'success': True, 'count': count})
    except Exception as e:
        return jsonify({'error': str(e)}), 500
    finally:
        conn.close()

# Fail to start if any route is unclassified, rather than leaving it open.
_assert_every_route_classified()

if __name__ == '__main__':
    Timer(1, lambda: webbrowser.open_new('http://127.0.0.1:5000/')).start()
    # use_debugger=False disables the interactive Werkzeug pin console so crashed
    # requests don't hold SQLite write locks open; error tracebacks still appear.
    app.run(host='0.0.0.0', port=5000, debug=True, use_reloader=False,
            use_debugger=False, threaded=True)
