// The fight against the Ender Dragon, alone and without any help from the server.
//
// What wins it: the dragon sits down on the fountain every minute or so, and then every sword blow
// on its head counts in full. Right under its chin, a little in front of the fountain's centre,
// the head is in reach and the breath it pours out lands just behind the bot.
const { Vec3 } = require('vec3')
const { goto, tryGoto } = require('../skills/move')
const { equip } = require('../skills/inventory')
const { weapon } = require('../skills/combat')
const { FOODS } = require('../skills/survival')

// the dragon's phases as the server numbers them
const APPROACH = 2
const LANDING = 3
const FLAMING = 5
const SCANNING = 6
const ROARING = 7
const CHARGING = 8
const DYING = 9
const SITTING = new Set([FLAMING, SCANNING, ROARING])

const dragonOf = (ctx) => Object.values(ctx.bot.entities).find((e) => e.name === 'ender_dragon')
const phaseOf = (boss) => boss?.metadata?.[16]
const healthOf = (boss) => boss?.metadata?.[9]
const flatDist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

// The dragon can leave the range we see it in, so its absence proves nothing. The way home
// opening in the middle of the island does. Looked up cell by cell: a block search that finds
// nothing stalls the bot for seconds, deadly in this fight.
function exitOpen (ctx) {
  for (let y = 50; y <= 80; y++) {
    for (let x = -2; x <= 2; x++) {
      for (let z = -2; z <= 2; z++) {
        if (ctx.bot.blockAt(new Vec3(x, y, z))?.name === 'end_portal') return true
      }
    }
  }
  return false
}

// height a player stands at in this column
function ground (ctx, x, z, from = 100) {
  for (let y = from; y > 40; y--) {
    const block = ctx.bot.blockAt(new Vec3(Math.floor(x), y, Math.floor(z)))
    if (block?.boundingBox === 'block') return y + 1
  }
  return null
}

// --- aiming ---------------------------------------------------------------------------------

// Pitch at which a fully drawn arrow from `eye` hits `target` without a block in the way.
// Flies the arrow tick by tick like the server does, so it also finds high arcs onto pillars.
function solveShot (ctx, eye, target) {
  const { bot } = ctx
  const dx = target.x - eye.x
  const dz = target.z - eye.z
  const flat = Math.hypot(dx, dz) || 0.01
  const height = target.y - eye.y
  const clear = (pitch) => {
    let x = 0
    let y = 0
    let vx = Math.cos(pitch) * 3
    let vy = Math.sin(pitch) * 3
    for (let t = 0; t < 100; t++) {
      for (let k = 0; k < 6; k++) {
        const px = x + vx * k / 6
        const py = y + vy * k / 6
        if (Math.hypot(px - flat, py - height) < 1.2) return true
        if (bot.blockAt(eye.offset(dx / flat * px, py, dz / flat * px))?.boundingBox === 'block') return false
      }
      x += vx
      y += vy
      vx *= 0.99
      vy = vy * 0.99 - 0.05
    }
    return false
  }
  for (let pitch = -0.7; pitch <= 1.45; pitch += 0.004) {
    let x = 0
    let y = 0
    let vx = Math.cos(pitch) * 3
    let vy = Math.sin(pitch) * 3
    while (x + vx < flat && vx > 0.3) {
      x += vx
      y += vy
      vx *= 0.99
      vy = vy * 0.99 - 0.05
    }
    const at = y + vy * (flat - x) / vx
    if (vx > 0.3 && Math.abs(at - height) < 0.4 && clear(pitch)) return { yaw: Math.atan2(-dx, -dz), pitch }
  }
}

// an enderman whose eyes we would meet looking this way comes for us
function meetsEnderman (ctx, yaw, pitch) {
  const { bot } = ctx
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const dir = new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch))
  return Object.values(bot.entities).some((e) => {
    if (e.name !== 'enderman' || e.metadata?.[17] === true) return false
    const to = e.position.offset(0, 2.55, 0).minus(eye)
    const along = to.dot(dir)
    return along > 0 && along < 64 && to.minus(dir.scaled(along)).norm() < 0.6
  })
}

