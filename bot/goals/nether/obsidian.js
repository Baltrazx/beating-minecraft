const { goto, near, tryGoto, NEIGHBOURS } = require('../../skills/moving/move')
const { dig, pickup } = require('../../skills/gathering/dig')
const { equip } = require('../../skills/crafting/inventory')
const { fillWater } = require('../../skills/gathering/water')
const { rethrowAbort } = require('../../abort')
const { HORIZONTAL, UP } = require('./cells')
const { CAST, frameSite } = require('./cast-site')

// Obsidian with no lava beside or above it: otherwise the drop burns, and standing next to it
// is no safer. Lava underneath is dealt with by water while digging.
function nextObsidian (ctx) {
  const { bot, mcData } = ctx
  const me = bot.entity.position
  const under = me.floored().offset(0, -1, 0)
  // the half cast frame of our own stays where it is
  const cast = ctx.memory.get('castSite')
  const mould = cast ? CAST.map(([x, y]) => `${frameSite(cast.base, cast.d).cell(x, y, 0)}`) : []
  return bot.findBlocks({ matching: mcData.blocksByName.obsidian.id, maxDistance: 24, count: 200 })
    .filter((p) => !ctx.blacklist.has(`o${p}`) && !p.equals(under) && !mould.includes(`${p}`))
    .filter((p) => !NEIGHBOURS.some((n) => n.y >= 0 && bot.blockAt(p.plus(n))?.name === 'lava'))
    .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0]
}

// lake-sized cells, to give up on a whole lake at once
const area = (p) => `z${p.x >> 4},${p.y >> 4},${p.z >> 4}`

// A solid block beside a lava source with room above it: water poured on it runs over the lake.
function findRim (ctx) {
  const { bot, mcData } = ctx
  const lava = bot.findBlocks({ matching: mcData.blocksByName.lava.id, maxDistance: 96, count: 3000 })
  const me = bot.entity.position
  lava.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
  for (const p of lava) {
    if (ctx.blacklist.has(area(p)) || bot.blockAt(p).metadata !== 0 || bot.blockAt(p.plus(UP))?.name !== 'air') continue
    for (const side of HORIZONTAL) {
      const rim = bot.blockAt(p.plus(side))
      if (rim?.boundingBox !== 'block' || ctx.blacklist.has(`r${rim.position}`)) continue
      if (NEIGHBOURS.some((n) => bot.blockAt(rim.position.plus(UP).plus(n))?.name === 'water')) continue
      if (bot.blockAt(rim.position.plus(UP))?.name === 'air' && bot.blockAt(rim.position.offset(0, 2, 0))?.name === 'air') return rim
    }
  }
}

async function scoop (ctx, pos) {
  const { bot } = ctx
  if (bot.blockAt(pos)?.name !== 'water' || bot.blockAt(pos).metadata !== 0) return
  await near(ctx, pos, 3).catch(rethrowAbort(ctx))
  if (!await equip(ctx, 'bucket')) return
  await bot.lookAt(pos.offset(0.5, 0.5, 0.5), true)
  bot.activateItem()
  await ctx.sleep(700)
}

// Pour water over lava, take the water back, mine the obsidian it leaves behind. The water is
// never left running: its current carries the bot into the lava.
async function obsidian (ctx, n) {
  const { bot } = ctx
  const deadline = Date.now() + 30 * 60000
  let heading = 0
  while (ctx.count('obsidian') < n) {
    await ctx.checkpoint()
    if (Date.now() > deadline) throw new Error('Timed out collecting obsidian')
    const pos = nextObsidian(ctx)
    if (pos) {
      ctx.think(`Mining obsidian (${ctx.count('obsidian')}/${n})`)
      try {
        if (pos.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.6, 0)) > 4.5) {
          await goto(ctx, new ctx.goals.GoalNear(pos.x, pos.y + 1, pos.z, 2), { timeout: 30000 })
        }
        // the water runs into the hole and hardens the lava there before the drop gets to it
        const wet = bot.blockAt(pos.offset(0, -1, 0))?.name === 'lava'
        if (wet) {
          await fillWater(ctx)
          if (!await equip(ctx, 'water_bucket')) throw new Error('No water against the lava underneath')
          await bot.lookAt(pos.offset(0.5, 1, 0.5), true)
          bot.activateItem()
          await ctx.sleep(1500)
        }
        try {
          await dig(ctx, bot.blockAt(pos))
          await ctx.sleep(1500)
        } finally {
          if (wet) await scoop(ctx, pos.offset(0, 1, 0))
        }
        await ctx.sleep(wet ? 2000 : 0)
        await pickup(ctx, 8)
      } catch (err) {
        rethrowAbort(ctx)(err)
        if (!err.message.includes('threat')) ctx.blacklist.add(`o${pos}`)
      }
      continue
    }
    await fillWater(ctx)
    const rim = findRim(ctx)
    if (!rim) {
      ctx.think('Looking for a lava lake down below')
      // not explore(): that would take us back up to the surface every time
      const me = bot.entity.position.floored()
      const [dx, dz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][heading % 4]
      const goal = me.y > -40
        ? new ctx.goals.GoalNear(me.x + dx * 16, Math.max(-50, me.y - 16), me.z + dz * 16, 2)
        : new ctx.goals.GoalNearXZ(me.x + dx * 40, me.z + dz * 40, 4)
      if (!await tryGoto(ctx, goal, { timeout: 90000 })) heading++
      await ctx.sleep(500)
      continue
    }
    ctx.blacklist.add(`r${rim.position}`)
    try {
      ctx.think('Pouring water on lava')
      const above = rim.position.plus(UP)
      try {
        await near(ctx, above, 2, { timeout: 60000 })
      } catch (err) {
        // the rims next to an unreachable one are no better
        if (err.message.startsWith('No way')) ctx.blacklist.add(area(rim.position))
        throw err
      }
      if (!await equip(ctx, 'water_bucket')) continue
      await bot.lookAt(rim.position.offset(0.5, 1, 0.5), true)
      bot.activateItem()
      await ctx.sleep(2500)
      await scoop(ctx, above)
      // let the running water drain before walking on the fresh obsidian
      await ctx.sleep(3000)
    } catch (err) {
      rethrowAbort(ctx)(err)
    }
  }
}

module.exports = { obsidian }
