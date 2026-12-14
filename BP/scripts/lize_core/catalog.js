import { PASSABLE_RE, WATER_RE, LAVA_RE, UNBREAKABLE_RE, AVOID_RE, isActivePortalFrame } from "../lize_nav/blocks.js";

// lize_core/catalog.js — Single-source Japanese alias dictionary, block/mob sources, ~100 craft/smelt recipes & amount parser

export const WOOD_SPECIES = Object.freeze([
  { log: "minecraft:oak_log", planks: "minecraft:oak_planks", aliases: ["オークの原木", "オーク原木", "オークの木"] },
  { log: "minecraft:spruce_log", planks: "minecraft:spruce_planks", aliases: ["トウヒの原木", "トウヒ原木", "マツの原木", "松の原木"] },
  { log: "minecraft:birch_log", planks: "minecraft:birch_planks", aliases: ["シラカバの原木", "シラカバ原木", "白樺の原木"] },
  { log: "minecraft:jungle_log", planks: "minecraft:jungle_planks", aliases: ["ジャングルの原木", "ジャングル原木"] },
  { log: "minecraft:acacia_log", planks: "minecraft:acacia_planks", aliases: ["アカシアの原木", "アカシア原木"] },
  { log: "minecraft:dark_oak_log", planks: "minecraft:dark_oak_planks", aliases: ["ダークオークの原木", "ダークオーク原木"] },
  { log: "minecraft:cherry_log", planks: "minecraft:cherry_planks", aliases: ["サクラの原木", "桜の原木", "サクラ原木"] },
  { log: "minecraft:mangrove_log", planks: "minecraft:mangrove_planks", aliases: ["マングローブの原木", "マングローブ原木"] },
  { log: "minecraft:pale_oak_log", planks: "minecraft:pale_oak_planks", aliases: ["ペールオークの原木"] },
  { log: "minecraft:crimson_stem", planks: "minecraft:crimson_planks", aliases: ["真紅の幹", "クリムゾン幹"] },
  { log: "minecraft:warped_stem", planks: "minecraft:warped_planks", aliases: ["歪んだ幹", "ワープ幹"] },
]);

