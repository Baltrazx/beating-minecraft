// The parts of run.js that can be tried without a server.
const path = require('path')
const { execFileSync } = require('child_process')

const REPO = path.join(__dirname, '..', '..')
const DATA = path.join(REPO, 'data', 'blaze') // logs, results and frozen versions
const folderOf = (version) => version === 'now' ? REPO : path.join(DATA, 'versions', version)

// A fight is not measured fairly when the server or this machine stands still in it. The server
// sends the time once a second (20 ticks): a long gap, or far fewer ticks than the clock, is a stall.
function createStallDetector (now = () => Date.now()) {
  let last = null
  let first = null
  let ticks = null
  let gap = 0
  let loop = 0
  let beat = null
  const api = {
    time (age) {
      const t = now()
      if (last !== null) gap = Math.max(gap, t - last)
      last = t
      if (age !== undefined) {
        if (!first) first = { age: Number(age), t }
        ticks = { age: Number(age), t }
      }
    },
    beat () {
      const t = now()
      if (beat !== null) loop = Math.max(loop, t - beat - 100)
      beat = t
    },
    start (bot) {
      api.time()
      api.beat()
      bot.on('time', () => api.time(bot.time.age))
      setInterval(api.beat, 100).unref()
    },
    reasons () {
      api.time()
      const found = []
      if (gap > 3000) found.push(`no server tick for ${(gap / 1000).toFixed(1)}s`)
      if (first && ticks.t - first.t > 20000) {
        const rate = (ticks.age - first.age) / ((ticks.t - first.t) / 1000)
        if (rate < 18) found.push(`server at ${rate.toFixed(1)} ticks/s`)
      }
      if (loop > 1000) found.push(`this process stood still for ${(loop / 1000).toFixed(1)}s`)
      return found
    }
  }
  return api
}

// ids in damage_event come one higher than the entity's, nought stands for none
function attackerName (entities, sourceDirectId) {
  const direct = entities[sourceDirectId - 1]
  if (!direct) return 'fire or a fall'
  return direct.name === 'blaze' ? 'blaze (touch)' : direct.name
}

function resultLine (r) {
  const damage = Object.entries(r.damage || {}).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'
  return `RESULT ${r.version} ${r.valid ? 'valid' : `INVALID (${r.invalid.join('; ')})`} ${r.outcome} rods ${r.rods}/9 in ${r.seconds}s, ` +
    `kills ${r.kills}, apples ${r.apples}, beef ${r.beef}, damage: ${damage}${r.fireballs ? `, fireballs ${r.fireballs}` : ''}, cause: ${r.cause}`
}

function serverLags (container, seconds) {
  const out = execFileSync('docker', ['logs', '--since', `${seconds}s`, container], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 24 })
  return (out.match(/Can't keep up/g) || []).length
}

module.exports = { DATA, folderOf, createStallDetector, attackerName, resultLine, serverLags }
