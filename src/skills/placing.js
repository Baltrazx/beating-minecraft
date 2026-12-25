// Block placement for the pathfinder: not before there is room, and not undoing its own digging.
const { Vec3 } = require('vec3')

const PAUSE = 350 // ms between two placements
const KEEP_PLACED = 20000 // ms in which a placed block is not dug again
const KEEP_DUG = 10000 // ms in which a dug cell is not filled again

function patientPlacing (bot) {
  if (bot.patientPlacing) return bot.patientPlacing
  const placed = new Map()
  const dug = new Map()
  const recent = (map, position, age) => Date.now() - (map.get(`${position}`) ?? 0) < age

  const nextTick = () => new Promise((resolve) => bot.once('physicsTick', resolve))
  const place = bot.placeBlock.bind(bot)
  let last = 0
  // The pathfinder cannot call a placement back. After a new plan it went through late, into
  // the very cell the new way had just dug free. So note which plan each placement belongs to.
  let plan = 0
  let buildingPlan = 0
  let building = false
  const replanned = () => {
    plan++
    building = false
  }
  bot.on('path_reset', replanned)
  bot.on('goal_updated', replanned)
  bot.on('physicsTick', () => {
    const now = !!bot.pathfinder?.isBuilding()
    if (now && !building) buildingPlan = plan
    building = now
  })

  bot.placeBlock = async (reference, face) => {
    const target = reference.position.plus(face)
    const item = bot.heldItem // what the caller wants placed
    // by the caller: after a new plan the pathfinder no longer says that it is building
    const forPath = new Error().stack.includes('mineflayer-pathfinder')
    const stale = () => forPath && plan !== buildingPlan
    const drop = () => { throw new Error('Placing cancelled, the path was planned anew') }
    while (Date.now() - last < PAUSE) await nextTick()
    if (stale()) drop()
    const me = bot.entity.position.floored()
    // Building under its own feet: the pathfinder places as soon as the jump starts, while
    // the bot is still inside the cell. The server refuses that, so wait for the top.
    if (face.y === 1 && me.x === target.x && me.z === target.z && me.y <= target.y) {
      await bot.lookAt(reference.position.offset(0.5, 1, 0.5), true)
      for (let tick = 0; tick < 30 && bot.entity.position.y < target.y + 1 && !stale(); tick++) {
        if (bot.entity.onGround) bot.setControlState('jump', true)
        await nextTick()
      }
    }
    if (stale()) drop()
    // One plan digging a cell and filling it again walls the bot in. Below the feet or under
    // itself is a floor or a tower, anything else undoes the digging.
    const feet = bot.entity.position.floored()
    if (forPath && recent(dug, target, KEEP_DUG) && target.y >= feet.y && (target.x !== feet.x || target.z !== feet.z)) {
      throw new Error('Placing cancelled, that cell was just dug')
    }
    // while waiting, a tool may have been taken out to dig
    if (item && bot.heldItem?.type !== item.type) {
      if (bot.pathfinder.isMining()) throw new Error('Placing cancelled, digging right now')
      if (!bot.inventory.items().some((i) => i.type === item.type)) throw new Error(`${item.name} is used up`)
      await bot.equip(item.type, 'hand')
    }
    last = Date.now()
    await place(reference, face)
    placed.set(`${target}`, Date.now())
  }
  bot.on('diggingCompleted', (block) => dug.set(`${block.position}`, Date.now()))

  bot.patientPlacing = {
    // tells the pathfinder which moves would undo what was just done
    apply (movements) {
      movements.exclusionAreasBreak.push((block) => recent(placed, block.position, KEEP_PLACED) ? 100 : 0)
      const getNeighbors = movements.getNeighbors.bind(movements)
      movements.getNeighbors = (node) => getNeighbors(node).filter((move) => !move.toPlace.some((p) =>
        !p.jump && recent(dug, new Vec3(p.x + p.dx, p.y + p.dy, p.z + p.dz), KEEP_DUG)))
    }
  }
  return bot.patientPlacing
}

module.exports = { patientPlacing }
