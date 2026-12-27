// Crossing water by boat instead of swimming: find a way over the surface, put the boat in, steer
// it across, get out and take it along. Mineflayer has no vehicle physics, and the server leaves
// a ridden boat to the client anyway, so the boat is moved from here.
const { Vec3 } = require('vec3')

const WORTH_IT = 20 // blocks of water on the way before a boat is taken out
const WORTH_CRAFTING = 30
const SPEED = 0.35 // blocks per tick, a rowed boat does 0.4
const CELLS = 30000 // water cells looked at when planning
const EYE = 1.62
const REACH = 4.3 // the server allows 4.5
const BOAT = /^(?!.*chest).*_boat$/
const AIRY = /^(air|cave_air)$/
const CREATURE = /^(mob|animal|hostile|water_creature|ambient|passive)$/

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

// by the state alone: planning looks at hundreds of thousands of cells, and a Block each held up
// the physics for a second
const nameAt = (bot, x, y, z) => bot.registry.blocksByStateId[bot.world.getBlockStateId(new Vec3(x, y, z))]?.name

// surface of the water column x,z at level y, with room above it for a boat
function open (bot, x, y, z) {
  return nameAt(bot, x, y, z) === 'water' && AIRY.test(nameAt(bot, x, y + 1, z))
}

// The stretches of water on the straight line to the target, at the level that has the most.
function waters (bot, target) {
  const from = bot.entity.position
  const length = Math.min(flat(from, target), 120)
  const ux = (target.x - from.x) / flat(from, target)
  const uz = (target.z - from.z) / flat(from, target)
  let best = { total: 0, runs: [] }
  // the sea when not far above or below it, or a lake or river at the bot's own height
  const sea = Math.abs(from.y - 62) <= 20 ? [62] : []
  for (const y of new Set([...sea, Math.floor(from.y), Math.floor(from.y) - 1, Math.floor(from.y) - 2])) {
    const found = { total: 0, runs: [], y }
    let run = null
    for (let d = 0; d <= length; d++) {
      const x = Math.floor(from.x + ux * d)
      const z = Math.floor(from.z + uz * d)
      if (!open(bot, x, y, z)) {
        run = null
        continue
      }
      if (!run) found.runs.push(run = { x, z, length: 0 })
      run.length++
      found.total++
    }
    if (found.total > best.total) best = found
  }
  return best
}

// The first place on the straight line a boat can go in and get somewhere from.
function plan (bot, target) {
  const water = waters(bot, target)
  if (water.total < WORTH_IT) return null
  const fits = navigable(bot, water.y)
  let tries = 0
  for (const run of water.runs) {
    if (run.length < 5 || tries >= 3) continue
    const ux = (target.x - run.x) / flat(run, target)
    const uz = (target.z - run.z) / flat(run, target)
    // the first cell from the shore on where a boat fits
    for (let d = 0; d < 6; d++) {
      const x = Math.floor(run.x + 0.5 + ux * d)
      const z = Math.floor(run.z + 0.5 + uz * d)
      if (!fits(x, z)) continue
      tries++
      const way = route(bot, new Vec3(x, water.y, z), water.y, target)
      if (way) return { start: new Vec3(x + 0.5, water.y, z + 0.5), way, y: water.y }
      break
    }
  }
  return null
}

// A boat is wider than a block: it fits where the eight neighbours are water too.
function navigable (bot, y) {
  const cache = new Map()
  return (x, z) => {
    const id = `${x},${z}`
    let found = cache.get(id)
    if (found === undefined) {
      found = true
      for (let dx = -1; dx <= 1 && found; dx++) {
        for (let dz = -1; dz <= 1 && found; dz++) found = open(bot, x + dx, y, z + dz)
      }
      cache.set(id, found)
    }
    return found
  }
}

