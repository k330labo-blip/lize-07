// cave_explore.js — CAVE-EXPLORE-01: 掘っている途中で洞窟に出たら、まず洞窟を探索する (純粋 JS)。
//
// 段階: 見つける (detectCave) → 入るか決める (decideEnter) → 探索 (nextGoal) → 戻る (呼び出し側が記録した道を逆にたどる)。
// 見えているセルだけを使う (cellAt が null = 見えていない・読めない)。
//
// 決めごと (2026-12-02 主人と合意):
//   範囲: 入口から水平 64・上下 32 / 時間: 基本 6 分、鉱石が見つかり続ける間は延長して最大 12 分、2 分見つからなければ打ち切り
//   自発作業でも探索する / たいまつは 64 本を目安に作ってから入る。16 本未満なら浅い所だけ (水平 16・上下 8)
//   たいまつは入口と、通った道 8 ブロックごとに置く

export const CAVE = {
  MIN_AIR: 40,          // 洞窟とみなす空気のつながり (セル数)
  MIN_SPAN: 5,          // 2 軸以上でこの幅を超える
  SCAN_MAX: 1500,       // 1 回の走査で数える空気セルの上限
  SCAN_R: 24,           // 1 回の走査の半径
  RADIUS: 64, DY: 32,
  SHALLOW_RADIUS: 16, SHALLOW_DY: 8,
  BASE_MS: 360000, MAX_MS: 720000, DRY_MS: 120000,
  TORCH_GOAL: 64, TORCH_MIN: 16, TORCH_EVERY: 8,
  RESCAN_MS: 2000,      // 掘っている間の洞窟の見張りの間隔
  VISIT_R: 3,           // 行った場所の周りこの距離を「見た」ことにする
};

const AIR = new Set(["minecraft:air", "minecraft:cave_air"]);
const isAir = (id) => !!id && AIR.has(id);
const isLiquid = (id) => !!id && /(^|:)(flowing_)?(water|lava)$/.test(id);
export const isOreId = (id) => !!id && (/_ore$/.test(id) || id === "minecraft:ancient_debris");
const N6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const key = (x, y, z) => `${x},${y},${z}`;

// 今いる場所から空気のつながりをたどり、洞窟かどうかを判定する。
//   ignore: 自分で掘った坑道・螺旋のセル (Set "x,y,z")。これらは洞窟の空気に数えない (たどる道としては通る)。
//   戻り値: { cave, air, span, ores:[{x,y,z,typeId}], lava, water, sky, frontier:[{x,y,z}], why }
export function detectCave(cellAt, origin, { ignore = null, scanMax = CAVE.SCAN_MAX, scanR = CAVE.SCAN_R } = {}) {
  const o = { x: Math.floor(origin.x), y: Math.floor(origin.y), z: Math.floor(origin.z) };
  const seen = new Set([key(o.x, o.y, o.z)]); const q = [o];
  let air = 0, lava = 0, water = 0, sky = 0;
  const ores = new Map(); const frontier = [];
  let minX = o.x, maxX = o.x, minY = o.y, maxY = o.y, minZ = o.z, maxZ = o.z;
  while (q.length && seen.size < scanMax) {
    const c = q.shift();
    const own = ignore && ignore.has(key(c.x, c.y, c.z));
    if (!own) { air++; minX = Math.min(minX, c.x); maxX = Math.max(maxX, c.x); minY = Math.min(minY, c.y); maxY = Math.max(maxY, c.y); minZ = Math.min(minZ, c.z); maxZ = Math.max(maxZ, c.z); }
    let edge = false;
    for (const [dx, dy, dz] of N6) {
      const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz }; const k = key(n.x, n.y, n.z);
      if (seen.has(k)) continue;
      if (Math.abs(n.x - o.x) > scanR || Math.abs(n.y - o.y) > scanR || Math.abs(n.z - o.z) > scanR) { edge = true; continue; }
      const id = cellAt(n.x, n.y, n.z);
      if (id == null) { edge = true; continue; }
      if (isAir(id)) { seen.add(k); q.push(n); continue; }
      if (/lava/.test(id)) lava++; else if (/water/.test(id)) water++;
      if (isOreId(id) && !ores.has(k)) ores.set(k, { ...n, typeId: id });
    }
    if (edge && !own) frontier.push(c);
    if (!own && c.y > o.y + 6) { /* v0.5.343: 自分の竪穴の空は数えない (341: 螺旋の中から毎回 open_to_sky と判定し 2 秒ごとに約 1100 セル×上 12 を読んでいた) */ let open = true; for (let y = c.y + 1; y <= c.y + 12; y++) { const id = cellAt(c.x, y, c.z); if (id == null || !isAir(id)) { open = false; break; } } if (open) sky++; }
  }
  const spans = [maxX - minX + 1, maxY - minY + 1, maxZ - minZ + 1];
  const wide = spans.filter((s) => s >= CAVE.MIN_SPAN).length;
  let why = "ok", cave = true;
  if (air < CAVE.MIN_AIR) { cave = false; why = `small air=${air}`; }
  else if (wide < 2) { cave = false; why = `narrow span=${spans.join("x")}`; }
  else if (sky > 8) { cave = false; why = `open_to_sky sky=${sky}`; }
  return { cave, why, air, span: spans, ores: [...ores.values()], lava, water, sky, frontier };
}

