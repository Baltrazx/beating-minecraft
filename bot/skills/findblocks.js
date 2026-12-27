// bot.findBlocks without the stalls. Mineflayer skips a chunk section only if its palette lacks
// what is looked for, and a section of one single block (all air, all netherrack) has no palette:
// it builds a Block for each of its 4096 cells, seconds in all for a search over 128 blocks. This
// reads the state numbers instead. Same results, in the same order (but see the diagonals below).
const { Vec3 } = require('vec3')
const { iterators } = require('prismarine-world')

const patched = new WeakSet()

function fastFind (bot) {
  if (patched.has(bot) || !bot.findBlocks) return
  patched.add(bot)
  const slow = bot.findBlocks
  const Block = require('prismarine-block')(bot.registry)

  bot.findBlocks = (options) => {
    const { matching, useExtraInfo } = options
    // (a function that looks at more than the kind of block still needs the blocks)
    if (typeof useExtraInfo === 'function' || useExtraInfo === true) return slow(options)
    const byState = typeof matching !== 'function'
    const ids = byState ? new Set([].concat(matching)) : null
    const known = new Map()
    const may = (state) => {
      let yes = known.get(state)
      if (yes === undefined) {
        const block = byState ? bot.registry.blocksByStateId[state] : Block.fromStateId(state, 0)
        known.set(state, yes = byState ? ids.has(block?.id) : !!matching(block))
      }
      return yes
    }
    const point = (options.point || bot.entity.position).floored()
    const maxDistance = options.maxDistance || 16
    const count = options.count || 1
    // Unlike mineflayer: it walks sections by the sum of their offsets, so a short search never got
    // to the diagonal ones, and a crafting table just across a chunk corner was not found.
    const reach = Math.ceil((maxDistance + 8) / 16) + (maxDistance <= 16 ? 2 : 0)
    const it = new iterators.OctahedronIterator(new Vec3(point.x >> 4, point.y >> 4, point.z >> 4), reach)
    const seen = new Set()
    const minY = bot.game.minY
    const sections = bot.game.height >> 4
    const found = []
    let layer = 0
    for (let next = new Vec3(point.x >> 4, point.y >> 4, point.z >> 4); next; next = it.next()) {
      const column = bot.world.getColumn(next.x, next.z)
      const sy = next.y - (minY >> 4)
      const key = `${next.x},${next.y},${next.z}`
      if (column && sy >= 0 && sy < sections && !seen.has(key)) {
        seen.add(key)
        const data = column.sections[sy]?.data
        const states = data && (data.value !== undefined ? [data.value] : data.palette)
        if (data && (!states || states.some(may))) {
          const bx = next.x * 16
          const by = sy * 16 + minY
          const bz = next.z * 16
          const cursor = new Vec3(0, 0, 0)
          for (let x = 0; x < 16; x++) {
            for (let y = 0; y < 16; y++) {
              for (let z = 0; z < 16; z++) {
                const state = data.value ?? data.get((y << 8) | (z << 4) | x)
                if (!may(state)) continue
                cursor.set(bx + x, by + y, bz + z)
                if (cursor.distanceTo(point) > maxDistance) continue
                // as the matcher would be asked by mineflayer: with the block itself
                if (!byState && !matching(bot.blockAt(cursor, false))) continue
                found.push(cursor.clone())
              }
            }
          }
        }
      }
      // a layer once started is finished, or closer blocks could be missed
      if (layer !== it.apothem && found.length >= count) break
      layer = it.apothem
    }
    found.sort((a, b) => a.distanceTo(point) - b.distanceTo(point))
    return found.length > count ? found.slice(0, count) : found
  }
}

module.exports = { fastFind }
