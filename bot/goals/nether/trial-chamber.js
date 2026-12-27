const { Vec3 } = require('vec3')
const { march } = require('./march')

// Trial chambers: a maze of corridors the pathfinder gets stuck in, with spawners in it. None of
// these blocks turns up anywhere else underground.
const CHAMBER = /^(trial_spawner|vault|tuff_bricks|chiseled_tuff_bricks|chiseled_tuff|polished_tuff|waxed_.*copper.*)$/

function chamber (ctx, maxDistance = 80) {
  const ids = Object.values(ctx.mcData.blocks).filter((b) => CHAMBER.test(b.name)).map((b) => b.id)
  const blocks = ctx.bot.findBlocks({ matching: ids, maxDistance, count: 3000 })
  const cells = new Set(blocks.map((p) => `${p.x >> 3},${p.y >> 3},${p.z >> 3}`))
  // is any of it within about `range` blocks
  const near = (p, range) => {
    const r = Math.ceil(range / 8)
    for (let x = -r; x <= r; x++) {
      for (let y = -r; y <= r; y++) {
        for (let z = -r; z <= r; z++) {
          if (cells.has(`${(Math.floor(p.x) >> 3) + x},${(Math.floor(p.y) >> 3) + y},${(Math.floor(p.z) >> 3) + z}`)) return true
        }
      }
    }
    return false
  }
  // does the straight way from here lead through it
  const between = (from, to) => {
    const length = from.distanceTo(to)
    for (let d = 16; d < length; d += 6) {
      if (near(from.plus(to.minus(from).scaled(d / length)), 8)) return true
    }
    return false
  }
  return { blocks, near, between }
}

const insideChamber = (ctx) => {
  const me = ctx.bot.entity.position
  return chamber(ctx, 16).blocks.filter((p) => p.distanceTo(me) < 10).length > 20
}

// Out with stairs of our own, away from the bulk of it. Walking the same path again gets nowhere.
async function leaveChamber (ctx) {
  const me = ctx.bot.entity.position.clone()
  const blocks = chamber(ctx).blocks
  const middle = blocks.reduce((sum, p) => sum.plus(p), new Vec3(0, 0, 0)).scaled(1 / (blocks.length || 1))
  const angle = Math.atan2(me.z - middle.z, me.x - middle.x)
  ctx.log.warn(`Trial chamber at ${me.floored()}, digging my way out`)
  // another direction if one is closed off by water or lava
  for (const turn of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
    const to = me.offset(Math.cos(angle + turn) * 56, 0, Math.sin(angle + turn) * 56)
    await march(ctx, to, { y: me.y, range: 8, timeout: 2 * 60000, done: () => !insideChamber(ctx), think: 'Getting out of the trial chamber' })
    if (!insideChamber(ctx)) return true
  }
  return false
}

module.exports = { chamber, insideChamber, leaveChamber }
