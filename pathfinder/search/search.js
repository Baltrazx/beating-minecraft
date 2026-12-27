// A* over the places a player can stand, swim or hang, with the moves a player can make between
// them. Costs are in game ticks. Pure: it only reads a grid, so it runs in the worker.
//
// "Unloaded" is not a wall: a node next to a column that is not there yet is a candidate end of
// the path, valued at what is left to the goal from there. So a far goal is answered as soon as
// the best way to the edge of the known world is certain.
const { F } = require('../world/blocks')
const { Pages, Nodes, CUBE, SHAPELESS } = require('./pages')
const { nowhereToStand, shutIn } = require('./enclosed')

const WALK = 3.6 // ticks per block, sprinting
const DIAG = WALK * Math.SQRT2
const PLACE = 10
const SWIM = 5.5 // ticks per block of sprint-swimming
const WEIGHT = 1.15
// Once the weight goes up: ticks added to the guess per block of height left and unit of weight.
// Height is what the guess is furthest off in (a block dug down costs 20, the guess says 1), and
// a weight on a guess that small leads nowhere.
const LIFT = 6
const TURN = 2 // what a corner in a bridge costs, in blocks walked
const MAX_NODES = 400000
// places looked at before it is asked, once, whether the goal is shut in (enclosed.js): most
// searches are over by then
const DOUBT = 768
// A search that is still on after this many ms hands out the start of the way already, so the bot
// is moving while the rest is worked out. After twice as long it guesses if it has to.
const EARLY = 45
const WATER_FALL = 40
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const CORNERS = [[1, 1], [1, -1], [-1, 1], [-1, -1]]
// offsets the physics manages from a standstill, sprinting: the game's own steps do not reach them
const CORNER_JUMPS = [[2, 1], [1, 2], [2, 2], [3, 1], [1, 3]]
  .flatMap(([x, z]) => CORNERS.map(([sx, sz]) => [x * sx, z * sz]))

const NEIGHBOURS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]

// A cell as one small integer, which hashes much faster than a string. Unique within 512 blocks
// of any place; chunks further apart than that are never loaded together.
const cellKey = (x, y, z) => ((x & 1023) << 19) | ((z & 1023) << 9) | ((y + 64) & 511)

// planned water-bucket drops, the same limits as skills/moving/water-drops.js
const MLG_MIN = 5
const MLG_MAX = 40
const MLG_COST = 85 // getting the bucket out, falling and scooping takes about three seconds

class Heap {
  constructor () { this.items = [] }
  push (node) {
    const items = this.items
    let i = items.length
    items.push(node)
    while (i > 0) {
      const up = (i - 1) >> 1
      if (items[up].f <= node.f) break
      items[i] = items[up]
      items[i].index = i
      i = up
    }
    items[i] = node
    node.index = i
  }

  update (node) { // f got smaller
    const items = this.items
    let i = node.index
    while (i > 0) {
      const up = (i - 1) >> 1
      if (items[up].f <= node.f) break
      items[i] = items[up]
      items[i].index = i
      i = up
    }
    items[i] = node
    node.index = i
  }

  // every f has changed: a sorted array is a heap
  sort () {
    this.items.sort((a, b) => a.f - b.f)
    for (let i = 0; i < this.items.length; i++) this.items[i].index = i
  }

  pop () {
    const items = this.items
    const first = items[0]
    const last = items.pop()
    if (items.length) {
      let i = 0
      const n = items.length
      for (;;) {
        let child = 2 * i + 1
        if (child >= n) break
        if (child + 1 < n && items[child + 1].f < items[child].f) child++
        if (last.f <= items[child].f) break
        items[i] = items[child]
        items[i].index = i
        i = child
      }
      items[i] = last
      last.index = i
    }
    return first
  }

  get size () { return this.items.length }
}

// The world as the rules of one request see it.
class Terrain {
  constructor (grid, table, rules = {}) {
    this.grid = grid
    this.table = table
    this.rules = rules
    this.avoid = new Set(rules.avoid ?? [])
    this.cantBreak = new Set(rules.cantBreak ?? [])
    this.dug = new Set(rules.recentDug ?? [])
    this.placed = new Set(rules.recentPlaced ?? [])
    this.penalties = new Map(rules.penalties ?? [])
    this.zones = rules.zones ?? []
    this.penaltyCache = new Map()
    this.breakCache = new Map()
    this.why = { noBlocks: 0, flows: 0, tool: 0, unbreakable: 0, falling: 0, harm: 0, unloaded: 0 }
    this.fast = table.cache
    this.blockers = []
  }

  name (x, y, z) {
    const state = this.grid.get(x, y, z)
    return state < 0 ? null : this.table.name(state)
  }

  state (x, y, z) { return this.grid.get(x, y, z) }

  // flags of a cell, -1 if unloaded
  f (x, y, z) {
    const state = this.grid.get(x, y, z)
    if (state < 0) return -1
    const flags = this.fast.flags[state]
    return flags >= 0 ? flags : this.table.flags(state)
  }

  // highest point of what is over the middle of the cell
  top (x, y, z) {
    const state = this.grid.get(x, y, z)
    return state < 0 ? 1 : this.table.top(state)
  }

  avoided (x, y, z) {
    if (!this.avoid.size) return false
    const state = this.grid.get(x, y, z)
    return state >= 0 && this.avoid.has(this.table.id(state))
  }

  // can the middle of this cell be passed as it is? (a carpet or a single snow layer is nothing)
  open (x, y, z) {
    const f = this.f(x, y, z)
    if (f < 0 || f & (F.LAVA | F.HARM)) return false
    if (f & F.SOLID && this.top(x, y, z) > 0.2) return false
    return !this.avoided(x, y, z)
  }

  // Height one stands at with the feet in cell (x,y,z), null if there is nothing to stand on.
  // Either something low in the cell itself (slab, bed, carpet, snow), or the top of the block
  // below (a whole block, farmland, soul sand, a top slab).
  surface (x, y, z) {
    const bad = F.HARM | F.HOT | F.NOSTAND | F.LAVA
    const f = this.f(x, y, z)
    if (f < 0) return null
    if (f & F.SOLID) {
      const state = this.grid.get(x, y, z)
      const top = this.table.top(state)
      if (top < 0.8) {
        if (this.table.bottom(state) < 0.25) return f & bad || this.avoided(x, y, z) ? null : y + top
      } else if (this.table.bottom(state) < 0.25) return null // the cell is filled
    }
    const below = this.f(x, y - 1, z)
    if (below >= 0 && below & F.SCAFFOLD) return this.avoided(x, y - 1, z) ? null : y
    if (below < 0 || !(below & F.SOLID) || below & bad || this.avoided(x, y - 1, z)) return null
    const top = this.top(x, y - 1, z)
    return top >= 0.8 && top <= 1.5 ? y - 1 + top : null
  }

  // Like surface(), but the cell may still be filled by something that will be opened or dug
  // away first: the height one then stands at is on the block below.
  footing (x, y, z) {
    const found = this.surface(x, y, z)
    if (found !== null) return found
    const state = this.grid.get(x, y, z)
    if (state < 0) return null
    const f = this.table.flags(state)
    if (!(f & F.SOLID)) return null
    const opens = f & F.OPENABLE && !(this.table.flags(this.table.other(state)) & F.SOLID)
    if (!opens && (!this.rules.canDig || f & F.NOBREAK)) return null
    const below = this.f(x, y - 1, z)
    if (below < 0 || !(below & F.SOLID) || below & (F.HARM | F.HOT | F.NOSTAND | F.LAVA) || this.avoided(x, y - 1, z)) return null
    const top = this.top(x, y - 1, z)
    return top >= 0.8 && top <= 1.5 ? y - 1 + top : null
  }

  // the block one stands on
  floorCell (x, y, z) {
    const f = this.f(x, y, z)
    return f >= 0 && f & F.SOLID && this.top(x, y, z) < 0.8 ? [x, y, z] : [x, y - 1, z]
  }

  // does anything over the middle of cell cy reach into the body of a player standing at H?
  intrudes (x, cy, z, H) {
    const state = this.grid.get(x, cy, z)
    if (state < 0) return true
    if (!(this.table.flags(state) & F.SOLID)) return false
    return cy + this.table.top(state) > H + 0.001 && cy + this.table.bottom(state) < H + 1.799
  }

