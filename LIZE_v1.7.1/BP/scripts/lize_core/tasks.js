// lize_core/tasks.js — Recursive Task Tree (Goto / Follow / CollectWood / BranchMine / CataloguedResource / BeatMinecraft)

import { WORK_REACH_EYE } from "../config.js";
import { PASSABLE_RE, WATER_RE } from "../lize_nav/blocks.js";
import { GoalBlock, GoalNear, GoalXZ, GoalYLevel, GoalRunAway } from "../lize_nav/goals.js";
import {
  countLogs, countPlanks, countCobble, countCoal, pickaxeTier,
  createTargetGateState, isTargetBanned, banTargetCell, pickScaffoldBlockId,
  createTreePillarState, stepTreePillarChop,
  claimSquadResource, isClaimedBySquadPeer, computeSquadMineStart, findNearbySquadPeer,
  findNearestDynamicEntity, findNearestMentalResource, pickBestMentalFrontier, MM_WOOD,
  getSquadChest, SQUAD_ROLES,
} from "./trackers.js";
import { createOreMinerState, stepBranchMiner, targetYForOre } from "./branch_miner.js";
import { BLOCK_CATALOG, MOB_CATALOG, RECIPE_CATALOG } from "./catalog.js";

const LOG_RE = /(_log$|_stem$)/;
const LEAF_RE = /(_leaves$|leaves2?$|vine|web|sweet_berry_bush)/;
const WOOD_SCAN_R = 20;
export const WOOD_SCAN_CFG = Object.freeze({
  CACHE_MS_HIT: 600,
  CACHE_MS_MISS: 1600,
  INVALIDATE_DIST_HIT: 1.0,
  INVALIDATE_DIST_MISS: 2.5,
  COL_BUDGET_FAR: 320,
});

function eyeDist(botPos, tx, ty, tz) {
  return Math.hypot(tx + 0.5 - botPos.x, ty + 0.5 - (botPos.y + 1.62), tz + 0.5 - botPos.z);
}

export function createUserTaskState(botIndex = 0) {
  return {
    botIndex: botIndex || 0,
    oreState: createOreMinerState(botIndex || 0),
    pillarState: createTreePillarState(),
    exploreAngle: ((botIndex || 0) * 1.15) % (Math.PI * 2),
    mineStartPos: null,
    mineStartReached: false,
    mineStartAt: 0,
    mineStartFails: 0,
    woodFrontierCount: 0,
    woodExploreUntil: 0,
    woodExploreGoal: null,
    woodScanCache: null,
    biomeNavGoal: null,
    biomeNavBlockedUntil: 0,
    strongholdTri: { throws: [], estimate: null },
    breathTracker: { clouds: [], untilMs: 0 },
    portalPlan: null,
  };
}

export function resolveTaskTree(task, ctx, depth = 0) {
  if (!task || depth > 8) return { op: "none" };
  if (typeof task.resolve === "function") {
    const child = task.resolve(ctx);
    if (!child) return { op: "none" };
    if (child.op) return child;
    return resolveTaskTree(child, ctx, depth + 1);
  }
  return task;
}

/**
 * Parse Japanese or English LIZE / LIZE command text into normalized goalSpec.
 */
export function parseGoalCommand(rawText) {
  const s = String(rawText || "").trim();
  if (!s) return null;
  const low = s.toLowerCase();

  const gm = low.match(/^goto\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)(?:\s+(-?\d+(?:\.\d+)?))?/);
  if (gm) {
    if (gm[3] !== undefined) return { kind: "goto", x: Number(gm[1]), y: Number(gm[2]), z: Number(gm[3]), raw: s };
    return { kind: "goto", x: Number(gm[1]), y: null, z: Number(gm[2]), raw: s };
  }
  if (/^(follow|come|ついてきて|追従)/.test(low)) return { kind: "follow", raw: s };
  if (/^(deliver|渡して|持ってきて|届けて|手渡し)/.test(low)) return { kind: "deliver", raw: s };
  if (/^(deposit|store|チェストにしま|チェスト格納|チェストに預け|預けて|しまって)/.test(low)) return { kind: "deposit_chest", raw: s };
  if (/エンドラ|エンダードラゴン|ender_dragon|beat|beat_minecraft|クリア/.test(low)) return { kind: "dragon", need: 1, raw: s };

  const numMatch = low.match(/(\d+)/);
  const num = numMatch ? Math.max(1, Math.min(256, parseInt(numMatch[1], 10))) : null;
  const deliver = /(くれ|ください|ちょうだい|渡して|持ってきて|届けて)/.test(low);

  if (/ダイヤフル|diamond_armor|full_diamond/.test(low)) return { kind: "diamond_armor", need: 24, targetId: "minecraft:diamond", deliver, raw: s };
  if (/ネザライト|古代の残骸|ancient_debris|netherite/.test(low)) return { kind: "ore", targetId: "minecraft:ancient_debris", need: num || 4, label: "古代の残骸", deliver, raw: s };
  if (/黒曜石|obsidian/.test(low)) return { kind: "ore", targetId: "minecraft:obsidian", need: num || 10, label: "黒曜石", deliver, raw: s };
  if (/クォーツ|quartz/.test(low)) return { kind: "ore", targetId: "minecraft:quartz", need: num || 16, label: "クォーツ", deliver, raw: s };
  if (/ネザー金|nether_gold/.test(low)) return { kind: "ore", targetId: "minecraft:nether_gold_ore", need: num || 16, label: "ネザー金", deliver, raw: s };
  if (/diamond|ダイヤ/.test(low)) return { kind: "diamond", need: num || 3, targetId: "minecraft:diamond", deliver, raw: s };
  if (/iron|鉄/.test(low)) return { kind: "iron", need: num || 6, targetId: "minecraft:raw_iron", deliver, raw: s };
  if (/gold|金/.test(low)) return { kind: "gold", need: num || 4, targetId: "minecraft:raw_gold", deliver, raw: s };
  if (/coal|石炭/.test(low)) return { kind: "coal", need: num || 8, targetId: "minecraft:coal", deliver, raw: s };
  if (/cobble|丸石|石/.test(low)) return { kind: "cobble", need: num || 16, targetId: "minecraft:cobblestone", deliver, raw: s };
  if (/log|wood|原木|木/.test(low)) return { kind: "wood", need: num || 8, targetId: "minecraft:oak_log", deliver, raw: s };
  return null;
}

