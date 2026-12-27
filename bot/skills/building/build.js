const { Vec3 } = require('vec3')
const { goto, NEIGHBOURS } = require('../moving/move')
const { equip } = require('../crafting/inventory')
const { dig } = require('../gathering/dig')

const isFree = (b) => b && (b.boundingBox === 'empty') && b.name !== 'lava'
// a right click on these opens or uses them instead of placing
const USED = /(^|_)(furnace|smoker|chest|barrel|crafting_table|bed|door|trapdoor|button|lever|fence_gate|anvil|enchanting_table|brewing_stand|hopper|dispenser|dropper|shulker_box|loom|stonecutter|grindstone|cartography_table|smithing_table|beacon|lectern|bell|note_block|composter|cake|sign)$/
// cells a block goes into: not torches, flowers and the like
const REPLACEABLE = /^(air|cave_air|void_air|water|short_grass|tall_grass|short_dry_grass|tall_dry_grass|fern|large_fern|dead_bush|bush|vine|snow|seagrass|tall_seagrass|fire|soul_fire|leaf_litter|nether_sprouts|warped_roots|crimson_roots|hanging_roots|glow_lichen)$/

// a mob, a player or the bot itself standing in the cell: the server refuses that
function occupied (bot, p) {
  return Object.values(bot.entities).some((e) => !['item', 'experience_orb', 'arrow'].includes(e.name) &&
    Math.abs(e.position.x - p.x - 0.5) < 0.5 + (e.width || 0.6) / 2 &&
    Math.abs(e.position.z - p.z - 0.5) < 0.5 + (e.width || 0.6) / 2 &&
    e.position.y < p.y + 1 && e.position.y + (e.height || 1.8) > p.y)
}
const roomFor = (bot, p) => isFree(bot.blockAt(p)) && REPLACEABLE.test(bot.blockAt(p).name) && !occupied(bot, p)
const WET = /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/
// a block with water over it: whoever works at it is under water
const flooded = (bot, p) => WET.test(bot.blockAt(p.offset(0, 1, 0))?.name)

// Swimming, nothing is put down or worked at properly, and the air runs out meanwhile: to the
// nearest dry place first, if there is one in sight.
async function getDry (ctx) {
  const { bot } = ctx
  if (!bot.entity.isInWater) return
  const air = (p) => /^(air|cave_air)$/.test(bot.blockAt(p)?.name)
  const spot = bot.findBlocks({
    matching: (b) => b.boundingBox === 'block',
    useExtraInfo: (b) => air(b.position.offset(0, 1, 0)) && air(b.position.offset(0, 2, 0)),
    maxDistance: 24,
    count: 20
  }).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0]
  if (!spot) return
  ctx.think('Getting out of the water first')
  try {
    await goto(ctx, new ctx.goals.GoalBlock(spot.x, spot.y + 1, spot.z), { timeout: 20000 })
  } catch (err) {
    if (err instanceof ctx.Abort) throw err
  }
}

// Place item `name` into the empty cell `pos`, against any solid neighbour.
async function placeAt (ctx, name, pos) {
  const { bot } = ctx
  if (bot.blockAt(pos)?.name === name) return
  const solid = NEIGHBOURS.filter((n) => bot.blockAt(pos.plus(n))?.boundingBox === 'block')
  const plain = solid.find((n) => !USED.test(bot.blockAt(pos.plus(n)).name))
  const side = plain || solid[0]
  if (!side) throw new Error(`Nothing to place ${name} against`)
  const me = bot.entity.position
  const inside = Math.floor(me.x) === pos.x && Math.floor(me.z) === pos.z && pos.y >= Math.floor(me.y) && pos.y <= Math.floor(me.y) + 1
  if (inside || me.offset(0, 1.6, 0).distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4.5) {
    await goto(ctx, new ctx.goals.GoalPlaceBlock(pos, bot.world, { range: 4 }), { timeout: 20000 })
  }
  if (!await equip(ctx, name)) throw new Error(`${name} is missing from the inventory`)
  // nothing but a furnace or the like to click: sneaking places against it instead of opening it
  const sneak = !plain && !bot.getControlState('sneak')
  if (sneak) {
    bot.setControlState('sneak', true)
    await bot.waitForTicks(2)
  }
  try {
    await bot.placeBlock(bot.blockAt(pos.plus(side)), side.scaled(-1))
  } catch (err) {
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
    throw err
  } finally {
    if (sneak) bot.setControlState('sneak', false)
  }
}

// Find a free cell on solid ground close to the bot and put the block there.
async function placeNearby (ctx, name) {
  const { bot } = ctx
  await getDry(ctx)
  const origin = bot.entity.position.floored()
  const cells = []
  for (let x = -3; x <= 3; x++) {
    for (let y = -1; y <= 1; y++) {
      for (let z = -3; z <= 3; z++) {
        if (Math.abs(x) + Math.abs(z) < 2) continue
        const p = origin.offset(x, y, z)
        if (roomFor(bot, p) && bot.blockAt(p.offset(0, -1, 0))?.boundingBox === 'block') cells.push(p)
      }
    }
  }
  // dry cells first: into the water only if there is nothing else
  const wet = (p) => WET.test(bot.blockAt(p).name) || flooded(bot, p) ? 10 : 0
  cells.sort((a, b) => wet(a) + a.distanceTo(origin) - wet(b) - b.distanceTo(origin))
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
        if ((!x && !z) || !roomFor(bot, p) || !NEIGHBOURS.some((n) => bot.blockAt(p.plus(n))?.boundingBox === 'block')) continue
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

module.exports = { placeAt, placeNearby, isFree, flooded, getDry, Vec3 }
