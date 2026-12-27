const mineflayer = require('mineflayer')
const EventEmitter = require('events')
const { pathfinder } = require('mineflayer-pathfinder')
const ownPath = require('../pathfinder/plugin')
const config = require('../shared/config')
const mods = require('../mods')
mods.install(config.version, { folder: config.mods }) // before anything below reads the game's data
const log = require('./records/log')
const planner = require('./brain/planner')
const memory = require('./records/memory')
const stats = require('./records/stats')
planner.status.on('change', () => stats.progress(planner.status.goals))
const { createContext } = require('./context')
const survival = require('./skills/surviving/reflexes')
const serverReset = require('./server-reset')
const containers = require('./records/containers')
const danger = require('./brain/danger')
const stall = require('./brain/stall')
const badworld = require('./brain/bad-world')
const commentary = require('./brain/commentary')
const { keepSwimming } = require('./old-pathfinder/swimming')
const { guardEdges } = require('./old-pathfinder/edge-guard')
const { sprintJump } = require('./old-pathfinder/sprint-jump')
const { trackVehicle } = require('./skills/moving/boat')

const session = new EventEmitter()
session.bot = null
session.ctx = null
session.resetting = null // what the dashboard shows while the world is being replaced

async function resetWorld (why = 'Died too often right after spawning, creating a new world') {
  if (session.resetting) return
  const phase = (text) => {
    session.resetting = { text, since: session.resetting?.since ?? Date.now() }
    log.think(text)
  }
  phase(why)
  stats.stats.world.resetting = true // survives a restart of this service
  stats.save()
  if (session.ctx) session.ctx.aborted = 'reset'
  session.bot?.quit()
  for (;;) {
    try {
      const seed = await serverReset.reset(phase)
      memory.clear()
      planner.clear()
      containers.clear()
      stats.newWorld(seed)
      log.think(`New world #${stats.stats.world.number}, seed ${seed}`)
      break
    } catch (err) {
      log.warn(`World reset failed: ${err.message}`)
      phase('World reset failed, trying again in 60 s')
      await new Promise((resolve) => setTimeout(resolve, 60000))
    }
  }
  session.resetting = null
  start()
}

// worth walking back for
const VALUABLE = /pickaxe|sword|_axe|ingot|raw_iron|diamond|helmet|chestplate|leggings|boots|bucket|shield|obsidian|blaze|ender/

