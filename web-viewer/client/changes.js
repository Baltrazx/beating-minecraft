// Tells every part of the page that the server has other pictures now, once the 3D view has them.
const listeners = new Set()

module.exports = {
  // f(stamp); returns a function to stop listening
  onChange (f) {
    listeners.add(f)
    return () => listeners.delete(f)
  },
  fire (stamp) {
    for (const f of [...listeners]) {
      try { f(stamp) } catch (err) { console.error(err) }
    }
  }
}
