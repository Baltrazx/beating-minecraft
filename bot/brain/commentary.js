// The bot talks about what it is doing in the first person: what it still needs, what for, and what
// comes after. Everything is worked out from the inventory and the goal list. It speaks when the
// situation changes, not on every tick.
const log = require('../records/log')
const stats = require('../records/stats')
const containers = require('../records/containers')

// required late: goals depend on skills that depend on the brain
const goalList = () => require('../goals')
const overworld = () => require('../goals/overworld')

// how to announce each stage as what comes next
const NEXT = {
  wood: 'make my first wooden tools',
  stone: 'make stone tools',
  food: 'go hunting for food',
  iron: 'go mining for iron',
  armor: 'forge some armor',
  diamonds: 'go looking for diamonds',
  goldboots: 'make gold boots, so the piglins leave me alone',
  nether: 'build a Nether portal',
  blaze: 'collect blaze rods',
  pearls: 'hunt for ender pearls',
  eyes: 'craft eyes of ender',
  archery: 'trade with a village fletcher for a bow and arrows',
  provisions: 'pack food for the journey',
  stronghold: 'search for the stronghold',
  dragon: 'fight the Ender Dragon'
}

const list = (words) => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
const plural = (n, one, many = `${one}s`) => n === 1 ? one : many

// inventory plus what is sitting in the furnaces
const held = (ctx, names) => ctx.count(names) + containers.list(ctx.bot)
  .flatMap((c) => [c.input, c.output])
  .reduce((n, i) => n + (i && names.includes(i.name) ? i.count : 0), 0)

const IRON = ['iron_ingot', 'raw_iron']

