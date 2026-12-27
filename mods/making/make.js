// Makes an item in a device of any mod, or of the game: finds the recipe, opens the block, puts the
// things into the slots, waits, takes the result. Clicks like a player and only in what is open.
// Never guesses: what it cannot be sure of, or what a window cannot do, is an error that says why.
const { match, Unsure } = require('./slots')

const REACH = 5 // blocks from the eyes
const STILL = 6000 // ms without any change in the window: it does not run
const TOLD = 400 // ms until the server's own view of the window is here after a click
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

class CannotMake extends Error {
  constructor (message, reason) {
    super(message)
    this.reason = reason // for programs: no-recipe, no-device, missing, unsure, busy, no-window, stuck, full
  }
}
const cannot = (reason, message) => { throw new CannotMake(message, reason) }

// `making` of mod-data.json, with what is asked often
function index (making) {
  const byResult = new Map(); const byType = new Map()
  const add = (map, key, r) => map.has(key) ? map.get(key).push(r) : map.set(key, [r])
  for (const r of making.recipes ?? []) {
    add(byType, r.type, r)
    if (r.read !== 'no') for (const id of new Set(r.results.map((x) => x.item))) add(byResult, id, r)
  }
  return { byResult, byType, types: making.types ?? {}, fuels: making.fuels ?? {} }
}

// Which items go in, times `rounds`: { items: [id for each ingredient] } or { missing: [ingredient] }.
// have: { item: count }. Ingredients with fewer choices first
function choose (recipe, have, rounds = 1) {
  const left = { ...have }; const items = []; const missing = []
  const order = recipe.ingredients.map((x, i) => [x, i]).sort(([a], [b]) => a.items.length - b.items.length)
  for (const [x, i] of order) {
    const need = (x.count ?? 1) * rounds
    const id = x.items.filter((id) => (left[id] ?? 0) >= need).sort((a, b) => left[b] - left[a])[0]
    if (id === undefined) missing.push(x)
    else { items[i] = id; left[id] -= need }
  }
  return missing.length ? { missing } : { items, left }
}

// Enough to burn, with some to spare as devices differ; what is left is taken back
function fuelFor (fuels, have, ticks, stackOf) {
  const ways = Object.entries(have).filter(([id, n]) => n && fuels[id] && stackOf(id) > 1)
    .map(([id, n]) => ({ id: Number(id), count: Math.min(n, stackOf(id), Math.ceil(ticks * 2 / fuels[id])), burns: fuels[id] }))
    .filter((w) => w.count * w.burns >= ticks)
  return ways.sort((a, b) => a.count * a.burns - b.count * b.burns)[0] ?? null
}

