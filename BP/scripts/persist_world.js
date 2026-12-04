// P1: injected owner/world persistence. No Minecraft dependency.
export const WORLD_KEYS = Object.freeze({
  cb_home: 'cb_w_home', cb_warehouse: 'cb_w_warehouse', cb_stats: 'cb_w_stats',
  cb_endgoal: 'cb_w_endgoal', cb_shafts: 'cb_w_shafts', cb_structure_log: 'cb_w_structure',
  cb_initiative: 'cb_w_initiative', cb_forbids: 'cb_w_forbids', cb_allowonly: 'cb_w_allowonly',
  cb_anchor: 'cb_w_anchor', cb_bond: 'cb_w_rel', cb_trust: 'cb_w_rel', cb_firstday: 'cb_w_rel'
});
const REL = ['cb_bond', 'cb_trust', 'cb_firstday'];
const object = x => !!x && typeof x === 'object' && !Array.isArray(x);
const parse = x => { try { return JSON.parse(x); } catch { return null; } };
const future = x => object(x) && 'v' in x && (!Number.isFinite(x.v) || x.v > 1);
export function validLegacy(key, raw) {
  if (REL.includes(key)) return Number.isFinite(raw) && (key === 'cb_firstday' ? raw >= 0 : raw >= 0 && raw <= 100);
  if (key === 'cb_initiative') return raw === 'on' || raw === 'off';
  if (raw === '') return true; // explicit deletion is a durable tombstone
  const x = parse(raw);
  if (future(x)) return false;
  if (key === 'cb_shafts') return Array.isArray(x);
  if (key === 'cb_forbids') return Array.isArray(x) || object(x) && Array.isArray(x.items);
  if (!object(x)) return false;
  if (key === 'cb_home' || key === 'cb_anchor') return ['x','y','z'].every(k => Number.isFinite(x[k]));
  if (key === 'cb_warehouse') return x.version === 'warehouse_registry_v1';
  if (key === 'cb_endgoal') return object(x.st) && typeof x.st.phase === 'string';
  if (key === 'cb_structure_log') return Array.isArray(x.records) && typeof x.ownerId === 'string';
  if (key === 'cb_allowonly') return typeof x.target === 'string' && !!x.target;
  return key === 'cb_stats';
}
export function inspectWorld(key, raw) {
  const x = parse(raw);
  if (future(x)) return { status: 'future' };
  if (!object(x) || x.v !== 1 || !Number.isSafeInteger(x.rev) || x.rev < 1) return { status: 'missing' };
  if (WORLD_KEYS[key] !== 'cb_w_rel' && future(parse(x.data))) return { status: 'future' };
  const valid = WORLD_KEYS[key] === 'cb_w_rel'
    ? REL.every(k => validLegacy(k, x[k.slice(3)])) : validLegacy(key, x.data);
  return valid ? { status: 'ok', record: x } : { status: 'missing' };
}
export function createWorldPersist({ getWorld, setWorld, getBot, setBot }) {
  // One lookup per owner/key at first use; hot reads never rescan world data.
  const cache = new Map();
  const ownerOf = bot => getBot(bot, 'cb_owner');
  function state(owner, key) {
    const wk = WORLD_KEYS[key] + ':' + owner;
    if (!cache.has(wk)) cache.set(wk, inspectWorld(key, getWorld(wk)));
    return { wk, s: cache.get(wk) };
  }
  function commit(wk, s, payload) {
    if ((s.record?.rev || 0) >= Number.MAX_SAFE_INTEGER) return false;
    const record = { ...payload, v: 1, rev: (s.record?.rev || 0) + 1 };
    const raw = JSON.stringify(record);
    s.pending = payload; // Retry a refused write before allowing entity removal.
    setWorld(wk, raw);
    if (getWorld(wk) !== raw) return false;
    cache.set(wk, { status: 'ok', record });
    return true;
  }
  function legacyRel(bot) {
    const out = {};
    for (const k of REL) { const v = getBot(bot, k); if (!validLegacy(k, v)) return null; out[k.slice(3)] = v; }
    return out;
  }
  return {
    handles: key => Object.hasOwn(WORLD_KEYS, key),
    hasRelation(bot) { try { const owner = ownerOf(bot); return !!owner && state(owner, 'cb_bond').s.status === 'ok'; } catch { return false; } },
    // Bounded sweep only at recall/death, never on the tick path. Import even
    // legacy fields that have not been used since boot before the bot disappears.
    flush(bot) {
      try {
        const owner = ownerOf(bot);
        if (!owner) return false;
        for (const key of Object.keys(WORLD_KEYS)) {
          this.read(bot, key, undefined);
          const { wk, s } = state(owner, key);
          if (s.pending && !commit(wk, s, s.pending)) return false;
          const latest = state(owner, key).s;
          if (latest.status === 'missing' && getBot(bot, key) !== undefined) return false;
        }
        return true;
      } catch { return false; }
    },
    read(bot, key, fallback) {
      const owner = ownerOf(bot);
      if (!owner) return getBot(bot, key) ?? fallback;
      const { wk, s } = state(owner, key);
      if (s.status === 'future') return fallback;
      if (s.status === 'ok') return WORLD_KEYS[key] === 'cb_w_rel' ? s.record[key.slice(3)] : s.record.data;
      const raw = getBot(bot, key);
      const payload = s.pending || (WORLD_KEYS[key] === 'cb_w_rel' ? legacyRel(bot) : validLegacy(key, raw) ? { data: raw } : null);
      if (payload) { try { if (commit(wk, s, payload)) return WORLD_KEYS[key] === 'cb_w_rel' ? payload[key.slice(3)] : payload.data; } catch {} }
      return validLegacy(key, raw) ? raw : fallback;
    },
    write(bot, key, raw) {
      const owner = ownerOf(bot);
      if (!owner) { setBot(bot, key, raw); return true; }
      const { wk, s } = state(owner, key);
      if (s.status === 'future' || future(parse(getBot(bot, key)))) return false; // quarantine both stores
      let ok = false;
      if (validLegacy(key, raw)) {
        const payload = WORLD_KEYS[key] === 'cb_w_rel' ? { ...(s.pending || s.record || legacyRel(bot)), [key.slice(3)]: raw } : { data: raw };
        if (WORLD_KEYS[key] !== 'cb_w_rel' || REL.every(k => validLegacy(k, payload[k.slice(3)]))) {
          try { ok = commit(wk, s, payload); } catch { ok = false; }
        }
      }
      setBot(bot, key, raw); // M1 compatibility even when world write fails
      return ok;
    }
  };
}

