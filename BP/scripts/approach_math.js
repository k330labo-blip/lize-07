// approach_math.js — APPROACH-CORE-01 (v0.5.377 移動1本化 単位C): 接近核の純粋関数部。
//
// 設計: brain_parts/solutions/unified-approach/INTEGRATED_DESIGN.md §3.2 (到達条件) / §3.4 (立ち位置の集合と局所探索) /
//       §3.5 (反応の集合) / §3.6 (失敗の保持)。
// 純粋モジュール: Minecraft API・world・getBlock に一切依存しない。読むのは呼び出し側が渡す read(x,y,z) だけで、
// read は観測空間 (observed space) と世界記憶の合成を返す: typeId を返す = 観測済み、null/undefined = UNKNOWN。
// UNKNOWN を安全・不在・到達不能に変換しない: 辺にしない (relax.unknown の診断探索だけが「もし通れたら」を仮定し、
// その結果は BLOCKED ではなく unknown_space / frontier として返す)。
//
// 反応 (method): walk / wade / swim / climb / dig_through / stair_dig_up / stair_dig_down / stack_up (積み上げ) / fall / bridge。
//   固定順序は持たない。優先規則は 安全性 (適用条件で閉じる) → 地形変更の少なさ (掘る+置く の数) → 費用 の辞書式。
//   橋かけ (bridge) は単位I で有効化するため定義だけ置き ENABLE.bridge=false。落下 (fall) は単位D で有効化 (ENABLE.fall=false)。
//   climb は身体の実行可否が未実証のため、caps.climb が真のときだけ辺として使う (偽なら method_unavailable として報告)。
// 積み上げ (stack_up) は teleport を使わない: 隣のセルに段を1つ置いて歩いて登る形 (置く→1段上る) の繰り返し。

import { classifyCell } from "./cell_class.js";

// ---------------------------------------------------------------------------
// 設計値 (校正可能)。createApproach({ cfg }) / makeCfg(over) で上書きする。
// ---------------------------------------------------------------------------
export const APPROACH = {
  WALK_SIGHT: 20,        // J-I1: 歩行の見通し (16〜24 セル)
  WORK_RADIUS: 8,        // J-I1: 掘る・積む を含む局所探索の半径
  MAX_EXPANSIONS: 6000,  // 1 回の探索の展開上限 (再開可能。BDS の実時間で校正)
  // v0.5.394 費用の上限化: 探索 step() の既定予算 (1 回の呼び出しで展開するノード数)。ctx.budget 未指定時もこの有限値を使う
  // (旧: 未指定は Infinity = 1 tick で MAX_EXPANSIONS まで同期展開)。値は main.js の caveApCtx が明示する 1500 と同じ。
  STEP_BUDGET: 1500,
  // v0.5.394: 診断 (diagnose) の内部探索の予算。接近核では 1 tick あたりの診断の展開数の上限 (内部探索の合計。再開可能)、
  // 同期版 diagnose() では内部探索 1 本ごとの上限 (打ち切られた段は inconclusive = 判定不能として理由を確定しない)。
  DIAG_STEP_BUDGET: 1500,
  NO_PROGRESS_MS: 60000, // J-I3: 接近 attempt 段の無進捗上限
  OBSERVE_WAIT_MS: 15000, // 観測待ち (掘った後の再観測・境界での視野更新) の上限。尽きたら unknown_space
  MAX_REPLANS: 12, MAX_PENALTIES: 24, MAX_DRIFT: 40, MAX_TOTAL_MS: 600000, // 同一失敗の無限回転を構造的に止める上限
  PILLAR_MAX: 8,         // J-I5: 積み上げの上限 (REACH.PILLAR_MAX を引き継ぐ)
  FALL_MAX: 3,           // J-I2: 落下の許容落差 (実測値ではない。単位D で校正)
  BRIDGE_MAX: 6,         // J-I4
  WORK_REACH: 4.0,       // J-I3: 4.0 に統一 (breakAt の 4.5 は校正で揃える)
  ATTACK_REACH: 3.2, INTERACT_REACH: 4.0, VISIBLE_RANGE: 24, EYE: 1.62,
  TARGET_STALE_MS: 5000,
  HINT_SLACK: 3,
  COST: { walk: 1, rise: 1.4, drop: 1, wade: 1.8, swim: 2.6, climb: 2.0, dig: 6, place: 5, fall: 2, leaves: 0.5, lavaNear: 4 },
  ENABLE: { climb: true, fall: false, bridge: false },
  POLICY: { allowDig: false, allowPlace: false, maxBlocks: 32, maxBreaks: 64, protect: [], allowDrop: false, allowSwim: true },
};
export function makeCfg(over = {}) {
  const o = over || {};
  return { ...APPROACH, ...o, COST: { ...APPROACH.COST, ...(o.COST || {}) }, ENABLE: { ...APPROACH.ENABLE, ...(o.ENABLE || {}) }, POLICY: { ...APPROACH.POLICY, ...(o.POLICY || {}) } };
}

export const STATUS = Object.freeze({ RUNNING: "RUNNING", ARRIVED: "ARRIVED", WAITING: "WAITING", BLOCKED: "BLOCKED", SUSPENDED: "SUSPENDED", CANCELLED: "CANCELLED" });
// BLOCKED の理由 (列挙)。BLOCKED は「現在の観測根拠・能力・方針では試せる手段が尽きた」であり、到達不能の証明ではない。
// PROVEN_UNREACHABLE の理由は存在しない (型として「証明」を返さない)。
export const BLOCKED_REASONS = Object.freeze([
  "unknown_space",      // 経路判断に必要な空間が観測できていない (観測が増えれば変わりうる)
  "no_stand_candidate", // 観測済みの範囲に到達条件を満たす立ち位置が無い (危険床・遮蔽など。detail に内訳)
  "no_path",            // 観測済みの範囲・現在の方針で立ち位置へ通る歩列が無い
  "no_blocks",          // 積む・架けるのに設置ブロックが無い
  "policy_forbids_dig", "policy_forbids_place", "policy_forbids_drop", "policy_forbids_swim",
  "policy_limit",       // 1 要求あたりの資材・加工量の上限に達した
  "protected",          // 保護対象 (人工物・チェスト・装置・指定) が経路の唯一の障害
  "method_unavailable", // 必要な手段 (climb・fall) が身体/設計上まだ使えない
  "no_progress",        // 無進捗上限 (60 秒) を再計画の上限まで繰り返した
  "exhausted",          // 失敗保持により、残りの手段が尽きた
  "target_lost",        // 追っていた個体の観測が途絶えた
]);
export const WAITING_REASONS = Object.freeze(["observe", "lease_denied", "budget", "body_busy"]);
export const RETRY_CONDITION = Object.freeze({
  unknown_space: "observation_change", no_stand_candidate: "evidence_change", no_path: "evidence_change",
  no_blocks: "blocks_available", policy_forbids_dig: "policy_change", policy_forbids_place: "policy_change", policy_forbids_drop: "policy_change", policy_forbids_swim: "policy_change",
  policy_limit: "policy_change", protected: "policy_change", method_unavailable: "capability_change", no_progress: "evidence_change", exhausted: "evidence_change", target_lost: "target_observed",
});

