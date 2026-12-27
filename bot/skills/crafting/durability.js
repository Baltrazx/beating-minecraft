// Tools and armor break without a warning: keep an eye on the wear and replace them in time.
const { craft, packUpTable, isPlank, isLog, LOGS } = require('./craft')

const left = (item) => item?.maxDurability ? item.maxDurability - (item.durabilityUsed || 0) : Infinity
const worn = (item) => left(item) < Math.max(12, item?.maxDurability * 0.1)
// not worn out yet, but time to have the material for the next one
const low = (item) => left(item) < item?.maxDurability * 0.3

const ARMOR = { head: 'helmet', torso: 'chestplate', legs: 'leggings', feet: 'boots' }
const MATERIAL = {
  stone: ['cobblestone', 'cobbled_deepslate', 'blackstone'], iron: ['iron_ingot'], diamond: ['diamond'], golden: ['gold_ingot']
}
const COST = { pickaxe: 3, sword: 2, axe: 3, helmet: 5, chestplate: 8, leggings: 7, boots: 4 }

// planks a recipe takes besides its material, sticks included
const PLANKS = { pickaxe: 2, sword: 2, axe: 2, shield: 6 }
const STONE_COST = { pickaxe: 3, sword: 2, axe: 3, shovel: 1 }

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

// Without a pickaxe, sword, axe or shovel, broken or never made: a stone one costs next to nothing.
async function restock (ctx) {
  // only once the first stone tools have been made, before that their stage sees to it
  if (!ctx.has(['stone_sword', 'iron_sword', 'diamond_sword', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe'])) return false
  if (Date.now() - ctx.restockFailed < 60000) return false // the reflexes ask again right away
  let made = false
  // in the Nether only pickaxe and sword matter
  for (const kind of overworld(ctx) ? ['pickaxe', 'sword', 'axe', 'shovel'] : ['pickaxe', 'sword']) {
    if (ctx.has(['stone', 'iron', 'diamond', 'netherite'].map((m) => `${m}_${kind}`))) continue
    const cobble = ctx.count(MATERIAL.stone)
    // planks for the table and the sticks, as far as neither is in the bag
    const planks = (ctx.item('crafting_table') ? 0 : 4) + (ctx.count('stick') >= 2 ? 0 : 2)
    if (cobble < (STONE_COST[kind]) || ctx.count(isPlank) + 4 * ctx.count((n) => isLog.test(n)) < planks) continue
    ctx.think(`No ${kind} left, making a new one`)
    try {
      await craft(ctx, `stone_${kind}`)
      made = true
    } catch (err) {
      if (err instanceof ctx.Abort) throw err
      ctx.log.warn(`Making a ${kind}: ${err.message}`)
      ctx.restockFailed = Date.now()
    }
  }
  return made
}

const carried = (ctx) => ctx.bot.inventory.slots.filter(Boolean)

// What the running goal still needs itself is not to be used up under its hands.
function reserved (ctx, material) {
  const o = require('../../goals/overworld') // the goals build on the skills
  if (material === 'iron' && ctx.goalId === 'iron') return o.ironNeeded(ctx)
  if (material === 'iron' && ctx.goalId === 'armor') {
    return Object.entries(o.ARMOR).reduce((sum, [piece, n]) => sum + (o.hasArmor(ctx, piece) ? 0 : n), 0)
  }
  return material === 'golden' && ctx.goalId === 'goldboots' ? 4 : 0
}

// Nearly worn out, no good spare, and everything for a new one in the bag: no trip for it.
function due (ctx) {
  // enough wood in the bag for what the recipe takes: a table if none is at hand, and the rest
  const bench = () => ctx.item('crafting_table') ||
    ctx.bot.findBlock({ matching: ctx.mcData.blocksByName.crafting_table.id, maxDistance: 4 })
  const wood = (kind) => ctx.count(isPlank) + 4 * ctx.count(LOGS) >= (bench() ? 0 : 4) + (PLANKS[kind] ?? 0)
  return carried(ctx).find((item) => {
    if (!item.maxDurability || !worn(item)) return false
    // another good one of its kind is as good as a new one
    if (carried(ctx).some((i) => i.name === item.name && !worn(i))) return false
    if (item.name === 'shield') return ctx.count('iron_ingot') > reserved(ctx, 'iron') && wood('shield')
    const [material, kind] = item.name.split('_')
    return !!MATERIAL[material] && !!COST[kind] && ctx.count(MATERIAL[material]) - reserved(ctx, material) >= COST[kind] && wood(kind)
  })
}

// Make a new one while there is still an old one. Only from material already in the bag.
async function replace (ctx) {
  if (Date.now() - ctx.replaceFailed < 60000) return
  let made = await restock(ctx)
  for (let tries = 0; tries < 4; tries++) {
    const item = due(ctx)
    if (!item) break
    ctx.think(`${item.displayName} is nearly worn out, making a new one`)
    try {
      await craft(ctx, item.name)
      made = true
    } catch (err) {
      if (err instanceof ctx.Abort) throw err
      ctx.log.warn(`Replacing ${item.name}: ${err.message}`)
      ctx.replaceFailed = Date.now() // the window may be out of step, later
      break
    }
  }
  if (made) await packUpTable(ctx)
  await swap(ctx)
}

// How much of a material the things that are getting low will cost, those with a good spare aside.
function owed (ctx, material) {
  const all = carried(ctx)
  const names = new Set(all.filter((i) => i.maxDurability && low(i) && !all.some((o) => o.name === i.name && !low(o))).map((i) => i.name))
  let sum = 0
  for (const name of names) {
    const [m, kind] = name.split('_')
    if (name === 'shield') sum += material === 'iron' ? 1 : 0
    else if (m === material) sum += COST[kind] || 0
  }
  return sum
}

// Plan ahead: between two goals, fetch what is in sight for the replacements that will be due.
async function gather (ctx) {
  if (!overworld(ctx) || Date.now() - (ctx.gathered || 0) < 5 * 60000 || !ctx.has(['stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe'])) return
  const stone = owed(ctx, 'stone')
  const iron = owed(ctx, 'iron')
  const ingots = () => ctx.count('iron_ingot')
  if (ctx.count(MATERIAL.stone) >= stone && ingots() >= iron) return
  ctx.gathered = Date.now()
  const { collect } = require('../gathering/dig')
  if (ctx.count(MATERIAL.stone) < stone) {
    await collect(ctx, ['stone', 'cobblestone', 'deepslate'], MATERIAL.stone, stone, { nearby: true, maxSeconds: 90 })
  }
  if (ingots() >= iron) return
  const missing = iron - ingots() - ctx.count('raw_iron')
  if (missing > 0) await collect(ctx, ['iron_ore', 'deepslate_iron_ore'], 'raw_iron', ctx.count('raw_iron') + missing, { nearby: true, maxSeconds: 120 })
  const raw = Math.min(ctx.count('raw_iron'), iron - ingots())
  if (raw > 0) await require('./smelt').smelt(ctx, 'raw_iron', 'iron_ingot', raw)
}

module.exports = { left, worn, swap, restock, replace, owed, gather }
