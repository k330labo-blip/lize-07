// body_lease.js — 身体使用権 (BODY-LEASE-01, v0.5.377 移動1本化 単位B)
//
// 設計: brain_parts/solutions/unified-approach/INTEGRATED_DESIGN.md §3.3 (2) 身体使用権 / §6 単位B。
// 一体の身体 (SimulatedPlayer) に有効な使用権は同時に1つだけ。身体への移動指令は必ず gate() を通り、
// 使用権 { requestId, epoch, operationId } が一致する指令だけが身体実行器 (body_sim.js) に届く。
//
// 用語
//   owner       使用権の持ち主 ("nav" / "exc" / "reach_act" / "cave" など。呼び出し側が名乗る)
//   requestId   持ち主の「要求」の識別子。持ち主が替わる／要求が差し替わると新しくなる
//   epoch       所有者の世代。持ち主が替わる・要求が差し替わる・空きから取り直すたびに進む (単調増加、巻き戻さない)。
//               古い epoch の指令 (token つき) は失効する
//   operationId 同じ要求の中の個々の指令 (歩行の目的地の更新など) の通し番号
//   key         要求の同一性 (nav なら目標セル)。同じ持ち主でも key が変われば要求の差し替え
//   opKey       操作の同一性 (walk なら目的地セル)。同じ要求の中で opKey が変われば operationId が進む
//
// 挙動を変えない原則: 空き・同じ持ち主の発行は常に通す。拒否は「別の持ち主が生きた使用権を持っている」
// 「token が現在の使用権と一致しない」場合だけ。生きた使用権 = 最後の発行から ttl tick 以内で、解放されていないもの。
// 持ち主が発行をやめた (状態が畳まれた等) 場合は ttl で自然に失効し、永久に塞がない。
//
// 状態は r (リゼ1体分の状態オブジェクト) へは書かず、WeakMap 側に持つ (r のピンに触れない)。
// 純粋モジュール: Minecraft API に依存しない。EV の出力は hooks.ev(r, key, owner, fields) に委ねる。

export const LEASE_TTL_TICKS = 4; // main の移動 tick 周期 (2) の2周期分