// ---------------------------------------------------------------------------
// 小物
// ---------------------------------------------------------------------------
const F = Math.floor;
export const keyOf = (x, y, z) => x + "," + y + "," + z;
export const cellOf = (p) => ({ x: F(p.x), y: F(p.y), z: F(p.z) });
export const feetCellOf = (pos) => ({ x: F(pos.x), y: F(pos.y + 0.05), z: F(pos.z) });
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
// v0.5.394: 正の有限数ならそれ、そうでなければ fallback (予算の Infinity・未指定・0 以下を既定の有限値へ倒す)
export const finiteBudget = (v, fallback) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback);
export function hash32(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); }

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(k, v) { const a = this.a; a.push([k, v]); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() { const a = this.a; if (!a.length) return null; const top = a[0], last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } } return top; }
  peekKey() { return this.a.length ? this.a[0][0] : Infinity; }
}

// ---------------------------------------------------------------------------
// セルの分類 (観測済み typeId だけから)。UNKNOWN は kind "unknown" のまま運ぶ
// ---------------------------------------------------------------------------
const CLIMB_RE = /^minecraft:(ladder|vine|weeping_vines|twisting_vines|cave_vines|cave_vines_body|cave_vines_head|cave_vines_body_with_berries|cave_vines_head_with_berries)$/;
const UNBREAKABLE_RE = /bedrock|barrier|command_block|end_portal|nether_portal|end_gateway|structure_block|structure_void|reinforced_deepslate|jigsaw|light_block|obsidian$/;
const GRAVITY_RE = /^minecraft:(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|anvil|dragon_egg)$|concrete_powder$/;
const ARTIFICIAL_RE = /chest|barrel|furnace|smoker|crafting_table|_bed$|^minecraft:bed$|_door$|trapdoor|bookshelf|_planks$|glass|fence|_stairs|_slab|ladder|torch|_sign$|lantern|rail|beacon|spawner|anvil|enchanting_table|brewing_stand|hopper|dropper|dispenser|piston|observer|lectern|loom|cauldron|jukebox|note_block|campfire|tnt|redstone|lever|button|pressure_plate|_wool$|concrete|terracotta|brick|shulker|respawn_anchor|lodestone|bell|flower_pot|banner|composter|grindstone|stonecutter|smithing_table|cartography_table|fletching_table|conduit|end_rod|chain$|scaffolding/;
// VIS-386 (v0.5.386): 採用した経路の指紋 (観測のみ)。method / from / to / breaks / place の正準文字列を FNV-1a にかける。
const planCell = (c) => (c ? keyOf(c.x, c.y, c.z) : "-");
export function planFingerprint(steps) {
  return hash32((steps || []).map((e) => [e.method, planCell(e.from), planCell(e.to), (e.breaks || []).map(planCell).join("+"), planCell(e.place)].join("|")).join(";"));
}
// 経路の最終 step の到達セルキー (steps が空なら null)
export function planStance(steps) { const last = steps && steps[steps.length - 1]; return last && last.to ? planCell(last.to) : null; }
export const isArtificialId = (id) => ARTIFICIAL_RE.test(String(id || ""));
const UNSAFE_FLOOR_RE = /magma|campfire|powder_snow|sweet_berry|cactus|fire$|wither_rose|cobweb/;

const UNKNOWN_INFO = Object.freeze({ k: "unknown", id: null });
const infoCache = new Map(); // typeId -> info (typeId は有限種類)
export function infoOfType(id) {
  if (id === null || id === undefined) return UNKNOWN_INFO;
  const hit = infoCache.get(id); if (hit) return hit;
  const c = classifyCell(id).body;
  let k;
  if (c.lava) k = "lava";
  else if (c.water) k = "water";
  else if (CLIMB_RE.test(id)) k = "climb";
  else if (c.hazard || /powder_snow|sweet_berry/.test(id)) k = "hazard";
  else if (c.pass && !c.solid) k = "open";
  else k = "solid";
  const out = Object.freeze({
    k, id,
    leaves: !!c.leaves,
    // 床にできる固体か: 危険床 (マグマ等)・背の高い柵/塀・扉は床にしない
    floorOk: k === "solid" && !UNSAFE_FLOOR_RE.test(id) && !(c.top > 1) && !c.door,
    slow: k === "open" ? (c.cost || 0) : 0,
    gravity: GRAVITY_RE.test(id),
    unbreakable: UNBREAKABLE_RE.test(id),
    artificial: ARTIFICIAL_RE.test(id),
  });
  infoCache.set(id, out);
  return out;
}

