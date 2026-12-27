// What all views share: textures, mob models, the item sheet and the block meshing workers.
const THREE = require('three')
const { perf } = require('./ui/perf')

const json = (url) => fetch(url).then((r) => r.json())

// layers of one size, stacked in one deflated file
async function arrayTexture (url, size, layers) {
  const response = await fetch(url)
  const stream = response.body.pipeThrough(new DecompressionStream('deflate'))
  const data = new Uint8Array(await new Response(stream).arrayBuffer())
  const texture = new THREE.DataArrayTexture(data, size, size, layers)
  texture.magFilter = THREE.NearestFilter
  // mipmaps keep distant blocks from shimmering
  texture.minFilter = THREE.NearestMipmapLinearFilter
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.generateMipmaps = true
  texture.anisotropy = 4
  texture.needsUpdate = true
  return texture
}

const loadImage = (src) => new Promise((resolve) => {
  const img = new Image()
  img.onload = () => resolve(img)
  img.onerror = () => resolve(null)
  img.src = src
})

// The workers build geometry; every view gets the results for its own id.
function createWorkers (count) {
  const views = new Map() // id -> { worker, handle }
  const blocks = new Map() // state id -> promise of geometry
  const pending = new Map()
  const workers = Array.from({ length: count }, () => {
    const worker = new Worker('worker.js')
    worker.load = 0
    worker.onmessage = ({ data }) => {
      if (data.type === 'block') pending.get(data.state)?.(data)
      else if (data.type === 'stat') perf.meshed(data)
      else views.get(data.id)?.handle(data)
    }
    return worker
  })
  let last = 0
  return {
    // offline: nothing comes from the server, the page feeds the columns itself (a replay)
    open (bot, handle, options, offline) {
      const id = ++last
      const worker = workers.reduce((a, b) => b.load < a.load ? b : a)
      worker.load++
      views.set(id, { worker, handle })
      const url = new URL(`ws/world?bot=${encodeURIComponent(bot)}`, location.href)
      url.protocol = url.protocol.replace('http', 'ws')
      url.searchParams.set('r', options.distance + 1) // the outermost ring only closes the borders
      worker.postMessage({ type: 'open', id, url: offline ? null : url.href, options })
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
      if (!blocks.has(state)) {
        blocks.set(state, new Promise((resolve) => {
          pending.set(state, resolve)
          workers[0].postMessage({ type: 'block', state })
        }))
      }
      return blocks.get(state)
    }
  }
}

let shared = null
function loadAssets () {
  shared ||= (async () => {
    const info = await json('assets/blocks-info.json')
    const [atlas, skins, mobs, icons, sheet, models, modelSheet, hanging] = await Promise.all([arrayTexture('assets/atlas.bin', 16, info.layers), arrayTexture('assets/skins.bin', 64, info.skins), json('assets/mobs.json'), json('assets/icons.json'), loadImage('assets/icons.png'), json('assets/items3d.json'), loadImage('assets/items3d.png'), json('assets/hanging.json')])
    const workers = createWorkers(Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 2)))
    return { atlas, skins, portal: info.portal, mobs, icons, sheet, models, modelSheet, hanging, workers }
  })()
  return shared
}

module.exports = { loadAssets, loadImage }
