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

// ORE-ATTR-01 (v0.5.379, work-v378-cert-analysis/ANALYSIS §3 原因1): 鉱石の登録。
// 365 修正1 は「露出面 (via) の空気セルが非 own のときだけ登録」としたが、床鉱石の
// 露出面は真上の1セルしか無く、入洞時の歩行・掘削で own に落ちて永遠に登録できなかった
// (77 run で帰属した床鉄は 24 個中 1 個)。登録は via の own/非 own を問わず行い、
// レコードに via と viaOwn を残す。同じ鉱石が非 own の空気にも露出している場合は
// 非 own の via を優先する (帰属の従来動作を保つ)。
// D3 決定 (2026-12-05): 自分の坑道の壁に自然に露出して観測できた天然鉱石は取ってよい。
// 365 で own 限定を入れた理由 (s363-a a00: 坑道脇の鉱石がエピソードを塞いだ) への配慮は、
// 帰属先を「隣接する自然区画 (接続口)」に限ること (detectCaveClassified) と、直接目標化が
// 注文対象種に限られること (ORE-DIRECT-01) で担保する。
function registerOre(ores, k, n, id, c, own) {
  const prev = ores.get(k);
  if (!prev || (prev.viaOwn && !own)) ores.set(k, { ...n, typeId: id, via: { x: c.x, y: c.y, z: c.z }, viaOwn: !!own });
}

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
      // (旧 CAVE-YIELD-01 修正1 v0.5.365: own 隣接の鉱石は登録しない → ORE-ATTR-01 で廃止。via は露出している空気セル = 到達可能性の材料)
      // ORE-ATTR-01 (v0.5.379): 登録は via の own/非 own を問わない (viaOwn を残す)。
      if (isOreId(id)) registerOre(ores, k, n, id, c, own);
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
  // VIS-379 (v0.5.379): 登録しなかった鉱石のカウント。ORE-ATTR-01 の後は own 理由の登録漏れは
  // 無い (oreMiss.own は常に 0 = 規則の実施記録)。oreViaOwn は own 隣接のみで登録した鉱石数。
  let oreViaOwn = 0; for (const ore of ores.values()) if (ore.viaOwn) oreViaOwn++;
  return { cave, why, air, span: spans, ores: [...ores.values()], lava, water, sky, skyCeil, skyUnknown, skyCols, frontier, truncated, exhausted, oreMiss: { own: 0, other: 0 }, oreViaOwn };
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
// FRONTIER-FLOOR-01 (v0.5.374, work-v372-goal-loop/ANALYSIS §1.3・§6-2): opts.belowIdAt
// (セル直下の観測 typeId を返す関数。UNKNOWN は null) が渡された場合は、直下が観測済みの
// 固体 (立てる床) である frontier を、同じ試行回数の中では優先する。s372-f では入洞位置が
// 空洞の碗の約10セル上方で、選ばれた frontier が全て足場のない空中セルだったため、
// reachAssist の手当て (高い場合と葉の上だけ) が効かず walkTo も到達にならなかった。
// 優先は並べ替えだけで、床を確認できないセルを候補から外すことはしない (UNKNOWN を
// 「床が無い」とは扱わない)。opts が無い呼び出しでは従来どおりの並びになる。
export function nextGoalObserved(state, found, pos, wantOre, opts = {}) {
  const skip = state.skip || {};
  const attempts = state.attempts || {};
  const ores = (found.ores || []).filter((o) => wantOre(o.typeId) && !skip[key(o.x, o.y, o.z)])
    .map((o) => ({ ...o, d: Math.hypot(o.x + 0.5 - pos.x, o.y + 0.5 - pos.y, o.z + 0.5 - pos.z) })).sort((a, b) => a.d - b.d);
  if (ores.length) return { kind: "ore", cell: { x: ores[0].x, y: ores[0].y, z: ores[0].z }, typeId: ores[0].typeId, d: ores[0].d };
  const belowIdAt = opts && typeof opts.belowIdAt === "function" ? opts.belowIdAt : null;
  const fr = (found.frontier || []).filter((c) => c.state !== "blocked" && !skip[key(c.x, c.y, c.z)])
    .map((c) => {
      let stand = 0;
      if (belowIdAt) { let bid = null; try { bid = belowIdAt(c.x, c.y - 1, c.z); } catch {} stand = bid != null && !isAir(bid) && !/water|lava/.test(bid) ? 0 : 1; }
      return { ...c, d: Math.hypot(c.x + 0.5 - pos.x, c.y + 0.5 - pos.y, c.z + 0.5 - pos.z), tries: attempts[key(c.x, c.y, c.z)] || 0, stand };
    })
    .sort((a, b) => (a.tries - b.tries) || (a.stand - b.stand) || (a.d - b.d));
  if (fr.length) return { kind: "frontier", cell: { x: fr[0].x, y: fr[0].y, z: fr[0].z }, state: fr[0].state, d: fr[0].d };
  return { kind: "none" };
}

// ===== 分類器 第1弾 (v0.5.367): 区画分け + 鉱石の露出面の帰属 + 3値分類器 =====
// 設計の正: brain_parts/solutions/ravine-support/DEFINITION.md (3層モデル・区画単位・
// C1〜C6 の3値条件・多軸ラベル) と DESIGN.md §1〜§2・§7 (第1弾の範囲)。
// 動機 (実測 s366-a): 発見の仕組み自体は動作したが、意図的洞窟は open_to_sky
// (sky=152列) で棄却された。空洞の空気成分に Bot 自身の縦坑 (上空へ接続) が含まれ、
// 空洞ごと「空が見える空間」に分類されていた。成分全体で空を数える限り、縦坑と
// つながった洞窟は構造的に全て落ちる。→ 成分を接続口 (自分の掘削セル・他の区画との
// 隣接) で区画に切り分け、空・規模・水・岩種の評価を区画ごとに行う。
// 鉱石の帰属も同じ言葉で直す: 鉱石は「露出している面 (via の空気セル) が属する区画」
// のものとする (365 修正1 の via を区画へ接続)。坑道脇の鉱石は坑道側の区画 (または
// own 区画) に属し、洞窟区画の目標には入らない。
// 適用はセッション経路のみ (J6 決定: legacy caveGate には適用しない)。渓谷の
// 列プロファイルと降下は第2弾 (本弾では渓谷は分類して記録するだけ、の対象でもない:
// 形状ラベルは cave / depression / other まで)。

