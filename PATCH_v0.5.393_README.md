# PATCH v0.5.393 — セクション・プロファイラ (計測のみ)

製品軽量化トラックの第1段。BDS 実機でサブシステム別の処理時間を実測するための計測器を追加した。**挙動は変えていない** (閾値・頻度・ロジック・知覚の変更なし)。根拠は FIX_BRIEF.md (設計の正とされる `~/workspace/work-optimize/DESIGN.md` §1.3/§1.4 は作業環境から読み取り権限が得られず未参照。FIX_BRIEF の記述だけを根拠にした)。

## 変更

- 新規 `BP/scripts/perf_profile.js`: Minecraft 非依存の純粋な集計器 `createSectionProfiler({ enabled, clock, emit, tickOf })`。
  - API は `section(name, fn[, opts])` と `begin(name[, opts])` / `end(name)`。clock は注入可能 (既定 `Date.now()`)。
  - セクションごとに calls / totalMs / maxMs を集計し、20 tick 窓ごとに `perf:section` `{section, calls, ms, maxMs, sampleTick}` を排出 (producer_cost と同じ窓判定 `tick - start >= 19`)。
  - 1回 4ms 以上は窓を待たず `perf:spike` `{section, ms, tick}`。
  - `opts.self=true` は内側で計測した別セクションの時間を差し引いた自己時間を記録する (`brain:buildContext:rest` 用)。
  - 無効時は `section` が fn をそのまま実行して返すだけ、`begin`/`end`/`tick` は即 return (clock も読まない)。例外・戻り値は計測の有無で変わらない。
- `main.js`: `const prof = createSectionProfiler({ enabled: LIZE_DEBUG_ALL, emit: → eventLog.ev, tickOf: system.currentTick })`。窓の 1 tick interval は有効時 (ベンチビルド) だけ登録する。EV は producer_cost と同じ `eventLog.ev` 経路に合流。
- 計測点 11 種 (FIX_BRIEF の表どおり): `brain:buildContext:entityScan` / `brain:buildContext:percLight` (走査が走った回のみ) / `brain:buildContext:rest` (脳ループの buildContext 呼び出し。自己時間) / `brain:tasks` (decide〜ループ本体末尾) / `move:bodyTick` / `cave:classify` (detectCaveObserved・detectCaveClassified の呼び出し 6 か所) / `cave:legacyDetect` (旧 detectCave 2 か所) / `approach:tick` (caveApGo・surveyApGo・logApproachMove の 3 か所) / `scan:window` (visibleWindowScan 呼び出し 2 か所) / `scan:ray` / `persist:flush` (600 tick 周期)。
- VERSION、BP/RP の description・header・modules・dependencies (両方向) を 0.5.393 に更新。

## 組み込み方式 (FIX_BRIEF からの意図的な差分)

FIX_BRIEF は「対象の呼び出しを prof.section で包む」最小変更を指示しているが、main.js では **対象の呼び出し行を 1 バイトも変えず、前後に `if (typeof prof === "object") prof.begin(...)` / `prof.end(...)` の行を挿入**する形にした。理由:

1. 既存テストが呼び出し行の文字列そのものを目印にしている (例: test_v0361_p3/p4 の `const { ctx, scan } = buildContext(bot, p);`、test_v0366_fixes の `const found = detectCaveObserved(observedAt`)。包むと文字列が変わり落ちる。
2. 多数のテストが caveSessionDiscover / caveSessionExplore / visibleWindowHit / logApproachMove などを生ソースから抜き出して vm で実行しており、`prof` は束縛に無い。ガード無しだと ReferenceError になる (既存の `typeof shadowObserve === "function"` と同じ作法)。

例外で end が飛んだ場合は、同名の次の begin と外側の end が取り残しフレームを捨てる (記録はせず、計測が1回欠けるだけ)。`brain:buildContext:rest` だけは脳ループの同一行内に `prof.end` を挿入した (後続の tickGatherSupervisor を計測に含めないため。行内の既存文字列は保持)。

## デルタピン

