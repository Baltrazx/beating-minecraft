// Mining until there is enough of something: what is in sight first, then a staircase and a tunnel.
const { goto, tryGoto, explore, NEIGHBOURS } = require('../moving/move')
const { roam } = require('../moving/get-down')
const { tossJunk } = require('../crafting/inventory')
const { dig, pickup, touchesLava, submerged } = require('./dig')
const { LOGS } = require('./logs')
const danger = require('../../brain/danger')

const key = (p) => `${p.x},${p.y},${p.z}`

// Dig a stair to a block that is buried close by. The pathfinder takes half a minute to work such
// a way out, if it manages at all; by hand it is a few seconds. Gives up at water, lava and caves.
async function digTo (ctx, pos) {
  const { bot } = ctx
  for (let steps = 0; steps < 24; steps++) {
    await ctx.checkpoint()
    const target = bot.blockAt(pos)
    if (bot.canDigBlock(target) && bot.canSeeBlock(target)) return true
    const me = bot.entity.position.offset(0, 0.2, 0).floored()
    const d = pos.minus(me)
    if (d.y > 2) return false
    const down = d.y < 0
    let cells, stand
    if (!d.x && !d.z) {
      if (!down) return false
      stand = me.offset(0, -1, 0)
      cells = [stand]
    } else {
      const step = Math.abs(d.x) >= Math.abs(d.z) ? [Math.sign(d.x), 0] : [0, Math.sign(d.z)]
      stand = me.offset(step[0], down ? -1 : 0, step[1])
      cells = down ? [stand.offset(0, 2, 0), stand.offset(0, 1, 0), stand] : [stand.offset(0, 1, 0), stand]
    }
    const wet = [...cells, stand.offset(0, -1, 0)].some((p) => [p, ...NEIGHBOURS.map((n) => p.plus(n))]
      .some((q) => /^(lava|water)$/.test(bot.blockAt(q)?.name)))
    if (wet || bot.blockAt(stand.offset(0, -1, 0))?.boundingBox !== 'block') return false
    for (const cell of cells) {
      // gravel and sand fall back into the cell
      for (let tries = 0; tries < 6 && bot.blockAt(cell)?.boundingBox === 'block'; tries++) {
        const block = bot.blockAt(cell)
        if (!bot.canDigBlock(block)) return false
        await dig(ctx, block)
        await ctx.sleep(150)
      }
    }
    if (!await tryGoto(ctx, new ctx.goals.GoalBlock(stand.x, stand.y, stand.z), { timeout: 8000 })) return false
  }
  return false
}

