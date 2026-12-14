// LIZE-07 Bounded Opportunistic Resource Memory & Flexible Squad Scout Allocation (v0.5.412)
// Pure JS (@minecraft/*-free):
// 1. Passively remembers rare/useful ores, villages, caves, and landmarks observed during ANY task
//    (zero extra getBlock calls; piggybacks on first-person vision).
// 2. Strict anti-bloat memory bounds:
//    - Spatial cluster merge (radius 8m -> 1 cluster record per vein/landmark instead of per-block)
//    - Fixed per-category cap (MAX_PER_CAT = 16) + global per-owner cap (MAX_TOTAL = 96)
//    - Priority-aware eviction (diamond/emerald/ancient_debris/village/cave protected over common ores)
//    - Instant depletion marking + 10-minute TTL
// 3. Flexible Squad Role Allocator (scales with bot count):
//    - 1 bot: 0 scouts | 2..4 bots: 1 scout | 5..7 bots: 2 scouts | 8+ bots: round(n/3) scouts
//    - Long-range scouts explore outer rings (64m..128m) to discover caves/villages/ores for teammates,
//      AND work productively when a site is found or the team is converging.

export const RES_MEM_CFG = Object.freeze({
  MAX_PER_CAT: 16,
  MAX_TOTAL: 96,
  CLUSTER_RADIUS: 8,
  TTL_MS: 600000,          // 10 minutes
  DEPLETE_RADIUS: 6,
  SCOUT_RING_MIN: 56,
  SCOUT_RING_STEP: 32,
  SCOUT_RING_MAX: 128,
  SCOUT_HANDOFF_DIST: 10,
});

// Category definitions: priority (higher = harder to evict), block matcher, target matcher
export const RESOURCE_CATEGORIES = Object.freeze([
  { id: "diamond_ore",    priority: 100, matchBlock: (b) => /diamond_ore$/.test(b),                        matchTarget: (t) => /diamond/.test(t) },
  { id: "ancient_debris", priority: 100, matchBlock: (b) => b === "minecraft:ancient_debris",              matchTarget: (t) => /(ancient_debris|netherite)/.test(t) },
  { id: "emerald_ore",    priority: 95,  matchBlock: (b) => /emerald_ore$/.test(b),                        matchTarget: (t) => /emerald/.test(t) },
  { id: "village",        priority: 92,  matchBlock: (b) => /(bell|composter|lectern|blast_furnace|smoker|hay_block)$/.test(b), matchTarget: (t) => /(village|wheat|bread|hay|carrot|potato|beetroot|emerald|bed|food)/.test(t) },
  { id: "cave",           priority: 90,  matchBlock: () => false, /* recorded explicitly via recordLandmark */ matchTarget: (t) => /(iron|coal|gold|diamond|redstone|lapis|copper|ore|cave)/.test(t) },
  { id: "iron_ore",       priority: 85,  matchBlock: (b) => /iron_ore$/.test(b),                           matchTarget: (t) => /(iron|raw_iron)/.test(t) },
  { id: "gold_ore",       priority: 82,  matchBlock: (b) => /gold_ore$/.test(b),                           matchTarget: (t) => /(gold|raw_gold)/.test(t) },
  { id: "lapis_ore",      priority: 78,  matchBlock: (b) => /lapis_ore$/.test(b),                          matchTarget: (t) => /lapis/.test(t) },
  { id: "redstone_ore",   priority: 76,  matchBlock: (b) => /redstone_ore$/.test(b),                       matchTarget: (t) => /redstone/.test(t) },
  { id: "coal_ore",       priority: 70,  matchBlock: (b) => /coal_ore$/.test(b),                           matchTarget: (t) => /coal/.test(t) },
  { id: "copper_ore",     priority: 60,  matchBlock: (b) => /copper_ore$/.test(b),                         matchTarget: (t) => /(copper|raw_copper)/.test(t) },
  { id: "quartz_ore",     priority: 65,  matchBlock: (b) => b === "minecraft:quartz_ore",                  matchTarget: (t) => /quartz/.test(t) },
  { id: "obsidian",       priority: 80,  matchBlock: (b) => b === "minecraft:obsidian",                    matchTarget: (t) => /obsidian/.test(t) },
  { id: "sugar_cane",     priority: 55,  matchBlock: (b) => /(reeds|sugar_cane)$/.test(b),                 matchTarget: (t) => /(sugar_cane|reeds|paper|book)/.test(t) },
  { id: "clay",           priority: 50,  matchBlock: (b) => b === "minecraft:clay",                        matchTarget: (t) => /(clay|brick)/.test(t) },
  { id: "nether_fortress",priority: 95,  matchBlock: (b) => /(nether_brick|nether_brick_fence)$/.test(b),  matchTarget: (t) => /(blaze|wither|nether_wart|fortress)/.test(t) },
  { id: "stronghold",     priority: 98,  matchBlock: (b) => /(end_portal_frame|stone_bricks)$/.test(b),   matchTarget: (t) => /(stronghold|end_portal|ender_dragon)/.test(t) },
]);

