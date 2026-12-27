const { equipArmor, equip } = require('../crafting/inventory')
const { skyHeight, tryGoto } = require('../moving/move')
const stats = require('../../records/stats')
const { HOSTILE, ARCHERS, attack, flee, weapon, threats, fusing, hasShield, armorPieces, release, raise, blocking, crowded, atThroat } = require('../fighting/combat')
const hazards = require('./hazards')
const shelter = require('../building/shelter')
const { onLedge } = require('../moving/footing')
const { grabDiamonds } = require('../gathering/diamonds')
const extras = require('./comforts')

const FOODS = ['cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'cooked_salmon',
  'cooked_cod', 'cooked_rabbit', 'bread', 'baked_potato', 'golden_carrot', 'apple', 'carrot',
  'beef', 'porkchop', 'mutton', 'melon_slice', 'sweet_berries']

const isNight = (bot) => bot.time.timeOfDay > 12800 && bot.time.timeOfDay < 23200

async function eat (ctx) {
  const { bot } = ctx
  // health only comes back with an almost full stomach
  const hungry = bot.food <= 14 || (bot.health < 20 && bot.food < 18)
  // a fuller stomach at night: ready to heal when something turns up
  if (!hungry && !(isNight(bot) && ctx.dimension() === 'overworld' && bot.food <= 16)) return
  const emergency = bot.health < 8 ? ['golden_apple'] : []
  // badly hurt, even food that can upset the stomach beats not healing at all
  const last = bot.health < 10 || bot.food <= 6 ? ['chicken', 'rotten_flesh'] : []
  const food = [...emergency, ...FOODS, ...last].find((n) => ctx.count(n))
  // not with an enemy at hand, golden apples aside: see meals() in combat.js
  if (!food || (food !== 'golden_apple' && crowded(bot))) return
  ctx.think(`Eating ${food}`)
  await equip(ctx, food)
  await bot.consume().then(() => stats.add('eaten', food)).catch(() => {})
}

// is a fight a good idea right now
function canFight (ctx, list) {
  const { bot } = ctx
  if (!weapon(ctx)) return false
  if (atThroat(bot) || list[0].name === 'enderman') return true // it teleports: no running from it
  // behind a shield a creeper cannot do anything
  if (list[0].name === 'creeper' && hasShield(ctx)) return true
  const armor = armorPieces(ctx)
  const shield = hasShield(ctx)
  // running from a lone skeleton only gets the bot shot in the back: better rush it
  const lone = ARCHERS.has(list[0].name) && list.length === 1
  if (bot.health <= (armor >= 3 || lone ? 6 : 8)) return false
  // only those nearby count, the rest has not arrived yet
  const close = list.filter((e) => e.position.distanceTo(bot.entity.position) < 6).length
  if (close > (armor >= 3 ? 5 : shield || armor ? 4 : 3)) return false
  // without a shield a creeper is only worth it with a sword and a clear head
  if (list[0].name === 'creeper' && !shield && (!ctx.item(/_sword$/) || close > 1)) return false
  return true
}

// Sit it out under ground until healed and it is safe outside.
async function hide (ctx) {
  const { bot } = ctx
  // under the open sky the night itself is a reason to stay down
  const exposed = ctx.dimension() === 'overworld' && skyHeight(ctx) === null
  const ground = Math.floor(bot.entity.position.y + 0.2)
  if (!await shelter.digIn(ctx)) return false
  ctx.think('Dug in, waiting it out')
  const start = Date.now()
  while (!ctx.aborted) {
    // something got in before the lid closed: sitting still would be the end
    const intruder = atThroat(bot) || Object.values(bot.entities).find((e) => HOSTILE.has(e.name) && e.name !== 'creeper' &&
      e.position.distanceTo(bot.entity.position) < 2.2 && Math.abs(e.position.y - bot.entity.position.y) < 1.5)
    if (intruder && weapon(ctx)) await attack(ctx, intruder, { timeout: 4000, retreatAt: 0 })
    await eat(ctx)
    const waited = Date.now() - start
    const me = bot.entity.position
    const outside = Object.values(bot.entities).some((e) => HOSTILE.has(e.name) && e.position.distanceTo(me) < 10)
    const healed = bot.health >= 17
    // with sword and shield there is no need to sit out the whole night
    const dark = exposed && isNight(bot) && armorPieces(ctx) < 2 && !(hasShield(ctx) && weapon(ctx))
    const canHeal = bot.food >= 18 || [...FOODS, 'chicken', 'rotten_flesh'].some((n) => ctx.count(n))
    if (!outside && !dark && (healed || (!canHeal && waited > 30000))) break
    // never wait forever: a mob may just be standing in a cave next door
    // coming out hurt while they are still standing around is how the bot got killed
    const patience = outside && !healed ? 4 * 60000 : dark ? 7 * 60000 : 120000
    if (waited > patience && (healed || !canHeal || waited > 8 * 60000)) break
    await ctx.sleep(1000)
  }
  ctx.think('Coming out again')
  // up first: left to itself the next walk may well tunnel downwards from down here
  await tryGoto(ctx, new ctx.goals.GoalY(ground), { timeout: 30000, interruptible: false })
  return true
}

