# v0.5.367 パッチ — CLASSIFY-01 (分類器 第1弾: 区画分け + 鉱石の露出面の帰属 + 3値分類器)

基点は公式 v0.5.366 (commit c2bc1c2)。作業ツリーは ~/workspace/work-v367/tree。

## 根拠 (実測)
ベンチ s366-a (v0.5.366): 発見の仕組み自体は動作した (見回し 12〜49回、観測は air=1,164 まで改善、費用で TPS は壊れていない)。しかし意図的洞窟 (29×29×5 の空洞、床・天井に鉄露出) は棄却され、理由が実数で確定した: **open_to_sky (sky=152列)**。空洞の空気成分に Bot 自身の縦坑 (上空へ接続) が含まれ、空洞ごと「空が見える空間」に分類されていた。成分全体で空を数える限り、縦坑とつながった洞窟は構造的に全て落ちる。加えて成分の ores は 0 のままで、配置した鉄が成分側に数えられていなかった。系列全体の skip 理由は open_to_sky が支配的、次いで origin_unknown (air=0)、small。

設計の正: brain_parts/solutions/ravine-support/DEFINITION.md (3層モデル・区画単位・C1〜C6 の3値条件・多軸ラベル) と DESIGN.md §1〜§2・§7 (第1弾 = 区画分け + 鉱石の露出面の帰属 + 3値分類器)。閾値は記号決定済みの値だけを使う: C4 奥行きは経路距離 4 (D1)、C6 岩種は絶対数方式 (対象岩種8個以上を3ブロック以上離れた2か所以上、D2)、帯水層は水の割合 0.5 (J1)。適用はセッション経路のみ (J6: legacy caveGate には適用しない)。

## 変更内容

### 1. 区画分け + 3値分類器 (BP/scripts/cave_explore.js に新設)
- `detectCaveClassified(observedAt, origin, { ignore, blocked, scanMax, scanR, ownKnown })`: BFS 骨格は detectCaveObserved と同じで、セル供給は観測空間だけ (実読みなし)。追加で (a) 全空気セルの own 印 (b) 空気に隣接する観測済み固体・液体セル (BFS が既に読んだセルの再利用で、追加の読みは列分類の上方向だけ) (c) 鉱石の via を記録する。
- 区画 = 非 own 空気セルの連結成分。own セル (縦坑・坑道) は自前のグループに分け、区画の接続口 (portal) は「他のグループのセルに隣接する区画セル」として数える。空 (sky) の評価は区画ごとに行うため、縦坑側の空可視性は空洞側へ波及しない。
- 列分類 (C1) は区画の列ごとに最上部セルから上 12 を見る (365 の列分類は起点+6 より上のセルだけが対象だった。J7 の「広げる方向」を、区画の全列を最上部から数える形で実装)。木・葉は天井に数えない。上端が未観測で切れている列は、列内のセルで「上12が全て観測済み空気」が成り立てば開けている証拠として数える (地表の空気の塊を unknown に倒し続けないため)。
- C1〜C6 は真/偽/不明 + 根拠 (実数) で保持する:
  - C1 屋根: 上を確定できた列の過半が天井の証拠。不明列が確定列を上回る場合は不明。
  - C2 自己掘削除外: 区画が非 own セルだけで構成されることは構造上確定 (T)。ただし掘削履歴そのものが無い (ignore が空) 場合は「自己掘削でない」と推定せず不明 (U)。
  - C3 規模: 観測空気 40 以上を材料の下限とし、高さ3以上の列の連結まとまりが 2x3 (6列) 以上で真 (DESIGN §2.3 の Codex 案。Claude 案の12本連結との校正は段階5)。材料不足 (air<40) は不明。
  - C4 奥行き: 接続口からの区画内経路距離の最大値。下限 4 (D1)。走査が打ち切られている間に届かなければ不明。
  - C5 非水没: 区画の空気に隣接する水セル数 / (空気 + 水) が 0.5 以上で偽 (対象外・水没)。水セル数は flat 検出と同じ「空気に隣接する観測済み水セル」の数え方。
  - C6 岩種: 対象岩種 (ORE_HOST_ROCKS = 石・深層岩・安山岩・閃緑岩・花崗岩・凝灰岩 + 露出した鉱石自体) の隣接固体が 8個以上 かつ 広がり (最遠ペア距離) 3以上で真。対象岩種 0 かつ 境界固体が 8 以上観測できていれば偽 (岩種不適合)。被覆 (苔・粘土等) は中立で、証拠不足は不明。
