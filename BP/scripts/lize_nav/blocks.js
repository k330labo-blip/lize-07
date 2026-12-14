// lize_nav/blocks.js — Bedrock 1.21+ block classification, break costs, fluid checks, and canopy-safe ground surface resolution

export const B_AIR = 0;
export const B_SOLID = 1;
export const B_WATER = 2;
export const B_AVOID = 3;

export const PASSABLE_RE = /^minecraft:(air|cave_air|void_air|short_grass|tall_grass|tallgrass|grass|double_plant|fern|large_fern|deadbush|dandelion|poppy|red_flower|yellow_flower|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|pink_petals|wildflowers|leaf_litter|torch|wall_torch|soul_torch|redstone_torch|snow_layer|carpet|moss_carpet|pressure_plate|button|rail|golden_rail|detector_rail|activator_rail|lever|redstone_wire|sapling|oak_sapling|spruce_sapling|birch_sapling|jungle_sapling|acacia_sapling|dark_oak_sapling|cherry_sapling|mangrove_propagule|bamboo_sapling|azalea|flowering_azalea|hanging_roots|glow_lichen|sculk_vein|small_dripleaf_block|big_dripleaf|bush|short_dry_grass|tall_dry_grass|firefly_bush|vine|weeping_vines|twisting_vines|cave_vines|cocoa|sugar_cane|reeds|waterlily|lily_pad|brown_mushroom|red_mushroom|crimson_roots|warped_roots|nether_sprouts|ladder|scaffolding|wheat|carrots|potatoes|beetroots|tripwire|tripwire_hook)$/;
export const STICKY_CLEAR_RE = /(cobweb|web|sweet_berry_bush)/;
export const WATER_RE = /^minecraft:(water|flowing_water|seagrass|tall_seagrass|kelp|kelp_plant|bubble_column)$/;
export const HAZARD_FLUID_RE = /(lava|fire|magma|water)/;
export const LAVA_RE = /(lava|fire|magma|soul_fire)/;
export const UNBREAKABLE_RE = /^(minecraft:bedrock|minecraft:barrier|minecraft:command_block|minecraft:end_portal_frame|minecraft:end_portal)$/;
export const AVOID_RE = /(bedrock|barrier|command_block|lava|fire|magma|cactus|campfire|portal|end_portal|chest|trapped_chest|ender_chest|shulker_box|barrel|furnace|smoker|blast_furnace|crafting_table|anvil|enchanting_table|brewing_stand|spawner|hopper|dispenser|dropper|bed$)/;
export const SOFT_BREAK_RE = /(dirt|grass_block|podzol|mycelium|sand|gravel|clay|snow|leaves|leaves2|web|cobweb|sweet_berry|moss|mud|farmland|netherrack|soul_sand|soul_soil|_log$|_stem$|_planks$|bamboo)/;
export const HARD_BREAK_RE = /(obsidian|crying_obsidian|ancient_debris|deepslate|iron_block|diamond_block|nether_bricks)/;

const NON_SUFFOCATING_EXACT_RE = /^minecraft:(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|fire|soul_fire|powder_snow|bamboo|web|cobweb|sweet_berry_bush|leaves|leaves2|glass|tinted_glass|lantern|soul_lantern|chest|trapped_chest|ender_chest|barrel|bed|iron_bars|chain|scaffolding|ladder|portal|end_portal|end_gateway)$/;
const NON_SUFFOCATING_SUFFIX_RE = /(leaves$|leaves2$|glass$|_pane$|fence$|_gate$|_wall$|_slab$|_stairs$|_door$|_trapdoor$|_bars$|_chain$|_carpet$|_banner$|_sign$|_button$|_pressure_plate$|_sapling$|_flower$|_tulip$|_mushroom$|_roots$|_vines$)/;

const CANOPY_SKIP_RE = /(_leaves$|leaves2?$|_log$|_stem$|vine|bamboo|cocoa|azalea|bush|grass|fern|double_plant|moss_carpet|sapling|air|snow_layer|flower|dripleaf|roots|lichen)/;
const GROUND_SURFACE_RE = /(grass_block|dirt|podzol|mycelium|stone|sand|gravel|mud|moss_block|terracotta|clay|snow|ice|deepslate|andesite|diorite|granite|tuff|sandstone|netherrack|soul_sand|soul_soil|end_stone|water)/;

export function isPassable(typeId) {
  return !typeId || PASSABLE_RE.test(typeId);
}

export function isWater(typeId) {
  return !!typeId && WATER_RE.test(typeId);
}

export function isDownwardBubbleColumn(readId, x, y, z) {
  if (!readId) return false;
  return readId(x, y, z) === "minecraft:bubble_column" && readId(x, y - 1, z) === "minecraft:magma";
}

