// Block states of mods have other numbers on every server, and new ones each time it starts; the
// pages have one set of pictures. The bot says which numbers its server uses, here they become the
// ones in dist/assets/mods.json. Worlds without mods are left alone.
//
// This server keeps its columns in the numbers of the bot's server and translates what it sends:
// the pictures can be exchanged while it runs (see pictures.js).

const UNKNOWN = 65535 // no picture: the pages draw the checker for every number they do not have

// layout: { first, size, blocks: { name: [first state, count] } } as the bot reports it
// known: the blocks of mods.json, in the same form
function translator (layout, known = {}) {
  if (!layout) return null
  const table = new Uint16Array(Math.max(0, layout.size - layout.first)).fill(UNKNOWN)
  const missing = []
  for (const [name, [first, count]] of Object.entries(layout.blocks)) {
    const at = known[name]
    if (!at || at[1] !== count) { missing.push(name); continue }
    for (let i = 0; i < count; i++) table[first - layout.first + i] = Math.min(UNKNOWN, at[0] + i)
  }
  const of = (state) => state < layout.first ? state : table[state - layout.first] ?? UNKNOWN
  return {
    of,
    missing, // names of blocks without pictures
    // a list [x, y, z, state, ...] of changes, translated
    list: (list) => list.map((value, i) => i % 4 === 3 ? of(value) : value),
    // what a report says about an entity: a falling block, what an enderman carries
    info (info) {
      const carry = info.meta?.carry
      if (!info.state && !carry) return info
      return { ...info, ...(info.state && { state: of(info.state) }), ...(carry && { meta: { ...info.meta, carry: of(carry) } }) }
    }
  }
}

// how a chunk has to be read depends on how many states there are in all
function registryFor (version, layout) {
  const registry = require('prismarine-registry')(version)
  registry.blocks = { ...registry.blocks, mods: { maxStateId: layout.size - 1 } }
  return registry
}

module.exports = { translator, registryFor, UNKNOWN }
