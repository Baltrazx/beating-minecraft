// The files of the installed mods, for the build steps: block states, models, item definitions
// and textures. A mod ships them in the game's own format, so nothing here is about one mod.
// Things of mods keep their namespace in the name ("waystones:block/warp_plate").
const fs = require('fs')
const { createCanvas, loadImage } = require('canvas')
const path = require('path')
const { zip } = require('../../../shared/client-jar')
const mods = require('../../../mods')
const { note } = require('../missing')

// jars can hold jars (libraries a mod brings along)
function open (buffer, out) {
  const files = zip(buffer)
  for (const [name, read] of files) {
    if (/^META-INF\/(jars|jarjar)\/.+\.jar$/.test(name)) open(read(), out)
    else if (/^assets\/[^/]+\/.+\.(json|png|png\.mcmeta)$/.test(name) && !name.startsWith('assets/minecraft/')) out.set(name, read)
  }
  return out
}

let files = null
function modFiles () {
  files ??= (mods.installed ? mods.jarsIn(mods.installed.folder) : []).reduce((out, jar) => open(fs.readFileSync(jar), out), new Map())
  return files
}

// "waystones:block/x", kind "models", "json" -> its content, undefined if there is no such file
function read (kind, id, type) {
  const [space, name] = id.split(':')
  return name && modFiles().get(`assets/${space}/${kind}/${name}.${type}`)?.()
}

const parse = (id, data) => {
  try { return JSON.parse(data) } catch (err) {
    note('files', id) // one bad file of one mod does not stop the build
    return {}
  }
}

// all files of a kind: { "waystones:block/x": content }
function all (kind) {
  const found = {}
  for (const [name, data] of modFiles()) {
    const [, space, id] = new RegExp(`^assets/([^/]+)/${kind}/(.+)\\.json$`).exec(name) ?? []
    if (space) found[`${space}:${id}`] = parse(name, data())
  }
  return found
}

const image = (id) => {
  const data = read('textures', id, 'png')
  return data ? loadImage(data) : null
}

// Pictures of mods come in any size, often one sheet for a whole block, while the page has layers of
// 16x16. A face gets a layer with just its part of the sheet, pixel for pixel. Returns null where
// that is not needed or the part is larger than a layer: then the whole picture is scaled down.
//   uvs: corners in the units of models, 0 to 16 over the whole picture
function part (img, id, uvs) {
  if (!id.includes(':') || (img.width <= 16 && img.height <= 16) || animated(id)) return null
  const [us, vs] = [uvs.map((p) => p[0] * img.width / 16), uvs.map((p) => p[1] * img.height / 16)]
  const [x, y] = [Math.floor(Math.min(...us) + 1e-6), Math.floor(Math.min(...vs) + 1e-6)]
  const [w, h] = [Math.max(1, Math.ceil(Math.max(...us) - 1e-6) - x), Math.max(1, Math.ceil(Math.max(...vs) - 1e-6) - y)]
  if (w > 16 || h > 16 || x < 0 || y < 0 || x + w > img.width || y + h > img.height) return null
  return { key: `${id}@${x},${y},${w},${h}`, rect: [x, y, w, h], uvs: uvs.map((_, i) => [us[i] - x, vs[i] - y]) }
}

// the part in the upper left corner, its last row and column repeated to the edge
function cut (img, [x, y, w, h]) {
  const canvas = createCanvas(16, 16)
  const g = canvas.getContext('2d')
  g.imageSmoothingEnabled = false
  if (w < 16 && h < 16) g.drawImage(img, x + w - 1, y + h - 1, 1, 1, w, h, 16 - w, 16 - h)
  if (w < 16) g.drawImage(img, x + w - 1, y, 1, h, w, 0, 16 - w, h)
  if (h < 16) g.drawImage(img, x, y + h - 1, w, 1, 0, h, w, 16 - h)
  g.drawImage(img, x, y, w, h, 0, 0, w, h)
  return canvas
}

// Without a file that says so: the block texture made of the same words as a block's name, as
// block/cable/black for black_cable. Null if there is none.
let blockTextures = null
function textureLike (name) {
  const words = (text) => text.split(/[/_]/).sort().join()
  if (!blockTextures) {
    blockTextures = new Map()
    for (const file of modFiles().keys()) {
      const [, space, id] = /^assets\/([^/]+)\/textures\/block\/(.+)\.png$/.exec(file) ?? []
      if (space) blockTextures.set(`${space}:${words(id)}`, `${space}:block/${id}`)
    }
  }
  const [space, id] = name.split(':')
  return blockTextures.get(`${space}:${words(id)}`) ?? null
}

// taller than wide means frames only where the mod says so
const animated = (id) => !!read('textures', id, 'png.mcmeta')?.includes('"animation"')

// Pictures of windows, by the name of the window they belong to. Mods name the two alike; one
// that does not gets the plain grey panel.
function windowPictures () {
  const found = new Map()
  const menus = Object.keys(mods.installed?.data.ids['minecraft:menu'] ?? {})
  for (const menu of menus) {
    const [space, id] = menu.split(':')
    // several: the others are for lists of recipes and the like, further down in the folders
    const [file] = [...modFiles().keys()].filter((name) => name.startsWith(`assets/${space}/textures/gui/`) && !name.includes('/sprites/') && name.endsWith(`/${id}.png`))
      .sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length)
    const picture = file ?? drawn(menu)
    if (picture) found.set(menu, modFiles().get(picture)())
  }
  return found
}

