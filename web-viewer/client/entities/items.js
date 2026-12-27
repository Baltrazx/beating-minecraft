// Items in the world: lying on the ground, held in a hand, and armor on the player model. Shapes
// and placing come from the game's own item models (build/steps/item-models.js): an item is built in
// "item pixels", 16 to the block with the middle at the origin, and the model's display transform
// for the situation puts it into a hand, onto the ground or onto a head.
const THREE = require('three')
const { cubeGeometry, modelMaterial } = require('./models')
const { PASSES, blockMaterials, blockGeometry } = require('../terrain/materials')
const { onChange } = require('../changes')

// ---- geometry ----
function collector () {
  const positions = []
  const uvs = []
  const colors = []
  const indices = []
  return {
    // corners as seen from outside: top left, bottom left, bottom right, top right
    quad (corners, uv, shade) {
      const start = positions.length / 3
      for (let i = 0; i < 4; i++) {
        positions.push(...corners[i])
        uvs.push(...uv[i])
        colors.push(shade, shade, shade)
      }
      indices.push(start, start + 1, start + 2, start, start + 2, start + 3)
    },
    geometry () {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      geometry.setIndex(indices)
      return geometry
    }
  }
}

// A flat picture one pixel thick, as the game makes items: the picture on the front and the back,
// and an edge wherever an opaque pixel borders on a transparent one.
// `data`: 16x16 RGBA; `uvOf(x, y)`: texture coordinates of a point given in item pixels from the top left
function extrude (data, uvOf) {
  const out = collector()
  const opaque = (x, y) => x >= 0 && y >= 0 && x < 16 && y < 16 && data[(y * 16 + x) * 4 + 3] >= 128
  const whole = [uvOf(0, 0), uvOf(0, 16), uvOf(16, 16), uvOf(16, 0)]
  out.quad([[-8, 8, 0.5], [-8, -8, 0.5], [8, -8, 0.5], [8, 8, 0.5]], whole, 1)
  out.quad([[8, 8, -0.5], [8, -8, -0.5], [-8, -8, -0.5], [-8, 8, -0.5]], [whole[3], whole[2], whole[1], whole[0]], 1)
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      if (!opaque(x, y)) continue
      const uv = Array(4).fill(uvOf(x + 0.5, y + 0.5))
      const [l, r, t, b] = [x - 8, x - 7, 8 - y, 7 - y]
      if (!opaque(x, y - 1)) out.quad([[l, t, -0.5], [l, t, 0.5], [r, t, 0.5], [r, t, -0.5]], uv, 0.95)
      if (!opaque(x, y + 1)) out.quad([[l, b, 0.5], [l, b, -0.5], [r, b, -0.5], [r, b, 0.5]], uv, 0.6)
      if (!opaque(x - 1, y)) out.quad([[l, t, -0.5], [l, b, -0.5], [l, b, 0.5], [l, t, 0.5]], uv, 0.75)
      if (!opaque(x + 1, y)) out.quad([[r, t, 0.5], [r, b, 0.5], [r, b, -0.5], [r, t, -0.5]], uv, 0.75)
    }
  }
  return out.geometry()
}

const CORNERS = [
  [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]],
  [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
  [[1, 1, 0], [1, 0, 0], [0, 0, 0], [0, 1, 0]],
  [[0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1]],
  [[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]],
  [[1, 1, 1], [1, 0, 1], [1, 0, 0], [1, 1, 0]]
]
const SHADE = [0.55, 1, 0.82, 0.82, 0.65, 0.65] // down, up, north, south, west, east
const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) }
const point = new THREE.Vector3()

// single faces, as the game drew them: cell, the corners, their places on the texture
function facesOf (list, uvOf) {
  const out = collector()
  for (const [cell, ...n] of list) {
    const corners = [0, 3, 6, 9].map((i) => [n[i] - 8, n[i + 1] - 8, n[i + 2] - 8])
    const [a, b, c] = corners.map((p) => new THREE.Vector3(...p))
    const { x, y, z } = b.sub(a).cross(c.sub(a))
    const shade = Math.abs(y) >= Math.max(Math.abs(x), Math.abs(z)) ? SHADE[y > 0 ? 1 : 0] : Math.abs(z) >= Math.abs(x) ? SHADE[2] : SHADE[4]
    out.quad(corners, [12, 14, 16, 18].map((i) => uvOf(cell, n[i], n[i + 1])), shade)
  }
  return out.geometry()
}

