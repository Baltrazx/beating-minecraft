// One sprite sheet with a picture of every item, so the pages never wait for single images.
const fs = require('fs')
const path = require('path')
const { createCanvas } = require('canvas')
const { assets, patch, colorOf, chestSkin } = require('../sources/assets')
const { note } = require('../missing')

const SIZE = 48
const COLUMNS = 32
const NOT_CUBE = /door|slab|stairs|fence|wall|bed$|chest|pane|bars|ladder|anvil|torch|head|skull|cactus|hopper|cauldron/
const HEADS = { skeleton: 'skeleton/skeleton', wither_skeleton: 'skeleton/wither_skeleton', zombie: 'zombie/zombie', creeper: 'creeper/creeper', player: 'player/wide/steve', piglin: 'piglin/piglin', dragon: 'enderdragon/dragon' }
const DYES = { white: '#f9fffe', orange: '#f9801d', magenta: '#c74ebd', light_blue: '#3ab3da', yellow: '#fed83d', lime: '#80c71f', pink: '#f38baa', gray: '#474f52', light_gray: '#9d9d97', cyan: '#169c9c', purple: '#8932b8', blue: '#3c44aa', brown: '#835432', green: '#5e7c16', red: '#b02e26', black: '#1d1d21' }

// The inventory picture of a model of boxes: its `gui` transform, seen from the front.
const CORNERS = [
  [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]],
  [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
  [[1, 1, 0], [1, 0, 0], [0, 0, 0], [0, 1, 0]],
  [[0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1]],
  [[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]],
  [[1, 1, 1], [1, 0, 1], [1, 0, 0], [1, 1, 0]]
]
function turn (v, axis, degrees) {
  const a = degrees * Math.PI / 180
  const [i, j] = [[1, 2], [2, 0], [0, 1]][axis]
  const out = [...v]
  out[i] = v[i] * Math.cos(a) - v[j] * Math.sin(a)
  out[j] = v[i] * Math.sin(a) + v[j] * Math.cos(a)
  return out
}
function render (model, sheet, columns) {
  const [rx, ry, rz, tx, ty, , sx, sy, sz] = model.d.gui || [30, 225, 0, 0, 0, 0, 0.625, 0.625, 0.625]
  const place = (p) => {
    let v = [(p[0] - 8) * sx, (p[1] - 8) * sy, (p[2] - 8) * sz]
    v = turn(turn(turn(v, 2, rz), 1, ry), 0, rx)
    return [(8 + v[0] + tx) * SIZE / 16, (8 - v[1] - ty) * SIZE / 16, v[2]]
  }
  const faces = []
  const add = (points, cell, uv) => {
    const [a, b, c] = points
    // counter-clockwise on screen (y down) faces the viewer
    const facing = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    if (facing < -0.01) faces.push({ points, cell, uv, depth: points.reduce((s, p) => s + p[2], 0) })
  }
  const pairs = (list, n) => list.reduce((out, v, i) => { i % n ? out.at(-1).push(v) : out.push([v]); return out }, [])
  for (const [cell, ...rest] of model.q ?? []) add(pairs(rest.slice(0, 12), 3).map(place), cell, pairs(rest.slice(12), 2))
  for (const element of model.e ?? []) {
    const r = element.r
    const inside = (p) => {
      if (!r) return p
      let v = p.map((c, i) => c - r.origin[i])
      if (r.axis) v = turn(v, 'xyz'.indexOf(r.axis), r.angle)
      else v = turn(turn(turn(v, 0, r.x || 0), 1, r.y || 0), 2, r.z || 0)
      return v.map((c, i) => c + r.origin[i])
    }
    for (const [dir, cell, u1, v1, u2, v2, rotation] of element.s) {
      const points = CORNERS[dir].map((c) => place(inside(c.map((t, i) => t ? element.t[i] : element.f[i]))))
      const uv = [[u1, v1], [u1, v2], [u2, v2], [u2, v1]]
      add(points, cell, points.map((_, i) => uv[(i + rotation / 90) % 4]))
    }
  }
  const canvas = createCanvas(SIZE, SIZE)
  const g = canvas.getContext('2d')
  g.imageSmoothingEnabled = false
  for (const { points, cell, uv } of faces.sort((a, b) => a.depth - b.depth)) {
    const [a, b, , d] = points
    // the side light: the top brightest, the left side darker, the right side darkest
    const top = Math.abs(a[0] - b[0]) > 1 && Math.abs(a[1] - d[1]) > 1
    const shade = top ? 0 : (a[0] + d[0]) / 2 < SIZE / 2 ? 0.2 : 0.4
    const u = [Math.min(uv[0][0], uv[2][0]), Math.min(uv[0][1], uv[2][1])]
    const size = [Math.abs(uv[2][0] - uv[0][0]) || 1, Math.abs(uv[2][1] - uv[0][1]) || 1]
    const face = createCanvas(16, 16)
    const t = face.getContext('2d')
    t.imageSmoothingEnabled = false
    t.drawImage(sheet, (cell % columns) * 16 + u[0], Math.floor(cell / columns) * 16 + u[1], size[0], size[1], 0, 0, 16, 16)
    t.globalCompositeOperation = 'source-atop'
    t.fillStyle = `rgba(0,0,0,${shade})`
    t.fillRect(0, 0, 16, 16)
    // the picture's corners go where the face's corners are, turned or mirrored as its uv says
    const at = (p) => [(uv[p][0] - u[0]) / size[0] * 16, (uv[p][1] - u[1]) / size[1] * 16]
    const [p, q, s] = [at(0), at(1), at(3)]
    const det = (q[0] - p[0]) * (s[1] - p[1]) - (s[0] - p[0]) * (q[1] - p[1])
    if (!det) continue
    const solve = (k) => {
      const dq = b[k] - a[k]
      const ds = d[k] - a[k]
      const x = (dq * (s[1] - p[1]) - ds * (q[1] - p[1])) / det
      const y = (ds * (q[0] - p[0]) - dq * (s[0] - p[0])) / det
      return [x, y, a[k] - x * p[0] - y * p[1]]
    }
    const [xx, xy, x0] = solve(0)
    const [yx, yy, y0] = solve(1)
    g.setTransform(xx, yx, xy, yy, x0, y0)
    g.drawImage(face, 0, 0)
  }
  return canvas
}

