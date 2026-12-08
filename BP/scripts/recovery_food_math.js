// v0.5.392: observed facts only; no clock-based recovery deadline.
export const RECOVERY_FOOD = Object.freeze({ LOCAL_RADIUS: 16, NO_PROGRESS_OBS: 3 });
export function recoveryFoodStage({ hpPct, inventoryKnown = false, food = false, scanKnown = false, source = null, danger = false, progressed = false, attempts = 0 } = {}) {
  if (!Number.isFinite(hpPct)) return { stage: "wait", reason: "hp_unknown" };
  if (hpPct >= 0.5) return { stage: "recovered", reason: "hp_recovered" };
  if (!inventoryKnown) return { stage: "wait", reason: "inventory_unknown" };
  if (food) return { stage: "eat", reason: "held_food" };
  if (!scanKnown) return { stage: "wait", reason: "sources_unknown" };
  if (source && hpPct >= 0.25 && !danger) return { stage: "fetch", reason: "observed_local_source" };
  if (progressed) return { stage: "wait", reason: "hp_or_action_progress" };
  if (!source && attempts >= RECOVERY_FOOD.NO_PROGRESS_OBS) return { stage: "stop", reason: "no_observed_food_no_hp_progress" };
  return { stage: "wait", reason: source ? "safety_preempts_food" : "no_observed_food" };
}
