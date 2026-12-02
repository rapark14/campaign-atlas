/**
 * Campaign Atlas: an interactive world map with zone borders, pins, roads, fog for undiscovered land, a route measure
 * and a GM editor. Standalone; uses Campaign Ledger if that module is active.
 *
 * Where the data lives (0.5.0):
 * - The map image, coastlines and scale come from any active module that declares them in module.json:
 *     "flags": { "campaign-atlas": { "atlas": "data/atlas.json" } }
 * - The GM's map (every region, pin and road, with notes, tiers and blight) is the world setting "map". Every client
 *   receives it; the viewer shows players only what the GM has revealed (playerData). Secrecy is on screen only,
 *   by Ryan's choice (14 November 2026).
 * - 0.4 kept the map in the GM's browser (localStorage) and published a player copy to the setting "public". A GM
 *   whose browser still holds that copy moves it into the world automatically the first time 0.5 runs.
 */
const MODULE_ID = "campaign-atlas";
const LEDGER = "campaign-ledger";
const { ApplicationV2, DialogV2 } = foundry.applications.api;
import { NewMapWizard } from "./wizard.mjs";
import { CoastTracer } from "./trace.mjs";
import { exportForRegions, loadSuggestions, RegionReview, suggestDir } from "./suggest.mjs";
const Viewer = () => globalThis.CampaignAtlasViewer;
const GM_FIELDS = ["zones", "pins", "routes", "terrain", "options", "party", "sessions"];
const SOCKET = `module.${MODULE_ID}`;
const BLIGHT_NAMES = ["None", "Seeded", "Pockets", "Spreading", "Visible", "Fallen"];

/* ---------- campaign features (0.14): the blight-style feature, the war table, tiers ---------- */

/** Generically the spreading threat is Corruption (the WoW world names it Blight). */
const CORRUPTION_NAMES = ["None", "Tainted", "Festering", "Spreading", "Rampant", "Consumed"];
/** A new world: the threat off until the GM switches it on (as Corruption unless renamed); the war table and tier fields on. */
const NEW_WORLD_FEATURES = { blight: { on: false, name: "Corruption", adjective: "Corrupted", names: [...CORRUPTION_NAMES] }, warTable: true, tiers: true };
const FEATURE_PRESETS = {
  corruption: { label: "Corruption", name: "Corruption", adjective: "Corrupted", names: CORRUPTION_NAMES },
  blight: { label: "Blight (World of Warcraft)", name: "Blight", adjective: "Blighted", names: BLIGHT_NAMES },
  shadow: { label: "Shadow", name: "Shadow", adjective: "Shadowed", names: ["None", "Dimmed", "Darkening", "Gloom", "Shrouded", "Lightless"] },
  influence: { label: "Influence", name: "Influence", adjective: "Influenced", names: ["None", "Whispers", "Agents", "Foothold", "Grip", "Dominion"] },
  undeath: { label: "Plague", name: "Plague", adjective: "Plagued", names: ["None", "Rumoured", "Outbreak", "Spreading", "Ravaged", "Dead lands"] }
};
/** House Rules Engine 0.4 owns the spreading threat (its "A spreading threat" rule) when it's active. */
const hreThreat = () => {
  const m = game.modules.get("house-rules-engine");
  try { return m?.active && m.api?.threat ? m.api.threat() : null; } catch(err) { return null; }
};
/** The world's features, filled out with defaults. The threat comes from House Rules when it's there. */
function features() {
  const f = game.settings.get(MODULE_ID, "features") ?? {};
  const b = f.blight ?? {};
  const d = NEW_WORLD_FEATURES;
  const h = hreThreat();
  const blight = h ? { on: h.on, name: h.name, adjective: h.adjective, names: [...h.names] }
    : { on: b.on ?? d.blight.on, name: String(b.name || d.blight.name), adjective: String(b.adjective || d.blight.adjective),
      names: CORRUPTION_NAMES.map((x, i) => String(b.names?.[i] || x)) };
  return { blight, warTable: f.warTable ?? d.warTable, tiers: f.tiers ?? d.tiers };
}
const blightOn = () => features().blight.on;
const bf = () => features().blight;
function applyFeatures() { try { Viewer().setFeatures(features()); } catch(err) { /* viewer not loaded */ } }

let base = null;        // { data, imageUrl, source }: the map a content module carries (the old way, before 0.10)
let problem = "";

/* ---------- several maps, kept in the world (0.10) ----------
 * Setting "maps":       { list: [{ id, name, image: { path, width, height }, milesPerPixel, paces, land }], party: id }
 * Setting "mapContent": { [mapId]: { zones, pins, routes, terrain, options, party, sessions } }
 * Client "viewMap":     the map this GM is looking at. Players always see the party's map.
 * A world that hasn't moved yet keeps using the module's file and the single "map" setting (and is moved on ready).
 */
const registry = () => game.settings.get(MODULE_ID, "maps") ?? {};
const worldMaps = () => (Array.isArray(registry().list) ? registry().list : []);
const usingWorldMaps = () => worldMaps().length > 0;
const partyMapId = () => { const l = worldMaps(); return l.find(m => m.id === registry().party)?.id ?? l[0]?.id ?? null; };
function viewMapId() {
  if ( !usingWorldMaps() ) return null;
  if ( !game.user.isGM ) return partyMapId();
  const v = game.settings.get(MODULE_ID, "viewMap");
  return worldMaps().some(m => m.id === v) ? v : partyMapId();
}
const mapName = (id = viewMapId()) => worldMaps().find(m => m.id === id)?.name ?? "";
/** The image, scale and coastlines of a map: { data, imageUrl, source }. */
function baseFor(id = viewMapId()) {
  if ( !usingWorldMaps() ) return base;
  const m = worldMaps().find(x => x.id === id);
  if ( !m ) return null;
  const { id: _id, name: _name, ...data } = foundry.utils.deepClone(m);
  return { data, imageUrl: foundry.utils.getRoute(m.image.path), source: "world" };
}
async function setRegistry(patch) {
  await game.settings.set(MODULE_ID, "maps", { ...registry(), ...patch });
}
/** Every map's id (one null for a world still on the module's map). */
const mapIds = () => (usingWorldMaps() ? worldMaps().map(m => m.id) : [null]);

async function loadBase() {
  base = null;
  problem = "";
  for ( const mod of game.modules ) {
    const rel = mod.active ? mod.flags?.[MODULE_ID]?.atlas : null;
    if ( !rel ) continue;
    const path = `modules/${mod.id}/${String(rel).replace(/^\/+/, "")}`;
    try {
      const res = await fetch(foundry.utils.getRoute(path), { cache: "no-cache" });
      if ( !res.ok ) throw new Error(`${res.status} ${res.statusText}`);
      const data = await res.json();
      base = { data, imageUrl: foundry.utils.getRoute(`modules/${mod.id}/${data.image.path}`), source: mod.id };
      return base;
    } catch(err) {
      problem = `${path}: ${err.message}`;
      console.error(`${MODULE_ID} | Couldn't read atlas data from ${path}`, err);
    }
  }
  return null;
}

/* ---------- the map, kept in the world ---------- */

function pickGM(data) {
  const out = {};
  for ( const k of GM_FIELDS ) if ( data?.[k] !== undefined ) out[k] = foundry.utils.deepClone(data[k]);
  out.zones ??= [];
  out.pins ??= [];
  out.routes ??= [];
  out.terrain ??= [];
  // Coastlines come from the module's file unless the GM has edited them (then the world keeps its own copy).
  if ( data?.landEdited && Array.isArray(data.land) ) { out.land = foundry.utils.deepClone(data.land); out.landEdited = true; }
  return out;
}

const savedMap = (id = viewMapId()) => (usingWorldMaps() ? (game.settings.get(MODULE_ID, "mapContent") ?? {})[id] ?? {} : game.settings.get(MODULE_ID, "map") ?? {});
/** Has a GM set the map up in this world yet? */
const hasMap = (id = viewMapId()) => Array.isArray(savedMap(id).zones);

/** The full map: the module file (image, coastlines, scale) plus the world's regions, pins and roads. */
function currentData(id = viewMapId()) {
  const b = baseFor(id);
  if ( !b ) return null;
  const data = { ...foundry.utils.deepClone(b.data), ...pickGM(savedMap(id)) };
  data.options = { fogUnknown: true, ...(data.options ?? {}) };
  const ledger = ledgerApi();
  if ( ledger ) {
    try {
      const factions = ledger.factions();
      for ( const z of data.zones ) {
        if ( z.factionId ) z.factionName = factions.find(f => f.id === z.factionId)?.name ?? z.factionName ?? "";
      }
    } catch(err) { /* the ledger is optional */ }
  }
  return data;
}

/* Saving. Edits arrive on every change; they are written to the world 400 ms after the last one. While edits are
   waiting or a save is on its way, this GM's own window isn't overwritten by the (older) value coming back. */
let pending = null;
let inFlight = 0;

async function save(map, id = viewMapId()) {
  inFlight++;
  try {
    if ( usingWorldMaps() ) {
      // Coastline edits belong to the map itself; the rest is the map's content.
      if ( map.landEdited && Array.isArray(map.land) ) {
        await setRegistry({ list: worldMaps().map(m => (m.id === id ? { ...m, land: foundry.utils.deepClone(map.land) } : m)) });
      }
      const { land: _land, landEdited: _le, ...content } = map;
      await game.settings.set(MODULE_ID, "mapContent", { ...(game.settings.get(MODULE_ID, "mapContent") ?? {}), [id]: content });
    }
    else await game.settings.set(MODULE_ID, "map", map);
  }
  catch(err) {
    console.error(`${MODULE_ID} | Couldn't save the map`, err);
    ui.notifications.error("Campaign Atlas couldn't save the map. See the console for details.");
  }
  finally { inFlight--; }
  if ( !inFlight && !pending ) CampaignAtlas.refresh();
}

const flush = foundry.utils.debounce(() => {
  const p = pending;
  pending = null;
  if ( p ) save(p.map, p.id);
}, 400);

/** Every GM edit (saved to the map being viewed when the edit was made). */
function onEdit(data) {
  if ( !game.user.isGM ) return;
  pending = { map: pickGM(data), id: viewMapId() };
  flush();
}

const backupName = () => `${game.world.id}-atlas-backup-${new Date().toISOString().slice(0, 10)}.json`;

/** The map 0.4 kept in this browser, if it's still here. */
function oldBrowserMap() {
  try {
    const raw = globalThis.localStorage?.getItem(`${MODULE_ID}.gm.${game.world.id}`);
    const map = raw ? JSON.parse(raw).data : null;
    return Array.isArray(map?.zones) ? map : null;
  } catch(err) { return null; }
}

/** Edits saved by 0.1 to 0.3 (world setting "atlas"), applied on top of an adopted map and then removed. */
function legacyEdits() {
  const s = game.settings.get(MODULE_ID, "atlas");
  return s && Object.keys(s).length ? s : null;
}

/** Make this map the world's: fold in old-format edits, save it, and tidy the settings older versions used. */
async function adopt(gmData) {
  let full = { ...foundry.utils.deepClone(baseFor()?.data ?? {}), ...gmData };
  const legacy = usingWorldMaps() ? null : legacyEdits();
  if ( legacy ) full = Viewer().merge(full, legacy);
  await save(pickGM(full));
  await tidyOldSettings();
}

/**
 * 0.10: move a world that uses a content module's map (Campaign Homebrew's Azeroth) into the world's own list of maps.
 * The image is copied into worlds/<world>/atlas/maps, the coastlines (the GM's edited ones, if any) go with it, and the
 * regions, pins, roads and drawings become the first map's. The old "map" setting is left as it was, as a fallback.
 */
