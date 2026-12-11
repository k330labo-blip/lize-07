// warehouse_categories.js — 倉庫 W1/W3: 仕分け先カテゴリ語彙の単一の正 (cyc1908)。
// UI・台帳・仕分け核 (warehouse_sort の category 一致) はこの語彙の id を共有する。
// 純粋モジュール: @minecraft/server を import しない。例外を投げない。
export const WAREHOUSE_CATEGORIES = [
  { id: "ore", label: "鉱石・金属" },
  { id: "wood", label: "木材" },
  { id: "food", label: "食料" },
  { id: "block", label: "建材ブロック" },
  { id: "misc", label: "雑貨" },
];
export function isWarehouseCategory(id) {
  try { return typeof id === "string" && WAREHOUSE_CATEGORIES.some((c) => c.id === id); } catch { return false; }
}
export function categoryLabelOf(id) {
  try {
    if (typeof id !== "string") return null;
    const hit = WAREHOUSE_CATEGORIES.find((c) => c.id === id);
    return hit ? hit.label : null;
  } catch { return null; }
}

// W3 (2) 既知分類: 品目 (完全一致 typeId) -> カテゴリの単一の正 (cyc2059)。
// 契約: 完全一致のみ。名前空間・部分一致・接尾辞では決めない (名前空間は出典情報のみ)。
// 写像に無い品目は null = 分類不明として元箱に残る (warehouse_sort の unknown_destination)。
// 代表品目から開始し、全網羅は狙わない。追加はこの表への追記だけで行う。
export const WAREHOUSE_ITEM_CATEGORIES = {
  // ore: 鉱石・金属・燃料鉱物
  "minecraft:coal": "ore", "minecraft:charcoal": "ore", "minecraft:coal_ore": "ore", "minecraft:deepslate_coal_ore": "ore", "minecraft:coal_block": "ore",
  "minecraft:iron_ore": "ore", "minecraft:deepslate_iron_ore": "ore", "minecraft:iron_ingot": "ore", "minecraft:iron_block": "ore", "minecraft:iron_nugget": "ore",
  "minecraft:copper_ore": "ore", "minecraft:deepslate_copper_ore": "ore", "minecraft:copper_ingot": "ore", "minecraft:copper_block": "ore",
  "minecraft:gold_ore": "ore", "minecraft:deepslate_gold_ore": "ore", "minecraft:nether_gold_ore": "ore", "minecraft:gold_ingot": "ore", "minecraft:gold_block": "ore", "minecraft:gold_nugget": "ore",
  "minecraft:diamond": "ore", "minecraft:deepslate_diamond_ore": "ore", "minecraft:diamond_block": "ore",
  "minecraft:emerald": "ore", "minecraft:emerald_ore": "ore", "minecraft:deepslate_emerald_ore": "ore", "minecraft:emerald_block": "ore",
  "minecraft:lapis_lazuli": "ore", "minecraft:lapis_ore": "ore", "minecraft:deepslate_lapis_ore": "ore", "minecraft:lapis_block": "ore",
  "minecraft:deepslate_redstone_ore": "ore", "minecraft:quartz": "ore", "minecraft:ancient_debris": "ore",
  "minecraft:glowstone_dust": "ore", "minecraft:amethyst_shard": "ore",
  "minecraft:raw_iron": "ore", "minecraft:raw_gold": "ore", "minecraft:raw_copper": "ore", "minecraft:redstone": "ore",
  "minecraft:netherite_ingot": "ore", "minecraft:netherite_scrap": "ore",
  // wood: 原木・木材
  "minecraft:oak_log": "wood", "minecraft:birch_log": "wood", "minecraft:acacia_log": "wood", "minecraft:cherry_log": "wood",
  "minecraft:dark_oak_log": "wood", "minecraft:jungle_log": "wood", "minecraft:mangrove_log": "wood", "minecraft:pale_oak_log": "wood", "minecraft:crimson_stem": "wood",
  "minecraft:acacia_planks": "wood", "minecraft:birch_planks": "wood", "minecraft:cherry_planks": "wood", "minecraft:dark_oak_planks": "wood",
  "minecraft:jungle_planks": "wood", "minecraft:mangrove_planks": "wood", "minecraft:bamboo_planks": "wood", "minecraft:crimson_planks": "wood",
  "minecraft:spruce_log": "wood", "minecraft:spruce_planks": "wood", "minecraft:oak_planks": "wood",
  // food: 食料
  "minecraft:apple": "food", "minecraft:golden_apple": "food", "minecraft:golden_carrot": "food", "minecraft:baked_potato": "food",
  "minecraft:beef": "food", "minecraft:cooked_beef": "food", "minecraft:porkchop": "food", "minecraft:cooked_porkchop": "food",
  "minecraft:chicken": "food", "minecraft:cooked_chicken": "food", "minecraft:mutton": "food", "minecraft:cooked_mutton": "food",
  "minecraft:cod": "food", "minecraft:cooked_cod": "food", "minecraft:cooked_salmon": "food", "minecraft:cooked_rabbit": "food",
  "minecraft:bread": "food", "minecraft:carrot": "food", "minecraft:potato": "food", "minecraft:beetroot": "food",
  "minecraft:cookie": "food", "minecraft:pumpkin_pie": "food", "minecraft:melon_slice": "food", "minecraft:dried_kelp": "food", "minecraft:egg": "food",
  // block: 建材ブロック
  "minecraft:cobblestone": "block", "minecraft:mossy_cobblestone": "block", "minecraft:cobbled_deepslate": "block", "minecraft:deepslate": "block",
  "minecraft:dirt": "block", "minecraft:gravel": "block", "minecraft:glass": "block", "minecraft:bricks": "block", "minecraft:brick": "block",
  "minecraft:andesite": "block", "minecraft:basalt": "block", "minecraft:blackstone": "block", "minecraft:clay": "block",
  "minecraft:end_stone": "block", "minecraft:glowstone": "block", "minecraft:dripstone_block": "block", "minecraft:calcite": "block",
  "minecraft:pumpkin": "block", "minecraft:melon_block": "block", "minecraft:bone_block": "block",
  "minecraft:stone": "block", "minecraft:sand": "block", "minecraft:sandstone": "block", "minecraft:obsidian": "block",
  "minecraft:diorite": "block", "minecraft:granite": "block", "minecraft:netherrack": "block",
  // misc: 雑貨
  "minecraft:bone": "misc", "minecraft:bone_meal": "misc", "minecraft:book": "misc", "minecraft:bowl": "misc", "minecraft:bucket": "misc",
  "minecraft:clock": "misc", "minecraft:compass": "misc", "minecraft:feather": "misc", "minecraft:leather": "misc", "minecraft:paper": "misc",
  "minecraft:arrow": "misc", "minecraft:blaze_rod": "misc", "minecraft:blaze_powder": "misc", "minecraft:glass_bottle": "misc", "minecraft:clay_ball": "misc",
  "minecraft:stick": "misc", "minecraft:string": "misc", "minecraft:gunpowder": "misc", "minecraft:flint": "misc", "minecraft:ender_pearl": "misc",
};
export function categoryOfItem(typeId) {
  try {
    if (typeof typeId !== "string" || !typeId) return null;
    const hit = WAREHOUSE_ITEM_CATEGORIES[typeId];
    return typeof hit === "string" && isWarehouseCategory(hit) ? hit : null;
  } catch { return null; }
}

