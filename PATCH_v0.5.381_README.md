# v0.5.381 パッチノート（洞窟の鉱石作業の所有＋無言の差し替えの記録＋型不一致の実型分岐＋身体破壊完了の事実化）

380 の受け入れ計測で、洞窟の鉱石目標が降格する形が 2 つに分類された。機構はコードと実測証跡で確定済み。本パッチはその 2 形への対処（B3/B4 は見送り、下記）。

## 根本問題（分析で確定したものだけ）

- **形A「離脱型」（ore_stalled の支配形）**: 作業スロット `r.work` は単一で、`startWork` は別対象への発行で既存作業を無言で差し替える（drop カウンタにもイベントにも残らない）。洞窟セッションが鉱石作業を発行した直後、`tickBranchMine` の `digAt` が螺旋・ブランチの次セルへ `startWork(..., {skipAccess:true})` を発行し続け、鉱石作業を差し替える。SESSION-GOAL-GUARD-01 は tickTunnel 経路専用で branchmine には効いていなかった。セッションは CAVE-YIELD-01 により `r.work` がある間ずっと判断を譲るため再接近も再発行も起きず、停滞見張りだけが 60 秒で ore_stalled 降格する。
- **形B「type_mismatch 再起動型」**: `tickWork` 冒頭の型照合が、不一致なら再観測も目標更新もなく即 drop する。セッションは到達保持が続く限り同じ鉱石を返すため同一セルへ startWork が再発行され、毎回初回で落ちるループになる。確定事例 c09 では対象セルが既に空気で、身体の pending 破壊が作業差し替え後に完了したが、完了の受け取りは tickWork 内にしかなく、collect 事実としてどこにも残らなかった。

## 修正

- **A1 SESSION-OWNS-WORK-01**: `caveOreWorkOwned(r)`（セッション由来の洞窟状態・探索フェーズ・目標が ore・その鉱石作業〔自身または主対象が目標セル〕が `r.work` に発行済み）の間、`digAt` は `startWork` の直前で `caveOreWorkDeferLeg` に問い合わせ、別セルなら発行を見送る（戻り値 `"digging"`。leg は畳まない）。同じセルは startWork が進捗保持するので通す。所有していない時は従来どおり発行する（採取全体は止めない）。見送りは見張りの `legDeferred` と `work:leg_deferred`（目標ごとに 1 回）に残る。**CAVE-YIELD-01 の yield 条件は変更しない**: leg の差し替えが止まれば鉱石作業は `r.work` に残り続けるため絞り込みは不要と判断した（絞ると接近層・leg の移動と競合するリスクの方が大きい）。
- **A2 WORK-OVERWRITE-LOG-01**: `startWork` が既存作業を置き換える 2 箇所（dig_first／通常）の直前で `noteWorkOverwritten`。`work:overwritten`（from/to のセル・型・種別・経路・目標種別）を残し、差し替えられる側が洞窟鉱石目標の作業なら `dropWhy.replaced` に数える（降格イベントのスナップショットに載る。初めて起きた時だけキーが現れ、380 の形は変えない）。
- **B1 MISMATCH-BRANCH-01**: `tickWork` の型照合不一致で、既に読んだ `getBlock` の実 typeId により `caveOreWorkMismatch` へ分岐（新規の走査なし）。対象は目標セル自身の作業だけ。
  - **空気**: 掘り終えとして COLLECT-WORK-01 の事実（`noteCaveWorkCollect`、型差で作れない場合は目標セルの事実を直接置く）を残す。セッションの collect 判定（`caveTakeCollect`）が目標を完了として畳むので同一セルへ再発行しない。
  - **別の固体・液体**: 方針は**見送り**（登録型の更新はしない＝観測外の型を目標に採用しない）。`st.skip` ＋ `rejectCaveOre`（作業 ban）＋ `cave:skip reason=ore_type_changed`、目標を外す。
  - **読み取り失敗（!b）**: 従来どおり drop のみ。空気とは扱わない。drop の `type_mismatch` 計上は従来どおり維持。
