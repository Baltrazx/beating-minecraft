// The goal box below its bar: what the bot is doing and why, what the stage still takes, what comes
// after it and its last thoughts. Only what the bot reported; a part without anything is left out.
const { $, el, age } = require('./ui')

let drawn = ''

// brief: from the bot (bot/brain/commentary.js) or null; thoughts: newest last
function showBrief (brief, thoughts) {
  const now = brief?.now
  const old = now ? Math.round((Date.now() - now.time) / 1000) : 0
  // minutes are enough, so the box is not redrawn every second
  const since = old >= 60 ? ` · ${age(old)} ago` : ''
  const before = thoughts.filter((t) => t.text !== now?.text).slice(-3).reverse().map((t) => t.text)
  const key = JSON.stringify([brief, since, before])
  if (key === drawn) return
  drawn = key
  const part = (className, label, ...children) => el('div', { className }, el('small', { textContent: label }), ...children)
  const parts = []
  if (now || brief?.why) {
    parts.push(part('doing', now ? `Right now${since}` : 'Why',
      ...(now ? [el('div', { className: 'now', textContent: now.text })] : []),
      ...(brief.why ? [el('div', { className: 'why', textContent: brief.why })] : [])))
  }
  if (brief?.needs.length) {
    parts.push(part('needs', 'Needed for this goal', ...brief.needs.map(({ label, have, want }) => el('div', { className: `need${have >= want ? ' ok' : ''}` },
      el('span', { textContent: `${have >= want ? '✓ ' : ''}${label}` }), el('span', { className: 'num', textContent: `${have}/${want}` }),
      el('div', { className: 'bar' }, el('i', { style: `width:${Math.min(100, have / want * 100)}%` }))))))
  }
  if (brief?.then) parts.push(part('then', 'Then', el('div', { textContent: brief.then })))
  if (before.length) parts.push(el('div', { className: 'before' }, ...before.map((t) => el('span', { textContent: t }))))
  $('brief').replaceChildren(...parts)
}

module.exports = { showBrief }
