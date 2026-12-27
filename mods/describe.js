// An open window of a mod in the form the pages show: its slots where the mod put them, and rows
// for everything that is not a slot. An adapter says what the rows are; without one they are made
// from whatever the mod keeps in its menu, which is readable, only less pretty.
const words = (name) => {
  const text = `${name}`.replace(/^.*:/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ').toLowerCase()
  return text[0]?.toUpperCase() + text.slice(1)
}
const simple = (v) => ['string', 'number', 'boolean'].includes(typeof v)
const NAMES = ['name', 'label', 'title', 'displayName']
const ROWS = 24

// what a thing calls itself, also when it is wrapped in another one
function nameOf (thing, depth = 3) {
  if (!thing || typeof thing !== 'object') return null
  for (const key of NAMES) if (typeof thing[key] === 'string' && thing[key]) return thing[key]
  if (depth) for (const value of Object.values(thing)) { const found = !Array.isArray(value) && nameOf(value, depth - 1); if (found) return found }
  return null
}

// key: where in the menu a value is, for mods/refine
function guess (data, rows = [], depth = 1, above = '') {
  for (const [key, value] of Object.entries(data ?? {})) {
    if (rows.length >= ROWS) break
    if (value?.item || value?.[0]?.item) continue // items are in the slots
    if (simple(value)) { if (value !== '') rows.push({ label: words(key), detail: `${value}`, inner: true, key: above + key }) } else if (Array.isArray(value)) {
      if (!value.length) continue
      if (value.every(simple)) rows.push({ label: words(key), detail: value.join(', ').slice(0, 80), inner: true, key: above + key })
      else for (const label of value.map((thing) => nameOf(thing)).filter(Boolean)) rows.push({ label })
    } else if (depth) guess(value, rows, depth - 1, `${above}${key}.`)
  }
  return rows.slice(0, ROWS)
}

const slotOf = ({ item, count, label, x, y, tooltip, own }) => ({ x, y, own, ...(item && { item: { name: item.replace(/^minecraft:/, ''), count, label, tooltip } }) })

function describe (mods, title) {
  const { window } = mods
  const adapter = mods.adapter(window.type)
  const rows = adapter?.entries ? mods.entries() : guess(window.data)
  return {
    type: window.type,
    title: title || words(window.type),
    // inner: a bare number or word out of the menu, of no use where the mod's own picture is shown
    rows: rows.map(({ label, detail, here, inner, key }) => ({ label, detail, here, inner, key })),
    values: window.values,
    // what a storage terminal has in store
    stored: window.stored?.map(({ item, count, label }) => ({ name: item.replace(/^minecraft:/, ''), count, label })),
    // places off the panel are a mod's way to hide a slot
    slots: window.slots.filter((s) => !s.hidden && s.x >= 0 && s.y >= 0 && s.x < 400 && s.y < 400).map((s) => ({ ...slotOf(s), index: window.slots.indexOf(s) }))
  }
}

module.exports = { describe, guess, words }