export function findNearestVisibleLog(readId, botPos, maxR = WOOD_SCAN_R, skipFn = null, opts = null) {
  if (!readId || !botPos) return null;
  const nowMs = opts?.nowMs ?? Date.now();
  const cache = opts?.cache || null;

  // 1. Per-bot cache check (hit: 600ms + 1 readId verify; miss: 1600ms + 0 readId)
  if (cache && !cache.pending && cache.lastPos) {
    const dt = nowMs - (cache.lastMs || 0);
    const dist = Math.hypot(botPos.x - cache.lastPos.x, botPos.y - cache.lastPos.y, botPos.z - cache.lastPos.z);
    if (cache.result) {
      if (dt < WOOD_SCAN_CFG.CACHE_MS_HIT && dist < WOOD_SCAN_CFG.INVALIDATE_DIST_HIT) {
        const c = cache.result;
        const liveId = readId(c.x, c.y, c.z);
        if (liveId && LOG_RE.test(liveId) && (!skipFn || !skipFn(c))) {
          return { ...c, dist: +Math.hypot(c.x + 0.5 - botPos.x, c.y - botPos.y, c.z + 0.5 - botPos.z).toFixed(1) };
        }
        cache.result = null;
      }
    } else if (dt < WOOD_SCAN_CFG.CACHE_MS_MISS && dist < WOOD_SCAN_CFG.INVALIDATE_DIST_MISS) {
      return null;
    }
  }

  const bx = Math.floor(botPos.x), by = Math.floor(botPos.y), bz = Math.floor(botPos.z);
  const tiers = [4, 8, 12, maxR].filter((r, i, a) => r <= maxR && (i === 0 || r > a[i - 1]));

  const scanColumn = (ox, oy, oz, dx, dz, bestRef) => {
    const x = ox + dx, z = oz + dz;
    const hDist = Math.hypot(dx, dz);
    const dyMin = hDist <= 8 ? -4 : -2;
    const dyMax = hDist <= 8 ? 10 : 5;
    for (let dy = dyMin; dy <= dyMax; dy++) {
      if (dx === 0 && dz === 0 && dy === -1) continue;
      const y = oy + dy;
      const id = readId(x, y, z);
      if (!id || !LOG_RE.test(id)) continue;
      let visible = false;
      for (const [nx, ny, nz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 1, 0]]) {
        const nid = readId(x + nx, y + ny, z + nz);
        if (!nid || PASSABLE_RE.test(nid) || LEAF_RE.test(nid)) { visible = true; break; }
      }
      if (!visible || (skipFn && skipFn({ x, y, z }))) continue;
      const score = Math.hypot(dx, dz) + Math.max(0, dy) * 2.0 + Math.abs(Math.min(0, dy)) * 1.2;
      if (score < bestRef.bestScore) {
        bestRef.bestScore = score;
        bestRef.best = { x, y, z, typeId: id, dist: +Math.hypot(dx, dy, dz).toFixed(1) };
      }
      break;
    }
  };

  // 2. If resuming a budgeted far-ring scan (r > 8), first verify near tiers if bot moved significantly
  let startTierIdx = 0;
  let resumeDx = null;
  let resumeDz = null;
  let scanOx = bx, scanOy = by, scanOz = bz;
  let bestRef = { best: null, bestScore: Infinity };

  if (cache?.pending) {
    const p = cache.pending;
    if (Math.hypot(botPos.x - p.ox, botPos.y - p.oy, botPos.z - p.oz) <= WOOD_SCAN_CFG.INVALIDATE_DIST_MISS) {
      startTierIdx = p.tierIdx;
      resumeDx = p.dx;
      resumeDz = p.dz;
      scanOx = p.ox;
      scanOy = p.oy;
      scanOz = p.oz;
      bestRef = p.bestRef || bestRef;
    } else {
      cache.pending = null;
    }
  }

  let colsScannedFar = 0;
  const farBudget = cache ? (opts?.colBudget || WOOD_SCAN_CFG.COL_BUDGET_FAR) : Infinity;

  for (let ti = startTierIdx; ti < tiers.length; ti++) {
    const r = tiers[ti];
    const rPrev = ti > 0 ? tiers[ti - 1] : -1;
    const r2 = r * r;
    const rPrev2 = rPrev >= 0 ? rPrev * rPrev : -1;
    const isFar = r > 8;
    if (ti > startTierIdx) bestRef = { best: null, bestScore: Infinity };

    const dxStart = (ti === startTierIdx && resumeDx !== null) ? resumeDx : -r;
    for (let dx = dxStart; dx <= r; dx++) {
      const dzStart = (ti === startTierIdx && resumeDx !== null && dx === dxStart && resumeDz !== null) ? resumeDz : -r;
      for (let dz = dzStart; dz <= r; dz++) {
        const d2 = dx * dx + dz * dz;
        if (d2 > r2 || d2 <= rPrev2) continue;
        if (isFar && colsScannedFar >= farBudget) {
          if (cache) {
            cache.pending = { ox: scanOx, oy: scanOy, oz: scanOz, tierIdx: ti, dx, dz, bestRef };
          }
          return null;
        }
        scanColumn(scanOx, scanOy, scanOz, dx, dz, bestRef);
        if (isFar) colsScannedFar++;
      }
    }
    if (bestRef.best) {
      if (cache) {
        cache.pending = null;
        cache.lastPos = { x: botPos.x, y: botPos.y, z: botPos.z };
        cache.lastMs = nowMs;
        cache.result = bestRef.best;
      }
      return bestRef.best;
    }
  }

  if (cache) {
    cache.pending = null;
    cache.lastPos = { x: botPos.x, y: botPos.y, z: botPos.z };
    cache.lastMs = nowMs;
    cache.result = null;
  }
  return null;
}

export function resolveNextTaskFromInventory(goal, inv = {}, opts = {}) {
  if (!goal) return { action: "idle" };
  const logs = countLogs(inv), planks = countPlanks(inv), sticks = inv["minecraft:stick"] || 0;
  const cobble = countCobble(inv), coal = countCoal(inv);
  const rawIron = inv["minecraft:raw_iron"] || 0, ironIngot = inv["minecraft:iron_ingot"] || 0;
  const diamonds = inv["minecraft:diamond"] || 0;
  const gold = (inv["minecraft:raw_gold"] || 0) + (inv["minecraft:gold_ingot"] || 0);
  const pickLv = pickaxeTier(inv);
  const canMakeSticks = sticks >= 2 || planks >= 2 || logs >= 1;

  const needPlanks = (n) => (planks >= n ? null : logs >= 1 ? { action: "craft", recipe: "planks", label: "板材クラフト" } : { action: "gather_wood", need: Math.max(3, Math.ceil((n - planks) / 4)), label: "原木採取" });
  const needSticks = (n) => (sticks >= n ? null : needPlanks(2) || { action: "craft", recipe: "sticks", label: "棒クラフト" });
  const needPickLevel = (lv) => {
    if (pickLv >= lv) {
      if (opts?.pickLowDurability) {
        if (lv <= 3 && ironIngot >= 3 && canMakeSticks) {
          return needSticks(2) || { action: "craft", recipe: "iron_pickaxe", label: "鉄ツルハシ予備作成" };
        }
        if (lv <= 3 && rawIron >= 3 && (coal >= 1 || planks >= 2) && (cobble >= 8 || (inv["minecraft:furnace"] || 0) >= 1)) {
          return { action: "smelt_iron", need: 3, label: "予備用鉄精錬" };
        }
        if (lv <= 2 && cobble >= 3 && canMakeSticks) {
          return needSticks(2) || { action: "craft", recipe: "stone_pickaxe", label: "石ツルハシ予備作成" };
        }
      }
      return null;
    }
    if (lv >= 4 && diamonds >= 3) {
      return needSticks(2) || { action: "craft", recipe: "diamond_pickaxe", label: "ダイヤツルハシ作成" };
    }
    if (lv <= 3 && ironIngot >= 3) {
      return needSticks(2) || { action: "craft", recipe: "iron_pickaxe", label: "鉄ツルハシ作成" };
    }
    if (lv === 3 && rawIron + ironIngot >= 3) {
      if (coal < 1 && planks < 2) {
        if (pickLv < 1) {
          if (cobble >= 3) return needSticks(2) || { action: "craft", recipe: "stone_pickaxe", label: "石ツルハシ作成" };
          return needSticks(2) || needPlanks(3) || { action: "craft", recipe: "wooden_pickaxe", label: "木ツルハシ作成" };
        }
        return { action: "gather_ore", targetId: "minecraft:coal", need: 4, pickLv: Math.max(1, pickLv), label: "石炭採掘" };
      }
      if (cobble >= 8 || (inv["minecraft:furnace"] || 0) >= 1) {
        return { action: "smelt_iron", need: 3 - ironIngot, label: "鉄精錬" };
      }
    }
    if (lv <= 3 && cobble >= 3 && pickLv < 2) {
      return needSticks(2) || { action: "craft", recipe: "stone_pickaxe", label: "石ツルハシ作成" };
    }
    if (lv === 1) return needSticks(2) || needPlanks(3) || { action: "craft", recipe: "wooden_pickaxe", label: "木ツルハシ作成" };
    if (lv === 2) return needPickLevel(1) || (cobble < 3 ? { action: "gather_cobble", need: 11, label: "丸石採掘" } : needSticks(2) || { action: "craft", recipe: "stone_pickaxe", label: "石ツルハシ作成" });
    if (lv === 3) {
      const p2 = needPickLevel(2); if (p2) return p2;
      if (ironIngot < 3) {
        if (rawIron + ironIngot < 3) return { action: "gather_ore", targetId: "minecraft:raw_iron", need: 3, pickLv: 2, label: "鉄鉱石採掘" };
        if (coal < 1 && planks < 2) return { action: "gather_ore", targetId: "minecraft:coal", need: 4, pickLv: 1, label: "石炭採掘" };
        if (cobble < 8 && (inv["minecraft:furnace"] || 0) < 1) return { action: "gather_cobble", need: 8, label: "かまど用丸石" };
        return { action: "smelt_iron", need: 3 - ironIngot, label: "鉄精錬" };
      }
      return needSticks(2) || { action: "craft", recipe: "iron_pickaxe", label: "鉄ツルハシ作成" };
    }
    return null;
  };

  if (goal.kind === "wood") return logs >= goal.need ? { action: "goal_done", kind: "wood", have: logs } : { action: "gather_wood", need: goal.need, label: "原木採取" };
  if (goal.kind === "cobble") return cobble >= goal.need ? { action: "goal_done", kind: "cobble", have: cobble } : needPickLevel(1) || { action: "gather_cobble", need: goal.need, label: "丸石採掘" };
  if (goal.kind === "coal") return coal >= goal.need ? { action: "goal_done", kind: "coal", have: coal } : needPickLevel(1) || { action: "gather_ore", targetId: "minecraft:coal", need: goal.need, pickLv: 1, label: "石炭採掘" };
  if (goal.kind === "iron") return rawIron + ironIngot >= goal.need ? { action: "goal_done", kind: "iron", have: rawIron + ironIngot } : needPickLevel(2) || { action: "gather_ore", targetId: "minecraft:raw_iron", need: goal.need, pickLv: 2, label: "鉄鉱石採掘" };
  if (goal.kind === "gold") return gold >= goal.need ? { action: "goal_done", kind: "gold", have: gold } : needPickLevel(3) || { action: "gather_ore", targetId: "minecraft:raw_gold", need: goal.need, pickLv: 3, label: "金鉱石採掘" };
  if (goal.kind === "pickaxe") {
    const reqLv = goal.level || 3;
    if (pickLv >= reqLv) return { action: "idle" };
    if (reqLv >= 4) {
      if (diamonds >= 3) return needSticks(2) || { action: "craft", recipe: "diamond_pickaxe", label: "ダイヤツルハシ作成" };
      return needPickLevel(3) || { action: "gather_ore", targetId: "minecraft:diamond", need: 3, pickLv: 3, label: "ダイヤ採掘" };
    }
    return needPickLevel(reqLv) || { action: "idle" };
  }
  if (goal.kind === "diamond" || goal.kind === "diamond_armor") {
    const needD = goal.kind === "diamond_armor" ? 24 : (goal.need || 3);
    if (diamonds >= needD) return { action: "goal_done", kind: goal.kind, have: diamonds };
    const pickNeed = needPickLevel(3);
    if (pickNeed) return pickNeed;
    // Keep a stone pickaxe for plain stone/deepslate so iron pickaxe durability is reserved for ores
    if ((inv["minecraft:stone_pickaxe"] || 0) === 0 && cobble >= 3 && sticks >= 2) {
      return { action: "craft", recipe: "stone_pickaxe", label: "予備石ツルハシ" };
    }
    return { action: "gather_ore", targetId: "minecraft:diamond", need: needD, pickLv: 3, label: "ダイヤ採掘" };
  }
  return { action: "idle" };
}

