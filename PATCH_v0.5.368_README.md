# PATCH v0.5.368 — SUPPLY-01: 分類器に「材料が届く」ようにする（発見評価の供給と保証）

基点: 公式 v0.5.367（commit bdf756c）。版番号 0.5.368（config.js VERSION と
両 manifest の header／modules／双方向 dependencies／description を
[0,5,368] に統一。API 依存 "2.0.0"／"1.0.0-beta" と LIZE_DEBUG_ALL=false は維持）。

## 根拠

~/workspace/work-v367-analysis/ANALYSIS.md（ベンチ s367-a の実測分析）:

- 367 の分類器（detectCaveClassified）は正しく配布・実装されているが、
  系列全体（28 run）で分類器が候補区画を返した評価は一度も無かった。
- caveSessionDiscover の実行は降下を通して8回だけ。空洞への最接近（天井直上）
  でも起点セルが観測済み空気でなく分類器は入力を得られず、Bot が空洞内にいた
  約11秒間は評価自体が一度も実行されなかった。
- 根本は観測リクエスト（producer "cave-session"）の大半が UNKNOWN／
  work-budget／observations=0 で終わり、自分の現在セルすら観測空間に
  入らないこと。
- skip #1（open_to_sky）は legacy caveGate の出力で、J6 により分類器の
  適用外（仕様どおり）。本版では触っていない。

つまり問題は分類器そのものではなく、その手前の「評価の実行機会」と
「起点セルの観測」の2点である。本版は ANALYSIS §8 の ①②③ を実装する。

## 変更内容

### ① 評価試行の保証（ANALYSIS §8-1）

- `BP/scripts/cave_discovery_math.js`:
  - `createCaveDiscoveryState` に評価待ちの状態（evalPending／evalNotedAt／
    evalSawActive）を追加。
  - 純粋関数 `noteDiscoveryEvalPending`／`clearDiscoveryEval`／
    `discoveryEvalReady` を新設。見回しの完了は3形で判定する: 一巡して
    lastCompletedAt が進んだ／対象発見で lastFoundAt が進んで止まった／
    開始したのを見た後に active でなくなった。完了が観測できない場合の
    保険として、待ちが `CAVE_DISCOVERY_EVAL_FALLBACK_MS`（6000ms）を
    超えたら評価する（無期限に保留しない）。
- `BP/scripts/main.js`:
  - `tickCaveDiscoverySweep`: 節目で見回しを始めたら評価待ちを立てる。
    呼び出しのたびに見回しの完了を観測し、完了した最初の呼び出しで
    true を返す（発火は `cave:discovery_eval_due` EV に why 付きで残す）。
    戦略が移った／エピソードが始まったら評価待ちは畳む。
  - `tickCaveSession`: sweep の戻り値を `caveSessionDiscover` の
    `opts.force` へ配線（作業中は deferEntry と併せて渡す）。
  - `caveSessionDiscover`: `force` は RESCAN 間隔だけを飛ばす。
    caveCoolUntil（入洞判断の保留）は保証の対象外で従来どおり効く
    （保留は「発見したが入れなかった」判断の後だけに立つため、材料の
    評価機会の問題とは別）。

### ② 評価の可視化（ANALYSIS §8-2）

- `caveSessionDiscover` は、検出まで届いた評価のたびに
  `cave:discover_eval` EV を残す（カテゴリ間引きはしない。回数自体が
  証拠になる）。フィールド:
  - `origin`: 起点セルの観測状態（"air"＝観測済み空気／"solid"＝観測済みの
    非空気／"unknown"＝未観測／"no_space"＝観測空間自体が無い）
  - `originCell`: 起点セル座標
  - `compartments`: 分類器が見た区画数（分類器が無い経路では null）
  - `candidate`: 候補区画の対象可否（target／excluded／unknown、候補が
    無ければ null）
  - `flat`: flat 検出の理由カテゴリ
  - `forced`／`deferred`: 保証による評価か／作業中の保留評価か
  - `fp`: その評価で一人称記録できたセル数
- 観測空間が無く評価に届かなかった回（従来は無言の早期 return）も
  `origin: "no_space"` で同じ EV に残し、「評価したが材料なし」と
  「評価していない」を後から区別できるようにした。

### ③ 一人称の知識の確実な記録（ANALYSIS §8-3）

- `BP/scripts/perception_shadow.js`: `recordFirstPerson(bot, r, cells, tick)`
  を新設。リクエストキューも取得予算（work-budget）も経由せず、観測空間へ
  直接書き込む（`space.recordRay`、source は "first-person"）。世界は読まない
  （呼び出し側が一人称で知っている typeId を渡す）。書き込み量は呼び出し側が
  bounded に保つ（現在セル2＋掘削セルと6近傍で最大9セル／回）。
