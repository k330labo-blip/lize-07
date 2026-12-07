// SESSION-ESCALATE-01 (v0.5.383): ミッション層ループ → 採取セッションへのエスカレーション判定 (純粋・副作用なし・Minecraft API なし)。
//
// 根拠: s382 の分析 (N1: 24件・全体の39%)。採取セッションが一度も始まらず、biome_escape / wood_search / surface_exit / recovery の
// ミッション層ループで 19,700 tick を全損する。全件にスポーン周辺の水場が引き金の swim_through 反復署名があった。
//
// 方針 (BRIEF 修正1):
//   - 判定は進捗ベースのみ。時間・tick の期限は持たない。数えるのは「進捗ゼロの試行」の回数だけ。
//   - 試行 = ミッション層サブタスクが 1 回「やり直し・再開始」したことを示す既存の EV キー (ATTEMPT_KEYS)。
//   - 進捗 = 既存のシグナルだけ: ミッション段 (id/段) の遷移、対象の所持数の増加、身体破壊の成功の増加、
//     目標までの最短距離の更新 (乾いた足場にいる間だけ)。進捗が 1 つでもあれば試行カウンタを 0 に戻す。
//   - swim_through の反復・泳ぎの継続は進捗に含めない (wet の間は距離の更新も数えない)。
//   - 安全系 recovery (SAFETY_KEYS) は試行に数えない・割り込まない。
export const ESCALATE = Object.freeze({
  // 進捗ゼロの試行が N 回続いたらエスカレーション。N=6 の根拠: 既存の環境脱出の上限 (biome_escape は 10 分で 4 回目を始めない = 3 回、
  // biome_escape_stuck は 20 秒×3 回) を 2 周分許す値。脱出が本当に効く場合は 1〜3 回で進捗 (距離の更新) が立つので、
  // 6 回続けて進捗が無い = 同じミッション層に戻り続けている形 (N1 の署名)。時間ではなく回数で縛る。
  ATTEMPTS: 6,
  // 目標までの距離が「縮んだ」とみなす最小幅 (ブロック)。biome_escape の進捗判定 (3 ブロック) と同じ値に揃える。
  DIST_STEP: 3,
});
// ミッション層サブタスクの試行を表す既存 EV キー (noteFail の where)。
export const ATTEMPT_KEYS = Object.freeze([
  "mission:biome_escape", "mission:biome_escape_stuck", "mission:biome_escape_cap",
  "mission:surface_exit", "mission:surface_exit_stuck",
  "mission:wood_search_move", "mission:wood_search_resume",
  "liquid:swim_through", "liquid:stand_escape",
  // v0.5.384 ESCALATE-KEYS-02: 液体エピソードの「失敗」を表す事実だけを試行に数える。float_drive / float_assist の生イベントと
  // bank_route の selected・arrived、surface_handoff の why=observed は経過・前進側なので数えない (detail フィルタは noteAttempt)。
  "liquid:escape_exhausted", "liquid:bank_route", "liquid:surface_handoff",
  "longtask:suspend_no_progress_exhausted",
]);
// 安全系 recovery: 試行に数えず、エスカレーションを止める側に使う (安全判定は弱めない)。
export const SAFETY_KEYS = Object.freeze(["recovery:hp", "recovery:lava", "recovery:fall", "recovery:danger", "hp:crisis"]);
export function isAttemptKey(where) { return ATTEMPT_KEYS.includes(where); }
export function isSafetyKey(where) { return typeof where === "string" && (SAFETY_KEYS.includes(where) || /^(recovery|safety):/.test(where)); }

