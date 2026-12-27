const { Vec3 } = require('vec3')
const { breather } = require('../surviving/breathe')
const danger = require('../../brain/danger')
const drops = require('./water-drops')
const scaffold = require('../building/scaffold')
const Move = require('mineflayer-pathfinder/lib/move')

// Get off a spot the pathfinder cannot leave: walk to the middle of this block, else hop to a neighbour.
async function unstick (ctx) {
  const { bot } = ctx
  bot.pathfinder.setGoal(null)
  const here = bot.entity.position.floored()
  const free = (p) => [0, 1].every((dy) => bot.blockAt(p.offset(0, dy, 0))?.boundingBox === 'empty')
  const sides = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]
    .map(([x, y, z]) => here.offset(x, y, z))
    // only onto solid ground: blind steps have led over cliffs and into lava
    .filter((p) => [0, 1].some((dy) => free(p.offset(0, dy, 0)) && bot.blockAt(p.offset(0, dy - 1, 0))?.boundingBox === 'block'))
    .sort(() => Math.random() - 0.5)
  for (const [cell, jump] of [[here, false], [sides[0], true]]) {
    if (!cell) continue
    await bot.lookAt(cell.offset(0.5, 1.6, 0.5), true)
    bot.setControlState('forward', true)
    bot.setControlState('jump', jump)
    // Towards its own middle the bot is often there already and walks on past it, over whatever
    // edge lies behind: sneaking does not go over one.
    bot.setControlState('sneak', !jump)
    await ctx.sleep(jump ? 450 : 300)
    bot.clearControlStates()
    await ctx.sleep(200)
  }
}

// One attempt to reach a goal. 'stuck' means no new block was reached for a while: jumping
// or twitching on the spot moves the bot, so distance moved says nothing.
async function walk (ctx, goal, deadline, interruptible) {
  const { bot } = ctx
  let reason = null
  const visited = new Set()
  let stale = 0
  let corrections = 0
  const corrected = () => corrections++
  const stop = (why) => {
    reason = why
    if (why === 'stuck' || why === 'timeout') bot.pathfinder.report?.(`walk ${why}`, `goto gave up: ${why}`)
    bot.pathfinder.setGoal(null)
  }
  const watchdog = setInterval(() => {
    if (ctx.aborted) return stop(ctx.aborted)
    if (Date.now() > deadline) return stop('timeout')
    const cell = `${bot.entity.position.floored()}`
    stale = visited.has(cell) && !bot.targetDigBlock ? stale + 1 : 0
    visited.add(cell)
    // the server putting the bot back over and over means it walks into something
    if (stale >= 12 || (stale >= 2 && corrections > 5)) return stop('stuck')
    corrections = 0
  }, 1000)
  // a second is a long time with a mob closing in: look around more often than that
  const lookout = setInterval(() => {
    if (!reason && interruptible && ctx.threat && ctx.threat()) stop('threat')
  }, 250)
  bot.on('forcedMove', corrected)
  // The library calls any empty path an arrival, also "there is no way at all": callers believed
  // they were there and asked again and again.
  let empty = false
  // A water drop on the way is not for the pathfinder to walk: it gets the path up to the edge.
  let drop = null
  const planned = (result) => {
    const { path } = result
    empty = !path.length
    const at = path.findIndex((node) => node.drop)
    drop = at < 0 ? null : path[at].drop
    if (!drop) return
    // ours stands still at the edge by itself
    if (bot.pathfinder.ours) return
    path.splice(at)
    const { x, y, z } = drop.cell
    if (!path.length) path.push(Object.assign(new Move(x, y, z, 0, 0), { x: x + 0.5, z: z + 0.5 }))
  }
  const atEdge = () => {
    if (drop && bot.entity.onGround && bot.entity.position.offset(0, 0.2, 0).floored().equals(drop.cell)) stop('drop')
  }
  bot.on('path_update', planned)
  bot.on('physicsTick', atEdge)
  // not towards something that moves, and only for walks that can carry it out
  ctx.mayDrop = !goal.entity
  try {
    await bot.pathfinder.goto(goal)
    const at = bot.entity.position.floored()
    if (empty && !goal.isEnd(at) && !goal.isEnd(at.offset(0, 1, 0))) throw new Error('No path to the goal!')
  } catch (err) {
    bot.pathfinder.setGoal(null)
    if (reason === 'drop') return drop
    throw new Error(`No way there (${reason || err.message})`)
  } finally {
    clearInterval(watchdog)
    clearInterval(lookout)
    bot.removeListener('forcedMove', corrected)
    bot.removeListener('path_update', planned)
    bot.removeListener('physicsTick', atEdge)
    ctx.mayDrop = false
  }
}

