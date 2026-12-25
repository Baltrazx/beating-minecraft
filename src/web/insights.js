// Extra numbers for the dashboard: the Nether shopping list and where the bot was stuck longest.
const memory = require('../brain/memory')
const history = require('../brain/history')
const goals = require('../goals')

const BLAZE_RODS = 7

function nether (bot) {
  const count = (name) => bot.inventory.items().reduce((sum, i) => i.name === name ? sum + i.count : sum, 0)
  const fortress = memory.get('fortress')
  const pos = bot.entity.position
  const inside = `${bot.game.dimension}`.includes('nether')
  return {
    inside,
    rods: count('blaze_rod'),
    rodsNeeded: BLAZE_RODS,
    powder: count('blaze_powder'),
    pearls: count('ender_pearl'),
    pearlsNeeded: goals.EYE_PARTS ?? 13,
    eyes: count('ender_eye'),
    found: !!fortress,
    // coordinates of two dimensions cannot be compared
    distance: inside && fortress ? Math.round(Math.hypot(pos.x - fortress[0], pos.z - fortress[2])) : null
  }
}

// stall.js sums the lost time per goal and keeps the single causes beside it
function normalize (summary) {
  const causes = summary?.causes ?? []
  return (summary?.goals ?? []).slice(0, 8).map((g) => {
    // the causes come longest first
    const main = causes.find((c) => c.goal === g.goal)
    return {
      label: history.clean(g.title ?? g.goal),
      detail: main ? history.clean(main.cause) : null,
      seconds: Math.round(g.seconds) || 0,
      stalls: g.stalls || 0,
      failures: g.failures || 0
    }
  })
}

function weakSpots () {
  try {
    return normalize(require('../brain/stall').summary())
  } catch {
    return [] // a broken record must not take the page down
  }
}

module.exports = { nether, weakSpots, normalize }
