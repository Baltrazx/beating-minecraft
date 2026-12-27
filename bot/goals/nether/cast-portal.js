const { Vec3 } = require('vec3')
const { goto, tryGoto } = require('../../skills/moving/move')
const { placeAt } = require('../../skills/building/build')
const { craft } = require('../../skills/crafting/craft')
const { FILLER } = require('../../skills/crafting/inventory')
const { cobble } = require('../overworld')
const { fillWater } = require('../../skills/gathering/water')
const { rethrowAbort } = require('../../abort')
const { filler } = require('./cells')
const { march } = require('./march')
const { travel } = require('./roam')
const { chamber, insideChamber, leaveChamber } = require('./trial-chamber')
const { DIRECTIONS, CAST, frameSite, castCount, findCastSite } = require('./cast-site')
const { careful, inch, toStep, clearCell } = require('./at-site')
const { scoopLava } = require('./buckets')
const { prepareSite, castBlock, raiseWall, castTop, fastCast, lightSite } = require('./mould')

// A lake that turns out to be out of reach is no reason to stop: there are others.
async function castPortal (ctx) {
  for (let lakes = 1; ; lakes++) {
    try {
      return await castAtLake(ctx)
    } catch (err) {
      rethrowAbort(ctx)(err)
      if (lakes >= 4 || !err.message.startsWith('Cannot get to the lava lake')) throw err
      ctx.log.warn(err.message)
    }
  }
}

