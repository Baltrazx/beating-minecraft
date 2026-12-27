const { craft, packUpTable, ensurePlanks, isPlank, LOGS: LOGS_ANY } = require('../skills/crafting/craft')
const { collect, pickup, dig } = require('../skills/gathering/dig')
const { smelt } = require('../skills/crafting/smelt')
const { attack } = require('../skills/fighting/combat')
const { explore, tryGoto, near } = require('../skills/moving/move')
const { equip, weapon } = require('../skills/crafting/inventory')
const { placeNearby } = require('../skills/building/build')
const { roam } = require('../skills/moving/get-down')
const { FOODS } = require('../skills/surviving/reflexes')
const durability = require('../skills/crafting/durability')

const STONE = [['stone', 'cobblestone', 'deepslate'], ['cobblestone', 'cobbled_deepslate']]
const IRON = ['iron_ore', 'deepslate_iron_ore']
const COAL = ['coal_ore', 'deepslate_coal_ore']
const DIAMOND = ['diamond_ore', 'deepslate_diamond_ore']
const GOLD = ['gold_ore', 'deepslate_gold_ore']
const PREY = { cow: 'beef', pig: 'porkchop', sheep: 'mutton', chicken: 'chicken' }

// cooked food to carry, and how far it may run down before going hunting again
const FOOD_TARGET = 16
const FOOD_REFILL = 10
const FOOD_MIN = 6
const FOOD_LOW = 3
// iron for a new pickaxe, should the one in use break while looking for diamonds
const SPARE_IRON = 3
// planks for the first tools, cobblestone for the stone set
const WOOD_PLANKS = 11
const STONE_COBBLE = 21

// Filled up once, the larder has to run low before a trip is worth it: going back up from the
// diamonds for the one piece just eaten would be silly. A hunt that found too little is not
// repeated right away either.
function stocked (ctx) {
  const food = foodCount(ctx)
  if (food >= FOOD_REFILL) {
    if (!ctx.memory.get('larder')) ctx.memory.set?.('larder', true)
    return true
  }
  if (food < FOOD_LOW) {
    if (ctx.memory.get('larder')) ctx.memory.set?.('larder', false)
    return false
  }
  return !!ctx.memory.get('larder') || (food >= FOOD_MIN && Date.now() - (ctx.memory.get('hunted') || 0) < 10 * 60000)
}

const cobble = (ctx, n) => ctx.count(STONE[1]) >= n ? null : collect(ctx, ...STONE, n, { depth: 50 })
const foodCount = (ctx) => ctx.count(FOODS.filter((f) => !['beef', 'porkchop', 'mutton'].includes(f)))

async function wood (ctx) {
  // after a death deep underground there is stone at hand but no tree
  if (ctx.count(STONE[1]) >= 3 && ctx.count([...LOGS_ANY, 'stick']) + ctx.count(isPlank) >= 6) {
    await craft(ctx, 'stone_pickaxe')
    if (!weapon(ctx) && ctx.count(STONE[1]) >= 2) await craft(ctx, 'stone_sword')
    await packUpTable(ctx)
    return
  }
  await ensurePlanks(ctx, WOOD_PLANKS)
  await craft(ctx, 'wooden_pickaxe')
  // something to hit back with from the first minute on
  if (!weapon(ctx)) await craft(ctx, 'wooden_sword')
  await packUpTable(ctx)
}

async function stone (ctx) {
  // the weapon first: the rest of the stone takes a while
  await cobble(ctx, 6)
  if (!ctx.has('stone_pickaxe')) await craft(ctx, 'stone_pickaxe')
  // gravel, sand and dirt go several times faster with it; before the sword, which marks the stage as done
  if (!ctx.has(['stone_shovel', 'iron_shovel'])) await craft(ctx, 'stone_shovel')
  if (!ctx.has('stone_sword')) await craft(ctx, 'stone_sword')
  await cobble(ctx, STONE_COBBLE)
  for (const name of ['stone_pickaxe', 'stone_shovel', 'stone_sword', 'stone_axe', 'furnace']) {
    if (!ctx.has(name)) await craft(ctx, name)
  }
  await packUpTable(ctx)
}