// C6 の対象岩種 (鉱石を含みうる岩種。露出した鉱石自体も証拠に数える)。
export const ORE_HOST_ROCKS = new Set(["minecraft:stone", "minecraft:deepslate", "minecraft:andesite", "minecraft:diorite", "minecraft:granite", "minecraft:tuff"]);
// 分類器の閾値 (決定済みの値だけを使う):
//   DEPTH_MIN=4 (C4 奥行き, D1 決定) / HOST_MIN=8 + HOST_SPREAD=3 (C6 絶対数方式, D2 決定)
//   FLOOD_RATIO=0.5 (C5 帯水層, J1 決定) / TALL 系は C3 規模 (DESIGN §2.3 の Codex 案:
//   高さ3の列が 2x3 のまとまり + 体積40以上。Claude 案の12本連結との校正は段階5)
//   C1_MIN_DETERMINED=8 (C1 の最低証拠量, v0.5.370 で導入した暫定の校正値。
//   DEFINITION.md の C1 へ校正値として追記済み。段階5で校正する)
export const CAVE_CLASSIFY = {
  DEPTH_MIN: 4, HOST_MIN: 8, HOST_SPREAD: 3, FLOOD_RATIO: 0.5,
  TALL_MIN: 3, TALL_CLUSTER_MIN: 6, CEIL_UP: 12, C1_MIN_DETERMINED: 8,
  // NEAR-ORIGIN (v0.5.371): 候補の残存判定 (nearOrigin) で、接続口が起点から
  // この距離 (マンハッタン) 以内にある区画だけを near とする。階段坑の水平
  // ずれ (2〜3) と縦の余裕 (3〜4) を覆う校正値。
  NEAR_PORTAL_DIST: 6,
};
const isCanopy = (id) => !!id && /(_leaves|_log|_wood)$/.test(id); // C1: 木・葉は天井に数えない
const ARTIFICIAL_IDS = new Set(["minecraft:ladder", "minecraft:rail", "minecraft:golden_rail", "minecraft:detector_rail", "minecraft:activator_rail", "minecraft:web"]);
const isArtificial = (id) => !!id && (ARTIFICIAL_IDS.has(id) || /(_planks|_fence|_fence_gate)$/.test(id));

