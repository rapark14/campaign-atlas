/**
 * Campaign Atlas viewer. Plain script with no dependencies and no Foundry globals, so it also runs in the test pages
 * (tools/build-test-pages.js). Coordinates are image pixels.
 *
 * CampaignAtlasViewer.create(rootElement, {
 *   data,            // atlas data: { image:{width,height}, land, zones, pins, routes, milesPerPixel, paces, options, party }
 *   imageUrl,        // URL or data URI of the map image
 *   gm,              // true for the GM view
 *   title,           // optional title shown in the toolbar
 *   factions,        // [{ id, name }] for the GM's faction picker (optional)
 *   zoneExtra,       // (zone) => html string added to the zone panel (optional)
 *   sketch,          // { list() -> [{ id, userId, color, points }], add({ points, color }), remove(id), canRemove(sketch), color } (optional):
 *                    // freehand drawings on the map; everyone sees them
 *   images,          // { pick(current) -> Promise<path|null>, upload(File) -> Promise<path|null> }: a region's own picture (optional, GM)
 *   today,           // () => string, the in-game date, stamped on reveals and the party's trail (optional)
 *   isMet,           // (factionId) => boolean: has the party met this faction? Unmet holders are hidden from players (optional)
 *   links,           // { fromDrop(event) -> { uuid, name } | null, open(uuid), canOpen(uuid) } for journal and scene links (optional)
 *   onChange,        // (data) => void, called after every GM edit
 *   backupName,      // () => string: file name for "Save atlas backup" (optional)
 *   actions          // [{ label, icon, danger, run(data) }] extra entries in the GM's "more" menu (optional)
 * }) -> { update(data), getData(), select(zoneId), fit(), undo(), redo(), destroy() }
 *
 * Also exposed: playerData(data, isMet), diff(base, data), merge(base, saved), pointInPolygon.
 */
