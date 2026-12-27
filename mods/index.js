// Mods for the bot, the pathfinder and the viewer. See README.md, and docs/plan-mods.md for how it works.
//
// The library reads no settings: whoever uses it says where the modded server's folder is, with
// mod-data.json (written there by the companion mod) and mods/*.jar.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const FORMAT = 2 // of mod-data.json

// what the companion mod wrote down
function readData (folder) {
  const file = path.join(folder, 'mod-data.json')
  if (!fs.existsSync(file)) throw new Error(`Mods are switched on, but ${file} is missing: start the server once with the companion mod (mods/companion/build.sh)`)
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (data.format !== FORMAT) throw new Error(`${file} has format ${data.format}, this code reads ${FORMAT}: build the companion mod again (mods/companion/build.sh) and restart the server`)
  return data
}

const jarsIn = (folder) => fs.readdirSync(path.join(folder, 'mods')).filter((f) => f.endsWith('.jar')).sort().map((f) => path.join(folder, 'mods', f))

const modsKey = (folder) => jarsIn(folder).filter((f) => !f.endsWith('beater-companion.jar')).map((f) => `${path.basename(f)}:${fs.statSync(f).size}`).join(' ')
// says which mods these are and what is known of their looks (mods/client), to notice that the
// viewer's pictures are of something else
function keyOf (folder) {
  const looks = path.join(folder, 'mod-looks.json')
  return modsKey(folder) + (fs.existsSync(looks) ? ` looks:${crypto.createHash('sha256').update(fs.readFileSync(looks)).digest('hex').slice(0, 16)}` : '')
}

let installed = null

// Adds the mods to minecraft-data. That object exists once per process and everything reads it
// (mineflayer, prismarine-*, our pathfinder, the viewer's build), so once is enough: call it
// before the first other use, in every process and worker thread.
//   folder: of the server. Without one nothing happens and the game is the plain one
// Returns { folder, data }, null without mods.
function install (version, { folder } = {}) {
  if (!folder) return null
  folder = path.resolve(folder)
  if (installed) {
    if (installed.folder !== folder) throw new Error(`This process already has the mods of ${installed.folder}`)
    return installed
  }
  const data = readData(folder)
  require('./registry').extend(require('minecraft-data')(version), data)
  return (installed = { folder, data })
}

// ---- what single mods need beyond the general: { window: { entries, choose, ... } } by namespace ----
const adapters = new Map([['waystones', require('./adapters/waystones')]])
const registerAdapter = (namespace, windows) => adapters.set(namespace, windows)
// for a window like "waystones:waystone_selection"
function adapterOf (type) {
  const [namespace, window] = `${type}`.split(':')
  return adapters.get(namespace)?.[window]
}

// ---- recipes that are not made in a window: type -> async (bot, job), see by-hand.js ----
const byHand = (...args) => require('./making/by-hand').byHand(...args)
const makers = new Map([['farmersdelight:cutting', byHand], ['minecraft:campfire_cooking', byHand]])
const registerMaker = (type, make) => makers.set(type, make)

module.exports = {
  install,
  // what install() put in, or null
  get installed () { return installed },
  registerAdapter,
  adapterOf,
  makers,
  registerMaker,
  byHand,
  jarsIn,
  modsKey,
  keyOf,
  // an open window of a mod in the form the pages show
  describe: (...args) => require('./describe').describe(...args),
  // loaded only where there is a bot
  attach: (bot) => require('./connection/plugin').attach(bot),
  openWindow: (...args) => require('./connection/plugin').openWindow(...args)
}
