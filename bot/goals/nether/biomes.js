// Where a biome shows in what is loaded.
const { Vec3 } = require('vec3')

// The middles of the loaded chunk sections whose palette holds such a block, nearest first. A
// few milliseconds, where findBlocks takes a second for the same question.
function sectionsWith (bot, match) {
  const me = bot.entity.position
  const found = []
  for (const { chunkX, chunkZ, column } of bot.world.getColumns()) {
    for (let i = 0; i < column.sections.length; i++) {
      const data = column.sections[i]?.data
      const palette = data?.palette ?? (data?.value !== undefined && [data.value])
      if (!palette || !palette.some(match)) continue
      found.push(new Vec3(Number(chunkX) * 16 + 8, i * 16 + (column.minY ?? 0) + 8, Number(chunkZ) * 16 + 8))
    }
  }
  return found.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
}

const statesOf = (block) => (state) => state >= block.minStateId && state <= block.maxStateId

// Signs of a warped forest in what is loaded: its blocks, its biome, or a crowd of endermen.
const WARPED = ['warped_nylium', 'warped_stem', 'warped_wart_block']
function warpedCue (ctx) {
  const { bot, mcData } = ctx
  const me = bot.entity.position
  const stale = (p) => ctx.blacklist.has(`w${p.x >> 5},${p.z >> 5}`)
  const warped = WARPED.map((n) => statesOf(mcData.blocksByName[n]))
  const spot = sectionsWith(bot, (state) => warped.some((is) => is(state))).find((p) => !stale(p))
  if (spot) return spot
  // the biome shows even where rock hides the forest
  for (let range = 16; range <= 80; range += 16) {
    for (let dx = -range; dx <= range; dx += 16) {
      for (let dz = -range; dz <= range; dz += 16) {
        const block = bot.blockAt(me.offset(dx, 0, dz))
        if (block && bot.registry.biomes[block.biome?.id]?.name === 'warped_forest' && !stale(block.position)) return block.position
      }
    }
  }
  const crowd = Object.values(bot.entities).filter((e) => e.name === 'enderman' && !stale(e.position.floored()))
  return crowd.length >= 3 ? crowd[0].position.floored() : null
}

// somewhere the named biome shows in what is loaded
function biomeCue (ctx, name) {
  const { bot } = ctx
  const me = bot.entity.position
  for (let range = 16; range <= 96; range += 16) {
    for (let dx = -range; dx <= range; dx += 16) {
      for (let dz = -range; dz <= range; dz += 16) {
        const block = bot.blockAt(me.offset(dx, 0, dz))
        if (block && bot.registry.biomes[block.biome?.id]?.name === name &&
          !ctx.blacklist.has(`w${block.position.x >> 5},${block.position.z >> 5}`)) return block.position
      }
    }
  }
  return null
}

module.exports = { sectionsWith, statesOf, warpedCue, biomeCue }
