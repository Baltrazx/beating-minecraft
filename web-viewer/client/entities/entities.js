// Everything that moves: mobs, players, dropped items, projectiles, vehicles and the bot itself.
const THREE = require('three')
const { createModel, animate, curl } = require('./models')
const { frame, painting, place, charge, crackle } = require('./hanging')
const { buildItem, grip, crown, wear, spread, isArmor, useKind, useHand, variantOf, blockMesh, blockState, checker, UNKNOWN } = require('./items')
const { onChange } = require('../changes')
const { Track, turn } = require('../scene/track')
const { boat, paddle, seatHeight } = require('./boats')
const { skinFor, slimModel } = require('./skins')

// ---- which look an entity has ----
const COLORS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black']
// the registries' order: how the server numbers variants
const TEMPERATURE = ['cold', 'temperate', 'warm']
const CATS = ['all_black', 'black', 'british', 'calico', 'jellie', 'persian', 'ragdoll', 'red', 'siamese', 'tabby', 'white']
const WOLVES = ['ashen', 'black', 'chestnut', 'pale', 'rusty', 'snowy', 'spotted', 'striped', 'woods']
const HORSES = ['white', 'creamy', 'chestnut', 'brown', 'black', 'gray', 'darkbrown']
const MARKINGS = [null, 'white', 'whitefield', 'whitedots', 'blackdots']
const AXOLOTLS = ['lucy', 'wild', 'gold', 'cyan', 'blue']
const RABBITS = ['brown', 'white', 'black', 'white_splotched', 'gold', 'salt', 'toast']
const PARROTS = ['red_blue', 'blue', 'green', 'yellow_blue', 'grey']
const LLAMAS = ['creamy', 'white', 'brown', 'gray']
const VILLAGERS = ['unskilled', 'armorer', 'butcher', 'cartographer', 'cleric', 'farmer', 'fisherman', 'fletcher', 'leatherworker', 'librarian', 'stonemason', 'nitwit', 'shepherd', 'tool_smith', 'weapon_smith']
// the dyes' colours, for the two colours of a tropical fish
const DYES = [0xf9fffe, 0xf9801d, 0xc74ebd, 0x3ab3da, 0xfed83d, 0x80c71f, 0xf38baa, 0x474f52, 0x9d9d97, 0x169c9c, 0x8932b8, 0x3c44aa, 0x835432, 0x5e7c16, 0xb02e26, 0x1d1d21]
const ZOMBIE_LIKE = /^(zombie|husk|drowned|zombie_villager|zombified_piglin|giant)$/

