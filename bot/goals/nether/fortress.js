const { Vec3 } = require('vec3')
const { march } = require('./march')
const { roamTo, spiralCorner } = require('./roam')

// The server says where the nearest fortress is (the bot needs the right to use /locate).
// Returns [x, z], or null where the command is not allowed or nothing is found.
async function locateFortress (ctx) {
  const { bot } = ctx
  let found = null
  let refused = false
  const read = (message) => {
    const text = message.toString()
    const at = /fortress.*\[(-?\d+), *(?:~|-?\d+), *(-?\d+)\]/.exec(text)
    if (at) found = [Number(at[1]), Number(at[2])]
    else if (/unknown or incomplete command|could not find|do not have permission/i.test(text)) refused = true
  }
  bot.on('message', read)
  try {
    bot.chat('/locate structure minecraft:fortress')
    for (let i = 0; i < 150 && !found && !refused; i++) await ctx.sleep(200)
  } finally {
    bot.removeListener('message', read)
  }
  if (!found) ctx.log.warn(refused ? 'Not allowed to locate the fortress, searching for it' : 'No answer to /locate, searching for the fortress')
  return found
}

async function findFortress (ctx) {
  const { bot, mcData } = ctx
  const find = (maxDistance = 128) => bot.findBlock({ matching: mcData.blocksByName.nether_bricks.id, maxDistance })
  const saved = ctx.memory.get('fortress')
  if (saved && !find()) await roamTo(ctx, new Vec3(...saved), () => !!find(48))
  const deadline = Date.now() + 30 * 60000
  let located = find() ? null : ctx.memory.get('fortressAt') || await locateFortress(ctx)
  while (!find()) {
    await ctx.checkpoint()
    if (Date.now() > deadline) throw new Error('Found no fortress')
    if (located) {
      ctx.memory.set('fortressAt', located)
      const goal = new Vec3(located[0], 0, located[1])
      ctx.think(`Heading to the fortress at x=${located[0]}, z=${located[1]}`)
      // arrived and nothing to see: the answer was no good here, search the usual way
      if (await roamTo(ctx, goal, () => !!find(48), 5 * 60000) && !find()) {
        ctx.memory.set('fortressAt', null)
        located = null
      }
      continue
    }
    const search = ctx.memory.get('fortressSearch') ||
      { origin: [Math.round(bot.entity.position.x), Math.round(bot.entity.position.z)], leg: 0 }
    const [x, z] = spiralCorner(search.origin, search.leg)
    // there, or lava and cliffs in the way: on to the next corner
    await march(ctx, new Vec3(x, 0, z), { range: 24, done: () => !!find(), think: 'Looking for a nether fortress' })
    if (!find()) ctx.memory.set('fortressSearch', { origin: search.origin, leg: ++search.leg })
  }
  const p = find().position
  ctx.memory.set('fortress', [p.x, p.y, p.z])
  // up to it: on foot as far as that goes, the last stretch is for the pathfinder
  if (bot.entity.position.distanceTo(p) > 48) await roamTo(ctx, p, () => bot.entity.position.distanceTo(p) <= 32)
  if (bot.entity.position.distanceTo(p) > 24) await march(ctx, p, { y: p.y + 1, range: 12, think: 'Heading to the fortress' })
  return p
}

module.exports = { findFortress }
