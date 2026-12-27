// Fails if any block of the version, or any of its states, is not classified:
//   node pathfinder/test/blocks.js [version]
const assert = require('assert')
const { F, table } = require('../world/blocks')
const { KINDS, BROAD, kindsOf } = require('../world/block-kinds')

const version = process.argv[2] || '26.1'
const blocks = table(version)
const { registry } = blocks
const Block = require('prismarine-block')(registry)
const problems = []
const used = new Set()
let states = 0

for (const data of registry.blocksArray) {
  const kinds = kindsOf(data.name)
  if (kinds.length !== 1) {
    problems.push(`${data.name}: ${kinds.length ? `claimed by ${kinds.join(' and ')}` : 'no kind'}`)
    continue
  }
  used.add(kinds[0])
  const kind = KINDS[kinds[0]]
  for (let state = data.minStateId; state <= data.maxStateId; state++) {
    states++
    const shapes = Block.fromStateId(state, 0).shapes
    const f = blocks.flags(state)
    const wrong = (what) => problems.push(`${data.name} state ${state} (${kinds[0]}): ${what}`)
    // what a kind promises about the shape has to hold for every state
    if (kind.full && !(f & F.FULL)) wrong('is not a whole cube')
    if (BROAD.has(kinds[0]) && !kind.full) wrong('broad kinds are for cubes only')
    if (kind.empty && shapes.length && kinds[0] !== 'plants') wrong('has a body')
    // nothing but cubes may be taken for one
    if (f & F.FULL && !kind.hollow) assert.strictEqual(shapes[0].join(), '0,0,0,1,1,1')
    // a body without a kind of behaviour for it: plants with a body would be walked through
    if (kinds[0] === 'plants' && blocks.top(state) > 0.2) wrong('a plant with a body')
    for (const value of [blocks.top(state), blocks.bottom(state), blocks.speed(state)]) {
      if (!Number.isFinite(value)) wrong('no number')
    }
    if (f & F.OPENABLE) {
      const flipped = Block.fromStateId(blocks.other(state), 0)
      if (flipped.name !== data.name || flipped.getProperties().open === Block.fromStateId(state, 0).getProperties().open) wrong('cannot find the opened state')
    }
  }
}
for (const kind of Object.keys(KINDS)) if (!used.has(kind)) problems.push(`kind ${kind} matches no block`)

// some facts that walking rests on
const state = (name, props = {}) => {
  const data = registry.blocksByName[name]
  for (let s = data.minStateId; s <= data.maxStateId; s++) {
    const have = Block.fromStateId(s, 0).getProperties()
    if (Object.entries(props).every(([k, v]) => String(have[k]) === String(v))) return s
  }
  throw new Error(`no state ${name} ${JSON.stringify(props)}`)
}
const top = (name, props) => blocks.top(state(name, props))
const has = (name, flag, props) => (blocks.flags(state(name, props)) & flag) !== 0
assert.strictEqual(top('oak_slab', { type: 'bottom' }), 0.5)
assert.strictEqual(top('oak_slab', { type: 'top' }), 1)
assert.strictEqual(blocks.bottom(state('oak_slab', { type: 'top' })), 0.5)
assert.strictEqual(top('oak_fence'), 1.5)
assert.strictEqual(top('cobblestone_wall'), 1.5)
assert.strictEqual(top('red_bed'), 0.5625)
assert.strictEqual(top('white_carpet'), 0.0625)
assert.strictEqual(top('snow', { layers: 1 }), 0)
assert.strictEqual(top('snow', { layers: 5 }), 0.5)
assert.strictEqual(top('farmland'), 0.9375)
assert.strictEqual(top('soul_sand'), 0.875)
assert.strictEqual(top('chest'), 0.875)
assert(has('chest', F.NOBREAK) && has('red_bed', F.NOBREAK) && has('spawner', F.NOBREAK) && has('bedrock', F.NOBREAK))
assert(has('magma_block', F.HOT) && has('cactus', F.HARM) && has('lava', F.LAVA) && has('powder_snow', F.HARM))
assert(has('oak_slab', F.WATER, { type: 'bottom', waterlogged: true }) === false)
assert(has('ladder', F.CLIMB) && has('vine', F.CLIMB))
// a closed door stands at one side: crossing there is barred, the middle is free
const door = state('oak_door', { facing: 'east', half: 'lower', open: false, hinge: 'left' })
assert(!(blocks.flags(door) & F.SOLID) && blocks.flags(door) & F.SIDES && blocks.side(door, 0) === 1 && blocks.side(door, 1) === 0)
// a stair is low on one side and whole on the other: walked up without a jump
const stair = state('oak_stairs', { facing: 'east', half: 'bottom', shape: 'straight' })
assert.strictEqual(blocks.side(stair, 1), 1)
assert.strictEqual(blocks.top(stair), 1)

if (problems.length) {
  console.log(problems.slice(0, 80).join('\n'))
  console.log(`${problems.length} problems`)
  process.exit(1)
}
console.log(`ok: ${registry.blocksArray.length} blocks, ${states} states, ${used.size} kinds`)
