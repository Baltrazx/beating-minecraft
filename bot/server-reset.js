// Wipes the world of the bot's Pelican server and starts it again with a new seed.
// Needs PELICAN_URL, PELICAN_KEY and PELICAN_SERVER; without them nothing is ever reset.
const crypto = require('crypto')
const { ping } = require('minecraft-protocol')
const config = require('../shared/config')

const { PELICAN_URL, PELICAN_KEY, PELICAN_SERVER } = process.env
const enabled = !!(PELICAN_URL && PELICAN_KEY && PELICAN_SERVER)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function api (path, { body, text } = {}) {
  const res = await fetch(`${PELICAN_URL}/api/client/servers/${PELICAN_SERVER}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${PELICAN_KEY}`,
      Accept: 'application/json',
      'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json'
    },
    body: typeof body === 'object' ? JSON.stringify(body) : body,
    signal: AbortSignal.timeout(30000)
  })
  if (!res.ok) throw new Error(`Pelican ${path.split('?')[0]}: HTTP ${res.status}`)
  if (text) return res.text()
  return res.status === 204 ? null : res.json()
}

const serverState = async () => (await api('/resources')).attributes.current_state

async function until (check, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(2000)) {
    if (await check().catch(() => false)) return true
  }
  return false
}

const offline = async () => await serverState() === 'offline'
const answers = () => ping({ host: config.host, port: config.port, closeTimeout: 5000 }).then(() => true)

// Returns the new seed. `phase` reports progress for the dashboard.
async function reset (phase) {
  phase('Stopping the Minecraft server')
  await api('/power', { body: { signal: 'stop' } })
  if (!await until(offline, 90)) {
    await api('/power', { body: { signal: 'kill' } })
    if (!await until(offline, 30)) throw new Error('The server will not stop')
  }

  phase('Deleting the old world, picking a new seed')
  const properties = await api('/files/contents?file=server.properties', { text: true })
  const level = properties.match(/^level-name=(.*)$/m)?.[1].trim() || 'world'
  // never anything but a plain folder next to the server jar
  if (!/^[\w-]+$/.test(level)) throw new Error(`Unexpected level-name: ${level}`)
  await api('/files/delete', { body: { root: '/', files: [level] } })
  const seed = String(crypto.randomBytes(8).readBigInt64BE())
  await api('/files/write?file=server.properties', { body: properties.replace(/^level-seed=.*$/m, `level-seed=${seed}`) })

  phase('Generating the new world, server starting')
  await api('/power', { body: { signal: 'start' } })
  if (!await until(answers, 300)) throw new Error('The server does not answer after starting')
  return seed
}

module.exports = { enabled, reset }
