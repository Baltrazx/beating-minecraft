// The Nether panel, what kills the bot most, and what it was stuck on longest.
const { $, el, duration, slots, text } = require('./ui')
const { cause } = require('./causes')

const item = (name, label, count) => ({ name, label, count })

let drawn = ''
function nether (s) {
  const n = s.online ? s.nether : null
  const key = JSON.stringify(n)
  if (key === drawn) return
  drawn = key
  $('nether').classList.toggle('inside', !!n?.inside)
  text('nether-where', !n ? 'bot offline' : n.inside ? 'in the Nether' : 'not in the Nether right now')
  text('rods', n ? `${n.rods}/${n.rodsNeeded}` : '–')
  text('rods-note', !n ? '' : [n.powder && `${n.powder} powder`, n.eyes && `${n.eyes} eyes`].filter(Boolean).join(', '))
  text('pearls', n ? `${n.pearls}/${n.pearlsNeeded}` : '–')
  text('pearls-note', n?.eyes ? `${n.eyes} already eyes` : '')
  text('fortress', !n ? '–' : n.distance != null ? `${n.distance} m` : n.found ? 'Found' : 'Not yet')
  text('fortress-note', !n ? '' : n.distance != null ? 'from the bot' : n.found ? 'distance shows in the Nether' : 'not found')
  slots($('rods-icon'), [item('blaze_rod', 'Blaze Rod', 1)])
  slots($('pearls-icon'), [item('ender_pearl', 'Ender Pearl', 1)])
}

// one bar per row, the longest one fills the width
function bars (rows) {
  const top = Math.max(1, ...rows.map((r) => r.value))
  return el('div', { className: 'panel bars' }, ...rows.map((r) => el('div', {},
    el('div', { className: 'row' }, el('span', { textContent: r.label }), el('span', { className: 'dim', textContent: r.note })),
    el('div', { className: 'bar' }, el('i', { style: `width:${r.value / top * 100}%` })),
    ...(r.detail ? [el('p', { className: 'dim', textContent: r.detail })] : []))))
}

const empty = (message) => el('p', { className: 'panel empty', textContent: message })

function causes (deaths) {
  if (!deaths.length) return $('causes').replaceChildren(empty('No deaths recorded yet.'))
  const counts = new Map()
  for (const d of deaths) {
    const name = cause(d.message)
    counts.set(name, (counts.get(name) || 0) + 1)
  }
  const rows = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([label, n]) => ({ label, value: n, note: `${n}× · ${Math.round(n / deaths.length * 100)} %` }))
  $('causes').replaceChildren(el('p', { className: 'dim note', textContent: `From the last ${deaths.length} recorded death${deaths.length > 1 ? 's' : ''}.` }), bars(rows))
}

function weakSpots (spots) {
  if (!spots.length) return $('weak').replaceChildren(empty('Nothing has held the bot up so far.'))
  const many = (n, one, more = `${one}s`) => n > 0 && `${n} ${n === 1 ? one : more}`
  $('weak').replaceChildren(bars(spots.map((s) => ({
    label: s.label,
    value: s.seconds,
    note: [`${duration(s.seconds)} lost`, many(s.stalls, 'stall'), many(s.failures, 'failed try', 'failed tries')].filter(Boolean).join(' · '),
    detail: s.detail && `Mostly: ${s.detail}`
  }))))
}

let last = ''
async function refresh () {
  if (!$('tab-stats').classList.contains('on')) return
  const get = (url) => window.fetch(url).then((r) => r.ok ? r.json() : null).catch(() => null)
  const [history, more] = await Promise.all([get('api/history'), get('api/insights')])
  if (!history || !more) return
  const key = JSON.stringify([history.deaths.map((d) => [d.time, d.message]), more])
  if (key === last) return
  last = key
  causes(history.deaths)
  weakSpots(more.weakSpots)
}
setInterval(refresh, 5000)

module.exports = { nether, refresh }
