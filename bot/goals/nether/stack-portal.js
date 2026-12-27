// A portal stacked from obsidian in the bag.
const { Vec3 } = require('vec3')
const { goto, near } = require('../../skills/moving/move')
const { dig } = require('../../skills/gathering/dig')
const { placeAt } = require('../../skills/building/build')
const { equip } = require('../../skills/crafting/inventory')
const { cobble } = require('../overworld')
const { rethrowAbort } = require('../../abort')

// 4x5 frame without corners in the x/y plane. `base` is the lower left inner cell.
const FRAME = [[0, -1], [1, -1], [-1, 0], [2, 0], [-1, 1], [2, 1], [-1, 2], [2, 2], [0, 3], [1, 3]]

function findSite (ctx) {
  const { bot } = ctx
  const origin = bot.entity.position.floored()
  for (let r = 2; r <= 16; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dy = -2; dy <= 2; dy++) {
          const base = origin.offset(dx, dy, dz)
          let ok = true
          // ground below, free room for frame and the space in front
          for (let x = -1; x <= 2 && ok; x++) {
            for (let z = -1; z <= 1 && ok; z++) {
              if (bot.blockAt(base.offset(x, -2, z))?.boundingBox !== 'block') ok = false
              for (let y = 0; y <= 3 && ok; y++) {
                if (bot.blockAt(base.offset(x, y, z))?.name.match(/air|grass|fern|flower|snow/) === null) ok = false
              }
            }
          }
          if (ok) return base
        }
      }
    }
  }
}

// Clear a room for the portal where no natural spot exists.
async function carveSite (ctx) {
  const { bot } = ctx
  const base = bot.entity.position.floored().offset(3, 0, 0)
  for (let y = 3; y >= 0; y--) {
    for (let x = -1; x <= 2; x++) {
      for (let z = -1; z <= 1; z++) {
        const b = bot.blockAt(base.offset(x, y, z))
        if (b.boundingBox !== 'block') continue
        await goto(ctx, new ctx.goals.GoalLookAtBlock(b.position, bot.world, { reach: 4 })).catch(rethrowAbort(ctx))
        await dig(ctx, bot.blockAt(b.position)).catch(rethrowAbort(ctx))
      }
    }
  }
  return base
}

async function buildPortal (ctx) {
  const { bot } = ctx
  let base = ctx.memory.get('portalSite') && new Vec3(...ctx.memory.get('portalSite'))
  if (!base) {
    base = findSite(ctx) || await carveSite(ctx)
    ctx.memory.set('portalSite', [base.x, base.y, base.z])
  }
  await cobble(ctx, 8)
  ctx.think('Building the Nether portal')
  await near(ctx, base.offset(0, 0, 2), 2)
  const filler = () => ctx.item(['cobblestone', 'cobbled_deepslate', 'dirt']).name
  // support below the bottom row, then obsidian from bottom to top
  for (const x of [-1, 0, 1, 2]) {
    if (bot.blockAt(base.offset(x, -2, 0)).boundingBox !== 'block') await placeAt(ctx, filler(), base.offset(x, -2, 0))
  }
  for (const [x, y] of FRAME) {
    const pos = base.offset(x, y, 0)
    const block = bot.blockAt(pos)
    if (block.name === 'obsidian') continue
    if (block.boundingBox === 'block') await dig(ctx, block)
    // side columns need a corner block to hang on
    if (y === 0) {
      const corner = base.offset(x, -1, 0)
      if (bot.blockAt(corner).boundingBox !== 'block') await placeAt(ctx, filler(), corner)
    }
    if (y === 3) {
      const corner = base.offset(x === 0 ? -1 : 2, 3, 0)
      if (bot.blockAt(corner).boundingBox !== 'block') await placeAt(ctx, filler(), corner)
    }
    await placeAt(ctx, 'obsidian', pos)
  }
  await equip(ctx, 'flint_and_steel')
  await near(ctx, base.offset(0, 0, 1), 2)
  await bot.activateBlock(bot.blockAt(base.offset(0, -1, 0)), new Vec3(0, 1, 0))
  await ctx.sleep(1000)
  if (bot.blockAt(base).name !== 'nether_portal') {
    ctx.memory.set('portalSite', null)
    throw new Error('Portal did not light')
  }
}

// frame blocks already standing from an earlier attempt
function placedObsidian (ctx) {
  const site = ctx.memory.get('portalSite')
  if (!site) return 0
  return FRAME.filter(([x, y]) => ctx.bot.blockAt(new Vec3(...site).offset(x, y, 0))?.name === 'obsidian').length
}

module.exports = { buildPortal, placedObsidian }