// 観測空間版の検出 + 区画分け + 3値分類。BFS 骨格は detectCaveObserved と同じで、
// セル供給は observedAt のみ (実読みはしない)。追加で次を記録する:
//   - 全空気セルの own 印 (ignore 集合) → 区画は非 own セルの連結成分として切り分ける
//   - 空気セルに隣接する観測済み固体・液体セル (区画ごとの岩種・水の集計の材料)
//   - 鉱石は via (露出元の空気セル) の属する区画へ帰属させる
// 戻り値: { compartments: [区画...], originComp, originOwn, ownCells, truncated, ores, frontier }
//   区画は detectCaveObserved の found と同じ形のフィールド (air/span/ores/frontier/
//   water/lava/sky/skyCeil/skyUnknown/skyCols/cave/why) を持ち、そのまま完遂判定・
//   目標選択・decideEnter に渡せる。加えて conditions (C1〜C6 の {v:'T'|'F'|'U', 根拠})
//   と labels ({shape, origin, knowledge, missing, target, reason}) を持つ。
//   v0.5.371: 接続口の錨セル (anchorCell) と起点からの距離 (portalDist) も持つ
//   (同一性キー・nearOrigin・偵察ゲートの材料。詳細は集計部の PORTAL-ID コメント)。
export function detectCaveClassified(observedAt, origin, { ignore = null, blocked = null, scanMax = CAVE.SCAN_MAX, scanR = CAVE.SCAN_R, ownKnown = null } = {}) {
  const o = { x: Math.floor(origin.x), y: Math.floor(origin.y), z: Math.floor(origin.z) };
  const empty = { compartments: [], originComp: null, originOwn: false, ownCells: 0, truncated: false, ores: [], frontier: [], oreMiss: { own: 0, noComp: 0, other: 0 }, oreRegistered: 0, oreViaOwn: 0 };
  const startId = observedAt(o.x, o.y, o.z);
  if (startId == null || !isAir(startId)) return empty;
  const hasOwnHistory = ownKnown != null ? !!ownKnown : !!(ignore && ignore.size > 0);
  const cells = new Map(); // key -> {x,y,z,own}
  const seen = new Set([key(o.x, o.y, o.z)]); const q = [{ ...o }];
  const ores = new Map(); const frMap = new Map();
  const solidAdj = new Map(); // 固体セル key -> {x,y,z,typeId, air:Set(空気セル key)}
  const waterAdj = new Map(); const lavaAdj = new Map();
  const setFr = (c, state, reason) => {
    const k = key(c.x, c.y, c.z); const prev = frMap.get(k);
    const rank = { unvisited: 3, blocked: 2, "acquisition-incomplete": 1 };
    if (!prev || rank[state] > rank[prev.state]) frMap.set(k, { x: c.x, y: c.y, z: c.z, state, reason: reason || null });
  };
  while (q.length && seen.size < scanMax) {
    const c = q.shift();
    const ck = key(c.x, c.y, c.z);
    const own = !!(ignore && ignore.has(ck));
    cells.set(ck, { x: c.x, y: c.y, z: c.z, own });
    for (const [dx, dy, dz] of N6) {
      const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz }; const k = key(n.x, n.y, n.z);
      if (seen.has(k)) continue;
      if (Math.abs(n.x - o.x) > scanR || Math.abs(n.y - o.y) > scanR || Math.abs(n.z - o.z) > scanR) { if (!own) setFr(c, "acquisition-incomplete", "scan_range"); continue; }
      const id = observedAt(n.x, n.y, n.z);
      if (id == null) { const isBlocked = blocked && blocked.has(ck); if (!own) setFr(c, isBlocked ? "blocked" : "unvisited", isBlocked ? "marked_blocked" : "unobserved_neighbour"); continue; }
      if (isAir(id)) { seen.add(k); q.push(n); continue; }
      // 隣接する非空気セルは区画集計の材料として記録する (追加の読みはしない: BFS が既に読んだセルの再利用)
      const adjMap = /lava/.test(id) ? lavaAdj : /water/.test(id) ? waterAdj : solidAdj;
      let rec = adjMap.get(k); if (!rec) { rec = { x: n.x, y: n.y, z: n.z, typeId: id, air: new Set() }; adjMap.set(k, rec); }
      rec.air.add(ck);
      // ORE-ATTR-01 (v0.5.379): 登録は via の own/非 own を問わない (via と viaOwn を残す)。帰属 (comp.ores) は下の区画集計で決める
      if (isOreId(id)) registerOre(ores, k, n, id, c, own);
    }
  }
  const truncated = q.length > 0;
  if (truncated) for (const c of q) if (!(ignore && ignore.has(key(c.x, c.y, c.z)))) setFr(c, "acquisition-incomplete", "scan_limit");
  const frontierAll = [...frMap.values()];

  // --- 区画分け: 非 own セルの連結成分。own セルは自前のグループに分ける ---
  const compOf = new Map(); // 空気セル key -> 区画オブジェクト (自然区画のみ)
  const groupOf = new Map(); // 空気セル key -> グループキー ("n<id>" 自然 / "o<id>" own)
  const comps = [];
  const ownGroups = [];
  {
    let nid = 0, oid = 0;
    for (const [k, cell] of cells) {
      if (groupOf.has(k)) continue;
      const group = []; const gq = [cell]; groupOf.set(k, cell.own ? `o${oid}` : `n${nid}`);
      while (gq.length) {
        const c = gq.shift(); group.push(c);
        for (const [dx, dy, dz] of N6) {
          const nk = key(c.x + dx, c.y + dy, c.z + dz); if (groupOf.has(nk)) continue;
          const nc = cells.get(nk); if (!nc || nc.own !== cell.own) continue;
          groupOf.set(nk, cell.own ? `o${oid}` : `n${nid}`); gq.push(nc);
        }
      }
      if (cell.own) { ownGroups.push(group); oid++; } else { const comp = { id: nid, cells: group }; comps.push(comp); for (const c of group) compOf.set(key(c.x, c.y, c.z), comp); nid++; }
    }
  }
  const originKey = key(o.x, o.y, o.z);
  const originCell = cells.get(originKey);
  const originComp = originCell && !originCell.own ? compOf.get(originKey) : null;
  const originGroup = groupOf.get(originKey) || null;

  // --- 区画ごとの集計と分類 ---
  for (const comp of comps) {
    const cellSet = new Set(comp.cells.map((c) => key(c.x, c.y, c.z)));
    comp.cellSet = cellSet;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const portals = new Set(); const adjGroups = new Set(); const originPortals = [];
    for (const c of comp.cells) {
      minX = Math.min(minX, c.x); maxX = Math.max(maxX, c.x); minY = Math.min(minY, c.y); maxY = Math.max(maxY, c.y); minZ = Math.min(minZ, c.z); maxZ = Math.max(maxZ, c.z);
      for (const [dx, dy, dz] of N6) {
        const nk = key(c.x + dx, c.y + dy, c.z + dz);
        if (cellSet.has(nk)) continue;
        if (cells.has(nk)) { portals.add(key(c.x, c.y, c.z)); const g = groupOf.get(nk); if (g) adjGroups.add(g); if (originGroup != null && g === originGroup) originPortals.push(c); }
      }
    }
    comp.span = [maxX - minX + 1, maxY - minY + 1, maxZ - minZ + 1];
    comp.air = comp.cells.length;
    comp.adjacentGroups = adjGroups;
    // PORTAL-ID (v0.5.371, work-v370-analysis/ANALYSIS §6 案2・案4): 接続口の錨と
    // 距離。錨 = 起点グループ (自分のいる坑道) に隣接する区画側セルのうち起点に
    // 最も近いもの (同距離は座標の辞書順で決定的に選ぶ)。同一性キー
    // (cave_discovery_math の caveCompartmentKey) の材料で、区画の実セルなので
    // 区画が成長しても接続口が動かない限り変わらない。portalDist は起点から錨
    // までのマンハッタン距離で、起点が区画の中にある場合は 0、起点グループに
    // 接していない区画では null (接続口が確認できない)。
    comp.anchorCell = null;
    comp.portalDist = comp === originComp ? 0 : null;
    if (originPortals.length) {
      let best = null, bestD = Infinity;
      for (const c of originPortals) {
        const d = Math.abs(c.x - o.x) + Math.abs(c.y - o.y) + Math.abs(c.z - o.z);
        if (d < bestD || (d === bestD && best && (c.x < best.x || (c.x === best.x && (c.y < best.y || (c.y === best.y && c.z < best.z)))))) { best = c; bestD = d; }
      }
      comp.anchorCell = { x: best.x, y: best.y, z: best.z };
      if (comp !== originComp) comp.portalDist = bestD;
    }
    // NEAR-ORIGIN (v0.5.371, ANALYSIS §6 案3): 残存判定は「起点グループ (坑道
    // 全体) への隣接」では広すぎた (地表で坑道に接する区画が、坑道の底にいる
    // 時点でも候補に残り続けた)。接続口が起点の近傍 (NEAR_PORTAL_DIST 以内)
    // にある場合だけ near とする。
    comp.nearOrigin = comp === originComp || (comp.portalDist != null && comp.portalDist <= CAVE_CLASSIFY.NEAR_PORTAL_DIST) || comp.cells.some((c) => Math.abs(c.x - o.x) + Math.abs(c.y - o.y) + Math.abs(c.z - o.z) <= 1);
    // 列の分類 (C1): 区画の列ごとに最上部セルから上を見て、天井の証拠/開けている証拠/不明を数える。
    // 365 の列分類 (起点+6 より上のセルだけ) と違い、区画の全列を最上部から数える (J7 の広げる方向)。
    const colYs = new Map();
    for (const c of comp.cells) { const ck2 = `${c.x},${c.z}`; if (!colYs.has(ck2)) colYs.set(ck2, []); colYs.get(ck2).push(c.y); }
    let ceil = 0, open = 0, unknownCols = 0; const tallCols = [];
    for (const [ck2, ys] of colYs) {
      ys.sort((a, b) => a - b);
      let run = 1, maxRun = 1; for (let i = 1; i < ys.length; i++) { run = ys[i] === ys[i - 1] + 1 ? run + 1 : 1; maxRun = Math.max(maxRun, run); }
      if (maxRun >= CAVE_CLASSIFY.TALL_MIN) { const [cx, cz] = ck2.split(",").map(Number); tallCols.push({ x: cx, z: cz }); }
      const top = ys[ys.length - 1]; const [cx, cz] = ck2.split(",").map(Number);
      // 列の判定: 最上部セルから上 12 を見る。非空気に当たれば天井の証拠 (木・葉は
      // 天井に数えず「開けている」側)、12 セル全て観測済み空気でも開けている証拠。
      // 上端が未観測で切れている列 (地表の空気の塊など) は、列内のどれかのセルで
      // 「上 12 が全て観測済み空気」が成り立てば開けている証拠として数える。
      let cls = null, sawUnknown = false;
      for (let y = top + 1; y <= top + CAVE_CLASSIFY.CEIL_UP; y++) {
        const id = observedAt(cx, y, cz);
        if (id == null) { sawUnknown = true; continue; }
        if (isAir(id)) continue;
        cls = isCanopy(id) ? "open" : "ceil"; break;
      }
      if (cls == null && !sawUnknown) cls = "open";
      if (cls == null) {
        cls = "unknown";
        for (const y0 of ys) { let allAir = true; for (let y = y0 + 1; y <= y0 + CAVE_CLASSIFY.CEIL_UP; y++) { const id = observedAt(cx, y, cz); if (id == null || !isAir(id)) { allAir = false; break; } } if (allAir) { cls = "open"; break; } }
      }
      if (cls === "ceil") ceil++; else if (cls === "open") open++; else unknownCols++;
    }
    comp.skyCeil = ceil; comp.sky = open; comp.skyUnknown = unknownCols; comp.skyCols = colYs.size;
    // C3 の材料: 高さ3以上の列の最大の連結まとまり (水平4近傍) とその外接箱
    let tallCluster = 0, tallBox = [0, 0];
    {
      const tset = new Set(tallCols.map((t) => `${t.x},${t.z}`)); const tseen = new Set();
      for (const t of tallCols) {
        const tk = `${t.x},${t.z}`; if (tseen.has(tk)) continue;
        const cl = []; const cq = [t]; tseen.add(tk);
        let mnx = t.x, mxx = t.x, mnz = t.z, mxz = t.z;
        while (cq.length) { const c = cq.shift(); cl.push(c); mnx = Math.min(mnx, c.x); mxx = Math.max(mxx, c.x); mnz = Math.min(mnz, c.z); mxz = Math.max(mxz, c.z); for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nk = `${c.x + dx},${c.z + dz}`; if (tset.has(nk) && !tseen.has(nk)) { tseen.add(nk); const [nx, nz] = nk.split(",").map(Number); cq.push({ x: nx, z: nz }); } } }
        if (cl.length > tallCluster) { tallCluster = cl.length; tallBox = [mxx - mnx + 1, mxz - mnz + 1]; }
      }
    }
    comp.tallCols = tallCols.length; comp.tallCluster = tallCluster; comp.tallBox = tallBox;
    // C4 の材料: 接続口 (portal セル) から区画内をたどる経路距離の最大値
    let depth = null;
    {
      const starts = comp.cells.filter((c) => portals.has(key(c.x, c.y, c.z)));
      const startCells = starts.length ? starts : (cellSet.has(originKey) ? [originCell] : []);
      if (startCells.length) {
        const dist = new Map(); const dq = [];
        for (const c of startCells) { dist.set(key(c.x, c.y, c.z), 0); dq.push(c); }
        depth = 0;
        while (dq.length) { const c = dq.shift(); const d = dist.get(key(c.x, c.y, c.z)); depth = Math.max(depth, d); for (const [dx, dy, dz] of N6) { const nk = key(c.x + dx, c.y + dy, c.z + dz); if (!cellSet.has(nk) || dist.has(nk)) continue; dist.set(nk, d + 1); dq.push(cells.get(nk)); } }
      }
    }
    comp.depth = depth;
    // C5/C6 の材料: 区画の空気に隣接する液体・固体セル (BFS の副産物)
    const waterSet = new Set(), lavaSet = new Set(), hostMap = new Map(), boundarySet = new Set();
    let artificial = false;
    const absorb = (adj, fn) => { for (const rec of adj.values()) { for (const ak of rec.air) if (cellSet.has(ak)) { fn(rec); break; } } };
    absorb(waterAdj, (rec) => waterSet.add(key(rec.x, rec.y, rec.z)));
    absorb(lavaAdj, (rec) => lavaSet.add(key(rec.x, rec.y, rec.z)));
    absorb(solidAdj, (rec) => { boundarySet.add(key(rec.x, rec.y, rec.z)); if (ORE_HOST_ROCKS.has(rec.typeId) || isOreId(rec.typeId)) hostMap.set(key(rec.x, rec.y, rec.z), rec); if (isArtificial(rec.typeId)) artificial = true; });
    comp.water = waterSet.size; comp.lava = lavaSet.size;
    const hostCells = [...hostMap.values()];
    let spread = 0; for (const h of hostCells) for (const h2 of hostCells) spread = Math.max(spread, Math.hypot(h.x - h2.x, h.y - h2.y, h.z - h2.z));
    comp.host = hostCells.length; comp.hostSpread = spread; comp.boundary = boundarySet.size; comp.artificial = artificial;
    // 鉱石と frontier の帰属 (via / frontier セルの属する区画)
    // ORE-ATTR-01 (v0.5.379): 帰属規則。(1) via が区画の cellSet に入る → 帰属 (従来どおり)。
    // (2) via が own セルでも、その own セルが当該区画のセルと6近傍で接している (接続口) → その区画へ帰属。
    // 区画分類 (非 own セルだけの連結成分・C1〜C6・C2) は一切変えない: 坑道が自然区画になることはなく、
    // 鉱石の帰属先が「隣接する自然区画」に限られるだけである (D3 決定の経緯は registerOre のコメント)。
    comp.ores = [...ores.values()].filter((ore) => cellSet.has(key(ore.via.x, ore.via.y, ore.via.z)) || (ore.viaOwn && N6.some(([dx, dy, dz]) => cellSet.has(key(ore.via.x + dx, ore.via.y + dy, ore.via.z + dz)))));
    comp.frontier = frontierAll.filter((f) => cellSet.has(key(f.x, f.y, f.z)));
    comp.truncated = false; // 区画内の未取得は frontier の acquisition-incomplete が担う
    // --- C1〜C6 の3値評価 ---
    const determined = ceil + open;
    const C1 = { v: "U", ceil, open, unknown: unknownCols, cols: comp.skyCols, determined };
    // CALIB-C1 (v0.5.370, work-v369-analysis/ANALYSIS §5-F2): 集約は DEFINITION.md の
    // 文面どおり「上方向を確定できた列 (ceil+open) のうち屋根列が過半」で判定する。
    // 367〜369 の実装には定義に無い追加ゲート (unknown 列 ≤ 確定列) があり、確定列が
    // 全列の半分に届かない空間は、確定列が全て天井でも C1=U のままだった (s369-a の
    // 最良 run: ceil=4/open=0/unknown=83 で U)。未確定列は分母に入れない。ただし
    // 確定列がごく少数でも T/F に倒すのは3値の趣旨 (「確認できなかった」を潰さない)
    // に反するため、最低証拠量の下限を置く: 確定列が C1_MIN_DETERMINED (8、暫定の
    // 校正値) 未満なら証拠不足として U のままにする。
    if (determined >= CAVE_CLASSIFY.C1_MIN_DETERMINED) { if (ceil * 2 > determined) C1.v = "T"; else if (open * 2 > determined) C1.v = "F"; }
    const C2 = { v: hasOwnHistory ? "T" : "U" }; // 非 own セルだけで構成される区画であることは構造上確定。掘削履歴そのものが無い場合は「自己掘削でない」と推定しない
    const C3 = { v: "U", air: comp.air, tallCols: comp.tallCols, cluster: tallCluster, box: tallBox };
    if (comp.air >= CAVE.MIN_AIR) C3.v = (tallCluster >= CAVE_CLASSIFY.TALL_CLUSTER_MIN && ((tallBox[0] >= 2 && tallBox[1] >= 3) || (tallBox[0] >= 3 && tallBox[1] >= 2))) ? "T" : "F";
    const C4 = { v: "U", depth };
    if (depth != null) { if (depth >= CAVE_CLASSIFY.DEPTH_MIN) C4.v = "T"; else if (!truncated) C4.v = "F"; }
    const ratio = comp.air + comp.water > 0 ? comp.water / (comp.air + comp.water) : 0;
    const C5 = { v: ratio >= CAVE_CLASSIFY.FLOOD_RATIO ? "F" : "T", water: comp.water, ratio };
    const C6 = { v: "U", host: comp.host, spread, boundary: comp.boundary };
    if (comp.host >= CAVE_CLASSIFY.HOST_MIN && spread >= CAVE_CLASSIFY.HOST_SPREAD) C6.v = "T";
    else if (comp.host === 0 && comp.boundary >= CAVE_CLASSIFY.HOST_MIN) C6.v = "F";
    comp.conditions = { C1, C2, C3, C4, C5, C6 };
    // --- 多軸ラベル ---
    const conds = [C1, C2, C3, C4, C5, C6];
    const missing = ["C1", "C2", "C3", "C4", "C5", "C6"].filter((n, i) => conds[i].v === "U");
    let target = "unknown", reason = missing.length ? `incomplete:${missing.join("+")}` : null;
    if (conds.every((c) => c.v === "T")) { target = "target"; reason = null; }
    else if (conds.some((c) => c.v === "F")) {
      target = "excluded";
      reason = C5.v === "F" ? "flooded" : C1.v === "F" ? "open" : C3.v === "F" ? "scale" : C6.v === "F" ? "rock" : C4.v === "F" ? "depth" : "own";
    }
    const shape = C1.v === "T" ? "cave" : C1.v === "F" ? (C3.v === "T" ? "other" : "depression") : "unknown";
    comp.labels = { shape, origin: artificial ? "artificial" : "unknown", knowledge: missing.length ? "incomplete" : "confirmed", missing, target, reason };
    comp.cave = target === "target";
    comp.why = comp.cave ? "ok" : `classify ${target}${reason ? ` ${reason}` : ""}`;
  }
  let ownCount = 0; for (const g of ownGroups) ownCount += g.length;
  // VIS-379 (v0.5.379, ANALYSIS §7): 帰属しなかった鉱石の理由別カウント。
  //   own    = via が own で、接続口帰属も付かなかった
  //   noComp = via が非 own なのにどの自然区画にも属さなかった
  //   other  = その他 (via セルが今回の BFS の空気セルに無い等)
  const attributed = new Set(); for (const comp of comps) for (const ore of comp.ores) attributed.add(key(ore.x, ore.y, ore.z));
  const oreMiss = { own: 0, noComp: 0, other: 0 }; let oreViaOwn = 0; const oreMissCells = { own: [], noComp: [], other: [] }; // VIS-383 (v0.5.383): miss セル内訳 (理由別 先頭 ORE_MISS_CELLS_MAX 件)
  for (const ore of ores.values()) {
    if (ore.viaOwn) oreViaOwn++;
    if (attributed.has(key(ore.x, ore.y, ore.z))) continue;
    const kind = ore.viaOwn ? "own" : cells.has(key(ore.via.x, ore.via.y, ore.via.z)) ? "noComp" : "other";
    oreMiss[kind]++;
    if (oreMissCells[kind].length < ORE_MISS_CELLS_MAX) oreMissCells[kind].push(`${ore.x},${ore.y},${ore.z}`); // VIS-383: 理由別の先頭数件の座標 (記録のみ)
  }
  return { compartments: comps, originComp, originOwn: !!(originCell && originCell.own), ownCells: ownCount, truncated, ores: [...ores.values()], frontier: frontierAll, oreMiss, oreMissCells, oreRegistered: ores.size, oreViaOwn };
}

