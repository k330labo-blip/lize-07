# PATCH v0.5.396 — 足場シークの水没・溶岩時の有限化 / zone 段の無効走査の除去 / 枯渇キャッシュ / 段別計測

基点: v0.5.395 (main.js sha256 `818f51a4…e4d2`)。根拠: `DIAGNOSIS_v396.md`（特に §3.4・§5）/ `FIX_BRIEF.md`。

> **実行検証は未実施**: このセッションでは node / python の実行が権限で拒否された（`node --check` も不可）。
> テスト・validate は書いたが一度も走らせていない。下の「実行検証の手順」で別途確認すること。
> 代わりに行った静的確認は「自己レビュー」の節に記載。

---

## 1. 変更概要

| # | 内容 | 場所 |
|---|---|---|
| 1 | **full（水没・溶岩）の列数予算を有限化**: `Infinity` → 通常の 3 倍 = **1,320 列/周期**。続きは `escScan` で次周期へ持ち越す。`full` だけでは走査を破棄しない（key に受理条件の種別 `s`=水没 / `l`=溶岩 / `-`=通常 を含め、**受理条件が変わった時だけ**最初から） | `liquidSeekBudget`, `chooseLiquidEscapeSlicedBody` 14885–14886 |
| 2 | **zone 段: 受理条件で 1 セルも通り得ないグループを作らない**。全部外れたら `liquid:zone_none why=too_far … far=<n>` を 1 回記録して段を終える | `wetZonePlanSliced` 14914–14915, `wetZoneGroupReachable`（末尾） |
| 3 | **枯渇キャッシュ**: 全段を最後まで見て無かった結果を `recovery.escExhausted` に保存。位置のセル・却下の集合・走査段階（＋受理条件の種別・zone 有効/無効）が同じ間、**5 秒**は再走査せず `null` を即返す | `done()` 14888, `liquidSeekExhaustedHit`（末尾） |
| 4 | **計測**: `liquid:seek` を段別セクション `liquid:seek:local / :shore / :zone / :hold / :bank` に分割。choose の入口に `liquid:seek_plan`、出口に `liquid:seek_cycle` の EV を 1 行ずつ | `liquidSeekStep`, 入口 `chooseLiquidEscapeSliced`（末尾） |
| 5 | **版上げ** 0.5.396（config.js / BP・RP manifest の header・modules・両方向 dependencies）。**注記の訂正**: 「64 本 = 距離 4 x 方位 8」→「32 中心 × 2 本 = 64 本。中心は距離 4 x 方位 8」 | config.js:74, manifest ×2, main.js:14907 |
| 6 | テスト `tests/test_v0396_seek_bound.mjs` 新設・validate 末尾に登録。396 デルタピン + normalize 合成 | tests/, tools/ |

### main.js の変更の形（DEV_RULES §5 準拠）
- 395 節（14874〜14955）の既存行は **同じ行の中で** 書き換え（行数不変、12 ハンク・22 行）。
- 新しい関数・定数は **ファイル末尾**に追加（36 行）: `LIQUID_SEEK_396`, `wetZoneGroupReachable`, `liquidSeekExhaustedHit`, `liquidSeekDropScan`, `liquidSeekEv`, 計測つき入口 `chooseLiquidEscapeSliced`。
- 元の `chooseLiquidEscapeSliced` は **`chooseLiquidEscapeSlicedBody` に改名**（本体）。ディスパッチ行（`chooseLiquidEscape` 内）は無変更で、末尾の同名の入口が計測を付けて本体を呼ぶ。
- 変更行・追加行はすべて `v0.5.396` タグ付き。書き換えた行はすべて元が `v0.5.395` の行。

---

## 2. 根拠と設計判断

### 2.1 予算の有限化（FIX_BRIEF 5.2-1）
- 診断 §2: c03 tick 1252 の legs 9,964 ms = seek 3 段（2,809 + 2,401 + 4,706）+ 自己 48 ms。全段が full=Infinity で 1 呼び出し内に完走していた。
- 1,320 列は設計値（校正対象）。395 の非 full 時の実測単価（近傍・岸 1.6〜3.2 ms/列）から 1 周期あたり概算 2〜4 秒が上限の目安。**ベンチ合格条件「legs < 3,000 ms」に対して余裕は大きくない**ので、s396-c の `liquid:seek_cycle.cols` と `perf:spike liquid:seek:*` で単価を実測し、必要なら係数（`liquidSeekBudget` の `* 3`）を下げること。
- 安全性: 浮上（`swimUpDest`）・息継ぎ（`adjacentBreathingGoal`）は走査より前に**毎周期**評価（不変。テスト A2 で「swim_up_none が呼び出し回数と同数」を確認）。溶岩の `tries ≥ 6 / 60 秒` ガードは `tickLiquidEscape` で走査の継続より前に効く（不変）。
- 「水没した瞬間に途中経過を破棄する条件」の見直し: 破棄が要るのは **受理条件が変わる時だけ**（水没時の accept は `submergedEscapeGoal` が加わる）。そこで key に受理条件の種別を入れ、`full` 単独での破棄（`cur && (full || …)`）は削除した。水没が続く間は途中経過を引き継ぐ。
- 追加: 浮上・息継ぎで行き先が決まった周期は `escScan` を畳む（`liquidSeekDropScan`）。395 では水没中に full 走査が毎回破棄されていたため問題が出なかったが、396 では水没中も走査が残るので、飛行後の周期が「継続」扱いで周期頭（`noteLiquidEscape`）を飛ばすのを防ぐ（394 の全量版と同じ回数記録）。

