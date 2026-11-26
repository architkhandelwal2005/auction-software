"""Several auctions live at once. Each auction's audience screens, live
stream and team sign-in follow its own event link (?e=<token>); a screen
opened without one follows the auction live, when only one is.
"""
import os, sys, json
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

def make(admin, name, team, player):
    a = admin.post('/api/auctions', json={'name': name}).get_json()['auction']
    admin.post('/api/config', json={'config': {'event_name': name}})
    admin.post('/api/teams', json={'name': team, 'total_budget': 1000})
    admin.post('/api/players', json={'name': player, 'category': 'A', 'base_price': 10})
    return a

admin = A.app.test_client()
admin.post('/api/auth/login', json={'role': 'admin', 'password': 'admin@123'})
one = make(admin, 'North League', 'North Reds', 'Nora')
r = admin.post('/api/auction/go_live')
check('first auction goes live', r.status_code == 200)

# ── With one auction live, a plain screen still follows it ──────────────────
anon = A.app.test_client()
d = anon.get('/api/config').get_json()
check('a screen with no link follows the only live auction', d['config']['event_name'] == 'North League', str(d)[:120])

two = make(admin, 'South League', 'South Blues', 'Sam')
r = admin.post('/api/auction/go_live')
check('a second auction goes live at the same time', r.status_code == 200, r.get_data(as_text=True)[:150])
live = [a for a in admin.get('/api/auctions').get_json()['auctions'] if a['status'] == 'live']
check('both are live', len(live) == 2, str([a['name'] for a in live]))
check('each auction has an event link', all(a.get('event_token') for a in live))
tok1, tok2 = one['event_token'], two['event_token']
check('the two links differ', tok1 != tok2)

# ── Each link follows its own auction ────────────────────────────────────────
c1 = anon.get('/api/config?e=' + tok1).get_json()['config']['event_name']
c2 = anon.get('/api/config', headers={'X-Event': tok2}).get_json()['config']['event_name']
check('link 1 (on the address) shows North', c1 == 'North League', c1)
check('link 2 (in the X-Event header) shows South', c2 == 'South League', c2)
t1 = [t['name'] for t in anon.get('/api/teams', headers={'X-Event': tok1}).get_json()]
t2 = [t['name'] for t in anon.get('/api/teams', headers={'X-Event': tok2}).get_json()]
check('each link lists its own teams', t1 == ['North Reds'] and t2 == ['South Blues'], str((t1, t2)))
ld1 = anon.get('/api/live_data', headers={'X-Event': tok1}).get_json()
ld2 = anon.get('/api/live_data', headers={'X-Event': tok2}).get_json()
check('live data stays apart (shared caches too)',
      json.dumps(ld1).count('Nora') and not json.dumps(ld1).count('Sam') and json.dumps(ld2).count('Sam'),
      json.dumps(ld1)[:100])
check('the spectator screen opens from its link', anon.get('/live?e=' + tok1).status_code == 200)
check('the overlay opens from its link', anon.get('/overlay?e=' + tok2).status_code == 200)

r = anon.get('/api/config')
check('with two live, a screen with no link is told to open its link', r.status_code == 409 and
      'event link' in r.get_json()['message'], r.get_data(as_text=True)[:120])
r = anon.get('/api/config?e=not-a-real-token')
check('a made-up link is refused', r.status_code == 404)
forged = A._CARDS_LINK.dumps(two['id'])
check('a link signed for something else (cards) is refused', anon.get('/api/config?e=' + forged).status_code == 404)

# ── Signing in through a link ────────────────────────────────────────────────
pins = {t['name']: t for t in admin.get('/api/teams/pins').get_json()}   # admin has South open
south = pins['South Blues']
team = A.app.test_client()
r = team.post('/api/auth/login', json={'role': 'team', 'team_id': south['id'], 'password': south['pin']})
check('with two live, a team must use its link', r.status_code == 409)
r = team.post('/api/auth/login', json={'role': 'team', 'team_id': south['id'], 'password': south['pin'], 'event': tok2})
check('a team signs in through its event link', r.status_code == 200, r.get_data(as_text=True)[:120])
td = team.get('/api/team/%s' % south['id']).get_json()
check('the team lands in its own auction', 'South Blues' in json.dumps(td), json.dumps(td)[:120])
r = A.app.test_client().post('/api/auth/login', json={'role': 'team', 'team_id': south['id'],
                                                      'password': south['pin'], 'event': tok1})
check('the PIN is checked against the link\'s own auction', r.status_code in (401, 404), str(r.status_code))
r = A.app.test_client().post('/api/auth/login', json={'role': 'spectator', 'event': tok1})
check('a spectator signs in through a link and keeps it', r.status_code == 200 and r.get_json()['url'] == '/live?e=' + tok1,
      str(r.get_json()))

# ── Selling in one leaves the other alone ────────────────────────────────────
sam = admin.get('/api/players').get_json()[0]
r = admin.post('/api/sell_player', json={'player_id': sam['id'], 'team_id': south['id'], 'sold_price': 10})
check('a sale in South', r.status_code == 200)
north_players = anon.get('/api/live_data', headers={'X-Event': tok1}).get_json()
check('North is untouched by South\'s sale', 'sold' not in json.dumps([p for p in north_players.get('players', []) if p.get('name') == 'Nora']),
      json.dumps(north_players)[:100])

# ── Ending one leaves the other live ─────────────────────────────────────────
admin.post('/api/auction/end')
d = anon.get('/api/config').get_json()
check('after South ends, plain screens follow North again', d['config']['event_name'] == 'North League', str(d)[:100])
r = admin.post('/api/auction/reopen')
check('South can reopen while North is live', r.status_code == 200, r.get_data(as_text=True)[:100])

print('\n%s' % ('ALL CHECKS PASSED' if check.failed == 0 else '%d CHECK(S) FAILED' % check.failed))
sys.exit(1 if check.failed else 0)
