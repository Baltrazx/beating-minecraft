// Build step: turns Mojang's current mob models (bedrock-samples) into dist/mobs.json + textures.
// The models shipped with prismarine-viewer are years old and miss or garble many mobs.
// The assets are downloaded, never committed.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { createCanvas } = require('canvas')

const COMMIT = '8f675ac1018d3c170a8cc1027421275c7867ad2b'
const root = path.join(__dirname, '..')
const source = path.join(root, '.cache', 'bedrock-samples')
const pack = path.join(source, 'resource_pack')

// these already look right in prismarine-viewer, and its versions animate walking
const KEEP = ['player', 'zombie', 'husk', 'drowned', 'skeleton', 'stray', 'wither_skeleton', 'zombified_piglin', 'piglin', 'piglin_brute']
// java name -> bedrock identifier
const ALIAS = {
  zombie_villager: 'zombie_villager_v2', villager: 'villager_v2', evoker: 'evocation_illager', illusioner: 'evocation_illager',
  snow_golem: 'snow_golem', tropical_fish: 'tropicalfish', end_crystal: 'ender_crystal', giant: 'zombie', mannequin: 'player',
  camel_husk: 'camel_husk', trader_llama: 'trader_llama', happy_ghast: 'happy_ghast'
}
// preferred variant where "default" is missing
const VARIANT = { cat: 'tabby', axolotl: 'lucy', horse: 'brown', fox: 'red', llama: 'creamy', rabbit: 'brown', parrot: 'red_blue', ocelot: 'wild' }
const SCALE = { giant: 6 }
// their bodies lie flat in the game, which the model files don't say (bone names)
const TILT = { cat: ['body', 'tail1', 'tail2'], ocelot: ['body', 'tail1', 'tail2'], polar_bear: ['body'], wolf: ['body', 'upperBody'] }

function git (...args) {
  execFileSync('git', args, { cwd: source, stdio: 'inherit' })
}

function fetch () {
  if (fs.existsSync(path.join(pack, 'animations'))) return
  console.log('Lade aktuelle Mob-Modelle (einmalig)')
  fs.rmSync(source, { recursive: true, force: true })
  fs.mkdirSync(source, { recursive: true })
  git('init', '-q')
  git('remote', 'add', 'origin', 'https://github.com/Mojang/bedrock-samples')
  git('sparse-checkout', 'set', 'resource_pack/entity', 'resource_pack/models', 'resource_pack/textures/entity', 'resource_pack/animations')
  git('fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', COMMIT)
  git('checkout', '-q', COMMIT)
}

// Mojang's JSON contains comments
function readJson (file) {
  const text = fs.readFileSync(file, 'utf8')
  return JSON.parse(text.replace(/("(?:\\.|[^"\\])*")|\/\/.*$|\/\*[\s\S]*?\*\//gm, (m, string) => string || ''))
}

const jsonFiles = (dir) => fs.readdirSync(path.join(pack, dir), { recursive: true })
  .filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(pack, dir, f)))

function geometries () {
  const all = {}
  for (const json of jsonFiles('models')) {
    for (const g of json['minecraft:geometry'] || []) {
      all[g.description.identifier] = { w: g.description.texture_width, h: g.description.texture_height, bones: g.bones || [] }
    }
    for (const [key, g] of Object.entries(json)) {
      if (!key.startsWith('geometry.')) continue
      const [name, parent] = key.split(':')
      all[name] = { w: g.texturewidth, h: g.textureheight, bones: g.bones || [], parent }
    }
  }
  // old files inherit bones from a parent model
  const resolve = (g) => {
    if (!g.parent || !all[g.parent]) return g
    const base = resolve(all[g.parent])
    const bones = new Map(base.bones.map((b) => [b.name, b]))
    for (const b of g.bones) bones.set(b.name, { ...bones.get(b.name), ...b })
    return { w: g.w || base.w, h: g.h || base.h, bones: [...bones.values()] }
  }
  return Object.fromEntries(Object.entries(all).map(([k, g]) => [k, resolve(g)]))
}

// the newest definition of each mob
function clients () {
  const all = {}
  const version = (d) => (d.min_engine_version || '0').split('.').map((n) => n.padStart(4, '0')).join('.')
  for (const json of jsonFiles('entity')) {
    const d = json['minecraft:client_entity']?.description
    if (!d) continue
    const name = d.identifier.replace('minecraft:', '')
    if (!all[name] || version(d) > version(all[name])) all[name] = d
  }
  return all
}

