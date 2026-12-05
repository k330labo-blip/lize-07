// cave_discovery_math.js — CAVE-DISCOVERY-01 (v0.5.366): 地下で洞窟の「発見」が
// 成立するための純粋核 (タイミング・記録フィールドの整形だけを担い、実読み取りはしない)。
//
// 根拠: work-cave-trigger/ANALYSIS.md (ベンチ s364-b / v0.5.364 の実測)。
//   M1: 地下では観測空間の蓄積が進まない (適応レベル3 = 前方の光線1本では、
//       1 run の新規空気は 268〜532 セルで、空洞の約4,200セルに届かない)。
//       → 降下の節目で見回し (実回転) を行い、発見専用の観測要求には適応レベルに
//         依らない方向の下限を持たせる (perception_shadow の minDirections)。
//   M2: r.work がある間は発見評価が走らなかった → main.js 側で評価だけ解禁した。
//   M3: 戦略0 のゼロ予算が坑道掘り attempt で消費された → gather_session の
//       noteDiscoveryEvaluated が「評価が走った」ことをもってゼロを消す。
//   可視化: 発見失敗は理由カテゴリと材料の実数を EV へ残す (caveDetectFields)。
//       従来は caveSessionDiscover が無言で null を返し、どの述語で落ちたか
//       ログから追えなかった。cave:skip の EV に理由フィールドが無かった件も同じ。

// 発見専用リクエストの方向の下限 ([yawOffsetDeg, pitchDeg]。perception_shadow の
// SHADOW_ADAPT_LEVELS と同じ形式)。レベル2/3 (3方向/1方向) でもこの十字は確保する。
// FOV 120° の内側に収まる範囲だけを使う (範囲外の光線は adapter が fov-or-distance で捨てる)。
//
// SUPPLY-02 (v0.5.369): work-v368-analysis/ANALYSIS §5-B1。368 の実測では、
// (a) 垂直光線 (±35°) が配列の最後 (index 3, 4) にあり、サンプルの大半が
//     壁時計クレジット枯渇の partial で終わるため事実上発射されなかった
// (b) ±35° は斜率 tan35°≈0.70 が緩く、1本の光線が同じ列に留まるのは約1.4セルで
//     高さ3の run (分類器 C3 の要求) を作りにくい
// → ±65° (斜率 tan65°≈2.14、同じ列に約3セル留まる) を加え、垂直光線を水平光線と
// 交互に並べる (index 1=急上、3=急下)。partial で歩行が途中で切れても、最初の
// 数本の中に上下方向が必ず含まれる。±35° は中間の斜めとして末尾に残す。
//
// RECON-C1 (v0.5.370, work-v369-analysis/ANALYSIS §5-F1): 真上 (pitch -90) を
// index 1 に追加する。-65° では到達点が自分の列からずれるため、立っている列
// そのものの天井セルは 1 本も確定できなかった (s369-a: 天井証拠は 4 列分のみ)。
// 真上なら自分の列の天井が 1 光線で確定する (鉛直光線は FOV の yaw 判定を
// 素通りする: perception_math の FOV は水平成分が無い場合に true)。
export const CAVE_DISCOVERY_MIN_DIRECTIONS = [[0, 0], [0, -90], [0, -65], [-45, 0], [0, 65], [45, 0], [0, -35], [0, 35]];

// SUPPLY-02 (v0.5.369): 発見用光線の距離 (ANALYSIS §5-A3)。従来は全リクエスト
// 共通の 24 で、1本の水平光線の完走に最大で読み24回×単価8 + DDA + 書き込みが
// 要り、レベル3 (作業上限 512/tick) では5方向の下限セットすら1 tick で歩き
// 切れず、partial の継続も pose リセットで潰れていた。16 なら1本あたり最大で
// 読み16回 ≈ 144 単位に収まり、下限7方向でも約3 tick の継続で完走できる。
// 分類器の走査半径 (scanR=24) とは独立に決める (発見の材料集めが目的で、
// 区画の評価範囲は分類器側が別に持つ)。
export const CAVE_DISCOVERY_RAY_DISTANCE = 16;

