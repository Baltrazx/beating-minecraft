// The cinematic camera: it changes its shot by itself. A shot only says where the camera would like
// to be; where terrain is in the way it swings round, goes up or comes closer, so that it is never
// inside a block and always has the bot in sight.
const SHOT_SECONDS = 7

// [name, offset from the bot's eyes at a time]
const SHOTS = [
  ['Orbit', (t) => [6 * Math.cos(t / 3), 2.5, 6 * Math.sin(t / 3)]],
  ['Side', () => [0, 0.8, 6]],
  ['Overview', (t) => [10 * Math.cos(t / 12), 14, 10 * Math.sin(t / 12)]],
  ['Low chase', () => [-4, -0.4, 1.5]],
  ['Front', () => [5, 1, -1]]
]

const ROOM = 0.25 // blocks kept free around the camera
const TURNS = [0, 30, -30, 60, -60, 90, -90, 135, -135, 180]
const LIFTS = [0, 25, 55, 85] // degrees added to the elevation
const REACH = [1, 0.7, 0.45, 0.25]
const rad = Math.PI / 180

// solid(x, y, z): is there a block in that cell
function free (solid, p) {
  for (const dx of [-ROOM, ROOM]) {
    for (const dy of [-ROOM, ROOM]) {
      for (const dz of [-ROOM, ROOM]) {
        if (solid(Math.floor(p[0] + dx), Math.floor(p[1] + dy), Math.floor(p[2] + dz))) return false
      }
    }
  }
  return true
}

// how far from the eyes one gets towards p before something is in the way
function sight (solid, eye, p) {
  const d = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]]
  const length = Math.hypot(...d)
  for (let at = 0.2; at < length; at += 0.15) {
    if (solid(Math.floor(eye[0] + d[0] * at / length), Math.floor(eye[1] + d[1] * at / length), Math.floor(eye[2] + d[2] * at / length))) return at
  }
  return Infinity
}

const clear = (solid, eye, p) => free(solid, p) && sight(solid, eye, p) === Infinity

// the wanted offset turned, lifted and shortened
function variant (offset, [turn, lift, reach]) {
  const flat = Math.hypot(offset[0], offset[2])
  const length = Math.hypot(flat, offset[1]) * reach
  const azimuth = Math.atan2(offset[2], offset[0]) + turn * rad
  const elevation = Math.max(-80 * rad, Math.min(85 * rad, Math.atan2(offset[1], flat) + lift * rad))
  return [length * Math.cos(elevation) * Math.cos(azimuth), length * Math.sin(elevation), length * Math.cos(elevation) * Math.sin(azimuth)]
}

// the closest to the wish first
const VARIANTS = TURNS.flatMap((turn) => LIFTS.flatMap((lift) => REACH.map((reach) => [turn, lift, reach])))
  .sort((a, b) => cost(a) - cost(b))
function cost ([turn, lift, reach]) {
  return Math.abs(turn) / 45 + lift / 40 + (1 - reach) * 3
}

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]

class Cinematic {
  constructor () {
    this.reset()
  }

  reset () {
    this.shot = -1
    this.offset = null // where the camera is, seen from the eyes
    this.chosen = VARIANTS[0]
    this.since = 0
  }

  // eye: [x, y, z] of the bot, seconds: the clock of the shots, dt: since the last picture.
  // -> { position, name, close }: close means there was no room at all to look from outside
  frame (solid, eye, seconds, dt) {
    const shot = Math.floor(seconds / SHOT_SECONDS) % SHOTS.length
    const [name, at] = SHOTS[shot]
    const wish = at(seconds)
    const cut = shot !== this.shot
    if (cut) {
      this.shot = shot
      this.chosen = VARIANTS[0]
      this.offset = null
      this.since = seconds
    }
    const fits = (v) => clear(solid, eye, add(eye, variant(wish, v)))
    // stay with a way out that works; look for a better one only now and then, not to sway
    if (!fits(this.chosen) || (this.chosen !== VARIANTS[0] && seconds - this.since > 1.5)) {
      const next = VARIANTS.find(fits)
      this.chosen = next ?? VARIANTS[0]
      this.since = seconds
    }
    let target = variant(wish, this.chosen)
    if (!fits(this.chosen)) target = tight(solid, eye, wish)
    // glide, unless the way there leads through something: then cut
    let offset = target
    if (this.offset) {
      const ease = 1 - Math.exp(-dt * 5)
      const between = this.offset.map((v, i) => v + (target[i] - v) * ease)
      // (nor through the bot, on the way from one side of it to the other)
      if (clear(solid, eye, add(eye, between)) && Math.hypot(...between) >= Math.min(1, Math.hypot(...target))) offset = between
    }
    this.offset = offset
    const close = Math.hypot(...offset) < 0.8
    return { position: add(eye, offset), name, close }
  }
}

// a shaft or a tunnel: along whichever axis there is most room, a little below the eyes
const ALONG = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]
function tight (solid, eye, wish) {
  let best = [0, 0, 0]
  let score = 0
  const length = Math.hypot(...wish)
  for (const axis of ALONG) {
    const low = axis[1] ? 0 : -0.3
    for (let reach = Math.min(length, 6); reach > 0.4; reach -= 0.2) {
      const offset = [axis[0] * reach, axis[1] * reach + low, axis[2] * reach]
      if (!clear(solid, eye, add(eye, offset))) continue
      // the wished for side counts a little, looking straight up or down is the last resort
      const value = reach * (axis[1] ? 0.5 : 1) + 0.2 * (axis[0] * wish[0] + axis[2] * wish[2]) / length
      if (value > score) { best = offset; score = value }
      break
    }
  }
  return best
}

module.exports = { Cinematic, SHOTS, SHOT_SECONDS, free, sight }
