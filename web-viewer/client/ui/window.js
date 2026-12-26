// The window the bot has open: chest, crafting table, villager and the like.
const { el, slots } = require('./ui')

const TITLES = { crafting: 'Crafting table', merchant: 'Villager trading', furnace: 'Furnace', blast_furnace: 'Blast furnace', smoker: 'Smoker', anvil: 'Anvil', smithing: 'Smithing table', brewing_stand: 'Brewing stand', enchantment: 'Enchanting table', hopper: 'Hopper', stonecutter: 'Stonecutter', grindstone: 'Grindstone', shulker_box: 'Shulker box', beacon: 'Beacon', loom: 'Loom', cartography_table: 'Cartography table' }
const NAMES = { chest: 'Chest', chestDouble: 'Large chest', barrel: 'Barrel', enderchest: 'Ender chest', shulkerBox: 'Shulker box' }
// a chest is often open for a split second: stays up long enough to be seen
const LINGER = 1500

const grid = (items, columns) => {
  const node = el('div', { className: 'slots' })
  node.style.gridTemplateColumns = `repeat(${columns}, var(--slot))`
  slots(node, items)
  return node
}
const arrow = () => el('span', { className: 'arrow', textContent: '→' })
const line = (...children) => el('div', { className: 'line' }, ...children)

function content ({ type, slots: items, trades }) {
  if (type === 'merchant') {
    if (!trades?.length) return [el('p', { textContent: 'No offers yet.' })]
    return trades.map((t) => {
      const row = line(grid([t.first, t.second], 2), arrow(), grid([t.result], 1), el('small', { textContent: t.disabled ? 'sold out' : `${t.uses}/${t.max}` }))
      row.classList.toggle('off', t.disabled)
      return row
    })
  }
  if (type === 'crafting') return [line(grid(items.slice(1, 10), 3), arrow(), grid(items.slice(0, 1), 1))]
  if (/furnace|smoker/.test(type)) return [line(grid(items.slice(0, 2), 2), arrow(), grid(items.slice(2, 3), 1))]
  const columns = type === 'generic_3x3' || type === 'crafter_3x3' ? 3 : /^generic_9x|shulker_box/.test(type) ? 9 : Math.min(9, items.length)
  return [grid(items, columns || 1)]
}

function titleOf (window) {
  return NAMES[window.name] ?? TITLES[window.type] ?? (/^generic_9x/.test(window.type) ? 'Chest' : window.type.replaceAll('_', ' '))
}

// a panel to put anywhere; show(window or null)
function createWindow (className) {
  const node = el('div', { className: `window ${className}`, hidden: true })
  let shown = ''
  let timer = null
  return {
    node,
    show (window) {
      if (!window) {
        timer ||= setTimeout(() => {
          node.hidden = true
          shown = ''
        }, LINGER)
        return
      }
      clearTimeout(timer)
      timer = null
      node.hidden = false
      const key = JSON.stringify(window)
      if (key === shown) return
      shown = key
      node.replaceChildren(el('small', { textContent: titleOf(window) }), ...content(window))
    }
  }
}

module.exports = { createWindow }
