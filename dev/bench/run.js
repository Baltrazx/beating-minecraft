// Runs the old and the new pathfinder over identical courses on the test server and compares them.
//   node dev/bench/run.js [--only flat,gaps] [--finder new|old] [--out file.json] [--trace]
//     [--repeat 3] [--record dir]   (--record: every tick of every run, for analyze.js)
const fs = require('fs')
const path = require('path')
const mineflayer = require('mineflayer')
const { pathfinder: oldPlugin } = require('mineflayer-pathfinder')
const ownPath = require('../../pathfinder/plugin')
const { send } = require('../server-console')
const { createContext } = require('../../bot/context')
const { keepSwimming } = require('../../bot/old-pathfinder/swimming')
const { guardEdges } = require('../../bot/old-pathfinder/edge-guard')
const { sprintJump } = require('../../bot/old-pathfinder/sprint-jump')
const { goto } = require('../../bot/skills/moving/move')
const { courses } = require('./courses')

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : fallback
}
const only = arg('only')?.split(',')
const finders = arg('finder') ? [arg('finder')] : ['old', 'new']
const out = arg('out', path.join(__dirname, 'results.json'))
const trace = argv.includes('--trace')
const repeat = Number(arg('repeat', 1))
const record = arg('record')
const HOST = process.env.MC_HOST || '172.18.0.1'
const PORT = Number(process.env.MC_PORT || 25610)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// walks of the bench are not real trouble: nothing of them is kept (pathfinder/recorder.js)
process.env.PATHFINDER_RECORD ||= 'off'

let sequence = 0
// wait until the server has worked through everything sent before
async function sync (bot) {
  const mark = `sync-${process.pid}-${++sequence}`
  const seen = new Promise((resolve) => {
    const timer = setTimeout(done, 15000)
    function done () {
      clearTimeout(timer)
      bot.removeListener('messagestr', hear)
      resolve()
    }
    function hear (text) { if (text.includes(mark)) done() }
    bot.on('messagestr', hear)
  })
  await send(`tellraw ${bot.username} "${mark}"`)
  await seen
}

function join (finder, name = finder === 'old' ? 'PathOld' : 'PathNew') {
  return new Promise((resolve, reject) => {
    const bot = mineflayer.createBot({ host: HOST, port: PORT, username: name, version: '26.1', auth: 'offline' })
    if (finder === 'old') {
      bot.loadPlugin(oldPlugin)
      // as session.js sets the library up
      bot.once('inject_allowed', () => process.nextTick(() => {
        keepSwimming(bot)
        sprintJump(bot)
        guardEdges(bot)
      }))
    } else bot.loadPlugin(ownPath.plugin)
    require('../../bot/skills/moving/boat').trackVehicle(bot)
    bot.on('error', (err) => console.log(`${bot.username}: ${err.message}`))
    bot.on('kicked', (reason) => console.log(`${bot.username} kicked: ${JSON.stringify(reason)}`))
    bot.once('end', () => reject(new Error('disconnected')))
    bot.once('spawn', async () => {
      await bot.waitForChunksToLoad().catch(() => {})
      resolve(bot)
    })
  })
}

async function prepare (bot, c) {
  const [x1, z1, x2, z2] = c.box
  const [ox, , oz] = c.origin
  const area = `${ox + x1} ${oz + z1} ${ox + x2} ${oz + z2}`
  const inside = (command) => `execute in ${c.dimension} run ${command}`
  const [sx, sy, sz] = c.start
  await send(`gamemode spectator ${bot.username}`, inside(`tp ${bot.username} ${sx} ${sy + 30} ${sz}`), inside(`forceload add ${area}`))
  await sync(bot)
  await sleep(2500) // chunks have to be there before anything can be built
  await send(...c.commands)
  const radius = Math.max(x2 - x1, z2 - z1) + 20
  await send(inside(`kill @e[type=!player,x=${ox},y=${c.origin[1]},z=${oz},distance=..${radius}]`))
  await sync(bot)
  await send(
    inside(`tp ${bot.username} ${sx + 0.5} ${sy} ${sz + 0.5} -90 0`),
    `gamemode survival ${bot.username}`,
    `clear ${bot.username}`,
    `effect clear ${bot.username}`,
    `effect give ${bot.username} instant_health 1 10`,
    `effect give ${bot.username} saturation 2 20`,
    ...c.items.map((item) => `give ${bot.username} ${item}`)
  )
  await sync(bot)
  await sleep(3000)
  await bot.waitForChunksToLoad().catch(() => {})
  await send(inside(`forceload remove ${area}`))
}

