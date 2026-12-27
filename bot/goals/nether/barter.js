const { Vec3 } = require('vec3')
const { tryGoto } = require('../../skills/moving/move')
const { equip, equipArmor, faceAway } = require('../../skills/crafting/inventory')
const { wearsGold, HOSTILE } = require('../../skills/fighting/combat')
const { flatTo } = require('./cells')
const { roamTo, spiralCorner } = require('./roam')
const { biomeCue } = require('./biomes')
const { PEARLS, fetchPearls } = require('./pearls')

// Piglins pay for gold: a grown one takes an ingot, looks at it for six seconds and throws
// something back, now and then two to four ender pearls (10 chances in 469).
const ADMIRE = 6500
const BABY = 17 // index in the entity metadata
const WORTHLESS = /^(gravel|soul_sand|nether_brick|blackstone|leather|string|crying_obsidian|obsidian|quartz|spectral_arrow|iron_nugget|fire_charge|potion|splash_potion|enchanted_book|iron_boots)$/

// what piglins pay that is of no use fills the inventory: thrown away from them
async function dropWares (ctx, piglins) {
  const { bot } = ctx
  if (bot.inventory.emptySlotCount() > 6) return
  const me = bot.entity.position
  const near = piglins[0]?.position
  const away = near ? me.offset((me.x - near.x) * 4, 1, (me.z - near.z) * 4) : me.offset(4, 1, 0)
  await bot.lookAt(away, true)
  const worthless = bot.inventory.items().filter((i) => WORTHLESS.test(i.name))
  if (worthless.length) await faceAway(ctx)
  for (const item of worthless) await bot.tossStack(item)
}