const CAT_BY_ID = new Map(RESOURCE_CATEGORIES.map((c) => [c.id, c]));

// ownerId -> { entries: Array<{id, cat, dim, x, y, z, typeId, count, priority, seenAt, until, byBot}> }
const memByOwner = new Map();

function ensureMem(ownerId) {
  const k = String(ownerId || "global");
  let st = memByOwner.get(k);
  if (!st) { st = { entries: [] }; memByOwner.set(k, st); }
  return st;
}

export function resetResourceMemory(ownerId = null) {
  if (ownerId == null) memByOwner.clear();
  else memByOwner.delete(String(ownerId));
}

function pruneAndBound(st, nowMs) {
  // 1. Remove expired
  for (let i = st.entries.length - 1; i >= 0; i--) {
    if (nowMs > st.entries[i].until) st.entries.splice(i, 1);
  }
  // 2. Enforce per-category cap (keep highest priority/count, most recent)
  const byCat = new Map();
  for (const e of st.entries) {
    let arr = byCat.get(e.cat);
    if (!arr) { arr = []; byCat.set(e.cat, arr); }
    arr.push(e);
  }
  const kept = [];
  for (const [, arr] of byCat) {
    if (arr.length > RES_MEM_CFG.MAX_PER_CAT) {
      arr.sort((a, b) => (b.seenAt - a.seenAt) || (b.count - a.count));
      arr.length = RES_MEM_CFG.MAX_PER_CAT;
    }
    for (const e of arr) kept.push(e);
  }
  // 3. Enforce global per-owner cap (evict lowest priority, then oldest)
  if (kept.length > RES_MEM_CFG.MAX_TOTAL) {
    kept.sort((a, b) => (b.priority - a.priority) || (b.seenAt - a.seenAt));
    kept.length = RES_MEM_CFG.MAX_TOTAL;
  }
  st.entries = kept;
}

// Passively record any observed block that matches a valuable future resource or landmark.
export function rememberObservedResource(ownerId, dim, loc, typeId, nowMs = Date.now(), botId = "") {
  if (!loc || typeof typeId !== "string" || !typeId) return null;
  let matchedCat = null;
  for (const cat of RESOURCE_CATEGORIES) {
    if (cat.matchBlock(typeId)) { matchedCat = cat; break; }
  }
  if (!matchedCat) return null;
  return rememberLandmark(ownerId, dim, matchedCat.id, loc, typeId, nowMs, botId);
}