- 多軸ラベル: 形状 (cave / depression / other / unknown)、由来 (artificial = 板材・柵・梯子・レール・蜘蛛の巣のいずれかが隣接 / unknown)、知識 (confirmed / incomplete + 不足条件)、対象可否 (target / excluded + 理由 / unknown)。「自然生成」とは断定しない (DEFINITION.md の C2 の扱い)。
- 区画オブジェクトは detectCaveObserved の found と同じ形のフィールド (air/span/ores/frontier/water/lava/sky/skyCeil/skyUnknown/skyCols/cave/why/truncated) を持ち、そのまま decideEnter / caveCompletion / nextGoalObserved に渡せる。truncated は区画単位では false とし、未取得は frontier の acquisition-incomplete が担う。
- `selectCompartment(classified, cell)`: セルを含む区画 → 隣接する区画 (空気の大きい順)。探索フェーズが入洞区画の view を取り直すために使う。

### 2. 鉱石の帰属 (露出面 → 区画)
- 鉱石は via (露出元の空気セル) の属する区画のものとする。365 修正1 の「非 own セルへの隣接」限定を区画の言葉で再構成したもので、坑道脇の鉱石は坑道側 (または own グループ) に属し、洞窟区画の目標には入らない。
- caveSessionExplore の再走査は、入洞した区画 (入口セルを含む区画、無ければ現在位置の区画) の view に差し替えてから完遂判定・目標選択を行う。別区画の鉱石・frontier がエピソードを生かし続けることはない。区画が特定できない場合は flat な結果のまま進める (従来動作)。

### 3. セッション経路の発見判定への接続 (BP/scripts/main.js)
- caveSessionDiscover は flat 検出 (従来どおり) の後に分類器を走らせ、候補区画 (caveSessionCandidate: 起点に近い対象区画 → 起点を含む区画 → 起点に近い区画。対象 > 判定不能 > 対象外、同順位は空気の大きい順) で判定する。起点が own セルの中 (縦坑の底) にある場合は、接続口で隣接する自然区画が候補になる。
- 候補が対象区画なら、その区画の view を found として従来の入洞判定 (decideEnter 以降) へ進む。cave:found の EV フィールドに分類内訳 (classify / c1〜c6 / shape / knowledge 等) を接続した。
- 候補が対象でない場合は入洞せず、cave:skip に分類器の根拠を記録する (366 の理由記録の形式に caveClassifyFields を接続し、headline のカテゴリ語彙は flat とそろえた: open_to_sky / small / narrow はそのまま、flooded / rock / depth / incomplete が新規)。記録の間引き (カテゴリが変わったときだけ) は 366 と同じ。
- 分類器が候補区画を返さなかった場合 (起点が空気でない等) は flat の結果で従来どおり判定する。分類器の呼び出しは typeof ガード越し (抽出テストの文脈で存在しない場合に flat へ倒れる。実機では import 済みのため常時有効)。
- deferEntry の印 (entry_deferred_work) は 366 の配線リテラル保持のため flat 側の air/span のまま (区画の数値は直前の cave:found にある)。

### 4. 記録の整形 (BP/scripts/cave_discovery_math.js)
- `caveClassifyHeadline(comp)`: 区画 → { category, why }。除外理由の優先順は C5 (flooded) → C1 (open_to_sky) → C3 (narrow/small) → C6 (rock) → C4 (depth)。
- `caveClassifyFields(comp)`: EV フィールド (classify / clsReason / shape / clsOrigin / knowledge / missing / c1〜c6 / depth / host)。