// The picture the code of a window names, if that window was open once (mods/refine and the
// companion write both files).
let code = null
function drawn (menu) {
  const read = (name) => { try { return JSON.parse(fs.readFileSync(path.join(mods.installed.folder, name), 'utf8')) } catch { return {} } }
  code ??= { windows: read('mod-windows.json'), menus: read('mod-menus.json').menus ?? {} }
  const text = code.menus[code.windows[menu]?.class]?.screen ?? ''
  const [, name] = /'(?:[a-z0-9_.-]+:)?(textures\/gui\/[a-z0-9_/.-]+\.png)'/.exec(text) ?? []
  const file = name && `assets/${menu.split(':')[0]}/${name}`
  return modFiles().has(file) ? file : null
}

// The frames of slots in a picture, found by their looks: 16 pixels of one colour, darker at the upper
// left edge, lighter at the lower right.
//   own: the first of the player's 36 slots; free: the inside of all others
function framesOf (image) {
  const { width, height } = image
  const ctx = createCanvas(width, height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  const { data } = ctx.getImageData(0, 0, width, height)
  const light = (x, y) => { const i = (y * width + x) * 4; return data[i + 3] ? data[i] + data[i + 1] + data[i + 2] : -1 }
  const found = new Set()
  for (let y = 1; y < Math.min(height, 400) - 16; y++) {
    for (let x = 1; x < Math.min(width, 400) - 16; x++) {
      const inside = light(x + 8, y + 8)
      if (inside < 0 || light(x, y) !== inside || light(x + 15, y + 15) !== inside || light(x + 15, y) !== inside || light(x, y + 15) !== inside) continue
      const [up, left, down, right] = [light(x + 8, y - 1), light(x - 1, y + 8), light(x + 8, y + 16), light(x + 16, y + 8)]
      if (up >= 0 && left >= 0 && up < inside - 60 && left < inside - 60 && down > inside + 60 && right > inside + 60) found.add(`${x},${y}`)
    }
  }
  const all = [...found].map((f) => f.split(',').map(Number))
  const player = ([x, y]) => Array.from({ length: 36 }, (_, i) => `${x + i % 9 * 18},${y + (i < 27 ? Math.floor(i / 9) * 18 : 58)}`)
  const own = all.filter((f) => player(f).every((s) => found.has(s))).at(-1) ?? null
  const taken = new Set(own ? player(own) : [])
  return { own, free: all.filter((f) => !taken.has(f.join())) }
}

// How wide the window in a picture is: what most of its rows say, as beside it are often smaller
// things, level with a few of them. 0 = there is no window at the left.
function panelWidth (image) {
  const canvas = createCanvas(image.width, image.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(image, 0, 0)
  const { data } = ctx.getImageData(0, 0, image.width, image.height)
  const rows = new Map()
  // the first rows have the rounded corner
  for (let y = 5; y < Math.min(120, image.height); y++) {
    let x = 0
    while (x < image.width && data[(y * image.width + x) * 4 + 3]) x++
    if (x > 100) rows.set(x, (rows.get(x) ?? 0) + 1)
  }
  return [...rows].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0
}

// The pictures of the windows, and mods.json: which blocks these pictures are for, what is where in
// the windows, and what mods/refine knows about them.
async function windows (out, blocks) {
  const pictures = {}
  fs.rmSync(path.join(out, 'windows'), { recursive: true, force: true })
  for (const [name, picture] of windowPictures()) {
    const file = `${name.replace(':', '/')}.png`
    fs.mkdirSync(path.dirname(path.join(out, 'windows', file)), { recursive: true })
    fs.writeFileSync(path.join(out, 'windows', file), picture)
    const image = await loadImage(picture)
    pictures[name] = [file, image.width, image.height, panelWidth(image), framesOf(image)]
  }
  const { folder } = mods.installed ?? {}
  const meaning = folder ? require('../../../mods/refine/store').windows(folder) : {}
  const file = path.join(out, 'mods.json')
  fs.rmSync(file, { force: true }) // may be a link to the one in use
  fs.writeFileSync(file, JSON.stringify({ key: folder ? mods.keyOf(folder) : '', blocks, windows: pictures, meaning }))
}

// "humanoid/farm/steel.png" -> picture, for what is worn
function equipment () {
  const found = new Map()
  for (const [name, data] of modFiles()) {
    const [, space, layer, file] = /^assets\/([\w.-]+)\/textures\/entity\/equipment\/(humanoid|humanoid_leggings)\/([\w-]+\.png)$/.exec(name) ?? []
    if (space) found.set(`${layer}/${space}/${file}`, data())
  }
  return found
}

// width and height out of a PNG's head, null if it is none
const sizeOf = (data) => data.length > 24 && data.readUInt32BE(0) === 0x89504e47 ? [data.readUInt32BE(16), data.readUInt32BE(20)] : null

module.exports = { files: modFiles, sizeOf, all, read, image, textureLike, part, cut, animated, windowPictures, windows, panelWidth, framesOf, equipment }