// Mine `blocks` until the inventory holds `count` of `drops`.
// depth: y level to tunnel at when nothing is in sight (ores), otherwise wander on the surface.
async function collect (ctx, blocks, drops, count, { depth, maxSeconds = 900, nearby = false } = {}) {
  const { bot, mcData } = ctx
  const ids = blocks.map((n) => mcData.blocksByName[n]?.id).filter((id) => id !== undefined)
  const deadline = Date.now() + maxSeconds * 1000
  let heading = Math.floor(Math.random() * 4)
  let failures = 0
  let blocked = 0
  // nothing in sight here: each further trip goes farther
  let empty = 0
  const onward = () => roam(ctx, Math.min(64 + 32 * empty++, 160))
  // "nearby" outside the overworld means within arm's reach: no walking on bridges and banks
  const armsReach = nearby && ctx.dimension() !== 'overworld'
  const inReach = (p) => p.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.6, 0)) < 4.3 &&
    bot.canSeeBlock(bot.blockAt(p)) && !(p.x === Math.floor(bot.entity.position.x) && p.z === Math.floor(bot.entity.position.z))
  let gaveUp = 0 // times that what was in sight could not be got at
  let digOnly = 0 // until then the ores in sight are ignored in favour of the staircase
  // how the staircase down is getting on: under a lake or a river it never does
  let level = { y: bot.entity.position.y, since: Date.now() }
  while (ctx.count(drops) < count) {
    await ctx.checkpoint()
    if (depth !== undefined) ctx.checkFood?.()
    if (Date.now() > deadline) throw new Error(`Timed out collecting ${blocks[0]}`)
    await tossJunk(ctx)
    ctx.think(`Collecting ${blocks === LOGS ? 'wood' : blocks[0]} (${ctx.count(drops)}/${count})`)
    const found = bot.findBlocks({ matching: ids, maxDistance: 48, count: 40 })
      .filter((p) => !ctx.blacklist.has(key(p)) && !touchesLava(ctx, p) && !submerged(ctx, p) &&
        !(ctx.danger?.until > Date.now() && p.distanceTo(ctx.danger.pos) < 20) && (!armsReach || inReach(p)))
    // prefer close blocks, penalise height differences
    const me = bot.entity.position
    // and buried ones: the way there takes long to work out and to dig
    const cost = (p) => p.distanceTo(me) + Math.abs(p.y - me.y) + danger.penalty(ctx, p) +
      (NEIGHBOURS.some((n) => bot.blockAt(p.plus(n))?.boundingBox === 'empty') ? 0 : 6)
    found.sort((a, b) => cost(a) - cost(b))
    const pos = Date.now() < digOnly ? undefined : found[0]
    if (!pos) {
      if (nearby) return // not worth a journey
      // whatever is wanted lies next to something dangerous: somewhere else
      if (ctx.danger?.until > Date.now() && bot.entity.position.distanceTo(ctx.danger.pos) < 20) await roam(ctx, 40)
      // trees, animals and sand are at the surface
      else if (depth === undefined) await onward() // goes back to the surface first
      else {
        const y = bot.entity.position.y
        if (y < level.y - 4 || y <= depth + 2) level = { y, since: Date.now() }
        else if (Date.now() - level.since > 30000) {
          ctx.think('Cannot get any deeper here, trying elsewhere')
          await explore(ctx, 64)
          level = { y: bot.entity.position.y, since: Date.now() }
        }
        const before = bot.entity.position.clone()
        heading = await tunnel(ctx, depth, heading)
        // water or a drop on all four sides: start the staircase somewhere else
        blocked = bot.entity.position.distanceTo(before) < 1 ? blocked + 1 : 0
        if (blocked >= 4) {
          blocked = 0
          ctx.think('No way on here, looking for another place to dig')
          await ctx.sleep(500)
          await explore(ctx, 32)
        }
      }
      continue
    }
    await ctx.skills.ensureTool(ctx, bot.blockAt(pos)) // before walking there, and failing here ends the job
    try {
      let block = bot.blockAt(pos)
      if (!bot.canDigBlock(block) || !bot.canSeeBlock(block)) {
        // A buried block cannot be looked at from anywhere: the way there has to be dug.
        const open = NEIGHBOURS.some((n) => bot.blockAt(pos.plus(n))?.boundingBox === 'empty')
        if (open || bot.entity.position.distanceTo(pos) > 12 || !await digTo(ctx, pos)) {
          const goal = open
            ? new ctx.goals.GoalLookAtBlock(pos, bot.world, { reach: 4 })
            : new ctx.goals.GoalGetToBlock(pos.x, pos.y, pos.z)
          await goto(ctx, goal, { timeout: 30000 })
        }
      }
      block = bot.blockAt(pos)
      if (!ids.includes(block.type)) continue
      await dig(ctx, block)
      await pickup(ctx)
      failures = 0
    } catch (err) {
      if (err instanceof ctx.Abort) throw err
      if (err.message.includes('threat')) continue
      // what lies right next to an unreachable block is usually unreachable too
      for (const p of found) if (p.distanceTo(pos) <= 3) ctx.blacklist.add(key(p))
      if (++failures >= 4) {
        if (nearby) return // not worth a journey
        failures = 0
        // ores can be dug for, anything else has to be found somewhere else
        if (depth !== undefined && ++gaveUp % 2) {
          ctx.think('Cannot get at it, digging down instead')
          digOnly = Date.now() + 60000
        } else {
          ctx.think('Getting nowhere here, looking elsewhere')
          await onward()
        }
      }
    }
  }
}

// Branch mining by hand: a staircase down to the target level, then a straight 2-high tunnel.
// Returns the heading to continue with; it turns away from liquids and obstacles.
async function tunnel (ctx, depth, heading) {
  const { bot } = ctx
  const turn = (heading + 1) % 4
  const [dx, dz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][heading]
  for (let i = 0; i < 8; i++) {
    await ctx.checkpoint()
    const me = bot.entity.position.floored()
    if (me.y < depth - 4) {
      await tryGoto(ctx, new ctx.goals.GoalY(depth), { timeout: 60000 })
      return turn
    }
    const down = me.y > depth
    if (down) ctx.think(`Digging down to y=${depth} (now at ${me.y})`)
    const next = me.offset(dx, down ? -1 : 0, dz)
    const cells = down ? [next.offset(0, 2, 0), next.offset(0, 1, 0), next] : [next.offset(0, 1, 0), next]
    const wet = [...cells, next.offset(0, -1, 0)].some((p) => {
      const around = [p, ...NEIGHBOURS.map((n) => p.plus(n))]
      return around.some((q) => ['lava', 'water'].includes(bot.blockAt(q)?.name))
    })
    if (wet) return turn
    for (const cell of cells) {
      // gravel and sand fall back into the cell
      for (let tries = 0; tries < 6 && bot.blockAt(cell)?.boundingBox === 'block'; tries++) {
        const block = bot.blockAt(cell)
        if (!bot.canDigBlock(block)) return turn
        await dig(ctx, block)
        await ctx.sleep(150)
      }
    }
    // don't walk into a cave from above
    const floor = [1, 2, 3].map((n) => bot.blockAt(next.offset(0, -n, 0))).findIndex((b) => b?.boundingBox === 'block')
    if (floor === -1) return turn
    if (!await tryGoto(ctx, new ctx.goals.GoalBlock(next.x, next.y - floor, next.z), { timeout: 15000 })) return turn
  }
  return heading
}

module.exports = { collect }
