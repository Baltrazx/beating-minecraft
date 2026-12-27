// Where the game's textures come from (the minecraft-assets package) and how to load them.
const fs = require('fs')
const path = require('path')
const { createCanvas, loadImage } = require('canvas')
const mods = require('./mod-files')

const data = path.join(path.dirname(require.resolve('minecraft-assets/package.json')), 'minecraft-assets/data')

// lists that mods add to
const MODDED = { 'blocks_states.json': 'blockstates', 'blocks_models.json': 'models' }

// falls back to older versions for what the newest one does not ship
function assets (version) {
  const roots = [version, '1.21.9'].map((v) => path.join(data, v))
  const find = (file) => roots.map((root) => path.join(root, file)).find((p) => fs.existsSync(p))
  const images = new Map()
  return {
    find,
    json (file) {
      const own = JSON.parse(fs.readFileSync(find(file), 'utf8'))
      return MODDED[file] ? Object.assign(own, mods.all(MODDED[file])) : own
    },
    // null when there is no such texture
    image (name) {
      if (name.includes(':')) {
        if (!images.has(name)) images.set(name, Promise.resolve(mods.image(name.replace(/^blocks\//, ''))))
        return images.get(name)
      }
      if (!images.has(name)) {
        const file = find(`${name}.png`)
        images.set(name, file ? loadImage(file) : Promise.resolve(null))
      }
      return images.get(name)
    }
  }
}

// a 16x16 picture put together from parts of an image: [sx, sy, w, h, dx, dy, dw, dh]
function patch (img, ...parts) {
  const canvas = createCanvas(16, 16)
  const g = canvas.getContext('2d')
  g.imageSmoothingEnabled = false
  for (const part of parts) g.drawImage(img, ...part)
  return canvas
}

const COLORS = /^(white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_/
const colorOf = (name) => name.match(COLORS)?.[1]

const chestSkin = (name) => name === 'ender_chest'
  ? 'ender'
  : name === 'trapped_chest'
    ? 'trapped'
    : /copper/.test(name) ? `copper${name.match(/exposed|weathered|oxidized/) ? `_${name.match(/exposed|weathered|oxidized/)[0]}` : ''}` : 'normal'

module.exports = { assets, patch, colorOf, chestSkin }