// boxes of a block model, as the item models of blocks have them
function elements (list, uvOf) {
  const out = collector()
  for (const { f, t, r, s } of list) {
    const turns = !r ? [] : r.axis ? [[r.axis, r.angle]] : ['z', 'y', 'x'].filter((a) => r[a]).map((a) => [a, r[a]])
    for (const [dir, cell, u1, v1, u2, v2, rotation] of s) {
      const corners = CORNERS[dir].map((c) => {
        point.fromArray(c.map((top, i) => top ? t[i] : f[i]))
        if (turns.length) {
          point.sub(new THREE.Vector3(...r.origin))
          for (const [axis, angle] of turns) point.applyAxisAngle(AXES[axis], angle * Math.PI / 180)
          point.add(new THREE.Vector3(...r.origin))
        }
        return [point.x - 8, point.y - 8, point.z - 8]
      })
      const uv = [[u1, v1], [u1, v2], [u2, v2], [u2, v1]].map(([u, v]) => uvOf(cell, u, v))
      out.quad(corners, corners.map((_, i) => uv[(i + rotation / 90) % 4]), SHADE[dir])
    }
  }
  return out.geometry()
}

// The boxes of the game's entity models (shield, trident, arm): `at` and `size` in pixels, y down,
// `uv` the corner of the box's unfolded picture. `map` takes a point into the wanted space.
function entityBoxes (list, width, height, map = (p) => p) {
  const out = collector()
  for (const { at, size: [w, h, d], uv: [u, v], inflate = 0, mirror } of list) {
    const [x0, y0, z0] = at.map((a) => a - inflate)
    const [x1, y1, z1] = at.map((a, i) => a + [w, h, d][i] + inflate)
    const face = (corners, [fx, fy, fw, fh], shade) => {
      let rect = [[fx, fy], [fx, fy + fh], [fx + fw, fy + fh], [fx + fw, fy]]
      if (mirror) rect = [rect[3], rect[2], rect[1], rect[0]]
      out.quad(corners.map(map), rect.map(([a, b]) => [a / width, b / height]), shade)
    }
    face([[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]], [u + d, v, w, d], 1)
    face([[x0, y1, z1], [x0, y1, z0], [x1, y1, z0], [x1, y1, z1]], [u + d + w, v, w, d], 0.6)
    face([[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], [u + d, v + d, w, h], 0.9)
    face([[x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [x0, y0, z1]], [u + d + w + d, v + d, w, h], 0.8)
    face([[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0]], [u, v + d, d, h], 0.7)
    face([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [u + d + w, v + d, d, h], 0.7)
  }
  return out.geometry()
}

const SPECIAL = {
  shield: {
    texture: 'assets/misc/shield.png',
    size: [64, 64],
    boxes: [{ at: [-6, -11, -2], size: [12, 22, 1], uv: [0, 0] }, { at: [-1, -3, -1], size: [2, 6, 6], uv: [26, 0] }]
  },
  trident: {
    texture: 'assets/misc/trident.png',
    size: [32, 32],
    boxes: [
      { at: [-0.5, 2, -0.5], size: [1, 25, 1], uv: [0, 6] }, { at: [-1.5, 0, -0.5], size: [3, 2, 1], uv: [4, 0] },
      { at: [-2.5, -3, -0.5], size: [1, 4, 1], uv: [4, 3] }, { at: [-0.5, -4, -0.5], size: [1, 4, 1], uv: [0, 0] },
      { at: [1.5, -3, -0.5], size: [1, 4, 1], uv: [4, 3], mirror: true }
    ]
  }
}
// the game draws these with y and z turned over, from the item's corner
const specialSpace = ([x, y, z]) => [x - 8, -y - 8, -z - 8]

// ---- what the shapes are made of ----
let sheet = null // the textures of all item models: { material, data, width, height, columns }
function sheetOf (assets) {
  if (sheet) return sheet
  const image = assets.modelSheet
  const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
  const g = canvas.getContext('2d', { willReadFrequently: true })
  g.drawImage(image, 0, 0)
  const texture = new THREE.CanvasTexture(canvas)
  texture.magFilter = texture.minFilter = THREE.NearestFilter
  texture.generateMipmaps = false
  texture.colorSpace = THREE.SRGBColorSpace
  texture.flipY = false
  const material = new THREE.MeshBasicMaterial({ map: texture, vertexColors: true, alphaTest: 0.5, side: THREE.DoubleSide })
  return (sheet = { material, context: g, width: image.width, height: image.height, columns: assets.models.columns })
}

const geometries = new Map() // model index or icon name -> geometry
const cached = (key, make) => geometries.get(key) || geometries.set(key, make()).get(key)

function cellMesh (assets, index, cell) {
  const { material, context, width, height, columns } = sheetOf(assets)
  const geometry = cached(index, () => {
    const x0 = (cell % columns) * 16
    const y0 = Math.floor(cell / columns) * 16
    return extrude(context.getImageData(x0, y0, 16, 16).data, (x, y) => [(x0 + x) / width, (y0 + y) / height])
  })
  return new THREE.Mesh(geometry, material)
}

function elementMesh (assets, index, list, make = elements) {
  const { material, width, height, columns } = sheetOf(assets)
  // a hair inside the cell, so that no neighbour shows at the edges
  const inside = (c) => c * (1 - 0.02 / 16) + 0.01
  const geometry = cached(index, () => make(list, (cell, u, v) => [((cell % columns) * 16 + inside(u)) / width, (Math.floor(cell / columns) * 16 + inside(v)) / height]))
  return new THREE.Mesh(geometry, material)
}

// the picture for what has none, flat as an item
const checker = () => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 16 })
  const g = canvas.getContext('2d', { willReadFrequently: true })
  g.fillRect(0, 0, 16, 16)
  g.fillStyle = '#f800f8'
  g.fillRect(8, 0, 8, 8)
  g.fillRect(0, 8, 8, 8)
  return canvas
}
let checkerMaterial = null
function checkerMesh () {
  if (!checkerMaterial) {
    const texture = new THREE.CanvasTexture(checker())
    texture.magFilter = texture.minFilter = THREE.NearestFilter
    texture.generateMipmaps = false
    texture.colorSpace = THREE.SRGBColorSpace
    texture.flipY = false
    checkerMaterial = new THREE.MeshBasicMaterial({ map: texture, vertexColors: true, side: THREE.DoubleSide })
  }
  return new THREE.Mesh(cached('checker', () => extrude(new Uint8Array(1024).fill(255), (x, y) => [x / 16, y / 16])), checkerMaterial)
}