`tests/v0393_main_deltas.json`: 392 基点 SHA-256 `3e9a36e059df5eb837c5eabbfe5c8399a95240e5419f7374b96b1cc2b8fc5289`。ハンク数 **46** (行挿入 45 + 行内挿入 1、すべて before が空 = 既存コードの書き換え 0)。`undo393Main` は 392 の全バイト SHA を照合し、`normalize393Main` は `normalize392Main` をチェーンする。392 の `undo392Main` を使っていた履歴テスト用に `undo392From393Main` を用意した。全体経路テスト群 (test_v0355/0356/0357/0359_paths・test_v0363_stage3・test_advisor_changing_actions・test_v0382_break_consume) と undo 系 (test_sustain_2c1・test_water_stamp・test_survey_wantat_progress・test_v0388_seek_widen・test_v0391_eval・test_v0382_break_consume) を 393 層へ付け替えた。

## 変更ファイル一覧

- `BP/scripts/perf_profile.js` (新規)
- `BP/scripts/main.js`
- `BP/scripts/config.js` (VERSION のみ)
- `BP/manifest.json` / `RP/manifest.json`
- `tests/test_v0393_perf.mjs` (新規) / `tests/v0393_main_deltas.json` (新規) / `tests/v0393_main_normalize.mjs` (新規)
- `tools/regen_v0393_main_deltas.py` (新規) / `tools/validate.py` (末尾に 393 ブロック)
- normalize 付け替え: 上記 12 本
- 版ピンのみ 392→393: test_goap_2c_audit_cyc2631_a01 / test_inspect_move_ttl_cyc2637_a02 / test_inspect_need2_cyc2640_a03 / test_phase2_h1_baseline_cyc2621_a02 / test_pickup_actflicker_cyc2637_a03 / test_pickup_ban_clock_cyc2633_a03 / test_pickup_segloss_cyc2640_a04 / test_r06_wholepath_cyc2579 / test_reach_a03_03_cyc2604 / test_reach_audit_cyc2639 / test_rest_noexit_cyc2580 / test_resteer_samekey_carry_cyc2634_a02 / test_survey_wantat_progress_cyc2367 / test_sustain_suspend_exit_cyc2640_a02 / test_v0352〜0356_paths / test_v0377_approach / test_v0377_cave_migration / test_v0379_cave_ore / test_v0380_cave_ore_watch / test_v0381_session_owns_work / test_v0382_break_consume / test_v0382_collect_once / test_v0383_escalate_defer_unreach / test_v0384_escalate_keys / test_v0385_survey / test_v0386_resume_hold
- `PATCH_v0.5.393_README.md`

## 検証状況 (重要)

作業環境で node / python のスクリプト実行・`node --check` がすべて権限拒否されたため、**新規テストも既存テストも実行できていない**。代替として次を機械的に確認した:

- 392 の main.js と現行の差分が上記 46 ハンクだけであること (diff)。
- 全ハンクの after が記載 offset / line に実在すること (grep -b -o -F、46/46 一致)、JSON の after 文字列と実ファイルの挿入行がバイト一致すること、挿入を除去した復元結果の SHA-256 が 392 基点と一致すること。JSON は jq で 46 件として解析できた。
- テスト側の版ピン 392 の残存なし (残りは main.js / recovery_food_math.js / v0392_main_deltas.json の履歴記述のみ)。

コーディネーター側で最初に以下を実行してほしい:

```sh
node tests/test_v0393_perf.mjs
node tests/test_v0361_p1.mjs; node tests/test_v0361_p3.mjs; node tests/test_v0361_p4.mjs
node tests/test_v0366_fixes.mjs; node tests/test_v0367_fixes.mjs; node tests/test_v0392_log_approach.mjs
node tests/test_v0355_paths.mjs; node tests/test_v0382_break_consume.mjs; node tests/test_v0391_eval.mjs
python3 ~/workspace/lizebench/tools/check_pin_drift.py .
python3 -u tools/validate.py
```

## 実機確認・申し送り

- 出荷ビルド (LIZE_DEBUG_ALL=false) では計測は完全に素通り。ベンチビルドで `[LIZE EV]` に `perf:section` / `perf:spike` が出ることを BDS で確認する (event_log は LIZE_DEBUG_ALL 時に全件出力)。
- `brain:buildContext:rest` は脳ループからの呼び出しだけを測る。entityScan / percLight は advisor 等の他経路の buildContext 呼び出しでも計上される (rest には入らない)。
- `cave:classify` は detectCaveObserved と detectCaveClassified を別呼び出しとして数える (1 評価 = calls 2)。
- `brain:tasks` などの内包セクションは子 (approach:tick / scan:window 等) を含む。自己時間なのは rest だけ。
