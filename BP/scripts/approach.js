// approach.js — APPROACH-CORE-01 (v0.5.377 移動1本化 単位C): 接近核 (要求・スロット・実行・進捗・失敗の保持)。
//
// 設計: brain_parts/solutions/unified-approach/INTEGRATED_DESIGN.md §3.1 (要求と結果の契約) / §3.3 (接近スロット) /
//       §3.4 (単一ループ) / §3.6 (進捗と三段見張りの接近段)。純粋関数は approach_math.js。
//
// 【単位C の位置づけ】独立検証モード (固定地形) で先行運用できる状態。既存の呼び出し側 (洞窟・原木・reachAssist など) は
// まだこのモジュールを呼ばない (単位D 以降で移す)。本モジュールは @minecraft/* を import しない純粋モジュールで、
// 世界へのアクセスは全て呼び出し側が ctx で渡す口 (read / body / lease / inventory) 越しにだけ行う。
//
// ctx (tick ごとに親が渡す):
//   nowMs, tick           現在時刻 (ms) と tick (使用権の ttl 用)
//   pose                  実身体の姿勢 { x, y, z, onGround, inWater }   ← 到達はこの実姿勢でだけ成立する
//   read(x,y,z)           観測空間+世界記憶の合成 (typeId | null=UNKNOWN)。広域 getBlock をここへ繋がない
//   revision              観測空間の版 (数値。観測が増えると進む)
//   inventory { blocks }  置けるブロックの数
//   caps { climb, canBreak(typeId) }   身体の能力 (climb は BDS 実証まで false が既定 → method_unavailable)
//   body { walkTo(dest,o), breakAt(cell,o), placeBlock(cell,o), climbTo?(dest,o) }  身体指令 (使用権 token つき)。teleport は持たない
//   budget                探索の 1 tick あたりの展開数 (省略・非有限=cfg.STEP_BUDGET (1500)。v0.5.394 で無制限の既定を廃止。再開可能)
//                         診断 (diagnose) も 1 tick あたり min(budget, cfg.DIAG_STEP_BUDGET) − その tick の探索の展開数 までで、続きは次の tick
//   exposed?(cell)        掘って露出したセルを観測として登録する口 (任意)
//
// 身体への指令は使用権 (body_lease.js の gate: requestId / epoch / operationId) 経由でのみ出す。
// 拒否 (別の持ち主が生きた使用権を持つ) は失敗に数えず WAITING(lease_denied) として返す。

import {
  APPROACH, makeCfg, STATUS, RETRY_CONDITION, keyOf, feetCellOf, makeReader, nodeInfo, arrivalCheck, targetPoint, targetKeyOf, capKeyOf, failKey,
  createSearch, diagnose, firstUnknownPrefix, stanceCandidates, planFingerprint, planStance,
  createDiagnosis, finiteBudget, hash32,
} from "./approach_math.js";

export { APPROACH, makeCfg, STATUS, BLOCKED_REASONS, WAITING_REASONS, RETRY_CONDITION } from "./approach_math.js";

// v0.5.394: 診断を独立セクション approach:diagnose として計測する口。main.js がセクション・プロファイラを注入する
// (createApproach の hooks.prof が優先)。未注入なら素通り。計測の有無で挙動は変わらない。
let moduleProf = null;
export function setApproachProfiler(prof) { moduleProf = prof && typeof prof.section === "function" ? prof : null; }
// 診断結果のキャッシュ (slot ごと)。同一の診断対象 = 目標・到達条件・始点・能力条件 (capKey)・資源・方針・失敗保持の集合・
// 観測の版 (revision) が同じ間は再実行しない。観測の版が無い (revision 未提供) ときはキャッシュしない。
const DIAG_CACHE_MAX = 16;
function diagKeyOf(a, args, skipUnknown, rev) {
  if (rev == null) return null;
  let tgt, pol;
  try { tgt = hash32(JSON.stringify(a.req.target)); pol = hash32(JSON.stringify(args.policy)); } catch { return null; }
  const f = args.failures, st = args.start, h = args.standHint, res = args.res;
  const fsig = f && f.size ? f.size + ":" + hash32([...f.keys()].join("\n")) : "0";
  return [a.tk, tgt, a.req.arrival, a.req.tolerance ?? "", keyOf(st.x, st.y, st.z), h ? keyOf(h.x, h.y, h.z) : "-", a.capKey, `${res.breaksLeft}/${res.placesLeft}/${res.invBlocks}`, pol, fsig, skipUnknown ? 1 : 0, rev].join("|");
}

const OWNER = "approach";
const TERMINAL = new Set([STATUS.ARRIVED, STATUS.BLOCKED, STATUS.CANCELLED]);
const ARRIVALS = new Set(["occupy", "adjacent", "visible", "work_ready", "attack_ready", "interact_ready"]);
const TARGET_KINDS = new Set(["block", "entity", "position", "region"]);
const round1 = (v) => Math.round(v * 10) / 10;

export function normalizeRequest(req, cfg, seq) {
  if (!req || !TARGET_KINDS.has(req.target?.kind)) return { ok: false, why: "bad_target" };
  if (!ARRIVALS.has(req.arrival)) return { ok: false, why: "bad_arrival" };
  const t = req.target;
  if (t.kind === "block" && !t.cell) return { ok: false, why: "bad_target" };
  if (t.kind === "entity" && (t.entityId == null || !t.lastObservedPos)) return { ok: false, why: "bad_target" };
  if (t.kind === "position" && !t.pos) return { ok: false, why: "bad_target" };
  if (t.kind === "region" && !t.cells && !t.center) return { ok: false, why: "bad_target" };
  if (req.arrival === "attack_ready" && t.kind !== "entity") return { ok: false, why: "bad_arrival_for_target" };
  return { ok: true, req: { ...req, requestId: req.requestId ?? "ap" + seq, ownerId: req.ownerId ?? "anon", policy: { ...cfg.POLICY, ...(req.policy || {}) } } };
}

