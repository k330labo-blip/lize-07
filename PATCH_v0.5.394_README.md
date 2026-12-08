# PATCH v0.5.394 — approach 費用の上限化 + brain:tasks 細分化

製品軽量化トラックの第2段。根拠は FIX_BRIEF.md (s393-p3 実測: brain:tasks と approach:tick でスクリプト時間の約98%、単発スパイク最大 10,005 ms)。

## 1. approach の費用上限化 (BP/scripts/approach_math.js / approach.js)

### 既定 step 予算を有限に
- `APPROACH.STEP_BUDGET = 1500` を新設 (main.js の caveApCtx が明示している 1500 と同値)。
- `approach.js` の `a.search.step(ctx.budget ?? Infinity)` を廃止。`ctx.budget` が未指定・非有限・0 以下なら `cfg.STEP_BUDGET` を使う。
- `createSearch().step(maxPops)` 自体も、未指定・Infinity・NaN・負数は `cfg.STEP_BUDGET` に倒す (どの呼び出し口からも無制限展開にならない)。
- `planOnce` (shadow/検証用の一回きり。main.js からは未使用) は `step(cfg.MAX_EXPANSIONS)` と `diagnose(..., stepBudget: MAX_EXPANSIONS)`。探索 1 本はもともと MAX_EXPANSIONS で必ず終わるので結果は従来と同じ。

### diagnose の予算化 (段の集合・順序・理由は不変)
- 段の列挙 (exhausted → unknown_space → climb/drop/swim/place/pillar/limits/dig/protected/compound → skipUnknown 時の unknown → no_path) は v0.5.393 の本文をそのまま生成関数 `diagnoseSteps` に移し、内部探索の実行だけを差し替え可能にした。
- 同期版 `diagnose(p)`: 内部探索 1 本ごとに `p.stepBudget` (既定 `cfg.DIAG_STEP_BUDGET = 1500`)。予算内に終わらない探索は「通らなかった」ではなく **inconclusive** とし、`{ reason: null, inconclusive: true, detail: { stage, relaxed }, via: [] }` を返す。後段の理由で代用しない (no_path にも、後段の方針理由にもならない)。
- 再開可能版 `createDiagnosis(p).step(budget)`: 内部探索の合計で budget ノードまで展開し、次の呼び出しで同じ探索の続きから再開する。全段が終わるまで結論を出さないので、結論は無制限に回したときと同一 (テスト C1 で v0.5.393 の原文と deepEqual)。
- 接近核は再開可能版を使う。1 tick あたり「探索 + 診断」の展開数は `min(ctx.budget, DIAG_STEP_BUDGET)` 以内 (探索が終わった tick は残り予算で診断を始める)。終わらなければ従来の `WAITING(budget)`。診断中の tick では観測待ちの判定を挟まず計画を続ける (下記「付随変更」)。
- 無進捗の停滞処理・同一目標の再要求では途中の診断を破棄する (探索と同じ扱い)。

### 診断キャッシュ
- slot ごとに最大 16 件。キー = 目標キー (tk) + 目標の全内容のハッシュ + 到達条件 + tolerance + 始点セル + standHint + capKey (failKey と同じ能力条件) + 資源 (breaksLeft/placesLeft/invBlocks) + 方針のハッシュ + 失敗保持の集合 (件数 + キー列のハッシュ) + skipUnknown + 観測の版 (revision)。
- 観測の版 (revision) が進めば別キー → 再実行。revision が提供されない ctx ではキャッシュしない。診断の途中で revision が変わった結果は保存しない。
- `ap.diagStats(r)` で runs / hits / waits / expansions / cached を読める (副作用なし)。

### 計測
- `approach:diagnose` を独立セクションとして計測。`approach.js` に `setApproachProfiler(prof)` (モジュール単位) を追加し、`createApproach({ prof })` が優先。main.js が 393 のプロファイラを注入する。出荷ビルド (LIZE_DEBUG_ALL=false) では section は素通り。
- approach:diagnose は approach:tick の内側にある (inclusive)。効果の比較は approach:diagnose 単体の ms / calls で見る。

