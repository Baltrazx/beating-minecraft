// A ghast's fireball is hit back. That is all that is done about ghasts: the walk and the bridge
// under way go on as ever.
//
// The server says only every half second where a ball is, and mineflayer scales its speed down to
// nothing, so it is taken from the packets and worked out on from there, the way the server flies
// it. It goes back the way we look, and we look at the ghast for that one blow only: the view the
// walking goes by is not touched, so nothing is stepped off while turned.
const { Vec3 } = require('vec3')

const ACCELERATION = 0.1 // blocks a tick more each tick, along the way it flies
const DRAG = 0.95
const REACH = 5.5 // the server takes a blow at three blocks, and three more for lag
const TICK = 50 // ms
const EYE = 1.62

// where a ball is `ticks` after it was last heard of, and how fast it goes then
function ahead (ball, ticks) {
  const pos = ball.pos.clone()
  let vel = ball.vel
  for (let i = 0; i < ticks; i++) {
    pos.add(vel)
    const speed = vel.norm()
    if (speed > 0) vel = vel.scaled((speed + ACCELERATION) / speed * DRAG)
  }
  return { pos, vel }
}

// from a point to the nearest of a ball's block-sized body
function reachTo (eye, pos) {
  const dx = Math.max(Math.abs(eye.x - pos.x) - 0.5, 0)
  const dy = Math.max(pos.y - eye.y, eye.y - pos.y - 1, 0)
  const dz = Math.max(Math.abs(eye.z - pos.z) - 0.5, 0)
  return Math.hypot(dx, dy, dz)
}

// yaw and pitch from one point to another, as the server counts them
function angles (from, to) {
  const d = to.minus(from)
  return { yaw: Math.atan2(-d.x, d.z) * 180 / Math.PI, pitch: -Math.atan2(d.y, Math.hypot(d.x, d.z)) * 180 / Math.PI }
}

function watch (bot) {
  const balls = new Map() // id -> { pos, vel, at }
  const vector = (v) => new Vec3(v?.x ?? 0, v?.y ?? 0, v?.z ?? 0)
  const heard = (id, change) => {
    const ball = balls.get(id)
    if (ball) Object.assign(ball, { at: performance.now() }, change)
  }
  const spawned = (p) => {
    const entity = bot.entities[p.entityId]
    if (entity?.name === 'fireball') balls.set(p.entityId, { pos: vector(p), vel: vector(p.velocity), at: performance.now() })
  }
  const velocity = (p) => {
    const ball = balls.get(p.entityId)
    // the place is brought up to the same moment as the speed, a packet with it follows
    if (ball) heard(p.entityId, { pos: ahead(ball, Math.round((performance.now() - ball.at) / TICK)).pos, vel: vector(p.velocity) })
  }
  const moved = (p) => {
    const entity = bot.entities[p.entityId]
    if (entity && balls.has(p.entityId)) heard(p.entityId, { pos: entity.position.clone() })
  }
  const synced = (p) => heard(p.entityId, { pos: vector(p), vel: new Vec3(p.dx, p.dy, p.dz) })
  const gone = (entity) => balls.delete(entity.id)

  const look = ({ yaw, pitch }) => bot._client.write('look', { yaw, pitch, flags: { onGround: bot.entity.onGround, hasHorizontalCollision: false } })
  const strike = (entity, from) => {
    const eye = bot.entity.position.offset(0, EYE, 0)
    const ghast = bot.nearestEntity((e) => e.name === 'ghast')
    // at the ghast, or failing one back where the ball came from
    look(angles(eye, ghast ? ghast.position.offset(0, 2, 0) : eye.minus(from.scaled(16))))
    bot.attack(entity)
    // and as we were: the walk sends its own view only when that changes
    look({ yaw: (Math.PI - bot.entity.yaw) * 180 / Math.PI, pitch: -bot.entity.pitch * 180 / Math.PI })
  }

  const tick = () => {
    if (!bot.entity || !balls.size) return
    const eye = bot.entity.position.offset(0, EYE, 0)
    const now = performance.now()
    for (const [id, ball] of balls) {
      const entity = bot.entities[id]
      if (!entity) { balls.delete(id); continue }
      // one tick on: where it is when the blow arrives
      const { pos, vel } = ahead(ball, Math.round((now - ball.at) / TICK) + 1)
      if (vel.dot(eye.minus(pos)) <= 0) continue // on its way off
      // at this speed it may cross the whole reach between two ticks
      const near = [0, 0.25, 0.5, 0.75, 1].some((t) => reachTo(eye, pos.minus(vel.scaled(t))) <= REACH)
      if (near) strike(entity, vel.unit())
    }
  }

  const packets = { spawn_entity: spawned, entity_velocity: velocity, rel_entity_move: moved, entity_move_look: moved, sync_entity_position: synced }
  for (const [name, on] of Object.entries(packets)) bot._client.on(name, on)
  bot.on('entityGone', gone)
  bot.on('physicsTick', tick)
  return () => {
    for (const [name, on] of Object.entries(packets)) bot._client.removeListener(name, on)
    bot.removeListener('entityGone', gone)
    bot.removeListener('physicsTick', tick)
  }
}

module.exports = { watch, ahead, reachTo, angles, REACH }