// v0.5.402 W3 (3) 用途タグ完全一致写像 (部分一致で決めない)
export const TAG_CATEGORY_MAP = Object.freeze({
  "minecraft:logs": "wood",
  "minecraft:planks": "wood",
  "minecraft:wooden_slabs": "wood",
  "minecraft:coals": "ore",
  "minecraft:iron_tier": "ore",
  "minecraft:diamond_tier": "ore",
  "minecraft:is_food": "food",
  "minecraft:is_meat": "food",
  "minecraft:is_fish": "food",
  "minecraft:stone_crafting_materials": "block",
  "minecraft:stone_tool_materials": "block",
  "minecraft:sand": "block",
});

// 名前空間を除いたローカル名から推測候補を作る (名前空間は出典のみ・分類決定には使わない)
function guessCategoryFromLocalId(typeId) {
  const local = String(typeId || "").replace(/^[^:]+:/, "").toLowerCase();
  if (!local) return null;
  if (/(^|_)(ore|ingot|nugget|raw_iron|raw_gold|raw_copper|diamond|emerald|lapis|redstone|quartz|coal|charcoal|netherite)(_|$)/.test(local)) return "ore";
  if (/(^|_)(log|planks|wood|stem|hyphae|sapling|slab|stairs|fence)(_|$)/.test(local)) return "wood";
  if (/(^|_)(beef|porkchop|chicken|mutton|rabbit|cod|salmon|apple|bread|carrot|potato|stew|soup|pie|cookie|cake|berry|berries|melon|kelp)(_|$)/.test(local)) return "food";
  if (/(^|_)(stone|cobblestone|deepslate|dirt|grass|sand|gravel|brick|bricks|glass|terracotta|concrete|wool|basalt|blackstone|netherrack|obsidian)(_|$)/.test(local)) return "block";
  return null;
}

