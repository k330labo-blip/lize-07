# PATCH v0.5.392

## 変更

- 泳ぎは通常の液体候補評価が空のときだけ継続する。最終走査の枯渇、および保留 seek の最大半径枯渇が入口。独立したモード・ループは無い。新しい足場・掘る・置くが現れた周期に通常の選択へ戻る。
- 接地、安全層の介入、注文の終了・取消で終了。泳ぎには期限や独自の停滞救済を追加しない。既知の注文目標→最後に観測した陸/所有者/召喚位置→入水方向→所有者の既定方向を純粋関数で選び、16ブロックごとに再導出する。
- 被弾 cause と dig_up_skip の理由を記録する。必須 EV は通常の間引きを回避する。
- HP は所持回復品→LOS 再確認済みの近傍家畜/食料ドロップ→利用可能な源も回復・調達の進捗も無い場合だけ理由つき切上げ。生肉は低回復量として HP 実測を再確認し、必要なら次の食料を調達する。瀕死・危険時の食料移動はしない。未知探索は無い。
- 原木ブロックと既存探索 waypoint の移動を接近核へ渡す (単位E)。ブロックは work_ready、探索 waypoint は地形を主張しない移動意図。身体・観測・使用権は単位Dと共有。選択・伐採・treeCands・pace は従来のまま。
- VERSION、BP/RP の description と header/modules/UUID dependencies を0.5.392に更新。API依存の文字列版と min_engine_version は従来どおり。

設計詳細: [DESIGN_v392.md](DESIGN_v392.md)。

## EV

| イベント | フィールド |
|---|---|
| `liquid:swim_start` | `source`, `via_hold` |
| `liquid:swim_end` | `reason`, `distance` (水平累積), `displacement`, `land_observations`, `via_hold` |
| `damage:self_hurt` | `cause` (API未提供時は `unknown`) |
| `mission:recovery_food` | `stage`, `reason`, `raw_low_heal`。`stop` の理由を必ず出す |
| `mission:wood_approach_blocked` | `reason`, `search` |
| 既存 `move:dig_up_skip` | `why`, `reason=no_block_not_underground`, `no_block`, `not_underground` を追加 |

## 検証

新規テストは `test_v0392_swim` 10件、`test_v0392_recover` 8件、`test_v0392_log_approach` 6件。海で8分以上経過しても継続し、足場が現れた周期に通常候補へ戻ること、池の掘る/置く、保留から泳いで接地し元の active な注文へ戻ること、HP安全・注文交換、EVの間引き回避、観測済み食料の既存hunt legへの配線、段差上の原木へ掘る/置くで接近することを実経路と固定地形で検証する。

SPEED-01 は `tests/test_v0387_speed.mjs`: 17 passed, 0 failed。

`python3 -u tools/validate.py` は終了コード0、`=== 全合格 ===`。登録チェック 1903 件が合格し、321個の BP JavaScript の構文エラーは0。完全なログは [VALIDATION_v392.log](VALIDATION_v392.log)。新規24件、SPEED-01の17件、既存全体経路・保持/再開・洞窟/接近・回収・デルタピンを含む。

最終 main.js SHA-256: `3e9a36e059df5eb837c5eabbfe5c8399a95240e5419f7374b96b1cc2b8fc5289`。

391への全体バイト復元・既存391ピンへの連鎖が成功し、デルタ内/外を故意に改変した2ケースはいずれも拒否された。recoveryFooting / liquidLadderPillarReady / liquidLadderWaterPillar / tickRecoveryPillar は391と実関数の文字列が一致した。`recovery_hold_math.js` は未変更。

初回の検証で判明した旧版番号、行番号、HPの旧180秒期限、旧6回却下終了の期待値を上記の方針で追随した後、最終の全検証を再実行して合格を確認した。権限拒否は無かった。

## デルタピン

391基点の SHA-256: `4ae3460320f4c7279aa3ed9f8dfbb9bfef172fa8c88b2d0ef6b1ef8f83f11357`。デルタ数: 32。

作業開始時のツリー内 main.js を変更前スナップショットとして使用した。指定された外部基点と同じ391であることは、391の正規化ピンの全体ハッシュまで戻る連鎖でも検査した。外部の公式ツリーは編集していない。

old 側 assert は `liquid:eval_end` と `function liquidEvalCycle` があり、392新規の `liquid:swim_start` と `function tickRecoveryFood` が無いこと。`undo392Main` は391の全バイト SHA を照合し、`normalize392Main` はさらに `normalize391Main` をチェーンする。指定7本の全体経路テストへ合成済み。デルタ内・外の故意の改変はいずれも検出された。

再生成:

