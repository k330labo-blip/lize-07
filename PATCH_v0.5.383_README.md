# v0.5.383 パッチノート（ミッション層ループからのエスカレーション＋保留の錨追従＋到達不能学習＋観測追加）

382 の受け入れ計測（s382-a/b/c、有効 61 run）の分析に基づく。**注意: 実装担当は `~/workspace/work-v383-analysis/ANALYSIS.md` を読む権限が無く、根拠は BRIEF_v0383.md の「分析の要点」だけである**（下記「未決事項」）。分析節への個別参照は付けていない。コーディネーターが ANALYSIS の該当節と照合すること。

## 根拠（BRIEF の要約）

- 最深到達段: collect 20（33%）／chosen 落ち 8／入洞のみ 2／認定のみ 2／**認定以前で落ち 29（48%）**。
- **N1（24 件・39%）**: 採取セッション自体が始まらない。discover_eval=0・gather:* 皆無。全件に swim_through 反復署名。
- **E1**: 入洞保留の錨キーが掘削前線と共に動き、保留 73 回でも DEFER-CAP に届かない。認定対象は Bot 自身の掘削空間。
- **遠方鉱石型**: d≈22 の地表鉱石に goal_unreachable 6〜12 回・cave:return 最大 28 回。380 の台帳がエピソードを跨がない。
- **隣接 hold 枯渇型**: b-c21 の d=0.5（B3 領域）。

## 修正1 SESSION-ESCALATE-01（本命）

### 調査で分かったこと
- 採取セッションは `tickGatherSupervisor`（main.js）で、`eligible = leg && ownsGatherLeg(...) && !sustain && !!(r.mineLeg || r.oreSearch || Number.isFinite(leg.depth))` の時にだけ作られる。ミッション層（biome_escape／wood_search／surface_exit／liquid の脱出）が回っている間は、`mineLeg` 等の前提が立たないため eligible が偽のまま、セッションが始まらない。
- ミッション層の各サブタスクは `noteFail` へ既存 EV キー（`mission:biome_escape`, `mission:surface_exit`, `mission:wood_search_move`, `liquid:swim_through`, `liquid:stand_escape`, `longtask:suspend_no_progress_exhausted` ほか）を残す。サブタスクの「やり直し」を数えるには、この既存キーが最も副作用が小さい。

### 実装方式: (b) サブタスクの見送り ＋ セッション開始の前提緩和（併用）
- 純粋核 `BP/scripts/session_escalate.js`（新規）に、試行の数え・進捗評価・発火判定を置いた。main.js は薄い配線のみ（末尾 `// ===== v0.5.383:` ブロックの `escalateTick` / `escalateNoteAttempt`）。
- **試行**: `noteFail` の入口（行内追記）で `ATTEMPT_KEYS` を数える。`mission:wood_search_move` は `state=selected` のときだけ。安全系（`recovery:*`／`safety:*`）は数えず、発火を止めるフラグだけ立てる。
- **進捗**（既存シグナルのみ。1 つでもあればカウンタを 0 に戻し、割り込まない）:
  1. ミッション／longtask の段の遷移（`mission.id`・`currentStep`・`longtask.legIdx`）
  2. 段の所持数 `step.have` の増加
  3. 身体破壊の成功の増加（`r.lastBreak.ok` の時刻）
  4. 目標（`r.target`）までの最短距離を **乾いた足場にいる間に** 3 ブロック以上更新
- **swim_through は進捗に含めない**: 泳いでいる間（`bot.isInWater`／`isSwimming`）は距離の更新を数えず、距離の基準も作らない。泳ぎながら大きく移動しても進捗にならない（テスト A3・B1）。
- **発火条件**: 進捗ゼロの試行が `ESCALATE.ATTEMPTS = 6` 回、かつ安全（HP≥50%・危険距離≥6・hpKnown・安全系 EV なし）、かつセッションを持てる leg（`ownsGatherLeg`＝鉱石系）、かつその leg では未発火。
- **N=6 の根拠**: 既存の環境脱出の上限（`biome_escape` は 10 分で 4 回目を始めない＝3 回、`biome_escape_stuck` は 20 秒×3 回）を 2 周分許す値。脱出が効く場合は 1〜3 回で距離の進捗が立つので、6 回続けて進捗が無いのは同じミッション層へ戻り続ける形（N1）。時間・tick の期限は新設していない。距離の 3 ブロックは `biome_escape` の既存の進捗判定（3 ブロック）と同値。
- **発火時の動作**: ① `r.gatherEscalate = {armed, item, legId}` を立て、`eligible` に合流させて、`mineLeg` 等が無くてもセッションを開始させる（(a) の「前提を外してセッションを始める」側）。② `biome_escape` を畳み `biomeEscapeOffUntil`（既存機構の 10 分）を設定、`surfaceExit` を `clearSurfaceExit` で畳む（(b) のサブタスク見送り）。③ EV `gather:escalate`（reason／attempts／byKey／leg／wet／bestDist／n）。
- **(a) 「水場を掘る・積む」への前提切り替えは実装していない**: 水場を掘る・積む処理（P1/P3 の fillLiquidNear・startDigUp）は既存で、本パッチでは新たな呼び出しは足さなかった。セッションが始まれば既存の洞窟戦略・branchmine の PLAYER-MOVES が走る、という前提。実機での確認が必要（未決事項）。
- **セッションを持てない leg（原木など）**: 見送り、`gather:escalate_skipped reason=no_owned_leg` を 1 回だけ残す（観測用）。N1 の実体がこの形だった場合は本修正では効かないため、EV で確認できるようにした。
- 守ること: (a) 進捗がある間は発火しない／(b) EV `gather:escalate`／(c) 安全系は数えず、発火も止める／(d) 泳ぎは進捗ではない。