- `BP/scripts/main.js`:
  - `noteFirstPersonCells(bot, r, extra)`: 自分の足元・頭上セル（＋extra）の
    実 typeId を読み、観測空間へ記録する。読むのは本人が立っている／掘った
    セルそのものだけで、視野外の空間を推測で埋めることはしない。
  - `noteDugCellsFirstPerson(bot, r, loc)`: 掘ったセル＋6近傍を extra として
    渡す。掘削の完了点2か所へ配線した: tickWork の破壊完了（rememberExposedVein
    と同じ場所）と breakForPath の成功時。植え直し等でセルが戻っている場合は
    記録時点の実 typeId が入る（空気に化かさない）。
  - `caveSessionDiscover`: 検出の前に `noteFirstPersonCells` を呼び、起点セルが
    観測空間にあることを評価の前提として保証する。

## 設計判断

- 一人称記録は予算を「経由しない」が、無制限ではない。1回の呼び出しは
  最大9セルの put で、発生頻度は掘削完了と発見評価の頻度に bounded。
  358 の費用爆発（無制限の再走査）とは構造が違う。作業集合からの eviction は
  あり得るが、現在セルは評価のたびに記録し直すため起点の保証は保たれる。
- 見回しの「完了」は look_sweep_math の状態（lastCompletedAt／lastFoundAt／
  active）の観測で判定し、見回し基盤自体には手を入れていない。一般 feeder が
  始めた見回しの完了でも、評価待ちが立っていれば保証は発火する（観測の
  取り込みという目的は同じため）。
- 分類器の閾値（C1〜C6）は一切変更していない。材料を持つ評価がまだ一度も
  無いため、校正は材料が届いてから（段階5）の判断を維持する。
- legacy caveGate への分類器適用はしない（J6 の決定を維持）。渓谷エピソード
  （第2弾）も範囲外。

## テスト

- 新規 `tests/test_v0368_fixes.mjs`（12件、全合格）を validate.py へ登録:
  評価保証の状態機械（純粋核）／recordFirstPerson の即時記録・予算枯渇下での
  不落・無効セルと kill switch／noteFirstPersonCells・noteDugCellsFirstPerson
  の実関数＋実物 shadow／評価ごとの discover_eval EV と起点の保証（対照:
  記録なしでは origin=unknown・区画0）／no_space の計数／force が RESCAN だけを
  飛ばすこと／実空間を材料に分類器が候補区画（target）を返し入洞する全経路／
  見回し完了で force 評価が正確に1回発火すること（作業中は deferEntry と併立）／
  配線の文字列確認。
- main.js の履歴バイト契約: `tests/v0368_main_deltas.json`（デルタ13件、基点は
  367 main の SHA-256）＋ `tests/v0368_main_normalize.mjs` を新設し、チェーンを
  使う5テスト（v0356／v0357／v0359 paths、v0363_stage3、advisor_changing_actions）
  に normalize368Main を最内層で追加した。
- 版文字列ピンは現行版 assert のファイルのみ 367→368 へ付け替え（履歴ピンは
  不変）。あわせて、掘削フック2点の行挿入（main.js:1515／2080）でずれた
  cycle 系テストの絶対行ピン4ファイル（test_water_stamp_cyc2542、
  test_survey_wantat_progress_cyc2367、test_resteer_samekey_carry_cyc2634_a02
  の版ピン、test_sustain_2c1_cyc2639）を実測で +2 行へ付け替えた（意味は不変、
  注記に v0.5.368 付け替えと明記）。
  check_pin_drift.py: 567ピン、ドリフト0。
- tools/validate.py: 全合格（OK 件数は検証報告を参照）。
- 既知のフレーク（本版の変更とは無関係）: test_v0359_paths の
  「frontier through pump」サブテストは、360 の実測時間ベース適応制御に
  依存するため負荷時に間欠的に落ちる（open space で 600 tick 内に
  frontier_changed が出ない）。公式 367 ツリーでも単体10回中2回落ちることを
  実測で確認済みで、368 ツリーでも同率。本版の変更（recordFirstPerson の
  追加、一人称記録の配線）はこの経路に触れていない。validate 実行時に
  当たった場合は再実行で解消する類のもの。

## 未確認事項

- **BDS 実機での実効性は未確認**。Node 上の実関数・実物 shadow での契約は
  テストで確認したが、28レーン負荷下で (a) 見回し完了→force 評価が実際に
  発火するか、(b) 一人称記録で起点が観測済み空気になり分類器が区画を返すか、
  (c) 意図的洞窟（ex_cave_happy）で cave:found／入洞／cave:collect まで届くかは、
  ベンチの受け入れ計測で初めて分かる。特に見回しの前進は一般 feeder
  （危険・落下で抑制される経路）に載っているため、抑制が続く地形では
  FALLBACK（6秒）経由の評価が主になる可能性がある。
- 一人称記録の費用（put の eviction 走査）は Node では問題にならなかったが、
  BDS の実費用は未測定（360 の教訓どおり Node の費用は BDS を保証しない）。
  ただし書き込み量は1回最大9セルで、pump の時間クレジットの外にある点は
  受け入れ計測で producer_cost と合わせて見ること。
- 掘削露出の記録は tickWork と breakForPath の完了点に限った。他の破壊経路
  （設置物の回収など）は対象外（洞窟発見の材料としては掘削経路で足りる想定。
  実測で不足が見えたら広げる）。
