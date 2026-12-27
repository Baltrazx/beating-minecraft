// The free camera, in two ways of steering it: dragging (turn, pan and zoom around a point) and,
// with F, mouse look as in the game, with the pointer locked. In both it flies with WASD, Space and
// Shift, and unless unpinned it moves along with the bot.
const THREE = require('three')
const { OrbitControls } = require('three/addons/controls/OrbitControls.js')
const { settings } = require('../settings')

const keys = new Set()
window.addEventListener('keydown', (e) => !e.ctrlKey && !e.metaKey && keys.add(e.code))
window.addEventListener('keyup', (e) => keys.delete(e.code))
window.addEventListener('blur', () => keys.clear())

const SENSITIVITY = 0.0025
const LIMIT = Math.PI / 2 - 0.01

// cameras of views that are gone, by bot: a tile scrolled out of sight or rebuilt after a lost
// connection comes back to the same place
const saved = new Map()

class FreeCamera {
  constructor (camera, element, bot) {
    this.camera = camera
    this.element = element
    this.bot = bot
    this.active = false
    this.speed = 20
    this.anchor = null // where the bot was when the camera last followed
    this.world = null // the world the camera's position belongs to
    this.reach = 14 // distance to the point dragging turns around, kept across mouse look
    this.euler = new THREE.Euler(0, 0, 0, 'YXZ')
    this.controls = new OrbitControls(camera, element)
    this.controls.enabled = false

    this.move = (e) => {
      if (!this.looking) return
      this.euler.setFromQuaternion(camera.quaternion)
      this.euler.y -= e.movementX * SENSITIVITY
      this.euler.x = Math.max(-LIMIT, Math.min(LIMIT, this.euler.x - e.movementY * SENSITIVITY))
      this.euler.z = 0
      camera.quaternion.setFromEuler(this.euler)
    }
    this.wheel = (e) => {
      if (!this.looking) return
      e.preventDefault()
      this.speed = Math.max(4, Math.min(160, this.speed * (e.deltaY > 0 ? 1 / 1.3 : 1.3)))
      element.dispatchEvent(new CustomEvent('flyspeed', { bubbles: true, detail: Math.round(this.speed) }))
    }
    this.changed = () => {
      const looking = this.looking
      if (looking === this.was) return
      this.was = looking
      keys.clear()
      if (!looking) this.drag()
      element.dispatchEvent(new CustomEvent('mouselook', { bubbles: true, detail: looking }))
    }
    document.addEventListener('mousemove', this.move)
    document.addEventListener('pointerlockchange', this.changed)
    element.addEventListener('wheel', this.wheel, { passive: false })

    const before = saved.get(bot)
    if (before) {
      this.world = before.world
      this.anchor = before.anchor
      this.speed = before.speed
      camera.position.fromArray(before.position)
      this.controls.target.fromArray(before.target)
    }
  }

  get looking () {
    return document.pointerLockElement === this.element
  }

  // F: mouse look and back. Esc is the browser's own way of releasing the lock.
  toggle () {
    if (this.looking) return document.exitPointerLock()
    if (!this.active || !this.element.requestPointerLock) return
    this.reach = Math.max(4, this.camera.position.distanceTo(this.controls.target))
    this.controls.enabled = false
    // refused for a moment after Esc, and where there is no mouse
    const refused = () => { this.controls.enabled = this.active }
    try {
      this.element.requestPointerLock()?.catch(refused)
    } catch {
      refused()
    }
  }

  // back to dragging, turning around a point in front of the camera
  drag () {
    if (!this.active) return
    this.camera.getWorldDirection(this.controls.target).multiplyScalar(this.reach).add(this.camera.position)
    this.controls.enabled = true
  }

  // above and behind the bot
  place (eye) {
    this.anchor = eye.clone()
    this.controls.target.copy(eye)
    this.camera.position.set(eye.x, eye.y + 12.4, eye.z + 14)
    this.camera.up.set(0, 1, 0)
    if (!this.looking) this.controls.update()
    else this.camera.lookAt(eye)
  }

  enable (on) {
    this.active = on
    this.controls.enabled = on && !this.looking
    if (!on && this.looking) document.exitPointerLock()
  }

  // a camera position is only good in the world it was chosen in
  enter (world) {
    if (world === this.world) return
    this.world = world
    this.anchor = null
  }

  // eye: of the bot; hovered: the keys are for this view
  update (dt, eye, hovered) {
    if (!this.anchor) this.place(eye)
    else if (settings.follow) {
      // walking, teleports and respawns alike: the offset to the bot stays
      const step = eye.clone().sub(this.anchor)
      this.camera.position.add(step)
      this.controls.target.add(step)
    }
    this.anchor.copy(eye)
    if (hovered || this.looking) this.fly(dt)
    if (!this.looking) this.controls.update()
  }

  fly (dt) {
    const yaw = this.euler.setFromQuaternion(this.camera.quaternion).y
    const forward = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw))
    const right = new THREE.Vector3(-forward.z, 0, forward.x)
    const move = new THREE.Vector3()
    if (keys.has('KeyW') || keys.has('ArrowUp')) move.add(forward)
    if (keys.has('KeyS') || keys.has('ArrowDown')) move.sub(forward)
    if (keys.has('KeyD')) move.add(right)
    if (keys.has('KeyA')) move.sub(right)
    if (keys.has('Space')) move.y += 1
    if (keys.has('ShiftLeft') || keys.has('ShiftRight')) move.y -= 1
    move.multiplyScalar(dt * this.speed)
    this.camera.position.add(move)
    this.controls.target.add(move)
  }

  // what the server should send chunks around: the point looked at, or oneself in mouse look
  get centre () {
    return this.looking ? this.camera.position : this.controls.target
  }

  dispose () {
    if (this.anchor) saved.set(this.bot, { world: this.world, anchor: this.anchor, speed: this.speed, position: this.camera.position.toArray(), target: this.controls.target.toArray() })
    this.enable(false)
    this.controls.dispose()
    document.removeEventListener('mousemove', this.move)
    document.removeEventListener('pointerlockchange', this.changed)
    this.element.removeEventListener('wheel', this.wheel)
  }
}

// flying with touch: buttons that press the same keys; `pressed` is told first
function flyPad (pressed) {
  const pad = document.createElement('div')
  pad.className = 'pad'
  for (const [label, code, title] of [['▲', 'KeyW', 'Forward'], ['▼', 'KeyS', 'Back'], ['◀', 'KeyA', 'Left'], ['▶', 'KeyD', 'Right'], ['⤒', 'Space', 'Up'], ['⤓', 'ShiftLeft', 'Down']]) {
    const key = Object.assign(document.createElement('button'), { type: 'button', textContent: label, ariaLabel: `Fly ${title.toLowerCase()}` })
    const send = (type) => window.dispatchEvent(new KeyboardEvent(type, { code }))
    key.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      pressed?.()
      send('keydown')
    })
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) key.addEventListener(type, () => send('keyup'))
    // a long press must not open a menu or select the arrow
    key.addEventListener('contextmenu', (e) => e.preventDefault())
    pad.append(key)
  }
  return pad
}

module.exports = { FreeCamera, flyPad }
