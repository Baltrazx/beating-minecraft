// What the walker knows about every block. Each block name belongs to a kind below: there is no
// silent default, and `node pathfinder/test-blocks.js` fails for any block or state without one.
// The geometry (how high one stands, what is in the way, on which side) is not written down here:
// it is computed from the real collision boxes of each state, see blocks.js.
//
// What a kind can say about its blocks:
//   speed    how much longer walking on or through it takes
//   harm     touching it hurts        hot      standing on it hurts
//   noStand  never a floor            noBreak  never dug
//   loses    digging it without the right tool destroys something of value
//   noPlace  a right click on it does something else than placing a block against it
//   gravity  falls when undermined    climb    can be climbed
//   openable a click opens it         hollow   treated as a whole block
//   replace  a block can be placed into its cell

const wood = '(oak|spruce|birch|jungle|acacia|cherry|dark_oak|pale_oak|mangrove|bamboo|crimson|warped)'
const colour = '(white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)'
const copper = '(waxed_)?(exposed_|weathered_|oxidized_)?'

const KINDS = {
  air: { match: /^(air|cave_air|void_air|structure_void|light)$/, replace: true, empty: true },
  water: { match: /^(water|bubble_column|seagrass|tall_seagrass)$/, water: true, replace: true, empty: true },
  kelp: { match: /^(kelp|kelp_plant)$/, water: true, empty: true },
  lava: { match: /^lava$/, lava: true, replace: true, empty: true },
  fire: { match: /^(fire|soul_fire)$/, harm: true, replace: true, empty: true },
  netherPortal: { match: /^nether_portal$/, noBreak: true, empty: true },
  endPortal: { match: /^(end_portal|end_gateway)$/, noBreak: true, harm: true, empty: true },
  // grass and the like: walked through, and a block can take their place
  grasses: {
    match: /^(short_grass|tall_grass|fern|large_fern|dead_bush|short_dry_grass|tall_dry_grass|crimson_roots|warped_roots|nether_sprouts|leaf_litter)$/,
    replace: true,
    empty: true
  },
  // other plants without a body: walked through, dug if something is to be placed there
  plants: {
    match: new RegExp(`^((?!potted_).*_sapling|mangrove_propagule|bush|dandelion|golden_dandelion|torchflower|torchflower_crop|poppy|blue_orchid|allium|azure_bluet|(?!potted_).*_tulip|oxeye_daisy|cornflower|lily_of_the_valley|brown_mushroom|red_mushroom|wheat|carrots|potatoes|beetroots|pumpkin_stem|melon_stem|attached_pumpkin_stem|attached_melon_stem|nether_wart|sugar_cane|cactus_flower|sunflower|lilac|rose_bush|peony|pitcher_plant|(dead_)?(tube|brain|bubble|fire|horn)_coral(_fan|_wall_fan)?|warped_fungus|crimson_fungus|spore_blossom|pink_petals|wildflowers|hanging_roots|frogspawn|pale_hanging_moss|open_eyeblossom|closed_eyeblossom|firefly_bush|big_dripleaf_stem|small_dripleaf|glow_lichen|sculk_vein|resin_clump)$`),
    empty: true
  },
  // things fixed to a wall or floor without a body
  fixtures: {
    match: new RegExp(`^(torch|wall_torch|soul_torch|soul_wall_torch|redstone_torch|redstone_wall_torch|copper_torch|copper_wall_torch|redstone_wire|lever|tripwire|tripwire_hook|rail|powered_rail|detector_rail|activator_rail|${wood}_(wall_)?sign|${wood}_hanging_sign|${colour}_(wall_)?banner|.*_button|.*_pressure_plate)$`),
    empty: true
  },
  wallHangingSigns: { match: new RegExp(`^${wood}_wall_hanging_sign$`) },

  ladders: { match: /^ladder$/, climb: true },
  vines: { match: /^vine$/, climb: true, replace: true, empty: true },
  // climbable in the game, but not in mineflayer's physics: passed through like any plant
  hangingVines: { match: /^(weeping_vines|weeping_vines_plant|twisting_vines|twisting_vines_plant|cave_vines|cave_vines_plant)$/, replace: true, empty: true },
  // walked into, climbed and stood on; scaffolding.js teaches the physics the same
  scaffolding: { match: /^scaffolding$/, climb: true, scaffold: true, noBody: true, noBreak: true, noPlace: true },

  berries: { match: /^sweet_berry_bush$/, harm: true, speed: 3, empty: true },
  witherRose: { match: /^wither_rose$/, harm: true, empty: true },
  cobweb: { match: /^cobweb$/, harm: true, speed: 8, empty: true }, // no harm, but as good as a wall
  powderSnow: { match: /^powder_snow$/, harm: true, empty: true }, // one sinks in and freezes
  cactus: { match: /^cactus$/, harm: true, noStand: true },
  magma: { match: /^magma_block$/, hot: true, full: true },
  campfire: { match: /^(campfire|soul_campfire)$/, noStand: true }, // harm if lit, see blocks.js
  dripstone: { match: /^pointed_dripstone$/, harm: true, noStand: true },

  slabs: { match: /_slab$/ },
  stairs: { match: /_stairs$/ },
  fences: { match: /_fence$/ }, // one and a half high: stood on only from something half a block up
  walls: { match: /(?<!hanging)_wall$/ },
  gates: { match: /_fence_gate$/, openable: true, noStand: true, noPlace: true },
  doors: { match: new RegExp(`^(${wood}|${copper}copper)_door$`), openable: true, noStand: true, noPlace: true },
  ironDoors: { match: /^iron_door$/, noStand: true },
  trapdoors: { match: new RegExp(`^(${wood}|${copper}copper)_trapdoor$`), openable: true, noPlace: true },
  ironTrapdoors: { match: /^iron_trapdoor$/ },
  panes: { match: /(_pane|_bars)$/, noStand: true },
  chains: { match: /_chain$/, noStand: true },
  rods: { match: new RegExp(`^(end_rod|${copper}lightning_rod)$`), noStand: true },
  carpets: { match: /_carpet$/ },
  beds: { match: /_bed$/, noBreak: true, noPlace: true },
  snowLayers: { match: /^snow$/, gravity: false, replace: true }, // only a single layer is replaced

  farmland: { match: /^(farmland|dirt_path)$/ },
  soulSand: { match: /^soul_sand$/, speed: 2.2 },
  mud: { match: /^mud$/ },
  honey: { match: /^honey_block$/, speed: 2.4, noJump: true },
  slime: { match: /^slime_block$/, speed: 1.6 },
  ice: { match: /^(ice|packed_ice|frosted_ice|blue_ice)$/, slippery: true },
  lilyPad: { match: /^lily_pad$/ },

  // holding things: never dug
  chests: { match: new RegExp(`^(chest|trapped_chest|ender_chest|${copper}copper_chest)$`), noBreak: true, noPlace: true },
  stores: {
    match: new RegExp(`^(barrel|(${colour}_)?shulker_box|furnace|blast_furnace|smoker|dispenser|dropper|crafter|brewing_stand|chiseled_bookshelf|decorated_pot|jukebox|lectern|${wood}_shelf)$`),
    noBreak: true,
    noPlace: true
  },
  stations: {
    match: /^(crafting_table|enchanting_table|grindstone|stonecutter|loom|cartography_table|fletching_table|smithing_table|beacon|conduit|bell|respawn_anchor|lodestone|spawner|trial_spawner|vault|end_portal_frame|bee_nest|beehive|creaking_heart|command_block|chain_command_block|repeating_command_block|structure_block|jigsaw|test_block|test_instance_block|note_block)$/,
    noBreak: true,
    noPlace: true
  },
  anvils: { match: /^(chipped_|damaged_)?anvil$/, noBreak: true, noPlace: true, gravity: true },
  hollow: { match: /^(cauldron|water_cauldron|lava_cauldron|powder_snow_cauldron|composter|hopper)$/, hollow: true, noBreak: true, noPlace: true },

  // small things with a body: in the way, not to stand on
  lanterns: { match: new RegExp(`^(lantern|soul_lantern|${copper}copper_lantern)$`), noStand: true },
  pots: { match: /^(flower_pot|potted_.*)$/, noStand: true, noPlace: true },
  candles: { match: new RegExp(`^(${colour}_)?candle$`), noStand: true, noPlace: true },
  cakes: { match: new RegExp(`^(${colour}_)?(candle_)?cake$`), noBreak: true, noPlace: true },
  heads: { match: /(_head|_skull)$(?<!piston_head)/, noStand: true },
  eggs: { match: /^(turtle_egg|sniffer_egg|dragon_egg|dried_ghast|sea_pickle)$/, noStand: true },
  crystals: { match: /^(small_amethyst_bud|medium_amethyst_bud|large_amethyst_bud|amethyst_cluster|cocoa)$/, noStand: true },
  redstoneParts: { match: /^(repeater|comparator|daylight_detector|sculk_sensor|calibrated_sculk_sensor|sculk_shrieker|heavy_core)$/, noPlace: true },
  statues: { match: new RegExp(`^${copper}copper_golem_statue$`), noBreak: true, noStand: true },
  bushes: { match: /^(azalea|flowering_azalea|bamboo|chorus_plant|pitcher_crop)$/ },
  bigDripleaf: { match: /^big_dripleaf$/, noStand: true }, // tips over
  pistons: { match: /^(piston|sticky_piston|piston_head|moving_piston)$/ },

  unbreakable: { match: /^(bedrock|barrier|reinforced_deepslate)$/, noBreak: true, full: true },
  falling: { match: /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|.*_concrete_powder)$/, gravity: true, full: true },
  ores: { match: /(_ore|^ancient_debris)$/, loses: true, full: true },
  valuables: { match: /^(diamond_block|emerald_block|gold_block|netherite_block|budding_amethyst)$/, loses: true, full: true },

  // whole cubes. Listed, not assumed: the test checks that each really is one.
  rock: {
    match: /^(stone|smooth_stone|(polished_)?(granite|diorite|andesite|tuff|deepslate|blackstone|basalt)|chiseled_polished_blackstone|smooth_basalt|cobblestone|mossy_cobblestone|cobbled_deepslate|(chiseled_)?(tuff|deepslate)|gilded_blackstone|calcite|dripstone_block|netherrack|end_stone|obsidian|crying_obsidian|infested_(stone|cobblestone|deepslate)|netherite_block|amethyst_block|glowstone|sea_lantern|prismarine|dark_prismarine|(chiseled_|cut_|smooth_)?(red_)?sandstone|quartz_block|chiseled_quartz_block|smooth_quartz|quartz_pillar|purpur_block|purpur_pillar)$/,
    full: true
  },
  bricks: { match: /(^|_)(bricks|tiles)$/, full: true },
  soil: {
    match: /^(grass_block|dirt|coarse_dirt|rooted_dirt|podzol|mycelium|clay|moss_block|pale_moss_block|packed_mud|soul_soil|crimson_nylium|warped_nylium|snow_block|muddy_mangrove_roots)$/,
    full: true
  },
  timber: { match: /(_planks|_log|_wood|_hyphae|^(stripped_)?(crimson|warped)_stem|^mushroom_stem|^(stripped_)?bamboo_block|^bamboo_mosaic|^mangrove_roots)$/, full: true },
  foliage: { match: /(_leaves|_wart_block|_mushroom_block|^shroomlight|^pumpkin|^carved_pumpkin|^jack_o_lantern|^melon|^hay_block)$/, full: true },
  wool: { match: /_wool$/, full: true },
  coloured: { match: /(_concrete|_terracotta|^terracotta|_glazed_terracotta)$/, full: true },
  glass: { match: /(^|_)glass$/, full: true },
  metal: { match: new RegExp(`^(iron_block|coal_block|lapis_block|redstone_block|raw_iron_block|raw_copper_block|raw_gold_block|${copper}copper|(waxed_)?copper_block|${copper}(chiseled_copper|cut_copper|copper_grate|copper_bulb))$`), full: true },
  corals: { match: /^(dead_)?(tube|brain|bubble|fire|horn)_coral_block$/, full: true },
  misc: {
    match: /^(sponge|wet_sponge|tnt|bookshelf|redstone_lamp|observer|target|dried_kelp_block|bone_block|honeycomb_block|resin_block|sculk|sculk_catalyst|ochre_froglight|verdant_froglight|pearlescent_froglight|chorus_flower)$/,
    full: true
  }
}

// the whole cubes are matched last: the special kinds take precedence over the broad families
const BROAD = new Set(['rock', 'bricks', 'soil', 'timber', 'foliage', 'wool', 'coloured', 'glass', 'metal', 'corals', 'misc'])
const specific = Object.entries(KINDS).filter(([name]) => !BROAD.has(name))
const broad = Object.entries(KINDS).filter(([name]) => BROAD.has(name))

// every kind that claims the name, the special ones hiding the broad ones
function kindsOf (name) {
  const found = specific.filter(([, k]) => k.match.test(name)).map(([kind]) => kind)
  return found.length ? found : broad.filter(([, k]) => k.match.test(name)).map(([kind]) => kind)
}

// A block of a mod is in no list. What the server says about it has to do (see mods/): whatever
// holds data is a machine or a store, so it is neither dug nor clicked in passing; liquids are
// avoided like lava, as nobody knows what they do.
const kindOfMod = ({ entity, climbable, fluid, replaceable }) => fluid
  ? { lava: true, noBody: true }
  : { noBreak: entity, noPlace: entity, climb: climbable, replace: replaceable && !entity }

module.exports = { KINDS, BROAD, kindsOf, kindOfMod }
