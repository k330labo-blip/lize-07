# LIZE-07 v0.5.352 — 351 実走の残件 (BDS 未確認)
基準は公式 v0.5.351。PLAN.md §1〜§4 と BRIEF_352.md に従ったソース修正。Node の世界・API・時計モックによる確認と、BDS の物理挙動の実証を区別する。新しい永続キーは追加していない。

## §1 頭が乾いても浮上・上陸が終わらない
- **原因 (コードで確定)**
  - 351 の floatAssist は `floor(y + 1.6)` が水でなくなると終了した。surface=63、足 y≈61.4〜61.6 では、頭の判定だけ先に乾き、沈降後に補助が再開する。累積 lifted は実高度の純増ではない。
  - 水退避分岐は通常ナビゲーションを迂回し、同じ目標セルへの指令を再発行しなかった。足が岸の高さへ達していない状態でも moving を返し続けられた。
- **修正**
  - 観測済みの水柱の出口を足の高さとして保持し、surface と bank を別段階にした。頭の乾燥では止めず、実際の足位置で水面への到達を判断する。
  - 各 +0.25 の補助前に、足から身体上端までの通過セルを検査する。固体・溶岩・未読なら上げない。水面または検証済みの隣接岸の足位置を超えて補助しない。
  - 水面から岸へ移る際は移動命令を再発行し、水平移動と jump を続ける。岸への水平テレポートは行わない。同じ退避の目標変更では実高度の追跡状態を作り直さない。
  - liquidEscapeEnd の到達条件と recoveryFooting は維持した。頭の乾燥等による途中の arrived で退避を解除せず、既存期限内で上陸を続ける。復帰には実位置・足場・身体の接地を要求し、安全な出口がなければ既存の recovery_stop → queueRecoveryTerminal → consumeRecoveryTerminal へ進む。
- **記録**
  - 既存 `liquid:float_assist` の start/end を維持。end は `why=surface|bank|blocked`、実高度 y、目標 target、補助累計 lifted を記録する。lifted を成功判定には使わない。
  - 新規 **`liquid:float_bank`**: 水面から岸への引き渡し。surface / bank の高さと実高度を記録する。
  - returnDetourCapped は変更していない。

## §2 鉄10: 採掘再開後の探索尽き・同じ竪穴への復帰
- **原因 (コードで確定)**
  - 351 のその場製作→gather 復帰は有効だった。追加の原因は、face の場所替え4回後にも窓を初期化して続行できたことと、stage の切替が別起点への実移動へ接続されていなかったこと。
  - 48破壊/3取得は従来の無収量判定 `gained===0` に該当しない。「3/48 を新しい低率として扱う」変更は行わない。
  - 9,000 / 15,000 / 20,000 tick の時計は元から存在する。少量取得による時計の更新と、失敗済み場所の履歴の寿命を分離する必要があった。
- **修正**
  - 失敗履歴は長期タスクの同じ gather leg が所有する。道具工程の差し込み、子missionの作り直し、窓や無収量時計の初期化では失わず、別注文・別legへは渡さない。
  - 4回の失敗後の最終評価窓では、必要数達成を先に確認する。不足なら既存の乾いた潜行起点選択・retryMineLeg へ渡し、失敗起点と失敗竪穴を候補から外す。竪穴の既存再利用半径も維持する。
  - stage1/2 も別起点選択へ接続した。selected は到着成功と区別し、実位置と乾いた足場で arrived を確定する。未到着・移動失敗は既存の移動期限・retry上限で再選択または理由つき終端へ進む。
  - 代替なしでは親長期タスクと子missionを終了し、work・excWalk・spiral・mineLeg・cave・tunnel・固定目標・移動状態を掃除する。少量取得による既存時計のリセットは維持する。必要数は簡略化された mineLeg ではなく元の gather leg を参照する。
