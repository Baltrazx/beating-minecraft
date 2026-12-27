// The overworld's sky: sun, moon, stars, a flat layer of clouds, and rain or snow. A handful of
// draw calls, textures from the client. Everything travels with the camera.
const THREE = require('three')

const loader = new THREE.TextureLoader()
const textures = new Map()
function texture (file, repeat) {
  if (!textures.has(file)) {
    const map = loader.load(`assets/game/environment/${file}.png`)
    map.magFilter = map.minFilter = THREE.NearestFilter
    map.generateMipmaps = false
    map.colorSpace = THREE.SRGBColorSpace
    if (repeat) map.wrapS = map.wrapT = THREE.RepeatWrapping
    textures.set(file, map)
  }
  return textures.get(file)
}

const MOONS = ['full_moon', 'waning_gibbous', 'third_quarter', 'waning_crescent', 'new_moon', 'waxing_crescent', 'first_quarter', 'waxing_gibbous']
const CLOUD_HEIGHT = 192.33
const CLOUD_PIXEL = 12 // blocks
const CLOUD_SIZE = 768
const RAIN_RADIUS = 8
const RAIN_QUADS = (RAIN_RADIUS * 2 + 1) ** 2

// behind everything: drawn first, without depth, adding light
const celestial = (options) => ({ blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, fog: false, ...options })

function body (map, size) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial(celestial({ map })))
  mesh.renderOrder = -10
  return mesh
}

function createStars () {
  const positions = []
  let seed = 10842
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  while (positions.length < 900 * 3) {
    const v = new THREE.Vector3(random() * 2 - 1, random() * 2 - 1, random() * 2 - 1)
    const length = v.length()
    if (length < 1 && length > 0.1) positions.push(...v.multiplyScalar(420 / length).toArray())
  }
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  const stars = new THREE.Points(geometry, new THREE.PointsMaterial(celestial({ color: 0xffffff, size: 1.5, sizeAttenuation: false })))
  stars.renderOrder = -10
  stars.frustumCulled = false
  return stars
}

function createClouds () {
  const geometry = new THREE.PlaneGeometry(CLOUD_SIZE, CLOUD_SIZE, 8, 8).rotateX(-Math.PI / 2)
  // fading out towards the edge
  const position = geometry.attributes.position
  const colors = []
  for (let i = 0; i < position.count; i++) {
    const far = Math.hypot(position.getX(i), position.getZ(i)) / (CLOUD_SIZE / 2)
    colors.push(1, 1, 1, Math.max(0, Math.min(1, (1 - far) * 2)))
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4))
  // a texture of its own: the offset differs from view to view
  const map = loader.load('assets/game/environment/clouds.png')
  map.magFilter = map.minFilter = THREE.NearestFilter
  map.generateMipmaps = false
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.repeat.setScalar(CLOUD_SIZE / (256 * CLOUD_PIXEL))
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map, vertexColors: true, transparent: true, opacity: 0.75, alphaTest: 0.05, depthWrite: false, side: THREE.DoubleSide, fog: false }))
  mesh.frustumCulled = false
  return mesh
}

// a picture of rain or snow standing in every block column around the camera that is open to the sky
function createRain () {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(RAIN_QUADS * 12), 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(RAIN_QUADS * 8), 2))
  const index = []
  for (let n = 0; n < RAIN_QUADS; n++) index.push(n * 4, n * 4 + 1, n * 4 + 2, n * 4, n * 4 + 2, n * 4 + 3)
  geometry.setIndex(index)
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide }))
  mesh.frustumCulled = false
  return mesh
}

class Sky {
  constructor (scene) {
    this.group = new THREE.Group()
    this.wheel = new THREE.Group() // turns once a day
    this.sun = body(texture('celestial/sun'), 110)
    this.moon = body(texture('celestial/moon/full_moon'), 72)
    this.stars = createStars()
    this.sun.position.y = 400
    this.sun.rotation.x = Math.PI / 2
    this.moon.position.y = -400
    this.moon.rotation.x = -Math.PI / 2
    this.wheel.add(this.sun, this.moon, this.stars)
    this.clouds = createClouds()
    this.rain = createRain()
    this.group.add(this.wheel)
    scene.add(this.group, this.clouds, this.rain)
    this.time = null
    this.drift = 0
    this.built = ''
    this.hide()
  }

  hide () {
    this.group.visible = this.clouds.visible = this.rain.visible = false
  }