// Over the water from `start` to wherever gets closest to the target. Null if that gains little.
function route (bot, start, y, target) {
  const fits = navigable(bot, y)
  if (!fits(start.x, start.z)) return null
  const first = { x: start.x, z: start.z, cost: 0, from: null }
  const h = (n) => Math.hypot(n.x + 0.5 - target.x, n.z + 0.5 - target.z)
  const queue = [first]
  const costs = new Map([[`${first.x},${first.z}`, 0]])
  let best = first
  for (let looked = 0; queue.length && looked < CELLS; looked++) {
    // best first, cheap enough with a sorted array at these sizes
    const node = queue.pop()
    if (h(node) + node.cost * 0.05 < h(best) + best.cost * 0.05) best = node
    if (h(node) < 3) break
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (!dx && !dz) continue
        const next = { x: node.x + dx, z: node.z + dz, from: node }
        if (!fits(next.x, next.z) || (dx && dz && (!fits(node.x + dx, node.z) || !fits(node.x, node.z + dz)))) continue
        next.cost = node.cost + Math.hypot(dx, dz)
        const id = `${next.x},${next.z}`
        if (costs.get(id) <= next.cost) continue
        costs.set(id, next.cost)
        next.score = next.cost * 0.6 + h(next)
        let i = queue.length
        while (i > 0 && queue[i - 1].score < next.score) i--
        queue.splice(i, 0, next)
      }
    }
  }
  if (h(first) - h(best) < WORTH_IT * 0.8) return null
  const cells = []
  for (let n = best; n; n = n.from) cells.unshift(new Vec3(n.x + 0.5, y, n.z + 0.5))
  return straighten(fits, cells)
}

// Only the corners: straight on wherever the whole line is navigable.
function straighten (fits, cells) {
  const clear = (a, b) => {
    const steps = Math.ceil(flat(a, b) * 3)
    for (let i = 0; i <= steps; i++) {
      const x = a.x + (b.x - a.x) * i / steps
      const z = a.z + (b.z - a.z) * i / steps
      if (!fits(Math.floor(x), Math.floor(z))) return false
    }
    return true
  }
  const way = [cells[0]]
  let anchor = 0
  for (let i = 2; i < cells.length; i++) {
    if (clear(cells[anchor], cells[i])) continue
    anchor = i - 1
    way.push(cells[anchor])
  }
  way.push(cells[cells.length - 1])
  return way
}

// Dry places to stand near the water at `spot`, best first.
function shore (bot, spot) {
  const found = []
  for (let dx = -4; dx <= 4; dx++) {
    for (let dz = -4; dz <= 4; dz++) {
      for (let dy = 0; dy <= 2; dy++) {
        const p = new Vec3(Math.floor(spot.x) + dx, spot.y + dy, Math.floor(spot.z) + dz)
        if (bot.blockAt(p)?.boundingBox !== 'block') continue
        if ([1, 2].every((up) => AIRY.test(bot.blockAt(p.offset(0, up, 0))?.name))) found.push(p.offset(0, 1, 0))
      }
    }
  }
  const me = bot.entity.position
  return found.sort((a, b) => flat(a, spot) * 3 + a.distanceTo(me) - flat(b, spot) * 3 - b.distanceTo(me))
}

// The server puts a boat where the line of sight meets the water, and only if it fits there.
// So the spot has to be in reach, in plain sight and not right where we are.
function spotsFrom (bot, feet, y, towards) {
  const eye = feet.offset(0, EYE, 0)
  const fits = navigable(bot, y)
  const found = []
  for (let dx = -4; dx <= 4; dx++) {
    for (let dz = -4; dz <= 4; dz++) {
      const x = Math.floor(feet.x) + dx
      const z = Math.floor(feet.z) + dz
      const spot = new Vec3(x + 0.5, y, z + 0.5)
      const aim = spot.offset(0, 0.85, 0)
      const reach = eye.distanceTo(aim)
      if (flat(feet, spot) < 1.8 || reach > REACH || eye.y < aim.y + 0.1 || !fits(x, z)) continue
      if (bot.world.raycast(eye, aim.minus(eye).normalize(), reach)) continue
      found.push(spot)
    }
  }
  // two to three blocks out gives the steepest sure shot
  const off = (s) => Math.abs(flat(feet, s) - 2.5) * 2 + flat(s, towards) * 0.2
  return found.sort((a, b) => off(a) - off(b))
}

