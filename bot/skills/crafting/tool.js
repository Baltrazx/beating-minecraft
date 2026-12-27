const { craft } = require('./craft')
const { collect } = require('../gathering/collect')

// ores drop nothing when dug with the wrong tool, and pickaxes break: make a new one first
async function ensureTool (ctx, block) {
  const { bot, mcData } = ctx
  const tools = block.harvestTools
  const able = () => !tools || bot.inventory.items().some((i) => tools[i.type])
  // Making a pickaxe may need room for the table, and digging that room must not ask for a
  // pickaxe again: then it is done by hand.
  if (able() || ctx.tooling) return
  ctx.tooling = true
  try {
    const fits = (name) => tools[mcData.itemsByName[name].id]
    const cobble = ['cobblestone', 'cobbled_deepslate', 'blackstone']
    if (fits('wooden_pickaxe')) {
      if (ctx.count(cobble) >= 3) await craft(ctx, 'stone_pickaxe')
      else await craft(ctx, 'wooden_pickaxe')
    } else if (fits('stone_pickaxe')) {
      if (ctx.count(cobble) < 3) await collect(ctx, ['stone', 'cobblestone', 'deepslate'], cobble, 3, { depth: 50 })
      await craft(ctx, 'stone_pickaxe')
    } else if (fits('iron_pickaxe') && ctx.count('iron_ingot') >= 3) {
      await craft(ctx, 'iron_pickaxe')
    }
  } finally {
    ctx.tooling = false
  }
  if (!able()) throw new Error(`No suitable tool for ${block.name}`)
}

module.exports = { ensureTool }
