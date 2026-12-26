// A compact copy of the loaded world, one block state per cell, shared between the main thread
// (which writes it) and the search worker (which reads it). A section of 16x16x16 cells is either
// a single state (mostly air) or a Uint16Array over shared memory, so block changes need no
// messages at all.

const UNKNOWN = -1
const key = (cx, cz) => `${cx},${cz}`

class Grid {
  constructor () {
    this.columns = new Map() // "cx,cz" -> { minY, sections: [state | Uint16Array] }
    this.forget()
  }

  // The columns asked for last, found again without building a key: the search reads millions
  // of cells and goes back and forth across chunk borders.
  forget () {
    this.near = new Array(64).fill(null)
    this.nearX = new Float64Array(64).fill(NaN)
    this.nearZ = new Float64Array(64)
  }

  column (cx, cz) {
    const slot = ((cx & 7) << 3) | (cz & 7)
    if (this.nearX[slot] === cx && this.nearZ[slot] === cz) return this.near[slot]
    const found = this.columns.get(key(cx, cz))
    this.nearX[slot] = cx
    this.nearZ[slot] = cz
    this.near[slot] = found
    return found
  }

  setColumn (cx, cz, column) {
    this.columns.set(key(cx, cz), column)
    this.forget()
  }

  deleteColumn (cx, cz) {
    this.columns.delete(key(cx, cz))
    this.forget()
  }

  clear () {
    this.columns.clear()
    this.forget()
  }

  // Block state at integer coordinates, -1 if not loaded. Above and below the world is air.
  get (x, y, z) {
    const column = this.column(x >> 4, z >> 4)
    if (!column) return UNKNOWN
    const s = (y - column.minY) >> 4
    if (s < 0 || s >= column.sections.length) return 0
    const section = column.sections[s]
    if (typeof section === 'number') return section
    return section[(((y - column.minY) & 15) << 8) | ((z & 15) << 4) | (x & 15)]
  }
}

// Main thread only: mirrors bot.world into a grid and tells the worker about new memory.
function mirror (bot, post) {
  const grid = new Grid()
  const pending = new Map() // "cx,cz" -> [cx, cz]
  let scheduled = false

  const shared = (value) => {
    const array = new Uint16Array(new SharedArrayBuffer(8192))
    if (value) array.fill(value)
    return array
  }

  function convert (cx, cz) {
    const source = bot.world.getColumn(cx, cz)
    if (!source) return
    const sections = source.sections.map((section) => {
      const data = section?.data
      if (!data) return 0
      if (data.value !== undefined && !data.data) return data.value // a single state throughout
      const array = shared(0)
      const palette = data.palette
      const bits = data.data
      if (palette) for (let i = 0; i < 4096; i++) array[i] = palette[bits.get(i)]
      else for (let i = 0; i < 4096; i++) array[i] = data.get(i)
      return array
    })
    const column = { minY: source.minY ?? 0, sections }
    grid.setColumn(cx, cz, column)
    post({ type: 'column', cx, cz, column })
  }

  // a few milliseconds at a time: a whole view distance of chunks arrives within seconds
  function work () {
    scheduled = false
    const until = performance.now() + 4
    for (const [id, [cx, cz]] of pending) {
      pending.delete(id)
      convert(cx, cz)
      if (performance.now() > until) break
    }
    if (pending.size) schedule()
  }

  function schedule () {
    if (scheduled) return
    scheduled = true
    setTimeout(work, 5)
  }

  const load = (corner) => {
    const cx = corner.x >> 4
    const cz = corner.z >> 4
    pending.set(key(cx, cz), [cx, cz])
    schedule()
  }

  const unload = (corner) => {
    const cx = corner.x >> 4
    const cz = corner.z >> 4
    pending.delete(key(cx, cz))
    grid.deleteColumn(cx, cz)
    post({ type: 'unload', cx, cz })
  }

  const update = (before, block) => {
    if (!block?.position) return
    const { x, y, z } = block.position
    const column = grid.column(x >> 4, z >> 4)
    if (!column) return
    const s = (y - column.minY) >> 4
    if (s < 0 || s >= column.sections.length) return
    let section = column.sections[s]
    if (typeof section === 'number') {
      if (section === block.stateId) return
      section = column.sections[s] = shared(section)
      post({ type: 'section', cx: x >> 4, cz: z >> 4, s, section })
    }
    section[(((y - column.minY) & 15) << 8) | ((z & 15) << 4) | (x & 15)] = block.stateId
  }

  const reset = () => {
    pending.clear()
    grid.clear()
    post({ type: 'clear' })
  }

  bot.on('chunkColumnLoad', load)
  bot.on('chunkColumnUnload', unload)
  bot.on('blockUpdate', update)

  // Everything at once that is needed for planning right now, the rest follows.
  grid.ensure = (x, z, radius = 2) => {
    if (!bot.world) return
    for (let cx = (x >> 4) - radius; cx <= (x >> 4) + radius; cx++) {
      for (let cz = (z >> 4) - radius; cz <= (z >> 4) + radius; cz++) {
        const id = key(cx, cz)
        if (pending.has(id) || !grid.columns.has(id)) {
          pending.delete(id)
          convert(cx, cz)
        }
      }
    }
  }
  grid.reset = reset
  // chunks that were there before anyone listened
  grid.adopt = () => {
    for (const { chunkX, chunkZ } of bot.world?.getColumns() ?? []) {
      const id = key(Number(chunkX), Number(chunkZ))
      if (!grid.columns.has(id)) pending.set(id, [Number(chunkX), Number(chunkZ)])
    }
    if (pending.size) schedule()
  }
  return grid
}

module.exports = { Grid, mirror, UNKNOWN }
