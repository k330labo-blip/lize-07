// lize_core/nether_tasks.js — Nether resource stage (blaze/pearl split, return, relight) & Overworld EyePrepTask

import { GoalBlock, GoalNear, GoalXZ } from "../lize_nav/goals.js";
import { LAVA_RE, PASSABLE_RE } from "../lize_nav/blocks.js";
import { getSquadBotPos } from "./trackers.js";
import { claimJob, getTeamCounts, holderOf, jobOpenMs, progressJob, teamCount } from "./team_board.js";

export const ROD_POWDER_TARGET = 14;
export const PEARL_TARGET = 14;
export const EYES_DONE = 12;

const GROUP_ANGLES_DEG = [0, 120, 240, 60, 180, 300];
const ROTATE_STEP_RAD = (75 * Math.PI) / 180;

export function getNetherTotals(ctx) {
  const inv = ctx?.invCounts || {};
  const ownerId = ctx?.ownerId || null;
  const tc = ownerId ? getTeamCounts(ownerId) : null;
  const useTeam = !!(tc && Object.keys(tc).length > 0);
  const cnt = (id) => (useTeam ? teamCount(ownerId, id) : (inv[id] || 0));
  const rods = cnt("minecraft:blaze_rod");
  const powder = cnt("minecraft:blaze_powder");
  const pearls = cnt("minecraft:ender_pearl");
  const eyes = cnt("minecraft:ender_eye");
  return {
    rods,
    powder,
    pearls,
    eyes,
    rodPowder: rods * 2 + powder + eyes,
    pearlEyes: pearls + eyes,
  };
}

export function isNetherTeamReady(ctx) {
  const t = getNetherTotals(ctx);
  return t.rodPowder >= ROD_POWDER_TARGET && t.pearlEyes >= PEARL_TARGET;
}

export function netherGroupOf(botIndex = 0, squadSize = 1) {
  if (squadSize >= 2 && botIndex >= 3 && botIndex <= 5) return "pearl";
  return "blaze";
}

function initExploreState(userState, botIndex, botPos, nowMs) {
  const baseDeg = GROUP_ANGLES_DEG[botIndex] ?? ((botIndex * 60) % 360);
  if (!userState.netherExplore) {
    userState.netherExplore = {
      angle: (baseDeg * Math.PI) / 180,
      anchorX: Math.floor(botPos.x),
      anchorZ: Math.floor(botPos.z),
      anchorAt: nowMs,
    };
  }
  return userState.netherExplore;
}

function stepNetherExplore(ctx, label) {
  const { botPos, botIndex = 0, bastionPos = null, userState = {}, nowMs = Date.now() } = ctx;
  const fx = Math.floor(botPos.x), fy = Math.floor(botPos.y), fz = Math.floor(botPos.z);
  const ex = initExploreState(userState, botIndex, botPos, nowMs);

  const moved = Math.hypot(fx - ex.anchorX, fz - ex.anchorZ);
  if (moved >= 10) {
    ex.anchorX = fx;
    ex.anchorZ = fz;
    ex.anchorAt = nowMs;
  } else if (nowMs - ex.anchorAt >= 60_000) {
    ex.angle = (ex.angle + ROTATE_STEP_RAD) % (Math.PI * 2);
    ex.anchorX = fx;
    ex.anchorZ = fz;
    ex.anchorAt = nowMs;
  }

  if (bastionPos) {
    const bAng = Math.atan2(bastionPos.z - botPos.z, bastionPos.x - botPos.x);
    let diff = Math.abs(ex.angle - bAng) % (Math.PI * 2);
    if (diff > Math.PI) diff = Math.PI * 2 - diff;
    if (diff < Math.PI / 3) {
      ex.angle = (ex.angle + Math.PI / 2) % (Math.PI * 2);
    }
  }

  const tx = fx + Math.round(Math.cos(ex.angle) * 24);
  const tz = fz + Math.round(Math.sin(ex.angle) * 24);
  const allowDig = true;
  if (fy >= 123) {
    return { op: "goal", goal: GoalNear(tx, 110, tz, 4), allowDig, allowPlace: false, label };
  }
  if (fy < 33) {
    return { op: "goal", goal: GoalNear(tx, 40, tz, 4), allowDig, allowPlace: true, label };
  }
  return { op: "goal", goal: GoalXZ(tx, tz, 4), allowDig, allowPlace: false, label };
}

