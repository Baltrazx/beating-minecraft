// All bots on the test server in a grid, each with its own camera. One WebGL context draws them
// all, so there can be any number; only tiles on screen are connected and drawn.
// Keys: arrows switch bots while one fills the page, Esc leaves it; 1/2/3 camera, B, C, O switches.
const { loadAssets } = require('./assets')
const { View, createRenderer } = require('./scene/view')
const { perf } = require('./ui/perf')
const { el, slots, bubbles, age, stopwatch, DIMENSIONS } = require('./ui/ui')
const { controls } = require('./ui/controls')
const { createWindow } = require('./ui/window')
const { bossBars } = require('./ui/boss')
const { assetNews } = require('./ui/notice')
const { settings } = require('./settings')
const { flyPad } = require('./scene/camera')

const MODES = { third: '3rd', first: '1st', free: 'Free' }
const LOOKING = 'Mouse: look · WASD, Space, Shift: fly · Wheel: speed · Esc or F: release'
const HELP = { free: 'Drag: rotate · Right drag: pan · Wheel: zoom · WASD, Space, Shift: fly · F: mouse look · G: follow bot', third: 'Mouse wheel: distance · double click: full page', first: '' }
const STATUS = { connecting: 'Connecting', live: 'Live', dead: 'Dead', disconnected: 'Disconnected', stale: 'No data' }

const grid = document.getElementById('grid')
const status = document.getElementById('status')
const tiles = new Map()
let assets = null
let renderer = null
let hovered = null
let selected = null // clicked last: gets the keyboard without the pointer on it
let full = null
let order = window.localStorage.getItem('viewer.order') || 'name'
let pinned = new Set(JSON.parse(window.localStorage.getItem('viewer.pinned') || '[]'))
let showEvents = window.localStorage.getItem('viewer.events') !== 'false'
let bots = []
const modes = new Map() // name -> camera mode, for tiles that are rebuilt
let looking = null // the tile that has the mouse in mouse look
let releasedAt = 0

const active = () => looking ?? full ?? hovered ?? selected

