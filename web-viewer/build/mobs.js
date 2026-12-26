// Build step: turns Mojang's current mob models (bedrock-samples) into mobs.json + textures.
// The assets are downloaded, never committed.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { createCanvas } = require('canvas')

const COMMIT = '8f675ac1018d3c170a8cc1027421275c7867ad2b'
const root = path.join(__dirname, '..', '..')
const source = path.join(root, '.cache', 'bedrock-samples')
const pack = path.join(source, 'resource_pack')

// java name -> bedrock identifier
const ALIAS = {
  zombie_villager: 'zombie_villager_v2', villager: 'villager_v2', evoker: 'evocation_illager', illusioner: 'evocation_illager',
  snow_golem: 'snow_golem', tropical_fish: 'tropicalfish', end_crystal: 'ender_crystal', giant: 'zombie', mannequin: 'player',
  camel_husk: 'camel_husk', trader_llama: 'trader_llama', happy_ghast: 'happy_ghast',
  zombified_piglin: 'zombie_pigman', evoker_fangs: 'evocation_fang', spectral_arrow: 'arrow', trident: 'thrown_trident', wither_skull: 'wither_skull',
  breeze_wind_charge: 'breeze_wind_charge_projectile', wind_charge: 'wind_charge_projectile', llama_spit: 'llama_spit', shulker_bullet: 'shulker_bullet'
}
// things that are not mobs but have a model worth showing
const OTHERS = /^(end_crystal|player|minecart|.*_minecart|arrow|spectral_arrow|trident|evoker_fangs|wither_skull|wind_charge|breeze_wind_charge|llama_spit|shulker_bullet)$/
const alias = (name) => ALIAS[name] || (/chest_(boat|raft)$/.test(name) ? 'chest_boat' : /_(boat|raft)$/.test(name) ? 'boat' : /_minecart$/.test(name) ? 'minecart' : name)
// preferred variant where "default" is missing
const VARIANT = { cat: 'tabby', axolotl: 'lucy', horse: 'brown', fox: 'red', llama: 'creamy', rabbit: 'brown', parrot: 'red_blue', ocelot: 'wild' }
const SCALE = { giant: 6, player: 0.9375 }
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
    // a child's cubes come on top of the parent's (a sheep's wool over its skin) unless it says "reset"
    for (const b of g.bones) {
      const under = bones.get(b.name)
      const merged = { ...under, ...b }
      if (under?.cubes && b.cubes && !b.reset) {
        const own = new Set(b.cubes.map((c) => JSON.stringify(c)))
        merged.cubes = [...under.cubes.filter((c) => !own.has(JSON.stringify(c))), ...b.cubes]
      }
      bones.set(b.name, merged)
    }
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
  const mask = Buffer.alloc(width * height) // the alpha as stored
  let at = 18 + idLength
  let i = 0
  const put = (offset) => {
    const row = Math.floor(i / width)
    const o = ((topDown ? row : height - 1 - row) * width + i % width) * 4
    // alpha marks dyeable areas in these files, not transparency
    mask[o / 4] = bytes === 4 ? data[offset + 3] : 255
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
  return { width, height, pixels, mask }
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

// wool of every colour: in the sheep's file alpha 255 marks what gets dyed, a nearly invisible one the skin
const WOOL = [0xf9fffe, 0xf9801d, 0xc74ebd, 0x3ab3da, 0xfed83d, 0x80c71f, 0xf38baa, 0x474f52, 0x9d9d97, 0x169c9c, 0x8932b8, 0x3c44aa, 0x835432, 0x5e7c16, 0xb02e26, 0x1d1d21]
function sheepColors (dist, sheep) {
  const { width, height, pixels, mask } = readTga(path.join(pack, 'textures/entity/sheep/sheep.tga'))
  WOOL.forEach((color, n) => {
    const canvas = createCanvas(width, height)
    const g = canvas.getContext('2d')
    const image = g.createImageData(width, height)
    image.data.set(pixels)
    for (let i = 0; i < width * height; i++) {
      if (mask[i] !== 255) continue
      for (let c = 0; c < 3; c++) image.data[i * 4 + c] = pixels[i * 4 + c] * ((color >> (16 - c * 8)) & 255) / 255
    }
    g.putImageData(image, 0, 0)
    fs.writeFileSync(path.join(dist, 'mobs', `sheep_wool${n}.png`), canvas.toBuffer('image/png'))
    sheep.textures[`wool${n}`] = `mobs/sheep_wool${n}.png`
  })
}

function build (dist) {
  fetch()
  const models = geometries()
  const defs = clients()
  const animations = poses()
  const out = {}
  fs.mkdirSync(path.join(dist, 'mobs'), { recursive: true })
  const mcData = require('minecraft-data')(require('../../config.json').version)
  // one shape: its bones with the fixed poses of the definition
  const shape = (def, geometry, name) => {
    const pose = {}
    for (const [key, id] of Object.entries(def.animations || {})) {
      if (!/^(setup|default_pose|default_leg_pose|pose|body_pose)$/.test(key)) continue
      for (const [bone, value] of Object.entries(animations[id]?.bones || {})) {
        // "45 - this" sets the angle to 45
        const set = (n) => typeof n === 'string' && / - this$/.test(n) ? Number(n.slice(0, -7)) : n
        const numbers = (v) => Array.isArray(v) && v.map(set).every(Number.isFinite) ? v.map(set) : undefined
        pose[bone.toLowerCase()] = { rotation: numbers(value.rotation), position: numbers(value.position) }
      }
    }
    return {
      width: geometry.w || 64,
      height: geometry.h || 64,
      bones: geometry.bones.filter((b) => !b.neverRender).map((b) => ({
        ...b,
        bind_pose_rotation: TILT[name]?.includes(b.name) ? [90, 0, 0] : b.bind_pose_rotation,
        pose: pose[b.name.toLowerCase()]
      }))
    }
  }
  // every texture of a definition is copied once and named after its file
  const copied = new Map()
  const texture = (file) => {
    if (copied.has(file)) return copied.get(file)
    const out = `mobs/${file.replace(/^textures\/(entity\/)?/, '').replace(/\//g, '_')}.png`
    try {
      copyTexture(file, path.join(dist, out))
    } catch (err) {
      console.log(`Missing texture ${file}: ${err.message}`)
      copied.set(file, null)
      return null
    }
    copied.set(file, out)
    return out
  }

  for (const { name, type } of mcData.entitiesArray) {
    const living = ['mob', 'hostile', 'animal', 'ambient', 'water_creature', 'passive', 'living'].includes(type)
    if (!(living || OTHERS.test(name))) continue
    const def = defs[alias(name)]
    const geometry = def && models[pick(def.geometry, VARIANT[name])]
    const main = def && pick(def.textures, VARIANT[name])
    if (!geometry || !main || !texture(main)) continue
    const textures = {}
    for (const [key, file] of Object.entries(def.textures)) {
      const copy = texture(file)
      if (copy) textures[key] = copy
    }
    const forms = {}
    for (const form of ['baby', 'sheared', 'saddle']) {
      const other = def.geometry[form] && models[def.geometry[form]]
      if (other) forms[form] = shape(def, other, name)
    }
    out[name] = { texture: texture(main), textures, scale: SCALE[name] || 1, ...shape(def, geometry, name), forms }
  }
  if (out.sheep) sheepColors(dist, out.sheep)
  fs.writeFileSync(path.join(dist, 'mobs.json'), JSON.stringify(out))
  console.log(`${Object.keys(out).length} mob models generated`)
}

module.exports = build
