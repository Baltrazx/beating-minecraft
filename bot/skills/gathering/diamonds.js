// Diamonds that are in sight on the way, whatever the bot is busy with, and what to make of them.
const { dig, pickup, touchesLava } = require('./dig')
const { craft, packUpTable } = require('../crafting/craft')
const { tryGoto, NEIGHBOURS } = require('../moving/move')
const { equipArmor } = require('../crafting/inventory')

const ORE = ['diamond_ore', 'deepslate_diamond_ore']
const RANGE = 14
// the tools first, then armour: the piece that protects most comes first
const UPGRADES = [['diamond_pickaxe', 3], ['diamond_sword', 2], ['diamond_chestplate', 8], ['diamond_leggings', 7],
  ['diamond_helmet', 5], ['diamond_boots', 4]]

const miner = (ctx) => ctx.item(['iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe'])
const hasStick = (ctx) => ctx.count(['stick', 'crafting_table']) > 0 || ctx.count(/_(planks|log)$/) > 0

const GOLD = ['gold_ore', 'deepslate_gold_ore']
// gold for the boots that keep piglins calm comes along the same way
const wanted = (ctx) => ctx.has('golden_boots') || ctx.count(['raw_gold', 'gold_ingot']) >= 4 ? ORE : [...ORE, ...GOLD]

// an ore with an open side, no lava next to it
function inSight (ctx) {
  const { bot, mcData } = ctx
  const me = bot.entity.position
  return bot.findBlocks({ matching: wanted(ctx).map((n) => mcData.blocksByName[n].id), maxDistance: RANGE, count: 20 })
    .filter((p) => !ctx.blacklist.has(`d${p}`) && Math.abs(p.y - me.y) <= 8 && !touchesLava(ctx, p) &&
      NEIGHBOURS.some((n) => /^(air|cave_air)$/.test(bot.blockAt(p.plus(n))?.name)))
    .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0]
}

// mine the ore and the rest of its vein
async function mine (ctx, start) {
  const { bot } = ctx
  const ores = bot.blockAt(start)?.name.includes('gold') ? GOLD : ORE
  const queue = [start]
  const seen = new Set([`${start}`])
  while (queue.length && seen.size < 30) {
    const pos = queue.shift()
    if (!ores.includes(bot.blockAt(pos)?.name) || touchesLava(ctx, pos)) continue
    ctx.blacklist.add(`d${pos}`)
    let block = bot.blockAt(pos)
    if (!bot.canDigBlock(block) || !bot.canSeeBlock(block)) {
      if (!await tryGoto(ctx, new ctx.goals.GoalLookAtBlock(pos, bot.world, { reach: 4 }), { timeout: 15000 })) continue
      block = bot.blockAt(pos)
    }
    if (!ores.includes(block.name)) continue
    await dig(ctx, block)
    await pickup(ctx, 6)
    for (const n of NEIGHBOURS) {
      const next = pos.plus(n)
      if (!seen.has(`${next}`)) queue.push(next)
      seen.add(`${next}`)
    }
  }
}

// craft what the diamonds in the pocket are enough for
async function upgrade (ctx) {
  let made = false
  for (const [name, cost] of UPGRADES) {
    if (ctx.has(name)) continue
    const tool = !/(chestplate|leggings|helmet|boots)$/.test(name)
    if (ctx.count('diamond') < cost || (tool && !hasStick(ctx))) {
      // diamonds for a missing tool are not spent on armour
      if (tool) break
      continue
    }
    ctx.think(`Upgrading my gear: ${name}`)
    await craft(ctx, name)
    made = true
  }
  if (!made) return
  await equipArmor(ctx)
  await packUpTable(ctx)
}

// Cheap enough to be called between all steps: looks around every few seconds only.
async function grabDiamonds (ctx) {
  if (ctx.grabbing || ctx.tooling || ctx.surfacing || Date.now() - (ctx.looked || 0) < 4000) return
  ctx.looked = Date.now()
  const { bot } = ctx
  if (ctx.dimension() !== 'overworld' || !bot.entity.onGround || bot.currentWindow || bot.targetDigBlock || !miner(ctx)) return
  const ore = inSight(ctx)
  if (!ore && ctx.count('diamond') < 2) return
  ctx.grabbing = true
  try {
    if (ore && bot.inventory.emptySlotCount() > 0) {
      ctx.think('Valuable ore in sight, taking it along')
      const back = bot.entity.position.floored()
      await mine(ctx, ore)
      // whoever was interrupted expects to be where it was
      if (bot.entity.position.distanceTo(back) > 4) {
        await tryGoto(ctx, new ctx.goals.GoalNear(back.x, back.y, back.z, 1), { timeout: 20000 })
      }
    }
    await upgrade(ctx)
  } catch (err) {
    if (err instanceof ctx.Abort) throw err
    if (ore) ctx.blacklist.add(`d${ore}`)
    ctx.log.warn(`Diamonds: ${err.message}`)
  } finally {
    ctx.grabbing = false
  }
}

module.exports = { grabDiamonds, upgrade }
