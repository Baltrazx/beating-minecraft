// What the bot wears and holds: armor on the player model, items in its hands, and in first
// person the two hands at the edge of the view.
/* global THREE */
const { cubeGeometry } = require('./mobs')

const nearest = (texture) => {
  texture.magFilter = THREE.NearestFilter
  texture.minFilter = THREE.NearestFilter
  return texture
}

const loadImage = (src) => new Promise((resolve) => {
  const img = new window.Image()
  img.onload = () => resolve(img)
  img.onerror = () => resolve(null)
  img.src = src
})

async function firstImage (version, folder, names) {
  for (const name of names) {
    const img = await loadImage(`textures/${version}/${folder}/${name}.png`)
    if (img) return img
  }
  return null
}

const standIns = window.fetch('icons.json').then((r) => r.json()).catch(() => ({}))

// ---- armor ----
// the two classic armor layers: [bone, pivot of that bone, cube]
const head = ['head', [0, 24, 0], { origin: [-4, 24, -4], size: [8, 8, 8], uv: [0, 0], inflate: 1 }]
const chest = (inflate) => ['body', [0, 24, 0], { origin: [-4, 12, -2], size: [8, 12, 4], uv: [16, 16], inflate }]
const arm = (bone, x) => [bone, [x < 0 ? -5 : 5, 22, 0], { origin: [x < 0 ? -8 : 4, 12, -2], size: [4, 12, 4], uv: [40, 16], inflate: 0.9 }, x > 0]
const leg = (bone, x, inflate) => [bone, [x, 12, 0], { origin: [x - 2, 0, -2], size: [4, 12, 4], uv: [0, 16], inflate }, x > 0]
const PARTS = [
  { layer: 'humanoid', cubes: [head] },
  { layer: 'humanoid', cubes: [chest(1.01), arm('rightArm', -1), arm('leftArm', 1)] },
  { layer: 'humanoid_leggings', cubes: [chest(0.5), leg('rightLeg', -1.9, 0.4), leg('leftLeg', 1.9, 0.39)] },
  { layer: 'humanoid', cubes: [leg('rightLeg', -1.9, 0.9), leg('leftLeg', 1.9, 0.89)] }
]

const armorMaterials = {}
function armorMaterial (layer, item) {
  const material = item.split('_')[0]
  const kind = { golden: 'gold', turtle: 'turtle_scute' }[material] || material
  return (armorMaterials[`${layer}/${kind}`] ||= new THREE.MeshLambertMaterial({
    map: (() => {
      const texture = nearest(new THREE.TextureLoader().load(`equipment/${layer}/${kind}.png`))
      texture.flipY = false
      return texture
    })(),
    color: kind === 'leather' ? 0xa06540 : 0xffffff,
    alphaTest: 0.1,
    side: THREE.DoubleSide
  }))
}

function wear (player, armor) {
  const meshes = []
  PARTS.forEach(({ layer, cubes }, i) => {
    const item = armor[i]?.name
    if (!item || !/_(helmet|chestplate|leggings|boots)$/.test(item)) return
    for (const [bone, pivot, cube, mirror] of cubes) {
      const target = player.getObjectByName(bone)
      if (!target) continue
      // left limbs use the right limb's texture, mirrored
      const geometry = cubeGeometry({ ...cube, uv: cube.uv }, { mirror }, 64, 32)
      const mesh = new THREE.Mesh(geometry, armorMaterial(layer, item))
      mesh.position.set(-pivot[0], -pivot[1], -pivot[2])
      target.add(mesh)
      meshes.push(mesh)
    }
  })
  return meshes
}

// ---- items ----
function pixels (img) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 16 })
  const g = canvas.getContext('2d')
  g.drawImage(img, 0, 0, 16, 16, 0, 0, 16, 16)
  return g.getImageData(0, 0, 16, 16).data
}

