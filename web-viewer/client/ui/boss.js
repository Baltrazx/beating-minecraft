// The boss bars the bot is shown (the Ender Dragon, the Wither): name, hit points and the bar.
const MAX_HP = { 'Ender Dragon': 200, Wither: 300 }
const COLORS = { pink: '#e64fbe', blue: '#3b8fe0', red: '#d63b2f', green: '#4cc24a', yellow: '#e3c62f', purple: '#a63ee0', white: '#dddddd' }

function bossBars (node, bosses = []) {
  const key = JSON.stringify(bosses)
  if (node.dataset.key === key) return
  node.dataset.key = key
  node.hidden = !bosses.length
  node.replaceChildren(...bosses.map((boss) => {
    const share = Math.max(0, Math.min(1, boss.health ?? 0))
    const label = document.createElement('div')
    const max = MAX_HP[boss.title]
    label.textContent = `${boss.title} · ${max ? `${Math.ceil(share * max)} / ${max} HP` : `${Math.round(share * 100)} %`}`
    const fill = document.createElement('i')
    fill.style.width = `${share * 100}%`
    fill.style.background = COLORS[boss.color] ?? COLORS.purple
    const bar = document.createElement('div')
    bar.className = 'bar'
    bar.append(fill)
    const root = document.createElement('div')
    root.append(label, bar)
    return root
  }))
}

module.exports = { bossBars }