## 範囲外 (今回やっていないこと)
- 渓谷エピソードの縦切り (第2弾: detectRavineObserved・降下・壁面収穫)。本弾では渓谷は分類ラベルの対象でもなく、開けた区画は depression / other として記録されるだけ。
- legacy 経路 (caveGate) への分類器の適用 (J6)。
- 層2 (今入って作業できるか)・層3 (今行く価値があるか) の変更。入洞可否は従来の decideEnter + 経由点グラフの運用のまま。
- 判定不能区画の世界記憶への保存と再判定の仕組み (DEFINITION.md §7)。本弾では理由記録に残すまで。
- C3 の初期値の校正 (段階5) と、天井の列分類の費用実測 (J7 の最終判断)。

## 検証
- 新規テスト tests/test_v0367_fixes.mjs (14件、全合格)。観点: 縦坑とつながった空洞が対象区画になること (flat が open_to_sky で落とす世界での対照) / 鉱石の帰属が via の区画に従うこと / 縦坑の底 (own セル) からでも候補が空洞になること / C1 (地表の開けた空間) / C3 の境界 (高さ3の列 6=2x3 で真、5で偽) / C4 の境界 (経路距離 4で真、2で偽) / C5 の境界 (割合 0.5 で flooded、1/3 で真) / C6 (土だけの部屋は rock で除外、岩種が集まっているだけでは不明、離れた2か所で真) / C2 (履歴なしは不明) / 発見の実関数 (入洞・cave:found の分類フィールド・理由つき skip) / 探索の実関数 (別区画の鉱石が完遂を妨げない)。
- 履歴バイト契約: tests/v0367_main_deltas.json (基点 0.5.366、デルタ7件) + tests/v0367_main_normalize.mjs (normalize367Main)。チェーンを使う5テスト (v0356/v0357/v0359 paths、advisor、stage3) を合成に更新。ラウンドトリップ (367→366 のバイト完全一致) を生成時に確認。
- 版文字列ピンの現行版 assert 19ファイル (v0352〜v0356 paths 等) を 0.5.367 へ付け替え。履歴ピン・v0366_main_deltas.json・test_v0366_fixes は不変 (366 の配線リテラルは main.js 側で保持した)。
- 版上げ: config.js の VERSION、両 manifest (header／modules／双方向 dependencies／description) を [0,5,367] に統一。API 依存 "@minecraft/server": "2.0.0" と server-ui "2.0.0"、"@minecraft/server-gametest": "1.0.0-beta"、LIZE_DEBUG_ALL=false は維持。
- check_pin_drift.py: 567ピン・ドリフト 0
- validate.py: 全合格 (終了コード0、OK 1,873 = 366 の 1,872 + 新規登録1件、FAIL 0)。検証ログは ~/workspace/work-v367/validate367.log

## 未確認事項
- **BDS 実機での分類の実効性は未確認**。特に: (1) 意図的洞窟シナリオ (ex_cave_happy) で空洞区画が実際に対象と判定され、入洞 → 露出鉱石の回収 (cave:collect) まで通るか — Node 検証は「縦坑つき空洞が対象区画になる」「鉱石が区画に帰属する」「発見が入洞する」までで、実地形の観測の偏り (空洞の壁・天井がどこまで観測済みになるか) はベンチでしか測れない (2) 自然地形での誤分類の内訳 (従来は洞窟だったものが判定不能に倒れ続けないか) (3) 分類器の追加費用 (BFS は従来と同じ走査に列分類の上方向読みが加わる。28レーン負荷での TPS は未測定)。
- C5 の水の数え方は「区画の空気に隣接する観測済み水セル」であり、水で満たされた空間の内部 (起点が水セル) は区画自体が作られない (origin が空気でないため)。帯水層の本体がこの形でどう見えるかは実測待ち。
- C3 の初期値 (2x3 のまとまり) は DESIGN §2.3 の併記2案のうち Codex 案を採用した。Claude 案 (高さ3の列12本以上連結) との優劣は段階5 の校正事項。
- 候補区画の選択で「起点を含む区画」が対象でない場合、その外側に隣接する対象区画があっても起点側の判定で skip を記録して終わる (対象区画が起点に近い場合は caveSessionCandidate が対象を優先するが、起点を含む判定不能区画と隣接する対象区画の優先関係は実測で見直す余地がある)。
