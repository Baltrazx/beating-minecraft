// Server console of the test server mc-dev: written straight into the container's stdin over the Docker
// socket. Also usable from a shell: node dev/server-console.js "time set day"
const http = require('http')

const CONTAINER = process.env.ARENA_CONTAINER || 'c6a8f43c-c760-4b00-803f-b62faf5f5c0e' // mc-dev in the panel

let socket = null
let opening = null

function open () {
  opening ??= new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: '/var/run/docker.sock',
      method: 'POST',
      path: `/containers/${CONTAINER}/attach?stream=1&stdin=1`,
      headers: { Connection: 'Upgrade', Upgrade: 'tcp' }
    })
    req.on('upgrade', (res, s) => {
      socket = s
      s.on('error', () => {})
      s.on('close', () => { socket = null; opening = null })
      s.unref() // must not keep a test script alive
      resolve()
    })
    req.on('response', (res) => { opening = null; reject(new Error(`docker attach: ${res.statusCode}`)) })
    req.on('error', (err) => { opening = null; reject(err) })
    req.end()
  })
  return opening
}

async function send (...commands) {
  await open()
  for (const command of commands) await new Promise((resolve) => socket.write(`${command}\n`, resolve))
}

module.exports = { send, CONTAINER }

if (require.main === module) send(...process.argv.slice(2)).then(() => setTimeout(() => process.exit(0), 200))
