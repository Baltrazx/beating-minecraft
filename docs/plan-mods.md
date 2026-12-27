# Plan: mods in the world, the bot and the web viewer

Status 2026-12-27: works, tried with six Fabric mods for Minecraft 26.1.2 on a separate test server.
Off unless `mods` is set in `config.json` (or `MODS=<server folder>`). Not committed, not used on the live server.
How to use the folder as a library: `README.md`.

**Goal.** Drop a mod into the server and the bot can join, walk, mine, place and craft with it, and the viewer
shows its blocks, items and windows, without writing code for that mod.

## 1. How it fits together

```
 server + companion mod ── writes mod-data.json at every start (blocks, states, shapes, items, recipes, language)
        |        └──────── sends every opened window as plain JSON to the bot
        |
   mods/index.js install() ── adds that data to minecraft-data: bot, pathfinder and viewer all know the blocks
        |
   mods/connection/plugin.js attach() ── answers the Fabric handshake, keeps the open window
        |
   web-viewer/server/pictures.js ── notices blocks without pictures, builds them in the background
   web-viewer/build/sources/mod-files.js ── reads models, textures and window pictures out of the mod jars
   mods/client-scraping/ ── started by pictures.js, once per set of mods: the real client says how the rest looks
   mods/refine/ ── by hand, optional: Claude says what the slots of a window mean
   web-viewer/server/mod-states.js ── translates block numbers, they change at every server start
```

The companion is our own small server mod. It asks the running game instead of guessing from the jars, which is
why it needs no knowledge of a single mod.

**Pictures by themselves.** When a bot reports blocks the viewer has no pictures of, the page shows them as the
game's pink and black checker. The server starts `build.js --assets-only` as a child (nice 19, one at a time,
at most 1000 MB, `VIEWER_BUILD_MB`, and 15 minutes). It writes into a new folder that replaces the old one at the
end. Open pages then change column by column, without a reload. A build that fails is logged once and tried
again only when the mods change or the viewer server restarts. What stays a placeholder is in `dist/assets/placeholders.json` and in the log.

**And the rest by itself too.** After that build the viewer server starts the real client once for a set of mods it has no
`mod-looks.json` for (`mods/client-scraping --auto`), then builds the pictures a second time with it. If the file is there
already, there is one build only. Without mods it never starts. `LOOKS_AFTER_BUILD=0` turns it off.
- One at a time on the whole machine, also with several viewer servers. It needs 3.8 GB of free memory and a machine less than 60 % busy;
  else it is tried again every 2 minutes.
- Mods it failed with are left alone until they change (`mod-looks.failed.json`). Without docker or a download: one line in the log
  until the server restarts. The boxes and checkers stay.
- Builds and the client run take turns: a second set of new mods waits until the client is done, 1 to 4 minutes.

## 2. What works by itself, and what does not

