const { watch: watchFireballs } = require('../../skills/fighting/fireball')

// for every stage that goes to or through the nether (lava is the business of hazards.js)
const batting = (stage) => async (ctx, ...args) => {
  if (ctx.watching) return stage(ctx, ...args)
  ctx.watching = true
  const stop = watchFireballs(ctx.bot)
  try {
    return await stage(ctx, ...args)
  } finally {
    ctx.watching = false
    stop()
  }
}

module.exports = { batting }