- **B2 BODY-BREAK-FACT-01**: `caveBodyBreakCollect` を `tickCaveSession` の停滞見張りの直前に追加。`r.bodyBreakResult` が done で、完了セルが現行の洞窟鉱石目標と一致し、作業が同じセルを持っておらず（持つ間は tickWork が受け取る）、目標セルを 1 セルだけ読んで鉱石でない（読めない・まだ鉱石なら記録しない）時に collect 事実にし、結果を消費する。事実は `caveTakeCollect` が共用・消費するので二重発火しない（`work:collect_late`）。
- **B3（self_support の恒常化）**: 見送り（確定）。立ち位置の作り直しが接近層・SUPPORT-RESTORE-01 と同じ状態を共有するため、A1・B1・B2・B4 の効果を実機計測で分けてから判断する。
- **B4 PRE-REACH-01（追補。ベンチ s380-b の形C「ゲートが開かない型」）**:
  - **形C**: dropWhy 0・bodyBreak 空（破壊ゼロ）・gateWhy が `hold:out_of_reach` または `dig_first` の一点張り・tickWorkRuns 31。作業（または dig_first 子作業）は存在するが掘削が一度も始まらず、**到達保持が無いまま** hold の累積だけで 30 秒の枯渇（`ore_hold_exhausted`）を使い切って降格する。調査文書の c26#2 亜型（d=5.5 の目標＝WORK_REACH の外へ作業を発行）と同型。
  - **B4-a 発行の抑止**: `caveOrePreReach`（セッション所有の洞窟鉱石目標が対象セルまたは主対象と一致し、かつ到達保持＝接近 `arrived`＋実身体が `oreHoldValid`〔caveStickyGoal・ore_hold_lost と同じ判定〕でない）。発行元は 3 経路すべてがここを通る: ① セッション経由／mTarget 経由（`tickMission` の `startWork`）② leg の `digAt`（目標セルそのものを掘る場合）③ `tickWork` の dig_first 差し替え（`swapWorkToOccluder`）。①②は `startWork`（同じ対象の進捗保持の後・structureGuard の前）、③は `swapWorkToOccluder` で見送る。見送りは `lastWorkReject=PRE_REACH`、`work:pre_reach_deferred`（目標ごと 1 回）、見張りの `preReach.defers`。c26#2 の発行元は証跡で判別できないため、経路を個別に特定せず合流点の `startWork`／`swapWorkToOccluder` で塞いだ。
  - **B4-b hold 累積の分離**: `noteWorkHold` の先頭で同じ判定を通し、保持の無い目標作業の hold は累積しない（`workHoldLeg` 非生成・ban なし・`lastWorkHoldExhausted` なし＝停滞信号へ算入しない）。観測: `work:hold_pre_reach`（目標×理由ごと 1 回）と、降格スナップショットの `preReach {defers, holds, drops, why:{ゲート理由→回数}, noDig}`（保持前に積まれた hold／見送り／畳んだ作業の数。`noDig=1` は bodyBreak 空＝掘削が始まっていないことを示す。起きていない時はフィールド自体が出ない）。保持成立後の作業は従来どおり 30 秒枯渇で畳む（`wh.totalMs > 30000` 無変更）。
  - **ore_hold_lost での作業の持ち越し防止**: 保持を失って再接近に入る時、その目標の作業（dig_first 子作業を含む）を `caveOreDropPreReachWork` で退避付きで畳む（`work:pre_reach_dropped`、`preReach.drops`）。再接近中に古い作業が hold を積み続けないため。
  - **期限は増やさない**: 保持前の hold は進捗判定の入力から外すだけ。保持前の停滞は接近層の無進捗上限（60 秒）、保持後は従来の 30 秒枯渇が持つ。teleport・広域走査・新しいワールド読みは無い（実身体の位置と接近状態だけを使う）。対象は移行側（`caveMigrated`）。切り戻し用の legacy は接近状態を持たないため従来どおり。
