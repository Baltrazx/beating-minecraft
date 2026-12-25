// minecraft-data 26.1 files ores and obsidian under "incorrect_for_*_tool", for which only the
// wooden pickaxe has a speed. Stone, iron and diamond then look equally slow: the bot took
// whichever came first and waited far too long for the block.
function fixDigSpeeds (registry) {
  for (const block of registry.blocksArray) {
    if (!block.material?.startsWith('incorrect_for_')) continue
    const tools = Object.keys(block.harvestTools || {}).map((id) => registry.items[id]?.name)
    if (tools.some((name) => name?.endsWith('_pickaxe'))) block.material = 'mineable/pickaxe'
  }
}

module.exports = { fixDigSpeeds }
