# Web viewer

Two pages, one server program:

| Page | Command | Port | Bots report to |
|---|---|---|---|
| Public dashboard (mc.baltraz.dev) | `node web-viewer/server/index.js dashboard` | 3000 | 3010 |
| Test arena (testmc.baltraz.dev) | `node web-viewer/server/index.js arena` | 3001 | 3011 |

```
bot process (publish.js) --TCP, localhost--> server/index.js --HTTP + WebSocket--> browser
```

It is one way only: nothing is read back by a bot. The one thing the server takes from a browser is
the chunk its free camera is at (`"x,z"`, two integers, rate limited), which only decides which
columns the server sends back; anything else is thrown away.

## Showing a bot

Scripts that use `createContext()` from `bot/context.js` show up on the arena page without
doing anything. For any other mineflayer bot add one line:

```js
require('<repo>/web-viewer/publish').attach(bot)
```

`bot/start.js` reports to the dashboard. `VIEWER=off` switches reporting off; `VIEWER_ARENA_FEED`
and `VIEWER_DASHBOARD_FEED` change the ports. Without a server running, a bot only tries to
reconnect now and then.

## Building

`npm run build` writes the pages to `web-viewer/dist`. The first run also generates the textures
and models (needs the `minecraft-assets` package, and git access to Mojang's `bedrock-samples`
for the mob models). Item models, their display transforms and the textures of held things come
from the official client jar of the version in `config.json`, downloaded from Mojang once into
`.cache/`. The default player skins, boat, sky and weather textures are copied from that jar into
`dist/assets/game` (`build/steps/extras.js`). `node web-viewer/build/index.js --assets` generates everything again, for example after a
Minecraft update or a change to `build/steps/blocks.js` or `block-flags.js` (plain `npm run build` keeps the existing assets). `npm run check:viewer` lists block states and entity types without a model or
texture.

## Controls

| Key | Effect |
|---|---|
| 1 / 2 / 3 | Third person, first person, free camera |
| 4 (Cine button) | Cinematic camera: orbit, side, overview, low chase and front, 7 s each |
| H (Hide UI button) | Only the game; H, Esc or the button in the corner brings the interface back (dashboard) |
| Space | Play or pause a death replay |
| W A S D, Space, Shift | Fly (free camera); drag to turn or pan, wheel to zoom |
| F | Free camera: mouse look as in the game (pointer locked, wheel changes the fly speed); F or Esc goes back to dragging |
| G | Free camera moves along with the bot (on by default) |
| B | Fullbright |
| C | See through what hides the bot |
| O | Debug overlays: path, goal, dug and placed block, attack target, names and HP |
| P | Figures: frame rate, frame time, draw calls, triangles, data rate |
| Arrows, Esc | Arena, one bot enlarged: next bot, back to the grid |

On the dashboard the switches, the render distance (2 to 12 chunks) and the list of keys are in the
Controls tab; the arena page has them in a bar over the picture.

URL parameters for measurements: `cull=0`, `greedy=0`, `frustum=0`, `occlusion=0`, `cutaway=0`,
`fullbright=1`, `overlays=1`, `stats=1`, `distance=N`, `scale=N` (fixed resolution), `events=0`.

## Dashboard

- **Goal box**: the current stage, what the bot is doing and why, what the stage still needs (with
  counts), the next stage and the last thoughts. All of it is reported by the bot
  (`brief()` in `bot/brain/commentary.js`); a part it does not report is left out. Phones show less.
  Pinned, the box stays while the interface is hidden.
- **Stats**: a chart of the stage reached by each of the last 20 ended runs.
- **Cinematic camera** (`client/scene/cinematic.js`): never inside a block and never without sight of the
  bot; where a shot does not fit, it moves in or picks another angle. `node web-viewer/test/cinematic.js`
  checks this in made-up worlds.
- **Death replay**: the server keeps the last 20 s of what the viewer needs (`server/replay.js`) and
  writes it to `<DATA_DIR>/replays` when the bot dies (at most 4 MB a file, 30 files, 48 MB; the oldest
  go first). Deaths with a recording have a button in the death log. Not reproduced: particles,
  sounds, open windows, changes of light and terrain more than a few chunks away.

## Motion

A busy bot's physics ticks do not keep pace with the wall clock: it drops some and delivers others in
bunches after pauses of up to half a second. The page therefore runs its own clock over the ticks
(`client/scene/track.js`), 150 ms behind the newest report, and up to 600 ms while reports come unevenly.
The camera follows jumps and falls exactly and only eases steps; the free camera stays level while the
bot hops.

## Free camera and terrain

- The free camera keeps its place and angle across a lost connection, a viewer server restart and a
  change of the render distance. In another dimension or world it starts above the bot again.
- The server keeps the columns the bot has left, packed, in memory only: at most 48 MB per server
  process (`VIEWER_MEMORY_MB`), the longest gone dropped first. A new dimension or world, or a new
  connection of the bot, starts empty. Kept columns show the world as the bot last saw it.
- The browser holds one render distance around one centre: the free camera once it is more than two
  chunks from the bot, the bot otherwise. Columns outside are removed and their buffers freed. Mobs
  and items are drawn only on columns that are drawn (at most the 120 nearest, up to 256 blocks).
- Places the bot has not been cannot be shown; the page says so.

## Skins

A player wears the skin whose texture address the Minecraft server sent (`bot.players[name].skinData`).
The viewer server fetches it itself, only from `textures.minecraft.net`, sends no name with the
request and serves it under its hash (`/skins/<hash>.png`). Without one (offline servers), or for the
old 64×32 layout, it is one of the game's default skins, chosen by UUID as the game does.

## Layout

| File | Purpose |
|---|---|
| `index.js`, `publish.js`, `protocol.js` | The part that runs inside the bot |
| `server/` | The viewer server: chunks and light, records, skins, dashboard data |
| `client/` | Browser code; `terrain/worker.js` and `terrain/mesher.js` build geometry off the main thread |
| `build/` | Textures, block, mob and item models, page bundles |
| `client/entities/items.js`, `client/entities/hands.js` | Held, worn and dropped items; the first person hands |
| `client/scene/camera.js`, `client/scene/cinematic.js` | The free and the cinematic camera |
| `client/scene/replay.js`, `server/replay.js` | Playing and recording the last 20 s before a death |
| `client/entities/hanging.js`, `client/terrain/signs.js`, `client/entities/maps.js` | Item frames and paintings, sign text and banner patterns, map pictures |
| `client/entities/boats.js`, `client/entities/skins.js`, `client/scene/sky.js` | Boats, player skins, sun, moon, stars, clouds, rain and snow |
| `client/ui/window.js` | The chest, crafting table or villager window the bot has open |
| `public/` | HTML, CSS, fonts |
| `dev/server-console.js` | Sends commands to the test server |
| `build/check.js`, `test/cinematic.js` | Coverage check for blocks and entities; cinematic camera check |

## Limits

- Only bots that report themselves are shown.
- Sign text is drawn in a system font, without the formatting of single words. Banner patterns are
  shown on placed banners only, not on shields or banners that are held. Maps are shown in item
  frames only, without their markers, and not in death replays. Capes are not shown.
- The sky is simplified: flat clouds, no sunrise glow, no lightning flashes. Snow or rain is chosen
  by the biome the bot is in. The paddles of the bot's own boat move when the boat does.
- A window that is open only for a moment stays on the page for about 1.5 s.
