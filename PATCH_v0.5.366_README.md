# v0.5.366 パッチ — CAVE-DISCOVERY-01 (地下で洞窟の「発見」が成立するようにする)

基点は公式 v0.5.365 (commit ef45114)。作業ツリーは ~/workspace/work-v366/tree。

## 根拠 (実測)
ベンチ s364-b (v0.5.364): 意図的に用意した洞窟 (29×29×5 の空洞、床に鉄鉱石12個・天井に3個を露出配置、設置は確認済み) で洞窟経路は一度も発火しなかった。Bot は実際に空洞の中に入り、露出鉄に囲まれた状態でも洞窟と判定されなかった。分析 (work-cave-trigger/ANALYSIS.md) で機構は複合と確定:
- M1 (主因・全 run 共通): 地下では観測空間の蓄積が進まない。28レーン負荷では知覚の適応レベルがほぼ常時レベル3 (前方レイ1本) に落ち、1 run の新規空気は 268〜532 セル (空洞は約4,200セル)。配置した鉱石は3件とも一度も観測されなかった
- M2 (b01 で決定的): r.work がある間は発見評価が走らない。b01 は床で掘削作業が凍結し、空洞滞在の全期間ゲートが閉じていた
- M3 (b02 で決定的): 戦略0 (洞窟) の進捗ゼロ予算が降下中の坑道掘り attempt でも消費され、空洞到達の約68秒後に戦略が 0→1 へ回った
- 発見失敗時に caveSessionDiscover が何も記録しないため失敗理由がログから追えない。加えて s365-a の実測で cave:skip の EV イベントに理由フィールドが無いことが判明した

対照事実: s363-a で発火した2件はどちらも地表 (y63/y65) で、地下での発見発火は現行の供給方式では一般に成立していない。

365 では直らないこと (ANALYSIS §6 で確認済み): 365 の修正3 (work 番犬90秒) は M2 を部分的に緩和するのみで、発火は M1 次第。修正2 の早期 return 分割後も発見評価は !r.work の後段に残っていた。M1・M3 は 365 の範囲外。

## 変更内容 (ANALYSIS §7 の 1〜4)

### 1. 発見失敗の可視化
- `caveLog` が任意の fields を受け、`noteFail` の `evFields` 経由で `[LIZE EV]` 行へ載るようになった (noteFail は opts.evFields を eventLog.ev へ渡す)。従来の caveLog 呼び出しは不変
- セッション経路: caveSessionDiscover の失敗時に、理由カテゴリが変わったときだけ (legacy の caveLastWhy と同じ間引きの流儀) `cave:skip` に `session <why> air=… span=… sky=… ceil=… unknown=…` と構造化フィールド (reason／why／air／span／sky／skyCeil／skyUnknown／skyCols／ores／frontier) を記録する。検出器が走るたびに発火していた従来の無音が解消される。成功時は cave:found に理由 (decideEnter の why) を付ける
- legacy 経路: cave:found／cave:skip (not_cave・decideEnter) にも同じ構造化フィールドを付与。legacy の why 文字列はメッセージ側に埋め込み済みのため、フィールドの reason は先頭トークン (open_to_sky 等) になる
- その他の skip (known_exhausted／ore_stalled／goal_lava／goal_unreachable／walk_unavailable) にも {reason, cell} を付与
- 純粋核は新規 `BP/scripts/cave_discovery_math.js` の caveReasonCategory／caveDetectFields。legacy 検出に無い項目 (skyCeil 等) は 0 でなく null (分からないを偽装しない)

### 2. 発見専用の能動取得
2段構えにした。理由: 観測の認可 (observation_adapter の inView) は視野外 (FOV 120°、±60°) のレイ端点を捨てるため、方向の下限だけでは背後のセルは取れない。実際の全方向取得は既存の見回し基盤 (r.lookSweepState → gaze ロジックが実回転として消費) が担い、下限は「発見要求が処理されたときに最低限の十字を確保する」役割。
- (a) 方向の下限: perception_shadow の enqueue が `minDirections` を受け、方向集合は「レベルの方向数より下限が多ければ下限」を実効集合として使う (純粋関数 shadowEffectiveDirections)。発見要求 (producer "cave-discovery") は CAVE_DISCOVERY_MIN_DIRECTIONS (レベル1と同じ5方向: 前方・左右斜め・上下。FOV 120° の内側に収まる十字) を下限として張る。サンプリング自体は共有予算・時間クレジット・reserve ゲートに従うため、下限は追加の tick 費用を発生させない (処理されたときに最低限の方向集合で処理される、という保証)
- (b) 節目の見回し: 新規 tickCaveDiscoverySweep (戦略0・active・エピソード外のとき毎 tick 呼ばれる) が、降下の節目 (初回／3ブロック沈下／水平10ブロック移動／20秒経過のいずれか、純粋核 discoverySweepDue) で既存の見回しを開始し `cave:discovery_sweep` を EV 発行する。見回しは 8 tick ごとに 30° ずつ回る実回転で、その間の通常サンプリングが周囲のセルを取り込む。判断材料は bot.location のみ (掘削イベントへの接続はしない: 段の完了イベントは mission 層に閉じており、位置の変化がその代理として十分なため)
- 発見要求の enqueue は毎 tick (冪等)。caveEnabled が切れている間は要求も見回しも出さない

