const { session, start } = require('./bot')
const startWeb = require('./web/server')

startWeb(session)
start()

process.on('unhandledRejection', (err) => console.error('unhandled', err))
