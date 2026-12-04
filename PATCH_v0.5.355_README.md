# LIZE-07 v0.5.355 パッチ

対象: 作業ツリーの v0.5.354。`../PLAN.md` §A〜§D に対応する。公式ツリーへの統合、GitHub 公開、BDS 実走は未実施。

## §A pit73-b18 — 訂正と納品接近

- **訂正（証跡）**: server.log の停止中 diag は `work:null`。`mTargetLoc=(-4,67,-6)` と `mTargetState.state=absent` は残っているが、work:hold は failTail に残った過去の記録である。保持中の work が131秒間 tick されなかった、と読むのは誤り。原木16個の主人への移転は実測されていない。
- **原因（コード）**: `tickLongTask` の deliver 冒頭には、既に work/workChain/workHoldLeg の掃除と `LT_DELIVER_TIMEOUT_MS=300000` の期限がある。一方、採取の mTarget と原木接近状態は掃除していなかった。移動は `meeting || behindOf(owner,2)` に follow として向かい、移動到着と `DELIVER_RANGE=2.6` の主人への手渡し判定が別である。移動先近傍への到着が、主人への手渡し可能を意味しない経路がある。 例えば主人 `(0.5,63,0.5)`、bot `(-1.9,63,-0.9)`、移動先 `(-1.5,63,-0.5)` なら、移動先まで約0.57で身体は到着を返す一方、主人までは約2.78で手渡し範囲外になる。botの整数化表示は証跡と同じ `(-2,63,-1)` になりうる。これは契約不一致の具体例であり、ログに無い未丸め座標を復元したとの主張ではない。
- **変更**: deliver 遷移時と deliver tick 冒頭で `clearDeliverWork` を呼び、旧採取所有を解除する。UNKNOWN も「採取段を離れたため解放」するが、状態を ABSENT に書き換えない。目標近傍で手渡し範囲外なら `deliverApproachGoal` が主人の位置への接近を供給する。実在庫移転の成功条件は変更しない。
- **時計の補足**: `ltRunDuringExit` は craft/smelt だけを通し、deliver は current leg が無いため return false だった。この潜在的な所有中期限停止も直し、坑道帰還中は既存 `tickLongTask` の納品期限を評価する。まだ同じ納品タスクが存続している間は、坑道側の移動目標を保つ。時計の作り直し・延長はしない。
- **353-b00 との判定**: b18 の「work:hold 所有で時計停止」という同根仮説は採用しない。b00 は実際の digUp 所有と観測休止中の期限評価の問題であり、b18 の停止中 work は存在しない。ただし上記 deliver＋坑道帰還の潜在経路には「所有中に期限の読み手へ届かない」という同型構造があったため、その横断漏れも既存経路で修正した。b18 でこの潜在経路が発火したとまでは断定しない。
- **契約・限界**: 納品期限300秒、入庫失敗上限60、手渡し距離・次元・所有者・在庫転送を維持。位置ログは整数化されており、b18 の厳密な停止座標・到着判定は再現実走での確認が必要。コード上の接近停止経路を fixture で再現・解消したことと、元runの成功実証は区別する。

## §B 原木1029-a23 — §A と分離

- **証跡**: 最終は phase=legs、legIdx=7/8。tick7000→7200 で botLogs=10→11、mSinceAge は最後6157ms、work=null、mTargetState=present。最後の work:hold `(2,65,-8|oak_log)` は16:32:42、最後の進捗は16:32:48である。複数地域への探索・対象拒否・再採取が続いたまま cap を迎えている。
- **判定**: b18 の deliver 無言停止と同じ署名ではない。work:hold という過去キーだけで統合しない。
- **変更・契約**: 原木の hold 判定、接近8秒・15秒、累計30秒、既存の対象拒否→探索接続は変更していない。新規テストでは legs の到達不能原木が実 tickMission/tickWork を経て拒否・探索へ戻り、未収集分を納品しないことを確認する。1029で16本を集めきれるかは残件。

## §C 鉱石候補の生成・枯渇後の接続

