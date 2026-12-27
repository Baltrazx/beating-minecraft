// The fight on a made-up flat floor: a spawner, blazes where the test puts them, a bot that
// arrives wherever it is sent. No physics; what is tried is which decisions are taken.
const path = require('path')
const assert = require('assert')
const EventEmitter = require('events')

module.exports = async function (R, req, test) {
  const { Vec3 } = req('vec3')
  // walking is instant: stand-ins for the two helpers that need a real world, before the files of
  // goals/nether take hold of them
  const move = require(path.join(R, 'bot/skills/moving/move.js'))
  const arrive = async (ctx, goal) => { ctx.bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5); ctx.bot.walks++; return true }
  move.tryGoto = arrive
  // center() was in shelter.js before, where a frozen version still has it
  for (const file of ['moving/footing.js', 'building/shelter.js']) {
    const from = require(path.join(R, 'bot/skills', file))
    if (from.center) from.center = async () => {}
  }
  require(path.join(R, 'bot/skills/building/build.js')).placeAt = async (ctx, name, pos) => ctx.placed.add(`${pos}`)
  for (const file of Object.keys(require.cache)) if (file.startsWith(path.join(R, 'bot/goals/nether'))) delete require.cache[file]
  const { blazeFight: fight } = require(path.join(R, 'bot/goals/nether'))

  const SPAWNER = new Vec3(0, 70, 0)
  function world ({ health = 20, food = 20, items = {}, at = new Vec3(9.5, 70, 0.5) } = {}) {
    const placed = new Set()
    const bot = new EventEmitter()
    const inventory = { golden_apple: 4, cooked_beef: 32, cobblestone: 192, iron_sword: 1, ...items }
    const blockAt = (p) => {
      const c = p.floored()
      const solid = c.y < 70 || c.equals(SPAWNER) || placed.has(`${c}`)
      return { name: c.equals(SPAWNER) ? 'spawner' : solid ? 'nether_bricks' : 'air', boundingBox: solid ? 'block' : 'empty', position: c }
    }
    Object.assign(bot, {
      walks: 0,
      eaten: [],
      attacks: 0,
      health,
      food,
      blockAt,
      entity: { id: 1, position: at, onGround: true, velocity: new Vec3(0, -0.2, 0), height: 1.8 },
      entities: {},
      heldItem: null,
      inventory: { slots: { 45: { name: 'shield' } }, items: () => [] },
      _client: new EventEmitter(),
      pathfinder: { setGoal () {} },
      setControlState (c, on) { if (c === 'jump') bot.entity.onGround = !on },
      getControlState: () => false,
      clearControlStates () {},
      activateItem (off) {
        if (off || !bot.heldItem) return
        const name = bot.heldItem.name
        if (!/beef|apple/.test(name)) return
        setTimeout(() => { inventory[name]--; bot.eaten.push(name); if (name === 'golden_apple') bot.health = 20 }, 100)
      },
      deactivateItem () {},
      lookAt: async () => {},
      equip: async (item) => { bot.heldItem = { name: item.name } },
      findBlocks: () => [],
      nearestEntity: (match) => Object.values(bot.entities).find((e) => e !== bot.entity && match(e)),
      world: {
        // only what was built blocks the view (the floor is below every ray used here)
        raycast (from, dir, length) {
          for (let d = 0; d < length; d += 0.1) if (placed.has(`${from.plus(dir.scaled(d)).floored()}`)) return {}
          return null
        }
      },
      attack (e) {
        bot.attacks++
        if (bot.attacks >= 3) { delete bot.entities[e.id]; bot.emit('entityDead', e) }
      }
    })
    const logged = []
    const ctx = {
      bot,
      logged,
      aborted: null,
      Abort: class extends Error {},
      blacklist: new Set(),
      memory: new Map(),
      mcData: { blocksByName: { fire: { id: 1 }, soul_fire: { id: 2 } } },
      goals: { GoalNear: function (x, y, z) { return { x, y, z } }, GoalBlock: function (x, y, z) { return { x, y, z } } },
      movements: { canDig: true },
      log: { add: (l, t) => logged.push(t), warn: (t) => logged.push(t) },
      think: (t) => logged.push(t),
      checkpoint: async () => {},
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
      count: (n) => [].concat(n).reduce((a, x) => a + (inventory[x] || 0), 0),
      item: (n) => { const name = n instanceof RegExp ? Object.keys(inventory).find((k) => n.test(k)) : [].concat(n).find((x) => inventory[x]); return name && inventory[name] ? { name } : null }
    }
    ctx.blaze = (id, x, y, z, charging) => (bot.entities[id] = { id, name: 'blaze', position: new Vec3(x, y, z), height: 1.8, metadata: { 16: charging ? 1 : 0 } })
    ctx.placed = placed
    return ctx
  }
  const thoughts = (ctx) => ctx.logged.join(' / ')

  await test('post: five to seven blocks off the spawner, wall towards it, back open', () => {
    const ctx = world()
    const post = fight.pickPost(ctx, SPAWNER)
    const range = Math.hypot(post.x, post.z)
    assert(range >= 5 && range <= 7, `${post}`)
    const walls = fight.postWalls(post, SPAWNER)
    assert.strictEqual(walls.length, 10)
    const off = (p) => Math.hypot(p.x, p.z)
    assert(walls.every((p) => off(p) <= range + 0.8), 'a wall block lies behind the post')
  })

  await test('badly hurt in full view: golden apple at once', async () => {
    const ctx = world({ health: 6 })
    ctx.blaze(2, 2.5, 70, 0.5, true)
    assert.strictEqual(await fight.emergency(ctx), true)
    assert.deepStrictEqual(ctx.bot.eaten, ['golden_apple'])
  })

  await test('badly hurt and no apple: beef; with a full stomach nothing', async () => {
    const ctx = world({ health: 6, food: 15, items: { golden_apple: 0 } })
    ctx.blaze(2, 2.5, 70, 0.5, true)
    assert.strictEqual(await fight.emergency(ctx), true)
    assert.deepStrictEqual(ctx.bot.eaten, ['cooked_beef'])
    ctx.bot.food = 20
    assert.strictEqual(await fight.emergency(ctx), false)
  })

  await test('not badly hurt: no meal while a volley is due', async () => {
    const ctx = world({ health: 15 })
    ctx.blaze(2, 2.5, 70, 0.5, true)
    ctx.charging = new Map([[2, Date.now() - 2000]])
    ctx.bot.heldItem = { name: 'cooked_beef' }
    await assert.rejects(fight.meal(ctx), /in sight/)
  })

  await test('target: the near one that few others watch over', () => {
    const ctx = world()
    ctx.blaze(2, 2.5, 70, 0.5)
    ctx.blaze(3, 2.5, 70, 2.5)
    ctx.blaze(4, 3.5, 70, -3.5)
    for (let y = 70; y < 73; y++) for (let x = -4; x <= 3; x++) ctx.placed.add(`${new Vec3(x, y, -1)}`)
    assert.strictEqual(fight.pickTarget(ctx, SPAWNER.offset(0.5, 0, 0.5), 70, false).id, 4)
  })

  await test('round: to the post, wall up, out for one blaze, kill it', async () => {
    const ctx = world()
    ctx.blaze(2, 3.5, 70, 0.5)
    await fight.round(ctx, SPAWNER, () => false)
    assert(ctx.placed.size >= 8, `${ctx.placed.size} blocks placed`)
    assert.strictEqual(ctx.bot.entities[2], undefined, `blaze alive: ${thoughts(ctx)}`)
  })

  await test('round: hurt, it stays behind the wall and eats until fit', async () => {
    const ctx = world({ health: 9 })
    ctx.blaze(2, 3.5, 70, 0.5)
    let calls = 0
    // the apple heals the made-up bot fully: after it the sortie may follow
    await fight.round(ctx, SPAWNER, () => ++calls > 200)
    assert.strictEqual(ctx.bot.eaten[0], 'golden_apple', thoughts(ctx))
  })

  await test('sortie: ends without attacking when health is short', async () => {
    const ctx = world({ health: 11, at: new Vec3(5.5, 70, 0.5) })
    ctx.blaze(2, 0.5, 70, 4.5)
    await fight.sortie(ctx, ctx.bot.entities[2], SPAWNER.offset(0.5, 0, 0.5), () => false)
    assert.strictEqual(ctx.bot.attacks, 0)
  })
}
