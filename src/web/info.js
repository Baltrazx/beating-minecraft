// Tool and armour durability for the dashboard.
const { stats } = require('../brain/stats')

function durability (item) {
  if (!item?.maxDurability) return null
  return { label: item.displayName, left: item.maxDurability - (item.durabilityUsed || 0), max: item.maxDurability }
}

function info (bot) {
  const slots = [bot.heldItem, ...[5, 6, 7, 8, 45].map((n) => bot.inventory.slots[n])]
  return { tools: slots.map(durability).filter(Boolean) }
}

module.exports = { info, stats }
