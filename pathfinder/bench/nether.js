// Long walks in the real Nether of the test server, with the walking the bot does there (roamTo
// out, travel back). The ground of a route is copied aside once and put back before every run, so
// that each run meets the same blocks.
//   node pathfinder/bench/nether.js --pick     choose routes and copy their ground aside
//   node pathfinder/bench/nether.js [--only 0,1] [--ghasts 2] [--repeat 3] [--out file.json]
//     [--routes file]   where the routes are kept (default data/test/nether-routes.json)
//     [--timeout 240]   seconds per walk
const fs = require('fs')
const path = require('path')
const { send } = require('../../web-viewer/arena/console')
const { createContext } = require('../../bot/skills/context')
const { join, sleep } = require('./run')

process.env.PATHFINDER_RECORD ||= 'off'

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : fallback
}
const file = arg('routes', path.join(__dirname, '..', '..', 'data', 'test', 'nether-routes.json'))
const ghasts = Number(arg('ghasts', 0))
const repeat = Number(arg('repeat', 1))
const timeout = Number(arg('timeout', 240)) * 1000
const out = arg('out', '/dev/null')

const nether = (command) => `execute in minecraft:the_nether run ${command}`
const ASIDE = 20000 // the copies lie this far east
const LOW = 28
const HIGH = 100
const MARGIN = 32
// where routes are looked for, and which way they go
const AREAS = [[300, 300, 1, 0], [-600, 200, 0, 1], [900, -700, -1, 0], [-300, -900, 0, -1], [1400, 900, 1, 0], [-1200, -400, 0, 1]]
const LENGTH = 100

const box = ({ start, goal }) => [
  Math.floor(Math.min(start.x, goal.x)) - MARGIN, Math.floor(Math.min(start.z, goal.z)) - MARGIN,
  Math.floor(Math.max(start.x, goal.x)) + MARGIN, Math.floor(Math.max(start.z, goal.z)) + MARGIN
]

// /clone takes 32768 blocks at once
async function copy (route, from, to) {
  const [x1, z1, x2, z2] = box(route)
  await send(nether(`forceload add ${x1 + from} ${z1} ${x2 + from} ${z2}`), nether(`forceload add ${x1 + to} ${z1} ${x2 + to} ${z2}`))
  await sleep(from === 0 && to ? 20000 : 3000)
  const height = HIGH - LOW + 1
  for (let x = x1; x <= x2; x += 16) {
    for (let z = z1; z <= z2; z += 16) {
      const wide = [Math.min(15, x2 - x), Math.min(15, z2 - z)]
      for (let y = LOW; y <= HIGH; y += 64) {
        await send(nether(`clone ${x + from} ${y} ${z} ${x + from + wide[0]} ${Math.min(y + 63, HIGH)} ${z + wide[1]} ${x + to} ${y} ${z} strict replace force`))
      }
      await sleep(20)
    }
  }
  await sleep(1000)
  await send(nether(`forceload remove ${x1 + from} ${z1} ${x2 + from} ${z2}`), nether(`forceload remove ${x1 + to} ${z1} ${x2 + to} ${z2}`))
  return height
}

async function spread (bot, x, z) {
  await send(`gamemode spectator ${bot.username}`, nether(`tp ${bot.username} ${x} 110 ${z}`))
  await sleep(8000)
  await send(nether(`spreadplayers ${x} ${z} 0 20 under 90 false ${bot.username}`))
  await sleep(3000)
  return { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z }
}

async function pick (bot) {
  const routes = []
  for (const [x, z, dx, dz] of AREAS) {
    const start = await spread(bot, x, z)
    const goal = await spread(bot, x + dx * LENGTH, z + dz * LENGTH)
    const route = { start, goal }
    await copy(route, 0, ASIDE)
    routes.push(route)
    console.log(JSON.stringify(route))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(routes))
  }
}