function start () {
  log.think(`Connecting to ${config.host}:${config.port}`)
  const bot = mineflayer.createBot({
    host: config.host,
    port: config.port,
    username: config.username,
    version: config.version,
    auth: config.auth
  })
  // library, pathfinder, viewer and skills listen to the same few events: more than Node's ten,
  // but a fixed number, not a leak (counted over several lives, 2026-12-27)
  bot.setMaxListeners(40)
  if (mods.installed) mods.attach(bot)
  bot.once('inject_allowed', () => bot._client.setMaxListeners(40))
  bot.loadPlugin(ownPath.enabled() ? ownPath.plugin : pathfinder)
  bot.loadPlugin(require('./fixes/sight'))
  bot.loadPlugin(require('./skills/fighting/combat').armed)
  trackVehicle(bot)
  session.emit('bot', bot) // for the viewer
  // after a respawn the server is back on the first hotbar slot, mineflayer is not
  bot.once('inject_allowed', () => bot._client.on('respawn', () => {
    if (bot.quickBarSlot !== null) bot._client.write('held_item_slot', { slotId: bot.quickBarSlot })
  }))
  // patches for the library only: our pathfinder does all of this itself
  if (!ownPath.enabled()) bot.once('inject_allowed', () => process.nextTick(() => {
    keepSwimming(bot)
    sprintJump(bot)
    guardEdges(bot)
  }))
  stats.track(bot)
  danger.track(bot)

  // one planner run per life
  const begin = () => {
    const ctx = createContext(bot)
    survival.install(ctx)
    danger.attach(ctx)
    commentary.install(ctx)
    stall.install(ctx)
    badworld.watch(ctx, { enabled: serverReset.enabled, replace: resetWorld })
    session.ctx = ctx
    planner.run(ctx).catch((err) => {
      log.warn(`Planner crashed: ${err.stack}`)
      // without a planner the bot only stands around: a new session brings one back
      setTimeout(() => { if (!ctx.aborted) ctx.bot.quit() }, 10000)
    })
  }
  const stop = (reason) => {
    if (session.ctx) session.ctx.aborted = reason
    bot.pathfinder?.setGoal(null)
  }

  let alive = false
  bot.on('spawn', () => {
    session.bot = bot
    session.emit('spawn', bot)
    if (alive) return
    alive = true
    log.think('I am in the world')
    bot.waitForChunksToLoad().catch(() => {}).then(begin)
  })
  // the inventory is already empty when the death arrives, so remember what it last held
  let hadValuables = 0
  bot.on('physicsTick', () => {
    if (bot.inventory.items().some((i) => VALUABLE.test(i.name))) hadValuables = Date.now()
  })
  // deaths by falling leave no trace in the thoughts: note how the bot got over the edge
  let ground = null
  let falling = false
  bot.on('physicsTick', () => {
    const { entity, pathfinder } = bot
    if (!entity) return
    if (entity.onGround || entity.isInWater) {
      falling = false
      const goal = pathfinder.goal
      ground = {
        pos: entity.position.clone(),
        keys: ['forward', 'back', 'jump', 'sprint', 'sneak'].filter((c) => bot.getControlState(c)),
        goal: goal ? goal.constructor.name : 'none'
      }
    } else if (!falling && ground && ground.pos.y - entity.position.y > 6) {
      falling = true
      const at = ground.pos.floored()
      const below = [1, 2, 3, 4].map((n) => bot.blockAt(entity.position.offset(0, -n, 0))?.name)
      // a water-bucket drop walks off the edge on purpose, without a pathfinder goal (water-drops.js)
      if (session.ctx?.dropping) log.add('info', `Planned water drop from ${at}`)
      else log.warn(`Fall: last on the ground at ${at} (goal ${ground.goal}, keys ${ground.keys.join('+') || 'none'}), now ${entity.position.floored()}, below ${below.join('/')}`)
    }
  })
  bot.on('death', () => {
    const { x, y, z } = bot.entity.position
    log.warn(`Died at ${Math.floor(x)} ${Math.floor(y)} ${Math.floor(z)}`)
    // dying again with empty pockets must not overwrite the place where the real items lie
    if (Date.now() - hadValuables < 5000) {
      memory.set('death', { pos: [x, y, z], dimension: bot.game.dimension, time: Date.now() })
    }
    const before = stats.stats.world.earlyDeaths
    stats.died([x, y, z])
    // whatever killed it right after the spawn is still waiting there: no going back for items
    if (stats.stats.world.earlyDeaths > before) memory.set('death', null)
    memory.set('life', [])
    if (/end/.test(bot.game.dimension)) memory.set('rearm', true)
    memory.set('provisioned', null) // the food is gone with the rest
    stop('death')
    alive = false
    const { world } = stats.stats
    if (world.earlyDeaths && serverReset.enabled) log.warn(`Early deaths in this world: ${world.earlyDeaths}/${world.limit}`)
    // wait a moment for the death message, it is part of the statistics
    if (world.earlyDeaths >= world.limit && serverReset.enabled) setTimeout(resetWorld, 2000)
  })
  bot.on('messagestr', (text) => {
    if (!text.startsWith(`${bot.username} `) || text.includes('joined the game')) return
    log.warn(text)
    // advancements are announced the same way
    if (!text.includes('advancement')) stats.deathMessage(text)
  })
  bot.on('kicked', (reason) => log.warn(`Kicked: ${JSON.stringify(reason)}`))
  bot.on('error', (err) => log.warn(`Connection error: ${err.message || err.code}`))
  bot.on('end', (reason) => {
    stop('disconnect')
    session.bot = null
    session.emit('end')
    if (session.resetting) return // the reset connects again when it is done
    log.warn(`Disconnected (${reason}), trying again in 10 s`)
    setTimeout(() => session.resetting || start(), 10000)
  })
}

// finish a reset that was interrupted
function launch () {
  if (stats.stats.world.resetting && serverReset.enabled) resetWorld()
  else start()
}

module.exports = { session, start: launch }
