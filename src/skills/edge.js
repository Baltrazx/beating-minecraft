// The pathfinder plans drops of three blocks at most, yet the bot has sprinted into narrow shafts
// dozens of blocks deep (a late block placement, a corner cut at speed). This is the last guard.
const DEEP = 5

function guardEdges (bot) {
  let path = []
  bot.on('path_update', (result) => { path = result.path })
  bot.on('physicsTick', () => {
    const { entity, pathfinder } = bot
    if (!entity || entity.isInWater || entity.isInLava || !pathfinder.isMoving()) return
    // jumps count too: most falls started with one. Once really falling it is too late.
    if (!entity.onGround && entity.velocity.y < -0.35) return
    // bridging means standing at the very edge
    if (pathfinder.isBuilding() || path[0]?.toPlace.length) return
    // a planned dive into water from high up
    const next = path[0]
    if (next && next.y < entity.position.y - DEEP && Math.hypot(next.x - entity.position.x, next.z - entity.position.z) < 1.5 &&
      /water/.test(bot.blockAt(next)?.name)) return
    const { x, z } = entity.velocity
    const speed = Math.hypot(x, z)
    if (speed < 0.03) return
    const ahead = entity.position.offset(x / speed * 0.55, 0, z / speed * 0.55)
    for (let down = 0; down <= DEEP; down++) {
      const block = bot.blockAt(ahead.offset(0, -down, 0))
      if (!block || block.boundingBox === 'block' || block.name === 'water') return
    }
    entity.velocity.x = 0
    entity.velocity.z = 0
    bot.setControlState('sprint', false)
    bot.setControlState('forward', false)
    bot.setControlState('jump', false)
  })
}

module.exports = { guardEdges }