// what hurts in the two columns around the body
function around (bot) {
  const found = []
  for (let dy = -1; dy <= 2; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const at = bot.entity.position.offset(dx, dy, dz).floored()
        const block = bot.blockAt(at)
        if (/lava|fire|magma|cactus|berry|campfire|powder|wither/.test(block?.name)) found.push(`${at.x},${at.y},${at.z}:${block.name}:${block.metadata}`)
      }
    }
  }
  return found.join(' ')
}

async function run (bot, finder, c, attempt) {
  await prepare(bot, c)
  const ctx = createContext(bot)
  const goal = c.goal(ctx.goals)
  const result = { course: c.name, finder, run: attempt, ok: false, time: 0, damage: 0, stuck: 0, tps: 0, minTps: 20, corrections: 0, stalls: 0, lag: 0, lavaGap: 9, overLava: 0, note: '' }
  let ticks = 0
  let health = bot.health
  let deaths = 0
  const windows = []
  let windowTicks = 0
  let still = 0
  let wet = false
  let falls = 0
  let last = bot.entity.position.clone()
  let lastBeat = performance.now()
  let cpu = process.cpuUsage().user
  const log = []
  let before = { x: bot.entity.position.x, z: bot.entity.position.z, moved: 0 }
  const events = [...c.events ?? []]
  const interrupts = [...c.interrupt ?? []]
  let interrupted = false
  // ticks spent looking back the way it came, once it is off the end of a straight bridge
  const straightBridge = c.bridge?.turns === 0
  const looked = () => {
    const end = built.at(-1)
    if (end && bot.entity.position.x > end.x + 1.3 && Math.sin(bot.entity.yaw) > 0.3) result.lookedBack = (result.lookedBack ?? 0) + 1
  }
  // over the stretch of a straight swim: how often the pose starts or ends, and how often the bot
  // turns from going down to going up or back (by more than a fifth of a block)
  const pose = { on: false, changes: 0, turns: 0, way: 0, mark: null, ticks: 0, out: 0, air: 20, server: 0 }
  const swum = () => {
    const { entity } = bot
    const x = entity.position.x - c.origin[0]
    if (x < c.swim.from || x > c.swim.until) return
    const on = !!entity.swimming
    if (on !== pose.on) pose.changes++
    pose.on = on
    if (!pose.changes) return
    pose.ticks++
    // what the server itself holds the bot to be doing (pose 3 is swimming)
    pose.key ??= bot.registry.entitiesByName.player.metadataKeys.indexOf('pose')
    if (entity.metadata?.[pose.key] === 3) pose.server++
    if (!on) pose.out++
    pose.air = Math.min(pose.air, bot.oxygenLevel ?? 20)
    const y = entity.position.y
    pose.mark ??= y
    if (pose.way >= 0 && y < pose.mark - 0.2) { if (pose.way) pose.turns++; pose.way = -1 }
    if (pose.way <= 0 && y > pose.mark + 0.2) { if (pose.way) pose.turns++; pose.way = 1 }
    if (pose.way === 0 || (y - pose.mark) * pose.way > 0) pose.mark = y
  }
  const swimCheck = c.swim
  const tick = () => {
    if (straightBridge) looked()
    if (swimCheck) swum()
    if (interrupts.length && bot.entity.position.x >= interrupts[0] && bot.pathfinder.goal && (!bot.entity.onGround || bot.controlState.sneak)) {
      interrupts.shift()
      interrupted = true
      bot.pathfinder.setGoal(null)
    }
    while (events.length && bot.entity.position.x >= events[0].x) send(...events.shift().commands)
    ticks++
    windowTicks++
    const { position: p, onGround } = bot.entity
    const c = bot.controlState
    // running and then all but standing, with forward still held: momentum thrown away
    const moved = Math.hypot(p.x - before.x, p.z - before.z)
    if (before.moved > 0.2 && moved < 0.1 && c.forward && !c.sneak && !bot.entity.isInWater) result.stalls++
    before = { x: p.x, z: p.z, moved }
    // how close the body came to lava beside or below the feet: the gap from its side to the
    // nearest lava cell, and how long any of it hung out over one
    let gap = 9
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const x = Math.floor(p.x) + dx
        const z = Math.floor(p.z) + dz
        if (![-1, 0].some((dy) => bot.blockAt(p.offset(dx, dy, dz), false)?.name === 'lava')) continue
        const away = Math.max(x - p.x, p.x - x - 1, z - p.z, p.z - z - 1) - 0.3
        gap = Math.min(gap, away)
      }
    }
    result.lavaGap = Math.min(result.lavaGap, +gap.toFixed(2))
    // on a course with water only to catch a missed jump, getting wet is a fall
    if (c.dry && bot.entity.isInWater && !wet) falls++
    wet = bot.entity.isInWater
    if (gap < 0) result.overLava++
    if (!record) return
    const s = bot.pathfinder.executor?.path[bot.pathfinder.executor.index]
    log.push([Math.round(performance.now() - began), +p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2), +onGround,
      +c.forward, +c.sprint, +c.jump, +c.sneak, s ? `${s.move}${s.narrow ? ' narrow' + s.narrow : ''}${s.edge ? ' edge' + s.edge : ''}${s.pulled ? ' pulled' : ''}` : '', +bot.entity.yaw.toFixed(2), +bot.entity.pitch.toFixed(2),
      +!!bot.entity.swimming, +bot.entity.isInWater, bot.oxygenLevel ?? 20, s?.y ?? 0])
  }
  const hurt = () => {
    if (bot.health < health) result.damage += health - bot.health
    if (trace && bot.health < health) {
      console.log(`  hurt ${(health - bot.health).toFixed(1)} at ${bot.entity.position} step ${JSON.stringify(bot.pathfinder.executor?.path[bot.pathfinder.executor.index])} ${Math.round(performance.now() - began)} ms, burning ${around(bot)}`)
    }
    health = bot.health
  }
  const died = () => { deaths++; ctx.aborted = 'death' }
  const corrected = () => result.corrections++
  // how long the event loop was held up at worst
  const beat = setInterval(() => {
    const now = performance.now()
    result.lag = Math.max(result.lag, now - lastBeat - 20)
    if (trace && now - lastBeat > 220) console.log(`  held up ${Math.round(now - lastBeat)} ms, ${Math.round(now - began)} ms into the run, cpu ${Math.round((process.cpuUsage().user - cpu) / 1000)} ms`)
    cpu = process.cpuUsage().user
    lastBeat = now
  }, 20)
  let second = 0
  const sample = setInterval(() => {
    const p = bot.entity.position
    windows.push(windowTicks)
    windowTicks = 0
    // standing about for three seconds without digging counts as stuck once
    if (p.distanceTo(last) < 0.7 && !bot.targetDigBlock) still++
    else still = 0
    if (still === 3) result.stuck++
    last = p.clone()
    if (trace) console.log(`  ${++second}s ${p.toString()} ${bot.pathfinder.executor ? JSON.stringify(bot.pathfinder.executor.path[bot.pathfinder.executor.index] ?? null) : ''}`)
  }, 1000)
  // what the bot builds, in the order the server confirms it
  const built = []
  const laid = (was, is) => {
    if (!/cobblestone|netherrack/.test(is?.name) || !/air|lava|water/.test(was?.name)) return
    // in the course and about its floor: caves far below make cobblestone of their own
    const [x1, z1, x2, z2] = c.box
    const x = is.position.x - c.origin[0]
    const z = is.position.z - c.origin[2]
    if (x >= x1 && x <= x2 && z >= z1 && z <= z2 && Math.abs(is.position.y - c.origin[1]) < 12) built.push(is.position.clone())
  }
  if (c.bridge) bot.on('blockUpdate', laid)
  // a block put down and dug up again was in its own way: scaffolding frames are meant to come down
  const put = new Map()
  result.relaid = []
  const changed = (was, now) => {
    if (!was || !now || bot.pathfinder.goal == null) return
    const [dx, dz] = [now.position.x - c.origin[0], now.position.z - c.origin[2]]
    if (dx < c.box[0] || dz < c.box[1] || dx > c.box[2] || dz > c.box[3] || Math.abs(now.position.y - c.origin[1]) > 24) return
    const at = `${now.position.x - c.origin[0]},${now.position.y - c.origin[1]},${now.position.z - c.origin[2]}`
    const solid = (block) => block.boundingBox === 'block' && block.name !== 'scaffolding'
    if (solid(now) && !solid(was)) put.set(at, now.name)
    else if (!solid(now) && put.has(at)) {
      result.relaid.push(`${put.get(at)} ${at}`)
      put.delete(at)
    }
    if (trace && solid(now) !== solid(was)) console.log(`  ${solid(now) ? 'placed ' + now.name : 'gone ' + was.name} ${at} held ${bot.heldItem?.name ?? 'nothing'}, wet ${+bot.entity.isInWater}, ground ${+bot.entity.onGround}, ${Math.round(performance.now() - began)} ms`)
  }
  bot.on('blockUpdate', changed)
  bot.on('physicsTick', tick)
  bot.on('health', hurt)
  bot.on('death', died)
  bot.on('forcedMove', corrected)
  const began = performance.now()
  // Monsters would make one run unlike the next. Only around this bot: the difficulty is the
  // server's, and others are testing on it too.
  const hostiles = ['zombie', 'skeleton', 'spider', 'creeper', 'enderman', 'witch', 'slime', 'phantom', 'drowned', 'husk', 'stray', 'zombie_villager', 'ghast', 'magma_cube', 'zombified_piglin', 'piglin', 'hoglin', 'blaze']
  const clearing = setInterval(() => send(...hostiles.map((name) => `execute at ${bot.username} run kill @e[type=${name},distance=..48]`)), 2000)
  const planBefore = bot.pathfinder.metrics && { ...bot.pathfinder.metrics }
  try {
    if (c.follow) await follow(bot, ctx, c)
    else {
      for (;;) {
        try {
          await goto(ctx, goal, { timeout: c.timeout, interruptible: false })
          break
        } catch (err) {
          if (!interrupted) throw err
          interrupted = false
          await sleep(1000)
        }
      }
      // further walks, one after the other
      for (const next of c.then) await goto(ctx, next(ctx.goals), { timeout: c.timeout, interruptible: false })
    }
    await sleep(100)
    const at = bot.entity.position.offset(0, 0.2, 0).floored()
    const last = c.then.length ? c.then.at(-1)(ctx.goals) : goal
    result.ok = deaths === 0 && (c.follow ? bot.entity.position.distanceTo(bot.vec(...c.follow.path.at(-1))) < 4 : last.isEnd(at) || last.isEnd(at.offset(0, 1, 0)))
    if (!result.ok) result.note = `ended at ${at}`
  } catch (err) {
    result.note = err.message.slice(0, 220)
  }
  result.time = (performance.now() - began) / 1000
  if (falls) {
    result.ok = false
    result.note = `fell ${falls} times; ${result.note}`
  }
  for (const [name, count] of Object.entries(c.expect ?? {})) {
    const held = bot.inventory.items().filter((i) => i.name === name).reduce((n, i) => n + i.count, 0)
    if (held !== count) {
      result.ok = false
      result.note = `${held} ${name} instead of ${count}; ${result.note}`
      const lying = Object.values(bot.entities).filter((e) => e.getDroppedItem?.()?.name === name).map((e) => `item ${e.position.floored()}`)
      const standing = [...bot.pathfinder.executor?.frames.values() ?? []].filter((at) => bot.blockAt(at)?.name === name).map((at) => `standing ${at}`)
      result.note += `${lying.join(' ')} ${standing.join(' ')} bot ${bot.entity.position.floored()}`
    }
  }
  bot.removeListener('blockUpdate', changed)
  if (result.relaid.length) {
    result.ok = false
    result.note = `placed and dug again: ${result.relaid.join('; ')}; ${result.note}`
  }
  if (c.swim) {
    result.swim = { poseChanges: pose.changes, turns: pose.turns, outOfPose: `${pose.out}/${pose.ticks}`, serverSaysSwimming: pose.server, air: pose.air }
    console.log(`  swim ${JSON.stringify(result.swim)}`)
    if (pose.changes > c.swim.poses || pose.turns > c.swim.reversals || !pose.changes) {
      result.ok = false
      result.note = `${pose.changes} pose changes (${c.swim.poses} allowed), ${pose.turns} turns up or down (${c.swim.reversals}); ${result.note}`
    }
  }
  if (c.bridge) {
    bot.removeListener('blockUpdate', laid)
    let way = ''
    result.turns = 0
    for (let i = 1; i < built.length; i++) {
      const next = `${Math.sign(built[i].x - built[i - 1].x)},${Math.sign(built[i].z - built[i - 1].z)}`
      if (next === '0,0') continue
      if (way && next !== way) result.turns++
      way = next
    }
    result.blocks = built.length
    if (result.lookedBack) {
      result.ok = false
      result.note = `looked back for ${result.lookedBack} ticks past the bridge; ${result.note}`
    }
    if (trace) console.log(`  built ${built.map((p) => `${p.x - c.origin[0]},${p.y - c.origin[1]},${p.z - c.origin[2]}`).join(" ")}`)
    if (result.turns > c.bridge.turns) {
      result.ok = false
      result.note = `bridge of ${built.length} blocks with ${result.turns} turns, ${c.bridge.turns} allowed; ${result.note}`
    }
  }
  clearInterval(beat)
  clearInterval(sample)
  clearInterval(clearing)
  if (record) {
    fs.mkdirSync(record, { recursive: true })
    fs.writeFileSync(path.join(record, `${c.name}-${finder}-${result.run}.json`), JSON.stringify(log))
  }
  bot.removeListener('physicsTick', tick)
  bot.removeListener('health', hurt)
  bot.removeListener('death', died)
  bot.removeListener('forcedMove', corrected)
  ctx.aborted = 'done'
  bot.pathfinder.setGoal(null)
  bot.clearControlStates()
  ctx.mlg.uninstall()
  result.tps = ticks / result.time
  const full = windows.slice(1) // the first one is the start-up
  result.minTps = full.length ? Math.min(...full) : result.tps
  if (deaths) result.note = `died; ${result.note}`
  if (bot.vehicle || bot.entity.vehicle) result.note = `still thinks it is riding; ${result.note}`
  if (bot.pathfinder.executor) {
    const s = bot.pathfinder.executor.stats
    const m = bot.pathfinder.metrics
    result.own = { ...s, plans: m.plans - planBefore.plans, planMs: Math.round(m.planMs - planBefore.planMs), maxPlanMs: Math.round(m.maxPlanMs) }
    Object.assign(s, { stuck: 0, replans: 0, corrections: 0, jumps: 0, thinks: 0, thinkMs: 0 })
    m.maxPlanMs = 0
  }
  return result
}