// リーダー: read(x,y,z)->typeId|null を包み、探索 1 回の間キャッシュする。ovr (上書き) は掘った/置いたセルの仮定。
// relaxUnknown: 診断探索だけが使う。role="floor" の UNKNOWN は立てる固体、それ以外は空気として仮定する。
export function makeReader(read, { relaxUnknown = false } = {}) {
  const cache = new Map();
  let reads = 0;
  const R = (x, y, z, ovr, role) => {
    const key = keyOf(x, y, z);
    if (ovr) { const o = ovr.get(key); if (o) return o; }
    let v = cache.get(key);
    if (v === undefined) { reads++; let id = null; try { id = read(x, y, z); } catch { id = null; } v = infoOfType(id); cache.set(key, v); }
    if (v.k === "unknown" && relaxUnknown) { R.touchedUnknown = true; return role === "floor" ? infoOfType("minecraft:stone") : infoOfType("minecraft:air"); }
    return v;
  };
  R.touchedUnknown = false;
  R.reads = () => reads;
  return R;
}

// 立っている場所 (足元セル) の評価。戻り値 { ok, mode, extra, why }
//   mode: land | wade (浅水の底つき歩行) | swim (水面の遊泳) | climb (はしご・ツタ)
export function nodeInfo(R, x, y, z, ovr, cfg) {
  const f = R(x, y, z, ovr, "body"), h = R(x, y + 1, z, ovr, "body");
  if (f.k === "unknown" || h.k === "unknown") return { ok: false, why: "unknown" };
  if (f.k === "climb") {
    if (h.k === "open" || h.k === "climb") return { ok: true, mode: "climb", extra: 0 };
    return { ok: false, why: "head" };
  }
  const b = R(x, y - 1, z, ovr, "floor");
  if (b.k === "unknown") return { ok: false, why: "unknown" };
  if (f.k === "open") {
    if (h.k !== "open" && h.k !== "climb") return { ok: false, why: "head" };
    if (b.k === "solid") return b.floorOk ? { ok: true, mode: "land", extra: (b.leaves ? cfg.COST.leaves : 0) + f.slow } : { ok: false, why: "unsafe_floor" };
    if (b.k === "lava" || b.k === "hazard") return { ok: false, why: "unsafe_floor" };
    return { ok: false, why: "no_floor" };
  }
  if (f.k === "water") {
    if (h.k !== "open") return { ok: false, why: h.k === "water" ? "submerged" : "head" };
    if (b.k === "solid") return b.floorOk ? { ok: true, mode: "wade", extra: 0 } : { ok: false, why: "unsafe_floor" };
    if (b.k === "water") return { ok: true, mode: "swim", extra: 0 };
    return { ok: false, why: "unsafe_floor" };
  }
  return { ok: false, why: f.k === "lava" || f.k === "hazard" ? "unsafe_floor" : "body" };
}

// ---------------------------------------------------------------------------
// 視線 (LOS): 観測済みセルだけで判定。UNKNOWN に当たったら unknown (遮蔽とも開通とも言わない)
// ---------------------------------------------------------------------------
export function lineClear(R, from, to, ovr) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const sx = F(from.x), sy = F(from.y), sz = F(from.z), tx = F(to.x), ty = F(to.y), tz = F(to.z);
  let x = sx, y = sy, z = sz;
  const stepX = Math.sign(dx), stepY = Math.sign(dy), stepZ = Math.sign(dz);
  const tdx = dx ? Math.abs(1 / dx) : Infinity, tdy = dy ? Math.abs(1 / dy) : Infinity, tdz = dz ? Math.abs(1 / dz) : Infinity;
  let tmx = dx ? ((stepX > 0 ? x + 1 - from.x : from.x - x) * tdx) : Infinity;
  let tmy = dy ? ((stepY > 0 ? y + 1 - from.y : from.y - y) * tdy) : Infinity;
  let tmz = dz ? ((stepZ > 0 ? z + 1 - from.z : from.z - z) * tdz) : Infinity;
  for (let i = 0; i < 256; i++) {
    if (x === tx && y === ty && z === tz) return { clear: true };
    if (tmx <= tmy && tmx <= tmz) { x += stepX; tmx += tdx; } else if (tmy <= tmz) { y += stepY; tmy += tdy; } else { z += stepZ; tmz += tdz; }
    if (x === tx && y === ty && z === tz) return { clear: true };
    const info = R(x, y, z, ovr, "body");
    if (info.k === "unknown") return { clear: false, unknown: true, at: { x, y, z } };
    if (classifyCell(info.id).occlusion !== "transparent") return { clear: false, at: { x, y, z } };
  }
  return { clear: false };
}

// 目標の「中心点」(視線・距離の基準)
export function targetPoint(target) {
  if (!target) return null;
  if (target.kind === "block") return { x: target.cell.x + 0.5, y: target.cell.y + 0.5, z: target.cell.z + 0.5 };
  if (target.kind === "entity") { const p = target.lastObservedPos; return { x: p.x, y: p.y + 0.9, z: p.z }; }
  if (target.kind === "position") return { x: target.pos.x, y: target.pos.y, z: target.pos.z };
  if (target.kind === "region") {
    if (target.center) return { x: target.center.x + 0.5, y: target.center.y + 0.5, z: target.center.z + 0.5 };
    const cs = target.cells || []; if (!cs.length) return null;
    const s = cs.reduce((a, c) => ({ x: a.x + c.x, y: a.y + c.y, z: a.z + c.z }), { x: 0, y: 0, z: 0 });
    return { x: s.x / cs.length + 0.5, y: s.y / cs.length + 0.5, z: s.z / cs.length + 0.5 };
  }
  return null;
}
function inRegion(target, c) {
  if (target.cells) return target.cells.some((q) => q.x === c.x && q.y === c.y && q.z === c.z);
  if (target.center) { const r = target.radius ?? 0; return Math.abs(c.x - target.center.x) <= r && Math.abs(c.z - target.center.z) <= r && Math.abs(c.y - target.center.y) <= (target.radiusY ?? r); }
  return false;
}
// 到達条件の最大効く距離 (候補列挙・ヒューリスティックの余裕)
export function arrivalSlack(req, cfg) {
  switch (req.arrival) {
    case "work_ready": return cfg.WORK_REACH; case "attack_ready": return cfg.ATTACK_REACH;
    case "interact_ready": return req.target?.kind === "region" ? 0 : cfg.INTERACT_REACH;
    case "visible": return cfg.VISIBLE_RANGE; case "adjacent": return 1; default: return 0;
  }
}

