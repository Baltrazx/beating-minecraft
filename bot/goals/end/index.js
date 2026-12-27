const fs = require('fs')
const path = require('path')
const { Vec3 } = require('vec3')
const { dataDir } = require('../../../shared/config')
const torches = require('../../skills/building/torches')
const bed = require('../../skills/surviving/bed')
const portalRoom = require('./portal-room')
const { goto, near, tryGoto, surface } = require('../../skills/moving/move')
const { shore } = require('./shore')
const { pickup } = require('../../skills/gathering/dig')
const { craft, packUpTable } = require('../../skills/crafting/craft')
const { equip, best } = require('../../skills/crafting/inventory')
const { cobble, rethrowAbort } = require('../overworld')
const { FOODS } = require('../../skills/surviving/reflexes')
const { toOverworld, NEIGHBOURS } = require('../nether')
const { slay } = require('./dragon')

async function eyes (ctx) {
  await toOverworld(ctx)
  const { EYE_PARTS } = require('..') // loaded late: the goals list builds on this file
  const missing = EYE_PARTS - ctx.count('ender_eye')
  while (ctx.count('blaze_powder') < missing && ctx.count('blaze_rod')) await craft(ctx, 'blaze_powder', 2)
  while (ctx.count('ender_eye') < EYE_PARTS && ctx.count('blaze_powder') && ctx.count('ender_pearl')) await craft(ctx, 'ender_eye')
  await packUpTable(ctx)
}

// Throw an eye and watch where it flies: a ray from here towards the stronghold.
async function throwEye (ctx) {
  const { bot } = ctx
  await equip(ctx, 'ender_eye')
  await bot.look(bot.entity.yaw, 0.3, true)
  const origin = bot.entity.position.clone()
  let eye = null
  const onSpawn = (e) => { if (e.name === 'eye_of_ender') eye = e }
  bot.on('entitySpawn', onSpawn)
  let first = null
  let last = null
  try {
    bot.activateItem()
    for (let i = 0; i < 45; i++) {
      await ctx.sleep(100)
      if (!eye || !bot.entities[eye.id]) continue
      first = first || eye.position.clone()
      last = eye.position.clone()
    }
  } finally {
    bot.removeListener('entitySpawn', onSpawn)
  }
  if (!last) throw new Error('Eye not seen')
  await ctx.sleep(800)
  await pickup(ctx, 24)
  const flown = last.minus(first)
  const length = Math.hypot(flown.x, flown.z)
  return {
    x: origin.x,
    z: origin.z,
    dx: flown.x / (length || 1),
    dz: flown.z / (length || 1),
    // close by it dives into the ground instead of flying its twelve blocks
    near: length < 9 || last.y < first.y,
    at: [Math.round(last.x), Math.round(last.z)]
  }
}

// Where two rays cross, and how well they are suited for it (sine of the angle between them).
function crossing (a, b) {
  const det = a.dx * b.dz - a.dz * b.dx
  if (Math.abs(det) < 0.03) return null
  const t = ((b.x - a.x) * b.dz - (b.z - a.z) * b.dx) / det
  const u = ((b.x - a.x) * a.dz - (b.z - a.z) * a.dx) / det
  if (t < 0 || u < 0 || t > 6000 || u > 6000) return null
  return { x: a.x + a.dx * t, z: a.z + a.dz * t, quality: Math.abs(det) }
}

// Bobbing in a flooded cave the pathfinder often finds no way at all. From dry ground it can dig
// and build again, so climb onto the nearest ledge by hand.
async function ashore (ctx) {
  const { bot } = ctx
  const to = shore(bot)
  if (!to) return
  ctx.think('Climbing out of the water')
  try {
    for (let i = 0; i < 30 && !(bot.entity.onGround && !bot.entity.isInWater); i++) {
      await bot.lookAt(to.offset(0.5, 2.6, 0.5), true)
      bot.setControlState('forward', true)
      bot.setControlState('jump', true)
      await ctx.sleep(150)
    }
  } finally {
    bot.clearControlStates()
  }
}

