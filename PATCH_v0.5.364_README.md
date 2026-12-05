# PATCH v0.5.364 — 螺旋降下の短縮（SPIRAL-SPEED-01 案A+案B）／ドロップなし種別の狩猟完了（HUNT-NODROP-01）

基点: 公式 v0.5.363（main.js SHA-256 `face00178a26348b2fe27bf9b8febdf1528ec6928cd5062ffed1ee2c10f27286`）。
本ツリーは候補版であり、公式ツリー・公開リポジトリには触れていない。.mcaddon は組み立てていない（検証・公開は親の担当）。

## 修正1: SPIRAL-SPEED-01 — 螺旋降下の短縮（案A＋案B）

根拠は `~/workspace/work-spiral-analysis/ANALYSIS.md`（ベンチ実測: 段サイクルは道具によらず 8.0 秒。主体は脳周期 1.0 秒への量子化と、セルごとのモデル側カウントダウン）。

- **案A（digAt の掘削ペース ×3→×4）**: `main.js` の `digAt` で、モデル側カウントダウン `tickWork` の同期呼び出しを 3 回から 4 回へ。硬さ 4 のセルはカウントダウン完了と実破壊の開始が同一の脳周期に収まる。`tickWork` は作業が無い場合に安全に no-op を返すため、余分な呼び出しは無害。前方掘り（坑道）も同じ `digAt` を使うため、坑道掘りも同時に速くなる（分析の想定どおり）。
- **案B（st.k 前進と locateK 再同期の競合解消）**、`tickBranchMine` 内 5 か所:
  1. 入口ガード: 螺旋自身の段移動（`excWalk.reason === "branch_advance"` かつ現行 leg の降下螺旋）の歩行中だけ早期 return を外し、次段セルの掘削を歩行と重ねる。それ以外の歩行中は従来どおり待つ。
  2. 完了の事前判定: 歩行中は `lk0 >= tot0` でも完了へ落とさない（前方掘りが歩行を上書きするため）。
  3. 再同期: 歩行中（flyingB）は `lk = st.k` として巻き戻しを抑止し、既知螺旋の再利用・再アンカーも抑止する。
  4. 完了分岐: 最終段への歩行中は完了させず、現在位置を目標にして歩行を終える。
  5. 移動発行ガード: 歩行中は掘削の先行のみ行い、移動の再発行と `st.k` の前進は着地後の tick で行う（`excWalk` を上書きしない）。
- 周期モデル（分析 §2 の積み上げ）での見込み: 旧形 8 周期/段 → 案A のみ 5 → 案B のみ 7 → **A+B で 4 周期/段（≒4 秒）**。構造上の床は 4〜5 秒。
- **削っていないもの**: 掘削ゲート（露出・視線・距離）、溶岩ガード（LAVA-SAFETY-01）、割れ確認（typeId 変化検出）、移動前ゲート判定、頭上→足元の掘削順序。案C（workHardOf の変更）と案D（脳の間引き解除）は不採用で、両者の定義行が無変更であることを新規テストで固定した。

## 修正2: HUNT-NODROP-01 — ドロップなし種別の狩猟完了

ベンチ実測（s362-a）で判明した仕様の穴の修正。村人・行商人はドロップを持たないため、討伐に成功しても回収レグが「落とし物を見つけられず中断しました」で終わり、ミッションが完了にならなかった。

- **実データでの確認**: ベンチサーバーのバニラ BP のルートテーブル（`loot_tables/entities/`、84 ファイル）に villager・wandering_trader は存在せず、両種とも `minecraft:loot` コンポーネントを持たない → ドロップなし。行商人のラマの実体定義は `loot_tables/entities/llama.json`（leather 0–2）を参照 → **ドロップ持ちのため対象外**（従来どおり回収で数える）。
- **明示定義**: `BP/scripts/hunt_math.js` に `HUNT_NO_DROP_TYPES = ["minecraft:villager", "minecraft:wandering_trader"]` と `huntHasNoDrops(typeId)` を追加（既存の `huntTypeMatches` 経由で villager_v2 も一致、zombie_villager は不一致）。推測で対象を広げていない。
- **main.js の配線 3 か所**:
  - `huntRecovered`: 対象がドロップなし種別なら進捗は討伐数そのもの（mission の measure は `have = min(huntRecovered, kills)` のため、ステップが討伐で完了する）。
  - `tickHuntPickup`: 対象がドロップなし種別なら回収フェーズ自体に入らない（「落とし物を見つけられず中断」の経路を構造的に無くす）。
  - `doDeliver`: hunt ミッションかつ対象がドロップなし種別なら、渡す物が無い 0 個の移送を失敗にせず納品完了として扱う（拠点入庫の経路も同じ入口でカバー）。
- ドロップのある種別（牛・行商人のラマ等）の従来動作（討伐→回収→完了、回収できなければ従来どおり中断）は変更していない。新規テストで回帰を確認済み。

## 版上げ

- `BP/scripts/config.js` の VERSION を `0.5.364` へ。BP/RP 両 manifest の description と全ての版配列（header／modules／双方向 dependencies）を `[0,5,364]` に統一。API 依存 `@minecraft/server: "2.0.0"`、`@minecraft/server-gametest: "1.0.0-beta"`、`LIZE_DEBUG_ALL = false` は維持。

## ピンの付け替え内訳

