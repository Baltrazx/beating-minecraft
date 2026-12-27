// How the game shows each item in a hand, on the ground and in a slot: the item definitions and
// models of the client resolved into items3d.json, with their textures (tints applied) in one
// sheet of 16 pixel cells, items3d.png.
const fs = require('fs')
const path = require('path')
const { createCanvas, loadImage } = require('canvas')
const { clientJar } = require('../../../shared/client-jar')
const mods = require('../sources/mod-files')
const looks = require('../sources/mod-looks')
const { checker, note } = require('../missing')

const COLUMNS = 64
const DISPLAYS = ['thirdperson_righthand', 'thirdperson_lefthand', 'firstperson_righthand', 'firstperson_lefthand', 'ground', 'head', 'gui', 'fixed']
const DIRS = ['down', 'up', 'north', 'south', 'west', 'east']
// where a point lies on the texture of a face with this direction
const UV_AT = [(x, y, z) => [x, 16 - z], (x, y, z) => [x, z], (x, y, z) => [16 - x, 16 - y], (x, y, z) => [x, 16 - y], (x, y, z) => [z, 16 - y], (x, y, z) => [16 - z, 16 - y]]
// colours the game computes; these are what an item looks like without a world around it
const TINTS = { grass: 0x7cbd6b, foliage: 0x48b518, potion: 0x385dc6, firework: 0x8a8a8a, map_color: 0x46402e }

const short = (name) => name.replace(/^minecraft:/, '')

