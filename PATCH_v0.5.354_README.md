# LIZE-07 v0.5.354 パッチ

対象: v0.5.353。`../PLAN.md`（BRIEF_354.mdへの回答）に従い、液体回復の更新所有、実到着と接地、水路の帰路、理由終端の受け手を修正する。

## §1 liquid_no_dest の更新循環

- **原因**: `tickLiquidEscape` の3311行が `liquid_no_dest` の間trueを返し続け、6298行の通常坑道ゲートは `liquidRecovery` があるため通らない。両方を保持すると `tickDigUp` の更新と30秒期限・fails判定が呼ばれなかった。
- **変更**: 回復が所有する `tickLiquidDig` から既存 `tickDigUp` を更新する。安全な支持面と身体接地でresume、30秒期限・失敗・初期60秒期限では同じrecoveryを既存waterExitへ渡す。掘上げの時計とdugフラグを新設し直さない。任務identityが変われば古い所有を解除する。
- 古い岸目標・float状態を掘上げ開始時に解除する。進行中のexcWalkは同じ所有者のまま歩かせ、歩行中に次の掘削段を再発行しない。実際の掘削・積上げ・移動は既存のdigUpStep / pillarUpStep / excavationMoveTo / moveStepTeleportを使う。
- **契約**: 6298行の通常坑道ゲートはそのまま。初期6試行/60秒、液体掘上げ30秒、fails>40、waterExit16秒/4試行を維持する。

## §2 中継到着と安全接地

- **原因**: 水面・水中中継点への到着と乾いた最終足場を混同し、route keyの変更を実到着として記録していた。未到達の点も次の貪欲選択へ置き換えられた。
- **変更**: 選択した中継点はescapeが保持し、同一floorセルかつ距離1未満の実到着、閉塞、現行移動の失敗まで切り替えない。key変更だけのarrived記録を削除する。支持面と身体のisOnGroundの両方がある場合だけ回復を完了する。
- floatRiseはescape identityで扱う。既存のsurface到達ラッチ、surface_handoff、bank_route、補助後redriveを維持する。中継点へ高さ補助で達した瞬間も遷移を確認し、0.2沈降による未到達扱いの反復を防ぐ。
- 観測できた局所経路の次元・セル・時刻・出典を揮発記録に残す。水セルは実canObserve、空いた身体空間は同じ観測モジュールの距離/FOV/LOS、乾いた足場は支持面の露出・観測を確認する。記憶から使う場合にも実際の身体空間・支持面・溶岩を再検査する。
- 岸候補が無い場合の再走査は既存SCAN_TTL_MSと8ブロック規約で使い回し、観測更新時にも再評価する。中継切替で試行数や期限を戻さない。

## §3 持上げと水路の足跡

- **原因**: zoneBaseYの「最初の非水」を空気とみなし、天井・unknownを水面にできた。最初の候補のlift却下で選択全体を終えていた。乾いたtunnelPathには水路の帰路が無かった。
- **変更**: 持上げは足・頭と上方の通過空間、現在の観測条件を検査し、ceiling / unknown / rejected / no_observed_surfaceを区別する。有限の候補順序は保ち、lift却下後も同じ選択内で残る候補を試す。呼吸点・水中中継点は役割を保持し、一律に水面へ持ち上げない。
- 実際に通り、観測条件も満たした足・頭セルだけをwaterRouteへ記録する。次元・leg所有、同セル重複・ループ切詰め、400点の保持上限を設ける。乾いたtunnelPathには混ぜない。通常の乾いた移動は最後の安全点だけを保持し、水路の全セルログにはしない。
- 過去の呼吸点/安全点につながる記録があるときだけ、通行済み水路の隣接点を逆順に候補にする。水面の無い水路でも既存の身体移動を駆動し、実到着後に次点へ進む。乾いた接地を得た瞬間には再跳躍せずresumeへ渡す。足跡が無い通路や隠れた出口は検索しない。

