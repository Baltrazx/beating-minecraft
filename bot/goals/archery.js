// Bow and arrows for the dragon, from a village fletcher: sticks for emeralds, emeralds for arrows,
// and a bow once the fletcher has risen to apprentice (which every apprentice fletcher sells).
// A fletcher is made where there is none: a fletching table next to a villager without work. As
// long as nothing has been traded, breaking the table and putting it back gives new offers.
const { Vec3 } = require('vec3')
const { tryGoto, surface } = require('../skills/moving/move')
const { collect, pickup, dig } = require('../skills/gathering/dig')
const { craft, ensureSticks, packUpTable, LOGS, isLog, isPlank } = require('../skills/crafting/craft')
const { placeAt, placeNearby, isFree } = require('../skills/building/build')
const { makeRoom, goodBow } = require('../skills/crafting/inventory')
const { attack } = require('../skills/fighting/combat')
const bed = require('../skills/surviving/bed')

// villager professions as the server numbers them
const UNEMPLOYED = 0
const FLETCHER = 7

const VILLAGE_RANGE = 80
const REROLLS = 40
const VILLAGES_BEFORE_OWN_BOW = 3

const metaIndex = (ctx, key) => ctx.mcData.entitiesByName.villager.metadataKeys.indexOf(key)
const dataOf = (ctx, v) => v.metadata?.[metaIndex(ctx, 'villager_data')] || {}
const professionOf = (ctx, v) => dataOf(ctx, v).villagerProfession ?? UNEMPLOYED
const isBaby = (ctx, v) => v.metadata?.[metaIndex(ctx, 'baby')] === true
const asleep = (ctx, v) => v.metadata?.[metaIndex(ctx, 'sleeping_pos')] != null

const villagers = (ctx, range = VILLAGE_RANGE) => Object.values(ctx.bot.entities)
  .filter((e) => e.name === 'villager' && e.position.distanceTo(ctx.bot.entity.position) < range && !isBaby(ctx, e))
  .sort((a, b) => a.position.distanceTo(ctx.bot.entity.position) - b.position.distanceTo(ctx.bot.entity.position))

// --- finding a village ----------------------------------------------------------------------

// The server says where the nearest village is (the bot needs the right to use /locate). Asked
// from another place it names another one.
async function locate (ctx, from) {
  const { bot } = ctx
  let found = null
  let refused = false
  const read = (message) => {
    const text = message.toString()
    const at = /village.*\[(-?\d+), *(?:~|-?\d+), *(-?\d+)\]/i.exec(text)
    if (at) found = [Number(at[1]), Number(at[2])]
    else if (/unknown or incomplete command|could not find|do not have permission/i.test(text)) refused = true
  }
  const command = 'locate structure #minecraft:village'
  bot.on('message', read)
  try {
    bot.chat(from ? `/execute positioned ${from[0]} 64 ${from[1]} run ${command}` : `/${command}`)
    for (let i = 0; i < 150 && !found && !refused; i++) await ctx.sleep(200)
  } finally {
    bot.removeListener('message', read)
  }
  return found
}

// the nearest village that has not already turned out to be no use
async function nextVillage (ctx) {
  const bad = ctx.memory.get('badVillages') || []
  const ok = (v) => v && !bad.some(([x, z]) => Math.hypot(v[0] - x, v[1] - z) < 160)
  const me = ctx.bot.entity.position
  const first = await locate(ctx)
  if (ok(first)) return first
  if (!first) throw new Error('No village to be found (is /locate allowed?)')
  // each question holds the server up for seconds: the first usable answer will do
  for (const radius of [700, 1400, 2400]) {
    for (let i = 0; i < 8; i++) {
      await ctx.checkpoint()
      const angle = i * Math.PI / 4
      const village = await locate(ctx, [Math.round(me.x + Math.cos(angle) * radius), Math.round(me.z + Math.sin(angle) * radius)])
      if (ok(village)) return village
    }
  }
  // every one has been tried: start over
  ctx.memory.set('badVillages', [])
  throw new Error('No other village found')
}

