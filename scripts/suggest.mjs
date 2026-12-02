/**
 * Campaign Atlas: suggested regions (GM). Design: "Campaign Atlas - Generic Design.md", step 4.
 *
 * Export for region drawing   writes worlds/<world>/atlas/suggest/<map id>/map.json (image size, coastlines, the regions
 *                             already drawn) and preview.png (the image with coastlines, regions and a 200-pixel grid)
 * Claude Code                 (skill: .claude/skills/atlas-regions) reads them, writes seeds.json, runs
 *                             campaign-atlas/tools/atlas-regions.mjs, which writes suggested-regions.json
 * Import suggested regions    reads suggested-regions.json and opens the review on the map: suggestions dashed, a list
 *                             on the left; Accept, Rename, Merge with another, Delete; terrain areas the same way;
 *                             Accept all. Accepted regions take only land no region claims (the map's own rule).
 */
const esc = s => foundry.utils.escapeHTML(String(s ?? ""));
const PALETTE = ["#d9a53a", "#3f8f8a", "#c0563a", "#6f9a3c", "#8a4f93", "#7d8fb3", "#b5762a", "#4a7fb5", "#a8475f", "#9c8a3a"];
const TERRAIN_COLORS = { mountains: "#8a7258", forest: "#3f6b3a", swamp: "#56603a", badlands: "#a0603a" };
const TERRAIN_LABELS = { mountains: "Mountains", forest: "Forest", swamp: "Swamp or marsh", badlands: "Badlands or desert" };
const pathOf = polys => polys.map(p => `M${p.map(q => `${q[0]},${q[1]}`).join("L")}Z`).join("");

export const suggestDir = mapId => `worlds/${game.world.id}/atlas/suggest/${mapId}`;

async function ensureDir(dir) {
  const FP = foundry.applications.apps.FilePicker.implementation;
  const parts = dir.split("/");
  for ( let i = 2; i <= parts.length; i++ ) { try { await FP.createDirectory("data", parts.slice(0, i).join("/")); } catch { /* exists */ } }
}
async function upload(dir, name, blob) {
  const FP = foundry.applications.apps.FilePicker.implementation;
  const res = await FP.upload("data", dir, new File([blob], name, { type: blob.type }), {}, { notify: false });
  if ( !res?.path ) throw new Error(`${name} couldn't be written`);
  return res.path;
}

/** The image with coastlines, regions and a grid, at most 1600 pixels across: what Claude looks at. */
async function previewPng(map, data) {
  const img = new Image();
  img.src = foundry.utils.getRoute(map.image.path);
  await img.decode();
  const k = Math.min(1, 1600 / Math.max(map.image.width, map.image.height));
  const c = document.createElement("canvas");
  c.width = Math.round(map.image.width * k);
  c.height = Math.round(map.image.height * k);
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0, c.width, c.height);
  x.scale(k, k);
  const lw = 1 / k;
  // Grid every 200 image pixels, labelled in image pixels.
  x.strokeStyle = "rgba(255,255,255,0.35)";
  x.lineWidth = lw;
  x.font = `${11 / k}px sans-serif`;
  x.fillStyle = "rgba(255,255,255,0.85)";
  for ( let gx = 200; gx < map.image.width; gx += 200 ) { x.beginPath(); x.moveTo(gx, 0); x.lineTo(gx, map.image.height); x.stroke(); x.fillText(String(gx), gx + 3 / k, 12 / k); }
  for ( let gy = 200; gy < map.image.height; gy += 200 ) { x.beginPath(); x.moveTo(0, gy); x.lineTo(map.image.width, gy); x.stroke(); x.fillText(String(gy), 3 / k, gy - 3 / k); }
  // Coastlines.
  x.strokeStyle = "#ff3b2f";
  x.lineWidth = 1.5 / k;
  x.stroke(new Path2D(pathOf(data.land ?? [])));
  // Regions already drawn: filled grey, named.
  x.font = `bold ${13 / k}px sans-serif`;
  for ( const z of data.zones ?? [] ) {
    const p = new Path2D(pathOf(z.polygons));
    x.fillStyle = "rgba(40,40,40,0.45)"; x.fill(p);
    x.strokeStyle = "#111"; x.lineWidth = 2 / k; x.stroke(p);
    if ( z.label ) { x.fillStyle = "#fff"; x.fillText(z.name, z.label[0], z.label[1]); }
  }
  return new Promise(r => c.toBlob(r, "image/png"));
}