- **版文字列ピン: 19 ファイル・45 箇所**（363 の付け替えと同数・同対象。config の VERSION を assert するテスト群）。
- **行番号ピン: 3 ファイル・5 箇所**（main.js が +14 行になったため、いずれも注記に「v0.5.364 付け替え +14行」を追加）:
  - `test_water_stamp_cyc2542`: 見切り条件行 5213 → 5227
  - `test_survey_wantat_progress_cyc2367`: requestSurvey 呼び出し元 5401/5402 → 5415/5416（ラベルも実値へ是正）
  - `test_sustain_2c1_cyc2639`: 7137 → 7151、7185 → 7199、7212 → 7226
- **関数ハッシュピン: 1 件**（`test_v0355_paths` の tickHuntPickup。HUNT-NODROP-01 の早期 return 追加による意図した変更のため新ハッシュへ付け替え）。
- **近接窓ピン: 1 件**（`test_kure_give_cyc2517` の doDeliver→order.give の正規表現窓 600 → 1000 文字。入口ゲート追加で give 分岐までの距離が伸びたため。意図は不変）。
- **形状ピン: 1 件**（`test_fix_v0520b` の B1「歩いている間は次の判断を待つ」。案B で螺旋の段移動だけが例外になったため、新しい入口形へ付け替え、ラベルに例外を明記）。
- **正規化層（364 層）を新設**: `tests/v0364_main_deltas.json`（基線 0.5.363 の SHA-256 を記録、変更 10 件）＋ `tests/v0364_main_normalize.mjs`。全体経路テストの合成は `normalize361Main(normalizeAdvisorActionsMain(normalize363Main(normalize364Main(main))))` の 4 層になった（接続先: test_v0356_paths／test_v0357_paths／test_v0359_paths／test_v0363_stage3／test_advisor_changing_actions）。
- **test_v0357_paths のテスト A の中間 assert を最小限更新**: 案A（×4 化）により前方掘りでも足元セル（硬さ 4）が同じ判断 tick 内に掘り切れるようになったため、旧形の中間状態（work が pending・歩行未発行→2 回目の呼び出しで完了）の assert を、新しいペーシング（頭/足元とも掘削済み・歩行発行済み）へ置き換えた。テスト全体の契約（到達→掘削→安全な歩行／pending work は前進しない）は維持し、理由をテスト内に明記した。

## テスト結果

- 新規テスト `tests/test_v0364_fixes.mjs`（validate.py へ登録済み）: **50 passed, 0 failed**。
  - 螺旋: 静的形状（×4・案B の 5 か所・安全側の不変）、周期モデル（旧形 8／案A 5／案B 7／実装 4 周期）。
  - 狩猟: 定義の単体 assert、村人（villager_v2 の討伐で完了・回収に入らない・納品完了）、行商人（2 体で完了）、ラマと牛の従来動作の回帰（回収で数える／回収不能なら従来どおり `drop_not_observed` で中断）。
- 付け替え対象の個別再実行: test_kure_give_cyc2517 32/32、test_water_stamp_cyc2542 9/9、test_survey_wantat 15/15、test_sustain_2c1 33/33、test_v0355_paths 10/10、test_fix_v0520b 24/24、test_v0357_paths 6/6、test_v0359_paths 9/9、test_v0363_stage3 17/17、test_advisor_changing_actions 34/34。
- `check_pin_drift.py`: **pins checked: 567, drift: 0**（編集前・編集後とも）。
- `python3 -u tools/validate.py < /dev/null`: **全合格（OK 1,870 件／FAIL 0、終了コード 0）**。363 の 1,869 件から +1 は新規テストの登録分。

## 変更ファイル一覧

- 本体: `BP/scripts/main.js`、`BP/scripts/hunt_math.js`、`BP/scripts/config.js`、`BP/manifest.json`、`RP/manifest.json`
- 新規: `tests/test_v0364_fixes.mjs`、`tests/v0364_main_deltas.json`、`tests/v0364_main_normalize.mjs`
- テストの付け替え・接続: 版文字列 19 ファイル、行番号・ハッシュ・窓・形状ピン 6 ファイル（上記）、合成チェーン接続 5 ファイル（test_v0356_paths／test_v0357_paths／test_v0359_paths／test_v0363_stage3／test_advisor_changing_actions。うち test_v0357_paths はテスト A の中間 assert 更新を含む）
- `tools/validate.py`: 新規テストの登録ブロックを追加
- autonomy/ 副本: hunt_math.js・main.js の副本は BP/scripts のみに存在するため同期対象なし（ツリー直下 autonomy/ は無変更で公式と一致）

## 未確認事項（実機・BDS での最終確認が必要）

- **螺旋の実段時間**: 4 周期/段（≒4 秒）は周期モデル上の見込み。BDS 実測（石ツルハシ／鉄ツルハシの段サイクル）が最終確認。前方掘り（坑道）の速度向上も同便で確認できる。
- **深岩盤帯の段時間**: 硬さ 6 の帯では段 10〜13 秒（旧形）→ 短縮後も相対的に長い見込みで、未検証（分析時のベンチ 2 run とも石帯のみだった）。
- **ドロップなし種別の完了フロー**: Node モックでは村人・行商人の討伐→完了を通しで確認済みだが、BDS の村人狩猟シナリオ（s362-b 系）の再測が最終確認。特に「承知しました」受理から報告までの全経路と、ゴーレム反撃下での継続は未検証のまま。
- 案B の歩行重ねは、段移動の歩行がキャンセル・割り込みされた場合の再同期に locateK の通常経路が残る設計だが、その実挙動（割り込み直後の段位置の復旧）は BDS でのみ確認できる。