  // What it costs to make room for the body at height H in column x,z: nothing, opening, or
  // digging. The cells are added to `breaks` and `opens`; without those lists nothing is changed.
  // `gone` are cells the step before has dug already.
  body (x, z, H, breaks, opens, gone) {
    let cost = 0
    for (let cy = Math.floor(H + 1.799); cy >= Math.floor(H + 0.001); cy--) {
      if (gone && has(gone, x, cy, z)) continue
      cost += this.cellCost(x, cy, z, H, breaks, opens)
      if (cost === Infinity) break
    }
    return cost
  }

  cellCost (x, cy, z, H, breaks, opens) {
    const state = this.grid.get(x, cy, z)
    if (state < 0) return Infinity
    let f = this.fast.flags[state]
    if (f < 0) f = this.table.flags(state)
    if (this.avoid.size && this.avoided(x, cy, z)) return Infinity
    if (!(f & (F.SOLID | F.LAVA | F.HARM))) return 0
    if (f & F.LAVA) return Infinity
    const solid = (f & F.SOLID) !== 0 && cy + this.fast.top[state] > H + 0.001 && cy + this.fast.bottom[state] < H + 1.799
    if (f & F.HARM) {
      // cactus and the like can be taken down first; fire and berries are walked around
      if (!(f & F.SOLID)) return Infinity
      if (!solid) return Infinity
    } else if (!solid) return 0
    if (f & F.OPENABLE && opens) {
      const other = this.table.other(state)
      const after = this.table.flags(other)
      if (!(after & F.SOLID) || cy + this.table.top(other) <= H + 0.001) {
        if (!opens.some((o) => o[0] === x && o[1] === cy && o[2] === z)) opens.push([x, cy, z, state])
        return 8
      }
    }
    if (!breaks) return Infinity
    if (has(breaks, x, cy, z)) return 0
    const cost = this.breakCost(x, cy, z)
    if (cost < Infinity) breaks.push([x, cy, z])
    return cost
  }

  // Crossing from column a (standing at HA) into the neighbouring column b (at HB) through side s:
  // the heights met on the way, and what stands in the way at that side (an open door, a ladder).
  // Returns { rise: the biggest single step, peak } or null.
  crossing (ax, az, HA, bx, bz, HB, s, opens, breaks, gone) {
    const high = Math.max(HA, HB)
    let pa = HA
    let pb = HB
    const reach = Math.max(HA + 1.25, HB)
    const blockers = this.blockers // one list for all calls, emptied again
    blockers.length = 0
    // s counts as SIDES does (+x first), the block table's sides as west, east, north, south
    for (let col = 0; col < 2; col++) {
      const mine = col === 0
      const x = mine ? ax : bx
      const z = mine ? az : bz
      const side = mine ? s ^ 1 : s
      for (let cy = Math.floor(Math.min(HA, HB)) - 1; cy <= Math.floor(high + 1.8); cy++) {
        const state = this.grid.get(x, cy, z)
        if (state <= 0 || (breaks && has(breaks, x, cy, z)) || (gone && has(gone, x, cy, z))) continue
        const top = this.table.side(state, side)
        if (!top) continue
        const lo = cy + this.table.sideBottom(state, side)
        // One stands in the first column, so nothing is over its middle: a whole block seen
        // there is one that an earlier step digs away.
        if (mine && lo >= HA - 0.001 && !(this.table.flags(state) & (F.SIDES | F.OPENABLE))) continue
        const hi = cy + top
        // something to step on or over; a door or gate that can be clicked away is not
        const clicks = opens && this.table.flags(state) & F.OPENABLE &&
          !this.table.side(this.table.other(state), side)
        if (!clicks && hi <= reach + 0.001 && lo <= high + 0.3) {
          if (mine) pa = Math.max(pa, hi)
          else pb = Math.max(pb, hi)
        } else blockers.push([x, cy, z, state, side, lo, hi])
      }
    }
    const peak = Math.max(pa, pb, HA, HB)
    for (let i = 0; i < blockers.length; i++) {
      const [x, cy, z, state, side, lo, hi] = blockers[i]
      if (hi <= peak + 0.001 || lo >= peak + 1.799) continue
      // a door or a gate in the way there: click it
      if (opens && this.table.flags(state) & F.OPENABLE) {
        const other = this.table.other(state)
        const after = this.table.side(other, side)
        if (!after || cy + after <= peak + 0.001) {
          if (!opens.some((o) => o[0] === x && o[1] === cy && o[2] === z)) opens.push([x, cy, z, state])
          continue
        }
      }
      return null
    }
    return { rise: Math.max(pa - HA, pb - pa, HB - pb), peak }
  }

  // how much longer walking takes on (or in) this
  slow (cell) {
    const state = this.grid.get(...cell)
    return state > 0 ? this.table.speed(state) : 1
  }

  blocksSight (x, y, z) {
    const f = this.f(x, y, z)
    return f < 0 || ((f & F.SOLID) !== 0 && this.top(x, y, z) > 0.9)
  }

  zoneCost (type, x, y, z) {
    let cost = 0
    for (const zone of this.zones) {
      if (zone.type === 'box') {
        if (type !== 'step' && x >= zone.min[0] && x <= zone.max[0] && y >= zone.min[1] && y <= zone.max[1] &&
          z >= zone.min[2] && z <= zone.max[2]) cost += zone.cost
      } else if (type !== 'step') continue
      else if (zone.type === 'cyl') {
        if (Math.abs(y - zone.y) <= zone.r && (x - zone.x) ** 2 + (z - zone.z) ** 2 <= zone.r ** 2) {
          let c = zone.cost
          if (zone.edge && this.deadlyEdges(x, y, z)) c = zone.edge
          cost = Math.max(cost, c)
        }
      } else if (zone.type === 'floor') {
        if (y < zone.y) cost += zone.cost
      } else if (zone.type === 'lavaRim') {
        if (SIDES.some(([dx, dz]) => this.f(x + dx, y - 1, z + dz) & F.LAVA)) cost += zone.cost
      }
    }
    return cost
  }

  // 0 safe, 1 a fall that hurts, 2 lava
  dropBeside (x, y, z) {
    if (!this.open(x, y, z) || !this.open(x, y + 1, z)) {
      return this.f(x, y, z) >= 0 && this.f(x, y, z) & F.LAVA ? 2 : 0
    }
    for (let k = 1; k <= 8; k++) {
      const f = this.f(x, y - k, z)
      if (f < 0) return 0
      if (f & F.LAVA) return 2
      if (f & (F.WATER | F.CLIMB)) return 0
      if (f & F.SOLID) return k > 4 ? 1 : 0
    }
    return 1
  }

  deadlyEdges (x, y, z) {
    let n = 0
    for (const [dx, dz] of SIDES) if (this.dropBeside(x + dx, y, z + dz)) n++
    return n
  }

  // what standing at this cell costs beyond the walking: danger nearby
  // Sneaking out on a block of one's own, the edges beside it are no danger.
  penalty (x, y, z, sneaking) {
    const key = cellKey(x, y, z)
    let cost = sneaking ? undefined : this.penaltyCache.get(key)
    if (cost !== undefined) return cost
    cost = 0
    const nether = this.rules.dimension === 'nether'
    // on a bridge of one's own, sneaking, lava below is no more than a thing to be careful of: at
    // the full price every way over a lake looked worse than any way round it
    const lava = sneaking && nether ? 5 : 14
    for (const [dx, dz] of SIDES) {
      for (let dy = -1; dy <= 1; dy++) {
        const f = this.f(x + dx, y + dy, z + dz)
        if (f < 0) continue
        if (f & F.LAVA) cost += lava
        else if (f & F.HARM && dy >= 0) cost += 3 // a jump beside it clips it with the edge of a shoe
      }
      const drop = sneaking ? 0 : this.dropBeside(x + dx, y, z + dz)
      if (drop) cost += drop === 2 ? (nether ? 16 : 10) : (nether ? 6 : 0.8)
    }
    for (const [dx, dz] of CORNERS) {
      for (let dy = -1; dy <= 0; dy++) {
        const f = this.f(x + dx, y + dy, z + dz)
        if (f >= 0 && f & F.LAVA) cost += lava > 5 ? 4 : 1
      }
    }
    const head = this.f(x, y + 1, z)
    if (head >= 0 && head & F.WATER) {
      // under water the air runs out; under a ceiling much sooner
      let extra = 8
      for (let dy = 2; dy <= 6; dy++) {
        const f = this.f(x, y + dy, z)
        if (f >= 0 && f & F.SOLID) { extra = 24; break }
        if (f < 0 || !(f & F.WATER)) { extra = 3; break }
      }
      cost += extra
    }
    cost += this.zoneCost('step', x, y, z)
    if (this.penalties.size) cost += this.penalties.get(`${x},${y},${z}`) ?? 0
    if (!sneaking) this.penaltyCache.set(key, cost)
    return cost
  }

