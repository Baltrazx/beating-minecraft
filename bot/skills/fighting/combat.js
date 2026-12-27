const { Vec3 } = require('vec3')
const { goto, tryGoto } = require('../moving/move')
const { best, equip } = require('../crafting/inventory')
const stats = require('../../records/stats')
const { onLedge } = require('../moving/footing')

const HOSTILE = new Set(['zombie', 'husk', 'drowned', 'skeleton', 'stray', 'bogged', 'creeper', 'spider',
  'cave_spider', 'witch', 'slime', 'magma_cube', 'zombie_villager', 'pillager', 'vindicator', 'silverfish',
  'blaze', 'wither_skeleton', 'hoglin', 'piglin_brute'])
const ARCHERS = new Set(['skeleton', 'stray', 'bogged', 'pillager', 'blaze'])
const REACH = 3 // eyes to hitbox
// time until a weapon hits at full strength again (ms)
const COOLDOWN = { sword: 630, wooden_axe: 1260, stone_axe: 1260, iron_axe: 1120, golden_axe: 1000, diamond_axe: 1000, netherite_axe: 1000 }

function weapon (ctx) {
  return best(ctx, 'sword') || best(ctx, 'axe')
}

const hasShield = (ctx) => ctx.bot.inventory.slots[45]?.name === 'shield'
const wearsGold = (bot) => [5, 6, 7, 8].some((s) => bot.inventory.slots[s]?.name.startsWith('golden_'))
const armorPieces = (ctx) => [5, 6, 7, 8].filter((s) => ctx.bot.inventory.slots[s]).length

// is there a clear line from the eyes to the middle or the head of the entity
function visible (bot, entity) {
  const eye = bot.entity.position.offset(0, 1.62, 0)
  return [0.5, 0.9].some((part) => {
    const to = entity.position.offset(0, (entity.height || 1) * part, 0)
    const dir = to.minus(eye)
    const length = dir.norm()
    if (length < 0.5) return true
    const hit = bot.world.raycast(eye, dir.scaled(1 / length), length, (block) => block.boundingBox === 'block')
    return !hit
  })
}

// from the eyes to the closest point of the target's hitbox
function reachTo (bot, e) {
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const half = (e.width || 0.6) / 2
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v))
  return eye.distanceTo(new Vec3(
    clamp(eye.x, e.position.x - half, e.position.x + half),
    clamp(eye.y, e.position.y, e.position.y + (e.height || 1.8)),
    clamp(eye.z, e.position.z - half, e.position.z + half)))
}

// a creeper that is about to blow up
const fusing = (e) => e.name === 'creeper' && (e.metadata?.[16] === 1 || e.metadata?.[18] === true)

// how close a mob has to be to matter
function dangerRange (ctx, e) {
  if (e.name === 'creeper') return 8
  if (ARCHERS.has(e.name)) return 16
  return 8 // as far out as the night watch looks, see reflexes.js
}

// Hostile mobs that can get at the bot, the most urgent first.
function threats (ctx) {
  const { bot } = ctx
  const me = bot.entity.position
  const found = []
  for (const e of Object.values(bot.entities)) {
    if (!HOSTILE.has(e.name) || ctx.blacklist.has(e.id) || e.isValid === false) continue
    // piglins leave gold wearers alone, unless someone starts a fight with them
    if (e.name === 'piglin' && wearsGold(bot) && !(Date.now() - (ctx.hurtAt || 0) < 3000 && e.position.distanceTo(me) < 5)) continue
    const dist = e.position.distanceTo(me)
    if (dist > dangerRange(ctx, e) || Math.abs(e.position.y - me.y) > (ARCHERS.has(e.name) ? 8 : 4)) continue
    if (dist > 2 && !visible(bot, e)) continue
    // lower is more urgent
    let score = dist
    if (e.name === 'creeper') score -= fusing(e) ? 8 : 2
    if (ARCHERS.has(e.name)) score -= 2
    found.push({ e, score })
  }
  return found.sort((a, b) => a.score - b.score).map((f) => f.e)
}

