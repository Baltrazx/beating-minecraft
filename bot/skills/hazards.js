// Things that kill within seconds: no air, lava and fire. Watched every tick, because the goal
// running at that moment may be busy digging or waiting. While ctx.emergency is set, the
// pathfinder and digging of others are stopped and the steering happens here.
const { Vec3 } = require('vec3')
const { breather } = require('./breathe')

const DIRS = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]].map((v) => new Vec3(...v))

const open = (b) => b && b.boundingBox === 'empty' && b.name !== 'lava' && b.name !== 'fire'

// breadth-first search through open blocks for the closest one that satisfies `goal`
function search (bot, start, goal, pass, limit = 1500) {
  const queue = [[start, []]]
  const seen = new Set([`${start}`])
  for (let i = 0; i < queue.length && i < limit; i++) {
    const [pos, path] = queue[i]
    if (i && goal(pos)) return path
    for (const d of DIRS) {
      const next = pos.plus(d)
      if (seen.has(`${next}`) || !pass(bot.blockAt(next))) continue
      seen.add(`${next}`)
      queue.push([next, [...path, next]])
    }
  }
  return null
}

// blocks that stay put and can be stood on
const STEPS = ['netherrack', 'cobblestone', 'cobbled_deepslate', 'dirt', 'blackstone', 'basalt', 'stone', 'end_stone',
  'granite', 'diorite', 'andesite', 'tuff', 'deepslate']

const solid = (b) => b?.boundingBox === 'block'

// Where to put a block into the lava so that the bot can get on top of it: at the surface, next
// to the bot (or below it while it bobs above), against something solid.
function findStep (bot) {
  const me = bot.entity.position
  let y = Math.floor(me.y + 0.1)
  if (bot.blockAt(me.floored().offset(0, y - Math.floor(me.y), 0))?.name !== 'lava') y--
  for (let i = 0; i < 4 && bot.blockAt(new Vec3(me.x, y + 1, me.z).floored())?.name === 'lava'; i++) y++
  const base = new Vec3(Math.floor(me.x), y, Math.floor(me.z))
  const eye = me.offset(0, 1.62, 0)
  const found = []
  for (let x = -4; x <= 4; x++) {
    for (let z = -4; z <= 4; z++) {
      const cell = base.offset(x, 0, z)
      const block = bot.blockAt(cell)
      if (!block || !/^(lava|air|cave_air)$/.test(block.name)) continue
      // nothing gets placed where the bot itself is
      const overlaps = me.x + 0.3 > cell.x && me.x - 0.3 < cell.x + 1 && me.z + 0.3 > cell.z && me.z - 0.3 < cell.z + 1 &&
        me.y < cell.y + 1 && me.y + 1.8 > cell.y
      if (overlaps) continue
      if ([1, 2].some((dy) => solid(bot.blockAt(cell.offset(0, dy, 0))))) continue
      const side = DIRS.find((d) => d.y <= 0 && solid(bot.blockAt(cell.plus(d))) &&
        eye.distanceTo(cell.plus(d).offset(0.5 - d.x * 0.5, 0.5 - d.y * 0.5, 0.5 - d.z * 0.5)) < 5)
      if (!side) continue
      found.push({ cell, ref: cell.plus(side), face: side.scaled(-1), dist: cell.offset(0.5, 1, 0.5).distanceTo(me) })
    }
  }
  return found.sort((a, b) => a.dist - b.dist)[0]
}

const burning = (bot) => ((bot.entity.metadata?.[0] ?? 0) & 1) === 1

