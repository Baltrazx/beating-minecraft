# Working on beating-minecraft

A mineflayer bot that plays Minecraft 26.1 in survival up to the Ender Dragon, with its own
pathfinder, a mods library and a web viewer. Node 22, CommonJS, no TypeScript. `README.md` says how
to run it, `docs/plan.md` what the stages are.

## Where things belong

```
bot/                 the bot itself
  start.js           the live bot: connects, reconnects. session.js is one connection
  context.js         puts a bot together (also for the tools in dev/)
  brain/             what to do next: planner, danger, stall detection, comments
  goals/             one file or folder per stage: overworld, nether/, archery, end/
  skills/            what a goal is made of: building, crafting, fighting, gathering, moving, surviving
  records/           what is written down: memory, log, history, stats, containers
  fixes/             corrections of mineflayer
pathfinder/          world/ (blocks, grid), search/ (worker), walking/, physics/
mods/                connection/, making/, adapters/ (single mods), companion/ (Fabric mod, Java),
                     client-scraping/ and refine/ (looks and windows), refined/ (their results)
web-viewer/          publish.js (in the bot's process), server/, client/ (browser), build/, public/
shared/              used by several parts: config.js, client-jar.js
dev/                 tools started by hand: bench/, blaze/, run-goal.js, server-console.js, mc-mods.sh
docs/                plans and notes. The README of a part stays with the part
deploy/              systemd units and nginx sites
data/                everything written at run time, never committed
```

What does not belong there:
- `bot/skills/`: decisions about the course of the game (`goals/`, `brain/`)
- `pathfinder/`: anything that knows goals of the game or the bot's memory
- `mods/`: code for one mod outside `adapters/`; reading settings (the caller gives the folder)
- `web-viewer/`: anything that steers the bot. It only shows
- `shared/`: things that only one part uses
- `dev/`: anything the live bot needs. Nothing outside `dev/` loads from it

## New files

- Put a file in the folder of its topic, not in the root of a part. A new folder needs several files.
- Names: lower case, whole words, with hyphens (`water-bucket.js`). The folder is not repeated in
  the name. The entrance of a folder is `index.js`.
- Tests go in `test/` of the part and end in `.js`; `npm test` takes every `*/test/*.js`. They need
  no server. What needs a server goes to `dev/`.
- Output of tools goes to `data/`.

## From one part to another

Only through the other part's `index.js`: `require('../pathfinder')`, not a file inside it.
`shared/` may be used by all; tests and `dev/` may reach inside. Exceptions that still exist; add no
new ones:
- `web-viewer/publish.js` loads files of `bot/records/` and `bot/brain/` by a path made at run time,
  and goes without them if they are missing. A search for `require` does not find these, so look
  there when renaming them.
- `mods/refine/index.js` and `web-viewer/build/sources/mod-files.js` use each other's part
  (`mods/refine/store.js`), and refine starts `web-viewer/build`.
- `web-viewer/server/pictures.js` loads `mods/client-scraping` and starts it and `mods/refine` as
  programs.

`mods.install()` and `DATA_DIR` have to be set before anything reads minecraft-data or the memory.
That is why `bot/index.js` loads its parts only when asked.

No file in `bot/` requires another in a circle, also not inside functions; keep it that way. Goals
build on skills, and among the skills walking (`moving/move.js`) is at the bottom, then digging, then
building, collecting and crafting. What a lower file needs of a higher one is handed in through `ctx`:
`ctx.skills` (`context.js`), and `ctx.checkFood` and `ctx.reserved`, which depend on the running goal
(`brain/planner.js`).

## Run, test, build

```
npm test                              all offline tests
npm run build                         pages into web-viewer/dist (--assets: textures and models too)
npm run check:viewer                  block states and entities without a picture
node dev/run-goal.js nether           one goal with a second bot (MC_PORT=...)
node dev/bench/run.js --only flat     pathfinder courses on mc-dev, the test server
node dev/bench/replay.js              recorded trouble of the pathfinder again, offline
node dev/blaze/run.js check           the blaze fight offline; "run" fights on mc-dev, the test server
node dev/server-console.js "..."      console of mc-dev
dev/mc-mods.sh start|stop|reset       modded server, then dev/waystones.js, dev/mod-recipes.js
```

The tools that need a server use its operator rights and change its world: never point them at the
server of the live run. Set `DATA_DIR` for a bot of your own, or it writes into the live bot's memory.
Test servers in the panel, both only reachable from this machine:
- `mc-dev` (172.18.0.1:25610) is the main one: everything is tested there, except mods.
- `mc-mods` (172.18.0.1:25630) is for everything about mods and may be reset at any time. Bots get its
  mods from `data/mc-mods`, written anew at every start because the block numbers change.

Together with the server of the live run they do not fit into the memory: two at a time, stop what is
not needed.

## Rules

- English in code, comments, documents and on the pages.
- The live bot plays in survival. It reads loaded blocks, also inside stone, and asks `/locate` for a
  village and a fortress; no other commands.
- When something is replaced, the old code goes.
- Never commit `data/`, `.env`, `dist/`, `.cache/`, jars or files of the game.
- The units in `deploy/` are installed as copies in `/etc/systemd/system`: change both.
- When you move or rename a file, search for its old name as text too: documents, comments, units
  and paths put together with `path.join`.