(function() {
  const NS = "http://www.w3.org/2000/svg";
  const PIN_TYPES = {
    capital: { label: "Capital", color: "#b8860b" }, town: { label: "Town", color: "#3b5b8c" }, village: { label: "Village", color: "#4d7a3a" },
    port: { label: "Port", color: "#2c7a86" }, camp: { label: "Camp", color: "#8a5a2b" }, tower: { label: "Fort or tower", color: "#6b5d4a" },
    temple: { label: "Shrine or temple", color: "#8c7a2e" }, mine: { label: "Mine", color: "#5a4a3a" }, ruin: { label: "Ruin", color: "#77705f" },
    dungeon: { label: "Dungeon", color: "#3d3350" }, cave: { label: "Cave or lair", color: "#4a3a2e" }, landmark: { label: "Landmark", color: "#5d5548" },
    node: { label: "Gathering node", color: "#2f7d5b" }, note: { label: "Player note", color: "#9a6b2f" },
    danger: { label: "Danger", color: "#a32020" }, secret: { label: "Secret", color: "#6a1b9a" }, label: { label: "Map text (no marker)", color: "#2a1f14" }
  };
  const ROUTE_TYPES = { road: { label: "Road", pace: "road" }, trail: { label: "Trail", pace: "overland" }, pass: { label: "Mountain pass", pace: "rough" },
    sea: { label: "Sea route", pace: null } };
  const TERRAIN_TYPES = { mountains: { label: "Mountains", color: "#8a7258" }, forest: { label: "Forest", color: "#3f6b3a" },
    swamp: { label: "Swamp or marsh", color: "#56603a" }, badlands: { label: "Badlands or desert", color: "#a0603a" } };
  const NODE_PROFS = { herbalism: "Herbalism", mining: "Mining", fishing: "Fishing", skinning: "Skinning" };
  const BLIGHT_NAMES = ["None", "Seeded", "Pockets", "Spreading", "Visible", "Fallen"];
  const PALETTE = ["#d9a53a", "#3f8f8a", "#c0563a", "#6f9a3c", "#8a4f93", "#7d8fb3", "#5a5a5a", "#b5762a", "#4a7fb5", "#a8475f"];
  const BLIGHT = "#7b3fa0";
  /**
   * Campaign features (Atlas 0.14), set by the host with setFeatures(): the blight-style feature (on, its name, adjective
   * and six level names), the war table, and the tier and level fields. The test pages keep the defaults (all on).
   */
  // Generically the threat is Corruption; the host's setFeatures() gives the world's own (the WoW world: Blight).
  const CORRUPTION_NAMES = ["None", "Tainted", "Festering", "Spreading", "Rampant", "Consumed"];
  let FX = { blight: { on: true, name: "Corruption", adjective: "Corrupted", names: [...CORRUPTION_NAMES] }, warTable: true, tiers: true };
  function setFeatures(f) {
    const b = f?.blight ?? {};
    FX = { blight: { on: b.on !== false, name: String(b.name || "Corruption"), adjective: String(b.adjective || "Corrupted"),
      names: CORRUPTION_NAMES.map((d, i) => String(b.names?.[i] || d)) }, warTable: f?.warTable !== false, tiers: f?.tiers !== false };
  }
  const bName = () => FX.blight.name;
  const bNoun = () => FX.blight.name.toLowerCase();
  const bLevel = n => FX.blight.names[n] ?? CORRUPTION_NAMES[n];
  const PANEL_W = 320;

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
  const clone = v => JSON.parse(JSON.stringify(v));
  const rid = () => Math.random().toString(36).slice(2, 10);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const color = c => (/^#[0-9a-fA-F]{3,8}$/.test(c ?? "") ? c : "#888888");
  const pathOf = polygons => polygons.map(p => `M${p.map(pt => `${pt[0]},${pt[1]}`).join("L")}Z`).join("");
  const lineOf = points => `M${points.map(pt => `${pt[0]},${pt[1]}`).join("L")}`;
  const hash = s => { let h = 0; for ( const c of String(s) ) h = ((h * 31) + c.charCodeAt(0)) >>> 0; return h; };

  /* ---------- icons (24px grid, stroked) ---------- */

  const ICONS = {
    select: `<path d="M5 3l14 8-6 2-2 6z"/>`,
    measure: `<path d="M3 17 17 3l4 4L7 21z"/><path d="m7.500 12.500 2 2m1-5 2 2m1-5 2 2"/>`,
    edit: `<path d="M6 18 8 7l10-1-2 10z"/><circle cx="6" cy="18" r="2" fill="currentColor"/><circle cx="8" cy="7" r="2" fill="currentColor"/><circle cx="18" cy="6" r="2" fill="currentColor"/><circle cx="16" cy="16" r="2" fill="currentColor"/>`,
    draw: `<path d="M4 19 6 6l8-2 3 4" stroke-dasharray="3 3"/><path d="m4 19 7 1" stroke-dasharray="3 3"/><path d="M18 12v8m-4-4h8"/>`,
    road: `<path d="M4 20c0-6 4-6 8-8s8-2 8-8"/><circle cx="4" cy="20" r="1.800" fill="currentColor"/><circle cx="20" cy="4" r="1.800" fill="currentColor"/>`,
    pin: `<path d="M12 21s-6-5.300-6-10a6 6 0 0 1 12 0c0 4.700-6 10-6 10z"/><circle cx="12" cy="11" r="2"/>`,
    party: `<path d="M6 21V4"/><path d="M6 4h12l-3 4 3 4H6"/>`,
    tiers: `<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>`,
    blight: `<path d="M12 3s6 6.500 6 11a6 6 0 0 1-12 0c0-4.500 6-11 6-11z"/>`,
    holders: `<path d="M12 3 5 6v6c0 4.500 3 7.500 7 9 4-1.500 7-4.500 7-9V6z"/>`,
    rings: `<circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="12" r="5.500"/><circle cx="12" cy="12" r="9.500" stroke-dasharray="3 3"/>`,
    eye: `<path d="M2 12s3.600-7 10-7 10 7 10 7-3.600 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>`,
    eyeOff: `<path d="M2 12s3.600-7 10-7 10 7 10 7-3.600 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path d="M4 3l16 18"/>`,
    undo: `<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>`,
    redo: `<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>`,
    more: `<circle cx="5" cy="12" r="1.500" fill="currentColor"/><circle cx="12" cy="12" r="1.500" fill="currentColor"/><circle cx="19" cy="12" r="1.500" fill="currentColor"/>`,
    plus: `<path d="M12 5v14M5 12h14"/>`,
    minus: `<path d="M5 12h14"/>`,
    fit: `<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>`,
    back: `<path d="m15 18-6-6 6-6"/>`,
    up: `<path d="m6 15 6-6 6 6"/>`,
    down: `<path d="m6 9 6 6 6-6"/>`,
    trash: `<path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13"/>`,
    pen: `<path d="M4 20l4-1L19 8l-3-3L5 16z"/><path d="M14 7l3 3"/>`,
    eraser: `<path d="M8 20h12M5 15l8-8 6 6-6 6H9z"/><path d="M9 11l6 6"/>`,
    download: `<path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/>`,
    upload: `<path d="M12 16V5m0 0-4 4m4-4 4 4M5 20h14"/>`,
    reset: `<path d="M4 12a8 8 0 1 0 2.500-5.800"/><path d="M4 4v5h5"/>`,
    close: `<path d="M6 6l12 12M18 6 6 18"/>`,
    book: `<path d="M4 5a2 2 0 0 1 2-2h14v16H6a2 2 0 0 0-2 2z"/><path d="M4 21V5m5 3h7"/>`,
    fog: `<path d="M4 9h13a3 3 0 1 0-3-3M3 13h18M5 17h11a2.500 2.500 0 1 1-2.500 2.500"/>`,
    lock: `<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>`,
    search: `<circle cx="11" cy="11" r="6"/><path d="m20 20-4.500-4.500"/>`,
    terrain: `<path d="m2 19 6-10 4 6 3-4 7 8z"/><path d="m8 9 2 3"/>`,
    ping: `<circle cx="12" cy="12" r="2.500" fill="currentColor"/><circle cx="12" cy="12" r="6.500"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>`,
    replay: `<path d="M3 12a9 9 0 1 0 3-6.700"/><path d="M3 4v5h5"/><path d="m10 9 5 3-5 3z" fill="currentColor"/>`,
    war: `<path d="M3 20h18M5 20V9l7-5 7 5v11"/><path d="M9 20v-6h6v6"/><path d="M12 4V2"/>`,
    cut: `<circle cx="6" cy="18" r="2.500"/><circle cx="6" cy="6" r="2.500"/><path d="M8 7.500 20 18M8 16.500 20 6"/>`,
    note: `<path d="M5 3h10l4 4v14H5z"/><path d="M15 3v4h4M8 12h8M8 16h6"/>`,
    journey: `<path d="M4 18c3 0 3-5 6-5s3 5 6 5 3-8 4-12"/><circle cx="4" cy="18" r="1.800" fill="currentColor"/><path d="m17 6 3 0 0 3"/>`,
    weather: `<circle cx="9" cy="9" r="3.500"/><path d="M9 2v1.500M2 9h1.500M4.100 4.100l1 1M13.900 4.100l-1 1"/><path d="M8 20h10a3.500 3.500 0 0 0 0-7 5 5 0 0 0-9.500 1.200A3 3 0 0 0 8 20z"/>`,
    coast: `<path d="M3 15c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M3 9c2-2 4-2 6 0s4 2 6 0 4-2 6 0" stroke-dasharray="2 2"/>`
  };
  const icon = n => `<svg class="ca-i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] ?? ""}</svg>`;

  function star(r) {
    let d = "";
    for ( let i = 0; i < 10; i++ ) {
      const a = (-Math.PI / 2) + (i * Math.PI / 5);
      const rr = i % 2 ? r * 0.45 : r;
      d += `${i ? "L" : "M"}${(Math.cos(a) * rr).toFixed(2)},${(Math.sin(a) * rr).toFixed(2)}`;
    }
    return `${d}Z`;
  }
  const line = d => `<path d="${d}" fill="none" stroke="#fff" stroke-width="1.600" stroke-linecap="round" stroke-linejoin="round"/>`;
  const GLYPHS = {
    capital: `<path d="${star(6)}" fill="#fff"/>`,
    town: `<rect x="-3" y="-3" width="6" height="6" rx="1" fill="#fff"/>`,
    village: `<circle r="2.600" fill="#fff"/>`,
    port: line("M0-4.500v9M-4 1a4 4 0 0 0 8 0M-2.200-2h4.400"),
    camp: `<path d="M-4.500 3.500 0-4l4.500 7.500z" fill="#fff"/>`,
    tower: `<path d="M-3.500 4.500v-8h1.800v1.600h1v-1.600h1.400v1.600h1v-1.600h1.800v8z" fill="#fff"/>`,
    temple: `<path d="M-5-1.500 0-5l5 3.500z" fill="#fff"/>${line("M-3.500 0v4M0 0v4M3.500 0v4")}`,
    mine: line("M-4 4 4-4M4 4-4-4M-4.500-2.500l2-2M4.500-2.500l-2-2"),
    ruin: line("M-4 4.500v-7M0 4.500v-4M4 4.500v-8.500M-5 4.500h10"),
    dungeon: `<path d="M-3.500 4.500v-5a3.500 3.500 0 0 1 7 0v5z" fill="#fff"/>`,
    cave: `<path d="M-5 4c0-5 2-8 5-8s5 3 5 8h-3c0-2-1-3.500-2-3.500S-2 2-2 4z" fill="#fff"/>`,
    landmark: `<path d="M0-4.500 4.500 0 0 4.500-4.500 0z" fill="#fff"/>`,
    node: `<path d="M0-5 3.200-1.500 2 4H-2l-1.200-5.500z" fill="none" stroke="#fff" stroke-width="1.500" stroke-linejoin="round"/><path d="M0-5v9M-3.200-1.500h6.400" stroke="#fff" stroke-width="1"/>`,
    danger: `<path d="M0-4.500v5" stroke="#fff" stroke-width="2.200" stroke-linecap="round"/><circle cy="3.800" r="1.300" fill="#fff"/>`,
    secret: `<path d="M-5 0s2-3.500 5-3.500S5 0 5 0 3 3.500 0 3.500-5 0-5 0z" fill="none" stroke="#fff" stroke-width="1.400"/><circle r="1.400" fill="#fff"/>`
  };
  const COMPASS = (() => {
    const point = (i, L, w) => `<g transform="rotate(${i * 45})"><path class="c-a" d="M0-${L}L${w} 0H0z"/><path class="c-b" d="M0-${L}L-${w} 0H0z"/><path class="c-b" d="M0 ${L}L${w} 0H0z"/><path class="c-a" d="M0 ${L}L-${w} 0H0z"/></g>`;
    return `<circle class="c-ring" r="33"/><circle class="c-ring thin" r="29"/>${point(1, 27, 5)}${point(3, 27, 5)}${point(0, 44, 7)}${point(2, 44, 7)}<circle class="c-dot" r="2.600"/><text class="c-n" y="-48">N</text>`;
  })();

  /* ---------- geometry ---------- */

  /** On land? Coastlines use the even-odd rule: a coastline inside another is a lake, one inside a lake an island. */
  function onLand(pt, land) {
    let n = 0;
    for ( const p of land ?? [] ) if ( pointInPolygon(pt, p) ) n++;
    return n % 2 === 1;
  }
  const polyArea = p => Math.abs(p.reduce((a, q, i) => { const r = p[(i + 1) % p.length]; return a + (q[0] * r[1] - r[0] * q[1]); }, 0) / 2);

  function pointInPolygon(pt, poly) {
    let inside = false;
    for ( let i = 0, j = poly.length - 1; i < poly.length; j = i++ ) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if ( ((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) ) inside = !inside;
    }
    return inside;
  }

  function distToSegment(p, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = (dx * dx) + (dy * dy);
    const t = len ? clamp((((p[0] - a[0]) * dx) + ((p[1] - a[1]) * dy)) / len, 0, 1) : 0;
    return Math.hypot(p[0] - (a[0] + (t * dx)), p[1] - (a[1] + (t * dy)));
  }

  /** The nearest point on a polyline: { dist, seg, pt, along } where along is the distance in px from its start. */
  function project(p, line) {
    let best = null;
    let walked = 0;
    for ( let i = 1; i < line.length; i++ ) {
      const a = line[i - 1];
      const b = line[i];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = (dx * dx) + (dy * dy);
      const t = len2 ? clamp((((p[0] - a[0]) * dx) + ((p[1] - a[1]) * dy)) / len2, 0, 1) : 0;
      const q = [a[0] + (t * dx), a[1] + (t * dy)];
      const dist = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if ( !best || dist < best.dist ) best = { dist, seg: i - 1, pt: q, along: walked + (t * Math.sqrt(len2)) };
      walked += Math.sqrt(len2);
    }
    return best;
  }

  /** The part of a polyline between two projections, in travel order. */
  function between(line, from, to) {
    if ( from.along <= to.along ) return [from.pt, ...line.slice(from.seg + 1, to.seg + 1), to.pt];
    return [from.pt, ...line.slice(to.seg + 1, from.seg + 1).reverse(), to.pt];
  }

  /** Where two segments cross: { t, u, pt } (t along a-b, u along c-d), or null. */
  function segX(a, b, c, d) {
    const r = [b[0] - a[0], b[1] - a[1]];
    const s = [d[0] - c[0], d[1] - c[1]];
    const den = (r[0] * s[1]) - (r[1] * s[0]);
    if ( !den ) return null;
    const t = (((c[0] - a[0]) * s[1]) - ((c[1] - a[1]) * s[0])) / den;
    const u = (((c[0] - a[0]) * r[1]) - ((c[1] - a[1]) * r[0])) / den;
    if ( t < 0 || t > 1 || u < 0 || u > 1 ) return null;
    return { t, u, pt: [a[0] + (t * r[0]), a[1] + (t * r[1])] };
  }

  function area(poly) {
    let a = 0;
    for ( let i = 0; i < poly.length; i++ ) { const p = poly[i]; const q = poly[(i + 1) % poly.length]; a += (p[0] * q[1]) - (q[0] * p[1]); }
    return Math.abs(a / 2);
  }

  /**
   * Cut a polygon in two along a drawn line. The line's first stretch inside the polygon (from where it first crosses
   * the border to where it next crosses) becomes the shared border. Returns [pieceA, pieceB] or null.
   */
  function splitPolygon(poly, cut) {
    const n = poly.length;
    const xs = [];
    for ( let i = 1; i < cut.length; i++ ) for ( let e = 0; e < n; e++ ) {
      const h = segX(cut[i - 1], cut[i], poly[e], poly[(e + 1) % n]);
      if ( h ) xs.push({ k: (i - 1) + h.t, seg: i - 1, edge: e, pt: [Math.round(h.pt[0]), Math.round(h.pt[1])] });
    }
    xs.sort((a, b) => a.k - b.k);
    // Skip a crossing that is really the same point twice (the line passing exactly through a corner).
    const uniq = xs.filter((x, i) => !i || Math.hypot(x.pt[0] - xs[i - 1].pt[0], x.pt[1] - xs[i - 1].pt[1]) > 0.5);
    if ( uniq.length < 2 ) return null;
    const [A, B] = uniq;
    let inner = [A.pt, ...cut.slice(A.seg + 1, B.seg + 1).map(p => [Math.round(p[0]), Math.round(p[1])]), B.pt];
    const walk = (from, to) => { const out = []; for ( let i = (from + 1) % n, g = 0; g <= n; i = (i + 1) % n, g++ ) { out.push([...poly[i]]); if ( i === to ) break; } return out; };
    let pieces;
    if ( A.edge === B.edge ) {
      // In and out through the same edge: one piece is the pocket the line encloses, the other the rest.
      const v = poly[A.edge];
      if ( Math.hypot(A.pt[0] - v[0], A.pt[1] - v[1]) > Math.hypot(B.pt[0] - v[0], B.pt[1] - v[1]) ) inner = inner.reverse();
      pieces = [[...inner, ...walk(A.edge, A.edge)], [...inner]];
    } else pieces = [[...inner, ...walk(B.edge, A.edge)], [...[...inner].reverse(), ...walk(A.edge, B.edge)]];
    if ( pieces.some(p => p.length < 3 || area(p) < 4) ) return null;
    return pieces;
  }

  function centroid(poly) {
    let x = 0;
    let y = 0;
    for ( const p of poly ) { x += p[0]; y += p[1]; }
    return [Math.round(x / poly.length), Math.round(y / poly.length)];
  }

  /* ---------- data: what players may see, and saving edits as a patch over the module's file ---------- */

  /** The data players may see: no tiers, blight, notes or GM-only pins; undiscovered zones keep only their shape (for fog). */
  function playerData(data, isMet = null) {
    // A holder is named only if the party has met that faction (when the host can tell: isMet comes from Campaign Ledger).
    const known = z => !z.factionId || !isMet || !!isMet(z.factionId);
    const war = FX.warTable && !!data.options?.warTable;
    const from = FX.blight.on ? blightFrom(data) : 0;
    const out = { schema: data.schema, image: data.image, milesPerPixel: data.milesPerPixel, paces: data.paces, land: data.land,
      options: { fogUnknown: data.options?.fogUnknown !== false, warTable: war, blightFrom: from }, zones: [], pins: [], routes: [],
      terrain: (data.terrain ?? []).map(t => ({ id: t.id, type: t.type, points: t.points })),
      sessions: (data.sessions ?? []).map(s => ({ n: s.n, at: s.at, date: s.date ?? "" })) };
    for ( const z of data.zones ) {
      // Hidden regions are only needed as fog shapes when unexplored land isn't fogged anyway; otherwise they're left out entirely.
      if ( !z.discovered && out.options.fogUnknown ) continue;
      if ( z.discovered ) out.zones.push({ id: z.id, name: z.name, color: z.color, description: z.description, biomes: z.biomes, rumor: z.rumor ?? "",
        factionId: known(z) ? z.factionId ?? "" : "", factionName: known(z) ? z.factionName ?? "" : "", revealedOn: z.revealedOn ?? "", link: z.link ?? "", label: z.label,
        polygons: z.polygons, discovered: true, ...(FX.blight.on && blightSeen(z, war, from) ? { blight: clamp(Number(z.blight) || 0, 0, 5) } : {}) });
      else out.zones.push({ id: `fog-${out.zones.length}`, polygons: z.polygons, discovered: false });
    }
    for ( const p of data.pins ?? [] ) {
      if ( p.discovered && !p.gmOnly ) out.pins.push({ id: p.id, name: p.name, type: p.type, x: p.x, y: p.y, note: p.playerNote ?? "", link: p.link ?? "", discovered: true,
        ...(p.ownerId ? { ownerId: p.ownerId } : {}),
        ...(p.type === "node" ? { nodeProf: p.nodeProf ?? "herbalism", recovery: p.recovery ?? 7 } : {}) });
    }
    for ( const r of data.routes ?? [] ) if ( r.discovered ) out.routes.push({ id: r.id, name: r.name, type: r.type, points: r.points, discovered: true });
    if ( data.party ) out.party = { x: data.party.x, y: data.party.y, trail: (data.party.trail ?? []).map(t => ({ x: t.x, y: t.y, date: t.date ?? "" })) };
    return out;
  }

  /** Blight players can see: from this level up (default 4, Visible; 0 = never), or every level on the war table. */
  function blightFrom(data) {
    const v = data?.options?.blightFrom;
    return v === undefined || v === null || v === "" ? 4 : clamp(Number(v) || 0, 0, 5);
  }
  function blightSeen(z, war, from) {
    const b = clamp(Number(z.blight) || 0, 0, 5);
    return b > 0 && (war || (from > 0 && b >= from));
  }

  function diffList(baseList, list) {
    const byId = new Map((baseList ?? []).map(o => [o.id, o]));
    const patch = {};
    for ( const o of list ?? [] ) {
      const b = byId.get(o.id);
      if ( !b ) { patch[o.id] = { ...clone(o), _new: true }; continue; }
      const p = {};
      for ( const k of new Set([...Object.keys(o), ...Object.keys(b)]) ) if ( !same(o[k], b[k]) ) p[k] = o[k] === undefined ? null : clone(o[k]);
      if ( Object.keys(p).length ) patch[o.id] = p;
    }
    const ids = (list ?? []).map(o => o.id);
    return { patch, order: ids, deleted: (baseList ?? []).filter(b => !ids.includes(b.id)).map(b => b.id) };
  }

  function mergeList(baseList, d) {
    if ( !d ) return clone(baseList ?? []);
    const out = new Map();
    for ( const b of baseList ?? [] ) if ( !(d.deleted ?? []).includes(b.id) ) out.set(b.id, { ...clone(b), ...clone(d.patch?.[b.id] ?? {}) });
    for ( const [id, p] of Object.entries(d.patch ?? {}) ) {
      if ( !p._new ) continue;
      const o = clone(p);
      delete o._new;
      out.set(id, o);
    }
    const ordered = [];
    for ( const id of d.order ?? [] ) if ( out.has(id) ) { ordered.push(out.get(id)); out.delete(id); }
    return [...ordered, ...out.values()];   // anything new in the file since the last save goes last
  }

  /** The GM's edits as a patch over the module's data file: only changed fields, plus order, deletions and additions. */
  function diff(base, data) {
    return { schema: 2, zones: diffList(base.zones, data.zones), pins: diffList(base.pins, data.pins), routes: diffList(base.routes, data.routes),
      terrain: diffList(base.terrain, data.terrain),
      options: clone(data.options ?? {}), party: data.party ? clone(data.party) : null };
  }

  /** The module's data file with a saved patch on top. Also accepts the 0.1.0 format ({ zones: [...], pins: [...] }). */
  function merge(base, saved) {
    const data = clone(base);
    data.pins ??= [];
    data.routes ??= [];
    data.terrain ??= [];
    data.options = { fogUnknown: true, ...(data.options ?? {}) };
    if ( !saved || !Object.keys(saved).length ) return data;
    if ( Array.isArray(saved.zones) || Array.isArray(saved.pins) ) {
      saved = diff(base, { zones: saved.zones?.length ? saved.zones : base.zones, pins: Array.isArray(saved.pins) ? saved.pins : base.pins,
        routes: base.routes, options: data.options, party: null });
    }
    data.zones = mergeList(base.zones, saved.zones);
    data.pins = mergeList(base.pins, saved.pins);
    data.routes = mergeList(base.routes, saved.routes);
    if ( saved.terrain ) data.terrain = mergeList(base.terrain, saved.terrain);
    data.options = { ...data.options, ...(saved.options ?? {}) };
    if ( saved.party ) data.party = clone(saved.party);
    else delete data.party;
    return data;
  }

  /** A tileable cloud texture for the fog, the same every time. */
  let cloudTile = null;
  function clouds() {
    if ( cloudTile ) return cloudTile;
    const n = 256;
    const c = document.createElement("canvas");
    c.width = c.height = n;
    const g = c.getContext("2d");
    const img = g.createImageData(n, n);
    let seed = 20261112;
    const rnd = () => ((seed = ((seed * 1664525) + 1013904223) >>> 0) / 4294967296);
    const octaves = [4, 8, 16, 32].map(p => ({ p, v: Array.from({ length: p * p }, rnd) }));
    const smooth = t => t * t * (3 - (2 * t));
    for ( let y = 0; y < n; y++ ) for ( let x = 0; x < n; x++ ) {
      let v = 0;
      let amp = 0.5;
      for ( const { p, v: lat } of octaves ) {
        const fx = (x * p) / n;
        const fy = (y * p) / n;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const tx = smooth(fx - x0);
        const ty = smooth(fy - y0);
        const at = (i, j) => lat[((j % p) * p) + (i % p)];
        v += amp * ((at(x0, y0) * (1 - tx) * (1 - ty)) + (at(x0 + 1, y0) * tx * (1 - ty)) + (at(x0, y0 + 1) * (1 - tx) * ty) + (at(x0 + 1, y0 + 1) * tx * ty));
        amp /= 2;
      }
      const t = smooth(clamp((v - 0.25) / 0.45, 0, 1));
      const i = ((y * n) + x) * 4;
      img.data[i] = 38 + (62 * t);
      img.data[i + 1] = 32 + (52 * t);
      img.data[i + 2] = 24 + (40 * t);
      img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    cloudTile = c;
    return c;
  }

  /** A blotchy purple texture for blight that players can see, the same every time. */
  let creepTile = null;
  function creepTexture() {
    if ( creepTile ) return creepTile;
    const n = 256;
    const c = document.createElement("canvas");
    c.width = c.height = n;
    const g = c.getContext("2d");
    const img = g.createImageData(n, n);
    let seed = 7031;
    const rnd = () => ((seed = ((seed * 1664525) + 1013904223) >>> 0) / 4294967296);
    const octaves = [4, 8, 16, 32, 64].map(p => ({ p, v: Array.from({ length: p * p }, rnd) }));
    const smooth = t => t * t * (3 - (2 * t));
    for ( let y = 0; y < n; y++ ) for ( let x = 0; x < n; x++ ) {
      let v = 0;
      let amp = 0.5;
      for ( const { p, v: lat } of octaves ) {
        const fx = (x * p) / n;
        const fy = (y * p) / n;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const tx = smooth(fx - x0);
        const ty = smooth(fy - y0);
        const at = (i, j) => lat[((j % p) * p) + (i % p)];
        v += amp * ((at(x0, y0) * (1 - tx) * (1 - ty)) + (at(x0 + 1, y0) * tx * (1 - ty)) + (at(x0, y0 + 1) * (1 - tx) * ty) + (at(x0 + 1, y0 + 1) * tx * ty));
        amp /= 2;
      }
      const t = smooth(clamp((v - 0.38) / 0.4, 0, 1));
      const i = ((y * n) + x) * 4;
      img.data[i] = 70 + (40 * t);
      img.data[i + 1] = 18 + (14 * t);
      img.data[i + 2] = 96 + (60 * t);
      img.data[i + 3] = Math.round(255 * t);
    }
    g.putImageData(img, 0, 0);
    creepTile = c.toDataURL("image/png");
    return creepTile;
  }

  /* ---------- the viewer ---------- */

  function create(root, opts) {
    const GM = !!opts.gm;
    const uid = `ca${rid()}`;
    let data = normalize(opts.data);
    let vd = data;                        // what is drawn: all of it for the GM, playerData() for players and the preview
    const W = data.image.width;
    const H = data.image.height;
    let LAND = pathOf(data.land);
    const st = { vb: [0, 0, W, H], target: null, fitted: true, sel: null, tool: "select", layers: { tiers: false, blight: false, holders: false, rings: false, terrain: false },
      preview: false, measure: [], draft: [], cursor: null, hoverZone: null, hoverVertex: null, drag: null, pointers: new Map(), menu: false,
      panelOpen: true, confirm: null, lastClick: null, editing: false, offer: null, query: "", war: false, coast: false, plan: null,
      replay: null, alt: false, press: 0 };
    const hist = { undo: [], redo: [] };
    const fogCache = { key: "", url: "" };
    let raf = 0;

    function normalize(d) {
      d = clone(d);
      d.pins ??= [];
      d.zones ??= [];
      d.routes ??= [];
      d.terrain ??= [];
      d.land ??= [];
      d.options = { fogUnknown: true, ...(d.options ?? {}) };
      return d;
    }

    root.classList.add("campaign-atlas");
    root.classList.toggle("ca-gm", GM);
    root.tabIndex = -1;
    const mmH = Math.round((176 * H) / W);
    root.innerHTML = `<div class="ca-stage" data-mode="select">
        <svg class="ca-svg" preserveAspectRatio="xMidYMid meet">
          <defs>
            <clipPath id="${uid}-land"><path d="${LAND}" clip-rule="evenodd"/></clipPath>
            <path id="${uid}-coast" d="${LAND}" fill="none" vector-effect="non-scaling-stroke"/>
            <pattern id="${uid}-hatch" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0v14" stroke="#1a140e" stroke-opacity="0.3" stroke-width="2.500"/></pattern>
            <pattern id="${uid}-creep" width="512" height="512" patternUnits="userSpaceOnUse"><image href="${creepTexture()}" width="512" height="512"/></pattern>
            <radialGradient id="${uid}-vig" cx="50%" cy="50%" r="72%"><stop offset="62%" stop-color="#1a1208" stop-opacity="0"/><stop offset="100%" stop-color="#1a1208" stop-opacity="0.42"/></radialGradient>
            <g class="ca-dyn"></g>
          </defs>
          <rect class="ca-frame" x="-26" y="-26" width="${W + 52}" height="${H + 52}"/>
          <rect class="ca-frame-line" x="-15" y="-15" width="${W + 30}" height="${H + 30}"/>
          <image id="${uid}-img" href="${esc(opts.imageUrl)}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="none"/>
          <rect class="ca-vignette" width="${W}" height="${H}" fill="url(#${uid}-vig)"/>
          <g class="ca-zones" clip-path="url(#${uid}-land)"></g>
          <g class="ca-creep" clip-path="url(#${uid}-land)"></g>
          <g class="ca-terrain" clip-path="url(#${uid}-land)"></g>
          <g class="ca-fog" id="${uid}-fog"></g>
          <g class="ca-routes"></g>
          <g class="ca-labels"></g>
          <g class="ca-review"></g>
          <g class="ca-maptexts"></g>
          <g class="ca-pins"></g>
          <g class="ca-sketch"></g>
          <g class="ca-replay"></g>
          <g class="ca-over"></g>
          <g class="ca-pings"></g>
        </svg>
        <div class="ca-toolbar"></div>
        <div class="ca-weather" hidden></div>
        <div class="ca-status"></div>
        <div class="ca-corner">
          <svg class="ca-compass" viewBox="-60 -62 120 124" aria-hidden="true">${COMPASS}</svg>
          <svg class="ca-minimap" viewBox="0 0 ${W} ${H}" width="176" height="${mmH}"><use href="#${uid}-img"/><use href="#${uid}-fog"/><rect class="ca-mm-view"/></svg>
        </div>
        <div class="ca-scale"></div>
        <div class="ca-zoom">
          <button type="button" class="ca-btn" data-tool="zoom-in" data-tip="Zoom in (+)" aria-label="Zoom in" data-tip-pos="left">${icon("plus")}</button>
          <button type="button" class="ca-btn" data-tool="zoom-out" data-tip="Zoom out (-)" aria-label="Zoom out" data-tip-pos="left">${icon("minus")}</button>
          <button type="button" class="ca-btn" data-tool="fit" data-tip="Whole map (F)" aria-label="Whole map" data-tip-pos="left">${icon("fit")}</button>
        </div>
        <div class="ca-tip" hidden></div>
        <button type="button" class="ca-btn ca-panel-open" data-tool="panel" data-tip="Show the gazetteer" aria-label="Show the gazetteer" data-tip-pos="left" hidden>${icon("book")}</button>
        <aside class="ca-panel"></aside>
        <input type="file" class="ca-file" accept="application/json,.json" hidden>
      </div>`;
    const stage = root.querySelector(".ca-stage");
    const el = root.querySelector(".ca-svg");
    const q = s => el.querySelector(s);
    const dyn = q(".ca-dyn");
    const gZones = q(".ca-zones");
    const gTerrain = q(".ca-terrain");
    const gFog = q(".ca-fog");
    const gRoutes = q(".ca-routes");
    const gLabels = q(".ca-labels");
    const gTexts = q(".ca-maptexts");
    const gPins = q(".ca-pins");
    const gOver = q(".ca-over");
    const gSketch = q(".ca-sketch");
    const gCreep = q(".ca-creep");
    const gReplay = q(".ca-replay");
    const gPings = q(".ca-pings");
    const weatherBox = root.querySelector(".ca-weather");
    const toolbar = root.querySelector(".ca-toolbar");
    const status = root.querySelector(".ca-status");
    const scaleBar = root.querySelector(".ca-scale");
    const zoomBox = root.querySelector(".ca-zoom");
    const minimap = root.querySelector(".ca-minimap");
    const mmView = root.querySelector(".ca-mm-view");
    const tip = root.querySelector(".ca-tip");
    const panel = root.querySelector(".ca-panel");
    const panelOpen = root.querySelector(".ca-panel-open");
    const file = root.querySelector(".ca-file");

    /* ---------- helpers ---------- */

    const isGM = () => GM && !st.preview;
    const zone = id => data.zones.find(z => z.id === id);
    const pinOf = id => data.pins.find(p => p.id === id);
    const routeOf = id => data.routes.find(r => r.id === id);
    const terrainOf = id => data.terrain.find(t => t.id === id);
    const selId = type => (st.sel?.type === type ? st.sel.id : null);
    const size = () => [stage.clientWidth || 1, stage.clientHeight || 1];
    const kOf = (vb = st.vb) => vb[2] / size()[0];          // image px per screen px
    const round = pt => [Math.round(pt[0]), Math.round(pt[1])];
    const insets = () => ({ l: 16 + (st.leftInset || 0), t: 64, b: 48, r: st.panelOpen ? PANEL_W + 28 : 16 });
    const today = () => { try { return String(opts.today?.() ?? ""); } catch(err) { return ""; } };
    const mpp = () => data.milesPerPixel || 0;
    const days = (m, pace) => { const v = data.paces?.[pace]; return v ? m / v : 0; };
    const dayText = d => (d < 0.95 ? "under a day" : `${d.toFixed(1).replace(/\.0$/, "")} day${Math.abs(d - 1) < 0.05 ? "" : "s"}`);

    function toImage(ev) {
      const r = el.getBoundingClientRect();
      return [st.vb[0] + (((ev.clientX - r.left) / r.width) * st.vb[2]), st.vb[1] + (((ev.clientY - r.top) / r.height) * st.vb[3])];
    }

    function zoneAt(pt, d = vd) {
      if ( !onLand(pt, d.land) ) return null;
      return d.zones.find(z => z.polygons.some(p => pointInPolygon(pt, p))) ?? null;
    }

    function routeAt(pt) {
      const reach = 7 * kOf();
      let best = null;
      for ( const r of vd.routes ) for ( let i = 1; i < r.points.length; i++ ) {
        const dist = distToSegment(pt, r.points[i - 1], r.points[i]);
        if ( dist < reach && (!best || dist < best.dist) ) best = { dist, r };
      }
      return best?.r ?? null;
    }

    /** Where a terrain area covers a point: its type, or null. */
    function terrainAt(pt) {
      return (vd.terrain ?? []).find(t => t.points.length > 2 && pointInPolygon(pt, t.points)) ?? null;
    }

    /**
     * A measured route as travelled: a leg whose two ends both sit on the same known road follows that road;
     * other legs go straight. Returns { path, legs: [{ a, b, pace }] } with pace "road" | "overland" | "rough" | "sea" | null.
     */
    function journey(points) {
      const reach = Math.max(14, 9 * kOf());
      const path = [points[0]];
      const legs = [];
      const straight = (a, b) => {
        // Straight legs: rough where they cross difficult terrain, overland elsewhere, in short steps.
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const n = Math.max(1, Math.ceil(len / 6));
        for ( let i = 0; i < n; i++ ) {
          const p = [a[0] + ((b[0] - a[0]) * i / n), a[1] + ((b[1] - a[1]) * i / n)];
          const q = [a[0] + ((b[0] - a[0]) * (i + 1) / n), a[1] + ((b[1] - a[1]) * (i + 1) / n)];
          legs.push({ a: p, b: q, pace: terrainAt([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]) ? "rough" : "overland" });
        }
      };
      for ( let i = 1; i < points.length; i++ ) {
        const a = points[i - 1];
        const b = points[i];
        let best = null;
        for ( const r of vd.routes ) {
          if ( r.points.length < 2 ) continue;
          const pa = project(a, r.points);
          const pb = project(b, r.points);
          if ( pa.dist > reach || pb.dist > reach ) continue;
          if ( !best || (pa.dist + pb.dist) < best.cost ) best = { r, pa, pb, cost: pa.dist + pb.dist };
        }
        if ( !best ) { straight(a, b); path.push(b); continue; }
        const along = between(best.r.points, best.pa, best.pb);
        const t = ROUTE_TYPES[best.r.type] ?? ROUTE_TYPES.road;
        const pace = t.pace ?? "sea";
        straight(a, along[0]);
        for ( let j = 1; j < along.length; j++ ) legs.push({ a: along[j - 1], b: along[j], pace });
        straight(along.at(-1), b);
        path.push(...along, b);
      }
      return { path, legs };
    }

    /** Miles by pace for a travelled route, and the days on foot (sea legs count no days). */
    function tally(points) {
      const t = journey(points);
      const by = { road: 0, overland: 0, rough: 0, sea: 0 };
      for ( const l of t.legs ) by[l.pace] = (by[l.pace] ?? 0) + (Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]) * mpp());
      const total = Object.values(by).reduce((x, y) => x + y, 0);
      const foot = ["road", "overland", "rough"].reduce((d, k) => d + days(by[k], k), 0);
      return { ...t, by, total, foot };
    }

    function miles(points) {
      let px = 0;
      for ( let i = 1; i < points.length; i++ ) px += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
      return px * mpp();
    }

    function bounds(polys, pad = 0.12) {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for ( const poly of polys ) for ( const p of poly ) {
        x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
      }
      if ( !isFinite(x0) ) return null;
      x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(W, x1); y1 = Math.min(H, y1);
      const p = Math.max(x1 - x0, y1 - y0, 60) * pad;
      return [x0 - p, y0 - p, x1 + p, y1 + p];
    }

    /* ---------- view: pan, zoom, animation ---------- */

    function frameOf(x0, y0, x1, y1) {
      const [sw, sh] = size();
      const i = insets();
      const k = Math.max((x1 - x0) / Math.max(40, sw - i.l - i.r), (y1 - y0) / Math.max(40, sh - i.t - i.b));
      const cx = ((x0 + x1) / 2) + (((i.r - i.l) / 2) * k);
      const cy = ((y0 + y1) / 2) + (((i.b - i.t) / 2) * k);
      return [cx - ((sw * k) / 2), cy - ((sh * k) / 2), sw * k, sh * k];
    }
    const fitK = () => kOf(frameOf(-30, -30, W + 30, H + 30));

    function norm(vb) {
      const [sw, sh] = size();
      const maxK = fitK() * 1.1;
      const k = clamp(vb[2] / sw, Math.min(0.2, maxK), maxK);
      const cx = clamp(vb[0] + (vb[2] / 2), 0, W);
      const cy = clamp(vb[1] + (vb[3] / 2), 0, H);
      return [cx - ((sw * k) / 2), cy - ((sh * k) / 2), sw * k, sh * k];
    }

    function applyView() {
      el.setAttribute("viewBox", st.vb.map(v => v.toFixed(2)).join(" "));
      const k = kOf();
      el.style.setProperty("--k", k.toFixed(4));
      const fs = Math.min(Math.max(34, 12 * k), 30 * k);
      gLabels.setAttribute("font-size", fs.toFixed(1));
      gTexts.setAttribute("font-size", (fs * 0.74).toFixed(1));
      root.classList.toggle("ca-near", k < 1.5);
      root.classList.toggle("ca-zoomed", k < fitK() * 0.72);
      mmView.setAttribute("x", st.vb[0].toFixed(0));
      mmView.setAttribute("y", st.vb[1].toFixed(0));
      mmView.setAttribute("width", st.vb[2].toFixed(0));
      mmView.setAttribute("height", st.vb[3].toFixed(0));
      drawScale(k);
    }

    function setView(vb, animate = false) {
      vb = norm(vb);
      if ( animate ) {
        st.target = vb;
        if ( !raf ) raf = requestAnimationFrame(step);
        return;
      }
      st.target = null;
      st.vb = vb;
      applyView();
    }

    function step() {
      raf = 0;
      if ( !st.target ) return;
      const t = st.target;
      const done = Math.abs(t[2] - st.vb[2]) < st.vb[2] * 0.002 && Math.hypot(t[0] - st.vb[0], t[1] - st.vb[1]) < st.vb[2] * 0.0008;
      st.vb = done ? t : st.vb.map((v, i) => v + ((t[i] - v) * 0.2));
      if ( done ) st.target = null;
      else raf = requestAnimationFrame(step);
      applyView();
    }

    function fit(animate = true) {
      st.fitted = true;
      setView(frameOf(-30, -30, W + 30, H + 30), animate);
    }

    function zoomBy(f, at = null) {
      const b = st.target ?? st.vb;
      const [sw] = size();
      const maxK = fitK() * 1.1;
      const k = clamp((b[2] / sw) * f, Math.min(0.2, maxK), maxK);
      const s = (k * sw) / b[2];
      const fx = at ? at[0] : 0.5;
      const fy = at ? at[1] : 0.5;
      st.fitted = false;
      setView([b[0] + (fx * b[2] * (1 - s)), b[1] + (fy * b[3] * (1 - s)), b[2] * s, b[3] * s], true);
    }

    function flyBox(b) {
      if ( !b ) return;
      st.fitted = false;
      setView(frameOf(...b), true);
    }
    const flyTo = z => flyBox(bounds(z.polygons));

    function centerOn(x, y, animate = true) {
      const b = st.target ?? st.vb;
      st.fitted = false;
      setView([x - (b[2] / 2), y - (b[3] / 2), b[2], b[3]], animate);
    }

    function drawScale(k) {
      if ( !mpp() ) { scaleBar.hidden = true; return; }
      const steps = [1, 2, 5, 10, 25, 50, 100, 200, 500, 1000];
      let m = steps[0];
      for ( const s of steps ) if ( s / mpp() / k <= 150 ) m = s;
      const d = days(m, "overland");
      scaleBar.innerHTML = `<div class="ca-scale-bar" style="width:${(m / mpp() / k).toFixed(0)}px"></div><div class="ca-scale-text">${m} miles${d ? ` &middot; ${dayText(d)} overland` : ""}</div>`;
    }

    /* ---------- history ---------- */

    function snap() {
      hist.undo.push(JSON.stringify(data));
      if ( hist.undo.length > 100 ) hist.undo.shift();
      hist.redo.length = 0;
    }

    function fixSelection() {
      if ( !st.sel ) return;
      const { type, id } = st.sel;
      const ok = type === "journey" ? !!st.plan : type === "coast" ? isGM() && !!data.land[id] : type === "zone" ? vd.zones.some(z => z.id === id && (isGM() || z.discovered))
        : type === "pin" ? vd.pins.some(p => p.id === id) : type === "terrain" ? isGM() && data.terrain.some(t => t.id === id) : vd.routes.some(r => r.id === id);
      if ( !ok ) st.sel = null;
    }

    /** Redraw after a change to the data and tell the host. */
    function commit({ repanel = true } = {}) {
      build();
      if ( repanel ) drawPanel();
      drawToolbar();
      opts.onChange?.(clone(data));
    }

    function travel(from, to) {
      if ( !from.length ) return;
      to.push(JSON.stringify(data));
      data = JSON.parse(from.pop());
      st.confirm = st.offer = null;
      st.editing = false;
      commit();
    }
    const undo = () => travel(hist.undo, hist.redo);
    const redo = () => travel(hist.redo, hist.undo);

    function reveal(z, on) {
      z.discovered = on;
      if ( on && !z.revealedOn ) { const d = today(); if ( d ) z.revealedOn = d; }
    }

    /* ---------- fog: painted once per change onto a canvas, with soft edges and a cloud texture ---------- */

    function fogUrl() {
      const all = vd.options?.fogUnknown !== false;
      const key = JSON.stringify([all, LAND.length, vd.zones.map(z => [z.discovered, z.polygons])]);
      if ( key === fogCache.key ) return fogCache.url;
      const s = 0.5;
      const make = () => { const c = document.createElement("canvas"); c.width = Math.round(W * s); c.height = Math.round(H * s); return c; };
      const a = make();
      const x = a.getContext("2d");
      x.scale(s, s);
      x.clip(new Path2D(LAND), "evenodd");
      x.fillStyle = "#fff";
      if ( all ) x.fillRect(0, 0, W, H);
      for ( let i = vd.zones.length - 1; i >= 0; i-- ) {
        x.globalCompositeOperation = vd.zones[i].discovered ? "destination-out" : "source-over";
        x.fill(new Path2D(pathOf(vd.zones[i].polygons)));
      }
      const b = make();
      const y = b.getContext("2d");
      y.filter = "blur(5px)";
      y.drawImage(a, 0, 0);
      y.filter = "none";
      y.globalAlpha = 0.9;          // a second, sharper pass keeps the fog solid right up to the edge
      y.drawImage(a, 0, 0);
      y.globalAlpha = 1;
      y.globalCompositeOperation = "source-in";
      y.fillStyle = y.createPattern(clouds(), "repeat");
      y.fillRect(0, 0, b.width, b.height);
      fogCache.key = key;
      fogCache.url = b.toDataURL("image/webp", 0.86);
      return fogCache.url;
    }

    function drawFog(on) {
      const cur = gFog.querySelector("image:not(.out)");
      if ( !on ) { gFog.replaceChildren(); return; }
      const url = fogUrl();
      if ( cur?.getAttribute("href") === url ) return;
      const im = document.createElementNS(NS, "image");
      im.setAttribute("href", url);
      im.setAttribute("width", W);
      im.setAttribute("height", H);
      im.setAttribute("class", "ca-fog-img");
      // The new fog goes underneath at full strength and the old one fades out on top, so a revealed region clears like mist
      // and nothing still hidden is ever uncovered, even if the fade stalls in a background tab.
      gFog.insertBefore(im, cur ?? null);
      if ( !cur ) return;
      cur.getBoundingClientRect();
      cur.classList.add("out");
      setTimeout(() => cur.remove(), 1700);
    }

    /* ---------- drawing the map ---------- */

    const at = (x, y) => `style="transform:translate(${x}px,${y}px) scale(var(--k))"`;
    const holderColor = z => (z.factionName ? PALETTE[hash(z.factionName) % PALETTE.length] : "#77705f");

    function build() {
      const g = isGM();
      drawSketch();
      vd = g ? data : playerData(data, opts.isMet);
      const ld = pathOf(vd.land ?? []);
      if ( ld !== LAND ) {
        LAND = ld;
        dyn.parentNode.querySelector(`#${uid}-land path`)?.setAttribute("d", LAND);
        dyn.parentNode.querySelector(`#${uid}-coast`)?.setAttribute("d", LAND);
      }
      fixSelection();
      const war = warOn();
      root.classList.toggle("ca-war", war);
      const from = FX.blight.on ? blightFrom(data) : 0;
      let creep = "";
      const zp = vd.zones.map(z => pathOf(z.polygons));
      let defs = "";
      let zones = "";
      let labels = "";
      vd.zones.forEach((z, i) => {
        defs += `<mask id="${uid}-m${i}" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#fff"/>${
          zp.slice(0, i).map(d => `<path d="${d}" fill="#000"/>`).join("")}</mask><clipPath id="${uid}-c${i}"><path d="${zp[i]}"/></clipPath>`;
        if ( !g && !z.discovered ) return;
        const blight = FX.blight.on && g && st.layers.blight && !war;
        const holders = (g && st.layers.holders && !blight) || war;
        const lv = clamp(Number(z.blight) || 0, 0, 5);
        if ( from && lv >= from && z.discovered !== false && (g || z.blight !== undefined) ) {
          creep += `<g class="ca-creep-zone lv${lv}" clip-path="url(#${uid}-c${i})" mask="url(#${uid}-m${i})"><rect class="ca-creep-tex" x="-256" y="-256" width="${W + 512}" height="${H + 512}" fill="url(#${uid}-creep)"/><path class="ca-creep-edge" d="${zp[i]}"/></g>`;
        }
        const cls = ["ca-zone", selId("zone") === z.id ? "sel" : "", st.hoverZone === z.id ? "hover" : "", z.discovered ? "" : "hidden"].join(" ");
        const zc = blight ? BLIGHT : holders ? holderColor(z) : color(z.color);
        const zo = blight ? (0.06 + (0.14 * clamp(Number(z.blight) || 0, 0, 5))).toFixed(2) : holders ? "0.34" : "";
        const borders = zp.slice(0, i + 1).join("");
        zones += `<g class="${cls}" data-zone="${esc(z.id)}" mask="url(#${uid}-m${i})" clip-path="url(#${uid}-c${i})" style="--zc:${zc}${zo ? `;--zo:${zo}` : ""}">
          <path class="ca-zone-fill" d="${zp[i]}"/>${z.discovered ? "" : `<path d="${zp[i]}" fill="url(#${uid}-hatch)"/>`}
          <use class="ca-zone-band" href="#${uid}-coast"/><path class="ca-zone-band" d="${borders}"/><path class="ca-zone-line" d="${borders}"/></g>`;
        if ( !z.label ) return;
        const sub = [];
        if ( FX.tiers && g && st.layers.tiers && (z.tier || z.levels) ) sub.push([z.tier ? `Tier ${z.tier}` : "", z.levels ? `Levels ${z.levels}` : ""].filter(Boolean).join(" · "));
        if ( blight ) { const n = clamp(Number(z.blight) || 0, 0, 5); sub.push(n ? `${bName()} ${n} · ${bLevel(n)}` : `No ${bNoun()}`); }
        if ( holders ) sub.push(z.factionName || "Unclaimed");
        if ( war && FX.blight.on && z.blight !== undefined && lv ) sub.push(`${bName()}: ${bLevel(lv)}`);
        labels += `<text class="ca-label${z.discovered ? "" : " dim"}${selId("zone") === z.id ? " sel" : ""}" x="${z.label[0]}" y="${z.label[1]}"><tspan>${esc(z.name)}</tspan>${
          sub.map(s => `<tspan class="ca-label-sub" x="${z.label[0]}" dy="1.500em">${esc(s)}</tspan>`).join("")}</text>`;
      });

      let terrain = "";
      if ( showTerrain() ) {
        for ( const t of vd.terrain ?? [] ) {
          if ( t.points.length < 3 ) continue;
          const tc = (TERRAIN_TYPES[t.type] ?? TERRAIN_TYPES.mountains).color;
          terrain += `<path class="ca-terr${selId("terrain") === t.id ? " sel" : ""}" data-terrain="${esc(t.id)}" d="${pathOf([t.points])}" style="--tc:${tc}"/>`;
        }
      }

      let routes = "";
      for ( const r of vd.routes ) {
        if ( r.points.length < 2 ) continue;
        const d = lineOf(r.points);
        routes += `<g class="ca-route ${ROUTE_TYPES[r.type] ? r.type : "road"}${selId("route") === r.id ? " sel" : ""}${g && !r.discovered ? " dim" : ""}"><path class="ca-route-case" d="${d}"/><path class="ca-route-line" d="${d}"/></g>`;
      }
      const party = vd.party;
      if ( party?.trail?.length ) routes += `<path class="ca-trail" d="${lineOf([...party.trail.map(t => [t.x, t.y]), [party.x, party.y]])}"/>`;
      if ( party && st.layers.rings && mpp() && data.paces?.overland ) {
        for ( const n of [1, 2, 3] ) {
          const r = (n * data.paces.overland) / mpp();
          routes += `<circle class="ca-ring" cx="${party.x}" cy="${party.y}" r="${r.toFixed(1)}"/><g ${at(party.x, party.y - r)}><text class="ca-ring-label" y="-6">${n} day${n > 1 ? "s" : ""}</text></g>`;
        }
      }

      let pins = "";
      let texts = "";
      for ( const p of vd.pins ) {
        const dim = g && (!p.discovered || p.gmOnly);
        const sel = selId("pin") === p.id;
        if ( p.type === "label" ) {
          texts += `<text class="ca-maptext${sel ? " sel" : ""}${dim ? " dim" : ""}" data-pin="${esc(p.id)}" x="${p.x}" y="${p.y}">${esc(p.name)}</text>`;
          continue;
        }
        const t = PIN_TYPES[p.type] ?? PIN_TYPES.landmark;
        pins += `<g class="ca-pin${sel ? " sel" : ""}${dim ? " dim" : ""}" data-pin="${esc(p.id)}" ${at(p.x, p.y)}>
          <circle class="ca-pin-ring" r="14"/><circle class="ca-pin-disc" r="9.500" fill="${t.color}"/>${GLYPHS[p.type] ?? GLYPHS.landmark}
          <text class="ca-pin-label" x="15" y="4.500">${esc(p.name)}</text></g>`;
      }
      if ( party ) {
        pins += `<g class="ca-party" data-party="1" ${at(party.x, party.y)}>
          <circle class="ca-party-pulse" r="12"/><circle class="ca-party-disc" r="11"/><path d="M-3.500 6V-6M-3.500-6h8l-2.200 3 2.200 3h-8" fill="none" stroke="#2a1f14" stroke-width="1.800" stroke-linecap="round" stroke-linejoin="round"/>
          <text class="ca-pin-label" x="16" y="4.500">The party</text></g>`;
      }

      dyn.innerHTML = defs;
      gZones.innerHTML = zones;
      gCreep.innerHTML = creep;
      gTerrain.innerHTML = terrain;
      drawFog(!g);
      gRoutes.innerHTML = routes;
      gLabels.innerHTML = labels;
      gTexts.innerHTML = texts;
      gPins.innerHTML = pins;
      buildOverlay();
    }

    /** The shape whose points are being edited: the selected region's polygons or the selected route's line. */
    function editShape() {
      if ( !isGM() || st.tool !== "edit" || !st.sel ) return null;
      if ( st.sel.type === "zone" ) { const z = zone(st.sel.id); return z ? { polys: z.polygons, closed: true, zone: z } : null; }
      if ( st.sel.type === "route" ) { const r = routeOf(st.sel.id); return r ? { polys: [r.points], closed: false } : null; }
      if ( st.sel.type === "terrain" ) { const t = terrainOf(st.sel.id); return t ? { polys: [t.points], closed: true } : null; }
      if ( st.sel.type === "coast" ) { const c = data.land[st.sel.id]; return c ? { polys: [c], closed: true, coast: true } : null; }
      return null;
    }

    /** The war table: the GM can always open it; players only once the GM has turned it on. */
    const warAllowed = () => FX.warTable && (isGM() || GM || !!data.options?.warTable);
    const warOn = () => FX.warTable && st.war && (GM || !!data.options?.warTable);

    /** Terrain areas are drawn while measuring, while editing them, or with the GM's terrain layer on. */
    function showTerrain() {
      if ( st.tool === "measure" ) return true;
      if ( !isGM() ) return false;
      return st.layers.terrain || st.tool === "terrain" || st.sel?.type === "terrain";
    }

    const drafting = () => ["draw", "road", "terrain", "split"].includes(st.tool);
    const openDraft = () => ["road", "split"].includes(st.tool);

    /** Everyone's freehand drawings (opts.sketch), and the stroke being drawn now. */
    function drawSketch() {
      if ( !opts.sketch ) return;
      const line = pts => pts.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
      let h = "";
      for ( const sk of opts.sketch.list() ?? [] ) {
        if ( (sk.points?.length ?? 0) < 2 ) continue;
        h += `<polyline class="ca-sketch-line${st.tool === "erase" && opts.sketch.canRemove(sk) ? " erasable" : ""}" data-sketch="${esc(sk.id)}" points="${line(sk.points)}" stroke="${esc(sk.color || "#c0392b")}"/>`;
      }
      if ( st.stroke?.length > 1 ) h += `<polyline class="ca-sketch-line live" points="${line(st.stroke)}" stroke="${esc(opts.sketch.color || "#c0392b")}"/>`;
      gSketch.innerHTML = h;
    }

    /** The drawing nearest a point, if one is within reach. */
    function sketchAt(pt) {
      const reach = 10 * kOf();
      let best = null;
      for ( const sk of opts.sketch?.list() ?? [] ) {
        const p = sk.points ?? [];
        for ( let i = 1; i < p.length; i++ ) {
          const [ax, ay] = p[i - 1], [bx, by] = p[i];
          const L2 = ((bx - ax) ** 2) + ((by - ay) ** 2) || 1;
          const t = Math.max(0, Math.min(1, (((pt[0] - ax) * (bx - ax)) + ((pt[1] - ay) * (by - ay))) / L2));
          const dist = Math.hypot(pt[0] - (ax + (t * (bx - ax))), pt[1] - (ay + (t * (by - ay))));
          if ( dist < reach && (!best || dist < best.dist) ) best = { dist, sk };
        }
      }
      return best?.sk ?? null;
    }

    function buildOverlay() {
      let h = "";
      const shape = editShape();
      if ( shape ) {
        h += `<path class="ca-edit-outline" d="${shape.closed ? pathOf(shape.polys) : lineOf(shape.polys[0])}"/>`;
        shape.polys.forEach((poly, pi) => poly.forEach((pt, vi) => {
          if ( !shape.closed && vi === poly.length - 1 ) return;
          const n = poly[(vi + 1) % poly.length];
          h += `<circle class="ca-handle ca-mid" r="4" data-poly="${pi}" data-after="${vi}" ${at((pt[0] + n[0]) / 2, (pt[1] + n[1]) / 2)}/>`;
        }));
        shape.polys.forEach((poly, pi) => poly.forEach((pt, vi) => {
          h += `<circle class="ca-handle ca-vertex" r="5.500" data-poly="${pi}" data-vertex="${vi}" ${at(pt[0], pt[1])}/>`;
        }));
        const z = shape.zone;
        if ( z?.label ) h += `<rect class="ca-handle ca-label-handle" x="-6" y="-6" width="12" height="12" rx="2" ${at(z.label[0], z.label[1] + (22 * kOf()))}/>`;
      }
      if ( drafting() && st.draft.length ) {
        const pts = st.cursor ? [...st.draft, st.cursor] : st.draft;
        const closed = !openDraft() && pts.length > 2;
        h += `<path class="ca-draft${openDraft() ? " open" : ""}${st.tool === "split" ? " cut" : ""}" d="${lineOf(pts)}${closed ? "Z" : ""}"/>`;
        st.draft.forEach((p, i) => {
          const first = i === 0 && !openDraft() && st.draft.length > 2;
          h += `<circle class="ca-draft-dot${first ? " first" : ""}" r="${first ? 7 : 4.5}" ${at(p[0], p[1])}/>`;
        });
      }
      if ( st.tool === "measure" && st.measure.length ) {
        const pts = st.cursor ? [...st.measure, st.cursor] : st.measure;
        const poly = list => list.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
        if ( st.measure.length > 1 ) h += `<polyline class="ca-measure" points="${poly(journey(st.measure).path)}"/>`;
        if ( st.cursor ) h += `<polyline class="ca-measure live" points="${poly(journey([st.measure.at(-1), st.cursor]).path)}"/>`;
        for ( const p of st.measure ) h += `<circle class="ca-measure-dot" r="4.500" ${at(p[0], p[1])}/>`;
        const end = pts.at(-1);
        if ( pts.length > 1 ) h += `<g ${at(end[0], end[1])}><text class="ca-measure-label" x="12" y="-10">${Math.round(tally(pts).total)} mi</text></g>`;
      }
      gOver.innerHTML = h;
    }

    function markHover() {
      for ( const n of gZones.children ) n.classList.toggle("hover", n.dataset.zone === st.hoverZone);
      for ( const n of panel.querySelectorAll("[data-row-zone]") ) n.classList.toggle("hover", n.dataset.rowZone === st.hoverZone);
    }

    /* ---------- toolbar, status, menu ---------- */

    function drawToolbar() {
      const g = isGM();
      const b = (id, ic, tipText, { active = false, disabled = false, label = "" } = {}) =>
        `<button type="button" class="ca-btn${active ? " active" : ""}${label ? " ca-btn-text" : ""}" data-tool="${id}" data-tip="${esc(tipText)}" aria-label="${esc(tipText)}" ${disabled ? "disabled" : ""}>${icon(ic)}${label ? `<span>${esc(label)}</span>` : ""}</button>`;
      const sep = `<span class="ca-sep"></span>`;
      const rings = data.party ? b("rings", "rings", "Show how far the party can march in 1, 2 and 3 days (D)", { active: st.layers.rings, label: GM ? "" : "Day's march" }) : "";
      let h = opts.title ? `<span class="ca-title">${esc(opts.title)}</span>${sep}` : "";
      const ping = opts.onPing ? b("ping", "ping", "Ping a spot for everyone (or hold the mouse down on the map)", { active: st.tool === "ping" }) : "";
      const replay = replayPath() ? b("replay", "replay", "Previously on: replay the party's moves since the last session", { active: !!st.replay, label: GM ? "" : "Previously on" }) : "";
      const warBtn = warAllowed() ? b("war", "war", st.war ? "Back to the map" : `The war table: who holds what${FX.blight.on ? `, and the ${bNoun()}` : ""}`, { active: st.war, label: GM ? "" : "War table" }) : "";
      const sketchBtns = opts.sketch ? b("sketch", "pen", "Draw on the map: drag to draw. Everyone sees it (S)", { active: st.tool === "sketch" })
        + b("erase", "eraser", GM ? "Erase a drawing: click it" : "Erase one of your drawings: click it", { active: st.tool === "erase" }) : "";
      if ( !GM ) {
        h += b("measure", "measure", "Measure a route (M)", { active: st.tool === "measure", label: "Measure" }) + rings + ping + sketchBtns
          + (opts.playerPins ? b("note", "note", "Drop a note pin with your own journal entry", { active: st.tool === "note" }) : "") + replay + warBtn;
      }
      else {
        h += b("select", "select", "Select and pan (V)", { active: st.tool === "select" }) + b("measure", "measure", "Measure a route (M)", { active: st.tool === "measure" }) + sketchBtns;
        if ( g ) {
          h += sep + b("edit", "edit", "Edit borders and roads (E)", { active: st.tool === "edit" }) + b("draw", "draw", "Draw a new region (N)", { active: st.tool === "draw" })
            + b("road", "road", "Draw a road or route (R)", { active: st.tool === "road" })
            + b("terrain", "terrain", "Draw difficult terrain: mountains, forest, swamp (A)", { active: st.tool === "terrain" })
            + b("pin", "pin", "Add a pin (P)", { active: st.tool === "pin" })
            + b("party", "party", "Place the party marker (G)", { active: st.tool === "party" })
            + sep + (FX.tiers ? b("tiers", "tiers", "Show tiers and levels (T)", { active: st.layers.tiers }) : "") + (FX.blight.on ? b("blight", "blight", `Show ${bNoun()} (B)`, { active: st.layers.blight }) : "")
            + b("holders", "holders", "Color regions by who holds them (H)", { active: st.layers.holders });
        }
        h += rings + ping + replay + warBtn + sep + b("preview", "eye", st.preview ? "Back to the GM view" : "See what players see", { active: st.preview, label: st.preview ? "Player view" : "" });
        if ( g ) {
          h += sep + b("undo", "undo", "Undo (Ctrl+Z)", { disabled: !hist.undo.length }) + b("redo", "redo", "Redo (Ctrl+Y)", { disabled: !hist.redo.length })
            + sep + b("menu", "more", "More", { active: st.menu });
        }
      }
      if ( st.menu && g ) {
        const item = (id, ic, label, cls = "") => `<button type="button" class="ca-menu-item ${cls}" data-tool="${id}">${icon(ic)}<span>${esc(label)}</span></button>`;
        h += `<div class="ca-menu">${item("fog", "fog", `Fog all unexplored land: ${data.options.fogUnknown !== false ? "on" : "off"}`)}
          ${item("terrain-layer", "terrain", `Show difficult terrain: ${st.layers.terrain ? "on" : "off"}`)}
          ${data.party?.trail?.length ? item("trail-clear", "road", "Clear the party's trail") : ""}
          ${data.party ? item("session", "replay", `Start a new session${(data.sessions ?? []).length ? ` (session ${(data.sessions ?? []).length + 1})` : ""}: stamp the trail`) : ""}
          <span class="ca-menu-sep"></span>${FX.warTable ? item("war-players", "war", `War table for players: ${data.options.warTable ? "on" : "off (hidden)"}`) : ""}
          ${FX.blight.on ? item("blight-from", "blight", `Players see ${bNoun()} from: ${blightFrom(data) ? `${bLevel(blightFrom(data))} (${blightFrom(data)})` : "never"}`) : ""}
          ${item("coast", "coast", `Edit coastlines: ${st.coast ? "on" : "off"}`)}
          ${data.party ? item("party-remove", "party", "Remove the party marker") : ""}
          <span class="ca-menu-sep"></span>${item("export-json", "download", "Save atlas backup (JSON)")}${item("import-json", "upload", "Load atlas backup (JSON)")}
          ${(opts.actions ?? []).length ? `<span class="ca-menu-sep"></span>` : ""}
          ${(opts.actions ?? []).map((a, i) => item(`action-${i}`, a.icon ?? "download", a.label, a.danger ? "danger" : "")).join("")}</div>`;
      }
      toolbar.innerHTML = h;
      stage.dataset.mode = st.tool;
      drawWeather();
      drawStatus();
    }

    function drawWeather() {
      let w = null;
      try { w = opts.weather?.() ?? null; } catch(err) { w = null; }
      weatherBox.hidden = !w || (!w.season && !w.text);
      if ( weatherBox.hidden ) return;
      weatherBox.innerHTML = `${icon("weather")}${w.season ? `<span class="ca-season">${esc(w.season)}</span>` : ""}${w.text ? `<b>${esc(w.text)}</b>` : ""}`;
      weatherBox.title = w.date ? `Weather for ${w.date}` : "";
    }

    function drawStatus() {
      const g = isGM();
      let h = "";
      if ( st.tool === "measure" ) {
        if ( st.measure.length > 1 ) {
          const t = tally(st.measure);
          const parts = [["road", "road"], ["overland", "overland"], ["rough", "rough"], ["sea", "sea"]]
            .filter(([k]) => t.by[k] >= 0.5).map(([k, label]) => `${Math.round(t.by[k])} ${label}`);
          h = `<strong>${Math.round(t.total)} miles</strong><span class="ca-stat"><em>On foot</em> ${dayText(t.foot)}${t.by.sea >= 0.5 ? " plus the crossing" : ""}</span>
            ${parts.length > 1 ? `<span class="ca-stat ca-mix">${parts.join(" · ")}</span>` : ""}
            <button type="button" class="ca-link" data-tool="plan">Plan the journey</button><button type="button" class="ca-link" data-tool="measure-clear">Clear</button>`;
        } else {
          h = `<span>Click the map to plot a route. Points on a road follow it. Backspace removes the last point; Esc clears.</span>`;
          if ( vd.party && !st.measure.length ) h += `<button type="button" class="ca-link" data-tool="measure-party">Start at the party</button>`;
        }
      } else if ( g && st.tool === "edit" ) {
        h = editShape() ? `<span>Drag a point to reshape; drag a faint midpoint to add one; right-click to remove. Alt turns off snapping.</span>`
          : (st.coast ? `<span>Coastline editing: click the land to edit its coastline. "Edit coastlines" in the More menu turns it off.</span>` : `<span>Click a region or a road to edit its points.</span>`);
      } else if ( g && st.tool === "draw" ) h = `<span>Click to outline a new region; Enter finishes, Esc cancels. It takes only land no other region claims.</span>`;
      else if ( g && st.tool === "road" ) h = `<span>Click along the road; Enter or a double-click finishes, Esc cancels.</span>`;
      else if ( g && st.tool === "terrain" ) h = st.draft.length ? `<span>Keep clicking around the area; Enter, a double-click or a click on the first point finishes. Esc cancels.</span>`
        : `<span>Click to outline mountains, forest or swamp: Measure uses the rough-country pace inside. Click inside an area to select it.</span>`;
      else if ( g && st.tool === "pin" ) h = `<span>Click where the pin goes.</span>`;
      else if ( g && st.tool === "split" ) h = `<span>Draw a line right across ${esc(zone(st.sel?.id)?.name ?? "the region")}: click points, Enter or a double-click cuts. Esc cancels.</span>`;
      else if ( st.tool === "sketch" ) h = `<span>Drag to draw. Everyone with the atlas sees it, and it stays until it's erased.</span>`;
      else if ( st.tool === "erase" ) h = `<span>Click a drawing to erase it.${isGM() ? " Clear all drawings is in the More menu." : " You can erase your own."}</span>`;
      else if ( st.tool === "ping" ) h = `<span>Click a spot to ping it for everyone with the atlas open.${GM ? " Shift-click also centers their view on it." : ""}</span>`;
      else if ( st.tool === "note" ) h = `<span>Click where your note goes. You'll get a journal entry of your own to fill in.</span>`;
      else if ( st.replay ) h = `<span>${icon("replay")} <b>Previously on…</b> ${esc(st.replay.summary)}</span><button type="button" class="ca-link" data-tool="replay">Stop</button>`;
      else if ( g && st.coast && st.tool === "edit" && st.sel?.type !== "coast" ) h = `<span>Coastline editing: click the land to edit its coastline.</span>`;
      else if ( g && st.tool === "party" ) h = `<span>Click where the party is. Afterwards you can drag the marker at any time.</span>`;
      else if ( st.preview ) h = `<span>${icon("eye")} This is what your players see.</span><button type="button" class="ca-link" data-tool="preview">Back to GM view</button>`;
      else if ( g && st.offer && zone(st.offer) && !zone(st.offer).discovered ) {
        h = `<span>The party has entered <b>${esc(zone(st.offer).name)}</b>, which players can't see yet.</span>
          <button type="button" class="ca-link" data-tool="offer-yes">Reveal it</button><button type="button" class="ca-link dim" data-tool="offer-no">Not yet</button>`;
      }
      status.innerHTML = h;
      status.hidden = !h;
    }

    function setTool(tool) {
      if ( st.replay ) stopReplay();
      st.tool = st.tool === tool ? "select" : tool;
      st.measure = [];
      st.draft = [];
      st.cursor = null;
      st.menu = false;
      st.lastClick = null;
      build();
      drawToolbar();
      if ( st.sel ) drawPanel();
    }

    function toggleLayer(name) {
      st.layers[name] = !st.layers[name];
      if ( name === "blight" && st.layers.blight ) st.layers.holders = false;
      if ( name === "holders" && st.layers.holders ) st.layers.blight = false;
      build();
      drawToolbar();
    }

    function download(name, text, type = "application/json") {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }

    function onTool(ev) {
      const btn = ev.target.closest("button[data-tool]");
      if ( !btn || btn.disabled ) return;
      const tool = btn.dataset.tool;
      if ( tool !== "menu" && st.menu ) st.menu = false;
      if ( ["select", "measure", "edit", "draw", "road", "terrain", "pin", "party", "ping", "note", "sketch", "erase"].includes(tool) ) return setTool(tool === "select" ? st.tool : tool);
      if ( tool === "replay" ) return st.replay ? stopReplay() : playReplay();
      if ( tool === "war" ) { st.war = !st.war; st.sel = null; build(); drawPanel(); return drawToolbar(); }
      if ( tool === "plan" && st.measure.length > 1 ) { st.plan = makePlan(st.measure); return select({ type: "journey", id: "plan" }); }
      if ( tool === "session" && data.party ) {
        snap();
        data.sessions = [...(data.sessions ?? []), { n: (data.sessions ?? []).length + 1, at: (data.party.trail ?? []).length, date: today(), ts: Date.now() }];
        commit();
        opts.onSession?.(data.sessions.at(-1));
        return flash(`Session ${data.sessions.length} starts here. Previously on replays the moves since the stamp before it.`);
      }
      if ( tool === "war-players" ) { snap(); data.options.warTable = !data.options.warTable; return commit(); }
      if ( tool === "blight-from" ) { snap(); data.options.blightFrom = (blightFrom(data) + 1) % 6; st.menu = true; return commit(); }
      if ( tool === "coast" ) { st.coast = !st.coast; st.menu = false; if ( st.coast ) { st.tool = "edit"; flash("Coastline editing: click the land to edit its coastline. Region points you drag snap to the coast."); } else if ( st.sel?.type === "coast" ) st.sel = null; build(); drawPanel(); return drawToolbar(); }
      if ( tool === "terrain-layer" ) { st.menu = false; return toggleLayer("terrain"); }
      if ( tool === "fit" ) return fit();
      if ( tool === "zoom-in" ) return zoomBy(1 / 1.5);
      if ( tool === "zoom-out" ) return zoomBy(1.5);
      if ( tool === "measure-clear" ) { st.measure = []; buildOverlay(); return drawStatus(); }
      if ( tool === "measure-party" && vd.party ) { st.measure = [[vd.party.x, vd.party.y]]; buildOverlay(); return drawStatus(); }
      if ( tool === "panel" ) return togglePanel(true);
      if ( ["tiers", "blight", "holders", "rings"].includes(tool) ) return toggleLayer(tool);
      if ( tool === "preview" ) {
        st.preview = !st.preview;
        st.tool = "select";
        st.sel = null;
        root.classList.toggle("ca-preview", st.preview);
        build();
        drawPanel();
        return drawToolbar();
      }
      if ( tool === "undo" ) return undo();
      if ( tool === "redo" ) return redo();
      if ( tool === "menu" ) { st.menu = !st.menu; return drawToolbar(); }
      if ( tool === "offer-no" ) { st.offer = null; return drawStatus(); }
      if ( tool === "offer-yes" ) { const z = zone(st.offer); st.offer = null; if ( z ) { snap(); reveal(z, true); } return commit(); }
      if ( tool === "fog" ) { snap(); data.options.fogUnknown = data.options.fogUnknown === false; return commit(); }
      if ( tool === "party-remove" ) { snap(); delete data.party; return commit(); }
      if ( tool === "trail-clear" && data.party ) { snap(); data.party.trail = []; data.sessions = (data.sessions ?? []).map(x => ({ ...x, at: 0 })); return commit(); }
      if ( tool === "export-json" ) {
        drawToolbar();
        return download(opts.backupName?.() ?? "atlas-backup.json", JSON.stringify(data, null, 1));
      }
      if ( tool === "import-json" ) { drawToolbar(); file.value = ""; return file.click(); }
      if ( tool.startsWith("action-") ) { drawToolbar(); return opts.actions[Number(tool.slice(7))].run(clone(data)); }
    }

    function onFile() {
      const f = file.files?.[0];
      if ( !f ) return;
      f.text().then(text => {
        const j = JSON.parse(text);
        if ( !Array.isArray(j.zones) || !j.zones.every(z => z.id && Array.isArray(z.polygons)) ) throw new Error("no zones");
        snap();
        data.zones = j.zones;
        data.pins = Array.isArray(j.pins) ? j.pins : [];
        data.routes = Array.isArray(j.routes) ? j.routes : [];
        data.terrain = Array.isArray(j.terrain) ? j.terrain : [];
        data.options = { fogUnknown: true, ...(j.options ?? {}) };
        if ( j.party ) data.party = j.party;
        else delete data.party;
        st.sel = null;
        commit();
        flash("Backup loaded. Undo brings the old map back.");
      }).catch(() => flash("That file isn't an atlas backup."));
    }

    let flashTimer = 0;
    function flash(text) {
      status.hidden = false;
      status.innerHTML = `<span>${esc(text)}</span>`;
      clearTimeout(flashTimer);
      flashTimer = setTimeout(drawStatus, 3200);
    }

    /* ---------- side panel ---------- */

    function togglePanel(open) {
      st.panelOpen = open;
      panel.hidden = !open;
      panelOpen.hidden = open;
      zoomBox.classList.toggle("wide", !open);
      root.classList.toggle("ca-panel-closed", !open);
      if ( st.fitted ) fit();
    }

    const revealTip = z => (z.discovered ? "Players can see this. Click to hide" : "Hidden. Click to reveal to players");
    const field = (label, control, cls = "") => `<label class="ca-field ${cls}"><span>${label}</span>${control}</label>`;
    const toggle = (act, on, label, sub = "") => `<button type="button" class="ca-switch${on ? " on" : ""}" data-act="${act}" role="switch" aria-checked="${on}">
      <i></i><span>${label}${sub ? `<small>${sub}</small>` : ""}</span></button>`;
    const fact = (key, value) => `<p class="ca-fact"><span class="ca-key">${key}</span>${value}</p>`;

    /** A picture of part of the map for the top of a card, drawn from the map itself (and the fog, for players). */
    function hero(box, overlay = "") {
      if ( !box ) return "";
      return `<div class="ca-hero"><svg viewBox="${box[0].toFixed(0)} ${box[1].toFixed(0)} ${(box[2] - box[0]).toFixed(0)} ${(box[3] - box[1]).toFixed(0)}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect x="-9999" y="-9999" width="29999" height="29999" fill="#0c0a07"/><use href="#${uid}-img"/>${overlay}${isGM() ? "" : `<use href="#${uid}-fog"/>`}</svg></div>`;
    }

    function head(title, { back = true, swatch = "", art = "" } = {}) {
      return `<header class="ca-panel-head${art ? " has-hero" : ""}">${art}<div class="ca-head-row">
        ${back ? `<button type="button" class="ca-btn ca-ghost" data-act="back" data-tip="Everything" aria-label="Back to the list" data-tip-pos="right">${icon("back")}</button>` : ""}
        ${swatch ? `<i class="ca-swatch" style="background:${swatch}"></i>` : ""}<h3>${title}</h3>
        <button type="button" class="ca-btn ca-ghost" data-act="close-panel" data-tip="Hide" aria-label="Hide the panel" data-tip-pos="left">${icon("close")}</button></div></header>`;
    }

    function zoneArt(z) {
      // The GM's own picture for the region, when set; otherwise the region cut from the map.
      if ( z.img ) return `<div class="ca-hero ca-hero-img"><img src="${esc(z.img)}" alt=""></div>`;
      return hero(bounds(z.polygons, 0.1), `<g clip-path="url(#${uid}-land)"><path d="${pathOf(z.polygons)}" fill="${color(z.color)}" fill-opacity="0.16" stroke="${color(z.color)}" stroke-width="5" vector-effect="non-scaling-stroke" stroke-opacity="0.9"/></g>`);
    }
    const routeArt = r => hero(bounds([r.points], 0.2), `<path d="${lineOf(r.points)}" fill="none" stroke="#f4ead3" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/><path d="${lineOf(r.points)}" fill="none" stroke="#6b2f1c" stroke-width="2.500" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`);
    const spotArt = (x, y, r = 170) => hero([x - (r * 1.6), y - r, x + (r * 1.6), y + r], `<circle cx="${x}" cy="${y}" r="9" fill="#e6c780" stroke="#2a1f14" stroke-width="3"/>`);

    function placesIn(z) {
      const list = vd.pins.filter(p => zoneAt([p.x, p.y])?.id === z.id);
      if ( !list.length ) return "";
      return `<div class="ca-section"><h4>Places</h4><ul class="ca-list">${list.map(pinRow).join("")}</ul></div>`;
    }

    function pinRow(p) {
      const t = PIN_TYPES[p.type] ?? PIN_TYPES.landmark;
      const hiddenPin = isGM() && (!p.discovered || p.gmOnly);
      return `<li class="ca-row-item${hiddenPin ? " dim" : ""}" data-act="pin" data-id="${esc(p.id)}" data-find="${esc(p.name.toLowerCase())}"><i class="ca-dot" style="background:${t.color}"></i>
        <span class="ca-row-name">${esc(p.name)}</span><span class="ca-chip">${p.gmOnly && isGM() ? "GM only" : esc(t.label.split(" (")[0])}</span></li>`;
    }

    function routeRow(r) {
      return `<li class="ca-row-item${isGM() && !r.discovered ? " dim" : ""}" data-act="route" data-id="${esc(r.id)}" data-find="${esc(r.name.toLowerCase())}"><i class="ca-route-ico ${esc(r.type)}"></i>
        <span class="ca-row-name">${esc(r.name)}</span><span class="ca-chip">${Math.round(miles(r.points))} mi</span></li>`;
    }

    /** Size of a region, and how far it is from the party. */
    function zoneFacts(z) {
      let h = "";
      const b = bounds(z.polygons, 0);
      if ( b && mpp() ) h += fact("Size", `about ${Math.round(((b[2] - b[0]) * mpp()) / 5) * 5} by ${Math.round(((b[3] - b[1]) * mpp()) / 5) * 5} miles`);
      if ( vd.party && z.label && mpp() ) {
        const inside = zoneAt([vd.party.x, vd.party.y])?.id === z.id;
        const m = miles([[vd.party.x, vd.party.y], z.label]);
        h += fact("The party", inside ? "is here" : `${Math.round(m)} miles away, ${dayText(days(m, "overland"))} overland`);
      }
      return h;
    }

    function linkBlock(o) {
      if ( !opts.links ) return "";
      if ( !isGM() ) {
        let ok = !!o.link;
        try { if ( ok && opts.links.canOpen ) ok = opts.links.canOpen(o.link) !== false; } catch(err) { ok = false; }
        return ok ? `<button type="button" class="ca-btn ca-btn-text ca-open" data-act="open-link">${icon("book")}<span>Open the journal</span></button>` : "";
      }
      return `<div class="ca-field"><span>Linked journal, scene or actor</span>${o.link
        ? `<div class="ca-linked"><button type="button" class="ca-btn ca-btn-text" data-act="open-link">${icon("book")}<span>${esc(o.linkName || "Open")}</span></button>
          <button type="button" class="ca-btn ca-ghost ca-mini" data-act="clear-link" data-tip="Remove the link" aria-label="Remove the link" data-tip-pos="left">${icon("close")}</button></div>`
        : `<div class="ca-drop">Drag one here from the sidebar</div>`}</div>`;
    }

    function drawPanel() {
      const g = isGM();
      const keep = panel.querySelector(".ca-panel-body");
      const key = `${st.sel?.type}|${st.sel?.id}|${g}`;
      const scroll = keep && panel.dataset.key === key ? keep.scrollTop : 0;
      panel.dataset.key = key;
      const id = st.sel?.id;
      const pin = st.sel?.type === "pin" ? vd.pins.find(p => p.id === id) : null;
      const z = st.sel?.type === "zone" ? vd.zones.find(x => x.id === id) : null;
      const r = st.sel?.type === "route" ? vd.routes.find(x => x.id === id) : null;
      const tr = st.sel?.type === "terrain" && g ? terrainOf(id) : null;
      let h;
      if ( st.sel?.type === "journey" && st.plan ) h = journeyCard(st.plan);
      else if ( st.sel?.type === "coast" && g ) h = coastCard(Number(id));
      else if ( pin ) h = g ? pinForm(pin) : pinCard(pin);
      else if ( z ) h = g ? zoneForm(z) : zoneCard(z);
      else if ( r ) h = g ? routeForm(r) : routeCard(r);
      else if ( tr ) h = terrainForm(tr);
      else h = warOn() ? warPanel() : gazetteer();
      panel.innerHTML = h;
      const body = panel.querySelector(".ca-panel-body");
      if ( body ) body.scrollTop = scroll;
      if ( !st.sel ) applyQuery();
    }

    function gazetteer() {
      const g = isGM();
      const zones = vd.zones.filter(z => g || z.discovered);
      const rows = zones.map(z => {
        const i = data.zones.findIndex(x => x.id === z.id);
        return `<li class="ca-row-item${z.discovered ? "" : " dim"}" data-act="zone" data-id="${esc(z.id)}" data-row-zone="${esc(z.id)}" data-find="${esc(z.name.toLowerCase())}">
          <i class="ca-swatch" style="background:${color(z.color)}"></i><span class="ca-row-name">${esc(z.name)}</span>
          ${g && z.tier ? `<span class="ca-chip">T${esc(z.tier)}</span>` : ""}
          ${g ? `<span class="ca-row-tools"><button type="button" class="ca-btn ca-ghost ca-mini" data-act="up" data-id="${esc(z.id)}" data-tip="Move up: wins overlaps" aria-label="Move up" data-tip-pos="left" ${i === 0 ? "disabled" : ""}>${icon("up")}</button>
            <button type="button" class="ca-btn ca-ghost ca-mini" data-act="down" data-id="${esc(z.id)}" data-tip="Move down" aria-label="Move down" data-tip-pos="left" ${i === data.zones.length - 1 ? "disabled" : ""}>${icon("down")}</button></span>
            <button type="button" class="ca-btn ca-ghost ca-mini ca-eye${z.discovered ? " on" : ""}" data-act="reveal" data-id="${esc(z.id)}" data-tip="${revealTip(z)}" aria-label="${revealTip(z)}" data-tip-pos="left">${icon(z.discovered ? "eye" : "eyeOff")}</button>` : ""}
        </li>`;
      }).join("");
      const revealed = data.zones.filter(z => z.discovered).length;
      const total = zones.length + vd.pins.length + vd.routes.length;
      return `${head(g ? "Gazetteer" : "The known world", { back: false })}<div class="ca-panel-body">
        ${total > 5 ? `<label class="ca-search">${icon("search")}<input type="text" class="ca-query" placeholder="Find a region, place or road" value="${esc(st.query)}"></label>` : ""}
        ${g ? `<p class="ca-sub">${revealed} of ${data.zones.length} regions revealed to players. Higher regions win where two overlap.</p>` : ""}
        ${rows ? `<ul class="ca-list">${rows}</ul>` : `<p class="ca-sub">${g ? "No regions yet. Use the Draw tool to outline one." : "Nothing has been charted yet."}</p>`}
        ${vd.pins.length ? `<div class="ca-section"><h4>Places</h4><ul class="ca-list">${vd.pins.map(pinRow).join("")}</ul></div>` : ""}
        ${vd.routes.length ? `<div class="ca-section"><h4>Roads and routes</h4><ul class="ca-list">${vd.routes.map(routeRow).join("")}</ul></div>` : ""}
        ${g && data.terrain.length ? `<div class="ca-section"><h4>Difficult terrain</h4><ul class="ca-list">${data.terrain.map(terrainRow).join("")}</ul></div>` : ""}
        <p class="ca-sub ca-none" hidden>Nothing matches.</p>
        <p class="ca-sub ca-foot">Drag to move, scroll to zoom. Click a region for details; double-click to fly there.</p></div>`;
    }

    function applyQuery() {
      const s = st.query.trim().toLowerCase();
      let shown = 0;
      for ( const row of panel.querySelectorAll("[data-find]") ) {
        row.hidden = !!s && !row.dataset.find.includes(s);
        if ( !row.hidden ) shown++;
      }
      for ( const sec of panel.querySelectorAll(".ca-section") ) sec.hidden = !sec.querySelector("[data-find]:not([hidden])");
      const none = panel.querySelector(".ca-none");
      if ( none ) none.hidden = !s || shown > 0;
    }

    function zoneCard(z) {
      const biomes = String(z.biomes ?? "").split(/[,;]/).map(s => s.trim()).filter(Boolean);
      return `${head(esc(z.name), { swatch: color(z.color), art: zoneArt(z) })}<div class="ca-panel-body">
        ${z.description ? `<p class="ca-lead">${esc(z.description)}</p>` : ""}
        ${biomes.length ? `<div class="ca-chips">${biomes.map(b => `<span class="ca-chip">${esc(b)}</span>`).join("")}</div>` : ""}
        ${z.rumor ? `<blockquote class="ca-rumor"><span class="ca-key">They say</span>${esc(z.rumor)}</blockquote>` : ""}
        <div class="ca-facts">${z.factionName ? fact("Held by", esc(z.factionName)) : ""}${zoneFacts(z)}${z.revealedOn ? fact("Charted", esc(z.revealedOn)) : ""}</div>
        ${opts.zoneExtra?.(z) ?? ""}${linkBlock(z)}${placesIn(z)}</div>`;
    }

    function zoneForm(z) {
      const factions = opts.factions ?? [];
      const blight = clamp(Number(z.blight) || 0, 0, 5);
      const del = st.confirm === `zone:${z.id}`;
      return `${head(`<input type="text" class="ca-name" data-f="name" value="${esc(z.name)}" placeholder="Region name">`, { swatch: color(z.color), art: zoneArt(z) })}
        <div class="ca-panel-body">
        ${toggle("reveal-sel", z.discovered, z.discovered ? "Revealed to players" : "Hidden from players", z.discovered ? `They see its name, description, biomes and holder.${z.revealedOn ? ` Revealed ${esc(z.revealedOn)}.` : ""}` : "They see only fog here.")}
        <div class="ca-facts">${zoneFacts(z)}</div>
        ${opts.images ? `<div class="ca-img-row"><span class="ca-key">Picture</span>
          <button type="button" class="ca-btn ca-btn-text" data-act="zone-img">${icon("upload")}<span>${z.img ? "Change picture" : "Choose a picture"}</span></button>
          ${z.img ? `<button type="button" class="ca-btn ca-btn-text" data-act="zone-img-clear"><span>Use the map</span></button>` : ""}
          <small>or drop an image file on this panel</small></div>` : ""}
        <div class="ca-section"><h4>What players see</h4>
          ${field("Description", `<textarea rows="3" data-f="description">${esc(z.description ?? "")}</textarea>`)}
          ${field("Biomes, separated by commas", `<textarea rows="2" data-f="biomes">${esc(z.biomes ?? "")}</textarea>`)}
          ${field("Rumors: a hint of the danger", `<textarea rows="2" data-f="rumor" placeholder="Caravans that leave the road don't come back.">${esc(z.rumor ?? "")}</textarea>`)}
          ${field("Held by", factions.length
    ? `<select data-f="factionId"><option value="">Nobody set</option>${factions.map(f => `<option value="${esc(f.id)}" ${f.id === z.factionId ? "selected" : ""}>${esc(f.name)}</option>`).join("")}</select>`
    : `<input type="text" data-f="factionName" value="${esc(z.factionName ?? "")}" placeholder="Faction name">`)}
          ${linkBlock(z)}
        </div>
        <div class="ca-section"><h4>${icon("lock")} GM only</h4>
          ${FX.tiers ? `<div class="ca-cols">${field("Tier", `<input type="text" data-f="tier" value="${esc(z.tier ?? "")}" placeholder="2-3">`)}
            ${field("Levels", `<input type="text" data-f="levels" value="${esc(z.levels ?? "")}" placeholder="4-6">`)}</div>` : ""}
          ${FX.blight.on ? `<div class="ca-field"><span>${esc(bName())}: ${esc(bLevel(blight))}</span><div class="ca-pips">${[0, 1, 2, 3, 4, 5].map(n =>
    `<button type="button" class="ca-pip${n <= blight && n ? " on" : ""}${n === blight ? " cur" : ""}" data-act="blight" data-n="${n}" data-tooltip="${esc(bLevel(n))}">${n}</button>`).join("")}</div></div>` : ""}
          ${field("GM notes", `<textarea rows="3" data-f="notes">${esc(z.notes ?? "")}</textarea>`)}
          ${FX.blight.on ? field(`${esc(bName())} clock name`, `<input type="text" data-f="clock" value="${esc(z.clock ?? "")}" placeholder="Matches a ledger clock">`) : ""}
        </div>
        <div class="ca-section"><h4>Color</h4><div class="ca-swatches">${PALETTE.map(c =>
    `<button type="button" class="ca-swatch-btn${c === z.color ? " on" : ""}" style="background:${c}" data-act="color" data-c="${c}" aria-label="${c}"></button>`).join("")}
          <input type="color" data-f="color" value="${color(z.color).slice(0, 7)}" title="Custom color"></div></div>
        ${opts.zoneExtra ? `<div class="ca-extra">${opts.zoneExtra(z) ?? ""}</div>` : ""}${placesIn(z)}
        <div class="ca-actions"><button type="button" class="ca-btn ca-btn-text${st.tool === "edit" ? " active" : ""}" data-act="edit">${icon("edit")}<span>Edit border</span></button>
          <button type="button" class="ca-btn ca-btn-text${st.tool === "split" ? " active" : ""}" data-act="split">${icon("cut")}<span>Split</span></button>
          <button type="button" class="ca-btn ca-btn-text" data-act="fly">${icon("fit")}<span>Show</span></button>
          <button type="button" class="ca-btn ca-btn-text ca-danger${del ? " armed" : ""}" data-act="delete">${icon("trash")}<span>${del ? "Really delete?" : "Delete"}</span></button></div>
        </div>`;
    }

    function pinCard(p) {
      const t = PIN_TYPES[p.type] ?? PIN_TYPES.landmark;
      const z = zoneAt([p.x, p.y]);
      let far = "";
      if ( vd.party && mpp() ) { const m = miles([[vd.party.x, vd.party.y], [p.x, p.y]]); far = fact("The party", m < 3 ? "is here" : `${Math.round(m)} miles away, ${dayText(days(m, "overland"))} overland`); }
      return `${head(esc(p.name), { swatch: t.color, art: spotArt(p.x, p.y) })}<div class="ca-panel-body"><div class="ca-chips"><span class="ca-chip">${esc(t.label.split(" (")[0])}</span>${p.type === "node" ? `<span class="ca-chip">${esc(NODE_PROFS[p.nodeProf] ?? "Herbalism")}</span>` : ""}</div>
        ${p.note ? `<p class="ca-lead">${esc(p.note)}</p>` : ""}<div class="ca-facts">${z?.discovered ? fact("Region", esc(z.name)) : ""}${far}${p.ownerId && opts.userName ? fact("Dropped by", esc(opts.userName(p.ownerId))) : ""}</div>${linkBlock(p)}
        ${p.ownerId && p.ownerId === opts.userId ? `<div class="ca-actions"><button type="button" class="ca-btn ca-btn-text ca-danger" data-act="note-remove">${icon("trash")}<span>Remove my note</span></button></div>` : ""}</div>`;
    }

    function pinForm(p) {
      const t = PIN_TYPES[p.type] ?? PIN_TYPES.landmark;
      const del = st.confirm === `pin:${p.id}`;
      const shown = p.discovered && !p.gmOnly;
      return `${head(`<input type="text" class="ca-name" data-f="name" value="${esc(p.name)}" placeholder="Place name">`, { swatch: t.color, art: spotArt(p.x, p.y) })}
        <div class="ca-panel-body">
        ${field("Type", `<select data-f="type">${Object.entries(PIN_TYPES).map(([k, v]) => `<option value="${k}" ${k === p.type ? "selected" : ""}>${v.label}</option>`).join("")}</select>`)}
        ${p.type === "node" ? `<div class="ca-field-row">${field("Gathered by", `<select data-f="nodeProf">${Object.entries(NODE_PROFS).map(([k, v]) => `<option value="${k}" ${k === (p.nodeProf ?? "herbalism") ? "selected" : ""}>${v}</option>`).join("")}</select>`)}
          ${field("Recovers after (dawns)", `<input type="number" min="1" data-f="recovery" value="${esc(p.recovery ?? 7)}">`)}</div>
          <p class="ca-sub">A rich spot: gathering here with Campaign Professions gives a rare find and a named reagent on a success, then it is spent until it recovers. Players can pick it once it is revealed.</p>` : ""}
        ${toggle("reveal-sel", shown, shown ? "Revealed to players" : "Hidden from players", p.gmOnly ? "Locked: this pin is GM only." : "")}
        ${toggle("pin-gmonly", !!p.gmOnly, "GM only, never shown", "Players never see it, even if it is revealed by mistake.")}
        ${field("Note for players", `<textarea rows="3" data-f="playerNote">${esc(p.playerNote ?? "")}</textarea>`)}
        ${field("GM note", `<textarea rows="4" data-f="note">${esc(p.note ?? "")}</textarea>`)}
        ${linkBlock(p)}
        <p class="ca-sub">Drag the pin on the map to move it.</p>
        <div class="ca-actions"><button type="button" class="ca-btn ca-btn-text ca-danger${del ? " armed" : ""}" data-act="delete">${icon("trash")}<span>${del ? "Really delete?" : "Delete pin"}</span></button></div>
        </div>`;
    }

    function routeFacts(r) {
      const t = ROUTE_TYPES[r.type] ?? ROUTE_TYPES.road;
      const m = miles(r.points);
      return fact("Length", `${Math.round(m)} miles`) + (t.pace && data.paces?.[t.pace] ? fact("On foot", `${dayText(days(m, t.pace))} end to end`) : "");
    }

    function routeCard(r) {
      const t = ROUTE_TYPES[r.type] ?? ROUTE_TYPES.road;
      return `${head(esc(r.name), { art: routeArt(r) })}<div class="ca-panel-body"><div class="ca-chips"><span class="ca-chip">${esc(t.label)}</span></div>
        <div class="ca-facts">${routeFacts(r)}</div></div>`;
    }

    function routeForm(r) {
      const del = st.confirm === `route:${r.id}`;
      return `${head(`<input type="text" class="ca-name" data-f="name" value="${esc(r.name)}" placeholder="Road name">`, { art: routeArt(r) })}
        <div class="ca-panel-body">
        ${field("Type", `<select data-f="type">${Object.entries(ROUTE_TYPES).map(([k, v]) => `<option value="${k}" ${k === r.type ? "selected" : ""}>${v.label}</option>`).join("")}</select>`)}
        ${toggle("reveal-sel", !!r.discovered, r.discovered ? "Revealed to players" : "Hidden from players")}
        <div class="ca-facts">${routeFacts(r)}</div>
        <p class="ca-sub">Roads use the road pace, trails the overland pace and passes the rough-country pace.</p>
        <div class="ca-actions"><button type="button" class="ca-btn ca-btn-text${st.tool === "edit" ? " active" : ""}" data-act="edit">${icon("edit")}<span>Edit path</span></button>
          <button type="button" class="ca-btn ca-btn-text ca-danger${del ? " armed" : ""}" data-act="delete">${icon("trash")}<span>${del ? "Really delete?" : "Delete"}</span></button></div>
        </div>`;
    }

    const terrainName = t => t.name || (TERRAIN_TYPES[t.type] ?? TERRAIN_TYPES.mountains).label;

    function terrainRow(t) {
      const tt = TERRAIN_TYPES[t.type] ?? TERRAIN_TYPES.mountains;
      return `<li class="ca-row-item" data-act="terrain" data-id="${esc(t.id)}" data-find="${esc(terrainName(t).toLowerCase())}"><i class="ca-swatch" style="background:${tt.color}"></i>
        <span class="ca-row-name">${esc(terrainName(t))}</span><span class="ca-chip">Rough</span></li>`;
    }

    function terrainForm(t) {
      const del = st.confirm === `terrain:${t.id}`;
      const tt = TERRAIN_TYPES[t.type] ?? TERRAIN_TYPES.mountains;
      const b = bounds([t.points], 0);
      return `${head(`<input type="text" class="ca-name" data-f="name" value="${esc(t.name ?? "")}" placeholder="Name (optional)">`, { swatch: tt.color })}
        <div class="ca-panel-body">
        ${field("Type", `<select data-f="type">${Object.entries(TERRAIN_TYPES).map(([k, v]) => `<option value="${k}" ${k === t.type ? "selected" : ""}>${v.label}</option>`).join("")}</select>`)}
        <div class="ca-facts">${b && mpp() ? fact("Size", `about ${Math.round(((b[2] - b[0]) * mpp()) / 5) * 5} by ${Math.round(((b[3] - b[1]) * mpp()) / 5) * 5} miles`) : ""}</div>
        <p class="ca-sub">Measure uses the rough-country pace (${esc(data.paces?.rough ?? "")} miles a day) inside this area, except along a road. Players never see these outlines except faintly while measuring.</p>
        <div class="ca-actions"><button type="button" class="ca-btn ca-btn-text${st.tool === "edit" ? " active" : ""}" data-act="edit">${icon("edit")}<span>Edit outline</span></button>
          <button type="button" class="ca-btn ca-btn-text ca-danger${del ? " armed" : ""}" data-act="delete">${icon("trash")}<span>${del ? "Really delete?" : "Delete"}</span></button></div>
        </div>`;
    }

    function warPanel() {
      const g = isGM();
      const rows = vd.zones.filter(z => g || z.discovered).map(z => {
        const lv = clamp(Number(z.blight) || 0, 0, 5);
        let standing = "";
        try { standing = z.factionId ? (opts.standing?.(z.factionId) ?? "") : ""; } catch(err) { standing = ""; }
        return `<li class="ca-row-item ca-war-row" data-act="zone" data-id="${esc(z.id)}" data-row-zone="${esc(z.id)}" data-find="${esc(z.name.toLowerCase())}">
          <i class="ca-swatch" style="background:${holderColor(z)}"></i><span class="ca-row-name">${esc(z.name)}<small>${esc(z.factionName || "Unclaimed")}${standing ? ` · party: ${esc(standing)}` : ""}</small></span>
          ${FX.blight.on ? `<span class="ca-chip ca-blight-chip lv${lv}">${lv ? esc(bLevel(lv)) : "Clean"}</span>` : ""}</li>`;
      }).join("");
      return `${head(`${icon("war")} The war table`, { back: false })}<div class="ca-panel-body">
        <p class="ca-sub">${g ? `Who holds each region${FX.blight.on ? ` and how far the ${esc(bNoun())} has spread` : ""}. ${data.options.warTable ? "Players can open this view." : "Hidden from players: turn it on in the More menu."}` : `Who holds each region the party knows${FX.blight.on ? ", and where the land is sickening" : ""}.`}</p>
        ${rows ? `<ul class="ca-list">${rows}</ul>` : `<p class="ca-sub">Nothing charted yet.</p>`}</div>`;
    }

    function coastCard(i) {
      const c = data.land[i];
      return `${head(`${icon("coast")} Coastline ${i + 1}`, {})}<div class="ca-panel-body">
        <div class="ca-facts">${fact("Points", c.length)}${opts.worldMap ? "" : fact("Edited", data.landEdited ? "yes, kept in this world" : "no, from the module's file")}</div>
        <p class="ca-sub">Drag a point to move the shore; drag a faint midpoint to add one; right-click a point to remove it. Region borders you drag near the coast snap to it (Alt turns snapping off).</p>
        <p class="ca-sub">${opts.worldMap ? `"Trace coastlines" in the More menu redraws them all from the image's colours.` : `"Reset coastlines" in the More menu goes back to the module's coastlines.`}</p></div>`;
    }

    function journeyCard(plan) {
      const g = isGM();
      const rows = plan.stages.map(sg => {
        const mix = ["road", "overland", "rough", "sea"].filter(k => sg.by[k] >= 0.5).map(k => `${Math.round(sg.by[k])} ${k}`).join(" · ");
        return `<li class="ca-leg"><span class="ca-leg-n">${sg.n}</span><div><b>${esc(sg.zoneName)}</b>
          <small>${Math.round(sg.miles)} miles${mix ? ` (${mix})` : ""} · ${sg.days ? dayText(sg.days) : "a crossing"} → ${sg.dayCount} day${sg.dayCount === 1 ? "" : "s"}</small></div></li>`;
      }).join("");
      const acts = g ? (opts.journey ?? []).map((a, i) => `<button type="button" class="ca-btn ca-btn-text" data-act="journey-action" data-i="${i}">${icon(a.icon ?? "journey")}<span>${esc(a.label(plan))}</span></button>`).join("") : "";
      return `${head(`${icon("journey")} The journey`, {})}<div class="ca-panel-body">
        <div class="ca-facts">${fact("Distance", `${Math.round(plan.miles)} miles`)}${fact("On the road", `${plan.days} day${plan.days === 1 ? "" : "s"}, stopping at each point`)}</div>
        <ol class="ca-stages">${rows}</ol>
        <p class="ca-sub">Each stage ends where you clicked. Days are rounded up per stage (a camp at each stop).</p>
        ${g ? `<div class="ca-actions ca-journey-acts"><button type="button" class="ca-btn ca-btn-text" data-act="journey-move">${icon("party")}<span>Move the party along it</span></button>${acts}</div>` : ""}</div>`;
    }

    function makePlan(points) {
      const stages = [];
      let milesT = 0;
      let daysT = 0;
      for ( let i = 1; i < points.length; i++ ) {
        const t = tally([points[i - 1], points[i]]);
        const z = zoneAt(points[i]);
        const zoneName = z ? ((isGM() || z.discovered) ? z.name : "Uncharted land") : "Off the coast";
        const dayCount = t.foot > 0.05 ? Math.max(1, Math.ceil(t.foot - 0.05)) : (t.by.sea > 0 ? 1 : 0);
        stages.push({ n: i, from: points[i - 1], to: points[i], miles: t.total, by: t.by, days: t.foot, dayCount,
          zoneId: z && (isGM() || z.discovered) ? z.id : "", zoneName, tier: isGM() ? (parseInt(String(z?.tier ?? ""), 10) || null) : null });
        milesT += t.total;
        daysT += dayCount;
      }
      return { stages, miles: milesT, days: daysT, points: points.map(p => [...p]) };
    }

    /** Walk the party marker along a list of points, leaving a trail at each stop. */
    function moveParty(points) {
      if ( !isGM() || !points?.length ) return;
      snap();
      if ( !data.party ) data.party = { x: points[0][0], y: points[0][1], trail: [] };
      for ( const pt of points.slice(1) ) { leaveTrail(); data.party.x = Math.round(pt[0]); data.party.y = Math.round(pt[1]); }
      partyArrived();
      commit();
    }

    /* ---------- "Previously on": the party's moves since the last session stamp ---------- */

    function replayPath() {
      const party = vd.party;
      const ss = vd.sessions ?? data.sessions ?? [];
      if ( !party || !ss.length ) return null;
      const trail = party.trail ?? [];
      const pos = i => (i < trail.length ? trail[i] : { x: party.x, y: party.y, date: "" });
      let a = Math.min(ss.at(-1).at, trail.length);
      let b = trail.length;
      let label = `since session ${ss.at(-1).n} began${ss.at(-1).date ? ` (${ss.at(-1).date})` : ""}`;
      if ( a >= b && ss.length >= 2 ) { a = Math.min(ss.at(-2).at, trail.length); b = Math.min(ss.at(-1).at, trail.length); label = `session ${ss.at(-2).n}${ss.at(-2).date ? ` (${ss.at(-2).date})` : ""}`; }
      if ( a >= b ) return null;
      const pts = [];
      for ( let i = a; i <= b; i++ ) pts.push(pos(i));
      return { pts, label };
    }

    function playReplay() {
      const r = replayPath();
      if ( !r ) return flash("No moves to replay since the last session stamp.");
      const pts = r.pts.map(p => [p.x, p.y]);
      const regions = [];
      for ( const p of pts ) { const z = zoneAt(p); const n = z && (isGM() || z.discovered) ? z.name : ""; if ( n && regions.at(-1) !== n ) regions.push(n); }
      const total = miles(pts);
      st.tool = "select";
      st.replay = { pts, dates: r.pts.map(p => p.date), t0: performance.now(), dur: clamp(pts.length * 900, 2500, 9000),
        summary: `the party's moves ${r.label}: ${pts.length - 1} move${pts.length === 2 ? "" : "s"}, ${Math.round(total)} miles${regions.length ? ` through ${regions.join(", ")}` : ""}.` };
      flyBox(bounds([pts], 0.35));
      drawToolbar();
      replayFrame();
    }

    function stopReplay() {
      st.replay = null;
      gReplay.replaceChildren();
      drawToolbar();
    }

    function replayFrame() {
      const r = st.replay;
      if ( !r ) return;
      const f = clamp((performance.now() - r.t0) / r.dur, 0, 1);
      // Walk along the path by distance.
      const lens = [0];
      for ( let i = 1; i < r.pts.length; i++ ) lens.push(lens[i - 1] + Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]));
      const goal = lens.at(-1) * f;
      let i = 1;
      while ( i < r.pts.length - 1 && lens[i] < goal ) i++;
      const seg = lens[i] - lens[i - 1] || 1;
      const t = clamp((goal - lens[i - 1]) / seg, 0, 1);
      const here = [r.pts[i - 1][0] + ((r.pts[i][0] - r.pts[i - 1][0]) * t), r.pts[i - 1][1] + ((r.pts[i][1] - r.pts[i - 1][1]) * t)];
      const done = [...r.pts.slice(0, i), here];
      let h = `<path class="ca-replay-ghost" d="${lineOf(r.pts)}"/><path class="ca-replay-path" d="${lineOf(done)}"/>`;
      r.pts.slice(0, i).forEach((p, k) => {
        h += `<g ${at(p[0], p[1])}><circle class="ca-replay-stop" r="5"/>${r.dates[k] ? `<text class="ca-replay-date" x="9" y="-8">${esc(r.dates[k])}</text>` : ""}</g>`;
      });
      h += `<g ${at(here[0], here[1])}><circle class="ca-replay-head" r="10"/></g>`;
      gReplay.innerHTML = h;
      if ( f < 1 ) requestAnimationFrame(replayFrame);
    }

    /* ---------- ping ---------- */

    function ping(x, y, { color: c = "#f2c94c", label = "", center = false } = {}) {
      const g2 = document.createElementNS(NS, "g");
      g2.setAttribute("class", "ca-ping");
      g2.setAttribute("style", `transform:translate(${x}px,${y}px) scale(var(--k));--pc:${color(c)}`);
      g2.innerHTML = `<circle class="ca-ping-ring" r="16"/><circle class="ca-ping-ring r2" r="16"/><circle class="ca-ping-dot" r="5"/>${label ? `<text class="ca-ping-label" x="14" y="-14">${esc(label)}</text>` : ""}`;
      gPings.appendChild(g2);
      setTimeout(() => g2.remove(), 2800);
      if ( center || !pointVisible([x, y]) ) centerOn(x, y);
    }

    function doPing(pt, shift = false) {
      ping(pt[0], pt[1], { color: opts.pingColor ?? "#f2c94c", label: opts.pingLabel ?? "" });
      opts.onPing?.({ x: Math.round(pt[0]), y: Math.round(pt[1]), center: !!shift && isGM() });
    }

    /* ---------- split a region ---------- */

    function finishSplit() {
      const z = zone(st.sel?.id);
      if ( !z || st.draft.length < 2 ) return;
      let res = null;
      let pi = -1;
      z.polygons.some((poly, i) => { res = splitPolygon(poly, st.draft); pi = i; return !!res; });
      if ( !res ) return flash("The line has to cross the region's border twice. Try again, or Esc to stop.");
      snap();
      let [keep, give] = res;
      if ( z.label && pointInPolygon(z.label, give) && !pointInPolygon(z.label, keep) ) [keep, give] = [give, keep];
      z.polygons[pi] = keep;
      if ( !z.label || !pointInPolygon(z.label, keep) ) z.label = centroid(keep);
      const used = new Set(data.zones.map(x => x.color));
      const nz = { ...clone(z), id: freshId(data.zones, `${z.id}-2`), name: `${z.name} (split)`, polygons: [give], label: centroid(give),
        color: PALETTE.find(c => !used.has(c)) ?? PALETTE[data.zones.length % PALETTE.length] };
      delete nz.link;
      delete nz.linkName;
      data.zones.splice(data.zones.indexOf(z) + 1, 0, nz);
      st.draft = [];
      st.cursor = null;
      st.tool = "select";
      st.sel = { type: "zone", id: nz.id };
      commit();
      focusName();
      flash(`Split. The new region "${nz.name}" kept the first one's details (holder, notes and the rest); rename it.`);
    }

    function select(sel = null) {
      st.sel = sel;
      st.confirm = null;
      if ( sel && !st.panelOpen ) togglePanel(true);
      build();
      drawPanel();
      drawStatus();
    }

    /** The data object behind the current selection (GM only: the real one, not the player copy). */
    function selected() {
      if ( !st.sel ) return null;
      return st.sel.type === "zone" ? zone(st.sel.id) : st.sel.type === "pin" ? pinOf(st.sel.id) : st.sel.type === "terrain" ? terrainOf(st.sel.id) : routeOf(st.sel.id);
    }

    function onPanelClick(ev) {
      const t = ev.target.closest("[data-act]");
      if ( !t || t.disabled ) return;
      const act = t.dataset.act;
      const id = t.dataset.id;
      if ( act !== "delete" ) st.confirm = null;
      if ( act === "back" ) return select();
      if ( act === "close-panel" ) return togglePanel(false);
      if ( act === "zone" ) { select({ type: "zone", id }); const v = vd.zones.find(x => x.id === id); if ( v ) flyTo(v); return; }
      if ( act === "pin" ) {
        const v = vd.pins.find(x => x.id === id);
        select({ type: "pin", id });
        if ( v && !pointVisible([v.x, v.y]) ) centerOn(v.x, v.y);
        return;
      }
      if ( act === "terrain" && isGM() ) { select({ type: "terrain", id }); const v = terrainOf(id); if ( v ) flyBox(bounds([v.points], 0.25)); return; }
      if ( act === "route" ) { select({ type: "route", id }); const v = vd.routes.find(x => x.id === id); if ( v ) flyBox(bounds([v.points], 0.25)); return; }
      if ( act === "note-remove" ) { opts.playerPins?.remove?.(st.sel?.id); return select(); }
      if ( act === "journey-move" && isGM() && st.plan ) { moveParty(st.plan.points); return flash(`The party moves ${Math.round(st.plan.miles)} miles to ${st.plan.stages.at(-1).zoneName}.`); }
      if ( act === "journey-action" && isGM() && st.plan ) { const a = (opts.journey ?? [])[Number(t.dataset.i)]; return a?.run(clone(st.plan), api); }
      if ( act === "open-link" ) { const o = (isGM() ? selected() : [...vd.zones, ...vd.pins].find(x => x.id === st.sel?.id)); if ( o?.link ) opts.links?.open?.(o.link); return; }
      if ( !isGM() ) return;
      const o = selected();
      if ( act === "reveal" || act === "up" || act === "down" ) {
        ev.stopPropagation();
        const i = data.zones.findIndex(x => x.id === id);
        if ( i < 0 ) return;
        snap();
        if ( act === "reveal" ) reveal(data.zones[i], !data.zones[i].discovered);
        else {
          const j = act === "up" ? i - 1 : i + 1;
          if ( j < 0 || j >= data.zones.length ) return;
          [data.zones[i], data.zones[j]] = [data.zones[j], data.zones[i]];
        }
        return commit();
      }
      if ( !o ) return;
      if ( act === "reveal-sel" ) {
        if ( st.sel.type === "pin" && o.gmOnly ) return;
        snap();
        if ( st.sel.type === "zone" ) reveal(o, !o.discovered);
        else o.discovered = !o.discovered;
        return commit();
      }
      if ( act === "clear-link" ) { snap(); delete o.link; delete o.linkName; return commit(); }
      if ( act === "blight" ) { snap(); o.blight = Number(t.dataset.n) || 0; return commit(); }
      if ( act === "color" ) { snap(); o.color = t.dataset.c; return commit(); }
      if ( act === "zone-img" && st.sel.type === "zone" && opts.images ) {
        const zone = o;
        return Promise.resolve(opts.images.pick(zone.img ?? "")).then(path => { if ( path ) { snap(); zone.img = path; commit(); } });
      }
      if ( act === "zone-img-clear" && st.sel.type === "zone" ) { snap(); delete o.img; return commit(); }
      if ( act === "pin-gmonly" ) { snap(); o.gmOnly = !o.gmOnly; return commit(); }
      if ( act === "edit" ) { st.tool = st.tool === "edit" ? "select" : "edit"; buildOverlay(); drawToolbar(); return drawPanel(); }
      if ( act === "split" && st.sel.type === "zone" ) { st.tool = st.tool === "split" ? "select" : "split"; st.draft = []; buildOverlay(); drawToolbar(); return drawPanel(); }
      if ( act === "fly" ) return flyTo(o);
      if ( act === "delete" ) {
        const key = `${st.sel.type}:${o.id}`;
        if ( st.confirm !== key ) { st.confirm = key; return drawPanel(); }
        snap();
        const list = { zone: "zones", pin: "pins", terrain: "terrain" }[st.sel.type] ?? "routes";
        data[list] = data[list].filter(x => x.id !== o.id);
        st.sel = st.confirm = null;
        if ( st.tool === "edit" ) st.tool = "select";
        return commit();
      }
    }

    /** Typing in a field: apply it straight away, keep the panel as it is (so focus stays), one undo step per visit to the field. */
    function onPanelInput(ev) {
      const t = ev.target;
      if ( t.classList.contains("ca-query") ) { st.query = t.value; return applyQuery(); }
      const f = t.dataset.f;
      const o = isGM() && f ? selected() : null;
      if ( !o ) return;
      if ( !st.editing ) { snap(); st.editing = true; }
      o[f] = t.value;
      if ( f === "factionId" ) o.factionName = (opts.factions ?? []).find(x => x.id === t.value)?.name ?? "";
      if ( f === "type" && st.sel.type === "pin" ) { st.editing = false; return commit(); }
      if ( f === "color" ) {
        const sw = panel.querySelector(".ca-panel-head .ca-swatch");
        if ( sw ) sw.style.background = f === "color" ? color(t.value) : (PIN_TYPES[t.value] ?? PIN_TYPES.landmark).color;
        for ( const n of panel.querySelectorAll(".ca-swatch-btn") ) n.classList.toggle("on", n.dataset.c === t.value);
      }
      commit({ repanel: false });
    }

    function onPanelDrop(ev) {
      // An image file dropped on a region's panel becomes its picture.
      const file = [...(ev.dataTransfer?.files ?? [])].find(f => f.type?.startsWith("image/"));
      if ( file && isGM() && opts.images && st.sel?.type === "zone" ) {
        ev.preventDefault();
        const zone = selected();
        flash("Uploading the picture…");
        return Promise.resolve(opts.images.upload(file)).then(path => { if ( path && zone ) { snap(); zone.img = path; commit(); } })
          .catch(() => flash("That picture couldn't be uploaded."));
      }
      const o = isGM() && opts.links?.fromDrop ? selected() : null;
      if ( !o || st.sel.type === "route" || st.sel.type === "terrain" ) return;
      ev.preventDefault();
      let link = null;
      try { link = opts.links.fromDrop(ev); } catch(err) { link = null; }
      if ( !link?.uuid ) return flash("That can't be linked. Drag a journal, scene or actor from the sidebar.");
      snap();
      o.link = link.uuid;
      o.linkName = link.name ?? "";
      commit();
    }

    function pointVisible(pt) {
      const i = insets();
      const k = kOf();
      return pt[0] > st.vb[0] + (i.l * k) && pt[0] < st.vb[0] + st.vb[2] - (i.r * k) && pt[1] > st.vb[1] + (i.t * k) && pt[1] < st.vb[1] + st.vb[3] - (i.b * k);
    }

    /* ---------- pointer input on the map ---------- */

    function hitOf(ev) {
      const t = ev.target;
      const handle = t.closest?.(".ca-handle");
      if ( handle ) return { handle };
      const pin = t.closest?.("[data-pin]");
      if ( pin ) return { pin: pin.dataset.pin };
      if ( t.closest?.("[data-party]") ) return { party: true };
      return {};
    }

    function onPointerDown(ev) {
      if ( ev.button > 1 ) return;
      root.focus({ preventScroll: true });
      if ( st.menu ) { st.menu = false; drawToolbar(); }
      el.setPointerCapture?.(ev.pointerId);
      st.pointers.set(ev.pointerId, [ev.clientX, ev.clientY]);
      tip.hidden = true;
      if ( st.pointers.size === 2 ) {
        const [a, b] = [...st.pointers.values()];
        const mid = { clientX: (a[0] + b[0]) / 2, clientY: (a[1] + b[1]) / 2 };
        st.drag = { type: "pinch", dist: Math.hypot(a[0] - b[0], a[1] - b[1]), w: st.vb[2], anchor: toImage(mid), moved: true };
        return;
      }
      const hit = hitOf(ev);
      const base = { start: [ev.clientX, ev.clientY], vb: [...st.vb], moved: false, hit };
      const g = isGM();
      if ( g && st.tool === "edit" && hit.handle ) {
        const h = hit.handle;
        if ( h.classList.contains("ca-label-handle") ) st.drag = { ...base, type: "label" };
        else if ( h.classList.contains("ca-mid") ) st.drag = { ...base, type: "mid", poly: Number(h.dataset.poly), after: Number(h.dataset.after) };
        else st.drag = { ...base, type: "vertex", poly: Number(h.dataset.poly), vertex: Number(h.dataset.vertex) };
        return;
      }
      if ( st.tool === "sketch" && opts.sketch && ev.button === 0 ) { st.stroke = [round(toImage(ev))]; st.drag = { ...base, type: "sketch" }; return; }
      if ( g && st.tool === "select" && hit.pin ) { st.drag = { ...base, type: "pin", id: hit.pin }; return; }
      if ( g && st.tool === "select" && hit.party ) { st.drag = { ...base, type: "party" }; return; }
      st.drag = { ...base, type: "pan" };
      const d0 = st.drag;
      clearTimeout(st.press);
      if ( opts.onPing && ev.pointerType !== "touch" ) st.press = setTimeout(() => {
        if ( st.drag === d0 && !d0.moved ) { d0.pinged = true; doPing(toImage({ clientX: d0.start[0], clientY: d0.start[1] }), ev.shiftKey); }
      }, 650);
    }

    /** Where a dragged border point lands: on a nearby point of another region if there is one, so borders can be shared. */
    function snapPoint(pt, z, ev) {
      if ( ev?.altKey ) return round(pt);
      const reach = 9 * kOf();
      let best = null;
      for ( const o of data.zones ) {
        if ( z && o === z ) continue;
        for ( const poly of o.polygons ) for ( const v of poly ) {
          const dist = Math.hypot(v[0] - pt[0], v[1] - pt[1]);
          if ( dist < reach && (!best || dist < best.dist) ) best = { dist, v };
        }
      }
      if ( best ) return [...best.v];
      // Otherwise onto the coast, so region borders follow the shore.
      let shore = null;
      for ( const poly of data.land ) {
        const pr = project(pt, [...poly, poly[0]]);
        if ( pr && pr.dist < reach && (!shore || pr.dist < shore.dist) ) shore = pr;
      }
      return shore ? round(shore.pt) : round(pt);
    }

    /** Remember where the party was before it moves, so the map can show where it has been. */
    function leaveTrail() {
      const p = data.party;
      if ( !p ) return;
      p.trail ??= [];
      p.trail.push({ x: p.x, y: p.y, date: today() });
      if ( p.trail.length > 300 ) { p.trail.shift(); data.sessions = (data.sessions ?? []).map(x => ({ ...x, at: Math.max(0, x.at - 1) })); }
    }

    function partyArrived() {
      const z = zoneAt([data.party.x, data.party.y], data);
      st.offer = z && !z.discovered ? z.id : null;
    }

    function onPointerMove(ev) {
      const d = st.drag;
      if ( !d || !st.pointers.has(ev.pointerId) ) return onHover(ev);
      st.pointers.set(ev.pointerId, [ev.clientX, ev.clientY]);
      if ( d.type === "pinch" ) {
        if ( st.pointers.size < 2 ) return;
        const [a, b] = [...st.pointers.values()];
        const r = el.getBoundingClientRect();
        const [sw, sh] = size();
        const w = d.w * (d.dist / Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])));
        const h = w * (sh / sw);
        st.fitted = false;
        setView([d.anchor[0] - (((((a[0] + b[0]) / 2) - r.left) / r.width) * w), d.anchor[1] - (((((a[1] + b[1]) / 2) - r.top) / r.height) * h), w, h]);
        return;
      }
      if ( d.type === "sketch" ) {
        const pt = round(toImage(ev));
        const last = st.stroke?.at(-1);
        if ( st.stroke && (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) > 2.5 * kOf()) ) { st.stroke.push(pt); d.moved = true; drawSketch(); }
        return;
      }
      const dx = ev.clientX - d.start[0];
      const dy = ev.clientY - d.start[1];
      if ( !d.moved && Math.hypot(dx, dy) < 4 ) return;
      clearTimeout(st.press);
      const first = !d.moved;
      d.moved = true;
      if ( d.type === "pan" ) {
        const k = d.vb[2] / size()[0];
        st.fitted = false;
        stage.classList.add("ca-panning");
        setView([d.vb[0] - (dx * k), d.vb[1] - (dy * k), d.vb[2], d.vb[3]]);
        return;
      }
      if ( first ) { snap(); if ( d.type === "party" ) leaveTrail(); }
      const pt = toImage(ev);
      const shape = editShape();
      if ( d.type === "mid" && shape ) {
        shape.polys[d.poly].splice(d.after + 1, 0, round(pt));
        Object.assign(d, { type: "vertex", vertex: d.after + 1, linked: [] });
      }
      if ( d.type === "vertex" && shape ) {
        const poly = shape.polys[d.poly];
        if ( first && !d.linked ) {   // points of other regions sitting exactly here move too, so a shared border stays shared
          const [vx, vy] = poly[d.vertex];
          d.linked = [];
          if ( shape.zone ) for ( const o of data.zones ) if ( o !== shape.zone ) for ( const op of o.polygons ) op.forEach((v, i) => { if ( v[0] === vx && v[1] === vy ) d.linked.push([op, i]); });
        }
        if ( shape.coast ) data.landEdited = true;
        const to = d.linked?.length || shape.coast || !shape.zone ? round(pt) : snapPoint(pt, shape.zone, ev);
        poly[d.vertex] = to;
        for ( const [op, i] of d.linked ?? [] ) op[i] = [...to];
      } else if ( d.type === "label" && shape?.zone ) shape.zone.label = [Math.round(pt[0]), Math.round(pt[1] - (22 * kOf()))];
      else if ( d.type === "pin" ) { const p = pinOf(d.id); if ( p ) { p.x = Math.round(pt[0]); p.y = Math.round(pt[1]); } }
      else if ( d.type === "party" && data.party ) { data.party.x = Math.round(pt[0]); data.party.y = Math.round(pt[1]); }
      build();
    }

    function onHover(ev) {
      if ( ev.pointerType === "touch" ) return;
      const pt = toImage(ev);
      if ( (st.tool === "measure" && st.measure.length) || (drafting() && st.draft.length) ) { st.cursor = round(pt); buildOverlay(); }
      const hit = hitOf(ev);
      st.hoverVertex = hit.handle?.classList.contains("ca-vertex") ? { poly: Number(hit.handle.dataset.poly), vertex: Number(hit.handle.dataset.vertex) } : null;
      let text = "";
      let hz = null;
      if ( hit.pin ) text = vd.pins.find(p => p.id === hit.pin)?.name ?? "";
      else if ( hit.party ) text = "The party is here";
      else if ( !hit.handle ) {
        const r = routeAt(pt);
        const z = zoneAt(pt);
        if ( z && (isGM() || z.discovered) ) hz = z.id;
        if ( r ) text = `${r.name} · ${Math.round(miles(r.points))} mi`;
        else if ( hz ) text = z.name;
        else if ( !isGM() && (z || (vd.options?.fogUnknown !== false && onLand(pt, vd.land))) ) text = "Uncharted";
      }
      if ( hz !== st.hoverZone ) { st.hoverZone = hz; markHover(); }
      if ( text && st.tool === "select" ) {
        const r = stage.getBoundingClientRect();
        tip.textContent = text;
        tip.hidden = false;
        tip.style.transform = `translate(${Math.round(ev.clientX - r.left + 14)}px, ${Math.round(ev.clientY - r.top + 16)}px)`;
      } else tip.hidden = true;
    }

    function onPointerLeave() {
      tip.hidden = true;
      if ( st.hoverZone ) { st.hoverZone = null; markHover(); }
      if ( st.cursor ) { st.cursor = null; buildOverlay(); }
    }

    function onPointerUp(ev) {
      const d = st.drag;
      st.pointers.delete(ev.pointerId);
      if ( !d ) return;
      if ( st.pointers.size === 0 ) st.drag = null;
      clearTimeout(st.press);
      stage.classList.remove("ca-panning");
      st.alt = !!ev.altKey;
      st.shift = !!ev.shiftKey;
      if ( d.type === "sketch" ) {
        const pts = st.stroke ?? [];
        st.stroke = null;
        if ( ev.type !== "pointercancel" && pts.length > 1 ) opts.sketch.add({ points: pts, color: opts.sketch.color });
        drawSketch();
        return;
      }
      if ( d.type === "pinch" || ev.type === "pointercancel" || d.pinged ) return;
      if ( d.moved ) {
        if ( d.type === "party" ) partyArrived();
        if ( d.type !== "pan" ) commit();
        return;
      }
      // Double-clicks are detected here because redrawing after the first click replaces the element under the pointer.
      const now = Date.now();
      const last = st.lastClick;
      st.lastClick = { t: now, x: ev.clientX, y: ev.clientY };
      const pt = toImage(ev);
      if ( last && (now - last.t) < 400 && Math.hypot(ev.clientX - last.x, ev.clientY - last.y) < 8 ) {
        st.lastClick = null;
        if ( doubleClick(pt) ) return;
      }
      click(pt, d.hit ?? {});
    }

    function focusName() {
      const name = panel.querySelector(".ca-name");
      name?.focus();
      name?.select();
    }

    function click(pt, hit) {
      const g = isGM();
      if ( st.tool === "measure" ) { st.measure.push(round(pt)); buildOverlay(); return drawStatus(); }
      if ( st.tool === "ping" ) { doPing(pt, st.shift); return setTool("ping"); }
      if ( st.tool === "erase" && opts.sketch ) {
        const sk = sketchAt(pt);
        if ( !sk ) return flash("No drawing there.");
        if ( !opts.sketch.canRemove(sk) ) return flash("You can erase only your own drawings.");
        return opts.sketch.remove(sk.id);
      }
      if ( st.tool === "note" && opts.playerPins ) { setTool("note"); return opts.playerPins.create({ x: Math.round(pt[0]), y: Math.round(pt[1]) }); }
      if ( g && st.tool === "split" ) { st.draft.push(round(pt)); buildOverlay(); return drawStatus(); }
      if ( g && st.tool === "draw" ) {
        if ( st.draft.length >= 3 && Math.hypot(pt[0] - st.draft[0][0], pt[1] - st.draft[0][1]) < 12 * kOf() ) return finishDraft();
        st.draft.push(snapPoint(pt, null, { altKey: st.alt }));
        return buildOverlay();
      }
      if ( g && st.tool === "road" ) { st.draft.push(round(pt)); return buildOverlay(); }
      if ( g && st.tool === "terrain" ) {
        if ( !st.draft.length ) {
          const t = data.terrain.find(x => x.points.length > 2 && pointInPolygon(pt, x.points));
          if ( t ) return select({ type: "terrain", id: t.id });
        }
        if ( st.draft.length >= 3 && Math.hypot(pt[0] - st.draft[0][0], pt[1] - st.draft[0][1]) < 12 * kOf() ) return finishTerrain();
        st.draft.push(round(pt));
        buildOverlay();
        return drawStatus();
      }
      if ( g && st.tool === "pin" ) {
        snap();
        const p = { id: rid(), name: "New place", type: "village", x: Math.round(pt[0]), y: Math.round(pt[1]), discovered: false, gmOnly: false, note: "", playerNote: "" };
        data.pins.push(p);
        st.tool = "select";
        st.sel = { type: "pin", id: p.id };
        if ( !st.panelOpen ) togglePanel(true);
        commit();
        return focusName();
      }
      if ( g && st.tool === "party" ) {
        snap();
        if ( data.party ) { leaveTrail(); data.party.x = Math.round(pt[0]); data.party.y = Math.round(pt[1]); }
        else data.party = { x: Math.round(pt[0]), y: Math.round(pt[1]), trail: [] };
        st.tool = "select";
        partyArrived();
        return commit();
      }
      if ( hit.pin ) return select({ type: "pin", id: hit.pin });
      if ( hit.party || hit.handle ) return;
      if ( g && st.coast && st.tool === "edit" ) {
        // The innermost coastline under the click (a lake's shore rather than the continent around it).
        let ci = -1;
        data.land.forEach((poly, i) => { if ( pointInPolygon(pt, poly) && (ci < 0 || polyArea(poly) < polyArea(data.land[ci])) ) ci = i; });
        if ( ci >= 0 ) return select({ type: "coast", id: ci });
      }
      const r = routeAt(pt);
      if ( r ) return select({ type: "route", id: r.id });
      const z = zoneAt(pt);
      select(z && (g || z.discovered) ? { type: "zone", id: z.id } : null);
    }

    function doubleClick(pt) {
      const g = isGM();
      if ( g && st.tool === "draw" && st.draft.length >= 3 ) { finishDraft(); return true; }
      if ( g && st.tool === "road" && st.draft.length >= 2 ) { finishRoad(); return true; }
      if ( g && st.tool === "terrain" && st.draft.length >= 3 ) { finishTerrain(); return true; }
      if ( g && st.tool === "split" && st.draft.length >= 2 ) { finishSplit(); return true; }
      if ( g && st.tool === "edit" && editShape() ) return insertPoint(pt);
      if ( st.tool === "select" ) {
        const z = zoneAt(pt);
        if ( z && (g || z.discovered) ) { flyTo(z); return true; }
      }
      return false;
    }

    function freshId(list, stem) {
      let id = stem;
      for ( let n = 2; list.some(o => o.id === id); n++ ) id = `${stem}-${n}`;
      return id;
    }

    function finishDraft() {
      if ( st.draft.length < 3 ) return;
      snap();
      const used = new Set(data.zones.map(z => z.color));
      const z = { id: freshId(data.zones, "region"), name: "New region", tier: "", levels: "", blight: 0, factionId: "", clock: "", discovered: false,
        color: PALETTE.find(c => !used.has(c)) ?? PALETTE[data.zones.length % PALETTE.length], biomes: "", description: "", rumor: "", notes: "",
        label: centroid(st.draft), polygons: [st.draft] };
      data.zones.push(z);
      finishShape({ type: "zone", id: z.id });
    }

    function finishRoad() {
      if ( st.draft.length < 2 ) return;
      snap();
      const r = { id: freshId(data.routes, "road"), name: "New road", type: "road", discovered: false, points: st.draft };
      data.routes.push(r);
      finishShape({ type: "route", id: r.id });
    }

    function finishTerrain() {
      if ( st.draft.length < 3 ) return;
      snap();
      const t = { id: freshId(data.terrain, "terrain"), name: "", type: "mountains", points: st.draft };
      data.terrain.push(t);
      finishShape({ type: "terrain", id: t.id });
    }

    function finishShape(sel) {
      st.draft = [];
      st.cursor = null;
      st.tool = "edit";
      st.sel = sel;
      if ( !st.panelOpen ) togglePanel(true);
      commit();
      focusName();
    }

    function insertPoint(raw) {
      const shape = editShape();
      const pt = round(raw);
      let best = null;
      shape.polys.forEach((poly, pi) => poly.forEach((a, i) => {
        if ( !shape.closed && i === poly.length - 1 ) return;
        const dist = distToSegment(pt, a, poly[(i + 1) % poly.length]);
        if ( !best || dist < best.dist ) best = { dist, pi, at: i + 1 };
      }));
      if ( !best || best.dist > 16 * kOf() ) return false;
      snap();
      shape.polys[best.pi].splice(best.at, 0, pt);
      commit({ repanel: false });
      return true;
    }

    function removeVertex(pi, vi) {
      const shape = editShape();
      const poly = shape?.polys[pi];
      if ( !poly || poly.length <= (shape.closed ? 3 : 2) ) return;
      snap();
      poly.splice(vi, 1);
      st.hoverVertex = null;
      commit({ repanel: false });
    }

    function stepBack() {
      if ( st.tool === "measure" && st.measure.length ) { st.measure.pop(); buildOverlay(); drawStatus(); return true; }
      if ( drafting() && st.draft.length ) { st.draft.pop(); buildOverlay(); drawStatus(); return true; }
      return false;
    }

    function onContextMenu(ev) {
      ev.preventDefault();
      const h = ev.target.closest?.(".ca-vertex");
      if ( isGM() && st.tool === "edit" && h ) return removeVertex(Number(h.dataset.poly), Number(h.dataset.vertex));
      stepBack();
    }

    function onWheel(ev) {
      ev.preventDefault();
      const r = el.getBoundingClientRect();
      const delta = ev.deltaMode === 1 ? ev.deltaY * 32 : ev.deltaY;
      zoomBy(Math.exp(clamp(delta, -240, 240) * 0.0022), [(ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height]);
    }

    function onMinimap(ev) {
      if ( ev.type === "pointerdown" ) minimap.setPointerCapture?.(ev.pointerId);
      else if ( !(ev.buttons & 1) ) return;
      const r = minimap.getBoundingClientRect();
      centerOn(((ev.clientX - r.left) / r.width) * W, ((ev.clientY - r.top) / r.height) * H, ev.type === "pointerdown");
    }

    function onKey(ev) {
      if ( ev.target.closest?.("input, textarea, select") ) {
        if ( ev.key === "Escape" ) { ev.target.blur(); root.focus({ preventScroll: true }); ev.stopPropagation(); }
        return;
      }
      const g = isGM();
      const k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
      let used = true;
      if ( (ev.ctrlKey || ev.metaKey) && k === "z" && GM ) (ev.shiftKey ? redo : undo)();
      else if ( (ev.ctrlKey || ev.metaKey) && k === "y" && GM ) redo();
      else if ( ev.ctrlKey || ev.metaKey || ev.altKey ) used = false;
      else if ( k === "Escape" ) {
        if ( st.menu ) { st.menu = false; drawToolbar(); }
        else if ( st.replay ) stopReplay();
        else if ( st.measure.length || st.draft.length ) { st.measure = []; st.draft = []; st.cursor = null; buildOverlay(); drawStatus(); }
        else if ( st.tool !== "select" ) setTool(st.tool);
        else if ( st.sel ) select();
        else used = false;
      }
      else if ( k === "Backspace" ) used = stepBack();
      else if ( k === "Delete" && g && st.tool === "edit" && st.hoverVertex ) removeVertex(st.hoverVertex.poly, st.hoverVertex.vertex);
      else if ( k === "Enter" && g && st.tool === "draw" ) finishDraft();
      else if ( k === "Enter" && g && st.tool === "road" ) finishRoad();
      else if ( k === "Enter" && g && st.tool === "terrain" ) finishTerrain();
      else if ( k === "Enter" && g && st.tool === "split" ) finishSplit();
      else if ( k === "/" ) { if ( st.sel ) select(); if ( !st.panelOpen ) togglePanel(true); panel.querySelector(".ca-query")?.focus(); }
      else if ( k === "f" ) fit();
      else if ( k === "+" || k === "=" ) zoomBy(1 / 1.5);
      else if ( k === "-" ) zoomBy(1.5);
      else if ( k === "m" ) setTool("measure");
      else if ( k === "s" && opts.sketch ) setTool("sketch");
      else if ( k === "d" && data.party ) toggleLayer("rings");
      else if ( k === "v" && GM ) setTool(st.tool);
      else if ( g && k === "e" ) setTool("edit");
      else if ( g && k === "n" ) setTool("draw");
      else if ( g && k === "r" ) setTool("road");
      else if ( g && k === "p" ) setTool("pin");
      else if ( g && k === "a" ) setTool("terrain");
      else if ( g && k === "g" ) setTool("party");
      else if ( g && k === "t" && FX.tiers ) toggleLayer("tiers");
      else if ( g && k === "b" && FX.blight.on ) toggleLayer("blight");
      else if ( g && k === "h" ) toggleLayer("holders");
      else used = false;
      if ( used ) { ev.preventDefault(); ev.stopPropagation(); }
    }

    const endEdit = () => { st.editing = false; };
    stage.addEventListener("click", ev => { if ( !ev.target.closest(".ca-panel") ) onTool(ev); });
    panel.addEventListener("click", onPanelClick);
    panel.addEventListener("input", onPanelInput);
    panel.addEventListener("change", endEdit);
    panel.addEventListener("focusout", endEdit);
    panel.addEventListener("dragover", ev => {
      if ( !isGM() || !st.sel ) return;
      if ( st.sel.type === "zone" && opts.images && [...(ev.dataTransfer?.types ?? [])].includes("Files") ) return ev.preventDefault();
      if ( opts.links?.fromDrop && !["route", "terrain"].includes(st.sel.type) ) ev.preventDefault();
    });
    panel.addEventListener("drop", onPanelDrop);
    panel.addEventListener("pointerover", ev => {
      const id = ev.target.closest("[data-row-zone]")?.dataset.rowZone ?? null;
      if ( id !== st.hoverZone ) { st.hoverZone = id; markHover(); }
    });
    panel.addEventListener("pointerleave", () => { if ( st.hoverZone ) { st.hoverZone = null; markHover(); } });
    file.addEventListener("change", onFile);
    minimap.addEventListener("pointerdown", onMinimap);
    minimap.addEventListener("pointermove", onMinimap);
    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", onPointerUp);
    el.addEventListener("pointercancel", onPointerUp);
    el.addEventListener("pointerleave", onPointerLeave);
    el.addEventListener("contextmenu", onContextMenu);
    el.addEventListener("wheel", onWheel, { passive: false });
    root.addEventListener("keydown", onKey);
    const resize = new ResizeObserver(() => {
      if ( st.fitted ) return fit(false);
      const [sw, sh] = size();
      const k = st.vb[2] / (st.sw || sw);
      setView([st.vb[0] + (st.vb[2] / 2) - ((sw * k) / 2), st.vb[1] + (st.vb[3] / 2) - ((sh * k) / 2), sw * k, sh * k]);
      st.sw = sw;
    });
    resize.observe(stage);

    fit(false);
    st.sw = size()[0];
    build();
    drawToolbar();
    drawPanel();
    root.focus({ preventScroll: true });

    const api = {
      update(next) {
        data = normalize(next);
        build();
        if ( !panel.contains(document.activeElement) || !isGM() ) drawPanel();
        drawToolbar();
      },
      getData: () => clone(data),
      /** An SVG group above the map (image pixels) that the viewer never redraws: suggested regions in review. */
      reviewLayer: () => root.querySelector(".ca-review"),
      /** Fly to show these polygons. */
      flyTo: polys => flyBox(bounds(polys)),
      /** Room kept clear on the left (the review panel) when framing things. */
      setLeftInset(px) { st.leftInset = Math.max(0, Number(px) || 0); },
      select(id) { select(id ? { type: "zone", id } : null); },
      ping,
      replay: playReplay,
      moveParty,
      refreshWeather: drawWeather,
      refreshSketch: drawSketch,
      fit: () => fit(),
      undo,
      redo,
      destroy() {
        cancelAnimationFrame(raf);
        clearTimeout(flashTimer);
        resize.disconnect();
        root.removeEventListener("keydown", onKey);
        root.classList.remove("campaign-atlas", "ca-gm", "ca-preview", "ca-near", "ca-zoomed", "ca-panel-closed");
        root.replaceChildren();
      }
    };
    return api;
  }

  globalThis.CampaignAtlasViewer = { create, playerData, diff, merge, pointInPolygon, onLand, setFeatures, features: () => FX, splitPolygon, project, blightFrom };
})();
