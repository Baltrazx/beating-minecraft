// Tuning of mineflayer-pathfinder's idea of where a player can walk.
const { smoothPaths } = require('./smooth')

// Its diagonal moves cut block corners. The server does not allow that: it keeps teleporting
// the bot back, which looked like endless twitching on one spot. So only walk diagonally
// across flat or descending ground when both sides are completely free.
function noCornerCutting (movements) {
  const diagonal = movements.getMoveDiagonal.bind(movements)
  movements.getMoveDiagonal = (node, dir, neighbors) => {
    if (movements.getBlock(node, dir.x, 0, dir.z).physical) return // diagonal jump
    for (const [x, z] of [[dir.x, 0], [0, dir.z]]) {
      if (![0, 1].every((y) => movements.getBlock(node, x, y, z).safe)) return
    }
    diagonal(node, dir, neighbors)
  }
}

// Stepping up onto a block it first has to place often ends with the bot walling itself in:
// the block lands, the path is planned anew and the next one goes on top. Only jump onto what
// is already there; going straight up by building under the feet stays possible.
function noBuiltSteps (movements) {
  const jumpUp = movements.getMoveJumpUp.bind(movements)
  movements.getMoveJumpUp = (node, dir, neighbors) => {
    const found = []
    jumpUp(node, dir, found)
    neighbors.push(...found.filter((move) => !move.toPlace.length))
  }
}

// The pathfinder drops any move costing more than 100. Without a pickaxe one stone block is
// already past that, so a bot that lost it could never dig its way out of a cave.
function alwaysDiggable (movements) {
  const safeOrBreak = movements.safeOrBreak.bind(movements)
  movements.safeOrBreak = (block, toBreak) => {
    const before = toBreak.length
    const cost = safeOrBreak(block, toBreak)
    // cheap enough to stay possible; things like obsidian by hand stay out of the question
    return toBreak.length > before && cost < 600 ? Math.min(cost, 30) : cost
  }
}

function tuneWalking (movements, mcData) {
  // The server puts a player flush against a block. With rounding the client's box then counts
  // as already inside it, walks on into it and is teleported back, forever. A hair narrower fixes it.
  movements.bot.physics.playerHalfWidth = 0.2999999
  noCornerCutting(movements)
  noBuiltSteps(movements)
  alwaysDiggable(movements)
  smoothPaths(movements)
  // a lily pad counts as a carpet, something to walk "into": it planned to sink through it
  movements.carpets.delete(mcData.blocksByName.lily_pad?.id)
  movements.allowParkour = false // misses jumps and falls
  movements.maxDropDown = 3 // four blocks already hurt
  // prefer walking around over tunnelling and building
  movements.digCost = 8
  movements.placeCost = 4
  // never break what a stalactite hangs from
  movements.exclusionAreasBreak.push((block) => {
    const below = movements.bot.blockAt(block.position.offset(0, -1, 0))
    return below?.name === 'pointed_dripstone' && below.getProperties().vertical_direction === 'down' ? 100 : 0
  })
  for (const name of ['cactus', 'sweet_berry_bush', 'powder_snow', 'magma_block', 'campfire', 'pointed_dripstone']) {
    const block = mcData.blocksByName[name]
    if (block) movements.blocksToAvoid.add(block.id)
  }
}

module.exports = { tuneWalking }
