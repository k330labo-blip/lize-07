// goap_inspect_suppress.js — Phase6 P6-04 R-7 (cyc2596設計・cyc2598統合 段A): 反復抑制の純粋核
// 正の設計: brain_parts/solutions/phase-cyc2596/DRAFT_R7_SUPPRESS.md §3。
// 境界 (goap_inspect_agg.js の純粋核と同型):
// - @minecraft/server 非依存、import なし、時刻は rec.at 引数由来のみ (現在時刻は呼ばない)
// - 入力 rec 不変、例外を投げない、永続化しない
// - 状態の置き場は統合側で r.inspectSuppress のみとし、clearPlanRecords には登録しない
// - 段A では戻り値を分岐/実行/ゲート/計画の入力にしない (記録のみ。段B feeder 差替は別単位)
export const R7_BASE_COOLDOWN_MS = 30000;
export const R7_MAX_COOLDOWN_MS = 240000;
export const R7_FREE_STREAK = 2;
export const R7_MAX_KEYS = 64;
const SCOPES = ["source", "chest", "station"];
function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
function finiteAt(v) { return (typeof v === "number" && Number.isFinite(v)) ? v : null; }
function keyOfNeed(need) {
  if (!isObj(need) || !SCOPES.includes(need.scope)) return null;
  const id = (typeof need.item === "string" && need.item) ? need.item
    : (typeof need.fact === "string" && need.fact) ? need.fact : null;
  return id ? `${need.scope}:${id}` : null;
}
function cooldownFor(streak) {
  const exp = Math.max(0, streak - R7_FREE_STREAK);
  return Math.min(R7_MAX_COOLDOWN_MS, R7_BASE_COOLDOWN_MS * Math.pow(2, exp));
}
export function createInspectSuppress() {
  return { byKey: Object.create(null), totalAllowed: 0, totalSuppressed: 0, overflowDecisions: 0 };
}
export function decideInspectSuppress(state, rec) {
  const passthrough = { allowed: [], suppressed: [], invalid: true };
  try {
    if (!isObj(state) || !isObj(state.byKey) || !isObj(rec) || !Array.isArray(rec.needs)) return passthrough;
    const at = finiteAt(rec.at);
    const distinct = new Map();
    for (const n of rec.needs) { const k = keyOfNeed(n); if (k && !distinct.has(k)) distinct.set(k, n); }
    for (const k of Object.keys(state.byKey)) {
      if (distinct.has(k)) continue;
      const e = state.byKey[k];
      if (at !== null && typeof e.lastSeenAt === "number" && Number.isFinite(e.lastSeenAt)
          && at - e.lastSeenAt > R7_MAX_COOLDOWN_MS) {
        delete state.byKey[k]; // R7-SUPPRESS-KEYSAT-01 (cyc2626): 失効時にエントリを削除しスロットを解放する
      }
    }
    const allowed = [], suppressed = [];
    for (const [key, need] of distinct) {
      let e = state.byKey[key];
      if (!e) {
        if (Object.keys(state.byKey).length >= R7_MAX_KEYS) {
          state.overflowDecisions += 1; state.totalAllowed += 1; allowed.push(need); continue;
        }
        e = state.byKey[key] = { streak: 0, lastFireAt: null, cooldownUntil: null, lastSeenAt: null, scope: need.scope };
      }
      if (at !== null) e.lastSeenAt = at;
      if (at !== null && e.streak >= R7_FREE_STREAK && e.lastFireAt !== null && at - e.lastFireAt < cooldownFor(e.streak)) {
        e.cooldownUntil = e.lastFireAt + cooldownFor(e.streak);
        state.totalSuppressed += 1;
        suppressed.push({ key, scope: need.scope, why: "cooldown", streak: e.streak, retryAt: e.cooldownUntil });
        continue;
      }
      if (at !== null) { e.streak += 1; e.lastFireAt = at; }
      e.cooldownUntil = null;
      state.totalAllowed += 1;
      allowed.push(need);
    }
    return { allowed, suppressed, invalid: false };
  } catch { return passthrough; }
}
export function summarizeInspectSuppress(state) {
  try {
    if (!isObj(state) || !isObj(state.byKey)) return { keys: 0, totalAllowed: 0, totalSuppressed: 0, overflowDecisions: 0 };
    return { keys: Object.keys(state.byKey).length, totalAllowed: state.totalAllowed | 0, totalSuppressed: state.totalSuppressed | 0, overflowDecisions: state.overflowDecisions | 0 };
  } catch { return { keys: 0, totalAllowed: 0, totalSuppressed: 0, overflowDecisions: 0 }; }
}
export function runInspectSuppressSelfTests() {
  let pass = 0, fail = 0; const failures = [];
  const ok = (name, cond) => { if (cond) pass++; else { fail++; failures.push(name); } };
  const need = (scope, item) => ({ scope, item, fact: `${scope}.${item}`, via: "inspect_block_near" });
  const rec = (needs, at) => ({ needed: needs.length > 0, needs, skipped: [], planOk: false, at });
  const iron = () => need("source", "minecraft:iron_ore");
  { const s = createInspectSuppress(); const d = decideInspectSuppress(s, rec([iron()], 0)); ok("RS-01", d.allowed.length === 1 && s.byKey["source:minecraft:iron_ore"].streak === 1); }
  { const s = createInspectSuppress(); decideInspectSuppress(s, rec([iron()], 0)); decideInspectSuppress(s, rec([iron()], 5000)); const d = decideInspectSuppress(s, rec([iron()], 10000)); ok("RS-03", d.suppressed.length === 1 && d.suppressed[0].retryAt === 35000); }
  { const s = createInspectSuppress(); decideInspectSuppress(s, rec([iron()], 0)); const before = JSON.stringify(s); const d = decideInspectSuppress(s, null); ok("RS-11", d.invalid === true && JSON.stringify(s) === before); }
  return { pass, fail, failures };
}
