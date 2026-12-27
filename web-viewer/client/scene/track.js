// Smooth motion from reports that arrive unevenly: values are kept with the time the bot was at
// them, and drawn a moment late, so there is always a next one to head for.
const MIN_DELAY = 150 // ms
const MAX_DELAY = 600

const between = (v, low, high) => Math.max(low, Math.min(high, v))

// The moment of the bot's time (physics ticks) to draw. The ticks do not keep pace with the clock
// on the wall: a busy bot drops some (several in a hundred) and delivers others in bunches after a
// pause of up to half a second. So the moment runs on by itself, a little faster or slower to stay
// `delay` behind the newest report, and the delay grows while reports come unevenly.
class Clock {
  constructor () {
    this.reset()
  }

  reset () {
    this.latest = null // bot time of the newest report
    this.arrived = 0
    this.gap = 100 // the longest recent pause between reports, slowly forgotten
    this.delay = MIN_DELAY
    this.rate = 1
    this.at = null
    this.frame = 0
  }

  sync (tick) {
    const time = tick * 50
    const now = performance.now()
    // a new bot, or a real break
    if (this.latest !== null && (time < this.latest || time - this.latest > 3000)) this.reset()
    if (this.latest !== null) {
      const gap = Math.min(MAX_DELAY, now - this.arrived)
      this.gap = Math.max(gap, 100 + (this.gap - 100) * Math.exp(-(now - this.arrived) / 10000))
    }
    this.latest = time
    this.arrived = now
  }

  // the moment to draw now; never runs backwards
  now () {
    if (this.latest === null) return 0
    const now = performance.now()
    const passed = now - this.frame
    this.frame = now
    const wanted = between(this.gap + 50, MIN_DELAY, MAX_DELAY)
    this.delay += between(wanted - this.delay, -passed * 0.02, passed * 0.2)
    // nothing to go on from, or far behind (a hidden tab): start again just behind the newest
    if (this.at === null || this.latest - this.at > 1500) {
      this.at = this.latest - this.delay
      return this.at
    }
    const rate = 1 + between((this.latest - this.at - this.delay) / 600, -0.3, 0.5)
    this.rate += (rate - this.rate) * Math.min(1, passed / 150)
    this.at = Math.min(this.latest, this.at + Math.min(passed, 500) * this.rate)
    return this.at
  }
}

const turn = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from))

// values: numbers, the first three a position, the rest angles
class Track {
  constructor () {
    this.samples = []
    this.value = null
  }

  push (time, values) {
    const last = this.samples[this.samples.length - 1]
    if (last) {
      if (time <= last.time) this.samples.length = 0
      // after standing still: set off from where it stood, not spread over the whole pause
      else if (time - last.time > 200) this.samples.push({ time: time - 50, values: last.values })
    }
    this.samples.push({ time, values })
    if (this.samples.length > 60) this.samples.splice(0, this.samples.length - 60)
  }

  at (time) {
    const s = this.samples
    if (!s.length) return null
    while (s.length > 1 && s[1].time <= time) s.shift()
    const [a, b] = s
    this.value ||= a.values.slice()
    const t = b ? Math.max(0, Math.min(1, (time - a.time) / (b.time - a.time))) : 0
    // a teleport is not a movement
    const jump = !b || Math.hypot(b.values[0] - a.values[0], b.values[1] - a.values[1], b.values[2] - a.values[2]) > 8
    for (let i = 0; i < a.values.length; i++) {
      this.value[i] = jump ? a.values[i] : i < 3 ? a.values[i] + (b.values[i] - a.values[i]) * t : a.values[i] + turn(a.values[i], b.values[i]) * t
    }
    return this.value
  }
}

module.exports = { Clock, Track, turn }
