// The server lets a block be broken from anywhere within reach, a player only one they can see.
// bot.dig is wrapped so that whatever is in the way goes first.
const { Vec3 } = require('vec3')

const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map((f) => new Vec3(...f))
// never broken just to get a look at something behind it
const KEEP = /chest|barrel|furnace|smoker|crafting_table|_bed$|spawner|portal|obsidian|shulker/

const eyes = (bot) => bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0)

function cast (bot, from, to, extra) {
  const way = to.minus(from)
  const length = way.norm()
  return length < 0.01 ? null : bot.world.raycast(from, way.scaled(1 / length), length + extra)
}

// A point of the block that nothing hides, or null. `face` is set when it is the middle of a side.
function lineOfSight (bot, block) {
  const eye = eyes(bot)
  const same = (hit) => hit?.position.equals(block.position)
  // fire, torches, plants: nothing for a ray to hit, so only the way there has to be clear
  if (!block.shapes.length) {
    const middle = block.position.offset(0.5, 0.5, 0.5)
    const hit = cast(bot, eye, middle, 0)
    return !hit || same(hit) ? { point: middle } : null
  }
  for (const [x0, y0, z0, x1, y1, z1] of block.shapes) {
    const half = [(x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2]
    const middle = block.position.offset(x0 + half[0], y0 + half[1], z0 + half[2])
    for (const face of FACES) {
      const axis = face.x ? 0 : face.y ? 1 : 2
      const sign = face.x + face.y + face.z
      const center = middle.offset(face.x * half[0], face.y * half[1], face.z * half[2])
      // the far sides cannot be seen
      if ((eye.minus(center)).dot(face) <= 0) continue
      // the middle of the side first, then close to its corners: a gap may show only an edge
      const [a, b] = [0, 1, 2].filter((i) => i !== axis)
      for (const [u, v] of [[0, 0], [-0.9, -0.9], [-0.9, 0.9], [0.9, -0.9], [0.9, 0.9]]) {
        const offset = [0, 0, 0]
        offset[axis] = -0.01 * sign
        offset[a] = u * half[a]
        offset[b] = v * half[b]
        const point = center.offset(...offset)
        if (same(cast(bot, eye, point, 0.1))) return { point, face: u || v ? undefined : face }
      }
    }
  }
  return null
}

// why a block in the way has to stay, or null
function mustStay (bot, block) {
  if (!block.diggable || !bot.canDigBlock(block) || KEEP.test(block.name)) return `${block.name} is in the way`
  const near = (face) => bot.blockAt(block.position.plus(face))
  if (FACES.some((f) => near(f)?.name === 'lava')) return `lava behind the ${block.name} in the way`
  const below = near(FACES[3])
  if (below?.name === 'pointed_dripstone') return `a stalactite hangs from the ${block.name} in the way`
  const feet = bot.entity.position.offset(0, -0.5, 0).floored()
  if (block.position.equals(feet) && below?.boundingBox !== 'block') return `only the ${block.name} under my feet is in the way`
  return null
}

// The right tool for this block; where none helps, put a tool away so that it does not wear.
async function hold (bot, block) {
  const tool = bot.pathfinder?.bestHarvestTool(block)
  if (tool) {
    if (bot.heldItem?.type !== tool.type) await bot.equip(tool, 'hand')
    return
  }
  // what breaks at once costs a tool nothing worth a switch
  if (!bot.heldItem?.maxDurability || !block.hardness) return
  const slot = [0, 1, 2, 3, 4, 5, 6, 7, 8].find((n) => !bot.inventory.slots[36 + n]?.maxDurability)
  if (slot !== undefined) bot.setQuickBarSlot(slot)
}

function sight (bot) {
  const dig = bot.dig
  bot.dig = async (target, forceLook, digFace) => {
    let block = target
    let seen = lineOfSight(bot, block)
    // gravel may come down into the gap, hence more tries than blocks fit within reach
    for (let tries = 0; !seen; tries++) {
      const hit = cast(bot, eyes(bot), block.position.offset(0.5, 0.5, 0.5), 0)
      const inWay = hit && bot.blockAt(hit.position)
      if (!inWay || tries >= 8) throw new Error(`cannot see the ${target.name}`)
      const reason = mustStay(bot, inWay)
      if (reason) throw new Error(`Cannot see the ${target.name}: ${reason}`)
      await hold(bot, inWay)
      await bot.lookAt(hit.intersect, true)
      await dig(inWay, 'ignore')
      await bot.waitForTicks(1)
      block = bot.blockAt(target.position)
      if (block.type !== target.type) return
      seen = lineOfSight(bot, block)
    }
    await hold(bot, block)
    if (forceLook === 'ignore') return dig(block, forceLook, digFace)
    if (seen.face) return dig(block, true, seen.face)
    await bot.lookAt(seen.point, true)
    return dig(block, 'ignore')
  }
}

module.exports = sight
module.exports.lineOfSight = lineOfSight
