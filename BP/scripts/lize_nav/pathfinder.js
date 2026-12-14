// lize_nav/pathfinder.js — Time-sliced 3D A* with all 10 LIZE movements & live near-field world access

import {
  B_AIR, B_SOLID, B_WATER, B_AVOID,
  classifyBlock, breakCost, hasAdjacentFluid, isUnbreakable, isActivePortalFrame,
} from "./blocks.js";
import {
  MM_UNKNOWN, MM_AIR, MM_WATER, MM_HAZARD,
  getMentalCell, recordMentalBlock,
  getDynamicEntityHazardCost, getCrowdPenalty, getHighwayDiscount,
} from "../lize_core/trackers.js";

export const LIZE_NAV_CFG = Object.freeze({
  MAX_NODES_PER_TICK: 100,
  MAX_TOTAL_NODES: 480,
  MAX_SEARCH_RADIUS: 24,
  MAX_FALL_HEIGHT: 3,
  NODE_STALL_MS: 2000,
  BREAK_STALL_MS: 2500,
  PLACE_STALL_MS: 2500,
  FAIL_FAST_LIMIT: 2,
  PROGRESS_STALL_MS: 4000,
  LIMIT_CYCLE_MS: 5000,
  LIMIT_CYCLE_RADIUS: 2.2,
  MAX_PARTIAL_PATH_REPLAN: 3,
});

const CARDINAL_4 = Object.freeze([[1, 0], [-1, 0], [0, 1], [0, -1]]);
const DIAGONAL_4 = Object.freeze([[1, 1], [1, -1], [-1, 1], [-1, -1]]);

function makeWorldAccessor(readId, ownerId, dimId, nowMs, origin = null) {
  const local = new Map();
  const mmToB = (mc) => (mc === MM_AIR ? B_AIR : mc === MM_WATER ? B_WATER : mc === MM_HAZARD ? B_AVOID : B_SOLID);
  return {
    raw(x, y, z) {
      const k = `${x},${y},${z}`;
      const hit = local.get(k);
      if (hit && hit.id !== null) return hit.id;
      let id = null;
      try { id = readId(x, y, z) || null; } catch {}
      if (ownerId && id !== null) recordMentalBlock(ownerId, dimId, x, y, z, id, nowMs);
      const st = classifyBlock(id);
      local.set(k, { id, st });
      return id;
    },
    state(x, y, z) {
      const k = `${x},${y},${z}`;
      if (local.has(k)) return local.get(k).st;
      const nearOrigin = origin
        && Math.abs(x - origin.x) <= 4
        && Math.abs(y - origin.y) <= 4
        && Math.abs(z - origin.z) <= 4;
      if (ownerId && !nearOrigin) {
        const mc = getMentalCell(ownerId, dimId, x, y, z);
        if (mc !== MM_UNKNOWN) {
          const st = mmToB(mc);
          local.set(k, { id: null, st });
          return st;
        }
      }
      let id = null;
      try { id = readId(x, y, z) || null; } catch {}
      if (ownerId && id !== null) recordMentalBlock(ownerId, dimId, x, y, z, id, nowMs);
      const st = classifyBlock(id);
      local.set(k, { id, st });
      return st;
    },
    hasAdjFluid(x, y, z, checkWater = true) {
      return hasAdjacentFluid((ax, ay, az) => {
        const k = `${ax},${ay},${az}`;
        if (local.has(k) && local.get(k).id !== null) return local.get(k).id;
        return this.raw(ax, ay, az);
      }, x, y, z, checkWater);
    },
  };
}

export function createLizeNavState() {
  return {
    goalKey: "",
    goal: null,
    search: null,
    path: [],
    pathIdx: 0,
    lastNodePos: null,
    nodeMovedAt: 0,
    lastProgressAt: 0,
    progressGoalKey: "",
    bestGoalH: Infinity,
    partialPathCount: 0,
    anchorPos: null,
    anchorAt: 0,
    lastBreakKey: "",
    breakStartedAt: 0,
    lastPlaceKey: "",
    placeStartedAt: 0,
    failCounts: new Map(),
  };
}

export function resetLizeNav(st) {
  if (!st) return;
  st.goalKey = "";
  st.goal = null;
  st.search = null;
  st.path = [];
  st.pathIdx = 0;
  st.lastNodePos = null;
  st.nodeMovedAt = 0;
  st.lastProgressAt = 0;
  st.progressGoalKey = "";
  st.bestGoalH = Infinity;
  st.partialPathCount = 0;
  st.anchorPos = null;
  st.anchorAt = 0;
  st.lastBreakKey = "";
  st.breakStartedAt = 0;
  st.lastPlaceKey = "";
  st.placeStartedAt = 0;
}