// Every pixel of the flat item texture becomes a little block, as the game does it.
// Units are texture pixels, the middle of the picture is the origin, u points to +x.
function extrude (img) {
  const data = pixels(img)
  const box = new THREE.BoxGeometry(1, 1, 1).toNonIndexed()
  const corner = box.attributes.position
  const normal = box.attributes.normal
  const positions = []
  const normals = []
  const colors = []
  const color = new THREE.Color()
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const i = (y * 16 + x) * 4
      if (data[i + 3] < 128) continue
      color.setRGB(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255)
      for (let v = 0; v < corner.count; v++) {
        positions.push(corner.getX(v) + x - 7.5, corner.getY(v) + 7.5 - y, corner.getZ(v))
        normals.push(normal.getX(v), normal.getY(v), normal.getZ(v))
        colors.push(color.r, color.g, color.b)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  return new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ vertexColors: true }))
}

const textureOf = (img, sx = 0, sy = 0, w = 16, h = 16, tint) => {
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h })
  const g = canvas.getContext('2d')
  g.drawImage(img, sx, sy, w, h, 0, 0, w, h)
  if (tint) {
    g.globalCompositeOperation = 'multiply'
    g.fillStyle = tint
    g.fillRect(0, 0, w, h)
    g.globalCompositeOperation = 'destination-in'
    g.drawImage(img, sx, sy, w, h, 0, 0, w, h)
  }
  return nearest(new THREE.CanvasTexture(canvas))
}

// { object, type }: object is 16 units wide
async function buildItem (version, item) {
  if (item.name === 'shield') {
    const skin = await firstImage(version, 'entity/shield', ['shield_base_nopattern'])
    if (!skin) return null
    const wood = new THREE.MeshLambertMaterial({ color: 0x6b5433 })
    const front = new THREE.MeshLambertMaterial({ map: textureOf(skin, 2, 2, 12, 22) })
    return { type: 'shield', object: new THREE.Mesh(new THREE.BoxGeometry(12, 22, 1.2), [wood, wood, wood, wood, front, front]) }
  }
  if (item.cube) {
    const name = item.name
    const top = await firstImage(version, 'blocks', [`${name}_top`, name])
    const front = await firstImage(version, 'blocks', [`${name}_front`, `${name}_side`, name, `${name}_top`])
    const side = await firstImage(version, 'blocks', [`${name}_side`, name, `${name}_top`])
    if (top && front && side) {
      const leaves = /leaves/.test(name) ? '#79c05a' : null
      const face = (img, tint) => new THREE.MeshLambertMaterial({ map: textureOf(img, 0, 0, 16, 16, tint), alphaTest: 0.1 })
      const sides = face(side, leaves)
      const lid = face(top, leaves || (name === 'grass_block' ? '#79c05a' : null))
      return { type: 'block', object: new THREE.Mesh(new THREE.BoxGeometry(16, 16, 16), [sides, sides, lid, lid, face(front, leaves), sides]) }
    }
  }
  let img = await firstImage(version, 'items', [item.name]) ||
    await firstImage(version, 'blocks', [item.name, `${item.name}_front`, `${item.name}_side`, `${item.name}_top`])
  // no picture of its own (bed, slab, fence): see scripts/block-textures.js
  if (!img) {
    const standIn = (await standIns)[item.name]
    const texture = standIn?.shape === 'bed' ? `blocks/${item.name.replace(/_bed$/, '_wool')}` : standIn?.texture
    const [folder, file] = texture && !texture.startsWith('entity/') ? texture.split('/') : ['blocks', 'oak_planks']
    if (standIn) img = await firstImage(version, folder, [file])
  }
  return img && { type: /_(sword|pickaxe|axe|shovel|hoe)$/.test(item.name) ? 'tool' : 'item', object: extrude(img) }
}