/** Write the export for Claude Code. Returns the folder. */
export async function exportForRegions(mapEntry, data) {
  const dir = suggestDir(mapEntry.id);
  await ensureDir(dir);
  const out = {
    schema: "atlas-export-1",
    note: "Campaign Atlas export for region drawing. Coordinates are image pixels (0,0 top left). See .claude/skills/atlas-regions/SKILL.md.",
    world: game.world.id, mapId: mapEntry.id, name: mapEntry.name,
    image: { ...mapEntry.image }, milesPerPixel: mapEntry.milesPerPixel || 0,
    land: data.land ?? [],
    regions: (data.zones ?? []).map(z => ({ id: z.id, name: z.name, polygons: z.polygons, description: z.description ?? "" })),
    terrain: (data.terrain ?? []).map(t => ({ type: t.type, name: t.name, points: t.points })),
    preview: { file: "preview.png", scale: Math.min(1, 1600 / Math.max(mapEntry.image.width, mapEntry.image.height)), grid: 200 },
    exported: new Date().toISOString()
  };
  await upload(dir, "map.json", new Blob([JSON.stringify(out, null, 1)], { type: "application/json" }));
  await upload(dir, "preview.png", await previewPng(mapEntry, data));
  return dir;
}

/** Read Claude's suggestions for a map, or throw with a plain reason. */
export async function loadSuggestions(mapId) {
  const url = foundry.utils.getRoute(`${suggestDir(mapId)}/suggested-regions.json`);
  const res = await fetch(`${url}?t=${Date.now()}`, { cache: "no-store" });
  if ( !res.ok ) throw new Error("There are no suggested regions for this map yet. Export it, then ask Claude Code to draw its regions.");
  const json = await res.json();
  if ( json?.schema !== "atlas-regions-1" || !Array.isArray(json.regions) ) throw new Error("suggested-regions.json isn't in the format the Atlas reads.");
  const okPoly = p => Array.isArray(p) && p.length >= 3 && p.every(q => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1]));
  const regions = json.regions.filter(r => r?.name && Array.isArray(r.polygons) && r.polygons.some(okPoly)).map((r, i) => ({
    key: `r${i}`, kind: "region", name: String(r.name).slice(0, 80), polygons: r.polygons.filter(okPoly),
    color: /^#[0-9a-fA-F]{6}$/.test(r.color ?? "") ? r.color : PALETTE[i % PALETTE.length],
    description: String(r.description ?? ""), tier: String(r.tier ?? ""), levels: String(r.levels ?? ""), biomes: String(r.biomes ?? ""), status: "pending" }));
  const terrain = (json.terrain ?? []).filter(t => okPoly(t?.points)).map((t, i) => ({
    key: `t${i}`, kind: "terrain", type: TERRAIN_COLORS[t.type] ? t.type : "mountains", name: String(t.name ?? ""), points: t.points, status: "pending" }));
  return { regions, terrain, made: json.made };
}

/* ---------- the review, on the map ---------- */

/**
 * @param host   { root (the Atlas window's .ca-root), viewer, data() (the map now), addRegions(zones, terrain) => Promise, onClose() }
 * @param sugg   from loadSuggestions
 */
export class RegionReview {
  constructor(host, sugg) {
    this.host = host;
    this.items = [...sugg.regions, ...sugg.terrain];
    this.sel = null;
    this.mergeFrom = null;
    const names = new Set((host.data().zones ?? []).map(z => z.name.toLowerCase()));
    for ( const it of this.items ) if ( it.kind === "region" && names.has(it.name.toLowerCase()) ) it.status = "exists";
    this._overlaps();
    this.panel = document.createElement("aside");
    this.panel.className = "ca-review-panel";
    host.root.appendChild(this.panel);
    this.panel.addEventListener("keydown", ev => ev.stopPropagation());
    this.panel.addEventListener("pointerdown", ev => ev.stopPropagation());
    this.layer = host.viewer.reviewLayer();
    this.layer.addEventListener("pointerdown", ev => {
      const key = ev.target.closest?.("[data-key]")?.dataset.key;
      if ( !key ) return;
      ev.stopPropagation();
      this._clickItem(key);
    });
    host.viewer.setLeftInset?.(300);
    this.render();
    const all = this.items.filter(i => i.status !== "deleted").flatMap(i => i.polygons ?? [i.points]);
    if ( all.length ) host.viewer.flyTo(all);
  }

