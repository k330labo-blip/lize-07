// cave_ore_watch_math.js — v0.5.380 洞窟の鉱石目標まわりの純粋核 (VIS-380 / ORE-RESTART-LOOP-01 / ORE-STICKY-01 /
// ORE-CLUSTER-01 / ORE-UNREACH-AGG-01)。根拠: work-v379 の ANALYSIS (chosen→collect の落ち) と CODE_INVESTIGATION §7〜§8。
// 副作用なし (@minecraft・Date・乱数を読まない。時刻は引数)。main.js が観測済みの値だけを渡す。
//   - 作業スナップショット (VIS-380): goal 単位のカウンタと、降格イベントに載せる集計
//   - work:start 反復の検出 (閾値 RESTART_LOOP_MAX は校正値)
//   - 目標の粘着性の判定 (接近中・到達保持中の鉱石目標を別の鉱石で即差し替えない)
//   - 鉱石クラスタ (観測済みの同種鉱石の連結成分。未観測セルは推測で含めない)
//   - 到達不能台帳 (クラスタ単位・TTL・観測根拠の変化で失効)

// 校正値 (据え置きの停滞見張り CAVE_ORE_STALL_MS=60000 とは独立)。
//   RESTART_LOOP_MAX  同一 goal・同一セルへの work:start 発行回数がこれを超えたら反復ループとみなす。
//                     成功 40 件は中央値 1・最大 2 回 (379 分析)、反復亜型は 47・49 回。5 は「成功の最大の 2 倍超」の目安。
//   CLUSTER_MAX       クラスタ 1 件に含める最大セル数 (暴走防止。観測済み鉱石の部分集合なので通常は数件)
//   UNREACH_TTL_MS    到達不能記録の上限寿命。rejectCaveOre の作業 ban (300 秒) と揃える
//   UNREACH_MAX       台帳の最大件数 (古い順に捨てる)
//   GATE_LABEL_MAX    gateWhy の異なるラベルの最大数 (超過分は "other" へ)
export const ORE_WATCH = Object.freeze({ RESTART_LOOP_MAX: 5, CLUSTER_MAX: 64, UNREACH_TTL_MS: 300000, UNREACH_TTL_HITS_MAX: 3, UNREACH_MAX: 16, GATE_LABEL_MAX: 12 }); // UNREACH_TTL_HITS_MAX (v0.5.383): 繰り返し到達不能のクラスタの TTL を最大何倍まで延ばすか (3 = 15 分。それ以上は延ばさない)

const K = (x, y, z) => `${x},${y},${z}`;
export const oreCellKey = (c) => (c ? K(Math.floor(c.x), Math.floor(c.y), Math.floor(c.z)) : null);
const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const BREAK_FIELDS = ["breakStarted", "breakDone", "breakTimeout", "breakAbandoned"];

function cloneStats(s) {
  if (!s || typeof s !== "object") return null;
  const o = {};
  for (const f of BREAK_FIELDS) o[f] = Number(s[f]) || 0;
  o.breakUnavailable = { ...(s.breakUnavailable || {}) };
  return o;
}

