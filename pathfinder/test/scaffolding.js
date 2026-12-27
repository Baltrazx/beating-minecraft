// Offline checks of the scaffolding physics with the game's own blocks: node pathfinder/test/scaffolding.js
const assert = require('assert')
const { Vec3 } = require('vec3')
const { Physics, PlayerState } = require('prismarine-physics')
const registry = require('prismarine-registry')('26.1')
const Block = require('prismarine-block')(registry)
const { patch } = require('../physics/scaffolding')

// stone below y=0, a column of scaffolding three high at x=2
const world = {
  getBlock (pos) {
    const p = pos.floored()
    const name = p.y < 0 ? 'stone' : p.x === 2 && p.z === 0 && p.y < 3 ? 'scaffolding' : 'air'
    const id = registry.blocksByName[name].id
    const block = name === 'scaffolding'
      ? Block.fromProperties(id, { distance: 0, bottom: false, waterlogged: false }, 0)
      : Block.fromStateId(registry.blocksByName[name].defaultState, 0)
    block.position = p
    return block
  }
}
const bot = { registry, version: '26.1', physics: Physics(registry, world) }
patch(bot)

function play (from, ticks, controls, until) {
  const entity = { position: new Vec3(...from), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: false, yaw: -Math.PI / 2, effects: {}, attributes: {}, equipment: [] }
  const me = { entity, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, version: '26.1', inventory: { slots: [] }, registry }
  const control = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false, ...controls }
  const state = new PlayerState(me, control)
  for (let i = 0; i < ticks && !until?.(state.pos); i++) bot.physics.simulatePlayer(state, world)
  return state.pos
}

const tests = {
  'one walks into the foot of a column' () {
    const p = play([0.5, 0, 0.5], 40, { forward: true }, (p) => p.x >= 2.5)
    assert(p.x >= 2.5 && Math.abs(p.y) < 0.01, p.toString())
  },
  'jump climbs to the top and one stays there' () {
    const p = play([2.5, 0, 0.5], 80, { jump: true }, (p) => p.y >= 3.05)
    assert(p.y >= 3, p.toString())
    const q = play([2.5, p.y, 0.5], 40, {})
    assert(Math.abs(q.y - 3) < 0.01, q.toString())
  },
  'inside, letting go stands on the piece below' () {
    const p = play([2.5, 2, 0.5], 30, {})
    assert(Math.abs(p.y - 2) < 0.01, p.toString())
  },
  'sneaking sinks, slowly' () {
    const p = play([2.5, 3, 0.5], 10, { sneak: true })
    assert(p.y < 2.5 && p.y > 1.4, p.toString())
    const q = play([2.5, 3, 0.5], 60, { sneak: true })
    assert(Math.abs(q.y) < 0.01, q.toString())
  },
  'falling in with sneak held is slowed at once' () {
    const p = play([2.5, 12, 0.5], 200, { sneak: true }, (p) => p.y < 2)
    const q = play([2.5, p.y, 0.5], 1, { sneak: true })
    assert(p.y - q.y < 0.2, `${p} ${q}`)
  },
  'the top carries from above' () {
    const p = play([2.5, 5, 0.5], 40, {})
    assert(Math.abs(p.y - 3) < 0.01, p.toString())
  }
}
let failed = 0
for (const [name, test] of Object.entries(tests)) {
  try { test(); console.log('ok  ', name) } catch (err) { failed++; console.log('FAIL', name, err.message) }
}
process.exit(failed ? 1 : 0)
