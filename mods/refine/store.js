// The answers, one file for each version of a mod: mods/refined/<mod>-<hash of its jar>.json. Kept
// in the repository, readable, and undone by deleting the file.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { zip } = require('../../web-viewer/build/clientjar')
const { jarsIn } = require('../index')

const FOLDER = process.env.REFINED || path.join(__dirname, '..', 'refined')

// namespace -> { hash, version, jar } of the jar it comes in
const known = new Map()
function namespaces (folder) {
  const out = new Map()
  for (const jar of jarsIn(folder)) {
    const { size, mtimeMs } = fs.statSync(jar)
    const key = `${jar} ${size} ${mtimeMs}`
    if (!known.has(key)) known.set(key, about(jar))
    for (const name of known.get(key).names) if (!out.has(name)) out.set(name, known.get(key))
  }
  return out
}

function about (jar) {
  const buffer = fs.readFileSync(jar)
  const files = zip(buffer)
  let version = ''
  try { version = `${JSON.parse(files.get('fabric.mod.json')()).version}`.slice(0, 60) } catch {}
  const names = new Set([...files.keys()].map((f) => /^assets\/([a-z0-9_.-]+)\//.exec(f)?.[1]).filter((n) => n && n !== 'minecraft'))
  return { jar, names, version, hash: crypto.createHash('sha512').update(buffer).digest('hex').slice(0, 16) }
}

const fileOf = (name, { hash }) => path.join(FOLDER, `${name}-${hash}.json`)

function read (name, about) {
  try {
    const data = JSON.parse(fs.readFileSync(fileOf(name, about), 'utf8'))
    if (data.format === 1 && data.windows && data.rejected) return data
    console.log(`${fileOf(name, about)} is of another format, left out`)
  } catch (err) {
    if (err.code !== 'ENOENT') console.log(`${fileOf(name, about)} could not be read: ${err.message}`)
  }
  return { format: 1, mod: name, version: about.version, jar: about.hash, windows: {}, rejected: {} }
}

function write (name, about, data) {
  fs.mkdirSync(FOLDER, { recursive: true })
  const file = fileOf(name, about)
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(data, null, 1)}\n`)
  fs.renameSync(`${file}.tmp`, file)
  return file
}

// what is known about the windows of the mods in a server's folder: type -> meaning
function windows (folder) {
  if (!fs.existsSync(FOLDER)) return {}
  const out = {}
  for (const [name, about] of namespaces(folder)) {
    if (fs.existsSync(fileOf(name, about))) Object.assign(out, read(name, about).windows)
  }
  return out
}

module.exports = { namespaces, read, write, windows, fileOf }