function isOverLava(readId, x, y, z) {
  if (typeof readId !== "function") return false;
  const bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z);
  for (let dy = 0; dy <= 3; dy++) {
    const id = readId(bx, by - dy, bz);
    if (!id || PASSABLE_RE.test(id)) continue;
    return LAVA_RE.test(id);
  }
  return false;
}

function resolveBlazeJob(ctx, totals) {
  const { botPos, readId, fortressPos = null, nearbyEntities = [], userState = {}, nowMs = Date.now() } = ctx;
  if (!fortressPos) return stepNetherExplore(ctx, "要塞探索");

  // Pick up nearby dropped items (4.5..8m) if not above lava
  for (const e of nearbyEntities) {
    if (!e || e.typeId !== "minecraft:item" || !e.location) continue;
    const d = Math.hypot(e.location.x - botPos.x, e.location.y - botPos.y, e.location.z - botPos.z);
    if (d > 4.5 && d <= 8.0 && !isOverLava(readId, e.location.x, e.location.y, e.location.z)) {
      return { op: "goal", goal: GoalNear(e.location.x, e.location.y, e.location.z, 1), allowDig: false, allowPlace: false, label: "ドロップ回収" };
    }
  }

  const center = userState.netherPatrolCenter || fortressPos;
  const distToCenter = Math.hypot(center.x - botPos.x, center.z - botPos.z);
  if (distToCenter > 12 && !userState.netherPatrolCenter) {
    return { op: "goal", goal: GoalNear(fortressPos.x, fortressPos.y, fortressPos.z, 4), allowDig: true, allowPlace: false, label: "要塞へ移動" };
  }

  // Track rod progress at fortress; shift patrol center 30-40 blocks if 3m without progress
  if (!userState.netherRodWatch) {
    userState.netherRodWatch = { best: totals.rodPowder, at: nowMs };
  } else if (totals.rodPowder > userState.netherRodWatch.best) {
    userState.netherRodWatch = { best: totals.rodPowder, at: nowMs };
  } else if (nowMs - userState.netherRodWatch.at >= 180_000) {
    const shiftAng = ((userState.netherPatrolShift || 0) * 2.1 + 0.7) % (Math.PI * 2);
    userState.netherPatrolShift = (userState.netherPatrolShift || 0) + 1;
    userState.netherPatrolCenter = {
      x: Math.floor(fortressPos.x + Math.cos(shiftAng) * 35),
      y: fortressPos.y,
      z: Math.floor(fortressPos.z + Math.sin(shiftAng) * 35),
    };
    userState.netherRodWatch = { best: totals.rodPowder, at: nowMs };
    userState.netherPatrolTarget = null;
  }

  const pCenter = userState.netherPatrolCenter || fortressPos;
  const pt = userState.netherPatrolTarget;
  const arrived = pt && Math.hypot(pt.x - botPos.x, pt.z - botPos.z) <= 3.5;
  if (!pt || arrived || nowMs - (pt.at || 0) >= 20_000) {
    const seed = ((nowMs / 97) + (ctx.botIndex || 0) * 1.9) % (Math.PI * 2);
    const r = 8 + ((Math.floor(nowMs / 1000) + (ctx.botIndex || 0) * 5) % 16);
    userState.netherPatrolTarget = {
      x: Math.floor(pCenter.x + Math.cos(seed) * r),
      y: Math.max(33, Math.min(120, pCenter.y)),
      z: Math.floor(pCenter.z + Math.sin(seed) * r),
      at: nowMs,
    };
  }
  const tgt = userState.netherPatrolTarget;
  return { op: "goal", goal: GoalNear(tgt.x, tgt.y, tgt.z, 3), allowDig: true, allowPlace: false, label: "要塞巡回" };
}

