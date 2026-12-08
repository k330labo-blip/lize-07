// Pure event accounting. Counts do not depend on output gates or sampling.
let boots = 0;
export function createEventLog({ emit = () => {}, enabled = () => true, all = () => false } = {}) {
  const boot = `${Date.now().toString(36)}-${(++boots).toString(36)}-${Math.random().toString(36).slice(2)}`;
  const totals = Object.create(null);
  let seq = 0;
  const counts = () => ({ ...totals });
  function count(where) { return totals[where] = (totals[where] || 0) + 1; }
  function line(prefix, fields) {
    if (!enabled()) return null;
    const out = `${prefix} ${JSON.stringify({ ...fields, v: 1, boot, seq: ++seq })}`;
    try { emit(out); } catch {} // Logging must not change the caller's behavior.
    return out;
  }
  function ev(where, fields = {}, { always = false } = {}) {
    const n = count(where);
    if (always || all() || n <= 3 || n % 20 === 0) line('[LIZE EV]', { ...fields, where, n });
    return n;
  }
  function sumLine() { return enabled() ? line('[LIZE SUM]', { counts: counts() }) : null; }
  return { count, ev, sumLine, counts };
}