async function moveToWorld() {
  if ( usingWorldMaps() || !isLeadGM() || !base || !hasMap() ) return false;
  const FP = foundry.applications.apps.FilePicker.implementation;
  const res = await fetch(base.imageUrl);
  if ( !res.ok ) throw new Error(`the map image couldn't be read (${res.status})`);
  const blob = await res.blob();
  const dir = `worlds/${game.world.id}/atlas/maps`;
  for ( const d of [`worlds/${game.world.id}/atlas`, dir] ) { try { await FP.createDirectory("data", d); } catch { /* exists */ } }
  const fileName = String(base.data.image?.path ?? "map.webp").split("/").pop();
  const up = await FP.upload("data", dir, new File([blob], fileName, { type: blob.type || "image/webp" }), {}, { notify: false });
  if ( !up?.path ) throw new Error("the map image couldn't be copied into the world");
  const old = game.settings.get(MODULE_ID, "map") ?? {};
  const { schema: _s, comment: _c, ...file } = foundry.utils.deepClone(base.data);
  for ( const k of GM_FIELDS ) delete file[k];
  const entry = { ...file, id: "main", name: base.data.name || "World map", image: { ...file.image, path: up.path },
    land: old.landEdited && Array.isArray(old.land) ? foundry.utils.deepClone(old.land) : (file.land ?? []) };
  const { land: _l, landEdited: _le, ...content } = pickGM(old);
  await game.settings.set(MODULE_ID, "mapContent", { main: content });
  await game.settings.set(MODULE_ID, "sketches", sketches().map(sk => ({ ...sk, mapId: sk.mapId ?? "main" })));
  await game.settings.set(MODULE_ID, "maps", { list: [entry], party: "main" });
  return true;
}

async function tidyOldSettings() {
  if ( legacyEdits() ) await game.settings.set(MODULE_ID, "atlas", {});
  if ( Object.keys(game.settings.get(MODULE_ID, "public") ?? {}).length ) await game.settings.set(MODULE_ID, "public", {});
}

/* ---------- Campaign Ledger ---------- */

/** A region's own picture (GM): Foundry's file picker, or a dropped file uploaded to worlds/<world>/atlas/regions. */
const regionImages = {
  pick: current => new Promise(resolve => {
    const FP = foundry.applications.apps.FilePicker.implementation;
    new FP({ type: "image", current: current || "", callback: path => resolve(path), close: () => resolve(null) }).render(true);
  }),
  async upload(file) {
    const FP = foundry.applications.apps.FilePicker.implementation;
    const dir = `worlds/${game.world.id}/atlas/regions`;
    try { await FP.createDirectory("data", `worlds/${game.world.id}/atlas`); } catch { /* exists */ }
    try { await FP.createDirectory("data", dir); } catch { /* exists */ }
    const safe = new File([file], `${Date.now()}-${file.name.replace(/[^\w.\-]+/g, "-")}`, { type: file.type });
    const res = await FP.upload("data", dir, safe, {}, { notify: false });
    return res?.path ?? null;
  }
};

function ledgerApi() {
  const mod = game.modules.get(LEDGER);
  return mod?.active ? (mod.api ?? null) : null;
}

function esc(s) {
  return foundry.utils.escapeHTML(String(s ?? ""));
}

/** The parts of the data that GM edits can change, for comparing two copies. */
function editable(data) {
  return JSON.stringify([data.zones, data.pins ?? [], data.routes ?? [], data.terrain ?? [], data.options ?? {}, data.party ?? null,
    data.sessions ?? [], data.landEdited ? data.land : null]);
}

/** Extra lines for the zone panel from Campaign Ledger: party standing, and for the GM the zone's blight clock. */
function zoneExtra(zone) {
  const ledger = ledgerApi();
  if ( !ledger ) return "";
  let html = "";
  try {
    const f = zone.factionId ? ledger.factions().find(x => x.id === zone.factionId) : null;
    if ( f && (game.user.isGM || f.met) ) {
      const rank = ledger.partyRank(f.id);
      if ( rank ) html += `<p><strong>Party standing:</strong> ${esc(rank.label)}</p>`;
    }
    if ( game.user.isGM ) {
      const clock = zone.clock ? ledger.clocks.get(zone.clock) : null;
      if ( !blightOn() ) return html;
      if ( clock ) html += `<p><strong>${esc(clock.name)}:</strong> ${clock.value} / ${clock.size}. When it fills, this region's ${esc(bf().name.toLowerCase())} rises one level and the clock starts again.</p>`;
      else {
        if ( zone.clock ) html += `<p class="ca-sub">No ledger clock named "${esc(zone.clock)}".</p>`;
        html += `<button type="button" class="ca-btn ca-btn-text" data-atlas-ext="make-clock" data-zone="${esc(zone.id)}"><span>Create a ${esc(bf().name.toLowerCase())} clock in the ledger</span></button>`;
      }
    }
  } catch(err) { /* the ledger is optional; show nothing if its API changes */ }
  return html;
}

/** Has the party met this faction? Players aren't told who holds a region until they have. Without the ledger, everyone counts as met. */
function isMet(factionId) {
  const ledger = ledgerApi();
  if ( !ledger ) return true;
  try { return !!ledger.factions().find(f => f.id === factionId)?.met; } catch(err) { return true; }
}

/** The in-game date from Campaign Ledger, if it's there: stamped on reveals and on the party's trail. */
function today() {
  try {
    const t = ledgerApi()?.today?.();
    if ( !t ) return "";
    return typeof t === "string" ? t : String(t.label ?? t.text ?? t.display ?? "");
  } catch(err) { return ""; }
}

/** Journal, scene and actor links on regions and pins. */
const links = {
  fromDrop(event) {
    let d;
    try { d = JSON.parse(event.dataTransfer.getData("text/plain")); } catch(err) { return null; }
    if ( !d?.uuid || !["JournalEntry", "JournalEntryPage", "Scene", "Actor", "Item"].includes(d.type) ) return null;
    return { uuid: d.uuid, name: fromUuidSync(d.uuid)?.name ?? d.type };
  },
  canOpen(uuid) {
    const doc = fromUuidSync(uuid);
    return !!doc && (typeof doc.testUserPermission !== "function" || doc.testUserPermission(game.user, "LIMITED"));
  },
  async open(uuid) {
    const doc = await fromUuid(uuid);
    if ( !doc ) return ui.notifications.warn("That linked document no longer exists.");
    if ( doc.documentName === "Scene" && game.user.isGM ) return doc.view();
    return doc.sheet?.render({ force: true });
  }
};

/** Read an atlas backup (or the starting GM map file) chosen by the GM. */
async function readBackupFile(file) {
  const j = JSON.parse(await file.text());
  if ( !Array.isArray(j.zones) || !j.zones.every(z => z.id && Array.isArray(z.polygons)) ) throw new Error("This file isn't an atlas backup.");
  return pickGM(j);
}

/** Which region holds a point (on land; earlier regions win overlaps, as on the map). */
function zoneInfo(data, pt) {
  if ( !data ) return null;
  const inside = poly => Viewer().pointInPolygon(pt, poly);
  if ( data.land?.length && !Viewer().onLand(pt, data.land) ) return null;
  const z = data.zones.find(x => x.polygons.some(inside));
  if ( !z ) return null;
  const shown = game.user.isGM || !!z.discovered;
  return { id: z.id, name: shown ? z.name : "", discovered: !!z.discovered, tier: parseInt(String(z.tier ?? ""), 10) || null,
    blight: blightOn() ? Math.max(0, Math.min(5, Number(z.blight) || 0)) : 0 };
}

/* ---------- blight, driven by Campaign Ledger clocks ---------- */

/** Make a GM-only ledger clock for a region and tie the region to it. */
async function makeBlightClock(zoneId) {
  const ledger = ledgerApi();
  const app = CampaignAtlas.instance;
  if ( !game.user.isGM || !ledger || !app?.viewer ) return;
  const data = app.viewer.getData();
  const z = data.zones.find(x => x.id === zoneId);
  if ( !z ) return;
  const B = bf().name;
  let name = `${B}: ${z.name}`;
  for ( let n = 2; ledger.clocks.get(name); n++ ) name = `${B}: ${z.name} (${n})`;
  await ledger.clocks.create({ name, size: 6, playerVisible: false, note: `Campaign Atlas: when this fills, ${z.name}'s ${B.toLowerCase()} rises one level.` });
  z.clock = name;
  app.viewer.update(data);
  onEdit(data);
  ui.notifications.info(`Made the ledger clock "${name}". It is GM only; change its size on the ledger's Clocks tab.`);
}

/** A ledger clock filled: raise the blight of every region tied to it by one level, then start the clock again. */
async function onClockFilled(clock) {
  if ( !game.user.isGM || game.users.activeGM?.isSelf === false || !blightOn() ) return;
  const { name: B, names: N } = bf();
  const lines = [];
  let raised = false;
  // Every map's regions tied to the clock (gmMutate builds on the open window's copy, so unsaved edits aren't lost).
  for ( const id of mapIds() ) {
    await gmMutate(data => {
      const tied = data.zones.filter(z => z.clock && (z.clock === clock.name || z.clock === clock.id));
      let changed = false;
      for ( const z of tied ) {
        const before = Math.max(0, Math.min(5, Number(z.blight) || 0));
        if ( before >= 5 ) { lines.push(`<p><strong>${esc(z.name)}</strong> is already at ${esc(B.toLowerCase())} 5 (${esc(N[5])}).</p>`); continue; }
        z.blight = before + 1;
        changed = raised = true;
        lines.push(`<p>${esc(B)} in <strong>${esc(z.name)}</strong> rises to ${z.blight}: <em>${esc(N[z.blight])}</em>.</p>`);
      }
      return changed ? undefined : false;
    }, id);
  }
  if ( !lines.length ) return;
  if ( raised ) {
    try { await ledgerApi()?.clocks.set(clock.id, 0); lines.push(`<p class="ca-sub">The clock "${esc(clock.name)}" starts again.</p>`); }
    catch(err) { console.error(`${MODULE_ID} | Couldn't restart the clock`, err); }
  }
  await ChatMessage.create({ content: `<div class="campaign-atlas-chat"><h3>The ${esc(B.toLowerCase())} spreads</h3>${lines.join("")}</div>`,
    whisper: game.users.filter(u => u.isGM).map(u => u.id) });
}

/* ---------- changing the map from outside the editor (GM) ---------- */

/** Change the map on the GM's client, building on the open window's copy so edits waiting to be saved aren't lost. */
async function gmMutate(fn, id = partyMapId()) {
  if ( !game.user.isGM || !hasMap(id) ) return null;
  const app = CampaignAtlas.instance;
  const viewing = !!app?.viewer && viewMapId() === id;
  const data = viewing ? { ...currentData(id), ...pickGM(app.viewer.getData()) } : currentData(id);
  const out = await fn(data);
  if ( out === false ) return null;
  if ( viewing ) { pending = null; app.viewer.update(data); }
  await save(pickGM(data), id);
  return data;
}

const isLeadGM = () => !!game.users.activeGM?.isSelf;

/* ---------- region rumors on the Ledger's rumor board ---------- */

/**
 * Each region's "Rumors" line (the players' hint of its danger) is also a rumor on Campaign Ledger's board, linked by
 * the region's id: written or edited here -> the board's copy follows; posted once the region is discovered (with the
 * Ledger's "A rumor goes around" card), taken down while it's hidden; cleared here -> removed from the board.
 * Lead GM only; does nothing without the Ledger.
 */
