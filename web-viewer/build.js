// Builds everything the viewer pages need into web-viewer/dist (or DIST_DIR):
//   node web-viewer/build.js          assets (first time or with --assets) and the page scripts
const fs = require('fs')
const path = require('path')
const esbuild = require('esbuild')
const { assets } = require('./build/assets')

const dist = path.resolve(process.env.DIST_DIR || path.join(__dirname, 'dist'))
const out = path.join(dist, 'assets')
const { version } = require('../config.json')

async function buildAssets () {
  await require('./build/blocks')(out, version)
  const models = await require('./build/itemmodels')(out, version)
  await require('./build/icons')(out, version, models)
  require('./build/mobs')(out)
  await require('./build/extras')(out, version)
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
}

async function main () {
  if (process.argv.includes('--assets') || !fs.existsSync(path.join(out, 'mobs.json')) || !fs.existsSync(path.join(out, 'items3d.json'))) await buildAssets()
  else if (!fs.existsSync(path.join(out, 'hanging.json')) || !fs.existsSync(path.join(out, 'hud', 'air.png')) || !fs.existsSync(path.join(out, 'game', 'entity', 'banner'))) await require('./build/extras')(out, version)
  await esbuild.build({
    entryPoints: { dashboard: path.join(__dirname, 'client/dashboard.js'), arena: path.join(__dirname, 'client/arena.js'), worker: path.join(__dirname, 'client/worker.js') },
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
  fs.cpSync(path.join(__dirname, 'public'), dist, { recursive: true })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
