// Splits and timeline of the run in progress, the list of past runs and their reports.
const { $, el, duration, stopwatch, delta, when, DIMENSIONS, slots, text } = require('./ui')
const { createMap } = require('./map')
const { cause } = require('./causes')

const getJson = (url) => window.fetch(url).then((r) => r.ok ? r.json() : null).catch(() => null)

const coords = (death) => [death.pos.join(' '), DIMENSIONS[death.dimension]].filter(Boolean).join(' · ')

// ---- splits ----
function splitRows (goals, splits, against) {
  return goals.map((g, n) => {
    const at = splits[g.id]
    const reached = g.id in splits
    const best = against?.[g.id]
    let time = at != null ? stopwatch(at) : reached ? '?' : ''
    let diff = at != null && best != null ? at - best : null
    let tone = diff == null ? '' : diff > 0 ? 'behind' : 'ahead'
    // the split still to come shows the time to beat
    if (!reached && best != null) { time = stopwatch(best); tone = 'dim' }
    const mark = ['done', 'earlier'].includes(g.state) ? '✓' : String(n + 1)
    return el('li', { className: g.state ?? (reached ? 'done' : 'open') },
      el('i', { textContent: mark }),
      el('span', { className: 'name', textContent: g.title }),
      el('span', { className: `delta ${tone === 'dim' ? '' : tone}`, textContent: diff == null ? '' : delta(diff) }),
      el('span', { className: `time ${tone === 'dim' ? 'dim' : ''}`, textContent: time, title: tone === 'dim' ? 'Best run' : '' }))
  })
}

// both runs on one time scale, a numbered block for every split
function timeline (goals, rows) {
  const times = (row) => goals.map((g) => row.splits[g.id]).filter((t) => t != null)
  const end = Math.max(60, ...rows.flatMap((row) => [row.seconds, ...times(row)]))
  const left = (t) => `${Math.min(100, t / end * 100)}%`
  return rows.map((row) => el('div', {},
    el('small', {}, el('span', { textContent: row.label }), el('span', { textContent: duration(row.seconds) })),
    el('div', { className: 'track' },
      el('i', { style: `width:${left(row.seconds)}` }),
      ...goals.map((g, n) => {
        const at = row.splits[g.id]
        if (at == null) return ''
        const other = row.against?.[g.id]
        return el('b', { className: other == null ? '' : at > other ? 'behind' : 'ahead', style: `left:${left(at)}`, textContent: n + 1, title: `${g.title}: ${stopwatch(at)}` })
      }),
      ...(row.died ? [el('em', { style: `left:${left(row.seconds)}`, title: 'Death' })] : []))))
}