// Nothing else may steer while the lungs are empty: any walking or digging would override the
// swim up.
async function getAir (ctx) {
  const { bot } = ctx
  if (!breather(bot).urgent()) return
  ctx.think('Running out of air, surfacing')
  bot.pathfinder.setGoal(null)
  bot.stopDigging()
  await breather(bot).start()
  if (ctx.aborted) throw new ctx.Abort(ctx.aborted)
}

// Walk to a pathfinder goal. Gives up on timeout, when stuck for good, or when a threat shows up.
async function goto (ctx, goal, { timeout = 60000, interruptible = true } = {}) {
  await ctx.checkpoint()
  await getAir(ctx)
  if (!goal.entity) await scaffold.reclaim(ctx, goal)
  // a long way to a fixed place may lead over water
  if (goal.x !== undefined && goal.z !== undefined && !goal.entity) {
    await boatTravel(ctx, goal)
    await ctx.checkpoint()
  }
  const deadline = Date.now() + timeout
  drops.install(ctx)
  let dropped = 0
  let caught = 0
  for (let attempt = 1; ; attempt++) {
    try {
      const drop = await walk(ctx, goal, deadline, interruptible)
      if (!drop) return
      // a failed drop bars further ones; the count is for whatever else could go round in circles
      if (++dropped > 4) ctx.noDropUntil = Date.now() + 600000
      else await drops.jump(ctx, drop)
      await ctx.checkpoint()
      attempt--
    } catch (err) {
      // a fall broken with water on the way takes the goal away: walk on once that is done
      if (!ctx.aborted && ctx.mlg?.busy && ++caught <= 3) {
        while (ctx.mlg.busy) await ctx.sleep(100)
        attempt--
        continue
      }
      if (ctx.aborted || attempt >= 3 || !err.message.includes('(stuck)')) throw err
      await unstick(ctx)
    }
  }
}

async function boatTravel (ctx, goal) {
  try {
    await require('./boat').travel(ctx, goal)
  } catch (err) {
    if (err instanceof ctx.Abort) throw err
    ctx.log.warn(`Boat trip failed: ${err.message}`)
  }
}

async function near (ctx, pos, range = 2, opts) {
  await goto(ctx, new ctx.goals.GoalNear(pos.x, pos.y, pos.z, range), opts)
}

// goto that retries after fighting off threats, returns false if unreachable
async function tryGoto (ctx, goal, opts) {
  for (let i = 0; i < 3; i++) {
    try {
      await goto(ctx, goal, opts)
      return true
    } catch (err) {
      if (err instanceof ctx.Abort) throw err
      if (!err.message.includes('threat')) return false
      await ctx.checkpoint()
    }
  }
  return false
}

// nothing but sky (and trees) over the bot's head, or in the column next to it
function skyHeight (ctx) {
  const { bot } = ctx
  const me = bot.entity.position.floored()
  for (let y = 200; y > me.y + 1; y--) {
    const block = bot.blockAt(new Vec3(me.x, y, me.z))
    if (block?.boundingBox === 'block' && !/leaves|_log$/.test(block.name)) return y + 1
  }
  return null
}