export const BLOCK_CATALOG = Object.freeze({
  "minecraft:diamond": { label: "ダイヤモンド", blocks: ["minecraft:diamond_ore", "minecraft:deepslate_diamond_ore"], yHint: -58, aliases: ["ダイヤモンド", "ダイヤ"] },
  "minecraft:raw_iron": { label: "鉄の原石", blocks: ["minecraft:iron_ore", "minecraft:deepslate_iron_ore"], yHint: 16, aliases: ["鉄の原石", "鉄鉱石"] },
  "minecraft:raw_gold": { label: "金の原石", blocks: ["minecraft:gold_ore", "minecraft:deepslate_gold_ore"], yHint: -16, aliases: ["金の原石", "金鉱石"] },
  "minecraft:raw_copper": { label: "銅の原石", blocks: ["minecraft:copper_ore", "minecraft:deepslate_copper_ore"], yHint: 44, aliases: ["銅の原石", "銅鉱石", "銅"] },
  "minecraft:coal": { label: "石炭", blocks: ["minecraft:coal_ore", "minecraft:deepslate_coal_ore"], yHint: 48, aliases: ["石炭", "石炭鉱石"] },
  "minecraft:redstone": { label: "レッドストーン", blocks: ["minecraft:redstone_ore", "minecraft:deepslate_redstone_ore"], yHint: -54, aliases: ["レッドストーン", "赤石", "レッドストーンダスト"] },
  "minecraft:lapis_lazuli": { label: "ラピスラズリ", blocks: ["minecraft:lapis_ore", "minecraft:deepslate_lapis_ore"], yHint: -1, aliases: ["ラピスラズリ", "ラピス"] },
  "minecraft:emerald": { label: "エメラルド", blocks: ["minecraft:emerald_ore", "minecraft:deepslate_emerald_ore"], yHint: 64, aliases: ["エメラルド", "エメ"] },
  "minecraft:ancient_debris": { label: "古代の残骸", blocks: ["minecraft:ancient_debris"], yHint: 15, aliases: ["古代の残骸", "ネザライト", "残骸"] },
  "minecraft:quartz": { label: "ネザークォーツ", blocks: ["minecraft:quartz_ore"], yHint: 40, aliases: ["ネザークォーツ", "クォーツ", "石英"] },
  "minecraft:amethyst_shard": { label: "アメジストの欠片", blocks: ["minecraft:amethyst_cluster", "minecraft:amethyst_block"], yHint: 20, aliases: ["アメジストの欠片", "アメジスト"] },
  "minecraft:obsidian": { label: "黒曜石", blocks: ["minecraft:obsidian"], yHint: 12, aliases: ["黒曜石", "こくようせき"] },
  "minecraft:glowstone_dust": { label: "グロウストーンダスト", blocks: ["minecraft:glowstone"], yHint: 70, aliases: ["グロウストーンダスト", "グロウストーン"] },
  "minecraft:cobblestone": { label: "丸石", blocks: ["minecraft:stone", "minecraft:cobblestone"], yHint: 56, aliases: ["丸石"] },
  "minecraft:cobbled_deepslate": { label: "深層岩の丸石", blocks: ["minecraft:deepslate", "minecraft:cobbled_deepslate"], yHint: -20, aliases: ["深層岩", "深層岩の丸石", "ディープスレート"] },
  "minecraft:sand": { label: "砂", blocks: ["minecraft:sand", "minecraft:red_sand"], yHint: 63, aliases: ["砂", "すな"] },
  "minecraft:gravel": { label: "砂利", blocks: ["minecraft:gravel"], yHint: 62, aliases: ["砂利", "じゃり"] },
  "minecraft:flint": { label: "火打石", blocks: ["minecraft:gravel"], yHint: 32, aliases: ["火打石", "フリント"] },
  "minecraft:dirt": { label: "土", blocks: ["minecraft:dirt", "minecraft:grass_block", "minecraft:coarse_dirt"], yHint: 64, aliases: ["土", "つち"] },
  "minecraft:clay_ball": { label: "粘土玉", blocks: ["minecraft:clay"], yHint: 62, aliases: ["粘土玉", "粘土", "ねんど"] },
  "minecraft:granite": { label: "花崗岩", blocks: ["minecraft:granite"], yHint: 50, aliases: ["花崗岩", "かこうがん"] },
  "minecraft:diorite": { label: "閃緑岩", blocks: ["minecraft:diorite"], yHint: 50, aliases: ["閃緑岩", "せんりょくがん"] },
  "minecraft:andesite": { label: "安山岩", blocks: ["minecraft:andesite"], yHint: 50, aliases: ["安山岩", "あんざんがん"] },
  "minecraft:tuff": { label: "凝灰岩", blocks: ["minecraft:tuff"], yHint: -10, aliases: ["凝灰岩"] },
  "minecraft:netherrack": { label: "ネザーラック", blocks: ["minecraft:netherrack"], yHint: 50, aliases: ["ネザーラック"] },
  "minecraft:soul_sand": { label: "ソウルサンド", blocks: ["minecraft:soul_sand"], yHint: 40, aliases: ["ソウルサンド"] },
  "minecraft:sugar_cane": { label: "サトウキビ", blocks: ["minecraft:reeds", "minecraft:sugar_cane"], yHint: 64, aliases: ["サトウキビ", "さとうきび"] },
  "minecraft:oak_log": { label: "原木", blocks: WOOD_SPECIES.map((w) => w.log), yHint: 64, aliases: ["原木", "木材", "木"] },
  ...Object.fromEntries(WOOD_SPECIES.map((w) => [w.log, { label: w.aliases[0], blocks: [w.log], yHint: 64, aliases: w.aliases }])),
});