async function castAtLake (ctx) {
  const { bot } = ctx
  let since = Date.now()
  const lap = (phase) => {
    ctx.log.add('info', `Portal timing: ${phase} ${((Date.now() - since) / 1000).toFixed(1)}s`)
    since = Date.now()
  }
  if (ctx.count(['bucket', 'water_bucket', 'lava_bucket']) < 2) throw new Error('A bucket is missing for casting')
  const buckets = () => ctx.count(['bucket', 'water_bucket', 'lava_bucket'])
  while (buckets() < 4 && ctx.count('iron_ingot') >= 6) await craft(ctx, 'bucket')
  await fillWater(ctx)
  if (filler(ctx) === undefined || ctx.count(FILLER) < 32) {
    await cobble(ctx, 40)
  }
  const deadline = Date.now() + 20 * 60000
  let saved = ctx.memory.get('castSite')
  if (saved && new Vec3(...saved.base).distanceTo(bot.entity.position) > 200) saved = null
  let heading = 0
  if (saved && chamber(ctx).near(new Vec3(...saved.base), 16)) {
    ctx.memory.set('castSite', null)
    saved = null
  }
  while (!saved) {
    await ctx.checkpoint()
    if (Date.now() > deadline) throw new Error('Found no lava lake for the portal')
    if (insideChamber(ctx)) await leaveChamber(ctx)
    const found = await findCastSite(ctx)
    if (found) {
      saved = { base: found.site.base, d: found.site.d, lake: [found.lake.x, found.lake.y, found.lake.z] }
      ctx.memory.set('castSite', saved)
      break
    }
    ctx.think('Looking for a lava lake for the portal')
    // lakes are everywhere deep down
    const me = bot.entity.position.floored()
    const [dx, dz] = DIRECTIONS[[0, 2, 1, 3][heading % 4]]
    // never dive for it: under an ocean, walk on along the surface first
    // High up, leave the way down to the pathfinder, and never run: a sprint over a mountain
    // edge is the end.
    const goal = me.y > -40 && me.y < 80 && !bot.entity.isInWater
      ? new ctx.goals.GoalNear(me.x + dx * 24, Math.max(-50, me.y - 16), me.z + dz * 24, 3)
      : new ctx.goals.GoalNearXZ(me.x + dx * 48, me.z + dz * 48, 4)
    const { allowSprinting, maxDropDown } = ctx.movements
    Object.assign(ctx.movements, { allowSprinting: false, maxDropDown: 2 })
    try {
      if (!await tryGoto(ctx, goal, { timeout: 60000 })) heading++
    } finally {
      Object.assign(ctx.movements, { allowSprinting, maxDropDown })
    }
    // the pathfinder went nowhere: stairs of our own, down to where the lakes are
    if (bot.entity.position.distanceTo(me) < 8) {
      const deeper = Math.max(-50, me.y - 24)
      await march(ctx, new Vec3(me.x + dx * 32, deeper, me.z + dz * 32), { y: deeper, level: true, range: 6, timeout: 60000 })
      if (bot.entity.position.distanceTo(me) < 8) heading++
    }
    await ctx.sleep(300)
  }
  lap(`find lake (site ${saved.base}, lake ${saved.lake}, me ${bot.entity.position.floored()})`)
  const site = frameSite(saved.base, saved.d)
  const lake = new Vec3(...saved.lake)
  const giveUp = () => {
    ctx.blacklist.add(`c${new Vec3(...saved.base)}`)
    for (const x of [-3, -2, -1, 0, 1, 2, 3]) {
      for (const y of [-1, 0, 1]) {
        for (const z of [-3, -2, -1, 0, 1, 2, 3]) ctx.blacklist.add(`L${(lake.x >> 3) + x},${(lake.y >> 3) + y},${(lake.z >> 3) + z}`)
      }
    }
    ctx.memory.set('castSite', null)
  }
  try {
    await careful(ctx, site, async () => {
      if (insideChamber(ctx)) await leaveChamber(ctx)
      // Far below us the pathfinder searches for minutes and arrives nowhere: our own stairs
      // go straight there, it only has to do the last stretch.
      if (saved.base[1] < bot.entity.position.y - 8) await march(ctx, site.cell(0, 0, 3), { y: saved.base[1], level: true, range: 6, timeout: 4 * 60000 })
      if (bot.entity.position.distanceTo(site.point(1, 1, 2.5)) > 12) await travel(ctx, site.cell(0, 0, 3), 3, 3)
      // the pathfinder gives up on a long way down through rock: stairs of our own then
      if (bot.entity.position.distanceTo(site.point(1, 1, 2.5)) > 12) {
        await march(ctx, site.cell(0, 0, 3), { y: saved.base[1], level: true, range: 6, timeout: 5 * 60000 })
        await travel(ctx, site.cell(0, 0, 3), 3, 3)
      }
      // deep in a cave that no path leads to: another lake
      if (bot.entity.position.distanceTo(site.point(1, 1, 2.5)) > 24) throw new Error(`Cannot get to the lava lake (at ${bot.entity.position.floored()}, site ${site.cell(0, 0, 3)})`)
      // where the pathfinder finds no way for the last stretch, our own steps do
      const step = site.cell(0, 0, 3)
      if (bot.entity.position.distanceTo(site.point(1, 1, 2.5)) > 4) {
        if (!await inch(ctx, step, 2.5)) await goto(ctx, new ctx.goals.GoalNear(step.x, step.y, step.z, 2), { timeout: 20000 }).catch(rethrowAbort(ctx))
      }
      lap('walk there')
      // a fight or a gulp of air cancels the walk in the middle of the work: just go on
      for (let tries = 0, stuck = 0; ; tries++) {
        try {
          await prepareSite(ctx, site)
          break
        } catch (err) {
          rethrowAbort(ctx)(err)
          ctx.log.warn(`Preparing the portal site: ${err.message}`)
          // no way to the site twice in a row: it will not get better, take another lake
          stuck = err.message.startsWith('No way there') ? stuck + 1 : 0
          if (stuck >= 2 || tries >= 6) {
            saved.fails = 3
            throw new Error(`Cannot get to the lava lake (${err.message})`)
          }
          await ctx.sleep(1000)
          await ctx.checkpoint()
        }
      }
      lap('prepare site')
      try {
        await fastCast(ctx, site, lake, lap)
      } catch (err) {
        rethrowAbort(ctx)(err)
        // what is missing is cast block by block below
        ctx.log.warn(`Portal mould: ${err.message}`)
        // no lava from here at all: another lake instead of minutes of trying
        if (/lava/.test(err.message) && !castCount(ctx, site)) {
          saved.fails = 3
          throw new Error(`Cannot get to the lava lake (${err.message})`)
        }
        if (!ctx.count('water_bucket')) await fillWater(ctx)
      }
      try {
        if (castCount(ctx, site) === 9) await castTop(ctx, site, lake)
      } catch (err) {
        rethrowAbort(ctx)(err)
        ctx.log.warn(`Portal mould: ${err.message}`)
        if (!ctx.count('water_bucket')) await fillWater(ctx)
      }
      // block by block needs the whole wall behind
      if (castCount(ctx, site) < 10) await raiseWall(ctx, site)
      let failures = 0
      while (castCount(ctx, site) < 10) {
        await ctx.checkpoint()
        if (Date.now() > deadline) throw new Error('Timed out casting the portal')
        const [x, y] = CAST.find(([a, b]) => bot.blockAt(site.cell(a, b, 0)).name !== 'obsidian')
        ctx.think(`Casting the portal (${castCount(ctx, site)}/10)`)
        await fillWater(ctx)
        await scoopLava(ctx, lake)
        const fetched = ((Date.now() - since) / 1000).toFixed(1)
        try {
          await toStep(ctx, site)
          await castBlock(ctx, site, x, y)
          failures = 0
          saved.cast = castCount(ctx, site)
          ctx.memory.set('castSite', saved)
          lap(`block ${saved.cast} (lava after ${fetched}s)`)
        } catch (err) {
          rethrowAbort(ctx)(err)
          if (err.message.includes('threat')) continue
          ctx.log.warn(`Portal casting: ${err.message}`)
          if (++failures >= 4) throw err
          // whatever went wrong may have knocked a hole in the mould
          await prepareSite(ctx, site)
          await raiseWall(ctx, site)
        }
      }
      await lightSite(ctx, site)
      lap('light')
    })
  } catch (err) {
    if (!(err instanceof ctx.Abort)) {
      // a site that does not work is not worth a second try, one half built gets three
      saved.fails = (saved.fails || 0) + 1
      ctx.memory.set('castSite', saved)
      if (castCount(ctx, site) < 3 || saved.fails >= 3) giveUp()
    }
    throw err
  }
  ctx.memory.set('castSite', null)
  ctx.memory.set('castFails', 0)
  ctx.memory.set('portalSite', saved.base)
}

