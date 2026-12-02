/**
 * Campaign Atlas: the coastline and region tracing engine. Plain JavaScript with no Foundry, so the trace window
 * (trace.mjs) and the Claude Code region helper (tools/atlas-regions.mjs) share it.
 */

/** Red-mean colour distance, squared: closer to how eyes see colour than plain RGB. */
export function dist2(r1, g1, b1, r2, g2, b2) {
  const rm = (r1 + r2) / 2, dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return (((512 + rm) * dr * dr) >> 8) + 4 * dg * dg + (((767 - rm) * db * db) >> 8);
}

/** Label 4-connected components of cells where mask[i] === value. Returns { labels, sizes, touchesEdge }. */
export function components(mask, w, h, value) {
  const labels = new Int32Array(w * h).fill(-1);
  const sizes = [], edge = [];
  const stack = new Int32Array(w * h);
  for ( let start = 0; start < w * h; start++ ) {
    if ( mask[start] !== value || labels[start] >= 0 ) continue;
    const id = sizes.length;
    let n = 0, top = 0, touches = false;
    stack[top++] = start;
    labels[start] = id;
    while ( top ) {
      const i = stack[--top];
      n++;
      const x = i % w, y = (i / w) | 0;
      if ( x === 0 || y === 0 || x === w - 1 || y === h - 1 ) touches = true;
      if ( x > 0 && mask[i - 1] === value && labels[i - 1] < 0 ) { labels[i - 1] = id; stack[top++] = i - 1; }
      if ( x < w - 1 && mask[i + 1] === value && labels[i + 1] < 0 ) { labels[i + 1] = id; stack[top++] = i + 1; }
      if ( y > 0 && mask[i - w] === value && labels[i - w] < 0 ) { labels[i - w] = id; stack[top++] = i - w; }
      if ( y < h - 1 && mask[i + w] === value && labels[i + w] < 0 ) { labels[i + w] = id; stack[top++] = i + w; }
    }
    sizes.push(n);
    edge.push(touches);
  }
  return { labels, sizes, touchesEdge: edge };
}

/** Box-blur a 0/1 mask with radius r and threshold it at one half (rounds off jagged coasts). */
export function smoothMask(mask, w, h, r) {
  if ( r < 1 ) return mask;
  const W1 = w + 1;
  const sum = new Int32Array(W1 * (h + 1));
  for ( let y = 0; y < h; y++ ) {
    let row = 0;
    for ( let x = 0; x < w; x++ ) {
      row += mask[y * w + x];
      sum[(y + 1) * W1 + x + 1] = sum[y * W1 + x + 1] + row;
    }
  }
  const out = new Uint8Array(w * h);
  for ( let y = 0; y < h; y++ ) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for ( let x = 0; x < w; x++ ) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const s = sum[y1 * W1 + x1] - sum[y0 * W1 + x1] - sum[y1 * W1 + x0] + sum[y0 * W1 + x0];
      out[y * w + x] = s * 2 > (y1 - y0) * (x1 - x0) ? 1 : 0;
    }
  }
  return out;
}

/** The edges between land and not-land, chained into closed rings of grid corners. */
export function traceRings(land, w, h) {
  const W1 = w + 1;
  const next = new Map();   // corner -> [corners]
  const add = (a, b) => { const l = next.get(a); if ( l ) l.push(b); else next.set(a, [b]); };
  const L = (x, y) => x >= 0 && y >= 0 && x < w && y < h && land[y * w + x] === 1;
  for ( let y = 0; y < h; y++ ) for ( let x = 0; x < w; x++ ) {
    if ( !L(x, y) ) continue;
    const tl = y * W1 + x, tr = tl + 1, bl = tl + W1, br = bl + 1;
    if ( !L(x, y - 1) ) add(tl, tr);
    if ( !L(x + 1, y) ) add(tr, br);
    if ( !L(x, y + 1) ) add(br, bl);
    if ( !L(x - 1, y) ) add(bl, tl);
  }
  const rings = [];
  for ( const [start] of next ) {
    while ( next.get(start)?.length ) {
      const ring = [];
      let v = start;
      do {
        ring.push([v % W1, (v / W1) | 0]);
        const outs = next.get(v);
        const n = outs.pop();
        if ( !outs.length ) next.delete(v);
        v = n;
      } while ( v !== start && next.has(v) );
      if ( ring.length >= 4 ) rings.push(ring);
    }
  }
  return rings;
}

