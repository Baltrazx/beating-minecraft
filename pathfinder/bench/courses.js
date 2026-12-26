// Courses for the test server, each built from scratch before every run so that both pathfinders
// meet exactly the same blocks. Overworld courses lie near 40000/40000, Nether ones near 5000/5000.

const OVER = 'minecraft:overworld'
const NETHER = 'minecraft:the_nether'

// a deterministic "random", the same in every run
function random (seed) {
  return () => {
    seed = (seed * 48271) % 2147483647
    return seed / 2147483647
  }
}

// commands relative to the course origin
function builder (dimension, [ox, oy, oz]) {
  const commands = []
  const run = (command) => commands.push(`execute in ${dimension} run ${command}`)
  const at = (x, y, z) => `${ox + x} ${oy + y} ${oz + z}`
  // a box of one block, split so that each fill stays within the server's limit
  const fill = (x1, y1, z1, x2, y2, z2, block) => {
    const width = z2 - z1 + 1
    const height = y2 - y1 + 1
    const step = Math.max(1, Math.floor(32000 / (width * height)))
    for (let x = x1; x <= x2; x += step) run(`fill ${at(x, y1, z1)} ${at(Math.min(x2, x + step - 1), y2, z2)} ${block}`)
  }
  const set = (x, y, z, block) => run(`setblock ${at(x, y, z)} ${block}`)
  // air above a floor at level -1
  const ground = (x1, z1, x2, z2, block = 'stone', clear = 8) => {
    fill(x1, 0, z1, x2, clear, z2, 'air')
    fill(x1, -1, z1, x2, -1, z2, block)
  }
  return { commands, run, fill, set, ground, at }
}

// a closed floor and walls, so that nothing leads round the course through the world below it
function sealed (b, x1, z1, x2, z2) {
  b.fill(x1, -4, z1, x2, -4, z2, 'barrier')
  for (const z of [z1, z2]) b.fill(x1, -3, z, x2, 10, z, 'barrier')
  for (const x of [x1, x2]) b.fill(x, -3, z1, x, 10, z2, 'barrier')
}

const courses = []
let slot = 0
function course (name, options) {
  const dimension = options.dimension ?? OVER
  const nether = dimension === NETHER
  const origin = nether ? [5000 + (options.slot ?? 0) * 200, 70, 5000] : [40000 + slot++ * 208, 100, 40000]
  const b = builder(dimension, origin)
  options.build(b)
  const world = (p) => [origin[0] + p[0], origin[1] + p[1], origin[2] + p[2]]
  courses.push({
    name,
    dimension,
    origin,
    start: world(options.start),
    // bounds for forceload and clean-up, relative
    box: options.box,
    commands: b.commands,
    items: options.items ?? [],
    timeout: options.timeout ?? 90000,
    goal: (goals) => options.goal(goals, origin),
    then: (options.then ?? []).map((goal) => (goals) => goal(goals, origin)),
    expect: options.expect,
    dry: options.dry,
    // the goal is taken away, as a skill does at a threat, the next time the bot is in the air
    // or sneaking past this far east; a second later it is given back
    bridge: options.bridge,
    swim: options.swim,
    interrupt: (options.interrupt ?? []).map((x) => origin[0] + x),
    // things that happen on the way, once the bot has got this far east
    events: (options.events ?? []).map(({ at, commands }) => {
      const later = builder(dimension, origin)
      commands(later)
      return { x: origin[0] + at, commands: later.commands }
    }),
    follow: options.follow && { ...options.follow, path: options.follow.path.map(world) }
  })
}

const nearXZ = (x, z, range = 1) => (goals, [ox, , oz]) => new goals.GoalNearXZ(ox + x, oz + z, range)
const near = (x, y, z, range = 1) => (goals, [ox, oy, oz]) => new goals.GoalNear(ox + x, oy + y, oz + z, range)

course('flat', {
  box: [-4, -8, 154, 8],
  build: (b) => b.ground(-4, -8, 154, 8),
  start: [0, 0, 0],
  goal: nearXZ(150, 0)
})

course('any-angle', {
  box: [-4, -4, 84, 44],
  build: (b) => b.ground(-4, -4, 84, 44),
  start: [0, 0, 0],
  goal: nearXZ(77, 31)
})

course('long-unloaded', {
  box: [-4, -6, 404, 6],
  build: (b) => b.ground(-4, -6, 404, 6, 'stone', 4),
  start: [0, 0, 0],
  goal: nearXZ(398, 0, 2),
  timeout: 150000
})

course('terrain', {
  box: [-4, -14, 90, 14],
  build: (b) => {
    b.fill(-4, -6, -14, 90, 12, 14, 'air')
    b.fill(-4, -6, -14, 90, -6, 14, 'stone')
    const next = random(7)
    for (let x = -4; x <= 90; x += 2) {
      for (let z = -14; z <= 14; z += 2) {
        let h = Math.round(2.4 * Math.sin(x / 6) + 2 * Math.cos(z / 3.5 + x / 9) + next() * 1.4) - 1
        if (x < 4 || x > 82) h = -1
        b.fill(x, -5, z, Math.min(90, x + 1), h, Math.min(14, z + 1), 'dirt')
      }
    }
    // cliffs at the sides: no way round
    b.fill(-4, -5, -14, 90, 7, -14, 'stone')
    b.fill(-4, -5, 14, 90, 7, 14, 'stone')
  },
  start: [0, 0, 0],
  goal: nearXZ(86, 0)
})

course('obstacles', {
  box: [-4, -11, 66, 11],
  build: (b) => {
    b.ground(-4, -11, 66, 11)
    for (const side of [-11, 11]) b.fill(-4, 0, side, 66, 3, side, 'stone')
    // walls with a gap at alternating ends
    b.fill(8, 0, -10, 8, 2, 6, 'stone')
    b.fill(16, 0, -6, 16, 2, 10, 'stone')
    // a fence with one opening
    b.fill(24, 0, -10, 24, 0, 10, 'oak_fence')
    b.set(24, 0, -7, 'air')
    // a row to jump onto and off again, slabs, stairs up to a platform and down
    b.fill(30, 0, -10, 30, 0, 10, 'stone')
    b.fill(34, 0, -10, 35, 0, 10, 'stone_slab')
    for (let i = 0; i < 3; i++) b.fill(39 + i, 0, -10, 39 + i, i, 10, 'stone')
    b.fill(42, 0, -10, 45, 2, 10, 'stone')
    for (let i = 0; i < 3; i++) b.fill(46 + i, 0, -10, 46 + i, 2 - i, 10, 'stone')
    // a maze of posts
    const next = random(11)
    for (let x = 51; x <= 60; x += 2) for (let z = -10; z <= 10; z++) if (next() < 0.4) b.fill(x, 0, z, x, 2, z, 'oak_log')
  },
  start: [0, 0, 0],
  goal: near(64, 0, 0)
})