export function GotoTask(x, y, z, range = 1) {
  return {
    kind: "GotoTask",
    resolve(ctx) {
      const fx = Math.floor(ctx.botPos.x), fy = Math.floor(ctx.botPos.y), fz = Math.floor(ctx.botPos.z);
      if (y === null || y === undefined) {
        if (Math.hypot(fx - x, fz - z) <= range) return { op: "done", goalKind: "goto", have: 1, label: "到達完了" };
        return { op: "goal", goal: GoalXZ(x, z, range), allowDig: true, allowPlace: true, label: "指定地点へ移動" };
      }
      if (Math.hypot(fx - x, fy - y, fz - z) <= range) return { op: "done", goalKind: "goto", have: 1, label: "到達完了" };
      return { op: "goal", goal: GoalNear(x, y, z, range), allowDig: true, allowPlace: true, label: "指定座標へ移動" };
    },
  };
}

export function FollowPlayerTask() {
  return {
    kind: "FollowPlayerTask",
    resolve(ctx) {
      const ownerPos = ctx.squadAnchor;
      if (!ownerPos) return { op: "none" };
      const d = Math.hypot(ownerPos.x - ctx.botPos.x, ownerPos.y - ctx.botPos.y, ownerPos.z - ctx.botPos.z);
      if (d <= 3.0) return { op: "hold", label: "待機中" };
      return { op: "goal", goal: GoalNear(ownerPos.x, ownerPos.y, ownerPos.z, 2), allowDig: true, allowPlace: true, label: "プレイヤー追従" };
    },
  };
}

export function DeliverToPlayerTask(spec = {}) {
  return {
    kind: "DeliverToPlayerTask",
    spec,
    resolve(ctx) {
      const targetPos = ctx.ownerPos || ctx.squadAnchor;
      if (!targetPos || !ctx.botPos) return { op: "none" };
      if (ctx.ownerDimId && ctx.dimId && ctx.ownerDimId !== ctx.dimId) {
        return { op: "hold", label: "別次元待機" };
      }
      const d = Math.hypot(targetPos.x - ctx.botPos.x, targetPos.y - ctx.botPos.y, targetPos.z - ctx.botPos.z);
      if (d > 3.0) {
        return {
          op: "goal",
          goal: GoalNear(targetPos.x, targetPos.y, targetPos.z, 2),
          allowDig: true,
          allowPlace: true,
          reason: "deliver_to_player",
          label: "お届け移動",
        };
      }
      return {
        op: "deliver_to_player",
        originalKind: spec.originalKind || null,
        targetId: spec.targetId || null,
        need: spec.need || null,
        label: "手渡し中",
      };
    },
  };
}

export function DepositToChestTask(spec = {}) {
  return {
    kind: "DepositToChestTask",
    spec,
    resolve(ctx) {
      const { botPos, invCounts = {}, ownerId, dimId = "minecraft:overworld" } = ctx;
      if (!botPos) return { op: "none" };
      const fx = Math.floor(botPos.x), fy = Math.floor(botPos.y), fz = Math.floor(botPos.z);
      const chest = ctx.squadChest || (ownerId ? getSquadChest(ownerId, dimId) : null);
      if (!chest) {
        if ((invCounts["minecraft:chest"] || 0) > 0) {
          return { op: "place_squad_chest", place: { x: fx + 1, y: fy, z: fz }, item: "minecraft:chest", label: "共有チェスト設置" };
        }
        if (countPlanks(invCounts) >= 8) return CraftTask("chest", "チェスト作成");
        if (countLogs(invCounts) >= 2) return CraftTask("planks", "板材クラフト");
        return CollectWoodTask("チェスト用原木");
      }
      const d = Math.hypot(chest.x + 0.5 - botPos.x, chest.y - botPos.y, chest.z + 0.5 - botPos.z);
      if (d > 3.0) {
        return {
          op: "goal",
          goal: GoalNear(chest.x, chest.y, chest.z, 2),
          allowDig: true,
          allowPlace: true,
          reason: "deposit_chest",
          label: "チェストへ移動",
        };
      }
      return { op: "deposit_chest", chestPos: chest, label: "チェスト格納" };
    },
  };
}

export function SquadSupportTask(goalInput) {
  const goal = typeof goalInput === "string" ? parseGoalCommand(goalInput) : goalInput;
  if (!goal) return null;
  return {
    kind: "SquadSupportTask",
    goal,
    resolve(ctx) {
      const inv = ctx.invCounts || {};
      const dimId = ctx.dimId || "minecraft:overworld";
      const surfaceY = ctx.surfaceY ?? 64;
      const fy = Math.floor(ctx.botPos?.y ?? surfaceY);
      const fx = Math.floor(ctx.botPos?.x ?? 0);
      const fz = Math.floor(ctx.botPos?.z ?? 0);

      // Check squad-wide or personal completion first
      if (goal.kind === "dragon") {
        if (ctx.dragonDefeated) return { op: "done", goalKind: "dragon", have: 1, label: "エンドラ討伐完了" };
      } else {
        const checkCounts = ctx.squadInvCounts || inv;
        if (goal.kind === "ore") {
          const haveN = checkCounts[goal.targetId] || 0;
          if (haveN >= (goal.need || 4)) return { op: "done", goalKind: goal.kind, have: haveN, label: goal.label || goal.targetId };
        } else {
          const sq = resolveNextTaskFromInventory(goal, checkCounts, {});
          if (sq?.action === "goal_done") return { op: "done", goalKind: goal.kind, have: sq.have, label: "目標達成" };
        }
      }

      if (dimId === "minecraft:overworld") {
        const chest = ctx.squadChest || (ctx.ownerId ? getSquadChest(ctx.ownerId, dimId) : null);
        if (!chest && fy >= surfaceY - 4) {
          if ((inv["minecraft:chest"] || 0) > 0) {
            return { op: "place_squad_chest", place: { x: fx + 1, y: fy, z: fz }, item: "minecraft:chest", label: "支援・チェスト設置" };
          }
          if (countPlanks(inv) >= 8) return CraftTask("chest", "支援・チェスト作成");
        }
        const woodEq = countLogs(inv) + Math.floor(countPlanks(inv) / 4);
        if (woodEq < 8 && fy >= surfaceY - 6) {
          return CollectWoodTask("支援・原木確保");
        }
        if ((inv["minecraft:raw_iron"] || 0) >= 3 && (countCoal(inv) >= 1 || countPlanks(inv) >= 2) && (countCobble(inv) >= 8 || (inv["minecraft:furnace"] || 0) >= 1)) {
          return SmeltTask("支援・鉄精錬");
        }
        if (countCoal(inv) < 8 && (ctx.pickLevel || 0) >= 1) {
          return BranchMineOreTask("minecraft:coal", Math.max(1, ctx.pickLevel || 1), "支援・石炭採掘");
        }
      }

      if (goal.kind === "dragon") return BeatMinecraftTask(goal.raw || "beat_minecraft");
      return CataloguedResourceTask(goal);
    },
  };
}

