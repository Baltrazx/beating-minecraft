// How the blocks, mobs and items of mods look, told by the game itself: starts the real client once
// with the mods, without an account, a screen or a network, in a container. A small mod of ours
// (src/) writes down what the files of the mods do not say and ends the game.
//   node mods/client-scraping <server folder> [--again | --auto]
// Leaves mod-looks.json beside mod-data.json (format: mods/README.md). Only does something when there
// are other mods than last time. --auto is for the viewer server: it also stays away from mods it failed
// with before, and from a busy machine.
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const mods = require('..')

const IMAGE = 'mod-client'
const NAME = 'mod-client-run' // of the container: only one can have it
const MEMORY = 1800 // MB the container may use at most
const SPARE = 2000 // MB that stay free for everything else on this machine
const LOAD = 0.6 // of the processors may be busy before an automatic start
const SECONDS = 240
const SIZE = 100e6 // no answer is larger
// Not in /tmp: a service can have one of its own, which neither docker nor the other services see
const WORK = path.join(__dirname, '..', '..', 'data', 'client-scraping')

const LATER = 75 // exit codes: try again later,
const NOT_HERE = 69 // docker or the files of the game cannot be had
class Stop extends Error {
  constructor (code, message) { super(message); this.code = code }
}

const free = () => +/MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'))[1] / 1024
const load = () => os.loadavg()[0] / os.cpus().length

// which mods, and which way of asking
function keyOf (folder) {
  const hash = crypto.createHash('sha256').update(mods.modsKey(folder))
  for (const file of ['inside.sh', 'src/beater/looks/Looks.java']) hash.update(fs.readFileSync(path.join(__dirname, file)))
  return hash.digest('hex').slice(0, 16)
}