// ---- 作業スナップショット (goal 単位) ----
export function createOreWatch(goal, now, bodyStats = null) {
  const key = oreCellKey(goal && goal.cell);
  return { key, typeId: (goal && goal.typeId) || null, since: now, starts: 0, cellStarts: 0, loop: false, loopAt: null, dropWhy: { danger: 0, type_mismatch: 0 }, gateWhy: {}, runs: 0, bodyBase: cloneStats(bodyStats) };
}
// 作業 (r.work 形: {loc, main?}) がこの goal セルを対象にしているか (自身または主対象)
export function workTargetsGoal(watch, work) {
  if (!watch || !work) return false;
  const own = work.loc ? oreCellKey(work.loc) : null;
  const main = work.main && work.main.loc ? oreCellKey(work.main.loc) : null;
  return own === watch.key || main === watch.key;
}
// work:start の発行を数える。cell/main は "x,y,z" 文字列 (EV と同じ形)。戻り値: 閾値を初めて超えた時だけ true
export function noteWorkStart(watch, { cell = null, main = null } = {}, now = 0) {
  if (!watch || !watch.key) return false;
  if (cell !== watch.key && main !== watch.key) return false;
  watch.starts++;
  if (cell === watch.key) watch.cellStarts++;
  if (!watch.loop && watch.cellStarts > ORE_WATCH.RESTART_LOOP_MAX) { watch.loop = true; watch.loopAt = now; return true; }
  return false;
}
export function noteWorkDrop(watch, why) {
  if (!watch) return;
  // v0.5.381 (A2): 理由 replaced = 別作業に無言で差し替えられた、を足す。
  // 既存の 2 理由 (danger / type_mismatch) は初期値 0 のまま、replaced は初めて起きた時だけキーが現れる (降格イベントの形を広げない)。
  const k = why === "danger" || why === "replaced" ? why : "type_mismatch";
  watch.dropWhy[k] = (watch.dropWhy[k] || 0) + 1;
}
// v0.5.381 (A1): セッション所有の鉱石作業があるため leg (螺旋・ブランチ) が掘削発行を見送った回数
export function noteLegDefer(watch) { if (!watch) return 0; watch.legDeferred = (watch.legDeferred || 0) + 1; return watch.legDeferred; }
// v0.5.381 (B4): 到達保持が成立する前の作業発行の見送り (kind=defer) と、保持前の hold を停滞信号へ算入しなかった回数 (kind=hold, why=ゲート理由)。
// 保持ゼロ・掘削開始ゼロのまま hold が積まれた形 (形C) を、降格スナップショットで区別できるようにする。
export function notePreReach(watch, kind, why = null, now = 0) {
  if (!watch) return 0;
  const p = watch.preReach || (watch.preReach = { defers: 0, holds: 0, drops: 0, why: {}, firstAt: now });
  if (kind === "defer") p.defers++; else if (kind === "drop") p.drops++; else p.holds++;
  if (why) { const w = String(why); if (w in p.why || Object.keys(p.why).length < ORE_WATCH.GATE_LABEL_MAX) p.why[w] = (p.why[w] || 0) + 1; else p.why.other = (p.why.other || 0) + 1; }
  return p.defers + p.holds + p.drops;
}
export function gateLabel(gate) {
  if (!gate || !gate.action) return "none";
  if (gate.action === "hold") return `hold:${gate.why || "?"}`;
  return String(gate.action);
}
export function noteWorkGate(watch, gate) {
  if (!watch) return;
  let l = gateLabel(gate);
  if (!(l in watch.gateWhy) && Object.keys(watch.gateWhy).length >= ORE_WATCH.GATE_LABEL_MAX) l = "other";
  watch.gateWhy[l] = (watch.gateWhy[l] || 0) + 1;
  // v0.5.382 (VIS-B382-2, DIGFIRST-CELL-01): dig_first は遮蔽セル単位でも数える (lazy。異なるキーの上限は GATE_LABEL_MAX、超過分は "other")
  if (gate && gate.action === "dig_first" && gate.cell) {
    const df = watch.digFirst || (watch.digFirst = {});
    let ck = oreCellKey(gate.cell);
    if (!(ck in df) && Object.keys(df).length >= ORE_WATCH.GATE_LABEL_MAX) ck = "other";
    df[ck] = (df[ck] || 0) + 1;
  }
}
// v0.5.386 (VIS-386): hold:self_support の内訳 (lazy)。kind = "main" | "child"、cell = 作業セル、feet = ゲート評価時の足元、
// restoreLeft = その時点の主対象への戻し予算の残り (最小値を保持)。pairs の異なるキーは GATE_LABEL_MAX まで、超過は "other"
export function noteWorkGateSupport(watch, { kind = "main", cell = null, feet = null, restoreLeft = null } = {}) {
  if (!watch) return;
  const s = watch.support || (watch.support = { byKind: { main: 0, child: 0 }, pairs: {}, restoreLeft: null });
  s.byKind[kind === "child" ? "child" : "main"]++;
  let k = `${oreCellKey(cell)}>${oreCellKey(feet)}`;
  if (!(k in s.pairs) && Object.keys(s.pairs).length >= ORE_WATCH.GATE_LABEL_MAX) k = "other";
  s.pairs[k] = (s.pairs[k] || 0) + 1;
  if (Number.isFinite(restoreLeft)) s.restoreLeft = s.restoreLeft == null ? restoreLeft : Math.min(s.restoreLeft, restoreLeft);
}
// v0.5.382 (VIS-B382-2): dig_first 子作業のセルの破壊完了を数える (lazy)
export function noteChildBreakDone(watch, cellKey) {
  if (!watch || !cellKey) return 0;
  const cd = watch.childDone || (watch.childDone = {});
  let k = String(cellKey);
  if (!(k in cd) && Object.keys(cd).length >= ORE_WATCH.GATE_LABEL_MAX) k = "other";
  cd[k] = (cd[k] || 0) + 1;
  return cd[k];
}
// v0.5.382 (VIS-B382-1, MISMATCH-DROP-DETAIL-01): tickWork の型照合 drop の内訳。kind: "self" | "child" | "read_fail"。
// watch.mismatch は初めて起きた時だけ作る (起きていない時はスナップショットの形を変えない)
export function noteWorkMismatch(watch, kind) {
  if (!watch) return;
  const m = watch.mismatch || (watch.mismatch = { self: 0, child: 0, readFail: 0 });
  if (kind === "self") m.self++; else if (kind === "child") m.child++; else m.readFail++;
}
// v0.5.382 (STALL-PROGRESS-01): 停滞判定へ取り込む作業進捗。breaks = 目標期間中の身体破壊完了の増分 (子作業の完了も載る) / digs = ゲートの dig 回答の累計 / left = 目標を対象とする作業の残り (無ければ null)
export function oreProgressOf(watch, bodyStats, work) {
  if (!watch) return { breaks: 0, digs: 0, left: null };
  const breaks = bodyBreakDelta(watch.bodyBase, bodyStats).breakDone || 0;
  const digs = (watch.gateWhy && watch.gateWhy.dig) || 0;
  const left = work && workTargetsGoal(watch, work) && Number.isFinite(work.left) ? work.left : null;
  return { breaks, digs, left };
}
// 進捗が前進したか。prev が無ければ false (初期化は進捗と数えない)
export function oreProgressAdvanced(prev, cur) {
  if (!prev || !cur) return false;
  return cur.breaks > prev.breaks || cur.digs > prev.digs || (prev.left != null && cur.left != null && cur.left < prev.left);
}
export function noteWorkRun(watch) { if (watch) watch.runs++; }
// r.bodyActionStats の goal 期間中の増分 (0 は省く)
export function bodyBreakDelta(base, cur) {
  const out = {};
  if (!cur || typeof cur !== "object") return out;
  const b = base || {};
  for (const f of BREAK_FIELDS) { const d = (Number(cur[f]) || 0) - (Number(b[f]) || 0); if (d > 0) out[f] = d; }
  const un = {}, bu = b.breakUnavailable || {}, cu = cur.breakUnavailable || {};
  for (const k of Object.keys(cu)) { const d = (Number(cu[k]) || 0) - (Number(bu[k]) || 0); if (d > 0) un[k] = d; }
  if (Object.keys(un).length) out.breakUnavailable = un;
  return out;
}
// 降格イベントに載せるスナップショット (降格にだけ付ける。毎 tick は出さない)
export function oreWatchSnapshot(watch, { work = null, bodyStats = null, distNow = null, distMin = null, now = 0 } = {}) {
  if (!watch) return null;
  let workLeft = null;
  if (work && work.loc) workLeft = { cell: oreCellKey(work.loc), left: Number.isFinite(work.left) ? work.left : null, main: work.main && work.main.loc ? oreCellKey(work.main.loc) : null };
  return {
    workStarts: watch.starts, cellStarts: watch.cellStarts,
    dropWhy: { ...watch.dropWhy }, workLeft, gateWhy: { ...watch.gateWhy },
    bodyBreak: bodyBreakDelta(watch.bodyBase, bodyStats),
    distMin: r1(distMin), distNow: r1(distNow), tickWorkRuns: watch.runs, ageMs: Math.max(0, Math.round(now - (watch.since || now))),
    ...(watch.legDeferred ? { legDeferred: watch.legDeferred } : {}),
    ...(watch.support ? { support: { byKind: { ...watch.support.byKind }, pairs: { ...watch.support.pairs }, restoreLeft: watch.support.restoreLeft } } : {}),
    ...(watch.mismatch ? { mismatch: { ...watch.mismatch } } : {}),
    ...(watch.digFirst && Object.keys(watch.digFirst).length ? { digFirst: { ...watch.digFirst } } : {}),
    ...(watch.childDone && Object.keys(watch.childDone).length ? { childDone: { ...watch.childDone } } : {}),
    ...(watch.preReach ? { preReach: { defers: watch.preReach.defers, holds: watch.preReach.holds, drops: watch.preReach.drops || 0, why: { ...watch.preReach.why }, noDig: Object.keys(bodyBreakDelta(watch.bodyBase, bodyStats)).length === 0 ? 1 : 0 } } : {}),
  };
}

