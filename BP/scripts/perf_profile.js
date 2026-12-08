// v0.5.393 セクション・プロファイラ (計測のみ)。製品軽量化トラック第1段。
// 純粋関数＋集計器で、Minecraft API には依存しない (clock / tick / emit はすべて注入)。
// - API は2形式: section(name, fn[, opts]) と begin(name[, opts]) / end(name)。
// - セクションごとに calls / totalMs / maxMs を集計し、20 tick 窓ごとに perf:section EV を排出する
//   (形式は perception:producer_cost に倣う: {section, calls, ms, maxMs, sampleTick})。
// - 1回の呼び出しが SPIKE_MS (4ms) 以上なら窓を待たず即時 perf:spike EV ({section, ms, tick})。
// - 無効時 (出荷ビルド) は section が fn をそのまま実行して返すだけの素通りになり、begin/end/tick は何もしない。
//   計測は観測のみで、fn の戻り値・例外・呼び出し回数を一切変えない (例外は try/finally で記録後にそのまま伝播)。
// - opts.self=true のセクションは、内側で計測した別セクションの時間を差し引いた自己時間を記録する
//   (brain:buildContext:rest = buildContext 全体から entityScan / percLight を除いた残部、に使う)。
// - begin/end は例外で end が飛んだ場合に備え、同名の再 begin・外側の end で取り残されたフレームを捨てる
//   (取り残しは記録しない。計測が欠けるだけで、呼び出し元の挙動には影響しない)。
export const PERF_WINDOW_TICKS = 20;
export const PERF_SPIKE_MS = 4;

const defaultClock = () => Date.now();

export function createSectionProfiler({ enabled = false, clock = defaultClock, emit = () => {}, tickOf = () => null, windowTicks = PERF_WINDOW_TICKS, spikeMs = PERF_SPIKE_MS } = {}) {
  const on = typeof enabled === "function" ? enabled : () => !!enabled;
  const stats = new Map(); // name -> { calls, totalMs, maxMs }
  const stack = []; // { name, start, childMs, self }
  let windowStart = null;

  const safeEmit = (key, fields) => { try { emit(key, fields); } catch {} }; // 排出の失敗は呼び出し元へ漏らさない
  const now = () => { try { const t = Number(clock()); return Number.isFinite(t) ? t : 0; } catch { return 0; } };
  const currentTick = () => { try { const t = tickOf(); return Number.isFinite(t) ? t : null; } catch { return null; } };

  function record(name, ms) {
    const v = Math.max(0, ms);
    let s = stats.get(name);
    if (!s) { s = { calls: 0, totalMs: 0, maxMs: 0 }; stats.set(name, s); }
    s.calls++; s.totalMs += v; if (v > s.maxMs) s.maxMs = v;
    if (v >= spikeMs) safeEmit("perf:spike", { section: name, ms: v, tick: currentTick() });
  }

  function open(name, opts) {
    // 同名フレームが残っていれば (前回 end が例外で飛んだ) 捨てる
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].name === name) { stack.length = i; break; }
    const frame = { name, start: now(), childMs: 0, self: !!(opts && opts.self) };
    stack.push(frame);
    return frame;
  }

  function close(frame) {
    const i = stack.lastIndexOf(frame);
    if (i < 0) return; // 既に捨てられたフレーム
    stack.length = i; // 内側の取り残しフレームも一緒に捨てる
    const elapsed = Math.max(0, now() - frame.start);
    record(frame.name, frame.self ? elapsed - frame.childMs : elapsed);
    const parent = stack[stack.length - 1];
    if (parent) parent.childMs += elapsed;
  }

  function section(name, fn, opts) {
    if (!on()) return fn();
    const frame = open(name, opts);
    try { return fn(); } finally { close(frame); }
  }

  function begin(name, opts) {
    if (!on()) return;
    open(name, opts);
  }

  function end(name) {
    if (!on()) return;
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].name === name) { close(stack[i]); return; }
  }

  // 1 tick に1回呼ぶ。窓 (windowTicks) が満ちたら呼ばれたセクションだけ perf:section を排出して集計を空にする
  function tick(t) {
    if (!on()) return;
    if (!Number.isFinite(t)) return;
    if (windowStart === null) { windowStart = t; return; }
    if (t - windowStart < windowTicks - 1) return;
    flush(t);
  }

  function flush(t) {
    for (const [name, s] of stats) {
      if (!s.calls) continue;
      safeEmit("perf:section", { section: name, calls: s.calls, ms: Math.round(s.totalMs * 100) / 100, maxMs: Math.round(s.maxMs * 100) / 100, sampleTick: t });
    }
    stats.clear();
    windowStart = t;
  }

  function snapshot() {
    const out = {};
    for (const [name, s] of stats) out[name] = { calls: s.calls, totalMs: s.totalMs, maxMs: s.maxMs };
    return out;
  }

  return { section, begin, end, tick, flush, snapshot, isEnabled: () => !!on(), depth: () => stack.length };
}
