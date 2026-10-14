(() => {
  /*
    PUBLIC AUCTION DISPLAY — presentation layer only.

    The auction is conducted manually. This screen never conducts it: there is
    no bidding, no team selection, no sold/unsold workflow and no auctioneer
    control here. It polls the SAME live data (static/live_feed.js) the /live
    spectator screen already uses, and writes those values into the `data-slot`
    elements defined by the display markup. No backend logic is touched.
  */

  const stage = document.querySelector('#stage');
  const playerZone = document.querySelector('#playerZone');
  const teamRows = document.querySelector('#teamRows');
  const debugPanel = document.querySelector('#debugPanel');
  const sportSelect = document.querySelector('#sportSelect');
  const templateSelect = document.querySelector('#templateSelect');
  const bgSelect = document.querySelector('#bgSelect');

  /* Pickleball templates follow the same architecture as the cricket ones:
     player profile card on the LEFT, price floating over the environment in the
     MIDDLE, team purses on the RIGHT. Each has its own environment and vibe. */
  const PB_TEMPLATES = ['pb-hall', 'pb-sunset', 'pb-press'];
  /* Cricket templates that own their own photographic background and their own
     construction, the way the pickleball set does. The five original cricket
     templates share one backdrop; these three do not. */
  const CK_TEMPLATES = ['ck-gilded', 'ck-obsidian', 'ck-editorial'];
  // Older saved template names map onto the current set
  const PB_ALIAS = {
    'pb-glass': 'pb-hall', 'pb-dash': 'pb-hall', 'pb-grid': 'pb-hall',
    'pb-lots': 'pb-hall', 'pb-focus': 'pb-hall', 'pb-board': 'pb-hall',
    'pb-spotlight': 'pb-hall', 'pb-arena': 'pb-hall', 'pb-daylight': 'pb-sunset',
    'pb-neon': 'pb-hall',
  };
  /* Badminton templates, built the same way: each owns its photograph and
     its own construction rather than sharing one backdrop. */
  const BD_TEMPLATES = ['bd-smash', 'bd-net', 'bd-court'];
  /* Table-tennis templates, same architecture again: each owns its photograph
     and its own construction. Table (blue tournament table + net), Rally (dark
     hall, ball mid-flight), Blade (red/black split like a paddle's rubbers). */
  const TT_TEMPLATES = ['tt-table', 'tt-rally', 'tt-blade'];
  const TEMPLATES = ['arena', 'collector', 'broadcast', 'poster', 'ck-house', ...CK_TEMPLATES, ...BD_TEMPLATES, ...PB_TEMPLATES, ...TT_TEMPLATES];
  const SPORTS = ['cricket', 'football', 'badminton', 'pickleball', 'tabletennis', 'multi'];
  // Available templates per sport for random/sequential modes
  const SPORT_TEMPLATES = {
    cricket: CK_TEMPLATES,
    football: ['arena', 'broadcast', 'poster'],
    badminton: BD_TEMPLATES,
    pickleball: PB_TEMPLATES,
    tabletennis: TT_TEMPLATES,
    multi: ['arena', 'collector', 'broadcast', 'ck-house'],
  };

  /* Photographic stage backgrounds. 'none' falls back to the CSS-only
     environment. Each sport declares its default; a sport with no photo
     asset yet simply keeps the CSS environment. */
  const BACKGROUNDS = ['none', 'cricket-pitch', 'cricket-arena', 'cricket-stadium', 'cricket-crowd', 'cricket-nets', 'cricket-ground', 'football-stadium'];
  const SPORT_DEFAULT_BG = {
    cricket: 'cricket-stadium',
    football: 'football-stadium',
    badminton: 'none',
    pickleball: 'none',
    tabletennis: 'none',
    multi: 'none',
  };
  let bgManual = false;
  // Stage settings driven by admin panel via live_data
  let stageTemplateMode = 'fixed'; // 'fixed' | 'random' | 'sequential'
  let stageFixedTemplate = 'arena';
  let stageSport = 'cricket';
  let prevPlayerName = null;
  let seqIndex = 0; // for sequential mode
  const TEAM_FALLBACK_COLORS = ['#3f82ff', '#f0a11b', '#22be88', '#ee5361', '#9a7cff', '#42efc2'];

  /* ───────────── state ───────────── */
  let liveState = {};   // the server's auction state, as last polled
  let liveConfig = {};  // and its settings
  const state = {
    tournament: { name: 'TOURNAMENT NAME', subtitle: 'PLAYER AUCTION • LIVE DISPLAY', progress: '-- / --' },
    player: null,   // null => nothing on the block yet
    auction: { currentPrice: null, basePrice: null, increment: null, status: 'WAITING FOR PLAYER' },
    teams: [],
    // Real auction pool data — drives the progress bar, upcoming lots and sold ticker
    stats: { total: 0, sold: 0, unsold: 0, passed: 0, spent: 0 },
    soldPlayers: [],
    connected: false,
  };

  /* ───────────── helpers ───────────── */
  const DASH = '--';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  // Backend amounts are already denominated in Lakhs.
  // ₹50K below one lakh, ₹1.5L from one lakh up (static/bidding.js).
  const money = v => window.fmtL(v);

  // Cricket-Attax style role archetype. A free-text role like
  // "TOP-ORDER BATSMAN" or "LEFT-ARM FAST BOWLER" is classified into one of
  // four card types, each with its own emblem and accent — this is what the
  // collector card badges. Keeps working for any role string the sheet uses.
  function archetype(role) {
    const r = String(role || '').toLowerCase();
    if (!r) return { key: 'player', label: 'PLAYER', icon: '★', color: '#f5b72e' };
    const bat = /(bat|open|order|finish|power|anchor)/.test(r);
    const bowl = /(bowl|pace|spin|seam|medium|fast)/.test(r);
    const keep = /(keeper|wicket-?keeper|glove)/.test(r);
    if (keep) return { key: 'keeper', label: 'WICKET-KEEPER', icon: '🧤', color: '#46e5d1' };
    if (bat && bowl) return { key: 'allrounder', label: 'ALL-ROUNDER', icon: '✦', color: '#f5b72e' };
    if (bowl) return { key: 'bowler', label: 'BOWLER', icon: '◉', color: '#3c8dff' };
    if (bat) return { key: 'batsman', label: 'BATSMAN', icon: '🏏', color: '#35d391' };
    return { key: 'player', label: 'PLAYER', icon: '★', color: '#f5b72e' };
  }

  // Structural fields the upload pipeline duplicates into `attributes` —
  // never surface these as player detail.
  const RESERVED_ATTRS = ['name', 'photo', 'id', 'category', 'base_price', 'photo_url', 'team_id', 'sold_price', 'status', 'sold_at'];
  function attrFind(attrs, re) {
    if (!attrs) return null;
    for (const [k, v] of Object.entries(attrs)) {
      if (RESERVED_ATTRS.includes(k.toLowerCase())) continue;
      if (v == null || String(v).trim() === '') continue;
      if (re.test(k)) return String(v).trim();
    }
    return null;
  }
  // The real display name may live in an attribute column while the row's
  // own `name` is a lot code (e.g. "CPL-004"). Prefer the human name and
  // demote the code to the ID slot.
  function attrName(attrs) {
    if (!attrs) return null;
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || String(v).trim() === '') continue;
      if (/^(player\s*)?(full\s*)?name$/i.test(k.trim())) return String(v).trim();
    }
    return null;
  }

  function setSlot(name, value) {
    document.querySelectorAll(`[data-slot="${name}"]`).forEach(el => { el.textContent = value; });
  }

  /* ───────────── photo engine ─────────────
     Real submissions arrive in any aspect ratio / framing and are never
     background-removed. A blurred, darkened copy of the same image fills
     the frame behind the real crop so odd shapes read as intentional
     rather than letterboxed. No photo => themed silhouette placeholder. */
  function photoShell(extraClass = '') {
    return `<div class="photo-shell ${extraClass}" data-slot="player.photo"></div>`;
  }

  function paintPhoto() {
    const shells = document.querySelectorAll('.photo-shell');
    const url = state.player && state.player.photo;
    const name = (state.player && state.player.name) || '';
    shells.forEach(shell => {
      if (url) {
        shell.classList.remove('is-fallback');
        shell.innerHTML =
          `<img class="photo-blur" src="${esc(url)}" alt="" aria-hidden="true">` +
          `<img class="photo-main" src="${esc(url)}" alt="${esc(name)}">`;
        const main = shell.querySelector('.photo-main');
        main.addEventListener('error', () => {
          shell.classList.add('is-fallback');
          shell.innerHTML = fallbackMarkup();
        }, { once: true });
      } else {
        shell.classList.add('is-fallback');
        shell.innerHTML = fallbackMarkup();
      }
    });
  }

  function fallbackMarkup() {
    return `<div class="photo-placeholder" aria-hidden="true">
              <div class="placeholder-person"></div>
              <div class="photo-placeholder-label">PLAYER PHOTO</div>
            </div>`;
  }

  /* The template to show in 'fixed' mode. A value saved before the sport's
     pool changed is no longer selectable, so fall back to the pool's first
     entry rather than stranding the stage on a retired template. */
  function resolveFixedTemplate() {
    const pool = SPORT_TEMPLATES[stageSport] || TEMPLATES;
    if (pool.includes(stageFixedTemplate)) return stageFixedTemplate;
    return pool[0];
  }

  /* ── Per-player sport in a MULTI auction ──────────────────────────────
     A multi-sport sheet can name each player's own sport in a column
     (Sport / Preferred Sport / Discipline / Game). When it does, and the
     value names a sport we actually have stage templates for, that player
     is shown on that sport's own template + environment instead of the
     generic multi look — so a cricketer gets a cricket card, a paddler a
     table-tennis card, in the same auction. Values are fuzzy-matched, so
     "Table Tennis", "TT", "Ping Pong", "Soccer" all resolve. Only applies
     when the auction sport is 'multi'; every other sport is unchanged. */
  const PREFERRED_SPORT_RE = /sport|discipline|\bgame\b/i;
  function normalizeSport(raw) {
    const s = String(raw || '').toLowerCase().replace(/[^a-z]/g, '');
    if (!s) return null;
    if (s === 'tt' || s.includes('tabletennis') || s.includes('pingpong')) return 'tabletennis';
    if (s.includes('cricket')) return 'cricket';
    if (s.includes('football') || s.includes('soccer') || s.includes('futsal')) return 'football';
    if (s.includes('badminton') || s.includes('shuttle')) return 'badminton';
    if (s.includes('pickle')) return 'pickleball';
    return null;  // basketball, esports, … have no stage templates → generic multi
  }
  // The effective sport for a player: their preferred sport in a multi
  // auction (when recognised), else the auction's own sport.
  function effectiveSportFor(player) {
    if (stageSport === 'multi' && player) {
      const pref = normalizeSport(attrFind(player.attrs, PREFERRED_SPORT_RE));
      if (pref && SPORT_TEMPLATES[pref]) return { sport: pref, overridden: true };
    }
    return { sport: stageSport, overridden: false };
  }
  // Pick the template to show a player. Has side effects for random /
  // sequential (a fresh pick / an advanced index), so call once per player.
  function pickStageForPlayer(player) {
    const { sport, overridden } = effectiveSportFor(player);
    const pool = SPORT_TEMPLATES[sport] || TEMPLATES;
    let template;
    if (stageTemplateMode === 'random') {
      template = pool[Math.floor(Math.random() * pool.length)];
    } else if (stageTemplateMode === 'sequential') {
      template = pool[seqIndex % pool.length];
      seqIndex++;
    } else {
      // Fixed: the admin's chosen template only belongs to the auction's own
      // sport, so an overridden player falls to their sport's default.
      template = overridden ? pool[0] : resolveFixedTemplate();
    }
    return { sport, template };
  }
  // Apply a resolved {sport, template} to the stage. The sport drives the
  // environment/photo via data-sport; setTemplate refreshes its backdrop.
  function applyStageChoice(sport, template) {
    if (stage.dataset.sport !== sport) stage.dataset.sport = sport;
    setTemplate(template);
  }
  /* ───────────── player display templates ─────────────
     Only this region changes between templates. Header, price zone,
     team purse panel and the bottom information strip are shared chrome. */
  function renderTemplate(template) {
    let html = '';

    // Shared "must-have" highlight line — the one player detail we show beyond
    // name + experience. Hidden automatically when the sheet has no value.
    const MH = '<div class="mh" data-musthave-block><span class="mh-star">★</span><span class="mh-val" data-slot="player.musthave"></span></div>';

    if (template === 'collector') {
      html = `
        <article class="tpl-collector" data-archetype="player">
          <div class="collector-inner">
            <div class="collector-topbar">
              <div class="collector-cat" data-slot="player.category">CATEGORY</div>
              <div class="collector-type"><i class="ct-icon">★</i><span class="ct-label">PLAYER</span></div>
            </div>
            ${photoShell('collector-photo')}
            <div class="collector-nameplate">
              <div class="collector-firstname"></div>
              <div class="collector-title" data-slot="player.name">PLAYER NAME</div>
            </div>
            ${MH}
          </div>
        </article>`;
    } else if (template === 'broadcast') {
      html = `
        <article class="tpl-broadcast">
          ${photoShell('broadcast-photo')}
          <div class="broadcast-copy">
            <div class="broadcast-eyebrow"><span data-slot="player.category">CATEGORY</span></div>
            <div class="broadcast-name" data-slot="player.name">PLAYER NAME</div>
            <div class="broadcast-rule"></div>
            ${MH}
          </div>
        </article>`;
    } else if (template === 'poster') {
      html = `
        <article class="tpl-poster">
          ${photoShell('poster-photo')}
          <div class="poster-copy">
            <div class="poster-kicker"><span data-slot="player.category">CATEGORY</span></div>
            <div class="poster-name" data-slot="player.name">PLAYER NAME</div>
            ${MH}
          </div>
          <div class="poster-stamp">SPORTS<br>AUCTION<br>LIVE</div>
        </article>`;
    } else if (template === 'ck-gilded') {
      /* GILDED FRAME — black and gold, formal. An arch-topped portrait in a
         gold frame under a floodlit night pitch; Cinzel capitals; the
         player's short facts set in gold-ruled boxes. */
      html = `
        <article class="tpl-ckx tpl-ckg">
          <div class="ckg-arch">${photoShell('ckg-photo')}</div>
          <div class="ckg-cat"><i></i><span data-slot="player.category">CATEGORY</span><i></i></div>
          <div class="ckg-name" data-slot="player.name">PLAYER NAME</div>
          <div class="ckg-rule"><i></i><b></b><i></i></div>
          <div class="ckx-facts">
              <div class="ckx-fact"><span>AGE</span><strong data-slot="player.age">--</strong></div>
              <div class="ckx-fact"><span>ROLE</span><strong data-slot="player.role">--</strong></div>
              <div class="ckx-fact"><span>CITY</span><strong data-slot="player.city">--</strong></div>
          </div>
        </article>`;

    } else if (template === 'ck-obsidian') {
      /* OBSIDIAN PLATE — bold black and gold over a packed stand. A cut-corner
         portrait with a gold edge, then a black plate: gold category tab,
         big condensed name (surname in gold), facts in ruled columns. */
      html = `
        <article class="tpl-ckx tpl-cko">
          <div class="cko-shot">${photoShell('cko-photo')}<i class="cko-edge"></i></div>
          <div class="cko-plate">
            <div class="cko-catrow"><span class="cko-cat" data-slot="player.category">CATEGORY</span><i></i></div>
            <div class="cko-name ckx-split" data-slot="player.name">PLAYER NAME</div>
            <div class="ckx-facts">
              <div class="ckx-fact"><span>AGE</span><strong data-slot="player.age">--</strong></div>
              <div class="ckx-fact"><span>ROLE</span><strong data-slot="player.role">--</strong></div>
              <div class="ckx-fact"><span>CITY</span><strong data-slot="player.city">--</strong></div>
            </div>
          </div>
        </article>`;

    } else if (template === 'ck-editorial') {
      /* EDITORIAL — the portrait fills the whole column over a ground at
         dusk; the name is set huge across the foot of the photo, surname in
         gold, with the facts on a gold rule beneath. */
      html = `
        <article class="tpl-ckx tpl-cke">
          ${photoShell('cke-photo')}
          <div class="cke-shade"></div>
          <div class="cke-cat" data-slot="player.category">CATEGORY</div>
          <div class="cke-copy">
            <div class="cke-name ckx-split" data-slot="player.name">PLAYER NAME</div>
            <div class="ckx-facts">
              <div class="ckx-fact"><span>AGE</span><strong data-slot="player.age">--</strong></div>
              <div class="ckx-fact"><span>ROLE</span><strong data-slot="player.role">--</strong></div>
              <div class="ckx-fact"><span>CITY</span><strong data-slot="player.city">--</strong></div>
            </div>
          </div>
        </article>`;

    } else if (template === 'ck-house') {
      /* FULL HOUSE — a packed stand behind a stadium scoreboard. The portrait
         sits inside a hexagonal LED medallion; the name burns on an amber
         board strip under a thin scanline sheen. */
      html = `
        <article class="tpl-ck tpl-ck-house">
          <div class="ckh-medal">
            <div class="ckh-ring" aria-hidden="true"></div>
            ${photoShell('ckh-photo')}
            <div class="ckh-scan" aria-hidden="true"></div>
          </div>
          <div class="ckh-board">
            <div class="ckh-strip"><span class="ckh-cat" data-slot="player.category">CATEGORY</span></div>
            <div class="ckh-name" data-slot="player.name">PLAYER NAME</div>
            ${MH}
          </div>
        </article>`;

    } else if (template === 'bd-smash') {
      /* SMASH — a dark hall, one player mid-jump. The portrait stands in an
         arched frame lifting off the court, feather strokes rising each side,
         name on a slim plate with an electric keyline. */
      html = `
        <article class="tpl-bd tpl-bd-smash">
          <div class="bds-feathers" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></div>
          <div class="bds-arch">
            ${photoShell('bds-photo')}
            <div class="bds-glow" aria-hidden="true"></div>
          </div>
          <div class="bds-plate">
            <div class="bds-cat" data-slot="player.category">CATEGORY</div>
            <div class="bds-name" data-slot="player.name">PLAYER NAME</div>
            ${MH}
          </div>
        </article>`;

    } else if (template === 'bd-net') {
      /* NET — the cord in close-up, lit warm. The portrait is a slanted panel
         cutting across the frame, the name riding the same angle so the whole
         card leans into the shot. */
      html = `
        <article class="tpl-bd tpl-bd-net">
          <div class="bdn-slant">${photoShell('bdn-photo')}</div>
          <div class="bdn-bar">
            <div class="bdn-cat" data-slot="player.category">CATEGORY</div>
            <div class="bdn-name" data-slot="player.name">PLAYER NAME</div>
          </div>
          ${MH}
        </article>`;

    } else if (template === 'bd-court') {
      /* COURT — a clean blue hall, empty courts. The portrait sits in a round
         shuttle: cork below, a ring of feathers turning around it, name set on
         a pale court-blue plate. */
      html = `
        <article class="tpl-bd tpl-bd-court">
          <div class="bdc-shuttle">
            <div class="bdc-ring" aria-hidden="true"></div>
            ${photoShell('bdc-photo')}
          </div>
          <div class="bdc-plate">
            <div class="bdc-name" data-slot="player.name">PLAYER NAME</div>
            <div class="bdc-cat" data-slot="player.category">CATEGORY</div>
            ${MH}
          </div>
        </article>`;

    } else if (template === 'pb-sunset') {
      /* SUNSET — golden hour on a resort court. The profile is an instant
         photo print pinned to the board, tilted, caption written beneath. */
      html = `
        <article class="tpl-pb tpl-pb-sun">
          <div class="pbs-clip"><i></i><b></b></div>
          <div class="pbs-print">
            ${photoShell('pbs-photo')}
            <div class="pbs-caption">
              <div class="pbs-name" data-slot="player.name">PLAYER NAME</div>
              <div class="pbs-cat" data-slot="player.category">CATEGORY</div>
              ${MH}
            </div>
          </div>
        </article>`;

    } else if (template === 'pb-press') {
      /* PRESS — a monochrome editorial spread. Oversized price typography,
         the player set small and precise to one side, hairline rules and a
         single volt accent lifted from the ball. */
      html = `
        <article class="tpl-pb tpl-pb-press">
          <div class="pbe-body">
            <div class="pbe-shot">${photoShell('pbe-photo')}</div>
            <h2 class="pbe-name" data-slot="player.name">PLAYER NAME</h2>
            <div class="pbe-hair"></div>
            <div class="pbe-cat" data-slot="player.category">CATEGORY</div>
            ${MH}
          </div>
        </article>`;

    } else if (template === 'pb-hall') {
      /* HALL — a framed portrait hung in an old indoor wooden court, lit by a
         single hanging lamp. Warm brass and cream against dark timber. */
      html = `
        <article class="tpl-pb tpl-pb-hall">
          <div class="pbh-lamp"><i></i><b></b></div>
          <div class="pbh-frame">
            <span class="pbh-corner pbh-tl"></span><span class="pbh-corner pbh-tr"></span>
            <span class="pbh-corner pbh-bl"></span><span class="pbh-corner pbh-br"></span>
            ${photoShell('pbh-photo')}
          </div>
          <div class="pbh-plaque">
            <div class="pbh-name" data-slot="player.name">PLAYER NAME</div>
            <div class="pbh-rule"><i></i><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="46"/><g class="pbh-holes"><circle cx="50" cy="26" r="7"/><circle cx="50" cy="74" r="7"/><circle cx="26" cy="50" r="7"/><circle cx="74" cy="50" r="7"/><circle cx="33" cy="33" r="6"/><circle cx="67" cy="33" r="6"/><circle cx="33" cy="67" r="6"/><circle cx="67" cy="67" r="6"/></g></svg><i></i></div>
            <div class="pbh-cat" data-slot="player.category">CATEGORY</div>
            ${MH}
          </div>
        </article>`;

    } else if (template === 'tt-table') {
      /* TABLE — the blue tournament table caught in low perspective, the white
         net running across the middle. The portrait rises from behind the table
         in a clean panel; the name reads on a scoreboard slab. Official, broadcast. */
      html = `
        <article class="tpl-tt tpl-tt-table">
          <div class="ttt-net" aria-hidden="true"><i></i><b></b></div>
          <div class="ttt-frame">
            ${photoShell('ttt-photo')}
            <div class="ttt-shadow" aria-hidden="true"></div>
          </div>
          <div class="ttt-board">
            <div class="ttt-cat" data-slot="player.category">CATEGORY</div>
            <div class="ttt-name" data-slot="player.name">PLAYER NAME</div>
            ${MH}
          </div>
        </article>`;

    } else if (template === 'tt-rally') {
      /* RALLY — a dark match hall, one orange ball frozen mid-flight trailing a
         light streak. The portrait sits inside a round medallion with a ball
         orbiting its rim; the name burns on a slim electric plate. */
      html = `
        <article class="tpl-tt tpl-tt-rally">
          <div class="ttr-streak" aria-hidden="true"><i></i><b></b></div>
          <div class="ttr-medal">
            <div class="ttr-ring" aria-hidden="true"><s></s></div>
            ${photoShell('ttr-photo')}
            <div class="ttr-glow" aria-hidden="true"></div>
          </div>
          <div class="ttr-plate">
            <div class="ttr-cat" data-slot="player.category">CATEGORY</div>
            <div class="ttr-name" data-slot="player.name">PLAYER NAME</div>
            ${MH}
          </div>
        </article>`;

    } else if (template === 'tt-blade') {
      /* BLADE — the card split like a paddle's two rubbers, red against black.
         The portrait sits on the red face, the name set editorial on the black,
         a thin blade-handle motif bridging the two. */
      html = `
        <article class="tpl-tt tpl-tt-blade">
          <div class="ttb-card">
            <div class="ttb-face">
              <div class="ttb-mark">TABLE TENNIS</div>
              ${photoShell('ttb-photo')}
            </div>
            <div class="ttb-plate">
              <div class="ttb-cat" data-slot="player.category">CATEGORY</div>
              <div class="ttb-name" data-slot="player.name">PLAYER NAME</div>
              <div class="ttb-handle" aria-hidden="true"></div>
              ${MH}
            </div>
          </div>
        </article>`;

    } else {
      html = `
        <article class="tpl-arena">
          ${photoShell('arena-photo')}
          <div class="arena-copy">
            <div class="category-badge" data-slot="player.category">CATEGORY</div>
            <div class="arena-plate">
              <div class="player-name" data-slot="player.name">PLAYER NAME</div>
              ${MH}
            </div>
          </div>
        </article>`;
    }

    playerZone.innerHTML = html;

    paintPlayer();
    fitPlayerCard();
  }


  /* ───────────── painting live values into slots ───────────── */
  function paintPlayer() {
    const p = state.player;
    setSlot('player.name', p && p.name ? p.name : 'AWAITING PLAYER');
    setSlot('player.id', p && p.id ? p.id : DASH);
    setSlot('player.category', p && p.category ? p.category : DASH);
    setSlot('player.role', p && p.role ? p.role : DASH);
    setSlot('player.age', p && p.age ? p.age : DASH);
    setSlot('player.style', p && p.style ? p.style : DASH);
    setSlot('player.secondary', p && p.secondary ? p.secondary : DASH);
    setSlot('player.city', p && p.city ? p.city : DASH);
    setSlot('player.musthave', p && p.musthave ? p.musthave : '');
    setSlot('player.base-price', money(state.auction.basePrice));
    setSlot('player.base-price-footer', money(state.auction.basePrice));
    // Hide the "must-have" highlight block entirely when the sheet has no such value.
    playerZone.querySelectorAll('[data-musthave-block]').forEach(el => {
      const val = (p && p.musthave || '').trim();
      el.style.display = val ? '' : 'none';
    });

    /* Pickleball chips/rails: drop entries with no value, and collapse
       duplicates — many sheets carry the same text in role and category. */
    const seenChip = new Set();
    playerZone.querySelectorAll('.pbh-meta span, .pbd-fact, .pbe-item, .ckx-fact').forEach(el => {
      const valEl = el.querySelector('strong, dd') || el;
      const val = valEl.textContent.replace(/\s+/g, ' ').replace(/--/g, '').trim();
      const key = val.replace(/[^A-Z0-9]/gi, '');
      if (!key || seenChip.has(key)) { el.style.display = 'none'; return; }
      seenChip.add(key);
      el.style.display = '';
    });

    // Cricket-Attax archetype badge + split nameplate (collector card)
    const arch = archetype(p && p.role);
    const card = playerZone.querySelector('.tpl-collector');
    if (card) {
      card.dataset.archetype = arch.key;
      card.style.setProperty('--arch-color', arch.color);
      const icon = card.querySelector('.ct-icon'); if (icon) icon.textContent = arch.icon;
      const label = card.querySelector('.ct-label'); if (label) label.textContent = arch.label;
      // split "VIRAT SHARMA" → first "VIRAT", surname "SHARMA" (Attax style)
      const nm = (p && p.name ? p.name : '').trim();
      const parts = nm.split(/\s+/);
      const first = card.querySelector('.collector-firstname');
      const title = card.querySelector('.collector-title');
      if (parts.length > 1 && first && title) {
        first.textContent = parts.slice(0, -1).join(' ');
        title.textContent = parts[parts.length - 1];
      } else if (first) {
        first.textContent = '';
      }
    }
    // Obsidian / Editorial: first names on one line, surname below in gold.
    playerZone.querySelectorAll('.ckx-split').forEach(el => {
      const parts = (p && p.name ? p.name : 'AWAITING PLAYER').trim().split(/\s+/);
      el.innerHTML = parts.length > 1
        ? `<span>${esc(parts.slice(0, -1).join(' '))}</span><span class="ckx-last">${esc(parts[parts.length - 1])}</span>`
        : `<span>${esc(parts[0] || '')}</span>`;
    });
    // Cricket cards: a name keeps its large size unless one word is wider than
    // its plate, in which case only that name shrinks (never mid-word breaks).
    playerZone.querySelectorAll('.ckg-name, .cko-name, .cke-name, .ckh-name, .player-name').forEach(el => {
      el.style.fontSize = '';
      let fs = parseFloat(getComputedStyle(el).fontSize) || 60;
      while (el.scrollWidth > el.clientWidth + 1 && fs > 36) {
        fs -= 3; el.style.setProperty('font-size', fs + 'px', 'important');
      }
    });
    paintPhoto();
    // Re-fit: the must-have line length changes the card height per player.
    fitPlayerCard();
  }

  /* Keep the price on one line inside the centre column. The column is
     narrower on the cricket layouts, so a four-digit price could otherwise
     spill into the side panels; it shrinks only as far as it must. */
  function fitPriceText() {
    const el = document.querySelector('.current-price');
    const zone = el && el.parentElement;
    if (!zone) return;
    el.style.fontSize = '';
    let fs = parseFloat(getComputedStyle(el).fontSize) || 162;
    while (el.offsetWidth > zone.clientWidth - 8 && fs > 70) {
      fs -= 6;
      el.style.fontSize = fs + 'px';
    }
  }

  let lastPrice = null;
  function paintAuction() {
    setSlot('auction.status', state.auction.status);
    setSlot('auction.current-price', money(state.auction.currentPrice));
    fitPriceText();
    setSlot('auction.increment', state.auction.increment ? `+ ${money(state.auction.increment)}` : '+ ₹ --');
    setSlot('auction.progress', state.tournament.progress);

    // subtle emphasis when the price actually changes
    if (lastPrice !== null && state.auction.currentPrice !== lastPrice) {
      document.querySelectorAll('[data-slot="auction.current-price"]').forEach(el => {
        el.classList.remove('price-pop');
        void el.offsetWidth;
        el.classList.add('price-pop');
      });
    }
    lastPrice = state.auction.currentPrice;

    // Leading bidder tag under the price — hidden until a team is on the bid.
    const tag = document.getElementById('bidderTag');
    if (tag) {
      const name = state.auction.bidderName;
      tag.hidden = !name;
      if (name) {
        const nameEl = document.getElementById('bidderName');
        if (nameEl) nameEl.textContent = name;
        const logoEl = document.getElementById('bidderLogo');
        if (logoEl) {
          const src = state.auction.bidderLogo || '';
          if (src) logoEl.src = src;
          logoEl.hidden = !src;
        }
        tag.style.setProperty('--bidder-color', state.auction.bidderColor || 'var(--accent)');
      }
    }
  }

  function paintTournament() {
    setSlot('tournament.name', state.tournament.name);
    setSlot('tournament.subtitle', state.tournament.subtitle);
    // Organisation name sits small above the event name; empty hides its line.
    const orgEls = document.querySelectorAll('[data-slot="tournament.org"]');
    orgEls.forEach(el => {
      el.textContent = state.tournament.org || '';
      el.style.display = state.tournament.org ? '' : 'none';
    });
    // Organisation logo replaces the placeholder mark on every screen.
    const markEls = document.querySelectorAll('[data-slot="tournament.logo"]');
    markEls.forEach(el => {
      if (state.tournament.logo) {
        el.innerHTML = '<img src="' + state.tournament.logo + '" alt="" style="width:100%;height:100%;object-fit:contain">';
        el.classList.add('has-logo');
      } else if (el.classList.contains('has-logo')) {
        el.innerHTML = '◉';
        el.classList.remove('has-logo');
      }
    });
    // 'presented by ORG' credit on the public stage.
    const credit = document.getElementById('presentedBy');
    if (credit) {
      if (state.tournament.org) {
        credit.innerHTML = 'presented by <b>' + state.tournament.org + '</b>';
        credit.style.display = '';
      } else { credit.style.display = 'none'; }
    }
    // Sponsor credit — absent entirely for an auction with no sponsor.
    paintSponsor('sponsorCredit', 'sponsorCreditLogo', 'sponsorCreditName');
  }

  // Shows a sponsor block when the auction has a sponsor name and/or logo, and
  // hides it when it has neither, so the same markup serves both cases.
  function paintSponsor(boxId, logoId, nameId) {
    const box = document.getElementById(boxId);
    if (!box) return;
    const name = state.tournament.sponsorName || '';
    const logo = state.tournament.sponsorLogo || '';
    const logoEl = document.getElementById(logoId);
    const nameEl = document.getElementById(nameId);
    if (logoEl) { if (logo) logoEl.src = logo; logoEl.hidden = !logo; }
    if (nameEl) nameEl.textContent = name;
    box.hidden = !(name || logo);
  }

  /* ── Welcome intro overlay (both screens, dismissed once) ──────────────
     Triggered by Go Live setting auction_state.show_intro='1'. Both the
     admin stage and the public projector read the flag by polling, so a
     single dismissal (or the safety timeout) clears it everywhere. */
  let introVisible = false;
  let introTimer = null;
  const introOverlay = document.getElementById('introOverlay');
  async function clearIntroFlag() {
    try {
      await fetch('/api/auction/state', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ show_intro: '' })
      });
    } catch (e) { /* non-fatal */ }
  }
  function hideIntro(alsoClearServer) {
    if (!introOverlay) return;
    introOverlay.classList.remove('is-visible');
    setTimeout(() => { introOverlay.style.display = 'none'; }, 600);
    introVisible = false;
    if (introTimer) { clearTimeout(introTimer); introTimer = null; }
    if (alsoClearServer) clearIntroFlag();
  }
  function showIntro() {
    if (!introOverlay || introVisible) return;
    const ev = document.getElementById('introEvent');
    const org = document.getElementById('introOrg');
    const logo = document.getElementById('introLogo');
    if (ev)  ev.textContent = state.tournament.name || 'LIVE AUCTION';
    if (org) org.textContent = state.tournament.org ? ('presented by ' + state.tournament.org) : '';
    if (logo) logo.innerHTML = state.tournament.logo
      ? '<img src="' + state.tournament.logo + '" alt="">'
      : '';
    paintSponsor('introSponsor', 'introSponsorLogo', 'introSponsorName');
    introOverlay.style.display = 'flex';
    void introOverlay.offsetWidth;
    introOverlay.classList.add('is-visible');
    introVisible = true;
    // Safety auto-dismiss so the public screen never gets stuck on the intro.
    introTimer = setTimeout(() => hideIntro(true), 9000);
  }
  function updateIntro() {
    if (state.showIntro && !introVisible) showIntro();
    else if (!state.showIntro && introVisible) hideIntro(false);
  }
  if (introOverlay) {
    // A click or any key dismisses for everyone.
    introOverlay.addEventListener('click', () => hideIntro(true));
    document.addEventListener('keydown', (e) => {
      if (introVisible && (e.key === ' ' || e.key === 'Enter' || e.key === 'Escape')) {
        e.preventDefault(); hideIntro(true);
      }
    });
  }

  const prevPurse = new Map();
  // The rows as last drawn. Redrawn only when they change: every screen
  // refreshes each few seconds, and a row replaced between a click's press
  // and release swallows that click (the auctioneer's bid for that team).
  let teamsHtml = null;
  function paintTeams() {
    if (!state.teams.length) {
      teamsHtml = null;
      teamRows.innerHTML = `<div class="team-empty">NO TEAMS CONFIGURED</div>`;
      return;
    }
    const html = state.teams.map((t, i) => {
      const color = t.color || TEAM_FALLBACK_COLORS[i % TEAM_FALLBACK_COLORS.length];
      const initials = String(t.name || '?').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || 'T';
      const logo = t.logo_url
        ? `<img src="${esc(t.logo_url)}" alt="${esc(t.name)}">`
        : esc(initials);
      // purse bar — how much of the original budget is still unspent
      const total = Number(t.total_budget) || 0;
      const rem = Number(t.remaining_budget) || 0;
      const pct = total > 0 ? Math.max(0, Math.min(100, (rem / total) * 100)) : 100;
      // The leading bidder's row is marked so every screen shows who is ahead.
      const leading = String(t.id) === String(state.auction.bidderId || '');
      return `
        <div class="team-row${leading ? ' team-leading' : ''}" style="--team-color:${esc(color)}" data-team-id="${esc(t.id)}">
          <div class="team-logo">${logo}</div>
          <div class="team-copy"><strong>${esc(t.name)}</strong><span>${leading ? 'leading bid' : 'remaining purse'}</span></div>
          <div class="team-purse">${money(t.remaining_budget)}</div>
          <div class="team-bar"><i style="width:${pct.toFixed(1)}%"></i></div>
        </div>`;
    }).join('');
    if (html !== teamsHtml) {
      teamsHtml = html;
      teamRows.innerHTML = html;
      // brief highlight on any purse that changed
      state.teams.forEach(t => {
        const before = prevPurse.get(t.id);
        if (before !== undefined && before !== t.remaining_budget) {
          const row = teamRows.querySelector(`[data-team-id="${CSS.escape(String(t.id))}"]`);
          if (row) { row.classList.add('team-flash'); setTimeout(() => row.classList.remove('team-flash'), 500); }
        }
        prevPurse.set(t.id, t.remaining_budget);
      });
    }
    fitTeamPanel();   // also after a template change, which restyles the same rows
  }

  function paintAll() {
    paintTournament();
    updateIntro();
    paintAuction();
    paintTeams();
    paintPlayer();

  }

  /* ───────────── result overlay (SOLD / UNSOLD) ───────────── */
  const resultOverlay = document.getElementById('resultOverlay');
  const resultBadge   = document.getElementById('resultBadge');
  const resultPlayer  = document.getElementById('resultPlayer');
  const resultDetail  = document.getElementById('resultDetail');
  const resultPrice   = document.getElementById('resultPrice');
  const resultPhoto   = document.getElementById('resultPhoto');
  let prevAuctionStatus = '';
  let resultAutoHide = null;
  const RESULT_OVERLAY_MS = 6000;   // how long SOLD / UNSOLD stays up

  function showResultOverlay(status, info) {
    if (!resultOverlay) return;
    resultOverlay.dataset.status = status;
    if (status === 'sold') {
      resultBadge.textContent  = 'SOLD';
      resultPlayer.textContent = info.player || '';
      resultDetail.textContent = info.teamName ? `TO   ${info.teamName.toUpperCase()}` : '';
      resultPrice.textContent  = info.price ? money(info.price) : '';
      resultOverlay.style.setProperty('--overlay-team-color', info.teamColor || '#10b981');
      const teamLogo = document.getElementById('resultTeamLogo');
      if (teamLogo) {
        if (info.teamLogo) teamLogo.src = info.teamLogo;
        teamLogo.hidden = !info.teamLogo;
      }
    } else {
      const teamLogo = document.getElementById('resultTeamLogo');
      if (teamLogo) teamLogo.hidden = true;
      resultBadge.textContent  = 'UNSOLD';
      resultPlayer.textContent = info.player || '';
      resultDetail.textContent = '';
      resultPrice.textContent  = '';
      resultOverlay.style.removeProperty('--overlay-team-color');
    }
    if (info.photo) {
      resultPhoto.style.backgroundImage = `url('${info.photo}')`;
      resultPhoto.style.display = '';
    } else {
      resultPhoto.style.backgroundImage = '';
      resultPhoto.style.display = 'none';
    }
    // The celebration plays, then clears itself so the board stays readable
    // while the operator lines up the next lot.
    clearTimeout(resultAutoHide);
    resultAutoHide = setTimeout(hideResultOverlay, RESULT_OVERLAY_MS);
    resultOverlay.style.display = 'flex';
    resultOverlay.removeAttribute('hidden');
    void resultOverlay.offsetWidth; // reflow for animation
    resultOverlay.classList.add('result-overlay--visible');
  }

  function hideResultOverlay() {
    if (!resultOverlay) return;
    clearTimeout(resultAutoHide);
    if (resultOverlay.style.display === 'none') return;
    resultOverlay.classList.remove('result-overlay--visible');
    // Fall back to a timer — transitionend never fires if the element is
    // already transparent or the transition is interrupted.
    const done = () => {
      resultOverlay.style.display = 'none';
      resultOverlay.setAttribute('hidden', '');
    };
    let settled = false;
    const once = () => { if (!settled) { settled = true; done(); } };
    resultOverlay.addEventListener('transitionend', once, { once: true });
    setTimeout(once, 600);
  }

  /* ───────────── live data ─────────────
     Same endpoint the existing /live spectator screen uses. Read-only. */
  function ingest(data) {
    const cfg = data.config || {};
    const st = data.auction_state || {};
    liveState = st;
    liveConfig = cfg;
    const stats = data.stats || null;

    state.tournament.name = (cfg.event_name || 'LIVE AUCTION').toUpperCase();
    state.tournament.org = (cfg.organisation_name || '').toUpperCase();
    state.tournament.logo = cfg.org_logo || '';
    state.tournament.sponsorName = (cfg.sponsor_name || '').toUpperCase();
    state.tournament.sponsorLogo = cfg.sponsor_logo || '';
    state.showIntro = (st.show_intro === '1' || st.show_intro === 1);
    state.tournament.progress = stats && stats.total ? `${stats.sold} / ${stats.total}` : '-- / --';

    let attrs = {};
    if (st.attributes) {
      try { attrs = typeof st.attributes === 'string' ? JSON.parse(st.attributes) : st.attributes; }
      catch (_) { attrs = {}; }
    }

    const rowName = (st.current_player || '').trim();
    if (rowName) {
      const realName = attrName(attrs);
      state.player = {
        name: (realName || rowName).toUpperCase(),
        id: realName ? rowName : (attrFind(attrs, /lot|^id$|player\s*id|code|s\.?\s*no|serial/i) || ''),
        category: (st.category || '').toUpperCase(),
        photo: st.photo_url || '',
        role: (attrFind(attrs, /role|position/i) || '').toUpperCase(),
        age: attrFind(attrs, /age/i) || '',
        style: (attrFind(attrs, /batting|\bbat\b|style/i) || '').toUpperCase(),
        secondary: (attrFind(attrs, /bowling|\bbowl\b/i) || '').toUpperCase(),
        city: (attrFind(attrs, /city|town|location|state|country|club/i) || '').toUpperCase(),
        // "What makes you a must-have player" — the single highlight line shown
        // on the card. Match common column names, else fall back to a strength.
        musthave: (attrFind(attrs, /must.?have|must.?buy|x.?factor|usp|standout|stand.?out|special|strength|strong.?point|highlight|why.*(pick|buy|want)|superpower|super.?power|key.?trait/i) || ''),
        // Everything else the sheet carried, so templates can show real columns
        // instead of hard-coded fields the file may not have.
        attrs: attrs,
      };
      state.auction.status = 'CURRENT PLAYER';
    } else {
      state.player = null;
      state.auction.status = 'WAITING FOR PLAYER';
    }

    state.auction.currentPrice = rowName ? (parseFloat(st.current_bid) || 0) : null;
    state.auction.basePrice = rowName ? (parseFloat(st.base_price) || 0) : null;
    // The step the next raise adds: set by the player's category and the bid.
    state.auction.increment = rowName
      ? BidRules.stepAt(BidRules.ruleFor(BidRules.parse(cfg), st.category), state.auction.currentPrice || 0)
      : null;
    // Leading bidder — set when the auctioneer clicks a team row to raise the bid.
    state.auction.bidderId = rowName ? (st.bidder_team_id || '') : '';
    state.auction.bidderName = rowName ? (st.bidder_team_name || '') : '';
    state.auction.bidderColor = rowName ? (st.bidder_team_color || '') : '';
    state.auction.bidderLogo = rowName ? (st.bidder_team_logo || '') : '';

    state.teams = (data.teams || []).map(t => ({
      id: t.id, name: String(t.name || '').toUpperCase(),
      color: t.color, logo_url: t.logo_url,
      remaining_budget: t.remaining_budget,
      total_budget: t.total_budget,
      squad: Array.isArray(t.players) ? t.players.length : 0,
    }));

    // Pool data for the progress bar, "up next" lots and the sold ticker
    if (stats) {
      state.stats = {
        total: stats.total || 0, sold: stats.sold || 0,
        unsold: stats.unsold || 0, passed: stats.passed || 0, spent: stats.spent || 0,
      };
    }
    // sold_players already carries team_name / team_color from the JOIN
    state.soldPlayers = (data.sold_players || []).slice(0, 6).map(p => ({
      name: String(p.name || ''),
      price: p.sold_price,
      team: String(p.team_name || ''),
      color: p.team_color || '#64748b',
    }));

    // Apply stage settings from admin panel
    // Until the stage's own sport is chosen, the sport picked in the setup
    // wizard: otherwise the stage opened in a generic look and changed to the
    // sport's look at the first draw, in front of the audience.
    const newSport = (st.auction_sport || cfg.sport_theme || '').toLowerCase();
    const newMode = st.auction_template_mode || 'fixed';
    const rawFixed = st.auction_template || 'arena';
    const newFixed = PB_ALIAS[rawFixed] || rawFixed;   // map retired template names

    if (newSport && SPORTS.includes(newSport) && newSport !== stageSport) {
      stageSport = newSport;
      setSport(newSport, { applyDefaultBg: !bgManual });
    }
    stageTemplateMode = newMode;
    stageFixedTemplate = newFixed;

    // Resolve which template to show based on mode and player change. In a
    // multi auction the player's own preferred sport (if the sheet names one)
    // is resolved here too, via pickStageForPlayer / effectiveSportFor.
    const currentPlayerName = state.player ? state.player.name : null;
    const playerJustChanged = currentPlayerName !== null && currentPlayerName !== prevPlayerName;
    if (playerJustChanged) {
      prevPlayerName = currentPlayerName;
      const c = pickStageForPlayer(state.player);
      applyStageChoice(c.sport, c.template);
    } else if (currentPlayerName && stageTemplateMode === 'fixed') {
      // Same player still on the block, fixed mode: re-resolve without the
      // random/sequential side effects, and re-apply only if the admin's
      // change actually moved the sport or template (no per-poll flicker).
      const { sport, overridden } = effectiveSportFor(state.player);
      const pool = SPORT_TEMPLATES[sport] || TEMPLATES;
      const template = overridden ? pool[0] : resolveFixedTemplate();
      if (sport !== stage.dataset.sport || template !== stage.dataset.template) {
        applyStageChoice(sport, template);
      }
    } else if (!currentPlayerName && prevPlayerName !== null) {
      prevPlayerName = null;
    } else if (!currentPlayerName && stageTemplateMode === 'fixed' && resolveFixedTemplate() !== stage.dataset.template) {
      setTemplate(resolveFixedTemplate());
    }

    // SOLD / UNSOLD overlay
    const auctionStatus = st.auction_status || '';
    if (auctionStatus !== prevAuctionStatus) {
      prevAuctionStatus = auctionStatus;
      if (auctionStatus === 'sold') {
        showResultOverlay('sold', {
          player:    st.last_sold_player    || '',
          price:     parseFloat(st.last_sold_price) || 0,
          teamName:  st.last_sold_team_name  || '',
          teamColor: st.last_sold_team_color || '#10b981',
          teamLogo:  st.last_sold_team_logo  || '',
          photo:     st.last_sold_photo      || '',
        });
      } else if (auctionStatus === 'passed') {
        showResultOverlay('passed', {
          player: st.last_passed_player || '',
          photo:  st.last_passed_photo  || '',
        });
      } else if (auctionStatus === '') {
        hideResultOverlay();
      }
    }
  }

  /* Preview-only sample values from the real sample_players_with_photos_25
     sheet (real photos + real roles). NEVER active unless the URL says
     ?demo=1 — nothing is written to the database and no auction state is
     touched. `?demo=1&p=N` shows player N; `?demo=1&cycle=1` rotates through
     them every few seconds for a hands-off showcase. */
  const DEMO_PLAYERS = [{"id":"PL-001","name":"Virat Sharma","age":28,"role":"Top-Order Batsman","basePrice":100,"photo":"https://randomuser.me/api/portraits/men/32.jpg"},{"id":"PL-002","name":"Rohit Verma","age":34,"role":"Opening Batsman","basePrice":90,"photo":"https://randomuser.me/api/portraits/men/44.jpg"},{"id":"PL-003","name":"Jasprit Patel","age":26,"role":"Fast Bowler","basePrice":95,"photo":"https://randomuser.me/api/portraits/men/67.jpg"},{"id":"PL-004","name":"Hardik Mehta","age":27,"role":"All-Rounder","basePrice":85,"photo":"https://randomuser.me/api/portraits/men/75.jpg"},{"id":"PL-005","name":"Rishabh Singh","age":23,"role":"Wicketkeeper-Batsman","basePrice":80,"photo":"https://randomuser.me/api/portraits/men/86.jpg"},{"id":"PL-006","name":"Shubman Kumar","age":22,"role":"Top-Order Batsman","basePrice":75,"photo":"https://randomuser.me/api/portraits/men/22.jpg"},{"id":"PL-007","name":"Ravindra Joshi","age":32,"role":"Spin All-Rounder","basePrice":85,"photo":"https://randomuser.me/api/portraits/men/15.jpg"},{"id":"PL-008","name":"Kuldeep Shah","age":25,"role":"Spin Bowler","basePrice":60,"photo":"https://randomuser.me/api/portraits/men/51.jpg"},{"id":"PL-009","name":"Mohammed Rao","age":29,"role":"Pace Bowler","basePrice":70,"photo":"https://randomuser.me/api/portraits/men/61.jpg"},{"id":"PL-010","name":"Suryakumar Reddy","age":31,"role":"Middle-Order Batsman","basePrice":90,"photo":"https://randomuser.me/api/portraits/men/71.jpg"},{"id":"PL-011","name":"Yashasvi Nair","age":19,"role":"Opening Batsman","basePrice":50,"photo":"https://randomuser.me/api/portraits/men/11.jpg"},{"id":"PL-012","name":"Sanju Das","age":28,"role":"Wicketkeeper-Batsman","basePrice":65,"photo":"https://randomuser.me/api/portraits/men/29.jpg"},{"id":"PL-013","name":"Arshdeep Sen","age":24,"role":"Left-Arm Fast Bowler","basePrice":65,"photo":"https://randomuser.me/api/portraits/men/41.jpg"},{"id":"PL-014","name":"Rinku Roy","age":25,"role":"Finisher / Batsman","basePrice":55,"photo":"https://randomuser.me/api/portraits/men/58.jpg"},{"id":"PL-015","name":"Smriti Banerjee","age":26,"role":"Opening Batsman","basePrice":95,"photo":"https://randomuser.me/api/portraits/women/44.jpg"},{"id":"PL-016","name":"Harmanpreet Mukherjee","age":33,"role":"All-Rounder","basePrice":95,"photo":"https://randomuser.me/api/portraits/women/65.jpg"},{"id":"PL-017","name":"Shafali Chatterjee","age":18,"role":"Power Batsman","basePrice":70,"photo":"https://randomuser.me/api/portraits/women/28.jpg"},{"id":"PL-018","name":"Jemimah Iyer","age":22,"role":"Top-Order Batsman","basePrice":75,"photo":"https://randomuser.me/api/portraits/women/79.jpg"},{"id":"PL-019","name":"Deepti Iyengar","age":25,"role":"Spin All-Rounder","basePrice":80,"photo":"https://randomuser.me/api/portraits/women/12.jpg"},{"id":"PL-020","name":"Renuka Pillai","age":27,"role":"Pace Bowler","basePrice":70,"photo":"https://randomuser.me/api/portraits/women/33.jpg"},{"id":"PL-021","name":"Richa Menon","age":20,"role":"Wicketkeeper-Finisher","basePrice":65,"photo":"https://randomuser.me/api/portraits/women/48.jpg"},{"id":"PL-022","name":"Radha Nambiar","age":23,"role":"Spin Bowler","basePrice":60,"photo":"https://randomuser.me/api/portraits/women/59.jpg"},{"id":"PL-023","name":"Pooja Kulkarni","age":24,"role":"Medium Pacer","basePrice":55,"photo":"https://randomuser.me/api/portraits/women/68.jpg"},{"id":"PL-024","name":"Yastika Deshmukh","age":22,"role":"Wicketkeeper-Batsman","basePrice":50,"photo":"https://randomuser.me/api/portraits/women/76.jpg"},{"id":"PL-025","name":"Harleen Patil","age":25,"role":"All-Rounder","basePrice":60,"photo":"https://randomuser.me/api/portraits/women/89.jpg"}];
  const DEMO_TEAMS = [
    { id: 1, name: 'Blue Titans',    color: '#3f82ff', total_budget: 1000, remaining_budget: 720 },
    { id: 2, name: 'Red Warriors',   color: '#ee5361', total_budget: 1000, remaining_budget: 540 },
    { id: 3, name: 'Green Strikers', color: '#22be88', total_budget: 1000, remaining_budget: 875 },
    { id: 4, name: 'Golden XI',      color: '#f0a11b', total_budget: 1000, remaining_budget: 640 },
  ];
  const CITY_POOL = ['Mumbai','Delhi','Pune','Bengaluru','Chennai','Kolkata','Hyderabad','Jaipur'];
  const BAT_POOL = ['Right Handed','Left Handed'];

  function demoPayload(i) {
    const p = DEMO_PLAYERS[((i % DEMO_PLAYERS.length) + DEMO_PLAYERS.length) % DEMO_PLAYERS.length];
    const arch = archetype(p.role);
    const bowling = arch.key === 'batsman' || arch.key === 'keeper' ? '—'
      : (/spin/i.test(p.role) ? 'Right-arm Off Spin' : /left/i.test(p.role) ? 'Left-arm Fast' : 'Right-arm Medium');
    return {
      config: { event_name: 'Society Auction 2026', bid_increment: 5 },
      auction_state: {
        current_player: p.id, current_bid: p.basePrice, base_price: p.basePrice,
        category: p.age <= 19 ? 'Under-19' : (p.age >= 30 ? 'Senior Pro' : 'Open'),
        photo_url: p.photo,
        attributes: {
          Name: p.name, Age: String(p.age), Role: p.role,
          Batting: BAT_POOL[i % 2], Bowling: bowling, City: CITY_POOL[i % CITY_POOL.length],
        },
      },
      teams: DEMO_TEAMS,
      stats: { sold: (i % DEMO_PLAYERS.length), total: DEMO_PLAYERS.length },
    };
  }

  const _dp = new URLSearchParams(location.search);
  const demoMode = _dp.get('demo') === '1';
  const demoCycle = _dp.get('cycle') === '1';
  let demoIndex = Math.max(0, (parseInt(_dp.get('p'), 10) || 1) - 1);

  // fresh: just after this screen changed something (see LiveFeed.get).
  async function poll(fresh) {
    if (demoMode) {
      ingest(demoPayload(demoIndex));
      if (demoCycle) demoIndex++;
      state.connected = true; stage.dataset.connected = '1'; paintAll();
      return;
    }
    try {
      ingest(await LiveFeed.get(fresh));
      state.connected = true;
    } catch (_) {
      state.connected = false;
    }
    stage.dataset.connected = state.connected ? '1' : '0';
    paintAll();
  }

  /* Bid timer: counts down to the moment the server set, which every screen
     shares; each new bid restarts it (set_auction_state). */
  const stageTimer = document.getElementById('stageTimer');
  const stageTimerSecs = document.getElementById('stageTimerSecs');
  const stageTimerBar = document.getElementById('stageTimerBar');
  function paintTimer() {
    const left = liveState.current_player && window.LiveFeed ? window.LiveFeed.timerLeft(liveState) : null;
    const total = Number(liveState.timer_seconds) || 0;
    const on = left !== null && total > 0;
    if (stageTimer) {
      stageTimer.hidden = !on;
      if (on) {
        const text = left > 0 ? String(Math.ceil(left)) : 'TIME';
        if (stageTimerSecs.textContent !== text) stageTimerSecs.textContent = text;
        stageTimer.classList.toggle('urgent', left <= 5);
        stageTimerBar.style.transform = 'scaleX(' + Math.max(0, Math.min(1, left / total)) + ')';
      }
    }
    // The last sale's share card, from the admin bar between players.
    const card = document.getElementById('adminCardBtn');
    if (card) {
      const id = liveState.last_sold_player_id || '';
      card.hidden = !id;
      if (id && card.getAttribute('href') !== '/card/' + id) card.setAttribute('href', '/card/' + id);
    }
    // A team owner's phone bid waiting for the auctioneer, and the phone
    // bidding setting.
    const request = document.getElementById('adminBidRequest');
    if (request) {
      let waiting = null;
      try { waiting = liveState.bid_request ? JSON.parse(liveState.bid_request) : null; } catch (e) { waiting = null; }
      request.hidden = !(waiting && liveState.current_player);
      if (waiting) {
        document.getElementById('adminBidRequestTeam').textContent = waiting.team_name;
        document.getElementById('adminBidRequestAmount').textContent = money(waiting.amount);
      }
    }
    const phoneBids = document.getElementById('adminPhoneBids');
    if (phoneBids && document.activeElement !== phoneBids) phoneBids.value = liveConfig.team_bidding || 'off';
    const btn = document.getElementById('adminTimerBtn');
    if (btn) {
      const label = liveState.timer_ends_at ? 'Stop Timer' : 'Start Timer';
      if (btn.textContent !== label) btn.textContent = label;
    }
  }
  // A timer, not animation frames: a projector or streaming PC that throttles
  // frames for a background window must still count down.
  setInterval(paintTimer, 100);

  /* ───────────── controls (preview only — never on the public screen) ───────────── */
  function setTemplate(template) {
    if (!TEMPLATES.includes(template)) return;
    stage.dataset.template = template;
    if (templateSelect) templateSelect.value = template;
    renderTemplate(template);
    // Sport backdrop, unless the operator has picked one by hand. Templates
    // that own their photograph paint it from CSS and ignore this.
    if (!bgManual) {
      const sport = stage.dataset.sport || 'cricket';
      setBackground(SPORT_DEFAULT_BG[sport] || 'none');
    }
  }

  function setSport(sport, { applyDefaultBg = true } = {}) {
    if (!SPORTS.includes(sport)) return;
    stage.dataset.sport = sport;
    if (sportSelect) sportSelect.value = sport;
    if (applyDefaultBg) setBackground(SPORT_DEFAULT_BG[sport] || 'none');
  }

  function setBackground(bg) {
    if (!BACKGROUNDS.includes(bg)) return;
    if (bg === 'none') delete stage.dataset.bg;
    else stage.dataset.bg = bg;
    if (bgSelect) bgSelect.value = bg;
  }

  function fitStage() {
    // The admin controls float over the stage as a compact bottom-right card,
    // so the canvas gets the FULL window — the player template runs full screen.
    const panel = document.getElementById('adminPanel');
    const panelH = (panel && panel.style.display !== 'none') ? panel.offsetHeight : 0;
    const availH = Math.max(200, window.innerHeight);
    const scale = Math.min(window.innerWidth / 1920, availH / 1080);
    stage.style.top = (availH / 2) + 'px';
    stage.style.transform = `translate(-50%,-50%) scale(${scale})`;
    document.documentElement.style.setProperty('--admin-h', panelH + 'px');
    // Keep the stage content clear of the floating controls. The panel is in
    // real pixels, the grid in 1920x1080 stage units — convert with the scale.
    const clear = panelH ? Math.min(320, Math.round((panelH + 26) / scale)) : 44;
    document.documentElement.style.setProperty('--grid-bottom', clear + 'px');
    fitPlayerCard();
    fitTeamPanel();
  }

  /* Shrink the teams panel when it is taller than the space beside the
     player. With eight or more teams, or with the admin controls taking the
     bottom of the screen, the last teams otherwise sat under the controls or
     off the stage (8 teams on a laptop: the eighth was hidden). */
  function fitTeamPanel() {
    const panel = document.querySelector('.purse-panel');
    const grid = panel && panel.parentElement;
    if (!panel || !grid) return;
    panel.style.zoom = '';
    // The panel can be stretched to the grid and clip its own rows, so its
    // content height (scrollHeight) is what must fit. The rows share the
    // panel's height too, and with many teams a row ends up shorter than its
    // name and label, cutting the label in half: count that shortfall.
    let short = 0;
    panel.querySelectorAll('.team-row').forEach(row => {
      const cs = getComputedStyle(row);
      const content = Math.max(0, ...Array.from(row.children, c => c.offsetHeight));
      short += Math.max(0, content + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) - row.clientHeight);
    });
    const avail = grid.clientHeight, need = Math.max(panel.offsetHeight, panel.scrollHeight) + short;
    if (avail && need > avail) panel.style.zoom = (avail / need).toFixed(3);
  }
  window.__fitTeamPanel = fitTeamPanel;

  /* Shrink the player card if it is taller/wider than its zone, so the photo
     stays fully visible and vertically centred for every template and any
     photo aspect. `zoom` is used rather than `transform` because several
     templates already use transform for rotation/scale. */
  function fitPlayerCard() {
    const zone = document.getElementById('playerZone');
    const art = zone && zone.firstElementChild;
    if (!art) return;
    art.style.zoom = '';
    const zh = zone.clientHeight, zw = zone.clientWidth;
    const ah = art.offsetHeight, aw = art.offsetWidth;
    if (!zh || !zw || !ah || !aw) return;
    // Cards with a fixed design size may also be scaled UP to fill the column.
    // The target comes from the design size, not from the live content, so the
    // photo is the same size for every player; the live measurement can only
    // pull it down (a very long name or detail line).
    const design = FIT_UP[stage.dataset.template];
    const fitNow = Math.min(zh / ah, zw / aw);
    const s = design ? Math.min(1.6, zw / design[0], zh / design[1], fitNow)
                     : Math.min(1, fitNow);
    if (Math.abs(s - 1) > 0.001) art.style.zoom = s;
  }
  // [width, height] a template is designed at, for those that scale up.
  const FIT_UP = { arena: [468, 690] };
  window.__fitPlayerCard = fitPlayerCard;
  // Expose so the admin panel can re-fit after it becomes visible / changes height
  window.__fitStage = fitStage;

  window.addEventListener('resize', fitStage);
  // Web fonts change text widths (and so how team names wrap): fit again once loaded.
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitStage);
  if (sportSelect) sportSelect.addEventListener('change', e => setSport(e.target.value));
  if (templateSelect) templateSelect.addEventListener('change', e => setTemplate(e.target.value));
  if (bgSelect) bgSelect.addEventListener('change', e => { bgManual = true; setBackground(e.target.value); });

  document.addEventListener('keydown', async (e) => {
    const k = e.key.toLowerCase();
    if (k === 'd') debugPanel.hidden = !debugPanel.hidden;
    if (k === 'f') {
      try {
        if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
        else await document.exitFullscreen();
      } catch (_) {}
    }
    const n = Number(e.key);
    if (n >= 1 && n <= 5) setTemplate(TEMPLATES[n - 1]);
  });

  /* URL configuration so an operator can bookmark a specific display:
     ?template=collector&sport=cricket  (?preview=1 reveals the panel) */
  const params = new URLSearchParams(location.search);
  if (params.get('preview') === '1') debugPanel.hidden = false;

  fitStage();
  setSport(params.get('sport') || 'cricket');
  if (params.get('bg')) setBackground(params.get('bg'));   // explicit override wins
  setTemplate(params.get('template') || 'arena');
  paintAll();
  poll();
  // Demo cycle advances slowly for a hands-off showcase; live mode polls at 2s,
  // and shows a change the server pushes at once.
  setInterval(poll, (demoMode && demoCycle) ? 5000 : 2000);
  if (!demoMode) window.addEventListener('livefeed', poll);

  // ═══════════════════════════════════════════════════════════
  // ADMIN CONTROL PANEL — only active when ?admin=1 is in URL
  // Full auction management: player select, bid, sell, pass, undo
  // ═══════════════════════════════════════════════════════════
  if (params.get('admin') === '1') {
    const $ = id => document.getElementById(id);
    const adminPanel      = $('adminPanel');
    const adminIdle       = $('adminIdle');
    const adminActive     = $('adminActive');
    const adminPlayerCat  = $('adminPlayerCat');
    const adminPlayerName = $('adminPlayerName');
    const adminBidDisplay = $('adminBidDisplay');
    const adminBidDec     = $('adminBidDec');
    const adminBidInc     = $('adminBidInc');
    const adminBidMinus10 = $('adminBidMinus10');
    const adminBidPlus10  = $('adminBidPlus10');
    const adminBidPlus25  = $('adminBidPlus25');
    const adminTeamSel    = $('adminTeamSel');
    const adminPassBtn    = $('adminPassBtn');
    const adminSoldBtn    = $('adminSoldBtn');
    const adminNextBtn    = $('adminNextBtn');
    const adminRandomBtn  = $('adminRandomBtn');
    const adminPickBtn    = $('adminPickBtn');
    const adminUndoBtn    = $('adminUndoBtn');
    const adminUndoBtn2   = $('adminUndoBtn2');
    const adminSportSel   = $('adminSportSel');
    const adminTemplateSel= $('adminTemplateSel');
    const adminStats      = $('adminStats');
    const playerPickModal = $('playerPickModal');
    const playerPickList  = $('playerPickList');
    const playerPickSearch= $('playerPickSearch');
    const playerPickClose = $('playerPickClose');
    const modalRandomBtn  = $('modalRandomBtn');
    const adminSpinBtn    = $('adminSpinBtn');
    const adminUnsoldSpin = $('adminUnsoldSpinBtn');
    const adminMuteBtn    = $('adminMuteBtn');
    const confettiLayer   = $('confettiLayer');
    const spinModal       = $('spinModal');
    const spinWheel       = $('spinWheel');
    const spinList        = $('spinList');
    const spinTitle       = $('spinTitle');
    const spinSideTitle   = $('spinSideTitle');
    const spinAll         = $('spinAll');
    const spinGo          = $('spinGo');
    const spinConfirm     = $('spinConfirm');
    const spinClose       = $('spinClose');
    const spinResult      = $('spinResult');
    const adminDrawCat    = $('adminDrawCat');
    const spinCat         = $('spinCat');

    if (!adminPanel) { console.warn('Admin panel elements not found'); return; }
    adminPanel.style.display = 'block';
    // Re-fit the stage now that the native-size admin bar occupies the bottom
    fitStage();
    // The bar changes height when swapping idle <-> active; keep the stage in sync
    if (window.ResizeObserver) new ResizeObserver(() => fitStage()).observe(adminPanel);

    let adminBid = 0;
    let adminPricing = BidRules.parse({});
    let adminPlayer = null;
    // Team currently holding the top bid. Cleared whenever a new player is
    // staged, sold or passed, so a stale bidder never shows on the screens.
    let adminBidder = null;
    let adminTeams = [];
    let adminUnsoldPlayers = [];
    let adminTotalPlayers = 0;
    let adminSoldCount = 0;
    let adminCatRules = [];
    // Category Spin Draw and Random Draw pick from ('' = every category);
    // static/draw_order.js moves it on when the category runs out.
    let drawCategory = '';
    let drawCategoryChangedAt = 0;

    /* ═══════════ SOUND ENGINE ═══════════
       Synthesized with the Web Audio API — no sound files. Frequencies and
       waveforms match the documented behaviour: rising beep on a bid change,
       a four-note arpeggio on a sale, an anticipation sweep on a draw, a tick
       on clicks and a falling sawtooth on undo. */
    let audioOn = localStorage.getItem('pbAudioOn') !== '0';
    let audioCtx = null;
    function ac() {
      if (!audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        audioCtx = new AC();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return audioCtx;
    }
    function tone(freq, endFreq, dur, type, gain, delay) {
      if (!audioOn) return;
      const c = ac(); if (!c) return;
      try {
        const t0 = c.currentTime + (delay || 0);
        const o = c.createOscillator(), g = c.createGain();
        o.connect(g); g.connect(c.destination);
        o.type = type || 'sine';
        o.frequency.setValueAtTime(freq, t0);
        if (endFreq && endFreq !== freq) o.frequency.exponentialRampToValueAtTime(endFreq, t0 + dur);
        g.gain.setValueAtTime(gain == null ? 0.2 : gain, t0);
        g.gain.exponentialRampToValueAtTime(0.01, t0 + dur);
        o.start(t0); o.stop(t0 + dur);
      } catch (e) { /* audio is a nicety — never break the auction for it */ }
    }
    // Sound effects removed by request — no-op stubs keep the call sites valid.
    const SFX = { bid(){}, draw(){}, click(){}, undo(){}, sold(){} };
    // Voice commentary removed by request — no-op stub keeps call sites valid.
    function say() {}
    function renderMute() {
      if (!adminMuteBtn) return;
      adminMuteBtn.textContent = audioOn ? 'SOUND ON' : 'SOUND OFF';
      adminMuteBtn.classList.toggle('is-muted', !audioOn);
    }
    if (adminMuteBtn) {
      renderMute();
      adminMuteBtn.onclick = () => {
        audioOn = !audioOn;
        localStorage.setItem('pbAudioOn', audioOn ? '1' : '0');
        if (!audioOn && window.speechSynthesis) window.speechSynthesis.cancel();
        renderMute();
        if (audioOn) SFX.click();
      };
    }

    /* ═══════════ CONFETTI ═══════════ */
    const CONFETTI_COLORS = ['#f5b72e','#10b981','#3b82f6','#ef4444','#a855f7','#f97316','#facc15','#22d3ee'];
    function confetti() {
      if (!confettiLayer) return;
      confettiLayer.innerHTML = '';
      const frag = document.createDocumentFragment();
      for (let i = 0; i < 90; i++) {
        const d = document.createElement('i');
        const size = 6 + Math.random() * 8;
        d.style.cssText =
          `left:${Math.random() * 100}%;width:${size}px;height:${size}px;` +
          `background:${CONFETTI_COLORS[i % CONFETTI_COLORS.length]};` +
          `border-radius:${Math.random() > 0.5 ? '50%' : '2px'};` +
          `animation-duration:${1.4 + Math.random()}s;animation-delay:${Math.random() * 0.5}s;`;
        frag.appendChild(d);
      }
      confettiLayer.appendChild(frag);
      setTimeout(() => { confettiLayer.innerHTML = ''; }, 2500);
    }

    /* ── toast notifications (no alert/confirm — blocked in popups) ── */
    let toastEl = null, toastTimer = null;
    function toast(msg, type) {
      if (!toastEl) {
        toastEl = document.createElement('div');
        toastEl.style.cssText = 'position:fixed;bottom:140px;left:50%;transform:translateX(-50%);color:#fff;padding:12px 28px;border-radius:10px;font:700 15px/1.3 Inter,sans-serif;z-index:9999;pointer-events:none;transition:opacity .3s;box-shadow:0 8px 30px #0008;letter-spacing:.04em;text-align:center';
        document.body.appendChild(toastEl);
      }
      toastEl.textContent = msg;
      toastEl.style.background = type === 'err' ? '#991b1b' : type === 'ok' ? '#166534' : '#1e293b';
      toastEl.style.opacity = '1';
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; }, 2800);
    }

    /* When this screen last changed the bar itself (drew, sold, passed,
       undid…). An answer the server gave before that is older than the bar:
       acted on, it put a player just sold or passed back on the bar. */
    let localBarAt = 0;
    // fromServer: the server's state moved the bar, not the auctioneer here.
    function showIdle(fromServer) {
      if (!fromServer) localBarAt = Date.now();
      adminIdle.style.display = '';
      adminActive.style.display = 'none';
      adminPlayer = null;
      adminBidder = null;      // no player on the block, so no leading bid
    }

    function showActive(player, bid, fromServer) {
      if (!fromServer) localBarAt = Date.now();
      // A different player on the block means the previous bidder is stale,
      // and so is the team chosen for SOLD: left on the last buyer, SOLD
      // gave a player nobody bid on to that team. (A bid already made for
      // this player is picked up again by syncAdminBid.)
      if (!adminPlayer || String(adminPlayer.id) !== String(player.id)) {
        adminBidder = null;
        if (adminTeamSel) adminTeamSel.value = '';
      }
      adminPlayer = player;
      adminBid = bid;
      // adminPlayerCat/adminPlayerName labels were removed from the admin bar
      // in the template redesign (bid + actions now share one control panel).
      if (adminPlayerCat)  adminPlayerCat.textContent  = (player.category || '').toUpperCase();
      if (adminPlayerName) adminPlayerName.textContent = (player.name || '').toUpperCase();
      adminBidDisplay.value = adminBid;
      renderBidButtons();
      adminIdle.style.display = 'none';
      adminActive.style.display = '';
    }

    /* Bid steps follow the player's category and grow with the bid, so each
       button moves a number of steps and shows the amount that adds now. */
    const adminRule = () => BidRules.ruleFor(adminPricing, adminPlayer && adminPlayer.category);
    function stepsFrom(bid, n) {
      const rule = adminRule();
      let b = bid;
      for (let i = 0; i < Math.abs(n); i++) b = n > 0 ? BidRules.up(rule, b) : BidRules.down(rule, b);
      return b;
    }
    function renderBidButtons() {
      const label = (n) => (n > 0 ? '+' : '-') + money(Math.abs(stepsFrom(adminBid, n) - adminBid)).replace('₹', '');
      [[adminBidMinus10, -2], [adminBidDec, -1], [adminBidInc, 1], [adminBidPlus10, 2], [adminBidPlus25, 5]]
        .forEach(([btn, n]) => { if (btn) btn.textContent = label(n); });
    }

    let bidPostTimer = null;
    let bidSeq = 0;                      // taps so far; only the newest one's send ends bidInFlight
    let bidChain = Promise.resolve();    // one bid send at a time, in tap order

    /* Push the current bid (and who bid it) to the server, then refresh.
       Quick taps: a tap made while an earlier one is still being sent must
       not let that earlier send end bidInFlight, or syncAdminBid puts the
       server's older bid back on screen and the next tap counts from it. */
    function pushBid() {
      adminBidDisplay.value = adminBid;
      renderBidButtons();
      adminBidDisplay.classList.remove('bid-pulse');
      void adminBidDisplay.offsetWidth;
      adminBidDisplay.classList.add('bid-pulse');
      updateTeamDropdown();          // affordability labels track the new bid
      clearTimeout(bidPostTimer);
      const mine = ++bidSeq;
      bidInFlight = true;
      bidPostTimer = setTimeout(() => {
        bidChain = bidChain.then(async () => {
          if (mine !== bidSeq) return;                         // a newer tap sends the newer bid
          if (!adminPlayer) { bidInFlight = false; return; }   // sold or passed meanwhile: nothing to bid on
          try {
            await fetch('/api/auction/state', {
              method: 'POST', headers: {'Content-Type':'application/json'},
              body: JSON.stringify({
                // No id (an older stage state): sent without, so not checked.
                for_player_id: adminPlayer.id != null ? String(adminPlayer.id) : undefined,
                current_bid: adminBid,
                bidder_team_id: adminBidder ? String(adminBidder.id) : '',
                bidder_team_name: adminBidder ? adminBidder.name : '',
                bidder_team_color: adminBidder ? (adminBidder.color || '') : ''
              })
            });
            await poll(true);
          } catch(e) { console.error('bid update failed', e); }
          if (mine === bidSeq) bidInFlight = false;
        });
      }, 120);
    }

    /* Bids made elsewhere (a team owner's phone, the control phone) show here
       too, so the next raise starts from them and SOLD goes to their team. */
    let bidInFlight = false;   // this screen's own bid, not yet back from the server
    function syncAdminBid() {
      if (!adminPlayer || bidInFlight || String(liveState.current_player_id || '') !== String(adminPlayer.id)) return;
      const server = parseFloat(liveState.current_bid);
      const leaderId = String(liveState.bidder_team_id || '');
      if (isNaN(server) || (Math.abs(server - adminBid) < 1e-6 && leaderId === String((adminBidder || {}).id || ''))) return;
      adminBid = server;
      adminBidder = adminTeams.find(t => String(t.id) === leaderId) || null;
      adminBidDisplay.value = adminBid;
      renderBidButtons();
      updateTeamDropdown();
      if (adminBidder) adminTeamSel.value = String(adminBidder.id);
    }
    setInterval(syncAdminBid, 300);
    function changeBid(steps) {
      adminBid = stepsFrom(adminBid, steps);
      SFX.bid();
      pushBid();
    }

    /* Click a team row on the stage: raise by one increment and mark that team
       as the leading bidder on every screen. */
    function bidForTeam(teamId) {
      if (!adminPlayer) return;                       // nothing on the block
      const team = adminTeams.find(t => String(t.id) === String(teamId));
      if (!team) return;
      const next = stepsFrom(adminBid, 1);
      if (team.category_full) {
        toast(team.name + ' already has the most ' + (adminPlayer.category || '') + ' players allowed', 'err');
        return;
      }
      const max = team.max_allowed_bid;
      if (max != null && next > max) {
        toast(team.name + ' cannot bid ' + money(next) + ' (max ' + money(max) + ')', 'err');
        return;
      }
      adminBid = next;
      adminBidder = team;
      if (adminTeamSel) adminTeamSel.value = String(team.id);   // SOLD goes to the leader
      SFX.bid();
      pushBid();
    }
    // Delegated so it keeps working after every purse-panel re-render.
    if (teamRows) {
      teamRows.addEventListener('click', e => {
        const row = e.target.closest('.team-row');
        if (row && row.dataset.teamId) bidForTeam(row.dataset.teamId);
      });
      teamRows.classList.add('team-rows-clickable');
    }
    /* Direct entry — type an exact amount, commit on Enter or blur */
    function commitTypedBid() {
      const v = parseFloat(adminBidDisplay.value);
      if (isNaN(v) || v < 0) { adminBidDisplay.value = adminBid; return; }
      adminBid = BidRules.round(v);
      SFX.bid();
      pushBid();
    }
    if (adminBidDisplay) {
      adminBidDisplay.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); commitTypedBid(); adminBidDisplay.blur(); }
      });
      adminBidDisplay.addEventListener('blur', commitTypedBid);
    }

    /* Record a sale. Past the team's maximum for the player's category the
       server refuses unless the auctioneer confirms it, as the hammer may
       already have fallen in the room. */
    async function postSale(body) {
      const send = extra => fetch('/api/sell_player', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify(Object.assign({}, body, extra))
      });
      const res = await send({});
      if (res.status !== 409) return res;
      const j = await res.clone().json().catch(() => ({}));
      if (j.error === 'category_full' && confirm(j.message + '\n\nRecord the sale anyway?')) {
        return send({ override_category_max: true });
      }
      return res;
    }

    /* How many players of the current player's category a team already holds,
       and the rule cap for that category. Drives both the dropdown warnings
       and the confirmation prompts on SOLD. */
    function quotaFor(team) {
      const cat = adminPlayer && adminPlayer.category;
      if (!cat) return null;
      const rule = adminCatRules.find(r => r.category === cat);
      if (!rule) return null;
      const have = (team.players || []).filter(p => (p.category || '') === cat).length;
      return { have: have, max: rule.max_per_team, min: rule.min_per_team, atMax: have >= rule.max_per_team };
    }

    function updateTeamDropdown() {
      const prev = adminTeamSel.value;
      adminTeamSel.innerHTML = '<option value="">Select Team...</option>' +
        adminTeams.map(t => {
          const purse = t.remaining_budget !== undefined ? t.remaining_budget : '?';
          const affordable = !adminPlayer || t.remaining_budget >= adminBid;
          const q = quotaFor(t);
          let flag = '';
          if (!affordable) flag = ' [Low Purse]';
          else if (q && q.atMax) flag = ' [Max Limit Reached]';
          const blocked = !affordable || (q && q.atMax);
          const label = t.name + ' (' + money(purse) + ')' + flag;
          // Flagged teams stay selectable — the admin can override with a confirm
          return '<option value="' + t.id + '"' + (blocked ? ' style="color:#ef4444"' : '') + '>' + label + '</option>';
        }).join('');
      if (prev) adminTeamSel.value = prev;
    }

    function updateStats() {
      if (!adminStats) return;
      adminStats.innerHTML = '<span style="color:#94a3b8;font-size:11px;font-weight:600;letter-spacing:1px">' +
        adminSoldCount + ' SOLD / ' + adminUnsoldPlayers.length + ' LEFT / ' + adminTotalPlayers + ' TOTAL</span>';
    }

    /* ── load all data from server ── */
    async function loadAdminMeta(fresh) {
      try {
        const askedAt = Date.now();
        const data = await LiveFeed.get(fresh);
        // Whether this answer may move the bar: nothing changed it here since
        // the question was asked. A routine refresh (not fresh) may also be
        // answered from a push sent before this screen's own last change, so
        // it waits until that change is a few seconds old.
        const current = fresh ? localBarAt <= askedAt : askedAt - localBarAt > 3000;

        const cfg = data.config || {};
        adminPricing = BidRules.parse(cfg);
        renderBidButtons();

        adminTeams = data.teams || [];
        adminCatRules = data.category_rules || [];
        adminUnsoldPlayers = (data.unsold_players || []).filter(p => p.status === 'unsold');
        if (Date.now() - drawCategoryChangedAt > 8000) drawCategory = (data.auction_state || {}).draw_category || '';
        paintDrawCats();
        const stats = data.stats || {};
        adminTotalPlayers = stats.total || 0;
        adminSoldCount = stats.sold || 0;
        updateTeamDropdown();
        updateStats();

        const st = data.auction_state || {};
        if (adminSportSel && st.auction_sport) adminSportSel.value = st.auction_sport;
        // Sold or passed from another screen (the control phone, a team's
        // instant phone bid): this bar lets go of the player too. Older data
        // only ever shows the player unsold, so it never triggers this.
        if (current && adminPlayer && adminPlayer.id != null && !adminUnsoldPlayers.some(p => String(p.id) === String(adminPlayer.id))) {
          showIdle(true);
        }
        buildTemplateOptions(st.auction_template);

        if (!current) {
          // An older answer: the bar stays as this screen last set it.
        } else if (st.current_player && !adminPlayer) {
          // By id: two players may share a name.
          const full = (st.current_player_id && adminUnsoldPlayers.find(p => String(p.id) === String(st.current_player_id)))
            || adminUnsoldPlayers.find(p => p.name === st.current_player);
          const fallback = {
            id: null, name: st.current_player, category: st.category || '',
            base_price: parseFloat(st.base_price) || 0, photo_url: st.photo_url || ''
          };
          showActive(full || fallback, parseFloat(st.current_bid) || 0, true);
        } else if (!st.current_player && !adminPlayer) {
          showIdle(true);
        }
      } catch(e) {
        console.error('loadAdminMeta:', e);
      }
    }

    /* ── put a player on the block ── */
    async function putOnBlock(player) {
      try {
        const res = await fetch('/api/auction/state', {
          method: 'POST', headers: {'Content-Type':'application/json'},
          body: JSON.stringify({
            current_player: player.name,
            current_player_id: player.id != null ? String(player.id) : '',
            current_bid:    player.base_price || 0,
            category:       player.category || '',
            base_price:     player.base_price || 0,
            photo_url:      player.photo_url || ''
          })
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        showActive(player, player.base_price || 0);
        playerPickModal.style.display = 'none';
        SFX.draw();
        say('Now up for auction: ' + player.name +
            (player.category ? ', ' + player.category : '') +
            ', base price ' + (player.base_price || 0) + ' Lakhs');
        poll(true);
      } catch(e) {
        console.error('putOnBlock:', e);
        toast('Failed to put player on block', 'err');
      }
    }

    /* ── refresh player list ── */
    async function refreshPlayers() {
      try {
        const data = await LiveFeed.get(true);   // the wheel must not offer a player just sold
        adminUnsoldPlayers = (data.unsold_players || []).filter(p => p.status === 'unsold');
        adminTeams = data.teams || [];
        paintDrawCats();
        updateTeamDropdown();
        updateStats();
      } catch(e) {
        console.error('refreshPlayers:', e);
        toast('Could not load players', 'err');
      }
    }

    /* ── category-wise draws ── */
    function paintDrawCats() {
      const cats = DrawOrder.categories(adminUnsoldPlayers, adminCatRules);
      const html = '<option value="">All categories · ' + adminUnsoldPlayers.length + ' left</option>' +
        cats.map(c => '<option value="' + esc(c.name) + '">' + esc(DrawOrder.label(c)) + '</option>').join('');
      [adminDrawCat, spinCat].forEach(sel => {
        if (!sel) return;
        if (sel.innerHTML !== html) sel.innerHTML = html;
        sel.value = drawCategory;
      });
    }

    function chooseDrawCategory(cat) {
      drawCategory = cat || '';
      drawCategoryChangedAt = Date.now();
      paintDrawCats();
      fetch('/api/auction/state', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ draw_category: drawCategory })
      }).catch(() => toast('Could not save the draw category', 'err'));
    }

    /* The players the next draw picks from. When the chosen category has run
       out, moves on to the next one and says so. */
    function drawPool() {
      const r = DrawOrder.pool(adminUnsoldPlayers, adminCatRules, drawCategory);
      if (drawCategory && r.category && r.category !== drawCategory) {
        toast(drawCategory + ' players are done. Now drawing ' + r.category + '.', 'ok');
        chooseDrawCategory(r.category);
      }
      return r.players;
    }

    if (adminDrawCat) adminDrawCat.onchange = () => chooseDrawCategory(adminDrawCat.value);
    if (spinCat) spinCat.onchange = () => {
      if (spinning) { spinCat.value = drawCategory; return; }
      chooseDrawCategory(spinCat.value);
      openSpin('player');
    };

    /* ── random draw ── */
    async function randomDraw() {
      // Use the in-memory player list (kept fresh by background polling) so the
      // draw is instant. Only block on a fetch if we have nothing cached yet.
      if (!adminUnsoldPlayers.length) await refreshPlayers();
      else refreshPlayers();  // refresh in the background, don't make the user wait
      const pool = drawPool();
      if (!pool.length) { toast('No unsold players remaining!', 'err'); return; }
      const pick = pool[Math.floor(Math.random() * pool.length)];
      playerPickModal.style.display = 'none';
      await putOnBlock(pick);
    }

    /* ── player pick modal ── */
    function buildPlayerList(filter) {
      const q = (filter || '').toLowerCase();
      const matches = adminUnsoldPlayers.filter(p =>
        p.name.toLowerCase().includes(q) || (p.category || '').toLowerCase().includes(q)
      );
      if (!matches.length) {
        playerPickList.innerHTML = '<div class="pick-empty">' +
          (adminUnsoldPlayers.length ? 'No match for "' + filter + '"' : 'No unsold players found') + '</div>';
        return;
      }
      playerPickList.innerHTML = matches.map(p => {
        const photo = p.photo_url
          ? '<img src="' + p.photo_url + '" class="pick-photo" />'
          : '<div class="pick-photo pick-photo-init">' + (p.name[0] || '?') + '</div>';
        const cat = p.category ? '<span class="pick-cat">' + p.category + '</span>' : '';
        return '<div class="pick-row" data-id="' + p.id + '">' +
          photo + '<div class="pick-info"><span class="pick-name">' + p.name + '</span>' + cat +
          '</div><span class="pick-price">' + money(p.base_price || 0) + '</span></div>';
      }).join('');
      playerPickList.querySelectorAll('.pick-row').forEach(row => {
        row.onclick = () => {
          const p = adminUnsoldPlayers.find(x => String(x.id) === String(row.dataset.id));
          if (p) putOnBlock(p);
        };
      });
    }

    async function openPickModal() {
      playerPickSearch.value = '';
      playerPickModal.style.display = 'flex';
      // Render immediately from the cached list; refresh in the background.
      if (!adminUnsoldPlayers.length) {
        playerPickList.innerHTML = '<div class="pick-empty">Loading players...</div>';
        await refreshPlayers();
      } else {
        refreshPlayers();
      }
      buildPlayerList('');
    }

    /* A second tap while the first is still being saved is ignored: one click
       must not sell, pass or undo twice. */
    function oneAtATime(fn) {
      let busy = false;
      return async function () {
        if (busy) return;
        busy = true;
        try { return await fn.apply(this, arguments); } finally { busy = false; }
      };
    }

    /* ── undo last action ── */
    const undoLast = oneAtATime(async function () {
      try {
        SFX.undo();
        const r = await fetch('/api/undo', { method: 'POST' });
        const d = await r.json();
        if (d.success) {
          toast('Undid: ' + (d.player_name || 'last action'), 'ok');
          showIdle();
          poll(true);
          await loadAdminMeta(true);
        } else {
          toast(d.error || 'Nothing to undo', 'err');
        }
      } catch(e) {
        toast('Undo failed', 'err');
      }
    });

    /* ── sport / template selectors ── */
    // Only templates that actually exist for a sport are offered
    const TEMPLATE_LABELS = {
      arena: 'Arena Portrait', collector: 'Collector Card',
      broadcast: 'Broadcast Panel', poster: 'Photo Poster',
      'ck-gilded': 'Gilded Frame', 'ck-obsidian': 'Obsidian Plate', 'ck-editorial': 'Editorial',
      'ck-house': 'Full House — Packed Stand',
      'bd-smash': 'Smash — Match Night',
      'bd-net': 'Net — Close Court',
      'bd-court': 'Court — Indoor Hall',
      'pb-hall': 'PB — Hall', 'pb-sunset': 'PB — Sunset', 'pb-press': 'PB — Press',
      'tt-table': 'Table — Tournament', 'tt-rally': 'Rally — Match Hall', 'tt-blade': 'Blade — Paddle',
    };
    const SPORT_VALID_TEMPLATES = {
      cricket: SPORT_TEMPLATES.cricket,
      pickleball: PB_TEMPLATES,
      football: ['arena','broadcast','poster'],
      badminton: SPORT_TEMPLATES.badminton,
      tabletennis: TT_TEMPLATES,
      multi: SPORT_TEMPLATES.multi
    };
    const defaultTemplateFor = sport => (SPORT_VALID_TEMPLATES[sport] || ['arena'])[0];

    /* Rebuild the template dropdown for the selected sport. Previously every
       template was listed for every sport, so picking a cricket layout while on
       pickleball silently snapped back and looked like nothing happened. */
    function buildTemplateOptions(preferred) {
      if (!adminTemplateSel) return;
      const sport = adminSportSel ? adminSportSel.value : 'cricket';
      const valid = SPORT_VALID_TEMPLATES[sport] || ['arena'];
      const want = PB_ALIAS[preferred] || preferred;
      const chosen = valid.includes(want) ? want : defaultTemplateFor(sport);
      adminTemplateSel.innerHTML = valid
        .map(id => `<option value="${id}">${TEMPLATE_LABELS[id] || id}</option>`).join('');
      adminTemplateSel.value = chosen;
      return chosen;
    }

    function applyStageSettings() {
      const sport = adminSportSel ? adminSportSel.value : 'cricket';
      const tpl = buildTemplateOptions(adminTemplateSel ? adminTemplateSel.value : null);
      setSport(sport);
      setTemplate(tpl);
      fetch('/api/auction/state', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ auction_sport: sport, auction_template_mode: 'fixed', auction_template: tpl })
      });
    }
    // Switching sport rebuilds the list and lands on that sport's first template
    function onSportChange() {
      buildTemplateOptions(defaultTemplateFor(adminSportSel.value));
      applyStageSettings();
    }

    /* ── wire up all event handlers ── */

    // Player selection
    if (adminPickBtn)   adminPickBtn.onclick = openPickModal;
    if (adminRandomBtn) adminRandomBtn.onclick = () => randomDraw();
    if (modalRandomBtn) modalRandomBtn.onclick = () => randomDraw();
    if (playerPickClose) playerPickClose.onclick = () => { playerPickModal.style.display = 'none'; };
    if (playerPickSearch) playerPickSearch.addEventListener('input', () => buildPlayerList(playerPickSearch.value));

    // Sport/template
    if (adminSportSel)    adminSportSel.addEventListener('change', onSportChange);
    if (adminTemplateSel) adminTemplateSel.addEventListener('change', applyStageSettings);

    // Bid controls
    if (adminBidMinus10) adminBidMinus10.onclick = () => changeBid(-2);
    if (adminBidDec)     adminBidDec.onclick     = () => changeBid(-1);
    if (adminBidInc)     adminBidInc.onclick     = () => changeBid(1);
    if (adminBidPlus10)  adminBidPlus10.onclick  = () => changeBid(2);
    if (adminBidPlus25)  adminBidPlus25.onclick  = () => changeBid(5);

    // Arrow keys for bid
    document.addEventListener('keydown', e => {
      if (!adminPlayer) return;
      if (e.key === 'ArrowUp')   { e.preventDefault(); changeBid(1); }
      if (e.key === 'ArrowDown') { e.preventDefault(); changeBid(-1); }
    });

    // Undo
    if (adminUndoBtn)  adminUndoBtn.onclick  = undoLast;
    if (adminUndoBtn2) adminUndoBtn2.onclick = undoLast;

    // PASS
    if (adminPassBtn) adminPassBtn.onclick = oneAtATime(async () => {
      if (!adminPlayer) return;
      if (!adminPlayer.id) { toast('Cannot pass — player ID unknown', 'err'); return; }
      try {
        const res = await fetch('/api/action/pass', {
          method: 'POST', headers: {'Content-Type':'application/json'},
          body: JSON.stringify({ player_id: adminPlayer.id })
        });
        if (!res.ok) { const j = await res.json().catch(()=>({})); throw new Error(j.message || j.error || ('HTTP ' + res.status)); }
        showIdle();
        poll(true);
        await loadAdminMeta(true);
        toast('Marked as UNSOLD', 'ok');
      } catch(e) {
        toast('Pass failed: ' + e.message, 'err');
      }
    });

    // SOLD
    if (adminSoldBtn) adminSoldBtn.onclick = oneAtATime(async () => {
      if (!adminPlayer) return;
      const teamId = adminTeamSel.value;
      if (!teamId) { toast('Select a team first!', 'err'); return; }
      if (!adminPlayer.id) { toast('Cannot sell — player ID unknown', 'err'); return; }
      const team = adminTeams.find(t => String(t.id) === String(teamId));
      const soldName = adminPlayer.name, soldPrice = adminBid;

      /* Both guards are warnings the admin can override, as documented —
         the hammer has already fallen in the room, so the software should
         not refuse the sale outright. */
      if (team && team.remaining_budget < adminBid) {
        if (!confirm('WARNING: ' + team.name + ' has only ' + money(team.remaining_budget) +
                     ' remaining, which is less than ' + money(adminBid) + '.\n\nProceed anyway?')) return;
      }
      const q = team ? quotaFor(team) : null;
      if (q && q.atMax) {
        if (!confirm('WARNING: ' + team.name + ' has already reached the max limit of ' +
                     q.max + ' for ' + adminPlayer.category + '.\n\nProceed anyway?')) return;
      }

      try {
        // Confirmed above when the team is at its category maximum.
        const res = await postSale({ player_id: adminPlayer.id, team_id: parseInt(teamId), sold_price: adminBid,
                                     override_category_max: !!(q && q.atMax) });
        if (!res.ok) { const j = await res.json().catch(()=>({})); throw new Error(j.message || j.error || ('HTTP ' + res.status)); }
        SFX.sold();
        confetti();
        say('Sold! ' + soldName + ' goes to ' + (team ? team.name : 'team') +
            ' for ' + soldPrice + ' Lakhs!');
        showIdle();
        poll(true);
        await loadAdminMeta(true);
        toast('SOLD to ' + (team ? team.name : 'team') + '!', 'ok');
      } catch(e) {
        toast('Not sold. ' + e.message, 'err');
      }
    });

    // Bids from team owners' phones: off, waiting for Accept, or instant.
    const adminPhoneBids = $('adminPhoneBids');
    if (adminPhoneBids) {
      adminPhoneBids.onchange = () => fetch('/api/config', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ config: { team_bidding: adminPhoneBids.value } })
      }).then(r => { if (!r.ok) throw new Error(); poll(true); toast(adminPhoneBids.options[adminPhoneBids.selectedIndex].text, 'ok'); })
        .catch(() => toast('Could not change phone bidding', 'err'));
    }
    const answerBid = accept => oneAtATime(async () => {
      try {
        const res = await fetch('/api/bid/answer', {
          method: 'POST', headers: {'Content-Type':'application/json'},
          body: JSON.stringify({ accept: accept, for_player_id: String(liveState.current_player_id || '') })
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) toast(j.message || 'That bid is gone', 'err');
        await poll(true);
      } catch (e) { toast('Could not answer the bid', 'err'); }
    });
    if ($('adminBidAccept')) $('adminBidAccept').onclick = answerBid(true);
    if ($('adminBidReject')) $('adminBidReject').onclick = answerBid(false);

    // Bid timer: start or stop. The length chosen is remembered on this screen.
    const adminTimerBtn = $('adminTimerBtn');
    const adminTimerSecs = $('adminTimerSecs');
    if (adminTimerBtn && adminTimerSecs) {
      try { const saved = localStorage.getItem('bidTimerSecs'); if (saved) adminTimerSecs.value = saved; } catch (e) { /* not kept */ }
      adminTimerSecs.onchange = () => { try { localStorage.setItem('bidTimerSecs', adminTimerSecs.value); } catch (e) { /* not kept */ } };
      adminTimerBtn.onclick = oneAtATime(async () => {
        const running = !!liveState.timer_ends_at;
        try {
          const res = await fetch('/api/auction/state', {
            method: 'POST', headers: {'Content-Type':'application/json'},
            body: JSON.stringify({ timer: running ? 0 : Number(adminTimerSecs.value) || 15 })
          });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          await poll(true);
        } catch (e) {
          toast('Timer not changed: ' + e.message, 'err');
        }
      });
    }

    // Next Player — default is the spin wheel, not the search/select list.
    if (adminNextBtn) adminNextBtn.onclick = async () => {
      showIdle();
      await fetch('/api/auction/state', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ current_player: '', current_player_id: '', current_bid: 0, category: '', base_price: 0, photo_url: '' })
      });
      poll(true);
      openSpin('player');
    };

    /* ═══════════ SPIN WHEEL ═══════════
       Two modes, both documented:
         'player' — draw a player from the unsold pool with a checklist of who
                    is eligible, a 3.5s eased spin, then Confirm Selection.
         'team'   — for a player nobody bid on: spin the eligible franchises
                    and award the player at base price to whoever it lands on. */
    const WHEEL_COLORS = ['#f5b72e','#10b981','#3b82f6','#ef4444','#a855f7','#f97316','#22d3ee','#84cc16'];
    let spinMode = 'player';
    let spinItems = [];        // [{id, label, color}]
    let spinExcluded = new Set();
    let spinning = false;
    let spinWinner = null;
    let spinAngle = 0;

    const spinPool = () => spinItems.filter(it => !spinExcluded.has(String(it.id)));

    function paintWheel() {
      const pool = spinPool();
      if (!pool.length) {
        spinWheel.style.background = 'conic-gradient(#1e293b 0turn 1turn)';
        spinWheel.innerHTML = '<div class="spin-empty">NOTHING TO SPIN</div>';
        return;
      }
      const slice = 360 / pool.length;
      const stops = pool.map((it, i) =>
        `${it.color} ${i * slice}deg ${(i + 1) * slice}deg`).join(', ');
      spinWheel.style.background = `conic-gradient(${stops})`;
      // Labels only stay legible up to a point; past that the colours carry it
      spinWheel.innerHTML = pool.length <= 16 ? pool.map((it, i) => {
        const mid = i * slice + slice / 2;
        return `<span class="spin-label" style="transform:rotate(${mid}deg) translateY(-118px) rotate(${-mid}deg)">${esc(
          it.label.length > 13 ? it.label.slice(0, 12) + '…' : it.label)}</span>`;
      }).join('') : '';
    }

    function paintSpinList() {
      spinList.innerHTML = spinItems.map(it => {
        const on = !spinExcluded.has(String(it.id));
        return `<label class="spin-item"><input type="checkbox" data-id="${esc(it.id)}"${on ? ' checked' : ''} />` +
               `<i style="background:${it.color}"></i><span>${esc(it.label)}</span></label>`;
      }).join('') || '<div class="pick-empty">Nothing available</div>';
      spinList.querySelectorAll('input[type=checkbox]').forEach(cb => {
        cb.onchange = () => {
          const id = String(cb.dataset.id);
          if (cb.checked) spinExcluded.delete(id); else spinExcluded.add(id);
          paintWheel();
        };
      });
    }

    async function openSpin(mode) {
      spinMode = mode;
      spinning = false; spinWinner = null; spinAngle = 0;
      spinExcluded = new Set();
      spinWheel.style.transition = 'none';
      spinWheel.style.transform = 'rotate(0deg)';
      spinResult.innerHTML = '&nbsp;';
      spinGo.style.display = '';
      spinConfirm.style.display = 'none';

      if (spinCat) spinCat.style.display = mode === 'player' ? '' : 'none';
      if (mode === 'player') {
        spinSideTitle.textContent = 'INCLUDE IN DRAW';
        // Use the cached list for an instant wheel; only block if nothing cached.
        if (!adminUnsoldPlayers.length) await refreshPlayers();
        else refreshPlayers();  // background refresh, non-blocking
        const pool = drawPool();
        spinTitle.textContent = drawCategory ? 'DRAW ' + drawCategory.toUpperCase() : 'DRAW PLAYER';
        spinItems = pool.map((p, i) => ({
          id: p.id, label: p.name, color: WHEEL_COLORS[i % WHEEL_COLORS.length], raw: p
        }));
      } else {
        spinTitle.textContent = 'PICK TEAM';
        spinSideTitle.textContent = 'ELIGIBLE FRANCHISES';
        // Only teams that can actually afford this player's base price
        const base = (adminPlayer && adminPlayer.base_price) || 0;
        spinItems = adminTeams.map((t, i) => ({
          id: t.id, label: t.name, color: t.color || WHEEL_COLORS[i % WHEEL_COLORS.length], raw: t
        }));
        adminTeams.forEach(t => {
          if (t.remaining_budget < base) spinExcluded.add(String(t.id));
        });
      }
      spinAll.checked = spinExcluded.size === 0;
      paintSpinList();
      paintWheel();
      spinModal.style.display = 'flex';
    }

    function doSpin() {
      const pool = spinPool();
      if (spinning || !pool.length) {
        if (!pool.length) toast('Nothing available to spin', 'err');
        return;
      }
      spinning = true;
      spinGo.disabled = true;
      if (spinCat) spinCat.disabled = true;
      spinConfirm.style.display = 'none';
      spinResult.innerHTML = '&nbsp;';
      SFX.draw();

      const idx = Math.floor(Math.random() * pool.length);
      spinWinner = pool[idx];
      const slice = 360 / pool.length;
      // Land the winner's slice centre under the pointer at the top
      const target = 360 * 6 + (360 - (idx * slice + slice / 2));
      spinAngle = target;
      spinWheel.style.transition = 'transform 3.5s cubic-bezier(.15,.9,.2,1)';
      spinWheel.style.transform = `rotate(${target}deg)`;

      setTimeout(() => {
        spinning = false;
        spinGo.disabled = false;
        if (spinCat) spinCat.disabled = false;
        spinWheel.classList.add('spin-hit');
        setTimeout(() => spinWheel.classList.remove('spin-hit'), 900);
        spinResult.textContent = spinWinner.label;
        spinConfirm.style.display = '';
        spinConfirm.textContent = spinMode === 'player'
          ? 'Confirm Selection'
          : 'Award at ' + money((adminPlayer && adminPlayer.base_price) || 0);
      }, 3550);
    }

    async function confirmSpin() {
      if (!spinWinner) return;
      if (spinMode === 'player') {
        spinModal.style.display = 'none';
        await putOnBlock(spinWinner.raw);
      } else {
        // Award the current player to the drawn team at base price
        const team = spinWinner.raw;
        const price = (adminPlayer && adminPlayer.base_price) || 0;
        const name = adminPlayer && adminPlayer.name;
        if (!adminPlayer || !adminPlayer.id) { toast('No player on the block', 'err'); return; }
        try {
          const res = await postSale({ player_id: adminPlayer.id, team_id: parseInt(team.id), sold_price: price });
          if (!res.ok) { const j = await res.json().catch(()=>({})); throw new Error(j.message || j.error || ('HTTP ' + res.status)); }
          spinModal.style.display = 'none';
          SFX.sold();
          confetti();
          say('Sold! ' + name + ' goes to ' + team.name + ' for ' + price + ' Lakhs!');
          showIdle();
          poll(true);
          await loadAdminMeta(true);
          toast('Awarded to ' + team.name, 'ok');
        } catch(e) {
          toast('Award failed: ' + e.message, 'err');
        }
      }
    }

    if (spinGo)      spinGo.onclick = doSpin;
    if (spinConfirm) spinConfirm.onclick = confirmSpin;
    if (spinClose)   spinClose.onclick = () => { spinModal.style.display = 'none'; };
    if (spinAll) spinAll.onchange = () => {
      spinExcluded = spinAll.checked ? new Set() : new Set(spinItems.map(i => String(i.id)));
      paintSpinList(); paintWheel();
    };
    if (adminSpinBtn)    adminSpinBtn.onclick    = () => openSpin('player');
    if (adminUnsoldSpin) adminUnsoldSpin.onclick = () => {
      if (!adminPlayer) { toast('No player on the block', 'err'); return; }
      openSpin('team');
    };

    /* ── initial load + periodic refresh ── */
    loadAdminMeta(true);
    setInterval(loadAdminMeta, 4000);
  }
})();
