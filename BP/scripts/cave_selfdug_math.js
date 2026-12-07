// DEFER-ANCHOR-01 (v0.5.383) の純粋核: 自分で掘った空間の記録と、区画が「自己掘削由来」と確定できるかの判定。
// 根拠: s382 の E1。入洞保留の認定対象は Bot 自身の掘削空間そのものだった (保留 73 回でも DEFER-CAP に届かない)。
// 知覚原則: 記録するのは Bot 自身の破壊が成功したセル (自分の行為の事実) だけ。観測していないセルは推測しない。
// 区画の側が確定できない (セル集合が無い・小さすぎる・一部しか自己掘削でない) 場合は「確定できない」= 従来どおり (UNKNOWN を ABSENT にしない)。
export const SELFDUG = Object.freeze({
  // 記録の上限 (古い順に捨てる・暴走防止のみ。時間期限ではない)。1 区画は走査上限 CAVE.SCAN_MAX=1500 セルまでなので 4096 で足りる。
  MAX: 4096,
  // 区画のセルのうち自己掘削セルが占める割合がこの値以上なら「自己掘削由来」。0.8: 自分の坑道が自然洞窟へ数セル貫通した形
  // (自己掘削は少数) を巻き込まず、掘削空間そのものが区画になった形 (ほぼ全セルが自己掘削) だけを確定する。
  RATIO: 0.8,
  // 判定に必要な最小セル数 (これ未満は確定できない)。CAVE.MIN_AIR=40 の洞窟認定より小さい区画は割合が不安定なため。
  MIN_CELLS: 4,
});
const K = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
export function createSelfDug() { return { set: new Set(), order: [] }; }
export function noteSelfDugCell(rec, cell) {
  if (!rec || !cell || !Number.isFinite(cell.x) || !Number.isFinite(cell.y) || !Number.isFinite(cell.z)) return false;
  const k = K(cell.x, cell.y, cell.z);
  if (rec.set.has(k)) return false;
  rec.set.add(k); rec.order.push(k);
  while (rec.order.length > SELFDUG.MAX) rec.set.delete(rec.order.shift());
  return true;
}
// comp: { cellSet?: Set<"x,y,z">, cells?: [{x,y,z}] }。戻り値: { own:boolean, n, hit, why }
export function selfDugCompartment(rec, comp) {
  if (!rec || !rec.set || !rec.set.size) return { own: false, n: 0, hit: 0, why: "no_record" };
  let keys = null;
  if (comp && comp.cellSet && comp.cellSet.size) keys = comp.cellSet;
  else if (comp && Array.isArray(comp.cells) && comp.cells.length) keys = comp.cells.map((c) => K(c.x, c.y, c.z));
  if (!keys) return { own: false, n: 0, hit: 0, why: "no_cells" };
  const n = keys.size ?? keys.length;
  if (n < SELFDUG.MIN_CELLS) return { own: false, n, hit: 0, why: "too_small" };
  let hit = 0; for (const k of keys) if (rec.set.has(k)) hit++;
  if (hit / n >= SELFDUG.RATIO) return { own: true, n, hit, why: "self_dug" };
  return { own: false, n, hit, why: "partial" };
}
