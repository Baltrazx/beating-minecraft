// Build step: turns Mojang's current mob models (bedrock-samples) into mobs.json + textures.
// The assets are downloaded, never committed.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { createCanvas } = require('canvas')

const COMMIT = '8f675ac1018d3c170a8cc1027421275c7867ad2b'
const root = path.join(__dirname, '..', '..', '..')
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
// the game's renderers draw some larger or smaller than their model
const SCALE = { giant: 6, player: 0.9375, elder_guardian: 2.35, wither: 2, wither_skeleton: 1.2, husk: 1.0625, cave_spider: 0.7 }
// their bodies lie flat in the game, which the model files don't say (bone names)
const TILT = { fox: ['body', 'tail'], cat: ['body', 'tail1', 'tail2'], ocelot: ['body', 'tail1', 'tail2'], polar_bear: ['body'], wolf: ['body', 'upperBody'] }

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
  const { width, height, pixels, mask } = readTga(path.join(pack, `${texture}.tga`))
  // the villagers' work clothes are the exception: there alpha does mean see-through
  if (texture.includes('/professions/')) for (let i = 0; i < mask.length; i++) pixels[i * 4 + 3] = mask[i]
  const canvas = createCanvas(width, height)
  const g = canvas.getContext('2d')
  const image = g.createImageData(width, height)
  image.data.set(pixels)
  g.putImageData(image, 0, 0)
  fs.writeFileSync(out, canvas.toBuffer('image/png'))
}

// The Bedrock file leaves it to animations to put the enderman together: the head sits inside the
// body, the right arm too, and the legs reach into the ground.
function fixEnderman (model) {
  const place = (name, [x, y], pivot) => {
    const bone = model.bones.find((b) => b.name === name)
    if (!bone) return
    bone.cubes = bone.cubes.map((c) => ({ ...c, origin: [x ?? c.origin[0], y ?? c.origin[1], c.origin[2]] }))
    if (pivot) bone.pivot = pivot
  }
  place('head', [null, 38], [0, 38, 0])
  place('hat', [null, 38], [0, 38, 0])
  place('rightArm', [-6, null], [-5, 36, 0])
  place('rightLeg', [null, 0], [-2, 30, 0])
  place('leftLeg', [null, 0], [2, 30, 0])
}

// The Bedrock file holds one piece each of neck, tail and wing side and leaves it to animations
// and the renderer to repeat and place them. Put the dragon together as it looks in flight
// (16 units are one block, front is -z).
function fixDragon (model) {
  const cubes = Object.fromEntries(model.bones.map((b) => [b.name, b.cubes || []]))
  const bones = []
  // cubes moved by `by`; with `mirror` over to the other side
  const add = (name, from, by, { parent, pivot = [0, 0, 0], rotation, mirror } = {}) => bones.push({
    name,
    ...(parent && { parent }),
    pivot,
    ...(rotation && { rotation }),
    cubes: cubes[from].map((c) => {
      const origin = c.origin.map((o, i) => o + by[i])
      if (mirror) origin[0] = -origin[0] - c.size[0]
      return { ...c, origin, ...(mirror && { mirror: true }) }
    })
  })
  add('body', 'body', [0, 20, -32])
  // five pieces of neck forward and up to the head, twelve of tail behind
  for (let i = 0; i < 5; i++) add(`neck${i}`, 'neck', [0, 4 + i, -29 - i * 10])
  add('head', 'head', [0, 9, -68], { pivot: [0, 33, -74] })
  add('jaw', 'jaw', [0, 9, -68], { parent: 'head', pivot: [0, 29, -76], rotation: [12, 0, 0] })
  for (let i = 0; i < 12; i++) add(`tail${i}`, 'neck', [0, 5 - Math.floor(i * i / 16), 37 + i * 10])
  // wings: the file has the one reaching towards -x, at x -12..-68 with the tip beyond
  const wing = cubes.wing.map((c) => ({ ...c }))
  for (const [side, mirror] of [['', false], ['1', true]]) {
    const x = mirror ? 1 : -1
    cubes.wing = wing
    add(`wing${side}`, 'wing', [0, 17, -20], { pivot: [12 * x, 36, -18], rotation: [0, 0, 12 * x], mirror })
    add(`wingtip${side}`, 'wingtip', [-12, 11, -18], { parent: `wing${side}`, pivot: [68 * x, 36, -18], rotation: [0, 0, -22 * x], mirror })
  }
  // legs tucked back under the body: upper part, lower part, foot, each hanging on the one above
  for (const [kind, hip, sizes] of [['front', [12, 24, -18], [24, 24]], ['rear', [16, 24, 24], [32, 32]]]) {
    for (const [side, x] of [['', -1], ['1', 1]]) {
      const [px, py, pz] = [hip[0] * x, hip[1], hip[2]]
      const part = (name, from, top, pivot, parent, turn) => {
        const cube = cubes[from][0]
        const [w, h, d] = cube.size
        bones.push({ name: name + side, ...(parent && { parent: parent + side }), pivot, rotation: [turn, 0, 0], cubes: [{ ...cube, origin: [px - w / 2, top - h, pz - d / 2] }] })
      }
      const knee = py - sizes[0] + 6
      const ankle = knee - sizes[1] + 6
      part(`${kind}leg`, `${kind}leg`, py + 4, [px, py, pz], null, 60)
      part(`${kind}legtip`, `${kind}legtip`, knee + 3, [px, knee, pz], `${kind}leg`, -30)
      const foot = cubes[`${kind}foot`][0]
      bones.push({ name: `${kind}foot${side}`, parent: `${kind}legtip${side}`, pivot: [px, ankle, pz], rotation: [30, 0, 0],
        cubes: [{ ...foot, origin: [px - foot.size[0] / 2, ankle - foot.size[1] + 2, pz - foot.size[2] * 0.75] }] })
    }
  }
  model.bones = bones
}