// Draw, aim, let go. `stop` breaks off and keeps the arrow.
async function loose (ctx, target, { moving = false, stop = () => false } = {}) {
  const { bot } = ctx
  // switching the hotbar slot lowers the bow without wasting the arrow
  const lower = () => {
    bot.setQuickBarSlot((bot.quickBarSlot + 1) % 9)
    return false
  }
  if (stop() || !ctx.count('arrow') || !await equip(ctx, 'bow')) return false
  const eye = () => bot.entity.position.offset(0, 1.52, 0)
  bot.activateItem()
  await ctx.sleep(900)
  if (stop()) return lower()
  const before = target()?.clone()
  await ctx.sleep(300)
  if (stop() || !before || !target()) return lower()
  // blocks per tick, lead by the time the arrow needs
  const velocity = moving ? target().minus(before).scaled(1 / 6) : new Vec3(0, 0, 0)
  const at = target().plus(velocity.scaled(eye().distanceTo(target()) / 2.6))
  const aim = solveShot(ctx, eye(), at)
  if (!aim || meetsEnderman(ctx, aim.yaw, aim.pitch)) return lower()
  await bot.look(aim.yaw, aim.pitch, true)
  await ctx.sleep(120)
  bot.deactivateItem()
  await ctx.sleep(200)
  return true
}

// --- crystals -------------------------------------------------------------------------------

// Two crystals sit in a cage of iron bars no arrow gets through.
function caged (ctx, crystal) {
  const p = crystal.position.floored()
  return [[2, 0], [-2, 0], [0, 2], [0, -2]].some(([x, z]) =>
    [0, 1, 2].some((y) => ctx.bot.blockAt(p.offset(x, y, z))?.name === 'iron_bars'))
}

const crystals = (ctx) => Object.values(ctx.bot.entities)
  .filter((e) => e.name === 'end_crystal' && !ctx.blacklist.has(e.id) && !caged(ctx, e))
  .sort((a, b) => a.position.distanceTo(ctx.bot.entity.position) - b.position.distanceTo(ctx.bot.entity.position))

// Somewhere on the island from which the crystal is in sight. Those on tall pillars hide behind
// their own rim from close up.
function firingSpot (ctx, crystal) {
  const target = crystal.position.offset(0, 1, 0)
  const spots = []
  for (const radius of [22, 28, 40, 55]) {
    for (let i = 0; i < 16; i++) {
      const x = Math.floor(crystal.position.x + Math.cos(i * Math.PI / 8) * radius) + 0.5
      const z = Math.floor(crystal.position.z + Math.sin(i * Math.PI / 8) * radius) + 0.5
      // well clear of the island's edge
      if (Math.hypot(x, z) > 55) continue
      const y = ground(ctx, x, z)
      if (y !== null && y < 75) spots.push(new Vec3(x, y, z))
    }
  }
  spots.sort((a, b) => a.distanceTo(ctx.bot.entity.position) - b.distanceTo(ctx.bot.entity.position))
  return spots.find((p) => solveShot(ctx, p.offset(0, 1.52, 0), target))
}

// --- staying alive --------------------------------------------------------------------------

// radius of a cloud of dragon breath, standing inside costs a third of the health every second
const cloudRadius = (e) => e.metadata?.[8] ?? 3
const cloudAt = (ctx, pos, margin = 0.4) => Object.values(ctx.bot.entities).find((e) => e.name === 'area_effect_cloud' &&
  flatDist(e.position, pos) < cloudRadius(e) + margin && Math.abs(e.position.y - pos.y) < 4)