// Explicitly record a landmark (e.g., natural cave entrance, village center, ore cluster).
export function rememberLandmark(ownerId, dim, catId, loc, typeId = "", nowMs = Date.now(), botId = "") {
  if (!loc || !catId) return null;
  const cat = CAT_BY_ID.get(catId);
  if (!cat) return null;
  const st = ensureMem(ownerId);
  const d = String(dim || "minecraft:overworld");
  const fx = Math.floor(loc.x), fy = Math.floor(loc.y), fz = Math.floor(loc.z);
  // Cluster merge within CLUSTER_RADIUS so one 20-block coal vein only uses 1 slot in memory!
  const existing = st.entries.find(
    (e) => e.cat === catId && e.dim === d && Math.hypot(e.x - fx, e.y - fy, e.z - fz) <= RES_MEM_CFG.CLUSTER_RADIUS
  );
  if (existing) {
    existing.count = Math.min(99, existing.count + 1);
    existing.seenAt = nowMs;
    existing.until = nowMs + RES_MEM_CFG.TTL_MS;
    if (typeId) existing.typeId = typeId;
    return existing;
  }
  const entry = {
    cat: catId,
    dim: d,
    x: fx, y: fy, z: fz,
    typeId: typeId || catId,
    count: 1,
    priority: cat.priority,
    seenAt: nowMs,
    until: nowMs + RES_MEM_CFG.TTL_MS,
    byBot: String(botId || ""),
  };
  st.entries.push(entry);
  let catCount = 0;
  for (const e of st.entries) if (e.cat === catId) catCount++;
  if (st.entries.length > RES_MEM_CFG.MAX_TOTAL || catCount > RES_MEM_CFG.MAX_PER_CAT) pruneAndBound(st, nowMs);
  return entry;
}

// Mark a remembered resource cluster as depleted (so no teammate revisits an already-mined vein).
export function markResourceDepleted(ownerId, dim, loc, targetId = "", nowMs = Date.now()) {
  const st = memByOwner.get(String(ownerId || "global"));
  if (!st || !loc) return 0;
  const d = String(dim || "minecraft:overworld");
  const t = String(targetId || "").toLowerCase();
  let removed = 0;
  for (let i = st.entries.length - 1; i >= 0; i--) {
    const e = st.entries[i];
    if (e.dim !== d) continue;
    if (Math.hypot(e.x - loc.x, e.y - loc.y, e.z - loc.z) <= RES_MEM_CFG.DEPLETE_RADIUS) {
      const cat = CAT_BY_ID.get(e.cat);
      if (!t || (cat && cat.matchTarget(t))) {
        st.entries.splice(i, 1);
        removed++;
      }
    }
  }
  return removed;
}

// Recall the best remembered resource/landmark matching `targetId`.
export function recallRememberedResource(ownerId, dim, pos, targetId, nowMs = Date.now(), excludeLocs = null) {
  const st = memByOwner.get(String(ownerId || "global"));
  if (!st || !st.entries.length || !pos || !targetId) return null;
  const t = String(targetId).toLowerCase();
  const d = String(dim || "minecraft:overworld");
  let best = null, bestScore = -Infinity;
  for (let i = st.entries.length - 1; i >= 0; i--) {
    const e = st.entries[i];
    if (nowMs > e.until) { st.entries.splice(i, 1); continue; }
    if (e.dim !== d) continue;
    const cat = CAT_BY_ID.get(e.cat);
    if (!cat || !cat.matchTarget(t)) continue;
    if (Array.isArray(excludeLocs) && excludeLocs.some((ex) => ex && Math.hypot(ex.x - e.x, ex.z - e.z) <= 6)) continue;
    const dist = Math.hypot(e.x - pos.x, e.z - pos.z);
    if (dist > 192) continue;
    // Prefer exact ore match over generic cave, larger veins, and closer distance
    const exactBonus = e.cat === "cave" ? 0 : 40;
    const score = exactBonus + Math.min(20, e.count * 3) - dist * 0.8;
    if (score > bestScore) {
      bestScore = score;
      best = { ...e, dist };
    }
  }
  return best;
}

export function getResourceMemoryStats(ownerId) {
  const st = memByOwner.get(String(ownerId || "global"));
  if (!st) return { total: 0, byCat: {} };
  const byCat = {};
  for (const e of st.entries) byCat[e.cat] = (byCat[e.cat] || 0) + 1;
  return { total: st.entries.length, byCat };
}

// ===== Flexible Squad Role Allocation (Long-Range Scouts vs Workers) =====

// Proportional scout count:
// 1 bot -> 0 scouts (1 worker)
// 2 bots -> 1 scout, 1 worker
// 3 bots -> 1 scout, 2 workers
// 4 bots -> 1 scout, 3 workers
// 5 bots -> 2 scouts, 3 workers
// 6 bots -> 2 scouts, 4 workers
// 7 bots -> 2 scouts, 5 workers
// 8+ bots -> Math.round(n / 3) scouts (at least 1 worker always remains)
export function computeScoutCount(totalBots) {
  const n = Math.max(0, Math.floor(Number(totalBots) || 0));
  if (n <= 1) return 0;
  if (n <= 4) return 1;
  return Math.min(n - 1, Math.max(2, Math.round(n / 3)));
}

