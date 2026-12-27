// New pictures are built next to the old ones and take their place in one go, so that nobody ever
// reads half a set. Only one build at a time, whoever started it.
const fs = require('fs')
const path = require('path')

const BUSY = 75 // exit code: another build is running

const alive = (pid) => { try { return !!process.kill(pid, 0) } catch (err) { return err.code === 'EPERM' } }

// false if another build is running
function lock (dist) {
  const file = path.join(dist, '.building')
  fs.mkdirSync(dist, { recursive: true })
  for (let n = 0; n < 2; n++) {
    try {
      fs.writeFileSync(file, `${process.pid}`, { flag: 'wx' })
      process.on('exit', () => fs.rmSync(file, { force: true }))
      return true
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      if (alive(Number(fs.readFileSync(file, 'utf8')) || -1)) return false
      fs.rmSync(file, { force: true }) // left behind by one that was killed
    }
  }
  return false
}

// An empty folder to build into. What earlier builds left behind when they were killed goes.
function fresh (dist) {
  const old = path.join(dist, 'assets.old')
  if (!fs.existsSync(path.join(dist, 'assets')) && fs.existsSync(old)) fs.renameSync(old, path.join(dist, 'assets'))
  fs.rmSync(old, { recursive: true, force: true })
  const folder = path.join(dist, 'assets.new')
  fs.rmSync(folder, { recursive: true, force: true })
  fs.mkdirSync(folder, { recursive: true })
  return folder
}

// `stamp` tells this set from all others: the server and the pages compare it
function swap (dist) {
  const [now, next, old] = ['assets', 'assets.new', 'assets.old'].map((name) => path.join(dist, name))
  fs.writeFileSync(path.join(next, 'stamp.json'), JSON.stringify({ stamp: Date.now().toString(36) }))
  if (fs.existsSync(now)) fs.renameSync(now, old)
  fs.renameSync(next, now)
  fs.rmSync(old, { recursive: true, force: true })
}

module.exports = { BUSY, lock, fresh, swap }