const angryNear = (ctx) => ctx.bot.nearestEntity((e) => e.name === 'enderman' && e.metadata?.[17] === true &&
  e.position.distanceTo(ctx.bot.entity.position) < 4.5)

// Can we run this way: no edge to fall off and nothing higher than a step in the way.
function runnable (ctx, angle) {
  const { bot } = ctx
  const solid = (p) => bot.blockAt(p)?.boundingBox === 'block'
  let feet = bot.entity.position.floored()
  for (let d = 1; d <= 5; d++) {
    const next = bot.entity.position.offset(Math.cos(angle) * d, 0, Math.sin(angle) * d)
    let p = new Vec3(Math.floor(next.x), feet.y, Math.floor(next.z))
    if (solid(p)) p = p.offset(0, 1, 0)
    if (solid(p) || solid(p.offset(0, 1, 0))) return false
    let drop = 0
    while (drop < 4 && !solid(p.offset(0, -1 - drop, 0))) drop++
    if (drop === 4) return false
    feet = p.offset(0, -drop, 0)
  }
  return true
}

// Purple clouds, fireballs, angry endermen and long falls cannot wait for the next step of the
// fight, so they are watched every tick. While `danger.active` the fight keeps its hands off.
function watchDanger (ctx) {
  const { bot } = ctx
  const danger = { active: false }
  let running = false
  let lastHit = 0
  let equipping = false
  let peak = null
  let water = false

  const take = (item) => {
    if (bot.heldItem?.name === item.name) return true
    if (!equipping) {
      equipping = true
      bot.equip(item, 'hand').catch(() => {}).finally(() => { equipping = false })
    }
    return false
  }
  // nothing else may steer now, and a drawn bow can neither strike nor run
  const takeOver = () => {
    danger.active = true
    if (bot.pathfinder.goal) bot.pathfinder.setGoal(null)
    if (bot.usingHeldItem) bot.deactivateItem()
  }
  const calm = () => {
    if (running) bot.clearControlStates()
    running = false
    danger.active = false
  }

  // thrown into the air by the dragon: water below takes the fall
  const falling = () => {
    const { entity } = bot
    if (entity.onGround || entity.isInWater) {
      peak = null
      return false
    }
    peak = Math.max(peak ?? entity.position.y, entity.position.y)
    if (peak - entity.position.y < 4 || entity.velocity.y > -0.5) return false
    const bucket = ctx.item('water_bucket')
    if (!bucket) return false
    takeOver()
    if (!take(bucket)) return true
    bot.look(entity.yaw, -Math.PI / 2, true)
    const below = bot.blockAt(entity.position.offset(0, -3.5, 0))
    const under = bot.blockAt(entity.position.offset(0, -2, 0))
    if (below?.boundingBox === 'block' || under?.boundingBox === 'block') {
      bot.activateItem()
      water = true
    }
    return true
  }

  const tick = () => {
    if (ctx.aborted || !bot.entity) return
    if (falling()) return
    const me = bot.entity.position
    // a fireball on its way leaves a cloud where it lands: get out of its path before that
    const ball = bot.nearestEntity((e) => e.name === 'dragon_fireball' && e.position.distanceTo(me) < 30)
    const cloud = cloudAt(ctx, me)
    if (!cloud && !ball) {
      calm()
      const enderman = angryNear(ctx)
      const sword = weapon(ctx)
      if (!enderman || !sword) return
      takeOver()
      if (!take(sword)) return
      ctx.think('Fighting off an enderman')
      bot.lookAt(enderman.position.offset(0, 1.2, 0), true)
      if (Date.now() - lastHit > 630 && enderman.position.distanceTo(me) < 3.5) {
        bot.attack(enderman)
        lastHit = Date.now()
      }
      return
    }
    takeOver()
    if (!running) {
      running = true
      ctx.think('Dodging the dragon breath')
    }
    const from = (cloud || ball).position
    let x = me.x - from.x
    let z = me.z - from.z
    if (!cloud) [x, z] = [-z, x] // across its path
    // straight away if that way is free, else as little to the side of it as possible
    const away = Math.hypot(x, z) < 0.5 ? Math.atan2(me.z, me.x) : Math.atan2(z, x)
    const angle = [0, 0.7, -0.7, 1.4, -1.4, 2.1, -2.1, Math.PI]
      .map((turn) => away + turn)
      .find((a) => runnable(ctx, a)) ?? away
    bot.look(Math.atan2(-Math.cos(angle), -Math.sin(angle)), 0, true)
    bot.setControlState('forward', true)
    bot.setControlState('sprint', true)
    bot.setControlState('jump', bot.entity.isCollidedHorizontally)
  }
  bot.on('physicsTick', tick)

  danger.stop = () => {
    bot.removeListener('physicsTick', tick)
    calm()
  }
  // the water that broke the fall goes back into the bucket
  danger.scoop = async () => {
    if (!water || !bot.entity.onGround && !bot.entity.isInWater) return
    water = false
    const source = bot.findBlock({ matching: (b) => b.name === 'water', maxDistance: 3 })
    if (!source || !await equip(ctx, 'bucket')) return
    await bot.lookAt(source.position.offset(0.5, 0.5, 0.5), true)
    bot.activateItem()
    await ctx.sleep(200)
  }
  return danger
}

