// The admin console: where the owner and the agency's staff manage clients,
// the agency's own logins, payments and the activity log. Clients themselves
// never see it; they sign in to the auction chooser (/admin).
const { useState, useEffect } = React;

async function api(method, url, body) {
    const res = await fetch(url, {
        method, headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch (e) { /* an HTML error page */ }
    if (res.status === 401) { window.location.href = '/login'; throw new Error('Signed out'); }
    if (!res.ok || data.error) throw new Error(data.message || data.error || ('Request failed (' + res.status + ')'));
    return data;
}

const rupees = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const fmtDate = (d) => {
    if (!d) return '—';
    const x = new Date(String(d).slice(0, 10) + 'T00:00:00');
    return isNaN(x) ? String(d).slice(0, 10) : x.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};
const todayPlus = (days) => {
    const d = new Date(); d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
};

const STANDING = {
    active:    { label: 'Active',    cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
    expiring:  { label: 'Expiring',  cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
    expired:   { label: 'Expired',   cls: 'bg-slate-500/15 text-slate-300 border-slate-500/30' },
    suspended: { label: 'Suspended', cls: 'bg-red-500/15 text-red-300 border-red-500/30' },
};
const AUCTION_STATUS = {
    setup:  'bg-sky-500/15 text-sky-300 border-sky-500/30',
    live:   'bg-red-500/15 text-red-300 border-red-500/30',
    ended:  'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    purged: 'bg-slate-500/15 text-slate-400 border-slate-500/30',
};

const Chip = ({ cls, children }) => (
    <span className={`text-[10px] font-black px-2 py-0.5 rounded-full border whitespace-nowrap ${cls}`}>{children}</span>
);

const Field = ({ label, hint, children }) => (
    <label className="block">
        <span className="block text-[11px] font-bold text-slate-400 mb-1.5 uppercase tracking-wide">{label}</span>
        {children}
        {hint && <span className="block text-[11px] text-slate-500 mt-1">{hint}</span>}
    </label>
);
const inputCls = 'w-full bg-slate-950 border border-slate-700 p-2.5 rounded-xl font-semibold text-white focus:border-amber-500 outline-none transition';
const btn = {
    primary: 'bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black px-4 py-2.5 rounded-xl transition',
    ghost: 'bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold px-4 py-2.5 rounded-xl transition',
    danger: 'bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-300 font-bold px-4 py-2.5 rounded-xl transition',
};

const Modal = ({ title, onClose, children, wide }) => (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-start md:items-center justify-center p-4 overflow-y-auto" onMouseDown={onClose}>
        <div className={`bg-slate-900 border border-slate-800 rounded-3xl w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} p-6 my-8 max-h-[90vh] overflow-y-auto`}
             onMouseDown={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-5">
                <h2 className="font-black text-lg">{title}</h2>
                <button onClick={onClose} className="text-slate-500 hover:text-white w-8 h-8"><i className="fa-solid fa-xmark"></i></button>
            </div>
            {children}
        </div>
    </div>
);

// A new login, or a reset password, shown once: the server keeps only a hash.
const Credentials = ({ account, password, onClose }) => {
    const [copied, setCopied] = useState(false);
    const site = window.location.origin + '/login';
    const message = account.is_demo
        ? `Try Auction Pro Suite\n\nSite: ${site}\nLogin ID: ${account.login_id}\nPassword: ${password}\n\nSign in under Auctioneer. A sample cricket auction (8 teams, 100 players) is ready: open it, click Go Live, and run the bidding. This demo works until ${fmtDate(account.valid_until)}.`
        : account.kind === 'client'
        ? `Your Auction Pro Suite login\n\nSite: ${site}\nLogin ID: ${account.login_id}\nPassword: ${password}\nValid until: ${fmtDate(account.valid_until)}\n\nOpen the site, and sign in under Auctioneer with this login ID and password.`
        : `Your Auction Pro Suite admin login\n\nSite: ${site}\nLogin ID: ${account.login_id}\nPassword: ${password}\n\nSign in under Auctioneer with this login ID and password; it opens the admin console.`;
    const copy = async () => {
        try { await navigator.clipboard.writeText(message); setCopied(true); setTimeout(() => setCopied(false), 2000); }
        catch (e) { window.prompt('Copy this message:', message); }
    };
    return (
        <Modal title={`Login for ${account.name}`} onClose={onClose}>
            <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-2 font-mono text-sm mb-4">
                <div><span className="text-slate-500">Login ID: </span>{account.login_id}</div>
                <div><span className="text-slate-500">Password: </span><span className="text-amber-300 font-bold">{password}</span></div>
            </div>
            <p className="text-xs text-amber-300/90 mb-5"><i className="fa-solid fa-triangle-exclamation mr-1.5"></i>
                This password is shown only now. Send it, then close this window. If it is lost, reset it.</p>
            <div className="flex gap-3">
                <button onClick={copy} className={btn.primary + ' flex-1'}>
                    <i className={`fa-solid ${copied ? 'fa-check' : 'fa-copy'} mr-2`}></i>{copied ? 'Copied' : 'Copy message for WhatsApp'}
                </button>
                <button onClick={onClose} className={btn.ghost}>Done</button>
            </div>
        </Modal>
    );
};

const AccountForm = ({ kind, account, onSaved, onClose }) => {
    const isNew = !account;
    const [f, setF] = useState(account ? {
        name: account.name || '', login_id: account.login_id || '', contact: account.contact || '',
        phone: account.phone || '', email: account.email || '', notes: account.notes || '',
        valid_until: (account.valid_until || '').slice(0, 10), auction_limit: account.auction_limit ?? 1,
        retention_days: account.retention_days ?? 10, brand_name: account.brand_name || '',
    } : {
        name: '', login_id: '', contact: '', phone: '', email: '', notes: '',
        valid_until: todayPlus(30), auction_limit: 1, retention_days: 10, amount: '',
    });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
    const suggestId = () => {
        if (f.login_id || !f.name) return;
        setF(x => ({ ...x, login_id: x.name.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 16) }));
    };
    const save = async () => {
        setBusy(true); setError('');
        try {
            const body = { ...f, kind };
            const d = isNew ? await api('POST', '/api/console/accounts', body)
                            : await api('POST', `/api/console/accounts/${account.id}`, body);
            onSaved(d);
        } catch (e) { setError(e.message); }
        setBusy(false);
    };
    const client = kind === 'client';
    return (
        <Modal title={isNew ? (client ? 'New client' : 'New agency login') : `Edit ${account.name}`} onClose={onClose}>
            <div className="space-y-4">
                <Field label={client ? 'Client name' : 'Staff member name'}>
                    <input autoFocus className={inputCls} value={f.name} onChange={set('name')} onBlur={suggestId}
                           placeholder={client ? 'Sunrise Cricket Club' : 'Rahul Mehta'} />
                </Field>
                <Field label="Login ID" hint="Letters, numbers, dots, dashes. Used to sign in.">
                    <input className={inputCls} value={f.login_id} onChange={set('login_id')} placeholder="sunrisecc" />
                </Field>
                {client && (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <Field label="Valid until" hint="Last day they can sign in">
                            <input type="date" className={inputCls} value={f.valid_until} onChange={set('valid_until')} />
                        </Field>
                        <Field label="Events allowed" hint="Auctions they may create">
                            <input type="number" min="0" className={inputCls} value={f.auction_limit} onChange={set('auction_limit')} />
                        </Field>
                        <Field label="Keep data (days)" hint="After an event ends">
                            <input type="number" min="1" max="365" className={inputCls} value={f.retention_days} onChange={set('retention_days')} />
                        </Field>
                    </div>
                )}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {client && <Field label="Contact person"><input className={inputCls} value={f.contact} onChange={set('contact')} /></Field>}
                    <Field label="Phone"><input className={inputCls} value={f.phone} onChange={set('phone')} /></Field>
                    <Field label="Email"><input type="email" className={inputCls} value={f.email} onChange={set('email')} /></Field>
                </div>
                {client && isNew && (
                    <Field label="Amount received (₹, optional)" hint="Recorded as a payment from this client">
                        <input type="number" min="0" className={inputCls} value={f.amount} onChange={set('amount')} placeholder="15000" />
                    </Field>
                )}
                <Field label="Notes"><textarea rows="2" className={inputCls} value={f.notes} onChange={set('notes')} /></Field>
                {error && <div className="text-red-400 text-sm font-bold">{error}</div>}
                <div className="flex gap-3 pt-1">
                    <button onClick={save} disabled={busy} className={btn.primary + ' flex-1'}>
                        {busy ? 'Saving…' : isNew ? 'Create login' : 'Save changes'}
                    </button>
                    <button onClick={onClose} className={btn.ghost}>Cancel</button>
                </div>
            </div>
        </Modal>
    );
};

// A demo login: one click, with a sample auction already set up.
const DemoForm = ({ onSaved, onClose }) => {
    const [f, setF] = useState({ name: '', phone: '' });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const save = async () => {
        setBusy(true); setError('');
        try { onSaved(await api('POST', '/api/console/demos', f)); }
        catch (e) { setError(e.message); }
        setBusy(false);
    };
    return (
        <Modal title="New demo login" onClose={onClose}>
            <p className="text-sm text-slate-400 mb-5">For someone you are showing the software to. They get a login with a cricket
                auction already set up (8 teams, 100 players), ready to go live. It works until the end of tomorrow, then removes itself.</p>
            <div className="space-y-4">
                <Field label="Who is it for?"><input autoFocus className={inputCls} value={f.name} placeholder="Green Valley Society"
                    onChange={e => setF({ ...f, name: e.target.value })} /></Field>
                <Field label="Phone (optional)"><input className={inputCls} value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} /></Field>
                {error && <div className="text-red-400 text-sm font-bold">{error}</div>}
                <div className="flex gap-3"><button onClick={save} disabled={busy} className={btn.primary + ' flex-1'}>{busy ? 'Setting up…' : 'Make demo login'}</button>
                    <button onClick={onClose} className={btn.ghost}>Cancel</button></div>
            </div>
        </Modal>
    );
};

const PaymentForm = ({ client, clients, onSaved, onClose }) => {
    const [f, setF] = useState({ account_id: client ? client.id : '', amount: '', paid_on: todayPlus(0), note: '' });
    const [error, setError] = useState('');
    const save = async () => {
        setError('');
        try { await api('POST', '/api/console/payments', f); onSaved(); }
        catch (e) { setError(e.message); }
    };
    return (
        <Modal title="Record a payment" onClose={onClose}>
            <div className="space-y-4">
                {!client && (
                    <Field label="Client">
                        <select className={inputCls} value={f.account_id} onChange={e => setF({ ...f, account_id: e.target.value })}>
                            <option value="">Choose…</option>
                            {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                    </Field>
                )}
                <div className="grid grid-cols-2 gap-4">
                    <Field label="Amount (₹)"><input type="number" min="1" autoFocus className={inputCls} value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></Field>
                    <Field label="Received on"><input type="date" className={inputCls} value={f.paid_on} onChange={e => setF({ ...f, paid_on: e.target.value })} /></Field>
                </div>
                <Field label="Note"><input className={inputCls} value={f.note} onChange={e => setF({ ...f, note: e.target.value })} placeholder="UPI, event 2 of 3…" /></Field>
                {error && <div className="text-red-400 text-sm font-bold">{error}</div>}
                <div className="flex gap-3"><button onClick={save} className={btn.primary + ' flex-1'}>Record payment</button>
                    <button onClick={onClose} className={btn.ghost}>Cancel</button></div>
            </div>
        </Modal>
    );
};

const openAuction = async (a) => {
    try { await api('POST', `/api/auctions/${a.id}/open`); window.location.href = '/admin'; }
    catch (e) { alert(e.message); }
};

const AuctionRow = ({ a, showClient }) => (
    <div onClick={() => openAuction(a)}
         className="group bg-slate-950/60 hover:bg-slate-800/70 border border-slate-800 rounded-xl px-4 py-3 flex items-center gap-3 cursor-pointer transition">
        <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold truncate">{a.name}</span>
                <Chip cls={AUCTION_STATUS[a.status] || AUCTION_STATUS.setup}>{a.status.toUpperCase()}</Chip>
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
                {showClient && (a.client_name ? a.client_name + ' · ' : 'No client · ')}
                {fmtDate(a.created_at)}{a.teams ? ` · ${a.teams} teams` : ''}{a.players ? ` · ${a.players} players` : ''}
            </div>
        </div>
        <span className="text-xs font-bold text-slate-500 group-hover:text-amber-400">Open <i className="fa-solid fa-arrow-right ml-1"></i></span>
    </div>
);

// White-labelling: the client's own name and logo on its sign-in page, stage,
// screens and cards. Only the owner can hide "Powered by Auction Pro Suite".
const BrandPanel = ({ client, isOwner, onChanged }) => {
    const [name, setName] = useState(client.brand_name || '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const run = async (fn) => {
        setBusy(true); setError('');
        try { await fn(); onChanged(); } catch (e) { setError(e.message); }
        setBusy(false);
    };
    const formFields = {
        name: client.name, login_id: client.login_id, contact: client.contact, phone: client.phone,
        email: client.email, notes: client.notes, valid_until: client.valid_until,
        auction_limit: client.auction_limit, retention_days: client.retention_days, brand_name: client.brand_name,
    };
    const save = (extra) => run(() => api('POST', `/api/console/accounts/${client.id}`, { ...formFields, ...extra }));
    const upload = (e) => {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!file) return;
        run(async () => {
            const body = new FormData();
            body.append('logo', file);
            const res = await fetch(`/api/console/accounts/${client.id}/logo`, { method: 'POST', body });
            const d = await res.json().catch(() => ({}));
            if (!res.ok || d.error) throw new Error(d.error || 'Upload failed');
        });
    };
    const removeLogo = () => run(() => api('DELETE', `/api/console/accounts/${client.id}/logo`));
    return (
        <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 mb-6">
            <h3 className="text-xs font-black text-slate-500 tracking-widest mb-1">BRANDING</h3>
            <p className="text-xs text-slate-500 mb-4">Their name and logo replace ours on their sign-in page and dashboard.
                New auctions start with them as the organiser.</p>
            <div className="flex flex-col md:flex-row gap-4 md:items-end">
                <div className="flex items-center gap-3">
                    <div className="w-20 h-20 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-center overflow-hidden shrink-0">
                        {client.brand_logo ? <img src={client.brand_logo} alt="" className="max-w-full max-h-full object-contain" />
                            : <i className="fa-regular fa-image text-2xl text-slate-700"></i>}
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <label className={btn.ghost + ' text-xs cursor-pointer text-center'}>
                            {client.brand_logo ? 'Change logo' : 'Upload logo'}
                            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={upload} disabled={busy} />
                        </label>
                        {client.brand_logo && <button onClick={removeLogo} disabled={busy} className="text-xs text-slate-500 hover:text-red-300">Remove</button>}
                    </div>
                </div>
                <div className="flex-1">
                    <Field label="Brand name" hint="Leave blank to use none">
                        <input className={inputCls} value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder={client.name} />
                    </Field>
                </div>
                <button onClick={() => save({ brand_name: name })} disabled={busy || name === (client.brand_name || '')} className={btn.primary}>Save</button>
            </div>
            <label className={`flex items-start gap-3 mt-4 text-sm ${isOwner ? 'cursor-pointer' : 'opacity-60'}`}>
                <input type="checkbox" className="mt-1 accent-amber-500" checked={!!client.white_label} disabled={!isOwner || busy}
                       onChange={e => save({ white_label: e.target.checked })} />
                <span><b>Hide "Powered by Auction Pro Suite"</b>
                    <span className="block text-xs text-slate-500">{isOwner ? 'Full white-label: our name appears nowhere on their screens.'
                        : 'Only the owner can change this.'}</span></span>
            </label>
            {error && <div className="text-red-400 text-sm font-bold mt-3">{error}</div>}
        </div>
    );
};

const ClientDetail = ({ client, auctions, payments, isOwner, onChanged, onClose }) => {
    const [editing, setEditing] = useState(false);
    const [paying, setPaying] = useState(false);
    const [creds, setCreds] = useState(null);
    const mine = auctions.filter(a => a.client_id === client.id);
    const paid = payments.filter(p => p.account_id === client.id);
    const st = STANDING[client.standing] || STANDING.active;
    const act = async (fn) => { try { await fn(); onChanged(); } catch (e) { alert(e.message); } };
    const resetPw = () => act(async () => {
        if (!confirm(`Make a new password for ${client.name}? The old one stops working, and anyone signed in is signed out.`)) return;
        const d = await api('POST', `/api/console/accounts/${client.id}/password`);
        setCreds(d);
    });
    const toggle = () => act(async () => {
        const next = client.status === 'suspended' ? 'active' : 'suspended';
        if (next === 'suspended' && !confirm(`Suspend ${client.name}? They are signed out at once and cannot sign in until you reactivate them.`)) return;
        await api('POST', `/api/console/accounts/${client.id}/status`, { status: next });
    });
    const remove = () => act(async () => {
        if (!confirm(`Delete ${client.name}? Their login stops working for good. Their payments and finished reports stay on record.`)) return;
        await api('DELETE', `/api/console/accounts/${client.id}`);
        onClose();
    });
    return (
        <Modal title={client.name} onClose={onClose} wide>
            <div className="flex items-center gap-2 flex-wrap mb-5">
                <Chip cls={st.cls}>{st.label}{client.standing === 'expiring' ? ` · ${client.days_left}d left` : ''}</Chip>
                <span className="text-xs text-slate-400">Login ID <b className="text-slate-200">{client.login_id}</b></span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
                {[['Valid until', fmtDate(client.valid_until)], ['Events used', `${client.events_used} of ${client.auction_limit}`],
                  ['Data kept', `${client.retention_days} days`], ['Paid', rupees(client.total_paid)]].map(([k, v]) => (
                    <div key={k} className="bg-slate-950/60 border border-slate-800 rounded-xl p-3">
                        <div className="text-[10px] font-bold text-slate-500 uppercase">{k}</div>
                        <div className="font-black mt-0.5">{v}</div>
                    </div>
                ))}
            </div>
            <div className="text-sm text-slate-400 space-y-1 mb-6">
                {client.contact && <div><i className="fa-solid fa-user w-5 text-slate-600"></i>{client.contact}</div>}
                {client.phone && <div><i className="fa-solid fa-phone w-5 text-slate-600"></i>{client.phone}</div>}
                {client.email && <div><i className="fa-solid fa-envelope w-5 text-slate-600"></i>{client.email}</div>}
                {client.notes && <div className="whitespace-pre-wrap"><i className="fa-solid fa-note-sticky w-5 text-slate-600"></i>{client.notes}</div>}
                <div className="text-xs text-slate-500">Created {fmtDate(client.created_at)}{client.created_by ? ` by ${client.created_by}` : ''} · Last sign-in {client.last_login_at ? fmtDate(client.last_login_at) : 'never'}</div>
            </div>
            <BrandPanel key={client.id} client={client} isOwner={isOwner} onChanged={onChanged} />
            <div className="flex flex-wrap gap-2 mb-7">
                <button onClick={() => setEditing(true)} className={btn.ghost}><i className="fa-solid fa-pen mr-2"></i>Edit / extend</button>
                <button onClick={() => setPaying(true)} className={btn.ghost}><i className="fa-solid fa-indian-rupee-sign mr-2"></i>Record payment</button>
                <button onClick={resetPw} className={btn.ghost}><i className="fa-solid fa-key mr-2"></i>New password</button>
                <button onClick={toggle} className={client.status === 'suspended' ? btn.ghost : btn.danger}>
                    <i className={`fa-solid ${client.status === 'suspended' ? 'fa-play' : 'fa-pause'} mr-2`}></i>{client.status === 'suspended' ? 'Reactivate' : 'Suspend'}
                </button>
                <button onClick={remove} className={btn.danger}><i className="fa-solid fa-trash mr-2"></i>Delete</button>
            </div>
            <h3 className="text-xs font-black text-slate-500 tracking-widest mb-2">AUCTIONS</h3>
            <div className="space-y-2 mb-6">
                {mine.length ? mine.map(a => <AuctionRow key={a.id} a={a} />)
                    : <div className="text-sm text-slate-500">No auctions yet.</div>}
            </div>
            <h3 className="text-xs font-black text-slate-500 tracking-widest mb-2">PAYMENTS</h3>
            <div className="space-y-1.5">
                {paid.length ? paid.map(p => (
                    <div key={p.id} className="flex justify-between text-sm bg-slate-950/60 border border-slate-800 rounded-xl px-4 py-2">
                        <span>{fmtDate(p.paid_on)}{p.note ? <span className="text-slate-500"> · {p.note}</span> : ''}</span>
                        <b>{rupees(p.amount)}</b>
                    </div>)) : <div className="text-sm text-slate-500">No payments recorded.</div>}
            </div>
            {editing && <AccountForm kind="client" account={client} onClose={() => setEditing(false)}
                                     onSaved={() => { setEditing(false); onChanged(); }} />}
            {paying && <PaymentForm client={client} onClose={() => setPaying(false)}
                                    onSaved={() => { setPaying(false); onChanged(); }} />}
            {creds && <Credentials account={creds.account} password={creds.password} onClose={() => setCreds(null)} />}
        </Modal>
    );
};

const ClientsTab = ({ data, reload }) => {
    const [q, setQ] = useState('');
    const [filter, setFilter] = useState('all');
    const [creating, setCreating] = useState(false);
    const [demo, setDemo] = useState(false);
    const [openId, setOpenId] = useState(null);
    const [creds, setCreds] = useState(null);
    const list = data.clients.filter(c =>
        (filter === 'all' || c.standing === filter) &&
        (!q || [c.name, c.login_id, c.contact, c.phone, c.email].join(' ').toLowerCase().includes(q.toLowerCase())));
    const open = data.clients.find(c => c.id === openId);
    const counts = data.clients.reduce((m, c) => (m[c.standing] = (m[c.standing] || 0) + 1, m), {});
    return (
        <div>
            <div className="flex flex-col md:flex-row gap-3 mb-4">
                <input className={inputCls + ' md:max-w-xs'} placeholder="Search clients…" value={q} onChange={e => setQ(e.target.value)} />
                <div className="flex gap-1.5 flex-wrap flex-1">
                    {['all', 'active', 'expiring', 'expired', 'suspended'].map(k => (
                        <button key={k} onClick={() => setFilter(k)}
                                className={`text-xs font-bold px-3 py-2 rounded-xl border transition ${filter === k ? 'bg-amber-500 text-slate-950 border-amber-500' : 'border-slate-800 text-slate-400 hover:text-white'}`}>
                            {k === 'all' ? `All (${data.clients.length})` : `${STANDING[k].label} (${counts[k] || 0})`}
                        </button>
                    ))}
                </div>
                <button onClick={() => setDemo(true)} className={btn.ghost}><i className="fa-solid fa-flask mr-2"></i>New demo</button>
                <button onClick={() => setCreating(true)} className={btn.primary}><i className="fa-solid fa-plus mr-2"></i>New client</button>
            </div>
            {list.length === 0 ? (
                <div className="text-slate-500 text-sm py-14 text-center border border-dashed border-slate-800 rounded-3xl">
                    {data.clients.length ? 'No clients match.' : 'No clients yet. Create the first one to give someone a login.'}
                </div>
            ) : (
                <div className="space-y-2">
                    {list.map(c => {
                        const st = STANDING[c.standing] || STANDING.active;
                        return (
                            <div key={c.id} onClick={() => setOpenId(c.id)}
                                 className="bg-slate-900 hover:bg-slate-800/80 border border-slate-800 rounded-2xl p-4 grid grid-cols-2 md:grid-cols-6 gap-3 items-center cursor-pointer transition">
                                <div className="col-span-2 min-w-0">
                                    <div className="font-black truncate">{c.name}</div>
                                    <div className="text-[11px] text-slate-500 truncate">{c.login_id}{c.contact ? ' · ' + c.contact : ''}{c.phone ? ' · ' + c.phone : ''}</div>
                                </div>
                                <div className="flex gap-1.5 flex-wrap"><Chip cls={st.cls}>{st.label}{c.standing === 'expiring' ? ` · ${c.days_left}d` : ''}</Chip>
                                    {c.is_demo && <Chip cls="bg-violet-500/15 text-violet-300 border-violet-500/30">Demo</Chip>}</div>
                                <div className="text-xs"><div className="text-slate-500">Valid until</div><b>{fmtDate(c.valid_until)}</b></div>
                                <div className="text-xs"><div className="text-slate-500">Events</div><b>{c.events_used} / {c.auction_limit}</b></div>
                                <div className="text-xs"><div className="text-slate-500">Paid</div><b>{rupees(c.total_paid)}</b></div>
                            </div>
                        );
                    })}
                </div>
            )}
            {creating && <AccountForm kind="client" onClose={() => setCreating(false)}
                                      onSaved={(d) => { setCreating(false); setCreds(d); reload(); }} />}
            {demo && <DemoForm onClose={() => setDemo(false)} onSaved={(d) => { setDemo(false); setCreds(d); reload(); }} />}
            {creds && <Credentials account={creds.account} password={creds.password} onClose={() => setCreds(null)} />}
            {open && <ClientDetail client={open} auctions={data.auctions} payments={data.payments} isOwner={data.isOwner}
                                   onChanged={reload} onClose={() => setOpenId(null)} />}
        </div>
    );
};

const AuctionsTab = ({ data }) => {
    const [q, setQ] = useState('');
    const list = data.auctions.filter(a => !q || (a.name + ' ' + (a.client_name || '')).toLowerCase().includes(q.toLowerCase()));
    return (
        <div>
            <div className="flex gap-3 mb-4">
                <input className={inputCls + ' max-w-xs'} placeholder="Search auctions…" value={q} onChange={e => setQ(e.target.value)} />
                <div className="flex-1"></div>
                <a href="/admin" className={btn.ghost}><i className="fa-solid fa-plus mr-2"></i>Create / choose auction</a>
            </div>
            <div className="space-y-2">
                {list.length ? list.map(a => <AuctionRow key={a.id} a={a} showClient />)
                    : <div className="text-slate-500 text-sm py-14 text-center border border-dashed border-slate-800 rounded-3xl">No auctions.</div>}
            </div>
        </div>
    );
};

const PaymentsTab = ({ data, reload }) => {
    const [adding, setAdding] = useState(false);
    const t = data.totals;
    const remove = async (p) => {
        if (!confirm(`Delete the payment of ${rupees(p.amount)} from ${p.client_name}?`)) return;
        try { await api('DELETE', `/api/console/payments/${p.id}`); reload(); } catch (e) { alert(e.message); }
    };
    return (
        <div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
                {[['Total received', rupees(t.total)], ['This month', rupees(t.this_month)],
                  ['Owner share (50%)', rupees(t.total / 2)], ['Agency share (50%)', rupees(t.total / 2)]].map(([k, v]) => (
                    <div key={k} className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
                        <div className="text-[10px] font-bold text-slate-500 uppercase">{k}</div>
                        <div className="text-xl font-black mt-1">{v}</div>
                    </div>
                ))}
            </div>
            <div className="flex justify-between items-center mb-3">
                <h3 className="text-xs font-black text-slate-500 tracking-widest">BY MONTH</h3>
                <button onClick={() => setAdding(true)} className={btn.primary}><i className="fa-solid fa-plus mr-2"></i>Record payment</button>
            </div>
            <div className="flex gap-2 flex-wrap mb-6">
                {t.by_month.length ? t.by_month.map(m => (
                    <div key={m.month} className="bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs">
                        <span className="text-slate-400">{m.month}</span> <b className="ml-1">{rupees(m.amount)}</b>
                    </div>)) : <span className="text-sm text-slate-500">Nothing yet.</span>}
            </div>
            <h3 className="text-xs font-black text-slate-500 tracking-widest mb-2">ALL PAYMENTS</h3>
            <div className="space-y-1.5">
                {data.payments.map(p => (
                    <div key={p.id} className="group flex items-center gap-3 text-sm bg-slate-900 border border-slate-800 rounded-xl px-4 py-2.5">
                        <span className="w-28 text-slate-400">{fmtDate(p.paid_on)}</span>
                        <span className="flex-1 min-w-0 truncate"><b>{p.client_name}</b>{p.note ? <span className="text-slate-500"> · {p.note}</span> : ''}</span>
                        <span className="text-[11px] text-slate-600 hidden md:inline">by {p.recorded_by}</span>
                        <b>{rupees(p.amount)}</b>
                        <button onClick={() => remove(p)} className="text-slate-600 hover:text-red-400 opacity-0 group-hover:opacity-100"><i className="fa-solid fa-trash"></i></button>
                    </div>
                ))}
            </div>
            {adding && <PaymentForm clients={data.clients} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); reload(); }} />}
        </div>
    );
};

