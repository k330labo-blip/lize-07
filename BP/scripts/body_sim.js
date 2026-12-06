import { scanColumn } from "./nav.js";
import { planPitStair } from "./pit_escape_math.js";
import { createLeaseTable, shadowApproach } from "./body_lease.js";

export const BODY = {
  TAG: "lize_body",
  NAME: "LIZE-07",
  SEGMENT_LENGTH: 8,
  RETRY_TICKS: 40,
  NO_PROGRESS_TICKS: 80,
  EFFECT_REFRESH_TICKS: 400,
  // A3 (v0.5.320): 到達不能への再試行を間引く。同じ目標で失敗が続くたびに待ちを倍にし (40→80→…→600 tick)、
  // 5回続いたら見切る (理由 unreachable)。見切った目標は 600 tick 試さない。目標が変われば数え直す。
  MAX_BACKOFF_TICKS: 600, GIVEUP_FAILS: 5, GIVEUP_HOLD_TICKS: 600,
  // A1 (v0.5.320): 止まって 60 tick 経ち、目標が上 (1.5 以上) か四方を塞がれていれば、階段を1段ずつ掘る
  PIT_STUCK_TICKS: 60,
  TRACE_MAX: 160,
  // B1 (v0.5.320 後半): 身体の実動作。破壊の待ち上限・掘削歩行の到着判定と停滞上限
  BREAK_TIMEOUT_TICKS: 200, BREAK_ABANDON_TICKS: 20, BREAK_SUSPECT_LIMIT: 3, WALK_ARRIVE_H: 0.4, WALK_ARRIVE_V: 0.6, WALK_NO_PROGRESS_TICKS: 60,
};
// B1: 身体 API の実在確認 (推測で呼ばない。無ければ理由つきで旧経路へ倒し、記録する)
export const ACTION_METHODS = Object.freeze({ break: ["breakBlock"], attack: ["attackEntity"], walk: ["navigateToLocation"], straight: ["moveToLocation"] });
export function actionProbe(sim) {
  const out = {};
  for (const [k, ms] of Object.entries(ACTION_METHODS)) { let ok = false; try { ok = ms.every((m) => typeof sim?.[m] === "function"); } catch {} out[k] = ok; }
  return out;
}
// A2/A4 (v0.5.320): 原因特定用の記録。実測 (水辺で往復・崖で主人の手前で停止) の原因は BDS でしか確定できないため、
// 判断ごとに位置・水中/接地・目標・中継点・経路結果・状態を残し、/scriptevent lize:simmove_trace で出す。
export function traceSim(r, now, ev) {
  try {
    const t = r.simTrace ??= [];
    t.push({ t: now, ...ev });
    if (t.length > BODY.TRACE_MAX) t.splice(0, t.length - BODY.TRACE_MAX);
  } catch {}
}
const round = (p) => p ? { x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100, z: Math.round(p.z * 100) / 100 } : null;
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

