const { FILLER } = require('../../skills/crafting/inventory')
const { center } = require('../../skills/building/shelter')
const { HORIZONTAL, solid, plug } = require('./cells')
const { angry, strike } = require('./duel')

// Endermen are three blocks tall: under a roof at head height they cannot get to us, while the
// sword still reaches the legs of one standing at its edge.
const ROOF = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]

const roofed = (ctx) => {
  const c = ctx.bot.entity.position.offset(0, 0.2, 0).floored()
  return ROOF.every(([x, z]) => solid(ctx, c.offset(x, 2, z)))
}

async function roofOver (ctx) {
  const { bot } = ctx
  if (roofed(ctx)) return true
  if (!bot.entity.onGround || ctx.count(FILLER) < 12) return false
  await center(ctx)
  const c = bot.entity.position.offset(0, 0.2, 0).floored()
  // the pillar that carries it goes where nobody stands
  const taken = (p) => Object.values(bot.entities).some((e) => e.name === 'enderman' &&
    Math.abs(e.position.x - p.x - 0.5) < 0.8 && Math.abs(e.position.z - p.z - 0.5) < 0.8)
  const side = HORIZONTAL.find((s) => !taken(c.plus(s)) && solid(ctx, c.plus(s).offset(0, -1, 0)))
  if (!side) return false
  for (let y = 0; y <= 2; y++) await plug(ctx, c.plus(side).offset(0, y, 0))
  for (const [x, z] of ROOF) await plug(ctx, c.offset(x, 2, z))
  return roofed(ctx)
}

// is there a free line to its eyes
function seesEyes (bot, e) {
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const to = e.position.offset(0, 2.55, 0)
  const dir = to.minus(eye)
  const length = dir.norm()
  return !bot.world.raycast(eye, dir.scaled(1 / length), length, (b) => b.boundingBox === 'block')
}

// Stay under the roof until nobody is angry any more and the wounds have closed.
async function underRoof (ctx, state) {
  const { bot } = ctx
  const deadline = Date.now() + 40000
  let calm = Date.now()
  let close = Date.now() // when one last stood at the edge
  while (Date.now() < deadline && Date.now() - close < 12000) {
    const angryOnes = Object.values(bot.entities).filter((e) => e.name === 'enderman' && angry(e) &&
      e.position.distanceTo(bot.entity.position) < 12)
    if (angryOnes.some((e) => e.position.distanceTo(bot.entity.position) < 4)) close = Date.now()
    if (angryOnes.length) calm = Date.now()
    else if (Date.now() - calm > 3000 && bot.health >= 16) return
    // eating only with nobody at the edge: it costs the sword its swing
    if (!angryOnes.some((e) => e.position.distanceTo(bot.entity.position) < 4)) await ctx.checkpoint()
    if (ctx.aborted) throw new ctx.Abort(ctx.aborted)
    await strike(ctx, state)
    await ctx.sleep(50)
  }
  // angry but never arriving (another level, something in the way): forget them for a while
  for (const e of Object.values(bot.entities)) {
    if (e.name !== 'enderman' || !angry(e) || e.position.distanceTo(bot.entity.position) < 4) continue
    ctx.blacklist.add(e.id)
    setTimeout(() => ctx.blacklist.delete(e.id), 30000)
  }
}

module.exports = { roofed, roofOver, seesEyes, underRoof }
