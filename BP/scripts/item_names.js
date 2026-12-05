// アイテム・ブロック・エンティティの日本語表示名の単一の正 (ITEM-NAME-JP-01)
// 2026-11-29 TANAKA 実機報告「チャット欄に dirt の層が見えてます…とか言う」への是正。
// 従来 main.js の nameOfItem は小さな ITEM_JP (33件) に無い id を英語のまま
// (id の末尾をそのまま、_ を空白に置換して) 返していたため、土・砂・鉱石・
// モブ名などが発話と頭上の名札に英語で出ていた。
// 解決順: (1) 補完テーブル EXTRA (旧 ITEM_JP を含む) (2) order_parser の
// MATERIALS / ENTITIES の表示名 (3) 体系的な合成規則 (鉱石・木材種・色・
// 道具素材・スポーンエッグ等) (4) 汎用語「素材」。英語フォールバックは禁止。
import { MATERIALS, ENTITIES } from "./order_parser.js";

const MAP = new Map();
for (const m of MATERIALS || []) if (m && m.id && m.name) MAP.set(String(m.id).split(":").pop().toLowerCase(), m.name);
for (const e of ENTITIES || []) if (e && e.id && e.name) { const k = String(e.id).split(":").pop().toLowerCase(); if (!MAP.has(k)) MAP.set(k, e.name); }

