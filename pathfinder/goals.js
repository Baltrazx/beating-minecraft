// Goals. The classes have the names and constructor arguments of mineflayer-pathfinder's, so the
// skills use either. Each can be turned into plain data for the search worker and back.
const { Vec3 } = require('vec3')

const octile = (dx, dz) => {
  dx = Math.abs(dx)
  dz = Math.abs(dz)
  return Math.abs(dx - dz) + Math.min(dx, dz) * Math.SQRT2
}

// cost estimates per block, in ticks: see search.js
const FLAT = 3.6
const UP = 3
const DOWN = 1.2
// Up further than across takes more than the steps: a staircase that winds, a ladder, a pillar.
const STEEP = 2.5
function estimate (dx, dy, dz) {
  const flat = octile(dx, dz)
  if (dy <= 0) return flat * FLAT - dy * DOWN
  return flat * FLAT + dy * UP + Math.max(0, dy - flat) * STEEP
}

class Goal {
  heuristic () { return 0 }
  // blocks of height still to go, which a search that takes long goes for more bluntly
  vertical () { return 0 }
  isEnd () { return true }
  hasChanged () { return false }
  isValid () { return true }
}

class GoalBlock extends Goal {
  constructor (x, y, z) {
    super()
    this.x = Math.floor(x)
    this.y = Math.floor(y)
    this.z = Math.floor(z)
  }

  heuristic (n) { return estimate(this.x - n.x, this.y - n.y, this.z - n.z) }
  vertical (n) { return Math.abs(this.y - n.y) }
  isEnd (n) { return n.x === this.x && n.y === this.y && n.z === this.z }
  data () { return { type: 'GoalBlock', args: [this.x, this.y, this.z] } }
}

class GoalNear extends Goal {
  constructor (x, y, z, range) {
    super()
    this.x = Math.floor(x)
    this.y = Math.floor(y)
    this.z = Math.floor(z)
    this.range = range
    this.rangeSq = range * range
  }

  heuristic (n) { return Math.max(0, estimate(this.x - n.x, this.y - n.y, this.z - n.z) - this.range * FLAT) }
  vertical (n) { return Math.max(0, Math.abs(this.y - n.y) - this.range) }
  isEnd (n) {
    const dx = this.x - n.x
    const dy = this.y - n.y
    const dz = this.z - n.z
    return dx * dx + dy * dy + dz * dz <= this.rangeSq
  }

  data () { return { type: 'GoalNear', args: [this.x, this.y, this.z, this.range] } }
}

class GoalXZ extends Goal {
  constructor (x, z) {
    super()
    this.x = Math.floor(x)
    this.z = Math.floor(z)
  }

  heuristic (n) { return estimate(this.x - n.x, 0, this.z - n.z) }
  isEnd (n) { return n.x === this.x && n.z === this.z }
  data () { return { type: 'GoalXZ', args: [this.x, this.z] } }
}

class GoalNearXZ extends Goal {
  constructor (x, z, range) {
    super()
    this.x = Math.floor(x)
    this.z = Math.floor(z)
    this.range = range
    this.rangeSq = range * range
  }

  heuristic (n) { return Math.max(0, estimate(this.x - n.x, 0, this.z - n.z) - this.range * FLAT) }
  isEnd (n) {
    const dx = this.x - n.x
    const dz = this.z - n.z
    return dx * dx + dz * dz <= this.rangeSq
  }

  data () { return { type: 'GoalNearXZ', args: [this.x, this.z, this.range] } }
}

class GoalY extends Goal {
  constructor (y) {
    super()
    this.y = Math.floor(y)
  }

  heuristic (n) { return Math.abs(this.y - n.y) * 8 }
  vertical (n) { return Math.abs(this.y - n.y) }
  isEnd (n) { return n.y === this.y }
  data () { return { type: 'GoalY', args: [this.y] } }
}

// next to a block, to work on it
class GoalGetToBlock extends Goal {
  constructor (x, y, z) {
    super()
    this.x = Math.floor(x)
    this.y = Math.floor(y)
    this.z = Math.floor(z)
  }

  heuristic (n) {
    const dy = this.y - n.y
    return estimate(this.x - n.x, dy < 0 ? dy + 1 : dy, this.z - n.z)
  }

  isEnd (n) {
    const dy = this.y - n.y
    return Math.abs(this.x - n.x) + Math.abs(dy < 0 ? dy + 1 : dy) + Math.abs(this.z - n.z) === 1
  }

  data () { return { type: 'GoalGetToBlock', args: [this.x, this.y, this.z] } }
}

const FACES = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]