// the flat inventory picture, for what has no model of its own
let iconMaterial = null
function iconMesh (assets, name) {
  const entry = assets.icons.items[name]
  if (!entry) return checkerMesh()
  const { size, columns, rows } = assets.icons
  const x0 = (entry[0] % columns) * size
  const y0 = Math.floor(entry[0] / columns) * size
  if (!iconMaterial) {
    const texture = new THREE.Texture(assets.sheet)
    texture.magFilter = texture.minFilter = THREE.NearestFilter
    texture.generateMipmaps = false
    texture.colorSpace = THREE.SRGBColorSpace
    texture.flipY = false
    texture.needsUpdate = true
    iconMaterial = new THREE.MeshBasicMaterial({ map: texture, vertexColors: true, alphaTest: 0.5, side: THREE.DoubleSide })
  }
  const geometry = cached(`icon:${name}`, () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 16 })
    const g = canvas.getContext('2d', { willReadFrequently: true })
    g.imageSmoothingEnabled = false
    g.drawImage(assets.sheet, x0, y0, size, size, 0, 0, 16, 16)
    return extrude(g.getImageData(0, 0, 16, 16).data, (x, y) => [(x0 + x * size / 16) / (columns * size), (y0 + y * size / 16) / (rows * size)])
  })
  return new THREE.Mesh(geometry, iconMaterial)
}

// other pictures: everything made of the old ones is made again
onChange(() => {
  for (const geometry of geometries.values()) geometry.dispose()
  geometries.clear()
  for (const material of [sheet?.material, iconMaterial]) {
    material?.map.dispose()
    material?.dispose()
  }
  sheet = iconMaterial = shared = null
})

let shared = null
const lit = () => ({ daylight: { value: 1 }, ambient: { value: 0.1 }, time: { value: 0 }, fogColor: { value: new THREE.Vector3() }, fogNear: { value: 1000 }, fogFar: { value: 1001 }, cutFrom: { value: new THREE.Vector3() }, cutTo: { value: new THREE.Vector3() } })

