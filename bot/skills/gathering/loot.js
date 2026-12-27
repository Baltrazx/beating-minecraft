// Chests found on the way (village, ruins, shipwreck on the shore): take what helps. No detours,
// and nothing that guards its chest with more than it is worth.
const { tryGoto, NEIGHBOURS } = require('../moving/move')
const { dig, pickup, touchesLava } = require('./dig')
const { threats } = require('../fighting/combat')
const { equipArmor } = require('../crafting/inventory')
const stats = require('../../records/stats')

const RANGE = 14
const BED = /_bed$/

// trial chambers, ancient cities, dungeons and temple traps
const DANGER = ['trial_spawner', 'vault', 'tuff_bricks', 'chiseled_tuff_bricks', 'polished_tuff', 'sculk', 'sculk_sensor',
  'sculk_shrieker', 'spawner', 'tnt', 'dispenser', 'tripwire', 'tripwire_hook', 'infested_stone_bricks']

const overworld = (ctx) => ctx.bot.game.dimension.replace('minecraft:', '') === 'overworld'

// what to take and up to how many the bot wants to carry
const WANTED = [
  [/^(bread|cooked_\w+|apple|golden_carrot|carrot|baked_potato|beef|porkchop|mutton)$/, 32],
  [/^golden_apple$|^enchanted_golden_apple$/, 8], [/^(iron_ingot|raw_iron)$/, 40], [/^diamond$/, 16],
  [/^gold_ingot$/, 12], [/^obsidian$/, 14], [/^ender_pearl$/, 16], [/^ender_eye$/, 12], [/^arrow$/, 64],
  [/^(coal|charcoal)$/, 16], [/^torch$/, 16], [/_bed$/, 1], [/^(flint_and_steel|water_bucket|bucket|shield|bow)$/, 1],
  [/^flint$/, 1]
]
const ARMOR = ['helmet', 'chestplate', 'leggings', 'boots']
const TIER = { iron: 1, diamond: 2, netherite: 3 }

function take (ctx, item, taken) {
  const have = (re) => ctx.count(re) + (taken.get(`${re}`) || 0)
  const [material, kind] = item.name.split('_')
  // gear only when it is better than what the bot owns
  if (TIER[material] && (ARMOR.includes(kind) || kind === 'sword' || kind === 'pickaxe')) {
    const better = ctx.bot.inventory.slots.some((i) => i && i.name.endsWith(`_${kind}`) && (TIER[i.name.split('_')[0]] || 0) >= TIER[material])
    return better || taken.has(kind) ? 0 : (taken.set(kind, 1), 1)
  }
  const rule = WANTED.find(([re]) => re.test(item.name))
  if (!rule) return 0
  const n = Math.min(item.count, rule[1] - have(rule[0]))
  if (n > 0) taken.set(`${rule[0]}`, (taken.get(`${rule[0]}`) || 0) + n)
  return Math.max(0, n)
}

function guarded (ctx, pos) {
  const { bot, mcData } = ctx
  const ids = DANGER.map((n) => mcData.blocksByName[n]?.id).filter((i) => i !== undefined)
  return bot.findBlocks({ matching: ids, point: pos, maxDistance: 16, count: 1 }).length > 0
}

// reachable without swimming, lava or a long climb
function candidates (ctx, names) {
  const { bot, mcData } = ctx
  const me = bot.entity.position
  const looted = new Set(ctx.memory.get('looted'))
  return bot.findBlocks({ matching: names.map((n) => mcData.blocksByName[n].id), maxDistance: RANGE, count: 8 })
    .filter((p) => !looted.has(`${p}`) && !ctx.blacklist.has(`c${p}`) && Math.abs(p.y - me.y) <= 5 &&
      !touchesLava(ctx, p) && !NEIGHBOURS.some((n) => bot.blockAt(p.plus(n))?.name === 'water'))
    // nothing buried: digging around for a chest is a detour, and often a trap
    .filter((p) => NEIGHBOURS.some((n) => bot.blockAt(p.plus(n))?.boundingBox === 'empty'))
    .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
}

const done = (ctx, pos) => ctx.memory.set('looted', [...(ctx.memory.get('looted') || []), `${pos}`].slice(-300))

async function empty (ctx, pos) {
  const { bot } = ctx
  if (!await tryGoto(ctx, new ctx.goals.GoalLookAtBlock(pos, bot.world, { reach: 3.5 }), { timeout: 20000 })) return false
  const window = await bot.openContainer(bot.blockAt(pos))
  const got = []
  try {
    await ctx.sleep(300)
    const taken = new Map()
    for (const item of window.containerItems()) {
      if (window.firstEmptySlotRange(window.inventoryStart, window.inventoryEnd) === null) break
      const n = take(ctx, item, taken)
      if (!n) continue
      await window.withdraw(item.type, null, n).then(() => got.push(`${n} ${item.name}`)).catch(() => {})
      await ctx.sleep(150)
    }
  } finally {
    window.close()
  }
  ctx.think(got.length ? `Looted a chest: ${got.join(', ')}` : 'Nothing useful in that chest')
  if (got.length) stats.add('mined', 'looted_chest')
  await ctx.sleep(300)
  await equipArmor(ctx)
  return true
}

// a village bed saves hunting sheep
async function takeBed (ctx) {
  const { bot, mcData } = ctx
  if (ctx.item(BED) || ctx.memory.get('spawnBed') || bot.inventory.emptySlotCount() < 2) return false
  const names = Object.keys(mcData.blocksByName).filter((n) => BED.test(n))
  const pos = candidates(ctx, names)[0]
  if (!pos || guarded(ctx, pos)) return false
  // somebody sleeps in it: villagers keep their beds
  if (Object.values(bot.entities).some((e) => e.name === 'villager' && e.position.distanceTo(pos) < 48)) return false
  ctx.think('A bed: taking it along')
  ctx.blacklist.add(`c${pos}`)
  if (!await tryGoto(ctx, new ctx.goals.GoalLookAtBlock(pos, bot.world, { reach: 3.5 }), { timeout: 20000 })) return true
  await dig(ctx, bot.blockAt(pos))
  await ctx.sleep(300)
  await pickup(ctx, 6)
  return true
}

async function loot (ctx) {
  const { bot } = ctx
  if (!overworld(ctx) || !bot.entity.onGround || Date.now() - (ctx.lootLooked || 0) < 5000) return
  ctx.lootLooked = Date.now()
  if (threats(ctx).length || bot.health < 12) return
  const back = bot.entity.position.floored()
  let moved = await takeBed(ctx)
  const pos = bot.inventory.emptySlotCount() > 2 && candidates(ctx, ['chest', 'barrel'])[0]
  if (pos) {
    if (guarded(ctx, pos)) {
      ctx.blacklist.add(`c${pos}`)
    } else {
      moved = true
      ctx.blacklist.add(`c${pos}`)
      try {
        if (await empty(ctx, pos)) done(ctx, pos)
      } catch (err) {
        if (err instanceof ctx.Abort) throw err
        ctx.log.warn(`Chest: ${err.message}`)
      }
    }
  }
  if (moved && bot.entity.position.distanceTo(back) > 6) await tryGoto(ctx, new ctx.goals.GoalNear(back.x, back.y, back.z, 2), { timeout: 20000 })
}

module.exports = { loot, take, guarded, candidates }
