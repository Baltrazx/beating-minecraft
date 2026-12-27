# Field notes: the new pathfinder in the Nether (ender pearl trial, 2026-12-25)

Written by the agent that tests pearl hunting and piglin bartering with Nether1 and Nether2 on the
test server (172.18.0.1:25610). Newest entries at the bottom.

## Edit made in pathfinder/ before the "do not edit" rule

`search.js`, `zoneCost`: added a zone type `{ type: 'floor', y, cost }` (every step below `y`
costs `cost` more). `bot/goals/nether/roam.js` `roamTo` uses it through a zone in
`movements.areas`, so long Nether walks do not tunnel below the lava sea. Please keep it.

## Stuck (path_reset "stuck")

The harness dumps the blocks of the bot's column and of the column towards the step.

1. `up` to 3,33,-997 from (2,32,-997), netherrack under ground, goal GoalNearXZ. 5 s after start.
2. `up` to 92,39,-1008 from (87,37,-1009), GoalNearXZ.
3. `diag` to -40/-41,57,3089 from pos (-39.50,58,3089.296) and (-40.29,58,3089.294), twice in two
   runs, crimson forest, GoalFollow piglin / GoalNearXZ. Odd: onGround=true although the whole
   column (y 57..61) and the target column are air in the client world:
   `pos (-40.2887,58,3089.2939) onGround true step {"x":-41,"y":57,"z":3089,"move":"diag"}`
   z = 3089.29 means the hitbox reaches back into z=3088, so the bot probably rests on that
   edge and the executor walks only along x and never leaves it.
4. `diag` to -9,60,3089 from (-9.70,60,3088.05), flat crimson_nylium, all air above.
   `step={"x":-9,"y":60,"z":3089,"move":"diag","pulled":true}`
5. `walk` to -14,67,3114 from pos (-13.50,65.753,3113.70) onGround=false: weeping vines in the
   bot's column (`weeping_vines{age:24}` at dy=1, `weeping_vines_plant` above), netherrack in the
   target column. The step is 2 higher than the floored feet (65 -> 67): hanging in the vines.
6. `up` to -38,63,3111 from (-37.15,62,3108.78), crimson_nylium with crimson_roots,
   `step={"move":"up","jump":true,"pulled":true}` while still 2.2 blocks away from the target.

## Server corrections

- "the server keeps putting me back" at (935,69,-74), step=up 936,70,-74 (crimson forest near a
  fortress).
- "off the path" replans are very frequent while following a moving piglin (47 in 300 s,
  400 plans); no visible harm.

## Slow

- Searches that have to dig run about 20 places/ms in netherrack: `PATH partial time 1201 len 30
  visited 24064` at (2,32,-997). Long GoalNearXZ hops of 32 blocks with digging often do not
  arrive within 10 s, so the bot's own stepping takes over ("Nether walk: path gave up 3 blocks
  in 10s").
- GoalNearXZ ignores height, so digging paths drift down to y 25 (below the lava sea) when there
  is no penalty; see the `floor` zone above.

## Robustness

- A missing method on the movements object throws inside the physicsTick listener and kills the
  whole process: `TypeError: movements.zones is not a function at refreshRules (index.js:128)
  at EventEmitter.tick (index.js:336)`. The cause was in the bot (`skills/combat.js` flee built
  a library `Movements`; fixed there), but a guard or try/catch in `tick` would keep the bot
  alive.

## Damage / deaths caused by the pathfinder

- None seen so far. (The deaths in these runs: the bot's own `march` steps into gravel and lava
  at y 22, and a ghast/skeleton while bartering.)

## 2026-12-25, deaths around the warped forest at (-320,-940)

- **Fall into lava, probably pathfinder** (Nether1, t=194 s, GoalNearXZ). Path `partial time 3013
  len 5 ... to -383,41,-942`, then walking `diag -386,42,-938`; at (-385,42,-938.2) the step
  became `diag -385,42,-939`, then `walk -385,41,-940` (a new path leading back), then
  `diag -384,41,-941`. At (-384.53,42,-939.33) the bot left the ground while the step was
  `walk -385,41,-940` and fell from 42 into the lava at y 31. Tick trace:
  `-384.53,42.00,-939.33 g=1 [forward] walk -385,41,-940`
  `-384.53,41.92,-939.33 g=0 [] walk -385,41,-940`
  `-384.52,41.77,-939.34 g=0 [forward] diag -384,41,-941`
  `-384.36,40.41,-939.52 g=0 vy=-0.52 ...` down to the lava. Lava at y 41 lies right beside
  (-386..-385, 41, -939..-937). Death at (-385,31,-942).
- Repeated searches of 1.2-3 s with 25000-69000 places that yield 4-5 walk steps to the same
  cells (-312,45,-945/-952/-957) while GoalNearXZ points across the lava sea (island terrain).
- Stuck `walk` to -321,64,-876 at (-322,64,-878).

## 2026-12-25, pearl and barter runs (later)

Correction to "Damage / deaths caused by the pathfinder" above: the lava fall below looks like one.

- Stuck `up` steps that are "pulled" (aimed at from 2-3 blocks away) recur, warped forest:
  `pos (-285.82,83,-1038.05) step={"x":-283,"y":86,"z":-1040,"move":"up","jump":true,"pulled":true}`
  (3 blocks higher!), `pos (-322.03,39,-1092.09) step={"x":-322,"y":40,"z":-1096,"move":"up","pulled":true}`
  (4 blocks away), `pos (-323.06,79,-1050.82) step={"x":-325,"y":79,"z":-1049,"move":"walk","pulled":true}`.
- Stuck `up` with breaks: `pos (-395.50,38,-1170.42) step={"x":-396,"y":40,"z":-1171,"move":"up",
  "breaks":[[-396,41,-1171],[-396,41,-1172],[-396,40,-1171]]}` on nether_bricks.
- `stuck: place failed: the block did not stay at -22 78 3206` (crimson forest, GoalFollow piglin);
  7 "place failed" replans in one 26 min bartering run, 6 stuck, 113 "off the path" of 800 plans,
  17 times 30 s on the spot (those are the bot waiting at a piglin, not the pathfinder).
- That 26 min run (walking among piglins, crimson forest): 0 damage, 0 deaths, 0 tick gaps.
