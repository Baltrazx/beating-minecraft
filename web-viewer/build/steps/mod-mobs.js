// The mobs of mods, in the form of mobs.json: their shapes as the game has them (mod-looks.js) and their
// pictures out of the jars.
const fs = require('fs')
const path = require('path')
const mods = require('../../../mods')
const looks = require('../sources/mod-looks')
const { assets } = require('../sources/assets')
const { files, read, sizeOf } = require('../sources/mod-files')
const { note } = require('../missing')

const MAX = 1024 // cubes and bones of one mob
const number = (n, limit = 4096) => {
  if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > limit) throw new Error(`bad number ${n}`)
  return Math.round(n * 1e4) / 1e4
}
const deg = (r) => number(r * 180 / Math.PI)

// The names the walk of client/entities/models.js moves. Mods call a leg right_leg, rightLeg, legRightFront...
function limb (name) {
  const words = name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split(/[_ -]+/)
  const has = (...any) => any.some((w) => words.includes(w))
  if (words.length > 3 || !has('right', 'left', 'head')) return null
  const right = has('right')
  if (has('leg')) {
    if (has('hind', 'back')) return right ? 'leg0' : 'leg1'
    if (has('front')) return right ? 'leg2' : 'leg3'
    return words.length === 2 ? (right ? 'rightleg' : 'leftleg') : null
  }
  if (has('arm') && words.length === 2) return right ? 'rightarm' : 'leftarm'
  return words.length === 1 ? 'head' : null
}

// Texture ends of a side: from the corners of client/entities/models.js, x y z of a corner -> which end.
const SIDES = {
  up: [1, 1, ([x, , z]) => [x, 1 - z]],
  down: [1, 0, ([x, , z]) => [1 - x, 1 - z]],
  east: [0, 1, ([, y, z]) => [z, 1 - y]],
  west: [0, 0, ([, y, z]) => [1 - z, 1 - y]],
  north: [2, 0, ([x, y]) => [x, 1 - y]],
  south: [2, 1, ([x, y]) => [1 - x, 1 - y]]
}

// a box: the game counts y downwards from 24 above the ground
function cubeOf (polygons, [px, py, pz], width, height) {
  const sides = polygons.map(({ n, v }) => ({
    n: [n[0], -n[1], n[2]],
    v: v.map(([x, y, z, u, t]) => ({ at: [number(px + x), number(py - y), number(pz + z)], uv: [number(u * width), number(t * height)] }))
  }))
  const all = sides.flatMap((s) => s.v.map((c) => c.at))
  if (!all.length) return null
  const low = [0, 1, 2].map((i) => Math.min(...all.map((p) => p[i])))
  const size = [0, 1, 2].map((i) => number(Math.max(...all.map((p) => p[i])) - low[i]))
  const uv = {}
  for (const { n, v } of sides) {
    const axis = [0, 1, 2].reduce((a, b) => Math.abs(n[b]) > Math.abs(n[a]) ? b : a)
    const [name, side] = Object.entries(SIDES).find(([, [a, end]]) => a === axis && end === (n[axis] > 0 ? 1 : 0))
    // the pictures' ends at the corner where both ends are 0 and the one where both are 1
    const corner = (end) => v.find(({ at }) => {
      const [u, t] = side[2](at.map((p, i) => size[i] ? (p - low[i]) / size[i] : 0).map(Math.round))
      return u === end && t === end
    })
    const [from, to] = [corner(0), corner(1)]
    if (from && to) uv[name] = { uv: from.uv, uv_size: [number(to.uv[0] - from.uv[0]), number(to.uv[1] - from.uv[1])] }
  }
  return { origin: low, size, uv }
}

function shapeOf (root, [width, height]) {
  const bones = []
  const names = new Set()
  let cubes = 0
  const add = (name, part, parent, base) => {
    if (bones.length > MAX || cubes > MAX) throw new Error('too many parts')
    const [x, y, z, rx, ry, rz] = part.at
    const pivot = [number(base[0] + x), number(base[1] - y), number(base[2] + z)]
    let own = limb(name) ?? name.toLowerCase().replace(/^(leg\d|(right|left)(leg|arm|wing)|wing\d|head)$/, '$1_')
    while (names.has(own)) own += '_'
    names.add(own)
    cubes += part.cubes.length
    bones.push({ name: own, parent, pivot, rotation: [deg(rx), deg(ry), deg(rz)], cubes: part.cubes.map((c) => cubeOf(c, pivot, width, height)).filter(Boolean) })
    for (const [child, p] of Object.entries(part.parts)) if (!p.hidden) add(child, p, own, pivot)
  }
  add('root', root, undefined, [0, 24, 0])
  if (!cubes) throw new Error('nothing in it')
  return { width, height, bones }
}

// The picture: the one the game says, else one with the mob's name, as some have one for each kind.
function pictureOf (full, texture, source) {
  if (texture?.startsWith('minecraft:')) return fs.readFileSync(source.find(`${looks.texture(texture).slice(10)}.png`))
  const own = texture && read('textures', looks.texture(texture), 'png')
  if (own) return own
  const [space, name] = full.split(':')
  const start = `assets/${space}/textures/entity/`
  const all = [...files().keys()].filter((f) => f.startsWith(start) && f.endsWith('.png'))
  const like = all.filter((f) => path.basename(f, '.png').startsWith(name)).sort((a, b) => /baby/.test(a) - /baby/.test(b) || a.length - b.length || (a < b ? -1 : 1))
  const file = like[0] ?? all.filter((f) => f.startsWith(`${start}${name}/`)).sort()[0]
  if (!file) throw new Error('no picture')
  return files().get(file)()
}

function build (out, version) {
  if (!mods.installed) return
  const source = assets(version)
  const target = path.join(out, 'mobs.json')
  const mobs = JSON.parse(fs.readFileSync(target, 'utf8'))
  let made = 0
  for (const { name: full } of mods.installed.data.entities) {
    const look = looks.mob(full)
    try {
      if (!look) throw new Error('not known')
      // what is made to sit on is not drawn at all, thrown things are drawn as the item of their name
      if (look.draw === 'nothing' || (look.draw === 'item' && mods.installed.data.items.some((i) => i.name === full))) {
        mobs[full] = { draw: look.draw }
        continue
      }
      const picture = pictureOf(full, look.texture, source)
      const texture = `mobs/${full.replace(':', '_')}.png`
      const shape = shapeOf(look.root, sizeOf(picture))
      fs.writeFileSync(path.join(out, texture), picture)
      mobs[full] = { texture, textures: { default: texture }, scale: number(look.scale, 64), ...shape, forms: {} }
      made++
    } catch (err) {
      note('mobs', full)
      if (look) console.log(`${full}: ${err.message}`)
    }
  }
  fs.writeFileSync(target, JSON.stringify(mobs))
  if (made) console.log(`${made} mobs of mods`)
}

module.exports = { build, shapeOf, limb }