// 分類結果から、指定セルを含む区画 → そのセルに隣接する区画 (空気の大きい順) の順で1つ選ぶ。
// 探索フェーズが「入洞した区画」の view を取り直すために使う (鉱石・frontier を区画内に限る)。
export function selectCompartment(classified, cell) {
  if (!classified || !cell || !Array.isArray(classified.compartments)) return null;
  const c = { x: Math.floor(cell.x), y: Math.floor(cell.y), z: Math.floor(cell.z) };
  const ck = key(c.x, c.y, c.z);
  for (const comp of classified.compartments) if (comp.cellSet && comp.cellSet.has(ck)) return comp;
  let best = null;
  for (const comp of classified.compartments) {
    for (const cc of comp.cells) if (Math.abs(cc.x - c.x) + Math.abs(cc.y - c.y) + Math.abs(cc.z - c.z) === 1) { if (!best || comp.air > best.air) best = comp; break; }
  }
  return best;
}

// ===== ENTRY-HOLD-01 / EPISODE-GRACE-01 (v0.5.373): 入洞保留の仕様化と開始直後の即枯渇の緩和 =====
// 根拠: work-v372-ores/ANALYSIS §2.1〜§2.3・§5.1。371 で鉱石が育ったのは偶然の
// 「入洞保留の窓」のおかげだった: 認定まで時間がかかり、その間に leg の天井鉱石の
// 先掘り作業が生成されて hold し (entry_deferred_work ×6)、保留の間に Bot が空洞内を
// 歩いて観測が蓄積し、区画が 296→575 へ成長して床鉱石が帰属した。372 では落下の
// 約1秒後に認定が来て、その時点で mTarget は立っていたが作業は未生成で、保留条件が
// 立たず即入洞になり、観測済みの一部だけの小区画 (鉱石なし) で frontier が尽きて
// 15秒で exhausted になった。即枯渇の経路自体は無変更のコードで、371 では鉱石が
// 常駐したため実行されなかっただけ (競合自体は 371 からあった潜在的な脆さ)。
// 対処は2点: (1) mTarget が認定区画内にある場合は作業の生成を待つ短い入洞保留を
// 仕様として入れる (371 のパターンを偶然でなく仕様にする)。(2) エピソード開始
// 直後の frontier 空は即 exhausted にせず、見回し+再走査を挟んでから判定する。
export const CAVE_ENTRY_HOLD = {
  // 保留の上限 15 秒: 371 の実測では落下→最初の認定に約7秒、保留は RESCAN (2秒)
  // 間隔で6回 (≈12秒の窓) だった。15秒はその窓を覆い、なお上限として効く長さ。
  // 保留中に r.work が生成されれば、従来の entry_deferred_work (作業がある間の保留)
  // が引き継ぐため、この上限が縛るのは「目標は立ったが作業は未生成」の隙間だけ。
  MS: 15000,
  // 消費済みの記録の保持 10 分: workBan の複数保持 (600000ms) と同じ桁。期限切れ・
  // 入洞まで進んだ区画では、同じ区画の再認定で保留を繰り返さない (入れ直し防止)。
  SPENT_MS: 600000,
};
export const CAVE_EPISODE_GRACE = {
  MAX: 2,          // 見回し+再走査の挟み込みは1エピソードで最大2回まで
  WINDOW_MS: 30000, // 開始から30秒以内だけ (372 の即枯渇は開始15秒で起きた)
  RESCAN_MS: 5000,  // 見回し (一巡 約1.2秒) と観測の蓄積を待ってから再走査する
};