- **STICKY-AUDIT-01（追補。粘着性の経路監査）**:
  - 監査結果（経路 → 粘着条件の適用状況）:

    | 経路 | 結果 |
    |---|---|
    | (i) 移行側の再走査（`caveSessionExploreA`） | `caveStickyGoal` 経由。**漏れ 1**（下記）を塞いだ |
    | (i) legacy セッションの再走査（`caveSessionExplore`） | `caveStickyGoal` 経由。cave_goal スロットが別理由で閉じた直後は保持が消える**漏れ 2**（下記）を塞いだ |
    | (ii) 直接目標化（`caveDirectRefresh`／`caveMergeDirectOres`） | 目標を差し替えない。`found.ores` へ足すだけで、選択は上記 2 つの `nextGoalObserved`→`caveStickyGoal` を通る。**漏れ無し** |
    | (iii) legacy `caveGate` の寄り道（非セッション） | 再走査が `nextGoal` の結果で `st.goal` を直接差し替え、粘着を通っていなかった（**漏れ 3**）。同じ `caveStickyGoal`（cs=null）を通すよう接続した |
    | (iii) legacy portal 目標（`portal.due`） | 入洞前の接続口への移動目標が鉱石目標より先に立つ設計（ANCHOR-ENTRY-01）。粘着の対象外のまま（変更せず、既知の残りに記載） |
    | (iv) `caveApGo` の `spec.key` 変化 → `caveApDrop("goal_changed")` | 上流で `st.goal` が差し替わった結果の発火で、発生源は (i)(iii) の再走査、または `st.goal=null` で畳んだのに接近要求を落とさない箇所（`anchor_unconfirmed`／`exhaust_deferred_sweep`／B1 の型不一致。いずれも目標が正当に終わった後の次目標で発火するため粘着の漏れではない）。**caveApGo 自体に別の漏れは無い** |

  - **漏れ 1（s380-b の cancelled(goal_changed) 44 件と整合する主因）**: 移行側で `apReq.state` が `arrived` でも実身体が一時的に作業距離（`oreHoldValid`: WORK_REACH＋スラック 1.0）の外にいると `held=null` となり、再走査が別の鉱石を選べば差し替わって `approach:cancelled(goal_changed, state=arrived)` を残していた（押し戻し・作業中の立ち位置移動・落下で起きる）。直後の `ore_hold_lost` は同じ目標を再要求するだけなので、手放す理由が無い。**修正**: `held="reapproach"` を新設して保持扱いにし（`stickyOreDecision` の keep 判定へ追加。判定は 1 箇所のまま）、`ore_hold_lost` が同じ目標を再接近させる。再接近は接近層の無進捗上限（60 秒）が持つので期限は増えない。skip 済み・対象種でない目標は従来どおり差し替える。
  - **漏れ 2**: legacy 側は cave_goal スロットが別理由で閉じられると保持が消えた。**修正**: スロットが無くても実身体が目標の作業距離内なら `held="arrived"`（同じ判定）。
  - **漏れ 3**: 上記のとおり `caveGate` の寄り道に粘着が無かった。接近要求を持たない経路なので保持は実身体の作業距離だけ（取消イベントは出さない）。
  - `apReq.state` は実装上 `running`／`arrived`／`blocked` の 3 値のみ（suspended・BUSY・WAITING は `running` に写る）。`blocked` は同一 tick の `caveGiveUp` で目標ごと畳まれるため、保持が落ちる窓にはならない。`apReq` が null の間（BUSY で要求が通らない場合）は取り消す要求が無く、イベントも出ない。
  - **変更しなかった点**: 再走査の結果が frontier（旧目標の鉱石が観測リストに無い）の場合は、380 の契約（`test_v0380` B6）どおり差し替える。旧目標が観測されなくなった事実を覆す根拠が無いため。

## 変更の範囲