course('hazards', {
  box: [-4, -9, 54, 9],
  build: (b) => {
    b.ground(-4, -9, 54, 9)
    b.fill(-4, -3, -9, 54, -2, 9, 'stone')
    for (const side of [-9, 9]) b.fill(-4, 0, side, 54, 3, side, 'barrier')
    const next = random(23)
    for (let x = 4; x <= 46; x += 2) {
      for (let z = -8; z <= 8; z += 2) {
        if (next() > 0.55) continue
        const kind = Math.floor(next() * 6)
        const px = x + (next() < 0.5 ? 1 : 0)
        if (kind === 0) { b.set(px, -1, z, 'sand'); b.set(px, 0, z, 'cactus') }
        if (kind === 1) b.set(px, -1, z, 'magma_block')
        if (kind === 2) b.set(px, 0, z, 'campfire')
        if (kind === 3) b.set(px, -1, z, 'powder_snow')
        if (kind === 4) { b.set(px, -1, z, 'grass_block'); b.set(px, 0, z, 'sweet_berry_bush[age=3]') }
        if (kind === 5) b.set(px, -1, z, 'lava')
      }
    }
    sealed(b, -4, -9, 54, 9)
  },
  start: [0, 0, 0],
  goal: near(50, 0, 0)
})

course('gaps', {
  box: [-4, -3, 50, 3],
  build: (b) => {
    b.fill(-4, -4, -3, 50, 6, 3, 'air')
    b.fill(-4, -4, -3, 50, -4, 3, 'stone')
    b.fill(-4, -3, -2, 50, -1, 2, 'stone')
    for (const side of [-3, 3]) b.fill(-4, -3, side, 50, 3, side, 'barrier')
    for (const [x, width] of [[6, 1], [12, 1], [18, 2], [26, 1], [31, 2], [39, 2]]) b.fill(x, -3, -2, x + width - 1, -1, 2, 'air')
  },
  start: [0, 0, 0],
  goal: near(46, 0, 0),
  timeout: 40000
})

course('lava-paths', {
  box: [-4, -9, 44, 9],
  build: (b) => {
    b.ground(-4, -9, 44, 9)
    b.fill(-4, -3, -9, 44, -2, 9, 'stone')
    for (const side of [-9, 9]) b.fill(-4, 0, side, 44, 3, side, 'barrier')
    b.fill(5, -1, -8, 35, -1, 8, 'lava')
    // one winding path, mostly three wide, with narrow stretches
    for (const [x1, z1, x2, z2] of [[5, -1, 12, 1], [10, -6, 12, 1], [10, -6, 22, -5], [21, -6, 22, 5], [21, 4, 30, 5], [28, -1, 30, 5], [28, -1, 35, 0]]) {
      b.fill(x1, -1, z1, x2, -1, z2, 'stone')
    }
    sealed(b, -4, -9, 44, 9)
  },
  start: [0, 0, 0],
  goal: near(40, 0, 0)
})

course('bridge-lava', {
  box: [-6, -6, 30, 6],
  build: (b) => {
    b.ground(-6, -6, 30, 6)
    b.fill(-6, -4, -6, 30, -2, 6, 'stone')
    b.fill(4, -3, -5, 20, -1, 5, 'lava')
    for (const side of [-6, 6]) b.fill(-6, -1, side, 30, 4, side, 'barrier')
  },
  bridge: { turns: 0 },
  start: [0, 0, 0],
  goal: near(25, 0, 0),
  items: ['cobblestone 64']
})

course('pillar-up', {
  box: [-6, -6, 14, 6],
  build: (b) => {
    b.ground(-6, -6, 14, 6, 'stone', 16)
    b.fill(8, 9, -2, 12, 9, 2, 'oak_planks')
  },
  start: [0, 0, 0],
  goal: near(10, 10, 0),
  items: ['cobblestone 64', 'iron_pickaxe'],
  timeout: 60000
})

// Scaffolding. The library treats it as a wall and builds with nothing here but what it is given.
// distance=0 as if each stood on firm ground: set with the default state the server may take a
// column down again while it is being built
const column = (b, x, from, to, z = 0) => { for (let y = from; y <= to; y++) b.set(x, y, z, 'scaffolding[distance=0,bottom=false]') }

// up onto a ledge ten high with nothing but scaffolding to build with
course('scaffold-tower', {
  box: [-6, -6, 14, 6],
  build: (b) => {
    b.ground(-6, -6, 14, 6, 'stone', 16)
    b.fill(8, 9, -2, 12, 9, 2, 'oak_planks')
  },
  start: [0, 0, 0],
  goal: near(10, 10, 0),
  items: ['scaffolding 64'],
  timeout: 60000
})

// up a column that stands, along a ledge, and down another
course('scaffold-climb', {
  box: [-4, -4, 24, 4],
  build: (b) => {
    b.ground(-4, -4, 24, 4, 'stone', 16)
    b.fill(6, 0, -4, 14, 7, 4, 'bedrock')
    column(b, 5, 0, 7)
    column(b, 15, 0, 7)
  },
  start: [0, 0, 0],
  goal: near(20, 0, 0),
  timeout: 60000
})

// six out from a column over lava, and on to the other side
course('scaffold-reach', {
  box: [-4, -3, 20, 3],
  build: (b) => {
    b.ground(-4, -3, 20, 3, 'bedrock', 16)
    b.fill(-4, 0, -3, 20, 5, -3, 'barrier')
    b.fill(-4, 0, 3, 20, 5, 3, 'barrier')
    b.fill(-4, 0, -2, 4, 2, 2, 'bedrock')
    column(b, 4, 0, 2)
    b.fill(5, -1, -2, 10, -1, 2, 'lava')
    b.fill(11, 0, -2, 20, 2, 2, 'bedrock')
  },
  start: [0, 3, 0],
  goal: near(15, 3, 0),
  items: ['scaffolding 32'],
  timeout: 60000
})

// up a tower of its own, down again and away: the tower has to be gone and back in the pack
course('scaffold-reclaim', {
  box: [-6, -6, 20, 6],
  build: (b) => {
    b.ground(-6, -6, 20, 6, 'stone', 16)
    b.fill(8, 9, -2, 12, 9, 2, 'oak_planks')
  },
  start: [0, 0, 0],
  goal: near(10, 10, 0),
  then: [near(3, 0, 0), near(16, 0, 0)],
  expect: { scaffolding: 64 },
  items: ['scaffolding 64'],
  timeout: 60000
})

// up into the open air and off again somewhere far: what was put up has to come along
course('scaffold-top', {
  box: [-4, -4, 44, 4],
  build: (b) => b.ground(-4, -4, 44, 4, 'stone', 16),
  start: [0, 0, 0],
  goal: near(4, 8, 0, 0),
  then: [near(40, 0, 0), near(36, 0, 0)],
  expect: { scaffolding: 64 },
  items: ['scaffolding 64'],
  timeout: 60000
})

