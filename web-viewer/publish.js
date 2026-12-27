// The viewer's hook into a bot process. Each bot reports its own state to a viewer server on this
// machine: its position every physics tick, the chunks it already has, entities, inventory, goal and
// thoughts. Nothing is ever read back from the server, so no browser can reach the bot or the game.
//
//   require('<repo>/web-viewer/publish').attach(bot)   shows a bot on the test arena page
//
// createContext() (bot/context.js) already does this, so test scripts need nothing.
// Without a running viewer server this does next to nothing. VIEWER=off switches it off.
const net = require('net')
const util = require('util')
const zlib = require('zlib')
const nbt = require('prismarine-nbt')
const { Vec3 } = require('vec3')
const path = require('path')
const { writeJson, writeChunk } = require('./protocol')

const ARENA_PORT = Number(process.env.VIEWER_ARENA_FEED || 3011)
const DASHBOARD_PORT = Number(process.env.VIEWER_DASHBOARD_FEED || 3010)
const OFF = process.env.VIEWER === 'off'

const ENTITY_RANGE = 64
const BACKLOG_SKIP = 4 << 20 // a server that does not keep up misses ticks
const BACKLOG_DROP = 48 << 20
const MAP_LIMIT = 256 // maps kept to be shown in item frames, 16 KB each

const bot_ = (file) => path.join(__dirname, '..', 'bot', file)
// parts of the bot that are only reported when the running script uses them: loading them here
// would have side effects
const loaded = (file) => {
  try { return require.cache[require.resolve(bot_(file))]?.exports } catch { return null }
}
const round = (v) => Math.round(v * 1000) / 1000

// some test scripts only print their stages ("STAGE nether"), so keep the last one
let stage = null
let watchingConsole = false
function watchConsole () {
  if (watchingConsole) return
  watchingConsole = true
  const print = console.log
  console.log = function (...args) {
    if (typeof args[0] === 'string' && args[0].includes('STAGE ')) stage = /\bSTAGE (\w+)/.exec(util.format(...args))?.[1] ?? stage
    return print.apply(this, args)
  }
}

// A connection to one viewer server, opened again whenever it breaks.
function createLink (port, onConnect) {
  let socket = null
  let timer = null
  let closed = false
  const link = {
    up: false,
    get backlog () { return socket?.writableLength ?? 0 },
    send (message) {
      if (!link.up) return
      if (socket.writableLength > BACKLOG_DROP) return socket.destroy()
      writeJson(socket, message)
    },
    chunk (meta, parts) {
      if (!link.up) return
      if (socket.writableLength > BACKLOG_DROP) return socket.destroy()
      writeChunk(socket, meta, parts)
    },
    close () {
      closed = true
      clearTimeout(timer)
      link.up = false
      socket?.end()
    }
  }
  function open () {
    socket = net.connect(port, '127.0.0.1')
    socket.setNoDelay(true)
    socket.unref() // must never keep a test script alive
    socket.on('connect', () => {
      link.up = true
      onConnect()
    })
    socket.on('data', () => {}) // one way only
    socket.on('error', () => {})
    socket.on('close', () => {
      link.up = false
      if (closed) return
      timer = setTimeout(open, 2000)
      timer.unref()
    })
  }
  open()
  return link
}

const itemOf = (i) => (i && i.name && i.name !== 'air') ? i.name : null

// a chat component (names) as plain text
function plain (value) {
  if (value == null) return null
  if (typeof value === 'string') return value
  if (value.value !== undefined) return plain(value.value)
  if (value.text !== undefined) return plain(value.text) + (value.extra ? plain(value.extra) : '')
  if (Array.isArray(value)) return value.map(plain).join('')
  return value[''] !== undefined ? plain(value['']) : null
}