// A boat in the inventory, or one made from the wood at hand.
async function ensureBoat (ctx, length) {
  if (ctx.item(BOAT)) return true
  if (length < WORTH_CRAFTING) return false
  const { craft, packUpTable } = require('../crafting/craft') // craft depends on the walking, which depends on this file
  const woods = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak']
  const table = ctx.item('crafting_table') || ctx.bot.findBlock({ matching: ctx.mcData.blocksByName.crafting_table.id, maxDistance: 16 })
  const worth = (wood) => ctx.count(`${wood}_planks`) + 4 * ctx.count([`${wood}_log`, `stripped_${wood}_log`])
  const wood = woods.sort((a, b) => worth(b) - worth(a))[0]
  const needed = table ? 5 : 9 // a table takes four planks of its own
  if (worth(wood) < needed) return false
  try {
    const missing = needed - ctx.count(`${wood}_planks`)
    if (missing > 0) await craft(ctx, `${wood}_planks`, missing)
    await craft(ctx, `${wood}_boat`)
    await packUpTable(ctx)
    return true
  } catch (err) {
    if (err instanceof ctx.Abort) throw err
    ctx.think(`Could not build a boat: ${err.message}`)
    return false
  }
}

async function until (check, ms) {
  const end = Date.now() + ms
  while (!check() && Date.now() < end) await sleep(50)
  return check()
}

// Put the boat on the water at `spot` and get in. Returns the boat.
async function embark (ctx, spot) {
  const { bot } = ctx
  const known = new Set(Object.keys(bot.entities))
  const nearby = () => Object.values(bot.entities)
    .find((e) => BOAT.test(e.name) && !known.has(`${e.id}`) && flat(e.position, spot) < 5)
  await bot.equip(ctx.item(BOAT), 'hand')
  // Afloat the bot bobs more than a block up and down, so aim and use in the same instant (the
  // use packet carries the rotation). A busy server takes its time, hence the long waits.
  for (let attempt = 0; attempt < 3 && !nearby() && ctx.item(BOAT); attempt++) {
    await bot.lookAt(spot.offset(0, 0.85, 0), true)
    bot.activateItem()
    await until(() => nearby(), 2000)
  }
  if (!await until(() => nearby(), 1000)) return null
  const boat = nearby()
  await sleep(500) // let it settle on the water
  for (let attempt = 0; attempt < 3 && bot.vehicle !== boat; attempt++) {
    // bot.mount() sends a packet this version no longer reads
    bot._client.write('use_entity', { target: boat.id, hand: 'main_hand', location: { x: 0, y: 0, z: 0 }, sneaking: false })
    await until(() => bot.vehicle === boat, 2500)
  }
  if (bot.vehicle === boat) return boat
  await retrieve(ctx, boat)
  return null
}

