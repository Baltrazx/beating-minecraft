// A few torches where the bot works in the dark: mines, caves, and work sites at night.
const { Vec3 } = require('vec3')
const { craft, isPlank, LOGS } = require('../crafting/craft')
const { skyHeight } = require('../moving/move')

const STOCK = 12
const SPACING = 11 // no second torch within this range
const PAUSE = 15000 // ms
const TORCH = ['torch', 'wall_torch']
const FLOOR = /^(stone|deepslate|cobblestone|cobbled_deepslate|dirt|grass_block|coarse_dirt|sand|sandstone|red_sandstone|gravel|granite|diorite|andesite|tuff|terracotta|.*_terracotta|.*_planks|podzol|mud|packed_mud|moss_block|calcite|dripstone_block|snow_block)$/

const overworld = (ctx) => ctx.bot.game.dimension.replace('minecraft:', '') === 'overworld'

async function craftTorches (ctx) {
  if (!overworld(ctx) || ctx.count('torch') >= 4) return
  const coal = ctx.count(['coal', 'charcoal'])
  const wood = ctx.count('stick') >= 1 || ctx.count(isPlank) >= 2 || ctx.count(LOGS) >= 1
  if (!coal || !wood) return
  // not the whole wood reserve for sticks
  const times = Math.min(Math.ceil((STOCK - ctx.count('torch')) / 4), coal, ctx.count('stick') || 4)
  await craft(ctx, 'torch', 4 * Math.max(1, times))
}

// The server's light values do not arrive in this version, so judge by the place: under ground,
// or out in the open at night.
function dark (ctx) {
  const { bot } = ctx
  const night = bot.time.timeOfDay > 12800 && bot.time.timeOfDay < 23200
  return night || skyHeight(ctx) !== null
}

async function light (ctx) {
  const { bot, mcData } = ctx
  const me = bot.entity.position
  // only where the bot stays a while: walking through the night needs no trail of torches
  if (!ctx.spot || ctx.spot.pos.distanceTo(me) > 7) ctx.spot = { pos: me.clone(), since: Date.now() }
  if (!overworld(ctx) || !ctx.count('torch') || Date.now() - ctx.spot.since < 6000 || Date.now() - (ctx.lit || 0) < PAUSE) return
  if (!bot.entity.onGround || bot.entity.isInWater || !dark(ctx)) return
  const near = bot.findBlock({ matching: TORCH.map((n) => mcData.blocksByName[n].id), maxDistance: SPACING })
  if (near) return
  const feet = me.offset(0, 0.2, 0).floored()
  // beside the bot, on firm ground
  const cell = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => feet.offset(x, 0, z)).find((p) =>
    /^(air|cave_air)$/.test(bot.blockAt(p)?.name) && FLOOR.test(bot.blockAt(p.offset(0, -1, 0))?.name))
  if (!cell) return
  ctx.lit = Date.now()
  const held = bot.heldItem
  await bot.equip(ctx.item('torch'), 'hand')
  await bot.placeBlock(bot.blockAt(cell.offset(0, -1, 0)), new Vec3(0, 1, 0)).catch(() => {})
  if (held) await bot.equip(held.type, 'hand').catch(() => {})
}

module.exports = { craftTorches, light, dark }
