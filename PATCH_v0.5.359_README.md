# v0.5.359 — 段階1 shadow 知覚の性能欠陥修正（緊急）

## 事象（ベンチ実測・358 本計測 s358-a）

- 20 件中 19 件が基盤エラー（結果イベントなし）、完走 1 件も TPS 10.93 の資源疑い
- BDS Watchdog が「約 10 秒のハング」を BP に対して検出してサーバー停止
  （a14 マイクロ標準: 10033ms、a15 狩猟5647: 10186ms。ハング直前に perception:producer_cost の DEBUG 行）
- watchdog 行のない lane も 34k〜38k 行のログを出して結果に到達しない（極端な低速化）
- 357 は同じ PC・同じ時間帯で TPS 約 19.8 で正常。原因は 358 で入れた shadow 知覚処理の tick あたり費用で確定

## 費用の爆発点（Node 実測で裏取り）

計測ハーネス（歩行する Bot・9 方向 ray・トンネル地形の模擬 provider、600 tick）:

| 対象 | 358 | 359 |
|---|---|---|
| pump CPU 時間 / tick（平均） | 14.16 ms | 2.2 ms |
| pump CPU 時間 / tick（p95） | 28.1 ms | 6.0 ms |
| emit 件数 / 600 tick | 17,250（28.8/tick） | 2,462（4.1/tick） |

単位費用（358 モジュール）: frontier() 全走査 1 回 4.5〜10 ms（作業集合 0.5k〜2.5k セル）、
sample の 9-ray 全再歩行 1 回 約 10 ms（provider 読み取り約 250 回）。

構造的な原因は 3 点:

1. **姿勢変化で全再取得**: pump が毎 tick 全キューのリクエストを処理し、Bot の目位置（浮動小数）と
   yaw/pitch が少しでも変わると applyPose が取得を全リセット → 9 本の ray（計 427 セル）を歩き直す。
   移動中はこれが毎 tick 発生する。
2. **frontier の全走査が結果ごと**: 結果が出るたびに作業集合全体（上限 4096 セル、バイト上限で実効約 2.5k）を
   走査して frontier を再計算していた。
3. **予算が読み取り回数だけ**: 256 読み取り/tick の上限は DDA ステップ・作業集合への書き込み・
   frontier 走査・emit 量を一切数えておらず、CPU 側の作業量は無制限だった。
   recordRay の put も、満杯時に毎回 `[…cells.keys()]` の線形探索で犠牲セルを探していた。

静止して採掘している Bot では 358 でも約 0.35 ms/tick と安く、移動がトリガーであることも計測で確認した。

## 修正（費用の配分と実行方式のみ。段階1の意味論は不変）

- **合算の作業予算**（observation_adapter）: 全 Bot・全 producer で共有する tick あたり作業予算
  `SHADOW_WORK_UNITS_PER_TICK = 4096` を新設し、単価は 読み取り 8 / DDA ステップ 1 /
  セル書き込み 2 / frontier 訪問 1。上限到達時は partial（理由 `work-budget`）で打ち切り、
  rayIndex/cellIndex の続きから次 tick に再開する。読み取り 256 回/tick の上限は併存。
- **再サンプルの間引き**（perception_shadow）: リクエストの再取得は「実質的な姿勢変化」
  （目セルが変わる／yaw・pitch が 10° 以上／revision 変化）、partial の継続、40 tick の
  ハートビートのときだけ。Bot ごと毎 tick 最大 2 件（ラウンドロビン、partial 優先）。
  新規取得は tick 予算の残量が 512 未満なら次 tick へ回す（リザーブゲート）。
  applyPose（ray 再構築）も 64 単位として予算に課金する。
- **frontier の再開可能走査**（observed_space_math）: 作業集合の版でキャッシュし、
  走査は tick あたり最大 256 訪問ずつ進める再開可能なスキャンに置換（frontier() は
  同じスキャンを完走させる形で再実装し、意味論は同一）。frontier_changed は走査完了時に
  変化があった場合だけ出し、shadow_diff は署名が変わったときだけ出す（走査完了時に
  古い frontier 総数を載せた diff は更新して再送）。
- **put の効率化**: 犠牲セル探索を回転カーソルで償却 O(1) にし、レコードのバイト数計算
  （JSON.stringify）を WeakMap でキャッシュ。frontier 走査の近傍判定は frontier セルに
  なる場合だけオブジェクトを割り当てる。
- **producer_cost の集約**: 毎 tick 出していたものを 20 tick 窓の集約に変更し、
  shadow 自身の費用（読み取り・DDA・書き込み・frontier 訪問・作業単位・ms）も同形式で出す。
- **緊急停止スイッチ**: config `PERCEPTION_SHADOW_ENABLE`（既定 true）、起動時に DP
  `lize:perception_shadow` を読み、実行時は scriptevent `lize:shadow on|off` で切替可能。
  無効化時は enqueue・pump・terrainChanged が無動作になり、measure は素通しになる
  （読み取り自体は従来どおり実行される）。

変えていないもの: 完了契約（ObserveRequest → PoseApplied → ObservationResult）の意味、
frontier の 3 状態（unvisited / blocked / acquisition-incomplete）と枯渇の定義、
UNKNOWN を ABSENT にしない原則、観測キャッシュの scope（姿勢＋判断に束縛。358 の契約テストが
ピンする設計として維持）、既存の時計・上限、legacy 経路の挙動。
test_v0358_paths は無変更で 14/14 合格する。

## 検証

- check_pin_drift: 567 ピン照合・drift 0
- test_v0359_paths（新規・validate 登録済み）: 8/8
  （作業予算の価格付けと partial→再開、recordRay の maxWrites 遅延、frontier 走査の
  再開可能性と frontier() との一致、歩行シミュレーションでの tick あたり上限の機械検査
  （読み取り ≤256・作業単位 ≤4096・frontier 訪問 ≤256）、密閉洞窟の枯渇／開放空間の
  非枯渇、停止スイッチ、producer_cost の集約、main 配線の存在）
- test_v0358_paths: 14/14（意味論の保存）
- 既存テストの版 pin 付け替え: 現行 VERSION を pin する既存テスト 20 件（cycle 系 14 件＋
  v0352〜0357 の経路テスト）は標準手順どおり 0.5.358 → 0.5.359 へ付け替えた。
  test_v0357 の D テスト（main 全体ハッシュ）は、359 の main 差分（キルスイッチ配線のみ）を
  正規化で差し戻す形に拡張し、ハッシュが 358 の値と一致すること＝main の残りが 358 と
  バイト同一であることを引き続き保証する。
- validate: 全合格（OK 件数は報告書参照、終了コード 0）

## 残る未確認

- **BDS での最終確認は未実施**。Node 計測は provider がインメモリ模擬であり、BDS の
  getBlock 実費用と JS エンジンの速度差はここでは測れない。受け入れ後にベンチの
  単独レーン（並行なし）で TPS と watchdog の有無を確認すること。
- 作業予算の単価と上限（4096）は校正開始値であり、BDS 実測で再校正しうる。
- shadow の有効化範囲（段階2で供給を置き換える対象）は従来どおり未着手。
