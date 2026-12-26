// Scaffolding as the game treats it, which mineflayer's physics does not: its frame is nothing to
// whoever stands in or beside it, its top carries whoever is above and not sneaking, holding jump
// climbs and sneaking sinks. Wraps bot.physics.simulatePlayer, so the walker's simulations see the
// same.
const TOP = [[0, 0.875, 0, 1, 1, 1]]
const PLATE = [[0, 0, 0, 1, 0.125, 1]] // the bottom of a piece that hangs out over nothing
const CLIMB = (0.2 - 0.08) * 0.98 // as the physics leaves it after climbing against a ladder

function shapesFor (block, feet, sneaking) {
  const y = block.position.y
  if (!sneaking && feet >= y + 1 - 1e-5) return TOP
  const { bottom, distance } = block.getProperties()
  return bottom && Number(distance) > 0 && feet >= y - 1e-5 ? PLATE : []
}

function patch (bot) {
  const physics = bot.physics
  if (physics.scaffolding) return
  physics.scaffolding = true
  const id = bot.registry.blocksByName.scaffolding?.id
  if (id === undefined) return
  const simulate = physics.simulatePlayer
  physics.simulatePlayer = (state, world) => {
    const control = state.control
    const sneaking = control.sneak
    const at = () => world.getBlock(state.pos)?.type === id
    const seen = {
      getBlock: (pos) => {
        const block = world.getBlock(pos)
        if (block?.type !== id) return block
        const view = Object.create(block)
        view.shapes = shapesFor(block, state.pos.y, sneaking)
        return view
      }
    }
    // in it, sneaking means down, not holding on as on a ladder
    if (sneaking && at()) state.control = Object.assign({}, control, { sneak: false })
    simulate(state, seen)
    state.control = control
    if (control.jump && !sneaking && state.vel.y < CLIMB && at()) state.vel.y = CLIMB
    return state
  }
}

module.exports = { patch, shapesFor }