async function barter (ctx, enterNether, needed = PEARLS) {
  const { bot } = ctx
  if (ctx.dimension() === 'overworld') await enterNether()
  const deadline = Date.now() + 40 * 60000
  const given = new Map() // when each piglin got its last ingot
  let target = null // the one we are walking to, and since when
  let seen = Date.now()
  // Brutes guard the bastions and attack whatever they wear: trade with nobody near one.
  const brutes = () => Object.values(bot.entities).filter((e) => e.name === 'piglin_brute')
  const piglins = (range) => Object.values(bot.entities)
    .filter((e) => e.name === 'piglin' && e.metadata?.[BABY] !== true && !ctx.blacklist.has(e.id) &&
      !brutes().some((b) => b.position.distanceTo(e.position) < 24) &&
      e.position.distanceTo(bot.entity.position) < range && Math.abs(e.position.y - bot.entity.position.y) < 12)
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))
  const busy = (e) => e.equipment?.[1]?.name === 'gold_ingot' || Date.now() - (given.get(e.id) || 0) < ADMIRE
  const reach = (e) => bot.entity.position.offset(0, 1.62, 0)
    .distanceTo(e.position.offset(0, Math.max(0, Math.min(1.9, bot.entity.position.y + 1.62 - e.position.y)), 0))
  // nothing is built or dug up around them, and no jumps down among lava
  const careful = { allow1by1towers: false, maxDropDown: 2, allowSprinting: true }
  const usual = Object.fromEntries(Object.keys(careful).map((key) => [key, ctx.movements[key]]))
  Object.assign(ctx.movements, careful)
  // Never hit back at a piglin here: one blow and all of them around turn on us. A hoglin's hit
  // would otherwise count the piglin beside it as the attacker.
  HOSTILE.delete('piglin')
  try {
    while (ctx.count('ender_pearl') + ctx.count('ender_eye') < needed) {
      await ctx.checkpoint()
      if (Date.now() > deadline) throw new Error('Timed out bartering for ender pearls')
      // without gold on the body every piglin attacks
      if (!wearsGold(bot)) await equipArmor(ctx)
      if (!wearsGold(bot)) throw new Error('No gold armour to barter in')
      await fetchPearls(ctx)
      const brute = bot.nearestEntity((e) => e.name === 'piglin_brute' && e.position.distanceTo(bot.entity.position) < 24)
      if (brute) {
        ctx.think('A piglin brute, moving off')
        const me = bot.entity.position
        const away = me.minus(brute.position)
        const length = Math.hypot(away.x, away.z) || 1
        await tryGoto(ctx, new ctx.goals.GoalNearXZ(me.x + away.x / length * 32, me.z + away.z / length * 32, 4), { timeout: 20000, interruptible: false })
        ctx.blacklist.add(`w${brute.position.x >> 5},${brute.position.z >> 5}`)
        target = null
        continue
      }
      if (!ctx.count('gold_ingot')) throw new Error('Out of gold ingots')
      const about = piglins(40)
      await dropWares(ctx, about)
      if (about.length) seen = Date.now()
      const free = about.filter((e) => !busy(e))
      const close = free.find((e) => reach(e) < 3)
      if (close) {
        bot.pathfinder.setGoal(null)
        if (bot.heldItem?.name !== 'gold_ingot') await equip(ctx, 'gold_ingot')
        await bot.lookAt(close.position.offset(0, 1.2, 0), true)
        const before = ctx.count('gold_ingot')
        await bot.activateEntity(close)
        given.set(close.id, Date.now())
        for (let i = 0; i < 10 && ctx.count('gold_ingot') === before; i++) await ctx.sleep(50)
        // refused: busy with a hoglin or angry
        if (ctx.count('gold_ingot') === before) given.set(close.id, Date.now() + 5000)
        else ctx.barters = (ctx.barters || 0) + 1
        target = null
        continue
      }
      ctx.think(`Bartering with piglins (${ctx.count('ender_pearl')}/${needed} pearls)`)
      if (free.length) {
        // towards where they crowd: with company there is somebody else to pay while one looks
        const score = (e) => e.position.distanceTo(bot.entity.position) -
          6 * Math.min(3, about.filter((o) => o !== e && o.position.distanceTo(e.position) < 8).length)
        const best = free.reduce((a, b) => score(b) < score(a) ? b : a)
        if (target?.id !== best.id && (!target || !bot.entities[target.id] || busy(bot.entities[target.id]))) target = { id: best.id, since: Date.now() }
        const goal = bot.entities[target?.id]
        // the clock only runs while we get no closer: a long way round is not out of reach
        if (goal) {
          const left = goal.position.distanceTo(bot.entity.position)
          if (!(left > (target.best ?? Infinity) - 2)) Object.assign(target, { best: left, since: Date.now() })
        }
        if (goal && Date.now() - target.since < 15000) {
          if (bot.pathfinder.goal?.entity !== goal) bot.pathfinder.setGoal(new ctx.goals.GoalFollow(goal, 2), true)
        } else {
          // out of reach for long: across lava or on another level
          if (goal) {
            ctx.blacklist.add(goal.id)
            setTimeout(() => ctx.blacklist.delete(goal.id), 60000)
          }
          bot.pathfinder.setGoal(null)
          target = null
        }
        await ctx.sleep(150)
        continue
      }
      target = null
      // all of them busy: stay, and the wares are thrown to our feet
      if (about.length || Date.now() - seen < 8000) {
        // with only one or two at hand it pays to move over to a crowd
        const within = (e, p, range) => e.position.distanceTo(p) < range
        const here = about.filter((e) => within(e, bot.entity.position, 10)).length
        const crowd = here < 3 && about.find((e) => !within(e, bot.entity.position, 10) &&
          about.filter((o) => within(o, e.position, 8)).length >= here + 2)
        if (!crowd) bot.pathfinder.setGoal(null)
        else if (bot.pathfinder.goal?.entity !== crowd) bot.pathfinder.setGoal(new ctx.goals.GoalFollow(crowd, 3), true)
        await ctx.sleep(200)
        continue
      }
      // nobody here: crimson forests are where they crowd
      ctx.think('Looking for piglins')
      const found = () => piglins(32).length > 0
      const cue = biomeCue(ctx, 'crimson_forest')
      if (cue && flatTo(bot.entity.position, cue) > 24) {
        await roamTo(ctx, cue, found)
        if (!found()) ctx.blacklist.add(`w${cue.x >> 5},${cue.z >> 5}`)
      } else {
        const search = ctx.memory.get('piglinSearch') ||
          { origin: [Math.round(bot.entity.position.x), Math.round(bot.entity.position.z)], leg: 0 }
        const [x, z] = spiralCorner(search.origin, search.leg)
        await roamTo(ctx, new Vec3(x, 0, z), found)
        if (!found()) ctx.memory.set('piglinSearch', { origin: search.origin, leg: search.leg + 1 })
      }
      await ctx.sleep(500)
    }
  } finally {
    bot.pathfinder.setGoal(null)
    HOSTILE.add('piglin')
    Object.assign(ctx.movements, usual)
  }
}

module.exports = { barter }
