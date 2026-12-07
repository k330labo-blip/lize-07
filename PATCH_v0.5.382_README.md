# v0.5.382 パッチノート（保持中の身体破壊完了の消費＋停滞判定への作業進捗の取り込み＋切り分け記録 2 件）

381 の受け入れ計測（s381-a）で、形A「離脱型」は消えたが回収が 3 件・2 run に落ちた。原因は新しい支配形「鉱石のそばに居続けるのに ore_stalled」。機構はほぼ確定しており、本パッチはその対処と、残る亜型を切り分ける記録の追加（B3 は見送り、下記）。

## 根本問題（分析で確定したものだけ）

- **身体破壊は完了している**: 降格 18 件は全て breakStarted=breakDone。`left=1` は tickWork の「破壊完了待ち」の署名。
- **完了を消費する経路が両方とも塞がっている**:
  - tickWork 経路: セルが空気になると `missionTargetValid` の typeId 不一致で指令が離脱し、tickWork が二度と呼ばれない。
  - B2 経路（381 の `caveBodyBreakCollect`）: `r.work` が目標セルを保持中は設計上 `return false`。しかし保持中こそ通常ケース（381 の A1 で作業は差し替えられず残る）。
- collect 事実が無いため `caveOreStallTick` は距離判定に落ち、既に最小距離で縮まず 60 秒で降格する。
- 逆説: s381-a の回収 3 件は全て B2 の `work:collect_late` 経由で、B2 は「作業が差し替えられた時だけ」発火する構造だった。差し替えを止めた（A1）ことで回収条件も一緒に消えた。

## 修正

- **修正1 BREAK-CONSUME-HELD-01（本命）**: `caveBodyBreakCollect` の「作業が目標セルを保持中は return false」を外し、保持中でも身体破壊の完了を消費する。
  - 安全条件は 381 のまま全て維持: `r.bodyBreakResult` が done で `res.key` が目標セル／目標セルを 1 セルだけ再読し、読めない（!b）またはまだ鉱石なら記録しない（UNKNOWN を掘り終えと扱わない）。**新しいワールド読みは無い**（既存の 1 セルの読みの再利用）。
  - 事実は従来どおり `caveCollectFactFor` → `r.caveCollectFact`、`r.bodyBreakResult` を消費。消費は `caveTakeCollect` が共用するので二重発火しない。
  - **追加**: 事実を作った時、`r.work` がその目標を対象にしている（自身の loc が目標セル、または dig_first 子作業で main.loc が目標セル。判定は `workTargetsGoal` と同じ）なら作業も畳む（`r.work = null; r.workHoldLeg = null`）。畳む際は `clearStashFor` を try で呼んで退避も掃除する（tickWork の完了点と同じ作法）。関数は末尾ブロックの `caveFoldDoneWork`。
  - `work:collect_late` は現行の発火を維持し、保持中消費の時だけ `held: true` を付ける（従来の late 経路と区別するため）。目標と無関係な作業は触らない（事実だけ作る）。
- **修正2 STALL-PROGRESS-01**: `caveOreStallTick` の進捗入力（従来は距離の縮み ≥0.5 だけ）へ作業進捗を取り込む。
  - 純粋核（`cave_ore_watch_math.js`）に `oreProgressOf(watch, bodyStats, work)` → `{breaks, digs, left}`（breaks = 目標期間中の身体破壊完了の増分／digs = ゲート dig 回答の累計／left = 目標を対象とする作業の残り）と `oreProgressAdvanced(prev, cur)`（breaks 増・digs 増・left 減のいずれかで true。prev が null なら false＝初期化は進捗と数えない）を追加。
  - main 側: 停滞状態 `cs.oreStall` に進捗スナップショット `prog` を持ち、距離の縮み判定と同じ場所で進捗も評価。**進捗が前進していれば距離が縮まなくても `os.at` をリセット**して降格しない。進捗ゼロが `CAVE_ORE_STALL_MS`（60000、据え置き）続けば従来どおり降格。**時間の期限は新設しない**。ヘルパー `caveOreProgOf` / `caveOreProgAdvanced` は末尾ブロック。`caveOreStallTick` 本体は行内編集のみ。
  - holdFired（`ore_hold_exhausted` の即時降格シグナル）の経路は変更しない。待機中のシグナル（`lastWorkHoldExhausted` が主対象一致かつ停滞観測開始以降）がある間は、同 tick の進捗リセットで握りつぶさない（`caveOreProgAdvanced` が false を返す）。
