// What can be checked without a server: node mods/test/made-up-mod.js
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')

// a server folder with one made up mod: a block with two states, a liquid, an item, a recipe
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-'))
fs.mkdirSync(path.join(folder, 'mods'))
const block = (id, name, min, properties, shapes, shapeOf, more) => ({ id, name, label: name, min, max: min + shapeOf.length - 1, default: min, hardness: 2, resistance: 2, light: 0, dampening: 0, occludes: false, item: 1506, properties, shapes, shapeOf, entity: false, climbable: false, fluid: false, replaceable: false, ...more })
const data = {
  format: 2,
  states: 29878,
  blocks: [
    block(1168, 'demo:machine', 29873, [{ name: 'lit', type: 'bool', values: ['true', 'false'] }], [[[0, 0, 0, 1, 0.5, 1]], []], [0, 1], { entity: true }),
    block(1169, 'demo:goo', 29875, [], [[]], [0], { fluid: true, replaceable: true }),
    block(1170, 'demo:brick', 29876, [], [[[0, 0, 0, 1, 1, 1]]], [0], { harvest: [934] }),
    block(1171, 'demo:rope', 29877, [], [[]], [0], { climbable: true })
  ],
  items: [{ id: 1506, name: 'demo:machine', label: 'Machine', stack: 16 }],
  entities: [],
  recipes: [{ width: 2, result: 1506, count: 1, cells: [[1, 2], [], [1, 2], [3]] }],
  language: { 'container.demo.machine': 'Machine' },
  ids: { 'minecraft:data_component_type': { 'demo:charge': 110 }, 'minecraft:menu': { 'demo:machine': 25 } }
}
fs.writeFileSync(path.join(folder, 'mod-data.json'), JSON.stringify(data))
// how the game draws it, and what no honest file would say
const corner = (x, y, z, u, v) => [x, y, z, u, v]
const front = [corner(1, 1, 0, 0, 0), corner(1, 0, 0, 0, 1), corner(0, 0, 0, 1, 1), corner(0, 1, 0, 1, 0)].flat()
const side = { n: [0, 0, -1], v: [[2, 0, 0, 0.5, 0], [0, 0, 0, 0.25, 0], [0, 4, 0, 0.25, 0.5], [2, 4, 0, 0.5, 0.5]] }
const bone = (at, cubes, parts, more) => ({ at: [...at, 0, 0, 0], cubes, parts, ...more })
fs.writeFileSync(path.join(folder, 'mod-looks.json'), JSON.stringify({
  format: 1,
  blocks: { 'demo:machine': { states: [0, -1], drawn: [-1, 1] }, 'demo:bad': { states: [2, 3, 4, 9] } },
  items: { 'demo:machine': { display: { gui: [30, 225, 0, 0, 0, 0, 1, 1, 1] }, shape: 0 } },
  mobs: { 'demo:crab': { texture: 'demo:entity/crab', scale: 2, root: bone([0, 0, 0], [], { rightLeg: bone([1, 20, 0], [[side]], {}), arms: bone([0, 0, 0], [[side]], {}, { hidden: true }) }) } },
  shapes: [[{ t: 'demo:block/x', c: front, cull: 'north' }], [{ t: 'demo:entity/x', c: front, color: 0xff0000 }],
    [{ t: 'demo:../../etc/x', c: front }], [{ t: 'demo:block/x', c: front.slice(1) }], [{ t: 'demo:block/x', c: front.with(0, 1e9) }]]
}))
process.on('exit', () => fs.rmSync(folder, { recursive: true }))

const mods = require('..')
assert.equal(mods.install('26.1'), null, 'no folder, no mods')
assert.equal(mods.installed, null)
fs.writeFileSync(path.join(folder, 'mod-data.json'), JSON.stringify({ ...data, format: 1 }))
assert.throws(() => mods.install('26.1', { folder }), /format 1, this code reads 2: build the companion/)
fs.writeFileSync(path.join(folder, 'mod-data.json'), JSON.stringify(data))
assert(mods.install('26.1', { folder }))
mods.install('26.1', { folder }) // twice does no harm
assert.throws(() => mods.install('26.1', { folder: os.tmpdir() }), /already/)
assert.equal(mods.adapterOf('demo:machine'), undefined)
mods.registerAdapter('demo', { machine: { entries: () => [{ label: 'Start' }] } })
assert.equal(mods.adapterOf('demo:machine').entries()[0].label, 'Start')
assert(mods.adapterOf('waystones:waystone_selection'))
const registry = require('prismarine-registry')('26.1')
const Block = require('prismarine-block')(registry)
assert.equal(registry.blocksArray.filter((b) => b.mod).length, 4)
assert.deepEqual(Block.fromStateId(29873, 0).getProperties(), { lit: true })
assert.deepEqual(Block.fromStateId(29874, 0).shapes, [])
assert.equal(Block.fromStateId(29873, 0).shapes[0][4], 0.5)
assert.equal(registry.recipes[1506].length, 2, 'one recipe for each item of the tag')
assert.deepEqual(registry.recipes[1506][1].inShape, [[2, null], [2, 3]])

