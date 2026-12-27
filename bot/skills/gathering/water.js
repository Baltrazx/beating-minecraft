const { near, explore } = require('../moving/move')
const { equip } = require('../crafting/inventory')
const { rethrowAbort } = require('../../abort')

// nearby: only from a source within `nearby` blocks, without looking any further or complaining
async function fillWater (ctx, { nearby } = {}) {
  const { bot, mcData } = ctx
  if (ctx.count('water_bucket')) return
  for (let tries = 0; tries < (nearby ? 3 : 20); tries++) {
    await ctx.checkpoint()
    const water = bot.findBlocks({ matching: mcData.blocksByName.water.id, maxDistance: nearby || 48, count: 200 })
      .map((p) => bot.blockAt(p))
      .find((b) => b.metadata === 0 && bot.blockAt(b.position.offset(0, 1, 0)).name === 'air' && !ctx.blacklist.has(`w${b.position}`))
    if (!water) {
      if (nearby) return
      await explore(ctx)
      continue
    }
    ctx.think('Filling a bucket with water')
    try {
      // no walking when the source is within arm's reach: swimming towards it only bobs around
      const eyes = bot.entity.position.offset(0, 1.6, 0)
      if (water.position.offset(0.5, 0.5, 0.5).distanceTo(eyes) > 4) await near(ctx, water.position, 3)
      await equip(ctx, 'bucket')
      await bot.lookAt(water.position.offset(0.5, 0.8, 0.5), true)
      bot.activateItem()
      await ctx.sleep(600)
      if (ctx.count('water_bucket')) return
    } catch (err) {
      rethrowAbort(ctx)(err)
    }
    ctx.blacklist.add(`w${water.position}`)
  }
  if (!nearby) throw new Error('Found no water')
}

module.exports = { fillWater }
