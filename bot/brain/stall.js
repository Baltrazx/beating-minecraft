// Getting nowhere: a watchdog that drops the current task after ten minutes without progress, and a
// record of where the bot loses its time, per goal and cause. The record is about the bot, not one
// world, so it is kept in its own file and survives a world reset.
const fs = require('fs')
const path = require('path')
const { dataDir } = require('../../shared/config')
const log = require('../records/log')
const history = require('../records/history')

const MINUTE = 60000
const LIMIT = 10 * MINUTE
// standing still for a good reason is forgiven, but not for ever
const PATIENCE = 30 * MINUTE
const WAITING = /^(Smelting|Dug in|Sleeping|Waiting at the)/
// walking away from these loses nothing: another goal can be worked on meanwhile
const DEFERRABLE = new Set(['food', 'armor', 'diamonds', 'goldboots'])
// what counts as getting something done when the pile of it grows
const RELEVANT = /_log$|_planks$|^stick$|coal|raw_|_ingot$|diamond|_ore$|pickaxe|sword|_axe$|helmet|chestplate|leggings|boots|bucket|shield|flint|obsidian|blaze|ender|arrow|^bow$|emerald|fletching|cooked_|beef|porkchop|mutton|chicken|bread|apple|wool|_bed$|furnace/
const MAX_ENTRIES = 60

const file = path.join(dataDir, 'weakness.json')
let record = { since: Date.now(), entries: [] }
try { record = { ...record, ...JSON.parse(fs.readFileSync(file, 'utf8')) } } catch {}

function save () {
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    fs.writeFileSync(file, JSON.stringify(record))
  } catch (err) {
    log.warn(`Weaknesses not saved: ${err.code || 'error'}`)
  }
}

// numbers and places would make every failure look like a new one
const normalise = (text) => history.clean(text)
  .replace(/\(?-?\d+(\.\d+)?, -?\d+(\.\d+)?, -?\d+(\.\d+)?\)?/g, 'there')
  .replace(/-?\d+(\.\d+)?/g, 'n')
  .slice(0, 120)

function note (goal, kind, cause, seconds) {
  const text = normalise(cause)
  let entry = record.entries.find((e) => e.goal === goal.id && e.kind === kind && e.cause === text)
  if (!entry) record.entries.push(entry = { goal: goal.id, title: goal.title, kind, cause: text, count: 0, seconds: 0, last: 0 })
  Object.assign(entry, { count: entry.count + 1, seconds: entry.seconds + Math.round(seconds), last: Date.now() })
  // drop what cost the least and is longest ago
  if (record.entries.length > MAX_ENTRIES) {
    const weight = (e) => e.seconds / (1 + (Date.now() - e.last) / (24 * 60 * MINUTE))
    const least = record.entries.filter((e) => e !== entry).reduce((a, b) => weight(b) < weight(a) ? b : a)
    record.entries.splice(record.entries.indexOf(least), 1)
  }
  save()
}

// for the dashboard
function summary () {
  const goals = new Map()
  for (const e of record.entries) {
    const g = goals.get(e.goal) || { goal: e.goal, title: e.title, stalls: 0, failures: 0, seconds: 0 }
    g[e.kind === 'stalled' ? 'stalls' : 'failures'] += e.count
    g.seconds += e.seconds
    goals.set(e.goal, g)
  }
  const list = [...goals.values()].sort((a, b) => b.seconds - a.seconds)
  return {
    since: record.since,
    totalSeconds: list.reduce((n, g) => n + g.seconds, 0),
    stalls: list.reduce((n, g) => n + g.stalls, 0),
    goals: list,
    causes: [...record.entries].sort((a, b) => b.seconds - a.seconds).slice(0, 10).map((e) => ({ ...e }))
  }
}

// --- the watchdog ---

const put = new Map() // goal id -> until when another goal goes first
const stallsInARow = new Map()

const deferred = (id) => Date.now() < (put.get(id) || 0)

function thought () {
  for (let i = log.entries.length - 1; i >= 0; i--) if (log.entries[i].level === 'think') return log.entries[i].text
  return ''
}

