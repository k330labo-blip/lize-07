// follow_fail_math.js — FOLLOW-WALK-NOEXIT-01 縮小形 (cyc2502) + FOLLOW-EXIT-MOVING-TARGET-01 是正 (cyc2503):
// 純 follow の未到達を数える壁時計。救済 (再探索/direct降格/watchdogホップ) が全て失敗し続けた場合の
// 出口 (記録+1回通知+stay格下げ) の発火判定だけを担う。移動・救済そのものには触れない。
// 45秒は mission の対象 ban と同水準 (cyc2492 §3-2)。
// cyc2503 是正: (1) 追跡の同一性は目標セルでなく trackId (主人ID+bot次元。未指定時は targetKey へ後方互換)
// に分離し、主人が歩き続けても時計は張り直されない。followFailKey/followNotifiedKey は従来どおり
// 目標セルキーの記録用ミラーとして保持し判定には使わない (意味変更禁止のため新規フィールドで分離)。
// (2) dist が開始時固定基準 followStartDist から 2.0 以上縮んだら進捗として畳む。
// (3) signal/eligible の一過性 false は gap-hold+pause (上限10秒) で保持し、周期ちらつきで時計が消えない。
// 持続 false は上限超過で従来どおり畳む。到達・移動進捗の畳みは gap 中でも即時。
// FOLLOW-DISTPROGRESS-FOLDRESET-STARVE-01 是正 (cyc2620・統括裁定は案2+案1併用・上限3):
// (4) dist 進捗の基準を「最小観測 dist (followBestDist) と前回畳み時点の best (followDistFoldRef)」へ移す。
// (5) dist_progress 畳みには専用カウンタ followDistFolds の上限を設け、上限後は畳まず時計を継続させる。
// dist 状態は progress/dist_progress 畳みでは消さず、到達・発火・gap上限超過・identity変更でのみ消す。
export const FOLLOW_FAIL_LIMIT_MS = 45000;
export const FOLLOW_ANCHOR_FOLD_LIMIT = 3;
export const FOLLOW_DIST_FOLD_LIMIT = 3; // FOLLOW-DISTPROGRESS-FOLDRESET-STARVE-01: dist_progress 畳みの連続上限 // FOLLOW-FAIL-ANCHOR-MOVE-STARVE-01 (cyc2615): dist_progress を伴わないアンカー畳みの連続上限 (統括裁定 cyc2616 で 3 回を採用)
export const FOLLOW_ARRIVE_DIST = 1.0; // nav_radius_math の follow 到達半径1と同値 (到達側は数えない)
export const FOLLOW_DIST_PROGRESS = 2.0; // 開始時 dist からこの値以上縮んだら進捗 (cyc2503 A13 裁定で固定)
export const FOLLOW_FAIL_GAP_GRACE_MS = 10000; // signal/eligible 一過性 false の保持上限 (cyc2503 A06)

