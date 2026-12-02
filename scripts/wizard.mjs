/**
 * Campaign Atlas: the new-map wizard (GM). Design: "Campaign Atlas - Generic Design.md", step 2.
 *
 *   1. Image   drop a file, choose one from the computer (uploaded to worlds/<world>/atlas/maps) or from Foundry's files
 *   2. Name    what the map is called in the Maps list and the window title
 *   3. Scale   measure a known distance (click two points, type the miles), or type the miles across; or no scale
 *   4. Done    a summary, then Create
 *
 * The new map starts with the whole image as land (step 3 of the design, coastline auto-trace, will refine it) and no
 * regions, pins or roads. It opens for the GM only; the party stays on its map until moved in Maps.
 */
const { ApplicationV2 } = foundry.applications.api;
import { CoastTracer, coastPreview } from "./trace.mjs";
const esc = s => foundry.utils.escapeHTML(String(s ?? ""));
const DEFAULT_PACES = { road: 24, overland: 20, rough: 11 };
const STEPS = ["image", "name", "scale", "coast", "done"];
const STEP_TITLES = { image: "The map's image", name: "Its name", scale: "The scale", coast: "Coastlines", done: "Ready" };

const fmtMiles = m => (m >= 100 ? Math.round(m) : Math.round(m * 10) / 10).toLocaleString();
const titleFromFile = p => decodeURIComponent(String(p).split("/").pop().replace(/\.[^.]+$/, ""))
  .replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim().replace(/^./, c => c.toUpperCase());

function imageSize(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error("That image couldn't be loaded."));
    img.src = url;
  });
}

