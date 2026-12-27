const { Vec3 } = require('vec3')
const { HORIZONTAL, isLiquid, canStand } = require('./cells')
const { chamber } = require('./trial-chamber')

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

const castCount = (ctx, site) => CAST.filter(([x, y]) => ctx.bot.blockAt(site.cell(x, y, 0))?.name === 'obsidian').length

module.exports = { DIRECTIONS, WALL, FULL, STEP, INNER, CAST, frameSite, castCount, sees, lavaSources, scoopSpots, findCastSite }
