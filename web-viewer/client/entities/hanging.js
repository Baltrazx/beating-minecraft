// What the game draws with renderers of its own: item frames, paintings and the charged creeper's aura.
const THREE = require('three')
const { createModel, modelMaterial } = require('./models')
const { buildItem } = require('./items')

// a box of a few pixels, textured face by face: faces = { north: [u, v, w, h], ... }
const cube = (from, to, faces) => ({
  origin: from,
  size: to.map((v, i) => v - from[i]),
  uv: Object.fromEntries(Object.entries(faces).map(([face, [u, v, w, h]]) => [face, { uv: [u, v], uv_size: [w, h] }]))
})
const boxes = (url, cubes, width = 16, height = 16) => createModel({ width, height, scale: 1, bones: [{ name: 'root', cubes }] }, url, 0xffffff, modelMaterial(url)).object

// the frame of the game's model, around its centre and facing -z: a plate and four strips of birch
function frameModel (glow) {
  const plate = cube([-5, -5, 0], [5, 5, 0.5], { north: [3, 3, 10, 10], south: [3, 3, 10, 10] })
  const strip = (from, to) => {
    const [w, h] = [to[0] - from[0], to[1] - from[1]]
    const [u, v] = [from[0] + 8, 8 - to[1]]
    return cube(from, to, { north: [u, v, w, h], south: [u, v, w, h], up: [u, 0, w, 1], down: [u, 15, w, 1], east: [0, v, 1, h], west: [15, v, 1, h] })
  }
  const object = new THREE.Group()
  object.add(boxes(`assets/game/block/${glow ? 'glow_item_frame' : 'item_frame'}.png`, [plate]))
  object.add(boxes('assets/game/block/birch_planks.png', [
    strip([-6, -6, -0.5], [6, -5, 0.5]), strip([-6, 5, -0.5], [6, 6, 0.5]),
    strip([-6, -5, -0.5], [-5, 5, 0.5]), strip([5, -5, -0.5], [6, 5, 0.5])
  ]))
  return object
}

// a map covers the whole block, frame and all; it turns by quarters
function mapPicture (maps, id, turn) {
  const picture = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: maps.get(id).texture }))
  picture.rotation.y = Math.PI
  const holder = new THREE.Group().add(picture)
  holder.position.z = -0.6 / 16
  holder.rotation.z = (turn % 4) * Math.PI / 2
  return holder
}

function frame (assets, actor, group, info) {
  const meta = info.meta ?? {}
  if (info.map !== undefined && actor.maps) {
    group.add(mapPicture(actor.maps, info.map, meta.turn ?? 0))
    group.userData.hanging = { facing: meta.facing, width: 0, height: 0 }
    return
  }
  if (!meta.invisible) group.add(frameModel(info.name === 'glow_item_frame'))
  group.userData.hanging = { facing: meta.facing, width: 0, height: 0 }
  if (!info.item) return
  buildItem(assets, info.item, 'fixed', false, actor.blockLook()).then((built) => {
    if (!built) return
    const held = new THREE.Group().add(built.object)
    held.scale.setScalar(0.5 / 16)
    held.position.z = -0.75 / 16
    // clockwise as seen from the front, an eighth at a time
    held.rotation.z = (meta.turn ?? 0) * Math.PI / 4
    group.add(held)
    actor.own(group)
  })
}

function painting (assets, group, info) {
  const meta = info.meta ?? {}
  const list = assets.hanging.paintings
  // an older bot reports neither
  const art = list.find((p) => p.name === meta.art) ?? list[meta.artId] ?? list.find((p) => p.name === 'kebab')
  const [w, h] = [art.width * 16, art.height * 16]
  const [from, to] = [[-w / 2, -h / 2, -0.5], [w / 2, h / 2, 0.5]]
  group.add(boxes(`assets/game/painting/${art.asset}.png`, [cube(from, to, { north: [0, 0, 16, 16] })]))
  // the back and the edges are the same wood on every painting
  group.add(boxes('assets/game/painting/back.png', [cube(from, to, { south: [0, 0, w, h], up: [0, 0, w, 1], down: [0, 0, w, 1], east: [0, 0, 1, h], west: [0, 0, 1, h] })]))
  group.userData.hanging = { facing: meta.facing, width: art.width, height: art.height }
}

// down, up, north, south, west, east
const NORMALS = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
const TURNS = [[-Math.PI / 2, 0], [Math.PI / 2, 0], [0, 0], [0, Math.PI], [0, Math.PI / 2], [0, -Math.PI / 2]]

// The server reports the block a frame or painting is in, not where it hangs in it.
function place (object, { facing, width, height }, x, y, z, yaw) {
  const normal = NORMALS[facing]
  // an older bot does not say which way it faces
  if (!normal) return object.rotation.set(0, yaw + Math.PI, 0)
  const [nx, ny, nz] = normal
  // pictures an even number of blocks wide or high are centred on the edge of that block
  const aside = width && width % 2 === 0 ? 0.5 : 0
  const up = height && height % 2 === 0 ? 0.5 : 0
  object.position.set(
    Math.floor(x) + 0.5 - nx * 0.46875 + nz * aside,
    Math.floor(y) + 0.5 - ny * 0.46875 + up,
    Math.floor(z) + 0.5 - nz * 0.46875 - nx * aside)
  object.rotation.set(TURNS[facing][0], TURNS[facing][1], 0, 'YXZ')
}

// the charged creeper: its shape again, a bit larger, with a glow that wanders over it
let aura = null
function charge (model) {
  if (!aura) {
    const map = new THREE.TextureLoader().load('assets/game/entity/creeper/creeper_armor.png')
    map.magFilter = map.minFilter = THREE.NearestFilter
    map.colorSpace = THREE.SRGBColorSpace
    map.wrapS = map.wrapT = THREE.RepeatWrapping
    map.flipY = false
    aura = new THREE.MeshBasicMaterial({ map, color: 0x808080, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
    aura.userData.fullbright = true
  }
  const inflated = { ...model, bones: model.bones.map((bone) => ({ ...bone, cubes: bone.cubes?.map((c) => ({ ...c, inflate: 1.6 })) })) }
  return createModel(inflated, null, 0xffffff, aura)
}
// a hundredth of the picture per tick, both ways
const crackle = (time) => aura?.map.offset.set(time * 0.2 % 1, time * 0.2 % 1)

module.exports = { frame, painting, place, charge, crackle }
