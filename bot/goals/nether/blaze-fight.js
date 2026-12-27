// The fight: a short wall a few blocks off the spawner, behind which we wait, heal and eat, and
// out from it for one blaze at a time. In the open several of them shoot at once, and their touch
// hurts as much as their fire.
const { Vec3 } = require('vec3')
const { tryGoto } = require('../../skills/moving/move')
const { center } = require('../../skills/moving/footing')
const { visible, atThroat } = require('../../skills/fighting/combat')
const { weapon } = require('../../skills/crafting/inventory')
const { FOODS } = require('../../skills/surviving/reflexes')
const { UP, solid, filler, plug } = require('./cells')
const { shield, duel } = require('./duel')
const { blazes, burning, lull, reachTo } = require('./blazes')
const { URGENT, guard, bite, emergency, shelter } = require('./cover')

// is there something to stand on a step further, and nothing that burns
function footing (ctx, toward) {
  const { bot } = ctx
  const me = bot.entity.position
  const d = toward.minus(me)
  const length = Math.hypot(d.x, d.z) || 1
  const next = me.offset(d.x / length * 0.8, 0.2, d.z / length * 0.8).floored()
  const at = (dy) => bot.blockAt(next.offset(0, dy, 0))
  if ([0, 1, -1].some((dy) => /lava|fire/.test(at(dy)?.name))) return null
  const step = at(0)?.boundingBox === 'block'
  if (step && (at(1)?.boundingBox === 'block' || at(2)?.boundingBox === 'block')) return null
  // one block down is fine (off the spawner, say), more is not
  if (!step && at(-1)?.boundingBox !== 'block' && at(-2)?.boundingBox !== 'block') return null
  return { jump: step }
}

const BREAK_OFF = 12 // a sortie ends here
const READY = 15 // fit for the next one
const VOLLEY = 2400 // ms on fire after which its three shots come, a second long
const flatDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

// The wall of a post: two high, towards the spawner and on both sides of it. The back stays open.
function postWalls (cell, spawner) {
  const dx = spawner.x - cell.x
  const dz = spawner.z - cell.z
  const front = Math.abs(dx) >= Math.abs(dz) ? new Vec3(Math.sign(dx), 0, 0) : new Vec3(0, 0, Math.sign(dz))
  const side = new Vec3(Math.abs(front.z), 0, Math.abs(front.x))
  return [front, side, side.scaled(-1), front.plus(side), front.minus(side)]
    .flatMap((d) => [cell.plus(d), cell.plus(d).plus(UP)])
}

// Somewhere to stand five to seven blocks off the spawner, where the least has to be built.
function pickPost (ctx, spawner) {
  const me = ctx.bot.entity.position
  let best = null
  let bestCost = Infinity
  for (let dx = -7; dx <= 7; dx++) {
    for (let dz = -7; dz <= 7; dz++) {
      const range = Math.hypot(dx, dz)
      if (range < 5 || range > 7) continue
      for (const dy of [0, -1, 1]) {
        const cell = spawner.offset(dx, dy, dz)
        if (!solid(ctx, cell.offset(0, -1, 0)) || solid(ctx, cell) || solid(ctx, cell.plus(UP))) continue
        const burns = [-1, 0, 1].some((y) => [-1, 0, 1].some((x) => [-1, 0, 1].some((z) => ctx.bot.blockAt(cell.offset(x, y, z))?.name === 'lava')))
        if (burns) continue
        const missing = postWalls(cell, spawner).filter((p) => !solid(ctx, p))
        // a column with nothing under it takes an extra block, and may not take at all
        const loose = missing.filter((p) => p.y === cell.y && !solid(ctx, p.offset(0, -1, 0)))
        const cost = missing.length + loose.length * 3 + cell.distanceTo(me) / 4
        if (cost < bestCost) {
          best = cell
          bestCost = cost
        }
      }
    }
  }
  return best
}

const atPost = (ctx, post) => flatDistance(ctx.bot.entity.position, post.offset(0.5, 0, 0.5)) < 0.35 &&
  Math.abs(ctx.bot.entity.position.y - post.y) < 0.6

