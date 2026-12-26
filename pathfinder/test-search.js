// Offline checks of the search on small hand-built worlds: node pathfinder/test-search.js
const assert = require('assert')
const { Grid } = require('./grid')
const { table } = require('./blocks')
const { search } = require('./search')
const { GoalBlock } = require('./goals')

const blocks = table('26.1')
const registry = blocks.registry
const Block = require('prismarine-block')(registry)
const state = (name, props) => props
  ? Block.fromProperties(registry.blocksByName[name].id, props, 0).stateId
  : registry.blocksByName[name].defaultState

// a stone floor at y=-1 with walls of bedrock along z=-2 and z=2
function world (put) {
  const grid = new Grid()
  const column = (cx, cz) => {
    const sections = [0, new Uint16Array(4096), new Uint16Array(4096), 0]
    grid.setColumn(cx, cz, { minY: -32, sections })
  }
  for (let cx = -2; cx <= 2; cx++) for (let cz = -1; cz <= 0; cz++) column(cx, cz)
  const set = (x, y, z, id) => {
    const c = grid.column(x >> 4, z >> 4)
    c.sections[(y + 32) >> 4][(((y + 32) & 15) << 8) | ((z & 15) << 4) | (x & 15)] = id
  }
  for (let x = -8; x <= 24; x++) {
    for (let z = -2; z <= 2; z++) set(x, -1, z, state('bedrock'))
    for (const z of [-2, 2]) for (let y = 0; y < 8; y++) set(x, y, z, state('bedrock'))
  }
  for (let y = 0; y < 8; y++) for (let z = -2; z <= 2; z++) { set(-8, y, z, state('bedrock')); set(24, y, z, state('bedrock')) }
  put(set)
  return grid
}

function find (put, goal = [10, 0, 0], rules = {}) {
  const grid = world(put)
  return search(grid, blocks, {
    start: { x: 0, y: 0, z: 0, H: 0 },
    goal: new GoalBlock(...goal),
    rules: { canDig: false, maxDropDown: 3, budgetMs: 3000, ...rules }
  })
}
const across = (set, x, id, y = 0) => { for (let z = -1; z <= 1; z++) set(x, y, z, id) }
const tall = (set, x, id) => { for (let y = 0; y < 8; y++) across(set, x, id, y) }
const opened = (r) => r.steps.flatMap((s) => (s.open ?? []).map((o) => ({ cell: o.slice(0, 3).join(), at: s.x })))

const tests = {
  'a door is opened on the way in, from either side' () {
    for (const facing of ['east', 'west']) {
      const r = find((set) => {
        tall(set, 5, state('bedrock'))
        set(5, 0, 0, state('oak_door', { facing, half: 'lower', hinge: 'left', open: false }))
        set(5, 1, 0, state('oak_door', { facing, half: 'upper', hinge: 'left', open: false }))
      })
      assert.strictEqual(r.status, 'success', facing)
      // on the west side of the cell it has to open before stepping in, on the east side before leaving
      assert.strictEqual(opened(r)[0].at, facing === 'east' ? 5 : 6, facing)
    }
  },
  'a pane through the middle of a cell blocks it' () {
    for (const props of [{ north: true, south: true }, { east: true, west: true }]) {
      assert.strictEqual(find((set) => { for (let y = 0; y < 8; y++) across(set, 5, state('glass_pane', props), y) }).status, 'noPath')
    }
  },
  'a fence cannot be stepped over, a slab in front of it helps' () {
    const fence = state('oak_fence', { north: true, south: true })
    assert.strictEqual(find((set) => across(set, 5, fence)).status, 'noPath')
    assert.strictEqual(find((set) => { across(set, 5, fence); set(4, 0, 1, state('stone_slab')) }).status, 'success')
  },
  'slabs and stairs are walked without jumping' () {
    const r = find((set) => {
      across(set, 4, state('stone_slab'))
      across(set, 5, state('stone'))
      across(set, 6, state('stone_slab'))
    })
    assert.strictEqual(r.status, 'success')
    assert(r.steps.every((s) => !s.jump))
  },
  'a tunnel is dug where digging is allowed' () {
    const wall = (set) => { for (let x = 4; x <= 7; x++) tall(set, x, state('stone')) }
    assert.strictEqual(find(wall).status, 'noPath')
    const r = find(wall, [10, 0, 0], { canDig: true })
    assert.strictEqual(r.status, 'success')
    assert.strictEqual(r.steps.flatMap((s) => s.breaks ?? []).length, 8)
  },
  'a column of scaffolding is climbed, and one is set up where there is none' () {
    const ledge = (set) => { for (let y = 0; y < 3; y++) { across(set, 6, state('bedrock'), y); across(set, 7, state('bedrock'), y) } }
    const up = find((set) => { ledge(set); for (let y = 0; y < 3; y++) set(5, y, 0, state('scaffolding')) }, [7, 3, 0])
    assert.strictEqual(up.status, 'success')
    assert(up.steps.some((s) => s.move === 'climb') && !up.steps.some((s) => s.place), JSON.stringify(up.steps.map((s) => s.move)))
    const built = find(ledge, [7, 3, 0], { frames: 8 })
    assert.strictEqual(built.status, 'success')
    assert(built.steps.filter((s) => s.move === 'stack').length >= 2, JSON.stringify(built.steps.map((s) => s.move))) // the last block up is jumped
    assert.strictEqual(find(ledge, [7, 3, 0]).status, 'noPath')
  },
  'scaffolding reaches six out from a column and no further' () {
    const gap = (to) => find((set) => {
      for (let y = 0; y < 3; y++) set(0, y, 0, state('scaffolding'))
      for (let x = 0; x <= 24; x++) for (let z = -2; z <= 2; z++) { set(x, -1, z, x >= 1 && x <= to ? 0 : state('bedrock')); if (x >= 1 && x <= to) set(x, -2, z, state('lava')) }
      across(set, to + 1, state('bedrock'), 2)
    }, [to + 1, 3, 0], { frames: 20 })
    const six = gap(6)
    assert.strictEqual(six.status, 'success', six.reason)
    assert.strictEqual(six.steps.filter((s) => s.move === 'reach').length, 6)
    assert.notStrictEqual(gap(8).status, 'success')
  }
}

let failed = 0
for (const [name, test] of Object.entries(tests)) {
  try {
    test()
    console.log(`ok   ${name}`)
  } catch (err) {
    failed++
    console.log(`FAIL ${name}: ${err.message}`)
  }
}
process.exit(failed ? 1 : 0)
