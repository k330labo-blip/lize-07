# LIZE-07 v0.5.319 会話サポート試用版

319 SIMMOVE を土台にした検証候補です。BP と RP の UUID と版番号は319を引き継ぎます。319を導入済みの BDS では、検証ワールドの BP を試用版に差し替えて再起動してください。ワールドには Beta APIs が必要です。

## 追加した受け答え

既存の注文パーサーと会話ルーターの両方で意図が決まらなかった入力を対象にします。お礼には、入力の内容と既存の好感度に応じて返答します。追従・待機の候補が入力の文言と一致した場合は意図を聞き返します。聞き返しは発話だけで完結し、行動は既存の注文経路が担当します。危険を検知している間は従来の応答経路を使います。

作業の進み具合、リゼの手持ちの空き、拠点の登録状態も答えます。「道がわからなくなった」「次は何から始めたらいい」には、目印や困っている点を聞き返します。試す入力の例は「頼んでた仕事、どこまでいったん？」「そっちの荷物、あと何枠ある？」です。既存ルートが拾うかは実機の会話状態にも依存します。

## マイクラ内で処理時間を見る

BDS コンソールで次を実行します。

| コマンド | 動作 |
|---|---|
| `scriptevent lize:intent_probe hud` | ログと入力者本人のゲーム内チャットに診断を表示 |
| `scriptevent lize:intent_probe on` | ログに診断を表示 |
| `scriptevent lize:intent_probe stats` | 直近256件の p50・p95・最大時間をログに表示 |
| `scriptevent lize:intent_probe reset` | 診断の集計をリセット |
| `scriptevent lize:intent_probe off` | 診断表示を停止。起動時の既定値 |

表示する時間は、診断の特徴抽出、n グラム照合、線形分類とその合計です。加えて返答判定の所要時間も見られます。診断ログには候補、時刻源、返答カテゴリが入ります。`performance.now()` が利用できる場合はそれを使い、それ以外は `Date.now()` を使います。後者の 0 ms 表示は時計の分解能未満を示します。

## 再現

319 SIMMOVE のソースルートで `git -c core.autocrlf=false apply --check <差分ファイル>` を実行し、適用可能なら `git -c core.autocrlf=false apply <差分ファイル>` で取り込みます。`node tools/train_intent_probe.mjs` で前回の学習済み重みを再生成できます。今回追加した応答の品質計測は `node tests/conversation_help_bench.mjs`、前回の会話応答は `node tests/intent_reply_bench.mjs`、候補検索の比較は `node tests/intent_probe_bench.mjs` を実行します。`python tools/validate.py` に候補検索と会話応答の契約テストを登録しています。回帰ベンチ3種は `LIZE_ACCEPTANCE.md` を参照してください。

会話品質の計測には前回の60件と今回追加した26件を使用し、既存判定は注文パーサーと会話ベンチ用ルーターで近似しています。実際の返答と処理時間は BDS で別途確認してください。
