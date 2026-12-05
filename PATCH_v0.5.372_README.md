# v0.5.372 SUPPORT-RESTORE-01 / ORE-HOLD-SIGNAL-01 / EPISODE-HOLD-01 / WORK-EVENT-01

基点: v0.5.371（commit 0d135aa）。根拠: work-v371-collect/ANALYSIS.md（ベンチ s371-c の実測分析）。

## 実測で確定していた問題

洞窟エピソードが初めてフルに回り、鉱石が帰属して鉱石目標も立った（床鉄 goal #1、天井鉄 goal #2）が、掘る実行に至らず帰還した。機構は2件:

- goal #1: 作業対象が鉱石でなく隣の床の石へ差し替わり、その石は Bot の足元セルの真下＝自分の支持セルだった。掘削ゲートは self_support で永久 hold し、逃げ道（tunnel 再評価）は miningStand 拦截の後段にあって到達しない。Bot は立ち位置まで 0.58 の位置から30秒間動かず、汎用の hold 上限（30秒）だけが出口になり、枯渇の ban は主対象の鉱石へ及んだ。副因として、洞窟側の停滞降格（60秒）は work hold（30秒）より長く構造的に発火不能だった。
- goal #2: 立って約3秒後に GatherSession の zero-attempt 会計（zeros[0]=3、うち2件は入洞前の降下で積まれていた）が戦略を洞窟→移動へ回し、strategy_changed でエピソードが終了した。作業は一度も作られなかった。併せて ledger の exposure は上限256に飽和しており、進捗シグナルが構造的にゼロになりやすかった。

## F1（SUPPORT-RESTORE-01）: self_support の永久化を断ち、ban を詰まった対象へ倒す

方式は分析の案B（主対象への即時復帰）を主とし、ban の倒し先変更と再選出の遮断を対にした。

- `restoreWorkToMain`（main.js 新設）: tickWork で掘削ゲートが `hold / self_support` を返し、かつ作業に主対象（w.main）があり現対象と別セルの場合、miningStand 拦截より手前で作業を主対象へ即座に戻す。支持セルを掘る作業は意味を持たず、戻し先は別セルなので同じ判定にはならない（本 run の実位置では鉱石が直接 dig 判定になることをテストで再現）。進捗は stash 経由で保持し、hold 累計は持ち越さない。
- 復帰の予算: 同一主対象への復帰は 2 分間に 3 回まで。差し替え→支持化が反復する形では予算を使い切り、通常の hold 経路（30秒枯渇）へ落とす（無限ループにしない）。
- ban の倒し先: noteWorkHold の枯渇時、ban 対象を主対象（w.main）から実際に詰まった作業対象（w 自身）へ変更した。理由: cycle0832 F5 は「主対象を選び直すループを断つ」ために主対象を ban したが、s371-c では詰まったのは差し替え先の石であり、掘るべき鉱石まで 60 秒 ban されて再選択が歪んだ。詰まった対象の再選出は次の遮断で断つため、主対象を巻き込む必要はない。主対象自身が作業対象の場合は従来どおり主対象が ban される。なお溶岩隣接ガード（120秒・主対象）の ban は安全側の理由が別にあるため据え置き。
- 再選出の遮断: startWork の canBreak（resolveWorkAccess の先掘り候補評価）と swapWorkToOccluder の入口に workBan 照合を追加し、ban 中のセルは先掘り候補・差し替え先に選ばない。

## F2（ORE-HOLD-SIGNAL-01）: work:hold_exhausted を洞窟側の停滞信号として受ける

- noteWorkHold は枯渇時に `r.lastWorkHoldExhausted`（詰まったセル・主対象キー・typeId・時刻）を残す。
- caveOreStallTick は、現在の鉱石目標の主対象キーと一致し、その目標の停滞観測開始以降に発火した記録があれば、距離時計を即時満了として扱い即降格する（skip 登録・rejectCaveOre・作業の畳みは既存の降格経路と同一）。理由は `ore_hold_exhausted` として cave:skip に残る（距離時計による降格は従来どおり `ore_stalled`）。
- CAVE_ORE_STALL_MS（60秒）の校正値は据え置き。正当な到達困難ケースの距離停滞の検出は従来どおりで、変えたのは「作業層が既に30秒で見切った事実」を洞窟側が受け取る配線だけ。
- 停滞評価の常時化: tickCaveSession の caveOreStallTick 呼び出しを r.work の有無に依らない位置へ移した。従来は作業がある間だけの評価で、hold 枯渇で作業が畳まれた直後の信号は洞窟側へ届かなかった。

