// Where to get out of a liquid. Lava, air and fire themselves are the business of the survival
// reflexes (hazards.js).
const RANGE = 32

// closest solid block with room to stand on it
function shore (bot) {
  const me = bot.entity.position
  const stone = bot.findBlocks({
    matching: (b) => b.boundingBox === 'block' && b.name !== 'magma_block',
    useExtraInfo: (b) => [1, 2].every((dy) => {
      const above = bot.blockAt(b.position.offset(0, dy, 0))
      return above?.boundingBox === 'empty' && above.name !== 'lava'
    }),
    maxDistance: RANGE,
    count: 50
  })
  return stone
    .filter((p) => p.y >= me.y - 1)
    .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0]
}

module.exports = { shore }