// 入るか決める。wantOre(typeId) は今の工程で役立つ鉱石か (石炭はたいまつ用に常に役立つ)。
//   ctx: { hostiles, lavaNear, hpPct, toolFrac, freeSlots, torches, enabled }
export function decideEnter(found, ctx, wantOre) {
  if (!ctx.enabled) return { enter: false, why: "disabled" };
  if (!found || !found.cave) return { enter: false, why: found ? found.why : "none" };
  if ((ctx.hostiles || 0) > 0) return { enter: false, why: "hostile_visible" };
  if (ctx.lavaNear) return { enter: false, why: "lava_near" };
  if (Number.isFinite(ctx.hpPct) && ctx.hpPct < 0.5) return { enter: false, why: `hp=${Math.round(ctx.hpPct * 100)}%` };
  if (Number.isFinite(ctx.toolFrac) && ctx.toolFrac < 0.15) return { enter: false, why: "tool_worn" };
  if (Number.isFinite(ctx.freeSlots) && ctx.freeSlots < 2) return { enter: false, why: "inventory_full" };
  const useful = found.ores.filter((o) => wantOre(o.typeId));
  return { enter: true, why: `air=${found.air} ores=${found.ores.length} useful=${useful.length}`, shallow: (ctx.torches || 0) < CAVE.TORCH_MIN };
}

// 探索の上限 (範囲・時間)。延長は「直近に役立つ鉱石を取った」間だけ。
export function caveLimits(state, now) {
  const shallow = !!state.shallow;
  const R = shallow ? CAVE.SHALLOW_RADIUS : CAVE.RADIUS, DY = shallow ? CAVE.SHALLOW_DY : CAVE.DY;
  const age = now - state.startedAt;
  const sinceFind = now - (state.lastFindAt || state.startedAt);
  if (sinceFind >= CAVE.DRY_MS) return { stop: true, why: `dry ${Math.round(sinceFind / 1000)}s`, R, DY };
  const limit = state.lastFindAt && now - state.lastFindAt < CAVE.DRY_MS ? CAVE.MAX_MS : CAVE.BASE_MS;
  if (age >= Math.min(limit, CAVE.MAX_MS)) return { stop: true, why: `time ${Math.round(age / 1000)}s`, R, DY };
  return { stop: false, R, DY };
}
export function inRange(state, p) {
  const { R, DY } = caveLimits(state, state.startedAt);
  return Math.hypot(p.x - state.entry.x, p.z - state.entry.z) <= R && Math.abs(p.y - state.entry.y) <= DY;
}

