// The exchange of the pictures while everything runs:  node web-viewer/test/pictures.js
//  - half a set is never seen, one build at a time
//  - a build is started for blocks without pictures, once, and a failure is not repeated
//  - a block nobody knows is drawn as the checker instead of breaking the mesher
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')
const { Pictures } = require('../server/pictures')
const mods = require('../../mods')

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pictures-'))
process.on('exit', () => fs.rmSync(work, { recursive: true, force: true }))
const swap = JSON.stringify(path.join(__dirname, '..', 'build', 'swap.js'))
const until = async (what, done) => {
  for (let n = 0; n < 100; n++) { if (done()) return; await new Promise((resolve) => setTimeout(resolve, 50)) }
  assert.fail(`waited for ${what}`)
}

// a stand-in for build.js: writes what it is told to, and counts how often it ran
const script = path.join(work, 'build.js')
fs.writeFileSync(script, `
const fs = require('fs'), path = require('path')
const { BUSY, lock, fresh, swap } = require(${swap})
const dist = process.env.DIST_DIR
fs.appendFileSync(path.join(dist, 'runs'), process.env.MODS + '\\n')
if (!lock(dist)) process.exit(BUSY)
const out = fresh(dist)
const { blocks, fail, eat } = JSON.parse(fs.readFileSync(path.join(process.env.MODS, 'plan.json')))
if (fail) throw new Error('broken jar')
if (eat) { const kept = []; setInterval(() => kept.push(Buffer.alloc(20 << 20, 1)), 10) } else {
  fs.writeFileSync(path.join(out, 'mods.json'), JSON.stringify({ blocks, key: require(${JSON.stringify(path.join(__dirname, '..', '..', 'mods'))}).keyOf(process.env.MODS) }))
  swap(dist)
}`)
const server = (name, plan) => {
  const folder = path.join(work, name)
  fs.mkdirSync(path.join(folder, 'mods'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'mod-data.json'), '{}')
  fs.writeFileSync(path.join(folder, 'mods', 'some.jar'), name)
  fs.writeFileSync(path.join(folder, 'plan.json'), JSON.stringify(plan))
  return folder
}
const dist = path.join(work, 'dist')
const runs = () => { try { return fs.readFileSync(path.join(dist, 'runs'), 'utf8').trim().split('\n').length } catch { return 0 } }

