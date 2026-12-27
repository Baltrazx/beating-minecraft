// What the search keeps in typed arrays: the cells of the world it has looked at, the places it
// has reached and the queue of those still to be looked at. All of it is kept and used again by the
// next search, so that planning allocates next to nothing.
const { F } = require('../world/blocks')

// Added to the flags of a block state, so that one look answers the common questions.
const CUBE = 1 << 20 // a whole cube at the middle and at every side, nothing to click
const SHAPELESS = 1 << 21 // nothing at any side: crossing a cell border never meets it

const UNKNOWN_FLAGS = -1

const extended = new WeakMap() // table -> Int32Array of flags with the bits above

function flagsOf (table) {
  let found = extended.get(table)
  if (!found) extended.set(table, found = new Int32Array(1 << 16).fill(-1))
  return found
}

function extend (table, cache, state) {
  let flags = table.flags(state)
  const { top, bottom, sides, floors } = table.cache
  let cube = top[state] === 1 && bottom[state] === 0 && !(flags & (F.SIDES | F.OPENABLE))
  let shapeless = true
  for (let s = state * 4; s < state * 4 + 4; s++) {
    if (sides[s]) shapeless = false
    if (sides[s] !== 1 || floors[s] !== 0) cube = false
  }
  if (cube) flags |= CUBE
  if (shapeless) flags |= SHAPELESS
  cache[state] = flags
  return flags
}

// A section of 16x16x16 cells as this search first saw it, with what it remembers about them.
class Page {
  constructor () {
    this.state = new Uint16Array(4096)
    this.flags = new Int32Array(4096)
    this.node = null // the node at a cell, 0 for none
    this.drop = null // dropBeside + 1, 0 for not asked yet
    this.dig = null // breakCost, NaN for not asked yet
    this.digFor = 0
    this.nodeFor = 0 // the search `node` was last emptied for
    this.dropFor = 0
  }
}

const KEEP_PAGES = 512 // some 40 MB
const KEEP_NODES = 1 << 16

// columns of 64 x 64 (1024 blocks) by 32 sections of height
const DIRECTORY = 1 << 17

class Pages {
  constructor () {
    // filled by push: an array made this long at once would be a hash table underneath
    this.dir = []
    for (let i = 0; i < DIRECTORY; i++) this.dir.push(null)
    this.used = new Int32Array(DIRECTORY)
    this.count = 0
    this.pool = []
    this.generation = 0
  }

  begin (grid, table) {
    const { dir, used } = this
    for (let i = 0; i < this.count; i++) dir[used[i]] = null
    this.count = 0
    this.generation++
    this.grid = grid
    this.table = table
    this.known = flagsOf(table)
  }

  // the grid can go once the search is over, and so can what a very wide search needed beyond the
  // usual: the worker lives as long as the bot
  end () {
    this.grid = null
    if (this.pool.length > KEEP_PAGES) this.pool.length = KEEP_PAGES
  }

  page (x, y, z) {
    const key = (((x >> 4) & 63) << 11) | (((z >> 4) & 63) << 5) | (((y + 64) >> 4) & 31)
    const page = this.dir[key]
    return page !== null ? page : this.load(key, x, y, z)
  }

  load (key, x, y, z) {
    let page = this.pool[this.count]
    if (!page) this.pool.push(page = new Page())
    this.dir[key] = page
    this.used[this.count++] = key
    const column = this.grid.column(x >> 4, z >> 4)
    if (!column) {
      page.state.fill(0)
      page.flags.fill(UNKNOWN_FLAGS)
      return page
    }
    const s = (y - column.minY) >> 4
    const section = s < 0 || s >= column.sections.length ? 0 : column.sections[s]
    const { known, table } = this
    if (typeof section === 'number') {
      page.state.fill(section)
      page.flags.fill(known[section] !== -1 ? known[section] : extend(table, known, section))
      return page
    }
    const state = page.state
    const flags = page.flags
    state.set(section)
    for (let i = 0; i < 4096; i++) {
      const id = state[i]
      const f = known[id]
      flags[i] = f !== -1 ? f : extend(table, known, id)
    }
    return page
  }

  // flags of a cell, -1 if unloaded
  f (x, y, z) {
    return this.page(x, y, z).flags[((y & 15) << 8) | ((z & 15) << 4) | (x & 15)]
  }

  // block state, -1 if unloaded: what Grid.get answers
  get (x, y, z) {
    const page = this.page(x, y, z)
    const i = ((y & 15) << 8) | ((z & 15) << 4) | (x & 15)
    return page.flags[i] === UNKNOWN_FLAGS ? -1 : page.state[i]
  }