// Back behind the wall, and whatever of it is missing put up.
async function toPost (ctx, post, spawner) {
  const { bot } = ctx
  if (!atPost(ctx, post)) {
    shield(ctx, true)
    await tryGoto(ctx, new ctx.goals.GoalBlock(post.x, post.y, post.z), { timeout: 8000 })
    bot.pathfinder.setGoal(null)
    if (flatDistance(bot.entity.position, post.offset(0.5, 0, 0.5)) > 1.5) return false
    await center(ctx)
  }
  for (const cell of postWalls(post, spawner)) {
    if (bot.health <= URGENT) break
    if (solid(ctx, cell) || !filler(ctx)) continue
    shield(ctx, false)
    await plug(ctx, cell)
    await guard(ctx)
  }
  return true
}

const lineClear = (ctx, from, to) => {
  const d = to.minus(from)
  const length = d.norm()
  return length < 0.5 || !ctx.bot.world.raycast(from, d.scaled(1 / length), length, (block) => block.boundingBox === 'block')
}

// Which one to go out for: near the spawner, low enough to hit, watched by as few others as
// may be, and best one that is not about to shoot. any: none of them is in a good spot, take one.
function pickTarget (ctx, anchor, floor, any) {
  const me = ctx.bot.entity.position
  const all = blazes(ctx, 24)
  const watchers = (t) => all.filter((e) => e !== t && lineClear(ctx, e.position.offset(0, 1.5, 0), t.position.offset(0, 1, 0))).length
  return all.filter((e) => !ctx.blacklist.has(e.id) && flatDistance(e.position, anchor) < (any ? 14 : 9) &&
    (any || (e.position.y - floor < 3.5 && e.position.y - floor > -2)))
    .map((e) => ({ e, cost: watchers(e) * 2 + e.position.distanceTo(me) + (burning(ctx, e) ? 3 : 0) }))
    .sort((a, b) => a.cost - b.cost)[0]?.e || null
}

const lyingRod = (ctx, anchor) => ctx.bot.nearestEntity((e) => e.name === 'item' && e.getDroppedItem?.()?.name === 'blaze_rod' && !ctx.blacklist.has(e.id) &&
  flatDistance(e.position, anchor) < 16 && Math.abs(e.position.y - anchor.y) < 5)

// A flame where we stand, or where the next step goes: punched out, that is quicker than around.
async function stamp (ctx, toward) {
  const { bot } = ctx
  const me = bot.entity.position
  const d = toward.minus(me)
  const length = Math.hypot(d.x, d.z) || 1
  const flame = [me, me.offset(d.x / length * 0.8, 0, d.z / length * 0.8)]
    .map((p) => bot.blockAt(p.offset(0, 0.2, 0)))
    .find((block) => /fire/.test(block?.name))
  if (!flame) return false
  shield(ctx, false)
  await bot.dig(flame, 'ignore').catch(() => {})
  shield(ctx, true)
  return true
}

