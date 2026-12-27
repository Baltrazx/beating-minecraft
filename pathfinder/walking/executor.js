// Carries a path out, one physics tick at a time: steering, running, jumping, swimming, climbing,
// and the things that take a moment (digging, placing, opening).
const { Vec3 } = require('vec3')
const { PlayerState } = require('prismarine-physics')
const { F } = require('../world/blocks')
const { Terrain } = require('../search/search')
const { straight, floor } = require('./straight-line')
const { worthIt, takeoff } = require('./jump')
const { speedBridge } = require('./speed-bridge')

const LOOK_AHEAD = 24 // steps pulled into one straight line
const STUCK_TICKS = 50 // without reaching the next step
const DEEP = 5 // the edge guard stops the bot in front of drops deeper than this

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const center = (step) => ({ x: step.x + 0.5, y: step.h, z: step.z + 0.5 })
const PER_BREATH = 2.3 // blocks to count on from one of the twenty units of air (2.9 when nothing is in the way)
const plain = (step) => !step.breaks && !step.place && !step.open && !step.drop && !step.narrow && !step.water && !step.climb && !step.careful &&
  (step.move === 'walk' || step.move === 'diag' || step.move === 'up' || (step.move === 'fall' && !step.breaks))

// past b, coming from a, with c straight on and p still on that line
function runsOn (a, b, c, p) {
  const length = Math.hypot(b.x - a.x, b.z - a.z) || 1
  const ux = (b.x - a.x) / length
  const uz = (b.z - a.z) / length
  return (p.x - b.x) * ux + (p.z - b.z) * uz > 0 && Math.abs((p.x - b.x) * uz - (p.z - b.z) * ux) < 0.2 &&
    Math.abs((c.x - b.x) * uz - (c.z - b.z) * ux) < 0.01 && (c.x - b.x) * ux + (c.z - b.z) * uz > 0
}

class Executor {
  // host: { grid, table, goal(), rules(), replan(reason, penalize), reached(), fail(err), feet() }
  constructor (bot, host) {
    this.bot = bot
    this.host = host
    this.path = []
    this.index = 0
    this.generation = 0
    this.busy = null // 'dig' | 'place' | 'open'
    this.placed = new Map() // "x,y,z" -> when
    this.frames = new Map() // scaffolding of its own still standing
    this.stats = { stuck: 0, replans: 0, corrections: 0, jumps: 0, thinks: 0, thinkMs: 0 }
    this.jumping = process.env.PATHFINDER_JUMP !== 'off' // sprint-jumps where they are faster
    this.speeding = process.env.PATHFINDER_SPEEDBRIDGE !== 'off' // bridging without sneaking all the way
    this.steadyUntil = 0 // tick up to which the server's corrections rule that out
    this.reset()
  }

  reset () {
    this.path = []
    this.index = 0
    this.since = 0 // ticks without progress
    this.tick_ = 0
    this.air = null // in the air of a jump taken for speed
    this.parkourTries = 0
    this.from = null // where the current step started
    this.thinkAgain = 0
    this.marked = { x: 0, z: 0, tick: 0 } // where the bot was a moment ago
    this.pulledFrom = undefined // the step the far aim started from
    this.noPullUntil = 0
    this.speed = null // a straight stretch of bridge being run along
  }

  // stop everything this has in hand
  cancel () {
    this.generation++
    const busy = this.busy
    this.busy = null
    this.reset()
    if (busy === 'dig' && this.bot.targetDigBlock) this.bot.stopDigging()
  }

  setPath (steps) {
    const pos = this.bot.entity.position
    this.path = steps
    this.index = 0
    this.since = 0
    this.air = null
    this.pulledFrom = undefined
    this.from = { x: pos.x, y: pos.y, z: pos.z }
    // the bot has walked on while the search ran: join the new path where it is
    for (let i = Math.min(steps.length, 12) - 1; i >= 0; i--) {
      const s = steps[i]
      if (flat(pos, center(s)) < 0.8 && Math.abs(pos.y - s.h) < 0.7 && steps.slice(0, i + 1).every(plain)) {
        this.index = i + 1
        break
      }
    }
  }

  // the first of the steps that have not been walked over yet
  get skippedFrom () { return Math.min(this.pulledFrom ?? this.index, this.index) }

  get remaining () { return this.path.length - this.index }
  get mining () { return this.busy === 'dig' }
  get building () { return this.busy === 'place' }

  world () {
    return new Terrain(this.host.grid, this.host.table, this.host.rules())
  }

