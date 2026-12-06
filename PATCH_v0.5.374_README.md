# v0.5.374 UNREACH-ABORT-01 / FRONTIER-FLOOR-01 / SESSION-EXIT-SUPPRESS-01 / VIS-374

基点: v0.5.373。根拠: work-v372-goal-loop/ANALYSIS.md（ベンチ s372-f 有効 run の時系列分析）。

## 実測で確定していた問題

s372-f の「鉱石目標が立った」run の実態は鉱石目標ではなく frontier 目標の循環だった:

- 帰属した2鉱石は天然の銅鉱石で、注文（鉄）の対象外のため useful=0 で目標化されず、作業は一度も生成されなかった。
- 認定・入洞は自掘坑道を上昇中に空洞の碗（y25〜29）の約10セル上方で起きた状態遷移で、歩ける部分への物理的な降下は無かった。frontier セルは足場のない空中セルで到達できず、15秒の停滞見張り → give_up → 1セル blocked 化のサイクルが frontier 472件を相手に回り続けた。セッション経路に時計上限はなく、372 の戦略回転抑止でセッション側の出口も無かったため、エピソードは run の tick 上限まで終わらなかった。
- 随伴現象: tunnel:exit の空転が153回。抑止条件（caveOwnsMiningMove）が legacy の帰還経路（r.caveReturnMove）を必須とするため、セッションエピソード中は出口処理が止まらず、r.target の上書きと移動所有権の競合が起きていた。
- 373 の変更（入洞保留・即枯渇の緩和）はこの機構に触れていないため、373 でも同型の循環は起こりうる状態だった。

## 1. UNREACH-ABORT-01: 到達不能の集約によるエピソードの打ち切り（主対処）

- caveSessionExplore に「到達（frontier_reached）も収穫（collect）も無いまま frontier の give_up が連続した回数」のカウンタ（cs.giveUps）を持ち、閾値で帰還へ倒す（doneWhy="frontier_unreachable"）。caveCompletion の意味論は変えず、呼び出し側の打ち切りとして足した。
- 数える対象: reachAssist の give_up（frontier）と、walkTo が unavailable / climb_budget を返した形の両方。どちらも当該セルを cs.blocked へ確定記録する「到達不能」の判定であり、現在位置の問題を示す点で同質。鉱石目標の give_up は数えない（鉱石側には停滞降格の機構が別にある）。
- リセット: frontier への到達（walkTo arrived）と鉱石の収穫（collect）が1件でもあればカウンタを 0 に戻す。進捗のあるエピソードは打ち切りに届かない。
- 閾値 3（CAVE_GIVEUP_ABORT.MAX、判定は純粋関数 caveGiveUpAbortDue）の根拠: give_up 1サイクルは停滞見張り（REACH.STALL_MS 15秒）+ 再走査で約15〜17秒かかる。1〜2回の連続は単発の変なセル（地形の端・一時的な経路不良）で起こりうるが、blocked 化で候補から外した後も近い候補が連続で到達不能なのは、セル側ではなく現在位置そのものが歩ける部分にいない形（s372-f の実測形）であり、3回連続（≈45〜50秒・進捗ゼロ）で位置の問題と判定する。
- 枯渇印（markCaveExhausted）は付けない。区画自体が尽きたのではなく今の位置から届かなかっただけであり、再訪可能性は従来どおり残す。戦略の使い切り（exhaustStrategy）の対象にもしない。

## 2. FRONTIER-FLOOR-01: 入洞位置の幾何への対処（分析 §6 の2案のうち小さい方）

分析の2案のうち、**frontier 目標の選択で経路が引けるセルを優先する案の系**を選んだ。選定理由:

- もう一案（帰還用に記録した道の最下点まで移動してから探索を始める）は、移動そのものの追加を伴い、その移動自体が同じ到達可能性の問題に直面する（記録した道は入洞位置までの自掘坑道であり、その最下点が区画の歩ける部分にある保証がない）。変更範囲も移動・帰還の両経路に及ぶ。
- こちらは目標選択の並べ替えだけで、移動経路を新設しない。s372-f の失敗形は「到達できない空中セルが近い順に選ばれ続けた」ことであり、選択側で直下に床のあるセルを先に選べば、歩ける部分の frontier から消化が進み、区画の残りへも歩行で広がっていける。

実装: nextGoalObserved に任意の opts.belowIdAt（セル直下の観測 typeId を返す関数。UNKNOWN は null）を追加し、直下が観測済みの固体（空気でも液体でもない）の frontier を、同じ試行回数の中では優先する。呼び出し側（caveSessionExplore）は観測空間（observedAt）をそのまま渡す。