export const MOB_CATALOG = Object.freeze({
  "minecraft:cow": { label: "牛", mobs: ["minecraft:cow"], dropItem: "minecraft:beef", aliases: ["牛", "ウシ", "うし", "牛肉", "生の牛肉"] },
  "minecraft:leather": { label: "革", mobs: ["minecraft:cow", "minecraft:horse", "minecraft:hoglin"], dropItem: "minecraft:leather", aliases: ["革", "かわ", "レザー"] },
  "minecraft:pig": { label: "豚", mobs: ["minecraft:pig"], dropItem: "minecraft:porkchop", aliases: ["豚", "ブタ", "ぶた", "豚肉", "生の豚肉"] },
  "minecraft:sheep": { label: "羊", mobs: ["minecraft:sheep"], dropItem: "minecraft:wool", aliases: ["羊", "ヒツジ", "ひつじ", "羊毛", "ウール", "羊肉"] },
  "minecraft:chicken": { label: "鶏", mobs: ["minecraft:chicken"], dropItem: "minecraft:chicken", aliases: ["鶏", "ニワトリ", "にわとり", "鶏肉", "羽", "羽根"] },
  "minecraft:zombie": { label: "ゾンビ", mobs: ["minecraft:zombie", "minecraft:husk", "minecraft:drowned"], dropItem: "minecraft:rotten_flesh", aliases: ["ゾンビ", "ぞんび", "ドラウンド", "ハスク"] },
  "minecraft:skeleton": { label: "スケルトン", mobs: ["minecraft:skeleton", "minecraft:stray", "minecraft:bogged"], dropItem: "minecraft:bone", aliases: ["スケルトン", "すけるとん", "骨", "ほね", "矢"] },
  "minecraft:spider": { label: "クモ", mobs: ["minecraft:spider", "minecraft:cave_spider"], dropItem: "minecraft:string", aliases: ["クモ", "蜘蛛", "くも", "糸", "いと"] },
  "minecraft:creeper": { label: "クリーパー", mobs: ["minecraft:creeper"], dropItem: "minecraft:gunpowder", aliases: ["クリーパー", "火薬", "かやく"] },
  "minecraft:enderman": { label: "エンダーマン", mobs: ["minecraft:enderman"], dropItem: "minecraft:ender_pearl", aliases: ["エンダーマン", "エンダーパール", "エンパ"] },
  "minecraft:blaze": { label: "ブレイズ", mobs: ["minecraft:blaze"], dropItem: "minecraft:blaze_rod", aliases: ["ブレイズ", "ブレイズロッド"] },
  "minecraft:slime": { label: "スライム", mobs: ["minecraft:slime"], dropItem: "minecraft:slime_ball", aliases: ["スライム", "スライムボール"] },
  "minecraft:witch": { label: "ウィッチ", mobs: ["minecraft:witch"], dropItem: null, aliases: ["ウィッチ", "魔女"] },
  "minecraft:pillager": { label: "ピリジャー", mobs: ["minecraft:pillager", "minecraft:vindicator"], dropItem: null, aliases: ["ピリジャー", "略奪者"] },
  "minecraft:wither_skeleton": { label: "ウィザースケルトン", mobs: ["minecraft:wither_skeleton"], dropItem: "minecraft:coal", aliases: ["ウィザースケルトン", "ウィザスケ"] },
  "minecraft:hostile_any": { label: "敵モブ", mobs: ["minecraft:zombie", "minecraft:skeleton", "minecraft:spider", "minecraft:drowned", "minecraft:husk", "minecraft:stray", "minecraft:witch", "minecraft:pillager", "minecraft:blaze"], dropItem: null, aliases: ["敵モブ", "モンスター", "周りの敵", "周囲の敵", "敵"] },
});

