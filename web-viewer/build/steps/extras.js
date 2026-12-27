// Pictures taken as they are from the game client: default player skins, boats, sky and weather.
const fs = require('fs')
const path = require('path')
const { createCanvas, loadImage } = require('canvas')
const { clientJar } = require('../../../shared/client-jar')

const FOLDERS = ['entity/player/slim', 'entity/player/wide', 'entity/boat', 'entity/chest_boat', 'entity/creeper', 'entity/equipment/wings', 'entity/banner', 'environment', 'painting']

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
  // the air bubbles of the HUD
  fs.mkdirSync(path.join(out, 'hud'), { recursive: true })
  for (const name of ['air', 'air_bursting', 'air_empty']) fs.writeFileSync(path.join(out, 'hud', `${name}.png`), jar.get(`assets/minecraft/textures/gui/sprites/hud/${name}.png`)())
  // the Bedrock sheet of the enderman is full of holes, the game's own is solid
  // the eyes are a layer of their own there
  const sheet = createCanvas(64, 32)
  for (const layer of ['enderman', 'enderman_eyes']) sheet.getContext('2d').drawImage(await loadImage(jar.get(`assets/minecraft/textures/entity/enderman/${layer}.png`)()), 0, 0)
  fs.writeFileSync(path.join(out, 'mobs', 'enderman_enderman.png'), sheet.toBuffer('image/png'))
  // what hangs on walls: the paintings' sizes in the server's order (by name), and the frames' wood
  const paintings = [...jar.keys()]
    .map((name) => name.match(/^data\/minecraft\/painting_variant\/(.+)\.json$/)?.[1])
    .filter(Boolean)
    .sort()
    .map((name) => {
      const { width, height, asset_id: asset } = JSON.parse(jar.get(`data/minecraft/painting_variant/${name}.json`)())
      return { name, width, height, asset: asset.replace('minecraft:', '') }
    })
  fs.mkdirSync(path.join(out, 'game', 'block'), { recursive: true })
  for (const name of ['item_frame', 'glow_item_frame', 'birch_planks']) fs.writeFileSync(path.join(out, 'game', 'block', `${name}.png`), jar.get(`assets/minecraft/textures/block/${name}.png`)())
  fs.writeFileSync(path.join(out, 'hanging.json'), JSON.stringify({ paintings }))
  fs.writeFileSync(path.join(out, 'game.json'), JSON.stringify(names.sort()))
  console.log(`${names.length} game textures copied`)
}