// target: what to come home with; only the everyday larder settles for less
async function food (ctx, target = FOOD_TARGET) {
  const { bot } = ctx
  const raw = () => ctx.count(Object.values(PREY))
  let walks = 0
  const larder = target === FOOD_TARGET
  for (let tries = 0; tries < target * 3 && raw() + foodCount(ctx) < target; tries++) {
    // enough to get by: better than walking hundreds of blocks for a full larder
    if (larder && walks >= 3 && raw() + foodCount(ctx) >= FOOD_REFILL) break
    if (larder && walks >= 5 && raw() + foodCount(ctx) >= FOOD_MIN) break
    await ctx.checkpoint()
    const prey = bot.nearestEntity((e) => PREY[e.name] && !ctx.blacklist.has(e.id) && e.position.distanceTo(bot.entity.position) < 48)
    if (!prey) {
      await roam(ctx, Math.min(64 + 16 * walks++, 192))
      continue
    }
    ctx.think(`Hunting ${prey.name}`)
    const where = prey.position
    if (!await attack(ctx, prey)) ctx.blacklist.add(prey.id)
    await tryGoto(ctx, new ctx.goals.GoalNear(where.x, where.y, where.z, 1), { timeout: 10000 })
    await pickup(ctx)
  }
  for (const [animal, name] of Object.entries(PREY)) {
    await smelt(ctx, name, `cooked_${name}`, ctx.count(name))
  }
  ctx.memory.set('hunted', Date.now())
  await packUpTable(ctx)
}

// Make sure at least n iron ingots are in the inventory.
async function ingots (ctx, n) {
  if (n <= ctx.count('iron_ingot')) return
  // on the same trip: iron for whatever will wear out before long
  const missing = n + durability.owed(ctx, 'iron') - ctx.count('iron_ingot')
  if (ctx.count('raw_iron') < missing) {
    // coal is only a convenience, the furnace burns planks just as well: not worth a long search
    if (ctx.count(['coal', 'charcoal']) < 4) await collect(ctx, COAL, 'coal', 6, { depth: 48, maxSeconds: 90 }).catch(rethrowAbort(ctx))
    await collect(ctx, IRON, 'raw_iron', missing, { depth: 16 })
  }
  await smelt(ctx, 'raw_iron', 'iron_ingot', ctx.count('raw_iron'))
}

const rethrowAbort = (ctx) => (err) => {
  if (err instanceof ctx.Abort) throw err
}

// gravel only drops flint now and then: put it down and dig it again
async function flint (ctx) {
  for (let tries = 0; tries < 60 && !ctx.count('flint'); tries++) {
    await ctx.checkpoint()
    if (!ctx.count('gravel')) await collect(ctx, ['gravel'], ['gravel', 'flint'], ctx.count('flint') + 1, { depth: 50 })
    if (ctx.count('flint')) break
    await dig(ctx, await placeNearby(ctx, 'gravel'))
    await pickup(ctx)
  }
  if (!ctx.count('flint')) throw new Error('Got no flint')
}

// nearby: only from a source within `nearby` blocks, without looking any further or complaining
async function fillWater (ctx, { nearby } = {}) {
  const { bot, mcData } = ctx
  if (ctx.count('water_bucket')) return
  for (let tries = 0; tries < (nearby ? 3 : 20); tries++) {
    await ctx.checkpoint()
    const water = bot.findBlocks({ matching: mcData.blocksByName.water.id, maxDistance: nearby || 48, count: 200 })
      .map((p) => bot.blockAt(p))
      .find((b) => b.metadata === 0 && bot.blockAt(b.position.offset(0, 1, 0)).name === 'air' && !ctx.blacklist.has(`w${b.position}`))
    if (!water) {
      if (nearby) return
      await explore(ctx)
      continue
    }
    ctx.think('Filling a bucket with water')
    try {
      // no walking when the source is within arm's reach: swimming towards it only bobs around
      const eyes = bot.entity.position.offset(0, 1.6, 0)
      if (water.position.offset(0.5, 0.5, 0.5).distanceTo(eyes) > 4) await near(ctx, water.position, 3)
      await equip(ctx, 'bucket')
      await bot.lookAt(water.position.offset(0.5, 0.8, 0.5), true)
      bot.activateItem()
      await ctx.sleep(600)
      if (ctx.count('water_bucket')) return
    } catch (err) {
      rethrowAbort(ctx)(err)
    }
    ctx.blacklist.add(`w${water.position}`)
  }
  if (!nearby) throw new Error('Found no water')
}

