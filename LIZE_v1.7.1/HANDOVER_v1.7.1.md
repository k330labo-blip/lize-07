# LIZE v1.7.1 Handover Summary

## 1. 概要
LIZE v1.7.1 は、v1.7.0 批判的レビューで特定された **Phase 0（実 BDS 起動診断・60 回ベンチマーク計測基盤）**、**Step 2（ループ対策）**、**Step 3（死なない対策）** を実装したリリースです。

- **合否判定の位置づけ**: Node テスト（洞窟 4%/8% 含む）は事前回帰チェックであり、最終的な合否（「ダイヤ 3 個到達 90% 以上」「最終 5 分無進展停止 10% 以下」）は **実 BDS 60 回計測** で判定します。
- **エンドラ討伐工程**: v1.7.1 時点では **未実装（ダイヤ採掘工程まで対応）** です。ダイヤ工程の実 BDS 安定化後に別フェーズで実装します。

---

## 2. 主な変更内容

### Phase 0: 実 BDS 起動診断・計測基盤
- `BP/scripts/main.js`
  - 起動時に `[LIZE_DIAG]` JSON ログを出力（`version`, `serverApi`, `gametestApi`, `chatSendBefore`, `chatSendAfter`, `customCommands`, `biomeApi`）。
- `BP/scripts/runtime/body_adapter.js`
  - 100 tick（5 秒）ごとおよび死亡時に `[LIZE_BENCH]` JSON ログを出力（`tick`, `bot`, `goal`, `pos`, `diamonds`, `iron`, `logs`, `deaths`, `lastProgressTick`）。
- `tests/analyze_bds_bench.mjs`
  - 実 BDS 標準出力ログから起動診断・20 分以内ダイヤ 3 個到達率（95% Wilson 信頼区間付き）・死亡回数・最終 5 分無進展停止率を集計。

### Step 2: ループ対策
- `BP/scripts/lize_core/branch_miner.js`
  - **水と溶岩の分離**: `hasAdjacentLava` を新設し、地下ストリップマイニングと鉱石トンネル掘削では浅い水を無視して掘り進み、溶岩のみを危険対象に限定。
  - **露出溶岩の塞ぎ処理**: リーチ内（4.2m 以内）の露出溶岩は手持ちの丸石/深層岩等で `action: "plug_lava"` を発行して塞いで前進。
  - **採掘深度変更**: `targetYForOre` のダイヤ/レッドストーン目標高度を `y=-58` → **`y=-53`**（溶岩湖 `y=-55` 以下の直上）へ変更。
  - **危険列スキップ**: `isHazardCol` コールバックで作業中永続記憶された危険列への再侵入を防止。
- `BP/scripts/lize_core/tasks.js`
  - **危険列の作業中永続記憶（時間失効なし）**: `userState.hazardCols`（`Set`）に危険列を保持し、2 回目以降の退避は水平 14m 先へ強制移動（`relocate_hazard_mine`）。
  - **タスク単位マクロ進捗監視**: `userState.progressWatch` が `STRIP_MINE`・`MINE_VISIBLE` の双方で 45 秒間の無進捗を検知し、現在列と対象鉱石を BAN して水平 16m 先へ作業拠点を移動（`macro_stall_relocate`）。
  - **`step_to_ore` 洞窟孤立鉱石対策**: `targetCell: os.ore` と `allowPlace: true` を付与し、経路失敗時に到達不能な鉱石を確実に BAN。
- `BP/scripts/runtime/body_adapter.js`
  - `act.op === "place_block"`（`plug_lava`）を追加し、`consumeOneItem` でインベントリから 1 個消費して設置。

### Step 3: 死なない対策
- `BP/scripts/lize_core/combat.js`
  - **Resistance 消失バグ修正**: `syncSimArmorDefense` で `removeEffect("resistance")` を廃止し、防具なし時も基礎耐性（`BASE_RESISTANCE_AMP = 1` = Resistance II）を下回らないよう修正。
  - **生肉回復対応**: `FOOD_HEAL_MAP` に生肉（`beef` / `porkchop` / `mutton` / `rabbit`、空腹デバフのある生の鶏肉 `chicken` は除外）を追加。
