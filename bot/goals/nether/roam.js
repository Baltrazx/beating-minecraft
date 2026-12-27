const { Vec3 } = require('vec3')
const { tryGoto } = require('../../skills/moving/move')
const { flatTo } = require('./cells')
const { FLOOR, march } = require('./march')

// A long way in several attempts: a fight or a dead end must not give the whole trip up.
async function travel (ctx, pos, range, attempts = 8) {
  const nether = ctx.dimension() === 'nether'
  if (nether && ctx.bot.entity.position.distanceTo(pos) > 24) {
    // across the country as on the way out; our own steps only where that gets nowhere
    await roamTo(ctx, pos, () => false, 5 * 60000)
    if (flatTo(ctx.bot.entity.position, pos) > 48) await march(ctx, pos, { y: 70, range: 24, timeout: 10 * 60000 })
  }
  let still = 0
  for (let i = 0; i < attempts && ctx.bot.entity.position.distanceTo(pos) > range + 1; i++) {
    await ctx.checkpoint()
    const from = ctx.bot.entity.position.clone()
    await tryGoto(ctx, new ctx.goals.GoalNear(pos.x, pos.y, pos.z, range), { timeout: 120000 })
    // not a step twice in a row: the caller has to try something else
    still = ctx.bot.entity.position.distanceTo(from) < 2 ? still + 1 : 0
    if (still >= 2) break
  }
  // the height of it not reached: our own steps climb or dig down there
  if (nether && ctx.bot.entity.position.distanceTo(pos) > range + 1) {
    await march(ctx, pos, { y: pos.y, level: true, range: Math.max(range, 4), timeout: 3 * 60000 })
    if (ctx.bot.entity.position.distanceTo(pos) > range + 1) await tryGoto(ctx, new ctx.goals.GoalNear(pos.x, pos.y, pos.z, range), { timeout: 60000 })
  }
}

// Corners of a square spiral around the start. Fortresses are a few hundred blocks apart, so a
// straight line can pass them all; this leaves no gap wider than what we can see.
const SPACING = 160
function spiralCorner ([x, z], leg) {
  for (let i = 0; i <= leg; i++) {
    const length = (Math.floor(i / 2) + 1) * SPACING
    const [dx, dz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][i % 4]
    x += dx * length
    z += dz * length
  }
  return [x, z]
}

// A long way through the Nether over its own ground: the pathfinder in short hops, which walks
// where there is a floor and only builds across gaps; our own straight steps where it gets
// nowhere.
async function roamTo (ctx, goal, done, timeout = 3 * 60000) {
  const { movements } = ctx
  const deep = () => ({ type: 'floor', y: FLOOR, cost: 40 })
  movements.areas.push(deep)
  try {
    return await roam(ctx, goal, done, timeout)
  } finally {
    movements.areas.splice(movements.areas.indexOf(deep), 1)
  }
}

async function roam (ctx, goal, done, timeout) {
  const { bot } = ctx
  const deadline = Date.now() + timeout
  let failures = 0
  let walled = 0 // hops to do by our own steps before asking the pathfinder again
  while (flatTo(bot.entity.position, goal) > 24 && Date.now() < deadline && failures < 3) {
    await ctx.checkpoint()
    if (done()) return true
    const from = bot.entity.position.clone()
    const far = flatTo(from, goal)
    const hop = Math.min(32, far) / far
    const x = from.x + (goal.x - from.x) * hop
    const z = from.z + (goal.z - from.z) * hop
    let since = Date.now()
    const report = (how) => ctx.log.add('info', `Nether walk: ${how} ${flatTo(bot.entity.position, from).toFixed(0)} blocks in ${((Date.now() - since) / 1000).toFixed(0)}s`)
    // Ghasts are no reason to leave the path: their fireballs are hit back on the way (watchFireballs).
    if (walled > 0) walled--
    else {
      // Not getting anywhere for a while ends a leg. One that is merely long runs on: cut off
      // after a fixed time, it was followed by two hops of our own steps, at a quarter of the
      // speed. Ground covered counts, not ground gained: the way round a lake of lava starts off
      // sideways.
      let anchor = from
      let moved = Date.now()
      const watch = setInterval(() => {
        // laying a bridge is not being stuck
        if (bot.entity.position.distanceTo(anchor) > 4 || bot.pathfinder.isBuilding()) {
          anchor = bot.entity.position.clone()
          moved = Date.now()
        }
        if (Date.now() - moved <= 9000) return
        if (bot.pathfinder.goal) bot.pathfinder.report?.('nether walk gave up', 'no ground covered for 9 s')
        bot.pathfinder.setGoal(null)
      }, 200)
      let arrived
      try {
        arrived = await tryGoto(ctx, new ctx.goals.GoalNearXZ(x, z, 5), { timeout: 30000 })
      } finally {
        clearInterval(watch)
      }
      report(arrived ? 'path' : 'path gave up')
      // one that got a fair way is worth asking again
      if (!arrived && flatTo(bot.entity.position, from) < 16) walled = 2
    }
    if (flatTo(bot.entity.position, from) < 16) {
      since = Date.now()
      // between the lava sea and the roof: every hop from the last one's height would sink ever deeper
      const height = Math.min(70, Math.max(40, from.y))
      await march(ctx, new Vec3(x, height, z), { y: height, level: from.y < 36, floor: FLOOR, range: 5, done, timeout: 45000 })
      report('steps')
    }
    failures = flatTo(bot.entity.position, goal) > far - 8 ? failures + 1 : 0
  }
  return flatTo(bot.entity.position, goal) <= 24
}

module.exports = { roamTo, travel, spiralCorner }