// would a step in this direction be a step into the void, lava or fire
function safeStep (bot, dx, dz) {
  const p = bot.entity.position.offset(dx * 0.9, 0.1, dz * 0.9).floored()
  const bad = (b) => !b || /lava|fire|magma|cactus|sweet_berry|powder_snow|campfire/.test(b.name)
  if (bad(bot.blockAt(p)) || bad(bot.blockAt(p.offset(0, 1, 0)))) return false
  for (let y = 0; y <= 3; y++) {
    const b = bot.blockAt(p.offset(0, -y, 0))
    if (bad(b)) return false
    if (b.boundingBox === 'block' || b.name === 'water') return true
  }
  return false
}

function raise (bot, on) {
  if (on === !!bot.shieldUp) return
  if (on) bot.activateItem(true)
  else bot.deactivateItem()
  bot.shieldUp = on
}

// A raised shield swallows the whole blast, as long as the bot faces it.
const blocking = (ctx) => Object.values(ctx.bot.entities).find((e) => fusing(e) &&
  e.position.distanceTo(ctx.bot.entity.position) < 7)

function release (bot) {
  raise(bot, false)
  for (const c of ['forward', 'back', 'left', 'right', 'sprint', 'jump']) bot.setControlState(c, false)
}

// Keys for walking forward (1) or backward (-1) while looking at the enemy, if the ground allows.
function walk (bot, dir) {
  const yaw = bot.entity.yaw
  const dx = -Math.sin(yaw) * dir
  const dz = -Math.cos(yaw) * dir
  const go = dir !== 0 && safeStep(bot, dx, dz)
  bot.setControlState('forward', go && dir > 0)
  bot.setControlState('back', go && dir < 0)
  // hop up a step
  bot.setControlState('jump', (go && bot.entity.isCollidedHorizontally) || bot.entity.isInWater)
  return go
}

// Room to jump and nothing nasty around: only in the Overworld, the other places are left alone.
function canCrit (ctx) {
  const { bot } = ctx
  if (ctx.noCrit || ctx.dimension() !== 'overworld' || bot.entity.isInWater) return false
  const me = bot.entity.position
  if (bot.blockAt(me.offset(0, 2.3, 0))?.boundingBox !== 'empty') return false
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([x, z]) => [0, -1].every((y) => !/lava|fire|magma/.test(bot.blockAt(me.offset(x, y, z))?.name)))
}

// Somebody close enough to hit: no time for a meal.
function crowded (bot) {
  return Object.values(bot.entities).some((e) => {
    if (e === bot.entity || !e.position || e.position.distanceTo(bot.entity.position) > 5) return false
    // an enderman is only a matter once it is angry, a piglin leaves gold alone
    if (e.name === 'enderman') return e.metadata?.[17] === true || e.metadata?.[18] === true
    return HOSTILE.has(e.name) && !(e.name === 'piglin' && wearsGold({ bot }))
  })
}

// A meal takes a second and a half, and every blow struck in between starts it over: fight first
// and eat afterwards. Golden apples are what one eats in a fight.
function meals (bot) {
  const consume = bot.consume
  bot.consume = async (...args) => {
    // eating takes the shield down, golden apple or not (the blaze fight has its own meals)
    // badly hurt it eats come what may: dying mid-meal is no worse than dying without one
    if (bot.health <= 8) return consume.apply(bot, args)
    if (Object.values(bot.entities).some((e) => e.name === 'blaze' && e.position.distanceTo(bot.entity.position) < 24 &&
      visible(bot, e))) throw new Error('Not eating in sight of a blaze')
    if (/golden_apple/.test(bot.heldItem?.name)) return consume.apply(bot, args)
    if (crowded(bot)) throw new Error('Not eating with an enemy at hand')
    let watch
    const attacked = new Promise((resolve, reject) => {
      watch = setInterval(() => {
        if (!crowded(bot)) return
        bot.deactivateItem()
        reject(new Error('Stopped eating: an enemy came close'))
      }, 100)
    })
    const eating = consume.apply(bot, args)
    eating.catch(() => {}) // left behind when the meal is broken off
    try {
      return await Promise.race([eating, attacked])
    } finally {
      clearInterval(watch)
    }
  }
}