function buildRecipes() {
  const R = {};
  const addToolSet = (mat, prefix) => {
    R[`minecraft:${prefix}_pickaxe`] = { out: 1, inputs: { [mat]: 3, "minecraft:stick": 2 }, kind: "craft" };
    R[`minecraft:${prefix}_axe`] = { out: 1, inputs: { [mat]: 3, "minecraft:stick": 2 }, kind: "craft" };
    R[`minecraft:${prefix}_sword`] = { out: 1, inputs: { [mat]: 2, "minecraft:stick": 1 }, kind: "craft" };
    R[`minecraft:${prefix}_shovel`] = { out: 1, inputs: { [mat]: 1, "minecraft:stick": 2 }, kind: "craft" };
    R[`minecraft:${prefix}_hoe`] = { out: 1, inputs: { [mat]: 2, "minecraft:stick": 2 }, kind: "craft" };
  };
  const addArmorSet = (mat, prefix) => {
    R[`minecraft:${prefix}_helmet`] = { out: 1, inputs: { [mat]: 5 }, kind: "craft" };
    R[`minecraft:${prefix}_chestplate`] = { out: 1, inputs: { [mat]: 8 }, kind: "craft" };
    R[`minecraft:${prefix}_leggings`] = { out: 1, inputs: { [mat]: 7 }, kind: "craft" };
    R[`minecraft:${prefix}_boots`] = { out: 1, inputs: { [mat]: 4 }, kind: "craft" };
  };
  const smelt = (outId, inId) => { R[outId] = { out: 1, inputs: { [inId]: 1 }, kind: "smelt" }; };

  for (const sp of WOOD_SPECIES) {
    R[sp.planks] = { out: 4, inputs: { [sp.log]: 1 }, kind: "craft" };
  }
  R["minecraft:stick"] = { out: 4, inputs: { "minecraft:oak_planks": 2 }, kind: "craft" };
  R["minecraft:crafting_table"] = { out: 1, inputs: { "minecraft:oak_planks": 4 }, kind: "craft" };
  R["minecraft:chest"] = { out: 1, inputs: { "minecraft:oak_planks": 8 }, kind: "craft" };
  R["minecraft:barrel"] = { out: 1, inputs: { "minecraft:oak_planks": 7 }, kind: "craft" };
  R["minecraft:furnace"] = { out: 1, inputs: { "minecraft:cobblestone": 8 }, kind: "craft" };
  R["minecraft:torch"] = { out: 4, inputs: { "minecraft:coal": 1, "minecraft:stick": 1 }, kind: "craft" };
  R["minecraft:bed"] = { out: 1, inputs: { "minecraft:wool": 3, "minecraft:oak_planks": 3 }, kind: "craft" };
  R["minecraft:shield"] = { out: 1, inputs: { "minecraft:oak_planks": 6, "minecraft:iron_ingot": 1 }, kind: "craft" };
  R["minecraft:bucket"] = { out: 1, inputs: { "minecraft:iron_ingot": 3 }, kind: "craft" };
  R["minecraft:shears"] = { out: 1, inputs: { "minecraft:iron_ingot": 2 }, kind: "craft" };
  R["minecraft:flint_and_steel"] = { out: 1, inputs: { "minecraft:iron_ingot": 1, "minecraft:flint": 1 }, kind: "craft" };
  R["minecraft:bow"] = { out: 1, inputs: { "minecraft:stick": 3, "minecraft:string": 3 }, kind: "craft" };
  R["minecraft:arrow"] = { out: 4, inputs: { "minecraft:flint": 1, "minecraft:stick": 1, "minecraft:feather": 1 }, kind: "craft" };
  R["minecraft:ladder"] = { out: 3, inputs: { "minecraft:stick": 7 }, kind: "craft" };
  R["minecraft:oak_door"] = { out: 3, inputs: { "minecraft:oak_planks": 6 }, kind: "craft" };
  R["minecraft:oak_fence"] = { out: 3, inputs: { "minecraft:oak_planks": 4, "minecraft:stick": 2 }, kind: "craft" };
  R["minecraft:oak_boat"] = { out: 1, inputs: { "minecraft:oak_planks": 5 }, kind: "craft" };
  R["minecraft:compass"] = { out: 1, inputs: { "minecraft:iron_ingot": 4, "minecraft:redstone": 1 }, kind: "craft" };
  R["minecraft:clock"] = { out: 1, inputs: { "minecraft:gold_ingot": 4, "minecraft:redstone": 1 }, kind: "craft" };
  R["minecraft:paper"] = { out: 3, inputs: { "minecraft:sugar_cane": 3 }, kind: "craft" };
  R["minecraft:book"] = { out: 1, inputs: { "minecraft:paper": 3, "minecraft:leather": 1 }, kind: "craft" };
  R["minecraft:bread"] = { out: 1, inputs: { "minecraft:wheat": 3 }, kind: "craft" };
  R["minecraft:bone_meal"] = { out: 3, inputs: { "minecraft:bone": 1 }, kind: "craft" };
  R["minecraft:blaze_powder"] = { out: 2, inputs: { "minecraft:blaze_rod": 1 }, kind: "craft" };
  R["minecraft:ender_eye"] = { out: 1, inputs: { "minecraft:blaze_powder": 1, "minecraft:ender_pearl": 1 }, kind: "craft" };
  R["minecraft:anvil"] = { out: 1, inputs: { "minecraft:iron_ingot": 31 }, kind: "craft" };
  R["minecraft:netherite_ingot"] = { out: 1, inputs: { "minecraft:netherite_scrap": 4, "minecraft:gold_ingot": 4 }, kind: "craft" };
  R["minecraft:iron_block"] = { out: 1, inputs: { "minecraft:iron_ingot": 9 }, kind: "craft" };
  R["minecraft:gold_block"] = { out: 1, inputs: { "minecraft:gold_ingot": 9 }, kind: "craft" };
  R["minecraft:diamond_block"] = { out: 1, inputs: { "minecraft:diamond": 9 }, kind: "craft" };
  R["minecraft:coal_block"] = { out: 1, inputs: { "minecraft:coal": 9 }, kind: "craft" };
  R["minecraft:redstone_block"] = { out: 1, inputs: { "minecraft:redstone": 9 }, kind: "craft" };
  R["minecraft:lapis_block"] = { out: 1, inputs: { "minecraft:lapis_lazuli": 9 }, kind: "craft" };
  R["minecraft:emerald_block"] = { out: 1, inputs: { "minecraft:emerald": 9 }, kind: "craft" };
  R["minecraft:copper_block"] = { out: 1, inputs: { "minecraft:copper_ingot": 9 }, kind: "craft" };
  R["minecraft:brick_block"] = { out: 1, inputs: { "minecraft:brick": 4 }, kind: "craft" };

  addToolSet("minecraft:oak_planks", "wooden");
  addToolSet("minecraft:cobblestone", "stone");
  addToolSet("minecraft:iron_ingot", "iron");
  addToolSet("minecraft:gold_ingot", "golden");
  addToolSet("minecraft:diamond", "diamond");

  addArmorSet("minecraft:leather", "leather");
  addArmorSet("minecraft:iron_ingot", "iron");
  addArmorSet("minecraft:gold_ingot", "golden");
  addArmorSet("minecraft:diamond", "diamond");

  smelt("minecraft:iron_ingot", "minecraft:raw_iron");
  smelt("minecraft:gold_ingot", "minecraft:raw_gold");
  smelt("minecraft:copper_ingot", "minecraft:raw_copper");
  smelt("minecraft:glass", "minecraft:sand");
  smelt("minecraft:stone", "minecraft:cobblestone");
  smelt("minecraft:brick", "minecraft:clay_ball");
  smelt("minecraft:netherite_scrap", "minecraft:ancient_debris");
  smelt("minecraft:charcoal", "minecraft:oak_log");
  smelt("minecraft:cooked_beef", "minecraft:beef");
  smelt("minecraft:cooked_porkchop", "minecraft:porkchop");
  smelt("minecraft:cooked_mutton", "minecraft:mutton");
  smelt("minecraft:cooked_chicken", "minecraft:chicken");
  smelt("minecraft:baked_potato", "minecraft:potato");
  return Object.freeze(R);
}

