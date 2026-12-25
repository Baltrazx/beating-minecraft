// What happened in each run, for the dashboard: stage splits, walked path, deaths, and what the
// bot carried when it died. Kept in <data dir>/history, separate from stats.json and bounded.
const fs = require('fs')
const path = require('path')
const config = require('../config')
const log = require('./log')
const memory = require('./memory')

const dir = path.join(config.dataDir, 'history')
const MAX_RUNS = 40 // runs that got past the food stage
const MAX_DEATHS = 200
const MAX_POINTS = 2000 // per run
const STEP = 4 // blocks between two points of the path

const read = (name, fallback) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) } catch { return fallback }
}
function write (name, data) {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, name)
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data))
    fs.renameSync(`${file}.tmp`, file)
  } catch (err) {
    log.warn(`Run history not saved: ${err.code || 'error'}`)
  }
}

const index = read('index.json', { runs: [], deaths: [] })
let current = read('current.json', null)

// thoughts and messages are public: no server paths, addresses or stack traces
function clean (text) {
  return String(text).split('\n')[0]
    .replaceAll(`${config.host}:${config.port}`, 'the server')
    .replaceAll(config.host, 'the server')
    .replace(/\b[a-z]+:\/\/\S+/gi, '…')
    .replace(/(?:\b[A-Za-z]:)?(?:[\\/][\w.@~+-]+){2,}[\\/]?/g, '…')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, 'the server')
    .slice(0, 300)
}

const NOT_CUBE = /door|slab|stairs|fence|wall|bed$|chest|pane|bars|ladder|anvil|torch|head|skull|cactus|hopper|cauldron/

const slot = (bot, i) => (i && {
  name: i.name,
  count: i.count,
  label: i.displayName ?? i.label,
  cube: bot.registry.blocksByName[i.name]?.boundingBox === 'block' && !NOT_CUBE.test(i.name)
}) || null

function inventory (bot) {
  const slots = bot.inventory.slots
  return {
    held: bot.quickBarSlot,
    armor: slots.slice(5, 9).map((i) => slot(bot, i)),
    offhand: slot(bot, slots[45]),
    main: slots.slice(9, 36).map((i) => slot(bot, i)),
    hotbar: slots.slice(36, 45).map((i) => slot(bot, i))
  }
}

const dimensionCode = (name = '') => name.includes('nether') ? 'n' : name.includes('end') ? 'e' : 'o'

// the record of the run that stats.json is counting right now
function record (run, world) {
  if (current?.id === run.startedAt) return current
  current = {
    id: run.startedAt,
    world: world.number,
    // history began in the middle of this run: earlier times and path are unknown
    partial: run.seconds > 15,
    seeded: false,
    goals: [],
    splits: {},
    path: [],
    step: STEP,
    events: []
  }
  return current
}

let last = null // newest inventory of the living bot, it is already empty when the death arrives

function tick (bot, run, world) {
  const rec = record(run, world)
  rec.seconds = run.seconds
  const pos = bot.entity?.position
  if (!pos || !(bot.health > 0) || run.seconds < 3) return
  const now = Date.now()
  const snap = inventory(bot)
  const filled = [...snap.armor, snap.offhand, ...snap.main, ...snap.hotbar].some(Boolean)
  if (filled || !last || now - last.time > 5000) last = { time: now, inventory: snap, xp: bot.experience?.level ?? 0 }
  if (last) Object.assign(last, { health: bot.health, food: bot.food })

  const d = dimensionCode(bot.game.dimension)
  const at = [Math.floor(pos.x), Math.floor(pos.z)]
  const point = rec.path[rec.path.length - 1]
  if (point && point[3] !== d) {
    // the only way to another dimension within a life is a portal
    rec.events.push({ type: 'portal', t: run.seconds, d: point[3], x: point[1], z: point[2] },
      { type: 'portal', t: run.seconds, d, x: at[0], z: at[1] })
  }
  if (!point || point[3] !== d || Math.hypot(at[0] - point[1], at[1] - point[2]) >= rec.step) {
    rec.path.push([run.seconds, ...at, d])
    if (rec.path.length > MAX_POINTS) {
      rec.path = rec.path.filter((p, i) => i % 2 === 0 || i === rec.path.length - 1)
      rec.step *= 1.5
    }
  }
  const fortress = memory.get('fortress')
  if (d === 'n' && fortress && !rec.events.some((e) => e.type === 'fortress') &&
      Math.hypot(at[0] - fortress[0], at[1] - fortress[2]) < 48) {
    rec.events.push({ type: 'fortress', t: run.seconds, d, x: fortress[0], z: fortress[2] })
  }
  if (run.seconds % 10 === 0) save()
}