/** Douglas-Peucker on a closed ring. */
export function simplifyRing(ring, eps) {
  if ( ring.length < 8 ) return ring;
  const keep = new Uint8Array(ring.length);
  const d2 = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = dx * dx + dy * dy;
    let t = len ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len : 0;
    t = Math.max(0, Math.min(1, t));
    const x = a[0] + t * dx - p[0], y = a[1] + t * dy - p[1];
    return x * x + y * y;
  };
  // Split at the point farthest from the first one.
  let far = 0, best = -1;
  for ( let i = 1; i < ring.length; i++ ) { const d = (ring[i][0] - ring[0][0]) ** 2 + (ring[i][1] - ring[0][1]) ** 2; if ( d > best ) { best = d; far = i; } }
  const e2 = eps * eps;
  const run = (a, b) => {   // indices, b may wrap
    const stack = [[a, b]];
    while ( stack.length ) {
      const [i, j] = stack.pop();
      let idx = -1, max = e2;
      for ( let k = i + 1; k < j; k++ ) { const d = d2(ring[k % ring.length], ring[i % ring.length], ring[j % ring.length]); if ( d > max ) { max = d; idx = k; } }
      if ( idx >= 0 ) { keep[idx % ring.length] = 1; stack.push([i, idx], [idx, j]); }
    }
  };
  keep[0] = keep[far] = 1;
  run(0, far);
  run(far, ring.length);
  const out = ring.filter((_, i) => keep[i]);
  return out.length >= 3 ? out : ring;
}

/**
 * Work out the land mask and coastlines.
 * @param px      RGBA pixels at work size
 * @param state   { samples: [{ rgb, at: [x, y] (work px) }], strength 1-100, lakes, minSize 0-100, smooth 0-10, paint (Uint8Array, 1 land 2 water) }
 * @returns { land: Uint8Array (1 land), rings (work px) }
 */
export function computeCoast(px, w, h, state) {
  const n = w * h;
  let land = new Uint8Array(n).fill(1);
  if ( state.samples.length ) {
    const thr = (4 + state.strength * 1.6) ** 2 * 3;
    const water = new Uint8Array(n);
    for ( let i = 0, o = 0; i < n; i++, o += 4 ) {
      const r = px[o], g = px[o + 1], b = px[o + 2];
      for ( const s of state.samples ) { if ( dist2(r, g, b, s.rgb[0], s.rgb[1], s.rgb[2]) <= thr ) { water[i] = 1; break; } }
    }
    if ( !state.lakes ) {
      // Only water joined to a clicked spot counts.
      const { labels } = components(water, w, h, 1);
      const seeded = new Set(state.samples.map(s => labels[Math.min(h - 1, Math.max(0, Math.round(s.at[1]))) * w + Math.min(w - 1, Math.max(0, Math.round(s.at[0])))]).filter(l => l >= 0));
      for ( let i = 0; i < n; i++ ) if ( water[i] && !seeded.has(labels[i]) ) water[i] = 0;
    }
    for ( let i = 0; i < n; i++ ) land[i] = water[i] ? 0 : 1;
  }
  if ( state.paint ) for ( let i = 0; i < n; i++ ) { if ( state.paint[i] === 1 ) land[i] = 1; else if ( state.paint[i] === 2 ) land[i] = 0; }
  land = smoothMask(land, w, h, Math.round(state.smooth / 2));
  // Drop specks: islands and lakes smaller than the smallest kept size.
  const minArea = Math.round(((state.minSize / 100) ** 2) * n * 0.004);
  if ( minArea > 1 ) {
    const isl = components(land, w, h, 1);
    for ( let i = 0; i < n; i++ ) if ( land[i] && isl.sizes[isl.labels[i]] < minArea ) land[i] = 0;
    const lak = components(land, w, h, 0);
    for ( let i = 0; i < n; i++ ) if ( !land[i] && !lak.touchesEdge[lak.labels[i]] && lak.sizes[lak.labels[i]] < minArea ) land[i] = 1;
  }
  // What the GM painted always wins.
  if ( state.paint ) for ( let i = 0; i < n; i++ ) { if ( state.paint[i] === 1 ) land[i] = 1; else if ( state.paint[i] === 2 ) land[i] = 0; }
  const eps = 0.7 + state.smooth * 0.35;
  const rings = traceRings(land, w, h).map(r => simplifyRing(r, eps)).filter(r => r.length >= 3);
  return { land, rings, minArea };
}

