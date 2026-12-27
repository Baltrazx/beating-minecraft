// Gives a mineflayer bot what it needs on a modded server:
//   bot.mods.window          the open window of a mod as the companion describes it, or null
//   bot.mods.meaning         what mods/refine knows about it (names and roles of slots...), or null
//   bot.mods.slots(role)     numbers of its slots for 'input', 'fuel', 'output'... by that
//   bot.mods.send(channel, data)   a packet of a mod
//   bot.mods.choose(name)    clicks an entry of the open window that is not a slot, by adapter
//   bot.mods.make(item, { block, count, timeout })   makes it in a device, see make.js
//   bot.mods.recipes(item)   the recipes for that
//   event 'modWindow'        the description of the window is there or changed
// attach(bot) right after createBot, before the connection is up.
const library = require('..')
const { maker } = require('../making/make')

// how a mod loader connects: { handshake, channels, opened }. Another one is another file.
const LOADERS = { fabric: () => require('./fabric') }
const WINDOW = 'beater:window' // of the companion mod

function attach (bot) {
  const client = bot._client
  if (!library.installed) throw new Error('Call install() before attach()')
  const { data, folder } = library.installed
  const loader = LOADERS[data.loader ?? 'fabric']?.()
  if (!loader) throw new Error(`No connection for the mod loader ${data.loader}`)
  const menus = new Map(Object.entries(data.ids['minecraft:menu'] ?? {}).map(([name, id]) => [id, name]))
  let known = null // read when it is first asked for
  const mods = bot.mods = {
    window: null,
    folder,
    // which block states this server uses for the mods and where they come from, for the viewer
    layout: {
      folder,
      first: Math.min(...data.blocks.map((b) => b.min)),
      size: data.states,
      blocks: Object.fromEntries(data.blocks.map((b) => [b.name, [b.min, b.max - b.min + 1]]))
    },
    get meaning () { return (known ??= require('../refine/store').windows(folder))[mods.window?.type] ?? null },
    slots: (role) => Object.entries(mods.meaning?.slots ?? {}).filter(([, s]) => s.role === role).map(([i]) => Number(i)),
    send: (channel, body) => client.write('custom_payload', { channel, data: body }),
    adapter: library.adapterOf,
    // the rows of the open window that are no slots, see adapters
    entries: () => mods.window ? (mods.adapter(mods.window.type)?.entries?.(mods.window) ?? []) : [],
    choose (match) {
      const entry = mods.entries().find((e) => typeof match === 'function' ? match(e) : e.label === match)
      if (!entry) throw new Error(`Nothing called ${match} in the window`)
      mods.adapter(mods.window.type).choose(mods, entry)
      return entry
    }
  }
  Object.assign(mods, maker(bot, { open: (block) => openWindow(bot, block), get window () { return mods.window }, get meaning () { return mods.meaning } }, data, library.makers))
  loader.handshake(client, {
    data,
    channels: [...loader.channels, WINDOW],
    onError (err) {
      bot.emit('error', err)
      bot.end('mod data')
    }
  })

  // A window of a mod: mineflayer has to be told how many slots it has, which only the contents
  // say. They come right after, so the opening waits for them.
  let waiting = null
  const emit = client.emit
  client.emit = function (name, packet, ...rest) {
    if (name === 'open_window' && menus.has(packet.inventoryType)) {
      waiting = { ...packet, inventoryType: menus.get(packet.inventoryType) }
      return true
    }
    const result = emit.call(this, name, packet, ...rest)
    if (name === 'window_items' && waiting?.windowId === packet.windowId) {
      const own = packet.items.length >= 36 // no slots of the player: a window without items
      const open = { ...waiting, slotCount: own ? packet.items.length - 36 : packet.items.length }
      waiting = null
      // closing copies the player's slots back: without any in the window they must be the real ones
      if (!own) bot.once('windowOpen', (window) => { for (let i = 0; i < 36; i++) window.slots[window.inventoryStart + i] = bot.inventory.slots[bot.inventory.inventoryStart + i] })
      emit.call(this, 'open_window', open)
    }
    return result
  }

  client.on('custom_payload', ({ channel, data: body }) => {
    waiting = loader.opened(channel, body) ?? waiting
    if (channel === WINDOW) {
      const window = JSON.parse(body.toString('utf8'))
      // what its slots take is only said once
      if (window.slots && mods.window?.id === window.id) window.takes ??= mods.window.takes
      mods.window = window.slots ? window : null
      if (mods.window) setRight(bot.currentWindow, mods.window)
      bot.emit('modWindow', mods.window)
    }
  })
  client.on('respawn', () => { waiting = null })
  // mineflayer forgets what was moved if the server closes the window
  bot.on('windowClose', (window) => {
    if (window.inventoryStart + 36 > window.slots.length) return
    for (let i = 0; i < 36; i++) {
      const item = window.slots[window.inventoryStart + i]
      const slot = bot.inventory.inventoryStart + i
      if (item) item.slot = slot
      if (bot.inventory.slots[slot] !== item) bot.inventory.updateSlot(slot, item)
    }
  })
}

// mineflayer has a list of where the player's slots start, and it is wrong for some (smithing table)
function setRight (window, { id, slots, takes }) {
  const first = slots.findIndex((s) => s.own)
  if (window?.id !== id || first < 0 || window.inventoryStart === first || !slots.slice(first, first + 36).every((s) => s.own)) return
  window.inventoryEnd += first - window.inventoryStart
  window.inventoryStart = first
  window.hotbarStart = first + 27
  // it also takes for granted that they come last, and refuses clicks behind them
  if (first + 36 < slots.length) {
    const plain = window.acceptClick
    window.acceptClick = function (click) {
      if (click.slot < 0 || click.slot >= slots.length || click.mode > 1) return plain.call(this, click)
      return click.mode === 0 ? this.mouseClick(click) : [] // where a shift click goes, the server says
    }
  }
  window.craftingResultSlot = takes?.findIndex((t) => t?.only?.length === 0) ?? -1
}

// opens the window of a block and waits until it is known
async function openWindow (bot, block, timeout = 4000) {
  const { promise, resolve, reject } = Promise.withResolvers()
  const done = (window) => window && resolve(window)
  bot.on('modWindow', done)
  const timer = setTimeout(() => reject(new Error(`${block.name} opened no window`)), timeout)
  try {
    await Promise.all([bot.activateBlock(block), promise])
    return await promise
  } finally {
    clearTimeout(timer)
    bot.off('modWindow', done)
  }
}

module.exports = { attach, openWindow }