// off a high ledge into the top of a low stack
course('scaffold-drop', {
  box: [-4, -4, 16, 4],
  build: (b) => {
    b.ground(-4, -4, 16, 4, 'stone', 18)
    b.fill(-4, 0, -4, 4, 11, 4, 'bedrock')
    column(b, 5, 0, 1)
  },
  start: [0, 12, 0],
  goal: near(10, 0, 0),
  timeout: 60000
})

course('dig-buried', {
  box: [-6, -8, 26, 8],
  build: (b) => {
    b.ground(-6, -8, 26, 8, 'stone', 12)
    b.fill(4, -8, -8, 26, 6, 8, 'stone')
    b.fill(18, -5, 0, 18, -4, 0, 'air')
  },
  start: [0, 0, 0],
  goal: near(18, -5, 0, 0),
  items: ['iron_pickaxe', 'iron_shovel']
})

course('caves', {
  box: [-4, -12, 46, 12],
  build: (b) => {
    b.ground(-4, -12, 46, 12, 'stone', 12)
    b.fill(4, -10, -12, 46, 8, 12, 'deepslate')
    const tunnel = [[0, 0, 0], [10, 0, 0], [10, 0, 8], [18, 3, 8], [18, 3, -6], [26, -2, -6], [26, -2, 4], [34, -6, 4], [34, -6, -9], [42, -6, -9]]
    for (let i = 1; i < tunnel.length; i++) {
      const [ax, ay, az] = tunnel[i - 1]
      const [bx, by, bz] = tunnel[i]
      const steps = Math.abs(bx - ax) + Math.abs(bz - az)
      for (let s = 0; s <= steps; s++) {
        const t = s / steps
        const x = Math.round(ax + (bx - ax) * t)
        const y = Math.round(ay + (by - ay) * t)
        const z = Math.round(az + (bz - az) * t)
        b.fill(x, y, z, x, y + 2, z, 'air')
      }
    }
  },
  start: [0, 0, 0],
  goal: near(42, -6, -9)
})

course('water-crossing', {
  box: [-4, -8, 46, 8],
  build: (b) => {
    b.ground(-4, -8, 46, 8)
    b.fill(-4, -6, -8, 46, -2, 8, 'stone')
    for (const side of [-8, 8]) b.fill(-4, 0, side, 46, 3, side, 'barrier')
    // a shallow ford, then a deep pool with banks one above the water
    b.fill(5, -1, -7, 9, -1, 7, 'water')
    b.fill(14, -5, -7, 30, -2, 7, 'water')
    b.fill(14, -1, -7, 30, -1, 7, 'air')
  },
  start: [0, 0, 0],
  goal: near(40, 0, 0),
  items: ['iron_pickaxe']
})

course('boat', {
  box: [-4, -12, 90, 12],
  build: (b) => {
    b.ground(-4, -12, 90, 12)
    b.fill(-4, -5, -12, 90, -2, 12, 'stone')
    for (const side of [-12, 12]) b.fill(-4, -1, side, 90, 3, side, 'stone')
    b.fill(5, -4, -11, 75, -1, 11, 'water')
  },
  start: [0, 0, 0],
  goal: nearXZ(84, 0, 2),
  items: ['oak_boat', 'iron_pickaxe']
})

course('cliff-down', {
  box: [-6, -6, 30, 6],
  build: (b) => {
    b.ground(-6, -6, 30, 6, 'stone', 24)
    b.fill(-6, 0, -6, 6, 15, 6, 'stone')
  },
  start: [0, 16, 0],
  goal: near(20, 0, 0),
  items: ['water_bucket', 'iron_pickaxe', 'cobblestone 32']
})

course('cliff-up', {
  box: [-6, -6, 30, 6],
  build: (b) => {
    b.ground(-6, -6, 30, 6, 'stone', 20)
    b.fill(12, 0, -6, 30, 9, 6, 'stone')
  },
  start: [0, 0, 0],
  goal: near(20, 10, 0),
  items: ['cobblestone 64', 'iron_pickaxe']
})

course('doors-ladders', {
  box: [-4, -6, 30, 6],
  build: (b) => {
    b.ground(-4, -6, 30, 6, 'stone', 16)
    b.fill(6, 0, -6, 6, 6, 6, 'bedrock')
    b.set(6, 0, 2, 'oak_door[half=lower,facing=east]')
    b.set(6, 1, 2, 'oak_door[half=upper,facing=east]')
    b.fill(12, 0, -6, 12, 6, 6, 'bedrock')
    b.set(12, 0, -3, 'oak_fence_gate[facing=east]')
    b.set(12, 1, -3, 'air')
    b.fill(20, 0, -6, 30, 8, 6, 'bedrock')
    b.fill(19, 0, 0, 19, 8, 0, 'ladder[facing=west]')
  },
  start: [0, 0, 0],
  goal: near(25, 9, 0)
})

course('follow', {
  box: [-4, -16, 50, 16],
  build: (b) => {
    b.ground(-4, -16, 50, 16)
    b.fill(12, 0, -16, 12, 2, 4, 'stone')
    b.fill(24, 0, -4, 24, 2, 16, 'stone')
  },
  start: [0, 0, 0],
  goal: near(40, 0, 0),
  // the target walks this way, four blocks a second
  follow: { path: [[5, 0, 0], [12, 0, 8], [20, 0, 8], [24, 0, -10], [34, 0, -8], [40, 0, 0]], speed: 4 }
})

// --- blocks that are not whole cubes ---

// a corridor with glass walls, so that the only way is through what is built in it
function corridor (b, length, floor = 'stone') {
  b.ground(-4, -6, length, 6, 'stone', 12)
  b.fill(-4, -3, -6, length, -2, 6, floor)
  // no way out below or over the sides: what is built in the corridor is what is measured
  b.fill(-4, -4, -6, length, -4, 6, 'barrier')
  for (const side of [-6, 6]) b.fill(-4, -3, side, length, 10, side, 'barrier')
  for (const end of [-4, length]) b.fill(end, -3, -6, end, 10, 6, 'barrier')
}
const across = (b, x, block, y = 0) => b.fill(x, y, -5, x, y, 5, block)

