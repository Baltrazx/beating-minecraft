const { Vec3 } = require('vec3')
const { tryGoto, explore } = require('../../skills/moving/move')
const stats = require('../../records/stats')
const { flatTo } = require('./cells')
const { angry, strike, duel } = require('./duel')
const { shelter } = require('./cover')
const { FLOOR } = require('./march')
const { roamTo, spiralCorner } = require('./roam')
const { sectionsWith, statesOf, warpedCue } = require('./biomes')
const { roofed, roofOver, seesEyes, underRoof } = require('./roof')

// more than the eyes need: a few may be lost or break
const PEARLS = 16

// the pearl of a kill, and any other lying about
async function fetchPearls (ctx) {
  const { bot } = ctx
  for (let tries = 0; tries < 4; tries++) {
    const drop = bot.nearestEntity((e) => e.name === 'item' && !ctx.blacklist.has(e.id) &&
      e.getDroppedItem?.()?.name === 'ender_pearl' && e.position.distanceTo(bot.entity.position) < 24)
    if (!drop) return
    const p = drop.position
    await tryGoto(ctx, new ctx.goals.GoalNear(p.x, p.y, p.z, 0.7), { timeout: 15000, interruptible: false })
    await ctx.sleep(600)
    if (bot.entities[drop.id] && tries > 1) ctx.blacklist.add(drop.id)
  }
}

