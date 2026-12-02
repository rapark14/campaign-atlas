# Campaign Atlas (v0.15.0)

An interactive world map: your map image with region borders, labels, pins, roads and a party marker on top. Built for Foundry v14. Code-only; the map image and coastlines come from **Campaign Homebrew** (0.4.0 or later). Your map is saved in the world; see "Where your map is kept".

**Status:** 0.8.0 tested on 14 November 2026 in Foundry as GM and as a player, plus 12 browser tests (`tools`, `npm test`). 0.6.0 tested on 14 November 2026 inside Foundry 14.369 with dnd5e 6.0.6 (world "WoW Campaign"), as GM and as a player. See "Checked in Foundry".

## Look (0.15.0)

The toolbar, the gazetteer panel, menus, the status line, the new-map wizard, the coastline tracer, the suggested-regions review and the Atlas's dialogs follow the player's look. **The map keeps its own look in any theme**: parchment, frame, region bands and labels, routes, pins, compass, minimap, fog, the threat creep, the weather chip and the region pictures, with their own fixed fonts. Each player picks their own look (Custom Sheets: **Your look** in the Game Settings sidebar, or the sheet's settings); a player who hasn't picked one gets D&D Beyond dark. Without Custom Sheets, the campaign's dark look. The buttons, tabs, cards, fields and dialogs come from the shared UI kit (`styles/ui-kit.css`, copied in from `shared-ui` by `Install-Modules.ps1`: don't edit the copy).

## Install
1. Copy `campaign-atlas` into `Data/modules/`.
2. Campaign Homebrew must be 0.4.0 or later (it carries `assets/world-map.webp` and the coastlines).
3. Enable them. Open the atlas with the map-pin button in the token controls.
4. **The first time you open it as GM** in a world, it asks for a map. Click **Load a map file** and pick `Campaign Atlas - GM map.json` from the WoW folder (or a backup). If you used 0.4 in this browser, your map is moved into the world automatically instead.

