// sustain_math.js — 持続採掘の共通枠の純粋核 (SUSTAIN-FRAME-01 単位1, cyc2521)。
// 0-L ブランチマイニング／0-M 露天掘りは別系統にせず、本枠を共用する (横断基盤 (先行))。
// 単位1 の範囲: S1 共通 DP キー (cb_sustain, persist_registry へ先行登録) ／
// S2 保存・復元・破棄の純粋核 ／ S3 満杯時共通判断 ／ S4 recordContainer 既存形への記録統一 ／
// S5 再開計画形 (ENDGOAL と同じ「中断→準備→再開」の計画形。専用分岐の直書きをしない) ／
// S6 保存座標への dim 必須化 (DIMCOORD-01 併せ裁定: 新規保存状態のみ・遡及なし)。
// 明示ゲート (branch_mining_unsupported / open_pit_unsupported) は単位1 では外さない。
// 採掘パターンの駆動は単位2／単位3 の範囲。幾何の純粋核 (間隔・枝長・セル計算) は
// 単位2-c2a (SUSTAIN-GEOM-CORE-01) で本モジュールへ追加した (ファイル末尾)。
// 出口 (D6 で定義): E1 保管先が両経路とも不能なら打ち切り報告 ／ E2 ツルハシ再作成も不能なら打ち切り ／
// E3 露天掘りで水・溶岩が流れ込む層では進めない ／ E4 無効な復元状態は破棄する ／
// E5 保管・帰還の途中で中止された場合は鉱場状態を保存形で保持する。
// 新規フィールドは宣言してから使う (RSTATE-01 新規分併記): 状態の全フィールドは
// SUSTAIN_FIELDS に列挙し、列挙外フィールドは復元時に落とす。
// 例外を投げない。
export const SUSTAIN_VERSION = 1;
export const SUSTAIN_DP_KEY = "cb_sustain";
export const SUSTAIN_KINDS = Object.freeze(["branch", "pit"]);
export const SUSTAIN_FIELDS = Object.freeze([
  "v", "kind", "origin", "dir", "targetDepth", "progress", "containers", "storageFails", "goal", "area", "stopped", "phase",
]); // storageFails: SUSTAIN-2D-STORAGE-FAIL-EXIT-01 (v0.5.302)。保管の恒常失敗回数。旧保存に無ければ 0 (版上げ不要)

export const PIT_DEFAULT_SIZE = 8, PIT_MIN_SIZE = 4, PIT_MAX_SIZE = 16;
function normGoal(g) {
  if (!g || typeof g !== "object" || typeof g.item !== "string" || !g.item.includes(":")) return null;
  if (!Number.isInteger(g.count) || g.count <= 0 || g.count > 10000) return null;
  return { item: g.item, count: g.count, base: Number.isInteger(g.base) && g.base >= 0 ? g.base : 0 };
}
function isNum(n) { return typeof n === "number" && Number.isFinite(n); }
function validLoc(loc) {
  return !!loc && isNum(loc.x) && isNum(loc.y) && isNum(loc.z)
    && typeof loc.dim === "string" && loc.dim.length > 0; // S6: dim 必須
}
function normLoc(loc) { return { x: loc.x, y: loc.y, z: loc.z, dim: loc.dim }; }

// 状態の生成。dim を欠く origin・未知の kind は null (保存へ進めない)。
export function makeSustainState(input) {
  if (!input || !SUSTAIN_KINDS.includes(input.kind)) return null;
  if (!validLoc(input.origin)) return null;
  const progress = (input.progress && typeof input.progress === "object") ? input.progress : {};
  return {
    v: SUSTAIN_VERSION,
    kind: input.kind,
    origin: normLoc(input.origin),
    dir: Number.isInteger(input.dir) ? input.dir : null,
    targetDepth: isNum(input.targetDepth) ? input.targetDepth : null,
    progress: {
      branchIndex: Number.isInteger(progress.branchIndex) ? progress.branchIndex : 0,
      layer: Number.isInteger(progress.layer) ? progress.layer : 0,
    },
    containers: Array.isArray(input.containers)
      ? input.containers.filter(validLoc).map(normLoc) : [],
    storageFails: Number.isInteger(input.storageFails) && input.storageFails > 0 ? input.storageFails : 0, // SUSTAIN-2D-STORAGE-FAIL-EXIT-01
    stopped: input.stopped === true, // SUSTAIN-STOP-PERSIST-01 (v0.5.304): ユーザー中止の印。保存形に含め、復元しても自動再開しない
    goal: normGoal(input.goal), // SUSTAIN-END-01 (v0.5.303): 目標 (例: ダイヤ10個)。無ければ null (区画の掘り尽くし・無進捗・中止で終わる)
    area: Number.isInteger(input.area) && input.area >= PIT_MIN_SIZE && input.area <= PIT_MAX_SIZE ? input.area : (input.kind === "pit" ? PIT_DEFAULT_SIZE : null), // SUSTAIN-PIT-01: 露天掘りの一辺
    phase: "active",
  };
}