course('half-blocks', {
  box: [-4, -6, 62, 6],
  build: (b) => {
    corridor(b, 62)
    // up onto a platform and down by slabs, no jump needed
    across(b, 5, 'stone_slab')
    across(b, 6, 'stone')
    across(b, 7, 'stone_slab[type=top]')
    b.fill(7, 0, -5, 7, 0, 5, 'stone')
    across(b, 7, 'stone_slab', 1)
    b.fill(8, 0, -5, 10, 1, 5, 'stone')
    across(b, 11, 'stone')
    across(b, 11, 'stone_slab', 1)
    across(b, 12, 'stone')
    across(b, 13, 'stone_slab')
    // stairs up and over
    across(b, 16, 'oak_stairs[facing=east]')
    across(b, 17, 'stone')
    across(b, 17, 'oak_stairs[facing=east]', 1)
    across(b, 18, 'stone')
    across(b, 18, 'oak_stairs[facing=west]', 1)
    across(b, 19, 'oak_stairs[facing=west]')
    // snow of every depth, then carpet
    for (const [x, layers] of [[22, 2], [23, 4], [24, 6], [25, 8], [26, 5], [27, 1]]) across(b, x, `snow[layers=${layers}]`)
    across(b, 29, 'red_carpet')
    // a row of beds
    for (let z = -5; z <= 5; z++) {
      b.set(32, 0, z, 'red_bed[facing=east,part=foot]')
      b.set(33, 0, z, 'red_bed[facing=east,part=head]')
    }
    // low and odd-high things
    across(b, 36, 'daylight_detector')
    across(b, 38, 'enchanting_table')
    across(b, 40, 'stonecutter')
    b.fill(42, -1, -5, 43, -1, 5, 'dirt_path')
    b.fill(44, -1, -5, 45, -1, 5, 'farmland')
    across(b, 47, 'chest')
    across(b, 49, 'lectern[facing=west]')
    across(b, 49, 'air')
    across(b, 50, 'cauldron')
    across(b, 52, 'end_portal_frame')
    across(b, 54, 'oak_trapdoor[half=bottom]')
    across(b, 56, 'cake')
  },
  start: [0, 0, 0],
  goal: near(60, 0, 0, 0)
})

course('barriers', {
  box: [-4, -6, 58, 6],
  build: (b) => {
    corridor(b, 58)
    // fences, walls, panes and bars, each with one way past
    across(b, 6, 'oak_fence')
    b.set(6, 0, 4, 'air')
    across(b, 11, 'cobblestone_wall')
    b.set(11, 0, -4, 'oak_fence_gate[facing=east]')
    across(b, 16, 'glass_pane')
    across(b, 16, 'glass_pane', 1)
    b.fill(16, 0, 3, 16, 1, 3, 'air')
    across(b, 21, 'iron_bars')
    across(b, 21, 'iron_bars', 1)
    b.fill(21, 0, -2, 21, 1, -2, 'air')
    // a wall that a slab in front makes passable
    across(b, 27, 'stone_brick_wall')
    b.set(26, 0, 2, 'stone_slab')
    b.set(25, 0, 2, 'air')
    // closed door and a trapdoor standing upright in the gap
    b.fill(32, 0, -5, 32, 3, 5, 'stone')
    b.set(32, 0, 0, 'spruce_door[half=lower,facing=east]')
    b.set(32, 1, 0, 'spruce_door[half=upper,facing=east]')
    // thin posts
    for (let z = -5; z <= 5; z += 2) {
      b.set(37, 0, z, 'iron_chain')
      b.set(39, 0, z + 1 > 5 ? z : z + 1, 'bamboo')
      b.set(41, 0, z, 'end_rod')
    }
    // ceiling made of top slabs and trapdoors: just high enough
    b.fill(44, 2, -5, 48, 2, 5, 'stone_slab[type=top]')
    b.fill(49, 1, -5, 49, 3, 5, 'stone')
    b.set(49, 1, 1, 'air')
    b.set(49, 0, -5, 'air')
  },
  start: [0, 0, 0],
  goal: near(54, 0, 0, 0)
})

course('surfaces', {
  box: [-4, -6, 66, 6],
  build: (b) => {
    corridor(b, 66)
    // slow ground with a way round, slow ground without one
    b.fill(5, -1, -5, 9, -1, 3, 'soul_sand')
    b.fill(12, -1, -5, 13, -1, 5, 'mud')
    b.fill(16, -1, -5, 17, -1, 5, 'honey_block')
    b.fill(20, -1, -5, 21, -1, 5, 'slime_block')
    b.fill(24, -1, -5, 27, -1, 5, 'blue_ice')
    // cobweb, powder snow, magma, campfire, berries: all with a gap
    for (const [x, block, gap, y] of [[30, 'cobweb', 4, 0], [33, 'powder_snow', -4, -1], [36, 'magma_block', 3, -1], [39, 'campfire', -3, 0]]) {
      across(b, x, block, y)
      b.set(x, y, gap, y === 0 ? 'air' : 'stone')
    }
    // water with lily pads and waterlogged slabs on it
    b.fill(43, -1, -5, 50, -1, 5, 'water')
    b.fill(43, 0, -5, 46, 0, 0, 'lily_pad')
    b.fill(47, -1, -1, 50, -1, 1, 'stone_slab[type=bottom,waterlogged=true]')
    // a tower of scaffolding up to the goal
    b.fill(56, 0, -6, 66, 4, 6, 'stone')
    b.fill(55, 0, 0, 55, 4, 0, 'scaffolding[distance=0]')
  },
  start: [0, 0, 0],
  goal: near(60, 5, 0, 1),
  items: ['iron_pickaxe']
})

// --- where a jump may or may not be faster ---

course('jump-bends', {
  box: [-4, -6, 76, 22],
  build: (b) => {
    b.ground(-4, -6, 76, 22)
    // walls to weave round
    for (const [x, z1, z2] of [[12, -6, 10], [28, 6, 22], [44, -6, 10], [60, 6, 22]]) b.fill(x, 0, z1, x, 2, z2, 'stone')
  },
  start: [0, 0, 8],
  goal: near(72, 0, 8, 0)
})

course('jump-steps', {
  box: [-4, -4, 76, 4],
  build: (b) => {
    b.ground(-4, -4, 76, 4)
    // gently up, then down again
    const heights = [1, 2, 3, 4, 5, 4, 3, 2, 1]
    heights.forEach((h, i) => b.fill(6 + i * 7, 0, -4, 12 + i * 7, h - 1, 4, 'stone'))
  },
  start: [0, 0, 0],
  goal: near(73, 0, 0, 0)
})

course('jump-slope', {
  box: [-4, -4, 66, 4],
  build: (b) => {
    b.ground(-4, -4, 66, 4, 'stone', 20)
    for (let i = 0; i < 14; i++) b.fill(-4 + (i ? 8 + (i - 1) * 4 : 0), 0, -4, 7 + i * 4, 13 - i, 4, 'stone')
  },
  start: [0, 14, 0],
  goal: near(62, 0, 0, 0)
})

course('jump-ceiling', {
  box: [-4, -3, 66, 3],
  build: (b) => {
    b.ground(-4, -3, 66, 3)
    b.fill(3, 2, -3, 62, 2, 3, 'stone')
    for (const side of [-3, 3]) b.fill(-4, 0, side, 66, 1, side, 'stone')
  },
  start: [0, 0, 0],
  goal: near(62, 0, 0, 0)
})

