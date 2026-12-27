// Getting out from under water, also out of flooded caves with a ceiling: plan the quickest way
// to air (swimming, or digging through what is in the way) and steer along it every tick.
const { Vec3 } = require('vec3')

const DIRS = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]].map((v) => new Vec3(...v))
const DIAGONALS = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([x, z]) => new Vec3(x, 0, z))
const LIMIT = 20000 // cells looked at
const FULL = 18
const WATER = /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/

const wet = (b) => !!b && (WATER.test(b.name) || b.getProperties?.().waterlogged === true)
const solid = (b) => b?.boundingBox === 'block'
// Where the eyes are: a swimmer's are just above the feet. In a gap one block high the standing
// height is inside the ceiling, which once passed for a dry head until the bot had drowned.
function headWet (bot) {
  const me = bot.entity.position
  const eyes = bot.blockAt(me.offset(0, bot.entity.eyeHeight ?? 1.62, 0))
  return wet(eyes) || (solid(eyes) && wet(bot.blockAt(me.offset(0, 0.4, 0))))
}
const oxygen = (bot) => bot.oxygenLevel ?? 20

// Could the bot stand on a floor under it and still reach this block? Digging under water is
// five times slower, afloat another five times.
function floorFor (bot, block) {
  const me = bot.entity.position
  for (let y = Math.floor(me.y + 0.1), i = 0; i < 5; i++, y--) {
    const under = bot.blockAt(new Vec3(me.x, y - 1, me.z))
    if (!under) return false
    if (solid(under)) return block.position.offset(0.5, 0.5, 0.5).distanceTo(new Vec3(me.x, y + 1.62, me.z)) < 4.4
  }
  return false
}

// ticks it takes to make this cell passable
function clearTicks (bot, pos, tool) {
  const block = bot.blockAt(pos)
  if (!block) return Infinity
  if (block.boundingBox === 'empty') return block.name === 'lava' || block.name === 'fire' ? Infinity : 0
  if (block.name.endsWith('_door')) return 0 // an air pocket of our own, not to be dug away
  if (!block.diggable || DIRS.some((d) => bot.blockAt(pos.plus(d))?.name === 'lava')) return Infinity
  const floor = [1, 2, 3].some((n) => solid(bot.blockAt(pos.offset(0, -n, 0))))
  return Math.ceil(block.digTime(tool(block)?.type ?? null, false, true, !floor, [], bot.entity.effects) / 50)
}

// Cheapest way, counted in ticks, to a spot where the head is in the air.
function planToAir (bot) {
  const tools = new Map()
  const tool = (block) => {
    if (!tools.has(block.type)) tools.set(block.type, bot.pathfinder.bestHarvestTool(block))
    return tools.get(block.type)
  }
  const start = bot.entity.position.offset(0, 0.2, 0).floored()
  const queue = [[{ pos: start, from: null, low: solid(bot.blockAt(start.offset(0, 1, 0))) }]] // one bucket per tick of cost
  const done = new Set()
  for (let cost = 0; cost < queue.length && done.size < LIMIT; cost++) {
    for (const node of queue[cost] || []) {
      const id = `${node.pos}`
      if (done.has(id)) continue
      done.add(id)
      const above = bot.blockAt(node.pos.offset(0, 1, 0))
      // (with something to stand or swim on: out of the floor into a cave is a fall to death)
      const below = bot.blockAt(node.pos.offset(0, -1, 0))
      if (above && (above.name === 'air' || above.name === 'cave_air' || above.name.endsWith('_door')) && (solid(below) || wet(below) || wet(bot.blockAt(node.pos)))) {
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
        // flat through a gap one block high, as a swimmer can
        if (!d.y && clearTicks(bot, pos, tool) === 0 && wet(bot.blockAt(pos)) && solid(bot.blockAt(pos.offset(0, 1, 0)))) {
          (queue[cost + 16] ??= []).push({ pos, from: node, low: true })
        }
        let total = d.y > 0 ? 6 : 10 // rising is quicker than swimming
        for (const cell of [pos, pos.offset(0, 1, 0)]) {
          // (a swimmer in a low gap has no room of its own above it)
          if (cell.equals(node.pos) || (!node.low && cell.equals(node.pos.offset(0, 1, 0)))) continue
          total += clearTicks(bot, cell, tool)
        }
        if (total < 2000) (queue[cost + total] ??= []).push({ pos, from: node })
      }
    }
  }
  return null
}

// A door set under water holds it out of the two cells it stands in: air to be had on the sea
// floor, far from any surface.
const door = (bot) => bot.inventory.items().find((i) => i.name.endsWith('_door'))

// the floor under the bot, with water enough over it for a door
function doorSpot (bot) {
  const me = bot.entity.position.offset(0, 0.2, 0).floored()
  for (let y = 0; y <= 3; y++) {
    const floor = bot.blockAt(me.offset(0, -y - 1, 0))
    if (!floor) return null
    if (!solid(floor)) continue
    const open = [1, 2].every((dy) => bot.blockAt(floor.position.offset(0, dy, 0))?.name === 'water')
    return open && floor.shapes.some((shape) => shape[4] === 1) ? floor : null
  }
  return null
}

