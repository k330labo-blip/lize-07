// goap_inspect_2c.js — Phase6 段2本体 (cyc2602設計・cyc2603統合): 2c (連続2回一致) 候補化と復帰の実消費の純粋核
// 裁定: C-1 bindKey=stepIndex+planOk / C-2 TTL 60秒(仮値・実機S0後見直し) /
//       C-3 必要回数2は R7_FREE_STREAK と数値連動のみ (状態は共有しない) /
//       C-4 候補化は単純形 (2回一致のみ) + F1-c 試行上限1回。unresolved 分離なし。
// 境界: import なし・時刻は引数由来のみ・入力不変・例外を投げない・永続化しない。
export const TWO_C_TTL_MS = 60000;
export const TWO_C_NEED_STREAK = 2; // C-3: suppress の R7_FREE_STREAK と数値連動のみ (SB-12 契約テストで担保。import はしない)
export const TWO_C_MAX_KEYS = 64;
const SCOPES = ["source", "chest", "station"];
function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
export function bindKeyOf(f) {
  try {
    if (!isObj(f) || typeof f.stepType !== "string" || !f.stepType || typeof f.stepTarget !== "string" || !f.stepTarget) return null;
    return `${f.missionId ?? "m"}|${f.stepIndex ?? 0}|${f.stepType}:${f.stepTarget}|planOk=${f.planOk ? 1 : 0}`;
  } catch { return null; }
}
export function keyOf2cNeed(need) {
  try {
    if (!isObj(need) || !SCOPES.includes(need.scope)) return null;
    const id = (typeof need.item === "string" && need.item) ? need.item
      : (typeof need.fact === "string" && need.fact) ? need.fact : null;
    return id ? `${need.scope}:${id}` : null;
  } catch { return null; }
}
export function createInspect2c() { return { byBindKey: Object.create(null) }; }
export function noteTwoCEval(state, rec) {
  const out = { candidates: [], streaks: {} };
  try {
    if (!isObj(state) || !isObj(state.byBindKey) || !isObj(rec) || typeof rec.bindKey !== "string" || !rec.bindKey) return out;
    const at = (typeof rec.at === "number" && Number.isFinite(rec.at)) ? rec.at : null;
    const keys = Array.isArray(rec.keys) ? rec.keys.filter((k) => typeof k === "string" && k) : [];
    const sup = new Set(Array.isArray(rec.suppressedKeys) ? rec.suppressedKeys : []);
    // presentKeys は受理のみ (P6-2C-RETURN-UNREACHABLE-01 是正): present は streak を戻さず加算対象。
  // 候補化の意味は「need が2回連続で確認された」ことであり、消費可否は takeReturnFor の有無で決まる。
  const pres = new Set(Array.isArray(rec.presentKeys) ? rec.presentKeys : []); void pres;
    let bucket = state.byBindKey[rec.bindKey];
    if (!bucket) bucket = state.byBindKey[rec.bindKey] = Object.create(null);
    // 連続の切断: 今回 keys に含まれない既存キーは streak を畳む (attempted は保持)
    for (const k of Object.keys(bucket)) {
      if (!keys.includes(k)) bucket[k].streak = 0;
    }
    for (const k of new Set(keys)) {
      let e = bucket[k];
      if (!e) {
        const total = Object.values(state.byBindKey).reduce((n, b) => n + Object.keys(b).length, 0);
        if (total >= TWO_C_MAX_KEYS) continue; // fail-closed: 候補化しない
        e = bucket[k] = { streak: 0, lastAt: null, attempted: false };
      }
      if (sup.has(k)) {
        if (at !== null && typeof e.lastAt === "number" && at - e.lastAt > TWO_C_TTL_MS) e.streak = 0;
        if (at !== null) e.lastAt = at; // STARVE-01: suppressed でも need の観測時刻は進める (TTL は最終観測基準)
        out.streaks[k] = e.streak; continue;
      }
      if (at !== null && typeof e.lastAt === "number" && at - e.lastAt > TWO_C_TTL_MS) e.streak = 0;
      e.streak += 1;
      if (at !== null) e.lastAt = at;
      out.streaks[k] = e.streak;
      if (e.streak >= TWO_C_NEED_STREAK && !e.attempted) {
        e.attempted = true;
        out.candidates.push({ key: k, bindKey: rec.bindKey, at });
      }
    }
    return out;
  } catch { return { candidates: [], streaks: {} }; }
}
export function isTwoCCandidate(state, bindKey, key) {
  try {
    if (!isObj(state) || !isObj(state.byBindKey)) return false;
    return !!state.byBindKey[bindKey]?.[key]?.attempted;
  } catch { return false; }
}
export function twoCStreakOf(state, bindKey, key) {
  try { return state?.byBindKey?.[bindKey]?.[key]?.streak ?? 0; } catch { return 0; }
}
export function applyReturnToFactStatus(factStatus, fact, rec) {
  try {
    if (!isObj(factStatus) || typeof fact !== "string" || !isObj(rec)) return null;
    if (rec.resultState !== "present") return null;
    const cur = factStatus[fact];
    if (!isObj(cur) || cur.status !== "unknown") return null;
    return { ...factStatus, [fact]: { status: "known", value: true, via: "inspect_return", key: typeof rec.key === "string" ? rec.key : null } };
  } catch { return null; }
}
export function runInspect2cSelfTests() {
  const out = [];
  const t = (name, cond) => out.push({ name, ok: !!cond });
  t("SB-01 bindKey step/planOk", bindKeyOf({ missionId: "m1", stepIndex: 1, stepType: "gather", stepTarget: "x", planOk: false }) !== bindKeyOf({ missionId: "m1", stepIndex: 2, stepType: "gather", stepTarget: "x", planOk: false }) && String(bindKeyOf({ stepIndex: 0, stepType: "gather", stepTarget: "x" })).startsWith("m|"));
  t("SB-12 numeric link value", TWO_C_NEED_STREAK === 2);
  const s = createInspect2c(); const bk = "m|0|gather:x|planOk=0"; const k = "source:x";
  noteTwoCEval(s, { bindKey: bk, keys: [k], suppressedKeys: [], presentKeys: [], at: 0 });
  const r2 = noteTwoCEval(s, { bindKey: bk, keys: [k], suppressedKeys: [], presentKeys: [], at: 5000 });
  t("SB-02 candidate on 2nd", r2.candidates.length === 1 && isTwoCCandidate(s, bk, k));
  t("SB-08 applyReturn", (() => { const fs = { f: { status: "unknown" } }; const o = applyReturnToFactStatus(fs, "f", { resultState: "present" }); return !!o && o.f.status === "known" && fs.f.status === "unknown"; })());
  return out;
}