  // ticks to dig the block away, Infinity if that must not be done
  breakCost (x, y, z) {
    const key = cellKey(x, y, z)
    let cost = this.breakCache.get(key)
    if (cost === undefined) this.breakCache.set(key, cost = this.costToBreak(x, y, z))
    return cost
  }

  costToBreak (x, y, z) {
    const rules = this.rules
    const state = this.grid.get(x, y, z)
    if (!rules.canDig || state < 0) return Infinity
    const table = this.table
    const f = table.flags(state)
    const id = table.id(state)
    if (f & F.NOBREAK || this.cantBreak.has(id)) { this.why.unbreakable++; return Infinity }
    for (const [dx, dy, dz] of NEIGHBOURS) {
      const n = this.f(x + dx, y + dy, z + dz)
      // lava never; water only where allowed to flow in
      if (n >= 0 && (n & F.LAVA || (rules.dontCreateFlow !== false && dy >= 0 && n & F.WATER))) { this.why.flows++; return Infinity }
    }
    const above = this.f(x, y + 1, z)
    if (above >= 0 && above & F.GRAVITY && !(f & F.GRAVITY)) { this.why.falling++; return Infinity }
    const below = this.f(x, y - 1, z)
    if (below >= 0 && below & F.STALACTITE) return Infinity
    if (this.placed.has(`${x},${y},${z}`) || this.zoneCost('break', x, y, z) >= 100) return Infinity
    const ms = rules.digMs?.[id] ?? 2000
    if (ms > 20000) { this.why.tool++; return Infinity }
    // ores and the like are lost when dug with the wrong tool: only if there is nothing else
    const lost = f & F.LOSES && rules.cannotHarvest?.[id] ? 150 : 0
    return (ms / 50 + 3) * (rules.digCost ?? 1.3) + 4 + lost
  }

  replaceable (x, y, z) {
    const f = this.f(x, y, z)
    return f >= 0 && (f & F.REPLACE) !== 0
  }

  mayPlace (x, y, z) {
    return this.replaceable(x, y, z) && this.zoneCost('place', x, y, z) < 100
  }
}

const has = (cells, x, y, z) => {
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i]
    if (c[0] === x && c[1] === y && c[2] === z) return true
  }
  return false
}

// The same rules on the search's own copy of the cells, for the questions asked millions of times.
// Terrain stays as it is for the main thread, which reads the live grid.
class Paged extends Terrain {
  constructor (pages, table, rules) {
    super(pages, table, rules)
    this.pages = pages
    this.sides = table.cache.sides
    this.floors = table.cache.floors
    this.tops = table.cache.top
    this.bottoms = table.cache.bottom
    this.crossed = { rise: 0, peak: 0 }
    this.avoiding = this.avoid.size > 0
  }

  f (x, y, z) { return this.pages.f(x, y, z) }

  // only for cells that are loaded, which the flags have told
  top (x, y, z) {
    const page = this.pages.page(x, y, z)
    const i = ((y & 15) << 8) | ((z & 15) << 4) | (x & 15)
    return page.flags[i] === -1 ? 1 : this.tops[page.state[i]]
  }

  surface (x, y, z) {
    const bad = F.HARM | F.HOT | F.NOSTAND | F.LAVA
    const page = this.pages.page(x, y, z)
    const i = ((y & 15) << 8) | ((z & 15) << 4) | (x & 15)
    const f = page.flags[i]
    if (f === -1) return null
    if (f & F.SOLID) {
      const state = page.state[i]
      const top = this.tops[state]
      if (top < 0.8) {
        if (this.bottoms[state] < 0.25) return f & bad || (this.avoiding && this.avoided(x, y, z)) ? null : y + top
      } else if (this.bottoms[state] < 0.25) return null // the cell is filled
    }
    const under = (y & 15) === 0 ? this.pages.page(x, y - 1, z) : page
    const j = (((y - 1) & 15) << 8) | (i & 255)
    const below = under.flags[j]
    if (below === -1) return null
    if (below & F.SCAFFOLD) return this.avoiding && this.avoided(x, y - 1, z) ? null : y
    if (!(below & F.SOLID) || below & bad || (this.avoiding && this.avoided(x, y - 1, z))) return null
    if (below & CUBE) return y
    const top = this.tops[under.state[j]]
    return top >= 0.8 && top <= 1.5 ? y - 1 + top : null
  }

  body (x, z, H, breaks, opens, gone) {
    let cost = 0
    // (| 0: Math.floor can give a fraction type, which the compiled code would be thrown away for)
    const low = Math.floor(H + 0.001) | 0
    for (let cy = Math.floor(H + 1.799) | 0; cy >= low; cy--) {
      // nearly every cell asked about is free
      const f = this.pages.f(x, cy, z)
      if (!(f & (F.SOLID | F.LAVA | F.HARM)) && !this.avoiding) continue
      if (gone && has(gone, x, cy, z)) continue
      cost += this.cellCost(x, cy, z, H, breaks, opens)
      if (cost === Infinity) break
    }
    return cost
  }

  crossing (ax, az, HA, bx, bz, HB, s, opens, breaks, gone) {
    const pages = this.pages
    const high = Math.max(HA, HB)
    let pa = HA
    let pb = HB
    const reach = Math.max(HA + 1.25, HB)
    const blockers = this.blockers // one list for all calls, emptied again
    if (blockers.length) blockers.length = 0
    const from = (Math.floor(Math.min(HA, HB)) - 1) | 0
    const to = Math.floor(high + 1.8) | 0
    // s counts as SIDES does (+x first), the block table's sides as west, east, north, south
    for (let col = 0; col < 2; col++) {
      const mine = col === 0
      const x = mine ? ax : bx
      const z = mine ? az : bz
      const side = mine ? s ^ 1 : s
      for (let cy = from; cy <= to; cy++) {
        const page = pages.page(x, cy, z)
        const i = ((cy & 15) << 8) | ((z & 15) << 4) | (x & 15)
        const f = page.flags[i]
        if (f === -1 || f & SHAPELESS) continue
        const state = page.state[i]
        if (state === 0 || (breaks && has(breaks, x, cy, z)) || (gone && has(gone, x, cy, z))) continue
        let top = 1
        let lo = cy
        if (!(f & CUBE)) {
          top = this.sides[state * 4 + side]
          if (!top) continue
          lo = cy + this.floors[state * 4 + side]
        }
        // One stands in the first column, so nothing is over its middle: a whole block seen
        // there is one that an earlier step digs away.
        if (mine && lo >= HA - 0.001 && !(f & (F.SIDES | F.OPENABLE))) continue
        const hi = cy + top
        // something to step on or over; a door or gate that can be clicked away is not
        const clicks = opens && f & F.OPENABLE && !this.table.side(this.table.other(state), side)
        if (!clicks && hi <= reach + 0.001 && lo <= high + 0.3) {
          if (mine) pa = Math.max(pa, hi)
          else pb = Math.max(pb, hi)
        } else blockers.push([x, cy, z, state, side, lo, hi])
      }
    }
    const peak = Math.max(pa, pb, HA, HB)
    for (let i = 0; i < blockers.length; i++) {
      const [x, cy, z, state, side, lo, hi] = blockers[i]
      if (hi <= peak + 0.001 || lo >= peak + 1.799) continue
      // a door or a gate in the way there: click it
      if (opens && this.table.flags(state) & F.OPENABLE) {
        const other = this.table.other(state)
        const after = this.table.side(other, side)
        if (!after || cy + after <= peak + 0.001) {
          if (!opens.some((o) => o[0] === x && o[1] === cy && o[2] === z)) opens.push([x, cy, z, state])
          continue
        }
      }
      return null
    }
    const out = this.crossed // read before the next call
    out.rise = Math.max(pa - HA, pb - pa, HB - pb)
    out.peak = peak
    return out
  }

