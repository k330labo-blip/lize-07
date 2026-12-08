// liquid_ladder_math.js — 水場脱出の会計の純粋核 (BRIEF_v389.md §2.1 / BRIEF_v391.md)
// 副作用は状態オブジェクトの更新だけ。@minecraft を読まない。main.js は観測値だけを渡す。
// v0.5.391: 逐次段階を廃止。毎周期の候補 (泳ぐ / 掘る / 置く) の同時評価に使う会計だけを持つ。
// 値はすべて設計値 (実測の校正前)。

export const LIQUID_LADDER = Object.freeze({ FAILS_PER_STAGE: 3, MAX_BREAKS: 64, MAX_PLACES: 32, MAX_RISE: 8 });
// 走査段階の最大添字。半径と dy の定義は main.js の RECOVERY_HOLD_SEEK.STAGES (3 段)。
const SCAN_MAX = 2;

export function createLadderState({ startY, cause } = {}) {
  return {
    scan: { stage: 0, fails: 0 }, // 泳ぎ候補の探索範囲 (保留側 seek とは共有しない)
    rejected: null, // main.js が recovery.rejected と同じ Set を入れる
    dig: { dirsBad: {}, steps: 0, breaks: 0, startY, floorless: {} },
    places: 0,
    picks: { swim: 0, dig: 0, place: 0 }, // 選んだ手の内訳
    evalSkips: 0, // 水没・溶岩近接で掘る/置くの評価を休んだ周期数
    lastCell: null,
    seen: {}, // 立ったことのあるセル。値は足場が成立したことがあるか
    cause: cause ?? null,
    flights: 0, // このエピソードで発行した退避先の数
    flightsSettled: 0, // 終端した退避飛行の数
    flightsRejected: 0, // rejected に入った退避先の数
    nullSweeps: 0, // 候補ゼロの一巡の総数 (走査段階を問わない)
    progressResets: 0, // ladderNoteProgress が発火した回数
    noDest: 0, // dest=null だった周期数 (溶岩を除く)
    submergedSkips: 0, // そのうち掘る/置くを評価できなかった周期数
    endNoted: false, // liquid:eval_end を出したか
    place: { drive: null, fails: 0, pillarDead: false }, // 設置の作業状態
  };
}

export function ladderScanStage(ladder) {
  const s = ladder?.scan?.stage;
  return Number.isInteger(s) ? Math.min(Math.max(s, 0), SCAN_MAX) : 0;
}

// 候補ゼロ 1 巡を記録する。走査段階が上がった時だけ true。
export function ladderNoteScanEmpty(ladder) {
  const scan = ladder.scan;
  scan.fails++;
  ladder.nullSweeps++;
  if (scan.fails < LIQUID_LADDER.FAILS_PER_STAGE || scan.stage >= SCAN_MAX) return false;
  scan.stage++;
  scan.fails = 0;
  return true;
}

// 走査の枯渇: 最大の走査段階でも FAILS_PER_STAGE 巡、候補がゼロ。
export function ladderScanExhausted(ladder) {
  return ladder.scan.stage >= SCAN_MAX && ladder.scan.fails >= LIQUID_LADDER.FAILS_PER_STAGE;
}

export function ladderNoteFlight(ladder) { ladder.flights++; }
export function ladderNoteFlightSettled(ladder, rejected) {
  ladder.flightsSettled++;
  if (rejected) ladder.flightsRejected++;
}
export function ladderNoteNoDest(ladder, clear) {
  ladder.noDest++;
  if (!clear) ladder.submergedSkips++;
}

export function ladderNotePick(ladder, kind) { ladder.picks[kind]++; }
export function ladderNoteEvalSkip(ladder) { ladder.evalSkips++; }

// 進捗あり: 走査段階 (半径) は戻さない。空振りの数え直しだけする。
export function ladderNoteProgress(ladder) {
  ladder.scan.fails = 0;
  ladder.progressResets++;
}

// 身体セルの観測から進捗を判定する。「初めて立つセル」か「そのセルで初めて足場が成立した」だけを進捗とする
// (水面の上下動で 2 セルを往復しても進捗にしない)。最初の観測は基準を置くだけ。
// v0.5.390: 接地していない観測 (飛行中の通過など) は進捗にも基準にも数えない。
export function ladderNoteCell(ladder, cellKey, footing = false, grounded = false) {
  if (!grounded) return false;
  const first = ladder.lastCell === null;
  const known = Object.prototype.hasOwnProperty.call(ladder.seen, cellKey);
  const progress = !first && (!known || (!!footing && !ladder.seen[cellKey]));
  ladder.seen[cellKey] = !!footing || (known && ladder.seen[cellKey]);
  ladder.lastCell = cellKey;
  if (progress) ladderNoteProgress(ladder);
  return progress;
}

export function ladderNoteBreak(ladder) { ladder.dig.breaks++; }
export function ladderBreaksLeft(ladder) { return Math.max(0, LIQUID_LADDER.MAX_BREAKS - ladder.dig.breaks); }
export function ladderNotePlace(ladder, n = 1) { ladder.places += n; }
export function ladderPlacesLeft(ladder) { return Math.max(0, LIQUID_LADDER.MAX_PLACES - ladder.places); }

// Inputs are known coordinates/directions supplied by main, never terrain readers.
export const SWIM_REDERIVE_DISTANCE = 16;
export function swimDirection({ pos, goal, known = [], ingress, owner } = {}) {
  const unit = (x, z, source) => {
    const n = Math.hypot(x, z);
    return Number.isFinite(n) && n > 0.01 ? { x: x / n, z: z / n, source } : null;
  };
  const toward = (p, source) => p && pos && unit(p.x - pos.x, p.z - pos.z, source);
  const mission = toward(goal, "goal"); if (mission) return mission;
  for (const k of [...known].sort((a, b) => (b.at || 0) - (a.at || 0))) {
    const d = toward(k.pos, k.source); if (d) return d;
  }
  const entry = ingress && unit(ingress.x, ingress.z, "ingress"); if (entry) return entry;
  return toward(owner, "owner_default") || null; // unknown/coincident owner: wait for a real known bearing
}
