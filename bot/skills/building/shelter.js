// Dig three blocks straight down and close the lid: nothing can reach the bot in there.
const { Vec3 } = require('vec3')
const { equip } = require('../crafting/inventory')
const { equipFor } = require('../gathering/dig')

const LID = ['dirt', 'cobblestone', 'cobbled_deepslate', 'netherrack', 'granite', 'diorite', 'andesite', 'tuff', 'stone']
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].map((v) => new Vec3(...v))

const solid = (b) => b?.boundingBox === 'block'
const liquid = (b) => !b || /water|lava/.test(b.name)

function canDigIn (ctx) {
  const { bot } = ctx
  if (!bot.entity.onGround || bot.entity.isInWater) return false
  const feet = bot.entity.position.offset(0, 0.2, 0).floored()
  const pick = bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'))
  let drops = 0
  for (let depth = 1; depth <= 3; depth++) {
    const p = feet.offset(0, -depth, 0)
    const block = bot.blockAt(p)
    if (!solid(block) || block.hardness === null || block.hardness < 0 || block.hardness > 5) return false
    // stone by hand takes forever and drops nothing
    if (block.material?.includes('pickaxe') && !pick) return false
    if (!/leaves|glass|sand|gravel/.test(block.name)) drops++
    if (SIDES.some((s) => liquid(bot.blockAt(p.plus(s))))) return false
  }
  if (!solid(bot.blockAt(feet.offset(0, -4, 0)))) return false
  return drops > 0 || LID.some((n) => ctx.count(n))
}

// walk to the middle of the block, or the bot stays hanging on the rim
async function center (ctx) {
  const { bot } = ctx
  const mid = bot.entity.position.floored().offset(0.5, 0, 0.5)
  for (let i = 0; i < 20; i++) {
    const off = Math.hypot(mid.x - bot.entity.position.x, mid.z - bot.entity.position.z)
    if (off < 0.18) break
    await bot.lookAt(mid.offset(0, 1.62, 0), true)
    bot.setControlState('sneak', true)
    bot.setControlState('forward', true)
    await ctx.sleep(50)
    bot.setControlState('forward', false)
    await ctx.sleep(50)
  }
  bot.clearControlStates()
}

async function digIn (ctx) {
  const { bot } = ctx
  if (!canDigIn(ctx)) return false
  bot.pathfinder.setGoal(null)
  await center(ctx)
  const top = bot.entity.position.offset(0, 0.2, 0).floored()
  for (let depth = 1; depth <= 3; depth++) {
    const block = bot.blockAt(top.offset(0, -depth, 0))
    if (!solid(block)) continue
    await equipFor(ctx, block)
    await bot.dig(block, true)
    for (let i = 0; i < 20 && !(bot.entity.onGround && bot.entity.position.y <= top.y - depth + 0.1); i++) await ctx.sleep(50)
    if (bot.entity.position.y > top.y - depth + 0.5) await center(ctx)
  }
  await ctx.sleep(300)
  const lid = top.offset(0, -1, 0)
  for (let tries = 0; tries < 4 && !solid(bot.blockAt(lid)); tries++) {
    const name = LID.find((n) => ctx.count(n))
    if (!name) return false
    const side = SIDES.find((s) => solid(bot.blockAt(lid.plus(s))))
    if (!side) return false
    await equip(ctx, name)
    await bot.placeBlock(bot.blockAt(lid.plus(side)), side.scaled(-1)).catch(() => {})
    await ctx.sleep(200)
  }
  return solid(bot.blockAt(lid))
}

module.exports = { digIn, canDigIn, center }