// Get away: run until out of their sight, under ground if the bot is in no shape to face them.
// Walking back to work with the same mob still there is how the bot gets shot dead.
async function retreat (ctx, list) {
  const { bot } = ctx
  const first = list[0]
  const origin = bot.entity.position.clone()
  const clear = (range) => !threats(ctx).some((e) => e.position.distanceTo(bot.entity.position) < range || (e.name === 'creeper' && fusing(e)))
  const desperate = bot.health <= 10 || !weapon(ctx)
  ctx.retreats = (ctx.retreats || 0) + 1
  // work stays away from here for a while, see collect()
  ctx.danger = { pos: first.position.clone(), until: Date.now() + 3 * 60000 }
  for (let round = 0; round < 3; round++) {
    // digging in takes a few seconds, only start with a head start
    if (desperate && clear(6) && await hide(ctx)) return
    ctx.think(`Danger (${first.name}), retreating`)
    const from = threats(ctx)[0] || first
    await flee(ctx, from.position, 20)
    if (bot.health < 16 && clear(8)) await eat(ctx)
    if (clear(20)) break
    if (bot.entity.position.distanceTo(origin) > 40) break
  }
  // still after us, or too weak to go on: a roof over the head ends it
  if (desperate && (!clear(20) || bot.health <= 6)) await hide(ctx)
}

// stop whatever the bot is doing, the running step notices and calls the reflexes again
function interrupt (bot) {
  bot.pathfinder.setGoal(null)
  if (bot.targetDigBlock) bot.stopDigging()
  if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
}

// a spot that just killed the bot twice is not worth the things lying there
function weighRecovery (ctx) {
  const death = ctx.memory.get('death')
  if (!death) return
  const before = ctx.memory.get('lastDeathSpot')
  ctx.memory.set('lastDeathSpot', { pos: death.pos, time: death.time })
  if (!before || death.time - before.time > 5 * 60000) return
  const dist = Math.hypot(death.pos[0] - before.pos[0], death.pos[1] - before.pos[1], death.pos[2] - before.pos[2])
  if (dist > 48) return
  ctx.think('Died there again, leaving the things')
  ctx.memory.set('death', null)
}

// Passing water with an empty bucket: fill it, without a step out of the way. Not while the
// portal is being cast, where the empty bucket is waiting for lava.
async function refill (ctx) {
  if (ctx.refilling || !['wood', 'stone', 'food', 'iron', 'goldboots', 'armor', 'diamonds'].includes(ctx.goalId) ||
    ctx.dimension() !== 'overworld' || !ctx.count('bucket') || ctx.count('water_bucket') ||
    Date.now() - (ctx.refilled || 0) < 10000) return
  ctx.refilled = Date.now()
  ctx.refilling = true
  try {
    await require('../../goals/overworld').fillWater(ctx, { nearby: 4 }) // lazy: overworld depends on this file
  } catch (err) {
    if (err instanceof ctx.Abort) throw err
  } finally {
    ctx.refilling = false
  }
}