let rumorSync = Promise.resolve();
function syncRegionRumors() {
  if ( !isLeadGM() ) return rumorSync;
  rumorSync = rumorSync.then(syncRegionRumorsNow).catch(err => console.error(`${MODULE_ID} | region rumors`, err));
  return rumorSync;
}
async function syncRegionRumorsNow() {
  const api = ledgerApi()?.rumors;
  if ( !api?.save ) return;
  const zones = mapIds().flatMap(id => savedMap(id).zones ?? []);
  const board = api.list();
  const linked = new Map(board.filter(r => r.atlasZone).map(r => [r.atlasZone, r]));
  for ( const z of zones ) {
    const text = String(z.rumor ?? "").trim();
    const r = linked.get(z.id);
    linked.delete(z.id);
    if ( !text ) { if ( r ) await api.remove?.(r.id); continue; }
    const source = `What's said of ${z.name || "a region"}`;
    const saved = (r && r.text === text && r.source === source) ? r
      : await api.save({ ...(r ? { id: r.id } : {}), text, source, truth: r?.truth ?? "", note: r?.note || "From the Campaign Atlas region's Rumors line. Edit it there.", atlasZone: z.id });
    if ( !saved ) continue;
    if ( z.discovered && !saved.posted ) await api.post(saved.id);
    else if ( !z.discovered && saved.posted ) await api.unpost?.(saved.id);
  }
  // Regions that no longer exist.
  for ( const r of linked.values() ) await api.remove?.(r.id);
}
const userColor = u => { const c = u?.color; return typeof c === "string" ? c : (c?.css ?? (c ? String(c) : "#f2c94c")); };

/* ---------- ping ---------- */

function sendPing({ x, y, center }) {
  game.socket.emit(SOCKET, { type: "ping", x, y, center: !!center && game.user.isGM, userId: game.user.id });
}

function receivePing({ x, y, center, userId }) {
  const u = game.users.get(userId);
  const app = CampaignAtlas.instance;
  if ( app?.viewer ) app.viewer.ping(x, y, { color: userColor(u), label: u?.name ?? "", center });
  else if ( center ) { CampaignAtlas.open(); setTimeout(() => CampaignAtlas.instance?.viewer?.ping(x, y, { color: userColor(u), label: u?.name ?? "", center: true }), 900); }
}

/* ---------- drawings on the map (everyone draws; stored in the world; the GM's client writes them) ---------- */

const SKETCH_MAX = 400;   // oldest drawings drop off past this
const sketches = () => game.settings.get(MODULE_ID, "sketches") ?? [];
/** The drawings on one map (untagged ones, from before 0.10, are the party map's). */
const sketchesOn = (id = viewMapId()) => sketches().filter(sk => !usingWorldMaps() || (sk.mapId ?? partyMapId()) === id);

async function sketchAdd({ points, color, userId, mapId = null }) {
  if ( !Array.isArray(points) || points.length < 2 ) return;
  const pts = points.slice(0, 2000).map(p => [Math.round(Number(p[0]) * 10) / 10, Math.round(Number(p[1]) * 10) / 10]);
  const list = [...sketches(), { id: foundry.utils.randomID(), userId, mapId: mapId ?? partyMapId(), color: String(color || "#c0392b").slice(0, 9), points: pts, ts: Date.now() }];
  await game.settings.set(MODULE_ID, "sketches", list.slice(-SKETCH_MAX));
}
async function sketchRemove({ id, userId }) {
  const user = game.users.get(userId);
  const list = sketches();
  const sk = list.find(x => x.id === id);
  if ( !sk || !(user?.isGM || sk.userId === userId) ) return;
  await game.settings.set(MODULE_ID, "sketches", list.filter(x => x.id !== id));
}
const viaGM = (type, payload) => {
  if ( game.user.isGM ) return (type === "sketchAdd" ? sketchAdd : sketchRemove)({ ...payload, userId: game.user.id });
  if ( !game.users.activeGM ) return ui.notifications.warn("A GM has to be connected to change the map.");
  game.socket.emit(SOCKET, { type, ...payload, userId: game.user.id });
};
const sketchApi = {
  list: () => sketchesOn(),
  get color() { return game.user.color?.css ?? String(game.user.color ?? "#c0392b"); },
  add: ({ points, color }) => viaGM("sketchAdd", { points, color, mapId: viewMapId() }),
  remove: id => viaGM("sketchRemove", { id }),
  canRemove: sk => game.user.isGM || sk.userId === game.user.id
};

/* ---------- player note pins, each with a journal entry the player owns ---------- */

const NOTE_FOLDER = "Player notes (Atlas)";

const playerPins = {
  async create({ x, y }) {
    const name = await DialogV2.prompt({ classes: ["cui-app", "cui-dialog"], window: { title: "A note on the map" }, rejectClose: false,
      content: `<div class="form-group"><label>Name</label><input type="text" name="name" placeholder="Where we lost the trail" autofocus></div>
        <p class="hint">You'll get a journal entry of your own to fill in. The whole party can read it.</p>`,
      ok: { label: "Drop the note", icon: "fa-solid fa-thumbtack", callback: (ev, button) => button.form.elements.name.value.trim() } });
    if ( !name ) return;
    if ( game.user.isGM ) return createNotePin({ x, y, name, userId: game.user.id });
    if ( !game.users.activeGM ) return ui.notifications.warn("A GM has to be connected to add a note to the map.");
    game.socket.emit(SOCKET, { type: "notePin", x, y, name, userId: game.user.id });
  },
  remove(id) {
    if ( game.user.isGM ) return removeNotePin({ id, userId: game.user.id });
    if ( !game.users.activeGM ) return ui.notifications.warn("A GM has to be connected to change the map.");
    game.socket.emit(SOCKET, { type: "noteRemove", id, userId: game.user.id });
  }
};

async function createNotePin({ x, y, name, userId }) {
  const user = game.users.get(userId);
  if ( !user ) return;
  const OWN = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  let folder = game.folders.find(f => f.type === "JournalEntry" && f.name === NOTE_FOLDER);
  folder ??= await Folder.create({ name: NOTE_FOLDER, type: "JournalEntry" });
  const date = today();
  const entry = await JournalEntry.create({ name: String(name).slice(0, 80), folder: folder.id,
    ownership: { default: OWN.OBSERVER, [userId]: OWN.OWNER },
    pages: [{ name: String(name).slice(0, 80), type: "text", text: { content: `<p><em>Noted by ${esc(user.name)}${date ? ` on ${esc(date)}` : ""}.</em></p><p></p>` } }] });
  await gmMutate(d => {
    d.pins.push({ id: foundry.utils.randomID(), name: entry.name, type: "note", x, y, discovered: true, gmOnly: false, note: "", playerNote: "",
      link: entry.uuid, linkName: entry.name, ownerId: userId });
  });
  if ( userId === game.user.id ) entry.sheet?.render({ force: true });
  else game.socket.emit(SOCKET, { type: "openJournal", uuid: entry.uuid, userId });
}

async function removeNotePin({ id, userId }) {
  await gmMutate(d => {
    const p = d.pins.find(x => x.id === id);
    if ( !p || (p.ownerId !== userId && !game.users.get(userId)?.isGM) ) return false;
    d.pins = d.pins.filter(x => x.id !== id);
  });
}

/* ---------- weather and season ---------- */

const WEATHER_TABLE = "Atlas weather (2d6)";
// 2d6: fair weather (6-8) is the most likely; storms and gales are rare. "summer text | winter text". Used only when the
// calendar has no seasons; with seasons, each season has its own table (below).
const WEATHER_DEFAULT = [
  [2, 2, "A storm | A blizzard"], [3, 3, "Heavy rain | Heavy snow"], [4, 4, "Steady rain | Sleet"], [5, 5, "Overcast and cool | Grey and bitter"],
  [6, 8, "Fair: nothing to note | Cold and clear"], [9, 9, "Windy | A biting wind"], [10, 10, "Fog in the low ground | Freezing fog"],
  [11, 11, "Unseasonable heat | A hard frost"], [12, 12, "A gale | A whiteout"]
];

// One 2d6 table per season, in calendar order (spring, summer, autumn, winter). [low, high, name, what it means at the table].
// Fair weather on 6-8 is the most likely; the extremes on 2 and 12 are rare. Notes use the rules' weather where it exists
// (strong wind, heavy rain, heavy obscurement, extreme heat and cold) and only say what changes; a blank note means nothing does.
const RAIN = "Heavy rain: lightly obscured, disadvantage on Wisdom (Perception) checks that rely on sight or hearing, and open flames go out.";
const WIND = "Strong wind: disadvantage on ranged weapon attacks and on Wisdom (Perception) checks that rely on hearing; open flames go out and fog clears; a creature flying without magic must land at the end of its turn or fall.";
const COLD = "Extreme cold: at the end of each hour outdoors, a DC 10 Constitution save or 1 level of exhaustion. Cold-weather gear, cold resistance or a cold-adapted people means automatic success.";
const SEASON_WEATHER = [
  [[2, 2, "A hailstorm", "Travel halts. Anyone caught in the open without shelter takes 1d4 bludgeoning damage each hour. Open flames go out."],
    [3, 3, "Rivers in flood", "Fords can't be crossed. Off the roads, travel at half pace."],
    [4, 4, "Steady rain", "Lightly obscured beyond 100 feet. Tracks wash out: disadvantage on Wisdom (Survival) checks to track."],
    [5, 5, "Showers and sun", ""], [6, 8, "Mild and fair", ""],
    [9, 9, "Blustery", "Gusts: disadvantage on Wisdom (Perception) checks that rely on hearing; torches and campfires gutter out unless sheltered; fog and smoke clear quickly."],
    [10, 10, "Morning mist", "Heavily obscured until midmorning, then it burns off."],
    [11, 11, "A late frost", "A cold night: without a fire or shelter, a DC 10 Constitution save at dawn or 1 level of exhaustion."],
    [12, 12, "A spring thunderstorm", `${RAIN} Lightning seeks the high ground; mounts and beasts are skittish (disadvantage on Wisdom (Animal Handling) checks).`]],
  [[2, 2, "A dust storm", "Heavily obscured; travel halts. Anyone in the open without a covered face takes 1d4 slashing damage each hour."],
    [3, 3, "A thunderstorm", `${RAIN} Travel at half pace.`],
    [4, 4, "Sweltering and humid", "Hot weather: everyone needs twice the usual water."],
    [5, 5, "Hot and still", ""], [6, 8, "Clear and warm", ""],
    [9, 9, "A hot, dry wind", "Fires catch and spread fast. Everyone needs twice the usual water."],
    [10, 10, "Heat haze", "Lightly obscured beyond 300 feet: disadvantage on sight-based Wisdom (Perception) checks at that range."],
    [11, 11, "A heatwave", "Extreme heat: each hour of travel without water, a DC 5 Constitution save (+1 for each hour after the first) or 1 level of exhaustion; disadvantage in medium or heavy armor or heavy clothing. Fire resistance or a heat-adapted people means automatic success."],
    [12, 12, "Wildfire on the plains", "The fire moves with the wind. In the smoke, lightly obscured; near the fire front, heavily obscured."]],
  [[2, 2, "A gale", `${WIND} Travel halts on the high ground; ships stay in port.`],
    [3, 3, "Driving rain", `${RAIN} Heavily obscured beyond 60 feet. Travel at half pace.`],
    [4, 4, "Cold rain", "A long rest in the open without shelter or a fire recovers no Hit Dice."],
    [5, 5, "Overcast and cool", ""], [6, 8, "Crisp and clear", ""],
    [9, 9, "Windy, leaves flying", "Torches and campfires gutter out unless sheltered; fog and smoke clear quickly."],
    [10, 10, "Thick fog", "Heavily obscured. Off the roads, a DC 15 Wisdom (Survival) check to keep to the route."],
    [11, 11, "The first frost", "The ground is hard and rimed: advantage on Wisdom (Survival) checks to track until midmorning."],
    [12, 12, "An early snow", "The passes start to close. In the hills, travel at half pace; snow-covered ground is difficult terrain."]],
  [[2, 2, "A blizzard", `Heavily obscured; travel halts. ${WIND} ${COLD}`],
    [3, 3, "Heavy snow", "Lightly obscured. Travel at half pace; snow-covered ground is difficult terrain, and tracks vanish within the hour."],
    [4, 4, "Sleet", "Roads and stone are slick: difficult terrain. Open flames struggle to stay lit."],
    [5, 5, "Grey and bitter", ""], [6, 8, "Cold and clear", ""],
    [9, 9, "A biting wind", "Without cold-weather gear, a DC 10 Constitution save at day's end or 1 level of exhaustion. Disadvantage on Wisdom (Perception) checks that rely on hearing."],
    [10, 10, "Freezing fog", "Heavily obscured. Rime on everything: roads and stone are difficult terrain."],
    [11, 11, "A hard frost", "Rivers and lakes freeze hard enough to walk on. Running or fighting on the ice: a DC 10 Dexterity (Acrobatics) check or fall prone."],
    [12, 12, "A whiteout", `Heavily obscured; travel halts. Anyone moving off the roads without a guide or magic gets lost. ${COLD}`]]
];
// The first release's notes, so the update on ready only replaces results nobody has edited.
const SEASON_WEATHER_V1 = [
  ["Hail and lightning. Shelter or take 1d4 bludgeoning an hour in the open; travel halts.", "Heavy rain. Fords are impassable; travel at half pace off the roads.",
    "Lightly obscured at range. Disadvantage on Survival to track.", "", "", "Ranged attacks past normal range have disadvantage.", "Heavily obscured until midmorning.",
    "Cold night. Without shelter, a DC 10 Con save or a level of exhaustion.", "Lightning strikes on the high ground; beasts are skittish (Animal Handling at disadvantage)."],
  ["Heavily obscured; travel halts. Unprotected creatures take 1d4 slashing an hour.", "Heavy rain, then steam. Travel at half pace.", "Double water needs.", "", "",
    "Fires spread fast. Double water needs.", "Lightly obscured beyond 300 feet.", "Travelling in the heat of the day: a DC 12 Con save each hour or a level of exhaustion.",
    "Smoke on the horizon; the fire moves with the wind."],
  ["Travel halts on the high ground; ships stay in port. Ranged attacks at disadvantage.", "Heavily obscured beyond 60 feet. Travel at half pace.",
    "Without shelter, a cold, miserable night: no benefit from a short rest outdoors.", "", "", "", "Heavily obscured. Survival DC 15 to keep the route off the roads.", "",
    "The passes start to close. Travel at half pace in the hills."],
  ["Heavily obscured; travel halts. Without shelter, a DC 15 Con save every hour or a level of exhaustion.", "Travel at half pace; tracks vanish within the hour.",
    "Difficult terrain on roads and stone.", "", "", "Without warm clothing, a DC 10 Con save at day's end or a level of exhaustion.", "Heavily obscured; rime on everything.",
    "Rivers and lakes freeze; ice holds a person.", "Heavily obscured; travel halts. Getting lost is likely."]
];
const WEATHER_VERSION = 2;

