// What has no picture, or only a stand-in: shown as the pink and black checker everybody knows from
// the game, and written down so that one sees what needs work by hand.
const fs = require('fs')
const path = require('path')
const { createCanvas } = require('canvas')

// 8 by 8 pixels of each colour, as in the game
function checker (size = 16) {
  const canvas = createCanvas(size, size)
  const g = canvas.getContext('2d')
  g.fillStyle = '#000000'
  g.fillRect(0, 0, size, size)
  g.fillStyle = '#f800f8'
  g.fillRect(size / 2, 0, size / 2, size / 2)
  g.fillRect(0, size / 2, size / 2, size / 2)
  return canvas
}
const checkerPixels = (size) => Buffer.from(checker(size).getContext('2d').getImageData(0, 0, size, size).data)

const KINDS = {
  boxes: 'blocks drawn by the mod\'s code, shown as plain boxes',
  custom: 'blocks in a format only the mod can read, shown roughly',
  hidden: 'blocks drawn by the mod\'s code, not shown at all',
  models: 'blocks without a model, shown as checker',
  textures: 'missing textures, shown as checker',
  items: 'items without a picture, shown as checker',
  mobs: 'mobs of mods, shown as a checker box',
  files: 'files that could not be read'
}
const found = Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, new Set()]))
const note = (kind, name) => { found[kind].add(name) }

// dist/assets/placeholders.json and a line for each kind
function write (out) {
  const lists = Object.fromEntries(Object.entries(found).map(([kind, names]) => [kind, [...names].sort()]))
  fs.writeFileSync(path.join(out, 'placeholders.json'), JSON.stringify(lists, null, 1))
  for (const [kind, names] of Object.entries(lists)) {
    if (names.length) console.log(`${names.length} ${KINDS[kind]}: ${names.slice(0, 12).join(' ')}${names.length > 12 ? ' ...' : ''}`)
  }
}

module.exports = { checker, checkerPixels, note, write }
