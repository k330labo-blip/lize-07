# リゼ (LIZE-07) v0.5.361 パッチ記録

公式359を基点とする作業版。段階2の採取セッション・進捗監督、P2契約、注文系以外のP1移行、P3の対象ピン置換、JP-1、P4を含む。実装・単体/挙動テストの記録であり、BDS実測や出荷検証の完了宣言ではない。VERSION（config.js）とBP/RP manifestは0.5.361。

根拠: [統合設計 §4・§4.1](brain_parts/solutions/redesign-2026/INTEGRATED_DESIGN.md)、[ADDENDUM §2・§6](brain_parts/solutions/redesign-2026/ADDENDUM_P1P2P3P4P8.md)、[進捗記録](../worklog/PROGRESS_361.md)、[テストログ](../worklog/testlogs_stage2/)。今回の仕上げは文書2件のみ。製品コード・公式ツリーは変更していない。

## 段階2行への対応

統合設計 §4 の段階2行（採取セッション＋監督＋既存坑道掘り）とADDENDUM §6 の段階2行（P2全面適用、P1 M1〜M2、P3対象範囲置換）を次の範囲で実装した。洞窟の縦切り・能動発見は段階3以降。

| 項目 | 実装と確認範囲 |
|---|---|
| JP-1 | recall_math.js と main の回収/復元経路。所持品・装備の保存読み戻し失敗時は回収を止める。addItem返却残量/例外から未投入分を残し、装備はbot側照合後にworld退避を消す。部分残量と再回収分を併合。9件合格。 |
| 段階2本体 | gather_session.js の GatherSession/GatherSupervisor。order/task/leg/epoch/次元、台帳、候補・要求・履歴を所有。main のbuildContext直後で監督し、既存坑道掘り→移転掘りを使う。所有鉱石legの時間終端とcaveGate寄り道を置換。道具/満杯/安全はsuspend/resume。段階2 10件・P3 14件合格。 |
| P1 M0 | JP-2凍結解除、owner別worldキー cb_w_home/warehouse/rel/stats/endgoal/shafts/structure/initiative/forbids/allowonly/anchor、cb_w_exp/failagg を登録。P2のcb_gatherは別途エンティティDPとして登録。 |
| P1 M1 | persist_world.js のworld書込・読み戻し照合・rev確定と旧bot二重書き。失敗はpendingを残し再試行。exp/failaggはshards照合・hash/gen検証後metadataを最後にcommitし、失敗時dirty/genを確定しない。 |
| P1 M2 | 非shard11項目はworld優先、無ければ旧bot値の遅延移行。未来版隔離、削除値保持、owner分離。召喚時の関係値30への巻戻りを防ぐ。回収/死亡flush・再召喚の検査を含む14件合格。exp/failaggはM1まで、shards M2未実施。 |
| P3 | 終了・掃除・suspendedの対象ピンを実main/純粋核の挙動検査へ置換。対応表・故障注入の詳細は後節。 |
| P4 | event_log.jsのboot/seq/where累計、EV/SUM。countは常時、出力のみ間引く。body_simは間引き前に計数しnoteFailの二重加算を防ぐ。perceptionとgatherの6キーを共通計数へ。1200tick周期と終了時SUM、通常DEBUG/ベンチDEBUG_ALLの出力ゲート。9件合格。 |

所有述語はgatherかつrequiredLevel>=2でsustainを除外し、mainではmineLeg/oreSearch/有限depthを持つlegに限定する（sustainToolRemakeも除外）。在庫はctxの既存集計から読み、監督内で在庫走査・地形再読を増やさない。mission.jsの介入はobs.gatherSessionOwnedが立つgather_blockのSTALL/WORK/FOUND/REGION/REGION_TOTAL/searchExhaustedの採取打切りだけ。帰還・納品・狩猟・非所有注文や安全系上限の一括緩和はしない。

台帳はYield（在庫絶対値の高水位増分と別枠の実取得累計）、Exposure（正当な候補と観測セルの初出）、Advance（最良距離・初到達深度・移転先到着）。Exposureは既存候補とperception_shadow→observation_adapterのonRecordを使用し、地域推定は除外する。初出集合は256件で打ち止め、evict後の再加算をしない。UNKNOWN在庫を0にせず、拾い直し・往復・石の破壊数そのものを進捗にしない。shadow無効時にはそこからのExposure供給は無い。

attemptは候補接近後の再観測、既存24/48掘削窓完了、移転到着をtokenで会計し、新鮮な観測検証を待つ。partial/UNKNOWN・再発行・中断・時計経過をattempt完了にしない。**停滞窓 K=3、中間報告6 attemptは校正前の設計値**。実装は収量後6 attemptを超えた7回目から中間報告し、それだけでは停止/切替しない。両戦略STALLEDなら試行戦略・ゼロ件数・最後の観測/UNKNOWN・推定原因・収量/残量を報告してsuspendedとする。

## P2 R1〜R8・S1〜S7

