"""White-labelling. A client can have its own name and logo, shown on its
sign-in page, chooser and screens; new auctions start with them as the
organiser. A small "Powered by Auction Pro Suite" line shows on the public
screens unless the owner hides it for that client. The agency cannot hide it.
"""
import os, sys, io, datetime
os.environ['DATABASE_URL'] = ''
os.environ['SUPABASE_URL'] = ''           # keep test uploads on local disk, never the real bucket
os.environ['SUPABASE_SERVICE_KEY'] = ''
sys.path.insert(0, r'D:\auction software')
os.chdir(r'D:\auction software')
import app as A

def check(label, cond, detail=''):
    print(('  PASS  ' if cond else '  FAIL  ') + label + (' :: ' + detail if detail else ''))
    if not cond: check.failed += 1
check.failed = 0

PNG = (b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89'
       b'\x00\x00\x00\rIDATx\x9cc\xf8\x0f\x00\x00\x01\x01\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82')
POWERED = 'Powered by <b>Auction Pro Suite</b>'

def login(client, login_id, password):
    return client.post('/api/auth/login', json={'role': 'admin', 'login_id': login_id, 'password': password})

def edit(who, acct, **changes):
    body = {k: acct.get(k) for k in ('name', 'login_id', 'contact', 'phone', 'email', 'notes', 'valid_until',
                                     'auction_limit', 'retention_days', 'brand_name')}
    body.update(changes)
    return who.post('/api/console/accounts/%d' % acct['id'], json=body)

owner = A.app.test_client()
owner.post('/api/auth/login', json={'role': 'admin', 'password': 'admin@123'})
r = owner.post('/api/console/accounts', json={'kind': 'client', 'name': 'Sunrise Cricket Club', 'login_id': 'sunrise',
                                             'valid_until': (A.today_local() + datetime.timedelta(days=30)).isoformat(),
                                             'auction_limit': 3})
acct, pw = r.get_json()['account'], r.get_json()['password']
check('a new client has no brand and shows "Powered by"', acct['brand_name'] == '' and acct['brand_logo'] == ''
      and acct['white_label'] is False, str(acct))

# ── The brand ────────────────────────────────────────────────────────────────
r = edit(owner, acct, brand_name='Sunrise Premier League')
acct = r.get_json()['account']
check('the console sets a brand name', acct['brand_name'] == 'Sunrise Premier League')
r = owner.post('/api/console/accounts/%d/logo' % acct['id'], data={'logo': (io.BytesIO(b'<svg onload=alert(1)>'), 'x.svg')},
               content_type='multipart/form-data')
check('an SVG logo is refused', r.status_code == 400)
r = owner.post('/api/console/accounts/%d/logo' % acct['id'], data={'logo': (io.BytesIO(PNG), 'logo.png')},
               content_type='multipart/form-data')
acct = r.get_json()['account']
check('a PNG logo is stored', r.status_code == 200 and acct['brand_logo'].startswith('/media/brands/'), str(acct))
check('the logo is served', owner.get(acct['brand_logo']).status_code == 200)

# ── The agency can brand a client, not hide "Powered by" ────────────────────
r = owner.post('/api/console/accounts', json={'kind': 'partner', 'name': 'Ravi Agency', 'login_id': 'ravi'})
agency = A.app.test_client()
login(agency, 'ravi', r.get_json()['password'])
r = edit(agency, acct, brand_name='Sunrise PL', white_label=True)
check('the agency changes the brand name', r.status_code == 200 and r.get_json()['account']['brand_name'] == 'Sunrise PL')
check('but cannot hide "Powered by"', r.get_json()['account']['white_label'] is False)
acct = r.get_json()['account']

# ── The client's screens ─────────────────────────────────────────────────────
client = A.app.test_client()
login(client, 'sunrise', pw)
me = client.get('/api/auth/me').get_json()
check('the chooser gets the brand', me['account']['brand'] == {'name': 'Sunrise PL', 'logo': acct['brand_logo'],
                                                                'powered_by': True}, str(me['account']))
r = client.post('/api/auctions', json={'name': 'Season 4'})
aid = r.get_json()['auction']['id']
client.post('/api/auctions/%d/open' % aid)
cfg = client.get('/api/config').get_json()
check('a new auction starts with the client as organiser', cfg['config'].get('organisation_name') == 'Sunrise PL')
logo = cfg['config'].get('org_logo') or ''
check('with its own copy of the logo', logo.startswith('/media/%d/logos/' % aid) and client.get(logo).status_code == 200, logo)
check('the config carries the brand', cfg['brand']['name'] == 'Sunrise PL' and cfg['brand']['powered_by'] is True)
tok = client.get('/api/auctions').get_json()['auctions'][0]['event_token']
client.post('/api/auction/go_live')
anon = A.app.test_client()
check('the event config tells the sign-in page the brand',
      anon.get('/api/config', headers={'X-Event': tok}).get_json()['brand']['name'] == 'Sunrise PL')
check('the spectator screen shows "Powered by"', POWERED in anon.get('/live?e=' + tok).get_data(as_text=True))

# ── The owner hides "Powered by" ─────────────────────────────────────────────
r = edit(owner, acct, white_label=True)
check('the owner hides "Powered by"', r.get_json()['account']['white_label'] is True)
check('the spectator screen no longer shows it', POWERED not in anon.get('/live?e=' + tok).get_data(as_text=True))
check('the stage no longer shows it', POWERED not in client.get('/stage').get_data(as_text=True)
      if client.get('/stage').status_code == 200 else True)
check('nor does the config', anon.get('/api/config', headers={'X-Event': tok}).get_json()['brand']['powered_by'] is False)
check('the activity log records it', any('Powered by' in (e['detail'] or '')
                                         for e in owner.get('/api/console/activity').get_json()['entries']))
r = edit(agency, r.get_json()['account'], brand_name='Sunrise PL')
check('an agency edit leaves the owner\'s choice alone', r.get_json()['account']['white_label'] is True)

# ── Auctions with no client keep our name ────────────────────────────────────
r = owner.post('/api/auctions', json={'name': 'Own event'})
own = r.get_json()['auction']
owner.post('/api/auctions/%d/open' % own['id'])
owner.post('/api/auction/go_live')
check('our own auction shows "Powered by"', POWERED in anon.get('/live?e=' + own['event_token']).get_data(as_text=True))
check('and has no client brand', owner.get('/api/config').get_json()['brand'] == A.DEFAULT_BRAND)

# ── Removing the logo leaves the auction's copy ──────────────────────────────
r = owner.delete('/api/console/accounts/%d/logo' % acct['id'])
check('the console removes the logo', r.status_code == 200 and r.get_json()['account']['brand_logo'] == '')
check('the auction keeps its own copy', client.get(logo).status_code == 200)
check('a client cannot upload its own brand logo', client.post('/api/console/accounts/%d/logo' % acct['id'],
      data={'logo': (io.BytesIO(PNG), 'l.png')}, content_type='multipart/form-data').status_code == 403)

print('\n%s' % ('ALL CHECKS PASSED' if check.failed == 0 else '%d CHECK(S) FAILED' % check.failed))
sys.exit(1 if check.failed else 0)