export const RECIPE_CATALOG = buildRecipes();

export const RECIPE_ALIASES = Object.freeze([
  ["minecraft:iron_armor_set", "鉄フル装備", ["鉄フル装備", "鉄フル", "鉄装備一式", "鉄防具一式"]],
  ["minecraft:golden_armor_set", "金フル装備", ["金フル装備", "金フル", "金装備一式"]],
  ["minecraft:torch", "松明", ["松明", "たいまつ", "トーチ"]],
  ["minecraft:bed", "ベッド", ["ベッド", "べっど"]],
  ["minecraft:shield", "盾", ["盾", "たて", "シールド"]],
  ["minecraft:bucket", "バケツ", ["バケツ", "ばけつ"]],
  ["minecraft:shears", "ハサミ", ["ハサミ", "はさみ"]],
  ["minecraft:flint_and_steel", "火打石と打ち金", ["火打石と打ち金", "ライター"]],
  ["minecraft:crafting_table", "作業台", ["作業台", "ワークベンチ"]],
  ["minecraft:furnace", "かまど", ["かまど", "竈"]],
  ["minecraft:chest", "チェスト", ["チェスト", "箱"]],
  ["minecraft:barrel", "樽", ["樽", "たる"]],
  ["minecraft:anvil", "金床", ["金床", "かなとこ"]],
  ["minecraft:bow", "弓", ["弓", "ゆみ"]],
  ["minecraft:arrow", "矢", ["矢"]],
  ["minecraft:ladder", "はしご", ["はしご", "梯子"]],
  ["minecraft:oak_door", "ドア", ["木のドア", "ドア"]],
  ["minecraft:oak_fence", "柵", ["木の柵", "柵", "フェンス"]],
  ["minecraft:oak_boat", "ボート", ["ボート", "船"]],
  ["minecraft:compass", "コンパス", ["コンパス", "方位磁針"]],
  ["minecraft:clock", "時計", ["時計", "とけい"]],
  ["minecraft:paper", "紙", ["紙", "かみ"]],
  ["minecraft:book", "本", ["本"]],
  ["minecraft:bread", "パン", ["パン", "ぱん"]],
  ["minecraft:glass", "ガラス", ["ガラス", "がらす"]],
  ["minecraft:stone", "焼き石", ["焼き石", "焼石"]],
  ["minecraft:brick", "レンガ", ["レンガ", "れんが"]],
  ["minecraft:charcoal", "木炭", ["木炭", "もくたん"]],
  ["minecraft:cooked_beef", "ステーキ", ["ステーキ", "焼き牛肉", "焼いた牛肉", "焼き肉"]],
  ["minecraft:cooked_porkchop", "焼き豚", ["焼き豚", "焼いた豚肉"]],
  ["minecraft:cooked_mutton", "焼き羊肉", ["焼き羊肉"]],
  ["minecraft:cooked_chicken", "焼き鳥", ["焼き鳥", "焼き鶏"]],
  ["minecraft:baked_potato", "ベイクドポテト", ["ベイクドポテト", "焼きじゃがいも"]],
  ["minecraft:oak_planks", "板材", ["板材", "木材ブロック", "木の板"]],
  ["minecraft:stick", "棒", ["棒", "ぼう"]],
  ["minecraft:bone_meal", "骨粉", ["骨粉", "こっぷん"]],
  ["minecraft:ender_eye", "エンダーアイ", ["エンダーアイ"]],
  ["minecraft:iron_ingot", "鉄インゴット", ["鉄インゴット"]],
  ["minecraft:gold_ingot", "金インゴット", ["金インゴット"]],
  ["minecraft:copper_ingot", "銅インゴット", ["銅インゴット"]],
  ["minecraft:diamond_sword", "ダイヤの剣", ["ダイヤモンドの剣", "ダイヤの剣", "ダイヤ剣"]],
  ["minecraft:diamond_pickaxe", "ダイヤのツルハシ", ["ダイヤモンドのツルハシ", "ダイヤのツルハシ", "ダイヤツルハシ", "ダイヤピッケル"]],
  ["minecraft:diamond_axe", "ダイヤの斧", ["ダイヤの斧", "ダイヤ斧"]],
  ["minecraft:diamond_shovel", "ダイヤのシャベル", ["ダイヤのシャベル", "ダイヤシャベル"]],
  ["minecraft:iron_sword", "鉄の剣", ["鉄の剣", "鉄剣"]],
  ["minecraft:iron_pickaxe", "鉄のツルハシ", ["鉄のツルハシ", "鉄ツルハシ", "鉄ピッケル"]],
  ["minecraft:iron_axe", "鉄の斧", ["鉄の斧", "鉄斧"]],
  ["minecraft:iron_shovel", "鉄のシャベル", ["鉄のシャベル", "鉄シャベル"]],
  ["minecraft:stone_sword", "石の剣", ["石の剣", "石剣"]],
  ["minecraft:stone_pickaxe", "石のツルハシ", ["石のツルハシ", "石ツルハシ", "石ピッケル"]],
  ["minecraft:stone_axe", "石の斧", ["石の斧", "石斧"]],
  ["minecraft:wooden_sword", "木の剣", ["木の剣", "木剣"]],
  ["minecraft:wooden_pickaxe", "木のツルハシ", ["木のツルハシ", "木ツルハシ"]],
  ["minecraft:iron_helmet", "鉄のヘルメット", ["鉄のヘルメット", "鉄ヘル", "鉄兜"]],
  ["minecraft:iron_chestplate", "鉄のチェストプレート", ["鉄のチェストプレート", "鉄チェスト", "鉄胴"]],
  ["minecraft:iron_leggings", "鉄のレギンス", ["鉄のレギンス", "鉄レギンス"]],
  ["minecraft:iron_boots", "鉄のブーツ", ["鉄のブーツ", "鉄ブーツ"]],
  ["minecraft:golden_boots", "金のブーツ", ["金のブーツ", "金ブーツ"]],
  ["minecraft:diamond_helmet", "ダイヤのヘルメット", ["ダイヤのヘルメット", "ダイヤヘル"]],
  ["minecraft:diamond_chestplate", "ダイヤのチェストプレート", ["ダイヤのチェストプレート", "ダイヤチェスト"]],
  ["minecraft:diamond_leggings", "ダイヤのレギンス", ["ダイヤのレギンス", "ダイヤレギンス"]],
  ["minecraft:diamond_boots", "ダイヤのブーツ", ["ダイヤのブーツ", "ダイヤブーツ"]],
  ["minecraft:iron_block", "鉄ブロック", ["鉄ブロック"]],
  ["minecraft:gold_block", "金ブロック", ["金ブロック"]],
  ["minecraft:diamond_block", "ダイヤブロック", ["ダイヤブロック", "ダイヤモンドブロック"]],
  ["minecraft:coal_block", "石炭ブロック", ["石炭ブロック"]],
  ["minecraft:redstone_block", "レッドストーンブロック", ["レッドストーンブロック"]],
  ["minecraft:lapis_block", "ラピスブロック", ["ラピスブロック", "ラピスラズリブロック"]],
  ["minecraft:emerald_block", "エメラルドブロック", ["エメラルドブロック"]],
  ["minecraft:copper_block", "銅ブロック", ["銅ブロック"]],
]);

