// affect.js — AFFECT-01: リゼの内部状態 (緊張・安心・覚醒度) と、共有した出来事の記憶、発話計画。
//
// これは生物の自律神経や情動の再現ではない。発話の頻度・長さ・言い回しと視線を調整するための、
// 軽量な数値モデルである。参考にした考え方 (実装は独自の簡略版):
//   - EMA (Marsella & Gratch): 出来事を「自分/主人にとって望ましいか・制御できるか」で評価 (appraisal) し、
//     状態は出来事ごとの更新と時間による減衰で動的に変わる。
//   - FAtiMA: 評価した出来事を自伝的記憶 (episode) として持ち、後の判断・発話で参照する。
//   - Kismet: 内部状態 (覚醒度・快不快) を表出 (発話の長さ・速さ・視線) へ写像する。
//   - Social Buffering: 信頼する相手がそばにいると、ストレス (緊張) からの回復が速い。
//
// 原則:
//   - 入力は「実際に観測した出来事」だけ。見えている敵 (LOS 通過) / 自分の被弾 / 主人の体力の観測値の変化 /
//     作業の完了報告 / 拠点への到着。壁越しの敵や推測は使わない。原因 (敵の種類) は見えていた時だけ記録する。
//   - 状態は毎 tick 加算しない。継続する状況は「目標値への指数緩和」で表し (dt に依らない厳密解)、
//     衝撃は出来事の辺で1回だけ (同じ出来事キーは2度処理しない)。
//   - 感情は言い方・頻度・視線だけに効く。指示・禁止・作業の成否・必要な報告は変えない (この層は say と視線しか持たない)。
//   - 明示的な質問・警告・指示の受理/拒否が優先。会話の直後や他の発話の直後は割り込まない。
// 純粋JS。@minecraft/server に依存しない。Date.now / Math.random を直接使わない (now / rng を渡す)。例外を出さない。

export const AFFECT_VERSION = 1;
export const BASE = Object.freeze({ tension: 0.15, relief: 0.55, arousal: 0.3 });
// 時定数 (秒)。緊張は危険が去ってもすぐ消えない (主人がそばで安全なら速く戻る = social buffering)。
export const TAU = Object.freeze({ tensionAlone: 90, tensionBuffered: 35, tensionRise: 4, relief: 40, reliefFall: 6, arousal: 30, arousalRise: 3 });
export const EPISODE_MAX = 12, EPISODE_TTL_MS = 60 * 60 * 1000, SEEN_TTL_MS = 10 * 60 * 1000, UTTER_MAX = 24;
export const CLEAR_QUIET_MS = 5000;      // 見える敵がいなくなり、被弾も無い状態がこれだけ続いたら「危険終了」
export const SAY_GAP_MS = 25000;         // 感情由来の発話の最小間隔 (覚醒度で ±)
export const CHAT_YIELD_MS = 6000;       // 主人の発話からこの間は、感情由来の発話をしない (質問への返答が先)

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const num = (x, d) => (typeof x === "number" && Number.isFinite(x) ? x : d);

export function createAffect(now = 0) {
  return { v: AFFECT_VERSION, t: now, tension: BASE.tension, relief: BASE.relief, arousal: BASE.arousal,
    danger: null,        // 進行中の危険エピソード { id, startAt, lastSeenAt, lastHurtAt, cause, ownerHurt, selfHurt, ownerLow, peakTension }
    seen: {},            // 処理済み出来事キー → 時刻 (重複処理防止)
    episodes: [],        // 共有した出来事の記憶
    utter: [],           // 発話履歴 { at, intent, key, text }
    pending: [],         // 話題候補 { topic, at, notBefore, until, data }
    gazeUntil: 0, gazeKind: null, lastSayAt: 0, seq: 0,
    prevOwnerHp: null, prevHomeFar: null };
}

