// The pathfinder only knows eight directions and will not climb or pass a corner diagonally, so
// open ground came out as zigzags. This pulls each planned path tight: wherever a player can
// walk straight (stepping up or down single blocks), the waypoints are moved onto that line.
const { Vec3 } = require('vec3')
const Move = require('mineflayer-pathfinder/lib/move')

const HALF = 0.36 // half a player, plus a hair
const SAMPLE = 0.2
const THINK = 1200 // ms of search before the first unfinished path is walked
const LONGEST = 24 // nodes pulled into one straight line
const SPACING = 1.8 // blocks between the waypoints on such a line
const STEP = 1.05 // highest step up or down on a straight line
const AHEAD = 48 // nodes smoothed at a time; further on the path is planned anew anyway

const blocks = new Map()
function Block (bot) {
  let found = blocks.get(bot.version)
  if (!found) blocks.set(bot.version, found = require('prismarine-block')(bot.registry))
  return found
}

const caches = new WeakMap() // movements -> what each block state means to it

function terrain (movements) {
  const { bot } = movements
  let cache = caches.get(movements)
  if (!cache) caches.set(movements, cache = new Map())
  // { top: height of the solid part (0 if none), bad: nothing to walk into or near }
  // Looked at tens of thousands of times a path: one entry per block state, no Block objects.
  const pos = new Vec3(0, 0, 0)
  const unknown = { top: 0, bad: true, danger: false }
  const cell = (x, y, z) => {
    pos.x = x
    pos.y = y
    pos.z = z
    const state = bot.world.getBlockStateId(pos)
    if (state === undefined || !bot.world.getColumnAt(pos)) return unknown
    let found = cache.get(state)
    if (!found) {
      const block = bot.registry && Block(bot).fromStateId(state, 0)
      if (!block) found = unknown
      else {
        const solid = block.boundingBox === 'block'
        const danger = block.name === 'lava' || movements.blocksToAvoid.has(block.type)
        found = {
          top: solid ? block.shapes.reduce((top, s) => Math.max(top, s[4]), 0) : 0,
          bad: danger || movements.liquids.has(block.type) || movements.fences.has(block.type) || movements.climbables.has(block.type),
          danger
        }
      }
      cache.set(state, found)
    }
    return found
  }
  // height one can stand at in this column, looking from level y; null if there is none
  const floor = (x, z, y) => {
    for (let by = Math.floor(y + STEP); by >= Math.floor(y) - 2; by--) {
      const c = cell(x, by, z)
      if (c.bad) return null
      if (c.top > 0 && by + c.top <= y + STEP) return by + c.top
    }
    return null
  }
  // is there something within harmless fall height below level y?
  const holds = (x, z, y) => {
    for (let by = Math.floor(y); by >= Math.floor(y) - 4; by--) {
      const c = cell(x, by, z)
      if (c.top > 0 || c.bad) return true
    }
    return false
  }
  return { cell, floor, holds }
}

// Can the whole width of the player go straight from a to b? Returns the ground height under
// each sample point, or null.
function straight (ground, a, b) {
  const length = Math.hypot(b.x - a.x, b.z - a.z)
  if (length < 0.01) return null
  const ux = (b.x - a.x) / length
  const uz = (b.z - a.z) / length
  const heights = []
  let level = a.y
  const under = (x, z, y) => ground.floor(Math.floor(x), Math.floor(z), y)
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
        const top = ground.floor(cx, cz, here)
        // a drop beside the path: better keep the planned route
        if (top === null || top < here - STEP) return null
        let feet = here
        // something higher within reach of the hitbox is fine only if it is the step ahead
        if (top > here + 0.05) {
          if (!ahead.includes(top)) return null
          feet = top
        }
        for (let y = Math.floor(feet + 0.01); y <= Math.floor(feet + 1.79); y++) {
          const c = ground.cell(cx, y, cz)
          if (c.top > 0 || c.bad) return null
        }
        // room to jump
        if (climbs && ground.cell(cx, Math.floor(here + 2.9), cz).top > 0) return null
      }
    }
    for (const dx of [-0.9, 0, 0.9]) {
      for (const dz of [-0.9, 0, 0.9]) {
        const cx = Math.floor(x + dx)
        const cz = Math.floor(z + dz)
        for (let y = -1; y <= 1; y++) {
          if (ground.cell(cx, Math.floor(here) + y, cz).danger) return null
        }
        // no shortcut along a ledge: drifting off it there costs health
        if (!ground.holds(cx, cz, here)) return null
      }
    }
    level = here
    heights.push(here)
  }
  return Math.abs(level - b.y) < 0.6 ? heights : null
}

