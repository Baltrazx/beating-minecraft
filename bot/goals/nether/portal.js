// To the Nether and back: a portal, whichever way it is got, and through it.
const { Vec3 } = require('vec3')
const { goto, tryGoto } = require('../../skills/moving/move')
const { craft } = require('../../skills/crafting/craft')
const bed = require('../../skills/surviving/bed')
const { rethrowAbort } = require('../overworld')
const { canStand } = require('./cells')
const { march } = require('./march')
const { travel } = require('./roam')
const { obsidian } = require('./obsidian')
const { buildPortal, placedObsidian } = require('./stack-portal')
const { frameSite, castCount } = require('./cast-site')
const { castPortal, finishFrame } = require('./cast-portal')
const { pack } = require('./packing')

// Casting is preferred; mining obsidian is the way when it will not work out.
async function newPortal (ctx) {
  const cast = ctx.memory.get('castSite')
  const missing = 10 - (cast ? cast.cast || 0 : placedObsidian(ctx))
  if (ctx.count('obsidian') >= missing) {
    if (!cast) return buildPortal(ctx)
    try {
      return await finishFrame(ctx)
    } catch (err) {
      rethrowAbort(ctx)(err)
      cast.fails = (cast.fails || 0) + 1
      const site = frameSite(cast.base, cast.d)
      if (ctx.bot.entity.position.distanceTo(site.point(1, 1, 0)) < 48) cast.cast = castCount(ctx, site)
      ctx.memory.set('castSite', cast.fails >= 4 ? null : cast)
      throw err
    }
  }
  const fails = ctx.memory.get('castFails') || 0
  const buckets = ctx.count(['bucket', 'water_bucket', 'lava_bucket'])
  // a lost bucket is soon replaced when there is iron in the pocket
  if (buckets < 2 && ctx.count('iron_ingot') >= 3 * (2 - buckets)) {
    for (let i = buckets; i < 2; i++) await craft(ctx, 'bucket')
    return newPortal(ctx)
  }
  if (ctx.count('diamond_pickaxe') && (buckets < 2 || fails >= 3)) {
    await obsidian(ctx, missing)
    return newPortal(ctx)
  }
  try {
    await castPortal(ctx)
  } catch (err) {
    rethrowAbort(ctx)(err)
    if (!err.message.includes('threat')) ctx.memory.set('castFails', fails + 1)
    throw err
  }
}

// Walk into a portal block and wait for the dimension change.
async function usePortal (ctx, kind) {
  const { bot, mcData } = ctx
  const from = ctx.dimension()
  const found = bot.findBlocks({ matching: mcData.blocksByName[kind].id, maxDistance: 64, count: 64 })
  if (!found.length) throw new Error('No portal in sight')
  const me = bot.entity.position
  // the lowest blocks of the closest portal can be walked into
  const p = found.sort((a, b) => (a.distanceTo(me) + a.y - me.y) - (b.distanceTo(me) + b.y - me.y))[0]
  ctx.think('Going through the portal')
  const inside = () => [0, 1].some((dy) => bot.blockAt(bot.entity.position.offset(0, dy, 0))?.name === kind)
  const gone = () => ctx.dimension() !== from
  for (let tries = 0; tries < 4 && !gone(); tries++) {
    await goto(ctx, new ctx.goals.GoalNear(p.x, p.y, p.z, tries < 2 ? 1 : 2), { timeout: 60000, interruptible: false }).catch(rethrowAbort(ctx))
    bot.pathfinder.setGoal(null)
    // the last step by hand: the pathfinder often stops in front of the portal
    for (let i = 0; i < 30 && !inside() && !gone(); i++) {
      await bot.lookAt(p.offset(0.5, 1.2, 0.5), true)
      bot.setControlState('forward', true)
      bot.setControlState('jump', p.y > bot.entity.position.y + 0.6)
      await ctx.sleep(100)
    }
    // on into the middle of the block, then hold still: the portal takes four seconds
    await ctx.sleep(100)
    bot.clearControlStates()
    for (let i = 0; i < 24 && inside() && !gone(); i++) await ctx.sleep(500)
    // a portal only works again for someone who has left it
    if (!gone() && inside()) {
      bot.setControlState('back', true)
      await ctx.sleep(800)
      bot.setControlState('back', false)
    }
  }
  if (!gone()) throw new Error('The portal did not take me')
  await ctx.sleep(3000)
}

