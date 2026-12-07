# PATCH v0.5.387 — 再開デッドロック修正（RESUME-HELD-02）＋ 速度改善

基点は v0.5.386。変更群は A（再開デッドロック修正）と B（速度改善）の2群で独立している。
実装は Claude Code（変更群A・B とテスト fixture 修正）、統括・検収はコーディネーター。
最終パス（版上げ・デルタピン・現行版ピンの付け替え）の途中で Claude Code が5時間枠の上限に達したため、残り（normalize 合成への 387 層組み込み、デルタピンの再生成、現行版ピン30ファイルの付け替え、絶対行番号ピンの付け替え、C5 の追随、全テストの実行と照合）はコーディネーターが引き継いで完了した。

> コーディネーター検証（実装後）: 新規テスト `test_v0387_resume_seek` 16/16・`test_v0387_speed` 17/17 合格。変更に触れる既存テストは全件実行し合格（全体経路 352〜359・stage3・advisor、377〜386 の各版テスト、cycle 系の付け替え対象13件を含む）。デルタピン `tests/v0387_main_deltas.json`（24件・往復検証済み）を生成し、ピンドリフト照合は 567 件中 0。validate.py 内蔵の数え上げピンは 75 件を機械照合し不一致 0。全量 validate は Muse 本体の検証工程で行う。

## 変更群A: RESUME-HELD-02

### 根本原因（確定済み）

386 の受け入れ（s386-a）で「保留は発火するが再開が一度も起きない」ことが判明した。調査（work-v387-analysis/CODE_INVESTIGATION.md §1〜§3）の結論:

- 再開ドライバ `recoveryHoldDrive` は毎周期呼ばれている。問題は条件の構造的デッドロック: 再開条件の第一項「乾いた足場への接地」が、終端後の handoff（rescue_wait が身体をその場に固定し、終了条件は再開・新規指示・次元変更のみ）の下では原理的に成立しない。身体は水中に固定されたまま run 終了まで経過する。
- 付随欠陥1: handoff の deadline が脱出エピソード開始時刻に錨打ちされ、終端時点で窓がほぼ残っていない（実測では safety 側も約16秒で rescue_wait へ反転）。
- 付随欠陥2: handoff の safety 分岐は安全点まで `dist <= 2` の時だけ移動目標を出すため、遠い安全点へは事実上移動できない。
- 付随欠陥3: ドライバの不成立には記録が無く、「評価が走っていない」ように見えた（観測の欠陥）。

### A1. 接地だけが不成立の間は、乾いた足場への移動を駆動する（案B）

- 純粋核 `recovery_hold_math.js` に `recoveryResumeBlockers({grounded, hpKnown, hpPct, dangerDist, ownerPresent})` を追加。不成立理由のキー配列（`not_grounded`／`hp`／`danger`／`owner_absent`、順序固定）を返す。`recoveryResumeReady` は blockers が空と等価に保った（既存テストのピンは不変）。
- `recoveryHoldDrive` の held 分岐で再開不成立のとき blockers を計算する（入力は従来の readiness と同じ観測値。世界の読み取りは増やしていない）。blockers がちょうど `["not_grounded"]` のときだけ接地探し（seek）を駆動する:
  - 行き先は既存の `findDryStand(dim, bot.location, 10)`。保留メモの `ingressGoal` セルと、諦めた地点（seekBan、30秒）は accept で除外する。
  - 状態は `r.recoveryHoldSeek = {point, at, best}`。0.5ブロック以上の前進が20秒無ければその地点を諦めて seekBan を置く。
  - 移動の実効は `tickRecoveryHandoff` 側の譲歩で行う: held 注文があり・seek 地点があり・接地していない場合に限り、rescue_wait の固定（stay_anchor＋cancelMotion）をせず `r.target = seek 地点` を出して移動周期にする。held 注文が無い場合の handoff は一切変えていない。
  - blockers が接地以外の理由を含む形になったら seek は即座に消える（危険中は移動駆動しない。安全契約は不変）。
- 移動は再開ではない: seek 中も mission/longtask は null のままで、再開（resumeGatherOrder・上限2回・fail-closed）は readiness が全て揃った時だけ発火する。

### A2. deadline の再錨と safety 分岐の dist 制約撤廃（案D）

