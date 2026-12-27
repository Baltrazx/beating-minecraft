// The comforts of a long life: bed, torches, chests, fresh tools. Everything here is optional and
// happens between the steps of a goal; a failure is noted and never stops the goal itself.
const bed = require('./bed')
const torches = require('./torches')
const durability = require('./durability')
const { loot } = require('./loot')
const { packUpTable } = require('./craft')

// stages in the Overworld that can bear an interruption; not while the portal is being built
const ROAMING = ['wood', 'stone', 'food', 'iron', 'goldboots', 'armor', 'diamonds', 'eyes', 'stronghold', 'archery']

async function guard (ctx, what, fn) {
  try {
    await fn()
  } catch (err) {
    if (err instanceof ctx.Abort) throw err
    ctx.log.warn(`${what}: ${err.message}`)
  }
}

// called by the reflexes, after any danger has been dealt with
async function tick (ctx) {
  const { bot } = ctx
  if (ctx.extra || ctx.grabbing || ctx.refilling || ctx.tooling || ctx.surfacing || ctx.fighting || ctx.emergency ||
    bot.currentWindow || bot.targetDigBlock || !bot.entity?.onGround) return
  ctx.extra = true
  try {
    await guard(ctx, 'Spare gear', () => durability.swap(ctx))
    if (bot.game.dimension.replace('minecraft:', '') !== 'overworld') {
      // a goal in the Nether takes very long: a broken pickaxe cannot wait for its end
      if (/nether/.test(bot.game.dimension)) {
        await guard(ctx, 'New pickaxe', async () => {
          const picks = () => ctx.count(/_pickaxe$/)
          const had = picks()
          await durability.restock(ctx)
          if (picks() > had) await packUpTable(ctx)
        })
      }
      return
    }
    await guard(ctx, 'Home bed', () => bed.abandon(ctx))
    await guard(ctx, 'Home bed', () => bed.settle(ctx))
    if (!ROAMING.includes(ctx.goalId)) return
    await guard(ctx, 'Bed', () => bed.sleep(ctx))
    await guard(ctx, 'Torch', () => torches.light(ctx))
    await guard(ctx, 'Loot', () => loot(ctx))
    await guard(ctx, 'Wool', () => bed.woolHunt(ctx))
  } finally {
    ctx.extra = false
  }
}

// called by the planner between two goals: crafting here cannot use up what another step counted on
async function prepare (ctx) {
  if (ctx.extra) return
  ctx.extra = true
  try {
    await guard(ctx, 'Replacing gear', () => durability.replace(ctx))
    await guard(ctx, 'Bed', () => bed.craftBed(ctx))
    await guard(ctx, 'Torches', () => torches.craftTorches(ctx))
  } finally {
    ctx.extra = false
  }
}

module.exports = { tick, prepare, born: bed.born }