/**
 * Bring the world's season tables up to this release's notes (GM, once per table). A result is replaced only while its
 * name and note are still the first release's, so edited results are left alone. Today's weather note is updated the same way.
 */
async function updateWeatherTables() {
  if ( !game.user.isGM || game.users.activeGM?.id !== game.user.id ) return;
  const strip = v => String(v ?? "").replace(/<[^>]+>/g, "").trim();
  for ( const table of game.tables.filter(t => Number.isInteger(t.getFlag(MODULE_ID, "weatherSeason"))) ) {
    if ( (table.getFlag(MODULE_ID, "weatherVersion") ?? 1) >= WEATHER_VERSION ) continue;
    const i = table.getFlag(MODULE_ID, "weatherSeason");
    const updates = [];
    SEASON_WEATHER[i]?.forEach(([lo, hi, name, note], n) => {
      const r = table.results.find(x => x.range[0] === lo && x.range[1] === hi && strip(x.name) === name);
      if ( r && strip(r.description) === SEASON_WEATHER_V1[i][n] && note !== SEASON_WEATHER_V1[i][n] ) updates.push({ _id: r.id, description: note });
    });
    if ( updates.length ) await table.updateEmbeddedDocuments("TableResult", updates);
    await table.setFlag(MODULE_ID, "weatherVersion", WEATHER_VERSION);
  }
  const w = game.settings.get(MODULE_ID, "weather");
  if ( w?.note ) {
    for ( const [i, list] of SEASON_WEATHER_V1.entries() ) {
      const n = list.indexOf(w.note);
      if ( n >= 0 && SEASON_WEATHER[i][n][2] === w.text ) { await game.settings.set(MODULE_ID, "weather", { ...w, note: SEASON_WEATHER[i][n][3] }); break; }
    }
  }
}
const SEASON_KEYS = ["spring", "summer", "autumn", "winter"];

/** Today's season: { index, name }. The index comes from Foundry's calendar, or the month when it has no seasons. */
function seasonNow() {
  try {
    const cal = game.time.calendar;
    const c = game.time.components ?? {};
    const values = cal?.seasons?.values ?? [];
    if ( Number.isInteger(c.season) && values[c.season] ) return { index: c.season % 4, name: game.i18n.localize(values[c.season].name) };
    const months = cal?.months?.values?.length || 12;
    const m = Number(c.month) || 0;
    const i = Math.floor((((m * 12) / months) + 1) / 3) % 4;
    return { index: [3, 0, 1, 2][i], name: ["Winter", "Spring", "Summer", "Autumn"][i] };
  } catch(err) { return { index: null, name: "" }; }
}
const season = () => seasonNow().name;

/** The season's weather table in the world, made the first time it's needed. Found by its flag, so it can be renamed. */
async function weatherTable(index = seasonNow().index) {
  if ( index === null || index === undefined ) {
    let table = game.tables.getName(WEATHER_TABLE);
    if ( table ) return table;
    return RollTable.create({ name: WEATHER_TABLE, formula: "2d6", replacement: true, displayRoll: true,
      description: "Campaign Atlas rolls this at each dawn. Each result is \"usual weather | winter weather\"; edit freely, keep the ranges 2-12.",
      results: WEATHER_DEFAULT.map(([a, b, text]) => ({ type: "text", name: text, description: text, range: [a, b], weight: (b - a) + 1 })) });
  }
  const found = game.tables.find(t => t.getFlag(MODULE_ID, "weatherSeason") === index);
  if ( found ) return found;
  if ( !game.user.isGM ) return null;
  const folder = game.folders.find(f => f.type === "RollTable" && f.getFlag(MODULE_ID, "weather"))
    ?? await Folder.create({ name: "Weather", type: "RollTable", flags: { [MODULE_ID]: { weather: true } } });
  const name = seasonNameAt(index);
  const made = await RollTable.create({ name: `Weather: ${name} (2d6)`, formula: "2d6", replacement: true, displayRoll: true, folder: folder.id,
    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER },
    description: `The weather in ${name}, rolled at dawn (Campaign Atlas). Fair weather on 6-8 is the most likely. Edit the results freely; keep the ranges 2-12.`,
    flags: { [MODULE_ID]: { weatherSeason: index, weatherVersion: WEATHER_VERSION } },
    results: SEASON_WEATHER[index].map(([a, b, text, note]) => ({ type: "text", name: text, description: note, range: [a, b], weight: (b - a) + 1 })) });
  return game.tables.get(made.id) ?? made;
}

function seasonNameAt(index) {
  const values = game.time.calendar?.seasons?.values ?? [];
  const v = values.find((s, i) => i % 4 === index);
  return v ? game.i18n.localize(v.name) : ["Spring", "Summer", "Autumn", "Winter"][index];
}

/** Make the four season tables now (GM), e.g. to edit them before play. Returns them in season order. */
async function ensureWeatherTables() {
  if ( !game.user.isGM ) return [];
  const out = [];
  for ( const i of [0, 1, 2, 3] ) out.push(await weatherTable(i));
  return out;
}

/**
 * Roll today's weather on the season's table (GM). With { total }, use a roll already made (a player's 2d6).
 * Returns { text, note, season, roll, date }.
 */
async function rollWeather({ announce = true, total = null, roller = "" } = {}) {
  if ( !game.user.isGM ) return null;
  const now = seasonNow();
  const table = await weatherTable(now.index);
  // Roll the table's formula and read the total off its ranges (a player's total is read the same way).
  let rolled = Number.isFinite(Number(total)) && total !== null ? Number(total) : (await new Roll(table.formula || "2d6").evaluate()).total;
  const r = table.getResultsForRoll(rolled)?.[0] ?? table.results.contents.find(x => rolled >= x.range[0] && rolled <= x.range[1]);
  const raw = String(r?.name || r?.description || "Fair").replace(/<[^>]+>/g, "").trim();
  const note = String(r?.description ?? "").replace(/<[^>]+>/g, "").trim();
  let text = raw;
  if ( raw.includes("|") ) {
    // The old single table: "usual | winter".
    const [usual, winter] = raw.split("|").map(x => x.trim());
    const calWinter = game.modules.get("campaign-hearth")?.active ? game.modules.get("campaign-hearth").api?.calendar?.isWinter?.() : null;
    text = ((calWinter ?? now.index === 3) && winter) ? winter : usual;
  }
  const w = { text, note: note && note !== raw ? note : "", season: now.name, roll: rolled, roller, date: today(), ts: Date.now() };
  await game.settings.set(MODULE_ID, "weather", w);
  if ( announce ) await ChatMessage.create({ content: `<div class="campaign-atlas-chat"><h3>Weather${now.name ? `: ${esc(now.name)}` : ""}</h3>
    <p><strong>${esc(text)}</strong>${rolled ? ` <span class="ca-sub">(2d6: ${rolled}${roller ? `, rolled by ${esc(roller)}` : ""})</span>` : ""}</p>
    ${w.note ? `<p>${esc(w.note)}</p>` : ""}</div>` });
  return w;
}

/* ---------- asking a player to roll the weather ---------- */

/** Ask a player to roll today's weather (GM): a chat card only they (and GMs) see, with a button that rolls 2d6. */
async function requestWeatherRoll(userId) {
  if ( !game.user.isGM ) return null;
  const user = game.users.get(userId);
  if ( !user ) return null;
  const now = seasonNow();
  await weatherTable(now.index);
  return ChatMessage.create({
    whisper: [user.id, ...game.users.filter(u => u.isGM).map(u => u.id)],
    content: `<div class="campaign-atlas-chat ca-weather-ask"><h3>The weather${now.name ? `: ${esc(now.name)}` : ""}</h3>
      <p>${esc(user.name)}, read the sky for ${esc(today() || "today")}.</p>
      <button type="button" data-ca-weather-roll><i class="fa-solid fa-dice"></i> Roll 2d6 for the weather</button></div>`,
    flags: { [MODULE_ID]: { weatherRequest: { userId: user.id, season: now.index, done: false } } }
  });
}

/** The player's button: roll 2d6 in the open; the GM's client reads the roll and sets the weather. */
async function answerWeatherRequest(message) {
  const req = message?.getFlag(MODULE_ID, "weatherRequest");
  if ( !req || req.done || (req.userId !== game.user.id && !game.user.isGM) ) return;
  const roll = await new Roll("2d6").evaluate();
  await roll.toMessage({ flavor: `Rolling for the weather${seasonNow().name ? ` (${esc(seasonNow().name)})` : ""}`,
    flags: { [MODULE_ID]: { weatherRoll: { requestId: message.id } } } });
}