export function createApproach(hooks = {}) {
  const cfg = makeCfg(hooks.cfg);
  const lease = hooks.lease || null;
  const evOut = (r, key, owner, f) => { try { hooks.ev?.(r, key, owner, f); } catch { /* 記録の失敗は接近を止めない */ } };
  const slots = new WeakMap();
  let seq = 0;
  const slot = (r) => { let s = slots.get(r); if (!s) slots.set(r, s = { active: null, result: null, memory: new Map(), stats: { requests: 0, arrived: 0, blocked: 0, cancelled: 0, replans: 0, busy: 0 }, diagCache: new Map(), diagStats: { runs: 0, hits: 0, waits: 0, expansions: 0 } }); return s; };
  const profOf = () => hooks.prof || moduleProf;

  const failuresFor = (s, tk) => {
    let m = s.memory.get(tk);
    if (!m) { m = new Map(); s.memory.set(tk, m); if (s.memory.size > 32) s.memory.delete(s.memory.keys().next().value); }
    return m;
  };

  function result(a, status, extra = {}) {
    const reason = extra.reason;
    return {
      status, reason: reason ?? null, detail: extra.detail ?? null,
      requestId: a.req.requestId, ownerId: a.req.ownerId, taskId: a.req.taskId ?? null, legId: a.req.legId ?? null, epoch: a.req.epoch ?? null,
      failedEdge: extra.failedEdge ?? a.lastFailed ?? null, attemptedMethods: [...a.attempted],
      evidenceRevision: a.revision ?? null, actualPose: a.pose ? { x: a.pose.x, y: a.pose.y, z: a.pose.z } : null,
      retryCondition: status === STATUS.BLOCKED ? (RETRY_CONDITION[reason] ?? "evidence_change") : (extra.retryCondition ?? null),
      elapsedMs: a.nowMs != null ? a.nowMs - a.startedMs : null, replans: a.replans, penalties: a.penalties, placed: a.used.places, broken: a.used.breaks,
      ...(status === STATUS.WAITING ? { waiting: extra.waiting ?? null } : {}),
      ...(extra.plan ? { plan: extra.plan } : {}),
    };
  }

  function finish(r, s, a, status, extra = {}) {
    const res = result(a, status, extra);
    s.result = res; s.resultTk = a.tk; s.active = null;
    if (status === STATUS.ARRIVED) s.stats.arrived++; else if (status === STATUS.BLOCKED) s.stats.blocked++; else s.stats.cancelled++;
    try { lease?.release(r, "approach_" + status.toLowerCase(), { owner: OWNER, now: a.tick }); } catch { /* 解放の失敗は結果を妨げない */ }
    const key = status === STATUS.ARRIVED ? "arrived" : status === STATUS.BLOCKED ? "blocked" : "cancelled";
    evOut(r, key, a.req.ownerId, { requestId: a.req.requestId, arrival: a.req.arrival, target: a.tk, reason: res.reason, elapsedMs: res.elapsedMs, replans: a.replans, attempted: res.attemptedMethods.join(","), placed: a.used.places, broken: a.used.breaks, edge: res.failedEdge ? res.failedEdge.id : null });
    return res;
  }

  // ---- 要求 --------------------------------------------------------------
  // 戻り値 { accepted, status, ... }。同じ owner の再要求は置換 (目標が同じなら履歴を保つ)、違う owner は busy
  function request(r, rawReq, nowMs = 0) {
    const s = slot(r);
    const n = normalizeRequest(rawReq, cfg, ++seq);
    if (!n.ok) return { accepted: false, status: "invalid", why: n.why };
    const req = n.req, tk = targetKeyOf(req.target);
    if (s.active && s.active.req.ownerId !== req.ownerId) { s.stats.busy++; evOut(r, "lease_conflict", "approach", { outcome: "busy", holder: s.active.req.ownerId, intruder: req.ownerId, layer: "slot" }); return { accepted: false, status: "busy", holder: s.active.req.ownerId }; }
    if (!s.active && s.result && s.result.ownerId !== req.ownerId) { s.stats.busy++; return { accepted: false, status: "busy", holder: s.result.ownerId, why: "result_pending" }; }
    let carried = null;
    if (s.active) { carried = s.active; if (carried.tk === tk) { /* 同じ目標: 履歴 (失敗・ペナルティ・使用量) を保持して要求だけ更新 */ } else finishQuiet(r, s, carried, "replaced"); }
    s.result = null;
    s.stats.requests++;
    const a = carried && carried.tk === tk
      ? Object.assign(carried, { req, tk, plan: null, search: null, diag: null, needPlan: true, suspended: false })
      : { req, tk, startedMs: nowMs, lastProgressAt: nowMs, plan: null, search: null, diag: null, needPlan: true, ops: [], opIdx: 0, replans: 0, penalties: 0, used: { breaks: 0, places: 0 }, attempted: new Set(), bestRemaining: Infinity, bestH: Infinity, lastFailed: null, lastCause: null, suspended: false, observeWait: null, opState: null, tick: 0, nowMs, revision: null, pose: null, waitedMs: 0, lastTickMs: nowMs, mismatch: 0, driftCount: 0, stagnations: 0, drifting: false };
    a.failures = failuresFor(s, tk);
    s.active = a;
    evOut(r, "request", req.ownerId, { requestId: req.requestId, arrival: req.arrival, target: tk, kind: req.target.kind, dig: !!req.policy.allowDig, place: !!req.policy.allowPlace, replaced: carried ? 1 : 0 });
    return { accepted: true, status: STATUS.RUNNING, requestId: req.requestId };
  }
  function finishQuiet(r, s, a, why) {
    s.stats.cancelled++;
    try { lease?.release(r, "approach_" + why, { owner: OWNER, now: a.tick }); } catch { /* ignore */ }
    evOut(r, "cancelled", a.req.ownerId, { requestId: a.req.requestId, reason: why, target: a.tk });
  }

  // 目標の位置更新 (entity): 履歴・失敗は初期化しない
  function updateTarget(r, requestId, patch, nowMs) {
    const s = slot(r), a = s.active; if (!a || a.req.requestId !== requestId) return false;
    if (a.req.target.kind === "entity") { a.req = { ...a.req, target: { ...a.req.target, lastObservedPos: patch.pos ?? a.req.target.lastObservedPos, observedAt: patch.observedAt ?? nowMs } }; a.needPlan = a.plan && a.plan.kind !== "path" ? true : a.needPlan; return true; }
    return false;
  }
  function cancel(r, ownerId, reason = "cancelled", nowMs) {
    const s = slot(r), a = s.active;
    if (!a || (ownerId && a.req.ownerId !== ownerId)) return null;
    a.nowMs = nowMs ?? a.nowMs;
    return finish(r, s, a, STATUS.CANCELLED, { reason });
  }
  function suspend(r, ownerId, reason = "suspended") {
    const s = slot(r), a = s.active; if (!a || (ownerId && a.req.ownerId !== ownerId)) return null;
    a.suspended = true; a.suspendReason = reason; a.opState = null;
    try { lease?.release(r, "approach_suspended:" + reason, { owner: OWNER, now: a.tick }); } catch { /* ignore */ }
    evOut(r, "suspended", a.req.ownerId, { requestId: a.req.requestId, reason });
    return result(a, STATUS.SUSPENDED, { reason });
  }
  function resume(r, ownerId, nowMs) {
    const s = slot(r), a = s.active; if (!a || !a.suspended || (ownerId && a.req.ownerId !== ownerId)) return false;
    a.suspended = false; a.needPlan = true; a.lastProgressAt = nowMs ?? a.lastProgressAt; a.lastTickMs = nowMs ?? a.lastTickMs; return true;
  }
  // 親の受領: 終端結果は ack まで保持される
  function ack(r, requestId, ownerId) {
    const s = slot(r); if (!s.result) return false;
    if (requestId != null && s.result.requestId !== requestId) return false;
    if (ownerId && s.result.ownerId !== ownerId) return false;
    s.result = null; return true;
  }
  // 明示的な放棄 (受領なしの結果を理由つきで捨てる)
  function discardResult(r, reason) { const s = slot(r); if (!s.result) return false; evOut(r, "result_dropped", s.result.ownerId, { requestId: s.result.requestId, status: s.result.status, reason }); s.result = null; return true; }
  // 所有権検査 (単位D): 現在スロットを持つ要求の持ち主と目標キー。active か、受領前の終端結果のどちらか。他者の状態を読むだけ (副作用なし)
  const holderOf = (r) => { const s = slots.get(r); if (!s) return null; if (s.active) return { ownerId: s.active.req.ownerId, requestId: s.active.req.requestId, state: s.active.suspended ? "suspended" : "active", targetKey: s.active.tk }; if (s.result) return { ownerId: s.result.ownerId, requestId: s.result.requestId, state: "result", status: s.result.status, targetKey: s.resultTk ?? null }; return null; };
  const peek = (r) => { const s = slots.get(r); return s ? (s.active ? { status: s.active.suspended ? STATUS.SUSPENDED : STATUS.RUNNING, requestId: s.active.req.requestId } : s.result) : null; };
  const stats = (r) => { const s = slots.get(r); return s ? { ...s.stats, failures: [...s.memory.values()].reduce((n, m) => n + m.size, 0) } : null; };
  // v0.5.394: 診断の実行・キャッシュ命中・予算待ち・展開数 (計測と検証用。副作用なし)
  const diagStats = (r) => { const s = slots.get(r); return s ? { ...s.diagStats, cached: s.diagCache.size } : null; };

  // ---- 使用権待ちの可視化 (v0.5.378) ---------------------------------------
  // 拒否は拒否側 (body_lease の approach:lease_conflict) にしか残らず、要求側が飢餓していることが見えなかった
  // (s377-a では lease_denied の WAITING が要求側の EV なしに続いた)。WAITING(lease_denied) が続く間、
  // 要求側の EV (approach:lease_waiting) を初回と一定間隔で出す。gate が通ったら待ちは畳む (次の飢餓は初回から数える)。
  const LEASE_WAIT_EV_MS = 20000;
  function noteLeaseWait(r, a, holder) {
    const w = a.leaseWait || (a.leaseWait = { since: a.nowMs, evAt: null });
    if (w.evAt == null || a.nowMs - w.evAt >= LEASE_WAIT_EV_MS) {
      w.evAt = a.nowMs;
      evOut(r, "lease_waiting", a.req.ownerId, { requestId: a.req.requestId, target: a.tk, holder: holder ?? null, waitedMs: a.nowMs - w.since });
    }
  }

  // ---- 進捗 --------------------------------------------------------------
  function progress(r, a, kind, f = {}) {
    a.lastProgressAt = a.nowMs;
    evOut(r, "progress", a.req.ownerId, { requestId: a.req.requestId, kind, target: a.tk, ...f });
  }

  // ---- 失敗の保持 ----------------------------------------------------------
  // 失敗は 目標×辺×手段×観測根拠の版×能力条件 のキーで保持し、同条件の手段は再実行しない
  function failEdge(r, a, op, why, ctx, R) {
    const e = op ? op.edge : null;
    if (e) {
      const k = failKey(a.tk, op.from, e, R, a.capKey);
      const cur = a.failures.get(k);
      a.failures.set(k, { count: (cur?.count || 0) + 1, at: a.nowMs, why });
      a.lastFailed = { id: `${keyOf(op.from.x, op.from.y, op.from.z)}>${keyOf(e.to.x, e.to.y, e.to.z)}`, method: e.method, why, from: { x: op.from.x, y: op.from.y, z: op.from.z }, to: { x: e.to.x, y: e.to.y, z: e.to.z } };
      a.attempted.add(e.method);
    }
    a.penalties++; a.needPlan = true; a.opState = null; a.lastCause = why;
    try { ctx.body?.stop?.(); } catch { /* ignore */ }
  }

  // ---- 計画 ---------------------------------------------------------------
  function resourcesOf(a, ctx) {
    const p = a.req.policy;
    return { breaksLeft: Math.max(0, p.maxBreaks - a.used.breaks), placesLeft: Math.max(0, p.maxBlocks - a.used.places), invBlocks: Math.max(0, ctx.inventory?.blocks ?? 0) };
  }
  function startSearch(a, ctx, feet, reader) {
    const res = resourcesOf(a, ctx); a.res = res;
    a.capKey = capKeyOf(a.req.policy, ctx.caps, res);
    a.searchArgs = { cfg, start: feet, req: a.req, policy: a.req.policy, caps: ctx.caps || {}, res, failures: a.failures, targetKey: a.tk, capKey: a.capKey, read: ctx.read, standHint: a.req.standHint ? { x: Math.floor(a.req.standHint.x), y: Math.floor(a.req.standHint.y), z: Math.floor(a.req.standHint.z) } : null };
    a.search = createSearch({ ...a.searchArgs, reader }); a.searchExp = 0;
  }
  function buildOps(steps) {
    const ops = [];
    steps.forEach((e, i) => {
      for (const b of e.breaks || []) ops.push({ op: "break", cell: b, edge: e, from: e.from, ei: i });
      if (e.place) ops.push({ op: "place", cell: e.place, edge: e, from: e.from, ei: i });
      ops.push({ op: e.method === "climb" ? "climb" : "move", to: e.to, edge: e, from: e.from, ei: i, method: e.method });
    });
    return ops;
  }
  function adoptPlan(r, a, kind, steps, extra = {}) {
    if (a.observeWait) progress(r, a, "unknown_resolved", { plan: kind });
    a.plan = { kind, steps, ...extra }; a.settled = false; a.ops = buildOps(steps); a.opIdx = 0; a.opState = null; a.needPlan = false; a.observeWait = null;
    const methods = {}; for (const e of steps) methods[e.method] = (methods[e.method] || 0) + 1;
    for (const m of Object.keys(methods)) a.attempted.add(m);
    evOut(r, "remedy", a.req.ownerId, { requestId: a.req.requestId, via: Object.keys(methods).join("+") || "none", kind, steps: steps.length, methods: JSON.stringify(methods), target: a.tk, cost: extra.cost != null ? round1(extra.cost) : null, changes: extra.changes ?? null, stance: planStance(steps), plan: planFingerprint(steps) });
  }
  // 探索が終わったときの結論。戻り値: null (計画を採用した) | 終端/待ちの結果
  // v0.5.394: 診断は再開可能 (a.diag)。この tick の診断予算 diagBudget で終わらなければ WAITING(budget) を返し、次の tick で続ける
  function concludeSearch(r, s, a, ctx, R, diagBudget, markWait) {
    const sr = a.search.result(); a.search = null;
    a.replans++; s.stats.replans++;
    if (a.drifting) a.drifting = false;
    a.revision = ctx.revision ?? null; a.planRevision = a.revision;
    if (sr.found) {
      const remaining = sr.cost;
      adoptPlan(r, a, "path", sr.steps, { cost: sr.cost, changes: sr.changes, goal: sr.goalNode });
      if (remaining < a.bestRemaining - 0.5) { if (a.bestRemaining !== Infinity) progress(r, a, "remaining_min", { remaining: round1(remaining) }); a.bestRemaining = remaining; }
      return null;
    }
    const p = sr.partial, tp = targetPoint(a.req.target), f = a.searchArgs.start;
    const slack = a.req.arrival === "occupy" ? 0 : Math.ceil(a.searchArgs.cfg.WORK_REACH);
    const far = !!tp && (Math.max(Math.abs(tp.x - f.x), Math.abs(tp.z - f.z)) - slack > cfg.WALK_SIGHT - 2 || Math.abs(tp.y - f.y) - slack > cfg.WALK_SIGHT - 2);
    if ((far || sr.budgetCut) && p && p.steps.length && p.h < p.h0 - 0.5 && p.h < a.bestH - 0.25) {
      a.bestH = p.h; if (p.h0 !== Infinity && a.replans > 1) progress(r, a, "remaining_min", { h: round1(p.h) });
      adoptPlan(r, a, "partial", p.steps, { cost: p.cost, h: p.h });
      return null;
    }
    // 前回、同じ目標・同じ観測の版で観測待ちが尽きていたら、未観測の仮定は使わず方針側の理由を返す
    const skipUnknown = a.failures.has(`${a.tk}|observe|${ctx.revision ?? "?"}|${a.capKey}`);
    const dArgs = { ...a.searchArgs, reader: undefined, skipUnknown };
    const dKey = diagKeyOf(a, dArgs, skipUnknown, ctx.revision ?? null);
    const hit = dKey != null ? s.diagCache.get(dKey) : undefined;
    if (hit) { s.diagStats.hits++; return afterDiagnose(r, s, a, ctx, hit); }
    s.diagStats.runs++;
    a.diag = { run: createDiagnosis(dArgs), key: dKey, revision: ctx.revision ?? null };
    return continueDiagnosis(r, s, a, ctx, diagBudget, markWait);
  }
  // 診断の続き (1 tick 分の予算)。終わったら結論 (afterDiagnose) へ。観測の版が診断の間に変わらなかったときだけキャッシュする
  function continueDiagnosis(r, s, a, ctx, budget, markWait) {
    const d = a.diag;
    if (!(budget > 0)) { s.diagStats.waits++; return markWait("budget"); }
    const prof = profOf();
    const before = d.run.spent();
    const st = prof ? prof.section("approach:diagnose", () => d.run.step(budget)) : d.run.step(budget);
    s.diagStats.expansions += st.spent - before;
    if (!st.done) { s.diagStats.waits++; return markWait("budget"); }
    a.diag = null;
    if (d.key != null && (ctx.revision ?? null) === d.revision) {
      s.diagCache.delete(d.key); s.diagCache.set(d.key, st.result);
      if (s.diagCache.size > DIAG_CACHE_MAX) s.diagCache.delete(s.diagCache.keys().next().value);
    }
    return afterDiagnose(r, s, a, ctx, st.result);
  }
  // 診断の結論から計画 (frontier)・観測待ち・BLOCKED を決める (v0.5.393 までの concludeSearch 後半そのまま)
  function afterDiagnose(r, s, a, ctx, diag) {
    if (diag.reason === "unknown_space") {
      const prefix = diag.detail.frontier || [];
      if (prefix.length) { adoptPlan(r, a, "frontier", prefix, { cost: prefix.reduce((x, e) => x + e.cost, 0) }); return null; }
      // 観測できている境界に着いている: 視野を更新して再計画する (観測の拡大自体を進捗として数える)
      const obsKey = `${a.tk}|observe|${ctx.revision ?? "?"}|${a.capKey}`;
      if (a.failures.has(obsKey)) return finish(r, s, a, STATUS.BLOCKED, { reason: "unknown_space", detail: { via: "observe_already_failed" } });
      a.observeWait = a.observeWait || { since: a.nowMs, rev: ctx.revision ?? null };
      if (a.nowMs - a.observeWait.since >= cfg.OBSERVE_WAIT_MS) { a.failures.set(obsKey, { count: 1, at: a.nowMs, why: "observe_timeout" }); return finish(r, s, a, STATUS.BLOCKED, { reason: "unknown_space", detail: { via: "frontier_observe_timeout" } }); }
      a.needPlan = false; a.plan = { kind: "observe", steps: [] }; a.ops = []; a.opIdx = 0;
      return result(a, STATUS.WAITING, { reason: "observe", waiting: "observe" });
    }
    let reason = diag.reason;
    if (reason === "exhausted" && a.lastCause === "no_progress") reason = "no_progress";
    if (reason === "no_path") {
      const cand = stanceCandidates(ctx.read, a.req, cfg);
      if (!cand.cells.length) return finish(r, s, a, STATUS.BLOCKED, { reason: "no_stand_candidate", detail: { scanned: cand.scanned, unsafe_floor_stances: cand.unsafe, unknown: cand.unknown } });
    }
    return finish(r, s, a, STATUS.BLOCKED, { reason, detail: { ...diag.detail, via: diag.via } });
  }

  // ---- 1 tick -------------------------------------------------------------
  // 親が tick ごとに呼ぶ。戻り値は現在の結果 (RUNNING / WAITING / 終端)。終端は ack まで slot に保持される
  function tick(r, ctx) {
    const s = slot(r), a = s.active;
    if (!a) return s.result;
    const nowMs = ctx.nowMs;
    const dt = Math.max(0, nowMs - a.lastTickMs); a.lastTickMs = nowMs;
    a.nowMs = nowMs; a.tick = ctx.tick ?? a.tick; a.pose = ctx.pose; a.revision = ctx.revision ?? a.revision;
    if (a.suspended) return result(a, STATUS.SUSPENDED, { reason: a.suspendReason });
    const markWait = (why, extra) => { a.lastProgressAt += dt; a.waitedMs += dt; return result(a, STATUS.WAITING, { reason: why, waiting: why, ...extra }); };
    if (nowMs - a.startedMs >= cfg.MAX_TOTAL_MS) return finish(r, s, a, STATUS.BLOCKED, { reason: a.lastCause === "no_progress" ? "no_progress" : "exhausted", detail: { via: "total_time" } });
    // 上限: 失敗由来の再計画 (ペナルティ・停滞) と逸脱による再計画を別に数える。前進のための再計画 (遠方の分割・観測更新) は数えない
    if (a.penalties > cfg.MAX_PENALTIES || a.stagnations > cfg.MAX_REPLANS || a.driftCount > cfg.MAX_DRIFT) return finish(r, s, a, STATUS.BLOCKED, { reason: a.lastCause === "no_progress" ? "no_progress" : "exhausted", detail: { via: "replan_limit", replans: a.replans, penalties: a.penalties, stagnations: a.stagnations, drift: a.driftCount } });

    const R = makeReader(ctx.read);
    const pose = ctx.pose, feet = feetCellOf(pose);
    const grounded = pose.onGround !== false;
    const ni = nodeInfo(R, feet.x, feet.y, feet.z, null, cfg);

    // 個体目標の観測が古い (見失い) ときは、最後の観測位置では到達とみなさない
    const tt = a.req.target, staleTarget = tt.kind === "entity" && nowMs - (tt.observedAt ?? nowMs) > cfg.TARGET_STALE_MS;
    // 1) 到達: 実身体の姿勢でだけ成立 (記録上の到達を先行させない)
    if (!staleTarget && ni.ok && (grounded || ni.mode === "swim" || ni.mode === "climb")) {
      const c = arrivalCheck(R, a.req, feet, ni.mode, null, cfg, pose);
      if (c.ok) return finish(r, s, a, STATUS.ARRIVED, { plan: a.plan ? { kind: a.plan.kind } : null });
    }
    // 2) 個体目標の見失い: 観測が一定時間更新されない → 最後の観測位置まで進み、着いたら target_lost
    const t = a.req.target;
    if (t.kind === "entity" && nowMs - (t.observedAt ?? nowMs) > cfg.TARGET_STALE_MS) {
      const d = Math.hypot(pose.x - t.lastObservedPos.x, pose.z - t.lastObservedPos.z);
      if (d <= 2.5 || (a.plan && a.opIdx >= a.ops.length)) return finish(r, s, a, STATUS.BLOCKED, { reason: "target_lost", detail: { lastObservedPos: t.lastObservedPos, staleMs: nowMs - t.observedAt } });
    }
    // 3) 無進捗上限 (接近段で一本化・60 秒): 停滞 → 現在の辺へペナルティ → 再計画。尽きたら BLOCKED
    if (nowMs - a.lastProgressAt >= cfg.NO_PROGRESS_MS) {
      const op = a.ops[a.opIdx] || null;
      a.lastCause = "no_progress"; a.stagnations++;
      failEdge(r, a, op, "no_progress", ctx, R);
      a.lastProgressAt = nowMs; a.search = null; a.diag = null;
      evOut(r, "stagnation", a.req.ownerId, { requestId: a.req.requestId, edge: op ? op.edge.method : null, replans: a.replans, penalties: a.penalties, target: a.tk });
    }
    // 4) 観測待ちの再計画条件: 観測の版が進んだときだけ再計画 (無関係でも探索は走るが、進捗に数えるのは残り費用が縮んだときだけ)
    // v0.5.394: 計画 (再開可能な探索・診断) の途中は観測待ちの判定を挟まず計画を続ける (既定予算が有限になり複数 tick に跨るため。
    // 観測待ちの上限は結論 (afterDiagnose) の側で従来どおり判定する)
    if (a.plan?.kind === "observe" && !a.search && !a.diag) {
      if (a.observeWait && ctx.revision !== a.observeWait.rev && nowMs - (a.observeWait.lastReplanAt ?? 0) >= 1000) { a.needPlan = true; a.observeWait.rev = ctx.revision; a.observeWait.lastReplanAt = nowMs; }
      else if (a.observeWait && nowMs - a.observeWait.since >= cfg.OBSERVE_WAIT_MS) { a.failures.set(`${a.tk}|observe|${ctx.revision ?? "?"}|${a.capKey}`, { count: 1, at: nowMs, why: "observe_timeout" }); return finish(r, s, a, STATUS.BLOCKED, { reason: "unknown_space", detail: { via: "frontier_observe_timeout" } }); }
      else return markWait("observe");
    }
    if (a.plan?.kind === "frontier" && a.opIdx >= a.ops.length) { a.observeWait = a.observeWait || { since: nowMs, rev: ctx.revision ?? null }; a.needPlan = true; }

    // 5) 計画 (再開可能な探索)
    // v0.5.394: 予算は常に有限 (ctx.budget 未指定・非有限は cfg.STEP_BUDGET)。診断は同じ tick の探索の展開数を差し引いた残りで回す
    if (a.needPlan || !a.plan) {
      const budget = finiteBudget(ctx.budget, finiteBudget(cfg.STEP_BUDGET, 1500));
      const diagBudget = Math.min(budget, finiteBudget(cfg.DIAG_STEP_BUDGET, budget));
      if (a.diag) {
        const out = continueDiagnosis(r, s, a, ctx, diagBudget, markWait);
        if (out) return out;
      } else {
        if (!a.search) startSearch(a, ctx, { x: feet.x, y: feet.y, z: feet.z }, null);
        const st = a.search.step(budget);
        const used = st.expansions - (a.searchExp || 0); a.searchExp = st.expansions;
        if (!st.done) return markWait("budget");
        const out = concludeSearch(r, s, a, ctx, R, Math.max(0, diagBudget - used), markWait);
        if (out) return out;
      }
    }

    // 6) 実行
    return runOps(r, s, a, ctx, R, feet, markWait);
  }

  function opKeyOf(op) { return op.op + ":" + (op.cell ? keyOf(op.cell.x, op.cell.y, op.cell.z) : keyOf(op.to.x, op.to.y, op.to.z)); }

  function runOps(r, s, a, ctx, R, feet, markWait) {
    const plan = a.plan;
    if (a.opIdx >= a.ops.length) {
      // 計画を最後まで実行したが、実姿勢では到達条件が成立していない。目標セルの中心へ寄せる 1 手 (settle) を先に試す
      if (plan.kind === "path" && plan.goal && !a.settled) {
        const g = plan.goal; a.settled = true;
        const e = { from: { x: g.x, y: g.y, z: g.z, mode: g.mode }, to: { x: g.x, y: g.y, z: g.z, mode: g.mode }, method: "settle", breaks: [], cells: [[g.x, g.y, g.z]], cost: 0 };
        a.ops.push({ op: "move", to: e.to, edge: e, from: e.from, ei: plan.steps.length, method: "settle" });
        return result(a, STATUS.RUNNING, { plan: { kind: plan.kind, settling: true } });
      }
      if (plan.kind === "path") { a.mismatch++; const last = a.ops[a.ops.length - 1] || null; failEdge(r, a, last, "arrival_unmet", ctx, R); }
      a.needPlan = true; a.search = null;
      return result(a, STATUS.RUNNING, { plan: { kind: plan.kind, replanning: true } });
    }
    let op = a.ops[a.opIdx];
    // 位置の検証: 今の辺の始点か終点にいること。計画のもっと先の終点にいれば先へ進める。それ以外は計画からの逸脱 → 再計画 (失敗には数えない)
    const at = (c) => c.x === feet.x && c.y === feet.y && c.z === feet.z;
    // 辺の途中の足元セル: 水平に先の列へ入った高さ (段差の上り下り・落下の途中) も計画の内
    const onEdge = (e) => at(e.from) || at(e.to) || (feet.x === e.to.x && feet.z === e.to.z && feet.y === e.from.y) || (feet.x === e.from.x && feet.z === e.from.z && feet.y === e.to.y);
    if (!onEdge(op.edge)) {
      let j = -1; for (let i = a.opIdx + 1; i < a.ops.length; i++) if (a.ops[i].op !== "break" && a.ops[i].op !== "place" && at(a.ops[i].edge.to)) { j = i; break; }
      if (j >= 0) { a.opIdx = j; op = a.ops[j]; progress(r, a, "step", { skipped: true }); }
      else { a.driftCount++; a.drifting = true; a.needPlan = true; a.search = null; a.opState = null; return result(a, STATUS.RUNNING, { plan: { kind: plan.kind, replanning: true, why: "drift" } }); }
    }
    // 辺の完了: 終点のセルの中心付近 (身体の到着許容と同じ水平 0.45・垂直 0.6) に着いたら次の辺へ
    const centered = (c) => Math.hypot(ctx.pose.x - (c.x + 0.5), ctx.pose.z - (c.z + 0.5)) <= 0.45 && Math.abs(ctx.pose.y - c.y) <= 0.6;
    if (op.op === "move" || op.op === "climb") {
      if (at(op.to) && centered(op.to) && (ctx.pose.onGround !== false || op.to.mode === "swim" || op.to.mode === "climb")) {
        a.opIdx++; a.opState = null; a.mismatch = 0; progress(r, a, "step", { method: op.method });
        a.attempted.add(op.method);
        return result(a, STATUS.RUNNING, { plan: { kind: plan.kind, idx: a.opIdx, of: a.ops.length } });
      }
    }
    // 使用権 (requestId/epoch/operationId): 身体への指令は必ずここを通す。拒否は失敗に数えない
    let token = null;
    if (lease) {
      const g = lease.gate(r, { owner: OWNER, channel: "approach", requestKey: String(a.req.requestId), opKey: opKeyOf(op), now: ctx.tick ?? 0 });
      if (!g.ok) { noteLeaseWait(r, a, g.holder); return markWait("lease_denied", { retryCondition: "lease_free", detail: { holder: g.holder } }); }
      token = g.token; a.leaseWait = null;
    }
    const o = { token, lease: token, now: ctx.tick ?? 0, owner: OWNER, requestKey: String(a.req.requestId) };
    const body = ctx.body;
    if (!body) return markWait("body_busy");

    if (op.op === "break") {
      const cur = R(op.cell.x, op.cell.y, op.cell.z, null, "body");
      if (a.opState?.phase === "verify") return verifyAfter(r, a, op, ctx, R, cur, "break", markWait);
      if (cur.k === "open") { a.opIdx++; a.opState = null; return result(a, STATUS.RUNNING); }
      if (cur.k !== "solid") { failEdge(r, a, op, "break_target_changed", ctx, R); return result(a, STATUS.RUNNING, { plan: { replanning: true } }); }
      const res = body.breakAt(op.cell, o) || { status: "failed", reason: "no_result" };
      if (res.status === "pending" || res.status === "walking") return result(a, STATUS.RUNNING, { plan: { kind: plan.kind, idx: a.opIdx, of: a.ops.length, doing: "break" } });
      if (res.status === "done") { try { ctx.exposed?.(op.cell); } catch { /* 登録の失敗は握りつぶさず次の再観測待ちで露呈する */ } a.opState = { phase: "verify", since: a.nowMs }; return verifyAfter(r, a, op, ctx, R, R(op.cell.x, op.cell.y, op.cell.z, null, "body"), "break", markWait); }
      failEdge(r, a, op, "break_" + (res.reason || res.status), ctx, R); return result(a, STATUS.RUNNING, { plan: { replanning: true } });
    }
    if (op.op === "place") {
      if (a.opState?.phase === "verify") return verifyAfter(r, a, op, ctx, R, R(op.cell.x, op.cell.y, op.cell.z, null, "body"), "place", markWait);
      if (typeof body.placeBlock !== "function") { failEdge(r, a, op, "place_unavailable", ctx, R); return result(a, STATUS.RUNNING, { plan: { replanning: true } }); }
      const res = body.placeBlock(op.cell, o) || { status: "failed", reason: "no_result" };
      if (res.status === "done") { try { ctx.exposed?.(op.cell); } catch { /* 同上 */ } a.opState = { phase: "verify", since: a.nowMs }; return verifyAfter(r, a, op, ctx, R, R(op.cell.x, op.cell.y, op.cell.z, null, "body"), "place", markWait); }
      if (res.status === "pending") return result(a, STATUS.RUNNING, { plan: { kind: plan.kind, idx: a.opIdx, of: a.ops.length, doing: "place" } });
      failEdge(r, a, op, "place_" + (res.reason || res.status), ctx, R); return result(a, STATUS.RUNNING, { plan: { replanning: true } });
    }
    // move / climb
    const dest = { x: op.to.x + 0.5, y: op.to.y, z: op.to.z + 0.5 };
    let res;
    if (op.op === "climb") {
      if (typeof body.climbTo !== "function") { failEdge(r, a, op, "method_unavailable", ctx, R); return result(a, STATUS.RUNNING, { plan: { replanning: true } }); }
      res = body.climbTo(dest, o);
    } else res = body.walkTo(dest, o);
    res = res || { status: "failed", reason: "no_result" };
    if (res.status === "walking" || res.status === "pending") {
      if (res.denied) { noteLeaseWait(r, a, res.holder); return markWait("lease_denied", { detail: { holder: res.holder } }); }
      return result(a, STATUS.RUNNING, { plan: { kind: plan.kind, idx: a.opIdx, of: a.ops.length, doing: op.method } });
    }
    if (res.status === "arrived") {
      if (at(op.to) && centered(op.to)) { a.opIdx++; a.opState = null; a.mismatch = 0; progress(r, a, "step", { method: op.method }); return result(a, STATUS.RUNNING); }
      // 身体は「着いた」と言うが、足元セルが終点と違う: 次 tick の実姿勢を待つ。2 回続けば失敗
      a.mismatch++; if (a.mismatch >= 3) { a.mismatch = 0; failEdge(r, a, op, "arrive_mismatch", ctx, R); }
      return result(a, STATUS.RUNNING);
    }
    failEdge(r, a, op, (op.op === "climb" ? "climb_" : "walk_") + (res.reason || res.status), ctx, R);
    return result(a, STATUS.RUNNING, { plan: { replanning: true } });
  }

  // 掘った・置いた後は、再観測で結果を確認してから進む (露出を観測として登録してから前進)
  function verifyAfter(r, a, op, ctx, R, cur, what, markWait) {
    const okNow = what === "break" ? cur.k === "open" || cur.k === "water" : cur.k === "solid";
    if (okNow) {
      a.opIdx++; a.opState = null;
      if (what === "break") a.used.breaks++; else a.used.places++;
      progress(r, a, what === "break" ? "break_done" : "place_done", { cell: keyOf(op.cell.x, op.cell.y, op.cell.z) });
      return result(a, STATUS.RUNNING);
    }
    if (a.nowMs - a.opState.since >= cfg.OBSERVE_WAIT_MS) { failEdge(r, a, op, what + "_not_observed", ctx, R); return result(a, STATUS.RUNNING, { plan: { replanning: true } }); }
    return markWait("observe", { detail: { what } });
  }

  return { request, tick, cancel, suspend, resume, ack, discardResult, updateTarget, peek, holderOf, stats, diagStats, cfg, slotOf: slot };
}