async function eat (ctx, stop) {
  const { bot } = ctx
  if (bot.food >= 20 || (bot.food >= 18 && bot.health >= 16)) return false
  const food = ['golden_apple', ...FOODS].find((n) => ctx.count(n))
  if (!food) return false
  ctx.think(`Eating ${food}`)
  await equip(ctx, food)
  bot.activateItem()
  for (let i = 0; i < 18; i++) {
    await ctx.sleep(100)
    if (stop()) {
      bot.deactivateItem()
      return false
    }
  }
  bot.deactivateItem()
  return true
}

// --- moving near the fountain ---------------------------------------------------------------

function release (bot) {
  for (const c of ['forward', 'back', 'sprint', 'jump']) bot.setControlState(c, false)
}

// One step of walking by hand towards (x, z). Goes around the pillar in the middle.
function steer (ctx, x, z) {
  const { bot } = ctx
  const me = bot.entity.position
  let tx = x
  let tz = z
  const mine = Math.atan2(me.z, me.x)
  let turn = Math.atan2(z, x) - mine
  turn = Math.atan2(Math.sin(turn), Math.cos(turn))
  if (Math.abs(turn) > 0.8) {
    const radius = Math.max(4.5, Math.min(Math.hypot(me.x, me.z), 9))
    const next = mine + Math.sign(turn) * 0.7
    tx = Math.cos(next) * radius
    tz = Math.sin(next) * radius
  }
  const dist = Math.hypot(tx - me.x, tz - me.z)
  if (dist < 0.35) {
    release(bot)
    return true
  }
  bot.look(Math.atan2(me.x - tx, me.z - tz), 0, true)
  bot.setControlState('forward', true)
  bot.setControlState('sprint', dist > 2.5)
  bot.setControlState('jump', bot.entity.isCollidedHorizontally && bot.entity.onGround)
  return false
}

// --- the fight ------------------------------------------------------------------------------

// which way the sitting dragon looks, its head is 6.5 blocks that way
const facing = (boss) => new Vec3(Math.sin(boss.yaw), 0, Math.cos(boss.yaw))

