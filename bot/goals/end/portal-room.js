// Shutting the stronghold's portal room: every gap in its walls, floor and ceiling is filled, so
// that nothing walks in while the bot waits there. The room is always built the same way around
// the portal: 11 wide, 16 long and 8 high, the entrance at the far end of the stairs.
const { Vec3 } = require('vec3')
const { tryGoto, NEIGHBOURS } = require('../../skills/moving/move')
const { best } = require('../../skills/crafting/inventory')

const FILL = ['cobblestone', 'cobbled_deepslate', 'deepslate', 'stone', 'netherrack', 'dirt', 'end_stone']
// walls 5 to the sides and behind the portal, 10 towards the entrance; floor 3 below the frames
const SIDE = 5
const BACK = 5
const FRONT = 10
const FLOOR = -3
const ROOF = 4

// The portal's middle (on the height of the frames) and the way to the entrance.
function room (ctx) {
  const { bot, mcData } = ctx
  const find = (name, point, maxDistance, count) => bot.findBlocks({ matching: mcData.blocksByName[name].id, point, maxDistance, count })
  const frames = find('end_portal_frame', bot.entity.position, 32, 12)
  if (frames.length < 12) return null
  const centre = frames.reduce((sum, p) => sum.plus(p), new Vec3(0, 0, 0)).scaled(1 / frames.length).floored()
  // the stairs up to the portal (or else the spawner on them) lie towards the entrance
  let marks = find('stone_brick_stairs', centre, 9, 64).filter((p) => p.y <= centre.y && centre.y - p.y <= 3)
  if (!marks.length) marks = find('spawner', centre, 9, 1)
  if (!marks.length) return null
  const sum = marks.reduce((s, p) => s.plus(p.minus(centre)), new Vec3(0, 0, 0))
  const front = Math.abs(sum.x) > Math.abs(sum.z) ? new Vec3(Math.sign(sum.x), 0, 0) : new Vec3(0, 0, Math.sign(sum.z))
  const side = new Vec3(front.z, 0, front.x)
  const at = (s, y, f) => centre.plus(side.scaled(s)).plus(front.scaled(f)).offset(0, y, 0)
  return { centre, front, at }
}

// the cells of the room's shell, each with the cell of the room next to it
function shell (r) {
  const cells = []
  for (let s = -SIDE; s <= SIDE; s++) {
    for (let y = FLOOR; y <= ROOF; y++) {
      for (let f = -BACK; f <= FRONT; f++) {
        const faces = (Math.abs(s) === SIDE) + (y === FLOOR || y === ROOF) + (f === -BACK || f === FRONT)
        // edges and corners touch no cell of the room
        if (faces !== 1) continue
        const inner = r.at(Math.abs(s) === SIDE ? s - Math.sign(s) : s,
          y === FLOOR ? y + 1 : y === ROOF ? y - 1 : y,
          f === FRONT ? f - 1 : f === -BACK ? f + 1 : f)
        cells.push({ pos: r.at(s, y, f), inner })
      }
    }
  }
  return cells
}

const openCells = (ctx, r) => shell(r).filter(({ pos }) => ctx.bot.blockAt(pos)?.boundingBox === 'empty')

function inside (ctx, r) {
  const p = ctx.bot.entity.position.minus(r.centre.offset(0.5, 0, 0.5))
  const f = p.x * r.front.x + p.z * r.front.z
  const s = p.x * r.front.z + p.z * r.front.x
  return Math.abs(s) < SIDE - 0.5 && f > -BACK + 0.5 && f < FRONT - 0.5 && p.y > FLOOR - 0.5 && p.y < ROOF
}

const block = (ctx) => ctx.bot.inventory.items().find((i) => FILL.includes(i.name))

const solid = (b) => b?.boundingBox === 'block' && !/chest|furnace|table|_bed$|spawner|end_portal/.test(b.name)

