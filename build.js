// prismarine-viewer comes straight from GitHub without its generated files, so we create them here:
// textures and block models (once), then the worker and our dashboard code with its webpack setup.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const webpack = require('webpack')

const viewer = path.dirname(require.resolve('prismarine-viewer/package.json'))
// DIST_DIR builds a copy next to the one the running dashboard serves
const { distDir: dist } = require('./src/config')

if (!fs.existsSync(path.join(viewer, 'public', 'textures'))) {
  console.log('Erzeuge Texturen (einmalig, dauert ein paar Minuten)')
  execFileSync(process.execPath, [path.join(viewer, 'viewer', 'prerender.js')], { stdio: 'inherit' })
}

// Some mob models assume a smaller texture than the file really has (zombie, husk, sheep, ...),
// which puts parts of the body on empty areas. Take the height from the file.
const modelFile = path.join(viewer, 'viewer/lib/entity/entities.json')
const models = require(modelFile)
for (const model of Object.values(models)) {
  for (const [key, geometry] of Object.entries(model.geometry)) {
    const png = path.join(viewer, 'public', `${model.textures[key]}.png`.replace('textures/', 'textures/1.16.4/'))
    // undo a broken value from earlier builds
    if (geometry.textureheight === null) delete geometry.textureheight
    // models without a size (player) use the default, leave them alone
    if (!png.includes('/entity/') || !fs.existsSync(png) || !(geometry.texturewidth >= 32)) continue
    const header = fs.readFileSync(png).subarray(16, 24)
    geometry.textureheight = geometry.texturewidth * header.readUInt32BE(4) / header.readUInt32BE(0)
  }
}
fs.writeFileSync(modelFile, JSON.stringify(models))

require('./scripts/mob-models')(dist)
require('./scripts/block-textures')(dist, viewer)

// heart and hunger icons for the HUD
const assets = require('minecraft-assets')('1.21.9').directory
fs.mkdirSync(path.join(dist, 'hud'), { recursive: true })
for (const [from, to] of [['heart/container', 'heart_container'], ['heart/full', 'heart_full'], ['heart/half', 'heart_half'],
  ['food_empty', 'food_empty'], ['food_full', 'food_full'], ['food_half', 'food_half']]) {
  fs.copyFileSync(path.join(assets, 'gui/sprites/hud', `${from}.png`), path.join(dist, 'hud', `${to}.png`))
}

// armor textures for the player model
for (const layer of ['humanoid', 'humanoid_leggings']) {
  fs.cpSync(path.join(assets, 'entity/equipment', layer), path.join(dist, 'equipment', layer), { recursive: true })
}

const [pageConfig, workerConfig] = require(path.join(viewer, 'webpack.config.js'))
const configs = [
  {
    ...pageConfig,
    entry: './src/web/client/main.js',
    output: { path: dist, filename: 'dashboard.js' },
    resolve: { ...pageConfig.resolve, alias: { canvas: path.join(__dirname, 'src/web/client/canvas.js') } }
  },
  { ...workerConfig, entry: path.join(viewer, 'viewer/lib/worker.js'), output: { path: dist, filename: 'worker.js' } }
].map((config) => ({
  ...config,
  context: __dirname,
  performance: false,
  // Bedrock data is never needed and would make the bundles more than 100 MB bigger
  externals: [
    (req, cb) => /minecraft-data\/data\/bedrock\/.*\.json$/.test(req.request) ? cb(null, 'var []') : cb(),
    ...config.externals
  ]
}))

webpack(configs, (err, stats) => {
  if (err || stats.hasErrors()) {
    console.error(err || stats.toString('errors-only'))
    process.exit(1)
  }
  // the page and its fonts last, so they never ask for a script that is not there yet
  fs.cpSync(path.join(__dirname, 'src/web/public'), dist, { recursive: true })
})