module.exports = async function buildIcons (out, version, models) {
  const source = assets(version)
  const mcData = require('minecraft-data')(version)
  const fallback = Object.fromEntries(source.json('items_textures.json')
    .map((i) => [i.name, i.texture?.replace('minecraft:', '').replace(/^block\//, 'blocks/').replace(/^item\//, 'items/')]))
  const first = async (...names) => {
    for (const name of names) {
      const img = await source.image(name)
      if (img) return img
    }
    return null
  }

  // the small isometric cube known from the game; `height` below 1 gives slabs and the like
  function cube (name, top, front, side, height = 1) {
    const canvas = createCanvas(SIZE, SIZE)
    const g = canvas.getContext('2d')
    g.imageSmoothingEnabled = false
    const green = /leaves|^grass_block$/.test(name) ? '#79c05a' : null
    const face = (img, matrix, shade, tint) => {
      const c = createCanvas(16, 16)
      const t = c.getContext('2d')
      t.drawImage(img, 0, 0, 16, 16, 0, 0, 16, 16)
      if (tint) {
        t.globalCompositeOperation = 'multiply'
        t.fillStyle = tint
        t.fillRect(0, 0, 16, 16)
        t.globalCompositeOperation = 'destination-in'
        t.drawImage(img, 0, 0, 16, 16, 0, 0, 16, 16)
      }
      t.globalCompositeOperation = 'source-atop'
      t.fillStyle = `rgba(0,0,0,${shade})`
      t.fillRect(0, 0, 16, 16)
      g.setTransform(...matrix.map((v) => v * SIZE / 64))
      g.drawImage(c, 0, 0)
    }
    const drop = 35 * (1 - height)
    face(top, [1.75, 0.875, -1.75, 0.875, 32, 1 + drop], 0, green)
    face(front, [1.75, 0.875, 0, 2.1875 * height, 4, 15 + drop], 0.2, /leaves/.test(name) ? green : null)
    face(side, [1.75, -0.875, 0, 2.1875 * height, 32, 29 + drop], 0.4, /leaves/.test(name) ? green : null)
    return canvas
  }

  function flat (img) {
    const canvas = createCanvas(SIZE, SIZE)
    const g = canvas.getContext('2d')
    g.imageSmoothingEnabled = false
    g.drawImage(img, 0, 0, img.width, img.width, 0, 0, SIZE, SIZE)
    return canvas
  }

  // a cloth of the dye's colour hanging from a bar on a pole
  function banner (color) {
    const canvas = createCanvas(SIZE, SIZE)
    const g = canvas.getContext('2d')
    g.fillStyle = '#7a5c36'
    g.fillRect(22, 3, 4, 43)
    g.fillRect(11, 3, 26, 4)
    g.fillStyle = color
    g.fillRect(13, 7, 22, 33)
    g.fillStyle = 'rgba(0,0,0,.2)'
    g.fillRect(31, 7, 4, 33)
    return canvas
  }

  async function standIn (name) {
    if (/_banner$/.test(name)) return banner(DYES[colorOf(name)])
    if (name === 'heavy_core') {
      const img = await source.image('blocks/heavy_core')
      return img && cube(name, patch(img, [0, 0, 8, 8, 0, 0, 16, 16]), patch(img, [0, 8, 8, 8, 0, 0, 16, 16]), patch(img, [8, 8, 8, 8, 0, 0, 16, 16]))
    }
    if (/_bed$/.test(name)) {
      const img = await source.image(`entity/bed/${colorOf(name)}`)
      const top = patch(img, [6, 6, 16, 16, 0, 0, 16, 7], [6, 28, 16, 16, 0, 7, 16, 9])
      const end = patch(img, [6, 36, 16, 8, 0, 0, 16, 16])
      return cube(name, top, end, end, 0.45)
    }
    if (/chest$/.test(name)) {
      const img = await first(`entity/chest/${chestSkin(name)}`)
      if (!img) return null
      const front = patch(img, [42, 14, 14, 5, 0, 0, 16, 5], [42, 33, 14, 10, 0, 5, 16, 11], [1, 1, 2, 4, 7, 3, 2, 5])
      const side = patch(img, [28, 14, 14, 5, 0, 0, 16, 5], [28, 33, 14, 10, 0, 5, 16, 11])
      return cube(name, patch(img, [28, 0, 14, 14, 0, 0, 16, 16]), front, side)
    }
    const head = name.match(/^(.*)_(head|skull)$/)?.[1]
    if (head && HEADS[head]) {
      const img = await source.image(`entity/${HEADS[head]}`)
      if (!img) return null
      // the dragon's head is elsewhere in its big skin
      if (head === 'dragon') return cube(name, patch(img, [128, 30, 16, 16, 0, 0, 16, 16]), patch(img, [128, 46, 16, 16, 0, 0, 16, 16]), patch(img, [112, 46, 16, 16, 0, 0, 16, 16]))
      const face = patch(img, [8, 8, 8, 8, 0, 0, 16, 16])
      return cube(name, patch(img, [8, 0, 8, 8, 0, 0, 16, 16]), face, patch(img, [0, 8, 8, 8, 0, 0, 16, 16]))
    }
    return null
  }

  // a texture from the block or item list, shaped like the block
  function shaped (name, texture, isItemTexture) {
    if (isItemTexture) return flat(texture)
    if (/_slab$|_carpet$|pressure_plate$/.test(name)) return cube(name, texture, texture, texture, 0.5)
    if (/_button$/.test(name)) return cube(name, texture, texture, texture, 0.25)
    if (/fence|wall$|_door$|bars$|chain$|lantern$|rod$/.test(name)) return flat(patch(texture, [5, 0, 6, 16, 5, 0, 6, 16]))
    return cube(name, texture, texture, texture)
  }

  async function icon (name) {
    // their item models show nothing by themselves
    if (/_banner$/.test(name) || name === 'heavy_core') {
      const canvas = await standIn(name)
      if (canvas) return { canvas }
    }
    const made = models.models[models.items[name]?.gui ?? models.items[name]?.idle]
    if (made?.e || made?.q) return { canvas: render(made, models.sheet, models.columns), cube: true }
    if (made?.c !== undefined) {
      const canvas = createCanvas(SIZE, SIZE)
      const g = canvas.getContext('2d')
      g.imageSmoothingEnabled = false
      g.drawImage(models.sheet, (made.c % models.columns) * 16, Math.floor(made.c / models.columns) * 16, 16, 16, 0, 0, SIZE, SIZE)
      return { canvas }
    }
    if (name === 'shield') {
      const skin = await source.image('entity/shield/shield_base_nopattern')
      if (!skin) return null
      const canvas = createCanvas(SIZE, SIZE)
      const g = canvas.getContext('2d')
      g.imageSmoothingEnabled = false
      g.drawImage(skin, 2, 2, 12, 22, SIZE / 4, SIZE * 0.05, SIZE / 2, SIZE * 0.9)
      return { canvas }
    }
    const replacement = await standIn(name)
    if (replacement) return { canvas: replacement }
    const isCube = mcData.blocksByName[name]?.boundingBox === 'block' && !NOT_CUBE.test(name)
    if (isCube) {
      const top = await first(`blocks/${name}_top`, `blocks/${name}`)
      const front = await first(`blocks/${name}_front`, `blocks/${name}_side`, `blocks/${name}`, `blocks/${name}_top`)
      const side = await first(`blocks/${name}_side`, `blocks/${name}`, `blocks/${name}_top`)
      if (top && front && side) return { canvas: cube(name, top, front, side), cube: true }
    }
    const special = { compass: 'compass_00', recovery_compass: 'recovery_compass_00', clock: 'clock_00', crossbow: 'crossbow_standby', tipped_arrow: 'tipped_arrow_base', enchanted_golden_apple: 'golden_apple', debug_stick: 'stick' }[name]
    const own = await first(`items/${special ?? name}`, `blocks/${name}`, `blocks/${name}_front`, `blocks/${name}_side`, `blocks/${name}_top`)
    if (own) return { canvas: flat(own) }
    let texture = fallback[name]
    if (/banner$/.test(name)) texture = `blocks/${colorOf(name)}_wool`
    if (/copper_golem_statue$/.test(name)) texture = 'blocks/copper_block'
    const img = texture && await source.image(texture)
    return img && { canvas: shaped(name, img, texture.startsWith('items/')) }
  }

  const found = []
  for (const { name } of mcData.itemsArray) {
    if (name === 'air') continue
    const made = await icon(name)
    if (made) found.push({ name, ...made })
    else note('items', name) // the pages draw a checker
  }
  const sheet = createCanvas(COLUMNS * SIZE, Math.ceil(found.length / COLUMNS) * SIZE)
  const g = sheet.getContext('2d')
  const index = {}
  found.forEach(({ name, canvas, cube }, i) => {
    g.drawImage(canvas, (i % COLUMNS) * SIZE, Math.floor(i / COLUMNS) * SIZE)
    index[name] = cube ? [i, 1] : [i]
  })
  fs.writeFileSync(path.join(out, 'icons.png'), sheet.toBuffer('image/png'))
  fs.writeFileSync(path.join(out, 'icons.json'), JSON.stringify({ size: SIZE, columns: COLUMNS, rows: Math.ceil(found.length / COLUMNS), items: index }))
  console.log(`${found.length} item icons`)
}
