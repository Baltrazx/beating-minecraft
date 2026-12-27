const { Vec3 } = require('vec3')
const { goto, near, tryGoto, explore, NEIGHBOURS } = require('../skills/move')
const { dig, pickup } = require('../skills/dig')
const { placeAt } = require('../skills/build')
const { craft, packUpTable } = require('../skills/craft')
const { FILLER, equip, equipArmor, tossJunk, faceAway } = require('../skills/inventory')
const { center } = require('../skills/shelter')
const { attack, weapon, visible, wearsGold, HOSTILE, atThroat } = require('../skills/combat')
const bed = require('../skills/bed')
const stats = require('../brain/stats')
const { fillWater, cobble, rethrowAbort, goldBoots, food, foodCount, iron } = require('./overworld')

const RETREAT = 15 // health at which to get out of the line of fire
// more than the eyes need: a few may be lost or break
const BLAZE_RODS = 9
const PEARLS = 16
// what to have along when going through the portal
const COOKED_FOOD = 32 // no portal and no trip with less
const BLOCKS = 64
const FREE_SLOTS = 6

const HORIZONTAL = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].map((v) => new Vec3(...v))
const UP = new Vec3(0, 1, 0)

// Without gold armour every piglin attacks, and they are not in the general list of enemies.
HOSTILE.add('piglin')

// Obsidian with no lava beside or above it: otherwise the drop burns, and standing next to it
// is no safer. Lava underneath is dealt with by water while digging.
function nextObsidian (ctx) {
  const { bot, mcData } = ctx
  const me = bot.entity.position
  const under = me.floored().offset(0, -1, 0)
  // the half cast frame of our own stays where it is
  const cast = ctx.memory.get('castSite')
  const mould = cast ? CAST.map(([x, y]) => `${frameSite(cast.base, cast.d).cell(x, y, 0)}`) : []
  return bot.findBlocks({ matching: mcData.blocksByName.obsidian.id, maxDistance: 24, count: 200 })
    .filter((p) => !ctx.blacklist.has(`o${p}`) && !p.equals(under) && !mould.includes(`${p}`))
    .filter((p) => !NEIGHBOURS.some((n) => n.y >= 0 && bot.blockAt(p.plus(n))?.name === 'lava'))
    .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0]
}

// lake-sized cells, to give up on a whole lake at once
const area = (p) => `z${p.x >> 4},${p.y >> 4},${p.z >> 4}`

// A solid block beside a lava source with room above it: water poured on it runs over the lake.
function findRim (ctx) {
  const { bot, mcData } = ctx
  const lava = bot.findBlocks({ matching: mcData.blocksByName.lava.id, maxDistance: 96, count: 3000 })
  const me = bot.entity.position
  lava.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
  for (const p of lava) {
    if (ctx.blacklist.has(area(p)) || bot.blockAt(p).metadata !== 0 || bot.blockAt(p.plus(UP))?.name !== 'air') continue
    for (const side of HORIZONTAL) {
      const rim = bot.blockAt(p.plus(side))
      if (rim?.boundingBox !== 'block' || ctx.blacklist.has(`r${rim.position}`)) continue
      if (NEIGHBOURS.some((n) => bot.blockAt(rim.position.plus(UP).plus(n))?.name === 'water')) continue
      if (bot.blockAt(rim.position.plus(UP))?.name === 'air' && bot.blockAt(rim.position.offset(0, 2, 0))?.name === 'air') return rim
    }
  }
}

async function scoop (ctx, pos) {
  const { bot } = ctx
  if (bot.blockAt(pos)?.name !== 'water' || bot.blockAt(pos).metadata !== 0) return
  await near(ctx, pos, 3).catch(rethrowAbort(ctx))
  if (!await equip(ctx, 'bucket')) return
  await bot.lookAt(pos.offset(0.5, 0.5, 0.5), true)
  bot.activateItem()
  await ctx.sleep(700)
}

// Pour water over lava, take the water back, mine the obsidian it leaves behind. The water is
// never left running: its current carries the bot into the lava.
async function obsidian (ctx, n) {
  const { bot } = ctx
  const deadline = Date.now() + 30 * 60000
  let heading = 0
  while (ctx.count('obsidian') < n) {
    await ctx.checkpoint()
    if (Date.now() > deadline) throw new Error('Timed out collecting obsidian')
    const pos = nextObsidian(ctx)
    if (pos) {
      ctx.think(`Mining obsidian (${ctx.count('obsidian')}/${n})`)
      try {
        if (pos.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.6, 0)) > 4.5) {
          await goto(ctx, new ctx.goals.GoalNear(pos.x, pos.y + 1, pos.z, 2), { timeout: 30000 })
        }
        // the water runs into the hole and hardens the lava there before the drop gets to it
        const wet = bot.blockAt(pos.offset(0, -1, 0))?.name === 'lava'
        if (wet) {
          await fillWater(ctx)
          if (!await equip(ctx, 'water_bucket')) throw new Error('No water against the lava underneath')
          await bot.lookAt(pos.offset(0.5, 1, 0.5), true)
          bot.activateItem()
          await ctx.sleep(1500)
        }
        try {
          await dig(ctx, bot.blockAt(pos))
          await ctx.sleep(1500)
        } finally {
          if (wet) await scoop(ctx, pos.offset(0, 1, 0))
        }
        await ctx.sleep(wet ? 2000 : 0)
        await pickup(ctx, 8)
      } catch (err) {
        rethrowAbort(ctx)(err)
        if (!err.message.includes('threat')) ctx.blacklist.add(`o${pos}`)
      }
      continue
    }
    await fillWater(ctx)
    const rim = findRim(ctx)
    if (!rim) {
      ctx.think('Looking for a lava lake down below')
      // not explore(): that would take us back up to the surface every time
      const me = bot.entity.position.floored()
      const [dx, dz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][heading % 4]
      const goal = me.y > -40
        ? new ctx.goals.GoalNear(me.x + dx * 16, Math.max(-50, me.y - 16), me.z + dz * 16, 2)
        : new ctx.goals.GoalNearXZ(me.x + dx * 40, me.z + dz * 40, 4)
      if (!await tryGoto(ctx, goal, { timeout: 90000 })) heading++
      await ctx.sleep(500)
      continue
    }
    ctx.blacklist.add(`r${rim.position}`)
    try {
      ctx.think('Pouring water on lava')
      const above = rim.position.plus(UP)
      try {
        await near(ctx, above, 2, { timeout: 60000 })
      } catch (err) {
        // the rims next to an unreachable one are no better
        if (err.message.startsWith('No way')) ctx.blacklist.add(area(rim.position))
        throw err
      }
      if (!await equip(ctx, 'water_bucket')) continue
      await bot.lookAt(rim.position.offset(0.5, 1, 0.5), true)
      bot.activateItem()
      await ctx.sleep(2500)
      await scoop(ctx, above)
      // let the running water drain before walking on the fresh obsidian
      await ctx.sleep(3000)
    } catch (err) {
      rethrowAbort(ctx)(err)
    }
  }
}

// 4x5 frame without corners in the x/y plane. `base` is the lower left inner cell.
const FRAME = [[0, -1], [1, -1], [-1, 0], [2, 0], [-1, 1], [2, 1], [-1, 2], [2, 2], [0, 3], [1, 3]]

function findSite (ctx) {
  const { bot } = ctx
  const origin = bot.entity.position.floored()
  for (let r = 2; r <= 16; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dy = -2; dy <= 2; dy++) {
          const base = origin.offset(dx, dy, dz)
          let ok = true
          // ground below, free room for frame and the space in front
          for (let x = -1; x <= 2 && ok; x++) {
            for (let z = -1; z <= 1 && ok; z++) {
              if (bot.blockAt(base.offset(x, -2, z))?.boundingBox !== 'block') ok = false
              for (let y = 0; y <= 3 && ok; y++) {
                if (bot.blockAt(base.offset(x, y, z))?.name.match(/air|grass|fern|flower|snow/) === null) ok = false
              }
            }
          }
          if (ok) return base
        }
      }
    }
  }
}

// Clear a room for the portal where no natural spot exists.
async function carveSite (ctx) {
  const { bot } = ctx
  const base = bot.entity.position.floored().offset(3, 0, 0)
  for (let y = 3; y >= 0; y--) {
    for (let x = -1; x <= 2; x++) {
      for (let z = -1; z <= 1; z++) {
        const b = bot.blockAt(base.offset(x, y, z))
        if (b.boundingBox !== 'block') continue
        await goto(ctx, new ctx.goals.GoalLookAtBlock(b.position, bot.world, { reach: 4 })).catch(rethrowAbort(ctx))
        await dig(ctx, bot.blockAt(b.position)).catch(rethrowAbort(ctx))
      }
    }
  }
  return base
}

async function buildPortal (ctx) {
  const { bot } = ctx
  let base = ctx.memory.get('portalSite') && new Vec3(...ctx.memory.get('portalSite'))
  if (!base) {
    base = findSite(ctx) || await carveSite(ctx)
    ctx.memory.set('portalSite', [base.x, base.y, base.z])
  }
  await cobble(ctx, 8)
  ctx.think('Building the Nether portal')
  await near(ctx, base.offset(0, 0, 2), 2)
  const filler = () => ctx.item(['cobblestone', 'cobbled_deepslate', 'dirt']).name
  // support below the bottom row, then obsidian from bottom to top
  for (const x of [-1, 0, 1, 2]) {
    if (bot.blockAt(base.offset(x, -2, 0)).boundingBox !== 'block') await placeAt(ctx, filler(), base.offset(x, -2, 0))
  }
  for (const [x, y] of FRAME) {
    const pos = base.offset(x, y, 0)
    const block = bot.blockAt(pos)
    if (block.name === 'obsidian') continue
    if (block.boundingBox === 'block') await dig(ctx, block)
    // side columns need a corner block to hang on
    if (y === 0) {
      const corner = base.offset(x, -1, 0)
      if (bot.blockAt(corner).boundingBox !== 'block') await placeAt(ctx, filler(), corner)
    }
    if (y === 3) {
      const corner = base.offset(x === 0 ? -1 : 2, 3, 0)
      if (bot.blockAt(corner).boundingBox !== 'block') await placeAt(ctx, filler(), corner)
    }
    await placeAt(ctx, 'obsidian', pos)
  }
  await equip(ctx, 'flint_and_steel')
  await near(ctx, base.offset(0, 0, 1), 2)
  await bot.activateBlock(bot.blockAt(base.offset(0, -1, 0)), new Vec3(0, 1, 0))
  await ctx.sleep(1000)
  if (bot.blockAt(base).name !== 'nether_portal') {
    ctx.memory.set('portalSite', null)
    throw new Error('Portal did not light')
  }
}

// frame blocks already standing from an earlier attempt
function placedObsidian (ctx) {
  const site = ctx.memory.get('portalSite')
  if (!site) return 0
  return FRAME.filter(([x, y]) => ctx.bot.blockAt(new Vec3(...site).offset(x, y, 0))?.name === 'obsidian').length
}

// Portal cast in place, the way speedrunners do it: no diamond pickaxe and no obsidian to carry.
// A wall behind the frame gives the buckets something to click. Lava goes into a frame cell, then
// water into the cell above it, which turns the lava source into obsidian; the water is taken
// back at once. One bucket of lava per block, so the frame is built next to a lava lake.
//
// Local coordinates: x along the frame (inner cells 0 and 1), y up (0 to 2 inside), z towards
// the bot: -1 the wall, 0 the frame, 2 the step it stands on. Ground is at y = -1.
const DIRECTIONS = [[1, 0], [-1, 0], [0, 1], [0, -1]]
// Behind the frame only what holds the water source and gives the buckets a face to aim at.
const WALL = [[0, 0, -1], [0, 1, -1], [0, 2, -1], [0, 3, -1], [-1, 3, -1], [1, 3, -1], [1, 0, -1]]
// the whole back wall, for casting block by block where the quick mould did not work
const FULL = [-1, 0, 1, 2].flatMap((x) => [0, 1, 2, 3].map((y) => [x, y, -1])).concat([[0, 4, -1], [1, 4, -1]])
const STEP = [[0, 0, 2], [1, 0, 2]]
const INNER = [0, 1].flatMap((x) => [0, 1, 2].map((y) => [x, y, 0]))
const CAST = [[0, -1], [1, -1], [-1, 0], [2, 0], [-1, 1], [2, 1], [-1, 2], [2, 2], [0, 3], [1, 3]]

function frameSite ([bx, by, bz], d) {
  const [ax, az] = DIRECTIONS[d]
  const [fx, fz] = [-az, ax]
  const cell = (x, y, z) => new Vec3(bx + ax * x + fx * z, by + y, bz + az * x + fz * z)
  // a point in local coordinates, where cell (x, y, z) reaches from x to x+1 and so on
  const point = (x, y, z) => new Vec3(bx + 0.5 + ax * (x - 0.5) + fx * (z - 0.5), by + y,
    bz + 0.5 + az * (x - 0.5) + fz * (z - 0.5))
  return { base: [bx, by, bz], d, cell, point }
}

const isLiquid = (b) => !b || b.name === 'lava' || b.name === 'water'
const free = (b) => b && b.boundingBox === 'empty' && !isLiquid(b)

// How much digging a portal at this place would take, or null if it cannot go there.
function siteCost (ctx, site, blockAt = (p) => ctx.bot.blockAt(p)) {
  let digs = 0
  // the block itself first: most places fail here, and there are thousands to look at
  for (let x = -1; x <= 2; x++) {
    for (let z = -1; z <= 2; z++) {
      for (const y of [-2, -1, 0, 1, 2, 3, 4, 5]) {
        const block = blockAt(site.cell(x, y, z))
        if (isLiquid(block)) return null
        // falling blocks would fill what has just been cleared
        if (/bedrock|chest|spawner|obsidian|portal/.test(block.name) && y >= -1) return null
        if (/sand$|gravel/.test(block.name) && y >= -1) {
          // under ground there is often no other way; above ground level only, and dry above
          if (y < 1 || [6, 7, 8].some((up) => isLiquid(blockAt(site.cell(x, up, z))))) return null
          digs += 2
        }
        const hole = y === -1 && z === 0 && (x === 0 || x === 1)
        if (y === -2 && block.boundingBox !== 'block') return null
        if (y === -1 && !hole && block.boundingBox !== 'block') digs += 1
        else if ((hole || (y >= 0 && y <= 4)) && block.boundingBox === 'block') digs += 1
      }
    }
  }
  // Around that nothing may flow in. Lava below ground level is the lake we want beside us, only
  // not right behind the step, where one stumble would end in it.
  for (let x = -2; x <= 3; x++) {
    for (let z = -2; z <= 3; z++) {
      if (x >= -1 && x <= 2 && z >= -1 && z <= 2) continue
      const behind = z === 3 && (x === 0 || x === 1)
      for (let y = behind ? -1 : 0; y <= 5; y++) if (isLiquid(blockAt(site.cell(x, y, z)))) return null
    }
  }
  // beside open water the bot ends up swimming, or diving on its way around
  for (let x = -4; x <= 5; x++) {
    for (let z = -4; z <= 5; z++) {
      for (let y = 0; y <= 3; y++) if (blockAt(site.cell(x, y, z))?.name === 'water') return null
    }
  }
  return digs
}

// standing room on top of something solid, not in or right above the lava
function canStand (bot, feet) {
  const floor = bot.blockAt(feet.offset(0, -1, 0))
  return floor?.boundingBox === 'block' && floor.name !== 'magma_block' &&
    free(bot.blockAt(feet)) && free(bot.blockAt(feet.offset(0, 1, 0)))
}

// can a bucket held at `eye` reach the surface of the lava source at `p`
function sees (bot, eye, p) {
  const to = p.offset(0.5, 0.8, 0.5)
  const dir = to.minus(eye)
  const length = dir.norm()
  if (length > 4.3) return false
  return !bot.world.raycast(eye, dir.scaled(1 / length), length - 0.3, (b) => b.boundingBox === 'block')
}

function lavaSources (ctx, maxDistance, count = 2000) {
  const { bot, mcData } = ctx
  // what we have just poured into the mould is not there to be scooped up again
  const cast = ctx.memory.get('castSite')
  const mould = cast ? CAST.map(([x, y]) => `${frameSite(cast.base, cast.d).cell(x, y, 0)}`) : []
  return bot.findBlocks({ matching: mcData.blocksByName.lava.id, maxDistance, count })
    .filter((p) => !ctx.blacklist.has(`l${p}`) && !mould.includes(`${p}`) && bot.blockAt(p).metadata === 0 && bot.blockAt(p.offset(0, 1, 0))?.name.match(/air$/))
}

// Places to scoop one of these sources from, the closest first.
function scoopSpots (ctx, sources) {
  const { bot } = ctx
  const me = bot.entity.position
  const spots = []
  for (const p of sources.slice(0, 80)) {
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        for (let dy = 0; dy <= 2; dy++) {
          const feet = p.offset(dx, dy + (dy === 0 ? 1 : 0), dz)
          const flat = Math.hypot(dx, dz)
          if (flat < 1.5 || flat > 3.2 || ctx.blacklist.has(`s${feet}`) || !canStand(bot, feet)) continue
          if (!sees(bot, feet.offset(0.5, 1.62, 0.5), p)) continue
          // one careless step from the rim ends in the lake: better a place further back
          const rim = HORIZONTAL.some((n) => [0, -1].some((dy) => bot.blockAt(feet.plus(n).offset(0, dy, 0))?.name === 'lava'))
          spots.push({ feet, lava: p, score: feet.distanceTo(me) + flat + (rim ? 6 : 0) })
        }
      }
    }
    if (spots.length > 40) break
  }
  return spots.sort((a, b) => a.score - b.score)
}