function resolvePearlJob(ctx) {
  const { botPos, readId, endermen = [], nearbyEntities = [], warpedPos = null, userState = {}, nowMs = Date.now(), hpRatio = 1 } = ctx;
  for (const e of nearbyEntities) {
    if (!e || e.typeId !== "minecraft:item" || !e.location) continue;
    const d = Math.hypot(e.location.x - botPos.x, e.location.y - botPos.y, e.location.z - botPos.z);
    if (d > 4.5 && d <= 8.0 && !isOverLava(readId, e.location.x, e.location.y, e.location.z)) {
      return { op: "goal", goal: GoalNear(e.location.x, e.location.y, e.location.z, 1), allowDig: false, allowPlace: false, label: "ドロップ回収" };
    }
  }
  let best = null, bestD = Infinity;
  for (const e of endermen) {
    if (!e || Math.abs((e.y ?? botPos.y) - botPos.y) > 5) continue;
    if (!e.provoked && hpRatio < 0.7) continue;
    if (isOverLava(readId, e.x, e.y, e.z)) continue;
    const d = e.dist ?? Math.hypot(e.x - botPos.x, (e.y ?? botPos.y) - botPos.y, e.z - botPos.z);
    if (d < bestD) { bestD = d; best = e; }
  }
  if (best) {
    userState.lastEndermanSeenAt = nowMs;
    const eyeD = Math.hypot(best.x - botPos.x, (best.y + 1.4) - (botPos.y + 1.62), best.z - botPos.z);
    if (eyeD <= 4.2) {
      return { op: "attack", entityId: best.id, targetPos: best, label: "エンダーマン狩り" };
    }
    return { op: "goal", goal: GoalNear(best.x, best.y, best.z, 2), allowDig: false, allowPlace: false, label: "エンダーマン狩り" };
  }

  if (!userState.lastEndermanSeenAt) userState.lastEndermanSeenAt = nowMs;
  if (nowMs - userState.lastEndermanSeenAt >= 90_000) {
    const ex = initExploreState(userState, ctx.botIndex || 0, botPos, nowMs);
    ex.angle = (ex.angle + ROTATE_STEP_RAD) % (Math.PI * 2);
    userState.lastEndermanSeenAt = nowMs;
  }

  if (warpedPos) {
    const distW = Math.hypot(warpedPos.x - botPos.x, warpedPos.z - botPos.z);
    if (distW <= 10) userState.inWarpedForest = true;
    if (!userState.inWarpedForest) {
      return { op: "goal", goal: GoalNear(warpedPos.x, Math.max(33, warpedPos.y), warpedPos.z, 4), allowDig: true, allowPlace: false, label: "歪んだ森へ移動" };
    }
    // B-2: Orbit 6 points on radius-16 circle around warpedPos (never ping-pong back to move-to-warped)
    const wpIdx = (userState.warpedPatrolIdx || 0) % 6;
    const ang = (wpIdx * Math.PI * 2) / 6;
    const tx = Math.floor(warpedPos.x + Math.cos(ang) * 16);
    const tz = Math.floor(warpedPos.z + Math.sin(ang) * 16);
    const dWp = Math.hypot(tx - botPos.x, tz - botPos.z);
    if (dWp <= 4.0 || nowMs - (userState.warpedPatrolAt || 0) >= 25_000) {
      userState.warpedPatrolIdx = (wpIdx + 1) % 6;
      userState.warpedPatrolAt = nowMs;
    }
    const nIdx = (userState.warpedPatrolIdx || 0) % 6;
    const nAng = (nIdx * Math.PI * 2) / 6;
    const ntx = Math.floor(warpedPos.x + Math.cos(nAng) * 16);
    const ntz = Math.floor(warpedPos.z + Math.sin(nAng) * 16);
    return { op: "goal", goal: GoalXZ(ntx, ntz, 4), allowDig: true, allowPlace: false, label: "森内巡回" };
  }
  return stepNetherExplore(ctx, "森探索");
}

