// care_math.js — CARE-01 (v0.5.315): 主人の世話と拠点の手入れ (気が利く機能 第2弾) の判断核。純粋モジュール。
// 1 回の判断で実行する行動を最大 1 つ返す。実行 (持ち物の受け渡し・かまど・預け入れ) は main 側。
//
// 入力 s:
//   enabled, danger, now, cool: { [act]: 次に行ってよい時刻 }
//   ownerNear (受け渡しできる距離か), ownerDim, ownerY
//   owner: { free (空きスロット数), counts: {typeId: n}, tools: [{ typeId, frac (残り耐久 0..1), slot, where: "inv"|"Mainhand"|"Head"... }], equip: { Head, Chest, Legs, Feet, Offhand: typeId|null }, heldTypeId }
//   me: { free, counts }
//   home: { near (拠点の近くにいるか), furnaces: [{ key, needFuel, hasInput, hasOutput }] }
export const CARE_COOL_MS = {
  hold_junk: 120000, warn_tool: 300000, give_spare_tool: 120000, share_food: 600000, give_arrows: 300000, give_torches: 300000,
  give_armor: 300000, furnace_fuel: 60000, furnace_collect: 60000, deposit_home: 120000,
};
// 主人の持ち物で「預かってよい」物 (かさばる・すぐ要らない)。貴重品・道具・食料は預からない。
export const JUNK_RE = /^minecraft:(cobblestone|cobbled_deepslate|dirt|coarse_dirt|gravel|sand|red_sand|netherrack|andesite|diorite|granite|tuff|deepslate|stone|rotten_flesh|wheat_seeds|beetroot_seeds|pumpkin_seeds|melon_seeds|poisonous_potato|spider_eye|bone|string|flint|dripstone_block|pointed_dripstone|calcite|blackstone|basalt|soul_sand|soul_soil|end_stone|clay_ball|snowball|kelp|seagrass|stick)$/;
export const FOOD_OK_RE = /(cooked_|bread|baked_potato|golden_carrot|apple$|pumpkin_pie|cookie|melon_slice|carrot$|_stew|_soup|sweet_berries)/;
const ARMOR_SLOT = { Head: /_helmet$/, Chest: /_chestplate$/, Legs: /_leggings$/, Feet: /_boots$/ };
const TIER = { leather: 1, chainmail: 2, golden: 2, iron: 3, diamond: 4, netherite: 5, turtle: 2 };
const tierOf = (id) => TIER[String(id || "").replace(/^minecraft:/, "").split("_")[0]] || 0;
export const TOOL_WARN_FRAC = 0.1;