export function CraftTask(recipe, label = "クラフト") {
  return { kind: "CraftTask", resolve: () => ({ op: "craft", recipe, label }) };
}

export function SmeltTask(label = "鉄精錬") {
  return { kind: "SmeltTask", resolve: () => ({ op: "smelt_iron", label }) };
}

export function CollectWoodTask(label = "原木採取") {
  return {
    kind: "CollectWoodTask",
    resolve(ctx) {
      const { botPos, readId, invCounts, gate, ownerId, dimId, botId, surfaceY = 64, userState, nowMs = Date.now(), treelessBiomeDir = null } = ctx;
      const fx = Math.floor(botPos.x), fy = Math.floor(botPos.y), fz = Math.floor(botPos.z);

      if (ownerId) {
        const drop = findNearestDynamicEntity(ownerId, dimId, botPos, "item", 5.5, nowMs);
        if (drop && drop.dist >= 1.2 && Math.abs(drop.y - botPos.y) <= 2.5) {
          return { op: "goal", goal: GoalBlock(drop.x, drop.y, drop.z), allowDig: true, allowPlace: false, label };
        }
      }

      if (userState?.pillarState?.active) {
        let pr = stepTreePillarChop(userState.pillarState, { nowMs, botPos, readId, invCounts: invCounts || {} });
        if (pr.action === "pillar_abort_recover" || pr.action === "pillar_start_recover" || pr.action === "pillar_recover_next") {
          if (pr.reason === "stalled" && gate) {
            banTargetCell(gate, { x: userState.pillarState.trunkX, y: fy, z: userState.pillarState.trunkZ }, "pillar_stalled", nowMs, true);
          }
          pr = stepTreePillarChop(userState.pillarState, { nowMs, botPos, readId, invCounts: invCounts || {} });
        }
        if ((pr.action === "pillar_chop_log" || pr.action === "pillar_clear_head" || pr.action === "pillar_break_scaffold") && pr.dig) {
          return { op: "break", cell: pr.dig, reason: pr.action, allowUnderfoot: pr.action === "pillar_break_scaffold", label };
        }
        if (pr.action === "pillar_place_step" && pr.place && pr.item) {
          return { op: "place_pillar", place: pr.place, item: pr.item, label };
        }
      }

      if (dimId === "minecraft:overworld" && fy < surfaceY - 3) {
        return { op: "goal", goal: GoalYLevel(Math.min(surfaceY, fy + 8)), allowDig: true, allowPlace: true, reason: "wood_exit_pit", label };
      }

      if (userState && !userState.woodScanCache) userState.woodScanCache = {};
      const logHit = findNearestVisibleLog(readId, botPos, WOOD_SCAN_R, (pt) => {
        if (gate && isTargetBanned(gate, pt, nowMs)) return true;
        if (ownerId && isClaimedBySquadPeer(ownerId, dimId, botId, "wood", pt, nowMs)) return true;
        return false;
      }, userState ? { cache: userState.woodScanCache, nowMs } : null);
      if (logHit) {
        if (eyeDist(botPos, logHit.x, logHit.y, logHit.z) <= WORK_REACH_EYE) {
          if (userState) userState.woodTargetTrack = null;
          return { op: "break", cell: { x: logHit.x, y: logHit.y, z: logHit.z, typeId: logHit.typeId }, reason: "chop_log", label };
        }
        let logStalled = false;
        if (userState) {
          const colKey = `${logHit.x},${logHit.z}`;
          const dNow = Math.hypot(logHit.x + 0.5 - botPos.x, logHit.y - botPos.y, logHit.z + 0.5 - botPos.z);
          const tr = userState.woodTargetTrack;
          if (!tr || tr.colKey !== colKey) {
            userState.woodTargetTrack = { colKey, minDist: dNow, lastProgressAt: nowMs };
          } else if (dNow < tr.minDist - 0.8) {
            tr.minDist = dNow;
            tr.lastProgressAt = nowMs;
          } else if (nowMs - tr.lastProgressAt >= 8000) {
            if (gate) banTargetCell(gate, logHit, "wood_approach_stall", nowMs, true);
            if (userState.woodScanCache) userState.woodScanCache.result = null;
            userState.woodTargetTrack = null;
            userState.exploreAngle = ((userState.exploreAngle || 0) + 1.83) % (Math.PI * 2);
            logStalled = true;
          }
        }
        if (!logStalled) {
          if (ownerId) claimSquadResource(ownerId, dimId, botId, "wood", logHit, 5, 15000, nowMs);
          const dyL = logHit.y - fy;
          const hdL = Math.hypot(logHit.x + 0.5 - botPos.x, logHit.z + 0.5 - botPos.z);
          if (dyL >= 4 && pickScaffoldBlockId(invCounts || {}) && userState?.pillarState) {
            if (hdL > 2.2) return { op: "goal", goal: GoalNear(logHit.x, fy, logHit.z, 1), targetCell: { x: logHit.x, y: logHit.y, z: logHit.z }, banCol: true, allowDig: true, allowPlace: false, label };
            const tp = userState.pillarState;
            tp.active = true; tp.mode = "wood"; tp.phase = "CLIMB_CHOP"; tp.baseY = fy; tp.trunkX = logHit.x; tp.trunkZ = logHit.z; tp.placedBlocks = []; tp.startedAt = nowMs; tp.lastProgressAt = nowMs;
            return { op: "goal", goal: GoalBlock(fx, fy, fz), allowDig: false, allowPlace: false, label };
          }
          return { op: "goal", goal: GoalNear(logHit.x, logHit.y, logHit.z, 1), targetCell: { x: logHit.x, y: logHit.y, z: logHit.z }, banCol: true, allowDig: true, allowPlace: false, label };
        }
      }

      if (treelessBiomeDir && (!userState || nowMs >= (userState.biomeNavBlockedUntil || 0))) {
        const hasTarget = Number.isFinite(treelessBiomeDir.targetX) && Number.isFinite(treelessBiomeDir.targetZ);
        const distToBiome = hasTarget ? Math.hypot(treelessBiomeDir.targetX - fx, treelessBiomeDir.targetZ - fz) : Infinity;
        if (userState) {
          const bg = userState.biomeNavGoal;
          const needNew = !bg || Math.hypot(fx - bg.x, fz - bg.z) <= 4;
          if (needNew) {
            if (hasTarget && distToBiome <= 24) {
              userState.biomeNavGoal = { x: Math.floor(treelessBiomeDir.targetX), z: Math.floor(treelessBiomeDir.targetZ) };
            } else {
              userState.biomeNavGoal = {
                x: Math.floor(fx + treelessBiomeDir.x * 24),
                z: Math.floor(fz + treelessBiomeDir.z * 24),
              };
            }
          }
          return {
            op: "goal",
            goal: GoalXZ(userState.biomeNavGoal.x, userState.biomeNavGoal.z, 4),
            allowDig: true,
            allowPlace: false,
            reason: "biome_nav",
            label: "森林バイオームへ移動",
          };
        }
        return {
          op: "goal",
          goal: GoalXZ(fx + treelessBiomeDir.x * 24, fz + treelessBiomeDir.z * 24, 4),
          allowDig: true,
          allowPlace: false,
          reason: "biome_nav",
          label: "森林バイオームへ移動",
        };
      }
      if (ownerId && (!userState || nowMs >= (userState.woodExploreUntil || 0))) {
        const memW = findNearestMentalResource(ownerId, dimId, botPos, [MM_WOOD], 48, nowMs, (pt) => {
          if (gate && isTargetBanned(gate, pt, nowMs)) return false;
          if (isClaimedBySquadPeer(ownerId, dimId, botId, "wood", pt, nowMs)) return false;
          const liveId = readId(pt.x, pt.y, pt.z);
          if (liveId !== null && !LOG_RE.test(liveId)) return false;
          if (Math.hypot(pt.x + 0.5 - botPos.x, pt.z + 0.5 - botPos.z) <= 3.0) return false;
          return true;
        });
        if (memW) return { op: "goal", goal: GoalNear(memW.x, memW.y, memW.z, 1), targetCell: { x: memW.x, y: memW.y, z: memW.z }, banCol: true, allowDig: true, allowPlace: false, label };
        const fr = pickBestMentalFrontier(ownerId, dimId, botPos, { botId, maxDist: 36, preferY: fy, nowMs });
        if (fr) {
          let frStalled = false;
          if (userState) {
            const fKey = `${Math.floor(fr.x)},${Math.floor(fr.z)}`;
            const fd = Math.hypot(fr.x - botPos.x, fr.z - botPos.z);
            const ftr = userState.woodFrontierTrack;
            if (!ftr || ftr.key !== fKey) {
              userState.woodFrontierTrack = { key: fKey, minDist: fd, lastProgressAt: nowMs };
            } else if (fd < ftr.minDist - 1.0) {
              ftr.minDist = fd;
              ftr.lastProgressAt = nowMs;
            } else if (nowMs - ftr.lastProgressAt >= 8000) {
              markMentalBlocked(ownerId, dimId, Math.floor(fr.x), Math.floor(fr.y), Math.floor(fr.z), nowMs);
              userState.woodExploreUntil = nowMs + 15000;
              userState.woodFrontierTrack = null;
              frStalled = true;
            }
          }
          if (!frStalled) {
            return { op: "goal", goal: GoalNear(fr.x, fr.y, fr.z, 1), targetCell: { x: Math.floor(fr.x), y: Math.floor(fr.y), z: Math.floor(fr.z) }, allowDig: true, allowPlace: false, reason: "wood_frontier", label };
          }
        }
      }
      if (userState) {
        let ang = userState.exploreAngle ?? 0;
        const eg = userState.woodExploreGoal;
        let exploreStalled = false;
        if (eg) {
          const ed = Math.hypot(fx - eg.x, fz - eg.z);
          if (ed < (eg.minDist ?? Infinity) - 1.5) {
            eg.minDist = ed;
            eg.lastProgressAt = nowMs;
          } else if (nowMs - (eg.lastProgressAt || nowMs) >= 10000) {
            ang = ((ang || 0) + 1.83) % (Math.PI * 2);
            userState.exploreAngle = ang;
            exploreStalled = true;
          }
        }
        const needNew = !eg
          || exploreStalled
          || eg.angle !== ang
          || Math.hypot(fx - eg.x, fz - eg.z) <= 4;
        if (needNew) {
          const nx = Math.floor(fx + Math.cos(ang) * 24);
          const nz = Math.floor(fz + Math.sin(ang) * 24);
          userState.woodExploreGoal = {
            x: nx,
            z: nz,
            angle: ang,
            minDist: Math.hypot(fx - nx, fz - nz),
            lastProgressAt: nowMs,
          };
        }
        return { op: "goal", goal: GoalXZ(userState.woodExploreGoal.x, userState.woodExploreGoal.z, 3), allowDig: true, allowPlace: false, reason: "wood_explore", label };
      }
      return { op: "goal", goal: GoalXZ(fx + Math.cos(ang) * 24, fz + Math.sin(ang) * 24, 3), allowDig: true, allowPlace: false, reason: "wood_explore", label };
    },
  };
}