### 2.2 zone 段の除外（FIX_BRIEF 5.2-2）— 結果不変の根拠
`wetZoneGroupReachable` は「accept を通り得るセルが 1 つも無い」グループだけを落とす（迷う場合は残す）:
1. **水没中**: accept は `submergedEscapeGoal`（水平 2 以内）を要求 → グループ内候補セルまでの水平距離の下限 `d = 中心距離 − (8.5√2 + 2)` が 2 を超えれば落とす。
2. **観測距離**: `recoveryObservedCell` は記憶に無いセルについて `maxDist 16`（3D 距離）を要求 → `d > 16` なら候補になり得ない。
   - **ただし `recoveryObservedCell` は記憶済みセル（`r.waterRoute.observed`）なら距離を問わず true を返す**（診断 §3.4-1 の「構造的に絶対に成功しない」はこの経路を見落としている）。そこで観測距離の外のグループでも、記憶済みセルがグループの範囲（中心 ±8）に 1 つでもあれば残す（記憶の脚・次元は問わない = 保守側）。テスト C2 で「記憶済みセルのある遠方の島」へ 394 と同じ区域移動をすることを確認。
3. `recoveryObservedCell` が存在しない抽出実行（テストの vm）では観測の門が無いので落とさない（accept と同じ条件）。
- 余裕 `8.5√2 + 2`: ringScan(8) の角（floor と +0.5 込みで 8.5√2 ≈ 12.0）+ 走査中の位置ずれ 2。走査の基点は開始時の位置（395 と同じ）で、走査中は `r.target = pos` でその場待機する。
- 期待効果: c03 型（水没・候補ゼロ）で zone 段の 18,432 列（実測 ≈4.7 秒）が 0 列になる。

### 2.3 枯渇キャッシュ（FIX_BRIEF 5.2-3）
- 無効化は OR: **位置のセル変化 / 却下の集合の変化（size）/ 走査段階の変化（wide の半径）/ 5 秒経過**。加えて受理条件の種別（水没・溶岩・通常）と zone 段の有効/無効（狩りの追跡中か）が変わった時も無効。見つかった時（found）はキャッシュを消す。
- **判定の置き場所**: FIX_BRIEF は「liquidEvalCycle の dest=null 分岐の前」としているが、`liquidEvalCycle` で `chooseLiquidEscape` の前に置くと**浮上・息継ぎの毎周期評価を飛ばしてしまう**（不変条件違反）。そのため `chooseLiquidEscapeSlicedBody` の中、浮上・息継ぎの直後・走査の直前に置いた。`liquidEvalCycle` から見ると dest=null 分岐の前で判定され、水没中も（`liquidLadderWaiting` を通らずに）効く。`liquidLadderWaiting` の clear 条件は無変更。
- キャッシュ命中時は走査も `tunnelDryBack` も行わず `null`。`liquidEvalCycle` 側の会計（`stand_escape`・`ladderNoteNoDest`・`ladderNoteScanEmpty`→ 3 回で段階が上がる）は従来どおり毎周期行われる。段階が上がれば key が変わって再走査。

### 2.4 計測（FIX_BRIEF 5.3）
- `liquid:seek_plan { submerged, lava, stage, full, origin, cont }`（cont = 継続中の走査があるか）。
- `liquid:seek_cycle { cols, cap, phases: "local:1320,shore:…", result: scanning|found|zone|float|none|cached }`。
- EV は `eventLog.ev` を直接使う（`noteFail` を通さない）。理由: `noteFail` は `r.lastFail`・failLog・エスカレーション（`escalateNoteAttempt`）・failAgg に入るため、毎周期の計測行が行動判断側の状態を汚す。`[LIZE EV]` の出力間引き（n≤3 と 20 回ごと）は従来どおり。

---

## 3. 変更ファイル一覧

