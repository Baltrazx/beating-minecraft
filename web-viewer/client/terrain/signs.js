// The writing on signs and the patterns of banners. The boards and cloths themselves are part of
// the terrain (build/steps/block-entities.js); this lays a picture on top of them.
const THREE = require('three')

const DYES = {
  white: 0xf9fffe, orange: 0xf9801d, magenta: 0xc74ebd, light_blue: 0x3ab3da, yellow: 0xfed83d, lime: 0x80c71f, pink: 0xf38baa, gray: 0x474f52,
  light_gray: 0x9d9d97, cyan: 0x169c9c, purple: 0x8932b8, blue: 0x3c44aa, brown: 0x835432, green: 0x5e7c16, red: 0xb02e26, black: 0x1d1d21
}
const FACING = { north: 0, east: 90, south: 180, west: 270 }
const css = (color, shade = 1) => `rgb(${[16, 8, 0].map((n) => Math.round(((color >> n) & 255) * shade)).join()})`

const images = new Map() // url -> promise of an image
function image (url) {
  if (!images.has(url)) {
    images.set(url, new Promise((resolve) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => resolve(null)
      img.src = url
    }))
  }
  return images.get(url)
}

// where the front and back are, in pixels of the block, facing north before it is turned:
// [x from, x to, y from, y to, z of the front, z of the back]
function place (name, props) {
  const wall = /_wall_/.test(name)
  if (/banner$/.test(name)) {
    const top = (wall ? 14 : 28) + 1.33
    const z = wall ? 14.66 : 7.33
    return [1.33, 14.67, top - 80 / 3, top, z - 2 / 3, z]
  }
  if (/hanging_sign$/.test(name)) return [1, 15, 0, 10, 7, 9]
  return wall ? [0, 16, 4.33, 12.33, 14.34] : [0, 16, 9.33, 17.33, 7.33, 8.67]
}

function writing (side, hanging) {
  if (!side?.lines.some(Boolean)) return null
  // 16 dots to a pixel of the block
  const canvas = Object.assign(document.createElement('canvas'), { width: hanging ? 224 : 256, height: hanging ? 160 : 128 })
  const g = canvas.getContext('2d')
  const line = hanging ? 32 : 27
  g.font = `600 ${hanging ? 26 : 23}px ui-monospace, monospace`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  // dye is darker on wood unless it glows
  const color = DYES[side.color] ?? DYES.black
  g.fillStyle = css(color, side.glow ? 1 : 0.4)
  side.lines.forEach((text, i) => g.fillText(text, canvas.width / 2, canvas.height / 2 + (i - 1.5) * line, canvas.width - 14))
  return canvas
}

// the patterns over one another, each in its colour
function cloth (patterns) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 20, height: 40 })
  const layers = patterns.filter(([name]) => /^[a-z_]+$/.test(name))
  return Promise.all(layers.map(([name]) => image(`assets/game/entity/banner/${name}.png`))).then((pictures) => {
    const g = canvas.getContext('2d')
    const layer = Object.assign(document.createElement('canvas'), { width: 20, height: 40 }).getContext('2d')
    pictures.forEach((picture, i) => {
      if (!picture) return
      // the front of the cloth in the skin's layout
      const front = () => layer.drawImage(picture, 1, 1, 20, 40, 0, 0, 20, 40)
      layer.globalCompositeOperation = 'source-over'
      layer.clearRect(0, 0, 20, 40)
      front()
      layer.globalCompositeOperation = 'multiply'
      layer.fillStyle = css(DYES[layers[i][1]] ?? DYES.white, 0.82)
      layer.fillRect(0, 0, 20, 40)
      layer.globalCompositeOperation = 'destination-in'
      front()
      g.drawImage(layer.canvas, 0, 0)
    })
    return canvas
  })
}

function plane (canvas, width, height) {
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  if (canvas.width < 64) texture.magFilter = THREE.NearestFilter
  return new THREE.Mesh(new THREE.PlaneGeometry(width, height), new THREE.MeshBasicMaterial({ map: texture, transparent: true, alphaTest: 0.05, side: THREE.FrontSide }))
}

class Signs {
  constructor (scene) {
    this.scene = scene
    this.columns = new Map() // "x,z" -> { key, list: [group] }
  }

  set ({ x, z, list }) {
    const key = `${x},${z}`
    const text = JSON.stringify(list)
    if (this.columns.get(key)?.text === text) return
    this.remove(key)
    this.columns.set(key, { text, list: list.map((sign) => this.create(sign)) })
  }

  create ({ p: [x, y, z], name, props, front, back, patterns }) {
    const group = new THREE.Group()
    group.position.set(x + 0.5, y, z + 0.5)
    const turn = props.rotation !== undefined ? props.rotation * 22.5 + 180 : FACING[props.facing] ?? 0
    group.rotation.y = -turn * Math.PI / 180
    const [x0, x1, y0, y1, zFront, zBack] = place(name, props)
    const add = (canvas, at, facing) => {
      const mesh = plane(canvas, (x1 - x0) / 16, (y1 - y0) / 16)
      // clear of the board: the terrain rounds its corners to a quarter of a pixel
      mesh.position.set((x0 + x1) / 32 - 0.5, (y0 + y1) / 32, at / 16 - 0.5 + facing * 0.008)
      if (facing < 0) mesh.rotation.y = Math.PI
      group.add(mesh)
      return mesh
    }
    if (patterns) {
      cloth(patterns).then((canvas) => {
        if (group.userData.gone) return
        add(canvas, zFront, -1)
        // the back shows the same, mirrored
        add(canvas, zBack, 1).scale.x = -1
        group.children.at(-1).material.side = THREE.DoubleSide
        group.userData.light = null
      })
    } else {
      const hanging = /hanging/.test(name)
      const first = writing(front, hanging)
      if (first) add(first, zFront, -1)
      const second = zBack !== undefined && writing(back, hanging)
      if (second) add(second, zBack, 1)
      group.userData.glow = front?.glow
    }
    this.scene.add(group)
    return group
  }

  // shown with the ground they stand on, and as bright as it is there
  update (terrain, brightness) {
    for (const [key, { list }] of this.columns) {
      const shown = terrain.columns.has(key)
      for (const group of list) {
        group.visible = shown
        if (!shown) continue
        const level = group.userData.glow ? 1 : brightness(group.position)
        if (level === group.userData.light) continue
        group.userData.light = level
        for (const mesh of group.children) mesh.material.color.setScalar(level)
      }
    }
  }

  remove (key) {
    for (const group of this.columns.get(key)?.list ?? []) {
      group.userData.gone = true
      group.removeFromParent()
      for (const mesh of group.children) {
        mesh.geometry.dispose()
        mesh.material.map.dispose()
        mesh.material.dispose()
      }
    }
    this.columns.delete(key)
  }

  clear () {
    for (const key of [...this.columns.keys()]) this.remove(key)
  }
}

module.exports = { Signs }
