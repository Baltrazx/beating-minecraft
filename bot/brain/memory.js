const fs = require('fs')
const path = require('path')
const { dataDir } = require('../../shared/config')

// Facts that must survive restarts (portal positions, progress flags).
const file = path.join(dataDir, 'state.json')
let memory = {}
try { memory = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}

module.exports = {
  get: (key) => memory[key],
  set (key, value) {
    memory[key] = value
    fs.mkdirSync(dataDir, { recursive: true })
    fs.writeFileSync(file, JSON.stringify(memory, null, 2))
  },
  // everything here is about one world
  clear () {
    memory = {}
    fs.rmSync(file, { force: true })
  }
}
