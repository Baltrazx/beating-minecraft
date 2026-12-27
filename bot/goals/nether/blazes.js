// Watching blazes: where they are, who is about to shoot, and when there is a pause.
const { Vec3 } = require('vec3')
const { visible } = require('../../skills/fighting/combat')

const blazes = (ctx, range) => Object.values(ctx.bot.entities)
  .filter((e) => e.name === 'blaze' && e.position.distanceTo(ctx.bot.entity.position) < range)

// A blaze burns while it charges and shoots (three fireballs), then it pauses.
const charging = (blaze) => ((blaze.metadata?.[16] || 0) & 1) === 1
const fireball = (ctx) => Object.values(ctx.bot.entities)
  .some((e) => e.name === 'small_fireball' && e.position.distanceTo(ctx.bot.entity.position) < 8)
const exposed = (ctx) => blazes(ctx, 24).some((blaze) => visible(ctx.bot, blaze))

// Between two volleys: nothing in the air, and no blaze in sight that will shoot before a meal is
// down (the first ball comes three seconds after it catches fire, eating takes 1.6). Every blaze
// is timed, also those behind a wall, so that one stepping out is not taken for a fresh one.
const MEAL_SAFE = 1200
function lull (ctx) {
  const late = blazes(ctx, 24).filter((e) => burning(ctx, e) >= MEAL_SAFE)
  return !fireball(ctx) && !late.some((e) => visible(ctx.bot, e))
}

const nearestBlaze = (ctx, range) => blazes(ctx, range)
  .sort((a, b) => a.position.distanceTo(ctx.bot.entity.position) - b.position.distanceTo(ctx.bot.entity.position))[0]

// How long it has been burning: three fireballs come at the end of three seconds, then a pause.
function burning (ctx, blaze) {
  const since = ctx.charging || (ctx.charging = new Map())
  if (!charging(blaze)) return since.delete(blaze.id) && 0
  if (!since.has(blaze.id)) since.set(blaze.id, Date.now())
  return Date.now() - since.get(blaze.id)
}

// from the eye to the nearest point of the blaze's body
function reachTo (bot, blaze) {
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
  const p = blaze.position
  return eye.distanceTo(new Vec3(clamp(eye.x, p.x - 0.3, p.x + 0.3), clamp(eye.y, p.y, p.y + 1.8), clamp(eye.z, p.z - 0.3, p.z + 0.3)))
}

module.exports = { blazes, nearestBlaze, charging, burning, exposed, lull, reachTo }