export function BranchMineOreTask(targetId, pickLv = 1, label = "鉱石採掘") {
  return {
    kind: "BranchMineOreTask",
    resolve(ctx) {
      const { botPos, readId, invCounts, gate, ownerId = "", botId = "", dimId = "minecraft:overworld", surfaceY = 64, biomeId = "", xray = true, userState, squadSize = 1, squadAnchor = null, nowMs = Date.now() } = ctx;
      const oreSt = userState?.oreState || createOreMinerState(userState?.botIndex || 0);
      if (userState && !userState.oreState) userState.oreState = oreSt;

      if (userState && dimId === "minecraft:overworld" && squadSize >= 2 && botPos.y >= surfaceY - 3 && !userState.mineStartReached && squadAnchor) {
        userState.mineStartPos ||= computeSquadMineStart(squadAnchor, userState.botIndex, squadSize, 16);
        if (!userState.mineStartAt) userState.mineStartAt = nowMs;
        const timedOut = (nowMs - userState.mineStartAt >= 15000) || ((userState.mineStartFails || 0) >= 2);
        const mp = userState.mineStartPos;
        if (!timedOut && mp && Math.hypot(botPos.x - mp.x, botPos.z - mp.z) > 3.0) {
          return { op: "goal", goal: GoalXZ(mp.x, mp.z, 2), allowDig: true, allowPlace: false, reason: "squad_mine_spread", label: "採掘地点へ展開" };
        }
        userState.mineStartReached = true;
      } else if (userState && botPos.y < surfaceY - 3) {
        userState.mineStartReached = true;
      }

      const fxM = Math.floor(botPos.x), fyM = Math.floor(botPos.y), fzM = Math.floor(botPos.z);
      const hazardCols = userState ? (userState.hazardCols ||= new Set()) : null;
      const isHazardCol = hazardCols ? (cx, cz) => hazardCols.has(`${cx},${cz}`) : null;

      // Active horizontal relocation away from a hazard/stalled column
      if (userState?.mineRelocateGoal) {
        const rg = userState.mineRelocateGoal;
        const distRg = Math.hypot(fxM - rg.x, fzM - rg.z);
        if (distRg <= 3.0 || (nowMs - (rg.startedAt || 0) >= 15000)) {
          userState.mineRelocateGoal = null;
          userState.hazardEscapeStreak = 0;
        } else {
          return { op: "goal", goal: GoalXZ(rg.x, rg.z, 2), allowDig: true, allowPlace: true, reason: rg.reason || "relocate_hazard_mine", label };
        }
      }

      const isCobble = targetId === "minecraft:cobblestone";
      const wantCoal = !isCobble && dimId === "minecraft:overworld" && !/diamond/.test(targetId || "") && ((invCounts?.["minecraft:coal"] || 0) + (invCounts?.["minecraft:charcoal"] || 0)) < 4;
      const nearbyPeer = ownerId ? findNearbySquadPeer(ownerId, dimId, botId, botPos, 5, nowMs) : null;
      const scaffoldItem = pickScaffoldBlockId(invCounts);
      const os = stepBranchMiner(oreSt, {
        readId, botPos, targetId: isCobble ? "minecraft:iron_ore" : targetId, pickLevel: Math.max(1, pickLv),
        wantCoal, isBanned: (pt) => (gate ? isTargetBanned(gate, pt, nowMs) : false) || (ownerId ? isClaimedBySquadPeer(ownerId, dimId, botId, "ore", pt, nowMs) : false),
        isHazardCol, scaffoldItem,
        dimId, surfaceY, biomeId, xray: isCobble ? false : !!xray, nowMs, nearbyPeer,
      });

      // Task-level macro progress watch (covers BOTH STRIP_MINE and MINE_VISIBLE oscillation/cave traps)
      if (userState) {
        const effTargetY = Number.isFinite(os.targetY) ? os.targetY : targetYForOre(isCobble ? "minecraft:iron_ore" : targetId, { dimId, surfaceY, biomeId });
        const curTargetCount = (invCounts?.["minecraft:diamond"] || 0)
          + (invCounts?.["minecraft:raw_iron"] || 0) + (invCounts?.["minecraft:iron_ingot"] || 0)
          + (invCounts?.["minecraft:coal"] || 0) + (invCounts?.[targetId] || 0);
        const yDist = Math.abs(fyM - effTargetY);
        const pw = userState.progressWatch;
        if (!pw || pw.targetId !== targetId) {
          userState.progressWatch = { targetId, lastProgressAt: nowMs, lastCount: curTargetCount, bestYDist: yDist, anchorX: fxM, anchorZ: fzM, escalations: 0 };
        } else {
          const movedHoriz = Math.hypot(fxM - pw.anchorX, fzM - pw.anchorZ);
          if (curTargetCount > pw.lastCount || yDist < pw.bestYDist - 1 || movedHoriz >= 8) {
            pw.lastProgressAt = nowMs;
            pw.lastCount = Math.max(pw.lastCount, curTargetCount);
            pw.bestYDist = Math.min(pw.bestYDist, yDist);
            if (movedHoriz >= 8) { pw.anchorX = fxM; pw.anchorZ = fzM; }
          } else if (nowMs - pw.lastProgressAt >= 45000) {
            if (hazardCols) hazardCols.add(`${fxM},${fzM}`);
            if (os.ore && gate) banTargetCell(gate, os.ore, "macro_stall_ore", nowMs);
            oreSt._xrayHit = null;
            oreSt.lastBrokenOre = null;
            pw.escalations = (pw.escalations || 0) + 1;
            const ang = ((userState.exploreAngle || 0) + 1.83) % (Math.PI * 2);
            userState.exploreAngle = ang;
            const dist = Math.min(24, 14 + pw.escalations * 2);
            userState.mineRelocateGoal = { x: Math.floor(fxM + Math.cos(ang) * dist), z: Math.floor(fzM + Math.sin(ang) * dist), startedAt: nowMs, reason: "macro_stall_relocate" };
            pw.lastProgressAt = nowMs;
            pw.bestYDist = yDist;
            pw.anchorX = fxM;
            pw.anchorZ = fzM;
            oreSt.dirIdx = (oreSt.dirIdx + 1) % 4;
            return { op: "goal", goal: GoalXZ(userState.mineRelocateGoal.x, userState.mineRelocateGoal.z, 2), allowDig: true, allowPlace: true, reason: "macro_stall_relocate", label };
          }
        }
      }

      if (os.hazardOre && gate) banTargetCell(gate, os.hazardOre, "hazard_blocked", nowMs);

      if (os.mode === "MINE_VISIBLE" && os.ore) {
        if (userState) userState.hazardEscapeStreak = 0;
        if (ownerId) claimSquadResource(ownerId, dimId, botId, "ore", os.ore, 6, 20000, nowMs);
        if (os.action === "tunnel_to_ore" && os.dig) return { op: "break", cell: os.dig, ore: os.ore, reason: "tunnel_to_ore", label };
        if (os.action === "step_to_ore" && os.dest) return { op: "goal", goal: GoalBlock(os.dest.x, os.dest.y, os.dest.z), targetCell: { x: os.ore.x, y: os.ore.y, z: os.ore.z }, allowDig: true, allowPlace: true, reason: "step_to_ore", label };
        const o = os.ore;
        if (eyeDist(botPos, o.x, o.y, o.z) <= WORK_REACH_EYE) {
          return { op: "break", cell: { x: o.x, y: o.y, z: o.z, typeId: o.typeId }, ore: o, reason: "mine_ore", label };
        }
        return { op: "goal", goal: GoalNear(o.x, o.y, o.z, 1), targetCell: { x: o.x, y: o.y, z: o.z }, allowDig: true, allowPlace: false, reason: "approach_ore", label };
      }

      if (os.mode === "STRIP_MINE") {
        if (os.action === "plug_lava" && os.place && os.item) {
          return { op: "place_block", place: os.place, item: os.item, targetY: os.targetY, reason: "plug_lava", label };
        }
        if (os.action === "dig" && os.dig) {
          if (userState) userState.hazardEscapeStreak = 0;
          return { op: "break", cell: os.dig, targetY: os.targetY, reason: `branch_${os.subMode || "dig"}`, label };
        }
        if (os.action === "step" && os.dest) {
          if (userState) userState.hazardEscapeStreak = 0;
          return { op: "goal", goal: GoalBlock(os.dest.x, os.dest.y, os.dest.z), allowDig: true, allowPlace: false, targetY: os.targetY, reason: `branch_${os.subMode || "step"}`, label };
        }
      }

      // All 4 directions blocked by lava/unbreakable/hazardCols: persistently mark this column & relocate horizontally
      if (hazardCols) hazardCols.add(`${fxM},${fzM}`);
      const onWaterOrSurface = fyM >= surfaceY - 3 || WATER_RE.test(readId(fxM, fyM - 1, fzM) || "");
      if (userState) userState.hazardEscapeStreak = (userState.hazardEscapeStreak || 0) + 1;
      if (onWaterOrSurface || (userState && userState.hazardEscapeStreak >= 2)) {
        const ang = ((userState?.exploreAngle || 0) + 1.83) % (Math.PI * 2);
        if (userState) {
          userState.exploreAngle = ang;
          userState.hazardEscapeStreak = 0;
          userState.mineRelocateGoal = { x: Math.floor(fxM + Math.cos(ang) * 14), z: Math.floor(fzM + Math.sin(ang) * 14), startedAt: nowMs, reason: onWaterOrSurface ? "relocate_dry_mine" : "relocate_hazard_mine" };
        }
        return { op: "goal", goal: GoalXZ(Math.floor(fxM + Math.cos(ang) * 14), Math.floor(fzM + Math.sin(ang) * 14), 2), allowDig: true, allowPlace: true, reason: onWaterOrSurface ? "relocate_dry_mine" : "relocate_hazard_mine", label };
      }
      return { op: "goal", goal: GoalYLevel(fyM + 3), allowDig: true, allowPlace: true, reason: "mine_escape_hazard", label };
    },
  };
}