export const ARMOR_SET_PIECES = Object.freeze({
  "minecraft:iron_armor_set": ["minecraft:iron_helmet", "minecraft:iron_chestplate", "minecraft:iron_leggings", "minecraft:iron_boots"],
  "minecraft:golden_armor_set": ["minecraft:golden_helmet", "minecraft:golden_chestplate", "minecraft:golden_leggings", "minecraft:golden_boots"],
});

export function parseJapaneseAmount(text, defaultNeed = null) {
  const s = String(text || "").normalize("NFKC");
  const stM = s.match(/(\d+(?:\.\d+)?)\s*(?:スタック|すたっく|st(?:ack)?s?)/i);
  if (stM) return Math.max(1, Math.min(256, Math.round(Number(stM[1]) * 64)));
  if (/半スタック|はんすたっく/.test(s)) return 32;
  if (/たくさん|多め/.test(s)) return 64;
  if (/少し|ちょっと/.test(s)) return 4;
  const numM = s.match(/(\d+)/);
  if (numM) return Math.max(1, Math.min(256, parseInt(numM[1], 10)));
  return defaultNeed;
}

const ALL_ENTRIES = (() => {
  const list = [];
  for (const [id, label, aliases] of RECIPE_ALIASES) {
    for (const a of aliases) list.push({ alias: a, id, label, source: ARMOR_SET_PIECES[id] ? "armor_set" : "recipe" });
  }
  for (const [id, info] of Object.entries(BLOCK_CATALOG)) {
    for (const a of info.aliases) list.push({ alias: a, id, label: info.label, source: "block", info });
  }
  for (const [id, info] of Object.entries(MOB_CATALOG)) {
    for (const a of info.aliases) list.push({ alias: a, id, label: info.label, source: "mob", info });
  }
  // Longest alias first to avoid partial hits (e.g. ダイヤの剣 > ダイヤ, 鉄ブロック > 鉄)
  list.sort((a, b) => b.alias.length - a.alias.length);
  return list;
})();

