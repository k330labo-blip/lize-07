// lize_core/trackers.js — BlockTracker (3D chunk cache + frontier + squad deconfliction), EntityTracker, TargetGate, ItemStorage

import { PASSABLE_RE, WATER_RE, AVOID_RE, UNBREAKABLE_RE } from "../lize_nav/blocks.js";

// ============================================================================
// 1. BlockTracker (3D 16x16x16 Uint8Array Chunk Map) + SquadCoordinator
// ============================================================================

export const MM_UNKNOWN = 0;
export const MM_AIR = 1;
export const MM_SOLID = 2;
export const MM_WATER = 3;
export const MM_HAZARD = 4;
export const MM_WOOD = 5;
export const MM_ORE_LOW = 6;
export const MM_ORE_HIGH = 7;

export const TRACKER_CFG = Object.freeze({
  MAX_CHUNKS_PER_DIM: 72,
  BLOCKED_TTL_MS: 35000,
  ENTITY_TTL_MS: 1600,
  HIGHWAY_TTL_MS: 90000,
  CROWD_TTL_MS: 1500,
});

const LOG_RE = /(_log$|_stem$)/;
const ORE_HIGH_RE = /(diamond_ore|emerald_ore|ancient_debris|gold_ore|nether_gold_ore|lapis_ore|redstone_ore)/;
const ORE_LOW_RE = /(iron_ore|coal_ore|copper_ore|quartz_ore)/;

const _maps = new Map();
const _entities = new Map();
const _squadClaims = new Map();
const _squadPositions = new Map();
const _crowdMap = new Map();
const _highways = new Map();
const _squadChests = new Map();

function getMap(ownerId, dimId) {
  const k = `${ownerId || "solo"}:${dimId || "minecraft:overworld"}`;
  let tm = _maps.get(k);
  if (!tm) {
    tm = { chunks: new Map(), blocked: new Map(), frontierClaims: new Map() };
    _maps.set(k, tm);
  }
  return tm;
}

export function classifyCellCode(typeId) {
  if (!typeId || PASSABLE_RE.test(typeId)) return MM_AIR;
  if (WATER_RE.test(typeId)) return MM_WATER;
  if (AVOID_RE.test(typeId) || /(lava|fire|magma)/.test(typeId)) return MM_HAZARD;
  if (LOG_RE.test(typeId)) return MM_WOOD;
  if (ORE_HIGH_RE.test(typeId)) return MM_ORE_HIGH;
  if (ORE_LOW_RE.test(typeId)) return MM_ORE_LOW;
  return MM_SOLID;
}

export function setMentalCell(ownerId, dimId, wx, wy, wz, code, nowMs = Date.now()) {
  if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) return;
  const tm = getMap(ownerId, dimId);
  const cx = Math.floor(wx) >> 4, cy = Math.floor(wy) >> 4, cz = Math.floor(wz) >> 4;
  const ck = `${cx},${cy},${cz}`;
  let ch = tm.chunks.get(ck);
  if (!ch) {
    if (tm.chunks.size >= TRACKER_CFG.MAX_CHUNKS_PER_DIM) {
      let oldestK = null, oldestAt = Infinity;
      for (const [k, v] of tm.chunks.entries()) {
        if (v.at < oldestAt) { oldestAt = v.at; oldestK = k; }
      }
      if (oldestK) tm.chunks.delete(oldestK);
    }
    ch = { cx, cy, cz, data: new Uint8Array(4096), at: nowMs };
    tm.chunks.set(ck, ch);
  }
  const lx = ((Math.floor(wx) % 16) + 16) % 16;
  const ly = ((Math.floor(wy) % 16) + 16) % 16;
  const lz = ((Math.floor(wz) % 16) + 16) % 16;
  ch.data[(ly << 8) | (lz << 4) | lx] = code;
  ch.at = nowMs;
}

export function getMentalCell(ownerId, dimId, wx, wy, wz) {
  const tm = _maps.get(`${ownerId || "solo"}:${dimId || "minecraft:overworld"}`);
  if (!tm) return MM_UNKNOWN;
  const cx = Math.floor(wx) >> 4, cy = Math.floor(wy) >> 4, cz = Math.floor(wz) >> 4;
  const ch = tm.chunks.get(`${cx},${cy},${cz}`);
  if (!ch) return MM_UNKNOWN;
  const lx = ((Math.floor(wx) % 16) + 16) % 16;
  const ly = ((Math.floor(wy) % 16) + 16) % 16;
  const lz = ((Math.floor(wz) % 16) + 16) % 16;
  return ch.data[(ly << 8) | (lz << 4) | lx];
}

export function recordMentalBlock(ownerId, dimId, x, y, z, typeId, nowMs = Date.now()) {
  setMentalCell(ownerId, dimId, x, y, z, classifyCellCode(typeId), nowMs);
}

export function markMentalBlocked(ownerId, dimId, x, y, z, nowMs = Date.now()) {
  const tm = getMap(ownerId, dimId);
  tm.blocked.set(`${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`, nowMs + TRACKER_CFG.BLOCKED_TTL_MS);
}

export function isMentalBlocked(ownerId, dimId, x, y, z, nowMs = Date.now()) {
  const tm = _maps.get(`${ownerId || "solo"}:${dimId || "minecraft:overworld"}`);
  if (!tm) return false;
  const k = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  const u = tm.blocked.get(k);
  if (!u) return false;
  if (nowMs >= u) { tm.blocked.delete(k); return false; }
  return true;
}

export function findNearestMentalResource(ownerId, dimId, botPos, wantCodes, maxDist = 48, nowMs = Date.now(), verifyFn = null) {
  const tm = _maps.get(`${ownerId || "solo"}:${dimId || "minecraft:overworld"}`);
  if (!tm || !botPos || !wantCodes?.length) return null;
  const wantSet = new Set(wantCodes);
  const bx = Math.floor(botPos.x), by = Math.floor(botPos.y), bz = Math.floor(botPos.z);
  const candidates = [];
  for (const ch of tm.chunks.values()) {
    const baseX = ch.cx * 16, baseY = ch.cy * 16, baseZ = ch.cz * 16;
    if (Math.abs(baseX + 8 - bx) > maxDist + 16 || Math.abs(baseZ + 8 - bz) > maxDist + 16) continue;
    const data = ch.data;
    for (let i = 0; i < 4096; i++) {
      const code = data[i];
      if (!wantSet.has(code)) continue;
      const lx = i & 15, lz = (i >> 4) & 15, ly = (i >> 8) & 15;
      const wx = baseX + lx, wy = baseY + ly, wz = baseZ + lz;
      const d = Math.hypot(wx - bx, (wy - by) * 1.3, wz - bz);
      if (d > maxDist || isMentalBlocked(ownerId, dimId, wx, wy, wz, nowMs)) continue;
      candidates.push({ x: wx, y: wy, z: wz, code, dist: +d.toFixed(1), _d: d, ch, idx: i });
    }
  }
  candidates.sort((a, b) => a._d - b._d);
  for (const c of candidates) {
    if (typeof verifyFn === "function" && !verifyFn(c)) {
      c.ch.data[c.idx] = MM_AIR;
      continue;
    }
    return { x: c.x, y: c.y, z: c.z, code: c.code, dist: c.dist };
  }
  return null;
}

