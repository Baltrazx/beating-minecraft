// Small helpers shared by the dashboard parts, including the item icons.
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

// ---- item icons ----
let version = '26.1'
const setVersion = (v) => { version = v }

const icons = new Map()

const loadImage = (src) => new Promise((resolve) => {
  const img = new window.Image()
  img.onload = () => resolve(img)
  img.onerror = () => resolve(null)
  img.src = src
})

async function firstTexture (folder, names) {
  for (const name of names) {
    const img = await loadImage(`textures/${version}/${folder}/${name}.png`)
    if (img) return img
  }
  return null
}

// Full blocks are drawn as the small isometric cube known from the game.
async function cubeIcon (name) {
  const top = await firstTexture('blocks', [`${name}_top`, name])
  const front = await firstTexture('blocks', [`${name}_front`, `${name}_side`, name, `${name}_top`])
  const side = await firstTexture('blocks', [`${name}_side`, name, `${name}_top`])
  return top && front && side ? drawCube(name, top, front, side) : null
}

// `height` below 1 gives slabs and the like
function drawCube (name, top, front, side, height = 1) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 64 })
  const g = canvas.getContext('2d')
  g.imageSmoothingEnabled = false
  // leaves and grass are grey textures that the game tints
  const tinted = (img, tint) => {
    const c = Object.assign(document.createElement('canvas'), { width: 16, height: 16 })
    const t = c.getContext('2d')
    t.drawImage(img, 0, 0, 16, 16, 0, 0, 16, 16)
    if (tint) {
      t.globalCompositeOperation = 'multiply'
      t.fillStyle = tint
      t.fillRect(0, 0, 16, 16)
      t.globalCompositeOperation = 'destination-in'
      t.drawImage(img, 0, 0, 16, 16, 0, 0, 16, 16)
    }
    return c
  }
  const green = /leaves|^grass_block$/.test(name) ? '#79c05a' : null
  const face = (img, matrix, shade, tint) => {
    const source = tinted(img, tint)
    const t = source.getContext('2d')
    t.globalCompositeOperation = 'source-atop'
    t.fillStyle = `rgba(0,0,0,${shade})`
    t.fillRect(0, 0, 16, 16)
    g.setTransform(...matrix)
    g.drawImage(source, 0, 0)
  }
  // 16px texture mapped onto the three visible faces of a 56x62 hexagon
  const drop = 35 * (1 - height)
  face(top, [1.75, 0.875, -1.75, 0.875, 32, 1 + drop], 0, green)
  face(front, [1.75, 0.875, 0, 2.1875 * height, 4, 15 + drop], 0.2, /leaves/.test(name) ? green : null)
  face(side, [1.75, -0.875, 0, 2.1875 * height, 32, 29 + drop], 0.4, /leaves/.test(name) ? green : null)
  return canvas.toDataURL()
}

// the shield has no flat texture, so cut its front out of the model skin
async function shieldIcon () {
  const skin = await firstTexture('entity/shield', ['shield_base_nopattern'])
  if (!skin) return null
  const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 64 })
  const g = canvas.getContext('2d')
  g.imageSmoothingEnabled = false
  g.drawImage(skin, 2, 2, 12, 22, 16, 3, 32, 58)
  return canvas.toDataURL()
}

// stand-ins for everything without a texture of its own, written by scripts/block-textures.js
const standIns = window.fetch('icons.json').then((r) => r.json()).catch(() => ({}))

// a 16x16 face put together from parts of a model skin: [sx, sy, w, h, dx, dy, dw, dh]
function patch (skin, ...parts) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 16 })
  const g = canvas.getContext('2d')
  g.imageSmoothingEnabled = false
  for (const part of parts) g.drawImage(skin, ...part)
  return canvas
}

async function standInIcon (name, { shape, texture }) {
  const [folder, ...file] = texture.split('/')
  const img = await firstTexture(folder === 'entity' ? `entity/${file.slice(0, -1).join('/')}` : folder, [file[file.length - 1]])
  if (!img) return null
  if (shape === 'flat') return img.src
  if (shape === 'head') {
    const face = patch(img, [8, 8, 8, 8, 0, 0, 16, 16])
    return drawCube(name, patch(img, [8, 0, 8, 8, 0, 0, 16, 16]), face, patch(img, [0, 8, 8, 8, 0, 0, 16, 16]))
  }
  if (shape === 'bed') {
    const top = patch(img, [6, 6, 16, 16, 0, 0, 16, 7], [6, 28, 16, 16, 0, 7, 16, 9])
    const end = patch(img, [6, 36, 16, 8, 0, 0, 16, 16])
    return drawCube(name, top, end, end, 0.45)
  }
  if (shape === 'chest') {
    const front = patch(img, [42, 14, 14, 5, 0, 0, 16, 5], [42, 33, 14, 10, 0, 5, 16, 11], [1, 1, 2, 4, 7, 3, 2, 5])
    const side = patch(img, [28, 14, 14, 5, 0, 0, 16, 5], [28, 33, 14, 10, 0, 5, 16, 11])
    return drawCube(name, patch(img, [28, 0, 14, 14, 0, 0, 16, 16]), front, side)
  }
  if (shape === 'post') {
    const post = patch(img, [5, 0, 6, 16, 5, 0, 6, 16])
    return post.toDataURL()
  }
  return drawCube(name, img, img, img, { slab: 0.5, button: 0.25 }[shape] ?? 1)
}

async function findIcon (item) {
  if (item.name === 'shield') return shieldIcon()
  const standIn = (await standIns)[item.name]
  if (standIn) return standInIcon(item.name, standIn)
  if (item.cube) {
    const cube = await cubeIcon(item.name)
    if (cube) return cube
  }
  const img = await firstTexture('items', [item.name]) ||
    await firstTexture('blocks', [item.name, `${item.name}_front`, `${item.name}_side`, `${item.name}_top`])
  return img && img.src
}

function icon (item) {
  const key = `${version}/${item.name}`
  if (!icons.has(key)) icons.set(key, findIcon(item))
  return icons.get(key)
}

async function fill (node, item) {
  const url = item && await icon(item)
  const children = []
  if (url) children.push(el('img', { src: url, alt: item.label ?? item.name }))
  else if (item) children.push(el('span', { textContent: item.name.replaceAll('_', ' ') }))
  if (item?.count > 1) children.push(el('b', { textContent: item.count }))
  // swap only once the icon is ready, and only if the slot still wants this item
  if (node.item === item?.name + item?.count) node.replaceChildren(...children)
}

// draw a row of inventory slots into a grid, touching only what changed
function slots (grid, items, held) {
  while (grid.children.length < items.length) grid.append(el('div', { className: 'slot' }))
  items.forEach((item, n) => {
    const node = grid.children[n]
    node.classList.toggle('held', n === held)
    const key = item?.name + item?.count
    if (node.item === key) return
    node.item = key
    node.title = item ? `${item.label} x${item.count}` : ''
    fill(node, item)
  })
}

module.exports = { $, el, text, duration, stopwatch, delta, when, DIMENSIONS, setVersion, fill, slots }
