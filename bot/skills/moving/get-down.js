// On top of a jungle tree, a pillar or a cliff needle the pathfinder finds no way at all, and
// every trip ends where it began. Then get down by hand, along vines and in short drops.
const { dig, pickup } = require('../gathering/dig')
const { explore } = require('./move')
const { center } = require('../building/shelter')

const solid = (b) => b?.boundingBox === 'block'
const harmful = (b) => !b || /lava|fire|magma|cactus|powder_snow|sweet_berry/.test(b.name)
// only these two can be climbed by the physics
const climbable = (b) => b?.name === 'vine' || b?.name === 'ladder'
// whatever ends a fall without damage
const soft = (b) => climbable(b) || /water|seagrass|kelp/.test(b?.name)
const open = (b) => !harmful(b) && b.boundingBox === 'empty'
const treetop = /leaves|_log$|vine/

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const RADIUS = 10

// high up: in a tree, or with the ground far below on most sides
function perched (bot) {
  const feet = bot.entity.position.offset(0, 0.2, 0).floored()
  if (climbable(bot.blockAt(feet)) || treetop.test(bot.blockAt(feet.offset(0, -1, 0))?.name)) return true
  const sides = [[4, 0], [3, 3], [0, 4], [-3, 3], [-4, 0], [-3, -3], [0, -4], [3, -3]]
  return sides.filter(([x, z]) => [1, 0, -1, -2, -3, -4, -5, -6]
    .every((y) => bot.blockAt(feet.offset(x, y, z))?.boundingBox === 'empty')).length >= 5
}

// where one ends up after stepping into the open cell `from` with nothing to hold on to
function fallTo (bot, from, maxFall) {
  let p = from
  for (let fall = 0; fall <= maxFall; fall++) {
    if (soft(bot.blockAt(p))) return { to: p, fall }
    const under = bot.blockAt(p.offset(0, -1, 0))
    if (harmful(under)) return null
    if (solid(under)) return { to: p, fall }
    p = p.offset(0, -1, 0)
  }
  return null
}

// All safe ways on from one cell: along or down a vine, a step to the side, a short drop,
// or through the floor.
function moves (bot, at, maxFall) {
  const found = []
  const add = (kind, land, cost, extra = {}) => {
    if (!land) return
    // drops of more than three blocks hurt: only if there is no other way
    const hurt = Math.max(0, land.fall - 3)
    found.push({ kind, to: land.to, cost: cost + land.fall * 0.2 + hurt * 20, fall: land.fall, ...extra })
  }
  const here = bot.blockAt(at)
  const floor = bot.blockAt(at.offset(0, -1, 0))
  for (const [x, z] of SIDES) {
    const next = at.offset(x, 0, z)
    if (!open(bot.blockAt(next)) || !open(bot.blockAt(next.offset(0, 1, 0)))) continue
    add('step', fallTo(bot, next, maxFall), 1)
  }
  if (climbable(here) && open(floor)) add('down', fallTo(bot, at.offset(0, -1, 0), maxFall), 1)
  else if (solid(floor) && floor.diggable) {
    const below = bot.blockAt(at.offset(0, -2, 0))
    if (!harmful(below)) add('dig', solid(below) ? { to: at.offset(0, -1, 0), fall: 1 } : fallTo(bot, at.offset(0, -1, 0), maxFall), 4)
  }
  return found
}

// Cheapest safe route (Dijkstra) from where the bot stands to real ground, or else to the
// lowest spot that can be reached at all.
function route (ctx, maxFall) {
  const { bot } = ctx
  const start = bot.entity.position.offset(0, 0.2, 0).floored()
  const seen = new Map([[`${start}`, { pos: start, cost: 0 }]])
  const queue = [seen.get(`${start}`)]
  let best = null
  for (let i = 0; i < 8000 && queue.length; i++) {
    let at = 0
    for (let j = 1; j < queue.length; j++) if (queue[j].cost < queue[at].cost) at = j
    const node = queue.splice(at, 1)[0]
    if (node.done) continue
    node.done = true
    const floor = bot.blockAt(node.pos.offset(0, -1, 0))
    if (start.y - node.pos.y >= 4 && solid(floor) && !treetop.test(floor.name)) {
      best = node
      break
    }
    if (node.pos.y < start.y && (!best || node.pos.y < best.pos.y)) best = node
    for (const move of moves(bot, node.pos, maxFall)) {
      const to = move.to
      if (Math.abs(to.x - start.x) > RADIUS || Math.abs(to.z - start.z) > RADIUS || ctx.blacklist.has(`p${node.pos}${to}`)) continue
      const cost = node.cost + move.cost
      const known = seen.get(`${to}`)
      if (known && known.cost <= cost) continue
      const next = { pos: to, cost, from: node, move }
      seen.set(`${to}`, next)
      queue.push(next)
    }
  }
  const path = []
  for (let n = best; n?.from; n = n.from) path.unshift(n.move)
  return path
}

