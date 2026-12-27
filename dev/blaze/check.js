// Offline: the pathfinder's worker comes up, the tool's own parts do what they should, and the fight
// runs through on a made-up world.
const path = require('path')
const assert = require('assert')
const { Worker } = require('worker_threads')
const { createStallDetector, attackerName, resultLine } = require('./parts')

module.exports = async function check (R, req, version) {
  const failed = []
  const test = async (name, fn) => {
    try {
      await fn()
      console.log('ok  ', name)
    } catch (e) {
      failed.push(name)
      console.log('FAIL', name, '-', e.stack.split('\n').slice(0, 4).join(' | '))
    }
  }

  await test('pathfinder worker starts', async () => {
    const config = req('../shared/config')
    const worker = new Worker(path.join(R, 'pathfinder/search/worker.js'), { workerData: { version: config.version, current: new SharedArrayBuffer(4), mods: config.mods } })
    await new Promise((resolve, reject) => {
      worker.on('error', reject)
      worker.on('exit', (code) => reject(new Error(`exit ${code}`)))
      setTimeout(resolve, 4000)
    })
    worker.removeAllListeners('exit')
    await worker.terminate()
  })

  await test('stall detector: steady ticks pass, a gap and a slow server do not', () => {
    let t = 0
    const run = (stepMs, stepTicks, gapAt) => {
      t = 0
      const d = createStallDetector(() => t)
      for (let i = 0; i < 60; i++) {
        t += i === gapAt ? 6000 : stepMs
        d.time(i * stepTicks)
      }
      return d.reasons()
    }
    assert.deepStrictEqual(run(1000, 20), [])
    assert(run(1000, 20, 30).some((r) => /no server tick/.test(r)))
    assert(run(1600, 20).some((r) => /ticks\/s/.test(r)))
  })

  await test('cause of a hit and the result line', () => {
    const entities = { 7: { name: 'blaze' }, 9: { name: 'small_fireball' } }
    assert.strictEqual(attackerName(entities, 8), 'blaze (touch)')
    assert.strictEqual(attackerName(entities, 10), 'small_fireball')
    assert.strictEqual(attackerName(entities, 0), 'fire or a fall')
    const line = resultLine({ version: 'new', valid: false, invalid: ['stall'], outcome: 'DIED', rods: 3, seconds: 90, kills: 4, apples: 1, beef: 2, damage: { small_fireball: 10 }, cause: 'slain' })
    assert(/INVALID \(stall\) DIED rods 3\/9.*cause: slain/.test(line), line)
  })

  if (req('./goals/nether').blazeFight) await require('./check-fight')(R, req, test)
  else console.log('--   no blazeFight in this version: its fight is not tried offline')

  console.log(failed.length ? `CHECK ${version}: ${failed.length} failed` : `CHECK ${version}: all passed`)
  process.exit(failed.length ? 1 : 0)
}
