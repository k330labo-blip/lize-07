# PATCH v0.5.370 — CALIB-C1 / VIS-02 / RECON-C1（C1 が解けない問題への対処）

基点: 公式 v0.5.369。根拠: `~/workspace/work-v369-analysis/ANALYSIS.md`（ベンチ s369-a の実測分析）。
公式ツリー・公開リポジトリには触れていない（作業ツリー `~/workspace/work-v370/tree` のみ）。

## 問題（分析の要点）

369 の実測で残った詰まりは二重構造だった。

- **C1（規則）**: 分類器の集約に DEFINITION.md に無い追加ゲート「unknown 列 ≤ 確定列」があった。定義文面は「上方向を確定できた列のうち屋根がある列が過半」で、未確定列は分母に入らない。最良 run（ceil=4／open=0／unknown=83）は文面どおりなら C1=T だった。
- **C1（供給）**: ただし確定列が 87 列中 4 列しかないのも実態。天井セルは上向きレイがその列で止まった時にしか観測空間に入らず、空洞帯での発見見回しは 1 回だけだった。
- **ores**: 帰属規則の故障ではなく未観測が主因（Bot が入洞していない）。ただし cave0 で観測済みの床鉄が帰属したかは、skip 記録の間引き（headline のカテゴリ変化時のみ出力）のため判別不能だった。

## 変更内容

### F2: C1 の規則校正（`BP/scripts/cave_explore.js`）

- 集約の追加ゲート（`unknownCols <= determined`）を撤去し、DEFINITION.md の文面どおり「確定列（ceil+open）のうち屋根列が過半なら T、開けている列が過半なら F」に統一。
- 代わりに最低証拠量の下限を新設: **確定列が 8 未満なら C1 は U（証拠不足）**。定数は `CAVE_CLASSIFY.C1_MIN_DETERMINED = 8`。
- C1 の根拠オブジェクトに `determined` を追加。
- **下限 8 は暫定の校正値**である（C3 の初期値と同じく段階5で校正する前提）。DEFINITION.md（作業ツリー側コピー）の C1 項と末尾の追記に、この下限を校正値として明記した。

### F5: 可視化（`BP/scripts/main.js`、`BP/scripts/cave_discovery_math.js`）

- 区画の同一性キー `caveCompartmentKey(comp)`（最小隅＋air 数）を新設。
- classify 付き skip の間引き条件を拡張: カテゴリ変化に加え、**headline 区画の同一性が変わった時**にも出す。同一区画・同一カテゴリの繰り返しは従来どおり間引く。状態は `r.caveSessLastKey`（GATHER_EXECUTION_KEYS に登録、found 時はリセット）。
- `cave:discover_eval` に `headOres`（headline の ores 数）、`headCorner`（headline の同一性キー）、`otherOresMax`（headline 以外の区画の ores 数の最大値）を追加。no_space の早期 return の EV にも同名フィールド（null）を揃えた。いずれも記録のみで判定には使わない。

### F1: C1 不足時の偵察（`BP/scripts/cave_discovery_math.js`、`BP/scripts/main.js`）

- 発動条件: 発見評価で候補区画が判定不能（target=unknown）かつ不足条件に C1 を含む時、その場（現在の評価位置＝接続口）で偵察を開始する。
- 動作: 既存の見回し（look sweep＝実回転）を開始し、SUPPLY-01 の評価待ちを立てて見回し完了後の再評価を保証する。偵察の窓（9 秒）の間、発見用・セッション用の観測要求は方向セットが `CAVE_RECON_DIRECTIONS`（真上 −90 を先頭に、上向きを yaw ±45° にも配った 10 方向、優先つき）に切り替わる。
- **方向下限への真上追加**: 通常の `CAVE_DISCOVERY_MIN_DIRECTIONS` にも `[0, -90]` を index 1 へ追加（7→8 方向）。立っている列そのものの天井セルが 1 レイで確定できる。鉛直レイは FOV の yaw 判定を素通りする（perception_math の FOV は水平成分が無い場合に true）。
- **上限（無限ループ防止）**: 同一区画（同一性キー）ごとに最大 3 回（`CAVE_RECON_MAX_ATTEMPTS`）、間隔 20 秒以上（`CAVE_RECON_COOLDOWN_MS`）。上限に達した区画では以後偵察しない（DEFINITION の「観測が増えない試行が 2〜3 回続いたら保留する」に対応）。区画が変われば予算は新しい区画のものになる。
- 偵察の発動は `cave:discover_recon` EV（key／attempts／missing）で記録する。
- 知覚原則: 偵察は既存の見回し・観測要求の基盤の上だけで行い、記録は正当な観測（レイの通過・到達面）のみ。未観測を観測済みに扱う処理は入れていない。

