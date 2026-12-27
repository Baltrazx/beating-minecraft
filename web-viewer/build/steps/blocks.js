// Resolves the block states and models of the game into what the mesher needs: for every block
// state a list of textured quads, plus all textures as layers of one array texture.
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const { createCanvas } = require('canvas')
const { assets } = require('../sources/assets')
const mods = require('../sources/mod-files')
const looks = require('../sources/mod-looks')
const installed = require('../../../mods')
const blockEntity = require('./block-entities')
const { checkerPixels, note } = require('../missing')
const { OPAQUE, SELF_CULL, WATER, LAVA, WATERLOGGED, SOLID, LEAVES, BODY, DOWN, UP, NORTH, SOUTH, WEST, EAST } = require('../../block-flags')

const DIRS = { down: DOWN, up: UP, north: NORTH, south: SOUTH, west: WEST, east: EAST }
const NORMALS = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]

// corners as seen from outside: top left, bottom left, bottom right, top right
const CORNERS = [
  [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]],
  [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
  [[1, 1, 0], [1, 0, 0], [0, 0, 0], [0, 1, 0]],
  [[0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1]],
  [[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]],
  [[1, 1, 1], [1, 0, 1], [1, 0, 0], [1, 1, 0]]
]
// where a point lies on the texture of a face with this direction
const UV_AT = [
  (x, y, z) => [x, 16 - z],
  (x, y, z) => [x, z],
  (x, y, z) => [16 - x, 16 - y],
  (x, y, z) => [x, 16 - y],
  (x, y, z) => [z, 16 - y],
  (x, y, z) => [16 - z, 16 - y]
]