const ActivityTab = ({ data }) => (
    <div className="space-y-1.5">
        {data.activity.length ? data.activity.map(e => (
            <div key={e.id} className="flex gap-3 text-sm bg-slate-900 border border-slate-800 rounded-xl px-4 py-2.5">
                <span className="w-40 shrink-0 text-slate-500 text-xs pt-0.5">{String(e.at).slice(0, 16).replace('T', ' ')}</span>
                <span className="font-bold shrink-0">{e.actor}</span>
                <span className="text-slate-300 min-w-0">{e.action}{e.detail ? <span className="text-slate-500"> · {e.detail}</span> : ''}</span>
            </div>
        )) : <div className="text-slate-500 text-sm py-14 text-center">No activity yet.</div>}
    </div>
);

// What clients see on their Help page: the training video, and whom to
// contact for help, an extension or another event.
const SettingsTab = ({ data, reload }) => {
    const [f, setF] = useState(data.help);
    const [msg, setMsg] = useState('');
    const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
    const save = async () => {
        setMsg('');
        try { await api('POST', '/api/console/settings', f); setMsg('Saved.'); reload(); }
        catch (e) { setMsg(e.message); }
    };
    return (
        <div className="max-w-xl space-y-5">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
                <h3 className="font-black">Training video</h3>
                <Field label="Video link" hint="A YouTube link (unlisted is fine) or any https:// link. Clients see it under Help.">
                    <input className={inputCls} value={f.help_video_url} onChange={set('help_video_url')} placeholder="https://youtu.be/…" />
                </Field>
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
                <h3 className="font-black">Support contact</h3>
                <p className="text-xs text-slate-500 -mt-2">Shown to clients on Help, and when their access or events run out.</p>
                <Field label="Name"><input className={inputCls} value={f.support_name} onChange={set('support_name')} placeholder="Auction Pro Suite support" /></Field>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <Field label="Phone / WhatsApp"><input className={inputCls} value={f.support_phone} onChange={set('support_phone')} placeholder="+91 98…" /></Field>
                    <Field label="Email"><input type="email" className={inputCls} value={f.support_email} onChange={set('support_email')} /></Field>
                </div>
            </div>
            <div className="flex items-center gap-4">
                <button onClick={save} className={btn.primary}>Save</button>
                {msg && <span className="text-sm text-slate-400">{msg}</span>}
            </div>
        </div>
    );
};

