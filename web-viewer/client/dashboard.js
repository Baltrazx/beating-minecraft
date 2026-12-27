// The public page of the main bot.
const { loadAssets } = require('./assets')
const { assetNews } = require('./ui/notice')
const { View, createRenderer } = require('./scene/view')
const { perf } = require('./ui/perf')
const { $, el, text, duration, stopwatch, DIMENSIONS, fill, slots, bubbles } = require('./ui/ui')
const { decorate } = require('./ui/pixels')
const { createRuns } = require('./ui/runs')
const insights = require('./ui/insights')
const { controlsTab } = require('./ui/controls')
const { showBrief } = require('./ui/brief')
const { bossBars } = require('./ui/boss')
const { Replay } = require('./scene/replay')
const { createWindow } = require('./ui/window')
const { settings, has } = require('./settings')
const { flyPad } = require('./scene/camera')

decorate()
const runs = createRuns({ onReplay: (death) => startReplay(death) })
const stage = $('view')
const scene = $('scene')

let view = null
let replay = null // of a death, in place of the live picture
let assets = null
let renderer = null
let mode = 'third'
let lastState = null
const botWindow = createWindow('hover')
stage.append(botWindow.node, flyPad())
const LOOKING = 'Mouse: look · WASD, Space, Shift: fly · Wheel: speed · Esc or F: release'
if (!has('distance')) settings.distance = 8
let looking = false
let releasedAt = 0

function setMode (next) {
  mode = next
  view?.setMode(mode)
  stage.dataset.mode = mode
  document.querySelectorAll('#modes button[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode))
}
// the help line only while the mouse is taken: everything else is in the Controls tab
scene.addEventListener('mouselook', (e) => {
  looking = e.detail
  if (!looking) releasedAt = performance.now()
  $('help').hidden = !looking
  text('help', LOOKING)
})
scene.addEventListener('flyspeed', (e) => { $('help').textContent = `${LOOKING} · speed ${e.detail}` })

// ---- nothing but the game ----
const toggleClean = () => document.body.classList.toggle('clean')
$('hide-ui').addEventListener('click', toggleClean)
$('show-ui').addEventListener('click', toggleClean)

// pinned, the goal box stays on screen with the rest hidden
function setPin (on) {
  const pin = $('pin')
  document.body.classList.toggle('pinned', on)
  pin.classList.toggle('on', on)
  pin.setAttribute('aria-pressed', on)
  pin.title = on ? 'Pinned: stays visible with the interface hidden' : 'Pin: keep this visible with the interface hidden'
  window.localStorage.setItem('viewer.pinGoal', on ? '1' : '')
}
$('pin').addEventListener('click', (e) => {
  setPin(!document.body.classList.contains('pinned'))
  if (e.detail) $('pin').blur()
})
setPin(!!window.localStorage.getItem('viewer.pinGoal'))

document.querySelectorAll('#modes button[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)))
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return
  const direct = { Digit1: 'third', Digit2: 'first', Digit3: 'free', Digit4: 'cine' }[e.code]
  if (direct) return setMode(direct)
  const open = !$('report').hidden
  if (e.code === 'KeyH' && !e.repeat && !open) return toggleClean()
  if (e.code === 'KeyF' && mode === 'free' && !e.repeat && !open) view?.free.toggle()
  if (e.code === 'Space' && !open) {
    if (mode === 'free') e.preventDefault()
    else if (replay && !e.target.closest('button')) {
      e.preventDefault()
      playPause()
    }
  }
  // the Esc that gives the mouse back does nothing else
  if (e.code === 'Escape' && !open && !looking && performance.now() - releasedAt > 300) {
    if (document.body.classList.contains('clean')) toggleClean()
    else if (replay) stopReplay()
  }
})

controlsTab($('tab-controls'), { onDistance: () => view?.reconnect() })

// ---- the picture ----
let size = [0, 0]
let previous = performance.now()
function animate (now) {
  requestAnimationFrame(animate)
  const passed = now - previous
  const dt = Math.min(0.1, passed / 1000)
  previous = now
  const [width, height] = size
  if (!width || !height || !view) return
  renderer.adapt(passed)
  perf.start(renderer)
  if (replay) {
    replay.step(dt)
    showPlayback()
  }
  view.update(dt, now, width / height, true)
  view.render(renderer, width / height)
  perf.end(renderer, passed, `sections drawn ${view.terrain.stats.drawn} of ${view.terrain.stats.sections}`)
  $('cine-name').hidden = !view.shotName
  if (view.shotName) text('cine-name', `Cinematic · ${view.shotName}`)
}

