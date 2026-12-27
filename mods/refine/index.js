// Asks Claude about the few things of mods that the automatic way leaves unsure, checks the
// answers and keeps them as data (store.js). Never needed: without it everything works as before.
//   node mods/refine [mod] [--kind windows] [--limit n] [--model name] [--again] [--list]
//     --limit  questions to Claude at most, a second try counts too (default 10, never over 20)
//     --again  also what was asked before, or refused
//     --list   only says what would be asked
// The server's folder is that of config.json or MODS, the pages those of DIST_DIR.
const path = require('path')
const { execFileSync } = require('child_process')
const claude = require('./claude')
const store = require('./store')

// Another kind of question is another file: { questions(folder, pictures), prompt(q), check(q, answer) }
const KINDS = { windows: require('./windows') }
const MOST = 20

async function refine ({ folder, mod, kind, limit = 10, again = false, listOnly = false, model, ask = claude.ask, pictures }) {
  limit = Math.max(0, Math.min(MOST, Number.isFinite(limit) ? limit : 10))
  const total = { asked: 0, kept: 0, rejected: 0, input: 0, output: 0, ms: 0 }
  const names = store.namespaces(folder)
  for (const [name, { questions, prompt, check }] of Object.entries(KINDS)) {
    if (kind && kind !== name) continue
    for (const q of questions(folder, pictures)) {
      const about = names.get(q.mod)
      if (!about || (mod && mod !== q.mod)) continue
      const kept = store.read(q.mod, about)
      if (!again && (kept[name]?.[q.id] || kept.rejected[q.id])) continue
      if (listOnly) { console.log(`would ask: ${q.id}`); continue }
      if (total.asked >= limit) { console.log(`Limit of ${limit} questions reached, ${q.id} is left`); return total }
      const question = prompt(q)
      let error = null
      let good = null
      let by
      let tries = 0
      for (; tries < 2 && !good && total.asked < limit; tries++) {
        total.asked++
        let reply
        try {
          reply = await ask({ ...question, model, text: error ? `${question.text}\nYour last answer was refused: ${error}` : question.text })
        } catch (err) {
          // nothing wrong with the question: leave it for another day
          console.log(`Claude is not available, everything stays as it is: ${err.message}`)
          return total
        }
        total.input += reply.usage.input
        total.output += reply.usage.output
        total.ms += reply.ms
        by = reply.model
        console.log(`${q.id}: ${reply.usage.input} tokens in, ${reply.usage.output} out, ${Math.round(reply.ms / 1000)} s`)
        try { good = check(q, reply.answer) } catch (err) {
          error = `${err.message}`.slice(0, 400)
          console.log(`${q.id}: refused, ${error}`)
        }
      }
      if (good) {
        kept[name][q.id] = good
        delete kept.rejected[q.id]
        total.kept++
      } else if (total.asked >= limit && !kept.rejected[q.id] && tries < 2) {
        console.log(`Limit of ${limit} questions reached, ${q.id} gets its second try next time`)
        return total
      } else {
        kept.rejected[q.id] = error
        total.rejected++
      }
      kept.model = by
      kept.date = new Date().toISOString().slice(0, 10)
      store.write(q.mod, about, kept)
    }
  }
  return total
}

// The pictures of the windows and what can be measured in them
async function picturesOf () {
  const { loadImage } = require('canvas')
  const build = require('../../web-viewer/build/sources/mod-files')
  const out = new Map()
  for (const [type, data] of build.windowPictures()) {
    const image = await loadImage(data)
    out.set(type, { data, width: image.width, height: image.height, panel: build.panelWidth(image), ...build.framesOf(image) })
  }
  return out
}

async function main () {
  const args = process.argv.slice(2)
  const option = (name) => { const i = args.indexOf(`--${name}`); return i < 0 ? undefined : args.splice(i, 2)[1] }
  const flag = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 && !!args.splice(i, 1) }
  const { version, mods: folder } = require('../../shared/config')
  const [kind, limit, model, again, listOnly] = [option('kind'), option('limit'), option('model'), flag('again'), flag('list')]
  if (args.length > 1 || args[0]?.startsWith('-') || (kind && !KINDS[kind])) { console.log(require('fs').readFileSync(__filename, 'utf8').split('\n').slice(2, 7).map((l) => l.slice(3)).join('\n')); process.exit(1) }
  if (!folder) return console.log('No modded server: set "mods" in config.json or MODS')
  require('../index').install(version, { folder })
  const total = await refine({ folder, mod: args[0], kind, limit: limit === undefined ? 10 : Number(limit), again, listOnly, model, pictures: await picturesOf() })
  if (listOnly) return
  console.log(`${total.asked} questions, ${total.kept} answers kept, ${total.rejected} refused; ${total.input} tokens in, ${total.output} out, ${Math.round(total.ms / 1000)} s`)
  // open pages take it over like new pictures
  if (total.kept) execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'web-viewer', 'build', 'index.js'), '--windows-only'], { stdio: 'inherit' })
}

if (require.main === module) main().catch((err) => { console.error(`Refining stopped: ${err.message}`); process.exit(1) })
module.exports = { refine }