// --- 連続部分: 目標値への指数緩和。dt を細かく刻んでも粗く刻んでも同じ結果になる (厳密解) ---
function relax(x, target, tauSec, dtSec) { if (!(dtSec > 0)) return x; return target + (x - target) * Math.exp(-dtSec / tauSec); }

// 観測から「今の目標値」を決める (加算でなく目標)。obs は buildContext 由来の観測値だけ。
export function targets(obs) {
  const vis = num(obs?.visibleHostiles, 0) > 0, ownerNear = num(obs?.ownerDist, 999) <= 8, home = !!obs?.atHome;
  const near = num(obs?.visibleNearestDist, 999);
  let tension = BASE.tension, relief = BASE.relief, arousal = BASE.arousal;
  if (vis) { tension = near <= 6 ? 0.75 : 0.5; relief = 0.2; arousal = near <= 6 ? 0.85 : 0.6; if (obs?.ownerTargeted) { tension = Math.max(tension, 0.8); arousal = 0.9; } }
  else { if (ownerNear) relief = 0.65; if (home) relief = Math.max(relief, 0.7); if (num(obs?.ownerHpPct, 1) <= 0.3) { tension = 0.45; relief = Math.min(relief, 0.35); } }
  return { tension, relief, arousal, vis, ownerNear };
}

// 時間を進める。dt は実時間差から計算するので、tick 間隔が変わっても同じ結果。
export function advance(a, now, obs) {
  if (!a) return a;
  const dt = Math.max(0, Math.min(3600, (now - num(a.t, now)) / 1000)); a.t = now;
  if (dt <= 0) return a;
  const tg = targets(obs || {});
  const tauT = tg.tension > a.tension ? TAU.tensionRise : (tg.ownerNear && !tg.vis ? TAU.tensionBuffered : TAU.tensionAlone);
  a.tension = clamp01(relax(a.tension, tg.tension, tauT, dt));
  a.relief = clamp01(relax(a.relief, tg.relief, tg.relief < a.relief ? TAU.reliefFall : TAU.relief, dt));
  a.arousal = clamp01(relax(a.arousal, tg.arousal, tg.arousal > a.arousal ? TAU.arousalRise : TAU.arousal, dt));
  return a;
}

// 衝撃 (出来事の辺でだけ)。飽和形なので何度来ても 1 を超えない。
function bump(a, key, amt) { if (amt >= 0) a[key] = clamp01(a[key] + amt * (1 - a[key])); else a[key] = clamp01(a[key] + amt * a[key]); }

// 出来事の評価 (EMA 風の簡略 appraisal): desirability (主人/自分にとって良いか) と relevance で衝撃量を決める。
const APPRAISAL = {
  danger_seen:  { tension: 0.25, arousal: 0.3, relief: -0.2 },
  self_hurt:    { tension: 0.3, arousal: 0.35, relief: -0.25 },
  owner_hurt:   { tension: 0.4, arousal: 0.4, relief: -0.35 },
  owner_low:    { tension: 0.35, arousal: 0.3, relief: -0.3 },
  danger_clear: { relief: 0.35, arousal: -0.25 },          // 緊張は直接下げない (時間と主人の存在で下がる)
  task_success: { relief: 0.2, arousal: 0.1 },
  task_fail:    { relief: -0.1, arousal: 0.05 },
  home_return:  { relief: 0.3, tension: -0.15, arousal: -0.15 },
};