// ---------------------------------------------------------------------------
// 補助: 観測空間・世界記憶の合成リーダーと、一回きりの計画 (shadow / 検証用)
// ---------------------------------------------------------------------------
// 観測空間 (observed_space_math.createObservedSpace) を read(x,y,z) へ。OBSERVED 以外は UNKNOWN (null)
export function viewFromObservedSpace(space, dimension) {
  return { read: (x, y, z) => { const rec = space.read(dimension, { x, y, z }); return rec && rec.state === "OBSERVED" ? rec.typeId ?? null : null; }, revision: () => space.stats().version };
}
// 複数の読み口を順に引く (観測空間 → 世界記憶)。最初に値を返したものを採る。どれも null なら UNKNOWN のまま
export function composeReads(...reads) { return (x, y, z) => { for (const rd of reads) { const v = rd(x, y, z); if (v != null) return v; } return null; }; }

// 「接近核なら何を選ぶか」を実指令なしで求める (shadow 記録・独立検証用)。副作用なし。
export function planOnce({ read, pose, request, caps = {}, inventory = { blocks: 0 }, cfg: over, failures = null }) {
  const cfg = makeCfg(over), n = normalizeRequest(request, cfg, 0);
  if (!n.ok) return { ok: false, why: n.why };
  const req = n.req, feet = feetCellOf(pose), tk = targetKeyOf(req.target);
  const res = { breaksLeft: req.policy.maxBreaks, placesLeft: req.policy.maxBlocks, invBlocks: inventory.blocks || 0 };
  const h = req.standHint, standHint = h ? { x: Math.floor(h.x), y: Math.floor(h.y), z: Math.floor(h.z) } : null;
  const args = { cfg, start: feet, req, policy: req.policy, caps, res, failures, targetKey: tk, capKey: capKeyOf(req.policy, caps, res), read, standHint };
  // v0.5.394: 一回きりの計画 (shadow・検証用) も有限予算。探索 1 本の総量上限 MAX_EXPANSIONS を予算にする (探索はそこで必ず終わるため結果は従来と同じ)
  const s = createSearch(args); s.step(cfg.MAX_EXPANSIONS); const sr = s.result();
  if (sr.found) return { ok: true, kind: "path", methods: sr.steps.map((e) => e.method), steps: sr.steps, cost: sr.cost, changes: sr.changes, goal: sr.goalNode };
  const d = diagnose({ ...args, reader: undefined, stepBudget: cfg.MAX_EXPANSIONS });
  return { ok: false, kind: "blocked", reason: d.reason, detail: d.detail, via: d.via };
}