// 見回しの節目 (校正値)。段の完了に相当する動きを「高さの低下・水平移動・時間」で近似する:
//   DROP: 螺旋1段 (1〜2段分) 沈むごとに1回。DRIFT: 坑道を掘り進む水平移動。
//   SWEEP_MS: 動きが無くてもこの間隔では必ず1回 (見回し自体は約1.2秒で終わる)。
export const CAVE_DISCOVERY_DROP = 3;
export const CAVE_DISCOVERY_DRIFT = 10;
export const CAVE_DISCOVERY_SWEEP_MS = 20000;

export function createCaveDiscoveryState() {
  return { sweepAt: 0, x: null, y: null, z: null, sweeps: 0, evalPending: false, evalNotedAt: 0, evalSawActive: false, reconKey: null, reconAttempts: 0, reconLastAt: 0, reconUntil: 0 };
}

// ===== RECON-C1 (v0.5.370): C1 不足時の偵察 (work-v369-analysis/ANALYSIS §5-F1) =====
// 根拠: s369-a の最良 run では確定列が 87 列中 4 列しかなく、C1 が証拠の絶対量でも
// 不足していた。天井セルは上向き光線がその列で止まった時にしか観測空間に入らず、
// 空洞帯での見回しは 1 回だけだった。DEFINITION.md の判定不能時の振る舞いは
// 「安全な場所から見に行く (偵察)」であり、分類が incomplete で不足に C1 が
// 含まれる時に、その場 (接続口 = 現在の評価位置) で yaw を回しながら上向き光線を
// 含むサンプルを優先つきで完走させる。偵察は既存の見回し (実回転) と発見サンプル
// (優先つき) の基盤の上で行い、記録は正当な観測だけ (未観測を観測済みにはしない)。
//
// 方向セット: 真上 (-90) を先頭に、上向きを yaw ±45° にも配る。通常の下限より
// 長いため shadowEffectiveDirections では全レベルでこのセットが勝つ。yaw の回転は
// 見回し (look sweep) の実回転が担い、サンプルは姿勢ごとに相対方向で歩くため、
// 一巡で周囲 8 方向の上向き到達点が得られる。
export const CAVE_RECON_DIRECTIONS = [[0, -90], [0, -65], [-45, -65], [45, -65], [0, -35], [-45, 0], [0, 0], [45, 0], [0, 65], [0, 35]];
// 発動の上限 (暴走防止): 同一区画 (同一性キー) ごとに最大 3 回まで、間隔は
// 20 秒以上空ける。窓は 9 秒 (見回し一巡 約1.2 秒 + 優先サンプルの完走と、
// SUPPLY-01 の評価保証の保険 6 秒を覆う長さ)。上限に達した区画では以後
// 偵察しない (DEFINITION の「観測が増えない試行が 2〜3 回続いたら保留する」)。
export const CAVE_RECON_MAX_ATTEMPTS = 3;
export const CAVE_RECON_COOLDOWN_MS = 20000;
export const CAVE_RECON_WINDOW_MS = 9000;

// 区画の同一性キー: 最小隅 (全セルの最小 x/y/z) + 空気セル数。F5 の skip 間引きの
// 拡張と、偵察の予算キーで共用する。セルを持たない区画は null (同一性なし)。
export function caveCompartmentKey(comp) {
  if (!comp || !Array.isArray(comp.cells) || !comp.cells.length) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  for (const c of comp.cells) {
    if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)) continue;
    if (c.x < minX) minX = c.x; if (c.y < minY) minY = c.y; if (c.z < minZ) minZ = c.z;
  }
  if (!Number.isFinite(minX)) return null;
  return `${minX},${minY},${minZ}:${comp.cells.length}`;
}