export function NetherStageTask() {
  return {
    kind: "NetherStageTask",
    resolve(ctx) {
      const totals = getNetherTotals(ctx);
      const { invCounts = {}, botPos, knownPortalPos = null, netherPortalRelightSite = null, botIndex = 0, squadSize = 1 } = ctx;

      // 1-2-2: Retreat to Overworld if bot lost essential Nether gear (pickaxe, sword, or golden boots)
      const equippedIds = Array.isArray(ctx.equippedIds) ? ctx.equippedIds : [];
      const hasSword = Object.keys(invCounts).some((k) => /_sword$/.test(k) && (invCounts[k] || 0) > 0);
      const hasGoldBoots = (invCounts["minecraft:golden_boots"] || 0) >= 1 || equippedIds.includes("minecraft:golden_boots");
      const gearLost = !!ctx.checkNetherGearLoss && ((ctx.pickLevel || 0) < 1 || !hasSword || !hasGoldBoots);

      // 1. Return to Overworld when both team targets are met or gear is lost
      if (gearLost || (totals.rodPowder >= ROD_POWDER_TARGET && totals.pearlEyes >= PEARL_TARGET)) {
        const retLabel = gearLost ? "ネザー撤退" : "ネザー帰還";
        if (knownPortalPos) {
          return { op: "goal", goal: GoalBlock(knownPortalPos.x, knownPortalPos.y, knownPortalPos.z), enterPortalCell: knownPortalPos, allowDig: true, allowPlace: true, label: retLabel };
        }
        if (netherPortalRelightSite && (invCounts["minecraft:flint_and_steel"] || 0) >= 1) {
          return { op: "build_portal", pos: netherPortalRelightSite, relightOnly: true, label: "ポータル再着火" };
        }
        return { ...stepNetherExplore(ctx, "帰還ポータル探索"), noReturn: true };
      }

      // 2. Own group's target first, then help the other group
      const grp = netherGroupOf(botIndex, squadSize);
      const needBlaze = totals.rodPowder < ROD_POWDER_TARGET;
      const needPearl = totals.pearlEyes < PEARL_TARGET;
      if (grp === "blaze") {
        return needBlaze ? resolveBlazeJob(ctx, totals) : resolvePearlJob(ctx);
      }
      return needPearl ? resolvePearlJob(ctx) : resolveBlazeJob(ctx, totals);
    },
  };
}

export function EyePrepTask() {
  return {
    kind: "EyePrepTask",
    resolve(ctx) {
      const totals = getNetherTotals(ctx);
      if (totals.eyes >= EYES_DONE) {
        return { op: "hold", label: "アイ準備完了" };
      }
      const { invCounts = {}, botPos, dimId = "minecraft:overworld", ownerId = null, botId = null, squadSize = 1, nowMs = Date.now() } = ctx;
      const rods = invCounts["minecraft:blaze_rod"] || 0;
      const bp = invCounts["minecraft:blaze_powder"] || 0;
      const pearls = invCounts["minecraft:ender_pearl"] || 0;
      const eyes = invCounts["minecraft:ender_eye"] || 0;

      if (squadSize <= 1 || !ownerId || !botId) {
        if (rods >= 1) return { op: "craft", recipe: "blaze_powder", label: "ブレイズパウダー作成" };
        if (bp >= 1 && pearls >= 1) return { op: "craft", recipe: "ender_eye", label: "エンダーアイ作成" };
        return { op: "hold", label: "アイ材料待機" };
      }

      const teamNow = Number.isFinite(ctx.gameMs) ? ctx.gameMs : nowMs;
      let holder = holderOf(ownerId, "eyes.maker", teamNow);
      const myPE = pearls + eyes;
      if (!holder && (myPE >= (ctx.maxPeerPearlEyes || 0) || jobOpenMs(ownerId, "eyes.maker", teamNow) >= 30_000)) {
        claimJob(ownerId, "eyes.maker", botId, teamNow);
        holder = holderOf(ownerId, "eyes.maker", teamNow);
      }

      if (holder === botId) {
        progressJob(ownerId, "eyes.maker", botId, totals.eyes, teamNow, totals.eyes);
        if (rods >= 1) return { op: "craft", recipe: "blaze_powder", label: "ブレイズパウダー作成" };
        if (bp >= 1 && pearls >= 1) return { op: "craft", recipe: "ender_eye", label: "エンダーアイ作成" };
        return { op: "hold", label: "アイ材料待機" };
      }

      if (rods >= 1) return { op: "craft", recipe: "blaze_powder", label: "ブレイズパウダー作成" };
      if (bp > 0 || pearls > 0 || eyes > 0) {
        const hPos = holder ? getSquadBotPos(ownerId, dimId, holder, nowMs) : null;
        if (hPos) {
          const d = Math.hypot(hPos.x - botPos.x, hPos.y - botPos.y, hPos.z - botPos.z);
          if (d <= 2.5) {
            return { op: "deliver_to_bot", targetId: holder, items: ["minecraft:blaze_powder", "minecraft:ender_pearl", "minecraft:ender_eye"], label: "アイ材料を届ける" };
          }
          return { op: "goal", goal: GoalNear(hPos.x, hPos.y, hPos.z, 2), allowDig: true, allowPlace: false, label: "アイ材料を届ける" };
        }
      }
      return { op: "hold", label: "担当待機" };
    },
  };
}