// Runs between all steps of a goal.
function install (ctx) {
  const { bot } = ctx
  let busy = false
  weighRecovery(ctx)
  hazards.install(ctx)
  extras.born(ctx)
  bot.once('death', () => ctx.memory.set('diedSince', true))
  let health = bot.health
  const hurt = () => {
    if (ctx.aborted) return bot.removeListener('health', hurt)
    if (bot.health < health) ctx.hurtAt = Date.now()
    health = bot.health
  }
  bot.on('health', hurt)
  // Which mobs are on their way here: judged by their own steps towards where the bot is now, so
  // that walking past a standing one does not count.
  const trail = new Map() // id -> { pos, at, closing }
  const coming = (e) => {
    const now = Date.now()
    let t = trail.get(e.id)
    if (!t || now - t.at > 2000) {
      if (trail.size > 100) trail.clear()
      trail.set(e.id, t = { pos: e.position.clone(), at: now, closing: false })
    } else if (now - t.at >= 500) {
      const me = bot.entity.position
      t.closing = t.pos.distanceTo(me) - e.position.distanceTo(me) > 0.4
      t.pos = e.position.clone()
      t.at = now
    }
    return t.closing
  }
  // mobs that are worth dropping the current work for
  const pressing = () => {
    const me = bot.entity.position
    // on a narrow footing only what can be hit from here is worth stopping for: see attack()
    const narrow = onLedge(ctx)
    return threats(ctx).some((e) => {
      const dist = e.position.distanceTo(me)
      if (narrow) return dist < 3.8 || (fusing(e) && hasShield(ctx))
      if (e.name === 'creeper') return dist < 6 || fusing(e)
      if (ARCHERS.has(e.name)) return dist < (weapon(ctx) || hasShield(ctx) ? 16 : 12)
      // unarmed: keep clear early
      if (!weapon(ctx)) return dist < 7
      // at night: whatever is on its way here is met early, before it is at the bot's back
      const night = ctx.dimension() === 'overworld' && isNight(bot)
      if (night && dist < 8 && coming(e)) return true
      const alert = night && bot.health >= 14 && armorPieces(ctx) >= 2
      return dist < (alert ? 6 : 4.5)
    })
  }
  ctx.threat = () => !busy && !ctx.fighting && (!!ctx.emergency || pressing())

  ctx.reflexes = async () => {
    if (busy) return
    busy = true
    try {
      while (ctx.emergency && !ctx.aborted) await ctx.sleep(100)
      await equipArmor(ctx)
      for (let i = 0; i < 12 && !ctx.emergency; i++) {
        if (!pressing()) break
        const list = threats(ctx)
        if (onLedge(ctx)) {
          await attack(ctx, list[0], { timeout: 5000, retreatAt: 0 })
        } else if (canFight(ctx, list)) {
          const foe = list[0]
          ctx.think(`Fighting off ${foe.name}`)
          const retreatAt = atThroat(bot) ? 0 : armorPieces(ctx) >= 3 ? 6 : 8
          if (!await attack(ctx, foe, { timeout: 15000, retreatAt }) && bot.health >= retreatAt && !ctx.emergency) {
            // unreachable: leave it alone for a moment
            ctx.blacklist.add(foe.id)
            setTimeout(() => ctx.blacklist.delete(foe.id), 6000)
          }
        } else await retreat(ctx, list)
      }
      // badly hurt and nothing to heal with: hunger cannot be helped, hiding can
      if (bot.health <= 6 && ctx.dimension() === 'overworld' && isNight(bot) && skyHeight(ctx) === null) await hide(ctx)
      if (!pressing()) await eat(ctx)
    } finally {
      release(bot)
      busy = false
    }
    // not part of the reflexes proper: threats have to interrupt this like any other work
    if (!pressing() && !ctx.emergency && !ctx.fighting) {
      await grabDiamonds(ctx)
      await refill(ctx)
      await extras.tick(ctx)
    }
  }

  // Digging and waiting at a furnace never reach a checkpoint in time: break them off.
  let ticks = 0
  const drop = ctx.movements.maxDropDown
  const watch = () => {
    if (ctx.aborted) return bot.removeListener('physicsTick', watch)
    if (++ticks % 5 || busy || ctx.fighting || ctx.emergency || !(bot.health > 0)) return
    // falls hurt more when health is low
    ctx.movements.maxDropDown = bot.health < 10 ? Math.min(drop, 2) : drop
    if ((bot.targetDigBlock || bot.currentWindow) && pressing()) interrupt(bot)
  }
  bot.on('physicsTick', watch)

  // A creeper about to blow up leaves a second and a half: no time to wait for a checkpoint.
  let guarding = false
  const guard = () => {
    if (ctx.aborted) return bot.removeListener('physicsTick', guard)
    if (!(bot.health > 0) || ctx.emergency) return
    const creeper = hasShield(ctx) && blocking(ctx)
    if (creeper) {
      if (!guarding) {
        ctx.think('A creeper is hissing, shield up')
        interrupt(bot)
      }
      guarding = true
      bot.lookAt(creeper.position.offset(0, 1, 0), true)
      for (const c of ['forward', 'back', 'sprint']) bot.setControlState(c, false)
      if (onLedge(ctx)) bot.setControlState('sneak', true)
      // a use that started on the main hand (eating) would keep the shield down
      if (!bot.shieldUp) bot.deactivateItem()
      raise(bot, true)
    } else if (guarding) {
      guarding = false
      bot.setControlState('sneak', false)
      if (!ctx.fighting) raise(bot, false)
    }
  }
  bot.on('physicsTick', guard)
  const sleep = ctx.sleep
  ctx.sleep = async (ms) => {
    await sleep(ms)
    // long waits (smelting) look around as well
    if (ms >= 1000 && !busy && !ctx.fighting && pressing()) {
      if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
      await ctx.reflexes()
    }
  }
}

module.exports = { install, FOODS }
