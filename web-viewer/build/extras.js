// Pictures taken as they are from the game client: default player skins, boats, sky and weather.
const fs = require('fs')
const path = require('path')
const { clientJar } = require('./clientjar')

const FOLDERS = ['entity/player/slim', 'entity/player/wide', 'entity/boat', 'entity/chest_boat', 'environment']

module.exports = async function buildExtras (out, version) {
  const jar = await clientJar(version)
  const names = []
  for (const [name, read] of jar) {
    const file = name.match(/^assets\/minecraft\/textures\/(.+\.png)$/)?.[1]
    if (!file || !FOLDERS.some((folder) => file.startsWith(`${folder}/`))) continue
    const target = path.join(out, 'game', file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, read())
    names.push(file)
  }
  fs.writeFileSync(path.join(out, 'game.json'), JSON.stringify(names.sort()))
  console.log(`${names.length} game textures copied`)
}
