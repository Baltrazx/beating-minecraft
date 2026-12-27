// The viewer server: receives what bots report (see publish.js) and shows it to browsers.
//   node web-viewer/server.js dashboard   public page of the main bot (mc.baltraz.dev)
//   node web-viewer/server.js arena       all bots on the test server (testmc.baltraz.dev)
// Strictly view only: bots never read from us. The only thing taken from a browser is the chunk its
// free camera is at (two integers), which only decides what this server sends back.
const net = require('net')
const path = require('path')
const http = require('http')
const express = require('express')
const { WebSocketServer } = require('ws')
const config = require('../shared/config')
const { reader } = require('./protocol')
const World = require('./server/world')
const records = require('./server/records')
const skins = require('./server/skins')
const replays = require('./server/replay')
const { Pictures } = require('./server/pictures')

const mode = process.argv[2] === 'arena' ? 'arena' : 'dashboard'
const env = process.env
const FEED_PORT = Number(mode === 'arena' ? env.VIEWER_ARENA_FEED || 3011 : env.VIEWER_DASHBOARD_FEED || 3010)
const WEB_PORT = Number(env.WEB_PORT || (mode === 'arena' ? 3001 : config.webPort))
const WEB_HOST = mode === 'arena' ? '127.0.0.1' : config.webHost
const RADIUS = Number(env.VIEW_DISTANCE || (mode === 'arena' ? 5 : config.viewDistance))
const MAX_VIEWERS = mode === 'arena' ? 40 : 20
const MAX_SOCKETS = 600 // two per visible bot plus one per page, only a guard against floods
const MAX_MAPS = 256
const dist = path.resolve(env.DIST_DIR || path.join(__dirname, 'dist'))

const pictures = new Pictures(dist)
const bots = new Map() // name ('' for the dashboard's bot) -> Bot
const pages = new Set()
let sockets = 0

const send = (ws, data) => ws.readyState === 1 && ws.send(data)
const json = (ws, message) => send(ws, JSON.stringify(message))
const broadcast = (message) => {
  if (!pages.size) return
  const text = JSON.stringify(message)
  for (const ws of pages) send(ws, text)
}

class Bot {
  constructor (key) {
    this.key = key
    this.world = new World(() => pictures.blocks)
    this.live = new Set()
    this.watchers = new Set() // world sockets
    this.thoughts = []
    this.events = []
    this.debug = null
    this.maps = new Map() // id -> message, pictures of maps in item frames
    this.seen = Date.now() // when the bot last reported
    this.gone = null // since when its connection is gone
    this.state = { online: false }
    this.info = {}
    this.entities = new Map() // id -> { info, move }
    // only the public page plays deaths again
    this.recorder = mode === 'dashboard' ? new replays.Recorder() : null
    this.tick = null
    this.name = key
  }

  // what was reported about the bot itself; the terrain stays, it belongs to the world
  forget () {
    this.state = { online: false }
    this.thoughts = []
    this.events = []
    this.info = {}
    this.debug = null
    this.maps.clear()
    this.window = null
    this.tick = null
    this.entities.clear()
    this.seen = Date.now()
  }

  relay (text) {
    for (const ws of this.live) {
      // a slow browser misses ticks instead of piling them up
      if (ws.bufferedAmount < 1 << 20) send(ws, text)
      else if (ws.bufferedAmount > 8 << 20) ws.terminate()
    }
  }

