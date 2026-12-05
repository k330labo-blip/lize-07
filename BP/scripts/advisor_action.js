// advisor_action.js — ローカル相談の「確認待ちの行動案」を実際の行動として実行するための純粋部分 (v0.5.323)。
// 実行の流れ (main.js の tickAdvisorAction):
//   1. 所有者の明示確認: 「提案実行: <番号>」(または「提案実行」で直前の案)。案は所有者・リゼ・次元・60 秒の期限に紐づく。
//   2. 最新の観測で安全を確かめる: 見えている敵・溶岩・体力。危険があれば始めない / 途中でも止める。
//   3. 既存タスクとの調停: 指示・長期タスク・建築・持続採掘の途中なら始めない (理由を言う)。「やめて」で止まる。
//   4. 移動は身体 (SimulatedPlayer) の地表移動。r.target を決めるだけで、歩くのは既存の移動ループ。
// ここには観測値から文を組み立てる関数と、巡回の点など副作用のない部分だけを置く。

export const ADVISOR_RUN = Object.freeze({ MAX_MS: 90000, POINT_MS: 12000, ARRIVE: 2.5, PATROL_R: 6, LEAD_WAIT: 12, SEARCH_R: 6 });

export function patrolPoints(center, radius = ADVISOR_RUN.PATROL_R) {
  return [[0, -1, "北"], [1, 0, "東"], [0, 1, "南"], [-1, 0, "西"]].map(([dx, dz, name]) => ({ x: center.x + dx * radius, y: center.y, z: center.z + dz * radius, name }));
}

// 巡回中に見たもの (見えた敵だけ。壁越しは入れない) を文にする
export function summarizeSurroundings(obs, names = (id) => null) {
  const seen = Object.entries(obs.hostiles || {});
  const parts = [];
  if (seen.length) parts.push(`見えた敵は、${seen.map(([id, v]) => `${names(id) || id.replace(/^minecraft:/, "")}（${[...v.sides].join("・")}側）`).join("、")}です。`);
  else parts.push("見える範囲に敵はいませんでした。");
  if (obs.lava) parts.push(`溶岩が${[...obs.lavaSides].join("・") || "近く"}にあります。近づかないでください。`);
  if (obs.points < obs.planned) parts.push(`${obs.planned}か所のうち${obs.points}か所まで回りました${obs.lavaSkipped && obs.lavaSkipped.size ? `（${[...obs.lavaSkipped].join("・")}側は溶岩があるので近づいていません）` : ""}。`);
  parts.push("明るさは私には測れないので、暗い所は目で確かめてください。");
  return parts.join(" ");
}

// かまど系: スロット 0=材料, 1=燃料, 2=出力
export function diagnoseFurnace(kind, slots) {
  const [input, fuel, out] = slots;
  const label = kind.includes("blast") ? "溶鉱炉" : kind.includes("smoker") ? "燻製器" : "かまど";
  if (out && out.amount >= (out.maxAmount || 64)) return `${label}の出力が満杯です（${out.name || out.typeId} ${out.amount}個）。取り出すか、受け側の空きを作ってください。`;
  if (!input) return `${label}に焼く物が入っていません。`;
  if (!fuel) return `${label}の燃料が空です（材料は ${input.name || input.typeId} ${input.amount}個）。`;
  return `${label}には材料と燃料が入っていて、出力にも空きがあります。止まって見えるなら、その材料が${label}で焼けない物かもしれません。`;
}
export function diagnoseHopper(slots) {
  const filled = slots.filter(Boolean);
  if (!filled.length) return "ホッパーは空です。上から物が入ってきていません。";
  if (slots.every((s) => s && s.amount >= (s.maxAmount || 64))) return "ホッパーの5枠がすべて満杯です。受け側が詰まっているか、信号で止まっている可能性があります。";
  return `ホッパーには物が入っています（${filled.length}枠）。流れないなら、向きと、レッドストーン信号で止まっていないかを見てください。`;
}

