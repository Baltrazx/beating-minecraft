// The flight recorder: when a walk goes wrong, what it looked like is kept, so that it can be
// played again later (bench/replay.js). A case is the terrain around the spot, where the walk
// started and where the bot was, the goal, the rules of the search and what happened, as
// gzipped JSON under data/failures.
//
// In normal operation all it does is note the position twice a second. A case is taken at most
// every few seconds, once per kind of trouble and place, and the folder is capped in size.
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

const RADIUS = 24 // blocks to either side
const BELOW = 24
const ABOVE = 20
const GAP = 10000 // ms between two cases
const SAME = 10 * 60000 // ms in which the same trouble at the same place is not kept again
const NEAR = 12 // blocks that count as the same place
const MAX_FILES = 200
const MAX_BYTES = 20 * 1024 * 1024
const TRAIL = 40 // positions remembered, one every half second

const folder = () => {
  const set = process.env.PATHFINDER_RECORD
  if (set === 'off') return null
  return set || path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'failures')
}

// The block states of a box as runs along x: [state, length, state, length, ...], -1 not loaded.
function cut (grid, min, size) {
  const runs = []
  let state = null
  let length = 0
  for (let y = 0; y < size[1]; y++) {
    for (let z = 0; z < size[2]; z++) {
      for (let x = 0; x < size[0]; x++) {
        const next = grid.get(min[0] + x, min[1] + y, min[2] + z)
        if (next === state) length++
        else {
          if (length) runs.push(state, length)
          state = next
          length = 1
        }
      }
    }
  }
  runs.push(state, length)
  return runs
}

// the rules as JSON: typed arrays as plain ones, what only the game needs left out
function plainRules (rules) {
  const out = { ...rules }
  for (const name of ['digMs', 'cannotHarvest']) if (out[name]) out[name] = Array.from(out[name])
  delete out.budgetMs
  return out
}

function createRecorder (grid, { dir = folder(), version } = {}) {
  const trail = [] // [t, x, y, z, onGround]
  const seen = [] // { kind, x, y, z, t }
  let last = 0

  function note (position, onGround) {
    const now = Date.now()
    const previous = trail[trail.length - 1]
    if (previous && now - previous[0] < 500) return
    trail.push([now, +position.x.toFixed(2), +position.y.toFixed(2), +position.z.toFixed(2), onGround ? 1 : 0])
    if (trail.length > TRAIL) trail.shift()
  }

  // `what`: { kind, detail, dimension, at: [x, y, z], from, goal, rules, path, extra }
  // Returns the file it will be written to, or null if this one is not kept.
  function capture (what) {
    if (!dir) return null
    const now = Date.now()
    const [x, y, z] = what.at.map(Math.floor)
    while (seen.length && now - seen[0].t > SAME) seen.shift()
    if (now - last < GAP) return null
    if (seen.some((s) => s.kind === what.kind && Math.abs(s.x - x) < NEAR && Math.abs(s.y - y) < NEAR && Math.abs(s.z - z) < NEAR)) return null
    last = now
    seen.push({ kind: what.kind, x, y, z, t: now })
    try {
      // whole sections: a case then reads back as the search saw the world, with "not loaded"
      // beyond its sides
      const min = [(x - RADIUS) >> 4, (y - BELOW) >> 4, (z - RADIUS) >> 4].map((v) => v * 16)
      const size = [x + RADIUS - min[0], y + ABOVE - min[1], z + RADIUS - min[2]].map((v) => ((v >> 4) + 1) * 16)
      const record = {
        format: 1,
        version,
        time: new Date(now).toISOString(),
        kind: what.kind,
        detail: what.detail,
        dimension: what.dimension,
        at: what.at.map((v) => +v.toFixed(2)),
        from: what.from,
        goal: what.goal,
        rules: what.rules && plainRules(what.rules),
        path: what.path,
        trail: trail.map(([t, ...rest]) => [(t - now) / 1000, ...rest]),
        extra: what.extra,
        box: { min, size, runs: cut(grid, min, size) }
      }
      const name = `${now}-${what.kind.replace(/[^a-z]+/gi, '-')}.json.gz`
      const file = path.join(dir, name)
      // packing and writing happen off the thread that ticks the physics
      zlib.gzip(JSON.stringify(record), (err, packed) => {
        if (err) return
        fs.promises.mkdir(dir, { recursive: true })
          .then(() => fs.promises.writeFile(file, packed))
          .then(() => trim(dir))
          .catch((e) => console.warn(`pathfinder record: ${e.message}`))
      })
      return file
    } catch (err) {
      console.warn(`pathfinder record: ${err.message}`)
      return null
    }
  }

  return { note, capture, trail, dir }
}

// the oldest go first
async function trim (dir) {
  const names = (await fs.promises.readdir(dir)).filter((n) => /^\d+-.*\.json\.gz$/.test(n)).sort()
  const sizes = await Promise.all(names.map((n) => fs.promises.stat(path.join(dir, n)).then((s) => s.size, () => 0)))
  let total = sizes.reduce((a, b) => a + b, 0)
  for (let i = 0; i < names.length && (names.length - i > MAX_FILES || total > MAX_BYTES); i++) {
    await fs.promises.unlink(path.join(dir, names[i])).catch(() => {})
    total -= sizes[i]
  }
}

// A case read back, with the terrain as a grid.
function load (file) {
  const { Grid } = require('./world/grid')
  const record = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)))
  const { min, size, runs } = record.box
  const states = new Int32Array(size[0] * size[1] * size[2])
  for (let i = 0, at = 0; i < runs.length; i += 2) states.fill(runs[i], at, at += runs[i + 1])
  const get = (x, y, z) => {
    const [dx, dy, dz] = [x - min[0], y - min[1], z - min[2]]
    if (dx < 0 || dy < 0 || dz < 0 || dx >= size[0] || dy >= size[1] || dz >= size[2]) return -1
    return states[(dy * size[2] + dz) * size[0] + dx]
  }
  // chunk columns as the search reads them; beside the box nothing is loaded, over and under it
  // there is air
  const grid = new Grid()
  for (let cx = min[0] >> 4; cx < (min[0] + size[0]) >> 4; cx++) {
    for (let cz = min[2] >> 4; cz < (min[2] + size[2]) >> 4; cz++) {
      const sections = []
      for (let s = 0; s < size[1] >> 4; s++) {
        const array = new Uint16Array(4096)
        for (let i = 0; i < 4096; i++) {
          const state = get((cx << 4) + (i & 15), min[1] + s * 16 + (i >> 8), (cz << 4) + ((i >> 4) & 15))
          array[i] = state < 0 ? 0 : state
        }
        sections.push(array)
      }
      grid.setColumn(cx, cz, { minY: min[1], sections })
    }
  }
  return { ...record, grid, get }
}

module.exports = { createRecorder, load, folder }
