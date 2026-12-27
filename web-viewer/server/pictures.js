// The pictures the pages use (dist/assets), while this server runs: notices when there are others,
// and has them built when a bot reports blocks of mods they do not cover. After that the game itself
// is asked how the rest looks (mods/client-scraping), once for each set of mods, and they are built again.
//
// The build is a process of its own with the lowest priority and a limit on its memory, one at a
// time (build/swap.js, also across servers). One that failed is not tried again for the same mods.
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')
const EventEmitter = require('events')
const mods = require('../../mods')
const { stateOf, LATER } = require('../../mods/client-scraping')
const { BUSY } = require('../build/swap')

const MEMORY = Number(process.env.VIEWER_BUILD_MB || 1000) // MB
const TIME = 15 * 60 * 1000
const AGAIN = 10 * 60 * 1000 // two servers with other mods must not take turns forever
const RETRY = 20 * 1000 // another build was running
const WAIT = 2 * 60 * 1000 // the machine has no room for the game now
// start the game's client for mods it was not asked about yet? LOOKS_AFTER_BUILD=0 turns it off
const LOOKS = process.env.LOOKS_AFTER_BUILD !== '0'
// ask Claude about the windows of mods after a build (mods/refine)? Only if somebody wants that: it costs
const REFINE = process.env.REFINE_AFTER_BUILD === '1'

// events: 'change' there are other pictures, 'building' one starts or ends
class Pictures extends EventEmitter {
  constructor (dist, { script = path.join(__dirname, '..', 'build', 'index.js'), looks = LOOKS && path.join(__dirname, '..', '..', 'mods', 'client-scraping', 'index.js'), wait = WAIT, refine = REFINE && path.join(__dirname, '..', '..', 'mods', 'refine', 'index.js'), poll = 2000, memory = MEMORY } = {}) {
    super()
    this.dist = dist
    this.script = script
    this.looks = looks
    this.wait = wait
    this.refine = refine
    this.memory = memory
    this.building = false
    this.tried = new Map() // folder and mods -> { at, failed }
    this.wanted = new Map() // folder -> names of blocks, waits for a build
    this.unseen = new Set() // folders whose mods the game may have to be asked about
    this.asked = new Map() // folder and mods -> { over, until, said }
    this.refined = new Set()
    this.stamp = null
    this.look()
    setInterval(() => this.look(), poll).unref()
  }

  // is there another set?
  look () {
    let text = null
    try { text = fs.readFileSync(path.join(this.dist, 'assets', 'stamp.json'), 'utf8') } catch {}
    // for a moment there is none, while they are exchanged; without a stamp they are from an older build
    if (text === null && fs.existsSync(path.join(this.dist, 'assets.old'))) return
    const stamp = text ? JSON.parse(text).stamp : ''
    if (stamp === this.stamp) return
    const first = this.stamp === null
    this.stamp = stamp
    let about = {}
    try { about = JSON.parse(fs.readFileSync(path.join(this.dist, 'assets', 'mods.json'), 'utf8')) } catch {}
    this.blocks = about.blocks ?? {}
    this.key = about.key ?? ''
    this.wanted.clear() // whoever listens asks again, for what is still missing
    if (!first) this.emit('change')
  }

  // a bot is on a server with mods, and these of its blocks have no pictures
  want ({ folder }, missing) {
    const done = !missing.length && !this.learned(folder)
    if (done && !this.asks(folder)) return
    if (typeof folder !== 'string' || !path.isAbsolute(folder) || !fs.existsSync(path.join(folder, 'mod-data.json'))) return this.once(`${folder}`, `No pictures for ${missing.length} blocks of mods, and their server's folder is not here: ${missing.slice(0, 5).join(' ')}`)
    if (!done) this.wanted.set(folder, missing)
    this.unseen.add(folder)
    this.next()
  }

  // has the game to be asked about these mods, and may it be now?
  asks (folder) {
    try {
      const last = this.looks && this.asked.get(`${folder} ${mods.modsKey(folder)}`)
      return !!this.looks && !last?.over && !(last?.until > Date.now()) && stateOf(folder) === 'new'
    } catch { return false }
  }

  // the pictures are of these mods, but by now more is known of their looks
  learned (folder) {
    try { return this.key.split(' looks:')[0] === mods.modsKey(folder) && this.key !== mods.keyOf(folder) } catch { return false }
  }

  once (key, text) {
    if (this.tried.has(key)) return
    this.tried.set(key, { at: Date.now(), failed: true })
    console.log(text)
  }

