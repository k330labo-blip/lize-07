# PATCH v0.5.362: 村人狩猟（HUNT-VILLAGER-01）の統合

- 基点: 公式 v0.5.361（commit 5f4c50b）
- 内容: 村人狩りパッケージ（基点 359 で実装・検証済み、PATCH_villager_hunt_README.md）を
  361 の現行コードへ移植し、版番号を 0.5.362 へ上げた統合版
- 決定: 2026-12-05 記号指示「村人も狩れるようにする」
- 担当: 移植・ピン付け替え・検証まで（本作業）。公式ツリーへの統合・.mcaddon 組み立て・
  公開は親の独立検証ゲートが担う

## 移植内容（村人狩りの変更そのもの）

不成立の原因と実装の詳細は元の PATCH_villager_hunt_README.md が正。要点のみ再掲する。

- `BP/scripts/main.js`（走査）: 村人分岐で、ゾンビ村人を除く村人を家畜と同じ条件
  （視野内は `scan.animals`、視野外でも LOS が通る16ブロック以内は `scan.animalsLos`）で
  狩猟候補プールへ入れる。行商人（`minecraft:wandering_trader`）と行商人のラマ
  （`minecraft:trader_llama`）の分岐を新設し同条件でプールへ入れる。どちらも機会
  （opportunities）には入れないため、指示の無い村人を襲うことはない。表示用の従来記録
  （nearVillage / villagerCand）は不変
- `BP/scripts/hunt_math.js`: `huntTypeMatches(target, typeId)` を新設し、
  `minecraft:villager` ⇔ `minecraft:villager_v2` を同一種として照合（ゾンビ村人は別種）。
  `nearestEntityOfType` と `huntKillCounts` の種別照合をこれへ差し替え
- `BP/scripts/order_parser.js` / `autonomy/order_parser.js`: ENTITY_DEFS に行商人
  （wandering_trader）と行商人のラマ（trader_llama）を追加し、両系統をバイト一致で同期
- `BP/scripts/item_names.js`: EXTRA に `villager_v2: "村人"` を追加

## 361 との競合とその処理

- **main.js**: 361 の段階2で大きく変わっていた（359 比で差分513行）が、村人狩りの変更箇所
  （エンティティ走査の村人分岐、359 の L691 相当）は 361 でもバイト単位で同一だった。
  そのため単純上書きはせず、当該1行の差し替え＋行商人分岐1行の挿入だけを 361 の現行
  main.js（L691-692）へ適用した。361 公式との差分はこの2行のみであることを diff で確認済み
- **hunt_math.js / item_names.js / order_parser.js / autonomy/order_parser.js**: 361 公式が
  359 基点とバイト一致だったため、村人狩り版をそのまま採用した（差分は村人狩りの変更のみ
  であることを基点 359 との diff で確認済み）

## 版上げ

- `BP/scripts/config.js` の VERSION を "0.5.362" へ
- BP/RP 両 manifest の header / modules / 双方向 dependencies の version を [0,5,362] へ、
  description の版表記を v0.5.362 へ（変更フィールドが版関係のみであることを JSON 比較で確認）
- API 依存は "@minecraft/server": "2.0.0" と "@minecraft/server-gametest": "1.0.0-beta" を維持。
  LIZE_DEBUG_ALL = false も維持

## ピンの付け替え（合計の内訳）

1. **版文字列ピン: 19ファイル**（従来の版上げ作法どおり、現行版を assert するピンのみ）
   - VERSION 文字列ピン 14件（cyc 系テスト群＋test_survey_wantat_progress_cyc2367）
   - test_v0352_paths / test_v0353_paths / test_v0354_paths / test_v0355_paths /
     test_v0356_paths の VERSION ピンと manifest [0,5,361]→[0,5,362] ピン
   - test_resteer_samekey_carry_cyc2634_a02 は正規表現形のピン（`0\.5\.361`）も含めて付け替え
2. **行番号ピン: 3ファイル 14箇所**（main.js への行商人分岐1行挿入に伴う +1、
   従来の作法どおり履歴コメント `// HUNT-VILLAGER-01 付け替え (+1行: 行商人分岐挿入)` 付き）
   - tests/test_water_stamp_cyc2542.mjs: 2箇所（3446→3447、5212→5213）
   - tests/test_survey_wantat_progress_cyc2367.mjs: 8箇所（L3108→3109、L3179→3180（3 assert）、
     L3136→3137、L5400→5401、L5401→5402、done/partial 行 L3194/L3195→L3195/L3196）
   - tests/test_sustain_2c1_cyc2639.mjs: 4箇所（mainLines[7183]→[7184]、[7210]/[7211]→[7211]/[7212]、
     [7135]→[7136]、併記メッセージの行番号も +1）
3. **main.js デルタピン（tests/v0361_main_deltas.json）: 既存68件中52件のオフセット／行番号を
   シフト（+921バイト）し、村人狩りの2行分を新規デルタとして2件追加（計70件）**
   - 361 の正規化機構（reviewed deltas を差し戻して 359 バイト列へ戻し SHA-256 照合する形）は
     そのまま維持され、362 の main.js も同じ 359 ハッシュへ正規化できることを複製実装で検証済み
   - tests/v0361_main_normalize.mjs のヘッダに 362 デルタ追加の注記を追記
4. **ITEM-NAME-JP 件数ピン（tools/validate.py 内）: 259 → 261**
   （villager_v2 の表示名追加に伴う。test_item_names_jp の実測 261 passed と一致）

check_pin_drift.py（567ピン）は付け替え前後とも **ドリフト 0**。

## validate.py への登録

- 村人狩りの登録ブロックを validate.py 末尾付近（v0.5.361 stage2/P3 ブロックの後、
  集計 print の前）に追加: `tests/test_villager_hunt.mjs` を subprocess 実行し
  「村人狩猟テスト」として check する。361 で増えたテストとの競合はない

## 検証結果

- ピンドリフト: 0（567ピン照合）
- 新規テスト tests/test_villager_hunt.mjs: 13/13（受理: 村人・個数つき・行商人・ラマ／
  mission 構築／種別照合／選出／討伐計上／表示名／main 配線ピン）
- 付け替え対象の既存テスト: 全て合格（test_water_stamp_cyc2542 9/9、
  test_survey_wantat_progress_cyc2367 15/15、test_sustain_2c1_cyc2639 33/33、
  test_v0352_paths 225/225、test_v0353_paths 333/333、test_v0354_paths 39/39、
  test_v0355_paths 10/10、test_v0356_paths 9/9、test_v0357_paths 6/6、
  test_v0359_paths 9/9、test_resteer_samekey_carry_cyc2634_a02 18/18、
  ITEM-NAME-JP 261/261、361 系テスト jp1/p1/p3/p4/stage2・360・358 も全て合格）
- validate: **全合格（終了コード 0、OK 1,867 / FAIL 0）**（361 の 1,866 から +1 は
  村人狩猟テストの登録分）

## BDS 未確認事項

- 本変更の最終確認はベンチでの村人狩猟シナリオ実測（受理→追跡→討伐→報告の一連と、
  逃げる村人への追いつき、ゴーレム反撃下での継続）が担う。Node 検証は経路の成立までで、
  実機の挙動（特に villager_v2 の実 typeId と逃走速度に対する追跡の成否）は未確認
- 村人の保持範囲は dangerR（敵対モブと同じ）まで。遠方の村人を直接指名して探しに行く
  探索範囲の拡大はしていない（元のパッケージの仕様どおり）
- 段階2（361）の BDS 実測観点（監督の費用・world DP の容量等）は本統合では変わらないが、
  362 としてのベンチ計測は未実施