// Fixed poses (e.g. the horizontal body of a cow) live in animations instead of the model.
function poses () {
  const all = {}
  for (const json of jsonFiles('animations')) Object.assign(all, json.animations)
  return all
}

function pick (map, variant) {
  const keys = Object.keys(map || {})
  const key = [variant, 'default', ...keys.filter((k) => !/baby|armor|saddle/.test(k))].find((k) => map?.[k])
  return map?.[key]
}

// TGA (uncompressed or run-length encoded) to RGBA
function readTga (file) {
  const data = fs.readFileSync(file)
  const [idLength, , type] = data
  const width = data.readUInt16LE(12)
  const height = data.readUInt16LE(14)
  const bytes = data[16] / 8
  const topDown = data[17] & 0x20
  const pixels = Buffer.alloc(width * height * 4)
  let at = 18 + idLength
  let i = 0
  const put = (offset) => {
    const row = Math.floor(i / width)
    const o = ((topDown ? row : height - 1 - row) * width + i % width) * 4
    // alpha marks dyeable areas in these files, not transparency
    pixels.set([data[offset + 2], data[offset + 1], data[offset], data[offset] + data[offset + 1] + data[offset + 2] ? 255 : 0], o)
    i++
  }
  while (i < width * height) {
    if (type !== 10) {
      put(at)
      at += bytes
      continue
    }
    const header = data[at++]
    const count = (header & 0x7f) + 1
    for (let n = 0; n < count; n++) put(header & 0x80 ? at : at + n * bytes)
    at += header & 0x80 ? bytes : count * bytes
  }
  return { width, height, pixels }
}

function copyTexture (texture, out) {
  const png = path.join(pack, `${texture}.png`)
  if (fs.existsSync(png)) return fs.copyFileSync(png, out)
  const { width, height, pixels } = readTga(path.join(pack, `${texture}.tga`))
  const canvas = createCanvas(width, height)
  const g = canvas.getContext('2d')
  const image = g.createImageData(width, height)
  image.data.set(pixels)
  g.putImageData(image, 0, 0)
  fs.writeFileSync(out, canvas.toBuffer('image/png'))
}

function build (dist) {
  fetch()
  const models = geometries()
  const defs = clients()
  const animations = poses()
  const out = {}
  fs.mkdirSync(path.join(dist, 'mobs'), { recursive: true })
  const mcData = require('minecraft-data')(require('../config.json').version)
  for (const { name, type } of mcData.entitiesArray) {
    const living = ['mob', 'hostile', 'animal', 'ambient', 'water_creature', 'passive', 'living'].includes(type)
    if (KEEP.includes(name) || !(living || name === 'end_crystal')) continue
    const def = defs[ALIAS[name] || name]
    const geometry = def && models[pick(def.geometry, VARIANT[name])]
    const texture = def && pick(def.textures, VARIANT[name])
    if (!geometry || !texture) continue
    const pose = {}
    for (const [key, id] of Object.entries(def.animations || {})) {
      if (!/^(setup|default_pose|pose|body_pose|baby_transform)$/.test(key) || key === 'baby_transform') continue
      for (const [bone, value] of Object.entries(animations[id]?.bones || {})) {
        const numbers = (v) => Array.isArray(v) && v.every((n) => typeof n === 'number') ? v : undefined
        pose[bone.toLowerCase()] = { rotation: numbers(value.rotation), position: numbers(value.position) }
      }
    }
    try {
      copyTexture(texture, path.join(dist, 'mobs', `${name}.png`))
    } catch (err) {
      console.log(`Missing texture for ${name}: ${err.message}`)
      continue
    }
    out[name] = {
      texture: `mobs/${name}.png`,
      width: geometry.w || 64,
      height: geometry.h || 64,
      scale: SCALE[name] || 1,
      bones: geometry.bones.filter((b) => !b.neverRender).map((b) => ({
        ...b,
        bind_pose_rotation: TILT[name]?.includes(b.name) ? [90, 0, 0] : b.bind_pose_rotation,
        pose: pose[b.name.toLowerCase()]
      }))
    }
  }
  fs.writeFileSync(path.join(dist, 'mobs.json'), JSON.stringify(out))
  console.log(`${Object.keys(out).length} mob models generated`)
}

module.exports = build
