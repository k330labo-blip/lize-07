// dry_scan_math.js — v0.5.395 足場シーク (乾いた立ち位置の半径走査) のスライス化の純粋核。根拠は FIX_BRIEF.md (v0.5.395)。
// @minecraft を読まない。候補セルの判定 ok(x, y, z, p) は呼び出し側 (main.js) が注入する
// (main.js では accept(p) && dryStandOk(dim, x, y, z) で、findDryStand と同じ順・同じ短絡)。
//
// 走査の意味論は main.js の findDryStand / findDryStandUp と完全に同じ:
//   - 半径 rr = from..radius の正方形の外周 (max(|dx|,|dz|) == rr) を、dx 昇順・dz 昇順で 1 列ずつ見る
//   - 列の中は dys の順に見て、最初に ok になった dy をその列の候補にする (以降の dy は見ない)
//   - 距離 d = hypot(dx, dz) + |dy| * 0.5 が厳密に小さい候補だけが入れ替わる (同点は先に見つけた方)
//   - 外周 1 周を見終えて候補があればそれを返す (内側の周から順に)。radius まで無ければ null
// グループ (group) は `findDryStand(a) || findDryStand(b) || ...` の連鎖に当たる: scans を順に試し、最初に見つかった点を
// post(点) で検査する。post が偽ならそのグループは「無し」で次のグループへ (連鎖の残りの scans は試さない = 元の `||` と同じ)。
//
// スライス: step(ok, maxCols) は 1 回の呼び出しで最大 maxCols 列だけ評価し、カーソル (グループ・scan・周・列・周の最良候補) を保持して
// 次の呼び出しで続きから再開する。戻り値の state は 3 値:
//   "searching" … まだ走査中 (未確定。呼び出し側は「無い」と結論してはならない)
//   "found"     … 見つかった (point)
//   "exhausted" … 全グループを最後まで見て見つからなかった (これだけが「無い」)
// found / exhausted は確定で、以後の step は同じ結果を返す (再評価しない)。
// maxCols = Infinity なら 1 回で最後まで走査する (全量版と同じ)。0 なら何も評価せず searching (途中なら) を返す。

export const DRY_SCAN = Object.freeze({
  // 1 回の呼び出しで評価する列数の上限。v0.5.388 以前の stand_escape の既定走査 (findDryStand 半径 10 = 外周 1..10 の 440 列) と同じ。
  // その走査 1 回分は従来から毎周期の同期処理として出荷されていた費用なので、1 回の呼び出しの費用をそこまでに抑える。
  COLS_PER_CALL: 440,
  STAND_DYS: Object.freeze([0, 1, -1, 2, -2, 3]), // findDryStand の既定 dys
  UP_DYS: Object.freeze([4, 5, 6]), // findDryStandUp の dys
});

export const SCAN_SEARCHING = "searching";
export const SCAN_FOUND = "found";
export const SCAN_EXHAUSTED = "exhausted";

// findDryStand(dim, near, radius, accept, dys) の走査 1 本 (from = 1)。findDryStandUp は from = 0, dys = UP_DYS。
export function ringScan(near, radius, dys = DRY_SCAN.STAND_DYS, from = 1) {
  return { cx: Math.floor(near.x), cy: Math.floor(near.y), cz: Math.floor(near.z), radius, dys: [...dys], from };
}

export function dryScanGroup(scans, post = null) {
  return { scans: [...scans], post: typeof post === "function" ? post : null };
}

// 外周 rr の、(dx, dz) の次の列。findDryStand の二重ループ (dx 昇順 → dz 昇順、外周以外は飛ばす) と同じ順。周の終わりなら null
export function nextRingColumn(rr, dx, dz) {
  if (Math.abs(dx) === rr) { if (dz < rr) return [dx, dz + 1]; }
  else if (dz === -rr) return [dx, rr];
  return dx + 1 <= rr ? [dx + 1, -rr] : null;
}

// 外周 rr の列数 (rr = 0 は中心の 1 列)
export function ringColumnCount(rr) { return rr === 0 ? 1 : 8 * rr; }

function capOf(maxCols) {
  if (maxCols === Infinity) return Infinity;
  if (typeof maxCols !== "number" || !Number.isFinite(maxCols) || maxCols < 0) return DRY_SCAN.COLS_PER_CALL;
  return Math.floor(maxCols);
}

export function createDryScan(groups) {
  const gs = (groups || []).map((g) => (Array.isArray(g) ? dryScanGroup(g) : dryScanGroup(g.scans || [], g.post)));
  const st = { gi: 0, si: 0, rr: null, dx: 0, dz: 0, best: null, done: null, calls: 0, cols: 0, maxCallCols: 0 };
  const finish = (state, point, used) => { st.done = { state, point, group: state === SCAN_FOUND ? st.gi : -1 }; return { ...st.done, cols: used }; };
  function step(ok, maxCols) {
    if (st.done) return { ...st.done, cols: 0 };
    const cap = capOf(maxCols);
    st.calls++;
    let used = 0;
    const out = (r) => { st.cols += used; if (used > st.maxCallCols) st.maxCallCols = used; return r; };
    while (st.gi < gs.length) {
      const g = gs[st.gi];
      if (st.si >= g.scans.length) { st.gi++; st.si = 0; st.rr = null; continue; } // グループの scans がすべて null
      const s = g.scans[st.si];
      if (st.rr === null) { st.rr = s.from; st.dx = -st.rr; st.dz = -st.rr; st.best = null; }
      if (st.rr > s.radius) { st.si++; st.rr = null; continue; } // この scan は null → 連鎖の次へ
      if (used >= cap) return out({ state: SCAN_SEARCHING, point: null, group: st.gi, cols: used });
      used++;
      const { dx, dz } = st;
      for (const dy of s.dys) {
        const x = s.cx + dx, y = s.cy + dy, z = s.cz + dz, p = { x: x + 0.5, y, z: z + 0.5 };
        if (ok(x, y, z, p)) { const d = Math.hypot(dx, dz) + Math.abs(dy) * 0.5; if (!st.best || d < st.best.d) st.best = { x: p.x, y: p.y, z: p.z, d }; break; }
      }
      const n = nextRingColumn(st.rr, dx, dz);
      if (n) { st.dx = n[0]; st.dz = n[1]; continue; }
      // 外周 1 周を見終えた
      if (st.best) {
        const point = { x: st.best.x, y: st.best.y, z: st.best.z };
        st.best = null; st.rr = null;
        if (!g.post || g.post(point)) return out(finish(SCAN_FOUND, point, used));
        st.gi++; st.si = 0; continue; // 連鎖の結果が後段の検査で落ちた → 次のグループ
      }
      st.rr++;
      if (st.rr <= s.radius) { st.dx = -st.rr; st.dz = -st.rr; }
    }
    return out(finish(SCAN_EXHAUSTED, null, used));
  }
  return {
    step,
    get state() { return st.done ? st.done.state : SCAN_SEARCHING; },
    stats() { return { calls: st.calls, cols: st.cols, maxCallCols: st.maxCallCols, group: st.gi, done: st.done ? st.done.state : null }; },
  };
}

// 全量版 (1 回で最後まで)。テストと、継続できない呼び出し側の参照用。
export function dryScanFull(groups, ok) { return createDryScan(groups).step(ok, Infinity); }
