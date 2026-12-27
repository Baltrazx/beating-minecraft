// Many fights in turn, only while the machine and the server have room:
//   node dev/blaze/series.js [versions, comma separated] [valid runs of each] [minutes for the whole series]
const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { CONTAINER } = require('../server-console')
const { DATA, folderOf, serverLags } = require('./parts')
const [list = 'now', wanted = '10', budget = '110'] = process.argv.slice(2)
const versions = list.split(',')
for (const v of versions) if (!fs.existsSync(folderOf(v))) { console.log(`no version ${v}`); process.exit(2) }
fs.mkdirSync(DATA, { recursive: true })
const sleep = (s) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s * 1000)
const say = (text) => { console.log(text); fs.appendFileSync(path.join(DATA, 'series.log'), text + '\n') }
const free = () => Number(/MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'))[1]) / 1024
const done = Object.fromEntries(versions.map((v) => [v, []]))
const end = Date.now() + Number(budget) * 60000
let invalid = 0
say(`== series ${versions} x ${wanted}, ${new Date().toISOString()}`)
while (Date.now() < end && invalid < 3 * wanted) {
  // the one with the fewest valid runs is next
  const v = versions.filter((name) => done[name].length < wanted).sort((a, b) => done[a].length - done[b].length)[0]
  if (!v) break
  // five minute load under 45 % of the cores, memory to spare, the server keeping up
  const load = os.loadavg()[1] / os.cpus().length
  if (load > 0.45 || free() < 2048 || serverLags(CONTAINER, 60)) {
    say(`wait: load ${(load * 100).toFixed(0)} %, ${free().toFixed(0)} MB free`)
    sleep(30)
    continue
  }
  const out = spawnSync('systemd-run', ['--user', '--scope', '-q', '-p', 'MemoryMax=1500M', '-p', 'MemorySwapMax=0',
    'timeout', '660', process.execPath, path.join(__dirname, 'run.js'), 'run', v, '7'], { encoding: 'utf8', maxBuffer: 1 << 26 })
  const found = /^RESULTJSON (.*)$/m.exec(out.stdout || '')
  if (!found) {
    invalid++
    say(`RESULT ${v} INVALID no result (exit ${out.status}): ${(out.stderr || '').slice(-300)}`)
  } else {
    const result = JSON.parse(found[1])
    say(out.stdout.split('\n').find((l) => l.startsWith('RESULT ')))
    if (result.valid) done[v].push(result)
    else invalid++
  }
  sleep(5)
}
for (const [v, runs] of Object.entries(done)) {
  const of = (outcome) => runs.filter((r) => r.outcome === outcome).length
  say(`== ${v}: ${of('WIN')} of ${runs.length} valid runs with 9 rods, ${of('DIED')} deaths, ${of('TIMEOUT')} timeouts`)
}
say(`== discarded: ${invalid}`)
