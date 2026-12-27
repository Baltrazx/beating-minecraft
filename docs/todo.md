# Todo

New ideas are only built after "go implement". Checked against the code on 2026-12-27. A tick means built and tried on the test server; it does not mean it has proven itself in a real game.

## Open

### Does not work reliably
- [ ] Mod recipes: 6 of 21 and 11 of 26 types made with two mods the library was not built for.

### Waits for a decision of the user
- [ ] Let the bot's goals and planner use `bot.mods.make`.
- [ ] Pathfinder still faster: the 10x target was not reached (about 4x). Either search differently or WASM.
- [ ] Bots on modern modpacks (NeoForge 1.21.1), with mod blocks in the web viewer. GTNH dropped (2026-12-27). Researched: handshake exists (golemkit, unmerged PR #51), block states and shapes need an own server-side dump mod; this host has too little RAM for big packs like ATM10.

# Done

Also done: own pathfinder (sprint-jumping, speed bridging, scaffolding, swimming), the old one (mineflayer-pathfinder) removed on 2026-12-27, rewritten web viewer, new folder structure with the rules in CLAUDE.md, `npm test`, the test servers mc-dev (was mc-arena) and mc-mods.

## Closed by the user (2026-12-27)
Closed as good enough. What was not shown when they were closed stands beside them, for when one comes back.
- [x] Nether walking and bridging: test routes 6/6 without damage, with ghasts 12/12, lava bridges under fire 8/8. Not yet in the live game.
- [x] Way back to the portal with the pearls (death of 2026-12-26 at 529 38 -104). That way itself was not tried again.
- [x] Blaze fight: 5 of 5 won in the last two versions, on a flat test platform, not at a real fortress with wither skeletons.
- [x] Drowning (deaths at 527 52 380 and 525 52 381, log in data/drownings-2026-12-26.log): likely cause fixed, neither death reproduced exactly.
- [x] Stronghold under the sea (portal at 1129 -9 861): a closed room 16 blocks deep works, the real one was not tried again.
- [x] Closed rooms 28 blocks under water: 0/3 with thin walls, 3/4 with thick ones; the bot stays alive.
- [x] Viewer with new mods: in one run the page still showed checkers 13 s after the first swap, cause not looked at.
- [x] First start after the move into the new folders.

## Asked for on 2026-12-27
- [x] **The Ender Dragon is defeated in the live world** (2026-12-27, 17:10, about eight minutes after jumping into the End). Stepping through the exit portal, credits and waking up at the bed are the goal "home".
- [x] End stone for the caged crystals comes from the End, out of a shut tunnel (128 blocks in the live world without trouble).
- [x] The bot hits back at endermen while digging, everywhere.
- [x] The bag keeps only what the bot has a use for, and crafting makes room first (the diamond pickaxe had fallen on the floor).
- [x] The silverfish spawner is broken before the portal room is shut (worked in the live world).
- [x] Names in the viewer only on players and living things, no longer on arrows, boats and the like.

## Structure of the code
- [x] bot/goals/nether.js (2800 lines) split into bot/goals/nether/, and no file in bot/ requires another in a circle any more (27 did). Done 2026-12-27, no change of behaviour. On the test server: portal cast and stacked, two long walks, blaze fight, a few pearls, bartering, boat, stone tools, eyes of ender. Not tried there: finding a fortress, the way back to the Overworld, archery, End.

## Survival and combat
- [x] Bed: build one, sleep at night, set the spawn point
- [x] Be more "locked in" at night (alert, fight and react better). Done 2026-12-27: mobs coming its way are met from 7-8 blocks, walks look around four times a second (was once). On the test server with faked night a zombie was engaged at 6.6 blocks and killed. Not proven over a real night.
- [x] Hit properly: wait for the attack cooldown, jump for critical hits, keep distance
- [x] Torches to light up work areas and caves (sparingly, not one every 2 blocks)
- [x] Watch durability: replace tools and armor before they break. Done 2026-12-27: worn gear is replaced in the middle of a goal (Overworld and Nether, only from material in the bag, not using up what the goal needs), a broken sword too, and between goals iron and stone for the next replacement are fetched if in sight. Checked on the test server (pickaxe, shield, sword, iron). Nether part tested too (pickaxe, shield, gold boots, missing pickaxe).
- [x] Knock ghast fireballs back
- [x] Learn from deaths: remember dangerous places and avoid them

## Progress
- [x] Loot village and structure chests found on the way
- [x] Boat for crossing water
- [x] Ender pearls: 2-block-high roof or trap endermen in a boat
- [x] First-person commentary with reasoning ("I need 4 more food, then I can go mining for iron")

## Dashboard (mc.baltraz.dev)
- [x] Redesign: a really good, Minecraft-style look
- [x] Death log: cause, place, what the bot was doing
- [x] ~~Map with the walked path, marking portal, fortress and deaths~~ Map tab removed (2026-12-26).
- [x] Timeline per run, compared with the best run
- [x] Browse past runs (those that got further than roughly the food stage): inventory, how and why the bot died, etc.
- [x] Speedrun timer with splits per stage against the best run

## Started with the second "go implement" (2026-12-25)
- [x] Collect more blaze rods and ender pearls than strictly needed
- [x] Checklist before entering the portal (gold boots, shield, pickaxes, food, blocks)
- [x] Bed next to the portal
- [x] Blaze fight: use the shield (blocks fireball damage and fire), strike in the pause between volleys, cover against blazes from the side or behind
- [x] Eat safely: only behind cover or between volleys, never with the shield down in front of blazes. Done 2026-12-27: golden apples too; a meal is broken off when a volley is due. On the test server against one blaze: 20 meals, 6 broken off, no fireball while eating. Whole blaze fights (9 rods, 2026-12-27): not shown to be as good as before. Old rule 2 done, 2 deaths, 1 timeout; new rule 2 done, 4 deaths; most with server stalls, so no conclusion. Fight rebuilt 2026-12-27 (walled post off the spawner, sorties from it, eats in any case at health 8; cage removed). Test arena with spawner, iron armour, shield, 4 golden apples: 9 of 10 valid fights with 9 rods, no death, 1 timeout (8 rods after 28 kills). Then rods, ground fire and shield improved: 4 of 4 won, 80-201 s, every dropped rod picked up, plus 1 of 1 with the final code (317 s, 13 fireballs blocked, 4 hit). Open: the shield only covers the front half and needs a quarter second after each blow, so 5-9 fireballs still hit per fight; burning after a hit is most of the damage.
- [x] Remember the fortress and go straight back after a death
- [x] Always sneak while building bridges. Changed with speed bridging: it still sneaks over drops and lava, not over harmless ground.
- [x] ~~Dashboard: Nether panel (blaze rods x/7, pearls, distance to the fortress)~~ Removed again (2026-12-26).
- [x] Dashboard: statistics of death causes
- [x] Recover on its own when stuck for 10 minutes
- [x] Record and show what it struggles with longest
- [x] Recognise a hopeless world and get a new one right away
- Turning back in time: current rules should be enough, adjust if they are not

## Web viewer (review of 2026-12-25; the approved items are done, nothing open)
Free camera:
- [x] F toggles the free camera between the current mode (drag to turn) and in-game mouse look (pointer lock, turn endlessly; WASD along the view, Space/Shift up/down, wheel changes speed, Esc releases). No Ctrl for sprint: Ctrl+W closes the tab.
- [x] Follow option: the free camera moves along with the bot (today it stays behind when the bot walks or respawns).
- [x] Keep the camera position after a reconnect or a render distance change (it jumps back today).

Defects (found by reading the code, not reproduced in a browser):
- [x] Mobs and items disappear more than 56 blocks from the camera, so zooming out in free camera hides them all.
- [x] Rebuilding an entity (sheared sheep, changed item stack) never frees its old geometry and name tag texture. Cause: object.clear() runs before disposeOwn() in web-viewer/client/entities/entities.js. Fixed (checked 2026-12-27): disposeShapes() now runs before object.clear(); not measured in a browser.
- [x] Dashboard: Ctrl+1/2/3 (browser tab switching) also switches the camera.
- [x] Dashboard on a phone: free camera has no fly buttons (the arena page has them). Added 2026-12-27; on narrow arena tiles they no longer cover the camera buttons.
- [x] Only loaded chunks around the bot exist, so flying far away shows emptiness: keep flying within that area or say so on screen.
- [x] Sprint-jumping bots looked jerky (playback ran out of data, camera lagged the model in jumps).
- [x] The bot was often shown sitting although it was not riding (viewer side; the stale value in bot code is not fixed).

Ideas:
- [x] Show the chest / crafting table / villager window the bot has open (only furnaces today).
- [x] ~~Particles: block break, explosions, portal.~~ Not wanted (2026-12-26).
- [x] Sun, moon, stars, clouds, rain.
- [x] Player skins and better boats (boats, chest boats, bamboo raft).
- [x] Sign text, banner patterns, paintings and item frames. Done 2026-12-27 (paintings and items in frames were already in; added sign text, banner patterns, maps in frames). Checked with a made-up bot and on the test server (2026-12-27): real sign, banner, map and armadillo data come through unchanged. Not covered: banner patterns on shields and held banners, maps in death replays and in the hand, map markers.
- [x] Elytra spread while gliding and the armadillo rolls up and unrolls (2026-12-27, checked with a made-up bot; armadillo states and the gliding flag also on the test server). Armadillo peeking is not animated.
- [x] ~~Sound, off by default.~~ Not wanted (2026-12-26), particles neither.
- [x] Arena tile: deaths and run time per bot. Done 2026-12-27 (checked in a headless browser).

## Dashboard redesign (built)

- [x] Controls tab: every switch with explanation and key; no switch bar over the 3D view; slider shows 2, 12 and the chosen value.
- [x] Remove the Map tab, the path map in run reports and the Nether panel.
- [x] Replay of the last 20 s before a death, from the death log (needs recording on the server).
- [x] Chart under Stats: stage reached per run.
- [x] Cinematic camera (key 4), must not end up inside blocks.
- [x] Viewer mode that hides the whole interface (key H).
- [x] Pin on the current goal box: pinned, it stays visible in that mode.
- [x] No Hands switch: hands are always shown in 1st person.
- [x] Better "what the bot wants" box: what it is doing now and why, what the goal still needs (with counts), what comes next, the last few thoughts.

## Noticed while the live bot plays (fix later)

- [x] 2026-12-26: placing an extra furnace was refused by the server ("the block is still air") at -7 72 146, during Iron gear. Fixed 2026-12-27: a right click on the first furnace opened it instead of placing (now another side, or sneaking), and cells with a mob, the bot or a torch or flower in them are skipped. Checked on the test server.
- [x] 2026-12-26: Node warns about too many listeners right after connecting (11 login, 15 physicsTick); check for a leak. Checked 2026-12-27: the many listeners are a fixed set (limit raised in bot/session.js). One real leak, a death listener per life in bot/skills/moving/water-bucket.js, fixed; counts stay the same over 4 deaths.
- [x] 2026-12-26 15:52-16:02: hung for 10 minutes right after "Crafting furnace" (goal Armor) until the stall watchdog stepped in. The planks-crafted statistic climbed from 80 to over 9000 meanwhile (20 logs cut), so crafting loops silently and the statistic is wrong. Look at craft/table in bot/skills/crafting/craft.js. Fixed the same day: a craft that gives nothing is now an error, and Armor is not put off while the iron for it is in hand. Why the server did not take the craft is still unknown. Cause found and fixed 2026-12-27: items left in the 2x2 grid by a broken-off craft, or a window left open, make every later craft give nothing (both reproduced). craft.js now clears both before each craft and asks the server what it really got. That this was what happened in that run is likely, not proven.

- [x] 2026-12-26: furnace and crafting table get placed in the water. isFree() in bot/skills/building/build.js counts water as free, placeNearby() does not prefer dry cells, and cooking/crafting starts wherever the bot is (also while swimming: 16:20 "Running out of air", then "Crafting furnace"). furnaceBlock() also walks back to any furnace within 16 blocks, wet ones included. Fix: dry cells first, get out of the water before placing, skip flooded furnaces/tables. Fixed 2026-12-27: the bot goes to dry ground first, dry cells are preferred, flooded furnaces and tables are skipped. 3/3 from a pool on the test server.
- [x] Iron gear: smelting in 2 furnaces stopped after about 7 of 13 with "air cannot be dug" (probably the clean-up dig of a furnace block that is already gone, bot/skills/crafting/smelt.js); the rest was smelted on the retry. Fixed 2026-12-27: the clean-up skips a furnace that is gone, and ore in several stacks is counted in full. Why the block was gone is not known (probably a placement that never happened).
- [x] Two long falls while mining diamonds, both survived: 16:52 from y=41 to y=21, 16:54 from y=1 towards lava at y=-6. Cause (from the log): both were planned water-bucket drops ("Dropping 20/9 blocks"), which walk off the edge without a goal; the fall warning reported them as accidents. Fixed 2026-12-27: logged as planned, and no drop where lava is under or next to the landing.
- [x] 16:53 crafting table placement refused "the block is still air" at 478 4 298. 2026-12-27: covered by the placement fix above (furnace clicked, or cell occupied); not reproduced at that spot.
- [x] 16:58 "Crafting diamond_leggings gave nothing" (the new check caught it, the run went on). 2026-12-27: covered by the crafting fix above.
- [x] **Must be fixed:** the water bucket MLG does not work reliably yet, the last attempts all failed (user, 2026-12-26). Fixed 2026-12-27: steers to the middle of the landing column, sneaks while clicking; the dragon fight uses the same code. On the test server: 45/45 hard falls (old code 42/45), planned drops 8/8; End and overworld jumps off cages 10/10.
- [x] 18:42 "Crafting ender_eye gave nothing" with all 36 slots full: the eye is lost. Free a slot before crafting. To fix before the live bot is restarted. Checked 2026-12-27 with a full bag on the test server: a slot is freed first, as a last resort also second stone tools and spare blocks.
- [x] A pickaxe breaking in the Nether is not replaced (restock only works in the Overworld and only with cobblestone, not blackstone). Fixed 2026-12-27 (cobblestone or blackstone, right away). It still needs wood or sticks in the bag; without any it goes without.
- [x] 2026-12-27: walks that go wrong (stuck, no path, timeout, damage) are saved to data/failures/ and can be planned again offline or rebuilt on the test server (pathfinder/recorder.js, dev/bench/replay.js).
- [x] 2026-12-27: goals that cannot be reached are told early (pathfinder/search/enclosed.js): on 540 goals over real terrain no reachable one was called shut in, hopeless ones went from 475 ms to 12 ms on average.

## End (only once the bot gets through the Nether without problems)
- [x] Bow and 2-3 stacks of arrows, arrows through villager trading (fletcher). Worked in the live game.
- [x] Reach the caged crystals (blocks, ladders). Beaten on the test server; the dragon is only attacked once all crystals are gone.
- [x] Ideas: beds against the dragon, water bucket MLG, carved pumpkin, golden apples. Water MLG and golden apples done; no beds (not wanted). Carved pumpkin decided against (2026-12-27): it takes the helmet slot, the last nine test fights had no death by enderman but two by the dragon, and pumpkin and shears would have to be fetched first.

## Done overnight (2026-12-27)
- [x] Dragon fight faster: 6-7 minutes instead of 8.5-9 (test server, small sample), more damage per perch. Crits do not work on the dragon (Mojang MC-269611).
- [x] Boss health bar for the dragon on the dashboard and the arena.
- [x] Before the stronghold: 32 cooked food, portal room sealed, spawner broken, bed at the portal.
- [x] Water bucket MLG also used for jumping down from crystal columns.
- [x] Pathfinder faster: starts moving after 0.1 s (median), search core on typed arrays, about 4x the nodes per second of the evening before. The 10x target was not reached.
- [x] Web viewer: dragon, arrows, maps in frames, elytra, armadillo, signs, banners, fly buttons on the phone.
- [x] Superseded code removed (the old pathfinder too, later that day).

## Not planned
- Town of 2-4 bots in one survival world, with Claude as its director: dropped by the user (2026-12-27).
- Repairing ruined portals

## Mods (2026-12-27)

- [x] Mods in the world (Fabric): six mods tried on the test server, checks done. `mods/` is a library like `pathfinder/`. Not on the live server. Limits: docs/plan-mods.md, section 2 (2026-12-27).
- [x] Viewer builds missing mod assets by itself (no AI): checker for unknown things, build in the background, open pages change without a reload. Placeholders are listed in `assets/placeholders.json`. Before starting the viewer services: `npm run build` (2026-12-27).
- [x] Mods, how blocks, mobs and items look that are drawn by code: asked once from the real client (`mods/client-scraping`), all 215 blocks, 15 mobs and 19 items of the six mods. Way without a client tried, not used: docs/plan-mods.md, section 4 (2026-12-27).
- [x] Mods, optional: `node mods/refine` asks Claude what the slots of a window mean, checked and saved per mod version in `mods/refined/`. Off by default (`REFINE_AFTER_BUILD=1` for the viewer server) (2026-12-27).
- [x] Mods, recipes of any device: `bot.mods.make(item)` finds recipe and device, fills the slots, takes the result. Tried with two mods it was not built for: 6 of 21 and 11 of 26 types made, the rest gives a clear error or cannot be read. Limits: docs/plan-mods.md, section 6 (2026-12-27).
- [x] Mods: the viewer server asks the real client by itself how new mods look, after the ordinary pictures. One at a time, only with room, a failure is not repeated. `LOOKS_AFTER_BUILD=0` turns it off: docs/plan-mods.md, sections 1 and 4 (2026-12-27).