// Far travel in legs the pathfinder can plan, sidestepping what it cannot get through.
async function travelXZ (ctx, x, z, where = 'the stronghold') {
  const { bot } = ctx
  let failures = 0
  for (let leg = 0; leg < 200; leg++) {
    await ctx.checkpoint()
    const me = bot.entity.position
    const flat = Math.hypot(x - me.x, z - me.z)
    if (flat < 10) return true
    const step = Math.min(64, flat) / flat
    let tx = me.x + (x - me.x) * step
    let tz = me.z + (z - me.z) * step
    if (failures) {
      // alternate left and right, further out each time
      const side = (failures % 2 ? 1 : -1) * 24 * Math.ceil(failures / 2)
      tx += -(z - me.z) / flat * side
      tz += (x - me.x) / flat * side
    }
    if (failures && bot.entity.isInWater) await ashore(ctx)
    await surface(ctx) // caves lead nowhere over a long way
    ctx.think(`Heading to ${where}, ${Math.round(flat)} blocks left`)
    await tryGoto(ctx, new ctx.goals.GoalNearXZ(tx, tz, 6), { timeout: 60000 })
    const left = Math.hypot(x - bot.entity.position.x, z - bot.entity.position.z)
    failures = flat - left < 8 ? failures + 1 : 0
    if (failures > 8) return false
    await ctx.sleep(200)
  }
  return false
}

const findFrame = (ctx) => ctx.bot.findBlock({ matching: ctx.mcData.blocksByName.end_portal_frame.id, maxDistance: 112 })

// Cross two rays from different places, go there, throw again. Each eye can break, so throw few.
async function locate (ctx) {
  const { bot } = ctx
  const rays = ctx.memory.get('strongholdRays') || []
  for (let i = 0; i < 12 && !findFrame(ctx); i++) {
    if (!ctx.count('ender_eye')) throw new Error('Out of eyes of ender')
    ctx.think(`Throwing an eye of ender (${ctx.count('ender_eye')} left)`)
    const ray = await throwEye(ctx)
    if (ray.near) return ray.at
    const best = rays.map((r) => crossing(r, ray)).filter(Boolean).sort((a, b) => b.quality - a.quality)[0]
    rays.push(ray)
    ctx.memory.set('strongholdRays', rays.slice(-6))
    const here = bot.entity.position
    if (best) {
      ctx.think(`The stronghold should be at x=${Math.round(best.x)}, z=${Math.round(best.z)}`)
      await travelXZ(ctx, best.x, best.z)
    } else if (rays.length === 1) {
      // step aside for a second bearing, a little forward so none of it is wasted
      await travelXZ(ctx, here.x + (ray.dx * 0.5 - ray.dz) * 180, here.z + (ray.dz * 0.5 + ray.dx) * 180)
    } else {
      await travelXZ(ctx, here.x + ray.dx * 300, here.z + ray.dz * 300)
    }
  }
}

async function stronghold (ctx) {
  await toOverworld(ctx)
  let frame = findFrame(ctx)
  let target = ctx.memory.get('strongholdXZ')
  if (!frame && !target) {
    target = await locate(ctx)
    if (target) ctx.memory.set('strongholdXZ', target)
  }
  frame = findFrame(ctx)
  if (!frame) {
    if (!target) throw new Error('Stronghold not located')
    if (!await travelXZ(ctx, ...target)) throw new Error('Cannot get to the stronghold')
    // walk down and sweep around until the portal frame is in loaded range
    for (let i = 0; i < 40 && !(frame = findFrame(ctx)); i++) {
      await ctx.checkpoint()
      ctx.think('Looking for the portal room')
      const angle = i * 1.3
      const radius = 8 + i * 4
      const y = [30, 20, 10, 0, -10][i % 5]
      await tryGoto(ctx, new ctx.goals.GoalNear(target[0] + Math.cos(angle) * radius, y, target[1] + Math.sin(angle) * radius, 3), { timeout: 90000 })
    }
  }
  if (!frame) {
    // the bearing was wrong: start over
    ctx.memory.set('strongholdXZ', null)
    ctx.memory.set('strongholdRays', null)
    throw new Error('Portal room not found')
  }
  const p = frame.position
  ctx.memory.set('endPortal', [p.x, p.y, p.z])
}

