// Sprint-jumping (7 instead of 5.6 blocks a second) on stretches that are straight, level and
// harmless. The pathfinder only jumps where walking does not get there.
const { Vec3 } = require('vec3')

const RUN_UP = 7 // blocks of straight path needed to take off, a jump covers about four
const FOOD = 14 // jumping costs hunger
const BAD = /lava|fire|water|cobweb|powder_snow|berry|magma|campfire|cactus|dripstone|ice$|slime|honey|soul_sand|farmland/

// A full floor and room for the jump on a strip to both sides of the line.
function clear (bot, from, dir, length) {
  for (let d = 0.5; d <= length; d += 0.5) {
    for (const side of [-0.8, 0, 0.8]) {
      const p = new Vec3(from.x + dir.x * d - dir.z * side, from.y, from.z + dir.z * d + dir.x * side)
      const floor = bot.blockAt(p.offset(0, -0.5, 0), false)
      if (floor?.boundingBox !== 'block' || BAD.test(floor.name)) return false
      for (let up = 0; up <= 2; up++) {
        const block = bot.blockAt(p.offset(0, up + 0.1, 0), false)
        if (block?.boundingBox !== 'empty' || BAD.test(block.name)) return false
      }
    }
  }
  return true
}

// The farthest point of the path that lies straight ahead on this level, or null.
function ahead (path, from) {
  let best = null
  for (let i = 0; i < path.length && i < 24; i++) {
    const node = path[i]
    if (node.toBreak?.length || node.toPlace?.length || Math.abs(node.y - from.y) > 0.6) break
    const dx = node.x - from.x
    const dz = node.z - from.z
    const length = Math.hypot(dx, dz)
    if (length < 2) continue
    // every node up to here has to be close to the straight line
    const straight = path.slice(0, i).every((n) => Math.abs((n.x - from.x) * dz - (n.z - from.z) * dx) / length < 0.7)
    if (!straight) break
    best = { x: dx / length, z: dz / length, length }
  }
  return best && best.length >= RUN_UP ? best : null
}

// Has to be set up after the pathfinder, so that it has the last word on the controls.
function sprintJump (bot) {
  let path = []
  let dir = null // heading of the jump in the air
  bot.on('path_update', (result) => { path = result.path }) // the array the pathfinder consumes
  bot.on('path_reset', () => { path = []; dir = null })
  bot.on('physicsTick', () => {
    const { entity, pathfinder } = bot
    if (!entity || !path.length || !pathfinder.isMoving() || entity.isInWater || entity.isInLava || bot.vehicle ||
      pathfinder.isMining() || pathfinder.isBuilding()) {
      dir = null
      return
    }
    if (entity.onGround) {
      const next = bot.food >= FOOD && bot.game.dimension === 'overworld' && Date.now() > (bot.cautiousUntil ?? 0) &&
        bot.getControlState('sprint') && ahead(path, entity.position)
      const jumping = next && clear(bot, entity.position, next, RUN_UP)
      if (!jumping) {
        if (dir) bot.setControlState('jump', false)
        dir = null
        return
      }
      dir = next
    }
    if (!dir) return
    const { position: p, velocity: v } = entity
    bot.look(Math.atan2(-dir.x, -dir.z), 0, true)
    for (const key of ['forward', 'sprint', 'jump']) bot.setControlState(key, true)
    // Points flown over count as reached: put the last of them where the bot is about to be, so
    // that the pathfinder ticks it off itself instead of turning round or calling itself stuck.
    const passed = (n) => (n.x - p.x) * dir.x + (n.z - p.z) * dir.z < 0.6
    if (path.length > 1 && passed(path[0])) {
      while (path.length > 2 && passed(path[1])) path.shift()
      path[0].x = p.x + v.x
      path[0].y = p.y
      path[0].z = p.z + v.z
    }
  })
}

module.exports = { sprintJump }