async function fill (ctx, r, { pos, inner }) {
  const { bot } = ctx
  const taken = () => {
    const me = bot.entity.position.floored()
    return me.x === pos.x && me.z === pos.z && pos.y >= me.y && pos.y <= me.y + 1
  }
  const far = () => bot.entity.position.offset(0, 1.62, 0).distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4.3
  // from within the room, so as not to shut itself out
  if (taken() || far() || !inside(ctx, r)) {
    const stand = inner.plus(inner.minus(pos))
    await tryGoto(ctx, new ctx.goals.GoalNear(stand.x, stand.y, stand.z, 2), { timeout: 20000 })
    if (taken()) await tryGoto(ctx, new ctx.goals.GoalNear(r.centre.x, r.centre.y, r.centre.z, 4), { timeout: 20000 })
  }
  if (taken() || far()) return false
  const side = NEIGHBOURS.find((n) => solid(bot.blockAt(pos.plus(n))))
  const item = block(ctx)
  if (!side || !item) return false
  await bot.equip(item, 'hand')
  await bot.placeBlock(bot.blockAt(pos.plus(side)), side.scaled(-1)).catch((err) => ctx.log.debug?.(err.message))
  return bot.blockAt(pos)?.boundingBox === 'block'
}

// Go into the portal room and close every gap. Returns how many are left open.
// Silverfish keep coming as long as it stands, and in a shut room there is no getting away from
// them. They also break off the walk to it, so it takes more than one try.
async function breakSpawner (ctx) {
  const { bot } = ctx
  const portal = new Vec3(...ctx.memory.get('endPortal'))
  const find = () => bot.findBlocks({ matching: bot.registry.blocksByName.spawner.id, maxDistance: 24, count: 8 }).find((p) => p.distanceTo(portal) < 16)
  if (!find()) return
  ctx.think('Breaking the silverfish spawner')
  for (let attempt = 0, at; attempt < 4 && (at = find()); attempt++) {
    await ctx.checkpoint()
    if (!await tryGoto(ctx, new ctx.goals.GoalNear(at.x, at.y, at.z, 3), { timeout: 30000, interruptible: false })) continue
    const pickaxe = best(ctx, 'pickaxe')
    if (pickaxe) await bot.equip(pickaxe, 'hand')
    await bot.dig(bot.blockAt(at)).catch(() => {})
  }
  if (find()) ctx.log.warn('Portal room: the silverfish spawner is still there')
}

async function seal (ctx) {
  const { bot } = ctx
  const r = room(ctx)
  if (!r) {
    ctx.log.warn('Portal room: cannot tell which way it faces, leaving it open')
    return 0
  }
  if (!inside(ctx, r)) {
    const way = r.at(0, -1, 5)
    await tryGoto(ctx, new ctx.goals.GoalNear(way.x, way.y, way.z, 2), { timeout: 45000 })
    if (!inside(ctx, r)) return openCells(ctx, r).length
  }
  await breakSpawner(ctx)
  let open = openCells(ctx, r)
  if (!open.length) return 0
  ctx.think(`Shutting the portal room, ${open.length} gaps to fill`)
  // round after round: a wide gap is closed from its rim inwards
  for (let round = 0; round < 6 && open.length; round++) {
    let filled = 0
    // nearest first, and from the floor up
    const me = bot.entity.position
    open.sort((a, b) => a.pos.distanceTo(me) + a.pos.y * 0.5 - b.pos.distanceTo(me) - b.pos.y * 0.5)
    for (const cell of open) {
      await ctx.checkpoint()
      if (!block(ctx)) return openCells(ctx, r).length
      if (bot.blockAt(cell.pos)?.boundingBox === 'block') continue
      if (await fill(ctx, r, cell)) filled++
    }
    open = openCells(ctx, r)
    if (!filled) break
  }
  if (open.length) ctx.log.warn(`Portal room: ${open.length} gaps left, first at ${open[0].pos}`)
  return open.length
}

module.exports = { seal, room, inside, openCells }