// Trial chambers: a maze of corridors the pathfinder gets stuck in, with spawners in it. None of
// these blocks turns up anywhere else underground.
const CHAMBER = /^(trial_spawner|vault|tuff_bricks|chiseled_tuff_bricks|chiseled_tuff|polished_tuff|waxed_.*copper.*)$/

function chamber (ctx, maxDistance = 80) {
  const ids = Object.values(ctx.mcData.blocks).filter((b) => CHAMBER.test(b.name)).map((b) => b.id)
  const blocks = ctx.bot.findBlocks({ matching: ids, maxDistance, count: 3000 })
  const cells = new Set(blocks.map((p) => `${p.x >> 3},${p.y >> 3},${p.z >> 3}`))
  // is any of it within about `range` blocks
  const near = (p, range) => {
    const r = Math.ceil(range / 8)
    for (let x = -r; x <= r; x++) {
      for (let y = -r; y <= r; y++) {
        for (let z = -r; z <= r; z++) {
          if (cells.has(`${(Math.floor(p.x) >> 3) + x},${(Math.floor(p.y) >> 3) + y},${(Math.floor(p.z) >> 3) + z}`)) return true
        }
      }
    }
    return false
  }
  // does the straight way from here lead through it
  const between = (from, to) => {
    const length = from.distanceTo(to)
    for (let d = 16; d < length; d += 6) {
      if (near(from.plus(to.minus(from).scaled(d / length)), 8)) return true
    }
    return false
  }
  return { blocks, near, between }
}

const insideChamber = (ctx) => {
  const me = ctx.bot.entity.position
  return chamber(ctx, 16).blocks.filter((p) => p.distanceTo(me) < 10).length > 20
}

// Out with stairs of our own, away from the bulk of it. Walking the same path again gets nowhere.
async function leaveChamber (ctx) {
  const me = ctx.bot.entity.position.clone()
  const blocks = chamber(ctx).blocks
  const middle = blocks.reduce((sum, p) => sum.plus(p), new Vec3(0, 0, 0)).scaled(1 / (blocks.length || 1))
  const angle = Math.atan2(me.z - middle.z, me.x - middle.x)
  ctx.log.warn(`Trial chamber at ${me.floored()}, digging my way out`)
  // another direction if one is closed off by water or lava
  for (const turn of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
    const to = me.offset(Math.cos(angle + turn) * 56, 0, Math.sin(angle + turn) * 56)
    await march(ctx, to, { y: me.y, range: 8, timeout: 2 * 60000, done: () => !insideChamber(ctx), think: 'Getting out of the trial chamber' })
    if (!insideChamber(ctx)) return true
  }
  return false
}

// A lake big enough for the whole frame, and a place beside it to build.
async function findCastSite (ctx) {
  const { bot } = ctx
  // each of these searches takes seconds on a busy machine: let the connection breathe between
  const sources = lavaSources(ctx, 96)
  await ctx.checkpoint()
  const me = bot.entity.position
  sources.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
  const seen = new Set()
  const trial = chamber(ctx, 80)
  await ctx.checkpoint()
  // every block is asked for hundreds of times over
  const known = new Map()
  const blockAt = (p) => {
    const at = `${p.x},${p.y},${p.z}`
    let block = known.get(at)
    if (block === undefined) known.set(at, block = bot.blockAt(p))
    return block
  }
  let tried = 0
  for (const source of sources) {
    if (++tried % 200 === 0) await ctx.checkpoint()
    // neither in a trial chamber nor behind one
    if (trial.near(source, 16) || trial.between(me, source)) continue
    const key = `${source.x >> 3},${source.y >> 3},${source.z >> 3}`
    if (seen.has(key) || ctx.blacklist.has(`L${key}`)) continue
    seen.add(key)
    const lake = sources.filter((p) => p.distanceTo(source) < 8)
    if (lake.length < 12 || !scoopSpots(ctx, lake).length) continue
    // on the bed of a sea or river: water right on top of it, no rock in between
    let flooded = false
    for (let y = source.y + 1; y <= 63; y++) {
      const block = blockAt(new Vec3(source.x, y, source.z))
      flooded = block?.name === 'water'
      if (flooded || block?.boundingBox === 'block') break
    }
    // nor from under an ocean: no stairs start out of water
    if (source.y < 60) flooded ||= blockAt(new Vec3(source.x, 62, source.z))?.name === 'water'
    if (flooded) continue
    let best = null
    for (let dx = -10; dx <= 10; dx++) {
      // the connection must not starve while we think
      await ctx.checkpoint()
      for (let dz = -10; dz <= 10; dz++) {
        for (let dy = 0; dy <= 4; dy++) {
          const base = source.offset(dx, dy + 1, dz)
          if (trial.near(base, 16)) continue
          const flat = Math.hypot(dx, dz)
          if (flat < 3 || blockAt(base.offset(0, -2, 0))?.boundingBox !== 'block') continue
          for (let d = 0; d < 4; d++) {
            const site = frameSite([base.x, base.y, base.z], d)
            if (ctx.blacklist.has(`c${base}`)) continue
            const digs = siteCost(ctx, site, blockAt)
            if (digs === null) continue
            // lava within arm's reach of the step saves a walk for every single block
            const eye = site.point(1, 2.62, 2.5)
            let reach = 0
            for (let i = 0; i < lake.length && reach < 10; i++) if (sees(bot, eye, lake[i])) reach++
            const score = digs + flat + dy - reach * 4
            if (!best || score < best.score) best = { site, score, lake: source }
          }
        }
      }
    }
    if (best) return best
    ctx.blacklist.add(`L${key}`)
  }
}

async function until (ctx, check, ms = 4000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) return false
    await ctx.sleep(100)
  }
  return true
}

async function useOn (ctx, item, target) {
  const { bot } = ctx
  if (!await equip(ctx, item)) throw new Error(`Missing ${item}`)
  await bot.lookAt(target, true)
  await ctx.sleep(120) // the server must know where we look
  await bot.lookAt(target, true)
  bot.activateItem()
}

// Walking during the cast must not dig into what is being built.
// The server refuses a block where any part of us is: sneak off that cell first.
async function stepOff (ctx, pos) {
  const { bot } = ctx
  const overlaps = () => {
    const me = bot.entity.position
    return Math.abs(me.x - pos.x - 0.5) < 0.8 && Math.abs(me.z - pos.z - 0.5) < 0.8 && me.y < pos.y + 1 && me.y + 1.8 > pos.y
  }
  if (!overlaps()) return
  bot.pathfinder.setGoal(null)
  bot.setControlState('sneak', true)
  try {
    for (let i = 0; i < 20 && overlaps(); i++) {
      const me = bot.entity.position
      const dx = me.x - pos.x - 0.5
      const dz = me.z - pos.z - 0.5
      const length = Math.hypot(dx, dz) || 1
      await bot.lookAt(me.offset(dx / length || 1, 1.6, dz / length), true)
      bot.setControlState('forward', true)
      await ctx.sleep(100)
    }
  } finally {
    bot.setControlState('forward', false)
    bot.setControlState('sneak', false)
  }
}

async function careful (ctx, site, fn) {
  const { movements } = ctx
  const inSite = (block) => {
    const [bx, by, bz] = site.base
    const p = block.position
    return Math.abs(p.x - bx) <= 3 && Math.abs(p.z - bz) <= 3 && p.y >= by - 2 && p.y <= by + 5 ? 100 : 0
  }
  // at a lake one step too far is the end: rather no rim of lava underfoot
  const rim = (block) => HORIZONTAL.some((n) => ctx.bot.blockAt(block.position.plus(n).offset(0, -1, 0))?.name === 'lava') ? 20 : 0
  // what these say, as data for our own pathfinder
  inSite.describe = () => {
    const [x, y, z] = site.base
    return { type: 'box', min: [x - 3, y - 2, z - 3], max: [x + 3, y + 5, z + 3], cost: 100 }
  }
  rim.describe = () => ({ type: 'lavaRim', cost: 20 })
  movements.exclusionAreasStep.push(rim)
  movements.exclusionAreasBreak.push(inSite)
  movements.exclusionAreasPlace.push(inSite)
  try {
    return await fn()
  } finally {
    movements.exclusionAreasStep.splice(movements.exclusionAreasStep.indexOf(rim), 1)
    movements.exclusionAreasBreak.splice(movements.exclusionAreasBreak.indexOf(inSite), 1)
    movements.exclusionAreasPlace.splice(movements.exclusionAreasPlace.indexOf(inSite), 1)
  }
}

// Fill what empty buckets we have from where we stand. True if we hold lava afterwards.
async function scoopHere (ctx) {
  const { bot } = ctx
  for (let tries = 0; tries < 6 && ctx.count('bucket'); tries++) {
    const eye = bot.entity.position.offset(0, 1.62, 0)
    const lava = lavaSources(ctx, 6).find((p) => sees(bot, eye, p))
    if (!lava) break
    const had = ctx.count('lava_bucket')
    await useOn(ctx, 'bucket', lava.offset(0.5, 0.8, 0.5))
    if (!await until(ctx, () => ctx.count('lava_bucket') > had, 1500)) ctx.blacklist.add(`l${lava}`)
  }
  return ctx.count('lava_bucket') > 0
}

async function scoopLava (ctx, lake) {
  const { bot } = ctx
  let why = ''
  for (let tries = 0; tries < 6; tries++) {
    await ctx.checkpoint()
    if (ctx.count('lava_bucket') || await scoopHere(ctx)) return
    const sources = lavaSources(ctx, 32).filter((p) => p.distanceTo(lake) < 16)
    // used up near the edge: any other lava within reach of the portal will do
    let spot = scoopSpots(ctx, sources)[0]
    if (!spot) {
      // the bucket carries it any distance: take whatever other lake is closest
      const me = bot.entity.position
      const other = lavaSources(ctx, 128, 6000).sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
      spot = scoopSpots(ctx, other)[0]
    }
    if (!spot) throw new Error('Cannot reach any more lava')
    ctx.think('Fetching lava')
    try {
      await goto(ctx, new ctx.goals.GoalBlock(spot.feet.x, spot.feet.y, spot.feet.z), { timeout: 15000 })
        .catch(async (err) => {
          rethrowAbort(ctx)(err)
          if (!await inch(ctx, spot.feet, 1)) throw err
        })
      await center(ctx)
      if (!sees(bot, bot.entity.position.offset(0, 1.62, 0), spot.lava)) throw new Error('Cannot see the lava')
      await useOn(ctx, 'bucket', spot.lava.offset(0.5, 0.8, 0.5))
      if (await until(ctx, () => ctx.count('lava_bucket') > 0, 3000)) {
        await scoopHere(ctx)
        return
      }
      why = `bucket stayed empty, lava ${spot.lava} from ${bot.entity.position.floored()}`
      ctx.blacklist.add(`l${spot.lava}`)
    } catch (err) {
      rethrowAbort(ctx)(err)
      why = `${err.message}, spot ${spot.feet} from ${bot.entity.position.floored()}`
      if (!err.message.includes('threat')) ctx.blacklist.add(`s${spot.feet}`)
    }
  }
  throw new Error(`Could not get any lava (${why})`)
}

// onto the step in front of the frame, to the very middle of it
async function toStep (ctx, site) {
  const { bot } = ctx
  const target = site.point(1, 1, 2.5)
  const away = () => Math.hypot(target.x - bot.entity.position.x, target.z - bot.entity.position.z)
  if (away() > 0.6 || Math.abs(bot.entity.position.y - target.y) > 0.1) {
    const c = site.cell(away() > 0.6 && bot.entity.position.distanceTo(site.point(0.5, 1, 2.5)) < bot.entity.position.distanceTo(site.point(1.5, 1, 2.5)) ? 0 : 1, 1, 2)
    // no path does not matter much: the last bit is walked by hand
    await goto(ctx, new ctx.goals.GoalBlock(c.x, c.y, c.z), { timeout: 15000 }).catch(rethrowAbort(ctx))
    if (Math.abs(bot.entity.position.y - target.y) > 0.1 || away() > 1.2) await inch(ctx, c, 0.8)
  }
  bot.setControlState('sneak', true)
  try {
    for (let i = 0; i < 20 && away() > 0.2; i++) {
      await bot.lookAt(target.offset(0, 1.62, 0), true)
      bot.setControlState('forward', true)
      await ctx.sleep(50)
      bot.setControlState('forward', false)
      await ctx.sleep(100)
    }
  } finally {
    bot.setControlState('forward', false)
    bot.setControlState('sneak', false)
  }
  // a bucket emptied from anywhere else puts the lava at our own feet
  if (away() > 0.6 || Math.abs(bot.entity.position.y - target.y) > 0.6) throw new Error(`Cannot stand on the step (me ${bot.entity.position.floored()}, step ${target.floored()})`)
}

// The last few blocks by hand, one step at a time: inside rock or beside lava the pathfinder
// searches until it times out, although the way is only a few blocks of digging.
async function inch (ctx, target, range, seconds = 25) {
  const { bot } = ctx
  const goal = target.offset(0.5, 0, 0.5)
  const deadline = Date.now() + seconds * 1000
  const seen = new Set()
  bot.pathfinder.setGoal(null)
  while (bot.entity.position.distanceTo(goal) > range && Date.now() < deadline) {
    await ctx.checkpoint()
    const here = bot.entity.position.offset(0, 0.3, 0).floored()
    seen.add(`${here}`)
    const steps = HORIZONTAL.flatMap((dir) => [0, 1, -1].map((dy) => planStep(ctx, here, dir, dy)))
      .filter((step) => step && !seen.has(`${step.next}`))
    const cost = (step) => step.next.distanceTo(target) + step.dig.length * 0.2 + (step.build ? 0.5 : 0)
    const step = steps.sort((a, b) => cost(a) - cost(b))[0]
    if (!step) break
    try {
      await takeStep(ctx, step)
    } catch (err) {
      rethrowAbort(ctx)(err)
      seen.add(`${step.next}`)
    }
  }
  return bot.entity.position.distanceTo(goal) <= range
}

async function clearCell (ctx, pos) {
  const { bot } = ctx
  for (let tries = 0; tries < 5 && bot.blockAt(pos).boundingBox === 'block'; tries++) {
    if (pos.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.6, 0)) > 4.5) {
      if (!await inch(ctx, pos, 3.5)) await goto(ctx, new ctx.goals.GoalLookAtBlock(pos, bot.world, { reach: 4 }), { timeout: 15000 }).catch(rethrowAbort(ctx))
    }
    if (!bot.canDigBlock(bot.blockAt(pos)) && !await inch(ctx, pos, 2.5)) await near(ctx, pos, 2, { timeout: 15000 })
    await dig(ctx, bot.blockAt(pos))
    await ctx.sleep(250)
  }
}

async function prepareSite (ctx, site) {
  const { bot } = ctx
  const filling = () => {
    const item = filler(ctx)
    if (!item) throw new Error('No blocks to build with')
    return item.name
  }
  ctx.think('Preparing the portal site')
  // stand in front of the frame first: from there nearly all of the site is within reach
  const front = site.cell(0, 0, 2)
  if (bot.entity.position.distanceTo(front.offset(0.5, 0, 0.5)) > 2.5) await inch(ctx, front, 2)
  const doomed = []
  for (let y = 4; y >= 0; y--) {
    for (let x = -1; x <= 2; x++) {
      for (let z = 2; z >= -1; z--) {
        const wanted = WALL.concat(STEP).some(([a, b, c]) => a === x && b === y && c === z)
        const frame = CAST.some(([a, b]) => z === 0 && a === x && b === y)
        const pos = site.cell(x, y, z)
        // rock behind the frame does no harm: it stays
        if (z !== -1 && !wanted && !(frame && bot.blockAt(pos).name === 'obsidian')) doomed.push(pos)
      }
    }
  }
  for (const x of [0, 1]) if (bot.blockAt(site.cell(x, -1, 0)).name !== 'obsidian') doomed.push(site.cell(x, -1, 0))
  // Nearest first: in solid rock each block dug is what opens the way to the next one.
  const eye = () => bot.entity.position.offset(0, 1.6, 0)
  for (;;) {
    await ctx.checkpoint()
    const left = doomed.filter((p) => bot.blockAt(p).boundingBox === 'block')
      .sort((a, b) => a.offset(0.5, 0.5, 0.5).distanceTo(eye()) - b.offset(0.5, 0.5, 0.5).distanceTo(eye()))
    if (!left.length) break
    await clearCell(ctx, left[0])
  }
  // the floor around the two bottom cells holds the lava in them
  for (let x = -1; x <= 2; x++) {
    for (let z = -1; z <= 2; z++) {
      if (z === 0 && (x === 0 || x === 1)) continue
      if (bot.blockAt(site.cell(x, -1, z)).boundingBox === 'block') continue
      await stepOff(ctx, site.cell(x, -1, z))
      await placeAt(ctx, filling(), site.cell(x, -1, z))
    }
  }
  for (const [x, y, z] of WALL.concat(STEP)) {
    await ctx.checkpoint()
    const pos = site.cell(x, y, z)
    if (bot.blockAt(pos).boundingBox === 'block') continue
    if (bot.entity.position.offset(0, 1.6, 0).distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4.5) await inch(ctx, pos, 3.5)
    await stepOff(ctx, pos)
    await placeAt(ctx, filling(), pos).catch((err) => {
      throw new Error(`${err.message} [cell ${[x, y, z]}, me ${bot.entity.position}, around ${NEIGHBOURS.map((n) => bot.blockAt(pos.plus(n))?.name)}]`)
    })
  }
}

