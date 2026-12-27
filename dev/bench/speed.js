// How fast and how well the search plans, offline, on terrain dumped from a server.
//   node dev/bench/speed.js <dir with *.json dumps> [out.json] [compare.json]
// A dump is { dim, at: [x, y, z], rules, columns: [["cx,cz", minY, [state | base64 Uint16Array]]] }.
// Every case runs with the game's think budget (1200 ms) and with 10 s.
const fs = require('fs')
const path = require('path')
const { Grid } = require('../../pathfinder/world/grid')
const { table } = require('../../pathfinder/world/blocks')
const { search } = require('../../pathfinder/search/search')
const goals = require('../../pathfinder/goals')

const [dir, out, compare] = process.argv.slice(2)
const blocks = table('26.1')

function load (file) {
  const dump = JSON.parse(fs.readFileSync(file))
  const grid = new Grid()
  for (const [key, minY, sections] of dump.columns) {
    const [cx, cz] = key.split(',').map(Number)
    grid.setColumn(cx, cz, {
      minY,
      sections: sections.map((s) => typeof s === 'number' ? s : new Uint16Array(new Uint8Array(Buffer.from(s, 'base64')).buffer))
    })
  }
  return { ...dump, grid }
}

function cases ([x, y, z]) {
  return [
    ['24 east', new goals.GoalXZ(x + 24, z)],
    ['64 east', new goals.GoalXZ(x + 64, z)],
    ['150 south', new goals.GoalXZ(x, z + 150)],
    ['600 west', new goals.GoalXZ(x - 600, z)],
    ['block 30 away, 25 down', new goals.GoalBlock(x + 30, y - 25, z + 10)],
    ['10 up 20 away', new goals.GoalBlock(x + 20, y + 10, z)],
    ['40 up in the air', new goals.GoalBlock(x + 5, y + 40, z)],
    ['25 straight down', new goals.GoalBlock(x, y - 25, z)],
    ['far block 80/80', new goals.GoalBlock(x + 80, y, z + 80)]
  ]
}

const before = compare ? JSON.parse(fs.readFileSync(compare)) : null
const results = {}
const totals = {}
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
  const world = load(path.join(dir, file))
  const [x, y, z] = world.at
  console.log(`== ${file} at ${world.at} (${world.dim})`)
  for (const [name, goal] of cases(world.at)) {
    const row = {}
    for (const budgetMs of [1200, 10000]) {
      const run = () => search(world.grid, blocks, { start: { x, y, z, H: y }, goal, rules: { ...world.rules, budgetMs } })
      let best = run() // warms the compiled code up as well
      for (let i = 0; i < 2 && best.time < 500; i++) {
        const next = run()
        if (next.time < best.time) best = next
      }
      row[budgetMs] = { status: best.status, ms: Math.round(best.time), expanded: best.expanded, left: Math.round(best.left ?? -1), cost: Math.round(best.cost ?? -1), steps: best.steps.length }
      const t = totals[budgetMs] ||= { ms: 0, expanded: 0, success: 0, of: 0 }
      t.ms += best.time
      t.expanded += best.expanded
      t.success += best.status === 'success' ? 1 : 0
      t.of++
      if (best.status === 'success') break
    }
    results[`${file} ${name}`] = row
    const show = (r) => Object.entries(r).map(([budget, v]) => `${budget}: ${v.status} ${v.ms}ms n=${v.expanded} cost=${v.cost} left=${v.left}`).join(' | ')
    console.log(`${name.padEnd(24)} ${show(row)}${before ? `\n${'   before'.padEnd(24)} ${show(before[`${file} ${name}`] ?? {})}` : ''}`)
  }
}
for (const [budget, t] of Object.entries(totals)) {
  console.log(`budget ${budget}: ${t.success}/${t.of} reached, ${Math.round(t.ms)} ms in total, ${Math.round(t.expanded / t.ms * 1000)} nodes/s`)
}
if (out) fs.writeFileSync(out, JSON.stringify(results))
