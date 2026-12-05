// cave_route_math.js — 段階3: 洞窟内の帰路を「検証済み経由点グラフ」で持つ (純粋 JS)。
//
// 従来の notePath + 帰還ポップは「到達できなくても 15 秒で点を消す」ため、
// 実際には入口へ戻れていないのに帰還完了扱いになる欠陥があった (統合設計 §2.4)。
// ここでは:
//   - ノード = 実際に立った (乾いて立てる) セルだけを記録する
//   - 辺 = 実際に移動できた区間だけを張る (歩行 / 落下 / 登り を区別する)
//   - 帰路の点は「到着した時だけ」消す。消せなければ辺に失敗印を付け、
//     グラフの別経路 (BFS) を探す。全経路が失敗したら blocked を返し、
//     呼び出し側が理由つきで止まる (受け手のない静止経路は作らない)
// 座標はセル単位 {x,y,z} (整数)。キーは "x,y,z"。

export const routeKey = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

export function createRoute(entry) {
  const k = routeKey(entry);
  return {
    nodes: { [k]: { x: Math.floor(entry.x), y: Math.floor(entry.y), z: Math.floor(entry.z) } },
    edges: {}, // key -> [{to, kind:'walk'|'drop'|'climb', failed:0}]
    path: [k], // 入口から現在地までの実際に通った列 (末尾 = 現在地)
    current: k,
    entry: k,
  };
}

function addEdge(route, from, to, kind) {
  const list = route.edges[from] || (route.edges[from] = []);
  if (!list.some((e) => e.to === to)) list.push({ to, kind, failed: 0 });
  // 逆方向: 落下の逆は登り (掘る/積む手段が要る)、登りの逆は落下、それ以外は歩行
  const back = kind === "drop" ? "climb" : kind === "climb" ? "drop" : "walk";
  const bl = route.edges[to] || (route.edges[to] = []);
  if (!bl.some((e) => e.to === from)) bl.push({ to: from, kind: back, failed: 0 });
}

const edgeKind = (dy) => (dy <= -2 ? "drop" : dy >= 1 ? "climb" : "walk");

// 今立っているセルを記録する。既に path にあるセルへ戻ったら、そこから先を切る
// (行き戻りの消去)。新しいセルならノードと辺を足して path へ積む。
// 戻り値: 追加したら true (呼び出し側の距離会計用)。
export function noteStep(route, pos) {
  if (!route) return false;
  const k = routeKey(pos);
  if (k === route.current) return false;
  const cell = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
  const at = route.path.indexOf(k);
  if (at >= 0) { route.path.length = at + 1; route.current = k; return false; }
  const prev = route.nodes[route.current];
  route.nodes[k] = cell;
  if (prev) addEdge(route, route.current, k, edgeKind(cell.y - prev.y));
  route.path.push(k);
  route.current = k;
  return true;
}

// 入口までの帰路: 次に目指すノードを返す。
//   { done:true } 現在地が入口
//   { goal, edge } 次の経由点と、そこへ行く辺 (kind で手段が分かる)
//   { blocked:true } 使える辺が残っていない
export function nextReturn(route) {
  if (!route || route.current === route.entry) return { done: true };
  // まず実際に通った列を逆にたどる
  const i = route.path.lastIndexOf(route.current);
  if (i > 0) {
    const to = route.path[i - 1];
    const e = (route.edges[route.current] || []).find((x) => x.to === to);
    if (e && !e.failed) return { goal: route.nodes[to], edge: e };
  }
  // 通った列が使えない (辺が失敗) 場合はグラフ全体から別経路を探す
  const prev = new Map([[route.current, null]]);
  const q = [route.current];
  while (q.length) {
    const cur = q.shift();
    if (cur === route.entry) break;
    for (const e of route.edges[cur] || []) {
      if (e.failed || prev.has(e.to)) continue;
      prev.set(e.to, cur); q.push(e.to);
    }
  }
  if (!prev.has(route.entry)) return { blocked: true };
  let step = route.entry;
  while (prev.get(step) !== route.current) step = prev.get(step);
  const e = (route.edges[route.current] || []).find((x) => x.to === step);
  return { goal: route.nodes[step], edge: e || null, detour: true };
}

// 帰路の次の点へ到着した。到着した時だけ現在地を進める。
export function arriveReturn(route, pos) {
  if (!route) return false;
  const k = routeKey(pos);
  if (!route.nodes[k]) return false;
  route.current = k;
  const at = route.path.indexOf(k);
  if (at >= 0) route.path.length = at + 1;
  return true;
}

// 現在地から次の帰路点への辺に失敗印を付ける (到達不能・タイムアウト)。
// 点自体は消さない。戻り値: 印を付けた辺 or null。
export function failReturnEdge(route, reason = "") {
  if (!route || route.current === route.entry) return null;
  const nxt = nextReturn(route);
  if (nxt.done || nxt.blocked || !nxt.goal) return null;
  const e = (route.edges[route.current] || []).find((x) => x.to === routeKey(nxt.goal));
  if (e) { e.failed = (e.failed || 0) + 1; e.reason = reason; }
  return e || null;
}

export function routeDone(route) { return !!route && route.current === route.entry; }
