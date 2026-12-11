// lize_nav/executor.js — Step-by-step LIZE path execution, progress/limit-cycle stall detection, partial-path cap, and 2-tick move chaining

import { PASSABLE_RE, STICKY_CLEAR_RE } from "./blocks.js";
import { LIZE_NAV_CFG, advanceSearch, resetLizeNav } from "./pathfinder.js";
import { markMentalBlocked, recordHighway } from "../lize_core/trackers.js";

/**
 * Chain consecutive move waypoints immediately upon arrival inside the 2-tick motor.
 * Returns { chained: true, step } or { chained: false }.
 */
export function advanceMoveChain(st, botPos) {
  if (!st || !Array.isArray(st.path) || st.pathIdx >= st.path.length || !botPos) {
    return { chained: false };
  }
  const cur = st.path[st.pathIdx];
  if (cur?.act !== "move" || !cur.dest) return { chained: false };
  const hd = Math.hypot(botPos.x - cur.dest.x, botPos.z - cur.dest.z);
  const vd = Math.abs(botPos.y - cur.dest.y);
  if (hd > 0.55 || vd > 0.75) return { chained: false };
  if (st.pathIdx + 1 < st.path.length) {
    st.pathIdx++;
    const next = st.path[st.pathIdx];
    if (next?.act === "move" && next.dest) {
      return { chained: true, step: next };
    }
  }
  return { chained: true, step: null };
}

function goalDistanceMetric(goal, botPos) {
  if (typeof goal?.heuristic === "function") {
    const h = goal.heuristic(botPos.x, botPos.y, botPos.z);
    if (Number.isFinite(h)) return h;
  }
  if (Number.isFinite(goal?.x) && Number.isFinite(goal?.z)) {
    return Math.hypot(botPos.x - goal.x, botPos.z - goal.z);
  }
  return Infinity;
}

