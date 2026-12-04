# v0.5.358 — 再設計 段階1：知覚契約と空間観測（shadow）

作業先は work-v358/tree。公式ツリーへの統合・公開・BDS 実行は行っていない。
統合設計 → STAGE0_FINDINGS §1 → 知覚提案の順に確認した。

## 実装

- `BP/scripts/observation_adapter.js`: ObserveRequest / PoseApplied / ObservationResult、共有取得予算、再開カーソル、キャンセルと観測要求だけの回復。
- `BP/scripts/perception_math.js`: 実姿勢検証、距離64・水平FOV120°、方向と保守的な voxel supercover DDA。pitch は取得方向に使用し、FOVの成立条件には加えていない。
- `BP/scripts/observed_space_math.js`: 面・確認済み空気セルの作業集合と、新規実装の frontier 抽出。ブロック用 canObserve を空気観測へ流用していない。
- `BP/scripts/perception_shadow.js`: producer ごとの接続・比較・費用記録。main.js は既存行内の接続と末尾の補助関数追加に限定した。
- config と BP/RP manifest を 0.5.358 に統一。API依存文字列と `LIZE_DEBUG_ALL=false` は維持。従来テストの版・main全文ピンも更新した。

## 完了契約

要求は taskId / legId / epoch / dimension と局所キーに束縛する。局所キーを省略した場合は要求内容から生成する。同じ局所経路の未解決要求を保持する。実 bot の位置・getRotation を取得して PoseApplied を作り、その姿勢と取得時の実姿勢が一致し、取得 tick でも姿勢が確認されている場合だけ読む。向きの払出しや再演を取得結果にはしない。向き不明は UNKNOWN。結果の受領も要求・文脈・revision・poseTick と、アダプタが生成した最新結果への一致を検査する。

`complete` は要求した ray/LOS の取得完了であり、洞窟全体の枯渇や対象不在ではない。partial / unknown / cancelled の要求状態は下流でも UNKNOWN。部分的に確認できた空気・面には個別に OBSERVED の根拠を残す。不在を返すコードは追加していない。既知位置への LOS 要求には observed / remembered / taught / exposed の根拠種別が必要。

要求 timeout は100 tick の観測回復用定数。cancel → 再発行だけを行い、注文・採取・leg の終端コールバックを受け取らない。注文や採取の既存の時計・回数上限は変更していない。

## 予算と空間観測

新アダプタの全 bot / producer で1つの `NON_EMERGENCY_READS_PER_TICK=256` を共有する。数えるのは provider の実呼出し（例外・null も1件）。キャッシュヒットは実読取りに加算しない。同一 tick・判断・実視点・yaw・pitch・次元・revision のセル取得を共有し、姿勢が変われば別キャッシュになる。後続 tick は未処理カーソルから進める。bot 間の先頭順は tick ごとに回す。安全系はこのキューを呼ばず、ack を待たない。

この上限は新しい shadow 取得の上限である。既存の知覚ライト・近傍窓・112ray・洞窟 BFS を256件で停止すると行動が変わるため、それらは現行のまま計測する。legacy と shadow の費用を合算して「全既存取得が256件以下」とは主張しない。

ray は実視点から進み、opaque / partial / UNKNOWN で止まる。角・辺を同時に横切る場合は接するセルも保守的に検査する。UNKNOWN の奥や曲がり角の先へ空気 BFS を進めない。透明セルの通過と身体の通行可能性を混同しない。既知位置の LOS は最初の遮蔽で止まり、対象へ届かなければ UNKNOWN。

作業層の上限は4096セル、JSONのUTF-16長で保守的に数える payload 上限1MiB。これはJSオブジェクトや要求キューを含むヒープ全体の実測値ではない。要求は最大64件。進行中の要求が持つ観測を保護し、保護セルで満杯なら partial と未保存範囲を返す。protect / release は後段の帰路参照にも利用できる。evict 後の read は UNKNOWN。evict により被覆を失った作業集合では枯渇を認定しない。

