// For devices without a window: click the block with each ingredient, then with the tool if there is
// one, and pick up what comes out. Which types work like this is said nowhere in the data, and a
// click in the world can also place the thing that is held. So it is only used for those it was tried with:
//   registerMaker('farmersdelight:cutting', byHand)
const { CannotMake } = require('./make')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function byHand (bot, { recipe, rounds, items, count, block, timeout, have }) {
  const wanted = recipe.result.item
  const before = have()[wanted] ?? 0
  const made = () => (have()[wanted] ?? 0) - before
  const hold = (id) => bot.equip(id, 'hand')
  const fail = (reason, message) => { throw new CannotMake(message, reason) }
  let tool = null
  if (recipe.tool) {
    tool = recipe.tool.find((id) => have()[id])
    if (!tool) fail('missing', `${recipe.id} needs a tool: ${recipe.tool.slice(0, 3).map((id) => bot.registry.items[id]?.displayName).join(' or ')}`)
  }
  const started = Date.now()
  const wait = timeout ?? (recipe.time ?? 40) * 50 * 1.5 + 5000
  const lies = {} // some take the whole stack at once
  const put = async (round) => {
    for (const id of items) {
      if (lies[id] > 0) { lies[id]--; continue }
      const had = have()[id] ?? 0
      await hold(id)
      await bot.activateBlock(block)
      await until(() => (have()[id] ?? 0) < had, 1500)
      if ((have()[id] ?? 0) >= had) fail('busy', `${block.name} did not take ${bot.registry.items[id].displayName}: something may be on it already`)
      // it went into the world instead
      const now = bot.blockAt(block.position)
      if (now?.type !== block.type) fail('stuck', `${block.name} is ${now?.name} now`)
      lies[id] = had - (have()[id] ?? 0) - 1
    }
    if (tool !== null) {
      await hold(tool)
      await bot.activateBlock(block)
    }
    const goal = Math.min(count, (round + 1) * recipe.result.count)
    const end = Date.now() + wait
    while (made() < goal && Date.now() < end) {
      const near = Object.values(bot.entities).filter((e) => e.name === 'item' && e.position.distanceTo(block.position) < 5)
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0]
      if (near && bot.pathfinder) await fetch(bot, near)
      await sleep(150)
    }
    if (made() < goal) fail('stuck', `${block.name} gave ${made()} of ${goal} ${recipe.result.item === wanted ? bot.registry.items[wanted].displayName : ''} within ${Math.round(wait / 1000)} s${bot.pathfinder ? '' : '; it may lie beside it, without bot.pathfinder it is not fetched'}`)
  }
  try {
    for (let round = 0; round < rounds; round++) await put(round)
  } finally {
    // an empty hand takes back what still lies there
    if (Object.values(lies).some((n) => n > 0)) {
      await bot.unequip('hand')
      await bot.activateBlock(block)
      await sleep(300)
    }
  }
  return { item: bot.registry.items[wanted].name, count: made(), recipe: recipe.id, block: block.name, ms: Date.now() - started, slots: null }
}

async function until (done, ms) { for (const end = Date.now() + ms; !done() && Date.now() < end;) await sleep(50) }

async function fetch (bot, entity) {
  const { GoalNear } = require('../../pathfinder').goals
  const { x, y, z } = entity.position
  await Promise.race([bot.pathfinder.goto(new GoalNear(x, y, z, 1)).catch(() => {}), sleep(4000)])
  bot.pathfinder.stop()
}

module.exports = { byHand }