### 付随変更 (意図的。挙動の意味論は保存)
- tick の手順 4 (観測待ち): `a.plan.kind === "observe"` でも、計画 (探索 `a.search` / 診断 `a.diag`) が途中なら観測待ち判定を飛ばして計画を続ける。従来は再開可能な探索が observe 状態で次の tick に `WAITING(observe)` へ戻り、revision が変わるまで止まっていた (ctx.budget=1500 の本番で潜在、既定予算が有限になると全呼び出しで顕在化するため)。観測待ちの上限 (OBSERVE_WAIT_MS) は結論 (afterDiagnose) 側で従来どおり判定する。

## 2. brain:tasks の細分化 (main.js・計測のみ)
393 と同じ作法 (呼び出し行は 1 バイトも変えず、前後に `if (typeof prof === "object") prof.begin/end(...)` 行を挿入)。外側の `brain:tasks` はそのまま残し (393 との比較用)、内側を 6 セクションに分割:

| セクション | 範囲 |
|---|---|
| `brain:tasks:decide` | decide(ctx)・発話・cb_mode 読み |
| `brain:tasks:orders` | tickTaskDialog・保留の再開/期限・toolPrep 昇格・条件 window/保留条件・倉庫・capStall |
| `brain:tasks:legs` | 液体退避・鉱石 leg 予算・tickLongTask/ltRunDuringExit・持続採掘 (降下/ブランチ/露天)・採取の無進捗 |
| `brain:tasks:mission` | tickMission (洞窟セッション等を含む)・建築・構造物探索 |
| `brain:tasks:follow` | 感情・助言行動・自発行動・追従/帰還/回収の実行目標・execArrive・tickAutonomy (非消費 tick の分岐全体) |
| `brain:tasks:post` | 坑道脱出・nav/fly 同期・視線・挨拶 |

## 3. 版上げ
VERSION、BP/RP の description・header・modules・dependencies (両方向) を 0.5.394。

## デルタピン
`tests/v0394_main_deltas.json`: 393 基点 SHA-256 `da93bcffa86562134421d41efae794d799f87e8802c2b7bf34ee9638d65e6d2d`、**14 ハンク** (すべて行挿入、before 空、挿入行はすべて `v0.5.394` を含む): import 1 + 注入 1 + brain:tasks 細分化 12。
`tests/v0394_main_normalize.mjs`: `undo394Main` / `normalize394Main` (normalize393Main をチェーン) / `undo393From394Main` / `undo392From394Main`。
393 層を使っていた 13 本 (test_advisor_changing_actions・test_v0355/0356/0357/0359_paths・test_v0363_stage3・test_v0382_break_consume・test_survey_wantat_progress_cyc2367・test_sustain_2c1_cyc2639・test_v0391_eval・test_v0388_seek_widen・test_water_stamp_cyc2542・test_v0393_perf) を 394 層へ付け替えた。

## テスト
新規 `tests/test_v0394_approach_cost.mjs` (validate.py 末尾に登録)。A: 既定予算の有限性 / B: diagnose の予算打ち切りと inconclusive / C: 十分な予算で v0.5.393 原文 (テスト内に写した legacyDiagnose) と同じ理由・優先順位・via・detail / D: 接近核で 1 tick の展開数 ≤ 1500 かつ結論は従来どおり / E: 診断キャッシュ (同一対象で抑止・revision/方針変化で再実行・revision なしはキャッシュしない) / F: 計測口・main.js 配線・6 セクション・デルタ往復・版。