// 偵察が要るか。分類が判定不能 (target=unknown) で不足に C1 が含まれ、同一区画の
// 試行上限とクールダウンを満たす時だけ due。区画が変われば予算は新しい区画のもの
// になる (attempts はキーごとに数える)。
export function caveReconDue(state, comp, now) {
  if (!state || !comp || !comp.labels || !finite(now)) return { due: false, why: "invalid" };
  if (comp.labels.target !== "unknown") return { due: false, why: "not_unknown" };
  if (!(comp.labels.missing || []).includes("C1")) return { due: false, why: "c1_not_missing" };
  const key = caveCompartmentKey(comp);
  if (key == null) return { due: false, why: "no_key" };
  const attempts = key === state.reconKey ? (state.reconAttempts || 0) : 0;
  if (attempts >= CAVE_RECON_MAX_ATTEMPTS) return { due: false, why: "exhausted", key, attempts };
  if (attempts > 0 && now - (state.reconLastAt || 0) < CAVE_RECON_COOLDOWN_MS) return { due: false, why: "cooldown", key, attempts };
  return { due: true, why: "c1_evidence", key, attempts };
}

// 偵察の開始を記録する (試行回数・時刻・窓)。キーが変われば回数は数え直し。
export function noteCaveRecon(state, comp, now) {
  if (!state || !finite(now)) return state;
  const key = caveCompartmentKey(comp);
  if (key == null) return state;
  if (key !== state.reconKey) { state.reconKey = key; state.reconAttempts = 0; }
  state.reconAttempts = (state.reconAttempts || 0) + 1;
  state.reconLastAt = now;
  state.reconUntil = now + CAVE_RECON_WINDOW_MS;
  return state;
}

// 偵察の窓の中か (この間、発見サンプルは偵察用方向セットで歩く)。
export function caveReconActive(state, now) {
  return !!state && finite(now) && (state.reconUntil || 0) > now;
}

// この tick の発見サンプルに使う方向セット (偵察中は偵察用、それ以外は通常の下限)。
export function caveDiscoveryDirections(state, now) {
  return caveReconActive(state, now) ? CAVE_RECON_DIRECTIONS : CAVE_DISCOVERY_MIN_DIRECTIONS;
}

// ===== SUPPLY-01 (v0.5.368): 見回し節目での発見評価の保証 =====
// 根拠: work-v367-analysis/ANALYSIS.md §4・§8-1。367 では分類器が正しく配布・
// 実装されていたが、系列全体で候補区画を返した評価は一度も無かった。sweep の
// 発火と発見評価は疎結合で、sweep #12 の呼び出しでは discover がリクエスト発行
// まで進まず、Bot が空洞内にいた約11秒間は評価自体が一度も実行されなかった。
// → 節目で見回しを始めたら「評価待ち」を立て、見回しの完了 (または対象発見に
// よる中断) を観測した最初の機会に、RESCAN 間隔を飛ばしてでも評価を1回は
// 実行する。完了がどうしても観測できない場合の保険として、待ちが
// EVAL_FALLBACK_MS を超えたら材料のある範囲で評価する (無期限に保留しない)。
export const CAVE_DISCOVERY_EVAL_FALLBACK_MS = 6000;

// 節目で見回しを開始したことを、評価待ちとして記録する。既に待ちがある場合は
// 先の見回しの完了を待つ (notedAt は上書きしない)。
export function noteDiscoveryEvalPending(state, now) {
  if (!state || !finite(now)) return state;
  if (!state.evalPending) { state.evalPending = true; state.evalNotedAt = now; state.evalSawActive = false; }
  return state;
}

// 評価待ちを畳む (評価を実行した / 洞窟エピソードや戦略変更で不要になった)。
export function clearDiscoveryEval(state) {
  if (!state) return state;
  state.evalPending = false; state.evalNotedAt = 0; state.evalSawActive = false;
  return state;
}

