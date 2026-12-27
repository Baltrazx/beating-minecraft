// The picture of one bot: its surroundings, everything moving in them and the camera.
const THREE = require('three')
const { blockMaterials } = require('../terrain/materials')
const { useAssets } = require('../assets')
const { onChange } = require('../changes')
const { Terrain } = require('../terrain/terrain')
const { Actor } = require('../entities/entities')
const { useHand } = require('../entities/items')
const { Hands } = require('../entities/hands')
const { perf } = require('../ui/perf')
const { Overlays } = require('./overlays')
const { Clock, turn } = require('./track')
const { settings } = require('../settings')
const { FreeCamera } = require('./camera')
const { Sky } = require('./sky')
const { Cinematic } = require('./cinematic')
const { skinFor } = require('../entities/skins')
const { seatForward } = require('../entities/boats')
const { Maps } = require('../entities/maps')
const { Signs } = require('../terrain/signs')

const EYE = 1.62
const SNEAK_EYE = 1.27
// mobs: only on columns that are drawn, and no more than the nearest so many, up to this far away
const MOB_RANGE = 256
const MOB_LIMIT = 120
// chunks: how far the free camera has to be from the bot before the picture is loaded around it
const AWAY = 2

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
const rgb = (hex) => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]
const DAY = rgb(0x8fb8ff)
const NIGHT = rgb(0x0a0f1f)
const DUSK = rgb(0xd9805a)

// how bright the sky is and what colour, for a dimension and time of day
function sky (dimension, time, rain) {
  if (dimension === 'the_nether') return { color: rgb(0x330808), daylight: 1, ambient: 0.5 }
  if (dimension === 'the_end') return { color: rgb(0x0b0814), daylight: 1, ambient: 0.55 }
  const t = time ?? 6000
  const day = t < 12000 ? 1 : t < 13800 ? 1 - (t - 12000) / 1800 : t < 22200 ? 0 : (t - 22200) / 1800
  let color = mix(NIGHT, DAY, day)
  const dusk = Math.max(0, 1 - Math.abs(day - 0.45) * 2.4)
  color = mix(color, DUSK, dusk * 0.45)
  if (rain) color = mix(color, rgb(0x5a6272), 0.6 * day)
  return { color, daylight: (0.28 + 0.72 * day) * (rain ? 0.85 : 1), ambient: 0.06 }
}

const eyeVector = new THREE.Vector3()
const offset = new THREE.Vector3()
const scratch = new THREE.Vector3()
const stand = new THREE.Vector3()

class View {
  // element: what receives the mouse
  constructor (assets, bot, element) {
    this.assets = assets
    this.bot = bot
    this.element = element
    this.mode = 'third'
    this.zoom = 5
    this.incoming = new Map() // built columns waiting for upload
    this.actors = new Map()
    this.cracked = new Map() // entity id -> mesh, blocks others are digging
    this.clock = new Clock()
    this.state = null
    this.connected = false
    this.world = null
    this.known = false // a position of the bot has arrived
    this.dead = false

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color()
    this.haze = new THREE.Fog(0x000000, 50, 90)
    this.scene.fog = this.haze
    this.uniforms = { daylight: { value: 1 }, ambient: { value: 0.06 }, time: { value: 0 }, fogColor: { value: new THREE.Vector3() }, fogNear: { value: 50 }, fogFar: { value: 90 }, cutFrom: { value: new THREE.Vector3() }, cutTo: { value: new THREE.Vector3() } }
    this.materials = new Map() // stamp of the pictures -> materials, see assets.js
    this.terrain = new Terrain(this.scene, (stamp) => this.materialsOf(stamp))
    this.quiet = onChange(() => this.refresh())
    this.camera = new THREE.PerspectiveCamera(75, 1, 0.05, 1000)
    this.camera.rotation.order = 'YXZ'
    this.look = { yaw: 0, pitch: 0 }
    this.eyeY = 0
    this.step = 0 // what is left of a step up or down that the camera still has to follow
    this.ground = null // { y, on } of the last picture
    this.eyeHeight = EYE
    this.steadyY = 0 // the height the free camera follows: not every jump
    this.backed = 5
    this.cinematic = new Cinematic()
    this.shotName = null // of the cinematic camera

    this.maps = new Maps()
    this.signs = new Signs(this.scene)
    this.self = new Actor(assets, { id: -1, name: 'player' })
    this.sky = new Sky(this.scene)
    this.away = null // chunk the server sends columns around instead of the bot's
    this.awayAt = 0
    this.missingSince = null
    this.self.object.visible = false
    this.scene.add(this.self.object)
    this.crackTextures = this.loadCracks()
    this.crack = this.createCrack()
    this.overlays = new Overlays(this.scene, this)

    this.hands = new Hands(assets, this.self)

    this.free = new FreeCamera(this.camera, element, bot)
    this.notice = document.createElement('div')
    this.notice.textContent = 'The bot has not been here: only visited places can be shown'
    this.notice.hidden = true
    this.notice.style.cssText = 'position:absolute;left:50%;top:42%;transform:translate(-50%,-50%);padding:4px 10px;max-width:80%;text-align:center;background:rgba(0,0,0,.65);color:#fff;font:13px system-ui,sans-serif;border-radius:4px;pointer-events:none'
    element.append(this.notice)
    this.wheel = (e) => {
      if (this.mode !== 'third') return
      e.preventDefault()
      this.zoom = Math.min(20, Math.max(2, this.zoom + Math.sign(e.deltaY)))
    }
    element.addEventListener('wheel', this.wheel, { passive: false })
  }

