// Mob and player models from the Bedrock geometry format (see build/steps/mobs.js), and their walking.
const THREE = require('three')

// corners of each face: x, y, z, then which end of the texture rectangle (u, v)
const FACES = {
  up: [[0, 1, 1, 0, 0], [1, 1, 1, 1, 0], [0, 1, 0, 0, 1], [1, 1, 0, 1, 1]],
  down: [[1, 0, 1, 1, 0], [0, 0, 1, 0, 0], [1, 0, 0, 1, 1], [0, 0, 0, 0, 1]],
  east: [[1, 1, 1, 1, 0], [1, 0, 1, 1, 1], [1, 1, 0, 0, 0], [1, 0, 0, 0, 1]],
  west: [[0, 1, 0, 1, 0], [0, 0, 0, 1, 1], [0, 1, 1, 0, 0], [0, 0, 1, 0, 1]],
  north: [[1, 0, 0, 1, 1], [0, 0, 0, 0, 1], [1, 1, 0, 1, 0], [0, 1, 0, 0, 0]],
  south: [[0, 0, 1, 1, 1], [1, 0, 1, 0, 1], [0, 1, 1, 1, 0], [1, 1, 1, 0, 0]]
}
const SHADE = { up: 1, down: 0.5, north: 0.82, south: 0.82, east: 0.65, west: 0.65 }

// texture rectangle [u, v, width, height] of a face in the classic box layout
function boxUv ([u, v], [w, h, d]) {
  return {
    up: [u + d, v, w, d],
    down: [u + d + w, v, w, d],
    west: [u, v + d, d, h],
    north: [u + d, v + d, w, h],
    east: [u + d + w, v + d, d, h],
    south: [u + d + w + d, v + d, w, h]
  }
}

const rad = (degrees) => degrees * Math.PI / 180
// the files count x the other way round, so createModel mirrors the model and the angles are given for that
const rotate = (object, [x, y, z]) => object.rotation.set(rad(-x), rad(y), rad(-z), 'ZYX')