## §4 理由終端の受け手と通知

- **原因**: 親子任務の中止後に液体回復のbusy所有も失い、安全移動・救援待ちの受け手が残らなかった。
- **変更**: 終端前の任務identity、最後の観測済み経路、元の期限を保存する。失敗時は既存abortLongTask / cancelMissionによる親子・後続予約の掃除を維持し、残存期限内の観測済み安全点への移動、または明示的rescue_waitへ渡す。期限を消費した回復を再作成しない。
- 救援待ちが通常tickを消費し、自発作業から旧任務・掘削を再開しない。新しい任務は古い待機を解除できる。旧任務の終端を置換後の任務へ適用しない。resumeでは中止通知をしない。
- この液体終端経路に限り、stopOreSearchと同じ `owner || getPlayer(dp(bot,"cb_owner",""))` の解決を行う。実owner.sendMessageの成功後だけsentにし、送信不可はpendingとして保持する。重複終端はsuppressedとし、一度だけ理由と現在地の救援依頼を届ける。say全体と採掘枯渇終端は変更していない。
- 追補でreturn_unreachableも同じ受渡しへ接続した。climb_unreachableの既存通知経路は維持する。水から必ず脱出できることや、救援が必ず来ることは保証しない。

## §5 a12型の再進入

- 同じleg内で、現行の通常移動が実際に失敗した進入元→目標の組だけを保持する。単なる落水やescape_capで地域全体をbanしない。
- 同じ進入を再利用する探索指示は、観測済みの別接近点を既存pickExploreRegion / applyDirectiveへ渡す。別進入元・別接近点・別legは許す。原木15個を16個として納品しない。
- **証拠の前提**: 353aのa12には初回上陸resumeがある。a14は探索開始後の更新循環である。a04は終端時の実工程が原木準備であり、末尾のltLeg=diamondだけでダイヤ採掘失敗としない。歴史ログの原行数・末尾通算・selected/arrivedはPLANの分析を採用し、このランでBDS実測を更新したとは扱わない。

## 新規記録キー

| キー | 内容 |
| --- | --- |
| liquid:dig_handoff | started / working / resumed / failed / expired、age、why。workingは開始時のみ。 |
| liquid:arrival_state | phase、sameCell、near、footing、grounded、transit / grounded / unconfirmed。 |
| liquid:route_rejected | phase、閉塞/移動失敗理由、source。 |
| liquid:route_memory | recorded / selected / arrived / invalidated、source、kind。 |
| liquid:dest_rejected | role、ceiling / unknown / rejected / no_observed_surface、次候補。 |
| liquid:terminal_handoff | safety / rescue_wait、reason、routeSource。 |
| mission:recovery_notice | reason、ownerResolved、sent / pending / suppressed。 |
| liquid:reentry_route | 実失敗した進入のrejected、別接近点へのalternate。 |

既存bank_routeのarrivedを実到着に限定し、recovery_dest_liftedには却下理由を付ける。記録は遷移・新規の通行記録時に行い、同一状態を毎tick出さない。新規DPは追加しない。

## 全体経路テストと契約ピン