  materialsOf (stamp) {
    if (!this.materials.has(stamp)) {
      const look = this.assets.looks.get(stamp)
      look.users.add(this)
      this.materials.set(stamp, blockMaterials(look, this.uniforms))
    }
    return this.materials.get(stamp)
  }

  // the materials of pictures no column shows any more
  tidy (all) {
    for (const [stamp, sets] of this.materials) {
      if (!all && (stamp === this.assets.look.stamp || this.terrain.shows(stamp))) continue
      for (const set of Object.values(sets)) Object.values(set).forEach((material) => material.dispose())
      this.materials.delete(stamp)
      this.assets.release(this.assets.looks.get(stamp), this)
    }
  }

  // The server has other pictures. The ground follows column by column as it is built again, here
  // only what holds blocks and items.
  refresh () {
    for (const actor of [this.self, ...this.actors.values()]) actor.refresh()
    this.hands.refresh()
    if (this.state) this.setState(this.state)
  }

  setMode (mode) {
    const entering = mode === 'free' && this.mode !== 'free'
    this.mode = mode
    this.free.enable(mode === 'free')
    this.element.style.touchAction = mode === 'free' ? 'none' : ''
    // coming from another camera: above the bot again
    if (entering && this.moded) this.free.anchor = null
    this.moded = true
    if (mode !== 'free') this.notice.hidden = true
    if (mode === 'cine') this.cinematic.reset()
    else this.shotName = null
  }

  // ---- what arrives ----
  connect () {
    if (this.connected) return
    this.connected = true
    this.world = this.assets.workers.open(this.bot, (data) => this.geometry(data), { distance: settings.distance, cull: settings.cull, greedy: settings.greedy })
    const url = new URL(`ws/live?bot=${encodeURIComponent(this.bot)}`, location.href)
    url.protocol = url.protocol.replace('http', 'ws')
    const open = () => {
      this.socket = new WebSocket(url)
      this.socket.onmessage = ({ data }) => {
        perf.bytes(data.length)
        this.message(JSON.parse(data))
      }
      this.socket.onclose = () => {
        if (!this.connected) return
        // whatever was moving is unknown now, and a restarted server counts afresh
        this.forget()
        this.generation = undefined
        this.retry = setTimeout(open, 2000)
      }
    }
    open()
  }

  // without a server: the caller feeds this.world and message() itself
  open (moves) {
    this.connected = this.offline = true
    this.world = this.assets.workers.open(this.bot, (data) => this.geometry(data), { distance: settings.distance, cull: settings.cull, greedy: settings.greedy }, true, moves)
  }

  disconnect () {
    if (!this.connected) return
    this.connected = false
    clearTimeout(this.retry)
    this.socket?.close()
    this.world.close()
    this.world = null
    this.away = null
    this.reset()
  }

