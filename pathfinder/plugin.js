// Our own pathfinder, offered as bot.pathfinder with the calls and events of mineflayer-pathfinder
// that the skills use. It is the default; PATHFINDER=old goes back to the library.
const path = require('path')
const { Worker } = require('worker_threads')
const { Vec3 } = require('vec3')
const { F, table } = require('./world/blocks')
const { installSwimming } = require('./physics/swim')
const { mirror } = require('./world/grid')
const goals = require('./goals')
const { Terrain } = require('./search/search')
const { Movements } = require('./movements')
const scaffolding = require('./physics/scaffolding')
const { straight } = require('./walking/straight-line')
const { Executor, center } = require('./walking/executor')
const { createRecorder } = require('./recorder')

// PATHFINDER_LOG=1: every replan, failure and hurt on the way goes to the console
const note = process.env.PATHFINDER_LOG ? (bot, text) => console.log(`PATH ${text} at ${bot.entity?.position} ${String(bot.game?.dimension).replace('minecraft:', '')}`) : () => {}
const enabled = () => process.env.PATHFINDER !== 'old'
const BUDGET = 1200 // ms the worker may think before it hands out what it has
const KEEP_PLACED = 20000 // ms in which a block the walker placed is not dug again
const AHEAD = 12 // steps left when the search for the continuation starts
const PATIENCE = 6 // unfinished paths in a row that bring the goal no closer
const SPREADING = 8000 // ms for which lava that has just arrived counts as still moving
const BERTH = 4 // blocks kept away from it

