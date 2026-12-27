// Small helpers shared by the pages, including the item pictures.
const { onChange } = require('../changes')

const $ = (id) => document.getElementById(id)

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

const text = (id, value) => {
  if ($(id).textContent !== String(value)) $(id).textContent = value
}

const duration = (seconds) => {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor(seconds / 60) % 60
  return h ? `${h} h ${m} min` : m ? `${m} min ${seconds % 60} s` : `${seconds} s`
}

const pad = (n) => String(n).padStart(2, '0')
// stopwatch style, hours only when there are any
const stopwatch = (s, hours) => {
  s = Math.max(0, Math.floor(s))
  const h = Math.floor(s / 3600)
  const m = Math.floor(s / 60) % 60
  return h || hours ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`
}
const delta = (s) => `${s > 0 ? '+' : s < 0 ? '−' : '±'}${stopwatch(Math.abs(s))}`

const when = (time) => new Date(time).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })

const DIMENSIONS = { overworld: 'Overworld', the_nether: 'Nether', nether: 'Nether', the_end: 'The End', end: 'The End', o: 'Overworld', n: 'Nether', e: 'The End' }

// ---- item pictures: all on one sheet (build/steps/icons.js), so nothing is loaded per slot ----
let sheet = null
const waiting = new Set() // slots filled before there was a sheet
async function loadSheet (stamp) {
  const response = await fetch(`assets/icons.json?v=${stamp}`)
  if (!response.ok) return
  const next = await response.json()
  // the picture first, or all slots are empty for a moment
  const picture = Object.assign(new Image(), { src: `assets/icons.png?v=${stamp}` })
  await picture.decode().catch(() => {})
  sheet = { ...next, url: `url("${picture.src}")`, picture }
  for (const node of new Set([...waiting, ...document.querySelectorAll('.filled')])) fill(node, node.shown)
  waiting.clear()
}
loadSheet('')
onChange((stamp) => loadSheet(stamp).catch((err) => console.warn(err)))

const CHECKER = 'conic-gradient(#f800f8 25%, #000 0 50%, #f800f8 0 75%, #000 0)'

// fill a node with the picture and count of an item (or empty it)
function fill (node, item) {
  node.shown = item
  node.classList.toggle('filled', !!item)
  if (!sheet) return waiting.add(node)
  const children = []
  const entry = item && sheet.items[item.name]
  if (item) {
    const { columns, rows } = sheet
    const picture = el('i', { className: 'icon' })
    // one without a picture gets the game's checker
    Object.assign(picture.style, entry
      ? {
          backgroundImage: sheet.url,
          backgroundPosition: `${(entry[0] % columns) / (columns - 1) * 100}% ${Math.floor(entry[0] / columns) / (rows - 1) * 100}%`,
          backgroundSize: `${columns * 100}% ${rows * 100}%`
        }
      : { backgroundImage: CHECKER })
    children.push(picture)
  }
  if (item?.count > 1) children.push(el('b', { textContent: item.count }))
  // what is left of a tool or piece of armour
  if (item?.left !== undefined) children.push(el('u', { className: 'wear', style: `--left:${item.left};--hue:${Math.round(item.left * 120)}` }))
  node.replaceChildren(...children)
}

// draw a row of inventory slots into a grid, touching only what changed
function slots (grid, items, held) {
  while (grid.children.length < items.length) grid.append(el('div', { className: 'slot' }))
  while (grid.children.length > items.length) grid.lastChild.remove()
  items.forEach((item, n) => {
    const node = grid.children[n]
    node.classList.toggle('held', n === held)
    const key = item?.name + item?.count
    const look = `${key},${item?.left}`
    if (node.look === look) return
    node.look = look
    node.title = item ? `${item.label} x${item.count}${item.left !== undefined ? `, ${Math.round(item.left * 100)} % left` : ''}` : ''
    fill(node, item)
  })
}

// ten bubbles above the food, the first one at the right; only while some air is missing.
// air: 0 to 20 as the bot reports it, two to a bubble, an odd one is just popping
function bubbles (node, air) {
  node.hidden = !(air != null && air < 20)
  if (node.hidden) return
  while (node.children.length < 10) node.append(el('span'))
  const level = Math.max(0, air)
  Array.from(node.children).forEach((icon, n) => {
    const name = n < Math.floor(level / 2) ? 'full' : n === Math.floor(level / 2) && level % 2 ? 'burst' : 'empty'
    if (icon.className !== name) icon.className = name
  })
}

const age = (seconds) => seconds < 60 ? `${seconds} s` : seconds < 3600 ? `${Math.floor(seconds / 60)} min` : `${Math.floor(seconds / 3600)} h`

module.exports = { age, bubbles, $, el, text, duration, stopwatch, delta, when, DIMENSIONS, fill, slots }