- **記録**
  - 既存 `branchmine:face_yield` / `branchmine:leg_no_yield_switch` / `branchmine:leg_no_yield_stop` は維持。
  - 新規 **`branchmine:search_exhausted`**: `why=face_limit|no_alternate_shaft|relocate_failed`、have/need、stage、場所替え数。
  - 新規 **`branchmine:relocate_commit`**: 旧/新起点、stage、`state=selected|arrived|failed`。起点キーの座標順は x,z,y。switch の記録だけでは実移動成功を表さない。

## §3 pit73: 最後の原木を保持して探索へ進まない
- **原因 (コードで確定)**
  - have15/16 は gather の未完了であり、納品ゲートの問題ではない。
  - 主対象が原木でも、遮蔽葉のworkが保持され、接近時計は足場目標の変更で戻り得た。従来の主対象banは60秒後に失効し、tree / scan / survey から同じ幹が復活できた。
- **修正**
  - 破棄対象を `w.main || w`、workなしなら固定原木へ統一した。作業セルが葉でも、主幹の樹種+x,zを除外キーにする。
  - work / workChain / workHoldLeg / reach / woodApproach / 固定目標 / 木材へのtunnel / d2Anchor / tunnel_advance のexcWalk / 身体の旧移動目標を一緒に解除する。他の帰還歩行を木材失敗として処理しない。
  - 同じ gather step の除外は60秒banの失効、別yの候補、cache更新、足場目標の変更、道具工程の一時差し込みでは消えない。実在庫が増えた新しい探索局面、またはstep終了で寿命を終える。観測記録を削除するための集合ではない。
  - tree / scan / survey と固定目標検査へ除外を通す。既知の有効対象がなければ非発見として既存 searchDirective / 区画探索へ渡す。接近停滞は主幹単位で測り、実際の距離短縮と掘削進捗は従来どおり認める。
  - 探索尽きは既存の保留・親終了へ接続する。未知観測を新たに absent と即断しない。
- **納品ゲートは変更なし**
  - 必要数の所持実測→子mission終了→leg消費→deliver の順を維持する。15個を16個として扱わない。
  - owner・同一次元・DELIVER_RANGE=2.6・home宛の区別・実ID内訳の転送・受取満杯時の扱いを維持する。近い第三者へ渡さず、範囲内ならmeetingがあっても既存351の手渡しが成立する。
- **記録**
  - 既存 `work:wood_reselect` は維持。
  - 新規 **`work:wood_target_rejected`**: mainの幹キー、why、作業セル。接近・hold・固定対象・坑道失敗の合流点を表す。
  - 新規 **`mission:wood_search_resume`**: tree由来の既知有効候補数、除外数、`handoff=search`。

## §4 log-7777: 原木への坑道前進を繰り返す
- **原因 (コードで確定)**
  - tickTunnel は歩行を予約した時点で breadcrumb / steps / lastStepAt / mTargetSince を更新していた。未到着の再予約だけで進捗の時計を更新できた。
  - redirectClimb はworkがある場合だけ木材破棄へ渡し、work=null の固定原木への tunnel_advance 失敗では原木とtunnelが残った。
- **修正**
  - 予約中は進捗を保留し、身体歩行の arrived で一度だけ確定する。旧方式も実移動のセル一致を確認してから確定する。未成立のbreadcrumbは積まない。
  - 破壊成功・同じworkのleft減少による進捗打刻は維持する。
  - workなしの固定原木への tunnel_advance 失敗も§3の主幹破棄へ合流する。鉱石・tunnel_return・dig_up の失敗には木材除外を適用しない。finishRecoveryWalk と正常な復路は維持する。
- **351との因果関係**
  - **351差分はclimb本体を変更しておらず、351起因の回帰とは断定しない。今回は到達不能な原木対象の保持と、歩行予約を進捗とみなす点を修正した。** 跳躍予算を増やして解いたものではない。
- **記録**
  - 新規 **`move:tunnel_advance_landed`**: 実到着で確定したstepsと実位置。予約とは区別する。
  - §3の **`work:wood_target_rejected`** を `why=tunnel_advance_failed` として共用する。

