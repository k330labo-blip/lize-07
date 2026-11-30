// warehouse_auto.js — WH-AUTO-01 (v0.5.313): 「チェスト整理して」で拠点の箱を自動で見つけ、何をどの箱へ入れるかも自動で決める純粋核。
// 純粋モジュール: @minecraft/server を import しない。例外を投げない。入力を変更しない。
//
// 入力 boxes: [{ key, capacity, slots: [{ typeId, amount } | null], locked?: boolean }]
//   locked は「手動で登録・除外された箱」(自動割り当てで上書きしない)。
// 出力: { assign: { [key]: category }, needSlots: { [category]: n }, chestsNeeded, shortage, categories: [...] }
//   - 各カテゴリに少なくとも1箱。必要スロットが箱1つに入りきらなければ箱を足す。
//   - 既にそのカテゴリの品が多く入っている箱を優先して割り当てる (移動を減らす)。
//   - 余った箱は一番かさばるカテゴリへ足す (あふれ用)。
//   - 箱が足りない分は shortage (作るべきチェストの数, 27 スロット換算) で返す。
import { categoryOfItem } from "./warehouse_categories.js";

// 表に無い品目の推定 (接尾辞・語幹)。どれにも当たらなければ misc (雑貨) に入れ、行き先不明で残さない。
const GUESS = [
  [/(_ore|raw_|_ingot|_nugget|^minecraft:(coal|charcoal|diamond|emerald|redstone|lapis_lazuli|quartz|amethyst_shard|netherite_scrap)$|_block$(?<=(iron|gold|copper|diamond|emerald|lapis|redstone|coal|netherite)_block))/, "ore"],
  [/(_log|_wood|_planks|_stem|_hyphae|stick$|_sapling)$/, "wood"],
  [/(cooked_|bread|apple|carrot|potato|beetroot|melon_slice|_stew|_soup|cookie|pie|steak|beef|porkchop|mutton|chicken|rabbit|cod|salmon|kelp|berries|honey_bottle)/, "food"],
  [/(stone|cobble|deepslate|granite|diorite|andesite|tuff|dirt|sand|gravel|clay|brick|terracotta|concrete|glass|_slab|_stairs|_wall|netherrack|basalt|blackstone|obsidian|calcite|mud|moss_block|snow_block|ice)/, "block"],
];
export const AUTO_CATEGORY_ORDER = ["ore", "wood", "food", "block", "misc"];
export function autoCategoryOf(typeId) {
  try {
    const t = String(typeId || "");
    if (!t) return "misc";
    const known = categoryOfItem(t);
    if (known) return known;
    for (const [re, c] of GUESS) if (re.test(t)) return c;
    return "misc";
  } catch { return "misc"; }
}
const STACK1 = /(_pickaxe|_axe|_sword|_shovel|_hoe|_helmet|_chestplate|_leggings|_boots|bow|shield|fishing_rod|shears|flint_and_steel|trident|elytra|saddle|potion|bucket|_stew|_soup|cake)$/;
const STACK16 = /(ender_pearl|egg|snowball|_sign|honey_bottle|banner)$/;
function stackOf(t) { return STACK1.test(t) ? 1 : STACK16.test(t) ? 16 : 64; }

export function planAutoWarehouse(boxes) {
  try {
    const list = (Array.isArray(boxes) ? boxes : []).filter((b) => b && typeof b.key === "string");
    const free = list.filter((b) => !b.locked);
    // カテゴリ別の総量 → 必要スロット
    const totals = {}; // category -> { typeId -> amount }
    const boxCat = {}; // key -> { category -> slots }
    for (const b of list) {
      boxCat[b.key] = {};
      for (const s of b.slots || []) {
        if (!s || !s.typeId || !(s.amount > 0)) continue;
        const c = autoCategoryOf(s.typeId);
        (totals[c] || (totals[c] = {}))[s.typeId] = (totals[c][s.typeId] || 0) + s.amount;
        boxCat[b.key][c] = (boxCat[b.key][c] || 0) + 1;
      }
    }
    const needSlots = {};
    for (const c of Object.keys(totals)) { let n = 0; for (const [t, a] of Object.entries(totals[c])) n += Math.ceil(a / stackOf(t)); needSlots[c] = n; }
    const cats = AUTO_CATEGORY_ORDER.filter((c) => needSlots[c] > 0).sort((a, b) => needSlots[b] - needSlots[a] || AUTO_CATEGORY_ORDER.indexOf(a) - AUTO_CATEGORY_ORDER.indexOf(b));
    const assign = {}; const remaining = new Set(free.map((b) => b.key)); const capOf = (k) => (free.find((b) => b.key === k)?.capacity || 27);
    const have = {}; for (const c of cats) have[c] = 0;
    // 1周目: 各カテゴリに1箱 (そのカテゴリの品が一番多い箱を優先)
    for (const c of cats) {
      let best = null; for (const k of remaining) { const sc = (boxCat[k]?.[c] || 0); if (!best || sc > best.sc || (sc === best.sc && capOf(k) > capOf(best.k))) best = { k, sc }; }
      if (!best) break;
      assign[best.k] = c; have[c] += capOf(best.k); remaining.delete(best.k);
    }
    // 2周目以降: 足りないカテゴリへ箱を足す
    let changed = true;
    while (remaining.size && changed) {
      changed = false;
      const lack = cats.filter((c) => have[c] < needSlots[c]).sort((a, b) => (needSlots[b] - have[b]) - (needSlots[a] - have[a]));
      if (!lack.length) break;
      const c = lack[0]; let best = null; for (const k of remaining) { const sc = (boxCat[k]?.[c] || 0); if (!best || sc > best.sc) best = { k, sc }; }
      assign[best.k] = c; have[c] += capOf(best.k); remaining.delete(best.k); changed = true;
    }
    // 余りの箱: 一番かさばるカテゴリのあふれ用へ
    for (const k of remaining) { const c = cats[0] || "misc"; assign[k] = c; have[c] = (have[c] || 0) + capOf(k); }
    // 足りない箱の数 (27 スロット換算)
    let lackSlots = 0, lackCats = 0;
    for (const c of cats) { if (!have[c]) lackCats++; lackSlots += Math.max(0, needSlots[c] - (have[c] || 0)); }
    const shortage = Math.max(lackCats, Math.ceil(lackSlots / 27));
    return { assign, needSlots, categories: cats, chestsNeeded: free.length + shortage, shortage };
  } catch { return { assign: {}, needSlots: {}, categories: [], chestsNeeded: 0, shortage: 0 }; }
}

// 大きいチェスト (隣り合う2つのチェスト) は1つの箱として数える。cells: [{ key, x, y, z, typeId, size }]
// size が 54 のチェストで水平に隣接する相方があれば、キーの小さい方だけを残し pairKey を付ける。
export function dedupeLargeChests(cells) {
  try {
    const list = (Array.isArray(cells) ? cells : []).filter((c) => c && typeof c.key === "string");
    const out = []; const dropped = new Set();
    for (const c of list) {
      if (dropped.has(c.key)) continue;
      if (c.size === 54 && /chest$/.test(String(c.typeId || ""))) {
        const mate = list.find((o) => o !== c && !dropped.has(o.key) && o.typeId === c.typeId && o.size === 54 && o.y === c.y && Math.abs(o.x - c.x) + Math.abs(o.z - c.z) === 1);
        if (mate) { const [keep, drop] = c.key < mate.key ? [c, mate] : [mate, c]; dropped.add(drop.key); dropped.add(keep.key); out.push({ ...keep, pairKey: drop.key }); continue; }
      }
      out.push(c);
    }
    return out;
  } catch { return []; }
}