  dropBeside (x, y, z) {
    const page = this.pages.page(x, y, z)
    const i = ((y & 15) << 8) | ((z & 15) << 4) | (x & 15)
    const known = this.pages.drops(page)
    let drop = known[i]
    if (!drop) known[i] = drop = super.dropBeside(x, y, z) + 1
    return drop - 1
  }

  breakCost (x, y, z) {
    const page = this.pages.page(x, y, z)
    const i = ((y & 15) << 8) | ((z & 15) << 4) | (x & 15)
    const known = this.pages.digs(page)
    let cost = known[i]
    if (cost !== cost) known[i] = cost = this.costToBreak(x, y, z) // eslint-disable-line no-self-compare
    return cost
  }

  // as Terrain has it, on the page at hand
  cellCost (x, cy, z, H, breaks, opens) {
    const page = this.pages.page(x, cy, z)
    const i = ((cy & 15) << 8) | ((z & 15) << 4) | (x & 15)
    const f = page.flags[i]
    if (f === -1) return Infinity
    if (this.avoiding && this.avoided(x, cy, z)) return Infinity
    if (!(f & (F.SOLID | F.LAVA | F.HARM))) return 0
    if (f & F.LAVA) return Infinity
    const state = page.state[i]
    const solid = (f & F.SOLID) !== 0 && cy + this.tops[state] > H + 0.001 && cy + this.bottoms[state] < H + 1.799
    if (f & F.HARM) {
      // cactus and the like can be taken down first; fire and berries are walked around
      if (!(f & F.SOLID) || !solid) return Infinity
    } else if (!solid) return 0
    if (f & F.OPENABLE && opens) {
      const other = this.table.other(state)
      const after = this.table.flags(other)
      if (!(after & F.SOLID) || cy + this.table.top(other) <= H + 0.001) {
        if (!opens.some((o) => o[0] === x && o[1] === cy && o[2] === z)) opens.push([x, cy, z, state])
        return 8
      }
    }
    if (!breaks) return Infinity
    if (has(breaks, x, cy, z)) return 0
    const cost = this.breakCost(x, cy, z)
    if (cost < Infinity) breaks.push([x, cy, z])
    return cost
  }

  footing (x, y, z) {
    const found = this.surface(x, y, z)
    if (found !== null) return found
    const page = this.pages.page(x, y, z)
    const i = ((y & 15) << 8) | ((z & 15) << 4) | (x & 15)
    const f = page.flags[i]
    if (f === -1 || !(f & F.SOLID)) return null
    const opens = f & F.OPENABLE && !(this.table.flags(this.table.other(page.state[i])) & F.SOLID)
    if (!opens && (!this.rules.canDig || f & F.NOBREAK)) return null
    const below = this.pages.f(x, y - 1, z)
    if (below === -1 || !(below & F.SOLID) || below & (F.HARM | F.HOT | F.NOSTAND | F.LAVA) || (this.avoiding && this.avoided(x, y - 1, z))) return null
    if (below & CUBE) return y
    const top = this.top(x, y - 1, z)
    return top >= 0.8 && top <= 1.5 ? y - 1 + top : null
  }

  // what standing at this cell costs beyond the walking; the caller remembers it
  penalty (x, y, z, sneaking) {
    let cost = 0
    const nether = this.rules.dimension === 'nether'
    const lava = sneaking && nether ? 5 : 14
    for (let s = 0; s < 4; s++) {
      const tx = x + SIDES[s][0]
      const tz = z + SIDES[s][1]
      for (let dy = -1; dy <= 1; dy++) {
        const f = this.pages.f(tx, y + dy, tz)
        if (f === -1 || !(f & (F.LAVA | F.HARM))) continue
        if (f & F.LAVA) cost += lava
        else if (dy >= 0) cost += 3 // a jump beside it clips it with the edge of a shoe
      }
      const drop = sneaking ? 0 : this.dropBeside(tx, y, tz)
      if (drop) cost += drop === 2 ? (nether ? 16 : 10) : (nether ? 6 : 0.8)
    }
    for (let c = 0; c < 4; c++) {
      const tx = x + CORNERS[c][0]
      const tz = z + CORNERS[c][1]
      for (let dy = -1; dy <= 0; dy++) {
        const f = this.pages.f(tx, y + dy, tz)
        if (f !== -1 && f & F.LAVA) cost += lava > 5 ? 4 : 1
      }
    }
    const head = this.pages.f(x, y + 1, z)
    if (head !== -1 && head & F.WATER) {
      // under water the air runs out; under a ceiling much sooner
      let extra = 8
      for (let dy = 2; dy <= 6; dy++) {
        const f = this.pages.f(x, y + dy, z)
        if (f >= 0 && f & F.SOLID) { extra = 24; break }
        if (f < 0 || !(f & F.WATER)) { extra = 3; break }
      }
      cost += extra
    }
    if (this.zones.length) cost += this.zoneCost('step', x, y, z)
    if (this.penalties.size) cost += this.penalties.get(`${x},${y},${z}`) ?? 0
    return cost
  }
}

// what can be walked on the strength of an unfinished search: nothing that builds or cannot be
// walked back, and nothing dug on a mere guess
const UNDOABLE = new Set(['walk', 'diag', 'up', 'fall', 'swim', 'climb'])
function undoable (steps, dig) {
  const at = steps.findIndex((n) => !UNDOABLE.has(n.move) || (!dig && n.breaks) || n.open || n.place || n.drop || n.parent.H - n.H > 1.1)
  return at < 0 ? steps : steps.slice(0, at)
}

const chain = (node) => {
  const nodes = []
  for (let n = node; n.parent; n = n.parent) nodes.push(n)
  return nodes.reverse()
}

// The start of the way that the most promising places found so far agree on. With `guess` and no
// such start to speak of, the first half of the way to the closest of them.
function committed (best, candidates, guess) {
  const way = chain(best)
  const depth = new Map(way.map((n, i) => [n, i + 1]))
  let shared = way.length
  for (const other of candidates) {
    let n = other
    while (n.parent && !depth.has(n)) n = n.parent
    shared = Math.min(shared, depth.get(n) ?? 0)
  }
  // (the last shared steps are where they part, or nearly)
  let steps = undoable(way.slice(0, Math.max(0, shared - 1)), true)
  if (steps.length < 3 && guess) steps = undoable(way.slice(0, Math.min(8, way.length >> 1)))
  return steps.length >= 2 ? steps : null
}

// used again by every search; a search runs from start to end without yielding
const pages = new Pages()
const nodes = new Nodes()

function search (grid, table, request, aborted = () => false, early = null) {
  pages.begin(grid, table)
  nodes.clear()
  try {
    return run(table, request, aborted, early)
  } finally {
    pages.end()
  }
}

