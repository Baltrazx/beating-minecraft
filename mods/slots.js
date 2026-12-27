// Which slot of a window is for what, from what the server says each slot takes (`takes`, see the
// companion's Slots.java) and all recipes of the device. Only what this leaves open is asked of
// mods/refine's answers (`meaning`). Nothing here touches the window. Throws when it is not sure.
const MOST = 0.95 // of the items a slot should take; a recipe may name some that do not exist here

class Unsure extends Error {}

// what a slot takes as a function
function taker (t) {
  const set = new Set(t.only ?? t.not)
  return t.only ? (id) => set.has(id) : (id) => !set.has(id)
}

// The slots of the device: { free, results }, those one can put something into, and those that only
// give or show (which of the two is seen when something is in them)
function sort (window) {
  if (!window.takes) throw new Unsure('the server does not say what the slots take')
  const free = []; const results = []
  window.slots.forEach((s, index) => {
    const t = window.takes[index]
    if (!t || s.own || s.hidden || t.fake) return
    if (t.only && !t.only.length) results.push({ index, x: s.x, y: s.y })
    else if (t.limit > 0) free.push({ index, x: s.x, y: s.y, takes: taker(t), t, limit: t.limit })
  })
  return { free, results }
}

// slots that lie side by side, 18 pixels apart
function clusters (slots) {
  const left = new Set(slots); const out = []
  for (const first of slots) {
    if (!left.delete(first)) continue
    const one = [first]
    for (const a of one) for (const b of [...left]) if (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 18) { left.delete(b); one.push(b) }
    out.push(one.sort((a, b) => a.index - b.index))
  }
  return out
}

// The slots of a pattern: the cells of its rows in the rows of the slots. Null: they are no grid
function grid (slots, { width, cells }) {
  const xs = [...new Set(slots.map((s) => s.x))].sort((a, b) => a - b)
  const ys = [...new Set(slots.map((s) => s.y))].sort((a, b) => a - b)
  if (slots.length !== xs.length * ys.length) return null
  const out = cells.map((c) => slots.find((s) => s.x === xs[c % width] && s.y === ys[Math.floor(c / width)]))
  return out.every(Boolean) ? out : null
}

// The only way to give each list of items a slot of its own that takes some of them, null: none or several
function onlyWay (lists, slots) {
  const ways = []
  const go = (i, used) => {
    if (ways.length > 1) return
    if (i === lists.length) { ways.push(used); return }
    for (const s of slots) if (!used.includes(s) && lists[i].some(s.takes)) go(i + 1, [...used, s])
  }
  go(0, [])
  return ways.length === 1 ? ways[0] : null
}

const share = (ids, test) => ids.length ? ids.filter(test).length / ids.length : 0
const union = (lists) => [...new Set(lists.flat())]

// recipe: the one to make; type: all recipes of the device; fuels: { item: ticks }
// Returns { inputs: [a slot for each ingredient], fuel, results, how, spare(id): the other slots that
// take an item, slotFor(id, role): the only one of them, for a bowl or a mould }
function match (window, { recipe, type, fuels = {}, meaning = null }) {
  const { free, results } = sort(window)
  const how = {}
  const role = (name) => Object.entries(meaning?.slots ?? {}).filter(([, s]) => s.role === name).map(([i]) => Number(i))
  const readable = type.filter((r) => r.ingredients.length)
  const most = Math.max(...readable.map((r) => r.ingredients.length))
  const everything = union(readable.flatMap((r) => r.ingredients.map((i) => i.items)))

  // a slot for fuel takes about what burns, and not what the recipes need
  const burns = Object.keys(fuels).map(Number)
  const fits = (slot, ids) => share(ids, slot.takes) >= MOST
  const fueled = free.filter((s) => s.t.only && burns.length && share(s.t.only, (id) => id in fuels) >= 0.9 && share(burns, s.takes) >= 0.5 && !fits(s, everything))
  let rest = free.filter((s) => !fueled.includes(s))
  if (fueled.length > 1) throw new Unsure('several slots take fuel')

  // each ingredient a place of its own, told apart by what the slots take
  const { ingredients, pattern } = recipe
  if (pattern && !pattern.width) throw new Unsure('the recipe has a pattern, but not how wide it is')
  let inputs = null
  if (!pattern && most > 1 && readable.every((r) => r.ingredients.length === most)) {
    const places = ingredients.map((_, p) => {
      const wanted = union(readable.map((r) => r.ingredients[p].items))
      const fitting = rest.filter((s) => fits(s, wanted))
      return fitting.length === 1 ? fitting[0] : null
    })
    if (places.every(Boolean) && new Set(places).size === places.length) { inputs = places; how.inputs = 'what they take' }
  }
  if (!inputs && !pattern && rest.filter((s) => fits(s, everything)).length < ingredients.length) {
    // or there is only one way to put these in at all
    inputs = onlyWay(ingredients.map((i) => i.items), rest)
    if (inputs) how.inputs = 'what they take'
  }
  if (!inputs) {
    // or all the same: any of them for any ingredient
    let all = rest.filter((s) => fits(s, everything))
    if (all.length < ingredients.length) throw new Unsure(all.length ? `${ingredients.length} ingredients, but only ${all.length} slots that fit` : 'no slot takes the ingredients of all recipes')
    how.inputs = 'what they take'
    if (all.length > most) {
      const large = clusters(all).filter((c) => c.length >= most)
      const named = all.filter((s) => role('input').includes(s.index))
      if (most === 1 && all.every((s) => s.t.only?.join() === (all[0].t.only ?? []).join())) {
        all = all.slice(0, 1) // the same several times beside each other
      } else if (large.length === 1 && most > 1) {
        if (named.length && !named.every((s) => large[0].includes(s))) throw new Unsure('where the slots lie and what is known of the window do not agree about the inputs')
        all = large[0]
        how.inputs = 'where they lie'
      } else if (named.length >= ingredients.length) {
        all = named
        how.inputs = 'mods/refine'
      } else throw new Unsure(`${all.length} slots take the ingredients, at most ${most} are for them`)
    }
    // the order may count: the one of the recipe
    inputs = pattern ? grid(all, pattern) : ingredients.map((_, i) => all[i])
    if (!inputs) throw new Unsure('the recipe has a pattern, and the slots are no grid for it')
    rest = rest.filter((s) => !all.includes(s))
  } else rest = rest.filter((s) => !inputs.includes(s))
  ingredients.forEach((i, n) => { if (!i.items.some(inputs[n].takes)) throw new Unsure(`the slot for ingredient ${n + 1} takes none of its items`) })

  const spare = (id) => rest.filter((s) => s.takes(id))
  const slotFor = (id, name) => {
    const fitting = spare(id)
    if (fitting.length === 1) return fitting[0]
    const named = fitting.filter((s) => role(name).includes(s.index))
    if (named.length === 1) return named[0]
    throw new Unsure(fitting.length ? `${fitting.length} slots take it` : 'no slot takes it')
  }
  return { inputs, fuel: fueled[0] ?? null, spare, slotFor, results, how }
}

module.exports = { match, sort, clusters, Unsure }
