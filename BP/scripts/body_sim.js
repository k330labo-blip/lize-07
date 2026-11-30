import { scanColumn } from "./nav.js";

export const BODY = {
  TAG: "lize_body",
  NAME: "LIZE-07",
  SEGMENT_LENGTH: 8,
  RETRY_TICKS: 40,
  NO_PROGRESS_TICKS: 80,
  EFFECT_REFRESH_TICKS: 400,
};
const METHODS = ["navigateToLocation", "stopMoving", "teleport", "disconnect", "addTag", "addEffect"];
const EFFECTS = [
  ["invisibility", 0], ["resistance", 4], ["saturation", 0], ["fire_resistance", 0], ["water_breathing", 0],
];

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const valid = (sim) => {
  try { return !!sim && (typeof sim.isValid === "function" ? sim.isValid() : sim.isValid !== false); }
  catch { return false; }
};
const cellKey = (p) => p ? [p.x, p.y, p.z].map(Math.floor).join(",") : "";

function effects(sim) {
  for (const [id, amplifier] of EFFECTS) {
    sim.addEffect(id, 20 * 60 * 10, { amplifier, showParticles: false });
  }
}

function* waypoints(from, goal, probe) {
  const dx = goal.x - from.x, dz = goal.z - from.z;
  const horizontal = Math.hypot(dx, dz);
  const seen = new Set();
  if (distance(from, goal) <= BODY.SEGMENT_LENGTH) yield goal;
  if (horizontal < 0.5) return;
  const ux = dx / horizontal, uz = dz / horizontal;
  for (const scale of [1, 0.75, 0.5, 0.25]) {
    const advance = Math.min(BODY.SEGMENT_LENGTH - 1, horizontal) * scale;
    for (const side of [0, 2, -2]) {
      const x = Math.floor(from.x + ux * advance - uz * side);
      const z = Math.floor(from.z + uz * advance + ux * side);
      const key = x + "," + z;
      if (seen.has(key)) continue;
      seen.add(key);
      const node = scanColumn(probe, x, z, from.y);
      if (!node || node.submerged) continue;
      const dest = { x: x + 0.5, y: node.floorY, z: z + 0.5 };
      if (distance(from, dest) > BODY.SEGMENT_LENGTH || distance(from, dest) < 1.2) continue;
      if (distance(goal, dest) < distance(goal, from) - 0.25) yield dest;
    }
  }
}