// one frame block: lava from the bucket into the cell, water above it, water back
async function castBlock (ctx, site, x, y) {
  const { bot } = ctx
  const pos = site.cell(x, y, 0)
  const above = site.cell(x, y + 1, 0)
  const name = (p) => bot.blockAt(p).name
  const face = (fy) => site.point(x + 0.5, fy + 0.5, 0)
  if (bot.blockAt(pos).boundingBox === 'block') await clearCell(ctx, pos)
  if (name(pos) !== 'lava') {
    await useOn(ctx, 'lava_bucket', face(y))
    if (!await until(ctx, () => name(pos) === 'lava' || name(pos) === 'obsidian', 3000)) {
      throw new Error(`Lava was not placed (${name(pos)})`)
    }
  }
  for (let tries = 0; tries < 3 && name(pos) === 'lava'; tries++) {
    if (name(above) !== 'water') await useOn(ctx, 'water_bucket', face(y + 1))
    await until(ctx, () => name(pos) !== 'lava', 2500)
  }
  // water never stays: flowing, it would push the bot about and fill the next cell
  await takeWater(ctx, above)
  if (name(pos) !== 'obsidian') throw new Error(`Got ${name(pos)} instead of obsidian`)
}

// Pick our water up again: the source closest to where it was poured.
async function takeWater (ctx, where) {
  const { bot } = ctx
  const source = (b) => b?.name === 'water' && b.metadata === 0
  for (let tries = 0; tries < 4 && !ctx.count('water_bucket'); tries++) {
    // where we poured it, else whatever source is closest: there may be other water about
    const water = where && source(bot.blockAt(where)) ? bot.blockAt(where) : bot.findBlock({ matching: source, maxDistance: 6 })
    // a source just placed may not have arrived here yet
    if (!water) { await ctx.sleep(300); continue }
    await useOn(ctx, 'bucket', water.position.offset(0.5, 0.5, 0.5))
    await until(ctx, () => ctx.count('water_bucket') > 0, 1500)
  }
  if (!ctx.count('water_bucket')) throw new Error('Lost the water bucket')
}

async function raiseWall (ctx, site) {
  for (const [x, y, z] of FULL) {
    const pos = site.cell(x, y, z)
    if (ctx.bot.blockAt(pos).boundingBox === 'block') continue
    await ctx.checkpoint()
    await stepOff(ctx, pos)
    await placeAt(ctx, filler(ctx).name, pos)
  }
}

// The cell that held the water source: lava against the block behind, water from the side.
async function castTop (ctx, site, lake) {
  const { bot } = ctx
  const cell = site.cell(0, 3, 0)
  if (bot.blockAt(cell).name === 'obsidian') return
  await scoopLava(ctx, lake)
  await toStep(ctx, site)
  if (bot.blockAt(cell).name !== 'lava') await useOn(ctx, 'lava_bucket', site.point(0.5, 3.5, -0.01))
  if (!await until(ctx, () => ['lava', 'obsidian'].includes(bot.blockAt(cell).name), 1500)) throw new Error('The lava did not go where it should')
  if (bot.blockAt(cell).name === 'obsidian') return
  await fillWater(ctx)
  await useOn(ctx, 'water_bucket', site.point(-0.01, 3.5, 1.5))
  await until(ctx, () => bot.blockAt(cell).name === 'obsidian', 2000)
  await takeWater(ctx, site.cell(0, 3, 1))
  if (bot.blockAt(cell).name !== 'obsidian') throw new Error('The top block did not set')
}

// The mould speedrunners use: one water source in the top left of the opening runs down through
// it, and every bucket of lava poured into a frame cell is obsidian at once. A low front rim,
// a block at either end and the lid are enough to keep the water off the lake beside us.
const RIM = [[-2, 0, 0], [3, 0, 0], [-1, 0, 1], [0, 0, 1], [1, 0, 1], [2, 0, 1]]
// where a lava bucket is aimed for each cell: the face of a block that is there by then
const AIM = {
  '-1,0': [-1.01, 0.7, 0.5], // the end block beside it
  '2,0': [3.01, 0.7, 0.5],
  '-1,1': [-0.5, 0.99, 0.5], // the top of the obsidian below
  '2,1': [2.5, 0.99, 0.5],
  '-1,2': [-0.5, 1.99, 0.5],
  '2,2': [2.5, 1.99, 0.5],
  '1,3': [1.5, 3.5, -0.01] // the block behind it
}
const WET = [[-1, 0], [2, 0], [-1, 1], [2, 1], [-1, 2], [2, 2], [1, 3]]

async function fastCast (ctx, site, lake, lap) {
  const { bot } = ctx
  const at = ([x, y]) => bot.blockAt(site.cell(x, y, 0)).name
  const face = (x, y) => site.point(x + 0.5, y + 0.5, 0)
  const aim = (x, y) => y >= 0 ? site.point(...AIM[`${x},${y}`]) : face(x, y)
  const build = async (x, y, z) => {
    const pos = site.cell(x, y, z)
    if (bot.blockAt(pos).boundingBox === 'block') return
    await stepOff(ctx, pos)
    await placeAt(ctx, filler(ctx).name, pos)
  }
  const pour = async ([x, y]) => {
    if (at([x, y]) === 'obsidian') return
    await scoopLava(ctx, lake)
    await toStep(ctx, site)
    for (let tries = 0; tries < 2 && ctx.count('lava_bucket'); tries++) {
      // a second look into a hole goes down onto its floor, the first at the wall behind it
      await useOn(ctx, 'lava_bucket', y < 0 && tries ? site.point(x + 0.5, -1, 0.2) : aim(x, y))
      if (await until(ctx, () => at([x, y]) === 'obsidian' || at([x, y]) === 'lava', 1000)) return
    }
  }
  // the two below ground first, while nothing is in the way of seeing into the holes
  const bottom = [[0, -1], [1, -1]]
  if (bottom.some((c) => at(c) !== 'obsidian')) {
    for (const c of bottom) await pour(c)
    // water on a hole without lava would only drain away into it: that one is cast by itself
    for (const [x, y] of bottom) {
      if (at([x, y]) === 'lava' || at([x, y]) === 'obsidian') continue
      await scoopLava(ctx, lake)
      await toStep(ctx, site)
      await castBlock(ctx, site, x, y)
    }
    await toStep(ctx, site)
    if (bottom.some((c) => at(c) === 'lava')) {
      await useOn(ctx, 'water_bucket', face(0, 0))
      await until(ctx, () => bottom.every((c) => at(c) === 'obsidian'), 2000)
      await takeWater(ctx, site.cell(0, 0, 0))
    }
    lap(`bottom blocks ${bottom.map(at).join()}`)
  }
  if (WET.every((c) => at(c) === 'obsidian')) return
  await toStep(ctx, site)
  for (const [x, y, z] of RIM) {
    // beside a lake the end blocks may have nothing under them
    if (bot.blockAt(site.cell(x, -1, z)).boundingBox !== 'block') await build(x, -1, z)
    await build(x, y, z)
  }
  await build(-1, 3, 0)
  await build(-1, 3, 1)
  await fillWater(ctx)
  await toStep(ctx, site)
  await useOn(ctx, 'water_bucket', face(0, 3))
  if (!await until(ctx, () => bot.blockAt(site.cell(0, 3, 0)).name === 'water', 1500)) throw new Error('The water did not go where it should')
  try {
    await build(0, 3, 1)
    // down to the bottom of the opening, five ticks a block
    await ctx.sleep(900)
    lap('rim and water')
    for (const c of WET) {
      await ctx.checkpoint()
      await pour(c)
      lap(`block ${castCount(ctx, site)} ${at(c)}`)
    }
  } finally {
    // the block in front of the water goes first, it hides the source; then the water itself
    await toStep(ctx, site).catch(rethrowAbort(ctx))
    await clearCell(ctx, site.cell(0, 3, 1))
    await takeWater(ctx, site.cell(0, 3, 0))
  }
  await ctx.sleep(600)
}

const castCount = (ctx, site) => CAST.filter(([x, y]) => ctx.bot.blockAt(site.cell(x, y, 0))?.name === 'obsidian').length

// A lake that turns out to be out of reach is no reason to stop: there are others.
async function castPortal (ctx) {
  for (let lakes = 1; ; lakes++) {
    try {
      return await castAtLake(ctx)
    } catch (err) {
      rethrowAbort(ctx)(err)
      if (lakes >= 4 || !err.message.startsWith('Cannot get to the lava lake')) throw err
      ctx.log.warn(err.message)
    }
  }
}

async function castAtLake (ctx) {
  const { bot } = ctx
  let since = Date.now()
  const lap = (phase) => {
    ctx.log.add('info', `Portal timing: ${phase} ${((Date.now() - since) / 1000).toFixed(1)}s`)
    since = Date.now()
  }
  if (ctx.count(['bucket', 'water_bucket', 'lava_bucket']) < 2) throw new Error('A bucket is missing for casting')
  const buckets = () => ctx.count(['bucket', 'water_bucket', 'lava_bucket'])
  while (buckets() < 4 && ctx.count('iron_ingot') >= 6) await craft(ctx, 'bucket')
  await fillWater(ctx)
  if (filler(ctx) === undefined || ctx.count(FILLER) < 32) {
    await cobble(ctx, 40)
  }
  const deadline = Date.now() + 20 * 60000
  let saved = ctx.memory.get('castSite')
  if (saved && new Vec3(...saved.base).distanceTo(bot.entity.position) > 200) saved = null
  let heading = 0
  if (saved && chamber(ctx).near(new Vec3(...saved.base), 16)) {
    ctx.memory.set('castSite', null)
    saved = null
  }
  while (!saved) {
    await ctx.checkpoint()
    if (Date.now() > deadline) throw new Error('Found no lava lake for the portal')
    if (insideChamber(ctx)) await leaveChamber(ctx)
    const found = await findCastSite(ctx)
    if (found) {
      saved = { base: found.site.base, d: found.site.d, lake: [found.lake.x, found.lake.y, found.lake.z] }
      ctx.memory.set('castSite', saved)
      break
    }
    ctx.think('Looking for a lava lake for the portal')
    // lakes are everywhere deep down
    const me = bot.entity.position.floored()
    const [dx, dz] = DIRECTIONS[[0, 2, 1, 3][heading % 4]]
    // never dive for it: under an ocean, walk on along the surface first
    // High up, leave the way down to the pathfinder, and never run: a sprint over a mountain
    // edge is the end.
    const goal = me.y > -40 && me.y < 80 && !bot.entity.isInWater
      ? new ctx.goals.GoalNear(me.x + dx * 24, Math.max(-50, me.y - 16), me.z + dz * 24, 3)
      : new ctx.goals.GoalNearXZ(me.x + dx * 48, me.z + dz * 48, 4)
    const { allowSprinting, maxDropDown } = ctx.movements
    Object.assign(ctx.movements, { allowSprinting: false, maxDropDown: 2 })
    try {
      if (!await tryGoto(ctx, goal, { timeout: 60000 })) heading++
    } finally {
      Object.assign(ctx.movements, { allowSprinting, maxDropDown })
    }
    // the pathfinder went nowhere: stairs of our own, down to where the lakes are
    if (bot.entity.position.distanceTo(me) < 8) {
      const deeper = Math.max(-50, me.y - 24)
      await march(ctx, new Vec3(me.x + dx * 32, deeper, me.z + dz * 32), { y: deeper, level: true, range: 6, timeout: 60000 })
      if (bot.entity.position.distanceTo(me) < 8) heading++
    }
    await ctx.sleep(300)
  }
  lap(`find lake (site ${saved.base}, lake ${saved.lake}, me ${bot.entity.position.floored()})`)
  const site = frameSite(saved.base, saved.d)
  const lake = new Vec3(...saved.lake)
  const giveUp = () => {
    ctx.blacklist.add(`c${new Vec3(...saved.base)}`)
    for (const x of [-3, -2, -1, 0, 1, 2, 3]) {
      for (const y of [-1, 0, 1]) {
        for (const z of [-3, -2, -1, 0, 1, 2, 3]) ctx.blacklist.add(`L${(lake.x >> 3) + x},${(lake.y >> 3) + y},${(lake.z >> 3) + z}`)
      }
    }
    ctx.memory.set('castSite', null)
  }
  try {
    await careful(ctx, site, async () => {
      if (insideChamber(ctx)) await leaveChamber(ctx)
      // Far below us the pathfinder searches for minutes and arrives nowhere: our own stairs
      // go straight there, it only has to do the last stretch.
      if (saved.base[1] < bot.entity.position.y - 8) await march(ctx, site.cell(0, 0, 3), { y: saved.base[1], level: true, range: 6, timeout: 4 * 60000 })
      if (bot.entity.position.distanceTo(site.point(1, 1, 2.5)) > 12) await travel(ctx, site.cell(0, 0, 3), 3, 3)
      // the pathfinder gives up on a long way down through rock: stairs of our own then
      if (bot.entity.position.distanceTo(site.point(1, 1, 2.5)) > 12) {
        await march(ctx, site.cell(0, 0, 3), { y: saved.base[1], level: true, range: 6, timeout: 5 * 60000 })
        await travel(ctx, site.cell(0, 0, 3), 3, 3)
      }
      // deep in a cave that no path leads to: another lake
      if (bot.entity.position.distanceTo(site.point(1, 1, 2.5)) > 24) throw new Error(`Cannot get to the lava lake (at ${bot.entity.position.floored()}, site ${site.cell(0, 0, 3)})`)
      // where the pathfinder finds no way for the last stretch, our own steps do
      const step = site.cell(0, 0, 3)
      if (bot.entity.position.distanceTo(site.point(1, 1, 2.5)) > 4) {
        if (!await inch(ctx, step, 2.5)) await goto(ctx, new ctx.goals.GoalNear(step.x, step.y, step.z, 2), { timeout: 20000 }).catch(rethrowAbort(ctx))
      }
      lap('walk there')
      // a fight or a gulp of air cancels the walk in the middle of the work: just go on
      for (let tries = 0, stuck = 0; ; tries++) {
        try {
          await prepareSite(ctx, site)
          break
        } catch (err) {
          rethrowAbort(ctx)(err)
          ctx.log.warn(`Preparing the portal site: ${err.message}`)
          // no way to the site twice in a row: it will not get better, take another lake
          stuck = err.message.startsWith('No way there') ? stuck + 1 : 0
          if (stuck >= 2 || tries >= 6) {
            saved.fails = 3
            throw new Error(`Cannot get to the lava lake (${err.message})`)
          }
          await ctx.sleep(1000)
          await ctx.checkpoint()
        }
      }
      lap('prepare site')
      try {
        await fastCast(ctx, site, lake, lap)
      } catch (err) {
        rethrowAbort(ctx)(err)
        // what is missing is cast block by block below
        ctx.log.warn(`Portal mould: ${err.message}`)
        // no lava from here at all: another lake instead of minutes of trying
        if (/lava/.test(err.message) && !castCount(ctx, site)) {
          saved.fails = 3
          throw new Error(`Cannot get to the lava lake (${err.message})`)
        }
        if (!ctx.count('water_bucket')) await fillWater(ctx)
      }
      try {
        if (castCount(ctx, site) === 9) await castTop(ctx, site, lake)
      } catch (err) {
        rethrowAbort(ctx)(err)
        ctx.log.warn(`Portal mould: ${err.message}`)
        if (!ctx.count('water_bucket')) await fillWater(ctx)
      }
      // block by block needs the whole wall behind
      if (castCount(ctx, site) < 10) await raiseWall(ctx, site)
      let failures = 0
      while (castCount(ctx, site) < 10) {
        await ctx.checkpoint()
        if (Date.now() > deadline) throw new Error('Timed out casting the portal')
        const [x, y] = CAST.find(([a, b]) => bot.blockAt(site.cell(a, b, 0)).name !== 'obsidian')
        ctx.think(`Casting the portal (${castCount(ctx, site)}/10)`)
        await fillWater(ctx)
        await scoopLava(ctx, lake)
        const fetched = ((Date.now() - since) / 1000).toFixed(1)
        try {
          await toStep(ctx, site)
          await castBlock(ctx, site, x, y)
          failures = 0
          saved.cast = castCount(ctx, site)
          ctx.memory.set('castSite', saved)
          lap(`block ${saved.cast} (lava after ${fetched}s)`)
        } catch (err) {
          rethrowAbort(ctx)(err)
          if (err.message.includes('threat')) continue
          ctx.log.warn(`Portal casting: ${err.message}`)
          if (++failures >= 4) throw err
          // whatever went wrong may have knocked a hole in the mould
          await prepareSite(ctx, site)
          await raiseWall(ctx, site)
        }
      }
      await lightSite(ctx, site)
      lap('light')
    })
  } catch (err) {
    if (!(err instanceof ctx.Abort)) {
      // a site that does not work is not worth a second try, one half built gets three
      saved.fails = (saved.fails || 0) + 1
      ctx.memory.set('castSite', saved)
      if (castCount(ctx, site) < 3 || saved.fails >= 3) giveUp()
    }
    throw err
  }
  ctx.memory.set('castSite', null)
  ctx.memory.set('castFails', 0)
  ctx.memory.set('portalSite', saved.base)
}

