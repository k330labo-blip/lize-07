# PATCH v0.5.389 — 水場脱出ラダー第1版（状態共有＋段階2 岸モード）

基点は v0.5.388。公開していない（.mcaddon も作っていない）。

## 状態: 実装済み・**検証完了（公開可能な状態）**

実装セッション（Claude Code）では `node` / `python3` の実行が権限で拒否されたため、
実行検証は全てコーディネーター側で実施した（下記「コーディネーター検収結果」）。
**validate 全合格（OK 1,900 / FAIL 0、EXIT=0）**、ピンドリフト 0、内蔵ピン機械照合 不一致 0。

`~/workspace/work-v389-design/DESIGN.md` も読み取り権限が無く、**読んでいない**。BRIEF_v389.md だけを正にした。

## 実行すべきコマンド（ツリー直下で、上から順に）

```sh
# 1. デルタピンの生成（先に必須。未生成だと全体経路テスト7本が import で落ちる）
python3 tools/regen_v0389_main_deltas.py ~/workspace/companion-bot/BP/scripts/main.js BP/scripts/main.js tests/v0389_main_deltas.json

# 2. 全 JS の構文チェック
find BP/scripts -name '*.js' -exec sh -c 'node --input-type=module --check < "$1" || echo NG "$1"' _ {} \;

# 3. 新規テスト
node tests/test_v0389_ladder.mjs

# 4. 変更に触れる既存テスト
for t in v0386_resume_hold v0387_resume_seek v0388_seek_widen v0338_liquid v0340_liquid_footing v0341_player_moves \
         v0343_fixes v0346_paths v0351_paths v0352_paths v0353_paths v0354_paths v0355_paths v0356_paths v0357_paths \
         v0359_paths v0363_stage3 v0382_break_consume fix_v0528 fix_v0529 f1_reset_cyc2570; do
  node tests/test_$t.mjs >/dev/null 2>&1 || echo FAIL $t
done
node tests/test_advisor_changing_actions.mjs

# 5. 全テスト（任意。このために置いた補助スクリプト。不要なら削除可）
sh tools/run_tests_v0389.sh /tmp/v389_failures.txt

# 6. ピンドリフトと納品前検証
python3 ~/workspace/lizebench/tools/check_pin_drift.py "$PWD"
python3 tools/validate.py
```

## 変更の要約

### §2 状態の共有化
- 新規 `BP/scripts/liquid_ladder_math.js`（副作用はラダー状態の更新だけ、`@minecraft` を読まない）。
- 状態は `r.liquidLadder`。waterExit を挟んでも残り、保留に入った時は `recoveryHoldSeekScan` が `ladder.scan` と同一オブジェクトになる。
- 破棄: 接地復帰、再開成功、task/mission 不一致、非保留の terminal、gather の safety 中断、共有中の保留の終了。
- `chooseLiquidEscape` は走査段階 0/1/2 = 半径 10/16/24 で探す。ラダーがある時の段階0 は、地表Y・半径16 の探索をしない。

### §3 段階2 岸モード
- `bankCandidates` / `bankStep` / `bankWalkFailed`（`digUpStep` の直後）。`why="liquid_bank"`。何も置かず、破壊は `breakForPath` だけ。
- `startDigUp` は `liquid_bank` の時だけ材料条件を適用しない。`tickDigUp` の完了判定・30秒上限・歩行中の待ちは液体 dig 共通。
- 段にできる向きが初回から無ければ真上モード（`liquid_no_dest`、エピソードで1回）。

### §5 段階3 と D-L4
- 冒頭の `escape_footing` fill を削除し、段階3 の `fillLiquidNear(..., "ladder_own")` へ移した。
- 材料なしは `stage3="skip_no_material"`、それ以外で成立しなければ `"done"`。どちらも枯渇として `finishFailedLiquidEscape` へ。
- 床置き・ピラー接続は未実装（`ladder.dig.floorless` の記録のみ）。

### §4 EV
- `liquid:ladder_stage`（stage, phase, cause）と `liquid:ladder_dig`（steps, breaks, dirs_bad, result, mode）。既存キーは不変。
- 3→終端は `stage=3 phase=exhausted` で出す（終端には番号が無いため）。

`recovery_hold_math.js`、`recoveryFooting`、再開条件は変更していない。溶岩ではラダーを作らず、発動しない。

## 設計値（すべて暫定、実測校正前）

| 値 | 内容 | 根拠 |
|---|---|---|
| 半径 10/16/24 と dy 列 | 走査段階 | 388 の `RECOVERY_HOLD_SEEK.STAGES` を共有 |
| FAILS_PER_STAGE = 3 | 段階を上げる空振り数 | 保留側と同値 |
| 破壊 64 | 岸モードの予算 | BRIEF（J-I9） |
| 設置 32 | fill の会計 | BRIEF |
| 縦 +8 | 登る上限 | BRIEF |
| **再走査間隔 1000ms** | 候補ゼロ後の待ち | **本実装で追加**。DEV_RULES §1（毎周期の全域走査を避ける） |

## 判断点の採用記録

| # | 採用 |
|---|---|
| D-L1 | waterExit の候補列は現行位置のまま |
| D-L2 | 段の候補が成立する方を先に試し、`ladder_dig.mode` に残す |
| D-L3 | 時間上限は据え置き、段階遷移の駆動力にしない |
| D-L4 | footing の初回 fill を段階3 へ移動 |
| D-L5 | 液体埋めに木材を使わない |

