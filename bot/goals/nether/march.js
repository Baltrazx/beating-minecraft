const { Vec3 } = require('vec3')
const { tryGoto } = require('../../skills/moving/move')
const { dig } = require('../../skills/gathering/dig')
const { placeAt } = require('../../skills/building/build')
const { FILLER } = require('../../skills/crafting/inventory')
const { HOSTILE } = require('../../skills/fighting/combat')
const { rethrowAbort } = require('../overworld')
const { HORIZONTAL, UP, solid, filler, flatTo } = require('./cells')
const { batting } = require('./batting')
const { nearestBlaze } = require('./blazes')
const { shelter } = require('./cover')

// The lava sea reaches up to 31, and the rock below it is full of pockets: stay above.
const FLOOR = 34

// The pathfinder needs seconds per path in the Nether and gets nowhere across lava and caverns.
// Long ways are therefore walked one block at a time: straight towards the goal, through the
// netherrack or over a floor of our own, never next to lava that digging would let in.
const AROUND = [...HORIZONTAL, UP, new Vec3(0, -1, 0)]

function planStep (ctx, here, dir, dy, floorY) {
  const { bot } = ctx
  const next = here.plus(dir).offset(0, dy, 0)
  if (dy < 0 && next.y < floorY) return null
  const cells = [next.offset(0, 1, 0), next]
  if (dy > 0) cells.push(here.offset(0, 2, 0))
  if (dy < 0) cells.push(next.offset(0, 2, 0))
  const dig = []
  for (const cell of cells) {
    const block = bot.blockAt(cell)
    if (!block || /lava|water|fire|bedrock|spawner|vault|chest|portal/.test(block.name)) return null
    if (block.boundingBox !== 'block') continue
    // opening this would let the lava in
    if (AROUND.some((n) => /lava|water/.test(bot.blockAt(cell.plus(n))?.name))) return null
    // nor under gravel: it comes down on our head
    if (/^(gravel|sand|red_sand)$/.test(bot.blockAt(cell.offset(0, 1, 0))?.name)) return null
    dig.push(cell)
  }
  if (HORIZONTAL.some((n) => bot.blockAt(next.plus(n))?.name === 'lava')) return null
  const floor = bot.blockAt(next.offset(0, -1, 0))
  if (!floor) return null
  const build = floor.boundingBox !== 'block'
  // A floor can only be laid level, against the one we stand on. A step up can be built where
  // there is something under it.
  const against = dy === 0 ? solid(ctx, here.offset(0, -1, 0)) : dy > 0 && solid(ctx, next.offset(0, -2, 0))
  if (build && (!against || !filler(ctx))) return null
  return { next, dig, build, dir, dy }
}

async function takeStep (ctx, step) {
  const { bot } = ctx
  for (const cell of step.dig) {
    // gravel comes down after what was dug
    for (let i = 0; i < 8 && bot.blockAt(cell).boundingBox === 'block'; i++) {
      await dig(ctx, bot.blockAt(cell))
      await ctx.sleep(50)
    }
  }
  const floor = step.next.offset(0, -1, 0)
  if (step.build && !solid(ctx, floor)) {
    bot.setControlState('sneak', true)
    await placeAt(ctx, filler(ctx).name, floor)
    await ctx.sleep(100)
    if (!solid(ctx, floor)) throw new Error('Floor was not built')
  }
  const mid = step.next.offset(0.5, 0, 0.5)
  // sneaking keeps us from walking over an edge, which is wanted on the way down
  const drop = HORIZONTAL.some((side) => !solid(ctx, floor.plus(side)) && !solid(ctx, floor.plus(side).offset(0, -1, 0)))
  // never upright on a bridge of our own
  const careful = (step.build && step.dy >= 0) || (step.dy === 0 && drop) || bot.blockAt(floor).name === 'magma_block'
  let there = false
  try {
    for (let i = 0; i < 40 && !there; i++) {
      if (ctx.emergency) throw new Error('Emergency')
      const me = bot.entity.position
      there = Math.hypot(mid.x - me.x, mid.z - me.z) < 0.45 && Math.abs(me.y - mid.y) < 0.6 && bot.entity.onGround
      if (there) break
      await bot.lookAt(new Vec3(mid.x, me.y + 1.6, mid.z), true)
      bot.setControlState('sneak', careful)
      // going down, the edge behind still holds us until we are fully over the new cell
      bot.setControlState('forward', Math.hypot(mid.x - me.x, mid.z - me.z) > 0.15 || (step.dy < 0 && me.y > mid.y + 0.5))
      bot.setControlState('jump', step.dy > 0 && me.y < mid.y - 0.1)
      await ctx.sleep(50)
    }
  } finally {
    bot.setControlState('forward', false)
    bot.setControlState('jump', false)
    bot.setControlState('sneak', false)
  }
  if (!there) throw new Error(`Step failed ${step.next} at ${bot.entity.position} on ${bot.entity.onGround} vel ${bot.entity.velocity}`)
}

