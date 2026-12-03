// reach_assist.js — REACH-ASSIST-01: 目標に届かない時の行動を一本化する (純粋 JS: @minecraft/* を import しない)。
//
// 目標 (掘る・取る対象のセル) に一定時間近づけない時、状況を見分けて決まった順に手を打つ。
//   1) on_leaves   : 葉の上に立っていて、目標が今の足元より高くない → 足元の葉を壊して降りる
//   2) pillar      : 目標が高い (目の高さから届かない上) で、真下 (水平 1.5 以内) に立っている → ブロックを積んで登る
//   3) move_under  : 目標が高く、目標の真下に近い立てる床が見えている → そこへ移ってから 2) へ
//   4) nudge       : 上のどれでもない → 見えている立てる場所へ 3〜6 ブロック動いて選び直す (同じ目標で 2 回まで)
//   5) give_up     : それでも届かない → 呼び出し側が従来の「対象を外す」へ渡す
// 見えているセル (cellAt が null を返さないセル) だけを使う (知覚原則)。cellAt(x,y,z) は typeId か null (見えていない・読めない)。

export const REACH = {
  STALL_MS: 15000,      // この間、目標までの距離が 0.5 縮まなければ「届かない」とみなす
  EYE: 1.62,            // 目の高さ (足元から)
  REACH: 4.0,           // 手の届く距離 (main.js WORK_REACH と同じ)
  PILLAR_MAX: 8,        // 積むのは最大 8 段
  UNDER_R: 1.5,         // 「真下」とみなす水平距離
  MOVE_UNDER_R: 4,      // 真下の床を探す水平半径
  NUDGE_MIN: 3, NUDGE_MAX: 6, NUDGE_TRIES: 2,
  LEAF_DROP_MAX: 6,     // 葉を壊して降りる時、下の床までこれ以上落ちるなら降りない
};

export const PILLAR_BLOCKS = [
  "minecraft:cobblestone", "minecraft:cobbled_deepslate", "minecraft:dirt", "minecraft:stone", "minecraft:deepslate",
  "minecraft:andesite", "minecraft:diorite", "minecraft:granite", "minecraft:tuff", "minecraft:netherrack", "minecraft:blackstone",
  "minecraft:oak_planks", "minecraft:spruce_planks", "minecraft:birch_planks",
];

const AIR = new Set(["minecraft:air", "minecraft:cave_air", "minecraft:void_air"]);
export const isAir = (id) => !!id && AIR.has(id);
export const isLeaves = (id) => !!id && /_leaves$|^minecraft:leaves2?$/.test(id);
export const isLiquid = (id) => !!id && /(^|:)(flowing_)?(water|lava)$/.test(id);
// 立てる床: 見えていて、空気・液体・葉ではない (葉は立てるが「降りたい床」ではないので別扱い)
export const isFloor = (id) => !!id && !isAir(id) && !isLiquid(id) && !/torch|flower|grass$|short_grass|tall_grass|fern|vine|snow_layer|sapling|carpet|button|lever|rail|sign/.test(id);
const passable = (id) => isAir(id) || (!!id && /torch|short_grass|tall_grass|fern|flower|snow_layer|vine/.test(id));

function cell(p) { return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }; }
function eyeDist(feet, t) { return Math.hypot(t.x + 0.5 - feet.x, t.y + 0.5 - (feet.y + REACH.EYE), t.z + 0.5 - feet.z); }

// 立てる場所か (足元の下が床、体の 2 セルが通れる)
export function standable(cellAt, x, y, z) {
  const below = cellAt(x, y - 1, z), a = cellAt(x, y, z), b = cellAt(x, y + 1, z);
  return isFloor(below) && passable(a) && passable(b);
}