const framesNear = (ctx) => ctx.bot.findBlocks({ matching: ctx.mcData.blocksByName.end_portal_frame.id, maxDistance: 24, count: 12 })

// The closest spot to `near` with solid land around it: from under a lake or the sea the
// pathfinder cannot dig down, and a shaft would only flood.
function dryLand (ctx, near, centre = near, radius = 96) {
  const { bot } = ctx
  const top = (x, z) => {
    for (let y = 140; y > 40; y--) {
      const block = bot.blockAt(new Vec3(x, y, z))
      if (!block) return null
      // snow, grass and the like lie on top of the ground
      if (block.boundingBox === 'empty' && block.name !== 'water' && !/kelp|seagrass/.test(block.name)) continue
      if (/leaves|_log$/.test(block.name)) continue
      return block.boundingBox === 'block' && !/ice/.test(block.name) ? y : null
    }
    return null
  }
  const spots = []
  for (let dx = -radius; dx <= radius; dx += 6) {
    for (let dz = -radius; dz <= radius; dz += 6) {
      const x = Math.floor(centre.x) + dx
      const z = Math.floor(centre.z) + dz
      spots.push([x, z, Math.hypot(x - near.x, z - near.z)])
    }
  }
  spots.sort((a, b) => a[2] - b[2])
  for (const [x, z] of spots) {
    if (ctx.blacklist.has(`d${x},${z}`)) continue
    const heights = [[0, 0], [4, 0], [-4, 0], [0, 4], [0, -4]].map(([i, j]) => top(x + i, z + j))
    if (heights.every((y) => y !== null)) return new Vec3(x, heights[0] + 1, z)
  }
}

// Ground to dig down from. A stronghold under the sea has none close by: then look farther out,
// all round, and tunnel back under the sea bed.
async function findLand (ctx, saved) {
  const known = ctx.memory.get('strongholdLand')
  if (known && !ctx.blacklist.has(`d${known[0]},${known[2]}`)) return new Vec3(...known)
  let land = dryLand(ctx, saved, saved, 160)
  for (let r = 150; !land && r <= 450; r += 150) {
    for (let i = 0; i < 8 && !land; i++) {
      await ctx.checkpoint()
      ctx.think('Looking for dry land to dig down from')
      await travelXZ(ctx, Math.round(saved.x + Math.cos(i * Math.PI / 4) * r), Math.round(saved.z + Math.sin(i * Math.PI / 4) * r), 'dry land')
      land = dryLand(ctx, saved, ctx.bot.entity.position, 96)
    }
  }
  if (land) ctx.memory.set('strongholdLand', [land.x, land.y, land.z])
  return land
}

const flatDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

// Water standing over the portal: a room with the sea all round it.
const sunk = (ctx, saved) => [6, 8, 10, 12].some((dy) => /^(water|kelp|kelp_plant|seagrass|tall_seagrass)$/.test(ctx.bot.blockAt(saved.offset(0, dy, 0))?.name))