// state: { followFailSince, followFailKey, followFailAnchor, followFail, followNotifiedKey,
//          followTrackId, followStartDist, followNotifiedAnchorKey, followFailGapSince, followFailGapKind,
//          followAnchorFolds, followAnchorFoldKey,
//          followBestDist, followDistFoldRef, followDistFolds, followDistFoldKey } (rt の部分集合)
// input: { eligible, signal, targetKey, dist, pos:{x,y,z}|null, partial, stuckSec, trackId?, dim? }
// 戻り: { action: "none"|"tracking"|"fire"|"reset"|"suppressed"|"exit_silent", reason }
// exit_silent (FOLLOW-SUPPRESSED-NOEXIT-01): 通知済みアンカーでの再未到達。通知は出さないが
// 出口 (stay格下げ) はエピソードごとに必要なので、時計を畳んで呼び出し側の出口へ接続する。
// "suppressed" は後方互換のため型に残すが、現行の resumeCheck は返さない。
export function noteFollowFail(state, input, nowMs) {
  try {
    if (!state || typeof state !== "object") return { action: "none", reason: "invalid" };
    const now = (typeof nowMs === "number" && Number.isFinite(nowMs)) ? nowMs : null;
    if (now === null || !input || typeof input !== "object") return { action: "none", reason: "invalid" };
    const foldsOf = () => (typeof state.followAnchorFolds === "number" && Number.isFinite(state.followAnchorFolds) && state.followAnchorFolds > 0) ? Math.floor(state.followAnchorFolds) : 0;
    const distFoldsOf = () => (typeof state.followDistFolds === "number" && Number.isFinite(state.followDistFolds) && state.followDistFolds > 0) ? Math.floor(state.followDistFolds) : 0;
    const clearTrack = (keepFolds = false, keepDist = false) => { state.followFailSince = 0; state.followFailKey = ""; state.followFailAnchor = null; state.followTrackId = ""; state.followStartDist = null; state.followFailGapSince = 0; state.followFailGapKind = ""; if (!keepFolds) { state.followAnchorFolds = 0; state.followAnchorFoldKey = ""; } if (!keepDist) { state.followBestDist = null; state.followDistFoldRef = null; state.followDistFolds = 0; state.followDistFoldKey = ""; } };
    const fold = (reason) => { clearTrack(reason === "progress", reason === "progress" || reason === "dist_progress"); return { action: "reset", reason }; };
    const key = typeof input.targetKey === "string" ? input.targetKey : "";
    const identity = (typeof input.trackId === "string" && input.trackId) ? input.trackId : key;
    const dim = typeof input.dim === "string" ? input.dim : "";
    const distOk = typeof input.dist === "number" && Number.isFinite(input.dist);
    const tracking = !!state.followFailSince;
    const anchorKeyOf = () => {
      const a = state.followFailAnchor || input.pos;
      if (!a || !dim) return "";
      return `${dim}:${Math.floor(a.x)},${Math.floor(a.y)},${Math.floor(a.z)}`;
    };
    if (tracking) {
      // 到達 (到達半径内) は進捗。gap 中でも即時。再通知の抑止もここで解く
      if (distOk && input.dist <= FOLLOW_ARRIVE_DIST) {
        if (state.followNotifiedKey) state.followNotifiedKey = "";
        if (state.followNotifiedAnchorKey) state.followNotifiedAnchorKey = "";
        return fold("arrived");
      }
      // アンカーから1.0以上動けた = 進捗 (watchdogホップ成功・移動再開)
      // FOLLOW-FAIL-ANCHOR-MOVE-STARVE-01 (cyc2615): 方向・距離を見ない畳みのため、非進捗移動の
      // 反復で 45 秒出口が無期限に先延ばしになる。dist_progress を伴わないアンカー畳みの連続回数に
      // 上限を設け、上限到達時は畳まず dist_progress 判定と resumeCheck へ落として時計を継続させる。
      const a = state.followFailAnchor, p = input.pos;
      if (a && p && Math.hypot(p.x - a.x, p.y - a.y, p.z - a.z) >= 1.0) {
        if (foldsOf() >= FOLLOW_ANCHOR_FOLD_LIMIT) { /* capped: fallthrough */ }
        else { state.followAnchorFolds = foldsOf() + 1; state.followAnchorFoldKey = identity; return fold("progress"); }
      }
      // dist 進捗 (FOLLOW-DISTPROGRESS 是正・案2+案1): 基準は最小観測 dist (best)。
      // 畳みは ref (前回畳み時点の best) から best が 2.0 以上更新されたときだけとし、
      // 専用カウンタの上限到達時は畳まず resumeCheck へ落として時計を継続させる。
      if (distOk && typeof state.followDistFoldRef !== "number") {
        state.followBestDist = (typeof state.followStartDist === "number") ? Math.min(state.followStartDist, input.dist) : input.dist;
        state.followDistFoldRef = (typeof state.followStartDist === "number") ? state.followStartDist : state.followBestDist;
        state.followDistFoldKey = identity;
      }
      if (distOk && (typeof state.followBestDist !== "number" || input.dist < state.followBestDist)) state.followBestDist = input.dist;
      if (distOk && typeof state.followDistFoldRef === "number" && typeof state.followBestDist === "number" && state.followDistFoldRef - state.followBestDist >= FOLLOW_DIST_PROGRESS) {
        if (distFoldsOf() >= FOLLOW_DIST_FOLD_LIMIT) { /* capped: fallthrough */ }
        else { state.followDistFolds = distFoldsOf() + 1; state.followDistFoldKey = identity; state.followDistFoldRef = state.followBestDist; return fold("dist_progress"); }
      }
    } else if (distOk && input.dist <= FOLLOW_ARRIVE_DIST) {
      if (state.followNotifiedKey) state.followNotifiedKey = "";
      if (state.followNotifiedAnchorKey) state.followNotifiedAnchorKey = "";
      return { action: "none", reason: "arrived" };
    }
    if (!input.eligible || !input.signal) {
      const kind = !input.eligible ? "not_eligible" : "no_signal";
      if (!tracking) return { action: "none", reason: kind };
      // gap-hold: 一過性 false は保持し、pause として数える (上限超過で畳む)
      if (!state.followFailGapSince) { state.followFailGapSince = now; state.followFailGapKind = kind; return { action: "tracking", reason: "hold_" + kind }; }
      if (now - state.followFailGapSince > FOLLOW_FAIL_GAP_GRACE_MS) return fold(kind);
      return { action: "tracking", reason: "hold_" + kind };
    }
    // eligible かつ signal が戻った: gap の精算
    if (tracking && state.followFailGapSince) {
      const gapLen = now - state.followFailGapSince;
      const gapKind = state.followFailGapKind || "no_signal";
      state.followFailGapSince = 0; state.followFailGapKind = "";
      if (gapLen > FOLLOW_FAIL_GAP_GRACE_MS) { clearTrack(); /* fallthrough: この tick から新規 tracking */ }
      else state.followFailSince += gapLen; // pause: gap 区間は45秒に数えない
      if (!state.followFailSince) { /* folded above */ }
      else if (state.followTrackId !== identity) { /* identity changed during gap: retrack below */ }
      else return resumeCheck(state, input, now, identity, key, anchorKeyOf, distOk, clearTrack);
    }
    if (!state.followFailSince || state.followTrackId !== identity) {
      // FOLLOW-FAIL-ANCHOR-MOVE-STARVE-01 (cyc2615): アンカー畳み直後の再開始 (同一 identity で
      // foldKey 一致) ではカウンタを保持する。それ以外の新規開始は foldKey が消えているか
      // identity が違うため 0 から始まる (到達/dist_progress/発火後の開始を含む)。
      if (state.followAnchorFoldKey !== identity) { state.followAnchorFolds = 0; state.followAnchorFoldKey = ""; }
      if (state.followDistFoldKey !== identity) { state.followDistFolds = 0; state.followDistFoldKey = ""; state.followBestDist = distOk ? input.dist : null; state.followDistFoldRef = distOk ? input.dist : null; }
      state.followFailSince = now; state.followTrackId = identity; state.followFailKey = key;
      state.followFailAnchor = input.pos ? { x: input.pos.x, y: input.pos.y, z: input.pos.z } : null;
      state.followStartDist = distOk ? input.dist : null;
      state.followFailGapSince = 0; state.followFailGapKind = "";
      return { action: "tracking", reason: "start" };
    }
    return resumeCheck(state, input, now, identity, key, anchorKeyOf, distOk, clearTrack);
  } catch { return { action: "none", reason: "invalid" }; }
}