async function lightSite (ctx, site) {
  const { bot } = ctx
  for (const [x, y, z] of INNER) await clearCell(ctx, site.cell(x, y, z))
  // no fire in water: let what is still running drain off
  await until(ctx, () => INNER.every(([x, y, z]) => ctx.bot.blockAt(site.cell(x, y, z)).name !== 'water'), 4000)
  for (let tries = 0; tries < 5 && bot.blockAt(site.cell(0, 0, 0)).name !== 'nether_portal'; tries++) {
    await toStep(ctx, site)
    if (!await equip(ctx, 'flint_and_steel')) throw new Error('No flint and steel')
    await bot.lookAt(site.cell(tries % 2, -1, 0).offset(0.5, 1, 0.5), true)
    await bot.activateBlock(bot.blockAt(site.cell(tries % 2, -1, 0)), new Vec3(0, 1, 0))
    await until(ctx, () => bot.blockAt(site.cell(0, 0, 0)).name === 'nether_portal', 2000)
  }
  if (bot.blockAt(site.cell(0, 0, 0)).name !== 'nether_portal') throw new Error('Portal did not light')
}

// A mould that could not be cast to the end (bucket lost) is completed with mined obsidian.
async function finishFrame (ctx) {
  const { bot } = ctx
  const saved = ctx.memory.get('castSite')
  const site = frameSite(saved.base, saved.d)
  await careful(ctx, site, async () => {
    await travel(ctx, site.cell(0, 0, 3), 3, 6)
    if (bot.entity.position.distanceTo(site.point(1, 1, 2.5)) > 12) {
      await march(ctx, site.cell(0, 0, 3), { y: saved.base[1], level: true, range: 6, timeout: 5 * 60000 })
      await travel(ctx, site.cell(0, 0, 3), 3, 3)
    }
    if (bot.entity.position.distanceTo(site.point(1, 1, 2.5)) > 24) throw new Error('Cannot get to my portal frame')
    await prepareSite(ctx, site)
    ctx.think('Finishing the portal frame with obsidian')
    for (const [x, y] of CAST) {
      await ctx.checkpoint()
      const pos = site.cell(x, y, 0)
      if (bot.blockAt(pos).name === 'obsidian') continue
      await clearCell(ctx, pos)
      await toStep(ctx, site)
      await placeAt(ctx, 'obsidian', pos)
      await ctx.sleep(200)
    }
    await lightSite(ctx, site)
  })
  ctx.memory.set('castSite', null)
  ctx.memory.set('castFails', 0)
  ctx.memory.set('portalSite', saved.base)
}

// Casting is preferred; mining obsidian is the way when it will not work out.
async function newPortal (ctx) {
  const cast = ctx.memory.get('castSite')
  const missing = 10 - (cast ? cast.cast || 0 : placedObsidian(ctx))
  if (ctx.count('obsidian') >= missing) {
    if (!cast) return buildPortal(ctx)
    try {
      return await finishFrame(ctx)
    } catch (err) {
      rethrowAbort(ctx)(err)
      cast.fails = (cast.fails || 0) + 1
      const site = frameSite(cast.base, cast.d)
      if (ctx.bot.entity.position.distanceTo(site.point(1, 1, 0)) < 48) cast.cast = castCount(ctx, site)
      ctx.memory.set('castSite', cast.fails >= 4 ? null : cast)
      throw err
    }
  }
  const fails = ctx.memory.get('castFails') || 0
  const buckets = ctx.count(['bucket', 'water_bucket', 'lava_bucket'])
  // a lost bucket is soon replaced when there is iron in the pocket
  if (buckets < 2 && ctx.count('iron_ingot') >= 3 * (2 - buckets)) {
    for (let i = buckets; i < 2; i++) await craft(ctx, 'bucket')
    return newPortal(ctx)
  }
  if (ctx.count('diamond_pickaxe') && (buckets < 2 || fails >= 3)) {
    await obsidian(ctx, missing)
    return newPortal(ctx)
  }
  try {
    await castPortal(ctx)
  } catch (err) {
    rethrowAbort(ctx)(err)
    if (!err.message.includes('threat')) ctx.memory.set('castFails', fails + 1)
    throw err
  }
}

// Walk into a portal block and wait for the dimension change.
async function usePortal (ctx, kind) {
  const { bot, mcData } = ctx
  const from = ctx.dimension()
  const found = bot.findBlocks({ matching: mcData.blocksByName[kind].id, maxDistance: 64, count: 64 })
  if (!found.length) throw new Error('No portal in sight')
  const me = bot.entity.position
  // the lowest blocks of the closest portal can be walked into
  const p = found.sort((a, b) => (a.distanceTo(me) + a.y - me.y) - (b.distanceTo(me) + b.y - me.y))[0]
  ctx.think('Going through the portal')
  const inside = () => [0, 1].some((dy) => bot.blockAt(bot.entity.position.offset(0, dy, 0))?.name === kind)
  const gone = () => ctx.dimension() !== from
  for (let tries = 0; tries < 4 && !gone(); tries++) {
    await goto(ctx, new ctx.goals.GoalNear(p.x, p.y, p.z, tries < 2 ? 1 : 2), { timeout: 60000, interruptible: false }).catch(rethrowAbort(ctx))
    bot.pathfinder.setGoal(null)
    // the last step by hand: the pathfinder often stops in front of the portal
    for (let i = 0; i < 30 && !inside() && !gone(); i++) {
      await bot.lookAt(p.offset(0.5, 1.2, 0.5), true)
      bot.setControlState('forward', true)
      bot.setControlState('jump', p.y > bot.entity.position.y + 0.6)
      await ctx.sleep(100)
    }
    // on into the middle of the block, then hold still: the portal takes four seconds
    await ctx.sleep(100)
    bot.clearControlStates()
    for (let i = 0; i < 24 && inside() && !gone(); i++) await ctx.sleep(500)
    // a portal only works again for someone who has left it
    if (!gone() && inside()) {
      bot.setControlState('back', true)
      await ctx.sleep(800)
      bot.setControlState('back', false)
    }
  }
  if (!gone()) throw new Error('The portal did not take me')
  await ctx.sleep(3000)
}

// A long way in several attempts: a fight or a dead end must not give the whole trip up.
async function travel (ctx, pos, range, attempts = 8) {
  if (ctx.dimension() === 'nether' && ctx.bot.entity.position.distanceTo(pos) > 24) {
    // cross country at fortress height, climb or descend only near the end
    const flat = flatTo(ctx.bot.entity.position, pos)
    if (flat > 64) await march(ctx, pos, { y: 70, range: 48, timeout: 10 * 60000 })
    await march(ctx, pos, { y: pos.y, level: true, range: 12, timeout: 5 * 60000 })
  }
  let still = 0
  for (let i = 0; i < attempts && ctx.bot.entity.position.distanceTo(pos) > range + 1; i++) {
    await ctx.checkpoint()
    const from = ctx.bot.entity.position.clone()
    await tryGoto(ctx, new ctx.goals.GoalNear(pos.x, pos.y, pos.z, range), { timeout: 120000 })
    // not a step twice in a row: the caller has to try something else
    still = ctx.bot.entity.position.distanceTo(from) < 2 ? still + 1 : 0
    if (still >= 2) break
  }
}

// The checklist before going through the portal. Whatever is missing is fetched; what cannot be
// had right now is named in the log instead of holding up the journey for ever. Food is the
// exception: without enough of it there is no journey.
async function pack (ctx) {
  const { bot } = ctx
  const attempt = async (what, fn) => {
    await ctx.checkpoint()
    ctx.think(`Packing for the Nether: ${what}`)
    try {
      await fn()
    } catch (err) {
      rethrowAbort(ctx)(err)
      ctx.log.warn(`Packing ${what}: ${err.message}`)
    }
  }
  if (!ctx.has('shield') || !ctx.has('flint_and_steel')) await attempt('shield, flint and steel', () => iron(ctx))
  if (ctx.count(/_pickaxe$/) < 2) {
    await attempt('a second pickaxe', async () => {
      await cobble(ctx, 3)
      await craft(ctx, 'stone_pickaxe')
      await packUpTable(ctx)
    })
  }
  if (!ctx.has('golden_boots')) await attempt('gold boots', () => goldBoots(ctx))
  if (!ctx.memory.get('spawnBed') && !ctx.item(bed.BED)) {
    await attempt('a bed', async () => {
      await bed.woolHunt(ctx)
      await bed.craftBed(ctx)
    })
  }
  if (ctx.count(FILLER) < BLOCKS) await attempt('blocks', () => cobble(ctx, ctx.count(['cobblestone', 'cobbled_deepslate']) + BLOCKS - ctx.count(FILLER)))
  for (let tries = 0; tries < 3 && foodCount(ctx) < COOKED_FOOD; tries++) await attempt('cooked food', () => food(ctx, COOKED_FOOD))
  if (bot.inventory.emptySlotCount() < FREE_SLOTS) await attempt('room in the inventory', () => tossJunk(ctx))
  const missing = [
    !ctx.has('golden_boots') && 'gold boots',
    !ctx.has('shield') && 'shield',
    ctx.count(/_pickaxe$/) < 2 && 'two pickaxes',
    ctx.count(FILLER) < BLOCKS && `blocks (${ctx.count(FILLER)}/${BLOCKS})`,
    !ctx.has('flint_and_steel') && 'flint and steel',
    bot.inventory.emptySlotCount() < FREE_SLOTS && 'free inventory space',
    !ctx.memory.get('spawnBed') && !ctx.item(bed.BED) && 'a bed'
  ].filter(Boolean)
  if (missing.length) ctx.log.warn(`Going to the Nether without: ${missing.join(', ')}`)
  else ctx.log.add('info', 'Nether checklist complete')
  if (foodCount(ctx) < COOKED_FOOD) throw new Error(`Not enough cooked food for the Nether (${foodCount(ctx)}/${COOKED_FOOD})`)
}

const lavaBeside = (ctx, p, range) => {
  for (let dx = -range; dx <= range; dx++) {
    for (let dz = -range; dz <= range; dz++) {
      if ([-1, 0].some((dy) => ctx.bot.blockAt(p.offset(dx, dy, dz))?.name === 'lava')) return true
    }
  }
  return false
}

// A bed beside the portal: after a death the bot starts again right here. Overworld only, a bed
// explodes anywhere else.
async function bedByPortal (ctx) {
  const { bot, mcData } = ctx
  if (ctx.dimension() !== 'overworld' || !ctx.item(bed.BED)) return
  const portal = bot.findBlock({ matching: mcData.blocksByName.nether_portal.id, maxDistance: 32 })
  if (!portal) return
  const p = portal.position
  const home = ctx.memory.get('spawnBed')
  if (home && new Vec3(...home).distanceTo(p) < 48) return
  // firm ground a few steps off, at the height of the portal: never just "away from it", which
  // can lead over an edge
  const spots = []
  for (let dx = -6; dx <= 6; dx++) {
    for (let dz = -6; dz <= 6; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        const feet = p.offset(dx, dy, dz)
        const flat = Math.hypot(dx, dz)
        // and well away from the lake: the way there and back must not lead past lava
        if (flat >= 3 && flat <= 6 && canStand(bot, feet) && !lavaBeside(ctx, feet, 2)) spots.push(feet)
      }
    }
  }
  spots.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
  try {
    let done = false
    for (const spot of spots.filter((s, i) => i % 5 === 0).slice(0, 3)) {
      await tryGoto(ctx, new ctx.goals.GoalBlock(spot.x, spot.y, spot.z), { timeout: 15000 })
      if (done = await bed.makeHome(ctx, 'next to the Nether portal')) break
    }
    if (!done) ctx.log.warn('No room for the bed next to the portal')
  } catch (err) {
    rethrowAbort(ctx)(err)
    ctx.log.warn(`Bed next to the portal: ${err.message}`)
  }
}

async function toNether (ctx) {
  if (ctx.dimension() === 'nether') return
  if (ctx.dimension() !== 'overworld') throw new Error('Not in the Overworld')
  const { bot, mcData } = ctx
  await pack(ctx)
  const known = ctx.memory.get('portalSite')
  if (known) {
    const site = new Vec3(...known)
    const far = Math.round(bot.entity.position.distanceTo(site))
    // walking (and tunnelling) back thousands of blocks takes longer than a new portal here
    if (far > 500) ctx.memory.set('portalSite', null)
    else {
      ctx.think(`Going to the Nether portal (${far} blocks)`)
      await travel(ctx, site, 6, 5)
      if (bot.entity.position.distanceTo(site) > 32) await march(ctx, site, { y: site.y, level: true, range: 12, timeout: 3 * 60000 })
      if (bot.entity.position.distanceTo(site) > 32) ctx.memory.set('portalSite', null)
    }
  }
  if (!bot.findBlock({ matching: mcData.blocksByName.nether_portal.id, maxDistance: 32 })) {
    // obsidian already in the pocket is simply stacked, otherwise it is cast from a lava lake
    await newPortal(ctx)
  }
  await bedByPortal(ctx)
  await usePortal(ctx, 'nether_portal')
  const here = bot.entity.position.floored()
  ctx.memory.set('netherPortal', [here.x, here.y, here.z])
}

async function toOverworld (ctx) {
  if (ctx.dimension() === 'overworld') return
  const p = ctx.memory.get('netherPortal')
  if (p) await travel(ctx, new Vec3(...p), 3)
  await usePortal(ctx, 'nether_portal')
}

// The pathfinder needs seconds per path in the Nether and gets nowhere across lava and caverns.
// Long ways are therefore walked one block at a time: straight towards the goal, through the
// netherrack or over a floor of our own, never next to lava that digging would let in.
const AROUND = [...HORIZONTAL, UP, new Vec3(0, -1, 0)]

function planStep (ctx, here, dir, dy, floorY) {
  const { bot } = ctx
  const next = here.plus(dir).offset(0, dy, 0)
  if (dy < 0 && next.y < floorY) return null
  const cells = [next.offset(0, 1, 0), next]
  if (dy > 0) cells.push(here.offset(0, 2, 0))
  if (dy < 0) cells.push(next.offset(0, 2, 0))
  const dig = []
  for (const cell of cells) {
    const block = bot.blockAt(cell)
    if (!block || /lava|water|fire|bedrock|spawner|vault|chest|portal/.test(block.name)) return null
    if (block.boundingBox !== 'block') continue
    // opening this would let the lava in
    if (AROUND.some((n) => /lava|water/.test(bot.blockAt(cell.plus(n))?.name))) return null
    // nor under gravel: it comes down on our head
    if (/^(gravel|sand|red_sand)$/.test(bot.blockAt(cell.offset(0, 1, 0))?.name)) return null
    dig.push(cell)
  }
  if (HORIZONTAL.some((n) => bot.blockAt(next.plus(n))?.name === 'lava')) return null
  const floor = bot.blockAt(next.offset(0, -1, 0))
  if (!floor) return null
  const build = floor.boundingBox !== 'block'
  // A floor can only be laid level, against the one we stand on. A step up can be built where
  // there is something under it.
  const against = dy === 0 ? solid(ctx, here.offset(0, -1, 0)) : dy > 0 && solid(ctx, next.offset(0, -2, 0))
  if (build && (!against || !filler(ctx))) return null
  return { next, dig, build, dir, dy }
}

async function takeStep (ctx, step) {
  const { bot } = ctx
  for (const cell of step.dig) {
    // gravel comes down after what was dug
    for (let i = 0; i < 8 && bot.blockAt(cell).boundingBox === 'block'; i++) {
      await dig(ctx, bot.blockAt(cell))
      await ctx.sleep(50)
    }
  }
  const floor = step.next.offset(0, -1, 0)
  if (step.build && !solid(ctx, floor)) {
    bot.setControlState('sneak', true)
    await placeAt(ctx, filler(ctx).name, floor)
    await ctx.sleep(100)
    if (!solid(ctx, floor)) throw new Error('Floor was not built')
  }
  // a fireball throws us off a bare bridge: give it a railing while there is something that shoots
  if (step.build && Object.values(bot.entities).some((e) => (e.name === 'blaze' || e.name === 'ghast') &&
    e.position.distanceTo(bot.entity.position) < 48)) {
    for (const side of [new Vec3(step.dir.z, 0, step.dir.x), new Vec3(-step.dir.z, 0, -step.dir.x)]) {
      if (ctx.count(FILLER) < 8) break
      try {
        await plug(ctx, floor.plus(side))
        await plug(ctx, step.next.plus(side))
      } catch (err) {
        rethrowAbort(ctx)(err)
      }
    }
  }
  const mid = step.next.offset(0.5, 0, 0.5)
  // sneaking keeps us from walking over an edge, which is wanted on the way down
  const drop = HORIZONTAL.some((side) => !solid(ctx, floor.plus(side)) && !solid(ctx, floor.plus(side).offset(0, -1, 0)))
  // never upright on a bridge of our own
  const careful = (step.build && step.dy >= 0) || (step.dy === 0 && drop) || bot.blockAt(floor).name === 'magma_block'
  let there = false
  try {
    for (let i = 0; i < 40 && !there; i++) {
      if (ctx.emergency) throw new Error('Emergency')
      await brace(ctx)
      const me = bot.entity.position
      there = Math.hypot(mid.x - me.x, mid.z - me.z) < 0.45 && Math.abs(me.y - mid.y) < 0.6 && bot.entity.onGround
      if (there) break
      await bot.lookAt(new Vec3(mid.x, me.y + 1.6, mid.z), true)
      bot.setControlState('sneak', careful)
      // going down, the edge behind still holds us until we are fully over the new cell
      bot.setControlState('forward', Math.hypot(mid.x - me.x, mid.z - me.z) > 0.15 || (step.dy < 0 && me.y > mid.y + 0.5))
      bot.setControlState('jump', step.dy > 0 && me.y < mid.y - 0.1)
      await ctx.sleep(50)
    }
  } finally {
    bot.setControlState('forward', false)
    bot.setControlState('jump', false)
    bot.setControlState('sneak', false)
  }
  if (!there) throw new Error(`Step failed ${step.next} at ${bot.entity.position} on ${bot.entity.onGround} vel ${bot.entity.velocity}`)
}