// Into such a room nothing can be dug unless the water may follow. Doors to take along make air
// on the way where there is none (breathe.js).
async function diveIn (ctx, saved) {
  const { bot, movements } = ctx
  const lava = (block) => NEIGHBOURS.some((n) => bot.blockAt(block.position.plus(n))?.name === 'lava') ? 100 : 0
  lava.describe = () => null // our pathfinder never digs next to lava anyway
  ctx.think('The portal room is under the sea, diving for it')
  if (!bot.inventory.items().some((i) => i.name.endsWith('_door'))) {
    const wood = bot.inventory.items().map((i) => /^(.+)_(planks|log)$/.exec(i.name)).find(Boolean)
    if (wood) await craft(ctx, `${wood[1].replace('stripped_', '')}_door`).catch(rethrowAbort(ctx))
  }
  const flow = movements.dontCreateFlow
  movements.exclusionAreasBreak.push(lava)
  try {
    for (let i = 0; i < 8 && bot.entity.position.distanceTo(saved) > 4; i++) {
      await ctx.checkpoint()
      // surfacing for air breaks the walk off: go on once the lungs are full again
      while (ctx.emergency && !ctx.aborted) await ctx.sleep(200)
      movements.dontCreateFlow = false
      await tryGoto(ctx, new ctx.goals.GoalNear(saved.x, saved.y + 1, saved.z, 3), { timeout: 90000 })
    }
  } finally {
    movements.dontCreateFlow = flow
    movements.exclusionAreasBreak.splice(movements.exclusionAreasBreak.indexOf(lava), 1)
  }
  return bot.entity.position.distanceTo(saved) <= 4
}

// Walk down to the portal room in several attempts: silverfish and dead ends interrupt.
async function toPortalRoom (ctx) {
  const { bot } = ctx
  const saved = new Vec3(...ctx.memory.get('endPortal'))
  const there = () => bot.entity.position.distanceTo(saved) <= 8
  if (bot.entity.position.distanceTo(saved) > 120) await travelXZ(ctx, saved.x, saved.z)
  // from nearby first, if it lies under the sea; by the tunnel from dry land if that gets nowhere
  if (!there() && flatDistance(bot.entity.position, saved) < 64 && sunk(ctx, saved) && await diveIn(ctx, saved)) return
  let land = null
  let stuck = 0
  // far below: in short steps, a path through that much rock is too long to plan in one go
  for (let i = 0; i < 60 && !there(); i++) {
    await ctx.checkpoint()
    const me = bot.entity.position
    // sunk in the sea is not underground yet
    const deep = me.y < 45 && !bot.entity.isInWater
    if (!deep && !land) {
      land = await findLand(ctx, saved)
      if (!land) {
        throw new Error('No dry land anywhere near the stronghold')
      } else {
        await travelXZ(ctx, land.x, land.z)
        await tryGoto(ctx, new ctx.goals.GoalNear(land.x, land.y, land.z, 1), { timeout: 30000 })
      }
    }
    if (bot.entity.isInWater) await ashore(ctx)
    ctx.think('Climbing down to the portal room')
    const before = me.clone()
    const goal = me.y > saved.y + 3
      ? new ctx.goals.GoalY(Math.max(saved.y + 1, Math.floor(me.y) - 8))
      : new ctx.goals.GoalNear(saved.x, saved.y + 1, saved.z, 5)
    await tryGoto(ctx, goal, { timeout: 60000 })
    stuck = bot.entity.position.distanceTo(before) < 3 ? stuck + 1 : 0
    if (stuck >= 3) {
      // no way down from here, try other ground
      if (land) ctx.blacklist.add(`d${land.x},${land.z}`)
      ctx.memory.set('strongholdLand', null)
      land = null
      stuck = 0
      if (deep) await tryGoto(ctx, new ctx.goals.GoalNear(saved.x, saved.y + 1, saved.z, 5), { timeout: 180000 })
    }
  }
  if (bot.entity.position.distanceTo(saved) > 12) throw new Error('Cannot get into the portal room')
}

async function fillFrames (ctx) {
  const { bot } = ctx
  for (const pos of framesNear(ctx)) {
    if (bot.blockAt(pos).getProperties().eye) continue
    if (!ctx.count('ender_eye')) throw new Error('Not enough eyes for the portal')
    ctx.think('Placing an eye of ender')
    await goto(ctx, new ctx.goals.GoalNear(pos.x, pos.y + 1, pos.z, 3), { timeout: 60000 })
    await equip(ctx, 'ender_eye')
    await bot.activateBlock(bot.blockAt(pos), new Vec3(0, 1, 0))
    await ctx.sleep(500)
  }
}