// 次の行き先: 役立つ鉱石 (近い順、外したものは除く) → まだ見ていない洞窟の端 (近い順)。どちらも範囲内だけ。
export function nextGoal(state, found, pos, wantOre) {
  const skip = state.skip || {};
  const ores = found.ores.filter((o) => wantOre(o.typeId) && !skip[key(o.x, o.y, o.z)] && inRange(state, o))
    .map((o) => ({ ...o, d: Math.hypot(o.x + 0.5 - pos.x, o.y + 0.5 - pos.y, o.z + 0.5 - pos.z) })).sort((a, b) => a.d - b.d);
  if (ores.length) return { kind: "ore", cell: { x: ores[0].x, y: ores[0].y, z: ores[0].z }, typeId: ores[0].typeId, d: ores[0].d };
  const visited = state.visited || new Set();
  const seenNear = (c) => { for (const v of visited) { const [x, y, z] = v.split(",").map(Number); if (Math.abs(x - c.x) <= CAVE.VISIT_R && Math.abs(y - c.y) <= CAVE.VISIT_R && Math.abs(z - c.z) <= CAVE.VISIT_R) return true; } return false; };
  const fr = found.frontier.filter((c) => inRange(state, c) && !skip[key(c.x, c.y, c.z)] && !seenNear(c))
    .map((c) => ({ ...c, d: Math.hypot(c.x + 0.5 - pos.x, c.y - pos.y, c.z + 0.5 - pos.z) })).sort((a, b) => a.d - b.d);
  if (fr.length) return { kind: "frontier", cell: { x: fr[0].x, y: fr[0].y, z: fr[0].z }, d: fr[0].d };
  return { kind: "none" };
}

