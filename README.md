# beating-minecraft

A [mineflayer](https://github.com/PrismarineJS/mineflayer) bot that tries to beat Minecraft (26.1)
in survival, from the first tree to the Ender Dragon. It has its own pathfinder, can play on modded
servers, and shows what it does and thinks on a web page: https://mc.baltraz.dev (view only).

| Folder | What it is |
|---|---|
| [`bot/`](bot) | The bot: what it wants, what it can do, what it remembers |
| [`pathfinder/`](pathfinder/README.md) | Finds ways through the world and walks them |
| [`mods/`](mods/README.md) | Blocks, items, windows and recipes of a modded server |
| [`web-viewer/`](web-viewer/README.md) | The two web pages: dashboard and test arena |
| [`shared/`](shared) | Settings, and the official game client as a source of pictures |
| [`dev/`](dev) | Tools for development: benches, test runs, server console |
| [`docs/`](docs) | [Plan](docs/plan.md), [open ideas](docs/todo.md), [mods](docs/plan-mods.md), [notes on the pathfinder](docs/pathfinder-notes.md) |
| [`deploy/`](deploy) | systemd units and nginx sites |

Where things belong and how to work here is in [`CLAUDE.md`](CLAUDE.md).

## Run it

Needs Node 22 or newer and a Minecraft server of the version in `config.json`.

```
npm install
npm start            builds the pages, then starts the bot
npm run dashboard    serves the dashboard (a process of its own)
```

Server address, name and version are in `config.json`; `MC_HOST`, `MC_PORT`, `MC_USERNAME`,
`MC_AUTH`, `WEB_PORT`, `DATA_DIR` and `MODS` (folder of a modded server) go before it.

## Test it

```
npm test             offline, needs no server
npm run build        builds the pages into web-viewer/dist
```