// the pathfinder: never through a machine, never into a strange liquid
const { table, F } = require('../../pathfinder/world/blocks')
const t = table('26.1')
assert(t.flags(29873) & F.NOBREAK && t.flags(29873) & F.NOPLACE && t.flags(29873) & F.SOLID)
assert(t.flags(29875) & F.LAVA)
assert(t.flags(29876) & F.FULL && !(t.flags(29876) & F.NOBREAK))
assert(t.flags(29877) & F.CLIMB)

// an item with data of a mod between two others: the ones after it are still read
const { createSerializer, createDeserializer } = require('minecraft-protocol')
const slot = (itemId, components = []) => ({ itemCount: 1, itemId, addedComponentCount: components.length, removedComponentCount: 0, components, removeComponents: [] })
const packet = { name: 'window_items', params: { windowId: 1, stateId: 1, items: [slot(5), slot(1506, [{ type: 'demo:charge', data: Buffer.from([1, 2, 3]) }]), slot(7)], carriedItem: { itemCount: 0 } } }
const bytes = createSerializer({ state: 'play', isServer: true, version: '26.1' }).createPacketBuffer(packet)
const read = createDeserializer({ state: 'play', isServer: false, version: '26.1' }).parsePacketBuffer(bytes).data.params
assert.equal(read.items[2].itemId, 7)
assert.deepEqual([...read.items[1].components[0].data], [1, 2, 3])

// Fabric's list of ids: runs of numbers, grouped by owner
const { readRegistries, compare } = require('../connection/fabric')
const { string, varint, reader, uuid } = require('../connection/packet-buffer')
const list = Buffer.concat([varint(1), string(''), varint(1), string('block'), Buffer.from([0]), varint(2),
  string(''), varint(1), varint(0), varint(2), string('air'), string('stone'),
  string('demo'), varint(1), varint(1167), varint(4), ...['machine', 'goo', 'brick', 'rope'].map(string)])
const ids = readRegistries(list).get('minecraft:block')
assert.equal(ids.get('demo:machine') - ids.get('minecraft:stone'), 1167)
assert.match(compare(new Map([['minecraft:block', new Map()]]), data), /demo:machine/)
assert.equal(reader(uuid('ea0a3124-23d5-4258-a028-e640bc8afef8')).uuid(), 'ea0a3124-23d5-4258-a028-e640bc8afef8')
assert.equal(reader(varint(300)).varint(), 300)

// a window nobody wrote an adapter for
const { guess } = require('../describe')
assert.deepEqual(guess({ burnTime: 40, stacks: [{}, { item: 'x' }], targets: [{ info: { name: 'Home' } }], owner: { name: 'Bot' } }),
  [{ label: 'Burn time', detail: '40', inner: true, key: 'burnTime' }, { label: 'Home' }, { label: 'Name', detail: 'Bot', inner: true, key: 'owner.name' }])

// the viewer: another server's numbers become the ones of the pictures, in all three kinds of sections
let known = { 'demo:brick': [30000, 1], 'demo:machine': [30001, 2] }
const { translator, registryFor, UNKNOWN } = require('../../web-viewer/server/mod-states')
const layout = { first: 29873, size: 33000, blocks: { 'demo:machine': [29900, 2], 'demo:brick': [29950, 1], 'demo:new': [29960, 1] } }
const states = translator(layout, known)
assert.deepEqual([5, 29900, 29901, 29950, 29960].map(states.of), [5, 30001, 30002, 30000, UNKNOWN])
assert.deepEqual(states.missing, ['demo:new'])
assert.deepEqual(states.list([-1, 5, 29900, 29900]), [-1, 5, 29900, 30001], 'only the state of a change')
assert.deepEqual(states.info({ state: 29950, meta: { carry: 29960, baby: true } }), { state: 30000, meta: { carry: UNKNOWN, baby: true } })
const Chunk = require('prismarine-chunk')(registryFor('26.1', layout))
const column = new Chunk({ minY: 0, worldHeight: 48 })
for (let i = 0; i < 4096; i++) {
  const at = { x: i & 15, z: (i >> 4) & 15 }
  column.setBlockStateId({ ...at, y: i >> 8 }, i % 300 ? i * 7 % 29000 : 29901) // too many for a palette
  column.setBlockStateId({ ...at, y: 16 + (i >> 8) }, i % 2 ? 29950 : 1)
}
for (let i = 0; i < 4096; i++) column.setBlockStateId({ x: i & 15, z: (i >> 4) & 15, y: 32 + (i >> 8) }, 29960) // one state for all
assert.equal(translator(undefined, known), null)