// Afloat in a shaft with water all around at feet level there is nothing to climb onto, and
// nothing to stand on for building up. A block set into the water next to the bot is both.
async function ledge (ctx) {
  const { bot, movements } = ctx
  if (!bot.entity.isInWater) return
  const item = bot.inventory.items().find((i) => movements.scafoldingBlocks.includes(i.type))
  if (!item) return
  const feet = bot.entity.position.floored()
  for (const side of NEIGHBOURS.filter((n) => !n.y)) {
    const cell = feet.plus(side)
    if (bot.blockAt(cell)?.boundingBox !== 'empty') continue
    // against the wall behind it, from the block above, or from below
    for (const from of [side, new Vec3(0, 1, 0), new Vec3(0, -1, 0)]) {
      const reference = bot.blockAt(cell.plus(from))
      if (reference?.boundingBox !== 'block') continue
      try {
        await bot.equip(item, 'hand')
        await bot.lookAt(cell.offset(0.5, 0.5, 0.5), true)
        await bot.placeBlock(reference, from.scaled(-1))
        return
      } catch (err) {
        if (err instanceof ctx.Abort) throw err
      }
    }
  }
}

// Up to level y. In a flooded cave every block overhead borders water, and the pathfinder never
// breaks such a block: it saw no way at all, the bot dived, came up for air and tried again for
// good. Then water may flow in; swimming up in it is the way out anyway. Lava never.
async function climbTo (ctx, y) {
  const { bot, movements } = ctx
  const goal = new ctx.goals.GoalY(y)
  const lava = (block) => NEIGHBOURS.some((n) => bot.blockAt(block.position.plus(n))?.name === 'lava') ? 100 : 0
  // our pathfinder never digs next to lava anyway
  lava.describe = () => null
  const deadline = Date.now() + 180000
  try {
    let wet = false
    for (let attempt = 0; attempt < 6 && Date.now() < deadline; attempt++) {
      // surfacing for air breaks the walk off: go on once the lungs are full again
      while (ctx.emergency && !ctx.aborted) await ctx.sleep(200)
      if (await tryGoto(ctx, goal, { timeout: Math.max(1000, deadline - Date.now()) })) return
      if (ctx.emergency) continue
      if (wet) {
        await ledge(ctx)
        continue
      }
      wet = true
      movements.dontCreateFlow = false
      movements.exclusionAreasBreak.push(lava)
    }
  } finally {
    movements.dontCreateFlow = true
    const i = movements.exclusionAreasBreak.indexOf(lava)
    if (i >= 0) movements.exclusionAreasBreak.splice(i, 1)
  }
}

// Animals and trees are at the surface: wandering around in a cave never finds any.
async function surface (ctx) {
  const { bot } = ctx
  if (ctx.dimension() !== 'overworld') return
  const height = skyHeight(ctx)
  // crafting a pickaxe can need wood, and looking for wood leads back here
  if (height === null || ctx.surfacing) return
  ctx.surfacing = true
  try {
    ctx.think('Underground, digging my way up')
    // only if the handle is in the inventory already: there are no trees down here
    const wood = ctx.count('stick') >= 2 || ctx.count(/_planks$/) >= 2 || ctx.count(/_log$/) > 0
    if (!ctx.item(/_pickaxe$/) && wood && ctx.count(['cobblestone', 'cobbled_deepslate']) >= 3) {
      const { craft } = require('../crafting/craft') // craft depends on this file
      await craft(ctx, 'stone_pickaxe').catch((err) => {
        if (err instanceof ctx.Abort) throw err
      })
    }
    await climbTo(ctx, Math.max(height, 63))
  } finally {
    ctx.surfacing = false
  }
}

// Travel in one heading to load new chunks. The heading changes when blocked.
async function explore (ctx, distance = 64) {
  const { bot } = ctx
  // whatever calls this in a loop must never starve the event loop
  await ctx.sleep(500)
  await surface(ctx)
  let heading = ctx.memory.get('heading') ?? Math.random() * Math.PI * 2
  const from = bot.entity.position.clone()
  heading = danger.steer(ctx, from, heading, distance)
  const target = from.offset(Math.cos(heading) * distance, 0, Math.sin(heading) * distance)
  ctx.think(`Exploring towards x=${Math.round(target.x)}, z=${Math.round(target.z)}`)
  await tryGoto(ctx, new ctx.goals.GoalNearXZ(target.x, target.z, 4), { timeout: 45000 })
  if (bot.entity.position.distanceTo(from) < distance / 4) heading += Math.PI / 2 + Math.random()
  ctx.memory.set('heading', heading)
}

const NEIGHBOURS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map((v) => new Vec3(...v))

module.exports = { getAir, goto, near, tryGoto, explore, surface, skyHeight, NEIGHBOURS }