// Out for a blaze (or a rod on the floor), shield up, sword down on it. One after the other while
// there is one close by and health lasts: the spawner adds them faster than single trips take them.
async function sortie (ctx, target, anchor, enough) {
  const { bot } = ctx
  const stop = () => {
    for (const c of ['forward', 'back', 'jump', 'sneak']) bot.setControlState(c, false)
  }
  const sword = weapon(ctx)
  const since = Date.now()
  let lastHit = 0
  let gained = Date.now() // when we last got closer
  let best = Infinity
  let killed = 0
  let dead = false
  const died = (e) => {
    if (e.name === 'blaze' && e.position.distanceTo(anchor) < 14) killed++
    if (e.id === target?.id) dead = true
  }
  bot.on('entityDead', died)
  bot.pathfinder.setGoal(null)
  try {
    while (!enough() && Date.now() - since < 20000) {
      if (ctx.aborted) throw new ctx.Abort(ctx.aborted)
      if (bot.health <= URGENT) {
        stop()
        await emergency(ctx)
      }
      const me = bot.entity.position
      const close = blazes(ctx, 6).filter((e) => reachTo(bot, e) < 3 && visible(bot, e))
        .sort((a, b) => reachTo(bot, a) - reachTo(bot, b))[0]
      // hurt: back behind the wall, but one that is at our throat gets finished first
      if (bot.health <= BREAK_OFF && !close) return
      // every blaze is timed, to know which one is about to shoot
      const shooter = blazes(ctx, 24).filter((e) => burning(ctx, e) > VOLLEY && visible(bot, e))
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0]
      let blaze = close || (target && !dead && bot.entities[target.id]) || null
      // a rod close by comes first: the floor around here is full of fire
      const near = lyingRod(ctx, anchor)
      if (!close && near && near.position.distanceTo(me) < 6) blaze = null
      if (!blaze) {
        const rod = near
        if (!rod) {
          const next = bot.health > BREAK_OFF && pickTarget(ctx, anchor, anchor.y, false)
          if (!next || next.id === target?.id || next.position.distanceTo(me) > 8) return
          target = next
          dead = false
          best = Infinity
          gained = Date.now()
          continue
        }
        if (await stamp(ctx, rod.position)) continue
        const step = footing(ctx, rod.position)
        if (!step) {
          // round the wall to it
          stop()
          shield(ctx, true)
          const p = rod.position.floored()
          const there = await tryGoto(ctx, new ctx.goals.GoalNear(p.x, p.y, p.z, 0), { timeout: 4000 })
          bot.pathfinder.setGoal(null)
          if (!there) {
            ctx.blacklist.add(rod.id)
            setTimeout(() => ctx.blacklist.delete(rod.id), 4000)
          }
          continue
        }
        await bot.lookAt(rod.position.offset(0, 1.2, 0), true)
        shield(ctx, true)
        bot.setControlState('back', false)
        bot.setControlState('forward', true)
        bot.setControlState('jump', step.jump)
        await ctx.sleep(50)
        continue
      }
      if (!close && flatDistance(me, anchor) > 14) return
      if (await stamp(ctx, blaze.position)) continue
      const reach = reachTo(bot, blaze)
      if (reach < best - 0.5) {
        best = reach
        gained = Date.now()
      }
      // our own wall, or anything else, in the way of walking straight at it: by the path then
      if (reach >= 3 && (Date.now() - gained > 1500 || !footing(ctx, blaze.position))) {
        stop()
        shield(ctx, true)
        const p = blaze.position
        const there = await tryGoto(ctx, new ctx.goals.GoalNear(p.x, anchor.y, p.z, 2), { timeout: 3000 })
        bot.pathfinder.setGoal(null)
        gained = Date.now()
        // no way there, or it hangs too high above us
        if (!there || (reachTo(bot, blaze) >= 4 && flatDistance(blaze.position, bot.entity.position) < 3)) {
          ctx.blacklist.add(blaze.id)
          setTimeout(() => ctx.blacklist.delete(blaze.id), 10000)
          return
        }
        continue
      }
      // their touch reaches two blocks: stay just outside it
      const flat = flatDistance(blaze.position, me)
      const ahead = flat > 2.6 && footing(ctx, blaze.position)
      const astern = flat < 2.1 && footing(ctx, me.scaled(2).minus(blaze.position))
      bot.setControlState('forward', !!ahead)
      bot.setControlState('back', !!astern)
      // the sword waits out a volley (not for long: with many around there is always one), and
      // meanwhile the shield is turned to whoever fires it
      const hold = shooter && reach >= 1.5 && Date.now() - lastHit < 1500
      const strike = reach < 3 && !hold && Date.now() - lastHit > 620
      const eyesOn = shooter && !strike && !ahead && !astern ? shooter : blaze
      await bot.lookAt(eyesOn.position.offset(0, 0.9, 0), true)
      if (strike && bot.entity.onGround) {
        bot.setControlState('jump', true)
      } else if (strike && bot.entity.velocity.y < -0.08) {
        if (sword && bot.heldItem?.name !== sword.name) await bot.equip(sword, 'hand')
        shield(ctx, false)
        bot.attack(blaze)
        shield(ctx, true) // straight up again: it blocks a quarter second later
        lastHit = Date.now()
        bot.setControlState('jump', false)
      } else bot.setControlState('jump', !!(ahead && ahead.jump))
      shield(ctx, true)
      await ctx.sleep(50)
    }
  } finally {
    bot.removeListener('entityDead', died)
    ctx.log.add('info', `Blaze sortie: ${killed} killed in ${((Date.now() - since) / 1000).toFixed(0)}s, health ${bot.health.toFixed(0)}, ${ctx.count('blaze_rod')} rods`)
    stop()
    shield(ctx, false)
  }
}

