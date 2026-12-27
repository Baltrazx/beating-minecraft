// Lists what the viewer could not show:  node web-viewer/build/check.js
//  - block states without any model, or using the plain white stand-in texture
//  - textures that were not found
//  - block properties that change nothing in the picture
//  - entity types without a model or a drawing of their own
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const assets = path.join(process.env.DIST_DIR || path.join(__dirname, '..', 'dist'), 'assets')
const data = JSON.parse(zlib.inflateSync(fs.readFileSync(path.join(assets, 'blocks.bin'))))
const { version } = require('../../config.json')
const mcData = require('minecraft-data')(version)

// drawn by the game as nothing, or by the fluid code of the mesher
const NO_MODEL = /^(air|cave_air|void_air|barrier|light|structure_void|moving_piston|water|lava|bubble_column)$/
// properties that the game does not show either (or shows only as particles or sound)
const UNSEEN = {
  // powered tripwire, lectern and bell, lit redstone ore, the invisible light block and signal fire
  // smoke differ only in particles, light or sound
  any: ['waterlogged', 'persistent', 'distance'],
  instrument: /note_block/, note: /note_block/, powered: /note_block|_door$|fence_gate|trapdoor|_head$|_skull$|_wall$|^tripwire$|^lectern$|^bell$/,
  stage: /sapling|bamboo$|propagule/, age: /^(cactus|sugar_cane|kelp|twisting_vines|weeping_vines|cave_vines|fire|frosted_ice)$|_vines$|chorus_flower/,
  in_wall: /never/, enabled: /hopper/, disarmed: /tripwire/, triggered: /dispenser|dropper|crafter/, unstable: /tnt/,
  signal_fire: /campfire/, locked: /never/, occupied: /_bed$/, level: /^light$/, shrieking: /shrieker/, can_summon: /shrieker/,
  natural: /./, has_book: /never/, has_record: /jukebox/, conditional: /never/, drag: /bubble/, bloom: /never/, tip: /never/,
  ominous: /never/, snowy: /never/, bottom: /scaffolding/, short: /piston_head/, hanging: /never/, attached: /tripwire$|_hook/, lit: /redstone_ore/,
  power: /pressure_plate|daylight|target|sculk_sensor|lectern|_weighted/, inverted: /never/, hatch: /egg/, berries: /never/, cracked: /decorated_pot/,
  delay: /never/, rotation: /never/, half: /never/, south: /never/
}

const quadsOf = (state) => data.variants[data.states[state]].map((m) => data.models[m][3].join(',')).join('|') + `/${data.models[data.variants[data.states[state]][0]][0]},${data.models[data.variants[data.states[state]][0]][1]}`

const noModel = new Set()
const white = new Set()
const unseen = new Map()
for (const block of mcData.blocksArray) {
  let stride = 1
  const strides = []
  for (let i = block.states.length - 1; i >= 0; i--) {
    strides[i] = stride
    stride *= block.states[i].num_values
  }
  for (let state = block.minStateId; state <= block.maxStateId; state++) {
    const models = data.variants[data.states[state]].map((m) => data.models[m])
    const fence = /_wall$/.test(block.name) // a wall without post or sides does not occur
    if (!NO_MODEL.test(block.name) && !fence && models.some((m) => !m[3].length) && !/pitcher_crop|_stem$/.test(block.name)) noModel.add(block.name)
    if (models.some((m) => m[3].some((q) => data.quads[q][4] === 0))) white.add(block.name)
  }
  block.states.forEach((property, i) => {
    let changes = false
    for (let state = block.minStateId; state <= block.maxStateId && !changes; state++) {
      const value = Math.floor((state - block.minStateId) / strides[i]) % property.num_values
      if (value && quadsOf(state) !== quadsOf(state - value * strides[i])) changes = true
    }
    if (changes || UNSEEN.any.includes(property.name) || UNSEEN[property.name]?.test(block.name)) return
    if (!unseen.has(property.name)) unseen.set(property.name, [])
    unseen.get(property.name).push(block.name)
  })
}

const mobs = JSON.parse(fs.readFileSync(path.join(assets, 'mobs.json')))
const source = fs.readFileSync(path.join(__dirname, '..', 'client', 'entities', 'entities.js'), 'utf8')
// the drawings of entities.js, for everything without a model
const drawn = (name) => /^(item|experience_orb|fishing_bobber|tnt|falling_block|item_frame|glow_item_frame|painting|leash_knot|lightning_bolt)$/.test(name) ||
  /_(boat|raft)$/.test(name) || /^(marker|interaction|area_effect_cloud|block_display|item_display|text_display)$/.test(name) ||
  new RegExp(`\\b${name}: '`).test(source)
const entities = mcData.entitiesArray.map((e) => e.name).filter((name) => !mobs[name] && !drawn(name))
const textures = Object.values(mobs).flatMap((m) => [m.texture, ...Object.values(m.textures)]).filter((t) => !fs.existsSync(path.join(assets, t)))

console.log(`${data.states.length - Object.keys(data.open).length} block states (and ${Object.keys(data.open).length} with an open lid) of ${mcData.blocksArray.length} blocks, ${mcData.entitiesArray.length} entity types`)
console.log('blocks without a model:', [...noModel].join(' ') || 'none')
console.log('blocks with a missing texture:', [...white].join(' ') || 'none')
console.log('properties that change nothing:', unseen.size ? '' : 'none')
for (const [name, blocks] of unseen) console.log(`  ${name}: ${blocks.length > 8 ? `${blocks.slice(0, 8).join(' ')} … (${blocks.length})` : blocks.join(' ')}`)
console.log('entity types without a model:', entities.join(' ') || 'none')
console.log('mob textures missing:', textures.join(' ') || 'none')
if (noModel.size || white.size || entities.length || textures.length) process.exitCode = 1
