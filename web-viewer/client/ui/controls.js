// The switches for the picture and their keys: a bar of buttons on the arena page, a tab of its own
// on the dashboard.
const { el } = require('./ui')
const { settings, set, onChange } = require('../settings')

const SWITCHES = [
  { name: 'follow', key: 'G', label: 'Follow', title: 'Follow bot', help: 'The free camera moves along with the bot.' },
  { name: 'fullbright', key: 'B', label: 'Fullbright', title: 'Fullbright', help: 'Everything lit, whatever the time of day.' },
  { name: 'cutaway', key: 'C', label: 'See through', title: 'See through', help: 'Cuts a window through whatever hides the bot.' },
  { name: 'overlays', key: 'O', label: 'Debug', title: 'Debug overlay', help: 'Path, goal, dug and placed block, names and HP.' },
  { name: 'stats', key: 'P', label: 'FPS', title: 'FPS counter', help: 'Frame rate, frame time, draw calls, data rate.' }
]

const toggle = (name) => set(name, !settings[name])

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
  const found = SWITCHES.find((s) => e.code === `Key${s.key}`)
  if (found) toggle(found.name)
})

// keeps a switch's button showing what is set, however it was set
function bind (button, name, show) {
  const sync = () => show(button, settings[name])
  button.dataset.setting = name
  button.onclick = () => toggle(name)
  onChange((changed) => changed === name && sync())
  sync()
  return button
}

// onDistance: the render distance changed
function distanceSlider (onDistance) {
  const slider = el('input', { type: 'range', min: 2, max: 12, value: settings.distance, ariaLabel: 'Render distance in chunks' })
  slider.onchange = () => {
    set('distance', Number(slider.value))
    onDistance()
  }
  return slider
}

// the arena's bar. className: how buttons are styled on the page
function controls ({ className = '', onDistance }) {
  const buttons = SWITCHES.map((s) => bind(el('button', { type: 'button', className, textContent: s.label, title: `${s.help} (key ${s.key})` }), s.name,
    (button, on) => button.classList.toggle('on', on)))
  const value = el('b', { textContent: settings.distance })
  const slider = distanceSlider(onDistance)
  slider.oninput = () => { value.textContent = slider.value }
  return el('div', { className: 'controls' }, ...buttons, el('label', { title: 'Render distance in chunks' }, 'Distance ', slider, value))
}

const KEYS = [
  ['Keys: camera', [['1', '3rd person'], ['2', '1st person'], ['3', 'Free camera'], ['4', 'Cinematic'], ['H', 'Hide the interface']]],
  ['Keys: free camera', [['F', 'Mouse look (F or Esc to leave)'], ['WASD', 'Fly'], ['Space', 'Up'], ['Shift', 'Down'], ['Drag', 'Rotate'], ['Right drag', 'Move'], ['Wheel', 'Zoom, or fly speed in mouse look']]]
]

// the dashboard's tab: every switch with its key, the render distance and what the other keys do
function controlsTab (node, { onDistance }) {
  const rows = SWITCHES.map((s) => {
    const button = bind(el('button', { type: 'button', className: 'sw', ariaLabel: s.title }), s.name, (b, on) => {
      b.classList.toggle('on', on)
      b.setAttribute('aria-pressed', on)
      b.textContent = on ? 'ON' : 'OFF'
    })
    return el('div', { className: 'opt', title: s.help }, el('span', { textContent: s.title }), el('kbd', { textContent: s.key }), button)
  })
  // the slider over the whole width, its ends named and the chosen value under the knob
  const slider = distanceSlider(onDistance)
  const value = el('b')
  const place = () => {
    value.textContent = slider.value
    value.style.left = `calc(8px + (100% - 16px) * ${(slider.value - slider.min) / (slider.max - slider.min)})`
  }
  slider.oninput = place
  place()
  const range = el('div', { className: 'range' }, el('small', { textContent: slider.min }), el('div', { className: 'slide' }, slider, value), el('small', { textContent: slider.max }))
  node.append(el('h2', { textContent: 'View' }),
    el('section', { className: 'panel' }, ...rows, el('div', { className: 'dist' }, el('span', { textContent: 'Render distance' }), range)),
    ...KEYS.flatMap(([title, keys]) => [el('h2', { textContent: title }),
      el('section', { className: 'panel keys' }, ...keys.flatMap(([key, what]) => [el('kbd', { textContent: key }), el('span', { textContent: what })]))]))
}

module.exports = { controls, controlsTab }
