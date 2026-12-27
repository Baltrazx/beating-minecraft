// The bot's own hands in first person, placed as the game places them: fixed to a camera of their
// own with its own field of view, drawn over the world so that they never stick in a wall.
// Camera coordinates: x right, y up, the view goes to -z; units are blocks.
const THREE = require('three')
const { buildItem, useKind, variantOf, entityBoxes } = require('./items')
const { modelMaterial } = require('./models')
const { skinFor } = require('./skins')

const temp = new THREE.Matrix4()
const DEG = Math.PI / 180
// the steps of the game's pose stack
class Pose {
  constructor () { this.m = new THREE.Matrix4() }
  reset () { this.m.identity(); return this }
  move (x, y, z) { this.m.multiply(temp.makeTranslation(x, y, z)); return this }
  x (degrees) { this.m.multiply(temp.makeRotationX(degrees * DEG)); return this }
  y (degrees) { this.m.multiply(temp.makeRotationY(degrees * DEG)); return this }
  z (degrees) { this.m.multiply(temp.makeRotationZ(degrees * DEG)); return this }
  scale (x, y, z) { this.m.multiply(temp.makeScale(x, y, z)); return this }
}

// the player's right or left arm with its sleeve, as the player model has it (y down)
function armMesh (left, skin) {
  const wide = skin.slim ? 3 : 4
  const pivot = [left ? 5 : -5, skin.slim ? 2.5 : 2, 0]
  const roll = (left ? -0.1 : 0.1)
  const cos = Math.cos(roll)
  const sin = Math.sin(roll)
  const at = [left ? -1 : 1 - wide, -2, -2]
  const geometry = entityBoxes(
    [{ at, size: [wide, 12, 4], uv: left ? [32, 48] : [40, 16] }, { at, size: [wide, 12, 4], uv: left ? [48, 48] : [40, 32], inflate: 0.25 }],
    64, 64, ([x, y, z]) => [pivot[0] + x * cos - y * sin, pivot[1] + x * sin + y * cos, pivot[2] + z])
  return new THREE.Mesh(geometry, modelMaterial(`assets/${skin.texture}`))
}

const EQUIP = 8 // per second: a changed item goes down and the new one comes up