- **VIS-B382-1 MISMATCH-DROP-DETAIL-01**: tickWork 冒頭の型照合 drop（全て `dropWhy.type_mismatch` に数えられる）は、B1（`caveOreWorkMismatch`）の射程内（読み取り成功かつ作業自身のセルが目標）か射程外か区別できなかった。純粋核に `noteWorkMismatch(watch, kind)` を追加し、`watch.mismatch = {self, child, readFail}` を初めて起きた時だけ作る（lazy）。`oreWatchSnapshot` は `watch.mismatch` がある時だけ `mismatch` を含める。main 末尾の `noteOreWorkMismatch(r, work, readOk)` が分類（読み取り失敗 → read_fail／作業自身のセルが目標 → self／それ以外＝main 経由 → child）して数え、tickWork の型照合行に行内で呼び出しを追記（typeof ガード＋try）。`dropWhy.type_mismatch` の計上は従来どおり。
- **VIS-B382-2 DIGFIRST-CELL-01**: `ore_hold_exhausted` の亜型「dig_first 一点張り」（ゲートが dig_first を返し続け、主対象へ進まない。子の破壊が完了したか EV で追えない）の切り分け。`noteWorkGate` を拡張し、`dig_first` かつ `gate.cell` がある時に遮蔽セル単位で `watch.digFirst[cellKey]++`（lazy。異なるキーの上限は `ORE_WATCH.GATE_LABEL_MAX`、超過分は `"other"`）。`noteChildBreakDone(watch, cellKey)` で `watch.childDone` を数える。`oreWatchSnapshot` は非空の時だけ `digFirst` / `childDone` を含める。main 末尾の `noteOreWorkChildDone(r, w)`（w.main が目標セルで w.loc 自身は目標でない＝目標の dig_first 子作業の完了だけ）を、tickWork の破壊完了点（`noteCaveWorkCollect` の行）へ行内追記。子作業の破壊完了は身体 done のポーリング完了・同期 setType 完了のどちらでもこの完了点を通る。

## 見送り

- **B3（self_support の立ち位置作り直し）は今回も見送り**。381 の効果（A1・B1・B2・B4）と分けて計測してから判断する方針は不変。今回の修正1・2 の効果を先に計測し、その上で残る形に B3 が効くかを見る。
- 修正2 の進捗入力は 3 種（breaks / digs / left）に限る。距離以外の新しい入力（位置の変化量・視線など）は増やさない。

## 変更の範囲

- `BP/scripts/main.js`: 既存行は**行内編集のみ**（行数不変）。編集箇所: cave_ore_watch_math.js の import 行（4 関数追加）／`caveOreStallTick`（`prog` の生成と進捗評価）／`caveBodyBreakCollect`（保持中の除外を外し、畳みと `held` を追加）／`tickWork` の型照合行と破壊完了点。新規関数は末尾の `// ===== v0.5.382:` ブロック（`caveFoldDoneWork` / `caveOreProgOf` / `caveOreProgAdvanced` / `noteOreWorkMismatch` / `noteOreWorkChildDone`）。末尾以外の絶対行番号ピンは動かない。
- `BP/scripts/cave_ore_watch_math.js`: `oreProgressOf` / `oreProgressAdvanced` / `noteWorkMismatch` / `noteChildBreakDone`、`noteWorkGate` の dig_first セル別カウント、`oreWatchSnapshot` の `mismatch` / `digFirst` / `childDone`（いずれも非空の時だけ）。純粋・副作用なしのまま。
- 新しいワールド読み・広域走査・teleport・飛行・時間期限は無い。`CAVE_ORE_STALL_MS=60000` は据え置き。

## テストと版ピン

- 新規 `tests/test_v0382_break_consume.mjs`（A 純粋核 4／B main.js の実関数の統合 9／C 静的ピン 5）。修正1: 保持中（自身が目標）・子作業保持中（main が目標）で事実＋消費＋作業の畳み＋退避掃除＋`held:true`／再読でまだ鉱石・!b・結果なし・key 不一致では何もしない／381 の経路（無関係な作業）の維持。修正2: 純粋核の 5 条件、`caveOreStallTick` 統合で窓内の breakDone 増・dig 回答増・left 減でリセット、進捗ゼロは従来どおり降格、holdFired 不変。VIS-1/2: 分類・セル別カウント・lazy・スナップショット。C: 配線順（collect が停滞見張りより先）、getBlock が従来の 1 セルだけ、新規の期限なし、版ピン。`tools/validate.py` の 381 ブロックの直後に登録。
- 履歴バイト契約: `tools/regen_v0382_main_deltas.py`（regen_v0381 の複製・改名）→ `tests/v0382_main_deltas.json`、`tests/v0382_main_normalize.mjs`（`normalize382Main`）。normalize の合成チェーンを使う全経路テスト 6 件（advisor／v0355／v0356／v0357／v0359／v0363）は、`normalize381Main` を「382 のデルタを先に戻してから 381 の復元」へ差し替える形で追随（各テストの import 行 1 箇所）。**デルタ JSON は main.js の編集が全て終わった後に regen で生成する**: `python3 tools/regen_v0382_main_deltas.py ~/workspace/companion-bot/BP/scripts/main.js BP/scripts/main.js tests/v0382_main_deltas.json`（基線は公式ツリーの v0.5.381 の main.js）。
- 既存テストの追随（契約変更）: `test_v0381_session_owns_work.mjs` B9 の「作業が同じセルを持つ間は return false」は、修正1で契約が変わった（保持中でも消費する）ため新しい契約へ書き換え（コメントに v0.5.382 の契約変更と明記）。
- 版ピンの追随: config／BP・RP manifest（header・modules・相互 dependencies）を 0.5.382 へ。現行版ピンを持つ既存テスト（`VERSION = "0.5.381"` ほか）を追随。API 依存（server 2.0.0／server-ui 2.0.0／server-gametest 1.0.0-beta）は不変。