// Deterministically assigns role ("scout" or "worker") based on sorted bot index.
// Highest-index bots become scouts so bot #0 (primary leader near player) stays on immediate work.
export function assignSquadRole(botIndex, totalBots) {
  const n = Math.max(1, Math.floor(Number(totalBots) || 1));
  const idx = Math.max(0, Math.min(n - 1, Math.floor(Number(botIndex) || 0)));
  const scouts = computeScoutCount(n);
  const firstScoutIdx = n - scouts;
  if (scouts > 0 && idx >= firstScoutIdx) {
    return { role: "scout", scoutSlot: idx - firstScoutIdx, workerSlot: -1, scoutCount: scouts, workerCount: n - scouts };
  }
  return { role: "worker", scoutSlot: -1, workerSlot: idx, scoutCount: scouts, workerCount: n - scouts };
}

// Computes a productive long-range reconnaissance waypoint on expanding outer rings (56m -> 88m -> 120m)
// spread evenly across active scouts so they cover maximum area for caves/villages/ores.
export function pickScoutWaypoint(anchor, scoutSlot, scoutCount, stepIndex = 0) {
  if (!anchor) return null;
  const count = Math.max(1, scoutCount || 1);
  const slot = Math.max(0, scoutSlot || 0);
  const ringIdx = Math.floor(stepIndex / 3) % 3; // 0: 56m, 1: 88m, 2: 120m
  const dist = Math.min(RES_MEM_CFG.SCOUT_RING_MAX, RES_MEM_CFG.SCOUT_RING_MIN + ringIdx * RES_MEM_CFG.SCOUT_RING_STEP);
  // Base angle spread by scoutSlot, sweeping 45 deg per step along the ring
  const baseAngle = (slot / count) * Math.PI * 2;
  const sweepAngle = (stepIndex % 3) * (Math.PI / 4);
  const angle = baseAngle + sweepAngle;
  return {
    x: Math.round(anchor.x + Math.cos(angle) * dist),
    y: Math.round(anchor.y),
    z: Math.round(anchor.z + Math.sin(angle) * dist),
    dist,
    ringIdx,
  };
}

// Parallel multi-agent sub-task planner across ALL goal domains:
// Instead of N bots doing the exact same step sequentially, assigns complementary roles/sub-focuses:
// - Scouts: long-range reconnaissance for caves/villages/ores/structures (switches to mining/gathering once found)
// - Primary workers: current bottleneck step (e.g. wood, main build material, main ore)
// - Parallel support workers (when workerCount >= 2): pre-gather next-stage prerequisites
//   (stone/coal/food while primary chops wood; secondary materials in builds; food/arrows in combat)
export function planParallelSubtask(roleInfo, teamTarget = "", teamProgress = null) {
  if (!roleInfo) return { focus: "primary", parallelTarget: null, reason: "solo" };
  const t = String(teamTarget || "").toLowerCase();
  if (roleInfo.role === "scout") {
    return {
      focus: "scout",
      parallelTarget: null,
      scoutSlot: roleInfo.scoutSlot,
      scoutCount: roleInfo.scoutCount,
      reason: "long_range_recon",
    };
  }
  // Workers: if only 1 worker or slot 0, always drive the primary bottleneck
  const workerSlot = typeof roleInfo.workerSlot === "number" ? roleInfo.workerSlot : 0;
  if ((roleInfo.workerCount || 1) < 2 || workerSlot === 0) {
    return { focus: "primary", parallelTarget: null, reason: "primary_bottleneck" };
  }
  // Secondary workers (workerSlot >= 1) pre-work parallel prerequisites depending on domain:
  if (/(diamond|iron|gold|armor|gear|pickaxe|sword|ingot|ダイヤ|鉄|金|装備|ツルハシ|剣|鉱石|掘)/.test(t)) {
    // Rotate parallel support: cobblestone -> coal -> food
    const lanes = ["minecraft:cobblestone", "minecraft:coal", "minecraft:cooked_beef"];
    const chosen = lanes[(workerSlot - 1) % lanes.length];
    return { focus: "parallel_prep", parallelTarget: chosen, reason: "parallel_tech_tree_prep" };
  }
  if (/(build|house|base|wall|tower|bridge|farm|建|家|拠点|壁|橋|畑)/.test(t)) {
    const lanes = ["minecraft:oak_log", "minecraft:cobblestone", "minecraft:sand"];
    const chosen = lanes[(workerSlot - 1) % lanes.length];
    return { focus: "parallel_prep", parallelTarget: chosen, reason: "parallel_build_supply" };
  }
  if (/(dragon|ender|blaze|fortress|wither|boss|エンドラ|ドラゴン|ブレイズ|要塞|ウィザー)/.test(t)) {
    const lanes = ["minecraft:ender_pearl", "minecraft:blaze_rod", "minecraft:arrow"];
    const chosen = lanes[(workerSlot - 1) % lanes.length];
    return { focus: "parallel_prep", parallelTarget: chosen, reason: "parallel_boss_prep" };
  }
  return { focus: "primary", parallelTarget: null, reason: "parallel_same_goal_split_zone" };
}

