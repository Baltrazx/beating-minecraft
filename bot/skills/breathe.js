// Getting out from under water, also out of flooded caves with a ceiling: plan the quickest way
// to air (swimming, or digging through what is in the way) and steer along it every tick.
const { Vec3 } = require('vec3')

const DIRS = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]].map((v) => new Vec3(...v))
const DIAGONALS = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([x, z]) => new Vec3(x, 0, z))
const LIMIT = 20000 // cells looked at
const FULL = 18
const WATER = /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/

const wet = (b) => !!b && (WATER.test(b.name) || b.getProperties?.().waterlogged === true)
const headWet = (bot) => wet(bot.blockAt(bot.entity.position.offset(0, 1.62, 0)))
const oxygen = (bot) => bot.oxygenLevel ?? 20

// ticks it takes to make this cell passable: digging while afloat under water is 25 times slower
function clearTicks (bot, pos, tool) {
  const block = bot.blockAt(pos)
  if (!block) return Infinity
  if (block.boundingBox === 'empty') return block.name === 'lava' || block.name === 'fire' ? Infinity : 0
  if (!block.diggable || DIRS.some((d) => bot.blockAt(pos.plus(d))?.name === 'lava')) return Infinity
  return Math.ceil(block.digTime(tool(block)?.type ?? null, false, true, true, [], bot.entity.effects) / 50)
}

// Cheapest way, counted in ticks, to a spot where the head is in the air.
function planToAir (bot) {
  const tools = new Map()
  const tool = (block) => {
    if (!tools.has(block.type)) tools.set(block.type, bot.pathfinder.bestHarvestTool(block))
    return tools.get(block.type)
  }
  const start = bot.entity.position.offset(0, 0.2, 0).floored()
  const queue = [[{ pos: start, from: null }]] // one bucket per tick of cost
  const done = new Set()
  for (let cost = 0; cost < queue.length && done.size < LIMIT; cost++) {
    for (const node of queue[cost] || []) {
      const id = `${node.pos}`
      if (done.has(id)) continue
      done.add(id)
      const above = bot.blockAt(node.pos.offset(0, 1, 0))
      if (above && (above.name === 'air' || above.name === 'cave_air')) {
        const path = []
        for (let n = node; n.from; n = n.from) path.unshift(n.pos)
        return { path, cost }
      }
      // swimming diagonally saves a third of the way, but only past open corners
      for (const d of DIAGONALS) {
        const pos = node.pos.plus(d)
        if (done.has(`${pos}`)) continue
        const open = [pos, new Vec3(pos.x, node.pos.y, node.pos.z), new Vec3(node.pos.x, node.pos.y, pos.z)]
          .every((p) => [0, 1].every((dy) => clearTicks(bot, p.offset(0, dy, 0), tool) === 0))
        if (open) (queue[cost + 14] ??= []).push({ pos, from: node })
      }
      for (const d of DIRS) {
        const pos = node.pos.plus(d)
        if (done.has(`${pos}`)) continue
        let total = d.y > 0 ? 6 : 10 // rising is quicker than swimming
        for (const cell of [pos, pos.offset(0, 1, 0)]) {
          if (cell.equals(node.pos) || cell.equals(node.pos.offset(0, 1, 0))) continue
          total += clearTicks(bot, cell, tool)
        }
        if (total < 2000) (queue[cost + total] ??= []).push({ pos, from: node })
      }
    }
  }
  return null
}

function breather (bot) {
  if (bot.breather) return bot.breather
  let running = null
  let planned = { at: 0, plan: null }
  const plan = () => {
    if (Date.now() - planned.at > 1000) planned = { at: Date.now(), plan: planToAir(bot) }
    return planned.plan
  }

  // Is it time to go? Not only when the lungs are nearly empty: a long way needs a head start.
  const urgent = () => {
    const level = oxygen(bot)
    if (level >= FULL - 1 || !headWet(bot)) return false
    if (level <= 12) return true
    const way = plan()
    return !!way && way.cost * 1.2 + 80 >= level * 15
  }

  const start = () => {
    if (running) return running
    let path = []
    let ticks = 0
    let digging = false
    planned.at = 0
    running = new Promise((resolve) => {
      const stop = () => {
        bot.removeListener('physicsTick', drive)
        bot.removeListener('death', stop)
        bot.removeListener('end', stop)
        bot.clearControlStates()
        running = null
        resolve()
      }
      const control = (forward, jump) => {
        bot.setControlState('forward', forward)
        bot.setControlState('jump', jump)
        bot.setControlState('sprint', false)
        bot.setControlState('sneak', false)
      }
      function drive () {
        if (!(bot.health > 0) || ++ticks > 1800) return stop()
        if (!headWet(bot)) {
          if (oxygen(bot) >= FULL) return stop()
          path = []
          return control(false, bot.entity.isInWater) // stay afloat until the lungs are full
        }
        const me = bot.entity.position
        if (!path.length || ticks % 20 === 0 || path[0].offset(0.5, 0, 0.5).distanceTo(me) > 2.5) {
          if (!digging) path = planToAir(bot)?.path ?? []
        }
        while (path.length > 1 && Math.abs(path[0].x + 0.5 - me.x) < 0.3 && Math.abs(path[0].z + 0.5 - me.z) < 0.3 &&
          me.y > path[0].y - 0.3 && me.y < path[0].y + 0.6) path.shift()
        const cell = path[0]
        if (!cell) return control(false, true) // nothing found: up is the best guess
        const dx = cell.x + 0.5 - me.x
        const dz = cell.z + 0.5 - me.z
        const flat = Math.hypot(dx, dz)
        if (flat > 0.12) bot.look(Math.atan2(-dx, -dz), 0, true)
        control(flat > 0.12, me.y < cell.y + 0.1)
        if (digging) return
        // upper cell first when coming from below, it is the one in the way
        const block = [1, 0].map((dy) => bot.blockAt(cell.offset(0, dy, 0))).find((b) => b?.boundingBox === 'block')
        if (!block || !bot.canDigBlock(block)) return
        digging = true
        const tool = bot.pathfinder.bestHarvestTool(block)
        Promise.resolve(tool && bot.equip(tool, 'hand'))
          .then(() => bot.dig(block, true))
          .catch(() => {})
          .finally(() => {
            digging = false
            planned.at = 0
          })
      }
      // added last, so these controls win over anything else that steers this tick
      bot.on('physicsTick', drive)
      bot.on('death', stop)
      bot.on('end', stop)
    })
    return running
  }

  bot.breather = { urgent, start, active: () => !!running }
  return bot.breather
}

module.exports = { breather, planToAir, headWet }
