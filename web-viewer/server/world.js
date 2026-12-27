// A server side copy of what one bot can see, built from the chunk data the bot forwards, and the
// compact column format the browser gets.
const zlib = require('zlib')
const { translator, registryFor } = require('./mod-states')

const CHUNK_MESSAGE = 1
const blockClasses = new Map()
const blockClass = (version) => {
  if (!blockClasses.has(version)) blockClasses.set(version, require('prismarine-block')(version))
  return blockClasses.get(version)
}
// null for the blocks of mods, which this process does not know
const blockOf = (version, state) => { try { return blockClass(version).fromStateId(state, 0) } catch { return null } }
const SIGNS = /(sign|banner)$/
const chunkClasses = new Map()
const chunkClass = (version, mods) => {
  const key = `${version}/${mods?.size ?? ''}`
  if (!chunkClasses.has(key)) chunkClasses.set(key, require('prismarine-chunk')(mods ? registryFor(version, mods) : version))
  return chunkClasses.get(key)
}

// block states of one section as palette and indices. `of` gives the pages' number for a state
function packSection (section, out, of) {
  const container = section.data
  if (container.value !== undefined) { // a single state for all 4096 blocks
    if (container.value === 0) return out.push(Buffer.from([0]))
    const head = Buffer.alloc(5)
    head[0] = 1
    head.writeUInt16LE(1, 1)
    head.writeUInt16LE(of(container.value), 3)
    return out.push(head)
  }
  const bits = container.data
  const palette = container.palette
  if (palette && palette.length <= 256) {
    const head = Buffer.alloc(3 + palette.length * 2)
    head[0] = 1
    head.writeUInt16LE(palette.length, 1)
    palette.forEach((state, i) => head.writeUInt16LE(of(state), 3 + i * 2))
    out.push(head)
    if (palette.length === 1) return
    const indices = Buffer.alloc(4096)
    for (let i = 0; i < 4096; i++) indices[i] = bits.get(i)
    return out.push(indices)
  }
  // too many states for a byte each: plain state ids
  const states = Buffer.alloc(3 + 8192)
  states[0] = 1
  states.writeUInt16LE(0xffff, 1)
  for (let i = 0; i < 4096; i++) states.writeUInt16LE(of(palette ? palette[bits.get(i)] : bits.get(i)), 3 + i * 2)
  out.push(states)
}

// Light arrives as 2048 bytes per section, two blocks in each. It is kept and read as it is:
// prismarine-chunk would take the bytes for 64 bit words and mirror them along x.
const nibble = (bytes, i) => (bytes[i >> 1] >> ((i & 1) << 2)) & 15
const bit = (longs, n) => {
  const long = longs[n >> 6]
  return !!long && ((long[(n & 63) < 32 ? 1 : 0] >>> (n & 31)) & 1) === 1
}
const DARK = new Uint8Array(2048)
const same = (state) => state

// Columns the bot no longer has are kept in their packed form only, so that the free camera can
// still look at them. One budget for all bots of this server; the longest gone go first.
const MEMORY_LIMIT = Number(process.env.VIEWER_MEMORY_MB || 48) * 1024 * 1024
const remembered = new Map() // entry -> world, oldest first
let rememberedBytes = 0
const forget = (entry) => {
  if (entry && remembered.delete(entry)) rememberedBytes -= entry.packed.length
}

// take over the sections named by the masks; the others stay as they are
function readLight (sections, mask, empty, data) {
  let next = 0
  for (let n = 0; n < sections.length; n++) {
    if (bit(empty, n)) sections[n] = DARK
    else if (bit(mask, n)) sections[n] = Uint8Array.from(data[next++] ?? DARK)
  }
}

// sky and block light in one byte per block
function packLight (sky, block, out) {
  const bytes = Buffer.alloc(4097)
  bytes[0] = 1
  let uniform = true
  for (let i = 0; i < 4096; i++) {
    bytes[i + 1] = (nibble(sky, i) << 4) | (block ? nibble(block, i) : 0)
    if (bytes[i + 1] !== bytes[1]) uniform = false
  }
  out.push(uniform ? Buffer.from([0, bytes[1]]) : bytes)
}

class World {
  // blocks: gives the numbers of the mods' blocks in the current pictures
  constructor (blocks = () => ({})) {
    this.blocks = blocks
    this.reset({ dimension: 'overworld', minY: -64, height: 384, version: '26.1' })
    this.reported = false // no bot has said which world this is
  }

  reset ({ dimension, minY, height, version, seed = '', mods = null }) {
    this.clear()
    this.mods = mods
    this.states = translator(mods, this.blocks())
    Object.assign(this, { dimension, minY, height, version, seed, reported: true })
    this.columns = new Map() // "x,z" -> { x, z, column, packed, revision }
    this.lids = new Set() // "x,y,z" of open chests and shulker boxes
    this.generation = (this.generation || 0) + 1
  }

  // Other pictures: the mods' blocks have other numbers in them. Everything is sent again; what is
  // only kept packed cannot be translated any more.
  renumber () {
    if (!this.mods) return
    this.states = translator(this.mods, this.blocks())
    for (const [key, entry] of this.columns) {
      if (entry.column) {
        entry.packed = null
        entry.revision++
      } else {
        forget(entry)
        this.columns.delete(key)
      }
    }
  }

  clear () {
    for (const entry of this.columns?.values() ?? []) forget(entry)
    this.columns?.clear()
  }