- `queueRecoveryTerminal` の結果に `windowMs`（waterExit 16000／liquidRecovery 60000／無し 0）を持たせた。
- `beginRecoveryHandoff` の実効 deadline は `max(元の deadline, 終端時刻 + windowMs)`。終端時刻から最低 windowMs の窓を保証する（元の deadline の方が未来なら維持）。
- `tickRecoveryHandoff` の safety 分岐から `dist <= 2` を撤廃（他の条件は維持）。

### A3. 観測 — mission:recovery_hold_wait

- ドライバの不成立を `why=<blockers を "+" 連結> seek=<0|1>` で記録する。間引きは「why が同じなら30秒に1回まで、why が変われば即時」。状態は `r.recoveryHoldWaitNote`。
- 注意: noteFail／eventLog の [LIZE EV] 行は既存の仕様で間引きされる（debug 無効時は種類ごとに最初の3回＋以後20回ごと。件数の正は [LIZE SUM] の counts）。ベンチ（LIZE_DEBUG_ALL=true）では全行が出る。

### A の設計値

| 値 | 内容 | 根拠 |
|---|---|---|
| findDryStand 半径 10 | 接地探しの探索半径 | 螺旋側の既存呼び出し（findDryStand(dim, pos, 10)）と同値 |
| 20秒・0.5ブロック | seek の諦め判定（前進なし） | 新規の設計値。段階5の校正対象 |
| seekBan 30秒 | 諦めた地点の除外時間 | abandonWoodWork の ban（B4 で30秒）と同オーダー |
| 再探索 5秒 | 足場が見つからない時の再走査間引き | DEV_RULES §1 の負荷対策（実装側の判断、下記） |
| windowMs 16000／60000 | handoff の窓（終端時刻基準） | 従来の錨打ちに使われていた値そのものを窓の長さとして再利用 |

### A の逸脱と判断

- **諦めの時計は handoff の safety 誘導中は進めない**: handoff が観測済み安全点へ向かわせている間は seek を駆動していないため、その時間で「前進なし」と数えると、向かってもいない足場が除外されてしまう。`r.recoveryHandoff?.to === "safety"` の間は seek の at/best を現在に保つ。
- **seekBan の除外枠は1つ**: BRIEF の指定どおり単一スロット。届かない足場が2つあると、30秒経つ前に交互に選び直されることがある（既知の制限）。
- **状態の掃除**: 保留が対象外になった分岐（次元違い・スロット占有など）では seek と wait 記録の状態を消す。
- **足場の条件**: findDryStand の dryStandOk は「隣に水がない乾いた足場」を要求するため、狭い岸は選ばれない（既存関数の意味をそのまま使う判断）。

## 変更群B: 速度改善

根拠は速度分析（work-speed-analysis/ANALYSIS.md）: 原木タスク完走 run 中央値 約276秒（SPEC 目標の2.2倍）、最初の約90秒は探索開始までに消失、掘削カウントダウンは脳周期（1.0秒）に量子化され原木でも最低3秒/本、木の候補 treeCands は掘削隣接からしか供給されない。

### B1. 節目 EV の追加（挙動変更なし）

eventLog.ev（work:start と同じ経路）で次を出す。いずれも記録のみで判定・分岐には使わない。

- `work:break_start` {cell, typeId, via}: 新規 work のカウントダウンが初めて進む周期に1回（work の `breakStarted` 印で保証）。via は work:start と同じ規則で、差し替え work は gateVia として親から引き継ぐ。
- `work:break_done` {cell, typeId, via}: 破壊完了点（身体の done／setType 成功の直後、ドロップ処理の前）で1回。加えて、身体の破壊は非同期で完了が次周期の「ブロックが違う」分岐や差し替えで検出されるため、その2か所でも「身体が壊して空気になった」場合に記録する（実装側の判断。作業が別の理由で消えた場合は漏れる）。
- `inv:acquired` {item, n}: tickWork のドロップ付与点で、実際にインベントリへ入った数だけ出す。**身体経由のドロップ（実アイテム）では出さない**（下記の制限）。

イベント行の出力は eventLog の既存仕様に従う（debug 無効時は種類ごとに最初の3回＋以後20回ごとに行が出る。件数の正は [LIZE SUM]）。TTFO（最初の成果物までの時間）は「最初」の時刻が要るため、この間引きでも初回は必ず残る。ベンチ（LIZE_DEBUG_ALL=true）では全行が出る。

### B2. 掘削カウントダウンの pace（地表適用）