// 目標セルが認定区画の「内側」にあるか: 区画の空気セルそのもの / 区画に帰属した
// 鉱石 / 区画の空気セルに面する (6近傍) セルのいずれか。鉱石は露出面 (via) で
// 帰属するため、掘る対象のブロックは通常は「面する」側で一致する。flat な検出
// 結果 (cellSet を持たない) では帰属した鉱石との一致だけで判定する。
export function caveTargetInCompartment(comp, cell) {
  if (!comp || !cell) return false;
  const cx = Math.floor(cell.x), cy = Math.floor(cell.y), cz = Math.floor(cell.z);
  const k = key(cx, cy, cz);
  if (comp.cellSet && comp.cellSet.has(k)) return true;
  if (Array.isArray(comp.ores) && comp.ores.some((o) => o.x === cx && o.y === cy && o.z === cz)) return true;
  if (comp.cellSet) for (const [dx, dy, dz] of N6) if (comp.cellSet.has(key(cx + dx, cy + dy, cz + dz))) return true;
  return false;
}

// 入洞保留の判定 (純粋)。hold: 現在の保留状態 {key, since} / spent: 消費済み
// {key, at} / compKey: 認定区画の同一性キー / inside: mTarget が区画内か。
// 戻り値の action: start (新規に保留を始める) / continue (保留中) / expire
// (上限に達した: 呼び出し側は消費済みに記録して入洞へ進む) / spent (消費済みの
// 区画: 保留しない) / none (対象外: 保留しない)。
export function caveEntryHoldDecision(hold, spent, compKey, inside, now) {
  if (!inside || !compKey) return { hold: false, action: "none" };
  if (spent && spent.key === compKey && now - (spent.at || 0) < CAVE_ENTRY_HOLD.SPENT_MS) return { hold: false, action: "spent" };
  if (hold && hold.key === compKey) {
    if (now - (hold.since || 0) >= CAVE_ENTRY_HOLD.MS) return { hold: false, action: "expire" };
    return { hold: true, action: "continue" };
  }
  return { hold: true, action: "start" };
}