## F3（EPISODE-HOLD-01）: エピソード開放中は戦略回転をエピソードに譲る

- GatherSession に実行時状態 `episodeOpen` を追加（保存スナップショットには含めない）。main の tickGatherSupervisor が毎 tick `r.cave` の有無を写す。
- closeAttempt は、戦略0かつエピソード開放中の zero attempt では zeros[0] を加算しない（streak はリセットもせず保持する）。エピソードは自前の完遂判定（caveCompletion: frontier 枯渇＋鉱石の取り尽くし）を持ち、終了時に通常会計が保持された streak から再開する。進捗のある attempt は従来どおり streak を消す。戦略1・2の会計は不変。
- exposure の飽和への対処（**本版では実施しない**）: 理由は2つ。(1) 分析 §4-F3 併記自身が「台帳側の数え方と seen 集合の分離が望ましいが、F3 より大きい変更なので別件とする」と範囲を区切っている。(2) seen 集合の「初回だけ数える・上限で止まる」意味論は段階2の契約テスト（test_v0361_stage2: "exposure and advance are first observations only, bounded and epoch guarded"）がピン留めしている確定仕様であり、FIFO 追い出し等で変えると二重数えを許す意味論変更になる。s371-c の実害（エピソード途中の戦略回転）は上記の回転抑止で断ち、飽和そのものは「台帳と seen の分離」という別件のまま残す。

## F4（WORK-EVENT-01）: 記録の追加

- 作業生成イベント `work:start`（eventLog）: startWork の通常生成（kind=work）・先掘り生成（kind=dig_first）、swapWorkToOccluder の差し替え（kind=swap）、F1 の復帰（kind=restore_main）。対象セル・typeId・主対象・via を残す。s371-c では生成経路が記録に無く、支持セルへの差し替えが startWork 由来か swap 由来か判別できなかった。
- diag の材料: miningStand 拦截の approach 中も `r.lastDigHold` を why="approach" で更新する（従来は approach の30秒間、lastDigHold が古いまま残り判別材料にならなかった）。身体歩行ステータスは既存の r.simMove が diag に既出のため追加なし。F1 の復帰時も lastDigHold（why=self_support）を更新する。
- 再走査の ores 一覧: caveSessionExplore の再走査で目標が変わった際、cave:goal の EV フィールドにその時点の ores 一覧（座標）を残す。s371-c では再選択で近い鉱石が外れた理由が再走査結果の記録に無く判別できなかった。

## テスト

- 新規 tests/test_v0372_fixes.mjs（9件）: エピソード保持（回転抑止・streak 保持・再開・進捗リセット・他戦略不変）、exposure の段階2契約を本版で維持することの確認、配線ピン、支持セルの復帰→鉱石の掘削進行、復帰予算と主対象なしの negative、枯渇 ban の対象（詰まった石のみ・鉱石は ban されない・ban 中セルへの差し替え拒否）、work:start の3生成経路、hold 信号による即降格（古い記録・別主対象では発火しない・距離時計の単独動作）。
- 既存テストの付け替え: test_v0365_fixes の停滞評価ピン（F2 の常時化に伴う配線形の更新）、行番号ピン3ファイル（test_water_stamp_cyc2542 / test_survey_wantat_progress_cyc2367 / test_sustain_2c1_cyc2639、main.js への +30 行挿入分）、validate.py の a06-03 stash census（復帰も差替確定点として stash を使うため 2/3 → 3/4）。
- main.js の変更は tests/v0372_main_deltas.json + v0372_main_normalize.mjs でピン留めし、全体経路テスト5件の normalize 合成へ 372 層を追加した。
- 版ピンの再留め: config VERSION と manifest 版を参照する既存テスト群を 0.5.372 へ更新（従来の版上げと同手順）。

## 残した未解決事項（分析 §2.5 の残り）

- 最後の 0.58 ブロックを身体が詰めなかった層の特定は未完。F4 の lastDigHold（approach）と既存の simMove で次回計測から判別可能になる見込みで、本版では歩行層自体には触れていない。
- 再選択で近い鉱石が外れた理由（区画の切り分け変化か観測記録の変化か）も未確定。F4 の ores 一覧で次回計測から判別可能になる。
