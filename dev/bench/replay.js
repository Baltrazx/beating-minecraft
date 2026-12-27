// Plays recorded trouble (pathfinder/recorder.js) again.
//   node dev/bench/replay.js [file or folder ...]      offline: what the search makes of it now
//     --accept      keep that as what is expected of each case (<case>.expect.json beside it)
//     --verbose     the steps of every way found
//   node dev/bench/replay.js --world <file ...>        built on the test server and walked (--trace)
//     --at 100000,100000   where to build (x,z)
// A case with expectations that are no longer met makes the offline run fail, so a folder of kept
// cases (data/failures, or a copy of the ones that matter) is a regression test.
const fs = require('fs')
const path = require('path')
const { load, folder } = require('../../pathfinder/recorder')
const { table } = require('../../pathfinder/world/blocks')
const { search } = require('../../pathfinder/search/search')
const goals = require('../../pathfinder/goals')

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(`--${name}`)
const value = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : fallback
}
const named = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--at')

function files () {
  const given = named.length ? named : [process.env.PATHFINDER_RECORD === 'off' ? 'data/failures' : folder()]
  return given.flatMap((f) => {
    if (!fs.existsSync(f)) return []
    if (!fs.statSync(f).isDirectory()) return [f]
    return fs.readdirSync(f).filter((n) => n.endsWith('.json.gz')).sort().map((n) => path.join(f, n))
  })
}

const cell = (p) => ({ x: Math.floor(p[0]), y: Math.floor(p[1] + 0.2), z: Math.floor(p[2]) })
const inside = (c, record) => ['x', 'y', 'z'].every((k, i) => {
  const at = c[k] - record.box.min[i]
  return at >= 0 && at < record.box.size[i]
})

// where to search from: where the walk set off, a few seconds before the trouble, and there
function starts (record) {
  const found = []
  const add = (name, p) => {
    const c = cell(p)
    if (inside(c, record) && !found.some(([, o]) => o.x === c.x && o.y === c.y && o.z === c.z)) found.push([name, c])
  }
  if (record.from) add('set off', record.from)
  const before = record.trail.filter(([t, , , , ground]) => t < -4 && ground).pop()
  if (before) add('before', before.slice(1, 4))
  add('there', record.at)
  return found
}

function plan (record, start, budgetMs) {
  const blocks = table(record.version ?? '26.1')
  const world = new (require('../../pathfinder/search/search').Terrain)(record.grid, blocks)
  const rules = { ...record.rules, budgetMs }
  const H = world.surface(start.x, start.y, start.z) ?? start.y
  return search(record.grid, blocks, { start: { ...start, H }, goal: goals.revive(record.goal, null), rules })
}

const RANK = { success: 3, partial: 2, noPath: 1, timeout: 0 }

function offline () {
  let failed = 0
  const list = files()
  if (!list.length) console.log('no cases')
  for (const file of list) {
    const record = load(file)
    console.log(`== ${path.basename(file)}  ${record.kind}: ${record.detail}`)
    console.log(`   ${record.dimension} at ${record.at} goal ${record.goal ? `${record.goal.type} ${record.goal.args}` : 'none'}`)
    if (!record.goal || !record.rules) continue
    const result = {}
    for (const [name, start] of starts(record)) {
      const found = plan(record, start, 1200)
      result[name] = { status: found.status, cost: Math.round(found.cost ?? 0), left: Math.round(found.left ?? 0) }
      console.log(`   from ${name} ${start.x},${start.y},${start.z}: ${found.status} in ${Math.round(found.time ?? 0)} ms, ${found.expanded} places, cost ${result[name].cost}, left ${result[name].left}, ${found.steps.length} steps${found.reason ? ` (${found.reason})` : ''}`)
      if (flag('verbose')) console.log(`      ${found.steps.map((s) => `${s.move}@${s.x},${s.y},${s.z}`).join(' ')}`)
    }
    const expect = `${file}.expect.json`
    if (flag('accept')) fs.writeFileSync(expect, JSON.stringify(result, null, 1))
    else if (fs.existsSync(expect)) {
      for (const [name, was] of Object.entries(JSON.parse(fs.readFileSync(expect)))) {
        const is = result[name]
        const worse = !is || RANK[is.status] < RANK[was.status] ||
          (is.status === was.status && (is.cost > was.cost * 1.1 + 5 && is.left >= was.left - 3))
        if (!worse) continue
        failed++
        console.log(`   WORSE from ${name}: ${JSON.stringify(is)}, expected ${JSON.stringify(was)}`)
      }
    }
  }
  if (failed) process.exitCode = 1
}

// --- in the test world ---

// boxes of one state covering the case: runs along x, joined along z where they match
function boxes (record) {
  const { min, size } = record.box
  const out = []
  for (let y = 0; y < size[1]; y++) {
    let open = new Map() // "x1,x2,state" -> box, those that reached the row before
    for (let z = 0; z < size[2]; z++) {
      const next = new Map()
      for (let x = 0; x < size[0];) {
        const state = record.get(min[0] + x, min[1] + y, min[2] + z)
        let end = x
        while (end + 1 < size[0] && record.get(min[0] + end + 1, min[1] + y, min[2] + z) === state) end++
        if (state > 0) {
          const key = `${x},${end},${state}`
          const box = open.get(key) ?? { x1: x, x2: end, z1: z, z2: z, y, state }
          box.z2 = z
          next.set(key, box)
          if (!open.has(key)) out.push(box)
        }
        x = end + 1
      }
      open = next
    }
  }
  return out
}