- **原因（範囲と出典）**: `oreCandidates` は初回生成済み集合を再利用し、アンカーは初回 bot.location、深度記録は leg.depth。`findDryDiveStart` は半径2〜16・2刻み・16方向・高さ差 `[0,1,-1,2,-2]` の乾いた地形を列挙し、observed_dry は実観測ゲートで絞る。known_shaft は同次元・既存 SHAFT_REUSE_RADIUS・到達関係で絞る。地下での初回生成では極小集合になり、未観測・既掘削重複を除くと、次の探索ドメインへ接続せず `stopOreSearch` に直結した。
- **変更（生成）**: ローカル集合が枯渇したら現在の実位置で観測候補を再生成する。旧候補・alias・失敗列・既掘削履歴は同じ gather leg に保持する。なお枯渇していれば、現在位置と採掘方向から、既存 SHAFT_REUSE_RADIUS の範囲で抽象的な地域目標 `source=region_estimate` を生成する。これは乾いた足場や鉱石の存在を主張する候補ではないため、遠方の dryStandOk を必須にしない。
- **変更（接続）**: 通常の `relocateOreSearch` と `retryMineLeg` の両方がこの候補生成を使う。実製品の `tickBranchMine` → `tickOreRelocation` に ctx を渡し、地域目標では `advanceOreRegion` が観測可能な隣接地形だけを既存 `tickTunnel` → `startWork/tickWork` → `excavationMoveTo/tickExcWalk` へ渡す。未観測なら既存のlookSweepNowへ地域方向の視線を供給して掘削を待ち、その試行の既存20秒期限を消費する。実観測を得てから隣接地形を掘り、UNKNOWNを不在扱いしない。実到着で地域掘進の所有を掃除し、同じ任務の通常採掘へ戻る。地表ならその後既存の指定深度への降下が担い、地下なら現在深度で地域を探索する。新しい深度値や深度切替閾値は設けていない。
- **変更（face）**: 空振り面で単に方向だけ変えていた分岐を実候補選択・場所替えへ接続した。face の窓24/48、空振り判定、場所替えカウンタ4の判定はそのまま。**訂正**: 現行 `miningFaceWindow` 使用時の lowYield は `gained===0`。したがって6/48の relocate=false は現行仕様通りで、低収量の数値閾値を緩和・変更していない。増加中の窓は続け、次の空振り窓または既存9000/15000tickの無収量段階が実場所替えへ接続する。
- **変更（終端の受け手）**: 最終的な候補/再試行枯渇と20000tick無収量終了は、親子任務と移動所有を掃除し、既存 `beginRecoveryHandoff` / `tickRecoveryHandoff` の明示的 rescue_wait に接続する。帰還不能な地下から受け手なく通常追従へ落ち、no_path を繰り返す形を避ける。通知はこの受け手が送り、所有者不在は既存pendingとして保持する。別任務は既存の所有交替判定で待機を解除できる。
- **知覚契約**: 地域候補は位置・方向だけから生成する。隠れた鉱石の検索、遠方ブロックからの鉱石座標取得、UNKNOWN→ABSENT 変換は追加していない。掘削は隣接観測と既存の安全・道具・掘削判定を通す。観測済み通常候補と抽象地域を区別し、地域到着も実位置と乾いた足場で判定する。
- **期限契約**: 20秒/試行、再試行最大6、無収量9000/15000/20000tick、収集増加での既存時計リセットを維持。地域再生成によって retry 回数・時計を初期化しない。新しいタイムアウト、閾値、上限、窓は追加していない。

## §D ガード

液体回復・水路・rescue_wait・狩猟の製品関数は編集していない。body_sim.js は全文変更なしで、climb_budget の発火条件も不変。新規テストは354由来の液体/狩猟関数SHA-256とbody_sim.js全文SHA-256を検査する。

§C の理由終端から既存共通の救援待機受け手を呼ぶため、`liquid:terminal_handoff` / `mission:recovery_notice` には追加reason `ore_search_exhausted` が現れうる。これは終端後の受け手を再実装しないための呼出側の接続であり、水路選択や液体回復判定は変更しない。既存キーの safety / rescue_wait、sent / pending / suppressed の意味も維持する。

