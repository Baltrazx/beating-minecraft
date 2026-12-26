const { Vec3 } = require('vec3')
const { goto, NEIGHBOURS } = require('./move')
const { equip } = require('./inventory')
const { dig } = require('./dig')

const isFree = (b) => b && (b.boundingBox === 'empty') && b.name !== 'lava'

// Place item `name` into the empty cell `pos`, against any solid neighbour.
async function placeAt (ctx, name, pos) {
  const { bot } = ctx
  if (bot.blockAt(pos)?.name === name) return
  const side = NEIGHBOURS.find((n) => bot.blockAt(pos.plus(n))?.boundingBox === 'block')
  if (!side) throw new Error(`Nothing to place ${name} against`)
  const me = bot.entity.position
  const inside = Math.floor(me.x) === pos.x && Math.floor(me.z) === pos.z && pos.y >= Math.floor(me.y) && pos.y <= Math.floor(me.y) + 1
  if (inside || me.offset(0, 1.6, 0).distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4.5) {
    await goto(ctx, new ctx.goals.GoalPlaceBlock(pos, bot.world, { range: 4 }), { timeout: 20000 })
  }
  if (!await equip(ctx, name)) throw new Error(`${name} is missing from the inventory`)
  await bot.placeBlock(bot.blockAt(pos.plus(side)), side.scaled(-1))
}

// Find a free cell on solid ground close to the bot and put the block there.
async function placeNearby (ctx, name) {
  const { bot } = ctx
  const origin = bot.entity.position.floored()
  const cells = []
  for (let x = -3; x <= 3; x++) {
    for (let y = -1; y <= 1; y++) {
      for (let z = -3; z <= 3; z++) {
        if (Math.abs(x) + Math.abs(z) < 2) continue
        const p = origin.offset(x, y, z)
        if (isFree(bot.blockAt(p)) && bot.blockAt(p.offset(0, -1, 0))?.boundingBox === 'block') cells.push(p)
      }
    }
  }
  cells.sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin))
  for (const p of cells.slice(0, 6)) {
    try {
      await placeAt(ctx, name, p)
      return bot.blockAt(p)
    } catch (err) {
      if (err instanceof ctx.Abort) throw err
    }
  }
  // nothing with a floor under it (in a tree top, on a pillar): any side of any block will do
  for (let x = -2; x <= 2; x++) {
    for (let y = -1; y <= 2; y++) {
      for (let z = -2; z <= 2; z++) {
        const p = origin.offset(x, y, z)
        if ((!x && !z) || !isFree(bot.blockAt(p)) || !NEIGHBOURS.some((n) => bot.blockAt(p.plus(n))?.boundingBox === 'block')) continue
        try {
          await placeAt(ctx, name, p)
          return bot.blockAt(p)
        } catch (err) {
          if (err instanceof ctx.Abort) throw err
        }
      }
    }
  }
  // no room (e.g. in a narrow tunnel): carve out a cell
  const spot = origin.offset(1, 0, 0)
  for (const p of [spot, spot.offset(0, 1, 0)]) {
    const b = bot.blockAt(p)
    if (b.boundingBox === 'block') await dig(ctx, b)
  }
  await placeAt(ctx, name, spot)
  return bot.blockAt(spot)
}

module.exports = { placeAt, placeNearby, isFree, Vec3 }
