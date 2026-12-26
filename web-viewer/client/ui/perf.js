// The figures behind the picture, shown with key P (or ?stats=1): what the graphics card is asked
// to do, what the page's own code costs, and how fast it comes out on this machine.
const { el } = require('./ui')
const { settings, onChange } = require('../settings')

const sums = { bytes: 0, mesh: 0, columns: 0 } // counted since the last display
const total = { mesh: 0, columns: 0 } // since the page was opened, for measurements
const perf = {
  bytes: (n) => { sums.bytes += n },
  meshed: ({ ms, columns, bytes }) => {
    sums.mesh += ms; sums.columns += columns; sums.bytes += bytes
    total.mesh += ms; total.columns += columns
  }
}
window.debugPerf = total

let box = null
let longTasks = 0
let longest = 0
try {
  new window.PerformanceObserver((list) => {
    for (const task of list.getEntries()) {
      longTasks++
      longest = Math.max(longest, task.duration)
    }
  }).observe({ entryTypes: ['longtask'] })
} catch {} // not every browser has them

const frames = []
const work = []
let started = 0
let since = performance.now()

perf.start = (renderer) => {
  renderer.info.autoReset = false // several views are drawn per picture
  renderer.info.reset()
  started = performance.now()
}

perf.end = (renderer, passed, extra = '') => {
  const now = performance.now()
  frames.push(passed)
  work.push(now - started)
  if (now - since < 500) return
  const seconds = (now - since) / 1000
  if (box) {
    const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length
    const { render, memory } = renderer.info
    const heap = window.performance.memory ? ` · heap ${(window.performance.memory.usedJSHeapSize / 1e6).toFixed(0)} MB` : ''
    box.textContent = [
      `${(frames.length / seconds).toFixed(0)} FPS · frame ${mean(frames).toFixed(1)} ms, worst ${Math.max(...frames).toFixed(0)} ms`,
      `JS per frame ${mean(work).toFixed(1)} ms (includes handing over to the graphics card)`,
      `draw calls ${render.calls} · triangles ${(render.triangles / 1000).toFixed(0)}k · meshes held ${memory.geometries}`,
      `long tasks ${(longTasks / seconds).toFixed(1)}/s, longest ${longest.toFixed(0)} ms`,
      `meshing ${(sums.mesh / seconds).toFixed(0)} ms/s, ${(sums.columns / seconds).toFixed(0)} columns/s (in workers)`,
      `data ${(sums.bytes / seconds / 1000).toFixed(1)} KB/s · resolution ×${renderer.getPixelRatio()}${heap}`,
      extra
    ].filter(Boolean).join('\n')
  }
  frames.length = work.length = 0
  longTasks = longest = sums.bytes = sums.mesh = sums.columns = 0
  since = now
}

function show () {
  if (settings.stats && !box) document.body.append(box = el('pre', { className: 'perf' }))
  if (!settings.stats && box) {
    box.remove()
    box = null
  }
}
onChange(show)
show()

module.exports = { perf }
