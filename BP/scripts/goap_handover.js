// GOAP-STEPS-HANDOVER-01 (フェーズ3): 検証済み計画の第一手 (CRAFT / plain SMELT) を
// 既存 executor の leg 形へ変換する純粋核。判定と変換だけを行い、実行は main.js。
export const PLACE_HANDOVER_STATIONS = Object.freeze(["minecraft:crafting_table", "minecraft:furnace"]); // GOAP-STEPS-HANDOVER-02: 設置を受け渡す設備
export const HANDOVER_FRESH_MS = 6000; // P4_FRESH_MS と同値 (間引き5秒+余裕1秒)

export function parseFirstStep(a1) {
  try {
    if (!a1 || typeof a1.id !== "string" || !a1.id.includes(":")) return null;
    const kind = a1.id.slice(0, a1.id.indexOf(":"));
    const rest = a1.id.slice(a1.id.indexOf(":") + 1);
    // GOAP-STEPS-HANDOVER-02 (v0.5.303) 第2段: PLACE は設備 (作業台・かまど) に限って受け渡す。それ以外の PLACE と
    // GATHER/WITHDRAW/PICKUP/RECEIVE は従来どおり保留 (移動・探索を伴う手は既存の mission 経路が担う)。
    if (kind === "PLACE") {
      const station = rest;
      if (!PLACE_HANDOVER_STATIONS.includes(station)) return { deferred: "place_station_unsupported" };
      const pre = Array.isArray(a1.pre) ? a1.pre : [];
      const hasItem = pre.some((p) => p && p.fact === `inv.${station}` && p.op === ">=" && typeof p.value === "number" && p.value >= 1);
      const setsStation = (Array.isArray(a1.eff) ? a1.eff : []).some((e) => e && e.fact === `station.${station}` && e.set === true);
      if (!hasItem || !setsStation) return null;
      return { kind: "place", item: station, needs: { [station]: 1 }, need: 1, station };
    }
    if (kind === "GATHER" || kind === "WITHDRAW" || kind === "PICKUP" || kind === "RECEIVE")
      return { deferred: `kind_${kind.toLowerCase()}` };
    if (kind !== "CRAFT" && kind !== "SMELT") return null;
    if (kind === "SMELT" && rest.includes("@")) return { deferred: "smelt_variant" };
    const item = rest;
    if (!item.includes(":")) return null;
    const needs = {}; let station = null;
    for (const p of (Array.isArray(a1.pre) ? a1.pre : [])) {
      if (!p || typeof p.fact !== "string") return null;
      if (p.fact.startsWith("station.")) { station = p.fact.slice(8); continue; }
      if (p.fact === "fuel.burn") continue;
      if (!p.fact.startsWith("inv.") || p.op !== ">=" || typeof p.value !== "number") return null;
      needs[p.fact.slice(4)] = p.value;
    }
    let outAdd = 0;
    for (const e of (Array.isArray(a1.eff) ? a1.eff : [])) {
      if (e && e.fact === `inv.${item}` && typeof e.add === "number" && e.add > 0) outAdd += e.add;
    }
    if (!(outAdd > 0)) return null;
    return { kind: kind.toLowerCase(), item, needs, need: outAdd, station };
  } catch { return null; }
}

export function decideHandover({ plan, conjunction, adoptCalls, usedFor, now } = {}) {
  try {
    if (!plan || plan.ok !== true) return { allow: false, reason: "plan_not_ok" };
    const steps = Array.isArray(plan.steps) ? plan.steps : [];
    if (!steps.length) return { allow: false, reason: "no_first_step" };
    if (conjunction !== "allow") return { allow: false, reason: "gate_not_allow" };
    if (!(adoptCalls >= 2)) return { allow: false, reason: "adopt_calls_lt2" };
    if (typeof plan.at !== "number" || !Number.isFinite(plan.at) || typeof now !== "number" || now - plan.at > HANDOVER_FRESH_MS || now < plan.at) return { allow: false, reason: "stale" };
    if (usedFor && usedFor.at === plan.at && usedFor.sig === plan.sig) return { allow: false, reason: "already_consumed" };
    const leg = parseFirstStep(plan.a1);
    if (!leg) return { allow: false, reason: "first_step_unparsable" };
    if (leg.deferred) return { allow: false, reason: `deferred:${leg.deferred}` };
    if (!plan.a1 || plan.a1.id !== steps[0]) return { allow: false, reason: "a1_mismatch" };
    return { allow: true, leg, firstStep: steps[0] };
  } catch { return { allow: false, reason: "exception" }; }
}
