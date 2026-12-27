// The built columns of one view. Each column is one mesh per pass; which of its sections are drawn
// is decided every time the camera moves, and handed to the graphics card as a list of ranges:
//  - outside the camera's view: not drawn (frustum culling)
//  - no way to see into it from where the bot is, through the gaps between blocks: not drawn
//    (occlusion culling, as the game does it: a flood over the sections' visibility sides)
const THREE = require('three')
const { PASSES, blockGeometry } = require('./materials')

const OFFSETS = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
const box = new THREE.Box3()
const frustum = new THREE.Frustum()
const matrix = new THREE.Matrix4()

class Terrain {
  // materialsOf(stamp): those for the pictures a column was built for
  constructor (scene, materialsOf) {
    this.scene = scene
    this.materialsOf = materialsOf
    this.columns = new Map() // "x,z" -> column
    this.cut = false
    this.version = 0
    this.last = ''
    this.stats = { sections: 0, drawn: 0 }
  }

  set (data) {
    const key = `${data.x},${data.z}`
    this.remove(key)
    const materials = this.materialsOf(data.stamp)
    const column = { stamp: data.stamp, materials, x: data.x, z: data.z, minY: data.minY, count: data.count, mask: data.mask, body: data.body, visibility: data.visibility, light: data.light, meshes: [], visible: new Uint8Array(data.count), entered: new Uint8Array(data.count) }
    for (const pass of PASSES) {
      const surface = data[pass]
      if (!surface) continue
      const { ranges } = surface
      const geometry = blockGeometry(surface)
      const mesh = new THREE.Mesh(geometry, (this.cut ? materials.cut : materials.plain)[pass])
      mesh.position.set(data.x * 16, data.minY, data.z * 16)
      mesh.scale.setScalar(1 / 64)
      mesh.matrixAutoUpdate = false
      mesh.updateMatrix()
      // several ranges of one buffer in a single draw call
      mesh.isBatchedMesh = true
      mesh._multiDrawStarts = new Int32Array(data.count)
      mesh._multiDrawCounts = new Int32Array(data.count)
      mesh._multiDrawCount = 0
      mesh._matricesTexture = mesh._indirectTexture = mesh._colorsTexture = null
      mesh.frustumCulled = false // done per section
      mesh.userData = { ranges, pass }
      this.scene.add(mesh)
      column.meshes.push(mesh)
    }
    this.columns.set(key, column)
    this.version++
  }