// a block on its own, 1 block wide with its corner at the returned object's origin
// `owner`: an entity whose light the mesh takes on (see Actor.blockLook)
async function blockMesh (assets, state, owner) {
  const surfaces = await assets.workers.block(state)
  let look
  if (owner) look = owner.blockMaterialsSet ||= blockMaterials(assets.look, owner.uniforms).plain
  else look = shared ||= blockMaterials(assets.look, lit()).plain
  const group = new THREE.Group()
  for (const pass of PASSES) {
    if (surfaces?.[pass]) group.add(new THREE.Mesh(blockGeometry(surfaces[pass]), look[pass]))
  }
  if (!group.children.length) return null
  group.scale.setScalar(1 / 64)
  return group
}

// for what the pictures do not cover: the workers draw the checker
const UNKNOWN = 65535
const blockState = async (assets, name) => assets.states[name]

// one model of an item as an object in item pixels
async function shapeOf (assets, name, index, owner) {
  const model = assets.models.models[index]
  if (model.c !== undefined) return cellMesh(assets, index, model.c)
  if (model.e) return elementMesh(assets, index, model.e)
  if (model.q) return elementMesh(assets, index, model.q, facesOf)
  const special = SPECIAL[model.s]
  if (special) return new THREE.Mesh(cached(model.s, () => entityBoxes(special.boxes, ...special.size, specialSpace)), modelMaterial(special.texture))
  // chests, beds, heads and the like look as the block does
  const state = await blockState(assets, name)
  const mesh = state !== undefined && await blockMesh(assets, state, owner)
  if (!mesh) return iconMesh(assets, name)
  mesh.scale.setScalar(16 / 64)
  mesh.position.set(-8, -8, -8)
  return new THREE.Group().add(mesh)
}

// the display transform of a model: translation, rotation, scale; mirrored for the left hand
function displayMatrix (model, context, left) {
  const key = context === 'ground' || context === 'head' || context === 'fixed' ? context : `${context}_${left ? 'lefthand' : 'righthand'}`
  const [rx, ry, rz, tx, ty, tz, sx, sy, sz] = model.d[key] || model.d[`${context}_righthand`] || [0, 0, 0, 0, 0, 0, 1, 1, 1]
  const side = left ? -1 : 1
  const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx * Math.PI / 180, side * ry * Math.PI / 180, side * rz * Math.PI / 180, 'XYZ'))
  return new THREE.Matrix4().compose(new THREE.Vector3(side * tx, ty, tz), turn, new THREE.Vector3(sx, sy, sz))
}

// An item ready for one place: context is 'firstperson', 'thirdperson', 'ground' or 'head'.
// `set` chooses how it looks just now: 'idle', 'use0' to 'use2', 'cast' or 'charged'.
async function buildItem (assets, name, context, left, owner) {
  const variants = assets.models.items[name] || null
  const object = new THREE.Group()
  const made = new Map() // model index -> object
  for (const index of new Set(Object.entries(variants || {}).filter(([v]) => v !== 'gui').map(([, i]) => i))) {
    const model = assets.models.models[index]
    const shape = await shapeOf(assets, name, index, owner)
    if (!shape) continue
    const placed = new THREE.Group().add(shape)
    placed.matrixAutoUpdate = false
    placed.matrix.copy(displayMatrix(model, context, left))
    placed.visible = index === variants.idle
    made.set(index, placed)
    object.add(placed)
  }
  if (!made.size) {
    const flat = iconMesh(assets, name)
    if (!flat) return null
    object.add(flat)
  }
  const display = assets.models.models[variants?.idle]
  return {
    object,
    display,
    set (variant) {
      const wanted = variants?.[variant] ?? variants?.idle
      for (const [index, placed] of made) placed.visible = index === wanted
    }
  }
}

// ---- using what is held ----
const FOOD = /^(apple|golden_apple|enchanted_golden_apple|golden_carrot|carrot|potato|baked_potato|poisonous_potato|beetroot|melon_slice|glow_berries|sweet_berries|bread|cookie|pumpkin_pie|rotten_flesh|spider_eye|dried_kelp|chorus_fruit|(cooked_)?(porkchop|beef|chicken|mutton|rabbit|cod|salmon)|tropical_fish|pufferfish|.*_stew|.*_soup)$/
function useKind (name) {
  if (!name) return null
  if (name === 'shield') return 'block'
  if (name === 'bow' || name === 'crossbow' || name === 'trident') return name
  if (/^(potion|milk_bucket|honey_bottle|ominous_bottle)$/.test(name)) return 'drink'
  return FOOD.test(name) ? 'eat' : null
}

