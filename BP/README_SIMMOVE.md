# LIZE-07 v0.5.319 SIMMOVE

v0.5.318 affect ベースの検証用ビルドです。BP と RP の UUID を引き継いでいます。

## 導入

ワールド設定の実験項目で **Beta APIs** を有効にし、BP と RP を適用してください。BDS では、Beta APIs を有効にして保存した検証ワールドを使います。GameTest の依存は、引き継ぎブリーフで BDS 1.26.66.1 が受理した `@minecraft/server-gametest` の `1.0.0-beta` です。

GameTest 依存の解決に失敗すると、Bedrock のコンテンツログに起動エラーが出ます。スクリプトの起動後に身体の生成や移動 API の利用に失敗すると、LIZE は地表移動を止め、サーバーログに理由を出します。地表移動の再試行は SIMMOVE で行います。

## muse での計測

1. 平坦なコースで前方 48 ブロックをロードし、リゼを1体だけ地面に待機させます。
2. `scriptevent lize:simmove_range +x` を実行し、`[LIZE SIMMOVE RANGE]` の `samples` と `maxFullPathDistance` を保存してください。向きは `+x`、`-x`、`+z`、`-z` を指定できます。1〜48 ブロックについて、`navigateToLocation` がその場から完全経路を返すかを記録します。中継点の上限は暫定で 8 ブロックです。
3. movetest 8 ケースと log16 を計測してください。log16 の各試行は初期状態のワールドを使い、BDS の1セッションにつきベンチを1回だけ実行します。legacy の比較範囲は 2,098〜4,958 tick です。
4. 各ベンチの開始前と終了直後に `scriptevent lize:simmove_stats <識別子>` を実行し、`[LIZE SIMMOVE]` の差分を取得してください。`navigation` は完全経路数と成功区間の最大距離などを記録します。`bodyTeleportSurface` と `legacyMoveTeleport` は地表移動の確認用です。`bodyTeleportExcavation` と `modelTeleportExcavation` は掘削・坑道用、`modelTeleportRescue` は救出・呼び寄せ用です。地表ではモデルを身体の位置に追随させます。
5. 既存の validate と回帰ベンチ3種を実行してください。

同梱ビルドは JavaScript 構文、manifest 間の参照、モックでの中継と停止を確認済みです。実機の経路上限、movetest、log16、回帰ベンチの判定は muse の計測結果で確定します。速度ブリーフの対象ロック S316-001、再計画での進捗リセット、環境脱出ループは別件です。