// { shape, textures: [main, overlays...] } for a model and what is known about the entity
function lookOf (name, model, meta = {}) {
  const has = (key) => model.textures[key]
  const baby = meta.baby && model.forms.baby
  let shape = baby ? model.forms.baby : model
  if (meta.sheared && model.forms.sheared && !baby) shape = model.forms.sheared
  const prefer = (...keys) => keys.map((k) => (baby && has(`baby_${k}`)) || (!baby && has(k))).find(Boolean) || (baby && has('baby')) || null
  let main = null
  const overlays = []
  const variant = meta.variant
  let tints = []
  if (name === 'tropical_fish') {
    // size, pattern, body colour and pattern colour, a byte each
    const bits = meta.type ?? 0
    const large = (bits & 255) === 1 && model.forms.typeB
    const kind = large ? 'b' : 'a'
    if (large) shape = model.forms.typeB
    main = has(large ? 'typeB' : 'typeA')
    const pattern = has(`${kind}Pattern${((bits >> 8) & 255) + 1}`)
    if (pattern) overlays.push(pattern)
    tints = [DYES[(bits >> 16) & 255], DYES[(bits >>> 24) & 255]]
  } else if (name === 'pufferfish') {
    shape = model.forms[[null, 'mid', 'large'][meta.puff]] ?? shape
  } else if (name === 'sheep') main = has(`${baby ? 'baby_' : ''}wool${meta.color ?? 0}`)
  else if (name === 'wolf') {
    const kind = WOLVES[variant] ?? 'pale'
    main = prefer(`${kind}_${meta.angry ? 'angry' : meta.tame ? 'tame' : 'default'}`)
    if (baby) main = has(`baby_${kind}_${meta.angry ? 'angry' : meta.tame ? 'tame' : 'default'}`) || main
  } else if (name === 'cat') main = prefer(`${CATS[variant] ?? 'tabby'}${meta.tame ? '_tame' : ''}`)
  else if (name === 'horse') {
    main = prefer(`base_${HORSES[(meta.type ?? 0) & 255] ?? 'brown'}`)
    const marking = MARKINGS[(meta.type ?? 0) >> 8]
    const overlay = marking && prefer(`markings_${marking}`)
    if (overlay) overlays.push(overlay)
  } else if (name === 'axolotl') main = prefer(AXOLOTLS[variant] ?? 'lucy')
  else if (name === 'rabbit') main = prefer(RABBITS[variant] ?? 'brown')
  else if (name === 'parrot') main = prefer(PARROTS[variant] ?? 'red_blue')
  else if (name === 'llama' || name === 'trader_llama') main = prefer(LLAMAS[variant] ?? 'creamy')
  else if (name === 'frog') main = prefer(TEMPERATURE[variant] ?? 'temperate')
  else if (name === 'mooshroom') main = prefer(meta.variant ? 'brown' : 'default')
  else if (name === 'cow' || name === 'chicken') main = prefer(TEMPERATURE[variant] ?? 'default')
  else if (name === 'shulker') main = has(meta.color === 8 ? 'silver' : COLORS[meta.color] ?? 'undyed')
  else if (name === 'elder_guardian') main = has('elder')
  else if (name === 'villager' || name === 'zombie_villager') {
    const job = VILLAGERS[meta.profession ?? 0]
    for (const key of ['plains', job]) {
      const overlay = job && prefer(key)
      if (overlay && key !== 'unskilled') overlays.push(overlay)
    }
  } else if (name === 'fox') main = prefer(meta.variant ? 'arctic' : 'red')
  else if (name === 'pig') {
    main = prefer(TEMPERATURE[variant] ?? 'default')
    if (meta.saddle && has('saddled') && !baby) overlays.push(has('saddled'))
  }
  else if (name === 'strider') main = prefer(meta.saddle ? 'saddled' : 'default')
  else if (name === 'ghast' && meta.charging) main = has('shooting')
  // donkeys, mules and dead horses name their babies' picture after the animal
  if (!main && baby) main = has('baby') || has(`baby_${name}`) || has(`baby_${name.replace(/_horse$/, '')}`) || has('baby_default') || has('baby_wild')
  if (!main) main = model.texture
  return { shape, textures: [main, ...overlays], tints }
}

// ---- things without a mob model ----
const spriteMaps = new Map()
function sprite (url, size, repeat) {
  if (!spriteMaps.has(url)) {
    const texture = new THREE.TextureLoader().load(url)
    texture.magFilter = THREE.NearestFilter
    texture.minFilter = THREE.NearestFilter
    texture.colorSpace = THREE.SRGBColorSpace
    if (repeat) {
      texture.repeat.set(...repeat)
      texture.offset.set(0, 1 - repeat[1])
    }
    spriteMaps.set(url, texture)
  }
  const object = new THREE.Sprite(new THREE.SpriteMaterial({ map: spriteMaps.get(url), alphaTest: 0.1 }))
  object.scale.set(size, size, 1)
  return object
}

// other pictures: those cut from the old sheet go
onChange(() => {
  for (const key of [...spriteMaps.keys()]) if (key.startsWith('icon:')) spriteMaps.delete(key)
})

// a picture of an item that always faces the camera, as thrown things do
function itemSprite (assets, name, size) {
  const entry = assets.icons.items[name]
  const { size: cell, columns } = assets.icons
  const key = `icon:${name}`
  if (!spriteMaps.has(key)) {
    const canvas = Object.assign(document.createElement('canvas'), { width: cell, height: cell })
    if (entry) canvas.getContext('2d').drawImage(assets.sheet, (entry[0] % columns) * cell, Math.floor(entry[0] / columns) * cell, cell, cell, 0, 0, cell, cell)
    else canvas.getContext('2d').drawImage(checker(), 0, 0, cell, cell)
    const texture = new THREE.CanvasTexture(canvas)
    texture.magFilter = THREE.NearestFilter
    texture.colorSpace = THREE.SRGBColorSpace
    spriteMaps.set(key, texture)
  }
  const object = new THREE.Sprite(new THREE.SpriteMaterial({ map: spriteMaps.get(key), alphaTest: 0.1 }))
  object.scale.set(size, size, 1)
  return object
}

