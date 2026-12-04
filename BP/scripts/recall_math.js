// Pure calculations shared by recall and restoration; no Minecraft imports.
export function savedValueMatches(expected, actual) {
  return typeof expected === 'string' && actual === expected;
}
export function remainingSavedItem(record, leftover, failed = false) {
  const requested = record.a;
  // An exception or an invalid result cannot prove that any units were inserted.
  const raw = failed ? requested : leftover == null ? 0 : leftover.amount;
  const amount = Number.isInteger(raw) && raw >= 0 ? Math.min(requested, raw) : requested;
  return { inserted: requested - amount, remaining: amount ? { ...record, a: amount } : null };
}
