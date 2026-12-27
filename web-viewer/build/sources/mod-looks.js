// How the game itself draws the blocks, mobs and items of mods: mod-looks.json beside mod-data.json,
// in the format described in mods/README.md. Whoever wrote it, nothing in it is taken as it is.
const fs = require('fs')
const path = require('path')
const mods = require('../../../mods')

const MAX = 4096 // faces of one thing
const SIDES = ['down', 'up', 'north', 'south', 'west', 'east']

let data = null
function load () {
  if (data) return data
  data = { blocks: {}, mobs: {}, items: {}, shapes: [] }
  const file = mods.installed && path.join(mods.installed.folder, 'mod-looks.json')
  if (!file || !fs.existsSync(file)) return data
  try {
    const read = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (read.format !== 1) throw new Error(`format ${read.format}, this code reads 1`)
    for (const key of Object.keys(data)) if (read[key] && typeof read[key] === 'object') data[key] = read[key]
  } catch (err) { console.log(`mod-looks.json: ${err.message}`) }
  return data
}

const number = (n, limit) => {
  if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > limit) throw new Error(`bad number ${n}`)
  return n
}
const texture = (name) => {
  if (typeof name !== 'string' || !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(name) || name.includes('..')) throw new Error('bad name of a texture')
  return name
}

// [{ texture, cull, color, points, uvs }], points and uvs from 0 to 16; null if there is no such shape
const checked = new Map()
function shape (index) {
  if (index === -1) return []
  if (!checked.has(index)) {
    const faces = load().shapes[index]
    if (!Array.isArray(faces) || faces.length > MAX) throw new Error(`bad shape ${index}`)
    checked.set(index, faces.map((f) => {
      if (!Array.isArray(f.c) || f.c.length !== 20) throw new Error('bad face')
      const corners = [0, 5, 10, 15].map((i) => f.c.slice(i, i + 5))
      return {
        texture: texture(f.t),
        cull: SIDES.indexOf(f.cull),
        color: f.color === undefined ? undefined : number(f.color, 0xffffff) & 0xffffff,
        points: corners.map((c) => c.slice(0, 3).map((v) => number(v, 8) * 16)),
        uvs: corners.map((c) => c.slice(3).map((v) => Math.max(0, Math.min(16, number(v, 1e4) * 16))))
      }
    }))
  }
  return checked.get(index)
}

// What the files of a block do not say, for its nth state: { faces: instead of its models or null,
// drawn: what comes on top }. Null if there is nothing of the kind.
function block (name, n) {
  const one = load().blocks[name]
  if (!one) return null
  return { faces: one.states ? shape(one.states[n]) : null, drawn: one.drawn ? shape(one.drawn[n]) : [] }
}

// { display: { place: [rotation, translation, scale] }, faces }, null if the files say it
function item (name) {
  const one = load().items[name]
  if (!one) return null
  const display = Object.fromEntries(Object.entries(one.display ?? {}).map(([place, values]) => {
    if (!/^[a-z_]+$/.test(place) || values?.length !== 9) throw new Error('bad display')
    return [place, values.map((v) => number(v, 4096))]
  }))
  return { display, faces: shape(one.shape) }
}

// { draw: 'nothing' | 'item' } or { texture, scale, root }: root is checked by mod-mobs.js
const mob = (name) => load().mobs[name] ?? null

module.exports = { block, item, mob, texture }
