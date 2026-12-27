const { goto } = require('../moving/move')
const { placeNearby, flooded, getDry } = require('../building/build')
const { craft, ensurePlanks, isPlank } = require('./craft')
const { dig, pickup } = require('../gathering/dig')
const { collect } = require('../gathering/collect')
const containers = require('../../records/containers')

async function furnaceBlock (ctx) {
  const { bot, mcData } = ctx
  const me = bot.entity.position
  const found = bot.findBlocks({ matching: mcData.blocksByName.furnace.id, maxDistance: 16, count: 8 })
    .filter((p) => !flooded(bot, p))
    .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
    .map((p) => bot.blockAt(p))[0]
  if (found) {
    await getDry(ctx)
    await goto(ctx, new ctx.goals.GoalNear(found.position.x, found.position.y, found.position.z, 2), { timeout: 20000 })
    return bot.blockAt(found.position)
  }
  if (!ctx.item('furnace')) {
    if (ctx.count(['cobblestone', 'cobbled_deepslate']) < 8) {
      await collect(ctx, ['stone', 'cobblestone', 'deepslate'], ['cobblestone', 'cobbled_deepslate'], 8, { depth: 50 })
    }
    await craft(ctx, 'furnace')
  }
  return placeNearby(ctx, 'furnace')
}

// More than 8 items are spread over two or three furnaces, which work at the same time. Extra
// ones are only built from stone that is already in the bag.
async function furnaces (ctx, count) {
  const { bot, mcData } = ctx
  const wanted = count > 16 ? 3 : count > 8 ? 2 : 1
  const blocks = [await furnaceBlock(ctx)]
  const known = bot.findBlocks({ matching: mcData.blocksByName.furnace.id, maxDistance: 6, count: 3 })
  for (const p of known) {
    if (blocks.length < wanted && !p.equals(blocks[0].position)) blocks.push(bot.blockAt(p))
  }
  while (blocks.length < wanted) {
    try {
      await ctx.sleep(500) // the one just placed still shows in the bag for a moment
      if (!ctx.item('furnace')) {
        if (ctx.count(['cobblestone', 'cobbled_deepslate']) < 8) break
        await craft(ctx, 'furnace')
      }
      blocks.push(await placeNearby(ctx, 'furnace'))
    } catch (err) {
      if (err instanceof ctx.Abort) throw err
      ctx.log.warn(`Extra furnace: ${err.message}`)
      break
    }
  }
  return blocks
}

async function smelt (ctx, input, output, count) {
  const { bot } = ctx
  count = Math.min(count, ctx.count(input))
  if (count <= 0) return
  const blocks = await furnaces(ctx, count)
  const jobs = blocks.map((block, i) => ({ block, share: Math.floor(count / blocks.length) + (i < count % blocks.length ? 1 : 0), left: 0 }))
  // one coal smelts 8, one plank 1.5; every furnace needs its own whole pieces
  const coal = () => ctx.count(['coal', 'charcoal'])
  const useCoal = coal() >= jobs.reduce((n, j) => n + Math.ceil(j.share / 8), 0)
  if (!useCoal) await ensurePlanks(ctx, jobs.reduce((n, j) => n + Math.ceil(j.share / 1.5), 0))
  const product = ctx.mcData.itemsByName[output]
  const status = { done: 0, total: count, product: { name: output, label: product.displayName } }

  let open = null // only one window can be open at a time
  const close = () => {
    if (!open) return
    open.unwatch()
    open.furnace.close()
    open = null
  }
  const visit = async (job) => {
    if (open?.job === job) return open.furnace
    close()
    const p = job.block.position
    if (bot.entity.position.distanceTo(p) > 4) await goto(ctx, new ctx.goals.GoalNear(p.x, p.y, p.z, 2), { timeout: 20000 })
    const furnace = await bot.openFurnace(bot.blockAt(p))
    open = { job, furnace, unwatch: containers.watch(p, furnace, () => status) }
    return furnace
  }
  const refuel = async (furnace, left) => {
    if (furnace.fuelItem()) return
    // the biggest pile: planks come in several kinds, a few of each
    const fuel = (useCoal && ctx.item(['coal', 'charcoal'])) ||
      bot.inventory.items().filter((i) => isPlank.test(i.name)).sort((a, b) => b.count - a.count)[0] || ctx.item(['coal', 'charcoal'])
    if (!fuel) return
    const amount = fuel.name.endsWith('_planks') ? Math.ceil(left / 1.5) : Math.ceil(left / 8)
    await furnace.putFuel(fuel.type, null, Math.min(amount, fuel.count))
  }

  try {
    for (const job of jobs) {
      const furnace = await visit(job)
      if (furnace.outputItem()) await furnace.takeOutput()
      await refuel(furnace, job.share)
      const raw = ctx.item(input)
      if (!raw) continue
      job.left = Math.min(job.share, ctx.count(input)) // it may lie in several stacks
      await furnace.putInput(raw.type, null, job.left)
    }
    const deadline = Date.now() + Math.max(...jobs.map((j) => j.share)) * 11000 + 30000
    // the inventory is only up to date again after closing, so count what is left in the furnaces
    let next = 0
    while (Date.now() < deadline && jobs.some((j) => j.left > 0)) {
      const busy = jobs.filter((j) => j.left > 0)
      const job = busy[next++ % busy.length]
      const furnace = await visit(job)
      job.left = furnace.inputItem()?.count ?? 0
      status.done = count - jobs.reduce((n, j) => n + j.left, 0)
      ctx.think(`Smelting ${input}: ${status.done}/${count}${jobs.length > 1 ? ` in ${jobs.length} furnaces` : ''}`)
      await ctx.sleep(2000)
      if (furnace.outputItem()) await furnace.takeOutput()
      if (furnace.inputItem()) {
        if (!furnace.fuel) await refuel(furnace, furnace.inputItem().count)
        continue
      }
      // the last piece leaves the input before it shows up in the output
      await ctx.sleep(600)
      if (furnace.outputItem()) await furnace.takeOutput()
      job.left = 0
    }
  } finally {
    // interrupted by a fight or a timeout: nothing stays behind in the furnaces
    for (const job of jobs.filter((j) => j.left > 0 || j === open?.job)) {
      try {
        const furnace = open?.job === job ? open.furnace : await visit(job)
        if (furnace.outputItem()) await furnace.takeOutput()
        if (furnace.inputItem()) await furnace.takeInput()
      } catch (err) {
        ctx.log.warn(`Emptying the furnace: ${err.message}`)
      }
    }
    close()
  }
  for (const block of blocks) {
    const now = bot.blockAt(block.position)
    if (now?.name === 'furnace') await dig(ctx, now) // one may be gone already
  }
  await pickup(ctx, 6)
}

module.exports = { smelt }
