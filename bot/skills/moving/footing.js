// How the bot stands: on the edge of something, or safely in the middle of a block.
const solid = (b) => b?.boundingBox === 'block'

// a deep hole or lava beside the feet
function drop (bot, feet, x, z) {
  const side = feet.offset(x, 0, z)
  if (solid(bot.blockAt(side)) || solid(bot.blockAt(side.offset(0, 1, 0)))) return false
  for (let y = 0; y <= 4; y++) {
    const b = bot.blockAt(side.offset(0, -y, 0))
    if (!b) return false
    if (b.name === 'lava') return true
    if (solid(b) || b.name === 'water') return false
  }
  return true
}

// Is the bot standing where one step the wrong way is the end: a bridge, a ledge, a lava bank?
function onLedge (ctx) {
  const { bot } = ctx
  const feet = bot.entity.position.offset(0, 0.2, 0).floored()
  let drops = 0
  for (let x = -1; x <= 1; x++) {
    for (let z = -1; z <= 1; z++) {
      if ((x || z) && drop(bot, feet, x, z)) drops++
    }
  }
  // above ground a cliff edge here and there is nothing special, a narrow walkway is
  return drops >= (ctx.dimension() === 'overworld' ? 3 : 1)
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

module.exports = { onLedge, center }