course('jump-ice', {
  box: [-4, -4, 86, 4],
  build: (b) => b.ground(-4, -4, 86, 4, 'blue_ice'),
  start: [0, 0, 0],
  goal: near(82, 0, 0, 0)
})

course('jump-walkway', {
  box: [-4, -4, 86, 4],
  build: (b) => {
    b.ground(-4, -4, 86, 4)
    b.fill(2, 0, 0, 80, 0, 0, 'oak_planks')
  },
  start: [0, 0, 0],
  goal: near(80, 1, 0, 0)
})

course('nether-terrain', {
  dimension: NETHER,
  slot: 0,
  box: [-6, -14, 70, 14],
  build: (b) => {
    b.fill(-6, -10, -14, 70, 20, 14, 'air')
    b.fill(-6, -10, -14, 70, -8, 14, 'netherrack')
    b.fill(-6, -7, -14, 70, -7, 14, 'lava')
    const next = random(31)
    for (let x = -6; x <= 70; x += 2) {
      for (let z = -14; z <= 14; z += 2) {
        let h = Math.round(2 * Math.sin(x / 5) + 1.6 * Math.cos(z / 3 + x / 7) + next() * 1.6) - 2
        if (x < 4 || x > 62) h = -1
        // holes down to the lava here and there, with ridges between
        else if (next() < 0.09) continue
        b.fill(x, -7, z, Math.min(70, x + 1), h, Math.min(14, z + 1), 'netherrack')
      }
    }
    b.fill(-6, -7, -14, -6, 6, 14, 'netherrack')
    b.fill(70, -7, -14, 70, 6, 14, 'netherrack')
    b.fill(-6, -7, -14, 70, 6, -14, 'netherrack')
    b.fill(-6, -7, 14, 70, 6, 14, 'netherrack')
  },
  start: [0, 0, 0],
  goal: nearXZ(66, 0),
  items: ['netherrack 64', 'iron_pickaxe']
})

course('nether-ledge', {
  dimension: NETHER,
  slot: 1,
  box: [-6, -10, 50, 10],
  build: (b) => {
    b.fill(-6, -12, -10, 50, 16, 10, 'air')
    b.fill(-6, -12, -10, 50, -12, 10, 'netherrack')
    b.fill(-6, -11, -10, 50, -10, 10, 'lava')
    for (const [x1, z1, x2, z2] of [[-6, -3, 4, 3], [5, 0, 14, 0], [14, -6, 14, 0], [15, -6, 26, -6], [26, -6, 26, 5], [27, 5, 36, 5], [36, 0, 36, 5], [37, -3, 46, 3]]) {
      b.fill(x1, -1, z1, x2, -1, z2, 'netherrack')
    }
  },
  start: [0, 0, 0],
  goal: near(43, 0, 0)
})

course('nether-bridge', {
  dimension: NETHER,
  slot: 2,
  box: [-6, -8, 40, 8],
  build: (b) => {
    b.fill(-6, -6, -8, 40, 12, 8, 'air')
    b.fill(-6, -6, -8, 40, -6, 8, 'netherrack')
    b.fill(-6, -5, -8, 40, -5, 8, 'lava')
    b.fill(-6, -1, -4, 4, -1, 4, 'netherrack')
    b.fill(12, -1, -3, 16, -1, 3, 'netherrack')
    b.fill(26, -1, -4, 36, -1, 4, 'netherrack')
  },
  bridge: { turns: 0 },
  start: [0, 0, 0],
  goal: near(33, 0, 0),
  items: ['netherrack 64', 'iron_pickaxe']
})

// a warped forest floor: stems to go round at odd angles, roots and sprouts to walk through
course('warped-woods', {
  dimension: NETHER,
  slot: 3,
  box: [-6, -16, 110, 16],
  build: (b) => {
    b.fill(-6, -4, -16, 110, 14, 16, 'air')
    b.fill(-6, -4, -16, 110, -2, 16, 'netherrack')
    b.fill(-6, -1, -16, 110, -1, 16, 'warped_nylium')
    for (const side of [-16, 16]) b.fill(-6, 0, side, 110, 6, side, 'netherrack')
    const next = random(97)
    const plants = ['warped_roots', 'nether_sprouts', 'warped_fungus']
    for (let x = 3; x <= 101; x++) {
      for (let z = -15; z <= 15; z++) {
        const r = next()
        // thicker in the far half, so that long straight stretches give way to short ones
        if (r < (x < 55 ? 0.008 : 0.07)) b.fill(x, 0, z, x, 3 + Math.floor(next() * 3), z, 'warped_stem')
        else if (r < 0.3) b.set(x, 0, z, plants[Math.floor(next() * 3)])
      }
    }
  },
  start: [0, 0, 0],
  goal: nearXZ(106, 0)
})

// far beyond what is loaded at the start: walls to go round, and two pockets that lead nowhere
course('long-traps', {
  box: [-4, -30, 484, 30],
  build: (b) => {
    b.ground(-4, -30, 484, 30, 'stone', 5)
    for (const side of [-30, 30]) b.fill(-4, 0, side, 484, 4, side, 'bedrock')
    for (const [x, z1, z2] of [[60, -30, 12], [130, -12, 30], [330, -30, 18], [400, -18, 30]]) b.fill(x, 0, z1, x, 4, z2, 'bedrock')
    // open towards the start, closed behind and at the sides
    for (const [x, z] of [[220, 0], [266, -8]]) {
      b.fill(x, 0, z - 20, x, 4, z + 20, 'bedrock')
      for (const side of [z - 20, z + 20]) b.fill(x - 24, 0, side, x, 4, side, 'bedrock')
    }
  },
  start: [0, 0, 0],
  goal: nearXZ(478, 0, 2),
  timeout: 180000
})

// jumps from pillar to pillar: one and two wide, round corners and one down; water below
course('parkour-chain', {
  box: [-4, -8, 56, 8],
  build: (b) => {
    b.fill(-4, -6, -8, 56, 8, 8, 'air')
    b.fill(-4, -6, -8, 56, -6, 8, 'stone')
    b.fill(-4, -5, -8, 56, -4, 8, 'water')
    for (const side of [-8, 8]) b.fill(-4, -5, side, 56, 3, side, 'barrier')
    for (const end of [-4, 56]) b.fill(end, -5, -8, end, 3, 8, 'barrier')
    b.fill(-2, -1, -2, 3, -1, 2, 'stone')
    for (const [x, y, z] of [[6, -1, 0], [9, -1, 0], [9, -1, 3], [11, -1, 3], [14, -1, 3], [14, -1, 0], [17, -2, 0], [19, -2, 0], [22, -2, 0]]) b.set(x, y, z, 'stone')
    b.fill(25, -2, -2, 30, -2, 2, 'stone')
  },
  start: [0, 0, 0],
  goal: near(28, -1, 0),
  timeout: 40000,
  dry: true
})