// An angry enderman standing at (or in) the bot: no wall gets built between the two, and it
// cannot be run from. Hitting it is all there is.
const atThroat = (bot) => Object.values(bot.entities).find((e) => e.name === 'enderman' &&
  (e.metadata?.[17] === true || e.metadata?.[18] === true) &&
  Math.hypot(e.position.x - bot.entity.position.x, e.position.z - bot.entity.position.z) < 2.5 &&
  Math.abs(e.position.y - bot.entity.position.y) < 2.5)

// Every blow lands with the sword (or an axe), whatever was in the hand a moment ago.
function armed (bot) {
  meals(bot)
  const hit = bot.attack
  bot.attack = (target, ...rest) => {
    // boats are broken by hand; a swap in the middle of a window would lose the window
    const item = !/boat|raft|minecart/.test(target.name) && !bot.currentWindow && weapon({ bot })
    if (!item || bot.heldItem?.type === item.type) return hit(target, ...rest)
    const slot = bot.inventory.slots.indexOf(item) - 36
    if (slot >= 0) {
      bot.setQuickBarSlot(slot)
      return hit(target, ...rest)
    }
    bot.equip(item, 'hand').then(() => hit(target, ...rest), () => hit(target, ...rest))
  }
}

// Fight until the target is gone. Hits whatever else comes within reach, too.
// Returns true if the target died, false on giving up (time, low health).
async function attack (ctx, target, { timeout = 30000, retreatAt = 7 } = {}) {
  const { bot } = ctx
  const item = weapon(ctx)
  if (item) await bot.equip(item, 'hand')
  const kind = item?.name.endsWith('_sword') ? 'sword' : item?.name
  const cooldown = item ? COOLDOWN[kind] || 1100 : 300
  const deadline = Date.now() + timeout
  const hostile = HOSTILE.has(target.name) || target.name === 'enderman'
  // walking straight at it does not work around walls and holes
  let blocked = 0
  let detour = 0
  let lastHit = 0
  let lastSeen = Date.now()
  let outOfReach = Date.now()
  let braced = false
  const wasFighting = ctx.fighting
  ctx.fighting = true
  try {
    while (bot.entities[target.id] && target.isValid !== false) {
      if (ctx.aborted) throw new ctx.Abort(ctx.aborted)
      // no running off while a creeper hisses: that would turn the back to the blast
      const hissing = hasShield(ctx) && blocking(ctx)
      if (Date.now() > deadline || (bot.health < retreatAt && !hissing) || ctx.emergency) return false
      // the chase may have dug or bridged: back to the weapon, early enough for it to recover
      if (item && bot.heldItem?.type !== item.type && !bot.targetDigBlock && !bot.pathfinder.isBuilding()) await bot.equip(item, 'hand')
      let foe = target
      if (hostile) {
        const near = threats(ctx)
        // a creeper always comes first, otherwise take what is already in reach
        const creeper = near.find((e) => e.name === 'creeper' && e.position.distanceTo(bot.entity.position) < 5)
        if (hissing) foe = hissing
        else if (creeper) foe = creeper
        else if (reachTo(bot, target) > REACH) foe = near.find((e) => reachTo(bot, e) <= REACH) || target
      }
      const dist = bot.entity.position.distanceTo(foe.position)
      const reach = reachTo(bot, foe)
      const dy = foe.position.y - bot.entity.position.y
      const seen = visible(bot, foe)
      if (seen) lastSeen = Date.now()
      else if (Date.now() - lastSeen > 6000) return false
      const shield = hostile && hasShield(ctx)
      const ready = Date.now() - lastHit >= cooldown

      if (onLedge(ctx)) {
        // Not one step from here: a dodge or a chase on a bridge ends in the lava. Hold on,
        // hit whatever comes close, hide behind the shield from the rest.
        braced = true
        if (bot.pathfinder.goal) bot.pathfinder.setGoal(null)
        for (const key of ['forward', 'back', 'left', 'right', 'sprint', 'jump']) bot.setControlState(key, false)
        bot.setControlState('sneak', true)
        await bot.lookAt(foe.position.offset(0, (foe.height || 1.8) * 0.8, 0), true)
        const hiss = foe.name === 'creeper' && fusing(foe)
        if (reach <= REACH) outOfReach = Date.now()
        else if (Date.now() - outOfReach > 3000 && !hiss) return false
        if (ready && reach <= REACH && !hiss) {
          raise(bot, false)
          bot.attack(foe)
          lastHit = Date.now()
        } else raise(bot, shield && (hiss || ARCHERS.has(foe.name) || Date.now() - lastHit > 100))
      } else if (dist > 6 || !seen || Math.abs(dy) > 1.6 || Date.now() < detour) {
        if (braced) bot.setControlState('sneak', braced = false)
        // far off: walk there, behind the shield if it shoots
        if (!bot.pathfinder.goal) {
          bot.setControlState('forward', false)
          bot.setControlState('back', false)
          bot.pathfinder.setGoal(new ctx.goals.GoalFollow(foe, 2), true)
        }
        if (seen && shield && ARCHERS.has(foe.name)) {
          await bot.lookAt(foe.position.offset(0, foe.height * 0.8, 0), true)
          raise(bot, true)
        } else raise(bot, false)
      } else {
        if (braced) bot.setControlState('sneak', braced = false)
        if (bot.pathfinder.goal) bot.pathfinder.setGoal(null)
        await bot.lookAt(foe.position.offset(0, (foe.height || 1.8) * 0.8, 0), true)
        const creeper = foe.name === 'creeper'
        const crit = hostile && !creeper && canCrit(ctx)
        const stopped = ready && !creeper && reach > REACH && (bot.entity.isCollidedHorizontally ||
          !(bot.controlState.forward || bot.controlState.back))
        blocked = stopped ? blocked + 1 : 0
        if (blocked > 25) {
          blocked = 0
          detour = Date.now() + 3000
        }
        if (creeper && fusing(foe) && dist < 5) {
          // the shield swallows the whole blast, without one only distance helps
          if (shield) {
            walk(bot, 0)
            raise(bot, true)
          } else {
            raise(bot, false)
            walk(bot, -1)
          }
        } else if (ready && reach <= REACH && !(crit && !bot.entity.onGround && bot.entity.velocity.y > -0.08)) {
          raise(bot, false)
          bot.setControlState('back', false)
          if (crit && !bot.entity.onGround) {
            // falling: a critical hit, which sprinting would spoil
            bot.setControlState('sprint', false)
          } else {
            // a sprint hit knocks the enemy further back
            bot.setControlState('forward', true)
            bot.setControlState('sprint', true)
            await ctx.sleep(50)
          }
          bot.attack(foe)
          lastHit = Date.now()
          bot.setControlState('sprint', false)
          bot.setControlState('forward', false)
        } else if (hostile) {
          const since = Date.now() - lastHit
          const archer = ARCHERS.has(foe.name)
          // close in for the next blow, keep the distance in between
          const want = archer ? 1.8 : ready || since > cooldown - 150 ? 2.4 : 3.4
          // a creeper starts to hiss within three blocks: without a shield stay at the very edge
          // of the own reach, with one just hit it and block
          const moving = creeper && !shield
            ? walk(bot, reach > (ready ? 2.95 : 4) ? 1 : reach < (ready ? 2.7 : 3.8) ? -1 : 0)
            : walk(bot, reach > want + 0.2 ? 1 : !archer && reach < want - 0.4 ? -1 : 0)
          const close = archer || reach < 2.2 || (!moving && reach < 3.5) || foe.name.endsWith('spider')
          raise(bot, shield && close && since > 100 && since < cooldown - 100)
          if (archer && shield && reach > REACH) raise(bot, true)
          bot.setControlState('sprint', reach > 3.5 && !bot.shieldUp)
          // jump shortly before the weapon is ready again, so that the blow lands on the way down
          if (crit && since > cooldown - 350 && reach < REACH + 0.2 && bot.entity.onGround) {
            raise(bot, false)
            bot.setControlState('sprint', false)
            bot.setControlState('jump', true)
          }
        } else {
          walk(bot, 1)
          bot.setControlState('sprint', reach > 3.5)
        }
      }
      await ctx.sleep(50)
    }
  } finally {
    ctx.fighting = wasFighting
    bot.pathfinder.setGoal(null)
    release(bot)
    if (braced) bot.setControlState('sneak', false)
  }
  if (lastHit) stats.add('killed', target.name)
  return true
}

