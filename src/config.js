const config = require('../config.json')

const env = process.env
module.exports = {
  ...config,
  host: env.MC_HOST || config.host,
  port: Number(env.MC_PORT || config.port),
  username: env.MC_USERNAME || config.username,
  auth: env.MC_AUTH || config.auth,
  webPort: Number(env.WEB_PORT || config.webPort),
  dataDir: env.DATA_DIR || require('path').join(__dirname, '..', 'data'),
  // the built dashboard; a second copy can be developed next to the running one
  distDir: require('path').resolve(env.DIST_DIR || require('path').join(__dirname, '..', 'dist'))
}
