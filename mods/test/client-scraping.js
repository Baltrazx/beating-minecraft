// The automatic start of the game's client, with a made up docker: node mods/test/client-scraping.js
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { scrape, stateOf, keyOf, LATER, NOT_HERE } = require('../client-scraping')

const here = fs.mkdtempSync(path.join(os.tmpdir(), 'client-'))
process.on('exit', () => fs.rmSync(here, { recursive: true, force: true }))
const work = path.join(here, 'work')
const docker = path.join(here, 'docker')
const calls = path.join(here, 'calls')
// what the made up docker does next: a file per word, as it is a shell script
const planned = path.join(here, 'plan')
const plan = (p) => {
  fs.rmSync(planned, { recursive: true, force: true })
  fs.mkdirSync(planned)
  for (const [k, v] of Object.entries(p)) fs.writeFileSync(path.join(planned, k), `${v}`)
}
fs.writeFileSync(docker, `#!/bin/sh
echo "$*" >> ${calls}
cd ${planned}
case $1 in
  version) [ ! -e down ] ;;
  container) [ -e there ] ;;
  image) [ ! -e image ] ;;
  build) [ ! -e build ] ;;
  run)
    for a; do case $a in *:/mods:ro) mods=\${a%:/mods:ro} ;; *:/out) out=\${a%:/out} ;; esac; done
    echo 'peak memory: 7 MB'
    [ ! -e jar ] || echo new > "$mods/new.jar"
    [ ! -e answer ] || cat answer > "$out/looks.json"
    status=$(cat status 2>/dev/null || echo 0)
    [ ! -e seconds ] || sleep "$(cat seconds)"
    exit $status ;;
esac`, { mode: 0o755 })

let n = 0
function server (data = { blocks: [{}] }) {
  const folder = path.join(here, `server-${++n}`)
  fs.mkdirSync(path.join(folder, 'mods'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'mods', 'some.jar'), 'x'.repeat(n))
  fs.writeFileSync(path.join(folder, 'mod-data.json'), JSON.stringify({ version: '1', ...data }))
  return folder
}
const answer = JSON.stringify({ format: 1, blocks: { a: 1 }, mobs: {}, items: {}, failed: { b: 'why' }, shapes: [] })
const options = { auto: true, docker, work, freeMemory: () => 9000, busy: () => 0.1, fetchClient: async () => ({ root: '/game', assets: '1' }) }
const ran = () => fs.readFileSync(calls, 'utf8').split('\n').filter((l) => l.startsWith('run ')).length
const code = (c, text) => (err) => { assert.equal(err.code, c, err.message); assert.match(err.message, text); return true }
const leftovers = () => fs.readdirSync(work).filter((f) => f.startsWith('out-'))

