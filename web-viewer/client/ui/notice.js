// A small line at the bottom while the server makes pictures for blocks it has none for.
const { el } = require('./ui')
const { useAssets } = require('../assets')

let node = null

// m: { stamp, building } from the server
function assetNews ({ stamp, building }) {
  useAssets(stamp)
  if (building && !node) {
    node = el('div', { textContent: 'Making pictures for new blocks …' })
    node.style.cssText = 'position:fixed;left:50%;bottom:8px;transform:translateX(-50%);padding:2px 10px;background:rgba(0,0,0,.6);color:#ccc;font:11px system-ui,sans-serif;border-radius:9px;pointer-events:none;z-index:5'
    document.body.append(node)
  } else if (!building && node) {
    node.remove()
    node = null
  }
}

module.exports = { assetNews }
