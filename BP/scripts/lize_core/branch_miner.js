// lize_core/branch_miner.js — Unified Overworld + Nether parallel comb branch mining (Zero cave search, LOS-first X-ray guidance)

import { PASSABLE_RE, UNBREAKABLE_RE, WATER_RE, LAVA_RE, isDownwardBubbleColumn, isActivePortalFrame, isFallingBlockId } from "../lize_nav/blocks.js";

export const ORE_CFG = Object.freeze({
  SCAN_R: 24,
  MIN_DY: -3,
  MAX_DY: 6,
  XRAY_MIN_DY: -6,
  XRAY_MAX_DY: 8,
  XRAY_CACHE_MS: 800,
  XRAY_MISS_CACHE_MS: 2000,
  XRAY_INVALIDATE_DIST: 2.5,
  SCAN_CELL_BUDGET: 2400,
  PILLAR_DY: 4,
  BRANCH_LEN: 56,
  LANE_SPACING: 3,
});

const ORE_RE = /(_ore$|ancient_debris$)/;
const CARDINAL_4 = Object.freeze([[1, 0], [0, 1], [-1, 0], [0, -1]]);

export function requiredPickLevelForBlock(typeId) {
  const s = String(typeId || "").toLowerCase();
  if (/ancient_debris|obsidian|crying_obsidian/.test(s)) return 4;
  if (/diamond_ore|emerald_ore|gold_ore|redstone_ore/.test(s)) return 3;
  if (/iron_ore|lapis_ore|copper_ore/.test(s)) return 2;
  if (/(stone|cobblestone|coal_ore|nether_gold_ore|quartz_ore|deepslate|netherrack)/.test(s)) return 1;
  return 0;
}

export function targetYForOre(targetId, opts = {}) {
  const s = String(targetId || "").toLowerCase();
  const dim = String(opts.dimId || "minecraft:overworld").toLowerCase();
  const isNether = dim.includes("nether") || /(ancient_debris|netherite|nether_gold|quartz)/.test(s);
  if (isNether) return 15;
  if (/obsidian/.test(s)) return -54;
  if (/diamond|redstone/.test(s)) return -53;
  if (/gold/.test(s)) return /badlands|mesa/.test(String(opts.biomeId || "").toLowerCase()) ? 48 : -16;
  if (/lapis/.test(s)) return 0;
  if (/iron/.test(s)) return 16;
  if (/emerald/.test(s)) return 85;
  if (/coal/.test(s)) {
    const surfY = Number.isFinite(opts.surfaceY) ? opts.surfaceY : 64;
    return surfY >= 96 ? Math.min(96, surfY - 6) : 48;
  }
  if (/copper/.test(s)) return 48;
  return 16;
}

function oreMatchesGoal(blockId, targetId, wantCoal = false) {
  if (!blockId) return false;
  const b = blockId.toLowerCase();
  const t = String(targetId || "").toLowerCase();
  if (/obsidian/.test(t) && b.includes("obsidian")) return true;
  if (!ORE_RE.test(blockId)) return false;
  if (wantCoal && b.includes("coal_ore")) return true;
  if (/iron/.test(t) && b.includes("iron_ore")) return true;
  if (/coal/.test(t) && b.includes("coal_ore")) return true;
  if (/diamond/.test(t) && b.includes("diamond_ore")) return true;
  if (/gold/.test(t) && (b.includes("gold_ore") || b.includes("nether_gold_ore"))) return true;
  if (/quartz/.test(t) && b.includes("quartz_ore")) return true;
  if (/copper/.test(t) && b.includes("copper_ore")) return true;
  if (/redstone/.test(t) && b.includes("redstone_ore")) return true;
  if (/lapis/.test(t) && b.includes("lapis_ore")) return true;
  if (/emerald/.test(t) && b.includes("emerald_ore")) return true;
  if (/ancient_debris|netherite/.test(t) && (b.includes("ancient_debris") || b.includes("nether_gold_ore"))) return true;
  if (/^ore$|any_ore/.test(t)) return true;
  return false;
}

function memoRead(readId) {
  const m = new Map();
  return (x, y, z) => {
    const k = `${x},${y},${z}`;
    if (m.has(k)) return m.get(k);
    let v = null;
    try { v = readId(x, y, z); } catch {}
    m.set(k, v);
    return v;
  };
}