const flatTo = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

// A ghast's fireball knocks us off whatever we stand on. Crouched behind the shield and facing it,
// nothing happens; a blow at the right moment even sends it back.
async function brace (ctx) {
  const { bot } = ctx
  const incoming = () => Object.values(bot.entities).find((e) => e.name === 'fireball' &&
    e.position.distanceTo(bot.entity.position) < 32)
  if (!incoming()) return
  bot.setControlState('forward', false)
  bot.setControlState('jump', false)
  bot.setControlState('sneak', true)
  try {
    for (let i = 0; i < 40 && incoming(); i++) {
      const ball = incoming()
      // a blow sends it the way we look: at the ghast
      const ghast = bot.nearestEntity((e) => e.name === 'ghast')
      await bot.lookAt(ghast ? ghast.position.offset(0, 2, 0) : ball.position, true)
      if (ball.position.distanceTo(bot.entity.position.offset(0, 1.6, 0)) < 4) {
        shield(ctx, false)
        bot.attack(ball)
      } else shield(ctx, true)
      await ctx.sleep(50)
    }
  } finally {
    shield(ctx, false)
    bot.setControlState('sneak', false)
  }
}

// Building material from arm's length, without a step: wandering off after it from a bridge or a
// fortress walkway ends in a fall. Drops this close are picked up by themselves.
async function gather (ctx, here) {
  const { bot, mcData } = ctx
  const eye = bot.entity.position.offset(0, 1.6, 0)
  const found = bot.findBlocks({ matching: mcData.blocksByName.netherrack.id, maxDistance: 3, count: 40 })
    .filter((p) => !(p.x === here.x && p.z === here.z) && p.y >= here.y && p.offset(0.5, 0.5, 0.5).distanceTo(eye) < 4 &&
      !AROUND.some((n) => bot.blockAt(p.plus(n))?.name === 'lava'))
    .sort((a, b) => a.distanceTo(here) - b.distanceTo(here))
  for (const p of found.slice(0, 8)) {
    await dig(ctx, bot.blockAt(p)).catch(rethrowAbort(ctx))
  }
}

// Returns true once within `range` of the target or `done()` says so, false when it gets nowhere.
// The range is measured on the map; with `level` the height has to be reached too.
// in the Nether never under the lava sea
async function march (ctx, target, { y = 70, range = 4, done, level, floor = ctx.dimension() === 'nether' ? FLOOR : -64, timeout = 5 * 60000, think } = {}) {
  const { bot } = ctx
  const deadline = Date.now() + timeout
  const visits = new Map()
  const bad = new Set()
  let last = null
  let best = Infinity
  let bestAt = Date.now()
  let looked = 0
  // Fighting those who shoot from a bridge ends in the lava: walk on, they do little harm
  // through armour.
  const ignored = ['blaze', 'skeleton'].filter((name) => HOSTILE.delete(name))
  try {
    while (Date.now() < deadline) {
      await ctx.checkpoint()
      const me = bot.entity.position
      const flat = flatTo(me, target)
      const climb = level ? Math.abs(me.y - y) : 0
      if (flat <= range && climb <= 6) return true
      const far = flat + climb
      // right above or below it, the height counts for more than the map
      const slope = level && climb > flat ? 1.5 : 0.4
      if (done && Date.now() - looked > 3000) {
        looked = Date.now()
        if (done()) return true
      }
      if (far < best - 4) {
        best = far
        bestAt = Date.now()
      } else if (Date.now() - bestAt > 60000) return false
      if (think) ctx.think(think)
      bot.pathfinder.setGoal(null)
      const here = me.offset(0, 0.3, 0).floored()
      await brace(ctx)
      // walking on only helps while there is health left for the way
      if (bot.health < 12 && nearestBlaze(ctx, 32)) {
        await shelter(ctx, here)
        bestAt = Date.now()
        continue
      }
      if (ctx.count(FILLER) < 8) await gather(ctx, here)
      visits.set(`${here}`, (visits.get(`${here}`) || 0) + 1)
      const steps = []
      for (const dir of HORIZONTAL) {
        for (const dy of [0, 1, -1]) {
          const step = planStep(ctx, here, dir, dy, floor)
          if (!step || bad.has(`${step.next}`)) continue
          step.cost = flatTo(step.next.offset(0.5, 0, 0.5), target) + Math.abs(step.next.y - y) * slope +
            (visits.get(`${step.next}`) || 0) * 5 + step.dig.length * 0.3 + (step.build ? 0.6 : 0) +
            (last && dir.plus(last).norm() === 0 ? 1.5 : 0)
          steps.push(step)
        }
      }
      steps.sort((a, b) => a.cost - b.cost)
      const step = steps[0]
      try {
        // boxed in by lava, or in mid-air: let the pathfinder find a way off this spot
        if (!step) {
          bad.clear()
          await tryGoto(ctx, new ctx.goals.GoalNearXZ(me.x + Math.random() * 16 - 8, me.z + Math.random() * 16 - 8, 2), { timeout: 15000 })
          continue
        }
        await takeStep(ctx, step)
        last = step.dir
      } catch (err) {
        rethrowAbort(ctx)(err)
        if (step && !ctx.emergency && !err.message.includes('threat')) bad.add(`${step.next}`)
        await ctx.sleep(200)
      }
    }
    return false
  } finally {
    for (const name of ignored) HOSTILE.add(name)
  }
}

// Corners of a square spiral around the start. Fortresses are a few hundred blocks apart, so a
// straight line can pass them all; this leaves no gap wider than what we can see.
const SPACING = 160
function spiralCorner ([x, z], leg) {
  for (let i = 0; i <= leg; i++) {
    const length = (Math.floor(i / 2) + 1) * SPACING
    const [dx, dz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][i % 4]
    x += dx * length
    z += dz * length
  }
  return [x, z]
}

// The server says where the nearest fortress is (the bot needs the right to use /locate).
// Returns [x, z], or null where the command is not allowed or nothing is found.
async function locateFortress (ctx) {
  const { bot } = ctx
  let found = null
  let refused = false
  const read = (message) => {
    const text = message.toString()
    const at = /fortress.*\[(-?\d+), *(?:~|-?\d+), *(-?\d+)\]/.exec(text)
    if (at) found = [Number(at[1]), Number(at[2])]
    else if (/unknown or incomplete command|could not find|do not have permission/i.test(text)) refused = true
  }
  bot.on('message', read)
  try {
    bot.chat('/locate structure minecraft:fortress')
    for (let i = 0; i < 150 && !found && !refused; i++) await ctx.sleep(200)
  } finally {
    bot.removeListener('message', read)
  }
  if (!found) ctx.log.warn(refused ? 'Not allowed to locate the fortress, searching for it' : 'No answer to /locate, searching for the fortress')
  return found
}

async function findFortress (ctx) {
  const { bot, mcData } = ctx
  const find = (maxDistance = 128) => bot.findBlock({ matching: mcData.blocksByName.nether_bricks.id, maxDistance })
  const saved = ctx.memory.get('fortress')
  if (saved && !find()) await roamTo(ctx, new Vec3(...saved), () => !!find(48))
  const deadline = Date.now() + 30 * 60000
  let located = find() ? null : ctx.memory.get('fortressAt') || await locateFortress(ctx)
  while (!find()) {
    await ctx.checkpoint()
    if (Date.now() > deadline) throw new Error('Found no fortress')
    if (located) {
      ctx.memory.set('fortressAt', located)
      const goal = new Vec3(located[0], 0, located[1])
      ctx.think(`Heading to the fortress at x=${located[0]}, z=${located[1]}`)
      // arrived and nothing to see: the answer was no good here, search the usual way
      if (await roamTo(ctx, goal, () => !!find(48), 5 * 60000) && !find()) {
        ctx.memory.set('fortressAt', null)
        located = null
      }
      continue
    }
    const search = ctx.memory.get('fortressSearch') ||
      { origin: [Math.round(bot.entity.position.x), Math.round(bot.entity.position.z)], leg: 0 }
    const [x, z] = spiralCorner(search.origin, search.leg)
    // there, or lava and cliffs in the way: on to the next corner
    await march(ctx, new Vec3(x, 0, z), { range: 24, done: () => !!find(), think: 'Looking for a nether fortress' })
    if (!find()) ctx.memory.set('fortressSearch', { origin: search.origin, leg: ++search.leg })
  }
  const p = find().position
  ctx.memory.set('fortress', [p.x, p.y, p.z])
  // up to it: on foot as far as that goes, the last stretch is for the pathfinder
  if (bot.entity.position.distanceTo(p) > 48) await roamTo(ctx, p, () => bot.entity.position.distanceTo(p) <= 32)
  if (bot.entity.position.distanceTo(p) > 24) await march(ctx, p, { y: p.y + 1, range: 12, think: 'Heading to the fortress' })
  return p
}

// Sending it again while the shield is already up changes nothing. bot.shieldUp is what combat.js
// goes by: left out of step, it takes the shield for down and leaves it up.
function shield (ctx, up) {
  const { bot } = ctx
  if (up && bot.inventory.slots[45]?.name === 'shield') {
    bot.activateItem(true)
    bot.shieldUp = true
  } else if (!up) {
    bot.deactivateItem()
    bot.shieldUp = false
  }
}

const blazes = (ctx, range) => Object.values(ctx.bot.entities)
  .filter((e) => e.name === 'blaze' && e.position.distanceTo(ctx.bot.entity.position) < range)

const solid = (ctx, p) => ctx.bot.blockAt(p)?.boundingBox === 'block'
const filler = (ctx) => ctx.item(FILLER)

async function plug (ctx, cell) {
  if (solid(ctx, cell) || !filler(ctx)) return
  await placeAt(ctx, filler(ctx).name, cell).catch(rethrowAbort(ctx))
}

// Two blocks down with a lid: a few seconds, and no fireball reaches us.
async function digIn (ctx) {
  const { bot } = ctx
  await center(ctx)
  const top = bot.entity.position.floored()
  const hole = [top.offset(0, -1, 0), top.offset(0, -2, 0)]
  const safe = solid(ctx, top.offset(0, -3, 0)) && hole.every((p) => solid(ctx, p) && bot.canDigBlock(bot.blockAt(p)) &&
    NEIGHBOURS.every((n) => bot.blockAt(p.plus(n))?.name !== 'lava'))
  if (!safe) return false
  for (const p of hole) {
    await dig(ctx, bot.blockAt(p))
    for (let i = 0; i < 20 && bot.entity.position.y > p.y + 0.1; i++) await ctx.sleep(50)
  }
  for (const p of hole) for (const side of HORIZONTAL) await plug(ctx, p.plus(side))
  // the lid needs something to hang on
  if (!HORIZONTAL.some((side) => solid(ctx, top.plus(side)))) await plug(ctx, top.plus(HORIZONTAL[0]))
  await plug(ctx, top)
  return true
}

// A blaze burns while it charges and shoots (three fireballs), then it pauses.
const charging = (blaze) => ((blaze.metadata?.[16] || 0) & 1) === 1
const fireball = (ctx) => Object.values(ctx.bot.entities)
  .some((e) => e.name === 'small_fireball' && e.position.distanceTo(ctx.bot.entity.position) < 8)
const exposed = (ctx) => blazes(ctx, 24).some((blaze) => visible(ctx.bot, blaze))

const nearestBlaze = (ctx, range) => blazes(ctx, range)
  .sort((a, b) => a.position.distanceTo(ctx.bot.entity.position) - b.position.distanceTo(ctx.bot.entity.position))[0]

// Shield towards whoever can shoot at us, also those we cannot reach.
async function guard (ctx) {
  const blaze = nearestBlaze(ctx, 32)
  if (blaze) await ctx.bot.lookAt(blaze.position.offset(0, 1, 0), true)
  shield(ctx, !!blaze)
}

// A wall on every side and a lid, built where we stand: no fireball gets in there. The side
// they come from is closed first.
async function boxIn (ctx) {
  const { bot } = ctx
  if (!bot.entity.onGround || bot.entity.isInLava || ctx.count(FILLER) < 12) return false
  await center(ctx)
  const here = bot.entity.position.offset(0, 0.2, 0).floored()
  const blaze = nearestBlaze(ctx, 32)
  const towards = blaze ? blaze.position.minus(bot.entity.position) : new Vec3(0, 0, 0)
  const sides = [...HORIZONTAL].sort((a, b) => towards.dot(b) - towards.dot(a))
  const walls = sides.flatMap((side) => [here.plus(side), here.plus(side).plus(UP)])
  for (const side of sides) {
    const cell = here.plus(side)
    if (!solid(ctx, cell) && !solid(ctx, cell.offset(0, -1, 0))) await plug(ctx, cell.offset(0, -1, 0))
    await plug(ctx, cell)
    await plug(ctx, cell.plus(UP))
    // building lowers the shield: up again between the walls, facing whoever shoots
    await guard(ctx)
  }
  const lid = here.offset(0, 2, 0)
  if (!solid(ctx, lid)) {
    await plug(ctx, here.plus(sides[0]).offset(0, 2, 0))
    await plug(ctx, lid)
  }
  return [...walls, lid].every((p) => solid(ctx, p))
}

// Get out of the line of fire, eat and heal: walled in where we stand, or else dug in, or back
// to the last quiet spot.
async function shelter (ctx, quiet) {
  const { bot } = ctx
  const fight = async () => {
    for (let foe = atThroat(bot); foe && weapon(ctx); foe = atThroat(bot)) {
      await ctx.checkpoint()
      await duel(ctx, foe, { lastHit: 0 })
    }
  }
  await fight()
  if (bot.health >= 18) return
  ctx.think('Hurt, taking cover')
  bot.pathfinder.setGoal(null)
  shield(ctx, false)
  await ctx.sleep(150) // the pathfinder stops any digging when it lets go
  let covered = false
  // digging down must never take the spawner with it, it is where the rods come from
  const feet = bot.entity.position.floored()
  const overSpawner = [1, 2, 3, 4].some((n) => bot.blockAt(feet.offset(0, -n, 0))?.name === 'spawner')
  for (const cover of overSpawner ? [boxIn] : [boxIn, digIn]) {
    try {
      covered = await cover(ctx)
    } catch (err) {
      rethrowAbort(ctx)(err)
      ctx.log.warn(`Cover: ${err.message}`)
    }
    if (covered) break
  }
  if (!covered) {
    await tryGoto(ctx, new ctx.goals.GoalNear(quiet.x, quiet.y, quiet.z, 1), { timeout: 30000, interruptible: false })
    // still in the line of fire: two blocks of wall on that side
    const blaze = nearestBlaze(ctx, 16)
    if (blaze) {
      const here = bot.entity.position.floored()
      const towards = blaze.position.minus(bot.entity.position)
      const side = Math.abs(towards.x) > Math.abs(towards.z)
        ? new Vec3(Math.sign(towards.x), 0, 0)
        : new Vec3(0, 0, Math.sign(towards.z) || 1)
      await plug(ctx, here.plus(side))
      await plug(ctx, here.plus(side).plus(UP))
    }
  }
  // health only comes back slowly: stay until it is nearly full
  for (let i = 0; i < 90 && (bot.health < 18 || (bot.food <= 14 && foodCount(ctx))); i++) {
    shield(ctx, false) // no eating with the shield up
    await fight() // one that got in under the cover
    await ctx.checkpoint() // eats
    if (!covered) await guard(ctx)
    await ctx.sleep(1000)
  }
  shield(ctx, false)
}

// Three fireballs come at the end of the three seconds a blaze burns: before that there is
// nothing to block, and afterwards it pauses.
const CHARGE_SAFE = 2400
function burning (ctx, blaze) {
  const since = ctx.charging || (ctx.charging = new Map())
  if (!charging(blaze)) return since.delete(blaze.id) && 0
  if (!since.has(blaze.id)) since.set(blaze.id, Date.now())
  return Date.now() - since.get(blaze.id)
}

// from the eye to the nearest point of the blaze's body
function reachTo (bot, blaze) {
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
  const p = blaze.position
  return eye.distanceTo(new Vec3(clamp(eye.x, p.x - 0.3, p.x + 0.3), clamp(eye.y, p.y, p.y + 1.8), clamp(eye.z, p.z - 0.3, p.z + 0.3)))
}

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

