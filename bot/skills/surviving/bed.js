// A bed skips the night and decides where the bot wakes up after a death. Only ever in the
// Overworld: anywhere else it explodes.
//
// The bed in the pocket is for sleeping: placed, slept in, taken along again. The respawn point
// only holds while a bed stands there, so one bed stays behind where it is worth it (next to the
// Nether portal, or instead of a bad world spawn) and is remembered as the home bed.
const { Vec3 } = require('vec3')
const { goto, tryGoto, skyHeight, explore } = require('../moving/move')
const { dig, pickup } = require('../gathering/dig')
const { collect } = require('../gathering/collect')
const { craft, ensurePlanks, packUpTable, isPlank, LOGS } = require('../crafting/craft')
const { attack, threats } = require('../fighting/combat')
const { weapon } = require('../crafting/inventory')

const BED = /_bed$/
const COLORS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black']
const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].map((v) => new Vec3(...v))

const overworld = (ctx) => ctx.bot.game.dimension.replace('minecraft:', '') === 'overworld'
const nightTime = (bot) => bot.time.timeOfDay >= 12600 && bot.time.timeOfDay <= 23200
const home = (ctx) => {
  const p = ctx.memory.get('spawnBed')
  return p ? new Vec3(...p) : null
}

// the wool color the bot has most of, with the number of pieces
function wool (ctx) {
  return COLORS.map((c) => [c, ctx.count(`${c}_wool`)]).sort((a, b) => b[1] - a[1])[0]
}

// Three wool and three planks, as soon as they are there without any extra trip.
async function craftBed (ctx) {
  if (!overworld(ctx) || ctx.item(BED)) return
  const [color, n] = wool(ctx)
  const wood = ctx.count(isPlank) + 4 * ctx.count(LOGS)
  if (n < 3 || wood < (ctx.item('crafting_table') ? 3 : 7)) return
  ctx.think('Three pieces of wool: building a bed')
  // planks for the table as well, or making the table would use up those for the bed
  await ensurePlanks(ctx, ctx.item('crafting_table') ? 3 : 7)
  await craft(ctx, `${color}_bed`)
  await packUpTable(ctx)
}

// Sheep close by are worth the few steps while there is no bed.
async function woolHunt (ctx) {
  const { bot } = ctx
  if (!overworld(ctx) || ctx.item(BED) || home(ctx) || nightTime(bot) || wool(ctx)[1] >= 3) return
  if (!weapon(ctx) || bot.health < 14 || Date.now() - (ctx.woolTried || 0) < 30000) return
  const flags = bot.registry.entitiesByName.sheep.metadataKeys
  const meta = (e, key) => e.metadata?.[flags.indexOf(key)]
  const sheep = () => bot.nearestEntity((e) => e.name === 'sheep' && !ctx.blacklist.has(e.id) && !meta(e, 'baby') &&
    !((meta(e, 'wool') || 0) & 16) && e.position.distanceTo(bot.entity.position) < 24 && Math.abs(e.position.y - bot.entity.position.y) < 5)
  if (!sheep()) return
  ctx.woolTried = Date.now()
  const back = bot.entity.position.floored()
  for (let i = 0; i < 4 && wool(ctx)[1] < 3; i++) {
    const prey = sheep()
    if (!prey) break
    ctx.think('Sheep nearby: getting wool for a bed')
    const where = prey.position
    if (!await attack(ctx, prey, { timeout: 15000 })) ctx.blacklist.add(prey.id)
    await tryGoto(ctx, new ctx.goals.GoalNear(where.x, where.y, where.z, 1), { timeout: 8000 })
    await pickup(ctx, 6)
  }
  if (bot.entity.position.distanceTo(back) > 6) await tryGoto(ctx, new ctx.goals.GoalNear(back.x, back.y, back.z, 2), { timeout: 20000 })
}

// Go and get a bed: wool from sheep, wherever they are, and a few logs. Gives up after a while.
async function fetchBed (ctx, { seconds = 300 } = {}) {
  const { bot } = ctx
  if (!overworld(ctx)) return false
  const deadline = Date.now() + seconds * 1000
  const flags = bot.registry.entitiesByName.sheep.metadataKeys
  const meta = (e, key) => e.metadata?.[flags.indexOf(key)]
  while (!ctx.item(BED) && Date.now() < deadline) {
    await ctx.checkpoint()
    if (wool(ctx)[1] >= 3) {
      if (ctx.count(isPlank) + 4 * ctx.count(LOGS) < 7) await collect(ctx, LOGS, LOGS, 2, { maxSeconds: 120 })
      await craftBed(ctx)
      continue
    }
    // one color will do: the one there is most of already, else any
    const prey = bot.nearestEntity((e) => e.name === 'sheep' && !ctx.blacklist.has(e.id) && !meta(e, 'baby') &&
      !((meta(e, 'wool') || 0) & 16) && e.position.distanceTo(bot.entity.position) < 64)
    if (!prey) {
      ctx.think('Looking for sheep, I want a bed to wake up in')
      await explore(ctx, 64)
      continue
    }
    ctx.think('Getting wool for a bed')
    const where = prey.position
    if (!await attack(ctx, prey, { timeout: 30000 })) ctx.blacklist.add(prey.id)
    await tryGoto(ctx, new ctx.goals.GoalNear(where.x, where.y, where.z, 1), { timeout: 8000 })
    await pickup(ctx, 8)
  }
  return !!ctx.item(BED)
}