// A mould that could not be cast to the end (bucket lost) is completed with mined obsidian.
async function finishFrame (ctx) {
  const { bot } = ctx
  const saved = ctx.memory.get('castSite')
  const site = frameSite(saved.base, saved.d)
  await careful(ctx, site, async () => {
    await travel(ctx, site.cell(0, 0, 3), 3, 6)
    if (bot.entity.position.distanceTo(site.point(1, 1, 2.5)) > 12) {
      await march(ctx, site.cell(0, 0, 3), { y: saved.base[1], level: true, range: 6, timeout: 5 * 60000 })
      await travel(ctx, site.cell(0, 0, 3), 3, 3)
    }
    if (bot.entity.position.distanceTo(site.point(1, 1, 2.5)) > 24) throw new Error('Cannot get to my portal frame')
    await prepareSite(ctx, site)
    ctx.think('Finishing the portal frame with obsidian')
    for (const [x, y] of CAST) {
      await ctx.checkpoint()
      const pos = site.cell(x, y, 0)
      if (bot.blockAt(pos).name === 'obsidian') continue
      await clearCell(ctx, pos)
      await toStep(ctx, site)
      await placeAt(ctx, 'obsidian', pos)
      await ctx.sleep(200)
    }
    await lightSite(ctx, site)
  })
  ctx.memory.set('castSite', null)
  ctx.memory.set('castFails', 0)
  ctx.memory.set('portalSite', saved.base)
}

module.exports = { castPortal, finishFrame }