// as the pages get it, before and after other pictures were built
const World = require('../../web-viewer/server/world')
const world = new World(() => known)
world.reset({ dimension: 'overworld', minY: 0, height: 48, version: '26.1', mods: layout })
const load = (x) => world.load({ t: 'chunk', x, z: 0, masks: [[], [], [], []], sky: 0 }, [column.dump()])
load(0)
load(1)
world.unload(1, 0)
function sent (key) { // the state at the lowest corner and next to it, per section
  const data = zlib.inflateSync(world.pack(world.columns.get(key)).subarray(16))
  const found = []
  let at = 0
  for (let n = 0; n < 3; n++) {
    assert.equal(data[at], 1)
    const size = data.readUInt16LE(at + 1)
    at += 3
    const state = (i) => size === 0xffff ? data.readUInt16LE(at + i * 2) : data.readUInt16LE(at + (size === 1 ? 0 : data[at + size * 2 + i]) * 2)
    found.push([state(0), state(1)])
    at += size === 0xffff ? 8192 : size * 2 + (size === 1 ? 0 : 4096)
    at += (data[at] ? 4097 : 2) + 64
  }
  return found
}
assert.deepEqual(sent('0,0'), [[30002, 7], [1, 30000], [UNKNOWN, UNKNOWN]])
const { revision } = world.columns.get('0,0')
known = { 'demo:new': [29873, 1], 'demo:brick': [29874, 1], 'demo:machine': [29875, 2] }
world.renumber()
assert.deepEqual(sent('0,0'), [[29876, 7], [1, 29874], [29873, 29873]])
assert(world.columns.get('0,0').revision > revision, 'sent again')
assert(!world.columns.has('1,0'), 'only kept packed: its numbers are lost')
assert.equal(world.stateAt(0, 0, 0), 29901, "kept in the server's own numbers")

// part of a large picture, moved to the corner of a layer
const { createCanvas } = require('canvas')
const { part, cut } = require('../../web-viewer/build/sources/mod-files')
const sheet = createCanvas(64, 32)
sheet.getContext('2d').fillRect(16, 8, 14, 4)
const found = part(sheet, 'demo:block/x', [[4, 4], [4, 6], [7.5, 6], [7.5, 4]])
assert.deepEqual(found.rect, [16, 8, 14, 4])
assert.deepEqual(found.uvs[2], [14, 4])
assert(cut(sheet, found.rect).getContext('2d').getImageData(0, 0, 16, 16).data.every((v, i) => i % 4 !== 3 || v === 255))
assert.equal(part(sheet, 'stone', [[0, 0], [1, 1]]), null, "the game's own pictures stay as they were")

// the looks the game told
const looks = require('../../web-viewer/build/sources/mod-looks')
assert.equal(looks.block('demo:brick', 0), null, 'its files say it')
assert.deepEqual(looks.block('demo:machine', 0).drawn, [])
const [face] = looks.block('demo:machine', 0).faces
assert.deepEqual([face.texture, face.cull, face.points[0], face.uvs[2]], ['demo:block/x', 2, [16, 16, 0], [16, 16]])
assert.deepEqual(looks.block('demo:machine', 1).faces, [])
assert.equal(looks.block('demo:machine', 1).drawn[0].color, 0xff0000)
for (const n of [0, 1, 2, 3]) assert.throws(() => looks.block('demo:bad', n), /bad/)
assert.equal(looks.item('demo:machine').faces.length, 1)
assert.equal(looks.item('demo:rope'), null)
const { shapeOf, limb } = require('../../web-viewer/build/steps/mod-mobs')
const crab = shapeOf(looks.mob('demo:crab').root, [64, 32])
assert.deepEqual(crab.bones.map((b) => b.name), ['root', 'rightleg'], 'nothing hidden')
assert.deepEqual(crab.bones[1].cubes[0], { origin: [1, 0, 0], size: [2, 4, 0], uv: { north: { uv: [16, 0], uv_size: [16, 16] } } })
assert.deepEqual(['legFrontRight', 'left_arm', 'head', 'shell'].map(limb), ['leg2', 'leftarm', 'head', null])

// where the slots are in the picture of a window
const { framesOf } = require('../../web-viewer/build/sources/mod-files')
const panel = createCanvas(176, 166)
const pen = panel.getContext('2d')
const box = (color, ...at) => { pen.fillStyle = color; pen.fillRect(...at) }
const frameAt = (x, y) => { box('#373737', x - 1, y - 1, 17, 17); box('#ffffff', x, y, 17, 17); box('#8b8b8b', x, y, 16, 16) }
box('#c6c6c6', 0, 0, 176, 166)
for (let i = 0; i < 36; i++) frameAt(8 + i % 9 * 18, i < 27 ? 84 + Math.floor(i / 9) * 18 : 142)
frameAt(80, 30)
assert.deepEqual(framesOf(panel), { own: [8, 84], free: [[80, 30]] })