export function CataloguedResourceTask(goalInput) {
  const goal = typeof goalInput === "string" ? parseGoalCommand(goalInput) : goalInput;
  if (!goal) return null;
  return {
    kind: "CataloguedResourceTask",
    goal,
    resolve(ctx) {
      if (goal.kind === "ore") {
        const haveN = (ctx.squadInvCounts?.[goal.targetId] ?? ctx.invCounts?.[goal.targetId]) || 0;
        if (haveN >= (goal.need || 4)) return { op: "done", goalKind: goal.kind, have: haveN, label: goal.label || goal.targetId };
        return BranchMineOreTask(goal.targetId, Math.max(goal.targetId === "minecraft:obsidian" ? 4 : 2, ctx.pickLevel || 2), goal.label || "鉱石採掘");
      }
      if (ctx.squadInvCounts) {
        const sqDone = resolveNextTaskFromInventory(goal, ctx.squadInvCounts, {});
        if (sqDone?.action === "goal_done") return { op: "done", goalKind: goal.kind, have: sqDone.have, label: "目標達成" };
      }
      if ((ctx.pickLevel || 0) < 1 && (ctx.dimId || "minecraft:overworld") === "minecraft:overworld" && /^(diamond|diamond_armor|iron|gold|cobble|coal)$/.test(goal.kind)) {
        const invC = ctx.invCounts || {};
        const logsN = countLogs(invC), planksN = countPlanks(invC), sticksN = invC["minecraft:stick"] || 0;
        const isUnderground = (ctx.botPos?.y ?? 64) < (ctx.surfaceY ?? 64) - 5;
        const canRemakePickNow = (sticksN >= 2 || planksN >= 2 || logsN >= 1) && ((invC["minecraft:iron_ingot"] || 0) >= 3 || countCobble(invC) >= 3 || (isUnderground && (planksN >= 5 || logsN >= 2)));
        const woodEq = logsN + Math.floor(planksN / 4) + Math.floor(sticksN / 8);
        const wantWoodEq = isUnderground ? 1 : ((ctx.userState?.woodFrontierCount || 0) >= 3 ? 3 : 8);
        if (!canRemakePickNow && woodEq < wantWoodEq) return CollectWoodTask("初期原木確保");
      }
      const sub = resolveNextTaskFromInventory(goal, ctx.invCounts || {}, { pickLowDurability: !!ctx.pickLowDurability });
      if (!sub || sub.action === "idle") return { op: "none" };
      if (sub.action === "goal_done") return { op: "done", goalKind: goal.kind, have: sub.have, label: "目標達成" };
      if (sub.action === "craft") return CraftTask(sub.recipe, sub.label);
      if (sub.action === "smelt_iron") return SmeltTask(sub.label);
      if (sub.action === "gather_wood") return CollectWoodTask(sub.label);
      if (sub.action === "gather_cobble") return BranchMineOreTask("minecraft:cobblestone", Math.max(1, ctx.pickLevel || 1), sub.label);
      if (sub.action === "gather_ore") return BranchMineOreTask(sub.targetId, sub.pickLv || ctx.pickLevel || 2, sub.label);
      return { op: "none" };
    },
  };
}