async function onWeatherRollMessage(message) {
  const flag = message.getFlag(MODULE_ID, "weatherRoll");
  if ( !flag || !game.user.isGM || !isLeadGM() ) return;
  const request = game.messages.get(flag.requestId);
  const req = request?.getFlag(MODULE_ID, "weatherRequest");
  if ( !req || req.done ) return;
  const total = message.rolls?.[0]?.total;
  if ( !Number.isFinite(total) ) return;
  await request.setFlag(MODULE_ID, "weatherRequest", { ...req, done: true, total });
  await rollWeather({ total, roller: message.author?.name ?? "" });
}

Hooks.on("createChatMessage", message => { onWeatherRollMessage(message); });
Hooks.on("renderChatMessageHTML", (message, html) => {
  const req = message.getFlag?.(MODULE_ID, "weatherRequest");
  const btn = html.querySelector?.("[data-ca-weather-roll]");
  if ( !req || !btn ) return;
  const mine = req.userId === game.user.id || game.user.isGM;
  if ( req.done ) {
    btn.replaceWith(Object.assign(document.createElement("p"), { className: "ca-sub", textContent: `Rolled: ${req.total}.` }));
    return;
  }
  if ( !mine ) { btn.remove(); return; }
  btn.addEventListener("click", async ev => {
    ev.preventDefault();
    btn.disabled = true;
    await answerWeatherRequest(message);
  });
});

/** Pick a player, then send them the weather card (GM). Connected players are listed first. */
async function askPlayerForWeather() {
  if ( !game.user.isGM ) return null;
  const players = game.users.filter(u => !u.isGM).sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
  if ( !players.length ) return ui.notifications.warn("There are no player accounts to ask.");
  const char = u => (u.character ? ` (${u.character.name})` : "");
  const content = `<div class="form-group"><label>Who rolls?</label><select name="userId">${players.map(u =>
    `<option value="${u.id}">${esc(u.name)}${esc(char(u))}${u.active ? "" : " (offline)"}</option>`).join("")}</select></div>
    <p class="hint">They get a chat card with a 2d6 button. Their roll is read on the ${esc(seasonNow().name || "season")} weather table and becomes today's weather.</p>`;
  const userId = await DialogV2.prompt({ classes: ["cui-app", "cui-dialog"], window: { title: "Ask a player to roll the weather", icon: "fa-solid fa-cloud-sun-rain" }, content, rejectClose: false,
    ok: { label: "Ask", icon: "fa-solid fa-paper-plane", callback: (event, button) => button.form.elements.userId.value } });
  return userId ? requestWeatherRoll(userId) : null;
}

/** Who rolls at dawn: the GM's client, or the next player in turn. */
async function dawnWeather() {
  const mode = game.settings.get(MODULE_ID, "dawnWeather");
  if ( mode === "off" ) return;
  if ( mode !== "ask" ) return rollWeather();
  const players = game.users.filter(u => !u.isGM && u.active);
  if ( !players.length ) return rollWeather();
  const turn = (Number(game.settings.get(MODULE_ID, "weatherTurn")) || 0) % players.length;
  await game.settings.set(MODULE_ID, "weatherTurn", turn + 1);
  return requestWeatherRoll(players.sort((a, b) => a.name.localeCompare(b.name))[turn].id);
}

function weatherNow() {
  const w = game.settings.get(MODULE_ID, "weather") ?? {};
  return { season: season(), text: w.text ?? "", note: w.note ?? "", roll: w.roll ?? null, roller: w.roller ?? "", date: w.date ?? "" };
}

/* ---------- journeys ---------- */

async function recordJourney(plan) {
  const stages = plan.stages.map(sg => ({ zoneId: sg.zoneId, days: sg.dayCount }));
  await game.settings.set(MODULE_ID, "journey", { stages, ts: Date.now(), date: today() });
}

function encounterTarget(tier) {
  const t = Number(tier) || 1;
  return t >= 5 ? 3 : (t >= 3 ? 2 : 1);
}

async function rollEncounters(plan) {
  const rows = [];
  let day = 0;
  let hits = 0;
  for ( const sg of plan.stages ) {
    for ( let i = 0; i < sg.dayCount; i++ ) {
      day++;
      const roll = await new Roll("1d6").evaluate();
      const need = encounterTarget(sg.tier);
      const hit = roll.total <= need;
      if ( hit ) hits++;
      rows.push(`<tr${hit ? ' class="ca-hit"' : ""}><td>${day}</td><td>${esc(sg.zoneName)}${sg.tier ? ` (tier ${sg.tier})` : ""}</td><td>${roll.total}</td><td>${hit ? "<strong>Encounter</strong>" : "quiet"}</td></tr>`);
    }
  }
  await ChatMessage.create({ whisper: game.users.filter(u => u.isGM).map(u => u.id),
    content: `<div class="campaign-atlas-chat"><h3>Encounter checks: ${day} day${day === 1 ? "" : "s"}</h3>
      <table><thead><tr><th>Day</th><th>Where</th><th>d6</th><th></th></tr></thead><tbody>${rows.join("")}</tbody></table>
      <p class="ca-sub">An encounter on 1 in tiers 1-2, 1-2 in tiers 3-4, 1-3 in tier 5. ${hits} encounter${hits === 1 ? "" : "s"}.</p></div>` });
}

async function advanceDays(days) {
  const ledger = ledgerApi();
  for ( let i = 0; i < days; i++ ) {
    if ( ledger?.dawn ) await ledger.dawn({ advance: true });
    else await game.time.advance(24 * 60 * 60);
  }
}

const journeyActions = [
  { label: plan => `Advance the calendar ${plan.days} day${plan.days === 1 ? "" : "s"}`, icon: "replay", async run(plan) {
    const ok = await DialogV2.confirm({ classes: ["cui-app", "cui-dialog"], window: { title: "Advance the calendar" }, rejectClose: false,
      content: `<p>Advance ${plan.days} day${plan.days === 1 ? "" : "s"}?${ledgerApi() ? " The ledger's Dawn runs once a day (satchels, restock, clock rolls, the charter, weather)." : ""}</p>` });
    if ( !ok ) return;
    await recordJourney(plan);
    await advanceDays(plan.days);
  } },
  { label: () => "Roll encounter checks", icon: "measure", run: plan => rollEncounters(plan) },
  { label: plan => `Travel: move, roll and advance ${plan.days} day${plan.days === 1 ? "" : "s"}`, icon: "journey", async run(plan, viewer) {
    const ok = await DialogV2.confirm({ classes: ["cui-app", "cui-dialog"], window: { title: "Travel" }, rejectClose: false,
      content: `<p>Move the party ${Math.round(plan.miles)} miles to ${esc(plan.stages.at(-1).zoneName)}, roll ${plan.days} day${plan.days === 1 ? "" : "s"} of encounter checks (whispered to you), then advance the calendar?</p>` });
    if ( !ok ) return;
    viewer.moveParty(plan.points);
    await recordJourney(plan);
    await rollEncounters(plan);
    await advanceDays(plan.days);
  } }
];

/** Days the last recorded journey spent in a region (Campaign Professions uses it for "days in this journey stage"). */
function journeyDays(zoneId) {
  const j = game.settings.get(MODULE_ID, "journey") ?? {};
  return (j.stages ?? []).filter(s => s.zoneId === zoneId).reduce((n, s) => n + (Number(s.days) || 0), 0);
}

function standing(factionId) {
  const ledger = ledgerApi();
  if ( !ledger ) return "";
  try {
    const f = ledger.factions().find(x => x.id === factionId);
    if ( !f || (!game.user.isGM && !f.met) ) return "";
    return ledger.partyRank(f.id)?.label ?? "";
  } catch(err) { return ""; }
}