function giveUpOn (ctx, village, why) {
  ctx.log.warn(`Village at ${village[0]}, ${village[1]}: ${why}`)
  ctx.memory.set('badVillages', [...(ctx.memory.get('badVillages') || []), village])
  ctx.memory.set('village', null)
}

// To the village, and close enough to somebody living there to see who it is.
async function visit (ctx) {
  const { bot } = ctx
  let village = ctx.memory.get('village')
  if (!village) {
    ctx.think('Asking where the nearest village is')
    village = await nextVillage(ctx)
    ctx.memory.set('village', village)
  }
  const [x, z] = village
  const away = () => Math.hypot(x - bot.entity.position.x, z - bot.entity.position.z)
  if (away() > 48) {
    const { travelXZ } = require('./end') // loaded late: end builds on the goals list
    if (!await travelXZ(ctx, x, z, 'the village')) {
      if (away() > 96) throw new Error('Cannot get to the village')
    }
  }
  // /locate names the middle of the first chunk: the houses can be a good way off
  const corners = [[0, 0], [40, 0], [0, 40], [-40, 0], [0, -40]]
  for (let i = 0; i < corners.length && !villagers(ctx).length; i++) {
    ctx.think('Looking for villagers')
    await tryGoto(ctx, new ctx.goals.GoalNearXZ(x + corners[i][0], z + corners[i][1], 6), { timeout: 45000 })
    await ctx.sleep(1000)
  }
  if (!villagers(ctx).length) {
    const zombies = bot.nearestEntity((e) => e.name === 'zombie_villager')
    giveUpOn(ctx, village, zombies ? 'a zombie village' : 'no grown-up villagers')
    throw new Error('No villagers in this village')
  }
  return village
}

// Villagers sleep at night and take no job then.
async function waitForDay (ctx) {
  const { bot } = ctx
  const night = () => bot.time.timeOfDay > 11800 && bot.time.timeOfDay < 23800
  while (night()) {
    await ctx.checkpoint()
    ctx.think('Waiting at the village for morning')
    // the home bed is far behind: sit no night out with a bed in the bag, make this the new home
    const home = ctx.memory.get('spawnBed')
    const farFromHome = !home || Math.hypot(home[0] - bot.entity.position.x, home[2] - bot.entity.position.z) > 48
    if (farFromHome && ctx.item(bed.BED) && Date.now() > (ctx.noSleep || 0)) {
      ctx.noSleep = Date.now() + 60000
      if (await bed.makeHome(ctx, 'to skip the night at the village')) ctx.memory.set('campBed', ctx.memory.get('spawnBed'))
    } else await bed.sleep(ctx)
    await ctx.sleep(3000)
  }
}

// --- the fletching table --------------------------------------------------------------------

// Gravel drops flint only now and then. There are not hundreds of gravel blocks at hand, so put
// the same ones down and dig them again.
async function flint (ctx, n) {
  for (let tries = 0; tries < 40 * n && ctx.count('flint') < n; tries++) {
    await ctx.checkpoint()
    if (!ctx.count('gravel')) {
      await collect(ctx, ['gravel'], ['gravel', 'flint'], ctx.count(['gravel', 'flint']) + 1, { depth: 50 })
      continue
    }
    await dig(ctx, await placeNearby(ctx, 'gravel'))
    await pickup(ctx)
  }
  if (ctx.count('flint') < n) throw new Error('Not enough flint')
}

async function ensureTable (ctx) {
  if (ctx.count('fletching_table')) return
  ctx.think('Making a fletching table')
  await surface(ctx)
  await flint(ctx, 2)
  if (ctx.count(isPlank) + ctx.count(isLog) * 4 < 8) await collect(ctx, LOGS, isLog, 3)
  await craft(ctx, 'fletching_table')
  await packUpTable(ctx)
}

