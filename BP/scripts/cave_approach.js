// cave_approach.js — CAVE-APPROACH-01 (v0.5.377 移動1本化 単位D: 洞窟エピソードの一括移行)
//
// 設計: brain_parts/solutions/unified-approach/INTEGRATED_DESIGN.md §3.7 (入洞の状態遷移と帰還) / §6 単位D / §7 J-I2・J-I8。
// 洞窟セッション (main.js の caveSession 系) の移動要求を ApproachRequest として接近核 (approach.js) へ渡し、
// 結果 (ARRIVED / BLOCKED ...) でセッションの進行を駆動するための純粋部品。Minecraft API・getBlock には依存しない。
//
// 部品
//   CAVE_APPROACH         設計値 (校正可能) と一括移行のフラグ (ENABLED=false で 376 の経路へ切り戻せる)
//   goalSpec / returnSpec 洞窟の目標 (鉱石・frontier・接続口・帰還) → ApproachRequest。鉱石は「資源ブロックの座標」ではなく
//                         到達条件 work_ready で渡す (立ち位置候補の集合は接近核が求める)
//   ENTRY / enterCave     入洞の状態遷移 APPROACHING_ENTRY → ENTERED → EXPLORING。ENTERED は実身体の証拠なしに成立しない
//   resolveCompartment    錨の厳格化 (J-I8): 錨が再確認できなければ別区画で代用せず申告する
//   deferGate 系          入洞保留の区画単位の累積上限 (G3)

import { caveDeferSameKey, caveEntryDeferDecision, caveTargetInCompartment, selectCompartmentByAnchor, selectCompartment } from "./cave_explore.js";

export const CAVE_APPROACH = Object.freeze({
  ENABLED: true,                 // false: 単位D の移行を切り、376 の経路 (reachAssist・bodies.walkTo 直接) へ戻す
  OWNER: "cave_session",
  FALL_MAX: 3,                   // J-I2: 許容落差の初期値 (設計値。実測値ではない。BDS で校正)
  ENTRY_MAX_MS: 120000,          // APPROACHING_ENTRY に留まってよい上限 (作業待ちを含む)。超えたら入洞を取り下げる
  ANCHOR_LOST_MAX: 3,            // 錨が連続で再確認できなかった再走査の上限。超えたら帰還へ倒す
  DEFER_MAX_CAPS: 1,             // 同じ区画 (錨) で保留が上限 (10 回/45 秒) に達してよい回数。以後は保留せず入洞へ進む
  DEFER_LEDGER_TTL_MS: 600000,   // 保留の累積記録の有効期間
  ORE_HOLD_SLACK: 1.0,           // ARRIVED 後に作業側へ渡している鉱石の再確認の余裕 (WORK_REACH に足す)
  CORE_CFG: Object.freeze({ FALL_MAX: 3, ENABLE: Object.freeze({ fall: true }) }), // 接近核の落下反応を洞窟の文脈で有効化 (J-I2)
});

// ---- 方針 (policy): 洞窟の文脈の初期値 (J-I9 の「緩め」の範囲内。実測で校正) ----
export const CAVE_POLICY = Object.freeze({
  ore:      Object.freeze({ allowDig: true,  allowPlace: true, allowDrop: true, allowSwim: true, maxBlocks: 8, maxBreaks: 6 }),
  frontier: Object.freeze({ allowDig: false, allowPlace: true, allowDrop: true, allowSwim: true, maxBlocks: 8, maxBreaks: 0 }),
  portal:   Object.freeze({ allowDig: false, allowPlace: true, allowDrop: true, allowSwim: true, maxBlocks: 8, maxBreaks: 0 }),
  portal_dig: Object.freeze({ allowDig: true, allowPlace: true, allowDrop: true, allowSwim: true, maxBlocks: 32, maxBreaks: 64 }), // v0.5.385: 接続口が歩行・落下で届かない時の再試行 1 回分 (J-I9 の範囲)
  return:   Object.freeze({ allowDig: true,  allowPlace: true, allowDrop: true, allowSwim: true, maxBlocks: 8, maxBreaks: 16 }),
});

const F = Math.floor;
const ck = (c) => `${F(c.x)},${F(c.y)},${F(c.z)}`;
const centerOf = (c) => ({ x: F(c.x) + 0.5, y: F(c.y), z: F(c.z) + 0.5 });

