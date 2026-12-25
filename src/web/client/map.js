// A top-down sketch of the walked path, one dimension at a time.
const { el, DIMENSIONS } = require('./ui')
const { art, artUrl, speckle } = require('./pixels')

const SIZE = 640
const GROUND = {
  o: ['#2c4a2b', '#2f502d', '#2a4629', '#32522f'],
  n: ['#4a2422', '#522826', '#43201f', '#57302a'],
  e: ['#3a3550', '#403b57', '#353048', '#443f5c']
}
const tiles = {}
const MARKS = [['bot', 'Bot'], ['flag', 'Start'], ['portal', 'Portal'], ['fortress', 'Fortress'], ['death', 'Death']]

function createMap () {
  const nav = el('nav')
  const canvas = el('canvas', { width: SIZE, height: SIZE })
  canvas.setAttribute('role', 'img')
  const legend = el('div', { className: 'legend' }, ...MARKS.map(([icon, label]) => {
    const mark = el('i')
    mark.style.backgroundImage = `url(${artUrl(icon)})`
    return el('span', {}, mark, label)
  }))
  const note = el('p', { className: 'dim note' })
  const node = el('div', { className: 'map' }, nav, canvas, note, legend)

  let data = { path: [], events: [] }
  let live = null
  let chosen = null // dimension picked by the visitor; otherwise the newest one

  function draw () {
    const { path, events } = data
    const present = ['o', 'n', 'e'].filter((d) => path.some((p) => p[3] === d) || live?.d === d)
    const d = present.includes(chosen) ? chosen : live?.d ?? path[path.length - 1]?.[3] ?? 'o'
    nav.replaceChildren(...present.map((id) => el('button', {
      type: 'button',
      className: id === d ? 'btn on' : 'btn',
      textContent: DIMENSIONS[id],
      onclick: () => { chosen = id; draw() }
    })))

    const g = canvas.getContext('2d')
    g.imageSmoothingEnabled = false
    tiles[d] ||= speckle(GROUND[d], 8, 8)
    g.fillStyle = g.createPattern(tiles[d], 'repeat')
    g.fillRect(0, 0, SIZE, SIZE)

    const points = path.filter((p) => p[3] === d)
    const marks = events.filter((e) => e.d === d)
    const here = live?.d === d ? live : null
    const all = [...points.map((p) => [p[1], p[2]]), ...marks.map((e) => [e.x, e.z]), ...(here ? [[here.x, here.z]] : [])]
    note.textContent = all.length ? '' : 'No path recorded yet. It starts with the bot’s next steps.'
    canvas.setAttribute('aria-label', `Map of the walked path in the ${DIMENSIONS[d]}`)
    if (!all.length) return
    const xs = all.map((p) => p[0])
    const zs = all.map((p) => p[1])
    const centerX = (Math.min(...xs) + Math.max(...xs)) / 2
    const centerZ = (Math.min(...zs) + Math.max(...zs)) / 2
    const span = Math.max(64, Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) * 1.14
    const scale = SIZE / span
    const x = (v) => Math.round((v - centerX) * scale + SIZE / 2)
    const y = (v) => Math.round((v - centerZ) * scale + SIZE / 2)

    // grid in round numbers of blocks
    const step = [16, 32, 64, 128, 256, 512, 1024, 2048].find((s) => s * scale >= 70) ?? 4096
    g.fillStyle = '#00000040'
    for (let v = Math.ceil((centerX - span / 2) / step) * step; v < centerX + span / 2; v += step) g.fillRect(x(v), 0, 2, SIZE)
    for (let v = Math.ceil((centerZ - span / 2) / step) * step; v < centerZ + span / 2; v += step) g.fillRect(0, y(v), SIZE, 2)

    // dark under light, so the path reads on every ground; older parts are fainter
    g.lineCap = 'square'
    for (const [width, color] of [[9, '#0b0d10'], [4, null]]) {
      g.lineWidth = width
      for (let i = 1; i < points.length; i++) {
        g.strokeStyle = color ?? `hsl(48 100% ${45 + 40 * i / points.length}%)`
        g.beginPath()
        g.moveTo(x(points[i - 1][1]), y(points[i - 1][2]))
        g.lineTo(x(points[i][1]), y(points[i][2]))
        g.stroke()
      }
    }

    const mark = (name, bx, bz, size = 32) => {
      const px = Math.min(SIZE - size, Math.max(0, x(bx) - size / 2))
      const py = Math.min(SIZE - size, Math.max(0, y(bz) - size / 2))
      g.drawImage(art(name), px, py, size, size)
    }
    if (points.length) mark('flag', points[0][1], points[0][2])
    for (const e of marks) mark(e.type, e.x, e.z)
    if (here) mark('bot', here.x, here.z, 24)

    // scale and north
    g.fillStyle = '#0b0d10cc'
    g.fillRect(10, SIZE - 40, step * scale + 20, 30)
    g.fillRect(SIZE - 40, 10, 30, 30)
    g.fillStyle = '#f1f0e8'
    g.fillRect(20, SIZE - 18, step * scale, 4)
    g.font = '18px Terminal, monospace'
    g.fillText(`${step} blocks`, 20, SIZE - 23)
    g.fillText('N', SIZE - 29, 31)
  }

  return {
    node,
    update (next, position) {
      data = next ?? { path: [], events: [] }
      live = position ?? null
      draw()
    }
  }
}

module.exports = { createMap }
