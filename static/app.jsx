const { useState, useEffect, useRef, useCallback } = React;

// ═══════════════════════════════════════════════
// SOUND & VOICE ENGINE
// ═══════════════════════════════════════════════
// Sound effects removed by request. Kept as no-op stubs so the existing
// SFX.bid()/sold()/draw()/reveal()/click()/undo() call sites stay valid.
const SFX = { bid(){}, sold(){}, draw(){}, reveal(){}, click(){}, undo(){} };

// Voice commentary removed by request — no-op stub keeps call sites valid.
const speakCommentary = () => {};

// A second tap while the first is still being saved is ignored: one click
// must not sell, pass or undo twice.
const busyActions = new Set();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;   // "1 player", "2 players"
const oneAtATime = (key, fn) => async (...args) => {
    if (busyActions.has(key)) return;
    busyActions.add(key);
    try { return await fn(...args); } finally { busyActions.delete(key); }
};

// ═══════════════════════════════════════════════
// SHARED COMPONENTS (Dark Themed)
// ═══════════════════════════════════════════════
const TEAM_COLORS = ['#3b82f6','#f59e0b','#10b981','#ef4444','#8b5cf6','#ec4899','#14b8a6','#f97316','#06b6d4','#84cc16'];
const PALETTE = ['#f59e0b', '#3b82f6', '#10b981', '#8b5cf6', '#ec4899', '#f97316', '#06b6d4', '#14b8a6', '#ef4444', '#84cc16', '#a855f7', '#6366f1'];

const SPORT_TEMPLATE_OPTIONS = {
    cricket:    [{id:'ck-gilded',label:'Gilded Frame'},{id:'ck-obsidian',label:'Obsidian Plate'},{id:'ck-editorial',label:'Editorial'}],
    football:   [{id:'arena',label:'Arena Portrait'},{id:'broadcast',label:'Broadcast Panel'},{id:'poster',label:'Photo Poster'}],
    badminton:  [{id:'bd-smash',label:'Smash — Match Night'},{id:'bd-net',label:'Net — Close Court'},{id:'bd-court',label:'Court — Indoor Hall'}],
    pickleball: [{id:'pb-hall',label:'Hall'},{id:'pb-sunset',label:'Sunset'},{id:'pb-press',label:'Press'}],
    tabletennis:[{id:'tt-table',label:'Table — Tournament'},{id:'tt-rally',label:'Rally — Match Hall'},{id:'tt-blade',label:'Blade — Paddle'}],
    multi:      [{id:'arena',label:'Arena Portrait'},{id:'collector',label:'Collector Card'},{id:'broadcast',label:'Broadcast Panel'},{id:'ck-house',label:'Full House — Packed Stand'}],
};