export function createEscalateState() {
  return { attempts: 0, byKey: {}, prog: null, firedLeg: null, fired: 0, lastWhy: null };
}
// 試行を 1 つ数える。where が試行キーでなければ何もしない (false)。
export function noteAttempt(st, where, detail = null) {
  if (!st || !isAttemptKey(where)) return false;
  // wood_search_move は選択 (state=selected) の時だけ試行。移動中・到着の経過 EV は試行ではない。
  if (where === "mission:wood_search_move" && detail && !/state=selected/.test(String(detail))) return false;
  // v0.5.384: bank_route は拒否・枯渇 (state=rejected / state=exhausted) だけ、surface_handoff は観測済みの経路が無い形 (why=no_observed_route) だけ。detail が無ければ数えない。
  if (where === "liquid:bank_route" && !/state=(rejected|exhausted)/.test(String(detail ?? ""))) return false;
  if (where === "liquid:surface_handoff" && !/why=no_observed_route/.test(String(detail ?? ""))) return false;
  st.attempts++; st.byKey[where] = (st.byKey[where] || 0) + 1; st.lastWhy = where;
  return true;
}
// 進捗の評価。cur: { missionId, stepIdx, have, breaks, dist, wet }。
// 戻り値: { progressed, signals[] }。prev が無い (初回) は初期化のみで進捗と数えない。
export function evalProgress(st, cur) {
  if (!st || !cur) return { progressed: false, signals: [] };
  const p = st.prog;
  if (!p) { st.prog = snap(cur); return { progressed: false, signals: [] }; }
  const signals = [];
  if (cur.missionId !== p.missionId || cur.stepIdx !== p.stepIdx) signals.push("step");
  if (Number.isFinite(cur.have) && Number.isFinite(p.have) && cur.have > p.have) signals.push("have");
  if (Number.isFinite(cur.breaks) && Number.isFinite(p.breaks) && cur.breaks > p.breaks) signals.push("break");
  // 距離の更新: 泳いでいる間 (wet) は数えない。wet でない時だけ最短距離 (bestDist) を DIST_STEP 以上更新したら進捗。
  // v0.5.384 PROGRESS-IDENTITY-01: 目標 (targetKey) が前回評価時から変わっていたら、その評価では dist を進捗に数えず、基準 (bestDist) を現在の距離で初期化し直す。
  // 目標の書き換え (float 機構が r.target を bank / transit 点へ替える等) が「3 ブロック以上の前進」に化けるのを塞ぐ。同じ目標で実際に縮んだ時は従来どおり。
  // 液体脱出の実行中 (cur.liq) の r.target は脱出機構自身の対象なので、wet と同様に dist を評価しない。
  const targetChanged = (cur.targetKey ?? null) !== (p.targetKey ?? null);
  const distOk = !cur.wet && !cur.liq && Number.isFinite(cur.dist);
  let bestDist = p.bestDist;
  if (targetChanged || cur.liq) bestDist = distOk ? cur.dist : null; // 脱出中は基準を持ち越さない (終わった tick で張り直し、その後の実際の縮みだけが進捗)
  else if (distOk) {
    if (!Number.isFinite(bestDist)) bestDist = cur.dist;
    else if (bestDist - cur.dist >= ESCALATE.DIST_STEP) { signals.push("dist"); bestDist = cur.dist; }
  }
  const next = snap(cur); next.bestDist = signals.includes("step") ? (distOk ? cur.dist : null) : bestDist;
  st.prog = next;
  const prevAttempts = st.attempts, prevLast = st.lastWhy;
  if (signals.length) { st.attempts = 0; st.byKey = {}; }
  return { progressed: signals.length > 0, signals, prevAttempts, prevLast };
}
function snap(c) { return { missionId: c.missionId ?? null, stepIdx: c.stepIdx ?? null, have: Number.isFinite(c.have) ? c.have : null, breaks: Number.isFinite(c.breaks) ? c.breaks : null, targetKey: c.targetKey ?? null, bestDist: c.wet || c.liq || !Number.isFinite(c.dist) ? null : c.dist }; }

// 発火判定。ctx: { sessionActive, ownedLegId, safe, progressed }
//   sessionActive: 採取セッションが既にあれば何もしない / ownedLegId: セッションを持てる leg の識別 (無ければ見送り理由 no_owned_leg)
//   safe: false (HP 危機・危険接近・recovery 中) なら発火しない / 同じ leg では 1 回だけ発火する (ループ防止)
export function escalateDecision(st, ctx) {
  if (!st || !ctx) return { fire: false, why: "no_state" };
  if (ctx.sessionActive) return { fire: false, why: "session_active" };
  if (ctx.progressed) return { fire: false, why: "progress" };
  if (st.attempts < ESCALATE.ATTEMPTS) return { fire: false, why: "below_threshold" };
  if (ctx.safe === false) return { fire: false, why: "unsafe" };
  if (!ctx.ownedLegId) return { fire: false, why: "no_owned_leg" };
  if (st.firedLeg === ctx.ownedLegId) return { fire: false, why: "already_fired" };
  return { fire: true, why: "no_progress_attempts", attempts: st.attempts, byKey: { ...st.byKey } };
}
// v0.5.384 SKIP-HALF-01: 発火せずに見送った時 (no_owned_leg) に試行カウンタだけを消費する。発火済み扱いにはしない (firedLeg / fired は触れない)。
export function consumeAttempts(st) { if (!st) return; st.attempts = 0; st.byKey = {}; }
// 見送り・不発理由の記録ラッチ。同じ (理由, leg) では 1 回だけ true、leg か理由が変われば再び true。
export function shouldNoteSkip(st, why, legKey) { if (!st) return false; const k = `${why}|${legKey ?? ""}`; if (st.skipKey === k) return false; st.skipKey = k; return true; }
export function markFired(st, legId) { if (!st) return; st.firedLeg = legId; st.fired++; st.attempts = 0; st.byKey = {}; }
