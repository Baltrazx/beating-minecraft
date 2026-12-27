// Whether to jump now: both ways of going on are played through with the game's own physics
// (keep running, or jump and then keep running), and the jump is taken when it gets further
// along the path without ever leaving safe ground. That covers straight runs, bends, steps up
// and down, low ceilings and ice by one rule: whatever the physics says is faster.
const { PlayerState } = require('prismarine-physics')
const { F } = require('../world/blocks')
const { floor } = require('./straight-line')

const HORIZON = 17 // ticks: one jump and the first strides after it
const TAKEOFF = 24 // ticks looked at for a step: over it and into what comes after
const ASIDE = 0.45 // how far the middle of the body may stray from the path
const AHEAD = 12 // steps looked at
const AROUND = [-0.8, 0, 0.8] // this far to each side there has to be harmless ground

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

// the steps that can be run over, as a line with the distance along it
function line (position, path, index) {
  const points = [{ x: position.x, y: position.y, z: position.z, at: 0 }]
  let open = false // the line was cut off, the path goes on
  for (let i = index; i < path.length; i++) {
    const s = path[i]
    if (s.breaks || s.place || s.open || s.drop || s.water || s.climb || s.move === 'parkour' || s.move === 'bridge' || s.narrow === 2 || s.edge === 2) break
    const last = points[points.length - 1]
    const q = { x: s.x + 0.5, y: s.h, z: s.z + 0.5 }
    q.at = last.at + flat(last, q)
    points.push(q)
    if (points.length > AHEAD) {
      open = i + 1 < path.length
      break
    }
  }
  return { points, open }
}

// the nearest place on the line, from segment `from` on
function along ({ points }, p, from) {
  let best = null
  for (let i = from; i < Math.min(points.length - 1, from + 3); i++) {
    const a = points[i]
    const b = points[i + 1]
    const dx = b.x - a.x
    const dz = b.z - a.z
    const length = dx * dx + dz * dz || 1
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / length))
    const aside = Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z)
    if (!best || aside <= best.aside) best = { aside, segment: i, at: a.at + t * (b.at - a.at), low: Math.min(a.y, b.y), high: Math.max(a.y, b.y), dx, dz }
  }
  return best
}

// harmless ground under and around: nothing to burn on, no fall that would hurt
function safe (world, p, low, known) {
  const y = Math.floor(low + 0.2)
  for (const ox of AROUND) {
    for (const oz of AROUND) {
      const x = Math.floor(p.x + ox)
      const z = Math.floor(p.z + oz)
      const key = `${x},${y},${z}`
      let ok = known.get(key)
      if (ok === undefined) known.set(key, ok = holds(world, x, y, z))
      if (!ok) return false
    }
  }
  return true
}

function holds (world, x, y, z) {
  // at the feet and above: nothing that hurts to brush against
  for (let dy = 0; dy <= 1; dy++) {
    const f = world.f(x, y + dy, z)
    if (f < 0 || f & (F.LAVA | F.HARM)) return false
  }
  for (let dy = 0; dy >= -3; dy--) {
    const f = world.f(x, y + dy, z)
    if (f < 0 || f & (F.LAVA | F.HARM | F.HOT)) return false
    if (f & (F.SOLID | F.WATER)) return true
  }
  return false
}

let stalled = 0 // dead stops in the way played last