新規観測には observedAt / lastConfirmedAt（ms）、source / state / dimension / revision と sampleTick・実視点を持たせる。TTL秒数は変更していない。永続ストアの追加、world_memory の保存形式変更、survey への空気セルの投入はしていない。

## frontier

観測済み空気セルの6近傍に未観測セルがあれば境界とする。未知セルの中身は読まない。

- unvisited: 観測済み・未訪問の境界。
- blocked: 到達不能理由を保持する。外から渡す到達性分類は観測済み情報のみを使用する契約。stage1は新しい経路判定を実行しない。
- acquisition-incomplete: 未処理ray、取得範囲端、保存上限、訪問済みだが未確認境界が残る場合。

最初のセルすら取得できなかった場合は「未処理境界」を別途残す。これを観測済み空気とは扱わない。空の作業集合を枯渇にはしない。閉空洞の全空気と隣接面を正当に観測した fixture は frontier=0 / exhausted=true。打切り fixture は acquisition-incomplete が残り exhausted=false。これは作業集合の空間被覆の判定であり、採取完了判定には接続していない。

## shadow 接続とログ

接続先は知覚ライト、既知候補ゲート、全周ray、近傍窓のyawなし採用前、窓／scanキャッシュの採用、surveyの実視点、洞窟BFSの検出結果、主判断境界、成功破壊後の露出通知。破壊成功時はshadowのrevisionを進め、同じ姿勢でも再取得できる。

新取得は実yawに対して -45 / 0 / +45°、pitch -35 / 0 / +35°の9方向・距離24を初期比較用に使用する。能力上限64の変更ではない。legacy が返した位置は比較対象としてだけ保持し、新取得の方向・探索位置には使用しない。洞窟BFSが直読みした形・鉱石も新マップへコピーしない。これにより隠れたlegacy候補へ新取得を向ける経路を作らない。

比較は candidate / frontier / coverage を区別する。観測が疎で対象にrayが当たらなかった場合も UNKNOWN であり、偽陰性や不在と断定しない。方向払出し時でなく、取得した実姿勢の request→pose→result が記録される。yawなし採用は採用時の実姿勢と取得時を別に記録し、後から回転したことで元の採用を正当化しない。新結果は戻り値・選択候補・世界記憶・移動・終了判定のいずれにも書き戻さない。

`LIZE_DEBUG && LIZE_DEBUG_ALL` のときだけ `[LIZE DEBUG] v0.5.358 <key> <JSON>` を出す。noteFailのfail台帳・間引き・120文字切詰めには流さず、既存の挙動は維持する。発火数の正はserver.logのDEBUG実行行のみ。failTailやbench_progressの再掲を数えない。

キーは perception:request / pose_applied / request_result / space_added / surface_added / resource_observed / frontier_changed / shadow_diff / producer_cost。結果には requestId・taskId・legId・epoch・dimension・poseTick・sampleTick・revision・状態・未処理範囲、cost.providerReads / ddaSteps / rays / ms が付く。通常のresultログのobservationsは件数に要約し、巨大な全セル配列を反復出力しない。

新取得の費用はproducerごとに完全計数する。legacyのprovider実読取り補助計測は知覚ライト・既知ゲートprovider・近傍窓・全周ray・洞窟BFSに追加した。legacyのDDA歩数は未改修のため null（未計測）であり0と偽らない。legacyのmsはラップしたprovider呼出し時間の和で、producer全体時間ではない。新取得のmsはsample全体時間。BDSでの費用・TPSは未実測。

示した差分のfixture:

1. 実際のmain gateFirstObservedとshadowObserveを取り出して実行。yaw不明でも旧ゲートが採用する位置を、新契約はUNKNOWNと記録し、旧採用位置と注文activeを維持する。
2. 旧frontier=0の取得未完了洞窟に対して、新記録はfrontier>0とacquisition-incompleteを残す。行動用runtimeは変更しない。
補助traceはツリー外の worklog/shadow-fixture.mjs と synthetic-shadow-events.jsonl に保存した。これはNodeの合成fixtureでありserver.logやBDS実測ではない。

