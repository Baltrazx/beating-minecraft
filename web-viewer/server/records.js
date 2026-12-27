// Past runs for the dashboard, read from the files the bot writes (bot/records/history.js).
const fs = require('fs')
const path = require('path')
const { dataDir } = require('../../shared/config')

const cache = new Map() // file -> { mtime, data }
function read (name) {
  const file = path.join(dataDir, name)
  try {
    const mtime = fs.statSync(file).mtimeMs
    let known = cache.get(file)
    if (known?.mtime !== mtime) cache.set(file, known = { mtime, data: JSON.parse(fs.readFileSync(file, 'utf8')) })
    return known.data
  } catch {
    return null
  }
}

const index = () => read('history/index.json') ?? { runs: [], deaths: [] }
// further is better, at the same stage the faster run wins
const best = () => [...index().runs].filter((r) => r.stage > 0).sort((a, b) => b.stage - a.stage || a.stageSeconds - b.stageSeconds)[0] ?? null
// only ids listed in the index are ever read
const run = (id) => index().runs.some((r) => r.id === id) ? read(`history/run-${id}.json`) : null

module.exports = {
  run,
  list: () => ({ runs: index().runs, deaths: index().deaths, best: best()?.id ?? null }),
  best () {
    const summary = best()
    const full = summary && run(summary.id)
    return full ? { ...summary, splits: full.splits } : null
  },
  current: () => read('history/current.json'),
  stats: () => read('stats.json')
}
