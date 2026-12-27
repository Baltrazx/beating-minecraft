// Cells around the bot: what is solid, what can be stood on, closing one.
const { Vec3 } = require('vec3')
const { placeAt } = require('../../skills/building/build')
const { FILLER } = require('../../skills/crafting/inventory')
const { rethrowAbort } = require('../overworld')

const HORIZONTAL = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].map((v) => new Vec3(...v))
const UP = new Vec3(0, 1, 0)

const isLiquid = (b) => !b || b.name === 'lava' || b.name === 'water'
const free = (b) => b && b.boundingBox === 'empty' && !isLiquid(b)

// standing room on top of something solid, not in or right above the lava
function canStand (bot, feet) {
  const floor = bot.blockAt(feet.offset(0, -1, 0))
  return floor?.boundingBox === 'block' && floor.name !== 'magma_block' &&
    free(bot.blockAt(feet)) && free(bot.blockAt(feet.offset(0, 1, 0)))
}

const flatTo = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

const solid = (ctx, p) => ctx.bot.blockAt(p)?.boundingBox === 'block'
const filler = (ctx) => ctx.item(FILLER)

async function plug (ctx, cell) {
  if (solid(ctx, cell) || !filler(ctx)) return
  await placeAt(ctx, filler(ctx).name, cell).catch(rethrowAbort(ctx))
}

module.exports = { HORIZONTAL, UP, isLiquid, solid, canStand, filler, plug, flatTo }
