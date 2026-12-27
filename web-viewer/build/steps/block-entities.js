// Blocks the game draws with code of its own instead of a block model (chests, beds, signs, heads,
// banners, shulker boxes, ...), rebuilt here from their skins. Returns a list of faces:
//   { points: [topLeft, bottomLeft, bottomRight, topRight] in pixels, texture, rect: [u, v, w, h], uv? }
// seen from outside. Base models face north; `turn` is the angle around the vertical axis.
const { colorOf } = require('../sources/assets')

// corners of each face of a box as seen from outside: top left, bottom left, bottom right, top right
const CORNERS = {
  down: [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]],
  up: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
  north: [[1, 1, 0], [1, 0, 0], [0, 0, 0], [0, 1, 0]],
  south: [[0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1]],
  west: [[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]],
  east: [[1, 1, 1], [1, 0, 1], [1, 0, 0], [1, 1, 0]]
}
const turnUv = (uv, quarter) => uv.map((_, i) => uv[(i + quarter) % 4])

// The skin of a box of the size [w, h, d] whose layout starts at (u, v).
// `skin` 'entity': the usual layout of mob skins. 'chest': the same, stored upside down.
function rects (u, v, [w, h, d], skin) {
  const side = { west: [u, v + d, d, h], north: [u + d, v + d, w, h], east: [u + d + w, v + d, d, h], south: [u + d + w + d, v + d, w, h] }
  if (skin === 'chest') return { ...side, up: [u + d + w, v, w, d], down: [u + d, v, w, d] }
  return { north: side.north, south: side.south, east: side.west, west: side.east, up: [u + d, v, w, d], down: [u + d + w, v, w, d] }
}

// a box from `from`, sized `size` in pixels, wearing the part of a skin at (u, v)
function skinBox (texture, [u, v], size, from, { skin = 'entity', scale = 1, texels = size, color } = {}) {
  const layout = rects(u, v, texels, skin)
  return Object.entries(CORNERS).map(([side, corners]) => {
    const rect = layout[side]
    if (!rect[2] || !rect[3]) return null
    let uv = null
    const [x, y, w, h] = rect
    const plain = [[x, y], [x, y + h], [x + w, y + h], [x + w, y]]
    if (skin === 'chest' && side !== 'up' && side !== 'down') uv = [plain[1], plain[0], plain[3], plain[2]]
    if (skin === 'entity' && side === 'up') uv = turnUv(plain, 2)
    return { points: corners.map((c) => c.map((bit, axis) => from[axis] + bit * size[axis] * scale)), texture, rect, uv: uv ?? plain, color }
  }).filter(Boolean)
}

// a box showing the same picture on every side
function plainBox (texture, from, to, rect, color) {
  return Object.values(CORNERS).map((corners) => {
    const [x, y, w, h] = rect
    return { points: corners.map((c) => c.map((bit, axis) => bit ? to[axis] : from[axis])), texture, rect, uv: [[x, y], [x, y + h], [x + w, y + h], [x + w, y]], color }
  })
}

const FACING = { north: 0, east: 90, south: 180, west: 270 }
const DYES = {
  white: 0xf9fffe, orange: 0xf9801d, magenta: 0xc74ebd, light_blue: 0x3ab3da, yellow: 0xfed83d, lime: 0x80c71f, pink: 0xf38baa, gray: 0x474f52,
  light_gray: 0x9d9d97, cyan: 0x169c9c, purple: 0x8932b8, blue: 0x3c44aa, brown: 0x835432, green: 0x5e7c16, red: 0xb02e26, black: 0x1d1d21
}

