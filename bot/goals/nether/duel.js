// Sword and shield against whoever is within reach.
const { atThroat } = require('../../skills/fighting/combat')
const { weapon } = require('../../skills/crafting/inventory')

// Sending it again while the shield is already up changes nothing. bot.shieldUp is what combat.js
// goes by: left out of step, it takes the shield for down and leaves it up.
function shield (ctx, up) {
  const { bot } = ctx
  if (up && bot.inventory.slots[45]?.name === 'shield') {
    if (!bot.shieldUp) ctx.shieldSince = Date.now() // it takes a quarter second to block
    bot.activateItem(true)
    bot.shieldUp = true
  } else if (!up) {
    bot.deactivateItem()
    bot.shieldUp = false
  }
}

const angry = (e) => e.metadata?.[17] === true || e.metadata?.[18] === true

// Strike whatever enderman is within reach, returns where it fell.
async function strike (ctx, state) {
  const { bot } = ctx
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const reach = (e) => eye.distanceTo(e.position.offset(0, Math.max(0, Math.min(2.0, eye.y - e.position.y)), 0))
  const close = bot.nearestEntity((e) => e.name === 'enderman' && reach(e) < 3.2)
  if (!close) {
    if (state.up) shield(ctx, state.up = false)
    return false
  }
  const sword = weapon(ctx)
  if (sword && bot.heldItem?.name !== sword.name) await bot.equip(sword, 'hand')
  // at the legs, not the eyes
  await bot.lookAt(close.position.offset(0, 0.7, 0), true)
  // the sword needs to recover for a full blow
  if (Date.now() - state.lastHit > 650) {
    shield(ctx, false)
    bot.attack(close)
    state.lastHit = Date.now()
  } else if (angry(close)) {
    // the shield takes their blows whole: up between two swings
    shield(ctx, state.up = true)
  }
  return true
}

// One angry enderman is a short fight if nothing gets in between: no eating and no change of
// hands, or the sword never recovers for a full blow.
async function duel (ctx, foe, state) {
  const { bot } = ctx
  bot.pathfinder.setGoal(null)
  const sword = weapon(ctx)
  if (sword && bot.heldItem?.name !== sword.name) await bot.equip(sword, 'hand')
  while (bot.entities[foe.id] && (bot.health > 6 || atThroat(bot)) && foe.position.distanceTo(bot.entity.position) < 6) {
    if (ctx.aborted) throw new ctx.Abort(ctx.aborted)
    // between swings, or while it has teleported off, the shield faces it
    if (!await strike(ctx, state)) {
      await bot.lookAt(foe.position.offset(0, 0.7, 0), true)
      shield(ctx, state.up = true)
    }
    await ctx.sleep(50)
  }
  shield(ctx, state.up = false)
}

module.exports = { shield, angry, strike, duel }