export function pickBestMentalFrontier(ownerId, dimId, botPos, opts = {}) {
  const tm = _maps.get(`${ownerId || "solo"}:${dimId || "minecraft:overworld"}`);
  if (!tm || !botPos) return null;
  const nowMs = opts.nowMs ?? Date.now();
  const maxDist = opts.maxDist ?? 36;
  const preferY = opts.preferY ?? Math.floor(botPos.y);
  const botId = opts.botId || "";
  const bx = Math.floor(botPos.x), by = Math.floor(botPos.y), bz = Math.floor(botPos.z);
  const peerClaims = [];
  for (const [bid, cl] of tm.frontierClaims.entries()) {
    if (nowMs - cl.at > 15000) { tm.frontierClaims.delete(bid); continue; }
    if (bid !== botId) peerClaims.push(cl);
  }

  let best = null, bestScore = Infinity;
  for (const ch of tm.chunks.values()) {
    const baseX = ch.cx * 16, baseY = ch.cy * 16, baseZ = ch.cz * 16;
    if (Math.abs(baseX + 8 - bx) > maxDist + 16 || Math.abs(baseZ + 8 - bz) > maxDist + 16) continue;
    if (Math.abs(baseY + 8 - by) > 24) continue;
    const data = ch.data;
    for (let ly = 0; ly < 16; ly++) {
      const wy = baseY + ly;
      if (Math.abs(wy - by) > 12) continue;
      for (let lz = 0; lz < 16; lz += 2) {
        for (let lx = 0; lx < 16; lx += 2) {
          if (data[(ly << 8) | (lz << 4) | lx] !== MM_AIR) continue;
          const wx = baseX + lx, wz = baseZ + lz;
          const dist = Math.hypot(wx - bx, wz - bz);
          if (dist < 3.5 || dist > maxDist || isMentalBlocked(ownerId, dimId, wx, wy, wz, nowMs)) continue;
          const under = getMentalCell(ownerId, dimId, wx, wy - 1, wz);
          if (under !== MM_SOLID && under !== MM_WOOD && under !== MM_ORE_LOW && under !== MM_ORE_HIGH && under !== MM_WATER) continue;
          const head = getMentalCell(ownerId, dimId, wx, wy + 1, wz);
          if (head !== MM_AIR && head !== MM_UNKNOWN) continue;
          let hasUnk = false;
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            if (getMentalCell(ownerId, dimId, wx + dx, wy, wz + dz) === MM_UNKNOWN) { hasUnk = true; break; }
          }
          if (!hasUnk) continue;
          let peerPen = 0;
          for (const pc of peerClaims) {
            const pd = Math.hypot(wx - pc.x, wz - pc.z);
            if (pd < 8) peerPen += (8 - pd) * 4;
          }
          const score = dist + Math.abs(wy - preferY) * 1.5 + peerPen;
          if (score < bestScore) {
            bestScore = score;
            best = { x: wx + 0.5, y: wy, z: wz + 0.5, dist: +dist.toFixed(1) };
          }
        }
      }
    }
  }
  if (best && botId) {
    tm.frontierClaims.set(botId, { key: `${Math.floor(best.x)},${best.y},${Math.floor(best.z)}`, x: best.x, y: best.y, z: best.z, at: nowMs });
  }
  return best;
}

// Squad coordination & MAPF costs
export function claimSquadResource(ownerId, dimId, botId, kind, pos, radius = 6, ttlMs = 20000, nowMs = Date.now()) {
  if (!ownerId || !botId || !pos) return;
  const dk = `${ownerId}:${dimId || "minecraft:overworld"}`;
  let cm = _squadClaims.get(dk);
  if (!cm) { cm = new Map(); _squadClaims.set(dk, cm); }
  cm.set(String(botId), { kind: String(kind || "ore"), x: pos.x, y: pos.y ?? 0, z: pos.z, radius, at: nowMs, ttlMs });
}

export function isClaimedBySquadPeer(ownerId, dimId, botId, kind, pos, nowMs = Date.now()) {
  if (!ownerId || !pos) return false;
  const cm = _squadClaims.get(`${ownerId}:${dimId || "minecraft:overworld"}`);
  if (!cm || cm.size === 0) return false;
  const selfId = String(botId || "");
  const k = String(kind || "ore");
  for (const [bid, cl] of cm.entries()) {
    if (nowMs - cl.at > cl.ttlMs) { cm.delete(bid); continue; }
    if (bid === selfId || cl.kind !== k) continue;
    const d = k === "wood"
      ? Math.hypot(pos.x - cl.x, pos.z - cl.z)
      : Math.hypot(pos.x - cl.x, (pos.y ?? cl.y) - cl.y, pos.z - cl.z);
    if (d <= cl.radius) return true;
  }
  return false;
}

export function computeSquadMineStart(anchorPos, botIndex = 0, squadSize = 1, radius = 16) {
  if (!anchorPos) return null;
  if ((squadSize || 1) <= 1) {
    return { x: Math.floor(anchorPos.x) + 0.5, y: Math.floor(anchorPos.y), z: Math.floor(anchorPos.z) + 0.5 };
  }
  const angle = (Math.max(0, botIndex || 0) / Math.max(1, squadSize)) * Math.PI * 2;
  return {
    x: Math.floor(anchorPos.x + Math.cos(angle) * radius) + 0.5,
    y: Math.floor(anchorPos.y),
    z: Math.floor(anchorPos.z + Math.sin(angle) * radius) + 0.5,
  };
}