  nodes (page) {
    if (page.nodeFor !== this.generation) {
      if (page.node) page.node.fill(0)
      else page.node = new Int32Array(4096)
      page.nodeFor = this.generation
    }
    return page.node
  }

  digs (page) {
    if (page.digFor !== this.generation) {
      if (page.dig) page.dig.fill(NaN)
      else page.dig = new Float64Array(4096).fill(NaN)
      page.digFor = this.generation
    }
    return page.dig
  }

  drops (page) {
    if (page.dropFor !== this.generation) {
      if (page.drop) page.drop.fill(0)
      else page.drop = new Uint8Array(4096)
      page.dropFor = this.generation
    }
    return page.drop
  }
}

const INTS = ['x', 'y', 'z', 'parent', 'placed', 'frames', 'span', 'at', 'queue']
const DOUBLES = ['g', 'h', 'v', 'f', 'H', 'pen', 'key']
const BYTES = ['closed', 'bits']

// The places reached, one index each, and the binary heap of those still open ordered by f.
class Nodes {
  constructor () {
    this.capacity = 0
    this.count = 1 // 0 is "none"
    this.size = 0 // of the heap
    this.grow(1 << 12)
    this.move = [null]
    this.breaks = [null]
    this.open = [null]
    this.place = [null]
    this.drop = [null]
  }

  grow (capacity) {
    const wider = (old, Type) => {
      const next = new Type(capacity)
      if (old) next.set(old)
      return next
    }
    for (const name of INTS) this[name] = wider(this[name], Int32Array)
    for (const name of DOUBLES) this[name] = wider(this[name], Float64Array)
    for (const name of BYTES) this[name] = wider(this[name], Uint8Array)
    this.capacity = capacity
  }

  clear () {
    if (this.capacity > KEEP_NODES) {
      this.capacity = 0
      for (const name of [...INTS, ...DOUBLES, ...BYTES]) this[name] = null
      this.grow(KEEP_NODES)
    }
    this.count = 1
    this.size = 0
    for (const list of [this.move, this.breaks, this.open, this.place, this.drop]) list.length = 1
  }

  add (x, y, z, h, v) {
    const n = this.count++
    if (n === this.capacity) this.grow(this.capacity * 2)
    this.x[n] = x
    this.y[n] = y
    this.z[n] = z
    this.h[n] = h
    this.v[n] = v
    this.H[n] = y
    this.g[n] = 0
    this.f[n] = 0
    this.pen[n] = NaN
    this.parent[n] = 0
    this.placed[n] = 0
    this.frames[n] = 0
    this.span[n] = 0
    this.closed[n] = 0
    this.bits[n] = 0
    this.at[n] = -1
    this.move.push('')
    this.breaks.push(undefined)
    this.open.push(undefined)
    this.place.push(undefined)
    this.drop.push(undefined)
    return n
  }

  // put node n where it belongs, at i or above
  sift (n, i) {
    const { queue, key, at } = this
    const f = this.f[n]
    while (i > 0) {
      const up = (i - 1) >> 1
      if (key[up] <= f) break
      const moved = queue[up]
      queue[i] = moved
      key[i] = key[up]
      at[moved] = i
      i = up
    }
    queue[i] = n
    key[i] = f
    at[n] = i
  }

  // n is new in the queue, or its f got smaller
  push (n) {
    this.sift(n, this.at[n] < 0 ? this.size++ : this.at[n])
  }

  pop () {
    const { queue, key, at } = this
    const first = queue[0]
    const size = --this.size
    if (size) {
      const last = queue[size]
      const f = key[size]
      let i = 0
      for (;;) {
        let child = 2 * i + 1
        if (child >= size) break
        if (child + 1 < size && key[child + 1] < key[child]) child++
        if (f <= key[child]) break
        const moved = queue[child]
        queue[i] = moved
        key[i] = key[child]
        at[moved] = i
        i = child
      }
      queue[i] = last
      key[i] = f
      at[last] = i
    }
    return first
  }

  // every f has changed: a sorted array is a heap
  sort () {
    const f = this.f
    const sorted = Array.from(this.queue.subarray(0, this.size)).sort((a, b) => f[a] - f[b])
    for (let i = 0; i < sorted.length; i++) {
      this.queue[i] = sorted[i]
      this.key[i] = f[sorted[i]]
      this.at[sorted[i]] = i
    }
  }
}

module.exports = { Pages, Nodes, CUBE, SHAPELESS }