function run (table, request, aborted, early) {
  const { start, goal, rules } = request
  const world = new Paged(pages, table, rules)
  if (goal.world !== undefined) goal.world = world
  const sprint = rules.allowSprinting !== false
  const walk = sprint ? WALK : 4.6
  const budget = rules.budgetMs ?? 1500
  const began = performance.now()
  const scaffold = rules.scaffold ?? 0
  const maxDrop = rules.maxDropDown ?? 3
  const liquid = 9 * (rules.liquidCost ?? 1) / 3 + 3
  const farmland = table.registry.blocksByName.farmland.id

  // one object to ask the goal about a place with
  const at = { x: 0, y: 0, z: 0 }
  const place = (x, y, z) => {
    at.x = x
    at.y = y
    at.z = z
    return at
  }
  const h = (x, y, z) => goal.heuristic(place(x, y, z))
  const rise = (x, y, z) => goal.vertical?.(place(x, y, z)) ?? 0

  const first = nodes.add(start.x, start.y, start.z, h(start.x, start.y, start.z), rise(start.x, start.y, start.z))
  nodes.H[first] = start.H ?? start.y
  nodes.move[first] = start.heading ? 'bridge' : 'start'
  const heading = start.heading
  nodes.f[first] = nodes.h[first] * WEIGHT
  pages.nodes(pages.page(start.x, start.y, start.z))[((start.y & 15) << 8) | ((start.z & 15) << 4) | (start.x & 15)] = first
  nodes.push(first)

  let best = first // closest to the goal
  let bestScore = nodes.h[first]
  let frontier = 0
  let frontierScore = Infinity
  let expanded = 0
  // How much the guess of what is left counts. Digging costs ten times the guess, so a long dig
  // would look at everything around first: after a while, head for the goal more bluntly.
  let weight = rules.weight ?? WEIGHT
  let earlyAt = rules.earlyMs ?? EARLY
  const rank = (n) => nodes.g[n] + nodes.h[n] * weight + nodes.v[n] * (weight - WEIGHT) * LIFT

  // Would an offer for this cell at cost g or more be turned down? Asked before the geometry of a
  // move is worked out: most places next to the one at hand have a cheaper way already. Penalties
  // and whatever a move adds only raise the cost.
  function beaten (x, y, z, g) {
    const node = pages.nodes(pages.page(x, y, z))[((y & 15) << 8) | ((z & 15) << 4) | (x & 15)]
    return node !== 0 && (nodes.closed[node] === 1 || g >= nodes.g[node] - 1e-6)
  }
  // no walking or swimming step from one column into the next costs less
  const cheapest = Math.min(walk, SWIM, liquid)

  // offer the node (x,y,z) reached from `parent` at extra cost
  function reach (parent, x, y, z, cost, move, breaks, opens, put, H = y, jump = false, span = 0, sink = false, drop = undefined) {
    // every staircase to a place off to one side lays as many blocks as the two straight legs, and
    // is slower and harder to walk: a corner in a bridge costs extra
    // A search that starts part way along a bridge is told which way that runs; its start counts
    // as a floor, though that block is still to be laid.
    if (move === 'bridge') {
      const before = nodes.parent[parent]
      let turns = false
      if (before) turns = nodes.move[parent] === 'bridge' && (x - nodes.x[parent] !== nodes.x[parent] - nodes.x[before] || z - nodes.z[parent] !== nodes.z[parent] - nodes.z[before])
      else if (heading) turns = x - nodes.x[parent] !== heading[0] || z - nodes.z[parent] !== heading[1]
      if (turns) cost += TURN
    }
    if (!(cost < Infinity)) return
    const known = pages.nodes(pages.page(x, y, z))
    const i = ((y & 15) << 8) | ((z & 15) << 4) | (x & 15)
    let node = known[i]
    // penalties only add: no need to work them out for a way that is no better without
    if (node && (nodes.closed[node] || nodes.g[parent] + cost >= nodes.g[node] - 1e-6)) return
    let penalty
    let pen = NaN
    if (move === 'pillar' || move === 'stack') penalty = world.zoneCost('step', x, y, z)
    else if (move === 'bridge') penalty = world.penalty(x, y, z, true)
    else {
      pen = node ? nodes.pen[node] : NaN
      // (NaN: not worked out yet)
      if (pen !== pen) pen = world.penalty(x, y, z, false) // eslint-disable-line no-self-compare
      penalty = pen
    }
    const g = nodes.g[parent] + cost + penalty
    if (node) {
      if (pen === pen) nodes.pen[node] = pen // eslint-disable-line no-self-compare
      if (g >= nodes.g[node] - 1e-6) return
    } else {
      node = known[i] = nodes.add(x, y, z, h(x, y, z), rise(x, y, z))
      nodes.pen[node] = pen
    }
    nodes.g[node] = g
    nodes.f[node] = rank(node)
    nodes.parent[node] = parent
    nodes.move[node] = move
    nodes.breaks[node] = breaks
    nodes.place[node] = put
    nodes.open[node] = opens
    nodes.drop[node] = drop
    nodes.H[node] = H
    nodes.bits[node] = (jump ? 1 : 0) | (sink ? 2 : 0)
    const framed = move === 'stack' || move === 'reach'
    nodes.placed[node] = nodes.placed[parent] + (put && !framed ? 1 : 0)
    nodes.frames[node] = nodes.frames[parent] + (framed ? 1 : 0)
    nodes.span[node] = span
    nodes.push(node)
  }

  function unloaded (node) {
    world.why.unloaded++
    const score = nodes.g[node] + nodes.h[node] * 1.25 + 4
    if (node !== first && score < frontierScore) {
      frontier = node
      frontierScore = score
    }
  }

  // what a block of water costs: a swimmer needs it two deep
  const waterCost = (x, y, z) => rules.swim && (world.f(x, y - 1, z) | world.f(x, y + 1, z)) & F.WATER && world.f(x, y - 1, z) >= 0 ? SWIM : liquid
  // a place under water with no room to stand up in
  const lowWater = (x, y, z) => {
    const head = world.f(x, y + 1, z)
    return (world.f(x, y, z) & F.WATER) !== 0 && head >= 0 && (head & (F.SOLID | F.WATER)) === F.SOLID
  }

  // the height of the block one stands on, as floorCell() has it
  const underfoot = (x, y, z) => {
    const f = world.f(x, y, z)
    return f >= 0 && f & F.SOLID && world.top(x, y, z) < 0.8 ? y : y - 1
  }
  const slowAt = (x, y, z) => {
    const state = world.state(x, y, z)
    return state > 0 ? table.speed(state) : 1
  }
  // is there something beside or below the cell to set a block against
  const holds = (x, y, z) => (world.f(x, y, z) & (F.SOLID | F.NOPLACE)) === F.SOLID
  const held = (x, y, z) => holds(x, y - 1, z) || holds(x + 1, y, z) || holds(x - 1, y, z) || holds(x, y, z + 1) || holds(x, y, z - 1)

  // scratch lists for what a move digs and opens: nearly always empty, and only kept if not
  const breaks = []
  const opens = []
  const kept = (list) => list.length ? list.slice() : undefined
  // is there something with a side to it (door, pane, ladder) around the column
  const sided = (x, y, z) => {
    for (let d = -1; d <= 1; d++) {
      const f = world.f(x, y + d, z)
      if (f >= 0 && f & F.SIDES) return true
    }
    return false
  }

  function expand (n) {
    const x = nodes.x[n]
    const y = nodes.y[n]
    const z = nodes.z[n]
    const H = nodes.H[n]
    const g = nodes.g[n]
    const move = nodes.move[n]
    const hereF = world.f(x, y, z)
    const inWater = (hereF & F.WATER) !== 0
    // A swimmer goes through a gap one block high; in there it can do nothing else.
    const low = rules.swim && inWater && lowWater(x, y, z)
    if (rules.swim && inWater) {
      for (const [dx, dz] of SIDES) {
        if (lowWater(x + dx, y, z + dz)) reach(n, x + dx, y, z + dz, SWIM + 1, 'crawl')
        else if (low && world.f(x + dx, y, z + dz) & F.WATER && world.body(x + dx, z + dz, y) === 0) reach(n, x + dx, y, z + dz, SWIM, 'swim')
      }
      if (low) return
    }
    const onClimb = (hereF & F.CLIMB) !== 0
    // standing on something, not floating or hanging
    const grounded = move === 'pillar' || move === 'bridge' || move === 'stack' || move === 'reach' || move === 'raft' || world.footing(x, y, z) !== null
    const gone = nodes.breaks[n]?.length ? nodes.breaks[n] : null
    const floorY = underfoot(x, y, z)
    const floorF = world.f(x, floorY, z)
    const noJump = grounded && floorF >= 0 && (floorF & F.NOJUMP) !== 0
    const canPlace = scaffold - nodes.placed[n] > 0
    const slowHere = grounded ? slowAt(x, floorY, z) : 1
    const framesLeft = (rules.frames ?? 0) - nodes.frames[n] > 0
    // how far the piece of scaffolding underfoot is from what holds it, -1 if there is none
    let span = -1
    if (move === 'stack' || move === 'reach') span = nodes.span[n]
    else if (framesLeft && world.f(x, y - 1, z) >= 0 && world.f(x, y - 1, z) & F.SCAFFOLD) span = table.distance(world.state(x, y - 1, z))

    for (let s = 0; s < 4; s++) {
      const [dx, dz] = SIDES[s]
      const tx = x + dx
      const tz = z + dz
      const tHere = world.f(tx, y, tz)
      if (tHere < 0) { unloaded(n); continue }
      const wetThere = (tHere & (F.WATER | F.CLIMB)) !== 0

      // --- walk, wade, swim, step or jump up ---
      let level = false // is there anything to walk onto at this level?
      for (let ty = y + 1; ty >= y - 1; ty--) {
        let HB = world.footing(tx, ty, tz)
        if (HB === null && ty === y && wetThere) HB = y
        if (HB === null) continue
        const rise = HB - H
        if (rise > 1.25 || rise < -1.25) continue
        if (ty >= y) level = true
        if (beaten(tx, ty, tz, g + cheapest)) continue
        // (only when needed: setting the length of an array is not cheap)
        if (breaks.length) breaks.length = 0
        if (opens.length) opens.length = 0
        // what has to be opened or dug: the body at the far side, and head room to get up
        let room = world.body(tx, tz, HB, breaks, opens)
        if (rise > 0.01) room += world.body(x, z, HB, breaks, opens, gone)
        else if (rise < -0.01) room += world.body(tx, tz, H, breaks, opens)
        if (room === Infinity) continue
        const cross = world.crossing(x, z, H, tx, tz, HB, s, opens, breaks, gone)
        if (!cross || cross.peak - H > 1.25) continue
        const jump = cross.rise > 0.6 && !onClimb
        if (jump) {
          if (noJump || !(grounded || inWater || onClimb)) continue
          // out of deep water one jumps from the surface only
          if (inWater && !grounded && world.f(x, y + 1, z) & F.WATER) continue
        }
        const wet = inWater || (world.f(tx, ty, tz) & F.WATER) !== 0
        const slow = Math.max(slowHere, slowAt(tx, underfoot(tx, ty, tz), tz))
        // without ground under the feet digging takes five times as long
        const adrift = inWater && !grounded && breaks.length ? room * 4 : 0
        let cost = (wet ? (world.f(tx, ty, tz) & F.WATER ? waterCost(tx, ty, tz) : liquid) : walk * slow) + (jump ? 3 + (inWater ? 8 : 0) : 0) + room + adrift
        // something in between that is higher than both ends
        if (cross.peak > Math.max(H, HB) + 0.01) cost += world.body(x, z, cross.peak, breaks, opens, gone) + world.body(tx, tz, cross.peak, breaks, opens)
        reach(n, tx, ty, tz, cost, jump ? 'up' : 'walk', kept(breaks), kept(opens), undefined, HB, jump)
      }

      // --- out of the water onto a bank too high to reach: a block laid in the water beside ---
      if (inWater && !grounded && canPlace && wetThere && tHere & F.WATER && !(world.f(x, y + 1, z) & F.WATER) &&
        world.body(tx, tz, y + 1) === 0 && world.body(x, z, y + 1) === 0 && world.mayPlace(tx, y, tz) &&
        held(tx, y, tz)) {
        reach(n, tx, y + 1, tz, PLACE + liquid + 8, 'raft', undefined, undefined, [tx, y, tz])
      }

      // --- bridge over nothing: sneaking out to the edge and laying the next block ---
      if (!level && !wetThere && (grounded || inWater) && Math.abs(H - y) <= 0.6 && world.mayPlace(tx, y - 1, tz)) {
        if (canPlace) {
          if (!beaten(tx, y, tz, g + walk + PLACE + 10 * (rules.placeCost ?? 1) / 4)) {
          if (breaks.length) breaks.length = 0
          if (opens.length) opens.length = 0
          const room = world.body(tx, tz, y, breaks, opens)
          const cross = world.crossing(x, z, H, tx, tz, y, s, opens, breaks, gone)
          if (cross && cross.rise <= 0.6) {
            const cost = walk + PLACE + 10 * (rules.placeCost ?? 1) / 4 + room
            reach(n, tx, y, tz, cost, 'bridge', kept(breaks), kept(opens), [tx, y - 1, tz])
          }
          }
        } else world.why.noBlocks++
      }

      // --- reach out: scaffolding on from the piece underfoot, six from what holds it at most ---
      if (!level && !wetThere && span >= 0 && span < 6 && framesLeft && Math.abs(H - y) < 0.01 &&
        world.mayPlace(tx, y - 1, tz) && world.body(tx, tz, y) === 0) {
        reach(n, tx, y, tz, walk + PLACE + 2, 'reach', undefined, undefined, [tx, y - 1, tz], y, false, span + 1)
      }

      // --- down: step off an edge and fall ---
      if (!wetThere && world.surface(tx, y, tz) === null && world.body(tx, tz, H) === 0 && world.crossing(x, z, H, tx, tz, H - 0.01, s, null, null, gone)) {
        for (let cy = Math.floor(H - 0.01) | 0; cy >= H - WATER_FALL; cy--) {
          const c = world.f(tx, cy, tz)
          if (c < 0) { unloaded(n); break }
          if (c & F.LAVA || (c & F.HARM && !(c & F.SOLID))) { world.why.harm++; break }
          if (world.avoided(tx, cy, tz)) break
          if (c & F.SOLID) {
            const S = cy + world.top(tx, cy, tz)
            if (c & (F.HARM | F.HOT | F.NOSTAND)) { world.why.harm++; break }
            const fall = H - S
            if (fall > 0.6 && fall <= maxDrop + 0.01) {
              const ty = Math.floor(S + 0.2) | 0
              const trample = table.id(world.state(tx, cy, tz)) === farmland ? 6 : 0
              reach(n, tx, ty, tz, walk + fall * 1.2 + (fall > 2 ? 2 : 0) + trample, 'fall', undefined, undefined, undefined, S)
            }
            break
          }
          if (c & F.WATER) {
            reach(n, tx, cy, tz, walk + (H - cy) * 1.2 + 3, 'fall')
            break
          }
          if (c & F.SCAFFOLD) {
            const fall = H - (cy + 1)
            if (fall > 0.6 && fall <= maxDrop + 0.01) reach(n, tx, cy + 1, tz, walk + fall * 1.2 + (fall > 2 ? 2 : 0), 'fall')
            // from further up: sneak, and it takes the fall
            else if (fall > maxDrop && world.f(tx, cy - 1, tz) >= 0 && world.f(tx, cy - 1, tz) & (F.SCAFFOLD | F.SOLID)) reach(n, tx, cy, tz, walk + fall * 1.2 + 14, 'fall', undefined, undefined, undefined, cy, false, 0, true)
            break
          }
          if (c & F.CLIMB) {
            if (H - cy <= maxDrop) reach(n, tx, cy, tz, walk + (H - cy) * 1.5, 'fall')
            break
          }
        }
      }

      // --- across a gap ---
      if (rules.allowParkour && grounded && !inWater && !noJump && !level && !wetThere) parkour(n, s)

      // --- over the edge with a water bucket ---
      if (rules.mlg && grounded && !inWater && !level) bucketDrop(n, dx, dz)
    }

    // --- round a corner over nothing ---
    if (rules.allowParkour && grounded && !inWater && !noJump && !onClimb && Math.abs(H - y) <= 0.01 &&
      rules.food !== false && rules.allowSprinting !== false) cornerJumps(n)

    // --- diagonal: only past free corners, the server does not allow cutting them ---
    for (const [dx, dz] of CORNERS) {
      const tx = x + dx
      const tz = z + dz
      const tHere = world.f(tx, y, tz)
      if (tHere < 0) continue
      const wet = inWater || (tHere & F.WATER) !== 0
      for (const ty of [y, y - 1]) {
        let HB = world.surface(tx, ty, tz)
        if (HB === null && tHere & F.WATER) HB = ty
        if (HB === null) continue
        if (ty === y ? Math.abs(HB - H) > 0.6 : H - HB > 1.1 || HB > H) continue
        // (one that is beaten still ends the looking, but only if nothing else is in its way)
        const lost = beaten(tx, ty, tz, g + Math.min(sprint ? DIAG : 6.5, SWIM * Math.SQRT2, liquid * Math.SQRT2))
        if (lost && ty !== y) continue
        const at = Math.max(H, HB)
        // nothing at all in the way of the corners, not even at a side
        if (world.body(tx, z, at) || world.body(x, tz, at) || world.body(tx, tz, HB) || world.body(tx, tz, at)) continue
        if (((world.f(tx, y - 1, z) | world.f(x, y - 1, tz)) & (F.LAVA | F.HOT)) !== 0) continue
        if (sided(x, y, z) || sided(tx, y, z) || sided(x, y, tz) || sided(tx, y, tz)) continue
        if (lost) break
        const slow = Math.max(slowHere, slowAt(tx, underfoot(tx, ty, tz), tz))
        reach(n, tx, ty, tz, wet ? (tHere & F.WATER ? waterCost(tx, ty, tz) : liquid) * Math.SQRT2 : (sprint ? DIAG : 6.5) * slow + (ty < y ? 2 : 0), 'diag', undefined, undefined, undefined, HB)
        break
      }
    }

    // --- straight up ---
    const above = world.f(x, y + 1, z)
    if (above >= 0 && inWater && above & F.WATER) {
      const breaks = []
      reach(n, x, y + 1, z, (rules.swim ? SWIM : 6) + world.body(x, z, y + 1, breaks, null), 'swim', breaks)
    }
    if (above >= 0 && (onClimb || above & F.CLIMB) && world.body(x, z, y + 1) === 0) {
      reach(n, x, y + 1, z, hereF & F.SCAFFOLD ? 8.5 : 7, 'climb')
    }
    // scaffolding set where one stands, and up in it
    if (framesLeft && grounded && !inWater && !onClimb && Math.abs(H - y) < 0.01 && world.mayPlace(x, y, z) &&
      !(world.f(x, y, z) & F.WATER) && world.body(x, z, y + 1) === 0) {
      reach(n, x, y + 1, z, PLACE + 9, 'stack', undefined, undefined, [x, y, z])
    }
    if (rules.allow1by1towers && grounded && !inWater && !onClimb && !noJump && Math.abs(H - y) < 0.01) {
      if (!canPlace) world.why.noBlocks++
      else if (world.mayPlace(x, y, z) && !(world.f(x, y, z) & F.WATER)) {
        const breaks = []
        const cost = 8 + PLACE + 10 * (rules.placeCost ?? 1) / 4 + world.body(x, z, y + 1.25, breaks, null, gone)
        reach(n, x, y + 1, z, cost, 'pillar', breaks, undefined, [x, y, z])
      }
    }

    // --- straight down ---
    const under = world.f(x, y - 1, z)
    if (under < 0) return
    if (under & (F.WATER | F.CLIMB) && world.open(x, y - 1, z)) {
      reach(n, x, y - 1, z, under & F.CLIMB ? 7 : rules.swim ? SWIM + 1 : 8, under & F.CLIMB ? 'climb' : 'swim')
    } else if (rules.canDig && grounded && !inWater && floorF >= 0 && floorF & F.SOLID) {
      const cost = world.breakCost(x, floorY, z)
      if (cost === Infinity) return
      const floor = [x, floorY, z]
      // where the fall ends: not deeper than is harmless, and never in lava
      for (let cy = floorY - 1; cy >= floorY - maxDrop - 1; cy--) {
        const c = world.f(x, cy, z)
        if (c < 0 || c & (F.LAVA | F.HARM | F.HOT)) return
        if (c & F.WATER) return reach(n, x, cy, z, cost + 6, 'digdown', [floor])
        if (!(c & F.SOLID)) continue
        const S = cy + world.top(x, cy, z)
        if (!(c & F.NOSTAND) && H - S <= maxDrop + 0.01) reach(n, x, Math.floor(S + 0.2) | 0, z, cost + 2 + (H - S), 'digdown', [floor], undefined, undefined, S)
        return
      }
    }
  }

  // Across one to three blocks, level, one down, or one up over one or two. The long ones and
  // the upward ones only where a miss costs nothing, and with a block to take a run from.
  function parkour (n, s) {
    const x = nodes.x[n]
    const y = nodes.y[n]
    const z = nodes.z[n]
    const H = nodes.H[n]
    const [dx, dz] = SIDES[s]
    // from and to flat ground only
    if (Math.abs(H - y) > 0.01 || world.body(x, z, y + 0.9)) return
    const runUp = world.surface(x - dx, y, z - dz) === y && !world.body(x - dx, z - dz, y)
    const fast = sprint && rules.food !== false
    let deadly = false
    let high = true // room for the higher arc of a jump upwards
    for (let gap = 1; gap <= (fast ? 3 : 1); gap++) {
      const gx = x + dx * gap
      const gz = z + dz * gap
      if (world.body(gx, gz, y) || world.body(gx, gz, y + 0.9)) return
      if (world.surface(gx, y, gz) !== null || world.f(gx, y - 1, gz) < 0) return
      const drop = world.dropBeside(gx, y, gz)
      if (drop) deadly = true
      // more than one block over something that would hurt is not worth it
      if (deadly && gap > 1) return
      high = high && !world.body(gx, gz, y + 1.9)
      const lx = x + dx * (gap + 1)
      const lz = z + dz * (gap + 1)
      const cost = WALK * (gap + 1) + 7 + (deadly ? (drop === 2 ? 40 : 16) : 0)
      for (const ly of [y + 1, y, y - 1]) {
        const up = ly > y
        const long = gap === 3 || (up && gap === 2)
        if (up && (deadly || gap > 2 || !high || world.body(x, z, y + 1.9))) continue
        if (long && (deadly || !runUp)) continue
        const total = cost + Math.max(0, y - ly) * 2 + (up ? 3 : 0) + (long ? 6 : 0)
        if (beaten(lx, ly, lz, nodes.g[n] + total) || world.surface(lx, ly, lz) !== ly) continue
        if (world.body(lx, lz, ly) || (!up && world.body(lx, lz, y + 0.9))) continue
        reach(n, lx, ly, lz, total, 'parkour')
      }
    }
  }

  function cornerJumps (n) {
    const x = nodes.x[n]
    const y = nodes.y[n]
    const z = nodes.z[n]
    // almost every place has ground on all four corners, and is done with here: one look each
    for (let c = 0; c < 4; c++) {
      const [sx, sz] = CORNERS[c]
      if (world.surface(x + sx, y, z + sz) !== null) continue
      for (let i = c; i < CORNER_JUMPS.length; i += 4) cornerJump(n, CORNER_JUMPS[i][0], CORNER_JUMPS[i][1])
    }
  }

  // Level or one down, and only where a miss costs nothing: the cells between are all gap.
  function cornerJump (n, dx, dz) {
    const x = nodes.x[n]
    const y = nodes.y[n]
    const z = nodes.z[n]
    const sx = Math.sign(dx)
    const sz = Math.sign(dz)
    for (const ly of [y, y - 1]) {
      const cost = WALK * Math.hypot(dx, dz) + 9
      if (beaten(x + dx, ly, z + dz, nodes.g[n] + cost) || world.surface(x + dx, ly, z + dz) !== ly || world.body(x + dx, z + dz, ly)) continue
      let free = !world.body(x, z, y + 0.9)
      for (let i = 0; free && i <= Math.abs(dx); i++) {
        for (let k = 0; free && k <= Math.abs(dz); k++) {
          const cx = x + sx * i
          const cz = z + sz * k
          if ((i === 0 && k === 0) || (i === Math.abs(dx) && k === Math.abs(dz))) continue
          free = !world.body(cx, cz, y) && !world.body(cx, cz, y + 0.9) && world.surface(cx, y, cz) === null &&
            world.f(cx, y - 1, cz) >= 0 && !world.dropBeside(cx, y, cz)
        }
      }
      if (free) reach(n, x + dx, ly, z + dz, cost, 'parkour')
    }
  }

  // the same conditions as drops.landing()
  function bucketDrop (n, dx, dz) {
    const x = nodes.x[n]
    const y = nodes.y[n]
    const z = nodes.z[n]
    const tx = x + dx
    const tz = z + dz
    const clear = (cx, cy, cz) => {
      const c = world.f(cx, cy, cz)
      return c >= 0 && !(c & (F.SOLID | F.WATER | F.LAVA | F.HARM | F.CLIMB))
    }
    if (!clear(tx, y, tz) || !clear(tx, y + 1, tz)) return
    for (let height = 0; height <= MLG_MAX; height++) {
      const py = y - height
      const c = world.f(tx, py - 1, tz)
      if (c < 0 || c & (F.LAVA | F.HARM | F.WATER | F.CLIMB)) return
      if (!(c & F.SOLID)) continue
      if (height < MLG_MIN || !(c & F.FULL)) return
      for (let ax = -1; ax <= 1; ax++) {
        for (let az = -1; az <= 1; az++) {
          for (let ay = -1; ay <= 1; ay++) if (world.f(tx + ax, py + ay, tz + az) & (F.LAVA | F.HARM)) return
        }
      }
      const side = [dx, dz]
      if (rules.mlg.blacklist?.includes(`drop(${x}, ${y}, ${z})${side}`)) return
      if (rules.mlg.hostiles?.some(([hx, hy, hz]) => Math.hypot(hx - tx, hy - py, hz - tz) < 8)) return
      const lethal = height - 3 >= rules.mlg.health ? 100 : 0
      reach(n, tx, py, tz, MLG_COST + height + lethal, 'drop', undefined, undefined, undefined, py, false, 0, false, { cell: [x, y, z], side, height })
      return
    }
  }

  // step(), committed() and corner() read a way as linked objects: only what they ask for
  const views = new Map()
  const view = (n) => {
    let v = views.get(n)
    if (v) return v
    const missing = []
    for (let k = n; k && !views.has(k); k = nodes.parent[k]) missing.push(k)
    for (let i = missing.length - 1; i >= 0; i--) {
      const k = missing[i]
      views.set(k, v = {
        x: nodes.x[k],
        y: nodes.y[k],
        z: nodes.z[k],
        g: nodes.g[k],
        h: nodes.h[k],
        H: nodes.H[k],
        move: nodes.move[k],
        parent: nodes.parent[k] ? views.get(nodes.parent[k]) : null,
        breaks: nodes.breaks[k],
        place: nodes.place[k],
        open: nodes.open[k],
        drop: nodes.drop[k],
        jump: (nodes.bits[k] & 1) !== 0,
        sink: (nodes.bits[k] & 2) !== 0
      })
    }
    return v
  }

  // no way at all: nothing to walk towards either
  const hopeless = (why) => ({
    status: 'noPath',
    steps: [],
    cost: 0,
    expanded,
    time: performance.now() - began,
    left: nodes.h[first],
    hopeless: true,
    reason: `${why}, looked at ${expanded} places`
  })
  const checking = rules.enclosedCheck !== false
  if (checking && nowhereToStand(world, goal) && !goal.isEnd(place(start.x, start.y, start.z))) return hopeless('there is nothing to stand on at the goal')

  let end = 0
  let status = 'noPath'
  while (nodes.size) {
    const node = nodes.pop()
    if (goal.isEnd(place(nodes.x[node], nodes.y[node], nodes.z[node]))) {
      end = node
      status = 'success'
      break
    }
    if (frontier && nodes.f[node] >= frontierScore) {
      end = frontier
      status = 'partial'
      break
    }
    nodes.closed[node] = 1
    const score = nodes.h[node] + nodes.g[node] * 0.1
    if (score < bestScore) {
      best = node
      bestScore = score
    }
    expand(node)
    if (expanded + 1 === (rules.doubt ?? DOUBT) && checking && shutIn(world, goal, start)) return hopeless('the goal is shut in')
    if (++expanded === 6000 || expanded === 24000) {
      weight = expanded === 6000 ? 2 : 3.5
      for (let i = 0; i < nodes.size; i++) nodes.f[nodes.queue[i]] = rank(nodes.queue[i])
      nodes.sort()
    }
    if (early && (expanded & 127) === 0 && performance.now() - began >= earlyAt) {
      views.clear() // ways change while the search goes on
      const candidates = Array.from(nodes.queue.subarray(0, Math.min(24, nodes.size)), view)
      const found = committed(view(best), candidates, performance.now() - began >= 2 * (rules.earlyMs ?? EARLY))
      if (found) {
        const steps = found.map((n) => step(world, n))
        careful(world, steps, start.H ?? start.y)
        early({ status: 'partial', early: true, steps, expanded, time: performance.now() - began, cost: found[found.length - 1].g, left: found[found.length - 1].h })
        early = null
      } else earlyAt += 40
    }
    if ((expanded & 255) === 0) {
      if (aborted()) return { status: 'aborted', steps: [], expanded }
      if (expanded >= (rules.maxNodes ?? MAX_NODES) || performance.now() - began > budget) {
        status = 'timeout'
        break
      }
    }
  }

  if (!end) {
    if (status === 'timeout') {
      // walk towards the most promising place and go on searching from there
      end = frontier && frontierScore < bestScore * 1.3 ? frontier : best
      status = end !== first ? 'partial' : 'timeout'
    } else if (frontier) {
      end = frontier
      status = 'partial'
    } else end = best
  }

  views.clear()
  end = view(end)
  let steps = []
  for (let n = end; n && n.parent; n = n.parent) steps.push(n)
  steps.reverse()
  // A plan that stops short turns its bridge towards wherever it happened to get. Up to the corner
  // it is sound; which way to turn is for the search that carries on from there.
  if (status === 'partial') {
    const at = corner(steps)
    if (at >= 4) {
      steps = steps.slice(0, at)
      end = steps[at - 1]
    }
  }
  const result = {
    status,
    cost: end.g,
    expanded,
    time: performance.now() - began,
    // how much is left, to tell progress from going round in circles
    left: end.h,
    steps: steps.map((n) => step(world, n))
  }
  careful(world, result.steps, start.H ?? start.y)
  if (status === 'noPath' || status === 'timeout') result.reason = explain(world, goal, view(best), view(first), expanded, status)
  return result
}