// はしご・ツタの昇降の身体実行可否。Node では SimulatedPlayer を実行できないため、
// 「API の形が揃っている」ことと「BDS で実証済み」を分ける。verified が真でない限り available は偽 (= method_unavailable)。
export const CLIMB_VERIFIED = false; // BDS の固定地形 (はしご・ツタ) で身体が昇降できると実証するまで偽のまま
export function climbCapability(sim, { verified = CLIMB_VERIFIED } = {}) {
  let apiShape = false, why = "no_sim";
  try {
    if (sim) {
      const hasMove = typeof sim.moveToLocation === "function", hasJump = typeof sim.jump === "function";
      const hasFlag = typeof sim.isClimbing === "boolean";
      apiShape = hasMove && hasJump && hasFlag;
      why = apiShape ? "api_shape_ok_unverified" : "api_missing:" + [!hasMove && "moveToLocation", !hasJump && "jump", !hasFlag && "isClimbing"].filter(Boolean).join(",");
    }
  } catch { why = "probe_error"; }
  return { available: !!verified && apiShape, apiShape, verified: !!verified, why: verified ? why : "unverified_on_bds:" + why };
}

// body_sim.js の bodies (createBodyManager の戻り) を接近核の body 口へ包む (単位C では未配線。単位D 以降で main が使う)。
// 置く (placeBlock) は place_gate (材料消費+検証+ロールバック) を呼び出し側が渡す。teleport 系の口は意図的に持たない。
export function bodyAdapter(bodies, bot, r, { placeBlock = null, breakOpts = {} } = {}) {
  return {
    walkTo: (dest, o) => bodies.walkTo(bot, r, dest, { now: o.now, owner: o.owner, requestKey: o.requestKey, lease: o.lease }),
    breakAt: (cell, o) => bodies.breakAt(bot, r, cell, { now: o.now, ...breakOpts }),
    placeBlock: placeBlock ? (cell, o) => placeBlock(bot, r, cell, o) : undefined,
    stop: () => { try { bodies.cancelMotion?.(r, "approach_stop"); } catch { /* ignore */ } },
  };
}
