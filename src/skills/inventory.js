const PRIORITY = ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden']
const ARMOR = { helmet: 'head', chestplate: 'torso', leggings: 'legs', boots: 'feet' }
const ARMOR_RANK = ['netherite', 'diamond', 'iron', 'chainmail', 'golden', 'leather', 'turtle']
const JUNK = /^(diorite|andesite|granite|tuff|calcite|smooth_basalt|dripstone_block|pointed_dripstone|leaf_litter|rotten_flesh|wheat_seeds|.*_sapling|poisonous_potato|spider_eye|lapis_lazuli|raw_copper|copper_ingot|bone|egg|clay_ball|kelp|seagrass|wooden_(pickaxe|sword|axe|shovel))$/

function best (ctx, kind) {
  const items = ctx.bot.inventory.items().filter((i) => i.name.endsWith(`_${kind}`))
  items.sort((a, b) => PRIORITY.indexOf(a.name.split('_')[0]) - PRIORITY.indexOf(b.name.split('_')[0]))
  return items[0]
}

async function equip (ctx, match, hand = 'hand') {
  const item = ctx.item(match)
  if (!item) return false
  await ctx.bot.equip(item, hand)
  return true
}

// Gold boots keep piglins calm: in the Nether they beat any better pair, and they go on before
// the step through the portal, as the piglins may be waiting on the other side.
function wantsGold (ctx) {
  const { bot, mcData } = ctx
  if (ctx.dimension() === 'nether') return true
  return ctx.dimension() === 'overworld' && !!bot.findBlock({ matching: mcData.blocksByName.nether_portal.id, maxDistance: 8 })
}

async function equipArmor (ctx) {
  const { bot } = ctx
  const gold = ctx.has('golden_boots') && wantsGold(ctx)
  for (const [kind, dest] of Object.entries(ARMOR)) {
    const worn = bot.inventory.slots[bot.getEquipmentDestSlot(dest)]
    const rank = (i) => i ? (gold && i.name === 'golden_boots' ? -1 : ARMOR_RANK.indexOf(i.name.split('_')[0])) : 99
    const candidate = bot.inventory.items()
      .filter((i) => i.name.endsWith(`_${kind}`))
      .sort((a, b) => rank(a) - rank(b))[0]
    if (candidate && rank(candidate) < rank(worn)) await bot.equip(candidate, dest)
  }
  const offhand = bot.inventory.slots[bot.getEquipmentDestSlot('off-hand')]
  if (!offhand && ctx.item('shield')) await equip(ctx, 'shield', 'off-hand')
}

// filler blocks worth carrying, the preferred ones first
const FILLER = ['cobblestone', 'cobbled_deepslate', 'netherrack', 'dirt']

// With a full inventory nothing can be picked up any more, so make room before that happens.
async function tossJunk (ctx) {
  const { bot } = ctx
  if (bot.inventory.emptySlotCount() > 8) return
  const spare = (name) => (name === 'stone_sword' && ctx.has(['iron_sword', 'diamond_sword'])) ||
    (name === 'iron_sword' && ctx.has('diamond_sword')) ||
    (/^iron_(helmet|chestplate|leggings|boots)$/.test(name) && ctx.has(name.replace('iron', 'diamond')))
  // never the last pickaxe, even a wooden one
  const onlyPickaxe = bot.inventory.items().filter((i) => i.name.endsWith('_pickaxe')).length < 2
  for (const item of bot.inventory.items()) {
    if (onlyPickaxe && item.name.endsWith('_pickaxe')) continue
    if (JUNK.test(item.name) || spare(item.name)) await bot.tossStack(item)
  }
  let room = 128
  for (const name of FILLER) {
    const have = ctx.count(name)
    const extra = have - room
    room = Math.max(0, room - have)
    if (extra > 0) await bot.toss(ctx.mcData.itemsByName[name].id, null, extra)
  }
  const gravel = ctx.count('gravel') - 1
  if (gravel > 0 && bot.inventory.emptySlotCount() <= 8) await bot.toss(ctx.mcData.itemsByName.gravel.id, null, gravel)
}

// not worth picking up (again): or whatever was just thrown away comes straight back
function unwanted (ctx, entity) {
  const item = entity.getDroppedItem?.()
  if (!item || ctx.bot.inventory.emptySlotCount() > 8) return false
  return JUNK.test(item.name) || (FILLER.includes(item.name) && ctx.count(FILLER) >= 128)
}

module.exports = { unwanted, best, equip, equipArmor, tossJunk }