// The shaft's picture has the feathers at its left edge: turn it round so that they end up at the
// back, where the crossed piece is.
function fixArrow (model) {
  for (const bone of model.bones) {
    bone.cubes = (bone.cubes || []).map((c) => c.uv?.east ? { ...c, uv: { east: { uv: [16, 0], uv_size: [-16, 5] } } } : c)
  }
}

// wool of every colour: in the sheep's file alpha 255 marks what gets dyed, a nearly invisible one the skin
const WOOL = [0xf9fffe, 0xf9801d, 0xc74ebd, 0x3ab3da, 0xfed83d, 0x80c71f, 0xf38baa, 0x474f52, 0x9d9d97, 0x169c9c, 0x8932b8, 0x3c44aa, 0x835432, 0x5e7c16, 0xb02e26, 0x1d1d21]
function sheepColors (dist, sheep, prefix = '') {
  const { width, height, pixels, mask } = readTga(path.join(pack, `textures/entity/sheep/sheep${prefix && '_baby'}.tga`))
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
    fs.writeFileSync(path.join(dist, 'mobs', `sheep_${prefix}wool${n}.png`), canvas.toBuffer('image/png'))
    sheep.textures[`${prefix}wool${n}`] = `mobs/sheep_${prefix}wool${n}.png`
  })
}

// ---- what the files leave to animations and render controllers ----
const bone = (model, name) => model.bones.find((b) => b.name.toLowerCase() === name.toLowerCase())
// drop these bones and whatever hangs on them
function without (model, names) {
  const gone = new Set(names.map((n) => n.toLowerCase()))
  for (let n = 0; n !== gone.size;) {
    n = gone.size
    for (const b of model.bones) if (gone.has(b.parent?.toLowerCase())) gone.add(b.name.toLowerCase())
  }
  model.bones = model.bones.filter((b) => !gone.has(b.name.toLowerCase()))
}
// bones that are only there with a saddle or a chest (see Actor.build)
function onlyWith (model, what, names) {
  for (const name of names) {
    const b = bone(model, name)
    if (b) b.only = what
  }
}
const move = (model, names, by) => {
  for (const name of names) {
    const b = bone(model, name)
    if (!b) continue
    b.pivot = (b.pivot || [0, 0, 0]).map((v, i) => v + by[i])
    b.cubes = (b.cubes || []).map((c) => ({ ...c, origin: c.origin.map((v, i) => v + by[i]), ...(c.pivot && { pivot: c.pivot.map((v, i) => v + by[i]) }) }))
  }
}
const setOrigin = (model, name, origin) => {
  const b = bone(model, name)
  if (b) b.cubes = b.cubes.map((c) => ({ ...c, origin }))
}