function isExposedOre(read, x, y, z) {
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    const id = read(x + dx, y + dy, z + dz);
    if (!id || PASSABLE_RE.test(id)) return true;
  }
  return false;
}

export function hasAdjacentLava(read, x, y, z) {
  for (const [dx, dy, dz] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
    const id = read(x + dx, y + dy, z + dz);
    if (id && LAVA_RE.test(id)) return true;
  }
  return false;
}

export function hasAdjacentHazard(read, x, y, z) {
  for (const [dx, dy, dz] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
    const id = read(x + dx, y + dy, z + dz);
    if (id && (LAVA_RE.test(id) || WATER_RE.test(id))) return true;
  }
  return false;
}

export function findNearestOre(readId, botPos, targetId, pickLevel = 2, opts = {}) {
  if (!readId || !botPos) return { hit: null, highTier: [] };
  const bx = Math.floor(botPos.x), by = Math.floor(botPos.y), bz = Math.floor(botPos.z);
  const maxR = opts.maxR || (opts.xray ? ORE_CFG.SCAN_R : 6);
  const minDy = opts.xray ? ORE_CFG.XRAY_MIN_DY : ORE_CFG.MIN_DY;
  const maxDy = opts.xray ? ORE_CFG.XRAY_MAX_DY : ORE_CFG.MAX_DY;
  const wantCoal = !!opts.wantCoal;
  const xray = !!opts.xray;
  const isBanned = typeof opts.isBanned === "function" ? opts.isBanned : null;
  const wantObsidian = /obsidian/.test(String(targetId || "").toLowerCase());
  const highTier = [];

  const checkCell = (dx, dy, dz, bestRef) => {
    const x = bx + dx, y = by + dy, z = bz + dz;
    let id = null;
    try { id = readId(x, y, z); } catch {}
    if (!id || (!ORE_RE.test(id) && !(wantObsidian && id === "minecraft:obsidian"))) return;
    if (isActivePortalFrame(readId, x, y, z)) return;
    if (!xray && !isExposedOre(readId, x, y, z)) return;
    if (y < 60 && hasAdjacentHazard(readId, x, y, z)) return;
    if (isBanned && isBanned({ x, y, z })) return;
    const needLv = requiredPickLevelForBlock(id);
    if (needLv > pickLevel) {
      if (highTier.length < 8) highTier.push({ x, y, z, typeId: id, needLv });
      return;
    }
    if (!oreMatchesGoal(id, targetId, wantCoal)) return;
    const d = Math.hypot(dx, dy * 1.2, dz);
    if (d < bestRef.bestD) {
      bestRef.bestD = d;
      bestRef.hit = { x, y, z, typeId: id, dist: +d.toFixed(1), needsPillar: dy >= ORE_CFG.PILLAR_DY };
    }
  };

  const scanState = opts.scanState || null;
  const cellBudget = scanState ? (opts.cellBudget || ORE_CFG.SCAN_CELL_BUDGET) : Infinity;
  let startR = 1;
  if (scanState && scanState.nextR > 6 && scanState.targetId === targetId && scanState.ox === bx && scanState.oy === by && scanState.oz === bz) {
    startR = scanState.nextR;
  } else if (scanState) {
    scanState.nextR = 1;
    scanState.complete = false;
  }

  let checkedFar = 0;
  for (let r = startR; r <= maxR; r++) {
    const isFar = r > 6;
    if (isFar && checkedFar >= cellBudget) {
      if (scanState) {
        scanState.nextR = r;
        scanState.targetId = targetId;
        scanState.ox = bx;
        scanState.oy = by;
        scanState.oz = bz;
        scanState.complete = false;
      }
      return { hit: null, highTier, partial: true };
    }
    const stepXZ = isFar ? 2 : 1;
    const stepY = isFar ? 2 : 1;
    const bestRef = { hit: null, bestD: Infinity };
    for (let dx = -r; dx <= r; dx += stepXZ) {
      for (const dz of [-r, r]) {
        for (let dy = minDy; dy <= maxDy; dy += stepY) {
          checkCell(dx, dy, dz, bestRef);
          if (isFar) checkedFar++;
        }
      }
    }
    for (let dz = -r + stepXZ; dz <= r - stepXZ; dz += stepXZ) {
      for (const dx of [-r, r]) {
        for (let dy = minDy; dy <= maxDy; dy += stepY) {
          checkCell(dx, dy, dz, bestRef);
          if (isFar) checkedFar++;
        }
      }
    }
    if (bestRef.hit) {
      if (scanState) { scanState.nextR = 1; scanState.complete = true; }
      return { hit: bestRef.hit, highTier, partial: false };
    }
  }
  if (scanState) { scanState.nextR = 1; scanState.complete = true; }
  return { hit: null, highTier, partial: false };
}

