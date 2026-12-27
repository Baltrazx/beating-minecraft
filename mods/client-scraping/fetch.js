// The game's client with all it needs to start, from Mojang into data/client-scraping/<version>,
// checked against the hashes Mojang gives. No account needed.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const sha1 = (data) => crypto.createHash('sha1').update(data).digest('hex')
async function get (url) {
  if (!/^https:\/\/(piston-meta|piston-data|libraries|launchermeta)\.(mojang\.com|minecraft\.net)\/|^https:\/\/resources\.download\.minecraft\.net\//.test(url)) throw new Error(`not from Mojang: ${url}`)
  const response = await fetch(url, { headers: { 'User-Agent': 'mod-research/1.0' }, signal: AbortSignal.timeout(120000) })
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

async function download (url, file, hash) {
  if (fs.existsSync(file) && (!hash || sha1(fs.readFileSync(file)) === hash)) return
  const data = await get(url)
  if (hash && sha1(data) !== hash) throw new Error(`${url} is not what Mojang says it is`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(`${file}.part`, data)
  fs.renameSync(`${file}.part`, file)
}

// Returns the folder and the name of its assets.
module.exports = async function fetchClient (version) {
  const root = path.join(__dirname, '..', '..', 'data', 'client-scraping', version)
  const file = path.join(root, 'version.json')
  if (!fs.existsSync(file)) {
    const { versions } = JSON.parse(await get('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'))
    const found = versions.find((v) => v.id === version)
    if (!found) throw new Error(`Mojang has no version ${version}`)
    await download(found.url, file, found.sha1)
  }
  const about = JSON.parse(fs.readFileSync(file, 'utf8'))
  const { client } = about.downloads
  await download(client.url, path.join(root, 'client.jar'), client.sha1)
  const linux = ({ rules }) => !rules || rules.reduce((ok, r) => !r.os || r.os.name === 'linux' ? r.action === 'allow' : ok, false)
  const files = about.libraries.filter(linux).map((l) => l.downloads.artifact).filter((a) => a && !/natives-(windows|macos)|linux-aarch|arm64|x86\.jar/.test(a.path))
    .map((a) => [a.url, path.join(root, 'libraries', a.path), a.sha1])
  // everything but the sounds, which are most of it
  const index = path.join(root, 'assets', 'indexes', `${about.assetIndex.id}.json`)
  const all = path.join(root, 'index.json')
  await download(about.assetIndex.url, all, about.assetIndex.sha1)
  const objects = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(all, 'utf8')).objects).filter(([name]) => !/\/(sounds|lang)\/|\.ogg$|\/panorama/.test(name)))
  fs.mkdirSync(path.dirname(index), { recursive: true })
  fs.writeFileSync(index, JSON.stringify({ objects }))
  for (const { hash } of Object.values(objects)) files.push([`https://resources.download.minecraft.net/${hash.slice(0, 2)}/${hash}`, path.join(root, 'assets', 'objects', hash.slice(0, 2), hash), hash])
  const queue = [...files]
  await Promise.all(Array.from({ length: 6 }, async () => { for (let f; (f = queue.shift());) await download(...f) }))
  return { root, assets: about.assetIndex.id }
}