function resumeCheck(state, input, now, identity, key, anchorKeyOf, distOk, clearTrack) {
  if (now - state.followFailSince < FOLLOW_FAIL_LIMIT_MS) return { action: "tracking", reason: "waiting" };
  const aKey = anchorKeyOf();
  const foldTrack = () => { if (typeof clearTrack === "function") clearTrack(false); else { state.followFailSince = 0; state.followFailKey = ""; state.followFailAnchor = null; state.followTrackId = ""; state.followStartDist = null; state.followFailGapSince = 0; state.followFailGapKind = ""; state.followAnchorFolds = 0; state.followAnchorFoldKey = ""; state.followBestDist = null; state.followDistFoldRef = null; state.followDistFolds = 0; state.followDistFoldKey = ""; } };
  const notified = aKey ? (state.followNotifiedAnchorKey === aKey) : !!(state.followNotifiedKey && state.followNotifiedKey === key);
  if (notified) {
    // FOLLOW-SUPPRESSED-NOEXIT-01: 通知の抑止と出口の抑止を分離する。通知済みキーは保持し
    // (再通知はしない)、記録と時計の畳みは fire と同じに行い、発話なし出口として返す。
    state.followFail = { at: now, key, partial: !!input.partial, stuckSec: (typeof input.stuckSec === "number" ? input.stuckSec : null), trackId: identity, anchorKey: aKey, silent: true };
    foldTrack();
    return { action: "exit_silent", reason: "already_notified" };
  }
  state.followFail = { at: now, key, partial: !!input.partial, stuckSec: (typeof input.stuckSec === "number" ? input.stuckSec : null), trackId: identity, anchorKey: aKey };
  state.followNotifiedKey = key;
  if (aKey) state.followNotifiedAnchorKey = aKey;
  foldTrack();
  return { action: "fire", reason: "timeout" };
}

// FOLLOW-OSC-SIGNAL-DEAD-01: 進捗ベース signal の純粋核。fly.js の bestHd 方式
// (0.3 以上縮んだらリセット) を壁時計でなく呼び出し側の now へ写したもの。
// state: { followProgBest, followProgSince, followProgTrackId } (rt の部分集合・未初期化可)
export const FOLLOW_PROG_MARGIN = 0.3; // これ以上 dist が縮んだら進捗
export const FOLLOW_PROG_DELAY_MS = 3000; // 無進捗がこの時間続いたら signal
export const FOLLOW_PROG_MIN_DIST = 1.4; // stuck 加算ゲートと同値。これ以内は数えない
export function noteFollowProgress(state, trackId, dist, nowMs) {
  try {
    if (!state || typeof state !== "object") return false;
    if (typeof dist !== "number" || !Number.isFinite(dist) || typeof nowMs !== "number" || !Number.isFinite(nowMs)) { state.followProgBest = null; state.followProgTrackId = ""; state.followProgSince = 0; return false; }
    const id = typeof trackId === "string" ? trackId : "";
    if (state.followProgTrackId !== id || typeof state.followProgBest !== "number") { state.followProgBest = dist; state.followProgTrackId = id; state.followProgSince = nowMs; return false; }
    if (dist < state.followProgBest - FOLLOW_PROG_MARGIN) { state.followProgBest = dist; state.followProgSince = nowMs; return false; }
    return dist > FOLLOW_PROG_MIN_DIST && (nowMs - state.followProgSince >= FOLLOW_PROG_DELAY_MS);
  } catch { return false; }
}