export function serializeSustain(state) {
  const s = makeSustainState(state);
  return s ? { ...s, phase: (state && typeof state.phase === "string") ? state.phase : "active" } : null;
}

// 復元。未来版・dim 欠落・kind 不正は E4 として破棄する (ok:false)。
// 復元できた場合も保存された予定をそのまま実行せず、phase を "resume_check" へ倒して
// 現状態の読み直しから入る (S2／S5)。
export function restoreSustain(raw) {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "not_object" };
  if (raw.v !== SUSTAIN_VERSION) return { ok: false, reason: "version" };
  if (!SUSTAIN_KINDS.includes(raw.kind)) return { ok: false, reason: "kind" };
  if (!validLoc(raw.origin)) return { ok: false, reason: "origin_dim" };
  const s = makeSustainState(raw);
  if (!s) return { ok: false, reason: "shape" };
  s.phase = s.stopped ? "suspended" : "resume_check"; // SUSTAIN-STOP-PERSIST-01: ユーザー中止は明示の再指示まで止め続ける (満杯・液体・別次元などの通常保留は従来どおり再開確認へ)
  return { ok: true, state: s };
}

// S5: 再開は計画の形で返す (再確認→帰還→再開)。専用分岐の直書きをしない。
export function resumePlan(state) {
  const s = makeSustainState(state);
  if (!s) return null;
  return [
    { step: "recheck_site", loc: s.origin },
    { step: "return_to_site", loc: s.origin },
    { step: "resume_work", kind: s.kind },
  ];
}

// S3: 満杯時の共通判断。どちらの保管経路も材料調達も不能なら E1 で打ち切り、
// 無進捗のまま粘らない。
export function decideFullStorage(f) {
  const x = f || {};
  if (x.homeRegistered && x.homeReachable) return { action: "deposit_home" };
  if (x.hasChest || x.canMakeChest) return { action: "place_chest", recordContainer: true };
  if (x.canGatherChestMaterial) return { action: "gather_chest_material" };
  return { action: "stop", exit: "E1", reason: "no_storage_route" };
}

// E2: ツルハシが使えず、作り直しも材料調達もできないなら打ち切る。
export function decideToolExit(f) {
  const x = f || {};
  if (x.pickaxeUsable) return { action: "continue" };
  if (x.canRecraft) return { action: "recraft" };
  if (x.canGatherToolMaterial) return { action: "gather_tool_material" };
  return { action: "stop", exit: "E2", reason: "no_pickaxe_route" };
}

// E3: 露天掘り (pit) で液体が流れ込む層では進めない。ブランチ側は既存の安全層の迂回に従う。
export function decideLayerHazard(kind, f) {
  const x = f || {};
  if (!x.fluidInflow) return { action: "continue" };
  if (kind === "pit") return { action: "pause_layer", exit: "E3", reason: "fluid_inflow" };
  return { action: "detour", reason: "fluid_inflow" };
}

// S4: 満杯チェストの記録は world_memory.recordContainer(pos, dim, opts) の既存形へ揃える。
export function containerRecordFor(state, pos) {
  const s = makeSustainState(state);
  if (!s || !validLoc(pos)) return null;
  return { pos: { x: pos.x, y: pos.y, z: pos.z }, dim: pos.dim, opts: { via: "sustain", kind: s.kind } };
}

// E5: 保管・帰還の途中で中止されても鉱場状態は保存形のまま保持する (破棄しない)。
export function suspendSustain(state) {
  const s = serializeSustain(state);
  if (!s) return null;
  s.phase = "suspended";
  return s;
}

