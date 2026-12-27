// The Nether: portal, long ways, fortress and blazes, pearls. What the goals use.
const { NEIGHBOURS } = require('../../skills/moving/move')
const { HOSTILE } = require('../../skills/fighting/combat')
const { batting } = require('./batting')
const { meal, emergency } = require('./cover')
const { march } = require('./march')
const { roamTo, travel } = require('./roam')
const { findFortress } = require('./fortress')
const { postWalls, pickPost, pickTarget, sortie, round } = require('./blaze-fight')
const { blazeRods } = require('./blaze-rods')
const { pearls } = require('./pearls')
const { barter } = require('./barter')
const { obsidian } = require('./obsidian')
const { buildPortal } = require('./stack-portal')
const { castPortal } = require('./cast-portal')
const { usePortal, toNether, toOverworld } = require('./portal')

// Without gold armour every piglin attacks, and they are not in the general list of enemies.
HOSTILE.add('piglin')

// A path that happens to lead through the portal would take us back in the middle of the work.
const offPortal = (stage) => async (ctx, ...args) => {
  const portal = ctx.mcData.blocksByName.nether_portal.id
  const { allowParkour } = ctx.movements
  ctx.movements.blocksCantBreak.add(ctx.mcData.blocksByName.spawner.id)
  const enter = async () => {
    await toNether(ctx)
    // a jump across a gap that falls short ends far below
    ctx.movements.allowParkour = false
    ctx.movements.blocksToAvoid.add(portal)
  }
  try {
    if (ctx.dimension() === 'nether') {
      ctx.movements.blocksToAvoid.add(portal)
      ctx.movements.allowParkour = false
    }
    return await stage(ctx, enter, ...args)
  } finally {
    ctx.movements.blocksToAvoid.delete(portal)
    ctx.movements.allowParkour = allowParkour
  }
}

module.exports = {
  march, roamTo: batting(roamTo), travel: batting(travel),
  findFortress, castPortal: batting(castPortal), obsidian, buildPortal,
  toNether: batting(toNether), toOverworld: batting(toOverworld),
  blazeRods: batting(offPortal(blazeRods)), pearls: batting(offPortal(pearls)), barter: batting(offPortal(barter)),
  usePortal, NEIGHBOURS,
  blazeFight: { pickPost, postWalls, pickTarget, emergency, meal, sortie, round }
}