// a view of the live bot, or an empty one for a replay
function createView (name) {
  view?.dispose()
  view = new View(assets, name, scene)
  window.debugCamera = () => view.camera
  window.debugView = view
  view.setMode(mode)
  return view
}

function watchLive () {
  createView('').connect()
  if (lastState?.online) view.setState(lastState)
}

loadAssets().then((loaded) => {
  assets = loaded
  renderer = createRenderer()
  stage.prepend(renderer.domElement)
  new ResizeObserver(([entry]) => {
    size = [Math.round(entry.contentRect.width), Math.round(entry.contentRect.height)]
    renderer.setSize(size[0], size[1], false)
  }).observe(stage)
  watchLive()
  requestAnimationFrame(animate)
}).catch((err) => {
  console.error(err)
  $('help').hidden = false
  text('help', 'The 3D view could not be started. Is WebGL available?')
})

// ---- the last seconds before a death, again ----
const SPEEDS = [1, 0.5, 0.25, 2]
let asked = 0

async function startReplay (death) {
  if (!assets) return
  const request = ++asked
  const data = await window.fetch(`api/replay/${death.replay}`).then((r) => r.ok ? r.json() : null).catch(() => null)
  if (request !== asked) return
  $('replay').hidden = false
  text('replay-title', data ? `Replay: ${death.message || 'Died'}` : 'This recording could not be loaded')
  if (!data) return
  // blocks of mods have other numbers since then, if the pictures were made again
  const today = data.mods && (await window.fetch(`assets/mods.json?v=${assets.look.stamp}`).then((r) => r.ok ? r.json() : null).catch(() => null))?.blocks
  if (request !== asked) return
  const moves = today && Object.entries(data.mods).map(([name, [from, count]]) => [from, count, today[name]?.[1] === count ? today[name][0] : 65535])
  replay = new Replay(createView(`replay:${death.replay}`), data, showHud, moves)
  stage.classList.add('replaying')
  text('replay-note', 'Not replayed: particles, sounds, open windows, changes of light, and terrain more than a few chunks away.')
  text('replay-speed', '1x')
  // on a phone the picture is above the list it was picked from
  window.scrollTo(0, 0)
}

function stopReplay () {
  asked++
  $('replay').hidden = true
  if (!replay) return
  replay = null
  stage.classList.remove('replaying')
  watchLive()
  if (lastState) showHud(lastState)
}

const playPause = () => replay?.toggle()

function showPlayback () {
  text('replay-play', replay.playing ? 'Pause' : 'Play')
  text('replay-time', `${replay.left < 0.05 ? '' : '-'}${replay.left.toFixed(1)} s`)
  $('replay-scrub').value = Math.round(replay.at / replay.duration * 1000)
}

$('replay-play').addEventListener('click', playPause)
$('replay-back').addEventListener('click', stopReplay)
$('replay-scrub').addEventListener('input', (e) => replay?.seek(e.target.value / 1000 * replay.duration))
$('replay-speed').addEventListener('click', () => {
  if (!replay) return
  replay.speed = SPEEDS[(SPEEDS.indexOf(replay.speed) + 1) % SPEEDS.length]
  text('replay-speed', `${replay.speed}x`)
})

// ---- furnaces: one panel with a line for each, over the view (in the sidebar on a narrow screen) ----
const SMELT_SECONDS = 10

function createFurnaces (className) {
  const rows = new Map()
  const parts = { count: el('b', { className: 'num' }), what: el('p'), list: el('div'), total: el('i') }
  parts.node = el('div', { className, hidden: true },
    el('div', { className: 'head' }, el('small', { textContent: 'Furnaces' }), parts.count),
    parts.what,
    el('div', { className: 'bar' }, parts.total),
    parts.list)

  const createRow = () => {
    const slot = () => el('div', { className: 'slot' })
    const row = { input: slot(), output: slot(), progress: el('i'), burn: el('i'), time: el('small', { className: 'num' }) }
    row.node = el('div', { className: 'furnace-row' }, row.input,
      el('div', { className: 'bars' }, el('div', { className: 'bar' }, row.progress), el('div', { className: 'flame' }, row.burn)),
      row.output, row.time)
    return row
  }
  // a bar that starts over jumps back instead of running backwards
  const width = (bar, value) => {
    bar.style.transition = value < bar.value ? 'none' : ''
    bar.value = value
    bar.style.width = `${value * 100}%`
  }

  parts.show = (list) => {
    parts.node.hidden = !list.length
    for (const [id, row] of rows) {
      if (list.some((c) => c.id === id)) continue
      row.node.remove()
      rows.delete(id)
    }
    for (const c of list) {
      let row = rows.get(c.id)
      if (!row) {
        rows.set(c.id, row = createRow())
        parts.list.append(row.node)
      }
      const left = c.input?.count ?? 0
      showSlot(row.input, c.input)
      showSlot(row.output, c.output, c.product)
      width(row.progress, c.progress)
      width(row.burn, c.burn)
      const seconds = Math.max(0, Math.ceil((left - c.progress) * SMELT_SECONDS))
      row.time.textContent = !left ? 'done' : c.burn || c.open ? duration(seconds) : 'no fuel'
      row.node.classList.toggle('done', !left)
    }
    if (!list.length) return
    const total = Math.max(...list.map((c) => c.total ?? 0))
    const done = Math.min(total, Math.max(...list.map((c) => c.done ?? 0)) + list.reduce((n, c) => n + c.smelted, 0))
    parts.count.textContent = total ? `${done} / ${total}` : ''
    parts.what.textContent = [...new Set(list.map((c) => c.product?.label))].filter(Boolean).join(', ')
    width(parts.total, total ? done / total : 0)
  }
  return parts
}

