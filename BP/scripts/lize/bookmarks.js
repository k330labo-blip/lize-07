// lize/bookmarks.js — LIZE Tier 2 World Memory & Named Landmark Bookmarks (DP-persisted, non-interfering)

import { createWorldMemory } from "./world_memory.js";

const BOOKMARKS_DP_KEY = "lize:lize_bookmarks_v1";
const WORLDMEM_DP_KEY = "lize:lize_worldmem_v1";
const MAX_BOOKMARKS_PER_OWNER = 24;
const SAVE_INTERVAL_MS = 20000;

function cleanName(raw) {
  return String(raw || "").trim().replace(/[「」『』"'\s　]/g, "").slice(0, 24);
}

export function createLizeMemory({ world } = {}) {
  const bookmarks = new Map(); // ownerId -> Map<name, { name, x, y, z, dimId, savedAt }>
  let lastSavedAt = 0;

  const worldMem = createWorldMemory({
    load: () => {
      try { return world?.getDynamicProperty?.(WORLDMEM_DP_KEY) || ""; } catch { return ""; }
    },
    save: (str) => {
      try {
        if (typeof world?.setDynamicProperty === "function" && typeof str === "string" && str.length <= 28000) {
          world.setDynamicProperty(WORLDMEM_DP_KEY, str);
        }
      } catch {}
    },
  });

  function loadBookmarks() {
    try {
      const raw = world?.getDynamicProperty?.(BOOKMARKS_DP_KEY);
      if (typeof raw !== "string" || !raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      for (const [oid, list] of Object.entries(parsed)) {
        if (!Array.isArray(list)) continue;
        const m = new Map();
        for (const item of list) {
          if (item?.name && Number.isFinite(item.x) && Number.isFinite(item.y) && Number.isFinite(item.z)) {
            m.set(item.name, item);
          }
        }
        bookmarks.set(oid, m);
      }
    } catch {}
  }

  function saveBookmarks() {
    if (typeof world?.setDynamicProperty !== "function") return false;
    try {
      const out = {};
      for (const [oid, m] of bookmarks.entries()) {
        out[oid] = [...m.values()];
      }
      const json = JSON.stringify(out);
      if (json.length <= 28000) {
        world.setDynamicProperty(BOOKMARKS_DP_KEY, json);
        return true;
      }
    } catch {}
    return false;
  }

  loadBookmarks();

  function ownerMap(ownerId) {
    const k = ownerId || "solo";
    let m = bookmarks.get(k);
    if (!m) { m = new Map(); bookmarks.set(k, m); }
    return m;
  }

  function saveBookmark(ownerId, name, pos, dimId = "minecraft:overworld", nowMs = Date.now()) {
    const nm = cleanName(name);
    if (!nm || !pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return null;
    const m = ownerMap(ownerId);
    if (!m.has(nm) && m.size >= MAX_BOOKMARKS_PER_OWNER) {
      const oldestKey = m.keys().next().value;
      if (oldestKey) m.delete(oldestKey);
    }
    const rec = {
      name: nm,
      x: Math.floor(pos.x),
      y: Math.floor(pos.y),
      z: Math.floor(pos.z),
      dimId: String(dimId || "minecraft:overworld"),
      savedAt: nowMs,
    };
    m.set(nm, rec);
    saveBookmarks();
    return rec;
  }

  function getBookmark(ownerId, name) {
    const nm = cleanName(name);
    if (!nm) return null;
    return ownerMap(ownerId).get(nm) || null;
  }

  function listBookmarks(ownerId) {
    return [...ownerMap(ownerId).values()].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  }

  function deleteBookmark(ownerId, name) {
    const nm = cleanName(name);
    if (!nm) return false;
    const ok = ownerMap(ownerId).delete(nm);
    if (ok) saveBookmarks();
    return ok;
  }

  function flushWorldMemory(nowMs = Date.now(), force = false) {
    if (!force && nowMs - lastSavedAt < SAVE_INTERVAL_MS) return false;
    if (!worldMem.dirty && !force) return false;
    const ok = worldMem.save();
    if (ok) lastSavedAt = nowMs;
    return ok;
  }

  return {
    worldMem,
    saveBookmark,
    getBookmark,
    listBookmarks,
    deleteBookmark,
    flushWorldMemory,
  };
}

// Parse natural bookmark intents from player chat
export function parseBookmarkIntent(rawText) {
  const s = String(rawText || "").trim().replace(/^(リゼ|りぜ|lize)[、,，:：\s　]*/i, "").trim();
  if (!s) return null;

  // Save: "ここを拠点として覚えて" / "ここを家って覚えて" / "ここを鉱山に登録して"
  const saveM = /^(?:ここ|この場所)を\s*([^\s、。！？?]{1,20}?)(?:として|って|と|に|で)?(?:覚えて|記憶して|登録して|メモして)/.exec(s);
  if (saveM) return { kind: "save", name: cleanName(saveM[1]) };

  // Delete: "拠点を忘れて" / "ブックマーク拠点削除"
  const delM = /^([^\s、。！？?]{1,20}?)(?:の場所|の座標|の記憶)?を(?:忘れて|消して|削除して)/.exec(s);
  if (delM) return { kind: "delete", name: cleanName(delM[1]) };

  // List: "覚えている場所" / "記憶している場所" / "ブックマーク一覧"
  if (/(覚え|記憶|登録)(?:て|し)(?:いる|てる)場所|ブックマーク(?:一覧|教えて|見せて)?/.test(s)) {
    return { kind: "list" };
  }

  // Query: "拠点どこ？" / "家の座標教えて"
  const whereM = /^([^\s、。！？?]{1,20}?)(?:は|って)?(?:どこ|何処|の座標|の場所)(?:だっけ|ですか|教えて|？|\?|$)/.exec(s);
  if (whereM) return { kind: "where", name: cleanName(whereM[1]) };

  // Goto: "拠点へ行って" / "家に戻って" / "鉱山まで行って"
  const gotoM = /^([^\s、。！？?]{1,20}?)(?:へ|に|まで)(?:行って|向かって|移動して|戻って)/.exec(s);
  if (gotoM) return { kind: "goto", name: cleanName(gotoM[1]) };

  return null;
}
