// The facts about every block state: what kind it is (block-kinds.js) and its geometry, computed
// from the collision boxes. Computed lazily, once per state; used by the search worker and by
// the walking code on the main thread alike.
const { KINDS, kindsOf, kindOfMod } = require('./block-kinds')

const F = {
  SOLID: 1, // has a body over the middle of the cell
  WATER: 2,
  LAVA: 4,
  CLIMB: 8,
  OPENABLE: 16, // a click changes its shape
  HARM: 32, // hurts to touch or to be in
  GRAVITY: 64,
  NOSTAND: 128, // never a floor
  REPLACE: 256, // a block can be placed into this cell
  STALACTITE: 512, // hangs, falls when what holds it is broken
  NOPLACE: 1024, // nothing is placed against it
  NOBREAK: 2048,
  HOT: 4096, // hurts to stand on
  ICE: 8192,
  SIDES: 16384, // has something in the way on a side (doors, ladders, panes)
  LOSES: 32768, // digging with the wrong tool destroys something of value
  NOJUMP: 65536,
  FULL: 131072, // a whole cube
  SCAFFOLD: 262144 // passed through, climbed, and a floor to whoever is above
}

// west, east, north, south: the strip of the cell a side crossing goes through
const STRIPS = [[0, 0.3, 0.2, 0.8], [0.7, 1, 0.2, 0.8], [0.2, 0.8, 0, 0.3], [0.2, 0.8, 0.7, 1]]
// the middle, where a player standing in the cell has its feet
const MIDDLE = [0.2, 0.8, 0.2, 0.8]

// lowest and highest point of the boxes over an area, [0, 0] if none
function span (shapes, [x1, x2, z1, z2]) {
  let lo = Infinity
  let hi = -Infinity
  for (const [ax, ay, az, bx, by, bz] of shapes) {
    if (bx <= x1 + 1e-6 || ax >= x2 - 1e-6 || bz <= z1 + 1e-6 || az >= z2 - 1e-6) continue
    lo = Math.min(lo, ay)
    hi = Math.max(hi, by)
  }
  return hi === -Infinity ? [0, 0] : [Math.max(0, lo), hi]
}

function createTable (version) {
  const registry = require('prismarine-registry')(version)
  const Block = require('prismarine-block')(registry)
  const size = 1 << 16
  const flags = new Int32Array(size).fill(-1)
  const top = new Float32Array(size) // highest point over the middle
  const bottom = new Float32Array(size) // lowest
  const sides = new Float32Array(size * 4) // highest point at each side
  const floors = new Float32Array(size * 4) // lowest
  const speed = new Float32Array(size)
  const distance = new Uint8Array(size) // how far a piece of scaffolding is from what holds it
  const id = new Uint16Array(size)
  const other = new Int32Array(size) // the state a click turns it into

  // the same state with `open` flipped; states count up with the last property fastest
  function flipped (state, block) {
    const data = registry.blocks[block.type]
    let step = 1
    for (let i = data.states.length - 1; i >= 0; i--) {
      if (data.states[i].name === 'open') return block.getProperties().open ? state + step : state - step
      step *= data.states[i].num_values
    }
    return state
  }

  function compute (state) {
    const block = Block.fromStateId(state, 0)
    const mod = block && registry.blocks[block.type].mod
    const kinds = mod ? ['mod'] : block ? kindsOf(block.name) : []
    if (!kinds.length) {
      // never happens for a tested version: an unknown block is a wall nobody touches
      flags[state] = F.SOLID | F.NOBREAK | F.NOSTAND | F.NOPLACE
      top[state] = 1
      speed[state] = 1
      return
    }
    const kind = mod ? kindOfMod(mod) : KINDS[kinds[0]]
    const props = block.getProperties()
    let shapes = block.shapes
    if (kind.hollow) shapes = [[0, 0, 0, 1, 1, 1]]
    if (kind.noBody) shapes = []
    const [lo, hi] = span(shapes, MIDDLE)
    let f = 0
    if (hi > 0.001) f |= F.SOLID
    if (kind.water || (props.waterlogged === true && hi <= 0.2)) f |= F.WATER
    if (kind.lava) f |= F.LAVA
    if (kind.climb) f |= F.CLIMB
    if (kind.openable) f |= F.OPENABLE
    if (kind.harm || (kinds[0] === 'campfire' && props.lit !== false)) f |= F.HARM
    if (kind.gravity) f |= F.GRAVITY
    if (kind.noStand) f |= F.NOSTAND
    if (kind.replace && !(kinds[0] === 'snowLayers' && props.layers > 1)) f |= F.REPLACE
    if (kinds[0] === 'dripstone' && props.vertical_direction === 'down') f |= F.STALACTITE
    if (kind.noPlace) f |= F.NOPLACE
    if (kind.noBreak || block.hardness === null || block.hardness < 0) f |= F.NOBREAK
    if (kind.hot) f |= F.HOT
    if (kind.slippery) f |= F.ICE
    if (kind.loses) f |= F.LOSES
    if (kind.noJump) f |= F.NOJUMP
    if (kind.scaffold) {
      f |= F.SCAFFOLD
      distance[state] = Number(props.distance ?? 0)
    }
    if (shapes.length === 1 && shapes[0].join() === '0,0,0,1,1,1') f |= F.FULL
    for (let s = 0; s < 4; s++) {
      const [slo, shi] = span(shapes, STRIPS[s])
      sides[state * 4 + s] = shi
      floors[state * 4 + s] = slo
      // something at a side but not over the middle: in the way of crossing there only
      if (shi > 0.2 && (hi <= 0.001 || shi > hi + 0.01)) f |= F.SIDES
    }
    flags[state] = f
    top[state] = hi
    bottom[state] = lo
    speed[state] = kind.speed ?? 1
    id[state] = block.type
    other[state] = kind.openable ? flipped(state, block) : state
  }

  const ready = (state) => { if (flags[state] < 0) compute(state) }

  return {
    // the raw arrays for the search's inner loop: flags is -1 until flags() has been asked once
    cache: { flags, top, bottom, sides, floors },
    flags: (state) => { ready(state); return flags[state] },
    top: (state) => { ready(state); return top[state] },
    bottom: (state) => { ready(state); return bottom[state] },
    side: (state, s) => { ready(state); return sides[state * 4 + s] },
    sideBottom: (state, s) => { ready(state); return floors[state * 4 + s] },
    speed: (state) => { ready(state); return speed[state] },
    distance: (state) => { ready(state); return distance[state] },
    id: (state) => { ready(state); return id[state] },
    other: (state) => { ready(state); return other[state] },
    name: (state) => Block.fromStateId(state, 0)?.name,
    registry
  }
}

const tables = new Map()
function table (version) {
  let found = tables.get(version)
  if (!found) tables.set(version, found = createTable(version))
  return found
}

module.exports = { F, table, span, MIDDLE, STRIPS }
