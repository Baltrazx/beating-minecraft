// Boats, chest boats and the bamboo raft, built like the game's own models (BoatModel, RaftModel):
// boxes in pixels with y pointing down, textures from the client.
const THREE = require('three')
const { entityBoxes } = require('./items')
const { modelMaterial } = require('./models')

const PI = Math.PI
const HALF = PI / 2
const box = (uv, at, size) => ({ uv, at, size })

// [offset, rotation x y z, boxes]
const hull = [
  [[0, 3, 1], [HALF, 0, 0], [box([0, 0], [-14, -9, -3], [28, 16, 3])]],
  [[-15, 4, 4], [0, 3 * HALF, 0], [box([0, 19], [-13, -7, -1], [18, 6, 2])]],
  [[15, 4, 0], [0, HALF, 0], [box([0, 27], [-8, -7, -1], [16, 6, 2])]],
  [[0, 4, -9], [0, PI, 0], [box([0, 35], [-14, -7, -1], [28, 6, 2])]],
  [[0, 4, 9], [0, 0, 0], [box([0, 43], [-14, -7, -1], [28, 6, 2])]]
]
const raft = [
  [[0, -2.1, 1], [1.5708, 0, 0], [box([0, 0], [-14, -11, -4], [28, 20, 4]), box([0, 0], [-14, -9, -8], [28, 16, 4])]]
]
const chest = (y) => [
  [[-2, y, -6], [0, -HALF, 0], [box([0, 76], [0, 0, 0], [12, 8, 12])]],
  [[-2, y - 4, -6], [0, -HALF, 0], [box([0, 59], [0, 0, 0], [12, 4, 12])]],
  [[-1, y - 1, -1], [0, -HALF, 0], [box([0, 59], [0, 0, 0], [2, 4, 1])]]
]
// left and right: where the oar turns, its texture and the side of the blade
const oar = (uv, blade) => [box(uv, [-1, 0, -5], [2, 2, 18]), box(uv, [blade, -3, 8], [1, 6, 7])]
const oars = (y, left, right, tilt) => [
  { at: [3, y, 9], boxes: oar(left, -1.001), mirrored: false, tilt },
  { at: [3, y, -9], boxes: oar(right, 0.001), mirrored: true, tilt }
]

const geometries = new Map()
function part (key, boxes, size, material) {
  if (!geometries.has(key)) geometries.set(key, entityBoxes(boxes, ...size))
  return new THREE.Mesh(geometries.get(key), material)
}

function boat (name) {
  const raftShaped = name.endsWith('raft')
  const chested = name.includes('chest')
  const wood = name.replace(/_(chest_)?(boat|raft)$/, '')
  const material = modelMaterial(`assets/game/entity/${chested ? 'chest_boat' : 'boat'}/${wood}.png`)
  const size = [128, chested ? 128 : 64]

  // as the game renders it: lifted, turned over, and turned from the model's x forward to z
  const object = new THREE.Group()
  const flip = new THREE.Group()
  flip.position.y = 0.375
  flip.scale.set(-1, -1, 1)
  const turn = new THREE.Group()
  turn.rotation.y = HALF
  turn.scale.setScalar(1 / 16)
  object.add(flip.add(turn))

  const add = ([offset, rotation, boxes], n, kind) => {
    const group = new THREE.Group()
    group.position.set(...offset)
    group.rotation.set(...rotation, 'ZYX')
    turn.add(group.add(part(`${kind}${n}/${size}`, boxes, size, material)))
    return group
  }
  ;(raftShaped ? raft : hull).forEach((p, n) => add(p, n, raftShaped ? 'raft' : 'hull'))
  if (chested) chest(raftShaped ? -10.1 : -5).forEach((p, n) => add(p, n, 'chest'))

  const paddles = (raftShaped ? oars(-4, [0, 24], [40, 24], 0.19634955) : oars(-5, [62, 0], [62, 20], PI / 16))
    .map((o, side) => ({ ...o, side, time: 0, group: add([o.at, [0, 0, o.tilt], o.boxes], side, `${raftShaped ? 'raft' : 'boat'}oar`) }))
  object.userData.paddles = paddles
  paddle(paddles, 0, [false, false])
  return object
}

// the game's rowing: an oar at rest is at time 0
function paddle (paddles, dt, rowing) {
  for (const o of paddles) {
    o.time = rowing[o.side] ? o.time + dt * PI / 8 * 20 : 0
    const mix = (from, to, t) => from + (to - from) * Math.max(0, Math.min(1, t))
    const x = mix(-PI / 3, -PI / 12, (Math.sin(-o.time) + 1) / 2)
    const y = mix(-PI / 4, PI / 4, (Math.sin(-o.time + 1) + 1) / 2)
    o.group.rotation.set(x, o.mirrored ? PI - y : y, o.tilt, 'ZYX')
  }
}

// Where riders sit: how high the seat is above the boat (see View.seat) and how far forward.
const seatHeight = (name) => name.endsWith('raft') ? 0.5 : 0.1875
function seatForward (name, rider, riders) {
  if (riders > 1) return rider === 0 ? 0.2 : -0.6
  return name.includes('chest') ? 0.15 : 0
}

module.exports = { boat, paddle, seatHeight, seatForward }
