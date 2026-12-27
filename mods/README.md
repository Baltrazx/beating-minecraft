# Mods

Lets the bot, the pathfinder and the viewer work with the blocks, items and windows of a modded
server, without code for single mods. Works with Fabric; how it does it, what was tried and what
does not work is in `docs/plan-mods.md`.

A folder of this project, like `pathfinder/`, not a package. It reads no settings of its own:
whoever uses it says where the server's folder is.

## Use it

```js
const mods = require('./mods')
mods.install('26.1', { folder: '/path/to/server' })   // before anything reads minecraft-data

const bot = mineflayer.createBot({ version: '26.1', ... })
mods.attach(bot)                                      // right after createBot

const window = await mods.openWindow(bot, block)      // { type, slots, data }
bot.mods.choose('Home')                               // an entry that is not a slot, needs an adapter
await bot.mods.make('beetroot_soup')                  // in the device within reach that does it
```

The folder needs `mod-data.json`, which the companion mod writes at every start of the server, and
the jars in `mods/`:

```
mods/companion/build.sh <server folder>    puts beater-companion.jar into its mods/
```

Without a folder `install` returns null and nothing changes.

| Call | What it does |
| --- | --- |
| `install(version, { folder })` | Adds the mods to minecraft-data. Once per process and in every worker thread; returns `{ folder, data }` |
| `installed` | What `install` returned, or null |
| `attach(bot)` | Connects as a modded client; adds `bot.mods` and the event `modWindow` |
| `openWindow(bot, block)` | Opens a block's window and waits until its contents are known |
| `registerAdapter(namespace, windows)` | What one mod needs beyond the general, see below |
| `adapterOf(type)` | The adapter of a window like `waystones:waystone_selection` |
| `registerMaker(type, make)`, `byHand` | How a recipe type without a window is done, see below |
| `modsKey(folder)`, `jarsIn(folder)` | Which mods these are |
| `keyOf(folder)` | The same and what is known of their looks: another key means other pictures |

`bot.mods` has `window` (the open window or null), `entries()`, `choose(name or function)`,
`make(item, options)`, `recipes(item)`, `send(channel, data)`, `folder` and `layout` (the block states of this server, for the viewer).

## Adapters

Slots work for every mod. Lists and buttons a mod draws itself are guessed as text; to press one,
say what the rows are and what a click sends:

```js
mods.registerAdapter('demo', {
  machine: {                                          // the window demo:machine
    entries: ({ data }) => data.programs.map((p) => ({ id: p.id, label: p.name })),
    choose: (mods, entry) => mods.send('demo:start', Buffer.from([entry.id]))
  }
})
```

`adapters/waystones.js` is the one that comes with it.

## Making things in devices

```js
await bot.mods.make('farmersdelight:apple_cider', { block, count: 1, timeout: 60000 })
// { item, count, recipe, block, ms, slots }
bot.mods.recipes('iron_ingot')        // all known ways, with their devices
```

Finds a recipe the inventory is enough for, opens the block (or the nearest one within reach that does this
type), puts in ingredients, fuel, bowl or tool, waits, takes the result, takes the rest back, closes.
It does not walk, and does not craft what is missing. The bot's own goals do not use it yet.

What it cannot do is an error with a `reason`:

| `reason` | Meaning |
| --- | --- |
| `no-recipe`, `no-device` | No recipe, no such block here, or it is not known which block does it |
| `missing` | Ingredients, fuel, a bowl or a tool are not in the inventory |
| `unsure` | It is not certain which slot is for what. Nothing was clicked |
| `busy`, `full` | Something is in the device already; no room in the inventory |
| `no-window` | The block opens no window |
| `stuck` | All is in, but it does not run or finish. The message names what the recipe and the device's code mention: heat, energy, fluid, more blocks |

Which slot is for what comes from the server: the companion asks each slot of an opened window once which
items it accepts (`Slots.java`). `slots.js` compares that with all recipes of the device, then with where the
slots lie, and only then with the answers of `mods/refine`.

Some types are done in the world, by clicking the block with the things (cutting board, campfire). Nothing in
the data says so, and such a click can also place a block. They are named one by one, in `index.js` or outside:

```js
mods.registerMaker('demo:chopping', mods.byHand)      // or a function (bot, job) of your own
```

`making` in `mod-data.json` (format 2) holds `recipes`, `types` and `fuels`:

| Key | What it holds |
| --- | --- |
| `recipes` | `id`, `type`, `ingredients` (`items` to choose from, `count`), `results` (`item`, `count`, `chance`, `remainder`), and if there is one `pattern` (`width`, `cells`: where each ingredient lies), `container`, `tool`, `time`, `experience`, `fluids`, `energy`, `other` |
| `read` of a recipe | `full`, `partly` (`missing` says what) or `no` (`why` says why) |
| `types` | How many were read `full`, `partly`, `no`; `devices`, and what the device's code `mentions` |
| `fuels` | Ticks each item burns |