// what the metadata says about an entity's looks and pose
function metaOf (bot, e) {
  const keys = bot.registry.entitiesByName[e.name]?.metadataKeys
  if (!keys || !e.metadata) return {}
  const get = (key) => {
    const i = keys.indexOf(key)
    return i < 0 ? undefined : e.metadata[i]
  }
  const shared = get('shared_flags') ?? 0
  const living = get('living_entity_flags') ?? 0
  const pose = get('pose')
  const meta = {}
  if (shared & 0x20) meta.invisible = true
  if (shared & 0x02 || pose === 5) meta.sneaking = true
  if (living & 1) meta.using = true
  if (living & 2) meta.offhand = true
  if (pose === 2) meta.sleeping = true
  if (shared & 0x80 || pose === 1) meta.gliding = true
  // swimming, or crawling on where there is no room to stand up again
  if (pose === 3) meta.swimming = true
  if (pose === 7) meta.dying = true
  if (get('baby')) meta.baby = true
  const wool = get('wool')
  if (wool !== undefined) {
    meta.color = wool & 15
    if (wool & 16) meta.sheared = true
  }
  // foxes, rabbits and mooshrooms call theirs the type
  const variant = get('variant') ?? (/^(fox|rabbit|mooshroom)$/.test(e.name) ? get('type') : undefined)
  if (variant !== undefined) meta.variant = typeof variant === 'object' ? variant.holderId ?? variant.id : variant
  if (get('type_variant') !== undefined) meta.type = get('type_variant')
  if (get('size') !== undefined) meta.size = get('size')
  if (get('villager_data')) meta.profession = get('villager_data').profession ?? get('villager_data').villagerProfession
  if (e.name === 'wolf' || e.name === 'cat') {
    if ((get('flags') ?? 0) & 4) meta.tame = true
    if (Number(get('anger_end_time') ?? -1) > (bot.time?.age ?? 0)) meta.angry = true
  }
  if (get('chest')) meta.chest = true
  if (e.name === 'shulker') meta.color = get('color') ?? 16
  if (e.name === 'enderman' && get('carry_state')) meta.carry = get('carry_state')
  if (get('is_charging')) meta.charging = true
  if (get('is_powered')) meta.powered = true
  if (get('puff_state')) meta.puff = get('puff_state')
  // 0 is up and walking, then rolling up, hiding, unrolling
  if (get('armadillo_state')) meta.roll = Number(get('armadillo_state'))
  // which way a frame or painting faces (0 down, 1 up, 2 north, 3 south, 4 west, 5 east)
  if (e.name === 'painting' || e.name.endsWith('item_frame')) meta.facing = get('direction') ?? e.objectData ?? 3
  if (e.name.endsWith('item_frame') && get('rotation')) meta.turn = get('rotation')
  if (get('paddle_left')) meta.paddleLeft = true
  if (get('paddle_right')) meta.paddleRight = true
  return meta
}

// what a sign says or a banner shows, from its block entity; null for every other one
function signOf (tag) {
  if (!tag) return null
  try {
    const value = nbt.simplify(tag)
    if (value.front_text) {
      const side = (text) => text && {
        lines: (text.messages ?? []).slice(0, 4).map((m) => String(plain(m) ?? '').slice(0, 90)),
        color: text.color ?? 'black',
        glow: !!text.has_glowing_text
      }
      return { front: side(value.front_text), back: side(value.back_text) }
    }
    if (value.patterns) return { patterns: value.patterns.slice(0, 16).map((p) => [`${p.pattern?.asset_id ?? p.pattern}`.replace('minecraft:', ''), p.color]) }
  } catch {} // a broken one is not shown
  return null
}

// the skin the server sent for a player, if it did (offline players have none)
function skinOf (bot, username) {
  const skin = bot.players?.[username]?.skinData
  return skin?.url ? { url: skin.url, slim: skin.model === 'slim' } : undefined
}

function entityInfo (bot, e, vehicle, paintings) {
  const info = { id: e.id, name: e.name, height: e.height, width: e.width }
  if (e.type === 'player') {
    info.username = e.username
    info.uuid = e.uuid
    info.skin = skinOf(bot, e.username)
  }
  try {
    const meta = metaOf(bot, e)
    if (e.name === 'painting') {
      // the variant is a number in the server's registry; the page knows the vanilla order if the
      // names never passed by here (attached after logging in)
      const value = e.metadata?.[bot.registry.entitiesByName.painting.metadataKeys.indexOf('painting_variant')]
      const id = value?.variantId ?? value ?? 0
      if (paintings[id]) meta.art = paintings[id]
      else if (typeof id === 'number') meta.artId = id
    }
    if (Object.keys(meta).length) info.meta = meta
    // saddles have an equipment slot of their own
    if (e.equipment?.[6] || e.equipment?.[7]) (info.meta ||= {}).saddle = true
    const keys = bot.registry.entitiesByName[e.name]?.metadataKeys
    const health = keys && e.metadata?.[keys.indexOf('health')]
    if (typeof health === 'number') info.hp = Math.ceil(health)
    const name = keys && plain(e.metadata?.[keys.indexOf('custom_name')])
    if (name) info.label = name.slice(0, 40)
    if (vehicle !== undefined) info.vehicle = vehicle
    if (e.name === 'item_frame' || e.name === 'glow_item_frame') {
      const held = e.metadata?.[keys.indexOf('item')]
      info.item = itemOf(held && bot.registry.items[held.itemId])
      const map = held?.components?.find((c) => c.type === 'map_id')
      if (map) info.map = map.data
    }
    if (e.name === 'item') info.item = itemOf(e.getDroppedItem())
    if (e.equipment?.some(Boolean)) info.equip = e.equipment.map(itemOf)
    // falling blocks carry their block state in the spawn data
    if (e.name === 'falling_block') info.state = e.objectData ?? e.data
  } catch {} // a broken item must not stop the report
  return info
}