export function createLeaseTable(hooks = {}) {
  const ttl = Number.isFinite(hooks.ttl) ? hooks.ttl : LEASE_TTL_TICKS;
  const slots = new WeakMap();
  const slot = (r) => { let s = slots.get(r); if (!s) slots.set(r, s = { cur: null, epoch: 0, seq: 0, stats: { granted: 0, denied: 0, stale: 0, released: {}, deniedBy: {} } }); return s; };
  const ev = (r, key, owner, fields) => { try { hooks.ev?.(r, key, owner, fields); } catch {} };
  const live = (s, now) => !!s.cur && now - s.cur.lastAt <= ttl;
  const tokenOf = (c) => ({ requestId: c.requestId, epoch: c.epoch, operationId: c.operationId, owner: c.owner });
  const noteRelease = (r, s, reason, now, extra) => {
    const c = s.cur; if (!c) return null; s.cur = null;
    s.stats.released[reason] = (s.stats.released[reason] || 0) + 1;
    ev(r, "lease_released", "body", { holder: c.owner, reason, requestId: c.requestId, epoch: c.epoch, operationId: c.operationId, heldTicks: Number.isFinite(now) ? now - c.since : null, ...extra });
    return c;
  };
  const grant = (r, s, cmd, now, replaced) => {
    s.epoch++; s.seq++; s.stats.granted++;
    s.cur = { owner: cmd.owner, channel: cmd.channel || null, key: cmd.requestKey ?? null, opKey: cmd.opKey ?? null, requestId: s.seq, epoch: s.epoch, operationId: 1, since: now, lastAt: now };
    if (hooks.onGrant) { try { hooks.onGrant(r, tokenOf(s.cur), cmd, replaced ? "preempted" : "granted"); } catch {} }
    return s.cur;
  };

  // gate: 身体への移動指令の単一の発行口。戻り値 { ok, token?, reason?, holder? }
  //   cmd: { owner, channel?, requestKey?, opKey?, now, token?, force?, reason? }
  //   token なし: 取得または延長 (旧経路の暗黙取得)。token あり: 現在の使用権との完全一致だけを受ける (検証のみ)
  function gate(r, cmd) {
    const s = slot(r), now = cmd.now;
    if (s.cur && !live(s, now)) noteRelease(r, s, "expired", now);
    if (cmd.token) {
      const t = cmd.token, c = s.cur;
      let why = null;
      if (!c) why = "no_lease";
      else if (t.epoch !== c.epoch) why = "stale_epoch";
      else if (t.requestId !== c.requestId) why = "stale_request";
      else if (t.operationId !== c.operationId) why = "stale_operation";
      if (why) {
        s.stats.stale++; s.stats.denied++; s.stats.deniedBy[why] = (s.stats.deniedBy[why] || 0) + 1;
        ev(r, "lease_conflict", "body", { outcome: "denied", reason: why, holder: c ? c.owner : null, intruder: cmd.owner || t.owner || null, holderEpoch: c ? c.epoch : null, tokenEpoch: t.epoch, tick: now });
        return { ok: false, reason: why, holder: c ? c.owner : null };
      }
      c.lastAt = now;
      return { ok: true, token: tokenOf(c) };
    }
    const c = s.cur;
    if (!c) return { ok: true, token: tokenOf(grant(r, s, cmd, now)), fresh: true };
    if (c.owner === cmd.owner) {
      c.lastAt = now;
      if ((cmd.requestKey ?? null) !== c.key) { // 要求の差し替え: 世代を進め、古い token を失効させる
        s.epoch++; s.seq++; c.requestId = s.seq; c.epoch = s.epoch; c.operationId = 1; c.key = cmd.requestKey ?? null; c.opKey = cmd.opKey ?? null; c.since = now;
        if (hooks.onGrant) { try { hooks.onGrant(r, tokenOf(c), cmd, "replaced"); } catch {} }
        return { ok: true, token: tokenOf(c), replaced: true };
      }
      if ((cmd.opKey ?? null) !== c.opKey) { c.opKey = cmd.opKey ?? null; c.operationId++; }
      return { ok: true, token: tokenOf(c) };
    }
    if (cmd.force) { // 明示的な奪取 (安全系・再配置)。旧操作の解放理由を残す
      noteRelease(r, s, cmd.reason || "preempted", now, { by: cmd.owner });
      return { ok: true, token: tokenOf(grant(r, s, cmd, now, c.owner)), preempted: c.owner };
    }
    s.stats.denied++; const k = c.owner + "<-" + cmd.owner; s.stats.deniedBy[k] = (s.stats.deniedBy[k] || 0) + 1;
    ev(r, "lease_conflict", "body", { outcome: "denied", reason: "held_by_other", holder: c.owner, intruder: cmd.owner, holderEpoch: c.epoch, holderRequestId: c.requestId, tick: now });
    return { ok: false, reason: "held_by_other", holder: c.owner };
  }

  // 解放: owner を指定した場合はその持ち主の使用権だけを解く (他人の使用権は解かない)
  function release(r, reason, opts = {}) {
    const s = slot(r); if (!s.cur) return false;
    if (opts.owner && s.cur.owner !== opts.owner) return false;
    noteRelease(r, s, reason || "released", opts.now);
    return true;
  }
  const current = (r) => { const s = slots.get(r); return s && s.cur ? { ...tokenOf(s.cur), channel: s.cur.channel, key: s.cur.key, opKey: s.cur.opKey, lastAt: s.cur.lastAt } : null; };
  const stats = (r) => { const s = slots.get(r); return s ? { ...s.stats, epoch: s.epoch } : null; };
  return { gate, release, current, stats, ttl };
}

// 「接近層なら何を選ぶか」の shadow 記録 (単位B は記録のみ。実指令には使わない — 接近層は単位C)。
// 旧経路の持ち主・目的地から、接近要求 (INTEGRATED_DESIGN §3.1) の形の記述を機械的に導く。
const OWNER_SHADOW = {
  nav: { arrival: "occupy", target: "position", dig: false },
  reach_act: { arrival: "work_ready", target: "block", dig: true },
  cave: { arrival: "occupy", target: "position", dig: false },
  exc: { arrival: "occupy", target: "position", dig: true },
};
const PATTERN_REASONS = /^(tunnel_advance|branch_advance|spiral)/;
export function shadowApproach(owner, requestKey, extra = {}) {
  const base = String(owner || "").split(":")[0];
  const m = OWNER_SHADOW[base] || { arrival: "occupy", target: "position", dig: false };
  const reason = String(requestKey ?? "").split("@")[0];
  const pattern = base === "exc" && PATTERN_REASONS.test(reason);
  return {
    wouldRequest: { target: m.target, arrival: m.arrival, policy: { allowDig: m.dig, allowPlace: false, allowDrop: false, allowSwim: base === "nav" } },
    pattern: pattern ? reason : null, // 螺旋・ブランチ等の作業パターン: 開始点までは接近層、パターン実行は使用権のみ (単位H)
    ...extra,
  };
}