export function tickLizeNav(st, goal, params) {
  if (!st || !goal || !params?.botPos || !params?.readId) return { act: "none" };
  const { botPos, readId, isBanned = null, ownerId = "", dimId = "minecraft:overworld", nowMs = Date.now() } = params;
  const fx = Math.floor(botPos.x), fy = Math.floor(botPos.y), fz = Math.floor(botPos.z);
  const hasGoalCoords = Number.isFinite(goal.x) && Number.isFinite(goal.z);

  if (goal.isInGoal(fx, fy, fz)) {
    resetLizeNav(st);
    return { act: "arrived", goalKey: goal.key };
  }

  // 1a. Per-goal progress tracking (uses progressGoalKey so st.goalKey stays intact for advanceSearch)
  const curH = goalDistanceMetric(goal, botPos);
  if (st.progressGoalKey !== goal.key) {
    st.progressGoalKey = goal.key;
    st.bestGoalH = curH;
    st.lastProgressAt = nowMs;
    st.partialPathCount = 0;
  } else if (Number.isFinite(curH) && (!Number.isFinite(st.bestGoalH) || curH < st.bestGoalH - 0.4)) {
    st.bestGoalH = curH;
    st.lastProgressAt = nowMs;
    st.partialPathCount = 0;
  }

  // 1b. Goal-independent limit-cycle / narrow-box oscillation tracking
  if (!st.anchorPos || Math.hypot(botPos.x - st.anchorPos.x, botPos.y - st.anchorPos.y, botPos.z - st.anchorPos.z) > LIZE_NAV_CFG.LIMIT_CYCLE_RADIUS) {
    st.anchorPos = { x: botPos.x, y: botPos.y, z: botPos.z };
    st.anchorAt = nowMs;
  }

  // Check progress stall (no goal-distance improvement for PROGRESS_STALL_MS)
  if (!st.lastBreakKey && !st.lastPlaceKey && st.lastProgressAt > 0 && nowMs - st.lastProgressAt >= LIZE_NAV_CFG.PROGRESS_STALL_MS) {
    resetLizeNav(st);
    if (ownerId && hasGoalCoords) {
      markMentalBlocked(ownerId, dimId, goal.x, goal.y ?? fy, goal.z, nowMs);
    }
    return { act: "failed", reason: "progress_stall", goalKey: goal.key };
  }

  // Check limit-cycle stall (trapped within LIMIT_CYCLE_RADIUS even if goals oscillate)
  if (!st.lastBreakKey && !st.lastPlaceKey && st.anchorAt > 0 && nowMs - st.anchorAt >= LIZE_NAV_CFG.LIMIT_CYCLE_MS) {
    resetLizeNav(st);
    if (ownerId && hasGoalCoords) {
      markMentalBlocked(ownerId, dimId, goal.x, goal.y ?? fy, goal.z, nowMs);
    }
    return { act: "failed", reason: "limit_cycle_stall", goalKey: goal.key };
  }

  for (const [dx, dy, dz] of [[0, 0, 0], [0, 1, 0]]) {
    const cx = fx + dx, cy = fy + dy, cz = fz + dz;
    const cell = { x: cx, y: cy, z: cz };
    if (isBanned && isBanned(cell)) continue;
    const sid = readId(cx, cy, cz);
    if (sid && STICKY_CLEAR_RE.test(sid)) {
      const sk = `sticky:${cx},${cy},${cz}`;
      if (st.lastBreakKey !== sk) {
        st.lastBreakKey = sk;
        st.breakStartedAt = nowMs;
      } else if (nowMs - st.breakStartedAt >= LIZE_NAV_CFG.BREAK_STALL_MS) {
        st.lastBreakKey = "";
        continue;
      }
      return { act: "break", mv: "StickyClear", cell: { x: cx, y: cy, z: cz, typeId: sid } };
    }
  }

  // 2. Partial-path frontier exhaustion cap (prevent silent infinite replan loop)
  if (st.goalKey === goal.key && st.pathIdx >= st.path.length && st.search && st.search.done) {
    const movedSinceSearch = Math.hypot(fx - st.search.sx, fy - st.search.sy, fz - st.search.sz);
    if (movedSinceSearch >= 1.5) {
      st.partialPathCount = (st.partialPathCount || 0) + 1;
      if (st.partialPathCount >= LIZE_NAV_CFG.MAX_PARTIAL_PATH_REPLAN) {
        resetLizeNav(st);
        if (ownerId && hasGoalCoords) {
          markMentalBlocked(ownerId, dimId, goal.x, goal.y ?? fy, goal.z, nowMs);
        }
        return { act: "failed", reason: "partial_path_limit", goalKey: goal.key };
      }
      st.search = null;
      st.path = [];
      st.pathIdx = 0;
    } else {
      resetLizeNav(st);
      if (ownerId && hasGoalCoords) {
        markMentalBlocked(ownerId, dimId, goal.x, goal.y ?? fy, goal.z, nowMs);
      }
      return { act: "failed", reason: "no_path", goalKey: goal.key };
    }
  }

  if (st.goalKey !== goal.key || st.pathIdx >= st.path.length || (st.search && !st.search.done)) {
    const res = advanceSearch(st, goal, params);
    if (res.status === "no_path" && st.path.length === 0) {
      if (ownerId && hasGoalCoords) {
        markMentalBlocked(ownerId, dimId, goal.x, goal.y ?? fy, goal.z, nowMs);
      }
      resetLizeNav(st);
      return { act: "failed", reason: "no_path", goalKey: goal.key };
    }
  }

  while (st.pathIdx < st.path.length) {
    const step = st.path[st.pathIdx];
    if (step.act === "move" && step.dest) {
      st.lastBreakKey = "";
      st.lastPlaceKey = "";
      const hd = Math.hypot(botPos.x - step.dest.x, botPos.z - step.dest.z);
      const vd = Math.abs(botPos.y - step.dest.y);
      if (hd <= 0.55 && vd <= 0.75) {
        if (ownerId) recordHighway(ownerId, dimId, step.dest, nowMs);
        st.pathIdx++;
        st.nodeMovedAt = nowMs;
        continue;
      }
      // Local stuck-on-wall timer (separate from goal-progress timer so oscillation cannot defeat progress stall)
      if (!st.lastNodePos || Math.hypot(botPos.x - st.lastNodePos.x, botPos.y - st.lastNodePos.y, botPos.z - st.lastNodePos.z) >= 0.25) {
        st.lastNodePos = { x: botPos.x, y: botPos.y, z: botPos.z };
        st.nodeMovedAt = nowMs;
      } else if (nowMs - (st.nodeMovedAt || nowMs) >= LIZE_NAV_CFG.NODE_STALL_MS) {
        const fk = `${fx},${fy},${fz}|${goal.key}`;
        const fc = (st.failCounts.get(fk) || 0) + 1;
        st.failCounts.set(fk, fc);
        st.nodeMovedAt = nowMs;
        st.search = null;
        st.path = [];
        st.pathIdx = 0;
        if (fc >= LIZE_NAV_CFG.FAIL_FAST_LIMIT) {
          if (ownerId && hasGoalCoords) {
            markMentalBlocked(ownerId, dimId, goal.x, goal.y ?? fy, goal.z, nowMs);
          }
          return { act: "failed", reason: "fail_fast", goalKey: goal.key };
        }
        return { act: "replan", goalKey: goal.key };
      }
      return step;
    }

    if (step.act === "break" && step.cell) {
      st.lastPlaceKey = "";
      const curId = readId(step.cell.x, step.cell.y, step.cell.z);
      if (!curId || PASSABLE_RE.test(curId)) {
        st.lastBreakKey = "";
        st.lastProgressAt = nowMs;
        st.nodeMovedAt = nowMs;
        st.anchorAt = nowMs;
        st.pathIdx++;
        st.search = null;
        continue;
      }
      if (isBanned && isBanned(step.cell)) {
        const fk = `b:${step.cell.x},${step.cell.y},${step.cell.z}|${goal.key}`;
        const fc = (st.failCounts.get(fk) || 0) + 1;
        st.failCounts.set(fk, fc);
        st.search = null;
        st.path = [];
        st.pathIdx = 0;
        st.lastBreakKey = "";
        if (fc >= LIZE_NAV_CFG.FAIL_FAST_LIMIT) {
          return { act: "failed", reason: "fail_fast", cell: step.cell, goalKey: goal.key };
        }
        return { act: "replan", cell: step.cell, goalKey: goal.key };
      }
      const bk = `${step.cell.x},${step.cell.y},${step.cell.z}`;
      if (st.lastBreakKey !== bk) {
        st.lastBreakKey = bk;
        st.breakStartedAt = nowMs;
      } else if (nowMs - st.breakStartedAt >= LIZE_NAV_CFG.BREAK_STALL_MS) {
        const fk = `b:${bk}|${goal.key}`;
        const fc = (st.failCounts.get(fk) || 0) + 1;
        st.failCounts.set(fk, fc);
        st.search = null;
        st.path = [];
        st.pathIdx = 0;
        st.lastBreakKey = "";
        st.nodeMovedAt = nowMs;
        if (fc >= LIZE_NAV_CFG.FAIL_FAST_LIMIT) {
          if (ownerId && hasGoalCoords) {
            markMentalBlocked(ownerId, dimId, goal.x, goal.y ?? fy, goal.z, nowMs);
          }
          return { act: "failed", reason: "break_stall", cell: step.cell, goalKey: goal.key };
        }
        return { act: "replan", cell: step.cell, goalKey: goal.key };
      }
      return step;
    }

    if (step.act === "place" && step.place) {
      st.lastBreakKey = "";
      const curId = readId(step.place.x, step.place.y, step.place.z);
      if (curId && !PASSABLE_RE.test(curId)) {
        st.lastPlaceKey = "";
        st.lastProgressAt = nowMs;
        st.nodeMovedAt = nowMs;
        st.anchorAt = nowMs;
        st.pathIdx++;
        continue;
      }
      const pk = `${step.place.x},${step.place.y},${step.place.z}`;
      if (st.lastPlaceKey !== pk) {
        st.lastPlaceKey = pk;
        st.placeStartedAt = nowMs;
      } else if (nowMs - st.placeStartedAt >= LIZE_NAV_CFG.PLACE_STALL_MS) {
        const fk = `p:${pk}|${goal.key}`;
        const fc = (st.failCounts.get(fk) || 0) + 1;
        st.failCounts.set(fk, fc);
        st.search = null;
        st.path = [];
        st.pathIdx = 0;
        st.lastPlaceKey = "";
        st.nodeMovedAt = nowMs;
        if (fc >= LIZE_NAV_CFG.FAIL_FAST_LIMIT) {
          return { act: "failed", reason: "place_stall", goalKey: goal.key };
        }
        return { act: "replan", goalKey: goal.key };
      }
      return step;
    }

    st.pathIdx++;
  }

  if (st.search && st.search.done) {
    const movedSinceSearch = Math.hypot(fx - st.search.sx, fy - st.search.sy, fz - st.search.sz);
    if (movedSinceSearch >= 1.5) {
      st.partialPathCount = (st.partialPathCount || 0) + 1;
      if (st.partialPathCount >= LIZE_NAV_CFG.MAX_PARTIAL_PATH_REPLAN) {
        resetLizeNav(st);
        if (ownerId && hasGoalCoords) {
          markMentalBlocked(ownerId, dimId, goal.x, goal.y ?? fy, goal.z, nowMs);
        }
        return { act: "failed", reason: "partial_path_limit", goalKey: goal.key };
      }
      st.search = null;
      st.path = [];
      st.pathIdx = 0;
      return { act: "replan", goalKey: goal.key };
    }
    resetLizeNav(st);
    return { act: "failed", reason: "no_path", goalKey: goal.key };
  }
  return { act: "replan", goalKey: goal.key };
}
