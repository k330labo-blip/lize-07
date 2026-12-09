# PATCH v0.5.395 — legs の液体処理スパイク削減 (足場シークのスライス化)

製品軽量化トラックの第3段。根拠は FIX_BRIEF.md (s394-c 実測: 残る単発最大 brain:tasks:legs 9,934 ms。上位 5 件すべて序盤・gather leg・直前に liquid:* 群)。

## 1. 計測の細分化 (main.js・計測のみ)
393/394 と同じ作法 (既存行は 1 バイトも変えず、`if (typeof prof === "object") prof.begin/end(...)` 行を挿入)。

| セクション | 範囲 | 種別 |
|---|---|---|
| `brain:legs:liquid` | brain:tasks:legs のうち液体評価の行 (tickLiquidEscape・redirectFailedReturn・consumeRecoveryTerminal) | 自己時間 (self) |
| `brain:legs:other` | brain:tasks:legs の残り (鉱石 leg 予算・tickLongTask・持続採掘・採取の無進捗) | 自己時間 (self) |
| `liquid:seek` | 足場シークの走査そのもの (分割版の 1 回分。stand_escape・保留の seek・岸の経路のどこから呼ばれても同じ名前) | 内側 (inclusive) |
| `move:bodyTick:route` | move:bodyTick の内側の液体経路 (body_sim の route コールバック = liquidBankRoute) | 内側 (inclusive) |

brain:tasks:legs (394) はそのまま外側に残る。`brain:legs:*` は自己時間なので、内側の liquid:seek (や approach:tick 等) を差し引いた値になる。
スパイクの真犯人は「brain:legs:liquid の自己時間」と「liquid:seek」の maxMs を並べれば確定できる。
名前を `brain:tasks:legs:*` にしなかったのは、394 のテスト F2 (`"brain:tasks:` を含む行が 12 本、6 セクションが重ならない) を変えずに済ませるため。

## 2. 足場シークのスライス化 (BP/scripts/dry_scan_math.js 新設 + main.js 挿入)

### 純粋核 `dry_scan_math.js`
- `createDryScan(groups).step(ok, maxCols)`: findDryStand / findDryStandUp と同じ走査 (外周 rr = from..radius、dx 昇順 → dz 昇順、列内は dys 順で最初の ok、距離 `hypot + |dy|*0.5` の厳密な最小、周を見終えてから返す) を、1 回の呼び出しで最大 maxCols 列だけ進めてカーソルを保持する。
- グループ = `a || b || c` の連鎖 + 任意の後段検査 post (水辺区域の `ds && !standOnLiquid && 区域の外`)。post に落ちたら同じグループの残りは試さず次のグループ (原文と同じ)。
- 戻り値の state は `searching` / `found` / `exhausted` の 3 値。**searching は「無い」ではない**。exhausted は全グループを最後まで見た時だけ。確定後は再評価しない。
- `DRY_SCAN.COLS_PER_CALL = 440` (**スライス上限**)。根拠: v0.5.388 以前の stand_escape の既定走査 (findDryStand 半径 10 = 外周 1..10 の 440 列) 1 回分。これは長く毎周期の同期処理として出荷されていた費用なので、1 回の呼び出しの費用をそこまでに抑える。s394 のスパイク (約 9.9 s / 推定 2〜4 万列) から見積もると 1 列あたり約 0.4 ms → 1 呼び出し最大でおよそ 180 ms 程度の見込み (実測で確認すること)。

### main.js の 3 経路 (すべて行挿入。全量版の本文は残し、純粋核が無い抽出実行 = テストの vm では従来どおり全量版が動く)
1. **stand_escape の退避先 (chooseLiquidEscape)** → `chooseLiquidEscapeSliced`
   - 順序は原文どおり: 浮上 → 息継ぎ → 近傍 (findLocal) → 水面の岸 → 水辺区域の移動 (64 本) → 坑道の帰り道。近傍・岸・区域の走査を 1 呼び出し 440 列の共有予算で分割。カーソルは `r.liquidRecovery.escScan` (走査段階・却下集合のサイズが変わったら最初から。基点は開始時の位置)。
   - 走査中は `LIQUID_ESCAPE_SCANNING` を返す (null = 退避先なし とは別の値)。liquidEvalCycle は直後の 1 行でこれを見て、その場で保持 (r.target = 現在地) して true を返す: **stand_escape の記録・ladderNoteNoDest / ladderNoteScanEmpty (空振りの数え上げ)・掘る/置く/泳ぐの選択をしない**。
   - 次の周期は tickLiquidEscape の挿入行 (`recovery.escScan` があれば `liquidEscapeScanContinue`) で続きを回す。周期の頭の noteLiquidEscape (退避回数の記録。escape_cap の元) は 1 評価周期につき 1 回のまま (続きでは数え直さない)。対象の短期 ban・掘進状態を畳む処理は原文と同じものを続きでも行う。
   - 区域の判定 (zone_none の underground / few の記録) は周期あたり 1 回。no_dry_dest は 64 本を最後まで見た時だけ。tunnel_back_none も全部見た後だけ。