| Part | New mod works without code? |
|---|---|
| Joining the server | yes (Fabric) |
| Blocks in the bot and pathfinder: shape, hardness, tool | yes |
| Items, normal crafting recipes, names | yes |
| Blocks and items in the viewer that use normal model files | yes |
| Pictures in the viewer after adding a mod | yes, by itself |
| Window of a block: title, slots, items | yes, if the server knows where the slots are |
| Picture of the window | if it is named like the window or its code names it (after `mods/refine`), else a plain grey panel |
| Stored items of storage terminals | yes (Tom's, Refined Storage); below the window if the picture has no frames for them, in the right place after `mods/refine` |
| Windows whose slots the client places (Refined Storage grid) | yes, the player's slots are found in the picture |
| What a slot is for | after `mods/refine` |
| Windows drawn by code (lists, buttons, sliders) | texts are guessed, no exact look |
| Pressing such a mod-specific button | **no**, small adapter (Waystones: 39 lines) |
| Blocks in a model format of the mod's own (Refined Storage: 115) | yes, after `mods/client-scraping`; else boxes |
| Blocks drawn by the mod's own client code (e.g. coloured runes on sharestones) | yes, after `mods/client-scraping`; not what depends on contents or neighbours (arms of cables, disks, text on signs, open lids) |
| Own recipe types (e.g. cooking): reading them | yes, if items go in and come out; what stays unclear is marked |
| Making things in such a device | mostly, `bot.mods.make`: section 6. Not used by the bot's goals yet |
| Mobs of a mod | yes, after `mods/client-scraping`, without animations of their own; else a checker box of the right size |
| Knowing what a block is good for | **no**, needs a skill or the Claude director |
| NeoForge | not tried; needs its own handshake and entry class |

## 3. What was checked

On a real server with a real bot, pictures looked at in a real browser (software rendering):
- `dev/waystones.js` passes in one go: craft, place, name, walk, open, travel with Waystones.
- Farmer's Delight: cooking pot window, canvas signs (standing, hanging and on a wall, seven colours). Giving the bot all 1,885 recipes causes no error.
- Four more mods without any code for them: Macaw's Furniture, Tom's Simple Storage, Refined Storage,
  Friends & Foes. No block texture or model missing in the log, one item without a picture (listed). Only their blocks and one or two windows were looked
  at; the bot has not crafted or worked with them.
- The swap with an open page, once with two mods and once with six (free camera and cooking pot window open).
  Nothing goes black, the camera stays, window and items change too.
- Dashboard page and the replay of a death, also with pictures of other mods than on the day of the recording.
- Without mods the viewer's files are as before, apart from the added checker (one texture layer, one state)
  and the heavy core, which had a wrong picture as an item.

| | Two mods | Six mods |
|---|---|---|
| Blocks | 164 | 1,284 |
| Block states with the game's own | 36,148 | 51,680 (at most 65,535) |
| Build on its own | about 27 s | 36-84 s |
| Build in the background, beside a software-rendered browser | 85 s | 126 s |
| Memory of the build | 329 MB | 554-579 MB, about 680 MB with `mod-looks.json` |
| Pages done after the new folder is there | 3.7 s | 3.5 s |
| Longest frame during the swap (software rendering) | 0.7 s | 0.7 s |

## 4. How things look: three ways

| | Real client (**in use**) | Same code without a window (tried) | Jars only (tried, removed) |
|---|---|---|---|
| Blocks in own formats or drawn by code: 215 | 215 | 215, all equal to the client's | 0 |
| Items: 19 | 19 | 19, all equal | 0 |
| Mobs: 15 | 15 | 15, all equal | 13 to 14 with the same boxes, textures only guessed by name |
| Time | 73-81 s | about 48 s in Java | about 24 s, mobs alone |
| Memory | 1,003-1,029 MB | 888 MB | not measured |
| Own code beside the shared `Looks.java` (445 lines) | about 170 lines and an image of 1.1 GB | 142 lines instead of the start in a display | a second implementation |

- **Is there a general way without a client?** Yes, but it is the client without its window. A mod's shapes
  are the result of its code, so that code has to run, and with it the mod loader (Fabric's own calls only exist
  after its mixins), the game's jar and its reload of models. Reading class files without running them
  only shows names and constants: which class belongs to which mob, which texture is named. That is not enough for one shape.
- **What it costs.** The prototype builds an empty `Minecraft` object and fills in by hand what mods ask for. It took five attempts
  for six mods; 68 signs were missing until the font was there. A new mod can ask for the next empty field, and a new
  game version can move all of them. The real client has none of these holes.
- **Recommendation: keep the real client.** It runs once per set of mods, so 30 s and 140 MB less do not pay for that risk.
  Both write the same file through the same `Looks.java`, so a later change replaces only the start.
  NeoForge needs another loader start and entry class either way.
- The prototype is not part of the code (`data/client-scraping/prototype-without-client/`, not in git). Equal means: compared with
  the six mods here, nothing else.

**Started by itself, for real** (six mods, no `mod-looks.json`, a page left open the whole time, software rendering):

| | Run 1 | Run 2 |
|---|---|---|
| First build: checker to ordinary blocks | 136 s, 557 MB | 90 s, 576 MB |
| The client | 76 s, 1028 MB | 62 s, 1022 MB |
| Second build: special blocks and mobs | 134 s, 658 MB | 122 s, 655 MB |

- The page was never loaded again. Least free memory in run 1: 5.5 GB. Pictures of run 2: `data/mod-pictures/auto-1` to `auto-3`.
- In run 1 the page still showed the checker 13 s after the first exchange, in run 2 everything was there in the first picture (9 s).
  The machine was busier in run 1; the exact cause was not looked for.
- First use without the files (114 MB): 75 s in all. The image came out of docker's cache there, a new machine takes longer.
- The answer is the same as the one made by hand, but for the floating item of 18 portstones, which bobs.
- With real docker: a second one waits, one that is ended takes its container with it. After a kill the container goes on
  for at most 4 minutes, until then others wait.

## 5. What Claude adds

Tried with four windows, checked against the game's own code and pictures.
- Worth it: where stored items lie in the Refined Storage grid (the picture has no frames), what the slots of the
  cooking pot are for, its progress as a percentage. No gain: plain chests (not asked).
- Sonnet and not Haiku: Haiku took the controller's redstone setting for its energy, called the pot's display slot an output and wrote about
  three times as much. The checks cannot find such mistakes, they only see form, numbers and places.
- One right name on a wrong value: `active` of the grid is false on the server while it works. Yes and no
  fields are therefore neither asked about nor shown.
- 11 questions for all of this, 90,000 tokens in, 18,000 out, 104 s. None was refused in the real runs; the refusals are
  only tested with a made up `claude`.
- Not used for shapes, those come from the client.

## 6. Recipes of any device

The companion reads all recipes the server has, except normal crafting. `bot.mods.make(item)` uses them. No code names a mod, apart
from one line per type that is done without a window.

**Reading.** First what the game asks of every recipe (what to place, what to show), then its own JSON. Names decide what a
value means; a name that is not known is listed as missing, not guessed. All 439 recipes of the game's own device types that
name their items (smelting, blasting, smoking, campfire, stonecutting, smithing) are the same as in the original files.

| Types | Read fully / partly / not | Made by the bot |
|---|---|---|
| Furnace, blast furnace, smoker, campfire, smithing table | all | yes, one each |
| Stonecutter | 275 / 0 / 0 | no: needs a button, said as an error |
| Farmer's Delight, cooking pot | 25 / 3 / 0 | yes, with bowl or bottle |
| Farmer's Delight, cutting board | 51 / 62 / 0 | yes, through `byHand` |
| Energized Power, 21 types | 7 types fully, 5 partly, 9 not | 6: alloy furnace, crusher, metal press, compressor, assembling machine, sawmill |
| Tech Reborn, 26 types | 18 types fully, 1 partly, 7 not | 11: alloy smelter, chemical reactor, extractor, grinder, assembling machine, compressor, wire mill, electrolyzer, rolling machine, canning machine, centrifuge |

"Not" are mostly devices that only turn fluids, or an item into energy.

**How general is it?** The last two mods were not looked at before.
- Energized Power: reading worked at once, making did not work for a single type. Each time it said it was unsure and clicked nothing.
  6 types after general fixes.
- Tech Reborn, with those fixes: the bot could not even join, the mod turns away clients that do not know its channels. The bot now
  names the channels of all mods. After that 10 of 19 readable types worked at the first try.
  One more after two fixes. One of them was a real mistake: gaps in a pattern were lost, so a bucket would have been laid out wrong.
- The other 8 of Tech Reborn: 7 are machines of several blocks (all inputs went in, then the error `stuck`), 1 is an item and no block.

**Slots.** The question which items a slot accepts goes to the mod's own code, so it could change something. The companion compares window,
cursor and inventory before and after; a window where anything differs is never asked again. It did not happen in any window here.
Things outside the window (the world, other players) are not compared.

**Limits**
- Heat, energy, fluid, machines of several blocks: the bot does not provide them. It notices that nothing moves and names what the code mentions.
- Which types are done in the world is not in the data: one `registerMaker` line each.
- Of each type one recipe was tried, not all. Power came from the mods' endless test blocks.
- Reading adds 1 to 2.5 s to the start of the server.

## 7. Still open

1. Not tried: a phone or a real graphics card during the swap (both sets of pictures are in memory for some
   seconds), an open chest lid during the swap, a build that runs into the memory limit on a real server.
2. `web-viewer/dist` has to be built once with this code before the viewer services start again
   (`npm run build`; `npm start` does it by itself).
3. The progress of the cooking pot was only seen while it stood still.
4. The automatic client was not tried under the services themselves (`CPUQuota=25%` makes the builds slower, not the container).
5. The six mods are the only ones `mods/client-scraping` was tried with. One item has no picture in its mod (`farmersdelight:debug_pumpkin_pie`).

## 8. Effort

| Step | Size |
|---|---|
| Base for Fabric | done |
| Another Fabric content mod | drop in the jar, restart the server |
| Mod with its own buttons | one adapter file |
| Device without a window | one line, if clicking with the things is all it needs |
| Blocks drawn by code, mobs | nothing, the client is asked by itself |
| NeoForge | new entry class and handshake, the rest stays |
| Big modpack | blocked here: RAM, and the viewer and pathfinder hold at most 65,535 block states |

RAM is the real limit on this host: 16 GB, no swap. The trial server may take 5 GB, about 0.8 GB
with the first mods. Never run it together with both other Minecraft servers.

## 9. Use it

```
mods/companion/build.sh data/mc-test           build the companion, then dev/mc-test.sh add data/mc-test/mods/beater-companion.jar
dev/mc-test.sh start|stop|reset|log      trial server, 172.18.0.1:25630, its mods are copied to data/mc-test
node mods/test/made-up-mod.js          no server needed
node mods/client-scraping data/mc-test         how blocks, mobs and items look, by hand
MODS=data/mc-test node mods/refine --list      what Claude would be asked about windows
node mods/test/client-scraping.js  its automatic start, with a made up docker
node mods/test/refine.js           no server and no Claude needed
node dev/waystones.js             needs the trial server
MODS=data/mc-test node dev/mod-recipes.js      one recipe of every type of the mods, needs the trial server
node web-viewer/test/pictures.js   the build in the background, no server needed
MODS=data/mc-test node web-viewer/build/index.js     viewer assets by hand
```

After a new mod: restart the server (writes the data) and the bot. The viewer builds the pictures by itself.
Blocks and mobs that stay boxes or checkers: the viewer server's log and `mod-looks.failed.json` say why.