// fireballs off the wire, whatever code is under test: shot, sent back, hit us
function count (bot, result) {
  const balls = new Map()
  const on = {
    spawn_entity: (p) => {
      if (bot.entities[p.entityId]?.name !== 'fireball') return
      balls.set(p.entityId, { v: p.velocity, back: false, hit: false })
      result.shot++
    },
    entity_velocity: (p) => {
      const ball = balls.get(p.entityId)
      if (!ball || ball.back || p.velocity.x * ball.v.x + p.velocity.y * ball.v.y + p.velocity.z * ball.v.z >= 0) return
      ball.back = true
      result.returned++
    },
    damage_event: (p) => {
      const ball = balls.get(p.sourceDirectId - 1)
      if (!ball || ball.hit || p.entityId !== bot.entity.id) return
      ball.hit = true
      result.hit++
    }
  }
  for (const [name, listener] of Object.entries(on)) bot._client.on(name, listener)
  return () => { for (const [name, listener] of Object.entries(on)) bot._client.removeListener(name, listener) }
}

async function walk (bot, n, route) {
  const inBox = box(route)
  // away while the ground is put back: a bot that watches is sent every block of it, and stands
  // still for longer than the server waits for an answer
  await send(`gamemode spectator ${bot.username}`, `execute in minecraft:overworld run tp ${bot.username} 0 200 0`)
  await sleep(2000)
  await copy(route, ASIDE, 0)
  await send(nether(`tp ${bot.username} ${route.start.x} 120 ${route.start.z}`))
  await sleep(4000)
  await send(nether('kill @e[type=!player,distance=0..]'))
  const { start, goal } = route
  await send(nether(`tp ${bot.username} ${start.x} ${start.y} ${start.z}`))
  await sleep(1500)
  await send(
    `clear ${bot.username}`, `effect clear ${bot.username}`, `gamemode survival ${bot.username}`,
    `effect give ${bot.username} instant_health 1 10`, `effect give ${bot.username} saturation 3 20`,
    ...['helmet head', 'chestplate chest', 'leggings legs'].map((p) => `item replace entity ${bot.username} armor.${p.split(' ')[1]} with iron_${p.split(' ')[0]}`),
    `item replace entity ${bot.username} armor.feet with golden_boots`, `item replace entity ${bot.username} weapon.offhand with shield`,
    ...['iron_sword', 'iron_pickaxe', 'iron_pickaxe', 'iron_shovel', 'cobblestone 192', 'cooked_beef 16'].map((item) => `give ${bot.username} ${item}`)
  )
  await sleep(3000)
  await bot.waitForChunksToLoad().catch(() => {})
  // ghasts beside the way, in open air over it where there is some
  const summon = []
  for (let i = 0; i < ghasts; i++) {
    const t = (i + 1) / (ghasts + 1)
    const x = start.x + (goal.x - start.x) * t
    const z = start.z + (goal.z - start.z) * t
    const side = i % 2 ? 24 : -24
    const at = { x: Math.round(x + Math.sign(goal.z - start.z || 1) * side * (Math.abs(goal.z - start.z) > Math.abs(goal.x - start.x) ? 1 : 0)), z: Math.round(z + (Math.abs(goal.x - start.x) >= Math.abs(goal.z - start.z) ? side : 0)) }
    let y = 80
    const open = (y) => [0, 2, 4].every((dy) => [-2, 2].every((d) => bot.blockAt(bot.entity.position.offset(at.x - bot.entity.position.x + d, y + dy - bot.entity.position.y, at.z - bot.entity.position.z))?.name === 'air'))
    while (y > 45 && !open(y)) y -= 3
    summon.push(nether(`summon ghast ${at.x} ${y} ${at.z} {PersistenceRequired:1b,Tags:["bench"]}`))
  }
  const ctx = createContext(bot)
  const { roamTo, travel } = require('../../bot/goals/nether')
  const to = new (require('vec3').Vec3)(goal.x, goal.y, goal.z)
  const back = n % 2 === 1 // every other one is a way back: to the spot, height and all
  const result = { route: n, way: back ? 'travel' : 'roam', ghasts, ok: false, time: 0, damage: 0, deaths: 0, left: 0, placed: 0, shot: 0, returned: 0, hit: 0, maxLag: 0, note: '' }
  let health = bot.health
  const hurt = () => {
    if (bot.health < health) result.damage += health - bot.health
    health = bot.health
  }
  const died = () => { result.deaths++; ctx.aborted = 'death' }
  const laid = (was, is) => { if (is?.name === 'cobblestone' && was && was.boundingBox !== 'block' && is.position.distanceTo(bot.entity.position) < 6) result.placed++ }
  let beatAt = performance.now()
  const beat = setInterval(() => {
    const now = performance.now()
    result.maxLag = Math.max(result.maxLag, Math.round(now - beatAt - 20))
    beatAt = now
  }, 20)
  const others = ['zombified_piglin', 'piglin', 'piglin_brute', 'hoglin', 'skeleton', 'magma_cube', 'blaze', 'enderman', 'strider']
  const clearing = setInterval(() => send(...others.map((name) => `execute at ${bot.username} run kill @e[type=${name},distance=..48]`)), 2000)
  const uncount = count(bot, result)
  bot.on('health', hurt)
  bot.on('death', died)
  bot.on('blockUpdate', laid)
  await send(...summon)
  const began = performance.now()
  const limit = setTimeout(() => { ctx.aborted = 'timeout'; bot.pathfinder.setGoal(null) }, timeout)
  const near = () => Math.hypot(bot.entity.position.x - goal.x, bot.entity.position.z - goal.z)
  try {
    if (back) {
      await travel(ctx, to, 3)
      result.ok = bot.entity.position.distanceTo(to) <= 5
    } else result.ok = await roamTo(ctx, to, () => false, timeout)
  } catch (err) {
    result.note = err.message.slice(0, 200)
  }
  clearTimeout(limit)
  result.time = +((performance.now() - began) / 1000).toFixed(1)
  result.left = Math.round(back ? bot.entity.position.distanceTo(to) : near())
  result.ok = result.ok && !result.deaths
  clearInterval(beat)
  clearInterval(clearing)
  uncount()
  bot.removeListener('health', hurt)
  bot.removeListener('death', died)
  bot.removeListener('blockUpdate', laid)
  ctx.aborted = 'done'
  bot.pathfinder.setGoal(null)
  bot.clearControlStates()
  bot.deactivateItem()
  ctx.mlg.uninstall()
  await send(`gamemode spectator ${bot.username}`, nether('kill @e[type=ghast]'), nether('kill @e[type=fireball]'))
  if (result.deaths) await sleep(3000)
  return result
}

