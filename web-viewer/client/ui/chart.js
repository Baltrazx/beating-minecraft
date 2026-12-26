// How far every recorded run got: one bar for each run that has ended, from the death log.
const { $, el, duration, when } = require('./ui')

const SHOWN = 20

// deaths: newest first, as the history lists them; stages: how many there are
function chart (deaths, stages) {
  const runs = deaths.filter((d) => Number.isFinite(d.stage)).slice(0, SHOWN).reverse()
  if (!runs.length) return $('chart').replaceChildren(el('p', { className: 'empty', textContent: 'No run has ended since recording started.' }))
  const total = stages || Math.max(10, ...runs.map((d) => d.stage))
  const furthest = Math.max(...runs.map((d) => d.stage))
  // of equally far runs the latest; nothing stands out while none got anywhere
  const best = furthest > 0 ? runs.findLastIndex((d) => d.stage === furthest) : -1
  const tip = el('div', { className: 'tip', textContent: 'Point at a bar for the run.' })
  const height = (stage) => `${Math.min(100, stage / total * 100)}%`
  const lines = [5, 10].filter((n) => n <= total).map((n) => el('div', { className: 'grid-line', style: `bottom:${height(n)}` }, el('span', { textContent: n })))
  const bars = runs.map((d, n) => {
    const what = `World #${d.world}, ${when(d.time)}: stage ${d.stage} of ${total} after ${duration(d.seconds)}`
    const bar = el('div', { className: `col${n === best ? ' best' : ''}`, tabIndex: 0, ariaLabel: what },
      el('i', { style: `height:${height(d.stage)}` }),
      ...(n === best ? [el('b', { textContent: 'Best', style: `bottom:calc(${height(d.stage)} + 2px)` })] : []))
    bar.onmouseenter = bar.onfocus = bar.onclick = () => { tip.textContent = what }
    return bar
  })
  $('chart').replaceChildren(el('div', { className: 'plot' }, ...lines, ...bars),
    el('small', { textContent: runs.length > 1 ? `Last ${runs.length} runs, oldest on the left` : 'One run so far' }), tip)
}

module.exports = { chart }