const tables = (ctx, around, range) => ctx.bot.findBlocks({
  matching: ctx.mcData.blocksByName.fletching_table.id, point: around, maxDistance: range, count: 8
})

async function takeUp (ctx, pos) {
  const { bot } = ctx
  if (bot.blockAt(pos)?.name !== 'fletching_table') return
  await tryGoto(ctx, new ctx.goals.GoalNear(pos.x, pos.y, pos.z, 3), { timeout: 30000 })
  await dig(ctx, bot.blockAt(pos))
  await pickup(ctx, 6)
}

// a free cell on solid ground right by the villager
async function placeBy (ctx, v) {
  const { bot } = ctx
  const at = v.position.floored()
  const cells = []
  for (let x = -2; x <= 2; x++) {
    for (let z = -2; z <= 2; z++) {
      for (const y of [0, 1, -1]) {
        const p = at.offset(x, y, z)
        if ((!x && !z) || !isFree(bot.blockAt(p)) || /water/.test(bot.blockAt(p).name)) continue
        if (bot.blockAt(p.offset(0, -1, 0))?.boundingBox !== 'block') continue
        if (p.offset(0.5, 0, 0.5).distanceTo(bot.entity.position) < 1) continue
        cells.push(p)
      }
    }
  }
  cells.sort((a, b) => a.distanceTo(at) - b.distanceTo(at))
  for (const p of cells.slice(0, 5)) {
    try {
      await placeAt(ctx, 'fletching_table', p)
      return p
    } catch (err) {
      if (err instanceof ctx.Abort) throw err
    }
  }
}

async function waitFor (ctx, check, ms) {
  for (let t = 0; t < ms && !check(); t += 500) await ctx.sleep(500)
  return check()
}

const fletchers = (ctx) => villagers(ctx).filter((v) => professionOf(ctx, v) === FLETCHER)

// Make somebody a fletcher. Returns false if nobody here can or will.
async function hire (ctx, state) {
  await ensureTable(ctx)
  await waitForDay(ctx)
  const idle = villagers(ctx).filter((v) => professionOf(ctx, v) === UNEMPLOYED && (state.refused.get(v.id) || 0) < 2)
  if (!idle.length) return false
  const v = idle[0]
  ctx.think('Offering a villager work as a fletcher')
  await tryGoto(ctx, new ctx.goals.GoalNear(v.position.x, v.position.y, v.position.z, 3), { timeout: 30000 })
  const table = await placeBy(ctx, v)
  if (!table) {
    state.refused.set(v.id, (state.refused.get(v.id) || 0) + 1)
    return true
  }
  // somebody else may well be the one who takes it
  if (!await waitFor(ctx, () => fletchers(ctx).some((f) => !state.useless.has(f.id)), 25000)) {
    state.refused.set(v.id, (state.refused.get(v.id) || 0) + 1)
    await takeUp(ctx, table)
  }
  return true
}

// New offers: away with the table until the job is gone, then put it back.
async function reroll (ctx, v, state) {
  const found = tables(ctx, v.position, 16).sort((a, b) => a.distanceTo(v.position) - b.distanceTo(v.position))
  for (const pos of found.slice(0, 3)) {
    ctx.think(`Wrong offers, the fletcher gets a new table (${state.rerolls + 1})`)
    await takeUp(ctx, pos)
    if (await waitFor(ctx, () => professionOf(ctx, v) !== FLETCHER, 8000)) {
      state.rerolls++
      ctx.rerolls = (ctx.rerolls || 0) + 1 // for the stall watchdog: this counts as doing something
      await waitForDay(ctx)
      const table = await placeBy(ctx, v) || (await placeNearby(ctx, 'fletching_table')).position
      if (!await waitFor(ctx, () => fletchers(ctx).some((f) => !state.useless.has(f.id)), 25000)) await takeUp(ctx, table)
      return true
    }
  }
  return false
}

// --- trading --------------------------------------------------------------------------------

