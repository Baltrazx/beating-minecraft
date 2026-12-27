// The fight against the Ender Dragon, alone and without any help from the server.
//
// The crystals come first: not one blow or arrow at the dragon while any of the ten is left.
//
// What wins it: the dragon sits down on the fountain every minute or so, and then every sword blow
// on its head counts in full. Head and neck hurt whoever stands inside them and the breath lands
// just past the head, so the bot strikes from beside the neck, at the far end of its reach.
const { Vec3 } = require('vec3')
const { goto, tryGoto } = require('../../skills/moving/move')
const { equip, goodBow } = require('../../skills/crafting/inventory')
const { weapon } = require('../../skills/fighting/combat')
const { FOODS } = require('../../skills/surviving/reflexes')
const { breach, smoked, caged, openSide } = require('./cage')

// the dragon's phases as the server numbers them
const APPROACH = 2
const LANDING = 3
const FLAMING = 5
const SCANNING = 6
const ROARING = 7
const CHARGING = 8
const DYING = 9
const SITTING = new Set([FLAMING, SCANNING, ROARING])

// eyes on the ground while walking
const DOWN = -1.1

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

// The dragon flies in long bends: from where it was over the last second, say where its middle
// will be in `ticks` ticks.
function track (ctx) {
  const { bot } = ctx
  const trail = []
  const note = () => {
    const boss = dragonOf(ctx)
    if (!boss) return (trail.length = 0)
    trail.push(boss.position.clone())
    if (trail.length > 17) trail.shift()
  }
  bot.on('physicsTick', note)
  return {
    stop: () => bot.removeListener('physicsTick', note),
    predict (ticks) {
      const now = dragonOf(ctx)?.position
      if (!now || trail.length < 17) return null
      const late = trail[16].minus(trail[8]).scaled(1 / 8)
      const early = trail[8].minus(trail[0]).scaled(1 / 8)
      let bend = Math.atan2(late.z, late.x) - Math.atan2(early.z, early.x)
      bend = Math.atan2(Math.sin(bend), Math.cos(bend)) / 8
      // a jump in a slow crawl is no bend
      if (Math.hypot(late.x, late.z) < 0.15 || Math.hypot(early.x, early.z) < 0.15) bend = 0
      bend = Math.max(-0.03, Math.min(0.03, bend))
      const speed = Math.hypot(late.x, late.z)
      let heading = Math.atan2(late.z, late.x) + bend * 4
      let x = now.x
      let z = now.z
      for (let t = 0; t < ticks; t++) {
        heading += bend
        x += Math.cos(heading) * speed
        z += Math.sin(heading) * speed
      }
      return new Vec3(x, now.y + Math.max(-12, Math.min(12, late.y * ticks * 0.6)), z)
    }
  }
}

// Draw, aim, let go. `stop` breaks off and keeps the arrow.
async function loose (ctx, target, { lead = null, stop = () => false } = {}) {
  const { bot } = ctx
  // switching the hotbar slot lowers the bow without wasting the arrow
  const lower = () => {
    bot.setQuickBarSlot((bot.quickBarSlot + 1) % 9)
    return false
  }
  const bow = goodBow(ctx) || ctx.item('bow')
  if (stop() || !ctx.count('arrow') || !bow) return false
  if (bot.heldItem?.slot !== bow.slot) await bot.equip(bow, 'hand')
  const eye = () => bot.entity.position.offset(0, 1.52, 0)
  bot.activateItem()
  // a full draw takes twenty ticks
  await ctx.sleep(1050)
  // the string stays drawn until there is a shot, but not for ever
  for (const until = Date.now() + 2000; Date.now() < until; await ctx.sleep(100)) {
    if (stop() || !target()) return lower()
    let at = target()
    if (lead) {
      // the arrow takes longer the farther off it is, which depends on where the dragon will be
      for (let i = 0; i < 3 && at; i++) {
        const distance = eye().distanceTo(at)
        at = lead(distance / 2.85 * (1 + distance / 250) + 2)
      }
    }
    if (!at) continue
    const aim = solveShot(ctx, eye(), at)
    if (!aim || meetsEnderman(ctx, aim.yaw, aim.pitch)) continue
    await bot.look(aim.yaw, aim.pitch, true)
    await ctx.sleep(60)
    bot.deactivateItem()
    await ctx.sleep(60)
    return true
  }
  return lower()
}

