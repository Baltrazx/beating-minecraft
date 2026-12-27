// The water bucket "MLG": pour water just before hitting the ground, land in it, scoop it up again.
// It works as a rescue for any long fall in the Overworld, and as a deliberate way down.
// Never in the Nether, water evaporates there. In the End only while the dragon fight asks for it
// (ctx.mlgInEnd): thrown off by the dragon is such a fall.
const { Vec3 } = require('vec3')

const DEEP = 4 // drops up to this are not worth the water
const MAX_DOWN = 80 // deliberate drops
const SCAN = 130
const CLICK = 4.1 // eyes to the block looked at; the server's reach is 4.5
const SPEED = 2.2 // near the ground never faster than this per tick, or the moment to click is skipped
const EYE = 1.27 // sneaking

// these end a fall by themselves
const SOFT = /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass|cobweb|powder_snow)$/
const HARMFUL = /lava|fire|magma|cactus|campfire|sweet_berry|pointed_dripstone|powder_snow/
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]

const top = (b) => b.position.y + Math.max(0, ...b.shapes.map((s) => s[4]))
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

// What the bot would hit first: the highest surface under any corner of its box.
function groundBelow (bot, pos, width = 0.299) {
  let best = null
  for (const [ox, oz] of [[0, 0], [-width, -width], [width, -width], [-width, width], [width, width]]) {
    const x = Math.floor(pos.x + ox)
    const z = Math.floor(pos.z + oz)
    const from = Math.floor(pos.y + 0.01)
    for (let y = from; y > from - SCAN; y--) {
      const block = bot.blockAt(new Vec3(x, y, z))
      if (!block) break
      const soft = SOFT.test(block.name)
      if (!soft && !block.shapes.length) continue
      const height = soft ? y + 1 : top(block)
      if (height > pos.y + 0.01) continue // beside the bot, not below
      if (!best || height > best.height + 1e-6) best = { block, height, soft }
      break
    }
  }
  return best
}

// The column to come down in, as its middle. Water lands in one block only, so a fall with a swing
// to it (off an edge at a run, knocked back) would end beside the water. The column the bot is
// over, or if that one ends in lava or in nothing, the nearest one under a corner of its box.
function column (bot, pos) {
  let best = null
  for (const [ox, oz] of [[0, 0], [-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]]) {
    const mid = new Vec3(Math.floor(pos.x + ox) + 0.5, pos.y, Math.floor(pos.z + oz) + 0.5)
    const ground = groundBelow(bot, mid, 0)
    if (!ground || HARMFUL.test(ground.block.name)) continue
    if (/lava/.test(bot.blockAt(new Vec3(mid.x, Math.floor(ground.height), mid.z).floored())?.name)) continue
    if (ox === 0 && oz === 0) return mid
    if (!best || mid.distanceTo(pos) < best.distanceTo(pos)) best = mid
  }
  return best
}

// The point on top of the ground block to look at. Fences, walls and panes are narrow: straight
// down, the eyes would look past them.
function aimAt ({ block, height }, pos) {
  const { x, z } = block.position
  const tops = block.shapes.filter((s) => block.position.y + s[4] > height - 0.001)
  let best = null
  // fences and walls stand one and a half high, but can only be looked at up to one
  const y = Math.min(height, block.position.y + 1)
  for (const [x0, , z0, x1, , z1] of tops) {
    const aim = new Vec3(clamp(pos.x, x + x0 + 0.02, x + x1 - 0.02), y, clamp(pos.z, z + z0 + 0.02, z + z1 - 0.02))
    if (!best || aim.distanceTo(pos) < best.distanceTo(pos)) best = aim
  }
  return best
}

