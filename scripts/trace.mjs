/**
 * Campaign Atlas: coastline auto-trace (GM). Design: "Campaign Atlas - Generic Design.md", step 3.
 *
 * The GM clicks the water (as many shades as needed), sets how strict the colour match is, and sees the water tinted
 * and the coastlines drawn over the image as they change the controls:
 *   Strength            how different a colour may be from a sample and still count as water
 *   Keep lakes as water off: only water joined to a clicked spot counts (the open sea); on: every matching colour
 *   Smallest kept       islands and lakes smaller than this are dropped
 *   Smoothness          smoother, simpler coasts versus following the pixels closely
 *   Paint land / water  a brush to fix what the colours got wrong
 * The result is ordinary coastlines (even-odd: a ring inside another is a lake), edited afterwards with the usual tools.
 *
 * The work is done on a copy of the image at most WORK pixels on its long side, then scaled back to the image.
 */
const { ApplicationV2 } = foundry.applications.api;
const WORK = 1200;
const esc = s => foundry.utils.escapeHTML(String(s ?? ""));

import { computeCoast } from "./trace-engine.mjs";
export { computeCoast };

/* ---------- the window ---------- */

export class CoastTracer extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "campaign-atlas-trace",
    classes: ["campaign-atlas-wizard", "cui-app"],
    window: { title: "Trace coastlines", icon: "fa-solid fa-water", resizable: true },
    position: { width: 1040, height: 720 }
  };

  /**
   * @param options.map      { imageUrl, width, height, mpp, name }
   * @param options.state    a previous run's state to carry on from (the wizard keeps it)
   * @param options.onAccept (land: [[[x, y]]], state) => void
   */
  constructor(options = {}) {
    super(options);
    this.map = options.map;
    this.onAccept = options.onAccept;
    this.ts = options.state ?? { samples: [], strength: 30, lakes: true, minSize: 25, smooth: 4, paint: null };
    this.mode = "pick";
    this.brush = 12;
    this.zoom = 1;
    this.pan = [0, 0];
    this.result = null;
  }

  static open(opts) {
    const app = new this(opts);
    app.render({ force: true });
    return app;
  }

  async _renderHTML() {
    const s = this.ts;
    const root = document.createElement("div");
    root.className = "campaign-atlas cui ca-wiz ca-trace";
    root.innerHTML = `<div class="ca-trace-main">
        <div class="ca-trace-stage"><div class="ca-trace-view"><canvas class="ca-trace-img"></canvas><canvas class="ca-trace-over"></canvas></div>
          <div class="ca-trace-loading">Loading the image…</div></div>
        <aside class="ca-trace-side">
          <section><h4>Water colours</h4>
            <p class="ca-wiz-sub">Click the sea on the image. Click again for deep water, lakes or another shade.</p>
            <div class="ca-trace-chips"></div></section>
          <section><h4>Tool</h4>
            <div class="ca-wiz-tabs ca-trace-tools">
              <button type="button" class="cui-chip ca-wiz-tab" data-mode="pick" data-tooltip="Click to add a water colour">Pick water</button>
              <button type="button" class="cui-chip ca-wiz-tab" data-mode="land" data-tooltip="Paint where it should be land">Paint land</button>
              <button type="button" class="cui-chip ca-wiz-tab" data-mode="water" data-tooltip="Paint where it should be water">Paint water</button>
            </div>
            <label class="ca-trace-slider" data-show="paint"><span>Brush</span><input type="range" name="brush" min="2" max="60" value="${this.brush}"></label>
            <button type="button" class="cui-btn ca-wiz-btn small" data-act="clear-paint" data-show="paint">Clear painting</button>
            <p class="ca-wiz-sub">Scroll to zoom; drag to move the image (middle button while painting).</p></section>
          <section><h4>Settings</h4>
            <label class="ca-trace-slider"><span>Strength</span><input type="range" name="strength" min="1" max="100" value="${s.strength}"><b data-out="strength"></b></label>
            <p class="ca-wiz-sub">Higher takes in more shades as water.</p>
            <label class="ca-trace-check"><input type="checkbox" name="lakes" ${s.lakes ? "checked" : ""}><span>Keep lakes as water</span></label>
            <p class="ca-wiz-sub">Off: only water joined to a spot you clicked counts (the open sea).</p>
            <label class="ca-trace-slider"><span>Smallest kept</span><input type="range" name="minSize" min="0" max="100" value="${s.minSize}"><b data-out="minSize"></b></label>
            <p class="ca-wiz-sub">Islands and lakes smaller than this are dropped.</p>
            <label class="ca-trace-slider"><span>Smoothness</span><input type="range" name="smooth" min="0" max="10" value="${s.smooth}"><b data-out="smooth"></b></label>
          </section>
          <p class="ca-trace-stats"></p>
        </aside></div>
      <div class="ca-wiz-foot"><span class="ca-wiz-msg"></span>
        <button type="button" class="cui-btn ca-wiz-btn" data-act="cancel">Cancel</button>
        <button type="button" class="cui-btn ca-wiz-btn primary" data-act="accept">Use these coastlines</button></div>`;
    return root;
  }

  _replaceHTML(result, content) {
    content.replaceChildren(result);
    this._setup(result);
  }

  async _setup(root) {
    this.root = root;
    this.imgCanvas = root.querySelector(".ca-trace-img");
    this.over = root.querySelector(".ca-trace-over");
    this.view = root.querySelector(".ca-trace-view");
    this.stage = root.querySelector(".ca-trace-stage");
    this._bindControls(root);
    try {
      const img = new Image();
      img.src = this.map.imageUrl;
      await img.decode();
      const k = Math.min(1, WORK / Math.max(img.naturalWidth, img.naturalHeight));
      this.w = Math.max(1, Math.round(img.naturalWidth * k));
      this.h = Math.max(1, Math.round(img.naturalHeight * k));
      for ( const c of [this.imgCanvas, this.over] ) { c.width = this.w; c.height = this.h; }
      const x = this.imgCanvas.getContext("2d", { willReadFrequently: true });
      x.drawImage(img, 0, 0, this.w, this.h);
      this.px = x.getImageData(0, 0, this.w, this.h).data;
      if ( !this.ts.paint || this.ts.paint.length !== this.w * this.h ) this.ts.paint = new Uint8Array(this.w * this.h);
      root.querySelector(".ca-trace-loading").remove();
      this._labels();
      this._fit();
      this._recompute();
    } catch(err) {
      root.querySelector(".ca-trace-loading").textContent = `The image couldn't be loaded: ${err.message}`;
    }
  }

  /** Image pixels (the map's own) per work pixel. */
  get scale() { return this.map.width / this.w; }

  _fit() {
    const r = this.stage.getBoundingClientRect();
    this.base = Math.min(r.width / this.w, r.height / this.h) || 1;
    this.zoom = 1;
    this.pan = [(r.width - this.w * this.base) / 2, (r.height - this.h * this.base) / 2];
    this._place();
  }
  _place() {
    const k = this.base * this.zoom;
    this.view.style.width = `${this.w}px`;
    this.view.style.height = `${this.h}px`;
    this.view.style.transform = `translate(${this.pan[0]}px, ${this.pan[1]}px) scale(${k})`;
  }
  /** Work-pixel coordinates of a mouse event. */
  _at(ev) {
    const r = this.over.getBoundingClientRect();
    return [((ev.clientX - r.left) / r.width) * this.w, ((ev.clientY - r.top) / r.height) * this.h];
  }

  _bindControls(root) {
    const s = this.ts;
    const tools = root.querySelectorAll("[data-mode]");
    const showMode = () => {
      tools.forEach(b => b.classList.toggle("on", b.dataset.mode === this.mode));
      root.querySelectorAll("[data-show=paint]").forEach(el => (el.hidden = this.mode === "pick"));
      this.stage.dataset.mode = this.mode;
    };
    tools.forEach(b => b.addEventListener("click", () => { this.mode = b.dataset.mode; showMode(); }));
    showMode();
    const later = foundry.utils.debounce(() => this._recompute(), 120);
    for ( const name of ["strength", "minSize", "smooth"] ) {
      root.querySelector(`[name=${name}]`).addEventListener("input", ev => { s[name] = Number(ev.target.value); this._labels(); later(); });
    }
    root.querySelector("[name=lakes]").addEventListener("change", ev => { s.lakes = ev.target.checked; this._recompute(); });
    root.querySelector("[name=brush]").addEventListener("input", ev => { this.brush = Number(ev.target.value); });
    root.querySelector("[data-act=clear-paint]").addEventListener("click", () => { this.ts.paint?.fill(0); this._recompute(); });
    root.querySelector("[data-act=cancel]").addEventListener("click", () => this.close());
    root.querySelector("[data-act=accept]").addEventListener("click", () => this._accept());
    this._labels();
    this._chips();

    // Zoom, pan, pick, paint.
    this.stage.addEventListener("wheel", ev => {
      ev.preventDefault();
      const r = this.stage.getBoundingClientRect();
      const mx = ev.clientX - r.left, my = ev.clientY - r.top;
      const old = this.base * this.zoom;
      this.zoom = Math.max(1, Math.min(16, this.zoom * (ev.deltaY < 0 ? 1.2 : 1 / 1.2)));
      const k = this.base * this.zoom;
      this.pan = [mx - ((mx - this.pan[0]) * k) / old, my - ((my - this.pan[1]) * k) / old];
      this._place();
    }, { passive: false });
    let drag = null;
    this.stage.addEventListener("pointerdown", ev => {
      if ( !this.px ) return;
      const panning = ev.button === 1 || (this.mode === "pick" && ev.button === 0);
      drag = { panning, start: [ev.clientX, ev.clientY], pan: [...this.pan], moved: false, painted: false };
      if ( !panning && ev.button === 0 ) { drag.last = this._at(ev); this._paint(drag.last); drag.painted = true; }
      this.stage.setPointerCapture?.(ev.pointerId);
    });
    this.stage.addEventListener("pointermove", ev => {
      if ( !drag ) return;
      const dx = ev.clientX - drag.start[0], dy = ev.clientY - drag.start[1];
      if ( Math.abs(dx) + Math.abs(dy) > 4 ) drag.moved = true;
      if ( drag.panning ) { if ( drag.moved ) { this.pan = [drag.pan[0] + dx, drag.pan[1] + dy]; this._place(); } }
      else if ( drag.painted ) {
        // Fill in between pointer events so a quick stroke is a line, not dots.
        const p = this._at(ev), [lx, ly] = drag.last;
        const step = Math.max(0.5, this.brush / (this.base * this.zoom) / 2);
        const n = Math.ceil(Math.hypot(p[0] - lx, p[1] - ly) / step);
        for ( let i = 1; i <= n; i++ ) this._paint([lx + ((p[0] - lx) * i) / n, ly + ((p[1] - ly) * i) / n]);
        drag.last = p;
      }
    });
    this.stage.addEventListener("pointerup", ev => {
      const d = drag;
      drag = null;
      if ( !d ) return;
      if ( d.panning && !d.moved && this.mode === "pick" && ev.button === 0 ) this._pick(this._at(ev));
      if ( d.painted ) this._recompute();
    });
    new ResizeObserver(() => this.px && this._fit()).observe(this.stage);
  }

  _labels() {
    const s = this.ts, r = this.root;
    if ( !r ) return;
    r.querySelector("[data-out=strength]").textContent = s.strength;
    r.querySelector("[data-out=smooth]").textContent = s.smooth;
    const n = (this.w ?? 0) * (this.h ?? 0);
    const area = ((s.minSize / 100) ** 2) * n * 0.004;
    const across = Math.sqrt(area) * (this.scale || 1);
    r.querySelector("[data-out=minSize]").textContent = area <= 1 ? "keep all"
      : this.map.mpp ? `${Math.max(1, Math.round(across * this.map.mpp))} mi` : `${Math.round(across)} px`;
  }

  _chips() {
    const box = this.root.querySelector(".ca-trace-chips");
    box.innerHTML = this.ts.samples.length
      ? this.ts.samples.map((sm, i) => `<span class="ca-trace-chip" style="--c:rgb(${sm.rgb.join(",")})"><i></i><button type="button" data-rm="${i}" data-tooltip="Remove this colour">×</button></span>`).join("")
      : `<span class="ca-wiz-sub">None yet: everything counts as land.</span>`;
    box.querySelectorAll("[data-rm]").forEach(b => b.addEventListener("click", () => { this.ts.samples.splice(Number(b.dataset.rm), 1); this._chips(); this._recompute(); }));
  }

  _pick([x, y]) {
    const cx = Math.round(x), cy = Math.round(y);
    if ( cx < 0 || cy < 0 || cx >= this.w || cy >= this.h ) return;
    const sum = [0, 0, 0];
    let n = 0;
    for ( let dy = -1; dy <= 1; dy++ ) for ( let dx = -1; dx <= 1; dx++ ) {
      const xx = cx + dx, yy = cy + dy;
      if ( xx < 0 || yy < 0 || xx >= this.w || yy >= this.h ) continue;
      const o = (yy * this.w + xx) * 4;
      sum[0] += this.px[o]; sum[1] += this.px[o + 1]; sum[2] += this.px[o + 2]; n++;
    }
    this.ts.samples.push({ rgb: sum.map(v => Math.round(v / n)), at: [cx, cy] });
    this._chips();
    this._recompute();
  }

  _paint([x, y]) {
    const v = this.mode === "land" ? 1 : 2;
    const rr = Math.max(1, this.brush / (this.base * this.zoom));   // the brush size is on screen
    for ( let yy = Math.floor(y - rr); yy <= Math.ceil(y + rr); yy++ ) {
      if ( yy < 0 || yy >= this.h ) continue;
      for ( let xx = Math.floor(x - rr); xx <= Math.ceil(x + rr); xx++ ) {
        if ( xx < 0 || xx >= this.w || (xx - x) ** 2 + (yy - y) ** 2 > rr * rr ) continue;
        this.ts.paint[yy * this.w + xx] = v;
      }
    }
    // A quick mark while dragging; the full recompute runs on release.
    const c = this.over.getContext("2d");
    c.fillStyle = v === 1 ? "rgba(120,200,90,0.6)" : "rgba(40,110,220,0.6)";
    c.beginPath(); c.arc(x, y, rr, 0, Math.PI * 2); c.fill();
  }

  _recompute() {
    if ( !this.px ) return;
    const t = performance.now();
    this.result = computeCoast(this.px, this.w, this.h, this.ts);
    this._draw();
    const pts = this.result.rings.reduce((a, r) => a + r.length, 0);
    const stats = this.root.querySelector(".ca-trace-stats");
    stats.textContent = `${this.result.rings.length} coastline${this.result.rings.length === 1 ? "" : "s"}, ${pts.toLocaleString()} points`;
    stats.dataset.tooltip = `Worked out in ${Math.round(performance.now() - t)} ms`;
  }

  _draw() {
    const c = this.over.getContext("2d");
    const { land, rings } = this.result;
    const img = c.createImageData(this.w, this.h);
    const d = img.data, p = this.ts.paint;
    for ( let i = 0, o = 0; i < land.length; i++, o += 4 ) {
      if ( !land[i] ) { d[o] = 40; d[o + 1] = 110; d[o + 2] = 220; d[o + 3] = 110; }
      if ( p?.[i] ) { d[o] = p[i] === 1 ? 120 : 30; d[o + 1] = p[i] === 1 ? 200 : 80; d[o + 2] = p[i] === 1 ? 90 : 200; d[o + 3] = 150; }
    }
    c.putImageData(img, 0, 0);
    c.lineWidth = Math.max(1, this.w / 600);
    c.strokeStyle = "#ff3b2f";
    c.lineJoin = "round";
    c.beginPath();
    for ( const r of rings ) { c.moveTo(r[0][0], r[0][1]); for ( let i = 1; i < r.length; i++ ) c.lineTo(r[i][0], r[i][1]); c.closePath(); }
    c.stroke();
  }

  _accept() {
    if ( !this.result ) return;
    const k = this.scale;
    const land = this.result.rings.map(r => r.map(([x, y]) => [Math.round(x * k), Math.round(y * k)]));
    if ( !land.length ) { this.root.querySelector(".ca-wiz-msg").textContent = "Everything is water: there's no land to keep."; return; }
    this.onAccept?.(land, this.ts);
    this.close();
  }
}

/** A small picture of the coastlines over the image (the wizard's summary). */
export function coastPreview(map, land) {
  const d = land.map(p => `M${p.map(q => q.join(",")).join("L")}Z`).join("");
  return `<div class="ca-coast-thumb" style="aspect-ratio:${map.width}/${map.height}">
    <img src="${esc(map.imageUrl)}" alt=""><svg viewBox="0 0 ${map.width} ${map.height}" preserveAspectRatio="none">
    <path d="${d}" fill="rgba(120,200,90,0.18)" fill-rule="evenodd" stroke="#ff3b2f" stroke-width="2" vector-effect="non-scaling-stroke"/></svg></div>`;
}