class CampaignAtlas extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "campaign-atlas-app",
    classes: ["campaign-atlas-app", "cui-app"],
    window: { title: "Campaign Atlas", icon: "fa-solid fa-map-location-dot", resizable: true },
    position: { width: 1280, height: 820 }
  };

  static instance = null;

  get title() {
    const n = mapName();
    return n ? `Campaign Atlas: ${n}` : "Campaign Atlas";
  }

  static open() {
    this.instance ??= new this();
    this.instance.render({ force: true });
    return this.instance;
  }

  /** Bring an open window up to date after the data changes. force redraws even if the map is the same (ledger changes). */
  static refresh({ force = false } = {}) {
    const app = CampaignAtlas.instance;
    if ( !app?.rendered ) return;
    // A GM opened the window before the map was set up, and now it is: swap the setup card for the map.
    if ( game.user.isGM && hasMap() && app.setupShown ) {
      const root = app.element?.querySelector(".ca-root");
      if ( root ) app.mount(root);
      return;
    }
    if ( !app.viewer ) return;
    // A different map (the GM picked another, or the party moved to another): mount it afresh.
    if ( app.mapId !== viewMapId() ) {
      const root = app.element?.querySelector(".ca-root");
      if ( root ) app.mount(root);
      return;
    }
    // This GM's own edits are newer than anything coming back from the server.
    if ( pending || inFlight ) return;
    const data = currentData();
    if ( !data ) return;
    if ( !force && editable(app.viewer.getData()) === editable(data) ) return;
    app.viewer.update(data);
  }

  viewer = null;
  setupShown = false;

  async _renderHTML(context, options) {
    if ( !base && !usingWorldMaps() ) await loadBase();
    const root = document.createElement("div");
    root.className = "ca-root";
    return root;
  }

  _replaceHTML(result, content, options) {
    if ( this.viewer ) return CampaignAtlas.refresh();
    content.replaceChildren(result);
    this.mount(result);
  }

  mount(root) {
    this.review?.close();
    this.viewer?.destroy();
    this.viewer = null;
    this.setupShown = false;
    this.mapId = viewMapId();
    applyFeatures();
    if ( this.window?.title ) this.window.title.textContent = this.title;
    this.renderMapButton();
    const data = currentData();
    if ( !data && game.user.isGM && !base ) {
      root.classList.add("campaign-atlas");
      root.innerHTML = `<div class="ca-stage"></div>`;
      this.showFirstMap(root);
      return;
    }
    if ( !data ) {
      root.innerHTML = `<p class="ca-empty">No map data is loaded. Enable Campaign Homebrew 0.4.0 or later (it carries the map image and coastlines).${problem ? ` ${esc(problem)}` : ""}</p>`;
      return;
    }
    const gm = game.user.isGM && hasMap();
    const ledger = ledgerApi();
    let factions = [];
    try { factions = gm && ledger ? ledger.factions().filter(f => !f.derived).map(f => ({ id: f.id, name: f.name })) : []; } catch(err) { /* optional */ }
    this.viewer = Viewer().create(root, {
      data,
      imageUrl: baseFor().imageUrl,
      gm,
      factions,
      zoneExtra,
      images: gm ? regionImages : null,
      isMet,
      today,
      links,
      onChange: onEdit,
      backupName,
      onPing: sendPing,
      pingColor: userColor(game.user),
      pingLabel: game.user.name,
      playerPins: game.user.isGM ? null : playerPins,
      userId: game.user.id,
      userName: id => game.users.get(id)?.name ?? "a player",
      weather: weatherNow,
      standing,
      journey: journeyActions,
      onSession: s => ChatMessage.create({ content: `<div class="campaign-atlas-chat"><h3>Session ${s.n}</h3><p>A new session begins${s.date ? ` on ${esc(s.date)}` : ""}. "Previously on" in the atlas replays the party's last moves.</p></div>` }),
      sketch: sketchApi,
      worldMap: usingWorldMaps(),
      actions: [
        { label: "Clear all drawings", icon: "reset", danger: true, async run() {
          const here = sketchesOn();
          if ( !here.length ) return ui.notifications.info("There are no drawings on this map.");
          const ok = await DialogV2.confirm({ classes: ["cui-app", "cui-dialog"], window: { title: "Clear all drawings" }, rejectClose: false, content: `<p>Erase all ${here.length} drawings on this map, everyone's?</p>` });
          if ( ok ) { const gone = new Set(here.map(x => x.id)); await game.settings.set(MODULE_ID, "sketches", sketches().filter(x => !gone.has(x.id))); }
        } },
        ...(usingWorldMaps() ? [
          { label: "Trace coastlines…", icon: "coast", run: () => traceCoastlines() },
          { label: "Export for region drawing", icon: "download", run: () => exportRegions() },
          { label: "Import suggested regions", icon: "upload", run: () => importRegions() }
        ] : []),
        { label: "Campaign features…", icon: "tiers", run: () => openFeatures() },
        { label: "Roll today's weather", icon: "fog", run: () => rollWeather() },
        { label: "Ask a player to roll the weather", icon: "fog", run: () => askPlayerForWeather() },
        ...(usingWorldMaps() ? [] : [{ label: "Reset coastlines to the module's", icon: "reset", danger: true, async run(d) {
          if ( !d.landEdited ) return ui.notifications.info("The coastlines haven't been edited.");
          const ok = await DialogV2.confirm({ classes: ["cui-app", "cui-dialog"], window: { title: "Reset coastlines" }, rejectClose: false, content: "<p>Throw away your coastline edits and use the module's coastlines again?</p>" });
          if ( !ok ) return;
          const next = { ...d, land: foundry.utils.deepClone(base.data.land), landEdited: false };
          CampaignAtlas.instance?.viewer?.update(next);
          onEdit(next);
        } }])
      ]
    });
    if ( game.user.isGM && !gm ) this.showSetup(root);
    if ( !root.dataset.extBound ) {
      root.dataset.extBound = "1";
      root.addEventListener("click", ev => {
        const b = ev.target.closest?.("[data-atlas-ext]");
        if ( b?.dataset.atlasExt === "make-clock" ) makeBlightClock(b.dataset.zone);
      });
    }
  }

  /** The GM's map button in the window's header: the map's name; click to pick another or manage the list. */
  renderMapButton() {
    const header = this.window?.header;
    if ( !header ) return;
    let btn = header.querySelector(".ca-map-pick");
    if ( !game.user.isGM || !usingWorldMaps() ) { btn?.remove(); return; }
    if ( !btn ) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "header-control ca-map-pick";
      btn.addEventListener("click", ev => { ev.preventDefault(); ev.stopPropagation(); pickMap(); });
      const close = header.querySelector("[data-action=close]");
      if ( close ) close.before(btn); else header.append(btn);
    }
    const n = worldMaps().length;
    btn.innerHTML = `<i class="fa-solid fa-layer-group" inert></i> <span>Maps${n > 1 ? ` (${n})` : ""}</span>`;
    btn.dataset.tooltip = "Pick a map to view, choose the party's map, rename or remove maps";
  }

  /** A GM in a world with no map at all: make the first one with the wizard. */
  showFirstMap(root) {
    this.setupShown = true;
    const card = document.createElement("div");
    card.className = "ca-setup";
    card.innerHTML = `<div class="ca-setup-card">
      <h3>Make your first map</h3>
      <p>Bring in any map image (a continent, a city, a dungeon level), name it and set its scale. Then draw regions, pins and roads on it, and reveal them to players as they explore.</p>
      <div class="ca-setup-actions"><button type="button" class="ca-btn ca-btn-text ca-primary" data-setup="new"><span>New map…</span></button></div>
    </div>`;
    root.querySelector(".ca-stage").appendChild(card);
    card.querySelector("[data-setup=new]").addEventListener("click", openWizard);
  }

  /** A GM in a world with no map yet: load the starting map file or a backup, or start empty. */
  showSetup(root) {
    this.setupShown = true;
    const card = document.createElement("div");
    card.className = "ca-setup";
    card.innerHTML = `<div class="ca-setup-card">
      <h3>Set up the atlas for this world</h3>
      <p>This world has no regions, pins or roads yet. Load <b>Campaign Atlas - GM map.json</b> from your WoW folder (the starting draft), or a backup you saved from the More menu.</p>
      <p>The map is saved in the world, and players see only the regions, pins and roads you reveal.</p>
      <div class="ca-setup-actions">
        <button type="button" class="ca-btn ca-btn-text ca-primary" data-setup="load"><span>Load a map file</span></button>
        <button type="button" class="ca-btn ca-btn-text" data-setup="empty"><span>Start an empty atlas</span></button>
      </div>
      <input type="file" accept="application/json,.json" hidden>
    </div>`;
    root.querySelector(".ca-stage")?.appendChild(card);
    const input = card.querySelector("input");
    card.querySelector("[data-setup=load]").addEventListener("click", () => { input.value = ""; input.click(); });
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if ( !file ) return;
      try {
        await adopt(await readBackupFile(file));
        ui.notifications.info("The atlas map is now saved in this world.");
      }
      catch(err) { ui.notifications.error(err.message || "That file couldn't be read."); }
    });
    card.querySelector("[data-setup=empty]").addEventListener("click", async () => {
      const ok = await DialogV2.confirm({ classes: ["cui-app", "cui-dialog"], window: { title: "Start an empty atlas" }, rejectClose: false,
        content: "<p>Start with no regions, pins or roads? If you have the starting map file or a backup, load it instead.</p>" });
      if ( ok ) await adopt(pickGM({ options: { fogUnknown: true } }));
    });
  }

  _onClose(options) {
    this.review?.close();
    this.viewer?.destroy();
    this.viewer = null;
    super._onClose?.(options);
  }
}

/* ---------- coastline auto-trace for a map that exists (GM) ---------- */

function traceCoastlines() {
  const id = viewMapId();
  const m = worldMaps().find(x => x.id === id);
  if ( !m ) return;
  CoastTracer.open({
    map: { imageUrl: foundry.utils.getRoute(m.image.path), width: m.image.width, height: m.image.height, mpp: m.milesPerPixel, name: m.name },
    onAccept: async land => {
      const choice = await DialogV2.wait({ classes: ["cui-app", "cui-dialog"], window: { title: "Replace the coastlines", icon: "fa-solid fa-water" }, rejectClose: false,
        content: `<p>Replace ${esc(m.name)}'s ${(m.land ?? []).length} coastlines with the ${land.length} just traced?</p>
          <p>Regions, pins, roads and drawings stay as they are. The old coastlines can only come back from a backup.</p>`,
        buttons: [
          { action: "backup", label: "Save a backup, then replace", icon: "fa-solid fa-download", default: true },
          { action: "replace", label: "Replace", icon: "fa-solid fa-check" },
          { action: "cancel", label: "Cancel" }
        ] });
      if ( choice !== "backup" && choice !== "replace" ) return;
      if ( choice === "backup" ) foundry.utils.saveDataToFile(JSON.stringify({ ...currentData(id), landEdited: true }, null, 1), "application/json", backupName());
      await setRegistry({ list: worldMaps().map(x => (x.id === id ? { ...x, land } : x)) });
      ui.notifications.info(`${m.name} has ${land.length} new coastlines. Edit coastlines in the More menu fixes single points.`);
    }
  });
}

/* ---------- suggested regions, drawn by Claude Code (GM) ---------- */

async function exportRegions() {
  const id = viewMapId();
  const m = worldMaps().find(x => x.id === id);
  if ( !m ) return;
  const app = CampaignAtlas.instance;
  const data = app?.viewer ? { ...currentData(id), ...pickGM(app.viewer.getData()) } : currentData(id);
  try {
    ui.notifications.info("Writing the map for region drawing…");
    const dir = await exportForRegions(m, data);
    await DialogV2.prompt({ classes: ["cui-app", "cui-dialog"], window: { title: "Exported for region drawing", icon: "fa-solid fa-wand-magic-sparkles" }, rejectClose: false,
      content: `<p>${esc(m.name)} is saved for Claude Code in your Foundry data folder:</p><p><code>Data/${esc(dir)}</code></p>
        <p>In Claude Code, ask: <b>"Draw the regions for the Atlas map ${esc(m.name)} in world ${esc(game.world.id)}."</b>
        You can add what you want: how many regions, names you have in mind, which parts to leave alone.</p>
        <p>When Claude says it's done, choose <b>Import suggested regions</b> in the More menu.</p>`,
      ok: { label: "OK" } });
  } catch(err) {
    console.error(`${MODULE_ID} | export`, err);
    ui.notifications.error(`The export failed: ${err.message}`);
  }
}

/** The middle of a region's largest part, for its name. */
function labelPoint(polys) {
  let best = null, bestA = -1;
  for ( const p of polys ) {
    let a = 0, cx = 0, cy = 0;
    for ( let i = 0; i < p.length; i++ ) {
      const [x0, y0] = p[i], [x1, y1] = p[(i + 1) % p.length];
      const f = x0 * y1 - x1 * y0;
      a += f; cx += (x0 + x1) * f; cy += (y0 + y1) * f;
    }
    if ( Math.abs(a) > bestA && a ) { bestA = Math.abs(a); best = [Math.round(cx / (3 * a)), Math.round(cy / (3 * a))]; }
  }
  if ( best && polys.some(p => Viewer().pointInPolygon(best, p)) ) return best;
  // A crescent's centroid can fall outside it: use its first point's neighbourhood instead.
  const p = polys[0];
  return [Math.round((p[0][0] + p[Math.floor(p.length / 2)][0]) / 2), Math.round((p[0][1] + p[Math.floor(p.length / 2)][1]) / 2)];
}

async function importRegions() {
  const app = CampaignAtlas.instance;
  const id = viewMapId();
  if ( !app?.viewer || !id ) return;
  let sugg;
  try { sugg = await loadSuggestions(id); }
  catch(err) { return ui.notifications.warn(err.message); }
  if ( !sugg.regions.length && !sugg.terrain.length ) return ui.notifications.info("The suggestions file has nothing in it.");
  app.review?.close();
  app.review = new RegionReview({
    root: app.element.querySelector(".ca-root"),
    viewer: app.viewer,
    data: () => ({ ...currentData(id), ...pickGM(app.viewer.getData()) }),
    addRegions: (zones, terrain) => gmMutate(d => {
      for ( const s of zones ) d.zones.push({ id: foundry.utils.randomID(), name: s.name, tier: s.tier, levels: s.levels, blight: 0, factionId: "", clock: "",
        discovered: false, color: s.color, biomes: s.biomes ?? "", description: s.description, rumor: "", notes: "", label: labelPoint(s.polygons), polygons: s.polygons });
      for ( const t of terrain ) d.terrain.push({ id: foundry.utils.randomID(), name: t.name, type: t.type, points: t.points });
    }, id),
    onClose: () => { if ( app.review ) app.review = null; }
  }, sugg);
}

/* ---------- the campaign features window (GM) ---------- */

