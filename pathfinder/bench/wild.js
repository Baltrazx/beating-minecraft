// Walks over the generated world, where no course reaches: hills, woods, caves, water, lava seas.
//   node pathfinder/bench/wild.js [--finder new|old] [--dimension overworld|nether] [--from 0]
//     [--count 4] [--seed 1] [--out file.json] [--trace]
// Each spot is picked by number, so a walk that went wrong can be taken again. Digging changes the
// world: a second run over the same spot may find the tunnel of the first.
const fs = require('fs')
const { send } = require('../../web-viewer/arena/console')
const { createContext } = require('../../bot/skills/context')
const { goto } = require('../../bot/skills/move')
const { join, sleep, around } = require('./run')

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : fallback
}
const finders = arg('finder') ? [arg('finder')] : ['new', 'old']
const nether = arg('dimension', 'overworld') === 'nether'
const dimension = `minecraft:${nether ? 'the_nether' : 'overworld'}`
const from = Number(arg('from', 0))
const count = Number(arg('count', 4))
const seed = Number(arg('seed', 1))
const out = arg('out', '/dev/null')
const trace = argv.includes('--trace')
const distance = Number(arg('distance', nether ? 80 : 150))
const timeout = Number(arg('timeout', 90)) * 1000

// spot number n of this seed, and the way to walk from it
function spot (n) {
  let s = (seed * 1000003 + n * 7919 + 12345) % 2147483647
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647
  for (let i = 0; i < 4; i++) next()
  const reach = nether ? 1500 : 6000
  const x = Math.round((next() - 0.5) * 2 * reach)
  const z = Math.round((next() - 0.5) * 2 * reach)
  const angle = next() * Math.PI * 2
  return { x, z, tx: Math.round(x + Math.cos(angle) * distance), tz: Math.round(z + Math.sin(angle) * distance) }
}

async function prepare (bot, s, start) {
  const inside = (command) => `execute in ${dimension} run ${command}`
  await send(`gamemode spectator ${bot.username}`, inside(`tp ${bot.username} ${s.x} 140 ${s.z}`))
  await sleep(6000)
  await bot.waitForChunksToLoad().catch(() => {})
  // the same place for both finders
  if (start) await send(inside(`tp ${bot.username} ${start.x} ${start.y} ${start.z}`))
  else await send(inside(`spreadplayers ${s.x} ${s.z} 0 12 ${nether ? 'under 100 ' : ''}false ${bot.username}`))
  await sleep(1500)
  await send(
    `clear ${bot.username}`, `effect clear ${bot.username}`,
    `gamemode survival ${bot.username}`,
    `effect give ${bot.username} instant_health 1 10`, `effect give ${bot.username} saturation 2 20`,
    ...['iron_pickaxe', 'iron_shovel', 'iron_axe', 'cobblestone 64'].map((item) => `give ${bot.username} ${item}`)
  )
  await sleep(3000)
  await bot.waitForChunksToLoad().catch(() => {})
}