export function pickAdjacentVeinOre(readId, lastPos, targetId, pickLevel = 2, wantCoal = false, isBanned = null) {
  if (!readId || !lastPos) return null;
  const read = memoRead(readId);
  const lx = Math.floor(lastPos.x), ly = Math.floor(lastPos.y), lz = Math.floor(lastPos.z);
  const wantObsidian = /obsidian/.test(String(targetId || "").toLowerCase());
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const x = lx + dx, y = ly + dy, z = lz + dz;
        const id = read(x, y, z);
        if (!id || (!ORE_RE.test(id) && !(wantObsidian && id === "minecraft:obsidian"))) continue;
        if (isActivePortalFrame(read, x, y, z)) continue;
        if (y < 60 && hasAdjacentHazard(read, x, y, z)) continue;
        if (requiredPickLevelForBlock(id) > pickLevel) continue;
        if (!oreMatchesGoal(id, targetId, wantCoal)) continue;
        if (isBanned && isBanned({ x, y, z })) continue;
        return { x, y, z, typeId: id, dist: Math.hypot(dx, dy, dz) };
      }
    }
  }
  return null;
}

export function stepStripMine(readId, botPos, dirIdx = 0, targetY = -53, opts = {}) {
  if (!readId || !botPos) return { action: "none" };
  const read = memoRead(readId);
  const bx = Math.floor(botPos.x), by = Math.floor(botPos.y), bz = Math.floor(botPos.z);
  const idx = ((dirIdx || 0) % 4 + 4) % 4;
  const [dx, dz] = CARDINAL_4[idx];
  const nx = bx + dx, nz = bz + dz;
  const goingDown = by > targetY + 1;
  const goingUp = by < targetY - 1;
  const isBanned = typeof opts?.isBanned === "function" ? opts.isBanned : null;
  const isHazardCol = typeof opts?.isHazardCol === "function" ? opts.isHazardCol : null;
  const scaffoldItem = opts?.scaffoldItem || null;
  const subMode = goingDown ? "stair_down" : goingUp ? "stair_up" : "branch_1x2";

  if (isHazardCol && isHazardCol(nx, nz)) {
    return { action: "rotate_dir", nextDirIdx: (idx + 1) % 4, reason: "hazard_col" };
  }

  const tryPlugLava = (lx, ly, lz, reason) => {
    const dist = Math.hypot(lx + 0.5 - botPos.x, ly + 0.5 - (botPos.y + 1.62), lz + 0.5 - botPos.z);
    if (scaffoldItem && dist <= 4.2 && !(isBanned && isBanned({ x: lx, y: ly, z: lz }))) {
      return { action: "plug_lava", mode: subMode, place: { x: lx, y: ly, z: lz }, item: scaffoldItem, reason };
    }
    return { action: "rotate_dir", nextDirIdx: (idx + 1) % 4, reason };
  };

  const isDeepOrHazardWater = (wx, wy, wz) => {
    const wid = read(wx, wy, wz);
    if (!wid || !WATER_RE.test(wid)) return false;
    if (isDownwardBubbleColumn(read, wx, wy, wz)) return true;
    if (wy >= by + 1) return true;
    return WATER_RE.test(read(wx, wy + 1, wz) || "") || WATER_RE.test(read(wx, wy - 1, wz) || "");
  };

  // Shallow 1-block feet water is passable; LAVA and deep/head-height/downward-bubble water are plugged or avoided
  const checkYs = goingDown ? [-2, -1, 0, 1, 2] : goingUp ? [-1, 0, 1, 2, 3] : [-1, 0, 1, 2];
  for (const dy of checkYs) {
    const id = read(nx, by + dy, nz);
    if (id && LAVA_RE.test(id)) {
      return tryPlugLava(nx, by + dy, nz, "lava");
    }
    if (isDeepOrHazardWater(nx, by + dy, nz)) {
      return tryPlugLava(nx, by + dy, nz, "deep_water");
    }
  }
  if (!opts?.obsidianMode) {
    const sideX = -dz, sideZ = dx;
    for (const dy of [-1, 0, 1, 2]) {
      const id2 = read(bx + dx * 2, by + dy, bz + dz * 2);
      if (id2 && LAVA_RE.test(id2)) {
        return tryPlugLava(bx + dx * 2, by + dy, bz + dz * 2, "lava_ahead");
      }
      if (dy >= 0 && dy <= 1) {
        const idL = read(nx + sideX, by + dy, nz + sideZ);
        const idR = read(nx - sideX, by + dy, nz - sideZ);
        if (idL && LAVA_RE.test(idL)) return tryPlugLava(nx + sideX, by + dy, nz + sideZ, "lava_side");
        if (idR && LAVA_RE.test(idR)) return tryPlugLava(nx - sideX, by + dy, nz - sideZ, "lava_side");
      }
    }
  }

  if (goingDown) {
    const d1 = read(nx, by - 2, nz), d2 = read(nx, by - 3, nz), d3 = read(nx, by - 4, nz);
    if ((!d1 || PASSABLE_RE.test(d1)) && (!d2 || PASSABLE_RE.test(d2)) && (!d3 || PASSABLE_RE.test(d3))) {
      return { action: "rotate_dir", nextDirIdx: (idx + 1) % 4, reason: "void_drop_guard" };
    }
    for (const c of [{ x: nx, y: by + 1, z: nz }, { x: nx, y: by, z: nz }, { x: nx, y: by - 1, z: nz }]) {
      const id = read(c.x, c.y, c.z);
      if (id && !PASSABLE_RE.test(id)) {
        if (UNBREAKABLE_RE.test(id) || (isBanned && isBanned(c))) {
          return { action: "rotate_dir", nextDirIdx: (idx + 1) % 4, reason: "unbreakable_or_banned" };
        }
        return { action: "dig", mode: "stair_down", dig: { x: c.x, y: c.y, z: c.z, typeId: id } };
      }
    }
    return { action: "step", mode: "stair_down", dest: { x: nx + 0.5, y: by - 1, z: nz + 0.5 } };
  }

  const f1 = read(nx, by - 1, nz), f2 = read(nx, by - 2, nz), f3 = read(nx, by - 3, nz);
  if (!goingUp && (!f1 || PASSABLE_RE.test(f1)) && (!f2 || PASSABLE_RE.test(f2)) && (!f3 || PASSABLE_RE.test(f3))) {
    return { action: "rotate_dir", nextDirIdx: (idx + 1) % 4, reason: "void_drop_guard" };
  }

  if (goingUp) {
    for (const c of [{ x: bx, y: by + 2, z: bz }, { x: nx, y: by + 2, z: nz }, { x: nx, y: by + 1, z: nz }]) {
      const id = read(c.x, c.y, c.z);
      if (id && !PASSABLE_RE.test(id)) {
        if (UNBREAKABLE_RE.test(id) || isActivePortalFrame(read, c.x, c.y, c.z) || (isBanned && isBanned(c))) {
          return { action: "rotate_dir", nextDirIdx: (idx + 1) % 4, reason: "unbreakable_or_banned" };
        }
        const aboveId = read(c.x, c.y + 1, c.z);
        if (isFallingBlockId(aboveId)) {
          return { action: "rotate_dir", nextDirIdx: (idx + 1) % 4, reason: "falling_block_above" };
        }
        return { action: "dig", mode: "stair_up", dig: { x: c.x, y: c.y, z: c.z, typeId: id } };
      }
    }
    return { action: "step", mode: "stair_up", dest: { x: nx + 0.5, y: by + 1, z: nz + 0.5 } };
  }

  for (const c of [{ x: nx, y: by + 1, z: nz }, { x: nx, y: by, z: nz }]) {
    const id = read(c.x, c.y, c.z);
    if (id && !PASSABLE_RE.test(id)) {
      if (UNBREAKABLE_RE.test(id) || (isBanned && isBanned(c))) {
        return { action: "rotate_dir", nextDirIdx: (idx + 1) % 4, reason: "unbreakable_or_banned" };
      }
      return { action: "dig", mode: "branch_1x2", dig: { x: c.x, y: c.y, z: c.z, typeId: id } };
    }
  }
  return { action: "step", mode: "branch_1x2", dest: { x: nx + 0.5, y: by, z: nz + 0.5 } };
}