// Building material from arm's length, without a step: wandering off after it from a bridge or a
// fortress walkway ends in a fall. Drops this close are picked up by themselves.
async function gather (ctx, here) {
  const { bot, mcData } = ctx
  const eye = bot.entity.position.offset(0, 1.6, 0)
  const found = bot.findBlocks({ matching: mcData.blocksByName.netherrack.id, maxDistance: 3, count: 40 })
    .filter((p) => !(p.x === here.x && p.z === here.z) && p.y >= here.y && p.offset(0.5, 0.5, 0.5).distanceTo(eye) < 4 &&
      !AROUND.some((n) => bot.blockAt(p.plus(n))?.name === 'lava'))
    .sort((a, b) => a.distanceTo(here) - b.distanceTo(here))
  for (const p of found.slice(0, 8)) {
    await dig(ctx, bot.blockAt(p)).catch(rethrowAbort(ctx))
  }
}

// Returns true once within `range` of the target or `done()` says so, false when it gets nowhere.
// The range is measured on the map; with `level` the height has to be reached too.
// in the Nether never under the lava sea
async function marching (ctx, target, { y = 70, range = 4, done, level, floor = ctx.dimension() === 'nether' ? FLOOR : -64, timeout = 5 * 60000, think } = {}) {
  const { bot } = ctx
  const deadline = Date.now() + timeout
  const visits = new Map()
  const bad = new Set()
  let last = null
  let best = Infinity
  let bestAt = Date.now()
  let looked = 0
  // Fighting those who shoot from a bridge ends in the lava: walk on, they do little harm
  // through armour.
  const ignored = ['blaze', 'skeleton'].filter((name) => HOSTILE.delete(name))
  try {
    while (Date.now() < deadline) {
      await ctx.checkpoint()
      const me = bot.entity.position
      const flat = flatTo(me, target)
      const climb = level ? Math.abs(me.y - y) : 0
      if (flat <= range && climb <= 6) return true
      const far = flat + climb
      // right above or below it, the height counts for more than the map
      const slope = level && climb > flat ? 1.5 : 0.4
      if (done && Date.now() - looked > 3000) {
        looked = Date.now()
        if (done()) return true
      }
      if (far < best - 4) {
        best = far
        bestAt = Date.now()
      } else if (Date.now() - bestAt > 60000) return false
      if (think) ctx.think(think)
      bot.pathfinder.setGoal(null)
      const here = me.offset(0, 0.3, 0).floored()
      // walking on only helps while there is health left for the way
      if (bot.health < 12 && nearestBlaze(ctx, 32)) {
        await shelter(ctx, here)
        bestAt = Date.now()
        continue
      }
      if (ctx.count(FILLER) < 8) await gather(ctx, here)
      visits.set(`${here}`, (visits.get(`${here}`) || 0) + 1)
      const steps = []
      for (const dir of HORIZONTAL) {
        for (const dy of [0, 1, -1]) {
          const step = planStep(ctx, here, dir, dy, floor)
          if (!step || bad.has(`${step.next}`)) continue
          step.cost = flatTo(step.next.offset(0.5, 0, 0.5), target) + Math.abs(step.next.y - y) * slope +
            (visits.get(`${step.next}`) || 0) * 5 + step.dig.length * 0.3 + (step.build ? 0.6 : 0) +
            (last && dir.plus(last).norm() === 0 ? 1.5 : 0)
          steps.push(step)
        }
      }
      steps.sort((a, b) => a.cost - b.cost)
      const step = steps[0]
      try {
        // boxed in by lava, or in mid-air: let the pathfinder find a way off this spot
        if (!step) {
          bad.clear()
          await tryGoto(ctx, new ctx.goals.GoalNearXZ(me.x + Math.random() * 16 - 8, me.z + Math.random() * 16 - 8, 2), { timeout: 15000 })
          continue
        }
        await takeStep(ctx, step)
        last = step.dir
      } catch (err) {
        rethrowAbort(ctx)(err)
        if (step && !ctx.emergency && !err.message.includes('threat')) bad.add(`${step.next}`)
        await ctx.sleep(200)
      }
    }
    return false
  } finally {
    for (const name of ignored) HOSTILE.add(name)
  }
}

// A walk or bridge of its own, so it bats fireballs also when no batted stage called it.
const march = batting(marching)

module.exports = { FLOOR, planStep, takeStep, march }