// One way of going on, played through. Returns how good it is, or null if it must not be taken.
function play (bot, world, blocks, way, jumpNow, known, boost = true, horizon = HORIZON) {
  const controls = { forward: true, back: false, left: false, right: false, jump: jumpNow, sprint: boost, sneak: false }
  const state = new PlayerState(bot, controls)
  state.jumpTicks = 0
  const { points, open } = way
  let target = 1
  let segment = 0
  let found = null
  let moved = 0
  let stalls = 0
  for (let tick = 0; tick < horizon; tick++) {
    while (target < points.length - 1 && flat(state.pos, points[target]) < 0.6) target++
    const goal = points[target]
    if (flat(state.pos, goal) > 0.1) state.yaw = Math.atan2(state.pos.x - goal.x, state.pos.z - goal.z)
    if (tick > 0) {
      controls.sprint = true
      controls.jump = state.onGround && stepAhead(world, state, goal)
    }
    const x = state.pos.x
    const z = state.pos.z
    bot.physics.simulatePlayer(state, blocks)
    const now = Math.hypot(state.pos.x - x, state.pos.z - z)
    if (moved > 0.2 && now < 0.1) stalls++
    moved = now
    if (state.isInLava || state.isInWater || state.isInWeb) return null
    found = along(way, state.pos, segment)
    segment = found.segment
    if (found.aside > ASIDE) return null
    if (state.pos.y < found.low - 0.9 || state.pos.y > found.high + 1.45) return null
    if (!safe(world, state.pos, found.low, known)) return null
  }
  const end = points[points.length - 1]
  // where the line ends something has to be done: not to be run past
  if (!open && found.at > end.at - 0.6) return null
  // what is still in the legs at the end counts, as far as it points the right way
  const length = Math.hypot(found.dx, found.dz) || 1
  const speed = (state.vel.x * found.dx + state.vel.z * found.dz) / length
  stalled = stalls
  return found.at + speed * 4
}

// is there a step right ahead that has to be jumped?
function stepAhead (world, state, goal) {
  const p = state.pos
  const distance = flat(p, goal)
  if (distance < 0.3) return false
  const ux = (goal.x - p.x) / distance
  const uz = (goal.z - p.z) / distance
  const lead = Math.min(distance, 0.3 + Math.max(0.2, Math.hypot(state.vel.x, state.vel.z) * 1.8) * 4.3)
  for (let d = 0.35; d <= lead + 0.001; d += 0.15) {
    const top = floor(world, Math.floor(p.x + ux * d), Math.floor(p.z + uz * d), p.y)
    if (top !== null && top > p.y + 0.6 && top <= p.y + 1.25) return true
  }
  return false
}

// what a jump has to gain in blocks to be worth the hunger it costs
const margin = (food) => food >= 18 ? 0.2 : food >= 14 ? 0.45 : 1.4

// the game's blocks for simulatePlayer, each looked up once
function cached (bot) {
  const cache = new Map()
  return {
    getBlock (pos) {
      const key = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`
      let block = cache.get(key)
      if (block === undefined) cache.set(key, block = bot.blockAt(pos, false))
      return block
    }
  }
}

// A step has to be jumped. How: with the push forward a sprint jump gives, without it, or one tick
// later. Taken too close with the push, the bot flies into the face of the step (or of the one
// after it) before it is high enough, and lands with nothing left of its run.
const PATIENCE = 0.15 // blocks that waiting has to be better by

function takeoff (bot, world, path, index) {
  const way = line(bot.entity.position, path, index)
  if (way.points.length < 2) return 'sprint'
  const blocks = cached(bot)
  const known = new Map()
  const score = (jumpNow, boost) => play(bot, world, blocks, way, jumpNow, known, boost, TAKEOFF)
  const sprint = score(true, true)
  // only a jump that would run into something is worth taking differently
  if (sprint !== null && !stalled) return 'sprint'
  const walk = score(true, false)
  const wait = score(false, true)
  let best = 'sprint'
  let value = sprint ?? -Infinity
  if (walk !== null && walk > value) [best, value] = ['walk', walk]
  if (wait !== null && value > -Infinity && wait > value + PATIENCE) best = 'wait'
  return best
}

function worthIt (bot, world, path, index) {
  const way = line(bot.entity.position, path, index)
  const last = way.points[way.points.length - 1]
  if (way.points.length < 2 || last.at < 2.5) return false
  const blocks = cached(bot)
  const known = new Map()
  const jumping = play(bot, world, blocks, way, true, known)
  if (jumping === null) return false
  const running = play(bot, world, blocks, way, false, known)
  // running on that leaves the path is no alternative: nothing to compare the jump with
  return running !== null && jumping > running + margin(bot.food)
}

module.exports = { worthIt, takeoff, line }
