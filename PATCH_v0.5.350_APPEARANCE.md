# v0.5.350 見た目統合メモ（Trekking Headset）

- 由来: TANAKA が別途作らせた見た目パック「Lize-07_v0.5.356_Trekking_Headset.mcaddon」（中身のコード基準は348、版表示356）。2026-12-04 TANAKA 指示で 0.5.350 へ統合。
- 取り込んだのは RP の見た目4ファイルのみ（BP コードは取り込んでいない）:
  RP/models/entity/lize.geo.json / RP/textures/entity/lize.png（512x256）/ RP/entity/lize.entity.json（material を entity_alphatest へ）/ RP/animations/lize.animation.json
- 旧見た目の残りは残していない: 旧テクスチャ（64x64）は新ファイルで置換、旧ジオメトリの hover_pad（足元の枠＝青いリング）は新ジオメトリに存在せず消滅。アニメーションも hover_pad を参照しない版に置換。
- 統合時の修正1件: 頭の被り物キューブが y=30.48 と ±30 上限を 0.48 超過していたため、その1キューブの高さだけ 8.96→8.48 に詰めて上限内に収めた（見た目の変化は最小）。
- skin-guard（cycle1543）の基準ハッシュは、ガード自身の注記どおり正当な差し替えとして新ファイルの値へ更新した。
- 検証: 統合ツリーで validate 全合格（OK 1,851 / FAIL 0、終了コード0）。