// ---- 鉱石クラスタ ----
// ores: 観測済みの鉱石の一覧 ({x,y,z,typeId})。cell と同種で 26 近傍に連なる成分を返す (cell 自身は ores に無くても含める)。
// 観測済みの一覧にあるセルだけで作る: 一覧に無いセルは含めない (UNKNOWN を鉱石とは言わない)。
export function oreCluster(cell, typeId, ores, max = ORE_WATCH.CLUSTER_MAX) {
  const start = { x: Math.floor(cell.x), y: Math.floor(cell.y), z: Math.floor(cell.z) };
  const pool = new Map();
  for (const o of ores || []) { if (!o || (typeId && o.typeId !== typeId)) continue; pool.set(K(o.x, o.y, o.z), o); }
  const sk = K(start.x, start.y, start.z);
  const seen = new Set([sk]); const out = [start]; const q = [start];
  let truncated = false;
  while (q.length) {
    const c = q.shift();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      if (!dx && !dy && !dz) continue;
      const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz }, nk = K(n.x, n.y, n.z);
      if (seen.has(nk) || !pool.has(nk)) continue;
      if (out.length >= max) { truncated = true; continue; }
      seen.add(nk); out.push(n); q.push(n);
    }
  }
  return { cells: out.map((c) => K(c.x, c.y, c.z)), list: out, truncated };
}