// --- crystals -------------------------------------------------------------------------------

// no shot from closer than this: a crystal explodes with power 6, harmful up to twelve blocks
const SAFE = 15

// A crystal that would not break is left alone for a while, never for good: each one that is left
// heals the dragon, and then the fight cannot be won.
const shelve = (ctx, crystal) => {
  ;(ctx.shelved ||= {})[crystal.id] = Date.now() + 15000
  ctx.shelvings ||= {}
  ctx.shelvings[crystal.id] = (ctx.shelvings[crystal.id] || 0) + 1
  delete ctx.crystalTries?.[crystal.id]
  delete ctx.breachTries?.[crystal.id]
}
// The dragon is left alone until the last crystal is gone. Ten pillars stand in a ring, and those
// far off are not in view: a pillar counts as bare only once the bot was near enough to see its
// crystal for a while and there was none.
const PILLARS = Array.from({ length: 10 }, (_, i) => {
  const a = 2 * (-Math.PI + Math.PI / 10 * i)
  return new Vec3(Math.floor(42 * Math.cos(a)) + 0.5, 0, Math.floor(42 * Math.sin(a)) + 0.5)
})
const SIGHT = 48
const inView = (ctx) => Object.values(ctx.bot.entities).filter((e) => e.name === 'end_crystal')

function survey (ctx, bare) {
  const { bot } = ctx
  const me = bot.entity.position
  const seen = inView(ctx)
  PILLARS.forEach((p, i) => {
    const there = seen.some((e) => flatDist(e.position, p) < 4)
    const near = flatDist(me, p) < SIGHT && !!bot.world.getColumnAt(new Vec3(p.x, 0, p.z))
    if (there) bare[i] = null
    else if (bare[i] === 'gone') return
    else if (!near) bare[i] = null
    else if (Date.now() - (bare[i] ||= Date.now()) > 3000) bare[i] = 'gone'
  })
}
const cleared = (ctx, bare) => !inView(ctx).length && bare.filter((b) => b === 'gone').length === PILLARS.length

// an arrow at a crystal must not end up in the dragon
function inTheWay (ctx, from, to) {
  const boss = dragonOf(ctx)
  if (!boss) return false
  const middle = boss.position.offset(0, 2, 0)
  const line = to.minus(from)
  const along = Math.max(0, Math.min(1, middle.minus(from).dot(line) / line.dot(line)))
  return middle.distanceTo(from.plus(line.scaled(along))) < 7
}

const allCrystals = (ctx) => Object.values(ctx.bot.entities)
  .filter((e) => e.name === 'end_crystal' && !(ctx.shelved?.[e.id] > Date.now()))
  .sort((a, b) => a.position.distanceTo(ctx.bot.entity.position) - b.position.distanceTo(ctx.bot.entity.position))
// those an arrow can get at, and those still behind bars (see cage.js)
const crystals = (ctx) => allCrystals(ctx).filter((e) => !caged(ctx, e))
const cagedCrystals = (ctx) => allCrystals(ctx).filter((e) => caged(ctx, e))

