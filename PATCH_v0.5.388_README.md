# PATCH v0.5.388 — RESUME-HELD-03（seek 候補の枯渇対策）

## 状態: 実装・検証完了（validate 全合格）

実装は Claude Code、検収・実行検証はコーディネーター（Muse）が実施した。Claude のセッション内では node／python3 の実行が権限で拒否されたため、テスト・差分ピン生成・ドリフト照合・validate の実行は全てコーディネーター側で行った。

- 差分ピン `tests/v0388_main_deltas.json` 生成済み（17デルタ、normalize 往復で 387 公式 main.js とバイト一致を確認）
- 新規テスト 17/17、386 テスト 19/19、387 テスト（seek 16/16・speed 17/17）、全体経路7件・行番号ピン系・版ピン系の変更ファイル全件合格
- ピンドリフト照合: 567件・ドリフト 0
- validate.py 内蔵の数え上げピン: 77件を機械照合し不一致 0（検証前に実施）
- **validate.py 全合格: OK 1,899／FAIL 0、EXIT=0**（2回目。1回目はテスト側ピンの追随漏れ4件のみで不合格、本体起因ゼロ。詳細は「ピンの照合」節）
- 編集前の main.js 控え `.main_387_base.js` は公式 387 とバイト一致を確認のうえ削除済み

## 変更内容（4項目、すべて BP/scripts/main.js）

1. **EV に理由を載せる**: recovery_hold 系6イベント（exhausted／skip slot／skip save／hold／resume／wait）の `noteFail` に `evFields` を追加。Error の文面と分岐は不変。
2. **seek の段階拡大**: `findDryStand` に任意の第5引数 `dys`（既定は従来の6値）。`recoveryHoldSeekStep` は `r.recoveryHoldSeekScan = { stage, fails }` を持ち、候補ゼロ3回連続で次段階へ。
3. **dryStandOk の緩和**: 直下レベル（y-1）の4近傍の非液体要求を削除。
4. **フォールバック**: 最大段階で候補ゼロなら (a) `recoverySwimGoal` の接地セルを seek 目標に、(b) 無ければ保留中1回だけ `startDigUp(bot, r, "liquid_no_dest")`。`tickRecoveryHandoff` に dig への譲歩分岐を追加。

`recovery_hold_math.js` と `recoveryFooting` は変更していない。

## 設計値と根拠（実測で校正していない）

| 段階 | 半径 | dy | 滞在 |
|---|---|---|---|
| 0 | 10 | -2〜+3（従来と同一） | 3走査 ≒ 15秒 |
| 1 | 16 | -4〜+4 | 3走査 ≒ 15秒 |
| 2 | 24 | -6〜+6 | 保留が終わるまで |

根拠は BRIEF_v388.md の分析（半径10で約190回候補ゼロ、凍結 y が地表より 5〜7 高い run がある）。

### dryStandOk 変更の影響範囲

`dryStandOk` は全呼び出しで共有される（`findDryStand`／`findDryStandUp`／`findDryDiveStart` 経由の螺旋・坑道・湿地帯の移動・狩りの岸待ち・納品位置、`tickDigUp` の完了判定、洞窟の経路記録、遠征の足場など）。どれも「段差1の岸の水際列」を新たに足場と認める。

残る不変条件: 足・頭が air、直下が固体かつ非液体、足元レベルの4近傍が非液体。

## BRIEF からの逸脱と判断

1. **隣接フォールバックは `recoveryFooting` を満たす戻り値だけ採る。** `recoverySwimGoal` は隣接が無いと真上の遊泳点（接地しない）を返す。そのまま採ると水中では dig にほぼ到達しない。
2. **dig は handoff が `rescue_wait` の時だけ始める。** `safety` 中や handoff が無い時は `tickDigUp` が駆動されず、30秒の期限で1回分を失う。
3. **`exitTunnelIfNeeded` は保留の dig を駆動しない（1条件追加）。** handoff と同じ周期に `tickDigUp` をもう一度呼ぶため。
4. **譲歩分岐で `r.excavationMove = "dig_up"` を立てる。** 既存の `tickLiquidDig` と同じ扱い。
5. **dig を止める時は、自分の `excWalk`（reason=dig_up）も消す。**
6. **`recoveryHoldDigUsed` は保留が消えた時と再開成功時だけ戻す。** 別の注文が割り込んだだけなら残す（「保留中1回」を守る）。段階は BRIEF どおり掃除分岐で戻す。
7. **387 テストの足場を変更。** `test_v0387_resume_seek.mjs` の世界は「十字の中央だけが候補になる」前提だった。項目3で岸の列も候補になるため、十字を柱1本にした（断言は変えていない）。本体の意図した変化への追随。

行数: 行が増えたのは末尾の `recoveryHoldSeekStep` 以降だけで、それより前はすべて行内編集。

## テスト（コーディネーターが実行）

- 新規 `tests/test_v0388_seek_widen.mjs`（T1〜T6）: **17/17 合格**。`tools/validate.py` に登録済み。
- `test_v0386_resume_hold.mjs` 19/19、`test_v0387_resume_seek.mjs` 16/16、`test_v0387_speed.mjs` 17/17。
- 全体経路（normalize 合成）7件・行番号ピン系（sustain_2c1 33/33、water_stamp 9/9、survey_wantat 15/15、sustain_2c_audit 43/43、goap_2c_audit 20/20）・版ピン系の変更ファイルは全件合格。
- validate.py: **全合格 OK 1,899／FAIL 0（EXIT=0）**。

## ピンの照合（機械照合の結果）

- `check_pin_drift.py`: **567件・ドリフト 0**。
- validate.py 内蔵の数え上げピン（main_src.count の単一行形）: **77件を機械照合し不一致 0**。
- 行番号ピン: 行の追加は recoveryHoldSeekStep 以降のみのため付け替え不要で、上記テスト群の合格で実証済み。
- **validate 1回目の不合格4件は全てテスト側ピンの追随漏れ（本体起因ゼロ）で、コーディネーターが付け替えて解消した**:
  1. `test_resteer_samekey_carry_cyc2634_a02` A1 版ピン（正規表現エスケープ形 `0\.5\.387` のため実装側の grep で漏れた。前科のあるピンそのもの）
  2. `test_v0377_approach` I1 版ピン（同形）
  3. `test_v0377_cave_migration` C5 版ピン（同形、manifest 側の文字列代替も含む）
  4. `test_v0339_exit_route` 「main.js 配線」本文ピン: exitTunnelIfNeeded 行へ二重駆動防止の条件を足した（逸脱3）ため、ピン文字列を新行へ付け替え
- 版ピン: 旧版の4形は tests・BP・RP で残り0件（上記エスケープ形3ファイルの付け替え後）。

## 実機で見てほしい点

1. **走査の負荷。** 最大段階は 2,400列×13 ≒ 31,200セル（`getBlock` 約9万回）を1 tick で読み、段階0の約12倍。候補ゼロの間は5秒ごとに続く。TPS と watchdog の警告を確認してほしい。
2. `mission:recovery_hold_wait` の `stage`／`seek`。EV は同じ種類につき最初の3回と20回ごとしか出ない。
3. `move:dig_up_start liquid_no_dest` の後に接地して再開するか。`move:dig_up_skip` は、埋めブロックが無く地下でもない場合に5秒ごとに記録される。
4. 緩和した足場で、水際に立った後に水へ落ち戻らないか（採掘の起点も水際になりうる）。
5. 既存の挙動（387 から）: ワールド再読込後は handoff が無く、seek 目標を立てても移動を駆動しない。今回は直していない。
