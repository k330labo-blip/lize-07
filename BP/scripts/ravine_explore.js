// ravine_explore.js — RAVINE-DETECT-01 (v0.5.385): 観測済みセルの列プロファイルから渓谷 (空に開いた深い割れ目) を抽出する純粋核。
//
// 設計: brain_parts/solutions/ravine-support/DESIGN.md §3.1 (定義) / §3.4 (列プロファイル)。本版は発見と記録だけで、降下はしない。
// 知覚原則: セル供給は observedAt (観測済みは typeId、他は null) だけ。UNKNOWN の列は割れ目の否定にも肯定にも使わない。
// 数値は全て設計値で、段階5相当の校正対象。

import { ORE_HOST_ROCKS, CAVE_CLASSIFY, isOreId } from "./cave_explore.js";

export const RAVINE = Object.freeze({ RANGE: 24, DEPTH_MIN: 8, LEN_MIN: 12, WIDTH_MAX: 10, RATIO: 2, Y_UP: 24, Y_DOWN: 48 });

const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const N6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const AIR = new Set(["minecraft:air", "minecraft:cave_air", "minecraft:void_air"]);
const isWater = (id) => /water$/.test(id);
const isLava = (id) => /lava$/.test(id);
// 地表高に数えないもの: 空気・木と葉・草花・雪の薄い層 (梢を「縁」にしない)
const SOFT = /(_leaves|_log|_wood|_sapling|short_grass|tall_grass|fern|flower|dandelion|poppy|vine|snow_layer|mushroom)$/;
const isGround = (id) => !AIR.has(id) && !SOFT.test(id);

// 列ごとの要約: g = 観測済み地表 (最上の固体/液体で、その上に非固体が観測されている) / low = 固体が1つも観測されていない列の最低観測空気
function columnProfile(observedAt, x, z, ys) {
  let top = null, topY = null, airAbove = false, airLow = null, airBelowTop = false;
  for (const y of ys) { // 上から下
    const id = observedAt(x, y, z);
    if (id == null) continue;
    if (top == null) {
      if (isGround(id)) { top = id; topY = y; const up = observedAt(x, y + 1, z); airAbove = up != null && !isGround(up); if (airAbove) break; }
      else if (AIR.has(id)) airLow = y;
    } else if (AIR.has(id)) { airBelowTop = true; break; }
  }
  if (top != null) {
    if (airAbove) return { y: topY, id: top, floor: true };
    return airBelowTop ? { roofed: true } : null; // 上が未観測の固体: 天井の下なら屋根あり、壁面だけなら地表高は不明
  }
  return airLow != null ? { y: airLow, id: null, floor: false } : null;
}

// cells: 観測済みセル位置の列挙 (任意。観測空間のキーを渡すと走査がその範囲だけになる。typeId は observedAt で読む)
export function detectRavineObserved(observedAt, origin, { ignore = null, range = RAVINE.RANGE, cells = null } = {}) {
  const o = { x: Math.floor(origin.x), y: Math.floor(origin.y), z: Math.floor(origin.z) };
  const yTop = o.y + RAVINE.Y_UP, yBottom = o.y - RAVINE.Y_DOWN;
  const inRange = (x, z) => Math.abs(x - o.x) <= range && Math.abs(z - o.z) <= range;
  const ysByCol = new Map(); // "x,z" -> 上から下の y
  if (cells) {
    for (const c of cells) {
      const x = Math.floor(c.x), y = Math.floor(c.y), z = Math.floor(c.z);
      if (!inRange(x, z) || y > yTop || y < yBottom) continue;
      const k = `${x},${z}`; let l = ysByCol.get(k); if (!l) ysByCol.set(k, l = []); l.push(y);
    }
    for (const l of ysByCol.values()) l.sort((a, b) => b - a);
  } else {
    const all = []; for (let y = yTop; y >= yBottom; y--) all.push(y);
    for (let x = o.x - range; x <= o.x + range; x++) for (let z = o.z - range; z <= o.z + range; z++) ysByCol.set(`${x},${z}`, all);
  }
  const cols = new Map();
  for (const [k, ys] of ysByCol) {
    const [x, z] = k.split(",").map(Number);
    const p = columnProfile(observedAt, x, z, ys);
    if (p) cols.set(k, { x, z, ...p });
  }
  // 割れ目の列: 対向する両側に DEPTH_MIN 以上高い地表がある (片側だけの崖は含めない: J8)。未観測の列は飛ばす
  const higher = (c, dx, dz) => {
    for (let i = 1; i <= range; i++) { const n = cols.get(`${c.x + dx * i},${c.z + dz * i}`); if (n && n.floor && n.y - c.y >= RAVINE.DEPTH_MIN) return true; }
    return false;
  };
  const low = new Map();
  for (const [k, c] of cols) if (!c.roofed && ((higher(c, 1, 0) && higher(c, -1, 0)) || (higher(c, 0, 1) && higher(c, 0, -1)))) low.set(k, c);

  const candidates = [], seen = new Set();
  for (const [k0, c0] of low) {
    if (seen.has(k0)) continue;
    seen.add(k0);
    const comp = [], q = [c0];
    while (q.length) {
      const c = q.pop(); comp.push(c);
      for (const [dx, dz] of N4) { const k = `${c.x + dx},${c.z + dz}`; if (low.has(k) && !seen.has(k)) { seen.add(k); q.push(low.get(k)); } }
    }
    const cand = describe(observedAt, o, comp, cols, low, ignore);
    if (cand) candidates.push(cand);
  }
  return { candidates };
}

