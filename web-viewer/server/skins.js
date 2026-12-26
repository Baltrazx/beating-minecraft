// Player skins. A bot reports the texture address the Minecraft server sent for a player; only
// addresses of textures.minecraft.net are accepted. The viewer server fetches the picture itself,
// so no browser talks to Mojang and no player name leaves this machine.
const URL_PATTERN = /^https?:\/\/textures\.minecraft\.net\/texture\/([0-9a-f]{16,80})$/
const MAX_SKINS = 200
const MAX_BYTES = 64 * 1024

const skins = new Map() // hash -> { picture: promise of a Buffer or null, or undefined }

// what a bot reported as { url, slim } -> what browsers get, or undefined
function register (skin) {
  const hash = typeof skin?.url === 'string' && URL_PATTERN.exec(skin.url)?.[1]
  if (!hash) return
  if (!skins.has(hash)) {
    skins.set(hash, {})
    if (skins.size > MAX_SKINS) skins.delete(skins.keys().next().value)
  }
  return { hash, slim: !!skin.slim }
}

async function download (hash) {
  const response = await fetch(`https://textures.minecraft.net/texture/${hash}`, { redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (!response.ok || Number(response.headers.get('content-length')) > MAX_BYTES) return null
  const data = Buffer.from(await response.arrayBuffer())
  // a PNG of 64 x 64; the old 64 x 32 layout is not supported and gets a default skin
  const fits = data.length >= 24 && data.length <= MAX_BYTES && data.readUInt32BE(0) === 0x89504e47 && data.readUInt32BE(16) === 64 && data.readUInt32BE(20) === 64
  return fits ? data : null
}

// only hashes a bot has reported are ever fetched
async function picture (hash) {
  const entry = skins.get(hash)
  if (!entry) return null
  entry.picture ||= download(hash).catch(() => {
    setTimeout(() => { entry.picture = undefined }, 60000).unref()
    return null
  })
  return entry.picture
}

module.exports = { register, picture }