// ═══════════════════════════════════════════════
// MORE MENU (Overflow Dropdown for Secondary Actions)
// ═══════════════════════════════════════════════
const MoreMenu = ({ items, className = "" }) => {
    const [open, setOpen] = useState(false);
    const ref = useRef(null);
    useEffect(() => {
        const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, []);
    return (
        <div className={`relative ${className}`} ref={ref}>
            <button onClick={() => setOpen(!open)} className={`px-3 py-2 rounded-xl text-sm font-semibold transition-all flex items-center gap-1.5 border ${open ? 'bg-zinc-800 text-white border-zinc-600' : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-white hover:bg-zinc-800'}`}>
                <i className="fa-solid fa-ellipsis-vertical"></i>
                <span className="text-xs">More</span>
            </button>
            {open && (
                <div className="absolute right-0 top-full mt-2 w-56 max-h-[calc(100vh-6rem)] overflow-y-auto custom-scrollbar bg-zinc-900 border border-zinc-700 rounded-2xl shadow-2xl shadow-black/60 py-2 z-50 anim-scaleIn origin-top-right">
                    {items.map((item, i) => item.divider ? (
                        <div key={i} className="border-t border-zinc-800 my-1.5"></div>
                    ) : (
                        <button key={i} onClick={() => { setOpen(false); item.onClick?.(); }} className={`w-full text-left px-4 py-2 text-sm font-medium flex items-center gap-3 transition-colors ${item.danger ? 'text-red-400 hover:bg-red-500/10' : 'text-zinc-300 hover:bg-zinc-800 hover:text-white'}`}>
                            {item.icon && <i className={`fa-solid ${item.icon} w-4 text-center ${item.danger ? 'text-red-400' : 'text-zinc-500'}`}></i>}
                            <span>{item.label}</span>
                            {item.badge && <span className="ml-auto text-[0.6rem] font-bold text-zinc-500 bg-zinc-800 px-1.5 py-0.5 rounded">{item.badge}</span>}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
};

const getCatColor = (category) => {
    if (!category) return '#64748b';
    let hash = 0;
    for (let i = 0; i < category.length; i++) {
        hash = category.charCodeAt(i) + ((hash << 5) - hash);
    }
    return PALETTE[Math.abs(hash) % PALETTE.length];
};

const SPORT_PRESETS = [
    { id: 'multi_age', name: '⭐ Multi-Sport with Age & Gender', desc: '38 All-Stars with Age (20-74), Gender, Role, Base Price, Experience', event_name: 'Superstars All-Star Auction 2026' },
    { id: 'football', name: '⚽ Football (Soccer)', desc: '24 Players: Forward, Midfielder, Defender, Goalkeeper, Winger', event_name: 'Super Football League 2026' },
    { id: 'basketball', name: '🏀 Basketball', desc: '16 Players: Point Guard, Shooting Guard, Small/Power Forward, Center', event_name: 'Pro Basketball Draft 2026' },
    { id: 'esports', name: '🎮 Esports / Gaming', desc: '16 Pros: Duelist, Initiator, Controller, Sentinel, IGL', event_name: 'Champions Esports Auction 2026' },
    { id: 'art', name: '🎨 Fine Art & Antiques', desc: '13 Rare Lots: Oil Painting, Sculpture, Vintage Watch, Rare Coin, Furniture', event_name: 'Grand Heritage Art & Antiques' },
    { id: 'cricket', name: '🏏 Cricket (100 Players)', desc: '100 Players: Batsman, Bowler, All-Rounder, Wicket-Keeper, 50+, Female', event_name: 'Premier Cricket League 2026' }
];

const SPORT_THEMES = {
    cricket: { id: 'cricket', name: 'Cricket', emoji: '🏏', accent: '#f59e0b', accentName: 'amber',
        bg: 'radial-gradient(ellipse at 50% 120%, #1a3a1a 0%, #0a1f0a 40%, #050d05 100%)',
        overlay: 'radial-gradient(circle at 50% 0%, rgba(245,158,11,0.06) 0%, transparent 60%)',
        cardStyle: 'trading_card' },
    football: { id: 'football', name: 'Football', emoji: '⚽', accent: '#22c55e', accentName: 'green',
        bg: 'radial-gradient(ellipse at 50% 120%, #0a2e0a 0%, #061a06 40%, #030d03 100%)',
        overlay: 'radial-gradient(circle at 50% 0%, rgba(34,197,94,0.06) 0%, transparent 60%)',
        cardStyle: 'broadcast_banner' },
    badminton: { id: 'badminton', name: 'Badminton', emoji: '🏸', accent: '#3b82f6', accentName: 'blue',
        bg: 'radial-gradient(ellipse at 50% 120%, #0a1a3a 0%, #060f2a 40%, #030818 100%)',
        overlay: 'radial-gradient(circle at 50% 0%, rgba(59,130,246,0.06) 0%, transparent 60%)',
        cardStyle: 'spotlight' },
    pickleball: { id: 'pickleball', name: 'Pickleball', emoji: '🎾', accent: '#14b8a6', accentName: 'teal',
        bg: 'radial-gradient(ellipse at 50% 120%, #0a2a2a 0%, #061a1a 40%, #030d0d 100%)',
        overlay: 'radial-gradient(circle at 50% 0%, rgba(20,184,166,0.06) 0%, transparent 60%)',
        cardStyle: 'spotlight' },
    tabletennis: { id: 'tabletennis', name: 'Table Tennis', emoji: '🏓', accent: '#ff5a34', accentName: 'orange',
        bg: 'radial-gradient(ellipse at 50% 120%, #0a1c3a 0%, #06122a 40%, #030a18 100%)',
        overlay: 'radial-gradient(circle at 50% 0%, rgba(255,90,52,0.06) 0%, transparent 60%)',
        cardStyle: 'spotlight' },
    basketball: { id: 'basketball', name: 'Basketball', emoji: '🏀', accent: '#f97316', accentName: 'orange',
        bg: 'radial-gradient(ellipse at 50% 120%, #2a1a0a 0%, #1a0f06 40%, #0d0803 100%)',
        overlay: 'radial-gradient(circle at 50% 0%, rgba(249,115,22,0.06) 0%, transparent 60%)',
        cardStyle: 'trading_card' },
    esports: { id: 'esports', name: 'Esports', emoji: '🎮', accent: '#a855f7', accentName: 'purple',
        bg: 'radial-gradient(ellipse at 50% 120%, #1a0a2e 0%, #0f061a 40%, #08030d 100%)',
        overlay: 'radial-gradient(circle at 50% 0%, rgba(168,85,247,0.06) 0%, transparent 60%)',
        cardStyle: 'broadcast_banner' },
    art: { id: 'art', name: 'Art & Antiques', emoji: '🎨', accent: '#ef4444', accentName: 'red',
        bg: 'radial-gradient(ellipse at 50% 120%, #2a0a0a 0%, #1a0606 40%, #0d0303 100%)',
        overlay: 'radial-gradient(circle at 50% 0%, rgba(239,68,68,0.06) 0%, transparent 60%)',
        cardStyle: 'spotlight' },
    multi_sport: { id: 'multi_sport', name: 'Multi-Sport / General', emoji: '⭐', accent: '#f59e0b', accentName: 'amber',
        bg: 'linear-gradient(135deg, #070b14 0%, #0f172a 50%, #070b14 100%)',
        overlay: 'radial-gradient(circle at 50% 0%, rgba(245,158,11,0.04) 0%, transparent 60%)',
        cardStyle: 'spotlight' },
};

// Any hex accent → "r,g,b" for use in rgba(var(--accent-rgb), ...). Every
// SPORT_THEMES entry (and any future one) resolves correctly here, unlike
// the old 3-way ternary this replaced which silently fell back to blue
// for teal/orange/purple/red themes.
const hexToRgb = (hex) => {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
    return m ? `${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)}` : '245,158,11';
};

// Rich, sport-color-driven arena backdrop for the Live Hammer stage —
// floodlight beams + crowd bokeh + vignette + grain, tinted by whichever
// SPORT_THEMES accent is active. Purely decorative (no state), so it
// upgrades every sport theme uniformly without hardcoding any one sport's
// motifs into this general-purpose stage.
const ArenaAtmosphere = ({ theme }) => {
    const rgb = hexToRgb(theme.accent);
    return (
        <div className="absolute inset-0 overflow-hidden pointer-events-none">
            <div className="absolute inset-0" style={{ background: theme.overlay }} />
            <div className="absolute -top-24 left-[12%] w-[26%] h-[130%] origin-top"
                 style={{ background:`linear-gradient(180deg, rgba(${rgb},.16), transparent 60%)`, transform:'skewX(-8deg)', filter:'blur(8px)', animation:'arenaBeam 11s ease-in-out infinite' }} />
            <div className="absolute -top-24 right-[12%] w-[26%] h-[130%] origin-top"
                 style={{ background:`linear-gradient(180deg, rgba(${rgb},.16), transparent 60%)`, transform:'skewX(8deg)', filter:'blur(8px)', animation:'arenaBeam 13s ease-in-out infinite reverse' }} />
            <div className="absolute inset-x-0 top-[6%] h-[26%]" style={{
                backgroundImage:`radial-gradient(2px 2px at 24px 18px, rgba(255,255,255,.35), transparent),
                    radial-gradient(2px 2px at 84px 48px, rgba(${rgb},.55), transparent),
                    radial-gradient(2px 2px at 140px 24px, rgba(255,255,255,.28), transparent),
                    radial-gradient(2px 2px at 190px 58px, rgba(${rgb},.4), transparent)`,
                backgroundSize:'220px 76px', opacity:.5, animation:'arenaCrowd 5s ease-in-out infinite' }} />
            <div className="absolute inset-0" style={{ background:'radial-gradient(ellipse 92% 80% at 50% 45%, transparent 30%, rgba(2,4,10,.6) 100%)' }} />
            <div className="absolute inset-0 opacity-[.035]" style={{
                backgroundImage:`url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")` }} />
        </div>
    );
};

const PresetsModal = ({ onLoadPreset, onClose }) => {
    const [loadingId, setLoadingId] = useState(null);
    const handleSelect = async (presetId) => {
        setLoadingId(presetId);
        await onLoadPreset(presetId);
        setLoadingId(null);
        onClose();
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md anim-scaleIn" onClick={onClose}>
            <div className="bg-slate-900 border border-slate-700 rounded-3xl p-6 w-full max-w-xl shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto custom-scrollbar" onClick={e=>e.stopPropagation()}>
                <div className="flex justify-between items-center border-b border-slate-800 pb-3">
                    <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-300 flex items-center justify-center text-lg"><i className="fa-solid fa-bolt"></i></div>
                        <div>
                            <h3 className="fredoka text-lg font-bold text-white">Multi-Sport & Domain Presets</h3>
                            <p className="text-xs text-slate-400">Load test data from Excel to test auto-category creation</p>
                        </div>
                    </div>
                    <button onClick={onClose} className="text-slate-500 hover:text-white transition"><i className="fa-solid fa-xmark text-lg"></i></button>
                </div>
                <div className="space-y-2.5 max-h-[60vh] overflow-y-auto custom-scrollbar pr-1">
                    {SPORT_PRESETS.map(p => (
                        <button
                            key={p.id}
                            onClick={()=>handleSelect(p.id)}
                            disabled={loadingId === p.id}
                            className="w-full text-left bg-slate-950 hover:bg-slate-800/90 border border-slate-800 hover:border-blue-500/50 p-4 rounded-2xl transition flex items-center justify-between group"
                        >
                            <div>
                                <div className="font-bold text-white text-sm group-hover:text-blue-400 flex items-center gap-2">
                                    {p.name}
                                    <span className="text-[0.65rem] bg-blue-500/15 text-blue-300 border border-blue-500/30 px-2 py-0.5 rounded-full">{p.event_name}</span>
                                </div>
                                <p className="text-xs text-slate-400 mt-1">{p.desc}</p>
                            </div>
                            <div className="shrink-0 text-slate-500 group-hover:text-blue-400 text-sm">
                                {loadingId === p.id ? <i className="fa-solid fa-spinner animate-spin text-blue-400"></i> : <i className="fa-solid fa-arrow-right"></i>}
                            </div>
                        </button>
                    ))}
                </div>
            </div>
        </div>
    );
};

const PlayerPhoto = ({ url, name, size = 44 }) => {
    const [imgError, setImgError] = useState(false);
    useEffect(() => { setImgError(false); }, [url]);
    const initials = (name||'?').split(' ').map(w=>w[0]).join('').substring(0,2).toUpperCase();
    const colors = ['#ef4444','#f59e0b','#10b981','#3b82f6','#8b5cf6','#ec4899','#06b6d4','#f97316'];
    const bg = colors[(name||'').charCodeAt(0)%colors.length];
    if (url && !imgError) {
        return <img src={url} alt={name} onError={()=>setImgError(true)} style={{width:size,height:size,borderRadius:'50%',objectFit:'cover',border:'2.5px solid rgba(255,255,255,0.2)',boxShadow:'0 4px 12px rgba(0,0,0,0.4)'}} />;
    }
    return <div style={{width:size,height:size,borderRadius:'50%',background:bg,display:'flex',alignItems:'center',justifyContent:'center',color:'white',fontWeight:800,fontSize:size*0.35,border:'2.5px solid rgba(255,255,255,0.2)',boxShadow:'0 4px 12px rgba(0,0,0,0.4)'}}>{initials}</div>;
};

const CatBadge = ({ category }) => {
    const color = getCatColor(category);
    return <span className="text-[0.65rem] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full shadow-sm" style={{background:color+'25',color:color,border:`1px solid ${color}55`}}>{category || 'General'}</span>;
};

const PlayerAttributesBadges = ({ attributes, displayFields = [], max = 5, className = "" }) => {
    if (!attributes || typeof attributes !== 'object') return null;
    // Chosen columns, or the most useful ones (static/player_details.js).
    const entries = playerDetails(attributes, displayFields, max);
    if (entries.length === 0) return null;

    return (
        <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
            {entries.map(e => (
                <span key={e.key} className="text-[0.65rem] bg-slate-950/80 text-slate-300 border border-slate-800 px-2 py-0.5 rounded-lg font-semibold flex items-center gap-1 shadow-sm">
                    <span className="text-slate-500 font-bold uppercase text-[0.55rem]">{e.label}:</span>
                    <span className="text-white font-bold">{e.value}</span>
                </span>
            ))}
        </div>
    );
};

const Confetti = ({ show }) => {
    if (!show) return null;
    return <div className="fixed inset-0 pointer-events-none z-[999] overflow-hidden">
        {Array.from({length:45},(_,i)=>({left:Math.random()*100,delay:Math.random()*0.6,color:['#ef4444','#f59e0b','#10b981','#3b82f6','#8b5cf6','#ec4899','#14b8a6','#38bdf8'][i%8],size:6+Math.random()*10})).map((p,i)=>
            <div key={i} className="absolute" style={{left:`${p.left}%`,top:'-20px',width:p.size,height:p.size,background:p.color,borderRadius:Math.random()>0.5?'50%':'3px',animation:`confettiFall ${1.4+Math.random()}s ease-in ${p.delay}s forwards`}} />
        )}
    </div>;
};

// ═══════════════════════════════════════════════
// SPIN WHEEL (Faster 3.5s Spin Duration)
// ═══════════════════════════════════════════════
const SpinWheel = ({ items, title, onSelect, onClose }) => {
    const [selected, setSelected] = useState(items.map(i=>i.id));
    const [spinning, setSpinning] = useState(false);
    const [rotation, setRotation] = useState(0);
    const [winner, setWinner] = useState(null);
    const canvasRef = useRef(null);
    const active = items.filter(i=>selected.includes(i.id));

    const toggle = id => {
        if(spinning) return;
        if(selected.includes(id)){if(selected.length>1)setSelected(selected.filter(i=>i!==id));}
        else setSelected([...selected,id]);
    };

    useEffect(()=>{
        const cv=canvasRef.current; if(!cv||active.length<1) return;
        const ctx=cv.getContext('2d'),sz=cv.width,ctr=sz/2,r=ctr-8,n=active.length,a=2*Math.PI/n;
        ctx.clearRect(0,0,sz,sz);
        active.forEach((item,i)=>{
            const start=i*a-Math.PI/2,end=start+a;
            ctx.beginPath();ctx.moveTo(ctr,ctr);ctx.arc(ctr,ctr,r,start,end);ctx.closePath();
            const hue=(i*360/n+15)%360;
            ctx.fillStyle=`hsl(${hue},75%,50%)`;ctx.fill();
            ctx.strokeStyle='#0f172a';ctx.lineWidth=2.5;ctx.stroke();
            ctx.save();ctx.translate(ctr,ctr);ctx.rotate(start+a/2);
            ctx.textAlign='right';ctx.fillStyle='white';ctx.font=`bold ${Math.min(14,280/n)}px Fredoka`;
            ctx.shadowColor='rgba(0,0,0,0.8)';ctx.shadowBlur=4;
            ctx.fillText((item.name||'').substring(0,11),r-12,5);ctx.restore();
        });
        ctx.beginPath();ctx.arc(ctr,ctr,22,0,Math.PI*2);ctx.fillStyle='#0f172a';ctx.fill();
        ctx.strokeStyle='#3b82f6';ctx.lineWidth=3;ctx.stroke();
    },[active]);

    // Reduced by 2 seconds: from 5.5s down to 3.5s
    const spin = () => {
        if(spinning||active.length<1) return;
        SFX.click(); setSpinning(true); setWinner(null);
        const n=active.length,sa=360/n,wi=Math.floor(Math.random()*n),w=active[wi];
        const target=360-(wi*sa)-sa/2;
        const total=rotation+(360*(4+Math.random()*2))+target;
        setRotation(total);
        setTimeout(()=>{setSpinning(false);setWinner(w);SFX.sold();}, 3500);
    };

    return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md anim-scaleIn">
        <div className="bg-slate-900 border border-slate-700/80 rounded-3xl p-5 md:p-8 max-w-4xl w-full flex gap-5 md:p-8 shadow-[0_0_60px_rgba(0,0,0,0.8)] max-h-[90vh]">
            <div className="flex-1 flex flex-col items-center justify-center">
                <h2 className="fredoka text-2xl font-bold text-white mb-6 flex items-center gap-2">
                    <i className="fa-solid fa-dharmachakra text-yellow-400"></i> {title}
                </h2>
                <div className="relative">
                    <div className="absolute -top-3 left-1/2 -translate-x-1/2 z-20 w-0 h-0 border-l-[14px] border-l-transparent border-r-[14px] border-r-transparent border-t-[28px] border-t-red-500 drop-shadow-xl"></div>
                    <div className="rounded-full shadow-2xl border-4 border-slate-800" style={{width:300,height:300,transform:`rotate(${rotation}deg)`,transition:spinning?'transform 3.5s cubic-bezier(0.15,0.85,0.15,1)':'none',animation:spinning?'':'spinPulse 2s infinite'}}>
                        <canvas ref={canvasRef} width={300} height={300} className="w-full h-full rounded-full" />
                    </div>
                </div>
                {winner ? (
                    <div className="mt-6 text-center anim-bounceIn">
                        <p className="text-xs text-yellow-400 font-extrabold uppercase tracking-widest mb-1">Winner Selected!</p>
                        <p className="fredoka text-3xl font-bold text-white mb-4">{winner.name}</p>
                        <button onClick={()=>onSelect(winner)} className="bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-400 hover:to-emerald-500 text-white px-8 py-3 rounded-full fredoka font-bold text-lg hover:scale-105 transition shadow-lg shadow-green-500/25">✓ Confirm Selection</button>
                    </div>
                ) : (
                    <button onClick={spin} disabled={spinning||active.length<1} className={`mt-6 px-12 py-4 rounded-full fredoka font-bold text-xl transition-all ${spinning?'bg-slate-800 text-slate-500 cursor-wait':'bg-gradient-to-r from-yellow-400 via-amber-500 to-orange-500 hover:from-yellow-300 hover:to-orange-400 text-black hover:scale-105 shadow-xl shadow-yellow-500/20'}`}>
                        {spinning?'Spinning Fast (3.5s)... 🎰':'🎰 SPIN THE WHEEL!'}
                    </button>
                )}
            </div>
            <div className="w-64 bg-slate-950/80 rounded-2xl p-4 border border-slate-800 flex flex-col max-h-[75vh]">
                <div className="flex justify-between items-center mb-3 pb-2 border-b border-slate-800">
                    <span className="text-xs font-extrabold text-slate-400 uppercase tracking-wider">Include ({active.length})</span>
                    <button onClick={onClose} disabled={spinning} className="w-8 h-8 rounded-lg hover:bg-slate-800 flex items-center justify-center text-slate-400 hover:text-white transition"><i className="fa-solid fa-xmark"></i></button>
                </div>
                <div className="flex-1 overflow-y-auto space-y-1.5 custom-scrollbar pr-1">
                    {items.map(item=><label key={item.id} className={`flex items-center gap-2 p-2 rounded-xl cursor-pointer text-xs transition ${selected.includes(item.id)?'bg-blue-500/15 border border-blue-500/40 text-white':'bg-slate-900 border border-slate-800 text-slate-400 hover:bg-slate-850'}`}>
                        <input type="checkbox" className="w-4 h-4 rounded accent-blue-500" checked={selected.includes(item.id)} onChange={()=>toggle(item.id)} disabled={spinning} />
                        <span className="font-bold truncate">{item.name}</span>
                    </label>)}
                </div>
            </div>
        </div>
    </div>;
};

// ═══════════════════════════════════════════════
// TEAM ROSTER MODAL (Dark Themed)
// ═══════════════════════════════════════════════
// A player's role in their team (Captain, Owner...), typed by the admin when allotting.
const RoleBadge = ({ role }) => <span className="text-[0.6rem] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 whitespace-nowrap">{role}</span>;

// A team's squad. With `onChanged` given (the admin dashboard), "Edit squad"
// lets the auctioneer correct a sale mid-auction: move a player to another
// team, change the price or team role, or return the player to the pool.
// Purses are rebalanced on the server, and Undo reverses each change.
// This auction's event link (auction status): its audience screens, overlay
// and team sign-in open with ?e=<token>, because several auctions can be
// live at once and each link follows its own.
let EVENT_TOKEN = '';
const eventUrl = (path) =>
    window.location.origin + path + (EVENT_TOKEN ? (path.includes('?') ? '&' : '?') + 'e=' + EVENT_TOKEN : '');

// What the auctioneer sends a team owner to sign in.
const pinMessage = (name, pin) =>
    `${name}: open ${eventUrl('/login')}, choose "${name}" under Team Owner, and enter the PIN ${pin}`;

const TeamRosterModal = ({ team, onClose, teams = [], onChanged }) => {
    // The team's sign-in PIN, for the auctioneer to send the team owner.
    const [pin, setPin] = useState('');
    const [pinCopied, setPinCopied] = useState(false);
    useEffect(() => {
        fetch('/api/teams/pins').then(r => r.ok ? r.json() : []).then(list => {
            const mine = (list || []).find(t => t.id === team.id);
            setPin(mine ? mine.pin : '');
        }).catch(() => {});
    }, [team.id]);
    const renewPin = async () => {
        if (!confirm(`Give ${team.name} a new PIN? The old one stops working for new sign-ins; phones already signed in stay in.`)) return;
        const r = await fetch(`/api/teams/${team.id}/pin`, { method: 'POST' });
        const d = await r.json().catch(() => ({}));
        if (r.ok) setPin(d.pin); else alert(d.error || 'Could not change the PIN');
    };
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(null);   // { id, team_id, price, role } of the player being edited
    const [busy, setBusy] = useState(false);
    if(!team) return null;
    const openDraft = p => setDraft({ id: p.id, team_id: String(team.id), price: String(p.sold_price ?? 0), role: p.team_role || '' });
    const saveDraft = async (p, toPool) => {
        if (!toPool && !(parseFloat(draft.price) >= 0)) { alert('Enter a price of 0 or more.'); return; }
        if (toPool && !confirm(`Return ${p.name} to the auction pool?\n\n${team.name} gets ${fmtL(p.sold_price)} back, and ${p.name} can be auctioned again.`)) return;
        setBusy(true);
        const body = toPool
            ? { player_id: p.id, status: 'unsold' }
            : { player_id: p.id, status: 'sold', team_id: draft.team_id, sold_price: parseFloat(draft.price), team_role: draft.role.trim() };
        const r = await fetch('/api/players/edit_sale', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const d = await r.json().catch(() => ({}));
        setBusy(false);
        if (!r.ok) { alert(d.message || d.error || 'Could not save the change.'); return; }
        setDraft(null);
        onChanged && onChanged();
    };
    const pct=Math.max(0,Math.min(100,(team.remaining_budget/team.total_budget)*100));
    return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md anim-scaleIn p-4" onClick={onClose}>
        <div className="bg-slate-900 border border-slate-700 rounded-3xl w-full max-w-7xl h-[90vh] shadow-2xl flex flex-col overflow-hidden" onClick={e=>e.stopPropagation()}>
            {/* Header — always visible, never scrolls away */}
            <div className="flex justify-between items-center px-8 py-5 border-b border-slate-800 shrink-0">
                <div className="flex items-center gap-4">
                    <div className="w-16 h-16 rounded-2xl flex items-center justify-center text-white fredoka font-bold text-3xl shadow-lg shrink-0" style={{background:team.color||'#3b82f6'}}>
                        {team.logo_url ? <img src={team.logo_url} className="w-12 h-12 object-contain" /> : team.name[0]}
                    </div>
                    <div>
                        <h2 className="fredoka text-4xl font-bold text-white leading-tight">{team.name}</h2>
                        <p className="text-base text-slate-400 font-bold mt-1">{plural(team.player_count||0, 'player')} acquired &bull; {fmtL((team.total_budget-team.remaining_budget))} spent</p>
                    </div>
                </div>
                <button onClick={onClose} className="w-11 h-11 rounded-xl hover:bg-slate-800 flex items-center justify-center text-slate-400 hover:text-white transition shrink-0"><i className="fa-solid fa-xmark text-2xl"></i></button>
            </div>

            {/* Landscape body: left = stats column, right = squad roster */}
            <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[380px_1fr]">
                {/* LEFT: Purse, Analytics, Requirements */}
                <div className="p-6 space-y-5 overflow-y-auto custom-scrollbar border-b lg:border-b-0 lg:border-r border-slate-800">
                    <div className="bg-slate-950 rounded-2xl p-5 text-center border border-slate-800">
                        <p className="text-sm text-slate-400 font-bold uppercase tracking-widest">Remaining Purse</p>
                        <p className={`fredoka text-5xl font-bold mt-1 ${pct>20?'text-green-400':'text-red-400'}`}>{fmtL(team.remaining_budget)}</p>
                        <div className="bg-slate-800 rounded-full h-3 mt-3 overflow-hidden"><div className={`h-full rounded-full transition-all ${pct>50?'bg-green-400':pct>20?'bg-yellow-400':'bg-red-400'}`} style={{width:`${pct}%`}}></div></div>
                    </div>

                    <div className="bg-slate-950 rounded-2xl p-5 border border-slate-800 space-y-3">
                        <p className="text-sm text-slate-400 font-bold uppercase tracking-widest">Team Analytics</p>
                        {(() => {
                            const spent = team.total_budget - team.remaining_budget;
                            if (spent <= 0 || !team.players || team.players.length === 0) return <div className="text-sm text-slate-500 text-center py-2">No purchases yet.</div>;
                            const catSpent = {};
                            team.players.forEach(p => {
                                const c = p.category || 'Uncategorized';
                                catSpent[c] = (catSpent[c] || 0) + p.sold_price;
                            });
                            const sorted = Object.keys(catSpent).sort((a,b) => catSpent[b] - catSpent[a]);
                            return (
                                <div className="space-y-3">
                                    <div className="w-full h-4 rounded-full flex overflow-hidden border border-slate-800 bg-slate-900">
                                        {sorted.map((c, i) => {
                                            const p = (catSpent[c] / spent) * 100;
                                            const col = getCatColor(c);
                                            return <div key={i} title={`${c}: ${catSpent[c]}L (${p.toFixed(1)}%)`} style={{width: `${p}%`, background: col}}></div>;
                                        })}
                                    </div>
                                    <div className="flex flex-wrap gap-3">
                                        {sorted.map((c, i) => {
                                            const p = (catSpent[c] / spent) * 100;
                                            const col = getCatColor(c);
                                            return (
                                                <div key={i} className="flex items-center gap-2 text-sm font-bold text-slate-300">
                                                    <div className="w-3 h-3 rounded-[3px]" style={{background: col}}></div>
                                                    {c} ({p.toFixed(0)}%)
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            );
                        })()}
                    </div>

                    {team.fulfillment && team.fulfillment.length>0 && <div className="bg-slate-950 rounded-2xl p-5 border border-slate-800">
                        <p className="text-sm font-extrabold text-slate-400 uppercase tracking-widest mb-3">Category Requirements</p>
                        <div className="flex flex-wrap gap-2.5">
                            {team.fulfillment.map((f,i)=><span key={i} className={`text-sm font-bold px-3 py-1.5 rounded-full border ${f.met?'bg-green-500/20 text-green-400 border-green-500/30':'bg-orange-500/20 text-orange-400 border-orange-500/30'}`}>{f.category}: {f.have}/{f.min} {f.met?'✅':'⚠️'}</span>)}
                        </div>
                    </div>}

                    {/* Shareable link */}
                    <div className="flex items-center gap-2">
                        <i className="fa-solid fa-link text-blue-400 text-base shrink-0"></i>
                        <input readOnly value={`${window.location.origin}/team/${team.id}`} className="flex-1 min-w-0 bg-slate-950 border border-slate-700 text-blue-400 px-3 py-2.5 rounded-xl text-sm font-bold" onClick={e=>{e.target.select();navigator.clipboard?.writeText(e.target.value);}} />
                        <span className="text-sm text-slate-400 font-bold shrink-0">Copy</span>
                    </div>
                    {pin && <div className="flex items-center gap-2 flex-wrap">
                        <i className="fa-solid fa-key text-amber-400 text-base shrink-0"></i>
                        <span className="text-sm text-slate-400 font-bold">Team PIN</span>
                        <span className="font-mono text-xl font-extrabold text-amber-300 tracking-[0.3em] px-1">{pin}</span>
                        <button onClick={() => { navigator.clipboard?.writeText(pinMessage(team.name, pin)); setPinCopied(true); setTimeout(() => setPinCopied(false), 2000); }}
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold">{pinCopied ? '✓ Copied' : 'Copy message'}</button>
                        <button onClick={renewPin} className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 text-xs font-bold">New PIN</button>
                    </div>}
                </div>

                {/* RIGHT: Squad Roster — big cards, hall-readable */}
                <div className="p-6 overflow-y-auto custom-scrollbar">
                    <div className="flex items-center justify-between gap-3 mb-3">
                        <p className="text-sm font-extrabold text-slate-400 uppercase tracking-widest">Squad Roster</p>
                        {onChanged && team.players && team.players.length > 0 && <button onClick={() => { setEditing(!editing); setDraft(null); }}
                            className={`px-4 py-2 rounded-xl text-sm font-extrabold transition ${editing ? 'bg-amber-500 text-black' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'}`}>
                            <i className={`fa-solid ${editing ? 'fa-check' : 'fa-pen'} mr-2`}></i>{editing ? 'Done' : 'Edit squad'}
                        </button>}
                    </div>
                    {editing && <p className="text-sm text-amber-300 font-bold mb-3">Click a player to change their team, sold price or role, or to return them to the auction pool.</p>}
                    {(!team.players||team.players.length===0)?<div className="text-center py-16 text-slate-500"><p className="text-5xl mb-2">🏏</p><p className="font-bold text-lg">No players acquired yet</p></div>
                    :<div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {team.players.map(p=>{
                            const open = editing && draft && draft.id === p.id;
                            return <div key={p.id} className={`p-4 bg-slate-950 rounded-2xl border transition ${open ? 'border-amber-500 md:col-span-2' : editing ? 'border-slate-700 hover:border-amber-500/60 cursor-pointer' : 'border-slate-800'}`}
                                onClick={() => editing && !open && openDraft(p)}>
                                <div className="flex items-center gap-4">
                                    <PlayerPhoto url={p.photo_url} name={p.name} size={56} />
                                    <div className="flex-1 min-w-0"><div className="font-bold text-white text-lg truncate">{p.name}</div><div className="flex items-center gap-1.5 flex-wrap">{p.team_role&&<RoleBadge role={p.team_role}/>}{p.category&&<CatBadge category={p.category}/>}</div></div>
                                    <span className="fredoka font-bold text-green-400 text-xl shrink-0">{fmtL(p.sold_price)}</span>
                                    {editing && !open && <i className="fa-solid fa-pen text-slate-500 shrink-0"></i>}
                                </div>
                                {open && <div className="mt-4 pt-4 border-t border-slate-800 space-y-3" onClick={e => e.stopPropagation()}>
                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                        <label className="text-xs font-extrabold text-slate-400 uppercase tracking-wider">Team
                                            <select value={draft.team_id} onChange={e => setDraft({ ...draft, team_id: e.target.value })}
                                                className="mt-1 w-full bg-slate-900 border border-slate-700 text-white p-2.5 rounded-xl font-bold text-sm">
                                                {teams.map(t => <option key={t.id} value={String(t.id)}>{t.name} ({fmtL(t.remaining_budget)} left)</option>)}
                                            </select></label>
                                        <label className="text-xs font-extrabold text-slate-400 uppercase tracking-wider">Sold price (L)
                                            <input type="number" min="0" step="any" value={draft.price} onChange={e => setDraft({ ...draft, price: e.target.value })}
                                                className="mt-1 w-full bg-slate-900 border border-slate-700 text-white p-2.5 rounded-xl font-bold text-sm" />
                                            <span className="text-[0.7rem] text-slate-500 normal-case tracking-normal">{fmtL(parseFloat(draft.price) || 0)}</span></label>
                                        <label className="text-xs font-extrabold text-slate-400 uppercase tracking-wider">Role in team
                                            <input type="text" list="team-role-options" maxLength={40} placeholder="Optional — Captain, Owner…" value={draft.role} onChange={e => setDraft({ ...draft, role: e.target.value })}
                                                className="mt-1 w-full bg-slate-900 border border-slate-700 text-white p-2.5 rounded-xl font-bold text-sm" /></label>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        <button disabled={busy} onClick={() => saveDraft(p, false)} className="bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-black px-5 py-2.5 rounded-xl font-extrabold text-sm"><i className="fa-solid fa-floppy-disk mr-2"></i>Save change</button>
                                        <button disabled={busy} onClick={() => saveDraft(p, true)} className="bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-300 px-5 py-2.5 rounded-xl font-extrabold text-sm"><i className="fa-solid fa-rotate-left mr-2"></i>Return to auction pool</button>
                                        <button disabled={busy} onClick={() => setDraft(null)} className="bg-slate-800 hover:bg-slate-700 text-slate-300 px-5 py-2.5 rounded-xl font-bold text-sm">Cancel</button>
                                    </div>
                                </div>}
                            </div>;
                        })}
                    </div>}
                    <datalist id="team-role-options">{['Owner','Captain','Vice-Captain','Mentor','Icon Player','Coach'].map(r=><option key={r} value={r} />)}</datalist>
                </div>
            </div>
        </div>
    </div>;
};

// ═══════════════════════════════════════════════
// TRADE MODAL — sold players between two teams, at their sale prices
// ═══════════════════════════════════════════════
const TradeModal = ({ teams, onClose, onDone }) => {
    const [a, setA] = useState(teams[0] ? teams[0].id : '');
    const [b, setB] = useState(teams[1] ? teams[1].id : '');
    const [fromA, setFromA] = useState([]);
    const [fromB, setFromB] = useState([]);
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState('');
    const ta = teams.find(t => String(t.id) === String(a));
    const tb = teams.find(t => String(t.id) === String(b));
    const toggle = (list, set, id) => set(list.includes(id) ? list.filter(x => x !== id) : [...list, id]);
    const worth = (team, ids) => ((team && team.players) || []).filter(p => ids.includes(p.id)).reduce((n, p) => n + (p.sold_price || 0), 0);
    const outA = worth(ta, fromA), outB = worth(tb, fromB);
    const after = { a: ta ? ta.remaining_budget + outA - outB : 0, b: tb ? tb.remaining_budget + outB - outA : 0 };
    const ready = ta && tb && String(a) !== String(b) && (fromA.length || fromB.length);
    const record = async (override) => {
        setBusy(true); setMsg('');
        try {
            const r = await fetch('/api/trade', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ team_a: a, team_b: b, from_a: fromA, from_b: fromB, override_category_max: !!override }) });
            const d = await r.json().catch(() => ({}));
            if (r.ok) { onDone(); onClose(); return; }
            const text = d.message || d.error || 'The trade did not go through';
            // Past a category maximum: only if the auctioneer confirms.
            if (!override && d.error === 'category_full' && confirm(text + '\n\nRecord the trade anyway?')) { setBusy(false); return record(true); }
            setMsg(text);
        } catch (e) { setMsg('No connection. Try again.'); }
        setBusy(false);
    };
    const side = (team, value, setValue, picked, setPicked, other) => (
        <div className="flex-1 min-w-0 space-y-2">
            <select value={value} onChange={e => { setValue(e.target.value); setPicked([]); }}
                className="w-full bg-slate-950 border border-slate-700 text-white px-3 py-2 rounded-xl text-sm font-bold">
                {teams.map(t => <option key={t.id} value={t.id} disabled={String(t.id) === String(other)}>{t.name}</option>)}
            </select>
            <div className="max-h-64 overflow-y-auto custom-scrollbar space-y-1 pr-1">
                {((team && team.players) || []).length === 0 && <p className="text-xs text-slate-500 font-bold py-3 text-center">No players yet</p>}
                {((team && team.players) || []).map(p => (
                    <label key={p.id} className={`flex items-center gap-2 p-2 rounded-lg border cursor-pointer text-sm ${picked.includes(p.id) ? 'border-amber-500 bg-amber-500/10' : 'border-slate-800 bg-slate-950 hover:border-slate-600'}`}>
                        <input type="checkbox" checked={picked.includes(p.id)} onChange={() => toggle(picked, setPicked, p.id)} />
                        <span className="flex-1 min-w-0 truncate font-bold text-slate-200">{p.name}</span>
                        <span className="text-[0.65rem] text-slate-500 font-bold">{p.category}</span>
                        <span className="text-xs text-amber-400 font-extrabold">{fmtL(p.sold_price)}</span>
                    </label>
                ))}
            </div>
        </div>
    );
    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md anim-scaleIn p-4" onClick={onClose}>
            <div className="bg-slate-900 border border-slate-700 rounded-3xl p-6 max-w-3xl w-full shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto custom-scrollbar" onClick={e => e.stopPropagation()}>
                <div className="flex justify-between items-center pb-3 border-b border-slate-800">
                    <div>
                        <h3 className="fredoka text-xl font-bold text-white">Trade Players</h3>
                        <p className="text-xs text-slate-400 font-bold">Tick who each team gives. Players move at their sale prices; each purse pays for what it gains.</p>
                    </div>
                    <button onClick={onClose} className="w-8 h-8 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center"><i className="fa-solid fa-xmark"></i></button>
                </div>
                <div className="flex flex-col md:flex-row gap-4 items-stretch">
                    {side(ta, a, setA, fromA, setFromA, b)}
                    <div className="flex md:flex-col items-center justify-center text-slate-500 text-xl"><i className="fa-solid fa-right-left"></i></div>
                    {side(tb, b, setB, fromB, setFromB, a)}
                </div>
                {ready && <div className="grid grid-cols-2 gap-3 text-xs font-bold">
                    {[[ta, after.a], [tb, after.b]].map(([t, left]) => (
                        <div key={t.id} className={`p-3 rounded-xl border ${left < 0 ? 'border-red-500/50 bg-red-500/10 text-red-300' : 'border-slate-800 bg-slate-950 text-slate-300'}`}>
                            {t.name} purse: {fmtL(t.remaining_budget)} → <span className="text-white">{fmtL(left)}</span>
                        </div>
                    ))}
                </div>}
                {msg && <p className="text-sm text-red-400 font-bold">{msg}</p>}
                <div className="flex justify-end gap-2">
                    <button onClick={onClose} className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-sm font-bold">Cancel</button>
                    <button onClick={() => record(false)} disabled={!ready || busy}
                        className="px-5 py-2 rounded-xl bg-amber-500 disabled:opacity-40 text-black text-sm font-extrabold">{busy ? 'Recording…' : 'Record Trade'}</button>
                </div>
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════
// SHARE MODAL (Dark Themed)
// ═══════════════════════════════════════════════
const ShareModal = ({ teams, onClose }) => {
    const [copied, setCopied] = useState('');
    const origin = window.location.origin;
    // Stream overlay options: background ('' transparent, or a colour to key
    // out) and whether team purses show down the right.
    const [overlayBg, setOverlayBg] = useState('');
    const [overlayPurses, setOverlayPurses] = useState(false);
    const overlayQuery = [overlayBg && `bg=${overlayBg}`, overlayPurses && 'purses=1'].filter(Boolean).join('&');
    const overlayUrl = eventUrl(`/overlay${overlayQuery ? '?' + overlayQuery : ''}`);
    // The players' own links: their cards (kept after the auction ends), and
    // the sign-up form.
    const [cardsPath, setCardsPath] = useState('');
    const [registerPath, setRegisterPath] = useState('');
    useEffect(() => {
        fetch('/api/auction/status').then(r => r.ok ? r.json() : {}).then(d => {
            setCardsPath(d.cards_path || '');
            setRegisterPath(d.registration_path || '');
        }).catch(() => {});
    }, []);
    const cardsUrl = cardsPath ? origin + cardsPath : '';
    const registerUrl = registerPath ? origin + registerPath : '';
    // The sign-up form's settings: open or closed, photo needed or not, and
    // the organiser's own questions (one per line).
    const [reg, setReg] = useState({ open: false, photoOptional: false, questions: '' });
    useEffect(() => {
        fetch('/api/config').then(r => r.ok ? r.json() : {}).then(d => {
            const c = d.config || {};
            setReg({ open: c.registration_open === '1', photoOptional: c.registration_photo_optional === '1',
                     questions: c.registration_questions || '' });
        }).catch(() => {});
    }, []);
    const saveReg = (next) => {
        setReg(next);
        fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config: {
            registration_open: next.open ? '1' : '', registration_photo_optional: next.photoOptional ? '1' : '',
            registration_questions: next.questions } }) }).catch(() => alert('Could not save the registration settings'));
    };
    // Each team's sign-in PIN, sent with its link.
    const [pins, setPins] = useState({});
    useEffect(() => {
        fetch('/api/teams/pins').then(r => r.ok ? r.json() : []).then(list => {
            const byId = {};
            (list || []).forEach(t => { byId[t.id] = t.pin; });
            setPins(byId);
        }).catch(() => {});
    }, []);
    const copy = (url, key) => {
        navigator.clipboard?.writeText(url);
        setCopied(key);
        setTimeout(() => setCopied(''), 2000);
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md anim-scaleIn" onClick={onClose}>
            <div className="bg-slate-900 border border-slate-700 rounded-3xl p-7 max-w-xl w-full shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto custom-scrollbar" onClick={e => e.stopPropagation()}>
                <div className="flex justify-between items-center pb-4 border-b border-slate-800">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-purple-500/20 text-purple-400 border border-purple-500/30 flex items-center justify-center text-lg">🔗</div>
                        <div>
                            <h3 className="fredoka text-xl font-bold text-white">Shareable Auction Links</h3>
                            <p className="text-xs text-slate-400 font-bold">Send to team captains or display on projector screens</p>
                        </div>
                    </div>
                    <button onClick={onClose} className="w-8 h-8 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center"><i className="fa-solid fa-xmark"></i></button>
                </div>

                <div className="space-y-3">
                    {/* Global Live Screen */}
                    <div className="bg-slate-950 p-4 rounded-2xl border border-blue-500/30">
                        <div className="flex justify-between items-center mb-1">
                            <span className="fredoka font-bold text-blue-400 text-sm flex items-center gap-2">
                                📺 Global Live Spectator Screen (Projector / Audience)
                            </span>
                        </div>
                        <p className="text-xs text-slate-400 mb-2">View-only live feed of the whole auction, sold list, and pool</p>
                        <div className="flex flex-wrap gap-2">
                            <input readOnly value={eventUrl('/live')} className="flex-1 bg-slate-900 border border-slate-700 text-blue-300 px-3 py-1.5 rounded-xl text-xs font-bold" />
                            <button onClick={() => copy(eventUrl('/live'), 'live')} className="bg-blue-600 hover:bg-blue-500 text-white px-4 py-1.5 rounded-xl text-xs font-bold transition shadow-sm">
                                {copied === 'live' ? '✓ Copied!' : 'Copy'}
                            </button>
                            <a href="/live" target="_blank" className="bg-slate-800 hover:bg-slate-700 text-slate-300 px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center">
                                Open ↗
                            </a>
                        </div>
                    </div>

                    {/* Live-stream overlay */}
                    <div className="bg-slate-950 p-4 rounded-2xl border border-rose-500/30">
                        <span className="fredoka font-bold text-rose-400 text-sm flex items-center gap-2 mb-1">
                            🎥 Live-Stream Overlay (YouTube, OBS, vMix)
                        </span>
                        <p className="text-xs text-slate-400 mb-2">Player, bid, leading team, timer and SOLD as a lower third over your camera feed. In OBS: Sources, +, Browser, paste the link, width 1920, height 1080.</p>
                        <div className="flex flex-wrap gap-1.5 mb-2">
                            {[['', 'Transparent (OBS, vMix)'], ['green', 'Green screen'], ['blue', 'Blue screen']].map(([v, label]) => (
                                <button key={v || 'clear'} onClick={() => setOverlayBg(v)}
                                    className={`px-2.5 py-1 rounded-lg text-[0.7rem] font-bold border transition ${overlayBg === v ? 'bg-rose-500/20 border-rose-500/50 text-rose-300' : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'}`}>{label}</button>
                            ))}
                            <button onClick={() => setOverlayPurses(!overlayPurses)}
                                className={`px-2.5 py-1 rounded-lg text-[0.7rem] font-bold border transition ${overlayPurses ? 'bg-rose-500/20 border-rose-500/50 text-rose-300' : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'}`}>
                                {overlayPurses ? '✓ ' : ''}Team purses
                            </button>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            <input readOnly value={overlayUrl} className="flex-1 bg-slate-900 border border-slate-700 text-rose-300 px-3 py-1.5 rounded-xl text-xs font-bold" />
                            <button onClick={() => copy(overlayUrl, 'overlay')} className="bg-rose-600 hover:bg-rose-500 text-white px-4 py-1.5 rounded-xl text-xs font-bold transition shadow-sm">
                                {copied === 'overlay' ? '✓ Copied!' : 'Copy'}
                            </button>
                            <a href={overlayUrl} target="_blank" className="bg-slate-800 hover:bg-slate-700 text-slate-300 px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center">
                                Open ↗
                            </a>
                        </div>
                    </div>

                    {/* Player registration */}
                    {registerUrl && <div className="bg-slate-950 p-4 rounded-2xl border border-teal-500/30">
                        <div className="flex items-center justify-between gap-2 mb-1">
                            <span className="fredoka font-bold text-teal-400 text-sm flex items-center gap-2">📝 Player Registration</span>
                            <button onClick={() => saveReg({ ...reg, open: !reg.open })}
                                className={`px-3 py-1 rounded-lg text-xs font-extrabold border transition ${reg.open ? 'bg-teal-500/20 border-teal-500/50 text-teal-300' : 'bg-slate-900 border-slate-700 text-slate-400'}`}>
                                {reg.open ? '● Open' : 'Closed'}
                            </button>
                        </div>
                        <p className="text-xs text-slate-400 mb-2">Players sign up themselves, with a photo, instead of a Google Form. Each sign-up lands in the player pool at once; phone and email stay private.</p>
                        <div className="flex flex-wrap gap-2 mb-2">
                            <input readOnly value={registerUrl} className="flex-1 bg-slate-900 border border-slate-700 text-teal-300 px-3 py-1.5 rounded-xl text-xs font-bold" />
                            <button onClick={() => copy(registerUrl, 'register')} className="bg-teal-600 hover:bg-teal-500 text-white px-4 py-1.5 rounded-xl text-xs font-bold transition shadow-sm">
                                {copied === 'register' ? '✓ Copied!' : 'Copy'}
                            </button>
                            <a href={registerUrl} target="_blank" className="bg-slate-800 hover:bg-slate-700 text-slate-300 px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center">
                                Open ↗
                            </a>
                        </div>
                        <label className="flex items-center gap-2 text-xs text-slate-400 font-bold mb-2">
                            <input type="checkbox" checked={reg.photoOptional} onChange={e => saveReg({ ...reg, photoOptional: e.target.checked })} />
                            Photo optional (otherwise every player must add one)
                        </label>
                        <textarea value={reg.questions} onChange={e => setReg({ ...reg, questions: e.target.value })} onBlur={() => saveReg(reg)}
                            rows={2} placeholder="Your own questions, one per line (Batting style, Company…). Name, phone, email, photo, role, age and city are always asked."
                            className="w-full bg-slate-900 border border-slate-700 text-slate-200 px-3 py-2 rounded-xl text-xs font-semibold" />
                    </div>}

                    {/* Player cards */}
                    {cardsUrl && <div className="bg-slate-950 p-4 rounded-2xl border border-amber-500/30">
                        <span className="fredoka font-bold text-amber-400 text-sm flex items-center gap-2 mb-1">
                            🎴 Player Cards (send to the players' group)
                        </span>
                        <p className="text-xs text-slate-400 mb-2">Each sold player finds their name and downloads their card: team, price, photo, as JPG or PNG. Works without a login, and for 10 days after the auction ends.</p>
                        <div className="flex flex-wrap gap-2">
                            <input readOnly value={cardsUrl} className="flex-1 bg-slate-900 border border-slate-700 text-amber-300 px-3 py-1.5 rounded-xl text-xs font-bold" />
                            <button onClick={() => copy(cardsUrl, 'cards')} className="bg-amber-500 hover:bg-amber-400 text-black px-4 py-1.5 rounded-xl text-xs font-bold transition shadow-sm">
                                {copied === 'cards' ? '✓ Copied!' : 'Copy'}
                            </button>
                            <a href={cardsUrl} target="_blank" className="bg-slate-800 hover:bg-slate-700 text-slate-300 px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center">
                                Open ↗
                            </a>
                        </div>
                    </div>}

                    {/* Official Report */}
                    <div className="bg-slate-950 p-4 rounded-2xl border border-emerald-500/30">
                        <span className="fredoka font-bold text-emerald-400 text-sm flex items-center gap-2 mb-1">
                            🖨️ Printable Official Report & Balance Sheet
                        </span>
                        <div className="flex gap-2 mt-2">
                            <input readOnly value={`${origin}/report`} className="flex-1 bg-slate-900 border border-slate-700 text-emerald-300 px-3 py-1.5 rounded-xl text-xs font-bold" />
                            <button onClick={() => copy(`${origin}/report`, 'report')} className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-1.5 rounded-xl text-xs font-bold transition shadow-sm">
                                {copied === 'report' ? '✓ Copied!' : 'Copy'}
                            </button>
                            <a href="/report" target="_blank" className="bg-slate-800 hover:bg-slate-700 text-slate-300 px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center">
                                Open ↗
                            </a>
                        </div>
                    </div>

                    {/* Team Portals */}
                    <div>
                        <h4 className="text-xs font-extrabold text-slate-400 uppercase tracking-wider mb-2">Team Owners: Sign-in Link + PIN</h4>
                        <div className="space-y-2 max-h-40 overflow-y-auto custom-scrollbar pr-1">
                            {teams.map(t => (
                                <div key={t.id} className="flex items-center gap-2.5 p-2.5 bg-slate-950 rounded-xl border border-slate-800">
                                    <div className="w-6 h-6 rounded-md flex items-center justify-center text-white font-bold text-xs overflow-hidden" style={{ background: t.color || '#3b82f6' }}>
                                        {t.logo_url ? <img src={t.logo_url} className="w-full h-full object-contain" /> : t.name[0]}
                                    </div>
                                    <span className="font-bold text-slate-300 text-xs flex-1 truncate">{t.name}</span>
                                    {pins[t.id] && <span className="font-mono text-xs font-extrabold text-amber-300 tracking-widest" title="Team PIN">{pins[t.id]}</span>}
                                    <button onClick={() => copy(pins[t.id] ? pinMessage(t.name, pins[t.id]) : eventUrl('/login'), `team-${t.id}`)}
                                        title="The sign-in message for this team: link, team and PIN"
                                        className="bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 px-3 py-1 rounded-lg text-xs font-bold transition">
                                        {copied === `team-${t.id}` ? '✓ Copied' : 'Copy'}
                                    </button>
                                    <a href={`/team/${t.id}`} target="_blank" className="text-blue-400 hover:text-blue-300 text-xs font-bold px-1">
                                        ↗
                                    </a>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════
// DIVIDE-BY OPTIONS — sheet columns players can be split by
// ═══════════════════════════════════════════════
// The sheet's own Category or Role column is offered too (e.g. Platinum /
// Gold / Silver). Left out: names, photos, prices, contact details, serial
// numbers, columns with a single answer for everyone, long free text, and
// columns where nearly everyone differs (company names) — too many groups.
const SPLIT_SKIP_COL = /^(name|player[\s_]*name|full[\s_]*name|photo|photo[\s_]*url|photo[\s_]*preview|image|base[\s_]*price|price|id|player[\s_]*id|mobile|mobile[\s_]*(no|number)\.?|phone|contact|contact[\s_]*(no|number)\.?|email|whatsapp|address|team[\s_]*id|team[\s_]*role|sold[\s_]*price|status|sold[\s_]*at|timestamp|column[\s_]*\d+|s\.?[\s_]*no\.?|sr\.?[\s_]*no\.?)$/i;
const splitColumnCandidates = players => {
    const cols = {};
    players.forEach(p => Object.entries(p.attributes || {}).forEach(([k, v]) => {
        if (SPLIT_SKIP_COL.test(k.trim())) return;
        if (v === null || v === undefined || String(v).trim() === '') return;
        if (!cols[k]) cols[k] = { name: k, values: new Set(), allNumeric: true, longest: 0 };
        const val = String(v).trim();
        cols[k].values.add(val);
        cols[k].longest = Math.max(cols[k].longest, val.length);
        if (isNaN(parseFloat(v))) cols[k].allNumeric = false;
    }));
    return Object.values(cols).map(c => {
        const distinct = c.values.size;
        const numeric = (c.allNumeric && distinct > 6) || /age|yr|year|dob|birth/i.test(c.name);
        return { name: c.name, distinct, numeric, longest: c.longest, sample: [...c.values].slice(0, 4) };
    }).filter(c => c.distinct > 1 && (c.numeric || (c.longest <= 40 && c.distinct <= 12)))
      // The sheet's own category column first: it is the usual way to divide.
      .sort((a, b) => (/categor|tier|grade|class/i.test(b.name) - /categor|tier|grade|class/i.test(a.name)) || a.name.localeCompare(b.name));
};

// ═══════════════════════════════════════════════
// PRICING EDITOR — base price and bid increments
// ═══════════════════════════════════════════════
// The same for everyone, or set per category. Amounts are in lakhs (0.5 =
// ₹50K). Each rule can raise its increment once the bid reaches an amount.
// Rules are read by static/bidding.js on every bidding screen.

// What still needs filling before these prices can be saved, or ''.
const pricingProblem = (pricing, categories) => {
    const bad = r => !(parseFloat(r.base) >= 0) || !(parseFloat(r.increment) > 0)
        || r.steps.some(st => !(parseFloat(st.from) > 0) || !(parseFloat(st.increment) > 0));
    if (pricing.mode !== 'category') return bad(pricing.same) ? 'Fill in the base price and a bid increment above zero.' : '';
    const cat = categories.find(c => bad(pricing.categories[c] || pricing.same));
    return cat ? `Fill in the base price and a bid increment above zero for ${cat}.` : '';
};

// Only the categories that still exist are saved.
const pricingForSave = (pricing, categories) => ({
    ...pricing,
    categories: Object.fromEntries(categories.map(c => [c, pricing.categories[c] || pricing.same])),
});

const PricingEditor = ({ pricing, categories, onChange }) => {
    const ruleOf = cat => (cat === null ? pricing.same : (pricing.categories[cat] || pricing.same));
    const saveRule = (cat, rule) => onChange(cat === null
        ? { ...pricing, same: rule }
        : { ...pricing, categories: { ...pricing.categories, [cat]: rule } });
    const setMode = mode => {
        // Each category starts from the shared values rather than blank.
        const cats = { ...pricing.categories };
        if (mode === 'category') categories.forEach(c => { if (!cats[c]) cats[c] = { ...pricing.same, steps: pricing.same.steps.map(st => ({ ...st })) }; });
        onChange({ ...pricing, mode, categories: cats });
    };
    const field = 'w-full min-w-0 bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm font-bold text-white text-center outline-none focus:border-amber-500';
    const summary = rule => {
        const r = BidRules.parse({ pricing: { same: rule } }).same;
        return [`Base ${fmtL(r.base)}`, `+${fmtL(r.increment)} per bid`, ...r.steps.map(st => `+${fmtL(st.increment)} from ${fmtL(st.from)}`)].join(' · ');
    };
    const ruleEditor = cat => {
        const rule = ruleOf(cat);
        const put = patch => saveRule(cat, { ...rule, ...patch });
        const putStep = (i, patch) => put({ steps: rule.steps.map((st, j) => (j === i ? { ...st, ...patch } : st)) });
        // A new step defaults to double the increment before it, the usual practice.
        const addStep = () => {
            const prev = parseFloat(rule.steps.length ? rule.steps[rule.steps.length - 1].increment : rule.increment) || 0;
            put({ steps: [...rule.steps, { from: '', increment: prev ? String(BidRules.round(prev * 2)) : '' }] });
        };
        return <div key={cat === null ? '__same' : cat} className="bg-zinc-950 border border-zinc-800 rounded-xl p-3 space-y-2.5">
            {cat !== null && <div className="text-sm font-extrabold text-white">{cat}</div>}
            <div className="grid grid-cols-2 gap-2">
                <label className="text-[0.6rem] font-extrabold text-zinc-500 uppercase tracking-wider">Base price (L)
                    <input type="number" min="0" step="any" className={field + ' mt-1'} value={rule.base} onChange={e => put({ base: e.target.value })} /></label>
                <label className="text-[0.6rem] font-extrabold text-zinc-500 uppercase tracking-wider">Bid increment (L)
                    <input type="number" min="0" step="any" className={field + ' mt-1'} value={rule.increment} onChange={e => put({ increment: e.target.value })} /></label>
            </div>
            {rule.steps.map((st, i) => <div key={i} className="flex flex-wrap items-center gap-2 text-xs font-bold text-zinc-400">
                <span className="shrink-0">Once bid reaches</span>
                <input type="number" min="0" step="any" className={field.replace('w-full', 'w-20')} value={st.from} onChange={e => putStep(i, { from: e.target.value })} />
                <span className="shrink-0">L, raise by</span>
                <input type="number" min="0" step="any" className={field.replace('w-full', 'w-20')} value={st.increment} onChange={e => putStep(i, { increment: e.target.value })} />
                <span className="shrink-0">L</span>
                <button type="button" title="Remove" onClick={() => put({ steps: rule.steps.filter((_, j) => j !== i) })} className="text-zinc-600 hover:text-red-400 shrink-0"><i className="fa-solid fa-xmark"></i></button>
            </div>)}
            <div className="flex items-center justify-between gap-3 flex-wrap">
                <button type="button" onClick={addStep} className="text-xs font-bold text-amber-400 hover:text-amber-300"><i className="fa-solid fa-plus mr-1"></i>Bigger increment after an amount</button>
                <span className="text-[0.65rem] font-bold text-zinc-500">{summary(rule)}</span>
            </div>
        </div>;
    };
    return <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
            {[['same', 'Same for everyone', 'fa-equals'], ['category', 'Different per category', 'fa-layer-group']].map(([m, label, icon]) =>
                <button type="button" key={m} onClick={() => setMode(m)} disabled={m === 'category' && !categories.length}
                    className={`p-3 rounded-xl border-2 text-xs font-extrabold transition disabled:opacity-40 ${pricing.mode === m ? 'border-amber-500 bg-amber-500/10 text-amber-300' : 'border-zinc-800 text-zinc-400 hover:border-zinc-600'}`}>
                    <i className={`fa-solid ${icon} mr-1.5`}></i>{label}
                </button>)}
        </div>
        <p className="text-[0.7rem] text-zinc-500">Amounts are in lakhs: type 0.5 for ₹50K, 1 for ₹1L.</p>
        <div className="space-y-2 max-h-[420px] overflow-y-auto custom-scrollbar pr-1">
            {pricing.mode === 'category' ? categories.map(c => ruleEditor(c)) : ruleEditor(null)}
        </div>
    </div>;
};

// ═══════════════════════════════════════════════
// SETUP WIZARD (Dark Themed)
// ═══════════════════════════════════════════════
const SetupWizard = ({ onComplete, auctionInfo }) => {
    const [step, setStep] = useState(1);

    // Step 1
    // The name given when the auction was created is the event name; the
    // wizard starts from it rather than a generic placeholder.
    const [eventName, setEventName] = useState((auctionInfo && auctionInfo.name) || 'Society Auction 2026');
    const [sportTheme, setSportTheme] = useState('multi_sport');
    // Base price and bid increments, set in the Prices step.
    const [pricing, setPricing] = useState(() => BidRules.parse({ common_base_price: 10, bid_increment: 5 }));
    const basePrice = parseFloat(pricing.same.base) || 0;
    const [uploadedFile, setUploadedFile] = useState(null);
    const [uploadedFileName, setUploadedFileName] = useState('');
    const [uploading, setUploading] = useState(false);
    const [uploadedCount, setUploadedCount] = useState(0);
    const [sheetUrl, setSheetUrl] = useState('');
    const [usedSheet, setUsedSheet] = useState(false);
    // Google Drive photo import. A Forms response sheet stores photos as Drive
    // share links, which browsers cannot render; the server downloads them into
    // uploads/ in the background and this tracks that pass.
    const [driveStatus, setDriveStatus] = useState(null);
    const [orgName, setOrgName] = useState('');
    const [orgLogo, setOrgLogo] = useState('');
    const [orgLogoUploading, setOrgLogoUploading] = useState(false);
    // Sponsor is optional: both fields stay empty for an auction without one,
    // and every screen only shows a sponsor when one of them is set.
    const [sponsorName, setSponsorName] = useState('');
    const [sponsorLogo, setSponsorLogo] = useState('');
    const [sponsorLogoUploading, setSponsorLogoUploading] = useState(false);
    const [importedPreview, setImportedPreview] = useState([]);
    // True when this auction already had players before this wizard instance
    // mounted (e.g. the organiser imported a file/sheet, then reloaded the
    // page or reopened "Continue Setup" later). uploadedFile/usedSheet only
    // ever live in this component's memory, so without this check Step 2's
    // Run Analysis would stay disabled forever on a resumed setup even
    // though the players are already sitting in the database.
    const [hasStoredPlayers, setHasStoredPlayers] = useState(false);

    // Branding saved earlier (a reloaded setup) is shown again, so finishing
    // does not overwrite it with blanks.
    useEffect(() => {
        fetch('/api/config').then(r => r.json()).then(d => {
            const c = (d && d.config) || {};
            if (c.organisation_name) setOrgName(c.organisation_name);
            if (c.org_logo) setOrgLogo(c.org_logo);
            if (c.sponsor_name) setSponsorName(c.sponsor_name);
            if (c.sponsor_logo) setSponsorLogo(c.sponsor_logo);
            if (c.pricing) setPricing(BidRules.parse(c));
        }).catch(() => {});
    }, []);

    useEffect(() => {
        fetch('/api/players').then(r => r.json()).then(players => {
            if (Array.isArray(players) && players.length > 0) {
                setHasStoredPlayers(true);
                setUploadedCount(players.length);
                setUploadedFileName('Previously imported players');
                setImportedPreview(players);
            }
        }).catch(() => {});
    }, []);

    // Step 2
    const [numTeams, setNumTeams] = useState(4);
    const [numSplits, setNumSplits] = useState(3);
    const [splitColumns, setSplitColumns] = useState([]); // which Excel columns to divide players by
    const [columnBins, setColumnBins] = useState({});     // {column: n_bins} for numeric columns
    const [analyzing, setAnalyzing] = useState(false);
    const [analysisResult, setAnalysisResult] = useState(null);
    const [analyzeError, setAnalyzeError] = useState('');
    const [flexPolicy, setFlexPolicy] = useState('allow_flex');

    // Step 3
    const [categories, setCategories] = useState([]);
    const [newCat, setNewCat] = useState('');
    // The squad size a team must fill (drives the Max-Bid reserve). This is a
    // SEPARATE condition from category quotas: total players ÷ teams. Category
    // minimums can under-count it whenever a category doesn't divide evenly
    // (its leftover players become flex/max, not min) — so this must never be
    // derived by summing category minimums.
    const [targetSquadSize, setTargetSquadSize] = useState(0);
    const [targetSquadTouched, setTargetSquadTouched] = useState(false);

    // Step 4
    const [teams, setTeams] = useState([]);
    const [newTeamName, setNewTeamName] = useState('');
    const [defaultBudget, setDefaultBudget] = useState(1000);

    // Step 5
    const [displayFields, setDisplayFields] = useState([]);
    const STANDARD_FIELDS = ['Plays As', 'How They Rate Themselves', 'How Often They Play', 'Availability', 'Can Also Play As', 'City / Area', 'Nickname'];
    const toggleDisplayField = (f) => setDisplayFields(prev => prev.includes(f) ? prev.filter(x => x !== f) : [...prev, f]);
    // A column already shown as its own dedicated field (name/photo/category/price)
    // — or one that only exists because someone re-imported the app's own Excel
    // backup (team_id, status, ...) — isn't offered again as an "extra" column.
    // [\s_]* tolerates both "Base Price" (a real header) and "base_price" (a
    // backup column name) matching the same rule.
    const STANDARD_COL_RE = /^(name|player[\s_]*name|full[\s_]*name|photo|photo[\s_]*url|photo[\s_]*preview|image|base[\s_]*price|price|category|role|id|player[\s_]*id|mobile|mobile[\s_]*(no|number)|phone|contact|email|whatsapp|address|team[\s_]*id|sold[\s_]*price|status|sold[\s_]*at)$/i;
    // Aggregate keys across every imported player, not just the first — a
    // column left blank for player #1 would otherwise never appear at all.
    const excelColumns = (() => {
        const seen = new Set();
        importedPreview.forEach(p => {
            Object.keys(p.attributes || {}).forEach(k => {
                if (!STANDARD_COL_RE.test(k.trim())) seen.add(k);
            });
        });
        return [...seen];
    })();

    const updateCat = (i, field, val) => {
        const c = [...categories];
        c[i] = { ...c[i], [field]: field === 'category' ? val : (parseFloat(val) || 0) };
        setCategories(c);
    };
    const removeCategory = (i) => setCategories(categories.filter((_, idx) => idx !== i));
    const handleFlexPolicyChange = (policy) => {
        setFlexPolicy(policy);
        setCategories(prev => prev.map(c => ({
            ...c,
            per_team_max: policy === 'allow_flex' 
                ? (c.is_exact ? c.per_team_min : c.per_team_min + 1)
                : c.per_team_min
        })));
    };

    const addCustomCategory = () => {
        if (!newCat.trim()) return;
        setCategories([...categories, { category: newCat.trim(), base_price: basePrice, per_team_min: 1, per_team_max: 99, color: '#6366f1', auto: false }]);
        setNewCat('');
    };
    const addTeam = () => {
        if (!newTeamName.trim()) return;
        setTeams([...teams, { name: newTeamName.trim(), total_budget: defaultBudget, color: TEAM_COLORS[teams.length % TEAM_COLORS.length] }]);
        setNewTeamName('');
    };
    const removeTeam = (i) => setTeams(teams.filter((_, idx) => idx !== i));

    const handleSponsorLogoUpload = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        setSponsorLogoUploading(true);
        const fd = new FormData();
        fd.append('logo', file);
        try {
            const res = await fetch('/api/config/sponsor_logo', { method: 'POST', body: fd });
            const d = await res.json();
            if (d.success) setSponsorLogo(d.logo_url);
            else alert(d.error || 'Logo upload failed');
        } catch (err) { alert('Logo upload failed: ' + err); }
        setSponsorLogoUploading(false);
        e.target.value = null;
    };
    const clearSponsor = () => { setSponsorName(''); setSponsorLogo(''); };

    const handleOrgLogoUpload = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        setOrgLogoUploading(true);
        const fd = new FormData();
        fd.append('logo', file);
        try {
            const res = await fetch('/api/config/logo', { method: 'POST', body: fd });
            const d = await res.json();
            if (d.success) setOrgLogo(d.logo_url);
            else alert(d.error || 'Logo upload failed');
        } catch (err) { alert('Logo upload failed: ' + err); }
        setOrgLogoUploading(false);
        e.target.value = null;
    };

    const refreshDriveStatus = async () => {
        try {
            const d = await fetch('/api/players/fetch_photos').then(r => r.json());
            setDriveStatus(d);
            return d;
        } catch (e) { return null; }
    };

    // Poll while the background download is running, then stop.
    const watchDriveStatus = () => {
        let ticks = 0;
        const timer = setInterval(async () => {
            const d = await refreshDriveStatus();
            ticks++;
            if (!d || (!d.running && d.pending === 0) || ticks > 90) clearInterval(timer);
        }, 2000);
    };

    const retryDrivePhotos = async () => {
        try { await fetch('/api/players/fetch_photos', { method: 'POST' }); } catch (e) {}
        watchDriveStatus();
    };

    // Importing from a Google Sheet link. The sheet is read once here; the
    // auction then runs from stored data and never consults it again.
    const importFromSheet = async () => {
        if(!sheetUrl.trim()) { alert('Paste the Google Sheet link first.'); return; }
        setUploading(true);
        try {
            const res = await fetch('/api/auction/source/import', {
                method: 'POST', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ sheet_url: sheetUrl.trim() })
            });
            const d = await res.json();
            if(d.success) {
                setUploadedCount(d.count);
                setUploadedFileName('Google Sheet');
                setUploadedFile(null);
                setUsedSheet(true);
                setAnalysisResult(null);
                try {
                    const pr = await fetch('/api/players').then(r => r.json());
                    setImportedPreview(Array.isArray(pr) ? pr : []);
                } catch (e) { setImportedPreview([]); }
                watchDriveStatus();
            } else alert(d.error || 'Could not read the sheet.');
        } catch (err) { alert('Could not read the sheet: ' + err); }
        setUploading(false);
    };

    const handleWizardUpload = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        setUploading(true);
        setUploadedFileName(file.name);
        setUploadedFile(file);
        const fd = new FormData();
        fd.append('file', file);
        try {
            const res = await fetch('/api/players/import', { method: 'POST', body: fd });
            const d = await res.json();
            if (d.success) {
                setUploadedCount(d.count);
                setAnalysisResult(null); // reset analysis when new file uploaded
                try {
                    const pr = await fetch('/api/players').then(r => r.json());
                    setImportedPreview(Array.isArray(pr) ? pr : []);
                } catch (e) { setImportedPreview([]); }
                watchDriveStatus();
            } else {
                alert(d.error || 'Upload failed');
                setUploadedFile(null);
                setUploadedFileName('');
            }
        } catch (err) { alert('Upload failed: ' + err); }
        setUploading(false);
        e.target.value = null;
    };

    // Build the list of columns the organiser can divide players by, from the
    // already-imported preview. Detect numeric (age-like) vs categorical columns.
    const splitCandidates = splitColumnCandidates(importedPreview);

    const toggleSplitColumn = (col) => {
        setAnalysisResult(null);
        setSplitColumns(prev => {
            const next = prev.includes(col) ? prev.filter(c => c !== col) : [...prev, col];
            return next;
        });
    };
    const setBinsFor = (col, n) => { setAnalysisResult(null); setColumnBins(prev => ({ ...prev, [col]: n })); };

    const runAnalysis = async () => {
        // A sheet import leaves no file on the client, so the server re-reads
        // the copy it stored at import time. A resumed setup (page reload /
        // reopened "Continue Setup") has neither a file nor a sheet in memory
        // either, so it re-derives rows from the players already in the DB.
        if (!uploadedFile && !usedSheet && !hasStoredPlayers) {
            setAnalyzeError('Please add your players in Step 1 first.');
            return;
        }
        setAnalyzing(true);
        setAnalyzeError('');
        try {
            let res;
            if (!uploadedFile && !usedSheet && hasStoredPlayers) {
                res = await fetch('/api/players/analyze', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        num_teams: numTeams, num_splits: numSplits, base_price: basePrice,
                        split_by: splitColumns, bins: columnBins,
                    }),
                });
            } else {
                const fd = new FormData();
                if (usedSheet) fd.append('source', 'snapshot');
                else fd.append('file', uploadedFile);
                fd.append('num_teams', numTeams);
                fd.append('num_splits', numSplits);
                fd.append('base_price', basePrice);
                fd.append('split_by', JSON.stringify(splitColumns));
                fd.append('bins', JSON.stringify(columnBins));
                res = await fetch('/api/file/smart_analyze', { method: 'POST', body: fd });
            }
            const d = await res.json();
            if (d.success) {
                setAnalysisResult(d);
                setCategories(d.suggestions.map(s => ({
                    category: s.category,
                    // The label the analysis gave the players, so a rename on
                    // the rules step can rename them too.
                    source: s.category,
                    base_price: basePrice,
                    per_team_min: s.per_team_min,
                    per_team_max: s.per_team_max || 99,
                    color: s.color,
                    auto: true,
                    count: s.count,
                    // Shown on the category rules step: "Exact" or "Flex (+N extra)".
                    is_exact: s.is_exact,
                    remainder: s.remainder,
                    description: s.description,
                })));
                // Target squad size = Total Players / Teams. Independent of category
                // quotas, which can under-count it when a category doesn't divide
                // evenly (see note on state declaration). Only set the default if
                // the organiser hasn't typed their own value.
                if (!targetSquadTouched) {
                    const total = d.total_players || uploadedCount || 0;
                    setTargetSquadSize(numTeams > 0 ? Math.floor(total / numTeams) : 0);
                }
                if (teams.length === 0) {
                    setTeams(Array.from({ length: numTeams }, (_, i) => ({
                        name: `Team ${i + 1}`,
                        total_budget: defaultBudget,
                        color: TEAM_COLORS[i % TEAM_COLORS.length],
                    })));
                }
            } else {
                setAnalyzeError(d.error || 'Analysis failed');
            }
        } catch (err) { setAnalyzeError('Error: ' + err); }
        setAnalyzing(false);
    };

    const [launching, setLaunching] = useState(false);
    const finish = async () => {
        if (launching) return;   // a second click would submit every team again
        setLaunching(true);
        try {
        // Squad size (Total Players / Teams) drives the Max-Allowed-Bid reserve on
        // the server. It is set independently in Step 3 — NOT summed from category
        // minimums, which under-count it whenever a category has flex/leftover
        // players (their remainder goes to max, not min).
        await fetch('/api/config', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                config: { event_name: eventName, organisation_name: orgName, sponsor_name: sponsorName.trim(), sponsor_logo: sponsorLogo, setup_done: 'true', sport_theme: sportTheme, display_fields: JSON.stringify(displayFields), min_players_per_team: String(targetSquadSize || 0) },
                category_rules: categories.map(c => ({
                    category: c.category, base_price: basePrice,
                    min_per_team: c.per_team_min, max_per_team: c.per_team_max || 99,
                })),
                category_renames: Object.fromEntries(categories
                    .filter(c => c.source && c.category.trim() && c.category.trim() !== c.source)
                    .map(c => [c.source, c.category.trim()])),
            })
        });
        // Saved after the categories, so every player gets their category's base price.
        await fetch('/api/pricing', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pricing: pricingForSave(pricing, categories.map(c => c.category)) }),
        });
        for (const t of teams) {
            const { logoFile, logoPreview, ...teamPayload } = t;
            const res = await fetch('/api/teams', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(teamPayload) });
            const created = await res.json();
            // The team only gets a server id here, so a staged logo can only be
            // uploaded now — never earlier, while it was just local wizard state.
            if (logoFile && created.id) {
                const fd = new FormData();
                fd.append('logo', logoFile);
                try { await fetch(`/api/teams/logo/${created.id}`, { method: 'POST', body: fd }); }
                catch (e) { /* team is still created; the logo can be added later */ }
            }
        }
        // Setup is done, so this becomes the auction the public screens follow.
        try {
            const res = await fetch('/api/auction/go_live', { method: 'POST' });
            const d = await res.json();
            if (!d.success && d.message) alert(d.message);
        } catch (e) { /* the dashboard still opens; the admin can retry */ }
        onComplete();
        } finally { setLaunching(false); }
    };

    const stepMeta = [
        { label: 'Event & Players', icon: 'fa-file-excel', color: 'from-purple-500 to-indigo-600' },
        { label: 'Teams & Analysis', icon: 'fa-wand-magic-sparkles', color: 'from-blue-500 to-cyan-600' },
        { label: 'Category Rules', icon: 'fa-list-check', color: 'from-amber-500 to-orange-500' },
        { label: 'Prices & Bidding', icon: 'fa-indian-rupee-sign', color: 'from-yellow-500 to-amber-600' },
        { label: 'Team Names', icon: 'fa-shield-halved', color: 'from-green-500 to-emerald-600' },
        { label: 'Player Card', icon: 'fa-id-card', color: 'from-pink-500 to-rose-600' },
    ];

    const canNext1 = eventName.trim().length > 0;
    const canNext2 = analysisResult !== null;
    const canNext3 = categories.length > 0;
    const pricingIssue = pricingProblem(pricing, categories.map(c => c.category));
    const canNext4 = !pricingIssue;
    const canFinish = teams.length >= 2;

    return <div className="min-h-screen bg-[#09090b] flex items-center justify-center p-4">
        <div className="bg-zinc-900 border border-zinc-800 rounded-3xl shadow-[0_0_80px_rgba(0,0,0,0.9)] w-full w-full max-w-2xl mx-4 overflow-hidden">

            {/* Header */}
            <div className="bg-zinc-950 px-5 py-4 md:px-8 md:py-5 border-b border-zinc-800">
                <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 bg-gradient-to-br from-amber-500 to-orange-600 rounded-xl flex items-center justify-center text-xl shadow-lg shadow-amber-500/20">🔨</div>
                        <div>
                            <h1 className="fredoka text-xl font-bold text-white">Auction Setup</h1>
                            <p className="text-[0.65rem] text-zinc-500 font-bold uppercase tracking-widest flex items-center gap-1.5">
                                <i className={`fa-solid ${stepMeta[step-1].icon}`}></i> {stepMeta[step-1].label}
                            </p>
                        </div>
                    </div>
                    <span className="text-xs font-extrabold text-zinc-400 bg-zinc-900 px-3 py-1 rounded-full border border-zinc-800">Step {step} / {stepMeta.length}</span>
                </div>
                <div className="flex gap-1.5">
                    {stepMeta.map((s, i) => (
                        <div key={i} className={`h-1.5 flex-1 rounded-full transition-all duration-500 ${i < step ? `bg-gradient-to-r ${s.color}` : 'bg-zinc-800'}`} />
                    ))}
                </div>
            </div>

            <div className="p-5 md:p-8">

                {/* ── STEP 1: Event Config + Upload ── */}
                {step === 1 && <div className="space-y-5 anim-slideUp">
                    <div>
                        <h2 className="fredoka text-xl font-bold text-white mb-1">Event & Player List</h2>
                        <p className="text-zinc-400 text-xs">Name your event and upload the Excel/CSV of all players</p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="col-span-2">
                            {/* Sport / Theme Selector */}
                            <div className="mb-6">
                                <label className="text-sm font-bold text-slate-300 mb-2 block">Sport / Theme</label>
                                <p className="text-xs text-slate-500 mb-3">Choose a sport to set the auction stage theme, background, and player card style.</p>
                                <div className="grid grid-cols-4 gap-2">
                                    {Object.values(SPORT_THEMES).map(theme => (
                                        <button key={theme.id} type="button" onClick={() => setSportTheme(theme.id)}
                                            className={`flex flex-col items-center gap-1 p-3 rounded-xl border-2 transition-all text-center ${
                                                sportTheme === theme.id 
                                                    ? 'border-amber-500 bg-amber-500/10 shadow-lg shadow-amber-500/10' 
                                                    : 'border-slate-800 bg-slate-900/50 hover:border-slate-600 hover:bg-slate-800/80'
                                            }`}>
                                            <span className="text-2xl">{theme.emoji}</span>
                                            <span className={`text-xs font-bold ${sportTheme === theme.id ? 'text-amber-300' : 'text-slate-400'}`}>{theme.name}</span>
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <label className="text-xs font-extrabold text-zinc-400 uppercase tracking-wider block mb-1.5">Event Name</label>
                            <input type="text" className="w-full bg-zinc-950 border border-zinc-700 p-3 rounded-2xl text-base font-bold text-white focus:border-amber-500 outline-none transition" value={eventName} onChange={e => setEventName(e.target.value)} placeholder="e.g. Greenpark Colony Auction 2026" />
                        </div>
                        <div className="col-span-2">
                            <label className="text-xs font-extrabold text-zinc-400 uppercase tracking-wider block mb-1.5">Organisation Name <span className="text-zinc-600 normal-case font-semibold">(the host — shown on every screen)</span></label>
                            <div className="flex gap-3">
                                <input type="text" className="flex-1 bg-zinc-950 border border-zinc-700 p-3 rounded-2xl text-base font-bold text-white focus:border-amber-500 outline-none transition" value={orgName} onChange={e => setOrgName(e.target.value)} placeholder="e.g. St. Xavier's College" />
                                <label className={`flex items-center gap-2 px-4 rounded-2xl border-2 border-dashed cursor-pointer transition shrink-0 ${orgLogoUploading ? 'border-amber-500/50 bg-amber-500/5' : 'border-zinc-700 hover:border-amber-500/40 hover:bg-amber-500/5'}`}>
                                    {orgLogoUploading
                                        ? <i className="fa-solid fa-spinner animate-spin text-amber-400"></i>
                                        : orgLogo
                                            ? <img src={orgLogo} alt="logo" className="w-8 h-8 object-contain rounded" />
                                            : <i className="fa-solid fa-image text-zinc-400"></i>}
                                    <span className="text-xs font-bold text-zinc-400 whitespace-nowrap">{orgLogo ? 'Change Logo' : 'Upload Logo'}</span>
                                    <input type="file" accept="image/*" className="hidden" onChange={handleOrgLogoUpload} />
                                </label>
                            </div>
                        </div>
                        <div className="col-span-2">
                            <label className="text-xs font-extrabold text-zinc-400 uppercase tracking-wider block mb-1.5">Sponsor <span className="text-zinc-600 normal-case font-semibold">(optional — leave blank if there is none)</span></label>
                            <div className="flex gap-3">
                                <input type="text" className="flex-1 bg-zinc-950 border border-zinc-700 p-3 rounded-2xl text-base font-bold text-white focus:border-amber-500 outline-none transition" value={sponsorName} onChange={e => setSponsorName(e.target.value)} placeholder="e.g. Acme Sports" />
                                <label className={`flex items-center gap-2 px-4 rounded-2xl border-2 border-dashed cursor-pointer transition shrink-0 ${sponsorLogoUploading ? 'border-amber-500/50 bg-amber-500/5' : 'border-zinc-700 hover:border-amber-500/40 hover:bg-amber-500/5'}`}>
                                    {sponsorLogoUploading
                                        ? <i className="fa-solid fa-spinner animate-spin text-amber-400"></i>
                                        : sponsorLogo
                                            ? <img src={sponsorLogo} alt="sponsor logo" className="w-8 h-8 object-contain rounded" />
                                            : <i className="fa-solid fa-image text-zinc-400"></i>}
                                    <span className="text-xs font-bold text-zinc-400 whitespace-nowrap">{sponsorLogo ? 'Change Logo' : 'Upload Logo'}</span>
                                    <input type="file" accept="image/*" className="hidden" onChange={handleSponsorLogoUpload} />
                                </label>
                            </div>
                            {(sponsorName || sponsorLogo) && <button type="button" onClick={clearSponsor} className="mt-1.5 text-[0.7rem] font-bold text-zinc-500 hover:text-red-400 underline">Remove sponsor</button>}
                        </div>
                    </div>

                    {uploadedCount > 0 ? (
                        <div className="bg-green-500/10 border border-green-500/30 rounded-2xl p-4 flex items-center gap-3">
                            <div className="w-10 h-10 bg-green-500/15 rounded-xl flex items-center justify-center text-green-400 text-xl shrink-0">✅</div>
                            <div className="flex-1">
                                <div className="font-bold text-green-400 text-sm">{uploadedFileName}</div>
                                <div className="text-xs text-zinc-400">{uploadedCount} players imported — proceed to Step 2 →</div>
                            </div>
                            <label className="text-xs text-zinc-500 hover:text-white cursor-pointer underline shrink-0">
                                Re-upload <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleWizardUpload} />
                            </label>
                        </div>
                    ) : (
                        <label className={`flex flex-col items-center gap-3 p-5 md:p-8 rounded-2xl border-2 border-dashed cursor-pointer transition ${uploading ? 'border-amber-500/50 bg-amber-500/5' : 'border-zinc-700 hover:border-amber-500/40 hover:bg-amber-500/5'}`}>
                            {uploading
                                ? <><i className="fa-solid fa-spinner animate-spin text-3xl text-amber-400"></i><span className="text-zinc-400 text-sm font-bold">Uploading & importing players...</span></>
                                : <><i className="fa-solid fa-file-excel text-3xl text-green-400"></i>
                                    <div className="text-center">
                                        <div className="font-bold text-white text-sm">Click to upload Excel or CSV</div>
                                        <div className="text-xs text-zinc-500 mt-1">Columns: Name, Age, Gender + any extra info (Role, Building, etc.)</div>
                                    </div></>}
                            <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleWizardUpload} />
                        </label>
                    )}

                    {/* Google Sheet link. Read once, here — the auction then runs
                        from stored data and never goes back to the sheet. */}
                    <div className="rounded-2xl border border-zinc-800 bg-zinc-950/60 p-4">
                        <div className="flex items-center gap-2 mb-2">
                            <i className="fa-solid fa-table-list text-emerald-400"></i>
                            <span className="font-bold text-white text-sm">Or paste a Google Sheet link</span>
                        </div>
                        <p className="text-xs text-zinc-500 mb-3">
                            Best for Google Form responses. Photos in the sheet are downloaded and stored,
                            so the auction never depends on Google once it starts.
                        </p>
                        <div className="flex flex-col md:flex-row gap-2">
                            <input value={sheetUrl} onChange={e=>setSheetUrl(e.target.value)}
                                placeholder="https://docs.google.com/spreadsheets/d/..."
                                className="flex-1 bg-zinc-950 border border-zinc-700 p-3 rounded-2xl text-sm font-medium text-white focus:border-emerald-500 outline-none transition" />
                            <button onClick={importFromSheet} disabled={uploading}
                                className="bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-zinc-950 font-black px-5 py-3 rounded-2xl transition whitespace-nowrap">
                                {uploading ? 'Reading...' : (usedSheet ? 'Re-import' : 'Import Sheet')}
                            </button>
                        </div>
                        <p className="text-[11px] text-zinc-600 mt-2">
                            The sheet must be shared: Share → "Anyone with the link" → Viewer.
                        </p>
                    </div>

                    {driveStatus && (driveStatus.running || driveStatus.error || driveStatus.failed > 0 || driveStatus.done > 0 || driveStatus.linked > 0) && (
                        <div className={`rounded-2xl p-4 border flex items-center gap-3 ${(driveStatus.failed > 0 || driveStatus.error) && !driveStatus.running ? 'bg-amber-500/10 border-amber-500/30' : 'bg-blue-500/10 border-blue-500/30'}`}>
                            <div className="w-10 h-10 rounded-xl flex items-center justify-center text-xl shrink-0 bg-black/20">
                                {driveStatus.running ? <i className="fa-solid fa-spinner animate-spin text-blue-300"></i> : (driveStatus.failed > 0 ? '⚠️' : '🖼️')}
                            </div>
                            <div className="flex-1">
                                <div className="font-bold text-sm text-white">
                                    {driveStatus.running
                                        ? 'Downloading photos from Google Drive...'
                                        : driveStatus.error ? `Photo download stopped: ${driveStatus.error}`
                                        : (driveStatus.failed > 0
                                            ? `${driveStatus.failed} Drive photos could not be loaded`
                                            : `${driveStatus.done} photos saved${driveStatus.linked ? `, ${driveStatus.linked} linked from Drive` : ''}`)}
                                </div>
                                <div className="text-xs text-zinc-400 mt-0.5">
                                    {driveStatus.failed > 0 && !driveStatus.running
                                        ? "In Google Drive, open the form's response folder, Share, and set 'Anyone with the link — Viewer'. Then retry."
                                        : (driveStatus.linked
                                            ? 'Linked photos load from Google Drive, so keep the folder shared and the venue online. Copied photos need neither.'
                                            : 'Photos are copied into the app, so the auction does not depend on Drive during the event.')}
                                </div>
                            </div>
                            {!driveStatus.running && (driveStatus.failed > 0 || driveStatus.error) && (
                                <button onClick={retryDrivePhotos} className="text-xs font-bold px-3 py-2 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-300 hover:bg-amber-500/30 transition shrink-0">
                                    Retry
                                </button>
                            )}
                        </div>
                    )}

                    {uploadedCount > 0 && importedPreview.length > 0 && (
                        <div className="rounded-2xl border border-amber-500/25 bg-amber-500/[0.03] overflow-hidden">
                            <div className="flex items-center justify-between px-4 py-3 border-b border-amber-500/15">
                                <div>
                                    <div className="fredoka font-bold text-white text-sm flex items-center gap-2"><i className="fa-solid fa-clipboard-check text-amber-400"></i> Review Roster</div>
                                    <div className="text-[11px] text-zinc-500 mt-0.5">Confirm the imported data is correct before continuing</div>
                                </div>
                                <a href="/roster" target="_blank" rel="noopener" className="text-xs font-bold text-amber-400 hover:text-amber-300 flex items-center gap-1.5 shrink-0">
                                    Full themed roster <i className="fa-solid fa-arrow-up-right-from-square text-[10px]"></i>
                                </a>
                            </div>
                            <div className="max-h-64 overflow-y-auto p-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {importedPreview.slice(0, 40).map(pl => (
                                    <div key={pl.id} className="flex items-center gap-2.5 bg-zinc-950/60 border border-zinc-800 rounded-xl px-2.5 py-2">
                                        <div className="w-9 h-9 rounded-lg bg-zinc-800 overflow-hidden flex items-center justify-center shrink-0 text-[11px] font-bold text-zinc-400">
                                            {pl.photo_url ? <img src={pl.photo_url} className="w-full h-full object-cover" /> : (String(pl.name||'?').trim()[0]||'?').toUpperCase()}
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <div className="text-xs font-bold text-white truncate">{pl.name}</div>
                                            <div className="text-[10px] text-zinc-500 truncate">{pl.category || 'General'}</div>
                                        </div>
                                        <div className="text-xs font-bold text-amber-400 shrink-0">{fmtL(pl.base_price)}</div>
                                    </div>
                                ))}
                            </div>
                            {importedPreview.length > 40 && (
                                <div className="px-4 py-2 text-[11px] text-zinc-500 border-t border-zinc-800 text-center">
                                    Showing 40 of {importedPreview.length}. <a href="/roster" target="_blank" rel="noopener" className="text-amber-400 font-bold">Open full roster →</a>
                                </div>
                            )}
                        </div>
                    )}

                    {/* What a player sheet needs, for whoever is filling one in. */}
                    <div className="bg-zinc-950 rounded-xl p-3.5 border border-zinc-800 text-xs space-y-1">
                        <div className="font-extrabold text-zinc-300 mb-2">📋 What the sheet needs</div>
                        <div>• One row per player, with a <span className="text-white font-bold">Name</span> column. That is the only must.</div>
                        <div>• Optional: <span className="text-white font-bold">Photo</span> (a Google Drive or web link), <span className="text-white font-bold">Category</span>, <span className="text-white font-bold">Base Price</span>.</div>
                        <div>• Any other columns (Role, Age, City, Batting…) can be shown on screen. Phone numbers and emails never are.</div>
                    </div>
                </div>}

                {/* ── STEP 2: Teams + Choose Split Columns ── */}
                {step === 2 && <div className="space-y-5 anim-slideUp">
                    <div>
                        <h2 className="fredoka text-xl font-bold text-white mb-1">Teams & How to Divide Players</h2>
                        <p className="text-zinc-400 text-xs">Set the number of teams, then pick which detail(s) to divide players by — then run the analysis</p>
                    </div>

                    <div>
                        <label className="text-xs font-extrabold text-zinc-400 uppercase tracking-wider block mb-2">Number of Teams</label>
                        <input type="number" min="2" max="20" className="w-full bg-zinc-950 border border-zinc-700 p-4 rounded-2xl text-3xl font-bold text-white text-center focus:border-amber-500 outline-none transition fredoka" value={numTeams} onChange={e => { setNumTeams(parseInt(e.target.value)||2); setAnalysisResult(null); }} />
                    </div>

                    <div>
                        <label className="text-xs font-extrabold text-zinc-400 uppercase tracking-wider block mb-1">Divide Players By</label>
                        <p className="text-[0.68rem] text-zinc-500 mb-3">Pick one or more. Pick your sheet's Category column to keep its groups (e.g. Platinum / Gold / Silver). Choosing two (e.g. Gender + Age) makes combined groups like “Male · 18–26”. Leave all unticked to auto-split by age &amp; gender.</p>
                        {splitCandidates.length === 0 ? (
                            <div className="bg-zinc-950 border border-dashed border-zinc-800 rounded-xl p-4 text-center text-zinc-500 text-xs font-bold">
                                Upload a player file in Step 1 to see the columns you can divide by.
                            </div>
                        ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {splitCandidates.map(c => {
                                    const on = splitColumns.includes(c.name);
                                    return <div key={c.name} className={`rounded-xl border-2 transition ${on ? 'border-amber-500 bg-amber-500/10' : 'border-zinc-800 bg-zinc-950'}`}>
                                        <button type="button" onClick={() => toggleSplitColumn(c.name)} className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-left">
                                            <i className={`fa-solid ${on ? 'fa-square-check text-amber-400' : 'fa-square text-zinc-600'} text-sm`}></i>
                                            <div className="min-w-0 flex-1">
                                                <div className={`text-xs font-bold ${on ? 'text-amber-300' : 'text-zinc-300'}`}>{c.name}</div>
                                                <div className="text-[0.6rem] text-zinc-500 truncate">{c.numeric ? `Number — will bin into age-style groups` : `${c.distinct} groups: ${c.sample.join(', ')}${c.distinct > 4 ? '…' : ''}`}</div>
                                            </div>
                                        </button>
                                        {on && c.numeric && <div className="px-3.5 pb-2.5 flex items-center gap-2">
                                            <span className="text-[0.6rem] text-zinc-500 font-bold uppercase">Groups:</span>
                                            {[2,3,4].map(n => (
                                                <button key={n} type="button" onClick={() => setBinsFor(c.name, n)}
                                                    className={`w-8 h-7 rounded-lg text-xs font-bold transition ${(columnBins[c.name]||numSplits)===n ? 'bg-amber-500 text-black' : 'bg-zinc-900 text-zinc-400 border border-zinc-700'}`}>{n}</button>
                                            ))}
                                        </div>}
                                    </div>;
                                })}
                            </div>
                        )}
                    </div>

                    <button onClick={runAnalysis} disabled={analyzing || (!uploadedFile && !usedSheet && !hasStoredPlayers)}
                        className={`w-full py-4 rounded-2xl font-extrabold text-sm transition flex items-center justify-center gap-2 ${analyzing || (!uploadedFile && !usedSheet && !hasStoredPlayers) ? 'bg-zinc-800 text-zinc-500 cursor-not-allowed' : 'bg-gradient-to-r from-amber-500 to-orange-600 text-black hover:from-amber-400 hover:to-orange-500 shadow-lg shadow-amber-500/20 hover:scale-[1.02]'}`}>
                        {analyzing ? <><i className="fa-solid fa-spinner animate-spin"></i> Analysing {uploadedCount} players...</>
                            : <><i className="fa-solid fa-wand-magic-sparkles"></i> Run Analysis — {uploadedCount} players, {numTeams} teams{splitColumns.length ? `, by ${splitColumns.join(' + ')}` : ', auto age & gender'}</>}
                    </button>

                    {analyzeError && <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3 text-red-400 text-xs font-bold">{analyzeError}</div>}

                    {analysisResult && <div className="space-y-3">
                        {analysisResult.is_perfect_division ? (
                            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-3.5 flex items-center gap-3 text-left">
                                <div className="w-8 h-8 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0 text-base">
                                    <i className="fa-solid fa-circle-check"></i>
                                </div>
                                <div>
                                    <h3 className="fredoka text-emerald-400 font-bold text-sm">100% Perfect Equal Division</h3>
                                    <p className="text-zinc-300 text-xs">All {analysisResult.suggestions.length} categories divide equally across all {numTeams} teams with 0 remainders.</p>
                                </div>
                            </div>
                        ) : (
                            <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 text-left space-y-3">
                                <div className="flex items-start gap-3">
                                    <div className="w-8 h-8 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center shrink-0 mt-0.5 text-base">
                                        <i className="fa-solid fa-triangle-exclamation"></i>
                                    </div>
                                    <div className="flex-1">
                                        <h3 className="fredoka text-amber-400 font-bold text-sm">{analysisResult.unequal_prompt.title}</h3>
                                        <p className="text-zinc-300 text-xs mt-0.5">{analysisResult.unequal_prompt.summary}</p>
                                        <p className="text-[0.68rem] text-zinc-400 mt-1">{analysisResult.unequal_prompt.details}</p>
                                    </div>
                                </div>

                                <div className="bg-zinc-950/80 rounded-xl p-3 border border-zinc-800 space-y-2">
                                    <div className="text-[0.65rem] font-extrabold uppercase tracking-wider text-zinc-400">Policy for Unequal Extra Players:</div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                        <button type="button" onClick={() => handleFlexPolicyChange('allow_flex')}
                                            className={`p-2.5 rounded-xl text-left border transition ${flexPolicy === 'allow_flex' ? 'bg-amber-500/20 border-amber-500 text-white' : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:border-zinc-700'}`}>
                                            <div className="flex items-center gap-2 font-bold text-xs">
                                                <i className={`fa-solid ${flexPolicy === 'allow_flex' ? 'fa-circle-dot text-amber-400' : 'fa-circle text-zinc-600'}`}></i>
                                                <span>Allow 1 Flex Slot (Recommended)</span>
                                            </div>
                                            <div className="text-[0.62rem] text-zinc-400 mt-1 pl-5 leading-tight">
                                                Allows teams to buy 1 extra player in remainder categories so no players go unsold.
                                            </div>
                                        </button>

                                        <button type="button" onClick={() => handleFlexPolicyChange('strict_min')}
                                            className={`p-2.5 rounded-xl text-left border transition ${flexPolicy === 'strict_min' ? 'bg-amber-500/20 border-amber-500 text-white' : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:border-zinc-700'}`}>
                                            <div className="flex items-center gap-2 font-bold text-xs">
                                                <i className={`fa-solid ${flexPolicy === 'strict_min' ? 'fa-circle-dot text-amber-400' : 'fa-circle text-zinc-600'}`}></i>
                                                <span>Strict Equal Minima Only</span>
                                            </div>
                                            <div className="text-[0.62rem] text-zinc-400 mt-1 pl-5 leading-tight">
                                                Every team gets exact equal quotas. Leftovers remain in the unallocated pool.
                                            </div>
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}

                        <div className="bg-zinc-950 rounded-2xl border border-zinc-800 divide-y divide-zinc-800/80 overflow-hidden max-h-52 overflow-y-auto custom-scrollbar">
                            {analysisResult.suggestions.map((s, i) => (
                                <div key={i} className="flex items-center gap-3 px-4 py-2.5">
                                    <div className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: s.color }}></div>
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2">
                                            <span className="font-bold text-white text-xs truncate">{s.category}</span>
                                            {s.is_exact ? (
                                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[0.55rem] font-bold">Exact</span>
                                            ) : (
                                                <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 text-[0.55rem] font-bold">Flex (+{s.remainder})</span>
                                            )}
                                        </div>
                                        <div className="text-[0.6rem] text-zinc-500 truncate mt-0.5">{s.description}</div>
                                    </div>
                                    <div className="text-right shrink-0">
                                        <div className="text-xs font-extrabold text-amber-400">
                                            {s.is_exact || flexPolicy === 'strict_min' ? `${s.per_team_min}/team` : `${s.per_team_min}–${s.per_team_max}/team`}
                                        </div>
                                        <div className="text-[0.55rem] text-zinc-600">{s.count} total</div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>}
                </div>}

                {/* ── STEP 3: Edit Categories ── */}
                {step === 3 && <div className="space-y-4 anim-slideUp">
                    <div>
                        <h2 className="fredoka text-xl font-bold text-white mb-1">Review Category Rules</h2>
                        <p className="text-zinc-400 text-xs">Set how many players of each category every team needs. Prices come next.</p>
                    </div>

                    {/* Target Squad Size — SEPARATE from category quotas below. Drives the
                        Max Allowed Bid reserve. Category minimums can add up to less than
                        this whenever a category doesn't divide evenly (its remainder becomes
                        flex/max, not min), so this is never derived from summing them. */}
                    <div className="bg-indigo-500/10 border border-indigo-500/30 rounded-2xl p-4">
                        <div className="flex items-center justify-between gap-4">
                            <div className="flex-1 min-w-0">
                                <label className="text-xs font-extrabold text-indigo-300 uppercase tracking-wider block mb-1">Minimum Squad Size (per team)</label>
                                <p className="text-[0.65rem] text-zinc-400 leading-tight">Total players ÷ teams. Every team must fill at least this many spots (it may buy more) — separate from the category quotas below, which can leave flex slots unassigned.</p>
                            </div>
                            <input type="number" min="1" className="w-20 bg-zinc-950 border-2 border-indigo-500/50 rounded-xl py-2.5 text-2xl font-bold text-white text-center outline-none focus:border-indigo-400 fredoka shrink-0"
                                value={targetSquadSize}
                                onChange={e => { setTargetSquadTouched(true); setTargetSquadSize(parseInt(e.target.value) || 0); }} />
                        </div>
                        {/* Players that do not divide evenly: some teams end with one more. */}
                        {numTeams > 0 && uploadedCount % numTeams > 0 && targetSquadSize === Math.floor(uploadedCount / numTeams) &&
                            <p className="text-[0.7rem] text-indigo-200 font-bold mt-2">
                                {uploadedCount} players ÷ {numTeams} teams = {targetSquadSize} each, with {uploadedCount % numTeams} left over: {uploadedCount % numTeams} team{uploadedCount % numTeams > 1 ? 's' : ''} can buy a {targetSquadSize + 1}th player. {targetSquadSize} is the minimum, not a limit.
                            </p>}
                        {(() => {
                            const catMinSum = categories.reduce((s, c) => s + (parseInt(c.per_team_min) || 0), 0);
                            if (catMinSum !== targetSquadSize) {
                                return <p className="text-[0.65rem] text-amber-400 font-bold mt-2 flex items-center gap-1.5">
                                    <i className="fa-solid fa-triangle-exclamation"></i>
                                    Category minimums add up to {catMinSum}/team — the other {Math.max(0, targetSquadSize - catMinSum)} come from flex slots during the auction.
                                </p>;
                            }
                            return null;
                        })()}
                    </div>

                    <div className="grid grid-cols-[1fr_50px_50px_20px] md:grid-cols-[1fr_60px_60px_24px] gap-2 px-1 text-[0.6rem] font-extrabold text-zinc-500 uppercase tracking-widest">
                        <span>Category</span><span className="text-center">Min/Team</span><span className="text-center">Max/Team</span><span></span>
                    </div>

                    <div className="space-y-1.5 max-h-[320px] overflow-y-auto custom-scrollbar pr-1">
                        {categories.map((cat, i) => (
                            <div key={i} className="grid grid-cols-[1fr_50px_50px_20px] md:grid-cols-[1fr_60px_60px_24px] gap-2 items-center bg-zinc-950 rounded-xl px-3 py-2.5 border border-zinc-800">
                                <div className="flex items-center gap-2 min-w-0">
                                    <div className="w-2 h-5 rounded-full shrink-0" style={{ background: cat.color || '#64748b' }}></div>
                                    <div className="flex-1 min-w-0">
                                        <input type="text" className="font-bold text-white bg-transparent border-b border-transparent focus:border-amber-500 outline-none text-xs w-full truncate" value={cat.category} onChange={e => updateCat(i, 'category', e.target.value)} />
                                        {cat.is_exact ? (
                                            <div className="text-[0.55rem] font-bold text-emerald-400 flex items-center gap-1 mt-0.5">
                                                <i className="fa-solid fa-check text-[0.5rem]"></i> Exact ({cat.per_team_min}/team • {cat.count || 0} total)
                                            </div>
                                        ) : (
                                            <div className="text-[0.55rem] font-bold text-amber-400 flex items-center gap-1 mt-0.5">
                                                <i className="fa-solid fa-triangle-exclamation text-[0.5rem]"></i> Flex ({cat.per_team_min}–{cat.per_team_max}/team • +{cat.remainder || 0} extra)
                                            </div>
                                        )}
                                    </div>
                                </div>
                                <input type="number" min="0" className="bg-zinc-900 border border-zinc-700 rounded-lg py-1 text-xs font-bold text-amber-400 text-center outline-none focus:border-amber-500 w-full" value={cat.per_team_min} onChange={e => updateCat(i, 'per_team_min', e.target.value)} />
                                <input type="number" min="0" className="bg-zinc-900 border border-zinc-700 rounded-lg py-1 text-xs font-bold text-zinc-300 text-center outline-none focus:border-amber-500 w-full" value={cat.per_team_max} onChange={e => updateCat(i, 'per_team_max', e.target.value)} />
                                <button onClick={() => removeCategory(i)} className="text-zinc-700 hover:text-red-400 transition flex items-center justify-center"><i className="fa-solid fa-xmark text-xs"></i></button>
                            </div>
                        ))}
                    </div>

                    <div className="flex flex-wrap gap-2">
                        <input type="text" placeholder="Add custom category..." className="flex-1 bg-zinc-950 border border-zinc-700 p-3 rounded-xl text-xs font-bold text-white focus:border-indigo-500 outline-none transition" value={newCat} onChange={e => setNewCat(e.target.value)} onKeyDown={e => e.key === 'Enter' && addCustomCategory()} />
                        <button onClick={addCustomCategory} className="bg-indigo-600 hover:bg-indigo-500 text-white px-5 rounded-xl font-bold transition text-sm"><i className="fa-solid fa-plus"></i></button>
                    </div>
                </div>}

                {/* ── STEP 4: Prices & Bidding ── */}
                {step === 4 && <div className="space-y-4 anim-slideUp">
                    <div>
                        <h2 className="fredoka text-xl font-bold text-white mb-1">Base Price & Bid Increments</h2>
                        <p className="text-zinc-400 text-xs">Use one price for everyone, or set each category's base price and bid increment. The increment can grow once the bid reaches an amount.</p>
                    </div>
                    <PricingEditor pricing={pricing} categories={categories.map(c => c.category)} onChange={setPricing} />
                    {pricingIssue && <p className="text-xs font-bold text-amber-400"><i className="fa-solid fa-triangle-exclamation mr-1.5"></i>{pricingIssue}</p>}
                </div>}

                {/* ── STEP 5: Team Names ── */}
                {step === 5 && <div className="space-y-5 anim-slideUp">
                    <div>
                        <h2 className="fredoka text-xl font-bold text-white mb-1">Name Your Teams</h2>
                        <p className="text-zinc-400 text-xs">Edit team names and set the starting budget for each franchise</p>
                    </div>

                    <div>
                        <label className="text-xs font-extrabold text-zinc-400 uppercase tracking-wider block mb-1.5">Starting Budget per Team (Lakhs)</label>
                        <input type="number" className="w-full bg-zinc-950 border border-zinc-700 p-3.5 rounded-2xl text-xl font-bold text-white text-center focus:border-green-500 outline-none transition fredoka" value={defaultBudget} onChange={e => {
                            // Every team takes the new budget: the teams were made on Step 2 with
                            // the old one, so changing only the default launched them with ₹1000L.
                            const v = parseFloat(e.target.value) || 0;
                            setDefaultBudget(v);
                            setTeams(ts => ts.map(t => ({ ...t, total_budget: v })));
                        }} />
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-[240px] overflow-y-auto custom-scrollbar pr-1">
                        {teams.map((t, i) => (
                            <div key={i} className="bg-zinc-950 border border-zinc-800 rounded-xl p-3 flex items-center gap-2.5 group">
                                {/* Logo picker. Teams don't have a server id yet — this file is
                                    staged in wizard state and uploaded right after finish() creates
                                    the team, once /api/teams hands back its id. */}
                                <label title={t.logoPreview ? 'Change logo' : 'Add logo'}
                                    className="w-7 h-7 rounded-lg shrink-0 flex items-center justify-center text-white font-bold text-xs cursor-pointer overflow-hidden relative"
                                    style={{ background: t.color }}>
                                    {t.logoPreview
                                        ? <img src={t.logoPreview} className="w-full h-full object-cover" />
                                        : (t.name||'T')[0]}
                                    <input type="file" accept="image/*" className="hidden" onChange={e => {
                                        const file = e.target.files[0]; if (!file) return;
                                        const n=[...teams]; n[i]={...n[i], logoFile:file, logoPreview:URL.createObjectURL(file)}; setTeams(n);
                                    }} />
                                </label>
                                <input type="text" className="flex-1 bg-transparent font-bold text-white text-xs outline-none border-b border-transparent focus:border-amber-500 min-w-0" value={t.name} onChange={e => { const n=[...teams]; n[i]={...n[i],name:e.target.value}; setTeams(n); }} />
                                <button onClick={() => removeTeam(i)} className="opacity-0 group-hover:opacity-100 text-zinc-600 hover:text-red-400 transition shrink-0"><i className="fa-solid fa-xmark text-xs"></i></button>
                            </div>
                        ))}
                    </div>
                    <p className="text-[0.65rem] text-zinc-600 -mt-1">Click a team's colored square to add its logo (optional).</p>

                    <div className="flex flex-wrap gap-2">
                        <input type="text" placeholder="Add another team..." className="flex-1 bg-zinc-950 border border-zinc-700 p-3 rounded-xl text-xs font-bold text-white focus:border-green-500 outline-none transition" value={newTeamName} onChange={e => setNewTeamName(e.target.value)} onKeyDown={e => e.key === 'Enter' && addTeam()} />
                        <button onClick={addTeam} className="bg-green-600 hover:bg-green-500 text-white px-5 rounded-xl font-bold transition"><i className="fa-solid fa-plus"></i></button>
                    </div>
                </div>}

                {/* ── STEP 6: Player Card Fields ── */}
                {step === 6 && <div className="space-y-5 anim-slideUp">
                    <div>
                        <h2 className="fredoka text-xl font-bold text-white mb-1">Player Roster Display</h2>
                        <p className="text-zinc-400 text-xs">Pick which extra columns from your file show on the player roster (and the player card during bidding). Blank values are automatically hidden.</p>
                    </div>

                    {excelColumns.length > 0 && <div>
                        <p className="text-xs font-extrabold text-zinc-400 uppercase tracking-wider mb-2">From your Excel file</p>
                        <div className="grid grid-cols-2 gap-2">
                            {excelColumns.map(f => (
                                <button key={f} type="button" onClick={() => toggleDisplayField(f)}
                                    className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border-2 text-left transition-all text-xs font-bold ${displayFields.includes(f) ? 'border-amber-500 bg-amber-500/10 text-amber-300' : 'border-zinc-700 bg-zinc-950 text-zinc-400 hover:border-zinc-500'}`}>
                                    <i className={`fa-solid ${displayFields.includes(f) ? 'fa-square-check text-amber-400' : 'fa-square text-zinc-600'} text-sm`}></i>
                                    {f}
                                </button>
                            ))}
                        </div>
                    </div>}

                    <div>
                        <p className="text-xs font-extrabold text-zinc-400 uppercase tracking-wider mb-1">Standard fields</p>
                        <p className="text-[0.65rem] text-zinc-600 mb-2">Add these columns to your Google Form / Excel to use them</p>
                        <div className="grid grid-cols-2 gap-2">
                            {STANDARD_FIELDS.filter(f => !excelColumns.includes(f)).map(f => (
                                <button key={f} type="button" onClick={() => toggleDisplayField(f)}
                                    className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border-2 text-left transition-all text-xs font-bold ${displayFields.includes(f) ? 'border-pink-500 bg-pink-500/10 text-pink-300' : 'border-zinc-800 bg-zinc-950/50 text-zinc-500 hover:border-zinc-600'}`}>
                                    <i className={`fa-solid ${displayFields.includes(f) ? 'fa-square-check text-pink-400' : 'fa-square text-zinc-700'} text-sm`}></i>
                                    {f}
                                </button>
                            ))}
                        </div>
                    </div>

                    {displayFields.length === 0 && <p className="text-xs text-zinc-600 text-center py-2">Nothing selected — the most useful details (role, age, batting, bowling…) are picked automatically.</p>}
                    {displayFields.length > 0 && <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-3">
                        <p className="text-[0.65rem] text-zinc-500 uppercase font-bold tracking-wider mb-2">Will show on card:</p>
                        <div className="flex flex-wrap gap-1.5">
                            {displayFields.map(f => <span key={f} className="text-[0.65rem] bg-zinc-800 text-zinc-300 px-2.5 py-1 rounded-lg font-bold">{f}</span>)}
                        </div>
                    </div>}
                </div>}

                {/* ── Nav ── */}
                <div className="flex justify-between mt-8 pt-6 border-t border-zinc-800">
                    {step > 1
                        ? <button onClick={() => setStep(s => s - 1)} className="text-zinc-400 hover:text-white font-bold transition flex items-center gap-2 text-sm"><i className="fa-solid fa-arrow-left"></i> Back</button>
                        : <div />}
                    {step < stepMeta.length
                        ? <button
                            disabled={(step===1 && !canNext1) || (step===2 && !canNext2) || (step===3 && !canNext3) || (step===4 && !canNext4)}
                            onClick={() => { SFX.click(); setStep(s => s + 1); }}
                            className={`bg-gradient-to-r ${stepMeta[step].color} text-white px-7 py-3 rounded-2xl fredoka font-bold text-base transition shadow-lg flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed hover:scale-105 disabled:hover:scale-100`}>
                            Next <i className="fa-solid fa-arrow-right"></i>
                          </button>
                        : <button onClick={finish} disabled={!canFinish || launching}
                            className="bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-400 hover:to-emerald-500 text-white px-8 py-3 rounded-2xl fredoka font-bold text-base hover:scale-105 transition shadow-lg shadow-green-500/25 flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed">
                            <i className="fa-solid fa-rocket"></i> Launch Auction!
                          </button>}
                </div>

            </div>
        </div>
    </div>;
};

// ═══════════════════════════════════════════════
// MAIN APP (Dark Themed Pro UI)
// ═══════════════════════════════════════════════
// ── AUCTION CHOOSER ──────────────────────────────────────────────────────────
// The first screen the admin sees. Every auction is stored separately, so
// starting a new event no longer wipes the last one.
const STATUS_STYLE = {
    setup:  { label: 'In setup', cls: 'bg-slate-700/40 text-slate-300 border-slate-600/50' },
    live:   { label: 'Live',     cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' },
    ended:  { label: 'Ended',    cls: 'bg-amber-500/15 text-amber-300 border-amber-500/40' },
    purged: { label: 'Archived', cls: 'bg-slate-800/60 text-slate-500 border-slate-700' },
};

const daysLeft = (purgeAfter) => {
    if(!purgeAfter) return null;
    const ms = new Date(purgeAfter.replace(' ', 'T')) - new Date();
    return ms <= 0 ? 0 : Math.ceil(ms / 86400000);
};

// ═══════════════════════════════════════════════
// HELP: the training video, its chapters, and whom to contact
// ═══════════════════════════════════════════════
// The video's link and the support contact are set in the admin console.
const HELP_CHAPTERS = [
    ['0:00', 'Intro'], ['0:45', 'Signing in and creating an auction'], ['1:22', 'The setup wizard'],
    ['3:40', 'Managing players'], ['4:56', 'Teams and team sign-in'], ['5:58', 'Share Links'],
    ['6:53', 'Running the auction on the stage'], ['10:16', 'The control phone'],
    ["10:50", "The team owner's phone"], ['11:40', 'Spectators and the livestream'],
    ['12:17', 'After the auction'], ['13:36', 'Good to know'],
];
const youtubeId = (url) => {
    const m = String(url || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/))([\w-]{11})/);
    return m ? m[1] : '';
};
const toSeconds = (t) => t.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

// Whom a client contacts, in a sentence: for messages when access or events run out.
const SupportLine = ({ help }) => {
    if (!help || !(help.support_phone || help.support_email)) return null;
    const digits = (help.support_phone || '').replace(/\D/g, '');
    return (
        <span className="block text-xs mt-1 opacity-90">
            Contact {help.support_name || 'support'}
            {help.support_phone && <>: <a className="underline" href={`https://wa.me/${digits.length === 10 ? '91' + digits : digits}`} target="_blank" rel="noopener">{help.support_phone}</a></>}
            {help.support_email && <>{help.support_phone ? ' or ' : ': '}<a className="underline" href={`mailto:${help.support_email}`}>{help.support_email}</a></>}
        </span>
    );
};

const HelpModal = ({ onClose }) => {
    const [help, setHelp] = useState(null);
    const [start, setStart] = useState(0);
    useEffect(() => { fetch('/api/help').then(r => r.json()).then(setHelp).catch(() => setHelp({})); }, []);
    const vid = help && youtubeId(help.help_video_url);
    const digits = ((help && help.support_phone) || '').replace(/\D/g, '');
    return (
        <div className="fixed inset-0 z-[200] bg-black/80 flex items-start md:items-center justify-center p-4 overflow-y-auto" onMouseDown={onClose}>
            <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-4xl p-5 md:p-7 my-6 max-h-[92vh] overflow-y-auto custom-scrollbar" onMouseDown={e => e.stopPropagation()}>
                <div className="flex items-center justify-between mb-5">
                    <h2 className="font-black text-xl"><i className="fa-solid fa-circle-question text-amber-400 mr-2"></i>Help</h2>
                    <button onClick={onClose} className="text-slate-500 hover:text-white w-9 h-9"><i className="fa-solid fa-xmark text-lg"></i></button>
                </div>
                {help === null ? <div className="text-slate-500 py-10 text-center">Loading…</div> : (
                    <div className="grid md:grid-cols-[1fr_16rem] gap-6">
                        <div>
                            {vid ? (
                                <div className="aspect-video rounded-2xl overflow-hidden bg-black border border-slate-800">
                                    <iframe key={start} className="w-full h-full" allow="autoplay; encrypted-media; fullscreen" allowFullScreen
                                        src={`https://www.youtube-nocookie.com/embed/${vid}?rel=0&start=${start}${start ? '&autoplay=1' : ''}`} title="Training video"></iframe>
                                </div>
                            ) : help.help_video_url ? (
                                <a href={help.help_video_url} target="_blank" rel="noopener"
                                   className="flex items-center justify-center gap-3 aspect-video rounded-2xl bg-slate-950 border border-slate-800 text-amber-400 font-black text-lg hover:border-amber-500">
                                    <i className="fa-solid fa-circle-play text-4xl"></i> Watch the training video
                                </a>
                            ) : (
                                <div className="flex items-center justify-center aspect-video rounded-2xl bg-slate-950 border border-dashed border-slate-800 text-slate-500 text-sm text-center px-6">
                                    The training video is not available yet.
                                </div>
                            )}
                            <p className="text-xs text-slate-500 mt-3">The full training: from an empty start to the final report, in about 15 minutes.</p>
                        </div>
                        <div>
                            <h3 className="text-[11px] font-black text-slate-500 tracking-widest mb-2">CHAPTERS</h3>
                            <div className="space-y-1">
                                {HELP_CHAPTERS.map(([t, title], i) => {
                                    const body = <><span className="text-slate-500 w-11 shrink-0 tabular-nums">{t}</span><span>{i}. {title}</span></>;
                                    const cls = 'w-full text-left flex gap-2 text-sm px-3 py-1.5 rounded-lg hover:bg-slate-800 transition';
                                    return vid
                                        ? <button key={t} className={cls} onClick={() => setStart(toSeconds(t))}>{body}</button>
                                        : <div key={t} className={cls.replace('hover:bg-slate-800 ', '')}>{body}</div>;
                                })}
                            </div>
                            {(help.support_phone || help.support_email) && (
                                <div className="mt-6 bg-slate-950/60 border border-slate-800 rounded-2xl p-4 text-sm">
                                    <div className="text-[11px] font-black text-slate-500 tracking-widest mb-2">NEED HELP?</div>
                                    <div className="font-bold mb-2">{help.support_name || 'Support'}</div>
                                    {help.support_phone && <a className="block text-emerald-400 hover:text-emerald-300 font-bold mb-1" target="_blank" rel="noopener"
                                        href={`https://wa.me/${digits.length === 10 ? '91' + digits : digits}`}><i className="fa-brands fa-whatsapp mr-2"></i>{help.support_phone}</a>}
                                    {help.support_email && <a className="block text-sky-400 hover:text-sky-300 font-bold break-all" href={`mailto:${help.support_email}`}><i className="fa-solid fa-envelope mr-2"></i>{help.support_email}</a>}
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

const AuctionChooser = ({ onOpen }) => {
    const [auctions, setAuctions] = useState(null);
    const [creating, setCreating] = useState(false);
    const [form, setForm] = useState({ name: '', login_id: '', password: '', client_id: '' });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // Who is choosing: the owner or the agency (every auction, and the
    // console), or a client (their own auctions, within their events).
    const [me, setMe] = useState(null);
    const [clients, setClients] = useState([]);
    const [help, setHelp] = useState(null);
    const [showHelp, setShowHelp] = useState(false);
    const consoleUser = me && (me.role === 'admin' || me.role === 'partner');
    const acct = me && me.account;
    const expired = acct && acct.standing === 'expired';
    const eventsLeft = acct ? Math.max(0, acct.auction_limit - acct.events_used) : null;
    const canCreate = me && (!acct || (!expired && eventsLeft > 0));

    const load = async () => {
        try {
            const d = await fetch('/api/auctions').then(r => r.json());
            setAuctions(d.auctions || []);
        } catch (e) { setAuctions([]); }
        try {
            const m = await fetch('/api/auth/me').then(r => r.json());
            setMe(m);
            fetch('/api/help').then(r => r.json()).then(setHelp).catch(() => {});
            if(m.role === 'admin' || m.role === 'partner') {
                const c = await fetch('/api/console/accounts?kind=client').then(r => r.json());
                setClients((c.accounts || []).filter(x => x.standing !== 'suspended'));
            }
        } catch (e) { /* the chooser still works without it */ }
    };
    useEffect(() => { load(); }, []);

    const create = async () => {
        if(!form.name.trim()) { setError('Give the auction a name.'); return; }
        setBusy(true); setError('');
        try {
            const res = await fetch('/api/auctions', {
                method: 'POST', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify(form)
            });
            const d = await res.json();
            if(d.success) onOpen(d.auction, true);
            else setError(d.error || d.message || 'Could not create the auction.');
        } catch (e) { setError('Could not create the auction: ' + e); }
        setBusy(false);
    };

    const open = async (a) => {
        const res = await fetch(`/api/auctions/${a.id}/open`, { method: 'POST' });
        const d = await res.json();
        if(d.success) onOpen(d.auction, a.status === 'setup');
        else alert(d.error || d.message || 'Could not open this auction.');
    };

    const discard = async (a, e) => {
        e.stopPropagation();
        if(!confirm(`Delete "${a.name}"? It was never finished, so nothing is kept.`)) return;
        await fetch(`/api/auctions/${a.id}`, { method: 'DELETE' });
        load();
    };

    return (
        <div className="min-h-screen bg-slate-950 text-white px-4 py-10 md:py-16">
            <div className="max-w-3xl mx-auto">
                <div className="text-center mb-10">
                    {acct && acct.brand && acct.brand.logo
                        ? <img src={acct.brand.logo} alt="" className="max-h-20 max-w-[220px] object-contain mx-auto mb-4" />
                        : <div className="text-5xl mb-4">🏆</div>}
                    <h1 className="fredoka text-3xl md:text-4xl font-black">{acct ? ((acct.brand && acct.brand.name) || acct.name) : 'Your Auctions'}</h1>
                    <p className="text-slate-400 text-sm mt-2">Every auction keeps its own players, teams and results.</p>
                    {consoleUser && (
                        <a href="/console" className="inline-flex items-center gap-2 mt-4 text-xs font-bold text-amber-400 hover:text-amber-300">
                            <i className="fa-solid fa-user-shield"></i> Admin Console
                        </a>
                    )}
                </div>

                {acct && (
                    <div className={`rounded-2xl border p-4 mb-6 text-sm flex flex-wrap items-center gap-x-6 gap-y-1 ${
                        expired ? 'bg-red-500/10 border-red-500/30 text-red-200'
                        : acct.standing === 'expiring' ? 'bg-amber-500/10 border-amber-500/30 text-amber-100'
                        : 'bg-slate-900 border-slate-800 text-slate-300'}`}>
                        <span><i className="fa-solid fa-calendar-check mr-2 opacity-70"></i>
                            {expired ? 'Your access ended on ' : 'Access until '}<b>{new Date(acct.valid_until + 'T00:00:00').toLocaleDateString('en-IN', {day:'numeric', month:'short', year:'numeric'})}</b>
                            {acct.standing === 'expiring' && ` (${acct.days_left === 0 ? 'last day' : plural(acct.days_left, 'day') + ' left'})`}
                        </span>
                        <span><i className="fa-solid fa-ticket mr-2 opacity-70"></i>Events used <b>{acct.events_used} of {acct.auction_limit}</b></span>
                        {acct.is_demo && <span className="text-xs font-black px-2 py-0.5 rounded-full bg-violet-500/20 text-violet-200 border border-violet-500/30">DEMO</span>}
                        {expired && <span className="w-full text-xs mt-1 opacity-90">You can still finish an auction that is live and open finished ones. To start a new one, ask for your access to be extended.<SupportLine help={help} /></span>}
                    </div>
                )}

                {creating ? (
                    <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 md:p-8 mb-8">
                        <h2 className="font-black text-lg mb-1">Create a new auction</h2>
                        <p className="text-xs text-slate-500 mb-5">You will set up teams and players next.</p>
                        <label className="block text-xs font-bold text-slate-400 mb-1.5">AUCTION NAME</label>
                        <input autoFocus value={form.name} onChange={e=>setForm({...form, name:e.target.value})}
                            placeholder="Ficci Flo Pickleball Auction 2026"
                            className="w-full bg-slate-950 border border-slate-700 p-3 rounded-2xl font-bold text-white focus:border-amber-500 outline-none transition mb-4" />
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-2">
                            <div>
                                <label className="block text-xs font-bold text-slate-400 mb-1.5">LOGIN ID <span className="text-slate-600 font-medium">(optional)</span></label>
                                <input value={form.login_id} onChange={e=>setForm({...form, login_id:e.target.value})}
                                    placeholder="ficci2026"
                                    className="w-full bg-slate-950 border border-slate-700 p-3 rounded-2xl font-bold text-white focus:border-amber-500 outline-none transition" />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-400 mb-1.5">PASSWORD <span className="text-slate-600 font-medium">(optional)</span></label>
                                <input type="password" value={form.password} onChange={e=>setForm({...form, password:e.target.value})}
                                    className="w-full bg-slate-950 border border-slate-700 p-3 rounded-2xl font-bold text-white focus:border-amber-500 outline-none transition" />
                            </div>
                        </div>
                        <p className="text-[11px] text-slate-500 mb-5">A login for whoever runs this one auction. You can always open it as admin.</p>
                        {consoleUser && clients.length > 0 && (
                            <div className="mb-5">
                                <label className="block text-xs font-bold text-slate-400 mb-1.5">FOR CLIENT <span className="text-slate-600 font-medium">(optional: counts as one of their events)</span></label>
                                <select value={form.client_id} onChange={e=>setForm({...form, client_id:e.target.value})}
                                    className="w-full bg-slate-950 border border-slate-700 p-3 rounded-2xl font-bold text-white focus:border-amber-500 outline-none transition">
                                    <option value="">None: my own auction</option>
                                    {clients.map(c => <option key={c.id} value={c.id}>{c.name} ({c.events_used} of {c.auction_limit} events used)</option>)}
                                </select>
                            </div>
                        )}
                        {error && <div className="text-red-400 text-xs font-bold mb-4">{error}</div>}
                        <div className="flex gap-3">
                            <button onClick={create} disabled={busy}
                                className="flex-1 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black py-3 rounded-2xl transition">
                                {busy ? 'Creating...' : 'Create & Start Setup →'}
                            </button>
                            <button onClick={()=>{setCreating(false);setError('');}}
                                className="px-5 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-2xl transition">Cancel</button>
                        </div>
                    </div>
                ) : canCreate ? (
                    <button onClick={()=>setCreating(true)}
                        className="w-full bg-amber-500 hover:bg-amber-400 text-slate-950 font-black py-4 rounded-3xl transition mb-8 text-lg flex items-center justify-center gap-3">
                        <i className="fa-solid fa-plus"></i> Create New Auction
                    </button>
                ) : me && !expired && (
                    <div className="w-full border border-dashed border-slate-700 text-slate-400 text-sm text-center py-4 px-4 rounded-3xl mb-8">
                        You have used all your events. To run another, ask for one more to be added to your login.
                        <SupportLine help={help} />
                    </div>
                )}

                <h2 className="text-xs font-black text-slate-500 tracking-widest mb-3">EXISTING AUCTIONS</h2>
                {auctions === null ? (
                    <div className="text-slate-500 text-sm py-8 text-center">Loading...</div>
                ) : auctions.length === 0 ? (
                    <div className="text-slate-500 text-sm py-10 text-center border border-dashed border-slate-800 rounded-3xl">
                        No auctions yet. Create your first one above.
                    </div>
                ) : (
                    <div className="space-y-3">
                        {auctions.map(a => {
                            const st = STATUS_STYLE[a.status] || STATUS_STYLE.setup;
                            const left = daysLeft(a.purge_after);
                            return (
                                <div key={a.id} onClick={()=>open(a)}
                                    className="group bg-slate-900 hover:bg-slate-800/80 border border-slate-800 hover:border-slate-700 rounded-2xl p-4 flex items-center gap-4 cursor-pointer transition">
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2.5 flex-wrap">
                                            <span className="font-black truncate">{a.name}</span>
                                            <span className={`text-[10px] font-black px-2 py-0.5 rounded-full border ${st.cls}`}>{st.label}</span>
                                        </div>
                                        <div className="text-[11px] text-slate-500 mt-1">
                                            {a.client_name ? `${a.client_name} · ` : ''}
                                            {a.created_at ? a.created_at.slice(0, 10) : ''}
                                            {a.players ? ` · ${plural(a.players, 'player')}` : ''}
                                            {a.teams ? ` · ${a.teams} teams` : ''}
                                            {a.status === 'ended' && left !== null && ` · data kept ${left} more day${left === 1 ? '' : 's'}`}
                                            {a.status === 'purged' && ' · report only'}
                                        </div>
                                    </div>
                                    {a.status === 'setup' && (
                                        <button onClick={(e)=>discard(a, e)} title="Delete"
                                            className="opacity-0 group-hover:opacity-100 text-slate-600 hover:text-red-400 px-2 transition">
                                            <i className="fa-solid fa-trash"></i>
                                        </button>
                                    )}
                                    <i className="fa-solid fa-chevron-right text-slate-600 group-hover:text-amber-400 transition"></i>
                                </div>
                            );
                        })}
                    </div>
                )}

                <div className="text-center mt-10 flex items-center justify-center gap-6">
                    <button onClick={()=>setShowHelp(true)} className="text-slate-400 hover:text-amber-400 text-xs font-bold transition">
                        <i className="fa-solid fa-circle-question mr-1.5"></i>Help & training video
                    </button>
                    <a href="/logout" className="text-slate-600 hover:text-slate-400 text-xs font-bold transition">Log out</a>
                </div>
            </div>
            {showHelp && <HelpModal onClose={()=>setShowHelp(false)} />}
        </div>
    );
};

function App() {
    const [view, setView] = useState('loading');
    const [auctionInfo, setAuctionInfo] = useState(null);
    // 'admin' is the super-admin, who can switch between auctions. 'auctioneer'
    // is a per-auction login, bound to one event with no registry access —
    // Switch Auction is hidden for them since the server refuses it anyway.
    const [myRole, setMyRole] = useState(null);
    useEffect(()=>{ fetch('/api/auth/me').then(r=>r.json()).then(d=>setMyRole(d.role)).catch(()=>{}); }, []);
    const [teams, setTeams] = useState([]);
    const [players, setPlayers] = useState([]);
    const [stats, setStats] = useState(null);
    const [config, setConfig] = useState({});
    const [catRules, setCatRules] = useState([]);
    // Category Spin Draw and Random Draw pick from ('' = every category);
    // static/draw_order.js moves it on when the category runs out.
    const [drawCategory, setDrawCategory] = useState('');
    const [currentPlayer, setCurrentPlayer] = useState(null);
    const [savedAuctionState, setSavedAuctionState] = useState(null);
    const [currentBid, setCurrentBid] = useState(0);
    const [showWheel, setShowWheel] = useState(false);
    const [wheelMode, setWheelMode] = useState('player');
    const [showTeamRoster, setShowTeamRoster] = useState(null);
    const [showShareModal, setShowShareModal] = useState(false);
    const [showTradeModal, setShowTradeModal] = useState(false);
    const [showHelp, setShowHelp] = useState(false);
    const [editTeam, setEditTeam] = useState(null);
    const [editPlayer, setEditPlayer] = useState(null);
    const [reAnalyze, setReAnalyze] = useState(null); // re-run smart analysis modal
    const [showConfetti, setShowConfetti] = useState(false);
    const [bidAnim, setBidAnim] = useState(false);
    const [playerFilter, setPlayerFilter] = useState('all');
    const [playerSearch, setPlayerSearch] = useState('');   // Player Pool search box
    const [voiceEnabled, setVoiceEnabled] = useState(true);
    const [dashTab, setDashTab] = useState('overview');
    const [showAddTeamModal, setShowAddTeamModal] = useState(false);
    const [showPresetsModal, setShowPresetsModal] = useState(false);
    const [revealPhase, setRevealPhase] = useState(6); // 0-6 phases. 6 = fully revealed (idle state)
    const [quickMode, setQuickMode] = useState(false); // Toggle to skip animations
    const [auctionSport, setAuctionSport] = useState('cricket');
    const [templateMode, setTemplateMode] = useState('fixed');
    const [fixedTemplate, setFixedTemplate] = useState('arena');

    // Derived theme properties from config
    const currentTheme = config?.sport_theme && SPORT_THEMES[config.sport_theme] 
        ? SPORT_THEMES[config.sport_theme] 
        : SPORT_THEMES['multi_sport'];

    const loadData = async () => {
        try {
            const [tR,pR,sR,cR] = await Promise.all([fetch('/api/teams'),fetch('/api/players'),fetch('/api/stats'),fetch('/api/config')]);
            const [td,pd,sd,cd] = await Promise.all([tR.json(),pR.json(),sR.json(),cR.json()]);
            setTeams(Array.isArray(td) ? td : []);
            setPlayers(Array.isArray(pd) ? pd : []);
            setStats(sd || {});
            setConfig(cd.config || {});
            // A white-labelled client's tab shows its own name, not ours.
            document.title = (cd.brand && cd.brand.name) || (cd.config && cd.config.event_name) || 'Auction Pro Suite';
            
            setCatRules(cd.category_rules || []);
            
            try {
                const asRes = await fetch('/api/auction/state');
                if (asRes.ok) {
                    const asData = await asRes.json();
                    setSavedAuctionState(asData.current_player ? asData : null);
                    // Until a stage sport is chosen, the stage uses the wizard's sport.
                    const wizardSport = (cd.config || {}).sport_theme;
                    if (asData.auction_sport) setAuctionSport(asData.auction_sport);
                    else if (SPORT_TEMPLATE_OPTIONS[wizardSport]) setAuctionSport(wizardSport);
                    if (asData.auction_template_mode) setTemplateMode(asData.auction_template_mode);
                    if (asData.auction_template) setFixedTemplate(asData.auction_template);
                    setDrawCategory(asData.draw_category || '');
                }
            } catch(e) {}
            
            return {cd, pd};

        } catch(err) {
            console.error('Error loading auction data:', err);
            return null;
        }
    };

    // Entering the app is now two decisions, not one: which auction, and then
    // whether that auction still needs setting up.
    const enterAuction = async (auction, forceWizard) => {
        EVENT_TOKEN = (auction && auction.event_token) || '';
        setAuctionInfo(auction || null);
        if(forceWizard) { setView('wizard'); return; }
        const res = await loadData();
        const cd = res && res.cd, pd = res && res.pd;
        if((cd && cd.config?.setup_done === 'true') || (pd && pd.length > 0)) setView('dashboard');
        else setView('wizard');
    };

    // Where photos and logos are stored. On a host that wipes its disk at
    // every deploy, a storage misconfiguration must be seen before the event.
    const [storage, setStorage] = useState(null);
    useEffect(() => {
        if (view !== 'dashboard') return;
        // Checking starts a background sync of the two copies; read it again
        // shortly to show what that sync found, then now and then.
        const check = () => fetch('/api/storage/status').then(r => r.ok ? r.json() : null).then(setStorage).catch(() => {});
        check();
        const soon = setTimeout(check, 8000);
        const every = setInterval(check, 60000);
        return () => { clearTimeout(soon); clearInterval(every); };
    }, [view]);

    const refreshAuctionInfo = async () => {
        try {
            const d = await fetch('/api/auction/status').then(r => r.json());
            if(d && d.id) { EVENT_TOKEN = d.event_token || ''; setAuctionInfo(d); }
            return d;
        } catch (e) { return null; }
    };

    useEffect(()=>{
        (async()=>{
            const info = await refreshAuctionInfo();
            if(!info || !info.id) { setView('chooser'); return; }
            // Same rule the chooser uses when opening this auction: a setup
            // still in progress always goes back to the wizard, even on a
            // page reload — otherwise importing players (Step 1) and then
            // reloading before Step 5 drops the organiser onto a half-built
            // dashboard with no way back into categories/teams.
            await enterAuction(info, info.status === 'setup');
        })();
    }, []);

    // Re-read the linked sheet and show what changed before writing anything.
    // Sold players are reported as blocked rather than quietly overwritten.
    const resyncSheet = async () => {
        const res = await fetch('/api/auction/source/resync', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'});
        const d = await res.json();
        if(!d.success) { alert(d.error || 'Could not read the sheet.'); return; }

        const lines = [];
        if(d.added.length)   lines.push('ADDED (' + d.added.length + '): ' + d.added.join(', '));
        if(d.removed.length) lines.push('REMOVED (' + d.removed.length + '): ' + d.removed.join(', '));
        if(d.changed.length) lines.push('CHANGED (' + d.changed.length + '): ' +
            d.changed.map(c => c.name + ' — ' + c.changes.map(x => x.field).join(', ')).join('; '));
        if(d.blocked.length) lines.push('BLOCKED, already sold (' + d.blocked.length + '): ' +
            d.blocked.map(c => c.name).join(', '));

        if(!lines.length) { alert('The sheet matches the auction. Nothing to change.'); return; }
        lines.push('', d.unchanged + ' players unchanged.', '', 'Apply these changes?');
        if(!confirm(lines.join('\n'))) return;

        const ap = await fetch('/api/auction/source/apply', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'}).then(r=>r.json());
        if(ap.success){
            await loadData();
            alert('Applied: ' + ap.added + ' added, ' + ap.updated + ' updated, ' + ap.removed + ' removed.');
        } else alert(ap.error || 'Could not apply the changes.');
    };

    // Download Drive photos again — after the organiser shares the form's
    // photo folder, or when the venue network dropped during the first pass.
    const fetchDrivePhotos = async () => {
        // Progress is read from the count of Drive links still waiting, which
        // every server worker sees alike (the download itself runs on one).
        const pending = () => fetch('/api/players/fetch_photos').then(r => r.json()).then(d => d.pending).catch(() => null);
        const before = await pending();
        if (before === null) { alert('Could not reach the server.'); return; }
        if (!before) { alert('No Google Drive photo links are waiting to download.'); return; }
        await fetch('/api/players/fetch_photos', { method: 'POST' }).catch(() => {});
        let left = before, still = 0;
        for (let i = 0; i < 150 && left > 0 && still < 15; i++) {     // stop after 30s without progress
            await new Promise(r => setTimeout(r, 2000));
            const now = await pending();
            if (now === null) continue;
            still = now < left ? 0 : still + 1;
            left = now;
        }
        await loadData();
        alert(left > 0
            ? `${before - left} photos saved, ${left} could not be downloaded.\n\nGoogle asks for a sign-in on those files. In Google Drive, open the folder holding the form's photo uploads, choose Share, set General access to "Anyone with the link — Viewer", then run this again.`
            : `${before} photos saved.`);
    };

    const endAuction = async () => {
        const ok = confirm(['End this auction?', '',
            'The report unlocks straight after, and nothing can be sold or edited until you reopen it.', '',
            'All data is kept for 10 days.'].join('\n'));
        if(!ok) return;
        const res = await fetch('/api/auction/end', {method:'POST'});
        const d = await res.json();
        if(d.success){
            await refreshAuctionInfo();
            alert(['Auction ended. The report is ready.', '',
                'Data is kept until ' + (d.purge_after||'').slice(0,10) + '.'].join('\n'));
        } else alert(d.message || d.error || 'Could not end the auction.');
    };

    const reopenAuction = async () => {
        const res = await fetch('/api/auction/reopen', {method:'POST'});
        const d = await res.json();
        if(d.success) { await refreshAuctionInfo(); alert('Auction reopened. You can sell and edit again.'); }
        else alert(d.message || d.error || 'Could not reopen the auction.');
    };

    const switchAuction = () => { setAuctionInfo(null); setView('chooser'); };

    // Bid steps follow the player's category and grow with the bid
    // (static/bidding.js). n > 0 raises n steps, n < 0 lowers.
    const bidRule = BidRules.ruleFor(BidRules.parse(config), currentPlayer && currentPlayer.category);
    const bidSteps = (bid, n) => {
        let b = bid;
        for (let i = 0; i < Math.abs(n); i++) b = n > 0 ? BidRules.up(bidRule, b) : BidRules.down(bidRule, b);
        return b;
    };
    const stepLabel = n => (n > 0 ? '+' : '−') + fmtL(Math.abs(bidSteps(currentBid, n) - currentBid)).replace('₹', '');
    const [pricingDraft, setPricingDraft] = useState(null);   // Prices & Bidding modal
    const savePricing = async () => {
        const r = await fetch('/api/pricing', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pricing: pricingForSave(pricingDraft, categoryList) }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { alert(d.error || 'Could not save prices'); return; }
        setPricingDraft(null); loadData();
    };

    const saveAuctionState = (player, bid) => {
        if(player) {
            fetch('/api/auction/state', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    current_player: player.name,
                    // The id tells two players with the same name apart.
                    current_player_id: player.id != null ? String(player.id) : '',
                    current_bid: bid || 0,
                    category: player.category || '',
                    base_price: player.base_price || 0,
                    photo_url: player.photo_url || ''
                })
            });
        } else {
            fetch('/api/auction/state', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ current_player: '', current_player_id: '', current_bid: 0, category: '', base_price: 0, photo_url: '' })
            });
        }
    };

    const saveStageSettings = (sport, mode, template) => {
        fetch('/api/auction/state', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ auction_sport: sport, auction_template_mode: mode, auction_template: template })
        });
    };

    // CRUD
    const [newTeam,setNewTeam]=useState({name:'',total_budget:''});
    const [newPlayer,setNewPlayer]=useState({name:'',category:'',base_price:''});
    const [teamBusy,setTeamBusy]=useState(false);
    const uploadTeamLogo = async (id, file) => {
        const fd = new FormData(); fd.append('logo', file);
        try { await fetch('/api/teams/logo/'+id,{method:'POST',body:fd}); } catch(e) { /* the team exists; the logo can be added again */ }
    };
    // Picking a logo stages the file with a local preview; it uploads on submit.
    const stageLogo = (setter, file) => { if(file) setter(s=>({...s, logoFile:file, logoPreview:URL.createObjectURL(file)})); };
    const addTeam = async e => {
        e.preventDefault();
        if (teamBusy) return;   // a second click while saving would create the team twice
        setTeamBusy(true);
        try {
            const r = await fetch('/api/teams',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:newTeam.name,total_budget:parseFloat(newTeam.total_budget),color:TEAM_COLORS[teams.length%TEAM_COLORS.length]})}).then(r=>r.json());
            if (r.error) { alert(r.error); return; }
            if (r.existing) alert('A team named "'+newTeam.name.trim()+'" already exists.');
            else if (r.id && newTeam.logoFile) await uploadTeamLogo(r.id, newTeam.logoFile);
            setNewTeam({name:'',total_budget:''}); setShowAddTeamModal(false); loadData();
        } finally { setTeamBusy(false); }
    };
    const updateTeam = async e => {
        e.preventDefault();
        if (teamBusy) return;
        setTeamBusy(true);
        try {
            const r = await fetch('/api/teams/edit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:editTeam.id,name:editTeam.name,total_budget:parseFloat(editTeam.total_budget),color:editTeam.color})});
            if (!r.ok) { const d = await r.json().catch(()=>({})); alert(d.message || d.error || 'Could not save the team.'); return; }
            if (editTeam.logoFile) await uploadTeamLogo(editTeam.id, editTeam.logoFile);
            setEditTeam(null); loadData();
        } finally { setTeamBusy(false); }
    };
    const TeamLogoPicker = ({ team, setTeam }) => (
        <label className="flex items-center gap-3 cursor-pointer bg-slate-950 border border-dashed border-slate-700 hover:border-blue-400 rounded-xl p-2.5 transition">
            <span className="w-12 h-12 rounded-xl bg-slate-800 flex items-center justify-center overflow-hidden shrink-0 text-slate-500">
                {(team.logoPreview || team.logo_url) ? <img src={team.logoPreview || team.logo_url} className="w-full h-full object-contain" /> : <i className="fa-solid fa-image"></i>}
            </span>
            <span className="text-xs font-bold text-slate-300">{(team.logoPreview || team.logo_url) ? 'Change team logo' : 'Upload team logo (optional)'}</span>
            <input type="file" accept="image/*" className="hidden" onChange={e=>stageLogo(setTeam, e.target.files[0])} />
        </label>
    );
    const addPlayer = async e => { e.preventDefault(); await fetch('/api/players',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:newPlayer.name,category:newPlayer.category,base_price:newPlayer.base_price===''?'':parseFloat(newPlayer.base_price)})}); setNewPlayer({name:'',category:'',base_price:''}); loadData(); };
    const updatePlayer = async e => { e.preventDefault(); await fetch('/api/players/edit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:editPlayer.id,name:editPlayer.name,category:editPlayer.category,base_price:parseFloat(editPlayer.base_price||0)})}); setEditPlayer(null); loadData(); };
    // Allot a retained player to a team at a price the admin sets (zero allowed),
    // or return an allotted player to the pool. Purses rebalance server-side.
    const openPlayer = p => setEditPlayer({...p, allotTeam: p.status==='sold' ? String(p.team_id||'') : '', allotPrice: p.status==='sold' ? String(p.sold_price ?? 0) : String(p.base_price ?? 0), allotRole: p.team_role || ''});
    const allotPlayer = async release => {
        const p = editPlayer;
        if (!release && !p.allotTeam) { alert('Choose a team'); return; }
        const price = parseFloat(p.allotPrice);
        if (!release && (isNaN(price) || price < 0)) { alert('Enter a price of 0 or more'); return; }
        const r = await fetch('/api/players/edit_sale',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
            player_id:p.id, name:p.name, category:p.category, base_price:parseFloat(p.base_price||0),
            status: release ? 'unsold' : 'sold', team_id: release ? null : p.allotTeam, sold_price: release ? null : price,
            team_role: release ? '' : (p.allotRole||'').trim() })});
        const d = await r.json().catch(()=>({}));
        if (!r.ok) { alert(d.error||'Could not allot player'); return; }
        setEditPlayer(null); loadData();
    };
    const uploadPhoto = async (pid,file) => { const fd=new FormData();fd.append('photo',file); await fetch(`/api/players/photo/${pid}`,{method:'POST',body:fd}); loadData(); };
    const deletePlayer = async (p) => {
        if (p.status==='sold') { alert('Player is sold. Unsell them first (Undo the sale), then delete.'); return; }
        if (!confirm(`Remove "${p.name}" from the player pool? This cannot be undone.`)) return;
        const r = await fetch(`/api/players/${p.id}`,{method:'DELETE'});
        if (!r.ok) { const d=await r.json().catch(()=>({})); alert(d.error||'Delete failed'); return; }
        loadData();
    };
    // Columns the current pool can be divided by (from each player's stored
    // sheet attributes), mirroring the setup wizard's split picker.
    const poolSplitCandidates = splitColumnCandidates(players);
    const runReanalyze = async () => {
        setReAnalyze(s=>({...s,loading:true}));
        const r = await fetch('/api/players/analyze',{method:'POST',headers:{'Content-Type':'application/json'},
            body: JSON.stringify({num_teams: teams.length||2, num_splits: reAnalyze.numSplits, base_price: parseFloat(config.common_base_price||10), split_by: reAnalyze.splitCols})}).then(r=>r.json()).catch(()=>null);
        if (!r || !r.success) { alert((r&&r.error)||'Analysis failed'); setReAnalyze(s=>({...s,loading:false})); return; }
        const cats = r.suggestions.map(s=>({category:s.category, per_team_min:s.per_team_min, per_team_max:s.per_team_max||99, count:s.count}));
        setReAnalyze(s=>({...s,loading:false,result:r,cats}));
        loadData();  // labels are applied server-side; refresh the pool
    };
    const applyReanalyze = async () => {
        const cats = reAnalyze.cats; if (!cats) return;
        const total = cats.reduce((a,c)=>a+(c.count||0),0);
        const target = (teams.length? Math.ceil(total/teams.length) : total);
        setReAnalyze(s=>({...s,saving:true}));
        await fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},
            body: JSON.stringify({config:{min_players_per_team:String(target)},
                category_rules: cats.map(c=>({category:c.category, base_price: parseFloat(config.common_base_price||10), min_per_team: parseInt(c.per_team_min)||0, max_per_team: parseInt(c.per_team_max)||99}))})});
        setReAnalyze(null); loadData();
    };
    // Go Live: optionally flag the welcome intro (both screens read it via
    // polling), then open the cinematic stage. Resuming mid-auction skips it.
    const goLive = async (withIntro) => {
        SFX.click();
        if (withIntro) {
            try {
                await fetch('/api/auction/state', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ show_intro: '1' })
                });
            } catch (e) { /* non-fatal — stage still opens */ }
        }
        window.open('/cricket_auction?admin=1', '_blank');
    };
    const handleCSV = async e => { const file=e.target.files[0]; if(!file)return; const fd=new FormData();fd.append('file',file); const r=await fetch('/api/players/import',{method:'POST',body:fd}); const d=await r.json(); if(d.success){alert(`✅ Imported ${d.count} players!`);loadData();}else alert(d.error||'Failed'); e.target.value=null; };

    // Keyboard Shortcuts
    useEffect(()=>{
        const h=e=>{
            if(view!=='auction'||!currentPlayer||showWheel) return;
            if(e.key==='ArrowUp'){e.preventDefault();setCurrentBid(p=>bidSteps(p,1));SFX.bid();setBidAnim(true);setTimeout(()=>setBidAnim(false),200);}
            else if(e.key==='ArrowDown'){e.preventDefault();setCurrentBid(p=>bidSteps(p,-1));SFX.bid();}
        };
        window.addEventListener('keydown',h); return()=>window.removeEventListener('keydown',h);
    },[view,currentPlayer,showWheel,config]);

    // Auction actions
    
    const startBargainBin = oneAtATime('bargain', async () => {
        if(!confirm('🚨 WARNING: This will take ALL unsold players, slash their base price by 50%, and restock them into the auction pool! Proceed?')) return;
        try {
            const r = await fetch('/api/action/bargain_bin', { method: 'POST' });
            const d = await r.json();
            if(d.success) {
                alert(`🔥 Bargain Bin Round Started! ${d.count} players restocked at 50% price.`);
                loadData();
            } else {
                alert(d.error || 'Failed');
            }
        } catch(e) { alert(e); }
    });

    
    const resumeLiveAuction = () => {
        if (!savedAuctionState || !savedAuctionState.current_player) return;
        const p = players.find(x => String(x.id) === String(savedAuctionState.current_player_id))
            || players.find(x => x.name === savedAuctionState.current_player);
        if (p) {
            setCurrentPlayer({...p, ...savedAuctionState});
            setCurrentBid(parseFloat(savedAuctionState.current_bid) || p.base_price || 0);
            setView('auction');
        } else {
            alert("Player not found in pool. They might have been deleted or reset.");
        }
    };

    const chooseDrawCategory = cat => {
        setDrawCategory(cat || '');
        fetch('/api/auction/state', {method:'POST', headers:{'Content-Type':'application/json'},
            body: JSON.stringify({draw_category: cat || ''})}).catch(()=>{});
    };

    // The players the next draw picks from; moves on to the next category
    // once the chosen one has run out.
    const drawPool = () => {
        const r = window.DrawOrder.pool(players, catRules, drawCategory);
        if (drawCategory && r.category && r.category !== drawCategory) chooseDrawCategory(r.category);
        return r.players;
    };

    const openPlayerSpin = () => { drawPool(); setWheelMode('player'); setShowWheel(true); };

    const drawRandom = () => {
        const unsold=drawPool();
        if(!unsold.length){alert('No players left in pool!');return;}
        const pick=unsold[Math.floor(Math.random()*unsold.length)];
        setCurrentPlayer(pick);
        setCurrentBid(pick.base_price || 0);
        setView('auction');
        if (!quickMode) {
            setRevealPhase(0);
            SFX.reveal();
            // Staggered reveal sequence
            setTimeout(() => setRevealPhase(1), 500); // Category
            setTimeout(() => setRevealPhase(2), 1200); // Attributes
            setTimeout(() => setRevealPhase(3), 2000); // Photo
            setTimeout(() => setRevealPhase(4), 2800); // Name
            setTimeout(() => { setRevealPhase(5); SFX.draw(); }, 3500); // Base price & controls
            setTimeout(() => setRevealPhase(6), 3600); // Done
        } else {
            setRevealPhase(6);
            SFX.draw();
        }
        saveAuctionState(pick, pick.base_price||0);
        speakCommentary(`Now up for auction: ${pick.name}, ${pick.category || 'player'}, base price ${pick.base_price || 0} Lakhs`, voiceEnabled);
    };

    const handleSpinSelect = item => {
        if(wheelMode==='player'){
            setCurrentPlayer(item);
            setCurrentBid(item.base_price || 0);
            setShowWheel(false);
            setView('auction');
            if (!quickMode) {
                setRevealPhase(0);
                SFX.reveal();
                setTimeout(() => setRevealPhase(1), 500);
                setTimeout(() => setRevealPhase(2), 1200);
                setTimeout(() => setRevealPhase(3), 2000);
                setTimeout(() => setRevealPhase(4), 2800);
                setTimeout(() => { setRevealPhase(5); SFX.draw(); }, 3500);
                setTimeout(() => setRevealPhase(6), 3600);
            } else {
                setRevealPhase(6);
                SFX.draw();
            }
            saveAuctionState(item, item.base_price||0);
            speakCommentary(`Now up for auction: ${item.name}, ${item.category || 'player'}, base price ${item.base_price || 0} Lakhs`, voiceEnabled);
        } else {
            handleSold(item.id,currentPlayer.base_price); setShowWheel(false);
        }
    };

    
    const handlePass = oneAtATime('pass', async () => {
        const res = await fetch('/api/action/pass', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({player_id: currentPlayer.id})});
        if (!res.ok) {
            const j = await res.json().catch(()=>({}));
            alert('Pass failed: ' + (j.message || j.error || ('HTTP ' + res.status)));
            return;
        }
        SFX.sold(); // reusing sold sound for now or maybe undo
        saveAuctionState(null, 0);
        await loadData();
        setCurrentPlayer(null);
    });

    // Auction a passed player again, at half price or at full price (their
    // category's base price; the server works it out and returns it).
    const handleRevive = async (player, halfPrice) => {
        const r = await fetch('/api/action/revive', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({player_id: player.id, half_price: !!halfPrice})});
        const d = await r.json().catch(()=>({}));
        if(!r.ok) { alert(d.error || 'Could not bring the player back.'); return; }
        await loadData();
        // Automatically put them on the block
        const base = d.players && d.players[0] ? d.players[0].base_price : player.base_price;
        const updatedPlayer = { ...player, base_price: base, status: 'unsold' };
        setCurrentPlayer(updatedPlayer);
        setCurrentBid(updatedPlayer.base_price || 0);
        setView('auction');
        saveAuctionState(updatedPlayer, updatedPlayer.base_price || 0);
    };

    // Every passed player back into the pool at full price, to come up in
    // the draws again.
    const reviveAllPassed = async () => {
        const n = players.filter(p => p.status === 'passed').length;
        if(!n) { alert('No passed players to bring back.'); return; }
        if(!confirm(`Bring all ${n} passed player(s) back into the pool at full base price?`)) return;
        const r = await fetch('/api/action/revive', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({all_passed: true})});
        const d = await r.json().catch(()=>({}));
        if(!r.ok) { alert(d.error || 'Could not bring the players back.'); return; }
        await loadData();
        alert(`${d.count} player(s) are back in the pool. To draw them now, choose their category in "Draw from", or use Pick Player.`);
    };

    const handleReviveSpin = async (player) => {
        // Just put them on block and open spin wheel
        const updatedPlayer = { ...player, status: 'unsold' };
        setCurrentPlayer(updatedPlayer);
        setCurrentBid(updatedPlayer.base_price || 0);
        setWheelMode('team');
        setShowWheel(true);
        saveAuctionState(updatedPlayer, updatedPlayer.base_price || 0);
    };

    const handleSold = oneAtATime('sell', async (teamId, price = currentBid) => {
        const chosenTeam = teams.find(t => t.id == teamId);
        if(!chosenTeam) { alert('Please select a franchise!'); return; }

        // Hard block: cannot exceed the team's max allowed bid (purse minus reserve
        // for remaining required squad slots). This is enforced on the server too.
        const maxBid = chosenTeam.max_allowed_bid != null ? chosenTeam.max_allowed_bid : chosenTeam.remaining_budget;
        if(price > maxBid) {
            const reserved = chosenTeam.reserved_purse || 0;
            alert(`🚫 CANNOT SELL\n\n${fmtL(price)} is above ${chosenTeam.name}'s max allowed bid of ${fmtL(maxBid)}.` +
                (reserved > 0
                    ? `\n\nThey still need to fill ${chosenTeam.reserved_spots} more required slot(s) and must keep ${fmtL(reserved)} reserved for them at base price.`
                    : `\n\nThat is more than their remaining purse.`));
            return;
        }

        // Category maximum: the server refuses the sale unless the
        // auctioneer confirms it here (the hammer may already have fallen).
        const rule = catRules.find(r => r.category === currentPlayer.category);
        const currentCatCount = (chosenTeam.players || []).filter(p => p.category === currentPlayer.category).length;
        let override = false;
        if(rule && currentCatCount >= rule.max_per_team) {
            if(!confirm(`⚠️ WARNING: ${chosenTeam.name} has already reached the max limit of ${rule.max_per_team} for ${currentPlayer.category}! Proceed anyway?`)) {
                return;
            }
            override = true;
        }

        const sell = (extra) => fetch('/api/sell_player',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({player_id:currentPlayer.id,team_id:parseInt(teamId),sold_price:price,override_category_max:override,...extra})});
        let res = await sell({});
        let json = await res.json().catch(()=>({}));
        if (res.status === 409 && json.error === 'category_full' && confirm(`${json.message}\n\nRecord the sale anyway?`)) {
            res = await sell({ override_category_max: true });
            json = await res.json().catch(()=>({}));
        }
        if(!res.ok || json.error){
            alert('🚫 Sale rejected: ' + (json.message || json.error || 'Unknown error'));
            await loadData();
            return;
        }
        // Only celebrate once the server has actually recorded the sale
        SFX.sold(); setShowConfetti(true); setTimeout(()=>setShowConfetti(false),2500);
        speakCommentary(`Sold! ${currentPlayer.name} goes to ${chosenTeam.name} for ${price} Lakhs!`, voiceEnabled);
        saveAuctionState(null, 0);
        await loadData(); setCurrentPlayer(null);
    });

    const undoLast = oneAtATime('undo', async () => { SFX.undo(); const r=await fetch('/api/undo',{method:'POST'}); const d=await r.json(); if(d.success){alert(`↩️ Undid: ${d.player_name}`);loadData();}else alert(d.error||'Nothing to undo'); });
    
    const wipeAllAndRestart = async () => {
        const pwd = prompt('⚠️ START NEW AUCTION\n\nThis will permanently wipe ALL players, teams, and settings.\n\nEnter the wipe password (or your own login password) to confirm:');
        if(pwd === null) return;
        const res = await fetch('/api/setup/restart',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({wipe_all:true, password:pwd})});
        const json = await res.json();
        if(!res.ok || json.error){ alert('Incorrect password. Wipe cancelled.'); return; }
        // Reset local state and go straight to the setup wizard (no reliance on reload/detection)
        setTeams([]); setPlayers([]); setStats({}); setConfig({}); setCatRules([]);
        setCurrentPlayer(null); setSavedAuctionState(null); setCurrentBid(0);
        setView('wizard');
    };

    const resetAuction = async () => {
        const pwd = prompt('⚠️ RESET ALL SALES\n\nEvery sale is undone, every purse refilled, and every player goes back to the pool.\n\nEnter the wipe password (or your own login password) to confirm:');
        if (pwd === null) return;
        const r = await fetch('/api/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pwd }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { alert(d.message || d.error || 'Not reset'); return; }
        await loadData(); setCurrentPlayer(null);
    };

    useEffect(()=>{
        if(currentPlayer && view==='auction'){
            saveAuctionState(currentPlayer, currentBid);
        }
    },[currentBid]);

    const unsoldPlayers = players.filter(p=>p.status==='unsold');
    const soldPlayers = players.filter(p=>p.status==='sold');
    const categoryList = catRules.map(r=>r.category);
    const drawNow = window.DrawOrder.pool(players, catRules, drawCategory);
    const drawCats = window.DrawOrder.categories(players, catRules);
    const wheelItems = wheelMode==='player' ? drawNow.players : teams;
    const wheelTitle = wheelMode==='player' ? '🎯 Draw ' + (drawNow.category || 'Player') : '🎰 Pick Team';

    if(view==='loading') return <div className="min-h-screen bg-slate-950 flex items-center justify-center"><div className="text-center"><div className="text-5xl mb-3 animate-bounce">🏏</div><p className="fredoka text-xl text-slate-400">Loading auction system...</p></div></div>;
    if(view==='chooser') return <AuctionChooser onOpen={enterAuction} />;
    if(view==='wizard') return <SetupWizard auctionInfo={auctionInfo} onComplete={()=>{refreshAuctionInfo();loadData();setView('dashboard');}} />;

    // ═══════════════════════════════════════════════
    // DASHBOARD (Dark Themed)
    // ═══════════════════════════════════════════════
    if(view==='dashboard'){
        const tabPlayers = playerFilter==='all'?players:playerFilter==='sold'?soldPlayers:playerFilter==='unsold'?unsoldPlayers:playerFilter==='passed'?players.filter(p=>p.status==='passed'):players.filter(p=>p.category===playerFilter);
        // Search matches name, category, team, team role and any sheet detail
        // (phone, company, role...). Every word typed must match somewhere.
        const searchWords = playerSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
        const filteredPlayers = !searchWords.length ? tabPlayers : tabPlayers.filter(p => {
            const text = [p.name, p.category, p.team_name, p.team_role, ...Object.values(p.attributes || {})]
                .filter(v => v != null).join(' ').toLowerCase();
            return searchWords.every(w => text.includes(w));
        });
        const categoriesStats = stats?.categories || [];
        const totalSpent = stats?.total_spent || 0;
        // Ended: read-only until reopened, and the report is open.
        const ended = auctionInfo?.status === 'ended' || auctionInfo?.status === 'purged';
        // The template the stage shows: the chosen one if it belongs to this
        // sport, otherwise the sport's first (as the stage itself resolves it).
        const tplOptions = SPORT_TEMPLATE_OPTIONS[auctionSport] || SPORT_TEMPLATE_OPTIONS.cricket;
        const shownTemplate = tplOptions.find(t => t.id === fixedTemplate) || tplOptions[0];
        const keptDays = daysLeft(auctionInfo?.purge_after);

        return <div className="min-h-screen bg-gradient-to-br from-[#090d16] via-[#0f172a] to-[#090d16] text-white">
            <Confetti show={showConfetti} />
            {showPresetsModal && <PresetsModal
                onLoadPreset={async(id)=>{
                    const r=await fetch('/api/presets/load',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({preset_id:id})});
                    const d=await r.json();
                    if(d.success){await loadData();alert(`✅ Loaded "${id}" preset — ${d.count||''} players!`);}
                    else alert(d.error||'Failed to load preset');
                }}
                onClose={()=>setShowPresetsModal(false)}
            />}
            {showWheel && <SpinWheel items={wheelItems} title={wheelTitle} onSelect={handleSpinSelect} onClose={()=>setShowWheel(false)} />}
            {showTeamRoster && <TeamRosterModal team={teams.find(t=>t.id===showTeamRoster.id)||showTeamRoster} teams={teams} onChanged={loadData} onClose={()=>setShowTeamRoster(null)} />}
            {showShareModal && <ShareModal teams={teams} onClose={()=>setShowShareModal(false)} />}
            {showTradeModal && <TradeModal teams={teams} onDone={loadData} onClose={()=>setShowTradeModal(false)} />}
            {showHelp && <HelpModal onClose={()=>setShowHelp(false)} />}

            {storage && (storage.problem || storage.missing_files > 0 || storage.server_only_files > 0) && (
                <div className="bg-red-600/90 text-white px-6 py-3 text-sm font-bold flex items-start gap-3">
                    <i className="fa-solid fa-triangle-exclamation mt-0.5"></i>
                    <div className="space-y-1">
                        {storage.problem && <p>{storage.problem}</p>}
                        {storage.server_only_files > 0 && <p>{storage.server_only_files} photo(s) or logo(s) are only on the server, not yet in Supabase. They are copied as soon as Supabase accepts them.</p>}
                        {storage.missing_files > 0 && <p>{storage.missing_files} photo(s) or logo(s) are in neither copy. Drive photos come back with More → Re-sync from Sheet; logos must be uploaded again.</p>}
                    </div>
                </div>
            )}

            {/* ── Header ── */}
            <div className="bg-slate-900/90 backdrop-blur-md border-b border-slate-800/80 sticky top-0 z-30 shadow-lg">
                <div className="max-w-[1600px] mx-auto px-6 py-3 flex justify-between items-center gap-4">
                    {/* Left: Brand */}
                    <div className="flex items-center gap-3 shrink-0">
                        {config.org_logo
                            ? <img src={config.org_logo} alt="" className="w-9 h-9 rounded-xl object-contain bg-white/5 p-0.5" />
                            : <div className="w-9 h-9 bg-gradient-to-br from-amber-500 to-orange-600 rounded-xl flex items-center justify-center text-base shadow-lg shadow-amber-500/20">🔨</div>}
                        <div>
                            {config.organisation_name && <div className="text-[0.6rem] text-amber-400 font-extrabold uppercase tracking-widest leading-none mb-0.5">{config.organisation_name}</div>}
                            <h1 className="fredoka text-lg font-bold text-white leading-none">{config.event_name||'Auction'}</h1>
                            <span className="text-[0.6rem] text-purple-400 font-extrabold uppercase tracking-widest">👑 Admin</span>
                        </div>
                    </div>

                    {/* Center: Quick stats */}
                    <div className="hidden md:flex items-center gap-1 bg-slate-950/60 border border-slate-800 rounded-2xl px-4 py-1.5 text-xs font-bold text-slate-400 gap-4">
                        <span><span className="text-white">{stats?.total_players||0}</span> players</span>
                        <span className="text-slate-700">•</span>
                        <span><span className="text-green-400">{stats?.sold||0}</span> sold</span>
                        <span className="text-slate-700">•</span>
                        <span><span className="text-amber-400">{fmtL(totalSpent)}</span> spent</span>
                        <span className="text-slate-700">•</span>
                        <span><span className="text-blue-400">{stats?.unsold||0}</span> remaining</span>
                    </div>

                    {/* Right: Actions */}
                    <div className="flex items-center gap-2 shrink-0">
                        {/* Public Screen */}
                        <button onClick={()=>window.open(eventUrl('/live'),'_blank')} title="Open Projector / Public Screen"
                            className="w-9 h-9 rounded-xl border border-slate-700 bg-slate-800 text-blue-300 hover:text-white hover:bg-blue-500/20 hover:border-blue-500/40 flex items-center justify-center transition">
                            <i className="fa-solid fa-tv text-sm"></i>
                        </button>

                        {/* Cinematic Stage — admin auction control view */}
                        <button onClick={()=>window.open('/cricket_auction?admin=1','_blank')} title="Open Cinematic Stage — Admin Auction View"
                            className="w-9 h-9 rounded-xl border border-amber-500/50 bg-amber-500/15 text-amber-300 hover:text-white hover:bg-amber-500/30 hover:border-amber-500/70 flex items-center justify-center transition">
                            <i className="fa-solid fa-clapperboard text-sm"></i>
                        </button>

                        {/* Undo */}
                        <button onClick={undoLast}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-700 bg-slate-800 text-slate-300 hover:text-yellow-400 hover:border-yellow-500/40 hover:bg-yellow-500/10 font-bold text-xs transition">
                            <i className="fa-solid fa-rotate-left"></i> Undo
                        </button>

                        {/* More dropdown */}
                        <MoreMenu items={[
                            {icon:'fa-gamepad', label:'Open Control Page', onClick:()=>window.open('/control','_blank')},
                            {divider:true},
                            {icon:'fa-dharmachakra', label:'Spin Draw', onClick:openPlayerSpin},
                            {icon:'fa-shuffle', label:'Random Draw', onClick:drawRandom},
                            {divider:true},
                            {icon:'fa-tags', label:'Bargain Bin Round', onClick:startBargainBin},
                            {icon:'fa-rotate-left', label:'Bring Back Passed Players', onClick:reviveAllPassed},
                            {icon:'fa-right-left', label:'Trade Players', onClick:()=>setShowTradeModal(true)},
                            {icon:'fa-share-nodes', label:'Share Links', onClick:()=>setShowShareModal(true)},
                            {icon:'fa-circle-question', label:'Help & Training Video', onClick:()=>setShowHelp(true)},
                            {icon:'fa-rotate', label:'Re-sync from Sheet', onClick:resyncSheet},
                            {icon:'fa-images', label:'Fetch Photos from Drive', onClick:fetchDrivePhotos},
                            {divider:true},
                            ...(ended
                                ? [{icon:'fa-rotate-left', label:'Reopen Auction', onClick:reopenAuction}]
                                : [{icon:'fa-flag-checkered', label:'End Auction', onClick:endAuction}]),
                            {icon:'fa-print',
                             label: ended ? 'Print Report' : 'Print Report (ends auction first)',
                             onClick:()=>{
                                 if(ended) window.open('/report','_blank');
                                 else alert('Click "End Auction" first. The report is a record of a finished auction, so it stays locked until then.');
                             }},
                            {divider:true},
                            {icon:'fa-rotate-left', label:'Reset All Sales', danger:true, onClick:resetAuction},
                            {icon:'fa-power-off', label:'Start Over (Wipe All)', danger:true, onClick:wipeAllAndRestart},
                            ...(['admin', 'partner', 'client'].includes(myRole) ? [{icon:'fa-arrow-left-long', label:'Switch Auction', onClick:switchAuction}] : []),
                            {icon:'fa-right-from-bracket', label:'Logout', danger:true, onClick:()=>window.location.href='/logout'},
                        ]} />

                        {/* Primary CTA: the report once ended, else the stage */}
                        {ended ? (
                            <button onClick={()=>window.open('/report','_blank')}
                                className="bg-gradient-to-r from-blue-500 to-indigo-600 hover:from-blue-400 hover:to-indigo-500 text-white font-extrabold text-xs px-5 py-2 rounded-xl hover:scale-105 transition shadow-lg shadow-blue-500/20 flex items-center gap-1.5 uppercase tracking-wide">
                                <i className="fa-solid fa-file-lines"></i> Report
                            </button>
                        ) : savedAuctionState?.current_player ? (
                            <button onClick={()=>goLive(false)}
                                className="bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-400 hover:to-orange-500 text-black font-extrabold text-xs px-4 py-2 rounded-xl hover:scale-105 transition shadow-lg shadow-amber-500/20 flex items-center gap-1.5 uppercase tracking-wide">
                                <i className="fa-solid fa-clapperboard"></i> Resume
                            </button>
                        ) : (
                            <button onClick={()=>goLive(true)}
                                className="bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-400 hover:to-emerald-500 text-white font-extrabold text-xs px-5 py-2 rounded-xl hover:scale-105 transition shadow-lg shadow-green-500/20 flex items-center gap-1.5 uppercase tracking-wide">
                                <i className="fa-solid fa-clapperboard"></i> Go Live
                            </button>
                        )}
                    </div>
                </div>

                {/* Tab bar */}
                <div className="max-w-[1600px] mx-auto px-6 flex gap-0.5 border-t border-slate-800/60">
                    {[{id:'overview', label:'Overview', icon:'fa-chart-pie'}, {id:'pool', label:'Player Pool', icon:'fa-users'}].map(tab => (
                        <button key={tab.id} onClick={()=>setDashTab(tab.id)}
                            className={`px-5 py-2.5 text-xs font-extrabold uppercase tracking-wider flex items-center gap-1.5 border-b-2 transition-all ${dashTab===tab.id
                                ?'border-amber-500 text-amber-400 bg-amber-500/5'
                                :'border-transparent text-slate-500 hover:text-slate-300 hover:bg-slate-800/40'}`}>
                            <i className={`fa-solid ${tab.icon}`}></i> {tab.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* ── Body ── */}
            <div className="max-w-[1600px] mx-auto px-6 py-6 space-y-6">

                {ended && <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-4 flex flex-wrap items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-300 flex items-center justify-center shrink-0"><i className="fa-solid fa-flag-checkered"></i></div>
                    <div className="flex-1 min-w-[16rem]">
                        <div className="font-extrabold text-white">This auction has ended. The report is ready.</div>
                        <div className="text-xs text-slate-400 font-bold mt-0.5">
                            {auctionInfo?.status === 'purged'
                                ? "Players' details and photos have been deleted; the report is kept."
                                : <>Nothing can be sold or changed until you reopen it. Players' details and photos are kept {keptDays != null ? <>for {plural(keptDays, 'more day')}, until {(auctionInfo?.purge_after || '').slice(0, 10)}</> : 'for 10 days'}: download what you need before then.</>}
                        </div>
                    </div>
                    <button onClick={()=>window.open('/report','_blank')} className="bg-emerald-500 hover:bg-emerald-400 text-black px-4 py-2 rounded-xl text-sm font-extrabold transition"><i className="fa-solid fa-file-lines mr-2"></i>Open Report</button>
                    <button onClick={reopenAuction} className="bg-slate-800 hover:bg-slate-700 text-slate-300 px-4 py-2 rounded-xl text-sm font-bold transition">Reopen</button>
                </div>}

                {/* ── OVERVIEW TAB ── */}
                {dashTab === 'overview' && <>
                    {/* Stats row */}
                    {stats && <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                        {[
                            {l:'Total Players', v:stats.total_players, icon:'fa-users', color:'text-blue-400', border:'border-blue-500/20', bg:'bg-blue-500/5'},
                            {l:'Sold', v:stats.sold, icon:'fa-gavel', color:'text-green-400', border:'border-green-500/20', bg:'bg-green-500/5'},
                            {l:'Remaining', v:stats.unsold, icon:'fa-hourglass-half', color:'text-amber-400', border:'border-amber-500/20', bg:'bg-amber-500/5'},
                            {l:'Total Spent', v:`${fmtL(stats.total_spent)}`, icon:'fa-indian-rupee-sign', color:'text-purple-400', border:'border-purple-500/20', bg:'bg-purple-500/5'},
                        ].map((s,i)=><div key={i} className={`${s.bg} rounded-2xl p-4 border ${s.border} flex items-center gap-3 shadow-xl anim-slideUp`} style={{animationDelay:`${i*0.06}s`}}>
                            <div className="w-10 h-10 bg-slate-950 rounded-xl flex items-center justify-center border border-slate-800 shrink-0">
                                <i className={`fa-solid ${s.icon} ${s.color}`}></i>
                            </div>
                            <div>
                                <div className="text-[0.6rem] text-slate-400 font-extrabold uppercase tracking-widest">{s.l}</div>
                                <div className="fredoka text-2xl font-bold text-white">{s.v}</div>
                            </div>
                        </div>)}
                    </div>}

                    {/* Stage Setup */}
                    <div className="bg-slate-900/60 rounded-2xl border border-slate-800 shadow-xl p-4 space-y-3">
                        <h2 className="fredoka text-sm font-bold text-slate-300 flex items-center gap-2">
                            <i className="fa-solid fa-clapperboard text-amber-400"></i> Stage Setup
                            <span className="text-[0.55rem] font-bold text-slate-500 uppercase tracking-widest ml-1">Sport &amp; Template</span>
                        </h2>
                        <div className="flex flex-wrap gap-4 items-start">
                            {/* Sport selector */}
                            <div className="space-y-1.5">
                                <div className="text-[0.6rem] text-slate-400 font-extrabold uppercase tracking-widest">Sport</div>
                                <div className="flex gap-1.5 flex-wrap">
                                    {[
                                        {id:'cricket',icon:'🏏',label:'Cricket'},
                                        {id:'football',icon:'⚽',label:'Football'},
                                        {id:'badminton',icon:'🏸',label:'Badminton'},
                                        {id:'pickleball',icon:'🎾',label:'Pickleball'},
                                        {id:'tabletennis',icon:'🏓',label:'Table Tennis'},
                                        {id:'multi',icon:'🏆',label:'Multi'},
                                    ].map(s=>(
                                        <button key={s.id}
                                            onClick={()=>{
                                                const opts = SPORT_TEMPLATE_OPTIONS[s.id] || SPORT_TEMPLATE_OPTIONS.cricket;
                                                const defaultTpl = opts[0].id;
                                                setAuctionSport(s.id);
                                                setFixedTemplate(defaultTpl);
                                                saveStageSettings(s.id, templateMode, defaultTpl);
                                            }}
                                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border font-bold text-xs transition ${auctionSport===s.id?'bg-amber-500/20 border-amber-500/50 text-amber-300':'bg-slate-950 border-slate-700 text-slate-400 hover:text-white hover:border-slate-600'}`}>
                                            <span>{s.icon}</span> {s.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            {/* Template mode */}
                            <div className="space-y-1.5">
                                <div className="text-[0.6rem] text-slate-400 font-extrabold uppercase tracking-widest">Template Mode</div>
                                <div className="flex gap-1.5">
                                    {[
                                        {id:'fixed',icon:'fa-lock',label:'Fixed'},
                                        {id:'random',icon:'fa-shuffle',label:'Random'},
                                        {id:'sequential',icon:'fa-arrow-right-arrow-left',label:'Sequential'},
                                    ].map(m=>(
                                        <button key={m.id}
                                            onClick={()=>{ setTemplateMode(m.id); saveStageSettings(auctionSport, m.id, fixedTemplate); }}
                                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border font-bold text-xs transition ${templateMode===m.id?'bg-purple-500/20 border-purple-500/50 text-purple-300':'bg-slate-950 border-slate-700 text-slate-400 hover:text-white hover:border-slate-600'}`}>
                                            <i className={`fa-solid ${m.icon}`}></i> {m.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            {/* Fixed template picker — only shown in Fixed mode, sport-aware */}
                            {templateMode === 'fixed' && (
                                <div className="space-y-1.5">
                                    <div className="text-[0.6rem] text-slate-400 font-extrabold uppercase tracking-widest">Template</div>
                                    <div className="flex gap-1.5 flex-wrap">
                                        {tplOptions.map(t=>(
                                            <button key={t.id}
                                                onClick={()=>{ setFixedTemplate(t.id); saveStageSettings(auctionSport, templateMode, t.id); }}
                                                className={`px-3 py-1.5 rounded-xl border font-bold text-xs transition ${shownTemplate.id===t.id?'bg-blue-500/20 border-blue-500/50 text-blue-300':'bg-slate-950 border-slate-700 text-slate-400 hover:text-white hover:border-slate-600'}`}>
                                                {t.label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                        <p className="text-[0.55rem] text-slate-600 font-bold">
                            {templateMode==='random' ? 'Each new player gets a random template from the sport\'s pool — dramatic variety.' :
                             templateMode==='sequential' ? 'Templates rotate in order through the sport\'s pool on each new player.' :
                             `Every player uses the ${shownTemplate.label} template.`}
                            {' '} Changes are broadcast live to the Cinematic Stage.
                        </p>
                        {auctionSport==='multi' && (
                            <p className="text-[0.55rem] text-amber-500/80 font-bold flex items-center gap-1.5">
                                <i className="fa-solid fa-wand-magic-sparkles"></i>
                                Per-player sport: if your sheet has a “Preferred Sport” column, each player is shown on that sport’s own template &amp; backdrop (cricket, football, badminton, pickleball, table tennis). Others use the Multi look.
                            </p>
                        )}
                    </div>

                    {/* Franchises */}
                    <div>
                        <div className="flex justify-between items-center mb-3">
                            <h2 className="fredoka text-base font-bold text-slate-300 flex items-center gap-2">🛡️ Franchises</h2>
                            <button onClick={()=>setShowAddTeamModal(true)}
                                className="flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-xl bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/25 text-blue-300 transition">
                                <i className="fa-solid fa-plus"></i> Add Team
                            </button>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
                            {teams.map((t,i)=>{
                                const pct=Math.max(0,Math.min(100,(t.remaining_budget/t.total_budget)*100));
                                return <div key={t.id} onClick={()=>setShowTeamRoster(t)}
                                    className="bg-slate-900/80 rounded-2xl p-4 border border-slate-800 cursor-pointer hover:border-amber-500/30 hover:bg-slate-800/60 hover:-translate-y-0.5 transition-all group shadow-lg anim-slideUp"
                                    style={{animationDelay:`${i*0.04}s`}}>
                                    <div className="flex justify-between items-start gap-2 mb-3">
                                        <div className="flex items-center gap-2 min-w-0 flex-1">
                                            <div className="w-8 h-8 rounded-lg flex items-center justify-center text-white font-bold text-xs shadow-md shrink-0" style={{background:t.color||'#3b82f6'}}>
                                                {t.logo_url ? <img src={t.logo_url} className="w-6 h-6 object-contain" /> : t.name[0]}
                                            </div>
                                            <h3 className="font-extrabold text-white text-sm leading-tight line-clamp-2 break-words" title={t.name}>{t.name}</h3>
                                        </div>
                                        <button onClick={e=>{e.stopPropagation();setEditTeam(t);}} title="Edit team" className="shrink-0 opacity-50 group-hover:opacity-100 text-slate-400 hover:text-amber-400 transition p-1">
                                            <i className="fa-solid fa-pen text-xs"></i>
                                        </button>
                                    </div>
                                    <div className="bg-slate-800 rounded-full h-1.5 mb-2 overflow-hidden">
                                        <div className={`h-full rounded-full transition-all duration-700 ${pct>50?'bg-green-400':pct>20?'bg-yellow-400':'bg-red-400'}`} style={{width:`${pct}%`}}></div>
                                    </div>
                                    <div className="flex justify-between text-xs">
                                        <span className={`font-bold ${t.target_squad_size ? (t.player_count>=t.target_squad_size ? 'text-green-400' : 'text-slate-400') : 'text-slate-400'}`}>
                                            {t.player_count||0}{t.target_squad_size ? `/${t.target_squad_size}` : ''} players
                                        </span>
                                        <span className={`font-extrabold ${pct>20?'text-green-400':'text-red-400'}`}>{fmtL(t.remaining_budget)}</span>
                                    </div>
                                    {t.max_allowed_bid != null && <div className="flex justify-between text-[0.65rem] mt-1.5 pt-1.5 border-t border-slate-800">
                                        <span className="text-slate-500 font-bold uppercase tracking-wide">Max Bid</span>
                                        <span className="font-extrabold text-amber-400">{fmtL(t.max_allowed_bid)}{t.reserved_purse>0 && <span className="text-slate-600 font-semibold"> · {fmtL(t.reserved_purse)} held</span>}</span>
                                    </div>}
                                    {t.fulfillment && t.fulfillment.length>0 && <div className="flex flex-wrap gap-1 mt-2">
                                        {t.target_squad_size > 0 && <span className={`text-[0.5rem] font-bold px-1.5 py-0.5 rounded-full border ${t.player_count>=t.target_squad_size?'bg-green-500/20 text-green-400 border-green-500/30':'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'}`}>Squad:{t.player_count||0}/{t.target_squad_size}</span>}
                                        {t.fulfillment.map((f,fi)=><span key={fi} className={`text-[0.5rem] font-bold px-1.5 py-0.5 rounded-full ${f.met?'bg-green-500/20 text-green-400 border border-green-500/30':'bg-orange-500/20 text-orange-400 border border-orange-500/30'}`}>{f.category}:{f.have}/{f.min}</span>)}
                                    </div>}
                                </div>;
                            })}
                        </div>
                    </div>

                    {/* Category Breakdown — collapsible */}
                    {categoriesStats.length > 0 && <details className="bg-slate-900/60 rounded-2xl border border-slate-800 shadow-xl group">
                        <summary className="flex justify-between items-center p-4 cursor-pointer list-none select-none">
                            <span className="fredoka text-sm font-bold text-slate-300 flex items-center gap-2">
                                <i className="fa-solid fa-chart-pie text-purple-400"></i> Category Spending Breakdown
                            </span>
                            <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs text-slate-400 font-bold">{fmtL(totalSpent)} total</span>
                                <i className="fa-solid fa-chevron-down text-slate-500 group-open:rotate-180 transition-transform text-xs"></i>
                            </div>
                        </summary>
                        <div className="px-4 pb-4 grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3 border-t border-slate-800 pt-4">
                            {categoriesStats.map((c, i) => (
                                <div key={i} className="p-3 bg-slate-950 rounded-xl border border-slate-800 space-y-1.5">
                                    <div className="flex justify-between items-center">
                                        <span className="font-extrabold text-xs text-white truncate">{c.category}</span>
                                        <span className="text-[0.6rem] font-bold text-slate-400">{c.sold_count}/{c.total}</span>
                                    </div>
                                    <div className="fredoka text-base font-bold text-green-400">{fmtL(c.total_spent)}</div>
                                    <div className="bg-slate-800 rounded-full h-1 overflow-hidden">
                                        <div className="h-full bg-amber-500 rounded-full" style={{width:`${c.percent_of_total}%`}}></div>
                                    </div>
                                    <div className="text-[0.55rem] text-slate-400 font-bold">Avg {fmtL(c.avg_price)} • {c.percent_of_total}%</div>
                                </div>
                            ))}
                        </div>
                    </details>}
                </>}

                {/* ── PLAYER POOL TAB ── */}
                {dashTab === 'pool' && <div className="space-y-4">
                    <div className="flex flex-wrap justify-between items-center gap-3">
                        <h2 className="fredoka text-base font-bold text-slate-300 flex items-center gap-2">👥 Player Pool</h2>
                        <div className="flex items-center gap-2 flex-wrap">
                            <div className="flex gap-1 bg-slate-950 border border-slate-800 rounded-xl p-1">
                                {['all','unsold','passed','sold',...categoryList].map(f=><button key={f} onClick={()=>setPlayerFilter(f)}
                                    className={`px-2.5 py-1 rounded-lg text-[0.6rem] font-extrabold uppercase tracking-wider transition ${playerFilter===f?'bg-amber-500 text-black shadow':'text-slate-400 hover:text-white'}`}>{f}</button>)}
                            </div>
                            <button onClick={()=>setReAnalyze({splitCols:[],numSplits:3,result:null,cats:null,loading:false,saving:false})}
                                className="bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 px-3 py-1.5 rounded-xl hover:bg-emerald-500/25 font-bold text-xs transition flex items-center gap-1.5"
                                title="Recompute categories & team quotas from the current pool">
                                <i className="fa-solid fa-wand-magic-sparkles"></i>Re-run Analysis
                            </button>
                            <button onClick={()=>setPricingDraft(BidRules.parse(config))}
                                className="bg-yellow-500/15 text-yellow-300 border border-yellow-500/30 px-3 py-1.5 rounded-xl hover:bg-yellow-500/25 font-bold text-xs transition flex items-center gap-1.5">
                                <i className="fa-solid fa-indian-rupee-sign"></i>Prices & Bidding
                            </button>
                            <button onClick={()=>setShowPresetsModal(true)}
                                className="bg-amber-500/15 text-amber-300 border border-amber-500/30 px-3 py-1.5 rounded-xl hover:bg-amber-500/25 font-bold text-xs transition flex items-center gap-1.5">
                                <i className="fa-solid fa-bolt"></i>Presets
                            </button>
                            <label className="bg-purple-500/15 text-purple-300 border border-purple-500/30 px-3 py-1.5 rounded-xl cursor-pointer hover:bg-purple-500/25 font-bold text-xs transition flex items-center gap-1.5">
                                <i className="fa-solid fa-file-excel"></i>Upload Excel/CSV
                                <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleCSV} />
                            </label>
                        </div>
                    </div>

                    {/* Add player inline form */}
                    <form onSubmit={addPlayer} className="flex gap-2 bg-slate-900/80 rounded-2xl p-3 border border-slate-800">
                        <input required type="text" placeholder="Player name" className="bg-slate-950 border border-slate-700 text-white p-2.5 rounded-xl flex-1 text-xs font-bold focus:border-purple-500 outline-none" value={newPlayer.name} onChange={e=>setNewPlayer({...newPlayer,name:e.target.value})} />
                        <select className="bg-slate-950 border border-slate-700 text-white p-2.5 rounded-xl w-36 text-xs font-bold focus:border-purple-500 outline-none" value={newPlayer.category} onChange={e=>setNewPlayer({...newPlayer,category:e.target.value})}>
                            <option value="">Category</option>{categoryList.map(c=><option key={c}>{c}</option>)}
                        </select>
                        <input type="number" placeholder="Base (L)" className="bg-slate-950 border border-slate-700 text-white p-2.5 rounded-xl w-24 text-xs font-bold focus:border-purple-500 outline-none" value={newPlayer.base_price} onChange={e=>setNewPlayer({...newPlayer,base_price:e.target.value})} />
                        <button type="submit" className="bg-purple-600 hover:bg-purple-500 text-white px-5 rounded-xl font-bold text-xs transition">
                            <i className="fa-solid fa-user-plus"></i>
                        </button>
                    </form>

                    {/* Search */}
                    <div className="flex items-center gap-3">
                        <div className="relative flex-1">
                            <i className="fa-solid fa-magnifying-glass absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500 text-sm"></i>
                            <input type="search" value={playerSearch} onChange={e=>setPlayerSearch(e.target.value)}
                                placeholder="Search players by name, category, team, phone, company…"
                                className="w-full bg-slate-950 border border-slate-700 text-white pl-10 pr-9 py-2.5 rounded-xl text-sm font-bold focus:border-amber-500 outline-none" />
                            {playerSearch && <button type="button" onClick={()=>setPlayerSearch('')} title="Clear search"
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white"><i className="fa-solid fa-xmark"></i></button>}
                        </div>
                        <span className="text-xs font-bold text-slate-500 shrink-0">{filteredPlayers.length} of {tabPlayers.length}</span>
                    </div>
                    {searchWords.length > 0 && filteredPlayers.length === 0 && <div className="text-center py-8 text-slate-500 text-sm font-bold">No player matches “{playerSearch}”.</div>}

                    {/* Player grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 gap-2.5 max-h-[60vh] overflow-y-auto custom-scrollbar pr-1">
                        {filteredPlayers.map(p=><div key={p.id} className={`relative bg-slate-900/80 border rounded-xl p-2.5 flex items-center gap-2 hover:border-slate-700 transition group ${p.status==='sold'?'border-green-500/30 bg-green-500/5':'border-slate-800'}`}>
                            <div className="relative shrink-0">
                                <PlayerPhoto url={p.photo_url} name={p.name} size={36} />
                                <label className="absolute -bottom-0.5 -right-0.5 bg-slate-800 hover:bg-blue-500 w-4 h-4 rounded-full flex items-center justify-center cursor-pointer transition opacity-0 group-hover:opacity-100 border border-slate-600">
                                    <i className="fa-solid fa-camera text-[0.4rem] text-white"></i>
                                    <input type="file" accept="image/*" className="hidden" onChange={e=>{if(e.target.files[0])uploadPhoto(p.id,e.target.files[0]);}} />
                                </label>
                            </div>
                            <div className="flex-1 min-w-0 cursor-pointer" onClick={()=>openPlayer(p)} title="Open player profile">
                                <div className="font-extrabold text-white text-xs leading-tight line-clamp-2 break-words" title={p.name}>{p.name}</div>
                                <div className="flex flex-wrap items-center gap-1 mt-0.5">{p.category&&<CatBadge category={p.category}/>}{p.team_role&&<RoleBadge role={p.team_role}/>}</div>
                            </div>
                            <div className="flex flex-col items-end gap-0.5 shrink-0">
                                <span className="text-[0.55rem] text-slate-400 font-bold">{fmtL(p.base_price)}</span>
                                {p.status==='sold'?<span className="text-[0.5rem] text-green-400 font-extrabold">SOLD {fmtL(p.sold_price)}</span>:p.status==='passed'?<span className="text-[0.5rem] text-red-400 font-bold">PASSED</span>:<span className="text-[0.5rem] text-amber-400 font-bold">POOL</span>}
                                <div className="flex items-center gap-1.5">
                                    <button onClick={()=>openPlayer(p)} className="opacity-0 group-hover:opacity-100 text-slate-500 hover:text-purple-400 transition text-[0.6rem]"><i className="fa-solid fa-pen"></i></button>
                                    {p.status!=='sold' && <button onClick={()=>deletePlayer(p)} className="opacity-0 group-hover:opacity-100 text-slate-500 hover:text-red-400 transition text-[0.6rem]" title="Remove player"><i className="fa-solid fa-trash"></i></button>}
                                </div>
                            </div>
                            {p.status==='passed' && (
                                <div className="absolute inset-0 bg-slate-900/95 backdrop-blur flex flex-col items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity gap-1 rounded-xl border border-red-500/50 p-1.5 z-10">
                                    <button onClick={()=>handleRevive(p, false)} className="bg-green-600 hover:bg-green-500 text-white text-[0.6rem] font-bold px-2 py-0.5 rounded w-full flex justify-center items-center gap-1 shadow-lg" title="Back on the block at full base price">
                                        <i className="fa-solid fa-rotate-left"></i> Auction Again
                                    </button>
                                    <div className="flex gap-1 w-full">
                                        <button onClick={()=>handleRevive(p, true)} className="bg-amber-600 hover:bg-amber-500 text-white text-[0.6rem] font-bold px-1 py-0.5 rounded flex-1 flex justify-center items-center gap-1 shadow-lg" title="Back on the block at half the base price">
                                            <i className="fa-solid fa-gavel"></i> @ 50%
                                        </button>
                                        <button onClick={()=>handleReviveSpin(p)} className="bg-purple-600 hover:bg-purple-500 text-white text-[0.6rem] font-bold px-1 py-0.5 rounded flex-1 flex justify-center items-center gap-1 shadow-lg" title="Spin a team to get this player at base price">
                                            <i className="fa-solid fa-dharmachakra"></i> Spin
                                        </button>
                                    </div>
                                </div>
                            )}

                        </div>)}
                    </div>
                </div>}
            </div>

            {/* ── Modals ── */}
            {editTeam && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md anim-scaleIn" onClick={()=>setEditTeam(null)}>
                <form onSubmit={updateTeam} onClick={e=>e.stopPropagation()} className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-96 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto custom-scrollbar">
                    <h3 className="fredoka text-lg font-bold text-white">Edit Franchise</h3>
                    <label className="block text-xs font-bold text-slate-400">Team name
                        <input required type="text" className="mt-1 w-full bg-slate-950 border border-slate-700 text-white p-3 rounded-xl font-bold text-sm" value={editTeam.name} onChange={e=>setEditTeam({...editTeam,name:e.target.value})} /></label>
                    <label className="block text-xs font-bold text-slate-400">Total purse (L)
                        <input required type="number" min="0" step="any" className="mt-1 w-full bg-slate-950 border border-slate-700 text-white p-3 rounded-xl font-bold text-sm" value={editTeam.total_budget} onChange={e=>setEditTeam({...editTeam,total_budget:e.target.value})} /></label>
                    <div className="flex items-center gap-2 flex-wrap"><label className="text-xs font-bold text-slate-400">Color:</label><input type="color" value={editTeam.color||'#3b82f6'} onChange={e=>setEditTeam({...editTeam,color:e.target.value})} className="w-10 h-10 rounded-lg cursor-pointer bg-transparent border-0" /></div>
                    {TeamLogoPicker({team:editTeam, setTeam:setEditTeam})}
                    <div className="flex gap-3"><button type="submit" disabled={teamBusy} className="flex-1 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white py-2.5 rounded-xl font-bold text-sm">{teamBusy?'Saving…':'Save'}</button><button type="button" onClick={()=>setEditTeam(null)} className="bg-slate-800 text-slate-300 px-5 py-2.5 rounded-xl font-bold text-sm">Cancel</button></div>
                </form>
            </div>}

            {showAddTeamModal && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md anim-scaleIn" onClick={()=>setShowAddTeamModal(false)}>
                <form onSubmit={addTeam} onClick={e=>e.stopPropagation()} className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-96 space-y-4 shadow-2xl">
                    <h3 className="fredoka text-lg font-bold text-white flex items-center gap-2"><i className="fa-solid fa-plus text-blue-400"></i>Add Franchise</h3>
                    <input required type="text" placeholder="Franchise name" className="w-full bg-slate-950 border border-slate-700 text-white p-3 rounded-xl font-bold text-sm focus:border-blue-400 outline-none" value={newTeam.name} onChange={e=>setNewTeam({...newTeam,name:e.target.value})} />
                    <input required type="number" placeholder="Budget (Lakhs)" className="w-full bg-slate-950 border border-slate-700 text-white p-3 rounded-xl font-bold text-sm focus:border-blue-400 outline-none" value={newTeam.total_budget} onChange={e=>setNewTeam({...newTeam,total_budget:e.target.value})} />
                    {TeamLogoPicker({team:newTeam, setTeam:setNewTeam})}
                    <div className="flex gap-3"><button type="submit" disabled={teamBusy} className="flex-1 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white py-2.5 rounded-xl font-bold text-sm">{teamBusy?'Adding…':'Add Team'}</button><button type="button" onClick={()=>setShowAddTeamModal(false)} className="bg-slate-800 text-slate-300 px-5 py-2.5 rounded-xl font-bold text-sm">Cancel</button></div>
                </form>
            </div>}

            {pricingDraft && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md anim-scaleIn p-4" onClick={()=>setPricingDraft(null)}>
                <div onClick={e=>e.stopPropagation()} className="bg-zinc-900 border border-zinc-700 rounded-2xl p-6 w-full max-w-xl space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto custom-scrollbar">
                    <div>
                        <h3 className="fredoka text-lg font-bold text-white flex items-center gap-2"><i className="fa-solid fa-indian-rupee-sign text-yellow-400"></i>Prices & Bidding</h3>
                        <p className="text-xs text-zinc-500 mt-1">Saving gives every player not yet sold their new base price. Players already sold keep their price.</p>
                    </div>
                    <PricingEditor pricing={pricingDraft} categories={categoryList} onChange={setPricingDraft} />
                    {pricingProblem(pricingDraft, categoryList) && <p className="text-xs font-bold text-amber-400"><i className="fa-solid fa-triangle-exclamation mr-1.5"></i>{pricingProblem(pricingDraft, categoryList)}</p>}
                    <div className="flex gap-3"><button type="button" onClick={savePricing} disabled={!!pricingProblem(pricingDraft, categoryList)} className="flex-1 bg-yellow-500 hover:bg-yellow-400 disabled:opacity-40 text-black py-2.5 rounded-xl font-bold text-sm">Save prices</button><button type="button" onClick={()=>setPricingDraft(null)} className="bg-slate-800 text-slate-300 px-5 py-2.5 rounded-xl font-bold text-sm">Cancel</button></div>
                </div>
            </div>}

            {editPlayer && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md anim-scaleIn" onClick={()=>setEditPlayer(null)}>
                <form onSubmit={updatePlayer} onClick={e=>e.stopPropagation()} className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-96 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto custom-scrollbar">
                    <h3 className="fredoka text-lg font-bold text-white">Player Profile</h3>
                    <input required type="text" className="w-full bg-slate-950 border border-slate-700 text-white p-3 rounded-xl font-bold text-sm" value={editPlayer.name} onChange={e=>setEditPlayer({...editPlayer,name:e.target.value})} />
                    <select className="w-full bg-slate-950 border border-slate-700 text-white p-3 rounded-xl font-bold text-sm" value={editPlayer.category} onChange={e=>setEditPlayer({...editPlayer,category:e.target.value})}><option value="">Category</option>{categoryList.map(c=><option key={c}>{c}</option>)}</select>
                    <input type="number" className="w-full bg-slate-950 border border-slate-700 text-white p-3 rounded-xl font-bold text-sm" value={editPlayer.base_price} onChange={e=>setEditPlayer({...editPlayer,base_price:e.target.value})} />
                    <div className="space-y-2 bg-slate-950/60 border border-amber-500/25 rounded-xl p-3">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-extrabold text-amber-300"><i className="fa-solid fa-handshake mr-1.5"></i>Allot to team</span>
                            {editPlayer.status==='sold' && <span className="text-[0.65rem] font-bold text-green-400">With {editPlayer.team_name||'team'}{editPlayer.team_role?` (${editPlayer.team_role})`:''} · {fmtL(editPlayer.sold_price)}</span>}
                        </div>
                        <div className="flex gap-2">
                            <select className="flex-1 min-w-0 bg-slate-950 border border-slate-700 text-white p-2.5 rounded-xl font-bold text-xs" value={editPlayer.allotTeam} onChange={e=>setEditPlayer({...editPlayer,allotTeam:e.target.value})}>
                                <option value="">Choose team</option>{teams.map(t=><option key={t.id} value={String(t.id)}>{t.name} ({fmtL(t.remaining_budget)} left)</option>)}
                            </select>
                            <input type="number" min="0" step="any" placeholder="Price (L)" className="w-24 bg-slate-950 border border-slate-700 text-white p-2.5 rounded-xl font-bold text-xs" value={editPlayer.allotPrice} onChange={e=>setEditPlayer({...editPlayer,allotPrice:e.target.value})} />
                        </div>
                        <input type="text" list="team-role-options" maxLength={40} placeholder="Role in team (optional) — e.g. Captain, Owner, Mentor" className="w-full bg-slate-950 border border-slate-700 text-white p-2.5 rounded-xl font-bold text-xs" value={editPlayer.allotRole} onChange={e=>setEditPlayer({...editPlayer,allotRole:e.target.value})} />
                        <datalist id="team-role-options">{['Owner','Captain','Vice-Captain','Mentor','Icon Player','Coach'].map(r=><option key={r} value={r} />)}</datalist>
                        <div className="flex gap-2">
                            <button type="button" onClick={()=>allotPlayer(false)} className="flex-1 bg-amber-600 hover:bg-amber-500 text-white py-2 rounded-xl font-bold text-xs">{editPlayer.status==='sold'?'Update allotment':'Allot player'}</button>
                            {editPlayer.status==='sold' && <button type="button" onClick={()=>allotPlayer(true)} className="bg-slate-800 hover:bg-slate-700 text-slate-300 px-3 py-2 rounded-xl font-bold text-xs">Return to pool</button>}
                        </div>
                    </div>
                    <div className="flex gap-3"><button type="submit" className="flex-1 bg-purple-600 hover:bg-purple-500 text-white py-2.5 rounded-xl font-bold text-sm">Save</button><button type="button" onClick={()=>setEditPlayer(null)} className="bg-slate-800 text-slate-300 px-5 py-2.5 rounded-xl font-bold text-sm">Cancel</button></div>
                </form>
            </div>}

            {reAnalyze && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md anim-scaleIn p-4" onClick={()=>!reAnalyze.saving&&setReAnalyze(null)}>
                <div onClick={e=>e.stopPropagation()} className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-full max-w-lg space-y-4 shadow-2xl max-h-[88vh] overflow-y-auto custom-scrollbar">
                    <div>
                        <h3 className="fredoka text-lg font-bold text-white flex items-center gap-2"><i className="fa-solid fa-wand-magic-sparkles text-emerald-400"></i>Re-run Smart Analysis</h3>
                        <p className="text-xs text-slate-500 mt-1">Recompute categories and per-team quotas from the current {players.length} players. Applying updates the team structure everywhere.</p>
                    </div>

                    <div>
                        <div className="text-[0.6rem] text-slate-400 font-extrabold uppercase tracking-widest mb-1.5">Divide players by</div>
                        {poolSplitCandidates.length===0
                            ? <p className="text-xs text-slate-600">No extra columns to divide by — leave blank to auto-split by age/gender if present.</p>
                            : <div className="flex flex-wrap gap-1.5">
                                {poolSplitCandidates.map(c=>{const on=reAnalyze.splitCols.includes(c.name);return (
                                    <button key={c.name} onClick={()=>setReAnalyze(s=>({...s,splitCols:on?s.splitCols.filter(x=>x!==c.name):[...s.splitCols,c.name],result:null,cats:null}))}
                                        className={`px-3 py-1.5 rounded-xl border font-bold text-xs transition ${on?'border-emerald-500 bg-emerald-500/10 text-emerald-300':'border-slate-700 bg-slate-950 text-slate-400 hover:border-slate-500'}`}>
                                        {c.name} <span className="text-slate-600 font-normal">({c.distinct}{c.numeric?', num':''})</span>
                                    </button>);})}
                              </div>}
                    </div>

                    <button onClick={runReanalyze} disabled={reAnalyze.loading}
                        className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white py-2.5 rounded-xl font-bold text-sm flex items-center justify-center gap-2">
                        {reAnalyze.loading ? <><i className="fa-solid fa-spinner animate-spin"></i>Analyzing…</> : <><i className="fa-solid fa-bolt"></i>Run Analysis on {plural(players.length, 'player')}</>}
                    </button>

                    {reAnalyze.cats && <div className="space-y-2">
                        <div className="flex justify-between items-center text-[0.6rem] text-slate-400 font-extrabold uppercase tracking-widest px-1">
                            <span>Category</span><div className="flex gap-3"><span>Min/team</span><span>Max/team</span></div>
                        </div>
                        {reAnalyze.cats.map((c,i)=>(
                            <div key={i} className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-xl p-2.5">
                                <div className="min-w-0"><div className="font-bold text-white text-xs truncate">{c.category}</div><div className="text-[0.55rem] text-slate-500 font-bold">{plural(c.count, 'player')}</div></div>
                                <div className="flex gap-2 shrink-0">
                                    <input type="number" value={c.per_team_min} onChange={e=>setReAnalyze(s=>{const cats=[...s.cats];cats[i]={...cats[i],per_team_min:e.target.value};return {...s,cats};})} className="w-14 bg-slate-900 border border-slate-700 text-white p-1.5 rounded-lg text-xs font-bold text-center" />
                                    <input type="number" value={c.per_team_max} onChange={e=>setReAnalyze(s=>{const cats=[...s.cats];cats[i]={...cats[i],per_team_max:e.target.value};return {...s,cats};})} className="w-14 bg-slate-900 border border-slate-700 text-white p-1.5 rounded-lg text-xs font-bold text-center" />
                                </div>
                            </div>
                        ))}
                    </div>}

                    <div className="flex gap-3 pt-1">
                        {reAnalyze.cats && <button onClick={applyReanalyze} disabled={reAnalyze.saving} className="flex-1 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white py-2.5 rounded-xl font-bold text-sm">{reAnalyze.saving?'Applying…':'Apply — update team structure'}</button>}
                        <button onClick={()=>setReAnalyze(null)} disabled={reAnalyze.saving} className="bg-slate-800 text-slate-300 px-5 py-2.5 rounded-xl font-bold text-sm">{reAnalyze.cats?'Cancel':'Close'}</button>
                    </div>
                </div>
            </div>}
        </div>;
    }

        // ═══════════════════════════════════════════════
    // AUCTION VIEW (Stadium Broadcast Theme)
    // ═══════════════════════════════════════════════
    return <div className="flex flex-col lg:flex-row h-screen lg:overflow-hidden fixed inset-0 z-[100]"
                style={{ background: currentTheme.bg, '--accent-rgb': hexToRgb(currentTheme.accent) }}>
        <ArenaAtmosphere theme={currentTheme} />
        <Confetti show={showConfetti} />
        {showWheel && <SpinWheel items={wheelItems} title={wheelTitle} onSelect={handleSpinSelect} onClose={()=>setShowWheel(false)} />}
        {showTeamRoster && <TeamRosterModal team={teams.find(t=>t.id===showTeamRoster.id)||showTeamRoster} teams={teams} onChanged={loadData} onClose={()=>setShowTeamRoster(null)} />}
        {showShareModal && <ShareModal teams={teams} onClose={()=>setShowShareModal(false)} />}
        {showTradeModal && <TradeModal teams={teams} onDone={loadData} onClose={()=>setShowTradeModal(false)} />}

        {/* Main Stage */}
        <div className="flex-1 flex flex-col relative z-10">
            <header className="flex justify-between items-center px-6 py-2 bg-slate-950/60 backdrop-blur-md border-b border-slate-800/50">
                <div className="flex items-center gap-2">
                    <button onClick={()=>setView('dashboard')} className="text-slate-400 hover:text-white font-bold text-xs transition flex items-center gap-2 bg-slate-900/80 px-3 py-1.5 rounded-xl border border-slate-800 hover:bg-slate-800"><i className="fa-solid fa-arrow-left"></i>Dashboard</button>
                    <button onClick={()=>window.open('/control','_blank')} className="text-emerald-300 hover:text-white font-bold text-xs transition flex items-center gap-2 bg-emerald-500/15 px-3 py-1.5 rounded-xl border border-emerald-500/30 hover:bg-emerald-500/25" title="Open the tap-a-team control page on another device"><i className="fa-solid fa-gamepad"></i>Control</button>
                </div>
                <div className="flex items-center gap-3">
                    <div className="flex items-center gap-2 bg-red-500/15 border border-red-500/30 px-3 py-1 rounded-full"><div className="w-1.5 h-1.5 bg-red-500 rounded-full animate-pulse"></div><span className="fredoka text-red-400 font-bold text-[0.65rem] uppercase tracking-widest">Live Hammer</span></div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                    <button onClick={()=>setQuickMode(!quickMode)} className={`px-3 py-1.5 rounded-xl font-bold text-xs transition flex items-center gap-1.5 border ${quickMode ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30' : 'bg-slate-900/80 text-slate-500 border-slate-800'}`} title="Skip animations">
                        <i className="fa-solid fa-bolt"></i> {quickMode ? 'Quick Mode ON' : 'Quick Mode OFF'}
                    </button>
                    <button onClick={()=>window.open(eventUrl('/live'), '_blank')} className="text-blue-300 hover:text-white font-bold text-xs bg-blue-500/15 px-3 py-1.5 rounded-xl border border-blue-500/30 hover:bg-blue-500/25 transition">
                        Public Screen ↗
                    </button>
                    <button onClick={()=>window.open('/cricket_auction?admin=1', '_blank')} title="Open Cinematic Stage — Admin Auction View" className="text-amber-300 hover:text-white font-bold text-xs bg-amber-500/15 px-3 py-1.5 rounded-xl border border-amber-500/30 hover:bg-amber-500/25 transition">
                        🎬 Cinematic Stage ↗
                    </button>
                    <button onClick={undoLast} className="text-yellow-400 font-bold text-xs bg-slate-900/80 px-3 py-1.5 rounded-xl border border-slate-800 hover:bg-slate-800 transition"><i className="fa-solid fa-rotate-left mr-1"></i>Undo</button>
                </div>
            </header>

            <div className="flex-1 flex items-center justify-center p-6">
                {currentPlayer ? (
                    <div className="w-full max-w-4xl relative">
                        {/* The Trading Card Container */}
                        <div className={`bg-slate-950/80 backdrop-blur-3xl border border-white/10 rounded-[2rem] p-10 text-center relative overflow-hidden shadow-[0_30px_120px_rgba(0,0,0,0.65)] mb-6 transition-all duration-1000 ${revealPhase >= 0 ? 'anim-cardGlow opacity-100' : 'opacity-0 scale-95'}`}
                             style={{ borderTop: `1px solid ${currentTheme.accent}55` }}>

                            {/* Watermark Background Emoji */}
                            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-[15rem] opacity-5 pointer-events-none select-none grayscale" style={{animation: 'revealPulse 4s infinite'}}>{currentTheme.emoji}</div>

                            <div className="relative z-10 flex flex-col items-center">

                                {/* Status Phase (Phase 1) */}
                                <div className={`flex items-center gap-2 rounded-full px-4 py-1.5 mb-6 ${revealPhase >= 1 ? 'anim-fadeIn' : 'opacity-0'}`} style={{ background:`${currentTheme.accent}1f`, border:`1px solid ${currentTheme.accent}66` }}>
                                    <span className="w-2 h-2 rounded-full" style={{ background: currentTheme.accent, animation:'statusDotPulse 1.4s infinite' }} />
                                    <span className="fredoka uppercase text-xs font-bold tracking-[0.25em]" style={{ color: currentTheme.accent }}>Bidding Open</span>
                                </div>

                                {/* Photo Phase (Phase 3) */}
                                <div className={`relative mb-6 ${revealPhase >= 3 ? 'anim-dramaticZoom' : 'opacity-0 hidden'}`}>
                                    <div className="absolute -inset-3 rounded-full blur-3xl opacity-50" style={{background: currentTheme.accent}}></div>
                                    <div className="relative z-10 rounded-full overflow-hidden shadow-2xl ring-4 ring-white/10" style={{ border:`4px solid ${currentTheme.accent}` }}>
                                        <PlayerPhoto url={currentPlayer.photo_url} name={currentPlayer.name} size={160} />
                                    </div>

                                    {/* Category Phase (Phase 1) */}
                                    {currentPlayer.category && (
                                        <div className={`absolute -bottom-3 left-1/2 -translate-x-1/2 z-20 ${revealPhase >= 1 ? 'anim-slideInLeft' : 'opacity-0'}`}>
                                            <div className="px-4 py-1.5 rounded-full font-black text-xs uppercase tracking-widest text-black shadow-lg" style={{background: currentTheme.accent}}>
                                                {currentPlayer.category}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Name Phase (Phase 4) */}
                                <div className={`${revealPhase >= 4 ? 'anim-slamIn' : 'opacity-0'}`}>
                                    <h2 className="fredoka text-6xl md:text-7xl font-black text-white tracking-tight uppercase" style={{textShadow: `0 4px 20px ${currentTheme.accent}55, 0 2px 8px rgba(0,0,0,.5)`}}>
                                        {currentPlayer.name}
                                    </h2>
                                </div>

                                {/* Base Price & Controls Phase (Phase 5) */}
                                <div className={`mt-8 w-full ${revealPhase >= 5 ? 'anim-fadeInUp' : 'opacity-0'}`}>
                                    <div className="relative mb-8">
                                        <p className="fredoka text-slate-400 text-sm font-bold mb-2 uppercase tracking-[0.35em]">Current Live Bid</p>
                                        <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-32 blur-3xl opacity-30 pointer-events-none" style={{ background: currentTheme.accent }} />
                                        <div className={`relative fredoka text-[7rem] leading-none font-black transition-transform duration-150 ${bidAnim?'scale-110':'scale-100'}`} style={{color: currentTheme.accent, textShadow: `0 0 50px ${currentTheme.accent}66, 0 0 110px ${currentTheme.accent}33`}}>
                                            {fmtL(currentBid)}
                                        </div>
                                        <p className="inline-block mt-3 text-slate-400 font-bold text-xs px-3 py-1 rounded-full bg-white/5 border border-white/10">Base Price: {fmtL(currentPlayer.base_price)}</p>
                                    </div>

                                    <div className="flex justify-center items-center gap-3">
                                        {[-2,-1].map(n=><button key={n} onClick={()=>{setCurrentBid(p=>bidSteps(p,n));SFX.bid();}} className="bg-slate-800/80 hover:bg-slate-700 border border-slate-600 w-14 h-14 rounded-2xl fredoka font-bold text-white transition active:scale-90 text-sm backdrop-blur-md">{stepLabel(n)}</button>)}
                                        <input type="number" value={currentBid} onChange={e=>setCurrentBid(parseFloat(e.target.value)||0)} className="bg-slate-900 border-2 text-white text-center fredoka text-4xl font-bold rounded-2xl w-48 py-2 outline-none transition shadow-[0_0_30px_rgba(0,0,0,.4)]" style={{borderColor: currentTheme.accent}} />
                                        {[1,2,5].map(n=><button key={n} onClick={()=>{setCurrentBid(p=>bidSteps(p,n));SFX.bid();setBidAnim(true);setTimeout(()=>setBidAnim(false),150);}} className="bg-slate-800/80 hover:bg-slate-700 border border-slate-600 w-14 h-14 rounded-2xl fredoka font-bold text-white transition active:scale-90 text-sm backdrop-blur-md">{stepLabel(n)}</button>)}
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Team Selection with Safeguards & SOLD Button */}
                        <div className={`flex gap-3 transition-all duration-500 ${revealPhase >= 5 ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10 pointer-events-none'}`}>
                            
                            <button onClick={handlePass} className="bg-slate-900/80 backdrop-blur-md hover:bg-slate-800 border border-slate-700/50 py-4 px-6 rounded-2xl font-bold text-slate-300 hover:text-red-400 transition group flex items-center gap-2 shadow-xl">
                                <i className="fa-solid fa-ban text-xl text-red-400 group-hover:scale-110 transition"></i>Pass (Bin)
                            </button>

                            <button onClick={()=>{setWheelMode('team');setShowWheel(true);}} className="bg-slate-900/80 backdrop-blur-md hover:bg-slate-800 border border-slate-700/50 py-4 px-6 rounded-2xl font-bold text-slate-300 hover:text-orange-400 transition group flex items-center gap-2 shadow-xl">
                                <i className="fa-solid fa-dharmachakra text-xl text-orange-400 group-hover:animate-spin"></i>Unsold→Spin
                            </button>

                            <div className="flex-1 flex gap-2 bg-slate-900/80 backdrop-blur-md border p-2 rounded-2xl shadow-2xl" style={{ borderColor: `${currentTheme.accent}40` }}>
                                <select id="teamSel" className="flex-1 bg-slate-950/50 border border-slate-800 rounded-xl px-5 fredoka text-lg font-bold text-white outline-none cursor-pointer">
                                    <option value="">Select Buying Franchise...</option>
                                    {teams.map(t => {
                                        const isAffordable = t.remaining_budget >= currentBid;
                                        const rule = catRules.find(r => r.category === currentPlayer.category);
                                        const have = (t.players || []).filter(p => p.category === currentPlayer.category).length;
                                        const isUnderMax = !rule || have < rule.max_per_team;
                                        const isValid = isAffordable && isUnderMax;

                                        let label = `${t.name} (${fmtL(t.remaining_budget)})`;
                                        if (!isAffordable) label += ` [❌ Low Purse]`;
                                        else if (!isUnderMax) label += ` [❌ Max Limit Reached]`;

                                        return <option key={t.id} value={t.id} disabled={!isValid} className={!isValid ? 'text-red-400 bg-slate-950 font-normal' : 'text-white font-bold bg-slate-900'}>{label}</option>;
                                    })}
                                </select>
                                <button className="px-10 rounded-xl fredoka text-2xl font-bold text-white transition active:scale-95 flex items-center gap-3" style={{background: currentTheme.accent, textShadow: '0 2px 4px rgba(0,0,0,0.3)', boxShadow: `0 8px 30px ${currentTheme.accent}55`}} onClick={()=>{const s=document.getElementById('teamSel').value;if(!s){alert('Please pick a franchise!');return;}handleSold(s);}}>
                                    <i className="fa-solid fa-gavel"></i>SOLD!
                                </button>
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className="flex flex-col items-center gap-8 anim-float">
                        <div className="w-36 h-36 rounded-full flex items-center justify-center border-2 shadow-[0_0_80px_rgba(var(--accent-rgb),0.35)] backdrop-blur-md" style={{borderColor: currentTheme.accent, background: `${currentTheme.accent}20`}}>
                            <span className="text-7xl filter drop-shadow-xl">{currentTheme.emoji}</span>
                        </div>
                        <p className="fredoka uppercase text-sm font-bold tracking-[0.3em] text-slate-500 -mt-4">Waiting for next player</p>
                        <label className="flex items-center gap-3 text-slate-400 text-xs font-bold uppercase tracking-widest">
                            Draw from
                            <select value={drawCategory} onChange={e=>chooseDrawCategory(e.target.value)} title="Category that Spin Draw and Random Draw pick from"
                                className="bg-slate-900/90 border border-slate-700 rounded-xl px-4 py-2 text-white text-sm font-bold normal-case tracking-normal">
                                <option value="">All categories · {unsoldPlayers.length} left</option>
                                {drawCats.map(c => <option key={c.name} value={c.name}>{window.DrawOrder.label(c)}</option>)}
                            </select>
                        </label>
                        <div className="flex gap-4">
                            <button onClick={openPlayerSpin} className="group bg-slate-900/80 backdrop-blur-md border-2 border-slate-700/50 hover:border-white/50 px-10 py-5 rounded-3xl flex items-center gap-4 hover:bg-slate-800 transition shadow-2xl">
                                <i className="fa-solid fa-dharmachakra text-3xl group-hover:animate-spin" style={{color: currentTheme.accent}}></i>
                                <span className="fredoka text-2xl font-bold text-white">Spin Draw</span>
                            </button>
                            <button onClick={drawRandom} className="group bg-slate-900/80 backdrop-blur-md border-2 border-slate-700/50 hover:border-white/50 px-10 py-5 rounded-3xl flex items-center gap-4 hover:bg-slate-800 transition shadow-2xl">
                                <i className="fa-solid fa-shuffle text-3xl" style={{color: currentTheme.accent}}></i>
                                <span className="fredoka text-2xl font-bold text-white">Random Draw</span>
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </div>

        {/* Sidebar HUD */}
        <div className="w-full lg:w-[380px] h-2/5 lg:h-full bg-slate-950/90 overflow-y-auto lg:overflow-visible backdrop-blur-xl border-l border-slate-800 flex flex-col z-20">
            <div className="p-5 border-b border-slate-800"><h3 className="fredoka text-base font-bold text-slate-300 uppercase tracking-widest flex items-center gap-2"><i className="fa-solid fa-ranking-star text-yellow-400"></i>Franchise HUD</h3></div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3 custom-scrollbar">
                {teams.map(t=>{
                    const pct=Math.max(0,Math.min(100,(t.remaining_budget/t.total_budget)*100));
                    return <div key={t.id} onClick={()=>setShowTeamRoster(t)} className="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 cursor-pointer hover:border-slate-700 transition">
                        <div className="flex justify-between items-start mb-2">
                            <div className="flex items-center gap-2 flex-wrap">
                                <div className="w-7 h-7 rounded-lg flex items-center justify-center text-white font-bold text-xs shadow-md" style={{background:t.color||'#3b82f6'}}>
                                    {t.logo_url ? <img src={t.logo_url} className="w-5 h-5 object-contain" /> : t.name[0]}
                                </div>
                                <div><h4 className="font-extrabold text-white text-xs truncate max-w-[130px]">{t.name}</h4><span className="text-[0.6rem] text-slate-500 font-bold">{t.target_squad_size ? `${t.player_count||0}/${t.target_squad_size} players` : plural(t.player_count||0, 'player')}</span></div>
                            </div>
                            <div className="text-right"><div className="text-[0.55rem] text-slate-500 font-bold uppercase">Purse</div><div className={`fredoka font-bold text-base ${pct>20?'text-green-400':'text-red-400'}`}>{fmtL(t.remaining_budget)}</div></div>
                        </div>
                        <div className="bg-slate-800 rounded-full h-1.5 overflow-hidden mb-2"><div className={`h-full rounded-full transition-all ${pct>50?'bg-green-400':pct>20?'bg-yellow-400':'bg-red-400'}`} style={{width:`${pct}%`}}></div></div>
                        {t.max_allowed_bid != null && <div className="flex justify-between items-center text-[0.6rem] mb-2">
                            <span className="text-slate-500 font-bold uppercase">Max Bid</span>
                            <span className="font-extrabold text-amber-400">{fmtL(t.max_allowed_bid)}{t.reserved_purse>0 && <span className="text-slate-600"> ·{fmtL(t.reserved_purse)} held</span>}</span>
                        </div>}
                        {t.fulfillment && t.fulfillment.length>0 && <div className="flex flex-wrap gap-1">
                            {t.target_squad_size > 0 && <span className={`text-[0.45rem] font-bold px-1.5 py-0.5 rounded-full border ${t.player_count>=t.target_squad_size?'bg-green-500/20 text-green-400 border-green-500/30':'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'}`}>Squad:{t.player_count||0}/{t.target_squad_size}</span>}
                            {t.fulfillment.map((f,fi)=><span key={fi} className={`text-[0.45rem] font-bold px-1.5 py-0.5 rounded-full ${f.met?'bg-green-500/20 text-green-400 border border-green-500/30':'bg-orange-500/20 text-orange-400 border border-orange-500/30'}`}>{f.category}:{f.have}/{f.min}{f.met?'✓':'!'}</span>)}
                        </div>}
                        {t.players && t.players.length>0 && <div className="flex -space-x-1.5 mt-2">
                            {t.players.slice(0,6).map(p=><PlayerPhoto key={p.id} url={p.photo_url} name={p.name} size={26} />)}
                            {t.players.length>6&&<div className="w-6 h-6 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center text-[0.5rem] font-bold text-slate-400">+{t.players.length-6}</div>}
                        </div>}
                    </div>;
                })}
            </div>
        </div>
    </div>;
}

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<App />);