// a target that walks a fixed way
async function follow (bot, ctx, c) {
  const inside = (command) => `execute in ${c.dimension} run ${command}`
  const { path: way, speed } = c.follow
  const tag = 'pathtarget'
  await send(inside(`summon armor_stand ${way[0][0] + 0.5} ${way[0][1]} ${way[0][2] + 0.5} {Tags:["${tag}"],NoGravity:1b}`))
  let entity = null
  for (let i = 0; i < 40 && !entity; i++) {
    await sleep(100)
    entity = bot.nearestEntity((e) => e.name === 'armor_stand')
  }
  if (!entity) throw new Error('no target')
  let moving = true
  const walk = (async () => {
    for (let i = 1; i < way.length; i++) {
      const [ax, ay, az] = way[i - 1]
      const [bx, by, bz] = way[i]
      const steps = Math.ceil(Math.hypot(bx - ax, bz - az) / (speed * 0.2))
      for (let s = 1; s <= steps; s++) {
        const t = s / steps
        await send(inside(`tp @e[tag=${tag},limit=1] ${ax + (bx - ax) * t + 0.5} ${ay + (by - ay) * t} ${az + (bz - az) * t + 0.5}`))
        await sleep(200)
      }
    }
    moving = false
  })()
  bot.pathfinder.setGoal(new ctx.goals.GoalFollow(entity, 2), true)
  const deadline = Date.now() + c.timeout
  while (Date.now() < deadline) {
    await sleep(100)
    if (!moving && bot.entity.position.distanceTo(entity.position) <= 3) break
  }
  await walk
  bot.pathfinder.setGoal(null)
  await send(inside(`kill @e[tag=${tag}]`))
  if (Date.now() >= deadline) throw new Error('never caught up')
}