// the twelve rods circle the head in three rings
function fixBlaze (model) {
  const rings = [{ radius: 9, height: 2, start: 0 }, { radius: 7, height: -2, start: 45 }, { radius: 5, height: -11, start: 27 }]
  for (let i = 0; i < 12; i++) {
    const { radius, height, start } = rings[i >> 2]
    const angle = (start + (i % 4) * 90) * Math.PI / 180
    setOrigin(model, `upperBodyParts${i}`, [Math.cos(angle) * radius - 1, 16 + height + Math.cos(i * 0.5), Math.sin(angle) * radius - 1])
  }
}

// spikes on the twelve edges of the body, the tail in one line behind it, the eye on the front
function fixGuardian (model) {
  const edges = [[0, 16, 8], [0, 16, -8], [8, 16, 0], [-8, 16, 0], [-8, 8, -8], [8, 8, -8], [8, 8, 8], [-8, 8, 8], [0, 0, 8], [0, 0, -8], [8, 0, 0], [-8, 0, 0]]
  edges.forEach((at, i) => {
    const spike = bone(model, `spikepart${i}`)
    if (!spike) return
    spike.pivot = at
    spike.cubes = spike.cubes.map((c) => ({ ...c, origin: [at[0] - 1, at[1] - 4.5, at[2] - 1] }))
  })
  setOrigin(model, 'eye', [-1, 7, -8.6])
  setOrigin(model, 'tailpart1', [-1.5, 6.5, 14])
  setOrigin(model, 'tailpart2', [-1, 7, 20])
  const tip = bone(model, 'tailpart2')
  if (tip?.cubes[1]) tip.cubes[1] = { ...tip.cubes[1], origin: [-0.5, 3.5, 23] }
}

// Two glass cages and the core, turned against each other, floating above the bedrock slab.
function fixCrystal (model) {
  const cube = (name) => bone(model, name)?.cubes[0]
  const base = { ...cube('base'), origin: [-12, 0, -12] }
  delete base.rotation
  const glass = (name, inflate, parent, rotation) => ({ name, ...(parent && { parent }), pivot: [0, 28, 0], rotation, cubes: [{ ...cube(name), origin: [-8, 20, -8], inflate }] })
  model.bones = [
    { name: 'base', pivot: [0, 0, 0], cubes: [base] },
    glass('outerglass', 0, null, [35, 15, -35]),
    glass('innerglass', -1, 'outerglass', [35, 15, -35]),
    glass('crystal', -2.6, 'innerglass', [35, 15, -35])
  ]
}

// The inner body with the face, inside a clear outer one.
function fixSlime (model, outer) {
  model.bones.push({ name: 'outer', pivot: [0, 0, 0], cubes: outer.bones.find((b) => b.name === 'cube').cubes.map((c) => ({ ...c, translucent: true })) })
}

// the straw hat's brim is stored upright, in front of the face
function flattenBrim (model) {
  const brim = bone(model, 'brim')
  delete brim?.bind_pose_rotation
  if (brim) brim.cubes = brim.cubes.map((c) => ({ ...c, origin: [-8, 22.5, -0.5], pivot: [0, 30.5, 0], rotation: [90, 0, 0] }))
}

// arms folded in front of the belly
function foldArms (model) {
  const arms = bone(model, 'arms')
  if (arms) arms.pose = { rotation: [-43, 0, 0], position: [0, -1, -1] }
}

const SADDLE = ['Saddle', 'Bridle', 'BitL', 'BitR', 'ReinsL', 'ReinsR']
function fixHorse (model, name) {
  onlyWith(model, 'saddle', SADDLE)
  onlyWith(model, 'chest', ['BagL', 'BagR'])
  // one file for horses and mules, with both pairs of ears
  without(model, /^(donkey|mule)$/.test(name) ? ['EarL', 'EarR'] : ['MuleEarL', 'MuleEarR'])
}

// the legs hang under a body that leans forward, with the tail joined to it
function fixParrot (model) {
  const body = bone(model, 'body')
  const tail = bone(model, 'tail')
  if (!body || !tail) return
  body.rotation = [28, 0, 0]
  tail.pivot = [0, 2, -2]
  tail.rotation = [22, 0, 0]
  tail.cubes = tail.cubes.map((c) => ({ ...c, origin: [-1.5, -1.6, -2.5] }))
  for (const name of ['leg0', 'leg1']) {
    const leg = bone(model, name)
    delete leg.parent
    leg.cubes = leg.cubes.map((c) => ({ ...c, origin: [c.origin[0], 0, -1], size: [1, 2.4, 1] }))
  }
  const feather = bone(model, 'feather')
  if (feather) feather.rotation = [-13, 0, 0]
}