// What the current stage still lacks. `missing` is the number to count down (0 once everything is
// there), `need` is what follows "I need", `ready` describes what is left to do.
const NEEDS = {
  wood (ctx) {
    const { WOOD_PLANKS, isPlank } = overworld()
    const { LOGS } = require('../skills/crafting/craft')
    const missing = Math.max(0, Math.ceil((WOOD_PLANKS - ctx.count(isPlank) - ctx.count(LOGS) * 4) / 4))
    return { missing, need: `${missing} more ${plural(missing, 'log')} for a pickaxe and a sword`, ready: 'I have enough wood, now I can craft my first tools' }
  },
  stone (ctx) {
    const { STONE_COBBLE } = overworld()
    const tools = [['stone_pickaxe', 'a pickaxe'], ['stone_sword', 'a sword'], ['stone_axe', 'an axe'], ['stone_shovel', 'a shovel'], ['furnace', 'a furnace']]
      .filter(([name]) => !ctx.has(name)).map(([, label]) => label)
    // nothing left to build means nothing left to gather
    const missing = tools.length === 5 ? Math.max(0, STONE_COBBLE - ctx.count(['cobblestone', 'cobbled_deepslate'])) : 0
    return { missing, need: `${missing} more cobblestone for ${list(tools)}`, ready: `I have the stone, now I can craft ${list(tools) || 'the rest'}` }
  },
  food (ctx) {
    const { PREY, FOOD_REFILL, foodCount } = overworld()
    const cooked = foodCount(ctx)
    const missing = Math.max(0, FOOD_REFILL - held(ctx, Object.values(PREY)) - cooked)
    return { missing, need: `${missing} more food`, ready: cooked >= FOOD_REFILL ? 'I have enough food now' : 'I have enough meat, it only needs cooking' }
  },
  iron (ctx) {
    const gear = [['iron_pickaxe', 'a pickaxe'], ['iron_sword', 'a sword'], ['shield', 'a shield']]
      .filter(([name]) => !ctx.has(name)).map(([, label]) => label)
    if (ctx.count(['bucket', 'water_bucket', 'lava_bucket']) < 2) gear.push('buckets')
    if (!ctx.has('flint_and_steel')) gear.push('flint and steel')
    const missing = Math.max(0, overworld().ironNeeded(ctx) - held(ctx, IRON))
    const rest = !ctx.has('flint_and_steel') && !ctx.count('flint') ? 'I still need flint from gravel for flint and steel' : gear.length ? `I have the iron, now I can make ${list(gear)}` : 'All that is missing is water in my bucket'
    return { missing, need: `${missing} more iron for ${list(gear)}`, ready: rest }
  },
  armor (ctx) {
    const { ARMOR, SPARE_IRON, hasArmor } = overworld()
    const pieces = Object.keys(ARMOR).filter((p) => !hasArmor(ctx, p))
    const iron = pieces.reduce((n, p) => n + ARMOR[p], SPARE_IRON)
    const missing = pieces.length ? Math.max(0, iron - held(ctx, IRON)) : 0
    const names = list(pieces.map((p) => p.replace('iron_', '')))
    return { missing, need: `${missing} more iron for ${names}`, ready: `I have the iron for my ${names || 'armor'}` }
  },
  diamonds (ctx) {
    const wanted = (ctx.has('diamond_pickaxe') ? 0 : 3) + (ctx.has('diamond_sword') ? 0 : 2)
    const missing = Math.max(0, wanted - ctx.count('diamond'))
    return { missing, need: `${missing} more ${plural(missing, 'diamond')} for my diamond tools`, ready: 'I have the diamonds, now I can craft my tools' }
  },
  goldboots (ctx) {
    const missing = Math.max(0, 4 - held(ctx, ['gold_ingot', 'raw_gold']))
    return { missing, need: `${missing} more gold for boots`, ready: 'I have the gold for my boots' }
  },
  nether (ctx) {
    const tools = []
    if (!ctx.has('flint_and_steel')) tools.push('flint and steel')
    if (!ctx.count(['water_bucket', 'bucket', 'lava_bucket'])) tools.push('a bucket')
    return { missing: tools.length, need: `${list(tools)} for the portal`, ready: 'I have my tools for the portal, now I need lava and water to build it' }
  },
  blaze (ctx) {
    const { EYE_PARTS, powderFor } = goalList()
    const missing = Math.max(0, Math.ceil((EYE_PARTS - powderFor(ctx)) / 2))
    return { missing, need: `${missing} more blaze ${plural(missing, 'rod')} for the eyes of ender`, ready: 'I have enough blaze rods' }
  },
  pearls (ctx) {
    const missing = Math.max(0, goalList().EYE_PARTS - ctx.count(['ender_pearl', 'ender_eye']))
    return { missing, need: `${missing} more ender ${plural(missing, 'pearl')}`, ready: 'I have enough ender pearls' }
  },
  eyes: () => ({ missing: 0, ready: 'I have the ingredients, so I can craft the eyes of ender' }),
  stronghold: () => ({ missing: 0, ready: 'My eyes of ender will show me the way to the stronghold' }),
  archery (ctx) {
    const arrows = Math.max(0, goalList().ARROWS - ctx.count('arrow'))
    const wanted = []
    const bow = require('../skills/crafting/inventory').goodBow(ctx)
    if (!bow) wanted.push('a bow')
    if (arrows) wanted.push(`${arrows} more ${plural(arrows, 'arrow')}`)
    return { missing: arrows + (bow ? 0 : 1), need: `${list(wanted)} from a village fletcher`, ready: 'My bow and arrows are ready' }
  },
  provisions (ctx) {
    const missing = Math.max(0, goalList().PROVISIONS - overworld().foodCount(ctx))
    return { missing, need: `${missing} more cooked food for the way to the stronghold`, ready: 'I have packed enough food' }
  },
  dragon: () => ({ missing: 0, ready: 'There is only the dragon left' })
}

// ---- what the dashboard shows of all this ----
const have = (label, have, want) => ({ label, have: Math.min(have, want), want })
const tool = (ctx, name, label) => have(label, ctx.has(name) ? 1 : 0, 1)