// --- 単位2-c2a (SUSTAIN-GEOM-CORE-01): ブランチ幾何の純粋核 ---
// 定数の単一の正はここ (main.js:3436 の旧 SUSTAIN_BRANCH_INTERVAL/LENGTH 宣言は import へ寄せた)。
// 状態は SUSTAIN_FIELDS を増やさない: DP へ保存する幾何進捗は progress.branchIndex のみで、
// 主坑道進行・枝内長は駆動側の揮発状態で数える。例外を投げない。
export const BRANCH_INTERVAL = 3;
export const BRANCH_LENGTH = 16;
// main.js tickBranchMine の DIRS4 と同一順序・同一値 (sustain.dir の整数がこの表への添字)。
export const BRANCH_DIRS = Object.freeze([[1, 0], [-1, 0], [0, 1], [0, -1]]);

function isNonNegInt(n) { return Number.isInteger(n) && n >= 0; }

// 枝は主坑道の左右へ交互に出る (偶数本目=+1、奇数本目=-1)。
export function branchSideFor(branchIndex) {
  return isNonNegInt(branchIndex) ? (branchIndex % 2 === 0 ? 1 : -1) : 0;
}

// dir は整数 0..3 (BRANCH_DIRS の添字) または {x,z} の単位直交ベクトル (mineDir の形)。
export function dirVecFor(dir) {
  if (Number.isInteger(dir) && dir >= 0 && dir <= 3) { const d = BRANCH_DIRS[dir]; return { x: d[0], z: d[1] }; }
  if (dir && Number.isInteger(dir.x) && Number.isInteger(dir.z)
    && Math.abs(dir.x) + Math.abs(dir.z) === 1) return { x: dir.x, z: dir.z };
  return null;
}

// 次にすべき幾何行動。phase が "at_depth" のときだけ動き、不正入力は main_advance へ倒さず none。
export function decideBranchGeom(f) {
  if (!f || typeof f !== "object") return { action: "none", reason: "invalid_input" };
  if (f.phase !== "at_depth") return { action: "none", reason: "not_at_depth" };
  const { mainProg, branchProg, branchIndex } = f;
  if (!isNonNegInt(mainProg) || !isNonNegInt(branchProg) || !isNonNegInt(branchIndex))
    return { action: "none", reason: "invalid_input" };
  if (branchProg > 0) {
    if (branchProg >= BRANCH_LENGTH)
      return { action: "return_to_main", branchIndex: branchIndex + 1, returnSteps: branchProg };
    return { action: "branch_advance", branchIndex };
  }
  if (mainProg > 0 && mainProg % BRANCH_INTERVAL === 0)
    return { action: "branch_start", side: branchSideFor(branchIndex), branchIndex };
  return { action: "main_advance", branchIndex };
}

// 足元セルの絶対座標。branchProg=0 は side に依らない分岐点 (主坑道セル) = 復帰先。
// side=+1 の直交は (dir.z, -dir.x) で、tickBranchMine の blocked 回転と同一形。
export function branchCellFor(anchor, dir, mainProg, side, branchProg) {
  if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y) || !Number.isFinite(anchor.z)) return null;
  const dv = dirVecFor(dir); if (!dv) return null;
  if (!isNonNegInt(mainProg) || !isNonNegInt(branchProg) || branchProg > BRANCH_LENGTH) return null;
  if (![-1, 0, 1].includes(side)) return null;
  if (branchProg > 0 && side === 0) return null;
  const ax = Math.floor(anchor.x), ay = Math.floor(anchor.y), az = Math.floor(anchor.z);
  const mx = ax + dv.x * mainProg, mz = az + dv.z * mainProg;
  if (branchProg === 0) return { x: mx, y: ay, z: mz, kind: "main" };
  const px = dv.z * side, pz = -dv.x * side;
  return { x: mx + px * branchProg, y: ay, z: mz + pz * branchProg, kind: "branch", side };
}