// steer into the next cell by hand and let gravity (or the vine) do the rest
async function follow (ctx, move) {
  const { bot } = ctx
  const { to } = move
  const mid = to.offset(0.5, 0, 0.5)
  if (move.kind === 'dig') {
    await center(ctx)
    const floor = bot.blockAt(bot.entity.position.offset(0, 0.2, 0).floored().offset(0, -1, 0))
    if (solid(floor)) await dig(ctx, floor)
  }
  const deadline = Date.now() + 3000 + move.fall * 500
  try {
    while (Date.now() < deadline) {
      const p = bot.entity.position
      const off = Math.hypot(mid.x - p.x, mid.z - p.z)
      const holding = climbable(bot.blockAt(p))
      const arrived = p.floored().x === to.x && p.floored().z === to.z && p.y < to.y + 0.6 && p.y > to.y - 0.4
      if (arrived && off < 0.3 && (bot.entity.onGround || holding)) return true
      if (off > 0.15) {
        await bot.look(Math.atan2(p.x - mid.x, p.z - mid.z), 0, true)
        // short taps close to the target, or it walks past
        bot.setControlState('forward', true)
        await ctx.sleep(off > 0.45 ? 100 : 50)
        bot.setControlState('forward', false)
      }
      // sneaking holds on to a vine: once at the right height, stay there
      bot.setControlState('sneak', holding && p.y <= to.y + 0.1)
      await ctx.sleep(50)
    }
    return false
  } finally {
    // on a vine, letting go of sneak would slide on: the next move takes care of that
    bot.setControlState('forward', false)
  }
}

async function getDown (ctx) {
  const { bot } = ctx
  // the failed trip may have left it in the middle of a jump
  bot.pathfinder.setGoal(null)
  bot.clearControlStates()
  // climbing down by hand is for trees and cliffs, never over the lava of the Nether
  if (ctx.dimension() !== 'overworld' || !perched(bot)) return false
  // a jump into water is quicker than any climbing
  if (await ctx.mlg.down()) {
    ctx.blacklist.clear()
    await pickup(ctx, 6)
    return true
  }
  let done = 0
  try {
    for (let tries = 0; tries < 6; tries++) {
      await ctx.checkpoint()
      for (let i = 0; i < 60 && !bot.entity.onGround && !climbable(bot.blockAt(bot.entity.position)); i++) await ctx.sleep(50)
      // keep enough health to survive whatever waits down there
      const path = route(ctx, Math.max(3, Math.floor(bot.health) - 8))
      if (!path.length) break
      if (!done) ctx.think('No way off up here, climbing down')
      let from = bot.entity.position.offset(0, 0.2, 0).floored()
      let failed = false
      for (const move of path) {
        if (ctx.aborted) throw new ctx.Abort(ctx.aborted)
        if (process.env.DEBUG) console.log('perch', move.kind, `${move.to}`, move.fall, `${bot.entity.position}`)
        if (!await follow(ctx, move)) {
          ctx.blacklist.add(`p${from}${move.to}`)
          failed = true
          break
        }
        from = move.to
        done++
      }
      if (!failed && !perched(bot)) break
    }
  } finally {
    bot.clearControlStates()
  }
  if (done) {
    ctx.blacklist.clear() // what was out of reach from up there may not be from here
    await pickup(ctx, 6)
  }
  return done > 0
}

// explore, and if that gets nowhere, try getting off wherever the bot is stuck
async function roam (ctx, distance) {
  const from = ctx.bot.entity.position.clone()
  await explore(ctx, distance)
  if (ctx.bot.entity.position.distanceTo(from) < 8) await getDown(ctx)
}

module.exports = { getDown, roam }