function createMlg (ctx) {
  const { bot } = ctx
  let fall = null // the fall being watched
  let peak = null
  let busy = false // from the start of a rescue until the water is back

  const bucket = () => bot.inventory.items().find((i) => i.name === 'water_bucket')
  const allowed = () => bot.game.gameMode === 'survival' &&
    (ctx.dimension() === 'overworld' || (ctx.dimension() === 'end' && !!ctx.mlgInEnd?.()))

  // synchronous for the hotbar: there may be no time to wait
  function hold (item) {
    if (bot.heldItem?.name === item.name) return true
    if (item.slot >= bot.inventory.hotbarStart && item.slot < bot.inventory.hotbarStart + 9) {
      bot.setQuickBarSlot(item.slot - bot.inventory.hotbarStart)
      return bot.heldItem?.name === item.name
    }
    if (!fall.equipping) {
      const current = fall
      current.equipping = true
      bot.equip(item, 'hand').catch(() => {}).finally(() => { current.equipping = false })
    }
    return false
  }

  function takeOver () {
    ctx.think('Falling, about to put water under myself')
    if (!ctx.emergency) ctx.emergency = 'fall'
    bot.pathfinder.setGoal(null)
    bot.stopDigging()
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
    if (bot.usingHeldItem) bot.deactivateItem()
    bot.clearControlStates()
    // sneaking: water goes on top of slabs, stairs and leaves, not inside them
    bot.setControlState('sneak', true)
  }

  function release () {
    busy = false
    fall = null
    bot.setControlState('sneak', false)
    if (ctx.emergency === 'fall') ctx.emergency = null
  }

  // after each physics step: notice a fall, and keep it slow enough to react
  function watch () {
    if (ctx.aborted) return uninstall()
    const { entity } = bot
    if (!entity || !(bot.health > 0)) {
      if (busy) release()
      peak = null
      return
    }
    if (entity.onGround || entity.isInWater || entity.isInLava) {
      peak = null
      if (fall && !fall.landed) {
        fall.landed = true
        const done = fall
        // unless the server has put the bot back up meanwhile: then that is a new fall
        recover(done).catch((err) => ctx.log.warn(`MLG: ${err.message}`)).finally(() => { if (fall === done) release() })
      }
      return
    }
    peak = Math.max(peak ?? entity.position.y, entity.position.y)
    if (!fall) {
      if (busy || entity.velocity.y > -0.3 || !allowed() || !bucket()) return
      const ground = groundBelow(bot, entity.position)
      if (!ground || ground.soft) return
      const drop = peak - ground.height
      if (drop <= DEEP && drop - 3 < bot.health) return
      busy = true
      fall = { from: peak, clicked: false, landed: false }
      takeOver()
    }
    if (fall.landed) return
    // also after the click: the bot has to come down where the water is
    steer(fall.target ? fall.target.offset(0.5, 0, 0.5) : column(bot, entity.position))
    if (fall.clicked) return
    const item = bucket()
    if (item) hold(item)
    if (entity.velocity.y < -SPEED) {
      const ground = groundBelow(bot, entity.position)
      if (ground && entity.position.y - ground.height < 12) entity.velocity.y = -SPEED
    }
  }

  function steer (mid) {
    if (!mid) return
    const { position, velocity } = bot.entity
    velocity.x = clamp((mid.x - position.x) * 0.4, -0.15, 0.15)
    velocity.z = clamp((mid.z - position.z) * 0.4, -0.15, 0.15)
  }

  // Runs right after the position went out to the server, so the server judges the click from
  // exactly this spot, however slow the line is. Once only: a second use would scoop the water
  // straight back up.
  function click () {
    if (!fall || fall.clicked || fall.landed || bot.entity.onGround || !allowed()) return
    const pos = bot.entity.position
    const ground = groundBelow(bot, pos)
    if (!ground || ground.soft) return
    const item = bucket()
    // (after a repeated fall: water that is already there must not be scooped up again)
    if (!item || !hold(item) || (fall.target && source(fall.target))) return
    // straight down, or at the edge of a higher block that only a corner of the bot is over
    const aim = aimAt(ground, pos)
    if (!aim || pos.y + EYE - aim.y > CLICK) return
    // something else may have let go of it: without sneaking the water goes into a slab
    bot.setControlState('sneak', true)
    const dx = aim.x - pos.x
    const dz = aim.z - pos.z
    const flat = Math.hypot(dx, dz)
    bot.look(flat < 0.001 ? bot.entity.yaw : Math.atan2(-dx, -dz), Math.atan2(aim.y - pos.y - EYE, flat), true)
    fall.clicked = true
    fall.target = ground.block.position
    bot.activateItem()
    if (process.env.DEBUG) console.log('mlg click', (pos.y - ground.height).toFixed(2), 'v', bot.entity.velocity.y.toFixed(2), ground.block.name)
  }

  // A server that hiccups takes the fall for cheating ("moved too quickly"), puts the bot back
  // up and ignores the click, even one the bot has long landed from. It still counts the whole
  // height, so do it all again however little is left.
  function putBack () {
    if (!fall) return
    const ground = groundBelow(bot, bot.entity.position)
    if (!ground || ground.soft || bot.entity.position.y - ground.height < 0.5) return
    if (process.env.DEBUG) console.log('mlg put back', String(bot.entity.position))
    bot.setControlState('sneak', true)
    fall = { from: fall.from, target: fall.target, clicked: false, landed: false }
  }

  async function until (check, ms) {
    for (const end = Date.now() + ms; Date.now() < end;) {
      if (check()) return true
      if (ctx.aborted || !(bot.health > 0)) return false
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return check()
  }

  // our water: the source in the clicked column
  function source (target) {
    for (const dy of [1, 0, 2]) {
      const block = bot.blockAt(target.offset(0, dy, 0))
      if (block?.name === 'water' && block.metadata === 0) return block
      if (block?.getProperties?.().waterlogged === true) return block
    }
    return null
  }

  async function recover (done) {
    if (!done.clicked) return
    const stale = () => fall !== done
    // the server swaps the full bucket for an empty one: only then is the water really out
    const out = await until(() => stale() || (bot.heldItem?.name !== 'water_bucket' && source(done.target)), 2500)
    if (stale()) return
    if (!out) {
      if (process.env.DEBUG) console.log('mlg state', bot.heldItem?.name, ctx.count('water_bucket'), String(done.target), [0, 1, 2, 3].map((y) => bot.blockAt(done.target.offset(0, y, 0))?.name + ':' + bot.blockAt(done.target.offset(0, y, 0))?.metadata).join(' '), String(bot.entity.position))
      ctx.log.warn('MLG: no water was placed')
      return
    }
    for (let tries = 0; tries < 4; tries++) {
      const water = source(done.target)
      const empty = bot.inventory.items().find((i) => i.name === 'bucket' && i.slot === bot.inventory.hotbarStart + bot.quickBarSlot) ||
        bot.inventory.items().find((i) => i.name === 'bucket')
      if (stale()) return
      if (!water || !empty) break
      if (bot.heldItem?.name !== 'bucket') await bot.equip(empty, 'hand')
      const full = ctx.count('water_bucket')
      await bot.lookAt(water.position.offset(0.5, 0.5, 0.5), true)
      bot.activateItem()
      if (await until(() => ctx.count('water_bucket') > full, 2500)) return
    }
    ctx.log.warn('MLG: could not scoop the water back up')
  }

  // Where stepping off `cell` towards a side leads, if that is a place to drop to with water.
  function landing (cell, [dx, dz]) {
    let p = cell.offset(dx, 0, dz)
    const open = (b) => b && b.boundingBox === 'empty' && !HARMFUL.test(b.name)
    if (!open(bot.blockAt(p)) || !open(bot.blockAt(p.offset(0, 1, 0)))) return null
    for (let drop = 0; drop <= MAX_DOWN; drop++) {
      const under = bot.blockAt(p.offset(0, -1, 0))
      if (!under || HARMFUL.test(under.name)) return null
      const water = /^water$/.test(under.name)
      if (water || under.shapes.length) {
        const height = water ? p.y : top(under)
        const drops = cell.y - height
        if (drops <= DEEP || drops > MAX_DOWN) return null
        // fences and walls reach up into the cell above: the bot would stand outside the water
        if (height > p.y) return null
        // no lava next to where the bot ends up
        if (SIDES.some(([x, z]) => [0, -1].some((y) => /lava/.test(bot.blockAt(p.offset(x, y, z))?.name)))) return null
        return { to: p, drop: drops, water }
      }
      p = p.offset(0, -1, 0)
      // ladders, vines and the like would catch the bot halfway with water in the wrong place
      const here = bot.blockAt(p)
      if (/vine|ladder|scaffolding/.test(here?.name)) return null
    }
    return null
  }

  // the nearest edge to jump from, on the level the bot stands on
  function edges (radius) {
    const start = bot.entity.position.offset(0, 0.2, 0).floored()
    const free = (p) => [0, 1].every((y) => bot.blockAt(p.offset(0, y, 0))?.boundingBox === 'empty')
    const stand = (p) => free(p) && bot.blockAt(p.offset(0, -1, 0))?.boundingBox === 'block' && !HARMFUL.test(bot.blockAt(p.offset(0, -1, 0)).name)
    const queue = [start]
    const seen = new Set([`${start}`])
    const found = []
    while (queue.length) {
      const cell = queue.shift()
      for (const side of SIDES) {
        const next = cell.offset(side[0], 0, side[1])
        const land = landing(cell, side)
        if (land) found.push({ cell, side, ...land })
        if (seen.has(`${next}`) || Math.abs(next.x - start.x) > radius || Math.abs(next.z - start.z) > radius || !stand(next)) continue
        seen.add(`${next}`)
        queue.push(next)
      }
    }
    return found
  }

  // walk over the edge and hold the middle of the column below
  async function stepOff (edge) {
    const mid = edge.cell.offset(edge.side[0] + 0.5, 0, edge.side[1] + 0.5)
    let left = false
    const steer = () => {
      const { position, velocity, onGround } = bot.entity
      if (onGround) return
      if (!left) {
        left = true
        bot.setControlState('forward', false)
      }
      velocity.x = clamp((mid.x - position.x) * 0.4, -0.12, 0.12)
      velocity.z = clamp((mid.z - position.z) * 0.4, -0.12, 0.12)
    }
    bot.on('physicsTick', steer)
    try {
      await bot.look(Math.atan2(-edge.side[0], -edge.side[1]), 0, true)
      bot.setControlState('forward', true)
      if (!await until(() => left, 2000)) return false
      await until(() => bot.entity.onGround || bot.entity.isInWater, 10000)
      await until(() => !busy, 15000)
      return bot.entity.position.y < edge.cell.y - DEEP + 1
    } finally {
      bot.removeListener('physicsTick', steer)
      bot.setControlState('forward', false)
    }
  }

  // Get down the quick way. False if there is no good place for it; then climb down instead.
  async function down ({ radius = 5, minDrop = DEEP } = {}) {
    if (!allowed() || busy || bot.entity.isInWater) return false
    if (!await until(() => bot.entity.onGround, 2000)) return false
    const { goto } = require('./move')
    const { center } = require('../building/shelter')
    const here = bot.entity.position
    const list = edges(radius)
      .filter((e) => e.drop > minDrop && (e.water || bucket()))
      // near first, then the shorter drop
      .sort((a, b) => a.cell.distanceTo(here) * 4 + a.drop * 0.2 - b.cell.distanceTo(here) * 4 - b.drop * 0.2)
    const edge = list[0]
    if (!edge) return false
    const item = bucket()
    if (item) {
      await bot.equip(item, 'hand')
      // into the hotbar, where it can be picked up again within a tick
    }
    bot.pathfinder.setGoal(null)
    if (!bot.entity.position.offset(0, 0.2, 0).floored().equals(edge.cell)) {
      try {
        await goto(ctx, new ctx.goals.GoalBlock(edge.cell.x, edge.cell.y, edge.cell.z), { timeout: 15000, interruptible: false })
      } catch (err) {
        if (err instanceof ctx.Abort) throw err
        return false
      }
    }
    bot.pathfinder.setGoal(null)
    bot.clearControlStates()
    await center(ctx)
    await ctx.checkpoint()
    if (!bot.entity.position.offset(0, 0.2, 0).floored().equals(edge.cell) || !landing(edge.cell, edge.side)) return false
    ctx.think(`Jumping down ${Math.round(edge.drop)} blocks${edge.water ? ' into water' : ', breaking the fall with water'}`)
    return stepOff(edge)
  }

  // Off the edge of the block the bot stands on, towards `side` ([dx, dz]), however high it is:
  // the water takes the fall. False without water or where no fall is caught.
  async function leap (side) {
    if (!allowed() || busy || !bucket() || !bot.entity.onGround) return false
    await bot.equip(bucket(), 'hand')
    return stepOff({ cell: bot.entity.position.offset(0, 0.2, 0).floored(), side })
  }

  function uninstall () {
    bot.removeListener('physicsTick', watch)
    bot.removeListener('move', click)
    bot.removeListener('forcedMove', putBack)
    bot.removeListener('death', onDeath)
  }
  const onDeath = () => { if (busy) release() }
  bot.on('physicsTick', watch)
  bot.on('move', click)
  bot.on('forcedMove', putBack)
  bot.on('death', onDeath)

  return { down, leap, uninstall, get busy () { return busy } }
}

module.exports = { createMlg, groundBelow }
