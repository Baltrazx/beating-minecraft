// Out of the line of fire: shield, meals between volleys, walls around the bot.
const { Vec3 } = require('vec3')
const { tryGoto, NEIGHBOURS } = require('../../skills/moving/move')
const { dig } = require('../../skills/gathering/dig')
const { FILLER, equip } = require('../../skills/crafting/inventory')
const { center } = require('../../skills/building/shelter')
const { weapon, visible, atThroat, crowded } = require('../../skills/fighting/combat')
const { FOODS } = require('../../skills/surviving/reflexes')
const { rethrowAbort, foodCount } = require('../overworld')
const { HORIZONTAL, UP, solid, plug } = require('./cells')
const { shield, duel } = require('./duel')
const { blazes, nearestBlaze, charging, exposed, lull } = require('./blazes')

const URGENT = 8 // eat now, cover or not

// Two blocks down with a lid: a few seconds, and no fireball reaches us.
async function digIn (ctx) {
  const { bot } = ctx
  await center(ctx)
  const top = bot.entity.position.floored()
  const hole = [top.offset(0, -1, 0), top.offset(0, -2, 0)]
  const safe = solid(ctx, top.offset(0, -3, 0)) && hole.every((p) => solid(ctx, p) && bot.canDigBlock(bot.blockAt(p)) &&
    NEIGHBOURS.every((n) => bot.blockAt(p.plus(n))?.name !== 'lava'))
  if (!safe) return false
  for (const p of hole) {
    await dig(ctx, bot.blockAt(p))
    for (let i = 0; i < 20 && bot.entity.position.y > p.y + 0.1; i++) await ctx.sleep(50)
  }
  for (const p of hole) for (const side of HORIZONTAL) await plug(ctx, p.plus(side))
  // the lid needs something to hang on
  if (!HORIZONTAL.some((side) => solid(ctx, top.plus(side)))) await plug(ctx, top.plus(HORIZONTAL[0]))
  await plug(ctx, top)
  return true
}

// One item from the hand, broken off the moment a volley is due.
async function meal (ctx) {
  const { bot } = ctx
  const name = bot.heldItem?.name
  const safe = () => bot.health <= URGENT || !exposed(ctx) || lull(ctx)
  if (!name || !safe()) throw new Error('Blazes in sight')
  if (bot.health > URGENT && !/golden_apple/.test(name) && crowded(bot)) throw new Error('Not eating with an enemy at hand')
  const before = ctx.count(name)
  shield(ctx, false)
  bot.activateItem()
  try {
    for (const until = Date.now() + 2500; Date.now() < until && ctx.count(name) >= before;) {
      await ctx.sleep(50)
      if (!safe()) throw new Error('Stopped eating: a volley is due')
    }
  } finally {
    bot.deactivateItem()
  }
}

// Shield towards whoever is about to shoot, failing that the nearest one in sight, also those we
// cannot reach.
async function guard (ctx) {
  const seen = blazes(ctx, 24).filter((e) => visible(ctx.bot, e))
    .sort((a, b) => a.position.distanceTo(ctx.bot.entity.position) - b.position.distanceTo(ctx.bot.entity.position))
  const blaze = seen.find((e) => charging(e)) || seen[0] || nearestBlaze(ctx, 32)
  if (blaze) await ctx.bot.lookAt(blaze.position.offset(0, 1, 0), true)
  shield(ctx, !!blaze)
}

// A wall on every side and a lid, built where we stand: no fireball gets in there. The side
// they come from is closed first.
async function boxIn (ctx) {
  const { bot } = ctx
  if (!bot.entity.onGround || bot.entity.isInLava || ctx.count(FILLER) < 12) return false
  await center(ctx)
  const here = bot.entity.position.offset(0, 0.2, 0).floored()
  const blaze = nearestBlaze(ctx, 32)
  const towards = blaze ? blaze.position.minus(bot.entity.position) : new Vec3(0, 0, 0)
  const sides = [...HORIZONTAL].sort((a, b) => towards.dot(b) - towards.dot(a))
  const walls = sides.flatMap((side) => [here.plus(side), here.plus(side).plus(UP)])
  for (const side of sides) {
    const cell = here.plus(side)
    if (!solid(ctx, cell) && !solid(ctx, cell.offset(0, -1, 0))) await plug(ctx, cell.offset(0, -1, 0))
    await plug(ctx, cell)
    await plug(ctx, cell.plus(UP))
    // building lowers the shield: up again between the walls, facing whoever shoots
    await guard(ctx)
  }
  const lid = here.offset(0, 2, 0)
  if (!solid(ctx, lid)) {
    await plug(ctx, here.plus(sides[0]).offset(0, 2, 0))
    await plug(ctx, lid)
  }
  return [...walls, lid].every((p) => solid(ctx, p))
}