// Put an item into one hand of the player model. x is -1 for the right hand, 1 for the left.
function grip (player, x, { object, type }) {
  const bone = player.getObjectByName(x < 0 ? 'rightArm' : 'leftArm')
  if (!bone) return null
  const holder = new THREE.Group()
  // model coordinates from here on
  holder.position.set(x < 0 ? 5 : -5, -22, 0)
  if (type === 'shield') {
    object.scale.setScalar(0.75)
    object.rotation.y = x * Math.PI / 2
    object.position.set(x * 8.9, 15, -1)
  } else if (type === 'block') {
    object.scale.setScalar(0.3)
    object.rotation.y = Math.PI / 4
    object.position.set(x * 6, 11, -2.5)
  } else {
    // the picture stands upright along the arm: handle in the fist, head forward and up
    const scale = type === 'tool' ? 0.8 : 0.5
    object.scale.setScalar(scale)
    object.rotation.y = Math.PI / 2
    const reach = type === 'tool' ? 4.5 : 1
    object.position.set(x * 6, 13 + reach * scale, -1 - reach * scale)
  }
  holder.add(object)
  bone.add(holder)
  return holder
}

// The same item as seen by the bot itself, fixed to the camera and drawn over the world.
function viewModel ({ object, type }, x) {
  const holder = new THREE.Group()
  const side = x < 0 ? 1 : -1 // the right hand is on the right of the screen
  const size = { shield: 0.018, block: 0.012, tool: 0.023, item: 0.018 }[type]
  object.scale.setScalar(size)
  if (type === 'shield') object.rotation.set(0, side * -0.35, 0)
  else if (type === 'block') object.rotation.set(0.35, side * 0.7, 0)
  else object.rotation.set(0, side * -1.25, type === 'tool' ? 0.1 : 0)
  holder.add(object)
  holder.userData.side = side
  holder.position.set(side * 0.45, type === 'shield' ? -0.34 : -0.27, -0.85)
  return holder
}

function createEquipment (viewer, version) {
  let dressed = null // the player model currently wearing `key`
  let key = null
  let worn = []
  let handKey = null
  let hands = []
  // the hands have a scene of their own, drawn over the world so they never stick in a wall
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 10)
  const sun = new THREE.DirectionalLight(0xffffff, 0.5)
  sun.position.set(0.5, 1, 0.7)
  scene.add(new THREE.AmbientLight(0xffffff, 0.7), sun)

  async function update (state, showHands) {
    const player = viewer.entities.entities.self
    const main = state.hotbar?.[state.held] || null
    const off = state.offhand || null
    const armor = state.armor || []
    const wanted = [...armor, main, off].map((i) => i?.name).join()
    if (player && (player !== dressed || wanted !== key)) {
      dressed = player
      key = wanted
      for (const mesh of worn) mesh.parent?.remove(mesh)
      worn = wear(player, armor)
      for (const [item, x] of [[main, -1], [off, 1]]) {
        if (!item) continue
        const built = await buildItem(version(), item)
        // something newer may have arrived while the textures were loading
        if (!built || key !== wanted || dressed !== player) continue
        const holder = grip(player, x, built)
        if (holder) worn.push(holder)
      }
    }
    const inView = showHands ? [main, off].map((i) => i?.name).join() : ''
    if (inView !== handKey) {
      handKey = inView
      for (const hand of hands) scene.remove(hand)
      hands = []
      if (!showHands) return
      for (const [item, x] of [[main, -1], [off, 1]]) {
        if (!item) continue
        const built = await buildItem(version(), item)
        if (!built || handKey !== inView) continue
        const hand = viewModel(built, x)
        scene.add(hand)
        hands.push(hand)
      }
    }
  }
  function renderHands (renderer, aspect) {
    if (!hands.length) return
    if (camera.aspect !== aspect) {
      camera.aspect = aspect
      camera.updateProjectionMatrix()
    }
    // keep both hands inside the picture, whatever shape the window has
    for (const hand of hands) hand.position.x = hand.userData.side * 0.33 * Math.min(aspect, 1.8)
    renderer.autoClear = false
    renderer.clearDepth()
    renderer.render(scene, camera)
    renderer.autoClear = true
  }

  return { update, renderHands }
}

module.exports = { createEquipment }
