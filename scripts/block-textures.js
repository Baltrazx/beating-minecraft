// What prismarine-viewer leaves blank: blocks drawn by the game as "block entities" (beds, chests,
// signs, heads) have no model, and many items (slabs, stairs, wood) have no picture of their own.
// Writes patched block models and a list of stand-in item icons into dist.
const fs = require('fs')
const path = require('path')

const COLORS = /^(white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_/
const WOODS = /^(oak|spruce|birch|jungle|acacia|cherry|dark_oak|pale_oak|mangrove|bamboo|crimson|warped)_/
const HEADS = { skeleton: 'skeleton/skeleton', wither_skeleton: 'skeleton/wither_skeleton', zombie: 'zombie/zombie', creeper: 'creeper/creeper', player: 'zombie/zombie', piglin: 'piglin/piglin', dragon: 'enderdragon/dragon' }
const color = (name) => name.match(COLORS)?.[1]
const wood = (name) => name.match(WOODS)?.[1]

module.exports = (dist, viewer, version = '26.1') => {
  const textures = path.join(viewer, 'public', 'textures', version)
  const exists = (t) => fs.existsSync(path.join(textures, `${t}.png`))
  const states = JSON.parse(fs.readFileSync(path.join(viewer, 'public', 'blocksStates', `${version}.json`)))
  const model = (name) => [].concat(Object.values(states[name]?.variants || {})[0] || [])[0]?.model

  // a box, textured like the full block `like`
  const box = (like, ...boxes) => {
    const full = model(like)
    return { variants: { '': { model: { textures: full.textures, ao: false, elements: boxes.map(([from, to]) => ({ from, to, faces: Object.fromEntries(Object.entries(full.elements[0].faces).map(([side, face]) => [side, { ...face, cullface: undefined }])) })) } } } }
  }
  const standIn = (name) => {
    if (/_bed$/.test(name)) return box(`${color(name)}_wool`, [[0, 3, 0], [16, 9, 16]])
    if (/chest$/.test(name)) {
      const like = name === 'ender_chest' ? 'obsidian' : /copper/.test(name) ? 'copper_block' : 'oak_planks'
      return box(like, [[1, 0, 1], [15, 14, 15]])
    }
    if (/shulker_box$/.test(name)) return box(color(name) ? `${color(name)}_concrete` : 'purpur_block', [[0, 0, 0], [16, 16, 16]])
    if (/sign$/.test(name)) {
      const planks = `${wood(name)}_planks`
      return /wall|hanging/.test(name) ? box(planks, [[1, 5, 7], [15, 13, 9]]) : box(planks, [[1, 8, 7], [15, 16, 9]], [[7, 0, 7], [9, 8, 9]])
    }
    if (/banner$/.test(name)) return box(`${color(name)}_wool`, [[2, 0, 7], [14, 16, 9]])
    if (/(head|skull)$/.test(name)) return box(/skeleton/.test(name) ? 'bone_block' : /creeper|zombie/.test(name) ? 'green_wool' : 'brown_wool', [[4, 0, 4], [12, 8, 12]])
    if (name === 'decorated_pot') return box('terracotta', [[2, 0, 2], [14, 16, 14]])
    if (/copper_golem_statue$/.test(name)) return box('copper_block', [[4, 0, 4], [12, 14, 12]])
    if (name === 'end_portal') return box('black_concrete', [[0, 0, 0], [16, 12, 16]])
    return null
  }
  let blocks = 0
  for (const name of Object.keys(states)) {
    if (model(name)?.elements.length) continue
    const replacement = standIn(name)
    if (!replacement) continue
    states[name] = replacement
    blocks++
  }
  fs.mkdirSync(path.join(dist, 'blocksStates'), { recursive: true })
  fs.writeFileSync(path.join(dist, 'blocksStates', `${version}.json`), JSON.stringify(states))

  const fallback = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(textures, 'items_textures.json')))
    .map((i) => [i.name, i.texture?.replace('minecraft:', '').replace(/^block\//, 'blocks/').replace(/^item\//, 'items/')]))
  const special = { compass: 'items/compass_00', recovery_compass: 'items/recovery_compass_00', clock: 'items/clock_00', crossbow: 'items/crossbow_standby', tipped_arrow: 'items/tipped_arrow_base', enchanted_golden_apple: 'items/golden_apple', debug_stick: 'items/stick' }
  const icons = {}
  const missing = []
  for (const { name } of require('minecraft-data')(version).itemsArray) {
    if (name === 'air' || name === 'shield' || exists(`items/${name}`)) continue
    const head = name.match(/^(.*)_(head|skull)$/)?.[1]
    if (/_bed$/.test(name)) icons[name] = { shape: 'bed', texture: `entity/bed/${color(name)}` }
    else if (/chest$/.test(name)) {
      const skin = name === 'ender_chest' ? 'ender' : name === 'trapped_chest' ? 'trapped' : /copper/.test(name) ? `copper${name.match(/exposed|weathered|oxidized/) ? `_${name.match(/exposed|weathered|oxidized/)[0]}` : ''}` : 'normal'
      icons[name] = { shape: 'chest', texture: `entity/chest/${skin}` }
    } else if (head && HEADS[head] && exists(`entity/${HEADS[head]}`)) icons[name] = { shape: 'head', texture: `entity/${HEADS[head]}` }
    else if (special[name]) icons[name] = { shape: 'flat', texture: special[name] }
    else if (['', '_front', '_side', '_top'].some((s) => exists(`blocks/${name}${s}`))) continue
    else {
      let texture = fallback[name]
      if (/banner$/.test(name)) texture = `blocks/${color(name)}_wool`
      if (/copper_golem_statue$/.test(name)) texture = 'blocks/copper_block'
      if (!texture || !exists(texture)) { missing.push(name); continue }
      const shape = /_slab$|_carpet$|pressure_plate$/.test(name) ? 'slab' : /_button$/.test(name) ? 'button' : texture.startsWith('items/') ? 'flat' : /fence|wall$|_door$|bars$|chain$|lantern$|rod$/.test(name) ? 'post' : 'cube'
      icons[name] = { shape, texture }
    }
  }
  fs.writeFileSync(path.join(dist, 'icons.json'), JSON.stringify(icons))
  console.log(`${blocks} block models and ${Object.keys(icons).length} item icons filled in${missing.length ? `, still without icon: ${missing.join(' ')}` : ''}`)
}
