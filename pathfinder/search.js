// A* over the places a player can stand, swim or hang, with the moves a player can make between
// them. Costs are in game ticks. Pure: it only reads a grid, so it runs in the worker.
//
// "Unloaded" is not a wall: a node next to a column that is not there yet is a candidate end of
// the path, valued at what is left to the goal from there. So a far goal is answered as soon as
// the best way to the edge of the known world is certain.
const { F } = require('./blocks')

const WALK = 3.6 // ticks per block, sprinting
const DIAG = WALK * Math.SQRT2
const PLACE = 10
const SWIM = 5.5 // ticks per block of sprint-swimming
const WEIGHT = 1.15
const TURN = 2 // what a corner in a bridge costs, in blocks walked
const MAX_NODES = 400000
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

// planned water-bucket drops, the same limits as skills/drops.js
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
  }

  name (x, y, z) {
    const state = this.grid.get(x, y, z)
    return state < 0 ? null : this.table.name(state)
  }

  state (x, y, z) { return this.grid.get(x, y, z) }

  // flags of a cell, -1 if unloaded
  f (x, y, z) {
    const state = this.grid.get(x, y, z)
    return state < 0 ? -1 : this.table.flags(state)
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
    const f = this.table.flags(state)
    if (f & F.LAVA || this.avoided(x, cy, z)) return Infinity
    const solid = this.intrudes(x, cy, z, H)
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
    const blockers = []
    // s counts as SIDES does (+x first), the block table's sides as west, east, north, south
    for (const [x, z, side, mine] of [[ax, az, s ^ 1, true], [bx, bz, s, false]]) {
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
    for (const [x, cy, z, state, side, lo, hi] of blockers) {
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
    for (const [dx, dz] of SIDES) {
      for (let dy = -1; dy <= 1; dy++) {
        const f = this.f(x + dx, y + dy, z + dz)
        if (f < 0) continue
        if (f & F.LAVA) cost += 14
        else if (f & F.HARM && dy >= 0) cost += 3 // a jump beside it clips it with the edge of a shoe
      }
      const drop = sneaking ? 0 : this.dropBeside(x + dx, y, z + dz)
      if (drop) cost += drop === 2 ? (nether ? 16 : 10) : (nether ? 6 : 0.8)
    }
    for (const [dx, dz] of CORNERS) {
      for (let dy = -1; dy <= 0; dy++) {
        const f = this.f(x + dx, y + dy, z + dz)
        if (f >= 0 && f & F.LAVA) cost += 4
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

const has = (cells, x, y, z) => cells.some((c) => c[0] === x && c[1] === y && c[2] === z)

function search (grid, table, request, aborted = () => false) {
  const { start, goal, rules } = request
  const world = new Terrain(grid, table, rules)
  if (goal.world !== undefined) goal.world = world
  const sprint = rules.allowSprinting !== false
  const walk = sprint ? WALK : 4.6
  const budget = rules.budgetMs ?? 1500
  const began = performance.now()
  const scaffold = rules.scaffold ?? 0
  const maxDrop = rules.maxDropDown ?? 3
  const liquid = 9 * (rules.liquidCost ?? 1) / 3 + 3

  const nodes = new Map()
  const open = new Heap()
  const h = (x, y, z) => goal.heuristic({ x, y, z })

  const first = { x: start.x, y: start.y, z: start.z, g: 0, h: h(start.x, start.y, start.z), f: 0, parent: null, placed: 0, frames: 0, span: 0, closed: false, index: 0, H: start.H ?? start.y, move: start.heading ? 'bridge' : 'start', heading: start.heading }
  first.f = first.h * WEIGHT
  nodes.set(cellKey(first.x, first.y, first.z), first)
  open.push(first)

  let best = first // closest to the goal
  let bestScore = first.h
  let frontier = null
  let frontierScore = Infinity
  let expanded = 0
  // How much the guess of what is left counts. Digging costs ten times the guess, so a long dig
  // would look at everything around first: after a while, head for the goal more bluntly.
  let weight = WEIGHT

  // offer the node (x,y,z) reached from `parent` at extra cost
  function reach (parent, x, y, z, cost, move, extra) {
    // every staircase to a place off to one side lays as many blocks as the two straight legs, and
    // is slower and harder to walk: a corner in a bridge costs extra
    // A search that starts part way along a bridge is told which way that runs; its start counts
    // as a floor, though that block is still to be laid.
    if (move === 'bridge') {
      const before = parent.parent
      const way = before ? parent.move === 'bridge' && [parent.x - before.x, parent.z - before.z] : parent.heading
      if (way && (x - parent.x !== way[0] || z - parent.z !== way[1])) cost += TURN
    }
    if (!(cost < Infinity)) return
    const k = cellKey(x, y, z)
    let node = nodes.get(k)
    // penalties only add: no need to work them out for a way that is no better without
    if (node && (node.closed || parent.g + cost >= node.g - 1e-6)) return
    const penalty = move === 'pillar' || move === 'stack' ? world.zoneCost('step', x, y, z) : world.penalty(x, y, z, move === 'bridge')
    const g = parent.g + cost + penalty
    if (node) {
      if (node.closed || g >= node.g - 1e-6) return
    } else {
      node = { x, y, z, g: 0, h: h(x, y, z), f: 0, parent: null, placed: 0, frames: 0, span: 0, closed: false, index: -1, H: y, move: '' }
      nodes.set(k, node)
    }
    node.g = g
    node.f = g + node.h * weight
    node.parent = parent
    node.move = move
    node.breaks = extra?.breaks
    node.place = extra?.place
    node.open = extra?.open
    node.drop = extra?.drop
    node.H = extra?.H ?? y
    node.jump = !!extra?.jump
    const framed = move === 'stack' || move === 'reach'
    node.placed = parent.placed + (extra?.place && !framed ? 1 : 0)
    node.frames = parent.frames + (framed ? 1 : 0)
    node.span = extra?.span ?? 0
    node.sink = !!extra?.sink
    if (node.index < 0) open.push(node)
    else open.update(node)
  }

  function unloaded (node) {
    world.why.unloaded++
    const score = node.g + node.h * 1.25 + 4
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

  function expand (n) {
    const { x, y, z, H } = n
    const hereF = world.f(x, y, z)
    const inWater = (hereF & F.WATER) !== 0
    // A swimmer goes through a gap one block high; in there it can do nothing else.
    const low = rules.swim && inWater && lowWater(x, y, z)
    if (rules.swim && inWater) {
      for (const [dx, dz] of SIDES) {
        if (lowWater(x + dx, y, z + dz)) reach(n, x + dx, y, z + dz, SWIM + 1, 'crawl', null)
        else if (low && world.f(x + dx, y, z + dz) & F.WATER && world.body(x + dx, z + dz, y) === 0) reach(n, x + dx, y, z + dz, SWIM, 'swim', null)
      }
      if (low) return
    }
    const onClimb = (hereF & F.CLIMB) !== 0
    // standing on something, not floating or hanging
    const grounded = n.move === 'pillar' || n.move === 'bridge' || n.move === 'stack' || n.move === 'reach' || n.move === 'raft' || world.footing(x, y, z) !== null
    const gone = n.breaks?.length ? n.breaks : null
    const floor = world.floorCell(x, y, z)
    const floorF = world.f(...floor)
    const noJump = grounded && floorF >= 0 && (floorF & F.NOJUMP) !== 0
    const canPlace = scaffold - n.placed > 0
    const slowHere = grounded ? world.slow(floor) : 1
    const framesLeft = (rules.frames ?? 0) - n.frames > 0
    // how far the piece of scaffolding underfoot is from what holds it, -1 if there is none
    let span = -1
    if (n.move === 'stack' || n.move === 'reach') span = n.span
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
        const breaks = []
        const opens = []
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
        const slow = Math.max(slowHere, world.slow(world.floorCell(tx, ty, tz)))
        // without ground under the feet digging takes five times as long
        const adrift = inWater && !grounded && breaks.length ? room * 4 : 0
        let cost = (wet ? (world.f(tx, ty, tz) & F.WATER ? waterCost(tx, ty, tz) : liquid) : walk * slow) + (jump ? 3 + (inWater ? 8 : 0) : 0) + room + adrift
        // something in between that is higher than both ends
        if (cross.peak > Math.max(H, HB) + 0.01) cost += world.body(x, z, cross.peak, breaks, opens, gone) + world.body(tx, tz, cross.peak, breaks, opens)
        reach(n, tx, ty, tz, cost, jump ? 'up' : 'walk', { breaks, open: opens, H: HB, jump })
      }

      // --- out of the water onto a bank too high to reach: a block laid in the water beside ---
      if (inWater && !grounded && canPlace && wetThere && tHere & F.WATER && !(world.f(x, y + 1, z) & F.WATER) &&
        world.body(tx, tz, y + 1) === 0 && world.body(x, z, y + 1) === 0 && world.mayPlace(tx, y, tz) &&
        [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([ax, ay, az]) => (world.f(tx + ax, y + ay, tz + az) & (F.SOLID | F.NOPLACE)) === F.SOLID)) {
        reach(n, tx, y + 1, tz, PLACE + liquid + 8, 'raft', { place: [tx, y, tz] })
      }

      // --- bridge over nothing: sneaking out to the edge and laying the next block ---
      if (!level && !wetThere && (grounded || inWater) && Math.abs(H - y) <= 0.6 && world.mayPlace(tx, y - 1, tz)) {
        if (canPlace) {
          const breaks = []
          const opens = []
          const room = world.body(tx, tz, y, breaks, opens)
          const cross = world.crossing(x, z, H, tx, tz, y, s, opens, breaks, gone)
          if (cross && cross.rise <= 0.6) {
            const cost = walk + PLACE + 10 * (rules.placeCost ?? 1) / 4 + room
            reach(n, tx, y, tz, cost, 'bridge', { breaks, open: opens, place: [tx, y - 1, tz] })
          }
        } else world.why.noBlocks++
      }

      // --- reach out: scaffolding on from the piece underfoot, six from what holds it at most ---
      if (!level && !wetThere && span >= 0 && span < 6 && framesLeft && Math.abs(H - y) < 0.01 &&
        world.mayPlace(tx, y - 1, tz) && world.body(tx, tz, y) === 0) {
        reach(n, tx, y, tz, walk + PLACE + 2, 'reach', { place: [tx, y - 1, tz], span: span + 1 })
      }

      // --- down: step off an edge and fall ---
      if (!wetThere && world.surface(tx, y, tz) === null && world.body(tx, tz, H) === 0 && world.crossing(x, z, H, tx, tz, H - 0.01, s, null, null, gone)) {
        for (let cy = Math.floor(H - 0.01); cy >= H - WATER_FALL; cy--) {
          const c = world.f(tx, cy, tz)
          if (c < 0) { unloaded(n); break }
          if (c & F.LAVA || (c & F.HARM && !(c & F.SOLID))) { world.why.harm++; break }
          if (world.avoided(tx, cy, tz)) break
          if (c & F.SOLID) {
            const S = cy + world.top(tx, cy, tz)
            if (c & (F.HARM | F.HOT | F.NOSTAND)) { world.why.harm++; break }
            const fall = H - S
            if (fall > 0.6 && fall <= maxDrop + 0.01) {
              const ty = Math.floor(S + 0.2)
              const trample = world.name(tx, cy, tz) === 'farmland' ? 6 : 0
              reach(n, tx, ty, tz, walk + fall * 1.2 + (fall > 2 ? 2 : 0) + trample, 'fall', { H: S })
            }
            break
          }
          if (c & F.WATER) {
            reach(n, tx, cy, tz, walk + (H - cy) * 1.2 + 3, 'fall', null)
            break
          }
          if (c & F.SCAFFOLD) {
            const fall = H - (cy + 1)
            if (fall > 0.6 && fall <= maxDrop + 0.01) reach(n, tx, cy + 1, tz, walk + fall * 1.2 + (fall > 2 ? 2 : 0), 'fall', { H: cy + 1 })
            // from further up: sneak, and it takes the fall
            else if (fall > maxDrop && world.f(tx, cy - 1, tz) >= 0 && world.f(tx, cy - 1, tz) & (F.SCAFFOLD | F.SOLID)) reach(n, tx, cy, tz, walk + fall * 1.2 + 14, 'fall', { H: cy, sink: true })
            break
          }
          if (c & F.CLIMB) {
            if (H - cy <= maxDrop) reach(n, tx, cy, tz, walk + (H - cy) * 1.5, 'fall', null)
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
    if (rules.allowParkour && grounded && !inWater && !noJump && !onClimb) for (const [dx, dz] of CORNER_JUMPS) cornerJump(n, dx, dz)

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
        const at = Math.max(H, HB)
        // nothing at all in the way of the corners, not even at a side
        if (world.body(tx, z, at) || world.body(x, tz, at) || world.body(tx, tz, HB) || world.body(tx, tz, at)) continue
        if (((world.f(tx, y - 1, z) | world.f(x, y - 1, tz)) & (F.LAVA | F.HOT)) !== 0) continue
        if ([[x, z], [tx, z], [x, tz], [tx, tz]].some(([cx, cz]) =>
          [-1, 0, 1].some((d) => world.f(cx, y + d, cz) >= 0 && world.f(cx, y + d, cz) & F.SIDES))) continue
        const slow = Math.max(slowHere, world.slow(world.floorCell(tx, ty, tz)))
        reach(n, tx, ty, tz, wet ? (tHere & F.WATER ? waterCost(tx, ty, tz) : liquid) * Math.SQRT2 : (sprint ? DIAG : 6.5) * slow + (ty < y ? 2 : 0), 'diag', { H: HB })
        break
      }
    }

    // --- straight up ---
    const above = world.f(x, y + 1, z)
    if (above >= 0 && inWater && above & F.WATER) {
      const breaks = []
      reach(n, x, y + 1, z, (rules.swim ? SWIM : 6) + world.body(x, z, y + 1, breaks, null), 'swim', { breaks })
    }
    if (above >= 0 && (onClimb || above & F.CLIMB) && world.body(x, z, y + 1) === 0) {
      reach(n, x, y + 1, z, hereF & F.SCAFFOLD ? 8.5 : 7, 'climb', null)
    }
    // scaffolding set where one stands, and up in it
    if (framesLeft && grounded && !inWater && !onClimb && Math.abs(H - y) < 0.01 && world.mayPlace(x, y, z) &&
      !(world.f(x, y, z) & F.WATER) && world.body(x, z, y + 1) === 0) {
      reach(n, x, y + 1, z, PLACE + 9, 'stack', { place: [x, y, z], span: 0 })
    }
    if (rules.allow1by1towers && grounded && !inWater && !onClimb && !noJump && Math.abs(H - y) < 0.01) {
      if (!canPlace) world.why.noBlocks++
      else if (world.mayPlace(x, y, z) && !(world.f(x, y, z) & F.WATER)) {
        const breaks = []
        const cost = 8 + PLACE + 10 * (rules.placeCost ?? 1) / 4 + world.body(x, z, y + 1.25, breaks, null, gone)
        reach(n, x, y + 1, z, cost, 'pillar', { breaks, place: [x, y, z] })
      }
    }

    // --- straight down ---
    const under = world.f(x, y - 1, z)
    if (under < 0) return
    if (under & (F.WATER | F.CLIMB) && world.open(x, y - 1, z)) {
      reach(n, x, y - 1, z, under & F.CLIMB ? 7 : rules.swim ? SWIM + 1 : 8, under & F.CLIMB ? 'climb' : 'swim', null)
    } else if (rules.canDig && grounded && !inWater && floorF >= 0 && floorF & F.SOLID) {
      const cost = world.breakCost(...floor)
      if (cost === Infinity) return
      // where the fall ends: not deeper than is harmless, and never in lava
      for (let cy = floor[1] - 1; cy >= floor[1] - maxDrop - 1; cy--) {
        const c = world.f(x, cy, z)
        if (c < 0 || c & (F.LAVA | F.HARM | F.HOT)) return
        if (c & F.WATER) return reach(n, x, cy, z, cost + 6, 'digdown', { breaks: [floor] })
        if (!(c & F.SOLID)) continue
        const S = cy + world.top(x, cy, z)
        if (!(c & F.NOSTAND) && H - S <= maxDrop + 0.01) reach(n, x, Math.floor(S + 0.2), z, cost + 2 + (H - S), 'digdown', { breaks: [floor], H: S })
        return
      }
    }
  }

  // Across one to three blocks, level, one down, or one up over one or two. The long ones and
  // the upward ones only where a miss costs nothing, and with a block to take a run from.
  function parkour (n, s) {
    const { x, y, z, H } = n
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
        if (world.surface(lx, ly, lz) !== ly) continue
        if (world.body(lx, lz, ly) || (!up && world.body(lx, lz, y + 0.9))) continue
        reach(n, lx, ly, lz, cost + Math.max(0, y - ly) * 2 + (up ? 3 : 0) + (long ? 6 : 0), 'parkour', null)
      }
    }
  }

  // Level or one down, and only where a miss costs nothing: the cells between are all gap.
  function cornerJump (n, dx, dz) {
    const { x, y, z, H } = n
    const sx = Math.sign(dx)
    const sz = Math.sign(dz)
    // almost every place has ground on that side, and is done with here
    if (world.surface(x + sx, y, z + sz) !== null || Math.abs(H - y) > 0.01) return
    if (rules.food === false || rules.allowSprinting === false) return
    for (const ly of [y, y - 1]) {
      if (world.surface(x + dx, ly, z + dz) !== ly || world.body(x + dx, z + dz, ly)) continue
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
      if (free) reach(n, x + dx, ly, z + dz, WALK * Math.hypot(dx, dz) + 9, 'parkour', null)
    }
  }

  // the same conditions as drops.landing()
  function bucketDrop (n, dx, dz) {
    const { x, y, z } = n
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
      reach(n, tx, py, tz, MLG_COST + height + lethal, 'drop', { drop: { cell: [x, y, z], side, height } })
      return
    }
  }

  let end = null
  let status = 'noPath'
  while (open.size) {
    const node = open.pop()
    if (goal.isEnd(node)) {
      end = node
      status = 'success'
      break
    }
    if (frontier && node.f >= frontierScore) {
      end = frontier
      status = 'partial'
      break
    }
    node.closed = true
    const score = node.h + node.g * 0.1
    if (score < bestScore) {
      best = node
      bestScore = score
    }
    expand(node)
    if (++expanded === 6000 || expanded === 24000) {
      weight = expanded === 6000 ? 2 : 3.5
      for (const n of open.items) n.f = n.g + n.h * weight
      open.sort()
    }
    if ((expanded & 255) === 0) {
      if (aborted()) return { status: 'aborted', steps: [], expanded }
      if (expanded >= MAX_NODES || performance.now() - began > budget) {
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
  if (status === 'noPath' || status === 'timeout') result.reason = explain(world, goal, best, first, expanded, status)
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