- `tests/test_v0354_paths.mjs` を追加し、`tools/validate.py` に登録した。製品関数は関数名と括弧対応で抽出し、実body manager・実observabilityと世界/API/時計のfixtureを組み合わせる。失敗時exit1、成功件数と失敗件数を出力する。
- P14は旧353のtickLiquidEscape境界を凍結して同じfixtureで比較する。通常坑道ゲートも実ソースから実行する。旧版では65秒後もdigUpの更新0・時計不変、新版では実掘上げ更新→期限/失敗→waterExit→通知・終端→次tickへ進む。
- 支持面なし/接地なし、実到着と高さ違い、天井・未読込・持上げ先拒否・全水、lift却下後の代替、実観測のFOV/LOS、正当な記憶、曲がった水路、水面なしの身体駆動、任務交替、所有者不在と再送、重複通知、終端後の受け手を検査する。
- 対照は掘上げでの実資材消費・接地、同じ任務での実採取→混合原木16個→所有者への在庫移転まで確認する。P12は原木15個→初回復帰→通常区画移動→実移動失敗を伴う再落水→理由終端と、別接近点の通常指示への引渡しを確認する。
- 既存の行の間には改行を加えず、新規ヘルパーをmain.js末尾へ追加した。3311・6298・9383・10914・11046・11330・11860・12037・12121の既存位置を維持する。
- `test_v0351_paths` のlift fixtureに実空間読取りを追加し、配線ピンをselectRecoveryDestへ更新した。`test_v0341_player_moves` / `test_v0343_fixes` にrecoveryFooting抽出と測定済み接地fixtureを追加した。`test_v0353_paths` の中継fixtureにholdLiquidTransitを追加し、352/353の版ピンを354へ更新した。正常系の期待を失敗へ変更していない。

## 版・維持した契約

config.jsのVERSION、BP/RP manifestのheader/modules/相互依存/descriptionを0.5.354へ揃えた。`@minecraft/server` / server-uiは2.0.0、gametestは1.0.0-beta、最小エンジンは[1,21,90]、LIZE_DEBUG_ALL=falseを維持する。

跳躍5回、登攀60tick、道具準備180秒、原木7200tick、ore9000/15000/20000tick、face24/48、場所替え4、retry6、浮上20tick停滞・0.3上昇判定・+0.25補助、全ての既存回復上限・閾値を変更していない。ケース上限・シード・固定座標による製品分岐や新たな直接teleportは追加していない。353のbranchmine:exhausted_terminal、理由発話、候補集合・alias・探索結果ラッチを維持する。

## 第1ランの検証結果（追補前）

Node v24.22.1で関連61スクリプトを実行し、53スクリプトが終了0、8スクリプトが終了1だった。終了1の8件は、別の/tmpツリーでmain.js/body_sim.jsを変更前353へ戻して再実行し、全件が同じ理由で失敗することを確認した。今回の変更で新たに失敗したスクリプトはない。

| 指定テスト | 結果 |
| --- | --- |
| node tests/test_v0354_paths.mjs | 25 passed, 0 failed |
| node tests/test_v0353_paths.mjs | 338 passed, 0 failed |
| node tests/test_v0352_paths.mjs | 230 passed, 0 failed |
| node tests/test_v0351_paths.mjs | 21 passed, 0 failed |

main.js / body_sim.js / 新規テストのnode --checkと、validate.pyのPython構文解析も成功した。指定どおりvalidate.py本体は実行していない。

**関連スクリプトの全実行結果**（新規テストを含む）:

