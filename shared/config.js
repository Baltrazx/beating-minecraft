const path = require('path')
const config = require('../config.json')

const env = process.env
const root = path.join(__dirname, '..')
const mods = env.MODS ?? config.mods
module.exports = {
  ...config,
  host: env.MC_HOST || config.host,
  port: Number(env.MC_PORT || config.port),
  username: env.MC_USERNAME || config.username,
  auth: env.MC_AUTH || config.auth,
  webPort: Number(env.WEB_PORT || config.webPort),
  dataDir: env.DATA_DIR || path.join(root, 'data'),
  // folder of the modded server, null for the plain game (see mods/README.md)
  mods: mods ? path.resolve(root, mods) : null
}