  remove (key) {
    const column = this.columns.get(key)
    if (!column) return
    for (const mesh of column.meshes) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
    }
    this.columns.delete(key)
    this.version++
  }

  // is there a column of these pictures?
  shows (stamp) {
    for (const column of this.columns.values()) if (column.stamp === stamp) return true
    return false
  }

  clear () {
    for (const key of [...this.columns.keys()]) this.remove(key)
  }

  // with a window cut towards the bot, or whole
  setCut (cut) {
    if (cut === this.cut) return
    this.cut = cut
    for (const column of this.columns.values()) {
      const set = cut ? column.materials.cut : column.materials.plain
      for (const mesh of column.meshes) mesh.material = set[mesh.userData.pass]
    }
  }

  // choose the sections to draw. `from`: where one looks from when culling what is occluded
  cull (camera, from, { useFrustum = true, useOcclusion = true } = {}) {
    matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    const fx = Math.floor(from.x / 16); const fy = Math.floor(from.y / 16); const fz = Math.floor(from.z / 16)
    const e = matrix.elements
    const key = `${this.version},${fx},${fy},${fz},${useFrustum},${useOcclusion},${e[0].toFixed(3)},${e[2].toFixed(3)},${e[5].toFixed(3)},${e[6].toFixed(3)},${e[8].toFixed(3)},${e[12].toFixed(0)},${e[13].toFixed(0)},${e[14].toFixed(0)}`
    if (key === this.last) return
    this.last = key
    frustum.setFromProjectionMatrix(matrix)
    const inView = (column, n) => {
      if (!useFrustum) return true
      const y = column.minY + n * 16
      box.min.set(column.x * 16, y, column.z * 16)
      box.max.set(column.x * 16 + 16, y + 16, column.z * 16 + 16)
      return frustum.intersectsBox(box)
    }

    const start = this.columns.get(`${fx},${fz}`)
    const flood = useOcclusion && start
    for (const column of this.columns.values()) {
      column.visible.fill(0)
      column.entered.fill(0)
      if (!flood) {
        for (let n = 0; n < column.count; n++) column.visible[n] = inView(column, n) ? 1 : 0
      }
    }
    if (flood) this.flood(start, fy, inView)

    let sections = 0
    let drawn = 0
    for (const column of this.columns.values()) {
      for (let n = 0; n < column.count; n++) drawn += column.visible[n]
      sections += column.count
      for (const mesh of column.meshes) {
        const { ranges } = mesh.userData
        const starts = mesh._multiDrawStarts
        const counts = mesh._multiDrawCounts
        let used = 0
        let end = -1
        for (let n = 0; n < column.count; n++) {
          const count = ranges[n * 2 + 1]
          if (!count || !column.visible[n]) continue
          const at = ranges[n * 2]
          // neighbouring ranges are drawn as one
          if (at === end) counts[used - 1] += count
          else {
            starts[used] = at * 4
            counts[used++] = count
          }
          end = at + count
        }
        mesh._multiDrawCount = used
        mesh.visible = used > 0
      }
    }
    this.stats = { sections, drawn }
  }

  flood (start, fy, inView) {
    const sy = Math.max(0, Math.min(start.count - 1, fy - (start.minY >> 4)))
    // column, section, side entered from, sides walked towards so far
    const queue = [start, sy, -1, 0]
    start.visible[sy] = 1
    start.entered[sy] = 63
    for (let at = 0; at < queue.length; at += 4) {
      const column = queue[at]
      const n = queue[at + 1]
      const from = queue[at + 2]
      const walked = queue[at + 3]
      for (let dir = 0; dir < 6; dir++) {
        // never back towards the start
        if (walked & (1 << (dir ^ 1))) continue
        if (from >= 0) {
          const bit = from * 6 + dir
          if (!(column.visibility[n * 2 + (bit >> 5)] & (1 << (bit & 31)))) continue
        }
        const [dx, dy, dz] = OFFSETS[dir]
        const m = n + dy
        if (m < 0 || m >= column.count) continue
        const next = dy ? column : this.columns.get(`${column.x + dx},${column.z + dz}`)
        if (!next || m >= next.count) continue
        const side = dir ^ 1
        if (next.entered[m] & (1 << side)) continue
        if (!inView(next, m)) continue
        next.entered[m] |= 1 << side
        next.visible[m] = 1
        queue.push(next, m, side, walked | (1 << dir))
      }
    }
  }

  solidAt (x, y, z) {
    return this.bit('mask', x, y, z)
  }

  // anything a camera would be stuck in, slabs, fences and lava too; where nothing is loaded as well
  bodyAt (x, y, z) {
    return !this.columns.has(`${x >> 4},${z >> 4}`) || this.bit('body', x, y, z)
  }

  bit (kind, x, y, z) {
    const column = this.columns.get(`${x >> 4},${z >> 4}`)
    if (!column) return false
    const ly = y - column.minY
    const mask = column[kind]?.[ly >> 4]
    if (!mask) return false
    const bit = ((ly & 15) << 8) | ((z & 15) << 4) | (x & 15)
    return (mask[bit >> 3] & (1 << (bit & 7))) !== 0
  }

  // [sky, block] light 0..15 of a block, null where nothing is known
  lightAt (x, y, z) {
    const column = this.columns.get(`${x >> 4},${z >> 4}`)
    if (!column) return null
    const ly = y - column.minY
    const light = column.light[ly >> 4]
    if (light === undefined) return null
    const value = typeof light === 'number' ? light : light[((ly & 15) << 8) | ((z & 15) << 4) | (x & 15)]
    return [value >> 4, value & 15]
  }
}

module.exports = { Terrain }