- `BP/scripts/lize_core/task_runner.js`
  - `FOOD_PRIORITY_IDS` に生肉（鶏肉除外）を追加し、`FoodChain` の動物狩猟を「食料 0 個 かつ 地上付近（`y >= surfaceY - 8`）」に限定。
  - `FallSaveMLGChain` を明示的に無効化（`setType("minecraft:water_bucket")` の不正実行を防止）。
- `BP/scripts/lize_core/trackers.js` & `BP/scripts/lize_core/tasks.js`
  - **石ツルハシ・鉄ツルハシ使い分け**: `bestToolSlotForBlock` で通常岩石（石・深層岩・凝灰岩など `req <= 1`）は石ツルハシ優先、鉱石類（`req >= 2`）は鉄/ダイヤツルハシを使用。ダイヤ採掘開始前に石ツルハシが無い場合は丸石＋棒から予備石ツルハシをクラフト。
- `BP/scripts/runtime/body_adapter.js`
  - **採掘中の緊急割り込み**: `st.activeBreak` 継続中でも毎サイクル先頭で溶岩接触・HP 減少（被ダメージ）・窒息・潜水悪化・近接クリーパーを検知し、`sim.stopBreakingBlock()` で採掘を即中断して生存・戦闘チェーンへ移行。

---

## 3. 変更ファイル一覧
- `BP/manifest.json`, `RP/manifest.json`, `BP/scripts/config.js`（v1.7.1）
- `BP/scripts/main.js`
- `BP/scripts/lize_core/branch_miner.js`
- `BP/scripts/lize_core/tasks.js`
- `BP/scripts/lize_core/trackers.js`
- `BP/scripts/lize_core/combat.js`
- `BP/scripts/lize_core/task_runner.js`
- `BP/scripts/runtime/body_adapter.js`
- `tests/test_lize_core.mjs`（Test 37 追加）
- `tests/test_multiseed_e2e.mjs`（`place_block` 接続）
- `tests/test_e2e_caves.mjs`（新規：洞窟 4%/8%・溶岩湖ストレステスト）
- `tests/analyze_bds_bench.mjs`（新規：実 BDS ログ集計スクリプト）
- `HANDOVER_v1.7.1.md`

---

## 4. 事前回帰チェック結果（Node）
- `node tests/test_lize_nav.mjs`: **6/6 PASS**
- `node tests/test_lize_core.mjs`: **37/37 PASS**
- `node tests/test_multiseed_e2e.mjs`: **50/50 (100.0%)**、`stallsOver3s: 0`、`nonLosBreaks: 0`
- `CAVES=4 SEEDS=60 NB=1 GOAL=ダイヤ NEED=3 CYC=6000 DIA=15 IRON=100 COAL=100 node tests/test_e2e_caves.mjs`:
  - **60/60 (100.0%)**、最終 5 分停止 **0/60 (0.0%)**、溶岩塞ぎ 327 回（11.15s）
- `CAVES=8 SEEDS=60 NB=1 GOAL=ダイヤ NEED=3 CYC=6000 DIA=15 IRON=100 COAL=100 node tests/test_e2e_caves.mjs`:
  - **60/60 (100.0%)**、最終 5 分停止 **0/60 (0.0%)**、溶岩塞ぎ 296 回（16.45s）
- 全 `.js`/`.mjs` 構文チェック・全 `.json` 検証・レガシー名称監査（英日）: エラー・検出 0 件

## 5. 実 BDS 計測手順（Phase 0 / 比較計測）
1. 実 BDS へ `LIZE_v1.7.1.mcaddon` を導入して起動し、標準出力に `[LIZE_DIAG]` が出力されることを確認する。
2. 6 体並列 × 20 分（10 セット = 60 ラン）で目標「ダイヤ 3」を実行し、標準出力をログファイルへ保存する。
3. 集計スクリプトを実行して 3 指標と 95% Wilson 信頼区間を確認する：
   ```bash
   node tests/analyze_bds_bench.mjs bds_run_*.log
   ```