## COLLECT-ONCE-01（第2セッション）: collect の再発火ガード

### 異常
- 381 受け入れ計測 s381-b の c11（floor バリアント）で `cave:collect` が **114 件・全て via=work**、total が 1→114 の連番で約 1,000 seq に集中した。配置鉱石は約 12 個で、c11 を除いた b の実回収は 6 件。同じ回収の繰り返し発火で確定。

### 機構（冪等性の欠落）
- `r.caveCollectFact` は単一スロットで、`caveTakeCollect` は消費時に null 化する（消費自体は正しい）。しかし goal 側に冪等性が無く、collect が発火しても「このセルは回収済み」という記録がどこにも残らない。`st.goal = null` で現在の目標が消えるだけで、観測空間がそのセルをまだ鉱石と信じたまま再走査で同じセルが再び目標化され、空気セルへの作業／破壊サイクルが回るたびに新しい事実（`noteCaveWorkCollect`／B1 の空気分岐／B2）が作られて collect が再発火しうる。どの生産経路が主経路かは証跡だけでは未確定のため、**ガードは消費側・目標側に置き、生産経路の特定に依存しない**。

### 実装
- **台帳** `r.caveCollectedCells`（キー = oreCellKey、値 = `{typeId, at, blocked}`）。純粋核は `cave_ore_watch_math.js`（`createCollectLedger`／`noteCollectedCell`／`collectBlockedByLedger`／`noteCollectBlocked`／`collectedSkip`／`releaseObservedCells`／`releaseByFreshOres`）、main.js は末尾ブロックの薄い配線（`caveLedgerOf`／`noteCaveCollected`／`caveCollectBlocked`／`caveLedgerRelease`／`caveLedgerSkipBase`／`caveLedgerMergeSkip`／`caveLedgerLegacySt`）。
- **スコープ**: 実行時のみ（r 直下のスロット。永続化しない）。台帳は観測空間（これも実行時のみ）と同じ寿命で、再起動で両方が消える。時間期限（TTL）は無い。件数上限 256（古い順）は暴走防止のみ。
- **記録点（消費側の単一チョークポイント）**: `caveTakeCollect` で `res.collect` が true になった時に `noteCaveCollected`。3 箇所の発火点（移行側／legacy セッション側／legacy caveGate）と両 via（observed／work）をこの 1 点で覆う。
- **ガード点（再発火の遮断）**: `caveTakeCollect` の入口で `caveCollectBlocked`。目標セルが台帳にあれば collect を返さず、そのセル宛ての保留中の事実を破棄し、blocked を数え、**そのセルで初めてブロックした時だけ** EV `cave:collect_blocked`（cell／typeId／試みられた via）を残す。数えるのは「通せば発火していた」試みだけ（毎 tick の無発火の呼びで blocked を積まない／EV を量産しない）。
- **目標側の抑止**: 台帳セルを skip へ合成する。経路ごとの確認結果:

| 鉱石目標を作る経路 | skip の入口 | 台帳の適用 |
|---|---|---|
| session 再走査の選択（`nextGoalObserved`・完遂判定・粘着性） | `skv380` = `caveSkipView` | `caveSkipView` 先頭で `caveLedgerSkipBase`（到達不能台帳が空でも・観測空間が無くても合成される） |
| 移行側の再走査の選択 | 同上（`skv380`） | 同上 |
| legacy caveGate の `nextGoal`／`caveStickyGoal` | `st.skip` を直接使っていた（**通っていなかった**） | `caveLedgerLegacySt` で台帳を合成した st を `nextGoal` と粘着性の skip へ渡す |
| `caveDirectRefresh`（直接目標の再取り込み・`caveMergeDirectOres`） | `st.skip` を直接使っていた（**通っていなかった**） | `caveLedgerMergeSkip` で台帳を合成した skip を banned 判定とマージへ渡す。最終選択は `skv380` も通る（二重） |
| 入洞時の直接目標（`caveDirectOres` の banned） | workBan のみ（**通っていなかった**） | banned へ `collectBlockedByLedger(r.caveCollectedCells, o)` を追加 |
| 停滞見張りの collect 覗き（`caveOreStallTick` の `caveCollectCheck`） | 読み取り専用・非消費 | 変更なし。目標は台帳セルにならないため、台帳セル宛ての事実が停滞見張りを抑え続けることはない |