// 出来事を1件取り込む。key が同じ出来事は1回しか処理しない (重複防止)。戻り値: 処理したか。
export function noteEvent(a, ev, now) {
  try {
    if (!a || !ev || !ev.kind || !ev.key) return false;
    for (const [k, t] of Object.entries(a.seen)) if (now - t > SEEN_TTL_MS) delete a.seen[k];
    if (a.seen[ev.key] != null) return false;
    a.seen[ev.key] = now;
    const ap = APPRAISAL[ev.kind]; if (ap) for (const [k, d] of Object.entries(ap)) bump(a, k, d);
    const cause = typeof ev.cause === "string" && ev.cause ? ev.cause : null; // 見えていた時だけ入る
    const d = a.danger;
    if (ev.kind === "danger_seen" || ev.kind === "self_hurt" || ev.kind === "owner_hurt" || ev.kind === "owner_low") {
      if (!d) a.danger = { id: `d${++a.seq}`, startAt: now, lastSeenAt: now, lastHurtAt: ev.kind === "danger_seen" ? 0 : now, cause, ownerHurt: ev.kind === "owner_hurt", ownerLow: ev.kind === "owner_low", selfHurt: ev.kind === "self_hurt", peakTension: a.tension };
      else { if (cause && !d.cause) d.cause = cause; if (ev.kind !== "danger_seen") d.lastHurtAt = now; if (ev.kind === "owner_hurt") d.ownerHurt = true; if (ev.kind === "owner_low") d.ownerLow = true; if (ev.kind === "self_hurt") d.selfHurt = true; d.lastSeenAt = Math.max(d.lastSeenAt, ev.kind === "danger_seen" ? now : d.lastSeenAt); d.peakTension = Math.max(d.peakTension, a.tension); }
      // 関連する場面: 未参照の「主人が危なかった」記憶と同じ種類の危険が見えた / 主人がまた危ない
      const rel = relatedEpisode(a, ev, now);
      if (rel) queue(a, { topic: "recall", at: now, notBefore: now, until: now + 15000, data: { ep: rel.id, cause: rel.cause && rel.cause === cause ? cause : null } });
      if ((ev.kind === "owner_hurt" || ev.kind === "owner_low") && ev.visible) queue(a, { topic: "warn_owner", at: now, notBefore: now, until: now + 4000, data: { cause } });
    }
    if (ev.kind === "danger_clear" && d) {
      const ep = { id: d.id, kind: d.ownerHurt || d.ownerLow ? "owner_risk" : d.selfHurt ? "self_hurt" : "danger", at: now, startAt: d.startAt, cause: d.cause, ownerHurt: d.ownerHurt, ownerLow: d.ownerLow, selfHurt: d.selfHurt, peak: Number(d.peakTension.toFixed(2)), referenced: false };
      remember(a, ep); a.danger = null;
      // 安全確認は「本当に危なかった」時だけ (敵を見ただけでは言わない)
      if (ep.ownerHurt || ep.ownerLow || ep.selfHurt || ep.peak >= 0.6) queue(a, { topic: "check_safe", at: now, notBefore: now + 1500, until: now + 20000, data: { ep: ep.id, cause: ep.cause, ownerHurt: ep.ownerHurt || ep.ownerLow, selfHurt: ep.selfHurt } });
    }
    if (ev.kind === "home_return") {
      remember(a, { id: `h${++a.seq}`, kind: "home_return", at: now, referenced: true });
      const rel = a.episodes.find((e) => e.kind === "owner_risk" && !e.referenced && now - e.at < 30 * 60 * 1000);
      if (rel) queue(a, { topic: "recall", at: now, notBefore: now + 2000, until: now + 30000, data: { ep: rel.id, cause: null, home: true } });
    }
    if (ev.kind === "task_success" || ev.kind === "task_fail") remember(a, { id: `t${++a.seq}`, kind: ev.kind, at: now, referenced: true });
    return true;
  } catch { return false; }
}

function remember(a, ep) { a.episodes.push(ep); a.episodes = a.episodes.filter((e) => !(ep.at - e.at > EPISODE_TTL_MS)).slice(-EPISODE_MAX); }
function queue(a, p) { if (a.pending.some((x) => x.topic === p.topic && (x.data?.ep ?? null) === (p.data?.ep ?? null))) return; a.pending.push(p); if (a.pending.length > 6) a.pending.shift(); }