// 到達判定 (単一の正)。n = 足元セル {x,y,z}、mode = nodeInfo の mode。床の安全は nodeInfo が担保済みの前提で呼ぶ。
// exact: 実身体の足元座標 {x,y,z} (小数)。渡すと距離・視線の起点を実座標にする (探索中はセル中心)
export function arrivalCheck(R, req, n, mode, ovr, cfg, exact = null) {
  const t = req.target, a = req.arrival;
  if (a !== "visible" && mode === "swim") return { ok: false, why: "posture" };
  if (a === "occupy") {
    if (t.kind === "region") return { ok: inRegion(t, n) };
    const c = t.kind === "block" ? t.cell : t.kind === "position" ? cellOf(t.pos) : cellOf(t.lastObservedPos);
    const tol = req.tolerance ?? 0;
    return { ok: Math.abs(c.x - n.x) <= tol && Math.abs(c.z - n.z) <= tol && Math.abs(c.y - n.y) <= Math.max(tol, 0) };
  }
  if (a === "interact_ready" && t.kind === "region") return { ok: inRegion(t, n) };
  const tp = targetPoint(t); if (!tp) return { ok: false };
  const eye = exact ? { x: exact.x, y: exact.y + cfg.EYE, z: exact.z } : { x: n.x + 0.5, y: n.y + cfg.EYE, z: n.z + 0.5 };
  if (a === "adjacent") {
    const c = t.kind === "block" ? t.cell : cellOf(tp);
    const man = (yy) => Math.abs(c.x - n.x) + Math.abs(c.y - yy) + Math.abs(c.z - n.z);
    return { ok: man(n.y) === 1 || man(n.y + 1) === 1 };
  }
  const d = Math.hypot(tp.x - eye.x, tp.y - eye.y, tp.z - eye.z);
  const lim = a === "work_ready" ? cfg.WORK_REACH : a === "attack_ready" ? cfg.ATTACK_REACH : a === "interact_ready" ? cfg.INTERACT_REACH : cfg.VISIBLE_RANGE;
  if (a === "attack_ready" ? !(d < lim) : d > lim) return { ok: false, why: "distance", dist: d };
  const los = lineClear(R, eye, tp, ovr);
  if (los.unknown) return { ok: false, unknown: true, why: "los_unknown", at: los.at };
  return los.clear ? { ok: true, dist: d } : { ok: false, why: "los_blocked", at: los.at };
}

