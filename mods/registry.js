// Writes the blocks, items, entities and recipes of the mods into a minecraft-data object, in its
// own format. Names of mods keep their namespace ("waystones:warp_plate"), so they never clash
// with the game's own.
const done = new WeakSet()

function extend (mcData, data) {
  if (done.has(mcData)) return
  done.add(mcData)

  const last = mcData.blocksArray.reduce((high, b) => Math.max(high, b.maxStateId), 0)
  for (const b of data.blocks) {
    if (b.min <= last) throw new Error(`${b.name} has state ${b.min}, which is one of the game's own: mod-data.json is not for this version`)
    const shapes = shapesOf(mcData, b)
    const block = {
      id: b.id,
      name: b.name,
      displayName: b.label,
      hardness: b.hardness,
      resistance: b.resistance,
      stackSize: 64,
      diggable: b.hardness >= 0,
      material: b.material ?? 'default',
      transparent: !b.occludes,
      emitLight: b.light,
      filterLight: b.dampening,
      defaultState: b.default,
      minStateId: b.min,
      maxStateId: b.max,
      states: b.properties.map((p) => ({ name: p.name, type: p.type, num_values: p.values.length, ...(p.type !== 'bool' && { values: p.values }) })),
      drops: b.item ? [b.item] : [],
      boundingBox: b.shapes[b.shapeOf[b.default - b.min]].length ? 'block' : 'empty',
      // not in the game's own data: what the pathfinder needs to know about a block nobody listed
      mod: { entity: b.entity, climbable: b.climbable, fluid: b.fluid, replaceable: b.replaceable }
    }
    if (b.harvest) block.harvestTools = Object.fromEntries(b.harvest.map((id) => [id, true]))
    mcData.blocksArray.push(block)
    mcData.blocks[b.id] = mcData.blocksByName[b.name] = block
    for (let s = b.min; s <= b.max; s++) mcData.blocksByStateId[s] = block
    mcData.blockCollisionShapes.blocks[b.name] = shapes
  }
  for (const i of data.items) {
    const item = { id: i.id, name: i.name, displayName: i.label, stackSize: i.stack, ...(i.durability && { maxDurability: i.durability }) }
    mcData.itemsArray.push(item)
    mcData.items[i.id] = mcData.itemsByName[i.name] = item
  }
  for (const e of data.entities) {
    const entity = { id: e.id, internalId: e.id, name: e.name, displayName: e.name, width: e.width, height: e.height, type: e.category === 'monster' ? 'hostile' : 'other', category: 'UNKNOWN', metadataKeys: [] }
    mcData.entitiesArray.push(entity)
    mcData.entities[e.id] = mcData.entitiesByName[e.name] = entity
  }
  addRecipes(mcData, data.recipes)
  Object.assign(mcData.language, data.language)
  // data mods keep on items: the companion writes its length in front, so it is read as bytes
  const { SlotComponentType: types, SlotComponent: component } = mcData.protocol.types
  for (const [name, id] of Object.entries(data.ids['minecraft:data_component_type'] ?? {})) {
    types[1].mappings[id] = name
    component[1].find((f) => f.name === 'data').type[1].fields[name] = ['buffer', { countType: 'varint' }]
  }
}

let nextShape = 1e6
function shapesOf (mcData, b) {
  const ids = b.shapes.map((boxes) => {
    mcData.blockCollisionShapes.shapes[nextShape] = boxes
    return nextShape++
  })
  return ids.length === 1 ? ids[0] : b.shapeOf.map((n) => ids[n])
}

// a cell can take one of several items (a tag); minecraft-data wants a recipe for each way
const WAYS = 24
function addRecipes (mcData, recipes) {
  for (const { width, result, count, cells } of recipes) {
    // the same item in all cells with the same choice, as in the game's own list
    const groups = new Map(cells.filter((c) => c.length).map((c) => [c.join(), c]))
    let ways = [new Map()]
    for (const [key, choices] of groups) {
      ways = ways.flatMap((way) => choices.slice(0, WAYS).map((id) => new Map(way).set(key, id))).slice(0, WAYS)
    }
    const list = mcData.recipes[result] ??= []
    for (const way of ways) {
      const ids = cells.map((c) => way.get(c.join()) ?? null)
      if (!width) list.push({ ingredients: ids, result: { id: result, count } })
      else {
        const rows = []
        for (let i = 0; i < ids.length; i += width) rows.push(ids.slice(i, i + width))
        list.push({ inShape: rows, result: { id: result, count } })
      }
    }
  }
}

module.exports = { extend }
