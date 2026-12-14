// lize_core/task_runner.js — 5-Priority-Chain LIZE TaskRunner (non-overlapping single active chain)

import { isSuffocatingBlockId, WATER_RE, LAVA_RE, PASSABLE_RE } from "../lize_nav/blocks.js";
import { GoalBlock, GoalNear, GoalRunAway, GoalXZ } from "../lize_nav/goals.js";
import { banTargetCell, findNearestDynamicEntity, isTargetBanned, SQUAD_ROLES } from "./trackers.js";
import { decideCombatAction } from "./combat.js";
import { createUserTaskState, resolveTaskTree, parseGoalCommand, GotoTask, FollowPlayerTask, DeliverToPlayerTask, DepositToChestTask, SquadSupportTask, CataloguedResourceTask, BeatMinecraftTask, CollectGenericBlockTask, HuntMobTask, CraftCatalogTask, ArmorSetTask } from "./tasks.js";

const FOOD_PRIORITY_IDS = [
  "minecraft:cooked_beef", "minecraft:cooked_porkchop", "minecraft:cooked_mutton",
  "minecraft:bread", "minecraft:cooked_chicken", "minecraft:baked_potato",
  "minecraft:apple", "minecraft:carrot", "minecraft:sweet_berries",
  "minecraft:beef", "minecraft:porkchop", "minecraft:mutton", "minecraft:rabbit",
];

function isDryAirLike(id) {
  return !id || (PASSABLE_RE.test(id) && !WATER_RE.test(id) && !LAVA_RE.test(id));
}

function isDrySolid(id) {
  return !!id && !PASSABLE_RE.test(id) && !WATER_RE.test(id) && !LAVA_RE.test(id);
}

const SOFT_ESCAPE_RE = /(dirt|grass_block|sand|gravel|clay|mud|snow|leaves|wool|hay_block|planks|log)/;

function hasShallowApproach(readId, x, y, z) {
  for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const a1 = readId(x + nx, y - 1, z + nz);
    const a2 = readId(x + nx, y - 2, z + nz);
    if (WATER_RE.test(a1 || "") && isDrySolid(a2)) return true;
    if (isDryAirLike(a1) && WATER_RE.test(a2 || "") && isDrySolid(readId(x + nx, y - 3, z + nz))) return true;
  }
  return false;
}

function hasDryNeighbor(readId, x, y, z) {
  for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (isDrySolid(readId(x + nx, y - 1, z + nz)) && isDryAirLike(readId(x + nx, y, z + nz)) && isDryAirLike(readId(x + nx, y + 1, z + nz))) {
      return true;
    }
  }
  return false;
}

function findNearestDryShore(readId, cx, cy, cz, radius = 24, skipFn = null) {
  if (!readId) return null;
  let fallback = null;
  for (let r = 1; r <= radius; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (const dy of [0, 1, 2, -1]) {
          const x = cx + dx, y = cy + dy, z = cz + dz;
          if (skipFn && skipFn({ x, y, z })) continue;
          if (isDrySolid(readId(x, y - 1, z)) && isDryAirLike(readId(x, y, z)) && isDryAirLike(readId(x, y + 1, z)) && hasShallowApproach(readId, x, y, z)) {
            if (hasDryNeighbor(readId, x, y, z)) return { x, y, z };
            if (!fallback) fallback = { x, y, z };
          }
        }
      }
    }
  }
  return fallback;
}

