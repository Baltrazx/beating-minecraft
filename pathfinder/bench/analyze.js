// Where the time of a recorded run went: node pathfinder/bench/analyze.js dir course
const fs = require('fs')
const path = require('path')
const [dir, course] = process.argv.slice(2)
for (const name of fs.readdirSync(dir).filter((f) => f.startsWith(`${course}-`)).sort()) {
  const log = JSON.parse(fs.readFileSync(path.join(dir, name)))
  let distance = 0
  let first = null
  const count = { still: 0, slow: 0, sprint: 0, sneak: 0, air: 0, jumps: 0 }
  const slowSteps = {}
  for (let i = 1; i < log.length; i++) {
    const [t, x, y, z, ground, , sprint, jump, sneak, step] = log[i]
    const d = Math.hypot(x - log[i - 1][1], z - log[i - 1][3])
    distance += d
    if (first === null && d > 0.05) first = t
    if (d < 0.03 && Math.abs(y - log[i - 1][2]) < 0.03) count.still++
    else if (d < 0.2) count.slow++
    if (sprint) count.sprint++
    if (sneak) count.sneak++
    if (!ground) count.air++
    if (jump && ground && !log[i - 1][7]) count.jumps++
    if (d < 0.2) slowSteps[step] = (slowSteps[step] || 0) + 1
  }
  const top = Object.entries(slowSteps).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k || 'no path'}: ${v}`).join(', ')
  console.log(`${name}: ${log.length} ticks, ${distance.toFixed(1)} blocks (${(distance / log.length * 20).toFixed(2)}/s), moving from ${first} ms, ${JSON.stringify(count)}; slow while ${top}`)
}
