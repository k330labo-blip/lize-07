# PATCH v0.5.390 — 水場脱出ラダー第2版（枯渇の状態ベース化／段階3 本実装／ladder_end）

基点は v0.5.389。公開していない（git commit・push・.mcaddon 組み立てはしていない）。

## 状態: 実装済み・**コーディネーター検収済み（公開は Muse 本体）**

実装セッションでは `node` / `python3` / `sed` が権限で拒否されたため、実行検証は全て
コーディネーターが実施した（2026-12-08）。結果は下の「テストとピン」の表が正。
全量 validate は公開側（Muse 本体）の独立検証で行う。

### コーディネーター検収結果（要約）

- regen 実行済み: `tests/v0390_main_deltas.json` 生成（31 デルタ、基点 389 の sha 一致を確認）
- 全 JS 構文チェック（BP/scripts 全ファイル）: 合格
- 新規 `test_v0390_ladder.mjs`: **25/25 合格**。更新 `test_v0389_ladder.mjs`: **25/25 合格**
- 変更に触れる既存テスト 39 件（液体系・resume 系・全体経路 7 件・版ピン付け替え先を含む）: **全件合格**
- check_pin_drift.py: 567 件・**ドリフト 0**
- validate.py 内蔵の数え上げピン（main_src.count の == / >= 形）: 76 件を機械照合し**不一致 0**。
  main への行番号参照ピンは validate.py 内に存在しないことも確認
- config.js VERSION="0.5.390"、両 manifest は header / modules / dependencies とも [0, 5, 390] で一致
  （API 依存は @minecraft/server "2.0.0" / gametest "1.0.0-beta" のまま）

`~/workspace/work-v389-design/DESIGN.md` と `~/workspace/work-v390-analysis/CODE_INVESTIGATION.md` は
読み取り権限が無く、**読んでいない**。BRIEF_v390.md と実コードを正にした。

## 先に判断してほしい点: 浅瀬ピラーは実経路では動かない

BRIEF §4.2-3 のとおりに実装したが、現行コードの条件では到達できない。

- ピラーの開始条件は「現在セルで `recoveryFooting` が成立し、接地」。
- `tickLiquidEscape` は同じ条件が揃った時点で「水から出た」と判定し、段階3 より前にエピソードを終える。
- 足元が水のセル（浅瀬の水中）は `recoveryFooting` が成立しない。`tickRecoveryPillar` と
  `placeRecoverySupport`（空気セルにしか置かない）も水中を受け付けない。

したがって段階3 で実際に効くのは床置きと `ladder_own` の埋めだけと見込む。
再開条件・`recoveryFooting`・設置経路を変えない指示なので、仕様の形のまま残した。
水中で積み上げるには別の設計が要る（391 の候補）。
テストは、乾いた石の上で `liquidLadderStage3Step` を直接駆動する形（9, 9b）と、
水中では始まらないことの記録（9c）にした。BRIEF §7.2-9 の「水深1〜2の浅瀬で1段上がる」は満たせていない。

## 残りの手順（ツリー直下で、上から順に）

```sh
# 1. デルタピンの生成（必須。未生成だと全体経路テスト7本が import で落ちる）
python3 tools/regen_v0390_main_deltas.py ~/workspace/companion-bot/BP/scripts/main.js BP/scripts/main.js tests/v0390_main_deltas.json

# 2. 全 JS の構文チェック
find BP/scripts -name '*.js' -exec sh -c 'node --input-type=module --check < "$1" || echo NG "$1"' _ {} \;

# 3. ラダーのテスト
node tests/test_v0389_ladder.mjs
node tests/test_v0390_ladder.mjs

# 4. 変更に触れる既存テスト
for t in v0386_resume_hold v0387_resume_seek v0388_seek_widen v0338_liquid v0340_liquid_footing v0341_player_moves \
         v0343_fixes v0346_paths v0351_paths v0352_paths v0353_paths v0354_paths v0355_paths v0356_paths v0357_paths \
         v0359_paths v0363_stage3 v0377_approach v0377_cave_migration v0382_break_consume v0385_survey fix_v0528 \
         fix_v0529 f1_reset_cyc2570; do
  node tests/test_$t.mjs >/dev/null 2>&1 || echo FAIL $t
done
node tests/test_advisor_changing_actions.mjs

# 5. ピンドリフトと納品前検証
python3 ~/workspace/lizebench/tools/check_pin_drift.py "$PWD"
python3 tools/validate.py
```

`test_v0390_ladder.mjs` は手で追って書いた未実行のテスト。落ちた場合は、fixture の誤りと実装の誤りの両方を疑うこと。

## 変更の要約

| 節 | 内容 |
|---|---|
| §1 状態ベース化 | 段階1 の枯渇を `ladderStage1Exhausted` で判定。退避先の発行・終端・rejected を数える。進捗は接地した観測だけ |
| §2 再錨 | `recovery.anchorAt` を追加。60秒ガード3箇所と退避先の `until` 上限を anchorAt 基準に変更。`tries >= 6` は不変 |
| §3 後退修正 | 走査段階0 でも `STAGES[0]`。地表Y の岸探索は常に実行し、半径は `max(16, wide.radius)` |
| §4 段階3 | 一発処理 `liquidLadderStage3` を廃止。周期駆動の `liquidLadderStage3Step`（床置き → `ladder_own` → ピラー → 枯渇）。EV `liquid:ladder_place` |
| §5 観測 | `liquidLadderEndNote`。EV `liquid:ladder_end`（7フィールド） |