function createTile (name) {
  const badge = el('span', { className: 'badge' })
  const health = el('span', { className: 'hp' })
  const food = el('span', { className: 'food' })
  const more = el('span', { className: 'more' })
  const air = el('div', { className: 'air', title: 'Air' })
  air.hidden = true
  const info = el('div', { className: 'info' })
  const run = el('div', { className: 'info' })
  const goal = el('div', { className: 'goal' })
  const thought = el('div', { className: 'thought' })
  const effects = el('div', { className: 'effects' })
  const outdated = el('div', { className: 'outdated' })
  const rows = { hotbar: el('div', { className: 'row' }), main: el('div', { className: 'row' }), worn: el('div', { className: 'row' }) }
  const events = el('ol', { className: 'events' })
  const root = el('div', { className: 'tile' })
  // the mouse works on this layer, the picture itself is on the shared canvas behind it
  const surface = el('div', { className: 'surface' })
  const help = el('div', { className: 'help' })
  const veil = el('div', { className: 'veil' })
  const boss = el('div', { className: 'boss' })
  boss.hidden = true
  const tile = { name, root, view: null, state: null, visible: false, mode: 'third', box: null }
  const window_ = createWindow('')
  const buttons = Object.entries(MODES).map(([id, label], n) => el('button', { type: 'button', textContent: label, title: `Camera (key ${n + 1})`, onclick: () => tile.setMode(id) }))
  tile.setMode = (mode) => {
    tile.mode = mode
    modes.set(name, mode)
    tile.view?.setMode(mode)
    Object.keys(MODES).forEach((id, n) => buttons[n].classList.toggle('on', id === mode))
    help.textContent = HELP[mode]
    root.dataset.mode = mode
  }
  const pin = el('button', { type: 'button', textContent: 'Pin', title: 'Keep at the front' })
  pin.classList.toggle('on', pinned.has(name))
  pin.onclick = () => {
    if (!pinned.delete(name)) pinned.add(name)
    pin.classList.toggle('on', pinned.has(name))
    window.localStorage.setItem('viewer.pinned', JSON.stringify([...pinned]))
    arrange()
  }
  const big = el('button', { type: 'button', textContent: 'Full', title: 'Fill the page (double click)', onclick: () => setFull(full === tile ? null : tile) })
  const pad = flyPad(() => { selected = tile })
  root.append(surface, veil, boss,
    el('div', { className: 'hud' }, el('div', {}, el('b', { textContent: name }), ' ', badge, ' ', health, ' ', food, ' ', more), air, outdated, info, run, goal, thought, rows.hotbar, rows.main, rows.worn, effects),
    events,
    el('div', { className: 'modes' }, ...buttons, pin, big), window_.node, pad, help)
  tile.setMode(modes.get(name) ?? 'third')
  root.addEventListener('mouselook', (e) => {
    looking = e.detail ? tile : null
    if (!e.detail) releasedAt = performance.now()
    help.textContent = e.detail ? LOOKING : HELP[tile.mode]
  })
  root.addEventListener('flyspeed', (e) => { help.textContent = `${LOOKING} · speed ${e.detail}` })
  root.addEventListener('pointerenter', () => { hovered = tile })
  root.addEventListener('pointerleave', () => { if (hovered === tile) hovered = null })
  root.addEventListener('pointerdown', () => { selected = tile })
  surface.addEventListener('dblclick', () => looking || setFull(full === tile ? null : tile))

  const set = (node, value) => { if (node.textContent !== value) node.textContent = value }
  tile.update = (s) => {
    tile.state = s
    bossBars(boss, s.online ? s.bosses : [])
    root.dataset.status = s.status
    set(badge, `${STATUS[s.status]}${s.silent ? ` ${age(s.silent)}` : ''}`)
    // a bot that is not reporting: what the card says is what it said last
    const old = s.status === 'disconnected' || s.status === 'stale'
    set(outdated, old && s.online ? `Offline · last values from ${age(s.silent)} ago` : '')
    // a new run under this name has nothing to show yet: not the last one's numbers
    if (!s.online && !old) {
      for (const node of [health, food, more, info, run, effects, ...Object.values(rows)]) node.replaceChildren()
      air.hidden = true
    }
    set(veil, s.status === 'disconnected' ? `Disconnected ${age(s.silent)} ago` : s.status === 'stale' ? `No data for ${age(s.silent)}` : s.status === 'dead' ? 'Dead' : s.online ? '' : 'Connecting…')
    if (s.online) {
      set(health, `${Math.ceil(s.health)} HP`)
      set(food, `${s.food} food`)
      set(more, [`XP ${s.xp ?? 0}`, s.armorPoints ? `armour ${s.armorPoints}` : ''].filter(Boolean).join(' · '))
      bubbles(air, s.air)
      set(info, `${DIMENSIONS[s.dimension] ?? s.dimension} · ${s.pos.join(' ')}`)
      set(effects, (s.effects ?? []).map((e) => `${e.name} ${e.level}`).join(', '))
      slots(rows.hotbar, s.hotbar, s.held)
      slots(rows.main, s.main)
      slots(rows.worn, [...s.armor, s.offhand])
    }
    // the clock stands still while nothing is heard from the bot
    const until = Date.now() - (old ? s.silent * 1000 : 0)
    const deaths = s.run?.deaths ?? 0
    set(run, s.online && s.run ? `Run ${stopwatch(Math.max(0, until - s.run.since) / 1000)} · ${deaths} death${deaths === 1 ? '' : 's'}` : '')
    set(goal, s.goal ? `Goal: ${s.goal}${s.goalSince ? ` (${stopwatch(Math.max(0, until - s.goalSince) / 1000)})` : ''}` : '')
    const said = s.thought && s.thoughtAt ? Math.round((until - s.thoughtAt) / 1000) : 0
    set(thought, s.thought ? `${s.thought}${said >= 30 ? ` (${age(said)} ago)` : ''}` : '')
    const key = s.events?.at(-1)?.time
    if (events.key !== key) {
      events.key = key
      events.replaceChildren(...(s.events ?? []).map((e) => el('li', { className: e.kind }, el('time', { textContent: new Date(e.time).toLocaleTimeString('en-GB') }), ` ${e.text}`)))
    }
    window_.show(s.online ? s.window : null)
    if (s.online) tile.view?.setState(s)
  }

  // the stream only runs while the tile is on screen
  tile.sync = () => {
    if (!assets) return
    if (tile.visible && !tile.view) {
      tile.view = new View(assets, name, surface)
      tile.view.setMode(tile.mode)
      tile.view.connect()
      if (tile.state?.online) tile.view.setState(tile.state)
    } else if (!tile.visible && tile.view) {
      tile.view.dispose()
      tile.view = null
    }
  }
  tile.watcher = new IntersectionObserver((entries) => {
    const entry = entries.at(-1) // several can be waiting, the newest counts
    tile.visible = entry.isIntersecting
    tile.sync()
  }, { root: grid })
  tile.sizes = new ResizeObserver(layout)
  tile.destroy = () => {
    tile.watcher.disconnect()
    tile.sizes.disconnect()
    tile.view?.dispose()
    if (hovered === tile) hovered = null
    if (selected === tile) selected = null
    if (full === tile) setFull(null)
    window_.close()
    root.remove()
  }
  grid.append(root)
  tile.watcher.observe(root)
  tile.sizes.observe(root)
  return tile
}