// the median time of all runs of a course, and the worst of everything else
function summary (results) {
  const rows = ['| Course | Old s (runs) | New s (runs) | Old ok/damage/stuck | New ok/damage/stuck | Stalls old / new | New min ticks/s |', '|---|---|---|---|---|---|---|']
  const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1]
  for (const name of [...new Set(results.map((r) => r.course))]) {
    const [old, own] = ['old', 'new'].map((finder) => results.filter((r) => r.course === name && r.finder === finder))
    const time = (runs) => runs.length ? `${median(runs.map((r) => r.time)).toFixed(1)} (${runs.map((r) => r.ok ? r.time.toFixed(1) : 'fail').join(', ')})` : ''
    const rest = (runs) => runs.length ? `${runs.filter((r) => r.ok).length}/${runs.length}, ${Math.max(...runs.map((r) => r.damage)).toFixed(1)}, ${runs.reduce((n, r) => n + r.stuck, 0)}` : ''
    rows.push(`| ${name} | ${time(old)} | ${time(own)} | ${rest(old)} | ${rest(own)} | ${[old, own].map((runs) => runs.length ? runs.reduce((n, r) => n + r.stalls, 0) : '').join(' / ')} | ${own.length ? Math.min(...own.map((r) => r.minTps)) : ''} |`)
  }
  return rows.join('\n')
}