function step (world, n) {
  const f = world.f(n.x, n.y, n.z)
  const p = n.parent
  const dx = Math.sign(n.x - p.x)
  const dz = Math.sign(n.z - p.z)
  const out = {
    x: n.x,
    y: n.y,
    z: n.z,
    h: n.H,
    move: n.move,
    water: (f & F.WATER) !== 0,
    climb: (f & F.CLIMB) !== 0
  }
  if (n.jump) out.jump = true
  // from the top down: nothing falls on what is still to be dug
  if (n.breaks?.length) out.breaks = [...n.breaks].sort((a, b) => b[1] - a[1])
  if (n.place) out.place = n.place
  if (n.open?.length) out.open = n.open
  if (n.drop) out.drop = n.drop
  if (n.sink) out.sink = true
  // nothing to either side of the way: no running here
  if ((dx === 0) !== (dz === 0)) {
    const sides = [world.dropBeside(n.x + dz, n.y, n.z + dx), world.dropBeside(n.x - dz, n.y, n.z - dx)]
    if (sides[0] && sides[1]) out.narrow = Math.max(...sides)
    else if (sides[0] || sides[1]) out.edge = Math.max(...sides)
  }
  return out
}

// the first step of a bridge that goes another way than the one before it, -1 if there is none
function corner (steps) {
  for (let i = 1; i < steps.length; i++) {
    const [a, b] = [steps[i - 1], steps[i]]
    if (a.move === 'bridge' && b.move === 'bridge' && (b.x - b.parent.x !== a.x - a.parent.x || b.z - b.parent.z !== a.z - a.parent.z)) return i
  }
  return -1
}

