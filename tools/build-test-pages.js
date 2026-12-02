// Builds two standalone pages for testing the viewer in a normal browser, without Foundry.
//   node tools/build-test-pages.js [path-to-campaign-homebrew]
// Output (next to this script): gm-test.html (full data, GM tools, window.V = viewer, window.D = last saved data)
//                               player-test.html (the player view: the same full data with gm: false, as in Foundry)
// No dependencies. Run from the campaign-atlas folder; campaign-homebrew is expected beside it.
const fs = require("fs");
const path = require("path");
const here = path.resolve(__dirname, "..");
const homebrew = path.resolve(process.argv[2] ?? path.join(here, "..", "campaign-homebrew"));
const src = fs.readFileSync(path.join(here, "scripts", "viewer.js"), "utf8");
const css = fs.readFileSync(path.join(here, "styles", "atlas.css"), "utf8");
const moduleFile = fs.readFileSync(path.join(homebrew, "data", "atlas.json"), "utf8");
// The module file is public: it must never hold anything GM-only.
if ( /"(tier|blight|notes|levels|clock)"|sunken|old god/i.test(moduleFile) || JSON.parse(moduleFile).zones?.length ) {
  console.error("campaign-homebrew/data/atlas.json holds GM data. It is public; move regions and pins to the GM map file.");
  process.exit(1);
}
// The GM's starting map (kept outside the modules) on top of the public file.
const gmFile = path.resolve(process.argv[3] ?? path.join(here, "..", "Campaign Atlas - GM map.json"));
const data = { ...JSON.parse(moduleFile), ...JSON.parse(fs.readFileSync(gmFile, "utf8")) };
const img = "data:image/webp;base64," + fs.readFileSync(path.join(homebrew, data.image.path)).toString("base64");
global.document = {};
(0, eval)(src);
const V = globalThis.CampaignAtlasViewer;
// Both pages get the full map, as every Foundry client does since 0.5.0; the viewer hides what players may not see.
const json = v => JSON.stringify(v).replace(/</g, "\\u003c");
const page = (title, createOpts) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>html,body{margin:0;height:100%;background:#14110d;overflow:hidden}#atlas{height:100%}
${css}</style></head>
<body><div id="atlas"></div>
<script>${src.replace(/<\/script/g, "<\\/script")}</script>
<script>window.V = CampaignAtlasViewer.create(document.getElementById("atlas"), { data: ${json(data)}, imageUrl: ${json(img)}, ${createOpts} });</script>
</body></html>`;
// Host hooks are stubbed so the tests can see what the viewer asks of Foundry (window.P pings, window.N notes, window.J journeys).
const hooks = "onPing: p => { window.P = p; }, weather: () => ({ season: 'Spring', text: 'Fair: nothing to note' })";
fs.writeFileSync(path.join(__dirname, "player-test.html"), page("Atlas (player test)",
  `gm: false, userId: 'u1', ${hooks}, playerPins: { create: pt => { window.N = pt; }, remove: id => { window.NR = id; } }`));
fs.writeFileSync(path.join(__dirname, "gm-test.html"), page("Atlas (GM test)",
  `gm: true, today: () => 'Day 12', ${hooks}, journey: [{ label: p => 'Test: ' + p.days + ' days', run: p => { window.J = p; } }],
   onSession: s => { window.S = s; }, onChange: d => { window.D = d; console.log('saved', d.zones.length, 'zones'); }`));
// Saving: edits are stored as a patch over the data file and must survive a round trip, a file update and the 0.1.0 format.
const assert = require("assert");
const edited = JSON.parse(JSON.stringify(V.merge(data, {})));
edited.zones[1].name = "Lake Country";
edited.zones[1].polygons[0][0] = [1, 2];
edited.zones.splice(3, 1);
edited.zones.push({ id: "extra", name: "Extra", polygons: [[[0, 0], [9, 0], [9, 9]]], discovered: false });
edited.zones.unshift(edited.zones.pop());
edited.pins[0].discovered = true;
edited.party = { x: 5, y: 6, trail: [{ x: 1, y: 1, date: "" }] };
edited.routes.push({ id: "road", name: "Road", type: "road", discovered: true, points: [[0, 0], [5, 5]] });
edited.options.fogUnknown = false;
const patch = V.diff(data, edited);
assert.deepStrictEqual(V.merge(data, patch), edited, "patch round trip");
assert.deepStrictEqual(Object.keys(patch.zones.patch).sort(), ["extra", "frontier"], "only changed zones are stored");
const newer = JSON.parse(JSON.stringify(data));
newer.zones[0].description = "Updated in the file";
newer.zones.push({ id: "later", name: "Added later", polygons: [[[0, 0], [9, 0], [9, 9]]], discovered: false });
const merged = V.merge(newer, patch);
assert.strictEqual(merged.zones.find(z => z.id === "home").description, "Updated in the file", "file changes reach unedited fields");
assert.strictEqual(merged.zones.find(z => z.id === "frontier").name, "Lake Country", "world edits win");
assert.ok(merged.zones.some(z => z.id === "later") && !merged.zones.some(z => z.id === "contested"), "new file zones appear, deleted ones stay deleted");
const legacy = V.merge(data, { zones: edited.zones, pins: edited.pins });
assert.deepStrictEqual(legacy.zones, edited.zones, "0.1.0 saves still load");
const held = JSON.parse(JSON.stringify(data));
held.zones[0].discovered = true;
held.zones[0].factionId = "f1";
held.zones[0].factionName = "Secret Holders";
assert.strictEqual(V.playerData(held, () => false).zones[0].factionName, "", "unmet holders are hidden from players");
assert.strictEqual(V.playerData(held, () => true).zones[0].factionName, "Secret Holders", "met holders are shown");
assert.strictEqual(V.playerData(held).zones[0].factionName, "Secret Holders", "without a ledger, holders are shown");
console.log("Save, merge and migration checks passed");
const leak = /"(tier|blight|notes|levels|clock|linkName)"|sunken|old god/i.exec(JSON.stringify(V.playerData(data)));
console.log("Wrote tools/gm-test.html and tools/player-test.html");
console.log("GM-only words in the player data:", leak ? `FOUND "${leak[0]}"` : "none");
if ( leak ) process.exitCode = 1;
