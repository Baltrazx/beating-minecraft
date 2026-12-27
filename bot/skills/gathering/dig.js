const { getAir, tryGoto, NEIGHBOURS } = require('../moving/move')
const { tossJunk, unwanted } = require('../crafting/inventory')
const { onLedge } = require('../moving/footing')
const { headWet } = require('../surviving/breathe')

async function equipFor (ctx, block) {
  const { bot } = ctx
  const tool = bot.pathfinder.bestHarvestTool(block)
  if (tool) await bot.equip(tool, 'hand')
}

function touchesLava (ctx, pos) {
  return NEIGHBOURS.some((n) => ctx.bot.blockAt(pos.plus(n))?.name === 'lava')
}

// breaking what a stalactite hangs from drops it, deadly for whoever stands below
function dropsStalactite (ctx, pos) {
  const below = ctx.bot.blockAt(pos.offset(0, -1, 0))
  return below?.name === 'pointed_dripstone' && below.getProperties().vertical_direction === 'down'
}

// the pathfinder cannot dive, so anything deep under water would only make the bot twitch above it
function submerged (ctx, pos) {
  return [1, 2].every((dy) => ctx.bot.blockAt(pos.offset(0, dy, 0))?.name === 'water')
}

async function dig (ctx, block) {
  const { bot } = ctx
  await getAir(ctx)
  await ctx.skills.ensureTool(ctx, block)
  await equipFor(ctx, block)
  if (dropsStalactite(ctx, block.position)) throw new Error('A stalactite hangs below that would crush me')
  if (!bot.canDigBlock(block)) throw new Error(`${block.name} cannot be dug`)
  // under water everything takes five times as long, obsidian longer than the air lasts
  if (headWet(bot) && bot.digTime(block) > 12000) throw new Error(`${block.name} takes too long under water`)
  // A blow lifts the bot off the ground, and in the air a block takes five times as long: mineflayer
  // works the time out once, at the start, and stood there for six seconds.
  for (let i = 0; i < 10 && Date.now() - (ctx.hurtAt || 0) < 1000 && !bot.entity.onGround && !bot.entity.isInWater; i++) await bot.waitForTicks(1)
  const watch = () => { if (bot.oxygenLevel < 8 && headWet(bot)) bot.stopDigging() }
  bot.on('breath', watch)
  try {
    await bot.dig(block, true)
  } finally {
    bot.removeListener('breath', watch)
    await getAir(ctx)
  }
}

async function pickup (ctx, radius = 8) {
  const { bot } = ctx
  await tossJunk(ctx)
  await ctx.sleep(400)
  // drops next to a bridge are not worth a step
  if (ctx.dimension() !== 'overworld' && onLedge(ctx)) return
  for (let i = 0; i < 6; i++) {
    const drop = bot.nearestEntity((e) => e.name === 'item' && !ctx.blacklist.has(e.id) &&
      !submerged(ctx, e.position) && !unwanted(ctx, e) &&
      e.position.distanceTo(bot.entity.position) < radius)
    if (!drop) return
    const p = drop.position.floored()
    const ok = await tryGoto(ctx, new ctx.goals.GoalBlock(p.x, p.y, p.z), { timeout: 10000 })
    await ctx.sleep(300)
    if (!ok || bot.entities[drop.id]) ctx.blacklist.add(drop.id)
  }
}

module.exports = { dig, pickup, touchesLava, submerged, equipFor }