// Under the chin of the sitting dragon: hit the head, and jump into each blow for half again as
// much damage.
async function perched (ctx, boss, state) {
  const { bot } = ctx
  const dir = facing(boss)
  const spot = dir.scaled(3.6)
  const head = new Vec3(boss.position.x + dir.x * 6.5, boss.position.y - 1, boss.position.z + dir.z * 6.5)
  // a fireball's cloud may still lie there: wait next to it
  if (cloudAt(ctx, new Vec3(spot.x, bot.entity.position.y, spot.z))) {
    release(bot)
    return
  }
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const gap = Math.hypot(Math.max(0, Math.abs(eye.x - head.x) - 0.5),
    Math.max(0, head.y - eye.y, eye.y - head.y - 1), Math.max(0, Math.abs(eye.z - head.z) - 0.5))
  const sword = weapon(ctx)
  if (sword && bot.heldItem?.name !== sword.name) await bot.equip(sword, 'hand')
  if (gap > 3.6) {
    ctx.think('Dragon is perched, getting under its head')
    steer(ctx, spot.x, spot.z)
    return
  }
  ctx.think('Hitting the dragon on the head')
  if (flatDist(bot.entity.position, spot) > 1.2) steer(ctx, spot.x, spot.z)
  else {
    release(bot)
    await bot.lookAt(head.offset(0, 0.3, 0), true)
  }
  const since = Date.now() - state.lastHit
  if (since > 350 && bot.entity.onGround) bot.setControlState('jump', true)
  const critical = !bot.entity.onGround && bot.entity.velocity.y < -0.05
  if (since > 630 && (critical || since > 900)) {
    await bot.lookAt(head.offset(0, 0.3, 0), true)
    bot.setControlState('sprint', false)
    bot.attack({ id: boss.id + 1, name: 'ender_dragon', position: head })
    bot.setControlState('jump', false)
    state.lastHit = Date.now()
  }
}

async function shootCrystal (ctx, crystal, danger, stop) {
  const { bot } = ctx
  const target = () => bot.entities[crystal.id] && crystal.position.offset(0, 1, 0)
  const tries = (ctx.crystalTries ||= {})
  ctx.think('Shooting an end crystal')
  if (!solveShot(ctx, bot.entity.position.offset(0, 1.52, 0), target())) {
    const spot = firingSpot(ctx, crystal)
    if (!spot) {
      tries[crystal.id] = (tries[crystal.id] || 0) + 3
    } else {
      // the walk is long: drop it as soon as the dragon sits down
      const watch = setInterval(() => { if (stop()) bot.pathfinder.setGoal(null) }, 200)
      try {
        await tryGoto(ctx, new ctx.goals.GoalNear(spot.x, spot.y, spot.z, 1), { timeout: 30000, interruptible: false })
      } finally {
        clearInterval(watch)
      }
    }
  }
  if (stop() || danger.active || !target()) return
  if (await loose(ctx, target, { stop: () => stop() || danger.active })) {
    tries[crystal.id] = (tries[crystal.id] || 0) + 1
    await ctx.sleep(600)
  } else if (!stop() && !danger.active) tries[crystal.id] = (tries[crystal.id] || 0) + 1
  if (tries[crystal.id] > 8) ctx.blacklist.add(crystal.id)
}