async function main () {
  // it works, once
  plan({ answer })
  const good = server()
  assert.match(await scrape(good, options), /1 blocks, 0 mobs and 0 items in \d+ s, peak memory: 7 MB\nnot known: b: why/)
  assert.equal(stateOf(good), 'known')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(good, 'mod-looks.json'))), { key: keyOf(good), ...JSON.parse(answer) })
  assert.match(await scrape(good, options), /are known/)
  assert.equal(ran(), 1)
  const [run] = fs.readFileSync(calls, 'utf8').split('\n').filter((l) => l.startsWith('run '))
  for (const part of ['--rm', '--network none', '--memory 1800m', '--cpus 2', '-n 19 timeout -k 10 240']) assert(run.includes(part), part)

  // it fails, takes too long or answers nonsense: noted, not again by itself, but by hand and with other mods
  for (const [p, why] of [[{ status: 1 }, /ended with 1/], [{ status: 124 }, /not done after/], [{ status: 137 }, /killed/], [{ answer: '{' }, /JSON/], [{}, /no answer/]]) {
    plan(p)
    const bad = server()
    await assert.rejects(scrape(bad, options), code(undefined, why))
    assert.equal(stateOf(bad), 'failed')
    const before = ran()
    assert.match(await scrape(bad, options), /failed with these mods before/)
    assert.equal(ran(), before)
    plan({ answer })
    if (p.status === 1) {
      fs.writeFileSync(path.join(bad, 'mods', 'other.jar'), 'y')
      assert.equal(stateOf(bad), 'new')
    }
    await scrape(bad, { ...options, auto: false })
    assert.equal(stateOf(bad), 'known')
    assert(!fs.existsSync(path.join(bad, 'mod-looks.failed.json')))
  }

  // no room, no docker, no files: nothing is held against the mods
  const other = server()
  const before = ran()
  await assert.rejects(scrape(other, { ...options, freeMemory: () => 3700 }), code(LATER, /3700 MB/))
  await assert.rejects(scrape(other, { ...options, busy: () => 0.8 }), code(LATER, /busy \(80 %\)/))
  await assert.rejects(scrape(other, { ...options, docker: '/nowhere/docker' }), code(NOT_HERE, /docker cannot/))
  await assert.rejects(scrape(other, { ...options, fetchClient: async () => { throw new Error('fetch failed', { cause: new Error('no network') }) } }), code(NOT_HERE, /no network/))
  for (const [p, c, why] of [[{ down: true }, NOT_HERE, /does not answer/], [{ image: false, build: 1 }, NOT_HERE, /image/], [{ there: true }, LATER, /still there/]]) {
    plan(p)
    await assert.rejects(scrape(other, options), code(c, why))
  }
  assert.equal(ran(), before)
  // the image is made if there is none, and mods without anything to see need no game
  plan({ answer, image: false })
  await scrape(other, options)
  assert(fs.readFileSync(calls, 'utf8').includes('build -q -t mod-client'))
  assert.match(await scrape(server({ blocks: [], items: [], entities: [] }), options), /nothing one can see/)

  // other mods while it ran: that answer is of no use
  plan({ answer, jar: true })
  const changed = server()
  await assert.rejects(scrape(changed, options), code(LATER, /mods changed/))
  assert.equal(stateOf(changed), 'new')

  // two at once, as separate processes: one runs. One that is killed leaves no lock behind
  plan({ answer, seconds: 1.5 })
  const [one, two] = [server(), server()]
  const child = path.join(here, 'child.js')
  fs.writeFileSync(child, `const { scrape } = require(${JSON.stringify(path.join(__dirname, '..', 'client-scraping'))})
scrape(process.argv[2], { auto: true, docker: ${JSON.stringify(docker)}, work: ${JSON.stringify(work)}, freeMemory: () => 9000, busy: () => 0, fetchClient: async () => ({ root: '/game', assets: '1' }) }).then(() => process.exit(0), (err) => process.exit(err.code ?? 1))`)
  const start = (folder) => { const p = spawn(process.execPath, [child, folder]); return { p, end: new Promise((resolve) => p.on('close', (c, signal) => resolve(c ?? signal))) } }
  assert.deepEqual((await Promise.all([start(one).end, start(two).end])).sort(), [0, LATER])
  const count = ran()
  const started = async () => { while (ran() === count) await new Promise((resolve) => setTimeout(resolve, 20)) }
  const three = server()
  const killed = start(three)
  await started()
  killed.p.kill('SIGKILL')
  await killed.end
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(leftovers().length, 1)
  plan({ answer })
  await scrape(three, options)
  assert.deepEqual(leftovers(), [], 'what the killed one left is gone too')
  // ended in the regular way it takes its container with it
  plan({ answer, seconds: 1.5 })
  const again = ran()
  const ended = start(server())
  while (ran() === again) await new Promise((resolve) => setTimeout(resolve, 20))
  ended.p.kill('SIGTERM')
  assert.equal(await ended.end, LATER)
  assert(fs.readFileSync(calls, 'utf8').trim().endsWith('rm -f mod-client-run'))
  assert.deepEqual(leftovers(), [])
  console.log('ok')
}
main().catch((err) => { console.error(err); process.exit(1) })