// a box of the given size made of a block, standing on its bottom centre
function blockBox (assets, actor, block, [w, h, d], [x, y, z] = [0, 0, 0]) {
  const group = new THREE.Group()
  group.position.set(x - w / 2, y, z - d / 2)
  blockState(assets, block).then((state) => blockMesh(assets, state ?? UNKNOWN, actor.blockLook())).then((mesh) => {
    if (!mesh) return
    mesh.scale.set(w / 64, h / 64, d / 64)
    group.add(mesh)
    actor.own(group)
  })
  return group
}

// a block known by its state id, `size` blocks wide, standing on its bottom centre
function stateBox (assets, actor, state, size, [x, y, z]) {
  const group = new THREE.Group()
  group.position.set(x - size / 2, y, z - size / 2)
  blockMesh(assets, state, actor.blockLook()).then((mesh) => {
    if (!mesh) return
    mesh.scale.multiplyScalar(size)
    group.add(mesh)
    actor.own(group)
  })
  return group
}

const THROWN = {
  snowball: 'snowball', egg: 'egg', ender_pearl: 'ender_pearl', eye_of_ender: 'ender_eye', experience_bottle: 'experience_bottle', splash_potion: 'splash_potion', lingering_potion: 'lingering_potion',
  potion: 'splash_potion', fireball: 'fire_charge', small_fireball: 'fire_charge', dragon_fireball: 'dragon_breath', firework_rocket: 'firework_rocket', ominous_item_spawner: 'ominous_trial_key'
}
// drawn by the game itself as nothing at all
const INVISIBLE = /^(marker|interaction|area_effect_cloud|block_display|item_display|text_display)$/

function shape (assets, actor, info) {
  const group = new THREE.Group()
  const name = info.name
  if (name === 'item') {
    if (info.item) {
      buildItem(assets, info.item, 'ground', false, actor.blockLook()).then((built) => {
        if (!built) return
        const lifted = new THREE.Group().add(built.object)
        lifted.scale.setScalar(1 / 16)
        lifted.position.y = 0.25 * (built.display?.d.ground?.[7] ?? 1)
        group.add(lifted)
        actor.own(group)
      })
    }
    group.userData.spin = true
  } else if (THROWN[name]) group.add(itemSprite(assets, THROWN[name], name === 'fireball' || name === 'dragon_fireball' ? 1 : 0.4))
  else if (name === 'experience_orb') {
    const orb = sprite('assets/misc/experience_orb.png', 0.35, [0.25, 0.25])
    orb.material.color.set(0xa4ff3c)
    group.add(orb)
  } else if (name === 'fishing_bobber') group.add(sprite('assets/misc/fishing_hook.png', 0.3))
  else if (/_(boat|raft)$/.test(name)) {
    group.add(boat(name))
  } else if (name === 'tnt') group.add(blockBox(assets, actor, 'tnt', [0.98, 0.98, 0.98]))
  else if (name === 'falling_block') {
    if (info.state) {
      blockMesh(assets, info.state, actor.blockLook()).then((mesh) => {
        if (!mesh) return
        mesh.position.set(-0.5, 0, -0.5)
        group.add(mesh)
      })
    }
  } else if (/item_frame$/.test(name)) {
    frame(assets, actor, group, info)
  } else if (name === 'painting') {
    painting(assets, group, info)
  } else if (name === 'leash_knot') group.add(blockBox(assets, actor, 'brown_wool', [0.25, 0.3, 0.25]))
  else if (name === 'lightning_bolt') {
    const white = new THREE.MeshBasicMaterial({ color: 0xe8f0ff, transparent: true, opacity: 0.85, fog: false })
    let x = 0
    for (let y = 0; y < 16; y += 2) {
      const piece = new THREE.Mesh(new THREE.BoxGeometry(0.15, 2.2, 0.15), white)
      x += (((y * 7919) % 11) - 5) / 9
      piece.position.set(x, y + 1, 0)
      group.add(piece)
    }
  } else if (assets.mobs[name]?.draw === 'item') group.add(itemSprite(assets, name, 0.4))
  else if (!INVISIBLE.test(name) && assets.mobs[name]?.draw !== 'nothing') {
    // nothing known: a box of its size in the checker of missing pictures
    group.add(blockBox(assets, actor, null, [info.width || 0.4, info.height || 0.4, info.width || 0.4]))
  }
  return group
}