// a target that goes over steps, a ditch and through a doorway, faster than a walk
course('follow-hills', {
  box: [-4, -16, 66, 16],
  build: (b) => {
    b.ground(-4, -16, 66, 16, 'stone', 12)
    b.fill(-4, -4, -16, 66, -2, 16, 'stone')
    for (const [x, y] of [[10, 0], [11, 1], [12, 2]]) b.fill(x, 0, -16, 13, y, 16, 'stone')
    b.fill(20, -3, -16, 21, -1, 16, 'air')
    b.fill(32, 0, -16, 32, 3, 16, 'bedrock')
    b.fill(32, 0, 6, 32, 1, 6, 'air')
    b.fill(44, 0, -4, 50, 0, 4, 'stone')
  },
  start: [0, 0, 0],
  goal: near(60, 0, 0),
  follow: { path: [[5, 0, 0], [10, 1, 0], [12, 3, 0], [14, 0, 0], [28, 0, 6], [36, 0, 6], [44, 1, 0], [50, 1, 0], [60, 0, 0]], speed: 5 }
})

// a maze of one wide passages, two high
course('maze', {
  box: [-4, -4, 44, 44],
  build: (b) => {
    b.ground(-4, -4, 44, 44)
    b.fill(-2, 0, -2, 40, 3, 40, 'bedrock')
    const next = random(5)
    const size = 13
    const seen = new Set(['0,0'])
    const open = (x, z) => b.fill(x * 3, 0, z * 3, x * 3, 1, z * 3, 'air')
    const stack = [[0, 0]]
    open(0, 0)
    while (stack.length) {
      const [x, z] = stack.at(-1)
      const ways = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => x + dx >= 0 && x + dx < size && z + dz >= 0 && z + dz < size && !seen.has(`${x + dx},${z + dz}`))
      if (!ways.length) {
        stack.pop()
        continue
      }
      const [dx, dz] = ways[Math.floor(next() * ways.length)]
      seen.add(`${x + dx},${z + dz}`)
      b.fill(Math.min(x, x + dx) * 3, 0, Math.min(z, z + dz) * 3, Math.max(x, x + dx) * 3, 1, Math.max(z, z + dz) * 3, 'air')
      stack.push([x + dx, z + dz])
    }
  },
  start: [0, 0, 0],
  goal: near(36, 0, 36, 0),
  timeout: 90000
})

// up a waterfall, along a flowing channel and down into a pool
course('river', {
  box: [-4, -6, 50, 6],
  build: (b) => {
    b.ground(-4, -6, 50, 6, 'stone', 20)
    b.fill(-4, -4, -6, 50, -2, 6, 'stone')
    for (const side of [-6, 6]) b.fill(-4, 0, side, 50, 16, side, 'barrier')
    b.fill(10, 0, -5, 34, 8, 5, 'bedrock')
    b.fill(10, 8, 0, 30, 8, 0, 'air')
    b.set(30, 8, 0, 'water')
    b.fill(9, 0, 0, 9, 8, 0, 'water')
    b.fill(35, -3, -5, 42, -1, 5, 'water')
  },
  items: ['iron_pickaxe'],
  start: [0, 0, 0],
  goal: near(46, 0, 0),
  timeout: 90000
})

// getting away from something over ground with a short way across lava and a long dry one
course('retreat', {
  dimension: NETHER,
  slot: 4,
  box: [-8, -12, 40, 12],
  build: (b) => {
    b.fill(-8, -6, -12, 40, 10, 12, 'air')
    b.fill(-8, -6, -12, 40, -4, 12, 'netherrack')
    b.fill(-8, -3, -12, 40, -2, 12, 'lava')
    b.fill(-8, -1, -4, 4, -1, 4, 'netherrack')
    b.fill(5, -1, 0, 20, -1, 0, 'netherrack')
    b.fill(0, -1, 5, 3, -1, 11, 'netherrack')
    b.fill(0, -1, 9, 30, -1, 11, 'netherrack')
    for (const side of [-12, 12]) b.fill(-8, -3, side, 40, 3, side, 'netherrack')
    for (const end of [-8, 40]) b.fill(end, -3, -12, end, 3, 12, 'netherrack')
  },
  start: [0, 0, 0],
  goal: (goals, [ox, oy, oz]) => goals.GoalAway
    ? new goals.GoalAway([{ x: ox - 3, z: oz }], { x: ox, z: oz }, 16)
    : new goals.GoalNearXZ(ox + 16, oz + 10, 2)
})

// wide jumps: three across, up and across, down and across, with water to fall in unhurt
course('parkour-wide', {
  box: [-4, -8, 60, 8],
  build: (b) => {
    b.fill(-4, -6, -8, 60, 8, 8, 'air')
    b.fill(-4, -6, -8, 60, -6, 8, 'stone')
    b.fill(-4, -5, -8, 60, -4, 8, 'water')
    for (const side of [-8, 8]) b.fill(-4, -5, side, 60, 4, side, 'barrier')
    for (const end of [-4, 60]) b.fill(end, -5, -8, end, 4, 8, 'barrier')
    b.fill(-2, -1, -2, 3, -1, 2, 'stone')
    // three across to two long, three again, up over one, up over two, three down, round a corner
    for (const [x1, z1, x2, z2, y] of [[7, 0, 8, 0, -1], [12, 0, 13, 0, -1], [15, 0, 16, 0, 0], [19, 0, 20, 0, 1], [24, -1, 25, 0, 0], [24, 4, 25, 4, 0], [29, 4, 30, 4, 0]]) {
      b.fill(x1, y, z1, x2, y, z2, 'stone')
    }
    b.fill(34, 0, 2, 40, 0, 6, 'stone')
  },
  start: [0, 0, 0],
  goal: near(38, 1, 4),
  timeout: 60000,
  dry: true
})

// three wide over lava straight ahead, and a long dry way round: the long way is the right one
course('parkour-lava', {
  box: [-4, -12, 24, 12],
  build: (b) => {
    b.ground(-4, -12, 24, 12, 'stone', 8)
    b.fill(-4, -3, -12, 24, -2, 12, 'stone')
    b.fill(6, -1, -12, 8, -1, 8, 'lava')
    sealed(b, -4, -12, 24, 12)
  },
  start: [0, 0, 0],
  goal: near(16, 0, 0)
})

