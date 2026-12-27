// The cinematic camera must never be inside a block and never lose sight of the bot:
//   node web-viewer/test/cinematic.js
const assert = require('assert')
const { Cinematic, free, sight, SHOTS, SHOT_SECONDS } = require('../client/scene/cinematic')

const worlds = {
  open: (x, y) => y < 64,
  tunnel: (x, y, z) => !(z === 0 && (y === 64 || y === 65)),
  shaft: (x, y, z) => !(x === 0 && z === 0 && y >= 64 && y < 90),
  cave: (x, y, z) => y < 64 || y > 68 || Math.abs(x) > 4 || Math.abs(z) > 3,
  wall: (x, y, z) => y < 64 || (z === 2 && y < 80),
  forest: (x, y, z) => y < 64 || (((x * 7 + z * 13) % 5 + 5) % 5 === 0 && (x !== 0 || z !== 0) && y < 70),
  oneByOne: (x, y, z) => !(x === 0 && z === 0 && (y === 64 || y === 65))
}
for (const [name, solid] of Object.entries(worlds)) {
  const camera = new Cinematic()
  let outside = 0
  let frames = 0
  let longest = 0
  for (let t = 0; t < SHOTS.length * SHOT_SECONDS * 3; t += 1 / 30) {
    // the bot moves about a little
    const eye = [0.5 + (name === 'open' || name === 'forest' ? 0 : 0.15 * Math.sin(t)), 65.6, 0.5]
    const { position, close } = camera.frame(solid, eye, t, 1 / 30)
    frames++
    assert(position.every(Number.isFinite), name)
    if (close) continue
    outside++
    assert(free(solid, position), `${name}: inside a block at ${position} (t=${t.toFixed(2)})`)
    assert(sight(solid, eye, position) === Infinity, `${name}: bot out of sight at t=${t.toFixed(2)}`)
    longest = Math.max(longest, Math.hypot(...position.map((v, i) => v - eye[i])))
  }
  console.log(`${name}: ${outside} of ${frames} pictures from outside, up to ${longest.toFixed(1)} blocks away`)
  if (name !== 'oneByOne') assert(outside === frames, `${name}: no way out found`)
}