| ファイル（tests/） | 終了コード | 判定 |
| --- | --- | --- |
| test_amount_f1_toolarge.mjs | 0 | 成功 |
| test_basics01_groundy.mjs | 0 | 成功 |
| test_body_name.mjs | 0 | 成功 |
| test_build_gather_noexit.mjs | 0 | 成功 |
| test_catchup_f1.mjs | 0 | 成功 |
| test_catchup_f1_stage2.mjs | 0 | 成功 |
| test_cond_return_cyc2584.mjs | 0 | 成功 |
| test_cyc2607_a03_return_latch_starve.mjs | 0 | 成功 |
| test_detour_toreturn.mjs | 0 | 成功 |
| test_dig_gate.mjs | 0 | 成功 |
| test_dig_gate_cc5a.mjs | 0 | 成功 |
| test_dig_gate_failclosed.mjs | 0 | 成功 |
| test_dig_gate_shaft.mjs | 0 | 成功 |
| test_digat_unknown.mjs | 0 | 成功 |
| test_digdown_contract.mjs | 0 | 成功 |
| test_digdown_loop.mjs | 0 | 成功 |
| test_entity_f1_b2_cyc2525.mjs | 0 | 成功 |
| test_f1_breakat_draft_cyc2625_a01.mjs | 0 | 成功 |
| test_f1_breakat_options_cyc2624_a02.mjs | 1 | 変更前353でも同じ失敗 |
| test_f1_c3_w1w2_draft_cyc2523.mjs | 1 | 変更前353でも同じ失敗 |
| test_f1_c3_wip_cyc2522.mjs | 1 | 変更前353でも同じ失敗 |
| test_f1_reset_cyc2570.mjs | 0 | 成功 |
| test_fix_v0528.mjs | 0 | 成功 |
| test_fix_v0529.mjs | 0 | 成功 |
| test_follow_noexit_cyc2502.mjs | 0 | 成功 |
| test_lt_deliver_noexit.mjs | 0 | 成功 |
| test_noexit_wiring.mjs | 0 | 成功 |
| test_ownerreturn_math.mjs | 0 | 成功 |
| test_p6_2c_return_cyc2605.mjs | 0 | 成功 |
| test_p6_stage2_returnpath_cyc2599.mjs | 1 | 変更前353でも同じ失敗 |
| test_polish_cyc2599_tridentreturn.mjs | 1 | 変更前353でも同じ失敗 |
| test_queue_digdown.mjs | 0 | 成功 |
| test_region_total_exit.mjs | 0 | 成功 |
| test_region_total_progress.mjs | 0 | 成功 |
| test_resteer_f1_wiring.mjs | 0 | 成功 |
| test_return_noexit_cyc2527.mjs | 0 | 成功 |
| test_spiral_return_0d2.mjs | 0 | 成功 |
| test_sustain_2e_return_cyc2645.mjs | 1 | 変更前353でも同じ失敗 |
| test_tunnel_return_step.mjs | 0 | 成功 |
| test_underground_snow.mjs | 0 | 成功 |
| test_v0338_liquid.mjs | 0 | 成功 |
| test_v0340_liquid_footing.mjs | 0 | 成功 |
| test_v0341_player_moves.mjs | 0 | 成功 |
| test_v0343_fixes.mjs | 0 | 成功 |
| test_v0344_fixes.mjs | 0 | 成功 |
| test_v0345_paths.mjs | 0 | 成功 |
| test_v0346_paths.mjs | 0 | 成功 |
| test_v0347_paths.mjs | 0 | 成功 |
| test_v0348_paths.mjs | 0 | 成功 |
| test_v0349_paths.mjs | 0 | 成功 |
| test_v0350_paths.mjs | 0 | 成功 |
| test_v0351_paths.mjs | 0 | 成功 |
| test_v0352_paths.mjs | 0 | 成功 |
| test_v0353_paths.mjs | 0 | 成功 |
| test_v0354_paths.mjs | 0 | 成功 |
| test_water_freeze_0k.mjs | 0 | 成功 |
| test_water_inflow_cyc2531_a01.mjs | 1 | 変更前353でも同じ失敗 |
| test_water_inflow_draft_cyc2514.mjs | 0 | 成功 |
| test_water_stamp_cyc2542.mjs | 0 | 成功 |
| test_water_wholepath_cyc2541.mjs | 1 | 変更前353でも同じ失敗 |
| test_withdraw_region_noexit.mjs | 0 | 成功 |

**既存失敗8件の内容**:

- test_f1_breakat_options_cyc2624_a02: tickWorkのlastBreak文脈フィールドに関する旧診断期待が不成立。
- test_f1_c3_w1w2_draft_cyc2523 / test_f1_c3_wip_cyc2522: 旧抽出fixtureのisTrunkType依存が未定義。
- test_p6_stage2_returnpath_cyc2599: inspect/suppress/2c候補の旧診断期待5項目が不成立。
- test_polish_cyc2599_tridentreturn: BP/scripts/tridentreturn_math.jsが元ツリーから存在せずimport失敗。
- test_sustain_2e_return_cyc2645: 未統合sustainReturnへの旧診断期待が不成立、sustainGeom.anchor参照で例外。
- test_water_inflow_cyc2531_a01: 旧行番号2718（現行3442）、旧isLiquid件数、旧流入未配線期待など5項目が不成立。
- test_water_wholepath_cyc2541: 旧「固まること」を固定した未統合診断のアンカー期待1項目が不成立。