async function pearls (ctx, enterNether, needed = PEARLS) {
  const { bot, mcData } = ctx
  if (ctx.dimension() === 'overworld' && !ctx.memory.get('pearlsOverworld')) await enterNether()
  const deadline = Date.now() + 40 * 60000
  const nylium = mcData.blocksByName.warped_nylium.id
  const state = { lastHit: 0 }
  const stubborn = new Set() // looked at already: these we have to walk to
  let target = null // the one we are after, and since when
  let forest = []
  let looked = 0
  let fallen = null // when the last kill was
  const died = (e) => {
    if (e.name !== 'enderman' || e.position.distanceTo(bot.entity.position) > 8) return
    fallen = Date.now()
    stats.add('killed', 'enderman')
  }
  const endermen = (range) => Object.values(bot.entities)
    .filter((e) => e.name === 'enderman' && !ctx.blacklist.has(e.id) && e.position.distanceTo(bot.entity.position) < range)
  const drop = () => {
    target = null
    bot.pathfinder.setGoal(null)
  }
  bot.on('entityDead', died)
  // no bridges, towers, jumps down or sprinting while the eyes are on an enderman
  const careful = { scafoldingBlocks: [], allow1by1towers: false, maxDropDown: 2, allowSprinting: false, allowParkour: false }
  const usual = Object.fromEntries(Object.keys(careful).map((key) => [key, ctx.movements[key]]))
  Object.assign(ctx.movements, careful)
  // the long ways between them are run as usual, as long as there is none about to look at
  const travel = async (walk) => {
    if (!endermen(20).length) Object.assign(ctx.movements, { allowSprinting: usual.allowSprinting, allowParkour: usual.allowParkour })
    try {
      return await walk()
    } finally {
      Object.assign(ctx.movements, careful)
    }
  }
  try {
    while (ctx.count('ender_pearl') + ctx.count('ender_eye') < needed) {
      await ctx.checkpoint()
      if (Date.now() > deadline) throw new Error('Timed out collecting ender pearls')
      // the drop appears a moment after the death
      if (fallen && Date.now() - fallen > 1200) {
        fallen = null
        drop()
        await fetchPearls(ctx)
        continue
      }
      // Several at once are too much in the open, and so is one when hurt: under the roof, or
      // walled in where none can be built.
      // Building takes seconds: only while they are still a few steps off. At our throat,
      // hitting back is all there is.
      const angryNear = endermen(10).filter(angry)
      const atUs = angryNear.some((e) => e.position.distanceTo(bot.entity.position) < 4)
      if (roofed(ctx) ? angryNear.length : !atUs && (angryNear.length >= 2 || (angryNear.length && bot.health < 13))) {
        drop()
        if (await roofOver(ctx)) await underRoof(ctx, state)
        else if (bot.health < 13) await shelter(ctx, bot.entity.position.floored())
        else await duel(ctx, angryNear[0], state)
        continue
      }
      const near = endermen(5).find(angry)
      if (near) {
        await duel(ctx, near, state)
        if (target) target.since = Date.now()
        continue
      }
      if (await strike(ctx, state)) {
        bot.pathfinder.setGoal(null)
        if (target) target.since = Date.now()
        await ctx.sleep(100)
        continue
      }
      if (!target && Date.now() - looked > 5000) {
        forest = sectionsWith(bot, statesOf(mcData.blocksByName.warped_nylium))
        looked = Date.now()
      }
      // endermen are rare elsewhere in the Nether: look for a warped forest first
      if (!target && forest.length < 3 && ctx.dimension() === 'nether' && !endermen(32).length) {
        const search = ctx.memory.get('warpedSearch') ||
          { origin: [Math.round(bot.entity.position.x), Math.round(bot.entity.position.z)], leg: 0 }
        // arrived among the nylium, or an enderman met on the way: both end the walk
        const found = () => endermen(32).some((e) => Math.abs(e.position.y - bot.entity.position.y) < 12) ||
          bot.findBlocks({ matching: nylium, maxDistance: 24, count: 30 }).length >= 30
        ctx.think('Looking for a warped forest')
        const cue = warpedCue(ctx)
        if (cue) {
          await travel(() => roamTo(ctx, cue, found))
          // there, or no way there: not this one again
          if (!found()) ctx.blacklist.add(`w${cue.x >> 5},${cue.z >> 5}`)
        } else {
          const [x, z] = spiralCorner(search.origin, search.leg)
          const there = await travel(() => roamTo(ctx, new Vec3(x, 0, z), () => found() || !!warpedCue(ctx)))
          if (there || (!found() && !warpedCue(ctx))) ctx.memory.set('warpedSearch', { origin: search.origin, leg: search.leg + 1 })
        }
        looked = 0
        continue
      }
      ctx.think(`Hunting endermen (${ctx.count('ender_pearl')}/${needed} pearls)`)
      const me = bot.entity.position
      // whoever is angry comes first, he is on the way to us already
      // one on another level is out of reach on foot, but a look into its eyes brings it over
      const level = (e) => Math.abs(e.position.y - me.y) < 12
      const candidates = endermen(56).filter((e) => level(e) || angry(e) || (!stubborn.has(e.id) && seesEyes(bot, e)))
        .sort((a, b) => (angry(b) - angry(a)) || (level(b) - level(a)) || a.position.distanceTo(me) - b.position.distanceTo(me))
      const current = target && candidates.find((e) => e.id === target.id)
      if (!current || (angry(candidates[0]) && !angry(current))) {
        drop()
        if (candidates[0]) target = { id: candidates[0].id, since: Date.now() }
      }
      const enemy = target && bot.entities[target.id]
      if (!enemy) {
        // nobody about: to another part of the forest
        // on about our height: the forest below is a long climb, and lava often lies between
        const far = forest.filter((p) => flatTo(p, me) > 32 && Math.abs(p.y - me.y) < 24 && p.y > FLOOR)
        const to = far[Math.floor(Math.random() * far.length)]
        looked = 0
        if (to) await travel(() => tryGoto(ctx, new ctx.goals.GoalNearXZ(to.x, to.z, 8), { timeout: 30000 }))
        else await travel(() => explore(ctx, 32))
        continue
      }
      // out of reach for long: leave him be
      if (Date.now() - target.since > 20000) {
        const { id } = target
        ctx.blacklist.add(id)
        setTimeout(() => ctx.blacklist.delete(id), 60000)
        drop()
        continue
      }
      // First let him come to us: from under a roof, with one long look into the eyes.
      const away = enemy.position.distanceTo(me)
      if (!angry(enemy) && !stubborn.has(enemy.id) && away > 5 && away < 56 && seesEyes(bot, enemy)) {
        bot.pathfinder.setGoal(null)
        stubborn.add(enemy.id)
        if (await roofOver(ctx)) {
          await bot.lookAt(enemy.position.offset(0, 2.55, 0), true)
          await ctx.sleep(600)
          await bot.lookAt(bot.entity.position.offset(1, 0, 1), true)
          for (let i = 0; i < 70 && bot.entities[enemy.id] && enemy.position.distanceTo(bot.entity.position) > 4; i++) {
            await ctx.sleep(100)
          }
          if (bot.entities[enemy.id] && enemy.position.distanceTo(bot.entity.position) <= 4) await underRoof(ctx, state)
          target = null
          continue
        }
      }
      // an angry one close by comes on his own: stand, eyes down, and meet him
      if (angry(enemy) && enemy.position.distanceTo(me) < 6) {
        bot.pathfinder.setGoal(null)
        await bot.lookAt(enemy.position.offset(0, 0.5, 0), true)
      } else if (!bot.pathfinder.goal) bot.pathfinder.setGoal(new ctx.goals.GoalFollow(enemy, 2), true)
      await ctx.sleep(150)
    }
  } finally {
    bot.pathfinder.setGoal(null)
    bot.removeListener('entityDead', died)
    Object.assign(ctx.movements, usual)
  }
}

module.exports = { PEARLS, fetchPearls, pearls }