async function openTrades (ctx, v) {
  const { bot } = ctx
  // emeralds, arrows and the bow need somewhere to go
  await makeRoom(ctx, 3)
  for (let i = 0; i < 3; i++) {
    if (!bot.entities[v.id] || asleep(ctx, v)) return null
    if (bot.entity.position.distanceTo(v.position) > 2.5) {
      await tryGoto(ctx, new ctx.goals.GoalFollow(v, 2), { timeout: 20000, interruptible: false })
      bot.pathfinder.setGoal(null)
    }
    await ctx.checkpoint()
    try {
      // the hand must not hold anything that would be used on the villager instead
      await bot.lookAt(v.position.offset(0, 1.6, 0), true)
      const window = await bot.openVillager(v)
      await ctx.sleep(300)
      return window
    } catch (err) {
      if (err instanceof ctx.Abort) throw err
      ctx.log.warn(`Trading window: ${err.message}`)
      if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
    }
  }
  return null
}

const left = (t) => t.tradeDisabled ? 0 : t.maximumNbTradeUses - t.nbTradeUses

function offers (window) {
  const list = window.trades || []
  const find = (from, to) => list.findIndex((t) => t.inputItem1.name === from && !t.hasItem2 && t.outputItem.name === to)
  return { list, arrows: find('emerald', 'arrow'), bow: find('emerald', 'bow'), sticks: find('stick', 'emerald'), flint: find('flint', 'emerald') }
}

// One trade, `times` in a row. Choosing the offer makes the server lay the price into the window
// by itself, so all that is left is to take the result and put it away. (mineflayer's bot.trade
// and its special waits for merchant windows expect updates that do not always come.)
async function deal (ctx, window, index, times) {
  const { bot } = ctx
  const trade = window.trades[index]
  const goods = trade.outputItem.type
  ctx.think(`Trading ${trade.inputItem1.name.replace(/_/g, ' ')} for ${trade.outputItem.name.replace(/_/g, ' ')} (${times}x)`)
  const type = window.type
  window.type = 'minecraft:generic'
  try {
    for (let i = 0; i < times; i++) {
      await ctx.checkpoint()
      if (bot.currentWindow !== window) throw new Error('The trading window closed')
      bot._client.write('select_trade', { slot: index })
      if (!await waitFor(ctx, () => window.slots[2]?.type === goods, 3000)) throw new Error('The trade did not go through')
      await bot.clickWindow(2, 0, 0)
      const held = window.selectedItem
      if (!held) continue
      const room = window.items().find((i) => i.type === held.type && i.count + held.count <= i.stackSize)
      const slot = room ? room.slot : window.firstEmptyInventorySlot()
      if (slot === null) throw new Error('No free slot for the goods')
      await bot.clickWindow(slot, 0, 0)
      await ctx.sleep(300)
    }
  } finally {
    window.type = type
  }
}

const wanted = (ctx) => {
  const { ARROWS } = require('.')
  return Math.max(0, ARROWS - ctx.count('arrow'))
}

// Sticks for the emeralds that are still short.
async function fetchSticks (ctx, n) {
  ctx.think(`I need ${n} sticks to sell to the fletcher`)
  const missing = n - ctx.count('stick') - ctx.count(isPlank) * 2 - ctx.count(isLog) * 8
  if (missing > 0) {
    await surface(ctx)
    await collect(ctx, LOGS, isLog, ctx.count(isLog) + Math.ceil(missing / 8))
  }
  // 448 sticks are seven stacks
  await makeRoom(ctx, Math.ceil((n - ctx.count('stick')) / 64) + 2)
  await ensureSticks(ctx, n)
}