## 変更ファイル一覧
- `BP/scripts/approach_math.js` / `BP/scripts/approach.js` / `BP/scripts/main.js` (14 行挿入のみ) / `BP/scripts/config.js` (VERSION のみ)
- `BP/manifest.json` / `RP/manifest.json`
- 新規: `tests/test_v0394_approach_cost.mjs` / `tests/v0394_main_deltas.json` / `tests/v0394_main_normalize.mjs` / `tools/regen_v0394_main_deltas.py`
- `tools/validate.py` (末尾に 394 ブロック)
- normalize 付け替え: 上記 13 本
- 版ピンのみ 393→394: test_goap_2c_audit_cyc2631_a01 / test_inspect_move_ttl_cyc2637_a02 / test_inspect_need2_cyc2640_a03 / test_phase2_h1_baseline_cyc2621_a02 / test_pickup_actflicker_cyc2637_a03 / test_pickup_ban_clock_cyc2633_a03 / test_pickup_segloss_cyc2640_a04 / test_r06_wholepath_cyc2579 / test_reach_a03_03_cyc2604 / test_reach_audit_cyc2639 / test_rest_noexit_cyc2580 / test_resteer_samekey_carry_cyc2634_a02 (エスケープ形) / test_survey_wantat_progress_cyc2367 / test_sustain_suspend_exit_cyc2640_a02 / test_v0352〜0356_paths / test_v0377_approach (エスケープ形) / test_v0377_cave_migration (エスケープ形 2 か所) / test_v0379_cave_ore / test_v0380_cave_ore_watch / test_v0381_session_owns_work / test_v0382_break_consume / test_v0382_collect_once / test_v0383_escalate_defer_unreach / test_v0384_escalate_keys / test_v0385_survey / test_v0386_resume_hold
- `PATCH_v0.5.394_README.md`

## 検証状況 (重要)
作業環境で node / python の実行が権限で拒否されたため (393 と同じ)、**新規テストも既存テストも実行できていない**。機械的に確認したこと:
- `grep -v -F 'v0.5.394' BP/scripts/main.js | sha256sum` が 393 基点 `da93bcff…6d2d` と一致 (= main.js の変更は v0.5.394 印の行挿入だけ)。
- デルタ JSON の after の連結 (`jq -j '.changes[].after'`) と `grep -F 'v0.5.394' main.js` の出力の sha256 が一致、14 件の line/offset が `grep -b -n` と一致。JSON/manifest は jq で解析可。
- 版ピン: 通常形・エスケープ形・配列形・description 形とも、tests/tools/BP/RP に 0.5.393 のピンが残っていない。

コーディネーター側で最初に以下を実行してほしい:
```sh
node tests/test_v0394_approach_cost.mjs
node tests/test_v0377_approach.mjs; node tests/test_v0377_regression.mjs; node tests/test_v0377_cave_migration.mjs
node tests/test_v0378_nav_yield.mjs; node tests/test_v0385_survey.mjs; node tests/test_v0392_log_approach.mjs
node tests/test_v0393_perf.mjs; node tests/test_v0355_paths.mjs; node tests/test_v0382_break_consume.mjs; node tests/test_v0391_eval.mjs
python3 ~/workspace/lizebench/tools/check_pin_drift.py .
python3 -u tools/validate.py
```

## 申し送り
- 実行未確認のため、test_v0394 の固定地形の見積り (A2: 封鎖地形の展開数 1656 > 1500 等) が外れた場合はテスト側の地形を広げて合わせること (実装側の予算値は変えない)。
- 既存の接近テストは ctx.budget 未指定 (= 旧 Infinity) で回していたものが多い。既定 1500 になり、探索・診断が複数 tick に分かれる (WAITING(budget) が増える)。到達・BLOCKED の理由は不変の設計だが、tick 数・時間を厳しく見ているテストがあれば最初に疑うこと。
- 診断の主探索 s0 (厳密探索) は接近核の本探索と同じ条件で再実行している (393 と同じ)。本探索の result を流用すれば 1 本分省けるが、今回は意味論保存を優先して見送った。
- caps.canBreak (関数) はキャッシュキーに含まれない (failKey/capKeyOf と同じ扱い)。main.js の caveApCtx は canBreak を渡していない。
- BDS 実測 (s394) では approach:diagnose の calls/ms/maxMs と、approach:tick の maxMs が 1 tick 1500 展開相当まで下がるかを確認する。brain:tasks の内訳は 6 セクションの合計 ≒ brain:tasks (外側) になるはず。