// ---- 到達不能台帳 (クラスタ単位・TTL・観測根拠で失効) ----
export function createUnreachLedger() { return { entries: [], seq: 0 }; }
// 根拠の署名: 各セルの 6 近傍のうち観測済み (非 null) の数の総和。未観測空間が観測されると増えて署名が変わる。
// observedAt は既存の観測空間の読み (UNKNOWN は null)。広域走査ではない (クラスタ × 6 近傍)。
export function unreachBasis(cellKeys, observedAt) {
  let n = 0;
  for (const k of cellKeys || []) {
    const [x, y, z] = k.split(",").map(Number);
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { let id = null; try { id = observedAt(x + dx, y + dy, z + dz); } catch {} if (id != null) n++; }
  }
  return n;
}
export function recordUnreach(ledger, { cells, typeId = null, basis = 0, now = 0, reason = null } = {}) {
  if (!ledger || !cells || !cells.length) return null;
  const set = new Set(cells);
  // 既存エントリと重なるなら置き換える (同じクラスタの再記録で件数が増えない)
  // UNREACH-LEARN-01 (v0.5.383): 同じクラスタの再記録は hits を引き継いで数える (繰り返し到達不能だった事実を TTL へ反映する)
  let hits = 0; for (const o of ledger.entries) if (o.cells.some((c) => set.has(c))) hits = Math.max(hits, o.hits || 1);
  ledger.entries = ledger.entries.filter((e) => !e.cells.some((c) => set.has(c)));
  const e = { id: ++ledger.seq, cells: [...set], typeId, basis, at: now, reason, hits: hits + 1 };
  ledger.entries.push(e);
  while (ledger.entries.length > ORE_WATCH.UNREACH_MAX) ledger.entries.shift();
  return e;
}
// 有効な記録のセルを skip 形 ({key:true}) で返す。TTL 超過・根拠の変化は失効させて消す (basisOf(cells) は現在の署名)。
// UNREACH-LEARN-01 (v0.5.383): ledger はエピソードを跨いで保持される。TTL は基本 300 秒 (rejectCaveOre の作業 ban と同じ) を、繰り返し到達不能だった
// クラスタ (hits) に限り最大 UNREACH_TTL_HITS_MAX 倍まで延ばす (無期限の粘着はしない)。観測による失効は従来どおり (basis_changed) に加え、
// changedOf(cells) が true (クラスタのセルが今は鉱石でないと観測された = 地形変化 / 掘り尽くし) なら "cell_changed" で外す。
export function activeUnreach(ledger, now, basisOf, ttl = ORE_WATCH.UNREACH_TTL_MS, changedOf = null) {
  const skip = {}; const expired = [];
  if (!ledger || !ledger.entries.length) return { skip, expired };
  const keep = [];
  for (const e of ledger.entries) {
    let why = null;
    const life = ttl * Math.max(1, Math.min(e.hits || 1, ORE_WATCH.UNREACH_TTL_HITS_MAX));
    if (now - e.at > life) why = "ttl";
    else { let b = e.basis; try { b = basisOf(e.cells); } catch {} if (b !== e.basis) why = "basis_changed"; else if (changedOf) { let ch = false; try { ch = changedOf(e.cells) === true; } catch {} if (ch) why = "cell_changed"; } }
    if (why) expired.push({ id: e.id, why, n: e.cells.length, typeId: e.typeId }); else { keep.push(e); for (const c of e.cells) skip[c] = true; }
  }
  ledger.entries = keep;
  return { skip, expired };
}
// skip の合成 (台帳が空なら元の参照をそのまま返す = 余計な確保をしない)
export function mergeSkip(base, extra) {
  if (!extra) return base;
  let any = false; for (const _k in extra) { any = true; break; }
  return any ? { ...base, ...extra } : base;
}