async function walk (bot, finder, n, s, start) {
  await prepare(bot, s, start)
  const began = performance.now()
  const at = bot.entity.position.clone()
  const ctx = createContext(bot)
  const result = { dimension: nether ? 'nether' : 'overworld', spot: n, finder, ok: false, time: 0, start: { x: at.x, y: at.y, z: at.z }, goal: [s.tx, s.tz], damage: 0, deaths: 0, corrections: 0, left: 0, maxLag: 0, resets: {}, note: '' }
  let health = bot.health
  // the last ticks before a hurt, with the steps around the one under way
  const recent = []
  const tick = () => {
    const { position: p, onGround } = bot.entity
    const e = bot.pathfinder.executor
    const t = e?.path[e.index]
    recent.push(`${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)} g${+onGround} ${t ? `${t.move}@${t.x},${t.h},${t.z}${t.pulled ? ' pulled' : ''}` : ''}`)
    if (recent.length > 30) recent.shift()
  }
  if (trace) bot.on('physicsTick', tick)
  const hurt = () => {
    if (trace && bot.health < health) {
      const e = bot.pathfinder.executor
      console.log(`  before:\n    ${recent.join('\n    ')}\n  path: ${e?.path.slice(Math.max(0, e.index - 8), e.index + 3).map((t) => `${t.move}@${t.x},${t.h},${t.z}`).join(' ')}`)
    }
    if (bot.health < health) {
      result.damage += health - bot.health
      if (trace) console.log(`  hurt ${(health - bot.health).toFixed(1)} at ${bot.entity.position} step ${JSON.stringify(bot.pathfinder.executor?.path[bot.pathfinder.executor.index] ?? null)} burning ${around(bot)}`)
    }
    health = bot.health
  }
  const died = () => { result.deaths++; ctx.aborted = 'death' }
  const corrected = () => result.corrections++
  const reset = (reason) => { result.resets[reason] = (result.resets[reason] ?? 0) + 1 }
  let beatAt = performance.now()
  const beat = setInterval(() => {
    const now = performance.now()
    result.maxLag = Math.max(result.maxLag, Math.round(now - beatAt - 20))
    beatAt = now
  }, 20)
  let second = 0
  const watch = trace && setInterval(() => console.log(`  ${++second}s ${bot.entity.position} ${JSON.stringify(bot.pathfinder.executor?.path[bot.pathfinder.executor.index] ?? null)}`), 1000)
  const clearing = setInterval(() => send(...['zombie', 'skeleton', 'spider', 'creeper', 'enderman', 'witch', 'slime', 'phantom', 'drowned', 'husk', 'stray', 'ghast', 'magma_cube', 'piglin', 'piglin_brute', 'hoglin', 'blaze'].map((name) => `execute at ${bot.username} run kill @e[type=${name},distance=..48]`)), 2000)
  bot.on('health', hurt)
  bot.on('death', died)
  bot.on('forcedMove', corrected)
  bot.on('path_reset', reset)
  const goal = new ctx.goals.GoalNearXZ(s.tx, s.tz, 3)
  try {
    await goto(ctx, goal, { timeout, interruptible: false })
    result.ok = result.deaths === 0
  } catch (err) {
    result.note = err.message.slice(0, 250)
  }
  result.time = +((performance.now() - began) / 1000 - 0).toFixed(1)
  result.left = Math.round(Math.hypot(bot.entity.position.x - s.tx, bot.entity.position.z - s.tz))
  if (result.ok && result.left > 6) {
    result.ok = false
    result.note = 'reported as arrival'
  }
  clearInterval(beat)
  clearInterval(clearing)
  if (watch) clearInterval(watch)
  bot.removeListener('health', hurt)
  bot.removeListener('physicsTick', tick)
  bot.removeListener('death', died)
  bot.removeListener('forcedMove', corrected)
  bot.removeListener('path_reset', reset)
  ctx.aborted = 'done'
  bot.pathfinder.setGoal(null)
  bot.clearControlStates()
  ctx.mlg.uninstall()
  return result
}

async function main () {
  const results = []
  const bots = {}
  try {
    for (let n = from; n < from + count; n++) {
      const s = spot(n)
      let start = arg('start') && JSON.parse(arg('start'))
      // taking turns at going first: the second one may profit from what the first has dug
      for (const finder of n % 2 ? [...finders].reverse() : finders) {
        try {
          if (!bots[finder] || bots[finder].ended) {
            bots[finder] = await join(finder)
            bots[finder].once('end', function () { this.ended = true })
          }
          for (const [name, other] of Object.entries(bots)) if (name !== finder) await send(`gamemode spectator ${other.username}`)
          const result = await walk(bots[finder], finder, n, s, start)
          start ??= result.start
          results.push(result)
          console.log(JSON.stringify(result))
          fs.writeFileSync(out, JSON.stringify(results, null, 1))
        } catch (err) {
          console.log(`spot ${n} ${finder}: ${err.stack}`)
          bots[finder]?.quit()
          bots[finder] = null
        }
      }
    }
  } finally {
    for (const bot of Object.values(bots)) bot?.quit()
  }
  await sleep(500)
  process.exit(0)
}

main()
