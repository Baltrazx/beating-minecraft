// Which skin a player wears: the one the Minecraft server sent a texture for (served by the viewer
// server under its hash), else one of the game's default skins, chosen by UUID as the game does.
const NAMES = ['alex', 'ari', 'efe', 'kai', 'makena', 'noor', 'steve', 'sunny', 'zuri']
const DEFAULTS = ['slim', 'wide'].flatMap((model) => NAMES.map((name) => ({ model, name })))
const STEVE = DEFAULTS.indexOf(DEFAULTS.find((s) => s.model === 'wide' && s.name === 'steve'))

// Java's UUID.hashCode, then floorMod by the number of skins
function defaultIndex (uuid) {
  const hex = String(uuid ?? '').replaceAll('-', '')
  if (!/^[0-9a-f]{32}$/i.test(hex)) return STEVE
  const mixed = BigInt(`0x${hex.slice(0, 16)}`) ^ BigInt(`0x${hex.slice(16)}`)
  const hash = Number((mixed >> 32n) ^ (mixed & 0xffffffffn)) | 0
  return ((hash % DEFAULTS.length) + DEFAULTS.length) % DEFAULTS.length
}

// { texture: relative to assets/, slim }
function skinFor ({ uuid, skin } = {}) {
  if (skin?.hash) return { texture: `../skins/${skin.hash}.png`, slim: !!skin.slim }
  return defaultSkin(uuid)
}

function defaultSkin (uuid) {
  const { model, name } = DEFAULTS[defaultIndex(uuid)]
  return { texture: `game/entity/player/${model}/${name}.png`, slim: model === 'slim' }
}

// the player model with arms three pixels wide
function slimModel (model) {
  return {
    ...model,
    bones: model.bones.map((bone) => {
      const side = /^(right|left)(arm|sleeve)$/i.exec(bone.name)?.[1]
      if (!side) return bone
      const narrow = (cube) => ({ ...cube, origin: side.toLowerCase() === 'right' ? [cube.origin[0] + 1, ...cube.origin.slice(1)] : cube.origin, size: [3, ...cube.size.slice(1)] })
      return { ...bone, cubes: bone.cubes?.map(narrow) }
    })
  }
}

module.exports = { skinFor, slimModel }