function plugin (bot) {
  const blocks = () => table(bot.version)
  const current = new Int32Array(new SharedArrayBuffer(4))
  let worker = null
  let ready = false
  const queue = []

  const post = (message) => {
    if (worker) worker.postMessage(message)
    else queue.push(message)
  }
  const grid = mirror(bot, post)
  installSwimming(bot, blocks)

  function startWorker () {
    if (worker) return
    worker = new Worker(path.join(__dirname, 'search', 'worker.js'), { workerData: { version: bot.version, current: current.buffer, mods: bot.mods?.folder } })
    worker.unref()
    worker.on('message', ({ id, result }) => received(id, result))
    worker.on('error', (err) => {
      console.error(`pathfinder worker: ${err.stack}`)
      worker = null
      pending = null
      grid.reset()
      startWorker()
    })
    // memory shared before the worker was there
    for (const [key, column] of grid.columns) {
      const [cx, cz] = key.split(',').map(Number)
      worker.postMessage({ type: 'column', cx, cz, column })
    }
    queue.length = 0
  }

  let movements = null
  let goal = null
  let dynamic = false
  let pending = null // the request the worker is on: { id, kind }
  let sequence = 0
  let partial = false // the path in hand does not end at the goal
  let bestLeft = Infinity
  let fruitless = 0
  let waited = 0 // ms of searching that gave nothing to walk
  let planned = 0 // when last planned
  let fails = 0 // replans after getting stuck, without moving on since
  let failedAt = null
  const penalties = new Map() // "x,y,z" -> { cost, until }
  // early: starts walked before the search was done; missed: the way then went elsewhere
  const metrics = { plans: 0, planMs: 0, maxPlanMs: 0, early: 0, missed: 0 }
  let cachedRules = null

  const hooks = { rules: null } // set by the session: extra rules such as planned drops

  const host = {
    grid,
    get table () { return blocks() },
    movements: () => movements,
    rules: () => cachedRules?.rules ?? refreshRules(),
    replan,
    done: () => pathDone()
  }
  const executor = new Executor(bot, host)

  // --- what goes wrong is kept for later (recorder.js) ---

  const recorder = createRecorder(grid, { version: bot.version })
  let setOff = null // where the walk towards this goal started
  let walkedAt = 0 // when last on the way anywhere
  let fell = { top: null, height: 0, at: 0 }

  function record (kind, detail) {
    if (!bot.entity || !recorder.dir) return null
    const p = bot.entity.position
    const step = executor.path[executor.index]
    const near = Object.values(bot.entities ?? {}).filter((e) => (e.type === 'hostile' || e.name === 'fireball') && e.position.distanceTo(p) < 64)
    return recorder.capture({
      kind,
      detail,
      dimension: String(bot.game.dimension).replace('minecraft:', ''),
      at: [p.x, p.y, p.z],
      from: setOff,
      goal: goal?.data?.() ?? null,
      rules: cachedRules?.rules,
      path: executor.path.slice(Math.max(0, executor.index - 6), executor.index + 24).map((s) => [s.x, s.y, s.z, s.h, s.move]),
      extra: {
        step: step ? executor.index - Math.max(0, executor.index - 6) : null,
        health: bot.health,
        air: bot.oxygenLevel,
        onGround: bot.entity.onGround,
        inWater: bot.entity.isInWater,
        inLava: bot.entity.isInLava,
        controls: Object.keys(bot.controlState ?? {}).filter((k) => bot.controlState[k]),
        near: near.slice(0, 8).map((e) => [e.name, +e.position.x.toFixed(1), +e.position.y.toFixed(1), +e.position.z.toFixed(1)])
      }
    })
  }

  // where the fall began that is over now, for the health that goes with it
  function watchFall () {
    const { position: p, onGround, isInWater } = bot.entity
    if (goal) walkedAt = Date.now()
    if (onGround || isInWater) {
      if (fell.top !== null && fell.top - p.y > 1) fell = { top: null, height: fell.top - p.y, at: Date.now() }
      else fell.top = null
      recorder.note(p, onGround)
    } else fell.top = Math.max(fell.top ?? p.y, p.y)
  }

  // health lost on the way: kept if the walking is to blame
  function hurtBy (lost, health) {
    if (!bot.entity || Date.now() - walkedAt > 3000) return
    const p = bot.entity.position
    const at = (dy) => bot.blockAt(p.offset(0, dy, 0), false)?.name ?? ''
    const fall = fell.top !== null ? fell.top - p.y : Date.now() - fell.at < 1500 ? fell.height : 0
    const cause = bot.entity.isInLava || /lava/.test(at(0)) ? 'lava'
      : fall > 3 ? 'fall'
        : bot.oxygenLevel <= 0 && /water|seagrass|kelp/.test(at(1.6)) ? 'drown'
          : /fire|magma/.test(at(0) + at(-0.2)) ? 'fire'
            : null
    if (health <= 0) record(`death${cause ? ` ${cause}` : ''}`, `died on the way${cause ? ` (${cause})` : ''}`)
    else if (cause) record(cause, `lost ${lost.toFixed(1)} health${cause === 'fall' ? `, fell ${fall.toFixed(1)}` : ''}`)
  }

  // --- what the search is told ---

  const toolCache = new Map()
  // per block: the quickest time to dig it, and whether no tool at hand gets its drop
  function digTimes () {
    const tools = bot.inventory.items().filter((i) => /pickaxe|_axe|shovel|shears|sword|_hoe/.test(i.name))
    const effects = bot.entity.effects
    const signature = tools.map((i) => `${i.name}:${JSON.stringify(i.enchants)}`).sort().join() + JSON.stringify(Object.keys(effects))
    let found = toolCache.get(signature)
    if (found) return found
    const Block = require('prismarine-block')(bot.registry)
    found = { ms: new Float32Array(bot.registry.blocksArray.length + 16), lost: new Uint8Array(bot.registry.blocksArray.length + 16) }
    for (const data of bot.registry.blocksArray) {
      found.lost[data.id] = data.harvestTools && !tools.some((t) => data.harvestTools[t.type]) ? 1 : 0
      const block = Block.fromStateId(data.defaultState ?? data.minStateId, 0)
      let fastest = block.digTime(null, false, false, false, [], effects)
      for (const tool of tools) {
        // a tool only counts where the drop is kept
        const time = block.digTime(tool.type, false, false, false, tool.enchants ?? [], effects)
        if (time < fastest) fastest = time
      }
      found.ms[data.id] = fastest
    }
    toolCache.clear()
    toolCache.set(signature, found)
    return found
  }

  // Lava that has only just run into a cell is still on its way (two blocks a second in the
  // Nether): for a while it is kept well clear of, unlike a lake that has always been there.
  const fresh = new Map() // "x,y,z" -> { x, y, z, at }
  function spreading (now) {
    for (const [key, cell] of fresh) if (now - cell.at > SPREADING || fresh.size > 64) fresh.delete(key)
    return [...fresh.values()].map(({ x, y, z }) => ({ type: 'cyl', x, y, z, r: BERTH, cost: 40 }))
  }

  function refreshRules () {
    const now = Date.now()
    for (const [key, p] of penalties) if (p.until < now) penalties.delete(key)
    for (const [key, time] of executor.placed) if (now - time > KEEP_PLACED) executor.placed.delete(key)
    const wanted = new Set(movements.scafoldingBlocks)
    const rules = {
      canDig: movements.canDig,
      maxDropDown: movements.maxDropDown,
      allow1by1towers: movements.allow1by1towers,
      allowParkour: movements.allowParkour,
      allowSprinting: movements.allowSprinting,
      dontCreateFlow: movements.dontCreateFlow,
      digCost: movements.digCost,
      placeCost: movements.placeCost,
      liquidCost: movements.liquidCost,
      digMs: digTimes().ms,
      cannotHarvest: digTimes().lost,
      scaffold: bot.inventory.items().filter((i) => wanted.has(i.type)).reduce((sum, i) => sum + i.count, 0),
      frames: bot.inventory.items().filter((i) => i.name === 'scaffolding').reduce((sum, i) => sum + i.count, 0),
      avoid: [...movements.blocksToAvoid],
      cantBreak: [...movements.blocksCantBreak],
      zones: [...movements.zones(), ...spreading(now)],
      penalties: [...penalties].map(([key, p]) => [key, p.cost]),
      recentPlaced: [...executor.placed.keys()],
      dimension: String(bot.game.dimension).replace('minecraft:', '').replace('the_', ''),
      food: bot.food > 6,
      // sprinting in water is swimming, and takes what sprinting takes
      swim: process.env.PATHFINDER_SWIM !== 'off' && movements.swim !== false && movements.allowSprinting !== false && bot.food > 6,
      ...hooks.rules?.()
    }
    cachedRules = { rules, at: now }
    return rules
  }

  // --- planning ---

  // the cell the bot is standing in, which is not always the one its middle is over
  function feet () {
    const p = bot.entity.position
    const world = new Terrain(grid, blocks())
    const base = new Vec3(Math.floor(p.x), Math.floor(p.y + 0.2), Math.floor(p.z))
    const stands = (c) => world.surface(c.x, c.y, c.z) !== null
    const floats = (c) => world.f(c.x, c.y, c.z) >= 0 && (world.f(c.x, c.y, c.z) & (F.WATER | F.CLIMB)) !== 0
    if (stands(base) || floats(base)) return base
    // bobbing just above the surface: plan from the water underneath
    if (!bot.entity.onGround && world.f(base.x, base.y - 1, base.z) & F.WATER) return base.offset(0, -1, 0)
    // on the edge of a block, the middle out over the drop
    let best = null
    for (const dx of [-0.31, 0, 0.31]) {
      for (const dz of [-0.31, 0, 0.31]) {
        const c = new Vec3(Math.floor(p.x + dx), base.y, Math.floor(p.z + dz))
        if (!stands(c)) continue
        if (!best || Math.hypot(c.x + 0.5 - p.x, c.z + 0.5 - p.z) < Math.hypot(best.x + 0.5 - p.x, best.z + 0.5 - p.z)) best = c
      }
    }
    return best ?? base
  }

  // In mid-air, as a correction of the server or a shove can leave one, a search from there finds
  // no way at all: tick() asks again once there is something underfoot.
  let adrift = 0 // when last seen with nothing to plan from
  function midAir (at) {
    const world = new Terrain(grid, blocks())
    const f = world.f(at.x, at.y, at.z)
    const hanging = bot.entity.onGround || bot.entity.isInWater || (f >= 0 && f & (F.WATER | F.CLIMB))
    if (hanging || f < 0 || world.surface(at.x, at.y, at.z) !== null) adrift = 0
    else adrift ||= Date.now()
    return adrift > 0 && Date.now() - adrift < 2000
  }

  // the way the bridge runs that a search from here carries on, if it starts on one
  function heading (from) {
    const { path, index } = executor
    const end = from ? path.length - 1 : path[index]?.move === 'bridge' ? index : index - 1
    const step = path[end]
    const before = path[end - 1]
    return step?.move === 'bridge' && before ? [step.x - before.x, step.z - before.z] : undefined
  }

  function request (kind, from) {
    startWorker()
    const start = from ?? feet()
    if (!from && midAir(start)) {
      pending = null
      return
    }
    grid.ensure(start.x, start.z)
    refreshRules()
    const data = goal.data()
    if (!setOff) setOff = [start.x, start.y, start.z]
    const id = ++sequence
    pending = { id, kind, at: Date.now() }
    planned = Date.now()
    Atomics.store(current, 0, id)
    // after a search that ran out of time, one twice as long as all before: the same length again
    // would look at the same places again
    const budget = waited
      ? Math.max(BUDGET * 2.5, Math.min(waited * 2, bot.pathfinder.thinkTimeout - waited))
      : kind === 'continue' ? BUDGET * 2.5 : BUDGET
    const world = new Terrain(grid, blocks())
    const H = world.surface(start.x, start.y, start.z) ?? start.y
    // standing still until there is an answer: the start of the way is wanted early
    const early = kind === 'plan' && !executor.remaining && process.env.PATHFINDER_EARLY !== 'off'
    post({ type: 'search', id, early, start: { x: start.x, y: start.y, z: start.z, H, heading: heading(from) }, goal: data, rules: { ...cachedRules.rules, budgetMs: budget } })
  }

  // over a gap: a new path now would steer away from the landing, and into the gap
  const leaping = () => executor.path[executor.index]?.move === 'parkour' && !bot.entity.onGround && !bot.entity.isInWater

  function received (id, result) {
    if (!pending || pending.id !== id || !goal) return
    if (result.early) return head(result)
    const { kind, walked } = pending
    pending = null
    if (walked && !join(kind, result)) return
    if (kind === 'plan' && leaping()) return
    metrics.plans++
    metrics.planMs += result.time ?? 0
    metrics.maxPlanMs = Math.max(metrics.maxPlanMs, result.time ?? 0)
    if (result.status === 'aborted') return
    if (result.status === 'error') return fail(`No path to the goal! (${result.reason.split('\n')[0]})`, result)

    if (result.status === 'noPath') {
      // a follower waits for its target to come somewhere reachable
      if (dynamic) return
      // no way out of lava is to be planned from inside it: escape() first
      if (burning()) return
      if (kind === 'continue' && executor.remaining > 0) return
      return fail(`No path to the goal! ${result.reason}`, result)
    }
    if (result.status === 'timeout') {
      waited += result.time
      if (waited < bot.pathfinder.thinkTimeout) return request(kind)
      return fail(`Took to long to decide path to goal! ${result.reason}`, result)
    }

    // the drop is carried out by skills/moving/water-drops.js, which compares it with positions
    for (const s of result.steps) if (s.drop) s.drop.cell = new Vec3(...s.drop.cell)
    partial = result.status === 'partial'
    // A continuation ends at the same place until the server has sent more chunks, so only
    // searches from where the bot stands say whether it is getting anywhere.
    if (partial && kind === 'plan') {
      if (result.left < bestLeft - 3) {
        bestLeft = result.left
        fruitless = 0
      } else if (++fruitless >= PATIENCE && !dynamic) {
        return fail('No path to the goal! (every way ends further off)', result)
      }
    }
    waited = 0
    if (kind === 'continue') {
      // with what a straight line in hand skips over: unpull() may want to go back to it
      const skipped = executor.skippedFrom
      const rest = executor.path.slice(skipped)
      const last = rest[rest.length - 1]
      const first = result.steps[0]
      // it was searched from the end of what is being walked
      if (!last || (first && Math.abs(first.x - last.x) <= 3 && Math.abs(first.z - last.z) <= 3)) {
        executor.path = [...rest, ...result.steps]
        executor.index -= skipped
        if (executor.pulledFrom !== undefined) executor.pulledFrom -= skipped
      } else executor.setPath(result.steps)
    } else executor.setPath(result.steps)
    bot.emit('path_update', { status: result.status, path: executor.path, time: result.time, cost: result.cost, visitedNodes: result.expanded })
    if (!result.steps.length && result.status === 'success' && !executor.remaining) pathDone()
  }

  // the start of a way whose search is still on: walk it, unless something else is being walked
  function head (result) {
    if (executor.remaining || leaping()) return
    pending.walked = true
    metrics.early++
    partial = true
    executor.setPath(result.steps)
    bot.emit('path_update', { status: 'partial', path: executor.path, time: result.time, cost: result.cost, visitedNodes: result.expanded })
  }

  // The whole answer to a search whose start is being walked already. False if it has been dealt
  // with here: what was walked stays in hand.
  function join (kind, result) {
    // nothing better than what is in hand: walk that, and search on from its end
    if (result.status !== 'success' && result.status !== 'partial') return false
    const same = (a, b) => a && b && a.x === b.x && a.y === b.y && a.z === b.z
    const { path, index } = executor
    let shared = 0
    while (shared < index && same(path[shared], result.steps[shared])) shared++
    if (shared === index && result.steps.length >= index) {
      for (const s of result.steps) if (s.drop) s.drop.cell = new Vec3(...s.drop.cell)
      executor.path = result.steps
      partial = result.status === 'partial'
      bot.emit('path_update', { status: result.status, path: executor.path, time: result.time, cost: result.cost, visitedNodes: result.expanded })
      return false
    }
    // the way goes elsewhere than what has been walked: look again from here
    metrics.missed++
    halt()
    if (!landing) request('plan')
    return false
  }

  // the blocks by the bot's column and the eight beside it, feet-1 to feet+3, for the log
  function around () {
    const p = bot.entity.position.floored()
    const found = []
    for (let dy = -1; dy <= 3; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const name = bot.blockAt(p.offset(dx, dy, dz))?.name
          const seen = grid.get(p.x + dx, p.y + dy, p.z + dz)
          const real = bot.blockAt(p.offset(dx, dy, dz))?.stateId
          if (name !== 'air') found.push(`${dx},${dy},${dz}:${name}`)
          if (seen !== real) found.push(`STALE ${dx},${dy},${dz} grid ${seen} world ${real}`)
        }
      }
    }
    return found.join(' ')
  }

  function replan (reason, step) {
    if (!goal) return
    executor.stats.replans++
    bot.emit('path_reset', reason)
    const at = step ?? executor.path[executor.index]
    if (step || reason === 'off the path' || reason === 'fell further than planned') record(reason.split(':')[0], reason)
    note(bot, `replan: ${reason} ${at ? JSON.stringify(at) : ''}${process.env.PATHFINDER_LOG && reason === 'stuck' ? ` sneak ${bot.controlState.sneak} ground ${bot.entity.onGround} around ${around()}` : ''}`)
    // stuck: that way is not to be had, whatever the map says
    if (step) {
      const key = `${at.x},${at.y},${at.z}`
      penalties.set(key, { cost: (penalties.get(key)?.cost ?? 0) + 60, until: Date.now() + 60000 })
      const here = bot.entity.position.floored().toString()
      fails = failedAt === here ? fails + 1 : 1
      failedAt = here
      if (fails >= 4) {
        const where = `${at.x} ${at.y} ${at.z}`
        return fail(`stuck: ${reason} at ${where} (${at.move})`)
      }
    }
    halt()
    if (bot.targetDigBlock) bot.stopDigging()
    if (!landing) request('plan')
  }

  function pathDone () {
    const at = feet()
    if (goal.isEnd(at) || goal.isEnd(at.offset(0, 1, 0))) return reached()
    executor.idle()
    if (pending) return
    if (dynamic && !goal.hasChanged() && Date.now() - planned < 1000) return
    if (Date.now() - planned < 250) return
    request('plan')
  }

  // --- goals ---

  function stopMoving () {
    halt()
    pending = null
    Atomics.store(current, 0, ++sequence)
  }

  // Let go of the controls, but not in the middle of a jump across a gap: that would end in it.
  let landing = null
  function halt () {
    const step = executor.path[executor.index]
    const { onGround, isInWater } = bot.entity ?? {}
    if (step?.move === 'parkour' && !isInWater && (!onGround || bot.controlState.jump)) {
      landing = { ...center(step), sprint: executor.leapSprint, left: false, down: 0, ticks: 0 }
    }
    // at the end of a bridge: sneak until whatever speed is left is gone
    if (!landing && step?.move === 'bridge' && onGround) landing = { brake: 6 }
    executor.cancel()
    if (!landing) bot.clearControlStates()
    else if (landing.brake) executor.set({ sneak: true })
  }

  function land () {
    if (landing.brake) {
      bot.entity.velocity.x = bot.entity.velocity.z = 0
      if (--landing.brake > 0) return executor.set({ sneak: true })
      landing = null
      return bot.clearControlStates()
    }
    const { position: p, onGround, isInWater } = bot.entity
    const down = (onGround && landing.left) || isInWater
    if (!onGround) landing.left = true
    if ((down && ++landing.down > 4) || ++landing.ticks > 40 || !(bot.health > 0)) {
      landing = null
      return bot.clearControlStates()
    }
    const distance = Math.hypot(landing.x - p.x, landing.z - p.z)
    if (distance > 0.08) bot.look(Math.atan2(p.x - landing.x, p.z - landing.z), 0, true)
    executor.set(down ? { forward: distance > 0.3, sneak: true } : { forward: distance > 0.2, sprint: landing.sprint, jump: !landing.left })
  }

  function setGoal (next, isDynamic = false) {
    const before = goal
    goal = next
    dynamic = isDynamic
    partial = false
    bestLeft = Infinity
    fruitless = 0
    waited = 0
    planned = 0
    fails = 0
    failedAt = null
    setOff = null
    if (before || next) stopMoving()
    bot.emit('goal_updated', next, isDynamic)
  }

  function reached () {
    const done = goal
    if (dynamic) {
      // keep the goal: the target will move on
      executor.idle()
      return
    }
    goal = null
    stopMoving()
    bot.emit('goal_reached', done)
  }

  function fail (message, result) {
    note(bot, `failed: ${message}`)
    record(/Took to long/.test(message) ? 'timeout' : 'no path', message)
    if (process.env.PATHFINDER_LOG) console.log(`PATH goal ${JSON.stringify(goal?.data?.())} around ${around()}`)
    const error = Object.assign(new Error(message), { name: /Took to long/.test(message) ? 'Timeout' : 'NoPath', result })
    goal = null
    stopMoving()
    bot.emit('path_update', { status: 'noPath', path: [], reason: message })
    bot.emit('path_failed', error)
  }

  function goto (next) {
    return new Promise((resolve, reject) => {
      const done = (err) => {
        bot.removeListener('goal_reached', arrived)
        bot.removeListener('path_failed', failed)
        bot.removeListener('goal_updated', changed)
        bot.removeListener('path_stop', stopped)
        // after the event: listeners still being called must not get the next goal's
        process.nextTick(() => err ? reject(err) : resolve())
      }
      const arrived = () => done()
      const failed = (err) => done(err)
      const changed = (value) => {
        if (value !== next) done(Object.assign(new Error('The goal was changed before it could be completed!'), { name: 'GoalChanged' }))
      }
      const stopped = () => done(Object.assign(new Error('Path was stopped before it could be completed! Thus, the desired goal was not reached.'), { name: 'PathStopped' }))
      bot.on('goal_reached', arrived)
      bot.on('path_failed', failed)
      bot.on('goal_updated', changed)
      bot.on('path_stop', stopped)
      setGoal(next)
    })
  }

  // lava about the body
  function burning () {
    const p = bot.entity.position
    return bot.entity.isInLava || [0, 1].some((dy) => bot.blockAt(p.offset(0, dy, 0), false)?.name === 'lava')
  }

  // In lava (lava run in from above, or lit on the way): straight to the
  // nearest footing that is free of it, or failing that to the nearest free air.
  function escape () {
    const p = bot.entity.position
    const world = new Terrain(grid, blocks())
    const from = p.floored()
    let best = null
    let bestScore = Infinity
    for (let dx = -5; dx <= 5; dx++) {
      for (let dz = -5; dz <= 5; dz++) {
        for (let dy = -1; dy <= 2; dy++) {
          const [x, y, z] = [from.x + dx, from.y + dy, from.z + dz]
          const cells = [world.f(x, y, z), world.f(x, y + 1, z)]
          if (cells.some((f) => f < 0 || f & (F.SOLID | F.LAVA | F.HARM))) continue
          const floor = world.f(x, y - 1, z)
          const footing = floor >= 0 && floor & F.SOLID && !(floor & (F.HOT | F.LAVA))
          const score = Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z) + Math.abs(y - p.y) + (footing ? 0 : 6)
          if (score < bestScore) [best, bestScore] = [{ x: x + 0.5, y, z: z + 0.5 }, score]
        }
      }
    }
    if (!best) return executor.set({ jump: true })
    bot.look(Math.atan2(p.x - best.x, p.z - best.z), 0, true)
    executor.set({ forward: true, sprint: true, jump: best.y > p.y + 0.5 || bot.entity.isCollidedHorizontally })
  }

  // --- every tick ---

  let ticks = 0
  function tick () {
    if (landing && bot.entity) return land()
    if (!goal || !bot.entity || !(bot.health > 0) || bot.vehicle) return
    ticks++
    if (!cachedRules || Date.now() - cachedRules.at > 500) refreshRules()
    if (dynamic) {
      if (!goal.isValid?.()) return setGoal(null)
      // first where the target is now: standing next to where it was is not having arrived
      if (!pending && !leaping() && Date.now() - planned > 400 && goal.hasChanged()) request('plan')
      if (goal.isEnd(feet())) {
        if (executor.remaining) executor.cancel()
        return executor.idle()
      }
    }
    if (!executor.remaining && burning()) {
      if (!pending && Date.now() - planned > 250) request('plan')
      return escape()
    }
    if (pending && !executor.remaining) return executor.idle()
    if (!executor.path.length && !pending) {
      if (goal.isEnd(feet()) && (bot.entity.onGround || bot.entity.isInWater)) return reached()
      if (!bot.entity.onGround && !bot.entity.isInWater && bot.entity.velocity.y < -0.2) return
      return Date.now() - planned > 100 ? request('plan') : undefined
    }
    checkLine()
    const step = executor.path[executor.index]
    executor.tick()
    if (!goal) return
    executor.guardEdge(executor.path[executor.index] ?? step)
    // the next stretch is searched before this one runs out
    if (partial && !pending && executor.remaining > 0 && executor.remaining <= AHEAD && Date.now() - planned > 500) {
      const last = executor.path[executor.path.length - 1]
      if (!last.drop) request('continue', new Vec3(last.x, last.y, last.z))
    }
  }

  // A block on the way ahead has changed. What hurts to touch (lava run in, fire lit, a bush) has
  // no other bounding box than air, so it is told by its kind.
  function changed (before, block) {
    if (!block?.position) return
    const table = blocks()
    const flags = table.flags(block.stateId)
    const was = before ? table.flags(before.stateId) : 0
    const lava = flags & F.LAVA && !(was & F.LAVA)
    // in lava the way out is walked on with: stopping to think about the flow around is burning.
    // Asked only when it matters: updates come by the hundred thousand.
    if ((!goal && !lava) || burning()) return
    // remembered whether or not there is a goal: the next walk starts beside it
    if (lava) fresh.set(`${block.position.x},${block.position.y},${block.position.z}`, { ...block.position, at: Date.now() })
    if (!goal) return
    const hazard = !!(flags & (F.LAVA | F.HARM | F.HOT)) && !(was & (F.LAVA | F.HARM | F.HOT))
    if (!hazard && (executor.busy || before?.boundingBox === block.boundingBox)) return
    const { x, y, z } = block.position
    // looked at on the next tick with ground underfoot: in the air nothing can be said
    if (onLine(x, y, z)) suspect = block.position
    const end = Math.min(executor.path.length, executor.index + 24)
    // from where the straight line in hand began: the steps it skips are walked over all the same
    for (let i = executor.skippedFrom; i < end; i++) {
      const s = executor.path[i]
      if (y < s.y - 1 || y > s.y + 1) continue
      const beside = Math.max(Math.abs(s.x - x), Math.abs(s.z - z))
      if (beside > (hazard && flags & F.LAVA ? BERTH : 0)) continue
      // what the step itself digs or places
      if (s.breaks?.some(([bx, by, bz]) => bx === x && by === y && bz === z)) continue
      if (s.place && s.place[0] === x && s.place[1] === y && s.place[2] === z) continue
      const solid = block.boundingBox === 'block'
      if (!hazard && (y === s.y - 1 ? solid : !solid)) continue
      return blocked(block.position, hazard)
    }
  }

  // A straight line in hand can run many blocks away from the steps it was pulled from: whether
  // it can still be walked is asked again when something changes near it.
  let suspect = null
  function onLine (x, y, z) {
    const step = executor.path[executor.index]
    if (!step?.pulled) return false
    const a = bot.entity.position
    const b = center(step)
    if (y < Math.min(a.y, b.y) - 2 || y > Math.max(a.y, b.y) + 2) return false
    const dx = b.x - a.x
    const dz = b.z - a.z
    const t = Math.max(0, Math.min(1, ((x + 0.5 - a.x) * dx + (z + 0.5 - a.z) * dz) / (dx * dx + dz * dz || 1)))
    return Math.hypot(a.x + dx * t - x - 0.5, a.z + dz * t - z - 0.5) <= 2
  }

  function checkLine () {
    if (!suspect || !(bot.entity.onGround || bot.entity.isInWater)) return
    const at = suspect
    suspect = null
    const step = executor.path[executor.index]
    if (step?.pulled && !straight(new Terrain(grid, blocks(), host.rules()), bot.entity.position, center(step))) blocked(at, true)
  }

  // Look for another way. Close by, the bot stops until there is one, rather than running into it
  // while the search is on; a search already under way has looked at the world as it was.
  function blocked (at, hazard) {
    const p = bot.entity.position
    const near = Math.hypot(at.x + 0.5 - p.x, at.z + 0.5 - p.z) < 6
    if (near && !executor.busy && !leaping() && (bot.entity.onGround || bot.entity.isInWater)) {
      halt()
      return request('plan')
    }
    if (hazard || !pending) request('plan')
  }

  // the server has put the bot somewhere else
  let corrected = []
  function correction () {
    if (!goal) return
    executor.stats.corrections++
    // something is off: no bridging at the very edge for a while
    executor.steadyUntil = executor.tick_ + 100
    const now = Date.now()
    const at = bot.entity.position.clone()
    corrected = [...corrected.filter((c) => now - c.t < 4000), { t: now, at }]
    const step = executor.path[executor.index]
    if (corrected.length >= 4 && step) {
      // held back, not merely nudged along the way: going round a place that is being passed
      // anyway would only bend the walk, and a bridge most of all
      const held = corrected[0].at.distanceTo(at) < 1.5
      corrected = []
      if (held) return replan('the server keeps putting me back', step)
    }
    executor.air = null
    if (step && Math.hypot(center(step).x - bot.entity.position.x, center(step).z - bot.entity.position.z) > 3) replan('moved by the server')
  }

  bot.pathfinder = {
    ours: true,
    thinkTimeout: 20000,
    hooks,
    rules: () => refreshRules(),
    metrics,
    executor,
    grid,
    // for those who see a walk go wrong from outside: keeps it for later (recorder.js)
    report: (kind, detail) => record(kind, detail),
    // for the viewer: what is still ahead, as points in the middle of the blocks, starting at the bot.
    // Steps already walked, or skipped by walking straight to a later one, are not part of it.
    route () {
      const ahead = executor.path.slice(executor.index)
      if (!ahead.length) return []
      const { x, y, z } = bot.entity.position
      return [{ x, y, z }, ...ahead.map((s) => ({ x: s.x + 0.5, y: s.h, z: s.z + 0.5 }))]
    },
    setGoal,
    goto,
    stop () {
      if (!goal) return
      setGoal(null)
      bot.emit('path_stop')
    },
    setMovements (next) {
      movements = next
      cachedRules = null
      if (goal) replan('movements changed')
    },
    isMoving: () => executor.path.length > executor.index,
    isMining: () => executor.mining,
    isBuilding: () => executor.building,
    bestHarvestTool (block) {
      // only what beats the bare hand: anything else would just wear out
      let fastest = block.digTime(null, false, false, false, [], bot.entity.effects)
      let best = null
      for (const tool of bot.inventory.items()) {
        const time = block.digTime(tool.type, false, false, false, tool.enchants ?? [], bot.entity.effects)
        if (time < fastest) {
          fastest = time
          best = tool
        }
      }
      return best
    }
  }
  Object.defineProperties(bot.pathfinder, {
    goal: { get: () => goal },
    movements: { get: () => movements }
  })

  bot.once('inject_allowed', () => {
    movements ??= new Movements(bot)
  })
  bot.once('spawn', () => {
    movements ??= new Movements(bot)
    scaffolding.patch(bot) // the physics is certainly there by now
    startWorker()
    grid.adopt()
  })
  let health = 20
  bot.on('health', () => {
    if (bot.health < health && goal) note(bot, `hurt ${(health - bot.health).toFixed(1)}, step ${JSON.stringify(executor.path[executor.index] ?? null)}`)
    if (bot.health < health) hurtBy(health - bot.health, bot.health)
    health = bot.health
  })

  // whatever goes wrong in here must fail the walk, not take the bot's process with it
  bot.on('physicsTick', () => {
    try {
      if (bot.entity) watchFall()
      tick()
    } catch (err) {
      console.error(`pathfinder: ${err.stack}`)
      if (goal) fail(`No path to the goal! (${err.message})`)
    }
  })
  bot.on('blockUpdate', changed)
  bot.on('forcedMove', correction)
  // another world: nothing of the old one holds
  let dimension = null
  const world = () => {
    if (bot.game.dimension === dimension) return
    if (dimension !== null) {
      grid.reset()
      fresh.clear()
      executor.placed.clear()
      executor.frames.clear()
      penalties.clear()
      if (goal) replan('another dimension')
    }
    dimension = bot.game.dimension
  }
  bot.on('login', world)
  bot.on('respawn', world)
  bot.on('death', () => { if (goal) setGoal(null) })
  bot.once('end', () => {
    goal = null
    worker?.terminate()
    worker = null
  })
}

module.exports = { plugin, enabled, goals, Movements }