これらの期待を合格へ変更する修正はしていない。指定された水・掘上げ・region・F1・retry・shaft・接地・帰還の現行回帰と、346〜354の全体経路テストは上表のとおり成功した。

## 未確認事項・実機で確認すること

- BDS再走はこのランでは未実施。353aの発火通算、物理的衝突、TPS、各seedの完遂率を354の結果として報告しない。
- 原木7777のPASS×2、狩猟5647/1029/3141の討伐→回収→納品、pit73の16個納品または理由中止、a02/a04型の実owner発話を同じ既存ケース上限で再確認する必要がある。Nodeで確認した在庫移転とBDSでの実完遂は区別する。
- climb_budgetの353公式値は40件全て0。第1ランのa04=1件という記述は公式値へ訂正する。実理由と身体測定を比較し、発火数だけで改善を判断しない。
- 救援待ちに入った身体が水中に残る可能性はある。これは脱出成功ではなく、親子の理由中止・通知状態と明示的な受け手を持つ結末である。経路未確認を出口不存在とは断定しない。
- 7200tick内の原木16個や任意地形での上陸は保証しない。ケース側が中止後もcapまで待つ成績と、製品の物理的結果を別記する。
- validate.py全体と3ベンチ基準（99.7% / 129件 / 27.4%）は未実行。閾値は維持しており、全体検証は利用者側の実行結果で確認する。

## s353-b 追補の取り込み（第2ラン）

`../BRIEF_354B.md` と `../PLAN.md` を全文読了し、`../evidence/logs/ev/353b/` の全20本のserver.logを照合した。以下の行番号は各server.logの物理行番号。キーの回数は **`[LIZE DEBUG] v0.5.353 KEY failed (n): ...` の原行だけ**を集計し、bench_progress.failTailの再掲を除外した。この表のキーでは原行数と最終(n)も一致した。bench_progressは`diag.lt.cur.item`による工程判定、bench_sayは所有者への発話確認に限って使う。probe PASS、ownerLogsDelta=0、上陸段階のログだけを完遂・無言・安全接地の代用にしない。

### 353の公式値（40件）

- 原木16: 1/5種。7777のみ2/2、標準は2/4（50%）。
- pit73: 2/5完遂。鉄フル最良14。
- climb_budget: **40件全て0**。PLAN第1ランのa04=1件という指摘は、公式台帳の確定値へ訂正する。

### 項目1: a04型は主対象から外す

20本の`liquid:recovery_result`原行で`no_observed_route`は合計2行だけ。b11-ex_diaset-7163:4542は`dest=22,63,11 at=21,63,11`（隣接セル）、b18-ex_iron_micro-1618:682は`dest=12,53,4 at=12,53,4`（同一セル）。各runで単発1回、反復は0件。**bでは再現しない形（希な形か地形依存の可能性）**と記録する。第1ランの到着/接地分離はコード上の不整合対策として維持するが、354の主対象とはしない。

### 項目2: 水の終わりと帰還の受け手

