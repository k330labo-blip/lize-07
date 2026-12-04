# v0.5.360 — shadow の実測時間に基づく適応制御

## 事象と実費用

v0.5.359 の20レーン再検証では、完走した全 run が資源疑い（TPS 11.89〜16.84）となった。10秒の watchdog ハングは発生していない。357 対照は TPS 19.81〜19.95、359 単独レーンは TPS 19.7〜19.8 だった。

s359-a/b の producer_cost、640窓（各20 tick）では、BDS shadow pump の壁時間は平均42.8 ms/tick、レーン別平均35.7〜52.7 ms/tick、p95窓は91〜175 ms/tick相当だった。消費単位は平均約750〜1,200単位/tickで、4096上限の約1/4〜1/3にすぎない。1000単位あたりの壁時間は p50 約35〜47 ms。Node 模擬の pump 平均2.2 ms/tickに比べ、BDSの単位あたり費用は約16〜21倍になる。参考の成分回帰では frontier 訪問が約0.20 ms/件、DDA＋書込みが約0.13 ms/件だった。ネイティブ getBlock とホストの CPU 競合・プリエンプションを固定単価の単位予算だけでは吸収できない。

## 修正

共有 acquisition budget に setTimeGate / setWorkLimit を追加した。ラウンド2では TIME_GATE_EVAL_SPENDS=32 の量子化を導入し、trySpend の時間ゲート判定をキャッシュする。未評価時と32回の呼び出し経過後に再評価し、false はそのtick中ラッチする。setTimeGate の差替えと begin のtick更新で判定・呼び出し数をリセットする。単位数チェックは毎回維持し、begin は動的な作業上限を保持する。

shadow は初回8msの時間クレジットで開始し、経過tickあたり1msを蓄積する（上限8ms）。pump の計画スライスは残高と4msの小さい方。実測時間を finally で精算し、時間ゲートも必ず解除する。残高は負になり、負債中は新規読み取り・DDAを始めない。スライスが0以下ならbot処理をスキップする。スライス>0では選択済みエントリの processEntry 開始と frontier 初回チャンク（最大32訪問）を無条件に実行し、歩行内部は量子化した予算ゲート、frontier の2チャンク目以降は時間確認で打ち切る。frontier は従来どおり訪問単位で課金する。

| レベル | heartbeat (tick) | requests/bot/tick | frontier訪問/tick | work上限 | 方向数 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0 | 40 | 2 | 256 | 4096 | 9 |
| 1 | 80 | 1 | 128 | 2048 | 5 |
| 2 | 160 | 1 | 64 | 1024 | 3 |
| 3 | 320 | 1 | 32 | 512 | 1 |

producer_cost の既存集約境界で costAcc.ms / 20 を評価する。1msを超えると1レベル上げ、0.35ms未満が連続3窓続くと1レベル下げる。中間の窓では連続カウントをリセットする。方向は actualYaw に yawOffset を加算し、pitch は絶対値として扱う。レベル0は従来の9方向の集合・順序を維持する。レベル変更時はキャッシュ済みposeを無効化してrayを再構築する。

shadow集約ログには level / timeCreditMs（整数）/ timeSliceMs を追加し、既存フィールドはすべて維持した。単位予算は構造的な上限として併存する。setEnabled / isEnabled のキルスイッチも維持している。

## 校正値

平均目標1 ms/tickは、357水準 TPS 19.8 のtick予算50msに対してshadowの取り分を2%以下に抑える値。スライス4msは単一tickで新規作業を開始する期間をtick予算の1割未満に抑える値。CAP 8msは停止後の再開時に計画スライス最大2tick分のバーストに収める値である。同期ネイティブ呼び出し自体は途中で止められず、ゲート評価間の1量子分の作業やfrontier初回チャンク、後処理は超過し得るため、実測超過分は負債として返済する。歩行ではDDAと読み取りのspendが対になるため、高単価読み取りの検査上限は slice + (TIME_GATE_EVAL_SPENDS/2 + 1) × 読み取り単価とする。

レベルの閾値1 / 0.35 msと3窓のヒステリシスは、負荷増加には早く反応し、低負荷時の復帰には静穏窓の継続を要求する。

## 変更していないもの

段階1の完了契約、frontierの3状態と枯渇の定義、UNKNOWN、観測キャッシュscope、partial理由（work-budget / read-budget）を維持した。legacy measure経路は予算・時間ゲートの対象外。既存の注入可能clock、read上限、公開されたレベル0の上限定数も維持している。

