// Our own little pixel art: tab icons, map markers, the logo and the soil behind the page.
const COLORS = {
  k: '#0b0d10', w: '#f1f0e8', g: '#6fd66a', G: '#3e8f3b', y: '#ffcf4d', r: '#ff6f61', v: '#b98cff', V: '#5b34a8',
  s: '#a8aebb', S: '#5a6272', b: '#8a6242', B: '#5d412c', c: '#62d8e8'
}

const ART = {
  flag: ['kk......', 'kgggg...', 'kggggggg', 'kgggggg.', 'kggg....', 'k.......', 'k.......', 'kkk.....'],
  map: ['kkk..kkk', 'kwwkkwwk', 'kwgwwgwk', 'kwggggwk', 'kwwggwwk', 'kwwwrgwk', 'kkkwwkkk', '...kk...'],
  skull: ['.wwwwww.', 'wwwwwwww', 'wkkwwkkw', 'wkkwwkkw', 'wwwkkwww', '.wwwwww.', '.wkwkwk.', '........'],
  bag: ['..kkkk..', '.kB..Bk.', 'kbbbbbbk', 'kbbbbbbk', 'kbyyyybk', 'kbbyybbk', 'kbbbbbbk', '.kkkkkk.'],
  bubble: ['.wwwwww.', 'wwwwwwww', 'wkwkwkww', 'wwwwwwww', '.wwwwww.', '..ww....', '.ww.....', '........'],
  bars: ['......yy', '......yy', '...gg.yy', '...gg.yy', 'cc.gg.yy', 'cc.gg.yy', 'cc.gg.yy', 'kkkkkkkk'],
  portal: ['kkkkkkkk', 'kkvvvvkk', 'kkvVvvkk', 'kkvvVvkk', 'kkVvvvkk', 'kkvvvVkk', 'kkvvvvkk', 'kkkkkkkk'],
  fortress: ['yk.yy.ky', 'yyyyyyyy', 'yyyyyyyy', '.yykkyy.', '.yykkyy.', '.yyyyyy.', 'yyykkyyy', 'yyykkyyy'],
  death: ['.rrrrrr.', 'rrrrrrrr', 'rkkrrkkr', 'rkkrrkkr', 'rrrkkrrr', '.rrrrrr.', '.rkrkrk.', '........'],
  bot: ['kkkkkkkk', 'kggggggk', 'kgwwwwgk', 'kgkwwkgk', 'kgwwwwgk', 'kgwkkwgk', 'kggggggk', 'kkkkkkkk']
}

const cache = {}
function art (name) {
  if (cache[name]) return cache[name]
  const canvas = Object.assign(document.createElement('canvas'), { width: 8, height: 8 })
  const g = canvas.getContext('2d')
  ART[name].forEach((line, y) => [...line].forEach((c, x) => {
    if (!COLORS[c]) return
    g.fillStyle = COLORS[c]
    g.fillRect(x, y, 1, 1)
  }))
  cache[name] = canvas
  return canvas
}

// enlarged without smoothing, so it can be used as an ordinary picture
const urls = {}
function artUrl (name) {
  if (!urls[name]) {
    const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 64 })
    const g = canvas.getContext('2d')
    g.imageSmoothingEnabled = false
    g.drawImage(art(name), 0, 0, 64, 64)
    urls[name] = canvas.toDataURL()
  }
  return urls[name]
}

// a tile of speckled squares; the same seed gives the same pattern
function speckle (colors, size, pixel, seed = 7) {
  const canvas = Object.assign(document.createElement('canvas'), { width: size * pixel, height: size * pixel })
  const g = canvas.getContext('2d')
  let n = seed
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      n = (n * 48271) % 2147483647
      g.fillStyle = colors[n % colors.length]
      g.fillRect(x * pixel, y * pixel, pixel, pixel)
    }
  }
  return canvas
}

function decorate () {
  const soil = speckle(['#191c22', '#1b1f25', '#1d2128', '#171a1f'], 16, 4)
  document.documentElement.style.setProperty('--soil', `url(${soil.toDataURL()})`)
  document.querySelectorAll('[data-icon]').forEach((node) => { node.style.backgroundImage = `url(${artUrl(node.dataset.icon)})` })
  document.getElementById('logo').style.backgroundImage = `url(${artUrl('bot')})`
}

module.exports = { art, artUrl, speckle, decorate }