## 変更しない上限・条件
- 跳躍5回、登攀60 tick、道具準備180秒、原木7,200 tick、鉄標準19,600 tick / マイクロ10,600 tick。
- ore stage 9,000 / 15,000 / 終端20,000 tick、face窓24/48、無収量 `gained===0`、face場所替え4回、既存retry最大6回。
- workBan 60秒、hold 30秒、接近停滞8秒、reach 15秒、固定対象45秒、坑道実進捗の15秒免除。
- 浮上停滞20 tick、有意上昇0.3、1回+0.25、既存呼出周期。既存の退避回数・期限と場所替え移動の20秒も維持。
- 納品の個数・距離・次元・届け先、ベンチの合格率・件数基準は緩和しない。シード・座標による製品コードの分岐は追加しない。
- VERSION と BP/RP の header/modules/相互依存/description の版のみ0.5.352に更新。`@minecraft/server="2.0.0"`、gametest `"1.0.0-beta"`、`LIZE_DEBUG_ALL=false` を維持。

## 検証
- `node tests/test_v0352_paths.mjs`: **228 passed, 0 failed**。
  - W: surface63 / surface56、floatとswim、頭が乾いた後の沈降、段差岸、移動命令の再発行、実接地から同じタスクへ復帰。固体・未読・溶岩・安全な岸なしは偽成功しない。
  - I: 実長期タスクの石ツルハシ製作→gather復帰→24/0を4窓→48/3、代替起点への実移動と残りの実破壊→10個納品、または理由つき親子終端。19,600まで閉じたままであることを確認。
  - I: 9,000 / 15,000の前後、terminalOnly、20,000、取得時の時計更新、竪穴再選出除外、場所替え失敗、ダイヤ5/9の保留・道具工程差し込みによる履歴保持。stage1終端後は10,600まで無言activeに戻らない。
  - P/L: 実tickLongTask→tickMission→advance→applyDirective→tickWorkまたはtickTunnel→身体応答→再判断を接続。主幹破棄、60秒後の全候補入口、探索移動、別原木の取得と納品、探索尽きの保留・親終了を確認。7,200まで閉じたままであることも確認。
  - D (§3b): gather完了→deliver→実bodyのno_path連続5回→unreachable→既存階段掘り・身体の着地→DELIVER_RANGE内で実ID内訳を手渡す。支援失敗は300,000 msちょうどではactive、超過で既存の理由つきtimeout。通常帰還では支援0。開始不可もMINE_RETRY_MAXで打ち切り、旧目標・別次元の失敗を無視する。
  - L: 予約・walkingは進捗ゼロ、arrivedだけ一回確定。正常斜面と帰還/掘り上がりの境界を確認。
  - 狩猟1029/3141の完遂相当: 実攻撃命令→死亡記録→観測ドロップの実回収→主人の実在庫増加→完了。回収失敗0。1234は理由つき回収中止。従来cleanな水・正常斜面・狩猟のfixtureではclimb_budget=0。
  - 351の対象関数スナップショットを同じテスト内に保持し、浮上のstart/end反復、4窓後の続行、stage後の旧shaft保持、TTL後の主幹復活、未到着の坑道進捗を比較再現する。
- 既存経路テスト: **v0346 5/5、v0347 8/8、v0348 6/6、v0349 7/7、v0350 4/4、v0351 21/21** (合計51/51)。v0350の出力ラベルは既存のままv0.5.351だが、実行ファイルはtest_v0350_paths.mjs。
- v0345 3/3と、木材選出・ban・作業hold・坑道帰還・身体名・scan・作業効率等の関連契約17ファイルも全通過。**Node計25ファイル、失敗0**。
- main.js/body_sim.js の `node --check`、validate.py の構文解析、manifestの版/API依存の個別検査も通過。変更した式に対応する契約ピンを更新し、d2Anchorの掃除箇所ピンは元の9件+今回の正当な3件=12件へ更新。
- tools/validate.pyには352を351の隣へ追加し、351登録も維持した。**依頼どおりfull validate.pyは実行していない。**
- **BDS再走は未実施**。Nodeのfixtureは実ワールド生成・衝突・重力・接地の実機検証の代わりではない。a03/a05/a14、鉄標準/マイクロ、ダイヤ2718、pit73、log7777、狩猟指定ガードのBDS確認は未解決の検証事項として残る。

