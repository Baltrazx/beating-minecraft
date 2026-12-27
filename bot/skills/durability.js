// Tools and armor break without a warning: keep an eye on the wear and replace them in time.
const { craft, packUpTable, isPlank, isLog, LOGS } = require('./craft')

const left = (item) => item?.maxDurability ? item.maxDurability - (item.durabilityUsed || 0) : Infinity
const worn = (item) => left(item) < Math.max(12, item?.maxDurability * 0.1)

const ARMOR = { head: 'helmet', torso: 'chestplate', legs: 'leggings', feet: 'boots' }
const MATERIAL = {
  stone: ['cobblestone', 'cobbled_deepslate', 'blackstone'], iron: ['iron_ingot'], diamond: ['diamond'], golden: ['gold_ingot']
}
const COST = { pickaxe: 3, sword: 2, axe: 3, helmet: 5, chestplate: 8, leggings: 7, boots: 4 }

const overworld = (ctx) => ctx.bot.game.dimension.replace('minecraft:', '') === 'overworld'

// The same kind of thing with more life left in the bag: put that one on. Anywhere.
async function swap (ctx) {
  const { bot } = ctx
  if (bot.currentWindow) return
  const spare = (name) => bot.inventory.items().filter((i) => i.name === name && !worn(i)).sort((a, b) => left(b) - left(a))[0]
  for (const dest of [...Object.keys(ARMOR), 'off-hand']) {
    const on = bot.inventory.slots[bot.getEquipmentDestSlot(dest)]
    if (!on || !worn(on)) continue
    const fresh = spare(on.name)
    if (fresh) {
      ctx.think(`${on.displayName} is nearly broken, changing to the spare`)
      await bot.equip(fresh, dest)
    }
  }
}

// Without a pickaxe, axe or shovel, broken or never made: a stone one costs next to nothing.
async function restock (ctx) {
  // only once the stone tools have been made, before that their stage sees to it
  if (!ctx.has(['stone_sword', 'iron_sword', 'diamond_sword'])) return
  if (Date.now() - ctx.restockFailed < 60000) return // the reflexes ask again right away
  // in the Nether only the pickaxe matters
  for (const kind of overworld(ctx) ? ['pickaxe', 'axe', 'shovel'] : ['pickaxe']) {
    if (ctx.has(['stone', 'iron', 'diamond', 'netherite'].map((m) => `${m}_${kind}`))) continue
    const cobble = ctx.count(MATERIAL.stone)
    // planks for the table and the sticks, as far as neither is in the bag
    const planks = (ctx.item('crafting_table') ? 0 : 4) + (ctx.count('stick') >= 2 ? 0 : 2)
    if (cobble < (kind === 'shovel' ? 1 : 3) || ctx.count(isPlank) + 4 * ctx.count((n) => isLog.test(n)) < planks) continue
    ctx.think(`No ${kind} left, making a new one`)
    try {
      await craft(ctx, `stone_${kind}`)
    } catch (err) {
      if (err instanceof ctx.Abort) throw err
      ctx.log.warn(`Making a ${kind}: ${err.message}`)
      ctx.restockFailed = Date.now()
    }
  }
}

// Make a new one while there is still an old one. Only from material already in the bag.
async function replace (ctx) {
  const { bot } = ctx
  await restock(ctx)
  if (!overworld(ctx)) return packUpTable(ctx)
  const all = () => bot.inventory.slots.filter(Boolean)
  // enough wood in the bag for table, sticks and all: no trip for it
  const wood = () => ctx.count(isPlank) + 4 * ctx.count(LOGS) >= (ctx.item('crafting_table') ? 6 : 10)
  for (const item of all()) {
    if (!item.maxDurability || !worn(item)) continue
    // another good one of its kind is as good as a new one
    if (all().some((i) => i.name === item.name && !worn(i))) continue
    if (item.name === 'shield') {
      if (!ctx.count('iron_ingot') || !wood()) continue
    } else {
      const [material, kind] = item.name.split('_')
      if (!MATERIAL[material] || !COST[kind] || ctx.count(MATERIAL[material]) < COST[kind] || !wood()) continue
    }
    ctx.think(`${item.displayName} is nearly worn out, making a new one`)
    try {
      await craft(ctx, item.name)
    } catch (err) {
      if (err instanceof ctx.Abort) throw err
      ctx.log.warn(`Replacing ${item.name}: ${err.message}`)
      if (err.message.includes('updateSlot')) break // the window is out of step, later
    }
  }
  await packUpTable(ctx)
  await swap(ctx)
}

module.exports = { left, worn, swap, restock, replace }