### 3. r.work 中の発見評価の解禁
- tickCaveSession の r.work 分岐を分割した: エピソード内なら 365 の停滞評価のみ (365 のテストが固定する文字列は逐語で保持)。エピソード外なら caveSessionDiscover を `{ deferEntry: true }` で呼ぶ — 発見の評価 (読み取り専用) は作業中も走り、発見できたら cave:found + cave:skip (entry_deferred_work) を記録して r.cavePendingAt を立てるが、入洞はしない。作業が終わった後の通常評価で改めて入洞する (入口は世界記憶にも残る)。降下の合間に評価の窓が来ないまま空洞を通過する M2 型の取りこぼしが解消される
- r の実行キーに caveDisc／caveSessLastWhy／cavePendingAt を追加 (GATHER_EXECUTION_KEYS)

### 4. 戦略0 のゼロ予算の分離
- ANALYSIS §7-4 の本命案 (attempt kind による帰属) は採らなかった: 既存の段階2テスト (test_v0361_stage2) が kind 'window' の attempt で戦略ローテーション 0→1→2 を駆動する契約になっており、kind 帰属はそれを壊す。代わりに「発見評価が実際に走ったら戦略0 のゼロを消す」リセット方式にした: GatherSession.noteDiscoveryEvaluated() が active かつ strategy===0 のとき zeros[0] を 0 へ戻し、消した数を `gather:discovery` として EV 発行する。caveSessionDiscover は検出器の実行直後にこれを呼ぶ
- 意味: 坑道掘りのゼロが洞窟予算を消費するのは「発見評価が一度も走っていない間」だけになる。評価が走って見つからない場合はゼロが積み直され、従来どおり 3 件で戦略が回る (予算自体は生きていることをテストで確認)。戦略1 以降のゼロには触らない

## 範囲外 (今回やっていないこと)
- 起点セルの扱いの変更 (§7-5): 失敗記録で origin_unknown が支配的と判明してから。今回は記録を入れるだけ
- 分類器の作り替え (区画分け・3値化): 次の版の第1弾
- 洞窟の定義の変更

## 検証
- 新規テスト tests/test_v0366_fixes.mjs (13件、全合格)。観点: 失敗理由の記録 (実関数抽出: small／narrow の述語と材料、同一カテゴリの間引き)／理由フィールドの配線／戦略予算の分離 (実 GatherSession: 発見評価でゼロが消える・評価なしでは従来どおり回る・戦略1 には触らない)／r.work 中の発見評価 (実関数抽出: deferEntry の有無の3分岐) と defer の実挙動 (洞窟が見つかる観測空間で r.cave を作らず保留記録だけが残る、通常時は入洞する)／見回しの節目判定 (純粋核)／方向の下限 (純粋関数 + shadow 統合: 負荷役 Bot で適応レベルを 3 に張り付けた状態で、発見要求が斜め・上向きのセルを記録し、下限なしの対照では前方のみになること)／見回しの配線 (実関数抽出)
- 履歴バイト契約: tests/v0366_main_deltas.json (基点 0.5.365、デルタ22件) + tests/v0366_main_normalize.mjs (normalize366Main)。チェーンを使う5テスト (v0356/v0357/v0359 paths、advisor、stage3) を合成に更新。ラウンドトリップ (366→365 のバイト完全一致) を生成時に確認
- 版文字列ピンの現行版 assert 19ファイル (v0352〜v0356 paths 等) を 0.5.366 へ付け替え。履歴ピン・v0365_main_deltas.json・test_v0365_fixes は不変
- 版上げ: config.js の VERSION、両 manifest (header／modules／双方向 dependencies／description) を [0,5,366] に統一。API 依存 "@minecraft/server": "2.0.0" と server-ui "2.0.0"、LIZE_DEBUG_ALL=false は維持
- check_pin_drift.py: 567ピン・ドリフト 0
- validate.py: 全合格 (終了コード0、OK 1,872 = 365 の 1,871 + 新規登録1件、FAIL 0)。初回実行で「旧名残存0」チェックに新規コメント中の「レイ」(光線の意) が1件抵触したため、当該コメント3箇所を「光線」表記へ直し、デルタピンを再生成 (22件・ラウンドトリップ再確認) のうえ再実行して全合格を確認した

## 未確認事項
- **BDS 実機での費用と見回しの実効性は未確認**。特に: (1) 見回し (実回転) 中の通常サンプリングで空洞の空気が実際にどれだけ取り込めるか — Node 検証は「下限つき要求が複数方向を記録すること」と「見回しが節目で始まること」までで、回転とサンプリングの実効速度の合成は BDS でしか測れない (2) 28レーン負荷で発見要求が共有予算の中でどれだけ処理が進むか (統合テストでは負荷役1体との競合で、進行はするが遅いことを確認した。実機の28体競合での進み具合は未測定) (3) 意図的洞窟シナリオ (ex_cave_happy) での再測 — 発見が初めて発火するか、失敗時の理由記録 (origin_unknown が支配的か等) はベンチの次回計測で確認する
- 発見失敗の記録は「カテゴリが変わったときだけ」のため、同一カテゴリが続く間の試行回数そのものは EV からは数えられない (必要なら gather:discovery の zerosReset と合わせて読む)
- cavePendingAt は現状「保留中であることの記録」であり、作業終了後に保留を能動的に再評価する仕組みではない (次の通常評価が入洞を担う)。保留のままセッションが終わった場合の扱いは未設計
