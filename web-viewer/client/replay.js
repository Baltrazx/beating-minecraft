// Plays a recording of the server (server/replay.js) in a view of its own.
const TAIL = 1500 // ms after the death, to see the fall

// base64 -> ArrayBuffer
const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer

class Replay {
  // view: a new View; onState: the hearts and hotbar of the moment
  // moves: where the numbers of its blocks are in the pictures of today, see worker.js
  constructor (view, data, onState, moves) {
    this.view = view
    this.data = data
    this.onState = onState
    this.start = data.base.tick.n * 50
    let time = this.start
    // reports between two ticks belong to the earlier one
    this.frames = data.frames.map((m) => {
      if (m.t === 'k') time = m.n * 50
      return { time, m }
    })
    this.end = time // of the death
    this.duration = this.end - this.start + TAIL
    this.at = 0 // ms into the recording
    this.speed = 1
    this.playing = true
    this.applied = 0 // frames that have taken effect on the blocks
    this.shown = 0 // frames handed to the view
    this.stale = true

    view.clock = { sync () {}, reset () {}, now: () => this.start + this.at }
    view.open(moves)
    view.message({ t: 'world', dimension: data.dimension, generation: 1 })
    for (const column of data.columns) view.world.feed(bytes(column))
    for (const signs of data.signs ?? []) view.world.feed(signs)
    // the columns are as they were at the death: take back what changed on the way there
    for (let i = this.frames.length - 1; i >= 0; i--) this.undo(this.frames[i].m)
  }

  apply (m) {
    if (m.t === 'b') this.view.world.feed({ t: 'b', l: m.l })
    else if (m.t === 'lid') this.view.world.feed(m)
  }

  undo (m) {
    if (m.t === 'lid') return this.view.world.feed({ ...m, open: !m.open })
    if (m.t !== 'b') return
    // the last change first
    const l = []
    for (let i = m.was.length - 4; i >= 0; i -= 4) l.push(...m.was.slice(i, i + 4))
    this.view.world.feed({ t: 'b', l })
  }

  // seconds left until the death
  get left () {
    return Math.max(0, (this.end - this.start - this.at) / 1000)
  }

  seek (at) {
    const next = Math.max(0, Math.min(this.duration, at))
    if (next < this.at) this.stale = true
    this.at = next
  }

  toggle () {
    if (!this.playing && this.at >= this.duration) this.seek(0)
    this.playing = !this.playing
  }

  // everything moving is put together again from the start of the recording
  rewind () {
    const { view } = this
    view.forget()
    view.self.revive()
    view.known = false
    const { tick, entities, state, cracks } = this.data.base
    view.message({ ...tick, t: 'k', reset: true, s: 0, a: entities.map((e) => e.info), e: entities.map((e) => e.move), g: [] })
    for (const crack of cracks) view.message(crack)
    if (state) this.state(state)
    this.shown = 0
    this.stale = false
  }

  state (state) {
    this.view.setState(state)
    this.onState(state)
  }

  // every picture, before the view's own update
  step (dt) {
    if (this.playing) {
      this.at = Math.min(this.duration, this.at + dt * 1000 * this.speed)
      if (this.at >= this.duration) this.playing = false
    }
    if (this.stale) this.rewind()
    const now = this.start + this.at
    // blocks, forward and back
    while (this.applied < this.frames.length && this.frames[this.applied].time <= now) this.apply(this.frames[this.applied++].m)
    while (this.applied > 0 && this.frames[this.applied - 1].time > now) this.undo(this.frames[--this.applied].m)
    // movement a little ahead, so there is something to head for
    while (this.shown < this.frames.length) {
      const { time, m } = this.frames[this.shown]
      const moving = m.t === 'k'
      if (time > now + (moving ? 200 : 0)) break
      this.shown++
      if (m.t === 'state') this.state(m.state)
      else if (m.t !== 'b' && m.t !== 'lid') {
        // effects of long ago are not played on a jump
        if (moving || now - time < 500 || m.t === 'crack' || m.t === 'dead') this.view.message(m)
      }
    }
  }
}

module.exports = { Replay }