  message (m, raw) {
    this.seen = Date.now()
    switch (m.t) {
      case 'k': {
        this.tick = m
        let changed = false
        for (const info of m.a ?? []) {
          // the address of a skin is replaced by the hash this server serves it under
          if (info.skin) {
            info.skin = skins.register(info.skin)
            changed = true
          }
          this.entity(info.id).info = info
        }
        this.recorder?.note(m, this.world)
        for (const move of m.e ?? []) this.entity(move[0]).move = move
        for (const id of m.g ?? []) this.entities.delete(id)
        if (!this.live.size) return
        if (this.world.states && m.a) return this.relay(JSON.stringify({ ...m, a: m.a.map(this.world.states.info) }))
        return this.relay(changed ? JSON.stringify(m) : raw.toString())
      }
      case 'swing':
      case 'hurt':
      case 'dead':
      case 'crack':
        this.recorder?.note(m, this.world)
        if (m.t === 'dead' && m.id === -1) this.down = true
        // the bot itself: the terrain is still the one it died in
        if (m.t === 'dead' && m.id === -1) this.recorder?.save(this.world).catch((err) => console.log(`Replay not saved: ${err.code ?? err.message}`))
        return this.relay(raw.toString())
      case 'map':
        if (m.reset) this.maps.clear()
        else {
          if (!this.maps.has(m.id) && this.maps.size >= MAX_MAPS) this.maps.delete(this.maps.keys().next().value)
          this.maps.set(m.id, raw.toString())
        }
        return this.relay(raw.toString())
      case 'signs':
        return this.world.setSigns(m.x, m.z, m.list, m.one)
      case 'debug':
        this.debug = raw.toString()
        return this.relay(this.debug)
      case 'event':
        this.events.push(m.entry)
        if (this.events.length > 50) this.events.shift()
        if (mode === 'dashboard') broadcast(m)
        return
      case 'events':
        this.events = m.list.slice(-50)
        if (mode === 'dashboard') broadcast(m)
        return
      case 'b':
        this.recorder?.note(m, this.world) // before the change: it keeps what was there
        this.world.change(m.l)
        return this.toWatchers(this.world.states ? JSON.stringify({ ...m, l: this.world.states.list(m.l) }) : raw.toString(), m.l)
      case 'lid': {
        this.recorder?.note(m, this.world)
        const key = m.p.join()
        if (m.open) this.world.lids.add(key)
        else this.world.lids.delete(key)
        return this.toWatchers(raw.toString(), m.p)
      }
      case 'unload':
        return this.world.unload(m.x, m.z)
      case 'world':
        this.recorder?.note(m, this.world)
        this.world.reset(m)
        if (this.world.states) pictures.want(m.mods, this.world.states.missing)
        this.entities.clear()
        this.relay(JSON.stringify(this.hello()))
        for (const watcher of this.watchers) watcher.restart()
        return
      case 'state':
        if (!m.state.online) this.entities.clear()
        if (m.state.skin) m.state.skin = skins.register(m.state.skin)
        this.state = m.state
        if (m.state.online) this.recorder?.note(m, this.world)
        // respawning in the same world sends nothing else: the pictures have to get up again
        if (this.down && m.state.online && m.state.health > 0) {
          this.down = false
          this.relay(JSON.stringify({ t: 'alive', id: -1 }))
        }
        // a window that is open for a moment only: the arena's list goes out twice a second
        if (m.state.window) this.window = { value: m.state.window, at: Date.now() }
        if (mode === 'dashboard') broadcast({ t: 'state', state: m.state })
        return
      case 'thought':
        this.thoughts.push(m.entry)
        if (this.thoughts.length > 100) this.thoughts.shift()
        if (mode === 'dashboard') broadcast(m)
        return
      case 'thoughts':
        this.thoughts = m.list.slice(-100)
        if (mode === 'dashboard') broadcast(m)
        return
      case 'info':
      case 'weak':
        this.info[m.t] = m.value
    }
  }

  entity (id) {
    let e = this.entities.get(id)
    if (!e) this.entities.set(id, e = { info: null, move: null })
    return e
  }

  toWatchers (text, list) {
    for (const watcher of this.watchers) {
      // only for columns the browser has
      for (let i = 0; i < list.length; i += 4) {
        if (watcher.sent.has(`${list[i] >> 4},${list[i + 2] >> 4}`)) {
          send(watcher.ws, text)
          break
        }
      }
    }
  }

  hello () {
    return { t: 'world', dimension: this.world.dimension, minY: this.world.minY, height: this.world.height, generation: this.world.generation, assets: pictures.stamp, world: this.world.reported ? `${this.world.dimension}/${this.world.seed}` : undefined }
  }