// `open`: the lid (with its lock) swung up around its back edge
function chest (name, props, open) {
  const oxidation = name.match(/(exposed|weathered|oxidized)/)?.[1]
  const skin = name === 'ender_chest' ? 'ender' : name === 'trapped_chest' ? 'trapped' : /copper/.test(name) ? `copper${oxidation ? `_${oxidation}` : ''}` : 'normal'
  const type = props.type === 'left' || props.type === 'right' ? props.type : null
  const texture = `entity/chest/${skin}${type ? `_${type}` : ''}`
  // built facing south, as the game's model is; half of a double chest is one pixel wider
  const width = type ? 15 : 14
  const x = type === 'left' ? 0 : 1
  const lock = type ? { size: [1, 4, 1], x: type === 'left' ? 0 : 15 } : { size: [2, 4, 1], x: 7 }
  let lid = [
    ...skinBox(texture, [0, 0], [width, 5, 14], [x, 9, 1], { skin: 'chest' }),
    ...skinBox(texture, [0, 0], lock.size, [lock.x, 7, 15], { skin: 'chest' })
  ]
  if (open) {
    const [cos, sin] = [Math.cos(1.3), Math.sin(1.3)]
    lid = lid.map((face) => ({ ...face, points: face.points.map(([px, py, pz]) => [px, 9 + (py - 9) * cos + (pz - 1) * sin, 1 - (py - 9) * sin + (pz - 1) * cos]) }))
  }
  return { turn: FACING[props.facing] + 180, faces: [...skinBox(texture, [0, 19], [width, 10, 14], [x, 0, 1], { skin: 'chest' }), ...lid] }
}

function bed (name, props) {
  const texture = `entity/bed/${colorOf(name)}`
  const head = props.part === 'head'
  const v = head ? 0 : 22
  const face = (points, rect, quarter = 0) => {
    const [x, y, w, h] = rect
    return { points, texture, rect, uv: turnUv([[x, y], [x, y + h], [x + w, y + h], [x + w, y]], quarter) }
  }
  // facing north: the head end is north of the foot end
  const [y0, y1] = [3, 9]
  const faces = [
    face([[0, y1, 0], [0, y1, 16], [16, y1, 16], [16, y1, 0]], [6, v + 6, 16, 16]),
    face([[0, y0, 16], [0, y0, 0], [16, y0, 0], [16, y0, 16]], [28, v + 6, 16, 16]),
    face([[0, y1, 0], [0, y1, 16], [0, y0, 16], [0, y0, 0]], [0, v + 6, 6, 16]),
    face([[16, y0, 0], [16, y0, 16], [16, y1, 16], [16, y1, 0]], [22, v + 6, 6, 16]),
    head
      ? face([[16, y1, 0], [16, y0, 0], [0, y0, 0], [0, y1, 0]], [6, 0, 16, 6], 0)
      : face([[0, y1, 16], [0, y0, 16], [16, y0, 16], [16, y1, 16]], [22, 22, 16, 6], 0)
  ]
  for (const x of [0, 13]) faces.push(...plainBox(texture, [x, 0, head ? 0 : 13], [x + 3, 3, head ? 3 : 16], [53, 3, 3, 3]))
  return { turn: FACING[props.facing], faces }
}

function sign (name, props) {
  const hanging = /hanging/.test(name)
  const wall = /wall/.test(name)
  const wood = name.replace(/_(wall_)?(hanging_)?sign$/, '')
  const turn = props.rotation !== undefined ? props.rotation * 22.5 + 180 : FACING[props.facing]
  if (hanging) {
    const texture = `entity/signs/hanging/${wood}`
    const faces = skinBox(texture, [0, 12], [14, 10, 2], [1, 0, 7])
    if (wall) faces.push(...skinBox(texture, [0, 0], [16, 2, 4], [0, 14, 6]))
    // attached to a single point above, the chains meet in the middle
    const attached = props.attached === true
    for (const x of [3, 11]) {
      const chain = plainBox('blocks/iron_chain', [x, 10, 7.5], [x + 2, wall ? 14 : 16, 8.5], [0, 0, 12, 24])
      if (attached) {
        for (const face of chain) face.points = face.points.map(([px, py, pz]) => [px + (7 - x) * (py - 10) / 6, py, pz])
      }
      faces.push(...chain)
    }
    return { turn: props.rotation !== undefined ? turn : FACING[props.facing], faces }
  }
  const texture = `entity/signs/${wood}`
  const k = 2 / 3
  const box = (uv, size, from) => skinBox(texture, uv, size, from, { scale: k })
  if (wall) return { turn, faces: box([0, 0], [24, 12, 2], [0, 4.33, 14.34]) }
  return { turn, faces: [...box([0, 0], [24, 12, 2], [0, 9.33, 7.33]), ...box([0, 14], [2, 14, 2], [7.33, 0, 7.33])] }
}