// Somewhere on the island from which the crystal is in sight. Those on tall pillars hide behind
// their own rim from close up.
function firingSpot (ctx, crystal, misses = 0) {
  const target = crystal.position.offset(0, 1, 0)
  const spots = []
  // an opened cage can only be shot into from the side that is open
  const open = openSide(ctx, crystal)
  const angles = open
    ? [0, 1, -1, 2, -2, 3, -3].map((i) => Math.atan2(open.z, open.x) + i * 0.07)
    : Array.from({ length: 16 }, (_, i) => i * Math.PI / 8)
  // the tall ones only show over their rim from far off, across the island
  for (const radius of open ? [20, 24, 28, 34, 40, 48] : [22, 28, 40, 48, 56, 66, 76]) {
    for (const angle of angles) {
      const x = Math.floor(crystal.position.x + Math.cos(angle) * radius) + 0.5
      const z = Math.floor(crystal.position.z + Math.sin(angle) * radius) + 0.5
      // well clear of the island's edge
      if (Math.hypot(x, z) > 55) continue
      const y = ground(ctx, x, z)
      if (y !== null && y < 75) spots.push(new Vec3(x, y, z))
    }
  }
  spots.sort((a, b) => a.distanceTo(ctx.bot.entity.position) - b.distanceTo(ctx.bot.entity.position))
  // after a few arrows that did nothing, from somewhere else
  let skip = Math.floor(misses / 3) * 3
  let found
  for (const p of spots) {
    if (cloudAt(ctx, p, 1) || !solveShot(ctx, p.offset(0, 1.52, 0), target)) continue
    found = p
    if (!skip--) break
  }
  return found
}

// --- staying alive --------------------------------------------------------------------------

// radius of a cloud of dragon breath, standing inside costs a third of the health every second
const cloudRadius = (e) => e.metadata?.[8] ?? 3
// (the server measures from the middle of the cloud to the player's position)
const cloudAt = (ctx, pos, margin = 0.2) => Object.values(ctx.bot.entities).find((e) => e.name === 'area_effect_cloud' &&
  flatDist(e.position, pos) < cloudRadius(e) + margin && Math.abs(e.position.y - pos.y) < 4)