// 洞窟の目標 {kind: "ore"|"frontier", cell, typeId?} → { key, kind, cell, req }。portal は接続口 (錨セル)
export function goalSpec(goal, { portal = false, dig = false, taskId = null } = {}) {
  const cell = { x: F(goal.cell.x), y: F(goal.cell.y), z: F(goal.cell.z) };
  if (goal.kind === "ore") {
    return { key: `ore:${ck(cell)}`, kind: "ore", cell, req: { ownerId: CAVE_APPROACH.OWNER, taskId, target: { kind: "block", cell, expected: goal.typeId || null, evidence: "observed" }, arrival: "work_ready", policy: { ...CAVE_POLICY.ore } } };
  }
  const kind = portal ? "portal" : "frontier";
  return { key: `${kind}:${ck(cell)}${portal && dig ? ":dig" : ""}`, kind, cell, req: { ownerId: CAVE_APPROACH.OWNER, taskId, target: { kind: "position", pos: centerOf(cell), evidence: "observed" }, arrival: "occupy", tolerance: portal ? 0 : 1, policy: { ...CAVE_POLICY[portal && dig ? "portal_dig" : kind] } } };
}

// 帰還: 目標は入口。経由点グラフ (実通行辺) は記憶＋費用ヒントとして、次の経由点を中間の接近目標にする。
// hint=false なら入口そのものを通常の接近の目標として渡す (経由点が使えない・グラフが尽きた場合)
export function returnSpec({ entry, waypoint = null, taskId = null }) {
  const useWp = !!waypoint;
  const cell = useWp ? { x: F(waypoint.x), y: F(waypoint.y), z: F(waypoint.z) } : { x: F(entry.x), y: F(entry.y), z: F(entry.z) };
  const isEntry = !useWp || ck(cell) === ck(entry);
  return { key: `return:${ck(cell)}`, kind: "return", cell, hint: useWp && !isEntry ? "route" : null, isEntry, req: { ownerId: CAVE_APPROACH.OWNER, taskId, target: { kind: "position", pos: centerOf(cell), evidence: "memory" }, arrival: "occupy", tolerance: 1, policy: { ...CAVE_POLICY.return } } };
}

// ---- 入洞の状態遷移 ----
export const ENTRY = Object.freeze({ APPROACHING_ENTRY: "APPROACHING_ENTRY", ENTERED: "ENTERED", EXPLORING: "EXPLORING" });
export const ENTRY_BASIS = Object.freeze(["already_inside", "inside_compartment", "portal_arrived"]);
const NEXT = { [ENTRY.APPROACHING_ENTRY]: ENTRY.ENTERED, [ENTRY.ENTERED]: ENTRY.EXPLORING };

export function newEntry(now, extra = {}) { return { state: ENTRY.APPROACHING_ENTRY, since: now, basis: null, enteredAt: null, ...extra }; }

// ENTERED は実身体の証拠 (基準と実姿勢) が揃った時だけ成立する。記録 (cave:enter) はこの関数が ok を返した後でだけ出す。
// 戻り値 { ok, from, to, why? }。失敗しても state は変えない
export function enterCave(entry, evidence) {
  if (!entry || entry.state !== ENTRY.APPROACHING_ENTRY) return { ok: false, why: "not_approaching", from: entry ? entry.state : null };
  if (!evidence || !ENTRY_BASIS.includes(evidence.basis)) return { ok: false, why: "no_basis", from: entry.state };
  const p = evidence.pose;
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return { ok: false, why: "no_real_pose", from: entry.state };
  entry.state = ENTRY.ENTERED; entry.basis = evidence.basis; entry.enteredAt = evidence.now ?? null; entry.pose = { x: p.x, y: p.y, z: p.z };
  return { ok: true, from: ENTRY.APPROACHING_ENTRY, to: ENTRY.ENTERED, basis: evidence.basis };
}
export function startExploring(entry) {
  if (!entry || entry.state !== ENTRY.ENTERED) return { ok: false, why: "not_entered" };
  entry.state = ENTRY.EXPLORING; return { ok: true, from: ENTRY.ENTERED, to: ENTRY.EXPLORING };
}
// 実身体の足元が区画の内側 (または接続口に面している) か。cellSet は認定時の区画のセル集合
export function bodyInsideCompartment(cellSet, pose) {
  if (!cellSet || !pose) return false;
  return caveTargetInCompartment({ cellSet }, { x: pose.x, y: pose.y, z: pose.z });
}

