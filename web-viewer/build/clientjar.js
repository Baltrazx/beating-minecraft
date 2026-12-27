// The official game client of the configured version, for what minecraft-assets does not ship: item
// models with their display transforms and the textures of held things. Downloaded from Mojang
// into .cache, never committed.
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

const get = async (url) => {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  return response
}

// a zip file read by its central directory: name -> () => content
function zip (buffer) {
  let end = buffer.length - 22
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end--
  const files = new Map()
  let at = buffer.readUInt32LE(end + 16)
  for (let n = buffer.readUInt16LE(end + 10); n > 0; n--) {
    const method = buffer.readUInt16LE(at + 10)
    const size = buffer.readUInt32LE(at + 20)
    const [name, extra, comment] = [28, 30, 32].map((o) => buffer.readUInt16LE(at + o))
    const local = buffer.readUInt32LE(at + 42)
    files.set(buffer.toString('utf8', at + 46, at + 46 + name), () => {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28)
      const data = buffer.subarray(start, start + size)
      return method === 8 ? zlib.inflateRawSync(data) : data
    })
    at += 46 + name + extra + comment
  }
  return files
}

async function clientJar (version) {
  const file = path.join(__dirname, '..', '..', '.cache', `mojang-${version}`, 'client.jar')
  if (!fs.existsSync(file)) {
    console.log(`Downloading the ${version} client from Mojang (once)`)
    const manifest = await (await get('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')).json()
    const found = manifest.versions.find((v) => v.id === version)
    if (!found) throw new Error(`Mojang has no version ${version}`)
    const { downloads } = await (await get(found.url)).json()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(`${file}.part`, Buffer.from(await (await get(downloads.client.url)).arrayBuffer()))
    fs.renameSync(`${file}.part`, file)
  }
  return zip(fs.readFileSync(file))
}

module.exports = { clientJar, zip }
