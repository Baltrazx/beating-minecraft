// Blocks to build with, out of the island itself. In the open every look around may anger an
// enderman, and digging leaves the bot no hand to fight. So straight down, a lid on top, and from
// there tunnels two high: endermen are almost three, and none can teleport in.
const { Vec3 } = require('vec3')
const { dig } = require('../../skills/gathering/dig')
const { tossJunk } = require('../../skills/crafting/inventory')
const { placeAt } = require('../../skills/building/build')
const { center } = require('../../skills/moving/footing')
const { tryGoto } = require('../../skills/moving/move')
const { rethrowAbort } = require('../../abort')

const BLOCKS = ['end_stone', 'cobblestone', 'cobbled_deepslate', 'netherrack', 'blackstone', 'basalt', 'dirt']
const DEEP = 3 // the lid goes on right above the head, level with the ground
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([x, z]) => new Vec3(x, 0, z))

// danger: from watchDanger in dragon.js, which leaves the bot alone while danger.burrowed
async function quarry (ctx, danger, count, seconds = 180) {
  const { bot } = ctx
  if (ctx.count(BLOCKS) >= count) return
  ctx.think('Digging into the island for blocks to build with')
  const deadline = Date.now() + seconds * 1000
  const feet = () => bot.entity.position.offset(0, 0.2, 0).floored()
  const rock = (p) => bot.blockAt(p)?.name === 'end_stone'
  const free = (p) => bot.blockAt(p)?.boundingBox === 'empty'
  const dug = new Set() // the bot's own cells: open, but shut in all the same
  const clear = async (p) => {
    for (let tries = 0; tries < 6 && rock(p) && !ctx.aborted; tries++) {
      await dig(ctx, bot.blockAt(p)).catch(rethrowAbort(ctx))
      await ctx.sleep(50)
    }
    if (free(p)) dug.add(String(p))
    return free(p)
  }
  const landed = async () => { for (let i = 0; i < 30 && !bot.entity.onGround; i++) await bot.waitForTicks(1) }

  // Down and shut. Once begun nothing stops it: two seconds of digging end every fight up there.
  const burrow = async () => {
    while (Date.now() < deadline && (danger.active || bot.entity.isInWater)) await ctx.sleep(100)
    await tossJunk(ctx) // a full bag takes no end stone
    await landed()
    await center(ctx)
    const top = feet()
    for (let y = 1; y <= DEEP + 2; y++) if (!rock(top.offset(0, -y, 0))) return false
    danger.burrowed = true
    for (let y = 1; y <= DEEP; y++) {
      if (!await clear(top.offset(0, -y, 0))) return false
      await bot.waitForTicks(2)
      await landed()
    }
    const lid = top.offset(0, -1, 0)
    for (let tries = 0; tries < 8 && free(lid); tries++) {
      await ctx.checkpoint()
      const name = BLOCKS.find((n) => ctx.count(n))
      await placeAt(ctx, name, lid).catch(rethrowAbort(ctx))
      await ctx.sleep(50)
    }
    return !free(lid)
  }

  try {
    for (let tries = 0; ; tries++) {
      if (await burrow()) break
      danger.burrowed = false
      if (tries === 4 || Date.now() > deadline) return
      // thin ground, or something in the way of the lid: a few steps further in
      const me = bot.entity.position
      const far = Math.max(1, Math.hypot(me.x, me.z))
      await tryGoto(ctx, new ctx.goals.GoalNearXZ(me.x - me.x / far * 6, me.z - me.z / far * 6, 1), { timeout: 15000 })
    }
    const start = feet()
    // towards the middle of the island first, there is the most of it
    let way = [0, 1, 2, 3].sort((a, b) => DIRS[a].x * start.x + DIRS[a].z * start.z - DIRS[b].x * start.x - DIRS[b].z * start.z)[0]
    let turns = 0 // in a row, without getting anywhere
    while (ctx.count(BLOCKS) < count && Date.now() < deadline && turns < 8) {
      await ctx.checkpoint()
      const next = feet().plus(DIRS[way])
      const sides = [DIRS[(way + 1) % 4], DIRS[(way + 3) % 4]]
      // shut on every side but the one the bot comes from: nothing is broken open
      const shut = (p) => !free(p) || dug.has(String(p))
      let on = [0, 1].map((y) => next.offset(0, y, 0)).every((p) => rock(p) || dug.has(String(p))) && rock(next.offset(0, -1, 0)) && rock(next.offset(0, -2, 0)) &&
        shut(next.offset(0, 2, 0)) && [0, 1].every((y) => shut(next.plus(DIRS[way]).offset(0, y, 0)))
      for (const y of [1, 0]) on = on && await clear(next.offset(0, y, 0))
      if (!on || !await tryGoto(ctx, new ctx.goals.GoalBlock(next.x, next.y, next.z), { timeout: 8000, interruptible: false })) {
        way = (way + 1) % 4
        turns++
        continue
      }
      turns = 0
      // the walls to both sides too: three wide is no higher, and saves the walking
      for (const side of sides) {
        for (const y of [1, 0]) {
          const cell = next.plus(side).offset(0, y, 0)
          const around = [side, DIRS[way], new Vec3(0, 1, 0)].every((d) => y === 0 && d.y ? true : shut(cell.plus(d)))
          if (ctx.count(BLOCKS) < count && around) await clear(cell)
        }
      }
    }
  } finally {
    danger.burrowed = false
  }
}

module.exports = { quarry }