- 優先は並べ替えのみで、床を確認できないセルを候補から外すことはしない（UNKNOWN を「床が無い」とは扱わない。直下が未観測のセルは従来の並びに残る）。
- 試行回数（attempts）の回転が最優先である点は従来どおり。床優先は同じ試行回数の中でのみ効く。
- opts を渡さない呼び出し（従来の呼び出し方）では従来どおりの並びになる。

## 3. SESSION-EXIT-SUPPRESS-01: tunnel:exit のエピソード中抑止

- caveOwnsMiningMove の対象をセッションエピソードにも広げた: r.caveS があり phase が "explore" で、洞窟状態がセッション由来（cave.session）かつミッションが一致する間は、洞窟側が移動を所有するものとして exitTunnelIfNeeded の呼び出しを抑止する。
- 帰還フェーズ（phase="return"）は対象外。帰還は caveSessionReturn が駆動し、そちらとの競合は今回の実測形ではない。
- breadcrumb の記録自体は帰還に必要なので触っていない。変えたのは呼び出し側の抑止条件だけ。

## 4. VIS-374: 記録の追加（分析 §7）

- **帰属鉱石の typeId・via・own**: cave:found（セッション発見）と cave:goal（目標変更時）の EV に oreList を追加した。形式は `x,y,z:typeId:via=x,y,z:own=0|1`（整形は caveOreFieldList）。従来は座標だけで、帰属した鉱石が注文対象か（wantOre との照合）も、坑道脇の鉱石の帰属境界（via が自掘セルだったか）も台帳で判別できなかった（s372-f の2鉱石が天然の銅であることは座標だけでは分からない）。own は帰属に使ったのと同じ自掘セル集合（caveOwnCells）で判定する。検出側の登録規則では via は非 own の空気に限るため、own=0 が並ぶこと自体が規則の実施記録になる。既存の ores フィールド（座標一覧）は 372 の契約としてそのまま残した。
- **tunnel:exit_start の r.target**: 開始時点の r.target（セル座標、無ければ null）をメッセージに追加した。開始条件（r.target が6セル以上先）を満たした target の供給元は、s372-f では記録が無く特定できなかった。
- **useful=0 エピソードの区別**: 入洞時点で注文対象の鉱石がゼロだったかをエピソード状態（cs.noUseful）に残し、終了記録（cave:return の session done）の why に `:no_useful` を付けて区別できるようにした。あわせて終了時点の blocked 件数と give_up 連続数も EV フィールドに残す。内部の why 比較（枯渇印・戦略の使い切り）は従来どおり cs.doneWhy の生値で行い、表示側だけを変えている。

## テスト

- 新規 tests/test_v0374_fixes.mjs（11件）: 打ち切り判定（閾値）、床優先（belowIdAt あり・なし・UNKNOWN・試行回数の優先・液体は床でない）、配線ピン、caveOreFieldList の整形、caveSessionExplore の抽出実行（give_up 3回連続で打ち切り・2回では閉じない、walkTo unavailable も数える、到達でリセット、収穫でリセット）、caveOwnsMiningMove の抽出実行（セッション探索中は所有・帰還フェーズと非セッションでは広げない・legacy は不変）、caveSessionDiscover の抽出実行（入洞時に noUseful と giveUps=0 が記録されること、found の oreList）。
- main.js の変更は tests/v0374_main_deltas.json + v0374_main_normalize.mjs でピン留めし、全体経路テスト5件の normalize 合成へ 374 層を追加した。
- 旧テストのバインド保守: test_v0366_fixes / test_v0367_fixes / test_v0368_fixes / test_v0370_fixes / test_v0371_fixes / test_v0373_fixes の抽出実行（caveSessionDiscover / caveSessionExplore）に新ヘルパー caveOreFieldList を追加した（意図・期待値は不変）。
- 版ピンの再留め: config VERSION と manifest 版を参照する既存テスト群を 0.5.374 へ更新（従来の版上げと同手順）。

## 残した未解決事項

- 分析 §6-4 の「useful=0 での入洞自体の抑止」は設計判断が要るため本版では入れていない。useful=0 のエピソードは存続し、本版の打ち切り（修正1）と終了記録の区別（修正4）で扱う。
- frontier の到達不能が「現在位置が歩ける部分にいない」形のまま3回で打ち切られた場合、再訪は同じ入洞位置から始まるため同型になりうる。入洞位置そのものの改善（分析 §6-2 の大きい方の案: 帰還用に記録した道の最下点など区画内の到達可能なセルまで移動してから探索を始める）は、移動経路の追加を伴うため別件として残す。本版の床優先（修正2）で、入洞位置が区画の歩ける部分に届いている形では到達不能そのものが減る見込み。
- exit_start の r.target の供給元の特定は、本版で記録を足したため次回の実測から可能になる（本版では未特定のまま）。
- exposure 飽和は従来どおり別件（段階2契約のため本版でも対処せず）。