// ---- 目標の粘着性 ----
// cur: 現在の鉱石目標 / next: 再走査が選んだ目標。held: 現在の目標が接近中 (running) または到達保持中 (arrived かつ oreHoldValid)。
// curSkipped: 現在の目標のセルが skip 済みか / curWanted: 対象種か。戻り値:
//   { keep:true, why }       現在の目標を保つ (差し替えない)
//   { keep:false, replace:{...} }  差し替える。旧目標が接近要求を持っていたなら approach:cancelled (goal_changed) 相当を残すための材料
//   { keep:false, replace:null }   差し替えにならない (同じセル・旧目標が鉱石でない等)
export function stickyOreDecision({ cur = null, next = null, held = null, curSkipped = false, curWanted = true, hadRequest = false } = {}) {
  if (!cur || cur.kind !== "ore" || !cur.cell || !next || !next.cell) return { keep: false, replace: null };
  const ck = oreCellKey(cur.cell), nk = oreCellKey(next.cell);
  if (next.kind === "ore" && ck === nk) return { keep: false, replace: null };
  if (next.kind === "ore" && !curSkipped && curWanted && (held === "running" || held === "arrived" || held === "reapproach")) return { keep: true, why: held };
  return { keep: false, replace: hadRequest ? { reason: "goal_changed", from: ck, to: nk, state: held || null } : null };
}

