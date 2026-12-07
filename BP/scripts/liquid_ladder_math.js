// liquid_ladder_math.js — v0.5.389: 水場脱出ラダーの状態と会計の純粋核 (BRIEF_v389.md §2.1)
// 副作用はラダー状態オブジェクトの更新だけ。@minecraft を読まない。main.js は観測値だけを渡す。
// 段階: 1 = 自然の足場を探す / 2 = 岸を掘って登る (または真上へ上がる) / 3 = ブロックを置く (床置き・埋め・ピラー)。
// v0.5.390: 段階1 の枯渇は回数ではなく状態で判定する (BRIEF_v390.md §1)。
// 値はすべて設計値 (実測の校正前)。

export const LIQUID_LADDER = Object.freeze({ FAILS_PER_STAGE: 3, MAX_BREAKS: 64, MAX_PLACES: 32, MAX_RISE: 8 });
// 走査段階の最大添字。半径と dy の定義は main.js の RECOVERY_HOLD_SEEK.STAGES (3 段)。
const SCAN_MAX = 2;

export function createLadderState({ startY, cause } = {}) {
  return {
    stage: 1,
    scan: { stage: 0, fails: 0 }, // 保留側 seek がこのオブジェクトをそのまま参照する
    rejected: null, // main.js が recovery.rejected と同じ Set を入れる
    dig: { dirsBad: {}, steps: 0, breaks: 0, startY, floorless: {} },
    places: 0,
    stage3: "pending", // "pending" | "skip_no_material" | "done"
    stagePasses: 0,
    lastCell: null,
    seen: {}, // 立ったことのあるセル。値は足場が成立したことがあるか
    cause: cause ?? null,
    flights: 0, // このエピソードで発行した退避先の数
    flightsSettled: 0, // 終端した退避飛行の数
    flightsRejected: 0, // rejected に入った退避先の数
    nullSweeps: 0, // dest=null の一巡の総数 (走査段階を問わない)
    progressResets: 0, // ladderNoteProgress が発火した回数
    noDest: 0, // liquidLadderNoDest への到達回数 (溶岩を除く)
    submergedSkips: 0, // NoDest に入ったが頭の水没で数えから除外された回数
    endNoted: false, // liquid:ladder_end を出したか
    place: { drive: null, fails: 0, pillarDead: false }, // 段階3 の作業状態
    placeNoted: false, // liquid:ladder_place を出したか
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

// 段階1 の枯渇: 最大の走査段階でも FAILS_PER_STAGE 巡、候補がゼロ。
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

// v0.5.390 段階1 の枯渇 (状態ベース): 退避先を発行したエピソードは「全て終端・1 つ以上 rejected」、
// 一度も発行していないエピソードは走査段階が 1 以上。どちらも null の一巡が通算 3 回以上。
export function ladderStage1Exhausted(ladder) {
  if (!ladder || ladder.nullSweeps < 3) return false;
  if (ladder.flights > 0) return ladder.flights === ladder.flightsSettled && ladder.flightsRejected >= 1;
  return ladderScanStage(ladder) >= 1;
}

// 進捗あり: 段階1 へ戻る。走査段階 (半径) は戻さない。空振りの数え直しだけする。
export function ladderNoteProgress(ladder) {
  ladder.stage = 1;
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

// 現在の段階の枯渇を確定して次へ進める。3 の次は "terminal" (ladder.stage は 3 のまま)。
export function ladderStageExhausted(ladder) {
  const from = ladder.stage;
  const to = from >= 3 ? "terminal" : from + 1;
  ladder.stagePasses++;
  if (to !== "terminal") ladder.stage = to;
  if (to === 3) ladder.stage3 = "pending";
  return { from, to };
}

export function ladderNoteBreak(ladder) { ladder.dig.breaks++; }
export function ladderBreaksLeft(ladder) { return Math.max(0, LIQUID_LADDER.MAX_BREAKS - ladder.dig.breaks); }
export function ladderNotePlace(ladder, n = 1) { ladder.places += n; }
export function ladderPlacesLeft(ladder) { return Math.max(0, LIQUID_LADDER.MAX_PLACES - ladder.places); }