// How long each bot has been at it and how often it died, for its tile. Kept per name for as long
// as this process runs, so that a reconnect does not start the count again.
const runs = new Map()
function runOf (name) {
  if (!runs.has(name)) runs.set(name, { since: Date.now(), deaths: 0 })
  return runs.get(name)
}

function createPublisher (port, role) {
  let bot = null
  let unwatch = null
  let dimension = null
  let seed = '' // of the game world, to tell one world from another
  let trades = null // of the villager window: { window, list }
  const sent = new Map() // entity id -> { key, info }
  // Who rides what, from the server's own packets: entity.vehicle and bot.vehicle of mineflayer stay
  // set after getting out, and a leash counts as riding there.
  const riding = new Map() // passenger id -> vehicle id
  const recheck = new Set() // entities whose info has to be looked at at once
  const dismount = (vehicle) => {
    for (const [passenger, on] of riding) {
      if (on !== vehicle) continue
      riding.delete(passenger)
      recheck.add(passenger)
    }
  }
  const queue = [] // columns still to be sent from the bot's memory
  let tickNumber = 0
  let lastPhysics = 0
  let lastState = ''
  let lastInfo = {}
  let paintings = [] // the server's painting variants, by number
  let session = null
  const maps = new Map() // id -> { data, dirty }

  const link = createLink(port, () => resync())

  function hello () {
    if (bot?.username) link.send({ t: 'hello', name: bot.username, version: bot.version, role })
    else if (role === 'main') link.send({ t: 'hello', name: null, role })
  }

  function world (force) {
    if (!bot?.game?.dimension) return
    const key = `${bot.game.dimension}/${bot.game.minY}/${bot.game.height}/${seed}`
    if (!force && key === dimension) return
    dimension = key
    sent.clear()
    link.send({ t: 'world', dimension: `${bot.game.dimension}`.replace('minecraft:', ''), minY: bot.game.minY ?? 0, height: bot.game.height ?? 256, version: bot.version, seed, mods: bot.mods?.layout })
  }

  // everything from the start, for a new connection or a new bot
  function resync () {
    if (!link.up) return
    lastState = ''
    lastInfo = {}
    dimension = null
    sent.clear()
    queue.length = 0
    hello()
    link.send({ t: 'map', reset: true })
    for (const map of maps.values()) map.dirty = true
    const log = require(bot_('records/log'))
    if (log.entries.length) link.send({ t: 'thoughts', list: log.entries.slice(-100).map(visible) })
    if (events.length) link.send({ t: 'events', list: events })
    lastDebug = ''
    world(true)
    const columns = bot?.world?.getColumns() ?? []
    const here = bot?.entity?.position
    if (here) columns.sort((a, b) => Math.hypot(a.chunkX * 16 - here.x, a.chunkZ * 16 - here.z) - Math.hypot(b.chunkX * 16 - here.x, b.chunkZ * 16 - here.z))
    for (const c of columns) queue.push([Number(c.chunkX), Number(c.chunkZ)])
    state()
    slow()
  }

  // a few columns at a time, so that the physics ticks stay on time
  function drain () {
    if (!queue.length || !link.up || link.backlog > BACKLOG_SKIP) return
    const start = process.hrtime.bigint()
    while (queue.length && process.hrtime.bigint() - start < 2000000n) { // 2 ms
      const [x, z] = queue.shift()
      const column = bot?.world?.getColumn(x, z)
      if (!column) continue
      try {
        const light = column.dumpLight()
        sendColumn(x, z, column.dump(), light)
        sendSigns(x, z, Object.entries(column.blockEntities ?? {}).map(([key, tag]) => [...key.split(',').map(Number), tag]))
      } catch {}
    }
  }

  // block data exactly as the game server sends it, light as separate 2048 byte sections
  function sendColumn (x, z, data, light, lightOnly) {
    const sky = light.skyLight ?? []
    const block = light.blockLight ?? []
    link.chunk({
      t: lightOnly ? 'light' : 'chunk',
      x,
      z,
      masks: [light.skyLightMask, light.blockLightMask, light.emptySkyLightMask, light.emptyBlockLightMask],
      sky: sky.length
    }, [data, ...[...sky, ...block].map((s) => Buffer.from(s))])
  }

  // signs and banners of a column, or one of them; list: [x and z within the column, y, z, nbt]
  function sendSigns (x, z, list, one) {
    const signs = []
    for (const [lx, y, lz, tag] of list) {
      const sign = signOf(tag)
      if (sign) signs.push([x * 16 + lx, y, z * 16 + lz, sign])
    }
    if (signs.length) link.send({ t: 'signs', x, z, list: signs, one })
  }

  // the pictures of maps arrive in pieces: kept whole, and passed on a little later
  function drawMap (p) {
    let map = maps.get(p.itemDamage)
    if (!map) {
      if (maps.size >= MAP_LIMIT) maps.delete(maps.keys().next().value)
      maps.set(p.itemDamage, map = { data: Buffer.alloc(16384), dirty: false })
    }
    if (!p.columns) return
    for (let row = 0; row < p.rows; row++) {
      Buffer.from(p.data).copy(map.data, (p.y + row) * 128 + p.x, row * p.columns, (row + 1) * p.columns)
    }
    map.dirty = true
  }

  function sendMaps () {
    if (!link.up || link.backlog > BACKLOG_SKIP) return
    for (const [id, map] of maps) {
      if (!map.dirty) continue
      map.dirty = false
      link.send({ t: 'map', id, data: zlib.deflateSync(map.data).toString('base64') })
    }
  }

  function visible (entry) {
    return { time: entry.time, level: entry.level, text: require(bot_('records/history')).clean(entry.text) }
  }
  const thought = (entry) => link.up && link.send({ t: 'thought', entry: visible(entry) })

  // ---- what happens ----
  let swung = false
  let lastDeath = null
  const events = [] // the last few, sent again after a reconnect
  function event (kind, text) {
    const entry = { time: Date.now(), kind, text: String(text).slice(0, 200) }
    events.push(entry)
    if (events.length > 50) events.shift()
    link.send({ t: 'event', entry })
  }

  // the path, the goal and what is being worked on, for the debug overlays
  let path = []
  let attacked = null
  let attackedAt = 0
  let placed = null
  let placedAt = 0
  let lastDebug = ''
  function debug () {
    if (!link.up || !bot?.entity) return
    const goal = bot.pathfinder?.goal
    const message = {
      t: 'debug',
      // our pathfinder says what is left of its path; the old one's events already carry that
      path: (bot.pathfinder?.route?.() ?? path).slice(0, 200).map((n) => [round(n.x), round(n.y), round(n.z)]),
      goal: goal && Number.isFinite(goal.x) && Number.isFinite(goal.z) ? [goal.x, goal.y ?? null, goal.z] : null,
      target: Date.now() - attackedAt < 3000 ? attacked : null,
      placed: Date.now() - placedAt < 1500 ? placed : null
    }
    const text = JSON.stringify(message)
    if (text === lastDebug) return
    lastDebug = text
    link.send(message)
  }

  // calls of the bot worth showing are passed on by wrapping them once
  function wrap (next, name, before) {
    const original = next[name]
    if (typeof original !== 'function') return () => {}
    const wrapped = function (...args) {
      try { before(...args) } catch {}
      return original.apply(this, args)
    }
    next[name] = wrapped
    return () => { if (next[name] === wrapped) next[name] = original }
  }

  function watchEvents (next, on) {
    on(next, 'entityHurt', (e) => {
      if (!link.up) return
      if (e === next.entity) link.send({ t: 'hurt', id: -1 })
      else if (sent.has(e.id)) link.send({ t: 'hurt', id: e.id })
    })
    on(next, 'entityDead', (e) => link.up && sent.has(e.id) && link.send({ t: 'dead', id: e.id }))
    let health = null
    on(next, 'health', () => {
      if (health !== null && next.health < health - 0.5) event('damage', `Took ${Math.round((health - next.health) * 10) / 10} damage, ${Math.ceil(next.health)} HP left`)
      health = next.health
    })
    on(next, 'death', () => {
      runOf(next.username).deaths++
      link.send({ t: 'dead', id: -1 })
      event('death', lastDeath ?? 'Died')
      lastDeath = null
    })
    on(next, 'messagestr', (text) => {
      const own = next.username
      if (!own || !text.startsWith(`${own} `)) return
      if (/has (made the advancement|completed the challenge|reached the goal)/.test(text)) return event('advancement', text)
      if (/was |died|drowned|burned|fell|blew up|hit the ground|went up in flames|tried to swim|starved|suffocated|withered|froze|experienced/.test(text)) {
        lastDeath = text
        // the message can come after the death
        const recent = events.findLast((e) => e.kind === 'death' && Date.now() - e.time < 3000)
        if (recent) {
          recent.text = text
          link.send({ t: 'events', list: events })
        }
      }
    })
    on(next, 'path_update', (result) => { path = result.path ?? [] })
    on(next, 'path_reset', () => { path = [] })
    on(next, 'path_stop', () => { path = [] })
    on(next, 'goal_reached', () => { path = [] })
  }

  // ---- every physics tick ----
  let dug = null
  let dugAt = 0
  let dugFor = 0
  function tick (steps = 1) {
    tickNumber += steps
    if (!link.up) return
    drain()
    const self = bot?.entity
    if (!self || link.backlog > BACKLOG_SKIP) return
    const { position, yaw, pitch } = self
    const flags = (self.onGround ? 1 : 0) | (bot.controlState?.sneak ? 2 : 0) | (self.isInWater ? 4 : 0) | (bot.heldItem ? 8 : 0) | (bot.usingHeldItem ? 16 : 0) | (bot.isSleeping ? 32 : 0) | (self.swimming || self.low ? 64 : 0) | (self.elytraFlying ? 128 : 0)
    const message = { t: 'k', n: tickNumber, p: [round(position.x), round(position.y), round(position.z)], y: round(yaw), x: round(pitch), f: flags }
    if (swung) {
      message.s = 1
      swung = false
    }
    const vehicle = riding.get(self.id)
    if (vehicle !== undefined) message.v = vehicle
    const target = bot.targetDigBlock
    if (target) {
      if (dug !== target) {
        dug = target
        dugAt = tickNumber
        try { dugFor = Math.max(1, bot.digTime(target) / 50) } catch { dugFor = 20 }
      }
      const at = target.position
      message.d = [at.x, at.y, at.z, round(Math.min(1, (tickNumber - dugAt) / dugFor))]
    } else dug = null

    const moved = []
    const added = []
    const gone = []
    const seen = new Set()
    for (const id in bot.entities) {
      const e = bot.entities[id]
      if (e === self || !e.position || !e.name) continue
      const p = e.position
      const dx = p.x - position.x
      const dz = p.z - position.z
      if (dx * dx + dz * dz > ENTITY_RANGE * ENTITY_RANGE) continue
      seen.add(e.id)
      let known = sent.get(e.id)
      // equipment and item stacks arrive after the entity itself, so look again now and then
      // players switch items and raise shields quickly, so they are looked at more often
      if (!known || recheck.delete(e.id) || (tickNumber + e.id) % (e.type === 'player' || e.name.endsWith('boat') || e.name.endsWith('raft') ? 4 : 20) === 0) {
        const info = entityInfo(bot, e, riding.get(e.id), paintings)
        const text = JSON.stringify(info)
        if (!known) sent.set(e.id, known = { key: '', info: '' })
        if (known.info !== text) {
          known.info = text
          added.push(info)
        }
      }
      const x = round(p.x); const y = round(p.y); const z = round(p.z)
      const body = round(e.yaw ?? 0); const head = round(e.headYaw ?? e.yaw ?? 0)
      const key = `${x},${y},${z},${body},${head}`
      if (key !== known.key) {
        known.key = key
        moved.push([e.id, x, y, z, body, head, round(e.pitch ?? 0)])
      }
    }
    for (const id of sent.keys()) {
      if (seen.has(id)) continue
      sent.delete(id)
      gone.push(id)
    }
    if (added.length) message.a = added
    if (moved.length) message.e = moved
    if (gone.length) message.g = gone
    link.send(message)
  }

  // ---- what the bot has and does ----
  function goal () {
    const ctxGoal = bot?.viewerGoal
    if (ctxGoal) return String(ctxGoal)
    const active = loaded('brain/planner')?.status.goals.find((g) => g.state === 'active')
    if (active) return active.title
    // stages named on the command line; a script with options (the benchmarks) names none that way
    const args = process.argv.slice(2)
    const plan = args.some((a) => a.startsWith('-')) ? '' : args.filter((a) => a !== bot?.username && /^[a-z]+$/.test(a)).join(' → ')
    return stage ? (plan && plan !== stage ? `${stage} (plan: ${plan})` : stage) : plan || null
  }

  function containers (history) {
    const known = loaded('records/containers')
    if (!known || !bot?.entity) return []
    const slot = (i) => history.slot(bot, i)
    return known.list(bot).map((c) => ({
      ...c,
      input: c.input && slot(c.input),
      fuel: c.fuel && slot(c.fuel),
      fuelUsed: c.fuelUsed && slot(c.fuelUsed),
      output: c.output && slot(c.output),
      product: c.product && slot(c.product)
    }))
  }

  // the inventory with what is left of tools and armour
  function equipped (history) {
    const inventory = history.inventory(bot)
    const wear = (slot, item) => {
      if (slot && item?.maxDurability && item.durabilityUsed) slot.left = Math.round(Math.max(0, 1 - item.durabilityUsed / item.maxDurability) * 100) / 100
    }
    const slots = bot.inventory.slots
    inventory.armor.forEach((slot, i) => wear(slot, slots[5 + i]))
    inventory.main.forEach((slot, i) => wear(slot, slots[9 + i]))
    inventory.hotbar.forEach((slot, i) => wear(slot, slots[36 + i]))
    wear(inventory.offhand, slots[45])
    // a loaded crossbow looks different
    const held = inventory.hotbar[bot.quickBarSlot]
    if (held && bot.heldItem?.components?.some((c) => c.type === 'charged_projectiles' && (c.data?.projectiles ?? c.data)?.length)) held.charged = true
    return inventory
  }

  const ARMOR = { leather: [1, 3, 2, 1], golden: [2, 5, 3, 1], chainmail: [2, 5, 4, 1], iron: [2, 6, 5, 2], diamond: [3, 8, 6, 3], netherite: [3, 8, 6, 3], turtle: [2, 0, 0, 0], copper: [2, 4, 3, 1] }
  function armorPoints () {
    return [5, 6, 7, 8].reduce((sum, n, i) => sum + (ARMOR[bot.inventory.slots[n]?.name.split('_')[0]]?.[i] ?? 0), 0)
  }

  function effects () {
    return Object.values(bot.entity.effects ?? {}).map((e) => ({ name: bot.registry.effects[e.id]?.displayName ?? `effect ${e.id}`, level: e.amplifier + 1 }))
  }

  // the chest, crafting table, villager or other window the bot has open
  function openWindow (history) {
    const window = bot.currentWindow
    if (!window) return null
    const type = `${window.type}`.replace('minecraft:', '')
    if (type.includes(':')) return bot.mods?.window ? { mod: true, ...require('../mods/describe').describe(bot.mods, `${window.title ?? ''}`) } : null
    return {
      type,
      // the title of a plain container says what it is: a barrel, an ender chest, ...
      name: /container\.([a-z_]+)/.exec(JSON.stringify(window.title ?? ''))?.[1],
      slots: window.slots.slice(0, Math.min(window.inventoryStart ?? 0, 90)).map((i) => history.slot(bot, i)),
      trades: type === 'merchant' && trades?.window === window.id ? trades.list : undefined
    }
  }

  function readTrades (packet) {
    const Item = require('prismarine-item')(bot.registry)
    const history = require(bot_('records/history'))
    const item = (raw) => raw ? history.slot(bot, Item.fromNotch(raw)) : null
    trades = {
      window: packet.windowId,
      list: packet.trades.slice(0, 20).map((t) => ({
        first: item(t.inputItem1),
        second: item(t.inputItem2),
        result: item(t.outputItem),
        uses: t.nbTradeUses,
        max: t.maximumNbTradeUses,
        disabled: !!t.tradeDisabled
      }))
    }
  }

  // what falls on the bot while it rains: nothing in dry places, snow in cold ones
  function precipitation () {
    try {
      const p = bot.entity.position
      const biome = bot.registry.biomes[bot.world.getBiome(p)]
      if (biome?.has_precipitation === false) return 'none'
      return biome && biome.temperature - Math.max(0, p.y - 80) * 0.00125 < 0.15 ? 'snow' : 'rain'
    } catch {
      return 'rain'
    }
  }

  let lastGoal = null
  let goalSince = 0
  function state () {
    if (!link.up) return
    const current = bot?.entity ? goal() : lastGoal
    if (current !== lastGoal) {
      if (current) event('stage', lastGoal ? `${current} (after ${Math.round((Date.now() - goalSince) / 1000)} s of ${lastGoal})` : current)
      lastGoal = current
      goalSince = Date.now()
    }
    const history = require(bot_('records/history'))
    let s = { online: false }
    if (bot?.entity && bot.game?.dimension) {
      const p = bot.entity.position
      s = {
        online: true,
        name: bot.username,
        run: { ...runOf(bot.username) },
        mode: bot.game.gameMode,
        health: bot.health,
        food: bot.food,
        xp: bot.experience?.level,
        xpProgress: bot.experience?.progress,
        pos: [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)],
        dimension: `${bot.game.dimension}`.replace('minecraft:', ''),
        time: Math.floor((bot.time?.timeOfDay ?? 6000) / 200) * 200,
        rain: !!bot.isRaining,
        precipitation: bot.isRaining ? precipitation() : undefined,
        moon: bot.time?.moonPhase ?? 0,
        uuid: bot.player?.uuid ?? bot._client?.uuid,
        skin: skinOf(bot, bot.username),
        window: openWindow(history),
        ...equipped(history),
        air: bot.oxygenLevel,
        armorPoints: armorPoints(),
        effects: effects(),
        bosses: (bot.bossBars ?? []).map((b) => ({ title: `${b.title}`, health: b.health, color: b.color })),
        goal: current,
        goalSince: current ? goalSince : null,
        containers: containers(history)
      }
    }
    if (role === 'main') {
      const stats = loaded('records/stats')?.stats
      const planner = loaded('brain/planner')
      const resetting = session?.resetting
      s.resetting = resetting ? { text: history.clean(resetting.text), since: resetting.since } : null
      s.world = stats?.world
      s.goals = planner?.status.goals ?? []
      try {
        const brief = s.online ? loaded('brain/commentary')?.brief() : null
        // error texts and thoughts are public: no paths or addresses
        if (brief) s.brief = { ...brief, why: brief.why && history.clean(brief.why), now: brief.now && { ...brief.now, text: history.clean(brief.now.text) } }
      } catch {} // the report goes on without it
    }
    const text = JSON.stringify(s)
    if (text === lastState) return
    lastState = text
    link.send({ t: 'state', state: s })
  }

  // the dashboard's slower numbers
  function slow () {
    if (role !== 'main' || !link.up) return
    const history = require(bot_('records/history'))
    const stats = loaded('records/stats')?.stats
    const send = (name, value) => {
      const text = JSON.stringify(value)
      if (lastInfo[name] === text) return
      lastInfo[name] = text
      link.send({ t: name, value })
    }
    if (stats) {
      const record = history.current()
      const tools = bot?.entity
        ? [bot.heldItem, ...[5, 6, 7, 8, 45].map((n) => bot.inventory.slots[n])]
            .filter((i) => i?.maxDurability)
            .map((i) => ({ label: i.displayName, left: i.maxDurability - (i.durabilityUsed || 0), max: i.maxDurability }))
        : []
      send('info', {
        stats: { ...stats, lastDeaths: undefined },
        tools,
        run: { ...stats.run, splits: record?.id === stats.run.startedAt ? record.splits : {}, partial: !!record?.partial }
      })
    }
    const stall = loaded('brain/stall')
    if (stall) {
      try { send('weak', stall.summary()) } catch {} // a broken record must not take the page down
    }
  }

  function watch (next) {
    unwatch?.()
    bot = next
    const listeners = []
    const on = (emitter, event, listener) => {
      emitter.on(event, listener)
      listeners.push(() => emitter.removeListener(event, listener))
    }
    next.setMaxListeners(next.getMaxListeners() + 4) // ours, without a warning
    // sent once while logging in, before anything else is ready
    paintings = []
    maps.clear()
    if (next._client) {
      on(next._client, 'map', (packet) => {
        try { drawMap(packet) } catch {} // a broken one is not shown
      })
      on(next._client, 'registry_data', (p) => {
        if (/painting_variant$/.test(p.id)) paintings = p.entries.map((entry) => entry.key.replace('minecraft:', ''))
      })
    }
    let changes = []
    const flush = () => {
      if (changes.length) link.send({ t: 'b', l: changes })
      changes = []
    }
    const install = () => {
      if (bot !== next) return
      const client = next._client
      on(client, 'set_passengers', ({ entityId, passengers }) => {
        dismount(entityId)
        for (const id of passengers) {
          riding.set(id, entityId)
          recheck.add(id)
        }
      })
      on(client, 'entity_destroy', ({ entityIds }) => {
        for (const id of entityIds) {
          riding.delete(id)
          dismount(id)
        }
      })
      // the server says again who sits on what
      on(client, 'login', () => riding.clear())
      on(client, 'respawn', () => riding.clear())
      const spawned = (packet) => { seed = String(packet.worldState?.hashedSeed ?? packet.hashedSeed ?? '') }
      on(client, 'login', (p) => { spawned(p); hello(); world() })
      on(client, 'respawn', (p) => { spawned(p); world() })
      on(client, 'trade_list', (p) => {
        try { readTrades(p) } catch {} // a broken item must not stop the report
      })
      // a chest is often open for a moment only, so say so at once; after the bot's own handlers
      const window = () => setImmediate(() => {
        try { if (bot === next) state() } catch {}
      })
      on(next, 'windowOpen', window)
      on(next, 'windowClose', window)
      on(next, 'modWindow', window)
      on(client, 'block_break_animation', (p) => {
        if (link.up && p.entityId !== next.entity?.id) link.send({ t: 'crack', id: p.entityId, p: [p.location.x, p.location.y, p.location.z], stage: p.destroyStage > 9 ? -1 : p.destroyStage })
      })
      // lids of chests and shulker boxes: a block event, not a block state
      on(client, 'block_action', (p) => {
        if (!link.up || p.byte1 !== 1) return
        const { x, y, z } = p.location
        if (/chest$|shulker_box$/.test(next.blockAt(new Vec3(x, y, z), false)?.name ?? '')) link.send({ t: 'lid', p: [x, y, z], open: p.byte2 > 0 })
      })
      // the plugins have added their calls by now
      listeners.push(wrap(next, 'swingArm', () => { swung = true }))
      // attack() swings the arm with a function of its own, not through bot.swingArm
      listeners.push(wrap(next, 'attack', (target, swing = true) => { swung ||= swing; attacked = target.id; attackedAt = Date.now() }))
      listeners.push(wrap(next, 'placeBlock', (on, face) => { placed = [on.position.x + face.x, on.position.y + face.y, on.position.z + face.z]; placedAt = Date.now() }))
      // forwarding the server's own bytes costs the bot nothing
      on(client, 'map_chunk', (p) => {
        if (!link.up) return
        sendColumn(p.x, p.z, p.chunkData, p)
        sendSigns(p.x, p.z, (p.blockEntities ?? []).map((e) => [e.x, e.y, e.z, e.nbtData]))
      })
      on(client, 'tile_entity_data', (p) => {
        const at = p.location
        if (link.up && at) sendSigns(at.x >> 4, at.z >> 4, [[at.x & 15, at.y, at.z & 15, p.nbtData]], true)
      })
      on(client, 'update_light', (p) => link.up && sendColumn(p.chunkX, p.chunkZ, Buffer.alloc(0), p, true))
      on(next, 'chunkColumnUnload', (p) => link.up && link.send({ t: 'unload', x: p.x >> 4, z: p.z >> 4 }))
      on(next, 'blockUpdate', (old, block) => {
        if (!link.up || !block?.position || old?.stateId === block.stateId) return
        if (!changes.length) setImmediate(flush)
        changes.push(block.position.x, block.position.y, block.position.z, block.stateId)
      })
      on(next, 'entitySwingArm', (e) => link.up && sent.has(e.id) && link.send({ t: 'swing', id: e.id }))
    }
    if (next.world) install()
    else next.once('inject_allowed', () => process.nextTick(install))
    on(next, 'physicsTick', () => {
      lastPhysics = Date.now()
      tick()
    })
    on(next, 'spawn', () => { hello(); world() })
    watchEvents(next, on)
    const debugging = setInterval(debug, 250)
    debugging.unref()
    listeners.push(() => clearInterval(debugging))
    riding.clear()
    on(next, 'end', () => { if (bot === next) stop() })
    // bots without physics (or waiting for their first chunks) are still reported
    const idle = setInterval(() => Date.now() - lastPhysics > 400 && tick(4), 200)
    const often = setInterval(() => { state(); sendMaps() }, 500)
    const seldom = setInterval(slow, 2000)
    for (const t of [idle, often, seldom]) t.unref()
    unwatch = () => {
      unwatch = null
      listeners.forEach((remove) => remove())
      clearInterval(idle)
      clearInterval(often)
      clearInterval(seldom)
    }
    resync()
  }

  function stop () {
    unwatch?.()
    bot = null
    queue.length = 0
    sent.clear()
    dimension = null
    lastState = ''
    if (role === 'main') state()
    else link.close()
  }

  return {
    watch,
    thought,
    // the dashboard also reports while there is no bot, for instance during a world reset
    session (next) {
      session = next
      const timer = setInterval(() => {
        if (bot) return
        state()
        slow()
      }, 1000)
      timer.unref()
    }
  }
}

const publishers = new Set()
let watchingLog = false
function watchLog () {
  if (watchingLog) return
  watchingLog = true
  require(bot_('records/log')).on('entry', (entry) => publishers.forEach((p) => p.thought(entry)))
}

// Show a bot on the test arena page.
function attach (bot) {
  if (OFF || bot.viewerFeed) return
  watchConsole()
  watchLog()
  const publisher = createPublisher(ARENA_PORT, 'arena')
  bot.viewerFeed = publisher
  publishers.add(publisher)
  bot.once('end', () => publishers.delete(publisher))
  publisher.watch(bot)
}

// The bot of the public dashboard: one connection that outlives reconnects and world resets.
// `session` emits 'bot' for every new mineflayer bot.
function session (emitter) {
  if (OFF) return
  watchLog()
  const publisher = createPublisher(DASHBOARD_PORT, 'main')
  publishers.add(publisher)
  publisher.session(emitter)
  emitter.on('bot', (bot) => {
    bot.viewerFeed = publisher
    publisher.watch(bot)
  })
}

module.exports = attach
module.exports.attach = attach
module.exports.session = session