// 帰り道: 探索で通った点の列 (入口が先頭)。2 ブロック以上動いたら 1 点足す。
export function notePath(path, pos) {
  const last = path[path.length - 1];
  if (!last || Math.hypot(pos.x - last.x, pos.y - last.y, pos.z - last.z) >= 2) path.push({ x: pos.x, y: pos.y, z: pos.z });
  return path;
}
// ===== 段階3: 観測空間経由の洞窟検出 (点1 の供給置換) =====
// detectCave と同じ BFS 骨格だが、セル供給は「観測済みの空間」だけに限る。
//   observedAt(x,y,z): OBSERVED なセルは typeId、そうでなければ null を返す。
//   UNKNOWN は「無い」ではなく「分からない」: BFS は観測済み空気だけをたどり、
//   frontier は「観測済み空気に隣接する UNKNOWN」で作る (段階0 §1 の書き直し)。
//   走査上限で打ち切った場合は、未処理セルを acquisition-incomplete として残し、
//   枯渇 (exhausted) とは絶対に言わない。
//   frontier の各要素: {x,y,z,state:'unvisited'|'blocked'|'acquisition-incomplete',reason}
export function detectCaveObserved(observedAt, origin, { ignore = null, blocked = null, scanMax = CAVE.SCAN_MAX, scanR = CAVE.SCAN_R } = {}) {
  const o = { x: Math.floor(origin.x), y: Math.floor(origin.y), z: Math.floor(origin.z) };
  const empty = { cave: false, why: "origin_unknown", air: 0, span: [0, 0, 0], ores: [], lava: 0, water: 0, sky: 0, skyCeil: 0, skyUnknown: 0, skyCols: 0, frontier: [], truncated: false, exhausted: false };
  const startId = observedAt(o.x, o.y, o.z);
  if (startId == null || !isAir(startId)) return empty;
  const seen = new Set([key(o.x, o.y, o.z)]); const q = [o];
  let air = 0, lava = 0, water = 0, sky = 0, skyCeil = 0, skyUnknown = 0, skyCols = 0;
  const ores = new Map(); const frMap = new Map();
  let minX = o.x, maxX = o.x, minY = o.y, maxY = o.y, minZ = o.z, maxZ = o.z;
  const setFr = (c, state, reason) => {
    const k = key(c.x, c.y, c.z); const prev = frMap.get(k);
    const rank = { unvisited: 3, blocked: 2, "acquisition-incomplete": 1 };
    if (!prev || rank[state] > rank[prev.state]) frMap.set(k, { x: c.x, y: c.y, z: c.z, state, reason: reason || null });
  };
  while (q.length && seen.size < scanMax) {
    const c = q.shift();
    const own = ignore && ignore.has(key(c.x, c.y, c.z));
    if (!own) { air++; minX = Math.min(minX, c.x); maxX = Math.max(maxX, c.x); minY = Math.min(minY, c.y); maxY = Math.max(maxY, c.y); minZ = Math.min(minZ, c.z); maxZ = Math.max(maxZ, c.z); }
    for (const [dx, dy, dz] of N6) {
      const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz }; const k = key(n.x, n.y, n.z);
      if (seen.has(k)) continue;
      if (Math.abs(n.x - o.x) > scanR || Math.abs(n.y - o.y) > scanR || Math.abs(n.z - o.z) > scanR) { if (!own) setFr(c, "acquisition-incomplete", "scan_range"); continue; }
      const id = observedAt(n.x, n.y, n.z);
      if (id == null) { const isBlocked = blocked && blocked.has(key(c.x, c.y, c.z)); if (!own) setFr(c, isBlocked ? "blocked" : "unvisited", isBlocked ? "marked_blocked" : "unobserved_neighbour"); continue; }
      if (isAir(id)) { seen.add(k); q.push(n); continue; }
      if (/lava/.test(id)) lava++; else if (/water/.test(id)) water++;
      // CAVE-YIELD-01 修正1 (v0.5.365): 鉱石の登録は「洞窟側 (非 own) の空気に露出している」場合だけ。
      // 自分の坑道・階段セル (own) に隣接するだけの鉱石は坑道掘り leg の機会集合に属し、洞窟の完遂条件
      // (統合設計 §2.4「観測済みの露出鉱石の取り尽くし」) には数えない。s363-a a00: 坑道脇の岩盤内の
      // 石炭が洞窟の目標に選ばれ、エピソード全体を塞いだ。via は露出している空気セル (到達可能性の材料)。
      if (isOreId(id) && !own && !ores.has(k)) ores.set(k, { ...n, typeId: id, via: { x: c.x, y: c.y, z: c.z } });
    }
    if (!own && c.y > o.y + 6) {
      // 列の分類 (CAVE-YIELD-01 修正4, v0.5.365): 上 12 セルが全て観測済み空気 = 開けている証拠 (sky) /
      // 観測済み非空気を含む = 天井の証拠 (skyCeil) / 非空気は無いが未観測を含む = 不明 (skyUnknown)。
      // 従来は未観測を「開けていない」側へ倒していたため、地表では上空が未観測なだけで open_to_sky が
      // 効かず、浅い窪みが洞窟として通った (s363-a a03)。不明は「開けていない」ではなく「分からない」。
      skyCols++;
      let ceil = false, unknown = false;
      for (let y = c.y + 1; y <= c.y + 12; y++) { const id = observedAt(c.x, y, c.z); if (id == null) { unknown = true; continue; } if (!isAir(id)) { ceil = true; break; } }
      if (ceil) skyCeil++; else if (unknown) skyUnknown++; else sky++;
    }
  }
  const truncated = q.length > 0;
  if (truncated) for (const c of q) setFr(c, "acquisition-incomplete", "scan_limit");
  const frontier = [...frMap.values()];
  const spans = [maxX - minX + 1, maxY - minY + 1, maxZ - minZ + 1];
  const wide = spans.filter((s) => s >= CAVE.MIN_SPAN).length;
  let why = "ok", cave = true;
  if (air < CAVE.MIN_AIR) { cave = false; why = `small air=${air}`; }
  else if (wide < 2) { cave = false; why = `narrow span=${spans.join("x")}`; }
  else if (sky > 8) { cave = false; why = `open_to_sky sky=${sky}`; }
  // CAVE-YIELD-01 修正4 (v0.5.365): 天井の証拠が列の過半に無く、不明が「開けている証拠」を上回るなら
  // 入洞の根拠不足として棄却する (「洞窟が無い」とは言わない。UNKNOWN ≠ ABSENT)。
  else if (skyUnknown > sky && skyCeil * 2 < skyCols) { cave = false; why = `sky_unknown unknown=${skyUnknown} open=${sky} ceil=${skyCeil} cols=${skyCols}`; }
  const exhausted = !truncated && frontier.every((f) => f.state === "blocked");
  return { cave, why, air, span: spans, ores: [...ores.values()], lava, water, sky, skyCeil, skyUnknown, skyCols, frontier, truncated, exhausted };
}

