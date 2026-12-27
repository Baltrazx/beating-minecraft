// A search in a fresh worker runs several times slower than a later one, until the engine has
// compiled its code. So a new worker first plans on a little made-up world, a piece at a time, and
// stops as soon as a real search arrives.
const { Grid } = require('../world/grid')
const { search } = require('./search')
const goals = require('../goals')

// hills with water, lava, trees, caves and gaps: a bit of everything the moves ask about
function world (blocks) {
  const state = (name) => blocks.registry.blocksByName[name].defaultState
  const [stone, dirt, water, lava, log, gravel] = ['stone', 'dirt', 'water', 'lava', 'oak_log', 'gravel'].map(state)
  const grid = new Grid()
  for (let cx = -3; cx < 3; cx++) {
    for (let cz = -3; cz < 3; cz++) {
      const sections = [new Uint16Array(4096), new Uint16Array(4096), 0]
      for (let i = 0; i < 4096 * 2; i++) {
        const x = cx * 16 + (i & 15)
        const z = cz * 16 + ((i >> 4) & 15)
        const y = i >> 8
        const ground = 8 + Math.round(3 * Math.sin(x / 7) + 3 * Math.cos(z / 5))
        const cave = Math.sin(x / 3) + Math.sin(y / 2) + Math.sin(z / 4) > 1.7
        const noise = (x * 73 + y * 179 + z * 283) & 127
        let id = y <= ground && !cave ? (y === ground ? dirt : noise < 4 ? gravel : stone) : 0
        if (!id && y <= 6) id = x > 12 ? lava : water
        if (!id && y > ground && y < ground + 4 && noise < 3) id = log
        if (y === 0) id = stone
        sections[y >> 4][i & 4095] = id
      }
      grid.setColumn(cx, cz, { minY: 0, sections })
    }
  }
  return grid
}

function warmup (blocks, wanted) {
  const grid = world(blocks)
  const start = { x: 0, y: 12, z: 0, H: 12 }
  const rules = { canDig: true, allow1by1towers: true, allowParkour: true, swim: true, scaffold: 32, budgetMs: 20, maxNodes: 2000 }
  const cases = [
    new goals.GoalXZ(40, 3), new goals.GoalBlock(-25, 3, 9), new goals.GoalNear(5, 30, -30, 2), new goals.GoalGetToBlock(20, 5, 20),
    new goals.GoalXZ(-200, -40), new goals.GoalY(2), new goals.GoalLookAtBlock({ x: -20, y: 9, z: -20 }, null, {})
  ]
  let i = 0
  const next = () => {
    if (wanted() || i >= cases.length * 3) return
    search(grid, blocks, { start, goal: cases[i % cases.length], rules: i % 3 === 2 ? { ...rules, canDig: false, frames: 8 } : rules })
    i++
    setTimeout(next, 1)
  }
  next()
}

module.exports = { warmup }
