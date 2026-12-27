// Two of the end crystals sit behind iron bars no arrow gets through. To open such a cage the bot
// builds a column next to the obsidian pillar, breaks the bars on the side that faces the island,
// takes the column down again and shoots from far away like at the others. The crystal itself is
// never touched: it explodes, and that must not happen anywhere near the bot.
const { Vec3 } = require('vec3')
const { tryGoto } = require('../../skills/moving/move')
const { collect } = require('../../skills/gathering/collect')
const { equip, best } = require('../../skills/crafting/inventory')

// end stone and obsidian stand up to the dragon's wings, cobblestone does not
const BLOCKS = ['end_stone', 'cobblestone', 'cobbled_deepslate', 'netherrack', 'blackstone', 'basalt', 'dirt']
const SPARE = 10
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
const UP = new Vec3(0, 1, 0)

const centreOf = (crystal) => crystal.position.floored()

// the heights at which there are bars on this side of the cage
function barsOn (ctx, crystal, side) {
  const face = centreOf(crystal).plus(side.scaled(2))
  const found = []
  for (let dy = -3; dy <= 3; dy++) {
    if (ctx.bot.blockAt(face.offset(0, dy, 0))?.name === 'iron_bars') found.push(face.y + dy)
  }
  return found
}

// the three columns in the middle of one side, but for the roof
function window_ (ctx, crystal, side, floor) {
  const face = centreOf(crystal).plus(side.scaled(2))
  const across = new Vec3(side.z, 0, side.x)
  const cells = []
  for (let y = floor + 2; y >= floor; y--) {
    for (const k of [0, 1, -1]) cells.push(new Vec3(face.x + across.x * k, y, face.z + across.z * k))
  }
  return cells
}

// the side that has been broken open, if one has
function openSide (ctx, crystal) {
  const all = SIDES.map((side) => barsOn(ctx, crystal, side))
  const floor = Math.min(...all.flat())
  if (floor === Infinity) return null
  return SIDES.find((side) => window_(ctx, crystal, side, floor).every((p) => ctx.bot.blockAt(p)?.name !== 'iron_bars'))
}

const caged = (ctx, crystal) => SIDES.some((side) => barsOn(ctx, crystal, side).length) && !openSide(ctx, crystal)

// height a player stands at, seen from below the cage
function footing (ctx, x, z, from) {
  for (let y = from; y > 40; y--) {
    if (ctx.bot.blockAt(new Vec3(x, y, z))?.boundingBox === 'block') return y + 1
  }
  return null
}

// Where to build: on the side towards the middle of the island, where there is room to shoot from.
function plan (ctx, crystal) {
  const centre = centreOf(crystal)
  const sides = [...SIDES].sort((a, b) => (b.x * -centre.x + b.z * -centre.z) - (a.x * -centre.x + a.z * -centre.z))
  for (const side of sides) {
    const bars = barsOn(ctx, crystal, side)
    if (!bars.length) continue
    const floor = Math.min(...bars)
    // one block away from the bars, right against the pillar
    const column = centre.plus(side.scaled(3))
    const ground = footing(ctx, column.x, column.z, floor - 1)
    if (ground !== null) return { side, floor, column: new Vec3(column.x, ground, column.z), height: floor - ground }
  }
}

const blocks = (ctx) => ctx.count(BLOCKS)

// end stone lies all around
async function ensureBlocks (ctx, n) {
  if (blocks(ctx) >= n) return
  ctx.think(`I need ${n} blocks to build up to the cage`)
  await collect(ctx, ['end_stone'], BLOCKS, n + SPARE, { maxSeconds: 180 })
}