export function stepTunnelTowardOre(readId, botPos, ore, opts = {}) {
  if (!readId || !botPos || !ore) return { action: "none" };
  const read = memoRead(readId);
  const isBanned = typeof opts?.isBanned === "function" ? opts.isBanned : null;
  const bx = Math.floor(botPos.x), by = Math.floor(botPos.y), bz = Math.floor(botPos.z);
  const eyeDist = Math.hypot(ore.x + 0.5 - botPos.x, ore.y + 0.5 - (botPos.y + 1.62), ore.z + 0.5 - botPos.z);
  if (eyeDist <= 3.6) {
    return { action: "dig", dig: { x: ore.x, y: ore.y, z: ore.z, typeId: ore.typeId || read(ore.x, ore.y, ore.z) } };
  }
  const dx = ore.x - bx, dy = ore.y - by, dz = ore.z - bz;
  let sx = 0, sz = 0;
  if (Math.abs(dx) >= Math.abs(dz)) sx = dx > 0 ? 1 : -1;
  else sz = dz > 0 ? 1 : -1;
  const nx = bx + sx, nz = bz + sz;
  const stepY = dy > 1 ? 1 : dy < -1 ? -1 : 0;
  const targets = stepY > 0
    ? [{ x: bx, y: by + 2, z: bz }, { x: nx, y: by + 2, z: nz }, { x: nx, y: by + 1, z: nz }]
    : stepY < 0
      ? [{ x: nx, y: by + 1, z: nz }, { x: nx, y: by, z: nz }, { x: nx, y: by - 1, z: nz }]
      : [{ x: nx, y: by + 1, z: nz }, { x: nx, y: by, z: nz }];
  for (const c of targets) {
    const id = read(c.x, c.y, c.z);
    if (!id || PASSABLE_RE.test(id)) continue;
    if (UNBREAKABLE_RE.test(id) || (isBanned && isBanned(c)) || LAVA_RE.test(id) || hasAdjacentLava(read, c.x, c.y, c.z) || isDownwardBubbleColumn(read, c.x, c.y, c.z) || (c.y >= by + 1 && WATER_RE.test(id))) {
      return { action: "blocked_hazard" };
    }
    return { action: "dig", dig: { x: c.x, y: c.y, z: c.z, typeId: id } };
  }
  return { action: "step", dest: { x: nx + 0.5, y: by + stepY, z: nz + 0.5 } };
}