// 補完テーブル (旧 main.js ITEM_JP の33件はそのまま含み、従来の正しい出力を変えない)
const EXTRA = {
  // 旧 ITEM_JP
  diamond: "ダイヤモンド", emerald: "エメラルド", iron_ingot: "鉄インゴット", gold_ingot: "金インゴット",
  coal: "石炭", redstone: "レッドストーン", lapis_lazuli: "ラピスラズリ", quartz: "ネザークォーツ",
  raw_iron: "鉄の原石", raw_gold: "金の原石", raw_copper: "銅の原石", copper_ingot: "銅インゴット",
  netherite_ingot: "ネザライトインゴット", totem_of_undying: "不死のトーテム", elytra: "エリトラ",
  enchanted_book: "エンチャント本", wheat: "小麦", carrot: "ニンジン", potato: "ジャガイモ",
  beetroot: "ビートルート", apple: "リンゴ", bread: "パン", torch: "松明",
  oak_log: "オークの原木", spruce_log: "トウヒの原木", birch_log: "シラカバの原木",
  jungle_log: "ジャングルの原木", acacia_log: "アカシアの原木", dark_oak_log: "ダークオークの原木",
  cobblestone: "丸石", stone: "石", ancient_debris: "古代の残骸",
  // 板材は MATERIALS の総称「板材」より樹種つきを優先する (表示専用。パーサの正規名とは独立)
  oak_planks: "オークの板材", spruce_planks: "トウヒの板材", birch_planks: "シラカバの板材",
  jungle_planks: "ジャングルの板材", acacia_planks: "アカシアの板材", dark_oak_planks: "ダークオークの板材",
  mangrove_planks: "マングローブの板材", cherry_planks: "サクラの板材", pale_oak_planks: "ペールオークの板材",
  crimson_planks: "緋色の板材", warped_planks: "歪んだ板材", bamboo_planks: "竹の板材",
  // 地形・石系
  grass_block: "草ブロック", coarse_dirt: "粗い土", rooted_dirt: "根付いた土", podzol: "ポドゾル",
  mycelium: "菌糸ブロック", dirt_path: "土の道", farmland: "耕地", red_sand: "赤い砂", clay: "粘土ブロック",
  mud: "泥", packed_mud: "固めた泥", mud_bricks: "泥レンガ", snow: "雪", snow_block: "雪ブロック", powder_snow: "粉雪",
  packed_ice: "氷塊", blue_ice: "青氷", smooth_stone: "滑らかな石", stone_bricks: "石レンガ",
  mossy_stone_bricks: "苔むした石レンガ", cracked_stone_bricks: "ひび割れた石レンガ", chiseled_stone_bricks: "模様入りの石レンガ",
  polished_granite: "磨かれた花崗岩", polished_diorite: "磨かれた閃緑岩", polished_andesite: "磨かれた安山岩",
  polished_tuff: "磨かれた凝灰岩", tuff_bricks: "凝灰岩レンガ", chiseled_tuff: "模様入りの凝灰岩",
  calcite: "方解石", dripstone_block: "鍾乳石ブロック", pointed_dripstone: "鍾乳石",
  polished_deepslate: "磨かれた深層岩", deepslate_bricks: "深層岩レンガ", deepslate_tiles: "深層岩タイル",
  chiseled_deepslate: "模様入りの深層岩", reinforced_deepslate: "強化深層岩",
  moss_block: "苔ブロック", mossy_cobblestone: "苔むした丸石", bedrock: "岩盤",
  obsidian: "黒曜石", crying_obsidian: "泣く黒曜石", crimson_nylium: "緋色のナイリウム", warped_nylium: "歪んだナイリウム",
  soul_soil: "ソウルソイル", smooth_basalt: "滑らかな玄武岩", polished_basalt: "磨かれた玄武岩",
  polished_blackstone: "磨かれたブラックストーン", polished_blackstone_bricks: "磨かれたブラックストーンレンガ",
  chiseled_polished_blackstone: "模様入りの磨かれたブラックストーン",
  end_stone_bricks: "エンドストーンレンガ", purpur_block: "プルプァブロック", purpur_pillar: "プルプァの柱",
  magma_block: "マグマブロック", glowstone: "グロウストーン", sea_lantern: "シーランタン",
  prismarine: "プリズマリン", prismarine_bricks: "プリズマリンレンガ", dark_prismarine: "ダークプリズマリン",
  sponge: "スポンジ", wet_sponge: "濡れたスポンジ", sea_pickle: "シーピクルス",
  // 自然・植物
  kelp: "昆布", dried_kelp: "乾燥した昆布", dried_kelp_block: "乾燥した昆布ブロック",
  seagrass: "海草", tall_seagrass: "背の高い海草", lily_pad: "スイレンの葉", bamboo: "竹",
  bamboo_block: "竹ブロック", stripped_bamboo_block: "表皮を剥いだ竹ブロック",
  sugar_cane: "サトウキビ", cactus: "サボテン", vine: "ツタ", weeping_vines: "しだれツタ", twisting_vines: "ねじれツタ",
  glow_lichen: "ヒカリゴケ", moss_carpet: "苔のカーペット", big_dripleaf: "大きなドリップリーフ", small_dripleaf: "小さなドリップリーフ",
  spore_blossom: "胞子の花", azalea: "ツツジ", flowering_azalea: "開花したツツジ", azalea_leaves: "ツツジの葉",
  flowering_azalea_leaves: "開花したツツジの葉", hanging_roots: "垂れ根",
  mangrove_roots: "マングローブの根", muddy_mangrove_roots: "泥だらけのマングローブの根", mangrove_propagule: "マングローブの芽",
  frogspawn: "カエルの卵", sculk: "スカルク", sculk_vein: "スカルクヴェイン", sculk_catalyst: "スカルクカタリスト",
  sculk_shrieker: "スカルクシュリーカー", sculk_sensor: "スカルクセンサー", calibrated_sculk_sensor: "較正されたスカルクセンサー",
  pale_moss_block: "ペールモスブロック", pale_moss_carpet: "ペールモスのカーペット", pale_hanging_moss: "ペールの垂れ苔",
  creaking_heart: "クリーキングの心臓", resin_block: "樹脂ブロック", resin_bricks: "樹脂レンガ",
  resin_clump: "樹脂の塊", resin_brick: "樹脂レンガ", chiseled_resin_bricks: "模様入りの樹脂レンガ",
  crimson_roots: "緋色の根", warped_roots: "歪んだ根", nether_sprouts: "ネザースプラウト",
  fern: "シダ", large_fern: "大きなシダ", tall_grass: "背の高い草", short_grass: "草", grass: "草", dead_bush: "枯れ木",
  dandelion: "タンポポ", poppy: "ポピー", blue_orchid: "ヒスイラン", allium: "アリウム", azure_bluet: "ヒナソウ",
  red_tulip: "赤色のチューリップ", orange_tulip: "オレンジ色のチューリップ", white_tulip: "白色のチューリップ", pink_tulip: "桃色のチューリップ",
  oxeye_daisy: "フランスギク", cornflower: "ヤグルマギク", lily_of_the_valley: "スズラン", wither_rose: "ウィザーローズ",
  sunflower: "ヒマワリ", lilac: "ライラック", rose_bush: "バラの低木", peony: "ボタン", pink_petals: "ピンクの花びら",
  torchflower: "トーチフラワー", torchflower_seeds: "トーチフラワーの種", pitcher_plant: "ウツボカズラ", pitcher_pod: "ウツボカズラのさや",
  brown_mushroom: "茶色のキノコ", red_mushroom: "赤色のキノコ", brown_mushroom_block: "茶色のキノコブロック",
  red_mushroom_block: "赤色のキノコブロック", mushroom_stem: "キノコの茎",
  crimson_fungus: "緋色のキノコ", warped_fungus: "歪んだキノコ", nether_wart: "ネザーウォート",
  nether_wart_block: "ネザーウォートブロック", warped_wart_block: "歪んだウォートブロック", shroomlight: "シュルームライト",
  // 鉱石・素材ドロップ
  nether_gold_ore: "ネザー金鉱石", rotten_flesh: "腐った肉", spider_eye: "クモの目", fermented_spider_eye: "発酵したクモの目",
  slime_ball: "スライムボール", magma_cream: "マグマクリーム", blaze_powder: "ブレイズパウダー", ghast_tear: "ガストの涙",
  phantom_membrane: "ファントムの皮膜", shulker_shell: "シュルカーの殻", nautilus_shell: "オウムガイの殻",
  heart_of_the_sea: "海洋の心", echo_shard: "残響の欠片", disc_fragment_5: "レコードの破片",
  nether_star: "ネザースター", dragon_egg: "ドラゴンの卵", dragon_breath: "ドラゴンの息",
  ender_eye: "エンダーアイ", eye_of_ender: "エンダーアイ", end_crystal: "エンドクリスタル",
  chorus_fruit: "コーラスフルーツ", popped_chorus_fruit: "焼いたコーラスフルーツ",
  turtle_scute: "カメのウロコ", scute: "ウロコ", armadillo_scute: "アルマジロのウロコ", wolf_armor: "オオカミの鎧",
  breeze_rod: "ブリーズロッド", wind_charge: "ウィンドチャージ", trial_key: "試練の鍵", ominous_trial_key: "不吉な試練の鍵",
  ominous_bottle: "不吉な瓶", bundle: "バンドル", goat_horn: "ヤギの角笛", experience_bottle: "エンチャントの瓶",
  firework_rocket: "花火ロケット", firework_star: "花火の星", tnt: "TNT",
  iron_nugget: "鉄塊", gold_nugget: "金塊", netherite_scrap: "ネザライトの欠片",
  amethyst_shard: "アメジストの欠片", amethyst_block: "アメジストブロック", budding_amethyst: "芽生えたアメジスト",
  small_amethyst_bud: "小さなアメジストの芽", medium_amethyst_bud: "中くらいのアメジストの芽",
  large_amethyst_bud: "大きなアメジストの芽", amethyst_cluster: "アメジストの塊", tinted_glass: "遮光ガラス",
  spyglass: "望遠鏡", brush: "ブラシ", name_tag: "名札", lead: "リード", saddle: "鞍",
  compass: "コンパス", recovery_compass: "リカバリーコンパス", clock: "時計",
  empty_map: "空っぽの地図", map: "地図", filled_map: "地図", paper: "紙", book: "本",
  writable_book: "本と羽ペン", written_book: "記入済みの本", bookshelf: "本棚", chiseled_bookshelf: "模様入りの本棚",
  lectern: "書見台", item_frame: "額縁", glow_item_frame: "輝く額縁", painting: "絵画", armor_stand: "防具立て",
  flower_pot: "植木鉢", brick: "レンガ", nether_brick: "ネザーレンガ", nether_bricks: "ネザーレンガブロック",
  red_nether_bricks: "赤いネザーレンガブロック", quartz_block: "クォーツブロック", smooth_quartz: "滑らかなクォーツ",
  chiseled_quartz_block: "模様入りのクォーツブロック", quartz_pillar: "クォーツの柱",
  bone_block: "骨ブロック", bone_meal: "骨粉", ink_sac: "イカスミ", glow_ink_sac: "輝くイカスミ",
  cocoa_beans: "カカオ豆", sugar: "砂糖", egg: "卵", turtle_egg: "カメの卵", sniffer_egg: "スニッファーの卵",
  honeycomb: "ハニカム", honeycomb_block: "ハニカムブロック", honey_bottle: "ハチミツ入りの瓶",
  bee_nest: "ミツバチの巣", beehive: "養蜂箱", candle: "ろうそく", lantern: "ランタン", soul_lantern: "ソウルのランタン",
  soul_torch: "ソウルの松明", end_rod: "エンドロッド", lightning_rod: "避雷針", chain: "鎖", iron_bars: "鉄格子",
  glass_pane: "ガラス板", ladder: "はしご", scaffolding: "足場", shulker_box: "シュルカーボックス",
  trial_spawner: "試練のスポナー", vault: "宝物庫", heavy_core: "ヘビーコア",
  // 食料
  beef: "生の牛肉", cooked_beef: "焼いた牛肉", porkchop: "生の豚肉", cooked_porkchop: "焼いた豚肉",
  chicken: "生の鶏肉", cooked_chicken: "焼いた鶏肉", mutton: "生の羊肉", cooked_mutton: "焼いた羊肉",
  rabbit: "生の兎肉", cooked_rabbit: "焼いた兎肉", cod: "タラ", cooked_cod: "焼いたタラ",
  salmon: "サケ", cooked_salmon: "焼いたサケ", tropical_fish: "熱帯魚", pufferfish: "フグ",
  cookie: "クッキー", cake: "ケーキ", pumpkin_pie: "パンプキンパイ", golden_carrot: "金のニンジン",
  golden_apple: "金のリンゴ", enchanted_golden_apple: "エンチャントされた金のリンゴ",
  melon_slice: "スイカの薄切り", melon: "スイカ", glistering_melon_slice: "きらめくスイカの薄切り",
  sweet_berries: "スイートベリー", glow_berries: "グローベリー", poisonous_potato: "青いジャガイモ",
  baked_potato: "ベイクドポテト", mushroom_stew: "キノコシチュー", beetroot_soup: "ビートルートスープ",
  rabbit_stew: "ウサギシチュー", suspicious_stew: "怪しいシチュー", bowl: "ボウル",
  milk_bucket: "牛乳", water_bucket: "水入りバケツ", lava_bucket: "溶岩入りバケツ", bucket: "バケツ",
  powder_snow_bucket: "粉雪入りバケツ", cod_bucket: "タラ入りバケツ", salmon_bucket: "サケ入りバケツ",
  tropical_fish_bucket: "熱帯魚入りバケツ", pufferfish_bucket: "フグ入りバケツ",
  axolotl_bucket: "ウーパールーパー入りバケツ", tadpole_bucket: "オタマジャクシ入りバケツ",
  wheat_seeds: "小麦の種", beetroot_seeds: "ビートルートの種", pumpkin_seeds: "カボチャの種", melon_seeds: "スイカの種",
  pumpkin: "カボチャ", carved_pumpkin: "くり抜かれたカボチャ", jack_o_lantern: "ジャック・オ・ランタン", hay_block: "干草の俵",
  // 道具・装備・設備
  shield: "盾", bow: "弓", crossbow: "クロスボウ", arrow: "矢", trident: "トライデント", mace: "メイス",
  turtle_helmet: "カメの甲羅", leather_helmet: "革の帽子", leather_chestplate: "革の上着", leather_leggings: "革のズボン", leather_boots: "革のブーツ",
  chainmail_helmet: "チェーンヘルメット", chainmail_chestplate: "チェーンのチェストプレート", chainmail_leggings: "チェーンのレギンス", chainmail_boots: "チェーンのブーツ",
  fishing_rod: "釣り竿", carrot_on_a_stick: "ニンジン付きの棒", warped_fungus_on_a_stick: "歪んだキノコ付きの棒",
  shears: "ハサミ", flint_and_steel: "火打石と打ち金", fire_charge: "ファイヤーチャージ",
  crafting_table: "作業台", furnace: "かまど", lit_furnace: "かまど", blast_furnace: "溶鉱炉", smoker: "燻製器",
  chest: "チェスト", trapped_chest: "トラップチェスト", ender_chest: "エンダーチェスト", barrel: "樽",
  anvil: "金床", chipped_anvil: "欠けた金床", damaged_anvil: "壊れかけの金床", enchanting_table: "エンチャントテーブル",
  brewing_stand: "醸造台", cauldron: "大釜", composter: "コンポスター", grindstone: "砥石",
  smithing_table: "鍛冶台", stonecutter: "石切台", cartography_table: "製図台", fletching_table: "矢細工台", loom: "機織り機",
  beacon: "ビーコン", conduit: "コンジット", bell: "ベル", jukebox: "ジュークボックス", note_block: "音符ブロック",
  dispenser: "ディスペンサー", dropper: "ドロッパー", hopper: "ホッパー", piston: "ピストン", sticky_piston: "粘着ピストン",
  observer: "オブザーバー", daylight_detector: "日照センサー", lever: "レバー", redstone_torch: "レッドストーントーチ",
  redstone_lamp: "レッドストーンランプ", repeater: "レッドストーンリピーター", comparator: "レッドストーンコンパレーター",
  tripwire_hook: "トリップワイヤーフック", target: "ターゲット",
  minecart: "マインカート", chest_minecart: "チェスト付きマインカート", hopper_minecart: "ホッパー付きマインカート", tnt_minecart: "TNT付きマインカート",
  rail: "レール", powered_rail: "パワードレール", detector_rail: "ディテクターレール", activator_rail: "アクティベーターレール",
  potion: "ポーション", splash_potion: "スプラッシュポーション", lingering_potion: "残留ポーション", glass_bottle: "ガラス瓶",
  // HUNT-VILLAGER-01: 現行IDの村人も表示名は「村人」(辞書の正は villager)
  villager_v2: "村人",
};
for (const [k, v] of Object.entries(EXTRA)) MAP.set(k, v);