// What one look at a fletcher leads to: 'done' something was traded, 'sticks' n are needed first,
// 'useless' nothing here for us, 'wait' sold out for now.
async function visitFletcher (ctx, v, state) {
  const { bot } = ctx
  const window = await openTrades(ctx, v)
  if (!window) return { result: 'wait' }
  try {
    const o = offers(window)
    const fresh = o.list.length && o.list.every((t) => !t.nbTradeUses) && (dataOf(ctx, v).level ?? 1) === 1
    const needBow = !goodBow(ctx)
    const count = (name) => window.count(ctx.mcData.itemsByName[name].id)
    const price = (i) => o.list[i].realPrice
    const emeralds = count('emerald')
    const arrowTrades = Math.ceil(wanted(ctx) / 16)
    // still to be paid, the bow included (two emeralds, shown only later)
    const cost = arrowTrades * (o.arrows >= 0 ? price(o.arrows) : 1) + (needBow ? (o.bow >= 0 ? price(o.bow) : 2) : 0)
    const short = Math.max(0, cost - emeralds)
    // new offers as long as they are not the two that carry the whole plan
    if (fresh && (o.arrows < 0 || o.sticks < 0) && state.rerolls < REROLLS) return { result: 'reroll' }
    if (needBow && o.bow >= 0 && left(o.list[o.bow]) && emeralds >= price(o.bow)) {
      await deal(ctx, window, o.bow, 1)
      return { result: 'done' }
    }
    if (short) {
      for (const sale of [o.sticks, o.flint]) {
        if (sale < 0 || !left(o.list[sale])) continue
        const item = o.list[sale].inputItem1.name
        const times = Math.min(short, left(o.list[sale]), Math.floor(count(item) / price(sale)))
        if (times > 0) {
          await deal(ctx, window, sale, times)
          return { result: 'done' }
        }
      }
      if (o.sticks >= 0 && left(o.list[o.sticks])) {
        return { result: 'sticks', sticks: Math.min(short, left(o.list[o.sticks])) * price(o.sticks) }
      }
    }
    if (o.arrows >= 0 && arrowTrades) {
      // the bow's emeralds stay in the pocket
      const spend = emeralds - (needBow ? 2 : 0)
      const times = Math.min(arrowTrades, left(o.list[o.arrows]), Math.floor(spend / price(o.arrows)))
      if (times > 0) {
        await deal(ctx, window, o.arrows, times)
        return { result: 'done' }
      }
    }
    // nothing to do right now: either restocking will help or nothing will
    const useful = (arrowTrades && o.arrows >= 0) || (needBow && (o.bow >= 0 || dataOf(ctx, v).level === 1)) || (short && (o.sticks >= 0 || o.flint >= 0))
    return { result: useful ? 'wait' : 'useless' }
  } finally {
    if (bot.currentWindow === window) bot.closeWindow(window)
    await ctx.sleep(500)
  }
}

// Trade until the quiver is full, at one village.
async function trade (ctx, village) {
  const { bot } = ctx
  const state = ctx.trading?.village === `${village}`
    ? ctx.trading
    : (ctx.trading = { village: `${village}`, useless: new Set(), refused: new Map(), spent: new Map(), rerolls: 0, hires: 0 })
  const finished = () => goodBow(ctx) && !wanted(ctx)
  let waiting = 0
  while (!finished()) {
    await ctx.checkpoint()
    await waitForDay(ctx)
    const all = fletchers(ctx).filter((v) => !state.useless.has(v.id))
    const v = all.find((f) => !(Date.now() < state.spent.get(f.id)))
    if (!v) {
      // nobody to trade with yet: make a fletcher
      if (!all.length && state.hires < 8) {
        state.hires++
        if (await hire(ctx, state)) continue
      }
      // sold out: a fletcher restocks at the table twice a day, so wait up to ten minutes
      if (!all.length || (waiting += 1) > 60) {
        if (!villagers(ctx).length) {
          await visit(ctx)
          continue
        }
        giveUpOn(ctx, village, all.length ? 'the fletchers stay sold out' : 'nobody to trade with')
        throw new Error('This village is no use for trading')
      }
      ctx.think('Waiting at the village for the fletcher to restock')
      const f = all[0]
      if (bot.entity.position.distanceTo(f.position) > 16) {
        await tryGoto(ctx, new ctx.goals.GoalNear(f.position.x, f.position.y, f.position.z, 8), { timeout: 30000 })
      }
      await ctx.sleep(10000)
      state.spent.clear()
      continue
    }
    const outcome = await visitFletcher(ctx, v, state)
    if (outcome.result === 'done') {
      waiting = 0
      await pickup(ctx, 6)
      await ctx.sleep(3000) // the fletcher takes a moment to rise in rank
    } else if (outcome.result === 'sticks') {
      await fetchSticks(ctx, outcome.sticks)
      // back to the same villager
      if (bot.entities[v.id]) await tryGoto(ctx, new ctx.goals.GoalNear(v.position.x, v.position.y, v.position.z, 3), { timeout: 120000 })
      else await visit(ctx)
    } else if (outcome.result === 'reroll') {
      if (!await reroll(ctx, v, state)) state.useless.add(v.id)
    } else if (outcome.result === 'useless') {
      state.useless.add(v.id)
    } else {
      state.spent.set(v.id, Date.now() + 60000)
    }
  }
}