  snapshot () {
    const all = [...this.entities.values()].filter((e) => e.info && e.move)
    const { states } = this.world
    return this.tick && { ...this.tick, a: all.map((e) => states ? states.info(e.info) : e.info), e: all.map((e) => e.move), g: [], reset: true }
  }
}

// ---- the pictures ----
const news = () => ({ t: 'assets', stamp: pictures.stamp, building: pictures.building })
pictures.on('building', () => broadcast(news()))
// Pages exchange them without loading again. A page gets the word before any column with new numbers.
pictures.on('change', () => {
  console.log(`New pictures for the pages (${pictures.stamp})`)
  broadcast(news())
  for (const bot of bots.values()) {
    bot.world.renumber()
    for (const { ws } of bot.watchers) json(ws, { t: 'assets', stamp: pictures.stamp, again: !!bot.world.mods })
    if (bot.world.states) pictures.want(bot.world.mods, bot.world.states.missing)
  }
})

// ---- the bots' side ----
const feeds = net.createServer((socket) => {
  let bot = null
  const drop = () => {
    if (!bot || bot.socket !== socket) return
    bot.socket = null
    bot.gone = Date.now()
    if (mode !== 'arena') {
      bot.message({ t: 'state', state: { ...bot.state, online: false, disconnected: true } })
    }
  }
  const hello = (m) => {
    if (m.role !== (mode === 'arena' ? 'arena' : 'main')) return socket.destroy()
    const key = mode === 'arena' ? String(m.name) : ''
    let next = bots.get(key)
    if (!next) bots.set(key, next = new Bot(key))
    if (next.socket && next.socket !== socket) next.socket.destroy()
    // on the arena a name is taken again by the next test run: nothing said about the last one holds
    // for it, and a publisher that only lost its connection sends all of this again
    if (mode === 'arena' && next.socket !== socket) next.forget()
    next.socket = socket
    next.gone = null
    if (m.name) next.name = m.name
    bot = next
  }
  const read = reader(
    (m, raw) => m.t === 'hello' ? hello(m) : bot && bot.socket === socket && bot.message(m, raw),
    (meta, parts) => {
      if (!bot || bot.socket !== socket) return
      bot.world.load(meta, parts)
    })
  socket.on('data', (data) => {
    try {
      read(data)
    } catch (err) {
      console.log(`Bad data from a bot: ${err.message}`)
      socket.destroy()
    }
  })
  socket.on('error', () => {})
  socket.on('close', drop)
})

// a bot that left stays on the arena page for a while, marked as disconnected
const KEEP_GONE = Number(env.KEEP_GONE || 300) * 1000
setInterval(() => {
  if (mode !== 'arena') return
  for (const bot of bots.values()) {
    if (bot.gone && Date.now() - bot.gone > KEEP_GONE) remove(bot)
  }
}, 5000)

function remove (bot) {
  bots.delete(bot.key)
  bot.world.clear()
  for (const ws of [...bot.live, ...[...bot.watchers].map((w) => w.ws)]) ws.close()
}

// ---- the browsers' side ----
const app = express()
app.disable('x-powered-by')
app.get('/', (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(dist, `${mode}.html`)))
app.use(express.static(dist, { index: false, maxAge: 0 }))
app.get('/skins/:file', async (req, res) => {
  const picture = await skins.picture(req.params.file.replace(/\.png$/, ''))
  if (!picture) return res.status(404).end()
  res.set('Cache-Control', 'public, max-age=86400').type('png').send(picture)
})

if (mode === 'dashboard') {
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
  app.get('/api/history', (req, res) => {
    const history = records.list()
    res.json({ ...history, deaths: replays.mark(history.deaths) })
  })
  app.get('/api/replay/:id', (req, res) => {
    const found = replays.find(Number(req.params.id))
    if (!found) return res.status(404).json(null)
    res.sendFile(found, { headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, dotfiles: 'allow' })
  })
  app.get('/api/insights', (req, res) => res.json({ weakSpots: require('./server/weak')(bots.get('')?.info.weak) }))
  app.get('/api/run/:id', (req, res) => {
    const run = records.run(Number(req.params.id))
    if (run) res.json(run)
    else res.status(404).json(null)
  })
}