The game's own crafting is not in there, `bot.craft` does that; only special kinds of it are listed.

## Another mod loader

`connection/fabric.js` holds all that is about Fabric in the connection: `{ handshake, channels, opened }`.
NeoForge would be a file next to it, listed in `LOADERS` in `connection/plugin.js` and named by `loader` in
`mod-data.json`, plus an entry class next to `FabricEntry.java` in the companion.

## How things look

Most mods ship ordinary model files, which the viewer's build reads. What is in a format of the mod's
own, drawn by its code, or a mob is told by the game itself:

```
node mods/client-scraping <server folder>    once per set of mods, about 80 s, up to 1.1 GB of memory
```

The viewer server does this by itself for mods it does not know, after it built the ordinary pictures.
`LOOKS_AFTER_BUILD=0` turns that off. It waits while the machine has no room and tries a set of mods that failed
only once. It starts the real client in a container without a network and without an account and writes
`mod-looks.json`; how is in its own `README.md`. Without the file everything still works:
such blocks are boxes, such mobs and items the checker.

`mod-looks.json` says nothing about where it comes from, so something else may write it too:

| Key | What it holds |
| --- | --- |
| `format` | 1 |
| `blocks` | By name: `states`, the shape for each state in the order of the registry, instead of the model files; `drawn`, the same for what a block entity draws on top. Only blocks whose files do not say it |
| `items` | By name: `shape`, and `display` with the nine numbers of a model file (rotation, translation, scale) for each place |
| `mobs` | By name: `draw` (`nothing`, or `item` for thrown things), or `texture`, `scale` and `root`: a part with `at` (x, y, z in pixels, y down, three angles), `cubes` (sides with the normal `n` and corners `v`: x, y, z, u, v), `parts`, `hidden` |
| `shapes` | Lists of faces, named above by their number, -1 for nothing. A face has the texture `t`, the corners `c` (four times x, y, z in blocks and u, v from 0 to 1, counterclockwise from outside), and maybe `cull` (the side that hides it) and `color` |
| `failed` | What could not be asked, and why |

The build checks every value, as the file was written while code of mods was running.

## What the windows mean

Optional, asks Claude through the `claude` command. Without it slots simply have no names.

```
MODS=<server folder> node mods/refine [mod] [--limit n] [--list]    --list only says what would be asked
```

Takes the windows that were open at least once, except plain chests and those with an adapter: their
picture, slots, numbers and a digest of their code (`Menus.java`). One question each, about 10,000
tokens in and 1,000 out, 5 to 10 s; at most 10 in a run (`--limit`, never over 20). A wrong answer gets one more try and
is then noted as refused. Answers are data in `refined/<mod>-<hash of its jar>.json`: a title, slots
(`role`, `name`), numbers, buttons (only described) and where stored items lie. Delete the file to
undo it; the same version of a mod is not asked about twice.

`REFINE_AFTER_BUILD=1` lets the viewer server do this after it built pictures for new mods, at most
5 questions. Off by default.

Files of mods may hold text aimed at an AI. So Claude runs without tools, MCP servers, skills,
settings and memory, in an empty folder, and `claude.js` stops if it reports to have any. Every value of
an answer is checked, texts are short plain words.

## Files

| File | What it does |
| --- | --- |
| `index.js` | The calls above |
| `registry.js` | Writes blocks, items, entities and recipes into minecraft-data |
| `connection/plugin.js` | `bot.mods`: windows and packets |
| `connection/fabric.js` | The handshake of a Fabric client |
| `making/make.js`, `making/slots.js` | `bot.mods.make`, and which slot is for what |
| `making/by-hand.js` | Devices without a window |
| `describe.js` | An open window in the form the pages show |
| `connection/packet-buffer.js` | The basic types in packets of mods |
| `client-scraping/` | Asks the real client how things look |
| `refine/`, `refined/` | Asks Claude what the slots of a window mean, and its answers |
| `companion/` | The server mod that writes `mod-data.json` and describes windows |
| `dev/modded-server.sh` | The small test server, only reachable from this machine |
| `test/made-up-mod.js`, `test/refine.js`, `test/client-scraping.js` | Need no server, no Claude and no docker |
| `dev/waystones.js`, `dev/mod-recipes.js` | Need the test server. The second tries one recipe of every type of any mod: `MODS=<folder> node dev/mod-recipes.js [part/of] [power source block]` |