// Straight at them: shield up whenever a volley is due, otherwise the closest one gets hit until
// it is dead, falling onto it for critical hits (which also never sweep the piglins around).
// Returns when rods are complete, health is short, or nothing has shown itself for a while.
async function assault (ctx, anchor, enough, eatNow) {
  const { bot } = ctx
  let target = null
  let since2 = 0 // when we turned to it
  let lastHit = 0
  let seen = Date.now()
  let checked = Date.now()
  let apple = 0
  const stop = () => {
    for (const c of ['forward', 'jump', 'sneak']) bot.setControlState(c, false)
  }
  bot.pathfinder.setGoal(null)
  const sword = weapon(ctx)
  // with the cage up only what is inside counts, and no path leads through its walls
  const spawnerAt = anchor.floored()
  const caged = isCaged(ctx, spawnerAt)
  const reachable = (p) => !caged || inCage(p, anchor)
  const { canDig } = ctx.movements
  if (caged) ctx.movements.canDig = false
  let doused = 0
  let killed = 0
  const since = Date.now()
  const died = (e) => { if (e.name === 'blaze' && e.position.distanceTo(anchor) < 14) killed++ }
  bot.on('entityDead', died)
  try {
    while (!enough()) {
      if (ctx.aborted) throw new ctx.Abort(ctx.aborted)
      const me = bot.entity.position
      const around = blazes(ctx, 16).filter((e) => visible(bot, e))
      const volley = around.some((e) => burning(ctx, e) > CHARGE_SAFE) || fireball(ctx)
      if (around.length) seen = Date.now()
      else if (Date.now() - seen > 2000) {
        // behind a wall or under the floor: go to them, a spawner makes no new ones while these sit there
        const hidden = blazes(ctx, 24).filter((e) => reachable(e.position) && e.position.distanceTo(anchor) < 9 && Math.abs(e.position.y - anchor.y) < 7 && !ctx.blacklist.has(e.id))
          .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0]
        if (!hidden) return
        stop()
        shield(ctx, true)
        const p = hidden.position
        const from = me.clone()
        const digging = ctx.movements.canDig
        ctx.movements.canDig = false
        try {
          await tryGoto(ctx, new ctx.goals.GoalNear(p.x, anchor.y, p.z, 2), { timeout: 4000 })
        } finally {
          ctx.movements.canDig = digging
        }
        bot.pathfinder.setGoal(null)
        if (bot.entities[hidden.id] && bot.entity.position.distanceTo(from) < 1.5 && !visible(bot, hidden)) {
          ctx.blacklist.add(hidden.id)
          setTimeout(() => ctx.blacklist.delete(hidden.id), 30000)
        }
        seen = Date.now()
        continue
      }
      if (bot.health < 8 && !ctx.item('golden_apple')) return
      // (no quiet moment comes with several at once: then early, and whatever is flying)
      if (ctx.item('golden_apple') && Date.now() - apple > 20000 && (around.length >= 4 || (bot.health < 12 && (!volley || bot.health < 10)))) {
        apple = Date.now()
        stop()
        shield(ctx, false)
        await eatNow('golden_apple')
        continue
      }
      if (bot.health < 6) return
      // healing needs a full stomach, and there is no time for it while being shot at
      if (bot.food < 18 && !volley && !around.some((e) => e.position.distanceTo(me) < 7) && ctx.item('cooked_beef')) {
        stop()
        shield(ctx, false)
        await eatNow('cooked_beef')
        continue
      }
      // strayed from the spawner (a chase, a skeleton): back first, out here we only get shot at
      if (me.distanceTo(anchor) > 7) {
        stop()
        shield(ctx, true)
        await tryGoto(ctx, new ctx.goals.GoalNear(anchor.x, anchor.y, anchor.z, 3), { timeout: 6000 })
        bot.pathfinder.setGoal(null)
        seen = Date.now()
        continue
      }
      // the other reflexes (skeletons, something in the inventory) between the volleys only
      if (!volley && Date.now() - checked > 4000) {
        checked = Date.now()
        stop()
        await ctx.checkpoint()
        continue
      }
      // fire goes out when no ball is on its way and there is nothing to hit this moment
      if (!volley && Date.now() - doused > 500 && !around.some((e) => reachTo(bot, e) < 3)) {
        doused = Date.now()
        stop()
        if (await douse(ctx)) continue
      }
      // stay with the one already hurt while it is about
      const current = target !== null && bot.entities[target]
      const near = (e) => reachTo(bot, e) + (e.id === target ? -2 : 0)
      const blaze = around.filter((e) => (!ctx.blacklist.has(e.id) && reachable(e.position)) || reachTo(bot, e) < 3).sort((a, b) => near(a) - near(b))[0] || (current && current.position.distanceTo(me) < 6 ? current : null)
      const lying = bot.nearestEntity((e) => e.name === 'item' && e.getDroppedItem?.()?.name === 'blaze_rod' &&
        e.position.distanceTo(anchor) < 8 && Math.abs(e.position.y - me.y) < 3)
      // a rod on the floor is worth more than another blaze that is not at our throat
      if (lying && !volley && (!blaze || reachTo(bot, blaze) > 3) && footing(ctx, lying.position)) {
        await bot.lookAt(lying.position.offset(0, 1.2, 0), true)
        shield(ctx, true)
        bot.setControlState('forward', true)
        bot.setControlState('jump', footing(ctx, lying.position).jump)
        await ctx.sleep(50)
        continue
      }
      if (!blaze || blaze.position.distanceTo(anchor) > 14) {
        // nothing to hit: pick up what fell, else wait at the spawner behind the shield
        stop()
        const goal = anchor
        shield(ctx, true)
        const step = goal.distanceTo(me) > 2.5 && footing(ctx, goal)
        if (step) {
          await bot.lookAt(goal.offset(0, 1.2, 0), true)
          bot.setControlState('forward', true)
          bot.setControlState('jump', step.jump)
        }
        await ctx.sleep(100)
        continue
      }
      if (target !== blaze.id) since2 = Date.now()
      target = blaze.id
      // no hit for a while: something is in the way of walking up to this one
      if (Date.now() - Math.max(lastHit, since2) > 3000 && reachTo(bot, blaze) >= 3) {
        if (blaze.position.distanceTo(anchor) > 8) {
          // too far out to walk up to: it comes to us or it stays
          ctx.blacklist.add(blaze.id)
          setTimeout(() => ctx.blacklist.delete(blaze.id), 8000)
          since2 = Date.now()
          continue
        }
        stop()
        shield(ctx, true)
        const p = blaze.position
        const there = await tryGoto(ctx, new ctx.goals.GoalNear(p.x, anchor.y, p.z, 2), { timeout: 3000 })
        bot.pathfinder.setGoal(null)
        since2 = Date.now()
        if (!there) {
          ctx.blacklist.add(blaze.id)
          setTimeout(() => ctx.blacklist.delete(blaze.id), 8000)
        }
        continue
      }
      const reach = reachTo(bot, blaze)
      await bot.lookAt(blaze.position.offset(0, 0.9, 0), true)
      const flat = Math.hypot(blaze.position.x - me.x, blaze.position.z - me.z)
      // close in, without leaving the spawner or the floor
      const step = flat > 1.6 && me.distanceTo(anchor) < 6 && footing(ctx, blaze.position)
      bot.setControlState('forward', !!step)
      // with several around one of them is always about to shoot: only a ball already on its way
      // holds the sword back
      const strike = reach < 3 && (!fireball(ctx) || reach < 1.5) && Date.now() - lastHit > 620
      if (strike && bot.entity.onGround) {
        bot.setControlState('jump', true)
      } else if (strike && bot.entity.velocity.y < -0.08) {
        if (sword && bot.heldItem?.name !== sword.name) await bot.equip(sword, 'hand')
        shield(ctx, false)
        bot.attack(blaze)
        lastHit = Date.now()
        bot.setControlState('jump', false)
        await ctx.sleep(50)
      } else bot.setControlState('jump', !!step && step.jump)
      shield(ctx, true)
      await ctx.sleep(50)
    }
  } finally {
    bot.removeListener('entityDead', died)
    ctx.movements.canDig = canDig
    ctx.log.add('info', `Blaze fight: ${killed} killed in ${((Date.now() - since) / 1000).toFixed(0)}s, ${ctx.count('blaze_rod')} rods`)
    stop()
    shield(ctx, false)
  }
}

// The cage around the spawner: walls three out, a low lid over it. Practically everything the
// spawner makes then appears inside (up to two or so to each side, at floor height or one above),
// cannot get away or hover out of reach, and nothing outside can shoot in.
const CAGE = 3 // walls at this distance from the spawner, the lid this far above the floor
function cageCells (spawner) {
  const floor = []
  const walls = []
  const lid = []
  for (let dx = -CAGE; dx <= CAGE; dx++) {
    for (let dz = -CAGE; dz <= CAGE; dz++) {
      const ring = Math.max(Math.abs(dx), Math.abs(dz))
      floor.push(spawner.offset(dx, -1, dz))
      if (ring === CAGE) for (let dy = 0; dy < CAGE; dy++) walls.push(spawner.offset(dx, dy, dz))
      lid.push([ring, spawner.offset(dx, CAGE, dz)])
    }
  }
  walls.sort((a, b) => a.y - b.y)
  // outside in: each block of the lid has one next to it to be placed against
  return [...floor, ...walls, ...lid.sort((a, b) => b[0] - a[0]).map(([, p]) => p)]
}
const cageGaps = (ctx, spawner) => cageCells(spawner).filter((p) => !solid(ctx, p) && !ctx.cageSkip?.has(`${p}`))
// the cage counts while it stands, except when we are going out for the ones left outside
const isCaged = (ctx, spawner) => !(ctx.sallyUntil > Date.now()) && ctx.bot.blockAt(spawner)?.name === 'spawner' &&
  cageGaps(ctx, spawner).length < 8
const inCage = (p, anchor) => Math.abs(p.x - anchor.x) < CAGE && Math.abs(p.z - anchor.z) < CAGE && p.y < anchor.y + CAGE

// Punch out one fire within reach: a blaze's hit knocks us into it, and netherrack burns forever.
async function douse (ctx) {
  const { bot, mcData } = ctx
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const flame = bot.findBlocks({ matching: ['fire', 'soul_fire'].map((n) => mcData.blocksByName[n].id), maxDistance: 6, count: 20 })
    .filter((p) => p.offset(0.5, 0.2, 0.5).distanceTo(eye) < 4.3 && !ctx.cageSkip?.has(`${p}`))
    .sort((a, b) => a.distanceTo(eye) - b.distanceTo(eye))[0]
  if (!flame) return false
  shield(ctx, false)
  await bot.dig(bot.blockAt(flame), true).catch(() => {})
  await ctx.sleep(100)
  if (/fire/.test(bot.blockAt(flame)?.name)) (ctx.cageSkip || (ctx.cageSkip = new Set())).add(`${flame}`)
  return true
}

// Returns false when something has to be dealt with first: a blaze at our throat, low health.
async function buildCage (ctx, spawner) {
  const { bot } = ctx
  const skip = ctx.cageSkip || (ctx.cageSkip = new Set())
  const anchor = spawner.offset(0.5, 0, 0.5)
  const inside = () => Math.abs(bot.entity.position.x - anchor.x) < 2.4 && Math.abs(bot.entity.position.z - anchor.z) < 2.4
  const since = Date.now()
  let placed = 0
  // false: give way to the fight
  const safe = async () => {
    for (;;) {
      if (ctx.aborted) throw new ctx.Abort(ctx.aborted)
      const around = blazes(ctx, 16).filter((e) => visible(bot, e))
      if (bot.health < 12 || around.some((e) => reachTo(bot, e) < 3.5)) return false
      if (!around.some((e) => burning(ctx, e) > CHARGE_SAFE) && !fireball(ctx)) return true
      if (around[0]) await bot.lookAt(around[0].position.offset(0, 1, 0), true)
      shield(ctx, true)
      await ctx.sleep(150)
    }
  }
  const enter = async () => {
    if (!inside()) await tryGoto(ctx, new ctx.goals.GoalNear(spawner.x, spawner.y, spawner.z, 2), { timeout: 15000 })
    bot.pathfinder.setGoal(null)
  }
  try {
    await enter()
    // room to move and for them to appear in
    const room = []
    for (let dx = 1 - CAGE; dx < CAGE; dx++) {
      for (let dz = 1 - CAGE; dz < CAGE; dz++) for (let dy = 0; dy < CAGE; dy++) room.push(spawner.offset(dx, dy, dz))
    }
    const eyeDistance = (p) => p.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.62, 0))
    const stuffed = () => room.filter((p) => {
      const block = bot.blockAt(p)
      return block?.boundingBox === 'block' && block.name !== 'spawner' && block.diggable && !skip.has(`${p}`) &&
        !NEIGHBOURS.some((n) => bot.blockAt(p.plus(n))?.name === 'lava')
    })
    for (let left = stuffed(); left.length && Date.now() - since < 60000; left = stuffed()) {
      if (!await safe()) return false
      shield(ctx, false)
      const next = left.sort((a, b) => eyeDistance(a) - eyeDistance(b))[0]
      try {
        if (eyeDistance(next) > 4.5) await goto(ctx, new ctx.goals.GoalNear(next.x, next.y, next.z, 3), { timeout: 8000 })
        await dig(ctx, bot.blockAt(next))
      } catch (err) {
        rethrowAbort(ctx)(err)
        skip.add(`${next}`)
      }
    }
    for (let pass = 0; pass < 3; pass++) {
      for (const cell of cageGaps(ctx, spawner)) {
        if (Date.now() - since > 100000) break
        if (!await safe()) return false
        const material = ctx.item(['cobblestone', 'cobbled_deepslate', 'netherrack', 'nether_bricks', 'blackstone', 'basalt', 'dirt'])
        if (!material) return true
        if (solid(ctx, cell)) continue
        // nothing goes where a body is
        if (Object.values(bot.entities).some((e) => e !== bot.entity && e.type !== 'object' && e.name !== 'item' &&
          Math.abs(e.position.x - cell.x - 0.5) < 0.9 && Math.abs(e.position.z - cell.z - 0.5) < 0.9 &&
          e.position.y < cell.y + 1 && e.position.y + (e.height || 1.8) > cell.y)) continue
        shield(ctx, false)
        try {
          if (!inside()) await enter()
          // from inside, a step towards it if it is too far
          if (eyeDistance(cell) > 4.3) {
            const step = (v) => Math.max(-2, Math.min(2, v))
            await tryGoto(ctx, new ctx.goals.GoalNear(spawner.x + step(cell.x - spawner.x), spawner.y, spawner.z + step(cell.z - spawner.z), 1), { timeout: 5000 })
            bot.pathfinder.setGoal(null)
          }
          await placeAt(ctx, material.name, cell)
          placed++
        } catch (err) {
          rethrowAbort(ctx)(err)
        }
      }
      await douse(ctx)
    }
    // what three goes could not fill stays open: not worth more time
    for (const cell of cageGaps(ctx, spawner)) skip.add(`${cell}`)
    while (Date.now() - since < 110000 && await safe() && await douse(ctx));
    await enter()
    return true
  } finally {
    shield(ctx, false)
    ctx.log.add('info', `Blaze cage: ${placed} blocks in ${((Date.now() - since) / 1000).toFixed(0)}s, ${cageGaps(ctx, spawner).length} gaps left`)
  }
}

