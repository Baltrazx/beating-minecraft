// prismarine-entity throws for an item that has just appeared and whose details are still on their
// way ("reading 'present'"), which broke off a whole blaze fight. Not known yet is null.
function patientDrops (bot) {
  const proto = Object.getPrototypeOf(bot.entity)
  if (proto.patientDrops || !proto.getDroppedItem) return
  const original = proto.getDroppedItem
  proto.getDroppedItem = function () {
    try {
      return original.call(this)
    } catch {
      return null
    }
  }
  proto.patientDrops = true
}

module.exports = { patientDrops }