async function main () {
  let bot = null
  // a lost connection costs the walk under way, not the ones to come
  const connect = async () => {
    if (bot && !bot.ended) return bot
    bot = await join('new')
    bot.once('end', function () { this.ended = true })
    bot.on('death', () => setTimeout(() => bot.respawn?.(), 500))
    return bot
  }
  await connect()
  await send('difficulty normal', nether('gamerule spawn_mobs false'))
  if (argv.includes('--pick')) await pick(bot)
  else {
    const routes = JSON.parse(fs.readFileSync(file))
    const only = arg('only')?.split(',').map(Number)
    const results = []
    for (let r = 0; r < repeat; r++) {
      for (let n = 0; n < routes.length; n++) {
        if (only && !only.includes(n)) continue
        const result = await walk(await connect(), n, routes[n])
        if (bot.ended) result.note = `disconnected; ${result.note}`
        results.push(result)
        console.log(JSON.stringify(result))
        fs.writeFileSync(out, JSON.stringify(results, null, 1))
      }
    }
    const sum = (k) => results.reduce((a, b) => a + b[k], 0)
    console.log(`${results.filter((r) => r.ok).length}/${results.length} there, ${sum('time').toFixed(0)} s, damage ${sum('damage').toFixed(0)}, deaths ${sum('deaths')}, blocks placed ${sum('placed')}`)
  }
  await send('gamerule spawn_mobs true', nether('gamerule spawn_mobs true'), 'difficulty easy')
  bot.quit()
  await sleep(500)
  process.exit(0)
}

main()
