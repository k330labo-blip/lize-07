// GATHER-PROGRESS-BLIND-01 (cyc2593): gather相の汎用進捗ベクトル純粋核
export function gatherSnapOf(input) {
  const s = input || {};
  const hw = s.hw && typeof s.hw === "object" ? s.hw : {};
  let hwSum = 0; for (const k of Object.keys(hw)) { const v = hw[k]; if (Number.isFinite(v) && v > 0) hwSum += v; }
  return { idx: s.idx ?? -1, step: s.step ?? -1, have: s.have || 0, banked: s.banked || 0, doneSteps: s.doneSteps || 0, hwSum, breakAt: s.breakAt || 0, tSteps: s.tSteps || 0, sK: Number.isFinite(s.sK) ? s.sK : -1, workLeft: Number.isFinite(s.workLeft) ? s.workLeft : null };
}
export function gatherProgressLayers(prev, cur) {
  if (!prev || !cur) return { l1: false, l2: false, l3: false, any: false };
  const l1 = cur.idx > prev.idx || cur.step > prev.step || cur.have > prev.have || cur.banked > prev.banked || cur.doneSteps > prev.doneSteps;
  const l2 = cur.hwSum > prev.hwSum;
  const l3 = cur.breakAt > prev.breakAt || cur.tSteps > prev.tSteps || cur.sK > prev.sK || (prev.workLeft !== null && cur.workLeft !== null && cur.workLeft < prev.workLeft);
  return { l1, l2, l3, any: l1 || l2 || l3 };
}
export function closureHighWater(prevHw, inv, closureItems) {
  const hw = { ...(prevHw || {}) };
  const invMap = inv || {};
  for (const item of closureItems || []) { if (typeof item !== "string" || !item) continue; const n = invMap[item] || 0; if (n > (hw[item] || 0)) hw[item] = n; }
  let sum = 0; for (const k of Object.keys(hw)) sum += hw[k] || 0;
  return { hw, sum };
}
export function l3CapExceeded(now, l1l2At, capMs) {
  if (!Number.isFinite(now) || !Number.isFinite(l1l2At) || !Number.isFinite(capMs) || capMs <= 0) return false;
  return now - l1l2At > capMs;
}