// which hand is busy: 0 main, 1 off, null none
function useHand (main, off, using, offhand) {
  if (!using) return null
  if (offhand && useKind(off)) return 1
  if (useKind(main)) return 0
  return useKind(off) ? 1 : null
}

// how the item looks after `ticks` of using it
function variantOf (name, using, ticks, { charged, cast } = {}) {
  // a loaded crossbow stays loaded, whether the button is still down or not
  if (name === 'crossbow' && charged) return 'charged'
  if (using) {
    if (name === 'bow') return ticks / 20 >= 0.9 ? 'use2' : ticks / 20 >= 0.65 ? 'use1' : 'use0'
    if (name === 'crossbow') return ticks / 25 >= 1 ? 'use2' : ticks / 25 >= 0.58 ? 'use1' : 'use0'
    return 'use0'
  }
  if (name === 'fishing_rod' && cast) return 'cast'
  return 'idle'
}

// ---- on a model ----
const chain = (...matrices) => matrices.reduce((all, m) => all.multiply(m), new THREE.Matrix4())
const move = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z)
const spin = (axis, degrees) => new THREE.Matrix4()[`makeRotation${axis}`](degrees * Math.PI / 180)
const resize = (x, y, z) => new THREE.Matrix4().makeScale(x, y, z)

function holder (bone, matrix, object) {
  const group = new THREE.Group()
  group.matrixAutoUpdate = false
  group.matrix.copy(matrix)
  group.add(object)
  bone.content.add(group)
  return group
}

// where the arm's cubes end, in the bone's coordinates
function armShape (bone) {
  const box = new THREE.Box3()
  const own = bone.content.children[0]
  own?.traverse((node) => {
    if (!node.isMesh) return
    node.geometry.computeBoundingBox()
    box.union(node.geometry.boundingBox)
  })
  return box.isEmpty() ? null : box
}

// Put an item into one hand of a model, as the game does for players and zombie-like mobs.
// A baby with a shape of its own has small limbs: what it holds and wears has to shrink to them.
function grip (model, left, held, baby) {
  const bone = model.bones[left ? 'leftarm' : 'rightarm']
  if (!bone) return null
  const [px, py, pz] = bone.pivot
  const side = left ? -1 : 1
  // other mobs have thinner or longer arms than a player, whose hand is 1 to the side and 10 down
  const arm = armShape(bone)
  const x = arm ? (arm.min.x + arm.max.x) / 2 - (px - side) : 0
  const y = arm ? Math.round(arm.min.y - (py - 10)) : 0
  const matrix = chain(move(px + x, py + y, pz), resize(1, -1, 1), spin('X', -90), spin('Y', 180), move(side, 2, -10))
  if (baby && arm) {
    // half the size, around the end of the arm
    const end = [(arm.min.x + arm.max.x) / 2, arm.min.y, (arm.min.z + arm.max.z) / 2]
    matrix.premultiply(chain(move(...end), resize(0.5, 0.5, 0.5), move(...end.map((n) => -n))))
  }
  return holder(bone, matrix, held.object)
}

// the box of the biggest cube of a bone: the limb itself, not its ears or overlays
function limb (bone) {
  let best = null
  let most = 0
  bone.content.children[0]?.traverse((node) => {
    if (!node.isMesh) return
    node.geometry.computeBoundingBox()
    const size = node.geometry.boundingBox.getSize(new THREE.Vector3())
    const volume = size.x * size.y * size.z
    if (volume > most) [best, most] = [node.geometry.boundingBox, volume]
  })
  return best
}

// a block or a head of something worn as a hat
function crown (model, held, baby) {
  const bone = model.bones.head
  if (!bone) return null
  const matrix = chain(move(...bone.pivot), resize(1, -1, 1), move(0, -4, 0), spin('Y', 180), resize(0.625, -0.625, -0.625))
  if (baby) matrix.premultiply(chain(move(...bone.pivot), resize(0.75, 0.75, 0.75), move(...bone.pivot.map((n) => -n))))
  return holder(bone, matrix, held.object)
}