const angry = (ctx, range) => Object.values(ctx.bot.entities).filter((e) => e.name === 'enderman' && e.metadata?.[17] === true &&
  e.position.distanceTo(ctx.bot.entity.position) < range).length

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
  let water = false
  let scooped = 0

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
    if (bot.targetDigBlock) bot.stopDigging()
    if (bot.usingHeldItem) bot.deactivateItem()
  }
  const calm = () => {
    if (running) bot.clearControlStates()
    running = false
    danger.active = false
  }

  // thrown into the air by the dragon, or jumping down from a column: water-bucket.js pours the water.
  // Nothing else may steer meanwhile.
  ctx.mlgInEnd = () => true
  ctx.watched = true
  const falling = () => {
    if (!ctx.mlg.busy) return false
    takeOver()
    return true
  }

  const tick = () => {
    // cage.js jumping down: a sword in the hand halfway would cost the landing
    if (ctx.aborted || !bot.entity || danger.jumping) return
    if (danger.burrowed) return calm() // quarry.js: nothing gets in there
    if (falling()) return
    const me = bot.entity.position
    // a fireball on its way leaves a cloud where it lands: get out of its path before that
    // (not from the top of a column: running there means falling, cage.js climbs down when hurt)
    const ball = !danger.aloft && bot.nearestEntity((e) => e.name === 'dragon_fireball' && e.position.distanceTo(me) < 30)
    // once running, well clear of it before turning back
    const cloud = !danger.aloft && cloudAt(ctx, me, running ? 0.7 : 0.2)
    if (!cloud && !ball) {
      calm()
      const enderman = angryNear(ctx)
      // the water goes back into the bucket the moment they let go, before anything walks away
      if (ctx.item('water_bucket')) water = false
      else if (water && !enderman && (bot.entity.onGround || bot.entity.isInWater)) {
        const source = bot.findBlock({ matching: (b) => b.name === 'water' && b.metadata === 0, maxDistance: 4 })
        const empty = ctx.item('bucket')
        if (source && empty) {
          takeOver()
          if (!take(empty) || Date.now() - scooped < 400) return
          bot.lookAt(source.position.offset(0.5, 0.5, 0.5), true)
          bot.activateItem()
          scooped = Date.now()
          return
        }
      }
      const sword = weapon(ctx)
      // next to the sitting dragon nothing may hold the bot in place: the head hurts far more
      // than an enderman, and the fight's own steps keep it clear of that
      const boss = dragonOf(ctx)
      if (boss && SITTING.has(phaseOf(boss)) && flatDist(boss.position, me) < 13) return
      if (!enderman || !sword) return
      takeOver()
      // several at once, or already hurt: stand in water, they cannot stand it
      const bucket = ctx.item('water_bucket')
      if (bucket && bot.entity.onGround && !bot.entity.isInWater && (bot.health < 12 || angry(ctx, 7) >= 2)) {
        if (!take(bucket)) return
        ctx.think('Too many endermen, standing in water')
        bot.look(bot.entity.yaw, -Math.PI / 2, true)
        bot.activateItem()
        water = true
        return
      }
      if (!take(sword)) return
      ctx.think('Fighting off an enderman')
      // at its legs: looking at the eyes of the others behind it would anger them too
      bot.lookAt(enderman.position.offset(0, 0.4, 0), true)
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
    bot.look(Math.atan2(-Math.cos(angle), -Math.sin(angle)), DOWN, true)
    bot.setControlState('forward', true)
    bot.setControlState('sprint', true)
    bot.setControlState('jump', bot.entity.isCollidedHorizontally)
  }
  bot.on('physicsTick', tick)

  danger.stop = () => {
    ctx.mlgInEnd = null
    ctx.watched = false
    bot.removeListener('physicsTick', tick)
    calm()
  }
  // the water that broke the fall goes back into the bucket
  danger.scoop = async () => {
    if (!water || !bot.entity.onGround && !bot.entity.isInWater || angry(ctx, 12)) return
    // out of reach: keep it in mind for when the bot passes again
    const source = bot.findBlock({ matching: (b) => b.name === 'water' && b.metadata === 0, maxDistance: 4 })
    if (!source || !await equip(ctx, 'bucket')) return
    water = false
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
  // never straight into a cloud: bear to one side of it, or wait for it to go
  const heading = Math.atan2(tz - me.z, tx - me.x)
  const free = (a) => !cloudAt(ctx, me.offset(Math.cos(a) * 1.2, 0, Math.sin(a) * 1.2))
  const angle = [0, 0.8, -0.8, 1.6, -1.6].map((turn) => heading + turn).find(free)
  if (angle === undefined) {
    release(bot)
    return false
  }
  bot.look(Math.atan2(-Math.cos(angle), -Math.sin(angle)), DOWN, true)
  bot.setControlState('forward', true)
  bot.setControlState('sprint', dist > 1.2)
  bot.setControlState('jump', bot.entity.isCollidedHorizontally && bot.entity.onGround)
  return false
}

// --- the fight ------------------------------------------------------------------------------

// which way the sitting dragon looks, its head is 6.5 blocks that way
const facing = (boss) => new Vec3(Math.sin(boss.yaw), 0, Math.cos(boss.yaw))

// Where the sitting dragon's head and neck are (both 1 below it, 6.5 and 5.5 blocks the way it
// looks), and where its breath is going to land.
function parts (boss) {
  const dir = facing(boss)
  const at = (d) => new Vec3(boss.position.x + dir.x * d, boss.position.y - 1, boss.position.z + dir.z * d)
  return { head: at(6.5), neck: at(5.5), breath: at(9) }
}

// from the eyes to the head's box, which is a block wide and high
function reachHead (pos, head) {
  const eye = pos.y + 1.62
  return Math.hypot(Math.max(0, Math.abs(pos.x - head.x) - 0.5),
    Math.max(0, head.y - eye, eye - head.y - 1), Math.max(0, Math.abs(pos.z - head.z) - 0.5))
}

// The place to strike from: in reach of the head and well outside the boxes that hurt (a block
// around neck and head, plus half a player). While it looks around, the dragon turns towards the
// bot, and the place to be is in front of its nose, where the turning head brushes nobody. While
// it roars the blows go on; once it breathes, out of where the breath lies.
function strikeSpot (ctx, boss) {
  const me = ctx.bot.entity.position
  const { head, neck, breath } = parts(boss)
  const dir = facing(boss)
  const phase = phaseOf(boss)
  // until the cloud itself is there to be seen, keep clear of where it is going to be
  const coming = phase === FLAMING && !Object.values(ctx.bot.entities).some((e) => e.name === 'area_effect_cloud' && flatDist(e.position, breath) < 6)
  const inside = (p, c, half) => Math.abs(p.x - c.x) < half && Math.abs(p.z - c.z) < half
  let best = null
  let score = Infinity
  for (let x = -7; x <= 7; x += 0.25) {
    for (let z = -7; z <= 7; z += 0.25) {
      const p = new Vec3(head.x + x, me.y, head.z + z)
      if (Math.hypot(p.x, p.z) < 2) continue
      if (inside(p, neck, 3.1) || inside(p, head, 2.1) || cloudAt(ctx, p)) continue
      if (coming && flatDist(p, breath) < 5.4) continue
      const reach = reachHead(p, head)
      // out of reach only if there is no such place within it
      // well out, but not at the very end of the reach: blows from there get lost
      let cost = (reach > 2.8 ? 30 + reach * 2 : -Math.min(reach, 2.3) * 2) + flatDist(p, me) * 0.8
      if (phase === SCANNING) cost -= 3 * (x * dir.x + z * dir.z) / (Math.hypot(x, z) || 1)
      if (cost < score) {
        score = cost
        best = p
      }
    }
  }
  return best
}

// The way to the spot must not lead through the neck and head: if the straight line would, go
// round them on a circle first.
function around (from, to, neck) {
  const dx = to.x - from.x
  const dz = to.z - from.z
  const along = Math.max(0, Math.min(1, ((neck.x - from.x) * dx + (neck.z - from.z) * dz) / (dx * dx + dz * dz || 1)))
  if (Math.hypot(from.x + dx * along - neck.x, from.z + dz * along - neck.z) >= 3) return to
  const mine = Math.atan2(from.z - neck.z, from.x - neck.x)
  let turn = Math.atan2(to.z - neck.z, to.x - neck.x) - mine
  turn = Math.atan2(Math.sin(turn), Math.cos(turn))
  const angle = mine + Math.max(-0.7, Math.min(0.7, turn))
  return new Vec3(neck.x + Math.cos(angle) * 4.3, to.y, neck.z + Math.sin(angle) * 4.3)
}

// Beside the neck of the sitting dragon: one full blow to the head after another. (The dragon
// shrugs off critical hits, so there is no jumping.)
async function perched (ctx, boss, state) {
  const { bot } = ctx
  const { head } = parts(boss)
  const sword = weapon(ctx)
  if (sword && bot.heldItem?.name !== sword.name) await bot.equip(sword, 'hand')
  const { neck } = parts(boss)
  const inside = (c, half) => Math.abs(bot.entity.position.x - c.x) < half && Math.abs(bot.entity.position.z - c.z) < half
  let spot = strikeSpot(ctx, boss)
  // standing in it already: straight out, away from the dragon, never across the head
  if (inside(neck, 2.9) || inside(head, 1.95)) {
    const out = bot.entity.position.minus(boss.position)
    const far = 10.5 / (Math.hypot(out.x, out.z) || 1)
    spot = new Vec3(boss.position.x + out.x * far, bot.entity.position.y, boss.position.z + out.z * far)
  }
  else if (spot) spot = around(bot.entity.position, spot, neck)
  if (spot && flatDist(bot.entity.position, spot) > 0.45) steer(ctx, spot.x, spot.z)
  else release(bot)
  if (reachHead(bot.entity.position, head) > 3) {
    ctx.think('Dragon is perched, getting at its head')
    return
  }
  ctx.think('Hitting the dragon on the head')
  if (Date.now() - state.lastHit > 620) {
    // the look is only for the fight's sake: the blow is checked for reach, not for aim
    const to = head.offset(0, 0.5, 0).minus(bot.entity.position.offset(0, 1.62, 0))
    const yaw = Math.atan2(-to.x, -to.z)
    const pitch = Math.atan2(to.y, Math.hypot(to.x, to.z))
    if (!meetsEnderman(ctx, yaw, pitch)) await bot.look(yaw, pitch, true)
    bot.attack({ id: boss.id + 1, name: 'ender_dragon', position: head })
    state.lastHit = Date.now()
  }
}

async function shootCrystal (ctx, crystal, danger, stop) {
  const { bot } = ctx
  const target = () => bot.entities[crystal.id] && crystal.position.offset(0, 1, 0)
  const clear = () => target() && !inTheWay(ctx, bot.entity.position.offset(0, 1.52, 0), target()) && target()
  const tries = (ctx.crystalTries ||= {})
  ctx.think('Shooting an end crystal')
  const tooClose = () => bot.entity.position.distanceTo(crystal.position) < SAFE
  // (after a shelving the count starts again, at other spots than before)
  const missed = (tries[crystal.id] || 0) + 3 * (ctx.shelvings?.[crystal.id] || 0)
  // (every third miss: somewhere else)
  const move = missed && missed % 3 === 0 && ctx.movedFor !== `${crystal.id}:${missed}`
  if (move || tooClose() || !solveShot(ctx, bot.entity.position.offset(0, 1.52, 0), target())) {
    ctx.movedFor = `${crystal.id}:${missed}`
    const spot = firingSpot(ctx, crystal, missed)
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
  if (tooClose()) {
    tries[crystal.id] = (tries[crystal.id] || 0) + 1
    if (tries[crystal.id] > 14) shelve(ctx, crystal)
    return
  }
  if (!clear()) return ctx.sleep(300)
  if (await loose(ctx, clear, { stop: () => stop() || danger.active || !clear() })) {
    tries[crystal.id] = (tries[crystal.id] || 0) + 1
    await ctx.sleep(600)
  } else if (!stop() && !danger.active && clear()) tries[crystal.id] = (tries[crystal.id] || 0) + 1
  if (tries[crystal.id] > 14) shelve(ctx, crystal)
}

function failedBreach (ctx, crystal) {
  const tries = (ctx.breachTries ||= {})
  tries[crystal.id] = (tries[crystal.id] || 0) + 1
  if (tries[crystal.id] >= 4) shelve(ctx, crystal)
}

// The middle of a flying dragon, the surest thing to hit. (Arrows to the head would count three
// times as much, but where the head is in a turn is anybody's guess.)
function bulk (boss) {
  return boss.position.offset(0, 1.5, 0)
}

// arrows do not reach a sitting dragon, and this far off they rarely find a flying one
const BOW_RANGE = 75

async function fight (ctx, danger) {
  const { bot } = ctx
  const flight = danger.flight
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
  const bare = []
  // no blow and no arrow at the dragon while a crystal is left
  const open = () => cleared(ctx, bare)
  // the dragon sits or is about to: everything else can wait
  const landing = () => {
    const phase = phaseOf(dragonOf(ctx))
    return open() && (phase === LANDING || SITTING.has(phase))
  }
  // sitting next to the bot while crystals are left: only get away from it
  const atUs = () => {
    const boss = dragonOf(ctx)
    return !!boss && !open() && SITTING.has(phaseOf(boss)) && flatDist(boss.position, ctx.bot.entity.position) < 14
  }
  const breakOff = () => landing() || atUs()
  const deadline = Date.now() + 45 * 60000
  let looked = 0
  // worth an arrow: in the air, not too far, and not about to set down at our side
  const target = () => {
    const boss = dragonOf(ctx)
    if (!boss || !open() || SITTING.has(phaseOf(boss)) || !ctx.count('arrow')) return null
    const distance = boss.position.distanceTo(bot.entity.position)
    if (distance > BOW_RANGE || (phaseOf(boss) === LANDING && distance < 22)) return null
    return bulk(boss)
  }
  const shoot = async () => {
    ctx.think('Shooting the dragon')
    release(bot)
    const lead = (ticks) => flight.predict(ticks)?.offset(0, 1.5, 0)
    await loose(ctx, target, { lead, stop: () => danger.active || SITTING.has(phaseOf(dragonOf(ctx))) })
  }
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
    survey(ctx, bare)
    // next to the sitting dragon the blows come fast: back off sooner
    if (bot.health < (SITTING.has(phase) ? 10 : 7)) recovering = true
    if (bot.health >= 13) recovering = false

    if (boss && open() && SITTING.has(phase) && !recovering && flatDist(boss.position, { x: 0, z: 0 }) < 8) {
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

    if (atUs()) {
      ctx.think('The dragon sits here, moving off until the crystals are done')
      const angle = Math.atan2(me.z - boss.position.z, me.x - boss.position.x)
      steer(ctx, boss.position.x + Math.cos(angle) * 18, boss.position.z + Math.sin(angle) * 18)
      continue
    }

    if (recovering) {
      ctx.think('Hurt, keeping my distance')
      // away from the sitting dragon first, the meal afterwards
      if (boss && SITTING.has(phase) && flatDist(boss.position, me) < 16) {
        const from = Math.atan2(me.z - boss.position.z, me.x - boss.position.x)
        steer(ctx, boss.position.x + Math.cos(from) * 20, boss.position.z + Math.sin(from) * 20)
        continue
      }
      const angle = Math.atan2(me.z, me.x)
      if (Math.hypot(me.x, me.z) < 18) steer(ctx, Math.cos(angle) * 20, Math.sin(angle) * 20)
      else release(bot)
      // eating first, then arrows do the work from over here
      if (!await eat(ctx, () => danger.active) && target() && Math.hypot(me.x, me.z) >= 16) await shoot()
      continue
    }
    if (!landing() && await eat(ctx, () => danger.active || landing())) continue

    if (phase === LANDING && open() && !target()) {
      ctx.think('The dragon is landing, getting ready')
      const angle = Math.atan2(me.z, me.x)
      steer(ctx, Math.cos(angle) * 9, Math.sin(angle) * 9)
      continue
    }
    release(bot)

    const [crystal] = crystals(ctx)
    if (crystal && ctx.count('arrow')) {
      await shootCrystal(ctx, crystal, danger, breakOff)
      continue
    }
    // the caged ones last, one at a time: open it, and it is a target like the others
    // (they heal it on every round past their pillars, so they cannot be left standing)
    const [behindBars] = cagedCrystals(ctx).filter((c) => !smoked(ctx, c))
    if (behindBars && ctx.count('arrow') && !breakOff() && bot.health >= 14) {
      try {
        if (!await breach(ctx, behindBars, danger, breakOff) && !breakOff() && !danger.active) failedBreach(ctx, behindBars)
      } catch (err) {
        if (err instanceof ctx.Abort) throw err
        ctx.log.warn(`Caged crystal: ${err.message}`)
        failedBreach(ctx, behindBars)
      }
      continue
    }
    if (!open()) {
      const left = inView(ctx)
      if (left.length && !ctx.count('arrow')) {
        // the ones that missed stick in the ground and can be picked up again
        const spent = bot.nearestEntity((e) => e.name === 'arrow')
        ctx.think('Out of arrows with crystals left, picking some up')
        if (spent) await tryGoto(ctx, new ctx.goals.GoalNear(spent.position.x, spent.position.y, spent.position.z, 0), { timeout: 20000 })
        else await ctx.sleep(1000)
        continue
      }
      // a pillar not looked at yet: get near enough to see its top
      const unseen = PILLARS.filter((p, i) => !bare[i] && !left.some((e) => flatDist(e.position, p) < 4))
        .sort((a, b) => flatDist(a, me) - flatDist(b, me))[0]
      if (!left.length && unseen) {
        ctx.think('Looking for the last crystals')
        await tryGoto(ctx, new ctx.goals.GoalNearXZ(Math.floor(unseen.x * 0.4), Math.floor(unseen.z * 0.4), 4), { timeout: 20000 })
        continue
      }
      // nothing to do but wait for those set aside: have another go at once
      if (left.length && left.every((e) => ctx.shelved?.[e.id] > Date.now())) ctx.shelved = {}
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
    if (target()) {
      await shoot()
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

// Whatever is done in the End before the fight: with the same eye on endermen and the dragon.
async function guarded (ctx, run) {
  const danger = watchDanger(ctx)
  try {
    return await run(danger)
  } finally {
    danger.stop()
    release(ctx.bot)
  }
}

async function slay (ctx) {
  const danger = watchDanger(ctx)
  danger.flight = track(ctx)
  try {
    await fight(ctx, danger)
  } finally {
    danger.flight.stop()
    danger.stop()
    release(ctx.bot)
  }
}

module.exports = { slay, guarded, exitOpen }