// A bucket of water stops a fall and a fire: in the Overworld there should always be one in the
// pocket, as soon as there is iron for it. In the Nether water just vanishes.
async function keepWater (ctx, nearby = 32) {
  if (ctx.dimension() !== 'overworld' || ctx.count('water_bucket')) return
  if (!ctx.count(['bucket', 'lava_bucket'])) {
    if (ctx.count('iron_ingot') < 3 || !ctx.has(['iron_pickaxe', 'diamond_pickaxe'])) return
    await craft(ctx, 'bucket')
    await packUpTable(ctx)
  }
  if (ctx.count('bucket')) await fillWater(ctx, { nearby })
}

// ingots still to be used for the iron gear
function ironNeeded (ctx) {
  const need = (name, n) => ctx.has(name) ? 0 : n
  return need('iron_pickaxe', 3) + need('iron_sword', 2) + need('shield', 1) +
    (2 - Math.min(2, ctx.count(['bucket', 'water_bucket', 'lava_bucket']))) * 3 + need('flint_and_steel', 1)
}

async function iron (ctx) {
  await ingots(ctx, ironNeeded(ctx))
  for (const name of ['iron_pickaxe', 'iron_sword', 'shield']) {
    if (!ctx.has(name)) await craft(ctx, name)
  }
  while (ctx.count(['bucket', 'water_bucket', 'lava_bucket']) < 2) await craft(ctx, 'bucket')
  if (!ctx.has('flint_and_steel')) {
    await flint(ctx)
    await craft(ctx, 'flint_and_steel')
  }
  await fillWater(ctx)
  await packUpTable(ctx)
}

const ARMOR = { iron_helmet: 5, iron_chestplate: 8, iron_leggings: 7, iron_boots: 4 }
const hasArmor = (ctx, piece) => ctx.has([piece, piece.replace('iron', 'diamond')])

async function armor (ctx) {
  const missing = Object.entries(ARMOR).filter(([p]) => !hasArmor(ctx, p))
  // the spare iron for the diamond search comes along on the same trip
  await ingots(ctx, missing.reduce((s, [, n]) => s + n, SPARE_IRON))
  for (const [piece] of missing) await craft(ctx, piece)
  await packUpTable(ctx)
}

async function diamonds (ctx) {
  const missing = (ctx.has('diamond_pickaxe') ? 0 : 3) + (ctx.has('diamond_sword') ? 0 : 2)
  if (ctx.count('diamond') < missing) await ingots(ctx, SPARE_IRON)
  if (ctx.count('diamond') < missing) await collect(ctx, DIAMOND, 'diamond', missing, { depth: -58, maxSeconds: 1800 })
  for (const name of ['diamond_pickaxe', 'diamond_sword']) {
    if (!ctx.has(name)) await craft(ctx, name)
  }
  await packUpTable(ctx)
}

async function goldBoots (ctx) {
  const missing = 4 - ctx.count('gold_ingot')
  if (missing > 0) {
    if (ctx.count('raw_gold') < missing) {
      if (ctx.count(['coal', 'charcoal']) < 1) await collect(ctx, COAL, 'coal', 2, { depth: 48, maxSeconds: 120 }).catch(rethrowAbort(ctx))
      // badlands have plenty of gold close to the surface, elsewhere it lies deep
      await collect(ctx, GOLD, 'raw_gold', missing, { depth: -16, maxSeconds: 480 })
    }
    await smelt(ctx, 'raw_gold', 'gold_ingot', ctx.count('raw_gold'))
  }
  await craft(ctx, 'golden_boots')
  await packUpTable(ctx)
}

module.exports = {
  ironNeeded, PREY, FOOD_REFILL, FOOD_MIN, SPARE_IRON, WOOD_PLANKS, STONE_COBBLE,
  keepWater, goldBoots, stocked, FOOD_LOW, wood, stone, food, iron, armor, diamonds, fillWater, ingots, foodCount, hasArmor, ARMOR, cobble, rethrowAbort, isPlank
}