- `recovery_hold_math.js`、`recoveryFooting`、再開条件は変更していない。破壊は `breakForPath`、設置は `placeFill` / `placeRecoverySupport` のみ。溶岩ではラダーを作らない。
- 「段階0 が falsy」と同型の式は他に無い。保留側の seek は `scan.stage` を直接使う。
- main.js の既存部分は行内編集だけで、行番号は 14,772 行より前で変わらない。末尾が **14,904 → 15,010 行**。
- 末尾ブロックに `getBlock(` / `setType` / `teleport` は無い（grep 確認）。

## 設計値と根拠（すべて暫定、実測校正前）

| 値 | 内容 |
|---|---|
| nullSweeps >= 3 | 候補ゼロの通算。退避先を出したエピソードは「全て終端かつ1つ以上 rejected」、出していなければ走査段階1 以上を併せて要求 |
| 半径 10/16/24、FAILS_PER_STAGE=3 | 保留側と共有 |
| 破壊64・設置32・縦+8 | 389 のまま。`FILL_CAP_PER_LEG=48` は外側のガード |
| ピラー失敗3回 | 以後そのエピソードでは試さない |
| 再走査間隔 1000ms | 389 のまま |

## テストとピン

| 項目 | 結果 |
|---|---|
| `tests/test_v0390_ladder.mjs`（新規、validate.py に登録） | **25/25 合格**（コーディネーター実行） |
| `tests/test_v0389_ladder.mjs`（新前提へ更新。旧前提はコメントに残した） | **25/25 合格**（同上） |
| 既存テスト | 変更に触れる 39 件を全件実行し**全件合格**（液体系 v0338/v0340/v0341/v0343/v0346、経路系 v0351〜v0359・v0363、resume 系 v0386/v0387/v0388、v0377 接近・洞窟移行、v0382、v0385、advisor、版ピン付け替え先の cycle 系 14 件を含む） |
| check_pin_drift.py | 567 件・**ドリフト 0** |
| validate.py 内蔵の数え上げピン・行番号ピンの機械照合 | 数え上げピン（main_src.count の == / >= 形）76 件を機械抽出して照合し**不一致 0**。main への行番号参照ピンは validate.py 内に無し |
| 版ピン | config.js・両 manifest・tests を 0.5.390 へ。通常形・エスケープ形の両方で grep 済み。残る `0.5.389` は履歴コメントと 389 基点のデルタ／normalize の基点参照のみ |
| デルタピン | `tools/regen_v0390_main_deltas.py`、`tests/v0390_main_normalize.mjs` を新設し、全体経路テスト7本に合成。JSON 生成済み（31 デルタ、往復で基点 389 とバイト一致） |

既存テストの書き換え:
- `test_v0354_paths.mjs`: P14 は `anchorAt` も古くする。予算ピンの文字列を `now - (recovery.anchorAt ?? recovery.at) >= 60000` に変更。

## 逸脱と判断

1. **息継ぎ後に畳む飛行も終端に数える**（`liquidLadderBreathed`、rejected ではない）。数えないと発行数と終端数が一致しなくなり、段階1 が二度と枯渇しない。
2. **段階3 の駆動点の割り込み**は `liquidLadderDigGate` と同じ形（`liquidLadderStage3Drive`）。水面上なら固着した `drown` を `surfaced` に戻す。頭が一瞬浸かっただけなら待つ。
3. **ピラーの失敗**は3回目まで段階3 を続ける。1回で枯渇にすると「3回で打ち切り」が意味を持たないため。
4. **跳躍中のピラー**は、接地していなくても次周期に続きを駆動する（材料の確認より先）。
5. 床置き・埋めで段階1 へ戻る時は、389 と同じく `liquid:ladder_stage`（stage=1, phase=progress）も出す。
6. `ladder_end` の呼び出し点を2つ足した。別の注文のラダーへ差し替える直前（`give_up`）と、保留からの再開成功（`terminal`）。どちらも通常は記録済みで無音。
7. `liquidLadderEnd` は仕様どおり常に `grounded`。作業が終わった（busy でない）場合もこの値になる。
8. `queueRecoveryTerminal` の deadline は `at + 60000` のまま（BRIEF の差し替え対象に無い。後段で「終端から windowMs 以上」が保証される）。

## 仕様どおりだが、結果の読み方に影響する点

- **EV の行は間引かれる**: `event_log.js` はキーごとに最初の3件と20件ごとにしか `[LIZE EV]` を出さない（`LIZE_DEBUG_ALL=false` の時）。`liquid:ladder_end` は毎回数えられる（`[LIZE SUM]` の件数）が、stage や reason が読めるのは出力された行だけ。分布を取るなら間引きの例外にするか、全出力で計測する必要がある。
- **材料の確認**: 段階3 の最初の周期で材料が無ければ、その場で終端する。段階2 の掘削ドロップが材料になるのは、その周期までに回収できた場合だけ。
- **進捗後の再上昇**: `nullSweeps` は通算なので、進捗で段階1 に戻っても次の候補ゼロで段階2 に上がりうる。
- **rejected が1つも無い場合**（全部 arrived 扱いなのに水の中）は段階2 に上がらず、`tries >= 6` で終わる。
- **水没中で候補ゼロ**の周期は従来経路のまま。材料が無く地下でもなければ、そこでエピソードが終わる（389 から不変）。
- 床置きは仕様の「非固体」に置くため、水際の松明や看板を上書きしうる（既存の `dig_up_floor` と同じ扱い）。

## 実機で見てほしい点

- 段階2 が実エピソードで発火するか（`liquid:ladder_end` の reason と stage の分布）。
- 段階3 の床置きで岸に上がれるか。ピラーは上記のとおり出ない見込み。
- 再錨した60秒ガードで、進捗のあるエピソードが切られないか。逆に長引きすぎないか。
- TPS: 走査段階0 でも地表の半径16 探索が毎回走るようになった（388 世代と同等）。
