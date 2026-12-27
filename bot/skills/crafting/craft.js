const { goto } = require('../moving/move')
const stats = require('../../records/stats')
const { makeRoom } = require('./inventory')
const { placeNearby, flooded, getDry } = require('../building/build')
const { dig, pickup } = require('../gathering/dig')
const { collect } = require('../gathering/collect')

const { LOGS } = require('../gathering/logs')
const isLog = /_(log|stem)$/
const isPlank = /_planks$/

const planks = (ctx) => ctx.count(isPlank)

async function ensurePlanks (ctx, n) {
  while (planks(ctx) < n) {
    let log = ctx.item(isLog)
    if (!log) {
      await collect(ctx, LOGS, isLog, Math.ceil((n - planks(ctx)) / 4))
      log = ctx.item(isLog)
    }
    await craftRaw(ctx, log.name.replace(/_(log|stem)$/, '_planks'), null)
  }
}

async function ensureSticks (ctx, n) {
  while (ctx.count('stick') < n) {
    await ensurePlanks(ctx, 2)
    await craftRaw(ctx, 'stick', null)
  }
}

// Recipes come with one concrete wood type each, so two oak planks and four jungle planks match
// none of them, although the game takes any mix. Fill the plank cells from whatever there is.
function mixedPlanks (ctx, id, table) {
  const { bot, mcData } = ctx
  const isWood = (i) => i !== -1 && isPlank.test(mcData.items[i]?.name)
  const all = bot.recipesAll(id, null, table)
  // only where the game accepts any plank: there is a variant of the recipe for several of them
  const variants = new Set(all.flatMap((r) => r.delta.filter((d) => d.count < 0 && isWood(d.id)).map((d) => d.id)))
  if (variants.size < 2) return null
  for (const recipe of all) {
    const rest = recipe.delta.filter((d) => d.count < 0 && !isWood(d.id))
    if (rest.some((d) => bot.inventory.count(d.id) < -d.count)) continue
    const cells = [...(recipe.inShape?.flat() || []), ...(recipe.ingredients || [])].filter((c) => isWood(c.id))
    const pool = bot.inventory.items().filter((i) => variants.has(i.type))
      .sort((a, b) => a.type - b.type).flatMap((i) => Array(i.count).fill(i.type))
    if (!cells.length || pool.length < cells.length) continue
    cells.forEach((cell, n) => { cell.id = pool[n]; cell.metadata = null })
    return recipe
  }
  return null
}

// What a broken-off craft left in the 2x2 grid or on the cursor, or a window left open, makes
// every craft after it give nothing. Closing the own inventory makes the server put grid and
// cursor back into the bag, and the sync tells what is really there.
async function tidy (ctx) {
  const { bot } = ctx
  if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
  bot._client.write('close_window', { windowId: 0 })
  try {
    await bot._syncWindow(bot.inventory)
  } catch (err) {
    ctx.log.warn(`Looking into the bag: ${err.message}`)
  }
}

async function craftRaw (ctx, name, table) {
  const { bot, mcData } = ctx
  const id = mcData.itemsByName[name].id
  await tidy(ctx)
  const recipe = bot.recipesFor(id, null, 1, table)[0] || mixedPlanks(ctx, id, table)
  if (!recipe) throw new Error(`Missing ingredients for ${name}`)
  // A result with nowhere to go is lost, ingredients and all. Three slots, as whatever lies about
  // here is picked up in the meantime; one has to do if there is no more to throw away.
  if (!await makeRoom(ctx, 3) && !bot.inventory.emptySlotCount() && !bot.inventory.items().some((i) => i.type === id && i.count + recipe.result.count <= i.stackSize)) {
    throw new Error(`No free slot for ${name}`)
  }
  // every slot, so that armour put on straight away still counts
  const owned = () => bot.inventory.slots.reduce((sum, i) => sum + (i?.type === id ? i.count : 0), 0)
  const before = owned()
  try {
    await bot.craft(recipe, 1, table)
  } catch (err) {
    await tidy(ctx)
    throw err
  }
  await ctx.sleep(250)
  // in the own 2x2 grid mineflayer only assumes the result: ask the server
  if (!table) await tidy(ctx)
  for (let wait = 0; wait < 8 && owned() <= before; wait++) await ctx.sleep(250)
  if (owned() <= before) {
    // thrown at the bot's feet after all?
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
    await pickup(ctx, 5)
  }
  if (owned() <= before) {
    // the server did not take it: an error, or the loops around this would craft for ever
    throw new Error(`Crafting ${name} gave nothing`)
  }
  stats.add('crafted', name, recipe.result.count)
}