function banner (name, props) {
  const wall = /wall/.test(name)
  const color = DYES[colorOf(name)]
  const texture = 'entity/banner/banner_base'
  const k = 2 / 3
  const box = (uv, size, from, options) => skinBox(texture, uv, size, from, { scale: k, ...options })
  const top = wall ? 14 : 28
  const z = wall ? 14.66 : 7.33
  const faces = [
    ...box([0, 42], [20, 2, 2], [1.33, top, z]),
    ...box([0, 0], [20, 40, 1], [1.33, top + 1.33 - 40 * k, z - k], { color })
  ]
  if (!wall) faces.push(...box([44, 0], [2, 42, 2], [7.33, 0, z]))
  return { turn: props.rotation !== undefined ? props.rotation * 22.5 + 180 : FACING[props.facing], faces }
}

const SKULLS = {
  skeleton: { texture: 'entity/skeleton/skeleton' },
  wither_skeleton: { texture: 'entity/skeleton/wither_skeleton' },
  zombie: { texture: 'entity/zombie/zombie' },
  creeper: { texture: 'entity/creeper/creeper' },
  player: { texture: 'entity/player/wide/steve', hat: true },
  piglin: { texture: 'entity/piglin/piglin', size: [10, 8, 8] },
  dragon: { texture: 'entity/enderdragon/dragon', uv: [112, 30], size: [12, 12, 12], texels: [16, 16, 16], snout: true }
}

function skull (name, props) {
  const wall = /_wall_(head|skull)$/.test(name)
  const kind = SKULLS[name.replace(/_(wall_)?(head|skull)$/, '')]
  const [w, h, d] = kind.size ?? [8, 8, 8]
  const from = [8 - w / 2, wall ? 4 : 0, wall ? 16 - d : 8 - d / 2]
  const scale = kind.texels ? w / kind.texels[0] : 1
  const faces = skinBox(kind.texture, kind.uv ?? [0, 0], kind.texels ?? [w, h, d], from, { scale })
  // the dragon's muzzle: upper lip and jaw in front of the head
  if (kind.snout) {
    for (const [v, height, y] of [[44, 5, 3], [65, 4, 0]]) faces.push(...skinBox(kind.texture, [176, v], [12, height, 16], [3.5, from[1] + y, from[2] - 12], { scale: 0.75 }))
  }
  if (kind.hat) faces.push(...skinBox(kind.texture, [32, 0], [8, 8, 8], from.map((v) => v - 0.25), { scale: 8.5 / 8 }))
  return { turn: wall ? FACING[props.facing] : props.rotation * 22.5, faces }
}

function shulker (name, props, open) {
  const color = colorOf(name)
  const texture = `entity/shulker/shulker${color ? `_${color}` : ''}`
  const faces = [...skinBox(texture, [0, 28], [16, 8, 16], [0, 0, 0]), ...skinBox(texture, [0, 0], [16, 12, 16], [0, open ? 12 : 4.01, 0])]
  // the lid overlaps the base by a hair so the two do not flicker
  const tip = { up: [0, 0], down: [180, 0], north: [-90, 0], south: [90, 0], west: [-90, 270], east: [-90, 90] }[props.facing]
  return { tip: tip[0], turn: tip[1], faces }
}