// Height the player stands at there: on the highest block any part of it is over. A waypoint a
// block lower than that counts as never reached, and the bot would turn back for it.
function resting (ground, x, z, level) {
  let height = level
  for (const dx of [-0.29, 0.29]) {
    for (const dz of [-0.29, 0.29]) {
      const top = ground.floor(Math.floor(x + dx), Math.floor(z + dz), level)
      if (top !== null && top > height) height = top
    }
  }
  return height
}

const busy = (node) => node.toBreak.length > 0 || node.toPlace.length > 0 || !!node.drop

// Returns the new path; the nodes of the old one stay untouched, the search still uses them.
function smooth (movements, path) {
  const ground = terrain(movements)
  const { entity } = movements.bot
  const result = []
  let anchor = entity.onGround ? entity.position : null
  let i = -1
  while (i < path.length - 1) {
    let best = i + 1
    let line = null
    if (anchor && !busy(path[best])) {
      for (let k = i + 1, misses = 0; k < path.length && k - i <= LONGEST && !busy(path[k]) && misses < 4; k++) {
        const heights = straight(ground, anchor, path[k])
        if (heights) {
          best = k
          line = heights
          misses = 0
        } else misses++
      }
    }
    const to = path[best]
    if (line) {
      // waypoints about a block apart, so the pathfinder's steering and jumping keep working
      const count = Math.ceil(Math.hypot(to.x - anchor.x, to.z - anchor.z) / SPACING)
      for (let n = 1; n < count; n++) {
        const t = n / count
        const x = anchor.x + (to.x - anchor.x) * t
        const z = anchor.z + (to.z - anchor.z) * t
        const height = resting(ground, x, z, line[Math.round(t * (line.length - 1))])
        const point = new Move(x, height, z, to.remainingBlocks, to.cost, [], [])
        // the constructor rounds down to whole blocks
        point.x = x
        point.y = height
        point.z = z
        result.push(point)
      }
    }
    result.push(to)
    anchor = to
    i = best
  }
  return result
}

function smoothPaths (movements) {
  const { bot } = movements
  if (bot.smoothingPaths) return
  bot.smoothingPaths = true
  bot.on('path_update', (result) => {
    const { path, status } = result
    if (status !== 'partial' || !path.length) return tighten(path)
    // the node the bot is on already: passing it tells the pathfinder that it gets somewhere
    const here = bot.entity.position
    const hold = new Move(here.x, here.y, here.z, path[0].remainingBlocks, 0, [], [])
    hold.x = here.x
    hold.y = here.y
    hold.z = here.z
    // The search goes on from where it began. Walking an unfinished path meanwhile led away
    // from there, and the next one then started somewhere the bot could not get back to in a
    // straight line: it stood still until given up as stuck. So think first, briefly.
    // (not an empty path: that would count as arrived)
    if (result.time < THINK && bot.entity.onGround) return path.splice(0, path.length, hold)
    tighten(path)
    // Unfinished paths are replaced every tick, with the nodes already reached cut off. So it
    // never saw one being reached, and gave up as stuck after three and a half seconds.
    path.unshift(hold)
  })

  function tighten (path) {
    if (path.length < 2 || bot.entity.isInWater) return
    // in place: the pathfinder and others go on using this very array
    const better = smooth(movements, path.slice(0, AHEAD))
    path.splice(0, Math.min(AHEAD, path.length), ...better)
  }
}

module.exports = { smoothPaths, smooth, straight, terrain }