// Run until nothing hostile is near, without digging or building on the way.
async function flee (ctx, from, distance = 16) {
  const { bot, goals } = ctx
  if (onLedge(ctx)) return false // see attack(): running is what kills up here
  const enemies = () => {
    const near = Object.values(bot.entities).filter((e) => HOSTILE.has(e.name) &&
      e.position.distanceTo(bot.entity.position) < distance + 4 && Math.abs(e.position.y - bot.entity.position.y) < 6)
    return near.length ? near.map((e) => e.position.clone()) : [from.clone()]
  }
  const spots = enemies()
  const start = bot.entity.position.clone()
  const closest = (node) => Math.min(...spots.map((p) => Math.hypot(node.x + 0.5 - p.x, node.z + 0.5 - p.z)))
  class Away extends goals.Goal {
    // our pathfinder searches in a thread of its own and needs the goal described
    data () { return { type: 'GoalAway', args: [spots.map(({ x, z }) => ({ x, z })), { x: start.x, z: start.z }, distance] } }

    heuristic (node) {
      return Math.max(0, distance - closest(node)) * 1.5
    }

    isEnd (node) {
      return closest(node) >= distance || Math.hypot(node.x - start.x, node.z - start.z) >= distance * 2
    }
  }
  const run = Object.assign(Object.create(Object.getPrototypeOf(ctx.movements)), ctx.movements, { canDig: false, allow1by1towers: false, scafoldingBlocks: [] })
  const think = bot.pathfinder.thinkTimeout
  bot.pathfinder.setMovements(run)
  bot.pathfinder.thinkTimeout = 1500
  try {
    release(bot)
    return await tryGoto(ctx, new Away(), { timeout: 5000, interruptible: false })
  } finally {
    bot.pathfinder.thinkTimeout = think
    bot.pathfinder.setMovements(ctx.movements)
  }
}