// Get out of the line of fire, eat and heal: walled in where we stand, or else dug in, or back
// to the last quiet spot.
async function shelter (ctx, quiet) {
  const { bot } = ctx
  const fight = async () => {
    for (let foe = atThroat(bot); foe && weapon(ctx); foe = atThroat(bot)) {
      await ctx.checkpoint()
      await duel(ctx, foe, { lastHit: 0 })
    }
  }
  await fight()
  await emergency(ctx)
  if (bot.health >= 18) return
  ctx.think('Hurt, taking cover')
  bot.pathfinder.setGoal(null)
  shield(ctx, false)
  await ctx.sleep(150) // the pathfinder stops any digging when it lets go
  let covered = false
  // digging down must never take the spawner with it, it is where the rods come from
  const feet = bot.entity.position.floored()
  const overSpawner = [1, 2, 3, 4].some((n) => bot.blockAt(feet.offset(0, -n, 0))?.name === 'spawner')
  for (const cover of overSpawner ? [boxIn] : [boxIn, digIn]) {
    try {
      covered = await cover(ctx)
    } catch (err) {
      rethrowAbort(ctx)(err)
      ctx.log.warn(`Cover: ${err.message}`)
    }
    if (covered) break
  }
  if (!covered) {
    await tryGoto(ctx, new ctx.goals.GoalNear(quiet.x, quiet.y, quiet.z, 1), { timeout: 30000, interruptible: false })
    // still in the line of fire: two blocks of wall on that side
    const blaze = nearestBlaze(ctx, 16)
    if (blaze) {
      const here = bot.entity.position.floored()
      const towards = blaze.position.minus(bot.entity.position)
      const side = Math.abs(towards.x) > Math.abs(towards.z)
        ? new Vec3(Math.sign(towards.x), 0, 0)
        : new Vec3(0, 0, Math.sign(towards.z) || 1)
      await plug(ctx, here.plus(side))
      await plug(ctx, here.plus(side).plus(UP))
    }
  }
  // health only comes back slowly: stay until it is nearly full
  for (let i = 0; i < 90 && (bot.health < 18 || (bot.food <= 14 && foodCount(ctx))); i++) {
    if (!exposed(ctx)) shield(ctx, false) // in the open it stays up, meal() lowers it between volleys
    await fight() // one that got in under the cover
    await ctx.checkpoint() // eats
    if (!covered) await guard(ctx)
    await ctx.sleep(1000)
  }
  shield(ctx, false)
}

// One item in the middle of things: from the hand, then the sword back and the shield up.
async function bite (ctx, name) {
  const { bot } = ctx
  await equip(ctx, name)
  await meal(ctx).catch(rethrowAbort(ctx))
  const sword = weapon(ctx)
  if (sword) await bot.equip(sword, 'hand')
  await guard(ctx)
}

// Badly hurt: eat whatever else is going on, the golden apple first.
async function emergency (ctx) {
  const { bot } = ctx
  if (bot.health > URGENT) return false
  // a second apple while the first still works is wasted
  const apple = ctx.item('golden_apple') && Date.now() - (ctx.appleAt || 0) > 6000
  // meal upon meal would leave no time to hit back
  const meat = bot.food < 20 && Date.now() - (ctx.meatAt || 0) > 4000 && FOODS.find((n) => ctx.count(n))
  const name = apple ? 'golden_apple' : meat
  if (!name) return false
  if (apple) ctx.appleAt = Date.now()
  else ctx.meatAt = Date.now()
  ctx.think('Badly hurt, eating right away')
  await bite(ctx, name)
  return true
}

module.exports = { URGENT, guard, meal, bite, emergency, shelter }
