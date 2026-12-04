# LIZE-07 v0.5.353 パッチ

対象: v0.5.352。水の浮上後の上陸、鉄以上の探索先の有限化、pit73型の原木探索の地表誤判定を修正する。

## §1 水面から岸への引渡し
- **原因**: 水面へ達した瞬間に隣接岸が無いとsurfaceのまま戻り、沈降と高さ補助を反復した。水平退避先があっても主driveは水柱の水面だった。
- **変更**: escape所有の到達ラッチを保持し、surface → bank_search / transit → bank → groundedへ進める。隣接の実足場を優先し、同一水柱上方のfallbackを岸にはしない。既存の局所乾燥候補、退避方向、坑道の乾いた帰路から、観測できた支持面と水面の隣接中継点を選ぶ。空間・溶岩・拒否集合を再確認する。
- 水平中継点を主driveとし、高さ補助teleport後は同じ移動命令を再発行する。毎tick stopはしない。水面への到達や中継点への到着では完了せず、`recoveryFooting` と身体の `isOnGround` の実測で復帰する。旧任務の退避を新任務に適用しない。
- **新規キー**: `liquid:surface_handoff` は水面到達後の段階・次の行先・理由、`liquid:bank_route` は中継のselected / arrived / rejected / exhaustedと根拠を記録する。経路不明は `no_observed_route` とし、岸が存在しないとは断定しない。既存 `float_bank`、`float_assist`、理由つき回復終端を維持する。

- **b系列の定量**: `float_assist` の `end why=surface` は原木1618（b02）63回、ダイヤフル1618（b19）181回、鉄10-2718（b04）219回（末尾通算）。`why=bank` / `why=blocked` は全件0回。第1弾の水面ラッチとbankへの主drive引渡しがこの反復への対策であり、§1の追加コード変更はない。

## §2 鉄以上のleg所有の探索候補
- **原因**: 付替えのたびに現在地を中心に乾いた起点を作り直せた。同じshaftの別段や再アンカーが別の失敗キーとなり、retryを使い切ってもカウンタを新設できた。faceの4回判定が正常収量判定より先にあった。
- **変更**: 最初の付替えでanchor・dimension・対象深度を固定する。既存の乾いた起点列挙と当時の既知shaftから有限の候補集合を作り、出典・歩行先・ID・alias・状態を保持する。実shaft生成と再アンカーを選択候補へ結び付け、失敗時にaliasと重複空間を閉じる。現在地・深度・子mission・道具差込み・少量取得によって集合を再生成しない。
- need充足 → lowYield → 方向変更 / 付替え / 終端の順に判定する。4回後の48/3は正常継続し、次の空窓で候補へ移る。selectedと実arrivedを分け、移動期限切れも同じ集合を消費する。pendingが無ければ `search_exhausted` から親子を理由つきで終了する。
- retryはleg所有とし、6回消費後の `retryTerminal` を保持する。所持増加による既存のretry進捗リセットとstage時計更新は維持し、候補の失敗履歴は消さない。
- **新規キー**: `branchmine:candidate_state` は候補の状態と残数、`branchmine:candidate_rejected` はalias / overlap / unobserved等の除外理由、`branchmine:retry_terminal` は回数・理由・legを記録する。`search_exhausted` に固定domainと残数、`relocate_commit` の選択に候補IDを付記する。

## §2b 準備sub-legの枯渇から理由つき親子終端
- **原因**: 352の`stopOreSearch`は親子状態を消した後に発話するが、retryから渡るownerがnullのままになり、`say`内で送信失敗が吸収されていた。b12は本命ダイヤではなくraw_iron need=9の準備legで`face_limit`、b09はretry直後のraw_iron need=3で`relocate_failed`となり、理由なしで主人付近の待機に移った。
- **変更**: 第1弾で追加済みの所有者解決と候補集合版を含む共通`stopOreSearch`を維持し、need充足を最優先、同じlegの終端を一度だけ処理する。全whyについて既存の発話で所有者に理由を通知し、`abortLongTask`による親・子mission・道具/防具の後続予約の掃除と採掘移動の解除を行う。準備legも親全体を終了する。retry内の終端後に外側が`relocate_failed`へ戻っても、最初の理由を保持し二重通知しない。
- **新規キー**: `branchmine:exhausted_terminal`にlegのitem / need / have / why / parent（終端前の親の有無）を記録する。352版と候補集合版で別の終端処理を増やさず、共通出口へ接続する。終端後の帰還・待機は従来どおり。