export function isHazardFluid(typeId) {
  return !!typeId && HAZARD_FLUID_RE.test(typeId);
}

export function isUnbreakable(typeId) {
  return !!typeId && UNBREAKABLE_RE.test(typeId);
}

const PORTAL_FRAME_BLOCK_RE = /^minecraft:(obsidian|crying_obsidian)$/;
const FALLING_BLOCK_RE = /^minecraft:(gravel|sand|red_sand|suspicious_gravel|suspicious_sand|.+_concrete_powder)$/;

export function isActivePortalFrame(readId, x, y, z) {
  if (!readId) return false;
  const id = readId(x, y, z);
  if (!id || !PORTAL_FRAME_BLOCK_RE.test(id)) return false;
  return (
    readId(x + 1, y, z) === "minecraft:portal" ||
    readId(x - 1, y, z) === "minecraft:portal" ||
    readId(x, y + 1, z) === "minecraft:portal" ||
    readId(x, y - 1, z) === "minecraft:portal" ||
    readId(x, y, z + 1) === "minecraft:portal" ||
    readId(x, y, z - 1) === "minecraft:portal"
  );
}

export function isFallingBlockId(typeId) {
  return !!typeId && FALLING_BLOCK_RE.test(typeId);
}

export function isSuffocatingBlockId(typeId) {
  if (!typeId) return false;
  if (WATER_RE.test(typeId)) return false;
  if (PASSABLE_RE.test(typeId)) return false;
  if (NON_SUFFOCATING_EXACT_RE.test(typeId)) return false;
  if (NON_SUFFOCATING_SUFFIX_RE.test(typeId)) return false;
  return true;
}

export function classifyBlock(typeId) {
  if (!typeId) return B_SOLID;
  if (PASSABLE_RE.test(typeId)) return B_AIR;
  if (WATER_RE.test(typeId)) return B_WATER;
  if (AVOID_RE.test(typeId)) return B_AVOID;
  return B_SOLID;
}

export function breakCost(typeId, pickLevel = 1) {
  if (!typeId || PASSABLE_RE.test(typeId)) return 0;
  if (STICKY_CLEAR_RE.test(typeId)) return 1.2;
  if (AVOID_RE.test(typeId) || WATER_RE.test(typeId) || UNBREAKABLE_RE.test(typeId)) return Infinity;
  if (SOFT_BREAK_RE.test(typeId)) return 2.8;
  if (HARD_BREAK_RE.test(typeId)) {
    if (pickLevel < 1) return Infinity;
    return pickLevel >= 3 ? 11.0 : 48.0;
  }
  if (/(stone|cobble|andesite|diorite|granite|tuff|sandstone|terracotta|_ore$)/.test(typeId)) {
    if (pickLevel >= 3) return 3.6;
    if (pickLevel >= 2) return 4.6;
    if (pickLevel >= 1) return 6.0;
    return Infinity;
  }
  return 5.0;
}

export function hasAdjacentFluid(readId, x, y, z, includeWater = true) {
  if (!readId) return false;
  for (const [dx, dy, dz] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
    const nid = readId(x + dx, y + dy, z + dz);
    if (!nid) continue;
    if (LAVA_RE.test(nid)) return true;
    if (includeWater && WATER_RE.test(nid)) return true;
  }
  return false;
}

/**
 * Resolve true ground surface Y, skipping jungle/forest tree canopies downward up to 42 blocks.
 */
export function resolveGroundSurfaceY(readId, topBlockFn, x, z, fallbackY = 64) {
  const bx = Math.floor(x), bz = Math.floor(z);
  let topY = null, topId = null;
  if (typeof topBlockFn === "function") {
    try {
      const tb = topBlockFn(bx, bz);
      if (tb && Number.isFinite(tb.y)) {
        topY = tb.y;
        topId = tb.typeId || null;
      }
    } catch {}
  }
  if (topY === null && typeof readId === "function") {
    for (let y = Math.min(319, Math.floor(fallbackY) + 40); y >= Math.max(-60, Math.floor(fallbackY) - 24); y--) {
      const id = readId(bx, y, bz);
      if (id && id !== "minecraft:air" && id !== "minecraft:cave_air" && id !== "minecraft:void_air") {
        topY = y;
        topId = id;
        break;
      }
    }
  }
  if (topY === null) return Math.floor(fallbackY);
  if (topId && !CANOPY_SKIP_RE.test(topId)) return topY;
  if (typeof readId === "function") {
    for (let y = topY - 1; y >= Math.max(-60, topY - 42); y--) {
      const id = readId(bx, y, bz);
      if (id && GROUND_SURFACE_RE.test(id)) return y;
    }
  }
  return Math.min(topY, Math.floor(fallbackY));
}