export function lookupCatalogEntry(text, preferSource = null) {
  const s = String(text || "").normalize("NFKC");
  if (!s) return null;
  let best = null;
  for (const entry of ALL_ENTRIES) {
    if (!s.includes(entry.alias)) continue;
    if (!best) { best = entry; continue; }
    if (entry.alias.length > best.alias.length) { best = entry; continue; }
    if (entry.alias.length === best.alias.length && preferSource && entry.source === preferSource && best.source !== preferSource) {
      best = entry;
    }
  }
  return best;
}

export function portalFrameCells(site) {
  const px = Math.floor(site.x), py = Math.floor(site.y), pz = Math.floor(site.z);
  if (site?.axis === "z") {
    return [
      [px, py, pz + 1], [px, py, pz + 2],
      [px, py + 1, pz], [px, py + 2, pz], [px, py + 3, pz],
      [px, py + 1, pz + 3], [px, py + 2, pz + 3], [px, py + 3, pz + 3],
      [px, py + 4, pz + 1], [px, py + 4, pz + 2],
    ];
  }
  return [
    [px + 1, py, pz], [px + 2, py, pz],
    [px, py + 1, pz], [px, py + 2, pz], [px, py + 3, pz],
    [px + 3, py + 1, pz], [px + 3, py + 2, pz], [px + 3, py + 3, pz],
    [px + 1, py + 4, pz], [px + 2, py + 4, pz],
  ];
}