// run statistics, from the bot or, while it is not running, from its files
function details () {
  const live = bots.get('')?.info.info
  const file = !live && records.stats()
  const info = live ?? (file && { stats: { ...file, lastDeaths: undefined }, tools: [], run: { ...file.run, splits: records.current()?.splits ?? {}, partial: false } })
  return info && { t: 'info', ...info, best: records.best() }
}

const server = http.createServer(app)
const wss = new WebSocketServer({ noServer: true, maxPayload: 64, perMessageDeflate: false })

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x')
  const kind = url.pathname.replace(/^\/ws\//, '')
  if (!['page', 'live', 'world'].includes(kind) || sockets >= MAX_SOCKETS || (kind === 'page' && pages.size >= MAX_VIEWERS)) return socket.destroy()
  const bot = bots.get(mode === 'arena' ? url.searchParams.get('bot') ?? '' : '')
  wss.handleUpgrade(req, socket, head, (ws) => {
    sockets++
    ws.on('close', () => sockets--)
    ws.on('error', () => {})
    // view only: the world socket alone listens, and only for where the camera is
    if (kind !== 'world') ws.on('message', () => {})
    ws.alive = true
    ws.on('pong', () => { ws.alive = true })
    if (kind === 'page') page(ws)
    else if (!bot && mode === 'arena') ws.close()
    else {
      const target = bot ?? placeholder()
      if (kind === 'live') live(ws, target)
      else watch(ws, target, url.searchParams.get('r'))
    }
  })
})

// the dashboard can be opened before the bot has ever connected
function placeholder () {
  const bot = new Bot('')
  bots.set('', bot)
  return bot
}

function page (ws) {
  pages.add(ws)
  ws.on('close', () => pages.delete(ws))
  json(ws, news())
  if (mode === 'arena') return json(ws, { t: 'bots', bots: list() })
  const bot = bots.get('')
  json(ws, { t: 'thoughts', list: bot?.thoughts ?? [] })
  json(ws, { t: 'events', list: bot?.events ?? [] })
  const stats = !bot?.socket && records.stats()
  json(ws, { t: 'state', state: bot?.socket ? bot.state : { online: false, goals: [], world: stats?.world, containers: [] } })
  const info = details()
  if (info) json(ws, info)
}

function live (ws, bot) {
  json(ws, bot.hello())
  const snapshot = bot.snapshot()
  if (snapshot) json(ws, snapshot)
  if (bot.debug) send(ws, bot.debug)
  for (const map of bot.maps.values()) send(ws, map)
  bot.live.add(ws)
  ws.on('close', () => bot.live.delete(ws))
}

// "x,z" of the chunk the free camera is at, or "" for none. Anything else is ignored.
const CAMERA = /^(-?[0-9]{1,7}),(-?[0-9]{1,7})$/