| 契約 | 対応 |
|---|---|
| R1 | orderIdを持ち、mainのendGatherOrder→純粋核へ終了を集約。finishMission/cancelMission/abortLongTaskも接続。 |
| R2 | 実行状態・保留類をorderId/参照またはpendingOwnersで対応付ける。復元時にdead終端を先に処理し、旧mission/保留の復活を遮断。 |
| R3 | cb_gatherへの終了保存・読み戻し一致が先、cleanupが後。保存拒否時は掃除しない。 |
| R4 | orderId+terminalIdで冪等。cleanup失敗は完了済みの掃除を重複させず再試行。 |
| R5 | 実行/保留/身体/missionのcleanupを登録し、5経路をテスト。非終端では親や保留を残す。 |
| R6 | complete（完了）/cancel（主人中止）/stalled（安全弁）/suspend（中断）/replace（方法差替え）の5分類。終端はcomplete/cancelのみ。 |
| R7 | 道具fallbackはreplace。旧実行状態を掃除し親注文と台帳を保持。別注文への変更は旧注文cancel。 |
| R8 | 安全弁は理由つきsuspended、failedや終了済みにしない。 |
| S1 | 理由・再開条件・停止時台帳snapshot必須。欠けたsuspendedは復元しない。 |
| S2 | 所有注文は180秒/600秒の消去とplain retryを迂回。時計を進めても保持。 |
| S3 | 同epoch/次元の新鮮な世界検証（40tick以内）と既知の所持品を再開条件にする。未知なら待つ。 |
| S4 | 満杯/道具/安全は条件解消後に自動再開可。安全弁停止は主人指示が必要。 |
| S5 | 既存状態メニューで保留を表示し、再開/中止できる。 |
| S6 | 保留1件を保持したまま新規注文を受理。2件目の保持は理由通知して拒否し、黙って上書きしない。 |
| S7 | 再読込は版/owner/orderId/終端を検査し未来版を隔離。次元移動はepoch更新・再検証。主人離脱は中断し不在中の報告は帰還後へ。回収・死亡の制限は下記。 |

## 正しさの条件 §4.1 と検証

以下はコードと単体/挙動テストで固定した条件であり、BDS全runで0件を実測したとの意味ではない。

| 条件 | 対応・検査 |
|---|---|
| 隠れた情報の漏洩0 | 既存の正当な候補・観測結果のみ受理。地域推定除外、監督でgetBlockを呼ぶと失敗するfixture。隠れた配置を変えた対世界の実機比較は未実施。 |
| UNKNOWN→ABSENT誤変換0 | UNKNOWN在庫は欠測、世界/在庫が未知の再開を拒否。unknown_inventory故障を検出。 |
| 非終端owner欠落0 | 分岐前監督、suspend/replaceで同一sessionと台帳を保持、古いepoch/次元/orderを拒否。 |
| 重複終端0 | terminalIdによる冪等性、保存前掃除禁止、再読込時の復活遮断。 |
| 進捗ゼロの誤判定0 | 3台帳の差分を比較し実進捗でゼロ連続数をリセット。拾い直し/往復/重複観測を除外。 |
| 切替の記録欠落0 | gather:strategyへfrom/to・理由・直前台帳を記録。 |
| 全戦略STALLED時の報告欠落0 | gather:stalled/reportと理由・再開条件・snapshotを伴うsuspendedを検査。 |
| owner_gap目標0 | active監督の40tick超の欠測を記録。意図した中断は除外。実機の欠測数は未測定。 |

段階2は10件、P3は14件を文書仕上げ時にも再実行し全合格。JP-1 9件、P1 14件、P4 9件は既存ログで全合格。新規テストはvalidate登録済み。ピンドリフトの確認結果は進捗記録を参照。全validateは今回実行しておらず、関連テストの合格を全validate合格とは扱わない。

## P3 置換範囲と故障注入

対象は段階2で触ったcancel/finish/abortの終了・掃除、作業/道具/装備保留・tunnel/build時計、道具不足通知、所有/非所有の期限・HP再開・安全引渡し。既存テスト内の文字列一致を、実mainの関数を括弧対応で抽出する共通挙動検査へ置換し、validate内の該当検査もP3実行へ接続した。全域のピン撤去やMOVE記録件数ピン等の無関係な置換は本版の実績に含めない。

個別対応は [P3_REPLACEMENTS_361.md](../worklog/P3_REPLACEMENTS_361.md)、実行根拠は [fault_results.json](../worklog/testlogs_stage2/fault_results.json) と同ディレクトリのfault_*.log。保存済み結果は16種すべてrejected=true/exit=1。安全引渡し・所有期限・無収量終端・作業/tunnel/build/道具/装備掃除・通知・保存拒否・保存前掃除・登録cleanup・冪等性・epoch・UNKNOWN在庫・stall委譲の故障が代替テストで不合格になることを確認済み。

対応表冒頭の「15種」とP3保存ログの「12件」は旧時点の記述。16種は集計JSON、現行P3の14件は今回の再実行で確認した。注入スクリプトに後から加わったentry_finish/cancel/abortの3種を、この16種の記録済み実績へ足してはいない。