| ファイル | 内容 |
|---|---|
| `BP/scripts/main.js` | §1 のとおり（12 ハンク書き換え + 末尾 36 行） |
| `BP/scripts/config.js` | `VERSION = "0.5.396"` |
| `BP/manifest.json` / `RP/manifest.json` | header / modules / dependencies（両方向）/ description を 0.5.396 |
| `tests/test_v0396_seek_bound.mjs` | **新規**（A〜F、21 テスト） |
| `tests/v0396_main_deltas.json` | **新規**: 395→396 デルタ 13 ハンク（行まるごと） |
| `tests/v0396_main_normalize.mjs` | **新規**: `undo396Main` / `normalize396Main` / `undo395From396Main` / `undo394From396Main` / `undo393From396Main` / `undo392From396Main` |
| `tools/regen_v0396_main_deltas.py` | **新規**: デルタ再生成ツール（行まるごとのハンク） |
| `tools/validate.py` | 末尾に test_v0396 を登録 |
| `tests/test_v0395_liquid_slice.mjs` | 付け替え: grab の既定の抽出元を 395 の main.js（`undo396Main(現行)`）に。C3「full は 1 回で最後まで」は 395 の性質なので 395 の原文で検査。G4 版を 0.5.396 に。F（v0392 fixture = 現行の末尾を実行）は現行のまま（非 full なので 396 でも同じ 5 回） |
| `tests/test_v0394_approach_cost.mjs` | 付け替え: F4 を `undo394Main(undo395From396Main(main))`、F5 版を 0.5.396 |
| normalize 付け替え 13 件 | `test_advisor_changing_actions` / `test_survey_wantat_progress_cyc2367` / `test_sustain_2c1_cyc2639` / `test_v0355_paths` / `test_v0356_paths` / `test_v0357_paths` / `test_v0359_paths` / `test_v0363_stage3` / `test_v0382_break_consume` / `test_v0388_seek_widen` / `test_v0391_eval` / `test_v0393_perf` / `test_water_stamp_cyc2542`: `v0395_main_normalize` → `v0396_main_normalize`、`*395Main` → `*396Main` |
| 版ピン付け替え 29 件 | 通常形 `VERSION = "0.5.395"` / `[0, 5, 395]` / `[0,5,395]` / `includes('0.5.395')` と **エスケープ形** `0\.5\.395`（`test_resteer_samekey_carry_cyc2634_a02` / `test_v0377_approach` / `test_v0377_cave_migration`）の両方を grep で洗い出して置換。置換後に両形で再 grep して残り 0 件を確認 |

保護対象（無変更）: `tickLiquidEscape` / `liquidEvalCycle` / `liquidEscapeScanContinue` / `chooseLiquidEscape`（全量版の本文とディスパッチ行）/ `swimUpDest` / `adjacentBreathingGoal` / `submergedEscapeGoal` / `recoveryObservedCell` / ラダー（`liquidLadder*`・ピラー開始条件）/ `recoveryHoldSeekStep`・`recoveryHoldSeekFallback`（再開条件）/ `recovery_hold_math.js` / `liquid_ladder_math.js` / `dry_scan_math.js`（いずれもファイル無変更）。テスト F2 で「これらの関数の本文が 395 と同一・どのハンクとも重ならない」ことを検査する。

---

## 4. テスト（test_v0396_seek_bound.mjs）

- **A 列数上限と全量版との一致**: 溶岩（全段 20,401 列 → 1,320 列 × 16 回、記録・dryStandOk 順とも 394 と一致）/ 頭まで水没（1,969 列 → 2 回、浮上判定は毎回、zone は too_far 1 回）/ 水没中に届く足場（394 と同じ点）/ 非 full の 5 地形は 395 と同じ呼び出し回数・結果・記録（440 列/回）。
- **B 引き継ぎ・安全反射**: 水没が続く間は継続、受理条件の切替で最初から / 走査途中・キャッシュありでも浮上が先に返り、走査を畳み、列を 1 つも評価しない。
- **C zone 段**: 観測の門で全除外（結果は 394 と同じ null、記録は no_dry_dest → too_far）/ 記憶済みセルのある遠方グループは残り 394 と同じ区域移動 / 除外したグループの全セルが観測模型で棄却されることを直接列挙で確認（中心・中心外の 2 位置）。
- **D 枯渇キャッシュ**: 条件なしでは 5 秒未満に再走査しない（0 列・記録なし・result=cached）/ 4 条件（5 秒・セル・却下・段階）それぞれで再走査 / 受理条件の切替で無効化 / found で消える。
- **E 計測**: 段別セクション（hold・bank は実経路で確認）、plain の `liquid:seek` が残っていない、plan/cycle が 1 呼び出し 1 行ずつ・phases の合計 = cols、`noteFail` に入らない、eventLog 不在でも落ちない。
- **F デルタ・範囲・注記・版**。

