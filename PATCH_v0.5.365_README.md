# PATCH v0.5.365 — CAVE-YIELD-01（洞窟で収量が付かない問題の修正）

基点: 公式 v0.5.364（commit 6be44a8）。分析の正: `~/workspace/work-cave-yield/ANALYSIS.md`。
段階3（v0.5.363）の初回実測 s363-a で、完全な洞窟エピソード2件が入洞→探索→帰還まで完走した一方、
洞窟の収穫を数える唯一の EV キー `cave:collect` が系列全体で 0 件だった件への修正。
（`cave:ore:*` というキーは製品のどこからも発火しない。収穫の計数は `cave:collect` のみ。）

## 変更内容

### 修正1: 鉱石集合の限定（`BP/scripts/cave_explore.js` `detectCaveObserved`）
- 鉱石の登録を「非 own セル（洞窟側の空気）への隣接」に限定した。自分の坑道・階段セル（own）に
  隣接するだけの鉱石は洞窟の目標に入らない（坑道掘り leg の機会集合に属する）。
- 登録する鉱石には露出元の非 own 空気セルを `via: {x,y,z}` として持たせた。
- 根拠（a00）: 坑道脇の岩盤内の石炭 (7,52,5) が洞窟の目標に選ばれ、エピソードを塞いだ。

### 修正2: 鉱石目標の停滞降格（`BP/scripts/main.js`）
- 新規 `caveOreStallTick(bot, r, now)` と校正値 `CAVE_ORE_STALL_MS = 60000`。
  進捗 = 目標セル中心への距離が 0.5 以上縮んだこと。60 秒進捗が無ければ降格する:
  `st.skip[gk]=true`、`cave:skip` に `session ore_stalled <gk> <秒>s` を記録、
  `rejectCaveOre`（作業 ban 300 秒）も併用し、`st.goal` を外す。
  作業中（r.work）の対象がその鉱石そのものなら作業も畳む。
- `tickCaveSession` の早期 return を分割: r.work 中は洞窟セッションの判断はしないが、
  停滞時計の評価だけは行う（早期 return の全面撤廃はしていない）。
- `caveSessionExplore` の回収計数ブロック直後にも停滞評価を置き、降格時は
  `{found:false, detail:{state:"unknown", via:"cave_skip"}}` を返して再走査・完遂判定へ進める。
- `r.caveS` の生成に `oreStall: null` を追加。

### 修正3: work の無音固着への番犬（新規 `BP/scripts/work_stall_math.js` + `main.js`）
- 純粋核 `noteWorkProgress(state, obs, now)`: 進捗 = 残量 `left` の減少／作業者の
  1 ブロック以上の移動／対象の変更（新規）。上限 `WORK_STALL_LIMIT_MS = 90000`
  （既存の上限類: 作業 hold 枯渇 30s・workBan 60s・洞窟の鉱石停滞 60s と桁を揃えた校正値）。
- `tickWorkStallWatchdog(bot, owner, r)` を本体ループの常時経路（TAKEBAN ブロックと同一行）から
  呼ぶ。発火時: `noteFail "work:stall_watchdog"`、`r.lastBreak` に `reason:"WORK_STALLED"` を記録し
  commit、主対象を作業 ban（既定 60 秒）へ載せ、`r.work` / `r.workHoldLeg` を畳む。
- **固着の機構自体は未確認**のため、機構の推測に基づく変更はしていない（検出と解放のみ）。

### 修正4: 空判定の是正（`BP/scripts/cave_explore.js` `detectCaveObserved`）
- sky 列を3分類に変更: 全て観測済み空気→ `sky`（開けている証拠）／観測済み非空気を含む→
  `skyCeil`（天井の証拠）／非空気は無いが未観測を含む→ `skyUnknown`。
- 棄却条件: `skyUnknown > sky && skyCeil * 2 < skyCols` のとき `why = "sky_unknown ..."` で
  cave=false（入洞の根拠不足としての棄却であり、「洞窟が無い」とは言わない。UNKNOWN ≠ ABSENT）。
- 戻り値と `empty` に `skyCeil` / `skyUnknown` / `skyCols` を追加。
- 根拠（a03）: 地表の浅い窪み（高さ2・鉱石0）が、上空の未観測を「開けていない」側へ倒す
  非対称性のために洞窟として通っていた。

### 修正5: 帰還完了の近接判定（`BP/scripts/main.js` `caveSessionReturn`）
- feet と入口（floor）の各軸差が全て ≤2 なら、経由点グラフの最終辺の到達を要求せず帰還完了とし、
  既存の done 側の処理（枯渇印・戦略の使い切り等）へ合流させる。ログには `near_entry=1` を付ける。
- 根拠（a03）: 入口から水平0・垂直1の位置で1段登り失敗により blocked → 安全停止になっていた。

