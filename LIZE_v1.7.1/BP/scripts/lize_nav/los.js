// lize_nav/los.js — Strict 3D DDA Line-of-Sight mining guard (zero wall-through breaking)

import { LOS_REACH } from "../config.js";
import { PASSABLE_RE, WATER_RE, AVOID_RE, hasAdjacentFluid } from "./blocks.js";

/**
 * Trace 3 vertical rays from eyePos to targetCell.
 * If occluded by a safe breakable block, returns { clear: false, occluder } so the bot breaks the front block first.
 */
export function resolveLineOfSightBreakCell(readId, eyePos, targetCell, opts = {}) {
  if (!readId || !eyePos || !targetCell) return { clear: false, blocked: true, reason: "invalid" };
  const tx = Math.floor(targetCell.x), ty = Math.floor(targetCell.y), tz = Math.floor(targetCell.z);
  const reach = opts.reach ?? LOS_REACH;
  const distCenter = Math.hypot(tx + 0.5 - eyePos.x, ty + 0.5 - eyePos.y, tz + 0.5 - eyePos.z);
  if (distCenter > reach + 0.4) {
    return { clear: false, blocked: true, reason: "out_of_reach" };
  }

  const samples = [
    [tx + 0.5, ty + 0.5, tz + 0.5],
    [tx + 0.5, ty + 0.82, tz + 0.5],
    [tx + 0.5, ty + 0.18, tz + 0.5],
  ];
  const underground = ty < 58;
  let firstBreakableOccluder = null;
  let sawProtected = false;

  for (const [sx, sy, sz] of samples) {
    const dx = sx - eyePos.x, dy = sy - eyePos.y, dz = sz - eyePos.z;
    const len = Math.hypot(dx, dy, dz) || 0.001;
    const step = 0.22;
    let occluded = false;
    for (let d = 0.22; d < len; d += step) {
      const px = Math.floor(eyePos.x + (dx / len) * d);
      const py = Math.floor(eyePos.y + (dy / len) * d);
      const pz = Math.floor(eyePos.z + (dz / len) * d);
      if (px === tx && py === ty && pz === tz) {
        return { clear: true, cell: { ...targetCell, x: tx, y: ty, z: tz } };
      }
      const id = readId(px, py, pz);
      if (!id || PASSABLE_RE.test(id) || WATER_RE.test(id)) continue;
      occluded = true;
      if (AVOID_RE.test(id) || (!opts?.ignoreFluidGuard && underground && hasAdjacentFluid(readId, px, py, pz, true))) {
        sawProtected = true;
      } else if (!firstBreakableOccluder) {
        firstBreakableOccluder = { x: px, y: py, z: pz, typeId: id };
      }
      break;
    }
    if (!occluded) {
      return { clear: true, cell: { ...targetCell, x: tx, y: ty, z: tz } };
    }
  }

  if (firstBreakableOccluder) {
    return { clear: false, occluder: firstBreakableOccluder };
  }
  return { clear: false, blocked: true, reason: sawProtected ? "protected_occluder" : "occluded" };
}
