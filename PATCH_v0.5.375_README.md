# v0.5.375 SESSION-GOAL-GUARD-01 / FRONTIER-STALL-01 / VIS-375

基点: v0.5.374。根拠: work-v373b-collect/ANALYSIS.md（ベンチ s373-b idx2 の時系列分析）。

## 実測で確定していた問題

s373-b idx2 には洞窟エピソードが2つあり、cave:collect=0 はその複合だった:

- 第1エピソード: 鉱石目標は実際に鉱石そのもの（石炭 (14,27,5)、useful=1）だったが、作業は一度も生成されなかった。目標が通常採掘の shouldTunnel → tickTunnel に流れ、水平距離 8.75>6 のため「足跡をたどって地上へ戻る」規則が tunnelExiting を立て、exit_rejoin → 登り迂回（beginClimbDetour）が r.cave を無言で消去した（入洞の約4秒後）。以後 Bot は158秒かけて地表まで登り、セッションは凍結した。371-c で目標が成立したのは幾何が近く startWork に直行したためで、距離がある洞窟内鉱石は常にこの経路に入る構造だった。374 の出口抑止は破壊チェーンの開始を防ぐが、tickTunnel が tunnelExiting を立てること自体は残っており、「登頂はしないがセッションが凍る」形になり得た。
- 第2エピソード: frontier 目標の到達不能が続いた後、最後の目標では到達も give_up も出ないまま約5,600 tick 停滞して run の上限で終わった。frontier 目標には鉱石目標の caveOreStallTick に相当する停滞の見張りが無く、reachAssist が "working" を返し続ける形ではセッション側に打ち切る材料が無かった。
- どちらのエピソードも cave:return を出さずに終わり、終了理由を製品の記録から読めなかった（run 全体で cave:return は0件）。

## 1. SESSION-GOAL-GUARD-01: 経路の保護（主対処）

- 判定は新設の純粋関数 caveSessionOwnsGoal(r, loc): 洞窟セッションが目標を所有している（r.caveS があり、洞窟状態がセッション由来で、探索フェーズ）間、その目標がセッションの現在の鉱石目標（st.goal）そのものである場合に所有とみなす。所有の条件は 374 で入れた caveOwnsMiningMove のセッション条項と整合させ、そこへ目標の一致を加えた。
- 振り分け側の遮断: applyDirective の work 分岐で、セッション所有の鉱石目標は shouldTunnel の判定対象から外し、下の通常経路（startWork → tickWork、371-c で実績のある経路）へ落とす。届かない距離では r.target が目標セルになり、通常の接近移動で近づいてから作業が生成される。
- 二重の守り: tickTunnel の冒頭でも同じ判定を行い、所有中の目標では坑道規則（特に hd>6 の「地上へ戻って真上から掘る」）を発動させず、目標へ寄るだけに留める。これで tickTunnel の他の呼び出し元から流れても tunnelExiting は立たない。
- 呼び出しは typeof ガード付き（抽出実行のテスト環境で関数が無い場合は従来動作へ倒れる。本番では常時定義されている）。

## 2. FRONTIER-STALL-01: frontier 目標の停滞見張り

- 鉱石目標の caveOreStallTick と同型の見張り caveFrontierStallTick を新設した: 進捗 = 目標セルへの距離が 0.5 以上縮んだこと。距離の進捗が無いまま上限を超えたら、その目標を blocked 化（理由 "stall"）して見送り、次の目標へ進める。
- 評価位置は鉱石側と同じく tickCaveSession の作業チェック前（r.work の有無に依らず毎 tick 評価する）。reachAssist が掘削作業を作っている間も見張りは効く。
- 見送りは 374 の集約打ち切りカウンタ（cs.giveUps）にも数える。到達・収穫でのリセットは従来どおりで、見送りが3回連続すれば doneWhy="frontier_unreachable" で帰還へ倒れる（give_up の連続と合算される）。
- 閾値 CAVE_FRONTIER_STALL_MS = 60,000 の根拠: 鉱石目標の CAVE_ORE_STALL_MS と同値・同型に置いた。reachAssist 自身の停滞見張りは15秒だが、掘削待ちや経路の再計算で "working" を返し続ける形では発火しないことが実測で分かっている（第2エピソードの最後の目標は約280秒停滞した）。60秒はその4倍で、距離の進捗が本当に無い形だけを拾う桁であり、鉱石側で実績のある校正値と揃えることで、エピソードが上限まで凍結しないことを両目標で同じ水準に保つ。見送りの上限は集約打ち切り（3回）で別途有界。

## 3. VIS-375: 記録の追加（分析 §4-4 の指定）

