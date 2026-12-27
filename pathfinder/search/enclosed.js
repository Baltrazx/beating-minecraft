// Is there no way to the goal at all? Looked at from the goal's side: a goal nothing can ever
// stand at, or one shut in (bedrock, lava, a room that may not be dug into, an island in a lava
// sea with no blocks to bridge with) is told in a fraction of the time the search would spend
// looking round for it.
//
// The one rule: never "no way" for a goal the search could reach. So everything here errs towards
// "there may be one": every block that could conceivably be passed counts as open, anything not
// loaded as a way, and a goal area too large to be gone through as open.
const { F } = require('../world/blocks')

const LIMIT = 20000 // cells gone through before giving up on the question
const NEAR_START = 2 // this close to the start counts as having got there
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
const HOLDS = F.SOLID | F.WATER | F.CLIMB | F.SCAFFOLD

// the places that end the search, for the goals that have a few; null for the others
function ends (goal) {
  const name = goal.constructor.name
  const { x, y, z, range } = goal
  if (name === 'GoalBlock') return [[x, y, z]]
  if (name === 'GoalGetToBlock') {
    return [[x + 1, y, z], [x - 1, y, z], [x, y, z + 1], [x, y, z - 1], [x, y + 1, z], [x + 1, y - 1, z], [x - 1, y - 1, z], [x, y - 1, z + 1], [x, y - 1, z - 1], [x, y - 2, z]]
  }
  if (name !== 'GoalNear' || range > 8) return null
  const found = []
  const r = Math.ceil(range)
  for (let dx = -r; dx <= r; dx++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dz = -r; dz <= r; dz++) if (dx * dx + dy * dy + dz * dz <= range * range) found.push([x + dx, y + dy, z + dz])
    }
  }
  return found
}

function question (world, goal) {
  const cells = ends(goal)
  if (!cells) return null
  const { rules, table } = world
  const canPlace = (rules.scaffold ?? 0) > 0 || (rules.frames ?? 0) > 0
  // standing just under a goal is arriving too: it is at the height of the head (index.js)
  const all = new Map()
  for (const [x, y, z] of cells) for (const dy of [0, -1]) all.set(`${x},${y + dy},${z}`, [x, y + dy, z])
  return { cells: [...all.values()], canPlace, table, rules }
}

// could a player ever be in this cell, or in part of it?
function passable (world, q, x, y, z, f) {
  if (f & F.LAVA) return false
  if (!(f & F.SOLID) || f & F.OPENABLE) return true
  const state = world.state(x, y, z)
  const { top, bottom, sides, floors } = q.table.cache
  // anything but a whole block leaves room somewhere
  if (top[state] !== 1 || bottom[state] !== 0) return true
  for (let s = state * 4; s < state * 4 + 4; s++) if (sides[s] !== 1 || floors[s] !== 0) return true
  if (!q.rules.canDig || f & F.NOBREAK) return false
  const id = q.table.id(state)
  return !world.cantBreak.has(id) && (q.rules.digMs?.[id] ?? 2000) <= 20000
}

// Without blocks to place, nobody gets about in the open air: a cell counts only with something
// close under it to have walked, jumped or swum from. (Over a drop one can only fall.)
function held (world, q, x, y, z) {
  const low = (q.rules.maxDropDown ?? 3) + 3
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      for (let dy = 0; dy >= -low; dy--) {
        const f = world.f(x + dx, y + dy, z + dz)
        if (f < 0 || f & HOLDS) return true
      }
    }
  }
  // far down in the same column: water that takes a fall, or ground for the bucket
  const far = q.rules.mlg ? HOLDS : F.WATER | F.CLIMB | F.SCAFFOLD
  for (let dy = low + 1; dy <= 42; dy++) {
    const f = world.f(x, y - dy, z)
    if (f >= 0 && f & far) return true
  }
  return false
}

// No end of the search can ever be stood at (asked first, costs next to nothing).
function nowhereToStand (world, goal) {
  const q = question(world, goal)
  if (!q || q.canPlace) return false
  return q.cells.every(([x, y, z]) => {
    const here = world.f(x, y, z)
    const below = world.f(x, y - 1, z)
    if (here < 0 || below < 0) return false
    return !((here | below) & HOLDS)
  })
}

// The goal's surroundings are gone through towards the start: true if they come to an end first.
function shutIn (world, goal, start, limit = LIMIT) {
  const q = question(world, goal)
  if (!q) return false
  const seen = new Set()
  // nearest the start first, so that an open goal is left after few cells
  const queue = [] // by distance: lists of cells
  let lowest = 0
  let size = 0
  let unknown = false
  const offer = (x, y, z) => {
    const key = `${x},${y},${z}`
    if (seen.has(key)) return
    seen.add(key)
    const f = world.f(x, y, z)
    if (f < 0) {
      unknown = true
      return
    }
    if (!passable(world, q, x, y, z, f) || (!q.canPlace && !held(world, q, x, y, z))) return
    const d = Math.abs(x - start.x) + Math.abs(y - start.y) + Math.abs(z - start.z)
    ;(queue[d] ||= []).push([x, y, z])
    if (d < lowest) lowest = d
    size++
  }
  for (const [x, y, z] of q.cells) offer(x, y, z)
  let gone = 0
  while (size && !unknown) {
    while (!queue[lowest]?.length) lowest++
    const [x, y, z] = queue[lowest].pop()
    size--
    if (Math.max(Math.abs(x - start.x), Math.abs(y - start.y), Math.abs(z - start.z)) <= NEAR_START) return false
    if (++gone > limit) return false
    for (const [dx, dy, dz] of SIDES) offer(x + dx, y + dy, z + dz)
  }
  return !unknown
}

module.exports = { nowhereToStand, shutIn }
