// mineflayer-pathfinder handles water poorly, which made the bot twitch back and forth:
// - bobbing just above the surface counts as standing in mid-air, so no path is found
// - under water there is no move upwards
// - a bank level with the water surface counts as "too high to jump", so it never gets out
const Move = require('mineflayer-pathfinder/lib/move')

function fixSwimming (movements) {
  // water plants are water too; taken for air, a kelp forest has no floor and no path leads out
  for (const name of ['kelp', 'kelp_plant', 'seagrass', 'tall_seagrass', 'bubble_column']) {
    movements.liquids.add(movements.bot.registry.blocksByName[name].id)
  }
  const getNeighbors = movements.getNeighbors.bind(movements)
  movements.getNeighbors = (node) => {
    const here = movements.getBlock(node, 0, 0, 0)
    const below = movements.getBlock(node, 0, -1, 0)
    // plan as if floating in the water right underneath
    if (!here.liquid && !here.physical && below.liquid) {
      node = new Move(node.x, node.y - 1, node.z, node.remainingBlocks, node.cost, [], [])
    }
    const neighbors = getNeighbors(node)
    if (movements.getBlock(node, 0, 0, 0).liquid && movements.getBlock(node, 0, 1, 0).liquid) {
      neighbors.push(new Move(node.x, node.y + 1, node.z, node.remainingBlocks, 1, [], []))
    } else if (movements.getBlock(node, 0, 0, 0).liquid) {
      climbOut(movements, node, neighbors)
    }
    // diving drowns: a way under water costs extra, under a ceiling much more
    for (const move of neighbors) move.cost += diveCost(movements, move)
    return neighbors
  }
}

function diveCost (movements, move) {
  if (!movements.getBlock(move, 0, 1, 0).liquid) return 0
  for (let dy = 2; dy <= 6; dy++) {
    const above = movements.getBlock(move, 0, dy, 0)
    if (above.physical) return 12
    if (!above.liquid) return 2
  }
  return 6
}

// At the surface: hop onto an adjacent block, as a player can. Under a low ceiling there is no
// room for the hop, so the blocks in the way have to be part of the plan.
function climbOut (movements, node, neighbors) {
  const above = movements.getBlock(node, 0, 1, 0)
  if (!above.safe || above.liquid) return
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (!movements.getBlock(node, x, 0, z).physical) continue
    const toBreak = []
    let cost = 2
    for (const [dx, dy, dz] of [[0, 2, 0], [x, 1, z], [x, 2, z]]) {
      const block = movements.getBlock(node, dx, dy, dz)
      cost += block.liquid ? 100 : movements.safeOrBreak(block, toBreak)
    }
    if (cost < 100) neighbors.push(new Move(node.x + x, node.y + 1, node.z + z, node.remainingBlocks, cost, toBreak, []))
  }
}

// The pathfinder lets go of "forward" whenever its simulation cannot see how to reach the next
// point, which happens all the time while bobbing: the current then pushes the bot back.
function keepSwimming (bot) {
  let path = []
  bot.on('path_update', (result) => { path = result.path }) // the array the pathfinder consumes
  bot.on('physicsTick', () => {
    const { pathfinder, entity } = bot
    if (pathfinder.isMining()) {
      // hold against the current while digging, or it carries the bot out of reach
      if (entity.isInWater) bot.setControlState('forward', true)
      return
    }
    if (!pathfinder.isMoving() || pathfinder.isBuilding()) return
    // Straight down through water or vines: the pathfinder keeps pushing and jumping, which
    // holds the bot up there for good. Let go and sink.
    const next = path[0]
    if (next && next.y < entity.position.y - 0.8 && Math.hypot(next.x - entity.position.x, next.z - entity.position.z) < 0.4) {
      const here = bot.blockAt(entity.position)
      if (entity.isInWater || /vine|ladder/.test(here?.name)) {
        bot.setControlState('forward', false)
        bot.setControlState('jump', false)
        bot.setControlState('sprint', false)
        return
      }
    }
    // it only digs with ground under its feet, so let the bot sink instead of holding it afloat
    if (path[0]?.toBreak.length) {
      if (entity.isInWater) bot.setControlState('jump', false)
      return
    }
    const below = bot.blockAt(entity.position.offset(0, -0.6, 0))
    if (!entity.isInWater && below?.name !== 'water') return
    bot.setControlState('forward', true)
    bot.setControlState('jump', true)
  })
}

module.exports = { fixSwimming, keepSwimming }