### fix-up round (2026-12-04)
- full validate の既存 FAIL 20件は19ファイルに対応 (`test_digdown_loop.mjs` は2重登録)。下表の全ファイルを `node tests/<file>` で個別実行し、すべて exit 0。今回 full validate.py は実行していない。
- 指定された14件の cyc テストは現在版の基線 assertion とその表示だけを 0.5.351 → 0.5.352 に再ピン。`test_v0350_paths.mjs` / `test_v0351_paths.mjs` の歴史的な対象版は変更していない。
- digdown E2E・entity LOS・BODY-FULL の抽出関数へ、実物の `isTrunkType` と `abandonWoodWork` を注入。共通の `tests/helpers/wood_work.mjs` が main.js から wood rejection・cell key・inventory 読取りの実関数と LOG_BLOCK_IDS を抽出し、実物の trunk/work ban・樹種計数モジュールを接続する。世界/API/ログの境界以外で振る舞いをスタブ化しない。BODY-FULL (`test_fix_v0520.mjs`) には版ピンがなく、失敗原因は `targetLockCheck` の同種の参照不足だった。
- D2 resync は実物の `cellOfLiquidEscape` / `liquidEscapeKey` / `commitTunnelArrival` を抽出して注入。テレポート後の実到着による steps / 帰路の確定を実コードで実行する。
- **B5 は3件へ更新**。対象は (1) `tickLongTask` の新しい leg 開始、(2) 同関数の保留 mission の現 leg 再開、(3) `relocateOreSearch` の同一 gather leg の場所替え再開。第3点は canonical な同じ leg を使って欠けた mineLeg を再構成し、`retryMineLeg` に渡す正当な再開点で、sustain の合成点ではない。既存の開始/保留再開に戻すと mission/leg の駆動を変えるため、製品コードは変更しない。同じ件数をピンしていた resteer A4 も、tickLongTask の2件を維持し、relocateOreSearch の1件と全文計3件を別々に厳密照合する形に更新した。

| 個別実行ファイル (`tests/`) | 結果 (全て exit 0) |
| --- | --- |
| test_d2_resync_path_cyc2390.mjs | 13/13 |
| test_entity_fixed_los_stall_cyc2510.mjs | 30/30 |
| test_survey_wantat_progress_cyc2367.mjs | 15/15 |
| test_rest_noexit_cyc2580.mjs | 13/13 |
| test_r06_wholepath_cyc2579.mjs | 25/25 |
| test_reach_a03_03_cyc2604.mjs | 20/20 |
| test_phase2_h1_baseline_cyc2621_a02.mjs | 20/20 |
| test_goap_2c_audit_cyc2631_a01.mjs | 20/20 |
| test_pickup_ban_clock_cyc2633_a03.mjs | 20/20 |
| test_resteer_samekey_carry_cyc2634_a02.mjs | 18/18 |
| test_inspect_move_ttl_cyc2637_a02.mjs | 18/18 |
| test_pickup_actflicker_cyc2637_a03.mjs | 33/33 |
| test_sustain_suspend_exit_cyc2640_a02.mjs | 27/27 |
| test_inspect_need2_cyc2640_a03.mjs | 27/27 |
| test_pickup_segloss_cyc2640_a04.mjs | 18/18 |
| test_reach_audit_cyc2639.mjs | 34/34 |
| test_sustain_descent_audit_cyc2636_a01.mjs | 17/17 |
| test_digdown_loop.mjs | 12/12 (FAIL 登録2件を解消) |
| test_fix_v0520.mjs (BODY-FULL A1–A10) | 42/42 |
| test_v0352_paths.mjs | 204/204 |
| test_v0351_paths.mjs | 21/21 |

今回の変更ファイルは上表の既存契約18ファイル (`test_digdown_loop.mjs`・`test_v0352_paths.mjs`・`test_v0351_paths.mjs` は実行のみ)、`brain_parts/solutions/cycle0220-a01/harness_e2e.mjs`、新規 `tests/helpers/wood_work.mjs`、本 README の計21ファイル。製品コードの変更はない。