function initTimeSlicedSearch(sx, sy, sz, goal) {
  const key = `${sx},${sy},${sz}`;
  const h0 = goal.heuristic(sx, sy, sz);
  const root = { x: sx, y: sy, z: sz, key, g: 0, f: h0, parent: null, step: null };
  return {
    sx, sy, sz,
    open: [root],
    bestG: new Map([[key, 0]]),
    closed: new Set(),
    bestNode: root,
    bestH: h0,
    expanded: 0,
    done: false,
  };
}

function reconstructPath(node) {
  const steps = [];
  let p = node;
  while (p && p.parent) {
    if (p.step) steps.push(p.step);
    p = p.parent;
  }
  steps.reverse();
  return steps;
}

export function alignPathIdx(path, botPos) {
  if (!Array.isArray(path) || path.length === 0 || !botPos) return 0;
  let bestIdx = 0, bestD = Infinity;
  for (let i = 0; i < path.length; i++) {
    const s = path[i];
    if (s?.act !== "move" || !s.dest) continue;
    const d = Math.hypot(s.dest.x - botPos.x, (s.dest.y - botPos.y) * 1.4, s.dest.z - botPos.z);
    if (d < bestD) { bestD = d; bestIdx = i; }
  }
  if (bestD <= 1.6) {
    const cur = path[bestIdx];
    const hd = Math.hypot(cur.dest.x - botPos.x, cur.dest.z - botPos.z);
    const vd = Math.abs(cur.dest.y - botPos.y);
    if (hd <= 0.55 && vd <= 0.75 && bestIdx + 1 < path.length) return bestIdx + 1;
    return bestIdx;
  }
  return 0;
}

/**
 * Advance time-sliced 3D A* with all 10 LIZE movements:
 *   1. Traverse, 2. Diagonal, 3. Ascend, 4. Descend, 5. Parkour (1-block gap),
 *   6. Swim, 7. SwimUp (waterfall climb), 8. ShoreClimb, 9. Pillar / Bridge, 10. WallBreach / StairDigDown
 */