| run | 原行の確認 | 切り分け・対処 |
| --- | --- | --- |
| b02-ex_log16_tr-1618 | swim_through 8、recovery_dest_lifted 2。dig_up_skip 53の内訳は`liquid_no_dest no_block_not_underground` 1行（142）、`surface_exit no_block_not_underground` 52行（末尾913）。wood_search_terminalは922のsurface_exit_unreachableと1009のsearch_stuck。suspend_no_progress_exhausted 2行（949/1018）。 | 後半は探索側の理由終端が成立。943に地表到達不能の保留発話、1021に「長期タスクを中断しました。原木を探しても収集が進みませんでした」。初期には水中止（184）もあるが、後半の停滞の主因を水とはしない。skipはstartDigUpの開始拒否で、digUp/liquidRecoveryを保持するa14の更新循環ではない。新規修正なし。 |
| b03-ex_log16_tr-5647 | swim_up_none 2（142/163、台帳の3ではない）、zone_none 1（145）、escape_exhausted 1（157）、recovery_terminal 1（199）。196に水中止の発話。 | zone_noneは`why=few near=1 all=1`。既存の候補不成立→掘上げ開始拒否→waterExitの有限試行→理由終端は接続済み。地形・観測候補不足の形であり、未観測の出口不存在は証明しない。lift却下後の代替評価は第1ランのselectRecoveryDestが対処済み。 |
| b18-ex_iron_micro-1618 | float_drive 180、tunnel_back_none 57、float_assist 54、surface_handoff 4、bank_route 4、recovery_result 5。zone_none/swim_up_none/escape_exhaustedは各3。terminalは706/832/1945、発話は703/829/1942。 | 各中止は理由つき。最後の水回復は原木準備`group:logs need=2`（1693のdiag.lt.cur）、鉄採掘の完遂ではない。複数の任務の回復を同じ親の再試行と数えない。候補不足・身体停滞と、再走査・入力再発行を分離する。 |
| b11-ex_diaset-7163 | surface_handoff 17、bank_route 22、float_assist 70、float_drive 98、simmove:no_path 15。4572に`reason=no_safe_exit task=true mission=true`、4612にreturn_detour、4621にreturn_unreachable alternate_failed、4627に`reason=return_unreachable task=false mission=false`。 | **製品欠陥**: 上陸段階を多数進んでも接地resumeを保証しない。この水中止時の実工程は原木`log need=8`（4557のdiag.lt.cur）で、ダイヤ工程ではない。水中止後の通常帰還が失敗し、親なしの終端通知後にも帰還目標が残る。帰還・納品の切断点はbank候補生成ではなく、consumeRecoveryTerminalのreturn_unreachable専用通知分岐に受け手が無いこと。以下の限定修正を実施。 |

b18のfloat_drive内訳はsurface（目標セルあり）149、bank_search 28、目標セル未設定の`:surface` 3。多いことだけで毎tickの無条件再発行とは判定しない。実body managerでは同じescape・goal・stageなら再発行しない。第1ランのbank_searchキャッシュは走査を抑えるもので、高さ補助teleport後の入力消失を戻す`redrive`とは別である。閉塞/固定水面では連続30更新でもdrive 1回、成功した高さ補助では各補助後にdriveを戻すテストを追加した。補助後の再入力を間引く変更はしない。観測した乾いた行き先・水面候補から既存16秒/4試行の理由終端へ進む接続を維持する。

**実装差分**はmain.jsの既存2行のみ。

- `consumeRecoveryTerminal`（11351）: `return_unreachable`も第1ランのbeginRecoveryHandoffへ渡す。所有者解決・送信成功判定・pending再送・救援待ちを共有し、通知して通常帰還へ戻る受け手不在を解消する。climb_unreachableは今回の変更に含めない。
- `beginRecoveryHandoff`（12224）: 終端した`waterExitOutcome`と`returnDetourMoving`を清掃する。第1ランのno_safe_exit受渡しだけでもb11の二段目を抑えるが、残存した帰還結果も明示的に消す。元の期限、観測済み安全点、理由は終端結果から保持し、期限は戻さない。帰還終端が直接来た場合も同じ受け手を残す。

