# LIZE-07 v0.5.357 パッチ

対象: 作業ツリーの v0.5.356。`../PLAN.md` §A・§B・§D を実装し、§C は確定済みの前提訂正として閉じる。公式ツリーへの統合、GitHub 公開、BDS 実走は未実施。

## §A 鉄系 — 原因と変更

- **実測**: ZIP 内 `logs/ev/356a/*/server.log` の DEBUG を判断発火の根拠とし、bench_progress は位置・在庫・tick のスナップショットだけに使用した。a00/a01 の鉄10は原鉄工程の最初の標本が tick3800、y≤16 の最初の標本が11000。a05 鉄フルは2600→10400、a09 マイクロは200→8600。降下・通常掘削が長く、観測待ちや再検証だけが律速ではない。無収量時計はこの間も消費する。窓の起点や長さは変更しない。
- **再検証の先**: a05 は 20:40:08.729 に candidate=-5,15 が verified、同08.756 に arrived。後続のtick13200/13600/14400では実iron_oreの作業が記録され、収量14まで進む。最初のfaceはbroken48/gained8、次はbroken24/gained0で場所替え。後者は20:45:17.108→20:46:17.070の約60秒であり、短い空振りfaceにも通常の掘削・判断待ちの費用がある。
- **原因（完了後の順序）**: `tickBranchMine` の `digAt` は3回の既存tickWorkで実ブロックが空気になっても常に `digging` を返していた。水平掘進はそのままreturnするため、頭側完了→足側着手、足側完了→歩行が次の脳判断へ持ち越される。螺旋とtickTunnelには既に完了後の再読取がある。
- **変更（実経路）**: 鉄系の既存 `requiredLevelFor>=2` に限り、既存ゲートとtickWorkの後に同じセルを再読取し、実際にairなら `clear` として同じ判断で次セル／既存の安全歩行へ渡す。pending・hold・unknown・liquid・tool拒否は従来どおり。作業硬度・tickWorkの呼出数・身体の掘削速度は変更しない。
- **原因と変更（再列挙の順序）**: `refreshOreDomain` はverified pendingだけを未完了ドメインと見なし、接近可能なunverifiedが残っていても再列挙していた。通常pendingまたは既存の選択距離条件（水平1.5超）に合うunverifiedが残る間は現在の候補を先に消費する。近傍だけになった場合は再列挙を妨げない。世界モデルへの登録、未観測列の観測済み化、失敗履歴の初期化は行わない。

### run別の消費内訳と限界

| run | observe_wait age合計 / 最大 (ms) | 閉じた接近区間の合計 (概算tick) | face本数 / 計数セル | domain_resume / retry | 終わりの形 |
| --- | ---: | ---: | ---: | ---: | --- |
| a00 iron10 | 209396 / 19950 | 510 | 5 / 120 | 7 / 6 | retry枯渇→通知付きrescue_wait、result19700 |
| a01 iron10 | 191446 / 19106 | 490 | 5 / 120 | 7 / 6 | 同上、result19700 |
| a05 ironset | 0 / 0 | 703＋未閉区間 | 2 / 72 | 3 / 3 | gather14/24 activeのまま試験終了、result19700 |
| a09 micro | 0 / 0 | 0 | 0 / 0 | 0 / 0 | gather6/9 activeのままprobe終了、result10700 |

ageは試行開始からの累積値であり、合計は要求された生のage集計。実待機時間として加算してはならない。接近tickはDEBUGの開始・終了時刻を200tick刻みのprogressで線形補間した概算で、通常採掘による中断も含む。faceセル数はface_yieldに記録された完了セルの合計で、降下・露出鉱石・付け替え中を含む総掘削セル数ではない。原鉄工程の丸石在庫はa00 5→222、a01 5→221、a05 0→247、a09 0→141だが、消費・別石種があるため掘削セル数へ換算しない。全tickを排他的に分類できる記録はなく、未観測部分を推定値で埋めていない。

ZIP a05 のDEBUG実行はcandidate_state26、shaft_reuse1、relocate_commit5、face_yield2、approach_verified1（reject_unobserved16）だった。PLAN一次表の38/21/15/14/5とは一致しないため、本表はZIPの実ログを基準とする。分析スクリプト・抽出ログ・生の標本は `../worklog/evidence-*` に保存した。

## §B 水面transit — 原因と変更

- **数値訂正（確定済み）**: a10 float_assistは開始85、終了surface81・bank4。PLANのsurface82は誤り。arrival_stateはunconfirmed20・grounded4に加えてtransit1がある。
- **対象セルの照合**: a10の20:31:47.614で16,63,13が選択され、同47.638のfloat_driveも16,63,13:transit。到達判定もescape.destの同セルを使う。20:31:48.020はsameCell=false/near=true/footing=false/grounded=false。同48.898には中継セルarrivedとなり、次は15,64,13:bankへ切り替わる。水面中継セルには支持面がないが、中継到着は次段への移行であり脱出成功ではない。主に対象セルへ入るまでの移動が律速で、恒久的な対象セルの不一致ではない。
- **原因**: 小さな沈下（y62.8→63）を補助するたびfloatAssistがredriveを立て、身体tickが同じgoal・同じescapeでもstopMovingしてから水平moveToLocationを出し直していた。a10は20:31:47.780以降、同16,63,13:transitに対してstart→surface終了→float_driveが約0.2秒ごとに反復する。a11も19,63,14などで同型で、float_assist開始46・unconfirmed9。a11は5380tickで16個を渡し、a10は7220tickで上限終了。a10でも別episodeには実接地成功があり、「水セルを接地と認めればよい」という問題ではない。
- **変更（実経路）**: redrive時も目標セル／stageとescapeが同じなら停止せず、必要なmoveToLocation再発行を継続する。目標やescapeが変わるときの停止は維持する。浮上補助の量・周期・観測／空間ゲートは変更しない。
- **成功・終端**: 到達セル＋距離＋支持面＋isOnGround、354の有限試行、理由＋通知＋受け手を持つrescue_wait、通知保留・一度送信の実装は全文同一。新しい打ち切り経路はない。
- **検証の限界**: 移動停止で加速を失うNode物理fixtureでは、同じ実body managerと実liquidBankRoute/holdLiquidTransitを通し、旧停止処理140回→修正後4回で中継・高い岸・実接地まで進んだ。水面や未読上方を成功扱いしないことも検査した。この停止のBDS物理への影響量・完遂率は実走未実施のため未判断。

