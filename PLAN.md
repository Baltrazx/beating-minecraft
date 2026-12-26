# Plan: beating Minecraft with mineflayer

**Goal:** The bot kills the Ender Dragon on a vanilla 26.1 server, purely in survival, without
commands. One allowed shortcut: it may read loaded blocks directly (including ores inside stone).
A fixed planner makes the decisions. Watch it at https://mc.baltraz.dev (view only).

## Layout

| Folder | Purpose |
|---|---|
| `bot/` | The bot itself; `index.js` starts it, `config.js` |
| `bot/bot.js` | Connection, automatic reconnect, death |
| `bot/brain/` | Planner, memory (`data/state.json`), thought log |
| `bot/skills/` | Abilities: moving, mining, crafting, smelting, eating, fighting, building |
| `bot/goals/` | The stages in order |
| `bot/scripts/` | Development helpers (`goal.js` runs a single stage) |
| `web-viewer/` | Viewer server, public dashboard and test arena page (see `web-viewer/README.md`) |
| `pathfinder/` | Own pathfinder, the default; `PATHFINDER=old` uses the library (see `pathfinder/README.md`) |
| `deploy/` | systemd units and nginx sites |
| `data/`, `dist/` | Bot memory and build output (not committed) |

**Principle:** Every stage has a check ("already done?", from inventory or memory) and an action.
The planner always takes the first open stage, so after a death or restart it resumes at the
right place. Between steps the reflexes run: eat, put on armor, fight, flee from creepers.

## Stages

| # | Stage |
|---|---|
| 1 | Wood: crafting table, wooden pickaxe |
| 2 | Stone: pickaxe, sword, axe, furnace |
| 3 | Food: hunt and cook |
| 4 | Iron: tools, shield, bucket, flint and steel |
| 5 | Iron armor |
| 6 | Diamonds: pickaxe, sword |
| 7 | Build and light a Nether portal |
| 8 | Nether: find a fortress, collect blaze rods |
| 9 | Ender pearls (Endermen, mostly in warped forests) |
| 10 | Craft Eyes of Ender |
| 11 | Locate the stronghold with the eyes, find the portal room |
| 12 | Bow and arrows |
| 13 | Fill the frame, enter the End, destroy the crystals, kill the dragon |

Current focus: everything up to the end of the Nether. Open ideas are in `todo.md`.

## Testing

Stages are tested one by one on a separate test server, where the starting situation is set up
with commands. The real run uses no commands.

- One stage with a second bot: `MC_PORT=25570 node bot/scripts/goal.js nether`
- Test server console: `node web-viewer/arena/console.js "time set day"`

## Web viewer

Each bot reports its own state to a separate viewer server; see `web-viewer/README.md`.
`npm run build` builds the pages, `npm run dashboard` and `npm run arena` serve them.

## Server

- Vanilla or Paper **26.1** (Java 25).
- `online-mode=false` if the bot has no Microsoft account of its own. In that case do **not**
  expose the port publicly, or anyone can join under any name.