// ===== Smart Team Goal Reminder (re-engages idle/suspended teammates with fresh recovery context) =====
export const REMIND_CFG = Object.freeze({
  BASE_COOLDOWN_MS: 5000,    // wait 5s after suspend/give-up before auto-resuming
  MAX_COOLDOWN_MS: 20000,    // cap at 20s so a bot never gives up until goal achieved
  TEAM_GOAL_TTL_MS: 7200000, // 2h max team goal horizon (never silently drop long goals)
});

// Decides whether an idle/suspended bot should be reminded of the active team goal,
// and computes a fresh recovery strategy (join discovery -> join active leader -> fresh sector)
// so it doesn't repeat the exact same stuck failure loop.
export function evaluateGoalReminder(botState, teamGoal, nowMs = Date.now(), recoveryHints = null) {
  const goalText = String(teamGoal?.rawText || teamGoal?.text || "").trim();
  if (!teamGoal || !goalText || teamGoal.cancelled || teamGoal.completed) {
    return { remind: false, reason: "no_active_team_goal" };
  }
  const goalAt = Number(teamGoal.updatedAt || teamGoal.setAt) || 0;
  if (goalAt > 0 && nowMs - goalAt > REMIND_CFG.TEAM_GOAL_TTL_MS) {
    return { remind: false, reason: "team_goal_expired" };
  }
  if (!botState || botState.busy || botState.userHold || botState.inDanger) {
    return { remind: false, reason: "bot_busy_or_held" };
  }
  const attempts = Math.max(0, Number(botState.remindCount) || 0);
  const cooldown = Math.min(
    REMIND_CFG.MAX_COOLDOWN_MS,
    Math.round(REMIND_CFG.BASE_COOLDOWN_MS * Math.pow(1.75, Math.min(attempts, 3)))
  );
  const lastAt = Math.max(Number(botState.lastRemindAt) || 0, Number(botState.lastGaveUpAt) || 0);
  if (lastAt > 0 && nowMs - lastAt < cooldown) {
    return { remind: false, reason: "cooldown", waitMs: cooldown - (nowMs - lastAt) };
  }
  // Pick a fresh recovery anchor so the reminded bot escapes the area where it gave up
  let anchor = null;
  let strategy = "fresh_start";
  if (recoveryHints?.discoveryLoc) {
    anchor = { ...recoveryHints.discoveryLoc };
    strategy = "converge_discovery";
  } else if (recoveryHints?.leaderLoc) {
    anchor = { ...recoveryHints.leaderLoc };
    strategy = "regroup_leader";
  } else if (recoveryHints?.freshSectorLoc) {
    anchor = { ...recoveryHints.freshSectorLoc };
    strategy = "fresh_sector";
  }
  return {
    remind: true,
    goalText,
    strategy,
    anchor,
    nextRemindCount: attempts + 1,
    silent: true, // never spam chat when silently re-engaging a teammate
  };
}


