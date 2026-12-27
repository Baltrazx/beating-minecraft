const { craft, packUpTable } = require('../../skills/crafting/craft')
const { FILLER, tossJunk } = require('../../skills/crafting/inventory')
const bed = require('../../skills/surviving/bed')
const { cobble, goldBoots, food, iron } = require('../overworld')
const { rethrowAbort } = require('../../abort')
const { foodCount } = require('../../skills/surviving/food')

// what to have along when going through the portal
const COOKED_FOOD = 32 // no portal and no trip with less
const BLOCKS = 64
const FREE_SLOTS = 6

// The checklist before going through the portal. Whatever is missing is fetched; what cannot be
// had right now is named in the log instead of holding up the journey for ever. Food is the
// exception: without enough of it there is no journey.
async function pack (ctx) {
  const { bot } = ctx
  const attempt = async (what, fn) => {
    await ctx.checkpoint()
    ctx.think(`Packing for the Nether: ${what}`)
    try {
      await fn()
    } catch (err) {
      rethrowAbort(ctx)(err)
      ctx.log.warn(`Packing ${what}: ${err.message}`)
    }
  }
  if (!ctx.has('shield') || !ctx.has('flint_and_steel')) await attempt('shield, flint and steel', () => iron(ctx))
  if (ctx.count(/_pickaxe$/) < 2) {
    await attempt('a second pickaxe', async () => {
      await cobble(ctx, 3)
      await craft(ctx, 'stone_pickaxe')
      await packUpTable(ctx)
    })
  }
  if (!ctx.has('golden_boots')) await attempt('gold boots', () => goldBoots(ctx))
  if (!ctx.memory.get('spawnBed') && !ctx.item(bed.BED)) {
    await attempt('a bed', async () => {
      await bed.woolHunt(ctx)
      await bed.craftBed(ctx)
    })
  }
  if (ctx.count(FILLER) < BLOCKS) await attempt('blocks', () => cobble(ctx, ctx.count(['cobblestone', 'cobbled_deepslate']) + BLOCKS - ctx.count(FILLER)))
  for (let tries = 0; tries < 3 && foodCount(ctx) < COOKED_FOOD; tries++) await attempt('cooked food', () => food(ctx, COOKED_FOOD))
  if (bot.inventory.emptySlotCount() < FREE_SLOTS) await attempt('room in the inventory', () => tossJunk(ctx))
  const missing = [
    !ctx.has('golden_boots') && 'gold boots',
    !ctx.has('shield') && 'shield',
    ctx.count(/_pickaxe$/) < 2 && 'two pickaxes',
    ctx.count(FILLER) < BLOCKS && `blocks (${ctx.count(FILLER)}/${BLOCKS})`,
    !ctx.has('flint_and_steel') && 'flint and steel',
    bot.inventory.emptySlotCount() < FREE_SLOTS && 'free inventory space',
    !ctx.memory.get('spawnBed') && !ctx.item(bed.BED) && 'a bed'
  ].filter(Boolean)
  if (missing.length) ctx.log.warn(`Going to the Nether without: ${missing.join(', ')}`)
  else ctx.log.add('info', 'Nether checklist complete')
  if (foodCount(ctx) < COOKED_FOOD) throw new Error(`Not enough cooked food for the Nether (${foodCount(ctx)}/${COOKED_FOOD})`)
}

module.exports = { pack }