function describe(observedAt, o, comp, cols, low, ignore) {
  const xs = comp.map((c) => c.x), zs = comp.map((c) => c.z);
  const minX = Math.min(...xs), minZ = Math.min(...zs);
  const lenX = Math.max(...xs) - minX + 1, lenZ = Math.max(...zs) - minZ + 1;
  const length = Math.max(lenX, lenZ), width = Math.min(lenX, lenZ), axis = lenX >= lenZ ? "x" : "z";
  if (length < RAVINE.LEN_MIN || width > RAVINE.WIDTH_MAX || length < width * RAVINE.RATIO) return null;
  const rim = new Map();
  for (const c of comp) for (const [dx, dz] of N4) {
    const k = `${c.x + dx},${c.z + dz}`, n = cols.get(k);
    if (n && n.floor && !low.has(k) && n.y - c.y >= RAVINE.DEPTH_MIN) rim.set(k, n);
  }
  if (!rim.size) return null;
  const heights = [...rim.values()].map((n) => n.y).sort((a, b) => a - b);
  const rimY = heights[Math.floor(heights.length / 2)];
  const floorMin = Math.min(...comp.map((c) => c.y));
  const depth = rimY - floorMin;
  if (depth < RAVINE.DEPTH_MIN) return null;
  // 由来: 自分の掘削セルを含む列が過半なら自己掘削として候補にしない
  if (ignore && ignore.size) {
    let own = 0;
    for (const c of comp) for (let y = c.y - 1; y <= rimY; y++) if (ignore.has(`${c.x},${y},${c.z}`)) { own++; break; }
    if (own * 2 > comp.length) return null;
  }
  const floors = comp.filter((c) => c.floor);
  let bottom = "unknown";
  if (floors.some((c) => isLava(c.id))) bottom = "lava";
  else if (floors.length * 2 >= comp.length) bottom = floors.filter((c) => isWater(c.id)).length * 2 >= floors.length ? "water" : "dry";
  // 岩種 (C6 と同じ絶対数方式) と壁面鉱石: 底と縁側の壁の観測済みセル
  const hosts = new Map(), ores = new Map();
  const noteSolid = (x, y, z) => { const id = observedAt(x, y, z); if (id != null && (ORE_HOST_ROCKS.has(id) || isOreId(id))) hosts.set(`${x},${y},${z}`, { x, y, z }); };
  for (const c of floors) noteSolid(c.x, c.y, c.z);
  for (const c of rim.values()) for (let y = floorMin; y <= c.y; y++) noteSolid(c.x, y, c.z);
  for (const c of comp) for (let y = c.y; y <= rimY; y++) {
    const id = observedAt(c.x, y, c.z);
    if (id == null || !AIR.has(id)) continue;
    for (const [dx, dy, dz] of N6) {
      const nx = c.x + dx, ny = y + dy, nz = c.z + dz, nid = observedAt(nx, ny, nz);
      if (nid != null && isOreId(nid) && !ores.has(`${nx},${ny},${nz}`)) ores.set(`${nx},${ny},${nz}`, { x: nx, y: ny, z: nz, typeId: nid, via: { x: c.x, y, z: c.z } });
    }
  }
  const hostList = [...hosts.values()];
  let spread = 0; // 広がりは外接箱の対角 (全対比較を避ける)
  if (hostList.length) {
    const ext = (f) => Math.max(...hostList.map(f)) - Math.min(...hostList.map(f));
    spread = Math.hypot(ext((h) => h.x), ext((h) => h.y), ext((h) => h.z));
  }
  const hostOk = hostList.length >= CAVE_CLASSIFY.HOST_MIN && spread >= CAVE_CLASSIFY.HOST_SPREAD;
  let rimCell = null, best = Infinity;
  for (const c of rim.values()) {
    const d = Math.hypot(c.x - o.x, c.z - o.z);
    if (d < best || (d === best && rimCell && (c.x - rimCell.x || c.z - rimCell.z) < 0)) { best = d; rimCell = { x: c.x, y: c.y + 1, z: c.z }; }
  }
  // 同一性キー: 軸と最小隅の粗い格子 (観測が少し増えても変わりにくい)
  const key = `rv:${axis}:${Math.floor(minX / 16)},${Math.floor(minZ / 16)}`;
  return { key, rimCell, axis, length, width, depth, bottom, host: hostList.length, hostSpread: spread, ores: [...ores.values()], knowledge: bottom !== "unknown" && hostOk ? "confirmed" : "unknown" };
}