// Row along the waypoints. False if the boat was lost or the server would not have it.
async function steer (ctx, boat, way) {
  const { bot } = ctx
  const pos = boat.position.clone()
  let yaw = Math.atan2(-(way[1].x - pos.x), way[1].z - pos.z)
  let speed = 0
  let corrections = 0
  let riding = true
  let struck = 0
  const corrected = (packet) => {
    pos.set(packet.x, packet.y, packet.z)
    speed = 0
    // boats cannot push through creatures: knock the one in the way aside and row on
    const blocker = bot.nearestEntity((e) => e !== boat && e !== bot.entity && CREATURE.test(e.type) && e.position.distanceTo(pos) < 2.5)
    if (!blocker) corrections++
    else if (Date.now() - struck > 600) {
      struck = Date.now()
      corrections += 0.25
      bot.lookAt(blocker.position.offset(0, blocker.height / 2, 0), true).then(() => bot.attack(blocker)).catch(() => {})
    }
  }
  const passengers = ({ entityId, passengers }) => {
    if (entityId === boat.id && !passengers.includes(bot.entity.id)) riding = false
  }
  bot._client.on('vehicle_move', corrected)
  bot._client.on('set_passengers', passengers)
  try {
    const last = way[way.length - 1]
    let next = 1
    const deadline = Date.now() + 20000 + flat(pos, last) * 1000
    while (next < way.length) {
      if (!riding || !bot.entities[boat.id] || !(bot.health > 0) || corrections > 8 || Date.now() > deadline || ctx.aborted) return false
      const to = way[next]
      const distance = flat(pos, to)
      if (distance < (next === way.length - 1 ? 0.3 : 0.8)) {
        next++
        continue
      }
      const want = Math.atan2(-(to.x - pos.x), to.z - pos.z)
      const turn = Math.atan2(Math.sin(want - yaw), Math.cos(want - yaw))
      yaw += Math.max(-0.2, Math.min(0.2, turn))
      // slow into corners and to a stop at the end, or the boat drifts into the bank
      const brake = next === way.length - 1 ? distance * 0.15 + 0.03 : distance * 0.2 + 0.1
      speed = Math.min(SPEED, speed + 0.02, brake, Math.abs(turn) > 0.6 ? 0.05 : SPEED)
      // move along the line to the waypoint, not along the nose: it must not touch the shore
      pos.x += (to.x - pos.x) / distance * Math.min(speed, distance)
      pos.z += (to.z - pos.z) / distance * Math.min(speed, distance)
      bot._client.write('steer_boat', { leftPaddle: true, rightPaddle: true })
      bot._client.write('vehicle_move', { x: pos.x, y: pos.y, z: pos.z, yaw: yaw * 180 / Math.PI, pitch: 0, onGround: false })
      boat.position.set(pos.x, pos.y, pos.z)
      bot.entity.position.set(pos.x, pos.y, pos.z)
      await sleep(50)
    }
    return true
  } finally {
    bot._client.removeListener('vehicle_move', corrected)
    bot._client.removeListener('set_passengers', passengers)
    bot._client.write('steer_boat', { leftPaddle: false, rightPaddle: false })
  }
}

async function disembark (ctx, boat) {
  const { bot } = ctx
  if (bot.entities[boat.id] && bot.vehicle) {
    let out = false
    const moved = () => { out = true }
    bot.once('forcedMove', moved) // the server says where we stand now
    // sneaking gets out; bot.dismount() sends the jump key, which boats ignore
    bot._client.write('player_input', { inputs: { shift: true } })
    await until(() => out, 2000)
    bot._client.write('player_input', { inputs: { shift: false } })
    bot.removeListener('forcedMove', moved)
  }
  bot.vehicle = null // mineflayer only notices getting in, not getting out
  bot.entity.velocity.set(0, 0, 0)
}

// Break the boat and pick it up.
async function retrieve (ctx, boat) {
  const { bot } = ctx
  const { tryGoto } = require('./move')
  const approach = (p, range) => tryGoto(ctx, new ctx.goals.GoalNear(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z), range),
    { timeout: 10000, interruptible: false })
  for (let attempt = 0; attempt < 3 && !ctx.item(BOAT); attempt++) {
    // getting out can put the bot on the bank, out of reach of the boat
    if (bot.entities[boat.id] && boat.position.distanceTo(bot.entity.position) > 3.5) await approach(boat.position, 2)
    for (let hit = 0; hit < 12 && bot.entities[boat.id]; hit++) {
      if (boat.position.distanceTo(bot.entity.position) > 4) break
      await bot.lookAt(boat.position.offset(0, 0.3, 0), true)
      bot.attack(boat)
      await sleep(250)
    }
    await sleep(700)
    if (ctx.item(BOAT)) return
    const drop = bot.nearestEntity((e) => e.name === 'item' && e.position.distanceTo(boat.position) < 5)
    if (!drop) continue
    await approach(drop.position, 0)
    await sleep(700)
  }
  if (!ctx.item(BOAT)) ctx.think('Had to leave the boat behind')
}

