# PATCH v0.5.386 — 退避注文の保留と再開（RESUME-HELD-01／DEFER-KEY-FOLLOW-01／VIS-386）

根拠: `BRIEF_v0386.md`。BRIEF が挙げるツリー外の分析資料は実装時に読めなかった（権限）。BRIEF とコードだけを根拠にしている。

**テストは一度も実行していない**（`node` の実行が権限で拒否された）。

> コーディネーター検証（実装後）: 新規テスト `test_v0386_resume_hold` 19/19 合格。変更のあった既存テストは全件実行し合格（全体経路の normalize 合成へ v0386 層を組み込み済み、`test_v0380_cave_ore_watch` の C1 は gate 呼び出しの新書式へ追随）。デルタピン `tests/v0386_main_deltas.json`（9件・往復検証済み）を生成し、ピンドリフト照合は 567 件中 0。全量 validate は Muse 本体の検証工程で行う。

## 変更内容

### 単位1: RESUME-HELD-01

- 退避終端（`reason != "resume"`）で採取セッション未所有の採取注文は、破棄せず held スロットへ退避する。終端の発火条件と handoff（stay_anchor・迎え要請）は変えていない。
- 再開条件: 乾いた足場に接地・所有者 present・HP 既知で 50% 以上・危険距離 6 以上・退避時と同じ次元。
- 再開は 1 注文につき 2 回まで。3 回目の終端は従来どおり破棄する。
- held が埋まっている時、保存に失敗した時、採取注文でない時は従来どおり破棄する。
- 記録: `mission:recovery_hold`／`recovery_hold_resume`／`recovery_hold_exhausted`／`recovery_hold_skip`（why=slot／save）。
- 純粋核は新規 `BP/scripts/recovery_hold_math.js`。

### 単位2: DEFER-KEY-FOLLOW-01

`noteDeferCap`／`deferSpent` は、近傍一致したエントリを現在のキーへ付け替える（`caps`／`defers`／`at` は保持、`firstKey` は観測専用）。TTL 超過は付け替えずに削除し、付け替え先が既にあれば合体しない。定数と 2 段階の設計は同じ。

### 単位3: VIS-386（観測のみ）

- `approach:remedy` に `stance`（経路の最終到達セル）と `plan`（`planFingerprint`）。
- ore watch の降格スナップショットに `support`（`byKind`／`pairs`／`restoreLeft`）。`hold:self_support` が起きた時だけ現れる。

## 設計判断

### 退避用セッションは再開が成立したら解放する（BRIEF に無い追加。確認してほしい）

BRIEF の手順のままだと、再開後もセッションが active に残る。すると次の終端は「所有済み」の保護経路に入り、**再開上限 2 回が一度も効かない**。さらに原木の注文がセッション所有になり、通常の期限切れや中断の出口が止まる。

そこで退避で作ったセッション（`memory.recoveryHold` を持つ）は注文の運び役とした。

- 活性化は指示どおり supervisor の suspended 分岐と `gatherSupervisor.resume` が行い、成立した時点で解放する（終端記録は作らない）。
- 活性化前に次の終端が来た場合も、所有済みとは扱わず回数に数える。
- 活性化の根拠が得られない形（子ミッションが無い、mission が suspended、step の対象が違う）になった運び役も解放し、既存の出口へ返す。
- 解放後、採取セッションの条件を満たす leg には従来の生成ブロックがセッションを作る。
- 回数は注文側（`recoveryHoldCount`、longtask と mission）が正。

### longtask leg の採取判定

`longtask.phase` が `legs`（または未設定）、`sustainToolRemake` でない、`legs[legIdx].type === "gather"`、`sustain` でない。`hunt`／`craft`／`smelt` と納品相は対象外。

単発 mission は現在 step が `gather_block`。ただし `order.legsOnly` で longtask が無いもの（建築などの工程）は対象外にした。

### cb_order を空にする根拠

`persist_registry.js` で cb_order は「書き込み専用記録」で、読み戻して注文を復元する経路は無い。注文本体は cb_gather の `held.savedOrder` に残る。再開時は cb_mission と cb_longtask を書き戻し、cb_order は書き戻さない。

保留注文（道具・防具一式・条件）は cancel と同じく畳み、`session.attachments` から再開時に戻す。

### 再開ドライバの置き場所

`tickGatherSupervisor` の `restoreGather` の直後。復元済みの held を読め、後続のセッション生成より前に運び役を active に置けて、注文が無い間も毎回呼ばれるため。

## 設計値

| 項目 | 値 |
|---|---|
| `RECOVERY_HOLD.MAX_RESUMES` | 2（**段階5の校正対象。実測値ではない**） |

## 未決事項・既知の制限

- 保留中に別の指示を出すと、その指示が終わって条件が揃った時点で保留注文が自動で再開する。
- 保留中の別の指示で水場終端が起きると、スロット占有のため従来どおり破棄する。
- 保留中は held が埋まるので、採取セッションが保留状態の注文の差し替えは「先に再開または中止」で断られる（既存の held と同じ）。
- 接地できないまま（水中で迎え待ちなど）なら自動再開しない。期限は設けていない。
- 再開から活性化までの間は運び役が suspended の採取セッションなので、`tickMission` は進行せず、対象の観測（found か absent）を待つ。観測が unknown のまま続く地形では動かない可能性がある。実機で確認してほしい。
- 失敗 ingress の再配置は best effort。終端時に `liquidRecovery`／`waterExit` が無ければ種付けしない。
- 退避時の発話は従来の「中断しました」のままで、後で再開することは伝えない。

## 二重実装の記録（deferGate）

`cave_approach.js` の `deferGate` は製品コードから呼ばれず、`main.js` 側に等価なロジック（`caveDeferSpent`／`caveDeferNoteCap` と短期カウンタ）がある。本版では統一も削除もしていない。

## main.js の規律

既存行への行内編集と末尾の `// ===== v0.5.386:` ブロックだけ。末尾より前の行数は変えていない。デルタピンはコーディネーターが生成する。
