// What all views share: textures, mob models, the item sheet and the block meshing workers.
const THREE = require('three')
const { perf } = require('./ui/perf')

const { fire } = require('./changes')

const PAGE = 2048 // layers in one texture, what every graphics card can do

// Layers of one size, stacked in one deflated file; more than a texture holds go on in the next one.
async function arrayTextures (url, size, layers) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  const stream = response.body.pipeThrough(new DecompressionStream('deflate'))
  const data = new Uint8Array(await new Response(stream).arrayBuffer())
  const pages = []
  for (let from = 0; from < layers; from += PAGE) {
    const count = Math.min(PAGE, layers - from)
    const texture = new THREE.DataArrayTexture(data.subarray(from * size * size * 4, (from + count) * size * size * 4), size, size, count)
    texture.magFilter = THREE.NearestFilter
    // mipmaps keep distant blocks from shimmering
    texture.minFilter = THREE.NearestMipmapLinearFilter
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping
    texture.generateMipmaps = true
    texture.anisotropy = 4
    texture.needsUpdate = true
    pages.push(texture)
  }
  return pages
}

const loadImage = (src) => new Promise((resolve) => {
  const img = new Image()
  img.onload = () => resolve(img)
  img.onerror = () => resolve(null)
  img.src = src
})

// The workers build geometry; every view gets the results for its own id.
// stamp: gives the one of the pictures in use
function createWorkers (count, stamp) {
  const views = new Map() // id -> { worker, handle }
  const blocks = new Map() // state id -> promise of geometry
  const pending = new Map()
  const workers = Array.from({ length: count }, () => {
    const worker = new Worker('worker.js')
    worker.load = 0
    worker.onmessage = ({ data }) => {
      if (data.type === 'block') { pending.get(data.key)?.(data); pending.delete(data.key) }
      else if (data.type === 'stat') perf.meshed(data)
      else views.get(data.id)?.handle(data)
    }
    return worker
  })
  let last = 0
  return {
    // offline: nothing comes from the server, the page feeds the columns itself (a replay)
    // moves: see World.remap in worker.js
    open (bot, handle, options, offline, moves) {
      const id = ++last
      const worker = workers.reduce((a, b) => b.load < a.load ? b : a)
      worker.load++
      views.set(id, { worker, handle })
      const url = new URL(`ws/world?bot=${encodeURIComponent(bot)}`, location.href)
      url.protocol = url.protocol.replace('http', 'ws')
      url.searchParams.set('r', options.distance + 1) // the outermost ring only closes the borders
      worker.postMessage({ type: 'open', id, url: offline ? null : url.href, options, stamp: stamp(), moves })
      return {
        focus: (x, z) => worker.postMessage({ type: 'focus', id, x, z }),
        camera: (at) => worker.postMessage({ type: 'camera', id, at }),
        // a column as the server packs it, or a change message
        feed: (data) => worker.postMessage({ type: 'feed', id, data }, data instanceof ArrayBuffer ? [data] : []),
        close () {
          worker.postMessage({ type: 'close', id })
          worker.load--
          views.delete(id)
        }
      }
    },
    block (state) {
      const key = `${stamp()} ${state}`
      if (!blocks.has(key)) {
        blocks.set(key, new Promise((resolve) => {
          pending.set(key, resolve)
          workers[0].postMessage({ type: 'block', state, stamp: stamp(), key })
        }))
      }
      return blocks.get(key)
    },
    // other pictures: their blocks look different
    forget () {
      blocks.clear()
    }
  }
}

// ---- one set of pictures ----
// Block geometry belongs to the pictures it was built for: the numbers of the layers are others in
// the next set. So a set stays until the last column built for it is gone, see terrain.js.
async function loadSet (stamp) {
  const file = (name) => `assets/${name}?v=${stamp}`
  const json = (name) => fetch(file(name)).then((r) => { if (!r.ok) throw new Error(`${name}: ${r.status}`); return r.json() })
  const info = await json('blocks-info.json')
  const [atlas, skins, mobs, icons, sheet, models, modelSheet, hanging, states] = await Promise.all([arrayTextures(file('atlas.bin'), 16, info.layers), arrayTextures(file('skins.bin'), 64, info.skins), json('mobs.json'), json('icons.json'), loadImage(file('icons.png')), json('items3d.json'), loadImage(file('items3d.png')), json('hanging.json'), json('states.json')])
  if (!sheet || !modelSheet) throw new Error('the pictures of the items')
  const look = { stamp, atlas, skins, portal: info.portal, users: new Set() }
  return { look, mobs, icons, sheet, models, modelSheet, hanging, states }
}

let shared = null // promise of the object below
let loading = null
let wanted = null // the stamp the server spoke of last

// What the views use. The object stays the same, its contents are replaced with the pictures:
//   { look, looks, workers, mobs, icons, sheet, ... }
function loadAssets () {
  shared ||= (async () => {
    const stamp = await fetch('assets/stamp.json', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).catch(() => null)
    const assets = { looks: new Map(), ...await loadSet(stamp?.stamp ?? '') }
    assets.looks.set(assets.look.stamp, assets.look)
    assets.workers = createWorkers(Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 2)), () => assets.look.stamp)
    // a set no column uses any more
    assets.release = (look, user) => {
      look.users.delete(user)
      if (look === assets.look || look.users.size) return
      assets.looks.delete(look.stamp)
      for (const texture of [...look.atlas, ...look.skins]) texture.dispose()
    }
    return assets
  })()
  return shared
}

// The server has other pictures: load them next to the ones in use, then tell everyone.
function useAssets (stamp) {
  wanted = stamp
  loading ||= (async () => {
    const assets = await loadAssets()
    while (wanted !== assets.look.stamp) {
      const next = wanted
      try {
        const set = await loadSet(next)
        const old = assets.look
        assets.looks.set(next, set.look)
        Object.assign(assets, set)
        assets.workers.forget()
        assets.release(old, null)
        fire(next)
      } catch (err) {
        console.warn(`Pictures not loaded, trying again: ${err.message}`)
        await new Promise((resolve) => setTimeout(resolve, 3000))
      }
    }
  })().finally(() => { loading = null })
  return loading
}

module.exports = { PAGE, loadAssets, useAssets, loadImage }