async function buildItemModels (out, version) {
  const jar = await clientJar(version)
  const read = (file) => jar.get(`assets/minecraft/${file}`)?.()
  // things of mods have a namespace in their name
  const lookup = (kind, id, type) => id.includes(':') ? mods.read(kind, id, type) : read(`${kind}/${id}.${type}`)
  const json = (kind, id) => { const data = lookup(kind, id, 'json'); return data && JSON.parse(data) }

  // a model with everything its parents say
  const resolved = new Map()
  function model (id) {
    if (resolved.has(id)) return resolved.get(id)
    const found = json('models', id)
    const own = found || {}
    const parent = own.parent ? model(short(own.parent)) : { display: {}, textures: {} }
    const made = {
      generated: parent.generated || /builtin\/generated/.test(own.parent || ''),
      display: { ...parent.display, ...own.display },
      textures: { ...parent.textures, ...own.textures },
      elements: own.elements || parent.elements,
      missing: !found && !id.startsWith('builtin/')
    }
    resolved.set(id, made)
    return made
  }

  // ---- the sheet ----
  const cells = new Map() // "texture/tint,..." -> index
  const pictures = []
  const images = new Map()
  const image = async (id) => {
    if (!images.has(id)) {
      const data = lookup('textures', id, 'png')
      images.set(id, data ? await loadImage(data) : null)
    }
    return images.get(id)
  }
  async function cell (layers) {
    const key = layers.map((l) => `${l.part?.key ?? l.texture}/${l.tint ?? ''}`).join(',')
    if (cells.has(key)) return cells.get(key)
    const canvas = createCanvas(16, 16)
    const g = canvas.getContext('2d')
    g.imageSmoothingEnabled = false
    for (const { texture, tint, part } of layers) {
      let img = await image(texture)
      if (!img) {
        note('textures', texture)
        img = checker()
      }
      if (part) img = mods.cut(img, part.rect)
      const height = !texture.includes(':') || mods.animated(texture) ? img.width : img.height
      // only the first frame of animated textures
      const layer = createCanvas(16, 16)
      const t = layer.getContext('2d')
      t.imageSmoothingEnabled = false
      t.drawImage(img, 0, 0, img.width, height, 0, 0, 16, 16)
      if (tint != null) {
        const data = t.getImageData(0, 0, 16, 16)
        for (let i = 0; i < data.data.length; i += 4) {
          for (let c = 0; c < 3; c++) data.data[i + c] = data.data[i + c] * ((tint >> (16 - c * 8)) & 255) / 255
        }
        t.putImageData(data, 0, 0)
      }
      g.drawImage(layer, 0, 0)
    }
    cells.set(key, pictures.length)
    pictures.push(canvas)
    return pictures.length - 1
  }

  const tintOf = (tint) => tint && (TINTS[tint.type?.replace('minecraft:', '')] ?? (tint.value ?? tint.default)) & 0xffffff

  const displayOf = (display) => Object.fromEntries(DISPLAYS.filter((name) => display[name]).map((name) => {
    const d = display[name]
    return [name, [...(d.rotation || [0, 0, 0]), ...(d.translation || [0, 0, 0]), ...(d.scale || [1, 1, 1])]]
  }))

  async function elementsOf (made, tints) {
    const texture = (ref) => {
      // the game also takes the name of a texture without its #
      for (let n = 0; n < 8 && typeof ref === 'string' && (ref.startsWith('#') || made.textures[ref]); n++) ref = made.textures[ref.replace(/^#/, '')]
      ref = ref?.sprite ?? ref
      return ref && short(ref)
    }
    const elements = []
    for (const element of made.elements) {
      const faces = []
      for (const [direction, face] of Object.entries(element.faces)) {
        const dir = DIRS.indexOf(direction)
        const name = texture(face.texture)
        if (dir < 0) continue
        let uv = face.uv
        if (!uv) {
          const [a, b] = [UV_AT[dir](...element.from), UV_AT[dir](...element.to)]
          uv = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]
        }
        const tint = face.tintindex >= 0 ? tintOf(tints?.[face.tintindex]) : undefined
        const sheet = name?.includes(':') && await image(name)
        const part = sheet && mods.part(sheet, name, [[uv[0], uv[1]], [uv[2], uv[3]]])
        if (part) uv = part.uvs.flat()
        faces.push([dir, await cell([{ texture: name ?? 'missing', tint, part }]), ...uv, face.rotation || 0])
      }
      elements.push({ f: element.from, t: element.to, ...(element.rotation && { r: element.rotation }), s: faces })
    }
    return elements
  }

  // ---- one model, as the client draws it ----
  const models = []
  const seen = new Map()
  async function entry ({ id, tints, special }) {
    const key = JSON.stringify([id, tints, special])
    if (seen.has(key)) return seen.get(key)
    const made = model(id)
    const result = { d: displayOf(made.display) }
    // the game shows its checker for a model that is not there
    if (made.missing && !special) result.c = await cell([{ texture: id }])
    else if (special) result.s = special === 'shield' || special === 'trident' ? special : 'block'
    else if (made.generated) {
      const layers = []
      for (let n = 0; made.textures[`layer${n}`]; n++) layers.push({ texture: short(made.textures[`layer${n}`]), tint: tintOf(tints?.[n]) })
      if (layers.length) result.c = await cell(layers)
    } else if (made.elements) result.e = await elementsOf(made, tints)
    else result.s = 'block'
    models.push(result)
    seen.set(key, models.length - 1)
    return models.length - 1
  }

  // which model an item definition picks in a situation: { use: stage or null, cast, charged, gui }
  function pick (node, when) {
    const type = short(node.type ?? node['fabric:type'] ?? '')
    if (type === 'model') return { id: short(node.model), tints: node.tints }
    if (type === 'special') return { id: short(node.base), special: short(node.model.type) }
    if (type === 'composite') return pick(node.models[0], when)
    if (type === 'condition') {
      const property = short(node.property)
      const yes = property === 'using_item' ? when.use != null : property === 'fishing_rod/cast' ? when.cast : false
      return pick(yes ? node.on_true : node.on_false, when)
    }
    if (type === 'range_dispatch') {
      const property = short(node.property)
      if (property === 'use_duration' || property === 'crossbow/pull') {
        const stages = [node.fallback, ...node.entries.map((e) => e.model)]
        return pick(stages[Math.min(when.use ?? 0, stages.length - 1)], when)
      }
      return pick(node.fallback || node.entries[0].model, when)
    }
    if (type === 'select') {
      const property = short(node.property)
      const want = property === 'charge_type' ? (when.charged ? 'arrow' : null) : property === 'display_context' ? (when.gui ? 'gui' : null) : null
      const found = want && node.cases.find((c) => [c.when].flat().includes(want))
      return pick(found?.model || node.fallback || node.cases[0].model, when)
    }
    // something of a mod's own: the first model of the game's kind it names, off rather than on
    const names = (value) => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(names) : []
    const [found] = names({ ...node, type: null, 'fabric:type': null }).filter((id) => json('models', short(id))).sort((a, b) => /inactive|off$/.test(b) - /inactive|off$/.test(a))
    return { id: found ? short(found) : 'item/generated' }
  }

  // An item as the game draws it, where the files do not say it: its faces one by one.
  async function drawn ({ display, faces }) {
    const list = []
    for (const { texture: full, color, points, uvs } of faces) {
      const texture = short(full)
      const sheet = await image(texture)
      const part = sheet && mods.part(sheet, texture, uvs)
      list.push([await cell([{ texture, tint: color, part }]), ...points.flat(), ...(part?.uvs ?? uvs).flat()])
    }
    return models.push({ d: Object.fromEntries(DISPLAYS.filter((name) => display[name]).map((name) => [name, display[name]])), q: list }) - 1
  }

  const items = {}
  const names = [...jar.keys()].map((k) => /^assets\/minecraft\/items\/(.+)\.json$/.exec(k)?.[1]).filter(Boolean)
  names.push(...Object.keys(mods.all('items')))
  for (const name of names) {
    const look = looks.item(name)
    if (look?.faces.length) {
      items[name] = { idle: await drawn(look) }
      continue
    }
    const definition = json('items', name).model
    const variants = {}
    for (const [variant, when] of [['idle', {}], ['use0', { use: 0 }], ['use1', { use: 1 }], ['use2', { use: 2 }], ['cast', { cast: true }], ['charged', { charged: true }], ['gui', { gui: true }]]) {
      const index = await entry(pick(definition, when))
      if (variant === 'idle' || index !== variants.idle) variants[variant] = index
    }
    items[name] = variants
  }

  const sheet = createCanvas(COLUMNS * 16, Math.ceil(pictures.length / COLUMNS) * 16)
  const g = sheet.getContext('2d')
  pictures.forEach((picture, i) => g.drawImage(picture, (i % COLUMNS) * 16, Math.floor(i / COLUMNS) * 16))
  const data = { columns: COLUMNS, rows: sheet.height / 16, items, models }
  fs.writeFileSync(path.join(out, 'items3d.png'), sheet.toBuffer('image/png'))
  fs.writeFileSync(path.join(out, 'items3d.json'), JSON.stringify(data))
  fs.mkdirSync(path.join(out, 'misc'), { recursive: true })
  for (const [from, to] of [['shield/shield_base_nopattern', 'shield'], ['trident/trident', 'trident'], ['player/wide/steve', 'steve']]) {
    const file = read(`textures/entity/${from}.png`) ?? read(`textures/entity/${from.replace('shield/', '')}.png`)
    fs.writeFileSync(path.join(out, 'misc', `${to}.png`), file)
  }
  console.log(`${names.length} item models, ${pictures.length} item textures`)
  return { ...data, sheet }
}

module.exports = buildItemModels
