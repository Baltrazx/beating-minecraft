// Taking down the scaffolding the pathfinder has put up, once the bot is done with it. Breaking
// the pieces that stand on solid ground brings the whole structure down as items.
const goals = require('../../../pathfinder/goals')

const NEAR = 16 // how far the bot walks back for it
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]

const key = (p) => `${p.x},${p.y},${p.z}`

// its pieces that still stand, as connected structures
function structures (bot, placed) {
  for (const [id, p] of placed) {
    const block = bot.blockAt(p)
    if (block && block.name !== 'scaffolding') placed.delete(id)
  }
  const seen = new Set()
  const found = []
  for (const [id, p] of placed) {
    if (seen.has(id) || !bot.blockAt(p)) continue
    seen.add(id)
    const pieces = [p]
    for (let i = 0; i < pieces.length; i++) {
      for (const [x, y, z] of SIDES) {
        const next = pieces[i].offset(x, y, z)
        if (seen.has(key(next)) || !placed.has(key(next)) || !bot.blockAt(next)) continue
        seen.add(key(next))
        pieces.push(next)
      }
    }
    found.push(pieces)
  }
  return found
}

// may it come down now, without leaving the bot (or what it is about to do) up in the air?
function done (bot, pieces, bases, goal) {
  const at = bot.entity.position
  const floor = Math.min(...bases.map((p) => p.y))
  // still up on it or on something it was the way to
  if (at.y < floor - 2 || at.y > floor + 1.5) return false
  // standing on a piece or in the column
  if (pieces.some((p) => Math.abs(p.x + 0.5 - at.x) < 0.8 && Math.abs(p.z + 0.5 - at.z) < 0.8 && p.y < at.y + 0.5)) return false
  // the next walk leads up there again
  if (goal?.y !== undefined && goal.y > floor + 2 && goal.x !== undefined && goal.z !== undefined &&
    pieces.some((p) => Math.hypot(p.x - goal.x, p.z - goal.z) < 8)) return false
  // the items must land somewhere they can be picked up
  return pieces.every((p) => {
    for (let y = p.y - 1; y > p.y - 24; y--) {
      const name = bot.blockAt(p.offset(0, y - p.y, 0))?.name
      if (name === 'lava') return false
      if (name && name !== 'air' && name !== 'cave_air' && name !== 'scaffolding') return true
    }
    return false
  })
}

const items = (bot, pieces) => Object.values(bot.entities).filter((e) =>
  e.name === 'item' && e.getDroppedItem?.()?.name === 'scaffolding' &&
  pieces.some((p) => Math.hypot(e.position.x - p.x - 0.5, e.position.z - p.z - 0.5) < 4))

async function walk (ctx, goal, ms = 8000) {
  const { bot } = ctx
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), ms)
  try {
    await bot.pathfinder.goto(goal)
  } catch {
    bot.pathfinder.setGoal(null) // out of reach: leave it
  } finally {
    clearTimeout(timer)
  }
}

async function takeDown (ctx, pieces, bases) {
  const { bot } = ctx
  for (const base of bases) {
    if (ctx.aborted || ctx.threat?.()) return
    if (bot.blockAt(base)?.name !== 'scaffolding') continue
    if (bot.entity.position.offset(0, 1.62, 0).distanceTo(base.offset(0.5, 0.5, 0.5)) > 4) {
      await walk(ctx, new goals.GoalNear(base.x, base.y, base.z, 2))
    }
    if (!bot.canDigBlock(bot.blockAt(base))) continue
    await bot.dig(bot.blockAt(base)).catch(() => {})
  }
  // a column comes down one piece a tick
  await ctx.sleep(400 + 50 * pieces.length)
  await pickUp(ctx, pieces)
}

async function pickUp (ctx, pieces) {
  const { bot } = ctx
  for (let round = 0; round < 6 && !ctx.aborted && !ctx.threat?.(); round++) {
    const left = items(bot, pieces)
    if (!left.length) return
    const { x, y, z } = left[0].position.floored()
    await walk(ctx, new goals.GoalBlock(x, y, z))
    await ctx.sleep(600) // a fresh drop takes a moment to be picked up
  }
}

// Up on its own column and about to go down: take it apart from the top, one block's drop at a
// time, the pieces coming along.
async function digDown (ctx, placed, goal) {
  const { bot } = ctx
  const under = () => bot.entity.position.offset(0, -0.2, 0).floored()
  const top = under()
  if (!placed.has(key(top)) || !bot.entity.onGround) return
  if (goal?.y !== undefined && goal.y > top.y - 1) return
  // only with scaffolding, then solid ground, all the way below: each break is then one block down
  let low = top
  while (bot.blockAt(low.offset(0, -1, 0))?.name === 'scaffolding') low = low.offset(0, -1, 0)
  if (bot.blockAt(low.offset(0, -1, 0))?.boundingBox !== 'block' || top.y === low.y) return
  ctx.think(`Taking down my scaffolding from the top (${top.y - low.y + 1})`)
  const column = []
  for (let p = top; p.y >= low.y && !ctx.aborted && !ctx.threat?.(); p = p.offset(0, -1, 0)) {
    const block = bot.blockAt(p)
    if (block?.name !== 'scaffolding' || !under().equals(p)) break
    column.push(p)
    // the server now and then takes a break back without a word: then the bot is still on it
    for (let attempt = 0; attempt < 3 && bot.blockAt(p)?.name === 'scaffolding' && !ctx.aborted; attempt++) {
      await bot.dig(bot.blockAt(p), true).catch(() => {})
      for (let i = 0; i < 20 && !(bot.entity.onGround && bot.entity.position.y < p.y + 0.5); i++) await bot.waitForTicks(1)
    }
  }
  // a break can be taken back a good half second later, when it has long looked done
  if (column.length) await bot.waitForTicks(14)
  for (const p of column) {
    const block = bot.blockAt(p)
    if (block?.name !== 'scaffolding' || !bot.canDigBlock(block) || ctx.aborted || ctx.threat?.()) continue
    await bot.dig(block, true).catch(() => {})
    await bot.waitForTicks(14)
  }
  if (column.length) await pickUp(ctx, column)
}

async function reclaim (ctx, goal) {
  const { bot } = ctx
  const placed = bot.pathfinder.ours && bot.pathfinder.executor?.frames
  if (!placed?.size || ctx.threat?.()) return
  await digDown(ctx, placed, goal)
  for (const pieces of structures(bot, placed)) {
    const bases = pieces.filter((p) => {
      const below = bot.blockAt(p.offset(0, -1, 0))
      return below && below.name !== 'scaffolding' && below.boundingBox === 'block'
    })
    if (!bases.length || bases[0].distanceTo(bot.entity.position) > NEAR) continue
    if (!done(bot, pieces, bases, goal)) continue
    ctx.think(`Taking down my scaffolding (${pieces.length})`)
    await takeDown(ctx, pieces, bases)
  }
}

module.exports = { reclaim }
