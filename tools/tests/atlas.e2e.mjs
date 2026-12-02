// Browser tests for the Campaign Atlas viewer, with real mouse clicks on the test pages (no Foundry needed).
//   cd tools && npm install && npm test        (uses the installed Google Chrome through playwright-core)
// Each check prints "ok - ..." or throws. The pages are rebuilt first by "npm test" (build-test-pages.js).
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = name => pathToFileURL(path.join(here, "..", name)).href;
let n = 0;
const ok = name => { n++; console.log(`ok - ${name}`); };

const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 } });

async function open(name) {
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if ( m.type() === "error" ) errors.push(m.text()); });
  await page.goto(pageUrl(name));
  await page.waitForFunction(() => !!window.V && document.querySelector(".ca-zone"));
  return { page, errors };
}

/** Screen position of an image-pixel point. */
async function at(page, x, y) {
  return page.evaluate(([x, y]) => {
    const svg = document.querySelector(".ca-svg");
    const vb = svg.viewBox.baseVal;
    const r = svg.getBoundingClientRect();
    // preserveAspectRatio meet: work out the drawn scale and offset.
    const k = Math.min(r.width / vb.width, r.height / vb.height);
    const ox = r.left + ((r.width - (vb.width * k)) / 2);
    const oy = r.top + ((r.height - (vb.height * k)) / 2);
    return { x: ox + ((x - vb.x) * k), y: oy + ((y - vb.y) * k) };
  }, [x, y]);
}
const click = async (page, x, y, opts = {}) => { const p = await at(page, x, y); await page.mouse.click(p.x, p.y, opts); await page.waitForTimeout(450); };
const tool = (page, id) => page.click(`.ca-toolbar [data-tool="${id}"]`);
const menuItem = async (page, id) => { if ( !(await page.$(".ca-menu")) ) await tool(page, "menu"); await page.click(`.ca-menu [data-tool="${id}"]`); };
const zoneBox = (page, id) => page.evaluate(id => {
  const z = window.V.getData().zones.find(x => x.id === id);
  const xs = z.polygons[0].map(p => p[0]); const ys = z.polygons[0].map(p => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), label: z.label };
}, id);