## 新規記録キー

| キー | 内容 |
| --- | --- |
| longtask:deliver_work_release | 旧mTargetの観測state、work有無、handoff=deliver。UNKNOWNの断定はしない。 |
| longtask:deliver_approach | near_goal_outside_transfer → ownerへの接近を再供給。 |
| branchmine:domain_resume | 再生成前後のアンカー、pending数、handoff=relocate。 |
| branchmine:reject_unobserved | 観測不足での候補却下。理由ごとの通算キーとleg内total。 |
| branchmine:reject_overlapping_work | 失敗列/既作業との重複での候補却下。 |
| branchmine:reject_unsafe | 通常の乾いた候補が不成立になった場合。 |
| branchmine:reject_alias | 同一生成集合内の列alias重複。 |

既存candidate_stateにはsource=region_estimateが追加される。新規永続DPはない。server.log の `[LIZE DEBUG]` 原行を使用し、failTail再掲は除外する。キーは最初3回と20回ごとの間引きのため、回数はキーごとの最後の `(n)` を読む。異なる理由を混ぜた旧candidate_rejectedの行数ではなく、理由別キーで計数できる。leg内totalとログ通算(n)は別物。計数は却下判定の発火回数であり、再生成時の同じ候補の再却下も含む（ユニーク座標数ではない）。

## 全体経路テスト

`tests/test_v0355_paths.mjs` を追加し、validateの354登録ブロック直後へ同じ形式で登録した。製品関数を関数名と括弧対応で実ソースから抽出し、353/354の方式で世界/API/時計fixtureと組み合わせる。部品の真偽値だけでなく、以下の接続を確認する。

1. deliver旧対象解放 → 実body managerの到着判定 → 手渡し範囲外からの再接近 → 主人へ実原木16個移転。
2. UNKNOWNの所有解放 → 既存納品期限 → 未納品在庫を保持して理由終了。
3. legs原木hold → 実tickMission/tickWork → 対象拒否・探索。納品経路とは分離。
4. 枯渇 → 地域候補 → **実tickBranchMine** → tickOreRelocation → 観測済み隣接石の実掘削 → 実歩行到着 → 同一任務で原鉄10個採取 → 主人へ移転。
5. UNKNOWNで掘削せず20秒期限 → 有限候補/既存最大6再試行 → 理由終端 → 複数tickのrescue_wait。
6. 6/48の判定不変 → 次の空振り窓から実候補選択へ接続。
7. unobserved / overlapping_workを独立キー・totalで記録。
8. 実main所有ゲート経由で、current legの無いdeliverでも坑道帰還中に既存期限が発火。
9. 既存20000tick終了 → 通知pending → 実main回復入口の待機消費 → 1回通知 → 新任務による待機解除。
10. 液体・狩猟・身体/登攀発火コードの不変ハッシュ、版/API/debug契約。

352/353経路テストのI1は「空振り面で4回その場方向変更」から「最初の空振りで実候補選択・到着、その後実採取・納品」へ更新した。正常な3/48の継続、未達時の親子掃除、所持10個の移転の期待は維持。352/353/354および既存14テストの版ピンと納品遷移の文字列ピンを同じ変更で更新した。既存14件は初回validateで検出した旧版固定値の修正であり、動作の期待値・閾値は変更していない。再作成ツールを納品せず畳むテストの配線ピンも、deliver冒頭の掃除を含む文字列へ更新した。

## 版・変更ファイル

config.js VERSION、BP/RP manifest header/modules/双方向UUID依存/descriptionを0.5.355へ揃えた。API依存文字列server/server-ui=2.0.0、gametest=1.0.0-beta、LIZE_DEBUG_ALL=falseを維持。

