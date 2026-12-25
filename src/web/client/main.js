/* global THREE */
global.THREE = require('three')
require('three/examples/js/controls/OrbitControls')
const { Viewer } = require('prismarine-viewer/viewer')
const io = require('socket.io-client')
const { Vec3 } = require('vec3')

const { $, el, text, duration, DIMENSIONS, setVersion, fill, slots } = require('./ui')
const { decorate } = require('./pixels')
const { createRuns } = require('./runs')
const insights = require('./insights')
decorate()
const runs = createRuns()
const view = $('view')

const renderer = new THREE.WebGLRenderer()
// phones report 3 and would have to draw nine times the pixels
renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1))
view.prepend(renderer.domElement)
const viewer = new Viewer(renderer)
viewer.camera.near = 0.05 // the camera may sit right in front of a wall
viewer.camera.updateProjectionMatrix()

const world = viewer.world

// Minecraft sky, with haze that hides where the loaded chunks end
const SKY = 0x8fb8ff
viewer.scene.background = new THREE.Color(SKY)
const haze = new THREE.Fog(SKY, 55, 95)

// mobs with current models from dist/mobs.json replace the outdated ones of the library
const { createMob } = require('./mobs')
const { createEquipment } = require('./equipment')
let mobModels = {}
window.fetch('mobs.json').then((r) => r.json()).then((models) => { mobModels = models })
const updateEntity = viewer.entities.update.bind(viewer.entities)
viewer.entities.update = (entity) => {
  const model = mobModels[entity.name]
  if (model && !viewer.entities.entities[entity.id] && entity.pos && !entity.delete) {
    const mesh = createMob(model)
    mesh.position.set(entity.pos.x, entity.pos.y, entity.pos.z)
    viewer.entities.entities[entity.id] = mesh
    viewer.scene.add(mesh)
  }
  updateEntity(entity)
}

// ---- cameras ----
const controls = new THREE.OrbitControls(viewer.camera, renderer.domElement)
const bot = { pos: new THREE.Vector3(), yaw: 0, pitch: 0, known: false }
let mode = 'third'
let distance = 5
const keys = new Set()

