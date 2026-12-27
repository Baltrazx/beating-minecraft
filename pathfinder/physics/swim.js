// The game's swimming, which prismarine-physics does not have: sprinting with the head under water
// lays the body flat (0.6 high), moves it twice as fast and steers it up and down by where it
// looks. The server works out for itself who is swimming from the sprint flag and the water, so
// all that has to be sent is what mineflayer sends already; what it needs from this side is a body
// that moves the same way.
const { Vec3 } = require('vec3')
const { F } = require('../world/blocks')

const STAND = 1.62 // height of the eyes
const FLAT = 0.4
// The game's flat body is 0.6 high. The library looks for water in the body less 0.4 at either end,
// which leaves nothing of that, and a little more still goes through a gap one block high.
const LOW = 0.81

function installSwimming (bot, blocks) {
  const { physics, entity } = bot
  if (!physics || physics.swims) return
  physics.swims = true

  const flags = (x, y, z) => {
    const block = bot.blockAt(new Vec3(x, y, z), false)
    return block ? blocks().flags(block.stateId) : 0
  }
  // is this height inside water? Water with air above stands an eighth short of its block.
  const wet = (p, height) => {
    const y = p.y + height
    const [x, cell, z] = [Math.floor(p.x), Math.floor(y), Math.floor(p.z)]
    return (flags(x, cell, z) & F.WATER) !== 0 && (y - cell < 8 / 9 || (flags(x, cell + 1, z) & F.WATER) !== 0)
  }
  // is there room here to stand up?
  const room = (p) => {
    for (const dx of [-0.3, 0.3]) {
      for (const dz of [-0.3, 0.3]) {
        for (const dy of [0.8, 1.3, 1.79]) {
          const f = flags(Math.floor(p.x + dx), Math.floor(p.y + dy), Math.floor(p.z + dz))
          if (f & F.SOLID && !(f & F.OPENABLE)) return false
        }
      }
    }
    return true
  }

  const simulate = physics.simulatePlayer
  physics.simulatePlayer = (state, world) => {
    const swimming = state.swimming ?? bot.entity.swimming
    const low = state.low ?? bot.entity.low
    const control = state.control
    // in water, sneak goes down
    if (control.sneak && state.isInWater) state.vel.y -= 0.04
    if (!swimming && !low) return simulate(state, world)
    const { playerHeight, waterInertia, waterGravity } = physics
    const fast = swimming && control.sprint && state.isInWater
    physics.playerHeight = LOW
    if (fast) {
      // towards where it looks, and no sinking
      const look = Math.sin(state.pitch)
      const above = { x: state.pos.x, y: state.pos.y + 0.9, z: state.pos.z }
      if (look <= 0 || control.jump || wet(above, 0)) state.vel.y += (look - state.vel.y) * (look < -0.2 ? 0.085 : 0.06)
      physics.waterInertia = 0.9
      physics.waterGravity = 0
    }
    // sneak slows only what crawls, never what swims
    state.control = { ...control, sneak: !state.isInWater && (control.sneak || low) }
    try {
      return simulate(state, world)
    } finally {
      // (the height is kept at 0.8 of its own, whatever the sideways drag)
      if (fast) state.vel.y *= 0.8 / 0.9
      state.control = control
      Object.assign(physics, { playerHeight, waterInertia, waterGravity })
    }
  }

  // Starts and ends as in the game: sprinting with the eyes and the feet in water, and on for as
  // long as it sprints in water at all. Where it then cannot stand, it stays flat and crawls.
  bot.on('physicsTick', () => {
    const me = bot.entity
    const sprint = bot.controlState.sprint
    const was = me.swimming || me.low
    me.swimming = !bot.vehicle && sprint && me.isInWater && (me.swimming || (wet(me.position, me.eyeHeight ?? STAND) && wet(me.position, 0)))
    // (or because the server has us flat, as its count of the air has shown: breathe.js)
    me.low = !me.swimming && ((!!was && !room(me.position)) || (me.isInWater && Date.now() < (me.flatUntil ?? 0)))
    if (me.swimming || me.low) me.eyeHeight = FLAT
    else if (was) me.eyeHeight = STAND
  })
  bot.on('forcedMove', () => {
    const me = bot.entity
    const was = me.low
    me.low = !room(me.position)
    if (was && !me.low && !me.swimming) me.eyeHeight = STAND // or the eyes stay down for good
  })
  if (entity) entity.swimming = false
}

module.exports = { installSwimming, STAND, FLAT }