## 修正2 DEFER-ANCHOR-01

- `caveEntryDeferDecision` のキー一致を、完全一致から **近傍の連鎖**（`caveDeferSameKey`: 同種キー `p:`/`c:`/`t:` で各軸 ±`CAVE_ENTRY_DEFER.NEAR`=4）へ。main 側は `continue` 時に `r.caveDefer.key` を最新の保留キーへ追従させる（1 歩あたりの半径で連鎖するので、前線が動き続けても同じ保留として数え続ける）。
- DEFER-CAP の台帳（`cave_approach.js` の `deferLedgerKey`／`deferSpent`／`noteDeferCap`／`deferGate`）も近傍キーで引く（錨が動いても使い切りを引き継ぐ）。
- **NEAR=4 の根拠**: 1 評価（RESCAN 2 秒）で掘削前線が進むのは 1〜2 セル。4 はその倍で、別区画（錨の種別違い・数ブロック以上離れた）を巻き込まない。
- **自己掘削区画の除外**: Bot 自身の破壊成功セルを `r.caveSelfDug` に記録（tickWork と breakForPath の成功点。自分の行為の事実のみ。新しいワールド読みなし）。認定候補のセルの `SELFDUG.RATIO=0.8` 以上が自己掘削で、`MIN_CELLS=4` 以上なら `cave:skip reason=own_origin` で入洞対象外（保留状態も解除、60 秒クールダウン）。確定できない（記録なし・一部のみ・小さい）場合は従来どおり（UNKNOWN を ABSENT にしない）。RATIO=0.8 は自分の坑道が自然洞窟へ数セル貫通した形を巻き込まず、掘削空間そのものが区画になった形だけを確定する値。

## 修正3 UNREACH-LEARN-01

- 380 の到達不能台帳（`cs.unreach`、エピソードごとに作り直し）を `r.caveUnreachCarry` に保持（次元が変わったら作り直し）。`caveOreUnreachNote` は同じ台帳へ書き、`caveSkipView` は `cs` が無くても保持台帳を合成する。
- TTL: 基本 300 秒（`UNREACH_TTL_MS`、rejectCaveOre の作業 ban と同値）は据え置き。**同じクラスタが再び到達不能になるたび `hits` を積み、TTL を最大 3 倍（`UNREACH_TTL_HITS_MAX`=3、=15 分）まで延ばす**。無期限の粘着はしない。
- 観測による失効: 従来の `basis_changed`（クラスタ近傍の新しい観測）に加え、`cell_changed`（クラスタのセルが「鉱石でない」と観測された＝地形変化・掘り尽くし。UNKNOWN は変化とみなさない）を追加。再観測／地形変化があれば再評価される。
- 遠方降格: `caveDirectOres` に `farD` を追加し、`pos` から 16 ブロック超の鉱石は直接目標にしない（入洞時・再取り込みの 2 箇所）。**16 = 既存の `CAVE.SHALLOW_RADIUS`**（浅い洞窟として扱う半径）。s382 の d≈22 は降格対象、近づけば（≤16）再び直接目標になる。通常の区画認定・探索の鉱石としては従来どおり残る。

## 修正4 B3（self_support の立ち位置作り直し）— **見送り**

- 調査: `self_support` は掘削ゲート（`dig_gate.js`）が「対象が支持セル自身」で返す hold で、main.js の SUPPORT-RESTORE-01（`tickWork` の差し替え→主対象への復帰）と、1 マス縦穴用の tunnel 免除が既に絡む。立ち位置は接近層（approach.js／cave_approach.js）だけでなく work_access.js の `stand` 選択・body の歩行目標にも出所があり、候補生成から支持セルを除外すると、接近層・作業層・掘削ゲートの 3 者の契約が同時に動く（影響範囲が広い）。
- 判断: BRIEF の裁量条項に従い**見送り**。分析で実例が b-c21 の 1 件（d=0.5）のみで、根拠に対して変更の射程が大きい。
- **次に必要な計測**: `work:hold_exhausted`／`lastDigHold(why=self_support)` 発生時の ① 目標セルと支持セルの距離 d（0.5 / 1 / それ以上）② `r.work.stand` の有無と由来（接近層の arrived か work 自身の stand か）③ 目標がセッション鉱石か dig_first 子作業か。382 の `digFirst`／`childDone` に加えて self_support の発生数を run ごとに数え、d≤1 が複数 run で再現するなら立ち位置候補の除外を実装する。