function table (results) {
  const rows = ['| Course | Finder | Success | Time s | Damage | Stuck | ticks/s avg (min 1s) | Max loop lag ms | Corrections | Stalls | Lava gap (ticks over) | Note |', '|---|---|---|---|---|---|---|---|---|---|---|---|']
  for (const r of results) {
    rows.push(`| ${r.course} | ${r.finder} | ${r.ok ? 'yes' : 'NO'} | ${r.time.toFixed(1)} | ${r.damage.toFixed(1)} | ${r.stuck} | ${r.tps.toFixed(1)} (${r.minTps}) | ${Math.round(r.lag)} | ${r.corrections} | ${r.stalls} | ${r.lavaGap < 9 ? `${r.lavaGap} (${r.overLava})` : ''} | ${r.note.replace(/\|/g, '/').slice(0, 140)} |`)
  }
  return rows.join('\n')
}

async function main () {
  const results = []
  const bots = {}
  try {
    for (const c of courses) {
      if (only && !only.includes(c.name)) continue
      for (let attempt = 0; attempt < repeat; attempt++) for (const finder of finders) {
        try {
          if (!bots[finder] || bots[finder].ended) {
            bots[finder] = await join(finder)
            bots[finder].vec = (x, y, z) => new (require('vec3').Vec3)(x + 0.5, y, z + 0.5)
            bots[finder].once('end', function () { this.ended = true })
          }
          // one bot on the server at a time: the courses are not shared
          for (const [name, other] of Object.entries(bots)) if (name !== finder) await send(`gamemode spectator ${other.username}`)
          const result = await run(bots[finder], finder, c, attempt)
          results.push(result)
          console.log(JSON.stringify(result))
          fs.writeFileSync(out, JSON.stringify(results, null, 1))
        } catch (err) {
          console.log(`${c.name} ${finder}: ${err.stack}`)
          bots[finder]?.quit()
          bots[finder] = null
        }
      }
    }
  } finally {
    for (const bot of Object.values(bots)) bot?.quit()
  }
  console.log(`\n${table(results)}`)
  console.log(`\n${summary(results)}`)
  await sleep(500)
  process.exit(0)
}

if (require.main === module) main()
module.exports = { join, prepare, sleep, around }
