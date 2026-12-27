// Builds everything the viewer pages need into web-viewer/dist (or DIST_DIR):
//   node web-viewer/build/index.js                 assets (first time or with --assets) and the page scripts
//   node web-viewer/build/index.js --assets-only   only the assets, as the running server does it for new mods
//   node web-viewer/build/index.js --windows-only  the same assets with the windows of mods made again (mods/refine)
const fs = require('fs')
const path = require('path')
const esbuild = require('esbuild')
const { assets } = require('./sources/assets')

const dist = path.resolve(process.env.DIST_DIR || path.join(__dirname, '..', 'dist'))
const out = path.join(dist, 'assets')
const { version, mods: folder } = require('../../shared/config')
const mods = require('../../mods')
mods.install(version, { folder })
const { BUSY, lock, fresh, swap } = require('./swap')
const missing = require('./missing')

async function buildAssets () {
  if (!lock(dist)) {
    console.error('Another build of the assets is running')
    process.exit(BUSY)
  }
  const out = fresh(dist)
  await require('./steps/blocks')(out, version)
  const models = await require('./steps/item-models')(out, version)
  await require('./steps/icons')(out, version, models)
  require('./steps/mobs')(out)
  require('./steps/mod-mobs').build(out, version)
  await require('./steps/extras')(out, version)
  const source = assets(version)
  fs.mkdirSync(path.join(out, 'hud'), { recursive: true })
  for (const [from, to] of [['heart/container', 'heart_container'], ['heart/full', 'heart_full'], ['heart/half', 'heart_half'],
    ['food_empty', 'food_empty'], ['food_full', 'food_full'], ['food_half', 'food_half'],
    ['armor_empty', 'armor_empty'], ['armor_full', 'armor_full'], ['armor_half', 'armor_half']]) {
    fs.copyFileSync(source.find(`gui/sprites/hud/${from}.png`), path.join(out, 'hud', `${to}.png`))
  }
  fs.mkdirSync(path.join(out, 'misc'), { recursive: true })
  fs.copyFileSync(source.find('entity/experience/experience_orb.png'), path.join(out, 'misc', 'experience_orb.png'))
  fs.copyFileSync(source.find('entity/fishing/fishing_hook.png'), path.join(out, 'misc', 'fishing_hook.png'))
  fs.mkdirSync(path.join(out, 'destroy'), { recursive: true })
  for (let n = 0; n < 10; n++) fs.copyFileSync(source.find(`blocks/destroy_stage_${n}.png`), path.join(out, 'destroy', `destroy_stage_${n}.png`))
  for (const layer of ['humanoid', 'humanoid_leggings']) {
    fs.cpSync(source.find(`entity/equipment/${layer}`), path.join(out, 'equipment', layer), { recursive: true })
  }
  // armour of mods, named after its material as the game's own
  for (const [file, picture] of require('./sources/mod-files').equipment()) {
    fs.mkdirSync(path.dirname(path.join(out, 'equipment', file)), { recursive: true })
    fs.writeFileSync(path.join(out, 'equipment', file), picture)
  }
  missing.write(out)
  swap(dist)
}

async function buildWindows () {
  if (!lock(dist)) {
    console.error('Another build of the assets is running')
    process.exit(BUSY)
  }
  // nothing to add to, or pictures of other mods: the next build has the windows anyway
  if (!fs.existsSync(path.join(out, 'mods.json')) || modsChanged()) return console.log('The pictures are not of these mods, their next build takes the windows with it')
  const next = fresh(dist)
  fs.cpSync(out, next, { recursive: true, filter: (from) => !['windows', 'mods.json', 'stamp.json'].includes(path.relative(out, from)) })
  await require('./sources/mod-files').windows(next, JSON.parse(fs.readFileSync(path.join(out, 'mods.json'), 'utf8')).blocks)
  swap(dist)
}

// other mods than the pictures were made for
function modsChanged () {
  if (!mods.installed) return false
  try { return JSON.parse(fs.readFileSync(path.join(out, 'mods.json'), 'utf8')).key !== mods.keyOf(folder) } catch { return true }
}

async function main () {
  if (process.argv.includes('--assets-only')) return buildAssets()
  if (process.argv.includes('--windows-only')) return buildWindows()
  if (process.argv.includes('--assets') || !fs.existsSync(path.join(out, 'mobs.json')) || !fs.existsSync(path.join(out, 'items3d.json')) || modsChanged()) await buildAssets()
  else if (!fs.existsSync(path.join(out, 'hanging.json')) || !fs.existsSync(path.join(out, 'hud', 'air.png')) || !fs.existsSync(path.join(out, 'game', 'entity', 'banner'))) await require('./steps/extras')(out, version)
  await esbuild.build({
    entryPoints: { dashboard: path.join(__dirname, '..', 'client', 'dashboard.js'), arena: path.join(__dirname, '..', 'client', 'arena.js'), worker: path.join(__dirname, '..', 'client', 'terrain', 'worker.js') },
    outdir: dist,
    // the ES module build of three (its CommonJS one is deprecated)
    plugins: [{
      name: 'three-esm',
      setup: (build) => build.onResolve({ filter: /^three$/ }, () => ({ path: path.join(path.dirname(require.resolve('three')), 'three.module.js') }))
    }],
    bundle: true,
    format: 'iife',
    minify: true,
    sourcemap: false,
    target: 'es2022',
    legalComments: 'linked',
    logLevel: 'warning'
  })
  // the pages and their fonts last, so they never ask for a script that is not there yet
  fs.cpSync(path.join(__dirname, '..', 'public'), dist, { recursive: true })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
