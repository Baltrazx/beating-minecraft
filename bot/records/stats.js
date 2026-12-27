// Counters for the dashboard, kept across restarts.
const fs = require('fs')
const path = require('path')
const { dataDir } = require('../../shared/config')
const log = require('./log')
const history = require('./history')

const file = path.join(dataDir, 'stats.json')
const stats = { since: Date.now(), playSeconds: 0, deaths: 0, distance: 0, mined: {}, crafted: {}, killed: {}, eaten: {}, lastDeaths: [], run: null, bestRun: null, world: null }
try { Object.assign(stats, JSON.parse(fs.readFileSync(file, 'utf8'))) } catch {}
delete stats.mined.air
history.seed(stats.lastDeaths)

function save () {
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(file, JSON.stringify(stats))
}

// A run lasts from spawn to death. `stage` counts the goals finished in a row.
const newRun = () => ({ startedAt: Date.now(), seconds: 0, stage: 0, stageSeconds: 0, stageTitle: null, activeTitle: null })
stats.run ||= newRun()

// dying within EARLY_SECONDS of spawning, EARLY_LIMIT times in one world, gets the world replaced
const EARLY_SECONDS = 120
const EARLY_LIMIT = 3
const newWorldInfo = (number, seed = null) => ({ number, seed, since: Date.now(), earlyDeaths: 0, limit: EARLY_LIMIT, resetting: false })
stats.world ||= newWorldInfo(1)

function newWorld (seed) {
  stats.world = newWorldInfo(stats.world.number + 1, seed)
  stats.run = newRun()
  save()
}

// further is better, at the same stage the faster run wins
const better = (a, b) => !b || a.stage > b.stage || (a.stage === b.stage && a.stage > 0 && a.stageSeconds < b.stageSeconds)

function progress (goals) {
  const { run } = stats
  history.progress(goals, run, stats.world)
  // the step being redone does not take away what was reached before
  const open = goals.findIndex((g) => !g.thisRun && g.state !== 'done')
  const stage = open === -1 ? goals.length : open
  run.activeTitle = goals.find((g) => g.state === 'active')?.title ?? run.activeTitle
  if (stage <= run.stage) return
  Object.assign(run, { stage, stageSeconds: run.seconds, stageTitle: goals[stage - 1].title })
  if (better(run, stats.bestRun)) stats.bestRun = { ...run }
  save()
}

// The server's death message can arrive just before or just after the death itself.
let message = null
function deathMessage (text) {
  history.deathMessage(text)
  message = { text, time: Date.now() }
  const last = stats.lastDeaths[0]
  if (last && !last.message && Date.now() - last.time < 3000) last.message = text
  save()
}

function died (pos) {
  const { run } = stats
  stats.deaths++
  if (run.seconds < EARLY_SECONDS) stats.world.earlyDeaths++
  const said = message && Date.now() - message.time < 3000 ? message.text : null
  history.died(run, pos, stats.world, said)
  stats.lastDeaths = [{
    time: Date.now(),
    pos: pos.map(Math.floor),
    message: said,
    seconds: run.seconds,
    stage: run.stage,
    activeTitle: run.activeTitle,
    world: stats.world.number
  }, ...stats.lastDeaths].slice(0, 5)
  // the best run keeps growing until it ends
  if (stats.bestRun?.startedAt === run.startedAt) stats.bestRun = { ...run }
  stats.run = newRun()
  save()
}

const add = (group, name, n = 1) => { stats[group][name] = (stats[group][name] || 0) + n }

function track (bot) {
  let last = null
  let dimension = null
  const timer = setInterval(() => {
    const pos = bot.entity?.position
    if (!pos) return
    // a portal is no jump
    const step = last && bot.game.dimension === dimension ? pos.distanceTo(last) : 0
    dimension = bot.game.dimension
    // note sudden jumps, to tell a teleporting bot from a viewer that lags behind
    if (step > 10) log.warn(`Position jump: ${Math.round(step)} blocks in 1 s, now at ${pos.floored()}`)
    // larger jumps are teleports: portals, respawn
    if (step < 30) stats.distance += step
    last = pos.clone()
    stats.playSeconds++
    stats.run.seconds++
    history.tick(bot, stats.run, stats.world)
    if (stats.bestRun?.startedAt === stats.run.startedAt) stats.bestRun.seconds = stats.run.seconds
    if (stats.playSeconds % 10 === 0) save()
  }, 1000)
  // diggingCompleted only reports the air left behind, so note the block before digging
  bot.once('inject_allowed', () => {
    const dig = bot.dig
    bot.dig = async (block, ...args) => {
      const name = block.name
      await dig(block, ...args)
      add('mined', name)
    }
  })
  bot.on('death', () => {
    last = null
  })
  bot.on('end', () => {
    clearInterval(timer)
    save()
    history.save()
  })
}

module.exports = { stats, add, track, save, progress, died, deathMessage, newWorld }
