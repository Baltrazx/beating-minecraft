// Holds the block data of the watched bots and builds their geometry, off the page's main thread.
const createMesher = require('./mesher')

const worlds = new Map() // id -> World
let options = {}
let working = false

// ---- the blocks of a set of pictures, by its stamp ----
const looks = new Map() // stamp -> promise of { stamp, blocks, closedOf, mesher }
function lookFor (stamp) {
  if (!looks.has(stamp)) looks.set(stamp, load(stamp))
  return looks.get(stamp)
}
async function load (stamp) {
  for (;;) {
    try {
      const response = await fetch(new URL(`assets/blocks.bin?v=${stamp}`, self.location.href))
      if (!response.ok) throw new Error(response.status)
      const blocks = await new Response(response.body.pipeThrough(new DecompressionStream('deflate'))).json()
      const closedOf = new Map() // open lid state -> the real one
      for (const [closed, open] of Object.entries(blocks.open)) closedOf.set(open, Number(closed))
      return { stamp, blocks, closedOf, mesher: createMesher(blocks, options) }
    } catch (err) {
      console.warn(`Blocks not loaded, trying again: ${err.message}`)
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
  }
}
let newest = null // the one single blocks are built with
// sets nobody uses any more are large
function tidy () {
  const used = new Set([newest, ...[...worlds.values()].map((w) => w.stamp)])
  for (const stamp of looks.keys()) if (!used.has(stamp)) looks.delete(stamp)
}

async function inflate (bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

// see server/world.js for the format
async function readColumn (buffer) {
  const head = new DataView(buffer)
  const count = head.getUint16(2, true)
  const x = head.getInt32(4, true)
  const z = head.getInt32(8, true)
  const minY = head.getInt32(12, true)
  const data = await inflate(new Uint8Array(buffer, 16))
  const view = new DataView(data.buffer)
  let at = 0
  const sections = []
  for (let n = 0; n < count; n++) {
    let blocks = 0
    if (data[at++]) {
      const size = view.getUint16(at, true)
      at += 2
      if (size === 0xffff) {
        blocks = new Uint16Array(4096)
        for (let i = 0; i < 4096; i++, at += 2) blocks[i] = view.getUint16(at, true)
      } else {
        const palette = []
        for (let i = 0; i < size; i++, at += 2) palette.push(view.getUint16(at, true))
        if (size === 1) blocks = palette[0]
        else {
          blocks = new Uint16Array(4096)
          for (let i = 0; i < 4096; i++) blocks[i] = palette[data[at + i]]
          at += 4096
        }
      }
    }
    let light
    if (data[at++]) {
      light = data.slice(at, at + 4096)
      at += 4096
    } else light = data[at++]
    const biomes = data.slice(at, at + 64)
    at += 64
    sections.push({ blocks, light, biomes })
  }
  return { x, z, minY, sections }
}

const same = (a, b) => {
  if (typeof a === 'number' || typeof b === 'number') return a === b
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

// moves: [from, count, to] of each block. As a table, there are millions of blocks to look up
function movesOf (moves) {
  const table = Uint16Array.from({ length: 65536 }, (_, state) => state)
  for (const [from, count, to] of moves) for (let i = 0; i < count && from + i < 65536; i++) table[from + i] = Math.min(65535, to + i)
  return table
}

class World {
  // moves: for a recording, see remap
  constructor (id, url, stamp, moves) {
    this.id = id
    this.moves = moves?.length ? movesOf(moves) : null
    this.look = null // the pictures its columns are for
    this.columns = new Map()
    this.bot = [0, 0] // chunk of the bot
    this.camera = null // chunk of the free camera while it is away from the bot
    this.chain = this.wear(stamp) // messages are handled in the order they arrived
    this.url = url
    this.closed = false
    if (url) this.connect()
  }

  // a column (ArrayBuffer) or a message
  receive (data) {
    this.chain = this.chain.then(async () => {
      if (this.closed) return
      if (data instanceof ArrayBuffer) this.add(this.remap(await readColumn(data)))
      else await this.message(data)
      schedule()
    }).catch((err) => console.error(err))
  }

  connect () {
    if (this.closed) return
    this.socket = new WebSocket(this.url)
    this.socket.binaryType = 'arraybuffer'
    this.socket.onopen = () => this.camera && this.socket.send(this.camera.join())
    this.socket.onmessage = ({ data }) => {
      spent.bytes += data.byteLength ?? data.length
      this.receive(typeof data === 'string' ? JSON.parse(data) : data)
    }
    this.socket.onclose = () => {
      if (!this.closed) setTimeout(() => this.connect(), 2000)
    }
  }

  // what is built first, and what the server sends columns around
  get focus () {
    return this.camera ?? this.bot
  }

  look (camera) {
    this.camera = camera
    if (this.socket?.readyState === 1) this.socket.send(camera ? camera.join() : '')
  }

  close () {
    this.closed = true
    this.socket?.close()
  }

  // The pictures of `stamp` from here on. The columns on the page stay as they are until they are
  // built again. again: the server sends all of them once more, with other numbers for the blocks
  async wear (stamp, again) {
    this.stamp = stamp
    const look = await lookFor(stamp)
    const old = this.look
    if (old === look) return
    this.look = look
    for (const column of this.columns.values()) {
      column.stale = again
      column.since = performance.now()
      if (again) continue
      column.sections.forEach((s, n) => {
        column.dirty.add(n)
        // only the states of open lids have other numbers
        if (typeof s.blocks !== 'number') s.blocks.forEach((state, i) => { if (old.closedOf.has(state)) s.blocks[i] = look.blocks.open[old.closedOf.get(state)] ?? old.closedOf.get(state) })
      })
    }
    tidy()
  }

  // the numbers of the mods' blocks in a recording are those of its day
  remap (column) {
    if (!this.moves) return column
    for (const section of column.sections) {
      if (typeof section.blocks === 'number') section.blocks = this.moved(section.blocks)
      else section.blocks.forEach((state, i) => { section.blocks[i] = this.moved(state) })
    }
    return column
  }

  moved (state) {
    return this.moves ? this.moves[state] : state
  }

  async message (m) {
    if (m.t === 'world') {
      this.clear()
      if (m.assets !== undefined && m.assets !== this.stamp) await this.wear(m.assets)
    } else if (m.t === 'assets') await this.wear(m.stamp, m.again)
    else if (m.t === 'unload') for (const [x, z] of m.columns) this.remove(x, z)
    else if (m.t === 'b') this.change(this.moves ? m.l.map((v, i) => i % 4 === 3 ? this.moved(v) : v) : m.l)
    else if (m.t === 'lid') this.lid(m.p, m.open)
    // drawn by the page itself
    else if (m.t === 'signs') postMessage({ type: 'signs', id: this.id, x: m.x, z: m.z, list: m.list })
  }

  // an open chest is drawn as a state of its own
  lid ([x, y, z], open) {
    const column = this.columns.get(`${x >> 4},${z >> 4}`)
    const section = column?.sections[(y - column.minY) >> 4]
    if (!section) return
    const ly = (y - column.minY) & 15
    const at = (ly << 8) | ((z & 15) << 4) | (x & 15)
    const state = typeof section.blocks === 'number' ? section.blocks : section.blocks[at]
    const closed = this.look.closedOf.get(state) ?? state
    const next = open ? this.look.blocks.open[closed] : closed
    if (next !== undefined && next !== state) this.change([x, y, z, next])
  }

  clear () {
    this.columns.clear()
    postMessage({ type: 'clear', id: this.id })
  }

  add (next) {
    const key = `${next.x},${next.z}`
    let column = this.columns.get(key)
    if (column && !column.stale && column.sections.length === next.sections.length) {
      // sent again because the light changed: only rebuild what differs
      next.sections.forEach((s, n) => {
        const old = column.sections[n]
        const blocks = !same(old.blocks, s.blocks)
        if (!blocks && same(old.light, s.light)) return
        column.sections[n] = s
        this.touch(column, n)
        if (n > 0) this.touch(column, n - 1)
        if (n < next.sections.length - 1) this.touch(column, n + 1)
      })
      return
    }
    column = { ...next, parts: [], dirty: new Set(next.sections.keys()), since: performance.now(), built: !!column?.built }
    this.columns.set(key, column)
    // neighbours built without this column can now show their border properly
    for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const other = this.columns.get(`${next.x + dx},${next.z + dz}`)
      if (other?.built) other.sections.forEach((s, n) => other.dirty.add(n))
    }
  }

  remove (x, z) {
    if (this.columns.delete(`${x},${z}`)) postMessage({ type: 'remove', id: this.id, x, z })
  }

  touch (column, n) {
    column.dirty.add(n)
  }

  // [x, y, z, state, ...]
  change (list) {
    for (let i = 0; i < list.length; i += 4) {
      const x = list[i]
      const z = list[i + 2]
      const column = this.columns.get(`${x >> 4},${z >> 4}`)
      if (!column) continue
      const y = list[i + 1] - column.minY
      const n = y >> 4
      const section = column.sections[n]
      if (!section) continue
      if (typeof section.blocks === 'number') section.blocks = new Uint16Array(4096).fill(section.blocks)
      section.blocks[((y & 15) << 8) | ((z & 15) << 4) | (x & 15)] = list[i + 3]
      // the block, and every section that borders on it
      for (const dx of edge(x & 15)) {
        for (const dz of edge(z & 15)) {
          const other = dx || dz ? this.columns.get(`${(x >> 4) + dx},${(z >> 4) + dz}`) : column
          if (!other) continue
          for (const dy of edge(y & 15)) if (other.sections[n + dy]) other.dirty.add(n + dy)
          other.urgent = true
        }
      }
    }
  }

  // the dirty column that should be built next, with how urgent it is
  next (now) {
    let best = null
    let score = Infinity
    let soon = false
    for (const column of this.columns.values()) {
      if (!column.dirty.size || column.stale) continue
      const { x, z } = column
      const distance = (x - this.focus[0]) ** 2 + (z - this.focus[1]) ** 2
      // Wait for the neighbours, else the border is built (and uploaded) twice. Close by, not for
      // long; far away the outermost ring is normally never built at all.
      // recorded terrain is all there at once, its edge has nothing to wait for
      const patience = !this.url ? 500 : Math.max(Math.abs(x - this.focus[0]), Math.abs(z - this.focus[1])) <= 2 ? 1500 : 20000
      if (!column.built && now - column.since < patience && ![[-1, 0], [1, 0], [0, -1], [0, 1]].every(([dx, dz]) => this.columns.has(`${x + dx},${z + dz}`))) {
        soon = true
        continue
      }
      // the same for neighbours that are still to come with their new numbers
      if (now - column.since < 5000 && [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([dx, dz]) => this.columns.get(`${x + dx},${z + dz}`)?.stale)) {
        soon = true
        continue
      }
      const rank = column.urgent ? distance - 10000 : distance
      if (rank < score) { score = rank; best = column }
    }
    return { column: best, score, soon }
  }

  build (column) {
    const around = (dx, dz) => this.columns.get(`${column.x + dx},${column.z + dz}`)
    for (const n of column.dirty) column.parts[n] = this.look.mesher.section(column, around, n)
    column.dirty.clear()
    column.built = true
    column.urgent = false
    const count = column.sections.length
    const message = { type: 'column', stamp: this.look.stamp, id: this.id, x: column.x, z: column.z, minY: column.minY, count }
    const transfer = []
    for (const pass of PASSES) {
      const surface = join(column.parts.map((p) => p?.[pass]), count)
      message[pass] = surface
      if (surface) transfer.push(...Object.values(surface).map((a) => a.buffer))
    }
    message.mask = column.sections.map((s, n) => column.parts[n]?.mask ?? null)
    message.body = column.sections.map((s, n) => column.parts[n]?.body ?? null)
    // sections without blocks can be looked through in every direction
    message.visibility = new Uint32Array(count * 2)
    for (let n = 0; n < count; n++) message.visibility.set(column.parts[n]?.visibility ?? [0xffffffff, 0xf], n * 2)
    // the page lights mobs with these
    message.light = column.sections.map((s) => s.light)
    transfer.push(message.visibility.buffer)
    postMessage(message, transfer)
  }
}

const PASSES = ['solid', 'cutout', 'blend', 'skin']
const edge = (v) => v === 0 ? [0, -1] : v === 15 ? [0, 1] : [0]

// all sections of a column in one piece of geometry; `ranges` says where each section's indices are
function join (parts, count) {
  const present = parts.filter(Boolean)
  if (!present.length) return null
  const quads = present.reduce((n, p) => n + p.quads, 0)
  const out = { pos: new Int16Array(quads * 16), uv: new Int16Array(quads * 8), color: new Uint8Array(quads * 16), light: new Uint8Array(quads * 16), index: new Uint32Array(quads * 6), ranges: new Int32Array(count * 2) }
  let at = 0
  for (let n = 0; n < parts.length; n++) {
    const p = parts[n]
    if (!p) continue
    out.pos.set(p.pos, at * 16)
    out.uv.set(p.uv, at * 8)
    out.color.set(p.color, at * 16)
    out.light.set(p.light, at * 16)
    out.ranges[n * 2] = at * 6
    out.ranges[n * 2 + 1] = p.quads * 6
    at += p.quads
  }
  for (let q = 0; q < quads; q++) {
    const v = q * 4
    out.index.set([v, v + 1, v + 2, v, v + 2, v + 3], q * 6)
  }
  return out
}

// for the figures on the page
const spent = { ms: 0, columns: 0, bytes: 0 }
setInterval(() => {
  if (!spent.bytes && !spent.columns) return
  postMessage({ type: 'stat', ...spent })
  spent.ms = spent.columns = spent.bytes = 0
}, 500)

// one column at a time, so that messages get in between
const channel = new MessageChannel()
channel.port1.onmessage = () => {
  working = false
  const now = performance.now()
  let best = null
  let world = null
  let score = Infinity
  let soon = false
  for (const w of worlds.values()) {
    const next = w.next(now)
    soon ||= next.soon
    if (next.column && next.score < score) { best = next.column; score = next.score; world = w }
  }
  if (best) {
    const started = performance.now()
    try {
      world.build(best)
      spent.columns++
    } catch (err) {
      console.error(err)
      best.dirty.clear()
    }
    spent.ms += performance.now() - started
    schedule()
  } else if (soon) setTimeout(schedule, 100)
}
function schedule () {
  if (working) return
  working = true
  channel.port2.postMessage(0)
}

self.onmessage = ({ data }) => {
  if (data.type === 'open') {
    options = data.options ?? options
    newest = data.stamp
    for (const look of looks.values()) look.then((l) => { l.mesher = createMesher(l.blocks, options) })
    worlds.set(data.id, new World(data.id, data.url, data.stamp, data.moves))
  } else if (data.type === 'focus') {
    const world = worlds.get(data.id)
    if (world) world.bot = [data.x, data.z]
  } else if (data.type === 'feed') {
    worlds.get(data.id)?.receive(data.data)
  } else if (data.type === 'camera') {
    worlds.get(data.id)?.look(data.at)
  } else if (data.type === 'close') {
    worlds.get(data.id)?.close()
    worlds.delete(data.id)
    tidy()
  } else if (data.type === 'block') {
    newest = data.stamp
    lookFor(data.stamp).then(({ mesher }) => {
      const parts = mesher.single(data.state)
      const message = { type: 'block', key: data.key }
      for (const pass of PASSES) message[pass] = join([parts[pass]], 1)
      postMessage(message)
      tidy()
    })
  }
}
