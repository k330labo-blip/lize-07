# PATCH README — v0.5.363 統合（段階3「洞窟の縦切り」＋相談の提案実行拡張）

基点: 公式 v0.5.362（commit 5d28a9c）。いずれも基点 361 で validate 全合格済みの
2パッケージを 362 の上へ積んだ統合版。作業ツリー: `~/workspace/work-v363int/tree`。
公式ツリー・公開リポジトリには触れていない。.mcaddon は組み立てていない（検証と公開は親の担当）。

## 統合した内容

### 1. 再設計 段階3「洞窟の縦切り」（出典: work-v363/tree、PATCH_stage3_README.md）
- 採取セッションの戦略を `['cave','relocate','branchmine']` の3戦略へ拡張し、洞窟探索を
  セッション戦略として接続（`tickCaveSession`）。洞窟完遂は stall と分離し `exhaustStrategy` で前進。
- 非準拠点1: 洞窟検出を観測空間経由（`detectCaveObserved`）へ置換。frontier は
  unvisited / blocked / acquisition-incomplete を区別し、走査打ち切りを枯渇と言わない。
- 非準拠点9: 入洞判定の敵数を同一 tick 走査で LOS を通過した敵だけ（`visibleHostileCount`）へ置換。
- 洞窟記憶を world_memory の `caves` マップへ永続化（入口・訪問回数・枯渇印・回収数）。
- セッション経路では caveLimits（時計）と範囲制限を使わず、`caveCompletion`
  （frontier 枯渇＋露出鉱石の取り尽くし）で終了判定。
- 帰路は検証済み経由点グラフ（`cave_route_math.js` 新設）: 点は到着した時だけ消え、
  失敗辺は BFS 迂回、全失敗時は理由つき安全 suspend。
- 変更ファイル: main.js / cave_explore.js / gather_session.js / perception_shadow.js /
  world_memory.js / autonomy/world_memory.js（BP とバイト一致で同期）＋ cave_route_math.js 新設。

### 2. 相談の提案実行に「対象を変える行動」を追加（出典: work-advisor-actions/tree、PATCH_advisor_actions_README.md）
- place_torch（松明を置く）/ tend_furnace（かまどの手入れ）/ clear_path（道を塞ぐ物を取り除く）の
  3種を提案・実行の対象に追加。実行は既存経路（placeTorch / moveItems / breakForPath）のみ。
- 安全契約は従来どおり（所有者の明示確認・advisorSafety の全 tick 監視・他タスクとの調停・
  「やめて」で停止・段階ごとの打ち切り）。
- 変更ファイル: main.js / local_action_proposal.js / local_advisor.js / advisor_action.js。

## 移植方法と競合の処理

- **main.js は単純上書きせず3方向マージ**（`git merge-file`、祖先=361 main）で実施:
  362 main へ advisor 差分を先に、続いて段階3差分を重ねた。競合 0 件。
  バイト数の検算も一致（advisor 差分 +5,934B、段階3差分 +13,070B は各パッケージの
  361 比差分と完全一致）。村人狩りの変更（L692 付近）はそのまま保持されている。
- **正規化層は3層合成に再構成**し、各層のデルタ JSON を新しい基線で再生成した
  （生成時に復元結果が基線とバイト一致＋SHA-256 一致を検証済み）:
  - `v0363_main_deltas.json`: 基線 = 362+advisor の main（SHA-256 d9c841d7…）、差分5件
    （段階3の差分そのもの。内容は元の v0363 差分と同一で、座標だけが新基線のもの）。
  - `advisor_actions_main_deltas.json`: 基線 = 公式 362 の main（SHA-256 977c7bc1…）、差分3件。
  - `v0361_main_deltas.json` は 362 のものを無変更で使用（362 main → 359 バイト列）。
  - 全体経路テストの呼び出しは `normalize361Main(normalizeAdvisorActionsMain(normalize363Main(main)))`
    の合成へ更新（test_v0356_paths / test_v0357_paths / test_v0359_paths）。
  - test_advisor_changing_actions のピン層自己ガードは、統合後の main には段階3差分も載るため
    「段階3層を戻してから advisor 層を戻す」形へ最小限の調整をした（アサート内容は不変）。
  - test_v0363_stage3 のデルタ往復テストは、戻し先の基線が「362+advisor の main」に変わった
    ことに合わせテスト名とコメントのみ更新（アサート内容は不変）。
- **validate.py**: 362 版を基に、advisor の登録ブロック（test_advisor_changing_actions）と
  段階3の登録ブロック（test_v0363_stage3）を各パッケージの元の相対位置へ挿入した。
  登録の確認済み（validate 内で両テストとも実行され合格）。
- **test_v0361_stage2.mjs** は段階3版（3戦略契約）を採用。362 では未変更だったファイル。
- **autonomy/order_parser.js の不整合を発見・是正（362 側の既存問題）**:
  公式ツリー（companion-bot）の `autonomy/order_parser.js` が 362 の検証済み内容と異なっており
  （BP 側とバイト不一致の古い副本のまま）、この状態では validate の両系統一致チェックが
  11件落ちる。原因は 362 公開時の同期でルート直下の autonomy/ が対象外だったことと見られる。
  本ツリーでは検証済み 362（verify-v362/tree）の副本を採用し、BP とバイト一致を回復した。
  **公開時はルート直下 autonomy/ も同期対象に含めること。** なお .mcaddon は BP/RP のみで
  構成されるため、配布済み 362 のアドオン自体には影響しない。

