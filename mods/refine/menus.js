// What the code of the windows of mods mentions, as mod-menus.json beside mod-data.json. Menus.java only
// reads the classes, still it does so in a container that sees nothing but the jars.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const mods = require('..')

const IMAGE = process.env.JDK_IMAGE || 'ghcr.io/pelican-eggs/yolks:java_25'

function menus (folder) {
  const file = path.join(folder, 'mod-menus.json')
  const key = mods.modsKey(folder)
  try {
    const known = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (known.key === key) return known.menus
  } catch {}
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'mod-menus-'))
  try {
    const { status, error, stderr } = spawnSync('docker', ['run', '--rm', '--network', 'none', '--read-only', '--tmpfs', '/tmp:size=200m', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--user', `${process.getuid()}:${process.getgid()}`, '--memory', '600m', '--memory-swap', '600m', '--cpus', '1', '-w', '/tmp',
      '-v', `${__dirname}/Menus.java:/Menus.java:ro`, '-v', `${path.resolve(folder)}/mods:/mods:ro`, '-v', `${out}:/out`, '--entrypoint', 'java', IMAGE,
      '-Xmx400m', '-XX:+UseSerialGC', '/Menus.java', '/out/menus.json', ...mods.jarsIn(folder).filter((f) => !f.endsWith('beater-companion.jar')).map((f) => `/mods/${path.basename(f)}`)],
    { encoding: 'utf8', timeout: 120000 })
    if (error || status) throw error ?? new Error(`the windows' code could not be read: ${stderr.slice(-400)}`)
    const found = JSON.parse(fs.readFileSync(path.join(out, 'menus.json'), 'utf8'))
    fs.writeFileSync(file, JSON.stringify({ key, menus: found }))
    return found
  } finally { fs.rmSync(out, { recursive: true, force: true }) }
}

module.exports = menus
