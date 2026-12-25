// Renders mobs from the Bedrock geometry format (see scripts/mob-models.js).
/* global THREE */

// corners of each face: x, y, z, then which end of the texture rectangle (u, v)
const FACES = {
  up: [[0, 1, 1, 0, 0], [1, 1, 1, 1, 0], [0, 1, 0, 0, 1], [1, 1, 0, 1, 1]],
  down: [[1, 0, 1, 1, 0], [0, 0, 1, 0, 0], [1, 0, 0, 1, 1], [0, 0, 0, 0, 1]],
  east: [[1, 1, 1, 1, 0], [1, 0, 1, 1, 1], [1, 1, 0, 0, 0], [1, 0, 0, 0, 1]],
  west: [[0, 1, 0, 1, 0], [0, 0, 0, 1, 1], [0, 1, 1, 0, 0], [0, 0, 1, 0, 1]],
  north: [[1, 0, 0, 1, 1], [0, 0, 0, 0, 1], [1, 1, 0, 1, 0], [0, 1, 0, 0, 0]],
  south: [[0, 0, 1, 1, 1], [1, 0, 1, 0, 1], [0, 1, 1, 1, 0], [1, 1, 1, 0, 0]]
}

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
const rotate = (object, [x, y, z]) => object.rotation.set(rad(-x), rad(-y), rad(z), 'ZYX')

function cubeGeometry (cube, bone, width, height) {
  const [w, h, d] = cube.size
  const inflate = cube.inflate ?? bone.inflate ?? 0
  const rects = Array.isArray(cube.uv) || !cube.uv
    ? boxUv(cube.uv || [0, 0], cube.size.map(Math.floor))
    : Object.fromEntries(Object.entries(cube.uv).map(([face, f]) => [face, [...f.uv, ...(f.uv_size || [0, 0])]]))
  const mirror = (cube.mirror ?? bone.mirror) && Array.isArray(cube.uv)
  const positions = []
  const uvs = []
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
    }
    indices.push(start, start + 1, start + 2, start + 2, start + 1, start + 3)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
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

const textures = {}

function createMob (model) {
  textures[model.texture] ||= new THREE.TextureLoader().load(model.texture)
  const texture = textures[model.texture]
  texture.magFilter = THREE.NearestFilter
  texture.minFilter = THREE.NearestFilter
  texture.flipY = false
  const material = new THREE.MeshLambertMaterial({ map: texture, transparent: true, alphaTest: 0.1, side: THREE.DoubleSide })

  const bones = {}
  for (const bone of model.bones) {
    const base = bone.bind_pose_rotation || [0, 0, 0]
    const extra = bone.rotation || bone.pose?.rotation || [0, 0, 0]
    // the bind pose only turns the bone's own cubes, its children keep their orientation
    const [group, content] = pivoted(bone.pivot || [0, 0, 0], extra)
    const [own, cubes] = pivoted(bone.pivot || [0, 0, 0], base)
    content.add(own)
    if (bone.pose?.position) group.position.add(new THREE.Vector3(...bone.pose.position))
    for (const cube of bone.cubes || []) {
      const mesh = new THREE.Mesh(cubeGeometry(cube, bone, model.width, model.height), material)
      if (!cube.rotation) {
        cubes.add(mesh)
        continue
      }
      // without its own pivot a cube turns around its centre
      const [turned, inside] = pivoted(cube.pivot || cube.origin.map((o, i) => o + cube.size[i] / 2), cube.rotation)
      inside.add(mesh)
      cubes.add(turned)
    }
    bones[bone.name.toLowerCase()] = { group, content, pivot: bone.pivot || [0, 0, 0], parent: bone.parent?.toLowerCase() }
  }

  const root = new THREE.Group()
  const body = new THREE.Group()
  body.scale.setScalar(model.scale / 16)
  root.add(body)
  for (const bone of Object.values(bones)) {
    const parent = bones[bone.parent]
    if (parent) parent.content.add(bone.group)
    else body.add(bone.group)
  }
  return root
}

module.exports = { createMob, cubeGeometry }