// 見回しの完了を観測できたか。obs は見回し状態の写し:
//   { now, active, lastCompletedAt, lastFoundAt } (look_sweep_math の状態)。
// 完了の形は3つ: 一巡して lastCompletedAt が進んだ / 対象が見つかり
// lastFoundAt が進んで見回しが止まった / 開始したのを見た後に active でなくなった。
// 見回しがまだ回っている間は ready にしない (観測を取り込んでから評価する)。
export function discoveryEvalReady(state, obs) {
  if (!state || !state.evalPending) return { ready: false, why: "none" };
  if (!obs || !finite(obs.now)) return { ready: false, why: "invalid" };
  if (obs.active) return { ready: false, why: "sweeping" };
  const notedAt = state.evalNotedAt || 0;
  if (finite(obs.lastCompletedAt) && obs.lastCompletedAt >= notedAt && obs.lastCompletedAt > 0) return { ready: true, why: "completed" };
  if (finite(obs.lastFoundAt) && obs.lastFoundAt >= notedAt && obs.lastFoundAt > 0) return { ready: true, why: "found" };
  if (state.evalSawActive) return { ready: true, why: "ended" };
  if (obs.now - notedAt >= CAVE_DISCOVERY_EVAL_FALLBACK_MS) return { ready: true, why: "timeout" };
  return { ready: false, why: "waiting" };
}

const finite = (v) => Number.isFinite(v);

// 見回しが要るか。obs: { now, x, y, z } (作業者の現在位置と時刻)。
// 初回 (基準点が無い) は必ず due。未知の入力では発火側へ倒さない。
export function discoverySweepDue(state, obs) {
  if (!state || !obs || !finite(obs.now) || !finite(obs.x) || !finite(obs.y) || !finite(obs.z)) return { due: false, why: "invalid" };
  if (!finite(state.y) || !finite(state.x) || !finite(state.z)) return { due: true, why: "first" };
  if (state.y - obs.y >= CAVE_DISCOVERY_DROP) return { due: true, why: "drop" };
  if (Math.hypot(obs.x - state.x, obs.z - state.z) >= CAVE_DISCOVERY_DRIFT) return { due: true, why: "drift" };
  if (obs.now - (state.sweepAt || 0) >= CAVE_DISCOVERY_SWEEP_MS) return { due: true, why: "interval" };
  return { due: false, why: "recent" };
}

export function noteDiscoverySweep(state, obs) {
  if (!state || !obs) return state;
  if (finite(obs.now)) state.sweepAt = obs.now;
  if (finite(obs.x)) state.x = obs.x;
  if (finite(obs.y)) state.y = obs.y;
  if (finite(obs.z)) state.z = obs.z;
  state.sweeps = (state.sweeps || 0) + 1;
  return state;
}

// 失敗理由のカテゴリ: why 文字列の先頭トークン ("small air=40" -> "small",
// "hp=55%" -> "hp", "origin_unknown" -> "origin_unknown")。カテゴリが変わった
// ときだけ記録する間引き (legacy の caveLastWhy と同じ流儀) の比較キーに使う。
export function caveReasonCategory(why) {
  const head = String(why == null ? "" : why).split(/[\s=]/)[0];
  return head || "unknown";
}