function fixModel (name, model, outerSlime) {
  if (/villager|wandering_trader/.test(name)) flattenBrim(model)
  if (name === 'enderman') fixEnderman(model)
  else if (/(^|_)arrow$/.test(name)) fixArrow(model)
  else if (name === 'ender_dragon') fixDragon(model)
  else if (name === 'blaze') fixBlaze(model)
  else if (/guardian$/.test(name)) fixGuardian(model)
  else if (name === 'end_crystal') fixCrystal(model)
  else if (name === 'slime' && outerSlime) fixSlime(model, outerSlime)
  else if (/^(villager|wandering_trader|witch)$/.test(name)) foldArms(model)
  else if (/^(evoker|illusioner)$/.test(name)) {
    foldArms(model)
    without(model, ['rightArm', 'leftArm'])
  } else if (name === 'vindicator') without(model, ['arms'])
  else if (/(^|_)(horse|donkey|mule)$/.test(name)) fixHorse(model, name)
  else if (/^camel/.test(name)) onlyWith(model, 'saddle', ['saddle', 'bridle', 'reins'])
  else if (/llama$/.test(name)) onlyWith(model, 'chest', ['chest1', 'chest2'])
  else if (name === 'turtle') without(model, ['eggbelly'])
  else if (name === 'fox') without(model, ['head_sleeping'])
  // the block the jaws come out of is in the ground
  else if (name === 'evoker_fangs') delete bone(model, 'base').cubes
  else if (name === 'parrot') fixParrot(model)
  // the mane sits in front of the body, not inside it
  else if (name === 'wolf') setOrigin(model, 'upperBody', [-4, 12, -1])
  // the file has them facing backwards
  else if (/nautilus$/.test(name)) {
    const root = bone(model, 'nautilus')
    if (root) Object.assign(root, { pivot: [0, 0, 2.25], rotation: [0, 180, 0] })
  } else if (/minecart$/.test(name)) move(model, model.bones.map((b) => b.name), [0, -18, 0])
  else if (name === 'phantom') move(model, model.bones.map((b) => b.name), [0, -20, 0])
  else if (/squid$/.test(name)) move(model, model.bones.map((b) => b.name), [0, 8, 0])
}

function build (dist) {
  fetch()
  const models = geometries()
  const defs = clients()
  const animations = poses()
  const out = {}
  fs.mkdirSync(path.join(dist, 'mobs'), { recursive: true })
  const mcData = require('minecraft-data')(require('../../../config.json').version)
  // one shape: its bones with the fixed poses of the definition
  const shape = (def, geometry, name, baby) => {
    // a body that is longer than tall in the file lies flat already (most babies')
    const upright = (bone) => !baby || bone.cubes?.[0]?.size[1] > bone.cubes?.[0]?.size[2]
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
        bind_pose_rotation: TILT[name]?.includes(b.name) && upright(b) ? [90, 0, 0] : b.bind_pose_rotation,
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
    for (const form of ['baby', 'sheared', 'saddle', 'mid', 'large', 'typeB']) {
      const other = def.geometry[form] && models[def.geometry[form]]
      if (other) forms[form] = shape(def, other, name, form === 'baby')
    }
    out[name] = { texture: texture(main), textures, scale: SCALE[name] || 1, ...shape(def, geometry, name), forms }
  }
  const outerSlime = models['geometry.slime.armor']
  for (const [name, model] of Object.entries(out)) {
    fixModel(name, model, outerSlime)
    if (name === 'nautilus' && model.forms.baby) Object.assign(bone(model.forms.baby, 'nautilus_baby') ?? {}, { rotation: [0, 180, 0] })
  }
  // the armadillo curls up and unrolls: its animations, the grown one's and the baby's
  if (out.armadillo) {
    const clips = (prefix) => Object.fromEntries(['roll_up', 'unroll'].map((clip) => [clip, animations[`animation.armadillo.${prefix}${clip}`]]))
    out.armadillo.roll = clips('')
    if (out.armadillo.forms.baby) out.armadillo.forms.baby.roll = clips('baby_')
  }
  if (out.sheep) {
    sheepColors(dist, out.sheep)
    sheepColors(dist, out.sheep, 'baby_')
  }
  fs.writeFileSync(path.join(dist, 'mobs.json'), JSON.stringify(out))
  console.log(`${Object.keys(out).length} mob models generated`)
}

module.exports = build