  load (meta, [data, ...light]) {
    const key = `${meta.x},${meta.z}`
    let entry = this.columns.get(key)
    if (meta.t === 'chunk') {
      const Chunk = chunkClass(this.version, this.mods)
      const column = new Chunk({ minY: this.minY, worldHeight: this.height })
      column.load(data)
      forget(entry)
      // one that had signs says so again, also when they are gone by now
      const signs = entry?.signs && new Map()
      const none = () => Array(column.sections.length + 2).fill(null)
      entry = { x: meta.x, z: meta.z, column, sky: none(), block: none(), packed: null, revision: (entry?.revision ?? 0) + 1, changed: 0, signs }
      this.columns.set(key, entry)
    } else {
      if (!entry?.column) return
      entry.packed = null
      // light follows every block change: collect a few before sending the column again
      entry.changed ||= Date.now()
    }
    const [skyMask, blockMask, emptySky, emptyBlock] = meta.masks
    readLight(entry.sky, skyMask, emptySky, light.slice(0, meta.sky))
    readLight(entry.block, blockMask, emptyBlock, light.slice(meta.sky))
  }

  // signs and banners of a column: all of them, or with `one` a single one that changed
  setSigns (x, z, list, one) {
    const entry = this.columns.get(`${x},${z}`)
    if (!entry?.column) return
    const signs = one && entry.signs || new Map()
    for (const [sx, y, sz, sign] of list) signs.set(`${sx},${y},${sz}`, sign)
    entry.signs = signs
    entry.revision++
  }

  // what a browser needs to draw them, with the block they are on; null for a column that never had any
  signs (entry) {
    if (!entry.signs) return null
    const list = []
    for (const [key, sign] of entry.signs) {
      const p = key.split(',').map(Number)
      const state = entry.column ? this.stateAt(...p) : entry.blocks?.get(key)
      if (state === undefined) continue
      const block = blockOf(this.version, state)
      if (block && SIGNS.test(block.name)) list.push({ p, name: block.name, props: block.getProperties(), ...sign })
    }
    return { t: 'signs', x: entry.x, z: entry.z, list }
  }

  // the bot no longer has this column: keep what it looked like
  unload (x, z) {
    const entry = this.columns.get(`${x},${z}`)
    if (!entry?.column) return
    if (entry.changed) {
      entry.packed = null
      entry.changed = 0
      entry.revision++
    }
    this.pack(entry)
    if (entry.signs) entry.blocks = new Map([...entry.signs.keys()].map((key) => [key, this.stateAt(...key.split(',').map(Number))]))
    entry.column = entry.sky = entry.block = null
    remembered.set(entry, this)
    rememberedBytes += entry.packed.length
    for (const [old, world] of remembered) {
      if (rememberedBytes <= MEMORY_LIMIT) break
      forget(old)
      world.columns.delete(`${old.x},${old.z}`)
    }
  }

  // the block at a place in the numbers of the bot's server, undefined where the bot has no column there
  stateAt (x, y, z) {
    const column = this.columns.get(`${x >> 4},${z >> 4}`)?.column
    if (!column || y < this.minY || y >= this.minY + this.height) return undefined
    return column.getBlockStateId({ x: x & 15, y, z: z & 15 })
  }

  // [x, y, z, state, ...], in the numbers of the bot's server
  change (list) {
    for (let i = 0; i < list.length; i += 4) {
      const [x, y, z, state] = [list[i], list[i + 1], list[i + 2], list[i + 3]]
      const entry = this.columns.get(`${x >> 4},${z >> 4}`)
      if (!entry?.column || y < this.minY || y >= this.minY + this.height) continue
      entry.column.setBlockStateId({ x: x & 15, y, z: z & 15 }, state)
      // a sign that is gone takes its writing with it
      if (entry.signs?.has(`${x},${y},${z}`) && !SIGNS.test(blockOf(this.version, state)?.name)) {
        entry.signs.delete(`${x},${y},${z}`)
        entry.revision++
      }
      this.lids.delete(`${x},${y},${z}`)
      entry.packed = null
    }
  }

  // binary column message: type, sections, x, z, minY, then the deflated sections
  pack (entry) {
    if (entry.packed) return entry.packed
    const { column } = entry
    const count = column.sections.length
    const of = this.states?.of ?? same
    const out = []
    // a sky light section the server did not send is lit like the bottom of the one above it
    let above = new Uint8Array(2048).fill(this.dimension === 'overworld' ? 0xff : 0)
    const sky = []
    for (let n = count - 1; n >= 0; n--) {
      const section = entry.sky[n + 1]
      sky[n] = section ?? above
      if (section) {
        above = new Uint8Array(2048)
        // the lowest layer, repeated
        for (let y = 0; y < 16; y++) above.set(section.subarray(0, 128), y * 128)
      }
    }
    for (let n = 0; n < count; n++) {
      packSection(column.sections[n], out, of)
      packLight(sky[n], entry.block[n + 1], out)
      const biomes = Buffer.alloc(64)
      const container = column.biomes[n].data
      if (container.value !== undefined) biomes.fill(container.value)
      else for (let i = 0; i < 64; i++) biomes[i] = column.biomes[n].data.get(i)
      out.push(biomes)
    }
    const head = Buffer.alloc(16)
    head[0] = CHUNK_MESSAGE
    head.writeUInt16LE(count, 2)
    head.writeInt32LE(entry.x, 4)
    head.writeInt32LE(entry.z, 8)
    head.writeInt32LE(this.minY, 12)
    entry.packed = Buffer.concat([head, zlib.deflateSync(Buffer.concat(out), { level: 2 })])
    return entry.packed
  }
}

module.exports = World