export function createOreMinerState(botIndex = 0) {
  return {
    mode: "STRIP_MINE",
    dirIdx: ((botIndex || 0) % 4 + 4) % 4,
    branchSteps: 0,
    laneShiftLeft: 0,
    lastBrokenOre: null,
  };
}

export function stepBranchMiner(state, params) {
  const { readId, botPos, targetId, pickLevel = 2, wantCoal = false, isBanned = null, isHazardCol = null, scaffoldItem = null, dimId = "minecraft:overworld", surfaceY = 64, biomeId = "", xray = false, nowMs = Date.now(), nearbyPeer = null } = params;

  if (state.lastBrokenOre) {
    const adj = pickAdjacentVeinOre(readId, state.lastBrokenOre, targetId, pickLevel, wantCoal, isBanned);
    if (adj) {
      state.mode = "MINE_VISIBLE";
      const tunAdj = xray ? stepTunnelTowardOre(readId, botPos, adj, { isBanned }) : null;
      if (tunAdj && tunAdj.action === "dig") return { mode: "MINE_VISIBLE", action: "tunnel_to_ore", ore: adj, dig: tunAdj.dig, highTier: [] };
      if (tunAdj && tunAdj.action === "step") return { mode: "MINE_VISIBLE", action: "step_to_ore", ore: adj, dest: tunAdj.dest, highTier: [] };
      if (!tunAdj || tunAdj.action !== "blocked_hazard") return { mode: "MINE_VISIBLE", action: "mine_vein", ore: adj, highTier: [] };
    }
    state.lastBrokenOre = null;
  }

  const ty = targetYForOre(targetId, { dimId, surfaceY, biomeId });
  const nearTargetY = Math.abs(Math.floor(botPos.y) - ty) <= 14 || /coal/.test(String(targetId || "")) || wantCoal;
  const effR = xray ? (nearTargetY ? ORE_CFG.SCAN_R : 5) : 6;

  let vis = null;
  const wantObsidian = /obsidian/.test(String(targetId || "").toLowerCase());
  if (xray && state._xrayHit && nowMs - (state._xrayScanAt || 0) < ORE_CFG.XRAY_CACHE_MS) {
    const ch = state._xrayHit;
    const cid = readId(ch.x, ch.y, ch.z);
    if (cid && (ORE_RE.test(cid) || (wantObsidian && cid === "minecraft:obsidian")) && oreMatchesGoal(cid, targetId, wantCoal) && !(isBanned && isBanned(ch))) {
      vis = { hit: { ...ch, dist: +Math.hypot(ch.x - botPos.x, ch.y - botPos.y, ch.z - botPos.z).toFixed(1) }, highTier: [] };
    }
  } else if (xray && state._xrayHit === null && state._xrayScanPos && nowMs - (state._xrayScanAt || 0) < ORE_CFG.XRAY_MISS_CACHE_MS) {
    const movedSince = Math.hypot(botPos.x - state._xrayScanPos.x, botPos.y - state._xrayScanPos.y, botPos.z - state._xrayScanPos.z);
    if (movedSince < 4.0) {
      vis = { hit: null, highTier: [] };
    }
  }
  if (!vis) {
    if (xray && !state._xrayScanState) state._xrayScanState = { nextR: 1, complete: true };
    vis = findNearestOre(readId, botPos, targetId, pickLevel, {
      maxR: effR,
      wantCoal,
      isBanned,
      xray,
      scanState: xray ? state._xrayScanState : null,
    });
    if (xray && (!vis.partial || vis.hit)) {
      state._xrayHit = vis.hit ? { ...vis.hit } : null;
      state._xrayScanAt = nowMs;
      state._xrayScanPos = { x: botPos.x, y: botPos.y, z: botPos.z };
    }
  }

  let hazardOre = null;
  if (vis.hit) {
    const tun = xray ? stepTunnelTowardOre(readId, botPos, vis.hit, { isBanned }) : null;
    if (tun && tun.action === "blocked_hazard") {
      state._xrayHit = null;
      hazardOre = vis.hit;
    } else {
      state.mode = "MINE_VISIBLE";
      if (tun && tun.action === "dig") return { mode: "MINE_VISIBLE", action: "tunnel_to_ore", ore: vis.hit, dig: tun.dig, highTier: vis.highTier };
      if (tun && tun.action === "step") return { mode: "MINE_VISIBLE", action: "step_to_ore", ore: vis.hit, dest: tun.dest, highTier: vis.highTier };
      return { mode: "MINE_VISIBLE", action: "mine_visible", ore: vis.hit, highTier: vis.highTier };
    }
  }

  if (nearbyPeer && botPos.y < 58 && nearbyPeer.dist <= 5) {
    const ax = botPos.x - nearbyPeer.x, az = botPos.z - nearbyPeer.z;
    let bestDir = (state.dirIdx + 1) % 4, bestDot = -Infinity;
    for (let i = 0; i < 4; i++) {
      const [dx, dz] = CARDINAL_4[i];
      const dot = dx * ax + dz * az;
      if (dot > bestDot) { bestDot = dot; bestDir = i; }
    }
    if (bestDir !== state.dirIdx) { state.dirIdx = bestDir; state.branchSteps = 0; }
  }

  state.mode = "STRIP_MINE";
  let sm = null;
  for (let tries = 0; tries < 4; tries++) {
    sm = stepStripMine(readId, botPos, state.dirIdx, ty, { isBanned, isHazardCol, scaffoldItem, obsidianMode: !!params?.obsidianMode });
    if (sm.action !== "rotate_dir") break;
    state.dirIdx = sm.nextDirIdx;
    state.branchSteps = 0;
  }
  if (!sm || sm.action === "rotate_dir") {
    return { mode: "STRIP_MINE", action: "escape_up", targetY: ty, reason: sm?.reason || "all_dirs_blocked", hazardOre, highTier: vis.highTier };
  }
  if (sm.action === "step" && sm.mode === "branch_1x2") {
    state.branchSteps = (state.branchSteps || 0) + 1;
    if (state.laneShiftLeft > 0) {
      state.laneShiftLeft--;
      if (state.laneShiftLeft === 0) state.dirIdx = (state.dirIdx + 1) % 4;
    } else if (state.branchSteps >= ORE_CFG.BRANCH_LEN) {
      state.branchSteps = 0;
      state.dirIdx = (state.dirIdx + 1) % 4;
      state.laneShiftLeft = ORE_CFG.LANE_SPACING;
    }
  }
  return { ...sm, mode: "STRIP_MINE", subMode: sm.mode, targetY: ty, hazardOre, highTier: vis.highTier };
}
