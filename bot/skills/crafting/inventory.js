const { Vec3 } = require('vec3')
const { FOODS } = require('../surviving/food')
const PRIORITY = ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden']
const ARMOR = { helmet: 'head', chestplate: 'torso', leggings: 'legs', boots: 'feet' }
const ARMOR_RANK = ['netherite', 'diamond', 'iron', 'chainmail', 'golden', 'leather', 'turtle']
const JUNK = /^(diorite|andesite|granite|tuff|calcite|smooth_basalt|dripstone_block|pointed_dripstone|leaf_litter|rotten_flesh|wheat_seeds|.*_sapling|poisonous_potato|spider_eye|lapis_lazuli|raw_copper|copper_ingot|bone|egg|clay_ball|soul_sand|moss_block|moss_carpet|azalea|flowering_azalea|kelp|seagrass|wooden_(pickaxe|sword|axe|shovel)|leather|redstone|feather|magma_block|nether_bricks?|nether_brick_fence|(warped|crimson)_(nylium|roots|fungus|wart_block)|nether_wart_block|nether_sprouts|(weeping|twisting)_vines)$/

// Everything the bot has a use for. What is not on it goes when slots get scarce: listing the
// rubbish instead always missed some (stairs, bars, three kinds of stone bricks filled the bag, and
// the diamond pickaxe it had just made fell on the floor).
const KEEP = new RegExp(`^(${[
  '.*_(pickaxe|axe|shovel|sword|helmet|chestplate|leggings|boots)', 'shield', 'bow', 'arrow', '(.+_)?bucket',
  'blaze_(rod|powder)', 'ender_(pearl|eye)', 'diamond', 'emerald', 'raw_(iron|gold)', '(iron|gold|netherite)_ingot',
  '(deepslate_)?(iron|gold|diamond|coal)_ore', 'coal', 'charcoal', 'stick', 'string', 'feather', 'flint', 'flint_and_steel', 'gravel',
  'obsidian', 'crafting_table', 'fletching_table', 'furnace', 'torch', 'scaffolding', 'ladder', 'wheat',
  '.*_(bed|wool|log|stem|wood|hyphae|planks|boat)', '(enchanted_)?golden_apple', 'chicken', 'rabbit', 'cod', 'salmon', 'potato',
  ...FOODS, 'cobblestone', 'cobbled_deepslate', 'netherrack', 'dirt', 'blackstone', 'basalt', 'soul_soil', 'end_stone'
].join('|')})$`)
// things from mods are left alone, nobody knows what they are for
const junk = (name) => JUNK.test(name) || (!KEEP.test(name) && !name.includes(':'))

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
const FILLER = ['cobblestone', 'cobbled_deepslate', 'netherrack', 'dirt', 'blackstone', 'basalt', 'soul_soil']

// With a full inventory nothing can be picked up any more, so make room before that happens.
async function tossJunk (ctx) {
  const { bot } = ctx
  if (bot.inventory.emptySlotCount() > 8) return
  const spare = (name) => (name === 'stone_sword' && ctx.has(['iron_sword', 'diamond_sword'])) ||
    (name === 'iron_sword' && ctx.has('diamond_sword')) ||
    (/^iron_(helmet|chestplate|leggings|boots)$/.test(name) && ctx.has(name.replace('iron', 'diamond')))
  // never the last pickaxe, even a wooden one
  const onlyPickaxe = bot.inventory.items().filter((i) => i.name.endsWith('_pickaxe')).length < 2
  let turned = false
  const away = async (name) => {
    if (!turned) await faceAway(ctx)
    turned = true
    ;(ctx.tossed ??= new Set()).add(name)
  }
  for (const item of bot.inventory.items()) {
    if (onlyPickaxe && item.name.endsWith('_pickaxe')) continue
    if (!junk(item.name) && !spare(item.name)) continue
    await away(item.name)
    await bot.tossStack(item)
  }
  let room = 128
  for (const name of FILLER) {
    const have = ctx.count(name)
    const extra = have - room
    room = Math.max(0, room - have)
    if (extra <= 0) continue
    await away(name)
    await bot.toss(ctx.mcData.itemsByName[name].id, null, extra)
  }
  const gravel = ctx.count('gravel') - 1
  if (gravel > 0 && bot.inventory.emptySlotCount() <= 8) {
    await away('gravel')
    await bot.toss(ctx.mcData.itemsByName.gravel.id, null, gravel)
  }
  // no junk left and still hardly a free slot: then some of the spare things go as well
  if (bot.inventory.emptySlotCount() < 4) await tossSpare(ctx, 4)
}