// what the current stage is made of, counted: the same things NEEDS speaks about
const COUNTS = {
  wood (ctx) {
    const { WOOD_PLANKS, isPlank } = overworld()
    const { LOGS } = require('../skills/crafting/craft')
    return [have('Wood, in planks', ctx.count(isPlank) + ctx.count(LOGS) * 4, WOOD_PLANKS), tool(ctx, 'wooden_pickaxe', 'Wooden pickaxe')]
  },
  stone (ctx) {
    const { STONE_COBBLE } = overworld()
    const tools = [['stone_pickaxe', 'Stone pickaxe'], ['stone_sword', 'Stone sword'], ['stone_axe', 'Stone axe'], ['stone_shovel', 'Stone shovel'], ['furnace', 'Furnace']]
    const first = tools.every(([name]) => !ctx.has(name))
    return [...(first ? [have('Cobblestone', ctx.count(['cobblestone', 'cobbled_deepslate']), STONE_COBBLE)] : []), ...tools.map(([name, label]) => tool(ctx, name, label))]
  },
  food (ctx) {
    const { PREY, FOOD_REFILL, foodCount } = overworld()
    return [have('Food', held(ctx, Object.values(PREY)) + foodCount(ctx), FOOD_REFILL)]
  },
  iron (ctx) {
    const iron = overworld().ironNeeded(ctx)
    return [
      ...(iron ? [have('Iron', held(ctx, IRON), iron)] : []),
      tool(ctx, 'iron_pickaxe', 'Iron pickaxe'), tool(ctx, 'iron_sword', 'Iron sword'), tool(ctx, 'shield', 'Shield'),
      have('Buckets', ctx.count(['bucket', 'water_bucket', 'lava_bucket']), 2), tool(ctx, 'flint_and_steel', 'Flint and steel')
    ]
  },
  armor (ctx) {
    const { ARMOR, SPARE_IRON, hasArmor } = overworld()
    const pieces = Object.keys(ARMOR).filter((p) => !hasArmor(ctx, p))
    const iron = pieces.reduce((n, p) => n + ARMOR[p], SPARE_IRON)
    return [...(pieces.length ? [have('Iron', held(ctx, IRON), iron)] : []),
      ...Object.keys(ARMOR).map((p) => have(p.replace('iron_', '').replace(/^./, (c) => c.toUpperCase()), hasArmor(ctx, p) ? 1 : 0, 1))]
  },
  diamonds (ctx) {
    const wanted = (ctx.has('diamond_pickaxe') ? 0 : 3) + (ctx.has('diamond_sword') ? 0 : 2)
    return [...(wanted ? [have('Diamonds', ctx.count('diamond'), wanted)] : []), tool(ctx, 'diamond_pickaxe', 'Diamond pickaxe'), tool(ctx, 'diamond_sword', 'Diamond sword')]
  },
  goldboots: (ctx) => [have('Gold', held(ctx, ['gold_ingot', 'raw_gold']), 4), tool(ctx, 'golden_boots', 'Gold boots')],
  nether: (ctx) => [tool(ctx, 'flint_and_steel', 'Flint and steel'), have('Bucket', ctx.count(['water_bucket', 'bucket', 'lava_bucket']), 1)],
  blaze: (ctx) => [have('Blaze powder, from rods', goalList().powderFor(ctx), goalList().EYE_PARTS)],
  pearls: (ctx) => [have('Ender pearls', ctx.count(['ender_pearl', 'ender_eye']), goalList().EYE_PARTS)],
  eyes: (ctx) => [have('Eyes of ender', ctx.count('ender_eye'), goalList().EYE_PARTS)],
  stronghold: () => [],
  archery: (ctx) => [have('Bow', require('../skills/crafting/inventory').goodBow(ctx) ? 1 : 0, 1), have('Arrows', ctx.count('arrow'), goalList().ARROWS),
    ...(ctx.count('emerald') ? [have('Emeralds', ctx.count('emerald'), Math.ceil(Math.max(0, goalList().ARROWS - ctx.count('arrow')) / 16) + (require('../skills/crafting/inventory').goodBow(ctx) ? 0 : 2))] : [])],
  provisions (ctx) {
    const { PREY, foodCount } = overworld()
    return [have('Food', held(ctx, Object.values(PREY)) + foodCount(ctx), goalList().PROVISIONS)]
  },
  dragon: () => []
}