- **cave:goal の EV へ目標自体の種別と座標**: 目標変更時の EV フィールドに kind と typeId と cell（目標自体のもの）を追加した。373 では種別は DEBUG 行にしか無く、EV だけでは鉱石目標か frontier 目標か区別が付かなかった（374 で oreList に帰属鉱石の typeId は入ったが、目標自体は対象外だった）。
- **cave:goal の EV へ有用鉱石の候補内訳（VIS-375B、s374-b 分析の追加指定）**: oreChoice フィールドに、発行時点で帰属済みの有用鉱石（caveWantOre を満たすもの）全件について「座標:状態:距離」を残す。状態は nextGoalObserved の選択規則（有用かつ skip でない鉱石があれば最寄りを必ず選ぶ）に基づく4分類: chosen（この鉱石が目標になった）／skipped（st.skip に入っていて候補から外れた。外れた理由自体はその時点の cave:skip = ore_stalled / ore_hold_exhausted / goal_unreachable が正）／farther（別の鉱石が目標で距離で負けた。距離を併記するので優先順位の比較を証跡で再現できる）／not_goal（有用で skip でもないのに目標が鉱石でない。選択規則上は起きないはずで、出たら選択の不整合を示す印）。s374-b では「注文対象の鉄が帰属したのに鉱石目標が一度も立たなかった」件を EV から追えなかったため、この内訳で次回は発行時点の候補状態を直接読める。
- **全ての終了経路で cave:return + 理由**: noteCaveEpisodeEnd を新設し、帰還経路を通らずにエピソードが畳まれる経路へ接続した: 登り迂回（beginClimbDetour、why=climb_detour）、採取セッションの終了・保留（tickCaveSession、why=gather_inactive）、鉱石 leg の打ち切り・段階切替（tickOreLegBudget、why=ore_leg_stop / ore_leg_switch）、鉱石探索の枯渇・場所切替（stopOreSearch / relocateOreSearch、why=ore_search_exhausted / ore_relocate）。帰還で正常に閉じた場合は r.caveS 自体が消えているため二重にはならず、複数経路が重なっても endNoted で1回だけ残す。あわせて帰還経路の blocked 終了（帰路の辺が残っていない）でも doneWhy を残すようにした。
- **tunnelExiting を立てた理由**: セットする3経路（出口処理の開始 why=tunnel_exit、tickTunnel の遠方規則 why=tick_tunnel_far、相談の経路確認 why=advisor_inspect_route）で、実行状態 r.tunnelExitingWhy と EV（tunnel:exiting_set）の両方に理由を残す。374 で exit_start の target は記録されるようになったが、tickTunnel 起点のセットは対象外だった。

## テスト

- 新規 tests/test_v0375_fixes.mjs（10件）: caveSessionOwnsGoal の抽出実行（所有の成立・frontier/別セル/帰還フェーズ/非セッションの除外）、配線ピン、caveFrontierStallTick の抽出実行（60秒での見送りと blocked 化・集約カウンタへの加算、距離の前進でのリセット、3回連続での打ち切り、鉱石目標と帰還フェーズの対象外）、tickCaveSession の配線（見張りの戻り値がそのまま返る）、noteCaveEpisodeEnd の抽出実行（1回だけ・非セッションでは残さない）、beginClimbDetour の抽出実行（畳む前に終了が残る）、caveOreChoiceSummary の抽出実行（chosen / skipped / farther / not_goal の分類と、有用鉱石が無ければ null）。
- main.js の変更は tests/v0375_main_deltas.json + v0375_main_normalize.mjs でピン留めし、全体経路テスト5件の normalize 合成へ 375 層を追加した。
- 旧テストのバインド保守: test_v0366_fixes / test_v0368_fixes / test_v0371_fixes の tickCaveSession 抽出実行へ caveFrontierStallTick / noteCaveEpisodeEnd のモックを追加、test_v0367_fixes / test_v0373_fixes / test_v0374_fixes の caveSessionExplore 抽出実行へ caveOreChoiceSummary の抽出を追加（いずれも意図・期待値は不変）。
- 行ピンの付け替え: test_survey_wantat_progress_cyc2367 の requestSurvey 呼び出し行、test_water_stamp_cyc2542 の打刻行・見切り条件行、test_sustain_2c1_cyc2639 のブランチ/露天掘り/中止条件の行（いずれも +1行: tickTunnel へのガード挿入分）。
- 版ピンの再留め: config VERSION と manifest 版を参照する既存テスト群を 0.5.375 へ更新（従来の版上げと同手順）。

## 残した未解決事項

- 374 で残した「入洞位置そのものの改善」（帰還用に記録した道の最下点など区画内の到達可能なセルまで移動してから探索を始める案）は本版でも別件のまま。本版の見張りと打ち切りで、到達できない位置にいてもエピソードは有界時間で閉じるようになった。
- useful=0 での入洞自体の抑止は 374 に引き続き入れていない（設計判断待ち）。useful=0 のエピソードは終了記録の区別（:no_useful）で追える。
- clearOreSearchMovement のような bot を受け取らない一括消去は、それを呼ぶ側（stopOreSearch）で記録してから消す形にした。bot を持たない経路から直接消去された場合は、洞窟状態自体が消えているため終了記録は残せない。
- frontier 目標に対する reachAssist の working 内訳（掘削中／経路探索中／待ちの理由）の記録は未追加。停滞の見張り自体は距離の進捗だけで判定するため、この内訳が無くても見送りは機能する（内訳は次の分析材料として残る）。
- exposure 飽和は従来どおり別件（段階2契約のため本版でも対処せず）。