// ---- armor ----
// the two classic armor layers: [bone, cube, mirrored]
const head = ['head', { origin: [-4, 24, -4], size: [8, 8, 8], uv: [0, 0], inflate: 1 }]
const chest = (inflate) => ['body', { origin: [-4, 12, -2], size: [8, 12, 4], uv: [16, 16], inflate }]
const arm = (bone, x) => [bone, { origin: [x < 0 ? -8 : 4, 12, -2], size: [4, 12, 4], uv: [40, 16], inflate: 0.9 }, x > 0]
const leg = (bone, x, inflate) => [bone, { origin: [x - 2, 0, -2], size: [4, 12, 4], uv: [0, 16], inflate }, x > 0]
const PARTS = [
  { layer: 'humanoid', cubes: [head] },
  { layer: 'humanoid', cubes: [chest(1.01), arm('rightarm', -1), arm('leftarm', 1)] },
  { layer: 'humanoid_leggings', cubes: [chest(0.5), leg('rightleg', -1.9, 0.4), leg('leftleg', 1.9, 0.39)] },
  { layer: 'humanoid', cubes: [leg('rightleg', -1.9, 0.9), leg('leftleg', 1.9, 0.89)] }
]
// the elytra's two wings, hung at the shoulders; folded, unless the wearer sneaks or glides
// one wing; the other is its mirror image
const WING = { origin: [-5, 4, 2], size: [10, 20, 2], uv: [22, 0], inflate: 1 }
function spread (meshes, sneaking, flying) {
  // flying: 0 for folded, as standing or sneaking, to 1 for wide open
  const open = Number(flying) || 0
  const [fx, fz] = sneaking ? [0.7, 0.78] : [0.26, 0.26]
  const [x, z] = [fx + (0.35 - fx) * open, fz + (1.5 - fz) * open]
  for (const mesh of meshes) mesh.parent.rotation.set(-x, 0, z * mesh.userData.wing, 'ZYX')
}

function elytra (model, baby) {
  const bone = model.bones.body
  if (!bone) return []
  const look = modelMaterial('assets/game/entity/equipment/wings/elytra.png')
  // a baby's body is smaller than the one the wings are made for
  const body = baby && limb(bone)
  const scale = body ? (body.max.y - body.min.y) / 12 : 1
  const meshes = [1, -1].map((side) => {
    const pivot = [5 * side, 24, 2]
    const mesh = new THREE.Mesh(cubeGeometry(WING, { mirror: true }, 64, 32), look)
    mesh.position.set(-pivot[0], -pivot[1], -pivot[2])
    mesh.scale.x = side
    mesh.userData.wing = side
    const hinge = new THREE.Group()
    hinge.position.fromArray(pivot)
    if (body) hinge.position.set((body.min.x + body.max.x) / 2 + pivot[0] * scale, body.max.y, body.max.z)
    hinge.scale.setScalar(scale)
    hinge.add(mesh)
    bone.content.add(hinge)
    return mesh
  })
  spread(meshes)
  return meshes
}

const isArmor = (item) => /_(helmet|chestplate|leggings|boots)$/.test(item || '')

// armor: [head, chest, legs, feet] item names; returns the added meshes
function wear (model, armor, baby) {
  const meshes = []
  PARTS.forEach(({ layer, cubes }, i) => {
    const item = armor[i]
    if (!isArmor(item)) return
    const material = item.replace(/_[a-z]+$/, '')
    const kind = { golden: 'gold', turtle: 'turtle_scute' }[material] || material
    const look = modelMaterial(`assets/equipment/${layer}/${kind.replace(':', '/')}.png`, kind === 'leather' ? 0xa06540 : 0xffffff)
    for (const [name, cube, mirror] of cubes) {
      const bone = model.bones[name]
      if (!bone) continue
      // left limbs use the right limb's texture, mirrored
      const mesh = new THREE.Mesh(cubeGeometry(cube, { mirror }, 64, 32), look)
      // stretched from the grown-up's limb onto the baby's
      const to = baby && limb(bone)
      if (to) {
        mesh.geometry.computeBoundingBox()
        const from = mesh.geometry.boundingBox
        mesh.scale.copy(to.getSize(new THREE.Vector3())).divide(from.getSize(new THREE.Vector3())).multiplyScalar(1.08)
        mesh.position.copy(to.getCenter(new THREE.Vector3())).sub(from.getCenter(new THREE.Vector3()).multiply(mesh.scale))
      }
      bone.content.add(mesh)
      meshes.push(mesh)
    }
  })
  if (armor[1] === 'elytra') meshes.push(...elytra(model, baby))
  return meshes
}

module.exports = { buildItem, grip, crown, wear, spread, isArmor, useKind, useHand, variantOf, entityBoxes, blockMesh, blockState, checker, UNKNOWN }
