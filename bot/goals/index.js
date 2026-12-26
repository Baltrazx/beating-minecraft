const { armorPieces } = require('../skills/combat')
const o = require('./overworld')
const n = require('./nether')
const e = require('./end')

// blaze powder / pearls for the eyes, and arrows for the dragon
const EYE_PARTS = 13
const ARROWS = 24

const inEnd = (ctx) => ctx.dimension() === 'end'
const armed = (ctx, ...tiers) => ctx.has(tiers)
const nightUnprotected = (ctx) => {
  const time = ctx.bot.time.timeOfDay
  return time > 12500 && time < 23200 && armorPieces(ctx) < 2 && ctx.has(['stone_pickaxe', 'iron_pickaxe'])
}
const eyesReady = (ctx) => !!ctx.memory.get('portalOpen') || !!ctx.memory.get('endPortal') ? ctx.count('ender_eye') >= 12 || inEnd(ctx) : ctx.count('ender_eye') >= EYE_PARTS
const powderFor = (ctx) => ctx.count('ender_eye') + ctx.count('blaze_powder') + ctx.count('blaze_rod') * 2

// Order matters: the planner always works on the first goal that is not done.
// Later stages count as done once their result exists, so progress survives restarts.
module.exports = [
  { id: 'wood', title: 'Wooden tools', done: (c) => inEnd(c) || armed(c, 'wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe'), run: o.wood },
  { id: 'stone', title: 'Stone tools and furnace', done: (c) => inEnd(c) || armed(c, 'iron_pickaxe', 'diamond_pickaxe') || (c.has('stone_pickaxe') && c.has(['stone_sword', 'iron_sword', 'diamond_sword'])), run: o.stone },
  // roaming for animals at night without armor got the bot killed again and again: dig for iron then
  { id: 'food', title: 'Food', defer: (c) => nightUnprotected(c), done: (c) => c.dimension() !== 'overworld' || o.stocked(c), run: o.food },
  { id: 'iron', title: 'Iron gear', done: (c) => c.dimension() !== 'overworld' || (armed(c, 'iron_pickaxe', 'diamond_pickaxe') && c.has('shield') && c.has('flint_and_steel') && c.has(['bucket', 'water_bucket'])), run: o.iron },
  { id: 'armor', title: 'Armor', done: (c) => c.dimension() !== 'overworld' || Object.keys(o.ARMOR).every((p) => o.hasArmor(c, p)), run: o.armor },
  { id: 'diamonds', title: 'Diamond tools', done: (c) => c.dimension() !== 'overworld' || (c.has('diamond_pickaxe') && c.has('diamond_sword')), run: o.diamonds },
  // without them the piglins attack on sight
  { id: 'goldboots', title: 'Gold boots', optional: true, tries: 1, done: (c) => c.dimension() !== 'overworld' || c.has('golden_boots') || !!c.memory.get('netherPortal'), run: o.goldBoots },
  { id: 'nether', title: 'Nether portal', done: (c) => c.dimension() !== 'overworld' || !!c.memory.get('netherPortal'), run: n.toNether },
  { id: 'blaze', title: 'Blaze rods', done: (c) => inEnd(c) || powderFor(c) >= EYE_PARTS || eyesReady(c), run: n.blazeRods },
  { id: 'pearls', title: 'Ender pearls', done: (c) => inEnd(c) || c.count('ender_pearl') + c.count('ender_eye') >= EYE_PARTS || eyesReady(c), run: n.pearls },
  { id: 'eyes', title: 'Eyes of ender', done: (c) => inEnd(c) || eyesReady(c), run: e.eyes },
  { id: 'stronghold', title: 'Find the stronghold', done: (c) => inEnd(c) || !!c.memory.get('endPortal'), run: e.stronghold },
  { id: 'archery', title: 'Bow and arrows', optional: true, done: (c) => inEnd(c) || (c.has('bow') && c.count('arrow') >= ARROWS), run: e.archery },
  { id: 'dragon', title: 'Ender dragon', done: (c) => !!c.memory.get('dragonDead'), run: e.dragon }
]

Object.assign(module.exports, { EYE_PARTS, ARROWS, powderFor })
