// The search runs here, off the thread that ticks the physics.
const { parentPort, workerData } = require('worker_threads')
const { Grid } = require('../world/grid')
require('../../mods').install(workerData.version, { folder: workerData.mods }) // before anything reads the game's data
const { table } = require('../world/blocks')
const { revive } = require('../goals')
const { search } = require('./search')
const { warmup } = require('./warmup')

const grid = new Grid()
const current = new Int32Array(workerData.current) // id of the request still wanted
const blocks = table(workerData.version)

warmup(blocks, () => Atomics.load(current, 0) !== 0)

parentPort.on('message', (message) => {
  switch (message.type) {
    case 'column':
      grid.setColumn(message.cx, message.cz, message.column)
      break
    case 'section': {
      const column = grid.column(message.cx, message.cz)
      if (column) column.sections[message.s] = message.section
      break
    }
    case 'unload':
      grid.deleteColumn(message.cx, message.cz)
      break
    case 'clear':
      grid.clear()
      break
    case 'search': {
      const { id } = message
      if (Atomics.load(current, 0) !== id) return
      let result
      try {
        const goal = revive(message.goal, null)
        result = search(grid, blocks, { start: message.start, goal, rules: message.rules }, () => Atomics.load(current, 0) !== id,
          message.early ? (first) => parentPort.postMessage({ id, result: first }) : null)
      } catch (err) {
        result = { status: 'error', steps: [], reason: err.stack }
      }
      parentPort.postMessage({ id, result })
      break
    }
  }
})