// the key such a file begins with, without reading all of it
function keyIn (file) {
  let from
  try { from = fs.openSync(file, 'r') } catch { return null }
  try {
    const start = Buffer.alloc(100)
    return /^\{"key":"(\w+)"/.exec(start.toString('latin1', 0, fs.readSync(from, start)))?.[1]
  } finally { fs.closeSync(from) }
}

// 'known', 'failed' or 'new'
function stateOf (folder) {
  const key = keyOf(folder)
  if (keyIn(path.join(folder, 'mod-looks.json')) === key) return 'known'
  return keyIn(path.join(folder, 'mod-looks.failed.json')) === key ? 'failed' : 'new'
}

// One at a time. A small process holds the lock and ends with us, however we end, so nothing is left behind.
function lock (work) {
  fs.mkdirSync(work, { recursive: true })
  const holder = spawn('flock', ['-n', '-E', `${LATER}`, path.join(work, '.lock'), 'sh', '-c', 'echo; exec cat'], { stdio: ['pipe', 'pipe', 'ignore'] })
  return new Promise((resolve, reject) => {
    holder.on('error', reject)
    holder.stdout.once('data', () => resolve(() => new Promise((resolve) => holder.on('close', resolve).stdin.end())))
    holder.on('close', (code) => reject(code === LATER ? new Stop(LATER, 'another one is running') : new Error(`flock ended with ${code}`)))
  })
}

// a folder of ours, whatever earlier ones left there goes
function emptyFolder (work) {
  for (const name of fs.readdirSync(work)) if (name.startsWith('out-')) fs.rmSync(path.join(work, name), { recursive: true, force: true })
  return fs.mkdtempSync(path.join(work, 'out-'))
}

// The options are for tests. Returns what to tell, throws a Stop if it is no failure of these mods.
async function scrape (folder, { again, auto, docker = 'docker', fetchClient = require('./fetch'), freeMemory = free, busy = load, seconds = SECONDS, work = WORK } = {}) {
  folder = path.resolve(folder)
  const looks = path.join(folder, 'mod-looks.json')
  const failed = path.join(folder, 'mod-looks.failed.json')
  const state = () => again ? 'new' : stateOf(folder)
  if (state() === 'known') return 'Nothing to do, these mods are known'
  if (auto && state() === 'failed') return 'Nothing to do, it failed with these mods before'
  const about = JSON.parse(fs.readFileSync(path.join(folder, 'mod-data.json'), 'utf8'))
  if (!about.blocks?.length && !about.items?.length && !about.entities?.length) return 'Nothing to do, these mods add nothing one can see'

  // returns the exit code; its output goes to a file or nowhere
  const call = (args, out = 'ignore') => new Promise((resolve, reject) => {
    const child = spawn(docker, args, { stdio: ['ignore', out, out] })
    child.on('error', (err) => reject(new Stop(NOT_HERE, `docker cannot be used: ${err.message}`)))
    child.on('close', (code) => resolve(code ?? -1))
  })
  const unlock = await lock(work)
  let out = null
  let running = false
  const clean = async () => {
    if (running) await call(['rm', '-f', NAME])
    if (out) fs.rmSync(out, { recursive: true, force: true })
  }
  const stopped = () => clean().finally(() => process.exit(LATER))
  process.once('SIGTERM', stopped).once('SIGINT', stopped)
  try {
    if (state() === 'known') return 'Nothing to do, these mods are known by now'
    if (await call(['version'])) throw new Stop(NOT_HERE, 'docker does not answer')
    // One whose caller was killed ends by itself after some minutes. One that never started is in the way
    await call(['rm', NAME])
    if (!await call(['container', 'inspect', NAME])) throw new Stop(LATER, 'the container of another one is still there')
    const room = () => {
      if (freeMemory() < MEMORY + SPARE) throw new Stop(LATER, `not enough free memory: ${Math.round(freeMemory())} MB, the game needs up to ${MEMORY} and ${SPARE} are to stay free`)
      if (auto && busy() > LOAD) throw new Stop(LATER, `the machine is busy (${Math.round(busy() * 100)} %)`)
    }
    room()
    let game
    try { game = await fetchClient(about.version) } catch (err) { throw new Stop(NOT_HERE, `the files of the game cannot be had: ${err.cause?.message ?? err.message}`) }
    if (await call(['image', 'inspect', IMAGE]) && await call(['build', '-q', '-t', IMAGE, __dirname])) throw new Stop(NOT_HERE, 'the image could not be made')
    room() // that may have taken a while

    const key = keyOf(folder)
    out = emptyFolder(work)
    const start = Date.now()
    const log = fs.openSync(path.join(out, 'log'), 'w')
    running = true
    const status = await call(['run', '--rm', '--init', '--name', NAME, '--network', 'none', '--hostname', 'localhost', '--read-only', '--tmpfs', '/tmp:size=600m,exec',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', `${process.getuid()}:${process.getgid()}`,
      '--memory', `${MEMORY}m`, '--memory-swap', `${MEMORY}m`, '--oom-score-adj', '500', '--cpus', '2', '--cpu-shares', '128', '--pids-limit', '400', '-w', '/tmp', '-e', 'HOME=/tmp', '-e', `ASSETS=${game.assets}`,
      '-v', `${__dirname}:/src:ro`, '-v', `${game.root}:/game:ro`, '-v', `${folder}/libraries:/server:ro`, '-v', `${folder}/mods:/mods:ro`, '-v', `${out}:/out`,
      '--entrypoint', 'nice', IMAGE, '-n', '19', 'timeout', '-k', '10', `${seconds}`, 'sh', '/src/inside.sh'], log)
    fs.closeSync(log)
    if (keyOf(folder) !== key) throw new Stop(LATER, 'the mods changed meanwhile')
    const said = fs.readFileSync(path.join(out, 'log'), 'utf8')
    const answer = path.join(out, 'looks.json')
    try {
      if (status === 125 && /already in use/.test(said)) throw new Stop(LATER, 'another one is running')
      if (status === 125) throw new Stop(NOT_HERE, `docker did not start the container: ${said.trim().split('\n')[0]}`)
      if (status === 124 || status === 137) throw new Error(status === 124 ? `the game was not done after ${seconds} seconds` : 'the game was killed, for its memory or its time')
      if (status || !fs.existsSync(answer)) throw new Error(`the game ended with ${status} and no answer`)
      // written in a container with code of the mods: whoever reads it checks what is in it
      const file = fs.lstatSync(answer)
      if (!file.isFile() || file.size > SIZE) throw new Error('looks.json is no file or too large to be true')
      const found = JSON.parse(fs.readFileSync(answer, 'utf8'))
      const count = (o) => Object.keys(o).length
      const text = [`${count(found.blocks)} blocks, ${count(found.mobs)} mobs and ${count(found.items)} items in ${Math.round((Date.now() - start) / 1000)} s, ${/peak memory: .*/.exec(said)?.[0]}`,
        ...Object.entries(found.failed).map(([what, why]) => `not known: ${what}: ${why}`)]
      fs.writeFileSync(`${looks}.part`, JSON.stringify({ ...found, key: undefined }).replace('{', `{"key":"${key}",`))
      fs.renameSync(`${looks}.part`, looks)
      fs.rmSync(failed, { force: true })
      return text.join('\n')
    } catch (err) {
      if (err instanceof Stop) throw err
      const last = said.split('\n').filter((l) => l && !/Unable to bake|\.ogg does not exist/.test(l)).slice(-30)
      fs.writeFileSync(failed, `{"key":"${key}",${JSON.stringify({ why: err.message, log: last }, null, 1).slice(1)}\n`)
      throw new Error(`${err.message} (${failed})`)
    }
  } finally {
    process.off('SIGTERM', stopped).off('SIGINT', stopped)
    await clean()
    await unlock()
  }
}

module.exports = { scrape, stateOf, keyOf, LATER, NOT_HERE }

if (require.main === module) {
  const [folder, ...rest] = process.argv.slice(2)
  if (!folder) {
    console.log('node mods/client-scraping <server folder> [--again | --auto]')
    process.exit(1)
  }
  scrape(folder, { again: rest.includes('--again'), auto: rest.includes('--auto') })
    .then((text) => console.log(text), (err) => { console.error(err.message); process.exitCode = err.code > 0 ? err.code : 1 })
}