親あり/親なしのdetour失敗を、液体判定→帰還リダイレクト→終端消費→次の通常tickの順で実行した。追補前の関数境界では通知後にhandoffが無く、新版ではrescue_waitが残り、旧帰還・掘削・自発採取を再発しない。所有者不在のpending→再送一回、新任務への旧終端不適用も検査した。

### 項目3: 無言判定・探索停止位置の訂正

| run | 原行と工程の照合 | 判定 |
| --- | --- | --- |
| b07-ex_iron10-7777 | 682に「鉄インゴットが揃いました。お届けします」。deliver_return_assist 6、1324にdeliver_timeout、1327に「長期タスク、ここまでです。鉄インゴットは揃えたのですが、お届け先へ辿り着けませんでした」。末尾mission=null。 | **設計どおりの納品失敗終端**。探索枯渇ではなく収集後の納品失敗なので、completeLongTask(false)の独自経路でよい。exhausted_terminalへ統合しない。「収量9で無言」は発話の有無と一致しない。実納品期限→発話→親子終了をテストし、新規修正なし。 |
| b10-ex_redstone16-7163 | search_stuckは1273の1行だが対象は`minecraft:raw_iron -3,28,15`。1288のdiag.lt.curもraw_iron need=3（準備leg11）。レッドストーンの付替えは2993のbranchmine:relocate #1、2996に発話。3011の最終legはredstone need=16/depth=-54、実位置y=-28、unknownObs=365、regionTotalObs=null。末尾はy=-29。 | **最終legでsearch_stuck→suspendが切れた証拠はない**。準備legのsearch_stuckは潜行へ譲ったもの。木専用ラッチは鉱石には作らず、353 §3bのラッチ優先保留とは別経路。最終legではdeepslateを掘り、shaft再利用後も降下が続く。depth=-54は目的深度で、実到達深度ではない。probe窓での未完遂であり、無言終端の製品欠陥とは断定しない。閾値を変えず、新規修正なし。 |
| b00-ex_log16_tr-1029 | wood_search_moveは4ではなく13原行（152〜836）。複数の探索区画を供給後、surface_exitへ上書き。917にsurface_exit開始、926にclimb_detour next=pillar、932/938に柱の着地y62→63→64。末尾977では原木8/16、regionTotalObs=46、stallObs=0、mSinceAgeMs=81438。 | **探索供給自体は始まっている**。停止位置は幹破棄直後ではなく地表復帰の掘上げ/積上げ所有中。観測の停止はこのゲートと整合する。既存tickDigUpの240秒期限より短い窓で、液体掘上げ更新循環とは異なる。実支持面/頭上/身体状態の全情報もなく、製品欠陥と確定しない。期限の実評価をテストで確認し、改修なし。 |
| b01-ex_log16_tr-2718 | wood_search_moveは12原行（169〜1024）。6800tickは原木10、7000tickは11、7200tickは12。982では採取中、1000に木の接近失敗による破棄、1003にwood_search_resume、1021/1024に新しい区画0,-2のselected/moving。1030でregionTotalObs=1、unknownObs=1、mSinceAgeMs=3223。 | **初期観測凍結ではない**。所持進捗で探索カウンタが戻り、新たな探索が始まった直後に窓が終わっている。原木12を16として納品しない。観測済みの追加幹を供給した対照で12→16→実在庫移転を確認し、新規修正なし。 |

b10の確認用ケースは、実searchStuckが鉄準備工程で発火した後、次のredstone工程に木の終端ラッチも旧探索時計も流れないことを確認する。物理的に目的深度へ到達したとの主張や、BDSの未完遂をNodeで再現したとの主張はしない。

### 項目4と範囲外の記録

b16-ex_hunt_open-7777はhunt:return_retry 2原行（262/316）。256/310に「指示を保留しました。帰還できませんでした。……指示自体は残してあります」。討伐工程はdoneだが帰還・納品は未完遂というガード項目の変化として記録する。b17-ex_hunt_open-2718はbench_sayが「回復待ちだね、そばにいるよ」の反復（94/151/277/391/487/604）で、完了発話はない。狩猟経路そのものは変更していない。