## §3 pit73の地表復帰と探索結果
- **原因**: 周囲の推定地表が現在地より高いと、乾いた接地・開いた頭上と側方があってもsurface_exitが区画目標を上書きした。digUp保持 / 再startが60秒期限より先に評価され、steps0の再試行が続いた。探索不能の保留もF1で再activeに戻り得た。
- **変更**: 現在の支持面、身体の接地、頭上、側方の歩行可能性と地下判定を推定より先に確認する。実測が揃えば当該surface_exitの掘上げ・歩行・身体目標を解除し、元の区画移動を発行する。surface_exitだけはsteps0でも目的を実測すれば解除する。
- 60秒期限を掘上げ保持・再startより前に判定する。`region_exhausted` / `search_stuck` / `surface_exit_unreachable` をstepと元のgather legへラッチし、木材探索はmissionのsuspendを経て親へ同じ理由を渡す。F1再開で消さず、実所持増加・別stepで新局面とする。回復待ち・在庫未読・正常採掘の既存再開は維持する。
- **新規キー**: `mission:wood_search_move` は区画・要求目標・実目標と遷移、`mission:surface_exit_result` はlocal_open / timeout等の実測結果、`mission:wood_search_terminal` は理由・所持数・親の有無を記録する。主幹除外、観測門、実到着だけの `tunnel_advance_landed`、納品帰還支援を維持する。

## §3b 主幹再取得とhold失敗の周回
- **原因**: b13は主幹破棄4回・探索再開4回の後も別主幹のhold（末尾15・16回）を続けた。第1弾の`searchStuck`は`!ft.found`の探索時だけ呼ばれ、別主幹を再取得してholdしている時間には期限を判定しない。ラッチが立ってもmissionの`foundTarget`分岐が探索終端より先に対象への作業を選べた。
- **変更**: 同じ原木stepで主幹除外がある間は、対象の再取得・hold中も既存の`searchStuck`へ渡す。150秒・16セル・所持数変化の進捗定義をそのまま使い、原木stepの同一性も保持する。新しい時計・回数制限は設けない。missionは実所持による完遂を先に判定し、探索ラッチがあれば見えている別主幹より同じ理由での保留を優先する。既存のF1ゲートから親終端へ渡し、3種類の探索理由を所有者にも表示する。
- **対照**: P3は破棄→区画探索→別主幹取得→実workのhold失敗を複数回駆動する。第1弾の呼出し境界では7190tickまでactive、新版では7200tick前に`search_stuck`で親子終端する。正常に収集できる別主幹が現れれば所持16と納品まで進み、探索終端しない。

## 変更しない上限・条件
- 浮上の20tick停滞、0.3の上昇判定、1回最大+0.25と足・頭の通過空間検査。退避16秒 / 4試行、3400 / 6500ms、初期退避6試行 / 60秒を変更しない。
- 跳躍5回、登攀60tick、道具180秒、ore stage 9000 / 15000 / 20000tick、face 24 / 48、方向変更4回、retry6回、付替え移動20秒を変更しない。
- 区画30秒 / skip5分、見回し20秒、±3区画、探索150秒 / 16セル、surface_exit60秒、原木ケース7200tickを変更しない。
- 観測外の鉱石・木・岸の存在を仮定しない。ベンチの99.7% / 129件 / 27.4%の基準、納品距離・個数・相手・次元は変更しない。新規DPキーはない。
- VERSIONとBP/RPのheader / modules / 相互依存 / descriptionだけを0.5.353へ更新する。API `2.0.0` / `1.0.0-beta`、最小エンジン `[1,21,90]`、`LIZE_DEBUG_ALL=false` は維持する。

