// What the bot last saw inside furnaces it used, for the floating labels on the dashboard.
const { Vec3 } = require('vec3')

const known = new Map()
// seconds one item takes, and how long one piece of fuel burns
const SMELT = 10
const burnTime = (fuel) => /_planks$|_log$|_wood$/.test(fuel?.name) ? 15 : 80

// Only the open furnace reports back. The others keep working, so work out where they are by now.
function estimate (entry, now) {
  if (entry.open || !entry.input) return { ...entry, smelted: 0 }
  const piece = burnTime(entry.fuelUsed)
  const fuelSeconds = entry.burn * piece + (entry.fuel?.count ?? 0) * piece
  const worked = Math.min((now - entry.seen) / 1000, fuelSeconds)
  const total = entry.progress * SMELT + worked
  const smelted = Math.min(entry.input.count, Math.floor(total / SMELT))
  const left = entry.input.count - smelted
  const fuelLeft = fuelSeconds - worked
  const ready = (entry.output?.count ?? 0) + smelted
  return {
    ...entry,
    smelted,
    input: left ? { ...entry.input, count: left } : null,
    output: ready && entry.product ? { ...entry.product, count: ready } : entry.output,
    progress: left ? (total % SMELT) / SMELT : 0,
    burn: left && fuelLeft > 0 ? (fuelLeft % piece || piece) / piece : 0,
    // the piece that is burning is no longer in the slot
    fuel: entry.fuel && { ...entry.fuel, count: Math.min(entry.fuel.count, Math.floor(fuelLeft / piece)) }
  }
}

const item = (i) => i ? { name: i.name, count: i.count, label: i.displayName } : null

module.exports = {
  // keep an open furnace window up to date until it is closed; extra() adds the job at hand
  watch (position, furnace, extra) {
    const key = `${position}`
    let burned = null // the last coal is gone from the slot long before it has burned up
    const update = () => known.set(key, {
      id: key,
      pos: position.clone(),
      input: item(furnace.inputItem()),
      fuel: item(furnace.fuelItem()),
      fuelUsed: (burned = item(furnace.fuelItem()) ?? burned),
      output: item(furnace.outputItem()),
      progress: furnace.progress ?? 0,
      burn: furnace.fuel ?? 0,
      open: true,
      seen: Date.now(),
      ...extra()
    })
    update()
    furnace.on('update', update)
    const timer = setInterval(update, 500)
    return () => {
      clearInterval(timer)
      furnace.removeListener('update', update)
      update()
      Object.assign(known.get(key), { open: false, seen: Date.now() })
    }
  },
  // furnaces that are gone or emptied are forgotten
  list (bot) {
    for (const [key, entry] of known) {
      const block = bot.blockAt(new Vec3(entry.pos.x, entry.pos.y, entry.pos.z))
      const empty = !entry.open && !entry.input && !entry.output && !entry.fuel
      if ((block && !/furnace|smoker/.test(block.name)) || empty) known.delete(key)
    }
    const now = Date.now()
    return [...known.values()].map((entry) => estimate(entry, now))
  },
  clear: () => known.clear()
}