function findUnderwaterAirway(readId, botPos, maxCells = 48, skipFn = null) {
  if (!readId || !botPos) return null;
  const sx = Math.floor(botPos.x), sy = Math.floor(botPos.y), sz = Math.floor(botPos.z);
  const q = [{ x: sx, y: sy, z: sz, first: null }];
  const seen = new Set([`${sx},${sy},${sz}`]);
  const dirs = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]];
  let vis = 0;
  while (q.length > 0 && vis < maxCells) {
    const cur = q.shift();
    vis++;
    const f = readId(cur.x, cur.y, cur.z);
    const h = readId(cur.x, cur.y + 1, cur.z);
    if ((!h || /air$/.test(h)) && (!f || !LAVA_RE.test(f)) && !(skipFn && skipFn(cur))) {
      return { waypoint: cur.first || { x: cur.x + 0.5, y: cur.y, z: cur.z + 0.5 }, exit: cur };
    }
    for (const [dx, dy, dz] of dirs) {
      const nx = cur.x + dx, ny = cur.y + dy, nz = cur.z + dz;
      const k = `${nx},${ny},${nz}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const id = readId(nx, ny, nz);
      if (id && (PASSABLE_RE.test(id) || WATER_RE.test(id))) {
        q.push({ x: nx, y: ny, z: nz, first: cur.first || { x: nx + 0.5, y: ny, z: nz + 0.5 } });
      }
    }
  }
  return null;
}

export function createTaskRunner(chains = []) {
  return { chains, activeChain: null, activeName: "" };
}

const STATIONARY_TASK_KINDS = new Set(["follow", "deliver", "deposit_chest", "craft", "armor_set"]);
const STATIONARY_OPS = new Set(["none", "craft", "eat", "smelt", "place_table", "use_table"]);

export function stepTaskRunner(runner, ctx) {
  if (!runner || !Array.isArray(runner.chains)) return { op: "none", chain: "" };
  const userChain = runner.chains.find((c) => c?.userState);
  if (userChain && !ctx.userState) ctx.userState = userChain.userState;
  let bestChain = null, bestPrio = -Infinity;
  for (const ch of runner.chains) {
    if (!ch || typeof ch.getPriority !== "function") continue;
    const p = ch.getPriority(ctx);
    if (p > 0 && p > bestPrio) { bestPrio = p; bestChain = ch; }
  }
  if (bestChain !== runner.activeChain) {
    try { runner.activeChain?.onStop?.(ctx); } catch {}
    runner.activeChain = bestChain;
    runner.activeName = bestChain?.name || "";
    try { bestChain?.onStart?.(ctx); } catch {}
  }
  if (!bestChain) return { op: "none", chain: "" };
  const res = bestChain.onTick(ctx) || { op: "none" };

  // Unified progress watchdog for wood gathering, exploration, and mining (excludes stationary tasks)
  const us = ctx.userState;
  const kind = ctx.goalSpec?.kind || "";
  if (bestChain.name === "UserTaskChain" && us && ctx.botPos && !STATIONARY_TASK_KINDS.has(kind) && !STATIONARY_OPS.has(res.op) && res.reason !== "wood_exit_pit") {
    const nowMs = ctx.nowMs || Date.now();
    const fx = Math.floor(ctx.botPos.x), fz = Math.floor(ctx.botPos.z);
    let totalItems = 0;
    for (const v of Object.values(ctx.invCounts || {})) totalItems += (v || 0);
    const breakAt = ctx.lastBreakDoneAt || 0;
    const pw = us.progressWatch;
    if (!pw || pw.kind !== kind) {
      us.progressWatch = { kind, targetId: pw?.targetId || "", lastProgressAt: nowMs, lastCount: totalItems, lastBreakAt: breakAt, bestYDist: pw?.bestYDist ?? Infinity, anchorX: fx, anchorZ: fz, escalations: 0, _runnerTickAt: nowMs };
    } else {
      pw._runnerTickAt = nowMs;
      const moved = Math.hypot(fx - pw.anchorX, fz - pw.anchorZ);
      if (totalItems > pw.lastCount || breakAt > (pw.lastBreakAt || 0) || moved >= 8) {
        pw.lastProgressAt = nowMs;
        pw.lastCount = Math.max(pw.lastCount, totalItems);
        pw.lastBreakAt = Math.max(pw.lastBreakAt || 0, breakAt);
        if (moved >= 8) { pw.anchorX = fx; pw.anchorZ = fz; }
      } else if (nowMs - pw.lastProgressAt >= 45000) {
        pw.escalations = (pw.escalations || 0) + 1;
        let ang = ((us.exploreAngle || 0) + 1.83) % (Math.PI * 2);
        const dist = Math.min(24, 14 + pw.escalations * 2);
        const fy = Math.floor(ctx.botPos.y);
        let rx = Math.floor(fx + Math.cos(ang) * dist), rz = Math.floor(fz + Math.sin(ang) * dist);
        if (ctx.readId) {
          for (let tries = 0; tries < 4; tries++) {
            const tx = Math.floor(fx + Math.cos(ang) * dist), tz = Math.floor(fz + Math.sin(ang) * dist);
            if (ctx.readId(tx, fy, tz) !== null) { rx = tx; rz = tz; break; }
            ang = (ang + 1.57) % (Math.PI * 2);
          }
        }
        us.exploreAngle = ang;
        us.mineRelocateGoal = { x: rx, z: rz, startedAt: nowMs, reason: "progress_relocate" };
        us.woodExploreGoal = { x: rx, z: rz, angle: ang, minDist: dist, lastProgressAt: nowMs };
        pw.lastProgressAt = nowMs;
        pw.anchorX = fx;
        pw.anchorZ = fz;
        return { op: "goal", goal: GoalXZ(rx, rz, 2), allowDig: true, allowPlace: true, reason: "progress_relocate", label: res.label || "探索移動", chain: bestChain.name, priority: bestPrio };
      }
    }
  }

  return { ...res, chain: bestChain.name, priority: bestPrio };
}

export function FallSaveMLGChain() {
  return {
    name: "FallSaveMLGChain",
    getPriority(_ctx) {
      // Disabled until legitimate item-use water bucket placement is wired (never setType("minecraft:water_bucket"))
      return -1;
    },
    onTick(ctx) {
      const fx = Math.floor(ctx.botPos.x), fy = Math.floor(ctx.botPos.y), fz = Math.floor(ctx.botPos.z);
      if ((ctx.invCounts?.["minecraft:water_bucket"] || 0) > 0) {
        return { op: "mlg_water", place: { x: fx, y: fy - 1, z: fz }, item: "minecraft:water_bucket", label: "MLG着地" };
      }
      return { op: "fall_brace", label: "落下保護" };
    },
  };
}

export function WorldSurvivalChain() {
  return {
    name: "WorldSurvivalChain",
    getPriority(ctx) {
      if (!ctx.botPos || !ctx.readId) return -1;
      const fx = Math.floor(ctx.botPos.x), fy = Math.floor(ctx.botPos.y), fz = Math.floor(ctx.botPos.z);
      const headId = ctx.readId(fx, fy + 1, fz);
      const feetId = ctx.readId(fx, fy, fz);
      if (isSuffocatingBlockId(headId)) return 75;
      if (LAVA_RE.test(feetId || "") || LAVA_RE.test(headId || "")) return 75;
      if (WATER_RE.test(headId || "")) {
        let ceilingBlocked = false;
        for (let up = 2; up <= 24; up++) {
          const u = ctx.readId(fx, fy + up, fz);
          if (!u || /air$/.test(u)) break;
          if (!WATER_RE.test(u)) { ceilingBlocked = true; break; }
        }
        if (ceilingBlocked && (ctx.submergedMs || 0) >= 800) return 75;
        if (!ceilingBlocked && (ctx.submergedMs || 0) >= 1000) return 75;
      } else if (WATER_RE.test(feetId || "") && (ctx.inWaterMs || 0) >= 3000) {
        return 75;
      }
      return -1;
    },
    onTick(ctx) {
      const fx = Math.floor(ctx.botPos.x), fy = Math.floor(ctx.botPos.y), fz = Math.floor(ctx.botPos.z);
      const headId = ctx.readId(fx, fy + 1, fz);
      const feetId = ctx.readId(fx, fy, fz);
      if (isSuffocatingBlockId(headId)) {
        const inW = !!(WATER_RE.test(feetId || "") || WATER_RE.test(headId || ""));
        if (inW) {
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nid = ctx.readId(fx + dx, fy + 1, fz + dz);
            const fid = ctx.readId(fx + dx, fy, fz + dz);
            if (!isSuffocatingBlockId(nid) && !LAVA_RE.test(nid || "") && !WATER_RE.test(nid || "") && !isSuffocatingBlockId(fid) && !LAVA_RE.test(fid || "")) {
              return { op: "goal", goal: GoalBlock(fx + dx, fy, fz + dz), allowDig: false, allowPlace: false, reason: "suffocation_step", label: "窒息脱出" };
            }
          }
        }
        if (!SOFT_ESCAPE_RE.test(headId || "")) {
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nid = ctx.readId(fx + dx, fy + 1, fz + dz);
            if (nid && SOFT_ESCAPE_RE.test(nid)) {
              return { op: "break", cell: { x: fx + dx, y: fy + 1, z: fz + dz, typeId: nid }, allowBareHand: true, ignoreFluidGuard: inW, reason: "suffocation_escape", label: "窒息脱出" };
            }
          }
        }
        return { op: "break", cell: { x: fx, y: fy + 1, z: fz, typeId: headId }, allowBareHand: true, ignoreFluidGuard: inW, reason: "suffocation_escape", label: "窒息脱出" };
      }
      if (LAVA_RE.test(feetId || "") || LAVA_RE.test(headId || "")) {
        const spSafe = ctx.lastSafePos;
        if (spSafe && Number.isFinite(spSafe.x)) {
          return { op: "goal", goal: GoalBlock(Math.floor(spSafe.x), Math.floor(spSafe.y), Math.floor(spSafe.z)), allowDig: false, allowPlace: true, jump: true, reason: "lava_escape_safe", label: "溶岩回避" };
        }
        return { op: "goal", goal: GoalRunAway(ctx.botPos, 6), allowDig: false, allowPlace: true, jump: true, reason: "lava_escape", label: "溶岩回避" };
      }
      const allowAssist = (ctx.submergedMs || 0) >= 2000;
      const nowMs = ctx.nowMs || Date.now();
      const skipShore = ctx.gate ? (pt) => isTargetBanned(ctx.gate, pt, nowMs) : null;
      let openSurfaceY = null;
      let ceilingY = null;
      let ceilingId = null;
      for (let up = 1; up <= 24; up++) {
        const u = ctx.readId(fx, fy + up, fz);
        if (!u || /air$/.test(u)) { openSurfaceY = fy + up; break; }
        if (!WATER_RE.test(u)) { ceilingY = fy + up; ceilingId = u; break; }
      }
      if (openSurfaceY !== null) {
        const shore = findNearestDryShore(ctx.readId, fx, openSurfaceY - 1, fz, 24, skipShore);
        const atSurface = openSurfaceY <= fy + 2;
        if (shore) {
          let effShore = shore;
          const usS = ctx.userState;
          if (usS && ctx.gate) {
            const sw = usS.shoreWatch;
            if (!sw || Math.hypot(shore.x - sw.x, shore.z - sw.z) > 3) {
              usS.shoreWatch = { x: shore.x, y: shore.y, z: shore.z, at: nowMs };
            } else if (nowMs - sw.at >= 20000) {
              banTargetCell(ctx.gate, shore, "shore_timeout", nowMs, true);
              usS.shoreWatch = null;
              effShore = findNearestDryShore(ctx.readId, fx, openSurfaceY - 1, fz, 24, skipShore);
            }
          }
          if (effShore) {
            return { op: "goal", goal: GoalBlock(effShore.x, effShore.y, effShore.z), targetCell: effShore, banCol: true, allowDig: allowAssist, allowPlace: allowAssist, reason: "underwater_surface", label: "岸へ脱出" };
          }
        }
        if (atSurface) {
          const us = ctx.userState;
          let ang = us?.exploreAngle ?? 0;
          if (us) {
            const os = us.oceanSwimWatch;
            if (!os) {
              us.oceanSwimWatch = { x: ctx.botPos.x, z: ctx.botPos.z, at: nowMs };
            } else if (Math.hypot(ctx.botPos.x - os.x, ctx.botPos.z - os.z) >= 1.5) {
              os.x = ctx.botPos.x; os.z = ctx.botPos.z; os.at = nowMs;
            } else if (nowMs - os.at >= 2000) {
              ang = ((ang || 0) + 1.83) % (Math.PI * 2);
              us.exploreAngle = ang;
              os.x = ctx.botPos.x; os.z = ctx.botPos.z; os.at = nowMs;
            }
          }
          for (let tries = 0; tries < 4; tries++) {
            const ax = Math.floor(ctx.botPos.x + Math.cos(ang) * 1.5);
            const az = Math.floor(ctx.botPos.z + Math.sin(ang) * 1.5);
            if (!isDrySolid(ctx.readId(ax, openSurfaceY - 1, az)) && !isDrySolid(ctx.readId(ax, openSurfaceY, az))) break;
            ang = (ang + 1.57) % (Math.PI * 2);
            if (us) us.exploreAngle = ang;
          }
          return { op: "goal", goal: GoalXZ(fx + Math.round(Math.cos(ang) * 24), fz + Math.round(Math.sin(ang) * 24), 3), allowDig: false, allowPlace: false, reason: "ocean_swim", label: "陸地探索遊泳" };
        }
        return { op: "goal", goal: GoalNear(fx + 0.5, openSurfaceY, fz + 0.5, 1), allowDig: allowAssist, allowPlace: allowAssist, reason: "underwater_surface", label: "水面浮上" };
      }
      const exit = findUnderwaterAirway(ctx.readId, ctx.botPos, 160, skipShore);
      if (exit?.exit) {
        const ex = exit.exit;
        return { op: "goal", goal: GoalNear(ex.x + 0.5, ex.y, ex.z + 0.5, 0.5), targetCell: ex, allowDig: allowAssist, allowPlace: false, reason: "underwater_exit", label: "水面脱出" };
      }
      if (ceilingY !== null && ceilingId && ceilingY <= fy + 4) {
        return { op: "break", cell: { x: fx, y: ceilingY, z: fz, typeId: ceilingId }, allowBareHand: true, ignoreFluidGuard: true, reason: "underwater_dig_up", label: "天井掘削浮上" };
      }
      return { op: "goal", goal: GoalNear(fx + 0.5, ceilingY ? ceilingY - 2 : fy + 6, fz + 0.5, 1), allowDig: true, allowPlace: false, reason: "underwater_dig_up", label: "天井掘削浮上" };
    },
  };
}

export function MobDefenseChain() {
  let _lastTorchPos = null;
  return {
    name: "MobDefenseChain",
    getPriority(ctx) {
      const cAct = decideCombatAction(ctx);
      if (cAct) return cAct.priority || 50;
      const torches = ctx.invCounts?.["minecraft:torch"] || 0;
      const underground = ctx.botPos && (Math.floor(ctx.botPos.y) < 55 || String(ctx.dimId).includes("nether"));
      if (torches > 0 && underground) {
        const dLast = _lastTorchPos ? Math.hypot(ctx.botPos.x - _lastTorchPos.x, ctx.botPos.z - _lastTorchPos.z) : 99;
        if (dLast >= 8) return 15;
      }
      return -1;
    },
    onTick(ctx) {
      const cAct = decideCombatAction(ctx);
      if (cAct) return cAct;
      const fx = Math.floor(ctx.botPos.x), fy = Math.floor(ctx.botPos.y), fz = Math.floor(ctx.botPos.z);
      _lastTorchPos = { x: fx, y: fy, z: fz };
      return { op: "place_torch", place: { x: fx, y: fy, z: fz }, item: "minecraft:torch", label: "松明設置" };
    },
  };
}

export function FoodChain() {
  return {
    name: "FoodChain",
    getPriority(ctx) {
      const hpRatio = ctx.hpRatio ?? 1;
      if (hpRatio < 0.45) {
        for (const fid of FOOD_PRIORITY_IDS) {
          if ((ctx.invCounts?.[fid] || 0) > 0) return 55;
        }
      }
      if (hpRatio < 0.75) {
        for (const fid of FOOD_PRIORITY_IDS) {
          if ((ctx.invCounts?.[fid] || 0) > 0) return 40;
        }
      }
      const hasEdibleFood = FOOD_PRIORITY_IDS.some((fid) => (ctx.invCounts?.[fid] || 0) > 0);
      const nearSurface = (ctx.botPos?.y ?? 64) >= (ctx.surfaceY ?? 64) - 8;
      if (ctx.dimId !== "minecraft:nether" && !hasEdibleFood && nearSurface && hpRatio < 0.65 && ctx.ownerId && ctx.botPos) {
        const ani = findNearestDynamicEntity(ctx.ownerId, ctx.dimId || "minecraft:overworld", ctx.botPos, "animal", 14, ctx.nowMs || Date.now());
        if (ani) return 35;
      }
      return -1;
    },
    onTick(ctx) {
      if ((ctx.hpRatio ?? 1) < 0.75) {
        for (const fid of FOOD_PRIORITY_IDS) {
          if ((ctx.invCounts?.[fid] || 0) > 0) return { op: "eat", item: fid, label: "食事回復" };
        }
      }
      if (ctx.dimId !== "minecraft:nether" && ctx.ownerId && ctx.botPos) {
        const ani = findNearestDynamicEntity(ctx.ownerId, ctx.dimId || "minecraft:overworld", ctx.botPos, "animal", 14, ctx.nowMs || Date.now());
        if (ani) {
          if (ani.dist <= 3.2) return { op: "attack", entityId: ani.id, targetPos: ani, label: "食料確保" };
          return { op: "goal", goal: GoalNear(ani.x, ani.y, ani.z, 2), allowDig: false, allowPlace: false, label: "動物接近" };
        }
      }
      return { op: "none" };
    },
  };
}

export function UserTaskChain(botIndex = 0) {
  const userState = createUserTaskState(botIndex);
  return {
    name: "UserTaskChain",
    userState,
    getPriority(ctx) {
      if (!ctx.goalSpec && !ctx.rawGoal) return -1;
      return 10;
    },
    onTick(ctx) {
      const spec = ctx.goalSpec || parseGoalCommand(ctx.rawGoal);
      if (!spec) return { op: "none" };
      ctx.userState = userState;
      let rootTask = null;
      if (spec.kind === "goto") rootTask = GotoTask(spec.x, spec.y, spec.z, spec.range ?? 1);
      else if (spec.kind === "follow") rootTask = FollowPlayerTask();
      else if (spec.kind === "deliver") rootTask = DeliverToPlayerTask(spec);
      else if (spec.kind === "deposit_chest") rootTask = DepositToChestTask(spec);
      else if (spec.kind === "hunt") rootTask = HuntMobTask(spec);
      else if (spec.kind === "craft") rootTask = CraftCatalogTask(spec);
      else if (spec.kind === "armor_set") rootTask = ArmorSetTask(spec);
      else if (spec.kind === "collect_block") rootTask = CollectGenericBlockTask(spec);
      else if (spec.kind === "dragon") rootTask = BeatMinecraftTask(spec.raw || ctx.rawGoal);
      else if (ctx.squadRole === SQUAD_ROLES.SUPPORT) rootTask = SquadSupportTask(spec);
      else rootTask = CataloguedResourceTask(spec);
      if (!rootTask) return { op: "none" };
      return resolveTaskTree(rootTask, ctx, 0);
    },
  };
}

export function createDefaultTaskRunner(botIndex = 0) {
  return createTaskRunner([
    FallSaveMLGChain(),
    WorldSurvivalChain(),
    MobDefenseChain(),
    FoodChain(),
    UserTaskChain(botIndex),
  ]);
}