// white text with a dark edge, no box behind it
function nameTag (text) {
  const canvas = document.createElement('canvas')
  let g = canvas.getContext('2d')
  g.font = '600 28px system-ui, sans-serif'
  canvas.width = Math.ceil(g.measureText(text).width) + 16
  canvas.height = 36
  g = canvas.getContext('2d')
  g.font = '600 28px system-ui, sans-serif'
  g.textBaseline = 'middle'
  g.lineWidth = 5
  g.lineJoin = 'round'
  g.strokeStyle = 'rgba(0,0,0,.75)'
  g.strokeText(text, 8, 19)
  g.fillStyle = '#fff'
  g.fillText(text, 8, 19)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthWrite: false, depthTest: false }))
  tag.scale.set(canvas.width / 140, canvas.height / 140, 1)
  return tag
}

const HURT = new THREE.Color(1, 0.35, 0.35)

// One entity in a scene: its object, its motion and what it holds.
class Actor {
  // maps: where the pictures of maps in item frames come from
  constructor (assets, info, maps) {
    this.assets = assets
    this.maps = maps
    this.track = new Track()
    this.object = new THREE.Group()
    this.phase = 0
    this.amount = 0
    this.swingAt = 0
    this.hurtAt = -1e9
    this.diedAt = 0
    this.bodyYaw = null
    this.last = null
    this.light = -1
    this.flags = {}
    this.held = [null, null] // main and off hand
    this.names = [null, null]
    this.useSince = 0
    this.wasUsing = null
    this.describe(info)
  }

  describe (info) {
    const meta = info.meta ?? {}
    const look = JSON.stringify([info.name, info.item, info.state, meta.baby, meta.color, meta.sheared, meta.variant, meta.type, meta.profession, meta.saddle, meta.size, meta.angry, meta.tame, meta.charging, meta.powered, meta.chest, meta.carry, meta.puff, info.map, meta.facing, meta.turn, meta.art, meta.artId, meta.invisible, info.uuid, info.skin?.hash])
    const changed = look !== this.lookKey
    this.info = info
    // an invisible frame still shows what is in it
    this.invisible = !!meta.invisible && !/item_frame$/.test(info.name)
    this.vehicle = info.vehicle ?? null
    this.flags = { sneaking: meta.sneaking, using: meta.using, offhand: meta.offhand, riding: info.vehicle != null, sleeping: meta.sleeping, swimming: meta.swimming, gliding: meta.gliding }
    this.roll = meta.roll ?? 0
    if (meta.dying && !this.diedAt) this.die()
    if (changed) {
      this.lookKey = look
      this.build(info, meta)
    }
    // main hand, off hand, feet, legs, chest, head
    const equip = info.equip
    if (equip) this.dress(equip[0], equip[1], [equip[5], equip[4], equip[3], equip[2]])
    else if (this.dressed) this.dress(null, null, [])
  }

  // other pictures: whatever is made of blocks and items is made again
  refresh () {
    for (const material of Object.values(this.blockMaterialsSet ?? {})) material.dispose()
    this.blockMaterialsSet = null
    this.build(this.info, this.info.meta ?? {})
    this.describe(this.info)
  }