// Two free cells in a row on solid ground: the bot looks along them, so the bed lies that way.
function findSpot (ctx) {
  const { bot } = ctx
  const me = bot.entity.position.floored()
  const free = (p) => /^(air|cave_air|short_grass|snow|fern)$/.test(bot.blockAt(p)?.name)
  const floor = (p) => {
    const b = bot.blockAt(p.offset(0, -1, 0))
    return b?.boundingBox === 'block' && !/leaves|magma|cactus|chest|_bed$|furnace|table/.test(b.name)
  }
  const safe = (p) => [p, ...DIRS.map((d) => p.plus(d))].every((q) => [0, -1].every((dy) => !/lava|fire/.test(bot.blockAt(q.offset(0, dy, 0))?.name)))
  for (const dy of [0, -1, 1]) {
    for (const d of DIRS) {
      const foot = me.plus(d).offset(0, dy, 0)
      const head = foot.plus(d)
      if ([foot, head].every((p) => free(p) && floor(p) && safe(p) && free(p.offset(0, 1, 0)))) return { foot, head, dir: d }
    }
  }
  return null
}

// put the carried bed down, clearing a little room in a tunnel if need be
async function placeBed (ctx) {
  const { bot } = ctx
  let spot = findSpot(ctx)
  if (!spot) {
    const me = bot.entity.position.floored()
    const dir = DIRS.find((d) => [1, 2].every((n) => {
      const p = me.plus(d.scaled(n))
      return bot.blockAt(p.offset(0, -1, 0))?.boundingBox === 'block' &&
        /^(air|cave_air|stone|deepslate|dirt|grass_block|short_grass)$/.test(bot.blockAt(p)?.name) &&
        DIRS.every((s) => !/lava|water/.test(bot.blockAt(p.plus(s))?.name))
    }))
    if (!dir) return null
    // room for the bed and for getting up again
    for (const n of [1, 2]) {
      for (const dy of [1, 0]) {
        const block = bot.blockAt(me.plus(dir.scaled(n)).offset(0, dy, 0))
        if (block.boundingBox !== 'block') continue
        if (!bot.canDigBlock(block) || DIRS.some((s) => /lava|water/.test(bot.blockAt(block.position.plus(s))?.name))) return null
        await dig(ctx, block)
      }
    }
    spot = findSpot(ctx)
    if (!spot) return null
  }
  const item = ctx.item(BED)
  if (!item) return null
  await bot.equip(item, 'hand')
  // the head end points where the bot looks
  await bot.look(Math.atan2(-spot.dir.x, -spot.dir.z), -0.6, true)
  await ctx.sleep(150)
  await bot.placeBlock(bot.blockAt(spot.foot.offset(0, -1, 0)), new Vec3(0, 1, 0)).catch(() => {})
  // both halves: the other one can arrive a moment later
  for (let i = 0; i < 20 && ![spot.foot, spot.head].every((p) => BED.test(bot.blockAt(p)?.name)); i++) await ctx.sleep(100)
  await ctx.sleep(200)
  const block = bot.blockAt(spot.foot)
  return BED.test(block?.name) ? block : null
}

async function takeBed (ctx, pos) {
  // right after getting up the server does not take the digging yet: make sure the bed is in the bag
  for (let tries = 0; tries < 3; tries++) {
    await ctx.sleep(500)
    const block = ctx.bot.blockAt(pos)
    if (block && BED.test(block.name)) await dig(ctx, block)
    await ctx.sleep(400)
    await pickup(ctx, 6)
    if (ctx.item(BED)) return
  }
  ctx.log.warn('Could not take the bed along')
}

// lie down until it is morning, or for a few seconds if the others stay up
async function lieDown (ctx, block) {
  const { bot } = ctx
  await bot.sleep(block)
  ctx.think('Sleeping')
  const until = Date.now() + 12000
  while (bot.isSleeping && Date.now() < until) await ctx.sleep(250)
  if (bot.isSleeping) await bot.wake().catch(() => {})
  for (let i = 0; i < 20 && bot.isSleeping; i++) await ctx.sleep(100)
}

const calm = (ctx) => !threats(ctx).length && !Object.values(ctx.bot.entities)
  .some((e) => e.kind === 'Hostile mobs' && e.position.distanceTo(ctx.bot.entity.position) < 10)