// Walk the last bit by hand, sneaking: to the very middle of a cell, and over no edge.
async function centre (ctx, x, z) {
  const { bot } = ctx
  bot.setControlState('sneak', true)
  try {
    for (let i = 0; i < 60; i++) {
      const me = bot.entity.position
      const dist = Math.hypot(x - me.x, z - me.z)
      if (dist < 0.15) return true
      await bot.look(Math.atan2(me.x - x, me.z - z), 0, true)
      bot.setControlState('forward', dist > 0.35 || i % 2 === 0)
      await ctx.sleep(50)
    }
    return Math.hypot(x - bot.entity.position.x, z - bot.entity.position.z) < 0.3
  } finally {
    bot.setControlState('forward', false)
  }
}

// Jump and put a block under the feet. Returns whether the bot now stands one higher.
async function raise (ctx) {
  const { bot } = ctx
  const item = BLOCKS.map((n) => ctx.item(n)).find(Boolean)
  if (!item) return false
  if (bot.heldItem?.name !== item.name) await bot.equip(item, 'hand')
  const at = bot.entity.position.clone()
  const below = bot.blockAt(at.offset(0, -0.5, 0))
  if (below?.boundingBox !== 'block') return false
  await bot.look(bot.entity.yaw, -Math.PI / 2, true)
  bot.setControlState('jump', true)
  try {
    for (let i = 0; i < 10 && bot.entity.position.y < at.y + 1.05; i++) await bot.waitForTicks(1)
    await bot.placeBlock(below, UP)
  } catch (err) {
    ctx.log.debug?.(err.message)
  } finally {
    bot.setControlState('jump', false)
  }
  for (let i = 0; i < 10 && !bot.entity.onGround; i++) await bot.waitForTicks(1)
  return bot.entity.position.y > at.y + 0.8
}

// Break the block under the feet and drop one down, as long as something solid is under that.
async function lower (ctx) {
  const { bot } = ctx
  const under = bot.blockAt(bot.entity.position.offset(0, -0.5, 0))
  if (!under || under.boundingBox !== 'block' || bot.blockAt(under.position.offset(0, -1, 0))?.boundingBox !== 'block') return false
  const tool = bot.pathfinder.bestHarvestTool(under)
  if (tool) await bot.equip(tool, 'hand')
  await bot.dig(under, true)
  for (let i = 0; i < 20 && !(bot.entity.onGround && bot.entity.position.y < under.position.y + 0.5); i++) await bot.waitForTicks(1)
  return true
}

// Down from the column in one go: off its side, water-bucket.js pours the water under the bot and takes it
// back. False if there is no bucket or no place to jump to.
async function jumpDown (ctx, side, ground) {
  const { bot } = ctx
  if (!ctx.item('water_bucket') || bot.entity.position.y - ground < 6) return false
  // next to the column, on the side away from the pillar
  const column = bot.entity.position.floored()
  const cell = column.plus(side)
  let y = column.y
  while (y > ground - 3 && bot.blockAt(new Vec3(cell.x, y - 1, cell.z))?.boundingBox === 'empty') y--
  if (column.y - y < 6 || column.y - y > 40) return false
  bot.setControlState('sneak', false)
  return ctx.mlg.leap([side.x, side.z])
}

// A fireball's cloud on the column: it is flat, so a block or two up or down is out of it.
async function evade (ctx, floor) {
  const { bot } = ctx
  const inCloud = () => Object.values(bot.entities).find((e) => {
    if (e.name !== 'area_effect_cloud') return false
    const me = bot.entity.position
    return Math.hypot(e.position.x - me.x, e.position.z - me.z) < (e.metadata?.[8] ?? 3) + 0.3 &&
      e.position.y > me.y - 0.6 && e.position.y < me.y + 1.9
  })
  for (let i = 0; i < 4; i++) {
    const cloud = inCloud()
    if (!cloud) return
    ctx.think('Getting out of the breath on the column')
    if (cloud.position.y < bot.entity.position.y + 0.4 && bot.entity.position.y < floor + 1.5) {
      if (!await raise(ctx)) return
    } else if (!await lower(ctx)) return
  }
}