// ---- the run in progress ----
function createRuns () {
  let goals = []
  let info = null
  let online = false
  let received = 0
  let drawn = ''
  let position = null
  const map = createMap()
  $('map').append(map.node)
  let current = null

  const visible = (id) => $(id).classList.contains('on')

  async function refreshMap () {
    if (!visible('tab-map')) return
    if (!current) current = await getJson('api/run/current')
    map.update(current, position)
  }
  setInterval(async () => {
    if (!visible('tab-map')) return
    current = await getJson('api/run/current')
    refreshMap()
  }, 3000)

  // the server counts whole seconds every two seconds; count along in between
  const seconds = () => info ? info.run.seconds + (online ? Math.min(3, Math.floor((Date.now() - received) / 1000)) : 0) : 0

  // ahead or behind the best run: at the last split, or already later than the next one
  function standing () {
    const best = info?.best?.splits
    if (!best) return null
    const done = goals.filter((g) => info.run.splits[g.id] != null && best[g.id] != null)
    const last = done[done.length - 1]
    let diff = last ? info.run.splits[last.id] - best[last.id] : null
    const next = goals.find((g) => !(g.id in info.run.splits) && best[g.id] != null)
    if (next && seconds() > best[next.id]) diff = Math.max(diff ?? 0, seconds() - best[next.id])
    return diff
  }

  function tick () {
    if (!info) return
    const time = stopwatch(seconds(), true)
    text('timer-time', time)
    text('clock-time', time)
    const diff = standing()
    const tone = diff == null ? '' : diff > 0 ? 'behind' : 'ahead'
    $('timer-time').className = `num ${tone}`
    $('timer-delta').className = `num ${tone}`
    text('timer-delta', diff == null ? '' : `${delta(diff)} ${diff > 0 ? 'behind' : 'ahead'}`)
  }
  setInterval(tick, 250)

  function render () {
    if (!info || !goals.length) return
    const { run, best } = info
    const key = JSON.stringify([goals.map((g) => g.state), run.splits, best?.id])
    text('run-stage', `Stage ${run.stage}/${goals.length}`)
    text('best-time', best ? `Stage ${best.stage}/${best.total} after ${stopwatch(best.stageSeconds)}` : 'none recorded yet')
    if (key !== drawn) {
      drawn = key
      $('goals').replaceChildren(...splitRows(goals, run.splits, best?.splits))
    }
    const rows = [{ label: 'This run', seconds: seconds(), splits: run.splits, against: best?.splits }]
    if (best) rows.push({ label: 'Best run', seconds: best.seconds, splits: best.splits, died: true })
    const notes = []
    if (run.partial) notes.push('Recording started in the middle of this run, earlier split times are unknown.')
    if (!best) notes.push('A best run to compare with appears once a run that got past the food stage has ended.')
    $('timeline').replaceChildren(...timeline(goals, rows), ...notes.map((t) => el('p', { textContent: t })))
    tick()
  }

  // ---- past runs ----
  let listKey = ''
  async function refreshList () {
    const history = await getJson('api/history')
    if (!history) return
    const key = JSON.stringify([history.runs.map((r) => [r.id, r.message]), history.deaths.map((d) => [d.time, d.message]), history.best])
    if (key === listKey) return
    listKey = key
    const runs = history.runs.map((r) => el('button', { type: 'button', className: 'panel entry', onclick: () => open(r.id) },
      el('strong', {}, `World #${r.world} · Stage ${r.stage}/${r.total}`, r.id === history.best ? el('span', { className: 'tag', textContent: 'Best' }) : ''),
      el('div', { className: 'meter' }, ...Array.from({ length: r.total }, (_, n) => el('i', { className: n < r.stage ? 'on' : '' }))),
      el('span', { textContent: `${cause(r.message)} · after ${duration(r.seconds)}` }),
      el('span', { textContent: `${when(r.endedAt)}${r.furthest ? ` · furthest split: ${r.furthest}` : ''}` })))
    $('runs').replaceChildren(...(runs.length ? runs : [el('p', { className: 'panel empty', textContent: 'No finished run has been recorded past the food stage yet. Recording only started recently; the next good run will show up here.' })]))
    const deaths = history.deaths.map((d) => el('div', { className: 'panel entry death' },
      el('strong', { textContent: d.message || 'Died' }),
      el('span', { textContent: `${when(d.time)} · World #${d.world} · ${coords(d)}` }),
      el('span', { textContent: `After ${duration(d.seconds)}, stage ${d.stage}${d.goal && goals.some((g) => g.title === d.goal) ? `, working on “${d.goal}”` : ''}` }),
      ...(d.doing ? [el('span', { textContent: `Last thought: ${d.doing}` })] : [])))
    $('deaths').replaceChildren(...(deaths.length ? deaths : [el('p', { className: 'panel empty', textContent: 'No deaths recorded yet.' })]))
  }
  setInterval(() => visible('tab-history') && refreshList(), 5000)

  const section = (title, className, ...children) => el('section', { className }, el('h2', { textContent: title }), ...children)
  const grid = (items, held) => {
    const node = el('div', { className: 'grid' })
    slots(node, items, held)
    return node
  }

  let opener = null
  function close () {
    $('report').hidden = true
    opener?.focus()
  }
  $('report-close').addEventListener('click', close)
  $('report').addEventListener('click', (e) => e.target === $('report') && close())
  window.addEventListener('keydown', (e) => e.key === 'Escape' && !$('report').hidden && close())

  async function open (id) {
    opener = document.activeElement
    const [run, history] = await Promise.all([getJson(`api/run/${id}`), getJson('api/history')])
    if (!run) return
    const other = history?.best && history.best !== id ? await getJson(`api/run/${history.best}`) : null
    const { death, inventory } = run
    $('report-title').textContent = `World #${run.world} · ${when(run.endedAt)}`

    const facts = [['Stage', `${run.stage}/${run.total}`], ['Run time', duration(run.seconds)], ['Place', coords(death)],
      ['Working on', death.goal ?? 'nothing'], ['Hunger', death.food == null ? 'unknown' : `${death.food}/20`], ['XP level', run.xp]]
    const killed = section('How it ended', 'panel killed',
      el('b', { textContent: cause(death.message) }),
      el('p', { textContent: death.message || 'The server sent no death message.' }))
    const summary = section('Summary', 'panel', el('dl', { className: 'facts' },
      ...facts.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })])))

    const carried = inventory
      ? [el('small', { textContent: 'Armor and off-hand' }), grid([...inventory.armor, inventory.offhand]),
          el('small', { textContent: 'Inventory' }), grid(inventory.main), grid(inventory.hotbar, inventory.held)]
      : [el('p', { className: 'empty', textContent: 'The inventory was not captured.' })]

    const thoughts = el('ul', { className: 'panel console' }, ...death.thoughts.map((t) => el('li', { className: t.level },
      el('time', { textContent: new Date(t.time).toLocaleTimeString('en-GB') }), el('span', { textContent: t.text }))))

    const rows = [{ label: 'This run', seconds: run.seconds, splits: run.splits, against: other?.splits, died: true }]
    if (other) rows.push({ label: 'Best run', seconds: other.seconds, splits: other.splits, died: true })
    const list = el('ol', { className: 'splits' }, ...splitRows(run.goals, run.splits, other?.splits))

    const where = createMap()
    $('report-body').replaceChildren(killed, summary,
      section('Carried at death', 'wide', ...carried),
      section('Splits', '', list, ...(run.partial ? [el('p', { className: 'dim note', textContent: 'Recording started mid-run: “?” marks unknown times.' })] : [])),
      section('Path', '', where.node),
      section('Timeline', 'wide', el('div', { className: 'panel timeline' }, ...timeline(run.goals, rows))),
      section('The last thoughts', 'wide', thoughts))
    where.update(run)
    $('report').hidden = false
    $('report-body').scrollTop = 0
    $('report-close').focus()
  }

  return {
    state (s) {
      online = s.online && !s.resetting
      goals = s.goals
      position = s.online ? { x: s.pos.x, z: s.pos.z, d: s.dimension.includes('nether') ? 'n' : s.dimension.includes('end') ? 'e' : 'o' } : null
      if (drawn === '') render()
    },
    info (next) {
      if (info && info.run.startedAt !== next.run.startedAt) current = null
      info = next
      received = Date.now()
      render()
    },
    shown (tab) {
      if (tab === 'map') {
        current = null
        refreshMap()
      }
      if (tab === 'history') refreshList()
    }
  }
}

module.exports = { createRuns }