// Thrown the way the bot is heading it walks straight through them and has them back: turn round
// first, or to a side where there is room for them to fly.
async function faceAway (ctx) {
  const { bot } = ctx
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const { yaw } = bot.entity
  const ways = [Math.PI, Math.PI / 2, -Math.PI / 2, 0].map((turn) => new Vec3(-Math.sin(yaw + turn), 0, -Math.cos(yaw + turn)))
  const room = (way) => [1, 2, 3].findIndex((n) => bot.blockAt(eye.plus(way.scaled(n)))?.boundingBox !== 'empty')
  const clear = (way) => room(way) === -1 ? 3 : room(way)
  const best = ways.reduce((a, b) => clear(b) > clear(a) ? b : a)
  // a little upwards: they land farther off
  await bot.lookAt(eye.plus(best.scaled(3)).offset(0, 1, 0), true)
  await bot.waitForTicks(2)
}

// not worth picking up (again): or whatever was just thrown away comes straight back
function unwanted (ctx, entity) {
  const item = entity.getDroppedItem?.()
  if (!item) return false
  // once thrown away it is not fetched back, however much room that made
  if (ctx.tossed?.has(item.name) && junk(item.name)) return true
  if (ctx.bot.inventory.emptySlotCount() > 8) return false
  return junk(item.name) || (FILLER.includes(item.name) && ctx.count(FILLER) >= 128)
}

// The least worn bow that will last through the fight (one has 384 shots in it; skeletons and
// chests often hand out nearly broken ones).
const goodBow = (ctx) => ctx.bot.inventory.items()
  .filter((i) => i.name === 'bow' && (i.durabilityUsed || 0) <= 190)
  .sort((a, b) => (a.durabilityUsed || 0) - (b.durabilityUsed || 0))[0]

// what goes first when a slot is needed and there is no plain junk left, with how much of it stays
const SPARE = [[FILLER, 64], [['gravel'], 1], [['feather', 'string', 'wheat', 'wheat_seeds'], 0], [['flint'], 4], [/_wool$/, 3], [/_(log|stem)$/, 16], [/_planks$/, 16], [['furnace'], 1], [['soul_soil', 'egg'], 0],
  // last resort, a lost ender eye is worse: second stone tools, then nearly all filler blocks
  [/^stone_pickaxe$/, 1], [/^stone_sword$/, 1], [/^stone_axe$/, 1], [/^stone_shovel$/, 1], [FILLER, 16]]

// Crafting and trading put their result into a free slot: without one it is simply lost. Make
// sure of `n` of them, throwing away what is missed least.
async function makeRoom (ctx, n = 2) {
  if (ctx.bot.inventory.emptySlotCount() >= n) return true
  await tossJunk(ctx)
  return tossSpare(ctx, n)
}

async function tossSpare (ctx, n) {
  const { bot } = ctx
  let turned = false
  for (const [which, keep] of SPARE) {
    const fits = (name) => which instanceof RegExp ? which.test(name) : which.includes(name)
    // whole stacks only, the smallest first: every one of them frees a slot
    let have = bot.inventory.items().filter((i) => fits(i.name)).reduce((sum, i) => sum + i.count, 0)
    for (const item of bot.inventory.items().filter((i) => fits(i.name)).sort((a, b) => a.count - b.count)) {
      if (bot.inventory.emptySlotCount() >= n) return true
      if (have - item.count < keep) continue
      if (!turned) await faceAway(ctx)
      turned = true
      ;(ctx.tossed ??= new Set()).add(item.name)
      await bot.tossStack(item)
      have -= item.count
    }
  }
  return bot.inventory.emptySlotCount() >= n
}

function weapon (ctx) {
  return best(ctx, 'sword') || best(ctx, 'axe')
}

const armorPieces = (ctx) => [5, 6, 7, 8].filter((s) => ctx.bot.inventory.slots[s]).length

module.exports = { FILLER, goodBow, makeRoom, faceAway, junk, unwanted, best, equip, equipArmor, tossJunk, weapon, armorPieces }