  build (info, meta) {
    // before they are taken out: models make their geometry anew for every entity
    this.disposeShapes()
    this.object.clear()
    this.disposeOwn()
    this.light = -1
    const known = this.assets.mobs[info.name]
    const model = known?.bones ? known : null
    this.model = null
    // babies without a shape of their own are shrunk as a whole, with all they carry
    this.baby = !!(meta.baby && model?.forms.baby)
    let height = info.height || 0.5
    if (model) {
      const { shape: form, textures, tints = [] } = lookOf(info.name, model, meta)
      // saddles and chests are part of the shape, but only worn by some
      let scaled = { ...form, scale: model.scale, bones: form.bones.filter((bone) => (!bone.only || meta[bone.only]) && !(bone.unless && meta[bone.unless])) }
      if (info.name === 'player' || info.name === 'mannequin') {
        const skin = skinFor(info)
        if (skin.slim) scaled = slimModel(scaled)
        textures[0] = skin.texture
      }
      this.model = createModel(scaled, textures[0], tints[0])
      this.clips = scaled.roll
      const body = new THREE.Group().add(this.model.object)
      // overlays: the same shape a hair larger with another picture, moved by the same pose
      this.overlayModels = textures.slice(1).map((texture, i) => {
        const over = createModel(scaled, texture, tints[i + 1])
        over.object.scale.setScalar(1.004)
        body.add(over.object)
        return over
      })
      if (info.name === 'creeper' && meta.powered) {
        const aura = charge(scaled)
        body.add(aura.object)
        this.overlayModels.push(aura)
      }
      // a baby without a shape of its own is a small grown one
      if (meta.baby && !model.forms.baby) body.scale.setScalar(0.5)
      if (meta.size !== undefined && /slime|magma/.test(info.name)) body.scale.setScalar(Math.max(1, meta.size))
      this.object.add(body)
      this.seat = height * 0.7
      // what rides in a minecart, and what an enderman carries
      const load = info.name.match(/^(chest|furnace|tnt|hopper|spawner|command_block)_minecart$/)?.[1]
      if (load) body.add(blockBox(this.assets, this, load, [0.7, 0.7, 0.7], [0, 0.12, 0]))
      if (info.name === 'enderman' && meta.carry) body.add(stateBox(this.assets, this, meta.carry, 0.5, [0, 1.1, -0.6]))
    } else {
      this.object.add(shape(this.assets, this, info))
      // the seat formula of View.seat takes 0.6 off again
      this.seat = /_(boat|raft)$/.test(info.name) ? seatHeight(info.name) : height
    }
    this.worn = []
    this.dressed = null
    this.own(this.object)
    const title = info.username || info.label
    if (title) {
      const tag = nameTag(title)
      tag.position.y = (meta.baby ? height * 0.6 : height) + 0.45
      this.object.add(tag)
    }
  }

  // for a player known only by its state (the bot itself); true if the model was rebuilt
  wearSkin (uuid, skin) {
    if (this.info.uuid === uuid && this.info.skin?.hash === skin?.hash) return false
    this.info = { ...this.info, uuid, skin }
    this.build(this.info, {})
    return true
  }

  // ---- materials of its own, so that light and damage can tint it ----
  own (object) {
    this.materials ||= new Map()
    object.traverse((node) => {
      const material = node.material
      if (!material?.isMeshBasicMaterial && !material?.isSpriteMaterial) return
      if (material.userData.fullbright || material.userData.actor === this || material.map?.isCanvasTexture && node.isSprite && material.depthTest === false) return
      let copy = this.materials.get(material)
      if (!copy) {
        copy = material.clone()
        copy.userData = { actor: this, base: material.color.clone() }
        this.materials.set(material, copy)
      }
      node.material = copy
    })
    this.light = -1
  }

  // uniforms for block meshes that belong to this entity
  blockLook () {
    this.uniforms ||= { daylight: { value: 0 }, ambient: { value: 1 }, time: { value: 0 }, fogColor: { value: new THREE.Vector3() }, fogNear: { value: 1000 }, fogFar: { value: 1001 }, cutFrom: { value: new THREE.Vector3() }, cutTo: { value: new THREE.Vector3() } }
    return this
  }

  // 0..1, as bright as the place it stands in
  setLight (level) {
    if (this.info.name === 'glow_item_frame') level = Math.max(level, 0.9)
    const hurt = performance.now() - this.hurtAt < 350 || this.diedAt > 0
    const key = Math.round(level * 32) + (hurt ? 100 : 0)
    if (key === this.light) return
    this.light = key
    for (const material of this.materials?.values() ?? []) {
      material.color.copy(material.userData.base).multiplyScalar(level)
      if (hurt) material.color.multiply(HURT)
    }
    if (this.uniforms) this.uniforms.ambient.value = level
  }