- `BP/scripts/main.js`: 既存行への行内の呼び出し追加（digAt／startWork 2 箇所／tickWork の型照合／tickCaveSession）と、末尾への新規ブロック（`// ===== v0.5.381:`）。行数の増減は末尾以外に無い（380 までの絶対行番号ピンは動かない）。
- 追補（B4／STICKY-AUDIT-01）も同じ方針: 既存行は同じ行内への追記だけ（行数不変）、新規関数は末尾の `// ===== v0.5.381 追補: PRE-REACH-01` ブロック。`caveStickyGoal`／`caveGate` の寄り道／`noteWorkHold`／`startWork`／`swapWorkToOccluder`／`ore_hold_lost` に呼び出しを追加。デルタピン（`v0381_main_deltas.json`）は追補後に再生成が必要。
- 既存テストの追随: `test_v0380_cave_ore_watch.mjs` B6（arrived で離れた目標は 381 から「保持」）・B7（legacy のスロット無しは、実身体が離れている時だけ差し替え）。
- `BP/scripts/cave_ore_watch_math.js`: `noteWorkDrop` の `replaced` 理由、`noteLegDefer`、スナップショットの `legDeferred`、追補で `notePreReach`／スナップショットの `preReach`、`stickyOreDecision` の `held="reapproach"`（純粋・副作用なし）。
- `body_sim.js` は無変更（B2 は main 側の受け口）。新規の teleport・広域走査・期限は無い。ワールド読みは B2 の目標セル 1 セルのみ。

## テストと版ピン

- 新規 `tests/test_v0381_session_owns_work.mjs`（純粋核 1＋実関数の統合 9＋静的ピン 4＝14 件。追補で D1〜D9 の 9 件を追加＝計 23 件: B4 の判定・`startWork`／`swapWorkToOccluder`／`noteWorkHold`〔仮想時計で 120 秒積んでも枯渇しない／保持後は 30 秒で枯渇〕・`ore_hold_lost` の畳み・粘着の 3 経路・配線ピン・恒常ルールのピン）。`startWork`／`tickWork`／新規ヘルパーを main.js から抽出して実行する。`tools/validate.py` の 380 ブロックの直後に登録。
- 履歴バイト契約: `tools/regen_v0381_main_deltas.py`（雛形は 380）→ `tests/v0381_main_deltas.json`、`tests/v0381_main_normalize.mjs`（`normalize381Main`）。全経路テスト 6 件（advisor／v0355／v0356／v0357／v0359／v0363）の normalize 合成チェーンの先頭に追加。**デルタ JSON は regen の実行で生成する**（380 の main.js を第 1 引数に: `python3 tools/regen_v0381_main_deltas.py <380 の main.js> BP/scripts/main.js tests/v0381_main_deltas.json`）。
- 版ピンの追随: config／BP・RP manifest（header・modules・相互 dependencies）を 0.5.381 へ。現行版ピンを持つ既存テストを追随。`test_v0380_cave_ore_watch.mjs` は C5 の範囲を 380 ブロックまでに限定し C6 を追随。

## 壊していないこと

- SESSION-GOAL-GUARD-01・CAVE-YIELD-01・ORE-RESTART-LOOP-01・ORE-STICKY-01・ORE-CLUSTER-01・COLLECT-WORK-01 の既存経路と校正値（CAVE_ORE_STALL_MS=60000、RESTART_LOOP_MAX=5）は据え置き。
- セッションが鉱石目標を所有していない時の螺旋・ブランチは従来どおり動く。API 依存は変更なし。

## 既知の残り（次回ベンチで判定）

- 形B2（self_support の恒常化）は B3 見送りのため未対処。A1・B4 後に残るかを計測で確認する。out_of_reach の hold 累積は、**保持前**は B4-b で停滞信号から外れた。**保持後**（接近 arrived＋スラック内で 4.0〜5.0 の距離にいる間の out_of_reach）は従来どおり 30 秒枯渇に数える（保持成立後の仕組みは変えない方針）。
- B4 は移行側のみ。legacy（`CAVE_APPROACH.ENABLED=false` の切り戻し経路）は接近状態を持たないため作業発行の抑止は無い。
- legacy の portal 目標（接続口への移動）は粘着の対象外のまま。再走査が frontier を返して旧目標の鉱石を差し替える場合も 380 の契約のまま。
- `anchor_unconfirmed`／`exhaust_deferred_sweep`／B1 の型不一致で `st.goal=null` にしても接近要求を落とさない箇所は、次の目標で `goal_changed` の取消として現れる（目標が正当に終わった後の発火で、粘着の漏れではない）。区別のためのイベント理由の付け替えは今回行っていない。
