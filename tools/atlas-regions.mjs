#!/usr/bin/env node
/**
 * Campaign Atlas: suggested regions from seed points (for Claude Code; see .claude/skills/atlas-regions/SKILL.md).
 *
 *   node atlas-regions.mjs <export folder>
 *
 * Reads, from the folder the Atlas's "Export for region drawing" wrote (worlds/<world>/atlas/suggest/<map id>/):
 *   map.json    the map: image size, coastlines (land), regions already drawn
 *   seeds.json  what Claude decided: { regions: [{ name, points: [[x, y], ...], color?, description?, tier?, levels? }],
 *                                      terrain?: [{ type, name?, points: [[x, y], ...] }], borders?: ... }
 * and writes:
 *   suggested-regions.json   what the Atlas's "Import suggested regions" reads
 *   suggested-preview.png    a check picture: sea dark, existing regions grey, each suggestion in its colour, seed points white
 *
 * Each land pixel goes to the region with the nearest seed point (several points per region shape it: a long valley,
 * a crescent coast). Land already in a region the GM drew is left out. Pixels are worked at most WORK on the long side,
 * then the outlines are traced, simplified and scaled back to image pixels.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const { components, traceRings, simplifyRing } = await import(pathToFileURL(path.join(here, "../scripts/trace-engine.mjs")).href);

const WORK = 1200;
const PALETTE = ["#d9a53a", "#3f8f8a", "#c0563a", "#6f9a3c", "#8a4f93", "#7d8fb3", "#b5762a", "#4a7fb5", "#a8475f", "#9c8a3a", "#3a7f5f", "#b55a8a"];
const TERRAIN = ["mountains", "forest", "swamp", "badlands"];

function fail(msg) { console.error(`atlas-regions: ${msg}`); process.exit(1); }

const dir = process.argv[2];
if ( !dir ) fail("usage: node atlas-regions.mjs <export folder>");
const read = f => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch(e) { fail(`couldn't read ${f}: ${e.message}`); } };
const map = read("map.json");
const seeds = read("seeds.json");
const W0 = map.image.width, H0 = map.image.height;
const k = Math.min(1, WORK / Math.max(W0, H0));
const w = Math.max(1, Math.round(W0 * k)), h = Math.max(1, Math.round(H0 * k));

/** Fill polygons into a mask with the even-odd rule (scanline). */
function rasterize(polys, mask, value = 1, evenOdd = true) {
  const scaled = polys.filter(p => p?.length >= 3).map(p => p.map(([x, y]) => [x * k, y * k]));
  for ( let y = 0; y < h; y++ ) {
    const yc = y + 0.5;
    const xs = [];
    for ( const p of scaled ) {
      for ( let i = 0, j = p.length - 1; i < p.length; j = i++ ) {
        const [x1, y1] = p[i], [x2, y2] = p[j];
        if ( (y1 > yc) !== (y2 > yc) ) xs.push(x1 + ((yc - y1) / (y2 - y1)) * (x2 - x1));
      }
    }
    xs.sort((a, b) => a - b);
    for ( let i = 0; i + 1 < xs.length; i += 2 ) {
      const a = Math.max(0, Math.ceil(xs[i] - 0.5)), b = Math.min(w - 1, Math.floor(xs[i + 1] - 0.5));
      for ( let x = a; x <= b; x++ ) mask[y * w + x] = evenOdd ? (mask[y * w + x] ^ value) : value;
    }
  }
  return mask;
}

const land = (map.land?.length ? rasterize(map.land, new Uint8Array(w * h)) : new Uint8Array(w * h).fill(1));
const claimed = new Uint8Array(w * h);
for ( const z of map.regions ?? [] ) { const m = rasterize(z.polygons ?? [], new Uint8Array(w * h)); for ( let i = 0; i < m.length; i++ ) if ( m[i] ) claimed[i] = 1; }

// Seeds.
const regions = (seeds.regions ?? []).filter(r => r?.name && Array.isArray(r.points) && r.points.length);
if ( !regions.length ) fail("seeds.json has no regions with a name and points");
const pts = [];
regions.forEach((r, ri) => r.points.forEach(p => pts.push([p[0] * k, p[1] * k, ri])));

// Nearest seed for each free land pixel.
const owner = new Int16Array(w * h).fill(-1);
for ( let y = 0; y < h; y++ ) for ( let x = 0; x < w; x++ ) {
  const i = y * w + x;
  if ( !land[i] || claimed[i] ) continue;
  let best = Infinity, who = -1;
  for ( const [sx, sy, ri] of pts ) { const d = (sx - x) ** 2 + (sy - y) ** 2; if ( d < best ) { best = d; who = ri; } }
  owner[i] = who;
}