export function BeatMinecraftTask(rawGoal = "beat_minecraft") {
  return {
    kind: "BeatMinecraftTask",
    rawGoal,
    resolve(ctx) {
      const {
        invCounts = {}, botPos, readId, pickLevel = 0, dimId = "minecraft:overworld",
        userState, squadSize = 1, equippedIds = [], hpRatio = 1,
        dragonDefeated = false, strongholdPortalFound = false, knownPortalPos = null,
        blazes = [], nearestPiglin = null, nearestHoglin = null, droppedPearlPos = null,
        endFrames = [], endPortalCenter = null,
        dragonAlive = true, dragonPerched = false, dragonHeadPos = null, dragonDist = Infinity, dragonEntityId = null,
        crystals = [], breathClouds = [],
      } = ctx;

      const fx = Math.floor(botPos.x), fy = Math.floor(botPos.y), fz = Math.floor(botPos.z);
      if (dragonDefeated) return { op: "done", goalKind: "dragon", have: 1, label: "エンドラ討伐完了" };

      // Stage 1: End Dragon Fight
      if (dimId === "minecraft:the_end") {
        for (const c of breathClouds) {
          if (Math.hypot(botPos.x - c.x, botPos.z - c.z) <= (c.r || 3.5) + 1.5) {
            const ang = Math.atan2(botPos.z - c.z, botPos.x - c.x);
            return { op: "goal", goal: GoalNear(botPos.x + Math.cos(ang) * 7, botPos.y, botPos.z + Math.sin(ang) * 7, 1), allowDig: false, allowPlace: false, label: "ブレス回避" };
          }
        }
        if (!dragonAlive) {
          return { op: "goal", goal: GoalBlock(0, 65, 0), allowDig: false, allowPlace: false, safePitch: 55, label: "帰還ポータル" };
        }
        if (crystals.length > 0) {
          const tgt = crystals[0];
          if ((invCounts["minecraft:bow"] || 0) > 0 && (invCounts["minecraft:arrow"] || 0) > 0 && !tgt.caged) {
            return { op: "shoot_target", target: tgt, label: "クリスタル狙撃" };
          }
          if (tgt.dist <= 4.2 && tgt.id) return { op: "attack", entityId: tgt.id, targetPos: tgt, label: "クリスタル破壊" };
          return { op: "goal", goal: GoalNear(tgt.x, tgt.y, tgt.z, 2), allowDig: true, allowPlace: true, label: "クリスタル登攀" };
        }
        if (dragonPerched && dragonHeadPos) {
          if (dragonDist <= 4.5 && dragonEntityId) return { op: "attack", entityId: dragonEntityId, targetPos: dragonHeadPos, label: "ドラゴン斬撃" };
          return { op: "goal", goal: GoalNear(dragonHeadPos.x, dragonHeadPos.y, dragonHeadPos.z, 2), allowDig: false, allowPlace: false, label: "ドラゴン接近" };
        }
        return { op: "goal", goal: GoalNear(0, 64, 0, 2), allowDig: false, allowPlace: false, safePitch: 55, label: "中央待機" };
      }

      const rods = invCounts["minecraft:blaze_rod"] || 0;
      const bp = invCounts["minecraft:blaze_powder"] || 0;
      const pearls = invCounts["minecraft:ender_pearl"] || 0;
      const eyes = invCounts["minecraft:ender_eye"] || 0;

      // Stage 2: Return to Overworld when 7+ blaze rods and 12+ pearls/eyes ready
      if (dimId === "minecraft:nether" && (rods * 2 + bp + eyes) >= 12 && (pearls + eyes) >= 12) {
        if (knownPortalPos) return { op: "goal", goal: GoalBlock(knownPortalPos.x, knownPortalPos.y, knownPortalPos.z), allowDig: true, allowPlace: true, label: "ネザー帰還" };
        const ang = userState?.exploreAngle ?? 0;
        return { op: "goal", goal: GoalXZ(fx + Math.cos(ang) * 16, fz + Math.sin(ang) * 16, 3), allowDig: true, allowPlace: true, label: "帰還ポータル探索" };
      }

      // Stage 3: Nether (Gold Armor -> Blaze Rods -> Piglin Barter)
      if (dimId === "minecraft:nether") {
        const hasGold = equippedIds.some((id) => /golden_/.test(id || ""));
        if (!hasGold) {
          for (const gItem of ["minecraft:golden_boots", "minecraft:golden_helmet"]) {
            if ((invCounts[gItem] || 0) > 0) return { op: "equip_gold", item: gItem, label: "金防具装備" };
          }
          if ((invCounts["minecraft:gold_ingot"] || 0) >= 4) return CraftTask("golden_boots", "金ブーツ作成");
          return BranchMineOreTask("minecraft:nether_gold_ore", Math.max(2, pickLevel), "ネザー金採掘");
        }
        if (rods * 2 + bp + eyes < 12) {
          if (hpRatio < 0.35 && blazes.length > 0) return { op: "goal", goal: GoalRunAway(botPos, 10), allowDig: false, allowPlace: false, label: "ブレイズ退避" };
          const safeBlaze = blazes.find((b) => {
            const bx = Math.floor(b.x), by = Math.floor(b.y), bz = Math.floor(b.z);
            for (let dy = 1; dy <= 4; dy++) {
              const id = readId(bx, by - dy, bz);
              if (!id || PASSABLE_RE.test(id)) continue;
              if (/lava|fire|magma/.test(id)) return false;
              return true;
            }
            return false;
          });
          if (safeBlaze) {
            if (safeBlaze.dist <= 4.2) return { op: "attack", entityId: safeBlaze.id, targetPos: safeBlaze, label: "ブレイズ討伐" };
            return { op: "goal", goal: GoalNear(safeBlaze.x, safeBlaze.y, safeBlaze.z, 2), allowDig: true, allowPlace: false, label: "ブレイズ接近" };
          }
          const angB = userState?.exploreAngle ?? 0;
          return { op: "goal", goal: GoalXZ(fx + Math.cos(angB) * 20, fz + Math.sin(angB) * 20, 4), allowDig: true, allowPlace: false, label: "要塞探索" };
        }
        if (nearestHoglin && nearestHoglin.dist <= 8) return { op: "goal", goal: GoalRunAway(nearestHoglin, 10), allowDig: false, allowPlace: false, label: "ホグリン回避" };
        if (droppedPearlPos) return { op: "goal", goal: GoalNear(droppedPearlPos.x, droppedPearlPos.y, droppedPearlPos.z, 1), allowDig: false, allowPlace: false, label: "パール回収" };
        if ((invCounts["minecraft:gold_ingot"] || 0) < 1) return BranchMineOreTask("minecraft:nether_gold_ore", Math.max(2, pickLevel), "交易金採掘");
        if (nearestPiglin) {
          if (nearestPiglin.dist <= 3.5) return { op: "trade_gold_piglin", piglin: nearestPiglin, label: "ピグリン交易" };
          return { op: "goal", goal: GoalNear(nearestPiglin.x, nearestPiglin.y, nearestPiglin.z, 2), allowDig: true, allowPlace: false, label: "ピグリン接近" };
        }
        const angP = (userState?.exploreAngle ?? 0) + 1.0;
        return { op: "goal", goal: GoalXZ(fx + Math.cos(angP) * 18, fz + Math.sin(angP) * 18, 4), allowDig: true, allowPlace: false, label: "ピグリン探索" };
      }

      // Stage 4: Overworld -> Stronghold / End Portal / Craft Eyes / Nether Prep
      if (eyes < 12 && (bp + rods * 2) >= 12 - eyes && (pearls + eyes) >= 12) {
        if (bp < 12 - eyes && rods >= 1) return CraftTask("blaze_powder", "ブレイズパウダー作成");
        return CraftTask("ender_eye", "エンダーアイ作成");
      }
      if (strongholdPortalFound) {
        const empty = endFrames.find((f) => !f.filled);
        if (empty && eyes > 0) {
          if (eyeDist(botPos, empty.x, empty.y, empty.z) <= 4.0) return { op: "fill_end_frame", target: empty, label: "エンドポータル装填" };
          return { op: "goal", goal: GoalNear(empty.x, empty.y, empty.z, 2), allowDig: true, allowPlace: false, label: "ポータル接近" };
        }
        if (endPortalCenter) return { op: "goal", goal: GoalBlock(endPortalCenter.x, endPortalCenter.y, endPortalCenter.z), allowDig: false, allowPlace: false, label: "エンド突入" };
        return { op: "goal", goal: GoalYLevel(20), allowDig: true, allowPlace: false, label: "ポータル部屋探索" };
      }
      if (eyes >= 12) {
        const th = userState?.strongholdTri?.throws?.length || 0;
        if (th === 0 || (th === 1 && Math.hypot(botPos.x, botPos.z) >= 24)) return { op: "throw_eye", label: "エンダーアイ投擲" };
        if (th === 1) return { op: "goal", goal: GoalXZ(fx + 28, fz, 4), allowDig: true, allowPlace: false, label: "三角測量移動" };
        if (userState?.strongholdTri?.estimate && Math.hypot(botPos.x - userState.strongholdTri.estimate.x, botPos.z - userState.strongholdTri.estimate.z) > 6) {
          const es = userState.strongholdTri.estimate;
          return { op: "goal", goal: GoalXZ(es.x, es.z, 4), allowDig: true, allowPlace: false, label: "要塞移動" };
        }
        return { op: "goal", goal: GoalYLevel(20), allowDig: true, allowPlace: false, label: "要塞掘削" };
      }
      if (pickLevel < 3) return CataloguedResourceTask({ kind: "pickaxe", level: 3 });
      if (knownPortalPos) return { op: "goal", goal: GoalBlock(knownPortalPos.x, knownPortalPos.y, knownPortalPos.z), allowDig: true, allowPlace: false, label: "ネザー突入" };
      if ((invCounts["minecraft:obsidian"] || 0) >= 10) {
        return { op: "build_portal", pos: { x: fx + 2, y: fy, z: fz }, label: "ポータル建築" };
      }
      if (pickLevel < 4) return CataloguedResourceTask({ kind: "pickaxe", level: 4 });
      return BranchMineOreTask("minecraft:obsidian", 4, "黒曜石採掘");
    },
  };
}

function countItemOrAlias(invCounts, itemId) {
  if (!invCounts || !itemId) return 0;
  if (itemId === "minecraft:oak_log") return countLogs(invCounts);
  if (itemId === "minecraft:oak_planks") return countPlanks(invCounts);
  if (itemId === "minecraft:cobblestone") return (invCounts["minecraft:cobblestone"] || 0) + (invCounts["minecraft:cobbled_deepslate"] || 0);
  if (itemId === "minecraft:coal") return (invCounts["minecraft:coal"] || 0) + (invCounts["minecraft:charcoal"] || 0);
  if (itemId === "minecraft:wool") {
    let n = 0;
    for (const [k, v] of Object.entries(invCounts)) {
      if (/_wool$|^minecraft:wool$/.test(k)) n += v || 0;
    }
    return n;
  }
  return invCounts[itemId] || 0;
}

