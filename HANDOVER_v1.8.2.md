# LIZE v1.8.2 & Probe N v1.8.2 引き継ぎ書

## 1. 変更ファイル一覧

### LIZE 本体 (`baritone/`)
- `BP/scripts/config.js` — `VERSION = "1.8.2"`
- `BP/manifest.json`, `RP/manifest.json` — バージョン `[1, 8, 2]` へ更新
- `BP/scripts/lize_nav/blocks.js` — `NON_SUFFOCATING_EXACT_RE` に `portal|end_portal|end_gateway` を追加 (1-1)
- `BP/scripts/lize_nav/los.js` — `scanRayFanSlice` に `opts.wantGravel` 対応を追加 (1-5)
- `BP/scripts/lize_core/trackers.js` — `isBareHandTraverseBlock(typeId)` を追加 (1-2-1)
- `BP/scripts/lize_core/combat.js` — `jumpAttack` 撤去、エンダーマン未交戦時 `hpRatio >= 0.7` 条件、低 HP 逃走対象からエンダーマン除外 (2-5)
- `BP/scripts/lize_core/task_runner.js` — `FoodChain` が `hpRatio < 0.45` かつ食料所持時にネザー含め優先度 55 を返すよう更新 (2-5)
- `BP/scripts/lize_core/catalog.js` — `portalFrameCells` / `portalInnerCells` を `axis: "z"` 対応 (P2)
- `BP/scripts/lize_core/nether_tasks.js` — ネザー `allowDig: true`、探索目標 Y>=33 固定、装備喪失時の `"ネザー撤退"`、帰還ポータル `enterPortalCell`、エンダーマン `hpRatio >= 0.7` (1-2-2, 2-1, 2-2, 2-3, 2-5)
- `BP/scripts/lize_core/tasks.js` — 地下前燃料ゲート、木燃料フォールバック (`preferWoodFuel`)、源泉溶岩優先＋`lavaTarget` 30秒保持、砂利置き直し (`flint_gravel_cycle`)・視認砂利共有、水探索浮上を `stepStripMine` `stair_up` へ置換 (1-3, 1-4, 1-5, 1-6, 2-3)
- `BP/scripts/main.js` — `[LIZE_KILL]` に +25 tick 周囲 6m アイテム記録と 100 tick 以内の `picked` 追跡を追加 (2-4)
- `BP/scripts/runtime/body_adapter.js` — `owner?.isValid` 修正、`setSpawnPoint` 設定、素手掘削判定、X/Z/Y 再着火枠検出、地上砂利レイファン、溶岩直進脱出、25 tick ドロップ待機、60 tick 停滞掘削、`attackEntity` 10 tick 間隔、`enterPortalCell` 直進入、`flint_gravel_cycle`、`[LIZE_ASCEND_DIAG]` / `[LIZE_PORTAL_ENTER]` / `[LIZE_EM_DIAG]` rawCount 0 行 (1-2, 1-3, 1-4, 1-5, 1-6, 2-1..2-5, P2)
- `tests/test_lize_core.mjs` — Test 52 を追加

### Probe N (`probe_n/`)
- `BP/manifest.json` — `[1, 8, 2]` へ更新
- `BP/scripts/probe_n.js` — `isEntityValid` プロパティ対応、N1 sim `movedDist` 記録、`N1 human` コマンド対応、N2 ジ・エンド `(0,64,0)` アンカー（半径 96m）、N5（`setSpawnPoint(overworld)` 後にネザーで kill し復活先を記録）追加
- `README_PROBE_N.md` — N1 人間比較手順（5行以内）および N5 コマンド追記

---

## 2. `setType` / `applyKnockback` / インベントリ直接移動 / `setSpawnPoint` 全使用箇所

### `setType`
- `BP/scripts/runtime/body_adapter.js:2160` — `place_squad_chest`（チーム共有チェスト設置）
- `BP/scripts/runtime/body_adapter.js:2368` — `scoop_water`（空バケツで水源回収時の空気置換）
- `BP/scripts/runtime/body_adapter.js:2402` — `pour_water`（水バケツ設置による黒曜石生成）
- `BP/scripts/runtime/body_adapter.js:2512` — `build_portal`（所持黒曜石消費によるポータル枠設置）
- `BP/scripts/runtime/body_adapter.js:2520` — `build_portal`（火打石消費による `minecraft:portal` 点火）
- `BP/scripts/runtime/body_adapter.js:2557` — `place_block`（溶岩塞ぎ・足場ブロック設置）
- `BP/scripts/runtime/body_adapter.js:2578` — `place_pillar` / `place_torch`（柱積み・松明設置）
- `BP/scripts/runtime/body_adapter.js:2599` — `flint_gravel_cycle`（所持砂利を隣接マスへ設置して即採掘）
- `BP/scripts/runtime/body_adapter.js:2723` — `tickLizeNav` `step.act === "place"`（足場・橋架け）

### `applyKnockback`
- `BP/scripts/runtime/body_adapter.js:905-906` — `stepMotionBot` 頭上水没時の浮上補助（`0.18`）
- `BP/scripts/runtime/body_adapter.js:920-921` — `stepMotionBot` 深い水での浮上補助（`0.10`）

### インベントリ直接移動
- `BP/scripts/runtime/body_adapter.js:1922-1983` — `deliver_to_player`（`owner` への納品、入り切らない分は足元へ `spawnItem`）
- `BP/scripts/runtime/body_adapter.js:2116-2148` — `deliver_to_bot`（ネザー帰還時のポータル/アイ担当ボットへの 3m 以内アイテム受け渡し）
- `BP/scripts/runtime/body_adapter.js:2049-2086` — `deposit_chest`（チーム共有チェストへの格納）

### `setSpawnPoint`
- `BP/scripts/runtime/body_adapter.js:433-434` — `spawnBot` にてオーバーワールド生成時に `sim.setSpawnPoint({ dimension: owner.dimension, x, y, z })` を設定（1-2-3）

---

## 3. 新規・拡張ログタグ

- `[LIZE_ASCEND_DIAG]` — `水探索浮上` で 60s 間に Y+2 未達（12m 水平退避発動）または `tool:missing` で掘削失敗時にセル・`typeId`・理由を出力
- `[LIZE_PORTAL_ENTER]` — 帰還ポータル下段セルへ水平 2.5m 以内・`|dy|<=2` で直進入した際の座標・`typeId`・距離・結果を 20 tick ごとに出力
- `[LIZE_KILL]`（拡張） — 撃破 +25 tick 後の周囲 6m ドロップ一覧（`items`）と、その後 100 tick 以内の回収有無（`picked`）を出力
- `[LIZE_EM_DIAG]`（拡張） — `"森内巡回"` 中に `rawCount: 0` の場合も 200 tick ごとに出力

---

## 4. Node テスト結果

```
node --test tests/test_lize_nav.mjs tests/test_team_board.mjs tests/test_lize_core.mjs tests/test_e2e_caves.mjs tests/test_multiseed_e2e.mjs
```
- `test_lize_nav.mjs`: PASS (6/6)
- `test_team_board.mjs`: PASS (9/9)
- `test_lize_core.mjs`: PASS (52/52; v1.8.2 Test 52 含む)
- `test_e2e_caves.mjs`: PASS (60/60 seeds, 0 stalls)
- `test_multiseed_e2e.mjs`: PASS (50/50 seeds, 0 stalls, 0 nonLosBreaks, 0 teleports)