const short = (name) => name.replace(/^minecraft:/, '').replace(/^block\//, '')

function turn (v, axis, degrees, center, scale) {
  const a = degrees * Math.PI / 180
  const cos = Math.cos(a)
  const sin = Math.sin(a)
  const [i, j] = [[1, 2], [2, 0], [0, 1]][axis]
  const out = [v[0] - center[0], v[1] - center[1], v[2] - center[2]]
  const p = out[i]
  const q = out[j]
  out[i] = p * cos - q * sin
  out[j] = p * sin + q * cos
  if (scale) { out[i] *= scale; out[j] *= scale }
  return [out[0] + center[0], out[1] + center[1], out[2] + center[2]]
}

const turnDir = (dir, x, y) => {
  let n = NORMALS[dir]
  if (x) n = turn(n, 0, -x, [0, 0, 0])
  if (y) n = turn(n, 1, -y, [0, 0, 0])
  return nearest(n)
}
const nearest = (n) => NORMALS.reduce((best, m, i) => {
  const dot = m[0] * n[0] + m[1] * n[1] + m[2] * n[2]
  return dot > best.dot ? { dot, i } : best
}, { dot: -2, i: 0 }).i

module.exports = async function buildBlocks (out, version) {
  const source = assets(version)
  const states = source.json('blocks_states.json')
  const models = source.json('blocks_models.json')
  const mcData = require('minecraft-data')(version)

  // ---- textures ----
  const layers = []
  const layerOf = new Map()
  const anim = {}
  async function layer (name, part) {
    const key = part?.key ?? name
    if (layerOf.has(key)) return layerOf.get(key)
    const promise = (async () => {
      let img = await source.image(`blocks/${name}`)
      if (!img) {
        note('textures', name)
        return 0
      }
      const strip = !name.includes(':') || mods.animated(name)
      if (part) img = mods.cut(img, part.rect)
      const frames = strip && img.height > img.width && img.height % img.width === 0 ? img.height / img.width : 1
      const height = strip ? img.width * frames : img.height
      const canvas = createCanvas(16, 16 * frames)
      const g = canvas.getContext('2d')
      g.imageSmoothingEnabled = false
      g.drawImage(img, 0, 0, img.width, height, 0, 0, 16, 16 * frames)
      const first = layers.length
      const all = []
      let kind = 0 // 0 solid, 1 with holes, 2 translucent
      for (let n = 0; n < frames; n++) {
        const pixels = Buffer.from(g.getImageData(0, n * 16, 16, 16).data)
        for (let i = 3; i < pixels.length; i += 4) {
          if (pixels[i] < 250) kind = Math.max(kind, pixels[i] > 8 ? 2 : 1)
        }
        bleed(pixels)
        all.push(pixels)
      }
      for (const pixels of all) layers.push({ pixels, kind })
      if (frames > 1) anim[first] = Math.min(255, frames)
      return first
    })()
    layerOf.set(key, promise)
    return promise
  }
  // give invisible pixels the colour of their neighbours, or distant plants get a dark rim
  function bleed (pixels) {
    const known = new Uint8Array(256)
    for (let i = 0; i < 256; i++) known[i] = pixels[i * 4 + 3] > 8 ? 1 : 0
    for (let pass = 0; pass < 16; pass++) {
      const before = known.slice()
      for (let i = 0; i < 256; i++) {
        if (before[i]) continue
        const near = [i % 16 && i - 1, i % 16 < 15 && i + 1, i >= 16 && i - 16, i < 240 && i + 16].filter((n) => n !== false && before[n])
        if (!near.length) continue
        for (let c = 0; c < 3; c++) pixels[i * 4 + c] = Math.round(near.reduce((s, n) => s + pixels[n * 4 + c], 0) / near.length)
        known[i] = 1
      }
    }
  }
  layers.push({ pixels: checkerPixels(16), kind: 0 }) // 0: for missing textures

  // ---- models ----
  const resolved = new Map()
  function resolve (name) {
    name = short(name)
    if (resolved.has(name)) return resolved.get(name)
    const model = models[name] ?? {}
    resolved.set(name, { textures: {}, elements: null, missing: true }) // a model that is its own parent
    const parent = model.parent ? resolve(model.parent) : { textures: {}, elements: null, missing: !models[name] && !name.startsWith('builtin/') }
    const result = {
      textures: { ...parent.textures, ...model.textures },
      elements: model.elements ?? parent.elements,
      missing: parent.missing && !model.elements,
      custom: parent.custom || !!(model.loader ?? model['fabric:type']) // a format of its own
    }
    resolved.set(name, result)
    return result
  }
  function textureName (textures, ref) {
    for (let i = 0; i < 8 && ref; i++) {
      if (typeof ref === 'object') ref = ref.sprite
      else if (ref.startsWith('#')) ref = textures[ref.slice(1)]
      else if (textures[ref]) ref = textures[ref]
      else return short(ref)
    }
    return null
  }

  // boxes with one texture on all sides, the checker without one
  const CUBE = [[0, 0, 0, 1, 1, 1]]
  const boxModels = new Map()
  function boxModel (boxes, texture = '#missing') {
    const key = `${texture} ${JSON.stringify(boxes)}`
    if (!boxModels.has(key)) {
      const faces = Object.fromEntries(Object.entries(DIRS).map(([side, dir]) => [side, { texture, ...(boxes === CUBE && { cullface: side }) }]))
      boxModels.set(key, { textures: {}, elements: boxes.map((b) => ({ from: b.slice(0, 3).map((v) => v * 16), to: b.slice(3).map((v) => v * 16), faces })) })
    }
    return { model: boxModels.get(key) }
  }

  // What to show for a block of a mod without anything to draw. `applies`: the models its block
  // state names. Null if there really is nothing: the game does not draw it either.
  function standIn (block, stateId, applies) {
    const named = applies.filter((a) => typeof a.model === 'string').map((a) => resolve(a.model))
    const custom = named.length < applies.length || named.some((m) => m.custom)
    if (!applies.length || named.some((m) => m.missing)) {
      note('models', block.name)
      return boxModel(CUBE)
    }
    // Drawn by the mod's own code, or in a format only the mod knows: its collision boxes in the
    // colour of its breaking particles.
    if (!block.mod.entity && !block.mod.fluid && !custom) return null
    const textures = named.find((m) => Object.keys(m.textures).length)?.textures ?? {}
    const texture = textureName(textures, '#particle') ?? textureName(textures, `#${Object.keys(textures)[0]}`) ?? mods.textureLike(block.name)
    const shapes = [mcData.blockCollisionShapes.blocks[block.name]].flat()
    const boxes = block.mod.fluid ? [[0, 0, 0, 1, 0.875, 1]] : mcData.blockCollisionShapes.shapes[shapes[stateId - block.minStateId] ?? shapes[0]]
    if (!boxes?.length) {
      note('hidden', block.name)
      return null
    }
    note(custom ? 'custom' : 'boxes', block.name)
    return boxModel(boxes, texture ?? undefined)
  }

  // quads of one model, turned as the block state says
  async function quads ({ model, x = 0, y = 0, uvlock }, tint) {
    const { textures, elements } = typeof model === 'string' ? resolve(model) : model
    const list = []
    for (const element of elements ?? []) {
      const { from, to, rotation } = element
      for (const [side, face] of Object.entries(element.faces)) {
        const name = textureName(textures, face.texture)
        let dir = DIRS[side]
        const uv = face.uv ?? [UV_AT[dir](from[0], to[1], dir === UP ? from[2] : dir === DOWN ? to[2] : from[2]), UV_AT[dir](to[0], from[1], dir === UP ? to[2] : from[2])]
        let uvs
        if (face.uv) {
          const [u1, v1, u2, v2] = uv
          uvs = [[u1, v1], [u1, v2], [u2, v2], [u2, v1]]
        }
        let points = CORNERS[dir].map((c) => c.map((bit, axis) => bit ? to[axis] : from[axis]))
        if (uvs) uvs = uvs.map((_, i) => uvs[(i + (face.rotation ?? 0) / 90) % 4])
        else uvs = points.map((p) => UV_AT[dir](...p))
        if (rotation) {
          // around one axis, or newer models: around all three
          const turns = rotation.axis ? [[rotation.axis, rotation.angle]] : ['x', 'y', 'z'].filter((a) => rotation[a]).map((a) => [a, rotation[a]])
          for (const [axis, angle] of turns) {
            const scale = rotation.rescale ? 1 / Math.cos(angle * Math.PI / 180) : 0
            points = points.map((p) => turn(p, 'xyz'.indexOf(axis), angle, rotation.origin ?? [8, 8, 8], scale))
          }
        }
        if (x) points = points.map((p) => turn(p, 0, -x, [8, 8, 8]))
        if (y) points = points.map((p) => turn(p, 1, -y, [8, 8, 8]))
        dir = turnDir(dir, x, y)
        // locked textures stay with the world while the model turns
        if (uvlock && (x || y)) uvs = points.map((p) => UV_AT[dir](...p))
        const cull = face.cullface ? turnDir(DIRS[face.cullface], x, y) : -1
        const tinted = face.tintindex !== undefined ? tint : null
        const sheet = name?.includes(':') && await source.image(name)
        const part = sheet && mods.part(sheet, name, uvs)
        if (part) uvs = part.uvs
        const index = name ? await layer(name, part) : 0
        list.push([
          cull, dir, tinted?.type ?? 0, tinted?.color ?? 0xffffff, index, element.shade === false ? 0 : 1,
          ...points.flat().map((v) => Math.round(v * 4)), // 1/64 of a block
          ...uvs.flat().map((v) => Math.round(v * 16)) // 1/256 of a texture
        ])
      }
    }
    return list
  }

  // ---- block entities: see block-entities.js ----
  // their skins are a second texture array of 64x64 layers, so a face can show any part of one
  const skins = []
  const skinOf = new Map()
  // The End portal is drawn by the shader as layers of stars drifting over each other; the layer
  // holds a piece of the game's picture of them.
  let portal = -1
  async function starfield () {
    const stars = await source.image('entity/end_portal/end_portal')
    const canvas = createCanvas(64, 64)
    const g = canvas.getContext('2d')
    g.drawImage(stars, 0, 0, 64, 64, 0, 0, 64, 64)
    portal = skins.push(Buffer.from(g.getImageData(0, 0, 64, 64).data)) - 1
    return { index: portal, scale: 4, size: 1 }
  }
  async function skin (name) {
    if (!skinOf.has(name) && name === 'entity/end_portal/end_portal') skinOf.set(name, starfield())
    if (!skinOf.has(name)) {
      skinOf.set(name, (async () => {
        const img = await source.image(name)
        if (!img) {
          note('textures', name)
          return { index: skins.push(checkerPixels(64)) - 1, scale: 1, size: 1 }
        }
        const canvas = createCanvas(64, 64)
        const g = canvas.getContext('2d')
        g.imageSmoothingEnabled = false
        // skins are 64 wide in the layout used here; larger ones are scaled down
        const wide = name.includes('enderdragon') ? 256 : Math.max(64, img.width)
        g.drawImage(img, 0, 0, img.width * 64 / wide, img.height * 64 / wide)
        // small pictures that are not skins fill the whole layer
        if (img.width < 64) g.drawImage(img, 0, 0, 64, 64 * img.height / img.width)
        return { index: skins.push(Buffer.from(g.getImageData(0, 0, 64, 64).data)) - 1, scale: img.width < 64 ? 64 / img.width : 1, size: wide === 256 ? 0.25 : 1 }
      })())
    }
    return skinOf.get(name)
  }

  // the direction a face looks to most
  function facing (points) {
    const edge = (p, q) => p.map((v, n) => v - q[n])
    const [e1, e2] = [edge(points[1], points[0]), edge(points[2], points[0])]
    const normal = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
    const length = Math.hypot(...normal) || 1
    return nearest(normal.map((v) => v / length))
  }

  async function entityQuads ({ faces, turn: angle = 0, tip = 0 }) {
    const list = []
    for (const face of faces) {
      const look = await skin(face.texture)
      let points = face.points
      if (tip) points = points.map((p) => turn(p, 0, tip, [8, 8, 8]))
      if (angle) points = points.map((p) => turn(p, 1, -angle, [8, 8, 8]))
      const dir = facing(points)
      // skin layers have negative numbers
      list.push([
        -1, dir, face.color === undefined ? 0 : 4, face.color ?? 0xffffff, -look.index - 1, 1,
        ...points.flat().map((v) => Math.round(v * 4)),
        ...face.uv.flat().map((v) => Math.round(v * 4 * look.scale * look.size))
      ])
    }
    return list
  }

  // Faces as the game draws them, see mod-looks.js. Pictures of blocks and items are 16 pixels wide or cut
  // to it, all others are skins.
  async function lookQuads (faces) {
    const list = []
    const skinned = []
    for (const { texture, cull, color, points, uvs } of faces) {
      const name = short(texture)
      const sheet = await source.image(/^(block|item)\/|:/.test(name) || !name.includes('/') ? `blocks/${name}` : name)
      if (/(^|:)entity\//.test(name) && sheet) {
        const wide = Math.min(1, 64 / sheet.width)
        skinned.push({ texture: name, color, points, uv: uvs.map(([u, v]) => [u / 16 * sheet.width * wide, v / 16 * sheet.height * wide]) })
        continue
      }
      const part = sheet && mods.part(sheet, name, uvs)
      const index = await layer(name, part)
      list.push([
        cull, facing(points), color === undefined ? 0 : 4, color ?? 0xffffff, index, 1,
        ...points.flat().map((v) => Math.round(v * 4)),
        ...(part?.uvs ?? uvs).flat().map((v) => Math.round(v * 16))
      ])
    }
    return [...list, ...await entityQuads({ faces: skinned })].map((q) => intern(quadTable, quadIds, q))
  }

  function tintOf (name, props) {
    const constant = (color) => ({ type: 4, color })
    if (/^(grass_block|short_grass|tall_grass|fern|large_fern|potted_fern|sugar_cane|bush|short_dry_grass|tall_dry_grass)$/.test(name)) return { type: 1, color: 0xffffff }
    if (name === 'birch_leaves') return constant(0x80a755)
    if (name === 'spruce_leaves') return constant(0x619961)
    if (name === 'leaf_litter') return constant(0xa17448)
    if (/_leaves$|^vine$/.test(name)) return { type: 2, color: 0xffffff }
    if (/water/.test(name)) return { type: 3, color: 0xffffff }
    if (name === 'lily_pad') return constant(0x208030)
    if (name === 'redstone_wire') {
      const f = (props.power ?? 0) / 15
      const g = Math.round(255 * Math.max(0, f * f * 0.7 - 0.5))
      return constant((Math.round(255 * (f * 0.6 + (f > 0 ? 0.4 : 0.3))) << 16) | (g << 8))
    }
    if (/stem$/.test(name)) return constant(/attached/.test(name) ? 0xe0c71c : (((props.age ?? 0) * 32) << 16) | ((255 - (props.age ?? 0) * 8) << 8) | ((props.age ?? 0) * 4))
    return { type: 1, color: 0xffffff }
  }

  // ---- what each side of a model hides of the block next to it ----
  const maskTable = [null]
  const maskIds = new Map()
  // per direction: the pixels of that side of the block filled by opaque faces, 16x16 bits
  function coverOf (list) {
    const sides = [0, 0, 0, 0, 0, 0]
    for (let dir = 0; dir < 6; dir++) {
      const axis = [1, 1, 2, 2, 0, 0][dir]
      const [a, b] = [[0, 2], [0, 2], [0, 1], [0, 1], [2, 1], [2, 1]][dir]
      const bits = new Uint32Array(8)
      let any = false
      for (const id of list) {
        const q = quadTable[id]
        if (q[1] !== dir || layers[q[4]]?.kind !== 0) continue
        if (![0, 1, 2, 3].every((k) => q[6 + k * 3 + axis] === (dir & 1 ? 64 : 0))) continue
        const as = [0, 1, 2, 3].map((k) => q[6 + k * 3 + a])
        const bs = [0, 1, 2, 3].map((k) => q[6 + k * 3 + b])
        for (let y = Math.max(0, Math.ceil(Math.min(...bs) / 4)); y < Math.min(16, Math.floor(Math.max(...bs) / 4)); y++) {
          for (let x = Math.max(0, Math.ceil(Math.min(...as) / 4)); x < Math.min(16, Math.floor(Math.max(...as) / 4)); x++) {
            bits[(y * 16 + x) >> 5] |= 1 << (x & 31)
            any = true
          }
        }
      }
      if (any) sides[dir] = intern(maskTable, maskIds, Array.from(bits))
    }
    return sides.some(Boolean) ? sides : 0
  }

  // ---- block states ----
  const matches = (when, props) => {
    if (!when) return true
    if (when.OR) return when.OR.some((w) => matches(w, props))
    if (when.AND) return when.AND.every((w) => matches(w, props))
    return Object.entries(when).every(([key, value]) => String(value).split('|').includes(String(props[key])))
  }
  const variantFits = (key, props) => !key || key.split(',').every((pair) => {
    const [name, value] = pair.split('=')
    return String(props[name]) === value
  })

  const quadTable = []
  const quadIds = new Map()
  const modelTable = []
  const modelIds = new Map()
  const variantTable = []
  const variantIds = new Map()
  const byState = []
  const intern = (table, ids, value) => {
    const key = JSON.stringify(value)
    if (!ids.has(key)) ids.set(key, table.push(value) - 1)
    return ids.get(key)
  }

  function propsOf (block, stateId) {
    let n = stateId - block.minStateId
    const props = {}
    for (let i = block.states.length - 1; i >= 0; i--) {
      const s = block.states[i]
      const k = n % s.num_values
      n = Math.floor(n / s.num_values)
      props[s.name] = s.type === 'bool' ? k === 0 : s.values ? s.values[k] : k
    }
    return props
  }

  const cache = new Map()
  const quadsCached = async (apply, tint) => {
    const key = JSON.stringify([apply, tint])
    if (!cache.has(key)) cache.set(key, (await quads(apply, tint)).map((q) => intern(quadTable, quadIds, q)))
    return cache.get(key)
  }

  const waterLayer = await layer('water_still')
  const lavaLayer = await layer('lava_still')

  // the models a block state names, [] if there is no such state
  function appliesOf (definition, props) {
    if (definition?.multipart) return definition.multipart.filter((p) => matches(p.when, props)).map((p) => [].concat(p.apply)[0])
    return [].concat(Object.entries(definition?.variants ?? {}).find(([key]) => variantFits(key, props))?.[1] ?? []).slice(0, 4)
  }
  // what is drawn for a state: lists of quads, one of them is picked by position
  async function choicesOf (block, definition, stateId, props) {
    const { name } = block
    const tint = tintOf(name, props)
    const choices = []
    const look = block.mod && looks.block(name, stateId - block.minStateId)
    const applies = block.mod && appliesOf(definition, props)
    const special = block.mod ? null : blockEntity(name, props)
    const drawn = special ? (await entityQuads(special)).map((q) => intern(quadTable, quadIds, q)) : null
    if (drawn && !special.keep) choices.push(drawn)
    else if (look?.faces) choices.push(await lookQuads(look.faces))
    else if (definition?.variants) {
      const entry = Object.entries(definition.variants).find(([key]) => variantFits(key, props))?.[1]
      for (const apply of [].concat(entry ?? []).slice(0, 4)) if (typeof apply.model === 'string') choices.push(await quadsCached(apply, tint))
    } else if (definition?.multipart) {
      const list = []
      for (const part of definition.multipart) {
        const [apply] = [].concat(part.apply)
        if (typeof apply.model === 'string' && matches(part.when, props)) list.push(...await quadsCached(apply, tint))
      }
      choices.push(list)
    }
    const more = look ? await lookQuads(look.drawn) : []
    if (more.length) choices.splice(0, choices.length, ...(choices.length ? choices : [[]]).map((list) => [...list, ...more]))
    // the game itself draws nothing for some states: only guess where it was not asked
    if (block.mod && !look?.faces && !choices.some((list) => list.length)) {
      // a part that is only there in some states is no missing model
      const boxes = definition?.multipart && !applies.length ? null : standIn(block, stateId, applies)
      if (boxes) choices.splice(0, choices.length, await quadsCached(boxes, tint))
    }
    if (drawn && special.keep) choices.forEach((list, n) => { choices[n] = [...list, ...drawn] })
    return choices
  }

  if (mcData.blocksArray.at(-1).maxStateId > 65535) console.log(`Too many block states (${mcData.blocksArray.at(-1).maxStateId}): what is above 65535 is shown as unknown`)
  const broken = new Set()
  for (const block of mcData.blocksArray) {
    const { name } = block
    const definition = states[name]
    for (let stateId = block.minStateId; stateId <= block.maxStateId; stateId++) {
      const props = propsOf(block, stateId)
      let choices
      try {
        choices = await choicesOf(block, definition, stateId, props)
      } catch (err) {
        // one odd file of one mod does not cost all others their pictures
        if (!block.mod) throw err
        if (!broken.has(name)) console.log(`${name}: ${err.message}`)
        broken.add(name)
        note('models', name)
        choices = [await quadsCached(boxModel(CUBE), null)]
      }

      let flags = 0
      let level = 0
      if (name === 'water' || name === 'lava') {
        flags |= name === 'water' ? WATER : LAVA
        level = props.level ?? 0
      } else if (props.waterlogged || /^(seagrass|tall_seagrass|kelp|kelp_plant|bubble_column)$/.test(name)) flags |= WATERLOGGED
      // a full cube with nothing see-through hides whatever lies behind it
      const first = choices[0] ?? []
      const full = (q) => {
        const p = quadTable[q].slice(6, 18)
        return p.every((v) => v === 0 || v === 64)
      }
      const covered = new Set(first.filter(full).filter((q) => layers[quadTable[q][4]]?.kind === 0).map((q) => quadTable[q][1]))
      if (covered.size === 6) flags |= OPAQUE | SOLID
      else if (new Set(first.filter(full).map((q) => quadTable[q][1])).size === 6) flags |= SOLID
      if (/glass$|^ice$|^blue_ice$|^packed_ice$|^slime_block$|^honey_block$|^nether_portal$/.test(name) || /stained_glass$/.test(name)) flags |= SELF_CULL
      if (/_leaves$/.test(name)) flags |= LEAVES
      if (block.boundingBox === 'block' || name === 'lava') flags |= BODY

      const ids = choices.map((list) => intern(modelTable, modelIds, [flags, level, 0, list, coverOf(list)]))
      if (!ids.length) ids.push(intern(modelTable, modelIds, [flags, level, 0, [], 0]))
      byState[stateId] = intern(variantTable, variantIds, ids)
    }
  }

  // ---- chests and shulker boxes with their lid open: states of their own, after the real ones ----
  const open = {}
  for (const block of mcData.blocksArray) {
    if (block.mod || !/chest$|shulker_box$/.test(block.name)) continue
    for (let stateId = block.minStateId; stateId <= block.maxStateId; stateId++) {
      const props = propsOf(block, stateId)
      const special = blockEntity(block.name, props, true)
      if (!special) continue
      const drawn = (await entityQuads(special)).map((q) => intern(quadTable, quadIds, q))
      const flags = modelTable[variantTable[byState[stateId]][0]][0]
      const model = intern(modelTable, modelIds, [flags & ~(OPAQUE | SOLID), 0, 0, drawn, 0])
      open[stateId] = byState.push(intern(variantTable, variantIds, [model])) - 1
    }
  }

  // what the pages show for a block they know nothing about: the last one, see mesher.js
  const cube = await quadsCached(boxModel(CUBE), null)
  const unknown = byState.push(intern(variantTable, variantIds, [intern(modelTable, modelIds, [OPAQUE | SOLID | BODY, 0, 0, cube, coverOf(cube)])])) - 1

  // ---- biome colours ----
  const colormap = async (name) => {
    const img = await source.image(`colormap/${name}`)
    const canvas = createCanvas(img.width, img.height)
    const g = canvas.getContext('2d')
    g.drawImage(img, 0, 0)
    return (temperature, downfall) => {
      const t = Math.max(0, Math.min(1, temperature))
      const d = Math.max(0, Math.min(1, downfall)) * t
      const [r, gr, b] = g.getImageData(Math.floor((1 - t) * 255), Math.floor((1 - d) * 255), 1, 1).data
      return (r << 16) | (gr << 8) | b
    }
  }
  const grass = await colormap('grass')
  const foliage = await colormap('foliage')
  const downfall = (name) => /jungle|mushroom|swamp/.test(name) ? 0.9 : /forest|taiga|grove/.test(name) ? 0.8 : /desert|savanna|badlands|nether|wastes|delta/.test(name) ? 0 : /snowy|frozen|ice|beach/.test(name) ? 0.4 : 0.45
  const biomes = []
  for (const biome of mcData.biomesArray) {
    const { name, temperature } = biome
    let g = grass(temperature, downfall(name))
    let f = foliage(temperature, downfall(name))
    if (/badlands/.test(name)) { g = 0x90814d; f = 0x9e814d }
    if (/swamp/.test(name)) { g = 0x6a7039; f = name === 'swamp' ? 0x6a7039 : 0x8db127 }
    if (name === 'cherry_grove') { g = 0xb6db61; f = 0xb6db61 }
    if (name === 'pale_garden') { g = 0x778272; f = 0x878d76 }
    if (name === 'dark_forest') g = ((g & 0xfefefe) + 0x28340a) >> 1
    const water = name === 'swamp' ? 0x617b64 : name === 'mangrove_swamp' ? 0x3a7a6a : /warm_ocean/.test(name) && !/luke/.test(name) ? 0x43d5ee : /lukewarm/.test(name) ? 0x45adf2 : /frozen/.test(name) ? 0x3938c9 : /cold/.test(name) ? 0x3d57d6 : 0x3f76e4
    biomes[biome.id] = [g, f, water]
  }

  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(out, 'blocks.bin'), zlib.deflateSync(JSON.stringify({
    layers: layers.length, anim, water: waterLayer, lava: lavaLayer, biomes, quads: quadTable, models: modelTable, variants: variantTable, states: byState,
    kinds: layers.map((l) => l.kind), masks: maskTable, open, unknown
  }), { level: 9 }))
  fs.rmSync(path.join(out, 'blocks.json'), { force: true })
  // Where the states of the mods' blocks are in here. The server gives them other numbers at every
  // start, see server/world.js.
  const added = mcData.blocksArray.filter((b) => b.mod)
  await mods.windows(out, Object.fromEntries(added.map((b) => [b.name, [b.minStateId, b.maxStateId - b.minStateId + 1]])))
  if (added.length) console.log(`${added.length} blocks of mods`)
  // the state each block is shown in when it is held
  fs.writeFileSync(path.join(out, 'states.json'), JSON.stringify(Object.fromEntries(mcData.blocksArray.map((b) => [b.name, b.defaultState]))))
  fs.writeFileSync(path.join(out, 'blocks-info.json'), JSON.stringify({ layers: layers.length, skins: skins.length, portal }))
  fs.writeFileSync(path.join(out, 'skins.bin'), zlib.deflateSync(Buffer.concat(skins), { level: 9 }))
  fs.writeFileSync(path.join(out, 'atlas.bin'), zlib.deflateSync(Buffer.concat(layers.map((l) => l.pixels)), { level: 9 }))
  console.log(`${byState.length} block states, ${modelTable.length} models, ${quadTable.length} quads, ${layers.length} texture layers, ${skins.length} skins`)
}