- 先例: 坑道・螺旋は tickWork の複数回呼び出しで量子化を補償済み（TUNNEL_DIG_PER_TICK=6／螺旋 ×4）。地表の通常作業には補償が無かった。
- startWork で work に `pace` を持たせる: skipAccess（坑道・螺旋・縦穴。呼び出し側が既に複数回 tick する）は pace=1、それ以外は pace=2。dig_first の子 work も同じ規則。tickWork 内の差し替え（swapWorkToOccluder／restoreWorkToMain）は親の pace を引き継ぐ。
- tickWork の減算は `w.left -= (w.pace || 1)`。身体の pending 経路（w.left=1 へ戻す）は不変。looklead の残り時間は残り周期数ベース `(ceil(left/pace) - 1) * 50` に調整した。
- 効果の下限: 原木 3→2周期（約2秒）、石・鉱石 4→2周期（約2秒）、深岩盤・ダイヤ級 6→3周期（約3秒）、葉・作物 1→1周期。16本の原木でカウントダウンだけの下限は約48秒→約32秒。

### B3. 見えている木の即時候補化

- 知覚ライト（半径±3・高さ−2〜+2、4秒に1回）で `seen()`（canObserve: 露出＋視線＋距離）を通った原木セルを収集し、走査の最後に `noteSeenLogCands` が `r.treeCands` へ登録する。登録は掘削隣接（main.js:1580）と同型に mergeTreeCands（cap 32・距離順）＋ filterBanned（mBanKey/mBanUntil）を使う。
- 知覚原則は維持: seen() を通ったセルだけを登録し、未観測セルの推定登録はしない。候補は選択時に既存の実読で再検証される。
- 注意: 近くの丸太建築も候補に入る。掘ること自体は構造物ガードが止めるが、候補の優先順が上がるため見切りまで時間を使う可能性がある（実機確認点）。

### B4. 原木固有タイマーの短縮（危険回避系は不変）

| 対象 | 変更前 | 変更後 | 備考 |
|---|---|---|---|
| stalledWoodApproach の無進捗見切り | 8000 ms | **5000 ms** | 保留理由が approach／out_of_reach／dig_first_unbreakable の時だけ効く |
| resolveWoodHold の見切り | 15000 ms | **10000 ms** | 対象が高い（dy≧3.5）か接近補助の動作中の時。移動失敗だけなら従来どおり即見切り。同関数内のもう一つの 15000（接近補助を即座に停滞扱いにする値）は据え置き |
| abandonWoodWork の ban | 60000 ms（共通既定） | **30000 ms**（原木の見切りだけ明示） | WORK_BAN_MS の共通既定は不変 |

触っていないもの: noteWorkHold の 30000 ms 枯渇（鉱石と共有の信号系）、EXPLORE_COMMIT_STALL_MS／EXPLORE_SKIP_MS／SEARCH_STUCK_MS、接近核の上限群、危険・安全系の全閾値。

### B の逸脱と判断

- **ban 30秒は「30秒で同じ木へ再挑戦できる」意味にはならない**: abandonWoodWork は ban の前に `rejectWoodTarget` でその木を woodStepState の除外リストにも入れる。この除外は時間で切れず、原木が増えるか工程が変わるまで残るため、ミッションの目標選択は ban が切れてもその木を選び直さない。30秒化が効くのは作業の開始ゲートと知覚の候補選びの層。除外リストはタイマーではないので触っていない（BRIEF の範囲外と判断）。README に明記して受け入れで評価する。
- **+86.6秒（最初の見切りまで）の主因は未確定**: 3点がそれぞれの経路に効くことは実コードで確認したが、実測ログとの突き合わせはできておらず（分析原本への読み取り権限が無かった）、主因がこの3点かは断定しない。追加のタイマー調整はしていない。B1 の節目 EV が入ったので、次回計測で区間を割り直せる。
- **inv:acquired を身体経路に出さない理由**: 持ち物への取り込みは moveLoot（body_sim.js）／pickupItemEntity／到着時の回収の3か所に分散し、単一の合流点が無い。無理に合流点を作らず、身体経路の TTFO は work:break_done で近似する。
- **速度テストの fixture は ORE_DROPS が空**のため、inv:acquired のアイテム名はテスト上 minecraft:deepslate になる（実機の表では cobbled_deepslate）。テストが固定しているのはイベントの回数と順序で、ドロップ表の中身は対象外。