const lavaBeside = (ctx, p, range) => {
  for (let dx = -range; dx <= range; dx++) {
    for (let dz = -range; dz <= range; dz++) {
      if ([-1, 0].some((dy) => ctx.bot.blockAt(p.offset(dx, dy, dz))?.name === 'lava')) return true
    }
  }
  return false
}

// A bed beside the portal: after a death the bot starts again right here. Overworld only, a bed
// explodes anywhere else.
async function bedByPortal (ctx) {
  const { bot, mcData } = ctx
  if (ctx.dimension() !== 'overworld' || !ctx.item(bed.BED)) return
  const portal = bot.findBlock({ matching: mcData.blocksByName.nether_portal.id, maxDistance: 32 })
  if (!portal) return
  const p = portal.position
  const home = ctx.memory.get('spawnBed')
  if (home && new Vec3(...home).distanceTo(p) < 48) return
  // firm ground a few steps off, at the height of the portal: never just "away from it", which
  // can lead over an edge
  const spots = []
  for (let dx = -6; dx <= 6; dx++) {
    for (let dz = -6; dz <= 6; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        const feet = p.offset(dx, dy, dz)
        const flat = Math.hypot(dx, dz)
        // and well away from the lake: the way there and back must not lead past lava
        if (flat >= 3 && flat <= 6 && canStand(bot, feet) && !lavaBeside(ctx, feet, 2)) spots.push(feet)
      }
    }
  }
  spots.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
  try {
    let done = false
    for (const spot of spots.filter((s, i) => i % 5 === 0).slice(0, 3)) {
      await tryGoto(ctx, new ctx.goals.GoalBlock(spot.x, spot.y, spot.z), { timeout: 15000 })
      if (done = await bed.makeHome(ctx, 'next to the Nether portal')) break
    }
    if (!done) ctx.log.warn('No room for the bed next to the portal')
  } catch (err) {
    rethrowAbort(ctx)(err)
    ctx.log.warn(`Bed next to the portal: ${err.message}`)
  }
}

async function toNether (ctx) {
  if (ctx.dimension() === 'nether') return
  if (ctx.dimension() !== 'overworld') throw new Error('Not in the Overworld')
  const { bot, mcData } = ctx
  await pack(ctx)
  const known = ctx.memory.get('portalSite')
  if (known) {
    const site = new Vec3(...known)
    const far = Math.round(bot.entity.position.distanceTo(site))
    // walking (and tunnelling) back thousands of blocks takes longer than a new portal here
    if (far > 500) ctx.memory.set('portalSite', null)
    else {
      ctx.think(`Going to the Nether portal (${far} blocks)`)
      await travel(ctx, site, 6, 5)
      if (bot.entity.position.distanceTo(site) > 32) await march(ctx, site, { y: site.y, level: true, range: 12, timeout: 3 * 60000 })
      if (bot.entity.position.distanceTo(site) > 32) ctx.memory.set('portalSite', null)
    }
  }
  if (!bot.findBlock({ matching: mcData.blocksByName.nether_portal.id, maxDistance: 32 })) {
    // obsidian already in the pocket is simply stacked, otherwise it is cast from a lava lake
    await newPortal(ctx)
  }
  await bedByPortal(ctx)
  await usePortal(ctx, 'nether_portal')
  const here = bot.entity.position.floored()
  ctx.memory.set('netherPortal', [here.x, here.y, here.z])
}

async function toOverworld (ctx) {
  if (ctx.dimension() === 'overworld') return
  const p = ctx.memory.get('netherPortal')
  if (p) await travel(ctx, new Vec3(...p), 3)
  await usePortal(ctx, 'nether_portal')
}

module.exports = { usePortal, toNether, toOverworld }
