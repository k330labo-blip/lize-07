// survey_math.js — SURFACE-SURVEY-01 (v0.5.385): 地上散策による洞窟発見の純粋核。
//
// 設計: brain_parts/solutions/surface-cave-search/DESIGN.md §2 (モード・散策・地域の使い切り) / §3.4 (候補の優先順位)。
// Minecraft API には依存しない。数値は全て設計値で、段階5相当の校正対象 (実測値ではない)。

export const SURVEY = Object.freeze({
  SPACING: 12,               // 経由点の間隔 (J-S1)
  TILE: 8,                   // 被覆タイルの一辺 (J-S1)
  REGION_TILES: 64,          // 調査地域の半径 (タイル)。被覆完了の定義であり探索の上限ではない (J-S2)
  COVER_COLS_MIN: 16,        // タイルを被覆と数える観測済み列の下限 (64 列中)
  STALL_ATTEMPTS: 3,         // 進捗ゼロの attempt の連続本数 K (J-S3)
  REVISIT_RECHECK_EVALS: 3,  // 再訪先に着いた後、離れる前に待つ発見評価の回数
});
export const SURVEY_LIMITS = Object.freeze({
  BLOCKED_MAX: 2,        // 同じ錨で入洞取り下げがこの回数に達したら、そのセッションの残りは入洞対象にしない
  WAYPOINT_RADIUS: 2,    // 経由点の到達許容 (水平)
  WAYPOINT_Y_SLACK: 12,  // 経由点の到達許容 (垂直)。経由点の地表高は事前に分からないため広く取る
  COLUMN_UP: 24,         // 地表列を観測したと数える窓 (現在の y から上)
  COLUMN_DOWN: 48,       // 同 (下)
  COVERED_KEEP: 256,     // 保存する被覆タイルキーの上限 (採取セッションの保存上限 30000 字を超えないため)
  LIST_KEEP: 32,         // 候補・除外・記録済み集合の上限
  REVISIT_KEEP: 64,      // 再訪済みキーの上限 (世界記憶の洞窟上限と同じ)
  INTERRUPT_EVALS: 3,    // 割り込み後、認定が続かない評価がこの回数になったら掘削へ戻る
});
export const SURVEY_OWNER = "cave_survey";
// 歩行中心の方針 (泳がない)。掘削・設置は小さな段差を越える範囲
export const SURVEY_POLICY = Object.freeze({ allowDig: true, allowPlace: true, allowDrop: true, allowSwim: false, maxBlocks: 8, maxBreaks: 16 });

const F = Math.floor;

// ---- 方形渦巻き ----
// 起点タイル中心を原点とする格子点を、中心 → 東 → 北 → 西 → 西 → 南 → 南 → 東 … の順に並べる (北 = -z)。
// 地域の外の点 (四隅) は飛ばすので、index は地域内の点だけを数える。並びは起点に依らないので一度だけ作る。
let offsets = null;
function spiralOffsets() {
  if (offsets) return offsets;
  const half = SURVEY.TILE / 2, out = [];
  const maxRing = Math.ceil(((SURVEY.REGION_TILES + 1) * SURVEY.TILE) / SURVEY.SPACING);
  const side = 2 * maxRing + 1;
  const dirs = [[1, 0], [0, -1], [-1, 0], [0, 1]];
  const push = (gx, gz) => {
    const tx = F((half + gx * SURVEY.SPACING) / SURVEY.TILE), tz = F((half + gz * SURVEY.SPACING) / SURVEY.TILE);
    if (Math.hypot(tx, tz) <= SURVEY.REGION_TILES) out.push([gx, gz]);
  };
  let x = 0, z = 0, leg = 1, d = 0, walked = 1;
  push(0, 0);
  while (walked < side * side) {
    for (let k = 0; k < 2; k++) {
      for (let i = 0; i < leg && walked < side * side; i++) { x += dirs[d][0]; z += dirs[d][1]; walked++; push(x, z); }
      d = (d + 1) % 4;
    }
    leg++;
  }
  offsets = out;
  return out;
}
export function surveyOriginCenter(origin) {
  return { x: F(origin.x / SURVEY.TILE) * SURVEY.TILE + SURVEY.TILE / 2, z: F(origin.z / SURVEY.TILE) * SURVEY.TILE + SURVEY.TILE / 2 };
}
export function surveyWaypointAt(origin, index) {
  const o = spiralOffsets()[index];
  if (!o || !Number.isInteger(index)) return null;
  const c = surveyOriginCenter(origin);
  return { x: c.x + o[0] * SURVEY.SPACING, y: F(origin.y), z: c.z + o[1] * SURVEY.SPACING, index };
}
export function surveyWaypointCount() { return spiralOffsets().length; }