class Hands {
  // owner: the actor whose light the hands take on
  constructor (assets, owner) {
    this.assets = assets
    this.owner = owner
    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.05, 20)
    this.pose = new Pose()
    this.wanted = [null, null]
    // main (right) and off (left): what is in the hand, and how far the hand is lowered
    this.slots = [0, 1].map((i) => ({ name: undefined, held: null, holder: this.holder(), lowered: 1 }))
    this.arm = this.holder()
    this.skin = null
    this.wear(skinFor())
    this.charged = false
    this.visible = true
    this.last = performance.now()
  }

  // other pictures: whatever is held is built again
  refresh () {
    for (const slot of this.slots) this.load(slot, slot.name, slot === this.slots[1])
  }

  holder () {
    const group = new THREE.Group()
    group.matrixAutoUpdate = false
    group.visible = false
    this.scene.add(group)
    return group
  }

  // the empty arm shows the bot's own skin
  wear (skin, again) {
    if (this.skin === skin.texture && !again) return
    this.skin = skin.texture
    this.arm.clear()
    this.arm.add(armMesh(false, skin))
    this.owner.own(this.arm)
  }

  set (main, off, charged) {
    this.wanted = [main, off]
    this.charged = charged
  }

  async load (slot, name, left) {
    slot.name = name
    slot.held = null
    slot.holder.clear()
    const held = name && await buildItem(this.assets, name, 'firstperson', left, this.owner.blockLook())
    // something newer may have arrived while this was loading
    if (!held || slot.name !== name) return
    slot.held = held
    slot.holder.add(held.object)
    this.owner.own(slot.holder)
  }

  // use: { hand, ticks } while something is being used
  update (now, aspect, swing, use, cast) {
    const dt = Math.min(0.1, (now - this.last) / 1000)
    this.last = now
    if (this.camera.aspect !== aspect) {
      // The game lets the hands leave a narrow picture. Here they become smaller instead and stay
      // at the bottom edge.
      this.camera.aspect = aspect
      this.camera.zoom = Math.min(1, aspect / 1.6)
      this.camera.updateProjectionMatrix()
      this.camera.projectionMatrix.elements[9] = 1 - this.camera.zoom
    }
    const using = use && this.slots[use.hand].name
    const kind = useKind(using)
    this.arm.visible = false
    this.slots.forEach((slot, i) => {
      const wanted = this.wanted[i]
      if (slot.name !== wanted) {
        slot.lowered = Math.min(1, slot.lowered + dt * EQUIP)
        if (slot.lowered >= 1 || slot.name === undefined) this.load(slot, wanted, i === 1)
      } else slot.lowered = Math.max(0, slot.lowered - dt * EQUIP)
      const side = i ? -1 : 1
      const swung = i ? 0 : swing
      // a bow takes both hands
      const hidden = use && use.hand !== i && (kind === 'bow' || kind === 'crossbow')
      if (!slot.name && !i && !hidden) {
        this.arm.visible = true
        this.placeArm(this.arm, side, swung, slot.lowered)
      }
      slot.holder.visible = !!slot.held && !hidden
      if (!slot.holder.visible) return
      // loading ends with the crossbow loaded, even if the button is still down
      const busy = use?.hand === i && !(slot.name === 'crossbow' && this.charged)
      slot.held.set(variantOf(slot.name, busy, busy ? use.ticks : 0, { charged: this.charged, cast }))
      this.placeItem(slot, side, swung, busy ? use.ticks : null)
    })
  }

  // the empty hand
  placeArm (group, side, swing, lowered) {
    const root = Math.sqrt(swing)
    this.pose.reset()
      .move(side * (-0.3 * Math.sin(root * Math.PI) + 0.64), 0.4 * Math.sin(root * Math.PI * 2) - 0.6 - lowered * 0.6, -0.4 * Math.sin(swing * Math.PI) - 0.72)
      .y(side * 45)
      .y(side * Math.sin(root * Math.PI) * 70)
      .z(side * Math.sin(swing * swing * Math.PI) * -20)
      .move(-side, 3.6, 3.5)
      .z(side * 120)
      .x(200)
      .y(side * -135)
      .move(side * 5.6, 0, 0)
      .scale(1 / 16, 1 / 16, 1 / 16)
    group.matrix.copy(this.pose.m)
  }

  placeItem (slot, side, swing, ticks) {
    const { pose } = this
    const kind = useKind(slot.name)
    const inHand = () => pose.move(side * 0.56, -0.52 - slot.lowered * 0.6, -0.72)
    pose.reset()
    if (ticks != null && (kind === 'eat' || kind === 'drink')) {
      // up to the mouth, and then small bites
      const duration = slot.name === 'dried_kelp' ? 16 : 32
      const t = ticks % duration
      const left = (duration - t) / duration
      if (left < 0.8) pose.move(0, Math.abs(Math.cos((duration - t) / 4 * Math.PI) * 0.1), 0)
      const near = 1 - Math.pow(Math.max(0, left), 27)
      pose.move(near * 0.6 * side, near * -0.5, 0).y(side * near * 90).x(near * 10).z(side * near * 30)
      inHand()
    } else if (ticks != null && kind === 'bow') {
      inHand().move(side * -0.2785682, 0.18344387, 0.15731531).x(-13.935).y(side * 35.3).z(side * -9.785)
      const t = ticks / 20
      const power = Math.min(1, (t * t + t * 2) / 3)
      if (power > 0.1) pose.move(0, Math.sin((ticks - 0.1) * 1.3) * (power - 0.1) * 0.004, 0)
      pose.move(0, 0, power * 0.04).scale(1, 1, 1 + power * 0.2).y(-side * 45)
    } else if (ticks != null && kind === 'crossbow') {
      inHand().move(side * -0.4785682, -0.094387, 0.05731531).x(-11.935).y(side * 65.3).z(side * -9.785)
      const power = Math.min(1, ticks / 25)
      if (power > 0.1) pose.move(0, Math.sin((ticks - 0.1) * 1.3) * (power - 0.1) * 0.004, 0)
      pose.move(0, 0, power * 0.04).scale(1, 1, 1 + power * 0.2).y(-side * 45)
    } else if (ticks != null && kind === 'trident') {
      inHand().move(side * -0.5, 0.7, 0.1).x(-55).y(side * 35.3).z(side * -9.785)
      const power = Math.min(1, ticks / 10)
      pose.move(0, 0, power * 0.2).scale(1, 1, 1 + power * 0.2).y(-side * 45)
    } else if (ticks != null) {
      inHand() // a raised shield is all in its model
    } else {
      const root = Math.sqrt(swing)
      pose.move(side * -0.4 * Math.sin(root * Math.PI), 0.2 * Math.sin(root * Math.PI * 2), -0.2 * Math.sin(swing * Math.PI))
      inHand()
      if (slot.name === 'crossbow' && this.charged) pose.move(side * -0.641864, 0, 0).y(side * 10)
      const arc = Math.sin(swing * swing * Math.PI)
      const chop = Math.sin(root * Math.PI)
      pose.y(side * (45 + arc * -20)).z(side * chop * -20).x(chop * -80).y(side * -45)
    }
    pose.scale(1 / 16, 1 / 16, 1 / 16)
    slot.holder.matrix.copy(pose.m)
  }
}

module.exports = { Hands }