function setMode (next) {
  mode = next
  controls.enabled = mode === 'free'
  if (mode === 'free') {
    controls.target.set(bot.pos.x, bot.pos.y + 1.6, bot.pos.z)
    viewer.camera.position.set(bot.pos.x, bot.pos.y + 14, bot.pos.z + 14)
    viewer.camera.up.set(0, 1, 0)
    controls.update()
  }
  document.querySelectorAll('#modes button[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode))
  // the hands follow the camera mode right away, not only with the next state
  window.requestAnimationFrame(() => {
    $('hands').hidden = mode !== 'first'
    dress()
  })
  $('help').textContent = {
    free: 'Drag: rotate · Right drag: pan · Wheel: zoom · WASD, Space, Shift: fly',
    third: 'Mouse wheel: distance',
    first: ''
  }[mode]
}

document.querySelectorAll('#modes button[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)))
window.addEventListener('keydown', (e) => {
  const direct = { Digit1: 'third', Digit2: 'first', Digit3: 'free' }[e.code]
  if (direct) return setMode(direct)
  keys.add(e.code)
  if (mode === 'free' && e.code === 'Space' && $('report').hidden) e.preventDefault()
})
window.addEventListener('keyup', (e) => keys.delete(e.code))
window.addEventListener('blur', () => keys.clear())
renderer.domElement.addEventListener('wheel', (e) => {
  if (mode === 'third') distance = Math.min(20, Math.max(2, distance + Math.sign(e.deltaY)))
}, { passive: true })

function fly (dt) {
  const forward = viewer.camera.getWorldDirection(new THREE.Vector3())
  forward.y = 0
  forward.normalize()
  const right = new THREE.Vector3(-forward.z, 0, forward.x)
  const move = new THREE.Vector3()
  if (keys.has('KeyW')) move.add(forward)
  if (keys.has('KeyS')) move.sub(forward)
  if (keys.has('KeyD')) move.add(right)
  if (keys.has('KeyA')) move.sub(right)
  if (keys.has('Space')) move.y += 1
  if (keys.has('ShiftLeft')) move.y -= 1
  move.multiplyScalar(dt * 20)
  viewer.camera.position.add(move)
  controls.target.add(move)
}

const lookDirection = (yaw, pitch) => new THREE.Vector3(
  -Math.sin(yaw) * Math.cos(pitch),
  Math.sin(pitch),
  -Math.cos(yaw) * Math.cos(pitch))

const smoothed = new THREE.Vector3()
const look = { yaw: 0, pitch: 0 } // eased, or the view jerks with every turn of the bot
let room = Infinity // free space behind the bot
let lastRay = 0
let previous = performance.now()
function animate (now) {
  window.requestAnimationFrame(animate)
  const dt = Math.min(0.1, (now - previous) / 1000)
  previous = now
  const width = view.clientWidth
  const height = view.clientHeight
  const size = renderer.getSize(new THREE.Vector2())
  if (size.x !== width || size.y !== height) {
    renderer.setSize(width, height)
    viewer.camera.aspect = width / height
    viewer.camera.updateProjectionMatrix()
  }
  viewer.update()
  // every far away mob costs draw calls and can barely be seen
  for (const mesh of Object.values(viewer.entities.entities)) {
    mesh.visible = mesh.position.distanceToSquared(viewer.camera.position) < 48 * 48
  }
  const self = viewer.entities.entities.self
  if (self) self.visible = mode !== 'first'
  smoothed.lerp(bot.pos, smoothed.distanceTo(bot.pos) > 8 ? 1 : Math.min(1, dt * 15))
  const eye = smoothed.clone().add(new THREE.Vector3(0, 1.6, 0))
  const ease = Math.min(1, dt * 8)
  look.yaw += Math.atan2(Math.sin(bot.yaw - look.yaw), Math.cos(bot.yaw - look.yaw)) * ease
  look.pitch += (bot.pitch - look.pitch) * ease
  viewer.scene.fog = mode === 'free' ? null : haze
  if (mode === 'first') {
    viewer.camera.position.copy(eye)
    viewer.camera.rotation.set(look.pitch, look.yaw, 0, 'ZYX')
  } else if (mode === 'third') {
    // stay behind the bot: following its full pitch would look straight down while it digs
    const pitch = Math.max(-0.45, Math.min(0.3, look.pitch))
    const offset = lookDirection(look.yaw, pitch).multiplyScalar(-distance)
    offset.y += 0.6
    const length = offset.length()
    const direction = offset.normalize()
    // like in the game the camera moves closer instead of going into a wall.
    // Testing the ray against the world mesh is expensive, so not on every frame.
    if (now - lastRay > 100) {
      lastRay = now
      const hit = new THREE.Raycaster(eye, direction, 0, length).intersectObjects(Object.values(world.sectionMeshs))[0]
      room = hit ? Math.max(0.4, hit.distance - 0.35) : Infinity
    }
    viewer.camera.position.copy(eye).addScaledVector(direction, Math.min(length, room))
    viewer.camera.lookAt(eye)
    // no room behind: better to see nothing of the bot than the inside of its head
    if (self && room < 0.9) self.visible = false
  } else {
    fly(dt)
    controls.update()
  }
  renderer.render(viewer.scene, viewer.camera)
  if (mode === 'first') equipment.renderHands(renderer, width / height)
  placeLabels()
}

// ---- furnaces: a window floating over each one, and the same card in the sidebar ----
const labels = new Map()
const point = new THREE.Vector3()

function createCard (className) {
  const slot = () => el('div', { className: 'slot' })
  const parts = { input: slot(), fuel: slot(), output: slot(), title: el('small'), note: el('p'), progress: el('i'), burn: el('i') }
  parts.node = el('div', { className }, parts.title,
    el('div', { className: 'row' }, parts.input, el('div', { className: 'bar' }, parts.progress), parts.output),
    el('div', { className: 'row fuel' }, parts.fuel, el('div', { className: 'bar burn' }, parts.burn)),
    parts.note)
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

function updateCard (card, c) {
  card.title.textContent = c.open ? 'Furnace' : 'Furnace (last seen)'
  showSlot(card.input, c.input)
  showSlot(card.fuel, c.fuel, c.fuelUsed)
  // finished items are taken out right away, so count them instead of showing the slot
  showSlot(card.output, c.done > 0 ? { ...c.product, count: c.done } : null, c.product)
  card.progress.style.width = `${c.progress * 100}%`
  card.burn.style.width = `${c.burn * 100}%`
  const what = c.input ? `${c.input.label} → ${c.product?.label}` : c.product?.label
  card.note.textContent = [what, c.total ? `${c.done} of ${c.total} done` : null].filter(Boolean).join(' · ')
}

function showContainers (list) {
  for (const [id, entry] of labels) {
    if (list.some((c) => c.id === id)) continue
    entry.label.node.remove()
    entry.card.node.remove()
    labels.delete(id)
  }
  for (const c of list) {
    if (!labels.has(c.id)) {
      const entry = { label: createCard('label hover'), card: createCard('panel furnace') }
      $('labels').append(entry.label.node)
      $('containers').append(entry.card.node)
      labels.set(c.id, entry)
    }
    const entry = labels.get(c.id)
    entry.pos = c.pos
    updateCard(entry.label, c)
    updateCard(entry.card, c)
  }
  $('containers-wrap').hidden = !list.length
}

// Keep every window above its block. A furnace out of view gets docked at the side instead,
// so the progress can be followed wherever the camera looks.
function placeLabels () {
  let docked = 0
  for (const { label, pos } of labels.values()) {
    const { node } = label
    point.set(pos.x + 0.5, pos.y + 1.2, pos.z + 0.5)
    const near = point.distanceTo(viewer.camera.position) < 40
    point.project(viewer.camera)
    const visible = near && point.z < 1 && Math.abs(point.x) < 1.05 && Math.abs(point.y) < 1.05
    node.classList.toggle('docked', !visible)
    if (!visible) {
      node.style.transform = `translate(${view.clientWidth - node.offsetWidth - 14}px, ${70 + docked++ * (node.offsetHeight + 8)}px)`
      continue
    }
    // stay inside the view even when the furnace is right in front of the camera
    const x = Math.max(100, Math.min(view.clientWidth - 100, (point.x + 1) / 2 * view.clientWidth))
    const y = Math.max(node.offsetHeight + 60, Math.min(view.clientHeight - 110, (1 - point.y) / 2 * view.clientHeight))
    node.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`
  }
}

// ---- data ----
const socket = io()
let version = '26.1'
socket.on('version', (v) => {
  if (!viewer.setVersion(v)) return
  version = viewer.entities.version
  setVersion(version)
  bot.known = false
})
socket.on('entity', (e) => viewer.updateEntity(e))
socket.on('loadChunk', ({ x, z, chunk }) => viewer.addColumn(x, z, chunk))
socket.on('unloadChunk', ({ x, z }) => viewer.removeColumn(x, z))
socket.on('blockUpdate', ({ pos, stateId }) => viewer.setBlockStateId(new Vec3(pos.x, pos.y, pos.z).floored(), stateId))
socket.on('position', ({ pos, yaw, pitch }) => {
  bot.pos.set(pos.x, pos.y, pos.z)
  bot.yaw = yaw
  bot.pitch = pitch
  viewer.updateEntity({ id: 'self', name: 'player', pos, yaw, width: 0.6, height: 1.8 })
  if (!bot.known) {
    bot.known = true
    smoothed.copy(bot.pos)
    setMode(mode)
  }
})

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
    icon.className = points >= n * 2 + 2 ? 'full' : points === n * 2 + 1 ? 'half' : ''
  })
}

function showGoals (goals) {
  $('goal-legend').hidden = !goals.some((g) => g.state === 'earlier')
  const done = goals.filter((g) => g.state === 'done').length
  const active = goals.find((g) => g.state === 'active')
  text('goal', active?.title ?? (done === goals.length ? 'All done' : 'Waiting'))
  text('step', `${done}/${goals.length} done`)
  $('goalbar').style.width = `${done / goals.length * 100}%`
}

const equipment = createEquipment(viewer, () => version)
let showHands = window.localStorage.getItem('hands') !== 'off'
let lastState = null
const dress = () => lastState?.online && equipment.update(lastState, showHands && mode === 'first')
$('hands').classList.toggle('on', showHands)
$('hands').addEventListener('click', () => {
  showHands = !showHands
  window.localStorage.setItem('hands', showHands ? 'on' : 'off')
  $('hands').classList.toggle('on', showHands)
  dress()
})

socket.on('state', (s) => {
  lastState = s
  $('hands').hidden = mode !== 'first'
  dress()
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
  text('world', `World #${s.world.number}`)
  $('world').title = s.world.seed ? `Seed ${s.world.seed}` : ''
  $('pips').replaceChildren(...Array.from({ length: s.world.limit }, (_, n) => el('i', { className: n < s.world.earlyDeaths ? 'used' : '' })))
  showGoals(s.goals)
  runs.state(s)
  insights.nether(s)
  $('hud').hidden = !s.online
  showContainers(s.containers ?? [])
  if (!s.online) {
    text('dimension', '')
    text('pos', '')
    return
  }
  const dimension = s.dimension.replace('minecraft:', '')
  text('dimension', DIMENSIONS[dimension] ?? dimension)
  text('pos', `${Math.floor(s.pos.x)}  ${Math.floor(s.pos.y)}  ${Math.floor(s.pos.z)}`)
  meter('hearts', s.health)
  meter('food', s.food)
  $('xp').firstElementChild.style.width = `${(s.xpProgress ?? 0) * 100}%`
  $('xp').lastElementChild.textContent = s.xp || ''
  slots($('armor'), [...s.armor, s.offhand])
  slots($('main'), s.main)
  slots($('hotbar'), s.hotbar, s.held)
  slots($('hotbar-hud'), s.hotbar, s.held)
})

const total = (group) => Object.values(group).reduce((sum, n) => sum + n, 0)
const card = (label, value) => el('article', { className: 'panel' }, el('small', { textContent: label }), el('b', { textContent: value }))
const top = (title, group) => {
  const rows = Object.entries(group).sort((a, b) => b[1] - a[1]).slice(0, 8)
  if (!rows.length) return ''
  return el('section', {}, el('h2', { textContent: title }), el('div', { className: 'panel' }, ...rows.map(([name, n]) =>
    el('div', { className: 'tally' }, el('span', { textContent: name.replaceAll('_', ' ') }), el('span', { textContent: n.toLocaleString('en-GB') })))))
}

socket.on('info', (info) => {
  const { stats, now } = info
  runs.info(info)

  const tools = (now?.tools || []).map((t) => el('div', { className: 'tool' },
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
})

function thought (entry) {
  text('latest', entry.text)
  $('thoughts').prepend(el('li', { className: entry.level },
    el('time', { textContent: new Date(entry.time).toLocaleTimeString('en-GB') }), el('span', { textContent: entry.text })))
  while ($('thoughts').children.length > 100) $('thoughts').lastChild.remove()
}
socket.on('thoughts', (list) => {
  $('thoughts').replaceChildren()
  list.forEach(thought)
})
socket.on('thought', thought)

setMode(mode)
window.requestAnimationFrame(animate)