async function openFeatures() {
  if ( !game.user.isGM ) return;
  const f = features();
  const presetOpts = Object.entries(FEATURE_PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.label)}</option>`).join("");
  const content = `<div class="ca-features">
    <p class="hint">Switch the Atlas's campaign-specific parts on or off and name them. Campaign Hearth, Professions, Ledger and Homebrew follow these.</p>
    <fieldset><legend>A spreading threat${hreThreat() ? " (a house rule: House Rules shows the same switch)" : ""}</legend>
      <label class="ca-f-check"><input type="checkbox" name="bOn" ${f.blight.on ? "checked" : ""}> On: each region has a level from 0 to 5 that can spread (shown on the map, tied to ledger clocks)</label>
      <div class="ca-f-grid">
        <label>Name <input type="text" name="bName" value="${esc(f.blight.name)}" placeholder="Corruption"></label>
        <label>Describes things it touched <input type="text" name="bAdj" value="${esc(f.blight.adjective)}" placeholder="Corrupted"></label>
        <label>Fill from <select name="preset"><option value="">Choose…</option>${presetOpts}</select></label>
      </div>
      <p class="hint">The six levels, from none to the worst:</p>
      <div class="ca-f-levels">${f.blight.names.map((n, i) => `<label><span>${i}</span><input type="text" name="lv${i}" value="${esc(n)}"></label>`).join("")}</div>
    </fieldset>
    <fieldset><legend>Other parts</legend>
      <label class="ca-f-check"><input type="checkbox" name="war" ${f.warTable ? "checked" : ""}> The war table: who holds each region (players see it only if you allow it in the More menu)</label>
      <label class="ca-f-check"><input type="checkbox" name="tiers" ${f.tiers ? "checked" : ""}> Tier and level fields on regions (danger and level ranges, GM only)</label>
    </fieldset></div>`;
  const out = await DialogV2.prompt({ classes: ["cui-app", "cui-dialog"], window: { title: "Campaign features", icon: "fa-solid fa-sliders" }, position: { width: 560 }, content, rejectClose: false,
    render: (ev, dialog) => {
      const el = dialog.element ?? ev?.target?.element;
      el?.querySelector("[name=preset]")?.addEventListener("change", e => {
        const p = FEATURE_PRESETS[e.target.value];
        if ( !p ) return;
        el.querySelector("[name=bName]").value = p.name;
        el.querySelector("[name=bAdj]").value = p.adjective;
        p.names.forEach((n, i) => { el.querySelector(`[name=lv${i}]`).value = n; });
      });
    },
    ok: { label: "Save", callback: (ev, button) => {
      const e = button.form.elements;
      return { blight: { on: e.bOn.checked, name: e.bName.value.trim() || "Corruption", adjective: e.bAdj.value.trim() || "Corrupted",
        names: CORRUPTION_NAMES.map((d, i) => e[`lv${i}`].value.trim() || d) }, warTable: e.war.checked, tiers: e.tiers.checked };
    } } });
  if ( !out ) return;
  // Turning the threat off clears every region's level, on every map (after asking).
  if ( f.blight.on && !out.blight.on ) {
    const tied = mapIds().flatMap(id => savedMap(id).zones ?? []).filter(z => Number(z.blight) > 0);
    if ( tied.length ) {
      const ok = await DialogV2.confirm({ classes: ["cui-app", "cui-dialog"], window: { title: `Turn off ${f.blight.name.toLowerCase()}` }, rejectClose: false,
        content: `<p>${tied.length} region${tied.length === 1 ? " has" : "s have"} a ${esc(f.blight.name.toLowerCase())} level. Turning it off sets every region back to 0, on every map. This can't be undone (a backup from the More menu keeps a copy).</p>` });
      if ( !ok ) return;
      for ( const id of mapIds() ) await gmMutate(d => { let n = 0; for ( const z of d.zones ) if ( Number(z.blight) > 0 ) { z.blight = 0; n++; } return n ? undefined : false; }, id);
    }
  }
  // The threat is a house rule when House Rules is there; the Atlas keeps the rest (and its own copy as a fallback).
  if ( hreThreat() ) await game.modules.get("house-rules-engine").api.setThreat({ enabled: out.blight.on,
    params: { name: out.blight.name, adjective: out.blight.adjective, levels: out.blight.names.join(", ") } });
  await game.settings.set(MODULE_ID, "features", out);
  ui.notifications.info("Campaign features saved.");
}

/** Configure Settings opens the same window. */
class FeaturesMenu extends ApplicationV2 {
  static DEFAULT_OPTIONS = { id: "campaign-atlas-features-menu", window: { title: "Campaign features" } };
  async render() { openFeatures(); return this; }
}

/** 0.14: a world from before campaign features keeps what it had (the WoW world: blight, war table and tiers on). */
async function settleFeatures() {
  if ( !isLeadGM() || Object.keys(game.settings.get(MODULE_ID, "features") ?? {}).length ) return;
  const used = mapIds().some(id => (savedMap(id).zones ?? []).length);
  // Saved either way, so a new world that draws regions later isn't mistaken for an old one.
  await game.settings.set(MODULE_ID, "features", used
    ? { blight: { on: true, name: "Blight", adjective: "Blighted", names: [...BLIGHT_NAMES] }, warTable: true, tiers: true }
    : foundry.utils.deepClone(NEW_WORLD_FEATURES));
}

/* ---------- the map picker (GM) ---------- */

/** Save a map from the wizard, give it empty content, and show it to this GM. */
async function createMap(entry) {
  const list = worldMaps();
  await game.settings.set(MODULE_ID, "mapContent", { ...(game.settings.get(MODULE_ID, "mapContent") ?? {}),
    [entry.id]: pickGM({ options: { fogUnknown: true } }) });
  await setRegistry({ list: [...list, entry], party: list.length ? partyMapId() : entry.id });
  await game.settings.set(MODULE_ID, "viewMap", entry.id);
  CampaignAtlas.open();
  CampaignAtlas.refresh({ force: true });
  ui.notifications.info(`Made the map "${entry.name}".${list.length ? " The party is still on its own map; move it in Maps." : ""}`);
}
const openWizard = () => NewMapWizard.open(createMap);

async function pickMap() {
  const list = worldMaps();
  const view = viewMapId(), party = partyMapId();
  const rows = list.map(m => `<tr data-id="${esc(m.id)}">
      <td><input type="radio" name="view" value="${esc(m.id)}" ${m.id === view ? "checked" : ""} data-tooltip="View this map"></td>
      <td><input type="text" name="name-${esc(m.id)}" value="${esc(m.name)}"></td>
      <td><input type="radio" name="party" value="${esc(m.id)}" ${m.id === party ? "checked" : ""} data-tooltip="The party is on this map"></td>
      <td>${list.length > 1 ? `<input type="checkbox" name="del-${esc(m.id)}" data-tooltip="Remove this map">` : ""}</td></tr>`).join("");
  const content = `<div class="ca-maps">
    <table><thead><tr><th>View</th><th>Name</th><th>Party</th><th>Remove</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="hint">Players always see the party's map. Hearth, Homebrew and Professions use the party's map too.</p>
    </div>`;
  const out = await DialogV2.wait({ classes: ["cui-app", "cui-dialog"], window: { title: "Maps", icon: "fa-solid fa-layer-group" }, content, rejectClose: false,
    buttons: [
      { action: "save", label: "Save", icon: "fa-solid fa-check", default: true, callback: (ev, button) => {
        const f = button.form.elements;
        return { view: f.view?.value, party: f.party?.value,
          names: Object.fromEntries(list.map(m => [m.id, String(f[`name-${m.id}`]?.value ?? "").trim() || m.name])),
          remove: list.filter(m => f[`del-${m.id}`]?.checked).map(m => m.id) };
      } },
      { action: "new", label: "New map…", icon: "fa-solid fa-plus", callback: () => "new" }
    ] });
  if ( out === "new" ) return openWizard();
  if ( !out || typeof out !== "object" ) return;
  let remove = out.remove.filter(id => id !== out.party);
  if ( out.remove.includes(out.party) ) ui.notifications.warn("The party's map can't be removed. Choose another party map first.");
  if ( remove.length ) {
    const names = remove.map(id => esc(out.names[id])).join(", ");
    const ok = await DialogV2.confirm({ classes: ["cui-app", "cui-dialog"], window: { title: "Remove maps" }, rejectClose: false,
      content: `<p>Remove ${names}, with every region, pin, road and drawing on it? This can't be undone (save a backup from the More menu first if you may want it).</p>` });
    if ( !ok ) remove = [];
  }
  const gone = new Set(remove);
  if ( gone.size ) {
    const content = { ...(game.settings.get(MODULE_ID, "mapContent") ?? {}) };
    for ( const id of gone ) delete content[id];
    await game.settings.set(MODULE_ID, "mapContent", content);
    await game.settings.set(MODULE_ID, "sketches", sketches().filter(sk => !gone.has(sk.mapId)));
  }
  await setRegistry({ list: list.filter(m => !gone.has(m.id)).map(m => ({ ...m, name: out.names[m.id] })), party: out.party });
  if ( out.view && !gone.has(out.view) ) await game.settings.set(MODULE_ID, "viewMap", out.view);
  CampaignAtlas.refresh({ force: true });
}

/* The shared UI kit (styles/ui-kit.css): any window or dialog with the class "cui-app" gets the kit's frame and root
   on its content, so the player's look (the --ui-* tokens) and the kit's buttons, fields and text apply inside it. */
if ( !globalThis.__cuiFrameHook ) {
  globalThis.__cuiFrameHook = true;
  Hooks.on("renderApplicationV2", (app, element) => {
    const el = element instanceof HTMLElement ? element : app.element;
    if ( !el?.classList?.contains("cui-app") ) return;
    el.querySelector(":scope > .window-content")?.classList.add("cui", "cui-window");
  });
}