async function pocket (bot) {
  const item = door(bot)
  const floor = item && doorSpot(bot)
  if (!floor) return false
  await bot.equip(item, 'hand')
  // The panel goes to the side of the cell one looks from, and nothing is placed into one's own
  // body: stand a little past the middle, down on the floor.
  const spot = floor.position.offset(0.65, 1, 0.5)
  for (let i = 0; i < 60; i++) {
    const me = bot.entity.position
    const off = Math.hypot(spot.x - me.x, spot.z - me.z)
    if (off < 0.08 && bot.entity.onGround) break
    bot.look(Math.atan2(me.x - spot.x, me.z - spot.z), 0, true)
    bot.setControlState('forward', off > 0.08)
    bot.setControlState('sneak', true)
    bot.setControlState('jump', false)
    bot.setControlState('sprint', false)
    await bot.waitForTicks(1)
  }
  bot.setControlState('forward', false)
  await bot.look(-Math.PI / 2, -1.45, true) // east, down at the floor
  await bot.waitForTicks(2)
  await bot._genericPlace(floor, new Vec3(0, 1, 0), { forceLook: 'ignore', swingArm: 'right' }).catch(() => {})
  for (let i = 0; i < 10; i++) {
    if (bot.blockAt(floor.position.offset(0, 2, 0))?.name.endsWith('_door')) return true
    await bot.waitForTicks(1)
  }
  return false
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
    if (level >= FULL - 1) return false
    // the server's count is never wrong, whatever the look at the blocks says
    if (level <= 8 && bot.entity.isInWater) return true
    // with a door to make air of on the spot, whatever is being done may go on until then
    if (door(bot) && doorSpot(bot)) return false
    if (!headWet(bot)) return false
    if (level <= 12) return true
    const way = plan()
    return !!way && way.cost * 1.2 + 80 >= level * 15
  }

  function dig (block, done) {
    const tool = bot.pathfinder.bestHarvestTool(block)
    Promise.resolve(tool && bot.equip(tool, 'hand'))
      .then(() => bot.dig(block, true))
      .catch(() => {})
      .finally(done)
  }

  const start = () => {
    if (running) return running
    let path = []
    let ticks = 0
    let digging = false
    let air = oxygen(bot)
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
      const control = (forward, jump, sprint = false, sneak = false) => {
        bot.setControlState('forward', forward)
        bot.setControlState('jump', jump)
        bot.setControlState('sprint', sprint)
        bot.setControlState('sneak', sneak)
      }
      function drive () {
        if (!(bot.health > 0) || ++ticks > 1800) return stop()
        // The air runs out though the head looks dry: the server holds us flat (as happens under
        // a low ceiling over water) while we take ourselves to stand, and jumping at the ceiling
        // gets nowhere. Be as flat as it says, and the head is wet and can be brought up.
        const pressed = () => !headWet(bot) || solid(bot.blockAt(bot.entity.position.offset(0, 1.81, 0))) // or head against a ceiling
        if (oxygen(bot) < air && oxygen(bot) <= 4 && bot.entity.isInWater && pressed()) bot.entity.flatUntil = Date.now() + 4000
        air = oxygen(bot)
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
        // A block in the way that can be reached from the floor is dug from there, before the
        // way up is swum: down there it goes five times as fast.
        const ahead = path.slice(0, 5).flatMap((p) => [p.offset(0, 1, 0), p]).map((p) => bot.blockAt(p))
          .find((b) => solid(b) && !b.name.endsWith('_door'))
        if (ahead && !digging && bot.canDigBlock(ahead) && floorFor(bot, ahead)) {
          control(false, false, false, !bot.entity.onGround)
          if (!bot.entity.onGround) return
          digging = true
          return dig(ahead, () => { digging = false; planned.at = 0 })
        }
        if (digging && bot.entity.onGround) return
        const dx = cell.x + 0.5 - me.x
        const dz = cell.z + 0.5 - me.z
        const flat = Math.hypot(dx, dz)
        if (flat > 0.12) bot.look(Math.atan2(-dx, -dz), 0, true)
        // only a swimmer (sprinting) gets into a gap one block high
        const low = solid(bot.blockAt(cell.offset(0, 1, 0))) && wet(bot.blockAt(cell)) && Math.abs(me.y - cell.y) < 0.6
        control(flat > 0.12, me.y < cell.y + 0.1, low)
        if (digging) return
        // upper cell first when coming from below, it is the one in the way
        const block = (low ? [0] : [1, 0]).map((dy) => bot.blockAt(cell.offset(0, dy, 0))).find((b) => b?.boundingBox === 'block' && !b.name.endsWith('_door'))
        if (!block || !bot.canDigBlock(block)) return
        // sink to the floor first, if the block can be reached from there
        if (!bot.entity.onGround && floorFor(bot, block)) return control(false, false, false, true)
        digging = true
        dig(block, () => { digging = false; planned.at = 0 })
      }
      bot.on('death', stop)
      bot.on('end', stop)
      // far from the surface a door makes air where one is; else, and if that fails, swim for it
      const way = door(bot) && headWet(bot) ? plan() : null
      const far = door(bot) && headWet(bot) && (!way || way.cost > 60)
      Promise.resolve(far && pocket(bot)).catch(() => {}).finally(() => {
        // added last, so these controls win over anything else that steers this tick
        if (running) bot.on('physicsTick', drive)
      })
    })
    return running
  }

  bot.breather = { urgent, start, active: () => !!running }
  return bot.breather
}

module.exports = { breather, planToAir, headWet }