2. **保留中の seek (recoveryHoldSeekStep)** → `recoveryHoldSeekSliced` (半径 24 x 13 段 = 2,400 列が 6 回に分かれる)
   - 走査中は return するだけ: **失敗 (scan.fails) に数えず、5 秒の再走査間隔 (recoveryHoldSeekRetryAt) も置かず、fallback / liquidHeldEval も呼ばない**。確定後の扱いは原文と同じ。カーソルは `r.recoveryHoldSeekCursor` (scan 状態・段階・除外が変わったら最初から)。
3. **岸の経路 (liquidBankRoute = body_sim の route、move:bodyTick の内側)** → `liquidBankRouteSliced`
   - 走査中は null (= 経路未選択のまま、body_sim は bank_search のまま次の body tick で再度 route を呼ぶ)。**exhausted の記録・routeReason は走査を最後まで見て無かった時だけ**。4 秒の再走査抑止は走査の途中には掛けない。カーソルは `st.bankScan` (escape・却下集合のサイズ・水面の高さが変わったら最初から)。

### スライス化しなかった経路と理由
| 経路 | 扱い | 理由 |
|---|---|---|
| stand_escape で**溶岩** (liquidWhy=lava) | 同じ分割版を上限 Infinity で 1 回で最後まで | 溶岩の中で退避先の確定を数周期待たせるのは危険。未確定を「無い」とも扱えないので、継続を支えられない |
| stand_escape で**頭まで水没** (submerged) | 同上 | 浮上・息継ぎが取れない時の退避先 (または泳ぎ続行) の確定を待たせると溺水の危険。同上 |
| tunnelDryBack (坑道の帰り道) | 従来どおり同期 | 最大 40 点の点検で半径走査ではない |
| 小半径の findDryStand 呼び出し (坑道の dryStand r8・探索接近 r10・hunt の岸 r6・受け渡し r4/r8・回復の置き場 r3/r4・r2 など) と findDryDiveStart (最大 128 列) | 従来どおり同期 | 1 回が上限 (440 列) 以内。呼び出し側はその場で null に反応する一回きりの判断 (abandonTunnel・retry 等) で、走査中の状態を持てない (分割すると各所に新しい保留状態と挙動変更が要る) |
| swimUpDest 内の岸走査 (r16) | 変更なし | 現行の呼び出しはすべて floatOnly=true で、この走査は実行されない |

## 3. 版上げ
VERSION、BP/RP の description・header・modules・dependencies (両方向) を 0.5.395。

## デルタピン
`tests/v0395_main_deltas.json`: 394 基点 SHA-256 `7168d15f64ba742f393f1569b61b8b2304eeaad572dbe298ed57f8a7341e2084`、**10 ハンク** (すべて行挿入、before 空、計 109 行、挿入行はすべて `v0.5.395` を含む):
import 1 / tickLiquidEscape の続き 1 / legs 計測 3 (begin 1・end+begin 2 行・end 1) / chooseLiquidEscape 分岐 1 / liquidBankRoute 分岐 1 / recoveryHoldSeekStep 分岐 1 / 分割版の本体 99 行 1 / liquidEvalCycle の走査中判定 1。
`tests/v0395_main_normalize.mjs`: `undo395Main` / `normalize395Main` (normalize394Main をチェーン) / `undo394From395Main` / `undo393From395Main` / `undo392From395Main`。
394 層を使っていた 13 本 (test_advisor_changing_actions・test_survey_wantat_progress_cyc2367・test_sustain_2c1_cyc2639・test_v0355/0356/0357/0359_paths・test_v0363_stage3・test_v0382_break_consume・test_v0388_seek_widen・test_v0391_eval・test_v0393_perf・test_water_stamp_cyc2542) を 395 層へ付け替え、test_v0394 の F4 を `undo394Main(undo395Main(main))` に付け替えた。
`tools/regen_v0395_main_deltas.py` (394 と同じ作り。基点の検査だけ 394 用)。

