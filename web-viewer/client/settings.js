// What the viewer can be told to do, kept in this browser. ?name=value in the address wins, which
// is handy for measuring: cull, greedy, frustum, occlusion, cutaway, fullbright, overlays, distance, scale.
const DEFAULTS = {
  distance: 6, // chunks
  fullbright: false,
  cutaway: true,
  overlays: false,
  stats: false, // figures about the picture
  follow: true, // the free camera moves along with the bot
  scale: 0, // resolution, 0 adapts to the frame rate
  cull: true, // leave hidden faces out
  greedy: true, // merge equal faces
  frustum: true, // only sections in view
  occlusion: true // only sections that can be seen into
}
const SAVED = ['distance', 'fullbright', 'cutaway', 'overlays', 'stats', 'follow']

const query = new URLSearchParams(window.location.search)
const settings = { ...DEFAULTS }
for (const name of Object.keys(DEFAULTS)) {
  let value = SAVED.includes(name) ? window.localStorage.getItem(`viewer.${name}`) : null
  if (query.has(name)) value = query.get(name)
  if (value === null) continue
  settings[name] = typeof DEFAULTS[name] === 'boolean' ? !['0', 'false', 'off'].includes(value) : Number(value) || 0
}

const listeners = new Set()
function set (name, value) {
  settings[name] = value
  if (SAVED.includes(name)) window.localStorage.setItem(`viewer.${name}`, String(value))
  listeners.forEach((listener) => listener(name, value))
}

module.exports = { settings, set, onChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener) }, has: (name) => query.has(name) || window.localStorage.getItem(`viewer.${name}`) !== null }