  set (controls) {
    for (const name of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']) this.bot.setControlState(name, !!controls[name])
  }

  look (x, z, pitch = 0) {
    const p = this.bot.entity.position
    this.bot.look(Math.atan2(p.x - x, p.z - z), pitch, true)
  }

  // on magma and the like: standing still there without sneaking burns
  onHot () {
    const p = this.bot.entity.position
    const f = this.world().f(Math.floor(p.x), Math.floor(p.y - 0.2), Math.floor(p.z))
    return this.bot.entity.onGround && f >= 0 && (f & F.HOT) !== 0
  }

  // nothing to do this tick but not to sink or to be carried off
  idle () {
    this.set({ jump: this.bot.entity.isInWater, sneak: this.onHot() })
  }

  arrived (step, next) {
    const { entity } = this.bot
    const p = entity.position
    const c = center(step)
    const wet = entity.isInWater
    const climbing = step.climb
    const dy = p.y - step.h
    // A bridge is reached only once its block is there: a bot hanging over the end of the one before
    // is already most of the way to the middle of the next.
    if (step.move === 'bridge' && step.place && !(this.world().f(...step.place) & F.SOLID)) return false
    // In the air on the way down past a step: flown over it, not to be turned back for.
    if (!entity.onGround && !wet && next && dy > 0 && dy < 1.6 && plain(step) && plain(next) && !step.narrow &&
      next.h <= step.h && flat(p, c) < 0.7) return true
    // up a column: stand on the new piece before the next goes on it; climbed or sunk to the end,
    // be there
    if (step.move === 'stack' && next?.move !== 'stack') { if (Math.abs(dy) > 0.1 || !entity.onGround) return false }
    if (step.move === 'climb' && this.world().f(step.x, step.y - (next ? 0 : 1), step.z) & F.SCAFFOLD && Math.abs(dy) > 0.25) return false
    if (wet || climbing ? Math.abs(dy) > 0.9 : Math.abs(dy) > 0.6) return false
    // a jump or a fall counts once landed
    if ((step.move === 'fall' || step.move === 'up' || step.move === 'parkour' || step.move === 'digdown' || step.move === 'pillar' || step.move === 'raft') &&
      !entity.onGround && !wet && !climbing) return false
    const distance = flat(p, c)
    // landed past the middle with the way running straight on: no stopping to go back to it
    if (step.move === 'parkour' && entity.onGround && next && next.move === 'walk' && next.narrow !== 2 && plain({ ...next, narrow: 0 }) && Math.abs(next.h - step.h) < 0.01 &&
      this.from && distance < 0.85 && runsOn(this.from, c, center(next), p)) return true
    if (step.careful && !climbing && !wet) return entity.onGround && distance < 0.3
    const action = next && (next.breaks || next.place || next.drop || next.open || next.move === 'pillar')
    // the last step, and the one something is done from, are walked to the middle of
    if (!next || action) return distance < (step.move === 'bridge' ? 0.3 : 0.35)
    if (step.climb || next.climb) return distance < 0.35
    if (distance < (entity.swimming && step.water ? 0.6 : step.narrow || step.water ? 0.4 : 0.55)) return true
    // passed it already
    const n = center(next)
    return distance < 1 && !step.narrow && (p.x - c.x) * (n.x - c.x) + (p.z - c.z) * (n.z - c.z) > 0.1 &&
      plain(step) && plain(next) && next.move !== 'up'
  }

  advance () {
    const step = this.path[this.index]
    // arrived where the far aim led: nothing is being skipped any more
    if (step.pulled) this.pulledFrom = undefined
    this.from = center(step)
    this.index++
    this.since = 0
    this.parkourTries = 0
  }

  tick () {
    const { bot } = this
    const { entity } = bot
    this.tick_++
    if (this.busy) {
      // hold against the current while digging, or it carries the bot out of reach. Not once
      // against the bank: pushing on there is how one climbs out, and the hop sinks it deep again.
      if (this.busy === 'dig') this.set({ forward: entity.isInWater && !entity.isCollidedHorizontally, jump: this.floatWhileBusy && entity.isInWater && entity.velocity.y < 0, sneak: this.sneakWhileBusy || this.onHot() })
      return
    }
    if (this.air) return this.flying()

    let step
    while ((step = this.path[this.index]) && !step.drop && this.arrived(step, this.path[this.index + 1])) this.advance()
    if (!step) return this.host.done()

    if (this.speeding && (step.move === 'bridge' || this.speed) && speedBridge(this, step)) return
    step = this.path[this.index]
    if (!step) return this.host.done()

    if (this.act(step)) return
    if (this.floorGone(step)) {
      this.set({ sneak: entity.onGround })
      return this.host.replan('the floor ahead is gone')
    }
    if (this.tick_ % 2 === 0 && (entity.onGround) && plain(step) && !(this.tick_ < this.noPullUntil)) this.pull()
    step = this.path[this.index]
    this.steer(step)
    this.watch(step)
  }

  // aim as far along the path as can be walked straight
  pull () {
    const { entity } = this.bot
    const world = this.world()
    let best = this.index
    let misses = 0
    for (let k = this.index + 1; k < this.path.length && k - this.index <= LOOK_AHEAD && misses < 4; k++) {
      const step = this.path[k]
      if (!plain(step)) break
      if (straight(world, entity.position, center(step))) {
        best = k
        misses = 0
      } else misses++
    }
    if (best === this.index) return
    // the one before an action must still be walked to exactly
    this.from = { x: entity.position.x, y: entity.position.y, z: entity.position.z }
    this.pulledFrom ??= this.index
    this.index = best
    this.path[best].pulled = true
    // further along is progress: without this the ticks of a long run count against the next
    // short stretch, which then passes for being stuck
    this.since = 0
  }

  // Aiming far ahead has led into something (a corner of a step, a ledge above): back to the
  // nearest of the steps that were skipped, and one at a time for a while.
  unpull () {
    const p = this.bot.entity.position
    let nearest = null
    for (let i = this.pulledFrom; i <= this.index; i++) {
      const s = this.path[i]
      if (Math.abs(s.h - p.y) > 1.25) continue
      const d = flat(p, center(s))
      if (nearest === null || d < flat(p, center(this.path[nearest]))) nearest = i
    }
    this.path[this.index].pulled = false
    this.noPullUntil = this.tick_ + 60
    this.pulledFrom = undefined
    this.air = null
    if (nearest === null) return this.host.replan('off the path')
    this.index = nearest
    this.from = { x: p.x, y: p.y, z: p.z }
    this.since = 0
  }

  // things to do before the step can be walked
  act (step) {
    const { bot } = this
    const { entity } = bot
    if (step.drop) {
      // the planned water drop is carried out by whoever watches for it (skills/moving/move.js)
      this.set({ sneak: false })
      if (++this.since > 100) this.host.replan('water drop not taken', step)
      return true
    }
    const world = this.world()
    const breaks = step.breaks?.filter(([x, y, z]) => {
      const f = world.f(x, y, z)
      return f >= 0 && f & (F.SOLID | F.HARM)
    })
    // still as it was when the search looked at it
    const doors = step.open?.filter(([x, y, z, state]) => world.state(x, y, z) === state)
    const place = step.place && !(world.f(...step.place) & (F.SOLID | F.SCAFFOLD)) ? step.place : null
    if (!breaks?.length && !doors?.length && !place) return false
    const grounded = entity.onGround || entity.isInWater || this.onClimb()
    const speed = Math.hypot(entity.velocity.x, entity.velocity.z)
    if (!grounded || (speed > 0.08 && !entity.isInWater)) {
      this.set({ sneak: step.move === 'bridge', jump: entity.isInWater && !breaks?.length })
      return true
    }
    if (breaks?.length) this.run('dig', () => this.dig(breaks, step))
    else if (doors?.length) this.run('open', () => this.openDoors(doors))
    else if (step.move === 'stack') this.run('place', () => this.stack(step))
    else if (step.move === 'reach') this.run('place', () => this.extend(step))
    else if (step.move === 'pillar') this.run('place', () => this.tower(step))
    else if (step.move === 'raft') this.run('place', () => this.raft(step))
    else this.run('place', () => this.bridge(step))
    return true
  }

  run (kind, fn) {
    const generation = this.generation
    this.busy = kind
    this.sneakWhileBusy = false
    this.floatWhileBusy = false
    this.set({})
    const stale = () => generation !== this.generation
    fn().then(() => {
      if (stale()) return
      this.busy = null
      this.since = 0
    }, (err) => {
      if (stale()) return
      this.busy = null
      this.set({})
      this.host.replan(`${kind} failed: ${err.message}`, this.path[this.index])
    })
  }

  async dig (cells, step) {
    const { bot } = this
    const generation = this.generation
    this.sneakWhileBusy = !!(step.narrow || step.edge === 2)
    // Stay up with the head in the air while digging at or above it; sink only to what is below.
    const level = Math.floor(bot.entity.position.y + 0.4)
    this.floatWhileBusy = cells.every(([, y]) => y >= level)
    // How long it takes is settled when the digging starts, five times longer with the eyes under
    // water: first out of the swimming pose and up with the head.
    const under = () => {
      const p = bot.entity.position
      return bot.entity.swimming || (this.world().f(Math.floor(p.x), Math.floor(p.y + 1.62), Math.floor(p.z)) & F.WATER) !== 0
    }
    for (let i = 0; this.floatWhileBusy && i < 40 && under(); i++) await bot.waitForTicks(1)
    // Digging below in water: afloat it takes five times as long again, so to the bottom first.
    if (!this.floatWhileBusy && bot.entity.isInWater) {
      const sneaking = this.sneakWhileBusy
      this.sneakWhileBusy = true
      for (let i = 0; i < 30 && bot.entity.isInWater && !bot.entity.onGround && generation === this.generation; i++) await bot.waitForTicks(1)
      this.sneakWhileBusy = sneaking
    }
    if (generation !== this.generation) return
    for (const [x, y, z] of cells) {
      const position = new Vec3(x, y, z)
      // gravel and sand come down after what was dug
      for (let tries = 0; tries < 10; tries++) {
        if (generation !== this.generation) return
        const block = bot.blockAt(position)
        if (!block || block.boundingBox !== 'block') break
        const world = this.world()
        if (world.breakCost(x, y, z) === Infinity) throw new Error(`${block.name} must not be dug now`)
        const tool = bot.pathfinder.bestHarvestTool(block)
        if (tool && bot.heldItem?.type !== tool.type) await bot.equip(tool, 'hand')
        if (generation !== this.generation) return
        if (!bot.canDigBlock(block)) throw new Error(`cannot reach ${block.name}`)
        await bot.dig(block, true)
        await bot.waitForTicks(1)
      }
    }
  }

  async openDoors (cells) {
    const { bot } = this
    for (const [x, y, z, state] of cells) {
      if (this.world().state(x, y, z) !== state) continue // the other half went with it
      await bot.activateBlock(bot.blockAt(new Vec3(x, y, z)))
      for (let i = 0; i < 20 && this.world().state(x, y, z) === state; i++) await bot.waitForTicks(1)
      if (this.world().state(x, y, z) === state) throw new Error('the door stays as it is')
    }
  }

  async holdScaffold () {
    const { bot } = this
    const wanted = this.host.movements().scafoldingBlocks
    if (bot.heldItem && wanted.includes(bot.heldItem.type)) return
    const items = bot.inventory.items()
    // in the order given: dirt goes before the cobblestone that tools are made of
    const item = wanted.map((type) => items.find((i) => i.type === type)).find(Boolean)
    if (!item) throw new Error('no blocks left')
    await bot.equip(item, 'hand')
  }

  async holdFrame () {
    const { bot } = this
    if (bot.heldItem?.name === 'scaffolding') return
    const item = bot.inventory.items().find((i) => i.name === 'scaffolding')
    if (!item) throw new Error('no scaffolding left')
    await bot.equip(item, 'hand')
  }

  // use scaffolding on a face of a block and wait for the piece to appear at [x, y, z]
  async frame (reference, face, [x, y, z]) {
    const { bot } = this
    await bot._genericPlace(bot.blockAt(reference), face, { forceLook: true, swingArm: 'right' })
    for (let i = 0; i < 10; i++) {
      if (this.world().f(x, y, z) & F.SCAFFOLD) {
        this.frames.set(`${x},${y},${z}`, new Vec3(x, y, z)) // to be collected later
        return true
      }
      await bot.waitForTicks(1)
    }
    return false
  }

  // one more on top of the column one stands in or on, or the first one on the ground
  async stack (step) {
    const { bot } = this
    const [x, y, z] = step.place
    await this.holdFrame()
    const mid = { x: x + 0.5, z: z + 0.5 }
    for (let i = 0; i < 20 && flat(bot.entity.position, mid) > 0.25; i++) {
      this.look(mid.x, mid.z, -1.2)
      this.set({ forward: true })
      await bot.waitForTicks(1)
    }
    this.set({})
    const under = new Vec3(x, y - 1, z)
    // used on the side of scaffolding it goes on top of the column
    const face = this.world().f(x, y - 1, z) & F.SCAFFOLD ? new Vec3(1, 0, 0) : new Vec3(0, 1, 0)
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await this.frame(under, face, step.place)) return
      await bot.waitForTicks(6)
    }
    throw new Error('the scaffolding did not stay')
  }

  // one on from the piece underfoot: used on its top, it goes on in the direction one looks
  async extend (step) {
    const { bot } = this
    const [x, y, z] = step.place
    await this.holdFrame()
    const p = bot.entity.position
    const under = new Vec3(Math.floor(p.x), y, Math.floor(p.z))
    const dx = x - under.x
    const dz = z - under.z
    if (Math.abs(dx) + Math.abs(dz) !== 1) throw new Error('not next to where the scaffolding goes')
    this.set({})
    for (let attempt = 0; attempt < 3; attempt++) {
      await bot.look(Math.atan2(-dx, -dz), -1.2, true)
      await bot.waitForTicks(2)
      await bot._genericPlace(bot.blockAt(under), new Vec3(0, 1, 0), { forceLook: 'ignore', swingArm: 'right' })
      for (let i = 0; i < 10; i++) {
        if (this.world().f(x, y, z) & F.SCAFFOLD) return
        await bot.waitForTicks(1)
      }
    }
    throw new Error('the scaffolding did not stay')
  }

  // the flags of the cell `dy` above the feet
  at (dy) {
    const p = this.bot.entity.position
    return this.world().f(Math.floor(p.x), Math.floor(p.y + dy), Math.floor(p.z))
  }

  // In scaffolding, or on top of it on the way down: jump climbs, sneak sinks. Returns whether
  // that was all there was to do this tick.
  climbFrame (step, distance) {
    const p = this.bot.entity.position
    const inside = this.at(0.1) >= 0 && (this.at(0.1) & F.SCAFFOLD) !== 0
    const onTop = !inside && this.at(-0.2) >= 0 && (this.at(-0.2) & F.SCAFFOLD) !== 0
    const down = step.h < p.y - 0.15
    // falling towards it from high up: sneak already, the top would hurt
    // (not before leaving the ledge: sneaking does not walk off one)
    if (step.sink && down && distance < 0.8 && !inside && !this.bot.entity.onGround) {
      this.look(step.x + 0.5, step.z + 0.5)
      this.set({ forward: distance > 0.15, sneak: true })
      return true
    }
    if (!inside && !(onTop && down && distance < 0.5)) return false
    if (distance > 0.08) this.look(step.x + 0.5, step.z + 0.5)
    if (step.h > p.y + 0.02) this.set({ jump: true, forward: distance > 0.15 })
    else if (down && distance < 0.5) {
      // wholly over the column first: sneaking would hold on to any edge still under the feet
      const clear = Math.abs(p.x - step.x - 0.5) < 0.19 && Math.abs(p.z - step.z - 0.5) < 0.19
      this.set(clear || inside ? { sneak: true, forward: distance > 0.15 } : { forward: true })
    }
    else return false
    return true
  }

  async placeOn (reference, face) {
    const { bot } = this
    const target = reference.plus(face)
    await bot._genericPlace(bot.blockAt(reference), face, { forceLook: true, swingArm: 'right' })
    for (let i = 0; i < 8; i++) {
      if (this.world().f(target.x, target.y, target.z) & F.SOLID) {
        this.placed.set(`${target.x},${target.y},${target.z}`, Date.now())
        return true
      }
      await bot.waitForTicks(1)
    }
    return false
  }

  // a block in the water beside, to climb out by: laid afloat
  async raft (step) {
    const { bot } = this
    const [x, y, z] = step.place
    const target = new Vec3(x, y, z)
    const world = this.world()
    const refs = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].map((v) => target.plus(new Vec3(...v)))
      .filter((p) => (world.f(p.x, p.y, p.z) & (F.SOLID | F.NOPLACE)) === F.SOLID)
    if (!refs.length) throw new Error('nothing to build against')
    this.set({ jump: true })
    await this.holdScaffold()
    for (let attempt = 0; attempt < 4; attempt++) {
      this.set({ jump: true })
      const ref = refs[attempt % refs.length]
      if (await this.placeOn(ref, target.minus(ref))) return
      await bot.waitForTicks(6)
    }
    throw new Error('the block did not stay')
  }

  // lay the next floor block of a bridge, sneaking, from where the bot stands
  async bridge (step) {
    const { bot } = this
    const [x, y, z] = step.place
    const world = this.world()
    const from = this.from ? new Vec3(Math.floor(this.from.x), y, Math.floor(this.from.z)) : null
    const target = new Vec3(x, y, z)
    const sides = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].map((v) => new Vec3(...v))
    // against the block underfoot if possible
    const refs = sides.map((s) => target.plus(s)).filter((p) => (world.f(p.x, p.y, p.z) & (F.SOLID | F.NOPLACE)) === F.SOLID)
      .sort((a, b) => (from ? a.distanceTo(from) - b.distanceTo(from) : 0))
    if (!refs.length) throw new Error('nothing to build against')
    this.sneakWhileBusy = true
    this.set({ sneak: true })
    await this.holdScaffold()
    // the server now and then refuses one (something in the way for a moment, a late tick)
    for (let attempt = 0; ; attempt++) {
      const ref = refs[attempt % refs.length]
      if (await this.placeOn(ref, target.minus(ref))) break
      if (attempt >= 2) throw new Error('the block did not stay')
      await bot.waitForTicks(6)
      if (this.world().f(x, y, z) & F.SOLID) break
    }
    this.set({ sneak: true })
  }

  // one block up: jump and place under the own feet
  async tower (step) {
    const { bot } = this
    const [x, y, z] = step.place
    await this.holdScaffold()
    const mid = { x: x + 0.5, z: z + 0.5 }
    const generation = this.generation
    for (let attempt = 0; attempt < 4; attempt++) {
      // to the middle of the block first, or the block lands beside the feet
      for (let i = 0; i < 30 && generation === this.generation; i++) {
        const off = flat(bot.entity.position, mid)
        if (off < 0.2 && bot.entity.onGround) break
        this.look(mid.x, mid.z, -1.2)
        this.set({ forward: off > 0.12, sneak: true })
        await bot.waitForTicks(1)
      }
      this.set({})
      if (generation !== this.generation) return
      await bot.look(bot.entity.yaw, -Math.PI / 2, true)
      this.set({ jump: true })
      // the server refuses a block where the bot still is: wait for the top of the jump
      for (let i = 0; i < 12 && bot.entity.position.y < y + 1.05; i++) await bot.waitForTicks(1)
      this.set({})
      if (bot.entity.position.y >= y + 1 && await this.placeOn(new Vec3(x, y - 1, z), new Vec3(0, 1, 0))) return
      await bot.waitForTicks(6)
    }
    throw new Error('could not build up')
  }

  onClimb () {
    const p = this.bot.entity.position
    const f = this.world().f(Math.floor(p.x), Math.floor(p.y + 0.1), Math.floor(p.z))
    return f >= 0 && (f & F.CLIMB) !== 0
  }

  steer (step) {
    const { bot } = this
    const { entity } = bot
    const p = entity.position
    const c = center(step)
    const distance = flat(p, c)
    const next = this.path[this.index + 1]
    const rules = this.host.rules()
    const nether = rules.dimension === 'nether'

    if (step.move === 'parkour') return this.leap(step)

    if (this.climbFrame(step, distance)) return

    // ladders and vines
    const climbing = this.onClimb()
    if (climbing && (step.climb || Math.abs(step.h - p.y) > 0.4)) {
      if (distance > 0.05) this.look(c.x, c.z)
      if (step.h > p.y + 0.05) return this.set({ jump: true, forward: distance > 0.2 })
      if (step.h < p.y - 0.3) return this.set({ forward: distance > 0.3 })
    }

    if (entity.isInWater) return this.swim(step, distance)

    if (distance > 0.08) this.look(c.x, c.z)
    const rise = step.h - p.y
    // stepping one down is nothing to slow for
    const falling = step.h < p.y - 1.3
    const careful = step.narrow === 2 && nether && Math.abs(rise) < 0.6
    // (before a bridge only on the level: sneaking neither jumps up a step nor goes off a ledge)
    const sneak = step.move === 'bridge' || careful || next?.move === 'bridge' && distance < 1 && step.move !== 'walk' && Math.abs(rise) < 0.2
    let jump = false
    if (entity.onGround && !sneak) {
      // A step too high to walk up: jump early enough to be over it on arrival, not once stuck
      // against it. Beside a drop the jump is left late, so as not to sail past.
      // the velocity kept is what is left after friction, a little over half of what was moved
      const speed = Math.hypot(entity.velocity.x, entity.velocity.z) * 1.8
      const lead = step.narrow || step.edge ? 0.85 : 0.3 + Math.max(0.2, speed) * 4.3
      if (entity.isCollidedHorizontally && rise > 0.6) jump = true
      else if ((step.jump || step.pulled) && distance > 0.3) {
        const edge = this.riseAhead((c.x - p.x) / distance, (c.z - p.z) / distance, Math.min(distance, lead))
        jump = edge !== null
      }
    }

    // The search checked the room above the two columns of the step. Standing a little into a
    // third one, its ceiling would stop the jump: back to the middle first.
    if (jump && this.from && flat(p, this.from) > 0.15 && this.headBlocked(step)) {
      this.look(this.from.x, this.from.z)
      return this.set({ forward: true, sneak: true })
    }

    // is there a sharp turn right there? then no running into it
    let turn = 0
    if (next) {
      const n = center(next)
      // the way this stretch runs: from the bot itself it is meaningless once it is at the spot
      const start = distance > 0.9 || !this.from ? p : this.from
      const a = Math.atan2(c.z - start.z, c.x - start.x)
      const b = Math.atan2(n.z - c.z, n.x - c.x)
      turn = Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))
    }
    const slowing = distance < 1.2 && (!next || turn > 1.2 || next.place || next.move === 'pillar' || next.drop || next.climb ||
      // onto a narrow stretch round a bend
      (next.narrow && !step.narrow && turn > 0.3))
    const exact = step.careful || next?.careful
    let sprint = !exact && rules.allowSprinting !== false && bot.food > 6 && !(Date.now() < bot.cautiousUntil) && !sneak && !slowing &&
      // Beside a drop only where the way runs on straight; never in the Nether.
      (!(step.narrow || step.edge === 2 || (nether && step.edge)) || this.straightOn()) &&
      !(falling && distance < 2) && !step.place

    // how to take off: not already stuck against the face, where only straight up is left
    if (jump && sprint && !entity.isCollidedHorizontally) {
      const way = this.takeoff()
      if (way === 'wait') jump = false
      else if (way === 'walk') sprint = false
    }

    const stop = !next && distance < 0.25 && !falling
    // held to a slow walk where it has to be exact
    const slow = step.careful && entity.onGround && !jump && Math.hypot(entity.velocity.x, entity.velocity.z) * 1.8 > 0.11
    this.set({ forward: !stop && !slow && distance > (falling && !entity.onGround ? 0.15 : 0.08), sprint, jump, sneak })

    if (this.jumping && sprint && entity.onGround && !jump && !step.narrow && bot.food > 6) this.tryJump()
  }

  // the next few steps all lie on the line of the current stretch, and the bot is on it
  straightOn () {
    const p = this.bot.entity.position
    const c = center(this.path[this.index])
    const from = this.from ?? p
    const length = flat(from, c)
    if (length < 0.5) return false
    const ux = (c.x - from.x) / length
    const uz = (c.z - from.z) / length
    const off = (q) => Math.abs((q.x - from.x) * uz - (q.z - from.z) * ux)
    const ahead = (q) => (q.x - p.x) * ux + (q.z - p.z) * uz
    if (off(p) > 0.2) return false
    let reach = ahead(c)
    for (let i = this.index + 1; i < this.path.length && reach < 2; i++) {
      const q = center(this.path[i])
      if (off(q) > 0.3) return false
      reach = ahead(q)
    }
    return reach >= 2
  }

  // is there a step to jump up within `length` blocks that way?
  riseAhead (ux, uz, length) {
    const p = this.bot.entity.position
    const world = this.world()
    for (let d = 0.35; d <= length + 0.001; d += 0.15) {
      const top = floor(world, Math.floor(p.x + ux * d), Math.floor(p.z + uz * d), p.y)
      if (top !== null && top > p.y + 0.6 && top <= p.y + 1.25) return d
    }
    return null
  }

  headBlocked (step) {
    const p = this.bot.entity.position
    const world = this.world()
    const y = Math.floor(p.y + 2.3)
    const home = this.from && [Math.floor(this.from.x), Math.floor(this.from.z)]
    for (const dx of [-0.3, 0.3]) {
      for (const dz of [-0.3, 0.3]) {
        const x = Math.floor(p.x + dx)
        const z = Math.floor(p.z + dz)
        if ((x === step.x && z === step.z) || (home && x === home[0] && z === home[1])) continue
        const f = world.f(x, y, z)
        if (f >= 0 && f & F.SOLID) return true
      }
    }
    return false
  }

  swim (step, distance) {
    const { entity } = this.bot
    const p = entity.position
    const c = center(step)
    if (step.water && this.host.rules().swim && (entity.swimming || (this.deep() && (this.path[this.index + 1]?.water || distance > 2)))) return this.sprintSwim(step, distance)
    if (distance > 0.08) this.look(c.x, c.z)
    // down: let go and sink
    if (step.h < p.y - 0.8 && distance < 0.4) return this.set({})
    const up = step.h > p.y - 0.4
    // a swimmer stays one: walking against a current is many times slower
    this.set({ forward: distance > 0.15, jump: up || entity.isCollidedHorizontally, sprint: !!entity.swimming })
  }

  // water deep enough to get the head under
  deep () {
    const p = this.bot.entity.position
    const world = this.world()
    const [x, z] = [Math.floor(p.x), Math.floor(p.z)]
    const wet = (dy) => (world.f(x, Math.floor(p.y + dy), z) & F.WATER) !== 0
    return wet(0.2) && (wet(-0.8) || wet(1.2))
  }

  // the height of the water's top here if there is air over it, null under a lid
  airAbove (x, y, z) {
    const world = this.world()
    let top = y
    while (top - y < 24 && world.f(x, top + 1, z) >= 0 && world.f(x, top + 1, z) & F.WATER) top++
    const f = world.f(x, top + 1, z)
    return f >= 0 && !(f & (F.SOLID | F.WATER)) ? top : null
  }

  // how far along the way it is to the next such place, past the one underfoot
  blocksToAir (x, z) {
    for (let i = this.index; i < this.path.length && i < this.index + 80; i++) {
      const s = this.path[i]
      if ((s.x !== x || s.z !== z) && (!s.water || this.airAbove(s.x, s.y, s.z) !== null)) return i - this.index + 1
    }
    return Math.min(80, this.path.length - this.index)
  }

  // Sprint-swimming: the body goes where the eyes do.
  sprintSwim (step, distance) {
    const { bot } = this
    const { entity } = bot
    const p = entity.position
    const c = center(step)
    const world = this.world()
    const head = (s) => s && world.f(s.x, s.y + 1, s.z)
    const low = (s) => s?.water && (head(s) & (F.SOLID | F.WATER)) === F.SOLID
    // under water along the middle of the cell; at the top with the eyes just clear of it
    let y = head(step) & F.WATER ? step.y + 0.2 : step.y + 0.52
    const gap = low(step) || low(this.path[this.index + 1])
    if (gap) y = step.y + 0.15
    // out of breath, or without enough to reach the next place where the way has air over it: up
    const [x, z] = [Math.floor(p.x), Math.floor(p.z)]
    const top = this.airAbove(x, Math.floor(p.y), z)
    const breath = bot.oxygenLevel ?? 20
    if (top !== null && breath < 18 && breath <= 4 + (top - p.y) / 3 + this.blocksToAir(x, z) / PER_BREATH) this.surfacing = true
    if (breath >= 19) this.surfacing = false
    if (this.surfacing && top !== null) {
      this.since = 0
      const mid = { x: x + 0.5, z: z + 0.5 }
      const off = flat(p, mid)
      // to the middle of the column, or the edge of a shoulder catches under the lid beside it
      if (off > 0.08) this.look(mid.x, mid.z, off > 0.18 ? 0 : 1.2)
      return this.set({ forward: off > 0.12, sprint: true, jump: true })
    }
    // the head has to go under before there is any swimming
    if (!entity.swimming) {
      if (distance > 0.08) this.look(c.x, c.z, -0.6)
      return this.set({ forward: true, sprint: true, sneak: !entity.onGround })
    }
    const rise = y - p.y
    // The look steers: each tick the body takes a few hundredths of the way to where the eyes
    // point, and loses a fifth of its speed. So the look is worked out from the speed wanted, not
    // from where the goal is, or it swings past and back for ever.
    const v = entity.velocity.y
    const need = Math.max(-0.16, Math.min(0.16, rise * 0.2)) / 0.8
    // looking up does nothing at the top; there only a kick gets higher
    const above = world.f(x, Math.floor(p.y + 0.9), z)
    const jump = rise > 0.6 || (rise > 0.15 && !(above >= 0 && above & F.WATER) && v < 0.02)
    const pull = need - v - (jump ? 0.04 : 0)
    let up = pull / 0.06 + v
    if (up < -0.2) up = pull / 0.085 + v
    const pitch = Math.asin(Math.max(-0.9, Math.min(0.9, up)))
    this.look(distance > 0.08 ? c.x : p.x - Math.sin(entity.yaw), distance > 0.08 ? c.z : p.z - Math.cos(entity.yaw), pitch)
    // short of the gap's height there is no going forward into its edge
    const wait = gap && Math.abs(rise) > 0.25 && distance < 1
    this.set({ forward: distance > 0.15 && !wait, sprint: true, jump, sneak: rise < (gap ? -0.3 : -1) && !entity.onGround })
  }

  takeoff () {
    const began = performance.now()
    const way = takeoff(this.bot, this.world(), this.path, this.index)
    this.stats.thinks++
    this.stats.thinkMs += performance.now() - began
    return way
  }

  // jump if playing it through says that gets further than running on
  tryJump () {
    if (this.tick_ < this.thinkAgain) return
    const began = performance.now()
    const jump = worthIt(this.bot, this.world(), this.path, this.index)
    this.stats.thinks++
    this.stats.thinkMs += performance.now() - began
    // the answer rarely changes from one tick to the next
    this.thinkAgain = this.tick_ + (jump ? 0 : 2)
    if (!jump) return
    this.air = { left: false, ticks: 0 }
    this.stats.jumps++
    this.set({ forward: true, sprint: true, jump: true })
  }

  // in the air of such a jump: steer as it was played through
  flying () {
    const { entity } = this.bot
    const p = entity.position
    if (!entity.onGround) this.air.left = true
    if ((entity.onGround && this.air.left) || entity.isInWater || ++this.air.ticks > 20) {
      this.air = null
      return this.tick()
    }
    let step
    let next
    while ((step = this.path[this.index]) && (next = this.path[this.index + 1]) && plain(step) && plain(next) &&
      flat(p, center(step)) < 0.6 && next.h - p.y <= 1.25) this.advance()
    if (!step) return
    if (flat(p, center(step)) > 0.1) this.look(step.x + 0.5, step.z + 0.5)
    this.set({ forward: true, sprint: true })
  }

  // Jumping across a gap: the game's own physics says from where it works.
  leap (step) {
    const { bot } = this
    const { entity } = bot
    const p = entity.position
    const c = center(step)
    const distance = flat(p, c)
    // Past the middle of the landing it backs up to it, still facing the way it is going: turning
    // round for that would leave it looking back where it came from.
    const past = !!this.from && (c.x - p.x) * (c.x - this.from.x) + (c.z - p.z) * (c.z - this.from.z) < 0
    const face = () => past ? this.look(2 * p.x - c.x, 2 * p.z - c.z) : this.look(c.x, c.z)
    const towards = (on) => past ? { back: on } : { forward: on }
    if (!entity.onGround) {
      if (distance > 0.08) face()
      const sprint = this.leapSprint
      return this.set({ ...towards(distance > 0.2), sprint, jump: false })
    }
    // landed: to its middle, holding on, and not off the far side
    if (distance < 0.85 && Math.abs(p.y - step.h) < 0.2) {
      if (distance > 0.08) face()
      return this.set({ ...towards(distance > 0.3), sneak: true })
    }
    if (++this.since > 60) return this.host.replan('cannot make the jump', step)
    this.look(c.x, c.z)
    const yaw = Math.atan2(p.x - c.x, p.z - c.z)
    for (const sprint of [true, false]) {
      if (sprint && bot.food <= 6) continue
      if (this.simulate(yaw, sprint, step)) {
        this.leapSprint = sprint
        this.stats.jumps++
        return this.set({ forward: true, sprint, jump: true })
      }
    }
    // how far past the start: not over the edge without jumping
    const from = this.from ?? p
    const length = flat(from, c) || 1
    const along = ((p.x - from.x) * (c.x - from.x) + (p.z - from.z) * (c.z - from.z)) / length
    if (along > 0.55) this.retreat = 8
    if (this.retreat > 0) {
      this.retreat--
      // back for a longer run
      return this.set({ back: true, sneak: true })
    }
    this.set({ forward: true, sprint: bot.food > 6 })
  }

  simulate (yaw, sprint, step) {
    const { bot } = this
    const c = center(step)
    const controls = { forward: true, back: false, left: false, right: false, jump: true, sprint, sneak: false }
    const state = new PlayerState(bot, controls)
    state.yaw = yaw
    state.jumpTicks = 0
    const world = { getBlock: (pos) => bot.blockAt(pos, false) }
    let left = false
    for (let i = 0; i < 30; i++) {
      controls.forward = flat(state.pos, c) > 0.2
      controls.jump = i === 0
      bot.physics.simulatePlayer(state, world)
      if (state.isInLava) return false
      if (!state.onGround) left = true
      else if (left) {
        return Math.abs(state.pos.y - step.h) < 0.1 && flat(state.pos, c) < 0.75 && !this.scorches(state.pos) &&
          this.holdsOn(state, controls, c, step, world)
      }
      // below the landing with nothing left to rise on
      if (state.pos.y < step.h - 0.5 && state.vel.y <= 0) return false
    }
    return false
  }

  // having landed with all that speed: does it come to stand there, as leap() then steers?
  holdsOn (state, controls, c, step, world) {
    for (let i = 0; i < 8; i++) {
      Object.assign(controls, { forward: flat(state.pos, c) > 0.3, sprint: false, jump: false, sneak: true })
      state.yaw = Math.atan2(state.pos.x - c.x, state.pos.z - c.z)
      this.bot.physics.simulatePlayer(state, world)
      if (Math.abs(state.pos.y - step.h) > 0.1) return false
    }
    return true
  }

  // would feet here touch something that burns or cuts, even by the edge of a shoe?
  scorches (p) {
    const world = this.world()
    for (const dx of [-0.3, 0.3]) {
      for (const dz of [-0.3, 0.3]) {
        const f = world.f(Math.floor(p.x + dx), Math.floor(p.y - 0.2), Math.floor(p.z + dz))
        if (f >= 0 && f & (F.HOT | F.HARM | F.LAVA)) return true
      }
    }
    return false
  }

  // Never over a deep edge at speed without having meant it: the last guard.
  guardEdge (step) {
    const { bot } = this
    const { entity } = bot
    if (entity.isInWater || entity.isInLava) return
    // jumps count too: most falls start with one. Once really falling it is too late.
    if (!entity.onGround && entity.velocity.y < -0.35) return
    if (step && (step.move === 'parkour' || step.move === 'bridge' || step.move === 'drop' || step.place)) return
    // a planned dive into water from high up
    if (step && step.water && step.h < entity.position.y - DEEP && flat(entity.position, center(step)) < 1.5) return
    const { x, z } = entity.velocity
    const speed = Math.hypot(x, z)
    if (speed < 0.03) return
    // Falling begins when no corner of the feet has anything under it, not when the middle is
    // out over the edge: a bot resting on an edge must still be able to walk along it.
    const ahead = { x: entity.position.x + x / speed * 0.45, z: entity.position.z + z / speed * 0.45 }
    const world = this.world()
    for (const dx of [0, -0.29, 0.29]) {
      for (const dz of [0, -0.29, 0.29]) {
        for (let down = 0; down <= DEEP; down++) {
          const f = world.f(Math.floor(ahead.x + dx), Math.floor(entity.position.y) - down, Math.floor(ahead.z + dz))
          if (f < 0) return
          if (f & F.LAVA) break // whatever is under it is no help
          if (f & (F.SOLID | F.WATER | F.CLIMB)) return
        }
      }
    }
    entity.velocity.x = 0
    entity.velocity.z = 0
    this.set({})
  }

  // Just before walking onto a step: is what it was to stand on still there, in the world as it
  // is now? A search can be seconds old, and lava flows and blocks fall in between.
  floorGone (step) {
    if (step.move !== 'walk' && step.move !== 'diag' && step.move !== 'up') return false
    if (step.water || step.climb || step.pulled || flat(this.bot.entity.position, center(step)) > 1.8) return false
    const world = this.world()
    return world.f(step.x, step.y, step.z) >= 0 && world.footing(step.x, step.y, step.z) === null
  }

  // standing still, off the path, or going nowhere
  watch (step) {
    const { entity } = this.bot
    const p = entity.position
    if (!entity.onGround && !entity.isInWater && entity.velocity.y < -0.3) return
    if (this.tick_ - this.marked.tick >= 12) {
      const moved = flat(p, this.marked)
      this.marked = { x: p.x, z: p.z, tick: this.tick_ }
      if (moved < 0.5 && this.pulledFrom !== undefined && this.index > this.pulledFrom) return this.unpull()
    }
    // dug down and dropped further than meant: nothing to wait for
    if (entity.onGround && step.move === 'digdown' && !step.breaks?.some(([x, y, z]) => this.world().f(x, y, z) & F.SOLID) &&
      p.y < step.h - 0.6 && flat(p, center(step)) < 0.7) return this.host.replan('fell further than planned')
    // a step higher than a jump reaches was missed on the way
    if (entity.onGround && !step.climb && step.h - p.y > 1.3) {
      if (this.pulledFrom !== undefined) return this.unpull()
      if (this.since > 10) return this.host.replan('the step is out of reach', step)
    }
    const length = this.from ? flat(this.from, center(step)) : 1
    // a dive or a rise gets nowhere on the flat for a long while
    const depth = entity.isInWater ? Math.abs(step.h - p.y) : 0
    if (flat(p, center(step)) > length + 2.5 || (entity.onGround && p.y < step.h - 3.5)) return this.host.replan('off the path')
    const limit = STUCK_TICKS + Math.round((length + depth) * 6) + (entity.isInWater || step.climb ? 40 : 0) + (step.move === 'bridge' ? 40 : 0)
    if (++this.since > limit) {
      this.since = 0
      this.stats.stuck++
      this.host.replan('stuck', step)
    }
  }
}

module.exports = { Executor, center }
