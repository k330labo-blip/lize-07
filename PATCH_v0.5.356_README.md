# LIZE-07 v0.5.356 パッチ

対象: 作業ツリーの v0.5.355。`../PLAN.md` §A〜§E に対応する。公式ツリーへの統合、GitHub 公開、BDS 実走は未実施。

## §A 鉄系 — 原因と変更

- **原因（未観測列）**: 列挙時点の距離・現在yawのFOV・露出・LOSを通らない列が、候補から破棄されていた。地下では岩の向こうや視野外の列が多く、近い列を見に行く接続がないまま32ブロック先の地域目標へ進んでいた。
- **変更（保持・選択）**: 生の地形列挙で得た未観測列を `state=unverified` として保持する。通常の潜行起点としては選ばず、検証済みpending → 最も近いunverifiedへの接近 → 抽象地域の順で選ぶ。`relocateOreSearch` と通常の `retryMineLeg` の選択入口を両方接続した。接近は `approach=true` を持ち、地域と同じ `tickOreRelocation` → `advanceOreRegion` → 既存の掘削・歩行を使用する。元の列挙範囲は変更しない。
- **変更（到着）**: 既存の距離1.5以内で列そのものの `dryStandOk` と `observedRouteCell` を再検証する。成功時だけ観測済み通常候補として確定し、arrivedから同じ採掘工程へ戻る。失敗時は列・aliasをfailedに記録し、次の候補へ渡す。接近選択も既存retryを1回消費し、到着で回数や時計を作り直さない。
- **原因（観測待ち）**: 地域方向は空キューにしか積まれず、feederによる見回し列の上書きとも競合した。待ち時間の記録がなかった。
- **変更（視線）**: 必要yawをキュー先頭に移し、±15度の既存方向を再利用して重複を避ける。待機中の方向はそのrelocationだけが保持し、feederが列を更新するときも先頭に供給する。観測成功またはrelocation終了で保持がなくなり、通常の見回しへ戻る。危険注視等の既存consumer優先条件は変更しない。
- **変更（隣接掘進）**: 実観測fixtureで、頭高の岩が下側セルのLOSを遮ることも確認した。鉄系の段階掘進に限り、隣接セルの頭高側から開け、各非空気セルを掘る直前にも `observedRouteCell` を通す。空気セルは掘削対象にせず既存安全・歩行判定へ進む。他の `tickTunnel` 呼出経路の順序・判定は維持する。
- **移動失敗**: `moveFailedFor` はbodyの目標キーと失敗理由を照合しており、自位置保持が即座に遠方目標の失敗を意味する実装ではない。ただし接近開始時に遠方目標の失敗が残ることがある。段階掘進ではその失敗を候補却下へ流さず、観測待ち以外の実際の隣接歩行先を照合する。関数自体と他用途は変更しない。
- **計数**: 同一legで初めて未観測へ分類した列idだけを `unobservedColumns` へ記録し `reject_unobserved` を加算する。refreshで再列挙しても旧候補オブジェクト・unverified/failed・aliasを保持する。既存overlapping_work / unsafe / aliasの理由分離は維持する。355 READMEの「同じ列の再却下も含む」という説明は、unobservedについて本版で置き換わる。
- **知覚契約**: unverifiedは観測・乾き・鉱石の存在の主張ではない。世界モデルへ未検証の列を登録しない。隠れた鉱石の座標を目標・世界記憶へ渡さない。掘削は観測した隣接セルと既存安全・道具ゲートのみ。UNKNOWNをABSENTへ変換しない。
- **期限契約**: 20秒/試行、最大6再試行、無収量9000/15000/20000tick、SHAFT_REUSE_RADIUS=32、列挙半径2〜16、観測距離16、FOV120度、その他の閾値・上限・窓・定数は変更していない。抽象地域の期限失敗は既存の有限試行として残す。

## §B pit73-b11 — 訂正のみ

台帳の「納品段の取りこぼし」は誤り。b11はgather段の15/16、longtaskはlegsの7/8で、納品段へ一度も入っていない。`deliver_work_release` / `deliver_approach` はともに未発火。水際の液体transit反復で最後の1本を集め切れずtick capに達したものとして訂正する。液体経路は本版のガード対象であり、コード変更しない。

原木1029（収量14・無言、gather段の既知形）、原木2718（収量2・無言）も変更せず残件とする。

## §C ガード

液体回復・水路・rescue_wait・狩猟・納品段の製品関数、body_sim.js全文、climb_budget発火条件は変更していない。354由来の液体/狩猟関数と身体全文SHA-256を新規テストでも固定検査する。編集前main.jsとの関数比較では、変更は鉄系8関数とapplyGazeのfeeder接続に限定され、それ以外の関数・トップレベルconst宣言は同一である。355の納品全体経路を引き続き検査する。

## 新規記録キー

