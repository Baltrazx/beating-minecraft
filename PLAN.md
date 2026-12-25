# Plan: beating Minecraft with mineflayer

**Goal:** The bot kills the Ender Dragon on a vanilla 26.1 server, purely in survival, without
commands. One allowed shortcut: it may read loaded blocks directly (including ores inside stone).
A fixed planner makes the decisions. Watch it at https://mc.baltraz.dev (view only).

## Layout

| Folder | Purpose |
|---|---|
| `src/bot.js` | Connection, automatic reconnect, death |
| `src/brain/` | Planner, memory (`data/state.json`), thought log |
| `src/skills/` | Abilities: moving, mining, crafting, smelting, eating, fighting, building |
| `src/goals/` | The stages in order |
| `src/web/` | Dashboard: world, cameras, inventory, thoughts, progress |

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

## Web viewer

`prismarine-viewer` is pinned to GitHub (main), because the npm release does not support 26.1.
`npm run build` generates the textures and browser code.

## Server

- Vanilla or Paper **26.1** (Java 25).
- `online-mode=false` if the bot has no Microsoft account of its own. In that case do **not**
  expose the port publicly, or anyone can join under any name.
