// pit_escape_math.js — A1 (v0.5.320): 穴に落ちた身体 (SimulatedPlayer) が出られない時の階段掘り計画。純粋JS。
//
// 実測 (v0.5.319 movetest): 3×5×深さ3 の穴に直進で落ち、2,000 tick 出られなかった。身体の経路探索は
// 1段までしか登れず、v0.5.319 の身体移動は掘らない (旧移動の掘進救済 clearPathAhead は身体経路では呼ばれない)。
// ここでは「目標の方へ1段ずつ登れる階段」を作るのに必要な最小の掘削セルだけを返す。掘ってよいかの判断
// (人工物・コンテナ・構造物・溶岩隣接・ツルハシ不足) は呼び出し側の canBreakForPath に任せる。
//
// 1段の形: 今いる列 C (足元 y) から前の列 F へ登るには、F の y が固体 (段)、F の y+1 / y+2 が空気、
// C の y+2 が空気 (跳ぶ頭上) であること。足りない所 (F の y+1・y+2、C の y+2) が掘る対象。
// F の y が空気なら段ではない (歩けるか落ちるだけ) ので、その向きは掘らない。

export const PIT = Object.freeze({ MIN_RISE: 1.5, MAX_CELLS: 18, MAX_WALK: 6, MAX_RISE: 6 });
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// 囲まれているか: 4方向すべてで、足元+1 が固体 (1段で出られない)
export function isEnclosed(solid, x, y, z) {
  return DIRS.every(([dx, dz]) => solid(x + dx, y + 1, z + dz) || (solid(x + dx, y, z + dz) && solid(x + dx, y + 1, z + dz)));
}

// pos: 身体の足元 (小数可)、target: 目標。solid(x,y,z) は固体なら true。
// 穴の底を目標の方へ進み、最初に当たる壁から地表 (または目標の高さ) までの階段を一度に計画する。
// 身体の経路探索は「全経路が成立する時だけ」動くので、1段だけ掘っても底から動かない。階段全体を掘り切ってから歩かせる。
// 戻り値: { dir, cells: [{x,y,z}] (下から順), stand: {x,y,z} (壁の手前), top: {x,y,z} } か null
export function planPitStair(solid, pos, target) {
  try {
    const x = Math.floor(pos.x), y = Math.floor(pos.y + 0.01), z = Math.floor(pos.z);
    const rise = target ? target.y - pos.y : 0;
    if (!(rise >= PIT.MIN_RISE || isEnclosed(solid, x, y, z))) return null;
    const dx = target ? target.x - pos.x : 0, dz = target ? target.z - pos.z : 0;
    const order = DIRS.map((d) => ({ d, a: d[0] * dx + d[1] * dz })).sort((p, q) => q.a - p.a).map((p) => p.d);
    const goalY = target ? Math.floor(target.y + 0.01) : y + PIT.MAX_RISE;
    for (const [ox, oz] of order) {
      // 底を進んで壁を探す (底が続かない・頭がつかえる所では止める)
      let cx = x, cz = z, found = false;
      for (let i = 0; i < PIT.MAX_WALK; i++) {
        const nx = cx + ox, nz = cz + oz;
        if (solid(nx, y, nz)) { found = true; break; }
        if (!solid(nx, y - 1, nz) || solid(nx, y + 1, nz)) break;
        cx = nx; cz = nz;
      }
      if (!found) continue;
      const cells = []; const add = (c) => { if (solid(c.x, c.y, c.z) && !cells.some((d) => d.x === c.x && d.y === c.y && d.z === c.z)) cells.push(c); };
      let px = cx, pz = cz, k = 0, top = null;
      for (; k < PIT.MAX_RISE; k++) {
        const wx = cx + ox * (k + 1), wz = cz + oz * (k + 1), sy = y + k;
        if (!solid(wx, sy, wz)) { top = { x: px + 0.5, y: sy, z: pz + 0.5 }; break; } // 段が無い = 地表に出た
        add({ x: px, y: sy + 2, z: pz });                      // 跳ぶ頭上
        add({ x: wx, y: sy + 1, z: wz }); add({ x: wx, y: sy + 2, z: wz });
        px = wx; pz = wz;
        if (sy + 1 >= goalY && !solid(wx + ox, sy + 1, wz + oz)) { top = { x: wx + 0.5, y: sy + 1, z: wz + 0.5 }; k++; break; }
      }
      if (!top) continue; // 掘る所が無い (既に階段がある) 時も、この向きで確定する (他の壁まで掘り広げない)
      return { dir: [ox, oz], cells: cells.slice(0, PIT.MAX_CELLS), stand: { x: cx + 0.5, y, z: cz + 0.5 }, top };
    }
  } catch {}
  return null;
}