// why each stage is on the list
const PURPOSE = {
  wood: 'Everything else starts with a wooden pickaxe.',
  stone: 'Stone tools are what it takes to get at iron.',
  food: 'Health only comes back on a full stomach.',
  iron: 'Iron tools and a shield, and a bucket for the lava later.',
  armor: 'So that the next fight hurts less.',
  diamonds: 'Better tools and a better sword for what is still to come.',
  goldboots: 'Piglins leave alone whoever wears gold.',
  nether: 'The eyes of ender need things from the Nether.',
  blaze: 'Blaze powder goes into the eyes of ender.',
  pearls: 'Ender pearls go into the eyes of ender.',
  eyes: 'Eyes of ender lead to the stronghold and open its portal.',
  stronghold: 'The portal to the End is there.',
  archery: 'The crystals that heal the dragon are out of reach of a sword.',
  provisions: 'Down in the stronghold there is nothing to eat.',
  dragon: 'This is what the run is for.'
}

let watched = null // the life whose plan is shown

// for the dashboard: why this stage, what it takes and what follows. Null while there is no plan.
function brief () {
  const ctx = watched
  if (!ctx || ctx.aborted || !ctx.story?.goal || !ctx.bot.entity || !(ctx.bot.health > 0)) return null
  const { goal, skipped, reason, spoken, since } = ctx.story
  if (goal.done(ctx)) return null
  // the newest thing it said it is doing: not the plans spoken here, nor the planner's bookkeeping
  const doing = log.entries.findLast((e) => e.level === 'think' && e.time >= since && !spoken.has(e.text) && !/^(Goal|Done): /.test(e.text))
  return {
    goal: goal.title,
    now: doing ? { text: doing.text, time: doing.time } : null,
    why: reason ?? PURPOSE[goal.id] ?? null,
    needs: COUNTS[goal.id](ctx),
    then: following(ctx, goal, skipped)?.title ?? null
  }
}

// the stage the planner will most likely take after this one
function following (ctx, goal, skipped) {
  return goalList().find((g) => g.id !== goal.id && !g.done(ctx) && !skipped.has(g.id) && !g.defer?.(ctx))
}

function sentence (ctx, goal, skipped) {
  const state = NEEDS[goal.id](ctx)
  const next = following(ctx, goal, skipped)
  const then = next ? NEXT[next.id] : null
  if (state.missing) return `I need ${state.need}${then ? `, then I can ${then}` : ''}.`
  return `${state.ready}${then ? `. After that I ${then.startsWith('go ') ? 'can' : 'will'} ${then}` : ''}.`
}

// what was last said; kept across stages of one life, a new life starts fresh
function fresh (ctx) {
  ctx.story ||= { reason: null, since: 0, spoken: new Set(), id: null, goal: null, skipped: new Set(), initial: 0, said: 0, spokeAt: 0, halfway: false, last: null, lines: new Map(), interrupted: 0, retreats: 0, resumedAt: 0 }
  return ctx.story
}

// never the same line twice within ten minutes
function say (ctx, text) {
  const story = fresh(ctx)
  const now = Date.now()
  if (now - (story.lines.get(text) || 0) < 10 * 60000) return false
  story.lines.set(text, now)
  story.spokeAt = now
  story.spoken.add(text)
  if (story.spoken.size > 50) story.spoken.delete(story.spoken.values().next().value)
  log.think(text)
  return true
}

function deathStory () {
  const death = stats.stats.lastDeaths[0]
  if (!death || Date.now() - death.time > 3 * 60000 || death.world !== stats.stats.world.number) return null
  const how = death.message?.replace(/^\S+ /, 'I ')
  return how ? `${how}. I lost my things` : 'I died and lost my things'
}