// M1 shards: preserve owner module's hash/gen format. Metadata is the commit point.
// Reads at runtime remain on bot (shard M2 is intentionally deferred).
export function mirrorWorldShards({ owner, base, writes, getWorld, setWorld, verify }) {
  if (!owner || !writes?.[base]) return false;
  const dest = k => (base === 'cb_exp' ? 'cb_w_exp' : 'cb_w_failagg') + ':' + owner + k.slice(base.length);
  try {
    const old = parse(getWorld(dest(base)));
    if (future(old)) return false;
    const expected = parse(writes[base]);
    if (!expected || expected.v !== 1) return false;
    for (const [key, value] of Object.entries(writes)) {
      if (key === base) continue;
      setWorld(dest(key), value);
      if (getWorld(dest(key)) !== value) return false;
    }
    // Validate actual world shards against proposed metadata before publishing it.
    const staged = verify(k => k === base ? writes[base] : getWorld(dest(k)));
    if (staged?.status !== 'ok') return false;
    setWorld(dest(base), writes[base]);
    if (getWorld(dest(base)) !== writes[base]) return false;
    return verify(k => getWorld(dest(k)))?.status === 'ok';
  } catch { return false; }
}

// Legacy compatibility commit, checked as strictly as the world mirror. A refused
// bot write must keep runtime dirty even if the world mirror already succeeded.
export function writeBotShards({ base, writes, previous = {}, getBot, setBot, verify }) {
  try {
    if (future(parse(getBot(base)))) return false;
    for (const [key, value] of Object.entries(writes)) {
      if (key === base) continue;
      setBot(key, value);
      if (getBot(key) !== value) return false;
    }
    if (verify(k => k === base ? writes[base] : getBot(k))?.status !== 'ok') return false;
    setBot(base, writes[base]);
    if (getBot(base) !== writes[base] || verify(getBot)?.status !== 'ok') return false;
    // Obsolete shards are unreachable after metadata commit; cleanup is best effort.
    for (const key of Object.keys(previous)) if (!(key in writes)) { try { setBot(key, ''); } catch {} }
    return true;
  } catch { return false; }
}