// ---- v0.5.382 COLLECT-ONCE-01: 回収済みセルの台帳 (collect の冪等性) ----
// 異常: s381-b c11 で cave:collect が 114 件 (全て via=work) 連番で出た。collect の消費 (caveTakeCollect) は事実を 1 回で捨てるが、
// 「このセルは回収済み」という記録がどこにも残らず、観測空間が古い鉱石の信念を持ち続けるセルが再び目標化され、同じ回収が繰り返し数えられた。
// 台帳: キー = oreCellKey 形式、値 = { typeId, at, blocked }。実行時のみ (永続化しない)。時間期限は持たない。件数上限だけ (暴走防止、古い順)。
// 解除は「記録より後に、そのセルが鉱石として新しく観測された」時だけ (releaseObservedCells)。古い信念の残存は解除条件にならない。
export const COLLECT_LEDGER_MAX = 256;
export function createCollectLedger() { return { cells: {}, order: [] }; }
export function noteCollectedCell(ledger, cell, typeId = null, at = 0) {
  const k = oreCellKey(cell); if (!ledger || !k) return null;
  if (!ledger.cells[k]) ledger.order.push(k);
  const e = { typeId: typeId || null, at, blocked: 0 };
  ledger.cells[k] = e;
  while (ledger.order.length > COLLECT_LEDGER_MAX) { const old = ledger.order.shift(); delete ledger.cells[old]; }
  return e;
}
// 台帳にあるセルなら記録 (e) を返す。無ければ null
export function collectBlockedByLedger(ledger, cell) {
  const k = oreCellKey(cell); return ledger && k && ledger.cells[k] ? ledger.cells[k] : null;
}
// 再発火を遮断した事実を数える。そのセルで初めてなら first:true (EV は初回だけ)
export function noteCollectBlocked(ledger, cell) {
  const e = collectBlockedByLedger(ledger, cell); if (!e) return null;
  e.blocked++; return { first: e.blocked === 1, blocked: e.blocked, typeId: e.typeId };
}
// 目標選択へ合成する skip ({key:true})。台帳が空なら null (余計な確保をしない)
export function collectedSkip(ledger) {
  if (!ledger || !ledger.order.length) return null;
  const out = {}; for (const k of ledger.order) out[k] = true; return out;
}
// 解除: readRec(x,y,z) は観測空間の記録 ({state, typeId, lastConfirmedAt}) を返す。「記録時刻より新しく、鉱石として OBSERVED」のセルだけ外す。
// 記録が古いまま残っている (= 新しい観測が無い) セル、UNKNOWN、非鉱石は外さない。戻り値: 外したセルキーの配列
export function releaseObservedCells(ledger, readRec, isOre) {
  const out = []; if (!ledger || !ledger.order.length) return out;
  for (const k of [...ledger.order]) {
    const e = ledger.cells[k]; if (!e) continue;
    const [x, y, z] = k.split(",").map(Number); let rec = null; try { rec = readRec(x, y, z); } catch {}
    if (rec && rec.state === "OBSERVED" && typeof rec.typeId === "string" && isOre(rec.typeId) && Number.isFinite(rec.lastConfirmedAt) && rec.lastConfirmedAt > e.at) { delete ledger.cells[k]; out.push(k); }
  }
  if (out.length) ledger.order = ledger.order.filter((k) => ledger.cells[k]);
  return out;
}
// 解除 (旧経路版): 観測空間を持たない旧経路は、再走査の found.ores が今まさに読んだ鉱石 (現在の観測) だけで外す
export function releaseByFreshOres(ledger, ores) {
  const out = []; if (!ledger || !ledger.order.length || !Array.isArray(ores)) return out;
  for (const o of ores) { const k = oreCellKey(o); if (k && ledger.cells[k]) { delete ledger.cells[k]; out.push(k); } }
  if (out.length) ledger.order = ledger.order.filter((k) => ledger.cells[k]);
  return out;
}