// the same kinds of jump the other way round the compass, from single blocks where no run is needed
course('parkour-back', {
  box: [-36, -12, 4, 4],
  build: (b) => {
    b.fill(-36, -6, -12, 4, 8, 4, 'air')
    b.fill(-36, -6, -12, 4, -6, 4, 'stone')
    b.fill(-36, -5, -12, 4, -4, 4, 'water')
    for (const side of [-12, 4]) b.fill(-36, -5, side, 4, 5, side, 'barrier')
    for (const end of [-36, 4]) b.fill(end, -5, -12, end, 5, 4, 'barrier')
    b.fill(-3, -1, -2, 2, -1, 2, 'stone')
    // west, three wide; north, three wide; west again up over one and up over two
    for (const [x1, z1, x2, z2, y] of [[-8, -1, -7, 0, -1], [-8, -7, -7, -5, -1], [-11, -5, -10, -5, 0], [-15, -5, -14, -5, 1], [-20, -5, -19, -5, 1], [-23, -5, -23, -5, 1], [-26, -5, -25, -5, 1]]) {
      b.fill(x1, y, z1, x2, y, z2, 'stone')
    }
    b.fill(-35, 0, -7, -30, 0, -3, 'stone')
  },
  start: [0, 0, 0],
  goal: near(-32, 1, -5),
  timeout: 60000,
  dry: true
})

// What was fine when the path was planned is not when the bot gets there: fire on the way (ghasts
// do that), lava run across it, a wall put up. Each right ahead of a bot running in a straight line.
for (const [name, block] of [['fire-ahead', 'fire'], ['lava-ahead', 'lava'], ['berries-ahead', 'sweet_berry_bush[age=3]'], ['wall-ahead', 'stone']]) {
  course(name, {
    box: [-4, -8, 44, 8],
    build: (b) => {
      b.ground(-4, -8, 44, 8, block.startsWith('sweet') ? 'grass_block' : 'stone')
      b.fill(-4, -3, -8, 44, -2, 8, 'stone')
    },
    events: [{
      at: 10,
      // a source of lava stays one cell if the floor is dug out under it
      commands: (b) => block === 'lava' ? b.fill(17, -1, -2, 17, -1, 2, 'lava') : b.fill(17, 0, -2, 17, block === 'stone' ? 2 : 0, 2, block)
    }],
    start: [0, 0, 0],
    goal: near(36, 0, 0)
  })
}

// lava that spreads: a source set up beside the way, running across it as the bot gets there, as
// fresh springs in the Nether do
course('lava-flows', {
  dimension: NETHER,
  slot: 5,
  box: [-4, -12, 48, 12],
  build: (b) => {
    b.fill(-4, -3, -12, 48, 8, 12, 'air')
    b.fill(-4, -3, -12, 48, -1, 12, 'netherrack')
    for (const side of [-12, 12]) b.fill(-4, 0, side, 48, 3, side, 'netherrack')
  },
  events: [{ at: 2, commands: (b) => b.set(20, 0, -3, 'lava') }],
  start: [0, 0, 0],
  goal: near(40, 0, 0)
})

// fire on the straight line across open ground, which runs blocks away from the steps of the grid
// path it was pulled from
course('fire-aside', {
  box: [-4, -4, 64, 34],
  build: (b) => b.ground(-4, -4, 64, 34),
  events: [{ at: 8, commands: (b) => { for (const [x, z] of [[24, 16], [32, 20], [40, 23]]) b.fill(x - 1, 0, z - 1, x + 1, 0, z + 1, 'fire') } }],
  start: [0, 0, 0],
  goal: near(60, 0, 30, 0)
})

course('interrupt-jumps', {
  box: [-4, -3, 40, 3],
  build: (b) => {
    b.fill(-4, -6, -3, 40, 4, 3, 'air')
    b.fill(-4, -6, -3, 40, -6, 3, 'stone')
    b.fill(-4, -5, -3, 40, -5, 3, 'water')
    for (const side of [-3, 3]) b.fill(-4, -5, side, 40, 2, side, 'barrier')
    for (const end of [-4, 40]) b.fill(end, -5, -3, end, 2, 3, 'barrier')
    for (const [x1, x2] of [[-2, 5], [8, 11], [14, 17], [21, 24], [28, 38]]) b.fill(x1, -1, -2, x2, -1, 2, 'stone')
  },
  start: [0, 0, 0],
  goal: near(34, 0, 0),
  interrupt: [5.8, 11.8, 18, 25],
  timeout: 40000,
  dry: true
})

course('interrupt-bridge', {
  box: [-6, -6, 30, 6],
  build: (b) => {
    b.ground(-6, -6, 30, 6)
    b.fill(-6, -4, -6, 30, -2, 6, 'stone')
    b.fill(4, -3, -5, 20, -1, 5, 'lava')
    for (const side of [-6, 6]) b.fill(-6, -1, side, 30, 4, side, 'barrier')
  },
  bridge: { turns: 0 },
  start: [0, 0, 0],
  goal: near(25, 0, 0),
  items: ['cobblestone 64'],
  interrupt: [6, 8.5, 11, 13.5, 16, 18.5]
})

// lava poured over the bot's head before it has a way: it has to get out from under, path or not
course('lava-pour', {
  box: [-6, -6, 24, 6],
  build: (b) => b.ground(-6, -6, 24, 6),
  events: [{ at: -2, commands: (b) => b.run('execute as PathNew at @s run fill ~ ~ ~ ~ ~1 ~ lava') }],
  start: [0, 0, 0],
  goal: near(16, 0, 0)
})

// up and down steps with fire burning right beside them: jumped past without clipping it
course('fire-steps', {
  box: [-6, -6, 30, 6],
  build: (b) => {
    b.ground(-6, -6, 30, 6, 'netherrack')
    for (const side of [-3, 3]) b.fill(-6, -1, side, 30, 4, side, 'barrier')
    for (let x = 3; x < 21; x += 6) {
      b.fill(x, 0, -2, x + 2, 0, 2, 'netherrack')
      b.set(x - 1, 0, 1, 'fire')
      b.set(x + 1, 1, -1, 'fire')
      b.set(x + 3, 0, 0, 'fire')
    }
  },
  start: [0, 0, 0],
  goal: near(24, 0, 0)
})