// Chunks around one centre, the free camera while it is away from the bot and the bot otherwise:
// whatever the browser does not have yet, nearest first. The rest it has is taken away again, so it
// never holds more than one render distance.
function watch (ws, bot, wanted) {
  // the browser says how far it wants to see
  const radius = Math.max(2, Math.min(12, Number(wanted) || RADIUS))
  let camera = null
  let messages = 0
  const calm = setInterval(() => { messages = 0 }, 1000)
  ws.on('message', (data) => {
    if (++messages > 20) return ws.terminate() // a page sends at most a few a second
    const text = String(data)
    const at = CAMERA.exec(text)
    // applied at the next update, so no more often than that
    if (at) camera = [Number(at[1]), Number(at[2])]
    else if (text === '') camera = null
  })
  const watcher = {
    ws,
    sent: new Map(), // "x,z" -> revision
    restart () {
      watcher.sent.clear()
      json(ws, bot.hello())
    },
    update () {
      if (ws.readyState !== 1) return
      const at = bot.tick?.p
      const centre = camera ?? (at && [Math.floor(at[0] / 16), Math.floor(at[2] / 16)])
      if (!centre) return
      const [cx, cz] = centre
      const gone = []
      for (const key of watcher.sent.keys()) {
        const [x, z] = key.split(',').map(Number)
        if (bot.world.columns.has(key) && Math.max(Math.abs(x - cx), Math.abs(z - cz)) <= radius + 1) continue
        watcher.sent.delete(key)
        gone.push([x, z])
      }
      if (gone.length) json(ws, { t: 'unload', columns: gone })
      const wanted = []
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          const key = `${cx + dx},${cz + dz}`
          const entry = bot.world.columns.get(key)
          if (!entry) continue
          const relit = entry.changed && Date.now() - entry.changed > 700
          if (watcher.sent.get(key) === entry.revision && !relit) continue
          if (relit) {
            entry.changed = 0
            entry.revision++
          }
          wanted.push([dx * dx + dz * dz, key, entry])
        }
      }
      wanted.sort((a, b) => a[0] - b[0])
      const start = Date.now()
      for (const [, key, entry] of wanted) {
        if (ws.bufferedAmount > 1 << 20 || Date.now() - start > 30) break
        send(ws, bot.world.pack(entry))
        const signs = bot.world.signs(entry)
        if (signs) json(ws, signs)
        // lids that are open in this column
        for (const lid of bot.world.lids) {
          const p = lid.split(',').map(Number)
          if (`${p[0] >> 4},${p[2] >> 4}` === key) json(ws, { t: 'lid', p, open: true })
        }
        watcher.sent.set(key, entry.revision)
      }
    }
  }
  bot.watchers.add(watcher)
  ws.on('close', () => {
    clearInterval(calm)
    bot.watchers.delete(watcher)
  })
  json(ws, bot.hello())
  watcher.update()
}

setInterval(() => {
  for (const bot of bots.values()) {
    for (const watcher of bot.watchers) watcher.update()
  }
}, 150)

// what a bot is doing right now, as the page shows it
function status (bot) {
  if (bot.gone) return 'disconnected'
  if (!bot.state.online) return 'connecting'
  if (bot.state.health <= 0) return 'dead'
  // a bot reports at least every 200 ms; silence means it hangs
  if (Date.now() - bot.seen > 3000) return 'stale'
  return 'live'
}

// the arena's list of bots with their HUD data
function list () {
  return [...bots.values()]
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
    .map((b) => {
      const state = status(b)
      const window = b.state.window ?? (b.window && Date.now() - b.window.at < 1000 ? b.window.value : null)
      return { ...b.state, window, containers: undefined, name: b.name, status: state, silent: state === 'live' || state === 'dead' ? 0 : Math.round((Date.now() - (b.gone ?? b.seen)) / 1000), thought: b.thoughts.at(-1)?.text ?? null, thoughtAt: b.thoughts.at(-1)?.time, events: b.events.slice(-6) }
    })
}

if (mode === 'arena') {
  let last = ''
  setInterval(() => {
    if (!pages.size) return (last = '')
    const text = JSON.stringify({ t: 'bots', bots: list() })
    if (text === last) return
    last = text
    for (const ws of pages) send(ws, text)
  }, 500)
} else {
  let last = ''
  setInterval(() => {
    if (!pages.size) return (last = '')
    const info = details()
    const text = info && JSON.stringify(info)
    if (!text || text === last) return
    last = text
    for (const ws of pages) send(ws, text)
  }, 2000)
}

// drop connections whose browser has vanished
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue }
    ws.alive = false
    ws.ping()
  }
}, 30000)

feeds.listen(FEED_PORT, '127.0.0.1')
server.listen(WEB_PORT, WEB_HOST, () => console.log(`${mode} viewer on http://${WEB_HOST}:${WEB_PORT}, bots report to port ${FEED_PORT}`))