async function fight (ctx, danger) {
  const { bot } = ctx
  const state = { lastHit: 0 }
  let seen = false
  let shield = false
  let recovering = false
  const raise = (on) => {
    if (on === shield) return
    if (on) bot.activateItem(true)
    else bot.deactivateItem()
    shield = on
  }
  // the dragon sits or is about to: everything else can wait
  const landing = () => {
    const phase = phaseOf(dragonOf(ctx))
    return phase === LANDING || SITTING.has(phase)
  }
  const deadline = Date.now() + 45 * 60000
  let looked = 0
  while (Date.now() < deadline) {
    await ctx.sleep(50)
    if (bot.entity.position.y < 0) continue
    const boss = dragonOf(ctx)
    const phase = phaseOf(boss)
    if (boss) seen = true
    if (boss && (phase === DYING || healthOf(boss) <= 0)) return dead(ctx)
    if (Date.now() - looked > 2000) {
      looked = Date.now()
      if (exitOpen(ctx)) return dead(ctx)
    }
    if (danger.active) {
      shield = false
      continue
    }
    const me = bot.entity.position
    if (bot.health < 9) recovering = true
    if (bot.health >= 15) recovering = false

    if (boss && SITTING.has(phase) && !recovering && flatDist(boss.position, { x: 0, z: 0 }) < 8) {
      raise(false)
      await perched(ctx, boss, state)
      continue
    }
    await danger.scoop()

    // coming at us: the shield takes the bite and the blow of the wings
    const near = boss && !SITTING.has(phase) && boss.position.distanceTo(me) < (phase === CHARGING ? 30 : 14)
    if (near && bot.inventory.slots[45]?.name === 'shield') {
      release(bot)
      await bot.lookAt(boss.position.offset(0, 2, 0), true)
      raise(true)
      continue
    }
    raise(false)

    if (recovering) {
      ctx.think('Hurt, keeping my distance')
      const angle = Math.atan2(me.z, me.x)
      if (Math.hypot(me.x, me.z) < 18) steer(ctx, Math.cos(angle) * 20, Math.sin(angle) * 20)
      else release(bot)
      await eat(ctx, () => danger.active)
      continue
    }
    if (!landing() && await eat(ctx, () => danger.active || landing())) continue

    if (phase === LANDING || (phase === APPROACH && !crystals(ctx).length)) {
      ctx.think('The dragon is landing, getting ready')
      const angle = Math.atan2(me.z, me.x)
      steer(ctx, Math.cos(angle) * 9, Math.sin(angle) * 9)
      continue
    }
    release(bot)

    const [crystal] = crystals(ctx)
    if (crystal && ctx.count('arrow')) {
      await shootCrystal(ctx, crystal, danger, landing)
      continue
    }
    if (!boss) {
      await tryGoto(ctx, new ctx.goals.GoalNearXZ(0, 0, 10), { timeout: 30000 })
      continue
    }
    const radius = Math.hypot(me.x, me.z)
    if (radius > 14) {
      ctx.think('Walking to the fountain')
      await goto(ctx, new ctx.goals.GoalNearXZ(0, 0, 9), { timeout: 15000, interruptible: false }).catch((err) => {
        if (err instanceof ctx.Abort) throw err
      })
      continue
    }
    const headOf = () => dragonOf(ctx) && boss.position.plus(facing(boss).scaled(6.5)).offset(0, 0.5, 0)
    if (ctx.count('arrow') && flatDist(boss.position, { x: 0, z: 0 }) > 10 && boss.position.distanceTo(me) < 45) {
      ctx.think('Shooting the dragon')
      await loose(ctx, headOf, { moving: true, stop: () => danger.active || landing() })
    } else {
      ctx.think('Waiting at the fountain for the dragon')
      const angle = Math.atan2(me.z, me.x)
      if (Math.abs(radius - 9) > 2) steer(ctx, Math.cos(angle) * 9, Math.sin(angle) * 9)
      await ctx.sleep(150)
    }
  }
  throw new Error(seen ? 'Dragon still alive' : 'Dragon not seen')
}

// The portal home opens under the dragon: step back, or it swallows the bot mid-sentence.
async function dead (ctx) {
  const { bot } = ctx
  ctx.memory.set('dragonDead', true)
  ctx.think('The Ender Dragon is defeated!')
  release(bot)
  const me = bot.entity.position
  const angle = Math.atan2(me.z, me.x)
  for (let i = 0; i < 60 && Math.hypot(bot.entity.position.x, bot.entity.position.z) < 10; i++) {
    steer(ctx, Math.cos(angle) * 12, Math.sin(angle) * 12)
    await ctx.sleep(50)
  }
  release(bot)
}

async function slay (ctx) {
  const danger = watchDanger(ctx)
  try {
    await fight(ctx, danger)
  } finally {
    danger.stop()
    release(ctx.bot)
  }
}

module.exports = { slay, exitOpen }
