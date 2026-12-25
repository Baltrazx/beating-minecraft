// Is the bot standing where one step the wrong way is the end: a bridge, a ledge, a lava bank?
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

module.exports = { onLedge }