// エピソード開始直後の exhausted を1回見送るか (純粋)。state は caveS の
// {exhaustDeferrals}、comp は caveCompletion の結果。frontier が文字どおり空
// (why=exhausted) の時だけが対象で、blocked_remain 等の他の終了は従来どおり。
export function caveExhaustGraceDue(state, comp, now, startedAt) {
  if (!state || !comp || !comp.done || comp.why !== "exhausted") return false;
  if ((state.exhaustDeferrals || 0) >= CAVE_EPISODE_GRACE.MAX) return false;
  if (startedAt != null && now - startedAt >= CAVE_EPISODE_GRACE.WINDOW_MS) return false;
  return true;
}

// UNREACH-ABORT-01 (v0.5.374, work-v372-goal-loop/ANALYSIS §1.4・§6-1): frontier の
// 到達不能 (give_up) が連続した場合の、エピソード側の打ち切り判定 (純粋)。
// caveCompletion は frontier が1件でも残れば frontier_remain で継続し、セッション
// 経路には時計の上限が無いため、到達できないセルを1件ずつ blocked 化して数百件
// 回し続ける形が無限化の本体だった (s372-f: frontier 472件を相手に19サイクル、
// run の tick 上限まで終了しなかった)。打ち切りは caveCompletion の意味論を変えず、
// 呼び出し側 (caveSessionExplore) が「到達 (frontier_reached) も収穫 (collect) も
// 無いまま give_up が連続した回数」を数えて帰還へ倒す。
// 閾値 3 の根拠: give_up 1サイクルは停滞見張り (REACH.STALL_MS 15秒) + 再走査で
// 約15〜17秒かかる。1〜2回の連続は単発の変なセル (地形の端・一時的な経路不良)
// で起こりうるが、blocked 化で候補から外した後もなお近い候補が連続で到達不能な
// のは、セル側でなく現在位置そのものが歩ける部分にいない形 (s372-f の実測形)
// であり、3回連続 (≈45〜50秒・進捗ゼロ) で位置の問題と判定する。到達か収穫が
// 1件でもあれば呼び出し側がカウンタを 0 に戻すため、進捗のあるエピソードは
// この打ち切りに届かない。
export const CAVE_GIVEUP_ABORT = {
  MAX: 3,
};
export function caveGiveUpAbortDue(giveUps) {
  return (giveUps | 0) >= CAVE_GIVEUP_ABORT.MAX;
}

