const { armorPieces } = require('../skills/fighting/combat')
const { goodBow } = require('../skills/crafting/inventory')
const o = require('./overworld')
const n = require('./nether')
const e = require('./end')
const a = require('./archery')

// blaze powder / pearls for the eyes, and arrows for the dragon
const EYE_PARTS = 16
const ARROWS = 192
// once the quiver has been full, this much is still enough: a few get used on the way
const ARROWS_KEPT = 128

const inEnd = (ctx) => ctx.dimension() === 'end'

// Cooked food to set out for the stronghold with: under ground, or under the sea, there is none.
const PROVISIONS = 32
// Already there (or on the way in): going back up for a full larder would be the worse risk.
function provisioned (c) {
  if (c.dimension() !== 'overworld' || c.memory.get('provisioned')) return true
  const at = c.memory.get('endPortal') || c.memory.get('strongholdXZ')
  if (at && Math.hypot(c.bot.entity.position.x - at[0], c.bot.entity.position.z - at[at.length - 1]) < 200) return true
  if (o.foodCount(c) < PROVISIONS) return false
  c.memory.set('provisioned', true)
  return true
}
const armed = (ctx, ...tiers) => ctx.has(tiers)
const nightUnprotected = (ctx) => {
  const time = ctx.bot.time.timeOfDay
  return time > 12500 && time < 23200 && armorPieces(ctx) < 2 && ctx.has(['stone_pickaxe', 'iron_pickaxe'])
}
// an opened portal stays open: no more eyes are needed then
const eyesReady = (ctx) => !!ctx.memory.get('portalOpen') || (!!ctx.memory.get('endPortal') || !!ctx.memory.get('strongholdRays') || !!ctx.memory.get('strongholdXZ') ? ctx.count('ender_eye') >= 12 || inEnd(ctx) : ctx.count('ender_eye') >= EYE_PARTS)
const powderFor = (ctx) => ctx.count('ender_eye') + ctx.count('blaze_powder') + ctx.count('blaze_rod') * 2

// Back from the Nether with everything for the eyes: the gear stages have served their purpose.
// What broke or got lost since is not a reason to start them over.
// (after a death in the End everything is gone, and they count again)
const netherDone = (c) => !c.memory.get('rearm') && (eyesReady(c) || (powderFor(c) >= EYE_PARTS && c.count('ender_pearl') + c.count('ender_eye') >= EYE_PARTS))
const MEALS = ['cooked_chicken', 'cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'bread']

// Order matters: the planner always works on the first goal that is not done.
// Later stages count as done once their result exists, so progress survives restarts.
module.exports = [
  // overworld stages: without this a broken pickaxe in the Nether made the bot dig down there
  { id: 'wood', title: 'Wooden tools', done: (c) => c.dimension() !== 'overworld' || armed(c, 'wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe'), run: o.wood },
  { id: 'stone', title: 'Stone tools and furnace', done: (c) => c.dimension() !== 'overworld' || armed(c, 'iron_pickaxe', 'diamond_pickaxe') || (c.has('stone_pickaxe') && c.has(['stone_sword', 'iron_sword', 'diamond_sword'])), run: o.stone },
  // roaming for animals at night without armor got the bot killed again and again: dig for iron then
  { id: 'food', title: 'Food', defer: (c) => nightUnprotected(c), done: (c) => c.dimension() !== 'overworld' || o.stocked(c) || (netherDone(c) && c.count(MEALS) >= 3), run: o.food },
  { id: 'iron', title: 'Iron gear', done: (c) => c.dimension() !== 'overworld' || netherDone(c) || (armed(c, 'iron_pickaxe', 'diamond_pickaxe') && c.has('shield') && c.has('flint_and_steel') && c.has(['bucket', 'water_bucket'])), run: o.iron },
  { id: 'armor', title: 'Armor', done: (c) => c.dimension() !== 'overworld' || Object.keys(o.ARMOR).every((p) => o.hasArmor(c, p)), run: o.armor,
    // with the iron for a missing piece in hand, being put off does not apply: it only needs crafting
    ready: (c) => Object.entries(o.ARMOR).some(([p, n]) => !o.hasArmor(c, p) && c.count('iron_ingot') >= n) },
  { id: 'diamonds', title: 'Diamond tools', done: (c) => c.dimension() !== 'overworld' || netherDone(c) || (c.has('diamond_pickaxe') && c.has('diamond_sword')), run: o.diamonds },
  // without them the piglins attack on sight
  { id: 'goldboots', title: 'Gold boots', optional: true, tries: 1, done: (c) => c.dimension() !== 'overworld' || netherDone(c) || c.has('golden_boots') || !!c.memory.get('netherPortal'), run: o.goldBoots },
  { id: 'nether', title: 'Nether portal', done: (c) => c.dimension() !== 'overworld' || !!c.memory.get('netherPortal'), run: n.toNether },
  { id: 'blaze', title: 'Blaze rods', done: (c) => inEnd(c) || powderFor(c) >= EYE_PARTS || eyesReady(c), run: n.blazeRods },
  { id: 'pearls', title: 'Ender pearls', done: (c) => inEnd(c) || c.count('ender_pearl') + c.count('ender_eye') >= EYE_PARTS || eyesReady(c), run: n.pearls },
  { id: 'eyes', title: 'Eyes of ender', done: (c) => inEnd(c) || eyesReady(c), run: e.eyes },
  { id: 'archery', title: 'Bow and arrows', done: (c) => inEnd(c) || (!!goodBow(c) && c.count('arrow') >= (c.memory.get('quiver') ? ARROWS_KEPT : ARROWS)), run: a.archery },
  { id: 'provisions', title: 'Food for the journey', done: provisioned, run: (c) => o.food(c, PROVISIONS) },
  { id: 'stronghold', title: 'Find the stronghold', done: (c) => inEnd(c) || !!c.memory.get('endPortal'), run: e.stronghold },
  { id: 'dragon', title: 'Ender dragon', done: (c) => !!c.memory.get('dragonDead'), run: e.dragon }
]

Object.assign(module.exports, { EYE_PARTS, ARROWS, PROVISIONS, powderFor })
