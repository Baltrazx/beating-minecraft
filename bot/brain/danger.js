// Learning from deaths: where and why the bot died, kept in state.json (so a restart remembers and a
// new world forgets). A remembered spot only makes things more expensive, never impossible, and it
// fades with time, so the bot cannot wall itself in.
const { Vec3 } = require('vec3')
const log = require('../records/log')
const memory = require('../records/memory')
const stats = require('../records/stats')

const MAX = 20
const MINUTE = 60000
// radius in blocks, how long one death is remembered, and the limit for repeated ones
const KINDS = {
  fall: { radius: 8, ttl: 90 * MINUTE, max: 4 * 60 * MINUTE },
  lava: { radius: 8, ttl: 90 * MINUTE, max: 4 * 60 * MINUTE },
  fire: { radius: 6, ttl: 45 * MINUTE, max: 2 * 60 * MINUTE },
  drown: { radius: 8, ttl: 60 * MINUTE, max: 3 * 60 * MINUTE },
  // mobs wander off or despawn
  mob: { radius: 20, ttl: 20 * MINUTE, max: 60 * MINUTE },
  other: { radius: 6, ttl: 20 * MINUTE, max: 60 * MINUTE }
}
// cost per step for the pathfinder, which drops moves above 100: stay well below that
const STEP_COST = 4
const EDGE_COST = 20
const MOB_COST = 10

function classify (message) {
  const text = message || ''
  if (/starved/.test(text)) return null // hunger is no property of a place
  if (/swim in lava|lava/.test(text)) return 'lava'
  if (/fell|hit the ground|doomed to fall|left the confines/.test(text)) return 'fall'
  if (/burned|flames|fire/.test(text)) return 'fire'
  if (/drowned/.test(text)) return 'drown'
  if (/slain|shot|blown up|blew up|killed|fireballed|pummeled|stung|impaled|squashed/.test(text)) return 'mob'
  return 'other'
}

// 1 for the first half of its life, then fading to 0
function strength (entry, now = Date.now()) {
  const { ttl, max } = KINDS[entry.kind]
  const life = Math.min(ttl * entry.count, max)
  return Math.max(0, Math.min(1, 2 * (1 - (now - entry.time) / life)))
}

const all = () => (memory.get('danger') || []).filter((e) => KINDS[e.kind] && strength(e) > 0)

const radius = (entry) => KINDS[entry.kind].radius * (0.5 + strength(entry) / 2)

function within (entry, dimension, p, extra = 0) {
  const [x, y, z] = entry.pos
  return entry.dimension === dimension && Math.abs(p.y - y) <= radius(entry) + extra &&
    Math.hypot(p.x - x, p.z - z) <= radius(entry) + extra
}

function record ({ pos, dimension, kind, message, activity }) {
  const list = all()
  const at = new Vec3(...pos)
  const known = list.find((e) => e.kind === kind && e.dimension === dimension && at.distanceTo(new Vec3(...e.pos)) <= KINDS[kind].radius)
  if (known) Object.assign(known, { count: known.count + 1, time: Date.now(), message, activity })
  else list.push({ pos: pos.map(Math.floor), dimension, kind, message, activity, time: Date.now(), count: 1 })
  memory.set('danger', list.sort((a, b) => b.time - a.time).slice(0, MAX))
  const lesson = {
    fall: 'no sprinting and keeping away from the edge there',
    lava: 'keeping my distance from the lava there',
    fire: 'watching out for the fire there',
    drown: 'being careful with the water there',
    mob: 'not going back there without a weapon and armor',
    other: 'being careful there'
  }[kind]
  log.think(`Remembering this: I died at ${pos.map(Math.floor).join(' ')}, so ${lesson}`)
}

// whatever killed an unarmed, naked bot is no reason to shun the place once it is equipped
function weak (ctx) {
  const { weapon, armorPieces } = require('../skills/fighting/combat') // combat depends on move, move on this file
  return !weapon(ctx) || armorPieces(ctx) < 2 || ctx.bot.health < 10
}

const relevant = (ctx) => {
  const afraid = weak(ctx)
  return all().filter((e) => e.kind !== 'mob' || afraid)
}

// extra cost for choosing something at `p` as a target (a block to mine)
function penalty (ctx, p) {
  const dimension = ctx.bot.game.dimension
  return relevant(ctx).reduce((sum, e) => within(e, dimension, p) ? sum + (e.kind === 'mob' ? 60 : 30) * strength(e) : sum, 0)
}

// Turn an exploring heading away from places the bot should not walk into right now. Falls are left
// to the step costs: walking past a ledge is fine.
function steer (ctx, from, heading, distance) {
  const dimension = ctx.bot.game.dimension
  const bad = relevant(ctx).filter((e) => (e.kind === 'mob' || e.kind === 'lava') && !within(e, dimension, from))
  if (!bad.length) return heading
  const hits = (h) => {
    let n = 0
    for (let d = 8; d <= distance; d += 8) {
      const p = from.offset(Math.cos(h) * d, 0, Math.sin(h) * d)
      // the height out there is unknown: compare on the spot's own level
      if (bad.some((e) => within(e, dimension, new Vec3(p.x, e.pos[1], p.z)))) n++
    }
    return n
  }
  const turns = [0, 0.8, -0.8, 1.6, -1.6, 2.4, -2.4, Math.PI].map((t) => heading + t)
  const best = turns.reduce((a, b) => hits(b) < hits(a) ? b : a)
  if (best !== heading) log.think('I died over there before, taking another direction')
  return best
}