export function advanceSearch(st, goal, params) {
  const {
    readId,
    botPos,
    pickLevel = 1,
    allowDig = true,
    allowPlace = false,
    scaffoldItem = null,
    isBanned = null,
    ownerId = "",
    dimId = "minecraft:overworld",
    botId = "",
    nowMs = Date.now(),
    maxPerTick = LIZE_NAV_CFG.MAX_NODES_PER_TICK,
    maxTotal = LIZE_NAV_CFG.MAX_TOTAL_NODES,
  } = params;

  const sx = Math.floor(botPos.x), sy = Math.floor(botPos.y), sz = Math.floor(botPos.z);
  if (!st.search || st.goalKey !== goal.key) {
    st.goalKey = goal.key;
    st.goal = goal;
    st.search = initTimeSlicedSearch(sx, sy, sz, goal);
    st.path = [];
    st.pathIdx = 0;
  }
  const s = st.search;
  if (s.done) return { status: st.path.length ? "ready" : "no_path", expanded: s.expanded };

  const acc = makeWorldAccessor(readId, ownerId, dimId, nowMs, { x: sx, y: sy, z: sz });
  const keyOf = (x, y, z) => `${x},${y},${z}`;
  const isNether = String(dimId).includes("nether");

  const canSafeBreak = (x, y, z) => {
    if (!allowDig) return false;
    if (isBanned && isBanned({ x, y, z })) return false;
    if (acc.state(x, y, z) !== B_SOLID) return false;
    const rawId = acc.raw(x, y, z);
    if (isUnbreakable(rawId)) return false;
    if ((y < 58 || isNether) && acc.hasAdjFluid(x, y, z, !isNether)) return false;
    return true;
  };

  let tickExpanded = 0;
  while (s.open.length > 0 && tickExpanded < maxPerTick && s.expanded < maxTotal) {
    let bi = 0;
    for (let i = 1; i < s.open.length; i++) {
      if (s.open[i].f < s.open[bi].f) bi = i;
    }
    const cur = s.open[bi];
    s.open[bi] = s.open[s.open.length - 1];
    s.open.pop();

    if (s.closed.has(cur.key)) continue;
    s.closed.add(cur.key);
    s.expanded++;
    tickExpanded++;

    const ch = goal.heuristic(cur.x, cur.y, cur.z);
    if (ch < s.bestH && cur.parent) { s.bestH = ch; s.bestNode = cur; }
    if (goal.isInGoal(cur.x, cur.y, cur.z)) { s.bestNode = cur; s.done = true; break; }

    const pushEdge = (tx, ty, tz, baseCost, step) => {
      if (Math.abs(tx - s.sx) > LIZE_NAV_CFG.MAX_SEARCH_RADIUS || Math.abs(tz - s.sz) > LIZE_NAV_CFG.MAX_SEARCH_RADIUS) return;
      if (Math.abs(ty - s.sy) > 12) return;
      const tk = keyOf(tx, ty, tz);
      if (s.closed.has(tk)) return;
      const crowd = getCrowdPenalty(ownerId, dimId, botId, tx, ty, tz, nowMs);
      const entHaz = getDynamicEntityHazardCost(ownerId, dimId, botId, tx, ty, tz, nowMs);
      const disc = getHighwayDiscount(ownerId, dimId, tx, ty, tz, nowMs);
      const ng = cur.g + Math.max(0.5, baseCost + crowd + entHaz - disc);
      const prev = s.bestG.get(tk);
      if (prev !== undefined && ng >= prev) return;
      s.bestG.set(tk, ng);
      s.open.push({ x: tx, y: ty, z: tz, key: tk, g: ng, f: ng + goal.heuristic(tx, ty, tz), parent: cur, step });
    };

    const curFeet = acc.state(cur.x, cur.y, cur.z);
    const curHead = acc.state(cur.x, cur.y + 1, cur.z);
    const curInWater = curFeet === B_WATER || curHead === B_WATER;

    // 7. SwimUp (waterfall & underwater surface climb)
    if (curInWater) {
      const u1 = acc.state(cur.x, cur.y + 1, cur.z);
      const u2 = acc.state(cur.x, cur.y + 2, cur.z);
      if ((u1 === B_WATER || u1 === B_AIR) && (u2 === B_WATER || u2 === B_AIR)) {
        pushEdge(cur.x, cur.y + 1, cur.z, 1.2, { mv: "SwimUp", act: "move", dest: { x: cur.x + 0.5, y: cur.y + 1, z: cur.z + 0.5 }, jump: true });
      }
    }

    const breakCostAt = (bx, by, bz, id) => {
      if (isActivePortalFrame(acc.raw, bx, by, bz)) return Infinity;
      return breakCost(id, pickLevel);
    };

    // 9a. Pillar (1 block straight up)
    if (allowPlace && scaffoldItem && !curInWater && (acc.state(cur.x, cur.y - 1, cur.z) === B_SOLID || acc.state(cur.x, cur.y - 1, cur.z) === B_AVOID)) {
      const u2 = acc.state(cur.x, cur.y + 2, cur.z);
      if (u2 === B_AIR) {
        pushEdge(cur.x, cur.y + 1, cur.z, 5.2, { mv: "Pillar", act: "place", place: { x: cur.x, y: cur.y, z: cur.z }, item: scaffoldItem, dest: { x: cur.x + 0.5, y: cur.y + 1, z: cur.z + 0.5 } });
      } else if (canSafeBreak(cur.x, cur.y + 2, cur.z)) {
        const idU2 = acc.raw(cur.x, cur.y + 2, cur.z);
        const bc = breakCostAt(cur.x, cur.y + 2, cur.z, idU2);
        if (Number.isFinite(bc)) {
          pushEdge(cur.x, cur.y + 1, cur.z, 5.2 + bc, { mv: "Pillar", act: "break", cell: { x: cur.x, y: cur.y + 2, z: cur.z, typeId: idU2 } });
        }
      }
    }

    for (const [dx, dz] of CARDINAL_4) {
      const nx = cur.x + dx, nz = cur.z + dz;
      const sFoot = acc.state(nx, cur.y, nz);
      const sHead = acc.state(nx, cur.y + 1, nz);
      const sFloor = acc.state(nx, cur.y - 1, nz);

      // 6. Swim (separate submerged dive, flowing water, and calm surface swim)
      if (sFoot === B_WATER && (sHead === B_WATER || sHead === B_AIR)) {
        const rawFoot = acc.raw(nx, cur.y, nz) || "";
        const flowing = /flowing_water/.test(rawFoot);
        const swimCost = sHead === B_WATER ? 8.0 : (flowing ? 6.0 : 3.5);
        pushEdge(nx, cur.y, nz, swimCost, { mv: "Swim", act: "move", dest: { x: nx + 0.5, y: cur.y, z: nz + 0.5 }, jump: true });
      }

      const isGoalPortal = (px, py, pz) => {
        if (!goal.isInGoal(px, py, pz)) return false;
        const rid = acc.raw(px, py, pz);
        return rid === "minecraft:portal" || rid === "minecraft:end_portal";
      };
      const portalTraverse = isGoalPortal(nx, cur.y, nz);
      const portalHeadOk = portalTraverse && (sHead === B_AIR || acc.raw(nx, cur.y + 1, nz) === "minecraft:portal" || acc.raw(nx, cur.y + 1, nz) === "minecraft:end_portal");

      // 1. Traverse, 4. Descend, 5. Parkour (1-block gap), 9b. Bridge
      if ((sFoot === B_AIR && sHead === B_AIR) || (portalTraverse && portalHeadOk)) {
        if (sFloor === B_SOLID) {
          pushEdge(nx, cur.y, nz, 1.0, { mv: "Traverse", act: "move", dest: { x: nx + 0.5, y: cur.y, z: nz + 0.5 }, jump: false });
        } else if (sFloor === B_WATER) {
          // SwimEnter: step down 1 block from bank onto water surface (cur.y - 1)
          pushEdge(nx, cur.y - 1, nz, 3.2, { mv: "SwimEnter", act: "move", dest: { x: nx + 0.5, y: cur.y - 1, z: nz + 0.5 }, jump: false });
        } else {
          // Safe descend <= 3m
          let landedY = null;
          if (sFloor === B_AIR) {
            for (let drop = 1; drop <= LIZE_NAV_CFG.MAX_FALL_HEIGHT; drop++) {
              const fy = cur.y - drop;
              const fl = acc.state(nx, fy - 1, nz);
              if (fl === B_AVOID) break;
              if (fl === B_SOLID || fl === B_WATER) { landedY = fy; break; }
              if (acc.state(nx, fy, nz) !== B_AIR) break;
            }
          }
          if (landedY !== null) {
            pushEdge(nx, landedY, nz, 1.15 + (cur.y - landedY) * 0.35, { mv: "Descend", act: "move", dest: { x: nx + 0.5, y: landedY, z: nz + 0.5 }, jump: false });
          } else {
            // 5. Parkour 1-block gap jump (over air, water, or lava pit; landing cell must be B_SOLID)
            const px = cur.x + dx * 2, pz = cur.z + dz * 2;
            if (!curInWater && acc.state(cur.x, cur.y - 1, cur.z) === B_SOLID
              && acc.state(cur.x, cur.y + 2, cur.z) === B_AIR
              && acc.state(nx, cur.y + 2, nz) === B_AIR
              && acc.state(px, cur.y, pz) === B_AIR
              && acc.state(px, cur.y + 1, pz) === B_AIR
              && acc.state(px, cur.y - 1, pz) === B_SOLID) {
              pushEdge(px, cur.y, pz, 2.4, { mv: "Parkour", act: "move", dest: { x: px + 0.5, y: cur.y, z: pz + 0.5 }, jump: true });
            }
            // 9b. Bridge
            if (allowPlace && scaffoldItem && sFloor === B_AIR) {
              pushEdge(nx, cur.y, nz, 5.4, { mv: "Bridge", act: "place", place: { x: nx, y: cur.y - 1, z: nz }, item: scaffoldItem, dest: { x: nx + 0.5, y: cur.y, z: nz + 0.5 } });
            }
          }
        }
      }

      // 3. Ascend & 8. ShoreClimb (+1 step up, clearing low ceiling/leaves if allowed)
      const portalAscend = isGoalPortal(nx, cur.y + 1, nz);
      if (sFoot === B_SOLID && (sHead === B_AIR || portalAscend)) {
        const sTopFront = acc.state(nx, cur.y + 2, nz);
        const sTopSelf = acc.state(cur.x, cur.y + 2, cur.z);
        const mvName = curInWater ? "ShoreClimb" : "Ascend";
        const baseC = curInWater ? 1.2 : 1.6;
        const topFrontOk = sTopFront === B_AIR || (portalAscend && (acc.raw(nx, cur.y + 2, nz) === "minecraft:portal" || acc.raw(nx, cur.y + 2, nz) === "minecraft:end_portal"));
        if (topFrontOk && sTopSelf === B_AIR) {
          pushEdge(nx, cur.y + 1, nz, baseC, { mv: mvName, act: "move", dest: { x: nx + 0.5, y: cur.y + 1, z: nz + 0.5 }, jump: true });
        } else if (allowDig) {
          let bCell = null, bCost = 0, ok = true;
          if (sTopSelf !== B_AIR) {
            if (canSafeBreak(cur.x, cur.y + 2, cur.z)) {
              const id = acc.raw(cur.x, cur.y + 2, cur.z);
              bCost += breakCostAt(cur.x, cur.y + 2, cur.z, id);
              bCell = { x: cur.x, y: cur.y + 2, z: cur.z, typeId: id };
            } else ok = false;
          }
          if (ok && sTopFront !== B_AIR) {
            if (canSafeBreak(nx, cur.y + 2, nz)) {
              const id = acc.raw(nx, cur.y + 2, nz);
              bCost += breakCostAt(nx, cur.y + 2, nz, id);
              if (!bCell) bCell = { x: nx, y: cur.y + 2, z: nz, typeId: id };
            } else ok = false;
          }
          if (ok && bCell && Number.isFinite(bCost)) {
            pushEdge(nx, cur.y + 1, nz, baseC + bCost, { mv: mvName, act: "break", cell: bCell });
          }
        }
      }

      // 10a. WallBreach
      if (allowDig && sFloor === B_SOLID && (sFoot === B_SOLID || sHead === B_SOLID)) {
        let bCell = null, bCost = 0, ok = true;
        if (sHead !== B_AIR) {
          if (canSafeBreak(nx, cur.y + 1, nz)) {
            const id = acc.raw(nx, cur.y + 1, nz);
            bCost += breakCostAt(nx, cur.y + 1, nz, id);
            bCell = { x: nx, y: cur.y + 1, z: nz, typeId: id };
          } else ok = false;
        }
        if (ok && sFoot !== B_AIR) {
          if (canSafeBreak(nx, cur.y, nz)) {
            const id = acc.raw(nx, cur.y, nz);
            bCost += breakCostAt(nx, cur.y, nz, id);
            if (!bCell) bCell = { x: nx, y: cur.y, z: nz, typeId: id };
          } else ok = false;
        }
        if (ok && bCell && Number.isFinite(bCost)) {
          pushEdge(nx, cur.y, nz, 1.3 + bCost, { mv: "WallBreach", act: "break", cell: bCell });
        }
      }

      // 10b. StairDigDown (enabled for any goal below current Y)
      if (allowDig && Number.isFinite(goal.y) && goal.y < cur.y) {
        const sUnder = acc.state(nx, cur.y - 2, nz);
        if (sUnder === B_SOLID) {
          let bCell = null, bCost = 0, ok = true;
          for (const ty of [cur.y + 1, cur.y, cur.y - 1]) {
            const stT = acc.state(nx, ty, nz);
            if (stT === B_AIR) continue;
            if (canSafeBreak(nx, ty, nz)) {
              const id = acc.raw(nx, ty, nz);
              bCost += breakCostAt(nx, ty, nz, id);
              if (!bCell) bCell = { x: nx, y: ty, z: nz, typeId: id };
            } else { ok = false; break; }
          }
          if (ok && bCell && Number.isFinite(bCost)) {
            pushEdge(nx, cur.y - 1, nz, 1.6 + bCost, { mv: "StairDig", act: "break", cell: bCell });
          }
        }
      }
    }

    // 2. Diagonal
    for (const [dx, dz] of DIAGONAL_4) {
      const nx = cur.x + dx, nz = cur.z + dz;
      if (acc.state(nx, cur.y, nz) !== B_AIR || acc.state(nx, cur.y + 1, nz) !== B_AIR) continue;
      if (acc.state(nx, cur.y - 1, nz) !== B_SOLID) continue;
      if (acc.state(cur.x + dx, cur.y, cur.z) !== B_AIR || acc.state(cur.x + dx, cur.y + 1, cur.z) !== B_AIR) continue;
      if (acc.state(cur.x, cur.y, cur.z + dz) !== B_AIR || acc.state(cur.x, cur.y + 1, cur.z + dz) !== B_AIR) continue;
      pushEdge(nx, cur.y, nz, 1.42, { mv: "Diagonal", act: "move", dest: { x: nx + 0.5, y: cur.y, z: nz + 0.5 }, jump: false });
    }
  }

  if (s.done || s.open.length === 0 || s.expanded >= maxTotal) {
    s.done = true;
    st.path = reconstructPath(s.bestNode);
    st.pathIdx = alignPathIdx(st.path, botPos);
    return { status: st.path.length ? "ready" : "no_path", expanded: s.expanded };
  }
  if (s.bestNode && s.bestNode.parent) {
    st.path = reconstructPath(s.bestNode);
    st.pathIdx = alignPathIdx(st.path, botPos);
    return { status: "partial", expanded: s.expanded };
  }
  return { status: "computing", expanded: s.expanded };
}