function maker (bot, mods, data, makers) {
  const all = index(data.making ?? {})
  const { registry } = bot
  const label = (id) => registry.items[id]?.displayName ?? `item ${id}`
  const words = (ids) => ids.slice(0, 3).map(label).join(' or ') + (ids.length > 3 ? ' or ...' : '')
  const stackOf = (id) => registry.items[id]?.stackSize ?? 64

  // while a window is open what the server says is in it: the bot's own idea of a click can be wrong
  const held = () => (mods.window ? mods.window.slots.filter((s) => s.own && s.item).map((s) => ({ type: idOf(s.item), count: s.count })) : bot.inventory.items())
    .reduce((sum, i) => { sum[i.type] = (sum[i.type] ?? 0) + i.count; return sum }, {})
  const idOf = (name) => registry.itemsByName[name.replace(/^minecraft:/, '')]?.id

  // all recipes for an item, by name or number
  function recipes (item) {
    const id = typeof item === 'number' ? item : (registry.itemsByName[item] ?? registry.itemsByName[`${item}`.replace(/^minecraft:/, '')])?.id
    if (id === undefined) cannot('no-recipe', `There is no item ${item}`)
    return (all.byResult.get(id) ?? []).map((r) => ({ ...r, result: r.results.find((x) => x.item === id), devices: all.types[r.type].devices.map((d) => d.replace(/^minecraft:/, '')) }))
  }

  function find (devices) {
    const eyes = bot.entity.position.offset(0, 1.62, 0)
    const ids = devices.map((d) => registry.blocksByName[d]?.id).filter((id) => id !== undefined)
    const [at] = bot.findBlocks({ matching: ids, maxDistance: REACH + 1, count: 16 }).filter((p) => p.offset(0.5, 0.5, 0.5).distanceTo(eyes) <= REACH)
    return at && bot.blockAt(at)
  }

  async function make (item, { block, count = 1, timeout } = {}) {
    const ways = recipes(item)
    if (typeof item === 'number') item = registry.items[item].name
    if (!ways.length) cannot('no-recipe', `No known recipe makes ${item} in a device (plain crafting is bot.craft)`)
    const plain = ways.filter((r) => r.type !== 'minecraft:crafting')
    if (!plain.length) cannot('no-recipe', `${item} is only made in a crafting grid`)
    const known = plain.filter((r) => r.devices.length)
    const inHand = known.flatMap((r) => r.devices)
    if (inHand.length && inHand.every((d) => !registry.blocksByName[d])) cannot('no-device', `${[...new Set(inHand)].join(' or ')} is an item, no block: ${known[0].type} is not done in a window`)
    const usable = block ? plain.filter((r) => !r.devices.length || r.devices.includes(block.name)) : known
    if (!usable.length) cannot('no-device', block ? `${block.name} does not make ${item}, that is ${[...new Set(known.flatMap((r) => r.devices))].join(' or ') || 'not known'}` : `It is not known which block does ${plain[0].type}: say it with { block }`)
    block ??= find(usable.flatMap((r) => r.devices))
    if (!block) cannot('no-device', `No ${[...new Set(usable.flatMap((r) => r.devices))].join(' or ')} within reach`)

    const have = held()
    const here = usable.filter((r) => !r.devices.length || r.devices.includes(block.name)).map((recipe) => {
      const rounds = Math.ceil(count / recipe.result.count)
      return { recipe, rounds, ...choose(recipe, have, rounds) }
    })
    const ready = here.filter((w) => w.items)
    if (!ready.length) {
      const [{ missing, rounds }] = here.sort((a, b) => a.missing.length - b.missing.length)
      cannot('missing', `Not in the inventory for ${item}: ${missing.map((m) => `${(m.count ?? 1) * rounds} ${words(m.items)}`).join(', ')}`)
    }
    // better one that needs nothing but items
    const way = ready.find((w) => !needs(w.recipe)) ?? ready[0]
    if (way.items.some((id, i) => (way.recipe.ingredients[i].count ?? 1) * way.rounds > stackOf(id))) cannot('missing', `${count} ${item} are more than fit in at once`)
    const job = { ...way, count, block, timeout, have: held }
    const own = makers.get(way.recipe.type)
    if (own) return own(bot, job)
    return inWindow(item, job)
  }

  // what a recipe says beyond items, as its data has it
  const needs = (r) => Object.entries({ ...r.fluids, ...r.energy, ...r.other }).map(([k, v]) => `${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ').slice(0, 200)

  async function inWindow (item, { recipe, rounds, items, left, count, block, timeout }) {
    const kind = all.types[recipe.type]
    const hints = (needs(recipe) ? ` The recipe also says: ${needs(recipe)}.` : '') + (kind.mentions?.length ? ` The device's code mentions: ${kind.mentions.join(', ')}.` : '')
    try { await mods.open(block) } catch (err) {
      cannot('no-window', `${block.name} opened no window. ${recipe.type} is probably done in the world (by clicking the block with the things), which needs code of its own: registerMaker('${recipe.type}', ...)`)
    }
    const id = bot.currentWindow?.id
    const wanted = recipe.result.item
    const put = [] // slots we put something into
    let slots
    try {
      const window = mods.window
      if (window.slots.filter((s) => s.own).length < 36) cannot('unsure', `The window of ${block.name} does not show the inventory`)
      try { slots = match(window, { recipe, type: all.byType.get(recipe.type), fuels: all.fuels, meaning: mods.meaning }) } catch (err) {
        if (err instanceof Unsure) cannot('unsure', `Not sure about the slots of ${block.name}: ${err.message}`)
        throw err
      }
      const device = [...slots.inputs, ...slots.results]
      if (device.some((s) => window.slots[s.index].item)) cannot('busy', `Something is in ${block.name} already`)

      // what else it takes is made sure of before anything is moved
      const box = recipe.container?.find((c) => (left[c] ?? 0) >= count)
      const rest = recipe.result.remainder
      if (!recipe.container && rest !== undefined && slots.spare(rest).length && !((left[rest] ?? 0) >= count)) cannot('missing', `${label(recipe.result.item)} probably comes out into ${count} ${label(rest)}, which is not in the inventory`)
      if (recipe.container && box === undefined) cannot('missing', `${recipe.id} needs ${count} ${words(recipe.container)} to be put into`)
      const boxSlot = box === undefined ? null : slotFor(slots, box, 'container')
      let tool = null
      if (recipe.tool) {
        const id = recipe.tool.find((t) => left[t]) ?? cannot('missing', `${recipe.id} needs a tool in the device: ${words(recipe.tool)}`)
        tool = { id, slot: slotFor(slots, id, 'tool') }
        if (window.slots[tool.slot.index].item) cannot('busy', `Something is in the slot for the tool of ${block.name} already`)
      }
      if (box !== undefined) left[box] -= count
      let fuel = null
      if (slots.fuel && !window.slots[slots.fuel.index].item) {
        fuel = fuelFor(Object.fromEntries(Object.entries(all.fuels).filter(([f]) => slots.fuel.takes(Number(f)))), left, (recipe.time ?? 200) * rounds, stackOf)
        if (!fuel) cannot('missing', `No fuel in the inventory for ${block.name}`)
      }

      const before = held()[wanted] ?? 0
      const goes = async (slot, what, n) => { put.push(slot.index); await place(slot.index, what, n, block) }
      for (const [i, slot] of slots.inputs.entries()) await goes(slot, items[i], (recipe.ingredients[i].count ?? 1) * rounds)
      if (boxSlot) await goes(boxSlot, box, count)
      if (tool) await goes(tool.slot, tool.id, 1)
      if (fuel) await goes(slots.fuel, fuel.id, fuel.count)

      const started = Date.now()
      const limit = timeout ?? (recipe.time ? recipe.time * 50 * 1.5 * rounds + 10000 : 60000)
      let last = ''; let moved = Date.now(); let runs = false; let boxed = !!boxSlot
      while ((held()[wanted] ?? 0) - before < count) {
        if (bot.currentWindow?.id !== id) cannot('stuck', `The window of ${block.name} was closed`)
        const there = mods.window?.slots ?? []
        for (const s of slots.results) if (there[s.index]?.item && !there[s.index].locked) await takeBack(s.index)
        const ready = slots.results.find((s) => there[s.index]?.locked && idOf(there[s.index].item) === wanted)
        if (ready && !boxed) {
          // finished, but it only comes out in what is left of it afterwards
          if (rest === undefined) cannot('missing', `${label(wanted)} is ready, but has to be put into something nobody names`)
          await goes(slotFor(slots, rest, 'container'), rest, count)
          boxed = true
        }
        const now = JSON.stringify([mods.window?.values, mods.window?.slots.filter((s) => !s.own).map((s) => [s.item, s.count])])
        if (now !== last) { runs ||= last !== '' && Date.now() - started > 500; last = now; moved = Date.now() }
        if (runs && Date.now() - moved > STILL * 3 && mods.window?.values?.length) cannot('stuck', `${block.name} stopped with ${(held()[wanted] ?? 0) - before} of ${count} ${label(wanted)}.${hints}`)
        if (Date.now() - moved > STILL && !runs && mods.window?.values?.length) cannot('stuck', `${block.name} does not start, although all is in it. It may need something outside its slots: heat below, energy, a fluid, more blocks, or a button.${hints}`)
        if (Date.now() - started > limit) cannot('stuck', `${block.name} did not finish within ${Math.round(limit / 1000)} s.${hints}`)
        await sleep(150)
      }
      return { item: registry.items[wanted].name, count: held()[wanted] - before, recipe: recipe.id, block: block.name, ms: Date.now() - started, slots: { inputs: slots.inputs.map((s) => s.index), fuel: fuel && slots.fuel.index, how: slots.how } }
    } finally {
      if (bot.currentWindow?.id === id) {
        // on the cursor, then what was not used, then by-products
        try {
          if (bot.currentWindow.selectedItem) await drop()
          await sleep(TOLD)
          for (const s of new Set([...put, ...(put.length ? slots.results.map((s) => s.index) : [])])) if (mods.window?.slots[s]?.item && !mods.window.slots[s].locked) await takeBack(s)
        } catch (err) { bot.emit('error', new Error(`Could not clear ${block.name}: ${err.message}`)) }
        bot.closeWindow(bot.currentWindow)
        await sleep(200)
      }
    }
  }

  function slotFor (slots, id, role) {
    try { return slots.slotFor(id, role) } catch (err) { cannot('unsure', `Not sure where ${label(id)} goes: ${err.message}`) }
  }

  // ---- clicks ----
  const click = (slot, button = 0, mode = 0) => bot.clickWindow(slot, button, mode)
  const mine = () => {
    const w = bot.currentWindow
    return w.slots.map((s, i) => [s, i]).slice(w.inventoryStart, w.inventoryStart + 36)
  }

  // n of an item into a slot: pick a stack up, put down as many as needed, the rest back
  async function place (slot, id, n, block) {
    let to = n
    while (to > 0) {
      const from = mine().filter(([s]) => s?.type === id).sort(([a], [b]) => a.count - b.count).find(([s]) => s.count >= to) ?? mine().find(([s]) => s?.type === id)
      if (!from) cannot('missing', `${label(id)} is gone from the inventory`)
      const [stack, at] = from
      const count = stack.count
      await click(at)
      if (count <= to) await click(slot)
      else for (let i = 0; i < to; i++) await click(slot, 1)
      to -= Math.min(count, to)
      if (bot.currentWindow.selectedItem) await click(at)
      if (bot.currentWindow.selectedItem) cannot('stuck', `${block.name} does not take ${label(id)} in slot ${slot}`)
    }
  }

  // What the bot expects of such a click is not always what the server does: only the server's
  // view counts, and the bot's own is set right by it
  async function takeBack (slot) {
    const before = mods.window?.slots[slot]?.count ?? 0
    await click(slot, 0, 1)
    await sleep(TOLD)
    const now = mods.window?.slots[slot]?.count ?? 0
    if (before && now >= before) cannot('full', `No room in the inventory for ${mods.window?.slots[slot]?.label}, it stays in the window`)
  }

  async function drop () {
    const empty = mine().find(([s]) => !s)
    if (!empty) cannot('full', 'No room in the inventory')
    await click(empty[1])
  }

  return { make, recipes }
}

module.exports = { maker, index, choose, fuelFor, CannotMake }