// There is lava under the portal, so the pathfinder will not step in: stand on the frame and
// walk off it by hand.
async function stepIntoPortal (ctx) {
  const { bot } = ctx
  const frames = framesNear(ctx)
  if (frames.length < 12) throw new Error('Portal frame not fully visible')
  const centre = frames.reduce((sum, p) => sum.plus(p), new Vec3(0, 0, 0)).scaled(1 / frames.length).offset(0.5, 1, 0.5)
  if (bot.blockAt(centre.offset(0, -1, 0))?.name !== 'end_portal') throw new Error('The portal is not open yet')
  ctx.memory.set('portalOpen', true)
  // the middle frame of a side is straight across from the portal
  const sides = frames.filter((p) => Math.abs(p.x + 0.5 - centre.x) < 0.5 || Math.abs(p.z + 0.5 - centre.z) < 0.5)
    .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
  for (const p of sides) {
    if (!await tryGoto(ctx, new ctx.goals.GoalBlock(p.x, p.y + 1, p.z), { timeout: 30000 })) continue
    ctx.think('Jumping into the End')
    try {
      for (let i = 0; i < 30 && ctx.dimension() !== 'end'; i++) {
        await bot.lookAt(centre.offset(0, 1, 0), true)
        bot.setControlState('forward', true)
        await ctx.sleep(100)
      }
    } finally {
      bot.clearControlStates()
    }
    for (let i = 0; i < 20 && ctx.dimension() !== 'end'; i++) await ctx.sleep(500)
    if (ctx.dimension() === 'end') return
  }
  throw new Error('Did not get through the portal')
}

const BLOCKS = ['cobblestone', 'cobbled_deepslate', 'dirt', 'end_stone', 'netherrack', 'blackstone', 'basalt']

// Is there a home bed close to the End portal?
function bedAtPortal (ctx) {
  const at = ctx.memory.get('spawnBed')
  const portal = ctx.memory.get('endPortal')
  if (!at || !portal || new Vec3(...at).distanceTo(new Vec3(...portal)) > 32) return false
  // out of sight it is taken to be there still
  const block = ctx.bot.blockAt(new Vec3(...at))
  return !block || bed.BED.test(block.name)
}

// The bed for that is got on the way there, while still on the surface.
async function packBed (ctx) {
  if (bedAtPortal(ctx) || ctx.item(bed.BED)) return
  // already down there: no climbing out for sheep, only what the pockets give
  const portal = ctx.memory.get('endPortal')
  const me = ctx.bot.entity.position
  if (portal && me.y < 45 && Math.hypot(me.x - portal[0], me.z - portal[2]) < 48) return bed.craftBed(ctx)
  // one try: sheep are not worth a second long walk
  if (ctx.memory.get('noBed')) return
  if (!await bed.fetchBed(ctx, { seconds: 180 }).catch(rethrowAbort(ctx))) {
    ctx.memory.set('noBed', true)
    ctx.log.warn('No bed for the portal room: a death in the End leads back to the old spawn')
  }
}

// A dry, lava-free place for the bed around the portal.
function bedSpots (ctx) {
  const { bot } = ctx
  const portal = new Vec3(...ctx.memory.get('endPortal'))
  const name = (p) => bot.blockAt(p)?.name
  const free = (p) => /^(air|cave_air)$/.test(name(p))
  const floor = (p) => bot.blockAt(p)?.boundingBox === 'block' && !/magma|spawner|end_portal|infested|stairs|_slab|iron_bars|_bed$/.test(name(p))
  const dry = (p) => {
    for (let x = -3; x <= 3; x++) {
      for (let z = -3; z <= 3; z++) {
        for (let y = -2; y <= 2; y++) if (/lava|water/.test(name(p.offset(x, y, z)) || 'lava')) return false
      }
    }
    return true
  }
  const spots = []
  for (let x = -14; x <= 14; x++) {
    for (let z = -14; z <= 14; z++) {
      for (let y = -4; y <= 3; y++) {
        const p = portal.offset(x, y, z)
        if (!free(p) || !free(p.offset(0, 1, 0)) || !floor(p.offset(0, -1, 0))) continue
        // room for both halves next to each other
        if (![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([i, k]) => free(p.offset(i, 0, k)) && floor(p.offset(i, -1, k)))) continue
        if (dry(p)) spots.push(p)
      }
    }
  }
  return spots.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
}

