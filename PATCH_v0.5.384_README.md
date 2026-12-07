# PATCH v0.5.384 — SESSION-ESCALATE-01 を実際に発火させる (ESCALATE-KEYS-02 / PROGRESS-IDENTITY-01 / SKIP-HALF-01 / VIS-384)

根拠: `CODE_INVESTIGATION_v384.md`（s383-a で escalate 発火 0 件。4 機構の重なり）。

## 変更内容と調査の 4 機構との対応

| 機構（調査） | 修正 | 内容 |
|---|---|---|
| 1. 数え上げ集合の欠落（主因） | A ESCALATE-KEYS-02 | `ATTEMPT_KEYS` に `liquid:escape_exhausted`（キー全体）、`liquid:bank_route`（detail が `state=rejected`／`state=exhausted` のみ）、`liquid:surface_handoff`（detail が `why=no_observed_route` のみ）を追加。フィルタは `noteAttempt` の detail 正規表現（wood_search_move 前例）。detail が無い bank_route／surface_handoff は数えない。float_drive／float_assist の生イベント、bank_route の selected／arrived、surface_handoff の why=observed は数えない（進捗がある間は割り込まない原則）。 |
| 2. 数えられるキーの間引き・頭打ち | A（swim ラッチ） | swim_through の発行側 30 秒間引き（`r.swimNoteAt`）は不変。間引き手前（main.js `liquidEscapeNeeded` の footing 判定直後）で `escalateSwimEpisode` を呼び、水没エピソードの立ち上がりで 1 回だけ試行を数える。ラッチ `r.swimEp = {counted}`。解除は (a) `footing` を得た時（liquidEscapeNeeded の footing 分岐）、(b) `busy && wet` でなくなった時（tickLiquidEscape 既存の `!busy \|\| !wet` 分岐）。ラッチ中は swim_through の再発行（30 秒ごと）を `escalateNoteAttempt` が数えない → 1 エピソードで swim 由来は最大 1 試行。tick ごとの生カウントはしない。 |
| 3. 進捗リセットの介入（dist の目標書き換え） | B PROGRESS-IDENTITY-01 | `evalProgress` のスナップショットに `targetKey`（r.target の floor セルキー）を持たせ、目標が前回から変わった評価では dist を進捗に数えず bestDist を現在距離で初期化。さらに液体脱出中（`r.liquidEscape`／`r.liquidRecovery` → `cur.liq`）は dist を評価せず、基準も持ち越さない（終了 tick で張り直し）。step／have／break は独立のまま。同じ目標で DIST_STEP 以上縮めば従来どおり進捗。 |
| 4. 原木 leg のデッドゾーン | C SKIP-HALF-01 | `no_owned_leg` に落ちた時も、発火時と同じ見送り半分（biomeEscape 畳み＋biomeEscapeOffUntil 10 分延長、clearSurfaceExit）を実行し、試行を消費（`consumeAttempts`＝0 に戻す）。`markFired` は使わず発火済み扱いにしない・セッションは armed にならない。`gather:escalate_skipped` の記録ラッチは (理由, leg) 単位（`shouldNoteSkip`）。leg が変われば再記録。見送り半分自体は閾値到達のたびに実行。 |

### VIS-384
- `gather:escalate_progress {signal, attempts, last}`: 進捗リセット時に attempts>0 だった時だけ記録（signal は複数なら `step+break` のように列挙、attempts はリセット前、last は直近の試行キー）。
- `gather:escalate_skipped` に `reason=unsafe|already_fired` も追加（`no_owned_leg` と同形式・(理由, leg) ごとに 1 回）。
- `gather:escalate` に `liq`（liquidEscape／liquidRecovery の有無 1/0）。

## 閾値
**ATTEMPTS=6 は据え置き**。想定経路: 1 水エピソード = swim 立ち上がり 1 ＋ stand_escape 1 ＋ 失敗イベント（escape_exhausted／bank_route exhausted／surface_handoff no_observed_route のいずれか）≥1 ＝ 3 試行、2 エピソードで 6（テスト A9／B2 で再現）。実機で 3 試行/エピソード未満の形（stand_escape 無し等）が支配的なら 3 エピソード必要になるが、数え方の範囲内。校正は実機データ（次回の escalate_progress／escalate_watch）を見てから判断する。

## 付随発見（今回の対象外）
`mission:recovery_terminal` の後に注文が再開されない問題（c08／c18 で終端後 約16分、知覚系 EV のみ）は SESSION-ESCALATE-01 の機構外。**今回は実装しない**。escalate は mission／longtask の存在が前提のため、この状態では原理的に何もできない。別版で扱う。

## 残った未決事項
- 進捗リセットの真の発生源は未確定（VIS-384 の escalate_progress で次回確定できる）。B の同一性チェックは最有力候補（dist の目標書き換え）への対処であって、他（step／wipe）が支配的なら未解決のまま。
- escalateTick の wipe（mission／longtask が一瞬 null になる区間）はそのまま。
- 見送り半分は液体側状態（r.liquidEscape／float 状態）には触れない（溺れ進行中の安全判定を弱めないため）。水ループ自体への介入は無い。
- main.js の絶対行ピン: 既存行への行内編集（import 行・liquidEscapeNeeded 行・tickLiquidEscape 行）＋末尾ブロックのみ。行数増減は末尾のみ。デルタピン（v0384_main_deltas.json）はコーディネーターが再生成する。

## 変更ファイル
BP/scripts/session_escalate.js、BP/scripts/main.js、BP/scripts/config.js、BP/manifest.json、RP/manifest.json、tests/test_v0384_escalate_keys.mjs（新規）、tests/test_v0383_escalate_defer_unreach.mjs（追随）、tests/test_v0361_p3.mjs（追随）、tools/validate.py、各 tests の版ピン。
