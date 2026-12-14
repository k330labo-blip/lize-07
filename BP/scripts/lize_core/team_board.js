// lize_core/team_board.js — Pure JS team coordination board (facts, lease-based jobs, cross-dim totals, resource claims)

export const JOB_TTL_MS = 90_000;
export const JOB_COOLDOWN_MS = 120_000;
export const JOB_SOLO_FAIL_LIMIT = 3;
export const JOB_KEY_STALL_MS = 600_000;
export const JOB_PROGRESS_EMIT_MIN_MS = 10_000;

const _facts = new Map();       // team -> Map<key, { value, by, at }>
const _jobs = new Map();        // team -> Map<job, JobRecord>
const _teamCounts = new Map();  // team -> Record<itemId, number>
const _squadClaims = new Map(); // `${team}:${dimId}` -> Map<botId, ClaimRecord>
let _listener = null;

export function setTeamBoardListener(fn) {
  _listener = typeof fn === "function" ? fn : null;
}

function emitBoard(event, payload) {
  if (_listener) {
    try { _listener(event, payload); } catch {}
  }
}

function getTeamJobs(team) {
  const t = String(team || "");
  let m = _jobs.get(t);
  if (!m) { m = new Map(); _jobs.set(t, m); }
  return m;
}

function getJobRec(team, job) {
  const m = getTeamJobs(team);
  const j = String(job || "");
  let rec = m.get(j);
  if (!rec) {
    rec = {
      holder: null,
      claimedAt: 0,
      expiresAt: 0,
      bestValue: 0,
      keyBestValue: 0,
      keyProgressAt: 0,
      lastProgressEmitAt: 0,
      failCount: 0,
      mode: "team",
      openedAt: null,
      cooldowns: new Map(),
    };
    m.set(j, rec);
  }
  return rec;
}

function checkExpiry(team, job, rec, now) {
  if (!rec.holder) return false;
  let reason = null;
  if (now >= rec.expiresAt) reason = "ttl_expired";
  else if (now - rec.keyProgressAt >= JOB_KEY_STALL_MS) reason = "key_stall_10m";
  if (!reason) return false;

  const expiredBot = rec.holder;
  rec.holder = null;
  rec.openedAt = now;
  rec.failCount += 1;
  rec.cooldowns.set(expiredBot, now + JOB_COOLDOWN_MS);
  emitBoard("team:job_expire", { team: String(team), job: String(job), bot: expiredBot, value: rec.bestValue, reason });

  if (rec.failCount >= JOB_SOLO_FAIL_LIMIT && rec.mode !== "solo") {
    rec.mode = "solo";
    emitBoard("team:job_solo", { team: String(team), job: String(job), bot: expiredBot, value: rec.failCount, reason: "fail_limit" });
  }
  return true;
}

// (1) Shared facts
export function postFact(team, key, value, { by = null, now = Date.now() } = {}) {
  if (!team || !key) return null;
  const t = String(team), k = String(key);
  let fm = _facts.get(t);
  if (!fm) { fm = new Map(); _facts.set(t, fm); }
  const rec = { value, by: by != null ? String(by) : null, at: now };
  fm.set(k, rec);
  emitBoard("team:fact", { team: t, key: k, by: rec.by });
  return rec;
}

export function getFact(team, key) {
  if (!team || !key) return null;
  return _facts.get(String(team))?.get(String(key)) || null;
}

export function dropFact(team, key) {
  if (!team || !key) return false;
  const fm = _facts.get(String(team));
  if (!fm) return false;
  return fm.delete(String(key));
}

// (2) Lease-based jobs
export function claimJob(team, job, bot, now = Date.now()) {
  if (!team || !job || !bot) return false;
  const t = String(team), j = String(job), b = String(bot);
  const rec = getJobRec(t, j);
  checkExpiry(t, j, rec, now);
  if (rec.mode === "solo") return false;
  if (rec.holder === b) return true;
  if (rec.holder !== null) return false;
  if ((rec.cooldowns.get(b) || 0) > now) return false;

  rec.holder = b;
  rec.openedAt = null;
  rec.claimedAt = now;
  rec.expiresAt = now + JOB_TTL_MS;
  rec.bestValue = 0;
  rec.keyBestValue = 0;
  rec.keyProgressAt = now;
  rec.lastProgressEmitAt = 0;
  emitBoard("team:job_claim", { team: t, job: j, bot: b, value: 0, reason: "claimed" });
  return true;
}

export function progressJob(team, job, bot, value, now = Date.now(), keyValue = value) {
  if (!team || !job || !bot) return false;
  const t = String(team), j = String(job), b = String(bot);
  const rec = getJobRec(t, j);
  if (checkExpiry(t, j, rec, now)) return false;
  if (rec.holder !== b) return false;

  const numVal = Number(value) || 0;
  const numKey = Number(keyValue) || 0;
  let extended = false;
  let keyAdvanced = false;

  if (numKey > rec.keyBestValue) {
    rec.keyBestValue = numKey;
    rec.keyProgressAt = now;
    keyAdvanced = true;
  }
  if (numVal > rec.bestValue) {
    rec.bestValue = numVal;
    rec.expiresAt = now + JOB_TTL_MS;
    extended = true;
    if (keyAdvanced || now - rec.lastProgressEmitAt >= JOB_PROGRESS_EMIT_MIN_MS) {
      rec.lastProgressEmitAt = now;
      emitBoard("team:job_progress", {
        team: t,
        job: j,
        bot: b,
        value: numVal,
        reason: keyAdvanced ? "key_progress" : "progress",
      });
    }
  }
  return extended;
}