export function CollectGenericBlockTask(spec) {
  const targetId = spec?.targetId || "minecraft:cobblestone";
  const blocks = Array.isArray(spec?.blocks) && spec.blocks.length ? spec.blocks : [targetId];
  const need = spec?.need || 16;
  const yHint = spec?.yHint ?? 64;
  const label = spec?.label || targetId.replace(/^minecraft:/, "");

  return {
    kind: "CollectGenericBlockTask",
    resolve(ctx) {
      const invCounts = ctx.invCounts || {};
      const counts = ctx.squadInvCounts || invCounts;
      const have = countItemOrAlias(counts, targetId);
      if (have >= need) return { op: "done", goalKind: "collect_block", targetId, have, label: `${label}完了` };

      // If underground ore / deep stone, reuse BranchMineOreTask directly
      if (yHint < 46 && blocks[0]) {
        const minPick = /(diamond|emerald|redstone|gold)/.test(targetId) ? 3
          : /(ancient_debris|obsidian)/.test(targetId) ? 4
          : /(iron|lapis|copper)/.test(targetId) ? 2 : 1;
        if ((ctx.pickLevel || 0) < minPick) {
          if (minPick >= 4) return CataloguedResourceTask({ kind: "diamond", need: 3 });
          if (minPick >= 3) return CataloguedResourceTask({ kind: "iron", need: 6 });
          if (minPick >= 2) return CataloguedResourceTask({ kind: "cobble", need: 6 });
          return CollectWoodTask(3);
        }
        return BranchMineOreTask(blocks[0], minPick, `${label}採掘`);
      }

      // Surface/shallow block scan (radius 10, dy -2..+4)
      const { botPos, readId, gate, nowMs = Date.now(), userState } = ctx;
      if (botPos && readId) {
        const bx = Math.floor(botPos.x), by = Math.floor(botPos.y), bz = Math.floor(botPos.z);
        const blockSet = new Set(blocks);
        let best = null, bestD = Infinity;
        for (let r = 1; r <= 10 && !best; r++) {
          for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
              if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
              for (let dy = -2; dy <= 4; dy++) {
                const x = bx + dx, y = by + dy, z = bz + dz;
                const id = readId(x, y, z);
                if (!id || !blockSet.has(id)) continue;
                if (gate && isTargetBanned(gate, { x, y, z }, nowMs)) continue;
                const d = Math.hypot(dx, dy, dz);
                if (d < bestD) { bestD = d; best = { x, y, z, typeId: id }; }
              }
            }
          }
        }
        if (best) {
          if (eyeDist(botPos, best.x, best.y, best.z) <= 3.8) {
            return { op: "break", cell: best, label: `${label}採取` };
          }
          return { op: "goal", goal: GoalNear(best.x + 0.5, best.y, best.z + 0.5, 2), allowDig: true, allowPlace: false, label: `${label}へ移動` };
        }
        const ang = ((userState?.botIndex || 0) * 1.05) + Math.floor(nowMs / 8000) * 0.9;
        return { op: "goal", goal: GoalXZ(bx + Math.cos(ang) * 20, bz + Math.sin(ang) * 20, 4), allowDig: true, allowPlace: false, label: `${label}探索` };
      }
      return { op: "none" };
    },
  };
}

export function HuntMobTask(spec) {
  const mobs = Array.isArray(spec?.mobs) && spec.mobs.length ? spec.mobs : [spec?.targetId || "minecraft:zombie"];
  const mobSet = new Set(mobs);
  const dropItem = spec?.dropItem || null;
  const need = spec?.need || 3;
  const label = spec?.label || "モブ";

  return {
    kind: "HuntMobTask",
    resolve(ctx) {
      const { botPos, invCounts = {}, squadInvCounts, nearbyEntities = [], userState, nowMs = Date.now() } = ctx;
      const counts = squadInvCounts || invCounts;
      if (dropItem) {
        const have = countItemOrAlias(counts, dropItem);
        if (have >= need) return { op: "done", goalKind: "hunt", targetId: dropItem, have, label: `${label}完了` };
      } else if ((userState?.huntKills || 0) >= need) {
        return { op: "done", goalKind: "hunt", targetId: spec?.targetId, have: userState.huntKills, label: `${label}討伐完了` };
      }

      if (!botPos) return { op: "none" };
      let best = null, bestD = Infinity;
      for (const e of nearbyEntities) {
        if (!e?.location || !mobSet.has(e.typeId)) continue;
        const d = Math.hypot(e.location.x - botPos.x, e.location.y - botPos.y, e.location.z - botPos.z);
        if (d < bestD) { bestD = d; best = e; }
      }
      if (best) {
        if (bestD <= 3.1) {
          return { op: "attack", entity: best, entityId: best.id, targetPos: best.location, hookEvent: "combat:attack", label: `${label}討伐` };
        }
        return { op: "goal", goal: GoalNear(best.location.x, best.location.y, best.location.z, 2), allowDig: false, allowPlace: false, label: `${label}追跡` };
      }

      const ang = ((userState?.botIndex || 0) * 1.1) + Math.floor(nowMs / 7000) * 0.85;
      const fx = Math.floor(botPos.x), fz = Math.floor(botPos.z);
      return { op: "goal", goal: GoalXZ(fx + Math.cos(ang) * 20, fz + Math.sin(ang) * 20, 4), allowDig: false, allowPlace: false, label: `${label}探索` };
    },
  };
}

export function CraftCatalogTask(spec, depth = 0) {
  const targetId = spec?.targetId;
  const need = spec?.need || 1;
  const label = spec?.label || String(targetId || "").replace(/^minecraft:/, "");

  return {
    kind: "CraftCatalogTask",
    resolve(ctx) {
      if (!targetId || depth > 5) return { op: "none" };
      const invCounts = ctx.invCounts || {};
      const have = countItemOrAlias(invCounts, targetId);
      if (have >= need) return { op: "done", goalKind: "craft", targetId, have, label: `${label}完了` };

      const recipe = RECIPE_CATALOG[targetId];
      if (!recipe) {
        const blk = BLOCK_CATALOG[targetId];
        if (blk) return CollectGenericBlockTask({ targetId, blocks: blk.blocks, yHint: blk.yHint, need, label: blk.label });
        const mob = Object.values(MOB_CATALOG).find((m) => m.dropItem === targetId);
        if (mob) return HuntMobTask({ targetId, mobs: mob.mobs, dropItem: targetId, need, label: mob.label });
        return { op: "none" };
      }

      const batches = Math.max(1, Math.ceil((need - have) / (recipe.out || 1)));
      // Check fuel for smelt recipes
      if (recipe.kind === "smelt") {
        const fuel = (invCounts["minecraft:coal"] || 0) + (invCounts["minecraft:charcoal"] || 0);
        if (fuel < 1 && countPlanks(invCounts) < 2) {
          if (countLogs(invCounts) >= 1) return CraftTask("planks", "燃料板材作成");
          return CataloguedResourceTask({ kind: "coal", need: Math.max(2, batches) });
        }
      }

      for (const [inId, perBatch] of Object.entries(recipe.inputs || {})) {
        const req = perBatch * batches;
        if (countItemOrAlias(invCounts, inId) < req) {
          if (RECIPE_CATALOG[inId]) {
            return CraftCatalogTask({ targetId: inId, need: req, label: inId.replace(/^minecraft:/, "") }, depth + 1);
          }
          if (inId === "minecraft:oak_log") return CollectWoodTask(req);
          const blk = BLOCK_CATALOG[inId];
          if (blk) return CollectGenericBlockTask({ targetId: inId, blocks: blk.blocks, yHint: blk.yHint, need: req, label: blk.label });
          const mob = Object.values(MOB_CATALOG).find((m) => m.dropItem === inId);
          if (mob) return HuntMobTask({ targetId: inId, mobs: mob.mobs, dropItem: inId, need: req, label: mob.label });
          return { op: "none" };
        }
      }

      return { op: "craft_catalog", targetId, recipe, label: `${label}作成` };
    },
  };
}

export function ArmorSetTask(spec) {
  const pieces = Array.isArray(spec?.pieces) ? spec.pieces : [];
  const label = spec?.label || "防具一式";
  return {
    kind: "ArmorSetTask",
    resolve(ctx) {
      const invCounts = ctx.invCounts || {};
      for (const piece of pieces) {
        if ((invCounts[piece] || 0) < 1) {
          return CraftCatalogTask({ targetId: piece, need: 1, label });
        }
      }
      return { op: "done", goalKind: "armor_set", have: pieces.length, label: `${label}完了` };
    },
  };
}