function effects(sim, naturalBreath = false) {
  for (const [id, amplifier] of EFFECTS) {
    if (naturalBreath && id === "water_breathing") continue;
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
  // BODY-LEASE-01 (v0.5.377, 移動1本化 単位B): 身体への移動指令の単一の発行口。有効な使用権は同時に1つ。
  //   競合 (別の持ち主が生きた使用権を持っている) や token の不一致 (古い epoch) の指令は身体へ届かず、approach:lease_conflict (outcome:"denied") を残す。
  //   shadow: 使用権の取得・差し替えのたびに「接近層なら何を選ぶか」を approach:shadow へ記録する (記録のみ。実指令には使わない)。
  const leases = createLeaseTable({
    ev: hooks.leaseEv,
    onGrant: (r, token, cmd, how) => { try { hooks.leaseEv?.(r, "shadow", cmd.owner, { how, requestId: token.requestId, epoch: token.epoch, key: cmd.requestKey ?? null, ...shadowApproach(cmd.owner, cmd.requestKey) }); } catch {} },
  });
  // v0.5.332: 通し番号 (serial) は廃止。名前は bodyNameOf

  function dispose(sim) {
    try { sim?.stopMoving(); } catch {}
    // B1: 身体を消す前に、持ち物 (貸し出し中の道具・拾った物) を消さずにその場へ落とす (リゼ本体が拾える)
    try { const sc = sim?.getComponent("minecraft:inventory")?.container; if (sc) for (let i = 0; i < sc.size; i++) { const it = sc.getItem(i); if (it) { sim.dimension.spawnItem(it, sim.location); sc.setItem(i, undefined); } } } catch {}
    try { sim?.disconnect(); } catch {}
  }

  // v0.5.332: 身体の名前 = そのリゼ自身の名前 (hooks.bodyName → 本体の nameTag → 既定)。同じ個体は何度作り直しても同じ名前。
  //   将来リゼを複数にする時は、個体ごとの名前 (nameTag) で区別される。
  function bodyNameOf(bot) {
    let n = null; try { n = hooks.bodyName?.(bot); } catch {}
    if (!n) { try { n = bot?.nameTag; } catch {} }
    n = String(n || BODY.NAME).replace(/§./g, "").trim().slice(0, 16);
    return n || BODY.NAME;
  }
  // v0.5.332: 本体を遠くへ移した時 (呼び出し) に、身体も一緒に連れてくる。旧形は身体を元の場所に残し、
  //   そこが読み込み範囲の外になると身体が消えて作り直し (= 参加メッセージ) になっていた。連れて来られなければ従来どおり作り直す。
  function relocate(bot, r) {
    const body = r.body; if (!body) return false;
    try {
      if (!valid(body.sim)) { release(r); return false; }
      try { body.sim.stopMoving(); } catch {}
      leases.release(r, "relocated"); // 呼び寄せ・救出: 身体ごと連れ直す。旧操作の使用権は解く
      body.sim.teleport({ ...bot.location }, { dimension: bot.dimension });
      body.sync = { ...bot.location }; body.waypoint = null; body.walk = null; body.goalKey = null; body.gaveUp = null;
      return true;
    } catch { release(r); return false; }
  }

  function release(r) {
    const body = r.body;
    r.body = null;
    leases.release(r, "body_released");
    if (!body) return;
    owned.delete(body.simId);
    if (body.custody) { try { LENT.delete(body.custody.botId); } catch {} } // v0.5.324: 道具は dispose がその場へ落とす (リゼが拾い直す)
    dispose(body.sim);
  }

  function cleanup() {
    for (const player of mc.world.getAllPlayers()) {
      if (isBody(player) && !owned.has(player.id)) dispose(player);
    }
  }

  function fail(bot, r, reason, err, now) {
    hooks.countEvent?.("simmove:" + reason);
    if (r.simMove?.reason !== reason || now >= (r.simLogAt ?? 0)) {
      hooks.noteFail(bot, "simmove:" + reason, err, { eventCounted: typeof hooks.countEvent === "function" });
      r.simLogAt = now + 200;
    }
    r.simMove = { status: "blocked", reason };
    return "blocked";
  }

  function ensureBody(bot, r, now) {
    if (r.body && (!valid(r.body.sim) || (r.structureRun?.phase !== "portal" && r.body.sim.dimension.id !== bot.dimension.id))) {
      release(r);
    }
    if (r.body) return r.body;
    if (!available || now < (r.simSpawnRetryAt ?? 0)) return null;
    let sim;
    try {
      sim = gt.spawnSimulatedPlayer({ ...bot.location, dimension: bot.dimension }, bodyNameOf(bot), mc.GameMode.Survival); // v0.5.332: 名前は個体ごとに固定 (旧形は作るたびに通し番号 LIZE-07-1, -2… で、別の個体が来たように見えた)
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

  function navAtGoal(r, pos, goal) {
    const precise = !!r.structureRun?.walkRoute || r.structureRun?.phase === "portal";
    return !goal || (Math.hypot(pos.x - goal.x, pos.z - goal.z) <= (precise ? 0.48 : 0.95) &&
        Math.abs(pos.y - goal.y) <= (precise ? 0.48 : 1.1));
  }
  function navigate(bot, r, body, goal, opts, now) {
    const sim = body.sim, pos = sim.location;
    if (navAtGoal(r, pos, goal)) {
      stop(body);
      return goal ? "arrived" : "idle";
    }

    const key = cellKey(goal);
    // v0.5.325 §5 (A3 の残件): 見切りは時間で解かない。見切った目標 (2.5 以内) を、見切った場所 (2 以内) から追い続ける間は保持する。
    //   旧形は 600 tick で解け、追従の再発行で同じ見切りを繰り返していた (2,200 tick で3回)。主人が動く・身体が動けば数え直す。
    body.goalPos = { x: goal.x, y: goal.y, z: goal.z }; body.holdGiveUp = opts.holdGiveUp === true; // v0.5.326 §2: 保持は主人への追従だけ (作業の立ち位置は従来どおり 600 tick で解く。木の周りで一度見切ると隣の木まで塞いでいた)
    const gu = body.holdGiveUp ? body.gaveUp : null; const held = !!gu && distance(goal, gu.goal) <= 2.5 && distance(pos, gu.pos) <= 2; if (!body.holdGiveUp) body.gaveUp = null;
    if (gu && !held) { body.gaveUp = null; traceSim(r, now, { ev: "give_up_released", goal: key, moved: round(pos) }); }
    if (body.goalKey !== key) {
      stop(body);
      body.goalKey = key;
      body.retryAt = now;
      body.failStreak = 0; body.gaveUpUntil = 0; body.blockedSince = null;
    }
    if (held) { r.simMove = { status: "blocked", reason: "unreachable" }; return "blocked"; }
    if (now < (body.gaveUpUntil || 0)) { r.simMove = { status: "blocked", reason: "unreachable" }; return "blocked"; }

    if (body.waypoint) {
      const remaining = distance(pos, body.waypoint);
      if (remaining <= 0.85) {
        body.waypoint = null; body.failStreak = 0; body.blockedSince = null;
        traceSim(r, now, { ev: "waypoint_reached", pos: round(pos), wet: !!sim.isInWater, straight: !!body.straight });
        body.straight = false; body.swimTried = false;
      } else {
        if (remaining < body.best - 0.2) {
          body.best = remaining;
          body.progressAt = now;
        }
        // v0.5.325 §4 (A2/A4): 水の中では経路歩行が沈んだまま進まない。中継点へ向かっている間は泳ぎ上がる (jump は水中で浮上)
        if (sim.isInWater && typeof sim.jump === "function") { try { sim.jump(); } catch {} }
        // v0.5.326 §5 (崖): 経路歩行は1段の段差で詰まることがある。止まって 10 tick、前のセルが1段の段差 (足元の高さが固体で、その上2つが空き) なら跳ぶ
        if (now - body.progressAt >= 10 && sim.isOnGround !== false && typeof sim.jump === "function" && typeof opts.solid === "function") {
          try { const w = body.waypoint, dx = w.x - pos.x, dz = w.z - pos.z, h = Math.hypot(dx, dz) || 1; const fx = Math.floor(pos.x + dx / h * 0.9), fz = Math.floor(pos.z + dz / h * 0.9), fy = Math.floor(pos.y);
            if (opts.solid(fx, fy, fz) && !opts.solid(fx, fy + 1, fz) && !opts.solid(fx, fy + 2, fz) && !opts.solid(Math.floor(pos.x), fy + 2, Math.floor(pos.z))) { if (!body.straight && typeof sim.moveToLocation === "function") { try { sim.moveToLocation(w); } catch {} body.straight = true; } sim.jump(); const st = r.simMoveStats ??= { attempts: 0, fullPaths: 0, maxFullPathDistance: 0, errors: 0 }; st.stepJump = (st.stepJump || 0) + 1; if (!body.stepJumpNoted || now - body.stepJumpNoted > 40) { body.stepJumpNoted = now; traceSim(r, now, { ev: "step_jump", pos: round(pos), cell: { x: fx, y: fy, z: fz } }); } }
          } catch {}
        }
        if (now - body.progressAt < BODY.NO_PROGRESS_TICKS) return "moving";
        // v0.5.325 §4: 完全経路が返っているのに手前で止まった (水・崖の縁)。見切る前に1回だけ中継点へ直線で進み直す
        if (!body.straight && typeof sim.moveToLocation === "function") {
          body.straight = true; body.best = remaining; body.progressAt = now;
          const st = r.simMoveStats ??= { attempts: 0, fullPaths: 0, maxFullPathDistance: 0, errors: 0 }; st.straightFallback = (st.straightFallback || 0) + 1;
          try { sim.stopMoving(); sim.moveToLocation(body.waypoint); } catch {}
          traceSim(r, now, { ev: "straight_fallback", pos: round(pos), wp: round(body.waypoint), best: Math.round(remaining * 100) / 100, wet: !!sim.isInWater, ground: sim.isOnGround !== false });
          return "moving";
        }
        sim.stopMoving();
        traceSim(r, now, { ev: "no_progress", pos: round(pos), wp: round(body.waypoint), best: Math.round(body.best * 100) / 100, wet: !!sim.isInWater, ground: sim.isOnGround !== false, goal: round(goal), straight: !!body.straight });
        body.waypoint = null; body.straight = false;
        return failWithBackoff(bot, r, body, "no_progress", new Error(key), now);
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
      traceSim(r, now, { ev: "nav", pos: round(pos), dest: round(dest), full: res?.isFullPath === true, pathLen: Array.isArray(res?.path) ? res.path.length : null, wet: !!sim.isInWater, ground: sim.isOnGround !== false, goal: round(goal) });
      if (res?.isFullPath !== true) continue;
      stats.fullPaths++;
      stats.maxFullPathDistance = Math.max(stats.maxFullPathDistance, distance(pos, dest));
      body.waypoint = dest; body.straight = false;
      body.best = distance(pos, dest);
      body.progressAt = now;
      return "moving";
    }
    // v0.5.326 §5 (水): 水の中からは経路計算が成立しない (325 実測: 全候補 full=false)。中継点の候補へ泳いで直進する (浮上は waypoint 側で jump)
    if (sim.isInWater && typeof sim.moveToLocation === "function" && !body.swimTried) {
      const cands = [...waypoints(pos, goal, opts.probe)]; const dest = cands[0] || (distance(pos, goal) <= BODY.SEGMENT_LENGTH * 1.5 ? goal : null);
      if (dest) { body.swimTried = true; body.waypoint = dest; body.straight = true; body.best = distance(pos, dest); body.progressAt = now; try { sim.stopMoving(); sim.moveToLocation(dest); } catch {} const st = r.simMoveStats ??= { attempts: 0, fullPaths: 0, maxFullPathDistance: 0, errors: 0 }; st.swim = (st.swim || 0) + 1; traceSim(r, now, { ev: "swim", pos: round(pos), dest: round(dest) }); return "moving"; }
    }
    body.swimTried = false;
    sim.stopMoving();
    return failWithBackoff(bot, r, body, "no_path", lastError || new Error(key), now);
  }

  // A3: 同じ目標での連続失敗に応じて待ちを延ばし、上限で見切る (理由つき)
  function failWithBackoff(bot, r, body, reason, err, now) {
    body.failStreak = (body.failStreak || 0) + 1;
    const stats = r.simMoveStats ??= { attempts: 0, fullPaths: 0, maxFullPathDistance: 0, errors: 0 };
    stats.decisionsFailed = (stats.decisionsFailed || 0) + 1;
    body.retryAt = now + Math.min(BODY.MAX_BACKOFF_TICKS, BODY.RETRY_TICKS * 2 ** (body.failStreak - 1));
    if (body.blockedSince == null) body.blockedSince = now;
    if (body.failStreak >= BODY.GIVEUP_FAILS) {
      body.gaveUpUntil = now + BODY.GIVEUP_HOLD_TICKS; try { if (body.goalPos && body.holdGiveUp) body.gaveUp = { goal: { ...body.goalPos }, pos: { ...body.sim.location } }; } catch {}
      stats.giveUps = (stats.giveUps || 0) + 1;
      traceSim(r, now, { ev: "give_up", reason, streak: body.failStreak, goal: body.goalKey });
      fail(bot, r, "unreachable", new Error(`${body.goalKey} after ${body.failStreak} x ${reason}`), now);
      r.simMove = { status: "blocked", reason: "unreachable", cause: reason };
      return "blocked";
    }
    return fail(bot, r, reason, err, now);
  }

  // A1: 穴から出られない時の階段掘り。掘ってよいかは opts.pitDig (canBreakForPath) が決める。1回に1セル。
  function tryPitEscape(bot, r, body, opts, now) {
    try {
      if (typeof opts.pitDig !== "function" || typeof opts.solid !== "function" || !r.target) return false;
      if (body.blockedSince == null || now - body.blockedSince < BODY.PIT_STUCK_TICKS) return false;
      const plan = planPitStair(opts.solid, body.sim.location, r.target);
      if (!plan) return false;
      for (const c of plan.cells) {
        const res = opts.pitDig(bot, r, c);
        if (res === "dug" || res === "digging") {
          if (res === "dug") {
            const stats = r.simMoveStats ??= { attempts: 0, fullPaths: 0, maxFullPathDistance: 0, errors: 0 };
            stats.pitDig = (stats.pitDig || 0) + 1;
            traceSim(r, now, { ev: "pit_dig", cell: c, step: plan.step });
            body.retryAt = now; body.failStreak = 0; body.gaveUpUntil = 0;
          }
          return true;
        }
        if (res === "forbidden") { traceSim(r, now, { ev: "pit_dig_forbidden", cell: c }); return false; }
      }
    } catch {}
    return false;
  }

  function tick(bot, r, opts) {
    const now = opts.now;
    if (!available) return fail(bot, r, "api_unavailable", new Error("Beta APIs required"), now);
    let body = ensureBody(bot, r, now);
    if (!body) return "blocked";
    if (!body.custody) { try { moveLoot(bot, body.sim, opts.container); } catch (err) { hooks.noteFail(bot, "simmove:loot", err); } } // B1: 貸し出し中の道具は戻さない (unlend が戻す)

    // 呼び寄せ・救出・次元移動の後は新しい場所で体を作り直す。
    if (distance(bot.location, body.sync) > 0.6) {
      release(r);
      body = ensureBody(bot, r, now);
      if (!body) return "blocked";
    }
    const sim = body.sim;
    if (now - body.effectsAt >= BODY.EFFECT_REFRESH_TICKS) {
      effects(sim, !!r.structureBoat?.dive || !!r.structureBoat?.breatheUntil);
      body.effectsAt = now;
    }

    const pos = sim.location;
    if (r.structureRun?.phase === "portal" && sim.dimension.id !== bot.dimension.id) {
      stop(body);
      bot.teleport(pos, { dimension: sim.dimension });
      body.sync = { ...bot.location };
      r.target = { ...bot.location };
      return "arrived";
    }
    if (distance(bot.location, pos) > 0.015) {
      bot.teleport(pos);
      const yaw = sim.getRotation().y;
      if (Number.isFinite(yaw)) { r.moveYaw = yaw; r.moveAt = Date.now(); }
    }
    body.sync = { ...bot.location };
    if (r.bodyBreak || body.custody) { try { const y = sim.getRotation().y; if (Number.isFinite(y)) { try { sim.setBodyRotation?.(y); } catch {} r.moveYaw = y; r.moveAt = Date.now(); r.holdFacing = { yaw: y, at: Date.now() }; } } catch {} } // v0.5.335: 身体の胴体を顔の向きへ揃え (手の道具は胴体に付く)、リゼはその向きへぴったり合わせる (r.holdFacing) // EQUIP-BONES-01: 道具を身体へ貸している間 (掘る・殴る) は、見えているリゼの向きを身体に揃える。身体の手の道具がリゼの右手に重なって見える (透明な身体の持ち物はエンジンが描くため消せない)
    if (r.bodyBreak) { const sv = superviseBreak(bot, r, { now, container: opts.container, typeIdAt: opts.typeIdAt }); if (sv && sv.status === "pending") { r.simMove = { status: "working" }; return "arrived"; } } // B1/v0.5.322: 壊している間は歩かせない。完了・時間切れ・置き去りは毎 tick ここでも判定し、止まり続けない
    // BODY-LEASE-01: 一般移動 (navigate 系) の指令は "nav" の使用権で発行する。安全系 (液体退避・浮上) は使用権を明示的に奪う。
    const safety = !!(r.liquidEscape || r.waterExit);
    const navLease = (key) => leases.gate(r, { owner: "nav", channel: "navigate", requestKey: key, now, force: safety, reason: "preempted:safety" });
    const denied = (g) => { r.simMove = { status: "moving", leaseDenied: g.holder || true }; return "moving"; }; // 呼び出し側 (main の移動 tick) は従来の戻り値の語彙だけを受ける。拒否は EV に残る
    const approachHeldNow = () => { try { return hooks.approachHeld?.(r) === true; } catch { return false; } }; // NAV-YIELD-01 (v0.5.378): main が渡す述語 (接近スロットを接近核が保持中か)
    if (r.structureBoat) {
      if (!r.structureBoat.dive) { const g = navLease("boat"); if (g.ok) stop(body); }
      r.simMove = { status: "sailing" };
      return "sailing";
    }
    const portal = r.structureRun?.phase === "portal" ? r.structureRun.portalState?.portal : null;
    if (portal && cellKey(portal) === cellKey(r.target) && distance(pos, r.target) <= 1.25 &&
        typeof sim.moveToLocation === "function") {
      { const g = navLease("portal:" + cellKey(r.target)); if (!g.ok) return denied(g); }
      stop(body);
      sim.moveToLocation(r.target, 1);
      r.simMove = { status: "moving" };
      return "moving";
    }
    const escape = r.liquidEscape;
    const float = (escape?.float || escape?.swim) && cellKey(escape.dest) === cellKey(r.target);
    if (float && (sim.isInWater || body.floatRise?.escape === escape) && typeof sim.jump === "function" && (escape.float || typeof sim.moveToLocation === "function")) {
      { const g = navLease("float:" + cellKey(escape.dest)); if (!g.ok) return denied(g); }
      try { floatAssist(bot, r, body, sim, opts, now, escape); } catch {}
      const rise = body.floatRise; const drive = rise?.escape === escape ? (rise.stage === "bank" || rise.stage === "grounded") ? rise.bank : rise.transit || rise.surface : escape.dest; const goal = cellKey(drive) + ":" + (rise?.stage || "surface");
      if (body.goalKey !== goal || body.floatEscape !== r.liquidEscape || rise?.redrive) {
        if (body.goalKey !== goal || body.floatEscape !== escape) stop(body);
        body.goalKey = goal;
        body.floatEscape = escape; if (rise) rise.redrive = false;
        if (drive) { try { sim.moveToLocation?.(drive); } catch {} }
        hooks.noteFail(bot, "liquid:float_drive", new Error(goal));
      }
      if (rise?.stage === "grounded" && sim.isOnGround === true) { r.simMove = { status:"arrived" }; return "arrived"; } try { sim.jump(); } catch {}
      r.simMove = { status: "moving" };
      return "moving";
    }
    body.floatEscape = null;
    // NAV-YIELD-01 (v0.5.378, 移動1本化の調停欠落の修正): 接近スロットを接近核が保持している間、nav は譲る (gate せず、この tick は移動指令を出さない)。
    //   旧形は nav が移動 tick (2 tick) ごとに gate して使用権の lastAt を更新し続け、ttl (4 tick) が失効しないため、脳 tick (20 tick) ごとにしか
    //   gate できない接近核が毎回 held_by_other で弾かれていた (s377-a: approach:lease_conflict の 95.9% が nav → approach の実拒否。接近核は自分の指令を身体へほぼ出せなかった)。
    //   安全系 (safety) は従来どおり navLease の force で奪う (この譲りは安全系より前に置かない)。
    if (!safety && approachHeldNow()) { r.simMove = { status: "moving", approachYield: true }; return "moving"; }
    const idleNoop = navAtGoal(r, pos, r.target) && !body.goalKey && !body.waypoint; // 目標に着いていて何も走っていない: 発行する指令が無いので使用権は要らない
    if (!idleNoop) { const g = navLease(r.target ? cellKey(r.target) : ""); if (!g.ok) return denied(g); }
    opts.doors(bot, r, pos, body.goalKey === cellKey(r.target) ? body.waypoint || r.target : r.target);
    const status = navigate(bot, r, body, r.target, opts, now);
    if (status === "arrived" || status === "idle") leases.release(r, "settled", { owner: "nav", now });
    if (status !== "blocked") { r.simMove = { status }; if (status !== "airborne") body.blockedSince = null; }
    else { if (body.blockedSince == null) body.blockedSince = now; tryPitEscape(bot, r, body, opts, now); }
    return status;
  }

  // v0.5.351 §1: 深い水の中で浮上の入力 (jump) を出しても高さが増えない (350c c02: y=56→57 のまま 20 秒、surface=63)。
  //   20 tick 続けて 0.3 以上上がっていなければ、真上 (足+2) が固いブロックでない間、身体を 1 回 0.25 ずつ持ち上げる (泳いで上がる速さ相当)。
  //   v0.5.352: 検証済みの足位置まで補助し、頭の乾燥では止めない。水面→隣接岸を別段階として駆動。
  function floatAssist(bot, r, body, sim, opts, now, escape) {
    const pos = sim.location;
    const st = body.floatRise && body.floatRise.escape === escape ? body.floatRise : (body.floatRise = { escape, surface: escape.surface || escape.dest?.surface || (escape.float ? escape.dest : null), stage:"surface", bestY:pos.y, at:now, lifted:0, noted:false });
    const adjacent = (p) => Math.abs(Math.floor(p.x) - Math.floor(pos.x)) + Math.abs(Math.floor(p.z) - Math.floor(pos.z)) === 1;
    const end = (why, goal) => { if (st.noted) { hooks.noteFail(bot, "liquid:float_assist", new Error(`end why=${why} y=${pos.y.toFixed(2)} target=${goal?.y} lifted=${st.lifted.toFixed(2)}`)); st.noted = false; } };
    if (escape.swim && ["transit","breathing"].includes(escape.role)) { if (opts.footing?.(pos) && sim.isOnGround===true) { st.stage="grounded"; st.bank={...pos}; end("bank",st.bank); return; } st.stage="transit"; st.transit=escape.dest; end("transit",escape.dest); return; } if (!st.surface || !Number.isFinite(st.surface.y)) { end("blocked", st.surface); return; }
    if (!st.reached && pos.y >= st.surface.y) { st.reached = true; st.stage = "bank_search"; }
    if (st.stage === "bank" && !opts.footing?.(st.bank)) { st.stage = "bank_search"; st.bank = null; escape.routeReason = "bank_blocked"; hooks.noteFail(bot,"liquid:bank_route",new Error("state=rejected why=unsafe")); }
    if (st.reached && st.stage !== "grounded" && st.stage !== "bank") {
      end("surface", st.surface);
      const transitPending = st.stage === "transit" && st.transit && (cellKey(pos) !== cellKey(st.transit) || distance(pos,st.transit) >= 1); const bank = !transitPending && typeof opts.footing === "function" && opts.footing(escape.dest) && adjacent(escape.dest) ? escape.dest : !transitPending && typeof opts.bank === "function" ? opts.bank({ ...pos, y:Math.max(pos.y,st.surface.y) }) : null;
      if (bank && adjacent(bank) && opts.footing?.(bank)) {
        if (escape.transit && !transitPending) { hooks.noteFail(bot,"liquid:bank_route",new Error(`state=arrived at=${cellKey(pos)} source=observed`)); escape.transit=null; st.transit=null; } st.stage = "bank"; st.bank = bank; delete escape.routeReason; escape.dest = bank; r.target = bank;
        hooks.noteFail(bot, "liquid:float_bank", new Error(`surface=${st.surface.y} bank=${bank.y} y=${pos.y.toFixed(2)}`));
      } else { const route = opts.route?.(pos, st, escape); if (route?.point) { st.transit = route.point; st.stage = "transit"; escape.dest = route.point; r.target = route.point; } else { st.transit = null; st.stage = "bank_search"; } }
      const handoff = st.stage + ":" + (st.transit ? cellKey(st.transit) : ""); if (st.handoff !== handoff) { st.handoff = handoff; hooks.noteFail(bot, "liquid:surface_handoff", new Error(`stage=${st.stage} surface=${st.surface.y} next=${st.stage === "bank" ? "bank" : st.transit ? "transit" : "none"} why=${st.stage === "bank" || st.transit ? "observed" : "no_observed_route"}`)); }
    }
    const goal = (st.stage === "bank" || st.stage === "grounded") ? st.bank : st.transit || st.surface;
    if (st.reached && opts.footing?.(pos) && sim.isOnGround === true) { st.stage = "grounded"; end("bank", goal); return; }
    if (pos.y >= goal.y) { if (st.stage === "surface") end("surface", goal); return; }
    if (pos.y > st.bestY + 0.3) { st.bestY = pos.y; st.at = now; return; }
    if (now - st.at < 20) return;
    const to = { x:pos.x, y:Math.min(pos.y + 0.25, goal.y), z:pos.z };
    // Every swept foot/head cell must be observed air or water, never solid/lava/unread.
    for (let y = Math.floor(pos.y); y <= Math.floor(to.y + 1.8); y++) {
      const x = Math.floor(pos.x), z = Math.floor(pos.z);
      if (typeof opts.space !== "function" || opts.space(x, y, z) !== true) { end("blocked", goal); return; }
    }
    try { sim.teleport(to, { dimension:sim.dimension }); bot.teleport(to); body.sync = { ...to }; st.redrive = true; } catch { return; }
    const stalled = now - st.at; st.lifted += to.y - pos.y; st.bestY = to.y; st.at = now - 18;
    if (!st.noted) { st.noted = true; hooks.noteFail(bot, "liquid:float_assist", new Error(`start y=${pos.y.toFixed(1)} stalled=${stalled}`)); }
    if ((st.stage === "surface" || st.stage === "transit") && to.y >= goal.y) floatAssist(bot, r, body, sim, opts, now, escape);
  }

  function followExcavation(bot, r, reason) {
    const body = r.body;
    if (!body || !valid(body.sim) || body.sim.dimension.id !== bot.dimension.id) return;
    leases.release(r, "excavation_sync"); // 旧方式 (モデルの teleport) に倒れた: 身体を再配置するので歩行・経路の使用権は終わる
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

  // ---- B1: 身体の実動作 ----
  // 道具の貸し出し: リゼの持ち物の正はリゼ側。作業の間だけ道具の実物を身体の手 (スロット0) へ移し、終わったら戻す
  // (耐久は実物が減るので、壊れたら戻らない = 本当に壊れた)。複製はしない (移動のみ)。
  // v0.5.324 §1: 貸し出し台帳 (bot.id → 身体の手にある道具)。countInv が読む。
  //   旧形は貸し出しの間ツルハシがリゼの持ち物から消え、次の問い合わせで等級判定が「ツルハシ不足」になり作業を捨てていた。
  const LENT = new Map();
  function lentOf(bot) { try { return LENT.get(bot?.id) || null; } catch { return null; } }
  function simInv(sim) { try { return sim.getComponent("minecraft:inventory")?.container || null; } catch { return null; } }
  function lend(bot, body, container, slot) {
    if (slot == null || !container) return false;
    const sc = simInv(body.sim); if (!sc) return false;
    const it = container.getItem(slot); if (!it) return false;
    const cur = sc.getItem(0);
    if (cur) { const rest = container.addItem(cur); sc.setItem(0, rest || undefined); if (rest) return false; }
    sc.setItem(0, it); container.setItem(slot, undefined);
    try { body.sim.selectedSlotIndex = 0; } catch {}
    body.custody = { slot, typeId: it.typeId, amount: it.amount || 1, botId: bot.id }; LENT.set(bot.id, { typeId: it.typeId, amount: it.amount || 1 }); // v0.5.324 §1: 貸し出し中もリゼの持ち物として数える
    return true;
  }
  function unlend(bot, body, container) {
    const c = body.custody; if (!c) return { broke: false };
    body.custody = null; LENT.delete(bot.id);
    const sc = simInv(body.sim); const it = sc?.getItem(0);
    if (!it || it.typeId !== c.typeId) return { broke: true, typeId: c.typeId }; // 壊れた後にスロット0へ拾った物が入っても道具とは数えない (拾った物は moveLoot が移す)
    if (container) {
      let rest = it;
      try { if (!container.getItem(c.slot)) { container.setItem(c.slot, it); rest = null; } else rest = container.addItem(it); } catch {}
      sc.setItem(0, rest || undefined);
    }
    return { broke: false, typeId: c.typeId };
  }
  function bodyFor(bot, r) {
    const body = r.body;
    if (!body || !valid(body.sim) || body.sim.dimension.id !== bot.dimension.id) return null;
    body.actions ??= actionProbe(body.sim);
    return body;
  }
  // ブロック破壊: 身体が実際に壊す (ドロップは本物の落下アイテム。身体が拾った分は moveLoot でリゼへ)
  // 戻り値 { status: "pending" | "done" | "failed" | "unavailable", reason?, toolBroke? }
  // v0.5.322 (321 実測: breakStarted 3→7・breakDone 0・breakTimeout 0、丸石 leg で約 5,000 tick 停止):
  //   旧形は完了検出と 200 tick の上限が「呼び出し側が同じセルでもう一度 breakAt を呼んだ時」にしか評価されず、
  //   作業が別へ移る (leg 完了・対象の差し替え・作業の取り消し) と r.bodyBreak が残り続け、身体の歩行も
  //   「壊している間は歩かせない」で止まったままになっていた。
  //   完了・時間切れ・置き去り (呼び出し側が 20 tick 問い合わせない) は superviseBreak が毎 tick 判定する。
  //   身体の tick・掘削歩行・breakAt のどこから呼んでも同じ判定で、呼び出し側の有無に依存しない。
  function finishBreak(bot, r, body, container, status, reason, now) {
    const st = r.bodyBreak; r.bodyBreak = null;
    const stats = r.bodyActionStats ??= {};
    if (body) { if (status !== "done") { try { body.sim.stopBreakingBlock?.(); } catch {} } }
    const u = body ? unlend(bot, body, container) : { broke: false };
    if (status === "done") { stats.breakDone = (stats.breakDone || 0) + 1; if (st?.branchFace) st.branchFace.broken++; r.bodyBreakSuspect = 0; }
    else if (reason === "timeout") { stats.breakTimeout = (stats.breakTimeout || 0) + 1; r.bodyBreakSuspect = (r.bodyBreakSuspect || 0) + 1; }
    else { stats.breakAbandoned = (stats.breakAbandoned || 0) + 1; }
    r.bodyBreakResult = { key: st?.key, status, reason, toolBroke: u.broke, at: now };
    traceSim(r, now, { ev: status === "done" ? "break_done" : reason === "timeout" ? "break_timeout" : "break_abandoned", cell: st?.key, ticks: st ? now - st.at : null, toolBroke: u.broke, suspect: r.bodyBreakSuspect || 0 });
    return { status: status === "done" ? "done" : "failed", reason, toolBroke: u.broke };
  }
  function superviseBreak(bot, r, opts) {
    const st = r.bodyBreak; if (!st) return null;
    const now = opts.now; const body = bodyFor(bot, r);
    if (!body) return finishBreak(bot, r, null, opts.container, "failed", "body_lost", now);
    let cur = null; try { cur = (opts.typeIdAt || st.typeIdAt)?.(st.loc) ?? null; } catch {}
    if (cur !== null && cur !== st.orig) return finishBreak(bot, r, body, opts.container || st.container, "done", null, now);
    if (now - st.at > BODY.BREAK_TIMEOUT_TICKS) return finishBreak(bot, r, body, opts.container || st.container, "failed", "timeout", now);
    let wanted = false; try { wanted = opts.wanted?.(st.loc) === true; } catch {} if (wanted) st.polledAt = now; // v0.5.324 §1: 置き去りは「問い合わせが無い」ではなく「作業がもうこのセルを求めていない」で判定
    if (now - st.polledAt > BODY.BREAK_ABANDON_TICKS) return finishBreak(bot, r, body, opts.container || st.container, "failed", "abandoned", now);
    return { status: "pending" };
  }
  function breakAt(bot, r, loc, opts) {
    const now = opts.now; const body = bodyFor(bot, r);
    const stats = r.bodyActionStats ??= { breakStarted: 0, breakDone: 0, breakTimeout: 0, breakAbandoned: 0, breakUnavailable: {}, attack: 0, attackUnavailable: {}, walk: 0, walkFailed: 0 };
    stats.breakUnavailable ??= {};
    const unav = (why) => { stats.breakUnavailable[why] = (stats.breakUnavailable[why] || 0) + 1; return { status: "unavailable", reason: why }; };
    const key = cellKey(loc);
    // 同じセルの結果が既に出ていれば (毎 tick の監督で完了・時間切れした) それを返す
    const done = r.bodyBreakResult; if (done && done.key === key && now - done.at <= BODY.BREAK_ABANDON_TICKS) { r.bodyBreakResult = null; return { status: done.status === "done" ? "done" : "failed", reason: done.reason, toolBroke: done.toolBroke }; }
    const st = r.bodyBreak;
    if (st && st.key === key) { st.polledAt = now; st.container = opts.container; st.typeIdAt = opts.typeIdAt; const sres = superviseBreak(bot, r, opts); if (sres && sres.status !== "pending") r.bodyBreakResult = null; return sres || { status: "pending" }; }
    if (st) finishBreak(bot, r, body, opts.container, "failed", "replaced", now); // 別のセルへ移った: 前の破壊は置き去りにせず畳む
    if (!body) return unav("no_body");
    if (!body.actions.break) return unav("api_missing:breakBlock");
    if ((r.bodyBreakSuspect || 0) >= BODY.BREAK_SUSPECT_LIMIT) return unav("disabled_after_timeouts");
    const sp = body.sim.location; const eye = { x: sp.x, y: sp.y + 1.62, z: sp.z };
    if (distance(eye, { x: loc.x + 0.5, y: loc.y + 0.5, z: loc.z + 0.5 }) > (opts.reach ?? 4.5)) return unav("out_of_reach");
    lend(bot, body, opts.container, opts.toolSlot);
    try { body.sim.lookAtBlock?.(loc); } catch {}
    let ok;
    try { ok = body.sim.breakBlock(loc); } catch (err) { unlend(bot, body, opts.container); hooks.noteFail(bot, "body:break_api_error", err); return unav("api_error"); }
    if (ok === false) { unlend(bot, body, opts.container); return unav("refused"); }
    r.bodyBreak = { key, loc: { x: loc.x, y: loc.y, z: loc.z }, at: now, polledAt: now, orig: opts.origType, branchFace: opts.branchFace, container: opts.container, typeIdAt: opts.typeIdAt, ret: ok };
    stats.breakStarted = (stats.breakStarted || 0) + 1;
    traceSim(r, now, { ev: "break_start", cell: key, orig: opts.origType, tool: body.custody?.typeId || null, ret: ok === undefined ? "undefined" : ok, simPos: round(sp) });
    return { status: "pending" };
  }
  // 攻撃: 身体が実際に殴る (武器は貸し出し、殴ったら戻す)
  function attackAt(bot, r, entity, opts) {
    const body = bodyFor(bot, r);
    const stats = r.bodyActionStats ??= { breakStarted: 0, breakDone: 0, breakTimeout: 0, breakUnavailable: {}, attack: 0, attackUnavailable: {}, walk: 0, walkFailed: 0 };
    const unav = (why) => { stats.attackUnavailable[why] = (stats.attackUnavailable[why] || 0) + 1; return { status: "unavailable", reason: why }; };
    if (!body) return unav("no_body");
    if (!body.actions.attack) return unav("api_missing:attackEntity");
    lend(bot, body, opts.container, opts.weaponSlot);
    let ok = false;
    try { body.sim.lookAtEntity?.(entity); } catch {}
    try { ok = body.sim.attackEntity(entity) !== false; } catch (err) { hooks.noteFail(bot, "body:attack_api_error", err); }
    const u = unlend(bot, body, opts.container);
    if (!ok) return unav("refused");
    stats.attack++;
    return { status: "done", weaponBroke: u.broke };
  }
  // 掘削の前進・坑道の帰り道: 身体が隣のマスへ歩く (テレポートしない)。モデルは身体へ追従する
  // BODY-LEASE-01: 掘削歩行も使用権を通す。owner は呼び出し側の名乗り (exc / reach_act / cave …)、opts.requestKey は要求の同一性
  //   (excWalk なら理由)。opts.lease を渡す呼び出しは token が現在の使用権と完全一致した時だけ受ける。拒否は歩行中 (walking) の形で返し、
  //   呼び出し側が自分の見切り・期限で畳む (拒否を失敗に変えて teleport 等の旧フォールバックへ落とさない)。
  function walkTo(bot, r, dest, opts) {
    if (!bodyFor(bot, r)) return walkToRaw(bot, r, dest, opts);
    const now = opts.now, owner = opts.owner || "walk";
    const g = leases.gate(r, { owner, channel: "walkTo", requestKey: opts.requestKey ?? null, opKey: cellKey(dest), now, token: opts.lease });
    if (!g.ok) return { status: "walking", denied: true, reason: "lease_denied", why: g.reason, holder: g.holder };
    const res = walkToRaw(bot, r, dest, opts);
    if (res.status !== "walking") leases.release(r, "walk_" + res.status + (res.reason ? ":" + res.reason : ""), { owner, now });
    return { ...res, lease: g.token };
  }
  function walkToRaw(bot, r, dest, opts) {
    const now = opts.now; const body = bodyFor(bot, r);
    const stats = r.bodyActionStats ??= { breakStarted: 0, breakDone: 0, breakTimeout: 0, breakUnavailable: {}, attack: 0, attackUnavailable: {}, walk: 0, walkFailed: 0 };
    if (!body || !body.actions.walk) return { status: "unavailable", reason: !body ? "no_body" : "api_missing:navigateToLocation" };
    const sim = body.sim, sp = sim.location;
    const ascending = body.walk?.climb || body.walk?.lastJumpAt != null;
    const follow = () => { const p = sim.location; if (distance(bot.location, p) > 0.015) { try { bot.teleport(p); } catch {} } body.sync = { ...bot.location }; };
    if (Math.hypot(sp.x - dest.x, sp.z - dest.z) <= BODY.WALK_ARRIVE_H && Math.abs(sp.y - dest.y) <= (ascending ? 0.25 : BODY.WALK_ARRIVE_V) && (!ascending || sim.isOnGround === true)) {
      try { sim.stopMoving(); } catch {} follow(); if (r.climbLimit && sim.isOnGround === true && (sp.y >= r.climbLimit.origin.y + 1.8 || Math.hypot(sp.x-r.climbLimit.origin.x, sp.z-r.climbLimit.origin.z) > 3)) r.climbLimit = null; body.walk = null; stats.walk++;
      return { status: "arrived" };
    }
    const key = cellKey(dest);
    if (!body.walk || body.walk.key !== key) {
      stop(body);
      let issued = false;
      const climb = dest.y > sp.y + 0.5 && dest.y <= sp.y + 1.6 && Math.hypot(sp.x - dest.x, sp.z - dest.z) <= 1.6; // v0.5.329 §1 形3: 1 段上り
      if (climb) {
        const limit = climbAttempt(r, bot.dimension.id, sp, now);
        if (limit.jumps >= 5 || now - limit.at >= 60) return failClimb(bot, body, stats, key, limit);
      }
      try { if ((dest.y <= sp.y + 0.5 || climb) && body.actions.straight) { sim.moveToLocation(dest); issued = true; } } catch {} // 坑内の 1 段上りは経路探索 (1 マス幅で失敗しやすく、進まず時間切れ → テレポートで代用していた) ではなく直進 + 跳ぶ
      if (!issued) { try { sim.navigateToLocation(dest, 1); issued = true; } catch (err) { hooks.noteFail(bot, "body:walk_api_error", err); } }
      body.walk = { key, at: now, best: Infinity, bestAt: now, climb }; if (climb) { try { hooks.noteFail(bot, "body:climb_step", new Error(`rise=${(dest.y - sp.y).toFixed(2)} flat=${Math.hypot(sp.x - dest.x, sp.z - dest.z).toFixed(2)} straight=${!!body.actions.straight} jump=${typeof sim.jump === "function"}`)); } catch {} } // v0.5.339 §1: 判断点の記録 (分岐に入ったか)
      if (!issued) { stats.walkFailed++; body.walk = null; return { status: "failed", reason: "api_error" }; }
    }
    const rising = dest.y > sp.y + 0.5 && dest.y <= sp.y + 1.6 && Math.hypot(dest.x-sp.x,dest.z-sp.z) <= 2;
    const limit = body.walk.climb || rising ? climbAttempt(r, bot.dimension.id, sp, now) : null;
    if (limit?.pending && sim.isOnGround === false) limit.pending.airborne = true;
    if (limit?.pending && sim.isOnGround === true && limit.pending.airborne) {
      if (sp.y < limit.pending.y + 0.5) return failClimb(bot, body, stats, key, limit, "landed_low");
      limit.pending = null;
    }
    if (limit?.pending && now - limit.pending.at >= 20) return failClimb(bot, body, stats, key, limit, "no_landing");
    if (limit && ((!limit.pending && limit.jumps >= 5) || now - limit.at >= 60)) return failClimb(bot, body, stats, key, limit);
    const d = distance(sim.location, dest);
    if (d < body.walk.best - 0.1) { body.walk.best = d; body.walk.bestAt = now; }
    if (limit && body.actions.straight && body.walk.reaim && sp.y >= dest.y - 0.15) { try { sim.moveToLocation(dest); } catch {} body.walk.reaim = false; }
    if (rising && !limit.pending && sim.isOnGround === true && typeof sim.jump === "function" && now - (body.walk.lastJumpAt ?? body.walk.at - 4) >= 6) { try { if (sim.jump() === false) return failClimb(bot, body, stats, key, limit, "jump_refused"); limit.pending = { at: now, y: sp.y, airborne: false }; body.walk.lastJumpAt = now; limit.jumps++; if (body.actions.straight) { sim.moveToLocation(dest); body.walk.reaim = true; } stats.climbJump = (stats.climbJump || 0) + 1; hooks.noteFail(bot, "body:climb_jump", new Error(`y=${sim.location.y.toFixed(2)} dest_y=${dest.y.toFixed(2)} n=${stats.climbJump} attempt=${limit.jumps} grounded=true`)); } catch {} } // v0.5.329 §1 形3: 段の手前で跳んで上る
    follow();
    if (now - body.walk.bestAt > BODY.WALK_NO_PROGRESS_TICKS) { try { sim.stopMoving(); } catch {} body.walk = null; stats.walkFailed++; traceSim(r, now, { ev: "walk_failed", dest: round(dest), pos: round(sim.location) }); return { status: "failed", reason: "no_progress" }; }
    return { status: "walking" };
  }
  // Synchronize the visible model only. The simulated player moves physically.
  function syncRecoveryPose(bot, r) {
    const body = bodyFor(bot,r);
    if (!body) return;
    const pos = body.sim.location;
    if (distance(bot.location,pos) > .015) bot.teleport(pos);
    body.sync = { ...bot.location };
  }
  function climbAttempt(r, dim, pos, now) {
    const attempt = r.climbLimit;
    if (attempt?.dim === dim && pos.y >= attempt.origin.y - 2 && pos.y < attempt.origin.y + 1.8 &&
        Math.hypot(pos.x-attempt.origin.x, pos.z-attempt.origin.z) <= 3) return attempt;
    return r.climbLimit = { dim, origin: { ...pos }, jumps: 0, at: now };
  }

  function failClimb(bot, body, stats, key, limit, why = limit.jumps >= 5 ? "jumps" : "time") {
    try { body.sim.stopMoving(); } catch {}
    body.walk = null;
    stats.walkFailed++;
    if (!limit.noted) {
      limit.noted = true;
      hooks.noteFail(bot, "body:climb_budget", new Error(`dest=${key} jumps=${limit.jumps} why=${why} pos=${cellKey(body.sim.location)} grounded=${body.sim.isOnGround}`));
    }
    return { status: "failed", reason: "climb_budget" };
  }
  // 中断 (キャンセル・安全系の割込み) の後始末: 使用権を理由つきで解放し、走っている移動を止める。goal=経路歩行の目標・中継点も消す / walk=掘削歩行の状態も消す
  function cancelMotion(r, reason, o = {}) {
    leases.release(r, reason || "cancel");
    const body = r.body; if (!body) return false;
    try { body.sim.stopMoving?.(); } catch {}
    if (o.goal) { body.goalKey = null; body.waypoint = null; }
    if (o.walk) body.walk = null;
    return true;
  }
  // 回復の積み上げ (tickRecoveryPillar) の跳躍: 安全系なので使用権を明示的に奪って発行する (旧: stopMoving → jump の直接呼び)。
  //   一発の指令なので保持しない (跳躍の発行後に解放)。戻り値は jump() が拒否 (false) でなければ true。例外は呼び出し側が受ける。
  function pillarJump(r, now) {
    const sim = r.body?.sim; if (!sim) return false;
    leases.gate(r, { owner: "recovery_pillar", channel: "pillar", requestKey: "pillar", now, force: true, reason: "preempted:recovery_pillar" });
    try { sim.stopMoving(); return sim.jump() !== false; }
    finally { leases.release(r, "pillar_jump_issued", { owner: "recovery_pillar", now }); }
  }
  function drainLoot(bot, r, container) { const body = bodyFor(bot, r); if (!body || body.custody) return; try { moveLoot(bot, body.sim, container); } catch {} }

  function isBody(entity) {
    try { return entity?.hasTag(BODY.TAG) === true; }
    catch { return false; }
  }

  return {
    available, tick, followExcavation, cleanup, isBody, release, measureRange, breakAt, attackAt, walkTo, syncRecoveryPose, drainLoot, superviseBreak, lentOf, relocate,
    // BODY-LEASE-01: 使用権の公開口 (取得は token を返す。token つきの指令は現在の使用権と完全一致した時だけ通る)
    acquireLease: (r, cmd) => leases.gate(r, cmd), leaseRelease: (r, reason, o) => leases.release(r, reason, o), leaseCurrent: (r) => leases.current(r), leaseStats: (r) => leases.stats(r), cancelMotion, pillarJump,
  };
}
