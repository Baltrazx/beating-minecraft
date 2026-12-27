// Lava and water by the bucket.
const { goto } = require('../../skills/moving/move')
const { equip } = require('../../skills/crafting/inventory')
const { center } = require('../../skills/building/shelter')
const { rethrowAbort } = require('../overworld')
const { sees, lavaSources, scoopSpots } = require('./cast-site')
const { inch } = require('./at-site')

async function until (ctx, check, ms = 4000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) return false
    await ctx.sleep(100)
  }
  return true
}

async function useOn (ctx, item, target) {
  const { bot } = ctx
  if (!await equip(ctx, item)) throw new Error(`Missing ${item}`)
  await bot.lookAt(target, true)
  await ctx.sleep(120) // the server must know where we look
  await bot.lookAt(target, true)
  bot.activateItem()
}

// Fill what empty buckets we have from where we stand. True if we hold lava afterwards.
async function scoopHere (ctx) {
  const { bot } = ctx
  for (let tries = 0; tries < 6 && ctx.count('bucket'); tries++) {
    const eye = bot.entity.position.offset(0, 1.62, 0)
    const lava = lavaSources(ctx, 6).find((p) => sees(bot, eye, p))
    if (!lava) break
    const had = ctx.count('lava_bucket')
    await useOn(ctx, 'bucket', lava.offset(0.5, 0.8, 0.5))
    if (!await until(ctx, () => ctx.count('lava_bucket') > had, 1500)) ctx.blacklist.add(`l${lava}`)
  }
  return ctx.count('lava_bucket') > 0
}

async function scoopLava (ctx, lake) {
  const { bot } = ctx
  let why = ''
  for (let tries = 0; tries < 6; tries++) {
    await ctx.checkpoint()
    if (ctx.count('lava_bucket') || await scoopHere(ctx)) return
    const sources = lavaSources(ctx, 32).filter((p) => p.distanceTo(lake) < 16)
    // used up near the edge: any other lava within reach of the portal will do
    let spot = scoopSpots(ctx, sources)[0]
    if (!spot) {
      // the bucket carries it any distance: take whatever other lake is closest
      const me = bot.entity.position
      const other = lavaSources(ctx, 128, 6000).sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
      spot = scoopSpots(ctx, other)[0]
    }
    if (!spot) throw new Error('Cannot reach any more lava')
    ctx.think('Fetching lava')
    try {
      await goto(ctx, new ctx.goals.GoalBlock(spot.feet.x, spot.feet.y, spot.feet.z), { timeout: 15000 })
        .catch(async (err) => {
          rethrowAbort(ctx)(err)
          if (!await inch(ctx, spot.feet, 1)) throw err
        })
      await center(ctx)
      if (!sees(bot, bot.entity.position.offset(0, 1.62, 0), spot.lava)) throw new Error('Cannot see the lava')
      await useOn(ctx, 'bucket', spot.lava.offset(0.5, 0.8, 0.5))
      if (await until(ctx, () => ctx.count('lava_bucket') > 0, 3000)) {
        await scoopHere(ctx)
        return
      }
      why = `bucket stayed empty, lava ${spot.lava} from ${bot.entity.position.floored()}`
      ctx.blacklist.add(`l${spot.lava}`)
    } catch (err) {
      rethrowAbort(ctx)(err)
      why = `${err.message}, spot ${spot.feet} from ${bot.entity.position.floored()}`
      if (!err.message.includes('threat')) ctx.blacklist.add(`s${spot.feet}`)
    }
  }
  throw new Error(`Could not get any lava (${why})`)
}

// Pick our water up again: the source closest to where it was poured.
async function takeWater (ctx, where) {
  const { bot } = ctx
  const source = (b) => b?.name === 'water' && b.metadata === 0
  for (let tries = 0; tries < 4 && !ctx.count('water_bucket'); tries++) {
    // where we poured it, else whatever source is closest: there may be other water about
    const water = where && source(bot.blockAt(where)) ? bot.blockAt(where) : bot.findBlock({ matching: source, maxDistance: 6 })
    // a source just placed may not have arrived here yet
    if (!water) { await ctx.sleep(300); continue }
    await useOn(ctx, 'bucket', water.position.offset(0.5, 0.5, 0.5))
    await until(ctx, () => ctx.count('water_bucket') > 0, 1500)
  }
  if (!ctx.count('water_bucket')) throw new Error('Lost the water bucket')
}

module.exports = { until, useOn, scoopLava, takeWater }