// note when each stage was reached in this run
function progress (goals, run, world) {
  const rec = record(run, world)
  rec.goals = goals.map((g) => ({ id: g.id, title: g.title }))
  let changed = false
  for (const g of goals) {
    if (!g.thisRun || g.id in rec.splits) continue
    rec.splits[g.id] = rec.partial && !rec.seeded ? null : run.seconds
    changed = true
  }
  rec.seeded = true
  if (changed) save()
}

const order = (a, b) => b.stage - a.stage || a.stageSeconds - b.stageSeconds

// further is better, at the same stage the faster run wins
const best = () => [...index.runs].filter((r) => r.stage > 0).sort(order)[0] ?? null

// past the food stage: a later goal reached, or the first three in a row
function farEnough (rec, stage) {
  const food = rec.goals.findIndex((g) => g.id === 'food')
  return stage >= 3 || rec.goals.some((g, i) => i > food && g.id in rec.splits)
}

let latest = null // the death that may still get its message

function died (run, pos, world, message) {
  const rec = record(run, world)
  const bot = last && Date.now() - last.time < 30000 ? last : null
  const d = rec.path.length ? rec.path[rec.path.length - 1][3] : 'o'
  const spot = pos.map(Math.floor)
  const thoughts = log.entries.filter((e) => !e.text.startsWith('Died at'))
    .slice(-6).map((e) => ({ time: e.time, level: e.level, text: clean(e.text) }))
  const death = {
    time: Date.now(),
    runId: rec.id,
    world: world.number,
    seconds: run.seconds,
    stage: run.stage,
    goal: run.activeTitle,
    pos: spot,
    dimension: d,
    message: message ? clean(message) : null,
    food: bot?.food ?? null,
    doing: thoughts[thoughts.length - 1]?.text ?? null
  }
  index.deaths = [death, ...index.deaths].slice(0, MAX_DEATHS)
  rec.events.push({ type: 'death', t: run.seconds, d, x: spot[0], z: spot[2] })
  rec.path.push([run.seconds, spot[0], spot[2], d])

  let saved = null
  if (farEnough(rec, run.stage)) {
    const summary = {
      id: rec.id,
      world: rec.world,
      endedAt: death.time,
      seconds: run.seconds,
      stage: run.stage,
      stageSeconds: run.stageSeconds,
      total: rec.goals.length,
      furthest: [...rec.goals].reverse().find((g) => g.id in rec.splits)?.title ?? null,
      partial: rec.partial,
      message: death.message
    }
    saved = { ...rec, ...summary, death: { ...death, thoughts }, inventory: bot?.inventory ?? null, xp: bot?.xp ?? 0 }
    write(`run-${rec.id}.json`, saved)
    index.runs = [summary, ...index.runs.filter((r) => r.id !== rec.id)]
    // the oldest runs go first, the best one stays
    const keep = best()?.id
    while (index.runs.length > MAX_RUNS) {
      const at = index.runs.map((r) => r.id !== keep).lastIndexOf(true)
      const [gone] = index.runs.splice(at, 1)
      fs.rmSync(path.join(dir, `run-${gone.id}.json`), { force: true })
    }
  }
  latest = { death, saved }
  write('index.json', index)
  last = null
  current = null
  fs.rmSync(path.join(dir, 'current.json'), { force: true })
}

// the server's message can arrive just after the death
function deathMessage (text) {
  if (!latest || latest.death.message || Date.now() - latest.death.time > 3000) return
  const { death, saved } = latest
  death.message = clean(text)
  if (saved) {
    saved.message = saved.death.message = death.message
    write(`run-${saved.id}.json`, saved)
    const summary = index.runs.find((r) => r.id === saved.id)
    if (summary) summary.message = death.message
  }
  write('index.json', index)
}

function save () {
  if (current) write('current.json', current)
}

// once: the few deaths stats.json remembers from before there was a history
function seed (deaths) {
  if (index.seeded) return
  index.seeded = true
  const older = deaths.filter((d) => !index.deaths.some((k) => Math.abs(k.time - d.time) < 1000))
    .map((d) => ({ ...d, goal: d.activeTitle, message: d.message ? clean(d.message) : null }))
  index.deaths = [...index.deaths, ...older].sort((a, b) => b.time - a.time).slice(0, MAX_DEATHS)
  write('index.json', index)
}

// one past run in full; only ids listed in the index are ever read
const run = (id) => index.runs.some((r) => r.id === id) ? read(`run-${id}.json`, null) : null

module.exports = {
  tick,
  progress,
  died,
  deathMessage,
  save,
  seed,
  run,
  clean,
  slot,
  inventory,
  current: () => current,
  list: () => ({ runs: index.runs, deaths: index.deaths, best: best()?.id ?? null }),
  best: () => {
    const summary = best()
    const full = summary && run(summary.id)
    return full && { ...summary, splits: full.splits }
  }
}
