// Shared state of the current bot session.
const { Movements, goals } = require('mineflayer-pathfinder')
const log = require('./records/log')
const memory = require('./records/memory')
const { fixSwimming } = require('./old-pathfinder/swimming')
const { tuneWalking } = require('./old-pathfinder/walking')
const { fixDigSpeeds } = require('./fixes/dig-speeds')
const { patientPlacing } = require('./fixes/placing')
const { createMlg } = require('./skills/moving/water-bucket')
const drops = require('./skills/moving/water-drops')
const ownPath = require('../pathfinder/plugin')
const { fastFind } = require('./fixes/find-blocks')

class Abort extends Error {}
// ends one attempt at a goal, not the life: everything that lets an Abort through lets this through
class Stall extends Abort {}

function createContext (bot) {
  require('../web-viewer/publish').attach(bot) // shows up on the test arena page
  const mcData = require('minecraft-data')(bot.version)
  fixDigSpeeds(bot.registry)
  fastFind(bot) // mineflayer's findBlocks holds the loop up for seconds
  const ctx = {
    bot,
    mcData,
    goals,
    log,
    memory,
    Abort,
    Stall,
    stalled: null, // set by brain/stall until the planner has dealt with it
    aborted: null, // reason, once this session must stop (death, disconnect)
    blacklist: new Set(),
    think: (text) => log.think(text),
    reflexes: null, // set by survival skill
    async checkpoint () {
      // a loop that only ever resolves promises would starve the network and freeze the bot
      await new Promise(setImmediate)
      if (ctx.aborted) throw new Abort(ctx.aborted)
      if (ctx.reflexes) await ctx.reflexes()
      if (ctx.aborted) throw new Abort(ctx.aborted)
      if (ctx.stalled) throw new Stall(ctx.stalled)
    },
    async sleep (ms) {
      await new Promise((resolve) => setTimeout(resolve, ms))
      if (ctx.aborted) throw new Abort(ctx.aborted)
    },
    count: (match) => bot.inventory.items()
      .filter((i) => matches(i.name, match))
      .reduce((sum, i) => sum + i.count, 0),
    item: (match) => bot.inventory.items().find((i) => matches(i.name, match)),
    // inventory plus worn armour and off-hand
    has: (match) => bot.inventory.slots.some((i) => i && matches(i.name, match)),
    dimension: () => bot.game.dimension.replace('minecraft:', '').replace('the_', '')
  }
  // ours, unless PATHFINDER=old loaded the library
  const ours = !!bot.pathfinder.ours
  const movements = ours ? new ownPath.Movements(bot) : new Movements(bot)
  movements.allow1by1towers = true
  movements.allowSprinting = true
  movements.scafoldingBlocks = ['dirt', 'cobblestone', 'cobbled_deepslate', 'netherrack', 'blackstone', 'basalt', 'soul_soil', 'end_stone']
    .map((n) => mcData.itemsByName[n].id)
  movements.liquidCost = 3
  if (ours) {
    ctx.goals = ownPath.goals
    // flush against a block the server's rounding and ours disagree: a hair narrower
    bot.physics.playerHalfWidth = 0.2999999
    // planned water drops, only while the walk can carry them out (move.js)
    bot.pathfinder.hooks.rules = () => ctx.mayDrop && drops.fit(ctx)
      ? {
          mlg: {
            health: bot.health,
            blacklist: [...ctx.blacklist].filter((k) => `${k}`.startsWith('drop')),
            hostiles: Object.values(bot.entities).filter((e) => e.type === 'hostile').map((e) => [e.position.x, e.position.y, e.position.z])
          }
        }
      : {}
    patientPlacing(bot)
  } else {
    fixSwimming(movements)
    tuneWalking(movements, mcData)
    patientPlacing(bot).apply(movements)
  }
  bot.pathfinder.setMovements(movements)
  bot.pathfinder.thinkTimeout = 20000
  ctx.movements = movements
  ctx.mlg = createMlg(ctx) // water bucket against long falls
  return ctx
}

// match: name, RegExp, array of names or predicate
function matches (name, match) {
  if (typeof match === 'string') return name === match
  if (Array.isArray(match)) return match.includes(name)
  if (match instanceof RegExp) return match.test(name)
  return match(name)
}

module.exports = { createContext, matches, Abort, Stall }
