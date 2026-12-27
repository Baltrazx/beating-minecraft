// Block placement with patience: not too fast after one another, and not before there is room.
const PAUSE = 350 // ms between two placements

function patientPlacing (bot) {
  if (bot.patientPlacing) return
  bot.patientPlacing = true
  const nextTick = () => new Promise((resolve) => bot.once('physicsTick', resolve))
  const place = bot.placeBlock.bind(bot)
  let last = 0

  bot.placeBlock = async (reference, face) => {
    const target = reference.position.plus(face)
    const item = bot.heldItem // what the caller wants placed
    while (Date.now() - last < PAUSE) await nextTick()
    const me = bot.entity.position.floored()
    // Building under its own feet: the server refuses a block while the bot is still inside the
    // cell, so wait for the top of the jump.
    if (face.y === 1 && me.x === target.x && me.z === target.z && me.y <= target.y) {
      await bot.lookAt(reference.position.offset(0.5, 1, 0.5), true)
      for (let tick = 0; tick < 30 && bot.entity.position.y < target.y + 1; tick++) {
        if (bot.entity.onGround) bot.setControlState('jump', true)
        await nextTick()
      }
    }
    // while waiting, a tool may have been taken out to dig
    if (item && bot.heldItem?.type !== item.type) {
      if (bot.pathfinder.isMining()) throw new Error('Placing cancelled, digging right now')
      if (!bot.inventory.items().some((i) => i.type === item.type)) throw new Error(`${item.name} is used up`)
      await bot.equip(item.type, 'hand')
    }
    last = Date.now()
    await place(reference, face)
  }
}

module.exports = { patientPlacing }
