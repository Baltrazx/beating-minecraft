// Debug overlays: the planned path, the pathfinder's goal, the block being dug or placed, the
// attack target and names with HP over the entities.
const THREE = require('three')
const { settings } = require('../settings')
const { nameTag } = require('../entities/entities')

const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1))
const outline = (color) => {
  const line = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }))
  line.renderOrder = 10
  line.visible = false
  return line
}

class Overlays {
  constructor (scene, view) {
    this.view = view
    this.group = new THREE.Group()
    scene.add(this.group)
    this.path = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x35e6ff, depthTest: false, transparent: true }))
    this.path.renderOrder = 10
    this.path.frustumCulled = false
    this.goal = outline(0xffd23f)
    this.dig = outline(0xff4040)
    this.place = outline(0x50ff70)
    this.attack = outline(0xff40ff)
    this.group.add(this.path, this.goal, this.dig, this.place, this.attack)
    this.tags = new Map() // entity id -> { key, sprite }
    this.data = null
  }

  set (data) {
    this.data = data
    const points = data.path.map(([x, y, z]) => new THREE.Vector3(x, y + 0.1, z))
    this.path.geometry.dispose()
    this.path.geometry = new THREE.BufferGeometry().setFromPoints(points)
  }

  clear () {
    this.set({ path: [], goal: null, target: null, placed: null })
    for (const id of [...this.tags.keys()]) this.removeTag(id)
  }

  removeTag (id) {
    const tag = this.tags.get(id)
    tag.sprite.removeFromParent()
    tag.sprite.material.map.dispose()
    tag.sprite.material.dispose()
    this.tags.delete(id)
  }

  // The height to draw a goal at that has none: the ground there nearest to the bot's own height.
  // Kept once the ground is known, so that the box does not jump along with the bot.
  goalHeight (x, z, eye) {
    const key = `${x},${z}`
    if (this.ground?.key === key) return this.ground.y
    const feet = Math.floor(eye.y - 1.6)
    const solid = (y) => this.view.terrain.solidAt(x, y, z)
    for (let d = 0; d <= 64; d++) {
      for (const y of [feet + d, feet - d]) {
        if (solid(y - 1) && !solid(y)) {
          this.ground = { key, y }
          return y
        }
      }
    }
    // not loaded yet: the height the bot was at when this goal first showed
    if (this.first?.key !== key) this.first = { key, y: feet }
    return this.first.y
  }

  update (dt, eye) {
    this.group.visible = settings.overlays
    if (!settings.overlays) return
    const data = this.data
    const at = (mesh, position, scale = 1.01) => {
      mesh.visible = !!position
      if (!position) return
      mesh.position.set(position[0] + 0.5, position[1] + 0.5, position[2] + 0.5)
      mesh.scale.setScalar(scale)
    }
    // one block, also for a goal that only names x and z
    const goal = data?.goal
    at(this.goal, goal && [goal[0], goal[1] ?? this.goalHeight(goal[0], goal[2], eye), goal[2]], 1.15)
    at(this.dig, this.view.digging)
    at(this.place, data?.placed)
    const target = data?.target != null && this.view.actors.get(data.target)
    this.attack.visible = !!target
    if (target) {
      const { height = 1, width = 0.6 } = target.info
      this.attack.scale.set(width + 0.1, height + 0.1, width + 0.1)
      this.attack.position.copy(target.object.position)
      this.attack.position.y += height / 2
    }
    for (const [id, actor] of this.view.actors) {
      const { name, hp, username, height = 1 } = actor.info
      let tag = this.tags.get(id)
      const near = actor.object.visible && actor.object.position.distanceToSquared(this.view.camera.position) < 32 * 32
      // only what is alive has HP: no names on arrows, boats, items and the like
      if (!near || (hp === undefined && !username) || name === 'armor_stand') {
        if (tag) tag.sprite.visible = false
        continue
      }
      const text = `${username ?? name.replaceAll('_', ' ')}${hp !== undefined ? ` ${hp} HP` : ''}`
      if (!tag || tag.key !== text) {
        if (tag) this.removeTag(id)
        tag = { key: text, sprite: nameTag(text) }
        tag.sprite.scale.multiplyScalar(0.75)
        this.tags.set(id, tag)
        this.group.add(tag.sprite)
      }
      tag.sprite.visible = true
      tag.sprite.position.copy(actor.object.position)
      tag.sprite.position.y += height + (username ? 0.75 : 0.3)
    }
    for (const id of [...this.tags.keys()]) {
      if (!this.view.actors.has(id)) this.removeTag(id)
    }
  }

  dispose () {
    this.clear()
    this.group.removeFromParent()
  }
}

module.exports = { Overlays }