async function blazeRods (ctx, enterNether) {
  const { bot, mcData } = ctx
  await enterNether()
  // been at the spawner before (and maybe died there): straight back to it
  const known = ctx.memory.get('blazeSpawner')
  if (known) {
    const p = new Vec3(...known)
    if (bot.entity.position.distanceTo(p) > 24) await march(ctx, p, { y: p.y, range: 12, think: 'Going back to the blaze spawner' })
  }
  const fortress = known && bot.entity.position.distanceTo(new Vec3(...known)) < 48 ? new Vec3(...known) : await findFortress(ctx)
  const deadline = Date.now() + 30 * 60000
  // blazes are fought here, not by the reflexes, which know nothing about fireballs
  HOSTILE.delete('blaze')
  let spawner = null
  let looked = 0
  let quiet = bot.entity.position.floored()
  // eating takes the shield down: not while any blaze can see the bot
  const { consume } = bot
  bot.consume = (...args) => exposed(ctx) ? Promise.reject(new Error('Blazes in sight')) : consume.apply(bot, args)
  // during the fight itself, between two volleys
  const eatNow = async (name) => {
    await equip(ctx, name)
    await consume.call(bot).catch(() => {})
    const sword = weapon(ctx)
    if (sword) await bot.equip(sword, 'hand')
  }
  const rods = () => ctx.count('blaze_rod') + Math.floor((ctx.count('blaze_powder') + ctx.count('ender_eye')) / 2)
  try {
    while (rods() < BLAZE_RODS) {
      shield(ctx, false) // no eating with the shield up
      await ctx.checkpoint()
      if (Date.now() > deadline) throw new Error('Timed out fighting blazes')
      // a real emergency only: retreats cost far more time than they are worth
      if (bot.health < (ctx.item('golden_apple') ? 8 : 10) || (bot.food <= 6 && foodCount(ctx) && exposed(ctx))) {
        await shelter(ctx, quiet)
        continue
      }
      if (!nearestBlaze(ctx, 20)) quiet = bot.entity.position.floored()
      if (spawner && spawner.position.distanceTo(bot.entity.position) < 10 && bot.health >= 12 && !(ctx.sallyUntil > Date.now()) && cageGaps(ctx, spawner.position).length) {
        const centre = spawner.position.offset(0.5, 0, 0.5)
        const there = (e) => e.position.distanceTo(centre) < 8 && visible(bot, e)
        // first the ones already there, then the cage; later only what gets in the way of building
        const arriving = ctx.cageAt !== `${spawner.position}` && blazes(ctx, 16).some(there)
        const close = blazes(ctx, 6).some((e) => visible(bot, e) && reachTo(bot, e) < 3.5)
        if (arriving || close) {
          ctx.think(`Attacking the blazes (${ctx.count('blaze_rod')}/${BLAZE_RODS} rods)`)
          await assault(ctx, centre, () => rods() >= BLAZE_RODS ||
            !blazes(ctx, 16).some((e) => arriving ? there(e) : reachTo(bot, e) < 4 && visible(bot, e)), eatNow)
          if (arriving) ctx.cageAt = `${spawner.position}`
          continue
        }
        ctx.cageAt = `${spawner.position}`
        ctx.think('Building a cage around the spawner')
        await onFoot(ctx, () => buildCage(ctx, spawner.position))
        continue
      }
      const anchor = spawner ? spawner.position.offset(0.5, 0, 0.5) : bot.entity.position.clone()
      const blaze = bot.nearestEntity((e) => e.name === 'blaze' && !ctx.blacklist.has(e.id) && e.position.distanceTo(anchor) < 12 &&
        Math.abs(e.position.y - anchor.y) < 7 && (!spawner || !isCaged(ctx, spawner.position) || inCage(e.position, anchor)))
      if (blaze) ctx.idleSince = null
      if (blaze && anchor.distanceTo(bot.entity.position) < 12) {
        ctx.think(`Attacking the blazes (${ctx.count('blaze_rod')}/${BLAZE_RODS} rods)`)
        await assault(ctx, anchor, () => rods() >= BLAZE_RODS, eatNow)
        if (bot.health >= RETREAT || ctx.item('golden_apple')) {
          shield(ctx, true)
          await onFoot(ctx, () => pickup(ctx, 6))
        }
        continue
      }
      const saved = ctx.memory.get('blazeSpawner')
      if (saved && bot.blockAt(new Vec3(...saved)) && bot.blockAt(new Vec3(...saved)).name !== 'spawner') ctx.memory.set('blazeSpawner', null)
      if (spawner && bot.blockAt(spawner.position) && bot.blockAt(spawner.position).name !== 'spawner') spawner = null
      if (!spawner && Date.now() - looked > 15000) {
        spawner = bot.findBlock({ matching: mcData.blocksByName.spawner.id, maxDistance: 64 })
        looked = Date.now()
        if (spawner) ctx.memory.set('blazeSpawner', [spawner.position.x, spawner.position.y, spawner.position.z])
      }
      if (spawner) {
        ctx.think('Waiting at the blaze spawner')
        // nothing inside for long while some sit outside: they hold the spawner up, so get them
        if (!nearestBlaze(ctx, 10)) ctx.idleSince = null
        else if (!ctx.idleSince) ctx.idleSince = Date.now()
        else if (Date.now() - ctx.idleSince > 15000) {
          ctx.sallyUntil = Date.now() + 20000
          ctx.idleSince = null
          continue
        }
        if (spawner.position.distanceTo(bot.entity.position) > 7) {
          // one block at a time, no running along open walkways under fire
          await march(ctx, spawner.position, { y: spawner.position.y, range: 4, timeout: 60000 })
          if (spawner.position.distanceTo(bot.entity.position) > 7) await near(ctx, spawner.position, 5, { timeout: 60000 }).catch(rethrowAbort(ctx))
        }
        await guard(ctx)
        await ctx.sleep(500)
      } else {
        const bricks = bot.findBlocks({ matching: mcData.blocksByName.nether_bricks.id, maxDistance: 80, count: 2000 })
          .filter((p) => bot.blockAt(p.offset(0, 1, 0))?.boundingBox === 'empty' && bot.blockAt(p.offset(0, 2, 0))?.boundingBox === 'empty')
        const next = bricks[Math.floor(Math.random() * bricks.length)] || fortress
        ctx.think('Searching the fortress')
        await near(ctx, next.offset(0, 1, 0), 3, { timeout: 45000 }).catch(rethrowAbort(ctx))
      }
    }
  } finally {
    bot.consume = consume
    HOSTILE.add('blaze')
    shield(ctx, false)
  }
}

// The middles of the loaded chunk sections whose palette holds such a block, nearest first. A
// few milliseconds, where findBlocks takes a second for the same question.
function sectionsWith (bot, match) {
  const me = bot.entity.position
  const found = []
  for (const { chunkX, chunkZ, column } of bot.world.getColumns()) {
    for (let i = 0; i < column.sections.length; i++) {
      const data = column.sections[i]?.data
      const palette = data?.palette ?? (data?.value !== undefined && [data.value])
      if (!palette || !palette.some(match)) continue
      found.push(new Vec3(Number(chunkX) * 16 + 8, i * 16 + (column.minY ?? 0) + 8, Number(chunkZ) * 16 + 8))
    }
  }
  return found.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
}

const statesOf = (block) => (state) => state >= block.minStateId && state <= block.maxStateId

// Signs of a warped forest in what is loaded: its blocks, its biome, or a crowd of endermen.
const WARPED = ['warped_nylium', 'warped_stem', 'warped_wart_block']
function warpedCue (ctx) {
  const { bot, mcData } = ctx
  const me = bot.entity.position
  const stale = (p) => ctx.blacklist.has(`w${p.x >> 5},${p.z >> 5}`)
  const warped = WARPED.map((n) => statesOf(mcData.blocksByName[n]))
  const spot = sectionsWith(bot, (state) => warped.some((is) => is(state))).find((p) => !stale(p))
  if (spot) return spot
  // the biome shows even where rock hides the forest
  for (let range = 16; range <= 80; range += 16) {
    for (let dx = -range; dx <= range; dx += 16) {
      for (let dz = -range; dz <= range; dz += 16) {
        const block = bot.blockAt(me.offset(dx, 0, dz))
        if (block && bot.registry.biomes[block.biome?.id]?.name === 'warped_forest' && !stale(block.position)) return block.position
      }
    }
  }
  const crowd = Object.values(bot.entities).filter((e) => e.name === 'enderman' && !stale(e.position.floored()))
  return crowd.length >= 3 ? crowd[0].position.floored() : null
}

// A long way through the Nether over its own ground: the pathfinder in short hops, which walks
// where there is a floor and only builds across gaps; our own straight steps where it gets
// nowhere.
// The lava sea reaches up to 31, and the rock below it is full of pockets: stay above.
const FLOOR = 34

async function roamTo (ctx, goal, done, timeout = 3 * 60000) {
  const { movements } = ctx
  const deep = (block) => block.position.y < FLOOR ? 40 : 0
  deep.describe = () => ({ type: 'floor', y: FLOOR, cost: 40 }) // the same, for our own pathfinder
  movements.exclusionAreasStep.push(deep)
  try {
    return await roam(ctx, goal, done, timeout)
  } finally {
    movements.exclusionAreasStep.splice(movements.exclusionAreasStep.indexOf(deep), 1)
  }
}

// a ghast that may shoot, or its fireball already on the way
const underFire = (bot) => Object.values(bot.entities).some((e) => (e.name === 'ghast' || e.name === 'fireball') &&
  e.position.distanceTo(bot.entity.position) < 64)

async function roam (ctx, goal, done, timeout) {
  const { bot } = ctx
  const deadline = Date.now() + timeout
  let failures = 0
  let walled = 0 // hops to do by our own steps before asking the pathfinder again
  while (flatTo(bot.entity.position, goal) > 24 && Date.now() < deadline && failures < 3) {
    await ctx.checkpoint()
    if (done()) return true
    const from = bot.entity.position.clone()
    const far = flatTo(from, goal)
    const hop = Math.min(32, far) / far
    const x = from.x + (goal.x - from.x) * hop
    const z = from.z + (goal.z - from.z) * hop
    let since = Date.now()
    const report = (how) => ctx.log.add('info', `Nether walk: ${how} ${flatTo(bot.entity.position, from).toFixed(0)} blocks in ${((Date.now() - since) / 1000).toFixed(0)}s`)
    // a ghast's fireball throws us off a ledge unless we walk braced, which only our own steps do
    if (walled > 0) walled--
    else if (!underFire(bot)) {
      // A ghast turning up on the way ends the leg too: the rest is walked braced. So does not
      // getting anywhere for a while. A leg that is merely long runs on: cut off after a fixed
      // time, it was followed by two hops of our own steps, at a quarter of the speed. Ground
      // covered counts, not ground gained: the way round a lake of lava starts off sideways.
      let anchor = from
      let moved = Date.now()
      const watch = setInterval(() => {
        if (bot.entity.position.distanceTo(anchor) > 4) {
          anchor = bot.entity.position.clone()
          moved = Date.now()
        }
        if (underFire(bot) || Date.now() - moved > 9000) bot.pathfinder.setGoal(null)
      }, 200)
      let arrived
      try {
        arrived = await tryGoto(ctx, new ctx.goals.GoalNearXZ(x, z, 5), { timeout: 30000 })
      } finally {
        clearInterval(watch)
      }
      report(arrived ? 'path' : underFire(bot) ? 'ghast, leaving the path after' : 'path gave up')
      // one that got a fair way is worth asking again
      if (!arrived && flatTo(bot.entity.position, from) < 16) walled = 2
    }
    if (flatTo(bot.entity.position, from) < 16) {
      since = Date.now()
      // between the lava sea and the roof: every hop from the last one's height would sink ever deeper
      const height = Math.min(70, Math.max(40, from.y))
      await march(ctx, new Vec3(x, height, z), { y: height, level: from.y < 36, floor: FLOOR, range: 5, done, timeout: 45000 })
      report('steps')
    }
    failures = flatTo(bot.entity.position, goal) > far - 8 ? failures + 1 : 0
  }
  return flatTo(bot.entity.position, goal) <= 24
}

const angry = (e) => e.metadata?.[17] === true || e.metadata?.[18] === true

// Endermen are three blocks tall: under a roof at head height they cannot get to us, while the
// sword still reaches the legs of one standing at its edge.
const ROOF = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]

const roofed = (ctx) => {
  const c = ctx.bot.entity.position.offset(0, 0.2, 0).floored()
  return ROOF.every(([x, z]) => solid(ctx, c.offset(x, 2, z)))
}

async function roofOver (ctx) {
  const { bot } = ctx
  if (roofed(ctx)) return true
  if (!bot.entity.onGround || ctx.count(FILLER) < 12) return false
  await center(ctx)
  const c = bot.entity.position.offset(0, 0.2, 0).floored()
  // the pillar that carries it goes where nobody stands
  const taken = (p) => Object.values(bot.entities).some((e) => e.name === 'enderman' &&
    Math.abs(e.position.x - p.x - 0.5) < 0.8 && Math.abs(e.position.z - p.z - 0.5) < 0.8)
  const side = HORIZONTAL.find((s) => !taken(c.plus(s)) && solid(ctx, c.plus(s).offset(0, -1, 0)))
  if (!side) return false
  for (let y = 0; y <= 2; y++) await plug(ctx, c.plus(side).offset(0, y, 0))
  for (const [x, z] of ROOF) await plug(ctx, c.offset(x, 2, z))
  return roofed(ctx)
}

// is there a free line to its eyes
function seesEyes (bot, e) {
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const to = e.position.offset(0, 2.55, 0)
  const dir = to.minus(eye)
  const length = dir.norm()
  return !bot.world.raycast(eye, dir.scaled(1 / length), length, (b) => b.boundingBox === 'block')
}

// Stay under the roof until nobody is angry any more and the wounds have closed.
async function underRoof (ctx, state) {
  const { bot } = ctx
  const deadline = Date.now() + 40000
  let calm = Date.now()
  let close = Date.now() // when one last stood at the edge
  while (Date.now() < deadline && Date.now() - close < 12000) {
    const angryOnes = Object.values(bot.entities).filter((e) => e.name === 'enderman' && angry(e) &&
      e.position.distanceTo(bot.entity.position) < 12)
    if (angryOnes.some((e) => e.position.distanceTo(bot.entity.position) < 4)) close = Date.now()
    if (angryOnes.length) calm = Date.now()
    else if (Date.now() - calm > 3000 && bot.health >= 16) return
    // eating only with nobody at the edge: it costs the sword its swing
    if (!angryOnes.some((e) => e.position.distanceTo(bot.entity.position) < 4)) await ctx.checkpoint()
    if (ctx.aborted) throw new ctx.Abort(ctx.aborted)
    await strike(ctx, state)
    await ctx.sleep(50)
  }
  // angry but never arriving (another level, something in the way): forget them for a while
  for (const e of Object.values(bot.entities)) {
    if (e.name !== 'enderman' || !angry(e) || e.position.distanceTo(bot.entity.position) < 4) continue
    ctx.blacklist.add(e.id)
    setTimeout(() => ctx.blacklist.delete(e.id), 30000)
  }
}

// Strike whatever enderman is within reach, returns where it fell.
async function strike (ctx, state) {
  const { bot } = ctx
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const reach = (e) => eye.distanceTo(e.position.offset(0, Math.max(0, Math.min(2.0, eye.y - e.position.y)), 0))
  const close = bot.nearestEntity((e) => e.name === 'enderman' && reach(e) < 3.2)
  if (!close) {
    if (state.up) shield(ctx, state.up = false)
    return false
  }
  const sword = weapon(ctx)
  if (sword && bot.heldItem?.name !== sword.name) await bot.equip(sword, 'hand')
  // at the legs, not the eyes
  await bot.lookAt(close.position.offset(0, 0.7, 0), true)
  // the sword needs to recover for a full blow
  if (Date.now() - state.lastHit > 650) {
    shield(ctx, false)
    bot.attack(close)
    state.lastHit = Date.now()
  } else if (angry(close)) {
    // the shield takes their blows whole: up between two swings
    shield(ctx, state.up = true)
  }
  return true
}

// One angry enderman is a short fight if nothing gets in between: no eating and no change of
// hands, or the sword never recovers for a full blow.
async function duel (ctx, foe, state) {
  const { bot } = ctx
  bot.pathfinder.setGoal(null)
  const sword = weapon(ctx)
  if (sword && bot.heldItem?.name !== sword.name) await bot.equip(sword, 'hand')
  while (bot.entities[foe.id] && (bot.health > 6 || atThroat(bot)) && foe.position.distanceTo(bot.entity.position) < 6) {
    if (ctx.aborted) throw new ctx.Abort(ctx.aborted)
    // between swings, or while it has teleported off, the shield faces it
    if (!await strike(ctx, state)) {
      await bot.lookAt(foe.position.offset(0, 0.7, 0), true)
      shield(ctx, state.up = true)
    }
    await ctx.sleep(50)
  }
  shield(ctx, state.up = false)
}

// the pearl of a kill, and any other lying about
async function fetchPearls (ctx) {
  const { bot } = ctx
  for (let tries = 0; tries < 4; tries++) {
    const drop = bot.nearestEntity((e) => e.name === 'item' && !ctx.blacklist.has(e.id) &&
      e.getDroppedItem?.()?.name === 'ender_pearl' && e.position.distanceTo(bot.entity.position) < 24)
    if (!drop) return
    const p = drop.position
    await tryGoto(ctx, new ctx.goals.GoalNear(p.x, p.y, p.z, 0.7), { timeout: 15000, interruptible: false })
    await ctx.sleep(600)
    if (bot.entities[drop.id] && tries > 1) ctx.blacklist.add(drop.id)
  }
}