// recipes: which can be made with what is there
const { index, choose, fuelFor } = require('../making/make')
const { match, Unsure } = require('../making/slots')
const one = (...items) => ({ items })
const made = (type, ingredients, more) => ({ id: 'demo:x', type, ingredients, results: [{ item: 9, count: 1 }], read: 'full', ...more })
const all = index({ recipes: [made('a', [one(1)]), made('b', [one(2)]), made('b', [], { read: 'no' })], fuels: { 7: 1600 } })
assert.deepEqual([all.byResult.get(9).length, all.byType.get('b').length], [2, 2], 'what cannot be read is known, but not used')
assert.deepEqual(choose(made('a', [one(1, 2), one(1)]), { 1: 1, 2: 1 }).items, [2, 1], 'the one without a choice first')
assert.deepEqual(choose(made('a', [{ items: [1], count: 3 }]), { 1: 5 }, 2).missing, [{ items: [1], count: 3 }])
assert.deepEqual(fuelFor({ 7: 1600, 8: 300 }, { 7: 1, 8: 10 }, 200, () => 64), { id: 8, count: 2, burns: 300 })
assert.equal(fuelFor({ 8: 100 }, { 8: 1 }, 200, () => 64), null)

// and which slot is for what: [x, y, what it takes]
const win = (...slots) => ({ slots: slots.map(([x, y]) => ({ x, y })), takes: slots.map(([, , t]) => ({ limit: 64, ...t })) })
const only = (...ids) => ({ only: ids })
const any = { not: [] }
const slotsOf = (window, recipe, more) => { const m = match(window, { recipe, type: [recipe], ...more }); return m.inputs.map((s) => s.index) }
const fuels = { 7: 1600, 8: 300 }
const smelt = made('a', [one(1)])
const furnace = match(win([56, 17, any], [56, 53, only(7, 8)], [116, 35, only()]), { recipe: smelt, type: [smelt], fuels })
assert.deepEqual([furnace.inputs[0].index, furnace.fuel.index, furnace.results[0].index], [0, 1, 2])
const three = made('a', [one(1), one(2), one(3)])
assert.deepEqual(slotsOf(win([0, 0, only(3)], [18, 0, only(1)], [36, 0, only(2)]), three), [1, 2, 0], 'each has its own')
const two = made('a', [one(1), one(2)])
const pot = win([0, 0, any], [18, 0, any], [80, 50, any], [120, 50, only()])
assert.deepEqual(slotsOf(pot, two), [0, 1], 'the ones side by side')
assert.throws(() => slotsOf(win([0, 0, any], [40, 0, any], [80, 50, any]), two), Unsure)
assert.deepEqual(slotsOf(win([0, 0, any], [40, 0, any], [80, 50, any]), two, { meaning: { slots: { 0: { role: 'input' }, 2: { role: 'input' } } } }), [0, 2])
assert.throws(() => slotsOf(pot, two, { meaning: { slots: { 2: { role: 'input' } } } }), /do not agree/)
assert.deepEqual(slotsOf(win([0, 0, only(1)], [18, 0, only(1)], [36, 0, only(1)]), smelt), [0], 'the same three times')
assert.throws(() => slotsOf(win([0, 0, only(5)]), smelt), Unsure)
assert.throws(() => slotsOf({ slots: [] }, smelt), /does not say/)
// one takes all, one only the second: a single way, although the other recipe has one ingredient less
const cell = made('a', [one(1), one(2)])
assert.deepEqual(slotsOf(win([0, 0, any], [0, 18, only(2)]), cell, { type: [cell, smelt] }), [0, 1])
// a pattern keeps its gaps
const nine = win(...[0, 18, 36].flatMap((y) => [0, 18, 36].map((x) => [x, y, any])), [90, 18, only()])
const full = made('a', Array(9).fill(one(1)))
const bucket = made('a', Array(3).fill(one(1)), { pattern: { width: 3, cells: [0, 2, 4] } })
assert.deepEqual(slotsOf(nine, bucket, { type: [full, bucket] }), [0, 2, 4])
const small = made('a', Array(4).fill(one(1)), { pattern: { width: 2, cells: [0, 1, 2, 3] } })
assert.deepEqual(slotsOf(nine, small, { type: [full, small] }), [0, 1, 3, 4])
assert.throws(() => slotsOf(nine, { ...bucket, pattern: { cells: [0, 2, 4] } }, { type: [full] }), /how wide/)
assert.throws(() => slotsOf(win([0, 0, any], [18, 0, any], [36, 0, any]), small, { type: [small] }), Unsure)
console.log('ok')
