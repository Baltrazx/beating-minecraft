# Pathfinder

Our own replacement for mineflayer-pathfinder. It offers the same `bot.pathfinder` calls and
events the skills use. It is the default; `PATHFINDER=old` goes back to the library.

## Parts

| File | What it does |
| --- | --- |
| `world/block-kinds.js`, `world/blocks.js` | Every block of the game by kind, and per block state its geometry from the collision boxes |
| `world/grid.js` | A copy of the loaded world in shared memory |
| `search/worker.js`, `search/search.js` | A* in a worker thread, so planning costs no physics ticks |
| `search/pages.js` | What the search keeps in typed arrays: the cells it has looked at, the places reached and their queue |
| `search/warmup.js` | A few searches on a made-up world in a new worker, so that the first real one runs compiled code |
| `goals.js`, `movements.js` | The goals and settings the skills use |
| `walking/executor.js`, `walking/straight-line.js` | Carries a path out tick by tick |
| `physics/swim.js` | Sprint-swimming, which mineflayer's physics does not have |
| `walking/jump.js` | Plays a jump through with the game's physics before it is taken |
| `physics/scaffolding.js` | Teaches mineflayer's physics scaffolding: walked into, climbed, sunk through, stood on |
| `walking/speed-bridge.js` | Fast bridging in a straight line, see below |
| `search/enclosed.js` | Is a goal shut in, or nowhere to stand on? Asked by the search so that it gives up early |
| `recorder.js` | Flight recorder: terrain, goal and rules of a walk that went wrong |
| `index.js`, `plugin.js` | The entrance, and the plugin itself |

## Bridges

A bridge is planned as straight as the ends allow: a change of direction between two bridge steps
costs extra (`TURN` in `search.js`), so a goal off to one side gets an L, not a staircase. A search
that carries on from a partial path is told which way the bridge under way runs.

`speed-bridge.js` is the players' shift (ninja) bridge: backwards and to one side with the camera
turned 45 degrees, sneaking only at the end of each block. Sneak is let go only for a tick after
which the bot, with every key released, still rests on confirmed blocks. About twice as fast as the
sneaking bridge (39 blocks in 18 s against 36 s, walk included). It stands at the very edge, so by
default it is used only where a fall costs nothing (solid ground or water within three blocks).
`movements.speedBridge = 'always'` (or `PATHFINDER_SPEEDBRIDGE=always`) uses it over drops and lava
too: no falls under lag, late ticks or lost placements, but a push of 0.15 to 0.25 blocks from
outside can take it off where the sneaking bridge holds. `false` turns it off.

## Swimming

`swim.js` adds the game's swimming: sprinting with the head under water lays the body flat (it fits
a gap one block high), moves about twice as fast and steers up and down by the look. The test server
takes it without corrections and reports the swimming pose itself. `executor.sprintSwim` cruises
with the eyes just clear of the surface, so no air is used in open water; it sets the look from the
vertical speed wanted, because aiming straight at the goal makes the bot porpoise. Before the air
runs short on the way to the next open surface it comes up. `PATHFINDER_SWIM=off` turns it off; it
also needs food above 6.

A bank whose top is more than a block above the water surface cannot be climbed from the water, as
in the game: the bot puts a block in the water to stand on (`raft`) if it carries one, or digs a
step. Before digging afloat it gets out of the swimming pose and the head out of the water, which
makes the digging five times faster.

## Safety rules

Every rule comes from a death or a stuck bot.

| Rule | Where |
| --- | --- |
| No diagonal past a corner, the server pulls the bot back | `search.js`, diagonals |
| Never dig next to lava, or let water flow in | `costToBreak` |
| Nothing dug under gravel or sand, or holding a stalactite | `costToBreak` |
| Never dig containers, beds, spawners, portals; never undo a block just placed | `block-kinds.js` (`noBreak`), `costToBreak` |
| Ores are not dug with a tool that loses the drop, unless there is no other way | `costToBreak` |
| Cactus, berries, fire, campfire, magma, powder snow, dripstone, lava are kept away from | block flags, `penalty`, `scorches` |
| Drops of three at most, two at low health (set by the skills) | `maxDropDown` |
| Planned water drops only when fit, onto a whole block, far from hostiles | `bucketDrop`, `skills/moving/water-drops.js` |
| Penalties for edges, lava, diving and danger spots | `penalty`, `zoneCost` |
| Sneak while bridging; no sprint beside lava or a Nether edge | `executor.steer` |
| A sprint jump is taken only if its simulation stays on the path, on harmless ground, and gets further than running | `jump.js`, `worthIt` |
| A step is jumped with or without the sprint boost, or a tick later, so that the bot does not fly into its face | `jump.js`, `takeoff` |
| Stop before a deep edge nobody meant to cross | `guardEdge` |
| Hold against the current while digging, stay up if the block is not below | `executor.tick`, `dig` |
| Caught in lava or fire with no path: make for the nearest safe footing | `plugin.js`, `escape` |
| Slow down and do not sprint onto a step with a second drop behind it, or one that changes height beside something that hurts | `search.js`, `careful`, `executor.steer` |
| Fire, lava or a bush that appears on the way, or under a straight line in hand: stop and plan again | `plugin.js`, `changed`, `checkLine` |
| Lava that has only just arrived is still spreading: four blocks are kept from it for 8 s | `plugin.js`, `spreading` |
| A gap jump in the air is finished, also when the goal is taken away | `plugin.js`, `halt`, `land` |
| No search from mid-air (a correction, a shove): wait for ground, two seconds at most | `plugin.js`, `midAir` |
| Jumps round a corner only over gaps where a miss costs nothing | `search.js`, `cornerJump` |
| Stuck means no next step reached; after four tries the goal fails with a reason | `watch`, `replan` |
| No path is never reported as arrival | `plugin.js`, `fail` |