async function inWorld () {
  process.env.PATHFINDER_RECORD = 'off'
  const { send } = require('../server-console')
  const { createContext } = require('../../bot/context')
  const { goto } = require('../../bot/skills/moving/move')
  const { join, sleep } = require('./run')
  const [ox, oz] = value('at', '100000,100000').split(',').map(Number)
  const bot = await join('new', 'Replay')
  const Block = require('prismarine-block')(bot.registry)
  const spelled = (state) => {
    const block = Block.fromStateId(state, 0)
    const props = Object.entries(block.getProperties()).map(([k, v]) => `${k}=${v}`).join(',')
    return `minecraft:${block.name}${props ? `[${props}]` : ''}`
  }
  let n = 0
  for (const file of files()) {
    const record = load(file)
    if (!record.goal) continue
    const { min, size } = record.box
    // moved by whole chunks
    const dx = Math.round((ox + 512 * n++ - min[0]) / 16) * 16
    const dz = Math.round((oz - min[2]) / 16) * 16
    const run = (command) => `execute in ${record.dimension.includes(':') ? record.dimension : `minecraft:${record.dimension}`} run ${command}`
    const area = `${min[0] + dx} ${min[2] + dz} ${min[0] + dx + size[0] - 1} ${min[2] + dz + size[2] - 1}`
    const began = starts(record)[0]
    if (!began) continue
    const start = began[1]
    await send(`gamemode spectator ${bot.username}`, run(`tp ${bot.username} ${start.x + dx} ${min[1] + size[1] + 5} ${start.z + dz}`), run(`forceload add ${area}`))
    await sleep(8000)
    for (let y = 0; y < size[1]; y += 8) {
      await send(run(`fill ${min[0] + dx} ${min[1] + y} ${min[2] + dz} ${min[0] + dx + size[0] - 1} ${min[1] + Math.min(y + 7, size[1] - 1)} ${min[2] + dz + size[2] - 1} minecraft:air strict`))
    }
    const all = boxes(record)
    for (let i = 0; i < all.length; i += 100) {
      await send(...all.slice(i, i + 100).map((b) => run(`fill ${min[0] + dx + b.x1} ${min[1] + b.y} ${min[2] + dz + b.z1} ${min[0] + dx + b.x2} ${min[1] + b.y} ${min[2] + dz + b.z2} ${spelled(b.state)} strict`)))
      await sleep(100)
    }
    await sleep(3000)
    const items = ['iron_pickaxe', 'iron_shovel']
    if (record.rules.scaffold) items.push(`cobblestone ${Math.min(record.rules.scaffold, 576)}`)
    const H = record.from ? record.from[1] : start.y
    await send(run(`tp ${bot.username} ${start.x + 0.5 + dx} ${Math.max(start.y, H)} ${start.z + 0.5 + dz}`), `clear ${bot.username}`, `gamemode survival ${bot.username}`,
      `effect give ${bot.username} instant_health 1 10`, `effect give ${bot.username} saturation 2 20`, ...items.map((i) => `give ${bot.username} ${i}`))
    await sleep(4000)
    await bot.waitForChunksToLoad().catch(() => {})
    const data = { type: record.goal.type, args: [...record.goal.args] }
    if (!['GoalY'].includes(data.type)) data.args[0] += dx
    if (/XZ/.test(data.type)) data.args[1] += dz
    else if (data.type !== 'GoalY') data.args[2] += dz
    const ctx = createContext(bot)
    // the reflexes of the game against drowning, lava and fire
    require('../../bot/skills/surviving/hazards').install(ctx)
    const goal = data.type === 'GoalLookAtBlock' ? null : goals.revive(data, null)
    if (!goal) continue
    let damage = 0
    let health = bot.health
    let died = false
    const hurt = () => {
      if (bot.health < health) damage += health - bot.health
      health = bot.health
    }
    const death = () => { died = true; ctx.aborted = 'death' }
    bot.on('health', hurt)
    bot.on('death', death)
    const t = Date.now()
    let note = ''
    const watch = flag('trace') && setInterval(() => console.log(((Date.now() - t) / 1000).toFixed(0), bot.entity.position.offset(-dx, 0, -dz).toString(), 'air', bot.oxygenLevel, JSON.stringify(bot.pathfinder.executor.path[bot.pathfinder.executor.index]?.move ?? ''), ctx.emergency || '', Object.keys(bot.controlState).filter((k) => bot.controlState[k]).join('+'), bot.targetDigBlock?.name ?? ''), 2000)
    // as the game does it: again after the air guard or another reflex has taken the walk over
    for (let i = 0; i < 5 && !died; i++) {
      while (ctx.emergency) await sleep(200)
      try {
        await goto(ctx, goal, { timeout: 60000, interruptible: false })
        note = ''
        break
      } catch (err) {
        note = err.message.slice(0, 200)
        await sleep(1000)
      }
    }
    const took = (Date.now() - t) / 1000
    // where it stays it has to be able to live: the air guard has this long to get it out
    let air = bot.oxygenLevel ?? 20
    for (let i = 0; i < 30 && !died; i++) {
      await sleep(1000)
      air = Math.min(air, bot.oxygenLevel ?? 20)
    }
    console.log(`${path.basename(file)}: ${died ? 'DIED' : note ? 'FAILED, alive' : 'arrived'} after ${took.toFixed(1)} s, damage ${damage.toFixed(1)}, lowest air ${air}, air now ${bot.oxygenLevel}, at ${bot.entity.position.offset(-dx, 0, -dz).floored()} ${note}`)
    clearInterval(watch)
    bot.removeListener('health', hurt)
    bot.removeListener('death', death)
    ctx.mlg.uninstall()
    bot.pathfinder.setGoal(null)
    await send(`gamemode spectator ${bot.username}`, run(`forceload remove ${area}`))
    await sleep(1000)
  }
  bot.quit()
  await sleep(500)
  process.exit(process.exitCode ?? 0)
}

if (flag('world')) inWorld()
else offline()