export function holderOf(team, job, now = Date.now()) {
  if (!team || !job) return null;
  const t = String(team), j = String(job);
  const m = _jobs.get(t);
  if (!m) return null;
  const rec = m.get(j);
  if (!rec) return null;
  checkExpiry(t, j, rec, now);
  return rec.holder;
}

export function releaseJob(team, job, bot, opts = {}) {
  if (!team || !job || !bot) return false;
  const t = String(team), j = String(job), b = String(bot);
  const rec = _jobs.get(t)?.get(j);
  if (!rec || rec.holder !== b) return false;
  const now = opts.now ?? Date.now();
  rec.holder = null;
  rec.openedAt = now;
  if (opts.done) {
    emitBoard("team:job_done", { team: t, job: j, bot: b, value: rec.bestValue, reason: opts.reason || "done" });
  } else if (opts.failed) {
    rec.failCount += 1;
    rec.cooldowns.set(b, now + JOB_COOLDOWN_MS);
    emitBoard("team:job_expire", { team: t, job: j, bot: b, value: rec.bestValue, reason: opts.reason || "failed" });
    if (rec.failCount >= JOB_SOLO_FAIL_LIMIT && rec.mode !== "solo") {
      rec.mode = "solo";
      emitBoard("team:job_solo", { team: t, job: j, bot: b, value: rec.failCount, reason: "fail_limit" });
    }
  } else {
    emitBoard("team:job_expire", { team: t, job: j, bot: b, value: rec.bestValue, reason: opts.reason || "released" });
  }
  return true;
}

export function releaseAllJobsForBot(team, bot, reason = "dead", now = Date.now()) {
  if (!bot) return 0;
  const b = String(bot);
  let released = 0;
  const teamEntries = team != null ? [[String(team), _jobs.get(String(team))]] : [..._jobs.entries()];
  for (const [t, jm] of teamEntries) {
    if (!jm) continue;
    for (const [j, rec] of jm.entries()) {
      if (rec.holder === b) {
        rec.holder = null;
        rec.openedAt = now;
        emitBoard("team:job_expire", { team: t, job: j, bot: b, value: rec.bestValue, reason });
        released++;
      }
    }
  }
  return released;
}

export function jobMode(team, job) {
  if (!team || !job) return "team";
  return _jobs.get(String(team))?.get(String(job))?.mode || "team";
}

export function jobOpenMs(team, job, now = Date.now()) {
  if (!team || !job) return 0;
  const t = String(team), j = String(job);
  const rec = getJobRec(t, j);
  checkExpiry(t, j, rec, now);
  if (rec.holder !== null) return 0;
  if (rec.openedAt == null) {
    rec.openedAt = now;
    return 0;
  }
  return Math.max(0, now - rec.openedAt);
}

// (3) Team totals (all dimensions + chests)
export function setTeamCounts(team, counts = {}) {
  if (!team) return;
  _teamCounts.set(String(team), { ...counts });
}

export function getTeamCounts(team) {
  if (!team) return {};
  return _teamCounts.get(String(team)) || {};
}

export function teamCount(team, itemId) {
  if (!team || !itemId) return 0;
  return _teamCounts.get(String(team))?.[itemId] || 0;
}

// (4) Squad resource claims (migrated & unified from trackers.js)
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

// Shared lava memory helper (G: max 32 entries across team, dedup within 3 blocks)
export function recordTeamLavaSeen(team, pos, { by = null, now = Date.now(), max = 16, pour = null } = {}) {
  if (!team || !pos) return [];
  const prev = getFact(team, "lava.seen")?.value;
  const list = Array.isArray(prev) ? prev.slice() : [];
  const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
  const exists = list.some((p) => Math.hypot(p.x - x, p.y - y, p.z - z) <= 3);
  if (!exists) {
    const entry = { x, y, z, at: now };
    if (pour) entry.pour = { x: Math.floor(pour.x), y: Math.floor(pour.y), z: Math.floor(pour.z) };
    list.push(entry);
    while (list.length > max) list.shift();
    postFact(team, "lava.seen", list, { by, now });
  }
  return list;
}

export function removeTeamLavaSeen(team, pos, { by = null, now = Date.now() } = {}) {
  if (!team || !pos) return false;
  const prev = getFact(team, "lava.seen")?.value;
  if (!Array.isArray(prev) || prev.length === 0) return false;
  const next = prev.filter((p) => !(p.x === pos.x && p.y === pos.y && p.z === pos.z));
  if (next.length === prev.length) return false;
  if (next.length === 0) dropFact(team, "lava.seen");
  else postFact(team, "lava.seen", next, { by, now });
  return true;
}

export function resetTeamBoard(team = null) {
  if (team == null) {
    _facts.clear();
    _jobs.clear();
    _teamCounts.clear();
    _squadClaims.clear();
    return;
  }
  const t = String(team);
  _facts.delete(t);
  _jobs.delete(t);
  _teamCounts.delete(t);
  for (const k of [..._squadClaims.keys()]) {
    if (k.startsWith(`${t}:`)) _squadClaims.delete(k);
  }
}
