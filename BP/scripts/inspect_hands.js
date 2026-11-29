// inspect_hands.js — Phase6 段2前提 C2 (cyc2599設計・cyc2600統合): INSPECT 実行手の知識表＋純粋判断核
// 設計の正: brain_parts/solutions/phase-cyc2599/DRAFT_P6_STAGE2_HANDS.md §2
// 境界: 判断核は純粋 (時刻を呼ばない・例外を投げない・入力不変)。実API束縛は main の runInspectHand。
// 段2の手は観測専用 (見に行って確定させる)。変更系 (引き出し/仕分け/設置) は GOAP leg/detour の既存経路が正。
import { WITHDRAW_RANGE } from "./withdraw.js";

export const HAND_DEFS = Object.freeze({
  inspect_block_near: Object.freeze({ scope: "source", kind: "observe_source", range: null, moves: false, writes: ["lastInspect"], candidateSource: null }),
  inspect_container: Object.freeze({ scope: "chest", kind: "observe_container", range: WITHDRAW_RANGE, moves: true, writes: ["recordContainer"], candidateSource: "containers" }),
  inspect_perc: Object.freeze({ scope: "station", kind: "observe_station", range: 32, moves: true, writes: ["recordWorkstation"], candidateSource: "workstations" }),
});

export function handForNeed(need) {
  try {
    if (!need || typeof need !== "object") return null;
    return HAND_DEFS[need.via] || null;
  } catch { return null; }
}

function dist3(a, b) {
  const dx = (a.x || 0) - (b.x || 0), dy = (a.y || 0) - (b.y || 0), dz = (a.z || 0) - (b.z || 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

// snap = { suppress: "allow"|"hold"|null, candidates: [{x,y,z,...}], selfPos }
// 返り値: {action:"run",hand,target} | {action:"move",hand,target} | {action:"skip",reason}
export function planInspectHand(need, snap) {
  try {
    const hand = handForNeed(need);
    if (!hand) return { action: "skip", reason: "bad_need" };
    if (snap && snap.suppress === "hold") return { action: "skip", reason: "suppressed", hand };
    if (hand.kind === "observe_source") return { action: "run", hand, target: null };
    const cands = Array.isArray(snap?.candidates) ? snap.candidates.filter((c) => c && Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z)) : [];
    if (!cands.length) return { action: "skip", reason: "no_candidate", hand };
    const self = snap?.selfPos;
    if (!self || !Number.isFinite(self.x)) return { action: "skip", reason: "no_selfpos", hand };
    let best = null, bestD = Infinity;
    for (const c of cands) { const d = dist3(self, { x: c.x + 0.5, y: c.y + 0.5, z: c.z + 0.5 }); if (d < bestD) { bestD = d; best = c; } }
    if (!best) return { action: "skip", reason: "no_candidate", hand };
    const range = typeof hand.range === "number" ? hand.range : 0;
    return bestD <= range ? { action: "run", hand, target: best } : { action: "move", hand, target: best };
  } catch { return { action: "skip", reason: "bad_need" }; }
}

export function runInspectHandsSelfTests() {
  const out = [];
  const t = (name, cond) => out.push({ name, ok: !!cond });
  const needC = { via: "inspect_container", scope: "chest", item: "minecraft:iron_ingot" };
  const needS = { via: "inspect_perc", scope: "station", item: "minecraft:furnace" };
  t("T1 handForNeed chest", handForNeed(needC)?.kind === "observe_container");
  t("T2 handForNeed station", handForNeed(needS)?.kind === "observe_station");
  t("T3 handForNeed unknown", handForNeed({ via: "nope" }) === null && handForNeed(null) === null);
  t("T4 no candidate skip", planInspectHand(needC, { candidates: [], selfPos: { x: 0, y: 64, z: 0 } }).reason === "no_candidate");
  t("T5 in-range run", planInspectHand(needC, { candidates: [{ x: 1, y: 64, z: 0 }], selfPos: { x: 0.5, y: 64.5, z: 0.5 } }).action === "run");
  t("T6 out-of-range move", planInspectHand(needC, { candidates: [{ x: 40, y: 64, z: 0 }], selfPos: { x: 0.5, y: 64.5, z: 0.5 } }).action === "move");
  t("T7 suppressed skip", planInspectHand(needC, { suppress: "hold", candidates: [{ x: 1, y: 64, z: 0 }], selfPos: { x: 0, y: 64, z: 0 } }).reason === "suppressed");
  t("T8 source run without candidates", planInspectHand({ via: "inspect_block_near", scope: "source", item: "minecraft:iron_ore" }, {}).action === "run");
  t("T9 station range 32 run", planInspectHand(needS, { candidates: [{ x: 20, y: 64, z: 0 }], selfPos: { x: 0.5, y: 64.5, z: 0.5 } }).action === "run");
  t("T10 bad need no throw", planInspectHand(null, null).action === "skip");
  return out;
}
