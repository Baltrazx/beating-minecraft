// A world the bot cannot start in (open ocean, barren land without a single piece of wood) is
// replaced right away. That deletes the world, so every doubt counts for keeping it.
const fs = require('fs')
const path = require('path')
const { Vec3 } = require('vec3')
const { dataDir } = require('../../shared/config')
const log = require('../records/log')
const stats = require('../records/stats')
const memory = require('../records/memory')

const MINUTE = 60000
const YOUNG = 8 * MINUTE // only worlds younger than this are judged
const CHECKS = [1 * MINUTE, 2.5 * MINUTE] // both must agree
const CAP = 2 // replaced for this reason at most that often ...
const CAP_WINDOW = 24 * 60 * MINUTE // ... per day

const RADIUS = 80
const STEP = 8
const WET = /^(water|kelp|kelp_plant|seagrass|tall_seagrass|bubble_column|ice|packed_ice|blue_ice)$/
// ground where nothing to start with grows
const BARREN = /sand$|sandstone|terracotta|^(gravel|snow|snow_block|powder_snow|magma_block)$/
// any of these within sight and there is something to work with: trees, villages, wrecks
const HOPE = /_log$|_wood$|_stem$|_planks$|_bed$|^hay_block$|chest$/

const file = path.join(dataDir, 'badworld.json')
const resets = () => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).filter((t) => Date.now() - t < CAP_WINDOW) } catch (err) {
    // an unreadable record must not lift the cap
    return err.code === 'ENOENT' ? [] : new Array(CAP).fill(Date.now())
  }
}

// What the loaded surroundings look like. null if not enough of them is there to judge.
function survey (bot) {
  const me = bot.entity.position.floored()
  let total = 0
  let loaded = 0
  let wet = 0
  let barren = 0
  for (let x = -RADIUS; x <= RADIUS; x += STEP) {
    for (let z = -RADIUS; z <= RADIUS; z += STEP) {
      total++
      for (let y = 200; y > 30; y--) {
        const block = bot.blockAt(new Vec3(me.x + x, y, me.z + z), false)
        if (!block) break
        if (/air$/.test(block.name)) continue
        // plants, snow layers and the like say nothing about the ground
        if (block.boundingBox !== 'block' && !WET.test(block.name) && !/leaves/.test(block.name)) continue
        loaded++
        if (WET.test(block.name)) wet++
        else if (BARREN.test(block.name)) barren++
        break
      }
    }
  }
  if (loaded < total * 0.8) return null
  const ids = Object.values(bot.registry.blocksByName).filter((b) => HOPE.test(b.name)).map((b) => b.id)
  const hope = bot.findBlocks({ matching: ids, maxDistance: RADIUS + 16, count: 1 }).length > 0
  return { wet: wet / loaded, barren: (wet + barren) / loaded, hope }
}

// why this place is hopeless, or null
function verdict (found) {
  if (!found || found.hope) return null
  if (found.wet >= 0.9) return 'nothing but water around'
  if (found.barren >= 0.97) return 'barren land without any wood'
  return null
}

// Everything besides the landscape that has to hold. Returns why the world must be kept, or null.
function keep (ctx, { enabled, now = Date.now() }) {
  const { world, run } = stats.stats
  if (!enabled) return 'resets are disabled'
  // only a world this bot made itself: without a seed it may be anyone's, and old
  if (!world.seed || world.resetting) return 'not a world I made'
  if (!(now - world.since < YOUNG)) return 'the world is not new'
  if (memory.get('reached')?.length || memory.get('life')?.length || run.stage > 0 ||
    ['spawnBed', 'portalSite', 'netherPortal', 'endPortal', 'castSite', 'fortress'].some((k) => memory.get(k))) return 'something was achieved here'
  if (ctx.bot.inventory.slots.some((i) => i && /_log$|_wood$|_stem$|_planks$|^stick$|cobble|pickaxe|sword|_axe$|ingot|diamond/.test(i.name))) return 'I have something to start with'
  if (ctx.dimension() !== 'overworld') return 'not in the overworld'
  if (Object.keys(ctx.bot.players).some((name) => name !== ctx.bot.username)) return 'somebody else is here'
  if (resets().length >= CAP) return 'replaced enough worlds for today'
  return null
}

// per life: look twice in the first minutes of a fresh world, call replace(why) if both say hopeless
function watch (ctx, { enabled, replace }) {
  if (!enabled) return
  const age = Date.now() - stats.stats.world.since
  if (age >= YOUNG) return
  let seen = 0
  const check = (last) => {
    if (ctx.aborted || keep(ctx, { enabled })) return
    let why
    try {
      why = verdict(survey(ctx.bot))
    } catch (err) {
      return log.warn(`Looking around: ${err.message}`)
    }
    if (!why) return
    if (++seen < CHECKS.length || !last) return
    fs.mkdirSync(dataDir, { recursive: true })
    // counted before it happens: a crash on the way must not allow a loop
    fs.writeFileSync(file, JSON.stringify([...resets(), Date.now()]))
    replace(`This is no place to start, ${why}: creating a new world`)
  }
  CHECKS.forEach((at, i) => setTimeout(check, Math.max(5000 * (i + 1), at - age), i === CHECKS.length - 1).unref())
}

module.exports = { watch, survey, verdict, keep }