## Moving around
- Drag to pan, scroll to zoom toward the cursor, **F** or the corner button for the whole map.
- When you zoom in, a small overview map replaces the compass. Click or drag on it to jump.
- Click a region, pin or road for its card. Double-click a region, or click it in the list, to fly there.
- The panel on the right lists every region, place and road. Type in the search box (or press **/**) to filter it. Hover a region's row to highlight it on the map.
- **Measure (M):** click points along a route. A leg whose two ends are both on a road you can see follows that road at road pace (24 miles a day; trails 20, mountain passes 11, sea routes count no walking days). Off the road, legs go straight: overland pace (20), or rough pace (11) where they cross difficult terrain. The status line gives the miles, the days on foot and the split, for example "234 road · 50 overland · 39 rough". "Start at the party" begins at the party marker. Backspace or right-click removes the last point; Esc clears. While measuring, difficult terrain shows as dashed outlines.
- **Day's march (D):** rings around the party marker showing how far it can get overland in 1, 2 and 3 days. Players have this button too.
- **Plan the journey** (0.8.0): after measuring, the status line offers it. The card lists each stage (each point you clicked is a stop): the region it ends in, miles by pace and days, rounded up per stage. The GM also gets **Move the party along it**, **Advance the calendar N days** (the ledger's Dawn once a day: satchels, restock, clock rolls, the charter, weather), **Roll encounter checks** (one d6 a day, whispered: an encounter on 1 in tiers 1-2, 1-2 in tiers 3-4, 1-3 in tier 5) and **Travel**, which does all three. The last journey's days in a region become the default "days in this journey stage" in Campaign Professions' Gather dialog.
- **Ping** (0.8.0): the target button, then click; or hold the mouse down on the map. Everyone with the atlas open sees a pulse in your player color with your name. A GM's Shift-click (or Shift-hold) also centers their view on it.
- **Previously on** (0.8.0): once the GM has stamped a session (More menu, "Start a new session"), this button replays the party's moves since the last stamp: the path draws itself with dates at each stop, and the status line sums it up (moves, miles, regions). If the party hasn't moved since the last stamp, it replays the session before. Esc or Stop ends it. Campaign Hearth's **Begin session** stamps it too (API `stampSession({ n, date })`, 0.9.1).
- **Weather and season** (0.8.0): the chip at the top right. The season follows Foundry's calendar. The weather is rolled at each ledger Dawn from the world's roll table **Atlas weather (2d6)**, made the first time it's needed: fair weather on 6-8 is the most likely, storms and gales the rarest. Each result is "usual | winter"; edit the table in Foundry's Rollable Tables. Since 0.8.2, with the campaign calendar from **Campaign Hearth** in use, the winter text rolls in whichever of its seasons is marked as winter, whatever it is called; otherwise in a season whose name contains "winter". "Roll today's weather" in the More menu rolls it by hand.
- **Seasonal weather tables** (0.9.0): each season has its own 2d6 table in the RollTables folder **Weather** ("Weather: Blooming (2d6)" and so on), made the first time it's needed or all at once with `api.weatherTables()`. Fair weather on 6-8 is the most likely; 2 and 12 are the extremes. Each result's description says what it means at the table (travel pace, saves, visibility) and is shown under the weather. Tables are found by a flag, so you can rename them and edit results freely; keep the ranges 2-12. The old single "Atlas weather (2d6)" table is used only when the calendar has no seasons.
- **Drawing on the map** (0.9.4): the pen (S) and eraser in the toolbar, for everyone. Drag to draw in your player colour; everyone with the atlas sees it, and it stays (between sessions too) until erased. Players erase their own drawings, the GM any, and **Clear all drawings** is in the More menu. Players' strokes are saved through the GM's client, so a GM has to be connected.
- **Region pictures** (0.9.4): a region's card shows a crop of the map unless you give it a picture of its own: **Choose a picture** in the region's panel (Foundry's file picker), or drop an image file on the panel (uploaded to `worlds/<world>/atlas/regions`). **Use the map** goes back to the crop.
- **Region rumors on the rumor board** (0.9.3): a region's **Rumors** line is also a rumor on Campaign Ledger's board, linked to the region. It's posted (with the Ledger's "A rumor goes around" card) once the region is discovered and waits unposted while it's hidden; edit or clear the line here and the board follows.
- **Weather that changes something** (0.9.2): every note says what changes at the table and uses the rules' own weather where there is one: strong wind (gale, blizzard), heavy rain (thunderstorms, driving rain), extreme heat (heatwave: DC 5 Con, +1 each hour) and extreme cold (blizzard, whiteout: DC 10 Con each hour, automatic with cold-weather gear). Lighter wind (Blustery, Windy) muffles hearing and puts out unsheltered flames instead of repeating the long-range penalty. Tables made by 0.9.0 are updated once when the GM loads the world; results you edited are left alone.
- **A player rolls the weather** (0.9.0): **Ask a player to roll the weather** (More menu, or the hand button on the Hearth's World today panel) sends a whispered chat card to the player you pick. Their button rolls 2d6 in the open, and the GM's client reads the total off the season's table, sets today's weather and posts it with the roll and who rolled. Module setting **Weather at dawn**: the GM's client rolls it (default), ask the next connected player in turn, or don't roll.

## What players see
- Only revealed regions, pins and roads. Everything else on land is under cloud, including the western continent. Turn that off in the **More** menu ("Fog all unexplored land") to cover only your hidden regions.
- When you reveal a region while a player has the map open, the cloud over it fades away.
- A region's card shows a picture of it cut from the map, its description, biomes, the **Rumors** line (your hint of how dangerous it is), who holds it, its size, how far it is from the party, and the date it was charted (if Campaign Ledger supplies a date).
- The party marker and the dotted trail of where it has been.
- With Campaign Ledger active, who holds a region stays hidden until the party has met that faction (the ledger's "met" flag). It appears on players' screens as soon as you mark the faction met.
- Never: tiers, levels, blight, GM notes, GM-only pins, or the names of hidden regions.
- **The eye button** in the toolbar shows you the map exactly as players see it.
- **Blight they can see** (0.8.0): from blight 4 (Visible) a region's land is stained with a slow, creeping purple, stronger at 5. Change the level in the More menu ("Players see blight from", including never). The level itself is only sent for regions at or above it.
- **Note pins** (0.8.0): players have a note button. Click the map, name the note, and the GM's client makes a journal entry the player owns (the whole party can read it), in the folder "Player notes (Atlas)", and pins it there; it opens on the player's screen. The pin's card has **Open the journal** and, for its owner, **Remove my note** (the journal is kept). A GM must be connected.
- **The war table** (0.8.0): hidden from players until the GM turns it on in the More menu ("War table for players"). It's a sepia view with regions colored by who holds them, each label naming the holder and the blight, and a list with the holder, the party's standing (Campaign Ledger) and every region's blight level. The GM can open it any time.

## GM tools
| Tool | Key | What it does |
| --- | --- | --- |
| Select | V | Click to select, drag to pan. Drag a pin or the party marker to move it. |
| Edit borders and roads | E | Drag a point to reshape. Drag a faint midpoint to add a point. Right-click a point (or hover it and press Delete) to remove it. The gold square moves a region's label. Region points snap onto other regions' points so a border can be shared; a shared point then moves both. Hold Alt to stop snapping. |
| Draw a region | N | Click an outline. Enter, a double-click, or a click on the first point finishes it. It takes only land no other region claims. |
| Draw a road | R | Click along it; Enter or a double-click finishes. Set it to road, trail, mountain pass or sea route. Its card shows its length and the days to walk it at that type's pace. |
| Difficult terrain | A | Click an outline of mountains, forest, swamp or badlands; Enter, a double-click or a click on the first point finishes. Measure uses the rough pace inside, except along a road. Click inside an area (with this tool) to select it; the card has its type, size, Edit outline and Delete. The list shows them under "Difficult terrain", and the More menu can show them all the time. |
| Add a pin | P | Click the map, then name it. Sixteen types, including "Gathering node" (pick the profession that gathers there and how many dawns it takes to recover; used by Campaign Professions 0.3.0) and "Map text", which writes a name straight onto the map (for seas, ranges and the like). |
| Split a region | (card) | On a region's card, **Split**, then click a line right across it; Enter or a double-click cuts. The piece with the label keeps the region; the other becomes a new region beside it, with the same tier, blight, holder and notes, and the two share the cut as a border. |
| Party marker | G | Click where the party is, or drag the marker. Each move adds to its trail. If the party lands in a hidden region, the atlas offers to reveal it. |
| Tiers / Blight / Holders | T / B / H | GM-only layers: tier and levels on labels, blight shading, and regions colored by who holds them. |
| Undo / Redo | Ctrl+Z / Ctrl+Y | Every edit, up to 100 steps back. |

In the region list, the eye reveals or hides a region and the arrows change the order. **Higher regions win where two overlap**, so a border only needs to be right on one side. Regions are trimmed to the land, so a border can run out to sea.

**Coastlines** (0.8.0): region points you drag or draw near the shore snap onto it (Alt stops it). **Edit coastlines** in the More menu turns on coastline editing: click the land to edit its shore with the usual point handles. Edited coastlines are kept in the world (the module's file is left alone); **Reset coastlines to the module's** throws the edits away.

**Links:** drag a journal entry, journal page, scene, actor or item from the sidebar onto a region's or pin's card to link it. You get an Open button; players get one too if they have permission to see the document. Campaign Homebrew's **Set up zone journals** macro links its Zone Codex journals to the regions for you (0.8.1, `api.linkZone(zoneId, uuid, name)`).

The **More** menu has: the fog setting, difficult terrain, clear the party's trail, **start a new session**, **war table for players**, **players see blight from**, **edit coastlines**, remove the party marker, save and load an atlas backup (JSON), **roll today's weather**, **ask a player to roll the weather** and **reset coastlines**.

Changes save automatically and appear on players' screens without a reload.

## Where your map is kept
Your map (every region, pin and road, with notes, tiers, blight and GM-only pins) is saved in the world, like any other world setting. It survives reloads and module updates, and it is the same on every computer you use as GM.

Players see only the regions, pins and roads you reveal; tiers, levels, blight, notes, GM-only pins and the names of hidden regions are never shown to them. This is on-screen secrecy: Foundry sends every world setting to every player, so a player who opened the browser's developer console could read the whole map. That trade-off was chosen on 14 November 2026.

- **Backups:** More menu, **Save atlas backup**, now and then. **Load atlas backup** restores one.
- **Several maps (0.10):** a world can hold several maps (a continent, a city, a dungeon level), each with its own regions, pins, roads, terrain, drawings and party marker. The GM's **Maps** button in the window header picks the map to view, names them, sets which map the party is on, and removes maps. Players always see the party's map, and other modules (Hearth, Homebrew, Professions) use it too.
- Each map's image, scale and coastlines are kept in the world; images live in `worlds/<world>/atlas/maps`.
- **New map (0.11):** Maps → **New map…** walks through the image (drop it, upload it, or pick it from Foundry's files), a name, and the scale (click two points a known distance apart, or type the miles across). A world with no map at all shows **Make your first map** instead.
- **Trace coastlines (0.12):** in the wizard, or More menu → **Trace coastlines…** for a map you already have. Click the sea (and any other water shades), tune Strength, lakes, the smallest island kept and smoothness, paint fixes, then **Use these coastlines**. Regions, pins and roads are kept. A coastline inside another is a lake.
- **Suggested regions (0.13):** More menu → **Export for region drawing**, then ask Claude Code to draw the map's regions (skill `atlas-regions`; helper `tools/atlas-regions.mjs`). More menu → **Import suggested regions** shows them dashed on the map to accept, rename, merge or delete.
- **Campaign features (0.14):** More menu → **Campaign features…** (or Configure Settings). Switch the spreading threat on or off and name it and its six levels (Blight, Corruption, Shadow… presets); switch the war table and the tier and level fields. Turning the threat off clears every region's level. Hearth, Professions, Ledger and Homebrew follow.
- **Coming from 0.9:** the first time 0.10 loads for the GM, the map from a content module (`campaign-homebrew/data/atlas.json`) is copied into the world as its first map, "World map". Nothing else changes.
- `Campaign Atlas - GM map.json` in the WoW folder is the starting draft.
- **Coming from 0.4:** 0.4 kept the map only in the GM's browser. The first time 0.5 loads in that browser, it moves the map into the world and tells you so. The old browser copy is left in place but no longer used.

## With Campaign Ledger
Optional. When it's active:
- "Held by" becomes a list of your factions, and the region card shows the party's standing with that faction (players only see it for factions they've met).
- **Blight clocks.** A region's card has **Create a blight clock in the ledger**: it makes a GM-only, 6-segment ledger clock called "Blight: <region>" and ties the region to it (or type an existing clock's name in "Blight clock name"). The card shows the clock's progress. **When the clock fills, the region's blight rises one level** (Seeded, Pockets, Spreading, Visible, Fallen), the clock starts again at 0, and you get a whispered chat message. A region already at 5 stays there and the clock is left full. Change a clock's size on the ledger's Clocks tab; how fast clocks fill is still your call.
- Reveals and trail points are stamped with the ledger's date.
- The Blight layer (B) labels each region with its level's name.

## Checked in Foundry
**0.8.0** (14 November 2026, Foundry 14.369, with Campaign Ledger 0.5.0 and Campaign Professions 0.4.1), with real clicks:
- As GM: rolling the weather (the 2d6 table was made, 7 gave the winter text "Cold and clear"); a ping arriving on the player's open map with the GM's name; starting session 1 (chat card); measuring two stops into Frontier, planning the journey and Travel (party moved, 8 days of encounter checks whispered with 2 encounters, 8 ledger dawns from January 7th to 15th, weather rolled at each); turning the war table on for players; editing a coastline (saved in the world) and resetting it.
- As the player: the purple creep over Frontier at blight 4 and the weather chip; dropping a note pin (journal made by the GM's client, owned by the player, opened on their screen) and removing it (journal kept); the war table with Frontier "Visible"; Previously on replaying 2 moves and 136 miles; a Prospector's Map from the Profession Journal revealing a hidden node in Home; the Gather dialog defaulting to the journey's 8 days in Frontier.
- Split, the journey card, long-press ping, the coast tool and the player's tools were also covered by the browser tests. Dropdowns in dialogs were set directly.

**0.6.0** (14 November 2026), with real clicks as GM: drawing a terrain area and a road; Measure following the road and splitting a route into road, overland and rough miles; the terrain card; Create a blight clock; a filled ledger clock raising Home to blight 1, restarting the clock and whispering the GM, with the open card updating. Players receive terrain outlines but no hidden roads, blight or clock names. Not checked with real clicks: Measure as a player, and filling the clock from the ledger's own buttons (the same function was called directly).

**0.5.0** (14 November 2026, Foundry 14.369, dnd5e 6.0.6, with Campaign Ledger), with real clicks:
- A GM browser holding a 0.4 map moves it into the world on load, and 0.4's published player copy is emptied.
- With no map in the world, the GM gets the setup card. Loading `Campaign Atlas - GM map.json` through it fills the world and swaps the card for the map.
- GM edits save to the world and survive a reload (a dragged pin).
- The More menu has no export.
- As a player: only revealed regions and the Measure tool. No hidden region names, no GM-only pin, and nothing GM-only in `api.data()`.
- A region the GM reveals appears in the player's open window without a reload.

**Earlier versions** (13 November): the window, toolbar button, Measure and selection with real clicks, ledger factions and standing, the blight clock line, ledger dates on reveals, journal links by drag and drop, and the shortcut keys staying out of Foundry's keyboard manager.

Not checked: the shortcuts with a scene open and tokens selected; a player opening a linked journal they have permission for; two GMs editing at once (the last save wins).

## Testing without Foundry
**Browser tests** (0.8.0): `cd tools`, `npm install` once, then `npm test`. It rebuilds the test pages and drives them in your installed Google Chrome (through playwright-core, no browser download) with real mouse clicks: the tools and weather chip, measure → plan → journey actions, ping, a session and Previously on, split, the war table and its settings, coastline editing, and as the player the note pin, long-press ping, and no GM words on screen. `node tests/shot.mjs <folder>` saves screenshots of the creep and the war table.

The pages by hand, from this folder (Node 18 or later):

```
node tools/build-test-pages.js
node tools/serve.js
```

Then open `http://localhost:4173/gm-test.html` and `/player-test.html` (the player view of the same data). The test pages load the GM map from `../Campaign Atlas - GM map.json`. The build also checks that the viewer's player filter lets no GM-only field through. `Install-Modules.ps1` leaves the two generated HTML files out of Foundry.

For macros: `game.modules.get("campaign-atlas").api` has `open()`, `data()` (everything for a GM, only what players may see for a player), `hasMap()`, `setDiscovered(zoneId, true)` (GM), `reload()`, and for other modules `zoneAt(x, y)`, `partyZone()`, `zoneTier(id)`, `zoneBlight(id)` (0.7.1: the region's blight level, which Campaign Professions rolls ripe finds against) and `nodes()`. Since 0.8.0 also `ping(x, y, { center })`, `weather()`, `rollWeather()` (GM), `journeyDays(zoneId)`, `setPinDiscovered(pinId, on)` (GM) and `revealNode(zoneId, profession)` (GM; the Prospector's Map).
