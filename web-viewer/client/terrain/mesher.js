// Turns chunk sections into triangles. Runs in the worker (worker.js).
//
// What is not built, because it cannot be seen:
//  - faces behind an opaque neighbour, or covered by the opaque part of a slab, stairs etc.
//  - faces between two blocks of glass, ice, water of the same kind, and every second leaf face
//  - blocks buried on all six sides
// Equal full faces with equal light next to each other are merged into one quad (greedy meshing).
// Each section also reports which of its sides can see each other, for occlusion culling.
const { OPAQUE, SELF_CULL, WATER, LAVA, WATERLOGGED, SOLID, LEAVES, BODY } = require('../../block-flags')

const NORMALS = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
const SHADE = [0.5, 1, 0.8, 0.8, 0.6, 0.6]
const AO = [0.45, 0.63, 0.81, 1]
const W = 18 // a section and one block around it
const step = ([x, y, z]) => x + z * W + y * W * W
const STEPS = NORMALS.map(step)
// for each direction the two axes within the face
const TANGENTS = [[0, 2], [0, 2], [0, 1], [0, 1], [2, 1], [2, 1]]
const AXIS = [1, 1, 2, 2, 0, 0]
const AXIS_STEP = [1, W * W, W]
const PASSES = ['solid', 'cutout', 'blend', 'skin']

const states = new Uint16Array(W * W * W)
const light = new Uint8Array(W * W * W)

// growable arrays for one kind of surface
class Surface {
  constructor () {
    this.size = 0
    this.pos = new Int16Array(1024 * 16)
    this.uv = new Int16Array(1024 * 8)
    this.color = new Uint8Array(1024 * 16)
    this.light = new Uint8Array(1024 * 16)
  }

  reserve () {
    if ((this.size + 1) * 16 <= this.pos.length) return
    for (const name of ['pos', 'uv', 'color', 'light']) {
      const grown = new this[name].constructor(this[name].length * 2)
      grown.set(this[name])
      this[name] = grown
    }
  }

  // copy of what was written, the arrays are used again
  take () {
    const quads = this.size
    this.size = 0
    return quads ? { quads, pos: this.pos.slice(0, quads * 16), uv: this.uv.slice(0, quads * 8), color: this.color.slice(0, quads * 16), light: this.light.slice(0, quads * 16) } : null
  }
}

const surfaces = [new Surface(), new Surface(), new Surface(), new Surface()]
const take = () => Object.fromEntries(PASSES.map((name, i) => [name, surfaces[i].take()]))

const corner = [{}, {}, {}, {}]
for (const c of corner) Object.assign(c, { x: 0, y: 0, z: 0, u: 0, v: 0, ao: 3, sky: 0, block: 0 })

function emit (surface, layer, r, g, b, anim) {
  surface.reserve()
  // split the quad along the brighter diagonal, or shadows look lopsided
  const first = corner[0].ao + corner[2].ao < corner[1].ao + corner[3].ao ? 1 : 0
  let at = surface.size * 16
  let uvAt = surface.size * 8
  for (let i = 0; i < 4; i++) {
    const c = corner[(i + first) & 3]
    const shade = AO[c.ao]
    surface.pos[at] = c.x
    surface.pos[at + 1] = c.y
    surface.pos[at + 2] = c.z
    surface.pos[at + 3] = layer
    surface.color[at] = r * shade
    surface.color[at + 1] = g * shade
    surface.color[at + 2] = b * shade
    surface.color[at + 3] = 255
    surface.light[at] = c.sky
    surface.light[at + 1] = c.block
    surface.light[at + 2] = anim
    surface.uv[uvAt++] = c.u
    surface.uv[uvAt++] = c.v
    at += 4
  }
  surface.size++
}