const MINERAL = { coal: "石炭", iron: "鉄", gold: "金", diamond: "ダイヤモンド", emerald: "エメラルド", lapis: "ラピスラズリ", redstone: "レッドストーン", copper: "銅", quartz: "クォーツ", netherite: "ネザライト" };
const WOOD = { oak: "オーク", spruce: "トウヒ", birch: "シラカバ", jungle: "ジャングル", acacia: "アカシア", dark_oak: "ダークオーク", mangrove: "マングローブ", cherry: "サクラ", pale_oak: "ペールオーク", crimson: "緋色", warped: "歪んだ", bamboo: "竹" };
const COLOR = { white: "白", orange: "オレンジ", magenta: "赤紫", light_blue: "空色", yellow: "黄色", lime: "黄緑", pink: "桃色", gray: "灰色", light_gray: "薄灰色", cyan: "青緑", purple: "紫", blue: "青", brown: "茶色", green: "緑", red: "赤", black: "黒" };
const TOOLMAT = { wooden: "木", stone: "石", iron: "鉄", golden: "金", diamond: "ダイヤモンド", netherite: "ネザライト", leather: "革", chainmail: "チェーン" };
const TOOLKIND = { sword: "剣", pickaxe: "ツルハシ", axe: "斧", shovel: "シャベル", hoe: "クワ", helmet: "ヘルメット", chestplate: "チェストプレート", leggings: "レギンス", boots: "ブーツ" };

