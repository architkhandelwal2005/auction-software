"""Agency and client logins: the owner makes agency logins, the agency makes
client logins that last until a date and allow a number of events, and each
client sees only their own auctions. Suspending, deleting or a new password
signs a login out at once; an expired client may still finish a live auction.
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

today = A.today_local()
day = lambda n: (today + datetime.timedelta(days=n)).isoformat()

owner = A.app.test_client()
r = owner.post('/api/auth/login', json={'role': 'admin', 'password': 'admin@123'})
check('owner signs in to the console', r.get_json().get('url') == '/console', str(r.get_json()))
check('owner opens the console page', owner.get('/console').status_code == 200)
check('owner is flagged as owner', owner.get('/api/auth/me').get_json().get('is_owner') is True)

# ── Agency logins: the owner's ───────────────────────────────────────────────
r = owner.post('/api/console/accounts', json={'kind': 'partner', 'name': 'Ravi Agency', 'login_id': 'ravi'})
check('owner makes an agency login', r.status_code == 200, r.get_data(as_text=True)[:150])
ravi_pw = r.get_json()['password']
ravi_id = r.get_json()['account']['id']
with A.app.test_request_context():
    stored = A.account_row(ravi_id)
check('the password is kept only as a hash', stored['password_hash'] and ravi_pw not in stored['password_hash'])

agency = A.app.test_client()
r = login(agency, 'RAVI', ravi_pw)
check('agency login signs in (ID in any case) to the console', r.status_code == 200 and r.get_json()['url'] == '/console',
      r.get_data(as_text=True)[:120])
check('agency opens the console page', agency.get('/console').status_code == 200)
r = agency.post('/api/console/accounts', json={'kind': 'partner', 'name': 'Sneaky', 'login_id': 'sneaky'})
check('agency cannot make agency logins', r.status_code == 403, str(r.status_code))
check('agency cannot list agency logins', agency.get('/api/console/accounts?kind=partner').status_code == 403)
r = agency.post('/api/console/accounts/%d/status' % ravi_id, json={'status': 'suspended'})
check('agency cannot suspend agency logins', r.status_code == 403)

# ── Clients: the agency's ────────────────────────────────────────────────────
r = agency.post('/api/console/accounts', json={'kind': 'client', 'name': 'Sunrise CC', 'login_id': 'sunrise',
                                               'valid_until': day(30), 'auction_limit': 1, 'retention_days': 20,
                                               'phone': '9800000000', 'amount': '15000'})
check('agency makes a client login', r.status_code == 200, r.get_data(as_text=True)[:150])
sun_id, sun_pw = r.get_json()['account']['id'], r.get_json()['password']
r = agency.post('/api/console/accounts', json={'kind': 'client', 'name': 'Copy', 'login_id': 'Sunrise',
                                               'valid_until': day(5), 'auction_limit': 1})
check('a login ID in use is refused (any case)', r.status_code == 400)
r = agency.post('/api/console/accounts', json={'kind': 'client', 'name': 'Bad', 'login_id': 'has space',
                                               'valid_until': day(5), 'auction_limit': 1})
check('a login ID with a space is refused', r.status_code == 400)
r = agency.post('/api/console/accounts', json={'kind': 'client', 'name': 'NoDate', 'login_id': 'nodate', 'auction_limit': 1})
check('a client needs a last day', r.status_code == 400)
r = agency.post('/api/console/accounts', json={'kind': 'client', 'name': 'Moon Club', 'login_id': 'moon',
                                               'valid_until': day(2), 'auction_limit': 2})
moon_id, moon_pw = r.get_json()['account']['id'], r.get_json()['password']

clients = {c['login_id']: c for c in agency.get('/api/console/accounts?kind=client').get_json()['accounts']}
check('client list shows both', set(clients) == {'sunrise', 'moon'}, str(list(clients)))
check('the first payment is recorded', clients['sunrise']['total_paid'] == 15000, str(clients['sunrise']))
check('a client with 2 days left is expiring', clients['moon']['standing'] == 'expiring', str(clients['moon']))
check('no password hash leaves the server', 'password_hash' not in clients['sunrise'])

# ── A client signs in and sees only their own ────────────────────────────────
owner_aid = owner.post('/api/auctions', json={'name': 'Owner Demo'}).get_json()['auction']['id']

sun = A.app.test_client()
r = login(sun, 'sunrise', sun_pw)
check('client signs in to the auction chooser', r.status_code == 200 and r.get_json()['url'] == '/admin', r.get_data(as_text=True)[:120])
me = sun.get('/api/auth/me').get_json()
check('client sees their access and events left', me['account']['auction_limit'] == 1 and me['account']['events_used'] == 0, str(me))
check('client cannot open the console page', sun.get('/console').status_code in (302, 403))
check('client cannot use the console API', sun.get('/api/console/accounts').status_code == 403)
check('client cannot list payments', sun.get('/api/console/payments').status_code == 403)
check('client sees no auctions yet', sun.get('/api/auctions').get_json()['auctions'] == [])
r = sun.post('/api/auctions/%d/open' % owner_aid)
check('client cannot open someone else\'s auction', r.status_code == 404, str(r.status_code))
r = sun.delete('/api/auctions/%d' % owner_aid)
check('client cannot delete someone else\'s auction', r.status_code == 404)

r = sun.post('/api/auctions', json={'name': 'Sunrise League', 'login_id': 'sunrise-desk', 'password': 'desk123'})
check('client creates their event', r.status_code == 200, r.get_data(as_text=True)[:150])
sun_aid = r.get_json()['auction']['id']
r = sun.post('/api/auctions', json={'name': 'Second'})
check('client cannot go past their events', r.status_code == 403 and 'all 1' in r.get_json()['error'], r.get_data(as_text=True)[:150])
r = sun.post('/api/auctions', json={'name': 'Clash', 'login_id': 'ravi', 'password': 'x'})
check('an auction login cannot reuse an account login ID', r.status_code in (400, 403))
listed = sun.get('/api/auctions').get_json()['auctions']
check('client lists only their own auction', [a['id'] for a in listed] == [sun_aid], str(listed))

sun.post('/api/teams', json={'name': 'Reds', 'total_budget': 1000})
sun.post('/api/players', json={'name': 'Opener', 'category': 'A', 'base_price': 10})
check('client runs their own auction', len(sun.get('/api/players').get_json()) == 1)

# Forcing the session onto another auction is refused.
with sun.session_transaction() as s:
    s['auction_id'] = owner_aid
r = sun.get('/api/players')
check('a client session pointed at another auction is refused', r.status_code == 403, str(r.status_code))
sun.post('/api/auctions/%d/open' % sun_aid)

# The console sees the client's auction, named.
row = next(a for a in agency.get('/api/auctions').get_json()['auctions'] if a['id'] == sun_aid)
check('the console names the client of each auction', row['client_name'] == 'Sunrise CC', str(row))
r = agency.post('/api/auctions', json={'name': 'Over limit', 'client_id': sun_id})
check('the console cannot go past a client\'s events either', r.status_code == 400)
r = agency.post('/api/auctions', json={'name': 'Moon Event', 'client_id': moon_id})
check('the console can make an event for a client', r.status_code == 200)

# ── A client confirms a wipe with their own password ─────────────────────────
pl = sun.get('/api/players').get_json()[0]
tm = sun.get('/api/teams').get_json()[0]
sun.post('/api/sell_player', json={'player_id': pl['id'], 'team_id': tm['id'], 'sold_price': 10})
r = sun.post('/api/reset', json={'password': 'Wipe@123x'})
check('a wrong password does not reset sales', r.status_code in (400, 401, 403), str(r.status_code))
r = sun.post('/api/reset', json={'password': sun_pw})
check('a client resets sales with their own password', r.status_code == 200, r.get_data(as_text=True)[:150])

# ── New password, suspend, reactivate ────────────────────────────────────────
r = agency.post('/api/console/accounts/%d/password' % sun_id)
check('agency makes a client a new password', r.status_code == 200)
new_pw = r.get_json()['password']
r = sun.get('/api/players')
check('the old sign-in is signed out at once', r.status_code == 401, str(r.status_code))
check('the old password no longer works', login(sun, 'sunrise', sun_pw).status_code == 401)
check('the new password works', login(sun, 'sunrise', new_pw).status_code == 200)

agency.post('/api/console/accounts/%d/status' % sun_id, json={'status': 'suspended'})
check('a suspended client is signed out', sun.get('/api/auctions').status_code == 401)
r = login(sun, 'sunrise', new_pw)
check('a suspended client cannot sign in', r.status_code == 403, r.get_data(as_text=True)[:120])
desk = A.app.test_client()
r = login(desk, 'sunrise-desk', 'desk123')
check('a suspended client\'s auction login is refused too', r.status_code == 403, r.get_data(as_text=True)[:120])
agency.post('/api/console/accounts/%d/status' % sun_id, json={'status': 'active'})
check('a reactivated client signs in again', login(sun, 'sunrise', new_pw).status_code == 200)
check('their auction login works again', login(desk, 'sunrise-desk', 'desk123').status_code == 200)

# ── Expiry: finish what is live, start nothing new ──────────────────────────
sun.post('/api/auctions/%d/open' % sun_aid)
sun.post('/api/auction/go_live')
agency.post('/api/console/accounts/%d' % sun_id, json={**clients['sunrise'], 'valid_until': day(-1), 'auction_limit': 5})
check('the client is now expired', A.client_standing({'status': 'active', 'valid_until': day(-1)})[0] == 'expired')
player = sun.get('/api/players').get_json()[0]
team = sun.get('/api/teams').get_json()[0]
r = sun.post('/api/sell_player', json={'player_id': player['id'], 'team_id': team['id'], 'sold_price': 10})
check('an expired client can still finish a live auction', r.status_code == 200, r.get_data(as_text=True)[:150])
r = sun.post('/api/auctions', json={'name': 'After expiry'})
check('an expired client cannot create an auction', r.status_code == 403, r.get_data(as_text=True)[:150])
r = sun.post('/api/auction/end')
check('an expired client can end their live auction', r.status_code == 200, r.get_data(as_text=True)[:150])
check('the client\'s data is kept their 20 days', r.get_json().get('retention_days') == 20, str(r.get_json()))
r = sun.post('/api/auction/reopen')
check('an expired client cannot reopen it', r.status_code == 403, str(r.status_code))
check('an expired client can still read the report', sun.get('/report').status_code == 200)
check('an expired client can still sign in', login(sun, 'sunrise', new_pw).status_code == 200)

# ── Payments and the activity log ────────────────────────────────────────────
r = agency.post('/api/console/payments', json={'account_id': moon_id, 'amount': 8000, 'paid_on': today.isoformat(), 'note': 'UPI'})
check('agency records a payment', r.status_code == 200)
r = agency.post('/api/console/payments', json={'account_id': moon_id, 'amount': 0})
check('a zero payment is refused', r.status_code == 400)
pay = agency.get('/api/console/payments').get_json()
check('payments total both clients', pay['totals']['total'] == 23000 and pay['totals']['this_month'] == 23000, str(pay['totals']))
pid = next(p['id'] for p in pay['payments'] if p['amount'] == 8000)
check('a payment can be deleted', agency.delete('/api/console/payments/%d' % pid).status_code == 200)
log = owner.get('/api/console/activity').get_json()['entries']
actions = [e['action'] for e in log]
for a in ['Created agency login', 'Created client', 'Recorded payment', 'Made a new password', 'Suspended',
          'Reactivated', 'Deleted payment', 'Created auction', 'Ended auction']:
    check('activity log records "%s"' % a, a in actions)
check('activity names who did it', any(e['actor'] == 'Ravi Agency' for e in log) and any(e['actor'] == 'Owner' for e in log))

# ── Deleting a client ────────────────────────────────────────────────────────
r = agency.delete('/api/console/accounts/%d' % moon_id)
check('agency deletes a client', r.status_code == 200)
check('a deleted client cannot sign in', login(A.app.test_client(), 'moon', moon_pw).status_code == 401)
check('a deleted client leaves the list', 'moon' not in [c['login_id'] for c in agency.get('/api/console/accounts?kind=client').get_json()['accounts']])
check('their payments keep their name', all(p['client_name'] for p in agency.get('/api/console/payments').get_json()['payments']))

# ── The owner's safety switch ────────────────────────────────────────────────
r = owner.post('/api/console/partners/suspend_all')
check('owner suspends every agency login', r.status_code == 200 and r.get_json()['suspended'] == 1, str(r.get_json()))
check('the agency is signed out at once', agency.get('/api/console/accounts').status_code == 401)
check('the agency cannot sign in', login(agency, 'ravi', ravi_pw).status_code == 403)
check('clients keep working', login(A.app.test_client(), 'sunrise', new_pw).status_code == 200)
owner.post('/api/console/accounts/%d/status' % ravi_id, json={'status': 'active'})
check('owner reactivates the agency', login(agency, 'ravi', ravi_pw).status_code == 200)

# ── Wrong passwords are limited ──────────────────────────────────────────────
guesser = A.app.test_client()
codes = [login(guesser, 'ravi', 'wrong%d' % i).status_code for i in range(9)]
check('the 9th wrong password is locked out', codes[:8] == [401] * 8 and codes[8] == 429, str(codes))
check('even the right password waits out the lock', login(guesser, 'ravi', ravi_pw).status_code == 429)

# ── Owner still runs everything ──────────────────────────────────────────────
check('owner lists every auction', len(owner.get('/api/auctions').get_json()['auctions']) == 3)
check('owner opens a client\'s auction', owner.post('/api/auctions/%d/open' % sun_aid).status_code == 200)

print('\n%s' % ('ALL CHECKS PASSED' if check.failed == 0 else '%d CHECK(S) FAILED' % check.failed))
sys.exit(1 if check.failed else 0)