// The steps to be walked exactly and without speed: beside what hurts to touch, and a step down
// with another drop right behind it, which running would take in one fall that hurts.
function careful (world, steps, from) {
  steps.forEach((s, i) => {
    const before = i ? steps[i - 1].h : from
    const after = steps[i + 1]?.h
    if (s.h < before - 0.5 && after !== undefined && before - after > 3) s.careful = true
    // on the level such a place is walked past cleanly; a jump there drifts into it
    if (Math.abs(s.h - before) < 0.1) return
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (let dy = -1; dy <= 1; dy++) {
          const f = world.f(s.x + dx, s.y + dy, s.z + dz)
          if ((dx || dz) && f >= 0 && f & F.HARM) s.careful = true
        }
      }
    }
  })
}

// why there is no way, in words
function explain (world, goal, best, first, expanded, status) {
  const parts = []
  parts.push(status === 'timeout'
    ? `gave up after looking at ${expanded} places`
    : `all ${expanded} reachable places looked at`)
  parts.push(`closest is ${best.x} ${best.y} ${best.z}${best === first ? ' (where I stand)' : ''}`)
  if (goal.x !== undefined && goal.z !== undefined) {
    const gy = goal.y ?? best.y
    const f = world.f(goal.x, gy, goal.z)
    if (f < 0) parts.push('the goal is in unloaded chunks')
    else if (f & F.LAVA) parts.push('the goal is in lava')
    else if (goal.range === undefined && !world.open(goal.x, gy, goal.z)) parts.push('the goal cell is not free')
  }
  const why = world.why
  if (why.noBlocks) parts.push('no blocks to build with')
  if (!world.rules.canDig) parts.push('digging is off')
  if (why.tool) parts.push('blocks too hard for my tools')
  if (why.flows) parts.push('digging would let water or lava in')
  if (why.falling) parts.push('gravel or sand above')
  if (why.harm) parts.push('lava or harmful blocks below the edges')
  return parts.join(', ')
}

module.exports = { search, Terrain, Heap }