## テスト
新規 `tests/test_v0395_liquid_slice.mjs` (validate.py 末尾に登録、17 テスト):
- A1〜A3: 純粋核 vs main.js の findDryStand / findDryStandUp 原文 (抽出実行)。11 地形 (空・単独・同距離・dy 混在・乱数 5 種など) x 4 構成 (r10・r16x9・r24x13・Up r10) x 除外 2 種 x 上限 4 種 (1・7・440・Infinity) で**結果と accept/dryStandOk の呼び出し順序が完全一致**。`||` 連鎖と水辺区域の後段検査も一致。
- B1/B2: 1 回の評価列数 ≤ 440 (半径 24 x 13 段で 440x5+200)、既定への倒し方、searching の間は point なし・確定後は再評価しない、周の途中で上限に掛かっても早まらない。
- C1〜C4: main.js の chooseLiquidEscape (分割版) vs **394 の原文 (undo395Main で復元して抽出)**。近傍・岸・区域移動・ラダーの広域段で結果・判定順序・記録・r の副作用が一致、呼び出し回数も列数どおり。足場の無い地形では最後の呼び出しまで SCANNING (tunnel_back_none / no_dry_dest を出さない)、完了後は原文と同じ null と記録。溶岩・水没は 1 回で全量。途中で却下集合が変わると最初から。
- D1: 保留の seek が原文と同じ点・同じ失敗処理。走査中は fails / retryAt / fallback / liquidHeldEval に触れない。
- E1: 岸の経路が原文と同じ選択・exhausted。走査中は null で記録なし。liquid:seek は move:bodyTick:route の内側。
- F1/F2: 呼び出し側の区別を実経路 (v0392 fixture の tickLiquidEscape → liquidEvalCycle) で検証。走査中は保持・stand_escape なし・noDest/nullSweeps 0・pick なし・noteLiquidEscape は周期 1 回。完了後のラダー会計は 394 の 1 回呼び出しと一致。途中で岸が見つかる地形では同じ退避飛行。
- G1〜G4: 配線 (分岐行の位置・全量版の本文が不変)、計測点 8 行 (ガード付き・対の数)、デルタ往復 (10 ハンク)、版。

## 変更ファイル一覧
- 新規: `BP/scripts/dry_scan_math.js` / `tests/test_v0395_liquid_slice.mjs` / `tests/v0395_main_deltas.json` / `tests/v0395_main_normalize.mjs` / `tools/regen_v0395_main_deltas.py` / `PATCH_v0.5.395_README.md`
- `BP/scripts/main.js` (109 行挿入のみ) / `BP/scripts/config.js` (VERSION のみ) / `BP/manifest.json` / `RP/manifest.json`
- `tools/validate.py` (末尾に 395 ブロック)
- normalize 付け替え: 上記 13 本 + test_v0394_approach_cost (F4 の付け替え・F5 の版ピン)
- 版ピンのみ 394→395: test_goap_2c_audit_cyc2631_a01 / test_inspect_move_ttl_cyc2637_a02 / test_inspect_need2_cyc2640_a03 / test_phase2_h1_baseline_cyc2621_a02 / test_pickup_actflicker_cyc2637_a03 / test_pickup_ban_clock_cyc2633_a03 / test_pickup_segloss_cyc2640_a04 / test_r06_wholepath_cyc2579 / test_reach_a03_03_cyc2604 / test_reach_audit_cyc2639 / test_rest_noexit_cyc2580 / test_resteer_samekey_carry_cyc2634_a02 (エスケープ形) / test_survey_wantat_progress_cyc2367 / test_sustain_suspend_exit_cyc2640_a02 / test_v0352〜0356_paths / test_v0377_approach (エスケープ形) / test_v0377_cave_migration (エスケープ形 2 か所) / test_v0379_cave_ore / test_v0380_cave_ore_watch / test_v0381_session_owns_work / test_v0382_break_consume / test_v0382_collect_once / test_v0383_escalate_defer_unreach / test_v0384_escalate_keys / test_v0385_survey / test_v0386_resume_hold

