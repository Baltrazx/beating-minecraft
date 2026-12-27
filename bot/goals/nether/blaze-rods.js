const { Vec3 } = require('vec3')
const { near } = require('../../skills/moving/move')
const { visible, HOSTILE } = require('../../skills/fighting/combat')
const { watchFight } = require('../../skills/fighting/blaze-watch')
const { rethrowAbort } = require('../overworld')
const { shield } = require('./duel')
const { nearestBlaze, exposed } = require('./blazes')
const { URGENT, meal, emergency, shelter } = require('./cover')
const { march } = require('./march')
const { findFortress } = require('./fortress')
const { sortie, round } = require('./blaze-fight')

// more than the eyes need: a few may be lost or break
const BLAZE_RODS = 9

async function blazeRods (ctx, enterNether) {
  const { bot, mcData } = ctx
  await enterNether()
  // been at the spawner before (and maybe died there): straight back to it
  const known = ctx.memory.get('blazeSpawner')
  if (known) {
    const p = new Vec3(...known)
    if (bot.entity.position.distanceTo(p) > 24) await march(ctx, p, { y: p.y, range: 12, think: 'Going back to the blaze spawner' })
  }
  const fortress = known && bot.entity.position.distanceTo(new Vec3(...known)) < 48 ? new Vec3(...known) : await findFortress(ctx)
  const deadline = Date.now() + 30 * 60000
  // blazes are fought here, not by the reflexes, which know nothing about fireballs
  HOSTILE.delete('blaze')
  let spawner = null
  let looked = 0
  let quiet = bot.entity.position.floored()
  // eating takes the shield down: not while any blaze can see the bot, unless it is badly hurt
  const { consume } = bot
  bot.consume = () => meal(ctx)
  ctx.post = null
  const unwatch = watchFight(ctx, { postCell: () => ctx.post?.cell, spawner: () => spawner?.position })
  const rods = () => ctx.count('blaze_rod') + Math.floor((ctx.count('blaze_powder') + ctx.count('ender_eye')) / 2)
  const enough = () => rods() >= BLAZE_RODS
  try {
    while (!enough()) {
      if (!exposed(ctx)) shield(ctx, false) // meal() lowers it itself, between volleys
      await ctx.checkpoint()
      if (Date.now() > deadline) throw new Error('Timed out fighting blazes')
      if (!nearestBlaze(ctx, 20)) quiet = bot.entity.position.floored()
      const saved = ctx.memory.get('blazeSpawner')
      if (saved && bot.blockAt(new Vec3(...saved)) && bot.blockAt(new Vec3(...saved)).name !== 'spawner') ctx.memory.set('blazeSpawner', null)
      if (spawner && bot.blockAt(spawner.position) && bot.blockAt(spawner.position).name !== 'spawner') spawner = null
      if (!spawner && Date.now() - looked > 15000) {
        spawner = bot.findBlock({ matching: mcData.blocksByName.spawner.id, maxDistance: 64 })
        looked = Date.now()
        if (spawner) ctx.memory.set('blazeSpawner', [spawner.position.x, spawner.position.y, spawner.position.z])
      }
      if (spawner && spawner.position.distanceTo(bot.entity.position) < 14) {
        await onFoot(ctx, async () => {
          const { canDig } = ctx.movements
          ctx.movements.canDig = false
          try {
            await round(ctx, spawner.position, enough)
          } finally {
            ctx.movements.canDig = canDig
          }
        })
        continue
      }
      // away from the spawner: cover when badly hurt, and whatever stands in the way gets hit
      await emergency(ctx)
      if (bot.health < (ctx.item('golden_apple') ? URGENT : 10)) {
        await shelter(ctx, quiet)
        continue
      }
      const blaze = bot.nearestEntity((e) => e.name === 'blaze' && !ctx.blacklist.has(e.id) && e.position.distanceTo(bot.entity.position) < 8 && visible(bot, e))
      if (blaze) {
        ctx.think('Attacking a blaze on the way')
        await sortie(ctx, blaze, bot.entity.position.clone(), enough)
        continue
      }
      if (spawner) {
        ctx.think('Going to the blaze spawner')
        // one block at a time, no running along open walkways under fire
        await march(ctx, spawner.position, { y: spawner.position.y, range: 10, timeout: 60000 })
        if (spawner.position.distanceTo(bot.entity.position) >= 14) await near(ctx, spawner.position, 7, { timeout: 60000 }).catch(rethrowAbort(ctx))
      } else {
        const bricks = bot.findBlocks({ matching: mcData.blocksByName.nether_bricks.id, maxDistance: 80, count: 2000 })
          .filter((p) => bot.blockAt(p.offset(0, 1, 0))?.boundingBox === 'empty' && bot.blockAt(p.offset(0, 2, 0))?.boundingBox === 'empty')
        const next = bricks[Math.floor(Math.random() * bricks.length)] || fortress
        ctx.think('Searching the fortress')
        await near(ctx, next.offset(0, 1, 0), 3, { timeout: 45000 }).catch(rethrowAbort(ctx))
      }
    }
  } finally {
    unwatch()
    bot.consume = consume
    HOSTILE.add('blaze')
    shield(ctx, false)
  }
}

// Chasing a mob, never build: bridges and towers after a moving target end in a fall.
async function onFoot (ctx, fn) {
  const { movements } = ctx
  const { scafoldingBlocks, allow1by1towers } = movements
  movements.scafoldingBlocks = []
  movements.allow1by1towers = false
  try {
    return await fn()
  } finally {
    Object.assign(movements, { scafoldingBlocks, allow1by1towers })
  }
}

module.exports = { blazeRods }