// 状況を見分けて次の一手を返す。
//   feet: 今の足元の位置 (小数可) / target: 目標のセル / inv: { blocks: 積めるブロックの数 } / tries: 同じ目標での nudge 回数 / visited: 最近行った場所の Set("x,z")
export function diagnoseReach({ cellAt, feet, target, inv = {}, tries = 0, visited = null, needsAccess = false }) {
  const f = cell(feet);
  const d = eyeDist(feet, target);
  if (d <= REACH.REACH && !needsAccess) return { kind: "reached", why: `eye_dist=${d.toFixed(1)}` };
  const below = cellAt(f.x, f.y - 1, f.z);
  const high = target.y + 0.5 > feet.y + REACH.EYE + 1.0; // 目の高さより 1 以上上
  const flat = Math.hypot(target.x + 0.5 - feet.x, target.z + 0.5 - feet.z);
  // 1) 葉の上: 目標が今より高くない時だけ降りる (高い目標なら葉の上は踏み台として使える)
  if (isLeaves(below) && !high) {
    let drop = 0; for (let y = f.y - 2; y >= f.y - 1 - REACH.LEAF_DROP_MAX; y--) { const id = cellAt(f.x, y, f.z); if (id == null) return { kind: "nudge", why: "leaves_below_unknown" }; drop++; if (!passable(id) && !isLeaves(id)) break; }
    if (drop <= REACH.LEAF_DROP_MAX) return { kind: "on_leaves", why: `leaves_under_feet drop=${drop}`, cells: [{ x: f.x, y: f.y - 1, z: f.z }] };
  }
  // 2) 目標が高く、真下に立っている → 積む
  const needUp = Math.ceil(target.y + 0.5 - (feet.y + REACH.EYE) - (REACH.REACH - 1.5));
  if (high && flat <= REACH.UNDER_R) {
    if (!(inv.blocks > 0)) return { kind: "give_up", why: "pillar_no_blocks" };
    if (needUp > REACH.PILLAR_MAX) return { kind: "give_up", why: `pillar_too_high need=${needUp}` };
    // 頭上が空いているか (積む高さ + 2)
    for (let k = 0; k <= Math.min(needUp, REACH.PILLAR_MAX) + 1; k++) { const id = cellAt(f.x, f.y + 2 + k, f.z); if (id == null) return { kind: "give_up", why: "pillar_head_unknown" }; if (!passable(id) && !(f.x === target.x && f.y + 2 + k === target.y && f.z === target.z)) { if (k === 0) return { kind: "give_up", why: "pillar_head_blocked" }; break; } }
    return { kind: "pillar", why: `target_high dy=${(target.y - f.y)} need=${Math.max(1, needUp)}`, steps: Math.max(1, Math.min(needUp, REACH.PILLAR_MAX)) };
  }
  // 3) 目標が高い → 真下に近い立てる床へ
  if (high) {
    let best = null;
    for (let dx = -REACH.MOVE_UNDER_R; dx <= REACH.MOVE_UNDER_R; dx++) for (let dz = -REACH.MOVE_UNDER_R; dz <= REACH.MOVE_UNDER_R; dz++) {
      const x = target.x + dx, z = target.z + dz; if (Math.hypot(dx, dz) > REACH.MOVE_UNDER_R) continue;
      for (let y = target.y - 1; y >= target.y - 1 - REACH.PILLAR_MAX - 2; y--) { if (!standable(cellAt, x, y, z)) continue; const s = Math.hypot(dx, dz) + (target.y - y) * 0.3; if (!best || s < best.s) best = { x, y, z, s }; break; }
    }
    if (best && !(Math.abs(best.x - f.x) <= 0 && Math.abs(best.z - f.z) <= 0)) return { kind: "move_under", why: `target_high stand=${best.x},${best.y},${best.z}`, dest: { x: best.x + 0.5, y: best.y, z: best.z + 0.5 } };
  }
  // 4) 少し動いて選び直す
  if (tries < REACH.NUDGE_TRIES) {
    const cands = [];
    for (let r = REACH.NUDGE_MIN; r <= REACH.NUDGE_MAX; r++) for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2; const x = f.x + Math.round(Math.cos(a) * r), z = f.z + Math.round(Math.sin(a) * r);
      if (visited && visited.has(`${x},${z}`)) continue;
      for (const dy of [0, 1, -1, 2, -2]) { const y = f.y + dy; if (!standable(cellAt, x, y, z)) continue; const toT = Math.hypot(target.x - x, target.z - z); cands.push({ x, y, z, s: toT + Math.abs(dy) * 0.5 }); break; }
    }
    cands.sort((a, b) => a.s - b.s);
    if (cands.length) { const c = cands[0]; return { kind: "nudge", why: `try=${tries + 1} to=${c.x},${c.y},${c.z}`, dest: { x: c.x + 0.5, y: c.y, z: c.z + 0.5 } }; }
  }
  return { kind: "give_up", why: high ? "high_no_stand" : "no_option" };
}

// 「届かない」状態の見張り。目標ごとに、距離が縮んでいない時間を数える。
export function noteReachProgress(watch, targetKey, dist, nowMs) {
  if (!watch || watch.key !== targetKey) return { key: targetKey, best: dist, at: nowMs, tries: 0, stalled: false };
  if (dist < watch.best - 0.5) return { ...watch, best: dist, at: nowMs, stalled: false };
  return { ...watch, stalled: nowMs - watch.at >= REACH.STALL_MS };
}