// ===== CLASSIFY-01 (v0.5.367): 3値分類器の根拠を記録へ載せるための整形 =====
// 分類器 (cave_explore の detectCaveClassified) が返した区画について、発見失敗の
// headline (理由カテゴリ) と EV フィールドを作る。headline の語彙は従来の flat 検出と
// そろえる (open_to_sky / small / narrow) ため、ベンチの理由集計が版をまたいで比較できる。
// 分類固有の理由 (flooded / rock / depth / incomplete) は新しいカテゴリとして足す。
export function caveClassifyHeadline(comp) {
  if (!comp || !comp.labels || !comp.conditions) return { category: "unknown", why: "classify unknown" };
  const { labels, conditions } = comp;
  if (labels.target === "target") return { category: "ok", why: "ok" };
  if (labels.target === "excluded") {
    if (conditions.C1.v === "F") return { category: "open_to_sky", why: `open_to_sky open=${conditions.C1.open} ceil=${conditions.C1.ceil} unknown=${conditions.C1.unknown}` };
    if (conditions.C5.v === "F") return { category: "flooded", why: `flooded water=${conditions.C5.water} ratio=${conditions.C5.ratio.toFixed(2)}` };
    if (conditions.C3.v === "F") {
      const narrow = Array.isArray(comp.span) && Math.min(comp.span[0], comp.span[1], comp.span[2]) < 5;
      return narrow
        ? { category: "narrow", why: `narrow span=${(comp.span || []).join("x")} tall=${conditions.C3.cluster}` }
        : { category: "small", why: `small air=${comp.air} tall_cluster=${conditions.C3.cluster}` };
    }
    if (conditions.C6.v === "F") return { category: "rock", why: `rock host=0 boundary=${conditions.C6.boundary}` };
    if (conditions.C4.v === "F") return { category: "depth", why: `depth depth=${conditions.C4.depth} min=4` };
    return { category: "excluded", why: `classify excluded ${labels.reason || ""}`.trim() };
  }
  // 対象とも対象外とも言えない (判定不能): 材料不足は small、条件不足は incomplete として残す
  if ((comp.air || 0) < 40) return { category: "small", why: `small air=${comp.air}` };
  return { category: "incomplete", why: `incomplete missing=${(labels.missing || []).join("+")}` };
}

// 区画の分類内訳を EV フィールドへ (c1〜c6 は T/F/U、ラベルは多軸のまま)。
// SUPPLY-02 (v0.5.369, ANALYSIS §5-D2): 区画の y 範囲 (yMin/yMax) も載せる。
// 368 の分析では cave:skip EV に span しか無く「どの層のシートか」が推定でしか
// 追えなかった。区画のセル集合から直接数える (分類器の規則は変えない)。
export function caveClassifyFields(comp) {
  if (!comp || !comp.labels || !comp.conditions) return { classify: null };
  const cs = comp.conditions;
  let yMin = null, yMax = null;
  if (Array.isArray(comp.cells)) {
    for (const c of comp.cells) {
      if (!c || !Number.isFinite(c.y)) continue;
      if (yMin === null || c.y < yMin) yMin = c.y;
      if (yMax === null || c.y > yMax) yMax = c.y;
    }
  }
  return {
    classify: comp.labels.target,
    clsReason: comp.labels.reason || null,
    shape: comp.labels.shape, clsOrigin: comp.labels.origin, knowledge: comp.labels.knowledge,
    missing: (comp.labels.missing || []).join("+") || null,
    c1: cs.C1.v, c2: cs.C2.v, c3: cs.C3.v, c4: cs.C4.v, c5: cs.C5.v, c6: cs.C6.v,
    depth: Number.isFinite(comp.depth) ? comp.depth : null,
    host: comp.host != null ? comp.host : null,
    yMin, yMax,
  };
}

// detectCave / detectCaveObserved の結果を EV のフィールドへ整形する。
// 成功時 (why="ok") も失敗時も同じ形で残し、後から「どの述語で・材料がどれだけ
// あって」落ちたかを追えるようにする。legacy 版に無い項目は null (分からない、であって 0 ではない)。
export function caveDetectFields(found) {
  if (!found) return { reason: "no_scan", why: "", air: 0, span: "", sky: 0, skyCeil: null, skyUnknown: null, skyCols: null, ores: 0, frontier: 0 };
  return {
    reason: caveReasonCategory(found.why),
    why: String(found.why == null ? "" : found.why),
    air: Number.isFinite(found.air) ? found.air : 0,
    span: Array.isArray(found.span) ? found.span.join("x") : "",
    sky: Number.isFinite(found.sky) ? found.sky : 0,
    skyCeil: Number.isFinite(found.skyCeil) ? found.skyCeil : null,
    skyUnknown: Number.isFinite(found.skyUnknown) ? found.skyUnknown : null,
    skyCols: Number.isFinite(found.skyCols) ? found.skyCols : null,
    ores: Array.isArray(found.ores) ? found.ores.length : 0,
    frontier: Array.isArray(found.frontier) ? found.frontier.length : 0,
  };
}