// an empty slot would look broken, so what has been used up stays visible, greyed out
function showSlot (node, item, ghost) {
  const shown = item || (ghost && { ...ghost, count: 0 })
  node.classList.toggle('ghost', !item && !!ghost)
  const key = shown?.name + shown?.count
  if (node.item === key) return
  node.item = key
  node.title = shown ? shown.label : ''
  fill(node, shown)
}

const overlay = createFurnaces('furnaces hover')
const sidebar = createFurnaces('furnaces panel')
$('labels').append(overlay.node)
$('containers').append(sidebar.node)

function showContainers (list) {
  overlay.show(list)
  sidebar.show(list)
  $('containers-wrap').hidden = !list.length
}

// ---- dashboard ----
document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#tabs button').forEach((other) => other.classList.toggle('on', other === b))
  document.querySelectorAll('.tab').forEach((tab) => tab.classList.toggle('on', tab.id === `tab-${b.dataset.tab}`))
  runs.shown(b.dataset.tab)
  insights.refresh()
}))

// ten hearts or drumsticks for 20 points
function meter (id, value) {
  const node = $(id)
  while (node.children.length < 10) node.append(el('span', {}, el('i')))
  const points = Math.ceil(value)
  Array.from(node.children).forEach((icon, n) => {
    const name = points >= n * 2 + 2 ? 'full' : points === n * 2 + 1 ? 'half' : ''
    if (icon.className !== name) icon.className = name
  })
}

function showGoals (goals) {
  $('goal-legend').hidden = !goals.some((g) => g.state === 'earlier')
  const done = goals.filter((g) => g.state === 'done').length
  const active = goals.find((g) => g.state === 'active')
  text('goal', active?.title ?? (goals.length && done === goals.length ? 'All done' : 'Waiting'))
  text('step', goals.length ? `${done}/${goals.length} done` : '')
  $('goalbar').style.width = goals.length ? `${done / goals.length * 100}%` : '0'
}

let pips = ''
function showState (s) {
  lastState = s
  if (s.online && !replay) view?.setState(s)
  brief = s.online ? s.brief ?? null : null
  showBrief(brief, recent)
  const notice = $('offline')
  notice.hidden = s.online && !s.resetting
  if (s.resetting) {
    notice.children[1].textContent = 'The Minecraft server is restarting'
    notice.children[2].textContent = `${s.resetting.text} (for ${Math.round((Date.now() - s.resetting.since) / 1000)} s)`
  } else {
    notice.children[1].textContent = 'The bot is not connected right now'
    notice.children[2].textContent = 'Trying again.'
  }
  $('live').className = `sign ${s.resetting ? 'wait' : s.online ? '' : 'off'}`
  text('live', s.resetting ? 'Restarting' : s.online ? 'Live' : 'Offline')
  if (s.world) {
    text('world', `World #${s.world.number}`)
    $('world').title = s.world.seed ? `Seed ${s.world.seed}` : ''
    const key = `${s.world.earlyDeaths}/${s.world.limit}`
    if (key !== pips) {
      pips = key
      $('pips').replaceChildren(...Array.from({ length: s.world.limit }, (_, n) => el('i', { className: n < s.world.earlyDeaths ? 'used' : '' })))
    }
  }
  showGoals(s.goals ?? [])
  runs.state(s)
  insights.stages(s.goals?.length)
  showContainers(s.containers ?? [])
  // furnaces have their own panel
  botWindow.show(s.online && !/furnace|smoker/.test(s.window?.type) ? s.window : null)
  // during a replay the hearts and the hotbar are those of the recording
  if (!replay) showHud(s)
  if (!s.online) {
    text('dimension', '')
    text('pos', '')
    return
  }
  text('dimension', DIMENSIONS[s.dimension] ?? s.dimension)
  text('pos', s.pos.join('  '))
  slots($('armor'), [...s.armor, s.offhand])
  slots($('main'), s.main)
  slots($('hotbar'), s.hotbar, s.held)
}