async function main () {
  const log = []
  console.log = (text) => log.push(text)
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true })
  const pictures = new Pictures(dist, { script, looks: false, poll: 50 })
  assert.equal(pictures.stamp, '', 'a set from before there were stamps')
  let changes = 0
  pictures.on('change', () => changes++)

  // a set is built and taken over
  const good = server('good', { blocks: { 'a:x': [100, 1] } })
  pictures.want({ folder: good }, ['a:x'])
  assert(pictures.building)
  await until('the build', () => !pictures.building)
  assert.deepEqual(pictures.blocks, { 'a:x': [100, 1] })
  assert.equal(changes, 1)
  assert(!fs.existsSync(path.join(dist, 'assets.old')) && !fs.existsSync(path.join(dist, 'assets.new')) && !fs.existsSync(path.join(dist, '.building')))
  // it did not help for all of them: no second time
  pictures.want({ folder: good }, ['a:y'])
  assert(!pictures.building)

  // one that fails: the old set stays, said once, not tried again
  const bad = server('bad', { fail: true })
  const { stamp } = pictures
  for (let n = 0; n < 3; n++) {
    pictures.want({ folder: bad }, ['b:x'])
    await until('the failure', () => !pictures.building)
  }
  assert.equal(runs(), 2)
  assert.equal(pictures.stamp, stamp)
  assert.equal(log.filter((l) => /failed.*[^]*broken jar/.test(l)).length, 1)

  // one that takes too much memory
  const small = new Pictures(dist, { script, looks: false, poll: 50, memory: 150 })
  small.want({ folder: server('eater', { eat: true }) }, ['c:x'])
  await until('the end of it', () => !small.building)
  assert(log.some((l) => /needs more than 150 MB/.test(l)))
  assert.deepEqual(small.blocks, { 'a:x': [100, 1] })

  // folders that are none
  for (const folder of [undefined, 'relative', '/nowhere']) for (let n = 0; n < 2; n++) pictures.want({ folder }, ['d:x'])
  assert(!pictures.building)
  assert.equal(log.filter((l) => /folder is not here/.test(l)).length, 3)

  // built by hand while this server runs
  execFileSync(process.execPath, [script], { env: { ...process.env, DIST_DIR: dist, MODS: server('hand', { blocks: { 'e:x': [7, 1] } }) } })
  await until('the new set', () => pictures.blocks['e:x'])
  assert.equal(changes, 2)

  // the same mods, but now it is known how they look
  const known = server('known', { blocks: { 'e:x': [7, 1] } })
  fs.writeFileSync(path.join(dist, 'assets', 'mods.json'), JSON.stringify({ key: mods.keyOf(known), blocks: { 'e:x': [7, 1] } }))
  const later = new Pictures(dist, { script, looks: false, poll: 50 })
  later.want({ folder: known }, [])
  assert(!later.building)
  fs.writeFileSync(path.join(known, 'mod-looks.json'), '{}')
  later.want({ folder: known }, [])
  assert(later.building)
  await until('the build', () => !later.building)

  // Claude is asked after a build only where that is switched on, and a failure there does no harm
  assert.equal(pictures.refine, false)
  const asked = path.join(work, 'asked')
  const refine = path.join(work, 'refine.js')
  fs.writeFileSync(refine, `require('fs').writeFileSync(${JSON.stringify(asked)}, process.argv.slice(2).join(' ') + ' ' + process.env.MODS); process.exit(1)`)
  const curious = new Pictures(dist, { script, refine, looks: false, poll: 50 })
  const windows = server('windows', { blocks: { 'w:x': [9, 1] } })
  curious.want({ folder: windows }, ['w:x'])
  await until('the question', () => fs.existsSync(asked) && fs.readFileSync(asked, 'utf8'))
  assert.equal(fs.readFileSync(asked, 'utf8'), `--limit 5 ${windows}`)
  assert(!curious.building)

  // ---- the game is asked after the first build, and what it says gives a second one ----
  const { LATER, keyOf } = require('../../mods/client-scraping')
  const game = path.join(work, 'game.js')
  fs.writeFileSync(game, `
const fs = require('fs'), path = require('path'), folder = process.argv[2]
fs.appendFileSync(path.join(folder, 'games'), process.argv[3] + '\\n')
const { says } = JSON.parse(fs.readFileSync(path.join(folder, 'plan.json')))
if (says === 'later') { console.error('no room'); process.exit(${LATER}) }
if (says === 'fail') { console.error('a long story\\nit crashed'); process.exit(1) }
const { stateOf } = require(${JSON.stringify(path.join(__dirname, '..', '..', 'mods', 'client-scraping'))})
if (stateOf(folder) !== 'new') process.exit(3)
setTimeout(() => fs.copyFileSync(path.join(folder, 'answer.json'), path.join(folder, 'mod-looks.json')), 100)`)
  const games = (folder) => { try { return fs.readFileSync(path.join(folder, 'games'), 'utf8').trim().split('\n') } catch { return [] } }
  const built = (folder) => fs.readFileSync(path.join(dist, 'runs'), 'utf8').split('\n').filter((l) => l === folder).length
  const blocks = { 'g:x': [3, 1] }
  const asking = (name, plan) => {
    const folder = server(name, { blocks, ...plan })
    fs.writeFileSync(path.join(folder, 'answer.json'), `{"key":"${keyOf(folder)}","format":1}`)
    return folder
  }
  const quiet = (p) => until('all of it', () => !p.building)
  const fresh = asking('fresh', {})
  const asker = new Pictures(dist, { script, looks: game, poll: 50, wait: 300 })
  const states = []
  asker.on('building', () => states.push([asker.building, built(fresh), games(fresh).length]))
  asker.want({ folder: fresh }, ['g:x'])
  await until('two builds', () => built(fresh) === 2 && !asker.building)
  assert.deepEqual(games(fresh), ['--auto'])
  assert.equal(states.length, 6, 'build, game, build: the pages are told each time')
  assert.equal(asker.key, mods.keyOf(fresh))
  asker.want({ folder: fresh }, [])
  asker.want({ folder: fresh }, ['g:z'])
  assert(!asker.building, 'all is known')

  // the answer is there already: one build. No room: later. A failure: once, the pictures stay
  const there = asking('there', {})
  fs.copyFileSync(path.join(there, 'answer.json'), path.join(there, 'mod-looks.json'))
  asker.want({ folder: there }, ['g:x'])
  await quiet(asker)
  assert.deepEqual([built(there), games(there).length], [1, 0])
  const full = asking('full', { says: 'later' })
  asker.want({ folder: full }, ['g:x'])
  await until('two attempts', () => games(full).length === 2)
  assert.equal(log.filter((l) => /asked later.*no room/.test(l)).length, 1, 'said once')
  fs.writeFileSync(path.join(full, 'plan.json'), JSON.stringify({ blocks }))
  await until('the second build', () => built(full) === 2 && !asker.building)
  const crash = asking('crash', { says: 'fail' })
  asker.want({ folder: crash }, ['g:x'])
  await until('the crash', () => log.some((l) => /could not be asked.*it crashed/.test(l)))
  asker.want({ folder: crash }, ['g:x'])
  await quiet(asker)
  assert.deepEqual([built(crash), games(crash).length], [1, 1])
  // other mods: a new try
  fs.writeFileSync(path.join(crash, 'mods', 'other.jar'), 'x')
  asker.want({ folder: crash }, ['g:x'])
  await until('the next one', () => games(crash).length === 2)
  await quiet(asker)
  // ordinary pictures are there from before, only the game was never asked
  const old = asking('old', {})
  fs.writeFileSync(path.join(dist, 'assets', 'mods.json'), JSON.stringify({ key: mods.keyOf(old), blocks }))
  const late = new Pictures(dist, { script, looks: game, poll: 50 })
  late.want({ folder: old }, [])
  await until('the build', () => built(old) === 1 && !late.building)
  // turned off, and a build that failed
  const off = asking('off', {})
  const without = new Pictures(dist, { script, looks: false, poll: 50 })
  without.want({ folder: off }, ['g:x'])
  await quiet(without)
  const broken = asking('broken', { fail: true })
  asker.want({ folder: broken }, ['g:x'])
  await quiet(asker)
  assert.deepEqual([built(off), games(off).length, built(broken), games(broken).length], [1, 0, 1, 0])

  // another build is running: this one says so; one that was killed does not block
  fs.writeFileSync(path.join(dist, '.building'), `${process.pid}`)
  const run = () => spawnSync(process.execPath, [script], { env: { ...process.env, DIST_DIR: dist, MODS: good } }).status
  assert.equal(run(), 75)
  fs.writeFileSync(path.join(dist, '.building'), '99999999')
  assert.equal(run(), 0)

  // ---- a block without pictures ----
  const quad = (dir, layer) => [-1, dir, 0, 0xffffff, layer, 1, 0, 0, 0, 0, 64, 0, 64, 64, 0, 64, 0, 0, 0, 0, 0, 256, 256, 256, 256, 0]
  const data = {
    quads: [quad(2, 1), quad(2, 0)], // of stone, of the checker
    models: [[0, 0, 0, [], 0], [1, 0, 0, [0], 0], [1, 0, 0, [1], 0]],
    variants: [[0], [1], [2]], states: [0, 1, 2], unknown: 2, biomes: [], anim: {}, kinds: [0, 0], masks: [null], open: {}
  }
  const mesher = require('../client/terrain/mesher')(data)
  assert.equal(mesher.single(1).solid.pos[3], 1)
  assert.equal(mesher.single(65535).solid.pos[3], 0)
  assert.equal(mesher.single(3).solid.pos[3], 0)
  const section = { blocks: new Uint16Array(4096), light: 255, biomes: new Uint8Array(64) }
  section.blocks[0] = 40000
  assert.equal(mesher.section({ sections: [section] }, () => null, 0).solid.quads, 1)

  process.stdout.write('ok\n')
  process.exit()
}
main().catch((err) => { console.error(err); process.exit(1) })