  /** How much of each suggestion is land no region already claims (a sample grid). */
  _overlaps() {
    const V = globalThis.CampaignAtlasViewer;
    const d = this.host.data();
    for ( const it of this.items ) {
      if ( it.kind !== "region" ) continue;
      const xs = it.polygons.flat().map(p => p[0]), ys = it.polygons.flat().map(p => p[1]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const step = Math.max(2, Math.max(x1 - x0, y1 - y0) / 40);
      let land = 0, free = 0;
      const hits = new Map();
      for ( let y = y0 + step / 2; y < y1; y += step ) for ( let x = x0 + step / 2; x < x1; x += step ) {
        const pt = [x, y];
        if ( !it.polygons.some(p => V.pointInPolygon(pt, p)) || (d.land?.length && !V.onLand(pt, d.land)) ) continue;
        land++;
        const z = (d.zones ?? []).find(zz => zz.polygons.some(p => V.pointInPolygon(pt, p)));
        if ( z ) hits.set(z.name, (hits.get(z.name) ?? 0) + 1); else free++;
      }
      it.free = land ? free / land : 1;
      it.overlapWith = [...hits.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]);
      if ( land && free === 0 ) it.status = it.status === "pending" ? "covered" : it.status;
    }
  }

  get live() { return this.items.filter(i => i.status === "pending"); }

  render() {
    const regions = this.items.filter(i => i.kind === "region" && i.status !== "deleted" && i.status !== "accepted");
    const terrain = this.items.filter(i => i.kind === "terrain" && i.status !== "deleted" && i.status !== "accepted");
    const done = this.items.filter(i => i.status === "accepted").length;
    const row = it => {
      const on = this.sel === it.key;
      const sw = it.kind === "region" ? it.color : TERRAIN_COLORS[it.type];
      let warn = "";
      if ( it.status === "exists" ) warn = "A region with this name is already on the map.";
      else if ( it.status === "covered" ) warn = "All of its land is already in your regions.";
      else if ( it.kind === "region" && it.free < 0.6 ) warn = `Only ${Math.round(it.free * 100)}% is free land; the rest is in ${it.overlapWith.slice(0, 2).join(", ")}.`;
      const label = it.kind === "region" ? it.name : (it.name || TERRAIN_LABELS[it.type]);
      return `<li class="${on ? "on" : ""} ${it.status}" data-key="${it.key}">
        <div class="ca-rv-row" data-act="select"><i class="ca-rv-sw" style="background:${sw}"></i><span>${esc(label)}</span>${warn ? `<i class="fa-solid fa-triangle-exclamation" data-tooltip="${esc(warn)}"></i>` : ""}</div>
        ${on ? this._details(it, warn) : ""}</li>`;
    };
    this.panel.innerHTML = `<header><h3>Suggested regions</h3><button type="button" class="ca-rv-x" data-act="close" data-tooltip="Close the review">×</button></header>
      <p class="ca-rv-sub">Dashed on the map. Click one to look at it. Accepted regions take only land no region of yours claims, and start hidden from players.</p>
      ${this.mergeFrom ? `<p class="ca-rv-merge">Pick the suggestion to merge <b>${esc(this.items.find(i => i.key === this.mergeFrom)?.name)}</b> into (on the map or in the list). <button type="button" data-act="merge-cancel">Cancel</button></p>` : ""}
      <div class="ca-rv-lists">
        <h4>Regions (${regions.length})</h4><ul>${regions.map(row).join("") || `<li class="ca-rv-none">None left.</li>`}</ul>
        ${terrain.length ? `<h4>Terrain areas (${terrain.length})</h4><ul>${terrain.map(row).join("")}</ul>` : ""}
      </div>
      <footer><span class="ca-rv-sub">${done ? `${done} accepted.` : ""}</span>
        <button type="button" class="cui-btn ca-rv-btn primary" data-act="accept-all" ${this.live.length ? "" : "disabled"}>Accept all (${this.live.length})</button></footer>`;
    for ( const b of this.panel.querySelectorAll("[data-act]") ) b.addEventListener("click", ev => this._act(ev, b));
    const name = this.panel.querySelector("[data-f=name]");
    name?.addEventListener("change", () => { const it = this._item(); if ( it && name.value.trim() ) { it.name = name.value.trim(); if ( it.status === "exists" ) it.status = "pending"; this.render(); } });
    this.draw();
  }

