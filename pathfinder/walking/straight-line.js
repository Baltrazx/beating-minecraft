// Can the body go straight from here to there? Used to pull the block-by-block path tight and to
// decide when it is safe to jump while running.
const { F } = require('../world/blocks')

const HALF = 0.36 // half a player, plus a hair
const SAMPLE = 0.2
const STEP = 1.05 // highest step up or down on a straight line

// Height one can stand at in this column, looking from level y; null if there is none. Only whole
// blocks and near flat things count: over anything else the path is walked as planned.
function floor (world, x, z, y) {
  const not = F.LAVA | F.HARM | F.HOT | F.NOSTAND | F.CLIMB | F.WATER | F.OPENABLE | F.SIDES | F.ICE | F.NOJUMP
  for (let by = Math.floor(y + STEP); by >= Math.floor(y) - 2; by--) {
    const f = world.f(x, by, z)
    if (f < 0 || f & not || world.avoided(x, by, z)) return null
    if (f & F.SOLID) {
      const top = world.top(x, by, z)
      if (!(f & F.FULL) && top > 0.1) return null
      if (world.slow([x, by, z]) > 1) return null
      // a carpet lies on the floor below
      if (top > 0.1 && by + top <= y + STEP) return by + top
    }
  }
  return null
}

// is there something within harmless fall height below level y?
function holds (world, x, z, y) {
  for (let by = Math.floor(y); by >= Math.floor(y) - 4; by--) {
    const f = world.f(x, by, z)
    if (f < 0 || f & (F.LAVA | F.HARM)) return false
    if (f & (F.SOLID | F.WATER)) return true
  }
  return false
}

// Returns the ground height under each sample point from a to b, or null if the straight way
// is not walkable.
function straight (world, a, b) {
  const length = Math.hypot(b.x - a.x, b.z - a.z)
  if (length < 0.01) return null
  const ux = (b.x - a.x) / length
  const uz = (b.z - a.z) / length
  const heights = []
  let level = a.y
  const under = (x, z, y) => floor(world, Math.floor(x), Math.floor(z), y)
  for (let i = 0; i <= Math.ceil(length / SAMPLE); i++) {
    const t = Math.min(i * SAMPLE, length)
    const x = a.x + ux * t
    const z = a.z + uz * t
    const here = under(x, z, level)
    if (here === null || Math.abs(here - level) > STEP) return null
    const ahead = [0.45, 0.8].map((d) => under(x + ux * d, z + uz * d, here))
    const climbs = here > level + 0.6 || ahead.some((h) => h !== null && h > here + 0.6)
    for (const dx of [-HALF, HALF]) {
      for (const dz of [-HALF, HALF]) {
        const cx = Math.floor(x + dx)
        const cz = Math.floor(z + dz)
        const top = floor(world, cx, cz, here)
        // a drop beside the path: better keep the planned route
        if (top === null || top < here - STEP) return null
        let feet = here
        // something higher within reach of the hitbox is fine only if it is the step ahead
        if (top > here + 0.05) {
          if (!ahead.includes(top)) return null
          feet = top
        }
        if (world.body(cx, cz, feet)) return null
        // room to jump
        if (climbs && world.body(cx, cz, here + 1.25)) return null
      }
    }
    for (const dx of [-0.9, -0.5, 0, 0.5, 0.9]) {
      for (const dz of [-0.9, -0.5, 0, 0.5, 0.9]) {
        const cx = Math.floor(x + dx)
        const cz = Math.floor(z + dz)
        for (let y = -1; y <= 1; y++) {
          const f = world.f(cx, Math.floor(here) + y, cz)
          // lava is kept further from than what only hurts to the touch
          const touches = Math.abs(dx) < 0.9 && Math.abs(dz) < 0.9
          if (f >= 0 && (f & F.LAVA || (f & F.HARM && touches))) return null
        }
        // no shortcut along a ledge: drifting off it there costs health
        if (!holds(world, cx, cz, here)) return null
      }
    }
    // remembered dangers: keep to the planned way around them
    if (i % 4 === 0 && world.zoneCost('step', Math.floor(x), Math.floor(here + 0.2), Math.floor(z)) > 0) return null
    level = here
    heights.push(here)
  }
  return Math.abs(level - b.y) < 0.6 ? heights : null
}

module.exports = { straight, floor }
