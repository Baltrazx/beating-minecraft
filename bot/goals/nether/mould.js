// The mould of the portal: made ready, filled with lava and water, lit.
const { Vec3 } = require('vec3')
const { NEIGHBOURS } = require('../../skills/moving/move')
const { placeAt } = require('../../skills/building/build')
const { equip } = require('../../skills/crafting/inventory')
const { fillWater } = require('../../skills/gathering/water')
const { rethrowAbort } = require('../../abort')
const { filler } = require('./cells')
const { WALL, FULL, STEP, INNER, CAST, castCount } = require('./cast-site')
const { stepOff, inch, toStep, clearCell } = require('./at-site')
const { until, useOn, scoopLava, takeWater } = require('./buckets')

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

module.exports = { prepareSite, castBlock, raiseWall, castTop, fastCast, lightSite }
