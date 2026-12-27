const EventEmitter = require('events')
const goalList = require('../goals')
const extras = require('../skills/surviving/comforts')
const commentary = require('./commentary')
const danger = require('./danger')
const stall = require('./stall')
const { Vec3 } = require('vec3')
const { explore, tryGoto, skyHeight } = require('../skills/moving/move')
const { pickup } = require('../skills/gathering/dig')
const { collect } = require('../skills/gathering/collect')
const { FOODS, foodCount } = require('../skills/surviving/food')
const { keepWater, reserved, FOOD_LOW } = require('../goals/overworld')
const { LOGS, isLog } = require('../skills/crafting/craft')
const { HOSTILE } = require('../skills/fighting/combat')
const { weapon, armorPieces } = require('../skills/crafting/inventory')

// Dropped items disappear after five minutes, so go and fetch them first.
async function recover (ctx) {
  const death = ctx.memory.get('death')
  if (!death) return
  // forget it only once fetched: a restart on the way there must not lose the items
  const forget = () => { if (ctx.memory.get('death')?.time === death.time) ctx.memory.set('death', null) }
  if (death.dimension !== ctx.bot.game.dimension || Date.now() - death.time > 4.5 * 60000) return forget()
  // two attempts: a place that kills the bot again and again is not worth more
  if ((death.tries || 0) >= 2) return forget()
  ctx.memory.set('death', { ...death, tries: (death.tries || 0) + 1 })
  const [x, y, z] = death.pos
  if (new Vec3(x, y, z).distanceTo(ctx.bot.entity.position) > 800) return forget()
  if (danger.hopeless(death)) {
    ctx.think('My things are lost there, not going back')
    return forget()
  }
  ctx.think('Going back for my things')
  const spot = new Vec3(x, y, z)
  // whatever killed the bot may still be waiting, and it comes with empty hands
  const guarded = () => !weapon(ctx) && Object.values(ctx.bot.entities)
    .some((e) => HOSTILE.has(e.name) && e.position.distanceTo(spot) < 16)
  await tryGoto(ctx, new ctx.goals.GoalNear(x, y, z, 24), { timeout: 240000 })
  const retreats = ctx.retreats || 0
  if (!guarded()) await tryGoto(ctx, new ctx.goals.GoalNear(x, y, z, 1), { timeout: 60000 })
  if (guarded() || ((ctx.retreats || 0) > retreats && !weapon(ctx))) {
    ctx.think('Something is still lurking there, leaving the things')
    ctx.danger = { pos: spot, until: Date.now() + 5 * 60000 }
    return forget()
  }
  await pickup(ctx, 12)
  forget()
}

const RESERVE_LOGS = 16

// Without wood there is no new pickaxe, and under ground there is no wood. So whenever the bot
// is out in the open between two stages, it tops up its reserve.
async function stockUp (ctx) {
  if (ctx.dimension() !== 'overworld' || ctx.count(isLog) >= RESERVE_LOGS - 4) return
  if (!ctx.item(/_(pickaxe|axe)$/) || skyHeight(ctx) !== null) return
  // the rest of the reserve can wait for daylight or armour
  const time = ctx.bot.time.timeOfDay
  if (ctx.count(isLog) >= 4 && time > 12500 && time < 23200 && armorPieces(ctx) < 2) return
  ctx.think('Gathering spare wood')
  await collect(ctx, LOGS, isLog, RESERVE_LOGS, { maxSeconds: 180, nearby: true })
}

const status = new EventEmitter()
status.goals = goalList.map((g) => ({ id: g.id, title: g.title, state: 'open' }))

// 'done' is what the bot has right now. 'earlier' was reached at some point in this world, but
// got lost since (death, broken tool), or only exists as a memory such as the portal.
function update (ctx, currentId, skipped) {
  const done = goalList.map((g) => g.done(ctx))
  // the same checks on what is really in hand: no memories, no "that is behind us in the Nether"
  const bare = { ...ctx, dimension: () => 'overworld', memory: { get: () => undefined, set () {} } }
  const life = new Set(ctx.memory.get('life')) // stages of this run, cleared on death
  const held = goalList.map((g, i) => g.done(bare) || (done[i] && life.has(g.id)) ||
    (g.id === 'nether' && ctx.dimension() !== 'overworld'))
  const reached = new Set(ctx.memory.get('reached'))
  const furthest = done.lastIndexOf(true)
  const before = [life.size, reached.size].join()
  goalList.forEach((g, i) => {
    if (held[i]) life.add(g.id)
    if (held[i] || done[i]) reached.add(g.id)
  })
  if ([life.size, reached.size].join() !== before) {
    ctx.memory.set('life', [...life])
    ctx.memory.set('reached', [...reached])
  }
  status.goals = goalList.map((g, i) => {
    const earlier = done[i] || reached.has(g.id) || (i < furthest && !g.optional)
    const state = g.id === currentId ? 'active' : held[i] ? 'done' : earlier ? 'earlier' : skipped.has(g.id) ? 'skipped' : 'open'
    return { id: g.id, title: g.title, state, thisRun: life.has(g.id) }
  })
  status.emit('change')
}

