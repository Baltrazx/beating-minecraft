// One blaze fight on the test server, built from scratch, with one line as its result:
//   node dev/blaze/run.js run [version] [minutes]
//   node dev/blaze/run.js check [version]     offline: the tool and the decisions in the fight
// A version is a copy made by freeze.sh; without one the present code ("now") fights.
const [mode, version = 'now', minutes = '7'] = process.argv.slice(2)
const fs = require('fs')
const path = require('path')
const Module = require('module')
const { DATA, folderOf, createStallDetector, attackerName, resultLine, serverLags } = require('./parts')
const R = folderOf(version)
if (!fs.existsSync(R)) { console.log(`no version ${version} in ${path.dirname(R)}`); process.exit(2) }
const HOST = process.env.MC_HOST ||= '172.18.0.1'
process.env.DATA_DIR = path.join(DATA, 'state', `${version}-${Date.now()}`)
const req = Module.createRequire(path.join(R, 'bot', 'x.js'))

if (mode === 'check') require('./check')(R, req, version)
else if (mode === 'run') run()
else { console.log('usage: node dev/blaze/run.js run|check [version] [minutes]'); process.exit(2) }

function run () {
  const config = req('../shared/config')
  req('../mods').install(config.version, { folder: config.mods })
  const mineflayer = req('mineflayer')
  const { send, CONTAINER } = require('../server-console')
  const pathfinder = req('../pathfinder')
  const log = req('./records/log')
  const NAME = 'BlazeTest7', X = -6000, Z = 7000, Y = 70
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const stamp = new Date().toISOString().slice(5, 19).replace(/[T:]/g, '-')
  fs.mkdirSync(path.join(DATA, 'logs'), { recursive: true })
  fs.mkdirSync(process.env.DATA_DIR, { recursive: true })
  const file = path.join(DATA, 'logs', `${version}-${stamp}.log`)
  let began = null // start of the fight
  const note = (text) => fs.appendFileSync(file, `${began ? ((Date.now() - began) / 1000).toFixed(1) : '-'} ${text}\n`)
  log.on('entry', (e) => note(`[${e.level}] ${e.text}`))

  const bot = mineflayer.createBot({ host: HOST, port: Number(process.env.MC_PORT || 25610), username: NAME, version: config.version, auth: 'offline' })
  bot.setMaxListeners(60)
  bot.loadPlugin(pathfinder.plugin); bot.loadPlugin(req('./fixes/sight')); bot.loadPlugin(req('./skills/fighting/combat').armed)
  const cmd = async (...c) => { await send(...c); await sleep(700) }
  const nether = (c) => `execute in minecraft:the_nether run ${c}`

  const stalls = createStallDetector()
  const tally = { rods: 0, kills: 0, damage: {}, apples: 0, beef: 0 }
  let ctx = null
  let deathMessage = null
  let lastHit = null
  let finished = false

  async function finish (outcome, detail) {
    if (finished) return
    finished = true
    if (ctx) ctx.aborted = 'end'
    const seconds = began ? Math.round((Date.now() - began) / 1000) : 0
    await sleep(1500) // the death message trails the death
    const invalid = began ? stalls.reasons() : ['setup']
    if (began) {
      const lags = serverLags(CONTAINER, seconds + 3)
      if (lags) invalid.push(`server log: ${lags} x can't keep up`)
    }
    if (outcome === 'ERROR') invalid.push('harness or code error')
    let cause = '-'
    if (outcome === 'DIED') cause = `${deathMessage || 'no death message'}; last hit: ${lastHit || 'unknown'}`
    else if (outcome !== 'WIN') cause = detail || [...log.entries].reverse().find((e) => e.level === 'think')?.text || '-'
    for (const e of log.entries) {
      if (e.text.startsWith('Rod balance')) tally.balance = e.text
      if (e.text.startsWith('Fireballs')) tally.fireballs = e.text.slice(11)
    }
    const result = { version, outcome, valid: !invalid.length, invalid, seconds, cause, log: file, ...tally }
    note(resultLine(result))
    console.log(resultLine(result))
    console.log('RESULTJSON ' + JSON.stringify(result))
    fs.appendFileSync(path.join(DATA, 'results.jsonl'), JSON.stringify(result) + '\n')
    try {
      await cmd(nether(`setblock ${X} ${Y} ${Z} air`), `gamemode spectator ${NAME}`)
      await cmd(nether(`execute positioned ${X} ${Y} ${Z} run kill @e[type=!player,distance=..40]`), nether(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`))
    } catch (e) { console.log(e.message) }
    bot.quit()
    setTimeout(() => process.exit(0), 1500)
  }
  process.on('uncaughtException', (e) => { note(e.stack); finish('ERROR', e.message) })
  process.on('unhandledRejection', (e) => note(`unhandled ${e?.stack || e}`))
  bot.on('kicked', (r) => finish('ERROR', `kicked ${JSON.stringify(r)}`))
  bot.on('error', (e) => finish('ERROR', e.message))
  bot.on('end', () => finish('ERROR', 'disconnected'))
  bot.on('messagestr', (text) => { if (text.startsWith(`${NAME} `) && !/joined|left/.test(text)) deathMessage = text })

  bot.once('spawn', async () => {
    try {
      await cmd(`gamemode spectator ${NAME}`, nether(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`))
      await cmd(nether(`tp ${NAME} ${X + 8} ${Y + 8} ${Z}`))
      await sleep(6000)
      await cmd(nether(`fill ${X - 14} ${Y - 5} ${Z - 14} ${X + 14} ${Y - 1} ${Z + 14} nether_bricks`), nether(`fill ${X - 14} ${Y} ${Z - 14} ${X + 14} ${Y + 10} ${Z + 14} air`))
      await cmd(nether(`execute positioned ${X} ${Y} ${Z} run kill @e[type=!player,distance=..64]`))
      await cmd(`clear ${NAME}`, `effect clear ${NAME}`, nether(`tp ${NAME} ${X + 9.5} ${Y} ${Z + 0.5}`))
      await cmd(`gamemode survival ${NAME}`, `effect give ${NAME} instant_health 1 4`, `effect give ${NAME} saturation 2 20`)
      await cmd(`item replace entity ${NAME} armor.head with iron_helmet`, `item replace entity ${NAME} armor.chest with iron_chestplate`,
        `item replace entity ${NAME} armor.legs with iron_leggings`, `item replace entity ${NAME} armor.feet with golden_boots`, `item replace entity ${NAME} weapon.offhand with shield`,
        `give ${NAME} iron_sword`, `give ${NAME} iron_pickaxe`, `give ${NAME} cooked_beef 32`, `give ${NAME} golden_apple 4`, `give ${NAME} cobblestone 192`)
      // the test server can lag by many seconds: not before everything has really arrived
      const count = (n) => bot.inventory.items().filter((i) => i.name === n).reduce((a, i) => a + i.count, 0)
      const ready = () => count('golden_apple') === 4 && count('cooked_beef') === 32 && count('cobblestone') === 192 && count('blaze_rod') === 0 &&
        bot.game.gameMode === 'survival' && bot.health === 20 && Math.hypot(bot.entity.position.x - X - 9.5, bot.entity.position.z - Z - 0.5) < 4
      for (let i = 0; i < 240 && !ready(); i++) await sleep(500)
      if (!ready()) return finish('ERROR', 'setup: gear did not arrive')
      const { createContext } = req('./context')
      ctx = createContext(bot)
      req('./goals')
      const nether_ = req('./goals/nether')
      req('./skills/surviving/reflexes').install(ctx)
      ctx.goalId = 'blaze'
      ctx.memory.set('blazeSpawner', [X, Y, Z])

      let health = bot.health
      let by = 'fire or a fall'
      bot._client.on('damage_event', (packet) => {
        if (packet.entityId === bot.entity.id) by = attackerName(bot.entities, packet.sourceDirectId)
      })
      bot.on('health', () => {
        const lost = health - bot.health
        health = bot.health
        if (lost <= 0 || !began) return
        const me = bot.entity.position
        let what = by
        // the same split as the bot's own log, for every version alike
        if (by === 'fire or a fall') what = /fire/.test(bot.blockAt(me.floored())?.name) ? 'standing in fire' : bot.entity.metadata?.[0] & 1 ? 'burning' : 'a fall or other'
        tally.damage[what] = Math.round(((tally.damage[what] || 0) + lost) * 10) / 10
        const near = Object.values(bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(me) < 16)
        const thought = [...log.entries].reverse().find((e) => e.level === 'think')?.text
        by = 'fire or a fall' // the next one says for itself
        lastHit = `${what} -${lost.toFixed(1)} to ${health.toFixed(1)}, ${near.length} blazes within 16, while "${thought}"`
        note(`HIT ${lastHit}, food ${bot.food}, at ${me.floored()}`)
      })
      bot.on('entityDead', (e) => { if (e.name === 'blaze') tally.kills++ })
      const last = {}
      const sample = setInterval(() => {
        if (finished || !(bot.health > 0)) return
        tally.rods = ctx.count('blaze_rod')
        tally.apples = 4 - ctx.count('golden_apple')
        tally.beef = 32 - ctx.count('cooked_beef')
        const me = bot.entity.position
        const blazes = Object.values(bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(me) < 16).length
        const line = `AT ${me.x.toFixed(1)},${me.y.toFixed(1)},${me.z.toFixed(1)} hp ${bot.health.toFixed(0)} food ${bot.food} blazes ${blazes} rods ${tally.rods}${bot.usingHeldItem ? ' using item' : ''}`
        if (line !== last.line) note(last.line = line)
      }, 500)

      await cmd(nether(`setblock ${X} ${Y} ${Z} spawner{SpawnData:{entity:{id:"minecraft:blaze"}}}`))
      began = Date.now()
      stalls.start(bot)
      // nothing but blazes: whatever else wanders in is not what is measured
      setInterval(() => send(nether(`execute positioned ${X} ${Y} ${Z} run kill @e[type=!player,type=!blaze,type=!item,type=!small_fireball,type=!experience_orb,distance=..48]`)), 8000)
      setTimeout(() => finish('TIMEOUT'), Number(minutes) * 60000)
      bot.once('death', () => { clearInterval(sample); finish('DIED') })
      nether_.blazeRods(ctx, async () => {}).then(
        () => { tally.rods = ctx.count('blaze_rod'); finish(tally.rods >= 9 ? 'WIN' : 'ERROR', 'returned without 9 rods') },
        (e) => { if (!finished) { note(e.stack); finish(/Timed out/.test(e.message) ? 'TIMEOUT' : 'ERROR', e.message) } })
    } catch (e) { note(e.stack); console.log(e.stack); finish('ERROR', `setup: ${e.message}`) }
  })
  setTimeout(() => process.exit(1), (Number(minutes) * 60 + 200) * 1000)
}