export function relatedEpisode(a, ev, now) {
  const cause = ev.cause || null;
  for (let i = a.episodes.length - 1; i >= 0; i--) {
    const e = a.episodes[i];
    if (e.kind !== "owner_risk" || e.referenced || now - e.at > 30 * 60 * 1000 || now - e.at < 20000) continue;
    if ((ev.kind === "owner_hurt" || ev.kind === "owner_low")) return e;                // 主人がまた危ない
    if (ev.kind === "danger_seen" && cause && e.cause && cause === e.cause) return e;   // 同じ種類の敵が見えた (両方見えていた時だけ)
  }
  return null;
}

// 観測の辺から出来事を作る (呼び出し側の毎 tick 入力 → 出来事)。持続状況は出来事にしない。
// obs: { visibleHostiles, visibleNearestDist, visibleCause, ownerTargeted, selfHurtAt, ownerHpPct, ownerDist, atHome, homeDist }
export function observe(a, obs, now) {
  const evs = [];
  try {
    const vis = num(obs?.visibleHostiles, 0) > 0, cause = vis && typeof obs?.visibleCause === "string" ? obs.visibleCause : null;
    if (vis) { if (!a.danger) evs.push({ kind: "danger_seen", key: `seen:${a.seq + 1}`, cause, visible: true }); else { a.danger.lastSeenAt = now; if (cause && !a.danger.cause) a.danger.cause = cause; } }
    if (num(obs?.selfHurtAt, 0) > 0) evs.push({ kind: "self_hurt", key: `self:${obs.selfHurtAt}`, cause, visible: vis });
    const hp = num(obs?.ownerHpPct, null);
    if (hp != null && a.prevOwnerHp != null) {
      if (hp < a.prevOwnerHp - 0.04) evs.push({ kind: "owner_hurt", key: `oh:${Math.round(now / 500)}`, cause, visible: vis });
      if (hp <= 0.3 && a.prevOwnerHp > 0.3) evs.push({ kind: "owner_low", key: `ol:${Math.round(now / 500)}`, cause, visible: vis });
    }
    if (hp != null) a.prevOwnerHp = hp;
    const d = a.danger;
    if (d && !vis && now - Math.max(d.lastSeenAt, d.lastHurtAt || 0) >= CLEAR_QUIET_MS) evs.push({ kind: "danger_clear", key: `clear:${d.id}` });
    const far = num(obs?.homeDist, null);
    if (far != null) { if (a.prevHomeFar === true && far <= 4) evs.push({ kind: "home_return", key: `home:${Math.round(now / 10000)}` }); if (far >= 32) a.prevHomeFar = true; else if (far <= 4) a.prevHomeFar = false; }
    for (const e of evs) noteEvent(a, e, now);
  } catch {}
  return evs;
}

// --- 表出 (Kismet 風): 状態 → 文の長さ・発話間隔・視線 ---
export function expression(a) {
  const T = num(a?.tension, BASE.tension), S = num(a?.relief, BASE.relief), A = num(a?.arousal, BASE.arousal);
  return {
    length: T >= 0.6 ? "short" : A <= 0.25 ? "short" : "normal",   // 緊張していると短く切る
    pause: S >= 0.5 && T >= 0.3,                                    // 緊張が残ったまま安心が戻る → 「……」が入る
    gapMs: Math.round(SAY_GAP_MS * (A >= 0.7 ? 0.6 : A <= 0.25 ? 1.6 : 1)), // 覚醒度が高いと間隔が詰まり、低いと黙りがち
    lingering: T >= 0.3,                                            // 危険の余韻
  };
}