// The bow from string, if no fletcher will hand one over.
async function ownBow (ctx) {
  const { bot } = ctx
  for (let i = 0; i < 60 && ctx.count('string') < 3; i++) {
    await ctx.checkpoint()
    const spider = bot.nearestEntity((x) => x.name === 'spider' && !ctx.blacklist.has(x.id) && x.position.distanceTo(bot.entity.position) < 48)
    if (!spider) {
      const { explore } = require('../skills/moving/move')
      ctx.think('Looking for spiders for a bow')
      await explore(ctx)
      continue
    }
    if (!await attack(ctx, spider)) ctx.blacklist.add(spider.id)
    await pickup(ctx, 10)
  }
  if (ctx.count('string') < 3) throw new Error('Not enough string')
  await ensureSticks(ctx, 3)
  await craft(ctx, 'bow')
  await packUpTable(ctx)
}

// The bed put down for the nights at the village comes along when the bot moves on.
async function packUpCamp (ctx) {
  const camp = ctx.memory.get('campBed')
  if (!camp) return
  const at = new Vec3(...camp)
  if (at.distanceTo(ctx.bot.entity.position) < 128) {
    ctx.think('Taking my bed with me')
    await tryGoto(ctx, new ctx.goals.GoalNear(at.x, at.y, at.z, 2), { timeout: 30000 })
    await bed.takeBed(ctx, at)
  }
  ctx.memory.set('campBed', null)
  if (String(ctx.memory.get('spawnBed')) === String(camp)) ctx.memory.set('spawnBed', null)
}

async function archery (ctx) {
  const { toOverworld } = require('./nether')
  await toOverworld(ctx)
  // to be filled up to the brim again (see the goal's done check)
  ctx.memory.set('quiver', false)
  const { ARROWS } = require('.')
  if (!goodBow(ctx) && (ctx.memory.get('badVillages')?.length || 0) >= VILLAGES_BEFORE_OWN_BOW) {
    // no spiders about: then on to the next village after all
    await ownBow(ctx).catch((err) => {
      if (err instanceof ctx.Abort) throw err
      ctx.log.warn(`Own bow: ${err.message}`)
    })
  }
  if (!goodBow(ctx) || ctx.count('arrow') < ARROWS) {
    const village = await visit(ctx)
    try {
      await trade(ctx, village)
    } catch (err) {
      // given up on this village: on to the next, with the bed
      if (ctx.memory.get('badVillages')?.length && /no use for trading/.test(err.message)) await packUpCamp(ctx)
      throw err
    }
  }
  if (goodBow(ctx) && ctx.count('arrow') >= ARROWS) {
    ctx.memory.set('quiver', true)
    await packUpCamp(ctx)
  }
}

module.exports = { archery }