const TeamTab = ({ data, reload }) => {
    const [creating, setCreating] = useState(false);
    const [creds, setCreds] = useState(null);
    const act = async (fn) => { try { await fn(); reload(); } catch (e) { alert(e.message); } };
    const suspendAll = () => act(async () => {
        if (!confirm('Suspend every agency login now? They are signed out at once. Clients keep working.')) return;
        await api('POST', '/api/console/partners/suspend_all');
    });
    return (
        <div>
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 mb-5 text-sm text-slate-400">
                Only you, the owner, see this tab. Each agency staff member gets their own login. They can manage clients,
                auctions and payments, but not these logins.
            </div>
            <div className="flex gap-3 mb-4">
                <button onClick={() => setCreating(true)} className={btn.primary}><i className="fa-solid fa-plus mr-2"></i>New agency login</button>
                <div className="flex-1"></div>
                <button onClick={suspendAll} className={btn.danger}><i className="fa-solid fa-hand mr-2"></i>Suspend all agency logins</button>
            </div>
            <div className="space-y-2">
                {data.partners.length ? data.partners.map(p => (
                    <div key={p.id} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center gap-3">
                        <div className="flex-1 min-w-[12rem]">
                            <div className="font-black">{p.name} <Chip cls={(p.status === 'suspended' ? STANDING.suspended : STANDING.active).cls}>{p.status === 'suspended' ? 'Suspended' : 'Active'}</Chip></div>
                            <div className="text-[11px] text-slate-500">{p.login_id}{p.phone ? ' · ' + p.phone : ''} · last sign-in {p.last_login_at ? fmtDate(p.last_login_at) : 'never'}</div>
                        </div>
                        <button className={btn.ghost} onClick={() => act(async () => {
                            if (!confirm(`Make a new password for ${p.name}?`)) return;
                            setCreds(await api('POST', `/api/console/accounts/${p.id}/password`));
                        })}><i className="fa-solid fa-key mr-2"></i>New password</button>
                        <button className={p.status === 'suspended' ? btn.ghost : btn.danger} onClick={() => act(() =>
                            api('POST', `/api/console/accounts/${p.id}/status`, { status: p.status === 'suspended' ? 'active' : 'suspended' }))}>
                            {p.status === 'suspended' ? 'Reactivate' : 'Suspend'}</button>
                        <button className={btn.danger} onClick={() => act(async () => {
                            if (!confirm(`Delete ${p.name}'s login for good?`)) return;
                            await api('DELETE', `/api/console/accounts/${p.id}`);
                        })}><i className="fa-solid fa-trash"></i></button>
                    </div>
                )) : <div className="text-slate-500 text-sm py-14 text-center border border-dashed border-slate-800 rounded-3xl">No agency logins yet.</div>}
            </div>
            {creating && <AccountForm kind="partner" onClose={() => setCreating(false)}
                                      onSaved={(d) => { setCreating(false); setCreds(d); reload(); }} />}
            {creds && <Credentials account={creds.account} password={creds.password} onClose={() => setCreds(null)} />}
        </div>
    );
};