## 版上げ（0.5.362 → 0.5.363）

- BP/scripts/config.js の VERSION、BP/RP 両 manifest の header／modules／双方向
  dependencies の version と description の版表記を [0,5,363] / 0.5.363 へ統一。
  API 依存は "@minecraft/server": "2.0.0"、"@minecraft/server-gametest": "1.0.0-beta" を維持。
  LIZE_DEBUG_ALL = false を維持。
- 版文字列ピンの付け替え: **19ファイル・45箇所**（いずれも現行版を assert するピンのみ。
  内訳は config VERSION の文字列ピンと、test_v0354/355/356_paths の manifest 配列ピン
  [0,5,362]→[0,5,363] 等）。履歴ラベルとしての版表記（v0361_main_normalize の
  「v0.5.362: 村人狩りデルタ」注記など）は変更していない。

## ピンの付け替え内訳

| 種別 | 件数 | 内容 |
|---|---|---|
| 版文字列ピン | 19ファイル 45箇所 | 上記 |
| main.js デルタピン（段階3層） | 差分5件を再生成 | 基線を 362+advisor main へ付け替え。差分の内容は元の段階3差分と同一 |
| main.js デルタピン（advisor層） | 差分3件を再生成 | 基線を公式 362 main へ付け替え。差分の内容は元の advisor 差分と同一 |
| 文字列断片ピン（check_pin_drift 対象 567件） | 付け替えなし | **ドリフト 0** |
| 行番号ピン | 付け替えなし | advisor 挿入（L8541）と段階3挿入（L9262）で後段の行番号は変わるが、行番号ピンのあるテストは全て validate で合格したため付け替え不要だった |

## テスト・検証結果

- **validate: 全合格（終了コード0、OK 1,869 / FAIL 0）**。362 の 1,867 件 + 新規登録2件
  （段階3・相談拡張）と一致。実施ログ: `~/workspace/work-v363int/validate2.log`。
  ※ 初回実行はランタイム再起動で中断され、部分ログ（OK 649・全合格行なし）は無効として
  破棄し再実行した。2回目は order_parser 副本の不整合（上記）で11件＋v0359 の
  タイムアウト1件（単体では 0.7 秒で合格する一過性の負荷）が落ち、副本是正後に
  3回目で全合格を確認した。
- check_pin_drift.py: 567件・**ドリフト 0**（最終ツリーで再確認済み）。
- 個別テスト: test_v0363_stage3 **17/17**、test_advisor_changing_actions **34/34**、
  test_v0361_stage2 10/10、test_villager_hunt 13/13、test_v0356_paths 9/9、
  test_v0357_paths 6/6、test_v0359_paths 9/9。
- main.js 構文チェック合格。統合後の main.js は 1,255,154 バイト、SHA-256 face0017…。

## 未確認事項（BDS 実測でしか分からない点）

段階3（出典 README の7件をそのまま引き継ぐ）:
1. 観測空間の蓄積速度: 洞窟内で shadow の視線サンプリング（適応レベルで間引かれる）が
   detectCaveObserved の必要範囲をどれだけ速く満たすか。特に適応レベル3では方向が1本に
   減るため、発見・frontier 解消が遅れる可能性がある。
2. `r.scan` の敵走査が例外で途中終了した tick では losIds が部分集合になり、
   visibleHostileCount が過小になる。その tick の入洞可否への影響（実質は次の再走査で回復）。
3. 帰路の上り辺で reachAssist を「失敗した tick にだけ呼ぶ」方式が、実際の掘削・積み上げ
   継続と噛み合うか（legacy の帰還は reachAssist を使っていない）。
4. 洞窟内での bodies.walkTo の段差・落下挙動と、経由点グラフの辺種別（drop/climb）の
   実地形での一致率。縦穴を落ちた場合の帰還成功率。
5. 枯渇印の入口一致判定は「入口セルから24ブロック以内」の近接ヒューリスティクス。
   同じ洞窟に別入口から再入洞するケース・隣接する別洞窟を誤って避けるケースの有無。
6. 監督の費用: detectCaveObserved は Map 読みのみで新規取得を発生させないが、
   shadowObserve("cave-session") の enqueue が増やすサンプリング費用と TPS への影響。
7. 完了判定の実地形での挙動: 大規模洞窟で frontier が acquisition-incomplete のまま
   解消しない場合、attempt の stall（K=3）で戦略が回る想定だが、校正は段階5の範囲。

相談拡張（出典 README の3件をそのまま引き継ぐ）:
1. place_torch: 主人のそばへ歩いた位置の明るさ（自分の位置基準）で判定されるため、
   主人の足元が暗くても自分の位置が明るいと NOT_DARK で置かない場合がある。
2. tend_furnace: かまどコンテナへの moveItems がスロット1（燃料）へ狙いどおり入るかは
   世話機能と同じ経路だが実機未確認。
3. clear_path: 身体の破壊完了判定は「セルが air になったか」の再読で見る。
   破壊完了までの実時間は実機依存（24秒の打ち切りあり）。
- 3行動とも、ベンチの相談シナリオでの実測は未実施（本版の計測で確認する）。

統合固有:
- 段階3と相談拡張はどちらも BDS 未実測のまま統合されている。本版のベンチ計測が
  両者の初の実機確認になる。