  // a new render distance or other settings of the geometry
  reconnect () {
    if (!this.connected || this.offline) return
    this.disconnect()
    this.connect()
  }

  forget () {
    for (const id of [...this.actors.keys()]) this.removeActor(id)
    for (const id of [...this.cracked.keys()]) this.setCrack(id, null)
    this.self.track.samples.length = 0
    this.self.track.value = null
    this.clock.reset()
    this.digging = null
    this.overlays.clear()
  }

  reset () {
    this.incoming.clear()
    this.terrain.clear()
    this.signs.clear()
    this.forget()
    this.known = false
    this.chunk = null
    this.crack.visible = false
  }

  message (m) {
    if (m.t === 'world') {
      this.dimension = m.dimension
      if (m.assets !== undefined) useAssets(m.assets)
      if (m.generation !== this.generation) {
        this.forget()
        this.known = false
        this.self.revive()
      }
      this.generation = m.generation
      // a free camera keeps its place unless the world or dimension is another one
      if (m.world) this.free.enter(m.world)
    } else if (m.t === 'map') this.maps.set(m).catch((err) => console.error(err))
    else if (m.t === 'swing') this.actors.get(m.id)?.swing()
    else if (m.t === 'hurt') (m.id === -1 ? this.self : this.actors.get(m.id))?.hurt()
    else if (m.t === 'dead') (m.id === -1 ? this.self : this.actors.get(m.id))?.die()
    else if (m.t === 'alive') this.self.revive()
    else if (m.t === 'crack') this.setCrack(m.id, m.stage >= 0 ? [...m.p, (m.stage + 0.5) / 10] : null)
    else if (m.t === 'debug') this.overlays.set(m)
    else if (m.t === 'k') this.tick(m)
  }

  tick (m) {
    this.clock.sync(m.n)
    const time = m.n * 50
    if (m.reset) {
      for (const id of [...this.actors.keys()]) this.removeActor(id)
    }
    // the last value: on the ground, 1 or 0
    this.self.track.push(time, [...m.p, m.y, m.y, m.x, m.f & 1])
    this.sneaking = !!(m.f & 2)
    this.self.flags = { sneaking: this.sneaking, using: !!(m.f & 16), riding: !!m.v, sleeping: !!(m.f & 32), swimming: !!(m.f & 64), gliding: !!(m.f & 128) }
    if (m.s) this.self.swing()
    // while digging the arm keeps swinging
    if (m.d && performance.now() - this.self.swingAt > 300) this.self.swing()
    this.digging = m.d ?? null
    this.self.vehicle = m.v ?? null
    for (const info of m.a ?? []) {
      const actor = this.actors.get(info.id)
      if (actor) actor.describe(info)
      else {
        const next = new Actor(this.assets, info, this.maps)
        this.actors.set(info.id, next)
        next.object.visible = false
        this.scene.add(next.object)
      }
    }
    for (const [id, x, y, z, body, head, pitch] of m.e ?? []) this.actors.get(id)?.track.push(time, [x, y, z, body, head, pitch])
    for (const id of m.g ?? []) this.removeActor(id)
    const cx = Math.floor(m.p[0] / 16)
    const cz = Math.floor(m.p[2] / 16)
    if (this.chunk?.[0] !== cx || this.chunk?.[1] !== cz) {
      this.chunk = [cx, cz]
      this.world?.focus(cx, cz)
    }
  }

  removeActor (id) {
    const actor = this.actors.get(id)
    if (!actor) return
    actor.dispose()
    this.actors.delete(id)
    this.setCrack(id, null)
  }

  // the bot's own items, from its state
  setState (state) {
    this.state = state
    const name = (i) => i?.name ?? null
    const rebuilt = this.self.wearSkin(state.uuid, state.skin)
    this.hands.wear(skinFor(state), rebuilt)
    const main = name(state.hotbar?.[state.held])
    const off = name(state.offhand)
    this.self.dress(main, off, (state.armor ?? []).map(name))
    this.spectating = state.mode === 'spectator' // has neither a body nor hands
    this.hands.set(main, off, !!state.hotbar?.[state.held]?.charged)
  }