// 立ち位置の候補集合 (静的: 観測済みセルのみ・加工なし)。探索の目標判定は加工後の立ち位置も含めて別に行う。
export function stanceCandidates(read, req, cfg, { center = null, radius = null } = {}) {
  const R = makeReader(read);
  const tp = targetPoint(req.target); const out = { cells: [], unknown: 0, unsafe: 0, scanned: 0 };
  if (!tp) return out;
  const c = center || cellOf(tp);
  const rad = radius ?? Math.ceil(arrivalSlack(req, cfg)) + 2;
  const hr = req.target?.kind === "region" && req.target.cells ? Math.max(rad, ...req.target.cells.map((q) => Math.max(Math.abs(q.x - c.x), Math.abs(q.z - c.z)))) : rad;
  for (let x = c.x - hr; x <= c.x + hr; x++) for (let y = c.y - rad - 1; y <= c.y + rad; y++) for (let z = c.z - hr; z <= c.z + hr; z++) {
    out.scanned++;
    const ni = nodeInfo(R, x, y, z, null, cfg);
    if (!ni.ok) { if (ni.why === "unknown") out.unknown++; else if (ni.why === "unsafe_floor") { const chk = arrivalCheck(R, req, { x, y, z }, "land", null, cfg); if (chk.ok || chk.why === "los_blocked") out.unsafe += chk.ok ? 1 : 0; } continue; }
    const chk = arrivalCheck(R, req, { x, y, z }, ni.mode, null, cfg);
    if (chk.ok) out.cells.push({ x, y, z, mode: ni.mode }); else if (chk.unknown) out.unknown++;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 反応 (辺) の生成。全ての判定は観測済みセルで行う。
// ---------------------------------------------------------------------------
function protectedCell(info, cell, policy, cfg) {
  if (info.unbreakable) return "unbreakable";
  if (info.artificial) return "protected";
  for (const p of policy.protect || []) {
    if (typeof p === "string") { if (info.id === p || info.id?.includes(p)) return "protected"; }
    else if (p && p.cell && p.cell.x === cell.x && p.cell.y === cell.y && p.cell.z === cell.z) return "protected";
    else if (p && p.typeId && info.id === p.typeId) return "protected";
  }
  return null;
}

// 掘ってよいセルか。戻り値 null=可 / 理由 (policy|protected|unsafe|unbreakable|tool)
function breakVerdict(R, x, y, z, ovr, ctx) {
  const info = R(x, y, z, ovr, "body");
  const { policy, relax, caps } = ctx;
  if (!policy.allowDig && !relax.dig) return "policy";
  const prot = protectedCell(info, { x, y, z }, policy, ctx.cfg);
  if (prot === "unbreakable") return "unbreakable";
  if (prot && !relax.protect) return prot;
  if (caps && typeof caps.canBreak === "function" && caps.canBreak(info.id) === false) return "tool";
  // 露出で流れ出す・崩れる危険: 隣接の溶岩・水、真上の重力ブロック。観測済みの隣接だけを根拠にする (UNKNOWN は再観測で閉じる)
  for (const [ax, ay, az] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
    const nb = R(x + ax, y + ay, z + az, ovr, "body");
    if (nb.k === "lava" || nb.k === "water") return "unsafe";
    if (ay === 1 && nb.gravity) return "unsafe";
  }
  return null;
}

// 1 つのノードから出る辺を作る。edge = { to, method, cost, changes, breaks, places, rises, cells, touchesUnknown, gate? }
export function expandNode(R, rec, ctx) {
  const { cfg, start, relax, policy } = ctx;
  const out = [];
  const S = rec, x = S.x, y = S.y, z = S.z;
  const within = Math.max(Math.abs(x - start.x), Math.abs(z - start.z)) <= cfg.WORK_RADIUS && Math.abs(y - start.y) <= cfg.WORK_RADIUS;
  const sMode = S.mode;
  const remBreaks = relax.limits ? Infinity : ctx.res.breaksLeft - S.breaks;
  const remPlaces = Math.min(relax.limits ? Infinity : ctx.res.placesLeft, relax.blocks ? Infinity : ctx.res.invBlocks) - S.places;
  const allowPlace = !!(policy.allowPlace || relax.place);

  const inWin = (px, py, pz) => Math.max(Math.abs(px - start.x), Math.abs(pz - start.z)) <= cfg.WALK_SIGHT && Math.abs(py - start.y) <= cfg.WALK_SIGHT;
  const unk = () => { R.touchedUnknown = false; };

  // 歩行・掘り・階段掘り (dy = -1/0/+1)
  for (const [dx, dz] of DIRS) {
    const nx = x + dx, nz = z + dz;
    for (const dy of [0, 1, -1]) {
      const ny = y + dy;
      if (!inWin(nx, ny, nz)) continue;
      if (sMode === "climb" && dy !== 0) continue; // はしご上の縦移動は climb 辺が担う
      unk();
      const req = [];
      if (dy === 0) req.push([nx, y, nz], [nx, y + 1, nz]);
      else if (dy === 1) req.push([x, y + 2, z], [nx, y + 1, nz], [nx, y + 2, nz]);
      else req.push([nx, y + 1, nz], [nx, y, nz], [nx, y - 1, nz]);
      const breaks = []; let bad = false; const cells = [[nx, ny, nz]];
      const waterOk = sMode === "wade" || sMode === "swim" || R(nx, ny, nz, null, "body").k === "water";
      for (const [qx, qy, qz] of req) {
        const info = R(qx, qy, qz, null, "body"); cells.push([qx, qy, qz]);
        if (info.k === "open" || info.k === "climb") continue;
        if (info.k === "water" && waterOk) continue;
        if (info.k === "solid" && within) {
          // 自分の支持セル (今立っている床) は掘らない: 要求セルは常に足元より上か、水平移動の先なので該当しない
          const v = breakVerdict(R, qx, qy, qz, null, ctx);
          if (v === null) { breaks.push({ x: qx, y: qy, z: qz }); continue; }
          if (breaks.gate === undefined) breaks.gate = v;
        }
        bad = true; break;
      }
      if (bad) continue;
      if (breaks.length > remBreaks - 0) continue;
      const ovr = breaks.length ? new Map(breaks.map((b) => [keyOf(b.x, b.y, b.z), infoOfType("minecraft:air")])) : null;
      const ni = nodeInfo(R, nx, ny, nz, ovr, cfg);
      if (!ni.ok) continue;
      if (ni.mode === "swim" && !(policy.allowSwim || relax.swim)) continue;
      // 床セルの再確認: 掘った/掘らないに関わらず、床は固体で安全 (nodeInfo が見ている)。
      let cost = (dy === 1 ? cfg.COST.rise : dy === -1 ? cfg.COST.drop : cfg.COST.walk) + ni.extra;
      if (ni.mode === "wade") cost += cfg.COST.wade - cfg.COST.walk; else if (ni.mode === "swim") cost += cfg.COST.swim - cfg.COST.walk;
      for (const [ax, az] of DIRS) { if (R(nx + ax, ny, nz + az, null, "body").k === "lava") { cost += cfg.COST.lavaNear; break; } }
      cost += breaks.length * cfg.COST.dig;
      const method = breaks.length ? (dy === 0 ? "dig_through" : dy > 0 ? "stair_dig_up" : "stair_dig_down") : ni.mode === "wade" ? "wade" : ni.mode === "swim" ? "swim" : "walk";
      out.push({ to: { x: nx, y: ny, z: nz, mode: ni.mode }, method, cost, changes: breaks.length, breaks, places: 0, rises: 0, cells, touchesUnknown: R.touchedUnknown });
    }
  }

  // 昇降 (climb): はしご・ツタの区間が観測済みで連続しているとき。身体の実行可否が未実証のため caps.climb が真のときだけ使う
  if (cfg.ENABLE.climb && sMode === "climb") {
    for (const dy of [1, -1]) {
      unk();
      const ny = y + dy; if (!inWin(x, ny, z)) continue;
      const ni = nodeInfo(R, x, ny, z, null, cfg);
      if (!ni.ok || ni.mode !== "climb") continue;
      if (!(ctx.caps?.climb === true || relax.climb)) continue;
      out.push({ to: { x, y: ny, z, mode: "climb" }, method: "climb", cost: cfg.COST.climb, changes: 0, breaks: [], places: 0, rises: 0, cells: [[x, ny, z], [x, ny + 1, z]], touchesUnknown: R.touchedUnknown, needs: "climb" });
    }
  }
  // 昇降へ入る: 水平に隣のはしご・ツタのセルへ入るのは通常の walk 辺 (nodeInfo が climb を許す) が担う

  // 積み上げ (stack_up): 隣のセルに段を 1 つ置いて、その上へ歩いて登る。teleport しない。置く→1 段上り の繰り返しで N 段
  if (within && allowPlace && remPlaces >= 1 && S.rises < (relax.pillar ? Infinity : cfg.PILLAR_MAX) && (sMode === "land" || sMode === "wade")) {
    for (const [dx, dz] of DIRS) {
      unk();
      const ax = x + dx, az = z + dz, ay = y; // 置くセル (足元と同じ高さの隣)
      const dyc = y + 1;
      if (!inWin(ax, dyc, az)) continue;
      const cA = R(ax, ay, az, null, "body");
      if (cA.k !== "open") continue;
      if (R(x, y + 2, z, null, "body").k !== "open") continue; // 跳ぶ頭上
      const ovr = new Map([[keyOf(ax, ay, az), infoOfType("minecraft:stone")]]);
      const ni = nodeInfo(R, ax, dyc, az, ovr, cfg);
      if (!ni.ok || ni.mode !== "land") continue;
      out.push({ to: { x: ax, y: dyc, z: az, mode: "land" }, method: "stack_up", cost: cfg.COST.place + cfg.COST.rise, changes: 1, breaks: [], places: 1, rises: 1, place: { x: ax, y: ay, z: az }, cells: [[ax, ay, az], [ax, dyc, az], [ax, dyc + 1, az], [x, y + 2, z]], touchesUnknown: R.touchedUnknown });
    }
  }

  // 落下 (fall): 定義済み。有効化は単位D (ENABLE.fall)。方針 allowDrop も必要。戻れることは条件にしない
  if ((cfg.ENABLE.fall && policy.allowDrop) || relax.drop) {
    for (const [dx, dz] of DIRS) {
      const nx = x + dx, nz = z + dz;
      unk();
      if (R(nx, y, nz, null, "body").k !== "open" || R(nx, y + 1, nz, null, "body").k !== "open") continue;
      for (let n = 2; n <= cfg.FALL_MAX; n++) {
        const ny = y - n; if (!inWin(nx, ny, nz)) break;
        if (R(nx, ny + 1, nz, null, "body").k !== "open") break; // 落下の柱は空いていること
        const ni = nodeInfo(R, nx, ny, nz, null, cfg);
        if (ni.ok && ni.mode === "land") {
          const cells = []; for (let q = y; q >= ny - 1; q--) cells.push([nx, q, nz]);
          out.push({ to: { x: nx, y: ny, z: nz, mode: "land" }, method: "fall", cost: cfg.COST.fall + n, changes: 0, breaks: [], places: 0, rises: 0, cells, touchesUnknown: R.touchedUnknown, needs: ctx.cfg.ENABLE.fall && policy.allowDrop ? null : "drop", drop: n });
          break;
        }
        if (R(nx, ny, nz, null, "body").k !== "open") break;
      }
    }
  }

  // 橋かけ (bridge): 定義だけ。単位I で有効化 (ENABLE.bridge)。両岸観測・隙間 ≤ BRIDGE_MAX・溶岩の上は架けない
  if (cfg.ENABLE.bridge && within && allowPlace && remPlaces >= 1 && (sMode === "land") && (S.bridgeRun || 0) < cfg.BRIDGE_MAX) {
    for (const [dx, dz] of DIRS) {
      unk();
      const nx = x + dx, nz = z + dz;
      const f = R(nx, y, nz, null, "body"), h = R(nx, y + 1, nz, null, "body"), b = R(nx, y - 1, nz, null, "floor");
      if (f.k !== "open" || h.k !== "open" || (b.k !== "open" && b.k !== "water")) continue;
      if (R(nx, y - 2, nz, null, "floor").k === "lava") continue;
      out.push({ to: { x: nx, y, z: nz, mode: "land" }, method: "bridge", cost: cfg.COST.place + cfg.COST.walk, changes: 1, breaks: [], places: 1, rises: 0, place: { x: nx, y: y - 1, z: nz }, cells: [[nx, y, nz], [nx, y + 1, nz], [nx, y - 1, nz]], touchesUnknown: R.touchedUnknown, bridgeStep: true });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 失敗の保持キー: 目標 × 辺 × 手段 × 観測根拠の版 × 能力条件
// ---------------------------------------------------------------------------
export function targetKeyOf(target) {
  if (!target) return "none";
  if (target.kind === "block") return "b:" + keyOf(target.cell.x, target.cell.y, target.cell.z);
  if (target.kind === "entity") return "e:" + target.entityId; // 個体で固定 (位置の更新では変わらない)
  if (target.kind === "position") return "p:" + keyOf(F(target.pos.x), F(target.pos.y), F(target.pos.z));
  return "r:" + (target.center ? keyOf(target.center.x, target.center.y, target.center.z) + "/" + (target.radius ?? 0) : String((target.cells || []).length));
}
// 辺が依存した全セルの typeId を畳んだ根拠の版。関係のないセルの観測更新では変わらない
export function edgeEvidence(R, edge) {
  let s = ""; for (const [x, y, z] of edge.cells) { s += R(x, y, z, null, "body").id + ";"; }
  return hash32(s);
}
export function capKeyOf(policy, caps, res) {
  return `d${policy.allowDig ? 1 : 0}p${policy.allowPlace ? 1 : 0}b${res.invBlocks > 0 ? 1 : 0}c${caps?.climb ? 1 : 0}s${policy.allowSwim ? 1 : 0}`;
}
export const edgeId = (from, edge) => `${keyOf(from.x, from.y, from.z)}>${keyOf(edge.to.x, edge.to.y, edge.to.z)}`;

// ---------------------------------------------------------------------------
// 局所探索 (再開可能)。辞書式の費用: 地形変更の数 → 費用。
// ---------------------------------------------------------------------------
const KEY_SCALE = 1e5;
export function createSearch(p) {
  const { cfg, start, req, policy, caps } = p;
  const relax = p.relax || {};
  const R = p.reader || makeReader(p.read, { relaxUnknown: !!relax.unknown });
  const res = p.res; // { breaksLeft, placesLeft, invBlocks }
  const failures = p.failures || null, targetKey = p.targetKey || "t", capKey = p.capKey || "";
  const tp = targetPoint(req.target), slack = arrivalSlack(req, cfg);
  const h = (n) => { if (!tp) return 0; const d = Math.hypot(n.x + 0.5 - tp.x, (n.y + cfg.EYE - tp.y) * 1.2, n.z + 0.5 - tp.z); return Math.max(0, d - slack); };
  const nodes = new Map(), heap = new Heap();
  const sNi = nodeInfo(R, start.x, start.y, start.z, null, cfg);
  const startMode = p.startMode || (sNi.ok ? sNi.mode : "land");
  const sRec = { x: start.x, y: start.y, z: start.z, mode: startMode, k: 0, changes: 0, cost: 0, breaks: 0, places: 0, rises: 0, bridgeRun: 0, prev: null, edge: null, closed: false };
  nodes.set(keyOf(start.x, start.y, start.z), sRec); heap.push(0, sRec);
  const ctx = { cfg, start, relax, policy, caps, res, R };
  const h0 = h(start);
  let expansions = 0, found = null, firstKey = Infinity, hintRec = null, done = false, budgetCut = false, skippedByFailure = 0, bestPartial = { rec: sRec, h: h0 }, unknownEdges = 0, goalUnknown = null;
  const hint = p.standHint || null;
  const chainOvr = (rec) => { // 経路上で掘った/置いたセルの上書き (LOS 用)
    let m = null;
    for (let r = rec; r && r.prev; r = r.prev) {
      const e = r.edge; if (!e) continue;
      for (const b of e.breaks || []) { (m ??= new Map()).set(keyOf(b.x, b.y, b.z), infoOfType("minecraft:air")); }
      if (e.place) (m ??= new Map()).set(keyOf(e.place.x, e.place.y, e.place.z), infoOfType("minecraft:stone"));
    }
    return m;
  };
  function goalAt(rec) {
    const ovr = chainOvr(rec);
    const c = arrivalCheck(R, req, rec, rec.mode, ovr, cfg);
    if (c.unknown && !goalUnknown) goalUnknown = { x: rec.x, y: rec.y, z: rec.z, at: c.at };
    return c.ok;
  }
  function step(maxPops) {
    // v0.5.394: 予算は常に有限。未指定・非有限 (Infinity 等) は cfg.STEP_BUDGET を使う
    if (!(typeof maxPops === "number" && Number.isFinite(maxPops) && maxPops >= 0)) maxPops = finiteBudget(cfg.STEP_BUDGET, APPROACH.STEP_BUDGET);
    let pops = 0;
    while (!done && pops < maxPops) {
      const top = heap.pop();
      if (!top) { done = true; break; }
      const rec = top[1];
      if (rec.closed) continue;
      if (found && top[0] > firstKey + cfg.HINT_SLACK) { done = true; break; }
      rec.closed = true; expansions++; pops++;
      const hv = h(rec); if (hv < bestPartial.h - 1e-9 || (Math.abs(hv - bestPartial.h) < 1e-9 && rec.k < bestPartial.rec.k)) bestPartial = { rec, h: hv };
      if (goalAt(rec)) {
        if (!found) { found = rec; firstKey = rec.k; if (!hint) { done = true; break; } }
        if (hint && rec.x === hint.x && rec.y === hint.y && rec.z === hint.z && rec.changes === found.changes) { hintRec = rec; }
      }
      if (expansions >= cfg.MAX_EXPANSIONS) { done = true; budgetCut = true; break; }
      for (const e of expandNode(R, rec, ctx)) {
        if (e.needs === "climb" && !(caps?.climb === true || relax.climb)) continue;
        if (e.needs === "drop" && !relax.drop) continue;
        if (failures && failures.size && !relax.failures) {
          const fk = failKey(targetKey, rec, e, R, capKey);
          if (failures.has(fk)) { skippedByFailure++; continue; }
        }
        const breaks = rec.breaks + e.breaks.length, places = rec.places + e.places, rises = rec.rises + e.rises;
        if ((!relax.limits && (breaks > res.breaksLeft || places > res.placesLeft)) || (!relax.blocks && places > res.invBlocks)) continue;
        if (e.touchesUnknown) unknownEdges++;
        const changes = rec.changes + e.changes, cost = rec.cost + e.cost, k = changes * KEY_SCALE + cost;
        const nk = keyOf(e.to.x, e.to.y, e.to.z), old = nodes.get(nk);
        if (old && old.k <= k) continue;
        const nrec = { x: e.to.x, y: e.to.y, z: e.to.z, mode: e.to.mode, k, changes, cost, breaks, places, rises, bridgeRun: e.bridgeStep ? (rec.bridgeRun || 0) + 1 : 0, prev: rec, edge: e, closed: false, from: rec };
        nodes.set(nk, nrec); heap.push(k, nrec);
      }
    }
    if (!done && !heap.size) done = true;
    return { done, expansions };
  }
  function pathOf(rec) { const steps = []; for (let r = rec; r && r.prev; r = r.prev) steps.push({ from: { x: r.prev.x, y: r.prev.y, z: r.prev.z, mode: r.prev.mode }, ...r.edge }); return steps.reverse(); }
  function result() {
    const goal = hintRec || found;
    return {
      done, budgetCut, expansions, skippedByFailure, unknownEdges, found: !!goal, goalUnknown,
      steps: goal ? pathOf(goal) : null, goalNode: goal ? { x: goal.x, y: goal.y, z: goal.z, mode: goal.mode } : null, cost: goal ? goal.cost : null, changes: goal ? goal.changes : null,
      partial: !goal ? { steps: pathOf(bestPartial.rec), node: { x: bestPartial.rec.x, y: bestPartial.rec.y, z: bestPartial.rec.z }, h: bestPartial.h, h0, cost: bestPartial.rec.cost } : null,
      touchedUnknown: R.touchedUnknown, reads: R.reads(), reader: R,
    };
  }
  return { step, result, reader: R, relax };
}
export function failKey(targetKey, from, edge, R, capKey) {
  return `${targetKey}|${edgeId(from, edge)}|${edge.method}|${edgeEvidence(R, edge)}|${capKey}`;
}

// 失敗が尽きたか・policy が原因かを見分ける診断。厳密探索が失敗したときだけ呼ぶ。
// 各段で 1 つだけ緩めた探索をして、通るなら「その緩和を要したこと」を理由として返す (BLOCKED の理由の根拠)。
//
// v0.5.394 費用の上限化: 段の集合・順序・理由は従来のまま、内部探索の実行だけを run (生成関数) に委ねる。
//   - 同期版 diagnose(p): 内部探索 1 本ごとに p.stepBudget (既定 cfg.DIAG_STEP_BUDGET) の有限予算。予算内に終わらなかった
//     探索は「通らなかった」ではなく判定不能 (inconclusive) とし、その段から先の理由は確定しない
//     ({ reason: null, inconclusive: true, detail: { stage, relaxed } })。後段の理由で代用しない (優先順位を守る)。
//   - 再開可能版 createDiagnosis(p).step(budget): 1 回の呼び出しで内部探索の合計 budget ノードまで展開し、尽きたら
//     次の呼び出しで同じ探索の続きから再開する。終わるまで結論を出さないため、結論は無制限に回した場合と同じ。
// 探索 1 本の総量は従来どおり cfg.MAX_EXPANSIONS で終わる (budgetCut は従来どおり「この探索では見つからなかった」)。
const DIAG_INCONCLUSIVE = Symbol("diagnose_inconclusive");
function* diagnoseSteps(p, run) {
  const base = { ...p, relax: {}, reader: undefined };
  const tryRelax = function* (relax) { const r = yield* run({ ...base, relax }); if (r === DIAG_INCONCLUSIVE) return r; return r.found ? r : null; };
  const { policy, res, cfg } = p;
  const inconclusive = (stage, relaxed) => ({ reason: null, inconclusive: true, detail: { stage, relaxed }, via: [], relaxed: null });
  // 観測を増やせば解ける (未観測を通れると仮定した探索でだけ前進できる) か。観測は親の判断 (方針変更) を要さないので、方針の緩和より先に見る
  const unknownCheck = function* () {
    const s0r = yield* run({ ...base }); if (s0r === DIAG_INCONCLUSIVE) return s0r;
    const ur = yield* run({ ...base, relax: { unknown: true } }); if (ur === DIAG_INCONCLUSIVE) return ur;
    if (ur.found || (ur.partial && s0r.partial && ur.partial.h < s0r.partial.h - 0.5)) return { reason: "unknown_space", detail: { frontier: ur.found ? firstUnknownPrefix(ur.steps) : firstUnknownPrefix(ur.partial.steps) }, via: ur.found ? ur.steps.map((s) => s.method) : [], relaxed: { unknown: true } };
    return null;
  };
  const order = [];
  if (p.failures && p.failures.size) order.push([{ failures: true }, "exhausted", {}]);
  for (const [relax, reason, detail] of order) { const r = yield* tryRelax(relax); if (r === DIAG_INCONCLUSIVE) return inconclusive(reason, relax); if (r) return { reason, detail, via: r.steps.map((s) => s.method), relaxed: relax }; }
  if (!p.skipUnknown) { const u = yield* unknownCheck(); if (u === DIAG_INCONCLUSIVE) return inconclusive("unknown_space", { unknown: true }); if (u) return u; }
  const rest = [];
  rest.push([{ climb: true }, "method_unavailable", { method: "climb" }]);
  rest.push([{ drop: true }, policy.allowDrop && !cfg.ENABLE.fall ? "method_unavailable" : "policy_forbids_drop", { method: "fall", enabled: !!cfg.ENABLE.fall }]);
  if (!policy.allowSwim) rest.push([{ swim: true }, "policy_forbids_swim", {}]);
  if (!policy.allowPlace) rest.push([{ place: true, blocks: true }, "policy_forbids_place", {}]);
  else rest.push([{ blocks: true }, "no_blocks", { inventory: res.invBlocks }]);
  rest.push([{ pillar: true, blocks: true, place: true }, "policy_limit", { limit: "pillar_max", max: cfg.PILLAR_MAX }]);
  rest.push([{ limits: true }, "policy_limit", {}]);
  if (!policy.allowDig) rest.push([{ dig: true }, "policy_forbids_dig", {}]);
  rest.push([{ dig: true, protect: true }, "protected", {}]);
  rest.push([{ dig: true, place: true, blocks: true, limits: true }, "policy_forbids_dig", { compound: true }]);
  for (const [relax, reason, detail] of rest) {
    const r = yield* tryRelax(relax);
    if (r === DIAG_INCONCLUSIVE) return inconclusive(reason, relax);
    if (r) return { reason, detail, via: r.steps.map((s) => s.method), relaxed: relax };
  }
  // 方針側の理由が無く、未観測を仮定すれば前進できる (観測待ちは既に尽きている): 観測の変化を待つ理由のまま返す
  if (p.skipUnknown) { const u = yield* unknownCheck(); if (u === DIAG_INCONCLUSIVE) return inconclusive("unknown_space", { unknown: true }); if (u) return { ...u, detail: { frontier: [], via: "observe_already_failed" } }; }
  return { reason: "no_path", detail: {}, via: [], relaxed: null };
}
// 同期版: 内部探索 1 本ごとに有限の予算。打ち切られたら inconclusive (理由なし = no_path とは扱わない)
export function diagnose(p) {
  const per = finiteBudget(p.stepBudget, finiteBudget(p.cfg?.DIAG_STEP_BUDGET, APPROACH.DIAG_STEP_BUDGET));
  const run = function* (args) { const s = createSearch(args); const st = s.step(per); return st.done ? s.result() : DIAG_INCONCLUSIVE; };
  return diagnoseSteps(p, run).next().value;
}
// 再開可能版: step(budget) は内部探索の合計で budget ノードまで展開する。戻り値 { done, result, spent }。
// done になるまで result は null (途中の段から理由を確定しない)。結論は無制限に回したときと同じ段・同じ理由になる。
export function createDiagnosis(p) {
  let left = 0, spent = 0, done = false, out = null;
  const run = function* (args) {
    const s = createSearch(args); let prev = 0;
    for (;;) {
      if (left <= 0) { yield; continue; }
      const st = s.step(left);
      const used = st.expansions - prev; prev = st.expansions; left -= used; spent += used;
      if (st.done) return s.result();
      if (used <= 0) left = 0; // 安全弁 (未完なら予算を使い切っているはず)
    }
  };
  const g = diagnoseSteps(p, run);
  return {
    step(budget) {
      if (done) return { done, result: out, spent };
      left = typeof budget === "number" && Number.isFinite(budget) && budget > 0 ? budget : 0;
      if (left <= 0) return { done, result: null, spent };
      const r = g.next();
      if (r.done) { done = true; out = r.value; }
      return { done, result: out, spent };
    },
    isDone: () => done,
    spent: () => spent,
  };
}
// relax.unknown の経路のうち、最初に UNKNOWN へ触れる辺の手前までの歩列 (観測できている境界まで近づく)
export function firstUnknownPrefix(steps) {
  const out = []; for (const s of steps) { if (s.touchesUnknown) break; out.push(s); } return out;
}
