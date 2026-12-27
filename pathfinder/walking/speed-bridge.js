// Bridging in a straight line without sneaking all the way, the players' "shift" or "ninja" bridge:
// walk backwards and to one side with the camera turned 45 degrees, which runs straight along the
// bridge and looks down at the face the next block goes against; sneak only at the end of the
// block, place, let go again.
//
// It stands at the very edge, so a push of a quarter block takes it off, where the sneaking bridge,
// standing further back, holds. That is why it is used only where a fall costs nothing, unless
// movements.speedBridge is 'always'.
//
// One rule keeps it from falling: sneak is let go only for a tick after which the bot, with every
// key released, still comes to rest on blocks the server has confirmed. A server that is slow to
// confirm, a correction, a shove or a goal taken away then find it either on a block or sneaking.
const { Vec3 } = require('vec3')
const { PlayerState } = require('prismarine-physics')
const { F } = require('../world/blocks')

// How far the middle may come to rest beyond the block. The feet hold to 0.3; what is left over is
// for the server or a mob pushing the bot on.
const MARGIN = 0.12 // over a deep drop or anything that hurts
const LOOSE = 0.24 // where a fall costs nothing
const VISIBLE = 0.04 // beyond the block's face by this, the eye sees it
const ASIDE = 0.1 // drift off the line that is steered against
const RESEND = 12 // ticks without the block before it is placed again
const PATIENCE = 60 // ticks without the block before the walk is given up
const COAST = 8 // ticks a released bot is watched for

// Which way the bridge runs from this step, null if there is no run to speed along.
function direction (path, index) {
  const step = path[index]
  const next = path[index + 1]
  if (step?.move !== 'bridge' || next?.move !== 'bridge' || !step.place || !next.place) return null
  const dx = next.place[0] - step.place[0]
  const dz = next.place[2] - step.place[2]
  return Math.abs(dx) + Math.abs(dz) === 1 && next.place[1] === step.place[1] ? { dx, dz } : null
}

// Would falling off beside the cell the next block goes in do no harm?
function shallow (world, x, y, z) {
  for (let down = 1; down <= 3; down++) {
    const f = world.f(x, y - down, z)
    if (f & (F.LAVA | F.HARM | F.HOT)) return false
    if (f & (F.SOLID | F.WATER)) return true
  }
  return false
}

// Would the bot, after one more tick with these keys and then none at all, still be on the floor?
function rests (bot, controls, yaw, floor, over, margin) {
  const state = new PlayerState(bot, { ...controls })
  state.yaw = yaw
  const world = { getBlock: (pos) => bot.blockAt(pos, false) }
  for (let tick = 0; tick <= COAST; tick++) {
    if (tick === 1) state.control = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }
    bot.physics.simulatePlayer(state, world)
    if (!state.onGround || Math.abs(state.pos.y - floor) > 0.01 || over(state.pos) > margin) return false
  }
  return true
}