// --- 発話計画: 話題選択 → 伝達意図 → 表現選択 ---
// ctx: { now, chatAgoMs, lastAnySayAgoMs, questionOpen, bond, names: (typeId)=>表示名|null, rng }
const INTENT_OF = { warn_owner: "direct", check_safe: "reassure", recall: "reflect" };
const PRIORITY = { warn_owner: 3, check_safe: 2, recall: 1 };
export function planUtterance(a, ctx) {
  try {
    const now = num(ctx?.now, 0); const rng = typeof ctx?.rng === "function" ? ctx.rng : () => 0;
    a.pending = a.pending.filter((p) => now <= p.until);
    if (!a.pending.length) return null;
    // 優先: 主人の発話・質問の直後、他の発話の直後は黙る (警告だけは会話の直後でも、他の発話の直後でなければ言う)
    const ex = expression(a);
    const quietOk = (p) => {
      if (num(ctx?.lastAnySayAgoMs, 1e9) < 4000) return false;
      if (p.topic === "warn_owner") return true;
      if (a.lastSayAt && now - a.lastSayAt < 4000) return false; // 自分の警告の直後に重ねない
      if (ctx?.questionOpen || num(ctx?.chatAgoMs, 1e9) < CHAT_YIELD_MS) return false;
      return a.lastSoftSayAt == null || now - num(a.lastSoftSayAt, 0) >= ex.gapMs; // 間隔は「警告以外」同士で数える (警告のすぐ後の安全確認は自然)
    };
    const ready = a.pending.filter((p) => now >= p.notBefore && quietOk(p)).sort((x, y) => PRIORITY[y.topic] - PRIORITY[x.topic]);
    // 危険が続いている間は安全確認しない / 振り返りは危険の最中にしない (警告が先)
    const cand = ready.find((p) => (p.topic !== "check_safe" || !a.danger) && (p.topic !== "recall" || !a.danger || p.data?.cause));
    if (!cand) return null;
    const intent = INTENT_OF[cand.topic];
    const text = realize(a, cand, intent, ex, ctx, rng);
    a.pending = a.pending.filter((p) => p !== cand);
    if (!text) return null;
    return { topic: cand.topic, intent, text, ep: cand.data?.ep ?? null, gaze: cand.topic === "warn_owner" || cand.topic === "check_safe" ? "owner_face" : null };
  } catch { return null; }
}

// 表現選択。原因が分からなければ名指ししない。同じ文・同じ意図×同じ記憶は繰り返さない。
export const EXPRESSIONS = {
  warn_owner: {
    short: ["下がって。今は、こちらへ", "下がってください", "こちらへ。前に出ないで"],
    named: ["{enemy}です。下がって", "{enemy}の前に出ないで。こちらへ"],
  },
  check_safe: {
    owner: ["無事ですね", "……無事ですね", "怪我、浅いといいのですが", "もう大丈夫です。……あなたは"],
    self: ["私は平気です。少し、削られただけです", "大丈夫です。動けます"],
    plain: ["静かになりました", "いなくなりました。……周りは、私が見ておきます"],
    named: ["{enemy}は、もういません"],
  },
  recall: {
    plain: ["さっきは、少し無茶でした", "さっきのこと、覚えています。今度は無理をしないでください", "前にも、こういう場面がありました"],
    named: ["また{enemy}です。さっきのようには、させません", "{enemy}。……さっきの続きは、させません"],
    home: ["帰ってきました。……さっきは、少し無茶でしたね", "ここなら安全です。さっきのは、少し肝が冷えました"],
  },
};
const stripPause = (t) => String(t || "").replace(/^……/, "");
export function realize(a, p, intent, ex, ctx, rng) {
  const names = typeof ctx?.names === "function" ? ctx.names : () => null;
  const enemy = p.data?.cause ? names(p.data.cause) : null; // 見えていた原因で、名前が分かる時だけ
  const E = EXPRESSIONS[p.topic]; if (!E) return null;
  let pool;
  if (p.topic === "warn_owner") pool = enemy && ex.length !== "short" ? [...E.named, ...E.short] : E.short;
  else if (p.topic === "check_safe") pool = p.data?.ownerHurt ? E.owner : p.data?.selfHurt ? E.self : enemy ? [...E.named, ...E.plain] : E.plain;
  else pool = p.data?.home ? E.home : enemy ? E.named : E.plain;
  const recent = new Set(a.utter.filter((u) => num(ctx?.now, 0) - u.at < 10 * 60 * 1000).map((u) => stripPause(u.text)));
  if (p.data?.ep && a.utter.some((u) => u.intent === intent && u.ep === p.data.ep)) return null; // 同じ記憶について同じ意図で2度言わない
  let opts = pool.map((t) => t.replace("{enemy}", enemy || "")).filter((t) => !t.includes("{enemy}") && !recent.has(stripPause(t)));
  if (!opts.length) return null;
  if (ex.length === "short") { const s = opts.filter((t) => t.length <= 14); if (s.length) opts = s; }
  let text = opts[Math.floor(num(rng(), 0) * opts.length) % opts.length];
  if (ex.pause && intent === "reassure" && !text.includes("……")) text = `……${text}`; // 余韻の間は安全確認にだけ
  return text;
}