// the planner starts on a goal (again)
function stage (ctx, goal, skipped) {
  const story = fresh(ctx)
  watched = ctx
  story.skipped = skipped
  if (story.id === goal.id) return
  const previous = story.id
  const order = goalList().map((g) => g.id)
  const state = NEEDS[goal.id](ctx)
  // a reason of the moment goes before the general one
  const reason = previous && order.indexOf(goal.id) < order.indexOf(previous)
    ? goal.id === 'food' ? `Food is running low (hunger ${ctx.bot.food}/20), and health only comes back on a full stomach.` : 'This was done before and got lost, so it has to be redone.'
    : null
  Object.assign(story, { id: goal.id, goal, initial: state.missing, said: state.missing, halfway: false, reason, since: Date.now() })
  const line = sentence(ctx, goal, skipped)
  let lead = ''
  if (!previous) {
    const died = deathStory()
    lead = died ? `${died}, so next up is ${goal.title.toLowerCase()} again. ` : ''
  } else if (order.indexOf(goal.id) < order.indexOf(previous)) {
    lead = goal.id === 'food' ? 'My food is running low. ' : `Setback: I have to redo ${goal.title.toLowerCase()}. `
  }
  say(ctx, lead + line)
}

// the planner gave up on an attempt and is about to try again
function failed (ctx, err, attempt) {
  const { goal, skipped } = fresh(ctx)
  if (goal) fresh(ctx).reason = `Trying again (attempt ${attempt + 1}): ${err.message}.`
  if (!goal || (attempt !== 2 && attempt % 5 !== 0)) return
  const why = /Goal not reached/.test(err.message) ? '' : ` (${err.message})`
  say(ctx, `That did not work${why}, so I am trying again. ${sentence(ctx, goal, skipped)}`)
}

// progress within a stage, and picking the work up again after trouble
function look (ctx) {
  const story = fresh(ctx)
  const { goal, skipped } = story
  if (!goal || !ctx.bot.entity || !(ctx.bot.health > 0)) return
  const now = Date.now()
  const recent = log.entries.slice(-1)[0]?.text ?? ''

  const retreats = ctx.retreats || 0
  if (ctx.emergency || retreats !== story.retreats) {
    story.retreats = retreats
    story.interrupted = now
  }
  // still hiding, waiting or at the furnace: the newest thought should stay what it is
  if (ctx.emergency || ctx.fighting || /^(Smelting|Dug in|Waiting)|retreating/.test(recent)) return
  if (story.interrupted) {
    if (now - story.interrupted < 8000) return
    story.interrupted = 0
    if (now - story.resumedAt < 2 * 60000 || goal.done(ctx)) return
    story.resumedAt = now
    say(ctx, `That was close. Back to work: ${sentence(ctx, goal, skipped)}`)
    return
  }
  if (goal.done(ctx)) return

  const { missing } = NEEDS[goal.id](ctx)
  if (now - story.spokeAt < 20000) return
  if (missing > story.said + Math.max(2, story.said / 3)) {
    // eaten, used up or dropped
    if (now - story.spokeAt < 2 * 60000) return
    story.said = story.initial = missing
    story.halfway = false
    say(ctx, `I am short again. ${sentence(ctx, goal, skipped)}`)
    return
  }
  if (missing >= story.said) return
  const done = missing === 0
  const last = missing <= Math.max(1, story.initial * 0.2) && story.said > Math.max(1, story.initial * 0.2)
  const half = !story.halfway && missing <= story.initial / 2
  if (!done && !last && !half) return
  story.said = missing
  story.halfway ||= half
  const lead = done ? '' : last ? 'Almost there. ' : 'Good progress. '
  say(ctx, lead + sentence(ctx, goal, skipped))
}

function install (ctx) {
  fresh(ctx)
  const timer = setInterval(() => {
    if (ctx.aborted) return clearInterval(timer)
    try {
      look(ctx)
    } catch (err) {
      log.warn(`Commentary: ${err.message}`)
    }
  }, 2000)
  timer.unref()
}

module.exports = { install, stage, failed, look, sentence, brief, NEEDS }