```sh
python3 tools/regen_v0392_main_deltas.py ../baseline-main-391.js BP/scripts/main.js tests/v0392_main_deltas.json
```

この再生成は指定391基点を明示して行う。通常の正規化テストは外部ファイルを必要としない。

古いテストの固定版表記を392へ追随した。行番号ピンと391の期限/旧seek契約は厳密な `undo392Main` により391の歴史的実装を検証する。HPの180秒期限を期待したテストは、新しい進捗ベース判断に合わせて「時間だけでは終了しない」を検証する。旧345の水場6回却下テストも、現在は却下回数だけで注文を終了しない期待値に更新した。その他の検証条件は維持している。

## validate.py の391参照の洗い出し

既存の0.5.391 / v0391参照は3744行の説明コメント、3746行の `tests/test_v0391_eval.mjs` 実行、3747行の結果ラベル、3749行の例外ラベルの4箇所だけ。実パック版を391に固定する assert は無かった。これらは変更せず、末尾へ392の3テスト登録ブロックだけを追加した。

## 実機確認・申し送り

Node/Python の実行は可能で、権限拒否による未実行チェックは無い。Minecraft/BDS を起動した自然地形試験は未実施。

- 5647型で保留の海泳ぎ→新しい陸の観測→接地→元注文の活動再開を EV で確認する。原木の carrier は接地と新鮮な観測後に解放される設計なので、保留解除だけで鉱石用の GatherSession を強制生成しない。
- 2718型で実際の cause、所持品回復、近傍家畜の討伐・ドロップ回収・生肉の複数回復、理由つき切上げを確認する。
- 1618型と標準シードで原木 leg の掘る/置く接近、TTFO/完走率が387水準を維持するか計測する。
- SimulatedPlayer の長距離 transit 水泳・浮上、TPS、no_safe_exit率、回収完全性は実機校正が必要。Nodeの固定地形結果をこれらの実測値の代わりにはしない。

recovery_hold_math の再開関数、recoveryFooting、ピラー開始条件、精錬・クラフトは変更していない。接地・HP・危険・所有者・新鮮な観測の再開条件を緩めない。

## 変更ファイル一覧

以下は製品、テスト、登録・生成ツールの全変更ファイル。既存テストの多くは版ピンだけの追随。

- `BP/manifest.json`
- `BP/scripts/config.js`
- `BP/scripts/event_log.js`
- `BP/scripts/liquid_ladder_math.js`
- `BP/scripts/log_approach.js`
- `BP/scripts/main.js`
- `BP/scripts/recovery_food_math.js`
- `RP/manifest.json`
- `tests/test_advisor_changing_actions.mjs`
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
- `tests/test_suspend_notify_oneshot_cyc2479.mjs`
- `tests/test_suspend_resume.mjs`
- `tests/test_suspend_wait_persist.mjs`
- `tests/test_sustain_2c1_cyc2639.mjs`
- `tests/test_sustain_suspend_exit_cyc2640_a02.mjs`
- `tests/test_v0345_paths.mjs`
- `tests/test_v0352_paths.mjs`
- `tests/test_v0353_paths.mjs`
- `tests/test_v0354_paths.mjs`
- `tests/test_v0355_paths.mjs`
- `tests/test_v0356_paths.mjs`
- `tests/test_v0357_paths.mjs`
- `tests/test_v0359_paths.mjs`
- `tests/test_v0361_p3.mjs`
- `tests/test_v0363_stage3.mjs`
- `tests/test_v0366_fixes.mjs`
- `tests/test_v0377_approach.mjs`
- `tests/test_v0377_cave_migration.mjs`
- `tests/test_v0379_cave_ore.mjs`
- `tests/test_v0380_cave_ore_watch.mjs`
- `tests/test_v0381_session_owns_work.mjs`
- `tests/test_v0382_break_consume.mjs`
- `tests/test_v0382_collect_once.mjs`
- `tests/test_v0383_escalate_defer_unreach.mjs`
- `tests/test_v0384_escalate_keys.mjs`
- `tests/test_v0385_survey.mjs`
- `tests/test_v0386_resume_hold.mjs`
- `tests/test_v0388_seek_widen.mjs`
- `tests/test_v0391_eval.mjs`
- `tests/test_v0392_log_approach.mjs`
- `tests/test_v0392_recover.mjs`
- `tests/test_v0392_swim.mjs`
- `tests/test_water_stamp_cyc2542.mjs`
- `tests/v0392_fixture.mjs`
- `tests/v0392_main_deltas.json`
- `tests/v0392_main_normalize.mjs`
- `tools/regen_v0392_main_deltas.py`
- `tools/validate.py`
- `DESIGN_v392.md`
- `PATCH_v0.5.392_README.md`
- `VALIDATION_v392.log` (最終検証ログ)
