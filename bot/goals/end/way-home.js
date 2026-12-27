// The dragon is dead: into the portal under the fountain. That is where the credits come, and
// after them the server puts the bot back at its bed.
const { guarded } = require('./dragon')
const { tryGoto } = require('../../skills/moving/move')

const RIM = 3.6 // the bedrock ring lies this far out at most

const portalsNear = (bot) => bot.findBlocks({ matching: bot.registry.blocksByName.end_portal.id, maxDistance: 48, count: 32 })
  .filter((p) => Math.abs(p.x) < 5 && Math.abs(p.z) < 5)

async function wayHome (ctx) {
  const { bot } = ctx
  // Only the credits lead out of here: dying or a command change the dimension as well.
  let credits = false
  const onState = ({ reason }) => {
    if (reason !== 'win_game' && reason !== 4) return
    credits = true
    ctx.think('The credits are rolling. Minecraft is beaten!')
    // mineflayer answers only an older form of this packet; the server waits for ever without
    setTimeout(() => bot._client.write('client_command', { actionId: 'perform_respawn' }), 3000)
  }
  bot._client.on('game_state_change', onState)
  try {
    await guarded(ctx, async (danger) => {
      const deadline = Date.now() + 180000
      ctx.think('Going home through the exit portal')
      while (!credits && ctx.dimension() === 'end') {
        await ctx.checkpoint()
        if (Date.now() > deadline) throw new Error('Did not get to the exit portal')
        if (danger.active) { await ctx.sleep(100); continue }
        const portals = portalsNear(bot)
        const me = bot.entity.position
        if (!portals.length) { // it opens some ten seconds after the dragon's death
          if (Math.hypot(me.x, me.z) > 24) await tryGoto(ctx, new ctx.goals.GoalNearXZ(0, 0, 12), { timeout: 60000 })
          await ctx.sleep(500)
          continue
        }
        const near = () => portals.map((p) => p.offset(0.5, 0.5, 0.5)).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0]
        if (Math.hypot(me.x, me.z) > RIM + 2 || Math.abs(me.y - portals[0].y) > 2) {
          await tryGoto(ctx, new ctx.goals.GoalNearXZ(0, 0, RIM + 1), { timeout: 60000 })
          if (Math.hypot(bot.entity.position.x, bot.entity.position.z) > RIM + 2.5) { await ctx.sleep(300); continue }
        }
        // over the ring and in: the pathfinder would never step into a portal
        for (let i = 0; i < 40 && !credits && ctx.dimension() === 'end' && !danger.active; i++) {
          const at = near()
          await bot.lookAt(at.offset(0, 1, 0), true)
          bot.setControlState('forward', true)
          bot.setControlState('jump', bot.entity.isCollidedHorizontally)
          await ctx.sleep(50)
        }
        bot.clearControlStates()
      }
    })
    if (!credits) throw new Error('Left the End without the credits')
    for (let i = 0; i < 60 && ctx.dimension() === 'end'; i++) await ctx.sleep(500)
    if (ctx.dimension() === 'end') throw new Error('The server did not send me home after the credits')
    ctx.memory.set('home', true)
    await bot.waitForChunksToLoad()
    ctx.think('Home again, the game is beaten.')
  } finally {
    bot._client.removeListener('game_state_change', onState)
  }
}

module.exports = { wayHome }
