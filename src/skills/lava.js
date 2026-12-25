// The pathfinder has no way out of lava and no reflex swims: without this the bot just stands in
// it until it is dead.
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

// Watch for lava until the returned function is called. Air and fire are the business of the
// survival reflexes (hazards.js), and with those installed lava is too.
function watchLava (ctx) {
  const { bot } = ctx
  let swimming = false
  let ticks = 0
  const tick = () => {
    if (ctx.aborted || !bot.entity) return
    // the hazard reflexes look after lava, air and fire; two hands on the controls get nowhere
    if (ctx.reflexes) return
    if (!bot.entity.isInLava) {
      // keep going for a moment, or it slides back off the edge
      if (swimming && bot.entity.onGround) {
        swimming = false
        bot.clearControlStates()
      }
      return
    }
    if (!swimming) {
      swimming = true
      ticks = 0
      ctx.think('In the lava, getting out')
      bot.pathfinder.setGoal(null)
    }
    if (ticks++ % 20 === 0) {
      const to = shore(bot)
      if (to) bot.lookAt(to.offset(0.5, 2, 0.5), true)
      bot.setControlState('forward', !!to)
    }
    bot.setControlState('jump', true)
  }
  bot.on('physicsTick', tick)
  return () => {
    bot.removeListener('physicsTick', tick)
    if (swimming) bot.clearControlStates()
  }
}

module.exports = { watchLava, shore }