// 洞窟の終了判定 (段階3): 時計と範囲ではなく「frontier 枯渇 + 露出鉱石の取り尽くし」。
//   役立つ鉱石が残る / 未到達 frontier が残る / 取得が不完全な frontier が残る → 続行。
//   frontier が blocked だけ → blocked_remain (理由つきで使い切り)。
//   frontier が空 → exhausted。
export function caveCompletion(found, wantOre, skip = {}) {
  if (!found) return { done: false, why: "no_scan" };
  const useful = (found.ores || []).filter((o) => wantOre(o.typeId) && !skip[key(o.x, o.y, o.z)]);
  if (useful.length) return { done: false, why: "ores_remain", ores: useful.length };
  const fr = found.frontier || [];
  const unvisited = fr.filter((f) => f.state === "unvisited").length;
  const incomplete = fr.filter((f) => f.state === "acquisition-incomplete").length;
  if (unvisited || incomplete) return { done: false, why: "frontier_remain", unvisited, incomplete };
  if (fr.length) return { done: true, why: "blocked_remain", blocked: fr.length };
  if (found.truncated) return { done: false, why: "scan_truncated" };
  return { done: true, why: "exhausted" };
}

// 観測空間版の次の行き先: 役立つ鉱石 (近い順) → frontier (試行回数が少ない順 → 近い順)。
// 範囲制限は無い (段階3で廃止)。blocked な frontier は候補にしない (理由は呼び出し側の
// blocked 記録に残る)。試行回数で回すことで、観測が進まない frontier 1 点への固着を防ぐ。
export function nextGoalObserved(state, found, pos, wantOre) {
  const skip = state.skip || {};
  const attempts = state.attempts || {};
  const ores = (found.ores || []).filter((o) => wantOre(o.typeId) && !skip[key(o.x, o.y, o.z)])
    .map((o) => ({ ...o, d: Math.hypot(o.x + 0.5 - pos.x, o.y + 0.5 - pos.y, o.z + 0.5 - pos.z) })).sort((a, b) => a.d - b.d);
  if (ores.length) return { kind: "ore", cell: { x: ores[0].x, y: ores[0].y, z: ores[0].z }, typeId: ores[0].typeId, d: ores[0].d };
  const fr = (found.frontier || []).filter((c) => c.state !== "blocked" && !skip[key(c.x, c.y, c.z)])
    .map((c) => ({ ...c, d: Math.hypot(c.x + 0.5 - pos.x, c.y + 0.5 - pos.y, c.z + 0.5 - pos.z), tries: attempts[key(c.x, c.y, c.z)] || 0 }))
    .sort((a, b) => (a.tries - b.tries) || (a.d - b.d));
  if (fr.length) return { kind: "frontier", cell: { x: fr[0].x, y: fr[0].y, z: fr[0].z }, state: fr[0].state, d: fr[0].d };
  return { kind: "none" };
}

// たいまつを作る量: 64 本まで。石炭 (無ければ木炭) 1 + 棒 1 で 4 本。棒は板材 2 で 4 本。
export function torchCraftPlan(inv, goal = CAVE.TORCH_GOAL) {
  const have = inv.torch || 0; if (have >= goal) return { batches: 0, sticksBatches: 0, why: "enough" };
  const want = Math.ceil((goal - have) / 4);
  const coal = (inv.coal || 0) + (inv.charcoal || 0);
  let sticks = inv.stick || 0; const planks = inv.planks || 0;
  const maxByCoal = Math.min(want, coal);
  let sticksBatches = 0;
  while (sticks < maxByCoal && (planks - (sticksBatches + 1) * 2) >= 0) { sticksBatches++; sticks += 4; }
  const batches = Math.min(maxByCoal, sticks);
  return { batches, sticksBatches, why: batches > 0 ? `torches+${batches * 4}` : (coal === 0 ? "no_coal" : "no_sticks") };
}