| キー | 内容 |
| --- | --- |
| branchmine:region_observe_wait | candidate、source、approach、次の隣接セル、試行開始からのage(ms)。既存noteFailの間引きで待機を可視化。 |
| branchmine:approach_verified | 到着時再検証のverified/failedと候補id。 |

既存candidate_stateには `approach=true/false` を付加する。source=observed_dryは列挙元であり、state=unverified / approach=trueの間は観測済みと解釈しない。reject_unobservedのtotalはleg内の初回分類列数。ログ通算(n)とは異なる。新規永続DPはない。

## §D 全体経路テスト

`tests/test_v0356_paths.mjs` を新設し、validateの355ブロック直後に同形式で登録した。355と同じ関数名・括弧対応の実ソース抽出、353由来の世界/API/時計fixtureを使用する。FOV・LOSは実observability関数を使用する。

1. 未観測列の保持 → 最も近い接近対象 → 実観測ゲート → 実掘削・歩行 → 到着再検証 → 通常候補確定 → 実原鉄10個採取 → 主人へ移転。
2. 到着後に濡れた列の再検証失敗 → failed履歴 → 次候補。到着前の世界モデル登録がないこと。
3. feeder列あり・FOV外 → 必要yawを先頭へ、重複なし → 実feeder再供給 → 回転 → 同じ20秒窓内で掘削開始。遠方目標の失敗残留で早期却下しないこと。
4. 隠れたダイヤ鉱石が目標・モデル・掘削へ漏れず、全掘削セルが観測済みかつ水平隣接であること。
5. 同じanchorで2回refreshしてもreject_unobservedが増えず、failedも復活しないこと。
6. 検証済みpendingが接近対象より優先され、通常retry入口もunverifiedへ接続すること。
7. 開通済みの空気セルに非空気観測を要求して停止せず、実歩行へ進むこと。
8. 未観測待ちでも既存20秒・有限retryが働き、明示的rescue_waitへ終端すること。
9. 液体/狩猟/身体・登攀の不変ハッシュ、版/API/debug契約。

## §E 版・変更ファイル

VERSIONとBP/RP manifestのheader/modules/双方向依存/descriptionを0.5.356へ揃えた。server/server-ui=2.0.0、gametest=1.0.0-beta、LIZE_DEBUG_ALL=falseを維持。

- BP/scripts/main.js
- BP/scripts/config.js
- BP/manifest.json
- RP/manifest.json
- tools/validate.py
- tests/test_v0356_paths.mjs（新規）
- PATCH_v0.5.356_README.md（新規）

既存テストは次の18ファイルの版ピンを同じ版へ更新した（動作期待値は変更なし）。resteerの版正規表現も同じ版へ更新した。

- tests/test_goap_2c_audit_cyc2631_a01.mjs
- tests/test_inspect_move_ttl_cyc2637_a02.mjs
- tests/test_inspect_need2_cyc2640_a03.mjs
- tests/test_phase2_h1_baseline_cyc2621_a02.mjs
- tests/test_pickup_actflicker_cyc2637_a03.mjs
- tests/test_pickup_ban_clock_cyc2633_a03.mjs
- tests/test_pickup_segloss_cyc2640_a04.mjs
- tests/test_r06_wholepath_cyc2579.mjs
- tests/test_reach_a03_03_cyc2604.mjs
- tests/test_reach_audit_cyc2639.mjs
- tests/test_rest_noexit_cyc2580.mjs
- tests/test_resteer_samekey_carry_cyc2634_a02.mjs
- tests/test_survey_wantat_progress_cyc2367.mjs
- tests/test_sustain_suspend_exit_cyc2640_a02.mjs
- tests/test_v0352_paths.mjs
- tests/test_v0353_paths.mjs
- tests/test_v0354_paths.mjs
- tests/test_v0355_paths.mjs

追加の固定行番号ピン更新（今回のtickTunnel内4行増加に対応。処理内容・動作期待値は変更なし）:

- tests/test_water_stamp_cyc2542.mjs
- tests/test_sustain_2c1_cyc2639.mjs
- tests/test_survey_wantat_progress_cyc2367.mjs（上記版ピン更新と同一ファイル）

## 検証結果

- 新規経路テスト: 9 passed, 0 failed。
- ピンドリフト: 567件照合、drift 0、終了コード0。
- 355全体経路: 10 passed, 0 failed。
- 最終validate: OK 1857 / FAIL 0、終了コード0、`=== 全合格 ===` まで完走。stdinは `< /dev/null` で閉じている。ログは `../worklog/validate-final.log`、終了コードは `../worklog/validate-final.exit`。
- 作業記録・検証ログ: `../worklog/`（ツリー外）。
- BDS実走: 未実施。

## 残件

鉄系の実収量・完遂・観測待ちageのBDS証跡による再測定。32ブロック地域目標が20秒で期限になる有限試行自体は維持。pit73-b11のgather15/16での液体transit停滞、原木1029（14）・2718（2）の未完遂は据え置き。公式ツリー統合・公開は行っていない。