function composeWood(tail) {
  const m = tail.match(/^(.+)_(log|wood|stem|hyphae|planks|leaves|sapling|sign|hanging_sign|door|trapdoor|fence|fence_gate|stairs|slab|button|pressure_plate)$/);
  if (!m || !WOOD[m[1]]) return null;
  const suf = { log: "の原木", wood: "の木", stem: "の幹", hyphae: "の菌糸", planks: "の板材", leaves: "の葉", sapling: "の苗木", sign: "の看板", hanging_sign: "の吊り看板", door: "のドア", trapdoor: "のトラップドア", fence: "のフェンス", fence_gate: "のフェンスゲート", stairs: "の階段", slab: "のハーフブロック", button: "のボタン", pressure_plate: "の感圧板" }[m[2]];
  return `${WOOD[m[1]]}${suf}`;
}

function compose(tail) {
  let m;
  if ((m = tail.match(/^deepslate_(.+)_ore$/)) && MINERAL[m[1]]) return `深層${MINERAL[m[1]]}鉱石`;
  if ((m = tail.match(/^nether_(.+)_ore$/)) && MINERAL[m[1]]) return `ネザー${MINERAL[m[1]]}鉱石`;
  if ((m = tail.match(/^(.+)_ore$/)) && MINERAL[m[1]]) return `${MINERAL[m[1]]}鉱石`;
  if ((m = tail.match(/^(.+)_spawn_egg$/))) { const e = MAP.get(m[1]); if (e) return `${e}のスポーンエッグ`; }
  if (tail.startsWith("music_disc_")) return "レコード";
  if ((m = tail.match(/^stripped_(.+)$/))) { const inner = composeWood(m[1]) || MAP.get(m[1]); if (inner) return `樹皮を剥いだ${inner}`; }
  const wood = composeWood(tail); if (wood) return wood;
  if ((m = tail.match(/^(.+)_(wool|carpet|concrete|concrete_powder|terracotta|glazed_terracotta|stained_glass|stained_glass_pane|bed|candle|banner|shulker_box)$/)) && COLOR[m[1]]) {
    const suf = { wool: "羊毛", carpet: "カーペット", concrete: "コンクリート", concrete_powder: "コンクリートパウダー", terracotta: "テラコッタ", glazed_terracotta: "彩釉テラコッタ", stained_glass: "色付きガラス", stained_glass_pane: "色付きガラス板", bed: "ベッド", candle: "ろうそく", banner: "旗", shulker_box: "シュルカーボックス" }[m[2]];
    return `${COLOR[m[1]]}の${suf}`;
  }
  if ((m = tail.match(/^(.+)_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots)$/)) && TOOLMAT[m[1]]) return `${TOOLMAT[m[1]]}の${TOOLKIND[m[2]]}`;
  if ((m = tail.match(/^(.+)_chest_boat$/)) && WOOD[m[1]]) return `チェスト付き${WOOD[m[1]]}のボート`;
  if ((m = tail.match(/^(.+)_boat$/)) && WOOD[m[1]]) return `${WOOD[m[1]]}のボート`;
  if ((m = tail.match(/^(.+)_raft$/)) && WOOD[m[1]]) return `${WOOD[m[1]]}のイカダ`;
  if ((m = tail.match(/^(.+)_horse_armor$/)) && TOOLMAT[m[1]]) return `${TOOLMAT[m[1]]}の馬鎧`;
  return null;
}

const GROUP_JP = { logs: "原木", planks: "板材", cobble: "丸石", ores: "鉱石", wool: "羊毛" };

// typeId → 日本語表示名。解決できない場合も英語は返さず汎用語「素材」を返す。
export function nameOfItem(typeId) {
  if (!typeId) return "素材";
  const raw = String(typeId);
  if (raw.startsWith("group:")) return GROUP_JP[raw.slice(6)] || "素材";
  const tail = raw.split(":").pop().toLowerCase();
  return MAP.get(tail) || compose(tail) || "素材";
}

export default nameOfItem;