// swimming: a long pool, a dive to the bottom of a deep one, a way under a wall through a gap one
// block high, and out of deep water onto a bank two blocks above it
for (const [name, options] of [
  ['swim-long', { depth: 5, end: 44, goal: near(48, 0, 0), items: ['iron_pickaxe'] }],
  ['swim-deep', { depth: 12, end: 24, goal: near(16, -12, 0), items: ['iron_pickaxe'] }],
  ['swim-gap', { depth: 6, end: 30, goal: near(34, 0, 0), wall: 16, items: ['iron_pickaxe'] }],
  ['swim-ledge', { depth: 8, end: 24, goal: near(30, 1, 0), ledge: true, items: ['cobblestone 16', 'iron_pickaxe'] }]
]) {
  const { depth, end, wall, ledge } = options
  course(name, {
    box: [-6, -18, 54, 18],
    build: (b) => {
      b.fill(-6, -16, -5, 54, 12, 5, 'air')
      b.fill(-6, -16, -5, 54, -1, 5, 'stone')
      for (const side of [-4, 4]) b.fill(-6, -depth, side, 54, 10, side, 'barrier')
      b.fill(-5, -depth, -3, -5, 10, 3, 'barrier')
      b.fill(53, -depth, -3, 53, 10, 3, 'barrier')
      // under the ledge the water stands a block lower, its top two below the bank
      b.fill(4, -depth, -3, end, ledge ? -2 : -1, 3, 'water')
      if (ledge) {
        b.fill(4, -1, -3, end, -1, 3, 'air')
        b.fill(end + 1, -1, -3, 52, 0, 3, 'stone')
      }
      if (wall) {
        b.fill(wall, -depth, -3, wall, 10, 3, 'bedrock')
        b.set(wall, -4, 0, 'water')
      }
    },
    start: [0, 0, 0],
    goal: options.goal,
    items: options.items ?? [],
    timeout: 60000
  })
}

// further under a lid than one breath goes, with a hole to come up at every sixteen blocks
course('swim-breath', {
  box: [-6, -8, 104, 8],
  build: (b) => {
    b.fill(-6, -8, -3, 104, 8, 3, 'air')
    b.fill(-6, -8, -3, 104, -1, 3, 'bedrock')
    for (const side of [-2, 2]) b.fill(-6, 0, side, 104, 6, side, 'barrier')
    for (const end of [-3, 101]) b.fill(end, -8, -2, end, 6, 2, 'barrier')
    b.fill(4, -5, -1, 92, -2, 1, 'water')
    b.fill(4, -1, -1, 92, -1, 1, 'bedrock')
    b.fill(4, 0, -1, 92, 0, 1, 'barrier')
    for (const x of [4, 20, 36, 52, 68, 84, 92]) b.fill(x, -1, -1, x, 0, 1, 'air')
    b.fill(-4, 2, -1, 100, 2, 1, 'barrier')
    // out again one step up
    b.fill(93, -1, -1, 100, -1, 1, 'air')
  },
  items: ['iron_pickaxe'],
  start: [0, 0, 0],
  goal: near(97, -1, 0),
  timeout: 90000
})

// a long straight swim: once in the swimming pose it is to stay in it, level, to the far end
course('swim-cruise', {
  box: [-6, -8, 104, 8],
  build: (b) => {
    b.fill(-6, -8, -5, 104, 8, 5, 'air')
    b.fill(-6, -8, -5, 104, -1, 5, 'stone')
    for (const side of [-4, 4]) b.fill(-6, -6, side, 104, 6, side, 'barrier')
    b.fill(4, -5, -3, 92, -1, 3, 'water')
  },
  swim: { from: 4, until: 88, poses: 1, reversals: 2 },
  items: ['iron_pickaxe'],
  start: [0, 0, 0],
  goal: near(97, 0, 0),
  timeout: 60000
})

// a bridge to one short of the far side, the last gap taken with a jump, and on from there
course('bridge-gap', {
  box: [-6, -6, 40, 6],
  build: (b) => {
    b.fill(-6, -12, -6, 40, 6, 6, 'air')
    b.fill(-6, -12, -6, 40, -12, 6, 'stone')
    b.fill(-6, -1, 0, 4, -1, 0, 'stone')
    b.fill(12, -1, 0, 40, -1, 0, 'stone')
  },
  bridge: { turns: 0 },
  start: [0, 0, 0],
  goal: near(30, 0, 0),
  // one short of the gap
  items: ['cobblestone 6'],
  dry: true
})

// put somewhere else on the way, as the server does: back, up in the air, aside, and far off
course('moved', {
  box: [-4, -24, 64, 24],
  build: (b) => {
    b.ground(-4, -24, 64, 24)
    for (const x of [14, 28, 42]) b.fill(x, 0, -6, x, 2, 6, 'stone')
  },
  events: [[10, '~-6 ~ ~'], [16, '~ ~3 ~'], [24, '~ ~ ~3'], [32, '~-12 ~ ~-2'], [38, '~-0.4 ~ ~0.4'], [46, '~6 ~ ~']]
    .map(([at, by]) => ({ at, commands: (b) => b.run(`execute as PathNew at @s run tp @s ${by}`) })),
  start: [0, 0, 0],
  goal: near(58, 0, 0)
})

// from single block to single block round corners: two and one, two and two, three and one, down
course('parkour-corner', {
  box: [-4, -4, 36, 16],
  build: (b) => {
    b.fill(-4, -6, -4, 36, 6, 16, 'air')
    b.fill(-4, -6, -4, 36, -6, 16, 'stone')
    b.fill(-4, -5, -4, 36, -4, 16, 'water')
    for (const side of [-4, 16]) b.fill(-4, -5, side, 36, 4, side, 'barrier')
    for (const end of [-4, 36]) b.fill(end, -5, -4, end, 4, 16, 'barrier')
    b.fill(-2, -1, -2, 1, -1, 1, 'stone')
    for (const [x, y, z] of [[3, -1, 3], [5, -1, 4], [8, -1, 5], [10, -1, 7], [11, -1, 9], [13, -2, 11], [16, -2, 10], [18, -2, 8]]) b.set(x, y, z, 'stone')
    b.fill(20, -2, 4, 24, -2, 6, 'stone')
  },
  start: [0, 0, 0],
  goal: near(22, -1, 5),
  timeout: 40000,
  dry: true
})

// long straight bridges, to time: over lava, over a deep drop, and in two straight legs
for (const [name, under, end] of [['bridge-long', 'lava', [44, 0]], ['bridge-void', 'air', [44, 0]], ['bridge-bend', 'air', [20, 24]], ['bridge-offset', 'air', [24, 12]]]) {
  const [ex, ez] = end
  course(name, {
    box: [-6, -8, 56, 34],
    build: (b) => {
      b.fill(-6, -12, -8, 56, 6, 34, 'air')
      b.fill(-6, -12, -8, 56, -12, 34, 'stone')
      if (under === 'lava') b.fill(-6, -11, -8, 56, -3, 34, 'lava')
      b.fill(-6, -1, -4, 4, -1, 4, 'stone')
      b.fill(ex, -1, ez - 4, ex + 8, -1, ez + 4, 'stone')
      // the bend: a pillar to turn on
      if (ez > 16) b.fill(19, -1, -1, 21, -1, 1, 'stone')
    },
    start: [0, 0, 0],
    goal: near(ex + 4, 0, ez),
    items: ['cobblestone 128'],
    timeout: 90000,
    dry: true,
    // the most turns the bridge itself may have
    bridge: { turns: ez === 0 ? 0 : ez > 16 ? 1 : 2 }
  })
}

module.exports = { courses, NETHER, OVER }