export function inventorySummary(me, owner) {
  const parts = [];
  if (me) parts.push(me.free ? `私の持ち物は空き${me.free}枠です。` : "私の持ち物は満杯です。");
  if (owner) parts.push(owner.free ? `あなたの持ち物は空き${owner.free}枠です。` : "あなたの持ち物は満杯です。");
  const worn = [...(owner?.worn || []), ...(me?.worn || [])];
  if (worn.length) parts.push(`壊れかけの道具: ${worn.map((w) => `${w.name}（残り${w.pct}%）`).join("、")}。`);
  if (me && !me.free && me.home) parts.push("拠点のチェストへ預けに行くなら「拠点に戻って」と言ってください。");
  return parts.join(" ");
}

// 案の実行前の安全判断 (最新の観測)
export function advisorSafety(ctx) {
  const d = ctx?.danger || {};
  if ((d.visualCount || 0) > 0) return "敵が見えているので";
  if (d.lavaNear || d.ownerLavaNear) return "近くに溶岩があるので";
  if (Number.isFinite(ctx?.self?.hpPct) && ctx.self.hpPct < 0.35) return "私の体力が少ないので";
  return null;
}

// ---- 対象を変える行動 (記号決定 2026-12-05) の純粋部分 ----
// 実行そのものは main.js の tickAdvisorAction が既存経路 (placeTorch / moveItems / breakForPath) で行う。
// ここには対象の選定候補と報告文の組み立てだけを置く (副作用なし)。

export function furnaceLabel(kind) {
  return kind.includes("blast") ? "溶鉱炉" : kind.includes("smoker") ? "燻製器" : "かまど";
}

// かまどへ入れる燃料の優先順 (手持ちの数 counts から最初に見つかった物)。
// 燃料として惜しくない物を先にし、原木は材料として温存するため入れない。
export const ADVISOR_FUELS = ["minecraft:coal", "minecraft:charcoal", "minecraft:coal_block", "minecraft:dried_kelp_block"];
export function pickAdvisorFuel(counts) {
  if (!counts) return null;
  for (const id of ADVISOR_FUELS) if ((counts[id] || 0) > 0) return id;
  return Object.keys(counts).find((id) => id.endsWith("_planks") && counts[id] > 0) || null;
}

// かまどの手入れ (tend_furnace) の結果を文にする。moved は実際に動いた個数 (0 は「しなかった」)。
export function tendFurnaceReport(kind, { collected, fuelName, fuelMoved, hadInput }) {
  const label = furnaceLabel(kind);
  const parts = [];
  if (collected) parts.push(`焼き上がりの${collected.name}を${collected.n}個取り出しました`);
  if (fuelMoved > 0 && fuelName) parts.push(`燃料に${fuelName}を${fuelMoved}個入れました`);
  if (!parts.length) {
    if (!hadInput) return `${label}には焼く物が入っていないので、手入れはしませんでした。`;
    return `${label}は、燃料入れも取り出しも必要ありませんでした。`;
  }
  return `${label}: ${parts.join("。")}。`;
}

// 道を塞ぐ物の候補セル: 主人の足元セルの4近傍 (足の高さ→頭の高さの順)。
// 実際に壊してよいかは main.js 側の canBreakForPath / breakForPath のゲートが決める (ここは候補の列挙だけ)。
export function pathBlockCandidates(center) {
  const cells = [];
  for (const dy of [0, 1]) for (const [dx, dz] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) cells.push({ x: center.x + dx, y: center.y + dy, z: center.z + dz });
  return cells;
}

// v0.5.325 (323 ベンチ備考: 溶岩リングで溶岩が報告に出ない): 溶岩を「主人から見てどの方角か」で表す。
//   旧形は身体の足元近く (lavaNear) にある時だけ記録していたため、巡回点が溶岩の向こうで届かないと一度も記録されなかった。
export function compassOf(from, to) {
  const dx = to.x - from.x, dz = to.z - from.z;
  if (Math.abs(dx) < 0.5 && Math.abs(dz) < 0.5) return null;
  return Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? "東" : "西") : (dz > 0 ? "南" : "北");
}