module.exports = function createMesher (data, options = {}) {
  const { quads, models, variants, states: stateVariant, biomes, anim, kinds, masks } = data
  // a block these pictures do not cover: the last state is the checker
  const known = stateVariant.length
  const unknown = data.unknown ?? 1
  const shown = (state) => state < known ? state : unknown
  const cull = options.cull !== false
  const greedy = options.greedy !== false
  // per state: flags of its first model
  const flags = new Uint8Array(stateVariant.length)
  const levels = new Uint8Array(stateVariant.length)
  for (let s = 0; s < stateVariant.length; s++) {
    const model = models[variants[stateVariant[s]][0]]
    flags[s] = model[0]
    levels[s] = model[1]
  }

  const opaqueAt = (i) => flags[states[i]] & OPAQUE

  // ---- what each quad is: which part of a block face it fills, and whether it can be merged ----
  const faceBits = new Array(quads.length) // 16x16 bits of the face it lies on, null if not on a face
  const flushes = new Uint8Array(quads.length)
  const merge = new Array(quads.length)
  for (let id = 0; id < quads.length; id++) {
    const q = quads[id]
    const dir = q[1]
    const axis = AXIS[dir]
    const plane = q[6 + axis]
    if (q[9 + axis] !== plane || q[12 + axis] !== plane || plane !== (dir & 1 ? 64 : 0)) continue
    flushes[id] = 1
    const [a, b] = TANGENTS[dir]
    const as = [0, 1, 2, 3].map((k) => q[6 + k * 3 + a])
    const bs = [0, 1, 2, 3].map((k) => q[6 + k * 3 + b])
    const a0 = Math.max(0, Math.floor(Math.min(...as) / 4)); const a1 = Math.min(16, Math.ceil(Math.max(...as) / 4))
    const b0 = Math.max(0, Math.floor(Math.min(...bs) / 4)); const b1 = Math.min(16, Math.ceil(Math.max(...bs) / 4))
    const bits = new Uint32Array(8)
    for (let y = b0; y < b1; y++) {
      for (let x = a0; x < a1; x++) bits[(y * 16 + x) >> 5] |= 1 << (x & 31)
    }
    faceBits[id] = bits
    // a whole face with the whole texture on it can be repeated over several blocks
    if (![...as, ...bs].every((v) => v === 0 || v === 64)) continue
    const corners = [0, 1, 2, 3].map((k) => ({ a: as[k] / 64, b: bs[k] / 64, u: q[18 + k * 2], v: q[19 + k * 2] }))
    const at = (ca, cb) => corners.find((c) => c.a === ca && c.b === cb)
    const [o, pa, pb, pab] = [at(0, 0), at(1, 0), at(0, 1), at(1, 1)]
    if (!o || !pa || !pb || !pab) continue
    const da = [pa.u - o.u, pa.v - o.v]
    const db = [pb.u - o.u, pb.v - o.v]
    const full = (d) => (Math.abs(d[0]) === 256 && d[1] === 0) || (Math.abs(d[1]) === 256 && d[0] === 0)
    if (!full(da) || !full(db) || o.u + da[0] + db[0] !== pab.u || o.v + da[1] + db[1] !== pab.v) continue
    merge[id] = { o, da, db, corners }
  }

  // is the face `id` of one block hidden by the block behind it?
  function covered (id, neighbour, dir) {
    const own = faceBits[id]
    if (!own) return false
    const model = models[variants[stateVariant[neighbour]][0]]
    const mask = model[4] && masks[model[4][dir ^ 1]]
    if (!mask) return false
    for (let i = 0; i < 8; i++) if (own[i] & ~mask[i]) return false
    return true
  }

  // light of a cell for one corner: the average of the four cells touching the corner
  function lightCorner (c, cell, du, dv) {
    const side1 = cell + du
    const side2 = cell + dv
    const s1 = opaqueAt(side1) ? 1 : 0
    const s2 = opaqueAt(side2) ? 1 : 0
    const across = cell + du + dv
    const s3 = s1 && s2 ? 1 : opaqueAt(across) ? 1 : 0
    c.ao = s1 && s2 ? 0 : 3 - s1 - s2 - s3
    let sky = light[cell] >> 4
    let block = light[cell] & 15
    let n = 1
    if (!s1) { sky += light[side1] >> 4; block += light[side1] & 15; n++ }
    if (!s2) { sky += light[side2] >> 4; block += light[side2] & 15; n++ }
    if (!s3) { sky += light[across] >> 4; block += light[across] & 15; n++ }
    c.sky = Math.round(sky * 17 / n)
    c.block = Math.round(block * 17 / n)
  }

  const fluidOf = (s) => flags[s] & WATER || flags[s] & WATERLOGGED ? WATER : flags[s] & LAVA
  // how high a fluid stands in its own cell, in 1/64 of a block, before the corners are levelled
  function fluidHeight (i) {
    const level = flags[states[i]] & WATERLOGGED ? 0 : levels[states[i]]
    return level === 0 || level >= 8 ? 57 : Math.round((8 - level) * 64 / 9)
  }

  // The surface at one corner, as in the game: the weighted mean of the four cells around it.
  // Full cells count tenfold, open air pulls it down, solid blocks do not count.
  const around = [0, 0, 0, 0]
  function cornerHeight (i, dx, dz, kind) {
    around[0] = i; around[1] = i + dx; around[2] = i + dz * W; around[3] = i + dx + dz * W
    let sum = 0
    let weights = 0
    for (let k = 0; k < 4; k++) {
      const n = around[k]
      // the diagonal only counts if the fluid can reach it past one of the sides
      if (k === 3 && fluidOf(states[around[1]]) !== kind && fluidOf(states[around[2]]) !== kind) continue
      if (fluidOf(states[n]) === kind) {
        if (fluidOf(states[n + STEPS[1]]) === kind) return 64
        const h = fluidHeight(n)
        const weight = h >= 52 ? 10 : 1
        sum += h * weight
        weights += weight
      } else if (!(flags[states[n]] & SOLID)) weights++
    }
    return weights ? Math.round(sum / weights) : 57
  }

  const heights = new Uint8Array(4) // the surface at the corners x + 2z
  function fluid (i, x, y, z, biome) {
    const s = states[i]
    const kind = fluidOf(s)
    const water = kind === WATER
    const color = water ? biomes[biome]?.[2] ?? 0x3f76e4 : 0xffffff
    const layer = water ? data.water : data.lava
    const surface = surfaces[water ? 2 : 0]
    let level = false
    for (let dir = 0; dir < 6; dir++) {
      const n = i + STEPS[dir]
      if (fluidOf(states[n]) === kind) continue
      if (!level) {
        const full = fluidOf(states[i + STEPS[1]]) === kind
        for (let k = 0; k < 4; k++) heights[k] = full ? 64 : cornerHeight(i, k & 1 ? 1 : -1, k & 2 ? 1 : -1, kind)
        level = true
      }
      if (opaqueAt(n) && !(dir === 1 && (heights[0] < 64 || heights[1] < 64 || heights[2] < 64 || heights[3] < 64))) continue
      const [u, v] = TANGENTS[dir]
      const shade = SHADE[dir]
      // same corner order as the block faces, so that the front shows outwards
      for (let k = 0; k < 4; k++) {
        const c = corner[k]
        const [cx, cy, cz] = FLUID_CORNERS[dir][k]
        c.x = (x + cx) * 64
        const height = cy ? heights[cx + cz * 2] : 0
        c.y = y * 64 + height
        c.z = (z + cz) * 64
        const at = [cx, cy, cz]
        c.u = at[u] * 256
        c.v = dir < 2 ? at[v] * 256 : (64 - height) * 4
        const cell = opaqueAt(n) ? i : n
        c.sky = (light[cell] >> 4) * 17
        c.block = water ? (light[cell] & 15) * 17 : 255
        c.ao = 3
      }
      const frames = anim[layer] ?? 0
      emit(surface, layer, ((color >> 16) & 255) * shade, ((color >> 8) & 255) * shade, (color & 255) * shade, frames)
    }
  }

  // ---- greedy meshing ----
  const grid = new Int32Array(6 * 4096) // direction, slice, b, a -> face key index + 1
  const keys = new Map()
  const faces = []

  function tint (type, constant, biome) {
    return type === 0 ? 0xffffff : type === 4 ? constant : biomes[biome]?.[type - 1] ?? [0x91bd59, 0x77ab2f, 0x3f76e4][type - 1]
  }

  function block (i, x, y, z, biome, hash, local) {
    const s = states[i]
    const own = flags[s]
    const variant = variants[stateVariant[s]]
    const model = models[variant[variant.length > 1 ? hash % variant.length : 0]]
    for (const id of model[3]) {
      const q = quads[id]
      const side = q[0]
      if (cull && side >= 0) {
        const n = states[i + STEPS[side]]
        const other = flags[n]
        if (other & OPAQUE || (own & SELF_CULL && n === s) || (own & other & LEAVES && side & 1) || (n && covered(id, n, side))) continue
      }
      const dir = q[1]
      const [ua, va] = TANGENTS[dir]
      const flush = flushes[id]
      // a face on the edge of the block is lit by the cell it looks into
      const cell = flush ? i + STEPS[dir] : i
      for (let k = 0; k < 4; k++) {
        const c = corner[k]
        const px = q[6 + k * 3]
        const py = q[7 + k * 3]
        const pz = q[8 + k * 3]
        c.x = x * 64 + px
        c.y = y * 64 + py
        c.z = z * 64 + pz
        c.u = q[18 + k * 2]
        c.v = q[19 + k * 2]
        if (flush && !opaqueAt(cell)) {
          const du = (ua === 0 ? px : ua === 1 ? py : pz) > 32 ? AXIS_STEP[ua] : -AXIS_STEP[ua]
          const dv = (va === 0 ? px : va === 1 ? py : pz) > 32 ? AXIS_STEP[va] : -AXIS_STEP[va]
          lightCorner(c, cell, du, dv)
        } else {
          c.ao = 3
          c.sky = (light[i] >> 4) * 17
          c.block = (light[i] & 15) * 17
        }
      }
      const color = tint(q[2], q[3], biome)
      const shade = q[5] ? SHADE[dir] : 1
      let layer = q[4]
      // block entities (negative numbers) use the array of skins
      if (layer < 0) {
        layer = -layer - 1
        emit(surfaces[3], layer, ((color >> 16) & 255) * shade, ((color >> 8) & 255) * shade, (color & 255) * shade, 0)
        continue
      }
      const [a, b, c2, d] = corner
      if (greedy && local && merge[id] && a.ao === b.ao && a.ao === c2.ao && a.ao === d.ao && a.sky === b.sky && a.sky === c2.sky && a.sky === d.sky && a.block === b.block && a.block === c2.block && a.block === d.block) {
        // all of one tone: remember the face and merge it with its neighbours afterwards
        const key = ((id * 256 + (q[2] === 0 || q[2] === 4 ? 0 : biome)) * 65536 + a.sky * 256 + a.block) * 4 + a.ao
        let index = keys.get(key)
        if (index === undefined) {
          index = faces.push({ id, color, shade, layer, ao: a.ao, sky: a.sky, block: a.block }) - 1
          keys.set(key, index)
        }
        const at = dir * 4096 + local[AXIS[dir]] * 256 + local[va] * 16 + local[ua]
        // a block with two full faces on one side (grass block overlay) keeps the second as it is
        if (!grid[at]) {
          grid[at] = index + 1
          continue
        }
      }
      emit(surfaces[kinds[layer]], layer, ((color >> 16) & 255) * shade, ((color >> 8) & 255) * shade, (color & 255) * shade, anim[layer] ?? 0)
    }
  }

  function mergeFaces (base) {
    if (!faces.length) return
    for (let dir = 0; dir < 6; dir++) {
      const axis = AXIS[dir]
      const [ua, va] = TANGENTS[dir]
      for (let slice = 0; slice < 16; slice++) {
        const offset = dir * 4096 + slice * 256
        for (let cb = 0; cb < 16; cb++) {
          for (let ca = 0; ca < 16; ca++) {
            const key = grid[offset + cb * 16 + ca]
            if (!key) continue
            let w = 1
            while (ca + w < 16 && grid[offset + cb * 16 + ca + w] === key) w++
            let h = 1
            grow: while (cb + h < 16) {
              for (let n = 0; n < w; n++) if (grid[offset + (cb + h) * 16 + ca + n] !== key) break grow
              h++
            }
            for (let y = 0; y < h; y++) grid.fill(0, offset + (cb + y) * 16 + ca, offset + (cb + y) * 16 + ca + w)
            const face = faces[key - 1]
            const { o, da, db, corners } = merge[face.id]
            for (let k = 0; k < 4; k++) {
              const c = corner[k]
              const p = corners[k]
              const at = [0, 0, 0]
              at[axis] = (slice + (dir & 1)) * 64
              at[ua] = (ca + p.a * w) * 64
              at[va] = (cb + p.b * h) * 64
              c.x = at[0]
              c.y = base * 64 + at[1]
              c.z = at[2]
              c.u = o.u + da[0] * p.a * w + db[0] * p.b * h
              c.v = o.v + da[1] * p.a * w + db[1] * p.b * h
              c.ao = face.ao
              c.sky = face.sky
              c.block = face.block
            }
            const { color, shade, layer } = face
            emit(surfaces[kinds[layer]], layer, ((color >> 16) & 255) * shade, ((color >> 8) & 255) * shade, (color & 255) * shade, anim[layer] ?? 0)
          }
        }
      }
    }
    faces.length = 0
    keys.clear()
  }

  // ---- occlusion: which sides of the section are connected through blocks one can see through ----
  const seen = new Uint8Array(4096)
  const stack = new Int32Array(4096)
  function visibility () {
    seen.fill(0)
    let pairs = 0
    for (let start = 0; start < 4096; start++) {
      if (seen[start]) continue
      const x0 = start & 15; const z0 = (start >> 4) & 15; const y0 = start >> 8
      // only pockets reaching the border matter
      if (x0 > 0 && x0 < 15 && z0 > 0 && z0 < 15 && y0 > 0 && y0 < 15) continue
      if (flags[states[step([x0 + 1, y0 + 1, z0 + 1])]] & OPAQUE) continue
      let sides = 0
      let size = 0
      stack[size++] = start
      seen[start] = 1
      while (size) {
        const at = stack[--size]
        const x = at & 15; const z = (at >> 4) & 15; const y = at >> 8
        const coords = [x, y, z]
        for (let dir = 0; dir < 6; dir++) {
          const axis = AXIS[dir]
          if (coords[axis] === (dir & 1 ? 15 : 0)) { sides |= 1 << dir; continue }
          const next = at + (dir & 1 ? 1 : -1) * (axis === 0 ? 1 : axis === 2 ? 16 : 256)
          if (seen[next]) continue
          if (flags[states[step([(next & 15) + 1, (next >> 8) + 1, ((next >> 4) & 15) + 1])]] & OPAQUE) continue
          seen[next] = 1
          stack[size++] = next
        }
      }
      for (let a = 0; a < 6; a++) {
        if (sides & (1 << a)) pairs |= sides << (a * 6)
      }
      // all sides connected: nothing more to learn
      if (sides === 63) return [0xffffffff, 0xf]
    }
    // 36 bits: from side a to side b is bit a * 6 + b
    let low = 0; let high = 0
    for (let a = 0; a < 6; a++) {
      const row = Math.floor(pairs / 2 ** (a * 6)) % 64
      for (let b = 0; b < 6; b++) {
        if (!(row & (1 << b))) continue
        const n = a * 6 + b
        if (n < 32) low |= 1 << n
        else high |= 1 << (n - 32)
      }
    }
    return [low >>> 0, high]
  }

  // column: { sections: [{ blocks, light, biomes }] }, around(dx, dz): a neighbouring column or null
  function fill (column, around, sy) {
    for (let y = -1; y <= 16; y++) {
      const section = y < 0 ? sy - 1 : y > 15 ? sy + 1 : sy
      const ly = (y + 16) & 15
      for (let z = -1; z <= 16; z++) {
        const dz = z < 0 ? -1 : z > 15 ? 1 : 0
        const lz = (z + 16) & 15
        for (let dx = -1; dx <= 1; dx++) {
          const source = dx || dz ? around(dx, dz) : column
          const s = source?.sections[section]
          const from = dx < 0 ? -1 : dx ? 16 : 0
          const to = dx < 0 ? -1 : dx ? 16 : 15
          let i = step([from + 1, y + 1, z + 1])
          for (let x = from; x <= to; x++, i++) {
            if (!s) {
              // an unloaded neighbour counts as rock, so the edge of the world shows no walls
              states[i] = !source ? 1 : 0
              light[i] = section >= column.sections.length ? 0xf0 : 0
              continue
            }
            const at = (ly << 8) | (lz << 4) | ((x + 16) & 15)
            states[i] = shown(typeof s.blocks === 'number' ? s.blocks : s.blocks[at])
            light[i] = typeof s.light === 'number' ? s.light : s.light[at]
          }
        }
      }
    }
  }

  function section (column, around, sy) {
    const own = column.sections[sy]
    if (own.blocks === 0) return null
    fill(column, around, sy)
    const mask = new Uint8Array(512)
    const body = new Uint8Array(512)
    let any = false
    let bodies = false
    const local = [0, 0, 0]
    for (let y = 0; y < 16; y++) {
      for (let z = 0; z < 16; z++) {
        let i = step([1, y + 1, z + 1])
        for (let x = 0; x < 16; x++, i++) {
          const s = states[i]
          if (s === 0) continue
          if (flags[s] & BODY) {
            const bit = (y << 8) | (z << 4) | x
            body[bit >> 3] |= 1 << (bit & 7)
            bodies = true
          }
          if (flags[s] & SOLID) {
            const bit = (y << 8) | (z << 4) | x
            mask[bit >> 3] |= 1 << (bit & 7)
            any = true
          }
          // buried blocks cannot be seen
          if (cull && flags[s] & OPAQUE && opaqueAt(i - 1) && opaqueAt(i + 1) && opaqueAt(i - W) && opaqueAt(i + W) && opaqueAt(i - W * W) && opaqueAt(i + W * W)) continue
          const biome = own.biomes[((y >> 2) << 4) | ((z >> 2) << 2) | (x >> 2)]
          const py = sy * 16 + y
          if (flags[s] & (WATER | LAVA | WATERLOGGED)) fluid(i, x, py, z, biome)
          local[0] = x; local[1] = y; local[2] = z
          if (!(flags[s] & (WATER | LAVA))) block(i, x, py, z, biome, ((x * 73856093) ^ (z * 83492791) ^ (py * 19349663)) >>> 4, local)
        }
      }
    }
    mergeFaces(sy * 16)
    return { ...take(), mask: any ? mask : null, body: bodies ? body : null, visibility: visibility() }
  }

  // a single block on its own, for items in hand and falling blocks
  function single (state) {
    states.fill(0)
    light.fill(0xf0)
    const i = step([1, 1, 1])
    states[i] = shown(state)
    // a biome nobody has: grass and leaves take their plain green
    block(i, 0, 0, 0, biomes.length, 0, null)
    return take()
  }

  return { section, single }
}

const FLUID_CORNERS = [
  [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]],
  [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
  [[1, 1, 0], [1, 0, 0], [0, 0, 0], [0, 1, 0]],
  [[0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1]],
  [[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]],
  [[1, 1, 1], [1, 0, 1], [1, 0, 0], [1, 1, 0]]
]