// ---- タイルと被覆 ----
export function surveyTileKey(x, z) { return `${F(x / SURVEY.TILE)},${F(z / SURVEY.TILE)}`; }
export function surveyTileInRegion(origin, tx, tz) {
  return Math.hypot(tx - F(origin.x / SURVEY.TILE), tz - F(origin.z / SURVEY.TILE)) <= SURVEY.REGION_TILES;
}
// columnObserved(x, z) が true を返した列だけを数える (例外・不明は観測されていない側)
export function surveyTileCovered(columnObserved, tx, tz) {
  let n = 0;
  for (let dx = 0; dx < SURVEY.TILE; dx++) for (let dz = 0; dz < SURVEY.TILE; dz++) {
    let seen = false; try { seen = columnObserved(tx * SURVEY.TILE + dx, tz * SURVEY.TILE + dz) === true; } catch { seen = false; }
    if (seen && ++n >= SURVEY.COVER_COLS_MIN) return true;
  }
  return false;
}

// ---- モード選択 ----
// null = この注文では散策を開始しないと決め済み / 'skip_underground' = 今そう決める / 'revisit' | 'survey'
export function surveyModeDecision({ disabled = null, underground = false, revisitCount = 0, hasOrigin = false } = {}) {
  if (disabled) return null;
  if (hasOrigin) return "survey"; // 散策を始めた後は被覆の再開 (起点を作り直さない)
  if (underground) return "skip_underground";
  return revisitCount > 0 ? "revisit" : "survey";
}

// ---- 候補の優先順位 (§3.4): 対象鉱石の露出 → 経路費用の小さい順 → 洞窟が渓谷より先。安定ソート ----
export function surveyCandidateOrder(candidates) {
  const cost = (c) => (Number.isFinite(c?.cost) ? c.cost : Infinity);
  const kind = (c) => (c?.kind === "ravine" ? 1 : 0);
  return (candidates || []).map((c, i) => [c, i]).sort(([a, i], [b, j]) =>
    ((b.oreExposed ? 1 : 0) - (a.oreExposed ? 1 : 0)) || (cost(a) === cost(b) ? 0 : cost(a) < cost(b) ? -1 : 1) || (kind(a) - kind(b)) || (i - j)).map(([c]) => c);
}

// ---- ブランチマイニング中の割り込み (§2.4) ----
export function surveyInterruptDecision({ strategy, certified, safetyHeld, sessionSuspended } = {}) {
  return certified === true && strategy === 2 && !safetyHeld && !sessionSuspended;
}

// ---- 地域の使い切り (§2.3) ----
export function surveyRegionExhausted({ spiralDone = false, coveredCount = 0, regionTileCount = 0, candidateCount = 0, memoryUsableCount = 0 } = {}) {
  const swept = !!spiralDone || (regionTileCount > 0 && coveredCount >= regionTileCount);
  return swept && candidateCount === 0 && memoryUsableCount === 0;
}

// ---- 接近要求 ----
// 経由点は region 目標 (水平 ±WAYPOINT_RADIUS・垂直 ±WAYPOINT_Y_SLACK)。経由点の地表高は事前に分からないので、
// 起点の y に固定した点目標にすると、丘では掘り込み・谷では積み上げになる
export function surveyWaypointRequest(wp, y, taskId = null) {
  return { ownerId: SURVEY_OWNER, taskId, target: { kind: "region", center: { x: F(wp.x), y: F(y), z: F(wp.z) }, radius: SURVEY_LIMITS.WAYPOINT_RADIUS, radiusY: SURVEY_LIMITS.WAYPOINT_Y_SLACK }, arrival: "occupy", policy: { ...SURVEY_POLICY } };
}
export function surveyRevisitRequest(pos, taskId = null) {
  return { ownerId: SURVEY_OWNER, taskId, target: { kind: "position", pos: { x: F(pos.x) + 0.5, y: F(pos.y), z: F(pos.z) + 0.5 }, evidence: "memory" }, arrival: "occupy", tolerance: 1, policy: { ...SURVEY_POLICY } };
}