3. 見える内容が同じで遮蔽の奥だけが鉱石／空気の対の世界では、初露出前のprovider読取り列・候補列・候補数・方向が一致し、露出後に初めて結果が分かれる。

## 非準拠9点の処置

| 点 | 段階1の処置 | 理由と後段 |
|---|---|---|
| 1 洞窟BFS直読み | shadow記録のみ接続 | 新空間取得・frontierと並走。BFS供給の置換と行動への接続は段階3。直読みだけを先に切らない。 |
| 2 全周112rayとFOV独立 | shadow記録のみ接続 | 旧出力を維持し、実姿勢の新取得との違いを記録。新供給へ切り替える段階2以降に旧採用経路を塞ぐ。 |
| 3 近傍窓yawなし採用 | shadow記録のみ接続 | 回転前に採用を記録。現在の戻り値・回転は維持。行動の採用切替は段階2。 |
| 4 不在確認positionVisibleのFOV省略 | 段階2へ送る | 既存記憶削除の挙動を変えるため。新界面は現在視野内だけを取得し、ABSENTを生成しない。旧不在確認の個別shadow判定は今回追加していない。 |
| 5 yaw不明時のFOV省略 | shadow記録のみ接続 | main既知ゲートで旧採用／新UNKNOWNを検証。観測供給切替時に旧fallbackを閉じる。 |
| 6 entityのnoFov等 | 段階2へ送る | entity列挙・有効性・戦闘安全の意味分離が必要。通常視覚切替時に扱い、安全反応は取得待ちにしない。 |
| 7 キャッシュの現物一致と現在観測 | shadow記録のみ接続 | hitを現在観測とみなす旧結果を比較し、新取得は実姿勢・revisionで分離。旧TTLやヒット可否は変えない。 |
| 8 起点探索の隠れた地形読取り | 段階2へ送る | 新採取側の候補供給の置換時に閉じる。stage1で新取得へlegacy候補位置を方向として渡さない。 |
| 9 getEntities壁越し敵計数 | 段階3へ送る | decideEnterと洞窟縦接続の供給置換時に扱う。現行進入可否を変更しない。 |

段階1では行動の供給を置換していないため、既存非準拠経路を修正済みとは主張しない。

## 検証と引き継ぎ

`tests/test_v0358_paths.mjs` を `tools/validate.py` に登録。要求から実姿勢・取得・結果受領まで、新境界からfrontier・shadowまでを実行する。256実読取り上限、同一姿勢キャッシュ、timeout回復、古い文脈拒否、UNKNOWN保持、閉空洞と打切り、保護・evict、未知の曲がり角への漏洩防止、対の世界を検証する。既存observability.js・cell_class.js・world_memory.js・body_sim.jsは変更しない。

段階2は、新セッションの唯一owner、進捗監督、既存時計の置換と新ObservationResult消費を一緒に接続すること。現行の採取時計をこのパッチだけで外さない。blockedの到達性理由、帰路参照のprotect/release、イベント由来のrevision、各producerの置換と旧採用経路の閉鎖を引き継ぐ。

未確認事項: BDSでの実姿勢反映タイミング、実読取り負荷・TPS、ray密度と露出鉱石の発見率、外部プレイヤー変更を含む地形revisionの通知範囲。洞窟記憶の永続化と再訪は段階3であり、本パッチは既存32KB枠へ書き込まない。入口・要約の最終保存形式が未接続のため、実保存1件あたりのbytesは未測定。作業層の上限は設計値であってBDSの容量校正結果ではない。

作業記録・検証ログはツリー外の `/home/hatch/workspace/work-v358/worklog/` に保存する。