## VIS-383（挙動不変）

- `branchmine:dive_block`: `why／at／moved／n` を EV フィールドへ（`noteFail` の evFields）。
- `cave:skip reason=entry_deferred_work`: `workKind`（main／child／none）・`workVia`・`workType`・`workCell`。
- `cave:discover_eval`: `missCells`（own／noComp／other の先頭 `ORE_MISS_CELLS_MAX`=3 件の座標を `;` 区切り。miss が無ければ載せない）。分類器は `oreMissCells` を追加（既存の `oreMiss` の形は不変）。
- recovery 系: `gather:escalate_watch`（進捗ゼロの試行が 3 に達した時に 1 ストレッチ 1 回: 直近キー・メッセージ・byKey・段・距離基準・have）。発火時の `gather:escalate` にも byKey／wet／bestDist を載せる。

## 変更の範囲

- `BP/scripts/main.js`: 既存行の**行内編集＋末尾の `// ===== v0.5.383:` ブロック追記**。末尾以外の行数は不変（14115 → 14179、増加は末尾 64 行のみ）。行内編集: 9223 行の import（2 本追加）／`noteFail`（試行の記録）／`tickWork`・`breakForPath` の破壊成功点（自己掘削の記録）／`branchmine:dive_block`／`caveOreMissFields`／`caveSessionDiscover`（自己掘削スキップ・farD・保留キー追従・作業種別）／`caveOreUnreachNote`・`caveSkipView`／`caveDirectRefresh`／`tickGatherSupervisor`（`escArmed`）。
- 新規: `session_escalate.js`、`cave_selfdug_math.js`、`tests/test_v0383_escalate_defer_unreach.mjs`。
- 変更: `cave_explore.js`（`caveDeferSameKey`・NEAR・`caveDirectOres.farD`・`oreMissCells`）、`cave_approach.js`（台帳の近傍キー）、`cave_ore_watch_math.js`（hits・TTL 倍率・cell_changed）。
- 新しいワールド読み・広域走査・teleport・飛行・時間期限は無い。末尾ブロックの 4 桁以上の定数は `600000`（`biomeEscapeOffUntil` の既存 10 分＝A6 §2 と同値の再利用）だけ。

## テストと版ピン

- 新規 `tests/test_v0383_escalate_defer_unreach.mjs`（A 純粋核 13／B main.js の実関数 9／C 静的ピン 4）。`tools/validate.py` の 382 ブロックの直後に登録。
- 382 の 2 テスト（break_consume の C3/C5、collect_once の C5）は「382 マーカー〜ファイル末尾」を対象にしていたため、383 ブロックを除くよう終端を `// ===== v0.5.383:` へ（契約の意図は不変）。
- 版ピンの付け替え: config／BP・RP manifest（header・modules・相互 dependencies）と、現行版ピンを持つ tests（IMPLEMENTATION_REPORT_v0383.md に一覧）。`test_resteer_samekey_carry_cyc2634_a02.mjs` A1 も付け替え済み。
- **履歴バイト契約（デルタ JSON／normalize）は未生成**（コーディネーターが main.js の編集完了後に再生成する）。v0382 のデルタに依存する全経路テスト（advisor／v0355／v0356／v0357／v0359／v0363／v0382 C5）は、383 の main.js 編集のぶん再生成まで失敗する想定。

## 未決事項

1. **ANALYSIS.md 未読**: 読み取り権限が無く、分析節との照合ができていない。N1 の実体（どの leg・どのミッションでセッションが始まらなかったか）は BRIEF の要約からの推定。
2. **N1 が原木 leg（level 0）の場合は修正1 が効かない**: `no_owned_leg` で見送り、`gather:escalate_skipped` を残す。この EV が出る run があれば、次版で「後続の鉱石 leg へ進める」形（longtask の leg 前進）を検討する。
3. セッション開始の前提緩和（`mineLeg` 無し）で、洞窟戦略・branchmine が `mineLeg` 無しで正しく回るかは実機未確認。`gather:escalate` の後に `gather:strategy`／`cave:discover_eval` が出るかを s383 で確認する。
4. 水場を「掘る・積む」へ切り替える (a) の積極形は未実装（上記）。
5. **node 実行不可**: この実装セッションでは `node` の実行（構文チェック・新規テスト・既存テスト）が権限で拒否された。構文・テストは未実行で、目視と手追いの検証のみ。コーディネーターが実行して確認すること。
