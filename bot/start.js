const { session, start } = require('./session')
const viewer = require('../web-viewer/publish')

// the dashboard is a process of its own: node web-viewer/server/index.js dashboard
viewer.session(session)
start()

process.on('unhandledRejection', (err) => console.error('unhandled', err))
