// What happens in a blaze fight, for the log: every hit with what did it and how the shield stood,
// and every blaze rod from the kill to where it ended up. A death or a missing rod is only
// understood from that.
const ROD = 'blaze_rod'
const ours = (bot, e) => e.getDroppedItem?.()?.name === ROD

function watchFight (ctx, { postCell, spawner }) {
  const { bot } = ctx
  const rods = new Map() // entity id -> { pos, count }
  const struck = new Map() // blaze id -> when we last hit it
  const tally = { kills: 0, others: 0, dropped: 0, picked: 0, merged: 0, burned: 0, lava: 0, fell: 0, gone: 0, blocked: 0, hit: 0 }
  const at = (p) => `${p.floored()}${spawner() ? ` (${Math.hypot(p.x - spawner().x - 0.5, p.z - spawner().z - 0.5).toFixed(1)} from the spawner)` : ''}`
  const say = (text) => ctx.log.add('info', `${text} [${((Date.now() % 1000000) / 1000).toFixed(1)}]`)

  // ---- damage and the shield ----
  let health = bot.health
  let by = null // who did the hit that is being reported
  const shieldNow = (from) => {
    const hand = bot.entity.metadata?.[8] || 0
    const held = bot.shieldUp ? `up for ${Date.now() - (ctx.shieldSince || 0)}ms` : 'down'
    let off = ''
    if (from) {
      const d = from.position.minus(bot.entity.position)
      let angle = Math.atan2(-d.x, -d.z) - bot.entity.yaw
      angle = Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle)))
      off = `, shooter ${Math.round(angle * 180 / Math.PI)} degrees off the view at ${d.norm().toFixed(1)}`
    }
    return `shield ${held} (server: ${hand & 1 && hand & 2 ? 'up' : hand & 1 ? 'other hand in use' : 'down'})${off}`
  }
  const damaged = (packet) => {
    // ids come one higher, nought stands for none
    if (packet.entityId !== bot.entity.id) {
      if (packet.sourceCauseId - 1 === bot.entity.id) struck.set(packet.entityId, Date.now())
      return
    }
    by = { direct: bot.entities[packet.sourceDirectId - 1], cause: bot.entities[packet.sourceCauseId - 1] }
  }
  const kind = () => {
    if (by?.direct) return by.direct.name === 'blaze' ? 'blaze (touch)' : by.direct.name
    const feet = bot.entity.position.floored()
    if ([0, 1].some((dy) => /fire/.test(bot.blockAt(feet.offset(0, dy, 0))?.name))) return 'standing in fire'
    return bot.entity.metadata?.[0] & 1 ? 'burning' : 'a fall or other'
  }
  const hurt = () => {
    const lost = health - bot.health
    health = bot.health
    if (lost <= 0) return
    const what = kind()
    if (what === 'small_fireball') tally.hit++
    const me = bot.entity.position
    const post = postCell() && Math.hypot(me.x - postCell().x - 0.5, me.z - postCell().z - 0.5) < 1 ? 'at the post' : 'out'
    say(`Hurt by ${what}: -${lost.toFixed(1)} to ${health.toFixed(1)}, food ${bot.food}, ${post}, ${me.floored()}` +
      (what === 'small_fireball' ? `, ${shieldNow(by?.cause)}` : ''))
    by = null
  }
  const blocked = () => {
    tally.blocked++
    say(`Blocked, ${shieldNow()}`)
  }
  // the packet counts sounds from one less than the game's data does, so mineflayer names it wrong
  const shieldSound = bot.registry.soundsByName?.['item.shield.block']?.id - 1
  const sound = (packet) => { if (packet.sound?.soundId === shieldSound) blocked() }

  // ---- rods ----
  const died = (e) => {
    if (e.name !== 'blaze') return
    const mine = Date.now() - (struck.get(e.id) || 0) < 5000
    tally[mine ? 'kills' : 'others']++
    say(`Blaze killed${mine ? '' : ' (not by our blow: no rod)'} at ${at(e.position)}, ${(e.position.y - bot.entity.position.y).toFixed(1)} above us`)
  }
  const seen = (e) => {
    if (!ours(bot, e)) return
    const rod = rods.get(e.id)
    const count = e.getDroppedItem()?.count || 1
    if (!rod) {
      tally.dropped += count
      say(`Rod dropped at ${at(e.position)}`)
    }
    rods.set(e.id, { pos: e.position.clone(), count })
  }
  const collected = (collector, e) => {
    const rod = rods.get(e.id)
    if (!rod) return
    if (collector.id === bot.entity.id) {
      tally.picked += rod.count
      say('Rod picked up')
    } else tally.gone += rod.count
    rods.delete(e.id)
  }
  const gone = (e) => {
    const rod = rods.get(e.id)
    if (!rod) return
    rods.delete(e.id)
    const p = e.position || rod.pos
    const around = [0, -1].map((dy) => bot.blockAt(p.offset(0, dy, 0))?.name)
    // two stacks that touch become one
    const other = [...rods.keys()].some((id) => bot.entities[id]?.position.distanceTo(p) < 1.5)
    const how = other ? 'merged' : around.includes('lava') ? 'lava' : around.some((n) => /fire/.test(n)) ? 'burned' : p.y < bot.entity.position.y - 4 ? 'fell' : 'gone'
    tally[how] += rod.count
    if (how !== 'merged') say(`Rod lost (${how}) at ${at(p)}`)
  }
  const moved = (e) => { if (rods.has(e.id)) rods.get(e.id).pos = e.position.clone() }

  const listeners = { health: hurt, entityDead: died, itemDrop: seen, playerCollect: collected, entityGone: gone, entityMoved: moved }
  for (const [name, on] of Object.entries(listeners)) bot.on(name, on)
  bot._client.on('damage_event', damaged)
  bot._client.on('sound_effect', sound)
  bot._client.on('entity_sound_effect', sound)
  return () => {
    for (const [name, on] of Object.entries(listeners)) bot.removeListener(name, on)
    bot._client.removeListener('damage_event', damaged)
    bot._client.removeListener('sound_effect', sound)
    bot._client.removeListener('entity_sound_effect', sound)
    const left = [...rods].map(([id, rod]) => `${at(bot.entities[id]?.position || rod.pos)}${ctx.blacklist.has(id) ? ' given up on' : ''}`)
    ctx.log.add('info', `Rod balance: ${tally.kills} blazes killed by us, ${tally.others} otherwise, ${tally.dropped} rods dropped, ${tally.picked} picked up, ` +
      `lost: ${tally.burned} burned, ${tally.lava} in lava, ${tally.fell} fallen, ${tally.gone} gone unexplained, ${left.length} left lying${left.length ? ` ${left.join(', ')}` : ''}`)
    ctx.log.add('info', `Fireballs: ${tally.hit} hit, ${tally.blocked} blocked`)
  }
}

module.exports = { watchFight }
