# v0.5.380 パッチノート（ore_stalled の観測埋め＋目標の粘着性＋降格のクラスタ集約）

基点: v0.5.379。根拠: 379 の chosen→collect 落ちの実測内訳（~/workspace/work-v380-analysis/ANALYSIS.md、84 run / 154 goal）と、コード調査（CODE_INVESTIGATION.md）。

## 根本問題（分析で確定したものだけ）

chosen のあった 28 run / 83 goal が collect に届かず、通常 run では降格 3 種（ore_stalled 18 / goal_unreachable 11 / ore_hold_exhausted 7）が 78%。例外 run（s379-c c27）は目標の往復（churn）。

- ore_stalled の判定入力は距離だけ（進捗 0.5 縮小・60 秒）。**作業側で何が起きたかは EV に無く、機構は証跡から確定できない**（観測の欠落）→ 推測の修正は入れず、まず観測を埋める（VIS-380）
- work:start が同一セルへ 47/49 回反復する亜型は、作業が無言で落とされ再発行されている（コードから確定）
- 再走査は到達済み・作業中の目標でも 4 秒境界で差し替え、差し替え時の記録が無い（goal_changed が全 84 run で 1 件）
- 降格・ban・giveUps 集約はセル単位で、隣セルの即再選択と、単一クラスタによる giveUps の使い切りを防げない

## 修正

- **VIS-380**: 降格イベント cave:skip（ore_stalled / ore_hold_exhausted / work_restart_loop）に降格時点のスナップショットを載せる: `workStarts`（goal セル／主対象への work:start 回数）・`cellStarts`・`dropWhy`（tickWork の無言 drop 2 箇所＝危険接近 `danger` / typeId 不一致 `type_mismatch` の理由別カウンタ）・`workLeft`（r.work があれば対象セルと left、無ければ null）・`gateWhy`（evaluateDig の action/why 内訳）・`bodyBreak`（r.bodyActionStats の goal 期間中の増分）・`distMin`/`distNow`・`tickWorkRuns`。カウンタは goal（セル）単位で開始時にリセットし、スナップショットは降格にだけ載せる（毎 tick は出さない）。集計は純粋核 `cave_ore_watch_math.js`
- **ORE-RESTART-LOOP-01**: 同一 goal・同一セルへの work:start が 5 回を超えたら（校正値 `ORE_WATCH.RESTART_LOOP_MAX`＝成功 40 件の最大 2 回の 2 倍超）`work:restart_loop` を 1 回記録し、次の停滞見張りで reason=`work_restart_loop` として即降格（既存の st.skip＋rejectCaveOre 経路。60 秒を待たない）。先掘り・差し替え（主対象が goal だがセルは別）は数えない
- **ORE-STICKY-01**: 再走査（移行側 caveSessionExploreA・legacy caveSessionExplore）で、接近中（apReq running）または到達保持中（arrived かつ oreHoldValid）の鉱石目標は、別の鉱石が選ばれても保つ（`cave:goal_keep`）。差し替える場合は `approach:cancelled`（reason=goal_changed、from/to、src=cave_rescan）を必ず残す。legacy は cave_goal スロットで同じ判定
- **ORE-CLUSTER-01**: 降格の見送りを、直近の再走査が観測済みと報告した同種鉱石の 26 近傍連結成分（上限 64）へ広げる（skip＋作業 ban 300 秒。rejectCaveOre は目標セルだけ＝oreRouteFailures を水増ししない）。未観測セルは含めない・新しい走査は足さない
- **ORE-UNREACH-AGG-01**: goal_unreachable（移行側 caveGiveUp・legacy の ore give_up）を、クラスタ単位の到達不能台帳へ記録。有効な間は目標選択・完遂判定に skip として合成する。失効は TTL（300 秒）または根拠署名（クラスタの 6 近傍のうち観測済みの数）の変化。giveUps の加算・UNREACH-ABORT の打ち切り判定は従来どおり（同じクラスタの隣セルが再選択されないので、1 クラスタが giveUps を使い切らない）。cave:skip に `cluster`（セル数）を追加

## 変更の範囲

- main.js: 既存行への行内追記と末尾ブロックの追記のみ（既存行の増減なし＝379 までの絶対行番号ピンは動かない）。新規ヘルパーは `typeof` ガード付きで呼ぶ（抽出実行するテストは従来の動作に落ちる）
- 新規 `BP/scripts/cave_ore_watch_math.js`（純粋核）。CAVE_ORE_STALL_MS（60 秒）・hold 枯渇の信号・接近核は無変更

## テストと版ピン

- 新規テスト `tests/test_v0380_cave_ore_watch.mjs`（25 件: 純粋核 9・main の実関数を抽出した統合 10・配線/不変条件の静的ピン 6）を validate に登録
- main.js の 380 デルタピン（`tests/v0380_main_deltas.json`＋`v0380_main_normalize.mjs`、再生成は `tools/regen_v0380_main_deltas.py`）を追加し、全経路テスト 6 件（0355/0356/0357/0359/0363/advisor_changing_actions）へ合成を拡張。版ピンは 19 ファイルを追随
- デルタ JSON の `changes` は再生成で埋める（baseline = 379 の main.js、sha256 e0530c14…c32abb）

## 既知の残り（次回ベンチで判定）

- ore_stalled の支配因（(a) 無言 drop 反復 / (b) tickWork 未駆動 / (c) ゲート点滅 / その他）は、380 の VIS-380 の降格スナップショットで一意に振り分けてから修正する
- 粘着性の効果（churn の消滅）は c27 型の再現が必要。保持中の鉱石は既存の停滞見張り（接近 60 秒・到達後 ore_stalled）が上限になる