function pot (props) {
  const side = 'entity/decorated_pot/decorated_pot_side'
  const base = 'entity/decorated_pot/decorated_pot_base'
  return {
    turn: FACING[props.facing],
    faces: [
      ...plainBox(side, [1, 0, 1], [15, 16, 15], [1, 0, 14, 16]),
      ...plainBox(base, [5, 16, 5], [11, 17, 11], [0, 8, 8, 3]),
      ...plainBox(base, [4, 17, 4], [12, 20, 12], [0, 5, 8, 3])
    ]
  }
}

function golem (name, props) {
  const oxidation = name.match(/(exposed|weathered|oxidized)/)?.[1]
  const block = `blocks/${oxidation ? `${oxidation}_copper` : 'copper_block'}`
  const part = (from, to) => plainBox(block, from, to, [0, 0, (to[0] - from[0]) * 4, (to[1] - from[1]) * 4])
  const pose = String(props.copper_golem_pose)
  const sit = pose === 'sitting' ? 3 : 0
  const arm = (x0, x1, raised) => raised ? part([x0, 8, 2], [x1, 11, 9]) : part([x0, 2, 6], [x1, 10, 10])
  const leg = (x0, x1, forward) => sit || forward ? part([x0, 0, 1], [x1, 4, 7]) : part([x0, 0, 5], [x1, 4, 10])
  return {
    turn: FACING[props.facing],
    faces: [
      ...[
      ...part([4, 10, 5], [12, 15, 11]), ...part([7, 15, 7], [9, 16, 9]), ...part([4, 4, 5], [12, 10, 11]),
      ...arm(1, 4, pose === 'star' || pose === 'running'), ...arm(12, 15, pose === 'star'), ...leg(4, 8, pose === 'running'), ...leg(8, 12, false)
      ].map((face) => ({ ...face, points: face.points.map(([x, y, z]) => [x, y > 3 ? y - sit : y, z]) }))
    ]
  }
}

// the block's own model is used as well where `keep` is set
module.exports = function blockEntity (name, props, open) {
  if (/chest$/.test(name)) return chest(name, props, open)
  if (/_bed$/.test(name)) return bed(name, props)
  if (/sign$/.test(name)) return sign(name, props)
  if (/banner$/.test(name)) return banner(name, props)
  if (/(head|skull)$/.test(name) && SKULLS[name.replace(/_(wall_)?(head|skull)$/, '')]) return skull(name, props)
  if (/shulker_box$/.test(name)) return shulker(name, props, open)
  if (name === 'decorated_pot') return pot(props)
  if (/copper_golem_statue$/.test(name)) return golem(name, props)
  if (name === 'bell') {
    const texture = 'entity/bell/bell_body'
    return { keep: true, turn: 0, faces: [...skinBox(texture, [0, 0], [6, 7, 6], [5, 6, 5]), ...skinBox(texture, [0, 13], [8, 2, 8], [4, 4, 4])] }
  }
  if (name === 'lectern' && props.has_book === true) {
    // an open book lying on the sloped top
    const texture = 'entity/enchantment/enchanting_table_book'
    const page = (x0, x1) => ({ points: [[x0, 16.2, 6], [x0, 13.4, 13], [x1, 13.4, 13], [x1, 16.2, 6]], texture, rect: [1, 11, 5, 8], uv: [[1, 11], [1, 19], [6, 19], [6, 11]] })
    return { keep: true, turn: FACING[props.facing], faces: [page(3, 8), page(8, 13)] }
  }
  if (name === 'conduit') return { turn: 0, faces: skinBox('entity/conduit/base', [0, 0], [6, 6, 6], [5, 5, 5]) }
  // only seen from above and below
  if (name === 'end_portal') return { turn: 0, faces: plainBox('entity/end_portal/end_portal', [0, 6, 0], [16, 12, 16], [0, 0, 16, 16]).filter((f) => f.points.every((p) => p[1] === f.points[0][1])) }
  if (name === 'end_gateway') return { turn: 0, faces: plainBox('entity/end_portal/end_portal', [0, 0, 0], [16, 16, 16], [0, 0, 16, 16]) }
  return null
}