// ===== ANCHOR-ENTRY-01 / DEFER-CAP-01 (v0.5.376, work-v374-goal/ANALYSIS §6): 認定区画への入洞の固定と、作業保留の上限 =====
// s374-b の根本問題: 「認定した区画へ入りに行く」動作が仕組みに無かった。
//   (1) 発見評価は鉱石のある区画を15回認定したが、全て entry_deferred_work
//       (作業中) で保留され、保留に上限も区画ごとの記録も無かった。保留の間に
//       通常 leg の出口規則が Bot を地表へ運び去った。
//   (2) 作業が空いた最初の評価で入洞が成立した先は、Bot の現在位置 (入口セル)
//       の周囲から選ばれた別の区画 (自分の掘り上がり縦坑、鉱石なし) だった。
//       探索側の区画選択が入口セル基準のため、認定候補と入洞区画が別物になる。
// 対処は3点: (a) 認定候補の同一性 (371 で安定化した錨セル) を保持し、入洞と
// 探索側の区画選択を錨で行う。Bot が区画の外にいる間は、最初の目標を接続口
// (錨セル) への移動にする。(b) mTarget が認定区画内にある場合は作業保留を
// 続けず、セッションがその作業を引き継いで入洞する (375 の経路保護
// SESSION-GOAL-GUARD-01 と同じ契約: セッションの鉱石目標は通常の作業経路で
// 掘る)。(c) mTarget が区画内に無い場合の保留にも区画単位の上限を設け、
// 上限後は候補を明示的に見送る (無限保留にしない)。
//
// 保留の種類の整理 (373 の ENTRY-HOLD-01 との役割分担):
//   - entry_deferred_target (373): mTarget が区画内にあるが作業が「まだ無い」
//     隙間の保留。作業の生成を待つ。上限 15 秒 (CAVE_ENTRY_HOLD.MS)。
//   - entry_deferred_work (366): 作業が「ある」間の保留。376 で上限と引き継ぎ
//     を追加した: mTarget が区画内なら保留せず引き継ぎ (handover)、区画外なら
//     下記の上限で見送る。
//   - 偵察の窓 (370) と EPISODE-GRACE (373) は保留ではなく観測・判定の猶予で、
//     ここでは触らない。
export const ORE_MISS_CELLS_MAX = 3; // VIS-383: discover_eval の miss セル座標の上限 (理由別・EV 肥大の防止)
export const CAVE_ENTRY_DEFER = {
  // 回数の上限 10: 371-c で観測の蓄積に有益だった保留の窓は6回だった。10 は
  // その窓に余裕を持たせた上限で、これを超えて同じ区画を保留し続けるのは
  // 「作業が終われば入る」前提が崩れている形 (374-b では15回続いた)。
  MAX: 10,
  // 時間の上限 45 秒: UNREACH-ABORT-01 の「約45〜50秒・進捗ゼロで位置の
  // 問題と判定する」と同桁、ENTRY-HOLD (15秒) の3倍。強制評価 (見回し完了後
  // の評価保証) で回数だけが速く積み上がる場合に備え、回数と時間の両方で縛る。
  MS: 45000,
  // DEFER-ANCHOR-01 (v0.5.383): 同じ区画とみなす錨キーの近傍半径 (ブロック・各軸)。E1 では錨 (接続口の区画側セル) が Bot の掘削前線と
  // 共に動き、保留 73 回でもキー完全一致の通算が 1 に戻り続けた。1 回の評価 (RESCAN 2 秒) の間に前線が進むのは掘削 1〜2 セルで、
  // 回数上限 10 の窓 (最短でも数秒〜45 秒) に対し 1 評価あたりの移動は 4 以内に収まる。通算は「前回のキー」との近傍で連鎖させる
  // (総移動量の上限ではなく 1 歩あたりの半径) ため、前線が動き続けても同じ保留として数え続ける。
  NEAR: 4,
};

// 保留キー ("p:x,y,z" 錨 / "c:x,y,z" 最小隅 / "t:x,y,z" 目標) が同じ区画か (純粋)。完全一致、または同じ種類で各軸 NEAR 以内。
// 種類が違うキー同士・解釈できないキーは完全一致のみ (近傍とみなさない = 別区画を巻き込まない)。
export function caveDeferSameKey(a, b, near = CAVE_ENTRY_DEFER.NEAR) {
  if (a === b) return true;
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ma = /^([pct]):(-?\d+),(-?\d+),(-?\d+)$/.exec(a), mb = /^([pct]):(-?\d+),(-?\d+),(-?\d+)$/.exec(b);
  if (!ma || !mb || ma[1] !== mb[1]) return false;
  return Math.abs(ma[2] - mb[2]) <= near && Math.abs(ma[3] - mb[3]) <= near && Math.abs(ma[4] - mb[4]) <= near;
}

// 作業保留 (entry_deferred_work) の区画単位の判定 (純粋)。state は呼び出し側が
// 保持する {key, count, since} (キー違い・未保持なら null)。戻り値:
//   start: 新しい区画の保留を始める (count=1 で state を作る)
//   continue: 保留を続ける (count を state へ書き戻す)
//   cap: 上限に達した (呼び出し側は候補を明示的に見送り、state を消す)
//   untracked: キーが無く数えられない (従来どおり保留だけする)
export function caveEntryDeferDecision(state, key, now) {
  if (!key) return { defer: true, action: "untracked", count: 0 };
  if (!state || !caveDeferSameKey(state.key, key)) return { defer: true, action: "start", count: 1 }; // DEFER-ANCHOR-01 (v0.5.383): キー完全一致でなく近傍の連鎖で同一区画とみなす
  const count = (state.count || 0) + 1;
  if (count > CAVE_ENTRY_DEFER.MAX || now - (state.since || now) >= CAVE_ENTRY_DEFER.MS) return { defer: false, action: "cap", count };
  return { defer: true, action: "continue", count };
}

// 錨セルを含む区画だけを選ぶ (純粋)。selectCompartment の隣接フォールバックは
// 使わない: 錨が今回の分類で未観測の時、隣の別区画 (自分の縦坑など) を
// 「入洞区画」として拾うのは 374-b の化けそのものである。錨を含む区画が
// 無ければ null を返し、呼び出し側が従来の入口セル選択へ倒す。
export function selectCompartmentByAnchor(classified, anchorCell) {
  if (!classified || !anchorCell || !Array.isArray(classified.compartments)) return null;
  const ak = key(Math.floor(anchorCell.x), Math.floor(anchorCell.y), Math.floor(anchorCell.z));
  for (const comp of classified.compartments) if (comp.cellSet && comp.cellSet.has(ak)) return comp;
  return null;
}

// 接続口 (錨セル) への移動を最初の目標にするか (純粋)。cs.portalPending は
// 入洞時点で「Bot が認定区画の内側・接続口の隣にいない」場合にだけ立つ。
// inside: 現在位置が区画の内側か接続口に面している (呼び出し側は pending を
// 解く)。due: まだ外にいて、錨が blocked 化もされていない。
export function cavePortalGoalDue(cs, comp, feet, anchorCell) {
  if (!cs || !cs.portalPending || !anchorCell || !feet) return { due: false, inside: false };
  if (caveTargetInCompartment(comp, feet)) return { due: false, inside: true };
  const ak = `${Math.floor(anchorCell.x)},${Math.floor(anchorCell.y)},${Math.floor(anchorCell.z)}`;
  if (cs.blocked && cs.blocked[ak]) return { due: false, inside: false };
  return { due: true, inside: false };
}