- BP/scripts/main.js
- BP/scripts/config.js
- BP/manifest.json
- RP/manifest.json
- tests/test_sustain_tool_remake_live_v0502.mjs（納品冒頭の掃除を含む配線ピン）
- tests/test_lt_deliver_noexit.mjs
- tests/test_v0352_paths.mjs
- tests/test_v0353_paths.mjs
- tests/test_v0354_paths.mjs
- tests/test_v0355_paths.mjs（新規）
- tests/test_survey_wantat_progress_cyc2367.mjs（版ピンのみ）
- tests/test_rest_noexit_cyc2580.mjs（版ピンのみ）
- tests/test_r06_wholepath_cyc2579.mjs（版ピンのみ）
- tests/test_reach_a03_03_cyc2604.mjs（版ピンのみ）
- tests/test_phase2_h1_baseline_cyc2621_a02.mjs（版ピンのみ）
- tests/test_reach_audit_cyc2639.mjs（版ピンのみ）
- tests/test_sustain_suspend_exit_cyc2640_a02.mjs（版ピンのみ）
- tests/test_goap_2c_audit_cyc2631_a01.mjs（版ピンのみ）
- tests/test_resteer_samekey_carry_cyc2634_a02.mjs（版ピンのみ）
- tests/test_pickup_ban_clock_cyc2633_a03.mjs（版ピンのみ）
- tests/test_inspect_need2_cyc2640_a03.mjs（版ピンのみ）
- tests/test_inspect_move_ttl_cyc2637_a02.mjs（版ピンのみ）
- tests/test_pickup_actflicker_cyc2637_a03.mjs（版ピンのみ）
- tests/test_pickup_segloss_cyc2640_a04.mjs（版ピンのみ）
- tools/validate.py
- PATCH_v0.5.355_README.md（本書、新規）

既存main.jsの行間には改行を追加せず、新規ヘルパーは末尾に置いた。公式ツリーや外部ツールの内容は変更していない。

## 検証結果

初回validateは1841 OK / 15 FAIL、終了コード1。15件は旧版ピン14件とdeliver冒頭の配線ピン1件で、全て更新し個別合格を確認した。

| 最終検証 | 結果 | 終了コード |
| --- | --- | --- |
| `python3 tools/validate.py`（最終ツリーで全体再実行） | **1856 OK / 0 FAIL、全合格** | **0** |
| `python3 ~/workspace/lizebench/tools/check_pin_drift.py ~/workspace/work-v355/tree` | **567 checked / drift 0** | **0** |
| `tests/test_v0355_paths.mjs`（全体validate内の実行） | **10 passed / 0 failed** | **0** |

最終validateの開始前に製品・検証ソース25ファイルのSHA-256を保存し、完走後に全25ファイルの一致（変更0件）を確認した。結果追記は本READMEのみ。既存main.js関数の開始行も元位置を維持した。

検証記録は `.work355/validate-final.log`、`.work355/pin.log`、`.work355/test355.log`、`.work355/final-source-sha256.json`、`.work355/validation-summary.json`。初回不合格ログは `.work355/validate.log` に別保存した。検証記録ディレクトリは上記の製品・テスト・説明書26ファイルの変更一覧とは別の作業記録である。

**BDS 実走は未実施**。Node全体経路検査とBDS実走は別物として扱う。

## 残件

- **BDS 実走は未実施**。Nodeの経路検査は、元runのTIMEOUT解消・収量・実地形での速度の実証ではない。
- b18の整数化前の位置・身体到着状態はログから確定できない。追加した接近・所有解放キーを使い、納品完了か元の期限での理由終了を次回実走で確認する。
- 原木1029-a23の探索・採取効率と16個収集完了は未実証。無言停止と同一原因であるとは断定しない。
- 6/48など収量のある長い直進は現行仕様を維持。窓・閾値変更による対処はしていない。
- 地域への掘進は観測・安全・20秒期限に制約され、到着や収集成功を保証しない。到着できなければ別候補、最終的には理由付き救援待機へ渡す。
- a17 redstoneの地表探索反復は、今回の鉱石候補枯渇とは別の証跡であり、地表探索アルゴリズムや探索期限を変更していない。
- 液体経路の成功率、狩猟経路、50ケースでのclimb_budget=0は未再計測。製品コードの不変と既存テストで回帰を監視する。
