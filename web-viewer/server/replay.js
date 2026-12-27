// The last seconds before a death, for the dashboard to play again. The server keeps what the
// bot reported lately; when the bot dies this goes to a file with the terrain around the place.
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const { dataDir } = require('../../shared/config')

const SECONDS = 20
const MAX_FRAMES = 5000 // whatever the time says
const RADIUS = 4 // chunks of terrain around the death
const MAX_FILE = 4 << 20 // packed; larger recordings lose terrain
const MAX_FILES = 30
const MAX_TOTAL = 48 << 20

const dir = path.join(dataDir, 'replays')
const file = (id) => path.join(dir, `${id}.json.gz`)

function list () {
  try {
    return fs.readdirSync(dir).map((name) => /^(\d+)\.json\.gz$/.exec(name)?.[1]).filter(Boolean).map(Number).sort((a, b) => b - a)
  } catch {
    return []
  }
}

// the oldest go first
function prune () {
  let total = 0
  list().forEach((id, n) => {
    total += fs.statSync(file(id)).size
    if (n >= MAX_FILES || total > MAX_TOTAL) fs.rmSync(file(id), { force: true })
  })
}

// what the game's picture and the hearts and hotbar need of a state
const HUD = ['online', 'mode', 'health', 'food', 'xp', 'xpProgress', 'pos', 'dimension', 'time', 'rain', 'precipitation', 'moon', 'uuid', 'skin', 'held', 'armor', 'offhand', 'hotbar', 'armorPoints', 'air', 'effects']
const slim = (state) => Object.fromEntries(HUD.filter((k) => state[k] !== undefined).map((k) => [k, state[k]]))

class Recorder {
  constructor () {
    this.saved = 0
    this.reset()
  }

  reset () {
    this.frames = [] // { at, m }
    // everything as it was before the first frame
    this.base = { tick: null, entities: new Map(), state: null, cracks: new Map(), lids: new Set() }
  }

  // called with every report, before the world takes it over
  note (m, world, now = Date.now()) {
    if (m.t === 'world') return this.reset()
    if (m.t === 'b') {
      // with the blocks that were there before, to be able to go back
      const l = []
      const was = []
      for (let i = 0; i < m.l.length; i += 4) {
        const [x, y, z, state] = m.l.slice(i, i + 4)
        const old = world.stateAt(x, y, z)
        if (old === undefined) continue
        l.push(x, y, z, state)
        was.push(x, y, z, old)
      }
      if (l.length) this.frames.push({ at: now, m: { t: 'b', l, was } })
    } else if (m.t === 'state') {
      this.frames.push({ at: now, m: { t: 'state', state: slim(m.state) } })
    } else if (['k', 'swing', 'hurt', 'dead', 'crack', 'lid'].includes(m.t)) this.frames.push({ at: now, m })
    else return
    while (this.frames.length && (now - this.frames[0].at > SECONDS * 1000 || this.frames.length > MAX_FRAMES)) this.fold(this.frames.shift().m)
  }

  fold (m) {
    const { base } = this
    if (m.t === 'state') base.state = m.state
    else if (m.t === 'crack') {
      if (m.stage < 0) base.cracks.delete(m.id)
      else base.cracks.set(m.id, m)
    } else if (m.t === 'k') {
      const { a, e, g, s, reset, ...self } = m
      base.tick = self
      if (reset) base.entities.clear()
      const entity = (id) => base.entities.get(id) ?? base.entities.set(id, {}).get(id)
      for (const info of a ?? []) entity(info.id).info = info
      for (const move of e ?? []) entity(move[0]).move = move
      for (const id of g ?? []) base.entities.delete(id)
    }
  }

  // the bot died: keep it. Resolves to the recording's id, null if there was nothing to keep
  save (world, now = Date.now()) {
    const { base, frames } = this
    const first = base.tick ?? frames.find((f) => f.m.t === 'k')?.m
    if (!first || now - this.saved < 3000) return Promise.resolve(null)
    this.saved = now
    const last = frames.findLast((f) => f.m.t === 'k')?.m ?? first
    const [cx, cz] = [Math.floor(last.p[0] / 16), Math.floor(last.p[2] / 16)]
    const near = (radius) => [...world.columns.values()].filter((e) => Math.max(Math.abs(e.x - cx), Math.abs(e.z - cz)) <= radius)
    const columns = (radius) => near(radius).map((e) => world.pack(e).toString('base64'))
    const { states } = world
    const shown = ({ m }) => {
      if (states && m.t === 'b') return { ...m, l: states.list(m.l), was: states.list(m.was) }
      if (states && m.t === 'k' && m.a) return { ...m, a: m.a.map(states.info) }
      return m
    }
    const data = {
      version: 1,
      // the numbers in here are those of the pictures of today
      ...(states && { mods: world.blocks() }),
      time: now,
      dimension: world.dimension,
      minY: world.minY,
      height: world.height,
      base: { tick: first, entities: [...base.entities.values()].filter((e) => e.info && e.move).map((e) => states ? { ...e, info: states.info(e.info) } : e), state: base.state, cracks: [...base.cracks.values()] },
      frames: frames.map(shown),
      columns: columns(RADIUS),
      signs: near(RADIUS).map((e) => world.signs(e)).filter(Boolean)
    }
    // the next death starts from here
    while (this.frames.length) this.fold(this.frames.shift().m)
    let packed = zlib.gzipSync(JSON.stringify(data), { level: 4 })
    if (packed.length > MAX_FILE) {
      data.columns = columns(1)
      packed = zlib.gzipSync(JSON.stringify(data), { level: 4 })
    }
    if (packed.length > MAX_FILE) return Promise.resolve(null)
    return fs.promises.mkdir(dir, { recursive: true })
      .then(() => fs.promises.writeFile(`${file(now)}.tmp`, packed))
      .then(() => fs.promises.rename(`${file(now)}.tmp`, file(now)))
      .then(() => { prune(); return now })
  }
}

// which death of the log has a recording: both are stamped as the bot dies, on the same machine
function mark (deaths) {
  const ids = list()
  return deaths.map((d) => {
    const replay = ids.find((id) => Math.abs(id - d.time) < 5000)
    return replay ? { ...d, replay } : d
  })
}

// only ids that are in the folder are ever opened
const find = (id) => list().includes(id) ? path.resolve(file(id)) : null

module.exports = { Recorder, mark, find, list }