// If much of the way to `target` (x, z) is water, cross that part by boat.
async function travel (ctx, target) {
  const { bot } = ctx
  if (ctx.boating || Date.now() < ctx.noBoatUntil || bot.vehicle || ctx.dimension() !== 'overworld' || flat(bot.entity.position, target) < WORTH_IT + 5) return false
  const found = plan(bot, target)
  if (!found) return false
  const { start, y } = found
  const rowing = found.way.reduce((sum, p, i) => i ? sum + flat(found.way[i - 1], p) : 0, 0)
  const swimming = bot.entity.isInWater
  // a crafting table cannot be put down or used properly while swimming
  if (swimming && !ctx.item(BOAT)) return false

  ctx.boating = true
  let boat = null
  try {
    if (!await ensureBoat(ctx, rowing)) {
      if (rowing >= WORTH_CRAFTING) ctx.noBoatUntil = Date.now() + 60000
      return false
    }
    // already in the water: put it in from here. On land: walk to a bank that has a view of the water.
    if (!swimming && !spotsFrom(bot, bot.entity.position, y, start).length) {
      const { tryGoto } = require('./move')
      const bank = shore(bot, start).find((p) => spotsFrom(bot, p.offset(0.5, 0, 0.5), y, start).length)
      if (bank) await tryGoto(ctx, new ctx.goals.GoalNear(bank.x, bank.y, bank.z, 0), { timeout: 30000 })
    }
    bot.pathfinder.setGoal(null)
    bot.clearControlStates()
    // keep the head above water, the line of sight starts at the eyes
    if (bot.entity.isInWater) bot.setControlState('jump', true)
    let spots = []
    await until(() => (spots = spotsFrom(bot, bot.entity.position, y, start)).length, 4000)
    let way = null
    for (const spot of spots) {
      way = route(bot, spot, y, target)
      if (!way) continue
      ctx.think('Taking the boat across')
      boat = await embark(ctx, spot)
      break
    }
    bot.clearControlStates()
    if (!boat) {
      ctx.noBoatUntil = Date.now() + 60000 // do not try again on every step
      if (way) ctx.think('The boat would not go in, swimming instead')
      return false
    }
    // while riding, the client must not simulate itself walking or falling
    bot.physicsEnabled = false
    let crossed = false
    // the far shore may only come into view on the way
    for (let leg = 0; leg < 8; leg++) {
      crossed = await steer(ctx, boat, way)
      if (!crossed) break
      way = route(bot, boat.position.floored().offset(0, y - Math.floor(boat.position.y), 0), y, target)
      if (!way) break
    }
    await disembark(ctx, boat)
    bot.physicsEnabled = true
    await sleep(300)
    await retrieve(ctx, boat)
    ctx.think(crossed ? 'Across the water, boat packed up' : 'Left the boat early')
    return crossed
  } finally {
    ctx.boating = false
    // whatever happened, the bot must be able to walk again
    if (boat) {
      if (bot.vehicle === boat) await disembark(ctx, boat)
      bot.physicsEnabled = true
    }
  }
}

// Mineflayer sees the bot getting in but not getting out: a passenger list without the bot, a
// respawn or a death leave bot.vehicle and bot.entity.vehicle set, and with them no more
// sprint-jumping and no next boat.
function trackVehicle (bot) {
  const left = () => {
    const vehicle = bot.vehicle ?? bot.entity?.vehicle
    if (!vehicle) return
    const index = vehicle.passengers?.indexOf(bot.entity) ?? -1
    if (index >= 0) vehicle.passengers.splice(index, 1)
    delete bot.entity.vehicle
    bot.vehicle = null
    bot.emit('dismount', vehicle)
  }
  bot._client.on('set_passengers', ({ entityId, passengers }) => {
    if (entityId === (bot.vehicle ?? bot.entity?.vehicle)?.id && !passengers.includes(bot.entity.id)) left()
  })
  bot._client.on('respawn', left)
  bot.on('death', left)
}

module.exports = { travel, plan, waters, trackVehicle }