// --- SUSTAIN-END-01 (v0.5.303): 終了条件の純粋核 (branch / pit 共通) ---
// 目標到達 (goal) ／ 掘り尽くし (branch: 枝の本数上限、pit: 目標深度の層まで完了) ／ 無進捗 (掘れず増えず) の3つ。
// 中止は既存の「やめて」経路 (clearSustainState) が担う。どれにも当たらなければ continue。
export const SUSTAIN_MAX_BRANCHES = 32;          // 主坑道 約96マス・枝32本で区画完了とする
export const SUSTAIN_IDLE_MS = 300000;           // 5分間 1ブロックも掘れず何も増えなければ打ち切る
export function decideSustainEnd(f) {
  const x = f || {};
  if (x.goal && Number.isInteger(x.goal.count) && Number.isInteger(x.have) && x.have - (x.goal.base || 0) >= x.goal.count)
    return { action: "end", exit: "goal", reason: "goal_reached" };
  if (x.kind === "branch" && Number.isInteger(x.branchIndex) && x.branchIndex >= SUSTAIN_MAX_BRANCHES)
    return { action: "end", exit: "exhausted", reason: "branches_done" };
  if (x.kind === "pit" && Number.isInteger(x.layer) && Number.isInteger(x.maxLayer) && x.layer > x.maxLayer)
    return { action: "end", exit: "exhausted", reason: "pit_done" };
  if (Number.isFinite(x.idleMs) && x.idleMs > SUSTAIN_IDLE_MS)
    return { action: "end", exit: "idle", reason: "no_progress" };
  return { action: "continue" };
}

// --- SUSTAIN-PIT-01 (v0.5.303): 露天掘りの幾何の純粋核 ---
// 範囲は origin (x,z) を角とする size×size。層 L は y = origin.y - L のブロック面 (L=0 は開始時に立っていた面の1つ下)。
// 出入り路: 外周を回る螺旋の下り段。外周の添字 p (0..P-1, P=4(size-1)) の列で、層 L の掘削時に
// L ≡ p (mod P) のブロックを「段の床」として残す。段 i は列 i mod P、足は y=origin.y-i+1 … 段 i→i+1 は隣の列へ1段下がるだけ
// (落差1)。上の層は全て掘られるため各段の頭上2マスは空いている。外周は時計回り。
export function pitPerimeterIndex(size, dx, dz) {
  const n = size - 1;
  if (!(Number.isInteger(dx) && Number.isInteger(dz)) || dx < 0 || dz < 0 || dx > n || dz > n) return -1;
  if (dz === 0) return dx;                 // 上辺 (0..n)
  if (dx === n) return n + dz;             // 右辺 (n+1..2n)
  if (dz === n) return 3 * n - dx;         // 下辺 (2n+1..3n)
  if (dx === 0) return 4 * n - dz;         // 左辺 (3n+1..4n-1)
  return -1;
}
export function pitPerimeterCell(size, p) {
  const n = size - 1, P = 4 * n, q = ((p % P) + P) % P;
  if (q <= n) return { dx: q, dz: 0 };
  if (q <= 2 * n) return { dx: n, dz: q - n };
  if (q <= 3 * n) return { dx: 3 * n - q, dz: n };
  return { dx: 0, dz: 4 * n - q };
}
export function pitKeepsBlock(size, layer, dx, dz) {
  if (!Number.isInteger(layer) || layer < 0) return false;
  const p = pitPerimeterIndex(size, dx, dz); if (p < 0) return false;
  const P = 4 * (size - 1);
  return (layer % P) === p; // 段 i の床は層 i の列 (i mod P)
}
// 層 L で掘るセル列 (蛇行順)。段の床は除く。
export function pitLayerCells(origin, size, layer) {
  if (!origin || !Number.isFinite(origin.x) || !Number.isFinite(origin.y) || !Number.isFinite(origin.z)) return [];
  if (!Number.isInteger(size) || size < PIT_MIN_SIZE || size > PIT_MAX_SIZE || !Number.isInteger(layer) || layer < 0) return [];
  const out = [], y = Math.floor(origin.y) - layer, ox = Math.floor(origin.x), oz = Math.floor(origin.z);
  for (let dz = 0; dz < size; dz++) {
    for (let i = 0; i < size; i++) {
      const dx = dz % 2 === 0 ? i : size - 1 - i;
      if (pitKeepsBlock(size, layer, dx, dz)) continue;
      out.push({ x: ox + dx, y, z: oz + dz });
    }
  }
  return out;
}
// 段 i の立ち位置 (足のセル)。帰り道・出入りの検証に使う。
export function pitStairStand(origin, size, i) {
  const c = pitPerimeterCell(size, i);
  return { x: Math.floor(origin.x) + c.dx, y: Math.floor(origin.y) - i + 1, z: Math.floor(origin.z) + c.dz };
}