### 実行検証の手順（未実施 — 別途お願いします）
```
node tests/test_v0396_seek_bound.mjs
node tests/test_v0395_liquid_slice.mjs
node tests/test_v0394_approach_cost.mjs
node tests/test_v0393_perf.mjs
python3 ~/workspace/lizebench/tools/check_pin_drift.py .     # validate の前に (AGENTS.md)
python3 tools/validate.py                                      # 終了コード 0 でない .mcaddon は渡さない
```

### 自己レビュー（静的確認のみ）
- デルタピン: jq で行単位に組み、(a) 395 との差分行が想定の 22 行だけ、(b) 末尾 36 行が全て `v0.5.396` 付き、(c) ハンクの offset が `grep -b` と一致（3 点）、(d) 最終ハンクの offset + 長さ = 現行ファイル長、(e) ハンク差の合計 +8,214 バイト = ファイル長の差、を確認。
- validate の FLEE-DX-COMMENT-01（行中 `; //` の後に文が続かない）に掛かる書き方が無いことを目視確認。
- `prof.begin/end` を含む行はすべて `typeof prof === "object"` 付き（test_v0393 の unguarded 検査）。test_v0393/0394 が数える既存セクション（brain:tasks 系・11 計測点）は不変。
- v0392 fixture（現行の末尾を vm 実行）は `createDryScan` を注入しない限り全量版の経路を通るので、test_v0392_* は影響を受けない。注入する test_v0395 F は非 full の経路で 395 と同じ回数。
- テストは手で値を追って期待値を導いた（列数の内訳はテスト中のコメント参照）。**実行していないので、期待値の数え違いが残っている可能性はある**。落ちた場合はまず列数の内訳コメントと実際の `perCall` を照合してほしい。

---

## 5. 申し送り・リスク

1. **台帳への影響（記録の数え方が変わる）**
   - `liquid:zone_none` の内訳: 水没中・観測距離外では `why=no_dry_dest tried=32` が **`why=too_far … far=32`** に置き換わる。一部だけ除外された場合は `why=no_dry_dest tried=<走査した中心数> far=<除外数>`（除外が無ければ従来どおり `tried=32`）。
   - 枯渇キャッシュ命中中（最大 5 秒）は走査由来の記録（`liquid:zone_none` / `liquid:tunnel_back_none`）が出ない（浮上判定の `liquid:swim_up_none` は毎周期出る）。`liquid:stand_escape dest=none` は従来どおり毎周期出る。
   - ベンチ集計の `liquid:seek` は **`liquid:seek:*` の合計**に読み替えること（セクション名が変わったため、旧名の集計は 0 になる）。`move:bodyTick:route` の内側は `liquid:seek:bank`。
2. **泳ぎ継続（`ladder.swim`）と走査待機の干渉**: 走査中（SCANNING）の周期は `liquidEvalCycle` が `r.simMove = null; r.target = pos` でその場待機する（395 の設計、無変更）。395 では水面（非 full）でのみ起きたが、396 では水没中も起きる。泳ぎで毎周期セルが変わるとキャッシュも効かず、「走査 2〜4 周期待機 → 1 周期泳ぐ」の繰り返しになり得る。s396-c で `liquid:swim_*` の進み（距離）と drown エピソードの eval_end 到達数を 395 と比べること。悪化していれば、次版で「SCANNING かつ ladder.swim 中は泳ぎの駆動を維持する」を検討（`liquidEvalCycle` の SCANNING 行の変更になるので本版では見送り）。
3. **zone の適格性の変化はキャッシュの無効化条件に入っていない**: 周期頭の `noteLiquidEscape` で退避ログが増え、zone 段が `few` → 有効に変わることがある。FIX_BRIEF の 4 条件に従い、これは 5 秒の上限でのみ拾う（最大 5 秒の遅れ）。
4. **zone 除外の前提**: 走査中の位置ずれは 2 ブロックまでを想定（走査中はその場待機）。基点から 2 を超えて流された状態で複数周期の zone 走査を続けた場合に限り、観測の門の判定と除外判定がずれ得る（結果は「見つからない」側）。
5. **1,320 列の妥当性**: 近傍・岸の単価（1.6〜3.2 ms/列、診断の逆算）だと 1 周期 2〜4 秒になり得る。受け入れ条件（legs < 3,000 ms）を満たさない場合は係数を 2（880 列）以下へ。`liquid:seek_cycle` の cols と `perf:spike liquid:seek:local/shore` から単価を直接出せる。
6. `.v396_scratch/` に本セッションの作業用ファイル（`bump_pins.py` = 実行できず未使用、`deltas.jq` = 初期案）が残っている。配布物には含まれない。不要なら削除してよい。