// v0.5.402 W3 4段判定の単一関数: (1) 教えた行き先 → (2) 既知分類 → (3) タグ完全一致 → (4) 推測(自動投入せず確認提示)
export function classifyWarehouseItem(typeId, { itemRules = [], tags = [] } = {}) {
  try {
    if (typeof typeId !== "string" || !typeId) return { category: null, source: "none", autoAssignable: false, guessCandidate: null };
    // (1) 教えた行き先
    if (Array.isArray(itemRules)) {
      const rule = itemRules.find((r) => r && (r.typeId === typeId || r.item === typeId) && isWarehouseCategory(r.category));
      if (rule) return { category: rule.category, source: "taught", autoAssignable: true, guessCandidate: null };
    }
    // (2) 既知分類表
    const known = categoryOfItem(typeId);
    if (known) return { category: known, source: "known", autoAssignable: true, guessCandidate: null };
    // (3) 実行時タグ (完全一致のみ・衝突時は自動分類せず残置)
    if (Array.isArray(tags) && tags.length) {
      const matched = new Set();
      for (const t of tags) {
        if (typeof t === "string" && Object.prototype.hasOwnProperty.call(TAG_CATEGORY_MAP, t)) matched.add(TAG_CATEGORY_MAP[t]);
      }
      if (matched.size === 1) return { category: [...matched][0], source: "tag", autoAssignable: true, guessCandidate: null };
      if (matched.size > 1) return { category: null, source: "conflict", autoAssignable: false, guessCandidate: [...matched][0], conflicts: [...matched] };
    }
    // (4) 推測 (元箱に残し、整理後にまとめて確認提示)
    const guess = guessCategoryFromLocalId(typeId);
    if (guess) return { category: null, source: "guess", autoAssignable: false, guessCandidate: guess };
    return { category: null, source: "none", autoAssignable: false, guessCandidate: null };
  } catch {
    return { category: null, source: "none", autoAssignable: false, guessCandidate: null };
  }
}

// 整理完了時のまとめ確認文面 (推測由来と衝突由来を区別して表示)
export function formatGuessSummary(items = []) {
  if (!Array.isArray(items) || !items.length) return "";
  const lines = [];
  for (const it of items.slice(0, 8)) {
    const lbl = it.guessCandidate ? (categoryLabelOf(it.guessCandidate) || it.guessCandidate) : "未定";
    const tag = it.source === "conflict" ? "タグ衝突" : it.source === "guess" ? "推測候補" : "分類不明";
    lines.push(`${it.typeId}（${tag}: ${lbl}）`);
  }
  return lines.join("、") + (items.length > 8 ? ` ほか${items.length - 8}件` : "");
}