// Aim with drop compensation (arrow: gravity 0.05, drag 0.99 per tick, speed 3 at full draw).
function aimAt (from, to) {
  const dx = to.x - from.x
  const dz = to.z - from.z
  const flat = Math.hypot(dx, dz)
  const height = to.y - from.y
  let bestPitch = 0
  let bestMiss = Infinity
  for (let pitch = -1.2; pitch <= 1.4; pitch += 0.01) {
    let x = 0
    let y = 0
    let vx = Math.cos(pitch) * 3
    let vy = Math.sin(pitch) * 3
    for (let t = 0; t < 200 && x < flat; t++) {
      x += vx
      y += vy
      vx *= 0.99
      vy = vy * 0.99 - 0.05
    }
    const miss = x >= flat ? Math.abs(y - height) : Infinity
    if (miss < bestMiss) {
      bestMiss = miss
      bestPitch = pitch
    }
  }
  return { yaw: Math.atan2(-dx, -dz), pitch: bestPitch }
}

async function shoot (ctx, position, velocity = new Vec3(0, 0, 0)) {
  const { bot } = ctx
  if (!await equip(ctx, 'bow') || !ctx.count('arrow')) return false
  bot.activateItem()
  await ctx.sleep(1150)
  const eye = bot.entity.position.offset(0, 1.6, 0)
  const flightTicks = eye.distanceTo(position) / 2.7
  const { yaw, pitch } = aimAt(eye, position.plus(velocity.scaled(flightTicks)))
  await bot.look(yaw, pitch, true)
  await ctx.sleep(100)
  bot.deactivateItem()
  await ctx.sleep(300)
  return true
}

module.exports = { HOSTILE, ARCHERS, attack, flee, shoot, weapon, aimAt, goto, threats, visible, fusing, hasShield, armorPieces, release, raise, blocking, wearsGold, armed, crowded, atThroat }