## §C 前提訂正 — コード変更なし

前回の読み取り専用セッションで確定済みの結果を採用し、再調査していない。

| run | DEBUG terminal_handoff | recovery_terminal | recovery_notice | 非DEBUG rescue_wait言及 |
| --- | ---: | ---: | ---: | ---: |
| a18 micro-1618 | 1 | 1 | 1 | 50（全てfailTail再掲） |
| a19 diaset-1618 | 2（to=safety→to=rescue_wait） | 1 | 1 | 140（全てfailTail再掲） |

製品側の再発行は存在しない。台帳の「rescue_wait言及281回」は実発火回数ではない。終端コードの間引き変更はしない。新規テストではDEBUG行だけを発火として計数し、failTail再掲を除外する前提を検査する。

## §D ガードと全体経路テスト

`tests/test_v0357_paths.mjs` を新設し、validateの356ブロック直後へ登録。既存353/356の世界・時計fixtureと、現在の実関数を関数名＋括弧対応で抽出して使用する。

1. 接近再検証→実startWork/tickWork/digゲート→完了セルから次セル→安全歩行。pendingでは前進しない。
2. 未検証候補を先に消費し、試行時計・retry・知覚契約を維持。近傍候補のみなら再列挙を抑止しない。
3. 実body manager＋実水面経路選択・保持→中継→高い岸→厳密な実接地。旧停止処理を戻した負例は停滞する。
4. 水面／未読上方をgrounded成功にしない。
5. DEBUGのみの発火計数とfailTail再掲除外。
6. 編集した3行だけを逆置換した全文SHA-256が編集前と一致すること。

関数比較はmain.jsの592関数中590が同一、変更はtickBranchMine/refreshOreDomainのみ。body_sim.jsは32関数中31が同一、変更はtickのみ。原木・狩猟・climb_budgetの発火、354救助終端、355納品関数、356知覚契約の関数は維持。関数一覧とハッシュは `../worklog/function-audit.json`、製品差分は `../worklog/product.diff`。既存355/356テストのbody全文ピンは357へ更新し、変更範囲外の全文不変検査を357側へ追加した。

## 新規記録キー

なし。既存のface_yield、domain_resume、float_drive、arrival_state、surface_handoff等を継続使用する。新規永続DPなし。上限値・閾値・窓・定数は変更していない。

## 版・変更ファイル

VERSIONとBP/RP manifestのheader/modules/双方向依存/descriptionを0.5.357に揃えた。server/server-ui=2.0.0、gametest=1.0.0-beta、LIZE_DEBUG_ALL=falseを維持。

- BP/scripts/main.js
- BP/scripts/body_sim.js
- BP/scripts/config.js
- BP/manifest.json
- RP/manifest.json
- tools/validate.py
- tests/test_v0357_paths.mjs（新規）
- PATCH_v0.5.357_README.md（新規）

既存テストの版ピンは次の19ファイルを同時更新。355/356のbody全文ハッシュ以外の動作期待値は変更していない。既存製品行数は増減なし、固定行番号ピンの変更なし。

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
- tests/test_v0356_paths.mjs

追加の既存fixture更新（窓・期待収量・方向転換の条件は維持）:

- tests/test_v0346_paths.mjs
- tests/test_v0347_paths.mjs

357では完了セルから同じ判断で歩行するため、2セル/歩のface終端は48セルでx24、24セルでx12になる。旧fixtureの鉱石は「最後のセルが掘れたが歩行はまだ」のx23/x11に固定されていた。窓の終端から折れる枝に鉱石を置く幾何をこの位置に更新し、実際の原鉄3個採取・空振り窓・方向転換の期待値は維持した。

## 検証結果

- 最終validate: **OK 1858 / FAIL 0、終了コード0、全合格**。`python3 -u tools/validate.py < /dev/null` で最後まで実行。
- ログ: `../worklog/validate-357-final.log`、終了コード: `../worklog/validate-357-final.exit`。
- 新規357テスト: **6 passed / 0 failed、終了コード0**（`../worklog/test-v0357.log`）。
- ピンドリフト: **567件照合、drift 0、終了コード0**（`../worklog/pin-drift.log`）。
- 346/347全体経路はfixture更新後5/5・8/8。355/356全体経路も最終validateで合格。
- 作業記録・証跡分析・関数差分は `../worklog/`。中間validateのFAIL2（346/347 fixture）は解消済みで、最終ログとは分けて保存した。
- **BDS実走: 未実施**。Nodeの経路・模擬物理の確認を実走とみなさない。

## 残件

BDS実走は未実施。降下を含む鉄系の総所要tick、実収量・完遂率、水面transitの連続駆動がBDSで改善する量、原木1029/2718等の既存未完遂は未判断のまま。fixtureの物理はエンジンそのものではなく、実ログから全掘削セル数・全tickの排他的内訳を復元することもできない。PLAN一次表とZIP a05のDEBUG回数差は上記のとおり記録した。公式ツリー統合・公開は行っていない。