The cost of a way does not know food, mobs or light; those stay with the skills.

## Setting off early

A search for a new goal hands out the first few steps after about 45 ms (`early`), as far as all of
the best candidates agree on them, and goes on searching; the full path is joined to the steps
already walked. `PATHFINDER_EARLY=off` turns it off. Measured over 28 goals on the test server, the
first control input came after 146 ms in the median (before: 325 ms), p90 201 ms (1275 ms).

## Goals that cannot be reached

Before a search the goal is looked at (is there anything to stand on?), and once it has looked at
768 places a flood from the goal asks whether it is shut in (`enclosed.js`). Both err towards
"reachable": only lava and unbreakable full blocks count as walls, unloaded chunks as unknown. The
answer is `noPath` with `hopeless: true`. `rules.enclosedCheck: false` turns it off.

## What goes wrong is kept

A walk that gets stuck, times out, finds no path, or costs health (fall, lava, fire, drowning) is
written to `data/failures/` (the terrain around, start, goal, rules, what happened). Rate limited
(10 s apart, one kind at one place per 10 minutes) and capped at 200 files or 20 MB.
`PATHFINDER_RECORD=off` turns it off, a directory moves it.

    node dev/bench/replay.js <files or dirs>    # plan the cases again, offline
    node dev/bench/replay.js --accept <...>     # keep the outcome as what is expected

## Ghasts

The walk takes no notice of ghasts: it plans, bridges and jumps as ever. A fireball is hit back
(`bot/skills/fighting/fireball.js`, on in the Nether stages). The blow is given with a look at the ghast that
only the server hears, so the bot's own view and controls are not touched.

## Speed

The search works on its own copy of each 16x16x16 section it looks at (`pages.js`), with the block
flags beside the states, keeps its places in typed arrays, and leaves out the geometry of a move
whose target already has a cheaper way. It finds the same paths as the version on plain objects did
(checked step by step on saved terrain), about twice as fast. The only difference seen: the reason
given for "no path" may name one obstacle fewer.

`Terrain` in `search.js` reads the live grid and serves the main thread; `Paged` overrides the
questions the search asks millions of times. A rule changed in one has to be changed in the other.

## Tests

    node pathfinder/test/blocks.js    # every block and state is classified
    node pathfinder/test/search.js    # the search on small worlds
    node pathfinder/test/scaffolding.js  # the scaffolding physics
    node dev/bench/run.js      # both pathfinders over the courses on the test server

    node dev/bench/nether.js   # long walks in the Nether, the ground put back before each
    node dev/bench/wild.js     # walks over the generated world, --dimension nether, --seed
    node dev/bench/speed.js <dir> [out.json] [compare.json]  # search speed and path cost on dumped grids

The swim courses: `swim-long` (speed in open water), `swim-cruise` (stays in the swimming pose and
level over a long straight swim), `swim-deep` (dive to the bottom), `swim-gap` (through a gap one
block high), `swim-ledge` (out onto a bank two blocks above the water), `swim-breath` (further under
a lid than one breath), `water-crossing` (ford, deep pool, out over a bank one block above it).

A course fails if a block is put down and dug up again. The courses that bridge also count the turns in what was built and, on straight ones, any tick spent
looking back once past the bridge.

The bench takes `--only flat,gaps`, `--finder new|old`, `--trace` and `--out file.json`. It needs
the test server and sets its difficulty to peaceful while it runs.

## Known limits

- Swimming has no handling of currents that carry towards lava or a drop, and has not been tried on
  a laggy server. The planner does not rule out a covered route longer than one breath.
- `bot.pathfinder.route()` (what the viewer draws) is within half a block sideways of where the bot
  walks; jumps and dives are drawn as straight lines.
- The sneaking bridge places up to two blocks ahead, against faces the bot cannot see. A plain
  server takes it; one that checks line of sight would not.
- With the plan cut into pieces by the time budget, a bridge with a bend may get an extra corner or two.
- No jump of three blocks' gap without a block behind to run from: the physics finds no way to make it.
- Corner jumps go level or one down, not up, and not over anything that would hurt.
- A dug or climbed block the server takes back is only noticed where the skill checks for it
  (`skills/building/scaffold.js` does).

- Sprint jumps are decided for one jump ahead; on short uneven steps a landing can still end right
  before the next step face, where momentum is lost. The bench counts these as `stalls`.
- Scaffolding is used when the bot carries it (towers, reaching six out from a column, long drops
  into a column with sneak held); it is not taken down again afterwards.
- Fences and walls are stepped onto from half a block up, but not jumped across in one move.
- Searches that dig through rock are much slower (about 13 places per millisecond) than walking ones.
- Slower than the library by about half a second on three courses (hazards, lava paths, Nether
  ledge): it keeps further from lava and does not sprint beside a drop in the Nether.
