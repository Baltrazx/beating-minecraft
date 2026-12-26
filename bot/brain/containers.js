// What the bot last saw inside furnaces it used, for the floating labels on the dashboard.
const { Vec3 } = require('vec3')

const known = new Map()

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
      ...extra()
    })
    update()
    furnace.on('update', update)
    const timer = setInterval(update, 500)
    return () => {
      clearInterval(timer)
      furnace.removeListener('update', update)
      update()
      Object.assign(known.get(key), { open: false, progress: 0, burn: 0 })
    }
  },
  // furnaces that are gone or emptied are forgotten
  list (bot) {
    for (const [key, entry] of known) {
      const block = bot.blockAt(new Vec3(entry.pos.x, entry.pos.y, entry.pos.z))
      const empty = !entry.open && !entry.input && !entry.output && !entry.fuel
      if ((block && !/furnace|smoker/.test(block.name)) || empty) known.delete(key)
    }
    return [...known.values()]
  },
  clear: () => known.clear()
}
