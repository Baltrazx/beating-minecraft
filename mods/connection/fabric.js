// The part of the connection a client with Fabric does before it may join: say which channels it
// understands, and take the server's list of ids. Knows no mod.
const { reader } = require('./packet-buffer')

const OPEN = 'fabric-menu-api-v1:open_screen'

const text = (names) => Buffer.from(names.join('\0'))

// the server's ids: Map "minecraft:block" -> Map "waystones:warp_plate" -> 1178
function readRegistries (data) {
  const r = reader(data)
  const registries = new Map()
  const space = (s) => s || 'minecraft'
  for (let n = r.varint(); n > 0; n--) {
    const namespace = space(r.string())
    for (let m = r.varint(); m > 0; m--) {
      const ids = new Map()
      registries.set(`${namespace}:${r.string()}`, ids)
      r.byte() // whether the registry may be missing on a client
      let last = 0
      for (let g = r.varint(); g > 0; g--) {
        const owner = space(r.string())
        for (let bulk = r.varint(); bulk > 0; bulk--) {
          let id = last + r.varint() - 1
          for (let k = r.varint(); k > 0; k--) ids.set(`${owner}:${r.string()}`, ++id)
          last = id
        }
      }
    }
  }
  return registries
}

// stale data would show wrong blocks and walk through walls: say so instead
function compare (registries, data) {
  for (const [registry, list] of [['minecraft:block', data.blocks], ['minecraft:item', data.items]]) {
    const ids = registries.get(registry) ?? new Map()
    const known = new Map(list.map((e) => [e.name, e.id]))
    for (const { name, id } of list) if (ids.get(name) !== id) return `${name} is ${ids.get(name)} on the server, ${id} in mod-data.json`
    for (const [name] of ids) if (!name.startsWith('minecraft:') && !known.has(name)) return `${name} is not in mod-data.json`
  }
  return null
}

// channels: what this client wants to receive
function handshake (client, { channels, data, onError }) {
  client.on('ping', (packet) => { if (client.state === 'configuration') client.write('pong', { id: packet.id }) })
  client.on('custom_payload', ({ channel, data: body }) => {
    if (channel === 'minecraft:register' && client.state === 'configuration') {
      const names = Array.isArray(body) ? body : body.toString().split('\0') // minecraft-protocol reads this one itself
      if (!names.includes('beater:hello')) return onError(new Error('The server does not have the companion mod (mods/companion/build.sh)'))
      client.write('custom_payload', { channel: 'beater:hello', data: Buffer.alloc(0) })
    }
    if (channel === 'minecraft:register') client.write('custom_payload', { channel, data: text(client.state === 'configuration' ? ['fabric:registry/sync', ...(data.channels ?? [])] : channels) })
    if (channel === 'fabric:registry/sync') {
      const wrong = compare(readRegistries(body), data)
      if (wrong) return onError(new Error(`Mod data does not fit the server (${wrong}): restart the server to write it again`))
      client.write('custom_payload', { channel: 'fabric:registry/sync/complete', data: Buffer.alloc(0) })
    }
  })
}

// Windows with data of their own are opened by a packet of Fabric's. Returns what the game's own
// packet would say, null if this is another one.
function opened (channel, body) {
  if (channel !== OPEN) return null
  const r = reader(body)
  return { inventoryType: r.string(), windowId: r.varint(), windowTitle: r.component() }
}

module.exports = { channels: [OPEN], handshake, opened, readRegistries, compare }