export function decideCare(s) {
  try {
    if (!s || !s.enabled || s.danger) return null;
    const now = Number(s.now) || 0; const cool = s.cool || {}; const ok = (a) => !(cool[a] > now);
    const o = s.owner || null, me = s.me || { counts: {}, free: 0 }, mc = me.counts || {};
    if (o && s.ownerNear) {
      const oc = o.counts || {};
      // 1) 主人の道具が壊れそう: 同じ種類の予備を持っていれば渡す、無ければ伝える
      const worn = (o.tools || []).filter((t) => t && typeof t.frac === "number" && t.frac <= TOOL_WARN_FRAC).sort((a, b) => a.frac - b.frac)[0];
      if (worn) {
        const kind = (/_(pickaxe|axe|shovel|sword|hoe|helmet|chestplate|leggings|boots)$/.exec(worn.typeId) || [])[1] || null;
        const spare = kind ? Object.keys(mc).filter((id) => id.endsWith("_" + kind) && mc[id] > 0 && tierOf(id) >= tierOf(worn.typeId)).sort((a, b) => tierOf(b) - tierOf(a))[0] : null;
        if (spare && ok("give_spare_tool")) return { act: "give_spare_tool", item: spare, worn: worn.typeId, say: "そろそろ壊れそうです。予備を渡しますね" };
        if (ok("warn_tool") && (s.warned || {})[worn.typeId + "@" + worn.where] !== true) return { act: "warn_tool", worn: worn.typeId, where: worn.where, frac: worn.frac, say: "が壊れそうです。残りわずかです" };
      }
      // 2) 主人の持ち物がほぼいっぱい: かさばる物を預かる
      if ((o.free ?? 99) <= 2 && (me.free || 0) >= 3 && ok("hold_junk")) {
        const junk = Object.keys(oc).filter((id) => JUNK_RE.test(id) && oc[id] > 0).sort((a, b) => oc[b] - oc[a]);
        if (junk.length) return { act: "hold_junk", items: junk.slice(0, Math.min(6, me.free - 1)), say: "持ち物がいっぱいです。かさばる物は私が預かります" };
      }
      // 3) 防具の空き部位に、手持ちの防具 (自分が着ていない物) を渡す
      if (ok("give_armor")) {
        for (const [slot, re] of Object.entries(ARMOR_SLOT)) {
          if ((o.equip || {})[slot]) continue;
          const cand = Object.keys(mc).filter((id) => re.test(id) && mc[id] > 0).sort((a, b) => tierOf(b) - tierOf(a))[0];
          if (cand) return { act: "give_armor", item: cand, slot, say: "防具が空いています。これを着てください" };
        }
      }
      // 4) 主人が弓を持っていて矢が無い
      if (Object.keys(oc).some((id) => /:(bow|crossbow)$/.test(id)) && !(oc["minecraft:arrow"] > 0) && (mc["minecraft:arrow"] || 0) > 0 && ok("give_arrows"))
        return { act: "give_arrows", item: "minecraft:arrow", n: Math.min(32, mc["minecraft:arrow"]), say: "矢が切れています。どうぞ" };
      // 5) 主人が地下にいて、たいまつを持っていない
      if (s.ownerDim === "minecraft:overworld" && typeof s.ownerY === "number" && s.ownerY < 45 && !(oc["minecraft:torch"] > 0) && (mc["minecraft:torch"] || 0) >= 4 && ok("give_torches"))
        return { act: "give_torches", item: "minecraft:torch", n: Math.min(16, Math.floor(mc["minecraft:torch"] / 2)), say: "暗いところです。たいまつを渡しておきます" };
      // 6) 主人が食べ物を1つも持っていない
      const ownerFood = Object.keys(oc).some((id) => FOOD_OK_RE.test(id) && oc[id] > 0);
      const myFood = Object.keys(mc).filter((id) => FOOD_OK_RE.test(id) && mc[id] > 0).sort((a, b) => (/cooked_|bread|golden/.test(b) ? 1 : 0) - (/cooked_|bread|golden/.test(a) ? 1 : 0));
      if (!ownerFood && myFood.length && ok("share_food")) return { act: "share_food", item: myFood[0], n: Math.min(8, Math.ceil(mc[myFood[0]] / 2)), say: "食べ物を持っていないようなので、半分渡しておきます" };
    }
    const h = s.home || {};
    if (h.near) {
      // 7) 拠点のかまど: 焼いている物があるのに燃料が無ければ足す / 焼き上がりを回収
      const fuel = Object.keys(mc).filter((id) => /:(coal|charcoal|coal_block)$|_planks$|_log$/.test(id) && mc[id] > 0).sort((a, b) => (/coal/.test(b) ? 1 : 0) - (/coal/.test(a) ? 1 : 0))[0];
      const needF = (h.furnaces || []).find((f) => f && f.needFuel && f.hasInput);
      if (needF && fuel && ok("furnace_fuel")) return { act: "furnace_fuel", key: needF.key, item: fuel, say: "かまどの燃料を足しておきます" };
      const outF = (h.furnaces || []).find((f) => f && f.hasOutput);
      if (outF && (me.free || 0) >= 2 && ok("furnace_collect")) return { act: "furnace_collect", key: outF.key, say: "焼き上がった物を回収しておきます" };
      // 8) 自分の持ち物がいっぱいに近い: 拠点の箱へ預ける (道具・防具・食料・たいまつは手元に残す)
      if ((me.free ?? 99) <= 4 && ok("deposit_home")) return { act: "deposit_home", say: "持ち物を拠点の箱にしまっておきます" };
    }
    return null;
  } catch { return null; }
}
// 預けるときに手元へ残す物
export function keepOnDeposit(typeId) { return /(_pickaxe|_axe|_shovel|_sword|_hoe|_helmet|_chestplate|_leggings|_boots|bow|crossbow|shield|arrow|torch|bucket|shears|flint_and_steel)$/.test(String(typeId || "")) || FOOD_OK_RE.test(String(typeId || "")); }
// 収穫後の植え直し: 作物ブロック → 種
export const REPLANT_SEED = { "minecraft:wheat": "minecraft:wheat_seeds", "minecraft:carrots": "minecraft:carrot", "minecraft:potatoes": "minecraft:potato", "minecraft:beetroot": "minecraft:beetroot_seeds" };