## 版上げとピンの付け替え
- `BP/scripts/config.js` の `VERSION` を `0.5.365` へ。`BP/manifest.json` / `RP/manifest.json` の
  header／modules／双方向 dependencies／description を `[0,5,365]` に統一。
  API 依存 `"@minecraft/server": "2.0.0"`、`"@minecraft/server-gametest": "1.0.0-beta"`、
  `LIZE_DEBUG_ALL=false` は維持。
- 版文字列ピン（現行版 assert のみ 364→365 へ付け替え）: 計19ファイル。
  - config VERSION assert: test_goap_2c_audit_cyc2631_a01 / test_inspect_move_ttl_cyc2637_a02 /
    test_inspect_need2_cyc2640_a03 / test_phase2_h1_baseline_cyc2621_a02 /
    test_pickup_actflicker_cyc2637_a03 / test_pickup_ban_clock_cyc2633_a03 /
    test_pickup_segloss_cyc2640_a04 / test_r06_wholepath_cyc2579 / test_reach_a03_03_cyc2604 /
    test_reach_audit_cyc2639 / test_rest_noexit_cyc2580 / test_resteer_samekey_carry_cyc2634_a02 /
    test_survey_wantat_progress_cyc2367 / test_sustain_suspend_exit_cyc2640_a02
  - config＋manifest ピン: test_v0352_paths / test_v0353_paths / test_v0354_paths /
    test_v0355_paths / test_v0356_paths
  - 履歴ピンは付け替えていない（test_v0364_fixes、v0364_main_deltas.json、main.js 内の
    v0.5.364 コメント、PATCH_v0.5.*_README.md 群）。
- 行番号ピンは付け替えていない: 番犬の呼び出しは既存行への同一行追記、import は洞窟セクション
  （9160行台）への追加とし、9160行より前では正味の行数を変えていない。行番号ピンの3テスト
  （test_sustain_2c1_cyc2639 / test_water_stamp_cyc2542 / test_survey_wantat_progress_cyc2367）は
  個別再実行で全合格を確認した。

## 正規化層（main.js 全体経路テスト）
- `tests/v0365_main_deltas.json`（基点 0.5.364、main.js ハッシュ
  f18b3d80bfd4b78945cda50d529ad30730cee5233fe0c60d43accbd429fb592a、デルタ8件）と
  `tests/v0365_main_normalize.mjs` を新設。
- 合成チェーンを使う5ファイル（test_v0356_paths / test_v0357_paths / test_v0359_paths /
  test_advisor_changing_actions / test_v0363_stage3）で `normalize365Main` を最内層に追加し、
  365→364→363→advisor→361 の順で巻き戻せることを維持した。

## テスト結果
- 新規 `tests/test_v0365_fixes.mjs`（13件、全合格）を `tools/validate.py` へ登録した。観点:
  - own セル隣接のみの鉱石が目標に入らない／非 own 隣接では `via` 付きで登録される
  - 停滞した鉱石目標が skip＋理由つきで降格され、その作業も畳まれる／frontier 目標と帰還相では発火しない
  - sky_unknown 支配の窪み（開放ピット）が棄却される／天井の証拠がある場合は洞窟として通る／
    証明済みの開放は従来どおり open_to_sky で棄却される
  - 番犬の純粋関数: 進捗（残量減少・移動・対象変更・残量増=新規）でリセットされ、上限超過でのみ発火する
  - 番犬の実関数: 固着した作業が理由記録＋作業 ban つきで解放される
  - 帰還の近接完了: 入口から全軸2以内では最終辺を要求せず完了する／遠い場合は経路歩行を継続する
- `check_pin_drift.py`: pins checked 567, drift 0。
- validate.py: **全合格（OK 1,871件／FAIL 0、終了コード0）**。364 の OK 1,870 から +1 は
  本テスト登録分。版整合チェック（config VERSION・両 manifest・main.js 看板の v0.5.365 一致）も合格。
  チェーンを使う全体経路テスト（356／357／359／advisor／段階3）と行番号ピンの3テストは
  個別再実行でも全合格を確認済み。

## 未確認事項
- **正常系は依然として実機未発生**: 「洞窟内で観測した露出鉱石を取りに行って回収する」
  （`cave:collect` が付く）流れは s363-a でも発生しておらず、本修正でも Node テストの範囲では
  証明できない。既知の洞窟がある地形での意図的な再現 run が必要。
- work 固着の機構自体は未確認（番犬は検出と解放のみ。原因の特定は実機ログ待ち）。
- 深岩盤帯での螺旋段時間（364 の分析で段10〜13秒の予測）も未検証のまま。
- 本候補ツリーでは .mcaddon を組み立てていない（検証と公開は親側で実施）。