function showHud (s) {
  $('hud').hidden = !s.online
  bossBars($('boss'), s.online ? s.bosses : [])
  if (!s.online) return
  meter('hearts', s.health)
  meter('food', s.food)
  bubbles($('air'), s.air)
  $('armor-hud').hidden = !s.armorPoints
  meter('armor-hud', s.armorPoints ?? 0)
  text('status-line', [
    ...(s.effects ?? []).map((e) => `${e.name} ${e.level}`)
  ].filter(Boolean).join(' · '))
  $('xp').firstElementChild.style.width = `${(s.xpProgress ?? 0) * 100}%`
  $('xp').lastElementChild.textContent = s.xp || ''
  slots($('hotbar-hud'), s.hotbar, s.held)
}

const total = (group) => Object.values(group ?? {}).reduce((sum, n) => sum + n, 0)
const card = (label, value) => el('article', { className: 'panel' }, el('small', { textContent: label }), el('b', { textContent: value }))
const top = (title, group) => {
  const rows = Object.entries(group ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 8)
  if (!rows.length) return ''
  return el('section', {}, el('h2', { textContent: title }), el('div', { className: 'panel' }, ...rows.map(([name, n]) =>
    el('div', { className: 'tally' }, el('span', { textContent: name.replaceAll('_', ' ') }), el('span', { textContent: n.toLocaleString('en-GB') })))))
}

let shown = ''
function showInfo (info) {
  const { stats, tools: list } = info
  runs.info(info)
  // the panels are only rebuilt when their numbers changed
  const key = JSON.stringify([stats, list])
  if (key === shown) return
  shown = key
  const tools = (list || []).map((t) => el('div', { className: 'tool' },
    el('div', { className: 'row' }, el('span', { textContent: t.label }), el('span', { textContent: `${t.left}/${t.max}` })),
    el('div', { className: 'bar' }, el('i', { style: `width:${t.left / t.max * 100}%;${t.left / t.max < 0.2 ? 'background:var(--red)' : ''}` }))))
  $('tools').replaceChildren(...(tools.length ? tools : [el('p', { className: 'empty', textContent: 'No tools yet.' })]))
  $('stats').replaceChildren(
    card('Play time', duration(stats.playSeconds)),
    card('Distance', `${Math.round(stats.distance).toLocaleString('en-GB')} m`),
    card('Deaths', stats.deaths),
    card('Blocks mined', total(stats.mined).toLocaleString('en-GB')),
    card('Items eaten', total(stats.eaten)))
  $('tops').replaceChildren(top('Most mined', stats.mined), top('Most crafted', stats.crafted))
}

// what happened: deaths, damage, advancements, stage changes
function events (list, replace) {
  if (replace) $('events').replaceChildren()
  for (const e of list) {
    $('events').prepend(el('li', { className: e.kind },
      el('time', { textContent: new Date(e.time).toLocaleTimeString('en-GB') }), el('span', { textContent: e.text })))
  }
  while ($('events').children.length > 50) $('events').lastChild.remove()
}

// how long the current goal has been worked on
setInterval(() => {
  const since = lastState?.online && lastState.goalSince
  text('goal-time', since ? stopwatch((Date.now() - since) / 1000) : '')
}, 1000)

// the newest thoughts, for the goal box
let brief = null
let recent = []

function thought (entry) {
  recent = [...recent, entry].slice(-4)
  showBrief(brief, recent)
  $('thoughts').prepend(el('li', { className: entry.level },
    el('time', { textContent: new Date(entry.time).toLocaleTimeString('en-GB') }), el('span', { textContent: entry.text })))
  while ($('thoughts').children.length > 100) $('thoughts').lastChild.remove()
}

function connect () {
  const url = new URL('ws/page', location.href)
  url.protocol = url.protocol.replace('http', 'ws')
  const socket = new WebSocket(url)
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.t === 'state') showState(m.state)
    else if (m.t === 'assets') assetNews(m)
    else if (m.t === 'info') showInfo(m)
    else if (m.t === 'thought') thought(m.entry)
    else if (m.t === 'event') events([m.entry])
    else if (m.t === 'events') events(m.list, true)
    else if (m.t === 'thoughts') {
      $('thoughts').replaceChildren()
      recent = []
      showBrief(brief, recent)
      m.list.forEach(thought)
    }
  }
  socket.onclose = () => {
    $('live').className = 'sign off'
    text('live', 'Connecting')
    setTimeout(connect, 2000)
  }
}
connect()