// Everything that shows the bot is getting somewhere. Returns true if something did since the last look.
function progressed (ctx, state, now) {
  const { bot } = ctx
  let moved = false
  const p = bot.entity.position
  // ground not covered in the last twenty minutes: pacing to and fro between two places is not new
  const cell = `${bot.game.dimension}:${Math.floor(p.x / 16)},${Math.floor(p.y / 8)},${Math.floor(p.z / 16)}`
  if (!(now - state.cells.get(cell) < 20 * MINUTE)) moved = true
  state.cells.set(cell, now)
  if (state.cells.size > 500) state.cells.delete(state.cells.keys().next().value)

  const counts = {}
  for (const item of bot.inventory.items()) {
    if (RELEVANT.test(item.name) || (/cobble/.test(item.name) && ctx.goalId === 'stone')) counts[item.name] = (counts[item.name] || 0) + item.count
  }
  // worn armour and the shield leave the main inventory without being lost
  for (const item of bot.inventory.slots.slice(5, 9).concat(bot.inventory.slots[45])) {
    if (item) counts[item.name] = (counts[item.name] || 0) + item.count
  }
  if (Object.entries(counts).some(([name, n]) => n > (state.counts[name] || 0))) moved = true
  Object.assign(state.counts, Object.fromEntries(Object.entries(counts).map(([name, n]) => [name, Math.max(n, state.counts[name] || 0)])))

  // things that only show in memory: portal blocks cast, places found, stages reached
  const marks = [ctx.memory.get('life')?.length, ctx.memory.get('castSite')?.cast, !!ctx.memory.get('portalSite'),
    !!ctx.memory.get('fortress'), !!ctx.memory.get('strongholdXZ'), !!ctx.memory.get('endPortal'),
    !!ctx.memory.get('village'), ctx.rerolls].join()
  if (marks !== state.marks) moved = true
  state.marks = marks

  // forget the old pile sizes, so that gathering again what was used up counts
  if (moved) state.counts = counts
  return moved
}

// one look of the watchdog; `now` is a parameter for the tests
function look (ctx, now = Date.now()) {
  const state = ctx.watchdog
  const { bot } = ctx
  if (!state?.goal || ctx.stalled || !bot.entity || !(bot.health > 0)) return
  const gap = now - state.looked
  state.looked = now
  if (progressed(ctx, state, now)) {
    state.since = now
    state.waited = 0
    return
  }
  // the dragon fight is mostly waiting, and there is nowhere else to go
  if (ctx.dimension() === 'end' || ctx.holding) return
  if ((bot.isSleeping || WAITING.test(thought())) && state.waited < PATIENCE) {
    state.waited += gap
    state.since += gap
    return
  }
  if (now - state.since < LIMIT || ctx.emergency || ctx.fighting) return

  ctx.stalled = thought() || 'no idea'
  state.stalledAt = now
  log.think(`I have not got anywhere for ${Math.round(LIMIT / MINUTE)} minutes, so I drop this and try something else`)
  bot.pathfinder.setGoal(null)
  if (bot.targetDigBlock) bot.stopDigging()
  if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
}

function install (ctx) {
  const now = Date.now()
  ctx.watchdog = { goal: null, since: now, looked: now, waited: 0, cells: new Map(), counts: {}, marks: '' }
  const timer = setInterval(() => {
    if (ctx.aborted) return clearInterval(timer)
    try {
      look(ctx)
      // stuck so badly that nothing even notices the order to stop: start the session over
      if (ctx.stalled && Date.now() - ctx.watchdog.stalledAt > 3 * MINUTE) {
        log.warn('Still hanging, reconnecting')
        clearInterval(timer)
        ctx.bot.quit()
      }
    } catch (err) {
      log.warn(`Watchdog: ${err.message}`)
    }
  }, 5000)
  timer.unref()
}

const idle = (ctx) => { if (ctx.watchdog) ctx.watchdog.goal = null }

// the planner starts an attempt at a goal
function begin (ctx, goal) {
  const state = ctx.watchdog
  if (!state) return
  const now = Date.now()
  // retrying the same goal keeps the clock running
  state.goal = goal
  state.attempt = now
  state.looked = now
}

function succeeded (ctx, goal) {
  stallsInARow.delete(goal.id)
  ctx.stalled = null // came too late, the goal got done
  if (ctx.watchdog) ctx.watchdog.since = Date.now()
}

function failed (ctx, goal, err) {
  const started = ctx.watchdog?.attempt
  if (started) note(goal, 'failed', err.message, (Date.now() - started) / 1000 + 2)
}

// The watchdog has ended an attempt: write it down and do something different.
async function handle (ctx, goal) {
  const state = ctx.watchdog
  const cause = ctx.stalled
  note(goal, 'stalled', cause, (Date.now() - state.since) / 1000)
  const times = (stallsInARow.get(goal.id) || 0) + 1
  stallsInARow.set(goal.id, times)
  ctx.stalled = null
  state.since = Date.now()
  ctx.blacklist.clear()
  if (DEFERRABLE.has(goal.id)) {
    put.set(goal.id, Date.now() + 15 * MINUTE)
    log.think(`${goal.title} can wait, I will do something else first`)
  }
  // a portal site where nothing gets cast is the wrong one
  const site = ctx.memory.get('castSite')
  if (goal.id === 'nether' && site && !(site.cast >= 3)) {
    ctx.blacklist.add(`c(${site.base.join(', ')})`)
    ctx.memory.set('castSite', null)
  }
  if (ctx.dimension() === 'end') return
  log.think('Moving somewhere else')
  ctx.memory.set('heading', Math.random() * Math.PI * 2)
  const { explore } = require('../skills/moving/move') // late: the skills build on the brain
  const distance = Math.min(96 * times, 256)
  for (let walked = 0; walked < distance; walked += 64) {
    await ctx.checkpoint()
    await explore(ctx, 64)
  }
  state.since = Date.now()
}

module.exports = { install, look, idle, begin, succeeded, failed, handle, deferred, note, summary }