/* ---------------- GM ---------------- */
{
  const { page, errors } = await open("gm-test.html");
  const tools = await page.$$eval(".ca-toolbar [data-tool]", b => b.map(x => x.dataset.tool));
  for ( const t of ["select", "measure", "edit", "draw", "ping", "war", "menu"] ) assert.ok(tools.includes(t), `GM toolbar has ${t}`);
  assert.match(await page.textContent(".ca-weather"), /Spring.*Fair/);
  ok("GM page loads with the new tools and the weather chip");

  // Zoom onto Home so clicks land precisely.
  await page.evaluate(() => window.V.select("home"));
  await page.waitForTimeout(900);
  const home = await zoneBox(page, "home");
  const cx = (home.x0 + home.x1) / 2;
  const cy = (home.y0 + home.y1) / 2;

  // Measure two points, then plan the journey and run a host action.
  await page.keyboard.press("Escape");
  await tool(page, "measure");
  await click(page, cx - 120, cy - 60);
  await click(page, cx + 80, cy + 40);
  assert.match(await page.textContent(".ca-status"), /miles/);
  await page.click('.ca-status [data-tool="plan"]');
  await page.waitForSelector(".ca-stages li");
  assert.match(await page.textContent(".ca-panel"), /The journey/);
  await page.click('[data-act="journey-action"]');
  const plan = await page.evaluate(() => window.J);
  assert.ok(plan && plan.days >= 1 && plan.stages.length === 1, "the host action got the plan");
  await page.click('[data-act="journey-move"]');
  const party = await page.evaluate(() => window.V.getData().party);
  assert.ok(party && Math.abs(party.x - (cx + 80)) < 3, "the party moved to the end of the route");
  ok("measure → plan the journey → host action and Move the party");

  // Ping with the tool.
  await page.keyboard.press("Escape");
  await tool(page, "ping");
  await click(page, cx, cy);
  const ping = await page.evaluate(() => window.P);
  assert.ok(Math.abs(ping.x - cx) < 3 && Math.abs(ping.y - cy) < 3);
  assert.ok(await page.$(".ca-ping"), "a pulse is drawn");
  ok("ping: the host is told where, and a pulse shows");

  // Session stamp, a move, then "Previously on".
  await menuItem(page, "session");
  assert.equal((await page.evaluate(() => window.S)).n, 1);
  await tool(page, "party");
  await click(page, cx - 60, cy + 70);
  await page.waitForSelector('.ca-toolbar [data-tool="replay"]');
  await tool(page, "replay");
  assert.match(await page.textContent(".ca-status"), /Previously on/);
  await page.waitForTimeout(3000);
  assert.ok(await page.$(".ca-replay-path"), "the replay draws the path");
  await tool(page, "replay");
  ok("start a session, move the party, Previously on replays it");

  // Split Home with a line across it.
  const before = await page.evaluate(() => window.V.getData().zones.length);
  await page.evaluate(() => window.V.select("home"));
  await page.waitForTimeout(700);
  await page.click('.ca-zoom [data-tool="fit"]');
  await page.waitForTimeout(1200);
  await page.click('.ca-panel [data-act="split"]');
  const hb = await zoneBox(page, "home");
  const mx = (hb.x0 + hb.x1) / 2;
  await click(page, mx + 3, hb.y0 - 40);
  await click(page, mx - 3, hb.y1 + 40);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => window.V.getData().zones.map(z => z.id));
  assert.equal(after.length, before + 1, "one more region");
  assert.ok(after.includes("home-2"), "the new region sits next to Home");
  ok("split a region along a drawn line");

  // War table: GM view, then turn it on for players; blight visibility setting.
  await page.keyboard.press("Escape");
  await tool(page, "war");
  assert.match(await page.textContent(".ca-panel"), /war table/i);
  await tool(page, "war");
  await menuItem(page, "war-players");
  assert.equal(await page.evaluate(() => window.D.options.warTable), true);
  await menuItem(page, "blight-from");
  assert.equal(await page.evaluate(() => window.D.options.blightFrom), 5);
  ok("war table view, war table for players, players-see-blight-from");

  // Coastline editing: pick the coast and drag a point.
  await menuItem(page, "coast");
  await page.evaluate(() => window.V.fit());
  await page.waitForTimeout(900);
  const land = await page.evaluate(() => { const d = window.V.getData(); let best = 0; d.land.forEach((p, i) => { if ( p.length > d.land[best].length ) best = i; }); return { i: best, p: d.land[best][0] }; });
  await page.evaluate(() => window.V.select(null));
  const inside = await page.evaluate(i => { const d = window.V.getData(); const z = d.zones.find(z => z.id === "home"); return z.label; }, land.i);
  await click(page, inside[0], inside[1]);
  await page.waitForSelector(".ca-panel h3");
  assert.match(await page.textContent(".ca-panel"), /Coastline/);
  const vtx = await page.$(".ca-vertex");
  const box = await vtx.boundingBox();
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + 25, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.D.landEdited), true);
  ok("coastline editing marks the land as edited");

  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`);
  ok("no errors on the GM page");
  await page.close();
}

/* ---------------- Player ---------------- */
{
  const { page, errors } = await open("player-test.html");
  const text = await page.evaluate(() => document.body.innerText + JSON.stringify(window.V.getData().zones.filter(z => z.discovered).map(z => z.notes ?? "")));
  assert.doesNotMatch(await page.evaluate(() => document.querySelector(".ca-stage").innerText), /sunken|old god|GM only/i);
  const tools = await page.$$eval(".ca-toolbar [data-tool]", b => b.map(x => x.dataset.tool));
  assert.ok(tools.includes("ping") && tools.includes("note") && tools.includes("measure"));
  assert.ok(!tools.includes("war"), "no war table until the GM turns it on");
  ok("player page: ping, note and measure; no war table; no GM words on screen");

  // Note pin.
  await tool(page, "note");
  const vis = await page.evaluate(() => window.V.getData().zones.find(z => z.discovered)?.label ?? null);
  if ( vis ) {
    await click(page, vis[0], vis[1]);
    const note = await page.evaluate(() => window.N);
    assert.ok(note && Math.abs(note.x - vis[0]) < 4, "the host is asked to make a note pin there");
    ok("player note pin asks the host with the clicked spot");
    // Long press pings.
    const p = await at(page, vis[0] + 30, vis[1] + 30);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.waitForTimeout(900);
    await page.mouse.up();
    const ping = await page.evaluate(() => window.P);
    assert.ok(ping && Math.abs(ping.x - (vis[0] + 30)) < 4, "holding the mouse down pings");
    ok("long press pings");
  }
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`);
  ok("no errors on the player page");
  await page.close();
}

await browser.close();
console.log(`\n${n} checks passed`);