  // state: the bot's; daylight: 0.28 to 1
  update (dt, camera, terrain, state, daylight) {
    const reported = (state?.time ?? 6000) + 100 // it comes in steps of 200 ticks
    let diff = this.time === null ? Infinity : ((reported - this.time + 36000) % 24000) - 12000
    if (Math.abs(diff) > 600) this.time = reported
    else this.time += dt * 20 + diff * Math.min(1, dt / 4)
    const raining = !!state?.rain && state.precipitation !== 'none'
    const clear = state?.rain ? 0 : 1

    // the game's celestial angle: slower around noon and midnight
    const fraction = (((this.time / 24000 - 0.25) % 1) + 1) % 1
    const angle = (fraction * 2 + 0.5 - Math.cos(fraction * Math.PI) / 2) / 3 * Math.PI * 2
    this.group.visible = true
    this.group.position.copy(camera.position)
    this.wheel.rotation.z = angle
    this.sun.material.color.setScalar(clear)
    this.moon.material.color.setScalar(clear)
    const moon = texture(`celestial/moon/${MOONS[(state?.moon ?? 0) % 8]}`)
    this.moon.material.map = moon
    const night = Math.max(0, Math.min(1, 1 - (Math.cos(angle) * 2 + 0.25)))
    this.stars.material.color.setScalar(night * night * clear * 0.8)
    this.stars.visible = night > 0 && !!clear

    this.drift = (this.drift + dt * 0.6) % (256 * CLOUD_PIXEL)
    this.clouds.visible = true
    this.clouds.position.set(camera.position.x, CLOUD_HEIGHT, camera.position.z)
    const map = this.clouds.material.map
    const period = 256 * CLOUD_PIXEL
    // the pattern stays with the world while the plane travels with the camera
    const start = (v) => ((((v - CLOUD_SIZE / 2) / period) % 1) + 1) % 1
    map.offset.set(start(camera.position.x + this.drift), ((-(camera.position.z + CLOUD_SIZE / 2) / period) % 1 + 1) % 1)
    this.clouds.material.color.setScalar(daylight)

    this.rain.visible = raining
    if (raining) this.fall(dt, camera.position, terrain, state.precipitation === 'snow', daylight)
  }

  fall (dt, eye, terrain, snow, daylight) {
    const material = this.rain.material
    const map = texture(snow ? 'snow' : 'rain', true)
    if (material.map !== map) {
      material.map = map
      material.needsUpdate = true
    }
    map.offset.y = (map.offset.y + dt * (snow ? 0.25 : 3)) % 1
    material.color.setScalar(daylight)

    const cx = Math.floor(eye.x)
    const cy = Math.floor(eye.y)
    const cz = Math.floor(eye.z)
    const key = `${cx},${cy},${cz},${terrain.version}`
    if (key === this.built) return
    this.built = key
    const { position, uv } = this.rain.geometry.attributes
    let quads = 0
    for (let x = cx - RAIN_RADIUS; x <= cx + RAIN_RADIUS; x++) {
      for (let z = cz - RAIN_RADIUS; z <= cz + RAIN_RADIUS; z++) {
        const top = cy + 10
        let ground = top
        while (ground > cy - 16 && !terrain.solidAt(x, ground, z)) ground--
        const bottom = ground + 1
        // only where the sky is straight above
        if (bottom >= top || terrain.lightAt(x, bottom, z)?.[0] !== 15) continue
        // turned towards the camera
        const dx = x + 0.5 - eye.x
        const dz = z + 0.5 - eye.z
        const length = Math.hypot(dx, dz) || 1
        const sx = -dz / length / 2
        const sz = dx / length / 2
        position.array.set([x + 0.5 - sx, top, z + 0.5 - sz, x + 0.5 - sx, bottom, z + 0.5 - sz, x + 0.5 + sx, bottom, z + 0.5 + sz, x + 0.5 + sx, top, z + 0.5 + sz], quads * 12)
        const shift = ((x * 31 + z * 17) & 15) / 16
        uv.array.set([0, top / 4 + shift, 0, bottom / 4 + shift, 1, bottom / 4 + shift, 1, top / 4 + shift], quads * 8)
        quads++
      }
    }
    position.needsUpdate = uv.needsUpdate = true
    this.rain.geometry.setDrawRange(0, quads * 6)
  }

  dispose () {
    for (const object of [this.sun, this.moon, this.stars, this.clouds, this.rain]) {
      object.geometry.dispose()
      object.material.dispose()
    }
    this.clouds.material.map.dispose()
    this.group.removeFromParent()
    this.clouds.removeFromParent()
    this.rain.removeFromParent()
  }
}

module.exports = { Sky }