  // main, off: item names; armor: head, chest, legs, feet
  async dress (main, off, armor) {
    const model = this.model
    if (!model?.bones.rightarm) return
    const key = [main, off, ...armor].join()
    if (key === this.dressed) return
    this.dressed = key
    this.names = [main, off]
    this.held = [null, null]
    for (const mesh of this.worn) mesh.removeFromParent()
    this.worn = wear(model, armor, this.baby)
    this.own(this.object)
    const hat = armor[0] && !isArmor(armor[0]) ? armor[0] : null
    for (const [name, place] of [[main, 0], [off, 1], [hat, 2]]) {
      if (!name) continue
      const built = await buildItem(this.assets, name, place === 2 ? 'head' : 'thirdperson', place === 1, this.blockLook())
      // something newer may have arrived while this was loading
      if (!built || this.dressed !== key || this.model !== model) continue
      const holder = place === 2 ? crown(model, built, this.baby) : grip(model, place === 1, built, this.baby)
      if (!holder) continue
      if (place < 2) this.held[place] = built
      this.worn.push(holder)
      this.own(holder)
    }
  }

  swing () {
    this.swingAt = performance.now()
  }

  hurt () {
    this.hurtAt = performance.now()
  }

  die () {
    this.diedAt = performance.now()
  }

  // up again: after a respawn, or a replay wound back to before the death
  revive () {
    this.diedAt = 0
    this.hurtAt = -1e9
    this.object.rotation.z = 0
    this.light = -1
  }

  // the armadillo: rolling up, the ball, unrolling
  curled () {
    const now = performance.now()
    if (this.roll !== this.wasRoll) {
      // one first seen curled up is past the rolling
      this.rollAt = this.wasRoll === undefined ? -1e9 : now
      this.wasRoll = this.roll
    }
    curl(this.model.bones, this.clips, this.roll, (now - this.rollAt) / 1000)
  }

