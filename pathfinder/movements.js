// What the walker may do. The properties have the names of mineflayer-pathfinder's Movements, so
// the skills change the same switches whichever pathfinder runs.
class Movements {
  constructor (bot) {
    const registry = bot.registry
    this.bot = bot
    this.canDig = true
    this.digCost = 1.3
    this.placeCost = 4
    this.liquidCost = 3
    this.swim = true // sprint-swimming in deep water (swim.js)
    this.dontCreateFlow = true
    this.allow1by1towers = true
    this.allowSprinting = true
    this.speedBridge = true // bridging without sneaking all the way where a fall is harmless; 'always' also over drops and lava (see speed-bridge.js)
    this.allowParkour = true
    this.maxDropDown = 3 // four blocks already hurt
    this.scafoldingBlocks = []
    this.blocksToAvoid = new Set()
    this.blocksCantBreak = new Set()
    for (const block of registry.blocksArray) if (!block.diggable) this.blocksCantBreak.add(block.id)
    // Functions of a block, as the old pathfinder takes them. The search runs elsewhere and cannot
    // call them: each says what it means through describe(), returning one zone or a list.
    this.exclusionAreasStep = []
    this.exclusionAreasBreak = []
    this.exclusionAreasPlace = []
  }

  zones () {
    const zones = []
    const seen = new Set()
    for (const list of [this.exclusionAreasStep, this.exclusionAreasBreak, this.exclusionAreasPlace]) {
      for (const fn of list) {
        if (seen.has(fn)) continue
        seen.add(fn)
        if (!fn.describe) {
          if (!fn.warned) console.warn('pathfinder: an exclusion area without describe() is ignored')
          fn.warned = true
          continue
        }
        const zone = fn.describe()
        if (Array.isArray(zone)) zones.push(...zone)
        else if (zone) zones.push(zone)
      }
    }
    return zones
  }
}

module.exports = { Movements }