// somewhere from where a face of the block is in sight and in reach
class GoalLookAtBlock extends Goal {
  constructor (pos, world, options = {}) {
    super()
    this.pos = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z))
    this.world = world
    this.options = options
    this.reach = options.reach || 4.5
    this.entityHeight = options.entityHeight || 1.6
    this.x = this.pos.x
    this.y = this.pos.y
    this.z = this.pos.z
  }

  heuristic (n) {
    const dy = this.pos.y - n.y
    return Math.max(0, estimate(this.pos.x - n.x, dy < 0 ? dy + 1 : dy, this.pos.z - n.z) - this.reach * FLAT * 0.5)
  }

  isEnd (n) {
    const { x, y, z } = this.pos
    // asked of every place searched: most are too far off for any face, which lies half a block
    // from the middle of the block
    const far = this.reach + 0.5
    if ((x - n.x) ** 2 + (y + 0.5 - n.y - this.entityHeight) ** 2 + (z - n.z) ** 2 > far * far) return false
    const eye = new Vec3(n.x + 0.5, n.y + this.entityHeight, n.z + 0.5)
    // standing in the block itself, or on it and digging the floor away
    if (n.x === x && n.z === z && (n.y === y || n.y + 1 === y || n.y - 1 === y)) return false
    for (const [fx, fy, fz] of FACES) {
      const face = new Vec3(x + 0.5 + fx * 0.5, y + 0.5 + fy * 0.5, z + 0.5 + fz * 0.5)
      const delta = face.minus(eye)
      const distance = delta.norm()
      if (distance > this.reach) continue
      // only faces turned towards the eye
      if (delta.x * fx + delta.y * fy + delta.z * fz >= 0) continue
      if (this.clear(eye, delta.scaled(1 / distance), distance)) return true
    }
    return false
  }

  // nothing solid between the eye and the face (the target itself does not count)
  clear (eye, dir, distance) {
    for (let t = 0.15; t < distance - 0.05; t += 0.15) {
      const x = Math.floor(eye.x + dir.x * t)
      const y = Math.floor(eye.y + dir.y * t)
      const z = Math.floor(eye.z + dir.z * t)
      if (x === this.pos.x && y === this.pos.y && z === this.pos.z) return true
      if (this.blocked(x, y, z)) return false
    }
    return true
  }

  // `world` is the search's copy in the worker, bot.world where a skill made the goal
  blocked (x, y, z) {
    if (this.world.blocksSight) return this.world.blocksSight(x, y, z)
    const block = this.world.getBlock(new Vec3(x, y, z))
    return !block || (block.boundingBox === 'block' && block.shapes.some((shape) => shape[4] > 0.9))
  }

  data () {
    return { type: 'GoalLookAtBlock', args: [[this.pos.x, this.pos.y, this.pos.z]], options: { reach: this.reach, entityHeight: this.entityHeight } }
  }
}

// somewhere from where a block can be put into the free cell `pos`: not in it, the cell in reach
// and in sight
class GoalPlaceBlock extends GoalLookAtBlock {
  constructor (pos, world, options = {}) {
    super(pos, world, { reach: options.range || 5, entityHeight: 1.6 })
  }

  isEnd (n) {
    const { x, y, z } = this.pos
    if (n.x === x && n.z === z && (n.y === y || n.y + 1 === y)) return false
    if ((x - n.x) ** 2 + (y + 0.5 - n.y - this.entityHeight) ** 2 + (z - n.z) ** 2 > this.reach * this.reach) return false
    const eye = new Vec3(n.x + 0.5, n.y + this.entityHeight, n.z + 0.5)
    const delta = new Vec3(x + 0.5, y + 0.5, z + 0.5).minus(eye)
    const distance = delta.norm()
    return distance <= this.reach && this.clear(eye, delta.scaled(1 / distance), distance)
  }

  data () {
    return { type: 'GoalPlaceBlock', args: [[this.pos.x, this.pos.y, this.pos.z]], options: { range: this.reach } }
  }
}

// away from the spots given, or far enough from where one started (skills/fighting/combat.js, flee)
class GoalAway extends Goal {
  constructor (spots, start, distance) {
    super()
    this.spots = spots
    this.start = start
    this.distance = distance
  }

  closest (n) { return Math.min(...this.spots.map((p) => Math.hypot(n.x + 0.5 - p.x, n.z + 0.5 - p.z))) }
  heuristic (n) { return Math.max(0, this.distance - this.closest(n)) * FLAT }
  isEnd (n) { return this.closest(n) >= this.distance || Math.hypot(n.x - this.start.x, n.z - this.start.z) >= this.distance * 2 }
  data () { return { type: 'GoalAway', args: [this.spots, this.start, this.distance] } }
}

class GoalFollow extends Goal {
  constructor (entity, range) {
    super()
    this.entity = entity
    this.range = range
    this.rangeSq = range * range
    this.refresh()
  }

  refresh () {
    const p = this.entity.position.floored()
    this.x = p.x
    this.y = p.y
    this.z = p.z
  }

  heuristic (n) { return Math.max(0, estimate(this.x - n.x, this.y - n.y, this.z - n.z) - this.range * FLAT) }
  isEnd (n) {
    const dx = this.x - n.x
    const dy = this.y - n.y
    const dz = this.z - n.z
    return dx * dx + dy * dy + dz * dz <= this.rangeSq
  }

  hasChanged () {
    const p = this.entity.position.floored()
    // any other cell: one short of it counts, and a target that has stopped stays that far off
    if (p.x === this.x && p.y === this.y && p.z === this.z) return false
    this.refresh()
    return true
  }

  isValid () { return this.entity != null && this.entity.isValid !== false }
  data () {
    this.refresh()
    return { type: 'GoalNear', args: [this.x, this.y, this.z, this.range] }
  }
}

const goals = { Goal, GoalBlock, GoalNear, GoalXZ, GoalNearXZ, GoalY, GoalGetToBlock, GoalLookAtBlock, GoalPlaceBlock, GoalAway, GoalFollow }

// Back from data, in the worker. `world` answers blocksSight for the goals that look.
function revive (data, world) {
  if (data.type === 'GoalLookAtBlock' || data.type === 'GoalPlaceBlock') return new goals[data.type](new Vec3(...data.args[0]), world, data.options)
  return new goals[data.type](...data.args)
}

module.exports = { ...goals, revive, octile }