function Console() {
    const [me, setMe] = useState(null);
    const [data, setData] = useState(null);
    const [tab, setTab] = useState('clients');
    const [error, setError] = useState('');

    const reload = async () => {
        try {
            const [clients, auctions, pay, activity, help, partners] = await Promise.all([
                api('GET', '/api/console/accounts?kind=client'),
                api('GET', '/api/auctions'),
                api('GET', '/api/console/payments'),
                api('GET', '/api/console/activity'),
                api('GET', '/api/help'),
                me && me.is_owner ? api('GET', '/api/console/accounts?kind=partner') : Promise.resolve({ accounts: [] }),
            ]);
            setData({ clients: clients.accounts, auctions: auctions.auctions, payments: pay.payments,
                      totals: pay.totals, activity: activity.entries, help, partners: partners.accounts,
                      isOwner: !!(me && me.is_owner) });
            setError('');
        } catch (e) { setError(e.message); }
    };
    useEffect(() => { api('GET', '/api/auth/me').then(setMe).catch(e => setError(e.message)); }, []);
    useEffect(() => { if (me) reload(); }, [me]);

    const tabs = [['clients', 'Clients', 'fa-users'], ['auctions', 'Auctions', 'fa-gavel'],
                  ['payments', 'Payments', 'fa-indian-rupee-sign'], ['activity', 'Activity', 'fa-clock-rotate-left'],
                  ['settings', 'Help & contact', 'fa-circle-question']];
    if (me && me.is_owner) tabs.push(['team', 'Agency logins', 'fa-user-shield']);

    return (
        <div className="min-h-screen px-4 py-6 md:py-10">
            <div className="max-w-6xl mx-auto">
                <header className="flex flex-wrap items-center gap-4 mb-8">
                    <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-amber-500 to-orange-600 flex items-center justify-center text-2xl">🔨</div>
                    <div className="flex-1 min-w-0">
                        <h1 className="fredoka text-2xl md:text-3xl font-bold">Admin Console</h1>
                        <p className="text-xs text-slate-500">Auction Pro Suite{me ? ` · signed in as ${me.is_owner ? "Owner" : me.username}` : ''}</p>
                    </div>
                    <a href="/logout" className="text-slate-500 hover:text-white text-sm font-bold"><i className="fa-solid fa-right-from-bracket mr-1.5"></i>Log out</a>
                </header>
                <nav className="flex gap-1.5 overflow-x-auto mb-6 pb-1">
                    {tabs.map(([k, label, icon]) => (
                        <button key={k} onClick={() => setTab(k)}
                                className={`shrink-0 text-sm font-bold px-4 py-2.5 rounded-xl transition ${tab === k ? 'bg-slate-800 text-white' : 'text-slate-500 hover:text-white'}`}>
                            <i className={`fa-solid ${icon} mr-2`}></i>{label}
                        </button>
                    ))}
                </nav>
                {error && <div className="bg-red-500/10 border border-red-500/30 text-red-300 rounded-xl p-3 text-sm mb-4">{error}</div>}
                {!data ? <div className="text-slate-500 py-20 text-center">Loading…</div> : (
                    tab === 'clients' ? <ClientsTab data={data} reload={reload} /> :
                    tab === 'auctions' ? <AuctionsTab data={data} /> :
                    tab === 'payments' ? <PaymentsTab data={data} reload={reload} /> :
                    tab === 'activity' ? <ActivityTab data={data} /> :
                    tab === 'settings' ? <SettingsTab data={data} reload={reload} /> :
                    <TeamTab data={data} reload={reload} />
                )}
            </div>
        </div>
    );
}

ReactDOM.createRoot(document.getElementById('root')).render(<Console />);