  // ---- geometry from the worker ----
  geometry (data) {
    if (data.type === 'signs') return this.signs.set(data)
    if (data.type === 'clear') {
      this.incoming.clear()
      this.signs.clear()
      return this.terrain.clear()
    }
    const key = `${data.x},${data.z}`
    if (data.type === 'remove') {
      this.incoming.delete(key)
      this.signs.remove(key)
      return this.terrain.remove(key)
    }
    this.incoming.set(key, data) // only the latest version of a column is worth uploading
  }

  // a few columns a picture: uploading them all at once is what makes a picture late
  upload () {
    let budget = 150000 // vertices
    for (const [key, data] of this.incoming) {
      if (budget <= 0) return
      // built for pictures that are still loading: what is there stays until then
      if (!this.assets.looks.has(data.stamp)) continue
      this.incoming.delete(key)
      this.terrain.set(data)
      for (const pass of ['solid', 'cutout', 'blend', 'skin']) budget -= data[pass] ? data[pass].pos.length / 4 : 0
    }
    if (this.materials.size > 1) this.tidy()
  }

  // how far the camera can back away before it would end up inside a block
  room (from, direction, length) {
    for (let d = 0.2; d < length + 0.3; d += 0.1) {
      if (this.terrain.solidAt(Math.floor(from.x + direction.x * d), Math.floor(from.y + direction.y * d), Math.floor(from.z + direction.z * d))) {
        return Math.max(0.3, d - 0.35)
      }
    }
    return Infinity
  }

  // is something in the way between the camera and the bot?
  hidden (eye) {
    const from = this.camera.position
    const length = from.distanceTo(eye)
    for (const lift of [0, -0.7]) {
      for (let d = 0; d < length - 0.5; d += 0.25) {
        scratch.copy(eye).sub(from).multiplyScalar(d / length).add(from)
        if (this.terrain.solidAt(Math.floor(scratch.x), Math.floor(scratch.y + lift), Math.floor(scratch.z))) return true
      }
    }
    return false
  }

  loadCracks () {
    const loader = new THREE.TextureLoader()
    return Array.from({ length: 10 }, (_, n) => {
      const texture = loader.load(`assets/destroy/destroy_stage_${n}.png`)
      texture.magFilter = THREE.NearestFilter
      texture.minFilter = THREE.NearestFilter
      texture.colorSpace = THREE.SRGBColorSpace
      return texture
    })
  }