export function createBodyManager(gt, mc, hooks) {
  const available = typeof gt?.spawnSimulatedPlayer === "function";
  const owned = new Set();
  let serial = 0;

  function dispose(sim) {
    try { sim?.stopMoving(); } catch {}
    try { sim?.disconnect(); } catch {}
  }

  function release(r) {
    const body = r.body;
    r.body = null;
    if (!body) return;
    owned.delete(body.simId);
    dispose(body.sim);
  }

  function cleanup() {
    for (const player of mc.world.getAllPlayers()) {
      if (isBody(player) && !owned.has(player.id)) dispose(player);
    }
  }

  function fail(bot, r, reason, err, now) {
    if (r.simMove?.reason !== reason || now >= (r.simLogAt ?? 0)) {
      hooks.noteFail(bot, "simmove:" + reason, err);
      r.simLogAt = now + 200;
    }
    r.simMove = { status: "blocked", reason };
    return "blocked";
  }

  function ensureBody(bot, r, now) {
    if (r.body && (!valid(r.body.sim) || r.body.sim.dimension.id !== bot.dimension.id)) {
      release(r);
    }
    if (r.body) return r.body;
    if (!available || now < (r.simSpawnRetryAt ?? 0)) return null;
    let sim;
    try {
      sim = gt.spawnSimulatedPlayer({ ...bot.location, dimension: bot.dimension }, BODY.NAME + "-" + (++serial).toString(36), mc.GameMode.Survival);
      const missing = METHODS.filter((method) => typeof sim?.[method] !== "function");
      if (missing.length) throw new Error("missing=" + missing.join(","));
      sim.addTag(BODY.TAG);
      sim.nameTag = "";
      effects(sim);
      owned.add(sim.id);
      r.body = { sim, simId: sim.id, effectsAt: now, sync: { ...bot.location } };
      return r.body;
    } catch (err) {
      dispose(sim);
      r.simSpawnRetryAt = now + 100;
      fail(bot, r, "body_unavailable", err, now);
      return null;
    }
  }

  function moveLoot(bot, sim, dest) {
    const source = sim.getComponent("minecraft:inventory")?.container;
    if (!source || !dest) return;
    for (let i = 0; i < source.size; i++) {
      const item = source.getItem(i);
      if (!item) continue;
      const rest = dest.addItem(item);
      source.setItem(i, rest);
    }
  }

  function stop(body) {
    if (!body.goalKey && !body.waypoint) return;
    body.sim.stopMoving();
    body.goalKey = "";
    body.waypoint = null;
  }

  function navigate(bot, r, body, goal, opts, now) {
    const sim = body.sim, pos = sim.location;
    if (!goal || (Math.hypot(pos.x - goal.x, pos.z - goal.z) <= 0.95 && Math.abs(pos.y - goal.y) <= 1.1)) {
      stop(body);
      return goal ? "arrived" : "idle";
    }

    const key = cellKey(goal);
    if (body.goalKey !== key) {
      stop(body);
      body.goalKey = key;
      body.retryAt = now;
    }

    if (body.waypoint) {
      const remaining = distance(pos, body.waypoint);
      if (remaining <= 0.85) {
        body.waypoint = null;
      } else {
        if (remaining < body.best - 0.2) {
          body.best = remaining;
          body.progressAt = now;
        }
        if (now - body.progressAt < BODY.NO_PROGRESS_TICKS) return "moving";
        sim.stopMoving();
        body.waypoint = null;
        body.retryAt = now + BODY.RETRY_TICKS;
        return fail(bot, r, "no_progress", new Error(key), now);
      }
    }
    if (now < body.retryAt) return "blocked";
    if (sim.isOnGround === false && !sim.isInWater) return "airborne";

    let lastError;
    for (const dest of waypoints(pos, goal, opts.probe)) {
      const stats = r.simMoveStats ??= { attempts: 0, fullPaths: 0, maxFullPathDistance: 0, errors: 0 };
      stats.attempts++;
      let res;
      try { res = sim.navigateToLocation(dest, 1); }
      catch (err) { stats.errors++; lastError = err; continue; }
      if (res?.isFullPath !== true) continue;
      stats.fullPaths++;
      stats.maxFullPathDistance = Math.max(stats.maxFullPathDistance, distance(pos, dest));
      body.waypoint = dest;
      body.best = distance(pos, dest);
      body.progressAt = now;
      return "moving";
    }
    sim.stopMoving();
    body.retryAt = now + BODY.RETRY_TICKS;
    return fail(bot, r, "no_path", lastError || new Error(key), now);
  }

  function tick(bot, r, opts) {
    const now = opts.now;
    if (!available) return fail(bot, r, "api_unavailable", new Error("Beta APIs required"), now);
    let body = ensureBody(bot, r, now);
    if (!body) return "blocked";
    try { moveLoot(bot, body.sim, opts.container); } catch (err) { hooks.noteFail(bot, "simmove:loot", err); }

    // 呼び寄せ・救出・次元移動の後は新しい場所で体を作り直す。
    if (distance(bot.location, body.sync) > 0.6) {
      release(r);
      body = ensureBody(bot, r, now);
      if (!body) return "blocked";
    }
    const sim = body.sim;
    if (now - body.effectsAt >= BODY.EFFECT_REFRESH_TICKS) {
      effects(sim);
      body.effectsAt = now;
    }

    const pos = sim.location;
    if (distance(bot.location, pos) > 0.015) {
      bot.teleport(pos);
      const yaw = sim.getRotation().y;
      if (Number.isFinite(yaw)) { r.moveYaw = yaw; r.moveAt = Date.now(); }
    }
    body.sync = { ...bot.location };
    opts.doors(bot, r, pos, body.goalKey === cellKey(r.target) ? body.waypoint || r.target : r.target);
    const status = navigate(bot, r, body, r.target, opts, now);
    if (status !== "blocked") r.simMove = { status };
    return status;
  }

  function followExcavation(bot, r, reason) {
    const body = r.body;
    if (!body || !valid(body.sim) || body.sim.dimension.id !== bot.dimension.id) return;
    stop(body);
    const pos = bot.location;
    if (distance(pos, body.sim.location) > 0.05) {
      body.sim.teleport(pos, { dimension: bot.dimension });
      const stats = r.bodyDigTp ??= { total: 0, byReason: {} };
      stats.total++;
      stats.byReason[reason] = (stats.byReason[reason] || 0) + 1;
    }
    body.sync = { ...pos };
  }

  function measureRange(body, dx, dz) {
    const sim = body?.sim;
    if (!valid(sim) || body.goalKey || sim.isOnGround === false) {
      return { error: "An idle, grounded body is required" };
    }
    const origin = sim.location;
    const samples = [];
    for (let blocks = 1; blocks <= 48; blocks++) {
      const goal = { x: origin.x + dx * blocks, y: origin.y, z: origin.z + dz * blocks };
      try {
        const full = sim.navigateToLocation(goal, 1)?.isFullPath === true;
        samples.push({ blocks, full });
      } catch (err) {
        samples.push({ blocks, full: false, error: String(err) });
      } finally {
        sim.stopMoving();
      }
    }
    return { maxFullPathDistance: samples.reduce((max, sample) => sample.full ? sample.blocks : max, 0), samples };
  }

  function isBody(entity) {
    try { return entity?.hasTag(BODY.TAG) === true; }
    catch { return false; }
  }

  return {
    available, tick, followExcavation, cleanup, isBody, release, measureRange,
  };
}