## 検証
- `tests/test_v0353_paths.mjs` は実ファイル読込・関数抽出・モック世界・ok集計・失敗時exit1の方式。352の採取・作業・狩猟回収・配送・坑道着地経路を継承し、水面沈降と入力消失、斜めの高い岸、有限候補、retry再新設防止、pit73の区画移動から実採取・所持16・主人への移転、地下の正常上昇と60秒失敗、F1再開を追加した。
- 追加I5は352の実`stopOreSearch`境界で無通知を再現し、実`getPlayer` / `say`で所有者への送信、raw_iron準備legの親子掃除、新規終端記録、b09型retryの二重終端防止、全whyとneed充足時の完遂優先、親なし採取を検証する。P3は主幹周回と正常採取の対照を追加した。
- 352の浮上関数境界とsurface_exit判定順を同じ水・pit73 fixtureへ差し戻し、補助反復後の期限と現在地への目標固定を比較する。48/3の旧判定順の不要付替えも比較する。これは関数境界の比較であり、未変更352パック全体のBDS再走ではない。351の既存比較も保持する。
- 既存352テストは正常48/3の継続後に新しい無収量窓を作って付替えを検証するよう更新する。関連テストの抽出依存、接地fixture、retry候補列挙、探索結果引渡しと版ピンを更新した。main.jsの既存固定行番号は維持する。
- `node tests/test_v0353_paths.mjs`: **338 passed, 0 failed**、終了0。
- 追加ブリーフ適用後も `python3 tools/validate.py` は **終了0、全合格**（353:338/338、352:230/230）。更新した探索監視の契約 `test_fix_v0505.mjs` は31/31、`check_pin_drift.py` は567件照合・drift 0。main / missionの構文チェックも通過。
- `node tests/test_v0352_paths.mjs`: **230 passed, 0 failed**。v0346:5/5、v0347:8/8、v0348:6/6、v0349:7/7、v0351:21/21。surface_exit契約71/71、retry契約21/21、digdown E2E 12/12。
- `python3 tools/validate.py`: **終了0、全合格**。登録した353を含む全経路テストと297件のJS構文チェックを通過。main / body_sim / missionの個別 `node --check`、manifestの版とAPI依存の個別照合も通過。
- 接地後にjumpを再発行して直ちに離床させないこと、実破壊セルの重複除外と候補使用直前の安全再検証も追加した。
- **BDS実機再走は未実施**。a03 / a05型の水、鉄標準 / micro7777、diamond2718、pit73、原木7777、狩猟指定ケースの実機物理・TPS・ケース別完遂は未確認。Nodeの身体応答fixtureとは区別する。

## 証跡集計の訂正
- PLANの原本確認ではa03はfloat_assist102行、a05は118行で、recovery_stopは各1回。a06のrelocate_commit6行はselected / arrivedの3組。a11の6行はselected / failedの1組とselected / arrivedの2組である。
- **relocate_commitの実到着数はselected / arrivedの組数で数える。bench_progressのfailTail再掲を別の遷移として数えない。** ログの実行、間引き後の行数、末尾(n)の通算回数、選択と到着の組数を区別し、run別・現在leg別に集計する。
- a11の10000tick時点はdiamondではなく準備中のraw_iron legであり、既存の20000tickの理由つき終端は動作していた。原本未確認の別runへ成績を一般化しない。

- **352 b系列の公式値**: 原木16は1/5シード（7777のみ）、標準は1 PASS/5 run。a系列のPASS記述と混同しない。

## 今回の追加ブリーフの変更ファイル
- `tests/test_fix_v0505.mjs`（探索監視呼出しの契約ピンを更新）
- `BP/scripts/main.js`
- `BP/scripts/mission.js`
- `tests/test_v0353_paths.mjs`
- `PATCH_v0.5.353_README.md`

## 第1弾を含む変更ファイル
- `BP/scripts/main.js`
- `BP/scripts/body_sim.js`
- `BP/scripts/mission.js`
- `BP/scripts/config.js`
- `BP/manifest.json`
- `RP/manifest.json`
- `tests/test_v0353_paths.mjs`（新規）
- `tests/test_v0352_paths.mjs`
- `tests/test_v0347_paths.mjs`
- `tests/test_v0348_paths.mjs`
- `tests/test_v0349_paths.mjs`
- `tests/test_fix_v0505b.mjs`
- `tests/test_fix_v0508.mjs`
- `tests/test_digdown_loop.mjs`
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
- `tools/validate.py`
- `PATCH_v0.5.353_README.md`（本書、新規）