## 既知の制限・未確認事項・最終検証

- 注文系（mission/longtask/order/pending/sustain等）の保存先は未移行。cb_gatherもエンティティ保存であり、**suspendedは回収・死亡で失われ得る（S7）**。P1の記憶保存と注文の寿命は別である。
- exp/failaggはM1まで。shardsのM2（worldからの復元）は未実施で、新しい身体への復元を保証しない。caps/affectも現行のまま。
- 未移行の注文種は従来の時計のまま混在する。採取セッション所有範囲以外の期限を廃止した版ではない。
- JP-3: 旧版への巻き戻しではcb_w_*が読まれず、旧bot側の古い値へ戻り得る。worldの最新値を旧版で利用できるとは限らない。
- DP複数キー間の原子性なし。shardのhash/genで不一致を検出しても、世代別二重バッファによる旧世代保持は未実装。所持品投入と退避残量更新の間の失敗/クラッシュによる重複可能性も残る。過去に失われた記録は戻らない。
- BDS実機での費用、TPS、監督の実挙動は未実測。world DP容量・APIの部分投入例外等も未確認。統合設計の同seed/同cap比較、全runの完遂/打切り/理由つきsuspendedの分類、未報告の無限往復が無いこと、収量/誤停止/最長無収量区間の効果測定は未実施。
- 360（shadow費用修正）の差分は取り込み済み（次節）。取り込み後の再検証（fixture実在・ピンドリフト0・重点テスト・全validate終了コード0）は完了。BDS/ベンチでの実測は未実施であり、現段階を最終出荷合格とは扱わない。

## v0.5.360 差分の取り込み

公式 v0.5.360（shadow 知覚の実測時間ベース適応制御、commit 2ac75f4）の製品差分を、359 基点の本ツリーへ取り込んだ。取り込みの正は公式 359→360 の差分（凍結ツリー lize-original-v0.5.359 / lize-original-v0.5.360 の比較で確定）。

取り込み範囲:
- `BP/scripts/observation_adapter.js`: 360 の取得予算の時間ゲート（setTimeGate / setWorkLimit、TIME_GATE_EVAL_SPENDS=32 の量子化）を3方向マージで取り込み。361 側の onRecord 追加（生成関数の引数と OBSERVED 記録時の呼び出し）はそのまま保持。マージ結果は「360版との差分＝361 の2ハンクのみ」「361版との差分＝360 の17行のみ」で双方向に確認した。
- `BP/scripts/perception_shadow.js`: 360 の時間クレジット制＋負荷レベル 0〜3 の自動昇降を取り込み。361 側の2ハンク（生成時の onRecord 配線＝採取セッションへの露出通知、request への gatherIdentity 付与）は保持。双方向の差分確認で「360版との差分＝361 の2ハンクのみ」「361版との差分＝360 の118行のみ」を確認した。状態リテラルに 360 由来の追加フィールドは無く、欠落はない。
- `tools/validate.py`: 360 の v0360 登録ブロック（test_v0360_paths の subprocess 実行）を3方向マージで追加。361 の登録（jp1/p4/p1、stage2/p3）とは挿入位置がずれ競合なし。登録順は v0360 → v0361 の順。
- `tests/test_v0360_paths.mjs`: 公式 360 のものをそのまま追加（版番号への依存なし）。
- 取り込まなかったもの: config.js と両 manifest の版表記（360 の変更は VERSION と版数字のみで、本ツリーは 0.5.361 のまま維持）、360 側の版 pin 付け替え19ファイル（本ツリーでは 0.5.361 への付け替えが済んでおり、360 の文字列を含むテストファイルは存在しないことを確認）。

版整合: VERSION・両 manifest の全 version は [0,5,361]、API 依存は "@minecraft/server": "2.0.0" / "@minecraft/server-gametest": "1.0.0-beta" を維持、LIZE_DEBUG_ALL=false、fixture（megabench/failures/rerun-clarify-neg-0000.jsonl）の実在を確認。

再検証結果（取り込み後に実施）:
- ピンドリフト: 567 ピン照合、drift 0
- test_v0360_paths: 9/9（時間ゲートが計時に触れるため3回連続実行し全て合格）
- test_v0358_paths: 14/14（段階1の意味論が取り込み後も保存）
- test_v0359_paths: 9/9、test_v0361_jp1: 9/9、test_v0361_p4: 9/9、test_v0361_p1: 14/14、test_v0361_stage2: 10/10、test_v0361_p3: 14/14
- validate: 全合格（OK 1,866 / FAIL 0、終了コード 0）。361 単独時点の OK 1,865 から +1 は v0360 登録分の増加で、内訳と一致する
- ログ: ../worklog/validate_361_post360merge.log

未確認: BDS 実機での費用・TPS・レベル昇降の実挙動は未実測（360 単独版の全面系列での確認が先行し、本版の確認は統合・公開後のベンチが担う）。