// 発話したことを記録 (実際に送れた時だけ呼ぶ)。参照した記憶は「言及済み」にする。
export function noteSaid(a, u, now) {
  try {
    a.utter.push({ at: now, intent: u.intent, topic: u.topic, ep: u.ep ?? null, text: u.text }); a.utter = a.utter.slice(-UTTER_MAX);
    a.lastSayAt = now; if (u.intent !== "direct") a.lastSoftSayAt = now;
    if (u.ep) { const e = a.episodes.find((x) => x.id === u.ep); if (e && u.intent === "reflect") e.referenced = true; }
    if (u.gaze) { a.gazeKind = u.gaze; a.gazeUntil = now + 2500; }
  } catch {}
}

export function gazeHint(a, now) { return a && now < num(a.gazeUntil, 0) ? a.gazeKind : null; }

// --- 保存・再読込 ---
export function serializeAffect(a) {
  try { return JSON.stringify({ v: AFFECT_VERSION, t: a.t, tension: +a.tension.toFixed(4), relief: +a.relief.toFixed(4), arousal: +a.arousal.toFixed(4), danger: a.danger, episodes: a.episodes, utter: a.utter.slice(-12), seq: a.seq, lastSayAt: a.lastSayAt, lastSoftSayAt: a.lastSoftSayAt ?? null, prevHomeFar: a.prevHomeFar }); } catch { return ""; }
}
export function restoreAffect(raw, now) {
  const a = createAffect(now);
  try {
    const d = JSON.parse(raw || "null"); if (!d || d.v !== AFFECT_VERSION) return a;
    a.t = num(d.t, now); a.tension = clamp01(num(d.tension, BASE.tension)); a.relief = clamp01(num(d.relief, BASE.relief)); a.arousal = clamp01(num(d.arousal, BASE.arousal));
    a.episodes = Array.isArray(d.episodes) ? d.episodes.filter((e) => e && typeof e.id === "string" && now - num(e.at, 0) <= EPISODE_TTL_MS).slice(-EPISODE_MAX) : [];
    a.utter = Array.isArray(d.utter) ? d.utter.slice(-UTTER_MAX) : []; a.seq = num(d.seq, 0); a.lastSayAt = num(d.lastSayAt, 0); a.lastSoftSayAt = d.lastSoftSayAt ?? null; a.prevHomeFar = d.prevHomeFar ?? null;
    // 再読込時、進行中だった危険は「観測が途切れた」ので持ち越さない (見えていない敵を前提にしない)。記憶にだけ残す。
    if (d.danger && typeof d.danger.id === "string" && now - num(d.danger.lastSeenAt, 0) <= EPISODE_TTL_MS) remember(a, { id: d.danger.id, kind: d.danger.ownerHurt || d.danger.ownerLow ? "owner_risk" : d.danger.selfHurt ? "self_hurt" : "danger", at: num(d.danger.lastSeenAt, now), cause: d.danger.cause || null, ownerHurt: !!d.danger.ownerHurt, ownerLow: !!d.danger.ownerLow, selfHurt: !!d.danger.selfHurt, peak: num(d.danger.peakTension, 0), referenced: false });
    advance(a, now, {}); // 離れていた時間ぶん、基準値へ戻す
  } catch {}
  return a;
}