## 設計値のまとめ（全て暫定・段階5の校正対象）

- A: findDryStand 半径10／seek 諦め 20秒・0.5ブロック／seekBan 30秒／再探索 5秒／windowMs 16000・60000
- B: pace=2（地表）・1（skipAccess）／stalledWoodApproach 5000 ms／resolveWoodHold 10000 ms／原木 ban 30000 ms

## 版上げとピンの追随

- 版 0.5.387: config.js VERSION、BP/RP 両 manifest の header・modules・dependencies（双方向）を [0,5,387] に統一。API 依存（@minecraft/server 2.0.0 等）は不変。
- デルタピン: `tests/v0387_main_deltas.json`（24デルタ、基準は公式 386 の main.js、往復検証済み）＋ `tests/v0387_main_normalize.mjs` ＋ `tools/regen_v0387_main_deltas.py`。全体経路テスト7ファイルの normalize 合成へ 387 層を組み込んだ。
- 現行版ピン: 30ファイルを付け替え（VERSION 参照・manifest 版の各版テストと cycle 系 A1 ピン。resteer A1 を含む）。
- 絶対行番号ピン: test_survey_wantat_progress_cyc2367 の main.js 行ピン6点を +26 行へ付け替え（B の中間挿入 26 行分: ヘルパー19＋配線7）。同種のピンはこのファイルだけであることを grep で確認した。
- 行数ピン: test_v0382_break_consume の C5 を、末尾ブロック以外の審査済み挿入（ヘルパー19行＋配線7行）を許容する形へ追随させた。
- 数え上げピン: validate.py 内蔵の main_src.count ピン 75 件を機械照合し不一致 0（付け替え不要だった）。
- ピンドリフト照合: 567 件中 0。

## テスト結果（コーディネーターが実行）

- 新規: test_v0387_resume_seek 16/16、test_v0387_speed 17/17
- 既存（変更に触れるもの全件）: 全体経路 352（225）・353（333）・354（39）・355（10）・356（9）・357（6）・359（9）・stage3（17）・advisor（34）／377 approach（46）・377 cave_migration（36）・379（23）・380（25）・381（23）・382 break_consume（18）・382 collect_once（20）・383（26）・384（22）・385 survey（30）・386 resume_hold（19）／cycle 系付け替え対象13件（resteer 18・survey_wantat 15・sustain 27 ほか全件合格）
- 注記: test_v0387_speed の初回実行は 9/17 だった。原因は実装ではなくテスト fixture の vm 文脈に `dropOfWorkTarget` が無く、tickWork 序盤の forbids ゲートが全 work を FORBIDDEN に倒していたこと（統括側で切り分け、fixture の bindings 追加のみで 17/17 になった。main.js は無変更）。

## 根拠文書の取り扱い（経緯の記録）

- 調査文書 work-v387-analysis/CODE_INVESTIGATION.md はディスク上で §3 の途中で終わっている（ファイル自体が未完で §4〜§6 が無い）。変更群Aの仕様（案B＋案D＋観測追加）は、発注側が保持していた調査結論の要約を BRIEF_v387.md に転記したものを正として実装した。§1〜§3 の実コード裏取り（駆動経路・デッドロック構造・deadline 錨打ち・dist<=2）は原本で確認済み。
- 速度分析 work-speed-analysis/ANALYSIS.md も §2-7 の途中で終わっている。変更群Bの数値根拠（276秒・約90秒・カウントダウン量子化・候補供給）は §2-7 までと発注側の要約で確認した。

## 実機・ベンチで見てほしい点

1. **水中の身体が seek 地点まで実際に移動できるか**（最重要）。Node の fixture では「handoff が固定せず target を出す」までしか保証していない。水中で target へ進む身体の挙動は BDS で確認が要る。
2. 386 で保留された注文が、乾いた足場へ出て自動再開するか（recovery_hold_resume の発火）。あわせて recovery_hold_wait の why の分布。
3. 原木タスクの TTFO（注文→work:break_done 初回→inv:acquired 初回）が節目 EV で測れるようになった。最初の1本までの時間と、総時間の変化。
4. 丸太建築の近くで候補の優先順が上がり、見切りに時間を使っていないか（B3 の注意点）。
5. pace=2 で掘削の見た目（アニメーション・音の間隔）が不自然になっていないか。