export class NewMapWizard extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "campaign-atlas-new-map",
    classes: ["campaign-atlas-wizard", "cui-app"],
    window: { title: "New map", icon: "fa-solid fa-map", resizable: true },
    position: { width: 760, height: 640 }
  };

  /** @param {{ create: (entry) => Promise<void> }} options.create saves the map (main.mjs). */
  constructor(options = {}) {
    super(options);
    this.create = options.create;
    this.step = 0;
    this.map = { path: "", width: 0, height: 0, name: "", mpp: 0, paces: { ...DEFAULT_PACES } };
    this.scaleMode = "measure";
    this.points = [];      // two [x, y] in image pixels
    this.miles = "";       // the measured line's length
    this.across = "";      // miles across the whole image
    this.busy = false;
    this.land = null;        // traced coastlines, or null for the whole image
    this.traceState = null;  // the tracer's settings, kept if the GM traces again
  }

  static open(create) {
    const app = new this({ create });
    app.render({ force: true });
    return app;
  }

  get stepId() { return STEPS[this.step]; }

  async _renderHTML() {
    const root = document.createElement("div");
    root.className = "campaign-atlas cui ca-wiz";
    root.innerHTML = `<ol class="ca-wiz-steps">${STEPS.map((s, i) => `<li class="${i === this.step ? "on" : i < this.step ? "done" : ""}">${i + 1}. ${STEP_TITLES[s]}</li>`).join("")}</ol>
      <div class="ca-wiz-body">${this[`_${this.stepId}`]()}</div>
      <div class="ca-wiz-foot">
        <span class="ca-wiz-msg"></span>
        ${this.step ? `<button type="button" class="cui-btn ca-wiz-btn" data-wiz="back">Back</button>` : ""}
        ${this.stepId === "done" ? `<button type="button" class="cui-btn ca-wiz-btn primary" data-wiz="create">Create the map</button>`
          : `<button type="button" class="cui-btn ca-wiz-btn primary" data-wiz="next">Next</button>`}
      </div>`;
    return root;
  }

  _replaceHTML(result, content) {
    content.replaceChildren(result);
    this._bind(result);
  }

  /* ---------- the steps ---------- */

  _image() {
    const m = this.map;
    return `<p>Pick the picture players will see: a continent, a city, a dungeon level. Large images (up to about 8000 pixels across) are fine.</p>
      <div class="ca-wiz-drop ${m.path ? "has" : ""}" data-wiz="drop">
        ${m.path ? `<img src="${esc(foundry.utils.getRoute(m.path))}" alt=""><span class="ca-wiz-sub">${esc(m.path.split("/").pop())}, ${m.width} × ${m.height} pixels</span>`
          : `<i class="fa-solid fa-image"></i><span>Drop an image here</span>`}
      </div>
      <div class="ca-wiz-row">
        <button type="button" class="cui-btn ca-wiz-btn" data-wiz="upload"><i class="fa-solid fa-upload"></i> From this computer</button>
        <button type="button" class="cui-btn ca-wiz-btn" data-wiz="browse"><i class="fa-solid fa-folder-open"></i> From Foundry's files</button>
        <input type="file" accept="image/*" hidden>
      </div>
      <p class="ca-wiz-sub">A file from this computer is copied into this world's folder (atlas/maps).</p>`;
  }

  _name() {
    return `<p>What is this map called? It shows in the Maps list and the window's title.</p>
      <label class="ca-wiz-field"><span>Name</span><input type="text" name="name" value="${esc(this.map.name)}" placeholder="e.g. The Northern Reaches, Port Varra, The Sunken Crypt"></label>`;
  }

  _scale() {
    const mode = this.scaleMode;
    const tab = (id, label) => `<button type="button" class="cui-chip ca-wiz-tab ${mode === id ? "on" : ""}" data-mode="${id}">${label}</button>`;
    let body = "";
    if ( mode === "measure" ) {
      const [a, b] = this.points;
      const len = a && b ? Math.hypot(b[0] - a[0], b[1] - a[1]) : 0;
      body = `<p>Click two points whose distance you know: the ends of a scale bar, or two towns. Click again to start over.</p>
        <div class="ca-wiz-measure"><div class="ca-wiz-frame">
          <img src="${esc(foundry.utils.getRoute(this.map.path))}" alt="" draggable="false">
          <svg viewBox="0 0 ${this.map.width} ${this.map.height}" preserveAspectRatio="none">
            ${a && b ? `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" vector-effect="non-scaling-stroke"/>` : ""}
          </svg>
          ${[a, b].filter(Boolean).map(p => `<i class="ca-wiz-dot" style="left:${(p[0] / this.map.width) * 100}%;top:${(p[1] / this.map.height) * 100}%"></i>`).join("")}
          </div></div>
        <label class="ca-wiz-field inline"><span>That line is</span><input type="number" name="miles" min="0" step="any" value="${esc(this.miles)}" ${len ? "" : "disabled"}><span>miles long</span></label>`;
    } else if ( mode === "across" ) {
      body = `<p>How many miles is the whole image from its left edge to its right edge?</p>
        <label class="ca-wiz-field inline"><span>The image is</span><input type="number" name="across" min="0" step="any" value="${esc(this.across)}"><span>miles across</span></label>`;
    } else {
      body = `<p>No scale: the map works as a picture with regions and pins, but measuring, travel days and the party's reach rings are off. You can set a scale later by making the map again.</p>`;
    }
    const p = this.map.paces;
    return `<div class="ca-wiz-tabs">${tab("measure", "Measure a known distance")}${tab("across", "Type the width")}${tab("none", "No scale")}</div>
      ${body}
      <p class="ca-wiz-scale"></p>
      ${mode !== "none" ? `<details class="ca-wiz-paces"><summary>Travel paces (miles a day)</summary>
        <div class="ca-wiz-row">
          <label class="ca-wiz-field inline"><span>Road</span><input type="number" name="pace-road" min="1" value="${p.road}"></label>
          <label class="ca-wiz-field inline"><span>Overland</span><input type="number" name="pace-overland" min="1" value="${p.overland}"></label>
          <label class="ca-wiz-field inline"><span>Rough country</span><input type="number" name="pace-rough" min="1" value="${p.rough}"></label>
        </div></details>` : ""}`;
  }

  _coast() {
    const m = { ...this.map, imageUrl: foundry.utils.getRoute(this.map.path) };
    if ( this.land ) return `<p>The traced coastlines (${this.land.length} of them). Fix single points later with <b>Edit coastlines</b> in the More menu.</p>
      ${coastPreview(m, this.land)}
      <div class="ca-wiz-row"><button type="button" class="cui-btn ca-wiz-btn" data-wiz="trace"><i class="fa-solid fa-water"></i> Trace again…</button>
      <button type="button" class="cui-btn ca-wiz-btn" data-wiz="whole">Use the whole image as land</button></div>`;
    return `<p>Where is the land? Trace the coastlines from the image's colours: click the sea, set the strength and watch the preview.</p>
      <p class="ca-wiz-sub">Or skip this: the whole image counts as land. You can trace later from the More menu (<b>Trace coastlines</b>). A city or dungeon map usually needs no coastlines.</p>
      <div class="ca-wiz-row"><button type="button" class="cui-btn ca-wiz-btn primary" data-wiz="trace"><i class="fa-solid fa-water"></i> Trace the coastlines…</button></div>`;
  }

  _done() {
    const m = this.map;
    const scale = m.mpp ? `${fmtMiles(m.mpp * m.width)} miles across (${fmtMiles(m.mpp * 100)} miles per 100 pixels)` : "No scale";
    return `<div class="ca-wiz-done">
        <img src="${esc(foundry.utils.getRoute(m.path))}" alt="">
        <dl><dt>Coastlines</dt><dd>${this.land ? `${this.land.length} traced` : "the whole image is land"}</dd><dt>Name</dt><dd>${esc(m.name)}</dd><dt>Image</dt><dd>${m.width} × ${m.height} pixels</dd><dt>Scale</dt><dd>${scale}</dd>
        ${m.mpp ? `<dt>Paces</dt><dd>road ${m.paces.road}, overland ${m.paces.overland}, rough ${m.paces.rough} miles a day</dd>` : ""}</dl>
      </div>
      <p>The map starts with no regions, pins or roads. It opens for you only: the party stays on its current map until you move it in <b>Maps</b>.</p>`;
  }

  /* ---------- events ---------- */

  _msg(text) { const el = this.element?.querySelector(".ca-wiz-msg"); if ( el ) el.textContent = text ?? ""; }

  _bind(root) {
    root.querySelector("[data-wiz=back]")?.addEventListener("click", () => { this._read(root); this.step--; this.render(); });
    root.querySelector("[data-wiz=next]")?.addEventListener("click", () => this._next(root));
    root.querySelector("[data-wiz=create]")?.addEventListener("click", () => this._create());
    if ( this.stepId === "image" ) this._bindImage(root);
    if ( this.stepId === "name" ) {
      const input = root.querySelector("[name=name]");
      input.focus(); input.select();
      input.addEventListener("keydown", ev => { if ( ev.key === "Enter" ) { ev.preventDefault(); this._next(root); } });
    }
    if ( this.stepId === "scale" ) this._bindScale(root);
    root.querySelector("[data-wiz=trace]")?.addEventListener("click", () => CoastTracer.open({
      map: { imageUrl: foundry.utils.getRoute(this.map.path), width: this.map.width, height: this.map.height, mpp: this.map.mpp, name: this.map.name },
      state: this.traceState,
      onAccept: (land, state) => { this.land = land; this.traceState = state; this.render(); }
    }));
    root.querySelector("[data-wiz=whole]")?.addEventListener("click", () => { this.land = null; this.render(); });
  }

  _bindImage(root) {
    const input = root.querySelector("input[type=file]");
    root.querySelector("[data-wiz=upload]").addEventListener("click", () => { input.value = ""; input.click(); });
    input.addEventListener("change", () => input.files?.[0] && this._useFile(input.files[0]));
    root.querySelector("[data-wiz=browse]").addEventListener("click", () => {
      const FP = foundry.applications.apps.FilePicker.implementation;
      new FP({ type: "image", current: this.map.path || `worlds/${game.world.id}/atlas/maps`, callback: path => this._usePath(path) }).render(true);
    });
    const drop = root.querySelector("[data-wiz=drop]");
    drop.addEventListener("dragover", ev => { ev.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", ev => {
      ev.preventDefault();
      drop.classList.remove("over");
      const file = [...(ev.dataTransfer?.files ?? [])].find(f => f.type.startsWith("image/"));
      if ( file ) return this._useFile(file);
      // An image dragged from Foundry's own file browser or a tile.
      try { const d = JSON.parse(ev.dataTransfer.getData("text/plain")); if ( d?.src || d?.path ) return this._usePath(d.src ?? d.path); } catch { /* not Foundry data */ }
      ui.notifications.warn("Drop an image file.");
    });
  }

  async _useFile(file) {
    if ( this.busy ) return;
    if ( !file.type.startsWith("image/") ) return ui.notifications.warn("That isn't an image.");
    this.busy = true;
    this._msg("Copying the image into the world…");
    try {
      const FP = foundry.applications.apps.FilePicker.implementation;
      const dir = `worlds/${game.world.id}/atlas/maps`;
      for ( const d of [`worlds/${game.world.id}/atlas`, dir] ) { try { await FP.createDirectory("data", d); } catch { /* exists */ } }
      const safe = new File([file], `${Date.now()}-${file.name.replace(/[^\w.\-]+/g, "-")}`, { type: file.type });
      const res = await FP.upload("data", dir, safe, {}, { notify: false });
      if ( !res?.path ) throw new Error("The upload didn't finish.");
      this.busy = false;
      await this._usePath(res.path, file.name);
    } catch(err) {
      this.busy = false;
      this._msg("");
      ui.notifications.error(`The image couldn't be copied: ${err.message}`);
    }
  }

  async _usePath(path, fileName = path) {
    try {
      const size = await imageSize(foundry.utils.getRoute(path));
      const changed = path !== this.map.path;
      Object.assign(this.map, { path, ...size });
      if ( changed ) { this.points = []; this.miles = ""; this.land = null; this.traceState = null; }
      if ( !this.map.name ) this.map.name = titleFromFile(fileName);
      this.render();
    } catch(err) { ui.notifications.error(err.message); }
  }

  _bindScale(root) {
    root.querySelectorAll("[data-mode]").forEach(b => b.addEventListener("click", () => { this._read(root); this.scaleMode = b.dataset.mode; this.render(); }));
    const frame = root.querySelector(".ca-wiz-frame");
    frame?.addEventListener("click", ev => {
      const r = frame.getBoundingClientRect();
      const pt = [Math.round(((ev.clientX - r.left) / r.width) * this.map.width), Math.round(((ev.clientY - r.top) / r.height) * this.map.height)];
      this._read(root);
      this.points = this.points.length >= 2 ? [pt] : [...this.points, pt];
      this.render().then(() => { if ( this.points.length === 2 ) this.element.querySelector("[name=miles]")?.focus(); });
    });
    root.querySelectorAll("input").forEach(i => i.addEventListener("input", () => { this._read(root); this._showScale(root); }));
    root.querySelectorAll("input[type=number]").forEach(i => i.addEventListener("keydown", ev => { if ( ev.key === "Enter" ) { ev.preventDefault(); this._next(root); } }));
    this._showScale(root);
  }

  /** Miles per image pixel from what's been entered, or 0. */
  _mpp() {
    if ( this.scaleMode === "across" ) { const v = Number(this.across); return v > 0 ? v / this.map.width : 0; }
    if ( this.scaleMode === "measure" ) {
      const [a, b] = this.points;
      const len = a && b ? Math.hypot(b[0] - a[0], b[1] - a[1]) : 0;
      const v = Number(this.miles);
      return len > 0 && v > 0 ? v / len : 0;
    }
    return 0;
  }

  _showScale(root) {
    const el = root.querySelector(".ca-wiz-scale");
    if ( !el ) return;
    const mpp = this._mpp();
    const days = mpp ? (mpp * this.map.width) / (Number(this.map.paces.overland) || 20) : 0;
    el.textContent = mpp ? `The whole map is about ${fmtMiles(mpp * this.map.width)} miles across, ${fmtMiles(mpp * this.map.height)} miles top to bottom: about ${fmtMiles(days)} days overland end to end.` : "";
  }

  /** Copy the step's fields into this.map. */
  _read(root) {
    const v = n => root.querySelector(`[name=${n}]`)?.value;
    if ( this.stepId === "name" ) this.map.name = String(v("name") ?? "").trim();
    if ( this.stepId === "scale" ) {
      if ( v("miles") !== undefined ) this.miles = v("miles");
      if ( v("across") !== undefined ) this.across = v("across");
      for ( const k of Object.keys(DEFAULT_PACES) ) { const n = Number(v(`pace-${k}`)); if ( n > 0 ) this.map.paces[k] = n; }
      this.map.mpp = this._mpp();
    }
  }

  _next(root) {
    this._read(root);
    if ( this.stepId === "image" && !this.map.path ) return this._msg("Pick an image first.");
    if ( this.stepId === "name" && !this.map.name ) return this._msg("Give the map a name.");
    if ( this.stepId === "scale" && this.scaleMode !== "none" && !this.map.mpp ) {
      return this._msg(this.scaleMode === "measure" ? (this.points.length < 2 ? "Click two points on the map." : "Type how many miles the line is.") : "Type the miles across.");
    }
    if ( this.stepId === "scale" && this.scaleMode === "none" ) this.map.mpp = 0;
    this.step++;
    this.render();
  }

  async _create() {
    if ( this.busy ) return;
    this.busy = true;
    const m = this.map;
    const entry = { id: foundry.utils.randomID(), name: m.name, image: { path: m.path, width: m.width, height: m.height },
      milesPerPixel: m.mpp || 0, paces: { ...m.paces },
      land: this.land ?? [[[0, 0], [m.width, 0], [m.width, m.height], [0, m.height]]] };
    try {
      await this.create(entry);
      this.close();
    } catch(err) {
      this.busy = false;
      ui.notifications.error(`The map couldn't be made: ${err.message}`);
    }
  }
}