async function sleep (ctx) {
  const { bot } = ctx
  if (!overworld(ctx) || !nightTime(bot) || Date.now() < (ctx.noSleep || 0) || !bot.entity.onGround || bot.entity.isInWater) return
  const at = home(ctx)
  const nearHome = at && at.distanceTo(bot.entity.position) < 48
  // sleeping elsewhere would move the respawn point away from the home bed
  if (at ? !nearHome : !ctx.item(BED)) return
  if (!calm(ctx)) return
  ctx.noSleep = Date.now() + 60000 // whatever goes wrong: not again right away
  let placed = null
  try {
    let block
    if (at) {
      if (at.distanceTo(bot.entity.position) > 2.5) await goto(ctx, new ctx.goals.GoalNear(at.x, at.y, at.z, 2), { timeout: 30000 })
      block = bot.blockAt(at)
      if (!BED.test(block?.name)) return ctx.memory.set('spawnBed', null)
    } else {
      block = await placeBed(ctx)
      if (!block) return
      placed = block.position
    }
    await lieDown(ctx, block)
    if (nightTime(bot)) ctx.noSleep = Date.now() + 8 * 60000 // the others are up, no point in trying again tonight
    else ctx.think('Good morning')
  } catch (err) {
    if (err instanceof ctx.Abort) throw err
    ctx.log.warn(`Sleeping: ${err.message}`)
  } finally {
    if (placed && !ctx.aborted) {
      if (bot.isSleeping) await bot.wake().catch(() => {})
      await takeBed(ctx, placed)
    }
  }
}

// Set the respawn point here and leave the bed standing.
async function makeHome (ctx, why) {
  const { bot } = ctx
  const block = await placeBed(ctx)
  if (!block) return false
  ctx.think(`Leaving the bed here to respawn: ${why}`)
  await bot.activateBlock(block) // by day this only sets the respawn point, by night it also lies down
  await ctx.sleep(800)
  if (bot.isSleeping) {
    await ctx.sleep(6000)
    if (bot.isSleeping) await bot.wake().catch(() => {})
  }
  ctx.memory.set('spawnBed', [block.position.x, block.position.y, block.position.z])
  ctx.memory.set('badSpawn', null)
  return true
}

async function settle (ctx) {
  const { bot, mcData } = ctx
  if (!overworld(ctx) || !bot.entity.onGround || bot.entity.isInWater) return
  const at = home(ctx)
  const me = bot.entity.position
  if (at && at.distanceTo(me) < 24 && bot.blockAt(at) && !BED.test(bot.blockAt(at).name)) ctx.memory.set('spawnBed', null)
  if (!ctx.item(BED) || Date.now() - (ctx.settled || 0) < 20000 || !calm(ctx)) return
  // a finished portal: everything in the Nether starts from here again after a death
  const site = ctx.memory.get('portalSite')
  if (site && !ctx.memory.get('castSite') && me.distanceTo(new Vec3(...site)) < 16 &&
    (!home(ctx) || home(ctx).distanceTo(new Vec3(...site)) > 48) &&
    bot.findBlock({ matching: mcData.blocksByName.nether_portal.id, maxDistance: 16 })) {
    ctx.settled = Date.now()
    // not right in front of the portal
    const portal = bot.findBlock({ matching: mcData.blocksByName.nether_portal.id, maxDistance: 16 })
    if (portal.position.distanceTo(me) < 3) return
    return makeHome(ctx, 'next to the Nether portal')
  }
  // woke up in a tree top or in the water last time
  if (ctx.memory.get('badSpawn') && !home(ctx) && skyHeight(ctx) === null &&
    !/leaves|_log$/.test(bot.blockAt(me.offset(0, -0.5, 0))?.name)) {
    ctx.settled = Date.now()
    return makeHome(ctx, 'the world spawn is a bad spot')
  }
}

// Called once per life: was this a good place to wake up?
function born (ctx) {
  const { bot } = ctx
  if (!overworld(ctx)) return
  const me = bot.entity.position
  const under = [0.5, 1.5].map((n) => bot.blockAt(me.offset(0, -n, 0))?.name)
  const at = home(ctx)
  const atHome = at && Math.hypot(at.x - me.x, at.z - me.z) < 12
  // waking up next to the home bed and dying right away, twice: the bed has to go
  const last = ctx.memory.get('born')
  let early = atHome && last?.atHome && Date.now() - last.time < 120000 && ctx.memory.get('diedSince') ? (last.early || 0) + 1 : 0
  if (early >= 2) {
    ctx.think('Dying over and over at my bed, giving it up')
    ctx.abandonHome = at
    early = 0
  }
  ctx.memory.set('born', { time: Date.now(), atHome: !!atHome, early })
  ctx.memory.set('diedSince', null)
  if (!at && under.some((n) => /leaves$|^water$/.test(n))) ctx.memory.set('badSpawn', true)
}

async function abandon (ctx) {
  if (!ctx.abandonHome) return
  const at = ctx.abandonHome
  ctx.abandonHome = null
  if (ctx.bot.entity.position.distanceTo(at) < 24) {
    await tryGoto(ctx, new ctx.goals.GoalNear(at.x, at.y, at.z, 2), { timeout: 20000 })
    await takeBed(ctx, at)
  }
  ctx.memory.set('spawnBed', null)
}

module.exports = { BED, craftBed, fetchBed, woolHunt, sleep, settle, born, abandon, makeHome, placeBed, takeBed, wool }
