// Screenshots of the new visuals for a human look (not a test): node tests/shot.mjs <out-folder>
import { chromium } from "playwright-core";
import { pathToFileURL } from "node:url";
import path from "node:path";
const out = process.argv[2] ?? ".";
const b = await chromium.launch({ channel: "chrome", headless: true });
const page = await (await b.newContext({ viewport: { width: 1400, height: 860 } })).newPage();
await page.goto(pathToFileURL(path.resolve("gm-test.html")).href);
await page.waitForFunction(() => !!window.V);
await page.evaluate(() => { const d = window.V.getData(); for ( const z of d.zones ) { z.discovered = true; } d.zones.find(z => z.id === "frontier").blight = 4; d.zones.find(z => z.id === "delta").blight = 5; d.zones.find(z => z.id === "home").blight = 2; window.V.update(d); });
await page.click('.ca-toolbar [data-tool="preview"]');
await page.waitForTimeout(2500);
await page.screenshot({ path: path.join(out, "atlas-creep-player.png") });
await page.click('.ca-toolbar [data-tool="preview"]');
await page.click('.ca-toolbar [data-tool="war"]');
await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(out, "atlas-war.png") });
await b.close();