// One tick of it. Returns false where the ordinary, sneaking bridge has to do the work.
function speedBridge (executor, step) {
  const { bot } = executor
  const { entity } = bot
  const p = entity.position
  let run = executor.speed
  const fresh = !run
  if (fresh) {
    const way = direction(executor.path, executor.index)
    if (!way) return false
    run = { ...way, since: 0, sent: -RESEND, aimed: false, last: p.clone(), cell: '' }
  }
  const { dx, dz } = run
  if (step.move !== 'bridge' || !step.place || executor.tick_ < executor.steadyUntil) return stop(executor)
  const [x, y, z] = step.place
  // the block the next one goes against, and where the bot is from its middle
  const bx = x - dx
  const bz = z - dz
  const along = (q) => (q.x - bx - 0.5) * dx + (q.z - bz - 0.5) * dz
  const aside = (p.x - bx - 0.5) * dz - (p.z - bz - 0.5) * dx
  const over = along(p) - 0.5 // beyond the face the block goes against
  const world = executor.world()
  const under = world.state(bx, y, bz)
  const flags = under < 0 ? 0 : world.table.flags(under)
  // level on a whole block, on the line, not in the air
  if (!(flags & F.FULL) || flags & F.NOPLACE || Math.abs(p.y - y - 1) > 0.01 || !entity.onGround || entity.isInWater ||
    Math.abs(aside) > (fresh ? 0.2 : 0.3) || over > 0.31 || over < -4) return stop(executor)
  const allowed = process.env.PATHFINDER_SPEEDBRIDGE || executor.host.movements().speedBridge
  const harmless = shallow(world, x, y, z)
  if (allowed === false || (!harmless && allowed !== 'always')) return stop(executor)

  const wanted = executor.host.movements().scafoldingBlocks
  if (!bot.heldItem || !wanted.includes(bot.heldItem.type)) {
    executor.run('place', () => executor.holdScaffold())
    return true
  }
  executor.speed = run

  const cell = `${x},${y},${z}`
  if (run.cell !== cell) Object.assign(run, { cell, since: 0, sent: -RESEND, aimed: false })
  if (world.f(x, y, z) & F.SOLID) { // confirmed: on to the next
    executor.placed.set(cell, Date.now())
    executor.advance()
    const next = executor.path[executor.index]
    if (next?.move === 'bridge' && next.place && next.place[0] === x + dx && next.place[1] === y && next.place[2] === z + dz) return speedBridge(executor, next)
    return stop(executor)
  }
  if (++run.since > PATIENCE) {
    stop(executor)
    executor.host.replan('stuck', step)
    return true
  }

  // back and to the right runs along the bridge; dropping one of the two steers back onto the line
  const yaw = Math.atan2(dx, dz) - Math.PI / 4
  const keys = { forward: false, back: aside > -ASIDE, right: aside < ASIDE, left: false, jump: false, sprint: false, sneak: false }
  const beyond = (q) => along(q) - 0.5
  const margin = harmless ? LOOSE : MARGIN
  const free = rests(bot, keys, yaw, y + 1, beyond, margin)
  keys.sneak = !free
  // and no further out under sneak either, which would stop only at the very edge; but far enough
  // to see the face
  if (keys.sneak && over > VISIBLE && !rests(bot, keys, yaw, y + 1, beyond, margin)) keys.back = keys.right = false
  // sneaking holds it at the edge but leaves the speed in it, which would carry it over once let go
  if (keys.sneak && p.distanceTo(run.last) < 0.004) entity.velocity.x = entity.velocity.z = 0
  run.last = p.clone()

  // look at the face the block goes against, where the ray along this yaw meets it
  const out = Math.max(over, VISIBLE)
  const eye = keys.sneak ? 1.27 : 1.62
  bot.look(yaw, -Math.atan2(eye + 0.5, out * Math.SQRT2), true)
  executor.set(keys)

  // placed only once the server has had a tick's position and look that see the face
  if (run.aimed && over > VISIBLE && executor.tick_ - run.sent >= RESEND) {
    run.sent = executor.tick_
    const delta = new Vec3(0.5 + dx * 0.5, 0.5, 0.5 + dz * 0.5)
    // the point along the face that the look meets
    if (dx) delta.z = Math.min(0.95, Math.max(0.05, p.z + dx * out - bz))
    else delta.x = Math.min(0.95, Math.max(0.05, p.x - dz * out - bx))
    bot._genericPlace(bot.blockAt(new Vec3(bx, y, bz)), new Vec3(dx, 0, dz), { forceLook: 'ignore', swingArm: 'right', delta })
      .catch((err) => console.error(`speed bridge: ${err.message}`))
  }
  run.aimed = over > VISIBLE
  return true
}

function stop (executor) {
  executor.speed = null
  return false
}

module.exports = { speedBridge, rests, direction, shallow, MARGIN, LOOSE }