// ---- 錨の厳格化 (J-I8) ----
// 戻り値 { status, comp, via, reason? }
//   anchor             錨を含む区画が今回の分類にある
//   anchor_unconfirmed 錨があるのに再確認できない: 別区画で代用しない (comp=null)。親へ理由つきで申告する
//   legacy_select      錨が無い (認定が錨を持たなかった) 場合だけ従来の入口セル基準の選択
//   none               区画が取れない
export function resolveCompartment(classified, st, pos) {
  const anchorCell = st && st.anchorCell;
  if (anchorCell) {
    const comp = selectCompartmentByAnchor(classified, anchorCell);
    if (comp) return { status: "anchor", comp, via: "anchor" };
    return { status: "anchor_unconfirmed", comp: null, via: null, reason: !classified || !Array.isArray(classified.compartments) ? "no_classification" : "anchor_not_in_any_compartment", anchorKey: st.anchorKey || null, anchorCell: ck(anchorCell) };
  }
  const e = st && st.entry;
  const comp = (e && selectCompartment(classified, { x: F(e.x), y: F(e.y), z: F(e.z) })) || (pos && selectCompartment(classified, { x: F(pos.x), y: F(pos.y), z: F(pos.z) })) || null;
  return comp ? { status: "legacy_select", comp, via: "entry_or_pos" } : { status: "none", comp: null, via: null };
}
// 錨の未確認を数える。戻り値 { lost, abort }。確認できたらカウンタを戻す
export function noteAnchorStatus(cs, res) {
  if (res.status === "anchor_unconfirmed") { cs.anchorLost = (cs.anchorLost || 0) + 1; return { lost: cs.anchorLost, abort: cs.anchorLost >= CAVE_APPROACH.ANCHOR_LOST_MAX }; }
  cs.anchorLost = 0; return { lost: 0, abort: false };
}

// ---- 入洞保留の区画単位の累積上限 (G3) ----
// 376 の上限 (10 回/45 秒) は上限に達すると状態を消すため、同じ区画が再認定されるたびに 1 から数え直していた。
// 台帳 (ledger) は区画 (錨) 単位に「上限へ達した回数」を保持し、DEFER_MAX_CAPS を超えたら保留しない (=入洞へ進む)。
export function deferLedgerOf(holder) { return holder.caveDeferLedger || (holder.caveDeferLedger = {}); }
// DEFER-ANCHOR-01 (v0.5.383): 台帳のキーも完全一致でなく近傍 (caveDeferSameKey) で引く。錨が掘削前線と共に動いても同じ区画の累積を引き継ぐ。
export function deferLedgerKey(ledger, key) {
  if (!key || !ledger) return null;
  if (ledger[key]) return key;
  for (const k of Object.keys(ledger)) if (caveDeferSameKey(k, key)) return k;
  return null;
}
// DEFER-KEY-FOLLOW-01 (v0.5.386): 近傍一致したエントリは現在のキーへ付け替える (最初のキーに固定すると、錨が NEAR を超えて
// 少しずつ動いた時に使い切りを見失う)。caps / defers / at は保持。付け替え先が既にあれば合体させず据え置く。firstKey は観測専用
function followDeferKey(ledger, from, to) {
  if (from === to || ledger[to]) return from;
  const e = ledger[from]; e.firstKey ??= from; ledger[to] = e; delete ledger[from];
  return to;
}
export function deferSpent(ledger, key, now) {
  if (!key || !ledger) return false;
  const lk = deferLedgerKey(ledger, key); if (lk == null) return false; const e = ledger[lk];
  if (now - (e.at || 0) > CAVE_APPROACH.DEFER_LEDGER_TTL_MS) { delete ledger[lk]; return false; }
  followDeferKey(ledger, lk, key);
  return (e.caps || 0) >= CAVE_APPROACH.DEFER_MAX_CAPS;
}
export function noteDeferCap(ledger, key, count, now) {
  if (!key || !ledger) return null;
  let lk = deferLedgerKey(ledger, key); if (lk != null) lk = followDeferKey(ledger, lk, key); const e = ledger[lk != null ? lk : key] || (ledger[key] = { caps: 0, defers: 0, at: now });
  e.caps++; e.defers += count || 0; e.at = now; return e;
}
// 保留の判定: 台帳が使い切りなら保留しない (spent)。そうでなければ 376 の判定をそのまま使う。cap に当たったら台帳へ積む
export function deferGate(ledger, state, key, now) {
  if (deferSpent(ledger, key, now)) return { defer: false, action: "spent", count: ledger[deferLedgerKey(ledger, key)].defers, spent: true }; // DEFER-ANCHOR-01 (v0.5.383): 近傍キーで使い切りになった場合も台帳の実キーで引く
  const d = caveEntryDeferDecision(state || null, key, now);
  if (!d.defer && d.action === "cap") noteDeferCap(ledger, key, d.count, now);
  return d;
}

// ---- 結果の分類 ----
export function classify(res) {
  const s = res && res.status;
  if (s === "ARRIVED") return "arrived";
  if (s === "BLOCKED") return "blocked";
  if (s === "CANCELLED") return "cancelled";
  return "running"; // RUNNING / WAITING / SUSPENDED / BUSY / 未取得
}
// 鉱石を作業側へ渡したまま (ARRIVED の結果を保持) 実身体が離れていないか。離れていれば再要求する
export function oreHoldValid(pose, cell, workReach = 4.0) {
  if (!pose || !cell) return false;
  return Math.hypot(cell.x + 0.5 - pose.x, cell.y + 0.5 - (pose.y + 1.62), cell.z + 0.5 - pose.z) <= workReach + CAVE_APPROACH.ORE_HOLD_SLACK;
}