async function pearls (ctx, enterNether, needed = PEARLS) {
  const { bot, mcData } = ctx
  if (ctx.dimension() === 'overworld' && !ctx.memory.get('pearlsOverworld')) await enterNether()
  const deadline = Date.now() + 40 * 60000
  const nylium = mcData.blocksByName.warped_nylium.id
  const state = { lastHit: 0 }
  const stubborn = new Set() // looked at already: these we have to walk to
  let target = null // the one we are after, and since when
  let forest = []
  let looked = 0
  let fallen = null // when the last kill was
  const died = (e) => {
    if (e.name !== 'enderman' || e.position.distanceTo(bot.entity.position) > 8) return
    fallen = Date.now()
    stats.add('killed', 'enderman')
  }
  const endermen = (range) => Object.values(bot.entities)
    .filter((e) => e.name === 'enderman' && !ctx.blacklist.has(e.id) && e.position.distanceTo(bot.entity.position) < range)
  const drop = () => {
    target = null
    bot.pathfinder.setGoal(null)
  }
  bot.on('entityDead', died)
  // no bridges, towers, jumps down or sprinting while the eyes are on an enderman
  const careful = { scafoldingBlocks: [], allow1by1towers: false, maxDropDown: 2, allowSprinting: false, allowParkour: false }
  const usual = Object.fromEntries(Object.keys(careful).map((key) => [key, ctx.movements[key]]))
  Object.assign(ctx.movements, careful)
  // the long ways between them are run as usual, as long as there is none about to look at
  const travel = async (walk) => {
    if (!endermen(20).length) Object.assign(ctx.movements, { allowSprinting: usual.allowSprinting, allowParkour: usual.allowParkour })
    try {
      return await walk()
    } finally {
      Object.assign(ctx.movements, careful)
    }
  }
  try {
    while (ctx.count('ender_pearl') + ctx.count('ender_eye') < needed) {
      await ctx.checkpoint()
      if (Date.now() > deadline) throw new Error('Timed out collecting ender pearls')
      // the drop appears a moment after the death
      if (fallen && Date.now() - fallen > 1200) {
        fallen = null
        drop()
        await fetchPearls(ctx)
        continue
      }
      // Several at once are too much in the open, and so is one when hurt: under the roof, or
      // walled in where none can be built.
      // Building takes seconds: only while they are still a few steps off. At our throat,
      // hitting back is all there is.
      const angryNear = endermen(10).filter(angry)
      const atUs = angryNear.some((e) => e.position.distanceTo(bot.entity.position) < 4)
      if (roofed(ctx) ? angryNear.length : !atUs && (angryNear.length >= 2 || (angryNear.length && bot.health < 13))) {
        drop()
        if (await roofOver(ctx)) await underRoof(ctx, state)
        else if (bot.health < 13) await shelter(ctx, bot.entity.position.floored())
        else await duel(ctx, angryNear[0], state)
        continue
      }
      const near = endermen(5).find(angry)
      if (near) {
        await duel(ctx, near, state)
        if (target) target.since = Date.now()
        continue
      }
      if (await strike(ctx, state)) {
        bot.pathfinder.setGoal(null)
        if (target) target.since = Date.now()
        await ctx.sleep(100)
        continue
      }
      if (!target && Date.now() - looked > 5000) {
        forest = sectionsWith(bot, statesOf(mcData.blocksByName.warped_nylium))
        looked = Date.now()
      }
      // endermen are rare elsewhere in the Nether: look for a warped forest first
      if (!target && forest.length < 3 && ctx.dimension() === 'nether' && !endermen(32).length) {
        const search = ctx.memory.get('warpedSearch') ||
          { origin: [Math.round(bot.entity.position.x), Math.round(bot.entity.position.z)], leg: 0 }
        // arrived among the nylium, or an enderman met on the way: both end the walk
        const found = () => endermen(32).some((e) => Math.abs(e.position.y - bot.entity.position.y) < 12) ||
          bot.findBlocks({ matching: nylium, maxDistance: 24, count: 30 }).length >= 30
        ctx.think('Looking for a warped forest')
        const cue = warpedCue(ctx)
        if (cue) {
          await travel(() => roamTo(ctx, cue, found))
          // there, or no way there: not this one again
          if (!found()) ctx.blacklist.add(`w${cue.x >> 5},${cue.z >> 5}`)
        } else {
          const [x, z] = spiralCorner(search.origin, search.leg)
          const there = await travel(() => roamTo(ctx, new Vec3(x, 0, z), () => found() || !!warpedCue(ctx)))
          if (there || (!found() && !warpedCue(ctx))) ctx.memory.set('warpedSearch', { origin: search.origin, leg: search.leg + 1 })
        }
        looked = 0
        continue
      }
      ctx.think(`Hunting endermen (${ctx.count('ender_pearl')}/${needed} pearls)`)
      const me = bot.entity.position
      // whoever is angry comes first, he is on the way to us already
      // one on another level is out of reach on foot, but a look into its eyes brings it over
      const level = (e) => Math.abs(e.position.y - me.y) < 12
      const candidates = endermen(56).filter((e) => level(e) || angry(e) || (!stubborn.has(e.id) && seesEyes(bot, e)))
        .sort((a, b) => (angry(b) - angry(a)) || (level(b) - level(a)) || a.position.distanceTo(me) - b.position.distanceTo(me))
      const current = target && candidates.find((e) => e.id === target.id)
      if (!current || (angry(candidates[0]) && !angry(current))) {
        drop()
        if (candidates[0]) target = { id: candidates[0].id, since: Date.now() }
      }
      const enemy = target && bot.entities[target.id]
      if (!enemy) {
        // nobody about: to another part of the forest
        // on about our height: the forest below is a long climb, and lava often lies between
        const far = forest.filter((p) => flatTo(p, me) > 32 && Math.abs(p.y - me.y) < 24 && p.y > FLOOR)
        const to = far[Math.floor(Math.random() * far.length)]
        looked = 0
        if (to) await travel(() => tryGoto(ctx, new ctx.goals.GoalNearXZ(to.x, to.z, 8), { timeout: 30000 }))
        else await travel(() => explore(ctx, 32))
        continue
      }
      // out of reach for long: leave him be
      if (Date.now() - target.since > 20000) {
        const { id } = target
        ctx.blacklist.add(id)
        setTimeout(() => ctx.blacklist.delete(id), 60000)
        drop()
        continue
      }
      // First let him come to us: from under a roof, with one long look into the eyes.
      const away = enemy.position.distanceTo(me)
      if (!angry(enemy) && !stubborn.has(enemy.id) && away > 5 && away < 56 && seesEyes(bot, enemy)) {
        bot.pathfinder.setGoal(null)
        stubborn.add(enemy.id)
        if (await roofOver(ctx)) {
          await bot.lookAt(enemy.position.offset(0, 2.55, 0), true)
          await ctx.sleep(600)
          await bot.lookAt(bot.entity.position.offset(1, 0, 1), true)
          for (let i = 0; i < 70 && bot.entities[enemy.id] && enemy.position.distanceTo(bot.entity.position) > 4; i++) {
            await ctx.sleep(100)
          }
          if (bot.entities[enemy.id] && enemy.position.distanceTo(bot.entity.position) <= 4) await underRoof(ctx, state)
          target = null
          continue
        }
      }
      // an angry one close by comes on his own: stand, eyes down, and meet him
      if (angry(enemy) && enemy.position.distanceTo(me) < 6) {
        bot.pathfinder.setGoal(null)
        await bot.lookAt(enemy.position.offset(0, 0.5, 0), true)
      } else if (!bot.pathfinder.goal) bot.pathfinder.setGoal(new ctx.goals.GoalFollow(enemy, 2), true)
      await ctx.sleep(150)
    }
  } finally {
    bot.pathfinder.setGoal(null)
    bot.removeListener('entityDead', died)
    Object.assign(ctx.movements, usual)
  }
}

// Piglins pay for gold: a grown one takes an ingot, looks at it for six seconds and throws
// something back, now and then two to four ender pearls (10 chances in 469).
const ADMIRE = 6500
const BABY = 17 // index in the entity metadata
const WORTHLESS = /^(gravel|soul_sand|nether_brick|blackstone|leather|string|crying_obsidian|obsidian|quartz|spectral_arrow|iron_nugget|fire_charge|potion|splash_potion|enchanted_book|iron_boots)$/

// somewhere the named biome shows in what is loaded
function biomeCue (ctx, name) {
  const { bot } = ctx
  const me = bot.entity.position
  for (let range = 16; range <= 96; range += 16) {
    for (let dx = -range; dx <= range; dx += 16) {
      for (let dz = -range; dz <= range; dz += 16) {
        const block = bot.blockAt(me.offset(dx, 0, dz))
        if (block && bot.registry.biomes[block.biome?.id]?.name === name &&
          !ctx.blacklist.has(`w${block.position.x >> 5},${block.position.z >> 5}`)) return block.position
      }
    }
  }
  return null
}

// what piglins pay that is of no use fills the inventory: thrown away from them
async function dropWares (ctx, piglins) {
  const { bot } = ctx
  if (bot.inventory.emptySlotCount() > 6) return
  const me = bot.entity.position
  const near = piglins[0]?.position
  const away = near ? me.offset((me.x - near.x) * 4, 1, (me.z - near.z) * 4) : me.offset(4, 1, 0)
  await bot.lookAt(away, true)
  const worthless = bot.inventory.items().filter((i) => WORTHLESS.test(i.name))
  if (worthless.length) await faceAway(ctx)
  for (const item of worthless) await bot.tossStack(item)
}

async function barter (ctx, enterNether, needed = PEARLS) {
  const { bot } = ctx
  if (ctx.dimension() === 'overworld') await enterNether()
  const deadline = Date.now() + 40 * 60000
  const given = new Map() // when each piglin got its last ingot
  let target = null // the one we are walking to, and since when
  let seen = Date.now()
  // Brutes guard the bastions and attack whatever they wear: trade with nobody near one.
  const brutes = () => Object.values(bot.entities).filter((e) => e.name === 'piglin_brute')
  const piglins = (range) => Object.values(bot.entities)
    .filter((e) => e.name === 'piglin' && e.metadata?.[BABY] !== true && !ctx.blacklist.has(e.id) &&
      !brutes().some((b) => b.position.distanceTo(e.position) < 24) &&
      e.position.distanceTo(bot.entity.position) < range && Math.abs(e.position.y - bot.entity.position.y) < 12)
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))
  const busy = (e) => e.equipment?.[1]?.name === 'gold_ingot' || Date.now() - (given.get(e.id) || 0) < ADMIRE
  const reach = (e) => bot.entity.position.offset(0, 1.62, 0)
    .distanceTo(e.position.offset(0, Math.max(0, Math.min(1.9, bot.entity.position.y + 1.62 - e.position.y)), 0))
  // nothing is built or dug up around them, and no jumps down among lava
  const careful = { allow1by1towers: false, maxDropDown: 2, allowSprinting: true }
  const usual = Object.fromEntries(Object.keys(careful).map((key) => [key, ctx.movements[key]]))
  Object.assign(ctx.movements, careful)
  // Never hit back at a piglin here: one blow and all of them around turn on us. A hoglin's hit
  // would otherwise count the piglin beside it as the attacker.
  HOSTILE.delete('piglin')
  try {
    while (ctx.count('ender_pearl') + ctx.count('ender_eye') < needed) {
      await ctx.checkpoint()
      if (Date.now() > deadline) throw new Error('Timed out bartering for ender pearls')
      // without gold on the body every piglin attacks
      if (!wearsGold(bot)) await equipArmor(ctx)
      if (!wearsGold(bot)) throw new Error('No gold armour to barter in')
      await fetchPearls(ctx)
      const brute = bot.nearestEntity((e) => e.name === 'piglin_brute' && e.position.distanceTo(bot.entity.position) < 24)
      if (brute) {
        ctx.think('A piglin brute, moving off')
        const me = bot.entity.position
        const away = me.minus(brute.position)
        const length = Math.hypot(away.x, away.z) || 1
        await tryGoto(ctx, new ctx.goals.GoalNearXZ(me.x + away.x / length * 32, me.z + away.z / length * 32, 4), { timeout: 20000, interruptible: false })
        ctx.blacklist.add(`w${brute.position.x >> 5},${brute.position.z >> 5}`)
        target = null
        continue
      }
      if (!ctx.count('gold_ingot')) throw new Error('Out of gold ingots')
      const about = piglins(40)
      await dropWares(ctx, about)
      if (about.length) seen = Date.now()
      const free = about.filter((e) => !busy(e))
      const close = free.find((e) => reach(e) < 3)
      if (close) {
        bot.pathfinder.setGoal(null)
        if (bot.heldItem?.name !== 'gold_ingot') await equip(ctx, 'gold_ingot')
        await bot.lookAt(close.position.offset(0, 1.2, 0), true)
        const before = ctx.count('gold_ingot')
        await bot.activateEntity(close)
        given.set(close.id, Date.now())
        for (let i = 0; i < 10 && ctx.count('gold_ingot') === before; i++) await ctx.sleep(50)
        // refused: busy with a hoglin or angry
        if (ctx.count('gold_ingot') === before) given.set(close.id, Date.now() + 5000)
        else ctx.barters = (ctx.barters || 0) + 1
        target = null
        continue
      }
      ctx.think(`Bartering with piglins (${ctx.count('ender_pearl')}/${needed} pearls)`)
      if (free.length) {
        // towards where they crowd: with company there is somebody else to pay while one looks
        const score = (e) => e.position.distanceTo(bot.entity.position) -
          6 * Math.min(3, about.filter((o) => o !== e && o.position.distanceTo(e.position) < 8).length)
        const best = free.reduce((a, b) => score(b) < score(a) ? b : a)
        if (target?.id !== best.id && (!target || !bot.entities[target.id] || busy(bot.entities[target.id]))) target = { id: best.id, since: Date.now() }
        const goal = bot.entities[target?.id]
        // the clock only runs while we get no closer: a long way round is not out of reach
        if (goal) {
          const left = goal.position.distanceTo(bot.entity.position)
          if (!(left > (target.best ?? Infinity) - 2)) Object.assign(target, { best: left, since: Date.now() })
        }
        if (goal && Date.now() - target.since < 15000) {
          if (bot.pathfinder.goal?.entity !== goal) bot.pathfinder.setGoal(new ctx.goals.GoalFollow(goal, 2), true)
        } else {
          // out of reach for long: across lava or on another level
          if (goal) {
            ctx.blacklist.add(goal.id)
            setTimeout(() => ctx.blacklist.delete(goal.id), 60000)
          }
          bot.pathfinder.setGoal(null)
          target = null
        }
        await ctx.sleep(150)
        continue
      }
      target = null
      // all of them busy: stay, and the wares are thrown to our feet
      if (about.length || Date.now() - seen < 8000) {
        // with only one or two at hand it pays to move over to a crowd
        const within = (e, p, range) => e.position.distanceTo(p) < range
        const here = about.filter((e) => within(e, bot.entity.position, 10)).length
        const crowd = here < 3 && about.find((e) => !within(e, bot.entity.position, 10) &&
          about.filter((o) => within(o, e.position, 8)).length >= here + 2)
        if (!crowd) bot.pathfinder.setGoal(null)
        else if (bot.pathfinder.goal?.entity !== crowd) bot.pathfinder.setGoal(new ctx.goals.GoalFollow(crowd, 3), true)
        await ctx.sleep(200)
        continue
      }
      // nobody here: crimson forests are where they crowd
      ctx.think('Looking for piglins')
      const found = () => piglins(32).length > 0
      const cue = biomeCue(ctx, 'crimson_forest')
      if (cue && flatTo(bot.entity.position, cue) > 24) {
        await roamTo(ctx, cue, found)
        if (!found()) ctx.blacklist.add(`w${cue.x >> 5},${cue.z >> 5}`)
      } else {
        const search = ctx.memory.get('piglinSearch') ||
          { origin: [Math.round(bot.entity.position.x), Math.round(bot.entity.position.z)], leg: 0 }
        const [x, z] = spiralCorner(search.origin, search.leg)
        await roamTo(ctx, new Vec3(x, 0, z), found)
        if (!found()) ctx.memory.set('piglinSearch', { origin: search.origin, leg: search.leg + 1 })
      }
      await ctx.sleep(500)
    }
  } finally {
    bot.pathfinder.setGoal(null)
    HOSTILE.add('piglin')
    Object.assign(ctx.movements, usual)
  }
}

// Chasing a mob, never build: bridges and towers after a moving target end in a fall.
async function onFoot (ctx, fn) {
  const { movements } = ctx
  const { scafoldingBlocks, allow1by1towers } = movements
  movements.scafoldingBlocks = []
  movements.allow1by1towers = false
  try {
    return await fn()
  } finally {
    Object.assign(movements, { scafoldingBlocks, allow1by1towers })
  }
}

// A path that happens to lead through the portal would take us back in the middle of the work.
const offPortal = (stage) => async (ctx, ...args) => {
  const portal = ctx.mcData.blocksByName.nether_portal.id
  const { allowParkour } = ctx.movements
  ctx.movements.blocksCantBreak.add(ctx.mcData.blocksByName.spawner.id)
  const enter = async () => {
    await toNether(ctx)
    // a jump across a gap that falls short ends far below
    ctx.movements.allowParkour = false
    ctx.movements.blocksToAvoid.add(portal)
  }
  try {
    if (ctx.dimension() === 'nether') {
      ctx.movements.blocksToAvoid.add(portal)
      ctx.movements.allowParkour = false
    }
    return await stage(ctx, enter, ...args)
  } finally {
    ctx.movements.blocksToAvoid.delete(portal)
    ctx.movements.allowParkour = allowParkour
  }
}

// A ghast's fireball can be sent back, whatever we are busy with.
function watchFireballs (ctx) {
  const { bot } = ctx
  const far = new Map() // how far each was on the last tick: only those coming matter
  const tick = () => {
    if (!bot.entity || ctx.dimension() !== 'nether') return
    const eye = bot.entity.position.offset(0, 1.6, 0)
    for (const ball of Object.values(bot.entities)) {
      if (ball.name !== 'fireball') continue
      const distance = ball.position.distanceTo(eye)
      const coming = distance < (far.get(ball.id) ?? Infinity)
      far.set(ball.id, distance)
      if (!coming || distance > 8) continue
      const ghast = bot.nearestEntity((e) => e.name === 'ghast')
      bot.lookAt(ghast ? ghast.position.offset(0, 2, 0) : ball.position, true)
      if (distance < 4.5) {
        bot.deactivateItem()
        bot.attack(ball)
      }
    }
  }
  bot.on('physicsTick', tick)
  return () => bot.removeListener('physicsTick', tick)
}

// for every stage that goes to or through the nether (lava is the business of hazards.js)
const batting = (stage) => async (ctx, ...args) => {
  const stop = watchFireballs(ctx)
  try {
    return await stage(ctx, ...args)
  } finally {
    stop()
  }
}

module.exports = { march, findFortress, castPortal: batting(castPortal), obsidian, buildPortal, toNether: batting(toNether), toOverworld: batting(toOverworld), blazeRods: batting(offPortal(blazeRods)), pearls: batting(offPortal(pearls)), barter: batting(offPortal(barter)), usePortal, NEIGHBOURS }
