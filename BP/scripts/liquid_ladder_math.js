// liquid_ladder_math.js — v0.5.389: 水場脱出ラダーの状態と会計の純粋核 (BRIEF_v389.md §2.1)
// 副作用はラダー状態オブジェクトの更新だけ。@minecraft を読まない。main.js は観測値だけを渡す。
// 段階: 1 = 自然の足場を探す / 2 = 岸を掘って登る (または真上へ上がる) / 3 = ブロックを置く (389 は遷移点と fill のみ)。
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
  if (scan.fails < LIQUID_LADDER.FAILS_PER_STAGE || scan.stage >= SCAN_MAX) return false;
  scan.stage++;
  scan.fails = 0;
  return true;
}

// 段階1 の枯渇: 最大の走査段階でも FAILS_PER_STAGE 巡、候補がゼロ。
export function ladderScanExhausted(ladder) {
  return ladder.scan.stage >= SCAN_MAX && ladder.scan.fails >= LIQUID_LADDER.FAILS_PER_STAGE;
}

// 進捗あり: 段階1 へ戻る。走査段階 (半径) は戻さない。空振りの数え直しだけする。
export function ladderNoteProgress(ladder) {
  ladder.stage = 1;
  ladder.scan.fails = 0;
}

// 身体セルの観測から進捗を判定する。「初めて立つセル」か「そのセルで初めて足場が成立した」だけを進捗とする
// (水面の上下動で 2 セルを往復しても進捗にしない)。最初の観測は基準を置くだけ。
export function ladderNoteCell(ladder, cellKey, footing = false) {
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