  createCrack () {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1.004, 1.004, 1.004), new THREE.MeshBasicMaterial({
      map: this.crackTextures[0],
      // like the game: twice the product with what is behind, so cracks darken lit and unlit blocks alike
      transparent: true,
      depthWrite: false,
      alphaTest: 0.1,
      fog: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.DstColorFactor,
      blendDst: THREE.SrcColorFactor
    }))
    mesh.visible = false
    this.scene.add(mesh)
    return mesh
  }

  showCrack (mesh, stage) {
    mesh.visible = !!stage
    if (!stage) return
    mesh.position.set(stage[0] + 0.5, stage[1] + 0.5, stage[2] + 0.5)
    mesh.material.map = this.crackTextures[Math.max(0, Math.min(9, Math.floor(stage[3] * 10)))]
  }

  // cracks of blocks that other players dig
  setCrack (id, stage) {
    let mesh = this.cracked.get(id)
    if (!stage) {
      mesh?.removeFromParent()
      this.cracked.delete(id)
      return
    }
    if (!mesh) this.cracked.set(id, mesh = this.createCrack())
    this.showCrack(mesh, stage)
  }

  // brightness of something standing at a point, as the terrain shader computes it
  brightness (position, light) {
    const at = this.terrain.lightAt(Math.floor(position.x), Math.floor(position.y + 0.5), Math.floor(position.z))
    if (!at) return 1
    const level = Math.max(at[0] / 15 * light.daylight, at[1] / 15)
    const ambient = this.uniforms.ambient.value
    return ambient + (1 - ambient) * level / (4 - 3 * level)
  }

  // ---- every picture ----
  update (dt, now, aspect, hovered) {
    this.upload()
    const time = this.clock.now()
    const self = this.self
    self.update(time, dt)
    const value = self.track.value

    const state = this.state
    const light = sky(this.dimension ?? state?.dimension, state?.time, state?.rain)
    const color = light.color
    this.scene.background.setRGB(color[0], color[1], color[2], THREE.SRGBColorSpace)
    this.haze.color.copy(this.scene.background)
    this.uniforms.fogColor.value.set(color[0], color[1], color[2])
    // no haze from above: the free camera is often further away than it reaches
    const free = this.mode === 'free'
    this.haze.near = settings.distance * 10
    this.haze.far = settings.distance * 16
    this.uniforms.fogNear.value = free ? 1000 : this.haze.near
    this.uniforms.fogFar.value = free ? 1001 : this.haze.far
    this.scene.fog = free ? null : this.haze
    this.uniforms.daylight.value = light.daylight
    this.uniforms.ambient.value = settings.fullbright ? 1 : light.ambient
    this.uniforms.time.value = now / 1000

    self.cast = false
    const ridden = new Set()
    for (const actor of this.actors.values()) {
      if (actor.info.name === 'fishing_bobber') self.cast = true
      if (actor.vehicle != null) ridden.add(actor.vehicle)
    }
    if (self.vehicle != null) ridden.add(self.vehicle)
    const shown = []
    for (const [id, actor] of this.actors) {
      actor.ridden = ridden.has(id)
      // the dead are taken away after a second: one that stays is a new life under the old number
      if (actor.diedAt && now - actor.diedAt > 3000) actor.revive()
      actor.update(time, dt)
      // only where the ground is drawn, so they go with the columns they stand on
      const at = actor.object.position
      const far = at.distanceToSquared(this.camera.position)
      actor.object.visible = !!actor.track.value && !actor.invisible && far < MOB_RANGE * MOB_RANGE && this.terrain.columns.has(`${Math.floor(at.x / 16)},${Math.floor(at.z / 16)}`)
      if (actor.object.visible) shown.push([far, actor])
    }
    // every mob costs draw calls: of very many only the nearest
    if (shown.length > MOB_LIMIT) for (const [, actor] of shown.sort((a, b) => a[0] - b[0]).slice(MOB_LIMIT)) actor.object.visible = false
    this.seat()
    for (const [, actor] of shown) if (actor.object.visible) actor.setLight(this.brightness(actor.object.position, light))
    self.setLight(this.brightness(self.object.position, light))

    if (this.camera.aspect !== aspect) {
      this.camera.aspect = aspect
      this.camera.updateProjectionMatrix()
    }
    if (!value) return
    const [x, y, z, yaw, , pitch] = value
    if (!this.known) {
      this.known = true
      this.look.yaw = yaw
      this.look.pitch = pitch
      this.eyeY = this.steadyY = y
      this.step = 0
      this.ground = null
    }

    this.showCrack(this.crack, this.digging)

    // the bot snaps its head around, the camera should not
    const ease = 1 - Math.exp(-dt * (this.mode === 'first' ? 16 : 4))
    this.look.yaw += turn(this.look.yaw, yaw) * ease
    this.look.pitch += (pitch - this.look.pitch) * ease
    // Only steps up and down (on the ground before and after) are eased. Jumps and falls are
    // followed exactly: easing them made the camera lag half a block behind a sprint-jumping bot.
    const grounded = value[6] === 1
    if (grounded && this.ground?.on && Math.abs(y - this.ground.y) <= 0.7) this.step = Math.max(-1, Math.min(1, this.step + this.ground.y - y))
    this.ground = { y, on: grounded }
    this.step *= Math.exp(-dt * 14)
    this.eyeY = y + this.step
    const height = self.flags?.sleeping ? 0.3 : self.flags?.swimming || self.flags?.gliding ? 0.4 : this.sneaking ? SNEAK_EYE : EYE
    this.eyeHeight += (height - this.eyeHeight) * (1 - Math.exp(-dt * 18))
    const eye = eyeVector.set(x, this.eyeY + this.eyeHeight, z)
    // the free camera stays level while the bot hops, and follows once it has landed elsewhere
    if (Math.abs(y - this.steadyY) > 1.5) this.steadyY += y - this.steadyY - Math.sign(y - this.steadyY) * 1.5
    if (grounded) this.steadyY += (y - this.steadyY) * (1 - Math.exp(-dt * 8))

    self.object.visible = this.mode !== 'first' && !this.spectating && (!free || this.terrain.columns.has(`${Math.floor(x / 16)},${Math.floor(z / 16)}`))
    let cut = false
    if (this.mode === 'first') {
      this.camera.position.copy(eye)
      this.camera.rotation.set(this.look.pitch, this.look.yaw, 0)
    } else if (this.mode === 'third') {
      // stay behind the bot: following its full pitch would look straight down while it digs
      const tilt = Math.max(-0.45, Math.min(0.3, this.look.pitch))
      offset.set(Math.sin(this.look.yaw) * Math.cos(tilt), -Math.sin(tilt), Math.cos(this.look.yaw) * Math.cos(tilt)).multiplyScalar(this.zoom)
      offset.y += 0.6
      const length = offset.length()
      const direction = offset.normalize()
      // with the cutaway the camera keeps its distance and looks through walls; without it, it
      // comes in quickly when a wall is between, and goes out again gently
      const wanted = settings.cutaway ? length : Math.min(length, this.room(eye, direction, length))
      this.backed += (wanted - this.backed) * (1 - Math.exp(-dt * (wanted < this.backed ? 25 : 3)))
      this.camera.position.copy(eye).addScaledVector(direction, this.backed)
      this.camera.lookAt(eye)
      // no room behind: better to see nothing of the bot than the inside of its head
      if (this.backed < 0.9) self.object.visible = false
      cut = settings.cutaway && this.hidden(eye)
    } else if (this.mode === 'cine') {
      const shot = this.cinematic.frame((x, y, z) => this.terrain.bodyAt(x, y, z), [eye.x, eye.y, eye.z], now / 1000, dt)
      this.shotName = shot.name
      this.camera.position.fromArray(shot.position)
      // no room to look from outside: through the bot's eyes then
      if (shot.close) {
        this.camera.position.copy(eye)
        this.camera.rotation.set(this.look.pitch, this.look.yaw, 0)
        self.object.visible = false
      } else this.camera.lookAt(eye)
    } else {
      // follows the bot's feet: crouching does not move the camera
      this.free.update(dt, stand.set(x, this.steadyY + EYE, z), hovered)
      // from far away there is nothing to cut open
      cut = settings.cutaway && this.camera.position.distanceToSquared(eye) < 96 * 96 && this.hidden(eye)
    }
    this.uniforms.cutFrom.value.copy(this.camera.position)
    this.uniforms.cutTo.value.copy(eye)
    this.terrain.setCut(cut)
    // behind a wall cut open underground there is only rock, not the sky
    const buried = cut && (this.terrain.lightAt(Math.floor(eye.x), Math.floor(eye.y), Math.floor(eye.z))?.[0] ?? 15) < 4
    if (buried) this.scene.background.setRGB(0.045, 0.045, 0.06)
    this.camera.updateMatrixWorld()
    if ((this.dimension ?? state?.dimension) === 'overworld' && !buried) this.sky.update(dt, this.camera, this.terrain, state, light.daylight)
    else this.sky.hide()
    this.signs.update(this.terrain, (position) => this.brightness(position, light))
    this.follow(now, eye)
    const origin = (this.mode === 'cine' && self.object.visible) || (free && !this.terrain.solidAt(Math.floor(this.camera.position.x), Math.floor(this.camera.position.y), Math.floor(this.camera.position.z))) ? this.camera.position : eye
    // from high above, or through a cut wall, sections are visible that the flood would not reach
    // with the columns around the camera alone, there is no way from there to all of them
    this.terrain.cull(this.camera, origin, { useFrustum: settings.frustum, useOcclusion: settings.occlusion && !(free && (cut || this.away)) })
    this.overlays.update(dt, eye)
  }

  // tell the server where the free camera is, once it is away from the bot, and say so when there
  // is nothing to show there
  follow (now, eye) {
    let away = null
    let missing = false
    if (this.mode === 'free') {
      const at = this.free.centre
      const cx = Math.floor(at.x / 16)
      const cz = Math.floor(at.z / 16)
      // with some slack, so that it does not switch back and forth at the edge
      if (Math.max(Math.abs(cx - Math.floor(eye.x / 16)), Math.abs(cz - Math.floor(eye.z / 16))) > (this.away ? AWAY - 1 : AWAY)) away = [cx, cz]
      missing = !this.terrain.columns.has(`${cx},${cz}`)
    }
    if (String(away) !== String(this.away) && (now - this.awayAt > 300 || this.mode !== 'free')) {
      this.away = away
      this.awayAt = now
      this.world?.camera(away)
    }
    // columns take a moment to arrive
    this.missingSince = missing ? this.missingSince ?? now : null
    this.notice.hidden = !missing || now - this.missingSince < 2000
  }

  // who sits on something sits where that is
  seat () {
    const riders = new Map() // vehicle -> riders so far
    const everyone = [this.self, ...this.actors.values()]
    const count = (id) => everyone.filter((a) => a.vehicle === id).length
    for (const actor of everyone) {
      const vehicle = actor.vehicle == null ? null : this.actors.get(actor.vehicle)
      if (!vehicle?.track.value) continue
      const n = riders.get(actor.vehicle) ?? 0
      riders.set(actor.vehicle, n + 1)
      actor.object.position.copy(vehicle.object.position)
      actor.object.position.y += vehicle.seat - 0.6
      if (/_(boat|raft)$/.test(vehicle.info.name)) {
        const yaw = vehicle.object.rotation.y
        const forward = seatForward(vehicle.info.name, n, count(actor.vehicle))
        actor.object.position.x -= Math.sin(yaw) * forward
        actor.object.position.z -= Math.cos(yaw) * forward
        // sitting in a boat, facing ahead
        actor.bodyYaw = yaw
        if (actor.model) actor.object.rotation.y = yaw
      }
    }
  }

  render (renderer, aspect) {
    renderer.render(this.scene, this.camera)
    if (this.mode !== 'first' || this.spectating || !this.state) return
    const now = performance.now()
    const since = (now - this.self.swingAt) / 300
    const [main, off] = this.hands.wanted
    const hand = useHand(main, off, this.self.flags?.using)
    this.hands.update(now, aspect, since < 1 ? since : 0, hand == null ? null : { hand, ticks: (now - this.self.useSince) / 50 }, this.self.cast)
    const clear = renderer.autoClear
    renderer.autoClear = false
    renderer.clearDepth()
    renderer.render(this.hands.scene, this.hands.camera)
    renderer.autoClear = clear
  }

  // screen position of a point of the world within the view, or null behind the camera
  project (point, width, height) {
    const p = point.clone().project(this.camera)
    return p.z < 1 ? { x: (p.x + 1) / 2 * width, y: (1 - p.y) / 2 * height, inside: Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05 } : null
  }

  dispose () {
    this.disconnect()
    this.free.dispose()
    this.sky.dispose()
    this.notice.remove()
    this.element.removeEventListener('wheel', this.wheel)
    this.overlays.dispose()
    this.self.dispose()
    this.signs.clear()
    this.maps.dispose()
    this.quiet()
    this.tidy(true)
  }
}

// One WebGL context for the whole page. `adapt` keeps the frame rate up on slow graphics by
// drawing fewer pixels.
function createRenderer () {
  // no smoothing of edges: it costs the most exactly where graphics are slow
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' })
  // phones report 3 and would have to draw nine times the pixels
  const best = Math.min(1.5, window.devicePixelRatio || 1)
  renderer.setPixelRatio(settings.scale || best)
  let slow = 0
  let fast = 0
  let average = 16
  renderer.adapt = (ms) => {
    if (settings.scale) return
    average += (Math.min(200, ms) - average) * 0.05
    // counted in time, not pictures: the slower it is, the longer sixty pictures would take
    slow = average > 24 ? slow + ms : 0
    fast = average < 17.5 ? fast + ms : 0
    const ratio = renderer.getPixelRatio()
    const next = slow > 2000 ? Math.max(0.5, ratio - 0.25) : fast > 10000 ? Math.min(best, ratio + 0.25) : ratio
    if (next === ratio) return
    slow = fast = 0
    renderer.setPixelRatio(next)
  }
  return renderer
}

module.exports = { View, createRenderer }