## 変更ファイル
- `BP/scripts/main.js`
- `BP/scripts/body_sim.js`
- `BP/scripts/config.js`
- `BP/manifest.json`
- `RP/manifest.json`
- `tests/test_v0352_paths.mjs` (新規)
- `tests/test_v0351_paths.mjs`
- `tests/test_v0347_paths.mjs`
- `tests/test_v0345_paths.mjs`
- `tests/test_fix_v0522.mjs`
- `tests/test_log_scan_ban_cyc2456.mjs`
- `tests/test_logscan_residue_cyc2462.mjs`
- `tests/test_tree_cand_draft_cyc2624_a01.mjs`
- `tools/validate.py`
- `PATCH_v0.5.352_README.md` (本書、新規)

## §3b 納品段の帰還先 unreachable と帰還支援 (追加修正)
- **原因・b17 の証跡**
  - s351-b の b17 (原木16、seed7777) はtick4,600でgather完了、tick4,800でdeliverへ進み、oak_log×4 + spruce_log×13を所持していた。tick7,200でもbot(-6,91,-13)、主人(0,95,0)、移動先(0.5,95,-1.5)のままだった。
  - `simmove:no_path` の反復後、`simmove:unreachable` が「after 5 x no_path」と宣言しても、deliverのfollowには帰還支援への接続がなかった。300秒の既存納品期限がケース上限より後なので、無言のactiveに見える形になった。
- **修正**
  - ownerの待ち合わせ/帰還先、またはhomeのreturn pointに対する、同一goalKeyの `blocked/unreachable` を検出して `startDigUp` へ向け先を渡す。古い移動先や別次元の主人への失敗では開始しない。
  - `beginClimbDetour` の既存入口は `exit_hold` に変更して早期の `climb_unreachable` 終端を予約するため、納品期限を最終出口にする用途にはそのまま使えない。最小の配線として `startDigUp(..., "deliver_return")` →既存 `tickDigUp` / `digUpStep` / 身体のexcavation walkを再利用する。階段歩行が失敗した場合も既存のpillar coreへ渡し、納品用支援をexit_holdへ変換しない。新しいmoverは作っていない。
  - 支援の開始試行は長期タスク上の `deliverReturnAssists` に保持し、開始不可も含め既存 `MINE_RETRY_MAX=6` で制限する。既存の掘り上がり期限240,000 ms・fails>40、登攀・跳躍・pillarの制限を変更しない。支援中もdeliverの判定を継続し、手渡し/終了時に納品用のdigUp・歩行を解除する。
- **新規ログキーは1つ**
  - **`longtask:deliver_return_assist`**: `why=unreachable`、`goal` (帰還先セル)、`try`、`started`。既存の `move:dig_up_*` / `move:climb_landed` 等は再利用する。
- **定数・納品契約は不変**
  - `LT_DELIVER_TIMEOUT_MS=300000`、`deliverSince`の起点、既存 `longtask:deliver_timeout` と「お届け先へ辿り着けませんでした」の文言は変更しない。支援が不成立でも、この理由つき期限終了を最終出口とする。
  - `DELIVER_RANGE=2.6`、個数実測、次元/owner/homeの納品ゲート、範囲内の即時手渡しを変更しない。
- **追加修正の検証**
  - `node tests/test_v0352_paths.mjs`: **228 passed, 0 failed** (従来204を維持、D1/D2/D3と境界・上限の24判定を追加)。`node tests/test_v0351_paths.mjs`: **21 passed, 0 failed**。
  - `node --check BP/scripts/main.js` 通過。`python3 ~/workspace/lizebench/tools/check_pin_drift.py ./tree`: **pins checked: 567, drift: 0**。既存行番号を維持し、今回の変更で不一致となる契約ピンはなかった。
  - 今回の変更ファイルは `BP/scripts/main.js`、`tests/test_v0352_paths.mjs`、本READMEの3ファイル。**full validate.pyは実行していない**。BDSでのb17再走・物理挙動の実証は未実施。