export function reportSquadBotPos(ownerId, dimId, botId, pos, nowMs = Date.now()) {
  if (!ownerId || !botId || !pos) return;
  const dk = `${ownerId}:${dimId || "minecraft:overworld"}`;
  let pm = _squadPositions.get(dk);
  if (!pm) { pm = new Map(); _squadPositions.set(dk, pm); }
  pm.set(String(botId), { x: pos.x, y: pos.y, z: pos.z, at: nowMs });

  let m = _crowdMap.get(dk);
  if (!m) { m = new Map(); _crowdMap.set(dk, m); }
  m.set(`${botId}:${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`, {
    botId, x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z), at: nowMs,
  });
}

export function findNearbySquadPeer(ownerId, dimId, botId, botPos, maxDist = 5, nowMs = Date.now()) {
  if (!ownerId || !botPos) return null;
  const dk = `${ownerId}:${dimId || "minecraft:overworld"}`;
  const selfId = String(botId || "");
  let best = null, bestD = Infinity;
  const pm = _squadPositions.get(dk);
  if (pm) {
    for (const [bid, rec] of pm.entries()) {
      if (nowMs - rec.at > 4000) { pm.delete(bid); continue; }
      if (bid === selfId) continue;
      const d = Math.hypot(rec.x - botPos.x, rec.y - botPos.y, rec.z - botPos.z);
      if (d <= maxDist && d < bestD) { bestD = d; best = { id: bid, x: rec.x, y: rec.y, z: rec.z, dist: +d.toFixed(1) }; }
    }
  }
  return best;
}

export function getCrowdPenalty(ownerId, dimId, botId, x, y, z, nowMs = Date.now()) {
  const m = _crowdMap.get(`${ownerId || "solo"}:${dimId || "minecraft:overworld"}`);
  if (!m || m.size === 0) return 0;
  let pen = 0;
  for (const [k, rec] of m.entries()) {
    if (nowMs - rec.at > TRACKER_CFG.CROWD_TTL_MS) { m.delete(k); continue; }
    if (rec.botId === botId) continue;
    if (Math.abs(rec.x - x) <= 1 && Math.abs(rec.z - z) <= 1 && Math.abs(rec.y - y) <= 1) pen += 6.5;
  }
  return pen;
}