// ===== ORE-DIRECT-01 / DISCOVER-ALWAYS-01 / COLLECT-WORK-01 (v0.5.379, work-v378-cert-analysis/ANALYSIS §3 原因2・原因5) =====

// ORE-DIRECT-01: 見えた注文対象種の鉱石を、区画認定 (labels.target === "target") を待たずに
// 直接の作業目標にするための抽出 (純粋)。認定 (cave:found) の代替ではなく追加の入口である。
//   ores: 検出器が登録した観測済みの露出鉱石 (via 付き)。観測空間に無い鉱石・隠れた鉱石は
//         検出器が返さないので、ここへ入る時点で知覚原則は満たされている。
//   want(typeId): 現在の注文の対象種 (caveWantOre)。 banned(o): 外した鉱石 (workBan / st.skip) なら true。
// 対象外の鉱石・外した鉱石は返さない。距離の近い順。
// UNREACH-LEARN-01 (v0.5.383): farD (ブロック) を渡すと、pos からの距離が farD を超える鉱石は直接目標にしない (優先度を下げる =
// 直接目標の入口から外す。通常の区画認定・探索の鉱石としては従来どおり残る)。s382 の遠方鉱石型は d≈22 の地表鉱石へ goal_unreachable が
// 6〜12 回・cave:return 最大 28 回。farD は既存の設計値 CAVE.SHALLOW_RADIUS (16) を使う: 浅い洞窟として扱う半径で、これを超える鉱石は
// 「近づけば直接目標になる」(近づく過程で再び対象に入る) 扱いにし、遠いまま目標化して episode を消費させない。
export function caveDirectOres(ores, want, { banned = null, pos = null, farD = null } = {}) {
  const out = [];
  for (const o of ores || []) {
    if (!o || !isOreId(o.typeId) || !want(o.typeId)) continue;
    if (banned && banned(o)) continue;
    const d = pos ? Math.hypot(o.x + 0.5 - pos.x, o.y + 0.5 - pos.y, o.z + 0.5 - pos.z) : 0;
    if (pos && Number.isFinite(farD) && d > farD) continue;
    out.push({ ...o, d });
  }
  return out.sort((a, b) => a.d - b.d);
}

// ORE-DIRECT-01: 直接目標化したエピソードの探索フェーズで、検出結果 (found) へ直接目標の鉱石を
// 足す (純粋・非破壊)。観測空間で今も鉱石として読めるセルだけを足し (読めない・鉱石でなくなった
// セルは足さない)、st.skip の鉱石は足さない。足された鉱石は nextGoalObserved が通常の鉱石として
// 最優先 (frontier より先) で選ぶ。
export function caveMergeDirectOres(found, direct, observedAt, want, skip = {}) {
  if (!found || !Array.isArray(direct) || !direct.length) return found;
  const have = new Set((found.ores || []).map((o) => key(o.x, o.y, o.z)));
  const add = [];
  for (const o of direct) {
    const k = key(o.x, o.y, o.z);
    if (have.has(k) || skip[k] || !want(o.typeId)) continue;
    const id = observedAt(o.x, o.y, o.z);
    if (id == null || !isOreId(id) || !want(id)) continue;
    add.push({ x: o.x, y: o.y, z: o.z, typeId: id, via: o.via || null, viaOwn: !!o.viaOwn, direct: true }); have.add(k);
  }
  return add.length ? { ...found, ores: [...(found.ores || []), ...add] } : found;
}

// DISCOVER-ALWAYS-01: 発見評価の常時駆動の要否 (純粋)。caveGate (tickCaveSession) が評価を
// 回している間はそちらに任せ (gateAt が RESCAN_MS 以内)、接近試行が leg を占有して gate に
// 届かない間だけ、評価 (読み取り専用・deferEntry) を RESCAN 間隔で駆動する。
// 評価の実行条件 (RESCAN_MS・caveCoolUntil・caveEnabled) は従来どおり。
export function caveDiscoverDriveDue(s, now) {
  if (!s || !s.sessionActive) return { due: false, why: "no_session" };
  if (s.strategy !== 0 && s.strategy !== 2) return { due: false, why: "not_cave_strategy" }; // v0.5.385: 戦略2 (ブランチマイニング) 中も割り込みのために評価する
  if (!s.enabled) return { due: false, why: "disabled" };
  if (s.hasEpisode) return { due: false, why: "episode_open" };
  if (now - (s.gateAt || 0) < CAVE.RESCAN_MS) return { due: false, why: "gate_running" };
  if (now - (s.scanAt || 0) < CAVE.RESCAN_MS) return { due: false, why: "rescan_wait" };
  if (now < (s.coolUntil || 0)) return { due: false, why: "cooling" };
  return { due: true, why: "gate_starved" };
}

// COLLECT-WORK-01: 作業機械が鉱石目標のセルを掘り終えた事実の記録 (純粋)。目標が鉱石で、
// 掘られたセルが目標セルと一致し、種別も一致する場合だけ事実を返す (一致しなければ null)。
export function caveCollectFactFor(goal, cell, typeId, now) {
  if (!goal || goal.kind !== "ore" || !goal.cell || !cell) return null;
  if (goal.cell.x !== cell.x || goal.cell.y !== cell.y || goal.cell.z !== cell.z) return null;
  if (goal.typeId && typeId && goal.typeId !== typeId) return null;
  return { cell: { x: cell.x, y: cell.y, z: cell.z }, typeId: typeId || goal.typeId || null, at: now };
}
export const CAVE_COLLECT_FACT_MS = 120000; // 事実の有効期間。古い事実で別の機会の目標を数えない
// collect 判定 (純粋): 従来の再観測 (observedId が鉱石でなくなった) に加えて、作業完了の事実でも
// 回収と判定する。事実の消費 (null へ戻す) は呼び出し側が、collect 発火と同時に行う (二重に数えない)。
export function caveCollectCheck(goal, fact, observedId, now) {
  if (!goal || goal.kind !== "ore" || !goal.cell) return { collect: false, via: null };
  if (observedId != null && !isOreId(observedId)) return { collect: true, via: "observed" };
  if (fact && fact.cell && fact.cell.x === goal.cell.x && fact.cell.y === goal.cell.y && fact.cell.z === goal.cell.z && now - (fact.at || 0) <= CAVE_COLLECT_FACT_MS) return { collect: true, via: "work" };
  return { collect: false, via: null };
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
