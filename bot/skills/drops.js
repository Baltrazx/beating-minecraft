// Planned water-bucket drops: the path search may jump off a cliff, pillar or ravine wall when
// that beats walking, digging or climbing down. The catch itself is done by mlg.js, which pours
// water under any long fall; here the drop is planned, and the bot walks off the right edge.
const { Vec3 } = require('vec3')
const Move = require('mineflayer-pathfinder/lib/move')

const MIN = 5 // lower drops are walked, or hurt so little that water is not worth it
const MAX = 40 // the catch has proven itself far higher, but a planned jump need not test that
// in walking steps of one block: getting the bucket out, falling and scooping takes about 3 s,
// the rest is the price of the risk
const COST = 24
const PER_BLOCK = 0.2
const LETHAL = 30 // extra where a missed catch would kill
const MIN_HEALTH = 14
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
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
    return { to: p, height }
  }
  return null
}

// Add the drop to the moves the pathfinder knows. Only while ctx.mayDrop: whoever does not
// carry the drop out must not be handed one.
function install (ctx) {
  const { bot, movements } = ctx
  // our own pathfinder plans drops itself (context.js tells it when)
  if (movements.plansDrops || !movements.getNeighbors) return
  movements.plansDrops = true
  const neighbors = movements.getNeighbors.bind(movements)
  let checked = 0
  let ok = false
  movements.getNeighbors = (node) => {
    const found = neighbors(node)
    if (!ctx.mayDrop) return found
    if (Date.now() - checked > 500) {
      checked = Date.now()
      ok = fit(ctx)
    }
    if (!ok || node.toPlace?.length || !movements.getBlock(node, 0, -1, 0).physical || movements.getBlock(node, 0, 0, 0).liquid) return found
    const cell = new Vec3(node.x, node.y, node.z)
    for (const side of SIDES) {
      if (movements.getBlock(node, side[0], -1, side[1]).physical) continue
      const land = landing(bot, cell, side)
      if (!land || ctx.blacklist.has(`drop${cell}${side}`) || hostile(bot, land.to, 8)) continue
      const cost = COST + land.height * PER_BLOCK + (land.height - 3 >= bot.health ? LETHAL : 0)
      const move = new Move(land.to.x, land.to.y, land.to.z, node.remainingBlocks, cost)
      move.drop = { cell, side, height: land.height }
      found.push(move)
    }
    return found
  }
}

async function until (ctx, check, ms) {
  const end = Date.now() + ms
  while (!check() && Date.now() < end && !ctx.aborted && ctx.bot.health > 0) await new Promise((resolve) => setTimeout(resolve, 50))
  return check()
}

// Walk off the edge and hold the middle of the column below.
async function stepOff (ctx, { cell, side, height }) {
  const { bot } = ctx
  const mid = cell.offset(side[0] + 0.5, 0, side[1] + 0.5)
  const clamp = (v) => Math.max(-0.12, Math.min(0.12, v))
  let left = false
  const steer = () => {
    const { position, velocity, onGround } = bot.entity
    if (onGround) return
    if (!left) {
      left = true
      bot.setControlState('forward', false)
    }
    velocity.x = clamp((mid.x - position.x) * 0.4)
    velocity.z = clamp((mid.z - position.z) * 0.4)
  }
  bot.on('physicsTick', steer)
  try {
    await bot.look(Math.atan2(-side[0], -side[1]), 0, true)
    bot.setControlState('forward', true)
    if (!await until(ctx, () => left, 2000)) return
    await until(ctx, () => bot.entity.onGround && bot.entity.position.y < cell.y - height + 1.5, 10000)
    await until(ctx, () => !ctx.mlg.busy, 15000)
  } finally {
    bot.removeListener('physicsTick', steer)
    bot.setControlState('forward', false)
  }
}

// mlg.js gives up on the water after a few tries; on a slow server one more gets it back.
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
  if (!ready()) return refuse()
  await bot.equip(bot.inventory.items().find((i) => i.name === 'water_bucket'), 'hand') // into the hotbar
  const { center } = require('./shelter') // shelter depends on the walking, which depends on this file
  await center(ctx)
  if (!await until(ctx, () => bot.entity.onGround, 1000) || !ready()) return refuse()
  const health = bot.health
  ctx.think(`Dropping ${drop.height} blocks with the water bucket`)
  await stepOff(ctx, drop)
  if (!hasBucket(bot) && bot.health > 0) await scoop(ctx)
  const down = bot.entity.position.y < drop.cell.y - drop.height + 1.5
  if (down && hasBucket(bot) && bot.health >= health - 1) return
  ctx.noDropUntil = Date.now() + 600000
  ctx.blacklist.add(`drop${drop.cell}${drop.side}`)
  ctx.think(`The water drop went wrong (${!down ? 'did not get down' : !hasBucket(bot) ? 'bucket lost' : 'took damage'}), no more for now`)
}

module.exports = { install, jump, landing, fit }