// tile positions within the scrolled grid, measured when the layout changes only
function layout () {
  for (const tile of tiles.values()) tile.box = [tile.root.offsetLeft, tile.root.offsetTop, tile.root.clientWidth, tile.root.clientHeight]
}

function setFull (tile) {
  full?.root.classList.remove('full')
  full = tile
  tile?.root.classList.add('full')
  grid.classList.toggle('one', !!tile)
  if (tile) grid.scrollTop = 0
  layout()
}

const RANK = { dead: 0, stale: 1, disconnected: 2, connecting: 3, live: 4 }
function sorted () {
  const list = [...bots]
  if (order === 'status') list.sort((a, b) => RANK[a.status] - RANK[b.status])
  if (order === 'health') list.sort((a, b) => (a.health ?? 99) - (b.health ?? 99))
  return list.sort((a, b) => pinned.has(b.name) - pinned.has(a.name))
}

let arranged = ''
function arrange () {
  const names = sorted().map((b) => b.name).filter((name) => tiles.has(name))
  const key = names.join()
  if (key === arranged) return
  arranged = key
  for (const name of names) grid.append(tiles.get(name).root)
  grid.style.setProperty('--columns', Math.ceil(Math.sqrt(names.length || 1)))
  layout()
}

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return
  const tile = active()
  if (e.code === 'Space' && tile) e.preventDefault()
  const mode = { Digit1: 'third', Digit2: 'first', Digit3: 'free' }[e.code]
  if (mode && tile) tile.setMode(mode)
  if (e.code === 'KeyF' && tile?.mode === 'free' && !e.repeat) tile.view?.free.toggle()
  // Esc that releases the mouse does not also leave the full page
  if (e.code === 'Escape' && !looking && performance.now() - releasedAt > 300) setFull(null)
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.code]
  if (step && full && !looking) {
    e.preventDefault()
    const list = sorted().map((b) => tiles.get(b.name)).filter(Boolean)
    setFull(list[(list.indexOf(full) + step + list.length) % list.length])
  }
})