### 解除（知覚原則との整合）
- 選んだ機構: **観測空間の記録の観測時刻**。観測空間のセル記録は `lastConfirmedAt`（その観測が確認された時刻）を持つ（`recordRay` が書く）。解除条件は「台帳セルの記録が OBSERVED かつ鉱石 ID かつ `lastConfirmedAt` が台帳の記録時刻 `at` より**厳密に新しい**」こと。解除時に EV `cave:collect_released`（cell）。`caveSkipView` の呼び出し点（再走査ごと）で、既に観測空間にある台帳セル数個の記録を引くだけで、新しいワールド読み・広域走査は無い。
- **なぜ古い信念の残存では発火しないか**: 今回のループの燃料は「観測空間がまだ鉱石と信じている」という古い記録の残存で、その記録の `lastConfirmedAt` は回収時刻以前のまま動かない。解除は信念の有無ではなく「回収後に新しく確認された」という時刻比較だけなので、古い信念がどれだけ残っても（時間が経っても）解除されない。空気としての観測・UNKNOWN・観測時刻の無い記録・同時刻の確認も解除しない。TTL は付けない。
- legacy 経路（観測空間を持たず `cellAt` で現在の世界を読む）は、今 tick の再走査 `found.ores`（現在の読み）に台帳セルが鉱石として現れた時だけ解除する。これも新しい観測そのもので、古い信念ではない。
- 限界: 直接目標の再取り込み（`caveDirectRefresh`）は `caveSkipView` より前に走るため、解除は次の再走査から目標に戻る（1 周期遅れるだけで、誤って永久に塞ぐことはない）。入洞時の直接目標は解除判定を持たない（その時点で台帳に残るセルは入洞前の回収済みで、観測で解除されるまで入れない）。

### テスト
- 新規 `tests/test_v0382_collect_once.mjs`（A 純粋核 5／B main.js の実関数の統合 10／C 静的ピン 5）。2 回目の発火遮断（noteCaveWorkCollect 経由・B1 空気分岐の形・observed 経由）と blocked 数・EV 初回だけ、via=observed の記録、skip 合成（st.skip 不変）、解除（新しい観測で外れる・古い信念／同時刻／空気／UNKNOWN／極端な時間経過では外れない・解除後に再発火できる）、別セル非干渉、旧経路・直接目標、ガードが `caveTakeCollect` の内側にあること、台帳に期限・時間差判定が無いこと。`tools/validate.py` の 382 ブロックへ登録（2 本目）。
- 第1セッションのテスト・381/380/379 のテストが使う抽出関数には台帳ヘルパーが無い。入口・記録点は `typeof ... === "function"` と try で守っているため、それらの契約は変わらない。
- `tests/v0382_main_deltas.json` は第1＋第2セッションの全デルタで再生成する（基線 = 公式ツリーの main.js = v0.5.381）。

## 壊していないこと

- SESSION-OWNS-WORK-01・MISMATCH-BRANCH-01・PRE-REACH-01・STICKY-AUDIT-01・ORE-HOLD-SIGNAL-01・COLLECT-WORK-01 の経路と校正値（`CAVE_ORE_STALL_MS=60000`、`RESTART_LOOP_MAX=5`、hold 枯渇 30 秒）は据え置き。

## 受け入れ計測で見るもの

- COLLECT-ONCE-01: 同一セルの `cave:collect` が 1 回に収まること（c11 型の連番暴走が消える）。`cave:collect_blocked` は遮断されたセルごとに 1 件ずつ出る（件数 = 再発火しかけたセル数）。`cave:collect_released` が出たら、その直前に同セルの新しい鉱石観測があったはず。

- 回収: `work:collect_late` の `held:true` の件数と、その後の cave:collect。`ore_stalled` 降格のうち bodyBreak の breakDone が増えていたものが消えること。
- 降格スナップショット: `mismatch {self, child, readFail}`（射程外 drop の内訳）、`digFirst`（遮蔽セル別）と `childDone`（dig_first 子作業の完了）。childDone が増えているのに主対象へ進まない場合は dig_first 一点張り亜型の続きとして B3 の要否を判断する材料にする。