function install (ctx) {
  const { bot } = ctx
  let ticks = 0
  let dousing = false
  let dry = 0
  let shore = null
  let step = null // the block the bot put into the lava to climb on
  let placing = false

  const placeStep = async () => {
    const spot = findStep(bot)
    const item = bot.inventory.items().find((i) => STEPS.includes(i.name))
    if (!spot || !item || bot.currentWindow) return
    // one block after another, out from the bank, until it reaches the bot
    if (step && (bot.entity.position.distanceTo(step.offset(0.5, 1, 0.5)) < 1.5 ||
      spot.dist > bot.entity.position.distanceTo(step.offset(0.5, 1, 0.5)) - 0.4)) return
    placing = true
    try {
      if (bot.heldItem?.name !== item.name) await bot.equip(item, 'hand')
      await bot._genericPlace(bot.blockAt(spot.ref), spot.face, { forceLook: true, swingArm: 'right' })
      // the server's answer takes a moment
      for (let i = 0; i < 6 && !solid(bot.blockAt(spot.cell)); i++) await new Promise((resolve) => setTimeout(resolve, 50))
      if (solid(bot.blockAt(spot.cell))) step = spot.cell
    } catch {} finally {
      placing = false
    }
  }

  const end = () => {
    ctx.emergency = null
    bot.clearControlStates()
  }
  const begin = (kind, text) => {
    if (ctx.emergency === kind) return
    ctx.emergency = kind
    ctx.think(text)
    bot.pathfinder.setGoal(null)
    if (bot.targetDigBlock) bot.stopDigging()
    if (bot.usingHeldItem) bot.deactivateItem()
    bot.shieldUp = false
    bot.clearControlStates()
  }

  const air = () => {
    if (ctx.emergency !== 'air') {
      if (breather(bot).urgent()) begin('air', 'Running out of air, surfacing')
      else return
    }
    if (bot.pathfinder.goal) bot.pathfinder.setGoal(null)
    if (!breather(bot).active()) breather(bot).start().then(() => { if (ctx.emergency === 'air') end() })
  }

  // out of the lava, or out of the fire and into water
  const fire = () => {
    const inLava = bot.entity.isInLava || bot.blockAt(bot.entity.position)?.name === 'lava'
    const onFire = burning(bot) || bot.blockAt(bot.entity.position)?.name === 'fire'
    if (inLava && ctx.emergency !== 'lava') shore = step = null
    if (inLava) begin('lava', 'Lava! Getting out')
    if (ctx.emergency !== 'lava') {
      if (onFire && !dousing && !ctx.emergency) douse()
      return
    }
    if (bot.pathfinder.goal) bot.pathfinder.setGoal(null)
    // Bobbing at the surface is not out yet: hand back only on firm ground, or whatever walks
    // next goes straight back in.
    if (!inLava) {
      dry = bot.entity.onGround ? dry + 1 : 0
      if (dry >= 5) {
        end()
        if (onFire) douse()
        return
      }
    } else dry = 0
    // standing on firm ground: stand still, running on could end in the next pool
    if (dry) return bot.clearControlStates()
    const feet = bot.entity.position.floored()
    const safe = (p) => open(bot.blockAt(p)) && open(bot.blockAt(p.offset(0, 1, 0))) &&
      bot.blockAt(p.offset(0, -1, 0))?.boundingBox === 'block' && bot.blockAt(p.offset(0, -1, 0)).name !== 'magma_block'
    const path = search(bot, feet, safe, (b) => b && b.boundingBox === 'empty')
    // steer straight for the shore: the next cell is often just "up", which leads nowhere in lava
    if (path) shore = path[path.length - 1].offset(0.5, 0, 0.5)
    // too far out for the search: make for the closest ground anywhere in sight
    else if (!shore || ticks % 30 === 0) {
      shore = bot.findBlocks({
        matching: (b) => b.boundingBox === 'block' && b.name !== 'magma_block',
        useExtraInfo: (b) => [1, 2].every((dy) => {
          const above = bot.blockAt(b.position.offset(0, dy, 0))
          return above?.boundingBox === 'empty' && above.name !== 'lava'
        }),
        maxDistance: 32,
        count: 20
      }).filter((p) => p.y >= feet.y - 2)
        .sort((a, b) => a.distanceTo(feet) - b.distanceTo(feet))[0]?.offset(0.5, 1, 0.5)
    }
    // Swimming through lava is far too slow and a high bank cannot be climbed at all: unless the
    // bank is right here and level, build a block to get on.
    const me = bot.entity.position
    const bank = shore && Math.hypot(shore.x - me.x, shore.z - me.z) < 1.3 && shore.y - me.y < 0.8
    if (step && (!solid(bot.blockAt(step)) || step.offset(0.5, 1, 0.5).distanceTo(me) > 6)) step = null
    if (!bank && !placing) placeStep()
    if (step) shore = step.offset(0.5, 1, 0.5)
    // placing needs the eyes for a moment
    if (shore && !placing) {
      bot.look(Math.atan2(me.x - shore.x, me.z - shore.z), 0, true)
    }
    bot.setControlState('forward', true)
    bot.setControlState('jump', true)
    bot.setControlState('sprint', true)
  }

  // pour the bucket over our own feet and scoop it up again
  const douse = async () => {
    const bucket = bot.inventory.items().find((i) => i.name === 'water_bucket')
    const nether = ctx.dimension() === 'nether'
    const below = bot.blockAt(bot.entity.position.offset(0, -0.5, 0))
    if (!bucket || nether || below?.boundingBox !== 'block' || bot.currentWindow) return
    dousing = true
    begin('fire', 'On fire, dousing myself with water')
    try {
      await bot.equip(bucket, 'hand')
      await bot.lookAt(below.position.offset(0.5, 1, 0.5), true)
      bot.activateItem()
      await new Promise((resolve) => setTimeout(resolve, 900))
      const empty = bot.inventory.items().find((i) => i.name === 'bucket')
      if (empty) await bot.equip(empty, 'hand')
      const water = bot.findBlock({ matching: (b) => b.name === 'water', maxDistance: 2 })
      if (water) {
        await bot.lookAt(water.position.offset(0.5, 0.5, 0.5), true)
        bot.activateItem()
      }
    } catch {} finally {
      dousing = false
      if (ctx.emergency === 'fire') end()
    }
  }

  const tick = () => {
    if (ctx.aborted) {
      bot.removeListener('physicsTick', tick)
      return
    }
    if (++ticks % 3 || !bot.entity || !(bot.health > 0)) return
    fire()
    if (ctx.emergency !== 'lava' && ctx.emergency !== 'fire') air()
  }
  bot.on('physicsTick', tick)
}

module.exports = { install }
