const EventEmitter = require('events')

// Everything the bot "thinks", for the console and the dashboard.
const log = new EventEmitter()
log.entries = []

log.add = (level, text) => {
  const last = log.entries[log.entries.length - 1]
  if (last && last.text === text) return
  const entry = { time: Date.now(), level, text }
  log.entries.push(entry)
  if (log.entries.length > 200) log.entries.shift()
  console.log(`[${level}] ${text}`)
  log.emit('entry', entry)
}
log.think = (text) => log.add('think', text)
log.warn = (text) => log.add('warn', text)

module.exports = log