### 範囲外（触っていない）

- C2〜C6 の閾値・規則、ores の帰属規則、legacy caveGate への分類器適用（J6 維持）。

### 版上げ

- config.js `VERSION = "0.5.370"`、BP/RP 両 manifest の header／modules／双方向 dependencies／description を [0,5,370] へ統一。API 依存 "@minecraft/server": "2.0.0"／"@minecraft/server-ui": "2.0.0"／"@minecraft/server-gametest": "1.0.0-beta" と `LIZE_DEBUG_ALL = false` は維持。
- DEFINITION.md は作業ツリー側のコピー（`brain_parts/solutions/ravine-support/DEFINITION.md`）を更新した（公式ツリーの文書は直接触っていない）。

## テスト・検証

- 新規テスト `tests/test_v0370_fixes.mjs`: **7 件全合格**（validate.py へ登録済み）。
  - calib-F2: 確定列 8・未確定 113 でも C1=T（追加ゲート無し、境界値ちょうど）／確定列 7 では全列天井でも U（最低証拠量）／確定列 12 で open 過半なら F。
  - vis-F5: 同一カテゴリでも区画の同一性が変われば skip が再出力され、同一区画では間引かれる／discover_eval の headOres・headCorner・otherOresMax（縦坑＋空洞の世界で headline=地表区画・他区画 ores 最大 1）。
  - recon-F1: 状態機械（発動条件・クールダウン・区画ごと上限・キー変化での予算リセット・方向セット切替）／main 実関数の配線（発動で見回し開始＋評価待ち＋EV、窓の間は cave-session 要求が偵察用セット＋優先、クールダウンと上限で止まる）。
- 履歴バイト契約: `tests/v0370_main_deltas.json`（デルタ 11 件）＋`tests/v0370_main_normalize.mjs` を新設。normalize370Main（現行 main）=== 公式 369 main を実測確認。チェーンを使う 5 テスト（advisor／0356／0357／0359／0363）に normalize370Main を最内層で追加。
- 付け替え: 版ピン（0.5.369→0.5.370、[0,5,369]→[0,5,370]）を既存テスト 20 ファイルへ実測で付け替え。369 テストの下限セット期待値（7→8 方向、回転の pitch 集合、B3 の配線文字列ピン）と 366 テストの下限長も新形へ付け替え。
- check_pin_drift.py: 567 ピン、ドリフト 0。
- validate.py: **終了コード 0・「=== 全合格」、OK 1,876 件**（369 の 1,875 + 新規テスト 1 件）。ログ: `~/workspace/work-v370/validate370b.log`。初回実行では追加コメント中の単独語「レイ」が旧名残存チェックに触れたため「光線」へ書き換えて再実行し全合格（validate370.log はその初回分）。既知フレーク test_v0359_paths は両回とも発現しなかった。

## 未確認事項・注意点

- BDS 実機での実効性は未確認: (a) F2 で最良 run 相当の材料が来た時に C1=T となり入洞まで進むか、(b) 偵察が実機の見回し・優先サンプルの完走と結びついて天井証拠が増えるか、(c) 下限 8 の副作用（浅い窪み等を洞窟と誤認しないか）はベンチ計測で初めて分かる。
- 下限 8 は暫定の校正値。実測で材料の濃さが分かれば段階5で C3 と一緒に校正する。
- 偵察の窓（9 秒）とクールダウン（20 秒）は、見回し一巡（約 1.2 秒）と評価保証の保険（6 秒）を覆う長さとして置いた校正値で、実機の完走率を見て調整しうる。
- 既知のフレーク test_v0359_paths は本版の検証でも単体再実行で切り分ける（従来どおり）。
