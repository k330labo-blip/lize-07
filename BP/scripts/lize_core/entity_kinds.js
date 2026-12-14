// lize_core/entity_kinds.js — Single source of truth for exact-match entity classification (v1.8.1 A-4)

export function normalizeEntityId(typeId) {
  const s = String(typeId || "").toLowerCase().trim();
  if (!s) return "";
  return s.startsWith("minecraft:") ? s.slice("minecraft:".length) : s;
}

export const PROACTIVE_HOSTILE_IDS = new Set([
  "zombie",
  "zombie_villager",
  "husk",
  "drowned",
  "skeleton",
  "stray",
  "bogged",
  "spider",
  "cave_spider",
  "creeper",
  "witch",
  "slime",
  "magma_cube",
  "silverfish",
  "phantom",
  "pillager",
  "vindicator",
  "evocation_illager",
  "vex",
  "guardian",
  "elder_guardian",
  "wither_skeleton",
  "blaze",
  "piglin_brute",
  "zoglin",
  "breeze",
  "endermite",
  "shulker",
  "ender_dragon",
]);

export const PASSIVE_HOSTILE_IDS = new Set([
  "ghast",
  "hoglin",
]);

export const NEUTRAL_IDS = new Set([
  "zombie_pigman",
  "zombified_piglin",
  "piglin",
  "enderman",
  "wolf",
  "bee",
  "polar_bear",
  "llama",
  "trader_llama",
  "iron_golem",
  "panda",
  "dolphin",
  "goat",
]);

export const ANIMAL_IDS = new Set([
  "cow",
  "mooshroom",
  "pig",
  "sheep",
  "chicken",
  "rabbit",
]);

export const RANGED_HOSTILE_IDS = new Set([
  "skeleton",
  "stray",
  "bogged",
  "pillager",
  "witch",
  "blaze",
  "ghast",
  "guardian",
  "elder_guardian",
  "breeze",
  "shulker",
]);

export function classifyEntityKind(typeId) {
  const id = normalizeEntityId(typeId);
  if (!id) return "other";
  if (id === "item") return "item";
  if (id === "creeper") return "creeper";
  if (PROACTIVE_HOSTILE_IDS.has(id)) return "hostile";
  if (PASSIVE_HOSTILE_IDS.has(id)) return "passive_hostile";
  if (NEUTRAL_IDS.has(id)) return "neutral";
  if (ANIMAL_IDS.has(id)) return "animal";
  return "other";
}

export function isProactiveHostile(typeId) {
  return PROACTIVE_HOSTILE_IDS.has(normalizeEntityId(typeId));
}

export function isHostileType(typeId) {
  const id = normalizeEntityId(typeId);
  return PROACTIVE_HOSTILE_IDS.has(id) || PASSIVE_HOSTILE_IDS.has(id);
}

export function isNeutralType(typeId) {
  return NEUTRAL_IDS.has(normalizeEntityId(typeId));
}

export function isAnimalType(typeId) {
  return ANIMAL_IDS.has(normalizeEntityId(typeId));
}

export function isRangedHostile(typeId) {
  return RANGED_HOSTILE_IDS.has(normalizeEntityId(typeId));
}