// Down in the mine with next to nothing left to eat: time to break off, unless food has to wait.
const MINING = new Set(['iron', 'armor', 'diamonds', 'goldboots'])
function checkFood (ctx) {
  if (!MINING.has(ctx.goalId) || ctx.dimension() !== 'overworld') return
  const food = goalList.find((g) => g.id === 'food')
  if (foodCount(ctx) >= FOOD_LOW || food.defer(ctx) || stall.deferred('food')) return
  throw Object.assign(new Error('Almost out of food'), { hungry: true })
}

async function run (ctx) {
  // what the skills have to know of the goal that is running
  ctx.checkFood = () => checkFood(ctx)
  ctx.reserved = (material) => reserved(ctx, material)
  const failures = {}
  const skipped = new Set()
  await recover(ctx).catch((err) => {
    if (!(err instanceof ctx.Abort)) ctx.log.warn(err.message)
  })
  while (!ctx.aborted) {
    // Home after the credits: nothing left to do, whatever has been used up on the way. (The
    // goals for gear count again in the Overworld.)
    if (ctx.memory.get('home')) {
      update(ctx, undefined, skipped)
      ctx.think('Minecraft is beaten.')
      return stall.idle(ctx)
    }
    // starving comes before whatever stage is due: without food nothing heals
    const food = goalList.find((g) => g.id === 'food')
    const starving = ctx.dimension() === 'overworld' && ctx.bot.food <= 8 && !ctx.count(FOODS) &&
      weapon(ctx) && !food.defer(ctx)
    const open = (g) => !g.done(ctx) && !skipped.has(g.id) && !g.defer?.(ctx)
    // a goal the bot just got stuck on goes last
    const goal = starving ? food : goalList.find((g) => open(g) && (!stall.deferred(g.id) || g.ready?.(ctx))) || goalList.find(open)
    update(ctx, goal?.id, skipped)
    if (!goal) {
      ctx.think('All goals reached.')
      stall.idle(ctx)
      return
    }
    try {
      stall.begin(ctx, goal)
      await ctx.checkpoint()
      // not before there is an axe
      if (goal.id !== 'wood' && goal.id !== 'stone') {
        await stockUp(ctx).catch((err) => {
          if (err instanceof ctx.Abort) throw err
          ctx.log.warn(`Spare wood: ${err.message}`)
        })
      }
      await keepWater(ctx).catch((err) => {
        if (err instanceof ctx.Abort) throw err
        ctx.log.warn(`Water bucket: ${err.message}`)
      })
      await extras.prepare(ctx)
      ctx.goalId = goal.id
      ctx.think(`Goal: ${goal.title}`)
      commentary.stage(ctx, goal, skipped)
      await goal.run(ctx)
      if (!goal.done(ctx)) throw new Error('Goal not reached yet')
      failures[goal.id] = 0
      stall.succeeded(ctx, goal)
      ctx.think(`Done: ${goal.title}`)
      ctx.memory.set('life', [...new Set([...(ctx.memory.get('life') || []), goal.id])])
    } catch (err) {
      // a stall may arrive dressed up as another error: the flag says what happened
      if (ctx.stalled && !ctx.aborted) {
        try {
          await stall.handle(ctx, goal)
        } catch (e) {
          if (e instanceof ctx.Abort && !(e instanceof ctx.Stall)) return
          ctx.log.warn(e.message)
        }
        continue
      }
      if (err instanceof ctx.Abort) return
      // not a failure: the food goal is due now and goes first
      if (err.hungry) {
        ctx.think('Almost out of food, getting some before I dig on')
        continue
      }
      stall.failed(ctx, goal, err)
      failures[goal.id] = (failures[goal.id] || 0) + 1
      ctx.log.warn(`${goal.title}: ${err.message} (attempt ${failures[goal.id]})`)
      if (process.env.DEBUG) console.error(err.stack)
      if (goal.optional && failures[goal.id] >= (goal.tries || 3)) skipped.add(goal.id)
      else commentary.failed(ctx, err, failures[goal.id])
      try {
        await ctx.sleep(2000)
        // a change of place solves most dead ends
        if (failures[goal.id] % 3 === 0 && ctx.dimension() !== 'end') {
          ctx.blacklist.clear()
          await explore(ctx, 64)
        }
      } catch (e) {
        if (e instanceof ctx.Abort && !(e instanceof ctx.Stall)) return
        ctx.log.warn(e.message)
      }
    }
  }
}

// forget the progress of the previous world
function clear () {
  status.goals = goalList.map((g) => ({ id: g.id, title: g.title, state: 'open' }))
}

module.exports = { run, status, clear }
