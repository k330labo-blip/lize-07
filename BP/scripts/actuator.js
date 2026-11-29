// actuator.js — PHASE2-G4 (cyc2621 draft): 移動最終段のアクチュエータ抽象化。
// nav (walkerStep/navTick) が出す pos 列を「どうやって体を動かすか」から分離する純粋核。
// 本モジュールは変換層と選択だけを持ち、実 Entity への速度付与は持たない:
// 速度側バックエンドは G1/G3 の実機判定が出るまで未接続 (backend=null) であり、
// 空の速度実装を「接続済み」と数えない (cyc2619 A03 §5-2 の留保)。
// 変換の設計条件は cyc2620 A04 §3 の実測3点 (スナップ tick 除外 / 中間窪みの平滑化 / y 除外)
// と tick 単位差分 (seg を跨いで積算しない) である。仕様の正は
// brain_parts/solutions/ground-move/DRAFT_PHASE2_G4_ACTUATOR.md §2。
export const ACTUATOR_MODES = Object.freeze(["teleport", "velocity"]);

export function createMoveConverter(opts = {}) {
  return { prevCmd: null, alpha: opts.alpha ?? 0.5, maxSpeed: opts.maxSpeed ?? Infinity };
}

// step: { pos:{x,y,z}|null, wpArrived:boolean, arrived:boolean }
// 戻り値の vy は常に null (y は変換対象外。段差・接地は物理/既存委譲の責務)。
export function convertStep(st, prevPos, step, dtSec) {
  if (!step || !step.pos || !prevPos) return { kind: "none", vx: null, vz: null, vy: null, rawSpeed: null, speed: null };
  if (step.wpArrived || step.arrived) { st.prevCmd = null; return { kind: step.arrived ? "arrived" : "snap", vx: null, vz: null, vy: null, rawSpeed: null, speed: null }; }
  if (!(dtSec > 0) || !Number.isFinite(dtSec)) return { kind: "invalid", vx: null, vz: null, vy: null, rawSpeed: null, speed: null };
  let rvx = (step.pos.x - prevPos.x) / dtSec;
  let rvz = (step.pos.z - prevPos.z) / dtSec;
  const rawSpeed = Math.hypot(rvx, rvz);
  if (rawSpeed > st.maxSpeed && rawSpeed > 0) { const k = st.maxSpeed / rawSpeed; rvx *= k; rvz *= k; }
  let vx = rvx, vz = rvz;
  if (st.prevCmd) { vx = st.prevCmd.vx + st.alpha * (rvx - st.prevCmd.vx); vz = st.prevCmd.vz + st.alpha * (rvz - st.prevCmd.vz); }
  st.prevCmd = { vx, vz };
  return { kind: "velocity", vx, vz, vy: null, rawSpeed, speed: Math.hypot(vx, vz) };
}

// 速度側バックエンドは未接続を明示する (中身を持たない。実測ゲート合格後に別ドラフトで差し替える)。
export function velocityBackend() { return null; }

export function selectActuator(mode) {
  if (mode === "velocity") return { kind: "velocity", backend: velocityBackend() };
  return { kind: "teleport", backend: null };
}