let size = [0, 0]
let previous = performance.now()
function animate (now) {
  requestAnimationFrame(animate)
  const passed = now - previous
  const dt = Math.min(0.1, passed / 1000)
  previous = now
  const [width, height] = size
  if (!width || !height) return
  renderer.adapt(passed)
  perf.start(renderer)
  const scroll = grid.scrollTop
  // the canvas rides along with the scrolled content and always covers what is visible
  const canvas = renderer.domElement
  canvas.style.transform = `translateY(${scroll}px)`
  renderer.setScissorTest(false)
  renderer.setClearColor(0x14161c)
  renderer.clear()
  renderer.setScissorTest(true)
  const keyboard = active()
  for (const tile of tiles.values()) {
    if (!tile.view || !tile.box) continue
    const [x, y, w, h] = tile.box
    if (!w || !h || y + h < scroll || y > scroll + height) continue
    tile.view.update(dt, now, w / h, keyboard === tile)
    const bottom = height - (y - scroll) - h
    renderer.setViewport(x, bottom, w, h)
    renderer.setScissor(x, bottom, w, h)
    tile.view.render(renderer, w / h)
  }
  perf.end(renderer, passed)
}

function start (value) {
  assets = value
  renderer = createRenderer()
  renderer.domElement.id = 'canvas'
  grid.prepend(renderer.domElement)
  new ResizeObserver(() => {
    size = [grid.clientWidth, grid.clientHeight]
    renderer.setSize(size[0], size[1], true)
    layout()
  }).observe(grid)
  for (const tile of tiles.values()) tile.sync()
  // for measurements and tests
  window.debugCamera = () => [...tiles.values()].find((t) => t.view)?.view.camera
  window.debugTiles = tiles
  window.debugRenderer = renderer
  requestAnimationFrame(animate)
}

function show (list) {
  bots = list
  const live = list.filter((b) => b.status !== 'disconnected').length
  status.textContent = list.length ? `${live} bot${live === 1 ? '' : 's'} on the test server` : 'No bots on the test server right now'
  const names = new Set(list.map((b) => b.name))
  for (const [name, tile] of tiles) {
    if (names.has(name)) continue
    tile.destroy()
    tiles.delete(name)
    arranged = ''
  }
  for (const b of list) {
    if (!tiles.has(b.name)) {
      tiles.set(b.name, createTile(b.name))
      arranged = ''
    }
    tiles.get(b.name).update(b)
  }
  arrange()
}

// ---- the page's own switches ----
const orderSelect = el('select', { ariaLabel: 'Sort by' }, ...[['name', 'Sort: name'], ['status', 'Sort: status'], ['health', 'Sort: health']].map(([value, label]) => el('option', { value, textContent: label })))
orderSelect.value = order
orderSelect.onchange = () => {
  order = orderSelect.value
  window.localStorage.setItem('viewer.order', order)
  arranged = ''
  arrange()
}
const eventsButton = el('button', { type: 'button', textContent: 'Events', title: 'What happened to each bot' })
const applyEvents = () => {
  eventsButton.classList.toggle('on', showEvents)
  grid.classList.toggle('events-on', showEvents)
}
eventsButton.onclick = () => {
  showEvents = !showEvents
  window.localStorage.setItem('viewer.events', String(showEvents))
  applyEvents()
}
applyEvents()
const bar = controls({ onDistance: () => { for (const tile of tiles.values()) tile.view?.reconnect() } })
bar.prepend(orderSelect, eventsButton)
document.querySelector('header').append(bar)

function connect () {
  const url = new URL('ws/page', location.href)
  url.protocol = url.protocol.replace('http', 'ws')
  const socket = new WebSocket(url)
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.t === 'bots') show(m.bots)
    else if (m.t === 'assets') assetNews(m)
  }
  socket.onclose = () => {
    status.textContent = 'Viewer server lost, retrying…'
    // what is on screen is old from now on
    for (const tile of tiles.values()) tile.root.dataset.status = 'stale'
    setTimeout(connect, 1000)
  }
}
connect()
// shared by all tiles, loaded once
loadAssets().then(start).catch((err) => {
  console.error(err)
  status.textContent = 'The 3D view could not be started. Is WebGL available?'
})
window.viewerSettings = settings