// Use a crafting table nearby, or bring our own.
async function table (ctx) {
  const { bot, mcData } = ctx
  // one under water is no good: working at it, the air runs out
  const find = () => bot.findBlocks({ matching: mcData.blocksByName.crafting_table.id, maxDistance: 24, count: 8 })
    .filter((p) => !flooded(bot, p))
    .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
    .map((p) => bot.blockAt(p))[0] ?? null
  await getDry(ctx)
  let block = find()
  // Walking to a table further off can use up the very cobblestone or planks meant for the
  // recipe as scaffolding: with material at hand, one right here is better.
  const own = ctx.item('crafting_table') || planks(ctx) >= 4 || ctx.item(isLog)
  if (block && own && block.position.distanceTo(bot.entity.position) > 5) block = null
  if (block) {
    try {
      await goto(ctx, new ctx.goals.GoalNear(block.position.x, block.position.y, block.position.z, 2), { timeout: 20000 })
      return bot.blockAt(block.position)
    } catch (err) {
      if (err instanceof ctx.Abort) throw err
    }
  }
  if (!ctx.item('crafting_table')) {
    await ensurePlanks(ctx, 4)
    await craftRaw(ctx, 'crafting_table', null)
  }
  block = await placeNearby(ctx, 'crafting_table')
  return block
}

// Craft `count` of an item. Planks, sticks and the table are made on the way,
// everything else must already be in the inventory.
async function craft (ctx, name, count = 1) {
  const { bot, mcData } = ctx
  const id = mcData.itemsByName[name].id
  const have = ctx.count(name)
  while (ctx.count(name) < have + count) {
    await ctx.checkpoint()
    const all = bot.recipesAll(id, null, true)
    if (!all.length) throw new Error(`No recipe for ${name}`)
    // recipes list concrete wood types, so judge them by total planks and sticks
    const needs = (ingredient) => Math.max(0, ...all.map((r) => -r.delta
      .filter((d) => d.count < 0 && ingredient(mcData.items[d.id].name))
      .reduce((s, d) => s + d.count, 0)))
    if (needs((n) => n === 'stick')) await ensureSticks(ctx, needs((n) => n === 'stick'))
    if (needs((n) => isPlank.test(n))) await ensurePlanks(ctx, needs((n) => isPlank.test(n)))
    // The walk to the table must not pillar or bridge with what the recipe is made of.
    let bench = null
    if (all.some((r) => r.requiresTable)) {
      const spare = ctx.movements.scafoldingBlocks
      const used = new Set(all.flatMap((r) => r.delta.filter((d) => d.count < 0).map((d) => d.id)))
      ctx.movements.scafoldingBlocks = spare.filter((type) => !used.has(type))
      try {
        bench = await table(ctx)
      } finally {
        ctx.movements.scafoldingBlocks = spare
      }
    }
    // making that table may have used up planks already counted for this recipe
    if (bench && needs((n) => isPlank.test(n))) await ensurePlanks(ctx, needs((n) => isPlank.test(n)))
    ctx.think(`Crafting ${name}`)
    await craftRaw(ctx, name, bench)
  }
}

// Take the table with us again.
async function packUpTable (ctx) {
  const { bot, mcData } = ctx
  if (ctx.item('crafting_table')) return
  const block = bot.findBlock({ matching: mcData.blocksByName.crafting_table.id, maxDistance: 4 })
  if (!block) return
  await dig(ctx, block)
  await pickup(ctx, 6)
}

module.exports = { craft, ensurePlanks, ensureSticks, packUpTable, LOGS, isLog, isPlank }