// lethal things left or right of a cell: a deep drop, or lava
function edge (bot, p) {
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (let down = 0; down <= 4; down++) {
      const block = bot.blockAt(p.offset(x, -down, z), false)
      if (!block || block.name === 'water') break
      if (block.name === 'lava') return true
      if (block.boundingBox === 'block') break
      if (down === 4) return true
    }
  }
  return false
}

// per session: make the pathfinder and the legs careful around remembered spots
function attach (ctx) {
  const { bot } = ctx
  // the pathfinder asks for every cell it considers: do not read the list each time
  let spots = []
  let tick = 0
  const warned = new Set()
  const costly = (block) => {
    if (!spots.length || !block?.position) return 0
    const dimension = bot.game.dimension
    let cost = 0
    for (const e of spots) {
      if (!within(e, dimension, block.position)) continue
      const each = e.kind === 'mob' ? MOB_COST : (e.kind === 'fall' || e.kind === 'lava') && edge(bot, block.position) ? EDGE_COST : STEP_COST
      cost = Math.max(cost, each * strength(e))
    }
    return cost
  }
  // the same as data, for our pathfinder whose search runs on another thread
  costly.describe = () => spots.map((e) => ({
    type: 'cyl',
    x: e.pos[0],
    y: e.pos[1],
    z: e.pos[2],
    r: radius(e),
    cost: (e.kind === 'mob' ? MOB_COST : STEP_COST) * strength(e),
    edge: e.kind === 'fall' || e.kind === 'lava' ? EDGE_COST * strength(e) : 0
  }))
  ctx.movements.exclusionAreasStep.push(costly)
  const watch = () => {
    if (ctx.aborted) return bot.removeListener('physicsTick', watch)
    if (!bot.entity || !(bot.health > 0)) return
    if (tick++ % 20 === 0) spots = relevant(ctx)
    if (ctx.emergency) return
    const near = spots.find((e) => (e.kind === 'fall' || e.kind === 'lava') && within(e, bot.game.dimension, bot.entity.position, 2))
    if (!near) return
    // registered after the pathfinder, so this has the last word
    bot.cautiousUntil = Date.now() + 1000 // no sprint-jumping either
    if (bot.getControlState('sprint')) bot.setControlState('sprint', false)
    const id = `${near.kind}${near.pos}`
    if (!warned.has(id)) {
      warned.add(id)
      log.think(`Careful here, ${near.kind === 'fall' ? 'I fell to my death' : 'I burned in lava'} close by: no sprinting`)
    }
  }
  bot.on('physicsTick', watch)
}

// per connection: note where and why the bot dies
function track (bot) {
  let ledge = null // the last place with ground under the feet, for falls
  let message = null
  let pending = null
  let landed = null
  bot.on('physicsTick', () => {
    const { entity } = bot
    if (!entity?.onGround || !(bot.health > 0)) return
    // the bot touches the ground a moment before the fall kills it: only a landing survived counts
    if (ledge && ledge.pos.y - entity.position.y > 4) {
      landed ??= Date.now()
      if (Date.now() - landed < 1500) return
    }
    landed = null
    ledge = { pos: entity.position.clone(), time: Date.now() }
  })
  const finish = () => {
    if (!pending) return
    const death = pending
    pending = null
    clearTimeout(death.timer)
    const cause = message && Date.now() - message.time < 5000 ? message.text : null
    const fell = death.ledge && death.ledge.y - death.pos[1] > 4
    const kind = cause ? classify(cause) : fell ? 'fall' : 'other'
    if (!kind) return
    // the dangerous spot of a fall is where it started, not where it ended
    const pos = kind === 'fall' && death.ledge ? death.ledge.toArray() : death.pos
    record({ pos, dimension: death.dimension, kind, message: cause, activity: death.activity })
  }
  bot.on('messagestr', (text) => {
    if (!text.startsWith(`${bot.username} `) || /joined the game|left the game|advancement|challenge|goal \[/.test(text)) return
    message = { text: text.slice(bot.username.length + 1), time: Date.now() }
    finish()
  })
  bot.on('death', () => {
    const thought = [...log.entries].reverse().find((e) => e.level === 'think' && !e.text.startsWith('Remembering'))
    pending = {
      pos: bot.entity.position.toArray(),
      dimension: bot.game.dimension,
      ledge: ledge && Date.now() - ledge.time < 15000 ? ledge.pos : null,
      activity: `${stats.stats.run?.activeTitle ?? ''}: ${thought?.text ?? ''}`,
      timer: setTimeout(finish, 1500)
    }
    ledge = null
    landed = null
    // the message often arrives first
    if (message && Date.now() - message.time < 1500) finish()
  })
}

// Is it pointless to go back for the things left at this death spot?
function hopeless (death) {
  const at = new Vec3(...death.pos)
  return all().some((e) => e.dimension === death.dimension && at.distanceTo(new Vec3(...e.pos)) <= 8 &&
    ((e.count >= 3) || (/swim in lava/.test(e.message) && Math.abs(e.time - death.time) < 10000)))
}

module.exports = { track, attach, penalty, steer, hopeless, classify, record, all, strength }