function cubeGeometry (cube, bone, width, height) {
  const [w, h, d] = cube.size
  const inflate = cube.inflate ?? bone.inflate ?? 0
  const rects = Array.isArray(cube.uv) || !cube.uv
    ? boxUv(cube.uv || [0, 0], cube.size.map(Math.floor))
    // a face without a size of its own takes that of the cube's side
    : Object.fromEntries(Object.entries(cube.uv).map(([face, f]) => [face, [...f.uv, ...(f.uv_size ||
      (face === 'east' || face === 'west' ? [d, h] : face === 'up' || face === 'down' ? [w, d] : [w, h]))]]))
  const mirror = (cube.mirror ?? bone.mirror) && Array.isArray(cube.uv)
  const positions = []
  const uvs = []
  const colors = []
  const indices = []
  for (const [face, corners] of Object.entries(FACES)) {
    const rect = rects[face]
    if (!rect) continue
    const start = positions.length / 3
    for (const [x, y, z, endU, endV] of corners) {
      positions.push(
        cube.origin[0] + (x ? w + inflate : -inflate),
        cube.origin[1] + (y ? h + inflate : -inflate),
        cube.origin[2] + (z ? d + inflate : -inflate))
      uvs.push((rect[0] + ((mirror ? !endU : endU) ? rect[2] : 0)) / width, (rect[1] + (endV ? rect[3] : 0)) / height)
      colors.push(SHADE[face], SHADE[face], SHADE[face])
    }
    indices.push(start, start + 1, start + 2, start + 2, start + 1, start + 3)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setIndex(indices)
  return geometry
}

// A group whose children turn around `pivot` (in model coordinates).
function pivoted (pivot, rotation) {
  const outer = new THREE.Group()
  outer.position.fromArray(pivot)
  if (rotation) rotate(outer, rotation)
  const inner = new THREE.Group()
  inner.position.fromArray(pivot).negate()
  outer.add(inner)
  return [outer, inner]
}

const textures = new Map()
const materials = new Map()
function modelMaterial (url, color = 0xffffff, translucent = false) {
  const key = `${url}/${color}/${translucent}`
  if (!materials.has(key)) {
    if (!textures.has(url)) {
      const texture = new THREE.TextureLoader().load(url, undefined, undefined, () => {
        // a skin the server could not fetch, or the armour of a mod
        if (!url.startsWith('assets/../skins/')) {
          texture.image = require('./items').checker()
          texture.needsUpdate = true
        } else new THREE.ImageLoader().load('assets/game/entity/player/wide/steve.png', (image) => {
          texture.image = image
          texture.needsUpdate = true
        })
      })
      texture.magFilter = THREE.NearestFilter
      texture.minFilter = THREE.NearestFilter
      texture.colorSpace = THREE.SRGBColorSpace
      texture.flipY = false
      textures.set(url, texture)
    }
    materials.set(key, new THREE.MeshBasicMaterial({ map: textures.get(url), color, vertexColors: true, transparent: translucent, depthWrite: !translucent, alphaTest: 0.1, side: THREE.DoubleSide }))
  }
  return materials.get(key)
}

// Returns { object, bones }: the model in blocks, standing at the origin and facing -z.
// `color` tints the picture; `own` is a material to use instead of it
function createModel (model, texture = model.texture, color = 0xffffff, own = null) {
  const material = own ?? modelMaterial(`assets/${texture}`, color)
  const bones = {}
  for (const bone of model.bones) {
    const base = bone.bind_pose_rotation || [0, 0, 0]
    const extra = bone.rotation || bone.pose?.rotation || [0, 0, 0]
    // the bind pose only turns the bone's own cubes, its children keep their orientation
    const [group, content] = pivoted(bone.pivot || [0, 0, 0], extra)
    const [bind, cubes] = pivoted(bone.pivot || [0, 0, 0], base)
    content.add(bind)
    if (bone.pose?.position) group.position.add(new THREE.Vector3(...bone.pose.position))
    for (const cube of bone.cubes || []) {
      const mesh = new THREE.Mesh(cubeGeometry(cube, bone, model.width, model.height), cube.translucent && !own ? modelMaterial(`assets/${texture}`, color, true) : material)
      if (!cube.rotation) {
        cubes.add(mesh)
        continue
      }
      // without its own pivot a cube turns around its centre
      const [turned, inside] = pivoted(cube.pivot || cube.origin.map((o, i) => o + cube.size[i] / 2), cube.rotation)
      inside.add(mesh)
      cubes.add(turned)
    }
    group.userData.base = group.rotation.clone()
    group.userData.at = group.position.clone()
    bones[bone.name.toLowerCase()] = { group, content, own: bind, pivot: bone.pivot || [0, 0, 0], parent: bone.parent?.toLowerCase() }
  }

  const root = new THREE.Group()
  const body = new THREE.Group()
  body.scale.set(-model.scale / 16, model.scale / 16, model.scale / 16)
  root.add(body)
  for (const bone of Object.values(bones)) {
    const parent = bones[bone.parent]
    if (parent) parent.content.add(bone.group)
    else body.add(bone.group)
  }
  return { object: root, bones }
}

// how each limb swings while walking: phase offset in half turns
const LIMBS = { leg0: 0, leg1: 1, leg2: 1, leg3: 0, leg4: 0, leg5: 1, leg6: 1, leg7: 0, rightleg: 0, leftleg: 1, rightarm: 1, leftarm: 0, legfr: 0, legfl: 1, legbr: 1, legbl: 0 }
const set = (bone, axis, angle) => { if (bone) bone.group.rotation[axis] = bone.group.userData.base[axis] + angle }

// The pose of one picture: walking limbs, head, arm swing, sneaking, sitting, using an item.
function animate (bones, { phase, amount, headYaw, headPitch, swing, holding = [], sneaking, swimming, gliding, riding, use, raised, carrying, name, time }) {
  // the glass cages turn and the whole crystal bobs above its base
  if (name === 'end_crystal') {
    for (const part of ['outerglass', 'innerglass', 'crystal']) set(bones[part], 'y', time)
    const outer = bones.outerglass?.group
    if (outer) outer.position.y = outer.userData.at.y + Math.sin(time * 4) * 3
    return
  }
  // the dragon only beats its wings, the tips following a little behind
  if (name === 'ender_dragon') {
    for (const [side, sign] of [['', 1], ['1', -1]]) {
      set(bones[`wing${side}`], 'z', Math.sin(time * 4) * 0.45 * sign)
      set(bones[`wingtip${side}`], 'z', Math.sin(time * 4 - 0.9) * 0.4 * sign)
    }
    return
  }
  for (const [limb, offset] of Object.entries(LIMBS)) {
    const bone = bones[limb]
    if (!bone) continue
    const arm = limb.endsWith('arm')
    let angle = Math.sin(phase + offset * Math.PI) * amount * (arm ? 0.8 : 1)
    if (arm) {
      const right = limb === 'rightarm'
      const inward = right ? -1 : 1
      let turned = 0
      // zombies hold their arms out in front
      // both arms under the block it carries
      if (carrying) angle = 0.5
      else if (raised) angle = 1.45 + Math.sin(time * 2 + offset) * 0.05
      else if ((right || limb === 'leftarm') && holding[right ? 0 : 1]) angle = angle * 0.5 + 0.314
      if (right) angle += swing
      // the game's poses for using what is held
      if (use && (right || limb === 'leftarm')) {
        const own = use.arm === limb
        if (use.kind === 'bow' || (use.kind === 'crossbow' && !own)) {
          angle = Math.PI / 2 + headPitch
          turned = -headYaw + (own ? inward * 0.1 : inward * 0.5)
        } else if (own && use.kind === 'block') {
          angle = angle * 0.5 + 0.942
          turned = inward * Math.PI / 6
        } else if (own && use.kind === 'crossbow') {
          angle = 0.97
          turned = inward * 0.8
        } else if (own && use.kind === 'trident') angle = Math.PI
        else if (own) {
          angle = 1.1 + Math.sin(time * 18) * 0.1
          turned = inward * 0.35
        }
      }
      bone.group.rotation.order = 'ZYX'
      set(bone, 'y', turned)
    }
    // the crawl stroke: arms round from ahead to the side, legs kicking a little
    if (swimming) angle = arm ? Math.PI - (1 + Math.sin(time * 6 + offset * Math.PI)) * 0.8 : Math.sin(time * 9 + offset * Math.PI) * 0.3
    // sitting: legs forward
    if (riding && !arm) angle = 1.35
    set(bone, 'x', angle)
  }
  // the upper body leans forward while sneaking
  set(bones.body, 'x', sneaking ? -0.45 : 0)
  const head = bones.head
  if (head) {
    head.group.rotation.order = 'YXZ'
    head.group.rotation.y = head.group.userData.base.y - headYaw
    // lying flat, the head is lifted to look ahead
    head.group.rotation.x = head.group.userData.base.x + (swimming || gliding ? 1.2 : headPitch)
  }
  // wings, tentacles and the like move on their own
  set(bones.wing0, 'z', Math.sin(time * 16) * Math.min(1, amount * 3) * 0.9)
  set(bones.wing1, 'z', -Math.sin(time * 16) * Math.min(1, amount * 3) * 0.9)
  set(bones.rightwing, 'z', Math.sin(time * 9) * 0.5)
  set(bones.leftwing, 'z', -Math.sin(time * 9) * 0.5)
  if (/ghast|squid/.test(name)) {
    for (const [limb, bone] of Object.entries(bones)) {
      if (/tentacle/.test(limb)) set(bone, 'x', Math.sin(time * 2 + limb.length + limb.charCodeAt(limb.length - 1)) * 0.25)
    }
  }
  if (name === 'blaze') {
    const rods = bones.upperbodyparts0 ? Object.keys(bones).filter((b) => b.startsWith('upperbodyparts')) : []
    rods.forEach((b) => set(bones[b], 'y', time * 1.5))
  }
}

// ---- the armadillo ----
// a channel of an animation at a time: [x, y, z], or keys "seconds" -> [x, y, z] or { pre, post }
function sample (channel, t) {
  if (!channel) return [0, 0, 0]
  if (Array.isArray(channel)) return channel
  const keys = Object.entries(channel).map(([at, v]) => [Number(at), v]).sort((a, b) => a[0] - b[0])
  const next = keys.findIndex(([at]) => at > t)
  const after = (v) => Array.isArray(v) ? v : v.post ?? v.pre
  const before = (v) => Array.isArray(v) ? v : v.pre ?? v.post
  if (next === 0) return before(keys[0][1])
  if (next < 0) return after(keys.at(-1)[1])
  const [from, to] = [keys[next - 1], keys[next]]
  const f = (t - from[0]) / (to[0] - from[0])
  return after(from[1]).map((v, i) => v + (before(to[1])[i] - v) * f)
}

// `state`: 0 up and walking, 1 rolling up, 2 hiding, 3 unrolling; `t`: seconds in it
function curl (bones, clips, state, t) {
  // the times are those of the game's definition of the armadillo
  const ball = state === 2 || (state === 1 && t >= 0.21) || (state === 3 && t <= 1.25)
  const clip = state === 3 ? clips.unroll : state ? clips.roll_up : null
  const at = state === 2 ? Infinity : t
  for (const [name, motion] of Object.entries(clips.roll_up.bones)) {
    const bone = bones[name]
    if (!bone) continue
    const playing = clip && !(state === 3 && t > clip.animation_length) ? clip.bones[name] : null
    const [x, y, z] = sample(playing?.rotation, at)
    const base = bone.group.userData.base
    // added to what walking and looking around have set
    if (playing) bone.group.rotation.set(base.x + rad(-x), base.y + rad(y), base.z + rad(-z), bone.group.rotation.order)
    else if (name !== 'head') bone.group.rotation.copy(base)
    bone.group.position.fromArray(sample(playing?.position, at)).add(bone.group.userData.at)
  }
  if (bones.body_rolled_up) bones.body_rolled_up.group.visible = ball
  // the shell takes the body's place; head and front legs stay, to look out of it
  if (bones.body) bones.body.own.visible = !ball
  for (const name of ['tail', 'right_hind_leg', 'left_hind_leg']) if (bones[name]) bones[name].group.visible = !ball
}

module.exports = { createModel, cubeGeometry, modelMaterial, animate, curl }