// Respawn point next to the portal: whatever happens in the End, the bot is back here.
async function portalBed (ctx) {
  const { bot } = ctx
  if (ctx.dimension() !== 'overworld' || bedAtPortal(ctx) || !ctx.item(bed.BED)) return
  let tried = 0
  for (const spot of bedSpots(ctx)) {
    if (tried >= 4) break
    if (!await tryGoto(ctx, new ctx.goals.GoalNear(spot.x, spot.y, spot.z, 1), { timeout: 30000 })) continue
    if (bot.entity.position.distanceTo(spot) > 3) continue
    tried++
    if (await bed.makeHome(ctx, 'next to the End portal')) return
  }
  ctx.log.warn('No safe place for a bed by the End portal')
}

async function enterEnd (ctx) {
  await toOverworld(ctx)
  await cobble(ctx, 128)
  await packBed(ctx)
  await toPortalRoom(ctx)
  await portalRoom.seal(ctx)
  await portalBed(ctx)
  // building up to the caged crystals takes some sixty blocks, and the way here used some up
  if (ctx.count(BLOCKS) < 96) await cobble(ctx, 96)
  await fillFrames(ctx)
  await stepIntoPortal(ctx)
  await ctx.sleep(3000)
}

// While this file exists the bot does not go into the End: it breaks the silverfish spawner in
// the portal room and waits there. Removing the file lets it go on, without a restart.
const HOLD = path.join(dataDir, 'hold-end')

async function waitAtPortal (ctx) {
  const { bot, mcData } = ctx
  await toOverworld(ctx)
  await packBed(ctx)
  await toPortalRoom(ctx)
  const spawner = bot.findBlock({ matching: mcData.blocksByName.spawner.id, maxDistance: 24 })
  if (spawner) {
    ctx.think('Breaking the silverfish spawner')
    await goto(ctx, new ctx.goals.GoalNear(spawner.position.x, spawner.position.y, spawner.position.z, 3), { timeout: 60000 })
    const pickaxe = best(ctx, 'pickaxe')
    if (pickaxe) await bot.equip(pickaxe, 'hand')
    await bot.dig(bot.blockAt(spawner.position))
  }
  await portalRoom.seal(ctx)
  await portalBed(ctx)
  ctx.think('Waiting in the portal room until the dragon fight is ready')
  ctx.holding = true
  try {
    while (fs.existsSync(HOLD)) {
      await ctx.checkpoint()
      // out of food: the planner goes and gets some, then the bot comes back here
      if (bot.food <= 10 && !ctx.count(FOODS)) throw Object.assign(new Error('Almost out of food'), { hungry: true })
      // shut again after anything broke through (or the bot itself went out for food)
      await portalRoom.seal(ctx)
      await torches.light(ctx).catch(rethrowAbort(ctx))
      await ctx.sleep(5000)
    }
  } finally {
    ctx.holding = false
  }
}

async function dragon (ctx) {
  // geared up again (see the goals list)
  ctx.memory.set('rearm', null)
  if (ctx.dimension() !== 'end' && fs.existsSync(HOLD)) await waitAtPortal(ctx)
  if (ctx.dimension() !== 'end') await enterEnd(ctx)
  // leave the arrival platform towards the main island
  if (Math.hypot(ctx.bot.entity.position.x, ctx.bot.entity.position.z) > 60) {
    await tryGoto(ctx, new ctx.goals.GoalNearXZ(30, 0, 5), { timeout: 180000 })
  }
  await slay(ctx)
}

module.exports = { eyes, stronghold, dragon, enterEnd, travelXZ, toPortalRoom }
