// initiative_math.js — INITIATIVE-01 (v0.5.314): 「気が利く」自発行動の判断核 (純粋)。
// 指示が無い間 (追従・おまかせ) に、主人の手間を先回りして減らす行動を 1 つだけ選ぶ。実行は main 側。
// 純粋モジュール: @minecraft/server を import しない。例外を投げない。
//
// 入力 s:
//   mode: "follow"|"free"|"work"|"stay"|..., enabled: bool, busy: bool (指示・長期タスク・持続採掘・建築・保留の何かが動いている)
//   idleMs: 最後の指示が終わってからの時間, ownerPresent, ownerDist, danger: bool (敵が近い/ボス), night: bool
//   ownerHpPct (0..1|null), inv: { food, logs, cobble, torches, coal, sticks, planks, hasPickaxe, hasAxe, hasSword, free (空きスロット) }
//   seen: { animals: n (16 以内で見えている家畜), trees: n (16 以内で見えている木), crops: n (実った作物) }
//   cool: { [act]: 次に行ってよい時刻 }, now
// 出力: { act, reason, say, ... } または null
export const INIT_IDLE_MS = 20000;
export const INIT_COOL_MS = { feed_owner: 120000, gather_food: 300000, gather_logs: 300000, gather_cobble: 420000, craft_torches: 300000, craft_pickaxe: 600000, harvest_crops: 300000 };
export const INIT_FOLLOW_RANGE = 20;
export const INIT_TARGETS = { food: 6, logs: 8, cobble: 16, torches: 8 };

export function decideInitiative(s) {
  try {
    if (!s || !s.enabled || s.busy || s.danger || !s.ownerPresent) return null;
    if (s.mode !== "follow" && s.mode !== "free" && s.mode !== "work") return null; // 待機 (stay) 中は動かない
    const now = Number(s.now) || 0; const cool = s.cool || {}; const ok = (a) => !(cool[a] > now);
    const inv = s.inv || {}; const seen = s.seen || {};
    const free = s.mode === "free" || s.mode === "work";
    // 1) 主人の体力が低く、食べ物を持っていれば渡す (何をしていても最優先。idle 不要)
    if (typeof s.ownerHpPct === "number" && s.ownerHpPct < 0.4 && (inv.food || 0) > 0 && ok("feed_owner") && (s.ownerDist ?? 99) <= 8)
      return { act: "feed_owner", reason: "owner_low_hp", say: "体力が減っています。食べ物をどうぞ" };
    if ((s.idleMs || 0) < INIT_IDLE_MS) return null;
    if (!free && (s.ownerDist ?? 99) > INIT_FOLLOW_RANGE) return null; // 追従中は主人から離れすぎない
    if ((inv.free ?? 99) <= 1) return null; // 持ち物がいっぱい
    // 2) 実った作物があれば収穫 (近いので追従中でも可)
    if ((seen.crops || 0) > 0 && ok("harvest_crops")) return { act: "harvest_crops", reason: "crops_ready", say: "作物が実っています。収穫しておきますね" };
    // 3) 食料が少なく、近くに家畜が見えていれば少し狩る
    if ((inv.food || 0) < INIT_TARGETS.food && (seen.animals || 0) > 0 && ok("gather_food")) return { act: "gather_food", reason: "food_low", amount: 2, say: "食料が少ないので、少し確保してきます" };
    // 4) 道具: ツルハシが無く、作れる材料があれば作る
    if (!inv.hasPickaxe && ok("craft_pickaxe") && ((inv.cobble || 0) >= 3 || (inv.planks || 0) >= 3 || (inv.logs || 0) >= 1)) return { act: "craft_pickaxe", reason: "no_pickaxe", say: "ツルハシが無いので、作っておきます" };
    // 5) たいまつ: 夜が近い/夜で、石炭と棒 (板材) があれば作る
    if ((inv.torches || 0) < INIT_TARGETS.torches && (inv.coal || 0) > 0 && ((inv.sticks || 0) > 0 || (inv.planks || 0) >= 2) && ok("craft_torches")) return { act: "craft_torches", reason: "torches_low", say: "たいまつを作り足しておきます" };
    // 6) 原木: 少なく、近くに木が見えていれば
    if ((inv.logs || 0) + Math.floor((inv.planks || 0) / 4) < INIT_TARGETS.logs && (seen.trees || 0) > 0 && ok("gather_logs")) return { act: "gather_logs", reason: "logs_low", amount: 8, say: "木材が少ないので、近くの木を切っておきます" };
    // 7) 丸石: おまかせ中だけ (掘りに行くと主人から離れるため)
    if (free && (inv.cobble || 0) < INIT_TARGETS.cobble && ok("gather_cobble")) return { act: "gather_cobble", reason: "cobble_low", amount: 16, say: "丸石を少し確保しておきます" };
    return null;
  } catch { return null; }
}

// 加勢: 主人が攻撃した相手 / 主人を攻撃した相手を一緒に狙うか。ペット・村人・プレイヤー・ゴーレムには加勢しない。
const NO_ASSIST = /(player|villager|wandering_trader|iron_golem|snow_golem|wolf|cat|parrot|horse|donkey|mule|llama|allay|axolotl|fox|ocelot|camel|sniffer|armadillo)/;
export const ASSIST_TTL_MS = 10000, ASSIST_RANGE = 16;
export function shouldAssist(a) {
  try {
    if (!a || !a.enabled || !a.target) return false;
    if (NO_ASSIST.test(String(a.target.typeId || ""))) return false;
    if ((a.now - (a.at || 0)) > ASSIST_TTL_MS) return false;
    if (a.dist > ASSIST_RANGE || !a.visible) return false;
    if (a.busy && a.hostilesPolicy === "avoid") return false; // 指示中で「敵は避ける」なら加勢しない
    return true;
  } catch { return false; }
}

// 自発行動の可否を切り替える言い回し
export function initiativeToggle(text) {
  const t = String(text || "");
  if (/(勝手に|自分から|自発的に|余計な(こと|事)).{0,8}(動かないで|しないで|やめて|しなくていい)|気を(利|き)かせなくていい/.test(t)) return "off";
  if (/(自由に|自発的に|勝手に|自分の判断で).{0,8}(動いて|やって|していい|動いていい|いいよ)|気を(利|き)かせて/.test(t)) return "on";
  return null;
}
