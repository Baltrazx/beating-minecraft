// Moving about by hand at the place where the portal is cast.
const { goto, near } = require('../../skills/moving/move')
const { dig } = require('../../skills/gathering/dig')
const { rethrowAbort } = require('../overworld')
const { HORIZONTAL } = require('./cells')
const { planStep, takeStep } = require('./march')

// The server refuses a block where any part of us is: sneak off that cell first.
async function stepOff (ctx, pos) {
  const { bot } = ctx
  const overlaps = () => {
    const me = bot.entity.position
    return Math.abs(me.x - pos.x - 0.5) < 0.8 && Math.abs(me.z - pos.z - 0.5) < 0.8 && me.y < pos.y + 1 && me.y + 1.8 > pos.y
  }
  if (!overlaps()) return
  bot.pathfinder.setGoal(null)
  bot.setControlState('sneak', true)
  try {
    for (let i = 0; i < 20 && overlaps(); i++) {
      const me = bot.entity.position
      const dx = me.x - pos.x - 0.5
      const dz = me.z - pos.z - 0.5
      const length = Math.hypot(dx, dz) || 1
      await bot.lookAt(me.offset(dx / length || 1, 1.6, dz / length), true)
      bot.setControlState('forward', true)
      await ctx.sleep(100)
    }
  } finally {
    bot.setControlState('forward', false)
    bot.setControlState('sneak', false)
  }
}

// Walking during the cast must not dig into what is being built.
async function careful (ctx, site, fn) {
  const { movements } = ctx
  const inSite = () => {
    const [x, y, z] = site.base
    return { type: 'box', min: [x - 3, y - 2, z - 3], max: [x + 3, y + 5, z + 3], cost: 100 }
  }
  // at a lake one step too far is the end: rather no rim of lava underfoot
  const rim = () => ({ type: 'lavaRim', cost: 20 })
  movements.areas.push(rim, inSite)
  try {
    return await fn()
  } finally {
    movements.areas.splice(movements.areas.indexOf(rim), 2)
  }
}

// onto the step in front of the frame, to the very middle of it
async function toStep (ctx, site) {
  const { bot } = ctx
  const target = site.point(1, 1, 2.5)
  const away = () => Math.hypot(target.x - bot.entity.position.x, target.z - bot.entity.position.z)
  if (away() > 0.6 || Math.abs(bot.entity.position.y - target.y) > 0.1) {
    const c = site.cell(away() > 0.6 && bot.entity.position.distanceTo(site.point(0.5, 1, 2.5)) < bot.entity.position.distanceTo(site.point(1.5, 1, 2.5)) ? 0 : 1, 1, 2)
    // no path does not matter much: the last bit is walked by hand
    await goto(ctx, new ctx.goals.GoalBlock(c.x, c.y, c.z), { timeout: 15000 }).catch(rethrowAbort(ctx))
    if (Math.abs(bot.entity.position.y - target.y) > 0.1 || away() > 1.2) await inch(ctx, c, 0.8)
  }
  bot.setControlState('sneak', true)
  try {
    for (let i = 0; i < 20 && away() > 0.2; i++) {
      await bot.lookAt(target.offset(0, 1.62, 0), true)
      bot.setControlState('forward', true)
      await ctx.sleep(50)
      bot.setControlState('forward', false)
      await ctx.sleep(100)
    }
  } finally {
    bot.setControlState('forward', false)
    bot.setControlState('sneak', false)
  }
  // a bucket emptied from anywhere else puts the lava at our own feet
  if (away() > 0.6 || Math.abs(bot.entity.position.y - target.y) > 0.6) throw new Error(`Cannot stand on the step (me ${bot.entity.position.floored()}, step ${target.floored()})`)
}

// The last few blocks by hand, one step at a time: inside rock or beside lava the pathfinder
// searches until it times out, although the way is only a few blocks of digging.
async function inch (ctx, target, range, seconds = 25) {
  const { bot } = ctx
  const goal = target.offset(0.5, 0, 0.5)
  const deadline = Date.now() + seconds * 1000
  const seen = new Set()
  bot.pathfinder.setGoal(null)
  while (bot.entity.position.distanceTo(goal) > range && Date.now() < deadline) {
    await ctx.checkpoint()
    const here = bot.entity.position.offset(0, 0.3, 0).floored()
    seen.add(`${here}`)
    const steps = HORIZONTAL.flatMap((dir) => [0, 1, -1].map((dy) => planStep(ctx, here, dir, dy)))
      .filter((step) => step && !seen.has(`${step.next}`))
    const cost = (step) => step.next.distanceTo(target) + step.dig.length * 0.2 + (step.build ? 0.5 : 0)
    const step = steps.sort((a, b) => cost(a) - cost(b))[0]
    if (!step) break
    try {
      await takeStep(ctx, step)
    } catch (err) {
      rethrowAbort(ctx)(err)
      seen.add(`${step.next}`)
    }
  }
  return bot.entity.position.distanceTo(goal) <= range
}

async function clearCell (ctx, pos) {
  const { bot } = ctx
  for (let tries = 0; tries < 5 && bot.blockAt(pos).boundingBox === 'block'; tries++) {
    if (pos.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.6, 0)) > 4.5) {
      if (!await inch(ctx, pos, 3.5)) await goto(ctx, new ctx.goals.GoalLookAtBlock(pos, bot.world, { reach: 4 }), { timeout: 15000 }).catch(rethrowAbort(ctx))
    }
    if (!bot.canDigBlock(bot.blockAt(pos)) && !await inch(ctx, pos, 2.5)) await near(ctx, pos, 2, { timeout: 15000 })
    await dig(ctx, bot.blockAt(pos))
    await ctx.sleep(250)
  }
}

module.exports = { stepOff, careful, inch, toStep, clearCell }