351拡張検証の公式参考: 構造物（村・沈没船×4、cap 28,800）は入口確認済み、到達観測0/4。ネザーは次元移動成立、クォーツ収量0。§3との重なりは「候補供給・長距離移動の持続」という分析上の関心に留まる。b01には新規探索の供給が実在し、b00は地表復帰で止まっているため、構造物の到達未観測やpit73の供給停止と同根と確定する根拠はない。構造物・ネザーのコードと上限は変更しない。

### 追補の契約と検証結果

既存2行は同一行内で変更し、行番号を維持した。関連ピンを検索したが今回の条件式を固定する別テストはなく、354の抽出fixtureをredirectFailedReturnと本体の呼出し順へ更新した。既存の347帰還契約も成功。新しい上限・閾値・候補走査・DP・直接teleport・シード/座標分岐は追加していない。知覚・観測記憶・水面/岸候補・狩猟・構造物・ネザーは改変していない。

| 今回の実行 | 結果 |
| --- | --- |
| node tests/test_v0354_paths.mjs | **39 passed, 0 failed**（第1ラン25 + 追補14ケース） |
| node tests/test_v0353_paths.mjs | **338 passed, 0 failed** |
| node tests/test_v0347_paths.mjs | **8 passed, 0 failed** |
| node --check BP/scripts/main.js / tests/test_v0354_paths.mjs | 成功 |

validate.py本体は依頼どおり利用者側で実行するため、今回も未実行。BDS再走も未実施。上記の353原本分析とNodeの経路確認を354の実機完遂率として扱わない。


### cycle0202 系14件の基線 VERSION ピン付け替えと検証

基線 VERSION の期待値を `0.5.353` から `0.5.354` へ付け替え、同じピンの表示名も揃えた。正規表現の版ピンも同様に更新した。各テストの基線ピン1行だけを変更し、挙動・構造アンカー・閾値は変更していない。`test_v0353_paths.mjs`・`tools/validate.py`・`BP/scripts/main.js` の `0.5.353` は履歴参照のため維持した。製品コードは変更していない。

Node v24.22.1で以下の14ファイルをそれぞれ `node tests/<ファイル名>` として個別に実行し、全件終了コード0、合計 308 passed / 0 failed を確認した。

| ファイル（tests/） | 成功件数 | 失敗件数 | 終了コード |
| --- | --- | --- | --- |
| test_survey_wantat_progress_cyc2367.mjs | 15 | 0 | 0 |
| test_rest_noexit_cyc2580.mjs | 13 | 0 | 0 |
| test_r06_wholepath_cyc2579.mjs | 25 | 0 | 0 |
| test_reach_a03_03_cyc2604.mjs | 20 | 0 | 0 |
| test_phase2_h1_baseline_cyc2621_a02.mjs | 20 | 0 | 0 |
| test_goap_2c_audit_cyc2631_a01.mjs | 20 | 0 | 0 |
| test_pickup_ban_clock_cyc2633_a03.mjs | 20 | 0 | 0 |
| test_resteer_samekey_carry_cyc2634_a02.mjs | 18 | 0 | 0 |
| test_inspect_move_ttl_cyc2637_a02.mjs | 18 | 0 | 0 |
| test_pickup_actflicker_cyc2637_a03.mjs | 33 | 0 | 0 |
| test_sustain_suspend_exit_cyc2640_a02.mjs | 27 | 0 | 0 |
| test_inspect_need2_cyc2640_a03.mjs | 27 | 0 | 0 |
| test_pickup_segloss_cyc2640_a04.mjs | 18 | 0 | 0 |
| test_reach_audit_cyc2639.mjs | 34 | 0 | 0 |

今回の検証は上記14件の個別実行であり、`tools/validate.py` 全体は再実行していない。