Hooks.once("init", () => {
  // The map: regions, pins, roads, options and the party. Every client receives it; players are shown only what is revealed.
  // Drawings on the map: [{ id, userId, color, points: [[x, y]], ts }]. Kept between sessions until erased.
  game.settings.register(MODULE_ID, "sketches", { scope: "world", config: false, type: Array, default: [],
    onChange: () => CampaignAtlas.instance?.viewer?.refreshSketch?.() });
  game.settings.register(MODULE_ID, "map", { scope: "world", config: false, type: Object, default: {},
    onChange: () => { CampaignAtlas.refresh(); syncRegionRumors(); } });
  // 0.14: campaign features. See "campaign features" near the top.
  game.settings.register(MODULE_ID, "features", { scope: "world", config: false, type: Object, default: {},
    onChange: () => { applyFeatures(); CampaignAtlas.refresh({ force: true }); Hooks.callAll(`${MODULE_ID}.features`, game.modules.get(MODULE_ID).api.features()); } });
  game.settings.registerMenu(MODULE_ID, "featuresMenu", { name: "Campaign features", label: "Campaign features", icon: "fa-solid fa-sliders",
    hint: "Switch the spreading threat (corruption, or your own name for it) on or off and name it and its levels; the war table; tier and level fields.", type: FeaturesMenu, restricted: true });
  // 0.10: several maps, kept in the world. See "several maps" near the top.
  game.settings.register(MODULE_ID, "maps", { scope: "world", config: false, type: Object, default: {},
    onChange: () => { CampaignAtlas.instance?.renderMapButton(); CampaignAtlas.refresh({ force: true }); } });
  game.settings.register(MODULE_ID, "mapContent", { scope: "world", config: false, type: Object, default: {},
    onChange: () => { CampaignAtlas.refresh(); syncRegionRumors(); } });
  game.settings.register(MODULE_ID, "viewMap", { scope: "client", config: false, type: String, default: "",
    onChange: () => CampaignAtlas.refresh({ force: true }) });
  // Old stores, kept registered only so they can be emptied: 0.1 to 0.3 edits, and 0.4's published player copy.
  game.settings.register(MODULE_ID, "atlas", { scope: "world", config: false, type: Object, default: {} });
  game.settings.register(MODULE_ID, "public", { scope: "world", config: false, type: Object, default: {} });
  game.settings.register(MODULE_ID, "weather", { scope: "world", config: false, type: Object, default: {}, onChange: () => CampaignAtlas.instance?.viewer?.refreshWeather() });
  game.settings.register(MODULE_ID, "journey", { scope: "world", config: false, type: Object, default: {} });
  game.settings.register(MODULE_ID, "dawnWeather", { name: "Weather at dawn", hint: "Each Dawn rolls today's weather on the season's 2d6 table (RollTables folder \"Weather\"). Ask a player: a chat card asks the next connected player in turn to roll 2d6.",
    scope: "world", config: true, type: String, default: "roll", choices: { roll: "The GM's client rolls it", ask: "Ask a player in turn", off: "Don't roll" } });
  game.settings.register(MODULE_ID, "weatherTurn", { scope: "world", config: false, type: Number, default: 0 });
  game.modules.get(MODULE_ID).api = {
    /** Open the atlas window. */
    open: () => CampaignAtlas.open(),
    /** The map data: all of it for a GM, only what players may see for a player. */
    data: () => {
      const d = currentData(partyMapId());
      return d && !game.user.isGM ? Viewer().playerData(d, isMet) : d;
    },
    /** Has a GM set the map up in this world? */
    hasMap: () => hasMap(partyMapId()),
    /**
     * The world's campaign features: { blight: { on, name, adjective, names[6], noun }, warTable, tiers }. Other modules
     * use the name and level names and hide their blight parts when it's off. Hook "campaign-atlas.features" fires on change.
     */
    features: () => { const f = features(); return { ...f, blight: { ...f.blight, noun: f.blight.name.toLowerCase() } }; },
    openFeatures: () => openFeatures(),
    /** The maps in this world: [{ id, name, party }] (empty while the world still uses a module's map). */
    maps: () => worldMaps().map(m => ({ id: m.id, name: m.name, party: m.id === partyMapId() })),
    /** The map the party is on (its id), or null. */
    partyMap: partyMapId,
    /** Reveal or hide a zone for players (GM). */
    setDiscovered: async (zoneId, discovered = true) => {
      if ( !game.user.isGM || !hasMap(partyMapId()) ) return false;
      const d = currentData(partyMapId());
      const z = d?.zones.find(x => x.id === zoneId);
      if ( !z ) return false;
      z.discovered = !!discovered;
      if ( discovered && !z.revealedOn ) { const t = today(); if ( t ) z.revealedOn = t; }
      await save(pickGM(d), partyMapId());
      return true;
    },
    reload: async () => { await loadBase(); CampaignAtlas.refresh(); },
    /** The region a point is in, from the full map: { id, name, discovered, tier, blight } or null. Players get a hidden region's name as "". */
    zoneAt: (x, y) => zoneInfo(currentData(partyMapId()), [x, y]),
    /** A region's tier as a number (the first number of "2-3"), or null. */
    zoneTier: id => {
      const z = currentData(partyMapId())?.zones.find(x => x.id === id);
      return z ? (parseInt(String(z.tier ?? ""), 10) || null) : null;
    },
    /** A region's blight level 0-5 (0 when it has none or doesn't exist). Campaign Professions rolls ripe finds against it. */
    zoneBlight: id => {
      if ( !blightOn() ) return 0;
      const z = currentData(partyMapId())?.zones.find(x => x.id === id);
      return z ? Math.max(0, Math.min(5, Number(z.blight) || 0)) : 0;
    },
    /** The region the party marker is in (see zoneAt), or null without a party marker. */
    partyZone: () => {
      const d = currentData(partyMapId());
      return d?.party ? zoneInfo(d, [d.party.x, d.party.y]) : null;
    },
    /** Link a region to a journal, scene or actor (GM). Campaign Homebrew links its Zone Codex journals this way. */
    linkZone: (zoneId, uuid, name = "") => gmMutate(d => {
      const z = d.zones.find(x => x.id === zoneId);
      if ( !z ) return false;
      z.link = uuid;
      z.linkName = name || fromUuidSync(uuid)?.name || "";
    }).then(r => !!r),
    /** Show or hide a pin for players (GM). */
    setPinDiscovered: (pinId, discovered = true) => gmMutate(d => {
      const p = d.pins.find(x => x.id === pinId);
      if ( !p ) return false;
      p.discovered = !!discovered;
    }).then(r => !!r),
    /** Reveal one hidden gathering node in a region (a Prospector's Map). GM. Returns { id, name } or null. */
    revealNode: async (zoneId, profession = null) => {
      if ( !game.user.isGM ) return null;
      const d = currentData(partyMapId());
      const hidden = (d?.pins ?? []).filter(p => p.type === "node" && !p.discovered && !p.gmOnly && zoneInfo(d, [p.x, p.y])?.id === zoneId
        && (!profession || (p.nodeProf ?? "herbalism") === profession));
      const pick = hidden[Math.floor(Math.random() * hidden.length)];
      if ( !pick ) return null;
      await gmMutate(dd => { const p = dd.pins.find(x => x.id === pick.id); if ( p ) p.discovered = true; });
      return { id: pick.id, name: pick.name, profession: pick.nodeProf ?? "herbalism" };
    },
    /** Ping a spot for everyone with the atlas open. */
    ping: (x, y, { center = false } = {}) => { sendPing({ x, y, center }); CampaignAtlas.instance?.viewer?.ping(x, y, { color: userColor(game.user), label: game.user.name, center }); },
    /** Today's weather and season: { season, text, date }. rollWeather() rolls the 2d6 table (GM). */
    weather: weatherNow,
    rollWeather,
    /** Ask a player to roll the weather (GM): a whispered chat card with a 2d6 button. weatherTables() makes the four season tables. */
    requestWeatherRoll,
    askPlayerForWeather,
    weatherTables: ensureWeatherTables,
    season: seasonNow,
    /** Days the last recorded journey spent in a region. */
    journeyDays,
    /**
     * Stamp the party's trail for a new session (GM), as the map's "Start a new session" does: "Previously on" then
     * replays the moves since the stamp before it. Campaign Hearth calls it from Begin session. Returns true if stamped.
     */
    stampSession: ({ n = null, date = null } = {}) => gmMutate(d => {
      if ( !d.party ) return false;
      const list = (d.sessions ?? []).filter(s => n === null || s.n !== n);
      d.sessions = [...list, { n: n ?? list.length + 1, at: (d.party.trail ?? []).length, date: date ?? today(), ts: Date.now() }].sort((a, b) => a.n - b.n);
    }).then(r => !!r),
    /** Gathering-node pins: [{ id, name, profession, recovery, zoneId, discovered }]. Players get only revealed ones. */
    nodes: () => {
      const d = currentData(partyMapId());
      if ( !d ) return [];
      return d.pins.filter(p => p.type === "node" && (game.user.isGM || (p.discovered && !p.gmOnly))).map(p => ({
        id: p.id, name: p.name, profession: p.nodeProf ?? "herbalism", recovery: Math.max(1, Number(p.recovery) || 7),
        zoneId: zoneInfo(d, [p.x, p.y])?.id ?? "", discovered: !!p.discovered && !p.gmOnly }));
    }
  };
});

Hooks.once("ready", async () => {
  game.socket.on(SOCKET, msg => {
    if ( !msg?.type ) return;
    if ( msg.type === "ping" ) return receivePing(msg);
    if ( msg.type === "openJournal" && msg.userId === game.user.id ) return fromUuid(msg.uuid).then(doc => doc?.sheet?.render({ force: true }));
    if ( !game.user.isGM || !isLeadGM() ) return;
    if ( msg.type === "notePin" ) return createNotePin(msg);
    if ( msg.type === "noteRemove" ) return removeNotePin(msg);
    if ( msg.type === "sketchAdd" ) return sketchAdd(msg);
    if ( msg.type === "sketchRemove" ) return sketchRemove(msg);
  });
  await loadBase();
  applyFeatures();
  threatWasOn = features().blight.on;
  if ( game.user.isGM ) await settleFeatures().catch(err => console.warn("Campaign Atlas | features", err));
  if ( game.user.isGM ) syncRegionRumors();
  if ( game.user.isGM ) await updateWeatherTables().catch(err => console.warn("Campaign Atlas | weather table update", err));
  if ( !game.user.isGM || usingWorldMaps() || !base ) return;
  if ( !hasMap() ) {
    // 0.4 kept the map in this browser. Move it into the world once.
    const old = oldBrowserMap();
    if ( !old ) return;
    await adopt(old);
    ui.notifications.info("Campaign Atlas moved your GM map from this browser into the world. Players still see only what you reveal.");
  }
  await tidyOldSettings();
  // 0.10: the module's map becomes the world's own first map.
  try {
    if ( await moveToWorld() ) ui.notifications.info("Campaign Atlas copied the map into this world. It no longer needs Campaign Homebrew's file; regions, pins and drawings are as they were.");
  } catch(err) {
    console.error(`${MODULE_ID} | Couldn't move the map into the world`, err);
    ui.notifications.warn(`Campaign Atlas couldn't copy the map into this world yet: ${err.message}. It keeps using the module's map.`);
  }
});

// When the ledger changes (a faction marked met, a renamed faction), redraw: players may now be told who holds a region.
const onLedgerSetting = setting => {
  if ( String(setting?.key ?? "").startsWith(`${LEDGER}.`) ) CampaignAtlas.refresh({ force: true });
};
Hooks.on(`${LEDGER}.clockFilled`, clock => { onClockFilled(clock); });
// A new day, a new sky: the ledger's Dawn rolls the weather.
Hooks.on(`${LEDGER}.dawn`, () => { if ( game.user.isGM && isLeadGM() ) dawnWeather(); });
// The season can change with the date even when the weather doesn't.
Hooks.on("updateWorldTime", () => CampaignAtlas.instance?.viewer?.refreshWeather());
Hooks.on("updateSetting", onLedgerSetting);
Hooks.on("createSetting", onLedgerSetting);

Hooks.on("getSceneControlButtons", controls => {
  const tool = { name: MODULE_ID, title: "Campaign Atlas", icon: "fa-solid fa-map-location-dot", button: true, visible: true,
    onChange: () => CampaignAtlas.open() };
  if ( !Array.isArray(controls) ) {
    const tokens = controls.tokens ?? controls.token;
    if ( !tokens ) return;
    tokens.tools ??= {};
    tool.order = Object.keys(tokens.tools).length;
    tokens.tools[MODULE_ID] = tool;
    return;
  }
  controls.find(c => c.name === "token")?.tools.push({ ...tool, onClick: () => CampaignAtlas.open() });
});

// House Rules' spreading threat changed (from its own window or ours): redraw, and tell the modules that follow the Atlas.
let threatWasOn = null;
Hooks.on("house-rules-engine.threat", async t => {
  // Switched off in House Rules' window: offer to clear the regions' levels too (our own window already asked).
  const was = threatWasOn;
  threatWasOn = !!t?.on;
  if ( was && !t?.on && isLeadGM() ) {
    const tied = mapIds().flatMap(id => savedMap(id).zones ?? []).filter(z => Number(z.blight) > 0);
    if ( tied.length && await DialogV2.confirm({ classes: ["cui-app", "cui-dialog"], window: { title: `${t.name} switched off` }, rejectClose: false,
      content: `<p>${tied.length} region${tied.length === 1 ? " has" : "s have"} a ${esc(t.noun)} level. Set every region back to 0 too? (No keeps the levels, ignored while it's off.)</p>` }) ) {
      for ( const id of mapIds() ) await gmMutate(d => { let n = 0; for ( const z of d.zones ) if ( Number(z.blight) > 0 ) { z.blight = 0; n++; } return n ? undefined : false; }, id);
    }
  }
  applyFeatures();
  CampaignAtlas.refresh({ force: true });
  Hooks.callAll(`${MODULE_ID}.features`, game.modules.get(MODULE_ID).api.features());
});