export function recordHighway(ownerId, dimId, pos, nowMs = Date.now()) {
  if (!pos) return;
  const dk = `${ownerId || "solo"}:${dimId || "minecraft:overworld"}`;
  let hw = _highways.get(dk);
  if (!hw) { hw = new Map(); _highways.set(dk, hw); }
  hw.set(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`, nowMs + TRACKER_CFG.HIGHWAY_TTL_MS);
}

export function getHighwayDiscount(ownerId, dimId, x, y, z, nowMs = Date.now()) {
  const hw = _highways.get(`${ownerId || "solo"}:${dimId || "minecraft:overworld"}`);
  if (!hw) return 0;
  const k = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  const u = hw.get(k);
  if (!u) return 0;
  if (nowMs >= u) { hw.delete(k); return 0; }
  return 0.2;
}

// ============================================================================
// 2. EntityTracker
// ============================================================================

export function classifyEntityKind(typeId) {
  const s = String(typeId || "").toLowerCase();
  if (!s) return "other";
  if (s === "minecraft:item") return "item";
  if (s.includes("creeper")) return "creeper";
  if (/(zombie|skeleton|stray|husk|drowned|spider|cave_spider|enderman|witch|blaze|ghast|piglin_brute|wither_skeleton|hoglin|pillager|vindicator|evocation|phantom|slime|magma_cube|silverfish|ender_dragon)/.test(s)) return "hostile";
  if (/(cow|pig|sheep|chicken|rabbit)/.test(s)) return "animal";
  return "other";
}

export function updateEntityLayer(ownerId, dimId, entities, nowMs = Date.now()) {
  const dk = `${ownerId || "solo"}:${dimId || "minecraft:overworld"}`;
  let em = _entities.get(dk);
  if (!em) { em = new Map(); _entities.set(dk, em); }
  for (const [k, v] of em.entries()) {
    if (nowMs - v.at > TRACKER_CFG.ENTITY_TTL_MS) em.delete(k);
  }
  for (const e of entities || []) {
    if (!e || !e.id || !e.location) continue;
    const tid = e.typeId || "";
    const kind = classifyEntityKind(tid);
    em.set(e.id, {
      id: e.id,
      typeId: tid,
      kind,
      x: e.location.x,
      y: e.location.y,
      z: e.location.z,
      isCreeper: kind === "creeper",
      at: nowMs,
    });
  }
}

export function getDynamicEntityHazardCost(ownerId, dimId, botId, x, y, z, nowMs = Date.now()) {
  const em = _entities.get(`${ownerId || "solo"}:${dimId || "minecraft:overworld"}`);
  if (!em || em.size === 0) return 0;
  let cost = 0;
  for (const [eid, rec] of em.entries()) {
    if (nowMs - rec.at > TRACKER_CFG.ENTITY_TTL_MS) { em.delete(eid); continue; }
    if (eid === botId) continue;
    const d = Math.hypot(rec.x - x, rec.y - y, rec.z - z);
    if (rec.isCreeper && d <= 5.5) cost += 28;
    else if (rec.kind === "hostile" && d <= 3.0) cost += 8;
  }
  return cost;
}

export function findNearestDynamicEntity(ownerId, dimId, botPos, kind, maxDist = 16, nowMs = Date.now()) {
  const em = _entities.get(`${ownerId || "solo"}:${dimId || "minecraft:overworld"}`);
  if (!em || !botPos) return null;
  let best = null, bestD = Infinity;
  for (const [eid, rec] of em.entries()) {
    if (nowMs - rec.at > TRACKER_CFG.ENTITY_TTL_MS) { em.delete(eid); continue; }
    if (rec.kind !== kind) continue;
    const d = Math.hypot(rec.x - botPos.x, rec.y - botPos.y, rec.z - botPos.z);
    if (d <= maxDist && d < bestD) { bestD = d; best = { ...rec, dist: +d.toFixed(1) }; }
  }
  return best;
}

// ============================================================================
// 3. TargetGate + PillarState
// ============================================================================

export const GATE_CFG = Object.freeze({
  BAN_TTL_MS: 60000,
  MAX_BANS: 128,
  MAX_TREE_PILLAR_HEIGHT: 3,
  PILLAR_STALL_MS: 6000,
});

const SCAFFOLD_PRIORITY = [
  "minecraft:dirt", "minecraft:cobblestone", "minecraft:cobbled_deepslate", "minecraft:netherrack",
  "minecraft:oak_planks", "minecraft:spruce_planks", "minecraft:birch_planks", "minecraft:jungle_planks",
  "minecraft:acacia_planks", "minecraft:dark_oak_planks",
];

export function createTargetGateState() {
  return { cellBans: new Map(), colBans: new Map() };
}

export function banTargetCell(st, loc, _reason = "failed", nowMs = Date.now(), banColumn = false) {
  if (!st || !loc) return;
  const x = Math.floor(loc.x), y = Math.floor(loc.y), z = Math.floor(loc.z);
  const ck = `${x},${y},${z}`;
  const until = nowMs + GATE_CFG.BAN_TTL_MS;
  if (st.cellBans.size >= GATE_CFG.MAX_BANS && !st.cellBans.has(ck)) {
    const first = st.cellBans.keys().next().value;
    if (first) st.cellBans.delete(first);
  }
  st.cellBans.set(ck, until);
  if (banColumn) {
    const colk = `${x},${z}`;
    if (st.colBans.size >= GATE_CFG.MAX_BANS && !st.colBans.has(colk)) {
      const first = st.colBans.keys().next().value;
      if (first) st.colBans.delete(first);
    }
    st.colBans.set(colk, until);
  }
}

export function isTargetBanned(st, loc, nowMs = Date.now()) {
  if (!st || !loc) return false;
  const x = Math.floor(loc.x), y = Math.floor(loc.y), z = Math.floor(loc.z);
  const ck = `${x},${y},${z}`;
  const cu = st.cellBans.get(ck);
  if (cu) {
    if (nowMs < cu) return true;
    st.cellBans.delete(ck);
  }
  const colk = `${x},${z}`;
  const colu = st.colBans.get(colk);
  if (colu) {
    if (nowMs < colu) return true;
    st.colBans.delete(colk);
  }
  return false;
}

export function pickScaffoldBlockId(invCounts) {
  if (!invCounts) return null;
  for (const id of SCAFFOLD_PRIORITY) {
    if ((invCounts[id] || 0) >= 1) return id;
  }
  for (const [id, n] of Object.entries(invCounts)) {
    if (n >= 1 && LOG_RE.test(id)) return id;
  }
  return null;
}

export function createTreePillarState() {
  return { active: false, phase: "IDLE", baseY: 0, trunkX: 0, trunkZ: 0, placedBlocks: [], startedAt: 0, lastProgressAt: 0 };
}

export function stepTreePillarChop(pState, obs) {
  const now = obs.nowMs ?? Date.now();
  const pos = obs.botPos;
  const readId = obs.readId;

  if (pState.phase === "RECOVER_DOWN") {
    if (pState.placedBlocks.length === 0) {
      pState.active = false; pState.phase = "IDLE";
      return { action: "pillar_done" };
    }
    const topPlaced = pState.placedBlocks[pState.placedBlocks.length - 1];
    const curId = readId(topPlaced.x, topPlaced.y, topPlaced.z);
    if (!curId || PASSABLE_RE.test(curId)) {
      pState.placedBlocks.pop();
      if (pState.placedBlocks.length === 0) { pState.active = false; pState.phase = "IDLE"; return { action: "pillar_done" }; }
      return { action: "pillar_recover_next", remaining: pState.placedBlocks.length };
    }
    return { action: "pillar_break_scaffold", dig: { x: topPlaced.x, y: topPlaced.y, z: topPlaced.z, typeId: curId } };
  }

  if (pState.active && now - pState.lastProgressAt >= GATE_CFG.PILLAR_STALL_MS) {
    pState.phase = "RECOVER_DOWN";
    return { action: "pillar_abort_recover", reason: "stalled" };
  }

  const fx = Math.floor(pos.x), fy = Math.floor(pos.y), fz = Math.floor(pos.z);
  const tx = pState.trunkX, tz = pState.trunkZ;
  const targetRe = pState.mode === "ore" ? /(_ore$|ancient_debris$)/ : LOG_RE;
  let nextLog = null;
  for (let y = fy; y <= pState.baseY + 7; y++) {
    const id = readId(tx, y, tz);
    if (id && targetRe.test(id)) { nextLog = { x: tx, y, z: tz, typeId: id }; break; }
  }
  if (!nextLog) {
    pState.phase = "RECOVER_DOWN";
    return pState.placedBlocks.length > 0 ? { action: "pillar_start_recover" } : { action: "pillar_done" };
  }
  if (nextLog.y - fy <= 3) {
    pState.lastProgressAt = now;
    return { action: "pillar_chop_log", dig: nextLog };
  }
  if (pState.placedBlocks.length >= GATE_CFG.MAX_TREE_PILLAR_HEIGHT) {
    pState.phase = "RECOVER_DOWN";
    return { action: "pillar_abort_recover", reason: "max_height" };
  }
  const headAbove = readId(fx, fy + 2, fz);
  if (headAbove && !PASSABLE_RE.test(headAbove) && !UNBREAKABLE_RE.test(headAbove)) {
    return { action: "pillar_clear_head", dig: { x: fx, y: fy + 2, z: fz, typeId: headAbove } };
  }
  const item = pickScaffoldBlockId(obs.invCounts);
  if (!item) { pState.phase = "RECOVER_DOWN"; return { action: "pillar_abort_recover", reason: "no_scaffold" }; }
  pState.lastProgressAt = now;
  return { action: "pillar_place_step", place: { x: fx, y: fy, z: fz }, item };
}

// ============================================================================
// 4. ItemStorage (Inventory counting & Crafting)
// ============================================================================

export function countLogs(inv) {
  let n = 0;
  for (const [k, v] of Object.entries(inv || {})) if (LOG_RE.test(k)) n += (v || 0);
  return n;
}
export function countPlanks(inv) {
  let n = 0;
  for (const [k, v] of Object.entries(inv || {})) if (/_planks$/.test(k)) n += (v || 0);
  return n;
}
export function countCobble(inv) {
  return (inv?.["minecraft:cobblestone"] || 0) + (inv?.["minecraft:cobbled_deepslate"] || 0);
}
export function countCoal(inv) {
  return (inv?.["minecraft:coal"] || 0) + (inv?.["minecraft:charcoal"] || 0);
}
export function pickaxeTier(inv) {
  if ((inv?.["minecraft:netherite_pickaxe"] || 0) > 0) return 5;
  if ((inv?.["minecraft:diamond_pickaxe"] || 0) > 0) return 4;
  if ((inv?.["minecraft:iron_pickaxe"] || 0) > 0) return 3;
  if ((inv?.["minecraft:stone_pickaxe"] || 0) > 0) return 2;
  if ((inv?.["minecraft:wooden_pickaxe"] || 0) > 0) return 1;
  return 0;
}

export function requiredPickTierForBlock(typeId) {
  const s = String(typeId || "");
  if (!s) return 0;
  if (/(obsidian|crying_obsidian|ancient_debris)/.test(s)) return 4;
  if (/(diamond_ore|gold_ore|emerald_ore|redstone_ore)/.test(s)) return 3;
  if (/(iron_ore|lapis_ore|copper_ore)/.test(s)) return 2;
  if (/(stone|deepslate|cobble|granite|diorite|andesite|tuff|coal_ore|quartz_ore|nether_gold_ore|netherrack|sandstone|terracotta|nether_bricks|end_stone)/.test(s)) return 1;
  return 0;
}

export function bestToolSlotForBlock(container, typeId) {
  if (!container) return 0;
  const wantPick = /(_ore$|stone|deepslate|cobble|granite|diorite|andesite|tuff|obsidian|netherrack|end_stone|ancient_debris|nether_bricks)/.test(typeId || "");
  const wantAxe = /(_log$|_stem$|_planks$)/.test(typeId || "");
  const wantShovel = /(dirt|grass_block|podzol|mycelium|sand|gravel|clay|mud)/.test(typeId || "");
  const rank = (id) => (id.includes("netherite") ? 5 : id.includes("diamond") ? 4 : id.includes("iron") ? 3 : id.includes("stone") ? 2 : id.includes("wood") ? 1 : 0);
  if (wantPick) {
    const req = requiredPickTierForBlock(typeId);
    // Plain rock (req <= 1: stone/deepslate/tuff/cobble/coal): conserve iron/diamond pickaxes by preferring stone pickaxe
    if (req <= 1) {
      let stoneSlot = -1, woodSlot = -1, fallbackSlot = -1, fallbackR = 99;
      for (let i = 0; i < container.size; i++) {
        const it = container.getItem(i);
        if (!it || !/_pickaxe$/.test(it.typeId)) continue;
        const r = rank(it.typeId);
        if (r === 2 && stoneSlot < 0) stoneSlot = i;
        else if (r === 1 && woodSlot < 0) woodSlot = i;
        else if (r > 0 && r < fallbackR) { fallbackR = r; fallbackSlot = i; }
      }
      if (stoneSlot >= 0) return stoneSlot;
      if (woodSlot >= 0) return woodSlot;
      if (fallbackSlot >= 0) return fallbackSlot;
      return 0;
    }
    let bestSlot = 0, bestR = 0;
    for (let i = 0; i < container.size; i++) {
      const it = container.getItem(i);
      if (!it || !/_pickaxe$/.test(it.typeId)) continue;
      const r = rank(it.typeId);
      if (r > bestR) { bestR = r; bestSlot = i; }
    }
    return bestSlot;
  }
  let bestSlot = 0, bestR = 0;
  for (let i = 0; i < container.size; i++) {
    const it = container.getItem(i);
    if (!it) continue;
    if (wantAxe && /_axe$/.test(it.typeId) && rank(it.typeId) > bestR) { bestR = rank(it.typeId); bestSlot = i; }
    else if (wantShovel && /_shovel$/.test(it.typeId) && rank(it.typeId) > bestR) { bestR = rank(it.typeId); bestSlot = i; }
  }
  return bestSlot;
}

export function equipBestToolInHotbar(sim, container, blockTypeId) {
  if (!sim || !container) return { slot: 0, typeId: null, pickTier: 0 };
  let slot = bestToolSlotForBlock(container, blockTypeId);
  if (slot >= 9) {
    try {
      container.swapItems?.(slot, 0, container);
      slot = 0;
    } catch {
      slot = 0;
    }
  }
  slot = Math.max(0, Math.min(8, slot));
  try { sim.selectedSlotIndex = slot; } catch {}
  const held = container.getItem(slot);
  const tid = held?.typeId || null;
  return { slot, typeId: tid, pickTier: tid ? pickaxeTier({ [tid]: 1 }) : 0 };
}

export function moveToolToHotbar(container, toolTypeId) {
  if (!container || !toolTypeId) return -1;
  let found = -1;
  for (let i = 0; i < container.size; i++) {
    if (container.getItem(i)?.typeId === toolTypeId) { found = i; break; }
  }
  if (found < 0) return -1;
  if (found < 8) return found;
  let dest = 0;
  for (let i = 0; i < Math.min(8, container.size); i++) {
    if (!container.getItem(i)) { dest = i; break; }
  }
  try {
    container.swapItems?.(found, dest, container);
    return dest;
  } catch {
    return found;
  }
}

export function ensureEmptyIdleSlot(sim, container) {
  if (!sim || !container) return false;
  try {
    if (container.getItem(8)) {
      let free = -1;
      for (let i = 1; i < container.size; i++) {
        if (i === 8) continue;
        if (!container.getItem(i)) { free = i; break; }
      }
      if (free < 0 && ensureFreeSlot(container)) {
        for (let i = 0; i < container.size; i++) {
          if (i === 8) continue;
          if (!container.getItem(i)) { free = i; break; }
        }
      }
      if (free >= 0) container.swapItems?.(8, free, container);
    }
    sim.selectedSlotIndex = 8;
    return true;
  } catch {
    return false;
  }
}

export function bestDisplayToolId(container) {
  if (!container) return null;
  const rank = (id) => (id.includes("netherite") ? 5 : id.includes("diamond") ? 4 : id.includes("iron") ? 3 : id.includes("stone") ? 2 : id.includes("wood") || id.includes("golden") ? 1 : 0);
  let bestPick = null, bestPickR = 0;
  let bestOther = null, bestOtherR = 0;
  for (let i = 0; i < container.size; i++) {
    const tid = container.getItem(i)?.typeId;
    if (!tid) continue;
    const r = rank(tid);
    if (/_pickaxe$/.test(tid) && r > bestPickR) { bestPickR = r; bestPick = tid; }
    else if (/(_sword$|_axe$)/.test(tid) && r > bestOtherR) { bestOtherR = r; bestOther = tid; }
  }
  return bestPick || bestOther;
}

export function inspectPickaxeHealth(container) {
  const empty = { bestTier: 0, countAtBestTier: 0, bestRemainingRatio: 1, bestRemainingUses: Infinity, lowDurability: false };
  if (!container) return empty;
  let bestTier = 0;
  const items = [];
  for (let i = 0; i < container.size; i++) {
    const it = container.getItem(i);
    if (!it?.typeId || !/_pickaxe$/.test(it.typeId)) continue;
    const t = pickaxeTier({ [it.typeId]: 1 });
    if (t <= 0) continue;
    let ratio = 1;
    let uses = Infinity;
    try {
      const dur = it.getComponent?.("minecraft:durability");
      if (dur && dur.maxDurability > 0) {
        uses = Math.max(0, dur.maxDurability - (dur.damage || 0));
        ratio = uses / dur.maxDurability;
      }
    } catch {}
    items.push({ tier: t, ratio, uses });
    if (t > bestTier) bestTier = t;
  }
  if (bestTier === 0) return empty;
  const top = items.filter((x) => x.tier === bestTier);
  let bestRemainingRatio = 0;
  let bestRemainingUses = 0;
  for (const x of top) {
    if (x.ratio > bestRemainingRatio) bestRemainingRatio = x.ratio;
    if (x.uses > bestRemainingUses) bestRemainingUses = x.uses;
  }
  const lowDurability = top.length <= 1 && (bestRemainingRatio <= 0.15 || bestRemainingUses <= 20);
  return { bestTier, countAtBestTier: top.length, bestRemainingRatio, bestRemainingUses, lowDurability };
}

const NON_STACKABLE_RE = /(_pickaxe|_axe|_shovel|_hoe|_sword|_helmet|_chestplate|_leggings|_boots|flint_and_steel|bucket|bow|crossbow|trident|shield|shears|fishing_rod|elytra|spyglass|brush|mace|bed|boat|minecart|potion|stew|soup|cake)$/;
const STACK_16_RE = /^minecraft:(ender_pearl|snowball|egg|honey_bottle|armor_stand)$|_sign$/;

export function maxStackSizeFor(item) {
  if (!item) return 64;
  if (Number.isFinite(item.maxAmount) && item.maxAmount > 0) return item.maxAmount;
  const tid = item.typeId || "";
  if (NON_STACKABLE_RE.test(tid)) return 1;
  if (STACK_16_RE.test(tid)) return 16;
  return 64;
}

function makeStack(typeId, amount, mc, template = null) {
  if (mc?.ItemStack) {
    try { return new mc.ItemStack(typeId, amount); } catch {}
  }
  if (template && typeof template.clone === "function") {
    try {
      const c = template.clone();
      c.amount = amount;
      return c;
    } catch {}
  }
  return { typeId, amount };
}

export function addItemStacked(cont, item, mc = null) {
  if (!cont || !item?.typeId) return item || undefined;
  const tid = item.typeId;
  const maxStack = maxStackSizeFor(item);
  let left = Math.max(1, item.amount || 1);
  const reserveIdle = cont.size === 36 ? 8 : -1;

  if (maxStack > 1) {
    for (let i = 0; i < cont.size && left > 0; i++) {
      if (i === reserveIdle) continue;
      const cur = cont.getItem(i);
      if (!cur || cur.typeId !== tid) continue;
      const curAmt = cur.amount || 1;
      if (curAmt >= maxStack) continue;
      const add = Math.min(maxStack - curAmt, left);
      cont.setItem(i, makeStack(tid, curAmt + add, mc, cur));
      left -= add;
    }
  }

  for (const allowIdle of [false, true]) {
    for (let i = 0; i < cont.size && left > 0; i++) {
      if (!allowIdle && i === reserveIdle) continue;
      if (allowIdle && i !== reserveIdle) continue;
      if (cont.getItem(i)) continue;
      const put = Math.min(maxStack, left);
      cont.setItem(i, makeStack(tid, put, mc, item));
      left -= put;
    }
  }

  return left > 0 ? makeStack(tid, left, mc, item) : undefined;
}

export function compactInventory(cont, mc = null) {
  if (!cont) return 0;
  let freed = 0;
  for (let i = 0; i < cont.size; i++) {
    const a = cont.getItem(i);
    if (!a?.typeId) continue;
    const maxStack = maxStackSizeFor(a);
    if (maxStack <= 1) continue;
    let aAmt = a.amount || 1;
    if (aAmt >= maxStack) continue;
    let changed = false;
    for (let j = i + 1; j < cont.size && aAmt < maxStack; j++) {
      const b = cont.getItem(j);
      if (!b || b.typeId !== a.typeId) continue;
      const bAmt = b.amount || 1;
      const move = Math.min(maxStack - aAmt, bAmt);
      if (move <= 0) continue;
      aAmt += move;
      changed = true;
      if (bAmt > move) cont.setItem(j, makeStack(b.typeId, bAmt - move, mc, b));
      else {
        cont.setItem(j, undefined);
        freed++;
      }
    }
    if (changed) cont.setItem(i, makeStack(a.typeId, aAmt, mc, a));
  }
  return freed;
}

export function ensureFreeSlot(cont, mc = null) {
  if (!cont) return false;
  for (let i = 0; i < cont.size; i++) {
    if (!cont.getItem(i)) return true;
  }
  if (compactInventory(cont, mc) > 0) return true;
  const TIER1_JUNK = /^minecraft:(dirt|gravel|sand|stone|rotten_flesh|wheat_seeds|melon_seeds|pumpkin_seeds|beetroot_seeds|andesite|diorite|granite|tuff|mud|clay_ball|moss_block|vine|bamboo|snowball|feather|egg|string|bone|spider_eye|leaves|leaves2|flint|calcite|deepslate|raw_copper|copper_ingot|dripstone_block|pointed_dripstone|redstone|lapis_lazuli|amethyst_shard)$/;
  let netherrackCount = 0;
  let cobbleCount = 0;
  for (let i = 0; i < cont.size; i++) {
    const it = cont.getItem(i);
    if (!it) continue;
    if (it.typeId === "minecraft:netherrack") netherrackCount += (it.amount || 1);
    if (it.typeId === "minecraft:cobblestone" || it.typeId === "minecraft:cobbled_deepslate") cobbleCount += (it.amount || 1);
    if (TIER1_JUNK.test(it.typeId) || /(_sapling$|_leaves$)/.test(it.typeId || "")) {
      cont.setItem(i, undefined);
      return true;
    }
  }
  if (netherrackCount > 64) {
    for (let i = cont.size - 1; i >= 0; i--) {
      if (cont.getItem(i)?.typeId === "minecraft:netherrack") { cont.setItem(i, undefined); return true; }
    }
  }
  if (cobbleCount > 64) {
    for (const target of ["minecraft:cobbled_deepslate", "minecraft:cobblestone"]) {
      for (let i = cont.size - 1; i >= 0; i--) {
        const it = cont.getItem(i);
        if (it?.typeId === target && cobbleCount - (it.amount || 1) >= 64) {
          cont.setItem(i, undefined);
          return true;
        }
      }
    }
  }
  for (let i = cont.size - 1; i >= 0; i--) {
    const it = cont.getItem(i);
    if (it && /^minecraft:(redstone|lapis_lazuli)$/.test(it.typeId)) {
      cont.setItem(i, undefined);
      return true;
    }
  }
  return false;
}

// ============================================================================
// 5. Phase 3: Squad Roles, Shared Chest & Delivery Item Selection
// ============================================================================

export const SQUAD_ROLES = Object.freeze({
  ALL: "all",
  MINER: "miner",
  SUPPORT: "support",
  COURIER: "courier",
});

export function formatRoleLabel(role) {
  if (role === SQUAD_ROLES.MINER) return "採掘";
  if (role === SQUAD_ROLES.SUPPORT) return "支援";
  if (role === SQUAD_ROLES.COURIER) return "運搬";
  return "";
}

export function assignSquadRole(botIndex = 0, squadSize = 1, goalSpec = null, splitEnabled = true) {
  if (!splitEnabled || (squadSize || 1) <= 1 || !goalSpec) return SQUAD_ROLES.ALL;
  const k = goalSpec.kind;
  if (k === "goto" || k === "follow" || k === "deliver" || k === "deposit_chest") return SQUAD_ROLES.ALL;
  if (k === "wood" || k === "cobble" || k === "coal") return SQUAD_ROLES.ALL;
  // Multi-bot resource / gear / dragon goals: bot #1 handles wood/chest/smelt/fuel support, others mine
  if (botIndex === 1) return SQUAD_ROLES.SUPPORT;
  return SQUAD_ROLES.MINER;
}

export function setSquadChest(ownerId, dimId, pos, nowMs = Date.now()) {
  if (!ownerId || !pos) return null;
  const d = dimId || "minecraft:overworld";
  const dk = `${ownerId}:${d}`;
  const prev = _squadChests.get(dk);
  const rec = {
    x: Math.floor(pos.x),
    y: Math.floor(pos.y),
    z: Math.floor(pos.z),
    dimId: d,
    updatedAt: nowMs,
    contents: prev?.contents || {},
  };
  _squadChests.set(dk, rec);
  return rec;
}

export function getSquadChest(ownerId, dimId = "minecraft:overworld") {
  if (!ownerId) return null;
  return _squadChests.get(`${ownerId}:${dimId || "minecraft:overworld"}`) || null;
}

export function clearSquadChest(ownerId, dimId = "minecraft:overworld") {
  if (!ownerId) return;
  _squadChests.delete(`${ownerId}:${dimId || "minecraft:overworld"}`);
}

export function recordSquadChestContents(ownerId, dimId, counts, nowMs = Date.now()) {
  if (!ownerId || !counts) return;
  const dk = `${ownerId}:${dimId || "minecraft:overworld"}`;
  const prev = _squadChests.get(dk);
  if (!prev) return;
  prev.contents = { ...counts };
  prev.updatedAt = nowMs;
}

export function getSquadChestContents(ownerId, dimId = "minecraft:overworld") {
  return getSquadChest(ownerId, dimId)?.contents || {};
}

export function aggregateSquadCounts(botInvCountsList = [], chestCounts = {}) {
  const total = {};
  for (const inv of botInvCountsList) {
    if (!inv) continue;
    for (const [k, v] of Object.entries(inv)) {
      total[k] = (total[k] || 0) + (v || 0);
    }
  }
  if (chestCounts) {
    for (const [k, v] of Object.entries(chestCounts)) {
      total[k] = (total[k] || 0) + (v || 0);
    }
  }
  return total;
}

const DELIVER_VALUABLE_RE = /^minecraft:(diamond|diamond_helmet|diamond_chestplate|diamond_leggings|diamond_boots|iron_ingot|raw_iron|gold_ingot|raw_gold|coal|charcoal|emerald|ancient_debris|netherite_scrap|netherite_ingot|obsidian|quartz|ender_pearl|ender_eye|blaze_rod)$/;

export function selectDeliverableSlots(container, goalSpec = null) {
  if (!container) return [];
  const kind = goalSpec?.originalKind || goalSpec?.kind || "deliver";
  const targetId = goalSpec?.targetId || null;
  const out = [];

  // Find bot's best pickaxe slot so we never give away the bot's working tool unless explicitly requested
  let keepPickSlot = -1;
  let bestPickRank = 0;
  for (let i = 0; i < container.size; i++) {
    const it = container.getItem(i);
    if (!it?.typeId || !/_pickaxe$/.test(it.typeId)) continue;
    const r = pickaxeTier({ [it.typeId]: 1 });
    if (r > bestPickRank) { bestPickRank = r; keepPickSlot = i; }
  }

  for (let i = 0; i < container.size; i++) {
    const it = container.getItem(i);
    if (!it?.typeId) continue;
    const tid = it.typeId;
    const amt = it.amount || 1;
    let match = false;

    if (kind === "diamond_armor") {
      match = /^minecraft:diamond_(helmet|chestplate|leggings|boots)$/.test(tid) || tid === "minecraft:diamond";
    } else if (kind === "diamond") {
      match = tid === "minecraft:diamond";
    } else if (kind === "iron") {
      match = tid === "minecraft:iron_ingot" || tid === "minecraft:raw_iron";
    } else if (kind === "gold") {
      match = tid === "minecraft:gold_ingot" || tid === "minecraft:raw_gold";
    } else if (kind === "coal") {
      match = tid === "minecraft:coal" || tid === "minecraft:charcoal";
    } else if (kind === "cobble") {
      match = tid === "minecraft:cobblestone" || tid === "minecraft:cobbled_deepslate";
    } else if (kind === "wood") {
      match = LOG_RE.test(tid);
    } else if (kind === "ore" && targetId) {
      match = tid === targetId;
    } else {
      // Generic deliver: hand over valuables & logs, keep working pickaxe/food/torches
      if (i === keepPickSlot) continue;
      match = DELIVER_VALUABLE_RE.test(tid) || LOG_RE.test(tid);
    }

    if (match) out.push({ slot: i, typeId: tid, amount: amt, take: amt });
  }
  return out;
}

export function selectChestDepositSlots(container, _goalSpec = null) {
  if (!container) return [];
  const out = [];
  let keepPickSlot = -1;
  let bestPickRank = 0;
  for (let i = 0; i < container.size; i++) {
    const it = container.getItem(i);
    if (!it?.typeId || !/_pickaxe$/.test(it.typeId)) continue;
    const r = pickaxeTier({ [it.typeId]: 1 });
    if (r > bestPickRank) { bestPickRank = r; keepPickSlot = i; }
  }

  let keptCobble = false;
  for (let i = 0; i < container.size; i++) {
    if (i === keepPickSlot) continue;
    const it = container.getItem(i);
    if (!it?.typeId) continue;
    const tid = it.typeId;
    const amt = it.amount || 1;
    if (tid === "minecraft:torch" || tid === "minecraft:crafting_table" || tid === "minecraft:furnace") continue;
    if (/cooked_|bread|apple|carrot|baked_potato|sweet_berries/.test(tid)) continue;
    if ((tid === "minecraft:cobblestone" || tid === "minecraft:cobbled_deepslate") && !keptCobble) {
      keptCobble = true;
      if (amt <= 32) continue;
      out.push({ slot: i, typeId: tid, amount: amt, take: amt - 32 });
      continue;
    }
    if (DELIVER_VALUABLE_RE.test(tid) || LOG_RE.test(tid) || tid === "minecraft:cobblestone" || tid === "minecraft:cobbled_deepslate") {
      out.push({ slot: i, typeId: tid, amount: amt, take: amt });
    }
  }
  return out;
}

// ============================================================================
// 6. Treeless Biome Detection & Nearest Forest Biome Navigation
// ============================================================================

export const BIOME_NAV_CFG = Object.freeze({
  CACHE_MS: 8000,
  INVALIDATE_DIST: 16,
  SEARCH_BOUND_XZ: 256,
  SEARCH_BOUND_Y: 64,
  EARLY_ACCEPT_DIST: 96,
});

const WOODED_BIOME_RE = /(forest|taiga|jungle|grove|mangrove|cherry|savanna|swamp|wooded)/i;
const TREELESS_BIOME_RE = /(desert|ocean|beach|ice|snowy_plains|frozen|badlands|mesa|mushroom|stony_shore|stony_peaks|jagged_peaks|river|plains|meadow|sunflower)/i;
const TREELESS_SURFACE_RE = /^minecraft:(sand|red_sand|sandstone|red_sandstone|snow|snow_layer|powder_snow|ice|packed_ice|blue_ice|terracotta|.*_terracotta|mycelium|water|flowing_water|gravel)$/;
const FOREST_BIOME_CANDIDATES = Object.freeze([
  "minecraft:forest",
  "minecraft:birch_forest",
  "minecraft:taiga",
  "minecraft:savanna",
  "minecraft:dark_forest",
  "minecraft:jungle",
  "minecraft:cherry_grove",
]);

function isTreelessSurface(readId, botPos) {
  if (!readId || !botPos) return false;
  const bx = Math.floor(botPos.x), by = Math.floor(botPos.y), bz = Math.floor(botPos.z);
  let treelessHits = 0;
  let samples = 0;
  for (const [dx, dz] of [[0, 0], [4, 0], [-4, 0], [0, 4], [0, -4]]) {
    for (let dy = 0; dy >= -2; dy--) {
      const id = readId(bx + dx, by + dy, bz + dz);
      if (!id || PASSABLE_RE.test(id)) continue;
      samples++;
      if (TREELESS_SURFACE_RE.test(id)) treelessHits++;
      break;
    }
  }
  return samples >= 3 && treelessHits >= 3;
}

export function resolveTreelessBiomeNav(dim, botPos, readId, cache = null, nowMs = Date.now()) {
  if (!botPos) return { biomeId: "", treelessBiomeDir: null };

  if (cache && cache.lastPos) {
    const dt = nowMs - (cache.lastMs || 0);
    const dist = Math.hypot(botPos.x - cache.lastPos.x, botPos.z - cache.lastPos.z);
    if (dt < BIOME_NAV_CFG.CACHE_MS && dist < BIOME_NAV_CFG.INVALIDATE_DIST) {
      return { biomeId: cache.biomeId || "", treelessBiomeDir: cache.treelessBiomeDir || null };
    }
  }

  let biomeId = "";
  try {
    if (typeof dim?.getBiome === "function") {
      const b = dim.getBiome({ x: Math.floor(botPos.x), y: Math.floor(botPos.y), z: Math.floor(botPos.z) });
      biomeId = typeof b === "string" ? b : String(b?.id || "");
    }
  } catch {}

  let treeless = false;
  if (biomeId) {
    if (WOODED_BIOME_RE.test(biomeId)) treeless = false;
    else if (TREELESS_BIOME_RE.test(biomeId)) treeless = true;
    else treeless = isTreelessSurface(readId, botPos);
  } else {
    treeless = isTreelessSurface(readId, botPos);
  }

  let dir = null;
  if (treeless && typeof dim?.findClosestBiome === "function") {
    let best = null;
    let bestD = Infinity;
    const origin = { x: Math.floor(botPos.x), y: Math.floor(botPos.y), z: Math.floor(botPos.z) };
    const opts = {
      boundingSize: { x: BIOME_NAV_CFG.SEARCH_BOUND_XZ, y: BIOME_NAV_CFG.SEARCH_BOUND_Y, z: BIOME_NAV_CFG.SEARCH_BOUND_XZ },
      mapPadding: 16,
    };
    for (const candidate of FOREST_BIOME_CANDIDATES) {
      try {
        const loc = dim.findClosestBiome(origin, candidate, opts);
        if (!loc || !Number.isFinite(loc.x) || !Number.isFinite(loc.z)) continue;
        const dx = loc.x - botPos.x;
        const dz = loc.z - botPos.z;
        const d = Math.hypot(dx, dz);
        if (d < 4) continue;
        if (d < bestD) {
          bestD = d;
          best = {
            x: dx / d,
            z: dz / d,
            targetX: Math.floor(loc.x),
            targetZ: Math.floor(loc.z),
            biomeId: candidate,
            dist: Math.round(d),
          };
          if (d <= BIOME_NAV_CFG.EARLY_ACCEPT_DIST) break;
        }
      } catch {}
    }
    dir = best;
  }

  if (cache) {
    cache.lastPos = { x: botPos.x, y: botPos.y, z: botPos.z };
    cache.lastMs = nowMs;
    cache.biomeId = biomeId;
    cache.treelessBiomeDir = dir;
  }
  return { biomeId, treelessBiomeDir: dir };
}
