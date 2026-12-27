// The pictures of maps, for those hung in item frames. A bot passes on what the server sends it:
// a byte per dot, 64 base colours in four shades each.
const THREE = require('three')

const BASE = [0, 0x7fb238, 0xf7e9a3, 0xc7c7c7, 0xff0000, 0xa0a0ff, 0xa7a7a7, 0x007c00, 0xffffff, 0xa4a8b8, 0x976d4d, 0x707070, 0x4040ff, 0x8f7748, 0xfffcf5, 0xd87f33,
  0xb24cd8, 0x6699d8, 0xe5e533, 0x7fcc19, 0xf27fa5, 0x4c4c4c, 0x999999, 0x4c7f99, 0x7f3fb2, 0x334cb2, 0x664c33, 0x667f33, 0x993333, 0x191919, 0xfaee4d, 0x5cdbd5,
  0x4a80ff, 0x00d93a, 0x815631, 0x700200, 0xd1b1a1, 0x9f5224, 0x95576c, 0x706c8a, 0xba8524, 0x677535, 0xa04d4e, 0x392923, 0x876b62, 0x575c5c, 0x7a4958, 0x4c3e5c,
  0x4c3223, 0x4c522a, 0x8e3c2e, 0x251610, 0xbd3031, 0x943f61, 0x5c191d, 0x167e86, 0x3a8e8c, 0x562c3e, 0x14b485, 0x646464, 0xd8af93, 0x7fa796]
const SHADES = [180, 220, 255, 135]
const PAPER = '#d6c796' // where nothing is drawn yet

class Maps {
  constructor () {
    this.maps = new Map() // id -> { canvas, texture }
  }

  get (id) {
    let map = this.maps.get(id)
    if (map) return map
    const canvas = Object.assign(document.createElement('canvas'), { width: 128, height: 128 })
    const texture = new THREE.CanvasTexture(canvas)
    texture.magFilter = THREE.NearestFilter
    texture.colorSpace = THREE.SRGBColorSpace
    this.maps.set(id, map = { canvas, texture })
    this.paint(map)
    return map
  }

  paint (map, data) {
    const g = map.canvas.getContext('2d')
    g.fillStyle = PAPER
    g.fillRect(0, 0, 128, 128)
    if (data) {
      const image = g.getImageData(0, 0, 128, 128)
      for (let i = 0; i < 16384; i++) {
        const base = BASE[data[i] >> 2]
        if (!base) continue
        const shade = SHADES[data[i] & 3] / 255
        image.data.set([(base >> 16) * shade, ((base >> 8) & 255) * shade, (base & 255) * shade, 255], i * 4)
      }
      g.putImageData(image, 0, 0)
    }
    map.texture.needsUpdate = true
  }

  // a message of the server: one map, deflated, or a new start
  async set ({ id, data, reset }) {
    if (reset) {
      for (const map of this.maps.values()) this.paint(map)
      return
    }
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    const map = this.get(id)
    // the newest wins, whichever unpacks first
    const turn = map.turn = (map.turn ?? 0) + 1
    const unpacked = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer())
    if (map.turn === turn) this.paint(map, unpacked)
  }

  dispose () {
    for (const map of this.maps.values()) map.texture.dispose()
    this.maps.clear()
  }
}

module.exports = { Maps }