// Punch out one fire within reach: a blaze's hit knocks us into it, and netherrack burns forever.
async function douse (ctx) {
  const { bot, mcData } = ctx
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const skip = ctx.fireSkip || (ctx.fireSkip = new Set())
  const flame = bot.findBlocks({ matching: ['fire', 'soul_fire'].map((n) => mcData.blocksByName[n].id), maxDistance: 6, count: 20 })
    .filter((p) => p.offset(0.5, 0.2, 0.5).distanceTo(eye) < 3 && !skip.has(`${p}`))
    .sort((a, b) => a.distanceTo(eye) - b.distanceTo(eye))[0]
  if (!flame) return false
  shield(ctx, false)
  await bot.dig(bot.blockAt(flame), true).catch(() => {})
  await ctx.sleep(100)
  if (/fire/.test(bot.blockAt(flame)?.name)) skip.add(`${flame}`)
  return true
}

// One round: to the post, wait there until fit and one of them is in a good spot, out for it.
async function round (ctx, spawner, enough) {
  const { bot } = ctx
  const anchor = spawner.offset(0.5, 0, 0.5)
  if (!ctx.post?.spawner.equals(spawner)) {
    const cell = pickPost(ctx, spawner)
    ctx.post = { spawner: spawner.clone(), cell: cell || bot.entity.position.floored() }
    ctx.log.add('info', cell ? `Blaze post at ${cell}` : 'No good post by the spawner, fighting from here')
  }
  const post = ctx.post.cell
  await emergency(ctx)
  if (!await toPost(ctx, post, spawner)) {
    // no way back to it: another one next time, and cover where we are if that is needed
    ctx.post = null
    if (bot.health < BREAK_OFF) await shelter(ctx, bot.entity.position.floored())
    return
  }
  const since = Date.now()
  let told = null
  const think = (text) => {
    if (told !== text) ctx.think(told = text)
  }
  while (!enough() && Date.now() - since < 60000) {
    await ctx.checkpoint() // the other reflexes, a meal between volleys
    await emergency(ctx)
    for (let foe = atThroat(bot); foe && weapon(ctx); foe = atThroat(bot)) {
      await ctx.checkpoint()
      await duel(ctx, foe, { lastHit: 0 })
    }
    // one that followed us in: hitting it is the only thing that stops it, however we are
    const intruder = blazes(ctx, 6).find((e) => reachTo(bot, e) < 3.5 && visible(bot, e))
    if (intruder) {
      await sortie(ctx, intruder, anchor, enough)
      return
    }
    if (!atPost(ctx, post) && !await toPost(ctx, post, spawner)) return
    const quiet = lull(ctx)
    const apple = ctx.item('golden_apple') && Date.now() - (ctx.appleAt || 0) > 20000
    const meat = FOODS.find((n) => ctx.count(n))
    if (quiet && apple && (bot.health < BREAK_OFF || (!meat && bot.food < 18 && bot.health < READY))) {
      ctx.appleAt = Date.now()
      await bite(ctx, 'golden_apple')
      continue
    }
    // health comes back on a full stomach only
    if (quiet && meat && bot.food < (bot.health < 20 ? 18 : 15)) {
      await bite(ctx, meat)
      continue
    }
    if (await stamp(ctx, anchor) || await douse(ctx)) continue
    const heals = (bot.food >= 18 || meat) || ctx.item('golden_apple')
    const fit = bot.health >= READY || (!heals && bot.health > URGENT)
    if (fit) {
      const rod = lyingRod(ctx, anchor)
      const waited = Date.now() - since > 5000
      // none by the spawner for a while: one that has wandered off will do
      const target = pickTarget(ctx, anchor, post.y, false) || (waited ? pickTarget(ctx, anchor, post.y, true) : null)
      if (target || rod) {
        think('Going out for a blaze')
        await sortie(ctx, target, anchor, enough)
        return
      }
      think('Waiting behind cover for a blaze')
    } else if (bot.health > BREAK_OFF && lyingRod(ctx, anchor)) {
      think('Going out for a rod')
      await sortie(ctx, null, anchor, enough)
      return
    } else think('Behind cover, healing')
    await guard(ctx)
    await ctx.sleep(250)
  }
}

module.exports = { postWalls, pickPost, pickTarget, sortie, round }
