"""Demo logins and the help page. A demo is a client login made in one click
with a sample auction set up and ready to go live; it removes itself, with
its auction, after its last day. The console sets the training video and
the support contact that clients see.
"""
import os, sys, datetime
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

def login(client, login_id, password):
    return client.post('/api/auth/login', json={'role': 'admin', 'login_id': login_id, 'password': password})

owner = A.app.test_client()
owner.post('/api/auth/login', json={'role': 'admin', 'password': 'admin@123'})

# ── A demo login ─────────────────────────────────────────────────────────────
r = owner.post('/api/console/demos', json={'name': 'Green Valley Society', 'phone': '9811111111'})
check('the console makes a demo login', r.status_code == 200, r.get_data(as_text=True)[:200])
demo = r.get_json()['account']
pw = r.get_json()['password']
check('it is marked as a demo', demo['is_demo'] is True and demo['login_id'].startswith('demo-'), str(demo))
check('it lasts until the end of tomorrow', demo['valid_until'] == (A.today_local() + datetime.timedelta(days=1)).isoformat())

guest = A.app.test_client()
check('the demo signs in', login(guest, demo['login_id'], pw).status_code == 200)
me = guest.get('/api/auth/me').get_json()
check('the chooser knows it is a demo', me['account']['is_demo'] is True, str(me))
auctions = guest.get('/api/auctions').get_json()['auctions']
check('one sample auction is waiting', len(auctions) == 1, str(auctions))
r = guest.post('/api/auctions/%d/open' % auctions[0]['id'])
check('the demo opens it', r.status_code == 200)
cfg = guest.get('/api/config').get_json()
check('it is set up already', cfg['config'].get('setup_done') == 'true' and cfg['config'].get('sport_theme') == 'cricket', str(cfg['config'])[:200])
players = guest.get('/api/players').get_json()
teams = guest.get('/api/teams').get_json()
check('100 players and 8 teams', len(players) == 100 and len(teams) == 8, '%d players, %d teams' % (len(players), len(teams)))
check('squad rules for every category', len(cfg['category_rules']) == len({p['category'] for p in players}))
check('every team has a PIN for its phone', all(t['pin'] for t in guest.get('/api/teams/pins').get_json()))
check('the sample auction is launched already', auctions[0]['status'] == 'live', auctions[0]['status'])
cheapest = min(players, key=lambda p: p['base_price'])
r = guest.post('/api/sell_player', json={'player_id': cheapest['id'], 'team_id': teams[0]['id'], 'sold_price': cheapest['base_price']})
check('the demo can sell a player', r.status_code == 200, r.get_data(as_text=True)[:150])
r = guest.post('/api/auctions', json={'name': 'Another'})
check('a demo cannot create more auctions', r.status_code == 403)
check('a demo cannot reach the console', guest.get('/api/console/accounts').status_code == 403)
check('a demo cannot make demos', guest.post('/api/console/demos', json={}).status_code == 403)
listed = [c for c in owner.get('/api/console/accounts?kind=client').get_json()['accounts'] if c['id'] == demo['id']]
check('the console lists the demo', listed and listed[0]['is_demo'])
check('the activity log records it', any(e['action'] == 'Made a demo login' for e in owner.get('/api/console/activity').get_json()['entries']))

# ── It removes itself after its last day ─────────────────────────────────────
guest.post('/api/auction/end')
aid = auctions[0]['id']
with A.app.test_request_context():
    reg = A.open_registry_conn()
    reg.execute('UPDATE accounts SET valid_until = ? WHERE id = ?',
                ((A.today_local() - datetime.timedelta(days=2)).isoformat(), demo['id']))
    reg.commit(); reg.close()
    A.account_changed()
left = [c for c in owner.get('/api/console/accounts?kind=client').get_json()['accounts'] if c['id'] == demo['id']]
check('an old demo is removed from the list', left == [], str(left))
check('its auction is removed', all(a['id'] != aid for a in owner.get('/api/auctions').get_json()['auctions']))
check('its auction storage is gone', not os.path.exists(A.auction_db_path(aid)))
check('it can no longer sign in', login(A.app.test_client(), demo['login_id'], pw).status_code == 401)

# A demo still within its last day stays.
r = owner.post('/api/console/demos', json={'name': 'Still trying'})
d2 = r.get_json()['account']
with A.app.test_request_context():
    reg = A.open_registry_conn()
    reg.execute('UPDATE accounts SET valid_until = ? WHERE id = ?', (A.today_local().isoformat(), d2['id']))
    reg.commit(); reg.close()
    A.account_changed()
check('a demo on its last day stays', any(c['id'] == d2['id'] for c in owner.get('/api/console/accounts?kind=client').get_json()['accounts']))

# ── Help settings ────────────────────────────────────────────────────────────
r = owner.post('/api/console/settings', json={'help_video_url': 'http://insecure.example', 'support_name': 'X'})
check('a video link must be https', r.status_code == 400)
r = owner.post('/api/console/settings', json={'help_video_url': 'https://youtu.be/dQw4w9WgXcQ', 'support_name': 'APS Support',
                                              'support_phone': '9822222222', 'support_email': 'help@example.com'})
check('the console saves the help settings', r.status_code == 200)
client = A.app.test_client()
r = owner.post('/api/console/accounts', json={'kind': 'client', 'name': 'Reader', 'login_id': 'reader',
                                             'valid_until': (A.today_local() + datetime.timedelta(days=9)).isoformat(),
                                             'auction_limit': 1})
login(client, 'reader', r.get_json()['password'])
h = client.get('/api/help').get_json()
check('a client reads the help', h['help_video_url'] == 'https://youtu.be/dQw4w9WgXcQ' and h['support_phone'] == '9822222222', str(h))
check('a client cannot change it', client.post('/api/console/settings', json={'support_name': 'Me'}).status_code == 403)
check('someone not signed in cannot read it', A.app.test_client().get('/api/help').status_code in (401, 302))
check('the change is in the activity log', any(e['action'] == 'Changed help settings' for e in owner.get('/api/console/activity').get_json()['entries']))

print('\n%s' % ('ALL CHECKS PASSED' if check.failed == 0 else '%d CHECK(S) FAILED' % check.failed))
sys.exit(1 if check.failed else 0)