  next () {
    if (this.building) return
    for (const [folder, missing] of this.wanted) {
      this.wanted.delete(folder)
      let key
      try { key = `${folder} ${mods.keyOf(folder)}` } catch (err) { this.once(folder, `No pictures for the mods in ${folder}: ${err.message}`); continue }
      const last = this.tried.get(key)
      if (last?.failed || (last && (last.stamp === this.stamp || Date.now() - last.at < AGAIN))) continue
      return this.build(folder, key, missing)
    }
    // ordinary pictures first, as they are quick
    for (const folder of this.unseen) {
      this.unseen.delete(folder)
      if (this.asks(folder) && !this.tried.get(`${folder} ${mods.keyOf(folder)}`)?.failed) return this.askGame(folder)
    }
  }

  // The script decides if there is room for it and whether another server does the same just now.
  askGame (folder) {
    const key = `${folder} ${mods.modsKey(folder)}`
    const said = this.asked.get(key)?.said
    this.working(true)
    // ended with SIGTERM it takes its container with it
    const child = spawn('nice', ['-n', '19', process.execPath, this.looks, folder, '--auto'], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 2 * TIME })
    let output = ''
    const keep = (data) => { output = (output + data).slice(-2000) }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    let over = false
    const end = (code) => {
      if (over) return
      over = true
      const text = output.trim()
      if (code === LATER) {
        if (!said) console.log(`The game is asked later how the mods look: ${text}`)
        this.asked.set(key, { until: Date.now() + this.wait, said: true })
        setTimeout(() => { this.unseen.add(folder); this.renewed(folder); this.next() }, this.wait + 50).unref()
      } else {
        this.asked.set(key, { over: true })
        console.log(code === 0 ? `The game was asked how the mods look: ${text}` : `The game could not be asked how the mods look, their special blocks and mobs stay as they are: ${text.split('\n').at(-1)}`)
        this.renewed(folder)
      }
      this.working(false)
    }
    child.on('error', (err) => { keep(err.message); end(-1) })
    child.on('close', end)
  }

  // these pictures are of the same mods, but there is an answer they do not have yet
  renewed (folder) {
    if (this.learned(folder) && !this.wanted.has(folder)) this.wanted.set(folder, [])
  }

  build (folder, key, missing) {
    console.log(missing.length ? `Building pictures for ${missing.length} blocks of mods: ${missing.slice(0, 5).join(' ')}${missing.length > 5 ? ' ...' : ''}` : 'Building the pictures again, more is known of the mods')
    this.working(true)
    const started = Date.now()
    const child = spawn('nice', ['-n', '19', process.execPath, `--max-old-space-size=${Math.round(this.memory * 0.6)}`, this.script, '--assets-only'],
      { env: { ...process.env, MODS: folder, DIST_DIR: this.dist }, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const keep = (data) => { output = (output + data).slice(-4000) }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    let reason = null
    let most = 0
    const kill = (why) => { reason ??= why; child.kill('SIGKILL') }
    const guard = setInterval(() => {
      const used = memoryOf(child.pid)
      most = Math.max(most, used)
      if (used > this.memory) kill(`needs more than ${this.memory} MB`)
      else if (Date.now() - started > TIME) kill('takes too long')
    }, 500)
    let over = false
    const end = (code) => {
      if (over) return
      over = true
      clearInterval(guard)
      if (code === BUSY) {
        this.wanted.set(folder, missing)
        setTimeout(() => this.working(false), RETRY).unref()
        return
      }
      if (code === 0) {
        console.log(`Pictures built in ${Math.round((Date.now() - started) / 1000)} s, ${Math.round(most)} MB\n${output.trim()}`)
        this.look()
        this.unseen.add(folder)
        const which = `${folder} ${mods.modsKey(folder)}`
        if (this.refine && !this.refined.has(which)) this.ask(folder)
        this.refined.add(which)
      } else console.log(`Building the pictures failed (${reason ?? `code ${code}`}). It is not tried again for these mods until this server restarts:\n${output.trim()}`)
      this.tried.set(key, { at: Date.now(), failed: code !== 0, stamp: this.stamp })
      this.working(false)
    }
    child.on('error', (err) => { reason ??= err.message; end(-1) })
    child.on('close', end)
    this.child = child
  }

  // on its own, with a limit on the questions; what it finds shows up as other pictures
  ask (folder) {
    const child = spawn('nice', ['-n', '19', process.execPath, this.refine, '--limit', '5'], { env: { ...process.env, MODS: folder, DIST_DIR: this.dist }, stdio: ['ignore', 'pipe', 'ignore'], timeout: TIME })
    let output = ''
    child.stdout.on('data', (data) => { output = (output + data).slice(-1000) })
    child.on('error', (err) => console.log(`Claude was not asked: ${err.message}`))
    child.on('close', () => output && console.log(output.trim()))
  }

  working (now) {
    this.building = now
    this.emit('building')
    if (!now) this.next()
  }
}

// MB in use, 0 if unknown
function memoryOf (pid) {
  try { return Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) / 1024 } catch { return 0 }
}

module.exports = { Pictures }