**既知のトレードオフ（D-L3）**: 60秒ガードと tries>=6 は段階の途中でも発動する。段階1 の枯渇確定に約9秒かかり、息継ぎの割り込みも tries を消費する。計測で見直す。

## BRIEF からの逸脱・追加した判断（要確認）

1. **進捗の定義**: 「セルが変われば進捗」ではなく「初めて立つセル、またはそのセルで初めて足場が成立」にした。水面の上下動で2セルを往復すると段階が上がらなくなるため。
2. 進捗時は `scan.fails` を 0 に戻す（`scan.stage` は戻さない）。
3. 再走査の待ち中は `liquid:stand_escape` と `noteLiquidEscape` を繰り返さない（escape_cap と区域移動の誤発動を防ぐ）。
4. 純粋核に `ladderScanExhausted` と `ladderNoteCell`、状態に `seen` / `cause` を追加。main.js 側で `task` / `mission` / `waiting` / `retryAt` を持たせる。
5. **水没中の dest なし**は従来経路のまま（即 `liquid_no_dest` か waterExit）。ラダーの待ちを入れると溺れるため。
6. **割り込み**: 頭が一瞬浸かっただけなら dig を待つ。`drown` か溶岩なら退避選択へ渡す。浮上後は固着した `drown` を `"surfaced"` に戻す（EV の cause にこの値が出うる）。
7. 割り込み中に息継ぎ先も無ければ岸の dig を捨て、従来経路へ。
8. **岸の段へ歩けなかった時**は `beginClimbDetour` で `bankWalkFailed` へ分ける（そのままだと dig が `exit_hold` に化ける）。
9. 刻むものが無い向きは、刻んだ段か登り始めた後だけ使う（段差1の岸は掘らずに枯渇）。
10. 「即枯渇」は何も刻んでいない時だけ。作業中は3周期待つ。
11. 岸モードが失敗した後に真上モードは試さず段階3 へ（§3.1）。真上モードの失敗も段階3 へ。
12. 自分の頭上列の落下ブロックは y+2〜y+4 を見る。
13. **自分の列の y+2 は刻まない**（BRIEF は隣の列の2セルだけ）。そこが固体だと歩けず、8 の経路で向きが外れる。実機で多ければ 390 で検討。

## テストとピン

| 項目 | 結果 |
|---|---|
| `tests/test_v0389_ladder.mjs`（新規、BRIEF §8 の8項目） | **25/25 合格**（コーディネーター実施） |
| 既存テスト（関連 22 件＋advisor） | **全件合格**（v0386/v0387/v0388 の resume 系、液体系 v0338/v0340/v0341、全体経路 v0346〜v0359、v0363、v0382 等） |
| 行番号ピン系テスト（sustain 系・water_stamp・resteer 等 8 件） | **全件合格** |
| check_pin_drift.py | **567 件・ドリフト 0** |
| validate.py 内蔵の数え上げピン機械照合 | **77 件評価・不一致 0** |
| validate.py 全量（検証ツリー ~/workspace/verify-v389/tree） | **全合格 OK 1,900 / FAIL 0、EXIT=0**（388 の 1,899 + 新規テスト登録 1） |
| `tests/v0389_main_deltas.json` | 生成済み（28 デルタ、normalize 往復で公式 388 main.js とバイト一致を validate が確認） |
| 全 JS 構文チェック | BP/scripts 全件合格 |

### 付け替えたもの
- 版: config.js、両 manifest、tests の現行版ピン。通常形・エスケープ形の固定文字列 grep で残り0件を確認。
- `tests/v0389_main_normalize.mjs`、`tools/regen_v0389_main_deltas.py` を新設し、全体経路テスト7本の normalize に 389 層を合成。
- `test_v0343_fixes.mjs`: `escape_footing` の配線ピンを段階3 の形へ（D-L4）。
- `test_v0382_break_consume.mjs` C5: 行数の上限に岸モードの挿入分を追加。
- `validate.py`: 388 の直後に test_v0389 を登録。

### validate の内蔵ピン照合に使う情報
- main.js: **14,696 → 14,904 行（+208）**。内訳は岸モードのブロック68行、途中の単独行5行（digUpStep 1、tickDigUp 1、chooseLiquidEscape 1、tickLiquidDig 2）、末尾側135行。10270 行より後ろは行番号がずれる。
- 呼び出し数が増えた文字列: `breakForPath(`、`excavationMoveTo(`、`startDigUp(`、`findDryStand(`、`bankCandidates(`、`noteFail(`、`recoveryFooting(`。
- `"escape_footing"` は 0 件になった。`fillLiquidNear(` の数は差し引き不変。
- 目で確認した範囲では `r.d2Anchor = null`（13）と `getTopmostBlock`（4）は増減していない。
- 末尾ブロックには 385/386 の原則ピンが禁じる `getBlock(` / `setType` / `teleport` を入れていない。

## 実機で見てほしい点

- 水際で岸を刻んで登れるか（特に水に浮いた状態から1段上がれるか、13 の頭上の詰まり）。
- 水没時に息継ぎが優先され、浮上後に掘りへ戻るか。
- 段階2 の破壊量が予算64に収まるか（`liquid:ladder_dig` の breaks）。
- TPS: 半径24の走査がエピソード側でも走る（1秒に1回まで）。
- 深い水で足場が無い場合、真上への積み上げが従来より約9秒遅れて始まる。