// A fireball's cloud lies where the column would go: walking in would only mean running out again.
function smoked (ctx, crystal) {
  const way = plan(ctx, crystal)
  return !!way && Object.values(ctx.bot.entities).some((e) => e.name === 'area_effect_cloud' &&
    Math.hypot(e.position.x - way.column.x - 0.5, e.position.z - way.column.z - 0.5) < (e.metadata?.[8] ?? 3) + 1.5)
}

// Open the cage of this crystal. `danger` is the fight's watch on what cannot wait, `stop` says
// that there is something better to do (only asked while still on the ground).
async function breach (ctx, crystal, danger, stop) {
  const { bot } = ctx
  const alive = () => !!bot.entities[crystal.id]
  const way = plan(ctx, crystal)
  if (!way) return false
  const { side, floor, column } = way
  await ensureBlocks(ctx, way.height + SPARE)
  ctx.think('Going to the pillar with the caged crystal')
  const watch = setInterval(() => { if (stop()) bot.pathfinder.setGoal(null) }, 200)
  try {
    await tryGoto(ctx, new ctx.goals.GoalBlock(column.x, column.y, column.z), { timeout: 45000, interruptible: false })
  } finally {
    clearInterval(watch)
  }
  if (stop() || danger.active || !alive()) return false
  if (Math.hypot(column.x + 0.5 - bot.entity.position.x, column.z + 0.5 - bot.entity.position.z) > 1.5 ||
    Math.abs(bot.entity.position.y - column.y) > 2) {
    throw new Error('Cannot get to the foot of the pillar')
  }
  const wait = async () => {
    while (danger.active) await ctx.sleep(100)
  }
  const start = Math.floor(bot.entity.position.y + 0.01)
  // from here on a step aside is a fall: nothing may walk the bot anywhere
  danger.aloft = true
  try {
    if (!await centre(ctx, column.x + 0.5, column.z + 0.5)) return false
    ctx.think(`Building up to the cage, ${floor - start} blocks`)
    let failed = 0
    while (Math.floor(bot.entity.position.y + 0.01) < floor && failed < 5) {
      await ctx.checkpoint()
      await wait()
      await evade(ctx, floor)
      if (!alive() || bot.health < 10) break
      // knocked off
      if (Math.hypot(column.x + 0.5 - bot.entity.position.x, column.z + 0.5 - bot.entity.position.z) > 0.6) break
      failed = await raise(ctx) ? 0 : failed + 1
    }
    if (alive() && Math.floor(bot.entity.position.y + 0.01) === floor && bot.health >= 10) {
      ctx.think('Breaking the iron bars')
      const pickaxe = best(ctx, 'pickaxe')
      for (const cell of window_(ctx, crystal, side, floor)) {
        await ctx.checkpoint()
        await wait()
        // moved away from the bars' height: they can still be reached from a block higher or lower
        await evade(ctx, floor)
        if (bot.health < 8 || Math.abs(bot.entity.position.y - floor) > 2.5) break
        const block = bot.blockAt(cell)
        if (block?.name !== 'iron_bars') continue
        if (pickaxe && bot.heldItem?.name !== pickaxe.name) await equip(ctx, pickaxe.name)
        await bot.dig(block, true).catch((err) => ctx.log.warn(`Iron bars: ${err.message}`))
      }
    }
    await wait()
    ctx.think('Climbing back down')
    // the quick way: water under the feet first, then over the edge and into it
    danger.jumping = true
    try {
      if (await jumpDown(ctx, side, start)) return !!openSide(ctx, crystal)
    } finally {
      danger.jumping = false
    }
    bot.setControlState('sneak', true)
    for (let i = 0; i < 60 && bot.entity.position.y > start + 0.5; i++) {
      await ctx.checkpoint()
      await wait()
      if (!bot.entity.onGround) {
        await ctx.sleep(100)
        continue
      }
      if (!await lower(ctx)) break
    }
  } finally {
    danger.aloft = false
    bot.clearControlStates()
  }
  return !!openSide(ctx, crystal)
}

module.exports = { breach, smoked, caged, openSide, ensureBlocks, jumpDown }