  update (time, dt) {
    const v = this.track.at(time)
    if (!v) return
    let [x, y, z, yaw, head = yaw, pitch = 0] = v
    // a turn made within one tick is spread over a few pictures, as the game does it
    const ease = 1 - Math.exp(-dt * 20)
    this.eased = this.eased ? [this.eased[0] + turn(this.eased[0], yaw) * ease, this.eased[1] + turn(this.eased[1], head) * ease] : [yaw, head]
    ;[yaw, head] = this.eased
    const moved = this.last ? Math.hypot(x - this.last[0], z - this.last[1]) : 0
    const rose = this.last ? y - this.last[2] : 0
    this.last = [x, z, y]
    this.object.position.set(x, y, z)
    const first = this.object.children[0]
    if (first?.userData.spin) {
      this.object.rotation.y += dt
      first.position.y = 0.1 + Math.sin(performance.now() / 500 + this.info.id) * 0.1
      return
    }
    if (!this.model) {
      const paddles = first?.children[0]?.userData.paddles
      if (paddles) {
        const meta = this.info.meta ?? {}
        // the server does not send the paddles of one's own boat: a moving boat with a rider rows
        const moving = this.ridden && dt > 0 && moved / dt > 0.5
        paddle(paddles, dt, [meta.paddleLeft || moving, meta.paddleRight || moving])
      }
      if (first?.userData.hanging) place(this.object, first.userData.hanging, x, y, z, yaw)
      else this.object.rotation.y = yaw
      return
    }
    // arrows point the way they fly; stuck in something they keep the last direction
    if (/(^|_)arrow$/.test(this.info.name)) {
      const from = this.flew ?? [x, y, z]
      const [dx, dy, dz] = [x - from[0], y - from[1], z - from[2]]
      // their yaw and pitch run the other way round from a mob's, good for one that never moved
      this.aim ??= [-(v[3] ?? 0), -pitch]
      if (Math.hypot(dx, dy, dz) > 0.02) this.aim = [Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz))]
      this.flew = [x, y, z]
      this.object.rotation.set(this.aim[1], this.aim[0], 0, 'YXZ')
      return
    }
    const flags = this.flags
    const speed = dt > 0 ? Math.min(8, moved / dt) : 0
    this.amount += (Math.min(1, speed / 4) * 0.9 - this.amount) * Math.min(1, dt * 8)
    // limbs swing with the way covered, but no faster than in the game (sprint-jumping is faster)
    if (moved < 4) this.phase += Math.min(moved, dt * 4.4) * 3
    // the body turns after the head, as in the game
    this.bodyYaw ??= yaw
    if (speed > 0.5) this.bodyYaw += turn(this.bodyYaw, yaw) * Math.min(1, dt * 10)
    const off = turn(this.bodyYaw, head)
    if (Math.abs(off) > 0.9) this.bodyYaw += off - Math.sign(off) * 0.9
    // the dragon's yaw points backwards in the game
    this.object.rotation.set(0, this.bodyYaw + (this.info.name === 'ender_dragon' ? Math.PI : 0), 0, 'YXZ')
    // dying: falls onto its side; sleeping: lies on its back
    if (this.diedAt) this.object.rotation.z = Math.min(1, (performance.now() - this.diedAt) / 500) * Math.PI / 2
    if (flags.sleeping) {
      this.object.rotation.x = -Math.PI / 2
      this.object.position.y += 0.2
    }
    // gliding on elytra: over half a second into the flat
    this.glide = Math.max(0, Math.min(1, (this.glide ?? 0) + (flags.gliding ? dt : -dt) * 2))
    // swimming, crawling and gliding: flat on the front, head first, tipped the way it looks
    if (flags.swimming || this.glide > 0) {
      const flat = -Math.PI / 2 + Math.max(-1.2, Math.min(1.2, pitch))
      const tilt = flags.swimming ? flat : flat * this.glide
      this.object.rotation.x = tilt
      // the middle of the body stays where the small hitbox is
      const along = Math.sin(-tilt) * 0.9
      this.object.position.x += Math.sin(this.bodyYaw) * along
      this.object.position.z += Math.cos(this.bodyYaw) * along
      this.object.position.y += 0.3 - Math.cos(tilt) * 0.9
    }
    const since = (performance.now() - this.swingAt) / 300
    const [main, second] = this.names
    const hand = useHand(main, second, flags.using, flags.offhand)
    if (hand !== this.wasUsing) this.useSince = performance.now()
    this.wasUsing = hand
    const ticks = (performance.now() - this.useSince) / 50
    this.held.forEach((held, i) => held?.set(variantOf(this.names[i], hand === i, ticks, { charged: flags.charged, cast: i === 0 && this.cast })))
    const pose = {
      phase: this.phase,
      amount: flags.gliding ? 0 : this.amount,
      gliding: flags.gliding,
      headYaw: turn(this.bodyYaw, head),
      headPitch: pitch,
      swing: since < 1 ? Math.sin(since * Math.PI) * 1.4 : 0,
      holding: [!!main, !!second],
      sneaking: flags.sneaking,
      swimming: flags.swimming,
      riding: flags.riding,
      use: hand == null ? null : { kind: useKind(this.names[hand]), arm: hand ? 'leftarm' : 'rightarm' },
      raised: ZOMBIE_LIKE.test(this.info.name),
      name: this.info.name,
      carrying: !!this.info.meta?.carry,
      time: performance.now() / 1000
    }
    animate(this.model.bones, pose)
    if (this.clips) this.curled()
    if (this.info.name === 'creeper' && this.info.meta?.powered) crackle(pose.time)
    const wings = this.worn?.filter((mesh) => mesh.userData.wing)
    if (wings?.length) {
      // wide open in level flight, drawn in the steeper the dive
      const down = dt > 0 && rose < 0 ? -rose / Math.hypot(moved, rose) : 0
      this.dive = (this.dive ?? 0) + (down - (this.dive ?? 0)) * Math.min(1, dt * 8)
      spread(wings, flags.sneaking, this.glide * (1 - this.dive ** 1.5))
    }
    for (const over of this.overlayModels ?? []) animate(over.bones, pose)
  }

  disposeOwn () {
    for (const material of this.materials?.values() ?? []) material.dispose()
    this.materials = new Map()
  }

  // geometries and name tags
  disposeShapes () {
    this.object.traverse((node) => {
      if (node.isMesh) node.geometry.dispose()
      if (node.isSprite && node.material.map?.isCanvasTexture && node.material.depthTest === false) node.material.map.dispose()
    })
  }

  dispose () {
    this.object.removeFromParent()
    this.disposeShapes()
    for (const material of this.materials?.values() ?? []) material.dispose()
  }
}

module.exports = { Actor, nameTag, lookOf, THROWN, INVISIBLE }