  _details(it, warn) {
    if ( it.kind === "terrain" ) return `<div class="ca-rv-detail"><p class="ca-rv-sub">${esc(TERRAIN_LABELS[it.type])}: rough country for travel.</p>
      <div class="ca-rv-actions"><button type="button" class="cui-btn ca-rv-btn primary" data-act="accept">Accept</button><button type="button" class="cui-btn ca-rv-btn" data-act="delete">Delete</button></div></div>`;
    return `<div class="ca-rv-detail">
      <label class="ca-rv-field"><span>Name</span><input type="text" data-f="name" value="${esc(it.name)}"></label>
      ${it.description ? `<p class="ca-rv-desc">${esc(it.description)}</p>` : ""}
      ${it.tier || it.levels ? `<p class="ca-rv-sub">${[it.tier ? `Tier ${esc(it.tier)}` : "", it.levels ? `levels ${esc(it.levels)}` : ""].filter(Boolean).join(", ")}</p>` : ""}
      ${warn ? `<p class="ca-rv-warn">${esc(warn)}</p>` : ""}
      <div class="ca-rv-actions">
        <button type="button" class="cui-btn ca-rv-btn primary" data-act="accept">Accept</button>
        <button type="button" class="cui-btn ca-rv-btn" data-act="merge" data-tooltip="Join it to another suggestion (one region, both areas)">Merge…</button>
        <button type="button" class="cui-btn ca-rv-btn" data-act="delete">Delete</button></div></div>`;
  }

  _item(key = this.sel) { return this.items.find(i => i.key === key); }

  _clickItem(key) {
    if ( this.mergeFrom ) return this._merge(this.mergeFrom, key);
    this.sel = this.sel === key ? null : key;
    const it = this._item();
    if ( it ) this.host.viewer.flyTo(it.polygons ?? [it.points]);
    this.render();
  }

  async _act(ev, b) {
    ev.preventDefault();
    const act = b.dataset.act;
    const key = b.closest("[data-key]")?.dataset.key;
    if ( act === "close" ) return this.close();
    if ( act === "select" ) return this._clickItem(key);
    if ( act === "merge-cancel" ) { this.mergeFrom = null; return this.render(); }
    if ( act === "accept-all" ) return this._accept(this.live);
    const it = this._item(key);
    if ( !it ) return;
    if ( act === "delete" ) { it.status = "deleted"; this.sel = null; return this.render(); }
    if ( act === "merge" ) { this.mergeFrom = it.key; return this.render(); }
    if ( act === "accept" ) {
      if ( it.status === "exists" && !(await foundry.applications.api.DialogV2.confirm({ classes: ["cui-app", "cui-dialog"], window: { title: "Same name" }, rejectClose: false,
        content: `<p>There's already a region called ${esc(it.name)}. Add this one too?</p>` })) ) return;
      return this._accept([it]);
    }
  }

  _merge(fromKey, intoKey) {
    const from = this._item(fromKey), into = this._item(intoKey);
    this.mergeFrom = null;
    if ( !from || !into || from === into || into.kind !== "region" ) { ui.notifications.warn("Pick another suggested region."); return this.render(); }
    into.polygons = [...into.polygons, ...from.polygons];
    if ( from.description && !into.description.includes(from.description) ) into.description = [into.description, from.description].filter(Boolean).join(" ");
    from.status = "deleted";
    this.sel = into.key;
    ui.notifications.info(`${from.name} merged into ${into.name}.`);
    this.render();
  }

  async _accept(list) {
    if ( !list.length ) return;
    const zones = list.filter(i => i.kind === "region");
    const terrain = list.filter(i => i.kind === "terrain");
    await this.host.addRegions(zones, terrain);
    for ( const i of list ) i.status = "accepted";
    this.sel = null;
    ui.notifications.info(`Added ${[zones.length ? `${zones.length} region${zones.length === 1 ? "" : "s"}` : "", terrain.length ? `${terrain.length} terrain area${terrain.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ")} to the map.`);
    this.render();
    if ( !this.items.some(i => ["pending", "exists", "covered"].includes(i.status)) ) this.close();
  }

  draw() {
    const show = this.items.filter(i => !["deleted", "accepted"].includes(i.status));
    this.layer.innerHTML = show.map(it => {
      const c = it.kind === "region" ? it.color : TERRAIN_COLORS[it.type];
      const d = it.kind === "region" ? pathOf(it.polygons) : pathOf([it.points]);
      const on = this.sel === it.key;
      return `<path class="ca-rv-shape ${it.kind}${on ? " on" : ""}" data-key="${it.key}" d="${d}" style="--rc:${c}" vector-effect="non-scaling-stroke"/>`;
    }).join("");
  }

  close() {
    this.host.viewer.setLeftInset?.(0);
    this.layer.innerHTML = "";
    this.panel.remove();
    this.host.onClose?.();
  }
}
