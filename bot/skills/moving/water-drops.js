// Planned water-bucket drops: the path search may jump off a cliff, pillar or ravine wall when
// that beats walking, digging or climbing down. The catch itself is done by water-bucket.js, which pours
// water under any long fall and walks off the edge (mlg.leap); the search plans the drop
// (bucketDrop in pathfinder/search/search.js), here it is checked and carried out.

const MIN = 5 // lower drops are walked, or hurt so little that water is not worth it
const MAX = 40 // the catch has proven itself far higher, but a planned jump need not test that
const MIN_HEALTH = 14
const HARMFUL = /lava|fire|magma|cactus|campfire|sweet_berry|pointed_dripstone|powder_snow/
const CATCHES = /water|seagrass|kelp|vine|ladder|scaffolding|cobweb|bubble/ // water would end up elsewhere

const hasBucket = (bot) => bot.inventory.items().some((i) => i.name === 'water_bucket')
const feet = (bot) => bot.entity.position.offset(0, 0.2, 0).floored()
const hostile = (bot, at, range) => Object.values(bot.entities)
  .some((e) => e.type === 'hostile' && e.position.distanceTo(at) < range)

// Is this a moment to risk it at all?
function fit (ctx) {
  const { bot } = ctx
  return ctx.dimension() === 'overworld' && bot.game.gameMode === 'survival' && !ctx.boating &&
    !(Date.now() < ctx.noDropUntil) && !ctx.emergency && bot.health >= MIN_HEALTH &&
    !bot.entity.isInWater && !(bot.player?.ping > 500) && hasBucket(bot) &&
    !hostile(bot, bot.entity.position, 12)
}

// Where stepping from `cell` to the side leads: { to, height } if that is a safe drop.
function landing (bot, cell, [dx, dz]) {
  let p = cell.offset(dx, 0, dz)
  const clear = (b) => b && b.boundingBox === 'empty' && !HARMFUL.test(b.name) && !CATCHES.test(b.name)
  if (!clear(bot.blockAt(p, false)) || !clear(bot.blockAt(p.offset(0, 1, 0), false))) return null
  for (let height = 0; height <= MAX; height++, p = p.offset(0, -1, 0)) {
    const under = bot.blockAt(p.offset(0, -1, 0), false)
    if (!under || HARMFUL.test(under.name) || CATCHES.test(under.name)) return null
    if (under.boundingBox !== 'block') {
      if (under.boundingBox !== 'empty') return null
      continue
    }
    // only onto a whole block: on slabs, fences and the like the water goes astray
    const [s] = under.shapes
    if (height < MIN || under.shapes.length !== 1 || s[0] > 0 || s[2] > 0 || s[3] < 1 || s[4] !== 1 || s[5] < 1) return null
    for (let x = -1; x <= 1; x++) {
      for (let z = -1; z <= 1; z++) {
        for (const y of [-1, 0, 1]) if (HARMFUL.test(bot.blockAt(p.offset(x, y, z), false)?.name)) return null
      }
    }
    // lava behind a thin floor or a step away: one hole or one missed step, and it is over
    for (let x = -3; x <= 3; x++) {
      for (let z = -3; z <= 3; z++) {
        for (let y = -3; y <= 1; y++) if (bot.blockAt(p.offset(x, y, z), false)?.name === 'lava') return null
      }
    }
    return { to: p, height }
  }
  return null
}

async function until (ctx, check, ms) {
  const end = Date.now() + ms
  while (!check() && Date.now() < end && !ctx.aborted && ctx.bot.health > 0) await new Promise((resolve) => setTimeout(resolve, 50))
  return check()
}

// water-bucket.js gives up on the water after a few tries; on a slow server one more gets it back.
async function scoop (ctx) {
  const { bot } = ctx
  const water = bot.findBlock({ matching: (b) => b.name === 'water' && b.metadata === 0, maxDistance: 4 })
  const empty = ctx.item('bucket')
  if (!water || !empty) return
  await bot.equip(empty, 'hand')
  await bot.lookAt(water.position.offset(0.5, 0.5, 0.5), true)
  bot.activateItem()
  await until(ctx, () => hasBucket(bot), 2500)
}

// Carry out a planned drop from where the bot stands. Whatever goes wrong rules out drops for
// a while, so that the next plan takes the long way instead of trying again and again.
async function jump (ctx, drop) {
  const { bot } = ctx
  const ready = () => fit(ctx) && feet(bot).equals(drop.cell) && landing(bot, drop.cell, drop.side)?.height === drop.height
  const refuse = () => { ctx.noDropUntil = Date.now() + 30000 }
  bot.pathfinder.setGoal(null)
  bot.clearControlStates()
  // not a landing to jump for: the next plan must not offer it again
  if (!landing(bot, drop.cell, drop.side)) ctx.blacklist.add(`drop${drop.cell}${drop.side}`)
  if (!ready()) return refuse()
  await bot.equip(bot.inventory.items().find((i) => i.name === 'water_bucket'), 'hand') // into the hotbar
  const { center } = require('../building/shelter') // shelter depends on the walking, which depends on this file
  await center(ctx)
  if (!await until(ctx, () => bot.entity.onGround, 1000) || !ready()) return refuse()
  const health = bot.health
  ctx.think(`Dropping ${drop.height} blocks with the water bucket`)
  ctx.dropping = true // the fall log says this one was meant
  try {
    await ctx.mlg.leap(drop.side)
  } finally {
    ctx.dropping = false
  }
  if (!hasBucket(bot) && bot.health > 0) await scoop(ctx)
  const down = bot.entity.position.y < drop.cell.y - drop.height + 1.5
  if (down && hasBucket(bot) && bot.health >= health - 1) return
  ctx.noDropUntil = Date.now() + 600000
  ctx.blacklist.add(`drop${drop.cell}${drop.side}`)
  ctx.think(`The water drop went wrong (${!down ? 'did not get down' : !hasBucket(bot) ? 'bucket lost' : 'took damage'}), no more for now`)
}

module.exports = { jump, fit }