const freeLand = owner.reduce((a, v) => a + (v >= 0 ? 1 : 0), 0) || 1;
const out = [];
regions.forEach((r, ri) => {
  let m = new Uint8Array(w * h);
  for ( let i = 0; i < m.length; i++ ) if ( owner[i] === ri ) m[i] = 1;
  // Drop crumbs, fill holes (lakes are water already: the Atlas clips regions to the land).
  const isl = components(m, w, h, 1);
  for ( let i = 0; i < m.length; i++ ) if ( m[i] && isl.sizes[isl.labels[i]] < 12 ) m[i] = 0;
  const gaps = components(m, w, h, 0);
  for ( let i = 0; i < m.length; i++ ) if ( !m[i] && !gaps.touchesEdge[gaps.labels[i]] ) m[i] = 1;
  const area = m.reduce((a, v) => a + v, 0);
  const rings = traceRings(m, w, h).map(p => simplifyRing(p, 1.6)).filter(p => p.length >= 3)
    .map(p => p.map(([x, y]) => [Math.round(x / k), Math.round(y / k)]));
  if ( !rings.length ) { console.warn(`  ${r.name}: no free land near its points, left out`); return; }
  const color = /^#[0-9a-fA-F]{6}$/.test(r.color ?? "") ? r.color : PALETTE[ri % PALETTE.length];
  out.push({ name: String(r.name), color, description: String(r.description ?? ""), tier: String(r.tier ?? ""), levels: String(r.levels ?? ""),
    biomes: String(r.biomes ?? ""), polygons: rings, seeds: r.points, share: Math.round((area / freeLand) * 1000) / 10 });
});

const terrain = (seeds.terrain ?? []).filter(t => Array.isArray(t.points) && t.points.length >= 3)
  .map(t => ({ type: TERRAIN.includes(t.type) ? t.type : "mountains", name: String(t.name ?? ""), points: t.points.map(p => [Math.round(p[0]), Math.round(p[1])]) }));

const result = { schema: "atlas-regions-1", mapId: map.mapId, mapName: map.name, made: new Date().toISOString(), regions: out, terrain };
fs.writeFileSync(path.join(dir, "suggested-regions.json"), JSON.stringify(result, null, 1));

/* ---------- the check picture ---------- */
const hex = c => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
const px = Buffer.alloc(w * h * 4);
const own = new Int16Array(w * h).fill(-1);
out.forEach((r, ri) => { const m = rasterize(r.polygons, new Uint8Array(w * h)); for ( let i = 0; i < m.length; i++ ) if ( m[i] && land[i] ) own[i] = ri; });
const cols = out.map(r => hex(r.color));
for ( let i = 0; i < w * h; i++ ) {
  let c = land[i] ? (claimed[i] ? [120, 120, 120] : [205, 196, 170]) : [28, 44, 70];
  if ( own[i] >= 0 ) c = cols[own[i]];
  // Borders: darker where the neighbour differs.
  const x = i % w;
  if ( own[i] >= 0 && ((x + 1 < w && own[i + 1] !== own[i]) || (i + w < w * h && own[i + w] !== own[i])) ) c = c.map(v => v * 0.45);
  // A grid every 200 image pixels.
  const y = (i / w) | 0;
  if ( (x && Math.floor(x / k / 200) !== Math.floor((x - 1) / k / 200)) || (y && Math.floor(y / k / 200) !== Math.floor((y - 1) / k / 200)) ) c = c.map(v => v * 0.8 + 40);
  px[i * 4] = c[0]; px[i * 4 + 1] = c[1]; px[i * 4 + 2] = c[2]; px[i * 4 + 3] = 255;
}
for ( const [sx, sy] of pts ) for ( let dy = -2; dy <= 2; dy++ ) for ( let dx = -2; dx <= 2; dx++ ) {
  const x = Math.round(sx) + dx, y = Math.round(sy) + dy;
  if ( x >= 0 && y >= 0 && x < w && y < h ) px.fill(255, (y * w + x) * 4, (y * w + x) * 4 + 3);
}
fs.writeFileSync(path.join(dir, "suggested-preview.png"), png(px, w, h));

console.log(`Wrote ${out.length} regions and ${terrain.length} terrain areas to suggested-regions.json (check picture: suggested-preview.png, grid every 200 image px).`);
for ( const r of out ) console.log(`  ${r.color}  ${r.name}  ${r.share}% of the free land, ${r.polygons.length} part${r.polygons.length === 1 ? "" : "s"}`);

/* ---------- a tiny PNG writer ---------- */
function png(rgba, width, height) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for ( let j = 0; j < 8; j++ ) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for ( const b of buf ) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for ( let y = 0; y < height; y++ ) rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
