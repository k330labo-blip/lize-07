// goap_inspect_return.js — Phase6 段2前提 (cyc2599設計・cyc2600統合 P-R1): inspect結果の計画復帰レコード純粋核
// 設計の正: brain_parts/solutions/phase-cyc2599/DRAFT_P6_STAGE2_RETURN.md §2.3
// 境界: import なし・時刻は引数由来のみ・入力不変・例外を投げない・永続化しない。
// F1-b: state が present の結果だけを「新しい fact」として記録する (unknown は記録しない)。
// F1-d: 復帰レコードは消費1回限り。planAt が結果より古い計画へは渡さない (誤復帰防止)。
// 本核は記録と消費のみ。factStatus への上書き (P-R3) は 2c 契約の裁定確定後に別単位で入れる。
const SCOPES = ["source", "chest", "station"];
function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }

// キー導出は agg (keyOf) / suppress (keyOfNeed) と同一規則: `${scope}:${item||fact}`
// §3.5: 3者一致は契約テスト (tests/test_p6_stage2_returnpath_cyc2599.mjs の B1 電池拡張) で機械担保する。
export function keyOfInspectNeed(need) {
  try {
    if (!isObj(need) || !SCOPES.includes(need.scope)) return null;
    const id = (typeof need.item === "string" && need.item) ? need.item
      : (typeof need.fact === "string" && need.fact) ? need.fact : null;
    return id ? `${need.scope}:${id}` : null;
  } catch { return null; }
}

export function createInspectReturn() {
  return { byKey: Object.create(null) };
}

export function noteInspectResult(state, rec) {
  try {
    if (!isObj(state) || !isObj(state.byKey) || !isObj(rec)) return { recorded: false, why: "bad_args" };
    if (typeof rec.key !== "string" || !rec.key) return { recorded: false, why: "bad_key" };
    if (rec.resultState !== "present") return { recorded: false, why: "no_new_fact" }; // F1-b
    const prevEntry = state.byKey[rec.key];
  state.byKey[rec.key] = {
      resultState: "present",
      source: typeof rec.source === "string" ? rec.source : null,
      confidence: (typeof rec.confidence === "number" && Number.isFinite(rec.confidence)) ? rec.confidence : 0,
      at: (typeof rec.at === "number" && Number.isFinite(rec.at)) ? rec.at : null,
      planAt: (typeof rec.planAt === "number" && Number.isFinite(rec.planAt)) ? rec.planAt : null,
      consumed: !!(prevEntry && prevEntry.consumed), // F1-d: 再記録で消費済みを巻き戻さない (P6-2C-RETURN-UNREACHABLE-01)
    };
    return { recorded: true };
  } catch { return { recorded: false, why: "bad_args" }; }
}

export function takeReturnFor(state, key, planAt) {
  try {
    if (!isObj(state) || !isObj(state.byKey) || typeof key !== "string") return null;
    const e = state.byKey[key];
    if (!e || e.consumed) return null;
    // 結果より後に作られた計画の評価でのみ消費する (古い計画への誤復帰防止)
    if (typeof planAt === "number" && Number.isFinite(planAt) && typeof e.planAt === "number" && planAt < e.planAt) return null;
    if (typeof planAt === "number" && Number.isFinite(planAt) && typeof e.at === "number" && planAt < e.at) return null;
    e.consumed = true;
    return { key, resultState: e.resultState, source: e.source, confidence: e.confidence, at: e.at, planAt: e.planAt };
  } catch { return null; }
}

export function runInspectReturnSelfTests() {
  const out = [];
  const t = (name, cond) => out.push({ name, ok: !!cond });
  const s = createInspectReturn();
  t("RT-01a present recorded", noteInspectResult(s, { key: "source:minecraft:iron_ore", resultState: "present", source: "scan", confidence: 1, at: 1000, planAt: 900 }).recorded === true);
  t("RT-01b take once", !!takeReturnFor(s, "source:minecraft:iron_ore", 1100));
  t("RT-01c second take null (F1-d)", takeReturnFor(s, "source:minecraft:iron_ore", 1200) === null);
  const s2 = createInspectReturn();
  t("RT-02 unknown not recorded (F1-b)", noteInspectResult(s2, { key: "source:x", resultState: "unknown", at: 1, planAt: 0 }).why === "no_new_fact" && takeReturnFor(s2, "source:x", 10) === null);
  const s3 = createInspectReturn();
  noteInspectResult(s3, { key: "chest:minecraft:iron_ingot", resultState: "present", at: 2000, planAt: 1900 });
  t("RT-03 stale planAt rejected", takeReturnFor(s3, "chest:minecraft:iron_ingot", 1500) === null);
  t("RT-03b fresh planAt accepted", !!takeReturnFor(s3, "chest:minecraft:iron_ingot", 2100));
  t("RT-09a key item", keyOfInspectNeed({ scope: "chest", item: "minecraft:iron_ingot" }) === "chest:minecraft:iron_ingot");
  t("RT-09b key fact fallback", keyOfInspectNeed({ scope: "source", fact: "minecraft:coal_ore" }) === "source:minecraft:coal_ore");
  t("RT-09c key bad scope", keyOfInspectNeed({ scope: "nope", item: "x" }) === null);
  t("RT-10 no throw on garbage", (() => { try { noteInspectResult(null, null); takeReturnFor(null, null, null); keyOfInspectNeed(42); return true; } catch { return false; } })());
  return out;
}
