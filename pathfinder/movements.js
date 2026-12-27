// What the walker may do. Skills change these switches on ctx.movements.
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
    // What to keep away from, as functions that return a zone, a list of them, or null (the search
    // runs in another thread and gets them as data). The types of zones are in zoneCost, search.js.
    this.areas = []
  }

  zones () {
    return this.areas.flatMap((area) => area() ?? [])
  }
}

module.exports = { Movements }