export function portalInnerCells(site) {
  const px = Math.floor(site.x), py = Math.floor(site.y), pz = Math.floor(site.z);
  if (site?.axis === "z") {
    return [
      [px, py + 1, pz + 1], [px, py + 1, pz + 2],
      [px, py + 2, pz + 1], [px, py + 2, pz + 2],
      [px, py + 3, pz + 1], [px, py + 3, pz + 2],
    ];
  }
  return [
    [px + 1, py + 1, pz], [px + 2, py + 1, pz],
    [px + 1, py + 2, pz], [px + 2, py + 2, pz],
    [px + 1, py + 3, pz], [px + 2, py + 3, pz],
  ];
}

export function isStandable(readId, c) {
  if (!readId || !c) return false;
  const below = readId(c.x, c.y - 1, c.z);
  const feet = readId(c.x, c.y, c.z);
  const head = readId(c.x, c.y + 1, c.z);
  return !!below && !PASSABLE_RE.test(below) && !WATER_RE.test(below) && !LAVA_RE.test(below)
    && (!feet || PASSABLE_RE.test(feet))
    && (!head || PASSABLE_RE.test(head));
}

const PORTAL_DX_CANDS = [2, 1, 3, -4, -5, -3];
const PORTAL_DZ_CANDS = [0, -1, 1, -2, 2, -3, 3];
const PORTAL_DY_CANDS = [0, -1, 1];

export function pickPortalSite(readId, botPos, { isBanned = null } = {}) {
  if (!readId || !botPos) return null;
  const fx = Math.floor(botPos.x), fy = Math.floor(botPos.y), fz = Math.floor(botPos.z);
  let best = null;
  let bestDist = Infinity;

  for (const dy of PORTAL_DY_CANDS) {
    for (const dx of PORTAL_DX_CANDS) {
      for (const dz of PORTAL_DZ_CANDS) {
        const site = { x: fx + dx, y: fy + dy, z: fz + dz };
        if (isBanned && isBanned(site)) continue;
        const stand1 = { x: site.x + 1, y: site.y, z: site.z - 2 };
        const stand2 = { x: site.x + 1, y: site.y, z: site.z + 2 };
        if (!isStandable(readId, stand1) && !isStandable(readId, stand2)) continue;

        const frame = portalFrameCells(site);
        const inner = portalInnerCells(site);
        let ok = true;
        for (const [cx, cy, cz] of frame) {
          const id = readId(cx, cy, cz);
          if (id === null || id === undefined) { ok = false; break; }
          if (id === "minecraft:obsidian" || id === "minecraft:portal") {
            if (isActivePortalFrame(readId, cx, cy, cz)) { ok = false; break; }
            continue;
          }
          if (UNBREAKABLE_RE.test(id) || AVOID_RE.test(id)) { ok = false; break; }
        }
        if (!ok) continue;
        for (const [cx, cy, cz] of inner) {
          const id = readId(cx, cy, cz);
          if (id === null || id === undefined) { ok = false; break; }
          if (WATER_RE.test(id) || LAVA_RE.test(id)) { ok = false; break; }
          if (id === "minecraft:obsidian" || id === "minecraft:portal") {
            if (isActivePortalFrame(readId, cx, cy, cz)) { ok = false; break; }
            continue;
          }
          if (UNBREAKABLE_RE.test(id) || AVOID_RE.test(id)) { ok = false; break; }
        }
        if (!ok) continue;

        const d = Math.hypot(site.x + 1.5 - botPos.x, site.y - botPos.y, site.z + 0.5 - botPos.z);
        if (d < bestDist) {
          bestDist = d;
          best = site;
        }
      }
    }
  }
  return best;
}
