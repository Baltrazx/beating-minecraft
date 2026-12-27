// The window the bot has open: chest, crafting table, villager and the like.
const { el, fill, slots } = require('./ui')
const { onChange } = require('../changes')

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

function plainContent ({ type, slots: items, trades }) {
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

// ---- windows of mods: the slots where the mod has them, on its own picture if there is one ----
const SCALE = 1.6 // of the game's pixels
const loadPictures = (stamp) => fetch(`assets/mods.json?v=${stamp}`).then((r) => r.ok ? r.json() : {}).catch(() => ({})).then((mods) => ({ stamp, windows: mods.windows ?? {}, meaning: mods.meaning ?? {} }))
let pictures = loadPictures('')
onChange((stamp) => { pictures = loadPictures(stamp) })

const short = (n) => n < 10000 ? n : n < 1e7 ? `${Math.floor(n / 1000)}k` : `${Math.floor(n / 1e6)}M`

// a slot has room for six letters
const BRIEF = { container: 'vessel', preview: 'shown', upgrade: 'extra' }

// `picture`: [file, width, height, width of the window in it, { own, free }], see build/sources/mod-files.js;
// `meaning`: what mods/refine knows about this window. Both may be missing.
function panel ({ slots: items, stored = [] }, stamp, picture, meaning) {
  const px = (n) => `${n * SCALE}px`
  const [file, w, h, panelWidth, frames] = picture ?? []
  // some mods only tell their own client where the player's slots are: where the picture has them
  const mine = items.filter((s) => s.own).slice(0, 36) // after them come hands and armour
  const [dx, dy] = frames?.own && mine.length ? [frames.own[0] - Math.min(...mine.map((s) => s.x)), frames.own[1] - Math.min(...mine.map((s) => s.y))] : [0, 0]
  // one that lies over another is only there for the mod's code
  const placed = items.map((s) => mine.includes(s) ? { ...s, x: s.x + dx, y: s.y + dy } : s)
    .filter((s, i, all) => s.item || !all.slice(0, i).some((t) => Math.abs(t.x - s.x) < 16 && Math.abs(t.y - s.y) < 16))
  // what is stored goes into the empty frames of the picture, or where it is known to be, else below
  let places = (frames?.free ?? []).filter(([x, y]) => !placed.some((s) => Math.abs(s.x - x) < 16 && Math.abs(s.y - y) < 16))
  if (places.length < 9) places = []
  if (!places.length && meaning?.stored) {
    const { x, y, columns, rows } = meaning.stored
    places = Array.from({ length: columns * rows }, (_, i) => [x + i % columns * 18, y + Math.floor(i / columns) * 18])
  }
  const shelf = places.length ? places.slice(0, stored.length).map(([x, y], i) => ({ x, y, item: stored[i] })) : []
  const all = [...placed, ...shelf]
  const [width, height] = [Math.max(176, panelWidth || 0, ...all.map((s) => s.x + 25)), Math.max(...all.map((s) => s.y + 25))]
  const node = el('div', { className: 'mod-panel' })
  Object.assign(node.style, { position: 'relative', width: px(width), height: px(height), imageRendering: 'pixelated', background: '#c6c6c6', borderRadius: '3px' })
  // the window is in the upper left corner of its picture, mostly 256 pixels wide
  if (picture) node.style.background = `url("assets/windows/${file}?v=${stamp}") 0 0 / ${px(w)} ${px(h)} no-repeat`
  node.append(...all.map(({ x, y, item, own, index }) => {
    const known = own ? null : meaning?.slots?.[index]
    const cell = el('div', { className: 'slot', title: [known?.name, item && `${item.label} x${item.count}`, ...(item?.tooltip ?? [])].filter(Boolean).join('\n') })
    Object.assign(cell.style, { position: 'absolute', left: px(x - 1), top: px(y - 1), width: px(18), height: px(18), boxSizing: 'border-box', ...(picture ? { background: 'none', border: 0, boxShadow: 'none' } : { background: '#8b8b8b', boxShadow: 'inset 1px 1px #373737, inset -1px -1px #fff' }) })
    if (item) fill(cell, { ...item, count: item.count > 9999 ? short(item.count) : item.count })
    else if (known && known.role !== 'storage') {
      // what belongs into an empty one
      const name = el('span', { textContent: known.name.length > 6 ? BRIEF[known.role] ?? known.role : known.name })
      Object.assign(name.style, { font: '600 7px/1 system-ui, sans-serif', whiteSpace: 'nowrap', color: '#fff', opacity: 0.75, textAlign: 'center', height: '100%', display: 'grid', placeItems: 'center' })
      cell.append(name)
    }
    return cell
  }))
  const left = stored.slice(shelf.length)
  if (!left.length) return [node]
  const more = grid(left.slice(0, 45).map((i) => ({ ...i, count: i.count > 9999 ? short(i.count) : i.count })), 9)
  return [node, el('small', { textContent: shelf.length ? `${left.length} more in store` : 'In store' }), more]
}

// the numbers of the window that are worth showing
function gauges (values = [], meaning) {
  return Object.entries(meaning?.values ?? {}).flatMap(([i, { kind, name, max, maxIndex }]) => {
    const now = values[i]
    if (now === undefined || !['progress', 'energy', 'amount'].includes(kind)) return []
    const most = maxIndex === undefined ? max : values[maxIndex]
    // a maximum is told together with what it belongs to
    if (Object.values(meaning.values).some((v) => v.maxIndex === Number(i))) return []
    return [{ label: name, detail: most > 0 ? `${Math.round(Math.min(1, Math.max(0, now / most)) * 100)} %` : kind === 'progress' ? '-' : `${now}` }]
  })
}

function modContent ({ rows, ...window }, { stamp, windows, meaning: all }) {
  const picture = windows[window.type]
  const meaning = all[window.type]
  const shown = rows.flatMap((row) => {
    const name = row.key && meaning?.rows?.[row.key]
    if (name) return [{ ...row, label: name }]
    // a bare number or word out of the menu: of no use beside the mod's own picture
    return row.inner && (picture || name === null) ? [] : [row]
  })
  const list = [...gauges(window.values, meaning), ...shown].map(({ label, detail, here }) => {
    const row = line(el('span', { textContent: label }), el('small', { textContent: here ? 'you are here' : detail ?? '' }))
    row.classList.toggle('off', !!here)
    Object.assign(row.style, { justifyContent: 'space-between', gap: '18px' })
    row.lastChild.style.margin = 0
    return row
  })
  return window.slots.length ? [...list, ...panel(window, stamp, picture, meaning)] : list.length ? list : [el('p', { textContent: 'Nothing in it.' })]
}

function titleOf (window) {
  if (window.mod) return window.title
  return NAMES[window.name] ?? TITLES[window.type] ?? (/^generic_9x/.test(window.type) ? 'Chest' : window.type.replaceAll('_', ' '))
}

// a panel to put anywhere; show(window or null)
function createWindow (className) {
  const node = el('div', { className: `window ${className}`, hidden: true })
  let shown = ''
  let open = null
  let timer = null
  const fillIn = (title, parts) => node.replaceChildren(el('small', { textContent: title }), ...parts)
  const draw = (window) => {
    if (!window.mod) return fillIn(titleOf(window), plainContent(window))
    pictures.then((known) => { if (open === window) fillIn(known.meaning[window.type]?.title ?? titleOf(window), modContent(window, known)) })
  }
  // the pictures of windows of mods are others now, or there for the first time
  const quiet = onChange(() => {
    if (!node.hidden && open?.mod) draw(open)
  })
  return {
    node,
    close: quiet, // no longer on the page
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
      open = window
      draw(window)
    }
  }
}

module.exports = { createWindow }