main.js / observability.js / cell_class.js / world_memory.js / body_sim.js / observed_space_math.js / perception_math.js は変更前後のSHA-256一致を確認した。test_v0357 / test_v0358 / test_v0359 は無変更。

## 検証結果

- config VERSION、両manifestのdescription、header / 全modules / 配列型dependenciesのversionは0.5.360に整合。文字列型API versionは維持。
- check_pin_drift.py: pins checked 567、drift 0。
- test_v0357_paths: 6 passed, 0 failed。main正規化ハッシュも一致。
- test_v0358_paths: ラウンド2で10回連続実行し、すべて14 passed, 0 failed。時間ゲート量子化とエントリ開始・frontier初回チャンクの無条件化により、初回pumpのfrontier差分検査も連続合格した。既存テストは無変更。
- test_v0359_paths: ラウンド2で5回連続実行し、すべて8 passed, 0 failed。
- test_v0360_paths: ラウンド2で5回連続実行し、すべて9 passed, 0 failed。量子分の読み取り費用を含む時間上限、partial理由、レベル適応、方向削減、50ms単発負債中（tick 2〜43）の読み取り停止とtick 44以降の再開、ログ、キルスイッチ、予算setter、例外時の解除・精算を検証。姿勢キャッシュ無効化の独立検査は単価0とし、量子化で増える負債の影響を除いた。
- 版pin更新対象のcycle系14件・v0352〜v0356の計19ファイルはすべて合格。resteerの正規表現形式の版pinも更新した。
- tools/validate.py にv0360を登録。全validateは検証側（Muse）が独立実行し、全合格（OK 1,861 / FAIL 0、終了コード0）。test_v0358_paths の20回連続・test_v0359_paths / test_v0360_paths の各5回連続も検証側で再実行し全て 0 failed、ピンドリフト 0 を再確認した。

## 未確認・受け入れ

BDS 20レーン実測が最終確認となる。単独レーンでは再発しないことが実証済みのため、受け入れは最初から20レーン全面系列で行う。ラウンド2で指定されたNode契約テストの連続合格は確認済み。BDSでの性能受け入れは未実施。

## 変更ファイル一覧

- `BP/scripts/observation_adapter.js`
- `BP/scripts/perception_shadow.js`
- `BP/scripts/config.js`
- `BP/manifest.json`
- `RP/manifest.json`
- `tools/validate.py`
- `tests/test_v0360_paths.mjs`
- `tests/test_goap_2c_audit_cyc2631_a01.mjs`
- `tests/test_inspect_move_ttl_cyc2637_a02.mjs`
- `tests/test_inspect_need2_cyc2640_a03.mjs`
- `tests/test_phase2_h1_baseline_cyc2621_a02.mjs`
- `tests/test_pickup_actflicker_cyc2637_a03.mjs`
- `tests/test_pickup_ban_clock_cyc2633_a03.mjs`
- `tests/test_pickup_segloss_cyc2640_a04.mjs`
- `tests/test_r06_wholepath_cyc2579.mjs`
- `tests/test_reach_a03_03_cyc2604.mjs`
- `tests/test_reach_audit_cyc2639.mjs`
- `tests/test_rest_noexit_cyc2580.mjs`
- `tests/test_resteer_samekey_carry_cyc2634_a02.mjs`
- `tests/test_survey_wantat_progress_cyc2367.mjs`
- `tests/test_sustain_suspend_exit_cyc2640_a02.mjs`
- `tests/test_v0352_paths.mjs`
- `tests/test_v0353_paths.mjs`
- `tests/test_v0354_paths.mjs`
- `tests/test_v0355_paths.mjs`
- `tests/test_v0356_paths.mjs`
- `PATCH_v0.5.360_README.md`
- `BRIEF_v0360.md`（指示書を削除）

## 修正ラウンド2の変更ファイル

- `BP/scripts/observation_adapter.js`（時間ゲート判定の量子化・ラッチ・リセット）
- `BP/scripts/perception_shadow.js`（正のスライスでエントリとfrontier初回チャンクを開始）
- `tests/test_v0360_paths.mjs`（量子化に合わせた時間上限・負債・姿勢検査）
- `PATCH_v0.5.360_README.md`（設計と検証結果の更新）
- `BRIEF_v0360_r2.md`（完了後に削除）