## 検証状況 (重要)
作業環境で node / python の実行 (`node --check` を含む) が権限で拒否されたため (393/394 と同じ)、**新規テストも既存テストも実行できていない**。機械的に確認したこと:
- `grep -v -F 'v0.5.395' BP/scripts/main.js | sha256sum` が 394 基点 `7168d15f…2084` と一致 (= main.js の変更は v0.5.395 印の行挿入だけ)。
- デルタ JSON の after の連結 (`jq -j '.changes[].after'`) と `grep -F 'v0.5.395' main.js` の出力の sha256 が一致。offset は `grep -b -n '^'` (行頭のバイト位置) から取り、`head -c <offset> | wc -l` = line-1 を抜き取りで確認。
- 版ピン: 通常形・エスケープ形・配列形・description 形とも、tests/tools/BP/RP に 0.5.394 のピンが残っていない。manifest は jq で header/modules/dependencies 両方向とも [0,5,395]。
- validate の FLEE-DX-COMMENT-01 (行中 `; //` の後のコード)・旧名残存の検査に掛かる行が無いことを grep で確認。

コーディネーター側で最初に以下を実行してほしい:
```sh
node tests/test_v0395_liquid_slice.mjs
node tests/test_v0394_approach_cost.mjs; node tests/test_v0393_perf.mjs
node tests/test_v0392_swim.mjs; node tests/test_v0392_recover.mjs; node tests/test_v0391_eval.mjs; node tests/test_v0390_ladder.mjs; node tests/test_v0389_ladder.mjs
node tests/test_v0388_seek_widen.mjs; node tests/test_v0387_resume_seek.mjs; node tests/test_v0386_resume_hold.mjs
node tests/test_v0340_liquid_footing.mjs; node tests/test_v0343_fixes.mjs; node tests/test_v0344_fixes.mjs; node tests/test_v0345_paths.mjs; node tests/test_v0346_paths.mjs
node tests/test_v0353_paths.mjs; node tests/test_v0354_paths.mjs; node tests/test_v0355_paths.mjs; node tests/test_water_stamp_cyc2542.mjs
python3 ~/workspace/lizebench/tools/check_pin_drift.py .
python3 -u tools/validate.py
```

## 申し送り
- **実行未確認**。test_v0395 の列数・呼び出し回数の期待値 (例: lake14 で 5 回、ocean+区域で ceil(38,833/440)=89 回、F1 で 5 回) は手計算。外れた場合はまず地形と手計算を見直し、上限 (440) や実装の意味論は動かさないこと。
- **待ち時間とのトレードオフ**: 1 回の費用は上限で抑えたが、最悪の結論 (区域 64 本まで全部見て dest=none) は脳ループ (10 tick ≒ 0.5 s) で約 89 周期 ≒ 45 秒かけて出る (従来は 1 周期で約 10 秒固まり、それを毎周期繰り返していた)。この間リゼは水上 (頭は水面上) でその場保持。近傍・岸だけなら 5 周期 ≒ 2.5 s。保留・再開の条件 (60 秒ガード等) は禁止事項に従い変えていないので、区域まで見る最悪ケースでは 60 秒ガードまでに評価できる周期数が減る。実測で `liquid:seek` の calls と、stand_escape dest=none までの時間を見て、必要なら COLS_PER_CALL (1 定数) を調整する。
- 水没・溶岩の経路は分割していないので、スパイクがそちら (swim_up_none の直後など) で残るなら次段で扱う (浮上・息継ぎを走査より先に毎周期評価する構造なので、水没中の保持を安全に入れられるかの検討が要る)。
- 分割走査は列ごとに別の tick の世界を見る。地形が静的なら全量版と同一 (テストで確認)。走査中に地形や観測 (recoveryObservedCell) が変わった場合の結果は「各列を見た時点の世界」に基づく。カーソルの基点は開始時の位置で、漂流しても作り直さない (流れのある水で作り直しが続いて永久に終わらない事態を避けるため)。
- 走査中の保持の周期で `ladder && !clear` (水没でも溶岩でもないが溶岩が隣接) の場合、ladderNoteEvalSkip が保持の周期ごとに数えられる (記録のみ。稀)。
- 全量版の本文 (chooseLiquidEscape / recoveryHoldSeekStep / liquidBankRoute の原文と wetZoneRelocate) は製品では到達しない (純粋核が import されているため) が、vm で抽出実行する既存テストと 394 との比較のために残している。整理するなら、それらのテストを分割版へ移してから。
- BDS 実測 (s395) では: `brain:legs:liquid` (自己時間) と `liquid:seek` の maxMs、`move:bodyTick:route` の maxMs、brain:tasks:legs の maxMs が 1 呼び出し 440 列相当まで下がるかを確認する。
