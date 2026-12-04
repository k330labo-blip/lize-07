import { buildConflicts, readWorkCoordination, workSideSpots } from "./work_coordination.js"; // リゼ (LIZE-07) — お供・作業Bot（版数は config.js の VERSION が正）
// 脳: brain/all.js の意思決定表を10tickごとに評価し、移動と発話を別レイヤーで実行する
// v0.4.x: 指示ミッション・長期自律タスク（分解＋技術ツリー＋ブランチマイニング）・飛行・建築・工場設計・装備・会話調停を統合
// 永続化: エンティティDP（持ち主/モード/拠点/好感度/累計/注文/ミッション）とワールドDP（死亡地点/回収時の所持品）
import { world, system, ItemStack, EquipmentSlot } from "@minecraft/server";
import * as mcServer from "@minecraft/server";
import * as mcGametest from "@minecraft/server-gametest";
import { BODY, createBodyManager } from "./body_sim.js";
import { ActionFormData, ModalFormData } from "@minecraft/server-ui"; import { buildStatusView, decideCancel } from "./status_menu.js"; // UI-SIMPLE-01: 右クリックの GUI は作業状況の確認と中断だけ
import { BOT_ID, REMOTE_ID, GVC_HOSTILE_SET, isContainerBlock, isValuable, isFood, isJunk, isWeaponish, RANGED_IDS, BOSS_IDS, ACT_LINE_CATEGORY, ACT_LABEL, FLY_ENABLE, WALK_DEFAULT, DELIVER_RANGE, LT_DELIVER_FAIL_LIMIT, LT_DELIVER_TIMEOUT_MS, BUILD_NO_PROGRESS_TIMEOUT_MS, VERSION, LIZE_DEBUG, LIZE_DEBUG_ALL, GOAP_ADOPT_S1B, ACTUATOR_MODE } from "./config.js";
import { decide, decideGaze } from "./brain.js";
import { ALL_LINES, CHAT_ALL, CHAT_LORE, LORE_DEEP_MIN_BOND, FOLLOWUPS, RULE_COUNT } from "./brain/all.js";
import { OF_FOODS, OF_CONTAINERS } from "./brain/compat_orbital.js";
import { countItem, createWithdrawExecutor, WITHDRAW_RANGE } from "./withdraw.js";
import { plan as goapPlan, sourcingActions } from "./goap.js"; // Phase3 GOAP-lite (v0.4.12): 影評価のみ (記録専用、実行系は不変)
import { createPlanRunner, createSystemScheduler } from "./goap_runner.js"; // Phase4 P4-A S2-2 (cyc2364): 配線のみ (request は S2-3 まで出さない・挙動変化なし)
import { buildEvaluationFromCtx } from "./goap_state.js"; // Phase3 (v0.4.14): 影評価 state builder (CRAFT/PLACE 含む計画空間、三状態)
import { evaluateFirstStepP3, buildP3Material } from "./goap_exec.js";
import { makeInvGoal, evalGoal, goalKey, makeOrderGoal, goalSatisfiedGate } from "./goal_pred.js"; // Phase3 NQ-02 (v0.4.17): Goal述語の正式表現 (記録専用) // Phase3 S1a (v0.4.15): Plan第一手ゲート (記録専用、実行・分岐は変えない)
import { revalidateP4 } from "./goap_revalidate.js";
import { buildUnifiedRecord, buildAdoptUnifiedRecord } from "./goap_unified.js";
import { decideHandover } from "./goap_handover.js"; // GOAP-STEPS-HANDOVER-01: 検証済み計画の第一手の実行受け渡し判定 (純粋核)
import { computePlanSig, needRemainOf } from "./goap_sig.js"; // Phase3 S1b P4拡張 (v0.4.22): 計画署名・残必要量 (記録専用)
import { revalidateFull } from "./goap_revalidate_full.js"; // Phase3 S1b P4拡張 (v0.4.22): 全項目同一性再検証 (記録専用) // Phase3 S1b P5 (v0.4.21): P3∧P4 合成レコード (記録専用、複写のみ) // Phase3 S1b P4 (v0.4.20): 採用時同一性再検証 (記録専用、denyは出さない)
import { buildRecipes, WOOD_SPECIES } from "./recipes.js"; // Phase3 (v0.4.14): レシピ単一の正を影評価へ注入
import { chooseGoal } from "./planner.js";
import createWorldMemory from "./world_memory.js";
import { genSpeech } from "./gen_speech.js";
import { parseOrder, resumeClarifyOrder, classifyClarifyUnmatched, detectCrossUtteranceCorrection } from "./order_parser.js";
import { orderAmountOrDefault } from "./qty_default_math.js"; // 0-N1 QTY-DEFAULT-01 (cyc2447): 数量省略時の対象別デフォルト (純粋核)
import { isSmeltStationId, selectKnownSmeltStation, rankKnownSmeltStations, hasSmeltStationBeyondCap, classifyKnownSmeltOutcome } from "./station_math.js";
import { acceptPersistObject, stampPersistVersion } from "./persist_registry.js"; // PERSIST-REGISTRY-01 第2段2a (cyc2497): 帯域内 v:1 の判定・付与 (純粋核) // SMELT-STATION-LIT-01 (cyc2477): 精錬設備集合の単一の正 (純粋核)
import { shearDisclosureFor, shearForbidBlockFor, SHEAR_DISCLOSURE_NOTE, SHEAR_FORBID_BLOCK_NOTE } from "./shear_honest_math.js"; // 0-N5 SHEAR-HONEST-01 (cyc2452): 羊毛刈りの方式明示 (純粋核)。否定併記形の開始抑止 (cyc2458)
import { resolveItem, decompose } from "./decomposer.js"; // 倉庫 W3-TEACH (cyc2355): 素材名→typeId の単一の正 (注文経路と共用)
import { resolveRequestedTool, toolItemIdOf } from "./tool_request_math.js"; // 0-C4 R-C4-1 (cyc2375): 道具指定の実行側 reader 純粋核
import { resolvePlacement, linkedPlacementCells, placementItemIdOf } from "./placement_resolve.js"; // 0-C4 R-C4-2 (cyc2376): 設置位置の実行側 reader 純粋核
import { isCropMature, CROP_MATURITY_MAX, isCropBlock, cropBreakGate } from "./crop_maturity.js";
import { resolveWorkAccess, ACCESS } from "./work_access.js"; // 基礎 遮蔽除去 (v0.4.76): 作業アクセス解決の純粋核
import { evaluateDig } from "./dig_gate.js"; // 要望バッチA (v0.4.88): 掘削の統一ゲート
import { evaluatePlace, placeHoldRecord } from "./place_gate.js"; // PLACE-GATE段2 (cycle0522): 設置側ゲート (build配線のみ、station/torchは段3)
import { canObserve, gateScanResults, canObserveEntity } from "./observability.js";
import { emptyVisualDanger, noteVisualHostile, noteDangerCue, dangerCueSnapshot, deriveSafetyDanger } from "./danger_xray_math.js"; // 0-O2 DANGER-XRAY-01 (cyc2515): danger visual/cue/safety 分離の純粋核 // 0-P (cyc2483 S0/S1): 観測可能性ゲート (純粋核)。生走査を意味情報へ出す入口をここへ一本化する (X-ray防止)
import { arriveRadiusFor, mainStuckCounts } from "./nav_radius_math.js"; // NAV-RADIUS-BRAINACT-01 (cyc2499): act→nav到達半径の単一の正 (純粋核) + R4 main stuck 判定
import { createTorchGuardState, noteTorchFailure, noteTorchSuccess, isTorchCooling } from "./torch_guard_math.js"; // TORCH-SPACING-01/RETRY (cyc2500): 自律松明の失敗冷却 (純粋核)
import { noteFollowFail, noteFollowProgress } from "./follow_fail_math.js";
import { gatherSnapOf, gatherProgressLayers, closureHighWater, l3CapExceeded } from "./gather_progress_math.js"; // GATHER-PROGRESS-BLIND-01 (cyc2593) // FOLLOW-WALK-NOEXIT-01 縮小形 (cyc2501): 純follow未到達の見切り判定 (純粋核)
import { gazeRotation } from "./gaze_math.js"; // POLISH-ANIM-LOOK-01 (cycle0821): 視線ピッチ連動の純粋計算
import { applyInspectPitch, isInspectActive, shouldInspect } from "./inspect_math.js"; // POLISH-ANIM-INSPECT-01 (cycle1003): 依頼品入手時の検分 (表示層のみ)
import { applyNodPitch, isNodActive, shouldNod } from "./nod_math.js";
import { applyFlinchPitch, isFlinchActive, decideFlinch } from "./flinch_math.js"; // POLISH-ANIM-FLINCH-01 (cycle1051): 落雷・点火TNTへの身構え (表示層のみ) // POLISH-ANIM-NOD-01 (cycle1036): 納品完了時の小さな頷き (表示層のみ)
import { applySummonScanYaw, isSummonScanActive, shouldSummonScan } from "./summon_scan_math.js";
import { applyLookbackYaw, isLookbackActive, shouldLookback } from "./lookback_math.js"; // POLISH-ANIM-LOOKBACK-01 (cycle1153): 先行移動中に主人を一度だけ振り返る (表示層のみ)
import { applySkyglancePitch, isSkyglanceActive, shouldSkyglance } from "./sky_glance_math.js";
import { createHorizonState, noteHorizon, horizonCurrentOffset } from "./horizon_glance_math.js"; // POLISH-ANIM-HORIZONGLANCE-01 (cycle0320): dawn/dusk horizon glance (display only)
import { createFullMoonState, noteFullMoon, fullMoonCurrentOffset } from "./fullmoongaze_math.js"; // POLISH-ANIM-FULLMOONGAZE-01: 満月の夜に一度だけ月を見上げる (表示層のみ・実機確認待ち)
import { pickEscapeBlock, shoreNeedFor, scanShore, lavaStuckStep } from "./env02_math.js"; // ENV-02 (cycle0340): 溶岩足場脱出の知覚・出口の純粋核
import { createNightwatchState, noteNightwatch, sampleNightwatch, applyNightwatchPitch } from "./nightwatch_math.js";
import { createDoubletakeState, noteDoubletake, sampleDoubletake } from "./doubletake_math.js"; // POLISH-ANIM-DOUBLETAKE-01 (cycle0403): 主人の急接近への二度見 (表示層のみ) // POLISH-ANIM-NIGHTWATCH-01 (cycle0340): 夜間見回り視線 (表示層のみ)
import { darkEntryInit, noteDarkEntry, darkEntryOffset, darkEntryActive, lightBandOf } from "./darkentry_math.js"; // POLISH-ANIM-DARKENTRY-01 (cycle0423): 暗所入場時の見回し (表示層のみ)
import { createTorchPassState, noteTorchPass } from "./torchpass_math.js"; // POLISH-ANIM-TORCHPASS-01 (cycle1532): feeder 第1段は記録のみ (peek-only・新規走査なし)
import { createEatGlanceState, noteOwnEating, applyEatGlancePitch } from "./eatglance_math.js"; // POLISH-ANIM-EATGLANCE-01: 自分の飲食で手元へ視線を落とす (表示層のみ・実機確認待ち)
import { applyDryoffYaw, isDryoffActive, noteDryoff as noteDryoffState } from "./dryoff_math.js"; // POLISH-ANIM-DRYOFF-01 (cycle1322): 雨上がりに水を払う (表示層のみ・実機確認待ち)
import { noteBreathCold } from "./breath_cold_math.js"; // POLISH-FX-BREATHCOLD-01 (cycle1343): 寒冷地での白い排気 (表示層のみ・粒子ID未照合のため記録のみ・実機確認待ち)
import { fromCraftResult } from "./actions_contract.js"; // 6-ML (cycle1322): CRAFT/SMELT 実行結果の正規化 (記録専用)
import { fromEquipmentResult } from "./actions_contract.js"; // 6-ML (cyc1939): ATTACK (shootAt) 実行結果の正規化 (記録専用) // POLISH-ANIM-SKYGLANCE-01 (cycle1133): 雨の降り始めに空を見上げる (表示層のみ) // POLISH-ANIM-SUMMONSCAN-01 (cycle1110): 召喚・復元直後の見回し (表示層のみ)
import { createSpiral, spiralStepCell, spiralDigCells, spiralStepsTotal, spiralHeading, spiralLocateK, chooseSpiralVariant, spiralCycle } from "./spiral.js";
import { steerDecision, collectHints, chooseHint, hintDirection, inDepthBand, SURVEY_HINT, reSteerDir } from "./survey_hint.js"; // cycle2333: R1 reSteerDir 配線 (発火点限定) // キュー7 (cycle1443): surveyヒントで坑道を誘導する純粋核 (ヒント無し時は従来ランダムへ完全フォールバック)
import { createGuardState, decideResteer, recordBlocked, recordResteerApplied, legKeyOf } from "./resteer_guard_math.js"; // cycle0005: resteer F-1/F-2 ガード純粋核 (元凶方向への復帰禁止・再blocked無効化・blocked累計30秒の出口・距離/深度ガード)
import { createWakestretchState, noteWakestretch, wakestretchCurrent, applyWakestretchPitch } from "./wakestretch_math.js"; // POLISH-ANIM-WAKESTRETCH-01 (cycle0005): 長い待機明けの小さな伸び (表示層のみ・実機確認待ち)
import { createOwnerfalltrackState, noteOwnerfalltrack, ownerfalltrackCurrent } from "./ownerfalltrack_math.js"; // POLISH-ANIM-OWNERFALLTRACK-01 (cycle0033): owner fall gaze tracking (display only)
import { createFallLandState, onVerticalStep, falllandCurrent } from "./fallland_math.js";
import { createLandEnvState, noteLandEnv, landEnvCurrent } from "./land02_math.js"; // POLISH-ANIM-LAND-02 (cycle0252): 着地表現の環境差 (記録のみ先行・実機確認待ち)
import { createRoutecheckState, noteRoutecheck, sampleRoutecheck } from "./routecheck_math.js";
import { createInspectAgg, recordInspectEval, summarizeInspectAgg, formatInspectSummaryLines } from "./goap_inspect_agg.js";
import { createInspectSuppress, decideInspectSuppress } from "./goap_inspect_suppress.js";
import { handForNeed, planInspectHand } from "./inspect_hands.js"; // Phase6 段2 C2 (cyc2600): INSPECT 実行手の知識表+判断核 (束縛は runInspectHand・観測専用)
import { createInspectReturn, noteInspectResult, takeReturnFor, keyOfInspectNeed } from "./goap_inspect_return.js";
import { createInspect2c, noteTwoCEval, isTwoCCandidate, bindKeyOf, keyOf2cNeed, applyReturnToFactStatus } from "./goap_inspect_2c.js"; // Phase6 段2本体 (cyc2603) // Phase6 段2前提 (cyc2600): inspect結果の計画復帰レコード (記録と消費のみ・factStatus上書きは2c裁定後) // Phase6 P6-04 R-7 (cyc2598): 反復抑制の影判定 (段Aは記録のみ・読み手なし) // Phase6 INSPECT S0-1 (cycle0153): 記録専用カウンタ (挙動不変) / S0-1.5 (cycle0252): 表示読み手
import { stashWorkProgress, takeStashedLeft, clearStashFor } from "./work_stash_math.js"; // A06-03 (cycle0224): r.work 差替で失われる掘削進捗の退避/復元 (純粋核)
import { createCombatEndState, noteCombatEnd, sampleCombatEnd } from "./combatend_math.js"; // POLISH-ANIM-COMBATEND-01 (cycle0224): 戦闘終了確定時の息継ぎ (表示層のみ・実機確認待ち)
import { createYieldState, noteYield, sampleYield } from "./yield_math.js"; // POLISH-ANIM-YIELD-01 (cycle0153): 狭い通路での半歩の譲り (表示層のみ・実機確認待ち) // POLISH-ANIM-ROUTECHECK-01 (cycle0117): 長距離移動中の進路確認 (表示層のみ・実機確認待ち) // POLISH-ANIM-FALLLAND-01 (cycle0057): 落下ポーズ+着地クッション (表示層のみ・実機確認待ち)
import { extractItemData, applyItemData, normalizeSavedInv, setEnchantmentResolver } from "./inv_item_data.js"; // 0-C3 (cycle1238): 回収・再召喚で荷物の個別情報 (名前/エンチャント/消耗) を保持する
import { applyRecallcheckPitch, isRecallcheckActive, shouldRecallcheck } from "./recallcheck_math.js"; // POLISH-ANIM-RECALLCHECK-01 (cycle1238)
import { createLevelupNodState, noteOwnerLevel, applyLevelupNodPitch, isLevelupNodActive } from "./levelupnod_math.js"; // POLISH-ANIM-LEVELUPNOD-01 (cyc2059 pure core / cyc2122 feeder wiring)
import { createEndgoalState, stepEndgoal, ENDGOAL_MILESTONES, endgoalPhaseTimedOut } from "./endgoal_math.js";
import { SUSTAIN_DP_KEY, makeSustainState, serializeSustain, restoreSustain, resumePlan, suspendSustain, decideBranchGeom, branchCellFor, dirVecFor, decideToolExit, decideSustainEnd, decideLayerHazard, pitLayerCells, PIT_DEFAULT_SIZE, decideFullStorage, containerRecordFor, BRANCH_INTERVAL, BRANCH_LENGTH } from "./sustain_math.js"; // フェーズ4 単位2-a (SUSTAIN-STATE-CONNECT-01): 持続採掘の状態接続 // ENDGOAL W-A (cyc2363): 段階1 shadow feeder (記録と節目ログのみ・実行はしない)
import { createShiverState, noteShiverSample, applyShiverYaw, isShiverActive } from "./shiver_math.js"; // POLISH-ANIM-SHIVER-01 (cyc2355): 寒冷時の小刻みな震え feeder (表示層のみ・実機確認待ち)
import { createChestGlanceState } from "./chestglance_math.js"; // POLISH-ANIM-CHESTGLANCE-01 (cyc2363): 純粋核先行・記録のみ (feeder 未接続のため発火しない)
import { createHeedState, noteHeed as noteHeedState, sampleHeed } from "./heed_math.js";
import { createThresholdState, noteThreshold as noteThresholdState, sampleThreshold } from "./threshold_math.js"; // POLISH-ANIM-THRESHOLD-01 (cycle1503): くぐり視線 (表示層のみ・実機確認待ち)
import { createEdgepeekState, noteEdgepeek as noteEdgepeekState, sampleEdgepeek } from "./edgepeek_math.js";
import { createIcebalanceState, noteIcebalance as noteIcebalanceState, sampleIcebalance } from "./icebalance_math.js";
import { createSnowtreadState, noteSnowtread, snowtreadCurrentOffset, applySnowtreadPitch } from "./snowtread_math.js"; // POLISH-ANIM-SNOWTREAD-01 (cycle2333): 雪上歩行の小さな沈み込み (表示層のみ・実機確認待ち)
import { createStepupState, noteStepup as noteStepupState, sampleStepup } from "./stepup_math.js";
import { banKeyFor, matchesBan, isBanned, filterBanned, isTrunkType, entityBanKey, isEntityBanned } from "./trunk_ban.js"; // queue0-A bug2 (cycle1728, v0.5.19): trunk-unit ban // HUNT-BAN-CELL-01 (cyc2385): 実体 ban は ID 単位
import { treeNeighbors, mergeTreeCands } from "./tree_cont_math.js"; // 0-D3 R1 (cycle0583): 同じ木の継続候補
import { resolveTrunkBase } from "./trunk_descent_math.js"; // 0-C R-C6-2 (cyc2391): 幹下降補正の純粋核 (横枝から幹最下段へ)
import { createTakeBanState, recordTakeBan, isTakeBanned, pruneTakeBans, clearAllTakeBans } from "./take_ban_math.js"; // TR2136-01 (cycle2200): 回収全量失敗の実行側見切り
import { createWorkBanState, recordWorkBan, isWorkBanned, pruneWorkBans, filterWorkBanned, CROP_OCCLUSION_DEFER_MS } from "./work_ban_math.js"; // cycle0832 F5: work層の見切り ban (hold枯渇後に到達不能候補を選び直す無限ループの是正)
import { createOreSpotState, noteOreSpot, sampleOreSpot } from "./orespot_math.js"; // POLISH-ANIM-ORESPOT-01 (cycle0832): 貴重鉱石への二度見 (表示層のみ・実機確認待ち)
import { createHomesightState, noteHomesight, sampleHomesight } from "./homesight_math.js"; // POLISH-ANIM-HOMESIGHT-01 (cycle0900): 拠点が見える距離まで帰ってきたときの小さな頷き (表示層のみ・実機確認待ち)
import { createSleepwatchState, noteSleepwatch, sampleSleepwatch, sleepwatchYawPullDeg } from "./sleepwatch_math.js"; // POLISH-ANIM-SLEEPWATCH-01 (cycle0910): 主人が眠り始めた瞬間に一度だけ頭を向け直す見守り視線 (表示層のみ・実機確認待ち)
import { createMountglanceState, noteMountglance, sampleMountglance, mountglanceYawPullDeg } from "./mountglance_math.js"; // POLISH-ANIM-MOUNTGLANCE-01 (cycle0936): 主人が乗り物に跨った瞬間に一度だけ頭を向け直す出発の見届け視線 (表示層のみ・実機確認待ち)
import { createWakegreetState, noteWakegreet, sampleWakegreet, wakegreetYawPullDeg } from "./wakegreet_math.js"; // POLISH-ANIM-WAKEGREET-01 (cyc1939): 主人が目覚めた瞬間に一度だけ向け直す小さな会釈 (表示層のみ・実機確認待ち)
import { createWorkglanceState, noteWorkglance, sampleWorkglance } from "./workglance_math.js"; // POLISH-ANIM-WORKGLANCE-01 (cycle1728, v0.5.19)
import { createCatchsightState, noteCatchsight, sampleCatchsight } from "./catchsight_math.js";
import { createRainShelterState, noteRainShelter, sampleRainShelter } from "./rainshelter_math.js"; // POLISH-ANIM-RAINSHELTER-01 (cycle2231): 持続雨の待機中に屋根方向へ視線を寄せる (表示層のみ・実機確認待ち) // POLISH-ANIM-CATCHSIGHT-01 (cycle2200): 主人が投げた物の追視 (表示層のみ・実機確認待ち)
import { notePortalsteady, portalsteadyOffsetsAt, isPortalsteadyActive } from "./portalsteady_math.js";
import { createSurfacebreathState, stepSurfacebreath, sampleSurfacebreath, applySurfacebreathPitch } from "./surfacebreath_math.js"; // POLISH-ANIM-SURFACEBREATH-01 (cycle1703)
import { createBubblebreathState, stepBubblebreath } from "./bubblebreath_math.js"; // POLISH-FX-BUBBLEBREATH-01 (cycle1909): 水中滞在中の冷却排気泡 (粒子ID未照合の間は記録のみ・実機確認待ち)
import { tickToolCheck, createToolCheckState } from "./toolcheck_math.js";
import { createVillagergreetState, noteVillagergreet, sampleVillagergreet } from "./villagergreet_math.js"; // POLISH-ANIM-VILLAGERGREET-01 (cycle0855): 村人とすれ違うときの小さな会釈 (表示層のみ・実機確認待ち)
import { createWarmhandsState, noteWarmhands, sampleWarmhands } from "./warmhands_math.js"; // POLISH-ANIM-WARMHANDS-01 (cycle0740) // POLISH-ANIM-TOOLCHECK-01 (cycle1807): 長時間待機中に一度だけ手元の道具を点検する (表示層のみ・実機確認待ち)
import { createLoadPostureState, noteLoadPosture, sampleLoadPosture } from "./loadposture_math.js";
import { createPartnerCheckState, notePartnerCheck, partnerCheckOffset } from "./partnercheck_math.js";
import { createEnderavertState, noteEnderavert, sampleEnderavert } from "./enderavert_math.js"; // POLISH-ANIM-ENDERAVERT-01 (cycle1940): 表示層のみ・実機確認待ち
import { createSurveyLatch, recoverSurveyLatch, surveyLatchAvailable, tripSurveyLatch, applySurveyChunkOutcome, shouldTripGlobalLatch, pruneGlobalErrorEvents } from "./survey_broken.js"; // SURVEY-BROKEN-PERMANENT 是正 (cycle0628): 進捗で fails リセット＋区画隔離＋全体ラッチのクールダウン回復
import { createXpGlanceState, noteXpGlance, sampleXpGlance, blendXpGlanceGaze } from "./xpglance_math.js"; // POLISH-ANIM-XPGLANCE-01 (cycle0628): 表示層のみ・実機確認待ち
import { restoreForbids, mergeSessionForbids, serializeForbids, forbiddenTargetIds, unionForbiddenIds, normForbiddenId, isForbiddenWorkTarget, removeSessionForbids, recomputeForbiddenIds, deriveBaseForbiddenIds } from "./session_forbids.js"; // cycle0505: forbids G4 record 側の正規化 // cycle0117: G2/G6-b 読み手 (unionForbiddenIds/forbiddenTargetIds) // Phase5 (cycle1923): sessionForbids の復元純粋核 / 読み手R1 (cycle2006) / 保存の単一形 (cycle2036)
import { createMusicnodState, noteMusicnod, sampleMusicnod } from "./musicnod_math.js"; // POLISH-ANIM-MUSICNOD-01 (cycle2006): 表示層のみ・実機確認待ち
import { createIdleState, noteIdle, sampleIdle } from "./idle_math.js"; // POLISH-ANIM-IDLE-01 (cycle2020): 待機モーション (表示層のみ・実機確認待ち)
import { createLookLeadState, tickLookLead } from "./looklead_math.js"; import { createLookSweepState, sweepDue, startLookSweep, advanceLookSweep, noteSweepFound } from "./look_sweep_math.js"; // POLISH-ANIM-LOOKLEAD-01 (cycle2036): 作業対象への視線の先行 (表示層のみ・実機確認待ち) / FOV/SWEEP (cyc2491): 見回し純粋核
import { applySettlePitch, isSettleActive, shouldSettle } from "./settle_math.js"; // POLISH-ANIM-SETTLE-01 (cycle2058): 掘削完了直後の小さな確認視線 (表示層のみ・実機確認待ち)
import { applyPlacesettlePitch, isPlacesettleActive, shouldPlacesettle } from "./placesettle_math.js"; // POLISH-ANIM-PLACESETTLE-01 (cycle2248): 設置完了直後の小さな確認視線 (表示層のみ・実機確認待ち)
import { applyCraftsettlePitch, isCraftsettleActive, shouldCraftsettle } from "./craftsettle_math.js"; // POLISH-ANIM-CRAFTSETTLE-01 (cycle0141): 製作/精錬完了直後の小さな確認視線 (表示層のみ・実機確認待ち)
import { createDeliverGuardState, noteDeliverOutcome, isDeliverCooling } from "./deliver_guard_math.js";
import { createDepositGuardState, noteDepositOutcome, isDepositCooling, nextDepositDeliverFail, planDepositDecision, noteDepositCoolEdge, resetDepositCoolCycles } from "./deposit_guard_math.js"; // cycle0740: planDepositDecision 配線 (deposit_at_home) // cycle0659: deposit F1/F3 guard // cycle0900: DEPOSIT-SUPPRESS-AND-GATE 是正 (冷却エッジ計数)
import { ownerLavaNearFromIds, lavaBelowFromIds, LAVA_BELOW_SCAN } from "./lava_detect_math.js"; // cycle0721: LAVA-01/02 検知分離 // A18-TR-01 (cycle0446): planner deliver_to_owner 満杯失敗の出口 (連続全滅3回で60秒冷却し他 goal へ譲る)
import { applyDeliverBowPitch, isDeliverBowActive, shouldDeliverBow } from "./deliverbow_math.js"; // POLISH-ANIM-DELIVERBOW-01 (cycle0446): 手渡し成功直後の小さな会釈 (表示層のみ・実機確認待ち)
import { applyStoresettlePitch, isStoresettleActive, shouldStoresettle } from "./storesettle_math.js";
import { applyNospaceYaw, isNospaceActive, shouldNospace } from "./nospace_math.js"; // POLISH-ANIM-NOSPACE-01 (cycle0537): 満杯で拾えない辺の小さな首振り (表示層のみ・実機確認待ち)
import { createBuildGateHoldState, noteBuildGateHold, clearBuildGateHold, buildGateHoldKey, createBuildGateSkipStreakState, noteBuildGateSkipStreak, clearBuildGateSkipStreak } from "./build_gate_hold_math.js"; // BUILD-GATE-HOLD (cycle0553): 建築 gate hold の累計45秒見切り (セル単位で skip し300秒全体終端だけに頼らない) + BUILD-FLOOR-SELF-01 (cyc2368): 同一 why の skip 反復を全体で数える
import { createLowCeilDuckState, noteLowCeilDuck, sampleLowCeilDuck } from "./lowceilduck_math.js"; // POLISH-ANIM-LOWCEILDUCK-01 (cycle0553): 低天井下の小さなかがみ込み持続姿勢 (表示層のみ・実機確認待ち)
import { createStowState, noteStowWork, noteStowTick, applyStowPitch, isStowActive, STOW_MAX_ARM_DEG } from "./stow_math.js"; // POLISH-ANIM-STOW-01 (cycle0522): 作業セッション終了時の道具をしまう仕草 (表示層のみ・実機確認待ち) // POLISH-ANIM-STORESETTLE-01 (cycle0505): 格納成功直後の小さな収納の仕草 (表示層のみ・実機確認待ち)
import { collectInvDurability } from "./inv_durability.js"; // cycle2311: 耐久予備ポリシーへの invDurability 供給者
import { createSwapSoundState, noteHeldItem } from "./swap_sound_math.js"; // POLISH-FX-SWAP-01 (cycle2311): 持ち替え音の発火決定 (記録のみ・実機確認待ち)
import { createOwnerReturnState, noteOwnerReturn, ownerReturnOffset } from "./ownerreturn_math.js"; // POLISH-ANIM-OWNERRETURN-01 (cycle1923): 帰還の気付き (表示層のみ・実機確認待ち) // POLISH-ANIM-PARTNERCHECK-01 (cycle1850): 主人被弾の辺で無事確認の視線 (表示層のみ・実機確認待ち)
import { deriveInspectNeeds } from "./goap_inspect.js"; // Phase6 UNKNOWN→INSPECT段1 (cycle1850): 影記録。読み手は 6-ML 層1 (cycle1940) で source スコープ限定・記録のみ接続済み // POLISH-ANIM-LOADPOSTURE-01 (cycle1832): 満載が続くと小さく前傾する (表示層のみ・実機確認待ち)
import { createMoveTracker, moveTrackStep, drainMoveEvents } from "./move_state.js"; // ground-walk Stage 0-B (cycle1703): record-only wiring // POLISH-ANIM-PORTALSTEADY-01 (cycle1640): 次元移動直後の立て直し (表示層のみ・実機確認待ち) // POLISH-ANIM-STEPUP-01 (cycle1603): 1マス段差を上る瞬間の小さな前傾 (表示層のみ・実機確認待ち) // POLISH-ANIM-ICEBALANCE-01 (cycle1543): 氷上のバランス取り (表示層のみ・実機確認待ち)
import { materialOfTypeId } from "./sfx.js"; // cycle1543: ICEBALANCE の足元カテゴリ供給 (分類の単一の正は sfx.js) // POLISH-ANIM-EDGEPEEK-01 (cycle1518): 段差手前の覗き込み視線 (表示層のみ・実機確認待ち) // POLISH-ANIM-HEED-01 (cycle1443): 主人の発言の辺で頭だけを向ける (表示層のみ・実機確認待ち) // 要望バッチB (v0.4.90): 螺旋階段の純粋幾何
import { pickaxeItemForLevel, requiredLevelFor, GROUPS } from "./bootstrap.js"; // cycle0942: toolNeed 消費点の等級→ツルハシ決定
import { createResidueState, residueTick, emitResidueParticle } from "./env_residue.js"; // POLISH-FX-ENVRESIDUE-01 (cycle0942): 環境残留表現の状態機械 (パーティクルID未照合の間は記録のみ)
import { createSfxState, sfxDigHit, sfxDigBreak, sfxStep, sfxPlace, sfxPickup, sfxSplash, sfxEat, sfxAttack, sfxLand, sfxHurt } from "./sfx.js"; // POLISH-SND-LAND-01/HURT-01 (cycle0942): 着地音・被弾音も配線 // POLISH-SND-SWIM-01 (cycle0731): 入水/出水音も配線 // POLISH-SND-PICKUP-01 (cycle0710): 回収音も配線 // 要望バッチF (v0.4.88): 素材別サウンド
import { findSources, planFor, entitySourceIds, SOURCING } from "./sourcing.js";
import { huntKillCounts, nearestEntityOfType, huntCredit, noteHuntHit, huntLedgerHitAt } from "./hunt_math.js"; // HUNT-ANIMAL-PROGRESS-01 / HUNT-NEAREST-01 (cyc2385) / HUNT-CREDIT-01 (cyc2453): 帰属の純粋核
import { createMission, advance, missionSummary, withdrawKeyOf, STEP_TYPES } from "./mission.js";
import { selectWithdrawCandidate, candKeyForFirstStep } from "./withdraw_candidate.js"; // Phase3 candKey B1 (v0.4.26): 候補選定・射影の純粋関数
import { scanOpportunities, noteAttempt, pruneCooldowns } from "./side_tasks.js";
import { createSideChase, chaseTick, sideChaseRangeFor } from "./side_chase.js"; // SIDE-COOLDOWN-CHASE (cycle1134): 接近保持と終端クールダウン
import { gateCancel, gateFactory, gateWarehouseSort, gateTeachItemDest, isHowToRequest, classifyNonCommand } from "./chat_gate.js"; // 0-C1 (cycle1155): 質問・否定・仮定・部分スコープでは中止/工場/指示を発火しない共通ゲート
import { pickNearest as veinPickNearest, veinNeighbors, capVeinCands, sameResource as veinSameResource } from "./vein_math.js";
import { fillDefOf, selectFillMedium, checkFillPreconditions, verifyFillPost, fillRunsNeeded, isSourceMediumCell, selectSafeFillStand, fillStandUnsafe } from "./fill_math.js"; // 0-C R-C4-4 S3 (cyc2381): 充填媒体の探索判定 (純粋核) // 0-D1 (cycle1400): 鉱脈継続・距離優先の純粋核
import { classifyDescent as d2Classify, ensureSpiralAnchor as d2EnsureAnchor, spiralStepAt as d2StepAt, spiralStepIndexAt as d2StepIndexAt, resolveSpiralDesync as d2Desync } from "./d2_spiral_math.js"; // 0-D2 (cycle1434): 発見後も螺旋降下 / G2 (cyc2363): 起点は ensure で固定し対象キーで作り直さない
import { allowedLogIds, countLogsForTarget } from "./tree_species_math.js";
import { isAllowedByAllowOnly, isBuildAllowedByAllowOnly, serializeAllowOnly, restoreAllowOnly, clearAllowOnly, pruneDisallowedSideSteps } from "./allow_only.js"; // 0-C2 reader (cycle1455): allowOnly enforcement // 0-D3: 樹種指定時は対象選択・進捗をその樹種だけに限定する
import { shouldReplayGaze, GAZE_REPLAY_INTERVAL_TICKS } from "./gaze_cadence_math.js"; // 0-E1 GAZE-CADENCE-01: 視線レイヤーを本体ループから分離する
import { mergeCaps, capForTarget, serializeCaps, restoreCaps } from "./cap_guard_math.js"; // 0-C2 読み手 (cycle1337): セッション上限を mission へ届ける // cyc2020: caps の DP 永続化 (cb_caps)
import { createWarehouseRegistry, serializeWarehouseRegistry, deserializeWarehouseRegistry, addCandidates, warehouseKeyOf, registerBox, removeCandidate, teachItemDest, markNeedsRecheck, confirmBox, canonicalKeyOf, configureWarehouseStock, resolveRole, warehouseAvailable, warehouseStockOf } from "./warehouse_registry.js"; // cyc2367 WH-RECHECK-01 // 倉庫 W1: 台帳の DP 永続化 (cb_warehouse)
import { WAREHOUSE_CATEGORIES, categoryLabelOf } from "./warehouse_categories.js"; // 倉庫 W1 (cyc1908): 仕分け先カテゴリ語彙の単一の正。UI 登録で category を渡し、仕分け核の category 一致を実運用で発火させる
import { planAutoWarehouse, dedupeLargeChests, autoCategoryOf } from "./warehouse_auto.js"; import { decideInitiative, shouldAssist, initiativeToggle, INIT_COOL_MS, ASSIST_RANGE } from "./initiative_math.js"; import { decideCare, CARE_COOL_MS, keepOnDeposit, REPLANT_SEED } from "./care_math.js"; import { planSortMoves } from "./warehouse_sort.js"; // 倉庫 W2 (cyc1939): 仕分け計画核を実機経路へ接続
import { verifyMove } from "./warehouse_exec.js"; // 倉庫 W2 (cyc1939): 移動直前のスロット再確認
import { itemSnapshotOf, boxSnapshotOf, buildSortInput, summarizeSort } from "./warehouse_adapter.js"; // 倉庫 W2 (cyc1939): 実コンテナ⇔boxes 形式の変換
import { createStairLookState, noteStairLook, stairLookPitch } from "./stairlook_math.js"; // POLISH-ANIM-STAIRSLOOK-01 (cycle1455): 表示層のみ・実機確認待ち
import { createOrderLookState, noteOrderAccepted, sampleOrderLook } from "./orderlook_math.js"; // POLISH-ANIM-ORDERLOOK-01: 指示受理直後の「受けました」の頷き (表示層のみ・実機確認待ち)
import { createHomebowState, noteHomeArrival, sampleHomebow } from "./homebow_math.js"; // POLISH-ANIM-HOMEBOW-01 (cyc1908): 拠点入庫完了直後の小さな一礼 (表示層のみ・実機確認待ち)
import { evalCondition, conditionExpired, isEvaluableCondition, conditionRole, evalWindowEnd, latchMetAt, pendingFireShouldStart } from "./condition_math.js"; // 0-C2 読み手 (cycle1337): 条件付き注文の発火判定。R-C2-4 (cyc2380): window 終了判定
import { serializePendingCondition, deserializePendingCondition, normalizePendingCondition } from "./pending_condition_math.js"; // E-01 (cycle1722): 条件保留を DP cb_pending_condition へ永続化し、再起動・回収・死亡での無言消失を防ぐ
import { detectUnsupportedIntent, extractCoordOrder } from "./unsupported_intent.js"; // 0-C7 (cycle1337): 未対応依頼への明示返答ゲート
import { BLUEPRINTS, buildOrderOf, materialsSummaryOf, resolveMaterialItem } from "./blueprints.js";
import { designFactory, GOAL_ALIASES } from "./factory_design.js";
import { simulate } from "./factory_sim.js";
import { layoutToBuild } from "./layout_build.js";
import { understand } from "./understanding.js";
import { buildLangIR, compareLangIR } from "./lang_ir_math.js"; // Phase5 R01 U1: tokens 中間表現の影記録 (分岐不変)
import { arbitrate, adaptOrder, adaptQA, adaptTool, adaptKnowledge, adaptChat, adaptFollowup } from "./chat_arbiter.js";
import { createConversation } from "./conversation.js";
import { composeFallback } from "./composer.js";
import { answerQuestion } from "./grounded_qa.js";
import { tryTool } from "./chat_tools.js";
import { tryMath } from "./math_tools.js";
import { lookupAll, detectLatestTopic, pickHonestyLine } from "./knowledge/index.js";
import { createNav, navSetGoal, navClearGoal, navTick, classifyTypeId, solidOfTypeId, cellUnknown, yawToward, isSafeTeleportDest } from "./nav.js";
import { createMoveConverter, convertStep, selectActuator } from "./actuator.js"; // PHASE2-G4: 移動最終段の抽象化 (変換層は純粋核、速度側は未接続)
import { guardedTeleport } from "./teleport_gate.js";
import { createFly, flySetGoal, flyClearGoal, flyTick } from "./fly.js";
import { planLongTask, countOfGroup, legMissionTarget, legLabel, mineDepthFor } from "./longtask.js";
import { executeCraftLeg, executeSmeltLeg, consumeFrom, addTo, FUEL_FALLBACK } from "./crafting.js";
import { openEquipUI } from "./equip_ui.js";
import { createEquipCore, createEquipmentApi, durabilityPcts } from "./equip_api.js";
import { createTrace, mapGoalEvent, mapPlanEvent, mapReplanEvent, mapInterruptAct, shouldRecordAct, formatTraceSummaryLines } from "./trace.js"; // Phase4 cb_trace (v0.4.56): 判断トレースの器 (記録専用)。v0.4.57: goal/plan 配線を追加。v0.4.60: replan 配線を追加。v0.4.62: 表示 U1 (selection 6 のみ)。v0.4.65: act 配線を追加
import { createFailAgg, recordAction, recordNote, formatFailSummaryLines, serializeFailAggShards, restoreFailAggShardsWithReport, planShardWrites, failRate, empiricalSuccess, blendSuccessP, formatFailBlendLine } from "./fail_vocab.js"; // Phase4 failAgg (v0.4.64): 失敗集計の純粋核。記録は noteFail/commitLastAction の内側2点だけ (S2)。読み手は状態表示のみ (S3a)。v0.4.77: S3b 永続化 (cb_failagg キー分割)
import { pickSurveyEvictions } from "./survey_evict.js"; // survey 案C (cycle2006): 容量削除の複合キー純粋核
import { recordHitReservoir } from "./survey_reservoir.js"; // survey 案R (cycle2036): リザーバサンプリング純粋核
import { noteSurveyLook, lookCoverageComplete, FULL_LOOK_MASK } from "./survey_look_math.js"; // 0-O1 SURVEY-LOOK-SYNC-01 (cyc2510): 調査完了を実観測の方向被覆へ連動させる純粋核
import { dropTupleForBlock } from "./block_drops.js";
import { isUndergroundColumn } from "./underground_math.js"; // キュー0副次 (cycle1400): 地下判定の数え上げを純粋核へ (雪層は地形に数えない規則を回帰テストで固定)
import { applyTossPitch, isTossActive, shouldToss } from "./toss_math.js"; // POLISH-ANIM-TOSS-01 (cycle1400): アイテム出現時の投げ出し表現 (表示層のみ・実機確認待ち)
import { createMirrorState, recordEdge as recordMirrorEdge } from "./mirror_math.js"; // POLISH-ANIM-MIRROR-01 (cycle1421): 主人の身振りへのお返し動作の純粋核。当面は記録のみ (辺の検証が構造的に不可能なため、cycle1421-a20)
import { createExpStore, addExpRecord, buildExpFromCommit, buildExpFromNoteFail, expCtxOf, serializeExpStore, restoreExpStore, expBytes } from "./exp_recorder.js"; // Phase7準備 6-ML (cycle0710): 経験記録のみ・挙動不変。6-ML5 export は配線しない // 基礎 N1 (v0.4.65): 決定的 block 源の獲得は sourcing の dropItem が正 (block_drops が逆引き)

const DIMS = ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"];
let _entitySourceIdSet = null; // HUNT-SCAN-BUCKET-01 (cyc2385): sourcing の entity 供給源ID集合 (遅延生成・走査の受け皿)
function entitySourceIdSet() { if (!_entitySourceIdSet) { try { _entitySourceIdSet = entitySourceIds(); } catch { _entitySourceIdSet = new Set(); } } return _entitySourceIdSet; }
const bots = new Map(); // botId -> runtime
const ownerRt = new Map(); // playerId -> {breakAt, placeAt, spawnAt, lastDay}
let tick = 0;

const dp = (e, k, fb) => { try { const v = e.getDynamicProperty(k); return v === undefined ? fb : v; } catch (err) { noteFail(e, "dp:" + k, err); return fb; } };
const dps = (e, k, v) => { try { e.setDynamicProperty(k, v); } catch (err) { noteFail(e, "dps:" + k, err); } };
// E-01 (cycle1722): 条件保留の保存・消去はこの2本に集約する (メモリと DP を必ず同時に更新し、片方だけ残して復活・消失させない)
function setPendingCondition(bot, r, pend) { try { const n = normalizePendingCondition(pend); r.pendingConditionOrder = n || pend; dps(bot, "cb_pending_condition", serializePendingCondition(pend)); } catch {} } // A01 R-1: メモリ側も保存形 (正規化済み) に揃え、往復で形が変わらないようにする
function clearPendingCondition(bot, r) { try { r.pendingConditionOrder = null; dps(bot, "cb_pending_condition", ""); } catch {} } // A01 R-3: メモリが既に null でも DP 残骸を必ず掃除する
// 失敗の可視化（v0.4.1）: 握り潰す代わりに記録する。本人の文脈（c.x.lastFail）と状態表示に戻し、
// 開発中は [LIZE DEBUG] ログも残す（同じ失敗は初回3回＋20回ごとだけ出してログを埋めない）。
const failStats = { total: 0, byWhere: {} };
// cycle0955 (Phase4): fail 文脈 snap 受け渡し (記録のみ、x は材料が無いため null のまま)
function noteFail(bot, where, err, opts) {
  failStats.total++; failStats.byWhere[where] = (failStats.byWhere[where] || 0) + 1;
  const msg = err && err.message ? String(err.message).slice(0, 120) : String(err || "");
  const r = bot ? bots.get(bot.id) : null;
  if (r) { r.failCount = (r.failCount || 0) + 1; r.lastFail = { where, msg, at: Date.now() }; (r.failLog = r.failLog || []).push(r.lastFail); if (r.failLog.length > 20) r.failLog.shift(); try { r.trace?.recordFail({ where, msg }, { g: r.goal ?? null, p: mapPlanEvent(r.lastPlan, r.lastGoal)?.p ?? null, a: r.lastAction?.act ?? null }); } catch {} try { if (r.failAgg) recordNote(r.failAgg, where, msg, Date.now()); } catch {} try { if (r.expStore && !opts?.expDone) { const er = buildExpFromNoteFail(where, msg, { at: Date.now(), pack: VERSION }); if (er) addExpRecord(r.expStore, er); } } catch {} } // 6-ML: fail軸の記録 (内部キーはモジュール側で落ちる)
  if (LIZE_DEBUG) { const n = failStats.byWhere[where]; if (LIZE_DEBUG_ALL || n <= 3 || n % 20 === 0) console.warn(`[LIZE DEBUG] v${VERSION} ${where} failed (${n}): ${msg}`); }
}
// Phase2 BTS記録 (v0.4.7): BREAK/TAKE/STORE の結果を契約形で r.last* へ記録する (記録のみ、挙動不変)。
// 失敗の集計は noteFail へ一本化し、last* は直近結果の射影に留める (a17/a20 裁定)。
// Phase2 lastAction (v0.4.9): 既存 r.last* を正として維持し、その正規化ミラーを r.lastAction へ追加記録するだけ (挙動不変、読み手は Phase 4)。
// Phase4 failAgg S3b (v0.4.77): 永続化の dirty 判定はスナップショット比較 (総数3件+両テーブル件数)。
// serialize は flush 時のみ (tick 経路では行わない)。gen は成否判定が構造的に不可能なため前進させる
// (書けていなければ復元側が世代/ハッシュ不一致で空開始に倒れる。cycle0238-a04 §4-2)。
function failAggSnapshot(r) { try { const a = r && r.failAgg; if (!a) return ""; return [a.actionTotal | 0, a.actionFail | 0, a.noteTotal | 0, Object.keys(a.byReason || {}).length, Object.keys(a.byWhere || {}).length].join("|"); } catch { return ""; } }
function flushFailAgg(bot, r) { try { if (!bot || !r || !r.failAgg) return; const snap = failAggSnapshot(r); if (!snap || snap === r.failAggSnap) return; const gen = (Number.isInteger(r.failAggGen) ? r.failAggGen : 0) + 1; const out = serializeFailAggShards(r.failAgg, { gen }); if (!out) return; const plan = planShardWrites(r.failAggWrites, out.writes); for (const k of plan.del) dps(bot, k, ""); for (const [k, v] of Object.entries(plan.set)) if (k !== "cb_failagg") dps(bot, k, v); if (plan.set["cb_failagg"]) dps(bot, "cb_failagg", plan.set["cb_failagg"]); r.failAggGen = gen; r.failAggWrites = out.writes; r.failAggSnap = snap; } catch {} }
// 6-ML (cycle0710): exp 永続化。failAgg と同型 (dirty は件数+バイト数の簡易スナップショット比較、保存失敗で noteFail を呼ばない=再帰防止)
function expSnapshot(r) { try { const st = r && r.expStore; if (!st) return ""; return [st.items.length, expBytes(st)].join("|"); } catch { return ""; } }
function flushExp(bot, r) { try { if (!bot || !r || !r.expStore) return; const snap = expSnapshot(r); if (!snap || snap === r.expSnap) return; const gen = (Number.isInteger(r.expGen) ? r.expGen : 0) + 1; const out = serializeExpStore(r.expStore, { gen }); if (!out) return; const prev = r.expWrites || {}; for (const k of Object.keys(prev)) if (!(k in out.writes)) { try { bot.setDynamicProperty(k, ""); } catch {} } for (const [k, v] of Object.entries(out.writes)) if (k !== "cb_exp") { try { bot.setDynamicProperty(k, v); } catch {} } if (out.writes["cb_exp"]) { try { bot.setDynamicProperty("cb_exp", out.writes["cb_exp"]); } catch {} } r.expGen = gen; r.expWrites = out.writes; r.expSnap = snap; } catch {} }
function commitLastAction(r, rec) { try { if (!r || !rec) return; r.actionSeq = (r.actionSeq || 0) + 1; r.lastAction = { act: rec.act || null, ok: !!rec.ok, reason: rec.reason || null, item: rec.item || null, at: rec.at || Date.now(), seq: r.actionSeq }; try { const trec = { k: "result", a: rec.act || null, r: rec.ok ? "ok" : "ng" }; if (!rec.ok && typeof rec.reason === "string" && rec.reason) trec.fr = { w: rec.act || null, m: rec.reason }; r.trace?.record(trec); } catch {} try { if (r.failAgg) recordAction(r.failAgg, rec, r.actionSeq); } catch {} try { if (r.expStore) { const er = buildExpFromCommit(rec, expCtxOf(r, rec, { pack: VERSION })); if (er) addExpRecord(r.expStore, er); } } catch {} } catch {} } // 6-ML: result軸の記録 (戻り値は使わない)
// 6-ML U4 (cyc2364 A17再整形): MOVE の終端記録 (記録のみ・挙動不変)。到着=成功は目標座標キーで1回だけ、例外=失敗は同一目標+理由で5秒間引き。ground 委譲は in_progress であり失敗として記録しない。
function recordMoveExp(r, outcome, via) {
  try {
    if (!r || !outcome) return;
    const t = r.target; if (!t) return;
    const goalKey = [Math.floor(t.x), Math.floor(t.y || 0), Math.floor(t.z), via].join(",");
    if (outcome.ok) { if (r.expMoveDoneKey === goalKey) return; r.expMoveDoneKey = goalKey; }
    else { const fk = goalKey + "|" + (outcome.reason || ""); if (r.expMoveFailKey === fk && Date.now() - (r.expMoveFailAt || 0) < 5000) return; r.expMoveFailKey = fk; r.expMoveFailAt = Date.now(); }
    r.lastMove = { act: "MOVE", ok: !!outcome.ok, reason: outcome.ok ? null : (outcome.reason || null), item: null, via: via || null, at: Date.now() };
    commitLastAction(r, r.lastMove);
  } catch {}
}
// 6-ML U4: EQUIP の成否記録 (記録のみ・挙動不変)。理由は fromEquipmentResult で契約語彙へ正規化する。
function recordEquipExp(r, res, via) {
  try {
    if (!r || !res || typeof res !== "object") return;
    const norm = fromEquipmentResult(res, "setEquip");
    const item = (res.item && typeof res.item === "object") ? (res.item.typeId || null) : (typeof res.item === "string" ? res.item : (typeof res.typeId === "string" ? res.typeId : null));
    r.lastEquip = { act: "EQUIP", ok: !!norm?.ok, reason: norm?.ok ? null : (norm?.reason || null), item, via: via || "equip_core", at: Date.now() };
    commitLastAction(r, r.lastEquip);
  } catch {}
}
function recordTake(r, via, o) { try { r.lastTake = { act: "TAKE", via, ok: !!o.ok, reason: o.reason || null, taken: o.taken || 0, partial: !!o.partial, item: o.item || null, at: Date.now() }; commitLastAction(r, r.lastTake); } catch {} }
function noteTakeFull(bot, r, key, typeId) { const now = Date.now(); if (r.takeFullKey === key && now - (r.takeFullAt || 0) < 60000) return; r.takeFullKey = key; r.takeFullAt = now; noteFail(bot, "bts_take:inventory_full", new Error("inventory full: " + typeId)); }
function noteTakeBan(r, entityId, typeId, sticky = false) { try { if (!r.takeBan) r.takeBan = createTakeBanState(); recordTakeBan(r.takeBan, entityId, typeId, Date.now(), sticky); } catch {} } // TR2136-01 (cycle2200): 記録専用 (noteFail は呼ばない＝失敗ログの二重計上をしない)
function recordStore(r, kind, res) { try { const moved = res?.moved || 0; const failed = !!res?.failed; const partial = failed && moved > 0; // Phase2 STORE語彙是正 (v0.4.11, cycle-1001 a06 裁定): ok/reason は契約 REASONS のみ。空振りは失敗でなく ok+detail.empty、部分移送は ok+detail.partial、全滅は INVENTORY_FULL+detail.side:"target"。量と完全性は detail へ分離する
  r.lastStore = { act: "STORE", kind, ok: moved > 0 || !failed, reason: moved === 0 && failed ? "INVENTORY_FULL" : null, moved, partial, detail: { empty: moved === 0 && !failed, partial, side: moved === 0 && failed ? "target" : null }, at: Date.now() }; commitLastAction(r, r.lastStore); } catch {} }
function recordWithdraw(bot, r, res) { try { const d = res?.detail || {}; r.lastWithdraw = { act: "WITHDRAW", ok: !!res?.ok, reason: res?.reason || null, taken: d.taken || 0, partial: !!d.partial, item: d.item || null, at: Date.now() }; commitLastAction(r, r.lastWithdraw); if (res && !res.ok && res.reason) noteFail(bot, "bts_withdraw:" + String(res.reason).toLowerCase(), new Error("withdraw failed: " + res.reason), {expDone: true}); } catch {} }
const wdp = (k, fb) => { try { const v = world.getDynamicProperty(k); return v === undefined ? fb : v; } catch { return fb; } };
const wdps = (k, v) => { try { world.setDynamicProperty(k, v); } catch {} };
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function getPlayer(id) { for (const p of world.getAllPlayers()) if (p.id === id) return p; return null; }
const botByOwner = new Map(); // ownerId -> { bot, at }（Phase 0 負荷対策: findBotEntity のキャッシュ）
const BOT_MISS_TTL_MS = 5000;  // 「Botなし」結果の保持時間
function findBotEntity(ownerId, force = false) {
  const ent = botByOwner.get(ownerId);
  if (!force && ent) {
    if (ent.bot) {
      let alive = false;
      try { alive = typeof ent.bot.isValid === "function" ? ent.bot.isValid() : !!ent.bot.isValid; } catch { alive = false; }
      if (alive) return ent.bot;
      botByOwner.delete(ownerId); // 死んでいる参照は捨てて実走査へ
    } else if (Date.now() - ent.at < BOT_MISS_TTL_MS) {
      return null;
    }
  }
  for (const d of DIMS) { try { for (const e of world.getDimension(d).getEntities({ type: BOT_ID })) if (dp(e, "cb_owner", "") === ownerId) { botByOwner.set(ownerId, { bot: e, at: Date.now() }); return e; } } catch {} }
  botByOwner.set(ownerId, { bot: null, at: Date.now() });
  return null;
}
function invOf(e) { try { return e.getComponent("minecraft:inventory")?.container; } catch { return null; } }
function hpOf(e) { try { const h = e.getComponent("minecraft:health"); return { cur: h.currentValue, max: h.effectiveMax || h.maxValue || 20 }; } catch { return { cur: 20, max: 20 }; } }
// RR-05 (cycle1303): 実測できた HP だけを返す。再開判定は未実測 (UNKNOWN) を満タンと読まない
function hpOfMeasured(e) { try { const h = e.getComponent("minecraft:health"); if (!h) return null; const cur = h.currentValue, max = h.effectiveMax || h.maxValue || 20; if (!Number.isFinite(cur) || !Number.isFinite(max) || max <= 0) return null; return { cur, max }; } catch { return null; } }
const SUSPEND_RESUME_WAIT_MS = 180000;
const PLAIN_SUSPEND_WAIT_MS = 600000; const PLAIN_RETRY_WAIT_MS = 45000, PLAIN_RETRY_MAX = 3, PLAIN_RETRY_REASONS = new Set(["target_not_found", "no_progress", "cannot_reach_area"]); // cycle0606: 単発 suspended 6理由の期限 (10分)。再開でなく終了掃除への出口
const PLAIN_SUSPEND_REASONS = new Set(["hostile_stuck", "cannot_return", "no_progress", "cannot_reach_area", "target_not_found", "unknown_step"]);
const F1_NO_PROGRESS_RESUME_LIMIT = 3; const F1_NO_PROGRESS_MS = 240000; // PERSIST-01: 90秒→4分 // F1-TIME-01: 実進捗なし90秒で打ち切り // cycle0033 F1: progress-less resume cutoff
const F1_SUSPEND_TOTAL_BACKSTOP = 120; // PERSIST-01: 30→120 // cycle0033 F1: backstop via persisted suspendCount // RR-05: cannot_recover の回復待ち上限 (出口のない恒久 suspended を作らない)
// RR-05 (cycle1303): cannot_recover で suspended な mission の再開/待ち/期限切れを集約する唯一の担い手。
// 戻り値: null=対象外 / "resumed"=HP実測で比>=0.5 を確認し再開 / "waiting"=期限内は破棄しない / "expired"=期限超過 (終了掃除は呼び出し側の文脈別)
function tickSuspendedResume(bot, r) {
  const m = r && r.mission; if (!m || m.status !== "suspended" || (m.suspendReason !== "cannot_recover" && m.suspendReason !== "inv_unreadable")) return null;
  if (!m.suspendWaitSince || !Number.isFinite(m.suspendWaitSince) || m.suspendWaitSince <= 0 || m.suspendWaitSince > Date.now()) { m.suspendWaitSince = Date.now(); persistMission(bot, r, true); } // cycle1807: 初回設定の瞬間に強制保存する (waiting 経路は保存を呼ばないため) / cycle2311: 未来値・文字列等の異常値は現在時刻へ打ち直す (無検証採用だと期限切れに到達しない)
  if (m.suspendReason === "inv_unreadable") {
    if (invOf(bot)) { m.blocked = null; m.invUnreadObs = 0; m.status = "active"; m.suspendReason = null; m.suspendWaitSince = null; r.suspendNotified = false; persistMission(bot, r, true); return "resumed"; } // SUSPEND-NOTIFY-ONESHOT-01: 再開確定点で通知済み印を戻す (次回保留でも通知する)
    if (Date.now() - m.suspendWaitSince > SUSPEND_RESUME_WAIT_MS) return "expired";
    return "waiting";
  }
  const h = hpOfMeasured(bot);
  if (h && (h.cur / h.max) >= 0.5) { m.blocked = null; m.recoverObs = 0; m.status = "active"; m.suspendReason = null; m.suspendWaitSince = null; r.suspendNotified = false; persistMission(bot, r, true); return "resumed"; } // SUSPEND-NOTIFY-ONESHOT-01: 再開確定点で通知済み印を戻す
  if (Date.now() - m.suspendWaitSince > SUSPEND_RESUME_WAIT_MS) return "expired";
  return "waiting";
}
// cycle0606 PLAIN-SUSPEND-NOEXIT 是正: 単発 (longtask 無し・legsOnly でない) mission が通常理由で
// suspended になった場合の期限型の出口。tickSuspendedResume のスコープは広げない別担い手。
// 戻り値: null=対象外 / "waiting"=期限内 (初回は suspendWaitSince を打刻し強制保存) / "expired"=期限超過 (終了掃除は呼び出し側)
// 再開はしない (停滞カウンタ掃除なしの再開は即再suspendループになるため、終了のみが出口)。
function tickPlainSuspendExpiry(bot, r) {
  const m = r && r.mission; if (!m || m.status !== "suspended") return null; if (!PLAIN_SUSPEND_REASONS.has(m.suspendReason) && (m.suspendReason === "cannot_recover" || m.suspendReason === "inv_unreadable" || typeof m.suspendReason !== "string" || !m.suspendReason)) return null; // SUSPEND-REASON-UNKNOWN 形(i): 未知理由 (旧版DP・破損等) にも期限出口を持たせる。再開系2理由は tickSuspendedResume の担当なので対象外のまま
  if (m.order?.legsOnly && (r.longtask || (r.buildPlan && r.buildPlan.stage === "gather"))) return null; // legsOnly は担い手 (長期タスク leg / 建築 gather 相) が実在する間だけ対象外。担い手喪失時は通常の期限出口へ落とす (SUSPEND-LEGSONLY-ORPHAN-01)
  if (!m.suspendWaitSince || !Number.isFinite(m.suspendWaitSince) || m.suspendWaitSince <= 0 || m.suspendWaitSince > Date.now()) { m.suspendWaitSince = Date.now(); persistMission(bot, r, true); }
  if (Date.now() - m.suspendWaitSince > PLAIN_SUSPEND_WAIT_MS) return "expired";
  return "waiting";
}
// PERSIST-01 (v0.5.300→v0.5.301 分離): 単発の「見つからない/進まない/辿り着けない」保留を、45秒おいて探索状態を掃除してから最大3回やり直す。
// tickPlainSuspendExpiry (期限出口の担い手) は変えず、その手前で呼ぶ別担い手とする。legsOnly (長期タスク・建築の工程) は対象外。
// 掃除なしの再開は即再保留ループになるため、段階・巡回点・停滞の各カウンタを0へ戻す。上限超過後は従来どおり10分の期限出口へ落ちる。
function tickPlainRetry(bot, r) {
  const m = r && r.mission; if (!m || m.status !== "suspended" || m.order?.legsOnly) return null;
  if (!m.suspendWaitSince || !Number.isFinite(m.suspendWaitSince)) return null; // 打刻は tickPlainSuspendExpiry が担う
  if (PLAIN_RETRY_REASONS.has(m.suspendReason) && (m.plainRetries || 0) < PLAIN_RETRY_MAX && Date.now() - m.suspendWaitSince > PLAIN_RETRY_WAIT_MS) {
    try {
      const st = m.steps?.[m.currentStep];
      if (st) { for (const k of ["searchStage", "searchObs", "searchWp", "wpObs", "unknownObs", "regionObs", "regionTotalObs", "regionFrozenObs", "routeFrozenObs", "stallObs", "foundStallObs", "wdFrozenObs"]) if (k in st) st[k] = 0; st.searchCenter = null; }
      m.plainRetries = (m.plainRetries || 0) + 1; m.blocked = null; m.status = "active"; m.suspendReason = null; m.suspendWaitSince = null; r.suspendNotified = false;
      r.plainDigFoldedFor = null; // 潜行もやり直す
      noteFail(bot, "mission:plain_retry", new Error(String(m.plainRetries)));
      persistMission(bot, r, true);
      return "resumed";
    } catch {}
  }
  return null;
}
function f1ProgressSnap(bot, r) {
  const m = r?.mission, st = (m && Array.isArray(m.steps)) ? (m.steps[m.currentStep] || null) : null;
  return { leg: r?.longtask?.legIdx ?? -1, step: m?.currentStep ?? -1, have: st?.have || 0, banked: st?.banked || 0, tSteps: r?.tunnel?.steps || 0, sK: (r?.spiral && Number.isFinite(r.spiral.k)) ? r.spiral.k : -1, y: Math.floor(bot?.location?.y ?? 0) };
}
function f1Progressed(prev, cur) { return cur.leg !== prev.leg || cur.step !== prev.step || cur.have > prev.have || cur.banked > prev.banked || cur.tSteps > prev.tSteps || cur.sK > prev.sK || cur.y < prev.y; }
function f1ResumeDecision(bot, r) {
  // F1-TIME-01 (v0.5.269): 回数でなく「最後の実進捗からの経過時間」で打ち切る。保留→再開は毎秒回るため、
  // 回数3では1段に数秒かかる掘削 (土・石の螺旋) の途中で打ち切られていた。破壊成功も進捗に数える。
  const m = r.mission, now = Date.now(), cur = f1ProgressSnap(bot, r), prev = r.f1ProgSnap || null;
  const lb = r.lastBreak; cur.breakAt = (lb && lb.ok === true && typeof lb.at === "number") ? lb.at : 0;
  if (!prev) { r.f1ProgSnap = cur; r.f1NoProgResumes = 0; r.f1ProgAt = now; return (m.suspendCount || 0) >= F1_SUSPEND_TOTAL_BACKSTOP ? "terminate" : "resume"; }
  if ((m.suspendCount || 0) >= F1_SUSPEND_TOTAL_BACKSTOP) return "terminate"; // F1-BREAKAT-BLIND-01 是正 (b)+: backstop を !prev 初回だけでなく毎回評価する (snap 保持中の再開ループにも出口を持たせる)
  const snapProg = f1Progressed(prev, cur), breakProg = cur.breakAt > (prev.breakAt || 0);
  if (snapProg) { r.f1NoProgResumes = 0; m.suspendCount = 0; r.f1ProgAt = now; } else if (breakProg) { r.f1NoProgResumes = 0; r.f1ProgAt = now; } else r.f1NoProgResumes = (r.f1NoProgResumes || 0) + 1;
  r.f1ProgSnap = { ...cur, y: Math.min(prev.y, cur.y), tSteps: Math.max(prev.tSteps, cur.tSteps), sK: Math.max(prev.sK, cur.sK), breakAt: Math.max(prev.breakAt || 0, cur.breakAt) };
  if (!r.f1ProgAt) r.f1ProgAt = now;
  return now - r.f1ProgAt > F1_NO_PROGRESS_MS ? "terminate" : "resume";
}
function groundY(dim, x, z, fallback, refY) {
  // BASICS-01: 現在Y近傍の床探索 (窓は fly.js groundNear と同じ +3/-8)。最上部ブロック
  // (天井・地表・樹冠) へは吸着しない。床候補は「立ち位置 fy が refY+1 以下で、頭上2セルに
  // 固体が無い」ものだけを適格とし、その中で参照Yに最も近いものを選ぶ。窓内に適格な床が
  // 無ければ fallback (現在Y維持 = UNKNOWN として高度を変えない)。溶岩面より下は床にしない。
  const ry = (typeof refY === "number" && isFinite(refY)) ? refY : fallback;
  if (typeof ry !== "number" || !isFinite(ry)) return fallback;
  const bx = Math.floor(x), bz = Math.floor(z);
  const cellAt = (y) => { try { return dim.getBlock({ x: bx, y, z: bz }) || null; } catch { return null; } };
  const solidAt = (y) => { const b = cellAt(y); if (!b) return null; try { return solidOfTypeId(b.typeId); } catch { return null; } };
  let best = null;
  const top = Math.floor(ry) + 3, bot = Math.floor(ry) - 8;
  for (let y = top; y >= bot; y--) {
    const b = cellAt(y); if (!b) continue;
    const id = b.typeId || "";
    if (id === "minecraft:air") continue;
    if (id.includes("lava")) break;
    if (id.includes("water")) { const fy = y + 1; if (fy <= ry + 1 && (best === null || Math.abs(fy - ry) < Math.abs(best - ry))) best = fy; break; }
    let solid = false; try { solid = solidOfTypeId(b.typeId); } catch { solid = false; }
    if (!solid) continue;
    const fy = y + 1;
    if (fy > ry + 1) continue;
    if (solidAt(y + 1) !== false || solidAt(y + 2) !== false) continue;
    if (best === null || Math.abs(fy - ry) < Math.abs(best - ry) || (Math.abs(fy - ry) === Math.abs(best - ry) && fy < best)) best = fy;
  }
  return best === null ? fallback : best;
}

function rt(bot) {
  if (!bots.has(bot.id)) bots.set(bot.id, { target: null, anchor: null, sayCd: 0, zapCd: 0, lastSay: "", lastPos: null, stuckSec: 0, scan: null, sessionStart: Date.now(), lastTopic: null, lastTopicAt: 0, moveAct: "follow", deliverFail: false, greetedDay: -1, wmem: null, perc: null, percAt: 0, percTargets: {}, work: null, goal: null, goalAt: 0, wander: null, wanderAt: 0, lastChunkKey: "",
    // v0.3.0 統合分
    nav: null, navDim: null, navMode: "direct", mission: undefined, missionKills: 0, deliveredFlag: false, conv: null, fallbackStreak: 0, lastCtx: null, lastChatAt: 0, lastPraiseAt: 0, lastDangerAt: 0, sideState: { cooldowns: {}, now: 0 }, sideTask: null, sideChase: null, sideHeldTask: null, sideContinuation: false, mTargetLoc: null, mTargetType: null, mTargetEntity: null, mTargetKind: null, mFound: false, mAtReturn: false, mScan: null, percOpps: [], buildPlan: null, hyst: null, suspendNotified: false, usedHonesty: [],
    lastAmbientAt: 0, equipCore: null, equipRestored: false, equipChanged: null, equipChangedAt: 0, equipFromOwner: false, justHealedAt: 0, lastAmmoCount: 0, lastHealCount: 0,
    // v0.3.9: 飛行・目標固定・ウォッチドッグ
    fly: null, flyDim: null, flyMode: "ground", ownerPosCache: null, moveTracker: null, moveDim: null, moveState: null, moveEvents: [], surfacebreathState: null, workglanceState: null, workglanceSeenAt: 0, chestglanceState: null, lastChestGlance: null, // POLISH-ANIM-CHESTGLANCE-01 (cyc2363): 記録のみ先行 (状態は遅延生成 createChestGlanceState) catchsightState: null, catchsightPrevItemIds: null, catchsightPending: [], lastCatchSight: null, toolcheckState: null, loadpostureState: null, partnercheckState: null, ownerreturnState: null, idleState: null, lastIdle: null, idleSinceMs: null, idleAnchor: null, toolcheckSample: null, mTargetKey: "", mTargetSince: 0, mLastHave: -1, mBanKey: "", mBanUntil: 0, takeBan: null, pickupBanKey: "", pickupBanSince: 0, pickupBanBest: -1, pickupBanBanked: 0, watchHist: [], watchAt: 0, lastHopAt: 0, followFailSince: 0, followFailKey: "", followFailAnchor: null, followFail: null, followNotifiedKey: "", followTrackId: "", followStartDist: null, followNotifiedAnchorKey: "", followFailGapSince: 0, followFailGapKind: "", followAnchorFolds: 0, followAnchorFoldKey: "", followBestDist: null, followDistFoldRef: null, followDistFolds: 0, followDistFoldKey: "",
    // v0.4.0: 長期自律タスク
    sustain: undefined, sustainSig: null, sustainPlan: null, sustainDescent: null, sustainSuspendedAt: null, // フェーズ4 単位2-a: 持続採掘の状態。単位2-b: sustainDescent は降下駆動中フラグ {key, since} (揮発性・DP へ保存しない)。sustainSuspendedAt は suspended へ倒れた時刻 (揮発性・DP へ保存しない。SUSTAIN-SUSPEND-NO-INSESSION-EXIT-01)
    longtask: undefined, ltLegActive: false, mineLeg: null, mineDir: null, spiral: null, d2Anchor: null, // 0-D2 G2: 螺旋入口は tunnel と分離して保持 (破棄は abandonTunnel/resetPlaceState 等)
    // v0.4.1: 失敗記録・装備破損の監視
    failLog: [], lastFail: null, failCount: 0, equipPrev: null, equipPollAt: 0, weaponBrokeUntil: 0, armorBrokeUntil: 0, armorBrokeUntilBySlot: {}, depFailSaidAt: 0,
    // Phase 0 負荷対策: persistMission の dirty 判定と scanBlockNear の型別キャッシュ
    missionSig: null, mScanMap: null, logScanCursor: 0 });
  const r = bots.get(bot.id);
  if (!r.trace) { try { r.trace = createTrace({ load: () => dp(bot, "cb_trace", ""), save: (v) => dps(bot, "cb_trace", v) }); } catch { r.trace = null; } } // Phase4 cb_trace (v0.4.56): fail/result の記録専用。保存失敗由来の fail は器側で落とす (再帰防止)
  if (!r.workBan) { try { r.workBan = createWorkBanState(); } catch { r.workBan = null; } } // cyc2232 A02 (0-D1): workBan を初期生成し vein 選定の fail-closed 全滅を防ぐ
  if (!r.planRunner) { try { r.planRunner = createPlanRunner({ ...createSystemScheduler(system), maxSlices: 240 }); } catch { r.planRunner = null; } } // Phase4 P4-A S2-2: プローブ不可なら null のまま同期運用 (記録は fail 系の間引き作法に従い毎tick出さない)
  if (!r.failAgg) { try { r.failAgg = createFailAgg(); const rep = restoreFailAggShardsWithReport((k) => dp(bot, k, "")); if (rep && rep.status === "ok") r.failAgg = rep.agg; try { const m = JSON.parse(dp(bot, "cb_failagg", "") || "null"); if (m && Number.isInteger(m.gen)) r.failAggGen = m.gen; } catch {} r.failAggSnap = failAggSnapshot(r); } catch { if (!r.failAgg) r.failAgg = null; } } // Phase4 failAgg: S3b 永続化 (cb_failagg キー分割)。clearPlanRecords へ登録しない
  if (!r.expStore) { try { const rep = restoreExpStore((k) => dp(bot, k, "")); r.expStore = rep.store; try { const m = JSON.parse(dp(bot, "cb_exp", "") || "null"); if (m && Number.isInteger(m.gen)) r.expGen = m.gen; } catch {} r.expSnap = expSnapshot(r); } catch { if (!r.expStore) r.expStore = null; } } // 6-ML (cycle0710): 経験ストア復元。失敗時は null で本体に影響させない
  if (r.mission === undefined) { // DP cb_mission から復元（再召喚・再起動をまたぐ）
    try { const mj = dp(bot, "cb_mission", ""); const mp = mj ? JSON.parse(mj) : null;
      if (mp && typeof mp === "object" && !Array.isArray(mp)) { const acc = acceptPersistObject(mp); // PERSIST 2b (cyc2498)
        if (acc.status === "future" || acc.status === "invalid") { r.mission = null; r.missionFutureVersion = true; }
        else if (mp.steps !== undefined && !Array.isArray(mp.steps)) r.mission = null;
        else { const { v: _v, ...rest } = mp; r.mission = rest; } // 復元で v を剥がす (メモリ形へ混入させない)
      } else r.mission = (mp === null ? null : null);
    } catch { r.mission = null; }
    // cycle1923 (a08 案B): STEP_TYPES 外のステップを含む mission は fail-closed で破棄する (版跨ぎの旧保存が無出口 mission を抱え続けないため)
    try { if (r.mission && Array.isArray(r.mission.steps) && r.mission.steps.some((st) => !STEP_TYPES.includes(st?.type))) r.mission = null; } catch {}
    r.missionSig = missionSig(r.mission); // 復元しただけの状態では DP へ書き戻さない
  }
  if (r.conv === null && !r.convRestored) { // P5-R03 (cyc2584): 会話状態を DP cb_conv から復元 (convOf は bot を持たないため rt 側で生成+復元する)
    r.convRestored = true;
    try { r.conv = createConversation(); const s = dp(bot, "cb_conv", ""); if (s) r.conv.restore(s); } catch {}
  }
  if (r.sessionForbids === undefined) { // Phase5 (cycle1923): セッション禁止を DP cb_forbids から復元 (undefined センチネル方式、mission と同形)
    try { const fj = dp(bot, "cb_forbids", ""); r.sessionForbids = restoreForbids(fj); } catch { r.sessionForbids = []; }
  }
  if (r.allowOnly === undefined) { // 0-C2 (cycle1604): allowOnly を DP cb_allowonly から復元 (永続化と解除は同サイクルで導入。壊れた保存は制限なし)
    try { r.allowOnly = restoreAllowOnly(dp(bot, "cb_allowonly", "")); } catch { r.allowOnly = null; }
  }
  if (r.caps === undefined) { // 0-C2 (cyc2020): セッション上限を DP cb_caps から復元 (従来は保存自体が無く、再召喚・再起動で上限だけ無言消失していた。壊れた保存は上限なし)
    try { r.caps = restoreCaps(dp(bot, "cb_caps", "")); } catch { r.caps = []; }
  }
  if (r.warehouse === undefined) { // 倉庫 W1: 台帳を DP cb_warehouse から復元 (壊れた保存は空台帳として開始し、本体を止めない)
    try { const wj = dp(bot, "cb_warehouse", ""); r.warehouse = wj ? deserializeWarehouseRegistry(wj) : createWarehouseRegistry(); } catch { r.warehouse = createWarehouseRegistry(); }
  }
  if (r.endgoal === undefined) { // ENDGOAL W-A (cyc2363): 段階1 shadow 状態を DP cb_endgoal から復元 (undefined センチネル方式。壊れた保存は未開始 null)
    try { const ej = dp(bot, "cb_endgoal", ""); const eo = ej ? JSON.parse(ej) : null;
      r.endgoal = (eo && acceptPersistObject(eo).status !== "future" && acceptPersistObject(eo).status !== "invalid" && eo.st && typeof eo.st.phase === "string") ? { st: { ...createEndgoalState(), ...eo.st }, milestones: Array.isArray(eo.milestones) ? eo.milestones.filter((x) => typeof x === "string") : [], phaseSince: eo.phaseSince || 0, endReason: eo.endReason || null, lastAction: null } : null;
    } catch { r.endgoal = null; }
    r.endgoalSig = undefined;
  }
  if (r.sustain === undefined) { // フェーズ4 単位2-a: DP cb_sustain から復元 (undefined センチネル方式)
    try { const sj = dp(bot, SUSTAIN_DP_KEY, ""); const so = sj ? JSON.parse(sj) : null;
      const rr = so ? restoreSustain(so) : { ok: false, reason: "empty" };
      if (rr.ok) { r.sustain = rr.state; r.sustainPlan = resumePlan(rr.state); }
      else { r.sustain = null; r.sustainPlan = null; if (so) dps(bot, SUSTAIN_DP_KEY, ""); }
    } catch { r.sustain = null; r.sustainPlan = null; try { dps(bot, SUSTAIN_DP_KEY, ""); } catch {} }
    r.sustainSig = sustainSigOf(r.sustain);
  }
  if (r.chestglanceState === null) { try { r.chestglanceState = createChestGlanceState(); } catch { r.chestglanceState = null; } } // POLISH-ANIM-CHESTGLANCE-01 (cyc2363): 記録のみ先行・遅延生成
  if (r.pendingConditionOrder === undefined) { // E-01 (cycle1722): 条件保留を DP cb_pending_condition から復元 (undefined センチネル方式、mission と同形。壊れた保存は保留なし)
    try { r.pendingConditionOrder = deserializePendingCondition(dp(bot, "cb_pending_condition", "")); } catch { r.pendingConditionOrder = null; }
  }
  if (r.pendingGearSet === undefined) { // 0-F R-2 (cyc2379): 一式の残り部位を DP cb_pending_gear から復元 (undefined センチネル方式)。mission が無い/復元で破棄された場合は復元せず DP 残骸も掃除する (単独では発火させない)。GEARSET-CHAIN-LTDEAD-01 (cyc2400): 部位の実行形は長期タスクが通常経路のため、存続条件に DP cb_longtask の存在も加える (復元順が longtask 復元より前段にあるため DP を直接見る)
    try { const gj = dp(bot, "cb_pending_gear", ""); const arr = gj ? JSON.parse(gj) : null; let rawItems = null; // PERSIST 2b: 旧形=配列 / 新形=エンベロープ {v,items}
      if (Array.isArray(arr)) rawItems = arr; else if (arr && typeof arr === "object" && acceptPersistObject(arr).status !== "future" && acceptPersistObject(arr).status !== "invalid") rawItems = arr.items;
      const okArr = Array.isArray(rawItems) ? rawItems.filter((x) => typeof x === "string" && x.startsWith("minecraft:")) : []; let hasLt = false; try { const lj2 = dp(bot, "cb_longtask", ""); const lo2 = lj2 ? JSON.parse(lj2) : null; hasLt = !!(lo2 && typeof lo2 === "object" && !Array.isArray(lo2) && acceptPersistObject(lo2).status !== "future" && acceptPersistObject(lo2).status !== "invalid"); } catch {} r.pendingGearSet = ((r.mission || hasLt) && okArr.length) ? okArr : null; if (!r.pendingGearSet) dps(bot, "cb_pending_gear", ""); } catch { r.pendingGearSet = null; }
  }
  if (r.pendingAfterTool === undefined) { // RG U3 (cyc2394): 道具調達の保留注文を DP cb_pending_tool から復元 (undefined センチネル方式)。保存対象は注文オブジェクトのため kind/target/tool の形検証を行い、壊れた保存は保留なし＋DP残骸掃除。mission も長期タスクも無い場合は復元せず単独では発火させない。TOOLCHAIN-RESTORE-LTGATE-01 (cyc2405): 調達の実行形は長期タスクが通常経路のため、存続条件に DP cb_longtask の存在も加える (gear 側 GEARSET-CHAIN-LTDEAD-01 と同形。復元順が longtask 復元より前段にあるため DP を直接見る)
    try { const tj = dp(bot, "cb_pending_tool", ""); const moRaw = tj ? JSON.parse(tj) : null; let mo2 = null; // PERSIST 2b: 未来版は復元せず、復元時は v を剥がす
      if (moRaw && typeof moRaw === "object" && !Array.isArray(moRaw) && acceptPersistObject(moRaw).status !== "future" && acceptPersistObject(moRaw).status !== "invalid") { const { v: _v, ...rest } = moRaw; mo2 = rest; }
      const okMo = !!(mo2 && typeof mo2.kind === "string" && mo2.kind && typeof mo2.target === "string" && mo2.target && typeof mo2.tool === "string" && mo2.tool); let hasLt = false; try { const lj3 = dp(bot, "cb_longtask", ""); const lo3 = lj3 ? JSON.parse(lj3) : null; hasLt = !!(lo3 && typeof lo3 === "object" && !Array.isArray(lo3) && acceptPersistObject(lo3).status !== "future" && acceptPersistObject(lo3).status !== "invalid"); } catch {} r.pendingAfterTool = ((r.mission || hasLt) && okMo) ? mo2 : null; if (!r.pendingAfterTool) dps(bot, "cb_pending_tool", ""); } catch { r.pendingAfterTool = null; }
  }
  if (r.longtask === undefined) { // DP cb_longtask から復元
    try { const lj = dp(bot, "cb_longtask", ""); const lp = lj ? JSON.parse(lj) : null; // PERSIST 2b: 帯域内 v 判定＋最小形検証＋未来版 quarantine
      if (lp && typeof lp === "object" && !Array.isArray(lp)) { const acc = acceptPersistObject(lp);
        if (acc.status === "future" || acc.status === "invalid") { r.longtask = null; r.longtaskFutureVersion = true; }
        else if (!Array.isArray(lp.legs) || (lp.legIdx !== undefined && !Number.isFinite(lp.legIdx))) r.longtask = null;
        else { const { v: _v, ...rest } = lp; r.longtask = rest; }
      } else r.longtask = null;
    } catch { r.longtask = null; }
  }
  return r;
}
function stats(bot) { try { const p = JSON.parse(dp(bot, "cb_stats", "{}")); const a = acceptPersistObject(p); if (a.status === "future" || a.status === "invalid") return {}; const { v: _v, ...rest } = p; return rest; } catch { return {}; } } // PERSIST 2a: 旧形受理・未来版/非オブジェクトは {} へ
function saveStats(bot, s) { dps(bot, "cb_stats", JSON.stringify(stampPersistVersion(s))); } // PERSIST 2a: v:1 付与 (遅延移行)
function say(owner, bot, text, force = false) {
  const r = rt(bot); const now = Date.now();
  if (!force && now - r.sayCd < 7000) return false;
  if (text === r.lastSay && now - r.sayCd < (force ? 7000 : 30000)) return false;
  r.sayCd = now; r.lastSay = text;
  try { owner.sendMessage(`§b<リゼ>§r ${typeof voiceSay === "function" ? voiceSay(owner, bot, r, text) : text}`); } catch {}
  return true;
}
// 独り言（環境発話）の間引き: 大きなイベント以外は30分に1回まで（TANAKA指示 2026-11-24）
function sayAmbient(owner, bot, text) {
  const r = rt(bot); const now = Date.now();
  if (now - (r.lastAmbientAt || 0) < 30 * 60 * 1000) return false;
  if (say(owner, bot, text)) { r.lastAmbientAt = now; return true; }
  return false;
}
function sayFromCategoryAmbient(owner, bot, cat) {
  const lines = ALL_LINES[cat]; if (!lines || !lines.length) return;
  sayAmbient(owner, bot, pick(lines));
}
function sayFromCategory(owner, bot, cat, force = false) {
  const lines = ALL_LINES[cat]; if (!lines || !lines.length) return;
  return say(owner, bot, pick(lines), force);
}

// ---------- 装備中核（equipment.js + equip_api.js） ----------
// 装備の消失監視（5秒ごと）: 前回あった装備が、付け替え操作なしに消えていたら破損/喪失として本人に認識させる
const EQUIP_SLOTS = ["Mainhand", "Head", "Chest", "Legs", "Feet"];
function pollEquipBreakage(bot, r) {
  const now = Date.now();
  if (now - (r.equipPollAt || 0) < 5000) return;
  r.equipPollAt = now;
  let cur = null;
  try {
    const c = bot.getComponent("minecraft:equippable"); if (!c) return;
    cur = {};
    for (const s of EQUIP_SLOTS) { const it = c.getEquipment(EquipmentSlot[s]); cur[s] = it ? it.typeId : null; }
  } catch (err) { noteFail(bot, "equipPoll", err); return; }
  const prev = r.equipPrev;
  if (!prev) { r.equipPrev = cur; return; }
  if (r.equipChangedAt && now - r.equipChangedAt < 8000) return; // 付け替え直後は判定しない (REACH-A03-03: ガード中は equipPrev を更新せず遷移を消費しない)
  // ガード解除後の初回比較でのみ立つ切り分け: 主人が UI で外した (unequip/fromOwner) 空転移は破損とみなさない。
  // 窓 13000 = ガード 8000 + poll スロットル 5000 (解除後初回 poll が必ずこの内側に来る)。代入後は prev=cur になるため自動的に1回限り。
  const intentionalUnequip = r.equipFromOwner && r.equipChanged === "unequip" && now - r.equipChangedAt < 13000;
  r.equipPrev = cur;
  if (intentionalUnequip) return;
  if (prev.Mainhand && !cur.Mainhand) { r.weaponBrokeUntil = now + 120000; if (r.maintainGiveUpUntilBySlot) r.maintainGiveUpUntilBySlot.Mainhand = 0; if (r.maintainFailBySlot) r.maintainFailBySlot.Mainhand = 0; noteFail(bot, "equip:weapon_lost", new Error(prev.Mainhand)); }
  for (const s of ["Head", "Chest", "Legs", "Feet"]) if (prev[s] && !cur[s]) { if (!r.armorBrokeUntilBySlot) r.armorBrokeUntilBySlot = {}; r.armorBrokeUntilBySlot[s] = now + 120000; if (r.maintainGiveUpUntilBySlot) r.maintainGiveUpUntilBySlot[s] = 0; if (r.maintainFailBySlot) r.maintainFailBySlot[s] = 0; r.armorBrokeUntil = Math.max(r.armorBrokeUntil || 0, now + 120000); noteFail(bot, "equip:armor_lost", new Error(prev[s])); }
}
function equipCoreOf(bot, r) {
  if (r.equipCore) return r.equipCore;
  try {
    r.equipCore = createEquipCore(bot, {
      invOf, hpOf, dp, dps,
      onEquipEvent: (kind, fromOwner) => { r.equipChanged = kind; r.equipChangedAt = Date.now(); r.equipFromOwner = !!fromOwner; },
      onEquipResult: (res) => recordEquipExp(r, res, "equip_core"), // 6-ML U4: setEquip 成否を EQUIP として記録 (記録のみ)
      onHeal: (info) => { r.justHealedAt = Date.now();
        try { const id = typeof info?.item === "string" ? info.item : "";
          const kind = /(aidkit|bandage|medical|first_aid)/.test(id) ? null
            : /(potion|milk|honey_bottle)/.test(id) ? "drink" : (id ? "food" : null);
          r.eatglanceSrc = kind ? { kind, item: id, at: Date.now(), eatMs: info?.eatMs || 1600 } : null;
        } catch {} },
    });
    if (!r.equipRestored) { r.equipRestored = true; try { r.equipCore.restore(); } catch {} }
  } catch { r.equipCore = null; }
  return r.equipCore;
}
const WEAPON_TIER_OF = (item) => !item ? "none" : item.includes("netherite") ? "netherite" : item.includes("diamond") ? "diamond" : item.includes("golden") ? "gold" : item.includes("iron") ? "iron" : item.includes("stone") ? "stone" : item.includes("wooden") ? "wood" : "none";

// ---------- 文脈構築 ----------
function supplySelfFalling(c, r, bot) {
  try {
    const vy = bot.getVelocity().y;
    const by = bot.location.y, bdim = bot.dimension.id;
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const hardReset = r.selfFallDim !== bdim || inWater;
    let selfFallDist;
    if (hardReset) { r.selfFallPeakY = by; r.selfFallDim = bdim; r.selfFallActive = false; selfFallDist = 0; }
    else if (vy < 0) {
      if (typeof r.selfFallPeakY !== "number" || r.selfFallActive !== true) r.selfFallPeakY = (typeof r.selfFallLastY === "number" ? r.selfFallLastY : by);
      r.selfFallActive = true; r.selfFallDim = bdim;
      selfFallDist = Math.max(0, r.selfFallPeakY - by);
    } else { r.selfFallPeakY = by; r.selfFallActive = false; r.selfFallDim = bdim; selfFallDist = 0; }
    r.selfFallLastY = by;
    c.x.selfFalling = vy < 0 && selfFallDist >= 2;
  } catch {}
}

function buildContext(bot, owner) {
  const r = rt(bot);
  const dim = bot.dimension;
  const mode = dp(bot, "cb_mode", "follow");
  const homeRaw = dp(bot, "cb_home", "");
  let home = null; try { home = homeRaw ? homeOf(bot) : null; } catch {} // PERSIST 2a: 版判定・座標検証を homeOf へ一本化
  const bHp = hpOf(bot), oHp = owner ? hpOf(owner) : { cur: 0, max: 20 };
  // 基礎 R-3 (v0.4.81, cycle0417-a03): 拠点が別次元なら距離は測れない=番兵999。
  // distHome/home.dist の両方がこの homeDist を使う (片方だけ直すと読み手が分裂する)。
  // home.registered は不変 (登録の有無は次元と独立)。dim 欠落の旧保存も不一致として 999。
  const homeSameDim = !!home && home.dim === dim.id;
  let depositBlocked = false; try { depositBlocked = !!(r.depositGuard && isDepositCooling(r.depositGuard, Date.now())) || (r.depositHomeSuppressedUntil || 0) > Date.now(); } catch {} // cycle0740 deposit P2
  // cycle0900 DEPOSIT-SUPPRESS-AND-GATE: 冷却エッジ計数を goal 選択に依存しない毎tick地点 (ここ) へ移設。
  // 旧計数 (planner case の yield 側) は選択ゲートと AND が両立せず発動0回だった (cycle0832-a13 実測)。
  try { const nowE = Date.now(); const coolingE = !!(r.depositGuard && isDepositCooling(r.depositGuard, nowE)); const suppressedE = (r.depositHomeSuppressedUntil || 0) > nowE;
    const fieldsE = { get coolSeen() { return r.depositCoolSeen; }, set coolSeen(v) { r.depositCoolSeen = v; }, get coolCycles() { return r.depositCoolCycles || 0; }, set coolCycles(v) { r.depositCoolCycles = v; }, get suppressedUntil() { return r.depositHomeSuppressedUntil || 0; }, set suppressedUntil(v) { r.depositHomeSuppressedUntil = v; } };
    const edgeE = noteDepositCoolEdge(fieldsE, coolingE, suppressedE, nowE);
    if (edgeE?.action === "suppress") { try { noteFail(bot, "planner:deposit_home_suppressed", new Error("deposit_at_home suppressed after 3 cooldown cycles")); } catch {} try { if (owner) say(owner, bot, "拠点のチェストがいっぱいのようです。しばらく入庫は止めておきます", true); } catch {} }
  } catch {}
  const homeDist = homeSameDim ? dist(bot.location, home) : 999;
  const c = {
    mode,
    self: { hpPct: bHp.max ? bHp.cur / bHp.max : 1, distOwner: owner ? dist(bot.location, owner.location) : 999, distHome: homeDist, stuck: r.stuckSec >= 3, stuckSec: r.stuckSec },
    owner: { present: !!owner, hpPct: owner ? (oHp.max ? oHp.cur / oHp.max : 1) : 0, hunger: 20, sneaking: false, sprinting: false, inWater: false, onFire: false, idleSec: 0, underground: false, dimensionSame: !!owner && owner.dimension.id === dim.id, dead: !owner },
    inv: { used: 0, size: 27, full: false, nearFull: false, hasFood: false, foodCount: 0, hasValuable: false, valuableCount: 0, hasTorch: false, hasWeapon: false },
    env: { isNight: false, isDawn: false, isDusk: false, isRaining: undefined, isThundering: undefined }, // PENDING-ENV-UNKNOWN-RAINEND-01 (cyc2459): 天気2項目は未観測を undefined とし、取得成功時だけ代入する (測れた晴れ=false と区別する)
    danger: { nearestDist: 999, count: 0, creeperDist: 999, rangedDist: 999, lavaNear: false, ownerLavaNear: false, lavaBelow: false, lavaBelowDist: 999, ownerTargeted: false, visualCount: 0, visualNearestDist: 999, visualCreeperDist: 999, visualRangedDist: 999, visualOwnerTargeted: false, cueActive: false, cueCount: 0, cueNearestDist: 999, cueDistKnown: false, cueSource: null, cueAt: null, cueLoc: null, safetyCount: 0, safetyNearestDist: 999, safetyCreeperDist: 999, safetyRangedDist: 999 }, // 0-O2: visual/cue/safety は追加フィールド。raw (先頭9件) の意味は従来どおり
    drops: { count: 0, nearestDist: -1, valuableDist: -1, foodDist: -1, ownerDroppedDist: -1 },
    home: { registered: !!home, chestFull: false, chestMissing: false, dist: homeDist, dimensionSame: homeSameDim, depositBlocked }, // cycle0740 deposit P2
    flags: { warnOk: true, justDelivered: !!r.justDelivered, justDeposited: !!r.justDeposited, bond: dp(bot, "cb_bond", 30), trust: dp(bot, "cb_trust", 30) },
    x: {},
  };
  // インベントリ集計
  const cont = invOf(bot);
  if (cont) {
    c.inv.size = cont.size;
    for (let i = 0; i < cont.size; i++) {
      const it = cont.getItem(i); if (!it) continue;
      c.inv.used++;
      c.x.items = c.x.items || Object.create(null); c.x.items[it.typeId] = (c.x.items[it.typeId] || 0) + it.amount; // QA・ミッション観測用の所持カウント
      if (isFood(it.typeId)) { c.inv.hasFood = true; c.inv.foodCount += it.amount; }
      if (isValuable(it.typeId)) { c.inv.hasValuable = true; c.inv.valuableCount += it.amount; }
      if (it.typeId === "minecraft:torch") c.inv.hasTorch = true;
      if (it.typeId.includes("_log") || it.typeId.includes("_wood") || (it.typeId.endsWith("_stem") && /(crimson|warped)/.test(it.typeId))) c.x.woodCount = (c.x.woodCount || 0) + it.amount;
      if (it.typeId === "minecraft:cobblestone" || it.typeId === "minecraft:stone" || it.typeId === "minecraft:cobbled_deepslate") c.x.stoneCount = (c.x.stoneCount || 0) + it.amount;
      if (it.typeId === "minecraft:torch") c.x.torchCount = (c.x.torchCount || 0) + it.amount;
      if (isWeaponish(it.typeId)) c.inv.hasWeapon = true;
    }
    c.inv.full = c.inv.used >= c.inv.size;
    c.inv.nearFull = c.inv.used >= c.inv.size - 3;
  }
  // --- 窒息/埋没・クモの巣知覚 (BASICS-02): 頭部セル(目線1.62近似 +1.6)が窒息する固体=窒息、足元/中段/頭部セルが巣=拘束 ---
  // 意味論は出荷済み rules_emergency2 の現行解釈を正とする: suffocating/webStuck=主人、self*=リゼ自身。別名は将来統合の受け皿。
  // 窒息しないブロックは知識として除外する: 葉(バニラ仕様)・ガラス等の透明ブロック・氷/凍った氷・トラップドア等の非フルブロック。
  const isWebIdB02 = (id) => id === "minecraft:cobweb" || id === "minecraft:web";
  const isSuffocationExemptB02 = (id) => !id || id === "minecraft:air" || isWebIdB02(id)
    || id.endsWith("_leaves") || id === "minecraft:leaves" || id === "minecraft:leaves2"
    || id.includes("glass") || id.includes("trapdoor") || id === "minecraft:ice" || id === "minecraft:frosted_ice";
  const probeHazardB02 = (dim2, loc) => {
    const bx = Math.floor(loc.x), bz = Math.floor(loc.z);
    const ys = [...new Set([Math.floor(loc.y), Math.floor(loc.y + 1), Math.floor(loc.y + 1.6)])];
    const cells = new Map();
    for (const y of ys) cells.set(y, dim2.getBlock({ x: bx, y, z: bz }));
    let webStuck = false;
    for (const b of cells.values()) if (b && isWebIdB02(b.typeId)) { webStuck = true; break; }
    let inPowderSnow = false;
    for (const b of cells.values()) if (b && b.typeId === "minecraft:powder_snow") { inPowderSnow = true; break; }
    const head = cells.get(Math.floor(loc.y + 1.6));
    let suffocating = false;
    if (head && !isSuffocationExemptB02(head.typeId)) {
      let api = null; try { api = { isLiquid: head.isLiquid }; } catch {}
      if (!(api && api.isLiquid)) { const cell = classifyTypeId(head.typeId, api); suffocating = !!(cell.solid && !cell.water && !cell.lava); }
    }
    return { suffocating, webStuck, inPowderSnow };
  };
  try { const hz = probeHazardB02(dim, bot.location); c.x.selfSuffocating = hz.suffocating; c.x.selfWebStuck = hz.webStuck; } catch {}
  supplySelfFalling(c, r, bot);
  if (!owner) return { ctx: c, scan: null };
  try { const h = owner.getComponent("minecraft:hunger"); if (h) c.owner.hunger = h.currentValue; } catch {}
  try { c.owner.sneaking = !!owner.isSneaking; c.owner.sprinting = !!owner.isSprinting; c.owner.inWater = !!owner.isInWater; } catch {}
  // POLISH-ANIM-MIRROR-01 (cycle1421): 主人のスニーク開始の辺だけを記録する (記録のみ・表示はしない)。
  // 脳ループは実効1秒周期で判定窓900msを検証できないため、辺は suppressed として消費し windowVerified:false を明記する (cycle1421-a20 の線引き。成立したとは記録しない)
  try { const snk = !!c.owner.sneaking; if (r._mirrorPrevSneak === false && snk) { if (!r.mirrorState) r.mirrorState = createMirrorState(); const mres = recordMirrorEdge(r.mirrorState, "sneak", Date.now(), { isOwner: true, suppressed: true }); r.lastMirror = { edge: "sneak", at: Date.now(), fired: !!mres?.fired, windowVerified: false, recordOnly: true }; } r._mirrorPrevSneak = snk; } catch {}
  const ort = ownerRt.get(owner.id) || {};
  c.owner.idleSec = ort.lastMoveAt ? (Date.now() - ort.lastMoveAt) / 1000 : 0;
  const tod = world.getTimeOfDay();
  c.env.isNight = tod >= 13000 && tod <= 23000; c.env.isDawn = tod >= 23000 || tod < 1000; c.env.isDusk = tod >= 11000 && tod < 13000;
  try { const w = dim.getWeather?.(); if (typeof w === "string") { c.env.isRaining = w === "Rain" || w === "Thunder"; c.env.isThundering = w === "Thunder"; } } catch {} if (typeof c.env.isRaining !== "boolean") { const wc = weatherCacheFor(dim.id); if (wc) { c.env.isRaining = wc === "Rain" || wc === "Thunder"; c.env.isThundering = wc === "Thunder"; if (r.weatherSeen !== wc) { r.weatherSeen = wc; try { noteFail(bot, "weather:observed", new Error(wc)); } catch {} } } } /* S304-012 (v0.5.305): getWeather は 2.0.0 正式版に無く常に未観測だった。weatherChange イベントの記録で補う */ // PENDING-ENV-UNKNOWN-RAINEND-01: 取得失敗・未対応では触らず undefined (未観測) のままにする
  // 走査: 敵・ドロップ・他プレイヤー
  const radius = mode === "work" ? 20 : mode === "stay" ? 10 : 14;
  // v0.4.66: 見える範囲を拡大。指示・長期タスク中はドロップ品も遠くまで拾いに行く。
  // 敵の危険判定: raw (danger) は近接事実の記録として従来距離で残す。安全反応は visual/cue 由来の safety 系を読む (0-O2)。
  const busy = !!((r.mission && r.mission.status === "active") || r.longtask);
  const ENTITY_SCAN_R = 32, itemR = busy ? 32 : radius, dangerR = Math.max(radius, 16);
  const scan = { hostiles: [], items: [], animals: [], opportunities: [], nearestItem: null, valuableItem: null, foodItem: null, ownerItem: null, nearestHostile: null, nearestVisibleHostile: null, losIds: new Set() };
  const flinchCand = []; // POLISH-ANIM-FLINCH-01 (cycle1051): 予兆エンティティ候補 (落雷/点火TNT)
  let xpOrbCand = null; // POLISH-ANIM-XPGLANCE-01 (cycle0628): 既存エンティティ走査で最寄り経験値オーブを拾うだけ (新規走査なし)
  let villagerCand = null; // POLISH-ANIM-VILLAGERGREET-01 (cycle0855): 既存走査で最寄り村人 (ゾンビ村人は除く) を保持するだけ (新規走査なし)
  const curItemIds = new Set(); // POLISH-ANIM-CATCHSIGHT-01 (cycle2200): アイテム出現の辺検出用 (既存走査の id 集合)
  let deathLoc = null; try { deathLoc = JSON.parse(wdp(`cb_death:${owner.id}`, "null")); } catch {}
  let scanOk = true; // 走査が最後まで回ったか（false＝「何もいない」ではなく「分からない」）
  try {
    for (const e of dim.getEntities({ location: bot.location, maxDistance: ENTITY_SCAN_R })) {
      if (e.id === bot.id) continue;
      const d = dist(bot.location, e.location);
      const vis = entityVisible(bot, e); if (vis) { try { scan.losIds.add(e.id); } catch {} } // 0-P S5: Tier2 (目標化) 可否は走査1回につき実体1回だけ判定する
      if (e.typeId === "minecraft:item") {
        if (d > itemR) continue;
        let stack = null; try { stack = e.getComponent("minecraft:item")?.itemStack; } catch {}
        if (!stack) continue;
        curItemIds.add(e.id);
        if (r.takeBan && isTakeBanned(r.takeBan, e.id, stack.typeId, Date.now())) continue; // TR2136-01 (cycle2200): 見切り中の対象は走査・ポインタ・距離の全てから外す (選択側の単一の正)
        if (vis) { // 0-P S5: ドロップの Tier2 登録 (回収目標化) は LOS 通過分だけ。curItemIds (出現辺・表示層) は Tier1 として外に残す
        scan.items.push(e); c.drops.count++;
        scan.opportunities.push({ kind: "item", typeId: stack.typeId, pos: { x: e.location.x, y: e.location.y, z: e.location.z }, amount: stack.amount, id: e.id });
        if (c.drops.nearestDist < 0 || d < c.drops.nearestDist) { c.drops.nearestDist = d; scan.nearestItem = e; }
        if (isValuable(stack.typeId) && (c.drops.valuableDist < 0 || d < c.drops.valuableDist)) { c.drops.valuableDist = d; scan.valuableItem = e; }
        if (isFood(stack.typeId) && (c.drops.foodDist < 0 || d < c.drops.foodDist)) { c.drops.foodDist = d; scan.foodItem = e; }
        if (deathLoc && deathLoc.dim === dim.id && Date.now() - deathLoc.t < 300000 && dist(e.location, deathLoc) <= 12) {
          if (c.drops.ownerDroppedDist < 0 || d < c.drops.ownerDroppedDist) { c.drops.ownerDroppedDist = d; scan.ownerItem = e; }
        }
        }
        continue;
      }
      if (e.typeId === "minecraft:player") { if (d > dangerR || bodies.isBody(e)) continue; if (e.id !== owner.id) { c.x.othersNear = (c.x.othersNear || 0) + 1; c.x.otherDist = Math.min(c.x.otherDist ?? 999, d); } continue; }
      if (vis && (e.typeId === "minecraft:lightning_bolt" || e.typeId === "minecraft:tnt")) { flinchCand.push({ id: e.id, typeId: e.typeId, horizDist: Math.hypot(e.location.x - bot.location.x, e.location.z - bot.location.z) }); } // 0-P S7 (cyc2488 A08): 表示層も壁越しに拾わない。候補化は LOS 通過分だけ (演出の発火条件は不変)
      if (vis && e.typeId === "minecraft:xp_orb") { if (!xpOrbCand || d < xpOrbCand.d) xpOrbCand = { id: e.id, d, loc: { x: e.location.x, y: e.location.y, z: e.location.z } }; } // 0-P S7: 同上 (経験値オーブの方向も見えている分だけ)
      if (e.typeId.includes("villager")) { if (d > dangerR) continue; if (vis) { c.x.nearVillage = true; c.x.villagerDist = Math.min(c.x.villagerDist ?? 999, d); if (!e.typeId.includes("zombie") && (!villagerCand || d < villagerCand.d)) villagerCand = { id: e.id, d, loc: { x: e.location.x, y: e.location.y, z: e.location.z } }; } continue; } // 0-P S5: 村の存在・村人候補も LOS 通過分だけ登録する
      if (["minecraft:sheep", "minecraft:cow", "minecraft:pig", "minecraft:chicken"].includes(e.typeId)) { if (!vis) { try { if (d <= 16 && entityVisible(bot, e, { noFov: true })) (scan.animalsLos || (scan.animalsLos = [])).push(e); } catch {} } /* S304-004 (v0.5.312): 正面視野の外でも視線の通る近くの家畜を別枠で持つ (309 の振り向きは scan.animals=視野内しか見ておらず届かなかった) */ if (vis) { scan.animals.push(e); scan.opportunities.push({ kind: "entity", typeId: e.typeId, pos: { x: e.location.x, y: e.location.y, z: e.location.z }, id: e.id }); } continue; } // 0-P S5: 家畜の目標化は LOS 通過分だけ
      const isHostile = GVC_HOSTILE_SET.has(e.typeId) || (() => { try { return e.getComponent("minecraft:type_family")?.hasTypeFamily("monster"); } catch { return false; } })();
      if (isHostile) {
        if (d > dangerR) continue; // v0.4.66: 危険判定は従来距離
        scan.hostiles.push(e); c.danger.count++;
        if (d < c.danger.nearestDist) { c.danger.nearestDist = d; scan.nearestHostile = e; }
        if (vis && (!scan.nearestVisibleHostile || d < dist(bot.location, scan.nearestVisibleHostile.location))) scan.nearestVisibleHostile = e; // 0-P S5: Tier2 の最寄り敵 (目標化・攻撃はこちらを使う)。raw danger は近接事実の記録として無条件に残し、安全反応は safety 系を読む (0-O2)
        if (vis) noteVisualHostile(c.danger, { vis: true, dist: d, typeId: e.typeId, isRanged: RANGED_IDS.has(e.typeId) }); // 0-O2: visual は vis (LOS+FOV) 通過分だけ。raw と同一走査・同一 d を使う
        if (e.typeId === "minecraft:creeper") c.danger.creeperDist = Math.min(c.danger.creeperDist, d);
        if (RANGED_IDS.has(e.typeId)) c.danger.rangedDist = Math.min(c.danger.rangedDist, d);
        // 0-P S5: ボスの現在HPは見えていない対象の内部状態であり、LOS 通過時だけ hpOf を実行し bossHpPct を供給する。見えていない場合は bossNear/bossKind (存在と種別の Tier1) だけを立て、bossHpPct は立てない (読み手は ?? 既定・isNum ガードで不明として扱う)。帰結として LOS 外の非 BOSS_IDS 大型個体 (max>=300) では bossNear が立たなくなるが、これは内部状態を読まない原則の意図した挙動変更である
        if (vis) { const hh = hpOf(e); if (BOSS_IDS.has(e.typeId) || hh.max >= 300) { c.x.bossNear = true; c.x.bossHpPct = hh.max ? hh.cur / hh.max : 1; c.x.bossKind = e.typeId === "minecraft:warden" ? "warden" : e.typeId === "minecraft:wither" ? "wither" : e.typeId === "minecraft:ender_dragon" ? "dragon" : e.typeId === "minecraft:elder_guardian" ? "elder_guardian" : "large"; if (e.typeId.includes("gv") || e.typeId.startsWith("gun:")) c.x.gvcBoss = true; } }
        else if (BOSS_IDS.has(e.typeId)) { c.x.bossNear = true; c.x.bossKind = e.typeId === "minecraft:warden" ? "warden" : e.typeId === "minecraft:wither" ? "wither" : e.typeId === "minecraft:ender_dragon" ? "dragon" : e.typeId === "minecraft:elder_guardian" ? "elder_guardian" : "large"; if (e.typeId.includes("gv") || e.typeId.startsWith("gun:")) c.x.gvcBoss = true; }
      }
      // HUNT-SCAN-BUCKET-01 (cyc2385): 非敵対の entity 供給源 (ウサギ/鱈/鮭/イカ/馬/ムーシュルーム等) の受け皿。
      // 家畜4種は上の分岐で処理済み。供給源集合に無い実体は保持しない (走査コストと機会提示の膨張防止)。
      if (!isHostile && entitySourceIdSet().has(e.typeId)) { if (!vis) { try { if (d <= 16 && entityVisible(bot, e, { noFov: true })) (scan.animalsLos || (scan.animalsLos = [])).push(e); } catch {} } if (vis) { scan.animals.push(e); scan.opportunities.push({ kind: "entity", typeId: e.typeId, pos: { x: e.location.x, y: e.location.y, z: e.location.z }, id: e.id }); } continue; } // 0-P S5: 供給源の目標化も LOS 通過分だけ
    }
  } catch (err) { scanOk = false; noteFail(bot, "entityScan", err); }
  // POLISH-ANIM-CATCHSIGHT-01 (cycle2200): 既存走査の id 差分でアイテム出現の辺を作る (表示層のみ・実機確認待ち)。
  // 初回走査は初期化のみ、scanOk=false の回は前回集合を前進させない (既存アイテム全件の出現誤認を防ぐ)。
  try {
    if (scanOk && owner) {
      const prev = r.catchsightPrevItemIds;
      if (prev) {
        for (const e of scan.items) {
          if (prev.has(e.id)) continue;
          const loc = { x: e.location.x, y: e.location.y, z: e.location.z };
          if (isOwnerTossCandidate(bot, owner, r, loc)) (r.catchsightPending ||= []).push({ id: e.id, loc, at: Date.now() });
        }
        if (Array.isArray(r.catchsightPending) && r.catchsightPending.length > 16) r.catchsightPending.splice(0, r.catchsightPending.length - 16);
      }
      r.catchsightPrevItemIds = curItemIds;
    }
  } catch {}
  try { if (!r.xpglanceState) r.xpglanceState = createXpGlanceState(); const resX = noteXpGlance(r.xpglanceState, { orbId: xpOrbCand ? xpOrbCand.id : "", orbPos: xpOrbCand ? xpOrbCand.loc : null, selfPos: bot.location, sameDimension: true, suppressed: ((r.lastCtx?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true }, Date.now()); if (resX === "fired") r.lastXpGlance = { at: Date.now(), orbId: xpOrbCand?.id || null }; } catch {} // POLISH-ANIM-XPGLANCE-01 (cycle0628): feeder は既存走査のオーブ候補のみ (表示層のみ・実機確認待ち)
  noteFlinch(bot, r, flinchCand); // POLISH-ANIM-FLINCH-01 (cycle1051): 出現の辺でのみ発火 (表示層のみ)
  noteSkyglance(r, c.env.isRaining, (r.lastCtx?.danger?.safetyCount ?? 0) > 0); // POLISH-ANIM-SKYGLANCE-01 (cycle1133)
  noteHorizonGlance(bot, r, c); // POLISH-ANIM-HORIZONGLANCE-01 (cycle0320)
  noteFullMoonGaze(bot, r, c); // POLISH-ANIM-FULLMOONGAZE-01 (v0.5.80): feeder 接続 (表示層のみ・実機確認待ち)
  noteNightwatchTick(bot, r, c); // POLISH-ANIM-NIGHTWATCH-01 (cycle0340)
  noteDryoff(r, c); // POLISH-ANIM-DRYOFF-01 (cycle1322)
  noteRainshelter(bot, dim, r, c); // POLISH-ANIM-RAINSHELTER-01 (cycle2231)
  noteLookback(r, c); // POLISH-ANIM-LOOKBACK-01 (cycle1153)
  noteThreshold(bot, dim, r, c); // POLISH-ANIM-THRESHOLD-01 (cycle1503)
  noteEdgepeek(bot, dim, r, c); // POLISH-ANIM-EDGEPEEK-01 (cycle1518)
  noteIcebalanceTick(bot, dim, r, c); // POLISH-ANIM-ICEBALANCE-01 (cycle1543)
  noteSnowtreadTick(bot, dim, r, c); // POLISH-ANIM-SNOWTREAD-01 (cycle2333)
  noteStepupTick(bot, dim, r, c); // POLISH-ANIM-STEPUP-01 (cycle1603)
  notePortalsteadyTick(bot, dim, r, c); // POLISH-ANIM-PORTALSTEADY-01 (cycle1640)
  noteSurfacebreathTick(bot, r, c); // POLISH-ANIM-SURFACEBREATH-01 (cycle1703)
  noteBubblebreathTick(bot, r, c); // POLISH-FX-BUBBLEBREATH-01 (cycle1909)
  noteToolCheckTick(bot, r, c); // POLISH-ANIM-TOOLCHECK-01 (cycle1807)
  noteWarmhandsTick(bot, r, c); // POLISH-ANIM-WARMHANDS-01 (cycle0740)
  try { r.villagerCand = villagerCand; r.villagerScanOk = scanOk; } catch {}
  noteVillagergreetTick(bot, r, c); // POLISH-ANIM-VILLAGERGREET-01 (cycle0855)
  noteOrespotTick(bot, r, c); // POLISH-ANIM-ORESPOT-01 (cycle0832)
  noteHomesightTick(bot, r, c); // POLISH-ANIM-HOMESIGHT-01 (cycle0900)
  noteIdleTick(bot, r, c); // POLISH-ANIM-IDLE-01 (cycle2020)
  noteWakestretchTick(bot, r, c); // POLISH-ANIM-WAKESTRETCH-01 (cycle0005)
  noteLoadPostureTick(bot, r, c); // POLISH-ANIM-LOADPOSTURE-01 (cycle1832)
  // 溶岩・暗さ・地下
  try {
    const bl = dim.getBlock({ x: Math.floor(bot.location.x), y: Math.floor(bot.location.y) - 1, z: Math.floor(bot.location.z) });
    c.danger.lavaNear = !!bl && bl.typeId.includes("lava");
    // cycle0721 LAVA-01/02: 検知の分離。主人向け警告は主人の足元で、落下先は下方走査で判定する (lavaNear は Bot 自身専用のまま)
    try {
      const ox = Math.floor(owner.location.x), oy = Math.floor(owner.location.y) - 1, oz = Math.floor(owner.location.z);
      const oc = [[ox, oz], [ox + 1, oz], [ox - 1, oz], [ox, oz + 1], [ox, oz - 1]].map(([x, z]) => { try { return dim.getBlock({ x, y: oy, z })?.typeId; } catch { return undefined; } });
      c.danger.ownerLavaNear = ownerLavaNearFromIds(oc);
    } catch {}
    try {
      const bx = Math.floor(bot.location.x), by = Math.floor(bot.location.y), bz = Math.floor(bot.location.z);
      const col = [];
      for (let d = 2; d < 2 + LAVA_BELOW_SCAN; d++) { try { col.push(dim.getBlock({ x: bx, y: by - d, z: bz })?.typeId); } catch { col.push(undefined); } }
      const bd = lavaBelowFromIds(col);
      c.danger.lavaBelow = bd !== null; c.danger.lavaBelowDist = bd === null ? 999 : bd;
    } catch {}
    const above = dim.getTopmostBlock({ x: Math.floor(owner.location.x), z: Math.floor(owner.location.z) });
    c.owner.underground = !!above && above.location.y > owner.location.y + 3;
  } catch {}
  // c.x 拡張
  c.x.dimension = dim.id === "minecraft:nether" ? "nether" : dim.id === "minecraft:the_end" ? "end" : "overworld";
  c.x.dragonFight = c.x.dimension === "end" && !!c.x.bossNear;
  c.x.sessionMin = (Date.now() - r.sessionStart) / 60000;
  const st = stats(bot);
  c.x.pickupTotal = st.pickup || 0; c.x.deliverTotal = st.deliver || 0; c.x.depositTotal = st.deposit || 0;
  c.x.milestone = [10, 50, 100, 250, 500, 1000].includes(c.x.pickupTotal) && r.lastMilestone !== c.x.pickupTotal;
  c.x.ownerLevel = owner.level || 0;
  // POLISH-ANIM-LEVELUPNOD-01 feeder (cyc2122): ownerLevel 設定直後の1箇所のみ。新規走査なし、表示層のみ・実機確認待ち。
  // 設定より前に置くと undefined を読み続け永遠に発火しないため、この置き順を維持すること (wiring test が固定)。
  try { if (!r.levelupnodState) r.levelupnodState = createLevelupNodState(); const dimNow = c.x.dimension; const dimChanged = r.levelupnodPrevDim != null && r.levelupnodPrevDim !== dimNow; r.levelupnodPrevDim = dimNow; const nowL = Date.now(); let overlayL = false; try { overlayL = isNodActive(r.nodAnimAt, nowL) || isFlinchActive(r.flinchAnimAt, nowL) || isSettleActive(r.settleAnimAt, nowL) || isDeliverBowActive(r.deliverBowAt, nowL); } catch {} const supL = ((r.lastCtx?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || !!bot.isInWater || !!r.work || !c.owner.dimensionSame; const resL = noteOwnerLevel(r.levelupnodState, { level: c.x.ownerLevel, nowMs: nowL, dimensionChanged: dimChanged, suppressed: supL, overlayActive: overlayL }); if (resL?.fired) { r.levelupnodAnimAt = nowL; r.lastLevelupNod = { atMs: nowL, fromLevel: resL.fromLevel, toLevel: resL.toLevel, delta: (resL.toLevel ?? 0) - (resL.fromLevel ?? 0) }; } } catch {}
  try { c.x.daysTogether = Math.max(0, world.getDay() - (dp(bot, "cb_firstday", world.getDay()))); } catch {}
  c.x.firstToday = r.greetedDay !== world.getDay();
  c.x.ownerBreaking = !!ort.breakAt && Date.now() - ort.breakAt < 3000;
  c.x.ownerPlacing = !!ort.placeAt && Date.now() - ort.placeAt < 3000;
  c.x.ownerY = owner.location.y; c.x.deepLevel = owner.location.y < 0;
  // --- 自己ハザード知覚 (hazard ルール帯の設計前提。取れない項目は未設定のまま＝ルールは沈黙する) ---
  try { c.x.selfInLava = !!bot.isInLava; } catch {}
  try { c.x.selfInWater = !!bot.isInWater; } catch {}
  try { c.x.selfOnFire = !!bot.isOnFire; } catch {}
  try { c.x.fireResActive = !!bot.getEffect?.("fire_resistance"); } catch {}
  try { c.x.selfPoisoned = !!bot.getEffect?.("poison"); } catch {}
  try { c.x.selfWithered = !!bot.getEffect?.("wither"); } catch {}
  // --- 主人ハザード知覚 (ENV-05): 浮遊は落下の予告。残り秒も渡し、終了間際の先回りを可能にする ---
  try { const lev = owner.getEffect?.("levitation"); c.x.ownerLevitating = !!lev; if (lev) c.x.ownerLevitationSec = Math.max(0, Math.round((lev.duration ?? 0) / 20)); } catch {}
  // --- 虚空知覚 (ENV-01): エンドで主人の足元・周囲2ブロックの柱が16ブロック下まで空なら奈落縁とみなす ---
  try {
    if (c.x.dimension === "end" && owner && c.owner.dimensionSame) {
      const ox = Math.floor(owner.location.x), oy = Math.floor(owner.location.y), oz = Math.floor(owner.location.z);
      const cols = [[ox, oz], [ox + 2, oz], [ox - 2, oz], [ox, oz + 2], [ox, oz - 2]];
      let risk = false;
      for (const [cx, cz] of cols) {
        let solid = false;
        for (let dy = 1; dy <= 16; dy++) { const b = dim.getBlock({ x: cx, y: oy - dy, z: cz }); if (b && b.typeId !== "minecraft:air") { solid = true; break; } }
        if (!solid) { risk = true; break; }
      }
      c.x.voidRisk = risk;
    }
  } catch {}
  c.x.hasMilk = !!c.x.items?.["minecraft:milk_bucket"];
  c.x.hasFireResPotion = false; // ポーション種別は所持品から判別できないため安全側 (飲用ルールは発火しない)。ENV-02 (cycle0340): この act は dormant で、足場脱出は飲用連鎖を前提にしない
  // --- ENV-02 知覚供給 (cycle0340): 材料選定は毎tick (items 集計の参照のみで安い)、岸走査は溶岩浸漬時のみ・1秒キャッシュ ---
  try {
    const eb = pickEscapeBlock(c.x.items);
    c.x.escapeBlockId = eb.id; c.x.escapeBlockCount = eb.count; c.x.hasBlocks = eb.total > 0;
    c.x.hasWaterBucket = !!c.x.items?.["minecraft:water_bucket"];
    if (c.x.selfInLava) {
      const nowE = Date.now();
      if (!r.shoreCache || nowE - r.shoreCache.at > 1000) {
        const probe = (x, y, z) => { try { const b = dim.getBlock({ x, y, z }); return b ? b.typeId : null; } catch { return null; } };
        const sc = scanShore(probe, bot.location);
        let sink = 0; try { for (let dy = 1; dy <= 3; dy++) { const b = dim.getBlock({ x: Math.floor(bot.location.x), y: Math.floor(bot.location.y) + dy, z: Math.floor(bot.location.z) }); if (b && (b.typeId === "minecraft:lava" || b.typeId === "minecraft:flowing_lava")) sink = dy; else break; } } catch {}
        r.shoreCache = { at: nowE, dist: sc.dist, dirX: sc.dirX, dirZ: sc.dirZ, need: shoreNeedFor(sc.dist, sink) };
      }
      c.x.shoreDist = r.shoreCache.dist; c.x.shoreDir = r.shoreCache.dist < 999 ? { x: r.shoreCache.dirX, z: r.shoreCache.dirZ } : null; c.x.shoreNeed = r.shoreCache.need;
    } else { c.x.shoreDist = 999; c.x.shoreDir = null; c.x.shoreNeed = 999; }
  } catch {}
  noteLavaStuck(bot, owner, r, c); // ENV-02 出口 (cycle0340): 30秒無進捗で hopeless を1回だけ申告
  try {
    const feet = dim.getBlock({ x: Math.floor(bot.location.x), y: Math.floor(bot.location.y), z: Math.floor(bot.location.z) });
    if (feet && feet.typeId === "minecraft:powder_snow") c.x.selfFreezing = true;
  } catch {}
  // --- 主人の窒息/クモの巣知覚 (BASICS-02): 必ず owner.dimension で引く(次元取り違え防止)。例外時は未設定=UNKNOWN ---
  try { const hz = probeHazardB02(owner.dimension, owner.location); c.x.suffocating = hz.suffocating; c.x.ownerSuffocating = c.x.suffocating; c.x.webStuck = hz.webStuck; c.x.ownerWebStuck = c.x.webStuck; c.x.freezing = hz.inPowderSnow; } catch {}
  // --- 主人のソウルサンド鈍足知覚 (BASICS-02-Rest Step A): 足元/支持セルが minecraft:soul_sand のときだけ true。ソウルソイルは鈍足を起こさないので含めない。例外時は未設定=UNKNOWN ---
  try { const ol = owner.location; const fy = Math.floor(ol.y); const bx2 = Math.floor(ol.x), bz2 = Math.floor(ol.z); const bFeet = owner.dimension.getBlock({ x: bx2, y: fy, z: bz2 }); const bSupport = owner.dimension.getBlock({ x: bx2, y: fy - 1, z: bz2 }); c.x.soulSandSlow = !!((bFeet && bFeet.typeId === "minecraft:soul_sand") || (bSupport && bSupport.typeId === "minecraft:soul_sand")); } catch {}
  // --- v0.2: P0/P1 知覚（監査対応） ---
  c.x.deliverFailed = !!r.deliverFail;
  c.x.selfPos = { x: bot.location.x, y: bot.location.y, z: bot.location.z };
  const dimShort = dim.id === "minecraft:nether" ? "n" : dim.id === "minecraft:the_end" ? "e" : "o";
  c.x.currentChunk = `${dimShort}:${Math.floor(bot.location.x / 16)},${Math.floor(bot.location.z / 16)}`;
  try { c.owner.onFire = !!owner.isOnFire; } catch {}
  try { c.x.ownerInBed = !!owner.isSleeping; } catch {}
  noteSleepwatchTick(bot, r, c); // POLISH-ANIM-SLEEPWATCH-01 (cycle0910): ownerInBed はこの行で初めて立つため、feeder は知覚tick列 (上記) でなく必ずここ (設定直後) で呼ぶ。前に置くと毎回 undefined で永遠に発火しない (cycle0910-a04 実測)
  noteWakegreetTick(bot, r, c); // POLISH-ANIM-WAKEGREET-01 (cyc1939): 起床の辺も ownerInBed 設定直後でしか正しく観測できないため同位置で呼ぶ
  try { const oc0 = invOf(owner); if (oc0) c.x.ownerInvFull = oc0.emptySlotsCount === 0; } catch {}
  if (scan && scan.nearestHostile) { try { c.danger.ownerTargeted = dist(scan.nearestHostile.location, owner.location) < dist(scan.nearestHostile.location, bot.location); } catch {} }
  if (scan && scan.nearestVisibleHostile) { try { c.danger.visualOwnerTargeted = dist(scan.nearestVisibleHostile.location, owner.location) < dist(scan.nearestVisibleHostile.location, bot.location); } catch {} } // 0-O2: visual 版は視認済みの最寄り敵だけで判定する
  // バイオーム正規化（getBiome の長いID → ルール語彙）
  try {
    const bt = dim.getBiome(bot.location); const bid = (bt?.id || bt?.name || "").toLowerCase(); r.biomeInferred = false; r.biomeId = bid; r.biomeIdAt = Date.now();
    c.x.biome = bid.includes("desert") ? "desert" : /snow|ice|frozen/.test(bid) ? "snow" : bid.includes("jungle") ? "jungle" : /ocean|sea|beach|river/.test(bid) ? "ocean" : /cave|dripstone|lush|deep_dark/.test(bid) ? "cave" : /mountain|peak|meadow|grove|slopes/.test(bid) ? "mountain" : bid.includes("swamp") ? "swamp" : bid.includes("savanna") ? "savanna" : bid.includes("taiga") ? "taiga" : bid.includes("forest") ? "forest" : bid.includes("mushroom") ? "mushroom" : "plains";
  } catch { c.x.biome = c.owner.underground ? "cave" : "plains"; r.biomeInferred = true; }
  // 世界記憶
  const wm = wmemOf(bot);
  if (wm) {
    if (r.lastChunkKey !== c.x.currentChunk) { r.lastChunkKey = c.x.currentChunk; try { wm.recordVisit(bot.location, dim.id); } catch {} }
    try { c.x.knownDanger = wm.dangerNear(bot.location, dim.id, 8).length > 0; c.x.familiarHere = wm.familiarityAt(bot.location, dim.id) || 0; } catch {}
try { if (!observationNearby(bot, r.storageObservation?.anchor, 4) || Date.now() - r.storageObservation.at >= 10000) { r.storageObservation = { at: Date.now(), anchor: observationAnchor(bot), chest: wm.nearestContainer(bot.location, dim.id, { excludeFull: true }) }; } if (r.storageObservation.chest) c.x.knownChestDist = dist(bot.location, r.storageObservation.chest); } catch {}
  }
  // 知覚ライト: 半径3・5高さのブロック走査（4秒に1回、結果はキャッシュ）
  if (Date.now() - r.percAt > 4000 || !r.perc || !observationNearby(bot, r.percAnchor, 2)) {
    r.percAt = Date.now(); r.percAnchor = observationAnchor(bot); r.percTargets = {};
    const pcOpps = [];
    const pc = { tree: -1, ore: -1, crop: -1, cropYoung: -1, stone: -1, oreValuable: false, nearCraft: false, nearFurnace: false, nearHeat: false, nearMachine: false, nearBed: false, darkness: false, shrieker: false, failedCells: 0, totalCells: 245 };
    const selD = { tree: -1, ore: -1, stone: -1, crop: -1 }; // forbids G6-c (cycle0628): 候補選出専用の距離 (統計 pc.* と分ける。禁止候補が距離だけ更新して非禁止候補を塞ぐ事故を防ぐ)
    const forbT = (tid) => { try { return isForbiddenWorkTarget(r.sessionForbids, tid, dropOfWorkTarget); } catch { return false; } };
    const wbanned = (loc, tid) => { try { return isWorkBanned(r.workBan, loc, tid, Date.now()); } catch { return false; } }; // cycle0832 F5: work層 ban 中セルは選出から外す (統計 pc.* は維持し次点が載る形)
// 0-P X-ray防止 (知覚ライト): 生走査で読んだセルは、露出+視線のゲート (observability.canObserve) を
    // 通った分だけを percTargets / world_memory / ctx 統計へ出す。不通過分は座標だけでなく距離・有無・
    // 件数統計にも入れない (間接漏洩の防止)。provider は本走査で読んだセルをキャッシュし、露出・視線
    // 判定の追加読みも同じキャッシュ経由にすることで getBlock の総読み回数を増やさない。
    const percCache = new Map();
    const percTypeAt = (x, y, z) => { const k = `${x},${y},${z}`; if (percCache.has(k)) return percCache.get(k); let t = null; try { const bb = dim.getBlock({ x, y, z }); t = bb ? bb.typeId : null; } catch { t = null; } percCache.set(k, t); return t; };
    const percEye = { x: bot.location.x, y: bot.location.y + 1.6, z: bot.location.z };
    const bx = Math.floor(bot.location.x), by = Math.floor(bot.location.y), bz = Math.floor(bot.location.z);
    for (let dx = -3; dx <= 3; dx++) for (let dy = -2; dy <= 2; dy++) for (let dz = -3; dz <= 3; dz++) {
      let b = null; try { b = dim.getBlock({ x: bx + dx, y: by + dy, z: bz + dz }); } catch {}
      if (!b) { pc.failedCells++; percCache.set(`${bx + dx},${by + dy},${bz + dz}`, null); continue; } const tid = b.typeId; const dd = Math.hypot(dx, dy, dz); percCache.set(`${bx + dx},${by + dy},${bz + dz}`, tid);
      // 0-P: このセルのゲート評価は遅延・1回だけ (複数分岐が同じセルを見ても DDA を繰り返さない)。例外時は見えなかった側 (false) へ倒す
      let seenCache = null; const seen = () => { if (seenCache === null) { try { seenCache = canObserve(percTypeAt, percEye, { x: b.location.x, y: b.location.y, z: b.location.z }, { maxDist: 8, yawDeg: (() => { try { const ry = bot.getRotation?.()?.y; return Number.isFinite(ry) ? ry : undefined; } catch { return undefined; } })() }) /* FOV第2単位 (cyc2492): 知覚ライトへ現在の顔の向きを供給し正面視野を必須化 (向き不明時は従来互換) */; } catch { seenCache = false; } } return seenCache; };
      if ((tid.includes("_log") || tid.includes("_wood") || (tid.endsWith("_stem") && /(crimson|warped)/.test(tid))) && seen()) { if (pc.tree < 0 || dd < pc.tree) pc.tree = dd; if (!forbT(tid) && !wbanned(b.location, tid) && (selD.tree < 0 || dd < selD.tree)) { selD.tree = dd; r.percTargets.tree = { x: b.location.x, y: b.location.y, z: b.location.z, typeId: tid }; } try { noteSurveyObservation(dim.id, b.location, tid); } catch {} }
      else if ((tid.includes("_ore") || tid === "minecraft:ancient_debris") && seen()) { if (VALUABLE_ORES.has(tid)) pc.oreValuable = true; if (pc.ore < 0 || dd < pc.ore) pc.ore = dd; if (!forbT(tid) && !wbanned(b.location, tid) && (selD.ore < 0 || dd < selD.ore)) { selD.ore = dd; r.percTargets.ore = { x: b.location.x, y: b.location.y, z: b.location.z, typeId: tid }; } try { noteSurveyObservation(dim.id, b.location, tid); } catch {} }
      else if (NATURAL_STONE.has(tid) && seen()) { if (pc.stone < 0 || dd < pc.stone) pc.stone = dd; if (!forbT(tid) && !wbanned(b.location, tid) && (selD.stone < 0 || dd < selD.stone)) { selD.stone = dd; r.percTargets.stone = { x: b.location.x, y: b.location.y, z: b.location.z, typeId: tid }; } }
      else if (Object.prototype.hasOwnProperty.call(CROP_MATURITY_MAX, tid) && seen()) {
        let g = null; try { g = b.permutation?.getState("growth") ?? b.permutation?.getState("age"); } catch {}
        if (isCropMature(tid, g)) { if (pc.crop < 0 || dd < pc.crop) pc.crop = dd; if (!forbT(tid) && !wbanned(b.location, tid) && (selD.crop < 0 || dd < selD.crop)) { selD.crop = dd; r.percTargets.crop = { x: b.location.x, y: b.location.y, z: b.location.z, typeId: tid }; } }
        else if (pc.cropYoung < 0 || dd < pc.cropYoung) pc.cropYoung = dd; // cycle0832 F2: 未成熟株 (growth読取不能も存在は確定としてこちらへ) を成熟と分けて数える
      }
      if ((/flower/.test(tid) || tid === "minecraft:snow_layer" || tid === "minecraft:short_grass" || tid === "minecraft:tall_grass" || tid === "minecraft:fern" || tid === "minecraft:sugar_cane") && seen()) pcOpps.push({ kind: "block", typeId: tid, pos: { x: b.location.x, y: b.location.y, z: b.location.z } }); // 基礎 N2 (v0.4.65): サトウキビも side 採取の機会に載せる (side_tasks の現行IDと対)
      if (tid === "minecraft:crafting_table" && seen()) { pc.nearCraft = true; try { if (wm?.recordWorkstation) wm.recordWorkstation(b.location, dim.id, tid, { source: "direct_scan", confidence: 0.9 }); } catch {} } // 0-P: 登録はゲート通過後のみ (通過前登録が台帳へ伝播する経路を断つ)
      if ((tid === "minecraft:campfire" || tid === "minecraft:soul_campfire" || tid === "minecraft:lit_furnace" || tid === "minecraft:lit_blast_furnace" || tid === "minecraft:lit_smoker") && seen()) pc.nearHeat = true; // cycle0740 WARMHANDS feeder: 点火中熱源のみ (分類1分岐・新規走査なし)
      if (isSmeltStationId(tid) && seen()) { pc.nearFurnace = true; try { if (wm?.recordWorkstation) wm.recordWorkstation(b.location, dim.id, tid, { source: "direct_scan", confidence: 0.9 }); } catch {} }
      if (tid.startsWith("orbital_foundry:") && seen()) pc.nearMachine = true;
      if ((tid.endsWith(":bed") || tid.endsWith("_bed")) && seen()) { pc.nearBed = true; try { if (wm?.recordBed) wm.recordBed(b.location, dim.id, { source: "direct_scan", confidence: 0.9 }); } catch {} }
      if (isContainerBlock(tid) && seen()) { try { if (wm?.recordContainer) wm.recordContainer(b.location, dim.id, { kind: tid, source: "direct_scan", confidence: 0.9 }); } catch {} } // 0-P: 保存値の意味 (ds) は不変。登録はゲート通過後のみ
      if (tid === "minecraft:sculk_shrieker" && seen()) pc.shrieker = true;
    }
    r.perc = pc;
    r.percFresh = true;
    r.percOpps = pcOpps;
  }
  if (r.perc) {
    c.x.nearestTreeDist = r.perc.tree; c.x.nearestOreDist = r.perc.ore; c.x.cropReadyDist = r.perc.crop; c.x.nearestStoneDist = r.perc.stone; c.x.oreValuable = !!r.perc.oreValuable;
    c.x.nearCraft = r.perc.nearCraft; c.x.nearFurnace = r.perc.nearFurnace; c.x.nearHeat = !!r.perc.nearHeat; c.x.nearMachine = r.perc.nearMachine; c.x.nearCrop = r.perc.crop >= 0 || (r.perc.cropYoung ?? -1) >= 0; c.x.cropMature = r.perc.crop >= 0; c.x.cropYoungDist = r.perc.cropYoung ?? -1; // cycle0832 F2: nearCrop と cropMature の同値供給を分離 (未成熟畑ルール群の到達不能を解消) c.x.shriekerNear = !!r.perc.shrieker; c.x.nearBed = !!r.perc.nearBed;
    const dark = (c.owner.underground || c.env.isNight) && !r.perc.nearFurnace;
    c.x.lightLevel = c.owner.underground ? 5 : c.env.isNight ? 7 : 13;
    c.x.darkness = dark && c.x.lightLevel <= 7;
    // cycle2117 torchfix: 設置可能性を三状態で供給 (読めない tick は未設定=UNKNOWN のまま)
    try {
      const fx = Math.floor(bot.location.x), fy = Math.floor(bot.location.y), fz = Math.floor(bot.location.z);
      const feetB = bot.dimension.getBlock({ x: fx, y: fy, z: fz });
      const belowB = bot.dimension.getBlock({ x: fx, y: fy - 1, z: fz });
      if (feetB && belowB) c.x.torchPlaceable = feetB.typeId === "minecraft:air" && belowB.typeId !== "minecraft:air" && !belowB.isLiquid;
    } catch {}
    try { if (r.torchDone && Date.now() - r.torchDone.at < 10 * 60 * 1000 && r.torchDone.dim === bot.dimension.id) { c.x.torchDoneAt = r.torchDone.at; c.x.torchDoneCell = r.torchDone.cell; } } catch {}
    try { if (r.torchGuard && isTorchCooling(r.torchGuard, Date.now())) c.x.torchCooldownUntil = r.torchGuard.cooldownUntil; } catch {} // TORCH-RETRY (cyc2500): 冷却中だけ射影し planner torchViable が落とす
  }
  try { c.x.ownerFlying = !!owner.isFlying; c.x.ownerRiding = !!owner.getComponent("minecraft:riding"); } catch {}
  noteMountglanceTick(bot, r, c); // POLISH-ANIM-MOUNTGLANCE-01 (cycle0936): ownerRiding はこの行で初めて立つため、feeder は必ずここ (設定直後) で呼ぶ。前に置くと毎回 undefined で永遠に発火しない (SLEEPWATCH と同型の教訓)
  c.x.fastMove = c.owner.sprinting || c.x.ownerFlying;
  // --- 主人の落下知覚 (BASICS-02-Rest Step B): ownerRt に空中区間の最高点 fallPeakY と次元 fallDim を保持し、落下距離を供給する。次元は owner.dimension.id (生id) で持つ (c.x.dimension はリゼ自身の変換済み値で別物)。例外時は両フィールドとも未設定=UNKNOWN で状態も進めない ---
  try {
    const vy = owner.getVelocity().y;
    const oy = owner.location.y, odim = owner.dimension.id;
    // 基礎 B-F-07 (v0.4.65): 落下区間は vy<0 の連続区間だけ。区間開始時の高さ (前tickの y) を
    // fallPeakY とし、vy>=0 になったら区間終了としてピークを現在高さへ畳む。旧規則は着地後も
    // fallPeakY > oy の間リセットされず、歩行下山でも落下距離が累積して落下系ルールが誤発火した。
    const hardReset = ort.fallDim !== odim || !!c.x.ownerLevitating || !!c.x.ownerFlying || !!c.owner.inWater;
    let fallDist;
    if (hardReset) { ort.fallPeakY = oy; ort.fallDim = odim; fallDist = 0; }
    else if (vy < 0) {
      if (typeof ort.fallPeakY !== "number" || ort.fallActive !== true) ort.fallPeakY = (typeof ort.fallLastY === "number" ? ort.fallLastY : oy);
      ort.fallActive = true; ort.fallDim = odim;
      fallDist = Math.max(0, ort.fallPeakY - oy);
    } else { ort.fallPeakY = oy; ort.fallActive = false; ort.fallDim = odim; fallDist = 0; }
    ort.fallLastY = oy;
    ownerRt.set(owner.id, ort);
    c.x.ownerFallDist = fallDist;
    c.x.falling = vy < 0 && fallDist >= 2;
    // POLISH-ANIM-OWNERFALLTRACK-01 feeder (cycle0033): reuse existing owner-fall perception, no new scan (display only)
    try {
      if (!r.ownerfalltrackState) r.ownerfalltrackState = createOwnerfalltrackState();
      const gr2 = gazeRotation(bot.location, owner.location); let cur2 = null; try { cur2 = bot.getRotation(); } catch {}
      const sample = { ownerFalling: !!c.x.falling, fallDist, relYawDeg: (gr2 && cur2) ? ((gr2.y - cur2.y + 540) % 360) - 180 : undefined, relPitchDeg: (gr2 && cur2) ? gr2.x - cur2.x : undefined, inCombat: !!((r.lastCtx?.danger?.safetyCount ?? 0) > 0), selfFalling: r.selfFalling === true, working: !!r.work, inWater: !!c?.owner?.inWater };
      const res2 = noteOwnerfalltrack(r.ownerfalltrackState, sample, Date.now());
      r.ownerfalltrackSample = sample;
      if (res2 && res2.fired) r.lastOwnerFallTrack = { at: Date.now(), episode: r.ownerfalltrackState.episode };
    } catch {}
  } catch {}
  // 拠点チェスト状態
  if (home && home.dim === dim.id) {
try { const block = dim.getBlock(home); if (!block || !isContainerBlock(block.typeId)) { c.home.chestMissing = true; r.homeContentsObservation = null; } else { const inventory = block.getComponent("minecraft:inventory")?.container; if (inventory) { c.home.chestFull = inventory.emptySlotsCount === 0; const key = `${home.dim}:${home.x},${home.y},${home.z}:${block.typeId}:${inventory.emptySlotsCount}`; if (wm?.recordContainer && (r.homeContentsObservation?.key !== key || Date.now() - r.homeContentsObservation.at >= 10000)) { const contents = Object.create(null); for (let i = 0; i < inventory.size; i++) { const item = inventory.getItem(i); if (item) contents[item.typeId] = (contents[item.typeId] || 0) + item.amount; } wm.recordContainer(home, dim.id, { full: c.home.chestFull, kind: block.typeId, source: "home_measured", confidence: 1, contents }); r.homeContentsObservation = { key, at: Date.now() }; } } } } catch {}
  }
  // --- v0.3.0: QA・知識・ミッション・視線向けの文脈拡張 ---
  c.x.timeOfDay = tod;
  try { c.x.worldDay = world.getDay(); } catch {}
  c.x.homePos = home;
  // 0-P S7 T12-07 (a) 強形 (cyc2488 統括裁定): ctx へは素通し参照を渡さず、ゲート済み知覚ライトが
  // 入れた既知4キーだけを複写して渡す。キーと意味は不変 (削除・改名はしない)。将来 r.percTargets へ
  // 未ゲートの書き手が増えても、ここで列挙したキー以外は ctx/planner/side_tasks へ伝播しない。
  c.x.percTargets = {}; for (const k of ["tree", "ore", "stone", "crop"]) { const t = r.percTargets?.[k]; if (t) c.x.percTargets[k] = { x: t.x, y: t.y, z: t.z, typeId: t.typeId }; }
  c.x.opportunities = [...(scan ? scan.opportunities : []), ...(r.percOpps || [])];
  const mis = r.mission;
  c.x.order = mis && mis.status === "active" ? { active: true, kind: mis.order.kind, targetItem: mis.order.target, hostiles: mis.order.constraints.hostiles } : null;
  if (mis && mis.status === "active") {
    const cs = mis.steps[mis.currentStep];
    c.x.orderProgress = cs ? { have: cs.have || 0, need: cs.need || 0 } : null;
    c.x.targetSeen = !!r.mFound;
    c.x.orderElapsedMin = (Date.now() - mis.startedAt) / 60000;
  }
  try { const vd = owner.getViewDirection(); c.x.heading = { x: vd.x, z: vd.z }; } catch { c.x.heading = null; }
  if (r.target) { const dx = r.target.x - bot.location.x, dz = r.target.z - bot.location.z; const m = Math.hypot(dx, dz); if (m > 0.1) c.x.heading = { x: dx / m, z: dz / m }; }
  try { const cue = dangerCueSnapshot(r.dangerCue, Date.now()); Object.assign(c.danger, cue); Object.assign(c.danger, deriveSafetyDanger(c.danger, cue)); } catch {} // 0-O2: cue は rt 台帳 (被弾由来) からのみ供給し、safety をここで確定する
  if (c.danger.safetyCount > 0) r.lastDangerAt = Date.now(); // 0-O2: lastDangerAt は「確認できた危険があった時刻」
  c.gaze = {
    sinceChatSec: r.lastChatAt ? (Date.now() - r.lastChatAt) / 1000 : 99999,
    sincePraiseSec: r.lastPraiseAt ? (Date.now() - r.lastPraiseAt) / 1000 : 99999,
    sinceDangerSec: r.lastDangerAt ? (Date.now() - r.lastDangerAt) / 1000 : 99999,
  };
  c.x.working = !!r.work;
  c.x.workTargetKind = r.work ? (CROP_DROPS[r.work.typeId] ? "crop" : (r.work.typeId.includes("_log") || r.work.typeId.includes("_wood") || (r.work.typeId.endsWith("_stem") && /(crimson|warped)/.test(r.work.typeId))) ? "tree" : "ore") : null;
  c.x.workTargetDist = r.work ? dist(bot.location, r.work.loc) : 999;
  // 装備スナップショット（rules_equipment の要求フィールド）
  const eqCore = equipCoreOf(bot, r);
  if (eqCore) {
    try {
      const snap = eqCore.snapshot();
      c.x.hasWeapon = snap.hasWeapon; c.x.weaponItem = snap.weaponItem; c.x.weaponDamage = snap.weaponDamage;
      c.x.weaponTier = snap.hasWeapon ? WEAPON_TIER_OF(snap.weaponItem) : "none";
      c.x.hasGun = snap.hasGun; c.x.gunItem = snap.gunItem; c.x.ammoCount = snap.totalAmmoLeft;
      c.x.ammoLow = snap.hasGun && snap.totalAmmoLeft >= 1 && snap.totalAmmoLeft <= 5;
      c.x.armorPoints = snap.armorPoints;
      c.x.hasHealItem = snap.healItems > 0; c.x.healItemCount = snap.healItems;
      let off = null; try { off = eqCore.getEquipped("Offhand"); } catch {}
      c.x.hasShield = !!off && off.typeId === "minecraft:shield";
      // 在庫の増加で「受け取った」変化を検知（UI 経由の変更は onEquipEvent が先に記録する）
      if (snap.totalAmmoLeft > (r.lastAmmoCount || 0) && snap.hasGun && Date.now() - r.equipChangedAt > 6000) { r.equipChanged = "ammo"; r.equipChangedAt = Date.now(); r.equipFromOwner = false; }
      if (snap.healItems > (r.lastHealCount || 0) && Date.now() - r.equipChangedAt > 6000) { r.equipChanged = "heal"; r.equipChangedAt = Date.now(); r.equipFromOwner = false; }
      r.lastAmmoCount = snap.totalAmmoLeft; r.lastHealCount = snap.healItems;
      const dur = durabilityPcts(bot);
      if (dur.weapon !== undefined) c.x.weaponDurabilityPct = dur.weapon;
      if (dur.armor !== undefined) c.x.armorDurabilityPct = dur.armor;
      if (dur.armorBySlot !== undefined) c.x.armorDurabilityBySlot = dur.armorBySlot;
      try { let mh = null; try { mh = eqCore.getEquipped("Mainhand"); } catch {} const heldId = mh?.typeId || null; if (!r.swapSoundState) r.swapSoundState = createSwapSoundState(); const sd = noteHeldItem(r.swapSoundState, { typeId: heldId, nowMs: Date.now(), suppressed: false }); r.swapSoundState = sd.state; if (sd.decision && sd.decision.fire) r.lastSwapSound = { at: Date.now(), from: sd.decision.fromTypeId, to: sd.decision.toTypeId, kind: sd.decision.reason, volume: sd.decision.volume, pitch: sd.decision.pitch }; } catch {} // POLISH-FX-SWAP-01 (cycle2311): 持ち替えの辺を記録のみ (音 ID 未照合のため実音なし・表示層のみ)
    } catch {}
  }
  c.x.equipChanged = r.equipChangedAt && Date.now() - r.equipChangedAt < 6000 ? r.equipChanged : null;
  c.x.equipFromOwner = c.x.equipChanged ? !!r.equipFromOwner : false;
  c.x.justHealed = !!r.justHealedAt && Date.now() - r.justHealedAt < 6000;
  // v0.4.1: 装備の消失監視（破損検知）と、知覚の三状態（ok / unknown）・失敗の自己認識
  pollEquipBreakage(bot, r);
  c.x.weaponBroke = Date.now() < (r.weaponBrokeUntil || 0);
  c.x.armorBroke = Date.now() < (r.armorBrokeUntil || 0);
  // P6-01a (cyc2597): 破損/危機域スロットに対する所持予備の有無をスロット名配列で供給 (planner の viable 用)
  // 予備判定は classifyItem 優先 (slotForItem は武器/道具で null を返すため Mainhand を検出できない)
  c.x.equipSpareSlots = [];
  c.x.equipFillSlots = [];
  c.x.maintainEquipCooling = Date.now() < (r.maintainEquipRetryUntil || 0);
  try {
    const slotOfId = (tid) => { try { return eqCore?.classifyItem?.(tid)?.slot || eqCore?.slotForItem?.(tid) || null; } catch { return null; } };
    const invIds = Object.keys(countInv(bot) || {});
    const hasSpareFor = (slot, curId) => invIds.some((tid) => tid !== curId && slotOfId(tid) === slot);
    if (eqCore && (c.x.weaponBroke || (typeof c.x.weaponDurabilityPct === "number" && c.x.weaponDurabilityPct < 0.15))) {
      let curId = null; try { curId = eqCore.getEquipped("Mainhand")?.typeId || null; } catch {}
      if (hasSpareFor("Mainhand", curId) && !(Date.now() < (r.maintainGiveUpUntilBySlot?.Mainhand || 0))) c.x.equipSpareSlots.push("Mainhand");
    }
    if (eqCore && (c.x.armorBroke || c.x.armorDurabilityBySlot)) {
      for (const slot of ["Head", "Chest", "Legs", "Feet"]) {
        const slotUntil = r.armorBrokeUntilBySlot ? (r.armorBrokeUntilBySlot[slot] || 0) : (r.armorBrokeUntil || 0);
        const brokeSlot = Date.now() < slotUntil;
        const slotPct = c.x.armorDurabilityBySlot ? c.x.armorDurabilityBySlot[slot] : undefined;
        const crisisSlot = typeof slotPct === "number" && slotPct < 0.15;
        if (!brokeSlot && !crisisSlot) continue;
        let cur = null; try { cur = eqCore.getEquipped(slot); } catch {}
        const supply = (brokeSlot && !cur) || (crisisSlot && !!cur);
        if (supply && hasSpareFor(slot, null) && !(Date.now() < (r.maintainGiveUpUntilBySlot?.[slot] || 0))) c.x.equipSpareSlots.push(slot);
      }
    }
    if (eqCore) { // MAINTAIN-LATE-SPARE-01: 破損窓・危機と独立に「空スロット+予備」を供給する
      for (const slot of ["Mainhand", "Head", "Chest", "Legs", "Feet"]) {
        if (c.x.equipSpareSlots.includes(slot)) continue;
        let cur = null; try { cur = eqCore.getEquipped(slot); } catch {}
        if (cur) continue;
        if (Date.now() < (r.maintainGiveUpUntilBySlot?.[slot] || 0)) continue; // A03-02 の見切り中は再供給しない
        if (hasSpareFor(slot, null)) { c.x.equipSpareSlots.push(slot); c.x.equipFillSlots.push(slot); }
      }
    }
  } catch { c.x.equipSpareSlots = []; c.x.equipFillSlots = []; }
  c.x.scanOk = scanOk;
  c.x.invOk = !!invOf(bot);
  // Phase1 Phase A: 観測メタの並行露出（追加のみ・既存フィールドと挙動は不変）。新規の読み手は 999/-1 を直接見ず obs と併せて解釈する
  const _percObs = !r.perc ? { state: "unavailable", at: 0, failedCells: 245, totalCells: 245 } : { state: r.percFresh ? "fresh" : "cached", at: r.percAt || 0, failedCells: r.perc.failedCells ?? 0, totalCells: r.perc.totalCells ?? 245 };
  r.percFresh = false;
  const _bs = r.lastBlockScan; const _blockScanObs = !_bs ? { state: "unavailable", at: 0, failedCells: 0, totalCells: 0, checkedCells: 0 } : { state: Date.now() - _bs.at < SCAN_TTL_MS + 2000 ? "fresh" : "cached", at: _bs.at, failedCells: 0, totalCells: _bs.checkedCells ?? 0, checkedCells: _bs.checkedCells ?? 0, typeId: _bs.typeId || null }; // Phase1 Step3
  c.x.obs = { scan: scanOk ? "ok" : "unknown", inv: c.x.invOk ? "ok" : "unknown", perc: _percObs, biome: r.biomeInferred ? "inferred" : "measured", light: "synthetic", danger: scanOk ? "measured" : "unknown", blockScan: _blockScanObs };
  c.x.lastFail = r.lastFail && Date.now() - r.lastFail.at < 60000 ? r.lastFail.where : null;
  c.x.failCount = r.failCount || 0;
  r.scan = scan;
  noteShiverTick(bot, r, c); // POLISH-ANIM-SHIVER-01 (cyc2355): biome/selfFreezing 設定後に呼ぶ (理由は noteShiverTick のコメント参照)
  return { ctx: c, scan };
}

// ---------- 実行部 ----------
function transferFiltered(bot, targetCont, filterFn) {
  const src = invOf(bot); if (!src || !targetCont) return { moved: 0, failed: false };
  let moved = 0, failed = false;
  for (let i = 0; i < src.size; i++) {
    const it = src.getItem(i); if (!it) continue;
    if (filterFn && !filterFn(it.typeId)) continue;
    const before = it.amount;
    const rest = targetCont.addItem(it);
    const left = rest ? rest.amount : 0;
    moved += before - left;
    if (left > 0) { src.setItem(i, rest); failed = true; } else src.setItem(i, undefined);
  }
  return { moved, failed };
}
function deliverFilterFor(rule) {
  if (!rule) return null;
  if (rule.act === "deliver_food") return isFood;
  if (rule.act === "deliver_valuable") return isValuable;
  const id = rule.id || "";
  if (/food|meal|hungry/.test(id)) return isFood;
  if (/weapon/.test(id)) return isWeaponish;
  if (/torch/.test(id)) return (t) => t === "minecraft:torch";
  if (/valuable/.test(id)) return isValuable;
  return null;
}
function homeOf(bot) { try { const h = JSON.parse(dp(bot, "cb_home", "")); if (!h || acceptPersistObject(h).status === "future" || acceptPersistObject(h).status === "invalid") return null; if (!Number.isFinite(h.x) || !Number.isFinite(h.y) || !Number.isFinite(h.z)) return null; return { x: h.x, y: h.y, z: h.z, dim: h.dim || null }; } catch { return null; } } // PERSIST 2a: 旧形受理・未来版は未登録へ倒す (上書きは登録操作のみ)。座標有限性検証を anchorOf と統一
/* FW-03/RR-08 (cycle1058): 帰還点の単一解決。次元一致時のみ入庫点 (+0.5,+1,+0.5) を返し、不一致・dim欠落・不正形は null。
   呼び手は既存フォールバック (主人背後等) へ倒すこと。コンテナセル中心 {...home} を目標化しない (体が入れないセル＋別次元座標の追跡を防ぐ) */
function homeEntryPoint(bot, h) { try { if (!h || h.dim !== bot.dimension.id) return null; const x = Number(h.x), y = Number(h.y), z = Number(h.z); if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null; return { x: x + 0.5, y: y + 1, z: z + 0.5 }; } catch { return null; } }
// BH-04 (cycle1215): stay アンカーの単一の出入り口。位置も cb_mode と同じ entity DP (cb_anchor) へ保存し、
// runtime 再生成 (再起動・再読込・bots.delete) 後も待機位置が移転しないようにする。消去も必ずここを通す
// (DP 化と消去同期を分離すると、消したはずのアンカーが再起動で復活する)。
function anchorOf(bot) { try { const a = JSON.parse(dp(bot, "cb_anchor", "")); if (!a || acceptPersistObject(a).status === "future" || acceptPersistObject(a).status === "invalid" || !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(a.z)) return null; return { x: a.x, y: a.y, z: a.z, dim: a.dim || null }; } catch { return null; } } // PERSIST 2a: 旧形受理・未来版は未登録へ
function setAnchor(bot, r, loc, dimId) { try { if (r) r.anchor = loc ? { x: loc.x, y: loc.y, z: loc.z } : null; dps(bot, "cb_anchor", loc ? JSON.stringify(stampPersistVersion({ x: loc.x, y: loc.y, z: loc.z, dim: dimId || null })) : ""); } catch {} } // PERSIST 2a: cb_anchor へ v:1 付与
function execTarget(bot, owner, rule, ctx, scan) {
  const r = rt(bot); const act = rule ? rule.act : "follow";
  const o = owner.location; const vd = (() => { try { return owner.getViewDirection(); } catch { return { x: 0, z: 1 }; } })();
  const behind = (d) => { const m = Math.hypot(vd.x, vd.z); const ux = m > 1e-4 ? vd.x / m : 0, uz = m > 1e-4 ? vd.z / m : 1; return { x: o.x - ux * d, y: o.y, z: o.z - uz * d }; }; // FW-01 (cycle0537): 視線の水平成分を正規化 (ピッチで距離が潰れないように)。真上/真下は既存フォールバック方向 {0,1}
  const home = homeOf(bot);
  switch (act) {
    case "follow_close": case "greet": case "celebrate": case "say_only": return behind(1.8);
    case "follow_high": return behind(4);
    case "go_owner": case "warn_owner_low": return behind(1.5); // FW-02 (cycle0537): 主人セルそのものは体が入れないため背後オフセットへ
    case "catchup": {
      if (ctx.self.distOwner > 20 || !ctx.owner.dimensionSame) { try { teleportNearOwnerGuarded(bot, r, owner.dimension, behind(2), owner.location, "owner_catchup"); } catch {} } // queue3 step2: place ゲート共通ヘルパー経由 (無検査フォールバック廃止)
      return behind(2.5);
    }
    case "stay_anchor": { const anch = anchorOf(bot); if (anch && dp(bot, "cb_mode", "") === "stay" && (!anch.dim || anch.dim === bot.dimension.id)) return { x: anch.x, y: anch.y, z: anch.z }; return r.anchor || bot.location; } // BH-04: stay 中は DP の定位置を正とし、次元が違う場合は現在位置へ倒す。一時的な stay_anchor (取引・見張り等) は従来どおりメモリ側を使う
    case "idle_hover": return bot.location;
    case "patrol_home": {
      const c0 = homeEntryPoint(bot, home) || o; const a = (Date.now() / 4000) % (Math.PI * 2);
      return { x: c0.x + Math.cos(a) * 5, y: c0.y, z: c0.z + Math.sin(a) * 5 };
    }
    case "return_home": case "go_home": case "rest_at_home": return homeEntryPoint(bot, home) || behind(2);
    case "deposit": case "chest_alert": return homeEntryPoint(bot, home) || behind(2); // A08-01 (cycle1514, a22ハーネス実測で確定): 次元照合済みの入口を使う (従来は home 無照合で別次元の入庫点を返し続け到達不能ループになった)
    case "deliver_all": case "deliver_food": case "deliver_valuable": return behind(1.5);
    case "pickup_valuable": return scan?.valuableItem?.location || scan?.nearestItem?.location || behind(3);
    case "pickup_food": return scan?.foodItem?.location || scan?.nearestItem?.location || behind(3);
    case "pickup_owner_drops": return scan?.ownerItem?.location || behind(3);
    case "pickup_nearest": return scan?.nearestItem?.location || behind(3);
    case "guard": case "zap": return scan?.nearestVisibleHostile?.location || behind(2); // 0-P S5: 移動目標は見えている敵だけ (壁越し座標へ直行しない)
    case "flee": {
      const h = scan?.nearestVisibleHostile?.location || ctx?.danger?.cueLoc || o; /* 0-O2: 逃走方向の源は視認敵か被弾スナップショットだけ */ const dx = bot.location.x - h.x, dz = bot.location.z - h.z; const m = Math.hypot(dx, dz) || 1;
      return { x: bot.location.x + (dx / m) * 10, y: bot.location.y, z: bot.location.z + (dz / m) * 10 };
    }
    case "rise_avoid": { const b = behind(2); return { x: b.x, y: Math.max(bot.location.y, o.y) + 3, z: b.z }; } // LAVA-05 (cycle0423): 上昇は現在位置基準でないと主人より上にいる場合に下降になる。+3 は escape_hazard と同量
    case "escape_hazard": case "surface": return { x: bot.location.x, y: bot.location.y + 3, z: bot.location.z }; // ハザード脱出/浮上は真上へ
    case "place_block_escape": { const sd = ctx?.x?.shoreDir || (r.shoreCache && r.shoreCache.dist < 999 ? { x: r.shoreCache.dirX, z: r.shoreCache.dirZ } : null); return sd ? { x: bot.location.x + sd.x * 2, y: bot.location.y + 1, z: bot.location.z + sd.z * 2 } : { x: bot.location.x + 1, y: bot.location.y + 1, z: bot.location.z }; } // ENV-02 (cycle0340): 岸方向へ寄る
    case "seek_water": return behind(2); // 水場の実座標は未走査のため主人側へ寄りつつ消火を待つ
    case "drink_fire_res": case "drink_milk": return bot.location; // 飲用中はその場に留まる
    case "use_heal_item": return bot.location; // 回復使用中はその場に留まる
    default: return behind(3);
  }
}
function execArrive(bot, owner, rule, ctx, scan) {
  const r = rt(bot); const act = rule?.act; if (!act) return;
  const d = dist(bot.location, owner.location);
  if ((act.startsWith("pickup")) && scan) {
    const item = act === "pickup_valuable" ? (scan.valuableItem || scan.nearestItem) : act === "pickup_food" ? (scan.foodItem || scan.nearestItem) : act === "pickup_owner_drops" ? scan.ownerItem : scan.nearestItem;
    if (item && dist(bot.location, item.location) < 1.9) {
      const cont = invOf(bot); let stack = null; try { stack = item.getComponent("minecraft:item")?.itemStack; } catch {}
      if (cont && stack) {
        const rest = cont.addItem(stack);
        if (!rest) { try { item.remove(); } catch {} const st = stats(bot); st.pickup = (st.pickup || 0) + stack.amount; saveStats(bot, st); recordTake(r, "execArrive", { ok: true, taken: stack.amount, item: stack.typeId }); noteInspectPickup(bot, r, ctx, stack.typeId); /* POLISH-SND-PICKUP-01 (cycle0710) */ try { if (!r.sfxState) r.sfxState = createSfxState(); sfxPickup(r.sfxState, bot.dimension, bot.location, Date.now()); } catch {} if (Math.random() < 0.5) say(owner, bot, genSpeech({ say: { item: nameOfItem(stack.typeId), count: stack.amount }, drops: { count: ctx.drops.count }, flags: { bond: dp(bot, "cb_bond", 30) }, x: {} }, "pickup_report"));
        else sayFromCategory(owner, bot, isValuable(stack.typeId) ? "pickup_valuable" : "pickup_done"); }
        else if (rest.amount < stack.amount) { try { item.remove(); bot.dimension.spawnItem(rest, item.location); } catch {} recordTake(r, "execArrive", { ok: true, taken: stack.amount - rest.amount, partial: true, item: stack.typeId }); }
        else { recordTake(r, "execArrive", { ok: false, reason: "INVENTORY_FULL", item: stack.typeId }); noteTakeFull(bot, r, String(item.id) + ":" + stack.typeId, stack.typeId); noteTakeBan(r, item.id, stack.typeId); }
      } else { recordTake(r, "execArrive", { ok: false, reason: cont ? "ITEM_NOT_FOUND" : "TARGET_UNKNOWN", item: stack?.typeId || null }); }
    }
  }
  if ((act === "guard" || act === "zap") && scan?.nearestVisibleHostile) {
    const hd = dist(bot.location, scan.nearestVisibleHostile.location);
    const core = equipCoreOf(bot, r);
    let gunRange = 0; if (core) { try { const s = core.snapshot(); if (s.hasGun) gunRange = s.gunRange; } catch {} }
    if (hd < 3.2 || (gunRange > 0 && hd <= gunRange)) zapEntity(bot, r, scan.nearestVisibleHostile);
  }
  if (act === "use_heal_item") { const core = equipCoreOf(bot, r); if (!core) { r.lastUseItem = { act, ok: false, reason: "EQUIP_CORE_UNAVAILABLE", item: null, at: Date.now() }; commitLastAction(r, r.lastUseItem); } else { try { const res = core.useHealItem(); r.lastUseItem = { act, ok: !!res?.ok, reason: res?.reason || null, item: res?.item || null, at: Date.now() }; commitLastAction(r, r.lastUseItem); /* POLISH-SND-EAT-01 (cycle0753) */ if (res?.ok) { try { sfxEat(bot.dimension, bot.location, res?.item || null); } catch {} } } catch (e) { r.lastUseItem = { act, ok: false, reason: "API_ERROR", item: null, at: Date.now() }; commitLastAction(r, r.lastUseItem); noteFail(bot, "use_heal_item:exception", e, {expDone: true}); } } } // Phase2 USE_ITEM 無言経路 S1/S2 (v0.4.13): 記録のみ、挙動不変
  // Phase2 USE_ITEM 実体化 (milk先行): 幻影 act drink_milk を実体化。消費→有害効果(毒/衰弱)の対象除去→空バケツ返却→再読検証。
  // 対象除去に留め有益効果 (耐火等) は消さない (a03 DESIGN §2.8 裁定)。結果は r.lastUseItem へ契約形で記録し破棄しない。
  if (act === "drink_milk") {
    const now = Date.now();
    if (now < (r.useItemLockUntil || 0)) { /* 直前の飲用ロック中は再消費しない。Phase2 USE_ITEM S3 (v0.4.14): 無言経路をロック期間ごとに1回だけ記録化 (理由は既存契約語彙 EATING、挙動不変) */
      if (r.useItemLockNotedFor !== r.useItemLockUntil) { r.useItemLockNotedFor = r.useItemLockUntil; r.lastUseItem = { act, ok: false, reason: "EATING", item: "minecraft:milk_bucket", readyInMs: (r.useItemLockUntil || 0) - now, at: now }; commitLastAction(r, r.lastUseItem); }
    }
    else if (!takeFromInv(bot, "minecraft:milk_bucket", 1)) { r.lastUseItem = { act, ok: false, reason: "ITEM_NOT_FOUND", item: "minecraft:milk_bucket", at: now }; commitLastAction(r, r.lastUseItem); }
    else {
      r.useItemLockUntil = now + 3000;
      let removed = [];
      for (const eff of ["poison", "wither"]) { try { if (bot.getEffect?.(eff)) { bot.removeEffect?.(eff); removed.push(eff); } } catch {} }
      // Phase2 milk E1是正 (v0.4.11): 空バケツ返却は station と同型に、満杯時は addItem の残量を捨てず足元へ落とす (消失させない)
      let bucketReturned = false, bucketDropped = false;
      try { const bc = invOf(bot); let rest = 1; if (bc) rest = addTo(bc, "minecraft:bucket", 1); bucketReturned = rest === 0; if (rest > 0) { try { bot.dimension.spawnItem(new ItemStack("minecraft:bucket", rest), bot.location); bucketDropped = true; } catch {} } } catch {}
      if (!bucketReturned && !bucketDropped) noteFail(bot, "drink_milk:bucket_lost", new Error("empty bucket return failed"));
      let still = false; try { still = !!(bot.getEffect?.("poison") || bot.getEffect?.("wither")); } catch {}
      r.lastUseItem = { act, ok: !still, reason: still ? "VERIFY_FAILED" : null, item: "minecraft:milk_bucket", cleared: removed, bucketReturned, bucketDropped, at: now }; commitLastAction(r, r.lastUseItem);
      if (still) noteFail(bot, "drink_milk:verify", new Error("effects remain after milk"), {expDone: true});
    }
  }
  // drink_fire_res: ポーション種別は typeId から識別不能のため消費しない (契約 POTION_KIND_UNKNOWN)。幻影の成功扱いはしない。
  if (act === "drink_fire_res") { r.lastUseItem = { act, ok: false, reason: "POTION_KIND_UNKNOWN", item: "minecraft:potion", at: Date.now() }; commitLastAction(r, r.lastUseItem); }
  if (act === "place_block_escape") stepBridgeEscape(bot, r, ctx); // ENV-02 (cycle0340)
  if (act.startsWith("deliver") && d < DELIVER_RANGE) {
    try { if (owner.dimension.id !== bot.dimension.id) { r.deliverFail = true; return; } } catch { r.deliverFail = true; return; } // cycle0659 F2 dim gate
    const oc = invOf(owner); if (!oc) return;
    const res = transferFiltered(bot, oc, deliverFilterFor(rule));
    if (res.moved > 0) { const st = stats(bot); st.deliver = (st.deliver || 0) + res.moved; saveStats(bot, st); r.justDelivered = true; r.deliveredFlag = true; system.runTimeout(() => { r.justDelivered = false; }, 100); dps(bot, "cb_bond", Math.min(100, dp(bot, "cb_bond", 30) + 1)); noteNod(r, res.moved); if (rule.act === "deliver_food") sayFromCategory(owner, bot, "deliver_food"); }
    r.deliverFail = res.failed; recordStore(r, "deliver", res);
  }
  if (act === "deposit" || act === "chest_alert") {
    const home = homeOf(bot); if (!home || home.dim !== bot.dimension.id) return;
    if (dist(bot.location, { x: home.x + 0.5, y: home.y + 1, z: home.z + 0.5 }) > DELIVER_RANGE) return;
    try { if (!r.depositGuard) r.depositGuard = createDepositGuardState(); } catch {}
    if (r.depositGuard && isDepositCooling(r.depositGuard, Date.now())) return; // cycle0659 F1 cooling
    let block = null; try { block = bot.dimension.getBlock(home); } catch {}
    const cc = block ? (() => { try { return block.getComponent("minecraft:inventory")?.container; } catch { return null; } })() : null;
    if (cc) {
      const res = transferFiltered(bot, cc, null);
      if (res.moved > 0) { const st = stats(bot); st.deposit = (st.deposit || 0) + res.moved; saveStats(bot, st); r.justDeposited = true; r.deliveredFlag = true; system.runTimeout(() => { r.justDeposited = false; }, 100); if (Math.random() < 0.5) say(owner, bot, genSpeech({ say: { item: "荷物", count: res.moved }, drops: { count: 0 }, flags: { bond: dp(bot, "cb_bond", 30) }, x: {} }, "deposit_report"));
      else sayFromCategory(owner, bot, "deposit_done"); }
      recordStore(r, "deposit", res);
      r.deliverFail = nextDepositDeliverFail(r.deliverFail, res); // cycle0659 F3
      try { const out = noteDepositOutcome(r.depositGuard, { moved: res?.moved || 0, failed: !!res?.failed }, Date.now()); if (out?.action === "cooldown") noteFail(bot, "deposit:full_cooldown", new Error("home container full")); if (out?.action === "progress") { const fP = { get coolCycles() { return r.depositCoolCycles || 0; }, set coolCycles(v) { r.depositCoolCycles = v; } }; resetDepositCoolCycles(fP); } } catch {} // cycle0900 C-2: 成功で周期カウンタを戻す
      if (res.failed) sayFromCategory(owner, bot, "chest_full");
    } else {
      // 拠点にコンテナが無い/読めない: 無言で成功扱いにせず、失敗として本人に認識させる
      noteFail(bot, "deposit:no_container", new Error("home container not found"));
      r.deliverFail = true;
      try { const out = noteDepositOutcome(r.depositGuard, { moved: 0, noContainer: true }, Date.now()); if (out?.action === "cooldown") noteFail(bot, "deposit:no_container_cooldown", new Error("home container not found (cooldown)")); } catch {} // cycle0659 F1
      if (Date.now() - (r.depFailSaidAt || 0) > 60000) { r.depFailSaidAt = Date.now(); say(owner, bot, "拠点のチェストが見つかりません。入庫できませんでした", true); }
    }
  }
  if (act === "rest_at_home") { const home = homeOf(bot); if (home && home.dim === bot.dimension.id && dist(bot.location, { x: home.x + 0.5, y: home.y + 1, z: home.z + 0.5 }) < 3) { try { const h = bot.getComponent("minecraft:health"); if (h && h.currentValue < h.effectiveMax) h.setCurrentValue(Math.min(h.effectiveMax, h.currentValue + 2)); } catch {} } }
  if (ctx.x?.milestone) { r.lastMilestone = ctx.x.pickupTotal; say(owner, bot, `回収、累計${ctx.x.pickupTotal}個に到達しました。……記録、更新しておきました`, false); }
}

// ---------- 世界記憶 / 自律層 (v0.2) ----------
function wmemOf(bot) {
  const r = rt(bot);
  if (r.wmem !== null) return r.wmem;
  const oid = dp(bot, "cb_owner", ""); if (!oid) return null;
  try { r.wmem = createWorldMemory({ load: () => wdp(`cb_wmem:${oid}`, null), save: (s) => wdps(`cb_wmem:${oid}`, s) }); } catch { r.wmem = null; }
  return r.wmem;
}
import { nameOfItem } from "./item_names.js";
/* ITEM-NAME-JP-01: 旧 ITEM_JP (33件) と英語フォールバックは廃止。表示名の正は item_names.js (この import は行数維持のため定義位置に置く) */
function takeFromInv(bot, typeId, n) {
  const cont = invOf(bot); if (!cont) return false;
  for (let i = 0; i < cont.size; i++) { const it = cont.getItem(i); if (it && it.typeId === typeId && it.amount >= n) { cont.setItem(i, it.amount === n ? undefined : new ItemStack(typeId, it.amount - n)); return true; } }
  return false;
}
const ORE_DROPS = [[/diamond_ore$/, "minecraft:diamond", 1], [/emerald_ore$/, "minecraft:emerald", 1], [/coal_ore$/, "minecraft:coal", 1], [/iron_ore$/, "minecraft:raw_iron", 1], [/nether_gold_ore$/, "minecraft:gold_nugget", 3], [/gold_ore$/, "minecraft:raw_gold", 1], [/copper_ore$/, "minecraft:raw_copper", 2], [/lapis_ore$/, "minecraft:lapis_lazuli", 4], [/redstone_ore$/, "minecraft:redstone", 4], [/quartz_ore$/, "minecraft:quartz", 1], [/ancient_debris/, "minecraft:ancient_debris", 1], [/^minecraft:stone$/, "minecraft:cobblestone", 1], [/^minecraft:deepslate$/, "minecraft:cobbled_deepslate", 1]];
const CROP_DROPS = { "minecraft:wheat": ["minecraft:wheat", 1], "minecraft:carrots": ["minecraft:carrot", 2], "minecraft:potatoes": ["minecraft:potato", 2], "minecraft:beetroot": ["minecraft:beetroot", 1] };
// forbids G6-c (cycle0628): 自律作業対象のドロップ id アダプタ (表は既存 ORE_DROPS/CROP_DROPS が単一の正、純粋核へは埋め込まない)
const dropOfWorkTarget = (typeId) => { try { const c = CROP_DROPS[typeId]; if (c) return c[0]; } catch {} try { for (const [re, item] of ORE_DROPS) if (re.test(typeId)) return item; } catch {} return null; };
// Phase 6 (v0.4.78): 自律Goal gather_stone の知覚分類。部分一致でなく完全一致集合（stone_bricks 等の人工ブロック誤掘防止、cycle0312-a02）
const NATURAL_STONE = new Set(["minecraft:stone", "minecraft:deepslate", "minecraft:andesite", "minecraft:diorite", "minecraft:granite", "minecraft:tuff", "minecraft:calcite", "minecraft:cobblestone", "minecraft:mossy_cobblestone", "minecraft:netherrack", "minecraft:basalt", "minecraft:smooth_basalt", "minecraft:blackstone", "minecraft:end_stone"]);
const VALUABLE_ORES = new Set(["minecraft:diamond_ore", "minecraft:deepslate_diamond_ore", "minecraft:emerald_ore", "minecraft:deepslate_emerald_ore", "minecraft:ancient_debris"]);
const GATHER_TARGETS = { gather_wood: "tree", mine_ore: "ore", farm_crops: "crop", gather_stone: "stone" }; // 自律Goal→知覚スロットの汎用表（tickAutonomy）
const ARTIFICIAL_HINTS = ["planks", "door", "glass", "chest", "furnace", "crafting_table", "bookshelf", "lantern", "sign", "ladder", "fence", "stairs", "slab", "wool", "carpet", "concrete", "terracotta", "brick", "anvil", "enchanting", "brewing", "shulker", "barrel", "tnt", "beacon", "hopper", "orbital_foundry:"]; // v0.4.76 a22 V6: barrel/tnt/beacon/hopper の欠落を是正 (データ追加) / 0-C6(b) cycle1155: "bed" の部分一致が minecraft:bedrock に一致する誤判定を是正し、ベッド判定は isArtificialId の末尾一致へ分離
function isArtificialId(id) { try { if (typeof id !== "string") return false; if (id.endsWith(":bed") || id.endsWith("_bed")) return true; return ARTIFICIAL_HINTS.some((h) => id.includes(h)); } catch { return false; } }
function structureGuard(dim, loc) {
  for (const [dx, dy, dz] of [[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0,1,0],[0,-1,0]]) {
    try { const b = dim.getBlock({ x: loc.x + dx, y: loc.y + dy, z: loc.z + dz }); if (b && isArtificialId(b.typeId)) return true; } catch {}
  }
  return false;
}
// 作業対象の硬さ (startWork の hardOf を単一の正として切り出し v0.4.88。tickWork の dig_first 差し替えと共用)
function workHardOf(id) { return CROP_DROPS[id] ? 1 : /_leaves$/.test(id) ? 1 : id.includes("_log") || (id.endsWith("_stem") && /(crimson|warped)/.test(id)) ? 3 : /deepslate|diamond|emerald/.test(id) ? 6 : 4; }

function startWork(bot, r, target, opts = {}) {
  if (!target) return false;
  // v0.4.59 (外部レビュー指摘1): 原木/幹は、同じ幹の一番下を対象にする。上の原木を狙うと
  // 葉の上でホバーして掘る距離 (3D 2.9) に届かず詰む。進捗保持の同一判定より前に寄せる。
  if (target.typeId && isTrunkType(target.typeId)) {
    try {
      const res = resolveTrunkBase(target, (p) => { const b = bot.dimension.getBlock(p); return b ? b.typeId : null; });
      if (res && res.resolved && res.loc && (res.loc.x !== target.x || res.loc.y !== target.y || res.loc.z !== target.z)) target = { ...target, x: res.loc.x, y: res.loc.y, z: res.loc.z };
    } catch {}
  }
  // cycle0832 F5: work層 ban 中の対象は立てない (hold枯渇で見切った到達不能候補の再選出ループを断つ)
  try { if (isWorkBanned(r.workBan, target, target.typeId, Date.now())) { r.lastWorkReject = { reason: "WORK_BANNED", typeId: target.typeId, at: Date.now() }; return false; } } catch {}
  // 同じ対象なら進捗を保持する。脳tickごとに作り直すと left がリセットされ永遠に割り切れない（実害バグ）
  if (r.work && r.work.typeId === target.typeId && r.work.loc.x === target.x && r.work.loc.y === target.y && r.work.loc.z === target.z) return true;
  // v0.4.76 遮蔽除去: 先掘り中は主対象 (main) が一致すれば先掘り対象の進捗を保持する
  if (r.work && r.work.main && r.work.main.typeId === target.typeId && r.work.main.loc.x === target.x && r.work.main.loc.y === target.y && r.work.main.loc.z === target.z) return true;
  if (structureGuard(bot.dimension, target) && !isCropBlock(target.typeId)) { r.lastWorkReject = { reason: "STRUCTURE_GUARD", typeId: target.typeId, at: Date.now() }; return false; } // cycle0659 HV1c: crops exempt + record
  stashWorkProgress(r, workHardOf, Date.now()); // A06-03 (cycle0224): 差替確定点で現行 work の掘削進捗を退避する
  const hardOf = workHardOf; // v0.4.88: 単一の正は workHardOf (tickWork の dig_first 差し替えと共用)
  const hard = hardOf(target.typeId);
  // v0.4.76 遮蔽除去 (一般規則、basics-leaves-work DESIGN §3): 作業現場の近くでのみ、立ち位置の目→対象の区間と
  // 立ち位置の有無を評価し、遮っている/立ち位置を塞いでいる「壊してよい自然ブロック」を先に掘る。
  // 人工物・岩盤・溶岩近接・道具不足は canBreakForPath の既存安全判定に委ね、先掘りできない場合は従来動作へ戻る。
  let accessStand = null; // crown統合 (v0.4.87): resolveWorkAccess が検証した立ち位置。tickWork が優先する
  try {
    const p = bot.location;
    if (!opts.skipAccess && p && Math.hypot(target.x + 0.5 - p.x, target.y + 0.5 - (p.y + 1.6), target.z + 0.5 - p.z) <= 12) {
      const dim = bot.dimension;
      const blockAt = (x, y, z) => { try { const b = dim.getBlock({ x, y, z }); if (!b) return null; return { typeId: b.typeId, solid: solidOfTypeId(b.typeId), liquid: !!b.isLiquid }; } catch { return null; } };
      const canBreak = (cell, block) => { try { if (isCropBlock(block.typeId)) { const bb = dim.getBlock(cell); let g = null; try { g = bb?.permutation?.getState("growth") ?? bb?.permutation?.getState("age"); } catch {} if (!isCropMature(block.typeId, g)) return false; } return canBreakForPath(bot, cell, { typeId: block.typeId, isLiquid: !!block.liquid }); } catch { return false; } }; // cycle1543 収穫A-F1 第2段: 未成熟作物を先掘り候補から除外
      const key = `${target.typeId}@${target.x},${target.y},${target.z}`;
      const chain = (r.workChain && r.workChain.key === key) ? (r.workChain.n || 0) : 0;
      const feetCell = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
      const res = resolveWorkAccess(blockAt, canBreak, { x: p.x, y: p.y + 1.6, z: p.z }, target, { chain, feetCell });
      if (res && res.stand) accessStand = { x: res.stand.x, y: res.stand.y, z: res.stand.z };
      if (res && res.kind === "dig_first" && res.cell && res.block) {
        r.workChain = { key, n: chain + 1 };
        r.work = { loc: { x: res.cell.x, y: res.cell.y, z: res.cell.z }, typeId: res.block.typeId, left: takeStashedLeft(r, res.cell, res.block.typeId, hardOf(res.block.typeId), Date.now()) ?? hardOf(res.block.typeId), main: { loc: { x: target.x, y: target.y, z: target.z }, typeId: target.typeId }, via: res.via || null, stand: accessStand, gateVia: opts.skipAccess ? "tunnel" : "work" }; // A06-03: 退避済み進捗があれば復元
        return true;
      }
      if (res && res.kind === "work") r.workChain = { key, n: 0 };
    }
  } catch {}
  r.work = { loc: { x: target.x, y: target.y, z: target.z }, typeId: target.typeId, left: takeStashedLeft(r, target, target.typeId, hard, Date.now()) ?? hard, stand: accessStand, gateVia: opts.skipAccess ? "tunnel" : "work" }; // A06-03: 退避済み進捗があれば復元
  return true;
}
// v0.4.56 (外部レビュー指摘3): 掘削の道具等級。バニラの必要等級に合わせ、足りない道具では掘らず理由つきで止まる
// (bootstrap の「道具を自作する」計画と実行部を一致させる)。等級: 木/金=1 石=2 鉄=3 ダイヤ/ネザライト=4。
function requiredPickLevel(typeId) {
  if (/ancient_debris|obsidian/.test(typeId)) return 4;
  if (/diamond_ore|emerald_ore|redstone_ore|gold_ore/.test(typeId)) return 3;
  if (/iron_ore|lapis_ore/.test(typeId)) return 2;
  if (/stone|cobblestone|coal_ore|copper_ore|andesite|diorite|granite|tuff|deepslate|netherrack/.test(typeId)) return 1;
  return 0;
}
function bestPickLevel(bot) {
  const inv = countInv(bot); let best = 0;
  for (const id of Object.keys(inv || {})) {
    if (!id.endsWith("_pickaxe")) continue;
    const lv = id.includes("netherite") || id.includes("diamond") ? 4 : id.includes("iron") ? 3 : id.includes("stone") ? 2 : 1;
    if (lv > best) best = lv;
  }
  return best;
}
// v0.4.65: 掘る対象ブロックの横（同じ高さ→1段下→2段下）で、体と頭が入る空きマスを立ち位置にする。
// 以前は対象ブロックの中心（固体の中）を移動目標にしていたため、飛行が対象自身を障害物と見て上昇・周回していた。
const WORK_REACH = 4.0; // 目の高さからブロック中心まで（プレイヤーの手の届く範囲より少し短め）
// 要望バッチA (v0.4.88): dig_gate へ渡す blockAt の単一実装。solid は正式版に無い固体プロパティを読まず solidOfTypeId で導出 (キュー1の教訓)
function digBlockAt(bot) {
  const dim = bot.dimension;
  return (x, y, z) => { try { const b = dim.getBlock({ x, y, z }); if (!b) return null; return { typeId: b.typeId, solid: solidOfTypeId(b.typeId), liquid: !!b.isLiquid }; } catch { return null; } };
}
// 要望バッチA (v0.4.88): tickWork の掘削瞬間に見つけた遮蔽セルへ作業を差し替える (startWork の dig_first と同型)
// HARVEST-REPLANT-OCCLUSION-CYCLE-01: dig_first の遮蔽が「未成熟作物」かを判定する。
// swapWorkToOccluder 内の成熟確認と同じ読み方。作物でない遮蔽・成熟作物・読取不能は false。
function occluderIsImmatureCrop(bot, gate) {
  try {
    const cell = gate?.cell, block = gate?.block;
    if (!cell || !block || !isCropBlock(block.typeId)) return false;
    const bb = bot.dimension.getBlock(cell);
    let g = null; try { g = bb?.permutation?.getState("growth") ?? bb?.permutation?.getState("age"); } catch {}
    return !isCropMature(block.typeId, g);
  } catch { return false; }
}
function swapWorkToOccluder(bot, r, w, gate) {
  const cell = gate.cell, block = gate.block;
  if (!cell || !block) return false;
  // cycle1543 収穫A-F1 第2段: 未成熟作物は遮蔽として先掘りしない (掘ってよい遮蔽ではない)
  if (isCropBlock(block.typeId)) {
    try { const bb = bot.dimension.getBlock(cell); let g = null; try { g = bb?.permutation?.getState("growth") ?? bb?.permutation?.getState("age"); } catch {} if (!isCropMature(block.typeId, g)) return false; } catch { return false; }
  }
  try { if (!canBreakForPath(bot, cell, { typeId: block.typeId, isLiquid: !!block.liquid })) return false; } catch { return false; }
  const main = w.main || { loc: { x: w.loc.x, y: w.loc.y, z: w.loc.z }, typeId: w.typeId };
  const key = `${main.typeId}@${main.loc.x},${main.loc.y},${main.loc.z}`;
  const chain = (r.workChain && r.workChain.key === key) ? (r.workChain.n || 0) : 0;
  if (chain >= ACCESS.MAX_CHAIN) return false;
  r.workChain = { key, n: chain + 1 };
  stashWorkProgress(r, workHardOf, Date.now()); // A06-03 (cycle0224): 差替前の本対象の進捗を退避
  r.work = { loc: { x: cell.x, y: cell.y, z: cell.z }, typeId: block.typeId, left: takeStashedLeft(r, cell, block.typeId, workHardOf(block.typeId), Date.now()) ?? workHardOf(block.typeId), main, via: gate.why || "occluded", stand: w.stand || null, gateVia: w.gateVia || "work" };
  return true;
}
function workStandPoint(bot, loc) {
  const dim = bot.dimension, p = bot.location;
  const free = (x, y, z) => { try { const b = dim.getBlock({ x, y, z }); if (!b) return false; return !solidOfTypeId(b.typeId) && !b.isLiquid; } catch { return false; } };
  for (const dy of ACCESS.STAND_DY) { // 探索順は work_access の ACCESS が単一の正 (crown統合 v0.4.87)。幹の上のほうは、樹冠の下（地面側）から手を伸ばす
    let best = null;
    for (const [dx, dz] of ACCESS.DIRS) {
      const x = loc.x + dx, y = loc.y + dy, z = loc.z + dz;
      if (!free(x, y, z) || !free(x, y + 1, z)) continue;
      const d = Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z);
      if (!best || d < best.d) best = { x: x + 0.5, y, z: z + 0.5, d };
    }
    if (best) return { x: best.x, y: best.y, z: best.z };
  }
  return null;
}
function noteWorkHold(bot, r, w, why) {
  try {
    const now = Date.now();
    // WORKHOLD-KEYFLAP 是正 (cycle0252): 累計キーはセル+typeId (branchhold 是正と同型)。why は同一セルでも隣接読取の成否や呼出点の違いで揺らぎ、キーに含めると累計が毎回リセットされ30秒見切りが到達不能になるため診断用に wh.lastWhy へ保持するだけにする。加算も間隔2000ms以上の丸ごと破棄から1回最大2000msのキャップ加算へ是正する。
    const key = `${w.loc.x},${w.loc.y},${w.loc.z}|${w.typeId}`;
    if (!r.workHoldLeg || r.workHoldLeg.key !== key) r.workHoldLeg = { key, totalMs: 0, lastAt: now, left: w.left, noted: false };
    const wh = r.workHoldLeg;
    wh.lastWhy = why || wh.lastWhy || "";
    if (w.left < wh.left) wh.totalMs = 0;
    wh.left = w.left;
    if (wh.lastAt && now > wh.lastAt) wh.totalMs += Math.min(now - wh.lastAt, 2000); if (typeof stalledWoodApproach === "function" && stalledWoodApproach(bot, r, w, wh, now)) return false;
    wh.lastAt = now;
    if (!wh.noted) { wh.noted = true; noteFail(bot, "work:hold", new Error(key)); }
    if (wh.totalMs > 30000) { noteFail(bot, "work:hold_exhausted", new Error(key)); if (typeof abandonWoodWork === "function" && abandonWoodWork(bot, r, w, "hold_exhausted")) return false; try { if (!r.workBan) r.workBan = createWorkBanState(); const bt = w.main || w; recordWorkBan(r.workBan, bt.loc || bt, bt.typeId, now); pruneWorkBans(r.workBan, now); } catch {} return false; } // cycle0832 F5: 枯渇時に主対象 (遮蔽セルでなく w.main) を60秒 ban
  } catch {}
  return true;
}
function tickWork(bot, owner, r, ctx) {
  if (!r.work) return false;
  const w = r.work;
  w.touchedAt = Date.now(); // v0.4.68: 最後に実際に掘った時刻 (途中で止まった古い作業を見分ける)
  if (ctx.danger.safetyNearestDist < 4 || ctx.x?.bossNear) { r.work = null; return false; } // 0-O2: 作業中断は確認できた危険だけ
  let b = null; try { b = bot.dimension.getBlock(w.loc); } catch {}
  if (!b || b.typeId !== w.typeId) { r.work = null; return false; }
  // cycle1543 収穫A-F1: 作物の成熟は BREAK の前提条件 (単一の正は crop_maturity.js)。
  // 選定経路ごとに足すと漏れるため、全経路の合流点である掘進直前で fail-closed に塞ぐ。
  // 未成熟なら掘らず、固定対象がその株なら固定も外して探索へ戻す (45秒固着の増幅を断つ)。
  if (isCropBlock(w.typeId)) {
    let g = null; try { g = b.permutation?.getState("growth") ?? b.permutation?.getState("age"); } catch {}
    const cg = cropBreakGate(w.typeId, g);
    if (cg && !cg.ok) {
      r.lastBreak = { act: "BREAK", ok: false, reason: cg.reason, item: w.typeId, at: Date.now() }; commitLastAction(r, r.lastBreak);
      if (r.mTargetLoc && r.mTargetLoc.x === w.loc.x && r.mTargetLoc.y === w.loc.y && r.mTargetLoc.z === w.loc.z) r.mTargetLoc = null;
      r.work = null; return false;
    }
  }
  // forbids 実行直前ゲート B案 (cycle0936, G6-a 部分解消): 上流を経ない経路・作業開始後に
  // 記録された禁止・mission 開始時スナップショットに無い禁止を、掘進直前で fail-closed に塞ぐ。
  // 照合は純粋核 isForbiddenWorkTarget (gather 意味論)。呼び出し側の例外は blocked=true へ倒す。
  {
    let fbBlocked = false;
    try { fbBlocked = isForbiddenWorkTarget(r.sessionForbids, w.typeId, dropOfWorkTarget) === true; } catch { fbBlocked = true; }
    if (fbBlocked) {
      r.lastBreak = { act: "BREAK", ok: false, reason: "FORBIDDEN", item: w.typeId, at: Date.now() }; commitLastAction(r, r.lastBreak);
      if (r.mTargetLoc && r.mTargetLoc.x === w.loc.x && r.mTargetLoc.y === w.loc.y && r.mTargetLoc.z === w.loc.z) r.mTargetLoc = null;
      r.work = null; return false;
    }
  }
  const reqLv = requiredPickLevel(w.typeId);
  if (reqLv > 0 && bestPickLevel(bot) < reqLv) {
    r.lastBreak = { act: "BREAK", ok: false, reason: "TOOL_INSUFFICIENT", item: w.typeId, at: Date.now() }; commitLastAction(r, r.lastBreak);
    const needLv = Math.max(reqLv, (typeof legPickReq === "function") ? legPickReq(r) : 0); if (!r.toolNeed || r.toolNeed.reqLv !== needLv || r.toolNeed.item !== w.typeId) { r.toolNeed = { reqLv: needLv, item: w.typeId, at: Date.now() }; try { noteFail(bot, "tool:remake_level", new Error(`${w.typeId} block=${reqLv} leg=${needLv}`)); } catch {} } // TOOL-REMAKE-LEVEL-01 (v0.5.309): 作り直す等級は今の工程の目的 (鉄なら石以上) で決める。掘りかけの石の等級 (木) で作ると鉄を掘れない // TOOLPROMOTE-SIDEGATE-01 (cyc2443): 同一不足では初回のみ打刻し鮮度300秒を機能させる
    if (!r.toolWarnAt || Date.now() - r.toolWarnAt > 60000) { r.toolWarnAt = Date.now(); try { say(owner, bot, `${nameOfItem(w.typeId)}を掘るには、もっと良いツルハシが必要です`, true); } catch {} }
    r.work = null; return false;
  }
  const blockPt = { x: w.loc.x + 0.5, y: w.loc.y, z: w.loc.z + 0.5 };
  // crown統合 (v0.4.87): startWork が検証した立ち位置 (crown 判定済み) があれば優先する。
  // 記録が古くなって塞がれていた場合は従来の再計算へ落とす (体・頭セルの再検証のみ)。
  let verifiedStand = null;
  if (w.stand && Number.isFinite(w.stand.x) && Number.isFinite(w.stand.y) && Number.isFinite(w.stand.z)) {
    try {
      const dim2 = bot.dimension;
      const cellFree = (x, y, z) => { const b = dim2.getBlock({ x, y, z }); return !!b && !solidOfTypeId(b.typeId) && !b.isLiquid; };
      if (cellFree(w.stand.x, w.stand.y, w.stand.z) && cellFree(w.stand.x, w.stand.y + 1, w.stand.z)) verifiedStand = { x: w.stand.x + 0.5, y: w.stand.y, z: w.stand.z + 0.5 };
    } catch {}
  }
  r.target = verifiedStand || workStandPoint(bot, w.loc) || blockPt; // v0.4.65: 移動目標は横の空きマス（無ければ従来どおりブロック位置） /* v0.5.344 §1: 342 統合で「その場に留まる」へ変わり、届く範囲の離れた石を掘って落ちた物を拾えず丸石の工程が 5400 tick 止まった (343 log16-std / gatherlog-std)。341 の寄る動きへ戻す。掘れない時の立ち位置探し (miningStand) はこの後に残る */
  // v0.4.65: 届く距離はプレイヤーと同じく「目の高さ→ブロック中心」で測る（足元基準だと幹の上や樹冠の下で届かない）
  const eye = { x: bot.location.x, y: bot.location.y + 1.6, z: bot.location.z };
  // 要望バッチA (v0.4.88): 掘削ゲート。距離だけでなく「目から最初にぶつかる固体か」「開いた空間に面しているか」を掘削の瞬間に検査する。w.left は dig のときだけ進める
  // LAVA-SAFETY-01 (v0.5.303): 安全層。通常作業 (via=work) でも溶岩に面したブロックは掘らず、その対象を2分避ける (坑道・螺旋は各経路の前段で同じ判定を持つ)。
  try { if ((w.gateVia || "work") === "work" && lavaNear(bot.dimension, w.loc)) { r.lastLavaGuard = { ...w.loc, at: Date.now(), via: "work" }; r.lastDigHold = { why: "lava_adjacent", loc: { ...w.loc }, at: Date.now() }; try { if (!r.workBan) r.workBan = createWorkBanState(); const bt = w.main || w; recordWorkBan(r.workBan, bt.loc || bt, bt.typeId, Date.now(), 120000); pruneWorkBans(r.workBan, Date.now()); } catch {} noteFail(bot, "work:lava_adjacent", new Error(`${w.loc.x},${w.loc.y},${w.loc.z}`)); r.work = null; r.workHoldLeg = null; return false; } } catch {}
  let gate = null;
  try { gate = evaluateDig(digBlockAt(bot), eye, w.loc, { reach: WORK_REACH, feetCell: { x: Math.floor(bot.location.x), y: Math.floor(bot.location.y), z: Math.floor(bot.location.z) }, via: w.gateVia || "work" }); } catch { gate = { action: "hold", why: "gate_error" }; } // 要望バッチA GAP-1 (cycle0821): ゲート例外時は fail-closed (距離のみで掘らない)
  if (gate?.action !== "dig" && gate?.action !== "dig_first" && w.gateVia !== "tunnel" && typeof resolveWoodHold === "function" && resolveWoodHold(bot, owner, r, w)) return true; if (gate?.action !== "dig" && w.gateVia !== "tunnel") { const stand = miningStand(bot, r, w); if (stand && dist(bot.location, stand) > 0.35) { r.target = stand; if (!noteWorkHold(bot, r, w, "approach")) { r.work = null; r.workHoldLeg = null; return false; } return true; } } if (!gate) { r.lastDigHold = { why: "gate_error", loc: { ...w.loc }, at: Date.now() }; if (!noteWorkHold(bot, r, w, "gate_error")) { r.work = null; r.workHoldLeg = null; return false; } return true; }
  else if (gate.action === "hold") {
    // cycle0922 キュー0残件: 1マス縦穴では横の立ち位置が無く、via=work の self_support が永久 hold になり
    // 出口のない停止になる (石層停止の残形、a01 実測で work/tunnel 不整合として確定)。
    // 開けた場所では支持保護 (M1) を維持し、立ち位置が無い場合に限り潜行とみなして tunnel 判定で再評価する。
    let retried = false;
    if (gate.why === "self_support" && (w.gateVia || "work") === "work") {
      let stand = null; try { stand = workStandPoint(bot, w.loc); } catch {}
      if (!stand) {
        try { const g2 = evaluateDig(digBlockAt(bot), eye, w.loc, { reach: WORK_REACH, feetCell: { x: Math.floor(bot.location.x), y: Math.floor(bot.location.y), z: Math.floor(bot.location.z) }, via: "tunnel" }); if (g2 && g2.action !== "hold") { gate = g2; retried = true; r.lastDigRetry = { why: "self_support_shaft", at: Date.now() }; } } catch {}
      }
    }
    if (!retried) { r.lastDigHold = { why: gate.why, loc: { ...w.loc }, at: Date.now() }; if (!noteWorkHold(bot, r, w, gate.why)) { r.work = null; r.workHoldLeg = null; return false; } return true; }
    if (gate.action === "dig_first") { if (!swapWorkToOccluder(bot, r, w, gate)) {
      if (occluderIsImmatureCrop(bot, gate)) { // 遮蔽が未成熟作物: 生育待ちとして即 defer し、30秒 hold＋60秒 ban の周期を作らない
        try { if (!r.workBan) r.workBan = createWorkBanState(); const bt = w.main || w; recordWorkBan(r.workBan, bt.loc || bt, bt.typeId, Date.now(), CROP_OCCLUSION_DEFER_MS); pruneWorkBans(r.workBan, Date.now()); } catch {}
        r.lastDigHold = { why: "crop_occluded_defer", loc: { ...w.loc }, at: Date.now() };
        r.work = null; r.workHoldLeg = null; return false;
      }
      r.lastDigHold = { why: "dig_first_unbreakable", loc: { ...w.loc }, at: Date.now() }; if (!noteWorkHold(bot, r, w, "dig_first_unbreakable")) { r.work = null; r.workHoldLeg = null; return false; } } else r.workHoldLeg = null; return true; }
  }
  else if (gate.action === "dig_first") { if (!swapWorkToOccluder(bot, r, w, gate)) {
      if (occluderIsImmatureCrop(bot, gate)) { // 遮蔽が未成熟作物: 生育待ちとして即 defer し、30秒 hold＋60秒 ban の周期を作らない
        try { if (!r.workBan) r.workBan = createWorkBanState(); const bt = w.main || w; recordWorkBan(r.workBan, bt.loc || bt, bt.typeId, Date.now(), CROP_OCCLUSION_DEFER_MS); pruneWorkBans(r.workBan, Date.now()); } catch {}
        r.lastDigHold = { why: "crop_occluded_defer", loc: { ...w.loc }, at: Date.now() };
        r.work = null; r.workHoldLeg = null; return false;
      }
      r.lastDigHold = { why: "dig_first_unbreakable", loc: { ...w.loc }, at: Date.now() }; if (!noteWorkHold(bot, r, w, "dig_first_unbreakable")) { r.work = null; r.workHoldLeg = null; return false; } } else r.workHoldLeg = null; return true; }
  r.workHoldLeg = null; // cycle0033 F2: hold escaped into digging = progress, clear the hold counter
  // POLISH-ANIM-LOOKLEAD-01 feeder (cycle2036): 破壊完了 (w.left tick 後) を予定行動とし、残り 250ms から視線を対象へ先行させる (表示層のみ・実機確認待ち)
  try {
    if (!r.lookleadState) r.lookleadState = createLookLeadState();
    const gr = gazeRotation(bot.location, { x: w.loc.x + 0.5, y: w.loc.y + 0.5, z: w.loc.z + 0.5 });
    let cur = null; try { cur = bot.getRotation(); } catch {}
    const yawTo = gr && cur ? ((gr.y - cur.y + 540) % 360) - 180 : 0;
    const pitchTo = gr && cur ? gr.x - cur.x : 0;
    let inWaterL = false; try { inWaterL = !!bot.isInWater; } catch {}
    const out = tickLookLead({ nowMs: Date.now(), msUntilAction: Math.max(0, (w.left - 1)) * 50, yawToNextDeg: yawTo, pitchToNextDeg: pitchTo, targetKey: `cell:${w.loc.x},${w.loc.y},${w.loc.z}`, suppressed: !!((ctx?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || inWaterL, state: r.lookleadState });
    r.lookleadState = out.state; r.lookleadSample = out; r.lookleadSampleAt = Date.now();
    if (out.fired) r.lastLookLead = { at: Date.now(), targetKey: `cell:${w.loc.x},${w.loc.y},${w.loc.z}` };
  } catch {}
  w.left--;
  try { if (!r.sfxState) r.sfxState = createSfxState(); sfxDigHit(r.sfxState, bot.dimension, { x: w.loc.x + 0.5, y: w.loc.y + 0.5, z: w.loc.z + 0.5 }, w.typeId, Date.now()); } catch {} // 要望バッチF: 素材別の掘削音 (hit.*)
  if (w.left > 0) return true;
  const viaBody = (typeof bodyBreakWork === "function") ? bodyBreakWork(bot, owner, r, w) : "legacy"; if (viaBody === "pending") { w.left = 1; return true; } /* B1 (v0.5.320 後半): 身体が実際に壊す */ if (viaBody !== "done") try { b.setType("minecraft:air"); } catch (err) { r.lastBreak = { act: "BREAK", ok: false, reason: "SET_FAILED", item: w.typeId, at: Date.now() }; commitLastAction(r, r.lastBreak); noteFail(bot, "bts_break:set_failed", err, {expDone: true}); r.work = null; return false; } // RSN-04: 例外を成功形にしない (v0.4.7)
  clearStashFor(r, w.loc, w.typeId); if (viaBody !== "done" && w.branchFace) w.branchFace.broken++; try { if (viaBody !== "done") wearToolFor(bot, owner, r, w.typeId); } catch {} try { if (REPLANT_SEED[w.typeId] && typeof replantAt === "function") replantAt(bot, r, w.loc, w.typeId); } catch {} // A06-03 (cycle0224): 完了セルの退避は使い切る / TOOL-WEAR-01 (v0.5.305): 道具の耐久を1減らす
  try { sfxDigBreak(bot.dimension, { x: w.loc.x + 0.5, y: w.loc.y + 0.5, z: w.loc.z + 0.5 }, w.typeId); } catch {} // 要望バッチF: 素材別の破壊音
  let gain = CROP_DROPS[w.typeId] || null;
  if (!gain) for (const [re, item, n] of ORE_DROPS) if (re.test(w.typeId)) { gain = [item, n]; break; }
  if (!gain) { try { gain = dropTupleForBlock(w.typeId); } catch { gain = null; } } // 基礎 N1 (v0.4.65): CROP/ORE で決まらない決定的源は sourcing の dropItem/yield 下限が正 (メロン→スライス等)。確率源は block_drops が null を返す
  if (!gain && (w.typeId.includes("_log") || w.typeId.includes("_wood") || (w.typeId.endsWith("_stem") && /(crimson|warped)/.test(w.typeId)) || /granite$|diorite$|andesite$|tuff$|calcite$/.test(w.typeId))) gain = [w.typeId, 1];
  // v0.4.56 (外部レビュー指摘3): ドロップ表に無いブロックを壊して消滅させない。原則はブロック自身を落とす
  // (土・砂・砂利・ネザーラック等)。草ブロックはバニラどおり土、葉は素手では落とさない、岩盤は対象外。
  if (!gain && w.typeId === "minecraft:grass_block") gain = ["minecraft:dirt", 1];
  if (!gain && !/_leaves$/.test(w.typeId) && w.typeId !== "minecraft:bedrock") gain = [w.typeId, 1];
  if (gain && viaBody !== "done") { // B1: 身体が壊した時はドロップが本物の落下アイテムになる (近似表で手持ちへ足さない)
    const cont = invOf(bot); let rest = null;
    try { rest = cont ? cont.addItem(new ItemStack(gain[0], gain[1])) : new ItemStack(gain[0], gain[1]); } catch {}
    if (rest) { try { bot.dimension.spawnItem(rest, bot.location); } catch {} }
    const st = stats(bot); st.pickup = (st.pickup || 0) + gain[1]; saveStats(bot, st);
    say(owner, bot, genSpeech({ say: { item: nameOfItem(gain[0]), count: gain[1] }, drops: { count: ctx.drops.count }, flags: { bond: dp(bot, "cb_bond", 30) }, x: {} }, CROP_DROPS[w.typeId] ? "farm_comment" : w.typeId.includes("_log") ? "idle_thought" : "mine_comment"));
  }
  if (CROP_DROPS[w.typeId]) { // 植え直す
    const seedId = w.typeId === "minecraft:wheat" ? "minecraft:wheat_seeds" : w.typeId === "minecraft:beetroot" ? "minecraft:beetroot_seeds" : gain[0];
    if (takeFromInv(bot, seedId, 1)) { try { b.setType(w.typeId); try { sfxPlace(bot.dimension, { x: w.loc.x + 0.5, y: w.loc.y + 0.5, z: w.loc.z + 0.5 }, w.typeId); } catch {} } catch {} } // POLISH-SND-PLACE-01 残件 (cycle2036): 植え直しへの設置音配線 (表示層のみ)
  }
  r.lastBreak = { act: "BREAK", ok: true, reason: null, item: w.typeId, gained: gain && viaBody !== "done" ? gain[1] : 0, via: viaBody, at: Date.now() }; commitLastAction(r, r.lastBreak);
  rememberExposedVein(bot, r, w);
  try { if (isTrunkType(w.typeId)) { const mt = r.mission?.steps?.[r.mission?.currentStep]?.target ?? null;
    const mtTail = String(mt || "").split(":").pop();
    let al = null;
    if (mt && (isTrunkType(mt) || mtTail === "log")) { // 0-D D3-R1+R3 (cyc2473): 登録段でも樹種を厳守 (選択段 allowedLogIds と同型化)
      al = allowedLogIds(mt, LOG_BLOCK_IDS);
      if (isTrunkType(mt)) { const norm = String(mt).startsWith("minecraft:") ? mt : "minecraft:" + String(mt).split(":").pop(); if (!al.includes(norm)) al.push(norm); } // R3: stem・stripped 等 LOG9 外の幹対象は自身を補完 (総称 log へは自己追加しない)
    }
    const tnb = treeNeighbors(w.loc, w.typeId, (p) => { try { const bb = bot.dimension.getBlock(p); return bb ? bb.typeId : null; } catch { return null; } }, al); /* 0-P S4: 掘削で露出した面6近傍だけを観測として確定する (vein と同型。dugEye は掘削セル中心で視認系 eye とは別物、provider の air 特例と一組) */ const dugEyeT = { x: w.loc.x + 0.5, y: w.loc.y + 0.5, z: w.loc.z + 0.5 }; const obsProvT = (x, y, z) => { if (x === w.loc.x && y === w.loc.y && z === w.loc.z) return "minecraft:air"; try { const bb = bot.dimension.getBlock({ x, y, z }); return bb ? bb.typeId : null; } catch { return null; } }; const tnbG = tnb.filter((c) => { try { return canObserve(obsProvT, dugEyeT, c.loc, { maxDist: 32 }); } catch { return false; } }) /* FOV第2単位 (cyc2492): tree 側も vein と同じ dug 例外 (掘削露出が根拠、yaw 非供給を明記) */.map((c) => ({ ...c, method: "dug", at: Date.now() })); const prevT = filterBanned(Array.isArray(r.treeCands) ? r.treeCands.filter((c) => c && !(c.loc.x === w.loc.x && c.loc.y === w.loc.y && c.loc.z === w.loc.z)) : [], r.mBanKey, r.mBanUntil, Date.now()); try { for (const c of tnbG) if (c && c.loc && c.typeId) noteSurveyObservation(bot.dimension.id, c.loc, c.typeId); } catch {} r.treeCands = mergeTreeCands(prevT, filterBanned(tnbG, r.mBanKey, r.mBanUntil, Date.now()), 32, bot.location); } } catch {} // 0-D3 R1: 同じ木の接続原木を次候補として保持 (上限は距離順 D3-R5 cyc2396)
  r.work = null;
  return true;
}
function wanderTo(r, bot, owner) {
  if (!r.wander || Date.now() - r.wanderAt > 9000 || dist(bot.location, r.wander) < 1.5) {
    const a = Math.random() * Math.PI * 2, rad = 8 + Math.random() * 7;
    r.wander = { x: owner.location.x + Math.cos(a) * rad, y: owner.location.y, z: owner.location.z + Math.sin(a) * rad };
    r.wanderAt = Date.now();
  }
  r.target = r.wander;
}
// ENV-02 実行部 (cycle0340): 足場脱出を1tickに1セル進める。設置は PLACE 統一の作法
// (takeFromInv→setType→検証→失敗時ロールバック)。人工物近傍 (structureGuard) では
// 開始せず hopeless 側へ倒す。完了判定は selfInLava 解除 (知覚側) に委ねる。
function stepBridgeEscape(bot, r, ctx) {
  const fail = (reason, err) => {
    try { if (!(r.lastPlace && r.lastPlace.reason === reason && Date.now() - (r.lastPlace.at || 0) < 5000)) { r.lastPlace = { act: "PLACE", mode: "bridge_escape", ok: false, reason, item: ctx?.x?.escapeBlockId || null, at: Date.now() }; commitLastAction(r, r.lastPlace); if (err) noteFail(bot, "place:bridge_" + String(reason).toLowerCase(), err); } } catch {}
    return false;
  };
  const blockId = ctx?.x?.escapeBlockId;
  if (!blockId) return fail("NO_MATERIAL");
  const sd = ctx?.x?.shoreDir || (r.shoreCache && r.shoreCache.dist < 999 ? { x: r.shoreCache.dirX, z: r.shoreCache.dirZ } : null);
  const bx = Math.floor(bot.location.x), by = Math.floor(bot.location.y), bz = Math.floor(bot.location.z);
  const stepX = sd ? Math.round(sd.x) : 1, stepZ = sd ? Math.round(sd.z) : 0;
  // 候補セル: まず足元-1 (ピラー)、埋まっていれば岸方向の次セルの足元-1 (橋)
  const candidates = [{ x: bx, y: by - 1, z: bz }, { x: bx + stepX, y: by - 1, z: bz + stepZ }];
  let cell = null, cur = null;
  for (const cand of candidates) {
    let b = null; try { b = bot.dimension.getBlock(cand); } catch (e) { return fail("API_ERROR", e); }
    if (b && (b.typeId === "minecraft:lava" || b.typeId === "minecraft:flowing_lava" || b.typeId === "minecraft:air")) { cell = cand; cur = b; break; }
  }
  if (!cell) { // 足元も次セルも固体 = 岸か中洲に乗っている。前進は移動層に委ねる
    try { r.lastPlace = { act: "PLACE", mode: "bridge_escape", ok: true, reason: "ON_SOLID", item: blockId, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {}
    return true;
  }
  try { if (structureGuard(bot.dimension, cell)) return fail("STRUCTURE_NEAR"); } catch {}
  if (!takeFromInv(bot, blockId, 1)) return fail("NO_MATERIAL");
  try {
    cur.setType(blockId);
    let placed = false; try { const rb = bot.dimension.getBlock(cell); placed = !!rb && rb.typeId === blockId; } catch {}
    if (!placed) throw new Error("bridge verify failed");
    if (!r.bridge) r.bridge = { blockId, placed: [], startedAt: Date.now(), phase: "bridge" };
    r.bridge.placed.push({ x: cell.x, y: cell.y, z: cell.z });
    if (r.bridge.placed.length > 128) r.bridge.placed.splice(0, r.bridge.placed.length - 128);
    r.bridgePlacedTotal = (r.bridgePlacedTotal || 0) + 1; // cyc2363 A20: 単調カウンタ (placed は128件で切り詰められ長さが進捗として不可視化するため、ENV-02 の進捗判定はこちらを使う)
    try { r.lastPlace = { act: "PLACE", mode: "bridge_escape", ok: true, reason: null, item: blockId, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {}
    try { sfxPlace(bot.dimension, { x: cell.x + 0.5, y: cell.y + 0.5, z: cell.z + 0.5 }, blockId); } catch {}
    return true;
  } catch (err) {
    try { const bc = invOf(bot); let rest = 1; if (bc) rest = addTo(bc, blockId, 1); if (rest > 0) bot.dimension.spawnItem(new ItemStack(blockId, rest), bot.location); } catch {}
    return fail("SET_FAILED", err);
  }
}
function placeTorch(bot, r, ctx, spot) {
  // cycle2117 torchfix: silent return を廃止し全不成立を理由つきで記録する (同一理由は5秒間引きで連発を防ぐ)
  const fail = (reason, err) => {
    try { if (reason === "API_ERROR") { if (!r.torchGuard) r.torchGuard = createTorchGuardState(); noteTorchFailure(r.torchGuard, reason, Date.now()); } } catch {} // TORCH-RETRY (cyc2500): 数えるのは API_ERROR/SET_FAILED のみ
    try { if (!(r.lastPlace && r.lastPlace.reason === reason && Date.now() - (r.lastPlace.at || 0) < 5000)) { r.lastPlace = { act: "PLACE", mode: "torch", ok: false, reason, item: "minecraft:torch", at: Date.now() }; commitLastAction(r, r.lastPlace); if (err) noteFail(bot, "place:torch_" + reason.toLowerCase(), err, {expDone: true}); } } catch {}
    return false;
  };
  if (!((ctx.x?.lightLevel ?? 15) <= 7)) return fail("NOT_DARK");
  if (!((ctx.x?.torchCount || 0) > 0)) return fail("NO_MATERIAL");
  const mark = spot || { x: Math.floor(bot.location.x), y: Math.floor(bot.location.y), z: Math.floor(bot.location.z) }; let feet = null, below = null;
  try {
    feet = bot.dimension.getBlock(mark);
    below = bot.dimension.getBlock({ ...mark, y: mark.y - 1 });
  } catch (e) { return fail("API_ERROR", e); }
  if (!(feet && feet.typeId === "minecraft:air" && below && below.typeId !== "minecraft:air" && !below.isLiquid)) return fail("NO_SUPPORT");
  if (!takeFromInv(bot, "minecraft:torch", 1)) return fail("NO_MATERIAL");
  try {
    feet.setType("minecraft:torch");
    let placed = false; try { const rb = bot.dimension.getBlock(mark); placed = !!rb && rb.typeId === "minecraft:torch"; } catch {}
    if (placed) { try { if (r.torchGuard) noteTorchSuccess(r.torchGuard); } catch {} try { r.torchDone = { cell: `${mark.x},${mark.y},${mark.z}`, dim: bot.dimension.id, at: Date.now() }; } catch {} try { r.lastPlace = { act: "PLACE", mode: "torch", ok: true, reason: null, item: "minecraft:torch", at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {} try { sfxPlace(bot.dimension, { x: Math.floor(bot.location.x) + 0.5, y: Math.floor(bot.location.y) + 0.5, z: Math.floor(bot.location.z) + 0.5 }, "minecraft:torch"); } catch {} return true; } // 作り込み POLISH-SND-PLACE-01 (v0.4.90): 設置音の実配線 (表示層のみ)
    throw new Error("torch verify failed");
  } catch (err) {
    // Phase2 PLACE統一 (v0.4.9): station と同型に、消費後の設置失敗で松明を消失させない (ロールバック)
    try { const bc = invOf(bot); let rest = 1; if (bc) rest = addTo(bc, "minecraft:torch", 1); if (rest > 0) bot.dimension.spawnItem(new ItemStack("minecraft:torch", rest), bot.location); } catch {}
    try { if (!r.torchGuard) r.torchGuard = createTorchGuardState(); noteTorchFailure(r.torchGuard, "SET_FAILED", Date.now()); } catch {} // TORCH-RETRY (cyc2500)
    try { r.lastPlace = { act: "PLACE", mode: "torch", ok: false, reason: "SET_FAILED", item: "minecraft:torch", at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {}
    noteFail(bot, "place:torch_set_failed", err, {expDone: true});
  }
}
function tickAutonomy(bot, owner, ctx, effMove) {
  const r = rt(bot);
  if (tickWork(bot, owner, r, ctx)) return;
  const mode = dp(bot, "cb_mode", "follow");
  if (mode !== "free" && mode !== "work") return;
  if (ctx.danger.safetyNearestDist < 7 || ctx.x?.bossNear) return; // 0-O2
  if (effMove && effMove.id !== "compiled_matrix" && (effMove.p || 0) >= 150 && !/^(mood_|fb_)/.test(effMove.id || "")) return; // mood_/fb_ は暇の表明。プランナーを飢餓させない
  const mem = { visitedChunks: [], dangerSpots: [], knownContainers: [], lastGoal: r.goal, goalSince: r.goalAt, now: Date.now() };
  // Phase1 Phase D: buildPlannerMem アダプタ（M1〜M3＋knownContainers を一括解消）。getVisited(cx,cz) は単一レコード返しのため visited は recentChunks、危険は dangerNear、コンテナは knownContainers から組み立てる
  try { const wm = wmemOf(bot); if (wm) {
    if (wm.recentChunks) mem.visitedChunks = wm.recentChunks(16, bot.dimension.id).map((v) => `${v.dim === "minecraft:nether" ? "n" : v.dim === "minecraft:the_end" ? "e" : v.dim === "minecraft:overworld" ? "o" : (v.dim ?? "o")}:${v.cx},${v.cz}`); // v0.4.79: recentChunks の dim は完全ID、currentChunk は短縮形 (o/n/e)。形式を揃えないと既踏判定が常時 false になる
    if (wm.getVisited && ctx?.x?.currentChunk) { try { const _cc = String(ctx.x.currentChunk); const _ci = _cc.indexOf(":"); const [_cx, _cz] = _cc.slice(_ci + 1).split(",").map(Number); if (Number.isFinite(_cx) && Number.isFinite(_cz)) { const _rec = wm.getVisited(_cx, _cz, bot.dimension.id); mem.currentChunkNovel = !!_rec && _rec.n === 1; } } catch {} } // cyc2607 EXPLORE-UNVISITED-BONUS-DEAD-01: recordVisit 先行後の訪問回数 n===1 が「今回の到達が初回」の印 (到達前基準)
    if (wm.dangerNear) mem.dangerSpots = wm.dangerNear(bot.location, bot.dimension.id, 32).map((s) => ({ x: s.x, z: s.z, r: 12, weight: s.weight, kind: s.kind }));
    if (wm.knownContainers) mem.knownContainers = wm.knownContainers(bot.dimension.id);
  } } catch {}
  let g = null; try { g = chooseGoal(ctx, mem); } catch {}
  if (!g) return;
  if (g.goal !== r.goal) { r.goal = g.goal; r.goalAt = Date.now(); if (mode === "free" && g.reason) say(owner, bot, g.reason); try { const gev = mapGoalEvent({ goal: g.goal, utility: g.utility, scores: Array.isArray(g.scores) ? g.scores.map((s) => [s?.goal, s?.utility]) : undefined, x: { hp: ctx.self?.hpPct ?? null, dg: ctx.danger?.safetyCount ?? null, scan: ctx.x?.obs?.scan ?? null, inv: ctx.x?.obs?.inv ?? null } }); if (gev) r.trace?.record(gev); } catch {} }
  switch (g.goal) {
    case "gather_wood": case "mine_ore": case "farm_crops": case "gather_stone": { const t0628 = r.percTargets?.[GATHER_TARGETS[g.goal]]; let blocked0628 = false; try { blocked0628 = !!t0628 && isForbiddenWorkTarget(r.sessionForbids, t0628.typeId, dropOfWorkTarget); } catch {} try { if (t0628 && isAllowedByAllowOnly(r.allowOnly, t0628.typeId, "gather") === false) blocked0628 = true; } catch {} if (blocked0628) wanderTo(r, bot, owner); else if (!startWork(bot, r, t0628)) wanderTo(r, bot, owner); break; } // forbids G6-c (cycle0628): 禁止対象は startWork へ渡さない (知覚選出の除外の防衛線) + U5-1 (cyc2387): allowOnly 許可外の知覚対象も自律選出では startWork へ渡さない
    case "place_torch_dark": { // cycle2117 torchfix: 足元へ降りる目標を張り syncFlyGoal の interact 降下に載せる (張るだけでは消費しない)
      try { r.target = { x: Math.floor(bot.location.x) + 0.5, y: Math.floor(bot.location.y), z: Math.floor(bot.location.z) + 0.5 }; r.moveAct = "place_torch"; } catch {}
      placeTorch(bot, r, ctx); break; }
    case "deposit_at_home": { // cycle0740 deposit P3: planDepositDecision を単一判断点にする (P1 planner ゲートとセット)
      const h = homeOf(bot); try { if (!r.depositGuard) r.depositGuard = createDepositGuardState(); } catch {}
      const nowD = Date.now(); const coolingD = !!(r.depositGuard && isDepositCooling(r.depositGuard, nowD)); const suppressedD = (r.depositHomeSuppressedUntil || 0) > nowD;
      const distD = h ? dist(bot.location, { x: h.x + 0.5, y: h.y + 1, z: h.z + 0.5 }) : null;
      const decD = planDepositDecision({ homePresent: !!h, homeDim: h?.dim ?? null, botDim: bot.dimension.id, distToHome: distD, range: DELIVER_RANGE, cooling: coolingD || suppressedD });
      if (decD.action === "attempt") { r.depositCoolSeen = false; r.target = { x: h.x + 0.5, y: h.y + 1, z: h.z + 0.5 }; execArrive(bot, owner, { act: "deposit" }, ctx, null); }
      else if (decD.action === "approach") { r.depositCoolSeen = false; r.target = { x: h.x + 0.5, y: h.y + 1, z: h.z + 0.5 }; }
      else { // yield: 目標を張らず主人へ寄って他 goal へ譲る。10分抑制の計数は cycle0900 で buildContext の冷却エッジ計数へ移設済み (ここでは数えない)
        try { r.target = behindOf(owner, 2); r.moveAct = "follow"; } catch {}
      } break; }
    case "deliver_to_owner": { // cycle1807 U1: 距離・次元ゲート無しの即時転送を是正 (DELIVER_RANGE が単一の正、範囲外は主人へ接近目標を張る)
      let inRange = false; try { inRange = owner.dimension.id === bot.dimension.id && dist(bot.location, owner.location) <= DELIVER_RANGE; } catch {}
      if (inRange) {
        // A18-TR-01 (cycle0446): 満杯全滅・inv取得不可の連続失敗に出口を持たせる。冷却中は試行せず主人へ寄るだけにし、他 goal へ譲る
        try { if (!r.deliverGuard) r.deliverGuard = createDeliverGuardState(); } catch {}
        if (r.deliverGuard && isDeliverCooling(r.deliverGuard, Date.now())) { try { r.target = behindOf(owner, 2); r.moveAct = "follow"; } catch {} }
        else {
          const oc = invOf(owner);
          if (oc) { const res = transferFiltered(bot, oc, null); recordStore(r, "deliver_to_owner", res);
            try { const out = noteDeliverOutcome(r.deliverGuard, { moved: res?.moved || 0, failed: !!res?.failed }, Date.now());
              if (out?.action === "cooldown") noteFail(bot, "planner:deliver_to_owner_full", new Error("owner inventory full"));
              else if (out?.action === "progress" && shouldDeliverBow({ delivered: true, suppressed: false, lastFiredMs: r.deliverBowLastAt ?? null, nowMs: Date.now() })) { r.deliverBowAt = Date.now(); r.deliverBowLastAt = r.deliverBowAt; r.lastDeliverBow = { at: r.deliverBowAt, moved: res?.moved || 0 }; }
            } catch {}
          } else {
            try { const out = noteDeliverOutcome(r.deliverGuard, { moved: 0, failed: false, invUnavailable: true }, Date.now()); if (out?.action === "cooldown") noteFail(bot, "planner:deliver_to_owner_full", new Error("owner inventory unavailable")); } catch {}
          }
        }
      }
      else { try { r.target = behindOf(owner, 2); r.moveAct = "follow"; } catch {} }
      break; }
    case "explore_nearby": wanderTo(r, bot, owner); break;
    case "return_home": { const h = homeOf(bot); const ep = homeEntryPoint(bot, h); if (ep) r.target = ep; else { try { r.target = behindOf(owner, 2); } catch {} } break; }
    case "maintain_equip": {
      // P6-01a (cyc2597): 所持予備への持替えだけを行う。新規クラフト/調達は bootstrap・長期タスク計画の仕事。
      let swappedAny = false, attempted = false, failedAny = false;
      try {
        const core = equipCoreOf(bot, r);
        const slots = Array.isArray(ctx.x?.equipSpareSlots) && ctx.x.equipSpareSlots.length ? ctx.x.equipSpareSlots : ["Mainhand", "Head", "Chest", "Legs", "Feet"];
        if (core) {
          const slotOfId = (tid) => { try { return core.classifyItem?.(tid)?.slot || core.slotForItem?.(tid) || null; } catch { return null; } };
          const invIds = Object.keys(countInv(bot) || {});
          for (const slot of slots) {
            let cur = null; try { cur = core.getEquipped(slot); } catch {}
            const curId = cur?.typeId || null;
            if (curId && slot === "Mainhand" && ctx.x?.weaponBroke && !(typeof ctx.x?.weaponDurabilityPct === "number" && ctx.x.weaponDurabilityPct < 0.15)) { r.weaponBrokeUntil = 0; continue; }
            const armorCrisisPct = slot !== "Mainhand" ? ctx.x?.armorDurabilityBySlot?.[slot] : undefined;
            const needSwap = !curId || (slot === "Mainhand" && typeof ctx.x?.weaponDurabilityPct === "number" && ctx.x.weaponDurabilityPct < 0.15) || (typeof armorCrisisPct === "number" && armorCrisisPct < 0.15);
            if (!needSwap) continue;
            const cand = invIds.find((tid) => slotOfId(tid) === slot && (tid !== curId || typeof armorCrisisPct === "number"));
            if (!cand) continue;
            attempted = true;
            let okSwap = false;
            try { const sr = core.setEquip(slot, { typeId: cand, amount: 1 }); okSwap = !!sr?.ok; if (okSwap) { try { core.refresh(); } catch {} try { okSwap = core.getEquipped(slot)?.typeId === cand; } catch { okSwap = false; } } } catch { okSwap = false; }
            if (okSwap) { swappedAny = true; if (r.maintainFailBySlot) r.maintainFailBySlot[slot] = 0; if (r.maintainGiveUpUntilBySlot) r.maintainGiveUpUntilBySlot[slot] = 0; if (slot === "Mainhand") r.weaponBrokeUntil = 0; else { if (r.armorBrokeUntilBySlot) r.armorBrokeUntilBySlot[slot] = 0; r.armorBrokeUntil = r.armorBrokeUntilBySlot ? Math.max(0, ...["Head", "Chest", "Legs", "Feet"].map((s) => r.armorBrokeUntilBySlot[s] || 0)) : 0; } } else { // REACH-A03-02: 失敗は武器/防具・破損/危機を問わず部位別に数え、上限で見切る (記録に残す)
  failedAny = true;
  if (!r.maintainFailBySlot) r.maintainFailBySlot = {};
  if (!r.maintainGiveUpUntilBySlot) r.maintainGiveUpUntilBySlot = {};
  const fails = (r.maintainFailBySlot[slot] || 0) + 1; r.maintainFailBySlot[slot] = fails;
  if (fails >= 4) { // D-1: 上限4回 (現行の武器破損の実績 120秒/30秒 と一致)
    r.maintainGiveUpUntilBySlot[slot] = Date.now() + 3600000; // D-2: 見切り 3600秒
    try { noteFail(bot, "planner:maintain_equip_giveup", new Error(slot)); } catch {}
    if (slot === "Mainhand") r.weaponBrokeUntil = 0;
    else if (!curId) { if (r.armorBrokeUntilBySlot) r.armorBrokeUntilBySlot[slot] = 0; r.armorBrokeUntil = r.armorBrokeUntilBySlot ? Math.max(0, ...["Head", "Chest", "Legs", "Feet"].map((s) => r.armorBrokeUntilBySlot[s] || 0)) : 0; }
  } else if (slot !== "Mainhand" && !curId) { if (r.armorBrokeUntilBySlot) r.armorBrokeUntilBySlot[slot] = Date.now() + 120000; r.armorBrokeUntil = Math.max(r.armorBrokeUntil || 0, Date.now() + 120000); }
} // INT-1 (cyc2600): 成功部位だけ解除し、失敗部位の窓は試行時刻から張り直す (P-5)
          }
        }
      } catch {}
      if (!swappedAny || failedAny) {
        try { r.maintainEquipRetryUntil = Date.now() + 30000; if (attempted) noteFail(bot, "planner:maintain_equip_failed", new Error("spare swap failed")); } catch {}
      }
      break; }
    case "rest_recover": {
      const h = homeOf(bot);
      if (!h) {
        // RR-01/RR-02 (cycle1153): hint={kind:"here"} 契約どおり、その場で既存 useHealItem へ委譲する (拠点なしで無作用の吸着を解消)。
        // 記録は execArrive use_heal_item と同一形式。act は互換のため "use_heal_item" を保ち、出自は via で区別する。
        const core = equipCoreOf(bot, r);
        if (!core) { r.lastUseItem = { act: "use_heal_item", ok: false, reason: "EQUIP_CORE_UNAVAILABLE", item: null, at: Date.now(), via: "rest_recover" }; commitLastAction(r, r.lastUseItem); }
        else { try { const res = core.useHealItem(); if (res?.reason !== "eating") { r.lastUseItem = { act: "use_heal_item", ok: !!res?.ok, reason: res?.reason || null, item: res?.item || null, at: Date.now(), via: "rest_recover" }; commitLastAction(r, r.lastUseItem); if (res?.ok) { try { sfxEat(bot.dimension, bot.location, res?.item || null); } catch {} } } } catch (e) { r.lastUseItem = { act: "use_heal_item", ok: false, reason: "API_ERROR", item: null, at: Date.now(), via: "rest_recover" }; commitLastAction(r, r.lastUseItem); noteFail(bot, "use_heal_item:exception", e, {expDone: true}); } }
        break;
      }
      const epR = homeEntryPoint(bot, h); if (epR) r.target = epR; else { try { r.target = behindOf(owner, 2); } catch {} }
      /* S-01 完了作用: 拠点到着後だけ回復する (R-02 の到着 gate と対)。HP>=0.95 で uRestRecover が 0 になり目標は自然に外れる */
      if (h.dim === bot.dimension.id && dist(bot.location, { x: h.x + 0.5, y: h.y + 1, z: h.z + 0.5 }) < 3) {
        try { const hc = bot.getComponent("minecraft:health"); if (hc && hc.currentValue < hc.effectiveMax) hc.setCurrentValue(Math.min(hc.effectiveMax, hc.currentValue + 2)); } catch {}
      }
      break;
    }
    default: break;
  }
}

// ---------- nav（経路探索。nav_integration.md の手順どおり） ----------
const probeCache = new Map(); // dimensionId -> probe
function probeFor(dim) {
  if (probeCache.has(dim.id)) return probeCache.get(dim.id);
  const probe = (x, y, z) => {
    let b = null;
    try { b = dim.getBlock({ x, y, z }); } catch { return cellUnknown(); }
    if (!b) return cellUnknown(); // 未読み込み等は未知セル（解釈は fly/nav の消費者側）
    let api = null;
    try { api = { isLiquid: b.isLiquid }; } catch {}
    return classifyTypeId(b.typeId, api);
  };
  probeCache.set(dim.id, probe);
  return probe;
}
function navOf(bot, r) {
  if (!r.nav || r.navDim !== bot.dimension.id) { r.nav = createNav(probeFor(bot.dimension)); r.navDim = bot.dimension.id; }
  return r.nav;
}
function syncNavGoal(bot, r) {
  try {
    const nav = navOf(bot, r);
    if (!r.target) { navClearGoal(nav); return; }
    const arriveRadius = arriveRadiusFor(r.moveAct); // NAV-RADIUS-BRAINACT-01: 単一純粋表へ委譲 (脳経路の生 act も follow/帰還系は半径1、作業系は0維持)
    navSetGoal(nav, r.target, { arriveRadius });
  } catch {}
}
// v0.3.9: 飛行（ホバー移動）。fly.js が ground を返した時だけ nav/direct を使う。
const INTERACT_ACTS = new Set(["deposit", "chest_alert"]);
function flyOf(bot, r) {
  if (!r.fly || r.flyDim !== bot.dimension.id) { r.fly = createFly(probeFor(bot.dimension)); r.flyDim = bot.dimension.id; }
  return r.fly;
}
function syncFlyGoal(bot, r) {
  try {
    const fly = flyOf(bot, r);
    if (!FLY_ENABLE || WALK_DEFAULT || !r.target) { flyClearGoal(fly); return; }
    const act = r.moveAct || "";
    const interact = INTERACT_ACTS.has(act) || act === "place_torch" || act.startsWith("pickup_") || act.startsWith("deliver") || !!r.work || (r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) || (r.buildPlan && r.buildPlan.stage === "build"); // BLD1621-03 (cycle1640): 建築中も干渉プロファイルにする // queue1 fix1 (basics-digdown-dec): 保留中は branchmine の降下目標が出るため interact に含める。含めないと fly 非interact経路が目標を地面+1.2へクランプし潜行が永遠に始まらない (実測: 3000tick掘削0→81tick完走)
    flySetGoal(fly, r.target, { interact });
  } catch {}
}
// 移動ウォッチドッグ：目標が遠いのに「動いているのに進まない（振動）」または「完全停止」が続いたら、
// 目標方向へ小さくホップして物理的にループを断つ。8秒に1回まで。
// ground-walk Stage 0-B (cycle1703): record-only move helper
function noteMove(bot, r, engine) {
  try {
    if (!r.moveTracker || r.moveDim !== bot.dimension.id) { r.moveTracker = createMoveTracker(); r.moveDim = bot.dimension.id; }
    const tr = r.moveTracker;
    const pos = bot.location;
    let eng = engine;
    if (tr.prevPos && Math.hypot(pos.x - tr.prevPos.x, pos.y - tr.prevPos.y, pos.z - tr.prevPos.z) > 2.0) eng = "teleport";
    const dim = bot.dimension;
    const belowCell = { x: Math.floor(pos.x), y: Math.floor(pos.y - 0.5), z: Math.floor(pos.z) };
    let below = null; try { below = dim.getBlock(belowCell); } catch {}
    const grounded = !!below && solidOfTypeId(below.typeId) && !below.isLiquid;
    const st = moveTrackStep(tr, pos, 0.1, { engine: eng, nowMs: Date.now(), grounded, wet: !!bot.isInWater, getSurface: () => { try { const b = dim.getBlock(belowCell); return b && solidOfTypeId(b.typeId) ? b.typeId : "minecraft:air"; } catch { return "minecraft:air"; } } });
    if (st) r.moveState = st;
    r.moveEvents = drainMoveEvents(tr);
    // POLISH-ANIM-FALLLAND-01 (cycle0057): 落下/着地の判定は moveTracker の前回位置との dy で供給 (表示層のみ)
    try {
      if (!r.falllandState || r.falllandDim !== bot.dimension.id) { r.falllandState = createFallLandState(); r.falllandDim = bot.dimension.id; r.falllandPrevY = null; }
      const dy = typeof r.falllandPrevY === "number" ? pos.y - r.falllandPrevY : 0;
      if (eng === "teleport") { r.falllandState = createFallLandState(); }
      else { const ev = onVerticalStep(r.falllandState, dy, 0.1, grounded, Date.now()); if (ev && ev.event) r.lastFallLand = { at: Date.now(), event: ev.event, landTier: ev.landTier || 0, fallAmount: ev.fallAmount || 0 }; }
      r.falllandPrevY = pos.y;
    } catch {}
    // POLISH-ANIM-ROUTECHECK-01 (cycle0117): 累積水平距離は moveTracker の前回位置から供給 (新規走査なし・表示層のみ)
    try {
      if (!r.routecheckState || r.routecheckDim !== bot.dimension.id) { r.routecheckState = createRoutecheckState(); r.routecheckDim = bot.dimension.id; r.routecheckPrevPos = null; }
      const rp2 = r.routecheckPrevPos;
      const stepH = rp2 ? Math.hypot(pos.x - rp2.x, pos.z - rp2.z) : 0;
      const rcEv = noteRoutecheck(r.routecheckState, { moving: stepH > 0.01, stepDist: stepH, arrived: eng === "idle", falling: !grounded, inWater: !!bot.isInWater, justTeleported: eng === "teleport", working: !!r.work, danger: !!(((r.lastCtx?.danger?.safetyCount) ?? 0) > 0) }, Date.now());
      if (rcEv && rcEv.fired) r.lastRoutecheck = { at: Date.now(), reason: rcEv.reason, armPitchDeg: -30 };
      r.routecheckPrevPos = { x: pos.x, z: pos.z };
    } catch {}
  } catch {}
}
function moveActIsWork(r) { return typeof r.moveAct === "string" && (r.moveAct.startsWith("pickup_") || r.moveAct.startsWith("deliver") || r.moveAct === "deposit" || r.moveAct === "chest_alert"); } // FOLLOW-RESCUE-BLIND-01 (a2): clearPathAhead の workAct 式を共有化
function movementWatchdog(bot, r, pos) {
  if (!r.target) return; if (!r.watchHist) r.watchHist = [];
  const now = Date.now();
  if (now - (r.watchAt || 0) < 500) return;
  r.watchAt = now;
  r.watchHist.push({ x: pos.x, y: pos.y, z: pos.z, t: now }); // queue0-A bug1 (cycle1728): keep y for 3D stuck detection
  while (r.watchHist.length && now - r.watchHist[0].t > 6000) r.watchHist.shift();
  if (r.watchHist.length < 8) return;
  const t = r.target;
  const first = r.watchHist[0];
  const net = Math.hypot(pos.x - first.x, (pos.y||0) - (first.y||0), pos.z - first.z); // queue0-A bug1: 3D
  let path = 0;
  for (let i = 1; i < r.watchHist.length; i++) path += Math.hypot(r.watchHist[i].x - r.watchHist[i - 1].x, (r.watchHist[i].y||0) - (r.watchHist[i - 1].y||0), r.watchHist[i].z - r.watchHist[i - 1].z); // queue0-A bug1: 3D
  const oscillating = path > 3 && net < 1.0;   // 行ったり来たりしている
  const frozen = path < 0.3 && r.stuckSec >= 3; // 全く動いていない
  // FOLLOW-RESCUE-BLIND-01 (a2): 近傍早期リターンは frozen/oscillating 算出の後ろへ移し、免除は clearPathAhead ゲート同集合 (掘進救済が届く対象) に限る。掘進が届かない追随等では近傍でも凍結・振動を評価する
  if (Math.hypot(t.x - pos.x, t.z - pos.z) <= 3 && (typeof t.y !== "number" || Math.abs(t.y - pos.y) <= 2) && ((r.mission && r.mission.status === "active") || r.longtask || (r.buildPlan && r.buildPlan.stage === "build") || moveActIsWork(r))) return;
  if (!oscillating && !frozen) return;
  if (now - (r.lastHopAt || 0) < 8000) return; // BASICS-03残部: クールダウンは読むだけのゲート。消費は成功時のみ
  const dx = t.x - pos.x, dz = t.z - pos.z, hd = Math.hypot(dx, dz) || 1;
  const hx = pos.x + (dx / hd) * 2.5, hz = pos.z + (dz / hd) * 2.5;
  const gy = groundY(bot.dimension, hx, hz, pos.y, pos.y);
  let dest = { x: hx, y: Math.max(pos.y, gy + 1.2), z: hz };
  // BASICS-03残部: 行き先検査 (体・頭は dest.y 基準、支持は gy 基準)。安全でなければ飛ばず、何も消費しない
  if (!isSafeTeleportDest(probeFor(bot.dimension), dest, gy)) return;
  // queue3 step1 (basics-clip-audit, cycle0504): 区間検査つき統一ゲート。着地だけでなく間の列も見る。
  // go=そのまま / shift=壁の手前で止まる位置へ差し替え / hold=飛ばない (何も消費しない)。例外時は従来 dest のまま (ゲート障害で救済自体を止めない)。
  try { const gate = guardedTeleport(probeFor(bot.dimension), pos, dest, { mode: "hop" }); if (gate.action === "hold") return; if (gate.action === "shift" && gate.dest) dest = gate.dest; r.lastHopGate = { action: gate.action, why: gate.why || null, at: now }; } catch {}
  const hopped = rescueTeleport(bot, r, dest, "hop", { verifyDest: true });
  if (!hopped) return; // 失敗 (例外・無言失敗): クールダウン/履歴/stuckSec/nav目標を全て保持し次サンプルで再試行
  r.lastHopAt = now; r.watchHist = []; r.stuckSec = 0;
  try { navClearGoal(navOf(bot, r)); } catch {}
}
function setDoor(dim, cell, open) {
  try {
    const b = dim.getBlock(cell);
    if (!b) return;
    b.setPermutation(b.permutation.withState("open_bit", open));
  } catch {}
}
function updateSimDoors(bot, r, pos, goal) {
  const dim = bot.dimension;
  const opened = r.simDoors ??= new Map();
  for (const [key, door] of opened) {
    if (door.dim.id === dim.id && Math.hypot(pos.x - door.cell.x - 0.5, pos.z - door.cell.z - 0.5) < 2.4 && Math.abs(pos.y - door.cell.y) < 3) continue;
    try {
      const block = door.dim.getBlock(door.cell);
      if (block?.typeId === door.typeId) setDoor(door.dim, door.cell, false);
    } catch {}
    opened.delete(key);
  }
  if (!goal) return;
  const dx = goal.x - pos.x, dz = goal.z - pos.z;
  const length = Math.hypot(dx, dz);
  if (length <= 0.95) return;
  // 進行方向の手前だけを調べ、木製のドア・ゲートを通過できるようにする。
  for (const step of [0.75, 1.5]) {
    if (step > length) break;
    const x = Math.floor(pos.x + dx * step / length);
    const z = Math.floor(pos.z + dz * step / length);
    for (const y of [Math.floor(pos.y), Math.floor(pos.y) + 1]) {
      try {
        const cell = { x, y, z };
        const block = dim.getBlock(cell);
        if (!block || !classifyTypeId(block.typeId).doorOpenable || block.permutation.getState("open_bit") !== false) continue;
        block.setPermutation(block.permutation.withState("open_bit", true));
        opened.set(dim.id + ":" + [x, y, z].join(","), { dim, cell, typeId: block.typeId });
      } catch {}
    }
  }
}
function applyDoors(bot, res, r) {
  for (const d of res.openDoors || []) setDoor(bot.dimension, d, true);
  for (const d of res.closeDoors || []) setDoor(bot.dimension, d, false);
}
// PHASE2-STEP1A: 通常移動 (A分類) の teleport 発行入口。段1a で 3箇所 (direct/fly/nav) を集約。
// 前提検査 (liftFeet / nav の行き先検査 / flyTick の判定) は呼び出し側に残し、本関数は
// 「検査済みの次位置へ1歩進める」ことだけを担う。teleport_gate (guardedTeleport) は
// hop/place/tunnel 専用であり、通常ステップは通さない (hold/shift の意味論を持ち込まない)。
// yaw が数値のときだけ moveYaw/moveAt を記録する (ROT-SINGLE-WRITER-01: 回転自体は視線層が書く。
// teleport に rotation は渡さない)。moveStepTp は shadow カウンタ (記録のみ・判定に使わない)。
// 戻り値: 発行できたら true、teleport 例外時は false (現行どおり記録もカウンタも進めない)。
function moveStepTeleport(bot, r, dest, yaw, kind) {
  try { bot.teleport(dest); } catch { return false; }
  if (typeof yaw === "number") { r.moveYaw = yaw; r.moveAt = Date.now(); }
  if (r.excavationMove || r.tunnelExiting) {
    noteTunnelTp(r, r.excavationMove || "tunnel_return");
    return true;
  }
  if (!r.moveStepTp) r.moveStepTp = { total: 0, byKind: {}, lastAt: 0 };
  r.moveStepTp.total += 1;
  r.moveStepTp.byKind[kind] = (r.moveStepTp.byKind[kind] || 0) + 1;
  r.moveStepTp.lastAt = Date.now();
  return true;
}
// PHASE2-G4: 移動最終段のディスパッチ。既定 (ACTUATOR_MODE="teleport") では
// moveStepTeleport をそのまま呼び、挙動は従来と同一である。"velocity" 選択時は
// 変換層で速度指令を作るが、バックエンド未接続 (backend=null) の間は発行せず
// false を返して記録する (teleport へ silently に戻さない・fail-closed)。
// 変換結果は当面 r.actuatorLast への記録のみ (shadow。判定には使わない)。
const actuatorSel = selectActuator(ACTUATOR_MODE);
function createActuatorState() { return { conv: createMoveConverter({ maxSpeed: 5.6 }) }; }
function applyMoveStep(bot, r, dest, yaw, kind, meta = {}) {
  if (actuatorSel.kind !== "velocity") return moveStepTeleport(bot, r, dest, yaw, kind);
  if (!r.actuator) r.actuator = createActuatorState();
  const cmd = convertStep(r.actuator.conv, meta.prevPos || null, { pos: dest, wpArrived: !!meta.wpArrived, arrived: !!meta.arrived }, meta.dtSec ?? 0.1);
  r.actuatorLast = { kind: cmd.kind, speed: cmd.speed, rawSpeed: cmd.rawSpeed, at: Date.now() };
  if (cmd.kind !== "velocity") return cmd.kind === "snap" || cmd.kind === "arrived"; // スナップ/到着は「指令なし」が正常。移動したとは数えない
  if (!actuatorSel.backend) { if (!r.actuatorNoBackend) r.actuatorNoBackend = { total: 0, lastAt: 0 }; r.actuatorNoBackend.total += 1; r.actuatorNoBackend.lastAt = Date.now(); return false; }
  return false; // backend が差し込まれた場合の発行経路は速度接続ドラフト (段2-2) で定義する。ここでは発行しない
}
// PHASE2-STEP1B: 救出・復旧系 (C分類) の teleport 発行入口。段1b で 3箇所
// (watchdog hop / teleportNearOwnerGuarded / selfRescue relocate) を集約。
// ゲート (isSafeTeleportDest / guardedTeleport hop / placeGateDest) は呼び出し側に残し、
// 本関数は「ゲート通過済みの行き先へ発行する」ことだけを担う。通常入口 moveStepTeleport
// とは分ける (通常側は段2で速度駆動へ差し替えるが、復旧側は例外として残すため寿命が違う)。
// reason は必須: ホワイトリスト外 (未指定・未知) は発行せず false を返し、r.rescueTpBad へ
// 記録する (fail-closed。呼び出し側は従来の失敗経路へそのまま落ちる)。
// opts.dimension: 指定時は dimension 付きで発行する形 (owner 合流系)。
// opts.verifyDest: 発行後に entity.location で到達を照合する (hop の無言失敗検出。
// 照合式は従来 movementWatchdog 内の式と同一)。照合失敗は発行成功として数えない。
// rescueTp は shadow カウンタ (記録のみ・判定に使わない)。戻り値: 成功 true / 失敗 false。
const RESCUE_TP_REASONS = new Set(["hop", "owner_catchup", "owner_resummon", "owner_go_owner", "rescue_relocate"]);
function rescueTeleport(entity, r, dest, reason, opts = {}) {
  if (!RESCUE_TP_REASONS.has(reason)) {
    if (r) { if (!r.rescueTpBad) r.rescueTpBad = { total: 0, lastReason: null, lastAt: 0 }; r.rescueTpBad.total += 1; r.rescueTpBad.lastReason = typeof reason === "string" ? reason : null; r.rescueTpBad.lastAt = Date.now(); }
    return false;
  }
  try { if (opts && opts.dimension) entity.teleport(dest, { dimension: opts.dimension }); else entity.teleport(dest); } catch { return false; }
  if (opts && opts.verifyDest) { const nl = entity.location; if (!nl || Math.hypot(nl.x - dest.x, nl.z - dest.z) >= 1.0 || Math.abs(nl.y - dest.y) >= 2.0) return false; }
  if (r) { if (!r.rescueTp) r.rescueTp = { total: 0, byReason: {}, lastAt: 0, lastReason: null }; r.rescueTp.total += 1; r.rescueTp.byReason[reason] = (r.rescueTp.byReason[reason] || 0) + 1; r.rescueTp.lastAt = Date.now(); r.rescueTp.lastReason = reason; }
  return true;
}
// PHASE2-STEP1C: B分類 (tunnel系) teleport への理由ラベル付け。段1c で 3箇所
// (exitTunnelIfNeeded 帰路 / tickTunnel 前進 / tickBranchMine 螺旋前進) へ記録だけを足す。
// 発行方式は変えない (bot.teleport の呼び出し・try/catch・後続処理は呼び出し側に残す):
// B を速度化するかは段3の実測後判断であり、この段は「数えられる形」にするに留める。
// tunnel ゲート (tunnelGateDest) も呼び出し側に残し、hold 時は teleport 行へ到達しない
// ため本関数も呼ばれない。呼び出しは各 teleport の成功直後 (同一 try 内・teleport の後)
// に置くため、例外時は数えない (段1a の「発行成功」と定義を揃える)。
// tunnelTp は shadow カウンタ (記録のみ・判定に使わない)。未知ラベルは発行を止めず
// tunnelTpBad へ記録する (ラベル付けの段で挙動を変えない。段1b の fail-closed とは違う)。
const TUNNEL_TP_REASONS = new Set(["tunnel_return", "tunnel_advance", "branch_advance", "pit_return", "surface_exit"]);
function noteTunnelTp(r, reason) {
  try {
    if (!r) return;
    if (!TUNNEL_TP_REASONS.has(reason)) { if (!r.tunnelTpBad) r.tunnelTpBad = { total: 0, lastReason: null, lastAt: 0 }; r.tunnelTpBad.total += 1; r.tunnelTpBad.lastReason = typeof reason === "string" ? reason : null; r.tunnelTpBad.lastAt = Date.now(); return; }
    if (!r.tunnelTp) r.tunnelTp = { total: 0, byReason: {}, lastAt: 0, lastReason: null };
    r.tunnelTp.total += 1; r.tunnelTp.byReason[reason] = (r.tunnelTp.byReason[reason] || 0) + 1; r.tunnelTp.lastAt = Date.now(); r.tunnelTp.lastReason = reason;
  } catch {}
}
// 現行方式の直接移動（nav のフォールバックとして温存）
function moveDirect(bot, r) {
  if (!r.target) return;
  const p = bot.location; const t = r.target;
  const dx = t.x - p.x, dz = t.z - p.z; const hd = Math.hypot(dx, dz);
  let nx = p.x, nz = p.z;
  if (hd > 0.5) { const step = Math.min(0.85, hd); nx = p.x + (dx / hd) * step; nz = p.z + (dz / hd) * step; }
  const ngy = groundY(bot.dimension, nx, nz, p.y, p.y);
  const ny = Math.max(Math.min(ngy, p.y + 1.25), p.y - 2.5);
  // v0.4.66/69: 足元が固ければ上面へ持ち上げ、それでも体・目が入らないなら動かない (岩の中へのテレポート＝窒息を防ぐ)
  let liftedY = ny; try { const lf = liftFeet(bot.dimension, { x: nx, y: ny, z: nz }); if (!lf || lf.y > p.y + 1.25) { r.stuckSec += 0.1; r.lastPos = { ...p }; return; } liftedY = lf.y; } catch {}
  moveStepTeleport(bot, r, { x: nx, y: liftedY, z: nz }, hd > 0.5 ? yawToward(dx, dz) : null, "direct"); // ROT-SINGLE-WRITER-01 (v0.5.268): 回転は視線層 (applyGaze) が単独で書く。移動側は希望ヨー (moveYaw) を記録するだけ
  // ハマり検出
  if (r.lastPos && Math.hypot(p.x - r.lastPos.x, p.z - r.lastPos.z) < 0.05 && mainStuckCounts((typeof t.y === "number" ? Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z) : hd), r.moveAct, r.navPartial)) r.stuckSec += 0.1; else r.stuckSec = 0; // queue0-A bug1 (cycle1728): 3D distance / NAV-RADIUS-BRAINACT-01 R4 (cyc2499): direct 降格後も partial が立っている間は ≦1.4 静止を数える
  r.lastPos = { ...p };
}


// ---------- v0.4.68: 埋まり防止・邪魔なブロックの除去・安全な瞬間移動 ----------
// 体が入るマス: 足・胴・目 (足 +1.62)。目の高さは端数で 2 マス上になる
function bodyCells(loc) {
  const x = Math.floor(loc.x), z = Math.floor(loc.z), ys = [...new Set([Math.floor(loc.y), Math.floor(loc.y + 1), Math.floor(loc.y + 1.62)])];
  return ys.map((y) => ({ x, y, z }));
}
function solidAt(dim, c) { try { const b = dim.getBlock(c); return !!b && solidOfTypeId(b.typeId) && !b.isLiquid; } catch { return false; } }
// 体・目が入り、溶岩でない場所を loc の近くから探す (上方向を優先)。見つからなければ null
function safeSpotNear(dim, loc, opts = {}) {
  const bx = Math.floor(loc.x), by = Math.floor(loc.y), bz = Math.floor(loc.z);
  const offs = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];
  const dys = opts.upFirst ? [0, 1, 2, 3, 4, 5, 6, 7, 8, -1] : [0, 1, -1, 2, 3, -2, 4];
  for (const dy of dys) for (const [dx, dz] of offs) {
    const x = bx + dx, y = by + dy, z = bz + dz;
    let ok = true;
    for (const c of bodyCells({ x: x + 0.5, y, z: z + 0.5 })) { try { const b = dim.getBlock(c); if (!b || (solidOfTypeId(b.typeId) && !b.isLiquid) || b.typeId.includes("lava") || /fire|cactus|sweet_berry|powder_snow/.test(b.typeId)) { ok = false; break; } } catch { ok = false; break; } }
    if (ok) return { x: x + 0.5, y, z: z + 0.5 };
  }
  return null;
}
// queue3 step2 (basics-clip-audit §4-2, cycle0517): フォールバック3件 (catchup/召喚/go_owner) + spawn の place 共通化。
// 位置設定は単一ゲート (teleport_gate) を通す。候補を順に place モードで検査し go/shift のときだけ置く。
// 最終候補は主人の位置そのもの (ブロック的には定義上空いている)。全候補 hold なら置かない
// (現位置維持。次 tick / 次回呼び出しで再試行する)。従来の無検査フォールバック (|| behind / || want) は廃止。
function placeGateDest(dim, from, want) {
  try {
    const gate = guardedTeleport(probeFor(dim), from || want, want, { mode: "place" });
    if ((gate.action === "go" || gate.action === "shift") && gate.dest) return { dest: gate.dest, action: gate.action };
    return { dest: null, action: "hold", why: gate.why || null };
  } catch { return { dest: null, action: "hold", why: "gate_error" }; }
}
function teleportNearOwnerGuarded(entity, r, dim, want, ownerLoc, reason) {
  const cands = [];
  const push = (v) => { if (v && !cands.some((c) => c.x === v.x && c.y === v.y && c.z === v.z)) cands.push(v); };
  push(safeSpotNear(dim, want)); push(ownerLoc ? safeSpotNear(dim, ownerLoc) : null); push(want); push(ownerLoc ? { ...ownerLoc } : null);
  for (const c of cands) {
    const g = placeGateDest(dim, entity.location, c);
    if (r) r.lastPlaceGate = { action: g.action, why: g.why || null, at: Date.now() };
    if (g.dest) { if (rescueTeleport(entity, r, g.dest, reason, { dimension: dim })) return true; } // cycle1400 a20 S-2: 1候補目の例外で諦めず次の候補を試す
  }
  return false;
}
// queue3 step3 (basics-clip-audit §4-3 + basics-suffocate guardedStepTeleport 統合, cycle0543):
// 坑道の前進/帰路テレポートは tunnel ゲートを通す。掘れる自然ブロックは外から掘ってから入る。
// hold のときは入らない (呼び出し側は前進なら steps を進めず、帰路なら step を消費しない)。
function tunnelGateDest(bot, r, dest) {
  try {
    const dim = bot.dimension;
    const canDig = (cell) => { try { const b = dim.getBlock(cell); return !!b && canBreakForPath(bot, cell, b); } catch { return false; } };
    const gate = guardedTeleport(probeFor(dim), bot.location, dest, { mode: "tunnel", canDig });
    if (gate.action === "dig" && gate.cells) {
      let dug = true;
      for (const c of gate.cells) if (!breakForPath(bot, r, c, { via: "tunnel" })) { dug = false; break; }
      if (!dug) { const lh = r.lastDigHold; if (lh && lh.why === "body_breaking" && Date.now() - (lh.at || 0) <= 2000 && gate.cells.some((c) => lh.loc && lh.loc.x === c.x && lh.loc.y === c.y && lh.loc.z === c.z)) { r.lastTunnelGate = { action: "digging", why: "body_breaking", at: Date.now() }; return { dest: null, action: "digging" }; } /* v0.5.326 §1: 身体が壊している最中は「壊せなかった」(hold) ではなく掘削中。旧形はこれを待機として数え、30 秒で leg を畳んでいた */ r.lastTunnelGate = { action: "hold", why: "dig_failed", at: Date.now() }; return { dest: null, action: "hold" }; }
      r.lastTunnelGate = { action: "go", why: "dug", at: Date.now() };
      return { dest: gate.dest, action: "go" };
    }
    r.lastTunnelGate = { action: gate.action, why: gate.why || null, at: Date.now() };
    if (gate.action === "go" && gate.dest) return { dest: gate.dest, action: "go" };
    return { dest: null, action: "hold" };
  } catch { return { dest: null, action: "hold" }; }
}
function placeSpawnDest(dim, ownerLoc, want) {
  const cands = [];
  const push = (v) => { if (v && !cands.some((c) => c.x === v.x && c.y === v.y && c.z === v.z)) cands.push(v); };
  push(safeSpotNear(dim, want)); push(want); push(ownerLoc ? { ...ownerLoc } : null);
  for (const c of cands) { const g = placeGateDest(dim, ownerLoc, c); if (g.dest) return g.dest; }
  return null; // cycle0922 FC-13: 全候補 hold なら無検査の主人位置へ spawn せず見送る (呼び出し側が再試行する)
}
// 通り道の邪魔になっている自然のブロックを壊す。人工物・入れ物・岩盤・人工物の隣は壊さない (プレイヤーの建物を守る)
function pathBlockDrop(id) {
  if (/_leaves$/.test(id) || /^minecraft:(short_grass|tall_grass|fern|large_fern|vine|snow_layer|dead_bush)$/.test(id)) return null;
  for (const [re, item, n] of ORE_DROPS) if (re.test(id)) return [item, n];
  if (id === "minecraft:grass_block" || id === "minecraft:mycelium" || id === "minecraft:podzol" || id === "minecraft:dirt_path") return ["minecraft:dirt", 1];
  if (id === "minecraft:stone") return ["minecraft:cobblestone", 1];
  if (id === "minecraft:deepslate") return ["minecraft:cobbled_deepslate", 1];
  return [id, 1];
}
function canBreakForPath(bot, c, b) {
  const id = b.typeId;
  if (id === "minecraft:air" || b.isLiquid || id === "minecraft:bedrock" || id.includes("lava")) return false;
  if (isArtificialId(id) || isContainerBlock(id)) return false;
  if (structureGuard(bot.dimension, c)) return false;
  if (requiredPickLevel(id) > bestPickLevel(bot)) return false;
  if (lavaNear(bot.dimension, c)) return false;
  return true;
}
function breakForPath(bot, r, c, opts = {}) {
  let b = null; try { b = bot.dimension.getBlock(c); } catch {}
  if (!b || !canBreakForPath(bot, c, b)) return false;
  // forbids 直前ゲート (cyc2003 A17-D2): 経路掘り・救済・坑道の即時破壊も tickWork と同じ
  // 純粋核で fail-closed に照合する (従来は canBreakForPath と到達ゲートだけで素通りしていた)。
  try {
    let fbBlocked = false;
    try { fbBlocked = isForbiddenWorkTarget(r.sessionForbids, b.typeId, dropOfWorkTarget) === true; } catch { fbBlocked = true; }
    if (fbBlocked) { try { r.lastBreak = { act: "BREAK", ok: false, reason: "FORBIDDEN", item: b.typeId, at: Date.now() }; commitLastAction(r, r.lastBreak); } catch {} return false; }
  } catch { return false; }
  // 要望バッチA (v0.4.88): 経路掘り・救済・坑道 dig にも到達ゲートを通す。dig_first は遮蔽側を深さ1だけ先に掘る
  try {
    const eye2 = { x: bot.location.x, y: bot.location.y + 1.6, z: bot.location.z };
    const g2 = evaluateDig(digBlockAt(bot), eye2, c, { reach: WORK_REACH, feetCell: { x: Math.floor(bot.location.x), y: Math.floor(bot.location.y), z: Math.floor(bot.location.z) }, via: opts.via || "path" });
    if (g2.action === "hold") { try { r.lastDigHold = { why: g2.why, loc: { ...c }, at: Date.now() }; } catch {} return false; }
    if (g2.action === "dig_first") { if ((opts._depth || 0) >= 1) return false; return breakForPath(bot, r, g2.cell, { via: opts.via || "path", _depth: (opts._depth || 0) + 1 }); }
  } catch { try { r.lastDigHold = { why: "gate_error", loc: { ...c }, at: Date.now() }; } catch {} return false; } // 要望バッチA GAP-2 (cycle0821): ゲート例外時は fail-closed (掘らずに false)
  const id = b.typeId;
  const viaBodyP = (typeof bodyBreakAt === "function") ? bodyBreakAt(bot, r, c, id) : "legacy"; if (viaBodyP === "pending") { try { r.lastDigHold = { why: "body_breaking", loc: { ...c }, at: Date.now() }; } catch {} return false; } if (viaBodyP !== "done") { try { b.setType("minecraft:air"); } catch (err) { noteFail(bot, "path:break_failed", err); return false; } try { wearToolFor(bot, null, r, id); } catch {} } // TOOL-WEAR-01 (v0.5.305)
  try { sfxDigBreak(bot.dimension, { x: c.x + 0.5, y: c.y + 0.5, z: c.z + 0.5 }, id); } catch {} // cycle1807 (lize-sound DESIGN §6.2 #3): 経路掘り・救済・坑道の破壊音 (tickWork とは排他経路のため二重音なし・実機確認待ち)
  const drop = viaBodyP === "done" ? null : pathBlockDrop(id);
  if (drop) { try { const cont = invOf(bot); const rest = cont ? cont.addItem(new ItemStack(drop[0], drop[1])) : new ItemStack(drop[0], drop[1]); if (rest) bot.dimension.spawnItem(rest, bot.location); } catch {} }
  try { r.lastBreak = { act: "BREAK", ok: true, reason: "PATH", item: id, gained: drop ? drop[1] : 0, at: Date.now() }; commitLastAction(r, r.lastBreak); } catch {}
  return true;
}
const PATH_DIG_TICKS = (id) => /_leaves$|grass|snow|vine|fern/.test(id) ? 1 : /dirt|sand|gravel|clay|mud|podzol|mycelium/.test(id) ? 2 : /deepslate|obsidian/.test(id) ? 6 : 4; // 移動ループ (2tick) 何回ぶんで壊すか
// v0.4.69: 移動先の足元が固いブロックなら、その上面まで持ち上げる。持ち上げても体・目が入らないなら null (移動しない)。
// 地上の経路移動は区間の高さを直線で補間するため、1 段上がる時に後半ずっと下半身がブロックに入ったまま滑っていた
function liftFeet(dim, dest) {
  let y = dest.y;
  const bx = Math.floor(dest.x), bz = Math.floor(dest.z);
  for (let k = 0; k < 2; k++) { const fy = Math.floor(y); if (solidAt(dim, { x: bx, y: fy, z: bz })) y = fy + 1; else break; }
  for (const c of bodyCells({ x: dest.x, y, z: dest.z })) if (solidAt(dim, c)) return null;
  return { ...dest, y };
}
// 埋まっていたら脱出する: 自然のブロックなら掘って消す。壊せないもの (人工物・岩盤) なら近くの空いた場所へ移る
// 窒息救済V2 (キュー5, basics-suffocate DESIGN): 落下ブロック埋没/再充填の兆候では掘るより先に横へ逃げる
const FALLING_BLOCK_IDS = new Set(["minecraft:sand","minecraft:red_sand","minecraft:suspicious_sand","minecraft:gravel","minecraft:suspicious_gravel","minecraft:white_concrete_powder","minecraft:orange_concrete_powder","minecraft:magenta_concrete_powder","minecraft:light_blue_concrete_powder","minecraft:yellow_concrete_powder","minecraft:lime_concrete_powder","minecraft:pink_concrete_powder","minecraft:gray_concrete_powder","minecraft:light_gray_concrete_powder","minecraft:cyan_concrete_powder","minecraft:purple_concrete_powder","minecraft:blue_concrete_powder","minecraft:brown_concrete_powder","minecraft:green_concrete_powder","minecraft:red_concrete_powder","minecraft:black_concrete_powder"]);
function safeSpotWide(dim, loc) {
  const bx = Math.floor(loc.x), by = Math.floor(loc.y), bz = Math.floor(loc.z);
  const cellSafe = (x, y, z) => { try { const b = dim.getBlock({ x, y, z }); if (!b) return false; if (solidOfTypeId(b.typeId) && !b.isLiquid) return false; if (b.typeId.includes("lava")) return false; if (/fire|cactus|sweet_berry|powder_snow/.test(b.typeId)) return false; return true; } catch { return false; } };
  const spotOk = (x, y, z) => {
    for (const c of bodyCells({ x: x + 0.5, y, z: z + 0.5 })) if (!cellSafe(c.x, c.y, c.z)) return false;
    try { const above = dim.getBlock({ x, y: Math.floor(y + 1.62) + 1, z }); if (above && FALLING_BLOCK_IDS.has(above.typeId)) return false; } catch { return false; }
    return true;
  };
  const dys = [0, 1, -1, 2, -2, 3, 4, 5, 6, 7, 8];
  for (const dy of dys) for (let ring = 1; ring <= 4; ring++) for (let dx = -ring; dx <= ring; dx++) for (let dz = -ring; dz <= ring; dz++) {
    if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
    const x = bx + dx, y = by + dy, z = bz + dz;
    if (spotOk(x, y, z)) return { x: x + 0.5, y, z: z + 0.5 };
  }
  return null;
}
function selfRescue(bot, r) {
  const dim = bot.dimension;
  const stuck = bodyCells(bot.location).filter((c) => solidAt(dim, c));
  if (!stuck.length) {
    // キュー4 R4-1 (cycle1518-a01): crown (足+2・teleport_gate Tier2 と同一定義) 単独の塞がりは bodyCells (足・胴・目) に含まれず盲点だった。応答は葉限定・掘削のみ・移転なし。別の移動 tick でも同じセルが残る場合だけ掘り (r.crownSeen)、一過性の重なりでは発動しない。カウンタは rescueCount と分ける
    try {
      const crownCell = { x: Math.floor(bot.location.x), y: Math.floor(bot.location.y) + 2, z: Math.floor(bot.location.z) };
      let cb = null; try { cb = dim.getBlock(crownCell); } catch {}
      if (cb && /_leaves$/.test(cb.typeId) && solidAt(dim, crownCell)) {
        const key = `${crownCell.x},${crownCell.y},${crownCell.z}`;
        if (r.crownSeen === key) { if (breakForPath(bot, r, crownCell, { via: "rescue" })) { r.crownClearCount = (r.crownClearCount || 0) + 1; r.crownSeen = null; } }
        else r.crownSeen = key;
      } else r.crownSeen = null;
    } catch {}
    r.rescueNoSpot = null; r.rescueBackoffUntil = 0; if (r._rsqBroken) { const now = tick; for (const [k, t] of r._rsqBroken) if (now - t > 8) r._rsqBroken.delete(k); } return false; }
  // 基礎 rescue:no_spot 無出口是正 (cycle1421, a03実測): 脱出不能が続く間は試行を5秒に1回へ間引き、API消費と失敗記録の氾濫を止める (出口は下の exhausted 遷移)
  if (r.rescueBackoffUntil && Date.now() < r.rescueBackoffUntil && r._rescueLastTry && Date.now() - r._rescueLastTry < 5000) return true;
  r._rescueLastTry = Date.now();
  if (!r._rsqBroken) r._rsqBroken = new Map();
  const now = tick;
  const isColumnRisk = stuck.some((c) => { let b = null; try { b = dim.getBlock(c); } catch {} if (b && FALLING_BLOCK_IDS.has(b.typeId)) return true; const last = r._rsqBroken.get(`${c.x},${c.y},${c.z}`); return last !== undefined && now - last <= 8; });
  const relocate = () => { const spot = safeSpotWide(dim, bot.location) || safeSpotNear(dim, bot.location, { upFirst: true }); if (!spot) return false; const g = placeGateDest(dim, bot.location, spot); if (!g.dest) return false; if (!rescueTeleport(bot, r, g.dest, "rescue_relocate")) return false; r.rescueCount = (r.rescueCount || 0) + 1; r.lastRescue = { via: "wide", at: now }; return true; }; // キュー4 R4-2 (cycle1518-a01): 移転先を place モード (crown hard) の共通ゲートへ通す。従来は無検査で crown の塞がった場所へ入れた。teleport 例外時は成功扱いせず掘削/no_spot 経路へ落とす
  if (isColumnRisk && relocate()) { r.rescueNoSpot = null; r.rescueBackoffUntil = 0; return true; }
  let freed = true;
  for (const c of stuck) { if (!breakForPath(bot, r, c, { via: "rescue" })) { freed = false; break; } r._rsqBroken.set(`${c.x},${c.y},${c.z}`, now); }
  if (!freed) {
    if (!relocate()) {
      noteFail(bot, "rescue:no_spot", new Error(JSON.stringify(stuck[0])));
      // 基礎 rescue:no_spot 無出口是正 (cycle1421): 従来は記録だけで状態が進まず2tickごとに無制限に再突入していた。
      // 30秒継続で exhausted へ遷移し、主人へ1回だけ知らせて120秒のバックオフへ入る (branchmine exhausted の作法)
      const nowMs = Date.now();
      if (!r.rescueNoSpot) r.rescueNoSpot = { since: nowMs, noted: false };
      if (nowMs - r.rescueNoSpot.since >= 30000 && !r.rescueNoSpot.noted) {
        r.rescueNoSpot.noted = true; r.rescueBackoffUntil = nowMs + 120000;
        noteFail(bot, "rescue:no_spot_exhausted", new Error(JSON.stringify(stuck[0])));
        try { const ow = getPlayer(dp(bot, "cb_owner", "")); if (ow) say(ow, bot, "埋まってしまい、自分では脱出できません。周囲を空けてください", true); } catch {}
      } else if (r.rescueNoSpot.noted && nowMs >= (r.rescueBackoffUntil || 0)) {
        // 到達可能性監査是正 (cycle0403-a06 実測): 従来は再武装条件が !noted に閉じ、バックオフ失効後は間引きも再通知も二度と起きない無出口だった。失効後も埋没が続くなら周期的に再通知+再バックオフする
        r.rescueNoSpot.cycles = (r.rescueNoSpot.cycles || 0) + 1; r.rescueBackoffUntil = nowMs + 120000;
        noteFail(bot, "rescue:no_spot_exhausted", new Error(JSON.stringify(stuck[0])));
        try { const ow = getPlayer(dp(bot, "cb_owner", "")); if (ow) say(ow, bot, "埋まってしまい、自分では脱出できません。周囲を空けてください", true); } catch {}
      }
    }
    return true;
  }
  r.rescueNoSpot = null; r.rescueBackoffUntil = 0;
  r.rescueCount = (r.rescueCount || 0) + 1;
  return true;
}
// 指示の実行中、進む先が自然のブロックで塞がっていて進めないなら、それを掘って進む
function clearPathAhead(bot, r, blocked) {
  if (!blocked || !r.target) return;
  const workAct = moveActIsWork(r); // S1 (cycle2036): syncFlyGoal の interact 判定と許可集合を一致させる (回収/納品/入庫でも掘進救済が届くように)。式は movementWatchdog と共有 (FOLLOW-RESCUE-BLIND-01 (a2))
  if (!((r.mission && r.mission.status === "active") || r.longtask || (r.buildPlan && r.buildPlan.stage === "build") || workAct)) { r.clearDig = null; return; } // 追従中はプレイヤーの周りを掘らない // BLD-06 (cycle1133): 建築中も掘進できるよう build 段階を許可 (掘否は canBreakForPath+dig_gate が担う)
  const p = bot.location, t = r.target;
  const dx = t.x - p.x, dz = t.z - p.z, dy = t.y - p.y, hd = Math.hypot(dx, dz);
  if (Math.hypot(hd, dy) < 1.5) return;
  if (r.tunnelPath && r.tunnelPath.length && Math.hypot(hd, dy) > 6) return; // 地下から遠くへ行く時は、横に掘り進まずに掘ってきた道で地上へ戻る
  const cand = [];
  if (hd > 0.6) {
    const nx = Math.floor(p.x + (dx / hd) * 0.9), nz = Math.floor(p.z + (dz / hd) * 0.9);
    if (nx !== Math.floor(p.x) || nz !== Math.floor(p.z)) for (const c of bodyCells({ x: nx + 0.5, y: p.y + Math.max(-1, Math.min(1, dy)) * 0.35, z: nz + 0.5 })) cand.push(c);
  }
  if (dy < -1 && hd < 1.5) cand.push({ x: Math.floor(p.x), y: Math.floor(p.y) - 1, z: Math.floor(p.z) });   // 真下へ
  if (dy > 1 && hd < 1.5) cand.push({ x: Math.floor(p.x), y: Math.floor(p.y + 1.62) + 1, z: Math.floor(p.z) }); // 真上へ
  const dim = bot.dimension;
  for (const c of cand) {
    let b = null; try { b = dim.getBlock(c); } catch {}
    if (!b || !solidOfTypeId(b.typeId) || b.isLiquid) continue;
    if (!canBreakForPath(bot, c, b)) { r.clearDig = null; return; } // 壊してはいけない物: 掘らずに既存の回避・見切りに任せる
    const key = `${c.x},${c.y},${c.z}`;
    if (!r.clearDig || r.clearDig.key !== key) r.clearDig = { key, left: PATH_DIG_TICKS(b.typeId) };
    if (--r.clearDig.left <= 0) { breakForPath(bot, r, c, { via: "path" }); r.clearDig = null; r.stuckSec = 0; }
    return;
  }
}
// v0.4.70: 体 (模擬プレイヤー) の管理
const bodies = createBodyManager(mcGametest, mcServer, { noteFail: (bot, where, err) => noteFail(bot, where, err) });
if (!bodies.available) console.warn("[LIZE] SIMMOVE unavailable. Surface movement stopped. Enable Beta APIs.");
system.run(() => bodies.cleanup());
system.runInterval(() => bodies.cleanup(), 100);

system.afterEvents.scriptEventReceive.subscribe(({ id, message }) => {
  if (id === "lize:simmove_range") {
    const direction = new Map([["+x", [1, 0]], ["-x", [-1, 0]], ["+z", [0, 1]], ["-z", [0, -1]]]).get(message.trim());
    const active = [...bots.values()].filter((r) => r.body);
    let result = { error: "Specify +x, -x, +z or -z with exactly one live body" };
    if (direction && active.length === 1) {
      try { result = bodies.measureRange(active[0].body, ...direction); }
      catch (err) { result = { error: String(err) }; }
    }
    console.warn("[LIZE SIMMOVE RANGE] " + JSON.stringify({ direction: message, segmentLength: BODY.SEGMENT_LENGTH, ...result }));
    return;
  }
  if (id !== "lize:simmove_stats") return;
  const results = [];
  for (const [botId, r] of bots) {
    results.push({
      botId,
      move: r.simMove ?? null,
      navigation: r.simMoveStats ?? null,
      bodyTeleportSurface: 0,
      bodyTeleportExcavation: r.bodyDigTp ?? { total: 0, byReason: {} },
      legacyMoveTeleport: r.moveStepTp?.total ?? 0,
      modelTeleportExcavation: r.tunnelTp ?? null,
      modelTeleportRescue: r.rescueTp ?? null, bodyActions: r.bodyActionStats ?? null, bodyExcavationWalk: r.bodyExcWalk ?? null, bodyFallback: r.bodyFallback ?? null, // B1 (v0.5.320 後半)
    });
  }
  console.warn("[LIZE SIMMOVE] " + JSON.stringify({ nonce: message, tick: system.currentTick, available: bodies.available, segmentLength: BODY.SEGMENT_LENGTH, results }));
});
// ---------- メインループ ----------
system.runInterval(() => {
  tick++;
  // 移動（2tickごと）: 既定はホバー飛行（fly）。fly が ground を返した時だけ nav/direct。
  for (const [id, r] of bots) {
    let bot = null; try { bot = world.getEntity(id); } catch {}
    if (!bot) { if (r.structureBoat) stopExplorationBoat(r.structureBoat); try { if (r.wmem && r.wmem.dirty) r.wmem.save(); } catch {} try { bodies.release(r); } catch {} bots.delete(id); continue; } // v0.4.56 (外部レビュー指摘5): 消去前に未保存の世界記憶を書く
    // 作り込み POLISH-SND-SWIM-01 (cycle0731): 入水/出水の遷移でのみ水音を鳴らす (sfxSplash 実配線、表示層のみ・実機確認待ち)
    try { const inW = !!bot.isInWater; if (r._wasInWater !== undefined && inW !== r._wasInWater) { try { sfxSplash(bot.dimension, bot.location); } catch {} } r._wasInWater = inW; } catch {} try { if (typeof tickAnimState === "function") tickAnimState(bot, r); } catch {} // ANIM-01: 見た目の動き (歩き・腕振り) の状態を書く
    // 作り込み POLISH-SND-STEP-01 (v0.4.89): 移動中の足音を足元素材で鳴らす (sfxStep 実配線、350ms間引き、表示層のみ)
    try { const lp = r._stepSfxPos; const cp = bot.location; if (lp && Math.hypot(cp.x - lp.x, cp.z - lp.z) >= 0.4) { const nowMs = Date.now(); if (!r._stepSfxAt || nowMs - r._stepSfxAt >= 350) { const below = bot.dimension.getBlock({ x: Math.floor(cp.x), y: Math.floor(cp.y - 0.5), z: Math.floor(cp.z) }); if (below && solidOfTypeId(below.typeId)) { if (sfxStep(bot.dimension, { x: cp.x, y: cp.y, z: cp.z }, below.typeId, { medium: !!bot.isInWater ? "water" : null })) r._stepSfxAt = nowMs; } } } r._stepSfxPos = { x: cp.x, y: cp.y, z: cp.z }; } catch {} // POLISH-SND-ENV-01 (cycle1234): 水中では足音を鈍くする (medium は SWIM-01 で既読の isInWater 由来、追加の API 呼び出しなし、表示層のみ・実機確認待ち)
    // 作り込み POLISH-SND-HURT-01 (cycle0942): 被弾音の実配線。sfxHurt は定義済みだが未配線だった。HP低下の辺でのみ鳴らす (表示層のみ・実機確認待ち)
    try { if (!r.sfxState) r.sfxState = createSfxState(); const hpNow = hpOf(bot); if (typeof r._sfxPrevHp === "number" && hpNow.cur < r._sfxPrevHp - 0.01) { try { sfxHurt(r.sfxState, bot.dimension, bot.location, Date.now()); } catch {} } r._sfxPrevHp = hpNow.cur; } catch {}
    // 作り込み POLISH-SND-LAND-01 (cycle0942): 着地音の実配線。sfxLand は定義済みだが未配線だった。selfFalling (supplySelfFalling) の真→偽の辺で、落下距離2以上なら足元素材の step 音を強めに鳴らす (表示層のみ・実機確認待ち)
    // 作り込み POLISH-FX-ENVRESIDUE-01 (cycle0942): 環境残留表現の状態機械を配線。出水/粉雪脱出の辺から減衰プロファイルで残留を出す。パーティクルIDは未照合 (profile の particleId=null) のため現時点では r.lastResidue への記録のみで、照合済みIDが入った媒体から実表示が始まる (虚偽の見た目を作らない)。表示層のみ・実機確認待ち
    try { const insideRes = bot.isInWater ? "water" : ((r.lastCtx && r.lastCtx.x && r.lastCtx.x.selfFreezing) ? "powder_snow" : null); if (!r.residueState) r.residueState = createResidueState(); const rtRes = residueTick(r.residueState, insideRes, Date.now()); r.residueState = rtRes.state; if (rtRes.emit) { r.lastResidue = { medium: rtRes.medium, particle: rtRes.particleId, at: Date.now() }; if (rtRes.particleId) { try { emitResidueParticle(bot.dimension, bot.location, rtRes.medium); } catch {} } } } catch {}
    try { if (!r.breathColdState) r.breathColdState = { lastFiredAtMs: null, nextDueAtMs: null, coldSinceMs: null, fireCount: 0, wasEligible: false }; const bx = r.lastCtx?.x; const firedB = noteBreathCold(r.breathColdState, { cold: bx?.biome === "snow", inPowderSnow: bx?.selfFreezing === true, inWater: !!bot.isInWater, dimension: (() => { try { return bot.dimension.id; } catch { return null; } })(), danger: !!((r.lastCtx?.danger?.safetyCount ?? 0) > 0), falling: r.selfFalling === true, nowMs: Date.now() }); if (firedB) r.lastBreathCold = { at: Date.now(), count: r.breathColdState.fireCount }; } catch {} // POLISH-FX-BREATHCOLD-01 (cycle1343): 寒冷地で約4秒周期に発火を記録のみ (粒子ID未照合のため spawnParticle は呼ばない、ENVRESIDUE と同方式・実機確認待ち)
    try { const fallingNow = !!(r.lastCtx && r.lastCtx.x && r.lastCtx.x.selfFalling); if (fallingNow) { if (typeof r.selfFallPeakY === "number") r._landPeakY = r.selfFallPeakY; } else if (r._landFalling) { const peak = (typeof r._landPeakY === "number") ? r._landPeakY : bot.location.y; if (peak - bot.location.y >= 2) { const below2 = bot.dimension.getBlock({ x: Math.floor(bot.location.x), y: Math.floor(bot.location.y - 0.5), z: Math.floor(bot.location.z) }); if (below2 && solidOfTypeId(below2.typeId)) { try { sfxLand(bot.dimension, bot.location, below2.typeId); } catch {} } } r._landPeakY = null; } r._landFalling = fallingNow; } catch {}
    const excavation = r.excavationMove || (r.tunnelExiting ? "tunnel_return" : null); if (r.bodyBreak) { try { bodies.superviseBreak(bot, r, { now: system.currentTick, container: invOf(bot), typeIdAt: (l) => bot.dimension.getBlock(l)?.typeId ?? null, wanted: (l) => (typeof bodyBreakWanted === "function") && bodyBreakWanted(r, l) }); } catch {} } /* v0.5.322: 破壊の完了・時間切れ・置き去りを移動の経路に依らず毎回判定 */ if (r.digUp?.pillar && (r.waterExit || r.liquidEscape)) r.digUp.pillar = null; if (r.digUp?.pillar && typeof tickRecoveryPillar === "function") { try { tickRecoveryPillar(bot,r); bodies.syncRecoveryPose(bot,r); } catch {} continue; } if (r.excWalk && (r.waterExit || r.liquidEscape)) { r.excWalk = null; try { r.body?.sim?.stopMoving(); if (r.body) r.body.walk = null; } catch {} } if (r.excWalk && typeof tickExcWalk === "function") { let consumedW = false; try { consumedW = tickExcWalk(bot, r); } catch {} if (consumedW) continue; }
    if (r.caveReturnMove || r.woodReachMove || (r.digUp?.why === "exit_hold" && !r.liquidEscape)) continue; if ((!excavation || (typeof excavationByBody === "function" && excavationByBody(r))) && !(typeof simLegacyHold === "function" && simLegacyHold(bot, r))) { // v0.5.325 §6: 身体が作れない間は旧経路で動く / B1 (v0.5.320 後半): 掘削・坑道中の移動も身体が歩く
      const previous = r.simMove?.status;
      let status = "blocked";
      try {
        status = bodies.tick(bot, r, {
          now: system.currentTick,
          probe: probeFor(bot.dimension),
          doors: updateSimDoors,
          container: invOf(bot), solid: simSolidFor(bot.dimension), liquid: (x, y, z) => cellLiquidAt(bot.dimension, x, y, z) === true, /* v0.5.351 §1: 浮上補助の頭の水判定 */ pitDig: r.structureRun ? undefined : simPitDig, typeIdAt: (l) => bot.dimension.getBlock(l)?.typeId ?? null, holdGiveUp: !excavation && !r.work && !r.mission && !r.longtask && !r.mineLeg && !r.advisorRun && !r.structureRun && !r.returnLatch, // v0.5.326 §2: 見切りの保持は主人への追従の間だけ / A1 (v0.5.320): 穴からの階段掘り / v0.5.322: 破壊の監督用
        });
      } catch (err) {
        if (r.simMove?.reason !== "api_error") noteFail(bot, "simmove:api_error", err);
        bodies.release(r);
        r.simSpawnRetryAt = system.currentTick + 100;
        r.simMove = { status: "blocked", reason: "api_error" };
      }
      r.flyMode = "ground";
      r.navMode = "sim";
      if (typeof noteSimHealth === "function") noteSimHealth(bot, r, status); r.navPartial = status === "blocked"; if (status === "blocked" && r.simMove?.reason === "unreachable") { try { if (excavation) { r.excBodyOffUntil = system.currentTick + 600; noteFail(bot, "excavation:legacy_fallback", new Error(`${excavation} unreachable`)); } else if (!r.structureRun) simGiveUpSay(bot, r); } catch {} } // A3 (v0.5.320): 見切りは理由を述べる
      r.stuckSec = r.navPartial ? (r.stuckSec || 0) + 0.1 : 0;
      r.lastPos = { ...bot.location };
      if (status === "arrived" && previous !== "arrived") recordMoveExp(r, { ok: true }, "sim");
      if (status === "blocked" && previous !== "blocked") recordMoveExp(r, { ok: false, reason: r.simMove?.reason || "NO_PATH" }, "sim");
      if (r.structureBoat) tickStructureBoat(bot, r); observeDialogMovement(bot, r, status); noteMove(bot, r, status === "arrived" || status === "idle" ? "idle" : "sim");
      continue;
    }

    r.dialogMoveBlocked = null; updateSimDoors(bot, r, bot.location, null);
    try { bodies.followExcavation(bot, r, excavation); } catch (err) { noteFail(bot, "simmove:excavation_sync", err); }
    try { selfRescue(bot, r); } catch {}
    if (!r.target) { noteMove(bot, r, "idle"); continue; }
    const pos0 = bot.location;
    // --- 飛行を先に試す ---
    let fres = null;
    if (FLY_ENABLE && !WALK_DEFAULT) { try { fres = flyTick(flyOf(bot, r), pos0, 0.1, { ownerPos: r.ownerPosCache || null }); } catch (err) { try { recordMoveExp(r, { ok: false, reason: "API_ERROR" }, "fly"); } catch {} noteFail(bot, "flyTick", err, { expDone: true }); } } // 6-ML U4: 例外は MOVE 失敗として commit 済みのため fail軸 EXP は二重記録回避
    if (fres) { const fr = fres.reason || ""; if (fr && fr !== r.lastFlyReason) r.flyReasonCount = (r.flyReasonCount || 0) + 1; if (fr) r.lastFlyReason = fr; if (fres.arrived) { r.flyArrivedAt = Date.now(); try { recordMoveExp(r, { ok: true }, "fly"); } catch {} } } // Phase2: fly理由の回収（追加のみ・挙動不変） // 6-ML U4: 到着は MOVE 成功として記録
    if (fres && fres.mode === "fly") {
      if (fres.move) { moveStepTeleport(bot, r, fres.move, fres.move.yaw, "fly"); } // ROT-SINGLE-WRITER-01 (v0.5.268): 回転は視線層が単独で書く
      else { try { clearPathAhead(bot, r, ["dest_blocked", "flight_blocked", "no_progress"].includes(fres.reason) || r.stuckSec >= 1); } catch {} } if (fres.move && r.stuckSec >= 1) { try { clearPathAhead(bot, r, true); } catch {} } // queue0-A bug1 (cycle1728): hover move issued but stuck -> still try digging rescue // v0.4.68: 塞がれて動けない時は掘って進む
      const t = r.target; const td = Math.hypot(t.x - pos0.x, t.y - pos0.y, t.z - pos0.z);
      if (r.lastPos && Math.hypot(pos0.x - r.lastPos.x, pos0.y - r.lastPos.y, pos0.z - r.lastPos.z) < 0.05 && mainStuckCounts(td, r.moveAct, false)) r.stuckSec += 0.1; else r.stuckSec = 0; // NAV-NEAR-BAND-01 (cyc2490) / NAV-RADIUS-BRAINACT-01 R4 (cyc2499): partial は nav 概念のため fly では false 固定 = 従来と完全同値。式の統一のみ
      r.lastPos = { ...pos0 };
      r.flyMode = "fly";
      movementWatchdog(bot, r, pos0);
      try { bodies.followExcavation(bot, r, excavation); } catch (err) { noteFail(bot, "simmove:excavation_sync", err); }
      try { noteMove(bot, r, "fly"); } catch {}
      continue;
    }
    if (r.flyMode === "fly") { try { navClearGoal(navOf(bot, r)); } catch {} } // fly→ground 切替時は nav の古い目標を捨てる
    r.flyMode = "ground";
    let res = null;
    try { res = navTick(navOf(bot, r), bot.location, 0.1, { act: r.moveAct }); } catch { try { recordMoveExp(r, { ok: false, reason: "API_ERROR" }, "nav"); } catch {} } // 6-ML U4: 従来無言だった例外を MOVE 失敗として記録のみ
    r.navMode = res?.mode || "direct";
    r.navPartial = !!(res && res.partial); // NAV-CLIFF-WINDOW-01 (cyc2490): 到達不能 (partial) の事実を保持 (stuck 加算の入力＋純follow の見切りは follow_fail_math が受ける)
    if (res && res.arrived) { try { recordMoveExp(r, { ok: true }, res.mode === "path" ? "nav" : "direct"); } catch {} } // 6-ML U4: nav 到着は MOVE 成功として記録
    if (res && res.mode === "path" && res.move) {
      const p0 = bot.location;
      const lifted = liftFeet(bot.dimension, { x: res.move.x, y: res.move.y, z: res.move.z }); // v0.4.69: 段差で下半身が埋まらない
      if (lifted) { moveStepTeleport(bot, r, lifted, res.move.yaw, "nav"); } else { try { navClearGoal(navOf(bot, r)); } catch {} } // 体が入らないなら動かず経路を引き直す // ROT-SINGLE-WRITER-01 (v0.5.268): 回転は視線層が単独で書く
      const t = r.target; const hd = Math.hypot(t.x - p0.x, t.z - p0.z);
      if (r.lastPos && Math.hypot(p0.x - r.lastPos.x, p0.z - r.lastPos.z) < 0.05 && mainStuckCounts((typeof t.y === "number" ? Math.hypot(p0.x - t.x, p0.y - t.y, p0.z - t.z) : hd), r.moveAct, r.navPartial)) r.stuckSec += 0.1; else r.stuckSec = 0; // queue0-A bug1 (cycle1728): 3D distance / NAV-RADIUS-BRAINACT-01 R4 (cyc2499): partial 時は到達成立距離の外側なら ≦1.4 でも加算 (盲点解消)、非 partial は従来 >1.4 のみ
      r.lastPos = { ...p0 };
    } else {
      moveDirect(bot, r);
    }
    if (res) applyDoors(bot, res, r);
    try { clearPathAhead(bot, r, r.stuckSec >= 1); } catch {} // v0.4.68: 地上移動でも塞がれていたら掘って進む
    movementWatchdog(bot, r, pos0);
    try { bodies.followExcavation(bot, r, excavation); } catch (err) { noteFail(bot, "simmove:excavation_sync", err); }
    try { noteMove(bot, r, r.navMode === "path" ? "nav" : "direct"); } catch {}
  }
}, 2);

// ---------- v0.3.0: 指示ミッション / 建築 / 工場 / 視線 ----------
const LIFE_CRITICAL_ACTS = new Set(["flee", "rest_at_home", "use_heal_item", "place_block_escape"]); // ENV-02 (cycle0340): 溶岩浸漬は生命危機のため足場脱出も割り込み対象 // ミッション中の安全割り込みはこの集合に限る（挙動ベンチ弱点2。use_heal_item は装備文脈でのみ発火する自己回復で、ベンチ文脈では出現しない）
function missionSig(m) { // Phase 0 負荷対策: 復元に必要な構造だけの軽量シグネチャ（obsCount/updatedAt/have は再導出できるので含めない）
  if (!m) return "";
  const steps = (m.steps || []).map((s) => `${s.status}:${s.banked || 0}:${s.base == null ? 0 : 1}:${s.searchStage || 0}`).join(",");
  // cycle1832 S-2/S-3: 見切りカウンタ群は生値でなく量子バケット (上限の約1/10) で sig へ含める。
  // 復元跨ぎの喪失を上限の約10%以下に有界化しつつ、毎観測の DP 書き (dirty 化の目的) は増やさない。
  const qb = (v, q) => Math.floor((v || 0) / q);
  const qSteps = (m.steps || []).map((s) => `${qb(s.stallObs, 6)},${qb(s.foundStallObs, 60)},${qb(s.routeFrozenObs, 190)},${qb(s.wdFrozenObs, 190)},${qb(s.searchFrozenObs, 190)},${qb(s.regionFrozenObs, 190)},${qb(s.regionTotalObs, 2000)}`).join(";");
  const qDetour = m.detour ? `${qb(m.detour.stallObs, 6)},${qb(m.detour.routeFrozenObs, 190)}` : "";
  return `${m.status}|${m.currentStep}|${m.suspendReason || ""}|${m.suspendCount || 0}|${m.suspendWaitSince || 0}|${m.detour ? m.detour.phase + ":" + m.detour.resumeStep : ""}|${steps}|q:${qb(m.recoverObs, 60)}:${qb(m.invUnreadObs, 60)}:${m.blocked ? 1 : 0}:${qSteps}:${qDetour}`; // cycle1807: suspendWaitSince を sig へ含める (cannot_recover の180秒上限が復元をまたいで到達可能になる)
}
function persistMission(bot, r, force = false) {
  if (r.missionFutureVersion) { if (!r.mission) return; r.missionFutureVersion = false; } // PERSIST 2b quarantine: 未来版は上書きしない。解除は新規 mission が立った時のみ
  const sig = missionSig(r.mission);
  if (!force && sig === r.missionSig) return; // 復元に効く変化なし → DP書きを省略
  r.missionSig = sig;
  dps(bot, "cb_mission", r.mission ? JSON.stringify(stampPersistVersion(r.mission)) : ""); // PERSIST 2b: stamp はコピー側のみ (メモリへ v を混ぜない)
}
// P5-R03 (cyc2584): 会話状態の永続化 (sig dirty 方式は persistMission と同作法。保存値のみ stamp で v:1 を付け、serialize の中身は不変)
function persistConv(bot, r) { try { const c = r.conv; if (!c?.serialize) return; const raw = c.serialize(); if (raw === r.convSig) return; r.convSig = raw; dps(bot, "cb_conv", JSON.stringify(stampPersistVersion(JSON.parse(raw)))); } catch {} }
// ENDGOAL W-A (cyc2363): shadow 状態の永続化 (persistMission と同形の sig dirty 方式)。
// 開始済み状態を pre_start として保存しない (st.phase が pre_start の未開始は保存対象外)。
function persistEndgoal(bot, r, force = false) {
  try {
    const eg = r.endgoal;
    if (!eg || !eg.st || eg.st.phase === "pre_start") return;
    const sig = [eg.st.phase, eg.st.failed || "", (eg.milestones || []).join(","), eg.endReason || "", eg.phaseSince || 0].join("|");
    if (!force && sig === r.endgoalSig) return;
    r.endgoalSig = sig;
    dps(bot, "cb_endgoal", JSON.stringify(stampPersistVersion({ st: eg.st, milestones: eg.milestones || [], phaseSince: eg.phaseSince || 0, endReason: eg.endReason || null }))); // PERSIST 2a: v:1 付与。未来版は復元段で null になり本関数は eg なしで戻るため上書きしない (quarantine)
  } catch {}
}
// フェーズ4 単位2-a (SUSTAIN-STATE-CONNECT-01): 持続採掘状態の永続化 (sig dirty 方式)。保存値の v は SUSTAIN_VERSION が正で serializeSustain が含むため stampPersistVersion は重ねない。
function sustainSigOf(s) { if (!s) return ""; const ser = serializeSustain(s); return ser ? JSON.stringify(ser) : ""; }
function persistSustain(bot, r, force = false) {
  try {
    if (!r || r.sustain === undefined) return;
    const sig = sustainSigOf(r.sustain);
    if (!force && sig === r.sustainSig) return;
    r.sustainSig = sig;
    dps(bot, SUSTAIN_DP_KEY, r.sustain ? JSON.stringify(serializeSustain(r.sustain)) : "");
  } catch {}
}
function startSustainState(bot, r, input) {
  const s = makeSustainState(input);
  if (!s) return null;
  r.sustainUserStopped = false;
  r.sustain = s; r.sustainPlan = null; r.sustainSuspendedAt = null;
  persistSustain(bot, r, true);
  return s;
}
function suspendSustainState(bot, r) {
  if (!r || !r.sustain) return null;
  const s = suspendSustain(r.sustain);
  if (s) { r.sustain = s; r.sustainSuspendedAt = Date.now(); persistSustain(bot, r, true); }
  return s;
}
function clearSustainState(bot, r) {
  if (!r) return;
  r.sustain = null; r.sustainPlan = null; r.sustainSuspendedAt = null; r.sustainGeom = null; r.sustainStorage = null; r.sustainReturn = null; r.sustainTool = null; // 単位2-c2b/2-d/2-e: 揮発状態も破棄する
  persistSustain(bot, r, true);
}
function takeSustainResumePlan(r) {
  if (!r || !r.sustainPlan) return null;
  const p = r.sustainPlan; r.sustainPlan = null;
  return p;
}

// フェーズ4 単位2-b (SUSTAIN-DESCENT-CONNECT-01): 降下の判断核 (純粋関数。tickBranchMine 本体は変更しない)。
// 甲 (統括裁定): sustain 状態から mineLeg を合成し、既存の tickBranchMine (螺旋階段) に駆動させる。
function sustainDescentLeg(state) {
  if (!state || state.kind !== "branch") return null;
  const depth = Number.isFinite(state.targetDepth) ? Math.floor(state.targetDepth) : SUSTAIN_BRANCH_DEFAULT_DEPTH;
  return { depth, item: SUSTAIN_BRANCH_LEG_ITEM, sustain: true }; // sustain 印: mission 由来 leg と区別し、奪い合いを構造的に防ぐ
}
function decideSustainDescent(f) {
  const x = f || {}; const st = x.state;
  if (!st || st.kind !== "branch") return { action: "none", reason: "no_branch_state" };
  if (st.phase === "suspended") { // SUSTAIN-SUSPEND-NO-INSESSION-EXIT-01: 60秒の冷却後に限り resume_check 経由で再開する。時刻不明 (再読込直後等) は none のまま (復元経路が resume_check を担う)
    if (Number.isFinite(x.suspendAgeMs) && x.suspendAgeMs >= 60000) return { action: "revive", reason: "suspend_retry" };
    return { action: "none", reason: "suspended" };
  }
  if (x.missionActive || x.longtaskActive) return { action: "none", reason: "yield_to_mission" }; // 既存作業が居る間は mineLeg を奪わない
  if (x.existingLeg && !x.existingLeg.sustain) return { action: "none", reason: "leg_owned_by_mission" };
  const leg = sustainDescentLeg(st);
  if (Number.isFinite(x.posY) && x.posY <= leg.depth + 2 && !x.spiralActive) return { action: "complete", reason: "at_depth", leg }; // 境界は tickBranchMine の降下ガード (pos.y > targetY + 2) と一致させる
  if (x.driving && !x.existingLeg) return { action: "suspend", reason: "leg_folded_above_depth", leg }; // 駆動中に leg が畳まれた = 降下失敗。再合成で無限ループにせず保留へ倒す
  return { action: "drive", reason: st.phase === "resume_check" ? "resume_descent" : "descend", leg };
}
// フェーズ4 単位2-b: 降下駆動。戻り値 true = この tick を降下が消費した。
function tickSustainDescent(bot, owner, r, ctx) {
  try {
    const st = r.sustain;
    const dec = decideSustainDescent({ state: st, posY: bot.location?.y,
      missionActive: !!(r.mission && r.mission.status === "active"), longtaskActive: !!r.longtask,
      existingLeg: r.mineLeg, spiralActive: !!(r.spiral && r.mineLeg && r.spiral.key === `${r.mineLeg.item || ""}@${r.mineLeg.depth ?? ""}`),
      driving: !!r.sustainDescent,
      suspendAgeMs: (r.sustainSuspendedAt && !r.sustainUserStopped && !(st && st.stopped)) ? Date.now() - r.sustainSuspendedAt : null }); // SUSTAIN-END-01/SUSTAIN-STOP-PERSIST-01: ユーザー中止の保留は自動再開しない // SUSTAIN-END-01: ユーザー中止の保留は自動再開しない
    if (dec.action === "none") return false;
    if (dec.action === "revive") { r.sustainSuspendedAt = null; r.sustain = { ...st, phase: "resume_check" }; persistSustain(bot, r, true); return false; } // resume_check 経由で次元再確認を通す (保存された予定の直接実行はしない S2/S5 を維持)。駆動は次 tick の drive が担う
    if (dec.action === "suspend") { r.sustainDescent = null; r.spiral = null; if (bestPickLevel(bot) === 0 && tickSustainTool(bot, owner, r, ctx)) return true; suspendSustainState(bot, r); return false; } // 単位2-e: ツルハシ喪失が原因なら保留でなく再作成へ。それ以外は従来どおり E5 で保持する // E5: 鉱場状態は保存形で保持する
    if (dec.action === "complete") {
      if (r.mineLeg && r.mineLeg.sustain) r.mineLeg = null;
      r.sustainDescent = null;
      if (st.phase !== "at_depth") { r.sustain = { ...st, phase: "at_depth" }; persistSustain(bot, r, true); }
      return false; // 深度到達後の枝坑幾何 (間隔3・枝長16) は単位2-c が担う。本単位はここで手を離す
    }
    // SUSTAIN-DIM-GUARD-01 (v0.5.304 追補): active の降下途中を含め、駆動 (tickBranchMine) の直前に鉱場の次元を照合する。
    // 別次元では一度も掘らずに保留へ倒す (E5)。resume_check の既存照合より前に置き、全 phase で同じ判定にする。
    if (sustainDimMismatch(bot, st)) { r.sustainDescent = null; r.spiral = null; if (r.mineLeg && r.mineLeg.sustain) r.mineLeg = null; noteFail(bot, "sustain:dim_mismatch", new Error("descent")); suspendSustainState(bot, r); return true; }
    // drive: resume_check なら単位2-a の計画をここで消費し、現状態の読み直し (次元一致) を通してから降下する (保存された予定をそのまま実行しない S2/S5)
    if (st.phase === "resume_check") {
      takeSustainResumePlan(r); // recheck_site → return_to_site → resume_work の消費 (戻り値の steps は tickBranchMine 駆動が resume_work に相当する)
      const curDim = String(bot.dimension?.id || "");
      if (st.origin?.dim && curDim !== st.origin.dim && !curDim.endsWith(st.origin.dim)) { suspendSustainState(bot, r); return false; } // 鉱場と別次元に居る間は降下しない
      r.sustain = { ...st, phase: "active" }; persistSustain(bot, r, true);
    }
    if (!r.mineLeg) { r.mineLeg = dec.leg; r.mineDir = null; r.resteerGuard = null; } // 新しい leg では前 leg の resteer ガードを持ち越さない (RESTEER-GUARD-SAMEKEY-CARRY-01 と同作法)
    r.sustainDescent = { key: `${dec.leg.item}@${dec.leg.depth}`, since: r.sustainDescent?.since || Date.now() };
    tickBranchMine(bot, owner, r, ctx);
    return true;
  } catch { return false; }
}
// フェーズ4 単位2-c2b (SUSTAIN-GEOM-DRIVE-01): ブランチ幾何の駆動接続 (形B、DRAFT_CYC2640_A01 §5)。
// 掘削は複製しない: sustain 用 mineLeg を再合成して tickBranchMine の前方掘り (断面1×2・掘削ゲート・
// hold 累計・液体処理を含む既存の安全機構) へ委ね、幾何側は mineDir の切替とタイミング制御だけを担う。
// 進捗の置き場: 主坑道進行・枝内長は揮発の r.sustainGeom で数え、DP へ保存するのは枝完了時の
// progress.branchIndex のみ (SUSTAIN_FIELDS は増やさない)。例外を投げず、譲るときは false を返す。
function sustainGeomDirIndex(vec) { for (let i = 0; i < 4; i++) { const d = dirVecFor(i); if (d && d.x === vec.x && d.z === vec.z) return i; } return -1; }
// SUSTAIN-END-01 (v0.5.303): 開始指示から目標 (鉱物と個数) を読む。「ダイヤが10個集まるまで」「鉄を32個」等。
// 鉱物名が無い・個数が無い場合は目標なし (区画の掘り尽くし・無進捗・中止で終わる)。開始時の所持数を base として保存する。
const SUSTAIN_GOAL_WORDS = [[/ダイヤ/, "minecraft:diamond"], [/エメラルド/, "minecraft:emerald"], [/ラピス/, "minecraft:lapis_lazuli"], [/レッドストーン/, "minecraft:redstone"], [/石炭/, "minecraft:coal"], [/(鉄|てつ)/, "minecraft:raw_iron"], [/金(?!属)/, "minecraft:raw_gold"], [/銅/, "minecraft:raw_copper"], [/丸石/, "minecraft:cobblestone"]];
function parseSustainGoal(bot, raw) {
  try {
    const m = String(raw || "").match(/(\d+)\s*(個|こ|つ|スタック)/); if (!m) return null;
    let count = parseInt(m[1], 10); if (m[2] === "スタック") count *= 64;
    if (!Number.isInteger(count) || count <= 0) return null;
    let item = null; for (const [re, id] of SUSTAIN_GOAL_WORDS) if (re.test(raw)) { item = id; break; }
    if (!item) return null;
    let base = 0; try { base = countInv(bot)[item] || 0; } catch {}
    return { item, count: Math.min(count, 10000), base };
  } catch { return null; }
}
// SUSTAIN-END-01 (v0.5.303): 持続採掘の終了条件の接続 (branch / pit 共通)。判断は decideSustainEnd (純粋核)。
// 目標到達 (goal: 開始時の所持数から count 増えた) ／ 掘り尽くし (branch: 枝の本数上限、pit: 目標深度まで) ／
// 無進捗 (5分間1ブロックも掘れず何も増えない)。中止は既存の「やめて」経路。終了時は理由を明示し、荷物は手元。
function tickSustainEnd(bot, owner, r) {
  try {
    const st = r.sustain; if (!st) return false;
    const now = Date.now();
    const lb = r.lastBreak; const breakAt = (lb && lb.ok === true && Number.isFinite(lb.at)) ? lb.at : 0;
    let idle = r.sustainIdle;
    if (!idle || idle.key !== `${st.kind}@${st.origin?.x},${st.origin?.z}`) idle = r.sustainIdle = { key: `${st.kind}@${st.origin?.x},${st.origin?.z}`, at: now, breakAt };
    if (breakAt > idle.breakAt) { idle.breakAt = breakAt; idle.at = now; }
    let have = null; try { if (st.goal) have = countInv(bot)[st.goal.item] || 0; } catch { have = null; }
    const maxLayer = st.kind === "pit" && Number.isFinite(st.targetDepth) ? Math.floor(st.origin.y) - Math.floor(st.targetDepth) : null;
    const dec = decideSustainEnd({ kind: st.kind, goal: st.goal, have, branchIndex: st.progress?.branchIndex || 0, layer: st.progress?.layer || 0, maxLayer, idleMs: now - idle.at });
    if (dec.action !== "end") return false;
    const label = st.kind === "pit" ? "露天掘り" : "ブランチマイニング";
    const msg = dec.exit === "goal" ? `${label}を終えます。目標の${nameOfItem(st.goal.item)}${st.goal.count}個が集まりました`
      : dec.exit === "exhausted" ? (st.kind === "pit" ? `${label}を終えます。目標の深さまで掘り下げました` : `${label}を終えます。この区画は掘り尽くしました`)
      : `${label}を止めます。しばらく何も掘れず、何も増えませんでした`;
    noteFail(bot, "sustain:end", new Error(`${dec.exit}`));
    r.sustainIdle = null;
    clearSustainState(bot, r);
    try { say(owner, bot, `${msg}。荷物は手元にあります`, true); } catch {}
    return true;
  } catch { return false; }
}
// SUSTAIN-PIT-01 (v0.5.303): 単位3 露天掘りの駆動 (0-M)。持続型の共通枠 (保存形・満杯保管・ツール再作成・終了条件) を共用し、専用の別系統にしない。
// 幾何は sustain_math (pitLayerCells: 層ごとの蛇行順、外周の螺旋段を床として残す) が単一の正。掘削は通常の作業層
// (startWork/tickWork: 立ち位置・掘削ゲート・溶岩安全層) へ委ね、直書きしない。人工物・容器・構造物・岩盤は掘らない。
// E3: 掘る層かその上の面に液体が見えたら進めず保留 (decideLayerHazard)。層を掘り終えたら、新しく露出した外壁の鉱石を拾ってから次の層へ。
// SUSTAIN-DIM-GUARD-01 (v0.5.304): 稼働中 (at_depth) も移動・掘削・保管の直前に鉱場の次元を照合する。
// 別次元では動かず保留へ倒す (E5)。保留は通常保留なので、元の次元へ戻れば revive→resume_check の既存経路で再開する。
function sustainDimMismatch(bot, st) {
  try { const cur = String(bot.dimension?.id || ""); const want = st?.origin?.dim; if (!want || !cur) return false; return !(cur === want || cur.endsWith(want) || want.endsWith(cur)); } catch { return false; }
}
function tickSustainPit(bot, owner, r, ctx) {
  try {
    const st = r.sustain;
    if (!st || st.kind !== "pit") return false;
    const now = Date.now();
    if (st.phase === "suspended") { if (r.sustainSuspendedAt && !r.sustainUserStopped && !st.stopped && now - r.sustainSuspendedAt >= 60000) { r.sustain = { ...st, phase: "resume_check" }; r.sustainSuspendedAt = null; persistSustain(bot, r, true); } return false; }
    if (st.phase === "resume_check" || st.phase === "active") {
      const curDim = String(bot.dimension?.id || "");
      if (st.origin?.dim && curDim && curDim !== st.origin.dim && !curDim.endsWith(st.origin.dim)) return false; // 別次元では動かない (戻ったら再開)
      r.sustain = { ...st, phase: "at_depth" }; persistSustain(bot, r, true); return false;
    }
    if (st.phase !== "at_depth") return false;
    if (sustainDimMismatch(bot, st)) { r.work = null; r.sustainStorage = null; r.target = null; noteFail(bot, "sustain:dim_mismatch", new Error("pit")); suspendSustainState(bot, r); return true; } // SUSTAIN-DIM-GUARD-01
    if (r.sustainStorage || ctx?.inv?.full) { if (tickSustainStorage(bot, owner, r, ctx)) return true; if (r.sustainStorage) return true; }
    if (r.sustainTool || bestPickLevel(bot) === 0) { if (tickSustainTool(bot, owner, r, ctx)) return true; if (r.sustainTool) return true; }
    if (r.mission && r.mission.status === "active") return false;
    if (r.longtask) return false;
    if (tickSustainEnd(bot, owner, r)) return true;
    const size = st.area || PIT_DEFAULT_SIZE, layer = st.progress?.layer || 0, dim = bot.dimension;
    const cells = pitLayerCells(st.origin, size, layer);
    // E3: この層・すぐ上の面 (掘った後に流れ込む面) に液体があれば進めない
    let fluid = false;
    for (const c of cells) { for (const dy of [0, 1]) { try { const b = dim.getBlock({ x: c.x, y: c.y + dy, z: c.z }); if (b && (b.isLiquid || /(water|lava)$/.test(b.typeId || ""))) { fluid = true; break; } } catch {} } if (fluid) break; }
    const hz = decideLayerHazard("pit", { fluidInflow: fluid });
    if (hz.action === "pause_layer") { noteFail(bot, "sustain:pit_fluid", new Error(String(layer))); r.work = null; suspendSustainState(bot, r); try { say(owner, bot, `露天掘りは${layer}層目で水か溶岩が出たので、いったん止めます。片付いたら「露天掘りして」でまた続けます`, true); } catch {} return true; }
    if (!r.pitSkip || r.pitSkip.layer !== layer) r.pitSkip = { layer, keys: new Set(), wall: null };
    const skip = r.pitSkip;
    if (r.work) { tickWork(bot, owner, r, ctx); return true; } // 掘削中のセルを最後まで
    const pos = bot.location;
    let unread = 0; // PIT-UNREAD-01 (v0.5.304): 読めなかった (未確認) セルと掘り終わった (空気) セルを分ける。未確認が残る層は完了させない
    const minable = (c) => {
      const k = `${c.x},${c.y},${c.z}`; if (skip.keys.has(k)) return null;
      let b = null; try { b = dim.getBlock(c); } catch { unread++; return null; }
      if (!b || typeof b.typeId !== "string") { unread++; return null; }
      if (b.typeId === "minecraft:air" || b.isLiquid) return null;
      const id = b.typeId;
      if (id === "minecraft:bedrock" || isArtificialId(id) || isContainerBlock(id) || structureGuard(dim, c) || requiredPickLevel(id) > bestPickLevel(bot)) { skip.keys.add(k); return null; }
      return { ...c, typeId: id };
    };
    let next = null, bestD = Infinity;
    for (const c of cells) { const m = minable(c); if (!m) continue; const d = Math.hypot(c.x + 0.5 - pos.x, c.y - pos.y, c.z + 0.5 - pos.z); if (d < bestD) { bestD = d; next = m; } }
    if (!next && unread > 0) { r.target = null; return true; } // PIT-UNREAD-01: 未確認セルが残る間は層を進めない (読めるまで待つ。長引けば SUSTAIN-END の5分無進捗で打ち切り)
    if (!next) {
      // 層の掘り終わり: 外壁で新しく露出した鉱石 (内側が空いた面) を拾う
      if (!skip.wall) {
        let wallUnread = 0;
        skip.wall = [];
        const ox = Math.floor(st.origin.x), oz = Math.floor(st.origin.z), y = Math.floor(st.origin.y) - layer;
        for (let i = -1; i <= size; i++) for (const [dx, dz] of [[i, -1], [i, size], [-1, i], [size, i]]) {
          if ((dx === -1 || dx === size) && (dz === -1 || dz === size)) continue;
          const c = { x: ox + dx, y, z: oz + dz };
          let b = null; try { b = dim.getBlock(c); } catch { b = null; }
          if (!b || typeof b.typeId !== "string") { wallUnread++; continue; }
          if (/_ore$/.test(b.typeId) && !lavaNear(dim, c)) skip.wall.push({ ...c, typeId: b.typeId });
        }
        if (wallUnread > 0) { skip.wall = null; r.target = null; return true; } // PIT-UNREAD-01: 外壁も未確認と区別する。読めるまで判定を確定しない
      }
      while (skip.wall.length) {
        const w = skip.wall[0];
        let b = null; try { b = dim.getBlock(w); } catch { b = null; }
        if (!b || typeof b.typeId !== "string") { r.target = null; return true; } // PIT-UNREAD-01: 読めない間は待つ (掘り終わり扱いにしない)
        if (b.typeId !== w.typeId) { skip.wall.shift(); continue; }
        if (startWork(bot, r, w)) { tickWork(bot, owner, r, ctx); return true; }
        skip.wall.shift();
      }
      const nl = layer + 1;
      r.sustain = { ...st, progress: { ...(st.progress || {}), layer: nl } }; persistSustain(bot, r, true);
      r.pitSkip = null;
      noteFail(bot, "sustain:pit_layer", new Error(String(nl)));
      return true;
    }
    if (startWork(bot, r, next)) { tickWork(bot, owner, r, ctx); return true; }
    skip.keys.add(`${next.x},${next.y},${next.z}`); // 立てられない (ban 中・禁止等): この層では飛ばす
    return true;
  } catch { return true; }
}
// フェーズ4 単位2-e (SUSTAIN-TOOL-REMAKE-01): ツルハシ喪失時の再作成。判断は decideToolExit (純粋核)、
// 計画は planLongTask (planBootstrap の 0-B/0-J 枠を通る)、実行は再作成 longtask (sustainToolRemake 印) へ委ねる。
// 進行は揮発 r.sustainTool のみ (SUSTAIN_FIELDS は増やさない)。不変条件: (a) 発火は bestPickLevel===0 の実測時のみ
// (b) 成否は「ツルハシを所持した」実測でのみ判定 (c) E2 は clearSustainState＋明示発話で荷物は手元 (d) 再作成中は幾何・降下を進めない
// (e) 完了時は resume_check へ渡す (保存された枝位置を直接実行しない)。300秒・試行2回で E2 へ合流し、無限保留にしない。
const SUSTAIN_TOOL_TIMEOUT_MS = 300000, SUSTAIN_TOOL_MAX_ATTEMPTS = 2;
function tickSustainTool(bot, owner, r, ctx) {
  try {
    const st = r.sustain;
    if (!st || st.phase === "suspended") { r.sustainTool = null; return false; }
    const now = Date.now();
    let t = r.sustainTool;
    if (bestPickLevel(bot) >= 1) {
      if (!t) return false;
      r.sustainTool = null;
      if (r.longtask && r.longtask.sustainToolRemake) { r.longtask = null; r.ltLegActive = false; r.mineLeg = null; r.spiral = null; saveLongTask(bot, r); }
      r.sustainGeom = null; r.sustainReturn = null;
      r.sustain = { ...st, phase: "resume_check" }; r.sustainPlan = resumePlan(r.sustain); persistSustain(bot, r, true);
      try { say(owner, bot, "ツルハシを作り直しました。続きを掘ります", true); } catch {}
      return true;
    }
    const stopE2 = (why) => {
      noteFail(bot, "sustain:tool_e2", new Error(why));
      if (r.longtask && r.longtask.sustainToolRemake) { r.longtask = null; r.ltLegActive = false; saveLongTask(bot, r); }
      clearSustainState(bot, r);
      try { say(owner, bot, "ツルハシを作り直せませんでした。ブランチマイニングはここで止めます。荷物は手元に残してあります", true); } catch {}
      return true;
    };
    if (!t) { t = r.sustainTool = { stage: "decide", startedAt: now, lastProgressAt: now, attempts: 0 }; try { say(owner, bot, "ツルハシが無くなりました。作り直してから続けます", true); } catch {} }
    if (now - t.startedAt > SUSTAIN_TOOL_TIMEOUT_MS) return stopE2("timeout");
    if (t.stage === "await_longtask") {
      if (r.longtask && r.longtask.sustainToolRemake) return true; // 駆動は tickLongTask が担う (本体ループで sustain より先行)
      t.stage = "decide"; // 中止・中断で longtask が消えたのにツルハシが無い: 判断から入り直す
    }
    if (t.stage === "done") t.stage = "decide"; // 完了印はあるのに所持していない (落とした等): 判断から入り直す
    if (t.attempts >= SUSTAIN_TOOL_MAX_ATTEMPTS) return stopE2("attempts");
    if (r.longtask || (r.mission && r.mission.status === "active")) return true; // 他の作業が居る間は起動しない (奪わない)
    let plan = null; try { plan = planLongTask({ target: "minecraft:stone_pickaxe", amount: 1 }, countInv(bot), invDurabilityOf(bot)); } catch { plan = null; }
    const feasible = !!(plan && plan.feasible && Array.isArray(plan.legs) && plan.legs.length);
    const canRecraft = feasible && plan.legs.every((l) => l && (l.type === "craft" || l.type === "smelt"));
    const dec = decideToolExit({ pickaxeUsable: false, canRecraft, canGatherToolMaterial: feasible && !canRecraft });
    if (dec.action === "stop") return stopE2("no_route");
    const mo = { kind: "gather", target: "minecraft:stone_pickaxe", amount: 1, constraints: { hostiles: "avoid", forbiddenTargets: [], caps: [], window: null }, sideTasks: [], returnTo: "owner", name: "石のツルハシ", tool: null, placement: null };
    startLongTask(bot, owner, r, mo, plan, false);
    if (r.longtask) { r.longtask.sustainToolRemake = true; saveLongTask(bot, r); }
    t.stage = "await_longtask"; t.attempts++; t.lastProgressAt = now;
    noteFail(bot, "sustain:tool_remake_start", new Error(`${dec.action} attempt=${t.attempts}`));
    return true;
  } catch { return true; } // 例外時も掘削へ落とさない (安全側)
}
// フェーズ4 単位2-e (SUSTAIN-2E-RETURN-01): 鉱場復帰。移動は deposit_home 往路と同じ r.target 作法。
// 復帰中は tickBranchMine を一切呼ばない (現在位置で掘るため、離れた場所での掘削を構造的に防ぐ)。
// 到達判定はセル基準 (水平<=1 かつ |dy|<=2): 幾何の計数は足元セル一致が前提で、手前で復元すると計数が永久に合わない。
// 120秒無到達は suspend (粘らない)。
function tickSustainReturn(bot, owner, r, ctx) {
  try {
    const st = r.sustain; const ret = r.sustainReturn;
    if (!st || st.phase !== "at_depth" || !ret || !ret.cell) { r.sustainReturn = null; return false; }
    const pos = bot.location; if (!pos) return true; // 位置不明の間は掘らず待つ
    const curDim = String(bot.dimension?.id || "");
    if (st.origin?.dim && curDim && curDim !== st.origin.dim && !curDim.endsWith(st.origin.dim)) { r.sustainReturn = null; suspendSustainState(bot, r); return true; } // 別次元では復帰できない。保留へ (E5)
    const now = Date.now();
    if (!ret.startedAt) ret.startedAt = now;
    const cx = Math.floor(pos.x), cy = Math.floor(pos.y), cz = Math.floor(pos.z);
    if (Math.abs(cx - ret.cell.x) <= 1 && Math.abs(cz - ret.cell.z) <= 1 && Math.abs(cy - ret.cell.y) <= 2) {
      if (ret.geom) r.sustainGeom = ret.geom; // 作業面の幾何 (枝の途中を含む) を復元して続きから
      r.sustainReturn = null;
      return false; // 到達した tick は幾何へ渡す
    }
    if (now - ret.startedAt > 120000) { r.sustainReturn = null; r.target = null; suspendSustainState(bot, r); return true; } // 無到達で粘らない
    r.excavationMove = "pit_return";
    r.target = { x: ret.cell.x + 0.5, y: ret.cell.y, z: ret.cell.z + 0.5 };
    return true;
  } catch { return true; } // 例外時も掘削へ落とさない (安全側)
}
function tickSustainBranch(bot, owner, r, ctx) {
  try {
    const st = r.sustain;
    if (!st || st.phase !== "at_depth" || st.kind !== "branch") return false; // pit は tickSustainPit が担う (v0.5.303)
    if (sustainDimMismatch(bot, st)) { r.sustainStorage = null; r.sustainReturn = null; r.target = null; if (r.mineLeg && r.mineLeg.sustain) r.mineLeg = null; r.spiral = null; noteFail(bot, "sustain:dim_mismatch", new Error("branch")); suspendSustainState(bot, r); return true; } // SUSTAIN-DIM-GUARD-01 (v0.5.304): 稼働中も鉱場の次元を照合する
    if (r.sustainStorage || ctx?.inv?.full) { if (tickSustainStorage(bot, owner, r, ctx)) return true; if (r.sustainStorage) return true; } // 単位2-d: 満杯時は幾何より先に保管を処理する。保管中は幾何へ進まない
    if (r.sustainTool || bestPickLevel(bot) === 0) { if (tickSustainTool(bot, owner, r, ctx)) return true; if (r.sustainTool) return true; } // 単位2-e (SUSTAIN-TOOL-REMAKE-01): ツルハシが無ければ幾何より先に再作成を処理する。再作成中は幾何へ進まない
    if (r.sustainReturn) { if (tickSustainReturn(bot, owner, r, ctx)) return true; if (r.sustainReturn) return true; } // 単位2-e: 保管で作業面を離れた後は、戻るまで掘らない
    if (r.sustainReturn == null && !(r.mission && r.mission.status === "active") && !r.longtask && tickSustainEnd(bot, owner, r)) return true; // SUSTAIN-END-01: 目標到達・掘り尽くし・無進捗で終える
    if (r.mission && r.mission.status === "active") return false; // 降下側 decide と同じ譲り条件
    if (r.longtask) return false;
    if (r.mineLeg && !r.mineLeg.sustain) return false; // mission 由来 leg は奪わない
    if (r.spiral) return false; // 螺旋 (降下) が残っている間は幾何へ進まない
    const pos = bot.location; if (!pos) return false;
    // 初回手順 (§5-4/§5-6): at_depth 到達後の最初の呼出 (再読込後は sustainGeom が消えているため常にここから)。
    if (!r.sustainGeom) {
      const anchor = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
      let dir = Number.isInteger(st.dir) ? dirVecFor(st.dir) : null;
      if (!dir && r.mineDir && Number.isInteger(r.mineDir.x) && Number.isInteger(r.mineDir.z)
        && Math.abs(r.mineDir.x) + Math.abs(r.mineDir.z) === 1) dir = { x: r.mineDir.x, z: r.mineDir.z };
      if (!dir) dir = { x: 1, z: 0 };
      const idx = sustainGeomDirIndex(dir);
      if (idx >= 0 && st.dir !== idx) { r.sustain = { ...st, dir: idx }; persistSustain(bot, r, true); }
      r.sustainGeom = { anchor, dir, mainProg: 0, branchProg: 0, side: 0, mode: "main", lastCell: anchor, branchedAt: null };
      return false; // 初回は記録のみ。駆動は次 tick から
    }
    const g = r.sustainGeom;
    // タイミング規則 (§5-3): 計数は tick 冒頭の足元セルが「期待する次セル」と一致したときだけ行う。
    const cur = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
    const cellEq = (c) => !!c && c.x === cur.x && c.y === cur.y && c.z === cur.z;
    // 単位2-e ガード (v0.5.302 統合時に位置是正: ドラフト指定の leg 再合成直前では g.lastCell = cur の後になり常に一致して発火しないため、計数より前で判定する): 幾何があるのに足元が幾何の現在セルから離れている (保管・外力・想定外の移動) 場合は
    // その場で掘らず復帰へ倒す。tickBranchMine は現在位置で掘るため、この検査が無いと鉱場でない場所を掘る。
    {
      const exp = g.lastCell || g.anchor;
      if (exp && (Math.abs(cur.x - exp.x) > 2 || Math.abs(cur.z - exp.z) > 2 || Math.abs(cur.y - exp.y) > 2)) {
        if (!r.sustainReturn) { r.sustainReturn = { cell: { x: exp.x, y: exp.y, z: exp.z }, geom: g, startedAt: null }; }
        return true; // 次 tick から tickSustainReturn が引き取る
      }
    }
    if (g.mode === "main") {
      if (cellEq(branchCellFor(g.anchor, g.dir, g.mainProg + 1, 0, 0))) g.mainProg++;
    } else if (g.mode === "branch") {
      if (cellEq(branchCellFor(g.anchor, g.dir, g.mainProg, g.side, g.branchProg + 1))) g.branchProg++;
    } else if (g.mode === "return") {
      if (cellEq(branchCellFor(g.anchor, g.dir, g.mainProg, g.side, g.branchProg - 1))) g.branchProg--;
      if (g.branchProg === 0) { // 分岐点へ到達: branchIndex を保存して主坑道へ復帰 (§5-5)
        const bi = (st.progress?.branchIndex || 0) + 1;
        r.sustain = { ...st, progress: { ...(st.progress || {}), branchIndex: bi } };
        persistSustain(bot, r, true);
        g.mode = "main"; g.side = 0; r.mineDir = { ...g.dir };
        return false;
      }
    }
    g.lastCell = cur;
    const dec = decideBranchGeom({ phase: "at_depth", mainProg: g.mainProg, branchProg: g.branchProg, branchIndex: st.progress?.branchIndex || 0 });
    if (dec.action === "return_to_main") g.mode = "return";
    else if (dec.action === "branch_start" && g.mainProg !== g.branchedAt) { g.mode = "branch"; g.side = dec.side; g.branchedAt = g.mainProg; }
    else if (dec.action === "main_advance" && g.mode !== "branch") g.mode = "main";
    const perp = { x: g.dir.z * g.side, z: -g.dir.x * g.side };
    if (g.mode === "branch") r.mineDir = perp;
    else if (g.mode === "return") r.mineDir = { x: -perp.x, z: -perp.z };
    else r.mineDir = { ...g.dir };
    // leg 再合成 (形B): 降下側 complete は sustain leg を毎 tick 畳むため、無い tick は同形で立て直す。
    if (!r.mineLeg) r.mineLeg = sustainDescentLeg(st);
    if (!r.mineLeg) { r.sustainGeom = null; return false; }
    tickBranchMine(bot, owner, r, ctx);
    // leg 畳み (§5-5 後段): 駆動中に tickBranchMine が見切りで leg を畳んだ場合だけ本物の畳みとして保留へ倒す。
    if (!r.mineLeg) { r.sustainGeom = null; suspendSustainState(bot, r); }
    return true;
  } catch { return false; }
}
// フェーズ4 単位2-e (SUSTAIN-2E-RETURN-01): 保管で作業面を離れる前の退避。
// 復帰先は origin (地表の開始地点) ではなく幾何の現在セル。sustainReturn が既にある場合は
// 上書きしない (復帰途中で満杯が再発火しても元の作業面を失わない)。SUSTAIN_FIELDS は増やさない。
function snapshotSustainReturn(r) {
  try {
    if (!r || r.sustainReturn) return;
    const g = r.sustainGeom; if (!g || !g.anchor) return;
    const cell = g.lastCell || g.anchor;
    r.sustainReturn = { cell: { x: cell.x, y: cell.y, z: cell.z },
      geom: { anchor: { ...g.anchor }, dir: { ...g.dir }, mainProg: g.mainProg, branchProg: g.branchProg, side: g.side, mode: g.mode, lastCell: { ...(g.lastCell || g.anchor) }, branchedAt: g.branchedAt ?? null },
      startedAt: null };
  } catch {}
}
// フェーズ4 単位2-d (SUSTAIN-2D-FULL-01): 満杯時の入庫/現地チェスト接続。判断は decideFullStorage (純粋核)、
// 転送は transferFiltered (残量は手元へ戻る=消失なし)、記録は containerRecordFor の pos/dim のみを使い
// opts は作り替える (kind=実ブロックtypeId, source="sustain": そのまま渡すと world_memory の k が "branch" で汚染される)。
// 進行は揮発 r.sustainStorage のみ (SUSTAIN_FIELDS は増やさない)。120秒無進展は suspend へ倒し、containers と鉱場状態は保持する。
// canMakeChest / canGatherChestMaterial は作製・調達の実行接続が別単位のため false 固定 (判断だけ true にしない)。
function tickSustainStorage(bot, owner, r, ctx) {
  try {
    const st = r.sustain;
    if (!st || st.phase !== "at_depth") { r.sustainStorage = null; return false; }
    const now = Date.now();
    let ss = r.sustainStorage;
    if (!ss) { ss = r.sustainStorage = { stage: "decide", startedAt: now, lastProgressAt: now }; }
    if (now - (ss.lastProgressAt || ss.startedAt || now) > 120000) { if (ss.stage !== "decide") { if (r.sustain) r.sustain = { ...r.sustain, storageFails: (r.sustain.storageFails || 0) + 1 }; /* SUSTAIN-2D-STORAGE-FAIL-EXIT-01: 恒常失敗を数える (保存形で累積) */ } r.sustainStorage = null; suspendSustainState(bot, r); return true; } // 粘らない: 保留へ倒し既存の再開経路で戻る
    const hasChest = () => (countInv(bot)["minecraft:chest"] || 0) > 0;
    if (ss.stage === "decide") {
      if ((st.storageFails || 0) >= 3) { // SUSTAIN-2D-STORAGE-FAIL-EXIT-01 (v0.5.302): 保管の恒常失敗は E1 と同格に打ち切る (無言ループ禁止)
        noteFail(bot, "sustain:storage_fail_exit", new Error(String(st.storageFails)));
        clearSustainState(bot, r);
        try { say(owner, bot, "満杯の保管に続けて失敗したため、ここで止めます。荷物は手元に残してあります", true); } catch {}
        return true;
      }
      const home = homeOf(bot); const entry = homeEntryPoint(bot, home);
      const dec = decideFullStorage({ homeRegistered: !!home, homeReachable: !!entry, hasChest: hasChest(), canMakeChest: false, canGatherChestMaterial: false });
      if (dec.action === "deposit_home") { snapshotSustainReturn(r); ss.stage = "deposit_home"; ss.lastProgressAt = now; return true; } // 単位2-e: 作業面を離れる前に復帰先を退避する
      if (dec.action === "place_chest") { ss.stage = "place_chest"; ss.lastProgressAt = now; return true; }
      // stop (E1): 保管経路が無い。荷物は手元に残したまま打ち切りを明示して状態を破棄する (再開は新規入口から)
      clearSustainState(bot, r);
      try { say(owner, bot, "満杯になりましたが、入庫できる拠点も置けるチェストもありません。ここで止めます。荷物は手元に残してあります", true); } catch {}
      return true;
    }
    if (ss.stage === "deposit_home") {
      const home = homeOf(bot); const entry = homeEntryPoint(bot, home);
      if (!entry) { ss.stage = hasChest() ? "place_chest" : "decide"; ss.lastProgressAt = now; return true; }
      try { if (r.depositGuard && isDepositCooling(r.depositGuard, now)) return true; } catch {} // 冷却中は attempt せず待つ (超時は冒頭で suspend)
      r.target = entry;
      if (dist(bot.location, entry) <= DELIVER_RANGE) {
        r.justDeposited = false;
        execArrive(bot, owner, { act: "deposit" }, ctx, null);
        if (r.justDeposited) { if (r.sustain && r.sustain.storageFails) r.sustain = { ...r.sustain, storageFails: 0 }; /* 成功で数え直し */ r.sustainStorage = null; persistSustain(bot, r, true); return true; } // 入庫完了。次 tick から幾何へ戻る (満杯が解けていなければ decide から入り直す)
        ss.stage = hasChest() ? "place_chest" : "suspend"; ss.lastProgressAt = now; return true; // 拠点側で入らなかった: 現地チェストへ、無ければ保留
      }
      return true;
    }
    if (ss.stage === "place_chest") {
      const dim = bot.dimension; const pos = bot.location; if (!dim || !pos) return true;
      const fy = Math.floor(pos.y);
      let cell = null, block = null;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const c = { x: Math.floor(pos.x) + dx, y: fy, z: Math.floor(pos.z) + dz };
        let b = null; try { b = dim.getBlock(c); } catch {}
        if (!b || b.typeId !== "minecraft:air") continue;
        if (!solidAt(dim, { x: c.x, y: c.y - 1, z: c.z })) continue; // 下が固体でない所には置かない。掘って作らない
        cell = c; block = b; break;
      }
      if (!cell) { if (r.sustain) r.sustain = { ...r.sustain, storageFails: (r.sustain.storageFails || 0) + 1 }; /* SUSTAIN-2D-STORAGE-FAIL-EXIT-01: 恒常失敗を数える (保存形で累積) */ r.sustainStorage = null; suspendSustainState(bot, r); return true; }
      if (!takeFromInv(bot, "minecraft:chest", 1)) { if (r.sustain) r.sustain = { ...r.sustain, storageFails: (r.sustain.storageFails || 0) + 1 }; /* SUSTAIN-2D-STORAGE-FAIL-EXIT-01: 恒常失敗を数える (保存形で累積) */ r.sustainStorage = null; suspendSustainState(bot, r); return true; }
      let placed = false;
      try { block.setType("minecraft:chest"); placed = true; } catch {}
      let vb = null; try { vb = dim.getBlock(cell); } catch {}
      const cont = vb && isContainerBlock(vb.typeId) ? (() => { try { return vb.getComponent("minecraft:inventory")?.container; } catch { return null; } })() : null;
      if (!placed || !cont) { // 検証を通らなければ記録も転送もしない。消費したチェストは戻す (満杯時は足元へ落とし消失させない)
        try { const bc = invOf(bot); let rest = 1; if (bc) rest = addTo(bc, "minecraft:chest", 1); if (rest > 0) bot.dimension.spawnItem(new ItemStack("minecraft:chest", rest), bot.location); } catch {}
        if (r.sustain) r.sustain = { ...r.sustain, storageFails: (r.sustain.storageFails || 0) + 1 }; /* SUSTAIN-2D-STORAGE-FAIL-EXIT-01: 恒常失敗を数える (保存形で累積) */ r.sustainStorage = null; suspendSustainState(bot, r); return true;
      }
      // 記録と containers 保存は転送より先 (転送後に落ちても行き先が残る)。アダプタ: opts は作り替える
      const rec = containerRecordFor(st, { x: cell.x, y: cell.y, z: cell.z, dim: dim.id });
      if (rec) { try { const wm = wmemOf(bot); if (wm?.recordContainer) wm.recordContainer(rec.pos, rec.dim, { kind: vb.typeId, source: "sustain", confidence: 1 }); } catch {} }
      r.sustain = { ...st, containers: [...(st.containers || []), { x: cell.x, y: cell.y, z: cell.z, dim: dim.id }] };
      persistSustain(bot, r, true);
      const res = transferFiltered(bot, cont, null);
      if (res && res.moved > 0) { if (r.sustain && r.sustain.storageFails) r.sustain = { ...r.sustain, storageFails: 0 }; /* 成功で数え直し */ r.sustainStorage = null; persistSustain(bot, r, true); return true; } // 保管できた。満杯が残れば次 tick に decide から再判定する
      if (r.sustain) r.sustain = { ...r.sustain, storageFails: (r.sustain.storageFails || 0) + 1 }; /* SUSTAIN-2D-STORAGE-FAIL-EXIT-01: 恒常失敗を数える (保存形で累積) */ r.sustainStorage = null; suspendSustainState(bot, r); return true; // 記録済みチェストは containers に残し保留へ (消失・投棄なし)
    }
    // stage === "suspend" 等の終端指定
    r.sustainStorage = null; suspendSustainState(bot, r); return true;
  } catch { return false; }
}
// ENDGOAL W-A F5: 節目ログの単一出口。発出済み集合 (永続化) で二重発出を防ぐ。
function emitEndgoalMilestone(bot, r, name, reason) {
  try {
    const eg = r.endgoal; if (!eg) return;
    if (!eg.milestones) eg.milestones = [];
    if (name) {
      if (eg.milestones.includes(name)) return;
      eg.milestones.push(name);
      console.warn(`[LIZE] ENDGOAL 節目: ${name}`);
    } else if (reason) {
      if (eg.endReason) return;
      eg.endReason = reason;
      console.warn(`[LIZE] ENDGOAL 終了: ${reason}`);
    }
    persistEndgoal(bot, r);
  } catch {}
}
// ENDGOAL W-A F3: feeder 本体。次元読み取り例外の tick は obs を作らず null (B4 ガード)。
// crystalsAlive/dragonAlive は段階1実行中のみ広域走査し、未確定なら null (0 と断定しない)。
function buildEndgoalObs(bot, r) {
  let dimId = null; try { dimId = bot.dimension.id; } catch { return null; }
  const phase = r.endgoal?.st?.phase || "pre_start";
  const inEnd = dimId === "minecraft:the_end";
  let crystalsAlive = null, dragonAlive = null;
  if (inEnd && phase !== "pre_start" && phase !== "done") {
    // 0-P S5/P6: 相判定も LOS 必須。maxDist 96 はこの相判定だけの例外
    try { let c = 0, d = false; for (const e of bot.dimension.getEntities({ location: bot.location, maxDistance: 96 })) { if (e.typeId === "minecraft:end_crystal") { if (entityVisible(bot, e, { maxDist: 96 })) c++; } else if (e.typeId === "minecraft:ender_dragon") { if (entityVisible(bot, e, { maxDist: 96 })) d = true; } } crystalsAlive = c; dragonAlive = d; } catch { crystalsAlive = null; dragonAlive = null; }
  }
  let hpRatio = null; try { const h = hpOfMeasured(bot); if (h && h.max > 0) hpRatio = h.cur / h.max; } catch {}
  let portalSeen = false;
  if (phase === "seek_return_portal") { try { const pk = scanCachePeek(r, "minecraft:end_portal"); portalSeen = pk?.state === "hit" && !!pk.loc; } catch { portalSeen = false; } }
  return { inEnd, crystalsAlive, dragonAlive, dragonPerched: false, hasRanged: false, hpRatio, portalSeen,
    returned: phase === "seek_return_portal" && dimId === "minecraft:overworld" }; // B4 厳密定義: 現在相 seek_return_portal かつ overworld のときだけ true
}
// ENDGOAL W-A F4: shadow 駆動。核の action は実行へ渡さず r.endgoal.lastAction へ記録するだけ。
function tickEndgoalShadow(bot, r, ctxOrNull) {
  try {
    const eg = r.endgoal; if (!eg || !eg.st) return;
    if (eg.st.phase === "done" || eg.st.failed || eg.endReason) return;
    const obs = buildEndgoalObs(bot, r); if (!obs) return;
    // 開始辺ガード: pre_start ではエンド内観測のときだけ核へ通す (核は pre_start+非エンドで即 LEFT_END_EARLY 粘着失敗になるため)
    if (eg.st.phase === "pre_start" && obs.inEnd !== true) return;
    // B5 (ENDGOAL-PHASE-TIMEOUT-NOREADER-01, cyc2428): 相滞在時計 phaseSince の読み手。核呼び出し前に相別上限と比べ、
    // 超過したら核の failed を汚さず既存 endReason 受け皿へ終了理由を1回だけ出す。phaseSince が無効な復元済み状態は
    // この tick を起点に張り直し、過去に遡って即終了させない。
    if (eg.st.phase !== "pre_start" && eg.st.phase !== "done") {
      if (!(typeof eg.phaseSince === "number" && Number.isFinite(eg.phaseSince) && eg.phaseSince > 0)) eg.phaseSince = Date.now();
      else if (endgoalPhaseTimedOut(eg.st.phase, eg.phaseSince, Date.now())) { emitEndgoalMilestone(bot, r, null, "phase_timeout:" + eg.st.phase); return; }
    }
    // B3 ガード: 現在相の必須観測が null (UNKNOWN) の間は核を呼ばない
    if (eg.st.phase === "seek_crystals" && typeof obs.crystalsAlive !== "number") return;
    if (eg.st.phase === "dragon_fight" && typeof obs.dragonAlive !== "boolean") return;
    const before = eg.st.phase;
    const out = stepEndgoal(eg.st, obs);
    eg.st = out.state;
    eg.lastAction = out.action || null;
    if (eg.st.phase !== before) eg.phaseSince = Date.now();
    if (out.milestone) emitEndgoalMilestone(bot, r, out.milestone, null);
    if (eg.st.failed) emitEndgoalMilestone(bot, r, null, eg.st.failed);
    persistEndgoal(bot, r);
  } catch {}
}
function countInv(e) { const out = Object.create(null); const cont = invOf(e); if (cont) for (let i = 0; i < cont.size; i++) { const it = cont.getItem(i); if (it) out[it.typeId] = (out[it.typeId] || 0) + it.amount; } try { const ln = (typeof bodies !== "undefined" && bodies.lentOf) ? bodies.lentOf(e) : null; if (ln) out[ln.typeId] = (out[ln.typeId] || 0) + ln.amount; } catch {} return out; } // v0.5.324 §1: 身体へ貸し出し中の道具も数える
function invDurabilityOf(e) { const cont = invOf(e); return cont ? collectInvDurability(cont) : {}; } // cycle2311: planBootstrap の invDurability 入力の供給者
function hasItem(bot, typeId) { return (countInv(bot)[typeId] || 0) > 0; }
function returnPoint(bot, owner, m) {
  if (m.order.returnTo === "home") { const h = homeOf(bot); if (h && h.dim === bot.dimension.id) return { x: h.x + 0.5, y: h.y + 1, z: h.z + 0.5 }; }
  return { ...owner.location };
}
function behindOf(owner, d) { const vd = (() => { try { return owner.getViewDirection(); } catch { return { x: 0, z: 1 }; } })(); const m = Math.hypot(vd.x, vd.z); const ux = m > 1e-4 ? vd.x / m : 0, uz = m > 1e-4 ? vd.z / m : 1; return { x: owner.location.x - ux * d, y: owner.location.y, z: owner.location.z - uz * d }; } // FW-01 (cycle0537): execTarget の behind と同じ水平正規化
const SCAN_TTL_MS = 4000;         // Phase 0 負荷対策: 型別キャッシュの保持時間 (v0.4.66: 広域化に合わせ 2.5→4 秒)
// フェーズ1 Step1 (xray-removal): 広域列挙 wideQuery は撤去済み。scan 系の発見は ±8 点読み＋観測ゲートと percTargets / survey / 掘削露出が供給源。
// v0.4.68: getBlocks 1 回あたりの体積上限 (fillBlocks と同じ 32768 に合わせる)。超える範囲は分けて問い合わせる
const QUERY_MAX_VOLUME = 32768;
function splitVolume(a, b) {
  const out = [], stack = [[a, b]];
  while (stack.length) {
    const [p, q] = stack.pop();
    const sx = q.x - p.x + 1, sy = q.y - p.y + 1, sz = q.z - p.z + 1;
    if (sx * sy * sz <= QUERY_MAX_VOLUME) { out.push([p, q]); continue; }
    if (sy >= sx && sy >= sz) { const m = p.y + Math.floor(sy / 2) - 1; stack.push([p, { ...q, y: m }], [{ ...p, y: m + 1 }, q]); }
    else if (sx >= sz) { const m = p.x + Math.floor(sx / 2) - 1; stack.push([p, { ...q, x: m }], [{ ...p, x: m + 1 }, q]); }
    else { const m = p.z + Math.floor(sz / 2) - 1; stack.push([p, { ...q, z: m }], [{ ...p, z: m + 1 }, q]); }
  }
  return out;
}
const warnedOnce = new Set();
function warnOnce(key, msg) { if (warnedOnce.has(key)) return; warnedOnce.add(key); console.warn(msg); }
// 0-P S2 (cyc2484): wide/scan gate helpers. Raw candidates only pass here.
const SCAN_OBS_MAX_DIST = 64;
function scanObsProvider(bot){ const dim=bot?.dimension; return (x,y,z)=>{ try{ const b=dim?.getBlock({x,y,z}); return b?(b.typeId??null):null; }catch{ return null; } }; }
function scanObsEye(bot){ const l=bot?.location; return l?{x:l.x,y:l.y+1.6,z:l.z}:null; }
// 0-P S5 (cyc2487): エンティティ知覚のゲート接続。provider/eye は S2 着地の scanObsProvider/scanObsEye を再利用する (同契約の別系統を作らない)。FOV は cyc2491 第1単位で entityVisible が現在の顔の向きを yawDeg として供給し必須化した (安全反応の Tier1 は従来どおり無条件)。見回し feeder の main 接続とブロック側5経路への必須化は第2単位 (BLOCKER 継続)。範囲明記: 距離上限64はゲート上限であり、列挙は現行走査半径 (ENTITY_SCAN_R=32、敵対は dangerR) に閉じる。
function entityVisible(bot, e, opts = {}) { try { if (!bot || !e || !e.location) return false; const eye = scanObsEye(bot); if (!eye) return false; const pt = { x: e.location.x, y: e.location.y + 1.0, z: e.location.z }; const o2 = { ...opts }; const noFov = !!o2.noFov; delete o2.noFov; if (!noFov && !Number.isFinite(o2.yawDeg)) { try { const ry = bot.getRotation?.()?.y; if (Number.isFinite(ry)) o2.yawDeg = ry; } catch {} } return canObserveEntity(scanObsProvider(bot), eye, pt, o2); } catch { return false; } } // 横断基盤 FOV 第1単位 (cyc2491): 現在の顔の向きを yawDeg として供給し正面視野を必須化する (向きが取れない場合は従来どおり LOS のみ)
function gateFirstObserved(bot, raw){ try{ const eye=scanObsEye(bot); if(!eye||!Array.isArray(raw)) return null; let _yaw; try { const ry = bot.getRotation?.()?.y; if (Number.isFinite(ry)) _yaw = ry; } catch {} const passed=gateScanResults(scanObsProvider(bot), eye, raw, {maxDist:SCAN_OBS_MAX_DIST, method:"seen", at:Date.now(), yawDeg:_yaw}); /* FOV第2単位 (cyc2492): scan/wide ゲートへ yaw 供給 */ return passed.length?passed[0].cell:null; }catch{ return null; } }
// (旧 SCAN_SPECIES_PER_TICK は v0.4.64 で廃止: 樹種別分割走査が pending 固着の原因だったため一括走査へ)
function scanCachePeek(r, typeId, bot) {
  const ent = r.mScanMap && r.mScanMap[typeId];
  if (!ent) return { state: "stale" };
  if (Date.now() - ent.at >= ent.ttl) return { state: "stale" };
if (bot && !observationNearby(bot, ent.anchor, SCAN_ANCHOR_R)) return { state: "stale" }; if (ent.loc) { if (bot) { try { if (bot.dimension.getBlock(ent.loc)?.typeId !== typeId || scanBanned(r, ent.loc, typeId, Date.now()) || (isCropBlock(typeId) && !cropMatureAt(bot.dimension, ent.loc, typeId))) return { state: "stale" }; } catch { return { state: "stale" }; } } return { state: "hit", loc: ent.loc }; }
  // Phase2 INSPECT Step2: 失敗過半の走査は absent と偽らない (unknown)。旧形式エントリ (failedCells無し) で loc無しも unknown
  // 0-P S2: absence is never confirmed by scan failure; always unknown
  return { state: "unknown" };
}
// cycle2231 収穫固着是正: 作物は成熟セルのみを走査候補にする (未成熟株の再選択ループ防止)。
// growth が読めない作物は安全側で候補にしない (crop_maturity の fail-closed と同一)。
function cropMatureAt(dim, loc, typeId) {
  if (!isCropBlock(typeId)) return true;
  try { const b = dim.getBlock(loc); let g = null; try { g = b?.permutation?.getState("growth") ?? b?.permutation?.getState("age"); } catch {} return isCropMature(typeId, g); } catch { return false; }
}
function cropCellMature(b, typeId) {
  if (!isCropBlock(typeId)) return true;
  let g = null; try { g = b?.permutation?.getState("growth") ?? b?.permutation?.getState("age"); } catch {}
  return isCropMature(typeId, g);
}
function scanBanned(r, loc, typeId, now) { // cyc2367 HARVEST-OCCLUDED-YOUNG-01: fail-open の ban 述語（例外時は ban されていない側へ倒す）
  try { if (isBanned(loc, typeId, r.mBanKey, r.mBanUntil, now)) return true; } catch {}
  try { if (r.workBan && isWorkBanned(r.workBan, loc, typeId, now)) return true; } catch {}
  try { const z = r.wetZone; if (z && now < z.until && loc && Math.hypot(loc.x - z.x, loc.z - z.z) < z.r) return true; } catch {} return false; // v0.5.327 §2: 水辺の区域の対象は狙わない
}
// Phase1 Step3 (xray-removal): scan candidates are only observation-derived known cells. No enumeration of unknown space.
function collectKnownScanCandidates(r, typeId, surveyLoc) {
  const out = []; const seen = new Set();
  const push = (loc, tid) => { if (!loc || tid !== typeId) return; const k = `${loc.x},${loc.y},${loc.z}`; if (seen.has(k)) return; seen.add(k); out.push({ x: loc.x, y: loc.y, z: loc.z }); };
  const pt = r.percTargets || {};
  for (const k of ["tree", "ore", "crop", "stone"]) if (pt[k]) push(pt[k], pt[k].typeId);
  for (const c of (Array.isArray(r.treeCands) ? r.treeCands : [])) if (c && c.loc) push(c.loc, c.typeId);
  for (const c of (Array.isArray(r.veinCands) ? r.veinCands : [])) if (c && c.loc) push(c.loc, c.typeId);
  if (surveyLoc) push(surveyLoc, typeId);
  return out;
}
function recheckKnownScan(bot, r, typeId, ttlJitter = 0) {
  const now = Date.now();
  if (!r.mScanMap) r.mScanMap = {};
  let surveyLoc = null;
  try { const sv = lookupSurvey(bot, [typeId], Date.now() < (r.mBanUntil || 0) ? r.mBanKey : null, (loc, id) => !!(r.workBan && isWorkBanned(r.workBan, loc, id, now))); if (sv && sv.loc) surveyLoc = sv.loc; } catch {}
  const cands = collectKnownScanCandidates(r, typeId, surveyLoc);
  const raw = []; let checkedCells = 0;
  for (const c of cands) {
    if (scanBanned(r, c, typeId, now)) continue;
    let b = null; try { b = bot.dimension.getBlock({ x: c.x, y: c.y, z: c.z }); } catch {}
    checkedCells++;
    if (!b || b.typeId !== typeId) continue;
    if (!cropCellMature(b, typeId)) continue;
    raw.push({ x: b.location.x, y: b.location.y, z: b.location.z, _dd: Math.hypot(b.location.x - bot.location.x, b.location.y - bot.location.y, b.location.z - bot.location.z) });
  }
  let gated = gateFirstObserved(bot, raw.sort((a, b) => a._dd - b._dd)); try { const vw = visibleWindowHit(bot, r, typeId); const bl0 = bot.location; if (vw && (!gated || Math.hypot(vw.x - bl0.x, vw.y - bl0.y, vw.z - bl0.z) + 0.01 < Math.hypot(gated.x - bl0.x, gated.y - bl0.y, gated.z - bl0.z))) gated = vw; } catch {} // S304-015 (v0.5.309): 既知候補 (遠い木) が通っても、近傍に見えている同種があれば近い方を採る (従来は既知候補が優先で、途中で生えた/植えた近くの木を選ばなかった) // S304-007/001 (v0.5.305): 既知候補に無ければ、近傍窓のうち見えている (露出+視線+視野) セルだけを探す
  r.mScanMap[typeId] = { at: now, ttl: resourceScanTtl(typeId, SCAN_TTL_MS) + ttlJitter, anchor: observationAnchor(bot), loc: gated, checkedCells, totalCells: checkedCells, obs: gated ? { state: "observed", method: "seen", at: now } : null, obsState: gated ? "observed" : "unknown" };
  try { r.lastBlockScan = { typeId, checkedCells, totalCells: checkedCells, at: now }; } catch {}
  return gated;
}
function observationAnchor(bot) { return { dim: bot.dimension.id, pos: { ...bot.location } }; }  function observationNearby(bot, anchor, radius) { return anchor?.dim === bot.dimension.id && dist(bot.location, anchor.pos) < radius; }  function resourceScanTtl(typeId, base) { return /_(log|wood|stem|hyphae)$/.test(typeId) ? base * 3 : base; }  function scanBlockNear(bot, r, typeId, ttlJitter = 0) {
  const pt = r.percTargets || {};
  const now0 = Date.now();
  for (const k of ["tree", "ore", "crop"]) if (pt[k] && pt[k].typeId === typeId && !scanBanned(r, pt[k], typeId, now0)) { const g=gateFirstObserved(bot,[{x:pt[k].x,y:pt[k].y,z:pt[k].z}]); if(g) return g; }
  const now = Date.now();
  if (!r.mScanMap) r.mScanMap = {};
  const ent = r.mScanMap[typeId];
if (ent && now - ent.at < ent.ttl && observationNearby(bot, ent.anchor, SCAN_ANCHOR_R)) { if (!ent.loc) return null; try { if (!scanBanned(r, ent.loc, typeId, now) && bot.dimension.getBlock(ent.loc)?.typeId === typeId && (!isCropBlock(typeId) || cropMatureAt(bot.dimension, ent.loc, typeId))) return ent.loc; } catch {} delete r.mScanMap[typeId]; }
  return recheckKnownScan(bot, r, typeId, ttlJitter);
}
// v0.4.64: 複数IDを1回の走査でまとめて確定させる。原木の樹種別分割走査 (1回2種まで) は
// TTL (2.5〜4.1秒) より一巡 (約5秒) が長く、常に未測定種が残って pending が解けなかった。
// 1走査で全ID分のキャッシュを同時に書くため、状態は必ず揃う。負荷は1種ぶんと同じ。
function scanBlocksNear(bot, r, typeIds) {
  const best = {}; try { visibleWindowScan(bot, r, typeIds); } catch {} // S304-001 (v0.5.305): 複数ID (原木の全樹種) は窓走査を1回にまとめる
for (const id of typeIds) { const cached = scanCachePeek(r, id, bot); best[id] = cached.state === "stale" ? recheckKnownScan(bot, r, id, 0) : cached.loc ?? null; }
  return best;
}
// Phase2 INSPECT 実体 (v0.4.8): scanBlockNear の三状態ラッパ。結果は {state, source, confidence, loc} で返し r.lastInspect へ記録のみ
function inspectBlockNear(bot, r, typeId) {
  let out = null;
  try {
    const pt = r.percTargets || {};
    for (const k of ["tree", "ore", "crop"]) if (pt[k] && pt[k].typeId === typeId && bot?.dimension) { out = { state: "present", source: "perc", confidence: 0.9, loc: { x: pt[k].x, y: pt[k].y, z: pt[k].z } }; break; }
    if (!out) {
      const peek = scanCachePeek(r, typeId, bot);
      if (peek.state === "hit") out = { state: "present", source: "cache", confidence: 1, loc: peek.loc };
      else if (peek.state === "absent") out = { state: "unknown", source: "cache", confidence: 0, loc: null }; // 0-P S2 absent abolished
      else if (peek.state === "unknown") out = { state: "unknown", source: "cache", confidence: 0, loc: null };
      else { const loc = scanBlockNear(bot, r, typeId); const ent = r.mScanMap?.[typeId]; const f = ent?.failedCells ?? 0, t = ent?.totalCells ?? 2601; out = loc ? { state: "present", source: "scan", confidence: 1, loc } : { state: "unknown", source: "scan", confidence: 0, loc: null }; } // 0-P S2
    }
  } catch { out = { state: "unknown", source: "scan", confidence: 0, loc: null }; }
  try { const prev = r.lastInspect; r.lastInspect = { act: "INSPECT", state: out.state, source: out.source, confidence: out.confidence, typeId, at: Date.now() };
    // 6-ML INSPECT 層2 (cycle1923): 整形して commit へ渡す。同 typeId+state の連続観測は間引く (EXPストア占有防止)。素朴形 (ok欠落) の commit は汚染形のため禁止 (a04 §3)
    if (!prev || prev.typeId !== typeId || prev.state !== out.state) commitLastAction(r, { act: "INSPECT", ok: out.state !== "unknown", reason: out.state === "unknown" ? "TARGET_UNKNOWN" : null, item: typeId, via: out.source, at: r.lastInspect.at, detail: { state: out.state, source: out.source, confidence: out.confidence } });
  } catch {}
  return out;
}

// Phase6 段2 C2 (cyc2600): INSPECT 実行手の実API束縛 (観測専用)。判断は inspect_hands.planInspectHand。
// 統括裁定: 影評価時点では r.target を奪わない (mission 実行中の目標競合回避)。範囲外は move を記録のみとし、
// 移動の実束縛は計画復帰経路 (C3) と同一単位で解禁する。読めなかった場合は unknown とし候補を消さない。
function runInspectHand(bot, r, need, suppressHold = false) {
  const out0 = { scope: need?.scope ?? null, item: (typeof need?.item === "string" && need.item) ? need.item : (need?.fact ?? null), fact: need?.fact ?? null, state: "unknown", at: Date.now(), via: need?.via ?? null };
  try {
    const hand = handForNeed(need);
    if (!hand || hand.kind === "observe_source") return out0;
    const wm = wmemOf(bot);
    const dimId = bot.dimension.id;
    let candidates = [];
    try {
      if (hand.candidateSource === "containers" && wm?.knownContainers) candidates = wm.knownContainers(dimId) || [];
      else if (hand.candidateSource === "workstations" && wm?.knownWorkstations) candidates = wm.knownWorkstations(dimId) || [];
    } catch { candidates = []; }
    const plan = planInspectHand(need, { candidates, selfPos: bot.location, suppress: suppressHold ? "hold" : null }); // INSPECT-SUPPRESS-FEEDER-GATE-01: feeder 絞り込みが主ゲート、本引数は直接呼び出し時の二重防御
    if (plan.action === "move") { out0.moveDeferred = r.mission ? "mission_active" : "shadow_feeder"; try { if (plan.target && Number.isFinite(plan.target.x)) { const pk = (need?.scope || "?") + ":" + (out0.item || "?"); out0.moveTarget = { x: Math.floor(plan.target.x), y: Math.floor(plan.target.y), z: Math.floor(plan.target.z) }; if (!r.inspectMovePending || r.inspectMovePending.key !== pk || r.inspectMovePending.target?.x !== out0.moveTarget.x || r.inspectMovePending.target?.z !== out0.moveTarget.z) r.inspectMovePending = { key: pk, need: { scope: need?.scope ?? null, item: out0.item, fact: need?.fact ?? null, via: need?.via ?? null }, target: out0.moveTarget, dim: dimId, at: Date.now(), tries: 0 }; else r.inspectMovePending.at = Date.now(); } } catch {} try { r.lastInspectHand = out0; } catch {} return out0; } // INSPECT-MOVE-BIND-01 (cyc2629): arrival target kept in pending (never writes the move target inside this function; cyc2600 ruling kept). Consumption is in the !consumed branch of the main loop (patch 2)
    if (plan.action !== "run" || !plan.target) { try { r.lastInspectHand = out0; } catch {} return out0; }
    const tp = { x: Math.floor(plan.target.x), y: Math.floor(plan.target.y), z: Math.floor(plan.target.z) };
    let b = null; try { b = bot.dimension.getBlock(tp); } catch { b = null; }
    if (!b) { try { r.lastInspectHand = out0; } catch {} return out0; }
    if (hand.kind === "observe_container") {
      let cont = null; try { cont = b.getComponent("minecraft:inventory")?.container || null; } catch { cont = null; }
      if (cont) {
        const cc = Object.create(null); let total = 0;
        try { for (let i = 0; i < cont.size; i++) { const it = cont.getItem(i); if (it) { cc[it.typeId] = (cc[it.typeId] || 0) + it.amount; total += it.amount; } } } catch {}
        try { if (wm?.recordContainer) wm.recordContainer(tp, dimId, { kind: b.typeId, source: "direct_inspect", confidence: 1, contents: cc }); } catch {}
        out0.state = "present"; out0.count = (typeof out0.item === "string" && cc[out0.item]) ? cc[out0.item] : total;
      } else if (!isContainerBlock(b.typeId)) { out0.state = "absent"; try { if (wm?.forgetContainer) wm.forgetContainer(tp, dimId); } catch {} }
    } else if (hand.kind === "observe_station") {
      if (isSmeltStationId(b.typeId)) { try { if (wm?.recordWorkstation) wm.recordWorkstation(tp, dimId, b.typeId, { source: "direct_inspect", confidence: 1 }); } catch {} out0.state = "present"; }
      else { out0.state = "absent"; try { if (wm?.forgetWorkstation) wm.forgetWorkstation(tp, dimId); } catch {} }
    }
  } catch {}
  try { r.lastInspectHand = out0; } catch {}
  return out0;
}
// Phase2 WITHDRAW 実体 (v0.4.8 Step A): withdraw.js executor へ実API ports を接続する。呼び出し口 (mission/planner) は Step B 以降
function runWithdraw(bot, r, args) {
  const home = args?.from?.home === true ? homeOf(bot) : null;
  const targetPos = home ? { x: home.x, y: home.y, z: home.z } : (args?.from?.block ? { x: args.from.block.x, y: args.from.block.y, z: args.from.block.z } : args?.from);
  const targetDim = home ? home.dim : (args?.from?.block?.dim || args?.from?.dim || bot.dimension.id);
  const getBlockSafe = () => { try { return bot.dimension.getBlock({ x: Math.floor(targetPos.x), y: Math.floor(targetPos.y), z: Math.floor(targetPos.z) }) || null; } catch { return null; } };
  const getSrcCont = () => { const b = getBlockSafe(); if (!b) return null; try { return b.getComponent("minecraft:inventory")?.container || null; } catch { return null; } };
  const slotsOf = (cont) => { const out = []; if (!cont) return out; for (let i = 0; i < cont.size; i++) { let st = null; try { st = cont.getItem(i); } catch {} out.push(st ? { typeId: st.typeId, amount: st.amount, maxAmount: st.maxAmount || 64 } : null); } return out; };
  const key = targetPos && warehouseKeyOf(targetDim, targetPos.x, targetPos.y, targetPos.z); const role = key && resolveRole(r.warehouse, key); if (role === "excluded" || role === "stale") return { ok: false, reason: "PROTECTED_STOCK" }; const stock = key && warehouseStockOf(r.warehouse, key); if (stock?.keep?.[args?.item]) { const available = warehouseAvailable(countItem(slotsOf(getSrcCont()), args.item), stock, args.item); if (available === 0) return { ok: false, reason: "PROTECTED_STOCK" }; args = { ...args, count: Math.min(args.count ?? 1, available) }; } const ex = createWithdrawExecutor({
    readSnapshot: () => {
      const b = (targetDim === bot.dimension.id) ? getBlockSafe() : null;
      let contKnown = false, contPresent = false;
      if (b) { contKnown = true; try { contPresent = !!b.getComponent("minecraft:inventory")?.container; } catch { contKnown = false; } }
      let wasKnown = false; try { const wm = wmemOf(bot); wasKnown = !!(wm?.getContainer && targetPos && wm.getContainer(targetPos, targetDim)); } catch {}
      return { botDim: bot.dimension.id, fromDim: targetDim, distance: targetPos ? dist(bot.location, { x: targetPos.x + 0.5, y: targetPos.y + 0.5, z: targetPos.z + 0.5 }) : null, invKnown: !!invOf(bot), blockReadOk: targetDim !== bot.dimension.id ? true : !!b, blockType: targetDim !== bot.dimension.id ? null : (b ? b.typeId : null), wasKnownContainer: wasKnown, containerKnown: contKnown, containerPresent: contPresent };
    },
    readSrcSlots: () => slotsOf(getSrcCont()),
    readBotSlots: () => slotsOf(invOf(bot)),
    applyTransfer: (srcAfter, dstAfter, transfers) => {
      const sc = getSrcCont(), bc = invOf(bot); if (!sc || !bc) return false;
      for (const t of transfers) {
        let srcStack = null; try { srcStack = sc.getItem(t.srcSlot); } catch {}
        if (!srcStack || t.moved <= 0) continue;
        let give = null; try { give = srcStack.clone(); give.amount = t.moved; } catch { return false; }
        const allowed = warehouseAvailable(countItem(slotsOf(sc), srcStack.typeId), stock, srcStack.typeId);
        if (allowed < t.moved || srcStack.amount < t.moved) return false;
const remain = srcStack.amount - t.moved; try { const next = remain ? srcStack.clone() : undefined; if (next) next.amount = remain; sc.setItem(t.srcSlot, next); } catch { return false; } let rest; try { rest = bc.addItem(give); } catch { try { sc.setItem(t.srcSlot, srcStack); } catch {} return false; } if (rest?.amount) { try { const restore = srcStack.clone(); restore.amount = remain + rest.amount; sc.setItem(t.srcSlot, restore); } catch { try { bot.dimension.spawnItem(rest, bot.location); } catch {} return false; } }
      }
      return true;
    },
    onScanned: (info) => { try { const wm = wmemOf(bot); if (wm?.recordContainer && targetPos) wm.recordContainer(targetPos, targetDim, { kind: info.blockType || undefined, source: "direct_inspect", confidence: 1, ...(info?.contents && typeof info.contents === "object" ? { contents: info.contents } : {}) }); } catch {} }, // Step2 (v0.4.18): contents が載っているときだけ転送
    onForget: () => { try { const wm = wmemOf(bot); if (wm?.forgetContainer && targetPos) wm.forgetContainer(targetPos, targetDim); } catch {} },
  }, { extraContainers: OF_CONTAINERS });
  const res = ex.withdraw(args);
  recordWithdraw(bot, r, res);
  return res;
}
// Phase2 WITHDRAW Step B (v0.4.11): 既知コンテナ候補の供給。在庫は world_memory が保持しないため断定せず、確定は executor の stock が担う
function buildWithdrawCandidate(bot, r, m, step) {
  try {
    if (!m) return null;
    const wm = wmemOf(bot);
    const list = wm?.knownContainers ? wm.knownContainers(bot.dimension.id) : [];
    if (!(r.withdrawBlocked instanceof Set)) r.withdrawBlocked = new Set();
    return selectWithdrawCandidate({ stepType: step?.type, detour: m.detour, blockedStatus: m.blocked, need: step?.need, have: step?.have, now: Date.now(), cooldownUntil: r.withdrawCooldownUntil || 0, item: step?.target, logBlockIds: LOG_BLOCK_IDS, containers: list, selfPos: bot.location, dim: bot.dimension.id, blockedKeys: r.withdrawBlocked, stepIndex: m.currentStep });
  } catch { return null; }
}
// Phase2 WITHDRAW Step B: 実行結果の後処理。確定情報だけ blocked 集合へ、unknown 系は cooldown のみ。進捗は measure() 実測のみ (二重計上禁止)
function handleWithdrawResult(bot, r, m, cand, res) {
  try {
    if (!(r.withdrawBlocked instanceof Set)) r.withdrawBlocked = new Set();
    const key = `${m?.currentStep ?? 0}:${cand.dim || bot.dimension.id}:${cand.x},${cand.y},${cand.z}:${cand.item}`;
    const block = () => { r.withdrawBlocked.add(key); if (r.withdrawBlocked.size > 64) { const cur = `${m?.currentStep ?? 0}:`; r.withdrawBlocked = new Set([...r.withdrawBlocked].filter((k) => String(k).startsWith(cur))); } }; // cycle2333 WITHDRAW-BLOCKED-CLEARALL 是正: 全消去をやめ現ステップ以外のキーだけ落とす (候補枯渇の完了状態へ到達可能にする)
    const cool = () => { r.withdrawCooldownUntil = Date.now() + 30000; };
    if (!res) { cool(); return; }
    if (res.ok) { if (res.detail?.partial && (res.detail.stock ?? 0) <= (res.detail.taken ?? 0)) block(); return; }
    switch (res.reason) {
      case "ITEM_NOT_FOUND": case "TARGET_MISSING": case "NOT_A_CONTAINER": case "WRONG_DIMENSION": block(); break;
      case "TARGET_UNKNOWN": case "VERIFY_FAILED": case "API_ERROR": cool(); break;
      case "INVENTORY_FULL": case "OUT_OF_RANGE": case "NOT_IMPLEMENTED": break;
      default: cool(); break;
    }
  } catch {}
}
function itemTypeOf(e) { try { return e.getComponent("minecraft:item")?.itemStack?.typeId || null; } catch { return null; } }
const LOG_BLOCK_IDS = ["minecraft:oak_log", "minecraft:spruce_log", "minecraft:birch_log", "minecraft:jungle_log", "minecraft:acacia_log", "minecraft:dark_oak_log", "minecraft:mangrove_log", "minecraft:cherry_log", "minecraft:pale_oak_log"];

// ---------- v0.4.66: チャンク調査 (区画 = 4×4 チャンク = 64×64 ブロック、高さ全体) ----------
// リゼのいる区画を 1 tick に 1 チャンクずつ観測パスし、実際に観測した原木と鉱石の位置だけを記録する (フェーズ1 Step2)。
// 隠れた鉱石は分からない。見つからなければ mission 側の探索が「まだ調べていない隣の区画」へ向かう。
// チャンクは読み込まれている必要があるため、エンティティ側に minecraft:tick_world (半径4チャンク) を付けて、
// リゼ自身がチャンクローダーとして周囲を読み込み続ける。
const ORE_IDS = ["coal_ore", "deepslate_coal_ore", "iron_ore", "deepslate_iron_ore", "copper_ore", "deepslate_copper_ore",
  "gold_ore", "deepslate_gold_ore", "redstone_ore", "deepslate_redstone_ore", "lit_redstone_ore", "lit_deepslate_redstone_ore",
  "lapis_ore", "deepslate_lapis_ore", "diamond_ore", "deepslate_diamond_ore", "emerald_ore", "deepslate_emerald_ore",
  "nether_gold_ore", "quartz_ore", "ancient_debris"].map((x) => "minecraft:" + x);
const SURVEY_IDS = [...LOG_BLOCK_IDS, ...ORE_IDS];
const REGION_SIZE = 64;                 // 4 チャンク
const SURVEY_TTL_MS = 15 * 60 * 1000;   // 調査結果の保持時間
const SURVEY_HITS_CAP = 96;             // 区画ごと・種類ごとに覚える位置の上限
// フェーズ1 Step2 (xray-removal): survey は列挙しないため、隠れ件数に依存する切断・分割は存在しない。
const EXPLORE_MAX_RING = 3;             // 探索開始区画から何区画先まで調べに行くか (±3 = 7×7 区画 ≒ ±220 ブロック)
const surveys = new Map();              // "dim:rx,rz" -> { dim, rx, rz, at, doneMask, fails, hits: { typeId: [{x,y,z}] } }
let surveyLatch = createSurveyLatch(); // cycle0628: 旧 surveyBroken (恒久ラッチ) を survey_broken.js のラッチ (クールダウン回復つき) へ置換
let surveyGlobalEvents = []; // cycle0628: 区画隔離イベントの直近ログ (全体 trip の拡散判定用)
let surveySlowUntil = 0;
let surveyRR = 0; // 調査する区画の巡回カウンタ (今いる区画を優先しつつ、隣の区画も少しずつ進める)
const regionOf = (x, z) => ({ rx: Math.floor(x / REGION_SIZE), rz: Math.floor(z / REGION_SIZE) });
const surveyKeyOf = (dimId, rx, rz) => `${dimId}:${rx},${rz}`;
function surveyFresh(sv) { return !!sv && Date.now() - sv.at < SURVEY_TTL_MS; }
// F1分離 (cycle1909): surveyDone は「調べ終えた事実」のラッチ述語。鮮度は含めない。
// ヒットの新しさは surveyFresh / hintFresh 側が従来どおり at+TTL で判定する (読み手は分離済み)。
function surveyDone(sv) { return !!sv && sv.doneMask === 0xffff && sv.doneAt != null; }
// 完了の書き込みはこの1箇所に寄せる: doneMask と doneAt と at を同一 now で書く。
function markSurveyDone(sv) { const now = Date.now(); sv.doneMask = 0xffff; sv.doneAt = now; sv.at = now; }
function surveyAvailable() { try { surveyLatch = recoverSurveyLatch(surveyLatch, Date.now()).latch; } catch {} return surveyLatchAvailable(surveyLatch, Date.now()); } // cycle0628: 述語の呼び出し時に遅延回復を書き戻す / フェーズ1 Step2: survey は列挙 API を使わないため列挙 API の有無に紐付けない
function requestSurvey(dimId, rx, rz, prio = 1) {
  if (!surveyAvailable()) return null;
  const key = surveyKeyOf(dimId, rx, rz);
  let sv = surveys.get(key);
  if (!sv) { sv = { dim: dimId, rx, rz, at: Date.now(), doneMask: 0, obsMask: 0, doneAt: null, fails: 0, hits: {}, wantAt: Date.now() }; surveys.set(key, sv); }
  else if (!surveyFresh(sv) && !surveyDone(sv)) { // SURVEY-PARTIAL-UNLOADED-RESET 是正 (cycle0252 案A): 部分進捗 (doneMask!=0) かヒットがある区画は鮮度切れで消さず at だけ打ち直す (調べた事実は鮮度と分離)。hits/seen は対で保持し units も保持する。陳腐ヒットの誤誘導は lookupSurvey の実ブロック再検証で止まる
    if ((sv.obsMask || 0) !== 0 || (sv.lookMask || 0) !== 0 || sv.doneMask !== 0 || (sv.hits && Object.keys(sv.hits).length > 0)) { sv.at = Date.now(); } // SURVEY-PARTIAL-RESET-DONEMASK-DEAD-01 (cyc2644): doneMask は完了時 0xffff か 0 しか取らず部分進捗は obsMask/lookMask 側にあるため、観測済み事実も保持条件に含める
    else { sv.doneMask = 0; sv.obsMask = 0; sv.doneAt = null; sv.fails = 0; sv.hits = {}; sv.seen = {}; sv.nextIdx = 0; sv.lookMask = 0; sv.at = Date.now(); } // survey 案R (cycle2036): seen も hits と対で初期化 / 0-O1 (cyc2510): 観測被覆も対で初期化
  }
  // ラッチ済み sv は失効しても作り直さない: doneMask/doneAt/hits は保持し、wantAt/prio のみ更新する。
  sv.wantAt = Date.now(); sv.prio = prio;
  if (surveys.size > 400) { const old = pickSurveyEvictions([...surveys.entries()].filter(([k]) => k !== key), 100, Date.now(), SURVEY_TTL_MS); for (const [k] of old) surveys.delete(k); } // survey 案C (cycle2006): 複合削除キー (survey_evict.js) / SURVEY-EVICT-SELF-01 是正 (cyc2628): 要求中エントリ自身は容量削除の候補から除外し、戻り値の孤児化を防ぐ
  return sv;
}
// フェーズ1 Step2: recordHit の呼び出しは noteSurveyObservation 経由のみ。供給源はゲート通過済みの観測だけ (知覚ライト seen / 掘削露出 dug / scan の gated 結果)。
// フェーズ1 Step2 (xray-removal): survey の供給源は「実際に観測したセル」だけ。列挙はしない。
// 呼び出し側はゲート (露出+LOS+FOV / dug は掘削露出) を通過した観測だけを渡すこと。
// 区画が未登録 (requestSurvey されていない) なら索引化しない。重複・上限は recordHitReservoir が担保する。
function noteSurveyObservation(dimId, loc, typeId) {
  try {
    if (!loc || !typeId || !SURVEY_IDS.includes(typeId)) return false;
    const rg = regionOf(loc.x, loc.z);
    const sv = surveys.get(surveyKeyOf(dimId, rg.rx, rg.rz));
    if (!sv) return false;
    recordHit(sv, typeId, { x: loc.x, y: loc.y, z: loc.z });
    return true;
  } catch { return false; }
}
function recordHit(sv, id, loc) {
  recordHitReservoir(sv, id, loc, SURVEY_HITS_CAP); // survey 案R (cycle2036): drop-new を廃しリザーバサンプリングへ委譲 (survey_reservoir.js が単一の正)
}
// survey 用の観測者 eye (0-P S3 / フェーズ1 Step2 で存続)。
function surveyEyeFor(dim, cx, cz) { try { let best = null, bd = Infinity; for (const e of dim.getEntities({ type: BOT_ID })) { const d = Math.hypot(e.location.x - (cx * 16 + 8), e.location.z - (cz * 16 + 8)); if (d < bd) { bd = d; best = e; } } let _sy; try { const ry = best.getRotation?.()?.y; if (Number.isFinite(ry)) _sy = ry; } catch {} return best ? { x: best.location.x, y: best.location.y + 1.6, z: best.location.z, yawDeg: _sy } : null; /* FOV第2単位 (cyc2492): survey 観測者の向きも eye へ記録しゲートへ渡す */ } catch { return null; } }
// フェーズ1 Step2 (xray-removal): 1 チャンク分の「観測パス」。ブロック列挙は一切しない。
// 役割は (1) 観測者が認識距離内にいることの確認 (2) 実 yaw の見回し被覆への記録 (3) そのチャンクを観測パス済み (sv.obsMask) にすること、だけ。
// ヒットはフィーダ (noteSurveyObservation) が供給し、本関数は供給しない。
// Returns: "observed" | "partial" (向き不明で被覆が進まない) | "unloaded" (観測者不在・距離外)
function surveyObserveChunk(sv, idx) {
  const dim = world.getDimension(sv.dim);
  const cx = sv.rx * 4 + (idx & 3), cz = sv.rz * 4 + (idx >> 2);
  const eye = surveyEyeFor(dim, cx, cz); if (!eye) return "unloaded";
  const dCentre = Math.hypot(eye.x - (cx * 16 + 8), eye.z - (cz * 16 + 8));
  if (!(dCentre <= 64)) return "unloaded";
  if (!Number.isFinite(eye.yawDeg)) return "partial";
  try { sv.lookMask = noteSurveyLook(sv.lookMask || 0, eye.yawDeg); } catch {}
  if (!sv.obsMask) sv.obsMask = 0;
  sv.obsMask |= (1 << idx);
  return "observed";
}
// 調査の実行: 毎 tick、待ちのある区画を 1 チャンクだけ進める (重い時は間引く)
system.runInterval(() => {
  if (!surveyAvailable() || Date.now() < surveySlowUntil) return;
  const queue = [];
  for (const v of surveys.values()) if (surveyFresh(v) && v.doneMask !== 0xffff && Date.now() - (v.wantAt || 0) < 10000 && !(v.quarantinedUntil > Date.now()) && !(v.unloadedUntil > Date.now())) queue.push(v); // cycle0628: 隔離中の区画は選ばない (隔離は当該区画だけ・全体は止めない) / cyc2369 SURVEY-UNLOADED-NOEXIT-01: unloaded 一時除外中も選ばない
  if (!queue.length) return;
  queue.sort((a, b) => (b.prio || 0) - (a.prio || 0) || (b.wantAt || 0) - (a.wantAt || 0));
  // 偶数 tick は最優先 (今いる区画)、奇数 tick は残りを順番に。今いる区画が終わっていれば隣だけを進める
  surveyRR++;
  const sv = (surveyRR % 2 === 0 || queue.length === 1) ? queue[0] : queue[1 + (Math.floor(surveyRR / 2) % (queue.length - 1))];
  const start = sv.nextIdx || 0;
  for (let k = 0; k < 16; k++) {
    const idx = (start + k) % 16;
    if (sv.doneMask & (1 << idx)) continue;
    const t0 = Date.now();
    let res = "error"; try { res = surveyObserveChunk(sv, idx); } catch { res = "error"; }
    const ms = Date.now() - t0;
    if (ms > 25) surveySlowUntil = Date.now() + ms * 2; // 処理落ち防止: 重かった分だけ次を遅らせる
    sv.nextIdx = (idx + 1) % 16;
    if (res === "observed") { sv.fails = 0; sv.unloadedStreak = 0; sv.at = Date.now(); sv.wantAt = sv.at; if ((sv.obsMask || 0) === 0xffff && lookCoverageComplete(sv.lookMask || 0) && sv.doneAt == null) markSurveyDone(sv); } // フェーズ1 Step2: 完了は「全チャンク観測パス済み＋全方向を実際に観測した」の両立でのみ
    else if (res === "partial") { sv.fails = 0; sv.unloadedStreak = 0; sv.at = Date.now(); sv.wantAt = sv.at; } // cyc2367 SURVEY-WANTAT-FREEZE-01 // B-prime: progress refreshes freshness only / cycle0628: 進捗で fails リセット (survey_broken.js の nextFails と同義。断片抽出ハーネスと両立させるため実行部は自己完結形で書く)
    else if (res === "error") { sv.fails++; if (sv.fails > 40) { sv.quarantinedUntil = Date.now() + 900000; sv.fails = 0; /* cycle0659: reset fails on quarantine */ try { surveyGlobalEvents = pruneGlobalErrorEvents([...surveyGlobalEvents, { key: surveyKeyOf(sv.dim, sv.rx, sv.rz), at: Date.now() }], Date.now()); if (shouldTripGlobalLatch(surveyGlobalEvents, Date.now())) { surveyLatch = tripSurveyLatch(surveyLatch, Date.now()); console.warn("[LIZE] chunk survey paused (failures spread across regions, cooldown recovery)"); } } catch {} } } // cycle0628: 単一区画の失敗では全体を止めず当該区画だけ15分隔離。全体停止は複数区画への拡散時のみ＋5分クールダウンで回復 (恒久ラッチ surveyBroken は廃止)
    else if (res === "unloaded") { sv.unloadedStreak = (sv.unloadedStreak || 0) + 1; if (sv.unloadedStreak >= 32) { sv.unloadedUntil = Date.now() + 60000; sv.unloadedStreak = 0; } } // cyc2369 SURVEY-UNLOADED-NOEXIT-01: 失敗でも進捗でもないので fails には載せず、専用カウンタ32回(2巡)で60秒の一時除外にする
// unloaded は次の tick に別のチャンクを試す (リゼが近づけば読み込まれる)
    break;
  }
}, 1);
// 調査結果から、指定 ID の一番近い位置を探す (ban 中の位置は除く)。現物が変わっていたら記録から消す
function lookupSurvey(bot, ids, banKey = null, skipFn = null) { // LOG-SCAN-BAN-SHADOW-01 (cyc2456): 任意 skipFn
  if (!surveyAvailable()) return null;
  const dimId = bot.dimension.id, p = bot.location;
  const { rx, rz } = regionOf(p.x, p.z);
  const want = new Set(ids);
  const cands = [];
  for (const sv of surveys.values()) {
    if (sv.dim !== dimId || (!surveyFresh(sv) && !surveyDone(sv))) continue; // cyc2363 A13 RESID-A13-01: done ラッチ済み区画の記録済みヒットは鮮度で捨てない (現物は下の getBlock 再検証で淘汰される)
    if (Math.abs(sv.rx - rx) > EXPLORE_MAX_RING + 1 || Math.abs(sv.rz - rz) > EXPLORE_MAX_RING + 1) continue;
    for (const id of Object.keys(sv.hits)) {
      if (!want.has(id)) continue;
      for (const loc of sv.hits[id]) {
        if (banKey && matchesBan(loc, id, banKey)) continue; // queue0-A bug2 (cycle1728): trunk-unit ban matching
        if (skipFn) { try { if (skipFn(loc, id)) continue; } catch {} }
        const dx = loc.x - p.x, dy = loc.y - p.y, dz = loc.z - p.z;
        cands.push({ sv, id, loc, d: dx * dx + dz * dz + dy * dy * 2.25 });
      }
    }
  }
  cands.sort((a, b) => a.d - b.d);
  for (const c of cands.slice(0, 12)) {
    let b = null; try { b = bot.dimension.getBlock(c.loc); } catch {}
    if (!b) continue; // PK-0117-01 B最小形 (cycle0153): 未読候補はその回だけ不採用 (記録は消さない)
    if (b && b.typeId !== c.id) { const arr = c.sv.hits[c.id]; const i = arr.indexOf(c.loc); if (i >= 0) arr.splice(i, 1); continue; } // もう無い (掘られた等)
    if (b && !cropMatureAt(bot.dimension, c.loc, c.id)) continue; // cycle2311: survey 経由でも未成熟作物は候補にしない (記録は消さない: 成熟すれば候補に戻る)
    return { loc: { ...c.loc }, typeId: c.id };
  }
  return null;
}
// 探索: 中心区画から近い順に、まだ調べ終えていない区画を返す。全部調べ終えていれば null
function nextExploreRegion(dimId, center, from, skip) {
  const c = regionOf(center.x, center.z); const nowS = Date.now();
  const list = [];
  for (let dx = -EXPLORE_MAX_RING; dx <= EXPLORE_MAX_RING; dx++) for (let dz = -EXPLORE_MAX_RING; dz <= EXPLORE_MAX_RING; dz++) {
    const rx = c.rx + dx, rz = c.rz + dz;
    if (surveyDone(surveys.get(surveyKeyOf(dimId, rx, rz)))) continue; if (skip && skip[`${dimId}:${rx},${rz}`] > nowS) continue; // S304-001 (v0.5.305): 近づけなかった区画は一定時間候補から外す
    const mx = rx * REGION_SIZE + REGION_SIZE / 2, mz = rz * REGION_SIZE + REGION_SIZE / 2;
    const ring = Math.max(Math.abs(dx), Math.abs(dz));
    list.push({ rx, rz, x: mx, z: mz, ring, d: Math.hypot(mx - from.x, mz - from.z) });
  }
  if (!list.length) return null;
  list.sort((a, b) => a.ring - b.ring || a.d - b.d); // 内側の輪から、今いる場所に近い順
  return list[0];
}
// ---------- v0.4.66: 地下の対象へのトンネル掘り ----------
// 対象が地中にあって立ち位置が無いとき、1×2 の通路を階段状に掘って近づく。溶岩が隣接するマスは掘らない。
const TUNNEL_DIG_PER_TICK = 6; // 1 マスあたりの掘り回数の上限 (石 4・深層岩 6)
// 真上に「地形」の固いブロック (葉・原木・草花は数えない) が 2 つ以上あれば地中とみなす。
// 木の幹は真上が葉や原木なので地中にならない (以前は葉で地中と誤判定し、空中をトンネル掘りで 1 秒 1 マスずつ進んでいた)
function isUnderground(bot, loc) {
  try {
    const dim = bot.dimension; const top = dim.getTopmostBlock({ x: loc.x, z: loc.z });
    if (!top || top.location.y <= loc.y) return false;
    // cycle1400: 数え上げは underground_math の純粋核へ移譲 (規則は同一、雪層の扱いをテストで固定)
    return isUndergroundColumn((y) => { try { const b = dim.getBlock({ x: loc.x, y, z: loc.z }); return b ? b.typeId : null; } catch { return null; } }, solidOfTypeId, loc.y, top.location.y);
  } catch { return false; }
}
function shouldTunnel(bot, r, loc) {
  // H0900-T1 (cycle0955): 地表作物は tunnel 適格外 (work 経路固定)。継続判定より先に置き、誤発動した tunnel も作物対象では継続しない
  try { const tb = bot.dimension.getBlock(loc); if (tb && isCropBlock(tb.typeId)) return false; } catch {}
  const eye = { x: bot.location.x, y: bot.location.y + 1.6, z: bot.location.z };
  if (dist(eye, { x: loc.x + 0.5, y: loc.y + 0.5, z: loc.z + 0.5 }) <= WORK_REACH) return false; // 手が届くなら普通に掘る
  if (r.tunnel && r.tunnel.key === `${loc.x},${loc.y},${loc.z}`) return true;                       // 掘り始めたら続ける
  return !workStandPoint(bot, loc) || isUnderground(bot, loc);
}
// LIQUID-STAND-ESCAPE-01 (v0.5.269): 水・溶岩の上/中で採掘系の処理が止まる問題の一般解。
// 液体判定は水・溶岩を区別せず (isLiquid または typeId)、乾いた立ち位置 (足・頭が空気、足元が液体でない固体、
// 足・足元の水平4近傍に液体なし) を近傍から探して退避する。採掘の起点を液体の上に置かない。
function cellLiquidAt(dim, x, y, z) { try { const b = dim.getBlock({ x, y, z }); if (!b) return null; if (b.isLiquid) return true; const id = b.typeId || ""; return (/(^|:)(flowing_)?(water|lava)$/.test(id)); } catch { return null; } }
function standOnLiquid(dim, pos) {
  const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
  return cellLiquidAt(dim, x, y, z) === true || cellLiquidAt(dim, x, y - 1, z) === true;
}
function dryStandOk(dim, x, y, z) {
  try {
    const f = dim.getBlock({ x, y, z }), h = dim.getBlock({ x, y: y + 1, z }), b = dim.getBlock({ x, y: y - 1, z });
    if (!f || !h || !b) return false;
    if (f.typeId !== "minecraft:air" || h.typeId !== "minecraft:air") return false;
    if (b.isLiquid || !solidOfTypeId(b.typeId)) return false;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { if (cellLiquidAt(dim, x + dx, y, z + dz) === true || cellLiquidAt(dim, x + dx, y - 1, z + dz) === true) return false; }
    return true;
  } catch { return false; }
}
function findDryStand(dim, near, radius = 8, accept = () => true) {
  const cx = Math.floor(near.x), cy = Math.floor(near.y), cz = Math.floor(near.z);
  for (let rr = 1; rr <= radius; rr++) {
    let best = null;
    for (let dx = -rr; dx <= rr; dx++) for (let dz = -rr; dz <= rr; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== rr) continue;
      for (const dy of [0, 1, -1, 2, -2, 3]) {
        if (accept({ x: cx + dx + 0.5, y: cy + dy, z: cz + dz + 0.5 }) && dryStandOk(dim, cx + dx, cy + dy, cz + dz)) { const d = Math.hypot(dx, dz) + Math.abs(dy) * 0.5; if (!best || d < best.d) best = { x: cx + dx + 0.5, y: cy + dy, z: cz + dz + 0.5, d }; break; }
      }
    }
    if (best) return { x: best.x, y: best.y, z: best.z };
  }
  return null;
}
// 採掘系の作業中に液体の上/中で一定時間動けていなければ、対象を見切って乾いた場所へ退避する。
// 戻り値 true の間は退避移動中 (呼び出し側が r.target を退避先へ固定する)。
function tickLiquidEscape(bot, owner, r) {
  try {
    const now = Date.now(), pos = bot.location, dim = bot.dimension;
    const busy = (r.mission && r.mission.status === "active") || r.longtask || r.waterExit; if (r.waterExit && typeof tickWaterExit === "function") return tickWaterExit(bot, owner, r, now);
    if (r.liquidEscape) {
      const e = r.liquidEscape;
      const why = liquidEscapeEnd(bot, r, e, pos, busy, now);
      if (!why) return true; if (e.zone) noteFail(bot, "liquid:zone_arrive", new Error(`why=${why} left=${Math.round(dist(pos, e.dest))} took=${Math.round((now - e.startedAt) / 1000)}s`)); if (busy && why !== "arrived") rejectLiquidDestination(bot, r, e.dest, why); r.liquidEscape = null;
    }
    const wet = standOnLiquid(dim, pos); if (busy && !wet && r.liquidRecovery && typeof recoveryFooting === "function" && recoveryFooting(dim,cellOfLiquidEscape(pos))) { if (typeof queueRecoveryTerminal === "function") queueRecoveryTerminal(r,"resume"); noteFail(bot,"liquid:recovery_resume",new Error("kind=transit_or_recovered via=initial_escape")); } if (!busy || !wet) { r.liquidRecovery = null; r.liquidSince = null; r.headWetSince = 0; return false; } if (r.digUp?.why === "liquid_no_dest") return true; if (typeof liquidEscapeNeeded === "function" && !liquidEscapeNeeded(bot, r, pos, now) && !r.liquidRecovery) { r.liquidSince = null; return false; }
    if (r.liquidWhy !== "drown" && !r.liquidRecovery && (!r.liquidSince || Math.hypot(pos.x - r.liquidSince.x, pos.z - r.liquidSince.z) > 3)) { r.liquidSince = { at: now, x: pos.x, z: pos.z }; return false; }
    if (r.liquidWhy !== "drown" && !r.liquidRecovery && now - r.liquidSince.at < 4000) return false;
    r.liquidSince = null; const recovery = r.liquidRecovery ??= { at: now, rejected: new Set(), tries: 0, dug: false, origin: { ...pos }, cause: r.liquidWhy, toward: r.target && { ...r.target } }; if (recovery.tries >= 6 || now - recovery.at >= 60000) return finishFailedLiquidEscape(bot, owner, r, recovery); if (r.liquidWhy === "footing" && !recovery.filled && fillLiquidNear(bot, r, cellOfLiquidEscape(pos), "escape_footing")) { recovery.filled = true; r.target = { ...pos }; return true; }
    // 今の対象・掘進状態を畳む (同じ場所へ戻らないよう対象は短期 ban)
    try { if (typeof noteLiquidEscape === "function") noteLiquidEscape(bot, r, pos, now); } catch {} const huntChase = typeof isHuntChase === "function" && isHuntChase(r); try { if (huntChase) { /* v0.5.328 §A: 狩りの追跡中は対象を消さない (326 の形)。327 は個体を 45 秒外して対象を消し、撃破まで届かなくなった */ } else if (r.mTargetLoc) { try { if (!r.workBan) r.workBan = createWorkBanState(); recordWorkBan(r.workBan, r.mTargetLoc, r.mTargetType, now, 600000); } catch {} /* A6 §2 (v0.5.320): 単一枠の 120 秒 ban に加え、複数保持の workBan に 10 分 */ r.mBanKey = banKeyFor(r.mTargetLoc, r.mTargetType) || r.mTargetKey; r.mBanUntil = now + 120000; r.mTargetLoc = null; r.mTargetKey = ""; r.mTargetSince = now; } } catch {}
    r.work = null; r.tunnel = null; r.d2Anchor = null; r.spiral = null; r.mineDir = null;
    const dest = chooseLiquidEscape(bot, owner, r, pos, now, huntChase);
    noteFail(bot, "liquid:stand_escape", new Error(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)} dest=${dest ? "ok" : "none"}${r.wetZone ? ` zone_d=${Math.round(Math.hypot(pos.x - r.wetZone.x, pos.z - r.wetZone.z))} zone_live=${now < r.wetZone.until ? 1 : 0} moves=${r.zoneMoves || 0}` : ""}${r.huntWaterWait ? " hunt" : ""}`)); // v0.5.328 §D: 区域移動の後の退避が、元の区域から何ブロックの所で起きたか
    if (!dest) { if (!recovery.dug && startDigUp(bot, r, "liquid_no_dest")) { recovery.dug = true; r.mineLeg = null; r.tunnelExiting = false; return true; } return finishFailedLiquidEscape(bot, owner, r, recovery); }
    recovery.tries++; r.liquidEscape = { dest: dest.point, startedAt: now, until: Math.min(now + (dest.zone ? 45000 : 12000), recovery.at + 60000), zone: dest.zone, float: dest.float }; r.simMove = null;
    if (!r.liquidWarnAt || now - r.liquidWarnAt > 60000) { r.liquidWarnAt = now; try { say(owner, bot, r.liquidWhy === "drown" ? "息が続かないので、いったん水から上がります" : "足元が水や溶岩で掘れません。乾いた場所へ移ってやり直します", true); } catch {} }
    return true;
  } catch { return false; }
}
function lavaNear(dim, c) {
  for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    try { const b = dim.getBlock({ x: c.x + dx, y: c.y + dy, z: c.z + dz }); if (b && b.typeId.includes("lava")) return true; } catch {}
  }
  return false;
}
function abandonTunnel(bot, owner, r, why) {
  r.mBanKey = banKeyFor(r.mTargetLoc, r.mTargetType) || r.mTargetKey; r.mBanUntil = Date.now() + 120000; r.mTargetLoc = null; r.mTargetKey = ""; r.mTargetSince = Date.now(); // queue0-A bug2 (cycle1728): trunk-unit ban
  r.tunnel = null; r.d2Anchor = null; r.work = null;
  try { r.lastBreak = { act: "BREAK", ok: false, reason: why, item: null, at: Date.now() }; commitLastAction(r, r.lastBreak); } catch {}
  if (!r.tunnelWarnAt || Date.now() - r.tunnelWarnAt > 60000) { r.tunnelWarnAt = Date.now(); try { say(owner, bot, why === "LAVA" ? "その先は溶岩があります。別の鉱石を探します" : "そこへは掘り進めませんでした。別のものを探します", true); } catch {} }
}
// 掘った道をたどって地上へ戻る。掘り作業中でなく、地中にいて、行き先が 6 ブロック以上先のときだけ
function exitTunnelIfNeeded(bot, r) {
  try { if (typeof noteBreadcrumb === "function") noteBreadcrumb(bot, r); if (r.excWalk || r.waterExit || r.liquidEscape) return; if (typeof tickDigUp === "function" && tickDigUp(bot, r)) return; // B1
    if (!r.tunnelPath || !r.tunnelPath.length) { if (r.tunnelExiting) { try { noteFail(bot, "tunnel:exit_done", new Error(`steps=${r.exitSteps || 0} climbs=${r.exitClimbs || 0}`)); } catch {} } r.tunnelExiting = false; r.tunnelExitHold = null; return; }
    if (r.tunnelExiting && r.work) r.work = null; // 戻る間は掘りかけを捨てる
    const p = bot.location; if (!r.tunnelExiting && typeof redirectMiningExit === "function" && redirectMiningExit(bot, r)) return;
    const last = r.tunnelPath[r.tunnelPath.length - 1]; if (r.tunnelExiting && typeof exitRejoin === "function" && exitRejoin(bot, r, p)) return;
    if (dist(p, last) > 16) { r.tunnelPath = []; r.tunnelExiting = false; r.tunnelExitHold = null; return; } // 呼び戻し等の別手段で離れた: 道はもう使わない
    if (!r.tunnelExiting) {
      // v0.4.68: 手の届かない場所の古い作業 (掘り終えた後に残った r.work) は「作業中」とみなさない
      let working = !!(r.work && r.work.loc && Date.now() - (r.work.touchedAt || 0) < 3000 && dist({ x: p.x, y: p.y + 1.6, z: p.z }, { x: r.work.loc.x + 0.5, y: r.work.loc.y + 0.5, z: r.work.loc.z + 0.5 }) <= WORK_REACH + 1);
      if (working) { try { const wb = bot.dimension.getBlock(r.work.loc); if (!wb || wb.typeId !== r.work.typeId) { working = false; r.work = null; } } catch {} } // 掘り終えて空気になった作業は捨てる
      if (r.tunnel || working || !r.target || dist(p, r.target) < 6) return;
      // 帰り道が残っている = 自分で掘ったトンネルの中。真上が自分で掘った縦穴だと地形判定では地上に見えるので、記録で判断する
      if (typeof countMiningExit === "function") countMiningExit(r); r.tunnelExiting = true; r.exitSteps = 0; r.exitClimbs = 0; try { noteFail(bot, "tunnel:exit_start", new Error(`path=${r.tunnelPath.length} body=${!!(bodies.available && r.body)} d_last=${dist(p, last).toFixed(1)}`)); } catch {} // 戻り始めたら入口まで戻り切る (地表の手前で止まると、斜めの通路から出られない)
    }
    let step = null;
    for (let i = 0; i < 4 && r.tunnelPath.length; i++) {
      const cand = r.tunnelPath.pop(); if (typeof rejectedClimbEdge === "function" && rejectedClimbEdge(bot, r, cand)) { r.tunnelExiting = false; r.tunnelExitHold = null; startDigUp(bot, r, "exit_hold"); return; }
      const g = tunnelGateDest(bot, r, cand); // queue3 step3: 帰路も tunnel ゲート経由 (再充填セルへ無検査で入らない)
      if (!g.dest && g.action === "digging") { r.tunnelPath.push(cand); r.target = { x: p.x, y: p.y, z: p.z }; break; } /* v0.5.326 §1: 掘削中は exit_hold の時計を進めない */ if (!g.dest) { // hold: step not consumed (returned to path). cycle0033 F4: cumulative hold clock (branchmine holdHeld shape); over 30s discard path and delegate to normal movement
        r.tunnelPath.push(cand);
        try {
          const now = Date.now(), key = `${cand.x},${cand.y},${cand.z}`;
          if (!r.tunnelExitHold || r.tunnelExitHold.key !== key) r.tunnelExitHold = { key, totalMs: 0, lastAt: now, noted: false };
          const th = r.tunnelExitHold;
          if (th.lastAt && now > th.lastAt) th.totalMs += Math.min(now - th.lastAt, 2000); // TUNNEL-EXIT-HOLD-SPARSE-DISCARD 是正 (cycle0252): 間隔2000ms以上の丸ごと破棄をキャップ加算へ (holdHeld 是正と同型)
          th.lastAt = now;
          if (!th.noted) { th.noted = true; noteFail(bot, "tunnel:exit_hold", new Error(`${key} why=${r.lastTunnelGate?.why || "-"} from=${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`)); } // v0.5.329: 何で待ったかを残す
          if (th.totalMs > 3000 && typeof startDigUp === "function" && startDigUp(bot, r, "exit_hold")) { r.tunnelPath = []; r.tunnelExiting = false; r.tunnelExitHold = null; } else if (th.totalMs > 30000) { noteFail(bot, "tunnel:exit_hold_exhausted", new Error(key)); r.tunnelPath = []; r.tunnelExiting = false; r.tunnelExitHold = null; }
        } catch {}
        break;
      }
      step = g.dest; r.tunnelExitHold = null; if (typeof excavationMoveTo === "function") { if (excavationMoveTo(bot, r, step, "tunnel_return")) { if (r.excWalk) { r.tunnelPath.push(cand); r.excWalk.breadcrumb = cand; } break; } /* v0.5.337 §1 形D: 身体が歩く時は 1 段ずつ。歩き出す前の位置から 2〜4 段先を検査すると螺旋の角で segment_blocked (exit_hold) か階段を掘る、通れても行き先が 2 段以上先に上書きされ 1 段上りの跳び (climbJump) にならなかった */ } /* B1: 身体が歩いて戻る */ else { try { bot.teleport(step); noteTunnelTp(r, "tunnel_return"); try { bodies.followExcavation(bot, r, "tunnel_return"); } catch (err) { noteFail(bot, "simmove:excavation_sync", err); } } catch {} }
    }
    if (!r.tunnelPath.length) { if (r.tunnelExiting) { try { noteFail(bot, "tunnel:exit_done", new Error(`steps=${r.exitSteps || 0} climbs=${r.exitClimbs || 0}`)); } catch {} } r.tunnelExiting = false; }
    if (step && !r.digUp && !r.recoveryTerminal) {
      r.excavationMove = "tunnel_return";
      r.target = { ...step };
    }
  } catch {}
}
function tickTunnel(bot, owner, r, ctx, goal) {
  if (r.excWalk) return; r.excavationMove = "tunnel_advance"; // B1: 身体が前のマスへ歩いている間は次を決めない
  const dim = bot.dimension, pos = bot.location;
  const key = `${goal.x},${goal.y},${goal.z}`;
  if (!r.tunnel || r.tunnel.key !== key) r.tunnel = { key, lastStepAt: Date.now(), steps: 0 };
  const bx = Math.floor(pos.x), by = Math.floor(pos.y), bz = Math.floor(pos.z);
  const dx = goal.x - bx, dy = goal.y - by, dz = goal.z - bz;
  // 水平に遠い対象は、地上を飛んで真上まで行ってから掘り下げる (地中を横に掘り進むより速い)
  const hd = Math.hypot(goal.x + 0.5 - pos.x, goal.z + 0.5 - pos.z);
  if (hd > 6) {
    if (r.tunnelPath && r.tunnelPath.length) { r.tunnelExiting = true; r.target = { ...r.tunnelPath[r.tunnelPath.length - 1] }; return; } // まず掘った道をたどって地上へ
    if (!isUnderground(bot, { x: bx, y: by, z: bz })) {
      let topY = goal.y, topLiquid = false; try { const top = dim.getTopmostBlock({ x: goal.x, z: goal.z }); if (top) { topY = top.location.y + 1; topLiquid = !!top.isLiquid || /(water|lava)$/.test(top.typeId || ""); } } catch {}
      let dryHere = false; if (topLiquid) { const ds = r.tunnel.dryStand || (r.tunnel.dryStand = findDryStand(dim, { x: goal.x, y: topY, z: goal.z }, 8)); if (!ds) { abandonTunnel(bot, owner, r, "LIQUID"); return; } if (Math.hypot(pos.x - ds.x, pos.z - ds.z) > 1.2) { r.target = ds; if (r.tunnel.bestHd === undefined || hd < r.tunnel.bestHd - 1) { r.tunnel.bestHd = hd; r.mTargetSince = Date.now(); } return; } dryHere = true; } // LIQUID-STAND-ESCAPE-01: 真上が水面・溶岩面なら、その上ではなく近くの乾いた地面から掘る
      if (!dryHere) {
      r.target = { x: goal.x + 0.5, y: Math.max(topY + 1.2, pos.y), z: goal.z + 0.5 };
      if (r.tunnel.bestHd === undefined || hd < r.tunnel.bestHd - 1) { r.tunnel.bestHd = hd; r.mTargetSince = Date.now(); } // 近づいている間は「進捗あり」
      return;
      }
    }
  }
  let next, cells, spiralOff = false;
  // 0-D2 (cycle1434): 深い真下対象は1x1垂直掘りにせず螺旋階段で降りる。現在位置が階段の段と一致するときだけ委譲し、それ以外は従来分岐 (露出・浅い対象は従来どおり直接掘り)。
  // D2-R1-U1 (cyc2390): spiral 分類のときは段との整合を先に判定する。階段上にいて steps だけずれている (対象 key 変化で steps が 0 に戻る等) 場合は steps を実位置へ再同期して螺旋を続行し、階段上にいない場合は縦穴フォールバックへ落とさず明示中断する (D2_OFF_STAIRCASE)。anchor は作り直さない (G2)。
  try {
    const plan = d2Classify({ x: bx, y: by, z: bz }, { x: goal.x, y: goal.y, z: goal.z }, {});
    if (plan && plan.mode === "spiral") {
      r.d2Anchor = d2EnsureAnchor(r.d2Anchor, { x: bx, y: by, z: bz }, { x: goal.x, y: goal.y, z: goal.z }); // G2: 既存起点があれば対象が変わっても同一参照 (作り直さない)
      const dsy = d2Desync(r.d2Anchor, r.tunnel.steps, { x: bx, y: by, z: bz });
      if (dsy && dsy.action === "resync") { r.tunnel.steps = dsy.index; r.tunnel.d2Resyncs = (r.tunnel.d2Resyncs || 0) + 1; }
      else if (dsy && dsy.action === "off") spiralOff = true;
      if (!spiralOff) {
        const cur = d2StepAt(r.d2Anchor, r.tunnel.steps), nxt = d2StepAt(r.d2Anchor, r.tunnel.steps + 1);
        if (cur && nxt && cur.x === bx && cur.y === by && cur.z === bz && Math.abs(nxt.x - bx) + Math.abs(nxt.z - bz) <= 1) { next = { x: nxt.x, y: nxt.y, z: nxt.z }; cells = [next, { x: next.x, y: next.y + 1, z: next.z }]; if (next.y < by) cells.push({ x: next.x, y: next.y + 2, z: next.z }); r.tunnel.d2Spiral = true; } // STAIR-HEADROOM-01: 下りは頭上も
      }
    }
  } catch {}
  if (spiralOff) { abandonTunnel(bot, owner, r, "D2_OFF_STAIRCASE"); return; } // D2-R1-U1: 掘削セルを作る前に明示中断 (縦穴を作らない)
  if (!next) {
  if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && dy < -1) { next = { x: bx, y: by - 1, z: bz }; cells = [next]; }                       // 真下へ
  else if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && dy > 2) { next = { x: bx, y: by + 1, z: bz }; cells = [{ x: bx, y: by + 2, z: bz }]; } // 真上へ
  else {
    const sx = Math.abs(dx) >= Math.abs(dz) ? Math.sign(dx) : 0, sz = sx === 0 ? Math.sign(dz) : 0;
    const ny = dy < -1 ? by - 1 : dy > 1 ? by + 1 : by;                                                                      // 階段状に上下
    next = { x: bx + sx, y: ny, z: bz + sz };
    cells = [next, { x: next.x, y: ny + 1, z: next.z }];
    if (ny > by) cells.push({ x: bx, y: by + 2, z: bz });
    if (ny < by) cells.push({ x: next.x, y: ny + 2, z: next.z }); // STAIR-HEADROOM-01 (v0.5.300): 下り階段は移る瞬間の頭上 (前方の今の頭の高さ) も開け、高さ2を保つ                                                                     // 上り階段は頭上も
  }
  }
  for (const c of cells) if (lavaNear(dim, c)) { abandonTunnel(bot, owner, r, "LAVA"); return; }
  for (const c of cells) {
    let b = null; try { b = dim.getBlock(c); } catch {}
    if (!b) { r.target = { x: pos.x, y: pos.y, z: pos.z }; return; }                                                         // 未読: その場で待つ
    if (b.typeId === "minecraft:air") continue;
    if (b.isLiquid || b.typeId === "minecraft:bedrock") { abandonTunnel(bot, owner, r, b.isLiquid ? "LIQUID" : "BEDROCK"); return; }
    if (!startWork(bot, r, { x: c.x, y: c.y, z: c.z, typeId: b.typeId }, { skipAccess: true })) { abandonTunnel(bot, owner, r, "GUARDED"); return; } // v0.4.76 a06 M3: 坑道セル自体が対象なので遮蔽解決はしない
    const digWorkBefore = r.work, digLeftBefore = r.work ? r.work.left : null, digBreakBefore = r.lastBreak; // WATER-INFLOW-FREEZE-01: 実進捗の判定材料 (掘削ループ前の状態)
    for (let i = 0; i < TUNNEL_DIG_PER_TICK && r.work; i++) tickWork(bot, owner, r, ctx);
    if (r.lastBreak && r.lastBreak.ok === false && r.lastBreak.reason === "TOOL_INSUFFICIENT") { abandonTunnel(bot, owner, r, "TOOL_INSUFFICIENT"); return; }
    r.target = { x: pos.x, y: pos.y, z: pos.z };
    // WATER-INFLOW-FREEZE-01 是正: 進捗打刻は実進捗 (破壊成功=新規 ok な lastBreak / 同一 work の w.left 減少) があったときだけ。試行だけでは打刻しない (無条件打刻だと main.js 見切り45秒+坑道15秒免除が構造的に永遠に発火しない)
    if ((r.lastBreak && r.lastBreak !== digBreakBefore && r.lastBreak.ok === true) || (r.work && r.work === digWorkBefore && digLeftBefore !== null && r.work.left < digLeftBefore)) { r.tunnel.lastStepAt = Date.now(); r.mTargetSince = Date.now(); }
    if (r.work) return;   // まだ掘り切れていない (硬いブロック): 次の判断で続き
    // 掘り切れたら、同じ判断の中で通路の次のマスへ (1 回で 2 マス掘れる)
    let bb = null; try { bb = dim.getBlock(c); } catch {}
    if (bb && bb.typeId !== "minecraft:air") return;
  }
  // 通路が開いた → 1 マス進む
  const dest = { x: next.x + 0.5, y: next.y, z: next.z + 0.5 };
  const tg = tunnelGateDest(bot, r, dest); // queue3 step3: 前進も tunnel ゲート経由 (落下ブロックの再充填へ入らない)
  if (!tg.dest) { r.target = { x: pos.x, y: pos.y, z: pos.z }; return; } // hold: steps を進めず現在位置に留まる
  if (!r.tunnelPath) r.tunnelPath = [];
  r.tunnelPath.push({ x: pos.x, y: pos.y, z: pos.z }); if (r.tunnelPath.length > 400) r.tunnelPath.shift(); // 帰り道
  if (typeof excavationMoveTo === "function") excavationMoveTo(bot, r, tg.dest, "tunnel_advance"); /* B1: 身体が掘った通路を歩いて進む */ else { try { bot.teleport(tg.dest); noteTunnelTp(r, "tunnel_advance"); try { bodies.followExcavation(bot, r, "tunnel_advance"); } catch (err) { noteFail(bot, "simmove:excavation_sync", err); } } catch {} }
  r.target = tg.dest; r.tunnel.steps++; r.tunnel.lastStepAt = Date.now(); r.mTargetSince = Date.now();
}
// PICKUP-MISSION-BAN-CELL-01 (cyc2455): ドロップ選出は走査順でなく最寄り＋見切り中実体を除外する
function nearestMissionItem(items, pred, r, selfPos) {
  try {
    if (!Array.isArray(items) || !selfPos || typeof pred !== "function") return null;
    let best = null, bestD = Infinity; const now = Date.now();
    for (const x of items) {
      if (!x || !x.location) continue;
      let match = false; try { match = !!pred(x); } catch { match = false; }
      if (!match) continue;
      try { if (isEntityBanned(r?.mBanKey, r?.mBanUntil, now, x.id)) continue; } catch {}
      try { if (isBanned(x.location, itemTypeOf(x), r?.mBanKey, r?.mBanUntil, now)) continue; } catch {}
      const dx = x.location.x - selfPos.x, dy = x.location.y - selfPos.y, dz = x.location.z - selfPos.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) { bestD = d; best = x; }
    }
    return best;
  } catch { return null; }
}
function findMissionTarget(bot, r, scan, step, scanUnknown = false) {
  const target = step.target;
  if (step.type === "hunt_entity") {
    let e = null;
    if (target && target !== "hostile") { const pool = [...(scan?.hostiles || []), ...(scan?.animals || []), ...(scan?.animalsLos || [])].filter((x) => x && !isEntityBanned(r.mBanKey, r.mBanUntil, Date.now(), x?.id)); e = nearestEntityOfType(pool.filter((x) => entityVisible(bot, x)), target, bot.location); if (!e) { const near = nearestEntityOfType(pool.filter((x) => { try { return dist(bot.location, x.location) <= HUNT_TURN_RADIUS && entityVisible(bot, x, { noFov: true }); } catch { return false; } }), target, bot.location); if (near) { e = near; try { const dx0 = near.location.x - bot.location.x, dz0 = near.location.z - bot.location.z; bot.setRotation?.({ x: 0, y: Math.atan2(-dx0, dz0) * 180 / Math.PI }); } catch {} if (!r.huntTurnNoted || Date.now() - r.huntTurnNoted > 10000) { r.huntTurnNoted = Date.now(); try { noteFail(bot, "hunt:engage_near", new Error(`${near.typeId} d=${dist(bot.location, near.location).toFixed(1)}`)); } catch {} } } } } // S304-004 (v0.5.309): 正面視野の外でも、視線の通る近く (16ブロック以内) の対象は振り向いて狙う。従来は背後の囲いの牛を見ずに広域探索へ出ていた // 0-P S5: 狩猟選出は選出時点で LOS を再判定する (scan 時点の losIds は移動で古びるため) // HUNT-NEAREST-01/HUNT-BAN-CELL-01 (cyc2385): 最寄り選択＋実体ban除外 (従来は走査順 .find)
    else { const nh = scan?.nearestVisibleHostile || null; e = (nh && isEntityBanned(r.mBanKey, r.mBanUntil, Date.now(), nh.id)) ? ([...(scan?.hostiles || [])].filter((x) => x && x.location && entityVisible(bot, x) && !isEntityBanned(r.mBanKey, r.mBanUntil, Date.now(), x?.id)).sort((a, b) => dist(bot.location, a.location) - dist(bot.location, b.location))[0] || null) : nh; } // 0-P S5: 再選出も LOS 通過分だけ // LOG-SCAN R-alpha (cyc2466): 汎用 hunt も実体 ban を選出段で除外 (2608 と同方針) // HUNT-SUBST-01 (cyc2364): 種別指定時は別種への代替をしない。最寄り敵へのフォールバックは汎用指定 "hostile" のときだけ
    return e ? { found: true, kind: "entity", loc: { ...e.location }, typeId: e.typeId, entity: e } : (scanUnknown ? { found: false, detail: { state: "unknown" } } : { found: false }); // typeId は実体の種別を正とする (依頼種別で名乗らない)
  }
  // 原木の扱い (0-D3 是正): 総称指定では全樹種が対象だが、特定樹種の指定ではその樹種だけを対象にする (従来は指定樹種を先頭に置くだけで全樹種が候補だった)
  const tail = String(target || "").split(":").pop();
  if ((step.type === "gather_block" || step.type === "side_collect") && (tail === "log" || tail.endsWith("_log"))) {
    const ids = allowedLogIds(target, LOG_BLOCK_IDS);
    try { if (Array.isArray(r.treeCands) && r.treeCands.length) { const liveT = []; for (const c of r.treeCands) { let t = null; try { t = bot.dimension.getBlock(c.loc)?.typeId || null; } catch {} if (t && t === c.typeId && ids.includes(t)) liveT.push({ loc: c.loc, typeId: t }); else if (!t) liveT.push(c); } const liveTB = filterBanned(liveT, r.mBanKey, r.mBanUntil, Date.now()); const liveReadable = liveTB.filter((c) => { try { return !!bot.dimension.getBlock(c.loc)?.typeId; } catch { return true; } }); r.treeCands = liveReadable; const treeSel = r.workBan ? filterWorkBanned(liveReadable, r.workBan, Date.now()) : liveReadable; const tp = veinPickNearest(treeSel, bot.location); if (tp) { try { const nb = (typeof nearerVisibleLog === "function") ? nearerVisibleLog(bot, r, ids, tp) : null; if (nb) return nb; } catch {} return { found: true, kind: "block", loc: tp.loc, typeId: tp.typeId, detail: { state: "present", via: "tree" } }; } } } catch {} /* S304-015 (v0.5.312): 既知の木 (treeCands) が先に返り、走査で見えている近い木 (途中で植えた木) を比べていなかった */ // 0-D3 R1 + LOG-SCAN-BAN-SHADOW-01 (cyc2456): 鉱脈型ガードつき workBan で選定
    // v0.4.64: 全樹種を1回の走査で確定させる (scanBlocksNear)。どれか1種でも stale なら一括走査し、
    // 全種の状態が必ず揃うため pending は発生しない。unknown (走査失敗過半) の扱いは従来どおり。
    if (ids.some((id) => scanCachePeek(r, id, bot).state === "stale")) scanBlocksNear(bot, r, ids);
    let best = null, sawUnknown = false;
    for (const id of ids) {
      const peek = scanCachePeek(r, id, bot);
      if (peek.state === "hit" && peek.loc) { if (!scanBanned(r, peek.loc, id, Date.now())) { const d = dist(bot.location, peek.loc); if (!best || d < best.d) best = { loc: peek.loc, typeId: id, d }; } } // LOG-SCAN-BAN-SHADOW-01 (cyc2456): null化でなく再選出
      else if (peek.state === "unknown") sawUnknown = true;
    }
    if (best) return { found: true, kind: "block", loc: best.loc, typeId: best.typeId, detail: { state: "present" } };
    if (sawUnknown) return { found: false, detail: { state: "unknown" } }; // Step 3b: 測れていない間はドロップへ逸れない
    { const sv = lookupSurvey(bot, ids, Date.now() < (r.mBanUntil || 0) ? r.mBanKey : null, (loc, id) => !!(r.workBan && isWorkBanned(r.workBan, loc, id, Date.now()))); if (sv) return { found: true, kind: "block", loc: sv.loc, typeId: sv.typeId, detail: { state: "present", via: "survey" } }; } // v0.4.66: チャンク調査の結果
    const it = nearestMissionItem(scan?.items, (x) => ids.includes(itemTypeOf(x)), r, bot.location); // 0-D3: ドロップ回収も樹種指定に従う // PICKUP-MISSION-BAN-CELL-01 (cyc2455): 最寄り＋ban除外
    if (it) return { found: true, kind: "item", loc: { ...it.location }, typeId: target, entity: it, detail: { state: "present" } };
    return { found: false, detail: { state: "absent" } }; // ここへ来るのは全樹種 absent 確定時のみ (Step 3b)
  }
  const entry = findSources(target);
  const sources = entry ? entry.sources : [];
  let anyUnknown = false;
  // Step 3b R3 (v0.4.13): unknown は記録だけでなく遮断する (後続 source/直接ID/ドロップへ素通りさせない)
  const noteScanState = (id) => { try { if (scanCachePeek(r, id, bot).state === "unknown") { anyUnknown = true; return true; } } catch {} return false; };
  // 0-C R-C4-4 S3 (cyc2381): 充填 (fill) 品目の目標探索。媒体を kind:"fill_medium" で返し work/entity へ接続しない。必ず return し後段の target 自身のブロック走査へ落とさない。
  try {
    const fillDef = fillDefOf(target);
    const fillSources = sources.filter((x) => x && x.kind === "fill");
    if (fillDef && fillSources.length) {
      const dropped = nearestMissionItem(scan?.items, (x) => itemTypeOf(x) === target, r, bot.location); // PICKUP-MISSION-BAN-CELL-01 (cyc2455)
      if (dropped) return { found: true, kind: "item", loc: { ...dropped.location }, typeId: target, entity: dropped, detail: { state: "present", via: "fill_drop" } };
      const media = fillSources.map((x) => ({ id: x.id, mediumKind: x.mediumKind || fillDef.mediumKind }));
      const blockMedia = media.filter((md) => md.mediumKind === "block");
      if (blockMedia.length) {
        const blockCands = [];
        for (const md of blockMedia) { const loc = scanBlockNear(bot, r, md.id); if (loc) blockCands.push({ loc, typeId: md.id }); else if (noteScanState(md.id)) return { found: false, detail: { state: "unknown" } }; }
        const bp = veinPickNearest(blockCands, bot.location);
        if (bp) { // S5: 溶岩は安全な立ち位置がある候補だけを返す (無い候補は選択時点で外す)
          if (bp.typeId === "minecraft:lava") { const stand = fillSafeStand(bot, bp.loc); if (stand) return { found: true, kind: "fill_medium", loc: bp.loc, typeId: bp.typeId, fillItem: target, mediumKind: "block", entity: null, stand, detail: { state: "present", via: "fill_scan" } }; }
          else return { found: true, kind: "fill_medium", loc: bp.loc, typeId: bp.typeId, fillItem: target, mediumKind: "block", entity: null, detail: { state: "present", via: "fill_scan" } };
        }
        const sv = lookupSurvey(bot, blockMedia.map((md) => md.id), Date.now() < (r.mBanUntil || 0) ? r.mBanKey : null, (loc, id) => !!(r.workBan && isWorkBanned(r.workBan, loc, id, Date.now()))); // SURVEY-WORKBAN-GENERAL-01 (cyc2462): workBan を survey 段へも通す (原木呼び出しと同形)
        if (sv) { if (sv.typeId === "minecraft:lava") { const stand = fillSafeStand(bot, sv.loc); if (stand) return { found: true, kind: "fill_medium", loc: sv.loc, typeId: sv.typeId, fillItem: target, mediumKind: "block", entity: null, stand, detail: { state: "present", via: "fill_survey" } }; } else return { found: true, kind: "fill_medium", loc: sv.loc, typeId: sv.typeId, fillItem: target, mediumKind: "block", entity: null, detail: { state: "present", via: "fill_survey" } }; }
        return { found: false, detail: { state: "absent" } };
      }
      const mediaIds = media.map((md) => md.id);
      const animalCands = (scan?.animals || []).filter((e) => e && mediaIds.includes(e.typeId)).map((e) => ({ id: e.id, typeId: e.typeId, loc: { x: e.location.x, y: e.location.y, z: e.location.z }, entity: e }));
      const pick = selectFillMedium({ def: fillDef, mediaIds, animals: animalCands, selfPos: bot.location, banKey: r.mBanKey, banUntil: r.mBanUntil, now: Date.now() });
      if (pick) { const hit = animalCands.find((c) => c.id === pick.entityId); if (hit) return { found: true, kind: "fill_medium", loc: hit.loc, typeId: hit.typeId, fillItem: target, mediumKind: "entity", entity: hit.entity, detail: { state: "present", via: "fill_animals" } }; }
      if (scanUnknown) return { found: false, detail: { state: "unknown" } };
      return { found: false, detail: { state: "absent" } };
    }
  } catch {}
  // 0-D1 (cycle1400): 継続中の鉱脈があれば survey/遠方より優先する (実在を再確認し、消えた候補は捨てる)
  const vein = selectVeinTarget(bot, r, sources);
  if (vein) return { found: true, kind: "block", loc: vein.loc, typeId: vein.typeId, detail: { state: "present", via: "vein" } };



  { // 0-D1: block 候補は登録順でなく距離優先 (通常/深層は同一資源として横断比較する)
    const blockCands = [];
    let sawUnk = false; for (const s of sources) { if (s.kind !== "block") continue; const loc = scanBlockNear(bot, r, s.id); if (loc) blockCands.push({ loc, typeId: s.id }); else if (noteScanState(s.id)) sawUnk = true; } if (sawUnk && !blockCands.length) return { found: false, detail: { state: "unknown" } }; // CAVE-RAY-SCAN-01 (v0.5.308): 通常鉱石が未発見 (unknown) でも深層鉱石まで見てから返す (従来は先頭の源で打ち切り、深層の鉱石を見落としていた)
    const bp = veinPickNearest(blockCands, bot.location); if (bp) return { found: true, kind: "block", loc: bp.loc, typeId: bp.typeId, detail: { state: "present" } };
  }
  for (const s of sources) {
    if (s.kind === "block") { continue; }
    else if (s.kind === "entity") { const e = nearestEntityOfType([...(scan?.hostiles || []), ...(scan?.animals || [])].filter((x) => x && entityVisible(bot, x) && !isEntityBanned(r.mBanKey, r.mBanUntil, Date.now(), x?.id)), s.id, bot.location); if (e) return { found: true, kind: "entity", loc: { ...e.location }, typeId: target, entity: e, detail: { state: "present" } }; if (scanUnknown) anyUnknown = true; }
    else if (s.kind === "craft") {
      const loc = scanBlockNear(bot, r, s.id); if (loc) return { found: true, kind: "block", loc, typeId: s.id, detail: { state: "present" } }; if (noteScanState(s.id)) return { found: false, detail: { state: "unknown" } };
      const it = nearestMissionItem(scan?.items, (x) => itemTypeOf(x) === s.id, r, bot.location); if (it) return { found: true, kind: "item", loc: { ...it.location }, typeId: s.id, entity: it, detail: { state: "present" } }; // PICKUP-MISSION-BAN-CELL-01 (cyc2455)
    }
  }
  { const blockIds = sources.filter((s) => s.kind === "block" || s.kind === "craft").map((s) => s.id); // v0.4.66: 近くに無ければチャンク調査の結果 (地下の鉱石も)
    if (blockIds.length && !anyUnknown) { const sv = lookupSurvey(bot, blockIds, Date.now() < (r.mBanUntil || 0) ? r.mBanKey : null, (loc, id) => !!(r.workBan && isWorkBanned(r.workBan, loc, id, Date.now()))); if (sv) return { found: true, kind: "block", loc: sv.loc, typeId: sv.typeId, detail: { state: "present", via: "survey" } }; } }
  if (target && target.includes(":")) { const loc = scanBlockNear(bot, r, target); if (loc) return { found: true, kind: "block", loc, typeId: target, detail: { state: "present" } }; if (noteScanState(target)) return { found: false, detail: { state: "unknown" } }; }
  if (anyUnknown) return { found: false, detail: { state: "unknown" } }; // R3 防御層: 将来の走査地点追加でもドロップ候補へ unknown を素通りさせない
  const dropId = sources[0]?.dropItem;
  const cand = nearestMissionItem(scan?.items, (x) => { const tid = itemTypeOf(x); return tid === target || (dropId && tid === dropId); }, r, bot.location); // PICKUP-MISSION-BAN-CELL-01 (cyc2455)
  if (cand) return { found: true, kind: "item", loc: { ...cand.location }, typeId: target, entity: cand, detail: { state: "present" } };
  return { found: false, detail: { state: anyUnknown ? "unknown" : "absent" } };
}
function zapEntity(bot, r, e) { try { r.lastSwingAt = Date.now(); } catch {} // ANIM-01: 腕振りの表示用 (判断には使わない)
  // 0-P S5: 攻撃の LOS 必須化。shootAt の applyDamage は壁を無関係に通すため、ここが壁越し射撃を止める唯一の関門。呼び出し側の距離条件とは独立に入口で必ず視線を確認する。見えていない敵は撃たない (気配としての回避は danger 側の責務)。LOS で止めた攻撃は noteHuntHit へ届かないため討伐帰属にも混ざらない
  if (!entityVisible(bot, e)) { try { r.lastAttack = { ok: false, reason: "no_line_of_sight", at: Date.now() }; } catch {} return; }
  const core = equipCoreOf(bot, r);
  const d = dist(bot.location, e.location);
  // 銃装備時は射程内なら射撃（連射間隔・装弾・命中は中核側が管理する）
  if (core) {
    let snap = null; try { snap = core.snapshot(); } catch {}
    if (snap && snap.hasGun && d <= snap.gunRange && d >= 2) {
      try { const sr = core.shootAt({ distance: d, applyDamage: (amt) => e.applyDamage(amt, { cause: "projectile", damagingEntity: bot }) }); r.lastAttack = { ok: !!sr?.ok, reason: sr?.reason || null, at: Date.now() }; try { const norm = fromEquipmentResult(sr, "shootAt"); commitLastAction(r, { act: "ATTACK", ok: !!norm?.ok, reason: norm?.ok ? null : (norm?.reason || null), item: null, at: Date.now() }); } catch {} if (sr?.ok) { try { if (!(r.huntHits instanceof Map)) r.huntHits = new Map(); noteHuntHit(r.huntHits, e.id, Date.now()); } catch {} try { sfxAttack(bot.dimension, bot.location); } catch {} } } catch {} // Phase2: ATTACK結果の回収（記録のみ）/ 6-ML ATTACK commit (cyc1939): 銃の小文字 reason は契約語彙へ正規化してから記録する (記録のみ・分岐不変) / POLISH-SND-ATTACK-01 (cycle0841): 射撃成功時のみ攻撃音 (表示層のみ・実機確認待ち) / HUNT-CREDIT-01 (cyc2453): 射撃成功を被弾台帳へ記録
      return;
    }
  }
  if (Date.now() - (r.zapAt || 0) <= 900) return;
  r.zapAt = Date.now();
  const dmg = core ? core.weaponDamage().damage : 2; // 装備中核の武器ダメージ表（素手2。フォールバックも表と一致させる v0.4.88）
  let meleeOk = true; const viaBodyA = (typeof bodyAttack === "function") ? bodyAttack(bot, r, e) : "legacy"; if (viaBodyA !== "done") try { e.applyDamage(dmg, { cause: "entityAttack", damagingEntity: bot }); } catch { meleeOk = false; }
  if (meleeOk) { try { if (!(r.huntHits instanceof Map)) r.huntHits = new Map(); noteHuntHit(r.huntHits, e.id, Date.now()); } catch {} } // HUNT-CREDIT-01 (cyc2453): 近接成功を被弾台帳へ記録 (API populated 非依存の書き手)
  try { commitLastAction(r, { act: "ATTACK", ok: meleeOk, reason: meleeOk ? null : "DAMAGE_REJECTED", item: null, at: Date.now() }); } catch {} // 6-ML ATTACK commit (cyc1939): 近接も result 軸へ記録する (記録のみ・分岐不変。applyDamage の例外は失敗として分離し、item は null 固定)
  try { sfxAttack(bot.dimension, bot.location); } catch {} // POLISH-SND-ATTACK-01 (cycle0841): 近接攻撃音 (表示層のみ・実機確認待ち)
}
function pickupItemEntity(bot, owner, itemEnt, ctx) {
  const r = rt(bot);
  const cont = invOf(bot); let stack = null; try { stack = itemEnt.getComponent("minecraft:item")?.itemStack; } catch {}
  if (!cont || !stack) { recordTake(r, "pickupItemEntity", { ok: false, reason: cont ? "ITEM_NOT_FOUND" : "TARGET_UNKNOWN", item: stack?.typeId || null }); return; }
  if (r.takeBan && isTakeBanned(r.takeBan, itemEnt.id, stack?.typeId, Date.now())) return; // TR2136-01 (cycle2200): 固定対象 (ミッション等) の入口ガード。recordTake も呼ばない
  const rest = cont.addItem(stack);
  if (!rest) { try { itemEnt.remove(); } catch {} const st = stats(bot); st.pickup = (st.pickup || 0) + stack.amount; saveStats(bot, st); recordTake(r, "pickupItemEntity", { ok: true, taken: stack.amount, item: stack.typeId }); noteInspectPickup(bot, r, ctx, stack.typeId); try { if (!r.sfxState) r.sfxState = createSfxState(); sfxPickup(r.sfxState, bot.dimension, bot.location, Date.now()); } catch {} } // POLISH-SND-PICKUP-01 (cycle0710): 回収音 (表示層のみ・実機確認待ち)
  else if (rest.amount < stack.amount) { try { itemEnt.remove(); bot.dimension.spawnItem(rest, itemEnt.location); } catch {} recordTake(r, "pickupItemEntity", { ok: true, taken: stack.amount - rest.amount, partial: true, item: stack.typeId }); }
  else { recordTake(r, "pickupItemEntity", { ok: false, reason: "INVENTORY_FULL", item: stack.typeId }); noteTakeFull(bot, r, String(itemEnt.id) + ":" + stack.typeId, stack.typeId); noteTakeBan(r, itemEnt.id, stack.typeId); }
}
// 0-C4 R-C4-1 reader (cyc2375): 保持だけされていた道具指定 (mo.tool) を実行へ接続する。
// equip/already はここで適用し、procure/clarify は呼び出し側 (startMission) が開始可否を決める。
// 装備適用は既存 equipCore に寄せ、適用後に getEquipped で実測確認する。失敗しても仕事自体は落とさない。
function applyRequestedTool(bot, owner, r, tool) {
  let res = null;
  try {
    const itemId = toolItemIdOf(tool);
    if (!itemId) return null;
    let equipped = null;
    try { equipped = equipCoreOf(bot, r)?.getEquipped("Mainhand")?.typeId || null; } catch {}
    const inv = countInv(bot);
    let feasible = false;
    if (equipped !== itemId && !(inv[itemId] > 0)) {
      try { const pl = planLongTask({ target: itemId, amount: 1 }, inv, invDurabilityOf(bot)); feasible = !!(pl && pl.feasible); } catch {}
    }
    res = resolveRequestedTool({ tool, invCounts: inv, equippedMainhand: equipped, feasible });
    if (res.action === "equip") {
      let okEq = false;
      try {
        const core = equipCoreOf(bot, r);
        const sr = core?.setEquip("Mainhand", { typeId: res.itemId, amount: 1 });
        okEq = !!(sr && sr.ok);
        if (okEq) { try { core.refresh(); } catch {} try { okEq = core.getEquipped("Mainhand")?.typeId === res.itemId; } catch { okEq = false; } } // RG U2 (cyc2393): RG-3 V3 実測化。同一内部状態の同値確認でなく、refresh で実コンポーネントから読み直してから装備を実測する
      } catch { okEq = false; }
      r.lastToolRequest = { itemId: res.itemId, action: "equip", ok: okEq, at: Date.now() };
      if (okEq) r.toolUseNote = `${nameOfItem(res.itemId)}でやります。`;
      return res;
    }
    r.lastToolRequest = { itemId: res.itemId, action: res.action, ok: res.action === "already", at: Date.now() };
  } catch {}
  return res;
}
function startMission(bot, owner, r, mo, announce = true, opts = {}) {
  // Phase5 読み手R1 (cycle2006): セッション禁止を入口でマージする。主対象自体が禁止なら leg でない注文は立てない (legsOnly は decomposer 側の完全一致除外に任せる) try { r.amountCapNote = null; } catch {}
  const baseFb579 = Array.isArray(mo.constraints?.forbiddenTargets) ? [...mo.constraints.forbiddenTargets] : []; // v0.5.79: 注文由来の禁止 (base) を merge 前に固定。セッション由来分は毎tick再計算で出し入れする
  try { const mg = mergeSessionForbids(r.sessionForbids, mo); if (mg.mo) mo = mg.mo; if (mg.blocked) { if (announce || mo.legsOnly) say(owner, bot, `その対象は、しないと約束しています。${nameOfItem(mo.target)}は対象にしません`, true); return null; } } catch {} // cycle0117 G2: legsOnly も入口で止める (出口は呼び出し側A/Bに配線済み)
  // 0-C2 reader (cycle1455): allowOnly was stored but never read; gate non-leg hunt/gather missions to the allowed target only (legs are means, not targets).
  try { if (!mo.legsOnly && r.allowOnly && mo.target && (mo.kind === "hunt" || mo.kind === "gather")) { const tid1455 = typeof mo.target === "string" ? mo.target : (mo.target?.item || mo.target?.block || mo.target?.entity || null); if (tid1455 && !isAllowedByAllowOnly(r.allowOnly, tid1455, mo.kind)) { if (announce) say(owner, bot, `その対象は対象外です。許可されている対象だけにします`, true); return null; } } if (!mo.legsOnly && r.allowOnly && Array.isArray(mo.sideTasks) && mo.sideTasks.length) { const keptSides = mo.sideTasks.filter((st) => { const sid = typeof st?.target === "string" ? st.target : (st?.target?.item || st?.target?.block || st?.target?.entity || null); return !sid || isAllowedByAllowOnly(r.allowOnly, sid, st?.kind || mo.kind); }); if (keptSides.length !== mo.sideTasks.length) mo = { ...mo, sideTasks: keptSides }; } } catch {} // v0.5.79: allowOnly は副目標にも適用する (a16 P1: 主目標だけ許可しても副目標が素通りしていた)
  // 0-C2 R-C2-6 U6-2 (cyc2384): 注文自身の allowOnly (肯定形「Xだけ」) を、この注文限りで実効させる。
  // 永続化 (setAllowOnly) はしない: 単発注文の限定を以後の全注文へ効かせるのは過剰なため。
  // 主目標は生成時点で allowOnly と一致するのが前提だが、保持候補の再開等で食い違う場合は入口で止める。
  try { const oao = mo.constraints?.allowOnly; if (!mo.legsOnly && oao?.target && (mo.kind === "hunt" || mo.kind === "gather")) { const otid = typeof mo.target === "string" ? mo.target : (mo.target?.item || mo.target?.block || mo.target?.entity || null); if (otid && !isAllowedByAllowOnly(oao, otid, mo.kind)) { if (announce) say(owner, bot, `その対象は対象外です。許可されている対象だけにします`, true); return null; } if (Array.isArray(mo.sideTasks) && mo.sideTasks.length) { const keptO = mo.sideTasks.filter((st) => { const sid = typeof st?.target === "string" ? st.target : (st?.target?.item || st?.target?.block || st?.target?.entity || null); return !sid || isAllowedByAllowOnly(oao, sid, st?.kind || mo.kind); }); if (keptO.length !== mo.sideTasks.length) mo = { ...mo, sideTasks: keptO }; } } } catch {}
  // 0-C2 読み手 (cycle1337): セッション上限 (r.caps) を mission 制約へ届け、狩猟量を上限で clamp する
  try { const mergedCaps = mergeCaps(mo.constraints?.caps, r.caps); if (mergedCaps.length) { mo = { ...mo, constraints: { ...(mo.constraints || {}), caps: mergedCaps } }; if (mo.kind === "hunt" || mo.kind === "gather") { const cp = capForTarget(mergedCaps, mo.target, mo.kind); if (cp !== null && (mo.amount ?? 1) > cp) mo = { ...mo, amount: cp }; } } } catch {} // cyc2043: 採取 (gather) もセッション上限で clamp (従来は狩猟のみ)
  // 0-C5 R3 (cyc2122): 指示個数の上限10,000をチャット経路にも持たせる (UI経路 parseCount と同じ上限で非対称を解消)。leg は手段であり対象でないため除外。
  try { if (!mo.legsOnly && typeof mo.amount === "number" && Number.isFinite(mo.amount) && mo.amount > 10000) { if (announce) r.amountCapNote = { from: mo.amount }; mo = { ...mo, amount: 10000 }; } } catch {} // O5-CAP-NOTICE-01: 丸めの事実を受理発話へ届ける (0-C7。give は事前に丸め済みで発火しない)
  if (!mo.legsOnly) r.toolPrepTotal = 0; // キュー0副次 R1 (cycle1421): 道具準備の通算上限は新規注文ごとに数え直す (leg 子ミッションでは消さない)
  // 0-C4 RG-2 (cyc2377): 道具指定の clarify 判定は長期タスク分岐より前に置く。従来は plan が立つ注文が
  // 分岐へ先に吸われ、未所持・作製不能でも黙って開始していた (ゲートは分岐の後ろにしか無かった)。
  // ここでは clarify のみを判定し、equip/already/procure は従来経路 (分岐後ゲート/startLongTask) に任せる。
  if (!mo.legsOnly && mo.tool) {
    try {
      const tidGate = toolItemIdOf(mo.tool);
      if (tidGate) {
        let eqGate = null; try { eqGate = equipCoreOf(bot, r)?.getEquipped("Mainhand")?.typeId || null; } catch {}
        const invGate = countInv(bot);
        if (eqGate !== tidGate && !(invGate[tidGate] > 0)) {
          let feasGate = false; try { const plGate = planLongTask({ target: tidGate, amount: 1 }, invGate, invDurabilityOf(bot)); feasGate = !!(plGate && plGate.feasible); } catch {}
          if (!feasGate) { if (announce && owner) say(owner, bot, `${nameOfItem(tidGate)}は持っていなくて、今は作れません。別の道具でよければ言ってください`, true); return null; }
        }
      }
    } catch {}
  }
  // 工程（クラフト/精錬/ツール自作）が要る注文は、長期自律タスクとして自分で手段を組み立てる
  if (!opts.noLongTask && !mo.legsOnly && mo.kind !== "goto") {
    let ltPlan = null;
    try { ltPlan = planLongTask(mo, countInv(bot), invDurabilityOf(bot)); } catch { ltPlan = null; }
    // v0.4.67: 計画処理は ID によって minecraft: が無いと失敗する (stone_axe 等)。読み取り側は付けないので付けて再試行
    if (!(ltPlan && ltPlan.feasible) && typeof mo.target === "string" && !mo.target.includes(":")) { try { const p2 = planLongTask({ ...mo, target: "minecraft:" + mo.target }, countInv(bot), invDurabilityOf(bot)); if (p2 && p2.feasible) { ltPlan = p2; mo = { ...mo, target: "minecraft:" + mo.target }; } } catch {} }
    if (ltPlan && ltPlan.feasible) { try { mo.baseForbiddenTargets = baseFb579; } catch {} startLongTask(bot, owner, r, mo, ltPlan, announce); return null; }
  }
  // 0-C4 R-C4-1 reader (cyc2375): 道具指定の開始ゲート。未所持・作製不能なら黙って別道具で始めず明示して開始しない。
  // 未所持・作製可能なら指定道具の調達を先行させ、完了後に本来の注文へつなぐ (pendingAfterTool、finishMission/completeLongTask で消費)。
  if (!mo.legsOnly && mo.tool) {
    const tr = applyRequestedTool(bot, owner, r, mo.tool);
    if (tr && tr.action === "clarify") { if (announce && owner) say(owner, bot, `${nameOfItem(tr.itemId)}は持っていなくて、今は作れません。別の道具でよければ言ってください`, true); return null; }
    if (tr && tr.action === "procure") {
      if (announce && owner) say(owner, bot, `${nameOfItem(tr.itemId)}を持っていないので、先に用意します`, true);
      r.pendingAfterTool = mo;
      savePendingTool(bot, r); // RG U3 (cyc2394): 設定と同時に DP へ保存する (再読込で本来注文が無言消失しない)
      startMission(bot, owner, r, { kind: "gather", target: tr.itemId, amount: 1, constraints: { hostiles: "avoid", forbiddenTargets: [], window: mo.constraints?.window ? { raw: mo.constraints.window.raw || "", kind: mo.constraints.window.kind || "" } : null }, sideTasks: [], returnTo: "owner", name: null, tool: null, placement: null }, false); // WINDOW-END-CHAINPHASE-SCOPE-01 (cyc2432): 道具調達の子相へも window 写しを継承し、終了監視が調達相でも届くようにする
      return null;
    }
  }
  const m = createMission(mo, null);
  try { m.baseForbiddenTargets = baseFb579.map((x) => normForbiddenId(x)).filter((x) => typeof x === "string" && x); } catch {} // v0.5.79: base を mission 本体へ保持 (persistMission の JSON に同梱される)
  try { r.requestedTool = mo.tool ?? null; } catch {} // 0-C4 (cyc2020): 道具指定を実行側の参照点として保持する (mission.order.tool と二重に残し、装備選択の読み手が参照できるようにする)
  r.dialogDraft = null; r.dialogRetreat = null; r.mission = m; r.missionKills = 0; r.returnLatch = null; // P5-R06 V2: 新しい mission の開始は帰還ラッチを置換する try { if (r.huntHits instanceof Map) r.huntHits.clear(); else r.huntHits = new Map(); } catch {} r.suspendNotified = false; try { if (r.mineLeg?.plain) { r.mineLeg = null; r.spiral = null; } } catch {} r.plainDigMission = null; r.plainDigFoldedFor = null; r.f1ProgSnap = null; r.f1NoProgResumes = 0; r.f1ProgAt = 0; r.liquidRelocs = 0; r.liquidEscape = null; r.mFound = false; r.sideTask = null; r.veinCands = []; r.treeCands = []; // 0-D1: 鉱脈候補は mission 単位 (前 mission の残りを持ち越さない) / 0-D3 R1: 木候補も同様 / F1-RESET-01 (v0.5.270, Claude Code版の統合): F1 進捗スナップショットと無進捗カウンタも mission 単位 (前 mission の最良記録 (y最小・歩数最大へラチェット) を引きずると、新しい mission が開始直後から無進捗扱いになり打ち切られる)
  // POLISH-ANIM-ORDERLOOK-01 feeder: 指示受理の辺で一度だけ発火を記録する (表示層のみ・実機確認待ち)
  try { if (announce && owner) { if (!r.orderlookState) r.orderlookState = createOrderLookState(); const oo = noteOrderAccepted(r.orderlookState, { nowMs: Date.now(), dist: dist(bot.location, owner.location), suppressed: false, danger: false, falling: r.selfFalling === true }); r.orderlookState = oo.state; if (oo.fired) r.lastOrderLook = { at: Date.now() }; } } catch {}
  r.withdrawBlocked = new Set(); r.withdrawCooldownUntil = 0; r.withdrawTargetKey = null; // Phase2 WITHDRAW Step B: 試行済み情報は mission 単位で初期化
  persistMission(bot, r, true);
  dps(bot, "cb_order", JSON.stringify(stampPersistVersion({ ...mo, startedAt: Date.now() }))); // PERSIST 2a: v:1 付与
  if (announce) {
    const plan = mo.kind === "goto" ? null : planFor(mo.target, { count: mo.amount });
    const h = mo.constraints?.hostiles;
    const ht = h === "ignore" ? "敵は無視して進みます。" : h === "fight" ? "敵は倒しながら行きます。" : "敵は避けて通ります。";
    const sides = (mo.sideTasks || []).map((s) => nameOfItem(s.target)).join("、");
    let line = (mo.kind === "goto" && mo.area) ? `承知しました。座標（${mo.area.x}, ${mo.area.y}, ${mo.area.z}）へ向かいます。` : (mo.kind === "hunt" ? `承知しました。${nameOfItem(mo.target)}${mo.amount > 1 ? `を${mo.amount}頭` : "を"}、倒しに行きます。` : `承知しました。${nameOfItem(mo.target)}を${mo.amount}個、集めます。${ht}`) + `${sides ? `途中で${sides}も集めながら行きます。` : ""}${mo.returnTo === "home" ? "集めたら拠点へ入庫します。" : ""}`;
    if (r.toolUseNote) { line += r.toolUseNote; r.toolUseNote = null; } // R-C4-1: 指定道具を装備できた場合のみ受理発話へ足す
    if (r.amountCapNote) { line += `上限は10,000個です。${nameOfItem(mo.target)}は10,000個で受けます。`; r.amountCapNote = null; }     if (mo.shearHonest) line += SHEAR_DISCLOSURE_NOTE; // SHEAR-HONEST-01 (0-N5, cyc2452): 毛刈りでなく討伐方式であることを受理時に明示する
    if (plan?.support === "gather_only") line += "精錬の工程は未対応です。原料の回収まで行います。";
    if (plan?.support === "unsupported") line += "……その素材は、私では採取できません。別の方法を考えてください。";
    say(owner, bot, line, true);
  }
  return m;
}
// Phase3 stale是正 F2 (v0.4.22, cycle1301 A05/A16): ミッション終了・差替時に計画系レコードを無効化する。残留した allow を将来の読み手が使う事故を防ぐ (記録の掃除のみ、分岐には使わない)。
function clearPlanRecords(r) { try { r.planRunner?.cancelCurrent("superseded"); } catch {} try { r.toolNeed = null; r.lastPlan = null; r.lastPlanGate = null; r.lastPlanGateP3 = null; r.lastPlanRevalP4 = null; r.lastPlanGateUnified = null; r.lastPlanRevalFull = null; r.lastPlanRevalAdopt = null; r.lastPlanRevalFullAdopt = null; r.lastPlanGateUnifiedAdopt = null; r.lastGoal = null; r.lastGoalRead = null; r.inspectMovePending = null; r.lastPlanInspect = null; r.inspectReturn = null; r.lastInspectReturnUsed = null; r.inspect2c = null; r.lastInspectCandidate = null; r.lastPlanAt = 0; r.planAdoptSeen = null; r.planAdoptShieldUsedFor = null; r.planHandoverUsedFor = null; r.lastPlanHandover = null; r.lastPlanAdoptEffect = null; r.tracePlanSeen = null; r.traceActSeen = null; } catch {} }
function finishMission(bot, owner, r) {
  const finishedLegOnly = !!r.mission?.order?.legsOnly; // GEARSET-LEG-CHAIN-01 (v0.5.269): 長期タスクの工程ミッション完了では一式の次部位を始めない
  const prevWin = r.mission?.order?.constraints?.window || null; // WINDOW-END-CHAINPHASE-SCOPE-01 (cyc2432): mission を畳む前に window を捕捉し、次部位へ継承する
  r.mission = null; clearPlanRecords(r);
  r.tunnel = null; r.d2Anchor = null; // TUNNELEXIT-STALE-TUNNEL-01 (cyc2402): 終了経路で掘進状態を畳む (tunnelPath は帰還のため残す。残留すると exitTunnelIfNeeded の !r.tunnel が恒久的に偽になり帰還も clearPathAhead の救済も閉じる)
  try { r.requestedTool = null; r.toolAppliedLegIdx = null; } catch {} // R-C4-1: 道具指定は mission 単位。残留を仕様にしない / RG-6 (cyc2377): leg 適用印も同様
  // 0-C4 R-C4-1 (cyc2375): 先行調達した指定道具が揃ったら、本来の注文を開始する (揃わなければ繋がない)
  try {
    if (r.pendingAfterTool && owner) {
      const next = r.pendingAfterTool; r.pendingAfterTool = null; savePendingTool(bot, r); // RG U3: 消費したら DP も消す
      const tid = toolItemIdOf(next.tool);
      let haveTool = false;
      try { haveTool = !!tid && ((countInv(bot)[tid] || 0) > 0 || equipCoreOf(bot, r)?.getEquipped("Mainhand")?.typeId === tid); } catch {}
      if (haveTool) { startMission(bot, owner, r, next); return; }
      r.lastToolRequest = { itemId: tid, action: "procure", ok: false, at: Date.now() };
      try { say(owner, bot, `${tid ? nameOfItem(tid) : "指定の道具"}が用意できなかったため、先ほどの指示は始められませんでした`, true); } catch {} // RG-5 U1 (cyc2392): 無言消失の是正。破棄の事実を明示する
    }
  } catch {}
  // 0-F2 (cyc2003): 防具一式の残り部位があれば次を開始する (完了した部位は再開しない)
  try {
    if (Array.isArray(r.pendingGearSet) && r.pendingGearSet.length && owner && !finishedLegOnly && !r.longtask) {
      const next = r.pendingGearSet.shift();
      if (!r.pendingGearSet.length) r.pendingGearSet = null;
      savePendingGearSet(bot, r); // 0-F R-2 (cyc2379): 消費後の残りを保存し直す (再読込で残りが消えない)
      startMission(bot, owner, r, { kind: "gather", target: next, amount: 1, constraints: { hostiles: "avoid", forbiddenTargets: [], window: prevWin ? { raw: prevWin.raw || "", kind: prevWin.kind || "" } : null }, sideTasks: [], returnTo: "owner", name: null, tool: null, placement: null });
      persistMission(bot, r, true);
      return;
    }
  } catch {}
  try { if (r.mineLeg?.plain) { r.mineLeg = null; r.spiral = null; } r.plainDigMission = null; r.plainDigFoldedFor = null; } catch {} // PLAIN-DIG-DOWN-01: 単発の潜行 leg を畳む (次の指示は startMission 側でも掃除する)
  persistMission(bot, r, true);
  dps(bot, "cb_order", ""); if (typeof noteWhCraftEnd === "function") noteWhCraftEnd(r, !finishedLegOnly && !r.longtask, true, "mission", ""); // v0.5.325 §2: 製作の終わりを見張りへ渡す
  if (r.buildPlan && r.buildPlan.stage === "gather") advanceBuildGather(bot, owner, r);
}
// BLD1621-04 (cycle1640): gather 中の集めミッションが完了以外の形で消えた時に buildPlan を畳む (孤児化防止)。同一性確認つき。
function foldGatherBuildPlan(bot, owner, r, reason, dyingMission) {
  const bp = r.buildPlan; if (!bp || bp.stage !== "gather") return false;
  const miss = bp.missing?.[bp.missingIdx];
  if (dyingMission) { const o = dyingMission.order; if (!o || o.legsOnly !== true || !miss || o.target !== miss.item) return false; }
  try { say(owner, bot, `建築を中断しました。${bp.name}の材料、${miss ? nameOfItem(miss.item) : "材料"}が集めきれませんでした`, true); } catch {}
  try { noteFail(bot, "place:build_gather_folded", new Error(`build gather folded: reason=${reason} missingIdx=${bp.missingIdx}/${bp.missing?.length ?? 0} item=${miss?.item ?? "?"}`)); } catch {}
  r.buildPlan = null;
  r.buildStallKey = null; r.buildStallSince = 0; r.buildStallBest = null; r.buildDangerSince = null; r.buildDangerNoted = false; r.buildDimSince = null; r.buildDimNoted = false; r.buildProgressAt = null; r.buildProgressIdx = null; r.buildProgressPlaced = null; r.buildUnknownSince = null; r.buildUnknownNoted = false; r.buildGatherProgSnap = null; r.buildGatherHw = null; r.buildGatherL3BaseAt = null; r.buildGatherSuspendSince = null;
  return true;
}

// ---------- v0.4.0: 長期自律タスク ----------
function lname(item) { return item === "group:logs" ? "原木" : item === "group:planks" ? "板材" : item === "group:cobble" ? "丸石" : nameOfItem(item); }
function saveLongTask(bot, r) { if (r.longtaskFutureVersion) { if (!r.longtask) return; r.longtaskFutureVersion = false; } dps(bot, "cb_longtask", r.longtask ? JSON.stringify(stampPersistVersion(r.longtask)) : ""); } // PERSIST 2b: quarantine＋v:1 stamp
// 倉庫 W1: 台帳の保存はこの1点だけを通す (登録・除外・行き先の変更は台帳を差し替えた後に呼ぶ)
function saveWarehouse(bot, r) { try { if (r.warehouse) dps(bot, "cb_warehouse", serializeWarehouseRegistry(r.warehouse)); } catch {} }
// 倉庫 W1 候補スキャン供給 (cycle1514): 新規の世界走査はせず、world_memory が既に知っている
// コンテナ (knownContainers) だけを台帳の候補へ流す。60秒間引き・次元一致・コンテナ種別のみ。
// 登録済み/重複/除外の扱いは純粋核 addCandidates と台帳側が担保する (ここでは再実装しない)。
function refreshWarehouseCandidates(bot, r) {
  try {
    if (!bot || !r || !r.warehouse) return 0;
    const now = Date.now();
    if (now - (r.whCandAt || 0) < 60000) return 0;
    r.whCandAt = now;
    const wm = wmemOf(bot); if (!wm?.knownContainers) return 0;
    const dimId = bot.dimension?.id; if (!dimId) return 0;
    const list = [];
    // a01 §4-E (cycle1514): 除外済み箱の水平隣接セルは候補にしない (ラージチェストの未登録の相方が
    // 単独で登録されると核の除外優先が届かなくなるため、変換層で安全側に倒す)
    const excludedCells = [];
    try { for (const b of r.warehouse.boxes || []) { if (b && b.role === "excluded" && typeof b.key === "string") { const p = b.key.split("|"); const xyz = (p[1] || "").split(",").map(Number); if (p[0] === dimId && xyz.length === 3 && xyz.every(Number.isFinite)) excludedCells.push(xyz); } } } catch {}
    for (const c of wm.knownContainers(dimId) || []) {
      try {
        if (!c || c.dim !== dimId) continue;
        if (c.k && !isContainerBlock(c.k)) continue;
        if (excludedCells.some(([ex, ey, ez]) => ey === Math.floor(c.y) && Math.abs(ex - Math.floor(c.x)) + Math.abs(ez - Math.floor(c.z)) === 1)) continue;
        const key = warehouseKeyOf(c.dim, c.x, c.y, c.z);
        if (key) list.push({ key, dim: c.dim });
      } catch {}
    }
    if (!list.length) return 0;
    const res = addCandidates(r.warehouse, list);
    if (res && res.added > 0) { r.warehouse = res.reg; r.lastWarehouseCandidates = { at: now, added: res.added, total: r.warehouse.candidates.length }; return res.added; }
    return 0;
  } catch { return 0; }
}
function startLongTask(bot, owner, r, mo, plan, announce = true) {
  const ltName = (plan.target.name && !String(plan.target.name).includes(":")) ? plan.target.name : (mo.name || lname(plan.target.item)); // v0.4.67(外部): ID のまま表示しない
  r.longtask = { target: plan.target.item, name: ltName, amount: plan.target.count, legs: plan.legs, fallbackLegs: Array.isArray(plan.fallbackLegs) ? plan.fallbackLegs : null, legIdx: 0, phase: "legs", returnTo: mo.returnTo || "owner", initiative: !!mo.initiative, keepResult: !!mo.keepResult, setParts: Array.isArray(mo.setParts) ? mo.setParts : null, hostiles: mo.constraints?.hostiles || "avoid", forbiddenTargets: mo.constraints?.forbiddenTargets || [], startedAt: Date.now(), baseForbiddenTargets: Array.isArray(mo.baseForbiddenTargets) ? mo.baseForbiddenTargets : null, tool: mo.tool ?? null, placement: mo.placement ?? null, window: mo.constraints?.window ? { raw: mo.constraints.window.raw || "", kind: mo.constraints.window.kind || "" } : null }; // 0-C4 (cyc2020): 長期タスクでも道具指定・設置位置を保持する (従来は脱落していた) / WINDOW-END-LONGTASK-SCOPE-01 (cyc2426): window 写しも保持する (saveLongTask の JSON 永続化に同梱され DP 往復でも落ちない)
  r.dialogDraft = null; r.dialogRetreat = null; r.longtask.dialogPolicy = mo.dialogPolicy ?? null; r.mission = null; clearPlanRecords(r); r.ltLegActive = false; r.mineLeg = null; r.spiral = null;
  try { if (mo.tool) { applyRequestedTool(bot, owner, r, mo.tool); r.toolAppliedLegIdx = 0; } } catch {} // R-C4-1: 長期タスクでも指定道具を装備へ接続する (調達は plan の工程に任せ、ここでは装備のみ) / RG-6 (cyc2377): 開始時適用済みの印を立て、初回 tick での二重適用を防ぐ
  persistMission(bot, r, true); saveLongTask(bot, r);
  dps(bot, "cb_order", JSON.stringify(stampPersistVersion({ ...mo, longtask: true, startedAt: Date.now() }))); // PERSIST 2a: v:1 付与
  if (announce) { const tn = r.toolUseNote || ""; r.toolUseNote = null; const cn = r.amountCapNote || null; r.amountCapNote = null; say(owner, bot, `承知しました。${ltName}を${plan.target.count}個ですね。手段は私が組み立てます。全${plan.legs.length}工程、まず「${legLabel(plan.legs[0], lname)}」から始めます。遠くへ行くかもしれませんが、呼び戻せば戻ります${tn ? `。${tn}` : ""}${mo.shearHonest ? `。${SHEAR_DISCLOSURE_NOTE}` : ""}${cn ? `。上限は10,000個です。${ltName}は10,000個で受けます` : ""}`, true); } // SHEAR-HONEST-01 (0-N5, cyc2452): 長期タスク経路でも方式を明示する / O5-CAP-NOTICE-01: 長期タスク経路でも丸めを明示する
}
function completeLongTask(bot, owner, r, ok = true, note = "", msg = null) {
  const lt = r.longtask; rememberDialogCompletion(bot, r, activeTask(r), ok); if (typeof noteWhCraftEnd === "function") noteWhCraftEnd(r, lt && !lt.initiative, ok, "longtask", note); // v0.5.325 §2: 製作の終わりを見張りへ明示的に渡す
  const prevWin = lt?.window || null; // WINDOW-END-CHAINPHASE-SCOPE-01 (cyc2432): longtask を畳む前に window を捕捉し、次部位へ継承する
  if (lt && !lt.initiative) r.workReport = msg || (ok ? `${lt.name}${lt.amount}個の作業は完了しました。${note}` : `${lt.name}は納品待ちです。${note}`); if (msg) say(owner, bot, msg, true);
  else if (ok) say(owner, bot, `長期タスク、完了しました。${lt.name}を${lt.amount}個、${lt.returnTo === "home" ? "拠点へ入庫しました" : "お渡ししました"}${note}`, true);
  else say(owner, bot, `長期タスクは揃えたのですが、納品できませんでした。${note}`, true);
  r.longtask = null; r.mineLeg = null; r.spiral = null; r.ltLegActive = false; r.tunnel = null; r.d2Anchor = null; // TUNNELEXIT-STALE-TUNNEL-01 (cyc2402)
  try { r.requestedTool = null; r.toolAppliedLegIdx = null; } catch {} // R-C4-1: 掃除 / RG-6 (cyc2377)
  // 0-C4 R-C4-1 (cyc2375): 指定道具の調達が長期タスクで完了した場合、本来の注文へつなぐ
  try {
    if (ok && r.pendingAfterTool && owner) {
      const next = r.pendingAfterTool; r.pendingAfterTool = null; savePendingTool(bot, r); // RG U3: 消費したら DP も消す
      const tid = toolItemIdOf(next.tool);
      let haveTool = false;
      try { haveTool = !!tid && ((countInv(bot)[tid] || 0) > 0 || equipCoreOf(bot, r)?.getEquipped("Mainhand")?.typeId === tid); } catch {}
      if (haveTool) startMission(bot, owner, r, next);
      else { try { say(owner, bot, `${tid ? nameOfItem(tid) : "指定の道具"}が用意できなかったため、先ほどの指示は始められませんでした`, true); } catch {} } // RG-5 U1 (cyc2392)
    } else if (r.pendingAfterTool) { const _pt = r.pendingAfterTool; r.pendingAfterTool = null; savePendingTool(bot, r); try { const _tid = toolItemIdOf(_pt.tool); say(owner, bot, `${_tid ? nameOfItem(_tid) : "指定の道具"}が用意できなかったため、先ほどの指示は始められませんでした`, true); } catch {} } // RG-5 U1 (cyc2392): 失敗終了時の無言破棄も明示する
  } catch {}
  // GEARSET-CHAIN-LTDEAD-01 (cyc2400): 一式の部位は startMission の長期タスク分岐へ吸われるのが通常経路で、その完了は finishMission でなくここを通る。成功時に限り、道具チェーンが次の作業を開始していない場合のみ残り部位を1つ消費して開始する (finishMission 側の消費と shift 時点確定の作法を揃え、二重前進しない)
  try {
    if (ok && owner && !r.mission && !r.longtask && Array.isArray(r.pendingGearSet) && r.pendingGearSet.length) {
      const next = r.pendingGearSet.shift();
      if (!r.pendingGearSet.length) r.pendingGearSet = null;
      savePendingGearSet(bot, r);
      startMission(bot, owner, r, { kind: "gather", target: next, amount: 1, constraints: { hostiles: "avoid", forbiddenTargets: [], window: prevWin ? { raw: prevWin.raw || "", kind: prevWin.kind || "" } : null }, sideTasks: [], returnTo: "owner", name: null, tool: null, placement: null });
      persistMission(bot, r, true);
    }
  } catch {}
  saveLongTask(bot, r);
  dps(bot, "cb_order", "");
}
// 工程に要る作業台/かまどを、近くに無ければ所持品から足元へ置く
function pickUpPlacedStation(bot, r) {
  const ps = r.placedStation; if (!ps) return;
  try {
    if (bot.dimension.id !== ps.dim) { r.placedStation = null; return; }
    // 要望バッチA GAP-3 (cycle0821): 到達の原則 — 設置物中心まで 8 を超えたら遠隔回収せず、記録を保持して近づいたときに回収する
    if (dist(bot.location, { x: ps.x + 0.5, y: ps.y + 0.5, z: ps.z + 0.5 }) > 8) return;
    // STATION-PICKUP-ORPHAN-01 (cyc2404): 記録の消去は「ID不一致で対象が消えた時」と「実際に回収する時」だけ。中身ありで置いたままにする場合は記録を保持し、空になった後に回収できるようにする（従来は無条件に先に消していたため、中身の残った自置きかまどが孤児化していた）
    const b = bot.dimension.getBlock({ x: ps.x, y: ps.y, z: ps.z });
    if (!b || b.typeId !== ps.id) { r.placedStation = null; return; }
    if (ps.id === "minecraft:furnace") { const c = b.getComponent("minecraft:inventory")?.container; if (c) for (let i = 0; i < c.size; i++) if (c.getItem(i)) return; } // 中身が残っているかまどは置いたままにする（記録も保持）
    r.placedStation = null;
    b.setType("minecraft:air");
    const bc = invOf(bot); let rest = 1; if (bc) rest = addTo(bc, ps.id, 1);
    if (rest > 0) bot.dimension.spawnItem(new ItemStack(ps.id, rest), bot.location);
  } catch (err) { noteFail(bot, "station:pickup_failed", err); }
}
function ensureStation(bot, r, leg) {
  const need = leg.type === "smelt" ? "minecraft:furnace" : leg.station === "table" ? "minecraft:crafting_table" : null;
  if (!need) return true;
  const present = leg.type === "smelt" ? isSmeltStationId : (id) => id === need; // SMELT-STATION-LIT-01 (cyc2477): 存在判定だけ設備集合へ広げる (設置・所持の need は furnace のまま)
  const pos = bot.location, dim = bot.dimension;
  const remembered = r.localStation?.[need]; if (remembered?.dim === dim.id && Math.abs(remembered.x - Math.floor(pos.x)) <= 4 && Math.abs(remembered.y - Math.floor(pos.y)) <= 2 && Math.abs(remembered.z - Math.floor(pos.z)) <= 4) { try { if (present(dim.getBlock({ x: remembered.x, y: remembered.y, z: remembered.z })?.typeId)) return true; } catch {} } for (let dx = -4; dx <= 4; dx++) for (let dy = -2; dy <= 2; dy++) for (let dz = -4; dz <= 4; dz++) {
    let b = null; try { b = dim.getBlock({ x: Math.floor(pos.x) + dx, y: Math.floor(pos.y) + dy, z: Math.floor(pos.z) + dz }); } catch {}
if (b && present(b.typeId)) { (r.localStation ??= {})[need] = { dim: dim.id, x: Math.floor(pos.x) + dx, y: Math.floor(pos.y) + dy, z: Math.floor(pos.z) + dz }; return true; }
  }
  if (leg.type === "smelt") { // SMELT-STATION-RANGE-01 R1a (cyc2478): 箱走査が外れたら既知設備を1回だけ再読確認する (cap=32。接近移動 R1b は分離し統合しない)
    // SMELT-STATION-REPAIR-CLASS-01 (cyc2480): 再読を最寄り1件で止めず候補列を反復し (B10 遮蔽の吸収)、
    // 結果を理由 (ghost/unreadable/cap_over/no_record) へ分類して r.stationKnown へ残す。
    // 幽霊記録 (再読できたが設備でない) だけを掃除し、再読不能 (例外/null) は一時的として掃除しない。
    try {
      const wm = wmemOf(bot);
      const recs = wm?.knownWorkstations ? wm.knownWorkstations(dim.id) : null;
      const cands = recs ? rankKnownSmeltStations(recs, pos) : [];
      let ghost = 0, unreadable = 0;
      for (const rec of cands) {
        let rb = null, threw = false;
        try { rb = dim.getBlock({ x: rec.x, y: rec.y, z: rec.z }); } catch { threw = true; }
        if (rb && isSmeltStationId(rb.typeId)) return true;
        if (!threw && rb) { ghost++; try { wm?.forgetWorkstation?.({ x: rec.x, y: rec.y, z: rec.z }, dim.id); } catch {} } else unreadable++;
      }
      try { r.stationKnown = { reason: classifyKnownSmeltOutcome({ ghost, unreadable, beyondCap: recs ? hasSmeltStationBeyondCap(recs, pos) : false }), at: Date.now() }; } catch {}
    } catch {}
  }
  if (!hasItem(bot, need)) return false;
  const fx = Math.floor(pos.x), fy = Math.floor(pos.y), fz = Math.floor(pos.z);
  // v0.4.67: 置き場所は足元の隣 4 マスだけでなく、周囲 5×3×5 の「空いていて足場がある」マスから近い順に探す
  // (トンネルの中では隣 4 マスが全部岩で、作業台を持っていても置けずに長期タスクが中断していた)。自分の体の位置は除く
  const spots = [];
  for (let dy = 1; dy >= -1; dy--) for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) { // 下り階段のトンネルでは、通ってきたマスは 1 段上
    if (dx === 0 && dz === 0) continue;
    spots.push([dx, dz, dy, Math.abs(dx) + Math.abs(dz) + Math.abs(dy) * 0.5]);
  }
  spots.push([0, 0, 2, 9], [0, 0, -1, 9.5]); // 最後の手段: 頭の上・足元の下
  spots.sort((a, b) => a[3] - b[3]);
  for (const [dx, dz, sdy] of spots) {
    let cell = null, below = null;
    try { cell = dim.getBlock({ x: fx + dx, y: fy + sdy, z: fz + dz }); below = dim.getBlock({ x: fx + dx, y: fy + sdy - 1, z: fz + dz }); } catch {}
    if (cell && below && cell.typeId === "minecraft:air" && below.typeId !== "minecraft:air" && !below.isLiquid) {
      if (!takeFromInv(bot, need, 1)) return false;
      try {
        cell.setType(need);
        let placed = false; try { const rb = dim.getBlock({ x: fx + dx, y: fy + sdy, z: fz + dz }); placed = !!rb && rb.typeId === need; } catch {}
        if (placed) { try { r.lastPlace = { act: "PLACE", mode: "station", ok: true, reason: null, item: need, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {} try { sfxPlace(dim, { x: fx + dx + 0.5, y: fy + sdy + 0.5, z: fz + dz + 0.5 }, need); } catch {} r.placedStation = { x: fx + dx, y: fy + sdy, z: fz + dz, id: need, dim: dim.id }; return true; } // v0.4.67: 使い終わったら回収する / POLISH-SND-PLACE-01 (v0.4.90): 設置音
        throw new Error("station verify failed");
      } catch (err) {
        // Phase2 PLACE (v0.4.8): 消費後の設置失敗でアイテムを消失させない (ロールバック: インベントリへ戻し、満杯なら足元へ)
        try { const bc = invOf(bot); let rest = 1; if (bc) rest = addTo(bc, need, 1); if (rest > 0) bot.dimension.spawnItem(new ItemStack(need, rest), bot.location); } catch {}
        try { r.lastPlace = { act: "PLACE", mode: "station", ok: false, reason: "SET_FAILED", item: need, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {}
        noteFail(bot, "place:set_failed", err, {expDone: true});
        return false;
      }
    }
  }
  // v0.4.67: 縦穴やトンネルの中で置き場所が無い時は、横の土・石を 1 マス掘ってそこに置く (掘ったブロックは手持ちへ)
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const c = { x: fx + dx, y: fy, z: fz + dz };
    let cell = null; try { cell = dim.getBlock(c); } catch {}
    if (!cell || cell.typeId === "minecraft:air" || cell.isLiquid || cell.typeId === "minecraft:bedrock") continue;
    const id = cell.typeId;
    if (/_ore$|ancient_debris/.test(id) || isArtificialId(id) || isContainerBlock(id)) continue; // 鉱石・人工物・入れ物は壊さない
    if (requiredPickLevel(id) > bestPickLevel(bot) || lavaNear(dim, c)) continue;
    // cycle1832 GAP-4 (案B+): carve も掘削ゲートと構造物ガードを通す (従来は無検査で直接置換していた)
    if (structureGuard(dim, c)) continue;
    { let gate = null; try { const eye = { x: pos.x, y: pos.y + 1.6, z: pos.z }; gate = evaluateDig(digBlockAt(bot), eye, c, { reach: WORK_REACH, feetCell: { x: fx, y: fy, z: fz }, via: "work" }); } catch { gate = { action: "hold", why: "gate_error" }; }
      if (!gate || gate.action !== "dig") { r.lastDigHold = { why: gate?.why || "gate_error", loc: { ...c }, at: Date.now() }; continue; } }
    if (!takeFromInv(bot, need, 1)) return false;
    try {
      cell.setType(need);
      { const rb = dim.getBlock(c); if (!rb || rb.typeId !== need) throw new Error("station carve verify failed"); } // cycle1832 F2: 設置後再読込で確認してから keep を付与する
      const keep = id === "minecraft:grass_block" ? "minecraft:dirt" : id === "minecraft:stone" ? "minecraft:cobblestone" : id === "minecraft:deepslate" ? "minecraft:cobbled_deepslate" : id;
      try { const bc = invOf(bot); let rest = 1; if (bc) rest = addTo(bc, keep, 1); if (rest > 0) dim.spawnItem(new ItemStack(keep, rest), bot.location); } catch {}
      r.placedStation = { ...c, id: need, dim: dim.id };
      try { r.lastPlace = { act: "PLACE", mode: "station", ok: true, reason: null, item: need, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {}
      try { sfxDigBreak(dim, { x: c.x + 0.5, y: c.y + 0.5, z: c.z + 0.5 }, id); } catch {} // cycle0153: carve で掘った元ブロックの破壊音 (素材は掘削元 id が正)
      try { sfxPlace(dim, { x: c.x + 0.5, y: c.y + 0.5, z: c.z + 0.5 }, need); } catch {} // POLISH-SND-PLACE-01 (v0.4.90): 設置音 (carve 経路)
      return true;
    } catch (err) { try { const bc = invOf(bot); let rest = 1; if (bc) rest = addTo(bc, need, 1); if (rest > 0) dim.spawnItem(new ItemStack(need, rest), bot.location); } catch {} noteFail(bot, "place:carve_failed", err); return false; }
  }
  return false;
}
// フェーズ4 単位2-b/2-c (統括承認済み定数): 枝坑は間隔3・枝長16・断面1×2。断面1×2 は tickBranchMine 深度到達後の前方掘り (fy, fy+1 の2セル) が既に満たす。間隔3・枝長16 の単一の正は sustain_math.js の BRANCH_INTERVAL/BRANCH_LENGTH (単位2-c2a で import へ移行。降下判定には使わない)。
const SUSTAIN_PIT_DEFAULT_DEPTH = -58; // SUSTAIN-PIT-01: 指定が無ければ岩盤の手前まで
const SUSTAIN_BRANCH_DEFAULT_DEPTH = -54, SUSTAIN_BRANCH_LEG_ITEM = "minecraft:diamond_ore";
// ブランチマイニング：目標深度まで縦穴を掘り、深度では前方を掘り進む。鉱石が見つかれば通常の採取に戻る。
function tickBranchMine(bot, owner, r, ctx) {
  if (r.excWalk) return; const leg = r.mineLeg; if (!leg) return; // B1: 歩行中は待つ
  // キュー7 (cycle1443): survey ヒント方向 (本関数内に置く: digdown E2E ハーネスが本関数を逐語抽出して評価するため)
  const surveyHintDir = () => {
    try {
      const hints = collectHints(surveys, { dimId: bot.dimension?.id, now: Date.now(), depth: leg?.depth ?? null, expectTypeId: leg?.item || null }); // 0-P S6: 区画ヒント (inferred_region)
      const ore = hints.filter((h) => h.typeId === leg?.item || /_ore$/.test(h.typeId || ""));
      if (!ore.length) return null;
      const best = chooseHint(bot.location, ore, { depth: leg?.depth });
      if (!best) return null;
      const dir = hintDirection(bot.location, best.loc);
      if (dir) { try { r.lastSurveyHint = { mode: "steer", typeId: best.typeId, regionKey: best.regionKey || null, at: Date.now() }; } catch {} }
      return dir;
    } catch { return null; }
  };
  // キュー7 R1 (cycle2333): ヒント座標を返す版 (surveyHintDir と同じ絞り込み。座標は捨てない)
  // cycle0005 F-2 是正: steerDecision の安全弁 (STEER_RADIUS=64 / 深度帯) を resteer 経路でも課す。
  // cycle0005 F-3 是正: blocked 中は入力 (次元|leg|位置セル) が不変のため結果を3秒キャッシュする (null も含む)。
  const surveyHintLoc = () => {
    try {
      const now = Date.now();
      const cell = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
      const ckey = `${bot.dimension?.id || ""}|${leg?.item || ""}@${leg?.depth ?? ""}|${cell}`;
      const cache = r.resteerHintCache;
      if (cache && cache.key === ckey && now - (cache.at || 0) < 3000) return cache.loc;
      let loc = null;
      try {
        if (leg?.depth != null && Math.abs(pos.y - leg.depth) > SURVEY_HINT.DEPTH_BAND) loc = null; // pos 側深度帯外は誘導しない (steerDecision の no_depth と同一基準)
        else {
          const hints = collectHints(surveys, { dimId: bot.dimension?.id, now, depth: leg?.depth ?? null, expectTypeId: leg?.item || null }); // 0-P S6: 区画ヒント
          const ore = hints.filter((h) => (h.typeId === leg?.item || /_ore$/.test(h.typeId || "")) && inDepthBand(h.loc, leg?.depth));
          if (ore.length) {
            const best = chooseHint(bot.location, ore, { depth: leg?.depth });
            if (best && !(best.distH > SURVEY_HINT.STEER_RADIUS)) loc = best.loc || null; // 半径外ヒントで遠回りさせない
          }
        }
      } catch { loc = null; }
      try { r.resteerHintCache = { key: ckey, at: now, loc }; } catch {}
      return loc;
    } catch { return null; }
  };
  // キュー7 R1 (cycle2333): 方向転換した直後だけヒントへ寄せ直す。毎tick呼び出し禁止 (blocked 回避を潰すため発火点は2種に限定)
  // cycle0005 F-1 是正: 適用可否は resteer_guard_math の decideResteer が決める (元凶方向への復帰禁止・
  // resteer 復帰後の再 blocked で leg 中無効化・距離/深度ガード)。ガードが deny したら現在の方向 (回転結果) を維持する。
  const applyReSteer = () => {
    try {
      const loc = surveyHintLoc(); if (!loc || !r.mineDir) return;
      const rs = reSteerDir(pos, loc, r.mineDir);
      const lk = legKeyOf(leg);
      if (!r.resteerGuard || r.resteerGuard.legKey !== lk) r.resteerGuard = createGuardState(lk);
      const before = r.mineDir;
      const candidate = rs.changed && rs.dir ? rs.dir : before;
      const dec = decideResteer({ pos, hintLoc: loc, depth: leg?.depth, rotatedDir: before, candidateDir: candidate, state: r.resteerGuard, legKey: lk });
      try { r.lastSurveyHint = { mode: "resteer", changed: !!(dec.apply && dec.dir && (dec.dir.x !== before.x || dec.dir.z !== before.z)), overshoot: !!rs.overshoot, guard: dec.reason, regionKey: `${bot.dimension?.id}:${Math.floor(loc.x / 64)},${Math.floor(loc.z / 64)}`, at: Date.now() }; } catch {} // 0-P S6: 正確座標でなく区画キーで記録
      if (dec.apply && dec.dir && (dec.dir.x !== before.x || dec.dir.z !== before.z)) { r.mineDir = dec.dir; r.resteerGuard = recordResteerApplied(r.resteerGuard, lk, dec.dir, before); }
    } catch {}
  };
  const pos = bot.location, dim = bot.dimension; if (typeof holdBranchForClimbDetour === "function" && holdBranchForClimbDetour(bot, r)) return;
  if (r.branchFace) r.branchFace.sampling = false; const targetY = (r.mineNavigation?.depthLeg === leg ? r.mineNavigation.depth : null) ?? (typeof cobbleBranchDepth === "function" ? cobbleBranchDepth(r, leg) : null) ?? (Number.isFinite(leg.depth) ? leg.depth + ((r.mineDepthShift && r.mineDepthShift.key === `${leg.item || ""}`) ? r.mineDepthShift.dy : 0) : leg.depth); // MINE-RELOCATE-01 (v0.5.316): 場所替えで深さも少しずらす
  // LIQUID-STAND-ESCAPE-01: 液体の上/中から潜り始めない。乾いた立ち位置へ移ってから起点を作る
  try { if (standOnLiquid(dim, pos) && typeof fillLiquidNear === "function" && fillLiquidNear(bot, r, { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) }, "stand")) { r.target = { x: pos.x, y: pos.y, z: pos.z }; return; } if (standOnLiquid(dim, pos)) { r.spiral = null; const ds = (typeof findDryDiveStart === "function" ? findDryDiveStart(dim, pos) : null) || findDryStand(dim, pos, 10); if (typeof noteDiveBlock === "function") noteDiveBlock(bot, r, "stand_liquid", pos, !!ds); if (ds) { r.target = ds; return; } r.mineLeg = null; r.target = { x: pos.x, y: pos.y, z: pos.z }; return; } } catch {} { const ng = (typeof mineLegNoGain === "function") ? mineLegNoGain(bot, r, leg) : false; if (ng === "relocate") { try { relocateMineLeg(bot, owner, r, leg); } catch {} return; } if (ng === true) { try { say(owner, bot, `${({ "group:cobble": "丸石", "group:logs": "原木", "group:planks": "板材" })[leg.item] || nameOfItem(leg.item) || "目当ての鉱石"}を探して45分、場所も変えながら掘り続けましたが、見つかりませんでした。作業を中止します`, true); } catch {} r.mineLeg = null; r.spiral = null; r.target = { x: pos.x, y: pos.y, z: pos.z }; try { if (r.longtask) abortLongTask(bot, null, r); else cancelMission(bot, owner, r, true); } catch {} return; } } if (r.mineRelocTo) { const rl = r.mineRelocTo; if (Math.hypot(pos.x - rl.x, pos.z - rl.z) > 1.5 && Math.abs(pos.y - rl.y) < 6 && Date.now() - (r.mineRelocAt || (r.mineRelocAt = Date.now())) < 20000) { r.target = rl; return; } r.mineRelocTo = null; r.mineRelocAt = 0; } // KEEP-AT-IT-01 (v0.5.308): 掘り直しの場所へ移ってから再開 (20秒で着かなければその場で再開)
  r.excavationMove = "branch_advance";
  const digAt = (x, y, z) => {
    let b = null; try { b = dim.getBlock({ x, y, z }); } catch {}
    // INSPECT P0 (v0.4.19): 未読セル (!b / 読み取り例外) は空洞ではない。"unknown" として区別し、降下・前進・掘削の根拠にしない
    if (!b) return "unknown";
    try {
      if (b.typeId === "minecraft:air") return "clear";
      if (b.isLiquid) return "liquid"; // v0.4.56 (外部レビュー指摘4): 液体を「空いている」と扱って降りない/進まない
      if (b.typeId === "minecraft:bedrock") return "blocked";
    } catch { return "unknown"; }
    // LAVA-SAFETY-01 (v0.5.303): 安全層。溶岩に面したセルは掘らない (掘ると流れ込む/その先へ降りる)。
    // 液体扱いで返し、螺旋は離れた場所での作り直し→畳み、前方掘りは方向転換、上り螺旋は畳みの既存出口へ流す。
    try { if (lavaNear(dim, { x, y, z })) { r.lastLavaGuard = { x, y, z, at: Date.now(), via: "branch" }; return "liquid"; } } catch {}
    if (startWork(bot, r, { x, y, z, typeId: b.typeId }, { skipAccess: true })) { if (r.work && r.branchFace?.leg === leg && r.branchFace.sampling) r.work.branchFace = r.branchFace; r.target = { x: x + 0.5, y, z: z + 0.5 }; tickWork(bot, owner, r, ctx); tickWork(bot, owner, r, ctx); tickWork(bot, owner, r, ctx); } // 掘削ペース×3（縦穴・坑道を実用速度で）。v0.4.76 a06 M3: 坑道セル自体が対象なので遮蔽解決はしない
    // cycle0922 キュー0副次 (a02 P0): tickWork が TOOL_INSUFFICIENT で畳んでも無条件に "digging" を返すと、
    // 呼び出し側が同セルを毎 tick 再試行し 30 秒終了保証の対象外で無限ループになる。鮮度つきで伝播させる。
    try { const lb = r.lastBreak; if (lb && lb.reason === "TOOL_INSUFFICIENT" && lb.item === b.typeId && Date.now() - (lb.at || 0) < 2000) return "tool"; } catch {}
    // M-1051-1 (cycle1153): 掘削ゲートの恒常 hold を "digging" に潰すと見切り・終了が一切ない永久滞留になる。
    // 新鮮な lastDigHold が対象セルと一致すれば "held" として伝播し、呼び出し側の30秒累計 (holdHeld) で leg を畳む。
    try { const lh = r.lastDigHold; if (lh && lh.loc && lh.loc.x === x && lh.loc.y === y && lh.loc.z === z && Date.now() - (lh.at || 0) < 2000) return "held"; } catch {}
    return "digging";
  };
  // unknown の保持と終了保証 (cycle1156/a04+a23): その場ホールドを明示し (残留 target の消費を防ぐ)、
  // leg 単位で進捗なし unknown 累計が 30 秒を超えたら mineLeg を畳んで既存の中断経路へ委ねる (復活ループ断ち)。
  const holdUnknown = () => {
    r.target = { x: pos.x, y: pos.y, z: pos.z };
    try {
      const now = Date.now(), key = `${leg.item || ""}@${leg.depth ?? ""}`;
      const cnt = countOfGroup(countInv(bot), leg.item);
      if (!r.branchUnknownLeg || r.branchUnknownLeg.key !== key) r.branchUnknownLeg = { key, totalMs: 0, lastAt: now, count: cnt, noted: false };
      const bu = r.branchUnknownLeg;
      if (cnt > (bu.count || 0)) { bu.totalMs = 0; bu.count = cnt; } // 進捗があれば累計を消す
      if (bu.lastAt && now > bu.lastAt) bu.totalMs += Math.min(now - bu.lastAt, 2000); // cycle0320-a13: cap-add (was discard >=2000ms, 30s cutoff unreachable)
      bu.lastAt = now;
      if (!bu.noted) { bu.noted = true; noteFail(bot, "branchmine:unknown", new Error(key)); }
      if (bu.totalMs > 30000) { noteFail(bot, "branchmine:unknown_exhausted", new Error(key)); r.branchUnknownLeg = null; if (!(typeof retryMineLeg === "function" && retryMineLeg(bot, r, leg, "unknown"))) { r.mineLeg = null; r.spiral = null; } }
    } catch {}
  };
  // M-1051-1 (cycle1153): hold 側の終了保証 (holdUnknown と同型)。
  // BRANCHHOLD-KEYFLAP 是正 (cycle0224, cycle0153-a15 確定): 累計キーは leg+セル (holdGateHeld と同型)。
  // why は同一セルでも隣接読取の成否や到達境界で揺らぎ、キーに含めると累計が毎回リセットされ30秒見切りが
  // 到達不能になるため、診断用に bh.lastWhy へ保持するだけにする。加算も間隔2000ms以上を丸ごと捨てる形から
  // 1回最大2000msのキャップ加算へ是正 (疎な呼び出しでも前進し、長期不在後の即時枯渇は防ぐ)。
  // 所持数が増えたらリセット。30秒超で leg を畳んで既存の中断経路へ委ねる (方向転換はしない: hold は壁の証拠ではない)。
  const holdHeld = () => {
    r.target = { x: pos.x, y: pos.y, z: pos.z };
    try {
      const now = Date.now(), lh = r.lastDigHold || {};
      const key = `${leg.item || ""}@${leg.depth ?? ""}|${lh.loc ? `${lh.loc.x},${lh.loc.y},${lh.loc.z}` : ""}`;
      const cnt = countOfGroup(countInv(bot), leg.item);
      if (!r.branchHoldLeg || r.branchHoldLeg.key !== key) r.branchHoldLeg = { key, totalMs: 0, lastAt: now, count: cnt, noted: false };
      const bh = r.branchHoldLeg;
      bh.lastWhy = lh.why || null;
      if (cnt > (bh.count || 0)) { bh.totalMs = 0; bh.count = cnt; }
      if (bh.lastAt && now > bh.lastAt) bh.totalMs += Math.min(now - bh.lastAt, 2000);
      bh.lastAt = now;
      if (!bh.noted) { bh.noted = true; noteFail(bot, "branchmine:hold", new Error(key)); }
      if (bh.totalMs > 30000) { noteFail(bot, "branchmine:hold_exhausted", new Error(key)); r.branchHoldLeg = null; if (!(typeof retryMineLeg === "function" && retryMineLeg(bot, r, leg, "hold"))) { r.mineLeg = null; r.spiral = null; } }
    } catch {}
  };
  // SPIRAL-GATEHOLD-NOEXIT 是正 (cycle1421, a08実測 F2): 段移動の tunnel ゲート hold には累計時計が無く、
  // ゲート常時 hold で 10,000 tick でも終了0回だった。holdHeld と同型に leg+段セルで累計し、30秒超で leg を畳んで既存の中断経路へ委ねる
  const holdGateHeld = (stepCell) => {
    r.target = { x: pos.x, y: pos.y, z: pos.z };
    try {
      const now = Date.now();
      const key = `${leg.item || ""}@${leg.depth ?? ""}|gate|${stepCell ? `${stepCell.x},${stepCell.y},${stepCell.z}` : ""}`;
      const cnt = countOfGroup(countInv(bot), leg.item);
      if (!r.branchGateLeg || r.branchGateLeg.key !== key) r.branchGateLeg = { key, totalMs: 0, lastAt: now, count: cnt, noted: false };
      const bg = r.branchGateLeg;
      if (cnt > (bg.count || 0)) { bg.totalMs = 0; bg.count = cnt; }
      if (bg.lastAt && now > bg.lastAt) bg.totalMs += Math.min(now - bg.lastAt, 2000); // cycle0320-a13: cap-add (same as holdHeld)
      bg.lastAt = now;
      if (!bg.noted) { bg.noted = true; noteFail(bot, "branchmine:gate_hold", new Error(key)); }
      if (bg.totalMs > 30000) { noteFail(bot, "branchmine:gate_hold_exhausted", new Error(key)); r.branchGateLeg = null; if (!(typeof retryMineLeg === "function" && retryMineLeg(bot, r, leg, "gate_hold"))) { r.mineLeg = null; r.spiral = null; } }
    } catch {}
  };
  // SPIRAL F1 是正 (cycle1443, a07実測 390/390 到達不能): 完了分岐は降下ガード (pos.y > targetY+2) の内側にだけあり、
  // k>=total のとき pos.y<=targetY でガードと矛盾して永遠に発火せず、r.spiral が stale 残留していた。
  // ガードの前に完了を判定し、出口 heading を mineDir へ引き継いで螺旋を畳む。
  try {
    const st0 = r.spiral, k0 = `${leg.item || ""}@${leg.depth ?? ""}`;
    if (st0 && st0.key === k0) {
      const lk0 = spiralLocateK(st0, pos), tot0 = spiralStepsTotal(st0);
      if (lk0 != null && lk0 >= tot0) { const h0 = spiralHeading(st0, tot0); r.mineDir = { x: h0[0], z: h0[1] }; r.spiral = null; applyReSteer(); }
    }
  } catch {}
  // SPIRAL-GUARD-EARLYEXIT-01 (v0.5.268, 実機報告): ガード (pos.y > targetY + 2) だけだと、深度 = 現在y-4 の
  // 浅い leg では螺旋が残り2段 (k=total-2) の時点で前方掘りへ落ちてしまう。前方掘りは降下手段を持たないため
  // その場で無進捗となり、ミッション保留→F1見切りで長期タスクが死ぬ (実測: 丸石leg が y=targetY+2 で停止)。
  // 螺旋が進行中 (同一キーで保持中) の間は、完了 (k>=total) まで螺旋分岐を維持する。
  // ORE-ASCEND-01 (v0.5.300): 帯の下限より下にいるときは、螺旋階段の逆 (2×2 を回りながら 1 段ずつ上がる) で leg.depth まで上がる。
  // 掘るのは「今の段の頭上+1 (跳び上がる空間)」「次の段の頭」「次の段の足元」の 3 セル。どの段の床 (足元-1) も掘らない。
  try {
    // 鉱石ごとの「出る高さ帯」の下限。帯の中なら上り下りせず、その高さで出るまで水平に掘り続ける (帯の中ならいずれ必ず出るため)。
    const ORE_BAND_MIN = [[/diamond|redstone|gold|lapis/, -64], [/iron/, -24], [/copper|emerald/, -16], [/coal|cobble|stone/, 0]];
    const bandKey = `${leg?.item || ""} ${leg?.via || ""}`;
    let bandMin = null; for (const [re, y] of ORE_BAND_MIN) if (re.test(bandKey)) { bandMin = y; break; }
    const fy0 = Math.floor(pos.y);
    const upKey = `up:${leg.item || ""}@${leg.depth ?? ""}`;
    const upActive = !!(r.spiral && r.spiral.up && r.spiral.key === upKey);
    if (Number.isFinite(targetY) && (upActive || (Number.isFinite(bandMin) && fy0 < bandMin && fy0 < targetY - 1))) {
      const upCell = (st0, k) => { const n0 = st0.cyc.length; const o = st0.cyc[((k % n0) + n0) % n0]; /* SPIRAL-3X3-01 (v0.5.308): 周期は cyc の長さ (3×3=8) */ return { x: st0.x0 + o[0], y: st0.y0 + k, z: st0.z0 + o[1] }; };
      const anchorUp = () => { const cyc = typeof spiralCycle === "function" ? spiralCycle("cw", 0) : [[0, 0], [1, 0], [1, 1], [0, 1]]; return { up: true, key: upKey, cyc, x0: Math.floor(pos.x) - cyc[0][0], z0: Math.floor(pos.z) - cyc[0][1], y0: fy0, k: 0 }; };
      let st = upActive ? r.spiral : null;
      if (!st) st = r.spiral = anchorUp();
      else { let lk = null; for (let k = 0; k <= Math.max(0, targetY - st.y0) + 2; k++) { const c = upCell(st, k); if (c.x === Math.floor(pos.x) && c.y === fy0 && c.z === Math.floor(pos.z)) { lk = k; break; } } if (lk == null) st = r.spiral = anchorUp(); else st.k = lk; }
      const total = Math.max(0, targetY - st.y0);
      if (st.k >= total) { r.spiral = null; r.mineDir = null; /* 到達: この tick は前方 (水平) 掘りへ */ }
      else {
        const cur = upCell(st, st.k), nxt = upCell(st, st.k + 1);
        for (const c of [{ x: cur.x, y: cur.y + 2, z: cur.z }, { x: nxt.x, y: nxt.y + 1, z: nxt.z }, { x: nxt.x, y: nxt.y, z: nxt.z }]) {
          if (lavaNear(dim, c)) { r.mineLeg = null; r.spiral = null; r.target = { x: pos.x, y: pos.y, z: pos.z }; return; }
          const res = digAt(c.x, c.y, c.z);
          if (res === "tool") { r.mineLeg = null; r.spiral = null; r.target = { x: pos.x, y: pos.y, z: pos.z }; return; }
          if (res === "unknown") { holdUnknown(); return; }
          if (res === "held") { holdHeld(); return; }
          if (res === "blocked" || res === "liquid") { noteFail(bot, "branchmine:ascend_blocked", new Error(`${c.x},${c.y},${c.z} ${res}`)); r.mineLeg = null; r.spiral = null; r.target = { x: pos.x, y: pos.y, z: pos.z }; return; }
          if (res === "digging") { let bb = null; try { bb = dim.getBlock(c); } catch {} if (!bb || bb.typeId !== "minecraft:air") { r.target = { x: pos.x, y: pos.y, z: pos.z }; return; } }
        }
        let floorOk = false; try { const fb = dim.getBlock({ x: nxt.x, y: nxt.y - 1, z: nxt.z }); floorOk = !!fb && solidOfTypeId(fb.typeId) && !fb.isLiquid; } catch {}
        if (!floorOk) { noteFail(bot, "branchmine:ascend_no_floor", new Error(`${nxt.x},${nxt.y - 1},${nxt.z}`)); r.spiral = null; r.mineLeg = null; r.target = { x: pos.x, y: pos.y, z: pos.z }; return; } // 段の床が無い (洞窟) なら上れないので leg を畳む (探索側へ戻す)
        // 移動は teleport を新設せず歩行 (段差1の上りは地上歩行が登れる)。次 tick の位置照合 (locate) で k が進む。
        // フェーズ2 の teleport 入口集約 (B分類 tunnel 3件) を増やさないため。
        const dest = { x: nxt.x + 0.5, y: nxt.y, z: nxt.z + 0.5 };
        const lastTp = r.tunnelPath && r.tunnelPath[r.tunnelPath.length - 1];
        if (!r.tunnelPath) r.tunnelPath = [];
        if (!lastTp || Math.floor(lastTp.x) !== cur.x || Math.floor(lastTp.y) !== cur.y || Math.floor(lastTp.z) !== cur.z) { r.tunnelPath.push({ x: cur.x + 0.5, y: cur.y, z: cur.z + 0.5 }); if (r.tunnelPath.length > 400) r.tunnelPath.shift(); }
        r.target = dest;
        return;
      }
    }
  } catch {}
  const spiralInProgress = !!(r.spiral && r.spiral.key === `${leg.item || ""}@${leg.depth ?? ""}`);
  if (pos.y > targetY + 2 || spiralInProgress) {
    // 螺旋階段 (要望バッチB, v0.4.90): 縦穴＋飛行一気降下を廃し、2×2螺旋を1段ずつ掘って降りる (歩いて戻れる形状)。
    // 幾何は spiral.js (純粋)、掘削は digAt (skipAccess→gateVia "tunnel" で掘削ゲート＋self_support免除)、
    // 移動は tunnelGateDest 経由で、段列を tunnelPath へ積むため帰路は exitTunnelIfNeeded がそのまま使える。
    const sKey = `${leg.item || ""}@${leg.depth ?? ""}`;
    let st = r.spiral; if ((!st || st.key !== sKey) && typeof reuseKnownShaft === "function") { const ru = reuseKnownShaft(bot, r, pos, targetY, sKey); if (ru === "walk") return; if (ru) st = r.spiral = ru; } // SHAFT-REUSE-01 (v0.5.311): 前に掘った螺旋が近くにあれば、新しく掘らずにそれを通る
    if ((!st || st.key !== sKey) && typeof diveStartGate === "function" && diveStartGate(bot, owner, r, leg, pos)) return; /* v0.5.329 §1 形2: 起点の足元が液体に接するなら、乾いた起点へずらしてから潜る */ if (!st || st.key !== sKey) {
      const wantDir = r.mineDir ? [r.mineDir.x, r.mineDir.z] : (() => { const hd = surveyHintDir(); return hd ? [hd.x, hd.z] : [1, 0]; })(); // キュー7 (cycle1443): 螺旋の出口方向を survey ヒントへ寄せる
      const v = chooseSpiralVariant({ y0: Math.floor(pos.y), targetY, wantDir });
      st = r.spiral = { ...createSpiral({ x: Math.floor(pos.x), z: Math.floor(pos.z), y: Math.floor(pos.y), targetY, chirality: v.chirality, phase: v.phase }), key: sKey }; try { rememberShaft(bot, r, st); } catch {}
    } else {
      const lk = (() => { const k0 = spiralLocateK(st, pos); return k0 != null ? k0 : (typeof spiralNearK === "function" ? spiralNearK(st, pos, st.k) : null); })(); // v0.5.327 §1: 段のセルから少しずれた (降り切る前・2×2 の隣の柱) だけなら近い段に合わせ直す
      const ru2 = (lk == null && !st.reused && typeof reuseKnownShaft === "function") ? (() => { const keep = r.knownShafts; return reuseKnownShaft(bot, r, pos, targetY, sKey, st); })() : null; /* v0.5.327 §1: 今掘っている自分の螺旋は再利用の候補にしない */ if (ru2 === "walk") return; if (ru2) { st = r.spiral = ru2; } else if (lk == null) { // 螺旋の外に出ている (SHAFT-REUSE-01 v0.5.311: 先に既知の螺旋を探す): 現在セルで再アンカー (交差セルは「既に空＝開通済み」で吸収)
        const wantDir = r.mineDir ? [r.mineDir.x, r.mineDir.z] : (() => { const hd = surveyHintDir(); return hd ? [hd.x, hd.z] : [1, 0]; })(); // キュー7 (cycle1443): 螺旋の出口方向を survey ヒントへ寄せる
        const v = chooseSpiralVariant({ y0: Math.floor(pos.y), targetY, wantDir });
        st = r.spiral = { ...createSpiral({ x: Math.floor(pos.x), z: Math.floor(pos.z), y: Math.floor(pos.y), targetY, chirality: v.chirality, phase: v.phase }), key: sKey }; try { rememberShaft(bot, r, st); } catch {}
      } else if (!ru2) st.k = lk;
    }
    const total = spiralStepsTotal(st);
    if (st.k >= total) { try { shaftNoteBottom(bot, r, st, st.targetY); } catch {} const h = spiralHeading(st, total); r.mineDir = { x: h[0], z: h[1] }; r.spiral = null; applyReSteer(); /* 到達: この tick は前方掘りへ落とす */ }
    else {
      for (const c of spiralDigCells(st, st.k + 1)) { // 頭上→足元の順 (順序がゲート成立の要)
        if (lavaNear(dim, c)) { if (!(typeof retryMineLeg === "function" && retryMineLeg(bot, r, leg, "spiral_lava"))) r.mineLeg = null; r.spiral = null; if (!r.mineLeg || !r.mineRelocTo) r.target = { x: pos.x, y: pos.y, z: pos.z }; return; } // KEEP-AT-IT-01 (v0.5.308): 溶岩に当たったら場所を変えて掘り直す (即座に畳まない)
        const res = digAt(c.x, c.y, c.z);
        if (res === "tool") { r.mineLeg = null; r.spiral = null; r.target = { x: pos.x, y: pos.y, z: pos.z }; return; } // cycle0922: 道具不足は方向転換では解けないため leg を畳む (toolNeed は tickWork が記録)
        if (res === "unknown") { holdUnknown(); return; }
        if (res === "held") { holdHeld(); return; } // M-1051-1 (cycle1153)
        if (res === "liquid" && typeof fillLiquidNear === "function" && fillLiquidNear(bot, r, c, "spiral_cell")) { r.target = { x: pos.x, y: pos.y, z: pos.z }; return; } /* v0.5.341 P1: 液体は埋めて掘り続ける */ if (res === "liquid") { if (typeof noteDiveBlock === "function") noteDiveBlock(bot, r, "spiral_cell_liquid", c, (r.liquidRelocs || 0) < 3); r.spiral = null; r.liquidRelocs = (r.liquidRelocs || 0) + 1; const ds = r.liquidRelocs <= 3 ? ((typeof findDryDiveStart === "function" ? findDryDiveStart(dim, { x: pos.x + (Math.floor(pos.x) - c.x) * 4, y: pos.y, z: pos.z + (Math.floor(pos.z) - c.z) * 4 }) : null) || findDryStand(dim, { x: pos.x + (Math.floor(pos.x) - c.x) * 4, y: pos.y, z: pos.z + (Math.floor(pos.z) - c.z) * 4 }, 10)) : null; /* v0.5.329 §1 形2: 足元まで乾いた起点を優先 */ if (ds) { r.target = ds; return; } } // LIQUID-STAND-ESCAPE-01: 螺旋の先が液体なら液体から離れた場所で起点を作り直す (最大3回)
        if (res === "blocked" || res === "liquid") { if (!(typeof retryMineLeg === "function" && retryMineLeg(bot, r, leg, "spiral_" + res))) r.mineLeg = null; r.spiral = null; if (!r.mineLeg || !r.mineRelocTo) r.target = { x: pos.x, y: pos.y, z: pos.z }; return; } // KEEP-AT-IT-01 (v0.5.308): 場所を変えて螺旋を作り直す / 原点固定の螺旋では方向転換が無意味なため leg を畳み既存中断経路へ
        if (res === "digging") { let bb = null; try { bb = dim.getBlock(c); } catch {} if (!bb || bb.typeId !== "minecraft:air") { r.target = { x: pos.x, y: pos.y, z: pos.z }; return; } } // 掘り切れていない: 次 tick 持ち越し、移動しない
      }
      const step = spiralStepCell(st, st.k + 1);
      const dest = { x: step.x + 0.5, y: step.y, z: step.z + 0.5 };
      const tg = tunnelGateDest(bot, r, dest);
      if (!tg.dest && tg.action === "digging") { r.target = { x: pos.x, y: pos.y, z: pos.z }; return; } /* v0.5.326 §1: 身体が掘っている間は gate_hold にしない */ if (!tg.dest) { holdGateHeld(step); return; } // hold: k を進めない。SPIRAL-GATEHOLD-NOEXIT (cycle1421): 累計30秒で leg を畳む
      if (!r.tunnelPath) r.tunnelPath = [];
      r.tunnelPath.push({ x: pos.x, y: pos.y, z: pos.z }); if (r.tunnelPath.length > 400) r.tunnelPath.shift();
      if (typeof excavationMoveTo === "function") excavationMoveTo(bot, r, tg.dest, "branch_advance"); /* B1: 螺旋も身体が歩いて降りる */ else { try { bot.teleport(tg.dest); noteTunnelTp(r, "branch_advance"); try { bodies.followExcavation(bot, r, "branch_advance"); } catch (err) { noteFail(bot, "simmove:excavation_sync", err); } } catch {} }
      r.target = tg.dest; st.k++; try { shaftNoteBottom(bot, r, st, step.y); } catch {} // v0.5.327 §1: 掘った段まで底を更新
      return;
    }
  }
  // 深度到達：前方2セル（下・上）を掘り進む
  if (!r.mineDir) {
    // キュー7 (cycle1443): 深度帯到達後は survey ヒントへ誘導する (D2形状)。ヒント無し/陳腐/遠方は従来ランダムと完全一致。
    let steered = null;
    try {
      const hints = collectHints(surveys, { dimId: dim?.id, now: Date.now(), depth: leg?.depth ?? null, expectTypeId: leg?.item || null }).filter((h) => h.typeId === leg.item || /_ore$/.test(h.typeId || "")); // 0-P S6: 区画ヒント
      const dec = steerDecision({ pos, leg, hints, now: Date.now() });
      try { r.lastSurveyHint = { mode: dec.mode, reason: dec.reason || null, typeId: dec.hint?.typeId || null, regionKey: dec.hint?.regionKey || null, at: Date.now() }; } catch {}
      if (dec.mode === "steer" && dec.dir) steered = dec.dir;
    } catch {}
    if (steered) r.mineDir = steered;
    else { const DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]]; const dd = DIRS4[Math.floor(Math.random() * 4)]; r.mineDir = { x: dd[0], z: dd[1] }; }
  } // 基礎 BM-12 (v0.4.65): 方向は4直交のみ。角度の丸めは約1/3で斜めになり、nav の角抜け禁止 (両直交セルの到達可能性が必須) と矛盾して坑道を通れなかった
  if (typeof sampleMiningFace === "function" && sampleMiningFace(bot, owner, r, leg, targetY)) return; const d = r.mineDir, fx = Math.floor(pos.x) + d.x, fz = Math.floor(pos.z) + d.z, fy = Math.floor(pos.y) - 1;
  // STAIR-HEADROOM-01 (v0.5.300): 前方掘りが毎歩 1 段下がる (足元-1 と足元の 2 セル) うえ、移る瞬間の頭上 (前方の足元+1) を掘らず
  // 高さ1の隙間をすり抜けていた。目標深度より上にいる間だけ下り階段にして頭上まで 3 セル開け、深度に着いたら水平 (足元・頭の 2 セル) に掘る。
  const fyBase = Math.floor(pos.y), descendFwd = Number.isFinite(targetY) && fyBase > targetY;
  if (!descendFwd && typeof deepenCobbleBranch === "function" && deepenCobbleBranch(bot, r, leg, fx, fyBase, fz)) return; const fwdCells = descendFwd ? [fyBase + 1, fyBase, fyBase - 1] : [fyBase + 1, fyBase];
  for (const yy of fwdCells) {
    const res = digAt(fx, yy, fz);
    if (res === "tool") { r.mineLeg = null; r.target = { x: pos.x, y: pos.y, z: pos.z }; return; } // cycle0922: 道具不足で leg を畳み無限再試行を断つ
    if (res === "blocked" || res === "liquid") { // cycle0005 F-1 是正: まず blocked をガードへ記録する (元凶方向の保持・再blocked無効化・累計30秒で leg を畳む出口)。その後に回転し、resteer は元凶方向へは戻さない
      try {
        const lk = legKeyOf(leg);
        if (!r.resteerGuard || r.resteerGuard.legKey !== lk) r.resteerGuard = createGuardState(lk);
        const rb = recordBlocked(r.resteerGuard, { legKey: lk, dir: d, kind: res, now: Date.now(), count: countOfGroup(countInv(bot), leg.item) });
        r.resteerGuard = rb.state;
        if (rb.shouldFold) { noteFail(bot, "branchmine:blocked_exhausted", new Error(`${leg.item || ""}@${leg.depth ?? ""}`)); r.resteerGuard = null; if (!(typeof retryMineLeg === "function" && retryMineLeg(bot, r, leg, "blocked"))) { r.mineLeg = null; r.target = { x: pos.x, y: pos.y, z: pos.z }; } return; }
      } catch {}
      r.mineDir = { x: d.z, z: -d.x }; applyReSteer(); return;
    }
    if (res === "unknown") { holdUnknown(); return; } // 片方でも未読なら前進しない (方向転換もしない: 未読は壁の証拠ではない)
    if (res === "held") { holdHeld(); return; } // M-1051-1 (cycle1153)
    if (res === "digging") return;
  }
  r.target = { x: pos.x + d.x * 3, y: pos.y, z: pos.z + d.z * 3 }; if (typeof excavationMoveTo === "function" && typeof excavationByBody === "function" && excavationByBody(r) && r.body) { const nd = { x: fx + 0.5, y: descendFwd ? fyBase - 1 : fyBase, z: fz + 0.5 }; excavationMoveTo(bot, r, nd, "branch_advance"); r.target = nd; } // v0.5.328 §B: 身体は掘った 1 マスへ歩く。旧形の「3 マス先」はまだ岩の中で、経路探索が no_path → 見切り → legacy_fallback を繰り返した (再計画 leg は深さから始まるのでほぼ全部これ)
}
// グループ指定 (group:planks 等) を、手持ちの樹種に合わせた具体的な ID にする (計画処理はグループを受け付けない)
function concreteItemOf(item, inv) {
  const held = (suffix) => Object.keys(inv || {}).find((k) => k.endsWith(suffix) && (inv[k] || 0) > 0);
  if (item === "group:planks") { const p = held("_planks"); if (p) return p; const l = held("_log"); if (l) return l.replace(/_log$/, "_planks"); return "minecraft:oak_planks"; }
  if (item === "group:logs") return held("_log") || "minecraft:oak_log";
  if (item === "group:cobble") return "minecraft:cobblestone";
  return item;
}
// queue2 (basics-digdown-dec fix3 + basics-orechain-audit): mineLeg は leg の出自でなく対象の性質で決める。
// findSources の block 源が石系・鉱石系 (stone/deepslate/_ore/ancient_debris) なら潜行対象とする。
// ただし源の dim が現在次元と異なる場合は立てない (quartz/nether_gold_ore 等でオーバーワールド無限坑道化を防ぐ次元ガード)。
function mineLegForLeg(leg, bot) {
  // ORE-DEPTH-BAND-01 / ORE-ASCEND-01 (v0.5.300): 深さ指定のない鉱石・石の潜行先。従来は常に「今の高さ-4」で、深い所にいると石炭・銅まで深層岩帯へ潜っていた。
  // 出やすい高さの下限より下へは潜らず、下限より下にいるなら下限+8 を目標にして上り螺旋で戻る。表は関数内に置く (抽出ハーネスが本関数単体で評価できるように)。
  const shallowMineDepth = (bot0, leg0) => {
    const ORE_FLOOR_Y = [[/coal/, 0], [/copper/, 0], [/emerald/, -16], [/cobble|stone/, 0]];
    const y = Math.floor(bot0.location.y);
    let floor = null;
    const key = `${leg0?.item || ""} ${leg0?.via || ""}`;
    for (const [re, f] of ORE_FLOOR_Y) if (re.test(key)) { floor = f; break; }
    if (floor === null) return y - 4;
    if (y < floor) return floor + 8;
    return Math.max(y - 4, floor);
  };
  try {
    const curDim = String(bot?.dimension?.id || "");
    const curShort = curDim.includes("nether") ? "nether" : curDim.includes("the_end") || curDim.endsWith(":end") ? "end" : "overworld";
    const dimOk = (d) => !d || d === curShort;
    if (leg?.dim && !dimOk(leg.dim)) return null;
    if (leg?.depth != null) return { depth: leg.depth, item: leg.item };
    const target = (() => { try { return legMissionTarget(leg); } catch { return leg?.item; } })();
    const isStoneOre = (id) => typeof id === "string" && (id === "minecraft:stone" || id === "minecraft:deepslate" || id === "minecraft:ancient_debris" || id.endsWith("_ore"));
    // via が直接石系・鉱石系ならそれも性質として認める (修理フォールバック等で via のみ残るケース)
    const candIds = [];
    try { const e = findSources(target); if (e?.sources) for (const s of e.sources) if (s?.kind === "block") candIds.push(s); } catch {}
    try { const e2 = leg?.item && leg.item !== target ? findSources(leg.item) : null; if (e2?.sources) for (const s of e2.sources) if (s?.kind === "block") candIds.push(s); } catch {}
    for (const s of candIds) { if (isStoneOre(s.id) && dimOk(s.where?.dim || "overworld")) return { depth: shallowMineDepth(bot, leg), item: leg.item }; }
    if (leg?.via && isStoneOre(leg.via)) {
      // via の次元は sourcing 源で確認できる場合だけ許可し、不明な nether 系は立てない
      let viaDim = null; try { const ev = findSources(target); const hit = ev?.sources?.find((s) => s.id === leg.via); viaDim = hit?.where?.dim || null; } catch {}
      if (dimOk(viaDim)) return { depth: shallowMineDepth(bot, leg), item: leg.item };
    }
    if (leg?.item === "group:cobble") return { depth: shallowMineDepth(bot, leg), item: leg.item };
    return null;
  } catch { return null; }
}
// キュー0副次 R1 (cycle1421, a01実測/a02設計A′): 単発ミッション側の toolNeed 消費点。
// 消費ロジックは複写せず、適格な単発 gather ミッションを「再開 leg 1本の合成長期タスク」へ昇格させ、
// toolNeed を残したまま次 tick の tickLongTask 内消費点 (差し込み・上限・終端・発話) へ委ねる。
function tickToolPrepPromote(bot, owner, r) {
  try {
    if (!r.toolNeed) return false;
    // 掃除は lt 側消費点と同一条件 (鮮度300秒 / 充足済み)
    if (Date.now() - (r.toolNeed.at || 0) >= 300000 || bestPickLevel(bot) >= (r.toolNeed.reqLv || 0)) { r.toolNeed = null; return false; }
    const m = r.mission, mo = m?.order;
    // 適格ゲート: 等価な gather leg で表せる単発ミッションだけを昇格する (寄り道・建築・工程子ミッションは親の経路へ委ねる)
    if (!m || m.status !== "active" || !mo || mo.kind !== "gather" || mo.legsOnly) return false;
    if (r.buildPlan) return false;
    if ((r.toolNeed.reqLv || 0) < 1) return false;
    const step = m.steps?.[m.currentStep];
    if (!step || step.type !== "gather_block") return false;
    // TOOLPROMOTE-SIDEGATE-01 (cyc2443, B案): 未完了の寄り道は昇格を遮らず、残量だけ resumeLeg へ引き継ぐ (同対象は need へ合算)
    const sideTasks = []; let sideFold = 0;
    for (const s of (m.steps || [])) { if (!s || s.type !== "side_collect" || s.status === "done") continue; const sr = (s.need || 0) - (s.have || 0); if (sr <= 0) continue; if (s.target === mo.target) sideFold += sr; else sideTasks.push({ kind: s.kind || "gather", target: s.target, amount: sr }); }
    const remain = (mo.amount || 0) - (step.have || 0);
    if (remain <= 0) return false;
    const needTotal = countOfGroup(countInv(bot), mo.target) + remain + sideFold; // leg の need は lt 意味論 (手持ち+不足分、材料不足差し込みの前例)
    const resumeLeg = { type: "gather", item: mo.target, need: needTotal, via: null, yRange: null, depth: mineDepthFor(mo.target), crafts: 0, needs: null, station: null, sideTasks };
    r.longtask = { target: mo.target, name: mo.name || lname(mo.target), amount: mo.amount, legs: [resumeLeg], legIdx: 0, phase: "legs", returnTo: mo.returnTo || "owner", hostiles: mo.constraints?.hostiles || "avoid", forbiddenTargets: mo.constraints?.forbiddenTargets || [], window: mo.constraints?.window ? { raw: mo.constraints.window.raw || "", kind: mo.constraints.window.kind || "" } : null, startedAt: m.startedAt || Date.now(), dialogPolicy: mo.dialogPolicy ?? null, toolRepairs: r.toolPrepTotal || 0, toolPrepFails: r.toolPrepFailTotal || 0 }; // cycle2058: 失敗 streak も昇格を跨いで引き継ぐ
    r.mission = null; r.ltLegActive = false; r.mineLeg = null; r.spiral = null;
    persistMission(bot, r, true); saveLongTask(bot, r);
    // toolNeed は消さない: 次 tick の tickLongTask が既存消費点で道具準備 leg を resumeLeg の前へ差し込む
    return true;
  } catch { return false; }
}
// SMELT-FUEL-UNRESERVED-01: 後続 leg 群の needs 集計 (精錬の燃料予約へ任意の第3引数として渡す。leg 本体へは書き込まない)
function restNeedsAfter(legs, idx) { const out = {}; if (!Array.isArray(legs)) return out; for (let i = idx + 1; i < legs.length; i++) { const rn = legs[i]?.needs; if (!rn) continue; for (const [k, v] of Object.entries(rn)) if (Number.isFinite(v) && v > 0) out[k] = (out[k] || 0) + v; } return out; }
// CRAFT/SMELT-PARTIAL-01: leg 実行前に既所持分を差し引いた残量へ縮小する (gather 分岐の remain 換算と同型)
function shrinkLegToRemain(leg, have) {
  const need = leg.need || 1, remain = need - have;
  if (remain <= 0) return null;
  const craftsTotal = leg.crafts > 0 ? leg.crafts : null;
  const outPer = craftsTotal ? need / craftsTotal : 1;
  const crafts = Math.ceil(remain / outPer);
  const scale = craftsTotal ? crafts / craftsTotal : 1;
  const needs = {}; for (const [k, v] of Object.entries(leg.needs || {})) needs[k] = Math.round(v * scale);
  return { ...leg, need: crafts * outPer, crafts, needs };
}
function tickLongTask(bot, owner, r, ctx) {
  const lt = r.longtask; if (!lt) return false; if (typeof tickOreLegBudget === "function" && tickOreLegBudget(bot, owner, r, lt)) return true;
  if (lt.waitForStock && Date.now() - (lt.waitForStock.at || 0) > STOCK_WAIT_MAX_MS) { try { noteFail(bot, "longtask:stock_wait_timeout", new Error(String(lt.waitForStock.item))); } catch {} say(owner, bot, `${nameOfItem(lt.waitForStock.item)}が届かなかったので、長期タスクを中断します`, true); lt.waitForStock = null; return abortLongTask(bot, owner, r); } if (lt.userHold || lt.waitForStock) { if (lt.waitForStock && countOfGroup(countInv(bot), lt.waitForStock.item) >= lt.waitForStock.amount) { lt.waitForStock = null; lt.toolPrepFails = 0; r.toolPrepFailTotal = 0; saveLongTask(bot, r); say(owner, bot, "不足していた物を確認できたので、残りの作業を続けます。", true); } if (lt.userHold || lt.waitForStock) { r.target = { ...bot.location }; return !safetyDanger(ctx); } } if (lt.supplyRun && tickSupplyRecovery(bot, owner, r, lt, ctx)) return true; // R-C4-1 (cyc2375): leg が切り替わるたびに指定道具の装備を再適用する読み手 (工程中の持ち替えで外れた場合の復帰)
  try { if (lt.tool && r.toolAppliedLegIdx !== lt.legIdx) { r.toolAppliedLegIdx = lt.legIdx; applyRequestedTool(bot, owner, r, lt.tool); if (r.toolUseNote) r.toolUseNote = null; } } catch {}
  let fbIds = Array.isArray(lt.forbiddenTargets) ? [...lt.forbiddenTargets] : []; try { if (!Array.isArray(lt.baseForbiddenTargets)) lt.baseForbiddenTargets = deriveBaseForbiddenIds(lt.forbiddenTargets, r.sessionForbids, "gather"); fbIds = recomputeForbiddenIds(lt.baseForbiddenTargets, r.sessionForbids, "gather"); lt.forbiddenTargets = fbIds; } catch {} // v0.5.79: 和集合の単調増加を置換へ (解除が実行中タスクへ反映される) // cycle0117 G6-b: lt スナップショットと現行セッション禁止の和集合 (開始後の禁止も拾う)。断片ハーネス等で純粋核が無い環境ではスナップショットへ fail-safe
  if (lt.phase === "deliver") {
    if (lt.sustainToolRemake) { r.longtask = null; r.ltLegActive = false; r.mineLeg = null; r.spiral = null; saveLongTask(bot, r); if (r.sustainTool) r.sustainTool.stage = "done"; return true; } // 単位2-e (SUSTAIN-TOOL-REMAKE-01): 再作成したツルハシは納品しない。所持確認と鉱場復帰は tickSustainTool が担う
    if (r.work || r.workChain || r.workHoldLeg) { r.work = null; r.workChain = null; r.workHoldLeg = null; } // LT-DELIVER-NOEXIT (cycle1322, a01): deliver 相の終了保証。従来は上限が無く、入庫常時失敗/未到達で
    // 毎tick占有し続け cb_longtask 永続化で再起動でも解消しなかった。計数は lt 自体に保持し再起動を跨ぐ。
    // 旧セーブ復元時は遅延初期化する (未初期化の NaN 比較で出口が閉じる同型事故の予防)。
    if (lt.deliverSince == null) { lt.deliverSince = Date.now(); lt.deliverFails = lt.deliverFails || 0; }
    if (Date.now() - lt.deliverSince > LT_DELIVER_TIMEOUT_MS) { noteFail(bot, "longtask:deliver_timeout", new Error(lt.target)); completeLongTask(bot, owner, r, false, "", `長期タスク、ここまでです。${lt.name}は揃えたのですが、お届け先へ辿り着けませんでした`); return true; }
    if (lt.returnTo === "home") {
      const h = homeOf(bot); const rp = h ? { x: h.x + 0.5, y: h.y + 1, z: h.z + 0.5 } : behindOf(owner, 2);
      if (dist(bot.location, rp) <= DELIVER_RANGE) { r.justDeposited = false; doDeliver(bot, owner, r, { order: { returnTo: "home" } }); if (r.justDeposited) { completeLongTask(bot, owner, r); return true; } lt.deliverFails = (lt.deliverFails || 0) + 1; if (lt.deliverFails > LT_DELIVER_FAIL_LIMIT) { noteFail(bot, "longtask:deliver_failed", new Error(lt.target)); completeLongTask(bot, owner, r, false, "", `長期タスク、ここまでです。${lt.name}は揃えたのですが、拠点へ入庫できませんでした。チェストの空きや設置を確認してください`); return true; } saveLongTask(bot, r); return true; } // v0.4.79 B-1+C-2: 入庫実測なしで完了しない。事前クリアで残留フラグの偽完了も防ぐ
      r.target = rp; r.moveAct = "follow"; return true;
    }
const meeting = typeof cooperativeStand === "function" ? cooperativeStand(bot, owner, r, true) : null; if (owner.dimension.id === bot.dimension.id && dist(bot.location, owner.location) <= DELIVER_RANGE && (true || !meeting) /* v0.5.351 §3: 手渡しの距離にいれば待ち合わせ場所を待たずに渡す (350 pit73: 納品相に入ってから待ち合わせ待ちで上限 7,200 を越えた) */) { /* cycle0659 F2 dim gate */
      const bc = invOf(bot), oc = invOf(owner);
      let delivered = 0;
      // v0.4.70: 手持ちが足りない (探し尽くしても見つからなかった等) 時は、ある分だけ渡して正しく伝える。
      // 以前は必要数ちょうどを取り出そうとして失敗し、手持ちも渡さず「相手の持ち物がいっぱい」と事実と違う理由を伝えていた
      const have = bc ? countOfGroup(countInv(bot), lt.target) : 0;
      const want = Math.min(have, lt.amount);
      if (bc && oc && want > 0) {
        const used = consumeFrom(bc, lt.target, want);
        const n = used ? Object.values(used).reduce((a, v) => a + v, 0) : 0;
        if (n > 0) delivered = giveUsedBreakdown(bc, oc, used); // GROUP-ALIAS-01 (v0.5.304): 消費した実ID内訳のまま渡す (総称 ID を生成しない)。入らなかった分は同じ内訳で手元へ戻す
      }
      if (have < lt.amount) {
        if (delivered > 0) completeLongTask(bot, owner, r, true, "", `長期タスク、ここまでです。${lt.name}は${lt.amount}個のうち${delivered}個しか集まらなかったので、その分をお渡ししました`);
        else completeLongTask(bot, owner, r, false, "", `長期タスク、ここまでです。${lt.name}を集めきれませんでした`);
        return true;
      }
      if (delivered >= lt.amount) completeLongTask(bot, owner, r);
      else if (delivered > 0) completeLongTask(bot, owner, r, true, `（${delivered}個だけ渡せました。残りは私が持っています）`);
      else { noteFail(bot, "longtask:deliver_failed", new Error(lt.target)); completeLongTask(bot, owner, r, false, "相手の持ち物がいっぱいのようです"); }
      return true;
    }
    r.target = meeting || behindOf(owner, 2); r.moveAct = "follow"; return true;
  }
  // cycle0942 キュー0副次: toolNeed の消費点 (道具準備 leg への移行)。tickWork/branchmine が記録した
  // 道具不足を、station 修理差し込みと同型で「必要等級のツルハシを作る工程」へ変換する。
  // 対象は toolNeed.item 個別ではなく収穫等級だけで決める (汎用)。差し込みは最大3回・工程60件まで。
  if (r.toolNeed && (Date.now() - (r.toolNeed.at || 0) >= 300000 || bestPickLevel(bot) >= (r.toolNeed.reqLv || 0))) r.toolNeed = null; // 鮮度切れ/充足済みは掃除
  if (r.toolNeed) {
    const pickId = pickaxeItemForLevel(r.toolNeed.reqLv || 0);
    if (!lt.sustainToolRemake && typeof startSupplyRecovery === "function" && startSupplyRecovery(bot, owner, r, lt, pickId, 1, "tool", fbIds)) return true; // cycle1234 (キュー0副次 R2, a02監査): toolRepairs は差し込み成功時だけ数える
    // (従来は成否判定より前に無条件加算され、上限の意味が弱まっていた)。
    // 上限到達時は station 修理と同型に、理由を述べて長期タスクを中断する終端分岐を持つ
    // (従来は終端が無く、元の leg 再開→再発→再消費の緩いループが残っていた)。
    const toolCapReached = (lt.toolRepairs || 0) >= 3 || lt.legs.length > 60;
    let ins = null;
    if (!toolCapReached) { try { const sub = planLongTask({ target: pickId, amount: 1, constraints: { forbiddenTargets: (typeof fbIds !== "undefined" ? fbIds : []) } }, (typeof legReservedInv === "function" ? legReservedInv(bot, lt) : countInv(bot)), invDurabilityOf(bot)); if (sub && sub.feasible && sub.legs && sub.legs.length) ins = sub.legs; } catch {} }
    const preparingLevel = r.toolNeed.reqLv; r.toolNeed = null; // 成否どちらでも消費する (同じ不足で毎tick差し込み続けない)
    if (!ins && toolCapReached) {
      if (typeof ltInvestFallback === "function" && ltInvestFallback(bot, owner, r)) return true; say(owner, bot, `長期タスクを中断しました。ツルハシを用意できませんでした`, true); return abortLongTask(bot, owner, r); // TOOLPREP-CAP-ORPHAN-01 (cyc2431) は TOOLCHAIN-LT-RESIDUE-01 (cyc2444) の共通畳みへ集約
    }
    if (ins) {
      lt.toolPrepFails = 0; r.toolPrepFailTotal = 0; // 成功で streak を解消する
      lt.toolRepairs = (lt.toolRepairs || 0) + 1;
      r.toolPrepTotal = Math.max(r.toolPrepTotal || 0, lt.toolRepairs); // キュー0副次 R1 (cycle1421): 昇格を跨いでも通算上限が効くよう鏡写しする (追加のみ)
      try { if (typeof noteLegPeak === "function") noteLegPeak(bot, lt); } catch {} if (r.mission) { r.mission = null; clearPlanRecords(r); persistMission(bot, r, true); }
      r.ltLegActive = false; r.mineLeg = null; r.spiral = null; r.work = null; r.workChain = null; r.workHoldLeg = null; r.excWalk = null; r.tunnelExiting = false; if (r.digUp?.why === "exit_hold") r.digUp = null;
      lt.legs.splice(lt.legIdx, 0, ...ins); lt.toolPrepWatch ??= { item:pickId, level:preparingLevel, at:Date.now() };
      saveLongTask(bot, r);
      say(owner, bot, `ツルハシが足りません。${nameOfItem(pickId)}を用意してから続けます`, true);
      return false;
    }
    // cycle2058 (toolNeed無出口, a01実測/a02設計): !ins の繰り返しでは toolRepairs も legs も増えず上限到達不能だった (5,000サイクル中断0回)。
    // 失敗専用カウンタ lt.toolPrepFails (成功側へ混ぜない) を3回で終端へ合流させる。鏡 r.toolPrepFailTotal は streak ゆえ代入で揃える。
    lt.toolPrepFails = (lt.toolPrepFails || 0) + 1; r.toolPrepFailTotal = lt.toolPrepFails;
    if (lt.toolPrepFails >= 3) {
      noteFail(bot, "longtask:tool_prep_exhausted", new Error(pickId));
      if (typeof ltInvestFallback === "function" && ltInvestFallback(bot, owner, r)) return true;
      if (typeof holdForMissingStock === "function" && holdForMissingStock(bot, owner, r, lt, pickId, 1)) return true; say(owner, bot, `長期タスクを中断しました。${nameOfItem(pickId)}を用意する手順が、3回続けて組み立てられませんでした`, true);
      return abortLongTask(bot, owner, r);
    }
    saveLongTask(bot, r);
  }
  if (r.mission) {
    if (r.mission.status === "done") { r.mission = null; clearPlanRecords(r); persistMission(bot, r, true); }
    else if (r.mission.status === "suspended") {
      // RR-05 (cycle1303): cannot_recover は集約ヘルパー tickSuspendedResume が担う (回復待ち→実測再開→期限切れ)。
      // mineLeg の有無で再開可否を決めない (leg の出自でなく mission の回復状態が性質)。expired のときだけ下の終端へ落とす
      if (r.mission.suspendReason === "cannot_recover" || r.mission.suspendReason === "inv_unreadable") {
        const sres = tickSuspendedResume(bot, r);
        if (sres === "waiting") return true;
        if (sres === "resumed") return false;
      } else {
        // cycle0033 F1: mineLeg resume is gated by f1ResumeDecision (progress-less resumes are cut off)
        // LT-SUSPEND 是正 (cycle1532, A01 実測確定): mineLeg は揮発性で DP 復元されず、再計算点 (leg 開始時) は
        // suspended 分岐より後ろにあるため、再起動後は r.mineLeg===null のまま再開ゲートで落ちて即終端していた。
        // cannot_recover と同じく「再開可否を mineLeg の有無で決めない」形へ揃え、判定は F1 (進捗なし再開の打ち切り) のみで行う。
        // mineLeg は再開時に現在 leg から再計算して潜行の継続に使う。
        if (!r.mineLeg) { try { const cl = r.longtask?.legs?.[r.longtask.legIdx]; if (cl) { r.mineLeg = mineLegForLeg(cl, bot); r.resteerGuard = null; } } catch {} } // RESTEER-GUARD-SAMEKEY-CARRY-01 (cyc2634)
        if (f1ResumeDecision(bot, r) === "terminate") { noteFail(bot, "longtask:suspend_no_progress_exhausted", new Error(`${r.mission.suspendReason || ""}:${r.mission.suspendCount || 0}`)); }
        else { r.mission.status = "active"; r.mission.suspendReason = null; persistMission(bot, r, true); return false; }
      }
      { if (typeof ltInvestFallback === "function" && ltInvestFallback(bot, owner, r)) return true; say(owner, bot, `長期タスクを中断しました。${SUSPEND_JP[r.mission.suspendReason] || "進めなくなりました"}`, true); return abortLongTask(bot, owner, r); }
    }
    else return false; // 実行中は tickMission に任せる
  }
  if (r.ltLegActive && !r.mission) { r.ltLegActive = false; r.mineLeg = null; r.spiral = null; if (typeof completedGatherLeg !== "function" || completedGatherLeg(bot, r, lt)) lt.legIdx++; saveLongTask(bot, r); } // leg はミッションが終了したときだけ消費する (不変条件の明示、cycle0238-a01 実測で現行挙動と完全一致)
  let guard = 0;
  while (lt.legIdx < lt.legs.length && guard++ < 40) {
    const leg = lt.legs[lt.legIdx];
    if (leg.type === "gather" || leg.type === "hunt") {
      const heldForLeg = countOfGroup(countInv(bot), leg.item); const remain = (leg.need || 1) - heldForLeg; try { if (typeof checkLegPeak === "function") checkLegPeak(bot, leg); } catch {}
      if (remain <= 0) { lt.legIdx++; continue; } if (typeof longTaskPickReady === "function" && !longTaskPickReady(bot, r, leg)) return true;
      // 丸石は地表に露出していないことが多いので、少し潜って掘る。鉱石は素材ごとの目標深度へ。
      r.mineLeg = mineLegForLeg(leg, bot); r.mineDir = null; r.resteerGuard = null; r.mTargetLoc = null; r.mTargetType = null; r.mTargetKey = ""; r.mTargetEntity = null; r.mLock = null; r.mStall = null; /* A5 追補 (v0.5.322): 前 leg の対象は引き継がない (320 実測: 鉄の対象が残ったまま 13,000 tick 静止) */ // RESTEER-GUARD-SAMEKEY-CARRY-01 (cyc2634): 新しい leg では前 leg の resteer ガードを持ち越さない
      // queue2: 性質判定+次元ガードは mineLegForLeg へ集約 (旧3分岐の group:cobble / cobblestone+via=stone は同関数内で同等に成立)
      const legStarted = startMission(bot, owner, r, { kind: leg.type === "hunt" ? "hunt" : "gather", target: legMissionTarget(leg), amount: remain, constraints: { hostiles: lt.hostiles, forbiddenTargets: (typeof fbIds !== "undefined" ? fbIds : []) }, sideTasks: leg.sideTasks || [], returnTo: lt.returnTo, legsOnly: true }, false, { noLongTask: true }); // TOOLPROMOTE-SIDEGATE-01 (cyc2443): 昇格時に引き継いだ寄り道を leg mission へ渡す
      if (!legStarted && !r.mission) { noteFail(bot, "longtask:forbidden_leg", new Error(leg.item)); say(owner, bot, `長期タスクを中断しました。${lname(leg.item)}は、しないと約束している対象です`, true); return abortLongTask(bot, owner, r); } // cycle0117 G2 出口A: 立たなかった leg を消費しない
      if (leg.type === "gather" && r.mission) { const step = r.mission.steps?.[r.mission.currentStep]; if (step?.type === "gather_block") { step.absoluteInventory = true; step.need = leg.need || 1; step.have = heldForLeg; step.lastHave = heldForLeg; persistMission(bot, r, true); } } r.ltLegActive = true;
      say(owner, bot, `工程${lt.legIdx + 1}/${lt.legs.length}：${legLabel(leg, lname)}`, true);
      saveLongTask(bot, r);
      return false;
    }
    if (leg.type === "craft" || leg.type === "smelt") {
      if (countOfGroup(countInv(bot), leg.item) >= (leg.need || 1)) { lt.legIdx++; continue; }
      if (!ensureStation(bot, r, leg)) { if (typeof approachStationSite === "function" && approachStationSite(bot, r, leg)) return true;
        // v0.4.67: 作業台・かまどを持っていない (計画処理が工程を入れ忘れることがある) なら、作る工程を差し込んで続ける
        const stationId = leg.type === "smelt" ? "minecraft:furnace" : "minecraft:crafting_table";
        const knownReason = leg.type === "smelt" && r.stationKnown && (Date.now() - (r.stationKnown.at || 0) < 5000) ? r.stationKnown.reason : null; // SMELT-STATION-REPAIR-CLASS-01 (cyc2480): 理由分離。cap_over (既知設備が遠方) は設備が実在するため加算も作製差し込みもしない
        if (knownReason !== "cap_over") leg.stationRepairs = (leg.stationRepairs || 0) + 1;
        let ins = null;
        if (knownReason !== "cap_over" && !hasItem(bot, stationId) && leg.stationRepairs <= 3 && lt.legs.length <= 60) { try { const sub = planLongTask({ target: stationId, amount: 1, constraints: { forbiddenTargets: (typeof fbIds !== "undefined" ? fbIds : []) } }, countInv(bot), invDurabilityOf(bot)); if (sub && sub.feasible && sub.legs && sub.legs.length) { ins = sub.legs.filter((l) => !l.invest); if (!ins.length) ins = null; else if (typeof legsToAbsoluteNeeds === "function") ins = legsToAbsoluteNeeds(ins, countInv(bot)); } /* v0.5.326 §4: 不足の補充・設備の差し込みに効率投資 (木の斧など) を混ぜない。混ぜると補充すべき材料を投資が食い、見積もりが永久に合わない */ } catch {} }
        if (ins) { lt.legs.splice(lt.legIdx, 0, ...ins); saveLongTask(bot, r); continue; }
        if (typeof noteCraftLegFail === "function") noteCraftLegFail(bot, r, lt, leg, { reason: "station_unavailable", station: stationId, knownReason, stationRepairs: leg.stationRepairs }); if (typeof ltInvestFallback === "function" && ltInvestFallback(bot, owner, r)) return true; say(owner, bot, `長期タスクを中断しました。${leg.type === "smelt" ? "かまど" : "作業台"}を用意できませんでした`, true); return abortLongTask(bot, owner, r);
      }
      const execLeg = shrinkLegToRemain(leg, countOfGroup(countInv(bot), leg.item)) || leg;
      const res = leg.type === "craft" ? executeCraftLeg(invOf(bot), execLeg) : executeSmeltLeg(invOf(bot), execLeg, restNeedsAfter(lt.legs, lt.legIdx));
      if (res?.ok && res.used && typeof recordLegConsumption === "function") recordLegConsumption(bot, lt, res.used, leg); // 6-ML ML-H01/H02 (cycle1322, a02): CRAFT/SMELT の実行結果を result 軸へ記録する (記録のみ・分岐不変)。
      // fromCraftResult は act を持たないため、rec 形へ射影してから commit する (そのままでは EXP 化されない)。
      try { const norm = fromCraftResult(res); const rec = { act: leg.type === "craft" ? "CRAFT" : "SMELT", ok: !!norm?.ok, reason: norm?.reason || null, item: res?.produced || leg.item || null, gained: res?.ok ? (execLeg.need || 0) : 0, at: Date.now() }; if (leg.type === "craft") r.lastCraft = rec; else r.lastSmelt = rec; commitLastAction(r, rec); } catch {}
      pickUpPlacedStation(bot, r); // v0.4.67: 自分で置いた作業台・かまどは持ち歩く (置きっぱなしだと、遠くで次の工程を始めた時に用意できず中断していた)
      if (res.bucketPending > 0) { // SMELT P2: 空バケツ返却の残数は足元へ16個ずつ落とし、失敗は記録する (drink_milk と同型)
        let rest = res.bucketPending, dropFailed = false;
        while (rest > 0) { const chunk = Math.min(16, rest); try { bot.dimension.spawnItem(new ItemStack("minecraft:bucket", chunk), bot.location); rest -= chunk; try { if (shouldToss({ spawned: true, suppressed: !!((r.lastCtx?.danger?.safetyCount ?? 0) > 0) || !!r.work, lastFiredMs: r.tossAnimLastAt ?? null, nowMs: Date.now() })) { r.tossAnimAt = Date.now(); r.tossAnimLastAt = r.tossAnimAt; r.lastToss = { at: r.tossAnimAt, armPitchDeg: -35 }; } } catch {} } catch { dropFailed = true; break; } } // POLISH-ANIM-TOSS-01 (cycle1400): 出現成功の辺でのみ投げ出し表現を開始 (表示層のみ)
        if (dropFailed || rest > 0) noteFail(bot, "smelt:bucket_lost", new Error("empty bucket drop failed"));
      }
      if (res.rollbackLost && Object.keys(res.rollbackLost).length) { // CRAFT-TX-LOST-NOREADER-01: 戻し切れなかった材料の申告を受け、失われた品目と個数を明示する (bucketPending と同型の受け皿)
        noteFail(bot, "craft:rollback_lost", new Error(JSON.stringify(res.rollbackLost)));
        try { say(owner, bot, `材料の一部を戻しきれませんでした。失われた分: ${Object.entries(res.rollbackLost).map(([id, n]) => `${nameOfItem(id)}×${n}`).join("、")}`, true); } catch {}
      }
      if (res.producedKept > 0) { // CRAFT-TX-FULLREMOVE-01: 満杯経路で成果物の除去に失敗し、材料復元をせず成果物が手持ちに残ったことの申告
        noteFail(bot, "craft:produced_kept", new Error(`${res.produced || leg.item} x${res.producedKept}`));
        try { say(owner, bot, `持ち物がいっぱいで、作った${nameOfItem(res.produced || leg.item)}が${res.producedKept}個手持ちに残っています。材料は戻していません`, true); } catch {}
      }
      if (res.ok) { say(owner, bot, `工程${lt.legIdx + 1}/${lt.legs.length}：${nameOfItem(res.produced || leg.item)}ができました`, true); lt.legIdx++; saveLongTask(bot, r); continue; }
      if (res.missing && typeof startSupplyRecovery === "function" && startSupplyRecovery(bot, owner, r, lt, res.missing, res.missingCount || 1, "material", fbIds)) return true; if (res.missing) { // 材料不足は、不足分の工程を組み立て直して差し込む (自己修正)
        // v0.4.67: 以前は「不足数」を必要数にした採取工程を差し込んでいた。工程側は「手持ちの合計 >= 必要数」で完了と
        // 判定するため、手持ちが少しでもあると即完了→クラフトがまた不足→差し込み…を 1 回の判断で 40 回繰り返し、
        // 工程が数分で 2000 を超えて cb_longtask の保存 (上限 32KB) に失敗していた。板材のように「集められない」材料もあった。
        { const hv = countOfGroup(countInv(bot), res.missing); if (leg.repairLastHave == null || hv <= leg.repairLastHave) leg.repairs = (leg.repairs || 0) + 1; leg.repairLastHave = hv; } if (typeof noteCraftLegFail === "function") noteCraftLegFail(bot, r, lt, leg, res); // v0.5.329 §2: 前回の修理から手持ちが増えた (進捗が出た) 修理は上限を消費しない。進捗ゼロの修理は従来どおり 3 回で打ち切る / v0.5.328 §C
        if (leg.repairs > 3 || lt.legs.length > 60) {
          noteFail(bot, "longtask:repair_exhausted", new Error(`${leg.item} missing ${res.missing}`));
          if (typeof ltInvestFallback === "function" && ltInvestFallback(bot, owner, r)) return true;
          say(owner, bot, `長期タスクを中断しました。${lname(res.missing)}の見積もりが合わず、材料を揃えきれませんでした`, true);
          return abortLongTask(bot, owner, r);
        }
        const inv = countInv(bot);
        const needTotal = countOfGroup(inv, res.missing) + (res.missingCount || 1); // 必要数は「手持ち + 不足分」の合計
        let ins = null;
        try { const sub = planLongTask({ target: concreteItemOf(res.missing, inv), amount: needTotal, constraints: { forbiddenTargets: (typeof fbIds !== "undefined" ? fbIds : []) } }, inv, invDurabilityOf(bot)); if (sub && sub.feasible && sub.legs && sub.legs.length) { ins = sub.legs.filter((l) => !l.invest); if (!ins.length) ins = null; else if (typeof legsToAbsoluteNeeds === "function") ins = legsToAbsoluteNeeds(ins, countInv(bot)); } /* v0.5.326 §4: 不足の補充・設備の差し込みに効率投資 (木の斧など) を混ぜない。混ぜると補充すべき材料を投資が食い、見積もりが永久に合わない */ } catch {}
        if (!ins && (typeof fbIds !== "undefined" ? fbIds : []).length && ((typeof fbIds !== "undefined" ? fbIds : []).includes(res.missing) || (typeof fbIds !== "undefined" ? fbIds : []).includes(concreteItemOf(res.missing, inv)) || (typeof fbIds !== "undefined" ? fbIds : []).includes("minecraft:" + res.missing))) { noteFail(bot, "longtask:repair_exhausted", new Error(`${leg.item} missing forbidden ${res.missing}`)); say(owner, bot, `長期タスクを中断しました。${lname(res.missing)}は、しないと約束している対象です`, true); return abortLongTask(bot, owner, r); } // cycle0117 G6-b: 生legフォールバックの禁止照合 (decomposer を通らない唯一の経路)
        if (!ins) ins = [{ type: "gather", item: res.missing, need: needTotal, via: null, yRange: null, depth: mineDepthFor(res.missing), crafts: 0, needs: null, station: null }];
        lt.legs.splice(lt.legIdx, 0, ...ins);
        saveLongTask(bot, r); continue;
      }
      if (typeof noteCraftLegFail === "function") noteCraftLegFail(bot, r, lt, leg, res); if (typeof ltInvestFallback === "function" && ltInvestFallback(bot, owner, r)) return true; say(owner, bot, `長期タスクを中断しました。${res.reason || "工程に失敗しました"}`, true); return abortLongTask(bot, owner, r);
    }
    lt.legIdx++;
  }
  if (lt.legIdx >= lt.legs.length && lt.keepResult) { completeLongTask(bot, owner, r, true, "", `${lt.name}を${lt.amount}個、用意できました`); return true; } if (lt.legIdx >= lt.legs.length) { lt.phase = "deliver"; lt.deliverSince = Date.now(); lt.deliverFails = 0; saveLongTask(bot, r); say(owner, bot, `${lt.name}が揃いました。お届けします`, true); return true; } /* WH-AUTO-01 (v0.5.313): 自分で使う物 (整理用のチェスト) は渡さず手元に残す */
  return false;
}
// TOOLCHAIN-LT-RESIDUE-01 (cyc2444): tickLongTask の直接中断8経路と allowOnly の同型中断1件の共通畳み。
// 従来は経路ごとに掃除が手書きされ、保留 (pendingAfterTool/pendingGearSet) の clear が全経路で漏れて
// 無関係な次 mission の完了時に中断したはずの注文が復活していた。掃除範囲は8経路の和集合で
// completeLongTask の正規形へ整列する。pendingAfterTool があった場合のみ、:2916 と同一文で破棄を明示する (RG-5 U1 先例)。
// INVEST-FALLBACK-01 (v0.5.304 改): 効率投資の工程 (leg.invest) で詰まったら、長期タスクを中断せず必須計画 (fallbackLegs:
// 採取に最低限要る道具だけ、無ければ素手) へ1回だけ切り替える。採取可能性は投資の成否に依存させない。
// 既に持っている道具・材料を作る工程は飛ばす。切り替え後の失敗は通常どおり中断する (二重の救済はしない)。
function ltInvestFallback(bot, owner, r) {
  try {
    const lt = r.longtask;
    if (!lt || lt.fellBack || !Array.isArray(lt.fallbackLegs) || !lt.fallbackLegs.length) return false;
    const leg = Array.isArray(lt.legs) ? lt.legs[lt.legIdx] : null;
    if (!leg || !leg.invest) return false;
    const inv = (() => { try { return countInv(bot); } catch { return {}; } })();
    const legs = lt.fallbackLegs.map((l) => ({ ...l })).filter((l) => !(l.type === "craft" && /_(pickaxe|axe|shovel|hoe|sword)$/.test(l.item || "") && countOfGroup(inv, l.item) >= (l.need || 1)));
    noteFail(bot, "longtask:invest_fallback", new Error(`${leg.type}:${leg.item}`));
    if (r.mission) { r.mission = null; clearPlanRecords(r); persistMission(bot, r, true); }
    lt.legs = legs; lt.legIdx = 0; lt.fellBack = true; lt.fallbackLegs = null;
    r.ltLegActive = false; r.mineLeg = null; r.spiral = null; r.f1ProgSnap = null; r.f1NoProgResumes = 0; r.f1ProgAt = 0;
    saveLongTask(bot, r);
    try { say(owner, bot, `効率のための道具の準備がうまくいかないので、今ある道具で${lt.name}を集めます`, true); } catch {}
    return true;
  } catch { return false; }
}
function abortLongTask(bot, owner, r) {
  const _pt = r.pendingAfterTool || null; if (typeof noteWhCraftEnd === "function") noteWhCraftEnd(r, r.longtask && !r.longtask.initiative, false, "longtask_abort", r.lastSay || ""); // v0.5.325 §2
  if (r.mission) { r.mission = null; clearPlanRecords(r); persistMission(bot, r, true); }
  r.ltLegActive = false; r.mineLeg = null; r.spiral = null; r.longtask = null;
  clearPendingTool(bot, r); clearPendingGearSet(bot, r);
  saveLongTask(bot, r);
  if (_pt && owner) { try { const _tid = toolItemIdOf(_pt.tool); say(owner, bot, `${_tid ? nameOfItem(_tid) : "指定の道具"}が用意できなかったため、先ほどの指示は始められませんでした`, true); } catch {} }
  return true;
}
// 0-C4 RG-1 (cyc2377): 道具調達の保留 (pendingAfterTool) と道具指定の印を畳む共通掃除。
// clearPendingCondition と対で使う。中止・保留失効で残すと、無関係な次ミッションの完了時に
// 中止したはずの本来注文が finishMission 経由で復活する (ゾンビ復活) ため、終了経路では必ず消す。
function clearPendingTool(bot, r) { try { r.pendingAfterTool = null; r.requestedTool = null; r.toolAppliedLegIdx = null; if (bot) dps(bot, "cb_pending_tool", ""); } catch {} }
function savePendingTool(bot, r) { try { dps(bot, "cb_pending_tool", r.pendingAfterTool ? JSON.stringify(stampPersistVersion(r.pendingAfterTool)) : ""); } catch {} } // PERSIST 2b: v:1 stamp (コピーのみ) // RG U3 (cyc2394): 道具調達の保留注文の保存 (R-2 gear テンプレートの横展開、保存対象は注文オブジェクト)
// 0-F R-2 (cyc2379): 防具一式の残り部位 (pendingGearSet) の保存と掃除。従来はメモリのみ保持で、
// (1) 再読込で残り部位が無言で消える (2) 中止・保留失効で畳まれず、無関係な次ミッションの完了時に
// finishMission が拾って未依頼部位を開始しうる、という道具側 RG-1 と同じ非対称が残っていた。
// 保存は DP cb_pending_gear (条件保留 cb_pending_condition と同作法)、掃除は終了経路から必ず通す。
function savePendingGearSet(bot, r) { try { dps(bot, "cb_pending_gear", Array.isArray(r.pendingGearSet) && r.pendingGearSet.length ? JSON.stringify({ v: 1, items: r.pendingGearSet }) : ""); } catch {} } // PERSIST 2b: エンベロープ化
function clearPendingGearSet(bot, r) { try { r.pendingGearSet = null; if (bot) dps(bot, "cb_pending_gear", ""); } catch {} }
function cancelMission(bot, owner, r, silent = false) {
  clearPendingCondition(bot, r); // E-02+E-01: 中止は条件保留も畳む (保留だけが残って後で発火するのを防ぐ。DP 側も同時に消す)
  clearPendingTool(bot, r); // RG-1 (cyc2377): 中止は道具調達の保留も畳む (条件保留と同じ非対称の解消)
  try { r.returnLatch = null; } catch {} // P5-R06 V2: 中止は帰還ラッチも畳む
  if (r.mission) { r.mission = null; clearPlanRecords(r); persistMission(bot, r, true); dps(bot, "cb_order", ""); }
  r.work = null; r.workHoldLeg = null; r.workChain = null; r.dialogRetreat = null; r.dialogDraft = null; // cycle0033 F2: cancelled work must not keep occupying tickAutonomy
  r.tunnel = null; r.d2Anchor = null; // TUNNELEXIT-STALE-TUNNEL-01 (cyc2402): 中止も終了経路として掘進状態を畳む (tunnelPath は残す)
  if (r.buildPlan && typeof buildProgressReport === "function") { r.workReport = buildProgressReport(bot, r.buildPlan); r.buildResume = r.buildPlan; } r.buildPlan = null;
  r.buildStallKey = null; r.buildStallSince = 0; r.buildStallBest = null; r.buildDangerSince = null; r.buildDangerNoted = false; r.buildProgressAt = null; r.buildProgressIdx = null; r.buildProgressPlaced = null; // 基礎 R-3 (v0.4.81, cycle0417-a04): 中止した建築の stall/危険時計を残さない + BUILD-HOLD-NOEXIT (cycle1343)
  clearPendingGearSet(bot, r); // 0-F R-2 (cyc2379): 中止は一式の残り部位も畳む (残すと次ミッション完了時に未依頼部位が開始する)
  if (!silent) say(owner, bot, "指示、中止しました。……今の作業はここまでです", true); if (!silent && typeof noteWhCraftEnd === "function") noteWhCraftEnd(r, true, false, "cancelled", "中止の指示"); // v0.5.325 §2
}
const SUSPEND_JP = { target_not_found: "対象が見つかりませんでした", no_progress: "進捗が止まってしまいました", cannot_reach_area: "指定の場所へ辿り着けませんでした", cannot_return: "帰還できませんでした", cannot_recover: "体力が回復しませんでした", unknown_step: "手順が読み取れませんでした", inv_unreadable: "持ち物が読み取れませんでした", hostile_stuck: "敵に阻まれて進めなくなりました" }; // cannot_recover は cycle0731 / hostile_stuck は cycle0606 で追加 (欠落していた表示漏れ)
function handleMissionSay(bot, owner, r, d) {
  const m = r.mission; if (!m) return;
  if (d.reason === "step_complete") { if (d.step === "hunt_entity" && m.huntLoot) m.huntLoot.sites = []; if (!m.order.legsOnly) say(owner, bot, `${nameOfItem(m.order.target)}、必要数は揃いました。……悪くない進みです`); return; }
  if (d.reason === "mission_complete") {
    if (!m.order.legsOnly) {
      if (m.order.kind === "goto") { const a = m.order.area || (m.steps || []).find((st) => st?.type === "goto_area")?.target || null; say(owner, bot, a ? `座標（${a.x}, ${a.y}, ${a.z}）に着きました` : "指定の場所に着きました", true); }
      else if (r.deliverFail) say(owner, bot, `集めたのですが、${m.order.returnTo === "home" ? "拠点へ入庫できませんでした" : "お渡しできませんでした"}。相手側の空きがないか、チェストが見つかりませんでした`, true);
      else say(owner, bot, `指示、完了しました。${nameOfItem(m.order.target)}を${m.order.amount}個、${m.order.returnTo === "home" ? "拠点へ入庫しました" : "お渡ししました"}`, true);
      if (m.order.kind !== "goto" && !r.deliverFail && m.order.returnTo === "home") { try { if (!r.homebowState) r.homebowState = createHomebowState(); const hb = noteHomeArrival(r.homebowState, { nowMs: Date.now(), deposited: true, danger: false, falling: r.selfFalling === true }); r.homebowState = hb.state; if (hb.fired) r.lastHomebow = { at: Date.now() }; } catch {} } // POLISH-ANIM-HOMEBOW-01 feeder (表示層のみ・実機確認待ち)
    }
    if (!r.longtask && !m.order.legsOnly && !m.order.initiative) rememberDialogCompletion(bot, r, m, !r.deliverFail); r.deliverFail = false;
    finishMission(bot, owner, r);
    return;
  }
  if (typeof d.reason === "string" && d.reason.startsWith("suspended:")) {
    if (!r.suspendNotified) { r.suspendNotified = true; say(owner, bot, `指示を保留しました。${SUSPEND_JP[d.reason.slice(10)] || "進めなくなりました"}。……指示自体は残してあります`, true); }
    return;
  }
  if (d.reason === "detour_resume") say(owner, bot, "本作業に戻ります");
}
// O5-KURE-GIVE-01 (cyc2517): 対象個数だけの受け渡し。長期タスク deliver 相 (addTo 往復形) が正で、
// transferFiltered (全量寄せ) は使わない (所持の余りまで渡すと give の契約に反する)。
// 主人へ n 個入れ、入らなかった分はリゼへ戻す。戻り値は実際に渡せた個数。
// GROUP-ALIAS-01 (v0.5.304, LizeBench 修正3 deliver_mix PASS 形): consumeFrom の内訳 { 実ID: 個数 } をそのまま相手へ加え、
// 入らなかった分は同じ実IDで自分へ戻す (消さない・総称 ID を作らない)。戻り値は渡せた合計。
function giveUsedBreakdown(from, to, used) {
  let delivered = 0;
  for (const [id, k] of Object.entries(used || {})) {
    if (!(k > 0)) continue;
    const left = addTo(to, id, k);
    delivered += k - left;
    if (left > 0) addTo(from, id, left);
  }
  return delivered;
}
function deliverAmountToOwner(bot, owner, target, amount) {
  try { if (owner.dimension.id !== bot.dimension.id) return 0; } catch { return 0; }
  const bc = invOf(bot), oc = invOf(owner);
  if (!bc || !oc || !target || !(amount > 0)) return 0;
  let have = 0; try { have = countOfGroup(countInv(bot), target); } catch { have = 0; }
  const want = Math.min(have, Math.floor(amount));
  if (want <= 0) return 0;
  const used = consumeFrom(bc, target, want);
  const n = used ? Object.values(used).reduce((a, v) => a + v, 0) : 0;
  if (n <= 0) return 0;
  return giveUsedBreakdown(bc, oc, used); // GROUP-ALIAS-01: 実ID内訳のまま渡す
}
function doDeliver(bot, owner, r, m) {
  if (m.order.returnTo === "home") { if (m.huntLoot && typeof depositHuntLoot === "function") return depositHuntLoot(bot, owner, r, m); execArrive(bot, owner, { act: "deposit" }, r.lastCtx || {}, null); if (r.justDeposited) { r.deliveredFlag = true; r.deliverFail = false; } return; }
  // O5-KURE-GIVE-01 (cyc2517): give の納品は要求個数だけに限定する (余剰・副産物はリゼに残る)
  if (m.order.give && m.order.target) {
    const movedGive = deliverAmountToOwner(bot, owner, m.order.target, m.order.amount ?? 1);
    r.deliverFail = movedGive === 0;
    if (movedGive === 0) noteFail(bot, "deliver:give_nothing_moved", new Error(String(m.order.target)));
    if (movedGive > 0) { const st = stats(bot); st.deliver = (st.deliver || 0) + movedGive; saveStats(bot, st); r.deliveredFlag = true; r.justDelivered = true; system.runTimeout(() => { r.justDelivered = false; }, 100); dps(bot, "cb_bond", Math.min(100, dp(bot, "cb_bond", 30) + 1)); noteNod(r, movedGive); }
    return;
  }
  try { if (owner.dimension.id !== bot.dimension.id) { r.deliverFail = true; noteFail(bot, "deliver:dim_mismatch", new Error("owner in another dimension")); return; } } catch { r.deliverFail = true; return; } // cycle0659 F2 dim gate
  const oc = invOf(owner); if (!oc) { r.deliverFail = true; noteFail(bot, "deliver:no_owner_inv", new Error("owner inventory unavailable")); return; }
  const res = transferFiltered(bot, oc, m.huntLoot ? id => m.huntLoot.ids.includes(id) : null); recordStore(r, "doDeliver", res); if (m.huntLoot) { m.huntLoot.delivered = (m.huntLoot.delivered || 0) + res.moved; if (res.moved > 0 && m.huntLoot.delivered < m.order.amount) { persistMission(bot, r, true); return; } }
  // 検証: 1個も渡せなかったら「成功したつもり」にせず失敗として記録する
  r.deliverFail = res.moved === 0;
  if (res.moved === 0) noteFail(bot, "deliver:nothing_moved", new Error("transfer moved 0")); if (res.moved === 0 && typeof deliverNothingExit === "function") { if (deliverNothingExit(bot, owner, r, m)) return; } else r.deliverNothingN = 0;
  if (res.moved > 0) { const st = stats(bot); st.deliver = (st.deliver || 0) + res.moved; saveStats(bot, st); r.deliveredFlag = true; r.justDelivered = true; system.runTimeout(() => { r.justDelivered = false; }, 100); dps(bot, "cb_bond", Math.min(100, dp(bot, "cb_bond", 30) + 1)); noteNod(r, res.moved); }
}
// POLISH-ANIM-NOD-01 (cycle1036): 納品で実際に渡せたときだけ頷きを開始する (表示層のみ)
// POLISH-ANIM-FLINCH-01 (cycle1051): 予兆エンティティの出現の辺で身構えを開始する (表示層のみ・実機確認待ち)
function noteFlinch(bot, r, cand) {
  try {
    if (!r) return;
    const prev = r.flinchSeenIds instanceof Set ? r.flinchSeenIds : new Set();
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const res = decideFlinch(prev, Array.isArray(cand) ? cand : [], { lastFiredMs: r.flinchAnimLastAt ?? null, nowMs: Date.now(), inWater, falling: r.selfFalling === true });
    r.flinchSeenIds = new Set((Array.isArray(cand) ? cand : []).map(e => e.id));
    if (res && res.flinch) { r.flinchAnimAt = Date.now(); r.flinchAnimLastAt = r.flinchAnimAt; }
  } catch {}
}
function noteNod(r, moved) { try { if (shouldNod({ moved, lastFiredMs: r.nodAnimLastAt ?? null, nowMs: Date.now() })) { r.nodAnimAt = Date.now(); r.nodAnimLastAt = r.nodAnimAt; } } catch {} }
// POLISH-ANIM-SUMMONSCAN-01 (cycle1110): 明示召喚・復元が成功した辺でのみ見回しを開始する (表示層のみ・実機確認待ち)。追随テレポートでは呼ばない
function noteSummonScan(r) { try { if (r && shouldSummonScan({ lastFiredMs: r.summonScanLastAt ?? null, nowMs: Date.now() })) { r.summonScanAt = Date.now(); r.summonScanLastAt = r.summonScanAt; } } catch {} }
// POLISH-ANIM-SKYGLANCE-01 (cycle1133): 雨の降り始めの辺でのみ見上げを開始する (表示層のみ・実機確認待ち)。辺は結果に関わらず毎回消費する
// POLISH-ANIM-LOOKBACK-01 (cycle1153): 主人距離が閾値10を下から上へ跨いだ辺でのみ振り返りを開始する (表示層のみ・実機確認待ち)。辺は結果に関わらず毎回消費する
function noteLookback(r, c) {
  try {
    if (!r || !c) return;
    const prev = r.lookbackPrevDist;
    const d = c.self?.distOwner;
    r.lookbackPrevDist = d;
    let inWater = false; try { inWater = !!c.x?.inWater; } catch {}
    if (shouldLookback({ prevDist: prev, dist: d, danger: !!(c.danger && c.danger.safetyCount > 0), working: !!r.work, falling: r.selfFalling === true, inWater, inspectActive: isInspectActive(r.inspectAnimAt, Date.now()), nodActive: isNodActive(r.nodAnimAt, Date.now()), flinchActive: isFlinchActive(r.flinchAnimAt, Date.now()), summonScanActive: isSummonScanActive(r.summonScanAt, Date.now()), skyglanceActive: isSkyglanceActive(r.skyglanceAt, Date.now()), lastFiredMs: r.lookbackAnimLastAt ?? null, nowMs: Date.now() })) { r.lookbackAnimAt = Date.now(); r.lookbackAnimLastAt = r.lookbackAnimAt; }
  } catch {}
}
// POLISH-ANIM-DRYOFF-01 (cycle1322): 雨上がりの辺でのみ水払いを開始する (表示層のみ・実機確認待ち)。状態は dryoffState に分離保持し skyglance の prevRaining と干渉しない
// POLISH-ANIM-THRESHOLD-01 (cycle1503): 狭い開口部 (左右が固体で挟まれた足セル) へ入った辺でのみ発火を記録する (表示層のみ・実機確認待ち)。開口判定は種別でなく固体配置だけを見る汎用形。
function noteThreshold(bot, dim, r, c) {
  try {
    if (!bot || !dim || !r) return;
    if (!r.thresholdState) r.thresholdState = createThresholdState();
    const fx = Math.floor(bot.location.x), fy = Math.floor(bot.location.y), fz = Math.floor(bot.location.z);
    const solid = (x, y, z) => { try { const b = dim.getBlock({ x, y, z }); return !!b && solidOfTypeId(b.typeId) && !b.isLiquid; } catch { return false; } };
    const inOpening = (solid(fx - 1, fy, fz) && solid(fx + 1, fy, fz)) || (solid(fx, fy, fz - 1) && solid(fx, fy, fz + 1));
    const fired = noteThresholdState(r.thresholdState, { inOpening, nowMs: Date.now(), danger: !!(c?.danger && c.danger.safetyCount > 0), hasWorkTarget: !!r.work, falling: r.selfFalling === true, inWater: !!c?.x?.inWater, flinchActive: isFlinchActive(r.flinchAnimAt, Date.now()) });
    if (fired) r.lastThreshold = { at: Date.now(), firedCount: r.thresholdState.firedCount };
  } catch {}
}
// POLISH-ANIM-ICEBALANCE-01 (cycle1543): 氷上で止まる/向きを変える辺でのみバランス取りを記録する (表示層のみ・実機確認待ち)。
// 足元カテゴリは sfx.js の分類が単一の正。ロール/腕は RP 受け口が無いため r.lastIcebalance 記録のみ、ピッチだけ applyGaze 最下位へ重畳する。
function noteIcebalanceTick(bot, dim, r, c) {
  try {
    if (!bot || !dim || !r) return;
    if (!r.icebalanceState) r.icebalanceState = createIcebalanceState();
    let groundCategory = null;
    try { const gb = dim.getBlock({ x: Math.floor(bot.location.x), y: Math.floor(bot.location.y) - 1, z: Math.floor(bot.location.z) }); if (gb) groundCategory = materialOfTypeId(gb.typeId); } catch {}
    let horizSpeed = null;
    try { const v = bot.getVelocity(); if (v) horizSpeed = Math.abs(v.x) + Math.abs(v.z); } catch {}
    let yawDeg = null;
    try { const rot = bot.getRotation(); if (rot && Number.isFinite(rot.y)) yawDeg = rot.y; } catch {}
    let flying = false; try { flying = bot.isFlying === true; } catch {}
    const fired = noteIcebalanceState(r.icebalanceState, { groundCategory, horizSpeed, yawDeg, nowMs: Date.now(), danger: !!(c?.danger && c.danger.safetyCount > 0), hasWorkTarget: !!r.work, falling: r.selfFalling === true, selfFalling: r.selfFalling === true, inWater: !!c?.x?.inWater, flying, flinchActive: isFlinchActive(r.flinchAnimAt, Date.now()), intentionalDescent: !!(r.mission?.descent || r.spiralDescent) });
    if (fired) { const s = sampleIcebalance(r.icebalanceState, Date.now()); r.lastIcebalance = { at: Date.now(), firedCount: r.icebalanceState.firedCount, trigger: s.trigger, rollSign: s.rollSign }; }
  } catch {}
}

// POLISH-ANIM-SNOWTREAD-01 (cycle2333): 雪カテゴリの足元を歩行し続ける間だけ沈み込み位相を進める (表示層のみ・実機確認待ち)。
// 足元カテゴリは sfx.js の分類が単一の正。体の沈みは RP 受け口が無いため r.lastSnowtread 記録のみ、ピッチだけ applyGaze へ重畳する。
function noteSnowtreadTick(bot, dim, r, c) {
  try {
    if (!bot || !dim || !r) return;
    if (!r.snowtreadState) r.snowtreadState = createSnowtreadState();
    let surfaceCategory;
    try { const gb = dim.getBlock({ x: Math.floor(bot.location.x), y: Math.floor(bot.location.y) - 1, z: Math.floor(bot.location.z) }); if (gb) surfaceCategory = materialOfTypeId(gb.typeId); } catch {}
    const now = Date.now();
    let speed = 0, moved = 0;
    try {
      const lp = r.snowtreadLastPos, lt = r.snowtreadLastAt || 0;
      if (lp) { moved = Math.hypot(bot.location.x - lp.x, bot.location.z - lp.z); const dt = (now - lt) / 1000; if (dt > 0) speed = moved / dt; r.snowtreadDist = (r.snowtreadDist || 0) + moved; }
      r.snowtreadLastPos = { x: bot.location.x, z: bot.location.z }; r.snowtreadLastAt = now;
    } catch {}
    let flying = false; try { flying = bot.isFlying === true; } catch {}
    const ev = noteSnowtread(r.snowtreadState, { surfaceCategory, grounded: !flying && r.selfFalling !== true, moving: moved > 0.01, speed, falling: r.selfFalling === true, flying, inWater: !!bot.isInWater, combat: !!((c?.danger?.safetyCount ?? 0) > 0) }, r.snowtreadDist || 0);
    if (ev && ev.entered) r.lastSnowtread = { at: now, episode: r.snowtreadState.episode };
  } catch {}
}

// POLISH-ANIM-STEPUP-01 (cycle1603): 地上歩行で足元がちょうど +1 上がった辺でのみ発火を記録する (表示層のみ・実機確認待ち)。
// 膝上げは RP 受け口が無いため r.lastStepup 記録のみ、視線ピッチだけ applyGaze 最下位へ重畳する。
function noteStepupTick(bot, dim, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.stepupState) r.stepupState = createStepupState();
    const footY = Math.floor(bot.location.y);
    let flying = false; try { flying = bot.isFlying === true; } catch {}
    const fired = noteStepupState(r.stepupState, { footY, nowMs: Date.now(), danger: !!(c?.danger && c.danger.safetyCount > 0), hasWorkTarget: !!r.work, falling: r.selfFalling === true, selfFalling: r.selfFalling === true, inWater: !!c?.x?.inWater, flying, hovering: flying, flinchActive: isFlinchActive(r.flinchAnimAt, Date.now()), intentionalDescent: !!(r.mission?.descent || r.spiralDescent) });
    if (fired) { const s = sampleStepup(r.stepupState, Date.now()); r.lastStepup = { at: Date.now(), firedCount: r.stepupState.firedCount, trigger: s.trigger }; }
  } catch {}
}
// POLISH-ANIM-EDGEPEEK-01 (cycle1518): 進行方向 1 セル先の落差が 2〜4 マスの範囲へ入った辺でのみ発火を記録する (表示層のみ・実機確認待ち)。落差は固体配置だけから取る汎用形で、ブロック種別の個別判定はしない
function noteEdgepeek(bot, dim, r, c) {
  try {
    if (!bot || !dim || !r) return;
    if (!r.edgepeekState) r.edgepeekState = createEdgepeekState();
    const rot = (() => { try { return bot.getRotation(); } catch { return null; } })();
    if (!rot || !Number.isFinite(rot.y)) return;
    const rad = rot.y * Math.PI / 180;
    const dx = Math.round(-Math.sin(rad)), dz = Math.round(Math.cos(rad));
    const fx = Math.floor(bot.location.x), fy = Math.floor(bot.location.y), fz = Math.floor(bot.location.z);
    const solid = (x, y, z) => { try { const b = dim.getBlock({ x, y, z }); return !!b && solidOfTypeId(b.typeId) && !b.isLiquid; } catch { return false; } };
    let dropDepth;
    if (!solid(fx + dx, fy - 1, fz + dz)) {
      for (let d = 1; d <= 8; d++) { if (solid(fx + dx, fy - 1 - d, fz + dz)) { dropDepth = d; break; } }
    } else { dropDepth = 0; }
    const fired = noteEdgepeekState(r.edgepeekState, { dropDepth, nowMs: Date.now(), danger: !!(c?.danger && c.danger.safetyCount > 0), hasWorkTarget: !!r.work, falling: r.selfFalling === true, selfFalling: r.selfFalling === true, inWater: !!c?.x?.inWater, flinchActive: isFlinchActive(r.flinchAnimAt, Date.now()), intentionalDescent: !!(r.mission?.descent || r.spiralDescent) });
    if (fired) r.lastEdgepeek = { at: Date.now(), firedCount: r.edgepeekState.firedCount };
  } catch {}
}
function noteRainshelter(bot, dim, r, c) {
  try {
    if (!r.rainshelterState) r.rainshelterState = createRainShelterState();
    const now = Date.now();
    const rainingRaw = c?.env?.isRaining;
    const raining = rainingRaw === true;
    if (raining) { if (!r.rainSinceMs) r.rainSinceMs = now; } else if (rainingRaw === false) { r.rainSinceMs = null; r.rainshelterExposed = null; r.rainshelterCoverYaw = null; } // PENDING-ENV-UNKNOWN-RAINEND-01: 未観測 tick では消去分岐へ入らずタイマーを保持する
    if (raining && r.rainSinceMs && now - r.rainSinceMs >= 20000 && now - (r.rainshelterScanAt || 0) >= 1000) {
      r.rainshelterScanAt = now;
      try {
        const fx = Math.floor(bot.location.x), fy = Math.floor(bot.location.y), fz = Math.floor(bot.location.z);
        const solid = (x, y, z) => { try { const b = dim.getBlock({ x, y, z }); return !!b && solidOfTypeId(b.typeId) && !b.isLiquid; } catch { return false; } };
        let exp = true; for (let dy = 2; dy <= 6; dy++) { if (solid(fx, fy + dy, fz)) { exp = false; break; } }
        r.rainshelterExposed = exp;
        if (exp) {
          let bestD = 1e9, bestYaw = null;
          let botYaw = 0; try { botYaw = bot.getRotation().y; } catch {}
          for (let k = 0; k < 8; k++) { const ang = k * Math.PI / 4; const dx = Math.round(Math.sin(ang)), dz = Math.round(Math.cos(ang)); if (!dx && !dz) continue; for (let d = 2; d <= 12; d++) { const cx = fx + dx * d, cz = fz + dz * d; let roof = false; for (let dy = 2; dy <= 6; dy++) { if (solid(cx, fy + dy, cz)) { roof = true; break; } } if (roof) { if (d < bestD) { bestD = d; const ayaw = Math.atan2(-(cx + 0.5 - bot.location.x), cz + 0.5 - bot.location.z) * 180 / Math.PI; bestYaw = ((ayaw - botYaw + 540) % 360) - 180; } break; } } }
          r.rainshelterCoverYaw = bestYaw;
        } else r.rainshelterCoverYaw = null;
      } catch {}
    }
    const mode = (r.work || r.mission) ? "work" : "idle";
    const res = noteRainShelter(r.rainshelterState, { isRaining: raining, rainSinceMs: r.rainSinceMs, nowMs: now, mode, exposed: r.rainshelterExposed ?? null, coverRelYawDeg: r.rainshelterCoverYaw ?? null, inCombat: false, dangerNear: !!((c?.danger?.safetyCount ?? 0) > 0), falling: r.selfFalling === true, inWater: !!c?.x?.inWater, underground: !!c?.x?.underground, workTargetActive: !!r.work, higherGazeActive: isFlinchActive(r.flinchAnimAt, now) });
    if (res?.fired) r.lastRainShelter = { at: now, yawDeg: r.rainshelterState.lockedYawDeg };
  } catch {}
}
function noteDryoff(r, c) {
  try {
    if (!r || !c) return;
    if (!r.dryoffState) r.dryoffState = { prevRaining: undefined, startedAtMs: null, lastFiredAtMs: null };
    let inWater = false; try { inWater = !!c.x?.inWater; } catch {}
    const fired = noteDryoffState(r.dryoffState, { isRaining: c.env?.isRaining, nowMs: Date.now(), danger: !!(c.danger && c.danger.safetyCount > 0), hasWorkTarget: !!r.work, falling: r.selfFalling === true, inWater, flinchActive: isFlinchActive(r.flinchAnimAt, Date.now()), inspectActive: isInspectActive(r.inspectAnimAt, Date.now()), nodActive: isNodActive(r.nodAnimAt, Date.now()), skyglanceActive: isSkyglanceActive(r.skyglanceAt, Date.now()), lookbackActive: isLookbackActive(r.lookbackAnimAt, Date.now()), summonScanActive: isSummonScanActive(r.summonScanAt, Date.now()) });
    if (fired) r.dryoffAt = r.dryoffState.startedAtMs;
  } catch {}
}
function noteSkyglance(r, raining, danger) {
  try {
    if (!r) return;
    const was = r.prevRaining;
    if (typeof raining === "boolean") r.prevRaining = raining; // PENDING-ENV-UNKNOWN-RAINEND-01: 未観測 tick では状態を前進させない (雨→未観測→雨で降り始めの辺を偽造しない)
    if (shouldSkyglance({ wasRaining: was, isRaining: raining === true, danger: danger === true, hasWorkTarget: !!r.work, flinchActive: isFlinchActive(r.flinchAnimAt, Date.now()), inspectActive: isInspectActive(r.inspectAnimAt, Date.now()), nodActive: isNodActive(r.nodAnimAt, Date.now()), lastFiredAtMs: r.skyglanceLastAt ?? null, nowMs: Date.now() })) { r.skyglanceAt = Date.now(); r.skyglanceLastAt = r.skyglanceAt; }
  } catch {}
}
function noteHorizonGlance(bot, r, c) {
  try {
    if (!r) return;
    if (!r.horizonState) r.horizonState = createHorizonState();
    const phase = c?.env?.isDawn ? "dawn" : c?.env?.isDusk ? "dusk" : c?.env?.isNight ? "night" : "day";
    const ev = noteHorizon(r.horizonState, { phase, nowMs: Date.now(), danger: !!((c?.danger?.safetyCount ?? 0) > 0), hasWorkTarget: !!r.work, falling: r.selfFalling === true, inWater: !!bot.isInWater, skyVisible: undefined });
    if (ev?.fired) r.lastHorizonGlance = { at: Date.now(), band: phase };
  } catch {}
}
// POLISH-ANIM-FULLMOONGAZE-01 feeder (v0.5.80): 月相は world.getMoonPhase() が取れる場合のみ供給する。
// 取れない環境では undefined を渡し、純粋核側が UNKNOWN として状態を変えない (満月扱いにしない)。
// nightKey は world.getDay()。新規走査なし・表示層のみ・実機確認待ち。
function noteFullMoonGaze(bot, r, c) {
  try {
    if (!r) return;
    if (!r.fullmoonState) r.fullmoonState = createFullMoonState();
    let phaseIdx; try { const mp = typeof world.getMoonPhase === "function" ? world.getMoonPhase() : undefined; phaseIdx = typeof mp === "number" ? mp : undefined; } catch { phaseIdx = undefined; }
    let nightKey; try { nightKey = world.getDay(); } catch { nightKey = undefined; }
    const ev = noteFullMoon(r.fullmoonState, { moonPhaseIndex: phaseIdx, nightKey, isNight: c?.env?.isNight, nowMs: Date.now(), danger: !!((c?.danger?.safetyCount ?? 0) > 0), combat: !!((c?.danger?.safetyCount ?? 0) > 0), falling: r.selfFalling === true, inWater: !!bot.isInWater, isRaining: c?.env?.isRaining === true, hasWorkTarget: !!r.work });
    if (ev?.fired) r.lastFullMoonGaze = { at: Date.now(), nightKey };
  } catch {}
}
// ENV-02 出口 (cycle0340): lavaStuck 累計は env02_math の純粋核が単独で更新する
// (移動ループの別経路で消されない)。進捗 = 足場の設置数増加。申告は1回だけ。
function noteLavaStuck(bot, owner, r, c) {
  try {
    if (!r) return;
    const inLava = !!(c?.x?.selfInLava);
    const placedN = r.bridgePlacedTotal || 0; // cyc2363 A20: 切り詰めで固定される placed.length でなく単調カウンタで進捗を見る
    const progressed = inLava && r.lavaStuckBridgeN != null && placedN > r.lavaStuckBridgeN;
    r.lavaStuckBridgeN = placedN;
    const res = lavaStuckStep(r.lavaStuck || null, inLava, Date.now(), progressed);
    r.lavaStuck = res.state;
    if (res.declare) {
      try { noteFail(bot, "lava:hopeless_exhausted", new Error("lava stuck 30s without progress"), { expDone: true }); } catch {}
      try { say(owner, bot, "足場を作れません。ブロックを投げ渡してください", true); } catch {}
    }
  } catch {}
}
function noteNightwatchTick(bot, r, c) {
  try {
    if (!r) return;
    if (!r.nightwatchState) r.nightwatchState = createNightwatchState();
    const phase = c?.env?.isNight ? "night" : c?.env?.isDawn ? "dawn" : c?.env?.isDusk ? "dusk" : "day";
    const now = Date.now();
    const idleMs = r.idleSinceMs != null ? now - r.idleSinceMs : null;
    // a16 条件: otherOverlayActive は過渡的な上位重畳のみ (持続型を含めると常時抑制で発火不能)、
    // hovering は実飛行中のみ (常時 true だと受動待機で発火不能) のため、ここではどちらも渡さない
    const ev = noteNightwatch(r.nightwatchState, { phase, idleSustainedMs: idleMs, nowMs: now, danger: !!((c?.danger?.safetyCount ?? 0) > 0), hasWorkTarget: !!r.work, falling: r.selfFalling === true, inWater: !!bot.isInWater });
    if (ev?.fired) r.lastNightwatch = { at: now };
  } catch {}
}
function execSideTask(bot, owner, r, ctx, scan) {
  const t = r.sideTask; if (!t) return;
  // SIDE-COOLDOWN-CHASE (cycle1134): クールダウンは終端でのみ書く。接近中は同一候補を保持し続ける
  try {
    if (!r.sideChase) r.sideChase = createSideChase();
    const range = sideChaseRangeFor(t.type);
    let distNow = null;
    try { distNow = dist(bot.location, t.pos); } catch {}
    const candAlive = !!(ctx?.x?.opportunities || []).some((o) => t.targetId ? o.id === t.targetId : true);
    const ev = chaseTick(r.sideChase, { task: t, distNow, candAlive: t.targetId ? candAlive : true, nowMs: Date.now(), range });
    r.sideContinuation = ev.phase === "continue";
    r.lastSideChase = { phase: ev.phase, reason: ev.reason || null, at: Date.now() };
    if (ev.writeCooldown) { try { noteAttempt(r.sideState, { ...t, key: ev.key }, Date.now()); } catch {} } // cyc2422 SIDE-CHASE-SUPERSEDE-COOLDOWN-MISKEY-01: 終端候補 (ev.key) へ書く
    if (ev.phase === "abandon") { r.sideHeldTask = null; return; }
    if (ev.phase === "complete" && t.type !== "pickup" && t.type !== "hunt") { /* break/harvest は距離完了を使わない */ }
  } catch {}
  if (t.type === "pickup") {
    r.target = { x: t.pos.x, y: t.pos.y, z: t.pos.z }; // cycle1134: item 実体座標に +0.5 を付けない
    const e = (scan?.items || []).find((x) => x.id === t.targetId);
    if (e && dist(bot.location, e.location) < 1.9) pickupItemEntity(bot, owner, e, ctx);
  } else if (t.type === "hunt") {
    const e = [...(scan?.hostiles || []), ...(scan?.animals || [])].find((x) => x.id === t.targetId) || [...(scan?.hostiles || []), ...(scan?.animals || [])].find((x) => x.typeId === t.entityType);
    if (e && entityVisible(bot, e)) { r.target = { ...e.location }; if (dist(bot.location, e.location) < 3.2) zapEntity(bot, r, e); }
    else r.target = { x: t.pos.x + 0.5, y: t.pos.y, z: t.pos.z + 0.5 }; // 0-P S5: LOS 不通過なら生座標へ直行せず、登録時に観測した座標 (t.pos) へ倒す
  } else if (t.type === "break" || t.type === "harvest") {
    if (startWork(bot, r, { x: t.pos.x, y: t.pos.y, z: t.pos.z, typeId: t.blockType })) tickWork(bot, owner, r, ctx);
    else r.target = { x: t.pos.x + 0.5, y: t.pos.y, z: t.pos.z + 0.5 };
  }
}
// 0-C R-C4-4 S5 (cyc2383): 溶岩充填の安全な立ち位置 (設計 tests/cyc2382_a16_rc44s5.md §3)。
// lavaNear は媒体セルでなく立ち位置候補へ当て、媒体方向の近傍は除外して数える。
function fillSafeStand(bot, mediumLoc) {
  try {
    const dim = bot.dimension;
    const free = (x, y, z) => { try { const b = dim.getBlock({ x, y, z }); if (!b) return false; return !solidOfTypeId(b.typeId) && !b.isLiquid; } catch { return false; } };
    const cands = [];
    for (const dy of ACCESS.STAND_DY) for (const [dx, dz] of ACCESS.DIRS) {
      const x = mediumLoc.x + dx, y = mediumLoc.y + dy, z = mediumLoc.z + dz;
      let lavaAround = false;
      for (const [ox, oy, oz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const nx = x + ox, ny = y + oy, nz = z + oz;
        if (nx === mediumLoc.x && ny === mediumLoc.y && nz === mediumLoc.z) continue; // 媒体方向は除外 (第2の罠)
        try { const b = dim.getBlock({ x: nx, y: ny, z: nz }); if (b && b.typeId.includes("lava")) { lavaAround = true; break; } } catch {}
      }
      cands.push({ loc: { x, y, z }, free: free(x, y, z) && free(x, y + 1, z), lavaAround });
    }
    return selectSafeFillStand({ candidates: cands, selfPos: bot.location }).stand;
  } catch { return null; }
}
// S5: tx 直前の現在位置再確認。危険なら tx 0回で媒体セルを60秒 ban し、理由を伝える。
function fillLavaGate(bot, owner, r) {
  try {
    if (r.mTargetFillItem !== "minecraft:lava_bucket" || !r.mTargetLoc) return false;
    const dim = bot.dimension, p = bot.location;
    const cell = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    let selfTypeId = null; try { selfTypeId = dim.getBlock(cell)?.typeId || null; } catch {}
    const neigh = [];
    for (const [ox, oy, oz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const n = { x: cell.x + ox, y: cell.y + oy, z: cell.z + oz };
      if (n.x === r.mTargetLoc.x && n.y === r.mTargetLoc.y && n.z === r.mTargetLoc.z) continue;
      try { const b = dim.getBlock(n); if (b) neigh.push(b.typeId); } catch {}
    }
    if (!fillStandUnsafe({ selfTypeId, neighborTypeIds: neigh })) return false;
    r.lastFill = { act: "FILL", ok: false, reason: "unsafe_stand", item: r.mTargetFillItem, at: Date.now() };
    r.mBanKey = `${Math.floor(r.mTargetLoc.x)},${Math.floor(r.mTargetLoc.y)},${Math.floor(r.mTargetLoc.z)}`; r.mBanUntil = Date.now() + 60000; r.mTargetLoc = null; r.mTargetKey = "";
    if (Date.now() - (r.fillUnsafeSaidAt || 0) > 60000) { r.fillUnsafeSaidAt = Date.now(); try { say(owner, bot, "溶岩のそばに安全に立てる場所がないため、その溶岩は汲みません", true); } catch {} }
    return true;
  } catch { return false; }
}
// 0-C R-C4-4 S4 (cyc2382): 充填 tx の実行部。設計は tests/cyc2381_a16_rc44s4.md §4 が正。
// isAdult は判定手段が無い間は渡さない (false を渡すと全頭 not_adult で永久に充填できない)。
// no_container は失敗記録だけで済ませず、連続3回で本人へ明示する (単発経路には子legが無いため)。
function fillOnce(bot, owner, r) {
  try {
    const item = r.mTargetFillItem || null;
    const def = item ? fillDefOf(item) : null;
    if (!item || !def) { r.lastFill = { act: "FILL", ok: false, reason: "unknown_item", item, at: Date.now() }; return false; }
    if (fillLavaGate(bot, owner, r)) return false; // S5: 溶岩では現在位置が危険なら tx を撃たない
    const step = r.mission?.steps?.[r.mission?.currentStep];
    const want = Math.max(1, step?.need || 1);
    const before0 = countInv(bot);
    if (fillRunsNeeded(def, before0[item] || 0, want) <= 0) return false; // 過充填ガード: 進捗の正である所持数で切る
    const isBlock = def.mediumKind === "block";
    let mediumTypeId = r.mTargetType || null, mediumPresent = false, sameDim = true, dest = null;
    if (isBlock) {
      let b = null; try { b = bot.dimension.getBlock(r.mTargetLoc); } catch {}
      mediumPresent = !!b && isSourceMediumCell(def, b.typeId);
      mediumTypeId = b?.typeId || null;
      dest = r.mTargetLoc ? { x: r.mTargetLoc.x + 0.5, y: r.mTargetLoc.y + 0.5, z: r.mTargetLoc.z + 0.5 } : null;
    } else {
      const e = r.mTargetEntity;
      try { mediumPresent = !!e && (typeof e.isValid === "function" ? !!e.isValid() : !!e.isValid); } catch { mediumPresent = false; }
      if (e) { mediumTypeId = e.typeId || mediumTypeId; try { sameDim = e.dimension?.id === bot.dimension.id; } catch {} dest = { ...e.location }; }
    }
    const inRange = dest ? dist(bot.location, dest) <= 2.6 : false;
    const pre = checkFillPreconditions({ item, inv: before0, mediumTypeId, mediumPresent, sameDim, inRange });
    if (!pre.ok) {
      r.lastFill = { act: "FILL", ok: false, reason: pre.reason, item, at: Date.now() };
      if (pre.reason === "no_container") { r.fillNoContainerStreak = (r.fillNoContainerStreak || 0) + 1; if (r.fillNoContainerStreak >= 3 && Date.now() - (r.fillNoContainerSaidAt || 0) > 60000) { r.fillNoContainerSaidAt = Date.now(); try { say(owner, bot, "バケツがありません。容器を用意してください", true); } catch {} } }
      return false;
    }
    r.fillNoContainerStreak = 0;
    const before = countInv(bot);
    if (!takeFromInv(bot, def.container, 1)) { r.lastFill = { act: "FILL", ok: false, reason: "no_container", item, at: Date.now() }; return false; }
    if (isBlock) {
      try { bot.dimension.getBlock(r.mTargetLoc).setType("minecraft:air"); }
      catch (err) { // 源泉を消せなければ容器を返して複製を作らない
        try { const bc = invOf(bot); let rest = 1; if (bc) rest = addTo(bc, def.container, 1); if (rest > 0) bot.dimension.spawnItem(new ItemStack(def.container, rest), bot.location); } catch {}
        r.lastFill = { act: "FILL", ok: false, reason: "medium_consume_failed", item, at: Date.now() }; noteFail(bot, "fill:medium_consume", err, { expDone: true }); return false;
      }
    }
    let dropped = 0;
    try { const bc = invOf(bot); let rest = 1; if (bc) rest = addTo(bc, item, 1); if (rest > 0) { bot.dimension.spawnItem(new ItemStack(item, rest), bot.location); dropped = rest; } } catch {}
    const after = countInv(bot);
    const ver = verifyFillPost({ item, before, after, dropped });
    if (!ver.ok) { r.lastFill = { act: "FILL", ok: false, reason: ver.reason, item, at: Date.now() }; noteFail(bot, "fill:verify", new Error(ver.reason), { expDone: true }); return false; }
    r.lastFill = { act: "FILL", ok: true, item, medium: mediumTypeId, at: Date.now() };
    commitLastAction(r, r.lastFill);
    return true;
  } catch (err) { try { noteFail(bot, "fill:exception", err, { expDone: true }); } catch {} return false; }
}
function tryGoapHandover(bot, owner, r, m, step, ho) {
  const leg = ho?.leg; if (!leg || !m || m.status !== "active" || !step || step.type !== "gather_block") return false;
  try { if (Array.isArray(m.order?.constraints?.forbiddenTargets) && m.order.constraints.forbiddenTargets.includes(leg.item)) { r.lastPlanHandover = { ok: false, reason: "forbidden", item: leg.item, at: Date.now() }; return false; } } catch {}
  if (leg.kind === "place") { // GOAP-STEPS-HANDOVER-02 (v0.5.303) 第2段: 設備の設置は ensureStation (既存の設置 executor) へ渡す
    const st = leg.item; const before = (() => { try { return countInv(bot)[st] || 0; } catch { return null; } })();
    let okP = false; try { okP = !!ensureStation(bot, r, { type: st === "minecraft:furnace" ? "smelt" : "craft", station: st === "minecraft:crafting_table" ? "table" : null }); } catch { okP = false; }
    const after = (() => { try { return countInv(bot)[st] || 0; } catch { return null; } })();
    const placed = okP && Number.isInteger(before) && Number.isInteger(after) && after < before;
    try { const rec = { act: "PLACE", ok: okP, reason: okP ? null : "place_failed", item: st, gained: 0, at: Date.now(), via: "goap_handover", placed }; r.lastPlace = rec; commitLastAction(r, rec); } catch {}
    r.lastPlanHandover = { ok: okP, reason: okP ? null : "place_failed", item: st, firstStep: ho.firstStep ?? null, at: Date.now() };
    if (!okP) return false;
    r.planHandoverUsedFor = { at: ho.at ?? null, sig: ho.sig ?? null };
    if (placed) { try { say(owner, bot, `${nameOfItem(st)}を置きました`, true); } catch {} }
    return true;
  }
  const execLeg = { type: leg.kind, item: leg.item, need: leg.need, needs: leg.needs, station: leg.station === "minecraft:crafting_table" ? "table" : null };
  if (leg.station && !ensureStation(bot, r, execLeg)) { r.lastPlanHandover = { ok: false, reason: "station_unavailable", item: leg.item, at: Date.now() }; return false; }
  const res = leg.kind === "craft" ? executeCraftLeg(invOf(bot), execLeg) : executeSmeltLeg(invOf(bot), execLeg);
  try { const norm = fromCraftResult(res); const rec = { act: leg.kind === "craft" ? "CRAFT" : "SMELT", ok: !!norm?.ok, reason: norm?.reason || null, item: res?.produced || leg.item || null, gained: res?.ok ? (execLeg.need || 0) : 0, at: Date.now(), via: "goap_handover" }; if (leg.kind === "craft") r.lastCraft = rec; else r.lastSmelt = rec; commitLastAction(r, rec); } catch {}
  r.lastPlanHandover = { ok: !!res?.ok, reason: res?.ok ? null : (res?.reason || "failed"), item: leg.item, firstStep: ho.firstStep ?? null, at: Date.now() };
  if (!res?.ok) return false;
  r.planHandoverUsedFor = { at: ho.at ?? null, sig: ho.sig ?? null };
  try { say(owner, bot, `${nameOfItem(res.produced || leg.item)}を作りました`, true); } catch {}
  return true;
}
function applyDirective(bot, owner, r, ctx, scan, d) {
  const m = r.mission;
  switch (d.action) {
    case "dig": { r.moveAct = "follow"; break; } // PLAIN-DIG-DOWN-01: 移動・掘削は直後の tickBranchMine が担う
    case "move": {
      let tgt = null; const t = d.target;
      if (t === "owner") tgt = behindOf(owner, 2);
      else if (t === "home") { const h = homeOf(bot); tgt = h ? { x: h.x + 0.5, y: h.y + 1, z: h.z + 0.5 } : behindOf(owner, 2); }
      else if (t && t.type === "search" && t.regionMode) { const c = t.center || bot.location; const nr = pickExploreRegion(bot, owner, r, c); tgt = nr ? { x: nr.x, y: bot.location.y, z: nr.z } : { ...bot.location }; r.exploreRegion = nr; } // v0.4.66: まだ調べていない区画の中心へ
      else if (t && t.type === "search") { if (t.wp) { tgt = { x: t.wp.x, y: bot.location.y, z: t.wp.z }; } else { const c = t.center || bot.location; const ang = ((r.mission?.obsCount || 0) % 8) * (Math.PI / 4); const rad = Math.min(t.radius || 8, 24); tgt = { x: c.x + Math.cos(ang) * rad, y: c.y, z: c.z + Math.sin(ang) * rad }; } } // v0.4.64: 巡回点 wp があればそこへ直行する (旧来の毎秒45°回転は円運動の原因だったため wp 無しの後方互換としてのみ残す)
      else if (t && typeof t === "object" && typeof t.x === "number") tgt = { x: t.x, y: t.y, z: t.z }; // v0.5.328 §A: 岸で待つ処理は狩りが実際に通る work の経路へ移した (ここは狩りでは通らない)
      else tgt = behindOf(owner, 2);
      if (t && t.type === "search") { try { const sx = surfaceExitTarget(bot, owner, r); if (sx) { tgt = sx; r.excavationMove = "surface_exit"; } } catch {} } r.target = ["return","return_for_deliver"].includes(d.reason) ? (typeof currentHuntReturnGoal === "function" && currentHuntReturnGoal(bot, owner, r.mission)) || tgt : tgt; r.moveAct = "follow"; // S304-014 (v0.5.306): 地下 (縦坑の底・洞窟) で地表の素材を探す時は、まず地上へ出る
      break;
    }
    case "work": {
      if (d.step === "side_collect" && r.sideTask) { execSideTask(bot, owner, r, ctx, scan); r.moveAct = "follow"; break; }
      if (r.mTargetKind === "fill_medium") { const e = r.mTargetEntity; const dest = e ? { ...e.location } : (r.mTargetType === "minecraft:lava" && r.mTargetFillStand ? { x: r.mTargetFillStand.x + 0.5, y: r.mTargetFillStand.y, z: r.mTargetFillStand.z + 0.5 } : { x: r.mTargetLoc.x + 0.5, y: r.mTargetLoc.y, z: r.mTargetLoc.z + 0.5 }); r.target = dest; try { r.lastFillApproach = { typeId: r.mTargetType, at: Date.now(), inRange: dist(bot.location, dest) <= 2.6 }; if (r.lastFillApproach.inRange) fillOnce(bot, owner, r); } catch {} } // R-C4-4 S3/S4/S5: 媒体へ接近し、範囲内なら充填tx (fillOnce) を撃つ。溶岩は安全な立ち位置を dest にする。zapEntity/startWork へは接続しない
      else if (r.mTargetKind === "entity" && r.mTargetEntity) { const e = r.mTargetEntity; r.target = (typeof huntWaterHold === "function") ? huntWaterHold(bot, owner, r, { ...e.location }) : { ...e.location }; if (dist(bot.location, e.location) < 3.2) zapEntity(bot, r, e); } // v0.5.328 §A: 水に入った獲物は岸で待つ (届く距離なら岸から叩く)
      else if (r.mTargetKind === "item" && r.mTargetEntity) { const e = r.mTargetEntity; r.target = { x: e.location.x, y: e.location.y, z: e.location.z }; if (dist(bot.location, e.location) < 1.9) pickupItemEntity(bot, owner, e, ctx); }
      else if (r.mTargetLoc && r.mTargetKind === "block" && shouldTunnel(bot, r, r.mTargetLoc)) tickTunnel(bot, owner, r, ctx, r.mTargetLoc); // v0.4.66: 地中の対象へ掘り進む
      else if (r.mTargetLoc) { if (r.tunnel) r.tunnel = null; r.d2Anchor = null; if (startWork(bot, r, { x: r.mTargetLoc.x, y: r.mTargetLoc.y, z: r.mTargetLoc.z, typeId: r.mTargetType })) tickWork(bot, owner, r, ctx); else r.target = { x: r.mTargetLoc.x + 0.5, y: r.mTargetLoc.y, z: r.mTargetLoc.z + 0.5 }; }
      else r.target = behindOf(owner, 2);
      r.moveAct = "follow";
      break;
    }
    case "withdraw": { // Phase2 WITHDRAW Step B: 範囲外は移動のみ (runWithdraw 0回)、範囲内だけ不足分を1回実行
      const t = d.target;
      if (!t || typeof t.x !== "number") { r.target = { ...bot.location }; break; }
      const center = { x: t.x + 0.5, y: t.y + 0.5, z: t.z + 0.5 };
if (t.dim && t.dim !== bot.dimension.id) { handleWithdrawResult(bot, r, m, t, { reason: "WRONG_DIMENSION" }); r.target = { ...bot.location }; break; } if (dist(bot.location, center) > WITHDRAW_RANGE) { const approach = containerStand(bot, r, t); const unloaded = !approach && containerUnloaded(bot, t); r.target = approach || center; /* v0.5.342: 立ち位置が見つからない時は従来どおり箱へ寄る (狭い所の箱を即失敗にしない) */ r.moveAct = "follow"; r.withdrawTargetKey = d.withdrawKey || null; break; }
      const res = runWithdraw(bot, r, { from: { x: t.x, y: t.y, z: t.z, dim: t.dim || bot.dimension.id }, item: t.item, count: Math.max(1, d.needRemaining || 1) });
      handleWithdrawResult(bot, r, m, t, res);
      r.target = { ...bot.location };
      break;
    }
    case "zap": { const e = scan?.nearestVisibleHostile; if (e) { r.target = { ...e.location }; if (dist(bot.location, e.location) < 3.2) zapEntity(bot, r, e); } r.moveAct = "zap"; break; } // 0-P S5: 指令 zap も見えている敵だけ
case "deliver": { const rp = returnPoint(bot, owner, m); const meeting = m.order.returnTo === "home" || typeof cooperativeStand !== "function" ? null : cooperativeStand(bot, owner, r, true); const alternate = typeof currentHuntReturnGoal === "function" && currentHuntReturnGoal(bot, owner, m); r.target = alternate || meeting || rp; if (r.mAtReturn && (alternate || !meeting || dist(bot.location, meeting) <= 1.4 || (typeof meetWaitOver === "function" && meetWaitOver(r)))) doDeliver(bot, owner, r, m); r.moveAct = "follow"; break; }
    case "say": handleMissionSay(bot, owner, r, d); r.target = { ...bot.location }; break;
    default: r.target = { ...bot.location }; break;
  }
}
// 固定中のミッション目標がまだ実在するか（ブロックは同種か／エンティティ・アイテムは有効か）
// TARGET-PREEMPT-NEAR-01 (v0.5.300): 固定目標が遠いとき、ずっと近い同種の対象が見えたら乗り換える (3秒間隔、半分未満かつ8以内のときだけ)。
function preemptNearTarget(bot, r, scan, step, ft) {
    try {
      if (ft && ft.found && ft.kind === "block" && ft.loc && step && step.type === "gather_block" && !r.work && !r.tunnel && Date.now() - (r.preemptAt || 0) > 3000) {
        r.preemptAt = Date.now();
        const dOld = dist(bot.location, { x: ft.loc.x + 0.5, y: ft.loc.y + 0.5, z: ft.loc.z + 0.5 });
        if (dOld > 4 && ft.detail?.via !== "vein") { // S304-015 (v0.5.309): 10 → 4 (近い候補への乗り換え範囲を広げる)
          const alt = findMissionTarget(bot, r, scan, step, false);
          if (alt && alt.found && alt.kind === "block" && alt.loc && !isBanned(alt.loc, alt.typeId, r.mBanKey, r.mBanUntil, Date.now())) {
            const dNew = dist(bot.location, { x: alt.loc.x + 0.5, y: alt.loc.y + 0.5, z: alt.loc.z + 0.5 });
            if (dNew <= 8 && dNew < dOld * 0.6) { noteFail(bot, "mission:target_preempt", new Error(`${ft.loc.x},${ft.loc.y},${ft.loc.z} d=${dOld.toFixed(1)} -> ${alt.loc.x},${alt.loc.y},${alt.loc.z} d=${dNew.toFixed(1)} via=${alt.detail?.via || "scan"}`)); ft = alt; r.mTargetLoc = null; r.mTargetKey = ""; }
          }
        }
      }
    } catch {}
  return ft;
}
const TREELESS_BIOME_RE = /desert|(?<!wooded_)badlands|mesa|ocean|beach|mushroom|stony_peaks|frozen_peaks|jagged_peaks|ice_spikes|snowy_plains|deep_dark|stony_shore/;
function biomeIdAt(dim, loc) { try { const bt = dim.getBiome(loc); return String(bt?.id || bt?.name || "").toLowerCase(); } catch { return null; } }
function tickBiomeEscape(bot, owner, r, m, step, ft) { if (r.searchResetPending && step) { r.searchResetPending = false; try { for (const k of ["searchStage", "searchWp", "wpObs", "unknownObs", "regionObs", "stallObs"]) if (k in step) step[k] = 0; step.searchCenter = null; } catch {} } // v0.5.327 §2: 区域を移ったら探索をそこから始め直す
  const isLog = step && (step.type === "gather_block" || step.type === "side_collect") && /(^|:)([a-z_]*_)?log$/.test(String(step.target || ""));
  if (!isLog || ft?.found || r.work || r.tunnel || !String(bot.dimension?.id || "").includes("overworld")) { if (r.biomeEscape && !isLog) r.biomeEscape = null; return false; }
  const dim = bot.dimension, pos = bot.location, now = Date.now(); if (r.biomeEscapeOffUntil && now < r.biomeEscapeOffUntil) return false; // S304-001 B (v0.5.305): 打ち切り後はしばらく通常探索に任せる (判定の揺れで再開しない)
  const here = biomeIdAt(dim, pos) || r.biomeId || "";
  const e = r.biomeEscape;
  if (!TREELESS_BIOME_RE.test(here)) {
    if (e && now - (e.start || now) >= 10000) { // S304-001 B (v0.5.305): 開始10秒以内の判定の揺れでは解除しない (解除→再開のたびに発話していた) // 抜けた: 通常探索をここから始め直す
      r.biomeEscape = null;
      try { for (const k of ["searchStage", "searchWp", "wpObs", "unknownObs", "regionObs", "stallObs"]) if (k in step) step[k] = 0; step.searchCenter = null; } catch {}
      noteFail(bot, "mission:biome_escape_done", new Error(here)); r.biomeEscapeOffUntil = Math.max(r.biomeEscapeOffUntil || 0, now + 60000); // A6 §2 (v0.5.320): 抜けた直後 1 分は再開しない (境界での出入りの繰り返し)
    }
    return false;
  }
  if (e && (e.given || now - e.start > 360000 || Math.hypot(pos.x - e.sx, pos.z - e.sz) > 640)) { e.given = true; r.biomeEscape = null; r.biomeEscapeOffUntil = now + 600000; return false; } if (e) { if (!e.prog) e.prog = { x: pos.x, z: pos.z, at: now, n: 0 }; else if (Math.hypot(pos.x - e.prog.x, pos.z - e.prog.z) >= 3) { e.prog.x = pos.x; e.prog.z = pos.z; e.prog.at = now; e.prog.n = 0; } else if (now - e.prog.at > 20000) { e.prog.n++; e.prog.at = now; if (e.prog.n >= 3) { r.biomeEscape = null; r.biomeEscapeOffUntil = now + 600000; noteFail(bot, "mission:biome_escape_stuck", new Error(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`)); try { say(owner, bot, "移動できないので、この近くを探し直します", true); } catch {} return false; } const a = Math.atan2(e.dir.z, e.dir.x) + Math.PI / 2 * (e.prog.n % 2 ? 1 : -1) * e.prog.n; e.dir = { x: Math.cos(a), z: Math.sin(a) }; e.planAt = now; } /* S304-001 B (v0.5.305): 退避中は advance() を通らず停滞出口が止まるため、20秒で3ブロック未満なら方角を変え、3回続いたら退避を打ち切って通常探索へ戻す */ } // 6分/640ブロック移動しても抜けなければ通常探索へ任せる
  if (!e || now - (e.planAt || 0) > 8000) {
    let best = null;
    for (const dd of [64, 128, 192]) {
      for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4, x = pos.x + Math.cos(a) * dd, z = pos.z + Math.sin(a) * dd;
        const id = biomeIdAt(dim, { x, y: pos.y, z }); if (!id || TREELESS_BIOME_RE.test(id)) continue;
        const pen = e?.dir ? (1 - (Math.cos(a) * e.dir.x + Math.sin(a) * e.dir.z)) * 20 : 0; // 進行方向を急に変えない
        if (!best || dd + pen < best.score) best = { score: dd + pen, dir: { x: Math.cos(a), z: Math.sin(a) }, id };
      }
      if (best) break;
    }
    const dir = best?.dir || e?.dir || (() => { const a = Math.random() * Math.PI * 2; return { x: Math.cos(a), z: Math.sin(a) }; })();
    if (!e && typeof biomeEscapeCapped === "function" && biomeEscapeCapped(bot, r, now)) return false; if (!e) { r.biomeEscape = { start: now, sx: pos.x, sz: pos.z, dir, planAt: now }; noteFail(bot, "mission:biome_escape", new Error(`${here} -> ${best?.id || "unknown"}`)); try { if (!r.biomeEscapeSayAt || now - r.biomeEscapeSayAt > 120000) { r.biomeEscapeSayAt = now; say(owner, bot, "ここは木が生えない土地です。木のある所まで移動します", true); } } catch {} }
    else { e.dir = dir; e.planAt = now; }
  }
  const d = r.biomeEscape.dir;
  r.target = { x: pos.x + d.x * 24, y: pos.y, z: pos.z + d.z * 24 }; r.moveAct = "follow";
  return true;
}
function missionTargetValid(bot, r) {
  if (!r.mTargetLoc) return false;
  try { if (scanBanned(r, r.mTargetLoc, r.mTargetType, Date.now())) return false; } catch {} // LOG-SCAN-BETA-01 (cyc2469): 固定目標も ban を照合し、workBan 中の固定空転を塞ぐ
  try { if (r.mTargetEntity && isEntityBanned(r.mBanKey, r.mBanUntil, Date.now(), r.mTargetEntity?.id)) return false; } catch {}
  if (r.mTargetKind === "fill_medium" && !r.mTargetEntity) { let b = null; try { b = bot.dimension.getBlock(r.mTargetLoc); } catch {} return !!b && b.typeId === r.mTargetType; } // R-C4-4 S3: block媒体はセル再読で固定を解く。entity媒体は下の汎用entity検査へ落とす
  if (r.mTargetKind === "block") { let b = null; try { b = bot.dimension.getBlock(r.mTargetLoc); } catch {} return !!b && b.typeId === r.mTargetType; }
  if (r.mTargetEntity) { try { const valid = typeof r.mTargetEntity.isValid === "function" ? !!r.mTargetEntity.isValid() : !!r.mTargetEntity.isValid; if (!valid) return false; if (r.mTargetKind === "entity") { const e = r.mTargetEntity; let losOk = false; try { losOk = canObserveEntity(scanObsProvider(bot), scanObsEye(bot), { x: e.location.x, y: e.location.y + 1.0, z: e.location.z }, {}); } catch { losOk = true; } if (!losOk) return false; } if (r.mTargetKind === "item") { // PICKUP-ITEMVALID-01 (cyc2365 A04): アイテム実体の typeId は常時 "minecraft:item" で依頼IDと一致しないため、種別照合はスタックの typeId で行う (従来は常時 false で固定が死に毎tick再走査＋見切り不発だった)
      let stackType = null; try { stackType = r.mTargetEntity.getComponent("minecraft:item")?.itemStack?.typeId || null; } catch {}
      if (r.mTargetType && stackType && stackType !== r.mTargetType) return false; return true; }
    if (r.mTargetType && r.mTargetType !== "hostile" && r.mTargetType.includes(":") && r.mTargetEntity.typeId && r.mTargetEntity.typeId !== r.mTargetType) return false; return true; } catch { return false; } } // HUNT-SUBST-01 (cyc2364): 固定対象も block 分岐と同型に種別照合する (汎用指定はスキップ)
  return true;
}
// 0-C2 読み手 (cycle1337): 条件付き注文の発火側。保留は行き止まりにせず、条件成立で1回だけ開始する。
// 発火前に保留を消すことで二重発火を防ぎ、期限切れは取り下げて出口を保証する。評価は condition_math の三状態で、fire の時だけ動く。
function tickPendingCondition(bot, owner, r, ctx) {
  try {
    const pend = r.pendingConditionOrder; if (!pend) return false;
    const now = Date.now();
    // PENDING-LATCH-TTL-01: 繁忙中に成立がラッチ済みなら、期限の起点を成立時刻 metAt へ切り替える (metAt は first-wins で再打刻されないため延長は成立から6時間の1回限りで有界。未成立の保留は従来どおり受理から6時間で取り下げる)
    if (conditionExpired((typeof pend.metAt === "number" && Number.isFinite(pend.metAt) && pend.metAt > 0) ? pend.metAt : pend.at, now)) { clearPendingCondition(bot, r); try { say(owner, bot, "条件の指示は、時間が経ったので取り下げました", true); } catch {} return false; }
    // PENDING-FIRE-BUSY-NOLATCH-01 (cyc2410): 繁忙ガードで評価ごと捨てず、繁忙中も3秒スロットル配下で評価だけは行う。
    // 成立したら metAt をラッチして永続化し (first-wins・通知はラッチ時に1回だけ)、開始は繁忙が解けてから行う。
    if (now - (r.pendingConditionCheckAt || 0) < 3000) return false;
    r.pendingConditionCheckAt = now;
    const o = pend.order; const cond = o?.constraints?.condition;
    if (!cond) { clearPendingCondition(bot, r); return false; }
    const verdict = evalCondition(cond, { isRaining: typeof ctx?.env?.isRaining === "boolean" ? ctx.env.isRaining : undefined, isNight: typeof ctx?.env?.isNight === "boolean" ? ctx.env.isNight : undefined, isDawn: typeof ctx?.env?.isDawn === "boolean" ? ctx.env.isDawn : undefined, ownerHunger: typeof ctx?.owner?.hunger === "number" ? ctx.owner.hunger : undefined }); // PENDING-ENV-UNKNOWN-RAINEND-01: window 側 (:3981) と同型に三状態を保持し、未観測を false へ潰さない
    const busy = !!((r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) || r.longtask || r.buildPlan); // PENDING-FIRE-SUSPENDED-CLOBBER-01
    if (busy && !(o?.interruptWork && o.kind === "return_home" && verdict === "fire" && interruptWorkForReturn(bot, owner, r))) { // S304-011 (v0.5.305): 帰還条件つき作業は、条件成立で作業を畳んで帰る
      if (verdict === "fire") {
        const latched = latchMetAt(pend.metAt, now);
        if (latched && latched !== pend.metAt) { pend.metAt = latched; setPendingCondition(bot, r, pend); try { say(owner, bot, "条件は来ましたが、仕事中でした。終わり次第始めます", true); } catch {} }
      }
      return false;
    }
    if (!pendingFireShouldStart(verdict, pend.metAt, conditionRole(cond))) return false;
    clearPendingCondition(bot, r);
    // R-C2-4 (cyc2380): window (継続条件) の注文は、開始時に条件の写しを constraints.window へ移す。
    // condition は従来どおり null に潰し再保留ループを防ぐ。start 形では window を付けない。
    const isWindow = conditionRole(cond) === "window";
    const fireOrder = { ...o, constraints: { ...(o.constraints || {}), condition: null, ...(isWindow ? { window: { raw: cond.raw || "", kind: cond.kind } } : {}) } };
    try { say(owner, bot, o.kind === "return_home" ? "条件が来ました。拠点へ戻ります" : `条件が来ました。${o.target?.name || "その対象"}の指示を始めます`, true); } catch {} try { noteFail(bot, "condition:fire", new Error(`${cond.kind} ${o.kind}`)); } catch {} // S304-012 (v0.5.309): 発火を記録 (ベンチの台帳キー)
    startOrderFromParser(owner, bot, r, fireOrder);
    return true;
  } catch { return false; }
}
// R-C2-4 (cyc2380): window (継続条件) の終了監視。tickPendingCondition の冒頭ガード (mission 稼働中は
// return) の内側には置かず、tick ループから独立に呼ばれる。対象は mission.order.constraints.window。
// 終了判定は evalWindowEnd (純粋核) へ委譲し、"ended" の連続2回観測で初めて止める (境界のちらつき対策)。
// unknown は streak を増やしも戻しもしない。停止は cancelMission (silent) を再利用し、条件終了の専用文を1回言う。
// WINDOW-END-LONGTASK-SCOPE-01 (cyc2426): 対象を長期タスク相へ拡張する。mission の window が無ければ
// r.longtask.window を読み、ended 連続2回で既存の長期タスク中断形 (子 mission を畳み r.longtask を null +
// saveLongTask) へつなぐ。専用文はどちらの相でも1回だけ。
// WINDOW-END-BUILDPLAN-SCOPE-01 (cyc2429): 対象を建築相へ拡張する。mission / longtask の window が無ければ
// r.buildPlan.window を読み、ended 連続2回で既存の建築畳み形 (材料集め子 mission を畳み buildPlan と
// 建築時計一式を掃除) へつなぐ。保持先は buildPlan を単一の正とし、材料集め子 mission へは写さない
// (読み手が buildPlan を見るため gather 相でも届く)。
function tickConditionWindow(bot, owner, r, ctx) {
  try {
    // WINDOW-END-LONGTASK-SCOPE-01 (cyc2426) + WINDOW-END-BUILDPLAN-SCOPE-01 (cyc2429)
    const missionWin = (r.mission?.status === "active" || r.mission?.status === "suspended") ? r.mission?.order?.constraints?.window : null; // WINDOW-END-SUSPENDED-SCOPE-01 (cyc2436): 保留中も window 終了監視の対象にする (畳み先は cancelMission 流用)
    const ltWin = !missionWin && r.longtask ? r.longtask.window : null;
    const bpWin = !missionWin && !ltWin && r.buildPlan ? r.buildPlan.window : null;
    const win = missionWin || ltWin || bpWin;
    if (!win) { r.windowEndStreak = 0; r.windowEndKey = null; r.windowEndAt = 0; r.windowEndFirstAt = 0; return false; }
    const winKey = `${win.raw || ""}\n${win.kind || ""}`; // WINDOW-STREAK-CARRYOVER-01 (cyc2442): streak は window の同一性 (raw+kind) と組で保持し、別 window への差し替えでは持ち越さない (同一 window のチェーン継承は不変)
    if (r.windowEndKey !== winKey) { r.windowEndKey = winKey; r.windowEndStreak = 0; r.windowEndAt = 0; r.windowEndFirstAt = 0; }
    const now = Date.now();
    if (now - (r.windowCheckAt || 0) < 3000) return false;
    r.windowCheckAt = now;
    const verdict = evalWindowEnd(win, { isRaining: typeof ctx?.env?.isRaining === "boolean" ? ctx.env.isRaining : undefined, isNight: typeof ctx?.env?.isNight === "boolean" ? ctx.env.isNight : undefined, isDawn: typeof ctx?.env?.isDawn === "boolean" ? ctx.env.isDawn : undefined, ownerHunger: typeof ctx?.owner?.hunger === "number" ? ctx.owner.hunger : undefined });
    if (verdict === "active") { r.windowEndStreak = 0; r.windowEndAt = 0; r.windowEndFirstAt = 0; return false; }
    if (verdict !== "ended") { // unknown: 止めない・進めない
      // WINDOW-STREAK-SPARSE-01 (形A', cyc2523): TTL 失効は unknown の評価が実際に起きたときにだけ判定する (WINDOW-STREAK-NOTTL-01 の意図は unknown 区間の保持上限として維持する)。直接の ended→ended 間隔には TTL を適用しない (疎な評価間隔でも連続2回で発火する)
      // WINDOW-STREAK-FLAKY-STARVE-01 (cyc2614): TTL は前回観測からの空白として判定する (unknown 評価のたびに windowEndAt を現在時刻へ滑らせる)。保持の絶対上限は初回 ended の打刻 windowEndFirstAt (統括裁定で300秒を採用) で担保し、上限超えの unknown 評価で失効させる
      if ((r.windowEndStreak || 0) > 0 && typeof r.windowEndAt === "number" && Number.isFinite(r.windowEndAt) && r.windowEndAt > 0 && now - r.windowEndAt > 30000) { r.windowEndStreak = 0; r.windowEndAt = 0; r.windowEndFirstAt = 0; }
      else if ((r.windowEndStreak || 0) > 0 && typeof r.windowEndFirstAt === "number" && Number.isFinite(r.windowEndFirstAt) && r.windowEndFirstAt > 0 && now - r.windowEndFirstAt > 300000) { r.windowEndStreak = 0; r.windowEndAt = 0; r.windowEndFirstAt = 0; }
      else if ((r.windowEndStreak || 0) > 0 && typeof r.windowEndAt === "number" && Number.isFinite(r.windowEndAt) && r.windowEndAt > 0) { r.windowEndAt = now; }
      return false;
    }
    if (!((r.windowEndStreak || 0) > 0) || !(typeof r.windowEndAt === "number" && Number.isFinite(r.windowEndAt) && r.windowEndAt > 0) || !(typeof r.windowEndFirstAt === "number" && Number.isFinite(r.windowEndFirstAt) && r.windowEndFirstAt > 0)) { r.windowEndStreak = 0; r.windowEndAt = now; r.windowEndFirstAt = now; } // WINDOW-STREAK-NOTTL-01: 打刻が無い/壊れている初回 ended は数え直して打刻する (WINDOW-STREAK-FLAKY-STARVE-01: 初回打刻 windowEndFirstAt も同時に打つ)
    r.windowEndStreak = (r.windowEndStreak || 0) + 1;
    if (r.windowEndStreak < 2) return false;
    const raw = win.raw || "その間";
    r.windowEndStreak = 0; r.windowEndKey = null; r.windowCheckAt = 0; r.windowEndAt = 0; r.windowEndFirstAt = 0;
    if (missionWin) cancelMission(bot, owner, r, true);
    else if (bpWin) {
      // WINDOW-END-BUILDPLAN-SCOPE-01 (cyc2429): 建築相の畳み。材料集め相の子 mission も一緒に畳む。
      if (r.mission) { r.mission = null; clearPlanRecords(r); persistMission(bot, r, true); }
      r.buildPlan = null; r.buildStallKey = null; r.buildStallSince = 0; r.buildStallBest = null; r.buildDangerSince = null; r.buildDangerNoted = false; r.buildDimSince = null; r.buildDimNoted = false; r.buildProgressAt = null; r.buildProgressIdx = null; r.buildProgressPlaced = null; r.buildUnknownSince = null; r.buildUnknownNoted = false;
      clearPendingTool(bot, r); clearPendingGearSet(bot, r); r.tunnel = null; r.d2Anchor = null; // WINDOW-END-BUILDPLAN-CHAINRESIDUE-01 (cyc2436): ltWin/cancelMission と同型に後続チェーンと tunnel も畳む
      try { if (typeof clearBuildGateHold === "function" && r.buildGateHold) clearBuildGateHold(r.buildGateHold); if (typeof clearBuildGateSkipStreak === "function" && r.buildGateSkipStreak) clearBuildGateSkipStreak(r.buildGateSkipStreak); } catch {}
    }
    else {
      if (r.mission) { r.mission = null; clearPlanRecords(r); persistMission(bot, r, true); }
      r.ltLegActive = false; r.mineLeg = null; r.spiral = null; r.longtask = null; clearPendingTool(bot, r); clearPendingGearSet(bot, r); saveLongTask(bot, r); // WINDOW-END-LONGTASK-CHAIN-RESIDUE-01 (cyc2430): cancelMission と同型に後続チェーンも畳む
    }
    try { say(owner, bot, `${raw}は終わりました。指示はここまでにします。集めた分はそのままです`, true); } catch {}
    return true;
  } catch { return false; }
}
function tickMission(bot, owner, ctx, scan) {
  const r = rt(bot); const m = r.mission;
  if (!m || m.status !== "active") return false; if (m.order?.legsOnly && typeof longTaskPickReady === "function" && !longTaskPickReady(bot, r, r.longtask?.legs?.[r.longtask.legIdx])) return true;
  /* forbids G6-a (cycle1058): 開始後に記録された禁止も実行中 mission の寄り道・引き出しゲートへ届ける (G6-b の longtask 和集合パターンの横展開)。
     和集合は単調増加のみ。G3 の解除が入ったら置換へ見直すこと */
  try { if (m.order) { const kind579 = m.order?.kind || "gather"; if (!Array.isArray(m.baseForbiddenTargets)) m.baseForbiddenTargets = deriveBaseForbiddenIds(m.order?.constraints?.forbiddenTargets, r.sessionForbids, kind579); const fbNow = recomputeForbiddenIds(m.baseForbiddenTargets, r.sessionForbids, kind579); m.order.constraints = { ...(m.order.constraints || {}), forbiddenTargets: fbNow }; } } catch {} // v0.5.79: 置換式の再計算 (旧コメントの「解除が入ったら置換へ見直す」を実施。base は注文由来のみ、セッション分は現行値で出し入れ)
  // FORBID-SUSPENDED-SCOPE-01 + ALLOWONLY-SUSPENDED-SCOPE-01 (cyc2446): 受理時の即時反映は active 限定で、保留中に受理した禁止・限定は再開担い手 (tickSuspendedResume) も入口ゲート (startMission) も経由せず主目標へ届かなかった。是正: caps 再 clamp と同層のここで、再計算済み禁止リストと現行 allowOnly で主目標を毎 tick 再検査する (再開・DP復元・実行中追加の全経路を拾う)。ltLegActive (長期タスクの手段 leg) は即時反映分岐と同形に免除する。
  try {
    if (!r.ltLegActive && m.order?.target) {
      const tgtId = typeof m.order.target === "string" ? m.order.target : (m.order.target?.item || m.order.target?.block || m.order.target?.entity || null);
      const fbList = Array.isArray(m.order?.constraints?.forbiddenTargets) ? m.order.constraints.forbiddenTargets : [];
      if (tgtId && fbList.some((id) => normForbiddenId(id) === normForbiddenId(tgtId))) { cancelMission(bot, owner, r, true); say(owner, bot, `今の指示も止めました。${nameOfItem(tgtId)}が対象でした`, true); return true; }
      if (r.allowOnly && !isAllowedByAllowOnly(r.allowOnly, m.order.target, m.order?.kind)) { cancelMission(bot, owner, r, true); say(owner, bot, "今の指示も止めました。許可された対象ではありませんでした", true); return true; }
      if (r.allowOnly) { const pruned = pruneDisallowedSideSteps(m, r.allowOnly); if (pruned > 0) persistMission(bot, r, true); }
    }
  } catch {}
  // 所持品が読めない時は「0個」と誤認して進めない（unknown を 0 と混同しない）
  if (ctx.x && ctx.x.invOk === false) {
    // cycle0033 F3: count consecutive unreadable on mission (persisted); suspend over limit; throttled noteFail
    const iuPrev = (typeof m.invUnreadObs === "number" && Number.isFinite(m.invUnreadObs) && m.invUnreadObs > 0) ? Math.floor(m.invUnreadObs) : 0;
    m.invUnreadObs = iuPrev + 1;
    if ((m.invUnreadObs - 1) % 120 === 0 && Date.now() - (r.invUnreadNoteAt || 0) >= 60000) { r.invUnreadNoteAt = Date.now(); noteFail(bot, "mission:inv_unreadable", new Error("inventory unavailable")); }
    if (m.invUnreadObs > 600) {
      m.status = "suspended"; m.suspendReason = "inv_unreadable"; m.suspendCount = (m.suspendCount || 0) + 1; m.suspendWaitSince = Date.now();
      noteFail(bot, "mission:inv_unreadable_suspended", new Error("inventory unavailable over limit"));
      persistMission(bot, r, true);
      return true;
    }
    return true;
  }
  if (m.invUnreadObs) m.invUnreadObs = 0; // readable tick resets the consecutive counter
  // 寄り道の機会走査（side ステップがある間だけ）
  r.sideTask = null;
  // TAKEBAN 早期解除は本体ループの常時経路へ移設済み (TAKEBAN-RELEASE-MISSIONGATED-01, cyc2406)。ここには置かない (単一の正)。
  const sideSteps = m.steps.filter((s) => s.type === "side_collect" && s.status !== "done");
  if (sideSteps.length) {
    const sideOrders = sideSteps.map((s) => ({ item: s.target, amount: s.need, have: s.have || 0, target: s.target, label: nameOfItem(s.target) }));
    r.sideState.now = Date.now();
    try { pruneCooldowns(r.sideState, Date.now()); } catch {}
    try { r.sideTask = scanOpportunities(ctx, sideOrders, r.sideState); } catch {}
    // SIDE-COOLDOWN-CHASE (cycle1134): scan が幾何ゲートで外れても、接近中の候補実体が存続する間は保持する
    try {
      if (!r.sideTask && r.sideChase?.activeKey && r.sideHeldTask) {
        const held = r.sideHeldTask;
        const opp = (ctx?.x?.opportunities || []).find((o) => held.targetId ? o.id === held.targetId : (o.typeId === held.itemType && held.pos && Math.abs((o.pos?.x ?? 1e9) - held.pos.x) < 1 && Math.abs((o.pos?.z ?? 1e9) - held.pos.z) < 1));
        if (opp) { r.sideTask = { ...held, pos: { x: opp.pos.x, y: opp.pos.y, z: opp.pos.z } }; r.sideHeldTask = r.sideTask; }
      }
      if (r.sideTask) r.sideHeldTask = r.sideTask;
    } catch {}
  }
  const step = m.steps[m.currentStep];
  // 0-C2 読み手 (cycle1337): 実行中に記録された上限もステップへ届ける (need を上限へ寄せれば advance が通常経路で完了させる)
  // CAPS-MIDMISSION-GATHER-01 (cyc2424): 従来は狩猟ステップ専用＋verb "hunt" 固定で、採取の途中追加上限が発動0回だった。是正: verb をステップ種別へ対応させ、寄り道 (side_collect) の未完了ステップにも同じ再 clamp を回す。縮小のみで拡大はしない。
  try { const capsNow = mergeCaps(m.order?.constraints?.caps, r.caps); if (capsNow.length) { const reclamp = (st) => { if (!st || st.status === "done") return; const verb = st.type === "hunt_entity" ? "hunt" : (st.type === "gather_block" || st.type === "side_collect") ? "gather" : null; if (!verb) return; const cpNow = capForTarget(capsNow, st.target, verb); if (cpNow !== null && st.need > cpNow) st.need = cpNow; }; reclamp(step); for (const ss of m.steps) if (ss && ss.type === "side_collect") reclamp(ss); } } catch {}
  let ft = { found: false };
  if (step && (step.type === "gather_block" || step.type === "hunt_entity" || step.type === "side_collect")) {
    // 進捗が増えたら見切りタイマーをリセット。45秒進捗なしの対象は60秒避けて探し直す（到達不能な1個に固着しない）
    const curHave = step.have || 0;
    // Phase2 INSPECT Step 3b R4 (v0.4.13): 前tickの対象状態が unknown/pending なら、その経過分 (上限10秒) は測れていなかった時間として見切り時計へ算入しない
    const prevTS = r.mTargetState;
    if (r.mTargetSince && prevTS && (prevTS.state === "unknown" || prevTS.state === "pending") && prevTS.typeId === (step.target ?? null) && typeof prevTS.at === "number") { r.mTargetSince += Math.max(0, Math.min(Date.now() - prevTS.at, 10000)); }
    if (curHave !== r.mLastHave) { r.mLastHave = curHave; r.mTargetSince = Date.now(); }
    else if (r.mTargetLoc && r.mTargetSince && Date.now() - r.mTargetSince > 45000 && !(r.tunnel && r.tunnel.key === r.mTargetKey && Date.now() - r.tunnel.lastStepAt < 15000)) { /* v0.4.66: 掘り進めている間は見切らない */ r.mBanKey = (((r.mTargetKind === "entity") || (r.mTargetKind === "item") || (r.mTargetKind === "fill_medium" && r.mTargetEntity)) && r.mTargetEntity?.id) ? (entityBanKey(r.mTargetEntity.id) || banKeyFor(r.mTargetLoc, r.mTargetType) || r.mTargetKey) : (banKeyFor(r.mTargetLoc, r.mTargetType) || r.mTargetKey); r.mBanUntil = Date.now() + 60000; r.mTargetLoc = null; r.mTargetKey = ""; r.mTargetSince = Date.now(); } // queue0-A bug2 (cycle1728): trunk-unit ban (was found-cell key, looped on same trunk) // HUNT-BAN-CELL-01 (cyc2385): 実体対象は ID 単位で ban (セルキーでは移動で即すり抜けた)
    // 目標の固定: 一度狙った対象は、消える/壊れるまで変えない（毎tickの最寄り再選択による上下動・迷走を断つ）
    try { if (typeof stallNoProgressCheck === "function") stallNoProgressCheck(bot, r, curHave, step); } catch {} try { if (typeof targetLockCheck === "function") targetLockCheck(bot, r, curHave); } catch {} /* A5 S316-001 (v0.5.320): 対象ロックの見切り */ if (r.mTargetLoc && missionTargetValid(bot, r)) ft = { found: true, kind: r.mTargetKind, loc: r.mTargetLoc, typeId: r.mTargetType, entity: r.mTargetEntity, fillItem: r.mTargetFillItem || undefined, mediumKind: r.mTargetMediumKind || undefined, stand: r.mTargetFillStand || undefined, detail: { via: r.mTargetVia } };
    else {
      ft = findMissionTarget(bot, r, scan, step, ctx.x?.obs ? ctx.x.obs.scan !== "ok" : ctx.x?.scanOk === false);
      if (ft.found && ft.loc && (isBanned(ft.loc, ft.typeId, r.mBanKey, r.mBanUntil, Date.now()) || isEntityBanned(r.mBanKey, r.mBanUntil, Date.now(), ft.entity?.id))) { // queue0-A bug2 (cycle1728) // HUNT-BAN-CELL-01 (cyc2385): 実体は ID で照合
        // v0.4.66: 一番近いものを避けている時は、調査結果から次に近いものを選ぶ (隣の鉱石を見落とさない)
        let alt = null; try { if (ft.kind === "block" && ft.typeId) alt = lookupSurvey(bot, [ft.typeId], r.mBanKey, (loc, id) => !!(r.workBan && isWorkBanned(r.workBan, loc, id, Date.now()))); } catch {}
        ft = alt ? { found: true, kind: "block", loc: alt.loc, typeId: alt.typeId, detail: { state: "present", via: "survey" } } : { found: false };
      }
    }
  }
  try { if (ft && ft.found && r.mTargetLoc && ft.loc === r.mTargetLoc) ft = preemptNearTarget(bot, r, scan, step, ft); } catch {} // TARGET-PREEMPT-NEAR-01: 固定目標のときだけ (固定区間の外で適用する)
  try { const cg = typeof caveGate === "function" ? caveGate(bot, owner, r, step, ft) : null; if (cg && /^cave_/.test(cg.detail?.via || "")) { r.mFound = false; r.caveReturnMove = cg.detail.via === "cave_return"; if (r.caveReturnMove) return true; return; } if (cg) ft = cg; else if (typeof mineFoundGate === "function") ft = mineFoundGate(bot, owner, r, step, ft); } catch {} r.mFound = !!ft.found; // MINE-FOUND-GATE-01 (v0.5.310): 洞窟の近くで見えている石・鉱石へ近づけず止まる時は、その場で掘り下げる
  try { r.mTargetState = { state: ft.found ? "present" : (ft.detail?.state || "absent"), typeId: step?.target || null, at: Date.now() }; } catch {} // Phase2 INSPECT Step 3a (v0.4.11): 対象状態の記録のみ (分岐は変えない、読み手移行は Step 3b)
  // Phase3 GOAP-lite 影評価 (v0.4.12→v0.4.14): gather ステップについて代替調達＋CRAFT/PLACE 計画を 5 秒間引きで計算し r.lastPlan へ記録するだけ (実行・分岐は変えない、Phase 4 の読み手用)。state は goap_state が三状態で構築する (99 番兵は廃止: near は存在=1、chest は中身実測の合算のみ)
  try {
    if (step && step.type === "gather_block" && step.target && Date.now() - (r.lastPlanAt || 0) > 5000) {
      let containers = []; try { const wm = wmemOf(bot); if (wm?.knownContainers) containers = wm.knownContainers(bot.dimension.id); } catch {}
      let srcState = ft.found ? "present" : ((ft.detail?.state === "unknown" || ft.detail?.state === "pending") ? "unknown" : "absent");
      // GOAP-2C-STATE-01 case C stage 1 (cyc2631): only when ft is unknown, merge an established 2c source return into the build input and consume it at apply time (ft wins; builder unchanged). chest/station excluded
      try {
        if (srcState === "unknown" && r.inspectReturn && r.inspect2c && r.lastPlanInspect) {
          const bkBuild = bindKeyOf({ missionId: m?.id ?? "m", stepIndex: m?.currentStep ?? 0, stepType: step.type, stepTarget: step.target, planOk: !!r.lastPlanInspect.planOk });
          const srcKey = `source:${step.target}`;
          const ent = r.inspectReturn.byKey?.[srcKey];
          if (bkBuild && ent && !ent.consumed && ent.resultState === "present" && isTwoCCandidate(r.inspect2c, bkBuild, srcKey)) {
            const usedSrc = takeReturnFor(r.inspectReturn, srcKey, Date.now());
            if (usedSrc) { srcState = "present"; r.lastInspectReturnUsed = usedSrc; }
          }
        }
      } catch {}
      // NQ-01 P1 (v0.4.18): 同スコープの実測距離を影評価へ追加するだけ (新規走査なし、分岐不変)。
      // ft.kind==="item" はドロップ、"block" は採取源。"entity"/未発見は両方 null (UNKNOWN)
      let sourceDist = null, dropDist = null;
      if (ft.found && ft.loc) { const d = dist(bot.location, ft.loc); if (ft.kind === "item") dropDist = d; else if (ft.kind === "block") sourceDist = d; }
      const ev = buildEvaluationFromCtx(ctx, { target: step.target, need: Math.max(1, step.need || 1), have: step.have || 0, recipes: buildRecipes(WOOD_SPECIES[0]), containers, sourceStatus: srcState, now: Date.now(), sourceDist, dropDist });
      const requestAt = Date.now();
      const material = {
        requestAt,
        evState: ev.state, evGoal: ev.goal, evActions: ev.actions,
        evMeta: ev.meta ? { unknownReasons: ev.meta.unknownReasons, factStatus: ev.meta.factStatus, stationStatus: ev.meta.stationStatus, chest: ev.meta.chest } : null,
        step: { type: step.type, target: step.target, need: Math.max(1, step.need || 1), have: step.have || 0 },
        mission: { id: m?.id ?? null, currentStep: m?.currentStep ?? 0, detour: !!m?.detour, blocked: m?.blocked ?? null },
        ft: { found: !!ft.found, kind: ft.kind ?? null, detailState: ft.detail?.state ?? null },
        containers,
        safety: { invKnown: ctx.x?.obs ? ctx.x.obs.inv === "ok" : ctx.x?.invOk !== false, invFull: !!ctx.inv?.full, selfHpPct: ctx.self?.hpPct ?? null, targetKnown: ft.found ? true : ((ft.detail?.state || "absent") === "absent"), foundTarget: !!ft.found },
        selfPos: { x: bot.location.x, y: bot.location.y, z: bot.location.z }, dim: bot.dimension.id,
      };
      const finishShadow = (res) => {
        const ev = { state: material.evState, goal: material.evGoal, actions: material.evActions, meta: material.evMeta };
        const psteps = res?.ok ? (res.actions || res.steps || []).map((a) => a.id || a) : [];
        r.lastPlan = { ok: !!res?.ok, reason: res?.ok ? null : (res?.reason || null), steps: psteps, cost: res?.ok ? (res.cost ?? null) : null, at: material.requestAt, candKey: null, pk: psteps.some((s) => typeof s === "string" && (s.startsWith("CRAFT:") || s.startsWith("PLACE:") || s.startsWith("SMELT:"))) ? "craft" : "gather", unk: Array.isArray(ev.meta?.unknownReasons) ? ev.meta.unknownReasons.length : 0 };
        // Phase3 NQ-02 (v0.4.17): Goal述語の正式表現で現在目標を記録のみ (分岐・実行は変えない)。ev.state は flat GOAP state で、inv fact の有無が三状態を担う
        try { const gg = makeInvGoal(material.step.target, Math.max(1, material.step.need || 1), { source: "mission" }); r.lastGoal = gg ? { goal: gg, key: goalKey(gg), state: evalGoal(gg, ev.state), at: r.lastPlan.at } : null; } catch { r.lastGoal = null; }
        let goalSat = false; try { goalSat = goalSatisfiedGate(r.lastGoal); if (goalSat) r.lastGoalRead = { action: "skip_shadow_work", key: r.lastGoal.key, at: r.lastPlan.at }; } catch { goalSat = false; } // U4b (EVALGOAL-READER-01): only a fresh same-tick TRUE is read; FALSE/UNKNOWN keep legacy behaviour
        // Phase3 S1b前提工事 P1/P2 (v0.4.17→v0.4.19 残欠是正): 第一手の pre と計画時 factStatus/state を追加保持のみ (既存7フィールド不変、読み手は Phase4)。v0.4.19: 対を局所で完成させてから公開し、第一手が無い計画では a1:null を明示、snap へ対同一性の at を付ける (cycle1156/a05)
        try { const pair = buildP3Material(res, ev); r.lastPlan.a1 = pair.a1; r.lastPlan.snap = pair.snap ? { factStatus: pair.snap.factStatus, state: pair.snap.state, at: r.lastPlan.at, chest: pair.snap.chest ?? null, stationStatus: pair.snap.stationStatus ?? null, unknownFacts: Array.isArray(pair.snap.unknownFacts) ? pair.snap.unknownFacts : [] } : null; } catch { try { r.lastPlan.a1 = null; r.lastPlan.snap = null; } catch {} }
        // Phase3 P3本体化 (v0.4.24): 旧ゲート (S1a) の記録は廃止し、第一手ゲートの正は P3 のみとした。r.lastPlanGate フィールド自体は互換のため clearPlanRecords の null 代入でのみ保持する (書込み停止)
        // Phase3 S1b P3 (v0.4.19): applicable 三状態再確認ゲートを二重記録のみで併走させる (第一手の実 pre と snap だけを見る。既存ゲート・分岐・実行は不変、読み手化と旧経路削除は次サイクル以降)
        try { const g3 = evaluateFirstStepP3(r.lastPlan); const g3v = g3?.verdict || "unknown", g3r = g3?.reason || null; r.lastPlanGateP3 = { verdict: g3v, reason: g3r, firstStep: g3?.firstStep ?? null, at: r.lastPlan.at, checks: Array.isArray(g3?.checks) ? g3.checks : null, ...(g3v === "allow" ? { scope: g3r === "already_satisfied" ? "no_first_step" : "first_step_pre_at_plan_time" } : {}) }; } catch { r.lastPlanGateP3 = null; }
        // Phase3 S1b P4 (v0.4.20): Goal同一性の材料 goalKey を lastPlan へ追加保持し (r.lastGoal.key と同一 try 由来の値を対で入れる)、同一性再検証を記録のみで接続 (分岐・実行は不変、読み手化は G5/G7 と別段)。検証は計画生成直後の自己整合として行い、失敗時は null で stale 誤読を防ぐ
        try { r.lastPlan.goalKey = r.lastGoal?.key ?? null; const p4Now = Date.now(); const rv = revalidateP4(r.lastPlan, r.lastGoal?.key ?? null, p4Now); const rvv = rv?.verdict || "unknown", rvr = rv?.reason || null; r.lastPlanRevalP4 = { verdict: rvv, reason: rvr, firstStep: rv?.firstStep ?? null, at: p4Now, checks: rv?.checks ?? null, ...(rvv === "allow" ? { scope: "plan_identity_at_adoption" } : {}) }; } catch { r.lastPlanRevalP4 = null; }
        // Phase3 S1b P5 (v0.4.21): 合成レコードを記録のみで追加 (複写のみ・再計算なし。現行の P4 記録は生成直後の自己整合であり、採用時点の再検証の実働証拠ではない)
        try { r.lastPlanGateUnified = buildUnifiedRecord(r.lastPlanGateP3, r.lastPlanRevalP4, r.lastPlan.at); } catch { r.lastPlanGateUnified = null; }
        // Phase3 S1b P4拡張 (v0.4.22): sig/needRemain を追加保持し全項目再検証を記録のみで接続 (生成直後の自己整合。candKey は B2 (v0.4.27) で計画時点の containers snapshot から独立に導出し保持する (採用側の再選定との照合が証拠であり、値の複写はしない)。読み手化は解禁後)
        try { const nr = needRemainOf(Math.max(1, material.step.need || 1), material.step.have || 0); r.lastPlan.needRemain = nr; const firstId = Array.isArray(r.lastPlan.steps) && r.lastPlan.steps.length ? r.lastPlan.steps[0] : null; const sig = computePlanSig({ missionId: material.mission.id ?? "m", stepIndex: material.mission.currentStep ?? 0, stepType: material.step.type, target: material.step.target, need: Math.max(1, material.step.need || 1), goalKey: r.lastPlan.goalKey, firstStep: firstId }); r.lastPlan.sig = sig; let planCandKey = null; try { const pcand = selectWithdrawCandidate({ stepType: material.step.type, detour: material.mission.detour, blockedStatus: material.mission.blocked, need: material.material.step.need, have: material.material.step.have, now: r.lastPlan.at, cooldownUntil: r.withdrawCooldownUntil || 0, item: material.step.target, logBlockIds: LOG_BLOCK_IDS, containers: material.containers, selfPos: material.selfPos, dim: material.dim, blockedKeys: (r.withdrawBlocked instanceof Set || Array.isArray(r.withdrawBlocked)) ? r.withdrawBlocked : [], stepIndex: material.mission.currentStep }); planCandKey = candKeyForFirstStep({ firstStep: firstId, stepTarget: material.step.target, stepIndex: material.mission.currentStep, cand: pcand }); } catch { planCandKey = null; } r.lastPlan.candKey = planCandKey; const fNow = Date.now(); const fv = revalidateFull(r.lastPlan, r.lastGoal?.key ?? null, fNow, { sig, needRemain: nr, candKey: planCandKey, stepTarget: material.step.target, safety: { missionActive: true, stepType: material.step.type, detour: !!material.mission.detour, mineLeg: !!r.mineLeg, invKnown: material.safety.invKnown, invFull: material.safety.invFull, selfHpPct: material.safety.selfHpPct, targetKnown: material.safety.targetKnown, foundTarget: material.safety.foundTarget } }); const fvv = fv?.verdict || "unknown"; r.lastPlanRevalFull = { verdict: fvv, reason: fv?.reason || null, firstStep: fv?.firstStep ?? null, at: fNow, checks: fv?.checks ?? null, ...(fvv === "allow" ? { scope: "plan_identity_full_at_plan_time" } : {}) }; } catch { r.lastPlanRevalFull = null; }
        // Phase4 cb_trace plan配線 (v0.4.57): 影評価が揃った時点で計画要約を記録のみ (分岐・実行は不変、読み手は表示専用)。
        // 器側 dedup は末尾1件との比較のみで result/fail の挟み込みに弱いため、接続側にも seen キー (g|p|r) を持ち、記録成功時のみ前進させる (cycle2153-a02)
        try { const pev = mapPlanEvent(r.lastPlan, r.lastGoal); if (pev) { const pk = `${pev.g || ""}|${pev.p || ""}|${pev.r || ""}|${pev.fr?.m || ""}`; if (r.tracePlanSeen !== pk && r.trace?.record(pev)) r.tracePlanSeen = pk; } } catch {} // Phase4 trace R2 (cycle0855): seen キーへ plan 失敗理由を含める
        // Phase4 P4-B 段1 影 v2: empiricalSuccess/blendSuccessP でブレンド値を記録し二重計画の差分だけを残す。記録のみ (shadow)。
        try {
          if (r.failAgg) {
            const FB_W = 10, FB_MIN_N = 5; // 仮値 (段2裁定で確定)
            const FB_MAP = [
              { pfx: "GATHER:", keys: ["BREAK"] },
              { pfx: "WITHDRAW:", keys: ["WITHDRAW"] },
              { pfx: "PICKUP:", keys: ["TAKE/execArrive", "TAKE/pickupItemEntity"] },
              { pfx: "CRAFT:", keys: ["CRAFT"] },
              { pfx: "SMELT:", keys: ["SMELT"] },
              { pfx: "PLACE:", keys: ["PLACE/station"] },
            ];
            const sumEmp = (keys) => { let n = 0, ok = 0, fails = 0; for (const k of keys) { const e = empiricalSuccess(r.failAgg, k); n += e.n; ok += e.ok; fails += e.fails; } return { n, ok, fails }; };
            const per = {}; let mapped = 0;
            for (const a of (material.evActions || [])) {
              const id = typeof a?.id === "string" ? a.id : ""; const prior = a?.cost?.successP;
              if (typeof prior !== "number" || !id) continue;
              const kind = id.split(":")[0] + ":";
              if (per[kind]) continue;
              const row = FB_MAP.find((x) => id.startsWith(x.pfx));
              if (!row) { per[kind] = { prior, blended: prior, mapped: false }; continue; }
              mapped++;
              const emp = sumEmp(row.keys);
              const blended = emp.n >= FB_MIN_N ? blendSuccessP(prior, emp, FB_W) : prior;
              per[kind] = { prior, blended, n: emp.n, ok: emp.ok, fails: emp.fails, mapped: true };
            }
            let fork = { skipped: "no_blend_change" }; if (goalSat) fork = { skipped: "goal_satisfied" };
            if (!goalSat && Object.values(per).some((x) => x.mapped && x.blended !== x.prior)) {
              const acts2 = (material.evActions || []).map((a) => {
                const kind = typeof a?.id === "string" ? a.id.split(":")[0] + ":" : "";
                const x = per[kind];
                return (x && x.mapped && typeof a?.cost?.successP === "number") ? { ...a, cost: { ...a.cost, successP: x.blended } } : a;
              });
              const res2 = goapPlan(material.evState, material.evGoal, acts2);
              const s1 = res?.ok ? (res.steps || []) : [];
              const s2 = res2?.ok ? (res2.steps || []) : [];
              fork = { stepsSame: JSON.stringify(s1) === JSON.stringify(s2), firstSame: (s1[0] ?? null) === (s2[0] ?? null), costDelta: (res?.ok && res2?.ok && typeof res.cost === "number" && typeof res2.cost === "number") ? res2.cost - res.cost : null };
            }
            r.lastFailBlend = { at: Date.now(), per, mapped, fork, shadow: true };
            const c = r.failBlendAgg ?? (r.failBlendAgg = { updates: 0, forkDiff: 0, per: {} });
            c.updates++; if (fork && fork.stepsSame === false) c.forkDiff++;
            for (const [kind, x] of Object.entries(per)) { const e = c.per[kind] ?? (c.per[kind] = { inPlan: 0, blended: 0, firstDiff: 0 }); e.inPlan++; if (x.mapped && x.n >= FB_MIN_N && x.blended !== x.prior) e.blended++; if (fork && fork.firstSame === false) e.firstDiff++; }
          }
        } catch { try { r.lastFailBlend = { at: Date.now(), shadow: true, error: true }; } catch {} }
        // Phase6 UNKNOWN→INSPECT段1 (cycle1850, a05設計): UNKNOWN が計画を塞ぐ内訳を候補形で影記録 (分岐・実行・ゲートには使わない。読み手は 6-ML 層1 の source 限定・記録のみ接続のみ)
        let fsForDerive = ev?.meta?.factStatus ?? null; // Phase6 段2本体 (cyc2603): 2c成立キーのみ復帰を実消費する
        try {
          if (r.inspectReturn && r.inspect2c && r.lastPlanInspect?.needs) {
            const bk = bindKeyOf({ missionId: material.mission.id ?? "m", stepIndex: material.mission.currentStep ?? 0, stepType: material.step.type, stepTarget: material.step.target, planOk: !!r.lastPlanInspect.planOk });
            const prev = [...(r.lastPlanInspect.needs || [])].sort((a, b) => (a?.scope === "source" ? 0 : 1) - (b?.scope === "source" ? 0 : 1));
            for (const pn of prev) {
              const k = keyOf2cNeed(pn); if (!k || !bk || !isTwoCCandidate(r.inspect2c, bk, k)) continue;
              if (pn.scope === "source") continue; // GOAP-2C-DERIVE-SOURCE-BREAK-STARVE-01 (cyc2644): source is applied/consumed at build time, so never consume it in derive; but skipping it must not starve later scopes, so continue to the next need instead of breaking. The one-per-evaluation stop still applies after the first successful non-source application (the break below).
              const used = takeReturnFor(r.inspectReturn, k, r.lastPlan?.at ?? null);
              if (!used) continue;
              r.lastInspectReturnUsed = used;
              const replaced = applyReturnToFactStatus(fsForDerive, pn.fact, used);
              if (replaced) fsForDerive = replaced;
              break;
            }
          }
        } catch {}
        try { r.lastPlanInspect = goalSat ? { needed: false, needs: [], skipped: [], planOk: !!res?.ok, at: r.lastPlan.at, goalSatisfied: true } : { ...deriveInspectNeeds({ planOk: !!res?.ok, planReason: res?.ok ? null : (res?.reason || null), factStatus: fsForDerive, stationStatus: ev?.meta?.stationStatus ?? null, firstPre: r.lastPlan?.a1?.pre ?? null, chestObserved: (ev?.meta?.chest && Number.isFinite(ev.meta.chest.observed)) ? ev.meta.chest.observed : null, target: material.step.target }), planOk: !!res?.ok, at: r.lastPlan.at }; } catch { r.lastPlanInspect = null; } // U4b: satisfied rounds skip need derivation and record a compatible shape
        let inspectSupDec = null; try { if (!r.inspectSuppress) r.inspectSuppress = createInspectSuppress(); inspectSupDec = decideInspectSuppress(r.inspectSuppress, r.lastPlanInspect); r.lastInspectSuppress = inspectSupDec; } catch {} // INSPECT-SUPPRESS-FEEDER-GATE-01 (cyc2628): 判定を feeder より先に確定し発火ゲートへ使う
        // 6-ML INSPECT 層1 (cycle1940): 影記録の直後に source スコープ (via === "inspect_block_near") の need 先頭1件だけ inspectBlockNear へ渡し、EXP 記録を開始する。戻り値は分岐・実行・ゲートに使わない (記録のみ)。chest/station スコープは対象外
        try { const needs = (r.lastPlanInspect?.needs || []).filter((n) => n && typeof n.item === "string" && n.item); const supKeysGate = new Set((inspectSupDec?.suppressed || []).map((s) => s?.key).filter((x) => typeof x === "string")); const need1 = needs.find((n) => n.via === "inspect_block_near" && !supKeysGate.has(keyOfInspectNeed(n))); if (need1) { const out1 = inspectBlockNear(bot, r, need1.item); try { if (!r.inspectReturn) r.inspectReturn = createInspectReturn(); noteInspectResult(r.inspectReturn, { key: keyOfInspectNeed(need1), resultState: out1?.state ?? "unknown", source: out1?.source ?? null, confidence: out1?.confidence ?? 0, at: Date.now(), planAt: r.lastPlan?.at ?? null }); } catch {} } const need2 = needs.find((n) => n.via !== "inspect_block_near" && handForNeed(n) && !supKeysGate.has(keyOfInspectNeed(n))); if (need2) { const out2 = runInspectHand(bot, r, need2, supKeysGate.has(keyOfInspectNeed(need2))); try { if (!r.inspectReturn) r.inspectReturn = createInspectReturn(); noteInspectResult(r.inspectReturn, { key: keyOfInspectNeed(need2), resultState: out2?.state ?? "unknown", source: "hand", confidence: out2?.state === "present" ? 1 : 0, at: Date.now(), planAt: r.lastPlan?.at ?? null }); } catch {} } } catch {}
        // Phase6 INSPECT S0-1 (cycle0153): 記録専用カウンタ。別 try で1点だけ接続し、戻り値は分岐・計画・ゲートへ渡さない。clearPlanRecords には登録しない (mission 終了で集計が消えないため)
        try { if (!r.inspectAgg) r.inspectAgg = createInspectAgg(); recordInspectEval(r.inspectAgg, r.lastPlanInspect); } catch {}
                try { if (!r.inspect2c) r.inspect2c = createInspect2c(); const bk2 = bindKeyOf({ missionId: material.mission.id ?? "m", stepIndex: material.mission.currentStep ?? 0, stepType: material.step.type, stepTarget: material.step.target, planOk: !!r.lastPlanInspect?.planOk }); if (bk2 && r.lastPlanInspect) { const supKeys = (r.lastInspectSuppress?.suppressed || []).map((s) => s?.key).filter((x) => typeof x === "string"); const presKeys = []; try { if (r.inspectReturn?.byKey) for (const pn of (r.lastPlanInspect.needs || [])) { const k = keyOf2cNeed(pn); if (k && r.inspectReturn.byKey[k] && !r.inspectReturn.byKey[k].consumed) presKeys.push(k); } } catch {} const c2 = noteTwoCEval(r.inspect2c, { bindKey: bk2, keys: (r.lastPlanInspect.needs || []).map((n) => keyOf2cNeed(n)).filter(Boolean), suppressedKeys: supKeys, presentKeys: presKeys, at: r.lastPlanInspect.at ?? Date.now() }); if (c2?.candidates?.length) r.lastInspectCandidate = { keys: c2.candidates.map((c) => c.key), bindKey: bk2, at: Date.now() }; } } catch {} // Phase6 段2本体 (cyc2603): 2c観測
      };
      const runner = r.planRunner;
      let issuedAsync = false;
      if (runner && !r.planSyncFallbackOnce) {
        if (runner.pendingGen() !== 0) {
          // 30秒 pending 保険 (S2-3, cyc2574): 再読込で runJob が消えても pendingGen が残ると影評価が永久停止するため、配線側で畳む。30秒は間引き5秒の6倍の仮値で S2-5 実機観測で見直す
          if (r.planPendingSince && Date.now() - r.planPendingSince > 30000) { try { runner.cancelCurrent("superseded"); } catch {} r.planPendingSince = 0; }
        }
        if (runner.pendingGen() === 0) {
          r.lastPlanAt = requestAt; r.planPendingSince = requestAt;
          try {
            runner.request({ state: material.evState, goal: material.evGoal, actions: material.evActions, onDone: (result) => { r.planPendingSince = 0; try { finishShadow(result); } catch {} }, onTimeout: () => { r.planPendingSince = 0; r.planSyncFallbackOnce = true; }, onError: () => { r.planPendingSince = 0; } });
            issuedAsync = true;
          } catch { r.planPendingSince = 0; }
        } else {
          r.lastPlanAt = requestAt; // pending 中の回は記録なしで終わる (間引きだけ前進)
        }
      }
      if (!issuedAsync && !(runner && runner.pendingGen() !== 0)) {
        if (r.planSyncFallbackOnce) r.planSyncFallbackOnce = false;
        r.lastPlanAt = requestAt;
        finishShadow(goapPlan(material.evState, material.evGoal, material.evActions));
      }
    }
  } catch {}
  if (ft.found) { try { if (r.lookSweepState) noteSweepFound(r.lookSweepState, Date.now()); } catch {} const key = ft.loc ? `${ft.loc.x},${ft.loc.y},${ft.loc.z}` : ""; if (key !== r.mTargetKey) { r.mTargetKey = key; r.mTargetSince = Date.now(); } r.mTargetLoc = ft.loc; r.mTargetType = ft.typeId; r.mTargetEntity = ft.entity || null; r.mTargetKind = ft.kind; r.mTargetVia = ft.detail?.via; if (ft.kind === "fill_medium") { if (ft.fillItem) r.mTargetFillItem = ft.fillItem; if (ft.mediumKind) r.mTargetMediumKind = ft.mediumKind; r.mTargetFillStand = ft.stand || null; } else { r.mTargetFillItem = null; r.mTargetMediumKind = null; r.mTargetFillStand = null; } }
  // Phase2 INSPECT Step 3c-2 (v0.4.34, U4): 位置スナップショットと距離・帰還判定を1つの try で確定させる。位置が読めなければ posKnown=false とし、捏造値ではなく既存定義 (nearestDist 不明=-1 / atReturn=false) で obs を作って advance へ届ける
  let rp = null, nearestDist = -1, posSnap = null, dimSnap = null, posKnown = true, gotoHoriz = -1, gotoDy = -1;
  try {
    posSnap = { x: bot.location.x, y: bot.location.y, z: bot.location.z };
    dimSnap = bot.dimension.id;
    rp = returnPoint(bot, owner, m);
    if (step?.type === "goto_area" && step.target && typeof step.target === "object") { nearestDist = dist(posSnap, step.target); gotoHoriz = Math.hypot(posSnap.x - step.target.x, posSnap.z - step.target.z); gotoDy = Math.abs(posSnap.y - step.target.y); }
    if (step?.type === "return" || step?.type === "deliver") nearestDist = dist(posSnap, rp);
    r.mAtReturn = dist(posSnap, rp) <= 3.2; // 到着信号は return/goto と共用の 3.2 を維持 (v0.4.79 で狭小化と deliverInRange 分離供給の双方を試行したが digdown E2E シナリオB が回帰したため不採用。帯域 2.6<d<=3.2 は applyDirective が毎tick target を張り続けて接近し、出口は mission deliver の trackStall が担保する)
  } catch { posKnown = false; nearestDist = -1; gotoHoriz = -1; gotoDy = -1; r.mAtReturn = false; posSnap = null; dimSnap = null; }
  // 原木の進捗 (0-D3 是正): 総称指定では全樹種を合算するが、樹種指定ではその樹種だけを数える (別樹種の所持・拾得で進捗しない)
  let invCounts = ctx.x?.items || {};
  if (step && (step.type === "gather_block" || step.type === "side_collect") && step.target) {
    const st = String(step.target).split(":").pop();
    if (st === "log" || st.endsWith("_log")) {
      invCounts = { ...invCounts, [step.target]: countLogsForTarget(invCounts, step.target, LOG_BLOCK_IDS) };
    } else if (st === "cobblestone" && r.mission?.order?.legsOnly) { invCounts = { ...invCounts, [step.target]: countOfGroup(invCounts, "group:cobble") }; } // A10 (v0.5.320): 長期タスクの丸石 leg は完了判定 (group:cobble) と同じ数え方で進捗を測る (深層岩の丸石も数える)
  }
  // v0.4.66: 指示の実行中は、いる区画 (4×4 チャンク) を調査する。見つからなければ未調査の区画へ探しに行く
  let regionSearch = false, searchExhausted = false;
  try {
    if (surveyAvailable()) {
      const rg = regionOf(bot.location.x, bot.location.z);
      const cur = requestSurvey(bot.dimension.id, rg.rx, rg.rz, 2);
      for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) requestSurvey(bot.dimension.id, rg.rx + ox, rg.rz + oz, 1); // 隣の区画も、読み込まれている分だけ
      // 区画の中心に 20 秒いても調査が終わらない (チャンクが読み込まれない等) なら、調べ終えた扱いにして先へ進む
      const ex = r.exploreRegion;
      if (cur && ex && ex.rx === rg.rx && ex.rz === rg.rz && Math.hypot(bot.location.x - ex.x, bot.location.z - ex.z) < 12) {
        if (!r.exploreArrivedAt) { r.exploreArrivedAt = Date.now(); try { if (!r.lookSweepState) { r.lookSweepState = createLookSweepState(); r.lookSweepState.lastFoundAt = r.mTargetSince || Date.now(); } let by; try { by = bot.getRotation?.()?.y; } catch {} startLookSweep(r.lookSweepState, Date.now(), by); } catch {} } // FOV第2単位 (cyc2492): 空洞・新区画到達時は見回しを直接開始 (ACTIVE §3)
        else if (Date.now() - r.exploreArrivedAt > 20000 && cur.doneMask !== 0xffff && lookCoverageComplete(cur.lookMask || 0)) { markSurveyDone(cur); noteFail(bot, "survey:region_incomplete", new Error(`${rg.rx},${rg.rz}`)); } // 0-O1 (cyc2510): 強制完了も実観測の被覆が揃った場合だけ (観測していないのに完了にしない)。被覆未完なら到着時に開始した見回しの完了を待つ
      } else r.exploreArrivedAt = 0;
      if (step && (step.type === "gather_block" || step.type === "side_collect") && !ft.found) {
        regionSearch = true;
        if (r.mineLeg) {
          // 地中素材の leg: 区画探索は開始区画のみ。全49区画が尽きるまで searchExhausted にならず、
          // tickBranchMine のゲート (!regionMode) が開かないため、開始区画の調査完了をもって
          // 「探し尽くした」とし、absent 確定 → 潜行へ進む (Step 3b の規則はゲート側で従来どおり効く)。
          const sc = step.searchCenter || bot.location;
          const sr = regionOf(sc.x, sc.z);
          searchExhausted = surveyDone(surveys.get(surveyKeyOf(bot.dimension.id, sr.rx, sr.rz))) || (typeof mineSurfaceTimedOut === "function" && mineSurfaceTimedOut(bot, r, step)); // S304-001/69 (v0.5.305): 開始区画の調査完了は見回し被覆が揃うまで立たず、区画探索で歩き回ると永遠に潜行へ移らなかった。地表探索に時間上限を設ける
        } else {
          searchExhausted = !nextExploreRegion(bot.dimension.id, step.searchCenter || bot.location, bot.location, r.exploreSkip);
        } if (!searchExhausted) searchExhausted = searchStuck(bot, r, step); // S304-001 (v0.5.305): 区画探索の停滞監視 (所持が増えず起点16ブロック圏から出られないまま150秒→探し尽くした扱いで既存出口へ。観測数上限1900/20000はベンチ1本に届かない)
      }
    }
  } catch {}
  // PLAIN-DIG-DOWN-01 (v0.5.300): 長期タスク外の採掘指示にも潜行 leg を用意する (鉱石・石だけ。mineLegForLeg が判定)。畳まれたらこのミッション中は作り直さない
  let canDigDown = false, digEager = false;
  try {
    if (step && step.type === "gather_block" && !r.longtask) {
      if (!r.mineLeg && r.plainDigFoldedFor !== m.id) { const pl = { item: step.target, via: null, depth: mineDepthFor(step.target), dim: null }; const ml = mineLegForLeg(pl, bot); if (ml) { r.mineLeg = { ...ml, plain: true }; r.plainDigMission = m.id; r.mineDir = null; r.resteerGuard = null; } }
      else if (r.mineLeg?.plain && r.plainDigMission === m.id) {}
      if (r.mineLeg?.plain && r.plainDigMission === m.id) { canDigDown = true; digEager = Number.isFinite(r.mineLeg.depth) && bot.location.y > r.mineLeg.depth + 10; }
      else if (!r.mineLeg && r.plainDigMission === m.id) r.plainDigFoldedFor = m.id; // 潜行が畳まれた (塞がれ・道具不足等) → 以後は従来の探索→保留
    }
  } catch {}
  const wCand = buildWithdrawCandidate(bot, r, m, step); if (r.oreBranchOnly && r.mineLeg && !ft.found) searchExhausted = true;
  const obs = {
    canDigDown, digEager, mineLegReady: !!(r.mineLeg && searchExhausted && !r.mineLeg.plain), // DIG-NO-SUSPEND-01 (v0.5.308): 長期タスクの潜行 leg は探し尽くしたら保留でなく dig 指示へ
    regionSearch, searchExhausted,
    invCounts, kills: m.huntLoot?.kills ?? r.missionKills ?? 0, huntRecovered: typeof huntRecovered === "function" ? huntRecovered(m, step, invCounts) : null, nearestDist, gotoHoriz, gotoDy,
    dangerDist: ctx.danger.safetyNearestDist, pos: posSnap, dim: dimSnap,
    foundTarget: !!ft.found, foundSide: r.sideTask ? r.sideTask.itemType : null, sideContinuation: r.sideContinuation === true,
    selfHpPct: ctx.self.hpPct, invFull: ctx.inv.full, atReturn: r.mAtReturn, delivered: !!r.deliveredFlag, posKnown, // Step 3c-2: 位置が測れていない間は true にならない
    invKnown: ctx.x?.obs ? ctx.x.obs.inv === "ok" : ctx.x?.invOk !== false, dangerKnown: ctx.x?.obs ? ctx.x.obs.scan === "ok" : ctx.x?.scanOk !== false,
    withdrawCandidate: wCand, withdrawInRange: wCand ? dist(bot.location, { x: wCand.x + 0.5, y: wCand.y + 0.5, z: wCand.z + 0.5 }) <= WITHDRAW_RANGE : false,
    withdrawDist: (wCand && posKnown) ? dist(bot.location, { x: wCand.x + 0.5, y: wCand.y + 0.5, z: wCand.z + 0.5 }) : null,
    withdrawBlocked: r.withdrawBlocked instanceof Set ? [...r.withdrawBlocked] : [],
    targetState: ft.found ? "present" : (ft.detail?.state || "absent"), targetKnown: ft.found ? true : ((ft.detail?.state || "absent") === "absent"), // Step 3b: unknown/pending は targetKnown=false
  };
  r.deliveredFlag = false;
  // Phase3 S1b 採用tick記録 (v0.4.22, cycle1301 A18): advance 直前に現在 step から Goal キーを再生成して同一性を記録のみで再検証する (分岐・実行は不変、GOAP_ADOPT_S1B は不変)
  try { if (r.lastPlan && step && step.type === "gather_block" && step.target) { const ak = goalKey(makeInvGoal(step.target, Math.max(1, step.need || 1), { source: "mission" })); const aNow = Date.now(); const av = revalidateP4(r.lastPlan, ak, aNow); const avv = av?.verdict || "unknown"; r.lastPlanRevalAdopt = { verdict: avv, reason: av?.reason || null, firstStep: av?.firstStep ?? null, at: aNow, checks: av?.checks ?? null, ...(avv === "allow" ? { scope: "plan_identity_at_adoption_tick" } : {}) }; } } catch { r.lastPlanRevalAdopt = null; }
  // Phase3 S1b candKey採用側供給 (v0.4.23, cycle1315-a01 Phase A): 採用tickで Full 版再検証を記録のみで併走させる。candKey は実行系候補 wCand から withdrawKeyOf で作る現在側だけを供給し、計画側 (r.lastPlan.candKey) は読み取り専用 (自己充足=恒真式化を禁止)。計画側 candKey は B2 (v0.4.27) で結線済みであり、両側とも供給済み (計画側は読み取り専用・自己複写禁止)。分岐・実行は不変
  try { if (r.lastPlan && step && step.type === "gather_block" && step.target) { const ak = goalKey(makeInvGoal(step.target, Math.max(1, step.need || 1), { source: "mission" })); const aNow = Date.now(); const firstStep = Array.isArray(r.lastPlan.steps) && r.lastPlan.steps.length ? r.lastPlan.steps[0] : null; let aCandKey = null; try { aCandKey = candKeyForFirstStep({ firstStep, stepTarget: step.target, stepIndex: m?.currentStep, cand: wCand }); } catch { aCandKey = null; } /* B1 (v0.4.26): 射影は純粋関数へ (検証部込みで同値) */ const aSig = computePlanSig({ missionId: m?.id ?? "m", stepIndex: m?.currentStep ?? 0, stepType: step.type, target: step.target, need: Math.max(1, step.need || 1), goalKey: ak, firstStep }); const aNr = needRemainOf(Math.max(1, step.need || 1), step.have || 0); const aSafety = { missionActive: !!m && m.status === "active", stepType: step.type, detour: !!m?.detour, mineLeg: !!r.mineLeg, invKnown: ctx.x?.obs ? ctx.x.obs.inv === "ok" : ctx.x?.invOk !== false, invFull: !!ctx.inv?.full, selfHpPct: ctx.self?.hpPct ?? null, targetKnown: ft.found ? true : ((ft.detail?.state || "absent") === "absent"), foundTarget: !!ft.found, withdrawBlocked: obs.withdrawBlocked, cooldownUntil: r.withdrawCooldownUntil || 0 }; const fv = revalidateFull(r.lastPlan, ak, aNow, { sig: aSig, needRemain: aNr, candKey: aCandKey, stepTarget: step.target, safety: aSafety }); const fvv = fv?.verdict || "unknown"; r.lastPlanRevalFullAdopt = { verdict: fvv, reason: fv?.reason || null, firstStep: fv?.firstStep ?? null, at: aNow, checks: fv?.checks ?? null, ...(fvv === "allow" ? { scope: "plan_identity_full_at_adoption_tick" } : {}) }; } } catch { r.lastPlanRevalFullAdopt = null; }
  // Phase3 S1b SYN-1 (v0.4.45): 採用tick合成を記録のみで接続 (材料は当tickで揃う P3 (計画時点) と Full採用版のみ。計画時点の Full は自己整合のため合成相手にしない。分岐・実行は不変、読み手は解禁後の別版)
  try { if (r.lastPlan && step && step.type === "gather_block" && step.target) { r.lastPlanGateUnifiedAdopt = buildAdoptUnifiedRecord(r.lastPlanGateP3, r.lastPlanRevalFullAdopt, r.lastPlan.at); } } catch { r.lastPlanGateUnifiedAdopt = null; }
  // Phase3 READ-1 (v0.4.54): G-2 連続2回 allow の観測数え。入力は採用tick合成のみ、キーは (planAt, sig)。
  // not_allow/合成なし/キー欠落/非gather/例外では連続性を断つ (fail-closed)。観測時点では消費しない。
  let adoptCalls = 0, adoptPlanAt = null, adoptSig = null, adoptConj = null;
  try {
    if (GOAP_ADOPT_S1B) {
      const adoptRec = r.lastPlanGateUnifiedAdopt;
      adoptPlanAt = (typeof adoptRec?.at === "number" && Number.isFinite(adoptRec.at)) ? adoptRec.at : null;
      adoptSig = (typeof r.lastPlan?.sig === "string" && r.lastPlan.sig) ? r.lastPlan.sig : null;
      adoptConj = (adoptRec && typeof adoptRec.conjunction === "string") ? adoptRec.conjunction : null;
      if (step && step.type === "gather_block" && step.target && adoptPlanAt !== null && adoptSig !== null && adoptConj === "allow") {
        const prev = r.planAdoptSeen;
        adoptCalls = (prev && prev.at === adoptPlanAt && prev.sig === adoptSig && typeof prev.calls === "number") ? prev.calls + 1 : 1;
        r.planAdoptSeen = { at: adoptPlanAt, sig: adoptSig, calls: adoptCalls };
      } else {
        r.planAdoptSeen = (adoptPlanAt !== null && adoptSig !== null) ? { at: adoptPlanAt, sig: adoptSig, calls: 0 } : null;
        adoptCalls = 0;
      }
      const shieldUsed = !!(r.planAdoptShieldUsedFor && r.planAdoptShieldUsedFor.at === adoptPlanAt && r.planAdoptShieldUsedFor.sig === adoptSig);
      obs.planAdoptAllow = (adoptCalls >= 2 && !shieldUsed) ? true : false;
      // GOAP-STEPS-HANDOVER-01 第1段: shield と同じ採用材料から CRAFT/plain SMELT 第一手の受け渡し可否を別消費記録で判定する
      try { const hd = decideHandover({ plan: r.lastPlan, conjunction: adoptConj, adoptCalls, usedFor: r.planHandoverUsedFor ?? null, now: Date.now() }); obs.goapHandover = hd.allow ? { leg: hd.leg, firstStep: hd.firstStep, at: adoptPlanAt, sig: adoptSig } : null; r.lastPlanHandoverGate = { allow: !!hd.allow, reason: hd.allow ? null : hd.reason, firstStep: Array.isArray(r.lastPlan?.steps) ? (r.lastPlan.steps[0] ?? null) : null, at: Date.now() }; } catch { try { obs.goapHandover = null; } catch {} }
    }
  } catch { adoptCalls = 0; try { obs.planAdoptAllow = false; } catch {} try { r.planAdoptSeen = null; } catch {} }
  // GOAP-STEPS-HANDOVER-01 第1段: 検証済み計画の第一手を既存 executor で1回だけ実行する
  if (obs.goapHandover) { try { if (tryGoapHandover(bot, owner, r, m, step, obs.goapHandover)) return true; } catch {} }
  let d = null;
  // BIOME-ESCAPE-01 (v0.5.300): 原木を探しているのに木の生えないバイオーム (砂漠・荒野・海・山頂など) にいて見つからないときは、
  // 輪の探索で粘らず、近くの「木が生えうるバイオーム」の方角へまっすぐ移動する。バイオームが変わったら通常探索をその場から始め直す。
  try { if (tickBiomeEscape(bot, owner, r, m, step, ft)) { persistMission(bot, r); return true; } } catch {}
  if (typeof tickHuntPickup === "function" && tickHuntPickup(bot, owner, r, m, step, obs, scan, ctx)) return true; try { d = advance(m, obs); } catch {}
  // Phase3 READ-1 (v0.4.54): G-1 第1層 採用会計 (転記のみ・再分類なし) + 消費記録。applyDirective より前に確定させる
  try {
    if (GOAP_ADOPT_S1B) {
      r.lastPlanAdoptEffect = { conjunction: adoptConj, hasRecord: !!r.lastPlanGateUnifiedAdopt, action: d?.action ?? null, reason: d?.reason ?? null, planShield: d?.planShield === true, planAt: adoptPlanAt, sig: adoptSig, calls: adoptCalls, discounted: adoptCalls >= 2, at: Date.now() };
      if (d?.planShield === true && adoptPlanAt !== null && typeof adoptSig === "string" && adoptSig) r.planAdoptShieldUsedFor = { at: adoptPlanAt, sig: adoptSig };
    }
  } catch {}
  // Phase4 cb_trace replan配線 (v0.4.60): suspend 遷移のみを記録専用で転記する (分岐・実行は不変)。
  // 接続点は advance 直後のここ1点のみ。tickMission の入口が active 限定のため、この位置で suspended: を
  // 見たことは「この tick の advance で新たに suspend した」ことと等価であり、追加ガードなしに1回だけ記録できる。
  try { if (typeof d?.reason === "string" && d.reason.startsWith("suspended:")) { const rev = mapReplanEvent(m, d); if (rev) r.trace?.record(rev); } } catch {}
  persistMission(bot, r);
  if (!d) return false; if (typeof redirectMiningSearch === "function") redirectMiningSearch(bot, r, step, ft, d);
  const keepMining = typeof prepareUndergroundMining === "function" && prepareUndergroundMining(bot, r, step, ft, d); if (!keepMining) applyDirective(bot, owner, r, ctx, scan, d);
  // 鉱石 leg で周囲に見つからなければ、自分で潜って掘り進む（ブランチマイニング）
  if (keepMining || (d.action === "dig" || d.action === "move" && d.target?.type === "search") && step && step.type === "gather_block" && !ft.found && ((ft.detail?.state || "absent") === "absent" || ((ft.detail?.state || "") === "unknown" && searchExhausted)) && r.mineLeg && !d?.target?.regionMode) tickBranchMine(bot, owner, r, ctx); // v0.4.66: 区画探索が残っている間はそちらを優先 (探し尽くしたらブランチマイニング) // Step 3b: ブランチマインは absent 確定時のみ
  return true;
}
// ---------- 建築 ----------
function computeMissing(bot, owner, summary) {
  const invB = countInv(bot); // BLD-01 (cycle1133): 判定は設置・消費するリゼ単独の在庫で見る (主人所持との合算は gather→全量納品で在庫0に戻り設置不能になる)
  return Object.entries(summary).filter(([item, n]) => (invB[item] || 0) < n).map(([item, n]) => ({ item, amount: n - (invB[item] || 0) }));
}
function startBuild(bot, owner, r, name, cells, origin, gatherFirst, win = null, approved = []) { const conflicts = buildConflicts(cells, origin, (pos) => idAt(owner.dimension, pos), (cell) => cell.item || resolveMaterialItem(cell.material)).filter(({ pos, typeId }) => !approved.includes(buildConflictKey(pos, typeId))); if (conflicts.length) { r.buildReview = { name, cells, origin: { ...origin }, gatherFirst, win, dim: owner.dimension.id, at: Date.now(), conflicts }; const sample = conflicts.slice(0, 4).map(({ pos, typeId }) => `${nameOfItem(typeId)}（${pos.x}, ${pos.y}, ${pos.z}）`).join("、"); say(owner, bot, `${name}は既存のブロック${conflicts.length}箇所と重なります。${sample}。「重なる所は残して建てて」か「東に1マスずらして」と頼んでください。`, true); return; } r.buildReview = null; r.buildUnknownSince = null; r.buildUnknownNoted = false; beginReviewedBuild(bot, owner, r, name, cells, origin, gatherFirst, win); if (r.buildPlan) r.buildPlan.approvedConflicts = approved; } function beginReviewedBuild(bot, owner, r, name, cells, origin, gatherFirst, win = null) { /* cyc2429: win は window 写し (任意) */
  const summary = Object.create(null);
  for (const cell of cells) { if (cell.skipCount) continue; const item = cell.item || resolveMaterialItem(cell.material); if (item) summary[item] = (summary[item] || 0) + 1; }
  // U5-2 (cyc2387, U5-0 ruling): allowOnly verb="build" の限定がある場合のみ、対象外の材料を含む建築を開始しない。verb:null / gather / hunt の限定では建築を止めない (過剰ブロック防止)
  try { const blockedBuildItem = Object.keys(summary).find((it) => isBuildAllowedByAllowOnly(r.allowOnly, it) === false); if (blockedBuildItem) { say(owner, bot, `その建築は開始できません。許可されている対象だけに限定されています`, true); return; } } catch {}
const stillNeeded = Object.create(null); const dim = owner.dimension; for (const cell of cells) { if (cell.skipCount) continue; const item = cell.item || resolveMaterialItem(cell.material); if (!item) continue; const pos = { x: Math.floor(origin.x) + (cell.dx ?? cell.x ?? 0), y: Math.floor(origin.y) + (cell.dy ?? cell.y ?? 0), z: Math.floor(origin.z) + (cell.dz ?? cell.z ?? 0) }; const current = idAt(dim, pos); if (!current || current === "minecraft:air") stillNeeded[item] = (stillNeeded[item] || 0) + 1; } const missing = computeMissing(bot, owner, stillNeeded); r.buildResume = null;
  r.buildPlan = { name, cells, origin: { x: Math.floor(origin.x), y: Math.floor(origin.y), z: Math.floor(origin.z) }, dim: (() => { try { return owner?.dimension?.id || null; } catch { return null; } })(), idx: 0, placed: 0, skipped: [], stage: gatherFirst && missing.length ? "gather" : "build", missing, missingIdx: 0, window: win ? { raw: win.raw || "", kind: win.kind } : null }; // buildPlan次元ガード (cycle0821) + cyc2429 window 写し保持
  r.buildStallKey = null; r.buildStallSince = 0; r.buildStallBest = null; r.buildDangerSince = null; r.buildDangerNoted = false; r.buildDimSince = null; r.buildDimNoted = false; r.buildProgressAt = Date.now(); r.buildProgressIdx = 0; r.buildProgressPlaced = 0; r.buildGatherProgIdx = 0; r.buildGatherProgInv = 0; r.buildGatherProgSnap = null; r.buildGatherHw = null; r.buildGatherL3BaseAt = null; r.buildGatherSuspendSince = null; try { if (r.buildGateHold) clearBuildGateHold(r.buildGateHold); if (r.buildGateSkipStreak) clearBuildGateSkipStreak(r.buildGateSkipStreak); } catch {} // BUILD-GATE-STATE-LEAK-01 (cyc2427): gate見切り2状態も開始時に掃除し別建築へ持ち越さない + 基礎 R-3 (v0.4.81, cycle0417-a04): 前の建築の stall/危険時計を持ち越さない + BUILD-HOLD-NOEXIT (cycle1343): 無進捗時計の起点 + GATHER-NOEXIT snapshot + F1 (cycle2200): buildUnknown も開始時に掃除する
  if (r.buildPlan.stage === "gather") { say(owner, bot, `承知しました。${name}ですね。材料が${missing.length}種、足りません。先に集めてきます`, true); startNextGather(bot, owner, r); }
  else say(owner, bot, `承知しました。${name}を建てます。場所は、あなたの今の位置です`, true);
}
function startNextGather(bot, owner, r) {
  const bp = r.buildPlan; if (!bp) return;
  const miss = bp.missing[bp.missingIdx];
  if (!miss) { bp.stage = "build"; say(owner, bot, `材料が揃いました。${bp.name}を建て始めます`, true); return; }
  try { const dec = decompose(miss.item, miss.amount, { inventory: countInv(bot) }); const items = new Set([miss.item]); for (const q of dec?.requirements || []) if (q?.item) items.add(q.item); for (const st of dec?.steps || []) if (st?.item) items.add(st.item); if (dec?.target?.item) items.add(dec.target.item); bp.gatherClosure = [...items]; } catch { bp.gatherClosure = [miss.item]; }
  r.buildGatherProgSnap = null; r.buildGatherHw = null; r.buildGatherL3BaseAt = null; r.buildGatherSuspendSince = null;
  say(owner, bot, `材料集めです。${nameOfItem(miss.item)}を${miss.amount}個、集めてきます`, true);
  const gatherStarted = startMission(bot, owner, r, { kind: "gather", target: miss.item, amount: miss.amount, constraints: { hostiles: "avoid", forbiddenTargets: (() => { try { return unionForbiddenIds([], r.sessionForbids, "gather"); } catch { return []; } })() }, sideTasks: [], returnTo: "owner", legsOnly: true }, false, { noLongTask: true }); // BLD-01 (cycle1133)
  if (!gatherStarted && !r.mission) foldGatherBuildPlan(bot, owner, r, "forbidden_gather", null); // cycle0117 G2 出口B: 禁止材料では建築材料集めを畳む: legsOnly で完了時の全量納品を止め、集めた材料をリゼが保持したまま build へ進む
}
function advanceBuildGather(bot, owner, r) { const bp = r.buildPlan; if (!bp || bp.stage !== "gather") return; bp.missingIdx++; startNextGather(bot, owner, r); }
// GATHER-NOEXIT (cycle1850-a07 -> cycle1909): gather 相にも無進捗の最終出口を持たせる。
// tickBuild の時計 (buildProgressAt) は startBuild が gather でも立てるが読み手が build 相にしか無く、
// 通常 suspend (cannot_recover 以外) では再開・期限の担い手も無いため gather 相が恒久化した。
// 進捗 = missingIdx の増加 or 現在の対象材料の所持数の純増 (GATHER-OSCILLATION-PROGRESS-01 純増形: snapshot は到達済み最大値として保持し減少へ追随させない。減少後の回復は進捗に数えない)。
function tickGatherNoProgress(bot, owner, r) {
  const bp = r.buildPlan; if (!bp || bp.stage !== "gather") return false;
  const nowG = Date.now();
  const miss = bp.missing?.[bp.missingIdx];
  let invMap = null; try { invMap = countInv(bot); } catch {}
  const invN = miss && invMap ? (invMap[miss.item] || 0) : 0;
  const mNow = r.mission;
  // SUSP limited (cyc2592 A03裁定): only cannot_recover/inv_unreadable are excluded (they have tickSuspendedResume 180s exit); other reasons keep counting to avoid permanent hold
  if (mNow && mNow.status === "suspended" && (mNow.suspendReason === "cannot_recover" || mNow.suspendReason === "inv_unreadable") && mNow.order?.legsOnly === true && miss && mNow.order?.target === miss.item) {
    if (r.buildGatherSuspendSince == null) r.buildGatherSuspendSince = nowG;
    return false;
  }
  if (r.buildGatherSuspendSince != null) { const heldMs = nowG - r.buildGatherSuspendSince; r.buildGatherSuspendSince = null; if (r.buildProgressAt != null && heldMs > 0) r.buildProgressAt += heldMs; if (r.buildGatherL3BaseAt != null && heldMs > 0) r.buildGatherL3BaseAt += heldMs; }
  const closure = Array.isArray(bp.gatherClosure) && bp.gatherClosure.length ? bp.gatherClosure : (miss ? [miss.item] : []);
  const hwRes = closureHighWater(r.buildGatherHw, invMap || {}, closure); r.buildGatherHw = hwRes.hw;
  const mOk = mNow && mNow.order?.legsOnly === true && miss && mNow.order?.target === miss.item ? mNow : null;
  const st = mOk && Array.isArray(mOk.steps) ? (mOk.steps[mOk.currentStep] || null) : null;
  const lb = r.lastBreak;
  const cur = gatherSnapOf({ idx: bp.missingIdx, step: mOk ? (mOk.currentStep ?? -1) : -1, have: st?.have || 0, banked: st?.banked || 0, doneSteps: mOk && Array.isArray(mOk.steps) ? mOk.steps.filter((s) => s && s.status === "done").length : 0, hw: hwRes.hw, breakAt: lb && lb.ok === true && typeof lb.at === "number" ? lb.at : 0, tSteps: r.tunnel?.steps || 0, sK: r.spiral && Number.isFinite(r.spiral.k) ? r.spiral.k : -1, workLeft: r.work && Number.isFinite(r.work.left) ? r.work.left : null });
  if (r.buildProgressAt == null || !r.buildGatherProgSnap) { r.buildProgressAt = nowG; r.buildGatherProgIdx = bp.missingIdx; r.buildGatherProgInv = invN; r.buildGatherProgSnap = cur; r.buildGatherL3BaseAt = nowG; return false; }
  const prev = r.buildGatherProgSnap; const layers = gatherProgressLayers(prev, cur);
  r.buildGatherProgSnap = { idx: Math.max(prev.idx, cur.idx), step: Math.max(prev.step, cur.step), have: Math.max(prev.have, cur.have), banked: Math.max(prev.banked, cur.banked), doneSteps: Math.max(prev.doneSteps, cur.doneSteps), hwSum: Math.max(prev.hwSum, cur.hwSum), breakAt: Math.max(prev.breakAt, cur.breakAt), tSteps: Math.max(prev.tSteps, cur.tSteps), sK: Math.max(prev.sK, cur.sK), workLeft: prev.workLeft !== null && cur.workLeft !== null ? Math.min(prev.workLeft, cur.workLeft) : cur.workLeft };
  if (layers.l1 || layers.l2) { r.buildProgressAt = nowG; r.buildGatherL3BaseAt = nowG; r.buildGatherProgIdx = bp.missingIdx; r.buildGatherProgInv = Math.max(r.buildGatherProgInv ?? 0, invN); return false; }
  if (layers.l3 && !l3CapExceeded(nowG, r.buildGatherL3BaseAt ?? nowG, BUILD_NO_PROGRESS_TIMEOUT_MS * 2)) { r.buildProgressAt = nowG; return false; }
  if (nowG - r.buildProgressAt > BUILD_NO_PROGRESS_TIMEOUT_MS) {
    const dying = r.mission;
    const folded = foldGatherBuildPlan(bot, owner, r, "gather_no_progress", dying) || foldGatherBuildPlan(bot, owner, r, "gather_no_progress", null);
    if (folded && dying && dying.order?.legsOnly === true && dying.order?.target === miss?.item) { r.mission = null; clearPlanRecords(r); persistMission(bot, r, true); }
    return folded;
  }
  if (bp.missingIdx !== (r.buildGatherProgIdx ?? 0)) { r.buildGatherProgIdx = bp.missingIdx; r.buildGatherProgInv = invN; }
  return false;
}

function tickBuild(bot, owner, r, ctx) {
  const bp = r.buildPlan; if (!bp || bp.stage !== "build") return false;
  if (bp.conflictReview) { r.target = { ...bot.location }; return !safetyDanger(ctx); } if (!bp.dim) { try { bp.dim = bot.dimension.id; } catch {} } // buildPlan次元ガード (cycle0821): dim 欠落の計画は現在次元を採用して捨てない (移行形)
  // BUILD-HOLD-NOEXIT (cycle1343, 案A): 無進捗の最終上限。進捗は idx/placed の増加のみ (距離短縮は数えない)。
  // 判定は次元・危険の両保留より前で、保留中も実時間で数える (stall 時計への保留差し引きは本時計に適用しない)。
  {
    const nowB = Date.now();
    if (r.buildProgressAt == null) { r.buildProgressAt = nowB; r.buildProgressIdx = bp.idx; r.buildProgressPlaced = bp.placed; } // 移行形: 起点なしの計画は今を起点にする
    else if (bp.idx > (r.buildProgressIdx ?? 0) || bp.placed > (r.buildProgressPlaced ?? 0)) { r.buildProgressAt = nowB; r.buildProgressIdx = bp.idx; r.buildProgressPlaced = bp.placed; }
    else if (nowB - r.buildProgressAt > BUILD_NO_PROGRESS_TIMEOUT_MS) {
      const hold = r.buildDimSince != null ? "dim" : (r.buildDangerSince != null ? "danger" : "none");
      try { say(owner, bot, `建築を中断しました。${bp.name}は、5分間進みませんでした。置いた${bp.placed}箇所は、そのまま残します`, true); } catch {}
      noteFail(bot, "place:build_no_progress_timeout", new Error(`build no progress 300s: hold=${hold} idx=${bp.idx}/${bp.cells.length} placed=${bp.placed}`));
      r.buildPlan = null; r.buildStallKey = null; r.buildStallSince = 0; r.buildStallBest = null; r.buildDangerSince = null; r.buildDangerNoted = false; r.buildDimSince = null; r.buildDimNoted = false; r.buildProgressAt = null; r.buildProgressIdx = null; r.buildProgressPlaced = null; r.buildUnknownSince = null; r.buildUnknownNoted = false;
      return true;
    }
    if (bp.idx < (r.buildProgressIdx ?? 0)) r.buildProgressIdx = bp.idx; // 減った場合はスナップショットだけ追随 (時刻は戻さない)
    if (bp.placed < (r.buildProgressPlaced ?? 0)) r.buildProgressPlaced = bp.placed;
  }
  if (bp.dim && bot.dimension.id !== bp.dim) {
    // buildPlan次元ガード (cycle0821): 別次元では設置・材料消費・skip記録を一切せず保留する (mineLeg次元ガードと同型、危険判定より前)
    if (r.buildDimSince == null) r.buildDimSince = Date.now();
    else if (!r.buildDimNoted && Date.now() - r.buildDimSince > 60000) { r.buildDimNoted = true; try { say(owner, bot, "建築の場所は、別の次元です。戻ったら、続けます", true); } catch {} noteFail(bot, "place:build_dim_hold", new Error("build held by dimension mismatch")); }
    r.target = { ...bot.location }; return true;
  }
  if (r.buildDimSince != null) { // 次元が戻った: 保留時間を stall 時計から差し引く (危険停止と同型)
    if (r.buildStallSince) r.buildStallSince += Math.max(0, Date.now() - r.buildDimSince); // cycle0740 BUILDSTALL-SHIFT-NEGGUARD
    r.buildDimSince = null; r.buildDimNoted = false;
  }
  if (ctx.danger.safetyNearestDist < 5) { // 0-O2: 建築ホールドは確認できた危険だけ
    // 基礎 R-1 (v0.4.81, cycle0417-a05): 危険停止は維持するが無言・無記録にしない。
    // 連続60秒で1回だけ知らせる。停止時間は stall 時計から除外する (下の復帰分岐)。
    if (r.buildDangerSince == null) r.buildDangerSince = Date.now();
    else if (!r.buildDangerNoted && Date.now() - r.buildDangerSince > 60000) { r.buildDangerNoted = true; try { say(owner, bot, "危険が近くて、建築を止めています。離れたら、続けます", true); } catch {} noteFail(bot, "place:build_danger_hold", new Error("build held by danger over 60s")); }
    r.target = { ...bot.location }; return true;
  }
  if (r.buildDangerSince != null) { // 危険が去った: 停止していた時間を stall 時計から差し引く (R-2 形B の解消)
    if (r.buildStallSince) r.buildStallSince += Math.max(0, Date.now() - r.buildDangerSince); // cycle0740 BUILDSTALL-SHIFT-NEGGUARD
    r.buildDangerSince = null; r.buildDangerNoted = false;
  }
  while (bp.idx < bp.cells.length) {
    const cell = bp.cells[bp.idx];
    if (cell.skipCount) { bp.idx++; continue; }
    const item = cell.item || resolveMaterialItem(cell.material);
    if (!item) { bp.idx++; continue; }
    const pos = { x: bp.origin.x + (cell.dx ?? cell.x ?? 0), y: bp.origin.y + (cell.dy ?? cell.y ?? 0), z: bp.origin.z + (cell.dz ?? cell.z ?? 0) };
    let cur = null; try { cur = bot.dimension.getBlock(pos); } catch {}
    if (cur && cur.typeId === item) { bp.idx++; continue; }
    // N1-A (Phase4 failAgg, 裁定(a)): build skip 4地点は原則2の唯一の例外として commit のみ通す (noteFail は足さない)。設計: cycle2153-a04 §4 / cycle2229-a18
    // Phase2 PLACE build (v0.4.10): 未知セルは完了にも材料不足にもしない (三状態)
    if (!cur) { // cycle2117 CELL_UNKNOWN hold化: UNKNOWN を恒久 skip せず次元・危険保留と同型に保持する (idx/skipped/材料は進めない。出口は既存の無進捗300秒終端)
      if (r.buildUnknownSince == null) { r.buildUnknownSince = Date.now(); r.buildUnknownNoted = false; try { r.lastPlace = { act: "PLACE", mode: "build", ok: false, reason: "CELL_UNKNOWN", item, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {} }
      else if (!r.buildUnknownNoted && Date.now() - r.buildUnknownSince > 60000) { r.buildUnknownNoted = true; try { say(owner, bot, "セルの状態が分からず、建築を止めています。読み込めたら、続けます", true); } catch {} }
      r.target = { ...bot.location }; return true; }
    if (r.buildUnknownSince != null) { if (r.buildStallSince) r.buildStallSince += Math.max(0, Date.now() - r.buildUnknownSince); r.buildUnknownSince = null; r.buildUnknownNoted = false; }
    // Phase2 PLACE build: 非 air は上書きしない (L-15)
    if (cur.typeId !== "minecraft:air" && typeof newBuildConflict === "function" && newBuildConflict(bot, owner, r, bp, pos, cur.typeId)) return true; if (cur.typeId !== "minecraft:air") { try { r.lastPlace = { act: "PLACE", mode: "build", ok: false, reason: "CELL_OCCUPIED", item, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {} bp.skipped.push({ item, reason: "CELL_OCCUPIED", pos }); bp.idx++; continue; }
    if (!hasItem(bot, item)) { try { r.lastPlace = { act: "PLACE", mode: "build", ok: false, reason: "NO_MATERIAL", item, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {} bp.skipped.push({ item, reason: "NO_MATERIAL", pos }); bp.idx++; continue; }
    r.target = { ...bot.location };
    r.moveAct = "follow";
    const buildStand = () => interactionStand(bot, r, pos, "build", { reach: 3.4, centerY: 0, variant: item, gate: (read, point, feetCell) => evaluatePlace(read, { ...point, y: point.y + 1.6 }, pos, { reach: WORK_REACH, feetCell, selfCells: bodyCells(point), ownerCells: bodyCells(owner.location), itemSolid: solidOfTypeId(item), via: "build", })?.action === "place", }); const cellDist = dist(bot.location, { x: pos.x + 0.5, y: pos.y, z: pos.z + 0.5 }); // BLD1621-03: r.target と同じ中心基準に揃える (角基準だと最大0.707ずれる)
    if (cellDist > 3.4) {
      r.target = buildStand() || { x: pos.x + 0.5, y: pos.y, z: pos.z + 0.5 }; /* v0.5.342: 立ち位置が見つからない時は従来どおりセルへ寄る (その場で止まらない) */ // Phase2 PLACE build 停滞検出 (v0.4.12) + 基礎 R-2 (v0.4.81, cycle0417-a04):
      // 見切りは「到達不能」にだけ使う。最良距離から 0.5 超の短縮がある間は
      // 進捗として時計を延長する (判定順は key変更→進捗→経過の順が必須)。
      // 真に近づけない場合は従来どおり 45 秒で skip する。
      const skey = bp.idx + ":" + pos.x + "," + pos.y + "," + pos.z;
      if (r.buildStallKey !== skey) { r.buildStallKey = skey; r.buildStallSince = Date.now(); r.buildStallBest = cellDist; }
      else if (r.buildStallBest == null || cellDist < r.buildStallBest - 0.5) { r.buildStallBest = cellDist; r.buildStallSince = Date.now(); }
      else if (Date.now() - (r.buildStallSince || 0) > 45000) { bp.skipped.push({ item, reason: "OUT_OF_RANGE", pos }); try { r.lastPlace = { act: "PLACE", mode: "build", ok: false, reason: "OUT_OF_RANGE", item, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {} noteFail(bot, "place:build_unreachable", new Error("build cell unreachable"), {expDone: true}); bp.idx++; r.buildStallKey = null; r.buildStallBest = null; }
      return true;
    }
    r.buildStallKey = null; r.buildStallBest = null;
    // PLACE-GATE段2 (cycle0522): 消費直前の設置ゲート (build のみ)。非placeは消費せず・setTypeせず・idxも進めない。出口は既存の300秒無進捗終端が担う
    { let gate = null; try { gate = evaluatePlace(digBlockAt(bot), { x: bot.location.x, y: bot.location.y + 1.6, z: bot.location.z }, pos, { reach: WORK_REACH, feetCell: { x: Math.floor(bot.location.x), y: Math.floor(bot.location.y), z: Math.floor(bot.location.z) }, selfCells: bodyCells(bot.location), ownerCells: bodyCells(owner.location), itemSolid: solidOfTypeId(item), via: "build" }); } catch { gate = { action: "hold", why: "gate_error" }; }
      if (gate && gate.action === "place") { try { if (r.buildGateHold) clearBuildGateHold(r.buildGateHold); if (r.buildGateSkipStreak) clearBuildGateSkipStreak(r.buildGateSkipStreak); } catch {} }
if (!gate || gate.action !== "place") { r.target = buildStand() || { x: pos.x + 0.5, y: pos.y, z: pos.z + 0.5 }; /* v0.5.342: 立ち位置が見つからない時は従来どおりセルへ寄る (その場で止まらない) */ try { r.lastPlaceHold = placeHoldRecord(gate || { action: "hold", why: "gate_error" }, { via: "build", at: Date.now() }); r.lastPlace = { act: "PLACE", mode: "build", ok: false, reason: "OUT_OF_RANGE", item, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {}
        // BUILD-GATE-HOLD (cycle0553): 同一セルの gate hold が累計45秒を超えたら、そのセルだけを skip して建築を進める (従来は近距離では45秒 skip 枝が無く300秒全体終端のみだった)
        // BUILD-FLOOR-SELF-01 (cyc2368, cyc2367 A11 是正候補2): 同一 why の GATE_HOLD skip が3セル連続したら、残りを45秒ずつ払わず建築全体を保留・報告する (skip の idx 増加が無進捗時計を延命し placed=0 のまま完了へ進む形の解消)
        try { if (!r.buildGateHold) r.buildGateHold = createBuildGateHoldState(); const gh = noteBuildGateHold(r.buildGateHold, { key: buildGateHoldKey(bp.idx, pos), why: gate?.why || "hold", nowMs: Date.now() }); if (gh.exhausted) { clearBuildGateHold(r.buildGateHold); bp.skipped.push({ item, reason: "GATE_HOLD", pos }); noteFail(bot, "place:build_gate_hold_exhausted", new Error(`build gate hold 45s: idx=${bp.idx} why=${gate?.why || "hold"}`), { expDone: true }); bp.idx++;
          if (!r.buildGateSkipStreak) r.buildGateSkipStreak = createBuildGateSkipStreakState(); const streak = noteBuildGateSkipStreak(r.buildGateSkipStreak, gate?.why || "hold");
          if (streak.exhausted) { clearBuildGateSkipStreak(r.buildGateSkipStreak); try { say(owner, bot, `建築を中断しました。同じ理由（${streak.why}）で置けない場所が続いています。置いた${bp.placed}箇所は、そのまま残します`, true); } catch {} noteFail(bot, "place:build_gate_hold_streak", new Error(`build gate hold streak: why=${streak.why} count=${streak.count} idx=${bp.idx}/${bp.cells.length} placed=${bp.placed}`), { expDone: true }); r.buildPlan = null; r.buildStallKey = null; r.buildStallSince = 0; r.buildStallBest = null; r.buildDangerSince = null; r.buildDangerNoted = false; r.buildDimSince = null; r.buildDimNoted = false; r.buildProgressAt = null; r.buildProgressIdx = null; r.buildProgressPlaced = null; r.buildUnknownSince = null; r.buildUnknownNoted = false; }
        } } catch {}
        return true; } }
    if (!takeFromInv(bot, item, 1)) { try { r.lastPlace = { act: "PLACE", mode: "build", ok: false, reason: "NO_MATERIAL", item, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {} bp.skipped.push({ item, reason: "NO_MATERIAL", pos }); bp.idx++; return true; }
    try {
      cur.setType(item);
      let placed = false; try { const rb = bot.dimension.getBlock(pos); placed = !!rb && rb.typeId === item; } catch {}
      if (placed) { bp.placed++; try { r.lastPlace = { act: "PLACE", mode: "build", ok: true, reason: null, item, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {} try { sfxPlace(bot.dimension, { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 }, item); } catch {} bp.idx++; return true; } // POLISH-SND-PLACE-01 (v0.4.90): 設置音
      throw new Error("build verify failed");
    } catch (err) {
      // Phase2 PLACE build: station/torch と同型に、消費後の設置失敗で材料を消失させない (ロールバック)
      try { const bc = invOf(bot); let rest = 1; if (bc) rest = addTo(bc, item, 1); if (rest > 0) bot.dimension.spawnItem(new ItemStack(item, rest), bot.location); } catch {}
      try { r.lastPlace = { act: "PLACE", mode: "build", ok: false, reason: "SET_FAILED", item, at: Date.now() }; commitLastAction(r, r.lastPlace); } catch {}
      noteFail(bot, "place:build_set_failed", err, {expDone: true});
      bp.skipped.push({ item, reason: "SET_FAILED", pos });
      bp.idx++;
      return true;
    }
  }
  r.workReport = buildProgressReport(bot, bp); r.buildResume = bp.skipped.length ? { ...bp, gatherFirst: true } : null; const noMat = bp.skipped.filter((x) => x?.reason === "NO_MATERIAL").length;
  const otherSkip = bp.skipped.length - noMat;
  say(owner, bot, `${bp.name}、建て終わりました。${bp.placed}箇所、置きました。${noMat ? `材料不足で${noMat}箇所、空いています` : ""}${otherSkip ? `置けなかった場所が${otherSkip}箇所あります` : ""}`, true);
  r.buildPlan = null;
  r.buildStallKey = null; r.buildStallSince = 0; r.buildStallBest = null; r.buildDangerSince = null; r.buildDangerNoted = false; r.buildDimSince = null; r.buildDimNoted = false; r.buildProgressAt = null; r.buildProgressIdx = null; r.buildProgressPlaced = null; r.buildUnknownSince = null; r.buildUnknownNoted = false; // 基礎 R-3 (v0.4.81): 完了した建築の時計を残さない + BUILD-HOLD-NOEXIT (cycle1343) + F1 (cycle2200): hold 中のまま完了した場合も buildUnknown を残さない
  return true;
}
// ---------- 工場設計の提示 ----------
function tryFactoryRequest(p, bot, r, rawText) {
  if (!gateFactory(rawText).fire) return false;
  let goalItem = null;
  try { const o = parseOrder(rawText, { ir: null }); if (o?.target?.item) goalItem = o.target.item; } catch {}
  if (!goalItem) for (const [alias, id] of Object.entries(GOAL_ALIASES)) { if (rawText.includes(alias)) { goalItem = id; break; } }
  if (!goalItem) { say(p, bot, "自動化の対象が分かりませんでした。対象の名前を入れて、もう一度どうぞ", true); return true; }
  const design = designFactory({ item: goalItem });
  if (!design) { say(p, bot, `${nameOfItem(goalItem)}の自動化は、レシピの記録がありません`, true); return true; }
  const simDesign = { ...design, power: { ...design.power, generators: [{ type: design.power.generator, count: design.power.generatorCount }], supplySEPerSec: design.power.gen / 60 } };
  const sim = simulate(simDesign);
  const chainNames = design.chain.filter((s) => s.role !== "generate").map((s) => nameOfItem(s.produces)).join(" → ");
  say(p, bot, `設計しました。工程は ${chainNames}。電力は消費 ${Math.round(design.power.use / 60)} SE/秒に対し発電 ${Math.round(design.power.gen / 60)} SE/秒。見込み生産は毎分 ${design.achievableRate} 個です`, true);
  if (!sim.ok) { const b = sim.bottlenecks?.[0]; say(p, bot, `ただし、このままでは回りません。${b?.detail || "要確認の箇所があります"}`, true); return true; }
  const built = layoutToBuild({ stages: design.chain.map((s) => ({ machine: s.block, count: s.count })), power: { generators: [{ type: design.power.generator, count: design.power.generatorCount }] }, storage: {} });
  startBuild(bot, p, r, `${nameOfItem(goalItem)}の自動化ライン`, built.cells, p.location, true);
  return true;
}
// ---------- 視線（第三レイヤーの最小実装: setRotation で対象を向く） ----------
// POLISH-ANIM-INSPECT-01 (cycle1003): 依頼品の全量取得成功時に検分の見下ろしを開始する (表示層のみ・実機確認待ち)
function noteInspectPickup(bot, r, ctx, typeId) {
  try {
    const ok = shouldInspect({ pickedTypeId: typeId, mission: r.mission ? { target: r.mission.order?.target } : null, longtask: r.longtask ? { target: r.longtask.target } : null, dangerCount: ctx?.danger?.safetyCount ?? null, dangerKnown: ctx?.x?.obs?.scan === "ok", lastFiredMs: r.inspectAnimLastAt ?? null, nowMs: Date.now() }); // 0-O2段階2 (U4): dangerCount の値は safetyCount (確認できた危険の件数)。入力名は核 (shouldInspect) 側の互換のため不変
    if (ok) { r.inspectAnimAt = Date.now(); r.inspectAnimLastAt = r.inspectAnimAt; }
  } catch {}
}
// POLISH-ANIM-PORTALSTEADY-01 (cycle1640): 次元ID変化の辺 (2回連続観測で確定) でのみ発火を記録する (表示層のみ・実機確認待ち)
// POLISH-ANIM-SURFACEBREATH-01 (cycle1703): inWater source is bot.isInWater (c.x.inWater is never assigned)
function noteSurfacebreathTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.surfacebreathState) r.surfacebreathState = createSurfacebreathState();
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    let rising = false; try { rising = bot.getVelocity().y > 0.05; } catch {}
    const prevFired = r.surfacebreathState.lastFiredAtMs;
    stepSurfacebreath(r.surfacebreathState, { inWater, rising, danger: !!(c?.danger && c.danger.safetyCount > 0), falling: r.selfFalling === true, hasWorkTarget: !!r.work, summonScanActive: isSummonScanActive(r.summonScanAt, Date.now()) }, Date.now());
    if (r.surfacebreathState.lastFiredAtMs !== prevFired && r.surfacebreathState.lastFiredAtMs !== null) r.lastSurfaceBreath = { at: r.surfacebreathState.lastFiredAtMs };
  } catch {}
}
// POLISH-ANIM-TOOLCHECK-01 (cycle1807): 連続待機45秒で一度だけ手元へ視線を落とす。待機の実測は「作業系が無く受動行動で、位置が1.5マス以内に留まっている」ことで数える (主人の不動時間や目標固定時間の流用はしない)。核は不変式のため返り値 state を必ず保存し直し、呼び出しはこの feeder 1か所だけ (表示層のみ・実機確認待ち)
// POLISH-FX-BUBBLEBREATH-01 (cycle1909): 水中滞在中の冷却排気泡。水中判定の正は bot.isInWater。
// 粒子ID未照合の間は spawnParticle を呼ばず r.lastBubbleBreath への記録のみ (表示層のみ・実機確認待ち)
function noteBubblebreathTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.bubblebreathState) r.bubblebreathState = createBubblebreathState();
    let inWater; try { inWater = bot.isInWater; } catch { inWater = undefined; }
    const res = stepBubblebreath(r.bubblebreathState, { inWater, danger: !!(c?.danger && c.danger.safetyCount > 0), falling: r.selfFalling === true, portalSteadyActive: isPortalsteadyActive(r.portalsteadyState, Date.now()) }, Date.now());
    if (res.fired) r.lastBubbleBreath = { at: Date.now(), count: r.bubblebreathState.fireCount, submergedMs: res.submergedMs };
  } catch {}
}
// POLISH-ANIM-WAKESTRETCH-01 (cycle0005): 長い待機 (60秒以上) の終了の辺でのみ小さな伸びを出す (表示層のみ・実機確認待ち)。
// 待機観測は noteToolCheckTick が維持する r.idleSinceMs を流用し新規観測は作らない。idleSinceMs が張り直された
// (アンカーから動いた) 場合は純粋核の時計も張り直すため、抑制つき辺消費で一度リセットしてから数え直す (cycle0005-a04)。
// 飛行 (ホバー待機が既定姿勢) は抑制に入れない: 入れると既定移動では到達不能になる (IDLE-01 と同じ倒し方)。
function noteWakestretchTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.wakestretchState) r.wakestretchState = createWakestretchState();
    const now = Date.now();
    const idle = r.idleSinceMs != null;
    if (idle && r.wakestretchSeenIdleSince !== r.idleSinceMs) {
      if (r.wakestretchState.idleSinceMs != null) noteWakestretch(r.wakestretchState, { idle: false, suppressed: true }, now); // 時計の張り直し: 辺を消費して数え直す
      r.wakestretchSeenIdleSince = r.idleSinceMs;
    }
    if (!idle) r.wakestretchSeenIdleSince = null;
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const res = noteWakestretch(r.wakestretchState, { idle, combat: !!(c?.danger && c.danger.safetyCount > 0), falling: r.selfFalling === true, inWater }, now);
    if (res && res.fired) { const cur = wakestretchCurrent(r.wakestretchState, now); r.lastWakestretch = { at: now, pitchDeg: cur.pitchDeg, yawDeg: cur.yawDeg, armPitchDeg: cur.armPitchDeg, episode: cur.episode }; } // 腕ピッチは記録のみ
  } catch {}
}
function noteToolCheckTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.toolcheckState) r.toolcheckState = createToolCheckState();
    const now = Date.now();
    const working = !!r.work || !!r.mission || !!r.longtask || !!r.buildPlan;
    const passiveAct = !r.moveAct || ["follow", "follow_close", "follow_high", "idle_hover", "stay_anchor"].includes(r.moveAct);
    let idleMs = 0;
    if (working || !passiveAct) { r.idleSinceMs = null; r.idleAnchor = null; }
    else {
      const p = bot.location;
      if (r.idleSinceMs == null || !r.idleAnchor || Math.hypot(p.x - r.idleAnchor.x, p.y - r.idleAnchor.y, p.z - r.idleAnchor.z) > 1.5) { r.idleSinceMs = now; r.idleAnchor = { x: p.x, y: p.y, z: p.z }; }
      idleMs = now - r.idleSinceMs;
    }
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const suppressed = working || !!(c?.danger && c.danger.safetyCount > 0) || r.selfFalling === true || inWater || isSummonScanActive(r.summonScanAt, now) || isPortalsteadyActive(r.portalsteadyState, now) || isFlinchActive(r.flinchAnimAt, now) || isInspectActive(r.inspectAnimAt, now);
    const out = tickToolCheck({ nowMs: now, idleMs, suppressed, state: r.toolcheckState });
    r.toolcheckState = out.state; r.toolcheckSample = out;
    if (out.fired) r.lastToolCheck = { at: now, idleMs, armPitchDeg: -28 }; // 腕ピッチは RP 受け口が無い間は記録のみ
  } catch {}
}
// POLISH-ANIM-IDLE-01 (cycle2020): 待機3秒から持続する待機モーション。待機の実測は noteToolCheckTick が維持する r.idleSinceMs を流用し新規観測は作らない。
// bodyY/傾けは受け口未整備の間 r.lastIdle 記録のみ、視線 (pitch) だけ applyGaze 最下位へ重畳する (表示層のみ・実機確認待ち)
function noteIdleTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.idleState) r.idleState = createIdleState();
    const now = Date.now();
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const rec = noteIdle(r.idleState, { idle: r.idleSinceMs != null, mode: "owner_wait", overlayActive: r.toolcheckSample?.active === true, inCombat: !!(c?.danger && c.danger.safetyCount > 0), falling: r.selfFalling === true, inWater }, now);
    const s = sampleIdle(r.idleState, now);
    if (s.active || rec?.entered) r.lastIdle = { atMs: now, mode: s.mode, bodyYOffsetBlocks: s.bodyYOffsetBlocks, headTiltDeg: s.headTiltDeg, gazePitchDeg: s.gazePitchDeg, entered: !!rec?.entered };
  } catch {}
}
// POLISH-ANIM-LOADPOSTURE-01 (cycle1832): 所持スロット占有率が 0.85 以上で3秒続くと前傾する。供給は既存の所持観測 (invOf) のみ・表示層のみ・実機確認待ち
function noteLoadPostureTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.loadpostureState) r.loadpostureState = createLoadPostureState();
    const now = Date.now();
    let ratio = null;
    try { const cont = invOf(bot); if (cont) { let used = 0; for (let i = 0; i < cont.size; i++) if (cont.getItem(i)) used++; ratio = cont.size > 0 ? used / cont.size : null; } } catch {}
    const sample = { ratio, working: !!r.work || !!r.mission || !!r.longtask || !!r.buildPlan, danger: !!(c?.danger && c.danger.safetyCount > 0), selfFalling: r.selfFalling === true, inWater: !!bot.isInWater }; // 注: ホバーはリゼの既定移動のため feeder では抑制に含めない (含めると常時抑制で到達不能になる。核側の別名受理は維持)
    noteLoadPosture(r.loadpostureState, sample, now);
    const s = sampleLoadPosture(r.loadpostureState, now);
    if (s.active) r.lastLoadPosture = { atMs: now, ratio: s.ratio, band: s.band };
  } catch {}
}
function notePortalsteadyTick(bot, dim, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.portalsteadyState) r.portalsteadyState = { confirmedDim: null, candidateDim: null, candidateCount: 0, startedAtMs: null, lastFiredAtMs: null };
    let dimId = null; try { dimId = dim?.id || bot.dimension?.id || null; } catch {}
    if (!dimId) return;
    const prevDim = r.portalsteadyState.confirmedDim;
    const fired = notePortalsteady(r.portalsteadyState, { dimId, nowMs: Date.now(), danger: !!(c?.danger && c.danger.safetyCount > 0), falling: r.selfFalling === true, inWater: !!c?.x?.inWater, hasWorkTarget: !!r.work });
    if (fired) r.lastPortalSteady = { at: Date.now(), from: prevDim, to: dimId };
  } catch {}
}
// POLISH-ANIM-CATCHSIGHT-01 (cycle2200): 「主人が投げた物」の帰属束ね (位置だけの推定、全て AND、欠けたら不発)。
// 帰属は推定であり、他プレイヤーの投擲や近傍のモブドロップを誤認しうる (表示層のみ・無言・550ms のため許容し実機で頻度を見る)。
function isOwnerTossCandidate(bot, owner, r, loc) {
  try {
    if (!owner || !loc) return false;
    let sameDim = false; try { sameDim = bot.dimension.id === owner.dimension.id; } catch { return false; }
    if (!sameDim) return false;
    if (dist(owner.location, loc) > 4.0) return false; // 主人の手元付近に出現したものだけ
    if (dist(bot.location, loc) < 2.0) return false; // リゼ自身の spawnItem は全て自位置に出る
    try { const ort = ownerRt.get(owner.id); if (ort?.breakLoc && Date.now() - (ort.breakAt || 0) < 1500 && dist(ort.breakLoc, loc) <= 1.6) return false; } catch {} // 破壊ドロップは WORKGLANCE の管轄
    try { const dl = JSON.parse(wdp(`cb_death:${owner.id}`, "null")); if (dl && Date.now() - dl.t < 300000 && dist(dl, loc) <= 12) return false; } catch {} // 死亡ドロップは投擲ではない
    return true;
  } catch { return false; }
}
// POLISH-ANIM-CATCHSIGHT-01 (cycle2200): 抑制群の束ね (applyGaze の範囲で取れる実式のみ。取れない項目は false 固定)
function catchsightSuppressInput(bot, owner, ctx, gz, r, now) {
  try {
    const heedActive = !!(r.heedState && sampleHeed(r.heedState, now).active);
    const wgActive = !!(r.workglanceState && sampleWorkglance(r.workglanceState, now).active);
    const pcActive = !!(r.partnercheckState && partnerCheckOffset(r.partnercheckState, now).active);
    const llActive = !!(r.lookleadSample?.active && now - (r.lookleadSampleAt || 0) < 200);
    return {
      danger: (ctx?.danger?.safetyCount ?? 0) > 0,
      inCombat: gz?.gaze === "danger" || gz?.gaze === "danger_then_owner",
      hurtRecent: now - (r.lastDangerAt || 0) < 2000,
      working: !!r.work, digging: false, attacking: false, placing: false,
      falling: r.selfFalling === true, inWater: !!bot.isInWater, climbing: false,
      justTeleported: !!(r.portalsteadyState && isPortalsteadyActive(r.portalsteadyState, now)),
      justRespawned: false,
      flinchActive: isFlinchActive(r.flinchAnimAt, now),
      inspectActive: isInspectActive(r.inspectAnimAt, now),
      nodActive: isNodActive(r.nodAnimAt, now),
      heedActive, workglanceActive: wgActive,
      settleActive: isSettleActive(r.settleAnimAt, now),
      partnercheckActive: pcActive, lookleadActive: llActive,
      overlayActive: heedActive || wgActive || pcActive || llActive,
    };
  } catch { return { suppressed: true }; }
}
// POLISH-ANIM-SHIVER-01 (cyc2355): 寒冷地で待機しているときだけ小さく震える (表示層のみ・実機確認待ち)
// feeder は既存観測 (c.x.biome / c.x.selfFreezing) だけを使い新規走査なし。移動量は専用 prevPos で測る (warmhands と同方式)。
// 呼び出し位置は buildContext の return 直前が必須 (biome/selfFreezing は note 群より後に立つ。前に置くと cold が毎回 false で永遠に発火しない)
function noteShiverTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.shiverState) r.shiverState = createShiverState();
    const now = Date.now(); const p = bot.location;
    let stepDist = 0; if (r.shiverPrevPos) stepDist = Math.hypot(p.x - r.shiverPrevPos.x, p.z - r.shiverPrevPos.z); r.shiverPrevPos = { x: p.x, z: p.z };
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const out = noteShiverSample(r.shiverState, { cold: c?.x?.biome === "snow" || c?.x?.selfFreezing === true, busy: !!r.work || !!r.mission || !!r.longtask || !!r.buildPlan, moving: stepDist > 0.05, suppressed: !!((c?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || inWater, nowMs: now });
    if (out?.fired) r.lastShiver = { at: now, fired: true };
  } catch {}
}
// POLISH-ANIM-WARMHANDS-01 (cycle0740): 火のそばで待機中、手をかざして温まる小さな仕草 (表示層のみ・実機確認待ち)
// feeder: nearHeat は知覚ライト走査の分類 (c.x.nearHeat)、待機は noteToolCheckTick の idleSinceMs、移動量は専用 prevPos で測る (新規走査なし)
function noteWarmhandsTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.warmhandsState) r.warmhandsState = createWarmhandsState();
    const now = Date.now(); const p = bot.location;
    let stepDist = 0; if (r.warmhandsPrevPos) stepDist = Math.hypot(p.x - r.warmhandsPrevPos.x, p.z - r.warmhandsPrevPos.z); r.warmhandsPrevPos = { x: p.x, z: p.z };
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const out = noteWarmhands(r.warmhandsState, { nearHeat: c?.x?.nearHeat === true, idle: r.idleSinceMs != null, stepDist, working: !!r.work || !!r.mission || !!r.longtask || !!r.buildPlan, danger: !!((c?.danger?.safetyCount ?? 0) > 0), falling: r.selfFalling === true, inWater }, now);
    if (out?.fired) r.lastWarmhands = { at: now, fired: true, armPitchDeg: -30 };
  } catch {}
}
// POLISH-ANIM-VILLAGERGREET-01 (cycle0855): 村人とすれ違うときの小さな会釈 (表示層のみ・実機確認待ち)
// feeder は既存エンティティ走査の最寄り村人候補 (r.villagerCand) だけを使い、新規走査はしない (方式B: cycle0855-a10)
function noteVillagergreetTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.villagergreetState) r.villagergreetState = createVillagergreetState();
    const cand = r.villagerCand || null;
    let relYaw = null;
    if (cand) { try { const gr = gazeRotation(bot.location, { x: cand.loc.x, y: cand.loc.y + 1.4, z: cand.loc.z }); const cur = bot.getRotation(); relYaw = ((gr.y - (cur?.y || 0) + 540) % 360) - 180; } catch {} }
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const out = noteVillagergreet(r.villagergreetState, { villagerId: cand ? cand.id : null, villagerDist: cand ? cand.d : null, villagerRelYawDeg: relYaw, scanOk: r.villagerScanOk === true, danger: !!((c?.danger?.safetyCount ?? 0) > 0), working: !!r.work || !!r.mission || !!r.longtask || !!r.buildPlan, falling: r.selfFalling === true, inWater }, Date.now());
    if (out?.fired) r.lastVillagerGreet = { at: Date.now(), villagerId: cand?.id || null };
  } catch {}
}
// POLISH-ANIM-ORESPOT-01 (cycle0832): 通りがかりの貴重鉱石へ一度だけする二度見 (表示層のみ・実機確認待ち)
// feeder は既存知覚 (percTargets.ore + perc.oreValuable) だけを使い、新規走査はしない
function noteOrespotTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.orespotState) r.orespotState = createOreSpotState();
    const t = (r.perc?.oreValuable && r.percTargets?.ore) ? r.percTargets.ore : null;
    let cellKey = null, relYaw = null, relPitch = null, isWork = false;
    if (t) {
      cellKey = `${t.x},${t.y},${t.z}:${t.typeId}`;
      try { const gr = gazeRotation(bot.location, { x: t.x + 0.5, y: t.y + 0.5, z: t.z + 0.5 }); const cur = bot.getRotation(); relYaw = ((gr.y - (cur?.y || 0) + 540) % 360) - 180; relPitch = gr.x - (cur?.x || 0); } catch {}
      if (r.work && r.work.loc.x === t.x && r.work.loc.y === t.y && r.work.loc.z === t.z) isWork = true;
    }
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const suppressed = !!((c?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || inWater;
    const out = noteOreSpot(r.orespotState, { cellKey, relYawDeg: relYaw, relPitchDeg: relPitch, isCurrentWorkTarget: isWork, scanOk: !!r.perc, suppressed }, Date.now());
    if (out) r.lastOreSpot = { at: Date.now(), cellKey: out.cellKey };
  } catch {}
}
// POLISH-ANIM-SLEEPWATCH-01 (cycle0910): feeder は既存観測 (c.x.ownerInBed / c.self.distOwner / c.owner.dimensionSame) だけを使い新規走査なし。
// 就寝状態は buildContext が owner.isSleeping (正式版API) から供給済み。状態は純粋核が新しい state を返すため代入で保持する (揮発のみ)。
function noteSleepwatchTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.sleepwatchState) r.sleepwatchState = createSleepwatchState();
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const suppressed = !!((c?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || inWater || !!r.work;
    const d = c?.self?.distOwner;
    const out = noteSleepwatch(r.sleepwatchState, { nowMs: Date.now(), ownerSleeping: c?.x?.ownerInBed === true, ownerDist: typeof d === "number" && Number.isFinite(d) && d < 900 ? d : null, sameDimension: c?.owner?.dimensionSame === true, suppressed, overlayActive: false });
    r.sleepwatchState = out.state;
    if (out?.fired) r.lastSleepWatch = { at: Date.now(), dist: typeof d === "number" ? d : null };
  } catch {}
}
// POLISH-ANIM-WAKEGREET-01 (cyc1939): feeder は既存観測だけを使い新規走査なし。就寝確定 (2回連続) 後の起床確定でのみ発火し、SLEEPWATCH (就寝開始の辺) とは発火源が別。
function noteWakegreetTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.wakegreetState) r.wakegreetState = createWakegreetState();
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const suppressed = !!((c?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || inWater || !!r.work;
    const d = c?.self?.distOwner;
    const out = noteWakegreet(r.wakegreetState, { nowMs: Date.now(), ownerSleeping: c?.x?.ownerInBed === true ? true : (c?.x?.ownerInBed === false ? false : null), ownerDist: typeof d === "number" && Number.isFinite(d) && d < 900 ? d : null, sameDimension: c?.owner?.dimensionSame === true, suppressed });
    r.wakegreetState = out.state;
    if (out?.fired) r.lastWakegreet = { at: Date.now(), dist: typeof d === "number" ? d : null };
  } catch {}
}
// POLISH-ANIM-MOUNTGLANCE-01 (cycle0936): feeder は既存観測 (c.x.ownerRiding / c.self.distOwner / c.owner.dimensionSame) だけを使い新規走査なし。
function noteMountglanceTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.mountglanceState) r.mountglanceState = createMountglanceState();
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const suppressed = !!((c?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || inWater || !!r.work;
    const d = c?.self?.distOwner;
    const out = noteMountglance(r.mountglanceState, { nowMs: Date.now(), ownerRiding: c?.x?.ownerRiding === true, ownerDist: typeof d === "number" && Number.isFinite(d) && d < 900 ? d : null, sameDimension: c?.owner?.dimensionSame === true, suppressed });
    r.mountglanceState = out.state;
    if (out?.fired) r.lastMountGlance = { at: Date.now(), dist: typeof d === "number" ? d : null };
  } catch {}
}
// POLISH-ANIM-HOMESIGHT-01 (cycle0900): feeder は既存 ctx.home (dist/registered/dimensionSame) だけを使い新規走査なし
function noteHomesightTick(bot, r, c) {
  try {
    if (!bot || !r) return;
    if (!r.homesightState) r.homesightState = createHomesightState();
    let inWater = false; try { inWater = !!bot.isInWater; } catch {}
    const suppressed = !!((c?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || inWater;
    const out = noteHomesight(r.homesightState, { distHome: c?.home?.dist ?? null, homeRegistered: c?.home?.registered === true, dimensionSame: c?.home?.dimensionSame === true, suppressed }, Date.now());
    if (out?.fired) r.lastHomesight = { at: Date.now(), dist: c?.home?.dist ?? null };
  } catch {}
}
// ROT-SINGLE-WRITER-01 (v0.5.268, 実機報告「動くときに体が小刻みに揺れる」): 回転の書き手は視線層だけに
// 統一する。移動層 (2tick) は teleport の rotation をやめて r.moveYaw へ希望ヨーを記録するだけにし、
// 視線層 (2tick 再適用) が移動中は体を進行方向へ滑らかに向ける。従来は teleport の rotation (進行方向・
// ピッチ0) と setRotation (視線方向) が同周期で交互に書かれ、ヨー/ピッチが 10Hz で反転して体が震えた。
function clampYawStep(cur, target, maxStep) { let d = ((target - cur + 540) % 360) - 180; if (d > maxStep) d = maxStep; else if (d < -maxStep) d = -maxStep; return cur + d; }
function applyMoveFacing(bot, r) { try { if (!Number.isFinite(r?.moveYaw) || Date.now() - (r.moveAt || 0) >= 300) return; const cur = bot.getRotation(); const hf = r.holdFacing && Date.now() - r.holdFacing.at < 300 ? r.holdFacing.yaw : null; bot.setRotation({ x: cur?.x || 0, y: hf != null ? hf : clampYawStep(cur?.y || 0, r.moveYaw, 30) }); } catch {} } /* v0.5.335: 貸し出し中は身体の向きへぴったり */ // ピッチは現在のものを保持 (0 へ急に戻さない)
function applyGaze(bot, owner, ctx, scan) {
  try { const bv = typeof bot.isValid === "function" ? bot.isValid() : bot.isValid; if (bot.isValid !== undefined && !bv) return; if (owner) { const ov = typeof owner.isValid === "function" ? owner.isValid() : owner.isValid; if (owner.isValid !== undefined && !ov) return; } } catch { return; }
  // POLISH-ANIM-OWNERRETURN-01 (cycle1923): 主人の距離遷移だけを発火源にする feeder (表示層のみ・実機確認待ち)
  try { const r0 = rt(bot); if (!r0.ownerreturnState) r0.ownerreturnState = createOwnerReturnState(); const d = ctx?.self?.distOwner; const same = !!owner && !!ctx?.owner?.dimensionSame; let relYaw = 0; try { const gr = gazeRotation(bot.location, { x: owner.location.x, y: owner.location.y + 1.4, z: owner.location.z }); const cur = bot.getRotation(); relYaw = ((gr.y - (cur?.y || 0) + 540) % 360) - 180; } catch {} const rec = noteOwnerReturn(r0.ownerreturnState, { dist: same && Number.isFinite(d) && d < 900 ? d : null, busy: !!r0.work || r0.selfFalling === true, targetYawDeg: relYaw }, Date.now()); if (rec) r0.lastOwnerReturn = r0.ownerreturnState.lastRecord; } catch {}
  try { const r0 = rt(bot); if (!r0.doubletakeState) r0.doubletakeState = createDoubletakeState(); const d = ctx?.self?.distOwner; const same = !!owner && !!ctx?.owner?.dimensionSame; const dres = noteDoubletake(r0.doubletakeState, { ownerPresent: !!owner, dist: same && Number.isFinite(d) ? d : null, sameDimension: same }, Date.now(), !!((ctx?.danger?.safetyCount ?? 0) > 0) || r0.selfFalling === true || !!r0.work); if (dres === "fired") r0.lastDoubletake = { at: Date.now() }; } catch {} // POLISH-ANIM-DOUBLETAKE-01 (cycle0403) feeder: 既存観測 ctx.self.distOwner のみ (新規走査なし)。0-C6(c) (cycle1256): r0/d/same を自ブロック内で宣言 (従来は直前 try のスコープ外参照で常時 ReferenceError→空catch 握りつぶしだった)
  try { const r0 = rt(bot); if (!r0.darkentryState) r0.darkentryState = darkEntryInit(); const band = lightBandOf(ctx?.x?.lightLevel); if (band !== null) { const de = noteDarkEntry(r0.darkentryState, { band, nowMs: Date.now(), inCombat: (ctx?.danger?.safetyCount ?? 0) > 0, falling: r0.selfFalling === true, inWater: !!bot.isInWater }); r0.darkentryState = de.state; if (de.fired) r0.lastDarkEntry = { at: Date.now(), band }; } } catch {} // POLISH-ANIM-DARKENTRY-01 (cycle0423) feeder: 既存の合成 lightLevel のみ (新規走査なし)
  // POLISH-ANIM-MUSICNOD-01 feeder (cycle2006): 音楽ブロック近傍滞在を代理条件とする (再生事実は正式版APIで取れない)。
  // 0-D4 分離 (cycle1514): 演出側は scanCachePeek の読み取り専用に限定し、scanBlockNear を一切呼ばない。
  // これにより演出の検索が mScanMap の failedCells (資源探索の失敗カウンタ) へ書き込む経路が消える。
  // キャッシュが stale/unknown のときは near=undefined (不明) とし、演出のために走査を起こさない。
  try { const r0 = rt(bot); if (!r0.musicnodState) r0.musicnodState = createMusicnodState(); if (Date.now() - (r0.musicnodCheckAt || 0) >= 2000) { r0.musicnodCheckAt = Date.now(); let near; let src = null; try { const pj = scanCachePeek(r0, "minecraft:jukebox"); const pn = pj.state === "hit" ? null : scanCachePeek(r0, "minecraft:noteblock"); if (pj.state === "hit") { near = true; src = "jukebox"; } else if (pn && pn.state === "hit") { near = true; src = "note_block"; } else if (pj.state === "absent" && pn && pn.state === "absent") near = false; else near = undefined; /* 0-D4 (cycle1256): 音符ブロックの実IDは minecraft:noteblock (アンダースコアなし)。記録ラベル src は不変 */ } catch { near = undefined; } const rec = noteMusicnod(r0.musicnodState, { nearMusic: near, source: src, inCombat: (ctx?.danger?.safetyCount ?? 0) > 0, falling: r0.selfFalling === true, inWater: !!bot.isInWater, working: !!r0.work, ownerFar: typeof ctx?.self?.distOwner === "number" && ctx.self.distOwner > 16 }, Date.now()); if (rec?.entered) r0.lastMusicNod = { at: Date.now(), source: src, fired: true }; } } catch {}
  // POLISH-ANIM-STAIRSLOOK-01 feeder (cycle1514): 足元フロア高の ±1 変化だけを段差として供給する (新規走査なし)。
  // 飛行中の高度変化と混同しないよう selfFalling/水中/戦闘/作業中は純粋核側の抑制に委ね、ここでは落下中を渡す。
  try { const r0 = rt(bot); if (!r0.stairlookState) r0.stairlookState = createStairLookState(); const fy = Math.floor(bot.location?.y ?? NaN); if (Number.isFinite(fy)) { if (typeof r0.stairPrevFloorY === "number" && fy !== r0.stairPrevFloorY) { const d = fy - r0.stairPrevFloorY; let flying = false; try { flying = bot.isFlying === true; } catch {} if ((d === 1 || d === -1) && !flying) { const rec = noteStairLook(r0.stairlookState, { stepDir: d, combat: (ctx?.danger?.safetyCount ?? 0) > 0, falling: r0.selfFalling === true, inWater: !!bot.isInWater, working: !!r0.work }, Date.now()); if (rec?.fired) r0.lastStairLook = { at: Date.now(), dir: d }; } } r0.stairPrevFloorY = fy; } } catch {}
  // POLISH-ANIM-TORCHPASS-01 feeder 第1段 (cycle1532): 候補は scanCachePeek の読み取り専用のみ (0-D4 分離の作法。新規走査なし)。
  // 発火は r.lastTorchPass への記録のみで視線へは重畳しない。頻度を実機ログで見てから第2段 (重畳) を判断する。
  // flying/hurt は渡さない (ホバー既定で flying を渡すと恒常抑制になり永遠に発火しない。A04 監査)。
  try { const r0 = rt(bot); if (!r0.torchpassState) r0.torchpassState = createTorchPassState(); if (!r0.lookSweepState) r0.lookSweepState = createLookSweepState(); if (!r0.gazeReplayCall && Date.now() - (r0.torchpassCheckAt || 0) >= 1000) { r0.torchpassCheckAt = Date.now(); const TP_IDS = [["minecraft:torch", "torch"], ["minecraft:wall_torch", "torch"], ["minecraft:soul_torch", "torch"], ["minecraft:soul_wall_torch", "torch"], ["minecraft:lantern", "lantern"], ["minecraft:soul_lantern", "lantern"], ["minecraft:glowstone", "glowstone"], ["minecraft:lit_redstone_lamp", "lamp_lit"]]; let best = null; for (const [tid, cat] of TP_IDS) { const pk = scanCachePeek(r0, tid); if (pk.state === "hit" && pk.loc) { const dd = dist(bot.location, pk.loc); if (Number.isFinite(dd) && (!best || dd < best.dist)) best = { loc: pk.loc, cat, dist: dd }; } } const sample = { lightLevel: ctx?.x?.lightLevel, combat: (ctx?.danger?.safetyCount ?? 0) > 0, working: !!r0.work, falling: r0.selfFalling === true, inWater: !!bot.isInWater }; if (best) { sample.category = best.cat; sample.clusterKey = `tp:${best.loc.x},${best.loc.y},${best.loc.z}`; sample.dist = best.dist; try { const gr = gazeRotation(bot.location, { x: best.loc.x + 0.5, y: best.loc.y + 0.5, z: best.loc.z + 0.5 }); const cur = bot.getRotation(); sample.bearingDeg = ((gr.y - (cur?.y || 0) + 540) % 360) - 180; } catch {} } const rec = noteTorchPass(r0.torchpassState, sample, Date.now()); if (rec?.fired) r0.lastTorchPass = { at: Date.now(), category: best?.cat || null, clusterKey: best ? `tp:${best.loc.x},${best.loc.y},${best.loc.z}` : null }; } } catch {}
  // POLISH-ANIM-EATGLANCE-01 feeder: 実時間の isEating() を供給する。再演 (gazeReplayCall) を除外しないこと
  // — 除外すると CONFIRM_COUNT=2 に届かず永久に発火しない (torchpass の間引き式を流用しない)。
  try { const r0 = rt(bot); if (!r0.eatglanceState) r0.eatglanceState = createEatGlanceState();
    let eating = false; try { eating = !!equipCoreOf(bot, r0)?.isEating(); } catch {}
    const src = r0.eatglanceSrc;
    const kind = eating && src && (Date.now() - src.at) < (src.eatMs || 1600) + 500 ? src.kind : null;
    const out = noteOwnEating(r0.eatglanceState, { eating, kind, nowMs: Date.now(),
      suppressed: !!((ctx?.danger?.safetyCount ?? 0) > 0) || r0.selfFalling === true || !!bot.isInWater || !!r0.work,
      overlayActive: false });
    if (out?.fired) r0.lastEatGlance = { at: Date.now(), kind: out.kind, item: src?.item || null }; } catch {}
  try { const r0 = rt(bot); if (!r0.lookSweepState) { r0.lookSweepState = createLookSweepState(); r0.lookSweepState.lastFoundAt = r0.mTargetSince || Date.now(); } const st = r0.lookSweepState; if (r0.mission && Number.isFinite(r0.mTargetSince)) st.lastFoundAt = Math.max(st.lastFoundAt || 0, r0.mTargetSince); const suppressed = ((ctx?.danger?.safetyCount ?? 0) > 0) || r0.selfFalling === true; if (!st.active && !suppressed && sweepDue(st, Date.now())) { let by; try { by = bot.getRotation?.()?.y; } catch {} startLookSweep(st, Date.now(), by); } if (st.active && !suppressed) { const adv = advanceLookSweep(st, st.baseYawDeg, Date.now()); if (adv.dirs.length) r0.lookSweepNow = adv.dirs; } } catch {} // FOV第2単位 feeder (cyc2492): 発動は進捗監視 mTargetSince と共有 (専用タイマーなし)、前進は核の100msガードで一巡1.2秒
  let gz = null; try { gz = decideGaze(ctx); } catch {} try { if (typeof affectGaze === "function") gz = affectGaze(bot, gz); } catch {} // AFFECT-01: 安全確認・警告の直後だけ主人を見る (危険注視は上書きしない)
  const r = rt(bot);
  if (!gz) { applyMoveFacing(bot, r); return; } // ROT-SINGLE-WRITER-01: 視線の意見が無い間も移動中は進行方向を向く
  let look = null;
  if (gz.gaze === "danger" || gz.gaze === "danger_then_owner") look = scan?.nearestVisibleHostile?.location || ctx?.danger?.cueLoc || owner.location; // 0-O2: 見ていない敵は見ない。被弾時はスナップショット方向を振り向く
  else if (gz.gaze === "home") { const h = homeOf(bot); look = h ? { x: h.x, y: h.y, z: h.z } : owner.location; }
  else if (gz.gaze === "work_target" && r.work) look = r.work.loc;
  else if (gz.gaze === "nearest_item" && scan?.nearestItem) look = scan.nearestItem.location;
  else look = owner.location; // owner_face / owner_hands / owner_feet / drift 等は主人方向を既定に
  if (look) {
    // POLISH-ANIM-LOOK-01 (cycle0821): ピッチも対象へ連動させる (従来は x:0 固定で上下の対象を見なかった)。表示層のみ・実機確認待ち
    const cellTarget = gz.gaze === "work_target" || gz.gaze === "home";
    const tp = { x: look.x, y: look.y + (cellTarget ? 0.5 : 1.4), z: look.z };
    let rot = gazeRotation(bot.location, tp);
    // POLISH-ANIM-WORKGLANCE-01 (cycle1728, v0.5.19): owner break/place event edge -> brief glance (display only, real-machine check pending)
    try { if (!r.workglanceState) r.workglanceState = createWorkglanceState(); const ort = owner ? ownerRt.get(owner.id) : null; const evs = []; if (ort?.breakLoc && (ort.breakAt||0) > (r.workglanceSeenAt||0)) evs.push({ kind: "break", loc: ort.breakLoc, at: ort.breakAt }); if (ort?.placeLoc && (ort.placeAt||0) > (r.workglanceSeenAt||0)) evs.push({ kind: "place", loc: ort.placeLoc, at: ort.placeAt }); evs.sort((a,b)=>a.at-b.at); for (const ev of evs) { r.workglanceSeenAt = ev.at; const fired = noteWorkglance(r.workglanceState, { nowMs: Date.now(), selfPos: bot.location, eventPos: ev.loc, eventKind: ev.kind, selfYawDeg: rot ? rot.y : null, working: !!r.work, danger: !!((ctx?.danger?.safetyCount ?? 0) > 0), falling: r.selfFalling === true, inWater: !!bot.isInWater, sameDimension: (()=>{ try { return bot.dimension.id === owner.dimension.id; } catch { return false; } })() }); if (fired) r.lastWorkglance = { at: Date.now(), kind: ev.kind }; } } catch {}
    // POLISH-ANIM-CATCHSIGHT-01 (cycle2200): feeder — キューを全件 drain し辺を1回だけ消費する (遅れ発火防止)
    try { if (!r.catchsightState) r.catchsightState = createCatchsightState(); const pend = Array.isArray(r.catchsightPending) ? r.catchsightPending : []; r.catchsightPending = []; const now = Date.now(); const sup = catchsightSuppressInput(bot, owner, ctx, gz, r, now); for (const ev of pend) { if (!ev?.loc || now - (ev.at || 0) > 1500) continue; let sameDim = false; try { sameDim = !!owner && bot.dimension.id === owner.dimension.id; } catch {} if (!sameDim) continue; const gr = gazeRotation(bot.location, { x: ev.loc.x, y: ev.loc.y, z: ev.loc.z }); const relYaw = gr && rot ? ((gr.y - rot.y + 540) % 360) - 180 : null; const relPitch = gr && rot ? gr.x - rot.x : null; const d3 = dist(bot.location, ev.loc); const fired = noteCatchsight(r.catchsightState, { ownerTossedItem: true, itemDistance: d3, itemRelYawDeg: relYaw, itemRelPitchDeg: relPitch, ...sup, nowMs: now }, now); if (fired) r.lastCatchSight = { at: now, dist: d3, relYawDeg: relYaw }; } } catch {}
    // POLISH-ANIM-INSPECT-01 (cycle1003): 検分中はピッチへ見下ろしオフセットを重畳する (消費点はここ1箇所)
    if (rot && isInspectActive(r.inspectAnimAt, Date.now())) rot = { ...rot, x: applyInspectPitch(rot.x, Date.now() - r.inspectAnimAt) };
    if (rot && isNodActive(r.nodAnimAt, Date.now())) rot = { ...rot, x: applyNodPitch(rot.x, Date.now() - r.nodAnimAt) };
    if (rot && isRecallcheckActive(r.recallcheckAnimAt, Date.now())) rot = { ...rot, x: applyRecallcheckPitch(rot.x, Date.now() - r.recallcheckAnimAt) }; // POLISH-ANIM-RECALLCHECK-01 (cycle1238): 再召喚で荷物が戻った直後の手元確認 (表示層のみ・実機確認待ち)
    // POLISH-ANIM-SETTLE-01 feeder (cycle2058): lastAction の BREAK 成功 (seq変化) の辺でのみ発火記録 (表示層のみ・実機確認待ち)
    try { const la = r.lastAction; if (la && la.act === "BREAK" && la.ok && la.seq !== r.settleSeenSeq) { r.settleSeenSeq = la.seq; if (shouldSettle({ broke: true, suppressed: ((ctx?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || !!bot.isInWater, lastFiredMs: r.settleLastAt ?? null, nowMs: Date.now() })) { r.settleAnimAt = la.at || Date.now(); r.settleLastAt = r.settleAnimAt; r.lastSettle = { at: r.settleAnimAt, item: la.item || null }; } } } catch {}
    if (rot && isSettleActive(r.settleAnimAt, Date.now())) rot = { ...rot, x: applySettlePitch(rot.x, Date.now() - r.settleAnimAt) }; // POLISH-ANIM-SETTLE-01 (cycle2058): 重畳 (表示層のみ・実機確認待ち)
    // POLISH-ANIM-PLACESETTLE-01 feeder (cycle2248): lastAction の PLACE 成功 (seq変化) の辺でのみ発火記録 (表示層のみ・実機確認待ち)
    try { const la = r.lastAction; if (la && la.act === "PLACE" && la.ok && la.seq !== r.placesettleSeenSeq) { r.placesettleSeenSeq = la.seq; if (shouldPlacesettle({ placed: true, suppressed: ((ctx?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || !!bot.isInWater, lastFiredMs: r.placesettleLastAt ?? null, nowMs: Date.now() })) { r.placesettleAnimAt = la.at || Date.now(); r.placesettleLastAt = r.placesettleAnimAt; r.lastPlacesettle = { at: r.placesettleAnimAt, item: la.item || null }; } } } catch {}
    if (rot && isPlacesettleActive(r.placesettleAnimAt, Date.now())) rot = { ...rot, x: applyPlacesettlePitch(rot.x, Date.now() - r.placesettleAnimAt) }; // POLISH-ANIM-PLACESETTLE-01 (cycle2248): 重畳 (表示層のみ・実機確認待ち)
    // POLISH-ANIM-YIELD-01 feeder (cycle0153): 主人との対向接近を既存観測だけで組み立てる (新規走査は側方2セル×2段のみ)。lateralOffset は実座標へ流さず記録のみ、ヨー/ピッチだけ重畳 (表示層のみ・実機確認待ち)
    try { if (!r.combatendState) r.combatendState = createCombatEndState(); const nowC = Date.now(); const hurtNowC = !!(r.lastSelfHurtAt && r.lastSelfHurtAt !== r.combatendHurtSeen); if (hurtNowC) r.combatendHurtSeen = r.lastSelfHurtAt; let surfC = false; try { surfC = !!(r.surfacebreathState && sampleSurfacebreath(r.surfacebreathState, nowC).active); } catch {} const evC = noteCombatEnd(r.combatendState, { hostileCount: scan ? (scan.hostiles || []).length : undefined, hurtNow: hurtNowC, working: !!r.work, falling: r.selfFalling === true, inWaterSurfaced: surfC }, nowC); if (evC && evC.reason !== "not_confirmed" && evC.reason !== "still_in_combat") r.lastCombatEnd = { at: nowC, fired: !!evC.fired, reason: evC.reason }; } catch {} // POLISH-ANIM-COMBATEND-01 (cycle0224): feeder は既存走査 scan.hostiles のみ (新規走査なし、発火を戦闘判定へ逆流させない)
    try { if (!r.yieldState) r.yieldState = createYieldState(); const nowY = Date.now(); const dxY = owner.location.x - bot.location.x, dzY = owner.location.z - bot.location.z; const dHY = Math.hypot(dxY, dzY); const approachingY = Number.isFinite(r.yieldLastDist) ? dHY < r.yieldLastDist - 0.005 : false; r.yieldLastDist = dHY; let facingY = 0; try { const oy = owner.getRotation?.().y; const by = rot?.y; if (Number.isFinite(oy) && Number.isFinite(by)) facingY = Math.abs(((oy - by + 540) % 360) - 180); } catch {} let roomYL = false, roomYR = false; try { if (dHY > 0.01) { const ux = dxY / dHY, uz = dzY / dHY; const roomAt = (sx, sz) => { const fx = Math.floor(bot.location.x + sx), fy = Math.floor(bot.location.y), fz = Math.floor(bot.location.z + sz); const free = (b) => !b || (!solidOfTypeId(b.typeId) && !b.isLiquid); return free(bot.dimension.getBlock({ x: fx, y: fy, z: fz })) && free(bot.dimension.getBlock({ x: fx, y: fy + 1, z: fz })); }; roomYL = roomAt(-uz, ux); roomYR = roomAt(uz, -ux); } } catch {} const yEv = noteYield(r.yieldState, { ownerDist: dHY, facingDiffDeg: facingY, approaching: approachingY, roomLeft: roomYL, roomRight: roomYR, working: !!r.work, danger: ((ctx?.danger?.safetyCount ?? 0) > 0), falling: r.selfFalling === true, inWater: !!bot.isInWater }, nowY); if (yEv?.fired) r.lastYield = { at: nowY, side: yEv.side, reason: yEv.reason }; } catch {}
    // POLISH-ANIM-CRAFTSETTLE-01 feeder (cycle0141): lastAction の CRAFT/SMELT 成功 (seq変化) の辺でのみ発火記録 (表示層のみ・実機確認待ち)
    try { const la = r.lastAction; if (la && (la.act === "CRAFT" || la.act === "SMELT") && la.ok && la.seq !== r.craftsettleSeenSeq) { r.craftsettleSeenSeq = la.seq; if (shouldCraftsettle({ crafted: true, suppressed: ((ctx?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || !!bot.isInWater, lastFiredMs: r.craftsettleLastAt ?? null, nowMs: Date.now() })) { r.craftsettleAnimAt = la.at || Date.now(); r.craftsettleLastAt = r.craftsettleAnimAt; r.lastCraftsettle = { at: r.craftsettleAnimAt, item: la.item || null, act: la.act }; } } } catch {}
    if (rot && isCraftsettleActive(r.craftsettleAnimAt, Date.now())) rot = { ...rot, x: applyCraftsettlePitch(rot.x, Date.now() - r.craftsettleAnimAt) }; // POLISH-ANIM-CRAFTSETTLE-01 (cycle0141): 重畳 (表示層のみ・実機確認待ち)
    if (rot && isDeliverBowActive(r.deliverBowAt, Date.now())) rot = { ...rot, x: applyDeliverBowPitch(rot.x, Date.now() - r.deliverBowAt) }; // POLISH-ANIM-DELIVERBOW-01 (cycle0446): 手渡し成功直後の会釈 (表示層のみ・実機確認待ち)
    // POLISH-ANIM-STORESETTLE-01 feeder (cycle0505): lastAction の STORE 成功 (seq変化) の辺でのみ発火記録 (表示層のみ・実機確認待ち)
    try { const la = r.lastAction; if (la && la.act === "STORE" && la.ok && la.seq !== r.storesettleSeenSeq) { r.storesettleSeenSeq = la.seq; if (shouldStoresettle({ stored: true, suppressed: ((ctx?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || !!bot.isInWater, lastFiredMs: r.storesettleLastAt ?? null, nowMs: Date.now() })) { r.storesettleAnimAt = la.at || Date.now(); r.storesettleLastAt = r.storesettleAnimAt; r.lastStoresettle = { at: r.storesettleAnimAt, item: la.item || null }; } } } catch {}
    if (rot && isStoresettleActive(r.storesettleAnimAt, Date.now())) rot = { ...rot, x: applyStoresettlePitch(rot.x, Date.now() - r.storesettleAnimAt) }; // POLISH-ANIM-STORESETTLE-01 (cycle0505): 重畳 (表示層のみ・実機確認待ち)
    // POLISH-ANIM-NOSPACE-01 feeder (cycle0537): TAKE の INVENTORY_FULL (r.lastTake の at 変化) の辺でのみ発火 (表示層のみ・実機確認待ち)
    try { const lt = r.lastTake; if (lt && lt.act === "TAKE" && !lt.ok && lt.reason === "INVENTORY_FULL" && lt.at !== r.nospaceSeenAt) { r.nospaceSeenAt = lt.at; if (shouldNospace({ full: true, suppressed: ((ctx?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || !!bot.isInWater, lastFiredMs: r.nospaceLastAt ?? null, nowMs: Date.now() })) { r.nospaceAnimAt = lt.at || Date.now(); r.nospaceLastAt = r.nospaceAnimAt; r.lastNospace = { at: r.nospaceAnimAt, item: lt.item || null }; } } } catch {}
    if (rot && isNospaceActive(r.nospaceAnimAt, Date.now())) rot = { ...rot, y: applyNospaceYaw(rot.y, Date.now() - r.nospaceAnimAt) }; // POLISH-ANIM-NOSPACE-01 (cycle0537): ヨー重畳は最下位 (表示層のみ・実機確認待ち)
    // POLISH-ANIM-LOWCEILDUCK-01 feeder+重畳 (cycle0553): 頭上セル (足元+2) の固体観測は200ms間引きの1セルだけ (新規走査はこの1セルのみ)。沈みは r.lastLowCeilDuck 記録のみ (表示層のみ・実機確認待ち)
    try { if (!r.lowceilduckState) r.lowceilduckState = createLowCeilDuckState(); if (Date.now() - (r.lowceilCheckAt || 0) >= 200) { r.lowceilCheckAt = Date.now(); let low = null; try { const cb = bot.dimension.getBlock({ x: Math.floor(bot.location.x), y: Math.floor(bot.location.y) + 2, z: Math.floor(bot.location.z) }); low = cb ? solidOfTypeId(cb.typeId) : null; } catch { low = null; } r.lowceilduckState = noteLowCeilDuck(r.lowceilduckState, { lowCeil: low, suppressed: ((ctx?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || !!bot.isInWater, nowMs: Date.now() }); } if (rot) { const lcd = sampleLowCeilDuck(r.lowceilduckState, Date.now()); if (lcd.active) { rot = { ...rot, x: rot.x + lcd.pitchDeg }; r.lastLowCeilDuck = { at: Date.now(), sink: lcd.sink, blend: lcd.blend }; } } } catch {}
    // POLISH-ANIM-STOW-01 feeder (cycle0522): 作業セッション (BREAK/PLACE/CRAFT/SMELT成功の連なり) の終了の辺でのみ発火 (表示層のみ・実機確認待ち。腕は記録のみ)
    try { if (!r.stowState) r.stowState = createStowState(); const la = r.lastAction; if (la && la.ok && la.seq !== r.stowSeenSeq) { r.stowSeenSeq = la.seq; r.stowState = noteStowWork(r.stowState, { nowMs: la.at || Date.now(), kind: la.act, success: true }); } const supS = ((ctx?.danger?.safetyCount ?? 0) > 0) || r.selfFalling === true || !!bot.isInWater; const ovS = isSettleActive(r.settleAnimAt, Date.now()) || isPlacesettleActive(r.placesettleAnimAt, Date.now()) || isCraftsettleActive(r.craftsettleAnimAt, Date.now()) || isStoresettleActive(r.storesettleAnimAt, Date.now()); const tk = noteStowTick(r.stowState, { nowMs: Date.now(), workActive: !!(r.work || r.buildPlan || r.mission), suppressed: supS, overlayActive: ovS, toolTypeId: null }); r.stowState = tk.state; if (tk.fired) { r.stowAnimAt = Date.now(); r.lastStow = { atMs: r.stowAnimAt, toolTypeId: tk.toolTypeId, armPitchDeg: STOW_MAX_ARM_DEG }; } } catch {}
    if (rot && isStowActive(r.stowAnimAt, Date.now())) rot = { ...rot, x: applyStowPitch(rot.x, Date.now() - r.stowAnimAt) }; // POLISH-ANIM-STOW-01 (cycle0522): 重畳は最下位 (表示層のみ・実機確認待ち)
    if (rot && isLevelupNodActive(r.levelupnodAnimAt, Date.now()) && !isFlinchActive(r.flinchAnimAt, Date.now()) && !isNodActive(r.nodAnimAt, Date.now())) rot = { ...rot, x: applyLevelupNodPitch(rot.x, Date.now() - r.levelupnodAnimAt) }; // POLISH-ANIM-LEVELUPNOD-01 (cyc2122): 最下位重畳 (表示層のみ・実機確認待ち)
    if (rot && r.snowtreadState) { try { const so = snowtreadCurrentOffset(r.snowtreadState); if (so.active) rot = { ...rot, x: applySnowtreadPitch(rot.x, r.snowtreadState.phase) }; } catch {} } // POLISH-ANIM-SNOWTREAD-01 (cycle2333): 重畳 (表示層のみ・実機確認待ち)
    if (rot && isFlinchActive(r.flinchAnimAt, Date.now())) rot = { ...rot, x: applyFlinchPitch(rot.x, Date.now() - r.flinchAnimAt) }; // POLISH-ANIM-FLINCH-01 (cycle1051)
    // POLISH-ANIM-ENDERAVERT-01 (cycle1940): feeder は既存走査 scan.hostiles から最寄りエンダーマンを取る (新規走査なし)。重畳は FLINCH の直下 (表示層のみ・実機確認待ち)
    if (rot) { try { if (!r.enderavertState) r.enderavertState = createEnderavertState(); const em = (scan?.hostiles || []).filter((x) => x.typeId === "minecraft:enderman" && scan?.losIds?.has(x.id)).sort((a, b) => dist(bot.location, a.location) - dist(bot.location, b.location))[0] || null; const base = { falling: r.selfFalling === true, inWater: !!bot.isInWater, inCombat: gz.gaze === "danger" || gz.gaze === "danger_then_owner", otherOverlayActive: isFlinchActive(r.flinchAnimAt, Date.now()) }; let smp = { hasTarget: false, ...base }; if (em) { const gr = gazeRotation(bot.location, { x: em.location.x, y: em.location.y + 1.4, z: em.location.z }); let ry = ((gr.y - rot.y + 540) % 360) - 180; smp = { hasTarget: true, dist: dist(bot.location, em.location), relYawDeg: ry, ...base }; } const ev = noteEnderavert(r.enderavertState, smp, Date.now()); if (ev && (ev.entered || ev.exited)) r.lastEnderAvert = { at: Date.now(), entered: !!ev.entered, exited: !!ev.exited, reason: ev.reason || null }; const ea = sampleEnderavert(r.enderavertState, Date.now()); if (ea.active) rot = { ...rot, y: rot.y + ea.gazeYawOffsetDeg, x: rot.x + ea.gazePitchDeg }; } catch {} }
    if (rot && isSkyglanceActive(r.skyglanceAt, Date.now())) rot = { ...rot, x: applySkyglancePitch(rot.x, Date.now() - r.skyglanceAt) }; // POLISH-ANIM-SKYGLANCE-01 (cycle1133): 最下位優先で重畳
    if (rot && isTossActive(r.tossAnimAt, Date.now())) rot = { ...rot, x: applyTossPitch(rot.x, Date.now() - r.tossAnimAt) }; // POLISH-ANIM-TOSS-01 (cycle1400): 視線連動のみ live、腕ピッチは r.lastToss 記録 (RP配線は実機確認待ち)
    if (rot && isSummonScanActive(r.summonScanAt, Date.now())) rot = { ...rot, y: applySummonScanYaw(rot.y, Date.now() - r.summonScanAt) }; // POLISH-ANIM-SUMMONSCAN-01 (cycle1110): ヨー重畳は末尾1箇所のみ
    if (rot && isLookbackActive(r.lookbackAnimAt, Date.now())) { const oyaw = Math.atan2(-(owner.location.x - bot.location.x), owner.location.z - bot.location.z) * 180 / Math.PI; rot = { ...rot, y: applyLookbackYaw(rot.y, oyaw, Date.now() - r.lookbackAnimAt) }; } // POLISH-ANIM-LOOKBACK-01 (cycle1153): ヨー重畳の末尾 (表示層のみ)
    if (rot && isDryoffActive(r.dryoffAt, Date.now())) rot = { ...rot, y: applyDryoffYaw(rot.y, Date.now() - r.dryoffAt) }; // POLISH-ANIM-DRYOFF-01 (cycle1322): ヨー重畳の最下位 (表示層のみ)
    if (rot && r.heedState) { const hs = sampleHeed(r.heedState, Date.now()); if (hs.active) rot = { ...rot, y: rot.y + hs.gazeYawOffsetDeg, x: rot.x + hs.gazePitchDeg }; } // POLISH-ANIM-HEED-01 (cycle1443): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.thresholdState) { const ts = sampleThreshold(r.thresholdState, Date.now()); if (ts.active) rot = { ...rot, x: rot.x + ts.gazePitchDeg }; } // POLISH-ANIM-THRESHOLD-01 (cycle1503): ピッチ重畳 (表示層のみ・実機確認待ち)
    if (rot && r.edgepeekState) { const es = sampleEdgepeek(r.edgepeekState, Date.now()); if (es.active) rot = { ...rot, x: rot.x + es.gazePitchDeg }; } // POLISH-ANIM-EDGEPEEK-01 (cycle1518): ピッチ重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.icebalanceState) { const isb = sampleIcebalance(r.icebalanceState, Date.now()); if (isb.active) rot = { ...rot, x: rot.x + isb.gazePitchDeg }; }
    if (rot && r.stepupState) { const sub = sampleStepup(r.stepupState, Date.now()); if (sub.active) rot = { ...rot, x: rot.x + sub.gazePitchDeg }; } if (rot && r.portalsteadyState && isPortalsteadyActive(r.portalsteadyState, Date.now())) { const po = portalsteadyOffsetsAt(r.portalsteadyState.startedAtMs, Date.now()); rot = { ...rot, x: rot.x + po.gazePitchDeg, y: rot.y + po.yawSwayDeg }; } if (rot && r.surfacebreathState) { const sb = sampleSurfacebreath(r.surfacebreathState, Date.now()); if (sb.active) rot = { ...rot, x: applySurfacebreathPitch(rot.x, Date.now() - r.surfacebreathState.startedAtMs) }; } if (rot && r.workglanceState) { const wg = sampleWorkglance(r.workglanceState, Date.now()); if (wg.active) rot = { ...rot, y: rot.y + wg.gazeYawOffsetDeg, x: rot.x + wg.gazePitchDeg }; } // WORKGLANCE-01 (cycle1728): lowest-priority overlay (display only) // SURFACEBREATH overlay (clamped) // POLISH-ANIM-PORTALSTEADY-01 (cycle1640): 重畳の最下位 (表示層のみ・実機確認待ち) // POLISH-ANIM-STEPUP-01 (cycle1603): ピッチ重畳の最下位 (icebalance の後ろ。表示層のみ・実機確認待ち) // POLISH-ANIM-ICEBALANCE-01 (cycle1543): ピッチ重畳の最下位 (edgepeek の後ろ。表示層のみ・実機確認待ち)
    if (rot && r.toolcheckSample?.active) rot = { ...rot, x: rot.x + r.toolcheckSample.gazePitchDeg, y: rot.y + r.toolcheckSample.gazeYawDeg }; // POLISH-ANIM-TOOLCHECK-01 (cycle1807): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.warmhandsState) { try { const wh = sampleWarmhands(r.warmhandsState, Date.now()); if (wh.active) { rot = { ...rot, x: rot.x + wh.pitchDeg }; r.lastWarmhands = { at: Date.now(), pitchDeg: wh.pitchDeg, armPitchDeg: wh.armPitchDeg }; } } catch {} } // POLISH-ANIM-WARMHANDS-01 (cycle0740): 重畳の最下位 (表示層のみ・実機確認待ち。腕は記録のみ)
    if (rot && r.loadpostureState) { const lp = sampleLoadPosture(r.loadpostureState, Date.now()); if (lp.active) rot = { ...rot, x: rot.x + lp.pitchDeg }; } // POLISH-ANIM-LOADPOSTURE-01 (cycle1832): ピッチ重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.partnercheckState) { const pc = partnerCheckOffset(r.partnercheckState, Date.now()); if (pc.active) rot = { ...rot, y: rot.y + pc.yawDeg, x: rot.x + pc.pitchDeg }; } if (rot && r.ownerreturnState) { const orc = ownerReturnOffset(r.ownerreturnState, Date.now()); if (orc.active) rot = { ...rot, y: rot.y + orc.yawDeg, x: rot.x + orc.pitchDeg }; } // POLISH-ANIM-OWNERRETURN-01 (cycle1923): 重畳の最下位 (表示層のみ・実機確認待ち) // POLISH-ANIM-PARTNERCHECK-01 (cycle1850): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.musicnodState) { const mn = sampleMusicnod(r.musicnodState, Date.now()); if (mn.active) rot = { ...rot, x: rot.x + mn.gazePitchDeg }; } // POLISH-ANIM-MUSICNOD-01 (cycle2006): 重畳の最下位 (表示層のみ・実機確認待ち、近傍滞在が代理条件)
    if (rot && r.stairlookState) { const sp = stairLookPitch(r.stairlookState, Date.now()); if (sp) rot = { ...rot, x: rot.x + sp }; } // POLISH-ANIM-STAIRSLOOK-01 (cycle1514): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.orderlookState) { const ol = sampleOrderLook(r.orderlookState, Date.now()); if (ol.active) rot = { ...rot, x: rot.x + ol.pitchDeg }; } // POLISH-ANIM-ORDERLOOK-01: 重畳の最下位 (表示層のみ・実機確認待ち)。0-E1 の 2tick 視線で 850ms の頷きが複数回サンプリングされる
    if (rot && r.homebowState) { const hb2 = sampleHomebow(r.homebowState, Date.now()); if (hb2.active) rot = { ...rot, x: rot.x + hb2.pitchDeg }; } // POLISH-ANIM-HOMEBOW-01 (cyc1908): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.idleState) { const idl = sampleIdle(r.idleState, Date.now()); if (idl.active) rot = { ...rot, y: rot.y + idl.gazeYawRelDeg, x: rot.x + idl.gazePitchDeg }; } // POLISH-ANIM-IDLE-01 (cycle2020): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.lookleadSample && (r.lookleadSample.active || r.lookleadSample.completed) && Date.now() - (r.lookleadSampleAt || 0) < 200) rot = { ...rot, y: rot.y + r.lookleadSample.yawDeltaDeg, x: rot.x + r.lookleadSample.pitchDeltaDeg }; // POLISH-ANIM-LOOKLEAD-01 (cycle2036): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.catchsightState) { const cs = sampleCatchsight(r.catchsightState, Date.now(), catchsightSuppressInput(bot, owner, ctx, gz, r, Date.now())); if (cs.active) rot = { ...rot, y: rot.y + cs.yawDeg, x: rot.x + cs.pitchDeg }; } // POLISH-ANIM-CATCHSIGHT-01 (cycle2200): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.rainshelterState) { const rs = sampleRainShelter(r.rainshelterState, Date.now()); if (rs.active) rot = { ...rot, y: rot.y + rs.gazeYawOffsetDeg, x: rot.x + rs.gazePitchDeg }; } // POLISH-ANIM-RAINSHELTER-01 (cycle2231): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.wakestretchState) { try { const wk = wakestretchCurrent(r.wakestretchState, Date.now()); if (wk.active) rot = { ...rot, y: rot.y + wk.yawDeg, x: applyWakestretchPitch(rot.x, Date.now() - (r.wakestretchState.startedAtMs || Date.now())) }; } catch {} }
    if (rot && r.ownerfalltrackState) { try { const oft = ownerfalltrackCurrent(r.ownerfalltrackState, r.ownerfalltrackSample || {}, Date.now()); if (oft.active || oft.pitchDeg || oft.yawOffsetDeg) rot = { ...rot, y: rot.y + (oft.yawOffsetDeg || 0), x: rot.x + (oft.pitchDeg || 0) }; } catch {} } // POLISH-ANIM-OWNERFALLTRACK-01 (cycle0033): lowest overlay (display only) // POLISH-ANIM-WAKESTRETCH-01 (cycle0005): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.falllandState) { try { const fl = falllandCurrent(r.falllandState, Date.now()); if (fl.active) { rot = { ...rot, x: rot.x + fl.pitchDeg }; if (fl.mode === "land") r.lastFallLand = { ...(r.lastFallLand || {}), at: Date.now(), mode: "land", landTier: fl.landTier, sink: fl.sink }; } } catch {} } // POLISH-ANIM-FALLLAND-01 (cycle0057): 重畳の最下位 (表示層のみ・実機確認待ち。sink は RP 受け口が無い間は記録のみ)
    if (rot && r.falllandState) { try { const fl2 = falllandCurrent(r.falllandState, Date.now()); if (fl2.active && fl2.mode === "land") { if (!r.land02State) r.land02State = createLandEnvState(); let cat02 = null; try { const gb2 = bot.dimension.getBlock({ x: Math.floor(bot.location.x), y: Math.floor(bot.location.y) - 1, z: Math.floor(bot.location.z) }); if (gb2) cat02 = materialOfTypeId(gb2.typeId); } catch {} const adj02 = noteLandEnv(r.land02State, { tier: fl2.landTier, category: cat02, nowMs: Date.now() }); if (adj02) r.lastLand02 = { at: Date.now(), tier: adj02.tier, cls: adj02.cls, known: adj02.known, sink: adj02.sink, pitchDeg: adj02.pitchDeg, durationMs: adj02.durationMs }; } } catch {} } // POLISH-ANIM-LAND-02 (cycle0252): 着地の環境差は記録のみ (表示への適用は FALLLAND との二重適用を避けるため次段・実機確認待ち)
    if (rot && r.routecheckState) { try { const rc2 = sampleRoutecheck(r.routecheckState, Date.now()); if (rc2.active) rot = { ...rot, x: rot.x + rc2.gazePitchDeg }; } catch {} } // POLISH-ANIM-ROUTECHECK-01 (cycle0117): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.yieldState) { try { const ys = sampleYield(r.yieldState, Date.now()); if (ys.active) rot = { ...rot, y: rot.y + ys.yawDeg, x: rot.x + ys.gazePitchDeg }; } catch {} } // POLISH-ANIM-YIELD-01 (cycle0153): 重畳の最下位 (表示層のみ・実機確認待ち。lateralOffset は実座標へ流さない)
    if (rot && r.combatendState) { try { const ce = sampleCombatEnd(r.combatendState, Date.now()); if (ce.active) { rot = { ...rot, x: rot.x + ce.pitchDeg }; r.lastCombatEnd = { ...(r.lastCombatEnd || {}), armPitchDeg: ce.armPitchDeg }; } } catch {} } // POLISH-ANIM-COMBATEND-01 (cycle0224): 重畳の最下位 (表示層のみ・実機確認待ち。腕ピッチは記録のみ)
    if (rot && r.horizonState) { try { const ho = horizonCurrentOffset(r.horizonState, Date.now(), rot.y, null); if (ho.active) rot = { ...rot, x: rot.x + ho.pitchDeg }; } catch {} } // POLISH-ANIM-HORIZONGLANCE-01 (cycle0320): pitch-only stage1 (sun yaw unverified), lowest overlay (display only, real-machine check pending)
    if (rot && r.fullmoonState) { try { const fm = fullMoonCurrentOffset(r.fullmoonState, Date.now()); if (fm.active) rot = { ...rot, x: Math.min(75, Math.max(-60, rot.x + fm.pitchDeg)) }; } catch {} } // POLISH-ANIM-FULLMOONGAZE-01 (v0.5.80): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.doubletakeState) { try { const dt2 = sampleDoubletake(r.doubletakeState, Date.now()); if (dt2.active) rot = { ...rot, y: rot.y + dt2.yawDeg, x: rot.x + dt2.pitchDeg }; } catch {} } // POLISH-ANIM-DOUBLETAKE-01 (cycle0403): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.darkentryState && darkEntryActive(r.darkentryState, Date.now())) { try { const deo = darkEntryOffset(Date.now() - r.darkentryState.activeFromMs); if (deo) rot = { ...rot, y: rot.y + deo.yawDeg, x: Math.min(75, Math.max(-60, rot.x + deo.pitchDeg)) }; } catch {} } // POLISH-ANIM-DARKENTRY-01 (cycle0423): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.nightwatchState) { try { const nw = sampleNightwatch(r.nightwatchState, Date.now()); if (nw.active) rot = { ...rot, y: rot.y + nw.yawDeg, x: applyNightwatchPitch(rot.x, Date.now() - (r.nightwatchState.startedAtMs || Date.now())) }; } catch {} } // POLISH-ANIM-NIGHTWATCH-01 (cycle0340): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.xpglanceState) { try { const xs = sampleXpGlance(r.xpglanceState, Date.now()); if (xs.active) { const bl = blendXpGlanceGaze({ yawDeg: rot.y, pitchDeg: rot.x }, xs); if (bl) rot = { ...rot, y: bl.yawDeg, x: bl.pitchDeg }; } } catch {} } // POLISH-ANIM-XPGLANCE-01 (cycle0628): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.villagergreetState) { try { const vg = sampleVillagergreet(r.villagergreetState, Date.now()); if (vg.active) rot = { ...rot, y: rot.y + vg.yawDeg, x: rot.x + vg.pitchDeg }; } catch {} } // POLISH-ANIM-VILLAGERGREET-01 (cycle0855): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.orespotState) { try { const os2 = sampleOreSpot(r.orespotState, Date.now()); if (os2.active) rot = { ...rot, y: rot.y + os2.yawDeg, x: rot.x + os2.pitchDeg }; } catch {} } // POLISH-ANIM-ORESPOT-01 (cycle0832): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.homesightState) { try { const hs2 = sampleHomesight(r.homesightState, Date.now()); if (hs2.active) rot = { ...rot, x: rot.x + hs2.pitchDeg }; } catch {} } // POLISH-ANIM-HOMESIGHT-01 (cycle0900): 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.sleepwatchState) { try { const sw2 = sampleSleepwatch(r.sleepwatchState, Date.now()); if (sw2.active) { let yawPull = 0; try { if (owner) { const gr = gazeRotation(bot.location, { x: owner.location.x, y: owner.location.y + 1.4, z: owner.location.z }); yawPull = sleepwatchYawPullDeg(rot.y, gr?.y); } } catch {} rot = { ...rot, y: rot.y + yawPull, x: rot.x + sw2.pitchDeg }; } } catch {} } // POLISH-ANIM-SLEEPWATCH-01 (cycle0910): 重畳の最下位 (表示層のみ・実機確認待ち。体は回さない)
    if (rot && r.mountglanceState) { try { const mg2 = sampleMountglance(r.mountglanceState, Date.now()); if (mg2.active) { let yawPull = 0; try { if (owner) { const gr = gazeRotation(bot.location, { x: owner.location.x, y: owner.location.y + 1.4, z: owner.location.z }); yawPull = mountglanceYawPullDeg(rot.y, gr?.y); } } catch {} rot = { ...rot, y: rot.y + yawPull, x: rot.x + mg2.pitchDeg }; } } catch {} } // POLISH-ANIM-MOUNTGLANCE-01 (cycle0936): 重畳の最下位 (表示層のみ・実機確認待ち。体は回さない)
    if (rot && r.wakegreetState) { try { const wg2 = sampleWakegreet(r.wakegreetState, Date.now()); if (wg2.active) { let yawPull = 0; try { if (owner) { const gr = gazeRotation(bot.location, { x: owner.location.x, y: owner.location.y + 1.4, z: owner.location.z }); yawPull = wakegreetYawPullDeg(rot.y, gr?.y); } } catch {} rot = { ...rot, y: rot.y + yawPull, x: rot.x + wg2.pitchDeg }; } } catch {} } // POLISH-ANIM-WAKEGREET-01 (cyc1939): 重畳の最下位 (表示層のみ・実機確認待ち。体は回さない)
    if (rot && r.shiverState) { try { const nowS = Date.now(); if (isShiverActive(r.shiverState.startedAtMs, nowS)) rot = { ...rot, y: applyShiverYaw(rot.y, nowS - r.shiverState.startedAtMs) }; } catch {} } // POLISH-ANIM-SHIVER-01 (cyc2355): ヨー重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && r.lastEatGlance) { try { rot = { ...rot, x: applyEatGlancePitch(rot.x, Date.now() - r.lastEatGlance.at, r.lastEatGlance.kind) }; } catch {} } // POLISH-ANIM-EATGLANCE-01: 重畳の最下位 (表示層のみ・実機確認待ち)
    if (rot && Number.isFinite(r.moveYaw) && Date.now() - (r.moveAt || 0) < 300) { let curY = 0; try { curY = bot.getRotation()?.y || 0; } catch {} rot = { x: Math.max(-25, Math.min(25, rot.x)), y: (r.holdFacing && Date.now() - r.holdFacing.at < 300) ? r.holdFacing.yaw : clampYawStep(curY, r.moveYaw, 30) }; } /* v0.5.335: 道具を身体へ貸している間 (掘る・殴る) は身体の向きへ制限なしで合わせる */ // ROT-SINGLE-WRITER-01 (v0.5.268): 移動中は体を進行方向へ (ピッチの glance は ±25° まで残す)。この後の見回し上書きは従来どおり優先する
    if (rot && r.lookSweepNow?.length && !(gz.gaze === "danger" || gz.gaze === "danger_then_owner") && !(r.holdFacing && Date.now() - r.holdFacing.at < 300)) { const d = r.lookSweepNow.shift(); if (d && Number.isFinite(d.yawDeg)) rot = { x: d.pitchDeg, y: d.yawDeg }; if (!r.lookSweepNow.length) r.lookSweepNow = null; } // FOV第2単位 (cyc2492) + SURVEY-LOOKMASK-SWEEP-HALFSTEP-STARVE-01 是正 (cyc2644): 返された方向は先頭から1件ずつ全て実際に向く (末尾だけ適用すると各ペア先頭方向が一度も向かれず lookMask が半分で固定する)。pitchDeg は setRotation x 空間で直接使う
    if (rot) { try { bot.setRotation(rot); } catch {} }
  }
  if (gz.say && !r.gazeReplayCall && Math.random() < 0.4) sayAmbient(owner, bot, gz.say); // 0-E1: 視線再適用 (2tick) では環境発話を繰り返さない
}

// 名札の状態表示: 「今何をしているか／何をしようとしているか」を頭上に1行で出す（TANAKA指示）
const GOAL_TAG = {
  rest_recover: "休憩中", guard_owner: "警戒中", pickup_drops: "回収に向かっています",
  deposit_at_home: "入庫に向かっています", deliver_to_owner: "お届けに向かっています",
  return_home: "帰還中", place_torch_dark: "松明を置いています", farm_crops: "収穫に向かっています",
  mine_ore: "採掘に向かっています", gather_wood: "伐採に向かっています", gather_stone: "採石に向かっています",
  follow_owner: "追従中", explore_nearby: "周囲を確認中", idle_near_owner: "そばにいます",
};
function statusTagOf(bot, r, effAct) { if (r.recoveryStatus && !r.mission && !r.longtask && Date.now() < r.recoveryStatus.until) return r.recoveryStatus.text;
  if (r.structureRun) { const { label, phase } = r.structureRun; if (r.structureBoat) return "ボートで探索中"; if (phase === "interior") return "構造物の中を調べています"; if (phase === "portal") return "ポータルを探しています"; if (phase === "gateway") return "エンドゲートウェイを探しています"; return phase === "return" ? "探索から帰還中" : phase === "guide" ? `${label}へ案内中` : `${label}を探索中`; } if (r.longtask) {
    const lt = r.longtask;
    if (lt.phase === "deliver") return `${lt.name}をお届け中`;
    const leg = lt.legs[lt.legIdx];
    return `自律作業中：${lt.name}（${leg ? legLabel(leg, lname) : "仕上げ中"}）`;
  }
  if (r.mission) {
    const s = missionSummary(r.mission);
    if (s) {
      if (s.status === "suspended") return `指示を保留中：${nameOfItem(s.target)}`;
      const cs = s.currentStep;
      if (cs) {
        if (cs.type === "gather_block") return `${nameOfItem(cs.target || s.target)}を集めています ${cs.have}/${cs.need}`;
        if (cs.type === "hunt_entity") return `${nameOfItem(cs.target || s.target)}を狩っています ${cs.have}/${cs.need}`;
        if (cs.type === "side_collect") return `寄り道中：${nameOfItem(cs.target || s.target)} ${cs.have}/${cs.need}`;
        if (cs.type === "goto_area") { const a = cs.target; return (a && typeof a === "object" && Number.isFinite(a.x)) ? `座標（${a.x}, ${a.y}, ${a.z}）へ向かっています` : `${nameOfItem(s.target)}を探しに向かっています`; }
        if (cs.type === "return") return "戻っています";
        if (cs.type === "deliver") return `${nameOfItem(s.target)}をお届け中`;
        if (cs.type === "report") return "報告の準備中";
      }
      return `指示対応中：${nameOfItem(s.target)}（${s.stepsDone}/${s.stepsTotal}段階）`;
    }
  }
  if (r.buildPlan) return r.buildPlan.stage === "gather" ? `建築の材料集め中：${r.buildPlan.name}` : `建築中：${r.buildPlan.name}（${r.buildPlan.placed || 0}箇所）`;
  if (r.work) {
    const t = r.work.typeId || "";
    return CROP_DROPS[t] ? "収穫中" : (t.includes("_log") || t.includes("_wood") || (t.endsWith("_stem") && /(crimson|warped)/.test(t))) ? "伐採中" : "採掘中";
  }
  const actLabel = effAct ? (ACT_LABEL[effAct] || "") : "";
  const passive = !actLabel || effAct === "follow" || effAct === "follow_close" || effAct === "follow_high" || effAct === "idle_hover" || effAct === "stay_anchor";
  if (passive && r.goal && GOAL_TAG[r.goal]) return GOAL_TAG[r.goal]; // 受動時はプランナーの狙い（考えていること）を見せる
  if (actLabel) return actLabel;
  if (r.goal && GOAL_TAG[r.goal]) return GOAL_TAG[r.goal];
  return "";
}
function setTag(bot, r, text) {
  const tag = text ? `リゼ §7${text}` : "リゼ";
  if (r.lastTag === tag) return;
  r.lastTag = tag;
  try { bot.nameTag = tag; } catch {}
}

// 脳（ループは10tick間隔、偶奇で半分ずつ処理するため各Botの思考は実効20tick=1秒ごと。v0.4.56 コメント是正）
system.runInterval(() => {
  let idx = 0;
  for (const p of world.getAllPlayers()) {
    if (bodies.isBody(p)) continue; // v0.4.70: リゼの体 (模擬プレイヤー) は持ち主ではない
    const bot = findBotEntity(p.id); if (!bot) continue;
    if ((tick + idx++ * 3) % 2 !== 0) continue;
    const r = rt(bot);
    r.excavationMove = null; r.caveReturnMove = false; r.woodReachMove = false; r.oreBranchOnly = false;
    const { ctx, scan } = buildContext(bot, p);
    r.lastCtx = ctx;
    // TAKEBAN-RELEASE-MISSIONGATED-01 (cyc2391 A13 確定, cyc2406 統合): 早期解除は従来 tickMission の active ゲート内にしか無く、ミッション外で付いた ban は在庫が空いても最大60秒残った。本体ループの常時経路 (buildContext 直後・在庫は同一 ctx) へ移設し、ミッション有無に無関係に評価する。条件 (inv 読めて満杯でない) は従来どおり。
    try { if (r.takeBan) { pruneTakeBans(r.takeBan, Date.now()); if (ctx?.inv && !ctx.inv.full) clearAllTakeBans(r.takeBan); } } catch {}
    try { tickEndgoalShadow(bot, r, ctx); } catch {} // ENDGOAL W-A C1 (cyc2363): shadow 駆動 (オンライン経路)
    const { move, speech } = decide(ctx);
    if (speech) {
      const cat = ACT_LINE_CATEGORY[speech.act];
      const isEvent = (speech.p >= 600 && speech.act !== "celebrate") || speech.act === "use_heal_item";
      if (speech.say) { if (isEvent) say(p, bot, speech.say); else sayAmbient(p, bot, speech.say); }
      else if (cat) { if (isEvent) sayFromCategory(p, bot, cat); else sayFromCategoryAmbient(p, bot, cat); }
    }
    const mode = dp(bot, "cb_mode", "follow");
    // 仲裁（挙動ベンチのドライバと同一仕様）:
    // ミッション中は directive が基本行動。安全割り込みは生命危機系（flee/rest_at_home・p>=900）のみ。
    // hostiles='ignore' の間は guard/zap/flee を selfHp>=0.25 の範囲で抑止する。
    let consumed = tickTaskDialog(bot, p, r, ctx, move);
    // RR-05 (cycle1303): 通常ミッション (longtask 無し) の cannot_recover suspended にも再開の担い手を持たせる
    if (!r.longtask && r.mission && r.mission.status === "suspended" && (r.mission.suspendReason === "cannot_recover" || r.mission.suspendReason === "inv_unreadable")) {
      const sres = tickSuspendedResume(bot, r);
      if (sres === "waiting") consumed = true;
      else if (sres === "expired") { foldGatherBuildPlan(bot, p, r, "suspend_expired", r.mission); say(p, bot, `体力が回復しなかったため、指示を中断しました`, true); r.mission = null; clearPlanRecords(r); clearPendingTool(bot, r); clearPendingGearSet(bot, r); persistMission(bot, r, true); consumed = true; }
    }
    // cycle0606 PLAIN-SUSPEND-NOEXIT: 単発 suspended 6理由の期限型出口 (別担い手 tickPlainSuspendExpiry、10分で終了掃除)
    if (!consumed && !r.longtask && r.mission && r.mission.status === "suspended") {
      const pres = (typeof retryHuntReturn === "function" && retryHuntReturn(bot, p, r)) || tickPlainRetry(bot, r) || tickPlainSuspendExpiry(bot, r); // PERSIST-01: やり直しが先、期限出口は従来どおり
      // waiting は消費しない (保留中も通常行動を妨げない。従来の suspended 単発の振る舞いを維持)
      if (pres === "resumed") { try { say(p, bot, `もう一度、場所を変えて探してみます (${r.mission.plainRetries}/${PLAIN_RETRY_MAX})`, true); } catch {} }
      if (pres === "expired") { const rsn = r.mission.suspendReason; say(p, bot, `保留が長引いたため、指示を中断しました。${SUSPEND_JP[rsn] || "進めなくなりました"}`, true); noteFail(bot, "mission:plain_suspend_expired", new Error(rsn || "")); r.mission = null; clearPlanRecords(r); clearPendingTool(bot, r); clearPendingGearSet(bot, r); persistMission(bot, r, true); consumed = true; }
    }
    // キュー0副次 R1 (cycle1421): 単発ミッションの toolNeed は昇格接続が消費の入口になる (実装は tickLongTask 内の1か所のまま)
    if (!consumed && !r.longtask && r.toolNeed && tickToolPrepPromote(bot, p, r)) consumed = true;
    tickConditionWindow(bot, p, r, ctx); // R-C2-4 (cyc2380): window 終了監視は mission 稼働中にも評価する (保留側ガードの外)
    if (!consumed && tickPendingCondition(bot, p, r, ctx)) consumed = true; if (!consumed && r.whAfterCraft && typeof tickWarehouseAfterCraft === "function" && tickWarehouseAfterCraft(bot, p, r)) consumed = true; if (r.capStall && typeof tickCapStall === "function") { try { if (tickCapStall(bot, p, r)) consumed = true; } catch {} } /* v0.5.325 §3 */ // WH-AUTO-01: チェストを作り終えたら置いて整理し直す // 0-C2 読み手 (cycle1337): 条件成立で保留注文を開始する
    let liqEsc = false; try { if (!r.structureBoat && !r.structureRun?.landing) liqEsc = tickLiquidEscape(bot, p, r); if (!liqEsc && typeof redirectFailedReturn === "function") liqEsc = redirectFailedReturn(bot, p, r); if (typeof consumeRecoveryTerminal === "function" && consumeRecoveryTerminal(bot, p, r)) consumed = true; if (r.waterExit || r.returnDetourMoving) consumed = liqEsc || consumed; } catch {} // LIQUID-STAND-ESCAPE-01
    if (!liqEsc && (r.tunnelExiting || r.digUp?.why === "exit_hold") && r.longtask && typeof tickOreLegBudget === "function" && tickOreLegBudget(bot, p, r, r.longtask, true)) consumed = true; if (!liqEsc && r.longtask && typeof tickToolPreparationDeadline === "function" && tickToolPreparationDeadline(bot, p, r, r.longtask)) consumed = true; if (!liqEsc && !r.tunnelExiting && r.digUp?.why !== "exit_hold" && r.longtask && tickLongTask(bot, p, r, ctx)) consumed = true; else if (!liqEsc && (r.tunnelExiting || r.digUp?.why === "exit_hold") && r.longtask && typeof ltRunDuringExit === "function" && ltRunDuringExit(bot, p, r, ctx)) consumed = true;
    if (!liqEsc && !consumed && tickSustainDescent(bot, p, r, ctx)) consumed = true; // フェーズ4 単位2-b: 持続採掘の降下駆動 (mission/longtask 稼働中は decide 側で譲るため、ここでは consumed のみを見る)
    if (!liqEsc && !consumed && r.sustain?.phase === "at_depth" && tickSustainBranch(bot, p, r, ctx)) consumed = true; // フェーズ4 単位2-c2b: ブランチ幾何の駆動接続 (形B)。降下が手を離した at_depth でのみ幾何駆動へ渡す
    if (!liqEsc && !consumed && r.sustain?.kind === "pit" && tickSustainPit(bot, p, r, ctx)) consumed = true; // SUSTAIN-PIT-01 (v0.5.303): 露天掘りの駆動
    if (!consumed && r.buildPlan && r.buildPlan.stage === "gather" && !r.buildPlan.userHold && tickGatherNoProgress(bot, p, r)) consumed = true; // GATHER-NOEXIT: suspended でも評価されるよう active ゲートの外・前
    if (r.mission && r.mission.status === "active" && !r.mission.userHold && !r.longtask?.userHold && !r.longtask?.waitForStock && !r.longtask?.supplyRun && !r.buildPlan?.userHold) {
      const hm = r.mission.order.constraints.hostiles;
      const suppressed = hm === "ignore" && move && ["guard", "zap", "flee"].includes(move.act) && ctx.self.hpPct >= 0.25;
      const interrupt = move && (move.p || 0) >= 900 && LIFE_CRITICAL_ACTS.has(move.act) && !suppressed;
      if (!interrupt && !liqEsc && !r.tunnelExiting && r.digUp?.why !== "exit_hold") consumed = tickMission(bot, p, ctx, scan);
    }
    if (!liqEsc && (r.tunnelExiting || r.digUp?.why === "exit_hold")) consumed = true; if (liqEsc) { consumed = true; if (r.liquidEscape?.dest) { r.excavationMove = null; r.target = { ...r.liquidEscape.dest }; } } // LIQUID-STAND-ESCAPE-01: 退避中は退避先へ固定
if (!consumed && (r.buildPlan?.userHold || r.mission?.userHold) && !safetyDanger(ctx)) { r.target = { ...bot.location }; consumed = true; } if (!consumed && r.buildPlan && r.buildPlan.stage === "build" && !r.buildPlan.userHold) consumed = tickBuild(bot, p, r, ctx); if (r.structureRun && (!consumed || advisorBusy(r) || r.advisorRun || r.returnLatch)) { if (tickStructureExploration(bot, p, r, ctx)) consumed = true; }
    try { if (typeof tickAffect === "function") tickAffect(bot, p, r, ctx, scan); } catch {} if (!consumed && typeof tickAdvisorAction === "function") { try { if (tickAdvisorAction(bot, p, r, ctx, scan)) consumed = true; } catch {} } /* v0.5.323: 確認済みの行動案を実行 */ /* AFFECT-01: 内部状態の更新と感情由来の発話 (行動は変えない) */ if (!consumed && !liqEsc && (!(move && (move.p || 0) >= 500) || (typeof homeCareOverride === "function" && homeCareOverride(bot, r, ctx, move))) && typeof tickInitiative === "function") { try { if (tickInitiative(bot, p, r, ctx, scan, mode)) consumed = true; } catch {} } if (!consumed) { /* INITIATIVE-01 (v0.5.314): 指示が無い間の自発行動 */
      const effRaw = move || { act: mode === "stay" ? "stay_anchor" : "follow", id: "default" };
      const eff0 = mode === "stay" && effRaw.act === "idle_hover" ? { ...effRaw, act: "stay_anchor", id: "stay_anchor_override" } : effRaw; // stay時は気分アイドルよりアンカー維持を優先
      // ヒステリシス（非ミッション分岐のみ）: 前回行動を最低2サイクル保持し閾値振動を断つ。生命危機への切替は即時
      let eff = eff0;
      const h = r.hyst;
      const criticalSwitch = LIFE_CRITICAL_ACTS.has(eff0.act) && ctx.self.hpPct < 0.25;
      if (h && eff0.act !== h.act && h.held < 2 && !criticalSwitch && h.rule) { eff = h.rule; r.hyst = { act: h.act, held: h.held + 1, rule: h.rule }; }
      else r.hyst = { act: eff0.act, held: h && h.act === eff0.act ? h.held + 1 : 1, rule: eff0 };
      // P5-R06 V2 帰還ラッチ消費: 発火した帰還注文を上書き節より前で毎 tick 再供給する
      if (r.returnLatch) {
        const rl = r.returnLatch;
        let rlFold = false; let rlExpired = false;
        if (conditionExpired(rl.at, Date.now())) { rlFold = true; rlExpired = true; }
        else if (bot.dimension.id !== rl.dim) rlFold = true;
        else {
          let epNow = null; try { epNow = homeEntryPoint(bot, homeOf(bot)); } catch {}
          if (!epNow) rlFold = true;
          else if (Math.hypot(bot.location.x - rl.ep.x, bot.location.y - rl.ep.y, bot.location.z - rl.ep.z) <= arriveRadiusFor("return_home")) rlFold = true;
        }
        if (rlFold) { r.returnLatch = null; if (rlExpired) { try { say(p, bot, "帰還の指示は、時間が経ったので取り下げました", true); } catch {} } }
        else if (!LIFE_CRITICAL_ACTS.has(eff.act)) eff = { ...eff, act: "return_home", id: "return_latch" };
      }
      r.moveAct = eff.act;
      // Phase4 cb_trace act配線 (v0.4.65): 仲裁後の実効行動だけを記録する (分岐・実行は不変、読み手は表示専用)。
      // 器は act を畳まないため plan 前例の seen キーで同一エピソードを1件に抑え、成功時のみ前進させる
      try {
        const aev = mapInterruptAct({ act: eff.act, p: eff.p, goal: null, x: { hp: ctx.self?.hpPct ?? null, dg: ctx.danger?.safetyCount ?? null, scan: ctx.x?.obs?.scan ?? null, inv: ctx.x?.obs?.inv ?? null } });
        if (aev) { if (r.traceActSeen !== aev.a && r.trace?.record(aev)) r.traceActSeen = aev.a; }
        else if (!shouldRecordAct(eff.p)) r.traceActSeen = null;
      } catch {}
      r.ownerPosCache = { x: p.location.x, y: p.location.y, z: p.location.z };
      r.target = execTarget(bot, p, eff, ctx, scan);
      if (["follow", "follow_close", "follow_high", "idle_hover"].includes(eff.act) && !safetyDanger(ctx)) { r.target = cooperativeStand(bot, p, r, false) || r.target; } // INSPECT-MOVE-BIND-01 (cyc2629): consume INSPECT move pending (same shape as returnLatch). Not entered on consumed ticks, so it never steals the move target during a mission
      try {
        const pd = r.inspectMovePending;
        if (pd && !r.returnLatch) {
          const pdHand = handForNeed(pd.need);
          const pdRange = typeof pdHand?.range === "number" ? pdHand.range : 0;
          const pdCenter = { x: pd.target.x + 0.5, y: pd.target.y + 0.5, z: pd.target.z + 0.5 };
          const pdDist = dist(bot.location, pdCenter);
          if (!pdHand || bot.dimension.id !== pd.dim || Date.now() - (pd.at || 0) > 120000) { r.inspectMovePending = null; }
          else if (pdDist <= pdRange) { r.inspectMovePending = null; const outP = runInspectHand(bot, r, pd.need); try { if (outP?.moveDeferred) { r.lastInspectMoveFail = { key: pd.key, at: Date.now(), reason: "still_move_after_arrival" }; } } catch {} }
          else if (!LIFE_CRITICAL_ACTS.has(eff.act)) { r.target = pdCenter; r.moveAct = "follow"; }
        }
      } catch {}
      // FOLLOW-WALK-NOEXIT-01 縮小形 (cyc2501) + RETURN-NOEXIT-01 (cyc2527・方向(a)裁定) + REST-NOEXIT-01 (cyc2581・A04-1): 純follow と帰還・休息帰還 (return_home/go_home/rest_at_home) の未到達に出口を持たせる (記録+1回通知+stay格下げ)
      try {
        const ffBusy = !(r.mission && r.mission.status === "active") && !r.longtask && !r.buildPlan;
        const ffIsFollow = mode === "follow" && r.moveAct === "follow";
        const ffIsReturn = r.moveAct === "return_home" || r.moveAct === "go_home" || r.moveAct === "rest_at_home";
        const ffTarget = r.target;
        const ffKey = ffTarget ? `${bot.dimension.id}:${Math.floor(ffTarget.x)},${Math.floor(ffTarget.y)},${Math.floor(ffTarget.z)}` : "";
        // 帰還分岐: cb_mode は問わない (go_home の脳規則は mode==="work" で発火する)。ただし目標が homeEntryPoint の入口セルと一致する tick に限る (拠点未登録時の behind(2) fallback を帰還失敗として数えない)
        let ffEntryMatch = false;
        if (ffIsReturn && ffTarget) {
          try {
            const ep = homeEntryPoint(bot, homeOf(bot));
            ffEntryMatch = !!ep && Math.floor(ep.x) === Math.floor(ffTarget.x) && Math.floor(ep.y) === Math.floor(ffTarget.y) && Math.floor(ep.z) === Math.floor(ffTarget.z);
          } catch {}
        }
        const ffEligible = ffBusy && (ffIsFollow || (ffIsReturn && ffEntryMatch));
        const ffDist = ffTarget ? Math.hypot(bot.location.x - ffTarget.x, bot.location.y - ffTarget.y, bot.location.z - ffTarget.z) : null;
        const ffTrackId = ffIsReturn ? `return|${p.id}|${bot.dimension.id}|${ffKey}` : `${p.id}|${bot.dimension.id}`;
        const ffNoProg = ffEligible && !!ffTarget && typeof ffDist === "number" ? noteFollowProgress(r, ffTrackId, ffDist, Date.now()) : (noteFollowProgress(r, "", null, Date.now()), false);
        const ff = noteFollowFail(r, { eligible: ffEligible && !!ffTarget, signal: r.stuckSec >= 3 || r.navPartial === true || ffNoProg, targetKey: ffKey, dist: ffDist, pos: bot.location, partial: !!r.navPartial, stuckSec: r.stuckSec, trackId: ffTrackId, dim: bot.dimension.id }, Date.now());
        if (ff.action === "fire" || ff.action === "exit_silent") {
          // FOLLOW-SUPPRESSED-NOEXIT-01: exit_silent は通知済みアンカーでの再未到達。
          // 発話はしない (通知は同一アンカーで1回) が、stay格下げとアンカー設定は毎エピソード行う。
          if (ff.action === "fire") say(p, bot, ffIsReturn ? "拠点へは歩いて戻れませんでした。ここで待っています" : "そちらへは歩いて行けませんでした。ここで待っています", true);
          if (ffIsReturn) { try { r.returnLatch = null; } catch {} } // P5-R06 V2: 見切りが発火した帰還はラッチも畳む
          dps(bot, "cb_mode", "stay");
          try { const bl = bot.location; setAnchor(bot, r, { x: bl.x, y: groundY(bot.dimension, bl.x, bl.z, bl.y, bl.y), z: bl.z }, bot.dimension.id); } catch { setAnchor(bot, r, { ...bot.location }, bot.dimension.id); }
        }
      } catch {}
      // PICKUP-REACH-BAN-01 (cyc2588 A03): 脳ルール回収が同一対象へ45秒未到達なら sticky takeBan で60秒除外する。
      try {
        const pbAct = r.moveAct;
        const pbItem = pbAct === "pickup_valuable" ? (scan?.valuableItem || scan?.nearestItem) : pbAct === "pickup_food" ? (scan?.foodItem || scan?.nearestItem) : pbAct === "pickup_owner_drops" ? scan?.ownerItem : pbAct === "pickup_nearest" ? scan?.nearestItem : null;
        if (pbItem) {
          const pbDist = dist(bot.location, pbItem.location);
          if (pbDist < 1.9) { r.pickupBanKey = ""; r.pickupBanSince = 0; r.pickupBanBest = -1; r.pickupBanBanked = 0; }
          else if (r.pickupBanKey !== pbItem.id) { r.pickupBanKey = pbItem.id; r.pickupBanSince = Date.now(); r.pickupBanBest = pbDist; r.pickupBanBanked = 0; }
          else {
            if (r.pickupBanSince === 0) r.pickupBanSince = Date.now();
            if (pbDist < r.pickupBanBest - 1) { r.pickupBanBest = pbDist; r.pickupBanSince = Date.now(); r.pickupBanBanked = 0; }
            else if ((r.pickupBanBanked || 0) + (Date.now() - r.pickupBanSince) > 45000) { let pbType = null; try { pbType = pbItem.getComponent("minecraft:item")?.itemStack?.typeId ?? null; } catch {} noteTakeBan(r, pbItem.id, pbType, true); r.pickupBanKey = ""; r.pickupBanSince = 0; r.pickupBanBest = -1; r.pickupBanBanked = 0; }
          }
        } else if (typeof pbAct === "string" && pbAct.startsWith("pickup_")) {
          // PICKUP-REACH-BAN-CLOCK-INVISIBLE-01 (cyc2633 A03): 対象が scan から消えている間は接近を試みていないため計時を止める。
          if (r.pickupBanKey && r.pickupBanSince) { r.pickupBanBanked = (r.pickupBanBanked || 0) + (Date.now() - r.pickupBanSince); r.pickupBanSince = 0; }
        } else if (typeof pbAct !== "string" || !pbAct.startsWith("pickup_")) {
          // PICKUP-BAN-CLOCK-ACTFLICKER-01 (cyc2637 A03): 非pickup act の割り込みでは ban 時計を消去せず一時停止する (経過を banked へ退避し、復帰後は累積で数える)。
          if (r.pickupBanKey && r.pickupBanSince) { r.pickupBanBanked = (r.pickupBanBanked || 0) + (Date.now() - r.pickupBanSince); r.pickupBanSince = 0; }
        }
      } catch {}
      setTag(bot, r, statusTagOf(bot, r, eff.act));
      execArrive(bot, p, eff, ctx, scan);
      tickAutonomy(bot, p, ctx, eff);
    } else {
      r.hyst = null;
      try { r.traceActSeen = null; } catch {} // Phase4 act配線 (v0.4.65): 消費 tick は割込みエピソードの切れ目
      setTag(bot, r, statusTagOf(bot, r, null));
    }
    if (!r.liquidRecovery && !r.recoveryTerminal && !r.liquidEscape && !r.waterExit && !r.returnDetourMoving && (r.digUp?.why === "exit_hold" || !caveOwnsMiningMove(bot, r))) exitTunnelIfNeeded(bot, r);
    if (r.excavationMove || r.tunnelExiting) {
      syncNavGoal(bot, r);
      syncFlyGoal(bot, r);
    }
    applyGaze(bot, p, ctx, scan);
    try { r.gazeArgs = { owner: p, ctx, scan, at: Date.now() }; } catch {} // 0-E1: 視線レイヤー (2tick) が再適用するための最新引数の保持 (走査は増やさない)
    if (ctx.x?.firstToday && ctx.danger.safetyCount === 0) { if (sayFromCategory(p, bot, world.getTimeOfDay() < 12000 ? "greet_morning" : "greet_night")) r.greetedDay = world.getDay(); }
  }
}, 10);

// 0-E1 GAZE-CADENCE-01: 視線レイヤーを本体ループ (10tick) から分離し 2tick で回す。
// 本体が保持した最新の引数 (ctx/scan) を再適用するだけで、新規の走査は行わない
// (増えるのは setRotation の頻度だけ)。450〜600ms 級の波形が複数回サンプリングされ、
// ピーク角度が実際に適用される (test_gaze_cadence_0e1 で実測)。引数が古い間は休止する。
system.runInterval(() => {
  for (const p of world.getAllPlayers()) {
    if (bodies.isBody(p)) continue;
    const bot = findBotEntity(p.id); if (!bot) continue;
    const r = rt(bot);
    const ga = r.gazeArgs; if (!ga || !shouldReplayGaze(Date.now(), ga.at)) continue;
    r.gazeReplayCall = true;
    try { applyGaze(bot, ga.owner, ga.ctx, ga.scan); } catch {} finally { r.gazeReplayCall = false; }
  }
}, GAZE_REPLAY_INTERVAL_TICKS);

// オフラインの持ち主のBotはその場で待機
system.runInterval(() => {
  for (const d of DIMS) { try { for (const e of world.getDimension(d).getEntities({ type: BOT_ID })) { const oid = dp(e, "cb_owner", ""); if (oid && !getPlayer(oid)) { const r = rt(e); if (r.structureRun) tickStructureOffline(e, r); else r.target = e.location; try { tickEndgoalShadow(e, r, null); } catch {} /* ENDGOAL W-A C2 (cyc2363): 無人経路 (M1 本体)。shadow は r.target を触らない */ } } } catch {} }
}, 40);

// 世界記憶の定期保存（30秒ごと・dirty のときだけ）
system.runInterval(() => {
  for (const [id, r] of bots) { try { if (r.wmem && r.wmem.dirty) r.wmem.save(); } catch {} try { if (r.trace && r.trace.dirty) r.trace.flush(); } catch {} try { const b = world.getEntity(id); if (b) flushFailAgg(b, r); } catch {} try { const b = world.getEntity(id); if (b) refreshWarehouseCandidates(b, r); } catch {} /* 倉庫W1 (cycle1514): 候補スキャン供給を周期 flush へ接続 (既知コンテナのみ・新規走査なし) */ try { const b = world.getEntity(id); if (b) saveWarehouse(b, r); } catch {} /* 倉庫W1 (cycle1434): 保存発火点を周期 flush へ接続 (従来は定義のみで呼び出し0件だった) */ try { const b = world.getEntity(id); if (b) flushExp(b, r); } catch {} /* 6-ML: 周期 flush 相乗り */ try { const b = world.getEntity(id); if (b) persistEndgoal(b, r); } catch {} /* ENDGOAL W-A (cyc2363): 周期 flush 相乗り */ }
}, 600);
world.afterEvents.entityHurt.subscribe((ev) => {
  try {
    const e = ev.hurtEntity;
    if (e.typeId === BOT_ID) {
      const wm = wmemOf(e); if (wm) wm.recordDanger(e.location, e.dimension.id, "damage", 1);
      // 防具軽減（script 方式）: 軽減分だけ体力を戻して実効ダメージを下げる
      const rr = rt(e); try { rr.lastSelfHurtAt = Date.now(); } catch {}
      try { const src = ev.damageSource?.damagingEntity || null; rr.dangerCue = noteDangerCue(rr.dangerCue, { at: Date.now(), source: "self_hurt", typeId: src?.typeId || null, loc: src?.location ? { x: src.location.x, y: src.location.y, z: src.location.z } : null, dist: src?.location ? dist(e.location, src.location) : null }); } catch {} // 0-O2: 被弾は視覚以外の正当な手がかり。座標は被弾時点のスナップショットのみ // POLISH-ANIM-COMBATEND-01 (cycle0224): 自分の被弾時刻 (表示層の feeder 用)
      const core = equipCoreOf(e, rr);
      if (core && ev.damage > 0) {
        try {
          const m = core.mitigateDamage(ev.damage);
          if (m.blocked > 0) { const h = e.getComponent("minecraft:health"); if (h) h.setCurrentValue(Math.min(h.effectiveMax, h.currentValue + m.blocked)); }
        } catch {}
      }
    }
    else if (e.typeId === "minecraft:player") { const b = findBotEntity(e.id); if (b) { try { const ds2 = ev.damageSource?.damagingEntity; if (ds2 && ds2.typeId !== "minecraft:player" && ds2.id !== b.id) rt(b).assistTarget = { id: ds2.id, typeId: ds2.typeId, at: Date.now(), why: "owner_defend" }; } catch {} /* INITIATIVE-01: 主人を攻撃した相手を覚える (守る) */ const wm = wmemOf(b); if (wm) wm.recordDanger(e.location, e.dimension.id, "owner_hurt", 1); try { const br2 = rt(b); br2.dangerCue = noteDangerCue(br2.dangerCue, { at: Date.now(), source: "owner_hurt", typeId: null, loc: { x: e.location.x, y: e.location.y, z: e.location.z }, dist: dist(b.location, e.location) }); } catch {} try { const br = rt(b); if (!br.partnercheckState) br.partnercheckState = createPartnerCheckState(); const bp = b.location, gr = gazeRotation(bp, { x: e.location.x, y: e.location.y + 1.4, z: e.location.z }); const cur = (() => { try { return b.getRotation(); } catch { return { x: 0, y: 0 }; } })(); let relYaw = gr.y - (cur?.y || 0); relYaw = ((relYaw + 540) % 360) - 180; const d3 = Math.hypot(e.location.x - bp.x, e.location.y - bp.y, e.location.z - bp.z); notePartnerCheck(br.partnercheckState, { ownerHurtEdge: true, isOwner: true, dist: d3, targetYawDeg: relYaw, targetPitchDeg: gr.x - (cur?.x || 0), working: !!br.work, falling: br.selfFalling === true, inWater: !!b.isInWater, ownerInFront: Math.abs(relYaw) < 12 && Math.abs(gr.x - (cur?.x || 0)) < 12 }, Date.now()); br.lastPartnerCheck = br.partnercheckState.lastRecord; } catch {} } }
    else { // HUNT-CREDIT-01 (cyc2453): 被害者が Mob 等で加害者が Bot なら被弾台帳へ記録 (段2 の書き手A)
      try { const ds = ev.damageSource?.damagingEntity; if (ds && ds.typeId === "minecraft:player") { const b = findBotEntity(ds.id); if (b) { const br = rt(b); br.assistTarget = { id: e.id, typeId: e.typeId, at: Date.now(), why: "owner_attack" }; } } } catch {} /* INITIATIVE-01 (v0.5.314): 主人が攻撃した相手を覚える (加勢) */ try { const srcId = ev.damageSource?.damagingEntity?.id ?? null; if (srcId && bots.has(srcId)) { const rr = bots.get(srcId); if (!(rr.huntHits instanceof Map)) rr.huntHits = new Map(); noteHuntHit(rr.huntHits, e.id, Date.now()); } } catch {}
    }
  } catch {}
});

// ---------- イベント ----------
world.afterEvents.itemUse.subscribe((ev) => {
  if (ev.itemStack?.typeId !== REMOTE_ID) return;
  const p = ev.source;
  system.run(() => {
    const exist = findBotEntity(p.id, true); // 二重召喚の防止をキャッシュ鮮度に依存させないため必ず実走査
    if (exist) {
      let moved = false;
      try { const want = { x: p.location.x + 1, y: p.location.y, z: p.location.z + 1 }; moved = teleportNearOwnerGuarded(exist, rt(exist), p.dimension, want, p.location, "owner_resummon") === true; } catch {} // queue3 step2: place ゲート経由
      if (moved) noteSummonScan(rt(exist)); // POLISH-ANIM-SUMMONSCAN-01 (cycle1110): 再召喚が実際に移動したときだけ
      if (moved) { try { resetPlaceState(exist, rt(exist)); } catch {} try { bodies.relocate(exist, rt(exist)); } catch {} say(p, exist, "ただいま。定位置は、あなたの隣です", true); } // v0.5.332: 身体も一緒に連れてくる (作り直さない = 参加メッセージを出さない) // v0.4.69: 呼ばれた場所から作業をやり直す (元の場所へ戻ろうとしない)
      else say(p, exist, "そちらへは、今は移れませんでした。作業は、今の場所で続けます", true); // cycle1400 a20 S-2: 移動失敗で作業状態を壊さない (resetPlaceState は成功時のみ)
      return;
    }
    const spawnDest = placeSpawnDest(p.dimension, p.location, { x: p.location.x + 1, y: p.location.y, z: p.location.z }); // queue3 step2: 生成前に place ゲートで行き先を決める
    if (!spawnDest) { try { p.sendMessage("§b<リゼ>§r 今は安全に立てる場所がありません。少し開けた場所で、もう一度お願いします"); } catch {} return; } // cycle0922 FC-13: 全候補 hold は spawn 見送り (bot 未生成のため say は使えない)
    const bot = p.dimension.spawnEntity(BOT_ID, spawnDest);
    noteSummonScan(rt(bot)); // POLISH-ANIM-SUMMONSCAN-01 (cycle1110): 新規スポーン成功直後のみ (生成分岐はここ1件)
    dps(bot, "cb_owner", p.id); dps(bot, "cb_mode", "follow"); dps(bot, "cb_bond", 30); dps(bot, "cb_trust", 30);
    botByOwner.set(p.id, { bot, at: Date.now() });
    try { dps(bot, "cb_firstday", world.getDay()); } catch {}
    try { bot.nameTag = "リゼ"; } catch {}
    // 回収されていた所持品を復元
    try {
      const saved = JSON.parse(wdp(`cb_savedinv:${p.id}`, "[]"));
      const cont = invOf(bot);
      if (cont && saved.length) { const norm = normalizeSavedInv(saved); for (const s of norm) { try { const st = new ItemStack(s.t, s.a); applyItemData(st, s); cont.addItem(st); } catch {} } wdps(`cb_savedinv:${p.id}`, "[]"); try { const rr = rt(bot); if (shouldRecallcheck({ restoredCount: norm.length, lastFiredMs: rr.recallcheckLastAt ?? null, nowMs: Date.now() })) { rr.recallcheckAnimAt = Date.now(); rr.recallcheckLastAt = rr.recallcheckAnimAt; } } catch {} }
    } catch {}
    // 装備の復元: 退避しておいた装備状態を新個体の cb_equip へ渡し、初回の equipCoreOf で restore() させる
    try {
      const se = wdp(`cb_saved_equip:${p.id}`, "");
      if (se) { dps(bot, "cb_equip", se); wdps(`cb_saved_equip:${p.id}`, ""); }
    } catch {}
    say(p, bot, "作業補助機、LIZE-07です。……リゼ、と呼んでください。そのほうが、返事をしやすいので", true);
  });
});

// v0.4.69: 場所に結びついた作業状態を捨てる。リモコンで呼ばれて瞬間移動した後に、元の場所の対象・探索の中心・
// トンネルの帰り道へ飛んで戻ろうとしていた (探索の中心は指示と一緒に保存されるので、最初に指示した場所へ引き戻されていた)
function resetPlaceState(bot, r) {
  r.mTargetLoc = null; r.mTargetKey = ""; r.mTargetEntity = null; r.mTargetSince = Date.now(); r.mBanKey = null;
  r.tunnel = null; r.d2Anchor = null; r.tunnelPath = []; r.tunnelExiting = false; r.tunnelExitHold = null; r.work = null; r.clearDig = null; r.exploreRegion = null;
  r.wander = null; r.stuckSec = 0; r.lastPos = null; r.watchHist = []; r.mScanMap = {}; r.percTargets = {};
  try { if (dp(bot, "cb_mode", "") === "stay") setAnchor(bot, r, { ...bot.location }, bot.dimension.id); else setAnchor(bot, r, null); } catch {} // BH-04/BH-06 (cycle1215): リモコンで呼ばれた先が stay の定位置になる (DP 同期)。stay 以外では旧定位置を残さない
  r.target = { x: bot.location.x, y: bot.location.y, z: bot.location.z };
  try { if (r.fly) flyClearGoal(r.fly); } catch {} try { if (r.nav) navClearGoal(r.nav); } catch {}
  const m = r.mission;
  if (m && Array.isArray(m.steps)) { for (const s of m.steps) { s.searchCenter = null; s.searchWp = 0; s.wpObs = 0; s.unknownObs = 0; s.searchStage = 0; s.searchObs = 0; s.seen = false; } persistMission(bot, r, true); }
  if (r.mineLeg) r.mineDir = null;
  // 調査結果も、新しい場所の周り (隣の区画まで) 以外は忘れる。残っていると、元の場所の木や鉱石を選び直して飛んで戻ってしまう
  try { const rg = regionOf(bot.location.x, bot.location.z); for (const [k, sv] of surveys) if (sv.dim === bot.dimension.id && (Math.abs(sv.rx - rg.rx) > 1 || Math.abs(sv.rz - rg.rz) > 1)) surveys.delete(k); } catch {}
}
function serializeInv(bot) {
  const cont = invOf(bot); const out = [];
  if (cont) for (let i = 0; i < cont.size; i++) { const it = cont.getItem(i); if (it) { const rec = extractItemData(it); if (rec) out.push(rec); } }
  return out;
}

// 右クリックの受け付け: バニラのコンテナUIが先に開くとフォームを出せなくなるため、
// beforeEvents で通常クリックをキャンセルしてメニューを開く。しゃがみ中はキャンセルせず、
// バニラのコンテナを直接開けるようにする（物の受け渡し用）。
const menuGuard = new Map();
try {
  world.beforeEvents.playerInteractWithEntity.subscribe((ev) => {
    if (ev.target?.typeId !== BOT_ID) return;
    const p = ev.player; const bot = ev.target;
    if (p.isSneaking) return; // しゃがみ＝コンテナを直接開く
    ev.cancel = true;
    menuGuard.set(p.id + ":" + bot.id, Date.now());
    // UI-SIMPLE-01: 持ち主以外にも状況は見せる (中断ボタンは持ち主だけ。権限は openMenu の中で既存の cb_owner 判定)
    system.run(() => openMenu(p, bot)); // UI-SIMPLE-01
  });
} catch {}
world.afterEvents.playerInteractWithEntity.subscribe((ev) => {
  if (ev.target?.typeId !== BOT_ID) return;
  const p = ev.player; const bot = ev.target;
  if (Date.now() - (menuGuard.get(p.id + ":" + bot.id) || 0) < 1000) return; // before側で処理済み
  // UI-SIMPLE-01: 権限は openMenu の中で判定 (旧形はここで持ち主以外を断っていた)
  system.run(() => openMenu(p, bot)); // UI-SIMPLE-01
});

function openDevMenu(p, bot) { // UI-SIMPLE-01: 旧メニュー (設定・記憶・デバッグ・各種操作) は開発者メニューとして残す。入口は /lize_dev (オペレーター以上)
  const mode = dp(bot, "cb_mode", "follow");
  const home = homeOf(bot); const st = stats(bot);
  const r0 = rt(bot);
  let misLine = "";
  if (r0.mission) { const s = missionSummary(r0.mission); if (s) misLine = `\n指示: ${nameOfItem(s.target)} ${s.currentStep ? `${s.currentStep.have}/${s.currentStep.need}` : ""}（${s.status}）`; }
  else if (r0.buildPlan) misLine = `\n建築: ${r0.buildPlan.name}（${r0.buildPlan.stage === "gather" ? "材料集め中" : "設置中"}）`;
  const form = new ActionFormData();
  form.title("リゼ (LIZE-07) 開発者メニュー");
  form.body(`モード: ${mode} / 回収累計: ${st.pickup || 0} / 拠点: ${home ? "登録済み" : "未登録"}${misLine}\n「次の作業まで、三分空いています」\n（しゃがみ＋右クリックで、中身を直接開けます）`);
  form.button("ついてくる", "textures/items/lize_remote");
  form.button("ここで待機", "textures/items/lize_remote");
  form.button("拠点で作業", "textures/items/lize_remote");
  form.button("おまかせ", "textures/items/lize_remote");
  form.button("ここを拠点に登録", "textures/items/lize_remote");
  form.button("中身を全部受け取る", "textures/items/lize_remote");
  form.button("状態を見る", "textures/items/lize_remote");
  form.button("回収する（中身は保持）", "textures/items/lize_remote");
  form.button("指示を出す", "textures/items/lize_remote");
  form.button("建築を頼む", "textures/items/lize_remote");
  form.button("指示の確認・中止", "textures/items/lize_remote");
  form.button("装備と荷物", "textures/items/lize_remote");
  form.button("文字で指示する", "textures/items/lize_remote");
  form.button("倉庫の登録・確認", "textures/items/lize_remote");
  form.show(p).then((res) => {
    if (res.canceled) return;
    const r = rt(bot);
    if (res.selection === 0) { dps(bot, "cb_mode", "follow"); say(p, bot, pick(ALL_LINES.start_follow || ["ついていきます"]), true); }
    if (res.selection === 1) { dps(bot, "cb_mode", "stay"); try { const bl = bot.location; setAnchor(bot, r, { x: bl.x, y: groundY(bot.dimension, bl.x, bl.z, bl.y, bl.y), z: bl.z }, bot.dimension.id); } catch { setAnchor(bot, r, { ...bot.location }, bot.dimension.id); } say(p, bot, pick(ALL_LINES.start_stay || ["ここで待っています"]), true); } // BH-04/BH-11: 定位置は DP へ保存し、y はホバー高度でなく地面へ寄せる
    if (res.selection === 2) { dps(bot, "cb_mode", "work"); say(p, bot, pick(ALL_LINES.start_work || ["働きます"]), true); }
    if (res.selection === 3) { dps(bot, "cb_mode", "free"); say(p, bot, "おまかせ、了解です。状況は私が見ます", true); }
    if (res.selection === 4) {
      let loc = null;
      try { const vb = p.getBlockFromViewDirection({ maxDistance: 10 }); if (vb && isContainerBlock(vb.block.typeId)) loc = vb.block.location; } catch {}
      if (!loc) { try { for (const e of []) {} } catch {} }
      if (!loc) { // 周囲4ブロックからコンテナ探索
        outer: for (let x = -4; x <= 4; x++) for (let y = -2; y <= 2; y++) for (let z = -4; z <= 4; z++) {
          try { const b = p.dimension.getBlock({ x: Math.floor(p.location.x) + x, y: Math.floor(p.location.y) + y, z: Math.floor(p.location.z) + z }); if (b && isContainerBlock(b.typeId)) { loc = b.location; break outer; } } catch {}
        }
      }
            if (loc) { dps(bot, "cb_home", JSON.stringify(stampPersistVersion({ x: loc.x, y: loc.y, z: loc.z, dim: p.dimension.id }))); say(p, bot, "帰る場所、登録されました。……ありがとうございます", true); } // PERSIST 2a: cb_home へ v:1 付与
      else say(p, bot, "近くにコンテナが見つかりません。チェストを見ながら、もう一度どうぞ", true);
    }
    if (res.selection === 5) { // cycle1832 F1: フォーム応答は非同期のため、実行時点で距離・次元を再検査する (U1 と同型の fail-closed)
      let inRange = false; try { inRange = p.dimension.id === bot.dimension.id && dist(bot.location, p.location) <= DELIVER_RANGE; } catch {}
      if (!inRange) { say(p, bot, "距離が離れています。近くで、もう一度どうぞ", true); }
      else { const oc = invOf(p); if (oc) { const res2 = transferFiltered(bot, oc, null); say(p, bot, res2.moved > 0 ? `${res2.moved}個、お渡ししました` : "渡せるものは、今はありません", true); } }
    }
    if (res.selection === 6) {
      const cont = invOf(bot); let used = 0; if (cont) for (let i = 0; i < cont.size; i++) if (cont.getItem(i)) used++;
      let misTxt = "";
      if (r.mission) { const s = missionSummary(r.mission); if (s) misTxt = ` / 指示: ${nameOfItem(s.target)} ${s.currentStep ? `${s.currentStep.have}/${s.currentStep.need}` : ""}（${s.status}）`; }
      p.sendMessage(`§b<リゼ>§r 状態: モード ${mode} / 所持 ${used}/27 / 回収${st.pickup || 0}・お届け${st.deliver || 0}・入庫${st.deposit || 0} / 好感度 ${dp(bot, "cb_bond", 30)} / 脳ルール ${RULE_COUNT}件 稼働中${misTxt}`);
      if (r.failCount > 0) { const recent = (r.failLog || []).slice(-3).map((f) => f.where).join("、"); p.sendMessage(`§7（記録：失敗 ${r.failCount}件記録あり。直近：${recent}）§r`); }
      try { const tLines = formatTraceSummaryLines(r.trace?.summarize?.()); for (const tl of tLines) p.sendMessage(tl); } catch {} // Phase4 表示 U1 (cycle2239): 直近の判断（記録）を最大2行だけ表示。表示のみで判断には使わない
      try { const fLines = formatFailSummaryLines(r.failAgg); for (const fl of fLines) p.sendMessage(fl); } catch {} // Phase4 S3a: 失敗傾向の表示。読み手はこの表示経路のみで、判断には使わない
      try { const bLines = formatFailBlendLine(r.failBlendAgg); for (const bl of bLines) p.sendMessage(bl); } catch {} // Phase4 P4-B 段1: 影 v2 の累積回収 (表示のみ)
      try { const iLines = formatInspectSummaryLines(summarizeInspectAgg(r.inspectAgg)); for (const il of iLines) p.sendMessage(il); } catch {} // Phase6 INSPECT S0-1.5 (cycle0252): 集計の表示読み手はこの1点のみ。判断・計画・ゲートには使わない
    }
    if (res.selection === 7) { wdps(`cb_savedinv:${p.id}`, JSON.stringify(serializeInv(bot))); const ec = equipCoreOf(bot, r); if (ec) { try { wdps(`cb_saved_equip:${p.id}`, ec.serialize()); } catch {} } try { flushFailAgg(bot, r); } catch {} try { flushExp(bot, r); } catch {} try { bodies.release(r); } catch {} /* 6-ML: 消滅前 flush 相乗り */ try { bot.remove(); } catch {} bots.delete(bot.id); } // S3b: 消滅前に failAgg を flush (実体がある selection 7 が実効箇所。メインループの不在検出箇所は entity が無く flush 不能)
    if (res.selection === 8) {
      if (r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) {
        const cf = new ActionFormData();
        cf.title("指示の受け直し");
        cf.body("今の指示の途中です。やめて、新しい指示を受けますか");
        cf.button("やめて受け直す", "textures/items/lize_remote");
        cf.button("今のまま", "textures/items/lize_remote");
        cf.show(p).then((c2) => { if (!c2.canceled && c2.selection === 0) { foldGatherBuildPlan(bot, p, r, "order_replaced", r.mission); r.mission = null; clearPlanRecords(r); persistMission(bot, r, true); dps(bot, "cb_order", ""); openOrderForm(p, bot); } }).catch(() => {});
      } else openOrderForm(p, bot);
    }
    if (res.selection === 9) openBuildMenu(p, bot);
    if (res.selection === 10) openMissionStatus(p, bot);
    if (res.selection === 11) {
      const core = equipCoreOf(bot, r);
      if (core) {
        const api = createEquipmentApi(p, bot, core, { invOf, hpOf, say, nameOfItem, onEquipEvent: (kind, fromOwner) => { r.equipChanged = kind; r.equipChangedAt = Date.now(); r.equipFromOwner = !!fromOwner; }, onEquipResult: (res) => recordEquipExp(r, res, "equip_ui") }); // 6-ML U4: UI経路の装備成否を EQUIP として記録 (記録のみ)
        openEquipUI(p, { forms: { ActionFormData, ModalFormData }, api }).catch(() => {});
      }
    }
    if (res.selection === 13) openWarehouseMenu(p, bot);
    if (res.selection === 12) {
      // v0.4.57: チャットイベントが使えない環境向けの文字入力。処理はチャットと同一 (handleChatMessage)。
      const mf = new ModalFormData();
      mf.title("リゼへの指示・会話");
      mf.textField("チャットと同じ言葉で入力してください（例：鉄を10個集めて／ついてきて）", "ここに入力");
      mf.show(p).then((mres) => {
        if (mres.canceled) return;
        const text = (mres.formValues && mres.formValues[0]) ? String(mres.formValues[0]).trim() : "";
        if (text) system.run(() => handleChatMessage(p, text));
      }).catch(() => {});
    }
  }).catch(() => {});
}

// 倉庫 W1 リモコンUI (cycle1604, selection 13): 候補の確認と一括登録/除外/破棄。
// 候補供給は refreshWarehouseCandidates (既知コンテナ) が担い、ここでは新規走査をしない。
// 登録時は水平隣接する候補同士をラージチェストの組として pairKey で結ぶ (どちらの半分でも同じ収納先)。
// 倉庫 W2 (cyc1939): 登録箱の実コンテナを boxes 形式へスナップショットする。
// 開けない・未読込・破損した箱は null を返し、呼び出し側が「開けなかった箱」として数える (粘らない)。
function warehouseRawStackOf(stack) {
  try {
    if (!stack) return null;
    let durability = null; try { const dc = stack.getComponent?.("minecraft:durability"); if (dc && typeof dc.damage === "number") durability = dc.damage; } catch {}
    let enchants = []; try { const ec = stack.getComponent?.("minecraft:enchantable"); const list = ec?.getEnchantments?.(); if (Array.isArray(list)) enchants = list.map((e) => `${e?.type?.id || e?.id || ""}:${e?.level ?? 1}`).filter((s) => !s.startsWith(":")); } catch {}
    return { typeId: stack.typeId, name: stack.nameTag || null, durability, enchants, amount: stack.amount };
  } catch { return null; }
}
function warehouseContainerOf(bot, regBox) {
  try {
    const dimId = typeof regBox?.dim === "string" ? regBox.dim : null;
    const key = typeof regBox?.key === "string" ? regBox.key : "";
    const xyz = key.split("|")[1]; if (!xyz) return null;
    const [x, y, z] = xyz.split(",").map(Number);
    if (![x, y, z].every(Number.isFinite)) return null;
    let dim = bot.dimension; try { if (dimId && dimId !== bot.dimension?.id) dim = world.getDimension(dimId); } catch { return null; }
    if (!dim) return null;
    const block = dim.getBlock({ x, y, z }); if (!block || !isContainerBlock(block.typeId)) return null;
    const cont = block.getComponent("minecraft:inventory")?.container; if (!cont) return null;
    return { cont, block };
  } catch { return null; }
}
function snapshotWarehouseBox(bot, regBox) {
  try {
    const got = warehouseContainerOf(bot, regBox); if (!got) return null;
    const raw = [];
    for (let i = 0; i < got.cont.size; i++) { let st = null; try { st = got.cont.getItem(i); } catch {} raw.push(warehouseRawStackOf(st)); }
    return boxSnapshotOf(regBox, raw);
  } catch { return null; }
}
// 倉庫 W2 (cyc1939): 整理の実行本体。在庫調査→計画→各 move を移動直前に再確認してから実スロットへ適用する。
// 再確認で食い違った move 以降は止め、適用済み件数と止まった理由を報告する (消失・複製・投棄なし)。
function runWarehouseSort(p, bot, r, scopeKey) {
  try {
    const reg = r.warehouse || createWarehouseRegistry();
    const allRegBoxes = (Array.isArray(reg.boxes) ? reg.boxes : []).filter((b) => b && b.role !== "excluded");
    const seenCanon = new Set(); const regBoxes = allRegBoxes.filter((b) => { let ck = b.key; try { ck = canonicalKeyOf(reg, b.key) || b.key; } catch {} if (seenCanon.has(ck)) return false; seenCanon.add(ck); return true; }); // cyc2367 WH-RECHECK-01: ラージチェストは代表1件だけ snapshot する
    // WH-SCOPE-01 H3 (cyc2476): 単一箱スコープ指定時は、対象箱の登録状態を先に確定させる (未登録・除外・再確認待ちは開始せず明示する)
    if (typeof scopeKey === "string" && scopeKey) {
      const rawBoxes = Array.isArray(reg.boxes) ? reg.boxes : [];
      const hit = rawBoxes.find((b) => { if (!b || typeof b.key !== "string") return false; if (b.key === scopeKey) return true; try { return canonicalKeyOf(reg, b.key) === scopeKey; } catch { return false; } });
      if (!hit) { say(p, bot, "そのチェストは整理の対象として登録されていません。先にリモコンの倉庫メニューで登録してください", true); return; }
      if (hit.role === "excluded") { say(p, bot, "そのチェストは除外に設定されているため、整理の対象にはできませんでした", true); return; }
      if (hit.needsRecheck) { say(p, bot, "そのチェストは登録の再確認が必要です。リモコンの倉庫メニューで確認してから、もう一度どうぞ", true); return; }
      const rep = regBoxes.find((b) => { if (b.key === hit.key) return true; try { return canonicalKeyOf(reg, b.key) === canonicalKeyOf(reg, hit.key); } catch { return false; } });
      if (rep) scopeKey = rep.key; // ラージチェストは snapshot 側の代表キーへそろえる
    }
    if (!regBoxes.length) { say(p, bot, "登録された箱がまだありません。リモコンの倉庫メニューで候補を登録してください", true); return; }
    const snaps = []; const contByKey = new Map(); let unreadable = 0; let recheckDirty = false;
    for (const b of regBoxes) { const s = snapshotWarehouseBox(bot, b); if (s) { snaps.push(s); const got = warehouseContainerOf(bot, b); if (got) contByKey.set(b.key, got.cont); if (b.needsRecheck) { try { r.warehouse = confirmBox(r.warehouse || reg, b.key); recheckDirty = true; } catch {} } } else { unreadable++; if (!b.needsRecheck) { try { r.warehouse = markNeedsRecheck(r.warehouse || reg, b.key); recheckDirty = true; } catch {} } } }
    if (recheckDirty) { try { saveWarehouse(bot, r); } catch {} } // cyc2367 WH-RECHECK-01: 印の立て下げは対で保存は最大1回
    if (!snaps.length) { say(p, bot, "登録された箱を1つも開けませんでした。近くの箱だけが対象です", true); return; }
    const plan = planSortMoves(buildSortInput(reg, snaps, scopeKey || null));
    if (!plan.moves.length) { say(p, bot, `整理しました。移動はありませんでした${plan.leftovers.length ? `。行き先が分からない物が${plan.leftovers.length}件、元の箱に残っています` : ""}${unreadable ? `。開けなかった箱が${unreadable}件あります` : ""}`, true); return; }
    let applied = 0; let protectedMoves = 0; let stopReason = null;
for (const plannedMove of plan.moves) { const mv = { ...plannedMove };
      // 移動直前の再確認: 関係する2箱だけを撮り直して verifyMove に通す
      const fresh = [];
      for (const b of regBoxes) if (b.key === mv.fromKey || b.key === mv.toKey) { const s = snapshotWarehouseBox(bot, b); if (s) fresh.push(s); }
      if (mv.fromKey !== mv.toKey) { const stock = warehouseStockOf(reg, mv.fromKey); const item = mv.item.typeId; const slots = fresh.find((box) => box.key === mv.fromKey)?.slots || []; const total = slots.reduce((n, slot) => n + (slot?.item?.typeId === item ? slot.amount : 0), 0); const allowed = stock?.supply ? 0 : warehouseAvailable(total, stock, item); if (stock && allowed < mv.amount) { protectedMoves++; if (!allowed) continue; mv.amount = allowed; } } const v = verifyMove(fresh, mv);
      if (!v.ok) { stopReason = v.reason; break; }
      const fromCont = contByKey.get(mv.fromKey); const toCont = contByKey.get(mv.toKey);
      if (!fromCont || !toCont) { stopReason = "container_missing"; break; }
      let fs = null, ts = null; try { fs = fromCont.getItem(mv.fromSlot); ts = toCont.getItem(mv.toSlot); } catch {}
      if (!fs) { stopReason = "from_empty"; break; }
      try {
        const moving = fs.clone(); moving.amount = mv.amount;


        const remain = fs.amount - mv.amount;
        const rem = remain > 0 ? fs.clone() : undefined;
if (rem) rem.amount = remain; const merged = ts ? ts.clone() : moving; if (ts) merged.amount = ts.amount + mv.amount; fromCont.setItem(mv.fromSlot, rem); try { toCont.setItem(mv.toSlot, merged); } catch (err) { fromCont.setItem(mv.fromSlot, fs); throw err; }
      } catch { stopReason = "apply_error"; break; }
      applied++;
    }
    const sum = summarizeSort(plan, { ok: stopReason === null, applied, reason: stopReason, remaining: plan.moves.slice(applied) });
    if (stopReason) say(p, bot, `整理を途中で止めました。${applied}件は移動済みです。理由は ${stopReason} で、残り${sum.remaining}件は元の箱に残っています`, true);
    else say(p, bot, `整理しました。${applied}件を移動しました${protectedMoves ? `。補給・取り置きで${protectedMoves}件を残しました` : ""}${sum.leftoverCount ? `。行き先が分からない物が${sum.leftoverCount}件、元の箱に残っています` : ""}${unreadable ? `。開けなかった箱が${unreadable}件あります` : ""}`, true);
  } catch { try { say(p, bot, "整理の途中で問題が起きました。移動済みの分以外は元の箱に残っています", true); } catch {} }
}
function openWarehouseMenu(p, bot) {
  const r = rt(bot);
  try { refreshWarehouseCandidates(bot, r); } catch {}
  const reg = r.warehouse || createWarehouseRegistry();
  const boxes = Array.isArray(reg.boxes) ? reg.boxes : [];
  const cands = Array.isArray(reg.candidates) ? reg.candidates : [];
  const roleName = { intake: "投入口", dest: "仕分け先", source: "整理対象", excluded: "除外", unclassified: "未分類" };
  const lines = boxes.slice(0, 8).map((b) => `登録: ${roleName[b.role] || b.role}${b.category ? `（${categoryLabelOf(b.category) || b.category}）` : ""}${b.needsRecheck ? "（再確認が必要）" : ""} ${b.key}`);
  const candLines = cands.slice(0, 8).map((c) => `候補: ${c.key}`);
  const form = new ActionFormData();
  form.title("倉庫の登録・確認");
  form.body(`登録済み ${boxes.length}件 / 候補 ${cands.length}件\n${[...lines, ...candLines].join("\n") || "まだ何もありません。チェストを置いて開けると、候補に上がります"}`);
  // cyc1908: 仕分け先はカテゴリ別ボタンで登録し、category を台帳へ渡す (従来は category 無しで仕分け核の category 一致が発火しなかった)
  for (const cat of WAREHOUSE_CATEGORIES) form.button(`候補を仕分け先（${cat.label}）に登録`, "textures/items/lize_remote");
  form.button("候補を仕分け先（カテゴリなし）に登録", "textures/items/lize_remote");
  form.button("候補を除外する", "textures/items/lize_remote");
  form.button("候補を消す（登録しない）", "textures/items/lize_remote");
  form.button("登録した箱を整理する", "textures/items/lize_remote");
  form.button("閉じる", "textures/items/lize_remote");
  const catCount = WAREHOUSE_CATEGORIES.length;
  const selExcluded = catCount + 1, selClear = catCount + 2, selSort = catCount + 3, selClose = catCount + 4;
  form.show(p).then((res) => {
    if (res.canceled || res.selection === selClose) return;
    if (res.selection === selSort) { const rr2 = rt(bot); system.run(() => runWarehouseSort(p, bot, rr2)); return; }
    const rr = rt(bot); if (!rr.warehouse) rr.warehouse = createWarehouseRegistry();
    const cur = (Array.isArray(rr.warehouse.candidates) ? rr.warehouse.candidates : []).slice();
    if (!cur.length) { say(p, bot, "候補は、今はありません", true); return; }
    if (res.selection === selClear) { let w = rr.warehouse; for (const c of cur) w = removeCandidate(w, c.key); rr.warehouse = w; saveWarehouse(bot, rr); say(p, bot, `候補${cur.length}件を消しました。登録はしていません`, true); return; }
    const role = res.selection === selExcluded ? "excluded" : "dest";
    const category = role === "dest" && res.selection < catCount ? WAREHOUSE_CATEGORIES[res.selection].id : null;
    // ラージチェスト推定: 同じ次元・同じ y で水平に隣接する候補同士を組にする
    const pairOf = (c) => { try { const [dim, xyz] = c.key.split("|"); const [x, y, z] = xyz.split(",").map(Number); const mate = cur.find((o) => { if (o.key === c.key) return false; const [d2, xyz2] = o.key.split("|"); if (d2 !== dim) return false; const [x2, y2, z2] = xyz2.split(",").map(Number); return y2 === y && Math.abs(x2 - x) + Math.abs(z2 - z) === 1; }); return mate ? mate.key : null; } catch { return null; } };
    let w = rr.warehouse; let okCount = 0;
    for (const c of cur) { const out = registerBox(w, { key: c.key, dim: c.dim, role, category, pairKey: pairOf(c) }); if (out && out.ok) { w = out.reg; okCount++; } }
    rr.warehouse = w; saveWarehouse(bot, rr);
    say(p, bot, role === "dest" ? `候補${okCount}件を仕分け先${category ? `（${categoryLabelOf(category) || category}）` : ""}に登録しました` : `候補${okCount}件を除外に登録しました。今後、仕分け先には使いません`, true);
  }).catch(() => {});
}

// 指示フォーム（order_ui_spec.md §2）: 素材は sourcing の名前解決で検証する
function openOrderForm(p, bot) {
  const r = rt(bot);
  const form = new ModalFormData();
  form.title("指示を出す");
  form.textField("素材（例: 鉄 / ダイヤモンド / 原木）", "素材名");
  form.textField("個数（1〜10000）", "例: 100", { defaultValue: "16" });
  form.dropdown("敵への対応", ["任せる", "無視して進む", "倒しながら行く", "避けて通る"], { defaultValueIndex: 0 });
  form.toggle("寄り道も頼む", { defaultValue: false });
  form.textField("寄り道の素材（任意）", "素材名");
  form.textField("寄り道の個数（1〜10000）", "例: 32", { defaultValue: "8" });
  form.dropdown("行き先", ["近場で探す", "洞窟方面", "集めたら拠点へ入庫"], { defaultValueIndex: 0 });
  form.show(p).then((res) => {
    if (res.canceled) return;
    const [matText, countText, hostileIdx, detourOn, detourText, detourCountText, destIdx] = res.formValues;
    const parseCount = (v, def) => { const n = parseInt(String(v ?? "").replace(/[^0-9]/g, ""), 10); return Number.isFinite(n) && n > 0 ? Math.min(10000, n) : def; };
    const count = parseCount(countText, 16);
    const detourCount = parseCount(detourCountText, 8);
    const entry = findSources(String(matText || "").trim());
    if (!entry) { say(p, bot, `『${matText}』は分かりませんでした。素材の名前を変えて、もう一度どうぞ`, true); return; }
    const hostiles = ["avoid", "ignore", "fight", "avoid"][hostileIdx] || "avoid";
    const sideTasks = [];
    if (detourOn && detourText) { const de = findSources(String(detourText).trim()); if (de) sideTasks.push({ kind: "gather", target: de.item, amount: detourCount }); }
    // dest=洞窟方面は地下優先探索が未対応のため、最小実装では近場探索と同じ扱い（申し送り参照）
    startMission(bot, p, r, { kind: "gather", target: entry.item, amount: count, constraints: { hostiles }, sideTasks, returnTo: destIdx === 2 ? "home" : "owner" });
  }).catch(() => {});
}

// 建築フロー（order_ui_spec.md §3）: 図面選択 → 材料リスト → 集めてから/ある分で
function openBuildMenu(p, bot) {
  const r = rt(bot);
  const form = new ActionFormData();
  form.title("建築を頼む");
  form.body("建てるものを選んでください。場所は、あなたの今の位置が原点です");
  for (const bp of BLUEPRINTS) form.button(bp.name, "textures/items/lize_remote");
  form.button("やめる", "textures/items/lize_remote");
  form.show(p).then((res) => {
    if (res.canceled || res.selection >= BLUEPRINTS.length) return;
    const bp = BLUEPRINTS[res.selection];
    const summary = materialsSummaryOf(bp.blocks);
    const invB = countInv(bot), invO = countInv(p);
    const lines = Object.entries(summary).map(([item, n]) => { const have = (invB[item] || 0) + (invO[item] || 0); return `${nameOfItem(item)}: 必要${n} / あと${Math.max(0, n - have)}`; });
    const f2 = new ActionFormData();
    f2.title(bp.name);
    f2.body(`材料リスト（リゼとあなたの所持品で計算）\n${lines.join("\n")}`);
    f2.button("集めてから建てる", "textures/items/lize_remote");
    f2.button("ある分で建てる", "textures/items/lize_remote");
    f2.button("やめる", "textures/items/lize_remote");
    f2.show(p).then((res2) => {
      if (res2.canceled || res2.selection === 2) return;
      startBuild(bot, p, r, bp.name, buildOrderOf(bp.blocks), p.location, res2.selection === 0);
    }).catch(() => {});
  }).catch(() => {});
}

// 指示の確認・中止（order_ui_spec.md §4）
function openMissionStatus(p, bot) {
  const r = rt(bot);
  const lines = [];
  if (r.mission) { const s = missionSummary(r.mission); if (s) lines.push(`指示: ${nameOfItem(s.target)} ${s.currentStep ? `${s.currentStep.have}/${s.currentStep.need}` : ""}（${s.status}、段階 ${s.stepsDone}/${s.stepsTotal}）`); }
  if (r.buildPlan) lines.push(`建築: ${r.buildPlan.name}（${r.buildPlan.stage === "gather" ? "材料集め中" : `設置 ${r.buildPlan.placed} 箇所`}）`);
  if (!lines.length) { say(p, bot, "受けている指示は、今はありません", true); return; }
  const form = new ActionFormData();
  form.title("指示の確認");
  form.body(lines.join("\n"));
  form.button("このまま続ける", "textures/items/lize_remote");
  form.button("指示をやめる", "textures/items/lize_remote");
  form.show(p).then((res) => { if (!res.canceled && res.selection === 1) cancelMission(bot, p, r); }).catch(() => {});
}

world.afterEvents.entityDie.subscribe((ev) => {
  const dead = ev.deadEntity;
  if (dead.typeId === "minecraft:player") wdps(`cb_death:${dead.id}`, JSON.stringify({ dim: dead.dimension.id, x: dead.location.x, y: dead.location.y, z: dead.location.z, t: Date.now() }));
  // HUNT-CREDIT-01 (0-N7, cyc2453): 討伐帰属。近傍近似を廃し、段1 damageSource の Bot 一致→段2 被弾台帳 (最終関与) で最大1体だけに計上する。damageSource が正式版で unpopulated でも段2 (zapEntity/entityHurt の書き手) で機能する。実機での populated 確認は未実施 (確認待ち)。
  if (dead.typeId !== "minecraft:player" && dead.typeId !== BOT_ID) {
    let hostile = GVC_HOSTILE_SET.has(dead.typeId);
    if (!hostile) { try { hostile = !!dead.getComponent("minecraft:type_family")?.hasTypeFamily("monster"); } catch {} }
    let atkId = null; try { atkId = ev.damageSource?.damagingEntity?.id ?? null; } catch {}
    const nowD = Date.now(); let winner = null, winnerVia = null, winnerAt = -1;
    for (const [bid, rr] of bots) {
      try { const mm = rr.mission; const st = mm && mm.status === "active" ? (mm.steps || [])[mm.currentStep || 0] : null; if (!st || st.type !== "hunt_entity") continue; if (!huntKillCounts(st.target, dead.typeId, hostile)) continue; // HUNT-ANIMAL-PROGRESS-01 (cyc2385): 種別門は huntKillCounts が単一の正
        const ledgerAt = huntLedgerHitAt(rr.huntHits, dead.id, nowD);
        const cr = huntCredit({ stepTarget: st.target, deadTypeId: dead.typeId, deadHostile: hostile, attackerId: (atkId && rr.body && rr.body.simId === atkId) ? bid : atkId, botId: bid, ledgerAt, now: nowD });
        if (!cr.credit) continue;
        if (cr.via === "damageSource") { winner = rr; winnerVia = cr.via; break; }
        if ((ledgerAt ?? -1) > winnerAt) { winner = rr; winnerVia = cr.via; winnerAt = ledgerAt ?? -1; }
      } catch {} }
    if (winner) { try { winner.missionKills = (winner.missionKills || 0) + 1; if (typeof noteHuntLootDeath === "function") noteHuntLootDeath(winner, dead); } catch {} }
  }
  if (dead.typeId === BOT_ID) {
    const oid = dp(dead, "cb_owner", "");
    if (oid) { wdps(`cb_savedinv:${oid}`, JSON.stringify(serializeInv(dead))); const rr = bots.get(dead.id); if (rr?.equipCore) { try { wdps(`cb_saved_equip:${oid}`, rr.equipCore.serialize()); } catch {} } const p = getPlayer(oid); if (p) say(p, dead, "……少し、休みます。リモコンで呼んでください。中身は保持しています", true); }
    try { const rr2 = bots.get(dead.id); if (rr2) bodies.release(rr2); } catch {}
    bots.delete(dead.id);
  }
});
world.afterEvents.playerSpawn.subscribe((ev) => { const ort = ownerRt.get(ev.player.id) || {}; ort.spawnAt = Date.now(); ort.lastMoveAt = Date.now(); ownerRt.set(ev.player.id, ort); });
world.afterEvents.playerBreakBlock.subscribe((ev) => { const ort = ownerRt.get(ev.player.id) || {}; ort.breakAt = Date.now(); try { ort.breakLoc = ev.block?.location ? { x: ev.block.location.x, y: ev.block.location.y, z: ev.block.location.z } : null; } catch { ort.breakLoc = null; } ownerRt.set(ev.player.id, ort); }); // WORKGLANCE-01 (cycle1728): keep event cell for the glance
world.afterEvents.playerPlaceBlock.subscribe((ev) => { const ort = ownerRt.get(ev.player.id) || {}; ort.placeAt = Date.now(); try { ort.placeLoc = ev.block?.location ? { x: ev.block.location.x, y: ev.block.location.y, z: ev.block.location.z } : null; } catch { ort.placeLoc = null; } ownerRt.set(ev.player.id, ort); }); // WORKGLANCE-01 (cycle1728)
system.runInterval(() => { for (const p of world.getAllPlayers()) { const ort = ownerRt.get(p.id) || {}; try { const v = p.getVelocity(); if (Math.abs(v.x) + Math.abs(v.z) > 0.05) ort.lastMoveAt = Date.now(); } catch {} ownerRt.set(p.id, ort); } }, 20);

// チャット反応（v0.3.0）: 入力正規化 → 提案収集（指示/QA/ツール/知識/ロア/雑談）→ chat_arbiter 調停 → 応答
// 勝者が無ければ composer のフォールバック（成功応答で streak リセット）。
function convOf(r) {
  if (!r.conv) { try { r.conv = createConversation(); } catch { r.conv = null; } }
  return r.conv || { hear() {}, noteBot() {}, resolveReference: () => null, matchesPrev: () => false, getContext: () => ({}) };
}
function matchCat(cats, msg, needPrev, r, conv) {
  for (const cat of cats) {
    if (needPrev) {
      let ok = false; try { ok = !!conv.matchesPrev(cat.prev || []); } catch {}
      if (!ok) ok = !!(r.lastTopic && Date.now() - r.lastTopicAt < 90000 && (cat.prev || []).includes(r.lastTopic));
      if (!ok) continue;
    }
    let keyLen = 0;
    for (const k of (cat.keys || [])) { const kk = String(k).toLowerCase(); if (kk && msg.includes(kk)) keyLen = Math.max(keyLen, kk.length); }
    if (keyLen > 0) return { cat, keyLen };
  }
  return null;
}
function applyChatAct(p, bot, r, act) {
  if (act === "follow") dps(bot, "cb_mode", "follow");
  if (act === "stay_anchor") { dps(bot, "cb_mode", "stay"); try { const bl = bot.location; setAnchor(bot, r, { x: bl.x, y: groundY(bot.dimension, bl.x, bl.z, bl.y, bl.y), z: bl.z }, bot.dimension.id); } catch { setAnchor(bot, r, { ...bot.location }, bot.dimension.id); } } // BH-04/BH-11: メニュー経路と同形に DP 保存＋地面寄せ
  if (act === "patrol_home") dps(bot, "cb_mode", "work");
  if (act === "return_home") { const h = homeOf(bot); const ep = homeEntryPoint(bot, h); if (ep) r.target = ep; }
  if (act === "go_owner") { try { const want = { x: p.location.x + 1, y: p.location.y, z: p.location.z }; teleportNearOwnerGuarded(bot, r, p.dimension, want, p.location, "owner_go_owner"); } catch {} } // queue3 step2: place ゲート経由
}
function parserOrderToMission(o) {
  const t = o.target || {};
  const hostiles = o.constraints?.hostiles === "engage" ? "fight" : o.constraints?.hostiles === "ignore" ? "ignore" : "avoid";
  const sideTasks = (o.sideTasks || []).map((s) => { const st = s.target || {}; const id = typeof st === "string" ? st : (st.item || st.block || st.entity); return id ? { kind: s.kind === "hunt" ? "hunt" : "gather", target: id, amount: s.amount ?? 8 } : null; }).filter(Boolean);
  const forbiddenTargets = [...new Set((o.negations || []).map((n) => n?.target?.item || n?.target?.block || n?.target?.entity).filter(Boolean))].filter((id) => id !== (t.item || t.block || t.entity));
  const aoId = o.allowOnly?.target ? (typeof o.allowOnly.target === "string" ? o.allowOnly.target : (o.allowOnly.target.item || o.allowOnly.target.block || o.allowOnly.target.entity || null)) : null;
  // SHEAR-HONEST-01 (0-N5, cyc2452): 毛刈り意図の羊毛注文は、使わないハサミ指定を消費し
  // (調達・装備・「ハサミでやります」を出さない)、方式明示の印だけを mission へ保持する。
  const shearDisc = shearDisclosureFor({ tool: o.tool, target: t.item || t.block || null, raw: o.raw, kind: o.kind });
  const mo = { kind: o.kind === "hunt" ? "hunt" : o.kind === "goto" ? "goto" : "gather", give: o.kind === "give", target: t.item || t.block || t.entity || null, amount: orderAmountOrDefault(o), constraints: { hostiles, forbiddenTargets, caps: Array.isArray(o.caps) ? o.caps : [], window: o.constraints?.window ? { raw: o.constraints.window.raw || "", kind: o.constraints.window.kind || "" } : null, allowOnly: aoId ? { target: aoId, verb: o.allowOnly.verb ?? null } : null }, sideTasks, returnTo: o.returnTo === "home" ? "home" : "owner", name: t.name || null, tool: shearDisc ? null : (o.tool ?? null), shearHonest: !!shearDisc, placement: o.placement ?? null, gearSet: Array.isArray(o.gearSet) ? o.gearSet : null, area: (o.area && Number.isFinite(o.area.x) && Number.isFinite(o.area.y) && Number.isFinite(o.area.z)) ? { x: o.area.x, y: o.area.y, z: o.area.z, dim: o.area.dim ?? null } : null }; // 0-C2 (cycle1215): caps を mission 制約へ同梱 (保持のみ)。0-C4 (cycle1321): 道具と設置位置も保持する。R-C2-4 (cyc2380): window 写しも保持する。R-C2-6 U6-2 (cyc2384): 注文自身の allowOnly も写す (永続化はしない)
  if (mo.kind === "hunt" && typeof mo.target === "string" && mo.target && !mo.target.includes(":")) mo.target = "minecraft:" + mo.target; if (mo.kind === "hunt" && !(typeof o.amount === "number") && /(攻撃|倒し|倒せ|やっつけ|殴っ|叩い|仕留め)/.test(String(o.raw || ""))) mo.amount = 1; /* S304-004 (v0.5.312): 討伐の対象 ID を名前空間つきに (素の "cow" は実体 "minecraft:cow" と一致せず、彼女は一度も対象を見つけていなかった)。「攻撃して/倒して」の個数省略はその1頭 (旧既定32は「狩って」等のまま) */ try { mo.dual = makeOrderGoal(o, mo); } catch { mo.dual = null; } // R02 U4: 言語由来 Goal の影同伴 (記録のみ・読み手なし。mission への保持は mission.js の order 写しが担う)
  return mo;
}

// Phase5 否定配線 (NEGW): 禁止・聞き返しは mission を作らない。記録と復唱/聞き返しのみ。
const FORBID_VERB_JP = { gather: "集めません", build: "作りません", hunt: "倒しません", deliver: "持ってきません" };
function recordSessionForbids(bot, r, o) {
  if (!Array.isArray(r.sessionForbids)) r.sessionForbids = [];
  for (const n of o?.negations || []) {
    const id = n?.target?.item || n?.target?.block || n?.target?.entity || null;
    if (!id) continue;
    const nid = normForbiddenId(id); // forbids G4-3 (cycle0505): 記録側も norm してから dedupe/保存する
    if (!r.sessionForbids.some((f) => normForbiddenId(f.target) === nid && f.verb === (n.verb ?? null))) r.sessionForbids.push({ target: nid, verb: n.verb ?? null, at: Date.now() });
  }
  let evictedForbids = []; // EVICT-U1-b (cyc2408): 切り捨てで脱落した禁止対象を呼び出し側へ返し、受理発話で通知する (無言脱落の解消。枠32と意味論は不変)
  if (r.sessionForbids.length > 32) { const keptF = r.sessionForbids.slice(-32); evictedForbids = [...new Set(r.sessionForbids.filter((f) => !keptF.includes(f)).map((f) => f.target))]; r.sessionForbids = keptF; }
  try { dps(bot, "cb_forbids", serializeForbids(r.sessionForbids)); } catch {} // Phase5 (cycle1923): 再召喚・再起動を跨いで禁止を保持する // cycle2036: 保存を serializeForbids へ統一 (非文字列 verb の復元時拡大を防ぐ)
  return evictedForbids;
}
function forbidTargetName(n) { return n?.target?.name || nameOfItem(n?.target?.item || n?.target?.block || n?.target?.entity || ""); }
// 0-C2 (cycle1604): allowOnly の代入と DP 保存は必ずこの1点を通す (保存漏れで再召喚時に静かに消える事故の再発防止)
function setAllowOnly(bot, r, v) { try { r.allowOnly = v; dps(bot, "cb_allowonly", serializeAllowOnly(v)); } catch {} }
// 0-C2 (cyc2020): caps の代入と DP 保存は必ずこの1点を通す (allowOnly と同型。保存漏れで再召喚時に静かに消える事故の再発防止)
function setCaps(bot, r, v) { try { r.caps = v; dps(bot, "cb_caps", serializeCaps(v)); } catch {} }
// 0-C2 (cycle1604): 制限の解除。allowOnly と sessionForbids の両方へ適用し、両 DP キーを保存する。
// scope:"all" は allowOnly のみ全解除する (禁止の一括解除は誤爆範囲が大きいため対象指定がある場合だけ外す)。
function releaseRestrictions(bot, r, o) {
  const tid = o.releaseTarget?.item || o.releaseTarget?.block || o.releaseTarget?.entity || null;
  let changed = false; const notes = [];
  try {
    const before = r.allowOnly;
    const after = o.releaseScope === "all" ? clearAllowOnly(before, null) : (tid ? clearAllowOnly(before, tid) : before);
    if (after !== before) { setAllowOnly(bot, r, after); changed = true; notes.push("限定は外しました"); }
  } catch {}
  if (tid) {
    try {
      const res = removeSessionForbids(r.sessionForbids, tid);
      if (res.removed.length) { r.sessionForbids = res.list; dps(bot, "cb_forbids", serializeForbids(res.list)); changed = true; notes.push(`${o.releaseTarget?.name || nameOfItem(tid)}は対象に戻します`); }
    } catch {}
    try { // 0-C2 (cyc2020): 対象指定の解除はその対象の上限も外す (従来は解除経路自体が無かった)
      const beforeCaps = Array.isArray(r.caps) ? r.caps : [];
      const keptCaps = beforeCaps.filter((c) => { const ct = typeof c?.target === "string" ? c.target : (c?.target?.item || c?.target?.block || c?.target?.entity || null); return !ct || normForbiddenId(ct) !== normForbiddenId(tid); });
      if (keptCaps.length !== beforeCaps.length) { setCaps(bot, r, keptCaps); changed = true; notes.push(`${o.releaseTarget?.name || nameOfItem(tid)}の上限は外しました`); }
    } catch {}
  }
  if (o.releaseScope === "all") { // 0-C2 (cyc2020): 全解除は上限も全て外す (allowOnly の全解除と揃える)
    try { if (Array.isArray(r.caps) && r.caps.length) { setCaps(bot, r, []); changed = true; notes.push("上限は外しました"); } } catch {}
  }
  return { changed, notes };
}
// P5-R04: 実行中 mission への訂正 (対象/数量の差し替え) の実行。
function applyMissionCorrection(p, bot, r, o) {
  const corr = o.correctionOfMission;
  const old = r.mission;
  if (r.ltLegActive || r.pendingAfterTool || r.longtask) return applyLongTaskCorrection(p, bot, r, o); // S304-008 (v0.5.309): 長期タスクは mission の有無 (工程の合間・クラフト中) に関係なく先に受ける。従来は合間だと下の行で無言 false だった
  if (!old || (old.status !== "active" && old.status !== "suspended")) return false; // S304-008 (v0.5.305): 長期タスク中の訂正は工程を組み直して反映 (従来は拒否)
  const bo = old.order || {};
  const oldMain = (old.steps || []).find((s) => s && (s.type === "gather_block" || s.type === "hunt_entity"));
  const mo = { kind: bo.kind || "gather", give: !!bo.give, dual: bo.dual ?? null, target: bo.target ?? null, amount: bo.amount ?? null, constraints: bo.constraints || { hostiles: "avoid", forbiddenTargets: [], caps: [], window: null }, sideTasks: Array.isArray(bo.sideTasks) ? bo.sideTasks : [], returnTo: bo.returnTo || "owner", name: bo.name ?? null, tool: bo.tool ?? null, placement: bo.placement ?? null, dialogPolicy: bo.dialogPolicy ?? null, gearSet: Array.isArray(bo.gearSet) ? bo.gearSet : null };
  if (corr.type === "target") {
    const nm = parserOrderToMission(o);
    mo.target = nm.target; mo.name = nm.name ?? null; mo.dual = nm.dual ?? null;
    if (typeof o.amount === "number" && o.amount > 0) mo.amount = o.amount;
    mo.sideTasks = [];
  } else if (corr.type === "amount") {
    if (corr.amountOp === "scale") mo.amount = Math.max(1, Math.ceil((bo.amount ?? 1) * (corr.scale || 1)));
    else if (typeof corr.amount === "number" && corr.amount > 0) mo.amount = corr.amount;
    else return false;
  } else return false;
  cancelMission(bot, p, r, true);
  startMission(bot, p, r, mo);
  if (corr.type === "amount" && r.mission && r.mission !== old) {
    try {
      const ns = (r.mission.steps || []).find((s) => s && (s.type === "gather_block" || s.type === "hunt_entity"));
      if (ns && oldMain) { ns.have = oldMain.have || 0; ns.banked = oldMain.banked || 0; ns.lastHave = oldMain.lastHave || 0; persistMission(bot, r, true); }
    } catch {}
  }
  say(p, bot, corr.type === "target" ? `分かりました。${mo.name || "対象"}に変えます` : `分かりました。${mo.amount}個に変えます`, true);
  return true;
}

function startOrderFromParser(p, bot, r, o) { try { if ((r.mission?.order?.initiative && (r.mission.status === "active" || r.mission.status === "suspended")) || r.longtask?.initiative) { if (r.longtask) abortLongTask(bot, null, r); if (r.mission) cancelMission(bot, p, r, true); try { noteFail(bot, "initiative:yield", new Error(o?.kind || "")); } catch {} } } catch {} /* INITIATIVE-01: 自発の作業は主人の指示で黙って譲る */ if (o && o.target && o.target.entity === "nearby") { const rs = resolveNearbyHuntTarget(bot, r); if (!rs) { say(p, bot, "攻撃する相手が、近くに見当たりません。相手の名前を言ってください", true); return; } o = { ...o, target: { ...o.target, entity: rs.id, name: rs.name } }; } if (o && o.kind === "return_home" && o.constraints?.condition && !homeOf(bot)) { say(p, bot, "拠点がまだ登録されていません。先に「ここを拠点にして」と言ってください。この指示は受けていません", true); return; } if (o && o.returnCondition) { const rc = o.returnCondition; o = { ...o }; delete o.returnCondition; const res0 = startOrderFromParser(p, bot, r, o); armReturnCondition(p, bot, r, rc); return res0; } // S304-004/010/011 (v0.5.305)
  // P5-R04: 訂正と判定できた発話だけ、mission ガード群より手前で差し替えへ分岐する。
  if (o && o.correctionOfMission) { return applyMissionCorrection(p, bot, r, o); }
  // 0-C2 (cycle1215): 条件付き注文は即時発行しない。条件を保持して保留し、その旨を返す。
  if (o.constraints?.condition) {
    // R-C2-2 (cyc2372): 評価方法が無い条件 (custom 等) は発火口が無いため保留にしない。
    // 「保留します」と受理したように見せず、その場で何ができないかを明示する (0-C7)。
    if (!isEvaluableCondition(o.constraints.condition)) {
      say(p, bot, `その条件「${o.constraints.condition.raw || "その条件"}」は、私では判定できません。条件が来ても自動では始められないので、この指示は受けていません。条件なしで頼むか、条件が来たときに声をかけてください`, true);
      return;
    }
    // R-C2-1 (cyc2374): 既存の条件保留がある場合は無言で上書きせず、置換した事実を明示する。保持形・TTL・上書き自体の挙動は変えない。
    const replacedPending = !!r.pendingConditionOrder;
    try { setPendingCondition(bot, r, { order: o, at: Date.now(), ownerId: p?.id ?? null }); } catch {}
    // R-C2-4 (cyc2380): window 形は「その間だけ動いて、終わったら止める」ことを受理時点で伝える。
    if (o.kind === "return_home") say(p, bot, `分かりました。${replacedPending ? "前の条件の指示は置き換えます。" : ""}${o.constraints.condition.raw}、拠点へ戻ります。それまでは保留します`, true);
    else if (conditionRole(o.constraints.condition) === "window") say(p, bot, `分かりました。${replacedPending ? "前の条件の指示は置き換えます。" : ""}${o.constraints.condition.raw}だけ、${o.target?.name || "その対象"}${o.amount ? o.amount + "個" : ""}の指示をします。その間が終わったら止めます`, true);
    else say(p, bot, `分かりました。${replacedPending ? "前の条件の指示は置き換えます。" : ""}${o.constraints.condition.raw}、${o.target?.name || "その対象"}${o.amount ? o.amount + "個" : ""}の指示を始めます。それまでは保留します`, true);
    try { weatherUnknownNotice(p, bot, o.constraints.condition); } catch {} return;
  }
  // 0-C2 (cycle1215): 上限だけの発話 (kind:"cap") は禁止として記録せず、上限として保持する。
  if (o.kind === "cap") {
    const list = (o.caps || []).filter((c) => c?.target);
    let evictedCaps = []; // EVICT-U1 (cyc2408): (a) 蓄積を mergeCaps 経由にして同一 target+verb の言い直しが席を消費しないようにする (mergeCaps は at を落とすが caps の読み手・serialize は at を使わない) (b) 17件超で脱落した古い上限は受理発話で通知する。枠16は不変 (枠拡大は EVICT-U2 裁定待ち)
    try { const mergedCapsNow = mergeCaps(Array.isArray(r.caps) ? r.caps : [], list.map((c) => ({ target: c.target?.item || c.target?.block || c.target?.entity || null, cap: c.cap, verb: c.verb ?? null, at: Date.now() }))); const keptCapsNow = mergedCapsNow.slice(-16); evictedCaps = mergedCapsNow.filter((c) => !keptCapsNow.includes(c)).map((c) => nameOfItem(c.target) || c.target); setCaps(bot, r, keptCapsNow); } catch {}
    if (list.length) say(p, bot, `分かりました。${list.map((c) => `${c.target?.name || ""}は${c.cap}までです`).join("。")}。それ以上はしません${evictedCaps.length ? `。古い上限が件数の上限のため外れました: ${evictedCaps.join("、")}` : ""}`, true);
    else say(p, bot, "分かりました。その上限で止めます", true);
    return;
  }
  // 0-C2 (cycle1604): 制限の解除は forbid 分岐より前に処理する (否定経路へ流すと再び禁止になる)
  if (o.kind === "unforbid") {
    const rel = releaseRestrictions(bot, r, o);
    if (rel.changed) say(p, bot, `分かりました。${rel.notes.join("。")}。`, true);
    else if (o.releaseScope === "all") say(p, bot, "分かりました。限定はかかっていません", true);
    else say(p, bot, "その対象への制限は、かかっていません", true);
    return;
  }
  // Phase5 否定配線: build/gather の mission 実行中ガードより前に置くこと
  if (o.kind === "forbid") {
    const evictedForbids = recordSessionForbids(bot, r, o) || []; // EVICT-U1-b (cyc2408): 脱落した古い禁止は受理発話で通知する
    const list = (o.negations || []).filter((n) => n?.target);
    if (list.length === 0) { say(p, bot, "分かりました。その件はしません", true); return; }
    const parts = list.map((n) => `${forbidTargetName(n)}は${n.verb ? (FORBID_VERB_JP[n.verb] || "しません") : "対象にしません"}`);
    say(p, bot, `分かりました。${parts.join("。")}。${evictedForbids.length ? `古い禁止が件数の上限のため外れました: ${evictedForbids.map((id) => nameOfItem(id) || id).join("、")}` : ""}`, true);
    const m = r.mission;
    if (m && m.status === "active" && !r.ltLegActive) {
      const hit = list.find((n) => (n.target?.item || n.target?.block || n.target?.entity) === m.order?.target && (n.verb == null || n.verb === m.order?.kind || (n.verb === "deliver" && m.order?.kind === "gather")));
      if (hit) { cancelMission(bot, p, r, true); say(p, bot, `今の指示も止めました。${forbidTargetName(hit)}が対象でした`, true); }
    }
    return;
  }
  if (o.kind === "clarify") {
    // 0-C2 (cycle1215): 「X以外は〜しないで」は X が唯一の許可対象。X を禁止に記録せず allowOnly として保持する (逆転の是正)。
    if (o.allowOnly?.target) {
      setAllowOnly(bot, r, { target: o.allowOnly.target?.item || o.allowOnly.target?.block || o.allowOnly.target?.entity || null, verb: o.allowOnly.verb ?? null, at: Date.now() });
      say(p, bot, `分かりました。${forbidTargetName({ target: o.allowOnly.target })}以外は対象にしません`, true);
      // 0-C2 (cycle1604, A02-P3): 設定時点で実行中の mission が許可外なら、forbid 分岐と同形に止める
      // ALLOWONLY-MIDMISSION-SCOPE-01 (cyc2425): 反映範囲を主目標の単独 mission から広げる。
      // (b) 長期タスクは最終目標を leg 免除と切り分けて検査する (leg 自体=手段は止めない)。
      // (a) 主目標が許可内なら、許可外の寄り道 (side_collect) ステップを剪定する。
      try {
        const lt = r.longtask;
        if (lt?.target && !isAllowedByAllowOnly(r.allowOnly, lt.target, null)) {
          say(p, bot, "長期タスクも止めました。許可された対象ではありませんでした", true);
          abortLongTask(bot, p, r); // TOOLCHAIN-LT-RESIDUE-01 (cyc2444): 母数外の同型中断も共通畳みへ (非 return 形)
        }
        const m = r.mission;
        if (m && m.status === "active" && !r.ltLegActive && m.order?.target && !isAllowedByAllowOnly(r.allowOnly, m.order.target, m.order?.kind)) { cancelMission(bot, p, r, true); say(p, bot, "今の指示も止めました。許可された対象ではありませんでした", true); }
        else if (m && m.status === "active") { const pruned = pruneDisallowedSideSteps(m, r.allowOnly); if (pruned > 0) persistMission(bot, r, true); }
      } catch {}
      return;
    }
    const reason = o.unresolved?.[0]?.reason || "";
    // Phase5 clarify保持: 聞き返した内容を会話状態へ1件だけ保持し、次の短い回答で再開できるようにする
    try {
      const cands = (o.retainedCandidates || []).slice(0, 2);
      const _cc = convOf(r); if (_cc?.setPendingClarify) _cc.setPendingClarify({
        slot: o.unresolved?.[0]?.slot || "target",
        reason,
        unresolvedAll: o.unresolved || [],
        negations: o.negations || [],
        retainedCandidates: cands,
        candidates: cands.map((c) => { const tg = c?.target || {}; return { id: tg.item || tg.block || tg.entity || null, label: tg.name || "", kind: tg.entity ? "entity" : "item" }; }),
        known: { constraints: o.constraints || null, returnTo: o.returnTo || "owner", raw: o.raw || null, amount: o.unresolved?.[0]?.amount ?? o.amount ?? null, verb: o.unresolved?.[0]?.verb ?? null }, // S304-016 (v0.5.309): 代名詞注文の個数・動詞を回答へ引き継ぐ
        lastClarifyText: null,
      });
    } catch {}
    persistConv(bot, r); // P5-R03: 聞き返しの保持は会話状態の変化点として保存する
    const nm = (o.negations || []).find((n) => n?.target);
    if (reason === "excluded_only") { try { recordSessionForbids(bot, r, { negations: o.unresolved?.[0]?.negations?.length ? o.unresolved[0].negations : (o.negations || []) }); } catch {} say(p, bot, `分かりました。${nm ? forbidTargetName(nm) + "は対象にしません" : "その対象は外します"}。では、何を対象にしましょうか`, true); } // forbids G5-a (cycle0423): 発話で約束した除外をセッション禁止にも記録する (correction_without_base では記録しない)
    else if (reason === "gather_target_is_entity") say(p, bot, `${o.target?.name || "その生き物"}そのものは集められません。欲しい品物の名前で教えてください`, true); // 0-C4 R-C4-3 (cyc2373)
    else if (reason === "correction_without_base") { const _cn = (o.retainedCandidates || []).map((c) => c?.target?.name || c?.name).filter(Boolean); say(p, bot, _cn.length >= 2 ? `${nm ? forbidTargetName(nm) + "ではない、ですね" : "訂正ですね"}。1つ目: ${_cn[0]}／2つ目: ${_cn[1]} のどちらですか。「1つ目」「2つ目」でも答えられます` : `${nm ? forbidTargetName(nm) + "ではない、ですね" : "訂正ですね"}。${o.retainedCandidates?.[0]?.name ? `${o.retainedCandidates[0].name}でよろしいですか` : "正しい対象を教えてください"}`, true); } // P5-R07 (cyc2584): 候補2件は選択肢を提示する (回答側は既存の序数受理)
    else if (reason === "chainmail_not_craftable") say(p, bot, "鎖の防具は作れません。作業台にレシピがありません。別の素材で、部位と一緒に言ってください", true); // 0-F R-5 (cyc2392)
    else if (reason === "netherite_upgrade_only") say(p, bot, "ネザライト防具は、直接は作れません。ダイヤ防具を鍛冶で強化する形です。ダイヤの部位で言ってください", true); // 0-F R-5 (cyc2392)
    else if (reason === "armor_part_without_material") say(p, bot, "どの素材か分かりません。ダイヤや鉄など、素材と部位を一緒に言ってください", true); // 0-F R-5 (cyc2392)
    else if (reason === "condition_sequence_unsupported") say(p, bot, "条件の前の行動と、条件が来てからの行動を続けて行う形は、まだできません。分けて頼んでください。この指示は受けていません", true); // P5-R05 形S
    else if (o.unresolved?.[0]?.pronoun) { const u0 = o.unresolved[0]; let recent = []; try { recent = (r.recentTargets || []).slice(-3).map((id) => nameOfItem(id)).filter(Boolean); } catch {} const ex = recent.length ? recent.join("、") : "原木、丸石、鉄"; say(p, bot, `「${String(o.raw || "").match(/^(アレ|あれ|ソレ|それ|コレ|これ|アイツ|あいつ|例のやつ|例の(?:アレ|あれ)|あのやつ|あの(?:アイテム|素材))/)?.[1] || "それ"}」は何のことですか？ たとえば${ex}など、名前で教えてください${u0.amount ? `（${u0.amount}個${u0.verb === "build" ? "作ります" : u0.verb === "hunt" ? "狩ります" : "集めます"}）` : ""}`, true); try { noteFail(bot, "clarify:pronoun", new Error(String(o.raw || ""))); } catch {} } else say(p, bot, "何を指しているか分かりませんでした。名前で教えてください", true); // S304-016 (v0.5.309)
    return;
  }

  // SHEAR 否定併記形 (0-N5 残存, cyc2457 A03 裁定 (b), cyc2458): 羊の討伐が禁止された羊毛集めは、
  // 禁止に反する討伐方式で受理せず、手段が無いことを明示して開始しない (0-C7)。
  // 禁止自体は通常の混在注文と同形にセッション禁止へ記録する (開始直前の G5-b 記録と同基準)。
  if (shearForbidBlockFor({ target: o.target?.item || o.target?.block || null, kind: o.kind, negations: o.negations })) {
    if ((o.negations || []).length) { try { recordSessionForbids(bot, r, { negations: (o.negations || []).filter((n) => { const nid = n?.target?.item || n?.target?.block || n?.target?.entity; return nid && nid !== (o.target?.item || o.target?.block || o.target?.entity); }) }); } catch {} }
    say(p, bot, SHEAR_FORBID_BLOCK_NOTE, true);
    return;
  }
  // O5-KURE-GIVE-01 (cyc2517): 「くれ」は受け渡し要求。所持が足りれば調達せずその場で
  // 要求個数だけ渡し、不足すれば give 印つきで調達する (完了納品も要求個数だけ。doDeliver)。
  if (o.kind === "give") {
    const mo = parserOrderToMission(o);
    if (!mo.target) { say(p, bot, "対象が分かりませんでした。素材の名前を入れて、もう一度どうぞ", true); return; }
    // 受理時点の上限明示 (0-C7): 黙って丸めない
    if (typeof mo.amount === "number" && mo.amount > 10000) {
      mo.amount = 10000;
      say(p, bot, `上限は10,000個です。${mo.name || "その品物"}は10,000個で受けます`, true);
    }
    if (r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) { say(p, bot, "今の指示の途中です。やめるなら「やめて」と言ってください", true); return false; }
    let have = 0; try { have = countOfGroup(countInv(bot), mo.target); } catch { have = 0; }
    if (have >= mo.amount) {
      const moved = deliverAmountToOwner(bot, p, mo.target, mo.amount);
      if (moved > 0) { say(p, bot, `${mo.name || "その品物"}を${moved}個、渡しました`, true); return; }
      say(p, bot, "渡せませんでした。あなたの荷物に空きを作ってください", true); return;
    }
    if ((o.negations || []).length) { try { recordSessionForbids(bot, r, { negations: (o.negations || []).filter((n) => { const nid = n?.target?.item || n?.target?.block || n?.target?.entity; return nid && nid !== mo.target; }) }); } catch {} }
    startMission(bot, p, r, mo);
    return;
  }
  if (o.kind === "free") { dps(bot, "cb_mode", "free"); say(p, bot, "おまかせ、了解です。状況は私が見ます", true); return; }
  if (o.kind === "escort") { dps(bot, "cb_mode", "follow"); say(p, bot, "分かりました。そばを離れません", true); return; }
  if (o.kind === "watch") { applyChatAct(p, bot, r, "stay_anchor"); say(p, bot, "分かりました。ここで見張ります。敵が近づけば対応します", true); return; }
  if (o.kind === "return_home") { // P5-R06 (COND-RETURN-01) V2: 発火後の帰還はラッチで保持する (cyc2579 C-P3-1 差し戻し対応)
    // RETURN-LATCH-STARVE-01: busy (3-phase, same as tickPendingCondition) -> explicit refusal, no latch
    if ((r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) || r.longtask || r.buildPlan) { say(p, bot, "今の指示の途中です。やめるなら「やめて」と言ってください", true); return; }
    const ep = homeEntryPoint(bot, homeOf(bot));
    if (!ep) { say(p, bot, "帰る場所が、まだ登録されていません。拠点を登録してから頼んでください", true); return; }
    applyChatAct(p, bot, r, "return_home");
    try { r.returnLatch = { ep: { x: ep.x, y: ep.y, z: ep.z }, dim: bot.dimension.id, at: Date.now() }; } catch {} // 消費は本体ループの上書き節より前 (P3'-D)
    say(p, bot, "分かりました。拠点へ戻ります", true); return;
  }
  if (o.kind === "build") {
    // 0-C4 R-C4-2 (cyc2376): 設置位置は受理した同一呼び出しの中で、発話時点のスナップショット
    // (発話者セル・次元・向き) に対して解決して凍結し、既存の startBuild/tickBuild へ渡す。
    // tick を跨いだ解決はしない (所有者が移動した後の現在位置では解決しない)。
    let placementSnap = null;
    if (o.placement && o.target) {
      try {
        const yaw = Number(p.getRotation?.().y);
        let viewDir = null;
        if (Number.isFinite(yaw)) { const rad = yaw * Math.PI / 180; const vx = -Math.sin(rad), vz = Math.cos(rad); viewDir = Math.abs(vx) >= Math.abs(vz) ? { x: Math.sign(vx), z: 0 } : { x: 0, z: Math.sign(vz) }; }
        placementSnap = { ownerPos: { x: Math.floor(p.location.x), y: Math.floor(p.location.y), z: Math.floor(p.location.z) }, dim: (() => { try { return p.dimension?.id ?? null; } catch { return null; } })(), viewDir };
        r.pendingPlacement = { target: o.target?.block || o.target?.item || null, name: o.target?.name || null, placement: o.placement, at: Date.now(), ownerPos: placementSnap.ownerPos, dim: placementSnap.dim, viewDir: placementSnap.viewDir };
      } catch {}
    }
    const nm = o.target?.name || "";
    const bp = BLUEPRINTS.find((b) => nm && (b.name.includes(nm) || nm.includes(b.name) || b.id === nm));
    if (o.placement && o.target?.block && placementSnap) {
      if (bp && o.placement.mode === "relative") { // 設計 §4 Step 4: 図面原点の相対指定は未定義。黙って発話者位置に建てない
        try { r.pendingPlacement = null; } catch {}
        say(p, bot, "設置場所つきの建築は、まだできません。場所なしで頼んでください", true); return;
      }
      if (!bp) {
        if (r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) { say(p, bot, "今の指示の途中です。やめるなら「やめて」と言ってください", true); return false; }
        const itemId = placementItemIdOf(o.target);
        // PLACE-ANCHOR-01 (0-N6, cyc2451): 基準物が辞書で解決できなかった設置は、
        // 発話者基準へ無言で倒さず明示して止める (0-C7 の原則)。
        if (o.placement.anchorUnresolved) { say(p, bot, `設置先の「${o.placement.anchorName || "基準"}」が何か分かりませんでした。分かる名前で教えてください`, true); return; }
        const anchorExpected = !!(o.placement.anchor && (o.placement.anchor.block || o.placement.anchor.item));
        let anchorCell = null;
        if (anchorExpected) { try { anchorCell = scanBlockNear(bot, r, placementItemIdOf(o.placement.anchor)); } catch {} }
        const res = resolvePlacement({ placement: o.placement, ownerPos: placementSnap.ownerPos, viewDir: placementSnap.viewDir, anchorCell, anchorExpected });
        try { r.pendingPlacement = null; } catch {} // 設置分岐に入ったら成功・失敗を問わず消費する (残留を仕様にしない)
        if (!res.ok) {
          if (res.reason === "anchor_not_found") say(p, bot, `${o.placement.anchor?.name || "設置先"}が、近くに見つかりません`, true);
          else say(p, bot, "設置する場所が決められませんでした。場所を変えて、もう一度どうぞ", true);
          return;
        }
        let occ = null; try { occ = (p.dimension || bot.dimension).getBlock(res.cell); } catch {}
        if (occ && occ.typeId && occ.typeId !== "minecraft:air") { say(p, bot, "そこには、もう別のものがあります。置けませんでした", true); return; }
        const amount = Math.max(1, Math.floor(o.amount ?? 1));
        const relCells = amount > 1 ? linkedPlacementCells(amount, placementSnap.viewDir) : [{ dx: 0, dy: 0, dz: 0 }];
        const cells = relCells.map((c) => ({ ...c, item: itemId }));
        if (amount > 1) say(p, bot, `${nm}を${amount}個、置きます`, true);
        startBuild(bot, p, r, nm || "設置", cells, res.cell, true, o.constraints?.window || null); // WINDOW-END-BUILDPLAN-SCOPE-01 (cyc2429)
        return;
      }
    }
    if (!bp) {
      // v0.4.67: 図面が無くても、クラフトで作れる物 (道具・かまど・インゴット等) なら長期タスクとして作る
      const mo0 = parserOrderToMission(o);
      // 0-F2 (cyc2003): 防具一式は4部位すべて作製可能か先に検証し、最初の部位を開始して残りを
      // pendingGearSet へ保持する (finishMission が完了ごとに次部位を開始する)。
      if (Array.isArray(o.gearSet) && o.gearSet.length > 1) {
        // 0-F R-7b U7-3 (cyc2398): セット数ぶん部位列を展開し、既存 pendingGearSet へ流す
        // (sets=1 では従来と完全一致)。検証はセット数ぶんの amount で行う。
        // U-F-PARTQTY-01 (cyc2411): 部位ごと個数 gearCounts がある場合は、展開は
        // 「セット数 × 各部位をその部位の個数ぶん繰り返す」、検証 amount は部位ごとに
        // (個数 × セット数) とする。gearCounts が無い場合は従来と完全一致。
        const gearSetsN = Math.max(1, Math.floor(o.amount ?? 1));
        const gearCounts = Array.isArray(o.gearCounts) ? o.gearCounts : null;
        const gearSeq = [];
        for (let i = 0; i < gearSetsN; i++) o.gearSet.forEach((gid, gi) => { const n = Math.max(1, Math.floor(gearCounts?.[gi] ?? 1)); for (let j = 0; j < n; j++) gearSeq.push(gid); });
        let allOk = true;
        for (let gi = 0; gi < o.gearSet.length; gi++) { const gid = o.gearSet[gi]; let ok = false; try { const pl = planLongTask({ target: "minecraft:" + gid, amount: Math.max(1, Math.floor(gearCounts?.[gi] ?? 1)) * gearSetsN }, countInv(bot), invDurabilityOf(bot)); ok = !!(pl && pl.feasible); } catch {} if (!ok) { allOk = false; break; } }
        if (!allOk) { if (Array.isArray(o.gearPartNames) && o.gearPartNames.length) say(p, bot, `${o.gearMaterial || ""}の${o.gearPartNames.join("と")}は、今の調達経路では作りきれません`, true); else say(p, bot, `${o.gearMaterial || ""}の一式は、今の調達経路では作りきれません。部位ごとに頼んでください`, true); return; }
        if (r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) { say(p, bot, "今の指示の途中です。やめるなら「やめて」と言ってください", true); return false; }
        if (typeof gearPrefetch === "function" && gearPrefetch(p, bot, r, o, gearSeq)) return; r.pendingGearSet = gearSeq.slice(1).map((gid) => "minecraft:" + gid); /* GEAR-PREFETCH-01 (v0.5.313, 項目39 §A): 一式の素材をまとめて先にそろえ、4部位を1つの計画にする */
        savePendingGearSet(bot, r); // 0-F R-2 (cyc2379): 設定と同時に DP へ保存する
        mo0.amount = 1; mo0.target = "minecraft:" + gearSeq[0]; if (gearSeq.length > 1) { try { say(p, bot, gearQueueLine(o, gearSeq), true); } catch {} } // S304-002 (v0.5.305): 部位キュー全体を受付時に明示 (先頭部位の「1個」だけを言っていた)
        startMission(bot, p, r, mo0);
        return;
      }
      let craftable = false;
      if (mo0.target) {
        mo0.amount = o.amount ?? 1;
        for (const t of [mo0.target, String(mo0.target).includes(":") ? null : "minecraft:" + mo0.target]) { if (!t || craftable) continue; try { const pl = planLongTask({ ...mo0, target: t }, countInv(bot), invDurabilityOf(bot)); if (pl && pl.feasible) { craftable = true; mo0.target = t; } } catch {} }
      }
      if (!craftable) { say(p, bot, "その建物は、まだ図面がありません。……小屋なら建てられます", true); return; }
      if (r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) { say(p, bot, "今の指示の途中です。やめるなら「やめて」と言ってください", true); return false; }
      startMission(bot, p, r, mo0);
      return;
    }
    if (r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) { say(p, bot, "今の指示の途中です。やめるなら「やめて」と言ってください", true); return false; }
    startBuild(bot, p, r, bp.name, buildOrderOf(bp.blocks), p.location, true, o.constraints?.window || null); // WINDOW-END-BUILDPLAN-SCOPE-01 (cyc2429)
    return;
  }
  const mo = parserOrderToMission(o);
  if (!mo.target && mo.kind !== "goto") { say(p, bot, "対象が分かりませんでした。素材の名前を入れて、もう一度どうぞ", true); return; }
  if (r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) { say(p, bot, "今の指示の途中です。やめるなら「やめて」と言ってください", true); return false; } // SUSPENDED-ORDER-REPLACE-SILENT-01 (cyc2471)
  // forbids G5-b (cycle0855): 混在注文の negations もセッション禁止へ記録する (単独 forbid・clarify 除外と統一する裁定)。
  // 肯定対象自身は parserOrderToMission と同じく除外する (自己禁止の防止)。記録は mission が実際に始まる直前でのみ行う。
  if ((o.negations || []).length) { try { recordSessionForbids(bot, r, { negations: (o.negations || []).filter((n) => { const nid = n?.target?.item || n?.target?.block || n?.target?.entity; return nid && nid !== mo.target; }) }); } catch {} }
  startMission(bot, p, r, mo);
}

function handleChatMessage(p, rawIn) {
  const raw = rawIn || "";
  const bot = findBotEntity(p.id); if (!bot) return;
  const r = rt(bot); const now = Date.now();
  r.lastChatAt = now;
  // POLISH-ANIM-HEED-01 (cycle1443): 主人の発言の辺で1回だけ聞き取り視線を記録する (表示層のみ・発話内容には触らない・実機確認待ち)
  try {
    if (!r.heedState) r.heedState = createHeedState();
    const bp = bot.location, op = p.location;
    const dist = bp && op ? Math.hypot(op.x - bp.x, op.y - bp.y, op.z - bp.z) : null;
    let relYaw = null;
    try { const cur = bot.getRotation?.().y; const want = Math.atan2(-(op.x - bp.x), op.z - bp.z) * 180 / Math.PI; if (typeof cur === "number" && Number.isFinite(cur)) relYaw = want - cur; } catch {}
    const fired = noteHeedState(r.heedState, { isOwner: true, addressed: true, distance: dist, relYawDeg: relYaw, sameDimension: bot.dimension?.id === p.dimension?.id, nowMs: now, hasWorkTarget: !!r.work, falling: r.selfFalling === true, flinchActive: isFlinchActive(r.flinchAnimAt, now) });
    if (fired) r.lastHeed = { at: now, relYawDeg: r.heedState.relYawDeg };
  } catch {}
  const msg = raw.toLowerCase();
  const conv = convOf(r);
  let und = null; try { und = understand(raw); } catch {}
  let langIR = null; try { langIR = buildLangIR(und); } catch { langIR = null; } // R01 U1
  if (und?.features?.praise) r.lastPraiseAt = now;
  const ctx = r.lastCtx || buildContext(bot, p).ctx;
  if (handleWorkCoordination(p, bot, r, raw, now)) return; if (handleStructureExploration(p, bot, r, raw, now)) return; if (handleTaskDialog(p, bot, r, raw, now) || handleLocalAdvisor(p, bot, r, raw, now)) return;
  // GATE-CANCEL-3STATE-01 (cyc2620): 中止は mission の状態でなく「畳む対象があるか」で届ける。従来の3分岐は longtask との組合せで届かない・残る欠陥があったため統一する
  if ((r.mission || r.longtask || r.pendingConditionOrder || (r.sustain && r.sustain.phase !== "suspended")) && gateCancel(und?.normalized || raw).fire) {
    const hadMission = !!r.mission, hadLongtask = !!r.longtask, hadPending = !!r.pendingConditionOrder;
    const hadSustain = !!(r.sustain && r.sustain.phase !== "suspended");
    const onlyPending = !hadMission && !hadLongtask && hadPending;
    const onlySustain = !hadMission && !hadLongtask && !hadPending && hadSustain;
    if (onlySustain) {
      // 単位2-c1: sustain 単独の中止は状態を破棄せず suspended へ倒す (E5。鉱場は保持し、再開指示で resume_check から戻れる)。sustain 由来の leg と駆動フラグだけを畳む
      if (r.mineLeg && r.mineLeg.sustain) r.mineLeg = null;
      r.sustainDescent = null; r.spiral = null; r.sustainGeom = null; r.sustainStorage = null; r.sustainReturn = null; r.sustainTool = null; // 単位2-c2b/2-d: 揮発状態も畳む (鉱場状態は保存形で保持)
      const stopLabel = r.sustain?.kind === "pit" ? "露天掘り" : "ブランチマイニング";
      if (r.sustain) r.sustain = { ...r.sustain, stopped: true }; // SUSTAIN-STOP-PERSIST-01 (v0.5.304): 中止の印を保存形へ (再読込後も再開しない)
      suspendSustainState(bot, r);
      r.sustainUserStopped = true; // SUSTAIN-END-01 (v0.5.303): 「やめて」で止めた保留は、60秒冷却の自動再開 (revive) の対象にしない。再開は再指示のみ
      system.run(() => { say(p, bot, `分かりました。${stopLabel}は止めました。鉱場の状態は残してあります`, true); try { conv.hear(raw, "sustain_cancel"); } catch {} });
    } else if (onlyPending) {
      clearPendingCondition(bot, r);
      system.run(() => { say(p, bot, "分かりました。条件の指示は取り下げました", true); try { conv.hear(raw, "pending_condition_cancel"); } catch {} });
    } else {
      system.run(() => {
        cancelMission(bot, p, r, hadLongtask && !hadMission);
        if (hadLongtask) abortLongTask(bot, p, r);
        if (hadLongtask && !hadMission) say(p, bot, "指示、中止しました。……今の作業はここまでです", true);
        try { conv.hear(raw, "mission_cancel"); } catch {}
      });
    }
    return;
  }
  // ① ミッション操作コマンド（調停より優先）
  if (r.mission && r.mission.status === "active") {
    if (/進捗|どうなってる|状況は/.test(raw)) {
      const s = missionSummary(r.mission); const cs = s?.currentStep;
      system.run(() => { say(p, bot, `進捗です。${nameOfItem(s.target)}${cs ? ` ${cs.have}/${cs.need}` : ""}。段階は ${s.stepsDone}/${s.stepsTotal} まで進んでいます`, true); try { conv.hear(raw, "mission_status"); } catch {} });
      return;
    }
  }
  // 0-F3 (cyc2003): ネザーゲート/ポータルの建築は未対応。知識説明へ流して受理したように見せず、
  // できない部分 (フレーム設置・点火・次元移動) をその場で明示する (0-C7 原則)。質問形は対象外。
  if (/(ネザーゲート|ネザーポータル|ポータル)/.test(raw) && /(作って|作る|建てて|建てる|設置)/.test(raw) && !/(教えて|方法|どう|？|\?)/.test(raw)) {
    system.run(() => { say(p, bot, "ネザーゲートは、まだ作れません。黒曜石の枠の設置も、火打ち石での点火も、次元を移動する仕組み自体も未実装です。枠だけでも先に置く形は、今後の課題に記録しました", true); try { conv.hear(raw, "portal_unsupported"); } catch {} });
    return;
  }
  // 0-F3 点火単独形 (cyc2059): 枠が既にある前提の点火依頼も、知識説明へ流さず未対応を明示する。
  // 質問形・否定形では発火しない (0-C1 ゲートと同作法)。点火が正式版 API で可能かは断定しない。
  if (/(ネザーゲート|ネザーポータル|ポータル|ゲート)/.test(raw) && /(点火|着火|再点火|火をつけ|火を付け|火を点け)/.test(raw) && !/(教えて|方法|どう|？|\?)/.test(raw) && !/(しないで|しない|するな)/.test(raw)) {
    system.run(() => { say(p, bot, "点火は、まだできません。火打ち石で火をつける仕組みが未実装です。枠が既にある場合も、点火だけを代行することはできません", true); try { conv.hear(raw, "portal_ignite_unsupported"); } catch {} });
    return;
  }
  // 0-L 単位2-c1 (SUSTAIN-START-01): ブランチマイニングの開始経路。受理は状態生成 (startSustainState) の成功をもって成立とし、駆動は単位2-b の tickSustainDescent (本体ループ) へ委ねる (開始側で掘削・移動を直書きしない)。質問形・否定形では発火しない (従来ゲートの除外条件をそのまま継承)。露天掘り側ゲートは本単位では残置する。
  if (/(ブランチマイニング|ブラマイ|魚骨掘り)/.test(raw) && /(して|をして|やって|開始|頼む|お願い)/.test(raw) && !/(教えて|方法|どう|？|\?)/.test(raw) && !/(しないで|しない|するな)/.test(raw)) {
    if (r.mission || r.longtask) { // 既存作業中は開始しない (decideSustainDescent は稼働中は譲るため、受理だけして眠る状態を作らない)
      system.run(() => { say(p, bot, "今は別の作業中です。終わるか、中止してからどうぞ。ブランチマイニングは開始していません", true); try { conv.hear(raw, "branch_mining_busy"); } catch {} });
      return;
    }
    if (r.sustain && r.sustain.kind !== "branch") { // pit 等の別種 sustain 状態を branch 開始で上書きしない (開始経路が無い現行では復元由来のみだが、状態の保全を優先する)
      system.run(() => { say(p, bot, "別の持続採掘の状態が残っています。そちらを先にどうぞ。ブランチマイニングは開始していません", true); try { conv.hear(raw, "branch_mining_busy"); } catch {} });
      return;
    }
    if (r.sustain && r.sustain.phase !== "suspended") { // 実行中・深度到達済みの二重開始で origin (鉱場) を上書きしない
      system.run(() => { say(p, bot, "ブランチマイニングは、既に動いています。止める時は「やめて」とどうぞ", true); try { conv.hear(raw, "branch_mining_already"); } catch {} });
      return;
    }
    if (r.sustain && r.sustain.phase === "suspended") { // 保留中の再指示は新規開始でなく再開とする (鉱場を捨てない E5)。resume_check へ戻し、現状態の読み直しは tickSustainDescent 側の既存経路に委ねる
      r.sustain = { ...r.sustain, phase: "resume_check", stopped: false }; r.sustainPlan = resumePlan(r.sustain); r.sustainUserStopped = false; persistSustain(bot, r, true);
      system.run(() => { say(p, bot, "ブランチマイニングを再開します。鉱場の状態を確認してから降ります", true); try { conv.hear(raw, "branch_mining_resume"); } catch {} });
      return;
    }
    let started = null;
    try { const loc = bot.location, dim = bot.dimension?.id; if (loc && dim) started = startSustainState(bot, r, { kind: "branch", origin: { x: Math.floor(loc.x), y: Math.floor(loc.y), z: Math.floor(loc.z), dim }, dir: null, targetDepth: SUSTAIN_BRANCH_DEFAULT_DEPTH, goal: parseSustainGoal(bot, raw) }); } catch { started = null; }
    if (!started) { // 開始できなかった場合は受理したように見せず、明示拒否へ倒す (0-C7 最低ライン。hear 種別と文面の接頭辞は従来ゲートと同一に保ち、既存の回帰固定を壊さない)
      system.run(() => { say(p, bot, "ブランチマイニングは、まだできません。開始位置と次元を確認できませんでした。個別の鉱石なら、個数を言えば集めます", true); try { conv.hear(raw, "branch_mining_unsupported"); } catch {} });
      return;
    }
    system.run(() => { say(p, bot, `ブランチマイニングを開始します。まず目標深度（${SUSTAIN_BRANCH_DEFAULT_DEPTH}）まで降り、枝坑を掘り進めます。満杯になったら保管へ回ります。${started.goal ? `${nameOfItem(started.goal.item)}が${started.goal.count}個集まったら終えます。` : ""}止める時は「やめて」とどうぞ`, true); try { conv.hear(raw, "branch_mining_start"); } catch {} });
    return;
  }
  if (/(露天掘り)/.test(raw) && /(して|をして|やって|開始|頼む|お願い)/.test(raw) && !/(教えて|方法|どう|？|\?)/.test(raw) && !/(しないで|しない|するな)/.test(raw)) {
    // 0-M 単位3 (SUSTAIN-PIT-01, v0.5.303): 露天掘りの開始経路。branch と同じ受理作法 (状態生成の成功で受理、駆動は本体ループの tickSustainPit)。
    if (r.mission || r.longtask) { system.run(() => { say(p, bot, "今は別の作業中です。終わるか、中止してからどうぞ。露天掘りは開始していません", true); try { conv.hear(raw, "open_pit_busy"); } catch {} }); return; }
    if (r.sustain && r.sustain.kind !== "pit") { system.run(() => { say(p, bot, "別の持続採掘の状態が残っています。そちらを先にどうぞ。露天掘りは開始していません", true); try { conv.hear(raw, "open_pit_busy"); } catch {} }); return; }
    if (r.sustain && r.sustain.phase !== "suspended") { system.run(() => { say(p, bot, "露天掘りは、既に動いています。止める時は「やめて」とどうぞ", true); try { conv.hear(raw, "open_pit_already"); } catch {} }); return; }
    if (r.sustain && r.sustain.phase === "suspended") { r.sustain = { ...r.sustain, phase: "resume_check", stopped: false }; r.sustainSuspendedAt = null; r.sustainUserStopped = false; persistSustain(bot, r, true); system.run(() => { say(p, bot, "露天掘りを再開します。続きの層から掘ります", true); try { conv.hear(raw, "open_pit_resume"); } catch {} }); return; }
    let startedPit = null;
    try {
      const loc = bot.location, dim = bot.dimension?.id;
      const sm = raw.match(/(\d+)\s*[x×xX＊*]\s*(\d+)/) || raw.match(/(\d+)\s*マス四方/);
      let size = sm ? Math.max(parseInt(sm[1], 10), parseInt(sm[2] || sm[1], 10)) : PIT_DEFAULT_SIZE; size = Math.max(4, Math.min(16, size));
      const oy = loc ? Math.floor(loc.y) - 1 : 0;
      const dm = raw.match(/深さ\s*(\d+)/), ym = raw.match(/[yYｙ]\s*[=＝]?\s*(-?\d+)\s*まで/);
      let targetDepth = SUSTAIN_PIT_DEFAULT_DEPTH;
      if (dm) targetDepth = oy - Math.max(1, parseInt(dm[1], 10)) + 1; else if (ym) targetDepth = parseInt(ym[1], 10);
      targetDepth = Math.max(SUSTAIN_PIT_DEFAULT_DEPTH, Math.min(oy, targetDepth));
      if (loc && dim) startedPit = startSustainState(bot, r, { kind: "pit", origin: { x: Math.floor(loc.x), y: oy, z: Math.floor(loc.z), dim }, dir: null, targetDepth, area: size, goal: parseSustainGoal(bot, raw) });
      if (startedPit) { r.sustain = { ...startedPit, phase: "at_depth" }; persistSustain(bot, r, true); }
    } catch { startedPit = null; }
    if (!startedPit) { system.run(() => { say(p, bot, "露天掘りは、まだできません。開始位置と次元を確認できませんでした。個別の鉱石なら、個数を言えば集めます", true); try { conv.hear(raw, "open_pit_unsupported"); } catch {} }); return; }
    system.run(() => { say(p, bot, `露天掘りを開始します。ここを角に${startedPit.area}×${startedPit.area}マスを、深さy=${startedPit.targetDepth}まで層ごとに掘り下げます。外周に螺旋の段を残すので歩いて出入りできます。${startedPit.goal ? `${nameOfItem(startedPit.goal.item)}が${startedPit.goal.count}個集まったら終えます。` : ""}止める時は「やめて」とどうぞ`, true); try { conv.hear(raw, "open_pit_start"); } catch {} });
    return;
  }
  // ①.44 倉庫 W3-TEACH (cyc2355): 「<素材>はこっちに入れて」で行き先を学習する書き手。
  // 読み手 (adapter→sort 判定順1) と永続化 (cb_warehouse 単一保存点) は既存。ゲートが止めた場合は通常解釈へ流す。
  // 失敗は受理したように見せず明示返答する (0-C7 原則)。成功時のみ台帳差し替え+saveWarehouse 1回。
  {
    const gt = gateTeachItemDest(raw);
    if (gt.fire) {
      const itemId = resolveItem(gt.itemName);
      if (!itemId) { system.run(() => { say(p, bot, `${gt.itemName}は、分かりませんでした。素材の名前を、もう少し正確にどうぞ`, true); try { conv.hear(raw, "warehouse_teach_unknown_item"); } catch {} }); return; }
      let key = null;
      try { const vb = p.getBlockFromViewDirection({ maxDistance: 10 }); if (vb && isContainerBlock(vb.block.typeId)) key = warehouseKeyOf(p.dimension.id, vb.block.location.x, vb.block.location.y, vb.block.location.z); } catch {}
      if (!key) { system.run(() => { say(p, bot, "どの箱か分かりませんでした。入れたい箱を見ながら、もう一度どうぞ", true); try { conv.hear(raw, "warehouse_teach_no_box"); } catch {} }); return; }
      if (!r.warehouse) r.warehouse = createWarehouseRegistry();
      const out = teachItemDest(r.warehouse, itemId, key);
      if (out.ok) { r.warehouse = out.reg; saveWarehouse(bot, r); system.run(() => { say(p, bot, `${gt.itemName}は、その箱に入れるように覚えました`, true); try { conv.hear(raw, "warehouse_teach"); } catch {} }); }
      else if (out.reason === "excluded_priority") { system.run(() => { say(p, bot, "その箱は除外に設定されているため、行き先にはできませんでした", true); try { conv.hear(raw, "warehouse_teach_excluded"); } catch {} }); }
      else { system.run(() => { say(p, bot, "その箱は、まだ登録されていません。先にリモコンの倉庫メニューで登録してください", true); try { conv.hear(raw, "warehouse_teach_unregistered"); } catch {} }); }
      return;
    }
  }
  // ①.45 倉庫 W2 (cyc1939): 整理の依頼は注文パーサーへ流さず倉庫整理へ直結する
  // cyc2330 0-C1 G6: 判定は chat_gate の gateWarehouseSort へ一本化 (否定・熟慮・条件・質問形では発火しない)
  if (/^(預けた(物|もの)を?)?返して(ください|ほしい|くれ)?[。！!]?$|^預けた(物|もの)(を)?(返して|ちょうだい|ください)/.test(String(raw).trim()) && Array.isArray(r.heldForOwner) && r.heldForOwner.length) { system.run(() => { let tot = 0; for (const id of r.heldForOwner) tot += moveItems(invOf(bot), invOf(p), id, 9999); r.heldForOwner = null; say(p, bot, tot ? `預かっていた物を返しました（${tot}個）` : "預かっていた物は、もう手元にありません", true); try { noteFail(bot, "care:return_held", new Error(String(tot))); } catch {} }); return; } // CARE-01 (v0.5.315)
  { const tg = initiativeToggle(raw); if (tg) { dps(bot, "cb_initiative", tg); if (tg === "off") { try { if (r.mission?.order?.initiative) cancelMission(bot, p, r, true); if (r.longtask?.initiative) abortLongTask(bot, null, r); } catch {} r.assistTarget = null; } system.run(() => say(p, bot, tg === "off" ? "分かりました。指示があるまで、自分からは動きません" : "分かりました。気づいたことは自分から片付けておきます", true)); try { noteFail(bot, "initiative:toggle", new Error(tg)); } catch {} return; } } // INITIATIVE-01 (v0.5.314)
  const whGate = gateWarehouseSort(raw);
  if (whGate.fire) {
    // WH-SCOPE-01 H4 (cyc2476): 単一箱指定のときは照準の箱だけを対象にする (解決できなければ全体整理へ落とさず明示して開始しない)
    if (whGate.scope === "single") {
      let key = null;
      try { const vb = p.getBlockFromViewDirection({ maxDistance: 10 }); if (vb && isContainerBlock(vb.block.typeId)) key = warehouseKeyOf(p.dimension.id, vb.block.location.x, vb.block.location.y, vb.block.location.z); } catch {}
      if (!key) { system.run(() => { say(p, bot, "どのチェストか分かりませんでした。整理したいチェストを見ながら、もう一度どうぞ", true); try { conv.hear(raw, "warehouse_sort_no_target"); } catch {} }); return; }
      system.run(() => { try { autoSetupWarehouse(p, bot, r); } catch {} runWarehouseSort(p, bot, r, key); try { conv.hear(raw, "warehouse_sort_single"); } catch {} }); // WH-AUTO-01: 未登録でも自動登録してから
      return;
    }
    system.run(() => { runAutoWarehouse(p, bot, r); try { conv.hear(raw, "warehouse_sort"); } catch {} }); // WH-AUTO-01 (v0.5.313): 拠点の箱を自動で見つけ、行き先も自動で決めてから整理
    return;
  }
  // ①.5 Phase5 clarify 再開フック: 保持中の聞き返しへの回答を、提案収集より前に解釈する（深さ1）
  try {
    const pc = conv && conv.getPendingClarify ? conv.getPendingClarify() : null;
    if (pc) {
      const res = resumeClarifyOrder(pc, und?.normalized || raw, langIR);
      if (res.action === "cancelled") {
        conv.clearPendingClarify("cancelled"); persistConv(bot, r);
        system.run(() => { say(p, bot, "分かりました。なかったことにします", true); try { conv.hear(raw, "clarify_cancel"); } catch {} });
        return;
      }
      if (res.action === "order" && res.order && res.order.kind !== "clarify") {
        const ord = res.order;
        // P5-R04 入口B: 訂正の聞き返しへの回答で mission がある場合は差し替えとして消費する
        if (pc.reason === "correction_without_base" && r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) {
          ord.correctionOfMission = { type: "target", target: ord.target || null, amount: null };
          if (!(typeof ord.amount === "number" && ord.amount > 0)) ord.amount = r.mission.order?.amount ?? null;
        }
        // P5-R04 C4: 保持の消去は開始の成否が分かってから (拒否時は保持と DP を残す)
        system.run(() => {
          const consumed = startOrderFromParser(p, bot, r, ord);
          if (consumed !== false) { try { conv.clearPendingClarify(res.reason || "answered"); persistConv(bot, r); } catch {} }
          try { conv.hear(raw, "clarify_resume"); } catch {}
        });
        return;
      }
      // cycle1640: 限定破棄。質問・社交・長文などの挟み言葉では保持を残し (strikes はリセット)、回答試行の外れが2回連続した時だけ破棄する (TTL 90秒が出口)
      const cls = classifyClarifyUnmatched(pc, und?.normalized || raw, und, pc.unmatchedStrikes || 0);
      if (cls === "discard") conv.clearPendingClarify("unmatched_answer");
      else if (cls === "strike") { try { pc.unmatchedStrikes = (pc.unmatchedStrikes || 0) + 1; } catch {} }
      else { try { pc.unmatchedStrikes = 0; } catch {} }
    }
  } catch {}

  // ② 工場自動化リクエスト
  if (tryFactoryRequest(p, bot, r, und?.normalized || raw)) { try { conv.hear(raw, "factory"); } catch {} return; }

  // ③ 提案収集
  const proposals = [];
  let parsed = null; try { parsed = parseOrder(und?.normalized || raw, { ir: langIR }); } catch {}
  try { r.lastLangIR = langIR ? { ir: langIR, cmp: compareLangIR(langIR, parsed), at: now } : null; } catch { r.lastLangIR = null; } // R01 U1
  // P5-R03 (cyc2584): 参照で聞き返しになった注文だけ、会話状態の表示名で置換して再解析する (解決できなければ従来どおり聞き返し)
  try {
    if (parsed?.kind === "clarify" && (parsed.unresolved || []).some((u) => u?.reason === "reference_unresolved")) {
      const ref = conv?.resolveReference ? conv.resolveReference(raw) : null;
      if (ref && (ref.kind === "item" || ref.kind === "enemy") && ref.target?.name) {
        const replaced = String(und?.normalized || raw).replace(/さっきの|あの|その|それ|あれ/, ref.target.name);
        const reparsed = parseOrder(replaced, { ir: null });
        if (reparsed && reparsed.kind !== "clarify") parsed = reparsed;
      }
    }
  } catch {}
  // P5-R04 入口A: 実行中 mission への跨発話訂正。基底は実行中 mission 本体から取る。
  try {
    const _baseMis = (r.longtask && !r.longtask.sustainToolRemake && !r.sustain) ? { order: { kind: "gather", target: r.longtask.target, amount: r.longtask.amount, constraints: { hostiles: r.longtask.hostiles || "default" }, returnTo: r.longtask.returnTo || "owner" } } : (r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) ? r.mission : null; // S304-008 (v0.5.305): 長期タスク中 (工程の合間で mission が無い時も) は元の注文を訂正の基底にする
    if (_baseMis && (!parsed || parsed.kind === "clarify")) {
      const _bo = _baseMis.order || {};
      const _corr = detectCrossUtteranceCorrection({ kind: _bo.kind || "gather", targetId: typeof _bo.target === "string" ? _bo.target : (_bo.target?.item || _bo.target?.block || _bo.target?.entity || null), amount: _bo.amount ?? null }, und?.normalized || raw);
      if (_corr) {
        const ord = { kind: "gather", target: null, amount: null, constraints: _bo.constraints || { hostiles: "default" }, sideTasks: [], negations: [], unresolved: [], returnTo: _bo.returnTo || "owner", raw, correctionOfMission: _corr };
        if (_corr.type === "target") { ord.target = _corr.target; ord.amount = _corr.amount ?? _bo.amount ?? null; ord.kind = _bo.kind || "gather"; }
        system.run(() => { startOrderFromParser(p, bot, r, ord); try { conv.hear(raw, "correction_replace"); } catch {} });
        return;
      }
    }
  } catch {}
  // R08 (P5): 指定座標への移動は座標注文として変換し、gate の明示拒否へ落とさない。
  try {
    const co = extractCoordOrder(raw);
    if (co && !co.rest && !(parsed && parsed.target)) {
      const area = { x: co.x, y: co.y, z: co.z, dim: (() => { try { return bot.dimension.id; } catch { return null; } })() };
      const ord = { kind: "goto", target: null, amount: 1, area, sideTasks: [], negations: [], unresolved: [], returnTo: "owner", raw };
      system.run(() => { startOrderFromParser(p, bot, r, ord); try { conv.hear(raw, "goto_coord"); } catch {} });
      return;
    }
    if (co && co.rest) {
      const restParsed = parseOrder(co.rest, { ir: null });
      if (restParsed && restParsed.kind !== "clarify" && restParsed.target) {
        const area = { x: co.x, y: co.y, z: co.z, dim: (() => { try { return bot.dimension.id; } catch { return null; } })() };
        const ord = { ...restParsed, area, raw };
        system.run(() => { startOrderFromParser(p, bot, r, ord); try { conv.hear(raw, "goto_then_order"); } catch {} });
        return;
      }
    }
  } catch {}
  // 0-C7 (cycle1337): 未対応の依頼は知識・計算・別作業へ流さず、その場で「できないこと」を返す (調停より前)
  const uns = (() => { try { return detectUnsupportedIntent(und?.normalized || raw, { parsedKind: parsed?.kind ?? null, hasTarget: !!parsed?.target }); } catch { return null; } })();
  if (uns) { system.run(() => { say(p, bot, uns.reply, true); try { conv.hear(raw, "unsupported_" + uns.kind); } catch {} }); return; }
  const ordProp = (isHowToRequest(und?.normalized || raw) || classifyNonCommand(und?.normalized || raw)) ? null : adaptOrder(parsed); if (ordProp) proposals.push(ordProp);
  let latest = null; try { latest = detectLatestTopic(raw); } catch {}
  if (latest) {
    let line = null; try { line = pickHonestyLine(latest, r.usedHonesty || []); } catch {}
    if (line) { r.usedHonesty = [...(r.usedHonesty || []), line].slice(-8); proposals.push({ source: "qa", text: line, confidence: 0.85, category: "latest_topic" }); }
  }
  let qaAns = null; try { qaAns = answerQuestion(raw, ctx); } catch {}
  const qaProp = adaptQA(qaAns); if (qaProp) proposals.push(qaProp);
  let toolRes = null; try { toolRes = tryTool(raw, ctx); } catch {}
  const toolProp = adaptTool(toolRes); if (toolProp) proposals.push(toolProp);
  let mathRes = null; try { mathRes = tryMath(raw); } catch {}
  if (mathRes?.text) proposals.push({ source: "tool", text: mathRes.text, confidence: 0.9, category: mathRes.category || "math" });
  let know = null; try { know = lookupAll(raw); } catch {}
  const knowProp = adaptKnowledge(know?.entry, raw); if (knowProp) proposals.push(knowProp);
  try { const ref = conv.resolveReference(raw); if (ref && ref.kind === "count" && ref.target) proposals.push({ source: "followup", text: `${ref.target.name}は、今${ref.target.count}個目です`, confidence: 0.8, category: "ref_count" }); } catch {}
  const fu = matchCat(FOLLOWUPS, msg, true, r, conv);
  if (fu) { const prop = adaptFollowup(fu.cat, { text: pick(fu.cat.replies || []), keyLen: fu.keyLen }); if (prop) proposals.push(prop); }
  const lore = matchCat(CHAT_LORE, msg, false, r, conv);
  if (lore) {
    const bond = dp(bot, "cb_bond", 30);
    const replies = bond >= (lore.cat.deepMinBond ?? LORE_DEEP_MIN_BOND) ? (lore.cat.deep || lore.cat.replies) : (lore.cat.shallow || lore.cat.replies);
    const prop = adaptChat(lore.cat, { text: pick(replies || []), keyLen: lore.keyLen }); if (prop) proposals.push(prop);
  }
  const chat = matchCat(CHAT_ALL, msg, false, r, conv);
  if (chat) { const prop = adaptChat(chat.cat, { text: pick(chat.cat.replies || []), keyLen: chat.keyLen }); if (prop) proposals.push(prop); }
  let winner = null; try { winner = arbitrate(proposals.filter(Boolean), conv.getContext()); } catch {}
  if (!winner && !parsed) winner = replyToUnclassifiedInput(p, raw, ctx, r);
  system.run(() => {
    if (!winner) {
      r.fallbackStreak = (r.fallbackStreak || 0) + 1;
      let fb = null;
      try { fb = composeFallback({ danger: ctx.danger, mode: dp(bot, "cb_mode", "follow"), mission: !!(r.mission && r.mission.status === "active"), env: ctx.env?.isNight ? "night" : undefined, flags: ctx.flags, openQuestion: /[？?]/.test(raw), history: [] }, r.fallbackStreak - 1); } catch {}
      if (fb) say(p, bot, fb, true);
      try { conv.hear(raw, null); } catch {}
      return;
    }
    r.fallbackStreak = 0;
    if (winner.source === "order" && winner.order) {
      startOrderFromParser(p, bot, r, winner.order);
      try { conv.hear(raw, winner.category); conv.noteBot(winner.category); } catch {}
      r.lastTopic = winner.category; r.lastTopicAt = Date.now();
      return;
    }
    if ((winner.category === "rei_go_home" || (winner.category === "rei_home_register" && /(戻|帰)/.test(raw) && !HOME_REGISTER_RE.test(raw))) && typeof chatReturnHome === "function") { chatReturnHome(p, bot, r); return; } /* A10 (v0.5.320): 会話経路の帰還は、作業中なら断りを、拠点未登録なら理由を返す (無言の吸収・「登録完了」の誤応答をしない) */ if (winner.category === "rei_home_register" && typeof chatHomeRegister === "function") { const hr = chatHomeRegister(p, bot, r, raw); if (hr === false) { winner.text = "帰る場所を登録できませんでした。チェストのそばで、もう一度言ってください"; } } // S304-017 (v0.5.312): 会話の「拠点、登録完了」は発話だけで cb_home を書いていなかった
    if (winner.text) say(p, bot, winner.text, true);
    applyChatAct(p, bot, r, winner.act);
    try { conv.hear(raw, winner.category); conv.noteBot(winner.category, winner.category); } catch {}
    r.lastTopic = winner.category; r.lastTopicAt = Date.now();
  });
}
// v0.4.57: chatSend は正式版 API 2.x で undefined の可能性が v0.4.44 の実機ログで示された
// (TypeError: cannot read property 'subscribe' of undefined)。存在する時だけ購読し、起動時に型を
// コンテンツログへ1行出す (これで白黒がつく)。無い環境ではメニューの「文字で指示する」が受け口になる。
console.warn(`[LIZE] chatSend after: ${typeof world.afterEvents.chatSend} / before: ${typeof world.beforeEvents?.chatSend}`);
try { if (world.afterEvents.chatSend) world.afterEvents.chatSend.subscribe((ev) => { handleChatMessage(ev.sender, ev.message || ""); }); } catch (err) { console.warn(`[LIZE] chatSend subscribe failed: ${err}`); }
// v0.4.58: 実機確定 (2026-11-24 TANAKA のログ): chatSend は after/before ともに正式版では undefined (Beta 専用)。
// 正式版で使える文字入力としてカスタムコマンド /lize を startup で登録する (成否はコンテンツログで確定させる)。
// 文字列パラメータは1トークンずつしか取れないため、任意パラメータを連結して文章にする。
try {
  const CPL = mcServer.CommandPermissionLevel, CPT = mcServer.CustomCommandParamType, CCS = mcServer.CustomCommandStatus;
  if (!CPL || !CPT || !CCS || !system.beforeEvents?.startup) {
    console.warn("[LIZE] custom command API unavailable in this environment");
  } else {
    system.beforeEvents.startup.subscribe((ev) => {
      try {
        const opt = []; for (let i = 2; i <= 8; i++) opt.push({ name: `text${i}`, type: CPT.String }); // 引数は合計 8 個まで (必須 1 + 任意 7)。超えると登録エラー
        ev.customCommandRegistry.registerCommand({
          name: "companion_bot:lize", // 名前空間が必須 (無いと NamespaceNameError)。他と重ならなければ /lize でも呼べる
          description: "リゼに文字で指示・会話する (例: /lize 鉄を 10個 集めて)",
          permissionLevel: CPL.Any,
          mandatoryParameters: [{ name: "text1", type: CPT.String }],
          optionalParameters: opt,
        }, (origin, ...args) => {
          const src = origin?.sourceEntity;
          if (!src || src.typeId !== "minecraft:player") return { status: CCS.Failure, message: "プレイヤーからのみ使えます" };
          const text = args.filter((a) => typeof a === "string").join(" ").trim();
          if (text) system.run(() => handleChatMessage(src, text));
          return { status: CCS.Success };
        });
        console.warn("[LIZE] custom command /lize registered"); try { ev.customCommandRegistry.registerCommand({ name: "companion_bot:lize_dev", description: "リゼの開発者メニューを開く (オペレーター以上。見ているか一番近い自分のリゼ)", permissionLevel: CPL.GameDirectors, mandatoryParameters: [], optionalParameters: [] }, (origin) => { const src = origin?.sourceEntity; if (!src || src.typeId !== "minecraft:player") return { status: CCS.Failure, message: "プレイヤーからのみ使えます" }; system.run(() => { try { openDevMenuFor(src); } catch {} }); return { status: CCS.Success }; }); console.warn("[LIZE] custom command /lize_dev registered"); } catch (err) { console.warn(`[LIZE] custom command /lize_dev register failed: ${err}`); } // UI-SIMPLE-01: 開発者向けの入口。権限はエンジンのコマンド権限 (GameDirectors = オペレーター) で判定
      } catch (err) { console.warn(`[LIZE] custom command register failed: ${err}`); }
    });
  }
} catch (err) { console.warn(`[LIZE] startup subscribe failed: ${err}`); }
// S304-001 (v0.5.305): 区画探索の行き先を「今いる場所から最寄り」で毎tick選び直すと、回り道のたびに
// 最寄りが入れ替わって2点間を往復していた。選んだ区画には近づけている間は固定し、30秒縮まなければ
// その区画を5分外して次へ (告知つき)。
const EXPLORE_COMMIT_STALL_MS = 30000, EXPLORE_SKIP_MS = 300000;
function pickExploreRegion(bot, owner, r, center) {
  const dimId = bot.dimension.id, pos = bot.location, now = Date.now();
  if (!r.exploreSkip) r.exploreSkip = {};
  const ex = r.exploreRegion;
  if (ex && ex.dimId === dimId && !surveyDone(surveys.get(surveyKeyOf(dimId, ex.rx, ex.rz))) && !(r.exploreSkip[`${dimId}:${ex.rx},${ex.rz}`] > now)) {
    const key = `${dimId}:${ex.rx},${ex.rz}`, dh = Math.hypot(pos.x - ex.x, pos.z - ex.z);
    const pg = r.exploreProg;
    if (!pg || pg.key !== key) r.exploreProg = { key, best: dh, at: now };
    else if (dh < pg.best - 2) { pg.best = dh; pg.at = now; }
    else if (dh >= 12 && now - pg.at > EXPLORE_COMMIT_STALL_MS) {
      r.exploreSkip[key] = now + EXPLORE_SKIP_MS; r.exploreProg = null;
      try { noteFail(bot, "survey:region_unreachable", new Error(`${ex.rx},${ex.rz} d=${dh.toFixed(1)}`)); } catch {}
      try { if (!r.exploreSkipSayAt || now - r.exploreSkipSayAt > 60000) { r.exploreSkipSayAt = now; if (owner) say(owner, bot, "この先へは進めませんでした。別の方角を探します", true); } } catch {}
      return withDim(nextExploreRegion(dimId, center, pos, r.exploreSkip), dimId);
    }
    return ex;
  }
  return withDim(nextExploreRegion(dimId, center, pos, r.exploreSkip), dimId);
}
const SEARCH_STUCK_MS = 150000, SEARCH_STUCK_RADIUS = 16;
function searchStuck(bot, r, step) {
  const now = Date.now(), pos = bot.location, have = step.have || 0, key = `${bot.dimension.id}|${step.type}|${step.target}`;
  const w = r.searchWatch;
  if (!w || w.key !== key || have !== w.have || Math.hypot(pos.x - w.x, pos.z - w.z) > SEARCH_STUCK_RADIUS) { r.searchWatch = { key, have, x: pos.x, z: pos.z, at: now }; return false; }
  if (now - w.at <= SEARCH_STUCK_MS) return false;
  r.searchWatch = null;
  try { noteFail(bot, "mission:search_stuck", new Error(`${step.target} ${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`)); } catch {}
  return true;
}
function withDim(nr, dimId) { return nr ? { ...nr, dimId } : null; }
// ===== v0.5.305: S304-002〜013 =====
// S304-002: 防具一式・部位列挙の受付文。キュー全体 (部位×個数) を最初に言う
function gearQueueLine(o, seq) {
  const counts = {}; const order = [];
  for (const g of seq) { if (!(g in counts)) { counts[g] = 0; order.push(g); } counts[g]++; }
  const parts = order.map((g) => `${nameOfItem("minecraft:" + g)}${counts[g] > 1 ? "×" + counts[g] : ""}`).join("、");
  const sets = Math.max(1, Math.floor(o?.amount ?? 1));
  const head = (o?.gearPartNames && o.gearPartNames.length) ? "" : (sets > 1 ? `${o?.gearMaterial || ""}の防具一式を${sets}セット、` : "");
  return `${head}全部で${seq.length}個作ります（${parts}）。一つずつ順に作って渡します`;
}
// S304-004: 対象なしの攻撃指示。見えている敵を優先し、いなければ見えている家畜 (村人・ペット等は scan.animals に入らない)
function resolveNearbyHuntTarget(bot, r) {
  const sc = r.scan || {};
  const pick = (list) => { let best = null; for (const e of list || []) { try { if (!e || !e.location || !entityVisible(bot, e)) continue; const d = dist(bot.location, e.location); if (d > 24) continue; if (!best || d < best.d) best = { e, d }; } catch {} } return best ? best.e : null; };
  const e = (sc.nearestVisibleHostile && sc.nearestVisibleHostile.location) ? sc.nearestVisibleHostile : (pick(sc.hostiles) || pick(sc.animals));
  if (!e) return null;
  const id = String(e.typeId || "").replace(/^minecraft:/, "");
  if (!id || /villager|wandering_trader|iron_golem|wolf|cat|parrot|horse|donkey|mule|llama|allay/.test(id)) return null;
  return { id, name: nameOfItem(e.typeId) || id };
}
// S304-011: 作業と帰還条件。作業は即時、帰還は条件保留 (成立時は作業を畳んで帰る)
function armReturnCondition(p, bot, r, cond) {
  try {
    if (!homeOf(bot)) { say(p, bot, "帰る拠点がまだ無いので、条件での帰還は受けていません。作業だけ進めます", true); return; }
    if (!isEvaluableCondition(cond)) { say(p, bot, `「${cond.raw || "その条件"}」は私では判定できないので、帰還の条件は受けていません。作業だけ進めます`, true); return; }
    const order = { kind: "return_home", target: null, amount: null, constraints: { hostiles: "default", condition: cond }, sideTasks: [], negations: [], unresolved: [], returnTo: "home", raw: cond.raw || "", interruptWork: true };
    setPendingCondition(bot, r, { order, at: Date.now(), ownerId: p?.id ?? null });
    say(p, bot, `${cond.raw}、作業を切り上げて拠点へ戻ります`, true); try { weatherUnknownNotice(p, bot, cond); } catch {}
  } catch {}
}
function interruptWorkForReturn(bot, owner, r) {
  try {
    if (r.sustain && r.sustain.phase !== "suspended") return false; // 持続採掘は専用の停止経路に任せる
    const keep = r.pendingConditionOrder;
    if (r.longtask) abortLongTask(bot, null, r);
    if (r.mission || r.buildPlan) cancelMission(bot, owner, r, true);
    if (keep && !r.pendingConditionOrder) setPendingCondition(bot, r, keep); // cancelMission が畳んだ帰還条件だけは戻す (この後すぐ発火する)
    return true;
  } catch { return false; }
}
// S304-008: 長期タスク中の訂正。元の注文を基底に工程を組み直す
function applyLongTaskCorrection(p, bot, r, o) {
  const lt = r.longtask; const corr = o.correctionOfMission;
  if (!lt || !corr) { say(p, bot, "今は道具の用意の途中です。その指示が終わってから、訂正を言ってください", true); return true; }
  let target = lt.target, amount = lt.amount, name = lt.name || null;
  if (corr.type === "target") { const nm = parserOrderToMission(o); if (!nm.target) return false; target = nm.target; name = nm.name ?? null; if (typeof o.amount === "number" && o.amount > 0) amount = o.amount; }
  else if (corr.type === "amount") { if (corr.amountOp === "scale") amount = Math.max(1, Math.ceil((lt.amount ?? 1) * (corr.scale || 1))); else if (typeof corr.amount === "number" && corr.amount > 0) amount = corr.amount; else return false; }
  else return false;
  if (corr.type === "amount") { // S304-008 (v0.5.309): 数量訂正の到達済み判定
    let have = 0; try { have = countOfGroup(countInv(bot), target); } catch {}
    try { noteFail(bot, "correction:amount", new Error(`${lt.amount}->${amount} have=${have}`)); } catch {}
    if (have >= amount && !lt.keepResult && !lt.setParts && !lt.placement) { if (r.mission) { r.mission = null; persistMission(bot, r, true); } r.ltLegActive = false; r.mineLeg = null; r.spiral = null; r.toolNeed = null; lt.amount = amount; lt.phase = "deliver"; lt.userHold = false; lt.waitForStock = null; lt.supplyRun = null; lt.deliverSince = Date.now(); lt.deliverFails = 0; saveLongTask(bot, r); say(p, bot, `分かりました。揃っている${amount}個を持って戻ります。`, true); return true; } if (have >= amount) { abortLongTask(bot, null, r); say(p, bot, `分かりました。${amount}個なら、もう${have}個そろっています。作業はここまでにします`, true); return true; }
  } else { try { noteFail(bot, "correction:target", new Error(`${lt.target}->${target}`)); } catch {} }
  const mo = { kind: "gather", give: false, target, amount, constraints: { hostiles: lt.hostiles || "avoid", forbiddenTargets: Array.isArray(lt.forbiddenTargets) ? lt.forbiddenTargets : [], caps: [], window: null }, sideTasks: [], returnTo: lt.returnTo || "owner", dialogPolicy: lt.dialogPolicy ?? null, name };
  abortLongTask(bot, null, r);
  say(p, bot, corr.type === "target" ? `分かりました。${name || nameOfItem(target)}に変えます。工程を組み直します` : `分かりました。${amount}個に変えます（${(lt.amount ?? amount) < amount ? "増やします" : "減らします"}）。工程を組み直します`, true);
  startMission(bot, p, r, mo);
  return true;
}
// S304-012: 天気の記録 (dimension.getWeather は 2.0.0 正式版に無い)
const WEATHER_CACHE = {}; let WEATHER_LAST = null;
// S304-012 (v0.5.309): 306 実走でも発火しなかった。イベントの dimension は "overworld" のような接頭辞なしの文字列で来ることがあり、
// 記録は "overworld"、参照は "minecraft:overworld" で常に食い違っていた。キーを正規化し、どの次元の記録も無ければ最新の記録を使う。
function weatherDimKey(d) { const s = typeof d === "string" ? d : (d?.id || "minecraft:overworld"); return s.includes(":") ? s : "minecraft:" + s; }
function weatherCacheFor(dimId) { const e = WEATHER_CACHE[weatherDimKey(dimId)] || WEATHER_CACHE["minecraft:overworld"] || WEATHER_LAST; return (e && typeof e.w === "string") ? e.w : null; }
function weatherNoteChange(dimension, newWeather) { const w = typeof newWeather === "string" ? newWeather : String(newWeather ?? ""); if (!w) return; const e = { w, at: Date.now() }; WEATHER_CACHE[weatherDimKey(dimension)] = e; WEATHER_LAST = e; }
function weatherUnknownNotice(p, bot, cond) { if (!cond || (cond.kind !== "rain" && cond.kind !== "rain_end")) return; let known = false; try { known = typeof bot.dimension.getWeather?.() === "string"; } catch {} if (!known && !weatherCacheFor(bot.dimension.id)) say(p, bot, "今の天気は、天気が切り替わるまで私には分かりません。切り替わった時点で判定します", true); }
try { world.afterEvents?.weatherChange?.subscribe((ev) => { try { weatherNoteChange(ev?.dimension, ev?.newWeather); } catch {} }); } catch {}
// S304-007/001: 近傍窓の可視走査。X線にならないよう、読んだセルは gateFirstObserved (露出+視線+視野) を通った分だけ使う
const VW_SCAN_TTL_MS = 3000, VW_R = 8, VW_DY_MIN = -4, VW_DY_MAX = 5;
function visibleWindowScan(bot, r, typeIds) {
  const now = Date.now(); if (!r.vwScan) r.vwScan = {};
  const want = new Set((typeIds || []).filter((id) => { const m = r.vwScan[id]; return !(m && observationNearby(bot, m.anchor, SCAN_ANCHOR_R) && now - m.at < resourceScanTtl(id, VW_SCAN_TTL_MS)); }));
  if (!want.size) return;
  const dim = bot.dimension, bx = Math.floor(bot.location.x), by = Math.floor(bot.location.y), bz = Math.floor(bot.location.z);
  const raw = {}; for (const id of want) raw[id] = [];
  for (let dx = -VW_R; dx <= VW_R; dx++) for (let dz = -VW_R; dz <= VW_R; dz++) for (let dy = VW_DY_MIN; dy <= VW_DY_MAX; dy++) {
    let b = null; try { b = dim.getBlock({ x: bx + dx, y: by + dy, z: bz + dz }); } catch {}
    if (!b || !want.has(b.typeId)) continue;
    const loc = { x: b.location.x, y: b.location.y, z: b.location.z };
    try { if (scanBanned(r, loc, b.typeId, now)) continue; } catch {}
    try { if (!cropCellMature(b, b.typeId)) continue; } catch {}
    raw[b.typeId].push({ ...loc, _dd: Math.hypot(dx, dy, dz) });
  }
  for (const id of want) {
    const cand = raw[id].sort((a, b) => a._dd - b._dd);
    let loc = null; try { loc = gateFirstObserved(bot, cand); } catch {}
    // 正面視野に無いだけの近傍 (露出+視線は通る) は、振り向けば見える。FOV を外した同じゲートで拾い、その方向を向く
    if (!loc && cand.length) { try { const eye = scanObsEye(bot); const passed = eye ? gateScanResults(scanObsProvider(bot), eye, cand, { maxDist: VW_R + 2, method: "seen", at: now }) : []; if (passed.length) { loc = passed[0].cell; try { const dx0 = loc.x + 0.5 - bot.location.x, dz0 = loc.z + 0.5 - bot.location.z; bot.setRotation?.({ x: 0, y: Math.atan2(-dx0, dz0) * 180 / Math.PI }); } catch {} } } catch {} }
    r.vwScan[id] = { at: now, anchor: observationAnchor(bot), loc };
    if (loc) { try { noteSurveyObservation(dim.id, loc, id); } catch {} }
  }
  // CAVE-RAY-SCAN-01 (v0.5.308): 窓 (±8) の外でも、目から光線が届く (=見えている) ブロックは見つける。
  // 地下で広い空洞に出た時、空洞の壁の鉱石を見ないまま掘り進めていた。光線の最初の当たりだけを使うので X 線にならない。
  const missing = [...want].filter((id) => !r.vwScan[id].loc);
  if (missing.length && typeof dim.getBlockFromRay === "function") {
    try {
      const hits = rayVisibleScan(bot, new Set(missing));
      for (const id of missing) { const h = hits[id]; if (h) { r.vwScan[id] = { at: now, anchor: observationAnchor(bot), loc: h, via: "ray" }; try { noteSurveyObservation(dim.id, h, id); } catch {} } }
    } catch {}
  }
}
const RAY_SCAN_DIST = 24, RAY_YAW_N = 16, RAY_PITCHES = [-60, -35, -15, 0, 15, 35, 60];
function rayVisibleScan(bot, want) {
  const dim = bot.dimension, eye = { x: bot.location.x, y: bot.location.y + 1.6, z: bot.location.z };
  const best = {};
  for (const pd of RAY_PITCHES) for (let i = 0; i < RAY_YAW_N; i++) {
    const yaw = (i / RAY_YAW_N) * Math.PI * 2, pr = pd * Math.PI / 180;
    const dir = { x: Math.cos(pr) * Math.cos(yaw), y: Math.sin(pr), z: Math.cos(pr) * Math.sin(yaw) };
    let hit = null; try { hit = dim.getBlockFromRay(eye, dir, { maxDistance: RAY_SCAN_DIST, includeLiquidBlocks: false, includePassableBlocks: false }); } catch {}
    const b = hit?.block; if (!b || !want.has(b.typeId)) continue;
    const loc = { x: b.location.x, y: b.location.y, z: b.location.z };
    const d = Math.hypot(loc.x + 0.5 - eye.x, loc.y + 0.5 - eye.y, loc.z + 0.5 - eye.z);
    if (!best[b.typeId] || d < best[b.typeId].d) best[b.typeId] = { ...loc, d };
  }
  const out = {}; for (const k of Object.keys(best)) out[k] = { x: best[k].x, y: best[k].y, z: best[k].z };
  return out;
}
function visibleWindowHit(bot, r, typeId) {
  visibleWindowScan(bot, r, [typeId]);
  const loc = r.vwScan?.[typeId]?.loc;
try { if (loc && bot.dimension.getBlock(loc)?.typeId === typeId && !scanBanned(r, loc, typeId, Date.now()) && (!isCropBlock(typeId) || cropMatureAt(bot.dimension, loc, typeId))) return loc; } catch {} if (loc) delete r.vwScan[typeId]; return null;
}
// S304-009: エンチャント復元は EnchantmentType オブジェクトで渡す (文字列 type は無言で失敗していた)
try { setEnchantmentResolver((id) => { const T = mcServer.EnchantmentTypes; let t = null; try { t = T?.get?.(id) || null; } catch {} if (!t && typeof id === "string" && !id.includes(":")) { try { t = T?.get?.("minecraft:" + id) || null; } catch {} } if (!t && typeof mcServer.EnchantmentType === "function") { try { t = new mcServer.EnchantmentType(id); } catch {} } return t; }); } catch {}
// TOOL-WEAR-01 (v0.5.305, 観測A): 掘削はすべてブロックを空気へ置き換えるだけで、道具の耐久がどこでも減っていなかった
// (露天掘りでツルハシが永久に壊れず、再作成・道具消耗による終了が起きない)。掘り終えるたびに、その
// ブロックに使う種類の道具のうち最上位 (bestPickLevel と同じ選び方) の耐久を1減らす。耐久エンチャントは
// バニラと同じく 1/(Lv+1) の確率でだけ消費。耐久が尽きたら道具を消し、告知して既存の道具不足経路へ渡す。
const TOOL_TIER = { netherite: 5, diamond: 4, iron: 3, golden: 1, stone: 2, wooden: 1 };
function toolKindForBlock(typeId) {
  const t = String(typeId || "").replace(/^minecraft:/, "");
  if (!t || /leaves|flower|grass$|^short_grass|tall_grass|fern|vine|sapling|torch|crop|wheat|carrots|potatoes|beetroot|sugar_cane|snow_layer|mushroom$|bush|azalea$|kelp|seagrass/.test(t)) return null;
  if (/(_log|_wood|_stem|_hyphae|planks|crafting_table|chest|barrel|bookshelf|ladder|fence|_door|trapdoor|_sign)/.test(t)) return "axe";
  if (/^(dirt|coarse_dirt|grass_block|podzol|mycelium|rooted_dirt|mud|sand|red_sand|gravel|clay|snow|soul_sand|soul_soil|farmland|dirt_path)$/.test(t)) return "shovel";
  return "pickaxe";
}
function wearToolFor(bot, owner, r, blockTypeId) {
  const kind = toolKindForBlock(blockTypeId); if (!kind) return false;
  const c = invOf(bot);
  let best = null;
  for (let i = 0; c && i < c.size; i++) {
    let it = null; try { it = c.getItem(i); } catch {} if (!it || !String(it.typeId).endsWith("_" + kind)) continue;
    const mat = String(it.typeId).replace(/^minecraft:/, "").split("_")[0]; const tier = TOOL_TIER[mat] ?? 0;
    if (!best || tier > best.tier) best = { i, it, tier };
  }
  // TOOL-WEAR-01 拡張 (v0.5.312, ゲート第2便 §5): 手に持っている (装備欄 Mainhand の) 道具も対象にする。持続露天掘りでは
  // ツルハシが持ち物でなく手に移っていて、持ち物だけを見る従来の実装では一切減っていなかった。
  let eq = null, mh = null;
  try { eq = bot.getComponent?.("minecraft:equippable"); mh = eq?.getEquipment?.(EquipmentSlot.Mainhand) || null; } catch {}
  if (mh && String(mh.typeId).endsWith("_" + kind)) { const t = TOOL_TIER[String(mh.typeId).replace(/^minecraft:/, "").split("_")[0]] ?? 0; if (!best || t >= best.tier) best = { i: -1, it: mh, tier: t, hand: true }; }
  if (!best) return false;
  const put = (v) => { if (best.hand) eq.setEquipment(EquipmentSlot.Mainhand, v); else c.setItem(best.i, v); };
  const it = best.it; let d = null; try { d = it.getComponent("minecraft:durability"); } catch {}
  if (!d || !Number.isFinite(d.maxDurability ?? d.maxDamage)) return false;
  let unb = 0; try { const ec = it.getComponent("minecraft:enchantable"); const e = ec?.getEnchantment?.("unbreaking"); if (e && Number.isFinite(e.level)) unb = e.level; } catch {}
  if (unb > 0 && Math.random() >= 1 / (unb + 1)) return true;
  const max = d.maxDurability ?? d.maxDamage;
  if ((d.damage || 0) + 1 >= max) {
    try { put(undefined); } catch { return false; }
    try { bot.dimension.playSound?.("random.break", bot.location); } catch {}
    try { noteFail(bot, "tool:broken", new Error(it.typeId)); } catch {}
    try { if (owner && (!r.toolBrokeSayAt || Date.now() - r.toolBrokeSayAt > 30000)) { r.toolBrokeSayAt = Date.now(); say(owner, bot, `${nameOfItem(it.typeId)}が壊れました`, true); } } catch {}
    return true;
  }
  try { d.damage = (d.damage || 0) + 1; put(it); } catch { return false; }
  return true;
}
// S304-001/69 (v0.5.305): 鉱石 leg の地表探索の時間上限。対象が見つからない (unknown は「未発見」の常態で、不在は確定しない設計) まま
// 一定時間たったら探し尽くした扱いにして潜行 (tickBranchMine) へ渡す。目標深度より十分上にいる深い鉱石は短く切り上げる。
const MINE_SURFACE_SEARCH_MS = 30000, MINE_SURFACE_SEARCH_DEEP_MS = 5000; // v0.5.308: 60秒/20秒 → 30秒/5秒 (地表で見える分は窓走査・光線走査で最初の数秒に見つかる。木の後に潜るまでの待ちが長かった)
function mineSurfaceTimedOut(bot, r, step) {
  const now = Date.now(), key = `${bot.dimension.id}|${step.target}|${r.mission?.id ?? ""}`;
  const w = r.mineSurface;
  if (r.mineDigNow === key) return true; // MINE-FOUND-GATE-01 (v0.5.310)
  if (w && w.key === key && w.fired) return true; // 一度地下へ渡したらこのミッション中は戻さない (1個採るたびに地表探索へ戻って水平移動していた)
  if (!w || w.key !== key || (step.have || 0) !== w.have) { r.mineSurface = { key, have: step.have || 0, at: now }; return false; }
  const deep = r.mineLeg && Number.isFinite(r.mineLeg.depth) && bot.location.y > r.mineLeg.depth + 10;
  const shallow = /(stone|cobble|deepslate|granite|diorite|andesite|tuff)$/.test(String(step.target || "")); // 石は土の直下にある
  if (now - w.at < ((deep || shallow) ? MINE_SURFACE_SEARCH_DEEP_MS : MINE_SURFACE_SEARCH_MS)) return false;
  w.fired = true;
  if (!w.noted) { w.noted = true; try { noteFail(bot, "mission:surface_search_timeout", new Error(`${step.target} y=${Math.floor(bot.location.y)}`)); } catch {} }
  return true;
}
// S304-014 (v0.5.306): 地下からの地上復帰。探索の行き先は「今の高さのまま水平」(y = bot.location.y) で作られ、
// 自分で掘った道 (tunnelPath) が無い地下 (既存の縦坑の底・洞窟) では、行き先へ向けて同じ深さで横に掘り進み続けていた。
// 地表の素材を探す間 (鉱石・石の潜行 leg は除く) は、周囲の地表より十分低ければ先に地上へ出る:
//   真上が空へ抜けていれば (縦坑) 縁の地表セルへ飛んで上がる / 近くに空へ抜ける柱があればそこへ / 無ければ真上へ掘る。
// 60秒高さが上がらなければ告知して中止する (無言で掘り続けない)。
const SURFACE_EXIT_STALL_MS = 60000;
function surfaceExitTarget(bot, owner, r) {
  const step = r.mission?.steps?.[r.mission?.currentStep] || null;
  if (!step || (step.type !== "gather_block" && step.type !== "side_collect" && step.type !== "hunt_entity")) { r.surfaceExit = null; return null; }
  if (r.mineLeg || r.sustain) { r.surfaceExit = null; return null; } // 地中素材は潜行側の担当
  const tid = String(step.target || "");
  if (/(_ore|ancient_debris|stone|deepslate|cobble|granite|diorite|andesite|tuff|coal|iron|gold|diamond|emerald|lapis|redstone|copper|quartz|obsidian|amethyst)/.test(tid)) { r.surfaceExit = null; return null; }
  const dim = bot.dimension, p = bot.location, bx = Math.floor(p.x), by = Math.floor(p.y), bz = Math.floor(p.z);
  const topAt = (x, z) => { try { const t = dim.getTopmostBlock({ x, z }); if (!t) return null; let y = t.location.y; for (let k = 0; k < 16; k++) { const b = dim.getBlock({ x, y, z }); if (b && /(leaves|_log|_wood|_stem|vine|grass$|fern|flower|snow_layer|mushroom|bush|azalea|bamboo|sugar_cane|cactus)/.test(b.typeId)) y--; else break; } return y; } catch { return null; } }; // 木・葉・草は地表に数えない (森の中で地下と誤認しない)
  const ring = []; for (const rad of [5, 9]) for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; const ty = topAt(bx + Math.round(Math.cos(a) * rad), bz + Math.round(Math.sin(a) * rad)); if (ty !== null) ring.push(ty); }
  if (ring.length < 4) return null;
  ring.sort((a, b) => a - b); const surf = ring[Math.floor(ring.length / 2)];
  if (r.surfaceExit && r.surfaceExit.mid === (r.mission?.id ?? "") ? surf < by : surf <= by + 3) { if (r.surfaceExit) { try { noteFail(bot, "mission:surface_exit_done", new Error(`y=${by}`)); } catch {} } r.surfaceExit = null; return null; } // 地上 (または浅い窪み) にいる
  const now = Date.now(), mid = r.mission?.id ?? "";
  if (r.surfaceExitGaveUp === mid) return null;
  let e = r.surfaceExit;
  if (!e || e.mid !== mid) { e = r.surfaceExit = { mid, at: now, bestY: by }; try { noteFail(bot, "mission:surface_exit", new Error(`y=${by} surf=${surf}`)); } catch {} }
  else if (by > e.bestY) { e.bestY = by; e.at = now; }
  else if (r.digUp || (now - e.at > 8000 && typeof startDigUp === "function" && startDigUp(bot, r, "surface_exit"))) { return { x: p.x, y: p.y, z: p.z }; } /* v0.5.341 P2: 8 秒上がれなければ掘って上がる (進めば bestY が更新され時計も戻る) */ else if (now - e.at > SURFACE_EXIT_STALL_MS) {
    r.surfaceExitGaveUp = mid; r.surfaceExit = null;
    try { noteFail(bot, "mission:surface_exit_stuck", new Error(`y=${by} surf=${surf}`)); } catch {}
    try { if (owner) say(owner, bot, "地下から地上へ出られませんでした。この指示は中止します。地上で、もう一度頼んでください", true); } catch {}
    try { if (r.longtask) abortLongTask(bot, null, r); else cancelMission(bot, owner, r, true); } catch {} // 長期タスクの leg だけ畳むと次の leg へ進んでしまうため全体を止める
    return null;
  }
  const selfTop = topAt(bx, bz);
  const open = selfTop !== null && selfTop < by; // 真上が空まで抜けている (縦坑の中)
  if (open) return { x: p.x, y: surf + 2, z: p.z }; // 縦坑: 真上へ上がる (地表より上に出れば通常の探索へ戻る)
  let col = null;
  for (let dx = -6; dx <= 6; dx++) for (let dz = -6; dz <= 6; dz++) { const ty = topAt(bx + dx, bz + dz); if (ty === null || ty >= by) continue; const d = Math.hypot(dx, dz); if (!col || d < col.d) col = { x: bx + dx, z: bz + dz, d }; }
  if (col) return { x: col.x + 0.5, y: p.y, z: col.z + 0.5 }; // 空へ抜ける柱の真下へ (着けば次の判断で上がる)
  return { x: p.x, y: surf + 2, z: p.z }; // 抜け道なし: 真上へ (clearPathAhead が真上を掘る)
}
// KEEP-AT-IT-01 (v0.5.308): 潜行 leg を「すぐ投げ出さない」。溶岩・岩盤・落下ブロック (砂・砂利) の保持・未読が続いた時、
// 従来は leg を畳んで既存の中断経路 (長期タスク中断) へ落としていた。所持が増えるまでに最大 MINE_RETRY_MAX 回は
// 場所 (乾いた足場 6 ブロック先) と方向を変えて掘り直す。採れたら回数を戻す。道具不足は場所では解けないので対象外。
const MINE_RETRY_MAX = 6;
function retryMineLeg(bot, r, leg, why) {
  try {
    if (!r.mineLeg) return false;
    const key = `${leg?.item || ""}@${leg?.depth ?? ""}`, cnt = countOfGroup(countInv(bot), leg?.item);
    const mr = (r.mineRetry && r.mineRetry.key === key) ? r.mineRetry : (r.mineRetry = { key, n: 0, cnt });
    if (cnt > mr.cnt) { mr.n = 0; mr.cnt = cnt; }
    if (mr.n >= MINE_RETRY_MAX) { noteFail(bot, "branchmine:retry_exhausted", new Error(`${key} ${why}`)); r.mineRetry = null; return false; }
    mr.n++;
    const d0 = r.mineDir || { x: 1, z: 0 }; const turns = [{ x: -d0.z, z: d0.x }, { x: -d0.x, z: -d0.z }, { x: d0.z, z: -d0.x }];
    const nd = turns[(mr.n - 1) % turns.length]; r.mineDir = nd; r.spiral = null; r.resteerGuard = null;
    const p = bot.location; let ds = null;
    try { const near = { x:p.x + nd.x * 6, y:p.y, z:p.z + nd.z * 6 }; ds = why === "dive_no_dry_start" && typeof findDryDiveStart === "function" ? findDryDiveStart(bot.dimension, near) : findDryStand(bot.dimension, near, 6); } catch {}
    r.mineRelocTo = ds || null; r.mineRelocAt = ds ? Date.now() : 0; if (ds) r.target = ds;
    noteFail(bot, "branchmine:retry", new Error(`${key} ${why} #${mr.n}`));
    return true;
  } catch { return false; }
}
// KEEP-AT-IT-01 (v0.5.308): 潜行 leg の上限は「掘れている間は続ける、ただし対象が1個も増えないまま15分」。
// 掘削の成功は進捗に数えるため (F1)、レアな鉱石 (古代の残骸など) でも途中で投げ出さないが、永久には掘らない。
const MINE_LEG_NO_GAIN_MS = 2700000; // v0.5.316: 15分 → 45分 (その間に6分ごとの場所替えを最大6回挟む)
const MINE_RELOCATE_MS = 360000, MINE_RELOCATE_MAX = 6;
function mineLegNoGain(bot, r, leg) {
  try {
    const key = `${leg?.item || ""}#${r.longtask ? r.longtask.legIdx : (r.mission?.id ?? "")}`, now = Date.now(), cnt = countOfGroup(countInv(bot), leg?.item); // 深度違いで作り直されても同じ leg として数える
    const g = r.mineGain;
    if (!g || g.key !== key || cnt > g.cnt) { r.mineGain = { key, cnt, at: now, relocs: (g && g.key === key && cnt > g.cnt) ? 0 : (g?.key === key ? g.relocs || 0 : 0), lastAt: now }; return false; }
    // MINE-RELOCATE-01 (v0.5.316, 項目39 フォローアップ): 無収量で中止する前に、場所を変えて掘り直す。採れたら回数を戻す。
    if (now - (g.lastAt || g.at) >= MINE_RELOCATE_MS && (g.relocs || 0) < MINE_RELOCATE_MAX) { g.relocs = (g.relocs || 0) + 1; g.lastAt = now; return "relocate"; }
    if (now - g.at < MINE_LEG_NO_GAIN_MS) return false;
    r.mineGain = null; r.mineNoGainFor = key; noteFail(bot, "branchmine:no_gain_15min", new Error(key));
    return true;
  } catch { return false; }
}
// TOOL-REMAKE-LEVEL-01 (v0.5.309): 現在の採掘工程が最終的に要求するツルハシ等級 (requiredPickLevel と同じ尺度)。
// 潜行 leg の対象、無ければ実行中ミッションの採取対象から決める。製錬後の名前 (iron_ingot / raw_iron) も鉱石として読む。
function legPickReq(r) {
  const ids = [r.mineLeg?.item, (r.mission?.steps || []).find((s) => s && s.type === "gather_block" && s.status === "active")?.target];
  let lv = 0;
  for (const id0 of ids) {
    const id = String(id0 || "");
    if (!id) continue;
    if (/ancient_debris|netherite|obsidian/.test(id)) lv = Math.max(lv, 4);
    else if (/diamond|emerald|redstone|gold/.test(id)) lv = Math.max(lv, 3);
    else if (/iron|lapis/.test(id)) lv = Math.max(lv, 2);
  }
  return lv;
}
const HUNT_TURN_RADIUS = 16; // S304-004 (v0.5.309)
// MINE-FOUND-GATE-01 (v0.5.310): 洞窟の近くで「周りは石なのに丸石・石炭・鉄を掘らない」実機報告。
// 洞窟は壁の石や鉱石が遠くまで見える (可視窓・光線走査) ため、潜行 leg でも「見えている遠い対象」へ向かう採取が
// 優先され、洞窟の床や壁の足場が取れずに接近が止まり、潜行 (平原では動いた) へ渡らなかった。
//   - 石・丸石: 手の届く範囲 (4.5) より遠い石は使わず、その場で掘り下げる (どこを掘っても石は出る)
//   - 鉱石: 見えている対象に 20 秒寄っても作業が始まらなければ、その対象を外して掘り下げへ渡す (告知1回)
const MINE_FOUND_STALL_MS = 20000, MINE_STONE_REACH = 4.5;
function mineFoundGate(bot, owner, r, step, ft) {
  if (!ft || !ft.found || ft.kind !== "block" || !step || step.type !== "gather_block" || !r.mineLeg || r.work) { if (!ft?.found || r.work) r.mineFoundWatch = null; return ft; }
  const tid = String(step.target || ""), cell = String(ft.typeId || "");
  const stoneLike = /(cobble|(^|:)stone$|deepslate$|cobbled_deepslate|group:stone)/.test(tid) || /(^|:)(stone|deepslate|granite|diorite|andesite|tuff)$/.test(cell);
  const ore = /_ore$|ancient_debris/.test(cell);
  if (!stoneLike && !ore) return ft;
  const key = `${bot.dimension.id}|${step.target}|${r.mission?.id ?? ""}`, now = Date.now();
  const d = Math.hypot(ft.loc.x + 0.5 - bot.location.x, ft.loc.y + 0.5 - bot.location.y, ft.loc.z + 0.5 - bot.location.z);
  const toDig = () => { r.mineDigNow = key; r.mTargetLoc = null; r.mTargetKey = null; r.mineFoundWatch = null; return { found: false, detail: { state: "unknown", via: "mine_found_gate" } }; };
  if (stoneLike && !ore && d > MINE_STONE_REACH) { if (r.mineDigNow !== key) { try { noteFail(bot, "mission:mine_dig_here", new Error(`${cell} d=${d.toFixed(1)}`)); } catch {} } return toDig(); }
  const fk = `${ft.loc.x},${ft.loc.y},${ft.loc.z}`;
  if (r.mineFoundSkip && r.mineFoundSkip[fk] > now) return toDig();
  const w = r.mineFoundWatch;
  if (!w || w.fk !== fk) { r.mineFoundWatch = { fk, at: now, best: d }; return ft; }
  if (d < w.best - 1) { w.best = d; w.at = now; return ft; }
  if (now - w.at < MINE_FOUND_STALL_MS) return ft;
  if (!r.mineFoundSkip) r.mineFoundSkip = {}; r.mineFoundSkip[fk] = now + 300000;
  try { noteFail(bot, "mission:mine_found_unreachable", new Error(`${cell} ${fk} d=${d.toFixed(1)}`)); } catch {}
  try { if (owner && (!r.mineFoundSayAt || now - r.mineFoundSayAt > 60000)) { r.mineFoundSayAt = now; say(owner, bot, "見えている鉱石に近づけないので、ここから掘り進めます", true); } } catch {}
  return toDig();
}
// SHAFT-REUSE-01 (v0.5.311): 掘った螺旋階段を覚えて、潜り直す時はそれを通る (実機報告: 道具が壊れて地上で作り直した後、
// 今いる場所を起点に向きの違う螺旋を作り、既存の螺旋に重ねて掘り返していた → 道具の耐久と時間の無駄)。
// 既存の螺旋のセルは空気なので、同じ幾何で辿れば digAt は "clear" を返し何も掘らない (耐久を使わない)。
// 底へ着いた後の前方掘りは同じ螺旋の出口方向になるため、前の坑道もそのまま通って先端から掘り足す。
const SHAFT_REUSE_RADIUS = 32, SHAFT_MAX = 8;
function shaftStoreKey(bot) { return "cb_shafts"; }
function loadShafts(bot, r) {
  if (Array.isArray(r.knownShafts)) return r.knownShafts;
  let a = []; try { const raw = bot.getDynamicProperty?.(shaftStoreKey(bot)); if (typeof raw === "string") a = JSON.parse(raw); } catch {}
  r.knownShafts = Array.isArray(a) ? a.filter((s) => s && Number.isFinite(s.x0) && Number.isFinite(s.y0)) : [];
  return r.knownShafts;
}
function rememberShaft(bot, r, st) {
  const list = loadShafts(bot, r); const dim = bot.dimension.id;
  const rec = { dim, x0: st.x0, z0: st.z0, y0: st.y0, chirality: st.chirality, phase: st.phase, bottom: st.y0 - Math.max(0, st.k || 0), at: Date.now() }; // v0.5.327 §1: 底は実際に掘った段 (旧形は目標深さを記録し、未掘削の段を入口にしていた)
  const i = list.findIndex((s) => s.dim === dim && s.x0 === rec.x0 && s.z0 === rec.z0 && s.y0 === rec.y0 && s.chirality === rec.chirality && s.phase === rec.phase);
  if (i >= 0) { list[i].bottom = Math.min(list[i].bottom, rec.bottom); list[i].at = rec.at; } else { list.push(rec); while (list.length > SHAFT_MAX) list.shift(); }
  try { bot.setDynamicProperty?.(shaftStoreKey(bot), JSON.stringify(list)); } catch {}
}
function shaftNoteBottom(bot, r, st, y) { try { const list = loadShafts(bot, r); const s = list.find((x) => x.dim === bot.dimension.id && x.x0 === st.x0 && x.z0 === st.z0 && x.y0 === st.y0 && x.chirality === st.chirality && x.phase === st.phase); if (s && y < s.bottom) { s.bottom = y; bot.setDynamicProperty?.(shaftStoreKey(bot), JSON.stringify(list)); } } catch {} }
// 戻り値: 螺旋状態 (この場で既存の螺旋に乗っている) / "walk" (既存の螺旋の入口へ移動中) / null (近くに無い)
function reuseKnownShaft(bot, r, pos, targetY, sKey, own = null) {
  const list = loadShafts(bot, r); if (!list.length) return null; const nowMs = Date.now(); const skip = r.shaftSkip || {};
  const dim = bot.dimension.id, py = Math.floor(pos.y);
  let best = null;
  for (const s of list) {
    if (s.dim !== dim || s.y0 < py - 1) continue; // 今の高さより上から始まる螺旋だけ (下にある螺旋へは入れない)
    if (own && s.x0 === own.x0 && s.z0 === own.z0 && s.y0 === own.y0 && s.chirality === own.chirality && s.phase === own.phase) continue; if ((skip[`${s.x0},${s.z0},${s.y0}`] || 0) > nowMs) continue; // v0.5.327 §1
    if (typeof shaftReachableFrom === "function" && !shaftReachableFrom(s, pos, py)) continue; /* v0.5.329 §1 形1: 選ぶ時点で歩いて届く候補だけ */ if (Number.isFinite(s.bottom) && py < s.bottom - 1) continue; // v0.5.328 §B 型C: 今の高さまで掘られていない螺旋は候補にしない。入口が実際の底 (上) に丸められ、地下からは歩いて届かない (歩く→15 秒→後回し、を候補の数だけ繰り返していた)
    const d = Math.hypot(pos.x - (s.x0 + 1), pos.z - (s.z0 + 1)); if (d > SHAFT_REUSE_RADIUS) continue;
    if (!best || d < best.d) best = { s, d };
  }
  if (!best) return null;
  const s = best.s;
  const st = { ...createSpiral({ x: 0, z: 0, y: s.y0, targetY: Math.min(targetY, s.y0 - 1), chirality: s.chirality, phase: s.phase }), x0: s.x0, z0: s.z0, key: sKey, reused: true };
  const lk = spiralLocateK(st, pos);
  if (lk != null) { st.k = lk; if (!r.shaftReuseNoted || r.shaftReuseNoted !== `${s.x0},${s.z0},${s.y0}`) { r.shaftReuseNoted = `${s.x0},${s.z0},${s.y0}`; try { noteFail(bot, "branchmine:shaft_reuse", new Error(`${s.x0},${s.y0},${s.z0} k=${lk} bottom=${s.bottom}`)); } catch {} } rememberShaft(bot, r, st); return st; }
  // 入口 (今の高さに一番近い段) へ移動する。上の段から入れば空いた段を降りるだけになる
  const kEntry = Math.max(0, Math.min(s.y0 - py, s.y0 - s.bottom));
  const c = spiralStepCell(st, kEntry);
  const ent = { x: c.x + 0.5, y: c.y, z: c.z + 0.5 };
  if (!r.shaftWalk || r.shaftWalk.k !== `${s.x0},${s.z0},${s.y0}`) r.shaftWalk = { k: `${s.x0},${s.z0},${s.y0}`, at: Date.now() };
  { const sw = r.shaftWalk, dNow = Math.hypot(pos.x - ent.x, pos.y - ent.y, pos.z - ent.z); if (sw.bestD == null || dNow < sw.bestD - 1) { sw.bestD = dNow; sw.bestAt = Date.now(); } sw.stalled = Date.now() - (sw.bestAt || sw.at) > 15000 || (r.simMove?.status === "blocked" && r.simMove?.reason === "unreachable"); } // v0.5.326 §1: 近づけていないなら 15 秒で見切る (旧形は一律 60 秒待ち、324 dia39_xl で 16 回 = 最大約 19,000 tick)
  if (Date.now() - r.shaftWalk.at > 60000 || r.shaftWalk.stalled) { // v0.5.327 §1: 着けなかっただけでは忘れない。入口の段が実際に空いていなければ (塞がれた・崩れた = 存在しない) 忘れ、空いていれば今回は後回し (10 分)
    const gone = (typeof shaftEntryGone === "function") ? shaftEntryGone(bot, st, kEntry) : true;
    if (gone) { const i = list.indexOf(s); if (i >= 0) list.splice(i, 1); try { bot.setDynamicProperty?.(shaftStoreKey(bot), JSON.stringify(list)); } catch {} try { noteFail(bot, "branchmine:shaft_forget", new Error(`${s.x0},${s.y0},${s.z0} absent`)); } catch {} }
    else { (r.shaftSkip ??= {})[`${s.x0},${s.z0},${s.y0}`] = Date.now() + 600000; const why = Date.now() - r.shaftWalk.at > 60000 ? "timeout" : (r.simMove?.status === "blocked" && r.simMove?.reason === "unreachable") ? "unreachable" : "no_approach_15s"; try { noteFail(bot, "branchmine:shaft_skip", new Error(`${s.x0},${s.y0},${s.z0} why=${why} py=${py} entryY=${c.y} bottom=${s.bottom} d=${Math.round(r.shaftWalk.bestD ?? -1)}`)); } catch {} } // v0.5.328 §B: 理由 (why=) と高さを残す
    r.shaftWalk = null; return null;
  }
  r.target = ent;
  return "walk";
}
// S304-017 (v0.5.312): 会話経路の拠点登録。chat_rei の rei_home_register は「拠点、登録完了」と話すだけで (act は patrol_home=
// 作業モード切替)、実際の登録 (cb_home) はリモコンのフォーム経路にしか無かった。直後の「雨が止んだら拠点に戻って」が
// homeOf() で登録なし扱いになっていた。登録の意図がはっきりした発話だけ、フォームと同じ形 (近くのコンテナ優先、無ければ主人の足元) で登録する。
const HOME_REGISTER_RE = /((ここ|この場所|そこ)(を|が)?(拠点|家|ホーム|帰る場所))|(拠点|家|ホーム|帰る場所)(を|に)?(登録|設定|にして|にする|だ$|です)|ここが家/;
function chatHomeRegister(p, bot, r, raw) {
  const t = String(raw || "");
  if (!HOME_REGISTER_RE.test(t) || /(戻|帰って|帰れ|行って|どこ|[?？])/.test(t)) return null; // 帰還・質問は登録ではない
  let loc = null;
  try { const vb = p.getBlockFromViewDirection?.({ maxDistance: 10 }); if (vb && isContainerBlock(vb.block.typeId)) loc = vb.block.location; } catch {}
  if (!loc) { outer: for (let x = -4; x <= 4; x++) for (let y = -2; y <= 2; y++) for (let z = -4; z <= 4; z++) { try { const b = p.dimension.getBlock({ x: Math.floor(p.location.x) + x, y: Math.floor(p.location.y) + y, z: Math.floor(p.location.z) + z }); if (b && isContainerBlock(b.typeId)) { loc = b.location; break outer; } } catch {} } }
  if (!loc) { try { loc = { x: Math.floor(p.location.x), y: Math.floor(p.location.y), z: Math.floor(p.location.z) }; } catch { return false; } }
  try {
    dps(bot, "cb_home", JSON.stringify(stampPersistVersion({ x: loc.x, y: loc.y, z: loc.z, dim: p.dimension.id })));
    const ok = !!homeOf(bot);
    try { noteFail(bot, ok ? "home:registered" : "home:register_failed", new Error(`${loc.x},${loc.y},${loc.z} via=chat`)); } catch {}
    return ok;
  } catch { return false; }
}
// S304-015 (v0.5.312): 原木選択の既知の木 (知覚で積んだ treeCands) 経路は走査より前に return しており、309 の
// recheckKnownScan 側の修正 (近い方を採る) に届いていなかった (項目71: 植えた木 3 マスより既存の木 7 マスを選択)。
// 既知の木を返す前に、可視走査の結果で 1.5 ブロック以上近い木があればそちらを選ぶ。乗り換え (preemptNearTarget) も
// findMissionTarget を通るため、作業の合間に近い木が見えれば固定目標から乗り換わる。
function nearerVisibleLog(bot, r, ids, tp) {
  if (ids.some((id) => scanCachePeek(r, id, bot).state === "stale")) scanBlocksNear(bot, r, ids);
  const dTp = dist(bot.location, tp.loc); let best = null;
  for (const id of ids) { const pk = scanCachePeek(r, id, bot); if (pk.state !== "hit" || !pk.loc) continue; if (scanBanned(r, pk.loc, id, Date.now())) continue; if (r.workBan && isWorkBanned(r.workBan, pk.loc, id, Date.now())) continue; const d = dist(bot.location, pk.loc); if (!best || d < best.d) best = { loc: pk.loc, typeId: id, d }; }
  if (!best || best.d + 1.5 > dTp) return null;
  const k = `${best.loc.x},${best.loc.y},${best.loc.z}`;
  if (r.nearLogNoted !== k) { r.nearLogNoted = k; try { noteFail(bot, "mission:target_select_near", new Error(`${best.typeId} d=${best.d.toFixed(1)} < known ${dTp.toFixed(1)}`)); } catch {} }
  return { found: true, kind: "block", loc: best.loc, typeId: best.typeId, detail: { state: "present", via: "near_scan" } };
}
// ===== WH-AUTO-01 (v0.5.313): チェストの自動整理 =====
// 「チェスト整理して」(表記ゆれは chat_gate.normalizeWarehouseWords) で、拠点 (未登録なら主人の周り) の箱を自分で見つけ、
// 中身から行き先 (鉱石・金属/木材/食料/建材/雑貨) を決めて台帳へ自動登録し、既存の整理エンジン (runWarehouseSort) で仕分ける。
// 手動で登録・除外した箱は上書きしない。箱が足りなければチェストを作るタスクを入れ、作り終えたら箱の隣に置いて整理し直す。
const WH_AUTO_R = 12, WH_AUTO_DY_MIN = -4, WH_AUTO_DY_MAX = 6;
function whAutoCenter(p, bot) {
  const h = homeOf(bot);
  if (h && h.dim === bot.dimension.id) return { x: Math.floor(h.x), y: Math.floor(h.y), z: Math.floor(h.z), home: true };
  const l = p?.location || bot.location; return { x: Math.floor(l.x), y: Math.floor(l.y), z: Math.floor(l.z), home: false };
}
function scanHomeContainers(bot, c) {
  const out = []; const dim = bot.dimension;
  for (let dx = -WH_AUTO_R; dx <= WH_AUTO_R; dx++) for (let dz = -WH_AUTO_R; dz <= WH_AUTO_R; dz++) for (let dy = WH_AUTO_DY_MIN; dy <= WH_AUTO_DY_MAX; dy++) {
    let b = null; try { b = dim.getBlock({ x: c.x + dx, y: c.y + dy, z: c.z + dz }); } catch {}
    if (!b || !/(^|:)(chest|barrel|trapped_chest)$/.test(b.typeId || "")) continue;
    let size = 0; try { size = b.getComponent("minecraft:inventory")?.container?.size || 0; } catch {}
    if (!size) continue;
    out.push({ key: warehouseKeyOf(dim.id, b.location.x, b.location.y, b.location.z), x: b.location.x, y: b.location.y, z: b.location.z, typeId: b.typeId, size });
  }
  return dedupeLargeChests(out);
}
function autoSetupWarehouse(p, bot, r) {
  const c = whAutoCenter(p, bot);
  const cells = scanHomeContainers(bot, c);
  let reg = r.warehouse || createWarehouseRegistry();
  const boxes = [];
  for (const cell of cells) {
    const ex = (reg.boxes || []).find((b) => b && b.key === cell.key);
    const locked = !!(ex && !ex.auto); // 手動の登録・除外は尊重する
    const slots = []; try { const cont = bot.dimension.getBlock({ x: cell.x, y: cell.y, z: cell.z })?.getComponent("minecraft:inventory")?.container; if (cont) for (let i = 0; i < cont.size; i++) { const it = cont.getItem(i); slots.push(it ? { typeId: it.typeId, amount: it.amount } : null); } } catch {}
    boxes.push({ key: cell.key, capacity: cell.size, slots, locked, cell });
  }
  const plan = planAutoWarehouse(boxes);
  for (const b of boxes) {
    const cat = plan.assign[b.key]; if (!cat) continue;
    const res = registerBox(reg, { key: b.key, dim: bot.dimension.id, role: "dest", category: cat, pairKey: b.cell.pairKey || null });
    if (res.ok) { reg = res.reg; reg.boxes = reg.boxes.map((x) => (x.key === b.key ? { ...x, auto: true } : x)); }
  }
  r.warehouse = reg; try { saveWarehouse(bot, r); } catch {}
  try { noteFail(bot, "warehouse:auto_setup", new Error(`boxes=${boxes.length} assigned=${Object.keys(plan.assign).length} shortage=${plan.shortage} home=${c.home}`)); } catch {}
  return { center: c, boxes, plan };
}
function runAutoWarehouse(p, bot, r, opts = {}) {
  try {
    const st = autoSetupWarehouse(p, bot, r);
    if (!st.boxes.length) { say(p, bot, st.center.home ? "拠点の近くにチェストが見つかりませんでした。チェストを置いてから、もう一度どうぞ" : "近くにチェストが見つかりませんでした。拠点を登録するか、チェストのそばで言ってください", true); return; }
    const used = st.plan.categories.map((k) => categoryLabelOf(k) || k);
    say(p, bot, `${st.center.home ? "拠点" : "この辺り"}のチェストを${st.boxes.length}個見つけました。${used.length ? used.join("・") + "に分けて" : ""}整理します`, true);
    runWarehouseSort(p, bot, r);
    if (st.plan.shortage > 0) { if (opts.noCraft) say(p, bot, `まだ箱が${st.plan.shortage}個足りません。入りきらない分は元の箱に残しています`, true); else startWarehouseChestCraft(p, bot, r, st.plan.shortage, st.center); }
  } catch { try { say(p, bot, "整理の準備で問題が起きました。何も動かしていません", true); } catch {} }
}
function startWarehouseChestCraft(p, bot, r, n, center) {
  const have = countInv(bot)["minecraft:chest"] || 0;
  r.whAfterCraft = { need: n, ownerId: p?.id ?? null, center, at: Date.now() }; r.whCraftEnd = null;
  try { noteFail(bot, "warehouse:chest_shortage", new Error(`need=${n} have=${have}`)); } catch {}
  if (have >= n) { say(p, bot, `箱が${n}個足りません。手持ちのチェストを置いて、整理し直します`, true); return; }
  if (r.longtask || (r.mission && r.mission.status === "active")) { say(p, bot, `箱が${n}個足りません。今の作業が終わったらチェストを作ります`, true); r.whAfterCraft.deferred = true; return; }
  say(p, bot, `箱が${n}個足りません。チェストを${n - have}個作って置いてから、整理し直します`, true);
  startMission(bot, p, r, { kind: "gather", give: false, target: "minecraft:chest", amount: n - have, keepResult: true, constraints: { hostiles: "avoid", forbiddenTargets: [], caps: [], window: null }, sideTasks: [], returnTo: "owner", name: "チェスト" });
}
// 置き場所: 既に登録した箱の隣 (同じ高さ・床が固体・上が空気)。チェスト同士が横に並ぶと大きいチェストに合体するため、
// 横に他のチェストが無いセル (1マス空ける) を選ぶ。
function findChestSpot(bot, r, center) {
  const dim = bot.dimension; const keys = (r.warehouse?.boxes || []).filter((b) => b && b.auto).map((b) => b.key.split("|")[1].split(",").map(Number));
  const anchors = keys.length ? keys : [[center.x, center.y, center.z]];
  const isAir = (x, y, z) => { try { return dim.getBlock({ x, y, z })?.typeId === "minecraft:air"; } catch { return false; } };
  const isChest = (x, y, z) => { try { return /chest$/.test(dim.getBlock({ x, y, z })?.typeId || ""); } catch { return false; } };
  const solid = (x, y, z) => { try { const b = dim.getBlock({ x, y, z }); return !!b && b.typeId !== "minecraft:air" && !b.isLiquid; } catch { return false; } };
  for (const [ax, ay, az] of anchors) for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, 2], [2, -2], [-2, -2], [3, 0], [-3, 0], [0, 3], [0, -3]]) {
    const x = ax + dx, y = ay, z = az + dz;
    if (!isAir(x, y, z) || !isAir(x, y + 1, z) || !solid(x, y - 1, z)) continue;
    if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([ex, ez]) => isChest(x + ex, y, z + ez))) continue;
    return { x, y, z };
  }
  return null;
}
function tickWarehouseAfterCraft(bot, p, r) {
  const w = r.whAfterCraft; if (!w) return false;
  if (r.longtask || r.mission || r.pendingAfterTool) { if (!w.deferred) w.activeAt = Date.now(); if (Date.now() - w.at > 900000 && !w.deferred) { r.whAfterCraft = null; say(p, bot, "チェストを用意できませんでした (15分たっても作れませんでした)。整理は今ある箱の分だけです", true); try { noteFail(bot, "warehouse:chest_craft_failed", new Error(`need=${w.need} timeout_15min`)); } catch {} return true; } return false; } // A8 S313-001 (v0.5.320): 製作中 (長期タスク・ミッション・道具待ち) は見張り窓を進めない。上限は 15 分
  if (w.deferred) { w.deferred = false; startWarehouseChestCraft(p, bot, r, w.need, w.center); return true; }
  const cont = invOf(bot); const have = countInv(bot)["minecraft:chest"] || 0;
  if (!have) {
    { const v = (typeof whCraftVerdict === "function") ? whCraftVerdict(w, r.whCraftEnd, Date.now()) : null; if (v) { r.whAfterCraft = null; r.whCraftEnd = null; say(p, bot, `チェストを用意できませんでした（${v.say}）。整理は今ある箱の分だけです`, true); try { noteFail(bot, "warehouse:chest_craft_failed", new Error(`need=${w.need} why=${v.why}${r.lastCraftLegFail && Date.now() - r.lastCraftLegFail.at < 120000 ? " " + r.lastCraftLegFail.text : ""}`)); } catch {} } } /* v0.5.325 §2 (A8 S313-001): 失敗は「製作の終わりを受け取った」か「タスクが無い状態が 60 秒続いた」時だけ。タスクが一瞬消えた (工程の切り替え等) だけでは失敗にしない */
    return false;
  }
  let placed = 0;
  for (let i = 0; i < Math.min(have, w.need); i++) {
    const spot = findChestSpot(bot, r, w.center); if (!spot) break;
    try { bot.dimension.getBlock(spot).setType("minecraft:chest"); } catch { break; }
    try { consumeFrom(cont, "minecraft:chest", 1); } catch {}
    placed++;
  }
  r.whAfterCraft = null;
  try { noteFail(bot, "warehouse:chest_placed", new Error(`placed=${placed} need=${w.need}`)); } catch {}
  if (!placed) { say(p, bot, "チェストを置ける場所が見つかりませんでした。チェストは手元に持っています", true); return true; }
  say(p, bot, `チェストを${placed}個置きました。整理し直します`, true);
  runAutoWarehouse(p, bot, r, { noCraft: true });
  return true;
}
// GEAR-PREFETCH-01 (v0.5.313, 項目39 §A): 「〜の防具一式」の受付と計画。従来は先頭部位 (ヘルメット1個) の計画だけが立ち、
// 素材 (鉄インゴット) を部位ごとに 5→8→7→4 と4回に分けて採りに行っていた (潜行・精錬の往復が4回)。
// 一式の素材の合計 (鉄なら24個) を1つの長期タスクで先にそろえ (手元に残す)、そろったら4部位を順にクラフトする。
const GEAR_MAT = { iron: "minecraft:iron_ingot", diamond: "minecraft:diamond", golden: "minecraft:gold_ingot", leather: "minecraft:leather" };
const GEAR_PER = { helmet: 5, chestplate: 8, leggings: 7, boots: 4 };
function gearMaterialTotal(gearSeq) {
  let mat = null, total = 0;
  for (const gid of gearSeq) { const m = /^(iron|diamond|golden|leather)_(helmet|chestplate|leggings|boots)$/.exec(String(gid).replace(/^minecraft:/, "")); if (!m) return null; if (mat && mat !== GEAR_MAT[m[1]]) return null; mat = GEAR_MAT[m[1]]; total += GEAR_PER[m[2]]; }
  return mat ? { mat, total } : null;
}
function gearPrefetch(p, bot, r, o, gearSeq) {
  const mt = gearMaterialTotal(gearSeq); if (!mt || gearSeq.length < 2) return false;
  const have = countInv(bot)[mt.mat] || 0;
  if (have >= mt.total) return false; // 素材はもうある: 従来どおり部位を順に作る
  r.pendingGearSet = gearSeq.map((gid) => "minecraft:" + gid); savePendingGearSet(bot, r);
  try { say(p, bot, `${gearQueueLine(o, gearSeq)}。先に${nameOfItem(mt.mat)}を${mt.total}個まとめてそろえます`, true); } catch {}
  try { noteFail(bot, "gear:set_plan", new Error(`${gearSeq.join(",")} mat=${mt.mat}x${mt.total} have=${have}`)); } catch {}
  startMission(bot, p, r, { kind: "gather", give: false, target: mt.mat, amount: mt.total, keepResult: true, setParts: gearSeq.map((g) => "minecraft:" + g), constraints: { hostiles: "avoid", forbiddenTargets: [], caps: [], window: null }, sideTasks: [], returnTo: "owner", name: nameOfItem(mt.mat) });
  return true;
}
// ===== INITIATIVE-01 (v0.5.314): 気が利く自発行動 =====
// 指示が無い間 (追従・おまかせ) に、判断核 initiative_math.decideInitiative が選んだ1つを実行する。
//   加勢: 主人が攻撃した相手・主人を攻撃した相手を一緒に狙う (見えていて16以内、ペット・村人等は除外)
//   主人の体力が低ければ食べ物を渡す / 実った作物の収穫 / 食料・木材・丸石の補充 / ツルハシ・たいまつの用意
// 自発の作業は initiative 印つき。主人の指示が来たら黙って譲る。「勝手に動かないで」で止まり「自由に動いて」で戻る (cb_initiative)。
const FOOD_RE = /(cooked_|bread|apple|carrot$|baked_potato|melon_slice|pumpkin_pie|cookie|_stew|_soup|sweet_berries|glow_berries|beef$|porkchop$|mutton$|chicken$|rabbit$|cod$|salmon$|dried_kelp)/;
const FEED_PREF = ["minecraft:golden_apple", "minecraft:cooked_beef", "minecraft:cooked_porkchop", "minecraft:cooked_mutton", "minecraft:cooked_chicken", "minecraft:cooked_salmon", "minecraft:cooked_cod", "minecraft:bread", "minecraft:baked_potato", "minecraft:apple", "minecraft:carrot", "minecraft:melon_slice", "minecraft:cookie"];
function initiativeEnabled(bot) { return dp(bot, "cb_initiative", "on") !== "off"; }
function initiativeInv(bot) {
  const inv = countInv(bot); let food = 0, logs = 0, planks = 0;
  for (const [id, n] of Object.entries(inv)) { if (FOOD_RE.test(id) && !/rotten|spider_eye|poisonous|pufferfish/.test(id)) food += n; if (/_log$|_stem$/.test(id)) logs += n; if (/_planks$/.test(id)) planks += n; }
  let free = 0; try { const c = invOf(bot); if (c) free = c.emptySlotsCount ?? 0; } catch {}
  return { food, logs, planks, cobble: (inv["minecraft:cobblestone"] || 0) + (inv["minecraft:cobbled_deepslate"] || 0), torches: inv["minecraft:torch"] || 0, coal: (inv["minecraft:coal"] || 0) + (inv["minecraft:charcoal"] || 0), sticks: inv["minecraft:stick"] || 0,
    hasPickaxe: Object.keys(inv).some((k) => /_pickaxe$/.test(k)), hasAxe: Object.keys(inv).some((k) => /_axe$/.test(k)), hasSword: Object.keys(inv).some((k) => /_sword$/.test(k)), free, raw: inv };
}
function tickAssist(bot, owner, r, mode) {
  const a = r.assistTarget; if (!a) return false;
  if (Date.now() - a.at > 10000) { r.assistTarget = null; return false; }
  let e = null; try { e = world.getEntity(a.id); } catch {}
  if (!e || !e.isValid || !e.location) { r.assistTarget = null; return false; }
  let d = 99; try { d = dist(bot.location, e.location); } catch {}
  const visible = d <= ASSIST_RANGE && entityVisible(bot, e, { noFov: true });
  const busy = !!(r.mission && r.mission.status === "active");
  if (!shouldAssist({ enabled: mode !== "stay", target: a, now: Date.now(), at: a.at, dist: d, visible, busy, hostilesPolicy: r.mission?.order?.constraints?.hostiles })) return false;
  if (!r.assistNoted || r.assistNoted !== a.id) { r.assistNoted = a.id; try { noteFail(bot, "initiative:assist", new Error(`${a.typeId} ${a.why} d=${d.toFixed(1)}`)); } catch {} try { say(owner, bot, a.why === "owner_defend" ? "守ります" : "加勢します", false); } catch {} }
  r.target = { ...e.location }; r.moveAct = "zap";
  try { const dx = e.location.x - bot.location.x, dz = e.location.z - bot.location.z; bot.setRotation?.({ x: 0, y: Math.atan2(-dx, dz) * 180 / Math.PI }); } catch {}
  if (d < 3.2) zapEntity(bot, r, e);
  a.at = Math.max(a.at, Date.now() - 5000); // 戦っている間は覚え続ける (最大で最後の攻撃から10秒)
  return true;
}
function initiativeBusy(r) { return !!(r.advisorRun || (r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) || r.longtask || (r.sustain && r.sustain.phase !== "suspended") || r.buildPlan || r.pendingConditionOrder || r.whAfterCraft || r.work); }
function tickInitiative(bot, owner, r, ctx, scan, mode) {
  if (!owner) return false;
  const en = initiativeEnabled(bot);
  if (en && tickAssist(bot, owner, r, mode)) return true;
  if (!en) return false;
  try { if (mode !== "stay" && tickCare(bot, owner, r, ctx)) return true; } catch {} // CARE-01 (v0.5.315): 主人の世話と拠点の手入れ
  try { if ((r.mission?.order?.initiative || r.longtask?.initiative) && mode === "follow" && owner.dimension.id === bot.dimension.id && dist(bot.location, owner.location) > 28) { if (r.longtask) abortLongTask(bot, null, r); if (r.mission) cancelMission(bot, owner, r, true); noteFail(bot, "initiative:leash", new Error("owner_far")); } } catch {} // 追従中の自発作業は主人から離れすぎたら切り上げる
  const busy = initiativeBusy(r);
  if (busy) { r.idleSince = 0; return false; }
  const now = Date.now(); if (!r.idleSince) r.idleSince = now;
  if (now - (r.initLastAt || 0) < 5000) return false; // 判断は5秒に1回
  r.initLastAt = now;
  let ownerDist = 99, ownerHpPct = null; try { ownerDist = owner.dimension.id === bot.dimension.id ? dist(bot.location, owner.location) : 99; } catch {} try { const h = hpOf(owner); ownerHpPct = h && h.max ? h.cur / h.max : null; } catch {}
  const inv = initiativeInv(bot);
  const seen = { animals: 0, trees: 0, crops: 0 };
  try { seen.animals = [...(scan?.animals || []), ...(scan?.animalsLos || [])].filter((x) => x && x.location && dist(bot.location, x.location) <= 16 && /(cow|pig|chicken|sheep|rabbit)$/.test(x.typeId)).length; } catch {}
  try { if (LOG_BLOCK_IDS.some((id) => scanCachePeek(r, id, bot).state === "stale")) scanBlocksNear(bot, r, LOG_BLOCK_IDS); seen.trees = LOG_BLOCK_IDS.filter((id) => { const pk = scanCachePeek(r, id, bot); return pk.state === "hit" && pk.loc && dist(bot.location, pk.loc) <= 16; }).length; } catch {}
  try { const crops = Object.keys(CROP_DROPS); if (crops.some((id) => scanCachePeek(r, id, bot).state === "stale")) scanBlocksNear(bot, r, crops); seen.crops = crops.filter((id) => { const pk = scanCachePeek(r, id, bot); return pk.state === "hit" && pk.loc && dist(bot.location, pk.loc) <= 12; }).length; } catch {}
  const dec = decideInitiative({ mode, enabled: en, busy, idleMs: now - r.idleSince, ownerPresent: true, ownerDist, danger: !!(ctx?.danger?.safetyNearestDist < 7 || ctx?.x?.bossNear), night: !!ctx?.env?.isNight, ownerHpPct, inv, seen, cool: r.initCool || {}, now });
  if (!dec) return false;
  r.initCool = { ...(r.initCool || {}), [dec.act]: now + (INIT_COOL_MS[dec.act] || 300000) };
  try { noteFail(bot, "initiative:" + dec.act, new Error(dec.reason)); } catch {} r.initLastAct = dec.act; // v0.5.325 §1: 提案実行で後回しにした時の再開用
  const mk = (kind, target, amount, name) => ({ kind, give: false, target, amount, keepResult: true, initiative: true, constraints: { hostiles: "avoid", forbiddenTargets: [], caps: [], window: null }, sideTasks: [], returnTo: "owner", name });
  switch (dec.act) {
    case "feed_owner": {
      const id = FEED_PREF.find((x) => (inv.raw[x] || 0) > 0) || Object.keys(inv.raw).find((x) => FOOD_RE.test(x) && /cooked_|bread|apple|baked/.test(x));
      if (!id) return false;
      const moved = deliverAmountToOwner(bot, owner, id, Math.min(3, inv.raw[id]));
      if (moved > 0) say(owner, bot, `${dec.say}（${nameOfItem(id)}×${moved}）`, true);
      return moved > 0;
    }
    case "harvest_crops": { say(owner, bot, dec.say, false); const crop = Object.keys(CROP_DROPS).find((id) => scanCachePeek(r, id, bot).state === "hit"); if (!crop) return false; startMission(bot, owner, r, mk("gather", crop, 8, null), false); if (r.mission) r.mission.order.initiative = true; return true; }
    case "gather_food": { const a = [...(scan?.animals || []), ...(scan?.animalsLos || [])].filter((x) => x && x.location && /(cow|pig|chicken|sheep|rabbit)$/.test(x.typeId)).sort((x, y) => dist(bot.location, x.location) - dist(bot.location, y.location))[0]; if (!a) return false; say(owner, bot, dec.say, false); startMission(bot, owner, r, mk("hunt", a.typeId, dec.amount || 2, null), false); if (r.mission) r.mission.order.initiative = true; return true; }
    case "gather_logs": { say(owner, bot, dec.say, false); startMission(bot, owner, r, mk("gather", "log", dec.amount || 8, "原木"), false); if (r.mission) { r.mission.order.initiative = true; } return true; }
    case "gather_cobble": { say(owner, bot, dec.say, false); startMission(bot, owner, r, mk("gather", "minecraft:cobblestone", dec.amount || 16, "丸石"), false); if (r.mission) r.mission.order.initiative = true; if (r.longtask) r.longtask.initiative = true; return true; }
    case "craft_pickaxe": { say(owner, bot, dec.say, false); const t = inv.cobble >= 3 ? "minecraft:stone_pickaxe" : "minecraft:wooden_pickaxe"; startMission(bot, owner, r, mk("gather", t, 1, null), false); if (r.mission) r.mission.order.initiative = true; if (r.longtask) r.longtask.initiative = true; return true; }
    case "craft_torches": { say(owner, bot, dec.say, false); startMission(bot, owner, r, mk("gather", "minecraft:torch", 8, "たいまつ"), false); if (r.mission) r.mission.order.initiative = true; if (r.longtask) r.longtask.initiative = true; return true; }
  }
  return false;
}
// ===== CARE-01 (v0.5.315): 主人の世話と拠点の手入れ (気が利く機能 第2弾) =====
// 判断は care_math.decideCare (純粋)。ここは状態の読み取りと実行だけ。3 秒に 1 回、加勢の次に評価する。
// 受け渡しは moveItems (スロットの ItemStack をそのまま動かし、耐久・エンチャント・名前を保つ)。
function moveItems(from, to, typeId, n) {
  let moved = 0; if (!from || !to) return 0;
  for (let i = 0; i < from.size && moved < n; i++) {
    let st = null; try { st = from.getItem(i); } catch {} if (!st || st.typeId !== typeId) continue;
    const take = Math.min(st.amount, n - moved);
    try {
      if (take === st.amount) { const rest = from.transferItem(i, to); const left = rest ? rest.amount : 0; moved += take - left; if (left > 0) break; }
      else { const part = st.clone(); part.amount = take; const rest = to.addItem(part); const got = take - (rest ? rest.amount : 0); if (got > 0) { const keep = st.clone(); keep.amount = st.amount - got; from.setItem(i, keep); moved += got; } if (rest) break; }
    } catch { break; }
  }
  return moved;
}
function countsOf(cont) { const out = {}; if (cont) for (let i = 0; i < cont.size; i++) { let it = null; try { it = cont.getItem(i); } catch {} if (it) out[it.typeId] = (out[it.typeId] || 0) + it.amount; } return out; }
function ownerToolsOf(owner) {
  const out = []; const frac = (it) => { try { const d = it.getComponent("minecraft:durability"); const max = d?.maxDurability ?? d?.maxDamage; if (!d || !(max > 0)) return null; return Math.max(0, 1 - (d.damage || 0) / max); } catch { return null; } };
  try { const eq = owner.getComponent("minecraft:equippable"); for (const sl of ["Mainhand", "Offhand", "Head", "Chest", "Legs", "Feet"]) { let it = null; try { it = eq?.getEquipment(EquipmentSlot[sl]); } catch {} if (!it) continue; const f = frac(it); if (f !== null) out.push({ typeId: it.typeId, frac: f, where: sl }); } } catch {}
  try { const c = invOf(owner); if (c) for (let i = 0; i < c.size; i++) { let it = null; try { it = c.getItem(i); } catch {} if (!it) continue; const f = frac(it); if (f !== null) out.push({ typeId: it.typeId, frac: f, where: "inv", slot: i }); } } catch {}
  return out;
}
function homeFurnaces(bot, r) {
  const h = homeOf(bot); if (!h || h.dim !== bot.dimension.id) return [];
  const now = Date.now();
  if (!r.furnaceCells || now - (r.furnaceCellsAt || 0) > 30000) {
    r.furnaceCellsAt = now; r.furnaceCells = [];
    for (let dx = -8; dx <= 8; dx++) for (let dz = -8; dz <= 8; dz++) for (let dy = -3; dy <= 3; dy++) { let b = null; try { b = bot.dimension.getBlock({ x: Math.floor(h.x) + dx, y: Math.floor(h.y) + dy, z: Math.floor(h.z) + dz }); } catch {} if (b && /(^|:)(furnace|lit_furnace|blast_furnace|lit_blast_furnace|smoker|lit_smoker)$/.test(b.typeId)) r.furnaceCells.push({ x: b.location.x, y: b.location.y, z: b.location.z }); }
  }
  const out = [];
  for (const c of r.furnaceCells) { try { const cont = bot.dimension.getBlock(c)?.getComponent("minecraft:inventory")?.container; if (!cont) continue; const inp = cont.getItem(0), fu = cont.getItem(1), outp = cont.getItem(2); out.push({ key: `${c.x},${c.y},${c.z}`, cell: c, cont, hasInput: !!inp, needFuel: !fu || fu.amount < 2, hasOutput: !!outp }); } catch {} }
  return out;
}
function depositToHome(bot, r) {
  // 自動整理の台帳 (WH-AUTO-01) の箱へ、カテゴリの合う箱を優先して入れる。台帳が無ければ拠点の周りを自動登録する。
  let boxes = (r.warehouse?.boxes || []).filter((b) => b && b.role === "dest");
  if (!boxes.length) { try { autoSetupWarehouse(null, bot, r); } catch {} boxes = (r.warehouse?.boxes || []).filter((b) => b && b.role === "dest"); }
  const bc = invOf(bot); if (!bc || !boxes.length) return 0;
  let moved = 0;
  for (let i = 0; i < bc.size; i++) {
    let st = null; try { st = bc.getItem(i); } catch {} if (!st || keepOnDeposit(st.typeId)) continue;
    const cat = autoCategoryOf(st.typeId);
    const order = [...boxes.filter((b) => b.category === cat), ...boxes.filter((b) => b.category !== cat)];
    for (const b of order) { const got = warehouseContainerOf(bot, b); if (!got) continue; const n = moveItems(bc, got.cont, st.typeId, st.amount); moved += n; let left = null; try { left = bc.getItem(i); } catch {} if (!left || left.typeId !== st.typeId) break; }
  }
  return moved;
}
function replantAt(bot, r, loc, cropId) {
  const seed = REPLANT_SEED[cropId]; if (!seed) return false;
  const dim = bot.dimension; let below = null, cell = null; try { below = dim.getBlock({ x: loc.x, y: loc.y - 1, z: loc.z }); cell = dim.getBlock(loc); } catch {}
  if (!below || below.typeId !== "minecraft:farmland" || !cell || cell.typeId !== "minecraft:air") return false;
  const bc = invOf(bot); if (!bc || !(countInv(bot)[seed] > 0)) return false;
  try { cell.setType(cropId); } catch { return false; }
  try { consumeFrom(bc, seed, 1); } catch {}
  try { if (!r.replantNoted || Date.now() - r.replantNoted > 60000) { r.replantNoted = Date.now(); noteFail(bot, "care:replant", new Error(`${cropId} ${loc.x},${loc.y},${loc.z}`)); } } catch {}
  return true;
}
function tickCare(bot, owner, r, ctx) {
  const now = Date.now(); if (now - (r.careAt || 0) < 3000) return false; r.careAt = now;
  let ownerNear = false; try { ownerNear = owner.dimension.id === bot.dimension.id && dist(bot.location, owner.location) <= 6; } catch {}
  const oc = invOf(owner), bc = invOf(bot);
  const eq = (() => { const o = {}; try { const e = owner.getComponent("minecraft:equippable"); for (const sl of ["Head", "Chest", "Legs", "Feet"]) { let it = null; try { it = e?.getEquipment(EquipmentSlot[sl]); } catch {} o[sl] = it ? it.typeId : null; } } catch {} return o; })();
  let homeNear = false; try { const h = homeOf(bot); homeNear = !!h && h.dim === bot.dimension.id && dist(bot.location, { x: h.x, y: h.y, z: h.z }) <= 16; } catch {}
  const furn = homeNear ? homeFurnaces(bot, r) : [];
  const dec = decideCare({ enabled: true, danger: !!(ctx?.danger?.safetyNearestDist < 7 || ctx?.x?.bossNear), now, cool: r.careCool || {}, warned: r.careWarned || {},
    ownerNear, ownerDim: owner.dimension?.id, ownerY: owner.location?.y,
    owner: ownerNear ? { free: oc?.emptySlotsCount ?? 99, counts: countsOf(oc), tools: ownerToolsOf(owner), equip: eq } : null,
    me: { free: bc?.emptySlotsCount ?? 0, counts: countsOf(bc) }, home: { near: homeNear, furnaces: furn.map(({ key, hasInput, needFuel, hasOutput }) => ({ key, hasInput, needFuel, hasOutput })) } });
  if (!dec) return false;
  r.careCool = { ...(r.careCool || {}), [dec.act]: now + (CARE_COOL_MS[dec.act] || 120000) };
  try { noteFail(bot, "care:" + dec.act, new Error(JSON.stringify({ ...dec, say: undefined }).slice(0, 160))); } catch {}
  const give = (id, n) => moveItems(bc, oc, id, n);
  switch (dec.act) {
    case "give_spare_tool": { const n = give(dec.item, 1); if (n) say(owner, bot, `${nameOfItem(dec.worn)}が${dec.say}（${nameOfItem(dec.item)}）`, true); return n > 0; }
    case "warn_tool": { r.careWarned = { ...(r.careWarned || {}), [dec.worn + "@" + dec.where]: true }; say(owner, bot, `${nameOfItem(dec.worn)}${dec.say}（${Math.round(dec.frac * 100)}%）`, true); return false; }
    case "hold_junk": { let tot = 0; const names = []; for (const id of dec.items) { const n = moveItems(oc, bc, id, 9999); if (n) { tot += n; names.push(nameOfItem(id)); } } if (tot) say(owner, bot, `${dec.say}（${names.join("、")}）。要る時は「返して」と言ってください`, true); r.heldForOwner = [...new Set([...(r.heldForOwner || []), ...dec.items])]; return tot > 0; }
    case "give_armor": { const n = give(dec.item, 1); if (n) say(owner, bot, `${dec.say}（${nameOfItem(dec.item)}）`, true); return n > 0; }
    case "give_arrows": case "give_torches": case "share_food": { const n = give(dec.item, dec.n); if (n) say(owner, bot, `${dec.say}（${nameOfItem(dec.item)}×${n}）`, true); return n > 0; }
    case "furnace_fuel": { const f = furn.find((x) => x.key === dec.key); if (!f) return false; const n = moveItems(bc, f.cont, dec.item, /coal/.test(dec.item) ? 8 : 16); if (n) say(owner, bot, dec.say, false); return n > 0; }
    case "furnace_collect": { const f = furn.find((x) => x.key === dec.key); if (!f) return false; let it = null; try { it = f.cont.getItem(2); } catch {} if (!it) return false; const n = moveItems(f.cont, bc, it.typeId, it.amount); if (n) say(owner, bot, `${dec.say}（${nameOfItem(it.typeId)}×${n}）`, false); return n > 0; }
    case "deposit_home": { const n = depositToHome(bot, r); if (n) say(owner, bot, `${dec.say}（${n}個）`, false); return n > 0; }
  }
  return false;
}
// MINE-RELOCATE-01 (v0.5.316, 項目39 フォローアップ): 潜行 leg で 6 分採れなければ、その周辺は掘り尽くした/外れと見て場所を変える (新しい向きの坑道で未踏の岩へ進む)。
// 直交方向へ向きを変え (毎回交互)、深さを 0 → -3 → +2 → -5 → +4 → -2 の順にずらす
// (見えている鉱石は従来どおり拾う)。ダイヤは塊の偏りが大きく、13 個採れた後の同じ周辺で 15 分空振りして全体中止になっていた。
const RELOCATE_DY = [0, -3, 2, -5, 4, -2];
function relocateMineLeg(bot, owner, r, leg) {
  const g = r.mineGain; const n = g?.relocs || 1;
  const d0 = r.mineDir || { x: 1, z: 0 }; const nd = n % 2 ? { x: -d0.z, z: d0.x } : { x: d0.z, z: -d0.x };
  r.mineDir = nd; r.spiral = null;
  r.mineDepthShift = { key: `${leg.item || ""}`, dy: RELOCATE_DY[(n - 1) % RELOCATE_DY.length] };
  try { noteFail(bot, "branchmine:relocate", new Error(`${leg.item} #${n} dir=${nd.x},${nd.z} dy=${r.mineDepthShift.dy} have=${g?.cnt ?? "?"}`)); } catch {}
  try { if (owner && (!r.relocSayAt || Date.now() - r.relocSayAt > 120000)) { r.relocSayAt = Date.now(); say(owner, bot, `この辺りでは${nameOfItem(leg.item) || "鉱石"}が見つかりません。場所を変えて掘り進めます（${n}回目）`, true); } } catch {}
}
// VOICE-01 (v0.5.317): 作業報告の言い回し層。重複抑止は素の文で判定したまま (上の say)、送る直前にだけ言い換える。
// 事実は speech_voice.js の捕獲でしか運ばない。文脈: 時間帯 / 好感度 / 同じ報告の繰り返し (20分) / 主人の体力 / 地下。
import { voiceLine } from "./speech_voice.js";
function voiceSay(owner, bot, r, text) {
  try {
    const c = {};
    try { const t = world.getTimeOfDay(); if (Number.isFinite(t)) c.hour = Math.floor((t / 1000 + 6) % 24); } catch {}
    try { c.bond = Number(dp(bot, "cb_bond", 30)); } catch {}
    try { const h = owner.getComponent("minecraft:health"); c.hurt = !!h && h.currentValue > 0 && h.currentValue <= 8; } catch {}
    try { c.deep = owner.dimension?.id === "minecraft:overworld" && owner.location.y < 20; } catch {}
    const now = Date.now(); const vr = r.voiceRep || (r.voiceRep = {}); const last = r.voiceLast || (r.voiceLast = {});
    const probe = voiceLine(text, c, () => 0, last); try { if (typeof affectTaskEvent === "function") affectTaskEvent(bot, r, probe.id); } catch {} if (!probe.id) return text;
    const rec = vr[probe.id]; const n = rec && now - rec.at < 1200000 ? rec.n + 1 : 1; vr[probe.id] = { n, at: now }; c.rep = n;
    const out = voiceLine(text, c, Math.random, last); if (out.id && out.idx >= 0) last[out.id] = out.idx;
    return out.text || text;
  } catch { return text; }
}
// AFFECT-01: 緊張・安心・覚醒度の軽量な数値モデル (affect.js) の配線。入力は buildContext の観測値 (LOS 通過の敵、
// 自分の被弾時刻、主人の体力の観測値、拠点距離) と作業報告だけ。出力は感情由来の短い発話と、直後の視線だけで、
// 指示・禁止・作業の成否・必要な報告には触れない。状態は cb_affect に 10 秒おき (変化時のみ) 保存する。
import { createAffect, advance as affectAdvance, observe as affectObserve, noteEvent as affectNote, planUtterance, noteSaid as affectSaid, gazeHint as affectGazeHintOf, serializeAffect, restoreAffect } from "./affect.js";
const AFFECT_MOB_JP = { "minecraft:zombie": "ゾンビ", "minecraft:husk": "ハスク", "minecraft:drowned": "ドラウンド", "minecraft:skeleton": "スケルトン", "minecraft:stray": "ストレイ", "minecraft:creeper": "クリーパー", "minecraft:spider": "クモ", "minecraft:cave_spider": "洞窟グモ", "minecraft:enderman": "エンダーマン", "minecraft:witch": "ウィッチ", "minecraft:pillager": "ピリジャー", "minecraft:vindicator": "ヴィンディケーター", "minecraft:slime": "スライム", "minecraft:phantom": "ファントム", "minecraft:blaze": "ブレイズ", "minecraft:ghast": "ガスト", "minecraft:magma_cube": "マグマキューブ", "minecraft:piglin_brute": "ピグリンブルート", "minecraft:hoglin": "ホグリン", "minecraft:wither_skeleton": "ウィザースケルトン", "minecraft:warden": "ウォーデン", "minecraft:silverfish": "シルバーフィッシュ" };
function affectOf(bot, r, now) { if (!r.affect) { let raw = ""; try { raw = dp(bot, "cb_affect", ""); } catch {} r.affect = raw ? restoreAffect(raw, now) : createAffect(now); } return r.affect; }
function tickAffect(bot, owner, r, ctx, scan) {
  const now = Date.now(); const a = affectOf(bot, r, now);
  const dz = ctx?.danger || {};
  const obs = { visibleHostiles: dz.visualCount || 0, visibleNearestDist: dz.visualNearestDist ?? 999, visibleCause: scan?.nearestVisibleHostile?.typeId || null, ownerTargeted: !!dz.visualOwnerTargeted,
    selfHurtAt: r.lastSelfHurtAt || 0, ownerHpPct: ctx?.owner?.present ? ctx.owner.hpPct : null, ownerDist: ctx?.self?.distOwner ?? 999, homeDist: ctx?.self?.distHome ?? null, atHome: (ctx?.self?.distHome ?? 999) <= 8 };
  affectAdvance(a, now, obs); affectObserve(a, obs, now);
  let cc = null; try { cc = r.conv?.getContext?.() || null; } catch {}
  const chatAgoMs = cc && cc.sinceLastSec != null ? cc.sinceLastSec * 1000 : 1e9;
  const u = planUtterance(a, { now, chatAgoMs, questionOpen: !!(cc && cc.flow?.lastType === "question" && chatAgoMs < 20000), lastAnySayAgoMs: now - (r.sayCd || 0), names: (id) => AFFECT_MOB_JP[id] || null, rng: Math.random });
  if (u && say(owner, bot, u.text, u.intent === "direct")) affectSaid(a, u, now);
  if (now - (r.affectSavedAt || 0) >= 10000) { r.affectSavedAt = now; try { const raw = serializeAffect(a); if (raw && raw !== r.affectSig) { r.affectSig = raw; dps(bot, "cb_affect", raw); } } catch {} }
}
function affectTaskEvent(bot, r, id) {
  if (!id) return; const now = Date.now(); const a = affectOf(bot, r, now);
  const kind = id === "mission_done" || id === "longtask_done" ? "task_success" : (id === "longtask_abort" || id === "mission_suspend") ? "task_fail" : null;
  if (kind) affectNote(a, { kind, key: `${kind}:${Math.round(now / 2000)}` }, now);
}
function affectGaze(bot, gz) {
  const r = rt(bot); const k = r.affect ? affectGazeHintOf(r.affect, Date.now()) : null;
  if (!k || (gz && (gz.gaze === "danger" || gz.gaze === "danger_then_owner"))) return gz;
  return { ...(gz || {}), gaze: k };
}
// ---- v0.5.320 前半 A1/A3/A2/A4: 身体移動の救済と計測 ----
function simSolidFor(dim) { return (x, y, z) => { try { const b = dim.getBlock({ x, y, z }); return !!b && !b.isLiquid && solidOfTypeId(b.typeId); } catch { return true; } }; }
// 穴からの階段掘り: 自然のブロックだけ (人工物・コンテナ・構造物・溶岩隣接・ツルハシ不足は canBreakForPath が拒否)。
// 追従中でも、身体が穴に閉じ込められた時に限り掘る (旧移動の「追従中は主人の周りを掘らない」は通常経路の方針として維持)。
function simPitDig(bot, r, c) {
  let b = null; try { b = bot.dimension.getBlock(c); } catch {}
  if (!b || b.isLiquid || !solidOfTypeId(b.typeId)) return "clear";
  if (!canBreakForPath(bot, c, b)) return "forbidden";
  const key = `pit:${c.x},${c.y},${c.z}`;
  if (!r.clearDig || r.clearDig.key !== key) r.clearDig = { key, left: PATH_DIG_TICKS(b.typeId) };
  if (--r.clearDig.left > 0) return "digging";
  r.clearDig = null;
  if (breakForPath(bot, r, c, { via: "pit_escape" })) return "dug"; return r.lastDigHold?.why === "body_breaking" ? "digging" : "forbidden"; // B1: 身体が壊している最中は待つ
}
function simGiveUpSay(bot, r) {
  const key = `${r.body?.goalKey || ""}`; if (r.simGiveUpSaid === key) return; r.simGiveUpSaid = key;
  const owner = getPlayer(dp(bot, "cb_owner", "")); if (!owner) return;
  say(owner, bot, "そこへは歩いて行けません。何度か経路を探しましたが見つからないので、いったん諦めます");
}
system.afterEvents.scriptEventReceive.subscribe(({ id, message }) => {
  if (id !== "lize:simmove_trace") return;
  for (const [botId, r] of bots) console.warn("[LIZE SIMMOVE TRACE] " + JSON.stringify({ nonce: message, botId, tick: system.currentTick, move: r.simMove ?? null, stats: r.simMoveStats ?? null, trace: r.simTrace ?? [] }));
});
// A5 S316-001 (v0.5.320): 見えている対象を捉えたまま「所持が増えず・位置もほぼ変わらない」状態が 90 秒続いたら、
// その対象を workBan (複数キー保持) へ 10 分入れて手放す。既存の 45 秒見切りは「掘り進めている間は見切らない」例外があり、
// 実測 (ex_dia39_xl / v0.5.316) では坑道の打刻が続いたまま deepslate_diamond_ore に約 13,000 tick 固着した。
// ここは例外を持たない上限。MINE-RELOCATE-01 (無収量の掘り直し) とは別経路で、ロック解消 → 別対象 → それでも無収量なら掘り直し、の順になる。
const TARGET_LOCK_MS = 90000, TARGET_LOCK_RADIUS = 4, TARGET_LOCK_BAN_MS = 600000;
function targetLockCheck(bot, r, have) {
  if (!r.mTargetLoc) {
    r.mLock = null;
    // A5 追補 (v0.5.322): 位置を持たない対象は保持しない (leg を跨いだ残骸。320 実測: mTargetLoc=null・mTargetType=iron_ore のまま静止)
    if (r.mTargetType || r.mTargetKey || r.mTargetEntity) { const k = String(r.mTargetType || "?"); if (r.mStaleNoted !== k) { r.mStaleNoted = k; try { noteFail(bot, "work:target_stale_cleared", new Error(`${k} key=${r.mTargetKey || ""}`)); } catch {} } r.mTargetType = null; r.mTargetKey = ""; if (!(r.mTargetEntity && r.mTargetKind === "entity")) r.mTargetEntity = null; }
    return false;
  }
  const key = r.mTargetKey || `${r.mTargetLoc.x},${r.mTargetLoc.y},${r.mTargetLoc.z}`;
  const now = Date.now(), pos = bot.location, L = r.mLock;
  if (!L || L.key !== key || L.have !== have) { r.mLock = { key, have, since: now, pos: { x: pos.x, y: pos.y, z: pos.z } }; return false; }
  if (Math.hypot(pos.x - L.pos.x, pos.y - L.pos.y, pos.z - L.pos.z) > TARGET_LOCK_RADIUS) { r.mLock = { key, have, since: now, pos: { x: pos.x, y: pos.y, z: pos.z } }; return false; }
  if (now - L.since < TARGET_LOCK_MS) return false;
  try { if (!r.workBan) r.workBan = createWorkBanState(); recordWorkBan(r.workBan, r.mTargetLoc, r.mTargetType, now, TARGET_LOCK_BAN_MS); } catch {}
  try { noteFail(bot, "work:target_lock_ban", new Error(`${r.mTargetType || "?"}@${key} ${Math.round((now - L.since) / 1000)}s have=${have}`)); } catch {}
  const bl = r.mTargetLoc; r.mTargetLoc = null; r.mTargetSince = now; r.mLock = null; r.mLockBans = (r.mLockBans || 0) + 1;
  try { const wl = r.work && (r.work.loc || r.work); if (wl && bl && Math.floor(wl.x) === Math.floor(bl.x) && Math.floor(wl.y) === Math.floor(bl.y) && Math.floor(wl.z) === Math.floor(bl.z)) r.work = null; } catch {}
  return true;
}
// A6 §1 (v0.5.320): 再計画で leg の進捗が失われる件。leg の残り個数はもともと「目標−現在の所持」で組み直しているので、
// 進捗が消えるのは所持品そのものが減った時に限られる。ツルハシ破損で差し込む道具計画が、集めた途中の素材 (例: 鉄の原石を
// 製錬して鉄ツルハシ) を材料として数えないよう、差し込み計画にはその leg の所持分を除いた持ち物を渡す。
// あわせて、中断時点の所持 (peak) を leg に記録し、再開時に減っていたら longtask:leg_progress_lost を残す (原因の切り分け用)。
function legReservedInv(bot, lt) {
  const inv = { ...countInv(bot) };
  try { const leg = lt.legs[lt.legIdx]; if (leg && (leg.type === "gather" || leg.type === "hunt") && typeof leg.item === "string" && !leg.item.startsWith("group:") && inv[leg.item]) inv[leg.item] = Math.max(0, inv[leg.item] - Math.min(inv[leg.item], leg.need || 1)); } catch {}
  return inv;
}
function noteLegPeak(bot, lt) { const leg = lt.legs[lt.legIdx]; if (!leg || !(leg.type === "gather" || leg.type === "hunt")) return; leg.peakHeld = Math.max(leg.peakHeld || 0, countOfGroup(countInv(bot), leg.item)); leg.interrupts = (leg.interrupts || 0) + 1; }
function checkLegPeak(bot, leg) {
  if (!leg || leg.peakHeld == null) return;
  const held = countOfGroup(countInv(bot), leg.item);
  if (held < leg.peakHeld) { try { noteFail(bot, "longtask:leg_progress_lost", new Error(`${leg.item} held=${held} peak=${leg.peakHeld} used=${leg.knownUsed || 0} unknown=${Math.max(0, leg.peakHeld-held-(leg.knownUsed || 0))} interrupts=${leg.interrupts || 0}`)); } catch {} }
  leg.peakHeld = null; leg.knownUsed = 0;
}
// A6 §2 (v0.5.320): 環境脱出のループ (実測 313 ironset: 原木 leg で liquid:stand_escape 43回・biome_escape 41回、18,640 tick)。
// 脱出は短い割り込みのはずなので、10 分の累計に上限を置く。biome_escape は 10 分で 4 回目を始めず、10 分間は通常探索に任せる。
// liquid:stand_escape は対象を複数保持の ban (10 分) に入れて同じ場所へ戻らないようにし、10 分で 6 回を超えたら記録して知らせる。
function biomeEscapeCapped(bot, r, now) {
  const a = (r.biomeEscStarts || []).filter((t) => now - t < 600000);
  if (a.length >= 3) { r.biomeEscStarts = a; r.biomeEscapeOffUntil = now + 600000; try { noteFail(bot, "mission:biome_escape_cap", new Error(`${a.length} in 10min`)); } catch {} if (typeof armCapStall === "function") armCapStall(bot, r, "biome", now); return true; }
  a.push(now); r.biomeEscStarts = a; return false;
}
function noteLiquidEscape(bot, r, pos, now) {
  const a = (r.liquidEscLog || []).filter((e) => now - e.at < 600000); a.push({ at: now, x: Math.floor(pos.x), z: Math.floor(pos.z) }); r.liquidEscLog = a;
  if (a.length > 6 && !(r.liquidCapNoted > now - 600000)) { r.liquidCapNoted = now; try { noteFail(bot, "liquid:escape_cap", new Error(`${a.length} in 10min`)); } catch {} if (typeof armCapStall === "function" && (r.zoneMoves || 0) >= 2) armCapStall(bot, r, "liquid", now); } // v0.5.327 §2: 区域ごとの移動を2回試してもまだなら、理由を言って終える
}
// A9 S315-001 (v0.5.320): チャットで拠点登録すると act=patrol_home で作業モードになり、優先度 500 以上の移動意見が続く間は
// INITIATIVE/CARE が評価されなかった (「ついてきて」で追随に戻るまで拠点のかまど世話が届かない)。
// 拠点の近く (16 ブロック以内) で、見えている危険が無く、移動意見が戦闘・逃走・生命維持でなければ、世話の評価を通す。
function homeCareOverride(bot, r, ctx, move) {
  try {
    if (!move || LIFE_CRITICAL_ACTS.has(move.act) || ["guard", "zap", "flee", "eat", "rescue"].includes(move.act)) return false;
    if ((ctx?.danger?.visualCount || 0) > 0) return false;
    const h = homeOf(bot); return !!h && h.dim === bot.dimension.id && dist(bot.location, { x: h.x, y: h.y, z: h.z }) <= 16;
  } catch { return false; }
}
// A10 (v0.5.320, 項目20/61/45): 会話経路 (chat_rei) で受けた帰還の指示。注文解析の return_home と同じ規則で、
// 作業中なら断り、拠点が無ければ理由を言い、受けられるならラッチで帰還を保持する。
function chatReturnHome(p, bot, r) {
  if ((r.mission && (r.mission.status === "active" || r.mission.status === "suspended")) || r.longtask || r.buildPlan) { say(p, bot, "今の指示の途中なので、まだ帰れません。先に帰るなら「やめて」と言ってから、もう一度どうぞ", true); try { noteFail(bot, "return:refused_busy", new Error("chat")); } catch {} return; }
  const ep = homeEntryPoint(bot, homeOf(bot));
  if (!ep) { say(p, bot, "帰る場所が、まだ登録されていません。拠点を登録してから頼んでください", true); return; }
  applyChatAct(p, bot, r, "return_home");
  try { r.returnLatch = { ep: { x: ep.x, y: ep.y, z: ep.z }, dim: bot.dimension.id, at: Date.now() }; } catch {}
  say(p, bot, "分かりました。拠点へ戻ります", true);
}
// ---- v0.5.320 後半 B1: 動作の身体化 (掘る・坑道を進む・殴る) ----
// 身体 API で代替できない時は黙ってモデル側で続けない: 理由ごとに r.bodyFallback へ数え、記録 body:fallback_<種類> を残す (60 秒に1回)。
function noteBodyFallback(bot, r, kind, reason) {
  const f = r.bodyFallback ??= {}; const k = `${kind}:${reason || "?"}`; f[k] = (f[k] || 0) + 1;
  const now = Date.now(); r.bodyFallbackNoted ??= {};
  if (!(r.bodyFallbackNoted[k] > now - 60000)) { r.bodyFallbackNoted[k] = now; try { noteFail(bot, `body:fallback_${kind}`, new Error(String(reason))); } catch {} }
}
function bestToolSlot(bot, blockTypeId) {
  const kind = toolKindForBlock(blockTypeId); if (!kind) return null;
  const c = invOf(bot); let best = null;
  for (let i = 0; c && i < c.size; i++) { let it = null; try { it = c.getItem(i); } catch {} if (!it || !String(it.typeId).endsWith("_" + kind)) continue; const t = TOOL_TIER[String(it.typeId).replace(/^minecraft:/, "").split("_")[0]] ?? 0; if (!best || t > best.t) best = { i, t }; }
  return best ? best.i : null;
}
function bodyBreakCommon(bot, r, loc, typeId, owner) {
  if (!bodies.available) { noteBodyFallback(bot, r, "break", "api_unavailable"); return "legacy"; }
  const res = bodies.breakAt(bot, r, loc, { now: system.currentTick, container: invOf(bot), toolSlot: bestToolSlot(bot, typeId), branchFace: r.work?.branchFace?.leg === r.mineLeg && r.work?.loc === loc ? r.work.branchFace : null, origType: typeId, reach: WORK_REACH + 0.5, typeIdAt: (l) => bot.dimension.getBlock(l)?.typeId ?? null });
  if (res.status === "pending") return "pending";
  if (res.status === "done") {
    if (res.toolBroke) { try { noteFail(bot, "tool:broken", new Error(`via=body ${typeId}`)); } catch {} try { if (owner && (!r.toolBrokeSayAt || Date.now() - r.toolBrokeSayAt > 30000)) { r.toolBrokeSayAt = Date.now(); say(owner, bot, "ツルハシが壊れました", true); } } catch {} }
    return "done";
  }
  noteBodyFallback(bot, r, "break", res.reason);
  return "legacy";
}
function bodyBreakWork(bot, owner, r, w) { return bodyBreakCommon(bot, r, w.loc, w.typeId, owner); }
function bodyBreakAt(bot, r, c, typeId) { return bodyBreakCommon(bot, r, c, typeId, null); }
function bodyAttack(bot, r, e) {
  if (!bodies.available) { noteBodyFallback(bot, r, "attack", "api_unavailable"); return "legacy"; }
  let slot = null; try { const c = invOf(bot); let best = -1; for (let i = 0; c && i < c.size; i++) { const it = c.getItem(i); if (!it) continue; const m = /_(sword|axe)$/.exec(it.typeId); if (!m) continue; const t = (TOOL_TIER[String(it.typeId).replace(/^minecraft:/, "").split("_")[0]] ?? 0) * 2 + (m[1] === "sword" ? 1 : 0); if (t > best) { best = t; slot = i; } } } catch {}
  const res = bodies.attackAt(bot, r, e, { container: invOf(bot), weaponSlot: slot });
  if (res.status === "done") return "done";
  noteBodyFallback(bot, r, "attack", res.reason); return "legacy";
}
// 掘削の前進・坑道の帰り道は身体が歩く。歩けない時だけ旧方式 (モデル teleport) に倒し、理由を記録する。
function excavationMoveTo(bot, r, dest, reason) { if (typeof rejectedClimbEdge === "function" && rejectedClimbEdge(bot, r, dest) && beginClimbDetour(bot, r, { dest, reason, origin: { ...bot.location } })) return true;
  if (bodies.available && r.body) { if (reason === "dig_up" && r.digUp?.why === "exit_hold") { const edge = liquidEscapeKey(bot.location) + ">" + liquidEscapeKey(dest); if (r.digUp.walkEdge !== edge) { r.digUp.walkEdge = edge; r.climbLimit = null; } } r.excWalk = { dest: { x: dest.x, y: dest.y, z: dest.z }, reason, at: system.currentTick, origin: { ...bot.location } }; return true; }
  noteBodyFallback(bot, r, "excavation_move", bodies.available ? "no_body" : "api_unavailable"); if (typeof isRecoveryAscent === "function" && isRecoveryAscent(reason, bot.location, dest)) { beginClimbDetour(bot, r, {dest, reason, origin:{ ...bot.location }}); return true; }
  try { bot.teleport(dest); noteTunnelTp(r, reason); try { bodies.followExcavation(bot, r, reason); } catch {} } catch {}
  return false;
}
function tickExcWalk(bot, r) {
  const w = r.excWalk; if (!w) return false;
  try { bodies.superviseBreak(bot, r, { now: system.currentTick, container: invOf(bot), typeIdAt: (l) => bot.dimension.getBlock(l)?.typeId ?? null, wanted: (l) => (typeof bodyBreakWanted === "function") && bodyBreakWanted(r, l) }); } catch {} // v0.5.322: 歩行中も破壊の後始末を判定
  const res = bodies.walkTo(bot, r, w.dest, { now: system.currentTick });
  try { bodies.drainLoot(bot, r, invOf(bot)); } catch {}
  if (res.status === "walking") return true;
  r.excWalk = null;
  if (res.status === "arrived") { if (typeof finishRecoveryWalk === "function") finishRecoveryWalk(bot, r, w); const s = r.bodyExcWalk ??= { total: 0, byReason: {} }; s.total++; s.byReason[w.reason] = (s.byReason[w.reason] || 0) + 1; return true; }
  if (res.reason === "climb_budget" && typeof redirectClimb === "function" && redirectClimb(bot, r, w)) return true; if (typeof isRecoveryAscent === "function" && isRecoveryAscent(w.reason, w.origin || bot.location, w.dest)) return beginClimbDetour(bot, r, w); noteBodyFallback(bot, r, "excavation_move", res.reason);
  try { bot.teleport(w.dest); noteTunnelTp(r, w.reason); try { bodies.followExcavation(bot, r, w.reason); } catch {} } catch {}
  return true;
}
function excavationByBody(r) { return bodies.available && !(r.excBodyOffUntil > system.currentTick); }
// A5 追補 (v0.5.322): 見切りを「対象の位置」ではなく「進捗」で測る。採取・狩猟の工程で、所持が増えず位置も半径 4 から
// 出ない状態が 120 秒続いたら、対象があってもなくても手放し (位置があれば workBan に 10 分)、潜行中の leg なら掘り直しへ回す。
// 歩行中 (身体が坑道を進んでいる) と身体が壊している最中は数えない (進んでいるため)。
const STALL_NO_PROGRESS_MS = 120000, STALL_RADIUS = 4;
function stallNoProgressCheck(bot, r, have, step) {
  if (!step || !(step.type === "gather_block" || step.type === "hunt_entity" || step.type === "side_collect")) { r.mStall = null; return false; }
  const now = Date.now(), pos = bot.location, S = r.mStall;
  if (r.excWalk || r.bodyBreak) { if (S) S.since = now; return false; }
  if (!S || S.have !== have || S.step !== step || Math.hypot(pos.x - S.pos.x, pos.y - S.pos.y, pos.z - S.pos.z) > STALL_RADIUS) { r.mStall = { have, step, since: now, pos: { x: pos.x, y: pos.y, z: pos.z } }; return false; }
  if (now - S.since < STALL_NO_PROGRESS_MS) return false;
  const tgt = r.mTargetLoc ? `${r.mTargetType || "?"}@${r.mTargetLoc.x},${r.mTargetLoc.y},${r.mTargetLoc.z}` : `${r.mTargetType || "none"}@noloc`;
  try { if (r.mTargetLoc) { if (!r.workBan) r.workBan = createWorkBanState(); recordWorkBan(r.workBan, r.mTargetLoc, r.mTargetType, now, TARGET_LOCK_BAN_MS); } } catch {}
  r.mTargetLoc = null; r.mTargetType = null; r.mTargetKey = ""; r.mTargetEntity = null; r.mLock = null; r.work = null; r.mTargetSince = now;
  let relocated = false; try { if (r.mineLeg && typeof retryMineLeg === "function") relocated = retryMineLeg(bot, r, r.mineLeg, "stall_no_progress"); } catch {}
  try { noteFail(bot, "work:stall_no_progress", new Error(`${step.target || "?"} have=${have} ${Math.round((now - S.since) / 1000)}s target=${tgt} relocated=${relocated}`)); } catch {}
  r.mStall = { have, step, since: now, pos: { x: pos.x, y: pos.y, z: pos.z } }; r.mStallTrips = (r.mStallTrips || 0) + 1;
  return true;
}
// Diagnostic-only recorder for input that fell through the existing chat routing.
import { createIntentDiagnostics, probeIntents } from "./intent_vector.js";
import { answerConversationHelp } from "./conversation_help.js";
import { chooseIntentReply, prepareIntentReply } from "./intent_reply.js";
import { INTENT_MODEL } from "./intent_vector_model.js";

const highResolutionClock = typeof globalThis.performance?.now === "function";
const intentClock = highResolutionClock ? () => globalThis.performance.now() : Date.now;
const intentDiagnostics = createIntentDiagnostics(INTENT_MODEL, {
  clock: intentClock,
  clockSource: highResolutionClock ? "performance.now" : "Date.now",
  log: (entry) => console.warn(entry),
});

system.afterEvents.scriptEventReceive.subscribe(({ id, message, sourceType }) => {
  if (id === "lize:intent_probe" && sourceType === "Server") intentDiagnostics.configure(message.trim());
});

function replyToUnclassifiedInput(player, raw, ctx, state) {
  try {
    const started = intentClock();
    const safeToTalk = !(ctx.danger?.safetyCount > 0);
    const help = safeToTalk ? answerConversationHelp(raw, ctx, state) : null;
    const cue = safeToTalk && !help ? prepareIntentReply(raw) : null;
    const prediction = cue ? probeIntents(raw, INTENT_MODEL, intentClock) : null;
    const reply = help || chooseIntentReply(cue, prediction, ctx.flags?.bond ?? 0, raw);
    intentDiagnostics.observe(player, raw, null, null, prediction, reply, Math.max(0, intentClock() - started));
    return reply;
  } catch {
    return null;
  }
}

import { makeLocalAdvice } from "./local_advisor.js";
import { buildLocalActionProposal, reviewLocalActionProposal } from "./local_action_proposal.js";

let localAdvisorTiming = false;
let localAdvisorSerial = 0;
system.afterEvents.scriptEventReceive.subscribe(({ id, message, sourceType }) => {
  if (id !== "lize:advisor_timing" || sourceType !== "Server") return;
  if (message.trim() === "on") localAdvisorTiming = true;
  if (message.trim() === "off") localAdvisorTiming = false;
});

const localAdvisorActionLabels = {
  inspect_surroundings: "周囲を確認", inspect_route: "経路を確認",
  inspect_inventory: "持ち物を確認", inspect_workstation: "装置や作業場所を確認",
};

function handleLocalAdvisor(player, bot, state, raw, now) {
  if (r_cancelAdvisor(player, bot, state, raw)) return true;
  const exec = /^(?:提案実行|行動案実行)(?:[：:\s]+(\S+))?$/u.exec(raw.trim());
  if (exec) { startAdvisorRun(player, bot, state, exec[1] || state.localAdviceProposal?.id || "", now); return true; }
  const match = /^(相談|提案|提案確認)[：:\s]+([\s\S]+)$/u.exec(raw.trim());
  if (!match) return false;
  const [, mode, question] = match; if (mode === "提案" && advisorBusy(state)) { say(player, bot, "今は指示の途中で手が離せません。終わってから、もう一度「提案: …」と言ってください。急ぐなら先に「やめて」をどうぞ。", true); try { noteFail(bot, "advisor:propose_busy", new Error("owner_task")); } catch {} return true; } // v0.5.325 §1: 主人のタスク中の提案は無言で流さない
  try {
    const binding = { ownerId: player.id, botId: bot.id, dimensionId: bot.dimension.id };
    if (player.dimension.id !== binding.dimensionId) {
      say(player, bot, "今いる場所が別の次元です。同じ次元で周囲を確認してから相談してください。", true);
      return true;
    }
    if (mode === "提案確認") {
      const proposal = reviewLocalActionProposal(state.localAdviceProposal, { ...binding, id: question.trim(), now });
      const actions = proposal?.actions.map(({ kind }) => localAdvisorActionLabels[kind]).join("、");
      say(player, bot, actions ? `提案 ${proposal.id} は確認待ちです。${actions}。実行するなら「提案実行: ${proposal.id}」と言ってください。` :
        "その番号の有効な提案はありません。必要ならもう一度、提案を頼んでください。", true);
      return true;
    }
    state.localAdviceProposal = null;
    const started = intentClock();
    const snapshot = buildContext(bot, player).ctx;
    const observed = intentClock();
    const prior = state.localAdviceMemory;
    const priorTopics = prior && prior.dimensionId === binding.dimensionId &&
      now >= prior.at && now - prior.at < 120_000 ? prior.topics : [];
    const advice = makeLocalAdvice(question, snapshot, state, priorTopics);
    const completed = intentClock();
    state.localAdviceMemory = advice.topics.length ? { topics: advice.topics, at: now, dimensionId: binding.dimensionId } : null;
    let text = advice.text;
    if (mode === "提案" && advice.actionKinds.length) {
      const id = `${now.toString(36)}-${(++localAdvisorSerial).toString(36)}`;
      const proposal = buildLocalActionProposal({ ...binding, id, now, actionKinds: advice.actionKinds });
      state.localAdviceProposal = proposal;
      text += ` 行動案 ${id}（確認待ち: ${proposal.actions.map(({ kind }) => localAdvisorActionLabels[kind]).join("、")}）を用意しました。実行するなら「提案実行」と言ってください（1分以内）。`;
    }
    say(player, bot, text, true);
    if (localAdvisorTiming) {
      const ms = (a, b) => Math.max(0, a - b).toFixed(2);
      player.sendMessage(`[LIZE ローカル相談] 観測 ${ms(observed, started)} ms / 相談処理 ${ms(completed, observed)} ms / 合計 ${ms(completed, started)} ms`);
    }
  } catch {
    say(player, bot, "いまの状況を読み取れませんでした。場所や困っていることを言い直してもらえますか？", true);
  }
  return true;
}

// ---- v0.5.323: 行動案の実行 (所有者の明示確認・最新の観測での安全判断・既存タスクとの調停・身体の地表移動) ----
import { ADVISOR_RUN, patrolPoints, summarizeSurroundings, diagnoseFurnace, diagnoseHopper, inventorySummary, advisorSafety, compassOf } from "./advisor_action.js";
const ADVISOR_MOB_JP = { "minecraft:zombie": "ゾンビ", "minecraft:skeleton": "スケルトン", "minecraft:creeper": "クリーパー", "minecraft:spider": "クモ", "minecraft:enderman": "エンダーマン", "minecraft:witch": "ウィッチ", "minecraft:husk": "ハスク", "minecraft:drowned": "ドラウンド", "minecraft:stray": "ストレイ", "minecraft:phantom": "ファントム", "minecraft:slime": "スライム", "minecraft:pillager": "ピリジャー" };
function advisorBusy(r) { return (r.mission && !r.mission.order?.initiative && !(r.mission.order?.legsOnly && r.longtask?.initiative) && (r.mission.status === "active" || r.mission.status === "suspended")) || (r.longtask && !r.longtask.initiative) || r.buildPlan || (r.sustain && r.sustain.phase !== "suspended") || r.pendingConditionOrder; }
function r_cancelAdvisor(player, bot, state, raw) {
  if (!state.advisorRun || !/^(やめて|ストップ|止まって|中止|もういい)/u.test(String(raw).trim())) return false;
  state.advisorRun = null; say(player, bot, "確認をやめました。", true); try { noteFail(bot, "advisor:run_cancelled", new Error("owner")); } catch {} return true;
}
function startAdvisorRun(player, bot, state, id, now) {
  const proposal = reviewLocalActionProposal(state.localAdviceProposal, { ownerId: player.id, botId: bot.id, dimensionId: bot.dimension.id, id, now });
  if (!proposal) { say(player, bot, "実行できる行動案がありません（1分の期限切れか、番号が違います）。もう一度「提案: …」で頼んでください。", true); return; }
  if (player.dimension.id !== bot.dimension.id) { say(player, bot, "別の次元にいるので、今は確認に行けません。", true); return; }
  if (!advisorBusy(state) && typeof yieldInitiativeForAdvisor === "function") yieldInitiativeForAdvisor(player, bot, state); /* v0.5.325 §1: 自発作業は主人の指示ではない。提案実行を優先して後回しにする */ if (advisorBusy(state)) { say(player, bot, "今の指示の途中なので、確認には行けません。先に「やめて」と言ってから、もう一度どうぞ。", true); return; }
  const ctx = buildContext(bot, player).ctx; const unsafe = advisorSafety(ctx);
  if (unsafe) { say(player, bot, `${unsafe}、今は確認に行きません。落ち着いてから、もう一度「提案実行」と言ってください。`, true); try { noteFail(bot, "advisor:run_refused_unsafe", new Error(unsafe)); } catch {} return; }
  state.localAdviceProposal = { ...state.localAdviceProposal, status: "executing" };
  state.advisorRun = { id: proposal.id, ownerId: player.id, kinds: proposal.actions.map((a) => a.kind), i: 0, step: null, startedAt: now, reports: [] };
  try { noteFail(bot, "advisor:run_start", new Error(`${proposal.id} ${state.advisorRun.kinds.join(",")}`)); } catch {}
  say(player, bot, `分かりました。${state.advisorRun.kinds.map((k) => localAdvisorActionLabels[k]).join("、")}をします。止めるときは「やめて」です。`, true);
}
function advisorFinish(bot, owner, r, text) {
  const run = r.advisorRun; r.advisorRun = null; if (r.localAdviceProposal?.id === run?.id) r.localAdviceProposal = null; if (r.initYieldedAct) { try { const c = { ...(r.initCool || {}) }; delete c[r.initYieldedAct]; r.initCool = c; r.initLastAt = 0; } catch {} r.initYieldedAct = null; } // v0.5.325 §1: 後回しにした自発作業は冷却を外し、暇になれば判断し直して再開する
  if (text) say(owner, bot, text, true);
  try { noteFail(bot, "advisor:run_done", new Error(`${run?.id} ${run?.kinds?.join(",")}`)); } catch {}
  return true;
}
// 移動ループから毎 tick。行動中は true を返して脳の移動意見より優先する (consumed)。
function tickAdvisorAction(bot, owner, r, ctx, scan) {
  const run = r.advisorRun; if (!run) return false;
  const now = Date.now();
  if (owner.id !== run.ownerId) return false;
  if (advisorBusy(r)) { r.advisorRun = null; return false; } // 新しい指示が入った: 行動案はそこで終わり (指示が優先)
  const unsafe = advisorSafety(ctx);
  if (unsafe) return advisorFinish(bot, owner, r, `${unsafe}、確認を中断しました。${run.reports.join(" ")}`);
  if (now - run.startedAt > ADVISOR_RUN.MAX_MS) return advisorFinish(bot, owner, r, `時間がかかりすぎたので、確認はここまでです。${run.reports.join(" ")}`);
  const kind = run.kinds[run.i];
  if (!kind) return advisorFinish(bot, owner, r, run.reports.join(" ") || "確認しました。");
  const next = (report) => { if (report) run.reports.push(report); run.i++; run.step = null; return true; };
  const at = (p) => Math.hypot(bot.location.x - p.x, bot.location.z - p.z) <= ADVISOR_RUN.ARRIVE;
  if (kind === "inspect_surroundings") {
    const st = run.step ??= { pts: patrolPoints({ x: owner.location.x, y: owner.location.y, z: owner.location.z }), k: 0, since: now, obs: { hostiles: {}, lava: false, lavaSides: new Set(), points: 0, planned: 4 } };
    const pt = st.pts[st.k];
    if (!pt) return next(summarizeSurroundings(st.obs, (id) => ADVISOR_MOB_JP[id] || null));
    try { const e = scan?.nearestVisibleHostile; if (e) { const h = st.obs.hostiles[e.typeId] ??= { sides: new Set() }; h.sides.add(pt.name); } } catch {}
    if (ctx?.danger?.lavaNear) { st.obs.lava = true; st.obs.lavaSides.add(pt.name); } if (typeof advisorLavaScan === "function" && st.scanK !== st.k) { st.scanK = st.k; advisorLavaScan(bot, owner, st); } if (st.obs.lavaSides.has(pt.name) && !at(pt)) { (st.obs.lavaSkipped ??= new Set()).add(pt.name); st.k++; st.since = now; return true; } /* v0.5.325: 見えた溶岩を方角つきで記録し、溶岩の側の巡回点へは行かない */
    if (at(pt) || now - st.since > ADVISOR_RUN.POINT_MS) { if (at(pt)) st.obs.points++; st.k++; st.since = now; }
    r.target = { x: pt.x, y: pt.y, z: pt.z }; r.moveAct = "follow";
    return true;
  }
  if (kind === "inspect_route") {
    const st = run.step ??= { since: now, mode: r.tunnelPath?.length ? "tunnel" : "home" };
    if (st.mode === "tunnel") {
      if (!r.tunnelPath?.length) return next("坑道の出口まで戻りました。ここから地上へ出られます。");
      r.tunnelExiting = true; return false; // 帰り道は既存の坑道の帰還 (身体が歩く) に任せる
    }
    const h = homeOf(bot); const ep = h && h.dim === bot.dimension.id ? homeEntryPoint(bot, h) : null;
    if (!ep) return next("帰る場所が登録されていないので、帰り道は案内できません。「ここを拠点にして」で登録できます。");
    const dHome = Math.hypot(bot.location.x - ep.x, bot.location.z - ep.z);
    if (dHome <= 3) return next("拠点に着きました。ここが帰り道の終点です。");
    const dOwner = Math.hypot(bot.location.x - owner.location.x, bot.location.z - owner.location.z);
    if (dOwner > ADVISOR_RUN.LEAD_WAIT) { r.target = { x: bot.location.x, y: bot.location.y, z: bot.location.z }; if (!st.waitSaid) { st.waitSaid = true; say(owner, bot, "ついてきてください。ここで待っています。", true); } return true; } // 主人を置いていかない
    st.waitSaid = false; r.target = { x: ep.x, y: ep.y, z: ep.z }; r.moveAct = "follow";
    if (now - run.startedAt > ADVISOR_RUN.MAX_MS - 2000) return next(`拠点まであと${Math.round(dHome)}ブロックです。方角はこのまま、私の進んだ方です。`);
    return true;
  }
  if (kind === "inspect_inventory") {
    const ofCont = (c, ent) => { if (!c) return null; const worn = []; for (let i = 0; i < c.size; i++) { const it = c.getItem(i); if (!it) continue; try { const d = it.getComponent("minecraft:durability"); const max = d?.maxDurability; if (max) { const pct = Math.round(100 * (1 - (d.damage || 0) / max)); if (pct <= 20) worn.push({ name: nameOfItem(it.typeId), pct }); } } catch {} } return { free: c.emptySlotsCount ?? 0, worn, home: !!homeOf(ent) }; };
    return next(inventorySummary(ofCont(invOf(bot), bot), ofCont(invOf(owner), bot)));
  }
  if (kind === "inspect_workstation") {
    const st = run.step ??= (() => {
      const dim = bot.dimension, o = owner.location; let best = null;
      for (let x = -ADVISOR_RUN.SEARCH_R; x <= ADVISOR_RUN.SEARCH_R; x++) for (let y = -2; y <= 3; y++) for (let z = -ADVISOR_RUN.SEARCH_R; z <= ADVISOR_RUN.SEARCH_R; z++) {
        let b = null; try { b = dim.getBlock({ x: Math.floor(o.x) + x, y: Math.floor(o.y) + y, z: Math.floor(o.z) + z }); } catch {}
        if (!b || !/(^|:)(furnace|blast_furnace|smoker|lit_furnace|lit_blast_furnace|lit_smoker|hopper)$/.test(b.typeId)) continue;
        const d = Math.hypot(x, y, z); if (!best || d < best.d) best = { d, loc: { ...b.location }, typeId: b.typeId };
      }
      return { dev: best, since: now };
    })();
    if (!st.dev) return next("あなたの近く（6ブロック以内）に、かまど・溶鉱炉・燻製器・ホッパーは見つかりませんでした。");
    const stand = { x: st.dev.loc.x + 0.5, y: st.dev.loc.y, z: st.dev.loc.z + 0.5 };
    if (Math.hypot(bot.location.x - stand.x, bot.location.y - stand.y, bot.location.z - stand.z) > 3.5 && now - st.since < ADVISOR_RUN.POINT_MS) { r.target = stand; r.moveAct = "follow"; return true; }
    let slots = []; try { const c = bot.dimension.getBlock(st.dev.loc)?.getComponent("minecraft:inventory")?.container; if (c) for (let i = 0; i < c.size; i++) { const it = c.getItem(i); slots.push(it ? { typeId: it.typeId, amount: it.amount, maxAmount: it.maxAmount, name: nameOfItem(it.typeId) } : null); } } catch {}
    return next(/hopper$/.test(st.dev.typeId) ? diagnoseHopper(slots) : diagnoseFurnace(st.dev.typeId, slots));
  }
  return next(null);
}
// v0.5.324 §1: 作業がまだこのセルの破壊を待っているか (置き去り判定の正)。
//   掘削作業 (r.work) が同じセル、または経路の掘削が直近 (2秒以内) に同じセルで「身体が壊している」で待った。
function bodyBreakWanted(r, l) {
  if (!r || !l) return false;
  const same = (a) => !!a && a.x === l.x && a.y === l.y && a.z === l.z;
  if (r.work && same(r.work.loc)) return true;
  const h = r.lastDigHold; if (h && h.why === "body_breaking" && same(h.loc) && Date.now() - (h.at || 0) <= 2000) return true;
  return false;
}
// v0.5.325 §1: 提案実行が来たら自発作業 (INITIATIVE) を後回しにする。主人の指示・長期タスクは対象外 (従来どおり断る)。
//   自発作業は「暇なとき」の活動なので畳んでよい。何をしていたかは r.initYieldedAct に残し、実行が終わったら冷却を外して再開できるようにする。
function yieldInitiativeForAdvisor(player, bot, r) {
  const mi = !!(r.mission && (r.mission.order?.initiative || (r.mission.order?.legsOnly && r.longtask?.initiative)) && (r.mission.status === "active" || r.mission.status === "suspended")); // v0.5.326 §3: 自発の長期タスクの工程ミッション (legsOnly) も自発作業
  const li = !!(r.longtask && r.longtask.initiative);
  if (!mi && !li) return false;
  try { if (li && typeof abortLongTask === "function") abortLongTask(bot, null, r); } catch {}
  try { if (r.mission && (r.mission.order?.initiative || r.mission.order?.legsOnly)) cancelMission(bot, player, r, true); } catch {}
  r.initYieldedAct = r.initLastAct || null;
  try { noteFail(bot, "advisor:initiative_yield", new Error(String(r.initYieldedAct || "?"))); } catch {}
  return true;
}
// v0.5.325 §2 (A8 S313-001): 製作の見張り。
//   旧形は「長期タスク・ミッションが見えない tick が1回でもあれば、その時点で失敗」だった。製作の途中でタスクが
//   一瞬見えなくなる経路 (工程の切り替え・差し替え) があると、製作の長さによらず早い時点で失敗が出る。
//   新形は、製作の終わり (完了・中断・取り消し) を終了側から明示的に受け取り、それを根拠に判定する。終わりが届かないまま
//   タスクが見えない状態が 60 秒続いた時だけ「途切れた」とする。完了の直後は手元へ入るまで 5 秒待つ。
function noteWhCraftEnd(r, relevant, ok, kind, why) {
  try { if (!r || !r.whAfterCraft || !relevant) return; r.whCraftEnd = { ok: !!ok, kind, why: String(why || "").slice(0, 60), detail: (r.lastCraftLegFail && Date.now() - r.lastCraftLegFail.at < 120000) ? r.lastCraftLegFail.text : "", at: Date.now() }; } catch {} // v0.5.328 §C: 直前の製作 leg の失敗内容を見張りへ渡す
}
function whCraftVerdict(w, end, now) {
  const e = end && end.at >= (w.at || 0) ? end : null;
  if (e && e.ok) { if (now - e.at < 5000) return null; return { why: `done_but_missing:${e.kind}`, say: "作り終えたはずのチェストが手元にありません" }; }
  if (e) return { why: `${e.kind}`, say: e.kind === "cancelled" ? "中止の指示がありました" : `製作が止まりました${e.why ? "：" + e.why.replace(/^長期タスクを中断しました。?/, "") : ""}` };
  const gap = now - (w.activeAt || w.at || now);
  if (gap > 60000) return w.activeAt ? { why: "lost_60s", say: "製作が途切れたまま1分たちました" } : { why: "not_started_60s", say: "製作を始められませんでした" };
  return null;
}
// v0.5.325 §3 (A6 §2 の残り): 脱出の上限に達した後の次の一手。
//   旧形は上限で脱出を止めるだけで、その後は動かずに待機し続けていた (ironset seed 1618033988749894848 で停滞 96.9%)。
//   上限に達した時点の手持ち数を控え、60 秒たっても今の工程の数が増えなければ、理由を言ってタスクを終える。
//   数が増えれば (近くで見つかった) 見張りを解いて続ける。
const CAP_STALL_MS = 60000;
function capStallHave(bot, r) {
  try {
    const lt = r.longtask; const leg = lt && Array.isArray(lt.legs) ? lt.legs[lt.legIdx] : null;
    const item = leg ? leg.item : r.mission?.order?.target; if (!item) return 0;
    return countOfGroup(countInv(bot), item);
  } catch { return 0; }
}
function armCapStall(bot, r, kind, now) {
  try { if (r.capStall || !(r.longtask || (r.mission && r.mission.status === "active"))) return; r.capStall = { kind, at: now, have: capStallHave(bot, r) }; } catch {}
}
function tickCapStall(bot, owner, r) {
  const c = r.capStall; if (!c) return false;
  if (!(r.longtask || r.mission)) { r.capStall = null; return false; }
  const have = capStallHave(bot, r);
  if (have > c.have) { r.capStall = null; try { noteFail(bot, "longtask:cap_recovered", new Error(`${c.kind} have=${have}`)); } catch {} return false; }
  if (Date.now() - c.at < CAP_STALL_MS) return false;
  r.capStall = null;
  const why = c.kind === "liquid" ? "水辺から抜け出せず" : "近くに木が見つからず、遠くへ探しに出るのも上限に達したので";
  try { say(owner, bot, `${why}、これ以上進められません。この作業は中断します`, true); } catch {}
  try { noteFail(bot, "longtask:stuck_after_cap", new Error(`${c.kind} have=${have}`)); } catch {}
  if (r.longtask) abortLongTask(bot, owner, r); else cancelMission(bot, owner, r, true);
  return true;
}
// v0.5.325 §6 (ex_ret320: モデル位置が全サンプルで固定): 身体 (SimulatedPlayer) が作れない・API が例外を出し続ける間、
//   身体の経路は毎回 blocked を返して continue し、旧経路の移動にも落ちないため、モデルはその場から一歩も動かなかった
//   (発話は別経路なので続く)。作れない状態が 3 回続いたら 30 秒は旧経路で動き、その後もう一度身体を試す。
function noteSimHealth(bot, r, status) {
  const why = r.simMove?.reason;
  if (status === "blocked" && (why === "body_unavailable" || why === "api_error" || why === "api_unavailable")) {
    r.simBodyFails = (r.simBodyFails || 0) + 1;
    if (r.simBodyFails >= 3) {
      r.simBodyFails = 0; r.simLegacyUntil = system.currentTick + 600;
      const st = r.simMoveStats ??= { attempts: 0, fullPaths: 0, maxFullPathDistance: 0, errors: 0 }; st.legacyHold = (st.legacyHold || 0) + 1;
      try { noteFail(bot, "simmove:legacy_hold", new Error(String(why))); } catch {}
    }
  } else if (status !== "blocked") r.simBodyFails = 0;
}
function simLegacyHold(bot, r) { return (r.simLegacyUntil || 0) > system.currentTick; }
// v0.5.325: 巡回中に見えた溶岩 (上が開いている溶岩の面) を、主人から見た方角で記録する。半径 8・高さ -3〜+2。
//   見えていない物は使わない: 上が塞がれた (地中の) 溶岩は数えない。
function advisorLavaScan(bot, owner, st) {
  try {
    const dim = bot.dimension, b = bot.location, o = owner.location; const R = 8;
    for (let x = -R; x <= R; x++) for (let z = -R; z <= R; z++) for (let y = -3; y <= 2; y++) {
      const c = { x: Math.floor(b.x) + x, y: Math.floor(b.y) + y, z: Math.floor(b.z) + z };
      let id = null; try { id = dim.getBlock(c)?.typeId; } catch {} if (id !== "minecraft:lava" && id !== "minecraft:flowing_lava") continue;
      let up = null; try { up = dim.getBlock({ x: c.x, y: c.y + 1, z: c.z })?.typeId; } catch {} if (up && up !== "minecraft:air" && !/lava/.test(up)) continue;
      const side = compassOf(o, { x: c.x + 0.5, y: c.y, z: c.z + 0.5 }); st.obs.lava = true; if (side) st.obs.lavaSides.add(side);
    }
  } catch {}
}

import { readDialogRequest, explainDialogTask, activeTask, validDialogDraft, currentPolicyStep, safetyDanger } from "./dialog_task.js";

let dialogDraftSerial = 0;

function handleTaskDialog(player, bot, r, raw, now) {
  if (r.dialogRetreat && gateCancel(understand(raw)?.normalized || raw).fire) {
    r.dialogRetreat = null; r.target = null; say(player, bot, "帰還を中止しました。", true); return true;
  }
  const request = readDialogRequest(raw);
  if (!request) return false;
  const sameDimension = player.dimension.id === bot.dimension.id;
  const dimension = bot.dimension.id;
  const task = activeTask(r);
  const bound = { owner: player.id, dimension, taskKey: task?.key ?? null, now };
  const speak = (text) => say(player, bot, text, true);
  if (request.kind === "followup") {
    const memory = r.localAdviceMemory;
    if (sameDimension && memory?.dimensionId === dimension && now >= memory.at && now - memory.at < 120_000) {
      return handleLocalAdvisor(player, bot, r, `相談: ${request.text}`, now);
    }
    return false;
  }
  if (request.kind === "why" || request.kind === "status") {
    const move = r.dialogMoveBlocked;
    const current = move && move.key === task?.key && move.dimension === dimension && now - move.at < 2_500;
    const old = r.dialogTaskMemory;
    if (task) speak(explainDialogTask(task, move, current));
    else if (old?.dimension === dimension && now >= old.at && now - old.at < 120_000) {
      speak(old.completed ? old.text : `最後に確認した状況です。${old.text} いまの作業結果は確認できていません。`);
    } else speak(explainDialogTask(null));
    return true;
  }
  if (!sameDimension) { speak("別の次元にいるので、同じ次元で頼んでください。"); return true; }
  if (["指示確認", "指示実行", "指示案取消"].includes(request.kind)) {
    const draft = r.dialogDraft;
    if (!validDialogDraft(draft, { ...bound, id: request.id })) {
      speak("その指示案は期限切れか、作業の状況が変わっています。もう一度頼んでください。");
      return true;
    }
    if (request.kind === "指示確認") { speak(draft.description); return true; }
    r.dialogDraft = null;
    if (request.kind === "指示案取消") { speak("その指示案を取り下げました。"); return true; }
    const fresh = buildContext(bot, player).ctx;
    if (advisorSafety(fresh) || fresh.x?.obs?.scan !== "ok" || safetyDanger(fresh)) {
      speak("今は周囲の安全を確認できないので、指示案の実行を見送りました。落ち着いたらまた頼んでください。");
      return true;
    }
    if (draft.correction) {
      const current = activeTask(r);
      if (current?.key !== draft.taskKey || current?.amount !== draft.oldAmount || current?.target !== draft.oldTarget) {
        speak("元の指示が変わったので、訂正案を取り下げました。");
        return true;
      }
      startOrderFromParser(player, bot, r, draft.correction);
      return true;
    }
    if (advisorBusy(r) || r.advisorRun || (draft.order.dialogPolicy.retreat === "home" && !homeEntryPoint(bot, homeOf(bot)))) {
      speak("いまの作業を終えるか、帰れる拠点を確認してから頼んでください。");
      return true;
    }
    yieldInitiativeForAdvisor(player, bot, r);
    startMission(bot, player, r, draft.order);
    return true;
  }
  r.dialogDraft = null;
  if (request.kind === "unsupported_conditions") {
    speak("分けて確認したいです。最初に集める物を言い、そのあとに「危なかったら戻って」や「帰りに松明を置いて」を付けてください。");
    return true;
  }
  const id = `${now.toString(36)}-${(++dialogDraftSerial).toString(36)}`;
  if (request.kind === "correct_amount") {
    const amount = request.amount === "half" ? Math.ceil((task?.amount ?? 0) / 2) : request.amount;
    if (!task || !["gather", "hunt"].includes(task.kind) || !Number.isInteger(task.amount) ||
        !Number.isInteger(amount) || amount < 1 || amount > 2304 || amount === task.amount) {
      speak("数量を変えたい作業と、新しい個数を教えてください。");
      return true;
    }
    const description = `${nameOfItem(task.target)}を${task.amount}個から${amount}個に変える案です。`;
    r.dialogDraft = { ...bound, at: now, id, description, oldAmount: task.amount, oldTarget: task.target,
      correction: { kind: task.kind, correctionOfMission: { type: "amount", amount } } };
  } else if (request.kind === "correct_target") {
    const corrected = task?.kind === "gather" && Number.isInteger(task.amount) && task.amount > 0 ?
      parseOrder(`${request.target}を${task.amount}個集めて`) : null;
    if (corrected?.kind !== "gather" || !(corrected.target?.item || corrected.target?.block) ||
        corrected.unresolved?.length || corrected.negations?.length || corrected.sideTasks?.length) {
      speak("対象を変えたい採取の作業と、新しく集める物の名前を教えてください。");
      return true;
    }
    if (request.previousTarget) {
      const previous = parseOrder(`${request.previousTarget}を1個集めて`);
      const expected = previous?.target?.item || previous?.target?.block;
      if (!expected || normForbiddenId(expected) !== normForbiddenId(task.target)) {
        speak("いま集めている物と、言われた元の対象が違います。どの作業を訂正しますか？");
        return true;
      }
    }
    const description = `${nameOfItem(task.target)}から${corrected.target.name || nameOfItem(corrected.target.item || corrected.target.block)}に変え、数量は${task.amount}個のままにする案です。`;
    r.dialogDraft = { ...bound, at: now, id, description, oldAmount: task.amount, oldTarget: task.target,
      correction: { ...corrected, correctionOfMission: { type: "target" } } };
  } else {
    if (task || advisorBusy(r) || r.advisorRun || (request.retreat === "home" && !homeEntryPoint(bot, homeOf(bot)))) {
      speak("今の指示を終えるか、帰る拠点を確認してから頼んでください。");
      return true;
    }
    const parsed = parseOrder(understand(request.primary)?.normalized || request.primary);
    if (parsed?.kind !== "gather" || !(parsed.target?.item || parsed.target?.block) ||
        parsed.unresolved?.length || parsed.negations?.length || parsed.sideTasks?.length ||
        parsed.returnCondition || parsed.constraints?.condition || parsed.constraints?.window ||
        parsed.tool || parsed.placement || parsed.caps?.length || parsed.allowOnly) {
      speak("最初の作業を、物の名前を入れた採取の指示で教えてください。");
      return true;
    }
    const order = parserOrderToMission(parsed);
    if (!order.target || !Number.isInteger(order.amount) || order.amount < 1 || order.amount > 2304) {
      speak("集める物と個数を確認できませんでした。");
      return true;
    }
    order.dialogPolicy = { owner: player.id, dimension, retreat: request.retreat, torch: request.torch };
    const retreat = request.retreat ? ` 危険が見えたら切り上げて${request.retreat === "home" ? "拠点" : "あなたのところ"}へ戻ります。` : "";
    const torch = request.torch ? " 帰り道では、安全で暗く、松明を持っていれば1本置きます。" : "";
    const description = `${order.name || nameOfItem(order.target)}を${order.amount}個集めます。${retreat}${torch}`;
    r.dialogDraft = { ...bound, at: now, id, description, order };
  }
  speak(`${r.dialogDraft.description} この内容なら「指示実行: ${id}」と伝えてください。1分間覚えておきます。`);
  return true;
}

function observeDialogMovement(bot, r, status) {
  if (status !== "blocked") { r.dialogMoveBlocked = null; return; }
  const task = activeTask(r);
  if (task && r.target) r.dialogMoveBlocked = { key: task.key, dimension: bot.dimension.id, at: Date.now(),
    status, reason: r.simMove?.reason };
}

function rememberDialogCompletion(bot, r, task, ok) {
  if (!task) return;
  r.dialogTaskMemory = { dimension: bot.dimension.id, at: Date.now(), completed: true,
    text: ok ? "さっきの作業は完了しました。" : "さっきの作業は、納品を完了できませんでした。" };
}

function tickTaskDialog(bot, owner, r, ctx, move) {
  const task = activeTask(r);
  const dimension = bot.dimension.id;
  const now = Date.now();
  if (task) {
    const blocking = r.dialogMoveBlocked;
    const fresh = blocking?.key === task.key && blocking.dimension === dimension && now - blocking.at < 2500;
    r.dialogTaskMemory = { dimension, at: now, text: explainDialogTask(task, blocking, fresh) };
  }
  const policy = r.longtask?.dialogPolicy ?? r.mission?.order?.dialogPolicy;
  if (task && policy?.owner === owner.id && (policy.dimension !== dimension || owner.dimension.id !== dimension)) {
    if (r.longtask) abortLongTask(bot, null, r);
    if (r.mission) cancelMission(bot, owner, r, true);
    r.work = null; r.tunnel = null; r.mineLeg = null; r.spiral = null; r.target = null;
    r.dialogTaskMemory = { dimension, at: now, completed: true, text: "次元が変わったため、条件付きの作業を中断しました。" };
    say(owner, bot, r.dialogTaskMemory.text, true);
    return true;
  }
  if (task && policy?.owner === owner.id && policy.dimension === dimension) {
    const step = currentPolicyStep({ ...policy, taskKey: task.key }, task, ctx, dimension);
    if (step === "retreat") {
      const home = policy.retreat === "home";
      if (r.longtask) abortLongTask(bot, null, r);
      if (r.mission) cancelMission(bot, owner, r, true);
      r.work = null; r.tunnel = null; r.mineLeg = null; r.spiral = null;
      r.dialogTaskMemory = { dimension, at: now, completed: true, text: "危険が近づいたので、さっきの作業は切り上げました。" };
      r.dialogRetreat = { dimension, owner: owner.id, home, torch: policy.torch, at: now };
      say(owner, bot, `危険が近づいたので作業を切り上げ、${home ? "拠点" : "あなたのところ"}へ戻ります。`, true);
    } else if (step === "torch" && !r.tunnel && !r.excavationMove && !r.tunnelExiting) {
      if (placeTorch(bot, r, ctx)) {
        policy.torch = false;
        if (r.longtask?.dialogPolicy === policy) saveLongTask(bot, r);
        else persistMission(bot, r, true);
      }
    }
  }
  const retreat = r.dialogRetreat;
  if (!retreat) return false;
  const goal = retreat.home ? homeEntryPoint(bot, homeOf(bot)) : behindOf(owner, 2);
  if (activeTask(r) || retreat.owner !== owner.id || retreat.dimension !== dimension || owner.dimension.id !== dimension ||
      !goal || now - retreat.at > 60_000 || dist(bot.location, goal) <= 2) {
    r.dialogRetreat = null;
    if (!goal || now - retreat.at > 60_000) say(owner, bot, "戻る経路を確保できず、帰還を中断しました。", true);
    return false;
  }
  if ((move?.p || 0) >= 900 && LIFE_CRITICAL_ACTS.has(move.act)) return false;
  if (retreat.torch && !safetyDanger(ctx) && ctx.x?.obs?.scan === "ok" && ctx.x?.obs?.inv === "ok" &&
      !r.tunnel && !r.tunnelExiting && !r.excavationMove && placeTorch(bot, r, ctx)) retreat.torch = false;
  r.target = goal;
  r.moveAct = "follow";
  return true;
}
// v0.5.327 §1: 螺旋の段のセルからのずれを吸収する。身体は段を降り切る前の高さや、2×2 の隣の柱に立つことがあり、
//   旧形はそれを「螺旋の外」と判定 → 既知の螺旋 (= 今掘っている自分の螺旋) の入口へ歩く → 15 秒で忘れる → その場で作り直す、を繰り返した。
//   今の位置から水平 1.5・高さ 1 以内にある段のうち、一番近い段を返す。
function spiralNearK(st, pos, maxK = Infinity) {
  try {
    const total = spiralStepsTotal(st); let best = null;
    for (let k = 0; k <= Math.min(total + 4, maxK); k++) { /* 掘った段 (st.k まで) だけ。先の未掘削の段へ飛ばない */ const c = spiralStepCell(st, k); const dh = Math.hypot(c.x + 0.5 - pos.x, c.z + 0.5 - pos.z), dy = Math.abs(c.y - Math.floor(pos.y)); if (dh <= 1.5 && dy <= 1) { const d = dh + dy; if (!best || d < best.d) best = { k, d }; } }
    return best ? best.k : null;
  } catch { return null; }
}
// v0.5.327 §1: 既知の螺旋が実在するか。入口の段の足元・頭の2セルが空気でなければ、塞がれた・崩れた (存在しない) と確定する。
function shaftEntryGone(bot, st, k) {
  try { const c = spiralStepCell(st, k); const a = bot.dimension.getBlock(c)?.typeId, b = bot.dimension.getBlock({ x: c.x, y: c.y + 1, z: c.z })?.typeId; const open = (id) => !id || id === "minecraft:air" || id === "minecraft:cave_air"; return !(open(a) && open(b)); } catch { return false; }
}
// v0.5.327 §2: 水辺・低地の地形トラップ。stand_escape は「水の上で 4 秒止まったら近くの乾いた所 (半径 10) へ退避」で、
//   退避先の周りの対象 (水の向こうの木など) をまた狙って水に入るため、同じ一帯で何十回も繰り返していた (seed 1618 で 191 回)。
//   一般規則: 10 分のうちに、半径 24 の同じ一帯で退避が 3 回起きたら、その一帯を「水辺の区域」として 15 分覚え、
//   区域の中心から離れる向きに 40〜72 ブロック先の乾いた場所へ移って、探索をそこから始め直す。区域の中の対象は狙わない (scanBanned)。
//   止まって待つのではなく場所を変えて続ける。2 回移ってもまだ繰り返すなら、従来の上限 (§3) で理由を言って終える。
const WET_ZONE = { R: 24, N: 3, WINDOW_MS: 600000, HOLD_MS: 900000, DISTS: [40, 56, 72, 96] };
function wetZoneRelocate(bot, owner, r, pos, now, accept = () => true) {
  const a = (r.liquidEscLog || []).filter((e) => now - e.at < WET_ZONE.WINDOW_MS); if (!standOnLiquid(bot.dimension, pos) && typeof isUnderground === "function" && isUnderground(bot, { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) })) { try { noteFail(bot, "liquid:zone_none", new Error(`why=underground y=${Math.floor(pos.y)}`)); } catch {} return null; }
  const near = a.filter((e) => Math.hypot(e.x - pos.x, e.z - pos.z) <= WET_ZONE.R); /* v0.5.344 §2: spread (v0.5.339) は削除。341/343 の全 run で退避は近くに固まり 3 回目で near>=3 に達するため spread の条件 (near<3 かつ全体>=5) は成立しえず、止まっていたのは次の no_dry_dest だった */
  if (near.length < WET_ZONE.N) { try { noteFail(bot, "liquid:zone_none", new Error(`why=few near=${near.length} all=${a.length}`)); } catch {} return null; }
  const cx = near.reduce((t, e) => t + e.x, 0) / near.length, cz = near.reduce((t, e) => t + e.z, 0) / near.length;
  let ax = pos.x - cx, az = pos.z - cz; const al = Math.hypot(ax, az); if (al < 0.5) { const t = Math.random() * Math.PI * 2; ax = Math.cos(t); az = Math.sin(t); } else { ax /= al; az /= al; }
  const dim = bot.dimension; let dest = null; const baseY = typeof zoneBaseY === "function" ? zoneBaseY(dim, pos) : pos.y; /* v0.5.344 §2: 行き先は水面の高さで探す (水の底の高さで探すと岸が範囲外になり no_dry_dest が 60〜80 回出ていた) */
  const dirs = []; for (let i = 0; i < 8; i++) { const t = i * Math.PI / 4; dirs.push({ x: Math.cos(t), z: Math.sin(t), s: Math.cos(t) * ax + Math.sin(t) * az }); } dirs.sort((p, q) => q.s - p.s);
  outer: for (const dd of WET_ZONE.DISTS) for (const d of dirs) { const c = { x: cx + d.x * dd, y: baseY, z: cz + d.z * dd }; const ds = findDryStand(dim, c, 8, accept) || findDryStand(dim, { ...c, y: baseY + 4 }, 8, accept); if (ds && !standOnLiquid(dim, ds) && Math.hypot(ds.x - cx, ds.z - cz) > WET_ZONE.R) { dest = ds; break outer; } }
  if (!dest) { try { noteFail(bot, "liquid:zone_none", new Error(`why=no_dry_dest y=${Math.floor(pos.y)} base=${Math.floor(baseY)} tried=${WET_ZONE.DISTS.length * 8}`)); } catch {} return null; }
  r.wetZone = { x: cx, z: cz, r: WET_ZONE.R, until: now + WET_ZONE.HOLD_MS }; r.zoneMoves = (r.zoneMoves || 0) + 1; r.liquidEscLog = a.filter((e) => Math.hypot(e.x - cx, e.z - cz) > WET_ZONE.R);
  r.work = null; r.mTargetLoc = null; r.mTargetType = null; r.searchResetPending = true;
  try { noteFail(bot, "liquid:zone_relocate", new Error(`${Math.round(cx)},${Math.round(cz)} -> ${Math.round(dest.x)},${Math.round(dest.z)} n=${near.length} moves=${r.zoneMoves} base=${Math.floor(baseY)}`)); } catch {}
  try { say(owner, bot, "この辺りは水辺で足場が悪いので、少し離れた乾いた所で探し直します", true); } catch {}
  return dest;
}
// v0.5.327 §4: 逃げる獲物の追跡。獲物が水に入ったら追って水に入らない (入ると液体からの退避が働いて対象を 10 分見切り、
//   近くに他の個体が無いと狩りが中断していた)。獲物の近くの乾いた岸 (半径 6) で待ち、20 秒たっても水から出なければ、
//   その個体を 45 秒だけ外して別の個体へ切り替える (45 秒後に同じ個体へ戻れる)。斜面の追跡は通常の移動のまま変えない。
const HUNT_WATER = { WAIT_MS: 20000, SKIP_MS: 45000, SHORE_R: 6 };
function huntWaterHold(bot, owner, r, tgt) {
  try {
    const e = r.mTargetEntity; if (!e || !isHuntChase(r) || LIQUID_FOOTING_ONLY) return tgt; // v0.5.340: 水に入った獲物も泳いで追う (岸で待たない)
    let wet = false; try { wet = !!e.isInWater; } catch {}
    if (!wet || (typeof shallowWaterAt === "function" && shallowWaterAt(bot.dimension, e.location))) { r.huntWaterWait = null; return tgt; }
    const now = Date.now(); let w = r.huntWaterWait; if (!w || w.id !== e.id) w = r.huntWaterWait = { id: e.id, at: now, shore: null };
    if (now - w.at > HUNT_WATER.WAIT_MS) {
      r.mBanKey = entityBanKey(e.id); r.mBanUntil = now + HUNT_WATER.SKIP_MS; r.mTargetEntity = null; r.mTargetLoc = null; r.mTargetKey = ""; r.huntWaterWait = null;
      try { noteFail(bot, "hunt:water_switch", new Error(String(e.typeId || ""))); } catch {}
      return { x: bot.location.x, y: bot.location.y, z: bot.location.z };
    }
    if (!w.shore) { w.shore = findDryStand(bot.dimension, e.location, HUNT_WATER.SHORE_R) || { x: bot.location.x, y: bot.location.y, z: bot.location.z }; try { noteFail(bot, "hunt:water_wait", new Error(String(e.typeId || ""))); } catch {} }
    return { ...w.shore };
  } catch { return tgt; }
}
// v0.5.328 §A: 今「狩りの獲物 (動く実体) を追っている」か。ミッションの今の工程が hunt_entity で、対象が実体の時。
function isHuntChase(r) {
  try { const m = r.mission; if (!m || m.status !== "active" || r.mTargetKind !== "entity" || !r.mTargetEntity) return false; const st = (m.steps || [])[m.currentStep || 0]; return !!st && st.type === "hunt_entity"; } catch { return false; }
}
// v0.5.328 §B 型D: 潜行が始まらない・続かない時の理由を残す (規則は変えない。ベンチで分布を見て確定させる)。
//   stand_liquid = 液体の上なので掘り始めず乾いた所へ / spiral_cell_liquid = 螺旋の次の段が液体 (溶岩の近接も含む) で作り直し。
//   同じ理由は 10 秒に 1 回だけ記録する。
function noteDiveBlock(bot, r, why, at, moved) {
  try { const now = Date.now(); const k = `dive:${why}`; r.diveNoteAt ??= {}; const st = r.diveBlockStats ??= {}; st[why] = (st[why] || 0) + 1; if (now - (r.diveNoteAt[k] || 0) < 10000) return; r.diveNoteAt[k] = now; noteFail(bot, "branchmine:dive_block", new Error(`why=${why} at=${Math.floor(at.x)},${Math.floor(at.y)},${Math.floor(at.z)} moved=${moved ? 1 : 0} n=${st[why]}`)); } catch {}
}
// v0.5.328 §C (S313-001): 製作 leg が落ちた所を確定させるための記録 (規則は変えない)。
//   何の leg で / 理由 / 足りない品目と数 / その品目の手持ち (同じ ID・同じ群) / 作業台の所持と近く (6 以内) の設置 / 工程の位置と並び。
function noteCraftLegFail(bot, r, lt, leg, res) {
  try {
    const inv = countInv(bot); const miss = res?.missing || null;
    const grp = miss ? (/_planks$/.test(miss) ? "group:planks" : /_(log|stem)$/.test(miss) ? "group:logs" : null) : null;
    let tableNear = false; try { const b = bot.location; for (let dx = -6; dx <= 6 && !tableNear; dx++) for (let dy = -2; dy <= 2 && !tableNear; dy++) for (let dz = -6; dz <= 6 && !tableNear; dz++) if (bot.dimension.getBlock({ x: Math.floor(b.x) + dx, y: Math.floor(b.y) + dy, z: Math.floor(b.z) + dz })?.typeId === "minecraft:crafting_table") tableNear = true; } catch {}
    const legs = (lt?.legs || []).map((l, i) => `${i === lt.legIdx ? ">" : ""}${l.type}:${String(l.item || "").replace("minecraft:", "")}x${l.need}`).join(",").slice(0, 160);
    const text = `leg=${String(leg?.item || "").replace("minecraft:", "")}x${leg?.need} reason=${res?.reason || "-"} missing=${miss ? miss.replace("minecraft:", "") : "-"}x${res?.missingCount ?? "-"} have=${miss ? (inv[miss] || 0) : "-"} group=${grp ? countOfGroup(inv, grp) : "-"} table_held=${inv["minecraft:crafting_table"] || 0} table_near=${tableNear ? 1 : 0} repairs=${leg?.repairs || 0} station_repairs=${leg?.stationRepairs || 0}${res?.station ? " station=" + res.station : ""}${res?.knownReason ? " known=" + res.knownReason : ""} legs=[${legs}]`;
    r.lastCraftLegFail = { text, at: Date.now() };
    noteFail(bot, "craft:leg_fail", new Error(text));
  } catch {}
}
// v0.5.329 §2 (S313-001): 計画 (planLongTask) の need は「手持ちに加えて、あと何個得るか」(差分)。実行側の工程は
//   「手持ちの合計が need に届いたら完了」(合計) で判定する。手持ちがある状態で立てた修理・設備の差し込みの工程は、
//   差分のまま入れると早く完了扱いになり、1 回の修理で数枚しか増えなかった (手持ち 11 → 19、次の修理は need 8 ≤ 19 で即完了)。
//   差し込む工程の need を「今の手持ち + 差分」の合計に直す (同じ品目の工程が続く時は積み上げる)。
function legsToAbsoluteNeeds(legs, inv) {
  const acc = {};
  return legs.map((l) => {
    if (!l || !l.item || String(l.item).startsWith("group:") || !(l.need > 0)) return l;
    const base = acc[l.item] != null ? acc[l.item] : countOfGroup(inv || {}, l.item);
    const need = base + l.need; acc[l.item] = need;
    return { ...l, need, needDelta: l.need };
  });
}
// v0.5.329 §1 形1: 既知の螺旋を「選ぶ時点で」歩いて届くかで絞る。
//   地上にいる時 (今の高さが螺旋の起点 y0 の ±2) は、起点の段 (地表の入口) へ地表を歩いて行ける。
//   地下にいる時は、別の螺旋とは坑道がつながっていない (螺旋は 1 本ずつ地表から掘る) ので、今立っている螺旋 (段から水平 1.5・高さ 1 以内) 以外は届かない。
//   旧形 (328) は「今の高さまで掘られているか」しか見ず、選んだ後に近づけないまま 15 秒で後回し、を繰り返した (why=no_approach_15s ×67)。
function shaftReachableFrom(s, pos, py) {
  try {
    if (Math.abs(py - s.y0) <= 2) return true;
    if (py > s.y0 + 2) return false;
    const st = { ...createSpiral({ x: 0, z: 0, y: s.y0, targetY: s.bottom ?? (s.y0 - 1), chirality: s.chirality, phase: s.phase }), x0: s.x0, z0: s.z0 };
    if (spiralLocateK(st, pos) != null) return true;
    return typeof spiralNearK === "function" && spiralNearK(st, pos, Math.max(0, s.y0 - (s.bottom ?? s.y0))) != null;
  } catch { return false; }
}
// v0.5.329 §1 形2: 潜行の起点の足元が液体に接するか。螺旋は起点の 2×2 (+周り 1 マス) を 7 段下まで使う。
//   見えていない (読み込まれていない) セルがあれば「乾いているとは言えない」として扱う (知覚原則: 観測した地形だけ)。
function diveFootWet(dim, x, y, z) {
  for (let dx = -1; dx <= 2; dx++) for (let dz = -1; dz <= 2; dz++) for (let dy = 0; dy >= -7; dy--) { const w = cellLiquidAt(dim, x + dx, y + dy, z + dz); if (w !== false) return true; }
  return false;
}
// 乾いた起点を、見えている地形の中で近い順に探す (半径 2〜16、2 刻み、16 方位)。立てる所で、足元 7 段に液体の無い所。
function findDryDiveStart(dim, near) {
  const cx = Math.floor(near.x), cy = Math.floor(near.y), cz = Math.floor(near.z);
  for (let rr = 2; rr <= 16; rr += 2) for (let i = 0; i < 16; i++) {
    const t = i * Math.PI / 8; const x = cx + Math.round(Math.cos(t) * rr), z = cz + Math.round(Math.sin(t) * rr);
    for (const dy of [0, 1, -1, 2, -2]) { const y = cy + dy; if (!dryStandOk(dim, x, y, z)) continue; if (!diveFootWet(dim, x, y, z)) return { x: x + 0.5, y, z: z + 0.5 }; break; }
  }
  return null;
}
// 新しい螺旋を作る直前の門。足元が乾いていれば素通り。濡れていれば乾いた起点へずらす (leg あたり 3 回まで)。
//   ずらす先が無い・3 回ずらしても濡れている時は、理由を言って場所を変える (retryMineLeg。無限には試さない)。
function diveStartGate(bot, owner, r, leg, pos) {
  try {
    const dim = bot.dimension; const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
    if (!diveFootWet(dim, x, y, z)) { r.diveShifts = 0; return false; } if (typeof diveStartWetProceed === "function" && diveStartWetProceed(bot, r, x, y, z)) return false; if (typeof fillLiquidNear === "function" && fillLiquidNear(bot, r, { x, y, z }, "dive_start")) { r.target = { x: pos.x, y: pos.y, z: pos.z }; return true; }
    r.diveShifts = (r.diveShifts || 0) + 1;
    const ds = r.diveShifts <= 3 ? findDryDiveStart(dim, pos) : null;
    if (ds) { if (typeof noteDiveBlock === "function") noteDiveBlock(bot, r, "start_wet_shift", pos, true); r.mineRelocTo = ds; r.mineRelocAt = Date.now(); r.target = ds; return true; }
    try { noteFail(bot, "branchmine:dive_no_dry_start", new Error(`at=${x},${y},${z} shifts=${r.diveShifts}`)); } catch {}
    if (!r.diveNoStartSaid || Date.now() - r.diveNoStartSaid > 60000) { r.diveNoStartSaid = Date.now(); try { say(owner, bot, "この辺りは水が近くて掘り始められないので、場所を変えて掘ります", true); } catch {} }
    r.diveShifts = 0;
    if (!(typeof retryMineLeg === "function" && retryMineLeg(bot, r, leg, "dive_no_dry_start"))) r.mineLeg = null;
    r.target = r.mineRelocTo || { x: pos.x, y: pos.y, z: pos.z };
    return true;
  } catch { return false; }
}
// v0.5.329 §3: 今のミッションの工程が狩り (hunt_entity) か。獲物を捕捉しているかどうかは問わない (探索中も含む)。
function isHuntStep(r) {
  try { const m = r.mission; if (!m || m.status !== "active") return false; const st = (m.steps || [])[m.currentStep || 0]; return !!st && st.type === "hunt_entity"; } catch { return false; }
}
// UI-SIMPLE-01: 右クリックの GUI (プレイヤー向け)。作業状況の確認と中断だけにする。
//   表示と判定は status_menu.js (純粋)。ここでは既存の状態からスナップショットを作り、フォームを出し、中断を既存の「やめて」の経路へ渡す。
//   権限: 既存の cb_owner (持ち主) 判定。持ち主以外には中断ボタンを出さず、押された時も実行側で判定し直す。
function workSnapshotOf(bot, r) {
const snap = { advisor: null, longtask: null, mission: null, sustain: null, pending: !!r.pendingConditionOrder, moveText: null }; if (r.buildPlan && typeof buildProgressReport === "function") { const bp = r.buildPlan; snap.build = { key: `build:${bp.name}:${bp.origin.x},${bp.origin.y},${bp.origin.z}`, text: (bp.userHold ? "一時停止中。 " : bp.conflictReview ? "建築先の確認待ち。 " : "") + buildProgressReport(bot, bp) }; } if (r.structureRun) snap.exploration = { key: `structure:${r.structureRun.startedAt}`, text: explorationStatus(r.structureRun) };
  try { if (r.advisorRun) snap.advisor = { id: r.advisorRun.id, label: (r.advisorRun.kinds || []).map((k) => localAdvisorActionLabels[k]).filter(Boolean).join("、") }; } catch {}
  try {
    const lt = r.longtask;
    if (lt) {
      const leg = Array.isArray(lt.legs) ? lt.legs[lt.legIdx] : null;
      let have = null; try { if (leg && leg.item) have = countOfGroup(countInv(bot), leg.item); } catch {}
      snap.longtask = { key: `long:${lt.startedAt}:${lt.target}`, initiative: !!lt.initiative, targetName: lt.target ? nameOfItem(lt.target) : "", amount: lt.amount,
        leg: leg ? { type: leg.type, itemName: leg.item ? nameOfItem(leg.item) : "", have, need: leg.need } : null };
    }
  } catch {}
  try {
    const m = r.mission;
    if (m && (m.status === "active" || m.status === "suspended")) {
      const s = missionSummary(m); const cs = s?.currentStep;
      let suspendText = null; if (m.status === "suspended") { try { suspendText = explainDialogTask({ status: "suspended", reason: m.suspendReason }); } catch {} }
      snap.mission = { key: `mission:${m.id}`, initiative: !!m.order?.initiative, status: m.status, stepType: cs?.type || null, targetName: (cs?.target || s?.target) ? nameOfItem(cs?.target || s?.target) : "", have: cs?.have, need: cs?.need, suspendText };
    }
  } catch {}
  try { if (r.sustain && r.sustain.phase !== "suspended") snap.sustain = { kind: r.sustain.kind === "pit" ? "pit" : "branch" }; } catch {}
  try { if (r.simMove?.status === "blocked") { const t = explainDialogTask({ status: "active" }, r.simMove, true); if (t && !/^指示は進行中/.test(t)) snap.moveText = t; } } catch {}
  return snap;
}
function canCancelWork(p, bot) {
  try { return dp(bot, "cb_owner", "") === p.id && (typeof bot.isValid === "function" ? bot.isValid() : !!bot.isValid); } catch { return false; }
}
function openMenu(p, bot, note = "") {
  const r = rt(bot);
  const view = buildStatusView(workSnapshotOf(bot, r), canCancelWork(p, bot));
  const form = new ActionFormData();
  form.title(view.title);
  form.body(note ? `${note}\n\n${view.body}` : view.body);
  for (const b of view.buttons) form.button(b.label);
  form.show(p).then((res) => {
    if (res.canceled) return; // × / 戻る = 閉じるだけ (中断とは区別)
    const b = view.buttons[res.selection]; if (b && b.id === "talk") { system.run(() => openTalkForm(p, bot)); return; } if (!b || b.id !== "cancel") return; // 「閉じる」は何もしない / v0.5.331: 「話しかける」は文字入力へ
    system.run(() => {
      try {
        const rNow = rt(bot);
        const verdict = decideCancel({ shownKey: view.key, snapNow: workSnapshotOf(bot, rNow), canCancelNow: canCancelWork(p, bot) });
        if (verdict === "denied") { say(p, bot, "……中断できるのは、持ち主だけです", true); return; }
        if (verdict === "refresh") { openMenu(p, bot, "作業の状況が変わったので、中断しませんでした。今の状況です"); return; }
        cancelWorkViaChat(p, bot, rNow);
      } catch {}
    });
  }).catch(() => {});
}
// 中断は既存の「やめて」の経路へ渡す (チャットと同じ処理)。提案実行は相談側の「やめて」、それ以外は GATE-CANCEL-3STATE-01。
function cancelWorkViaChat(p, bot, r) {
  if (r.advisorRun) { handleLocalAdvisor(p, bot, r, "やめて", Date.now()); return; }
  if (r.buildPlan && dp(bot, "cb_owner", "") === p.id) { if (r.longtask) abortLongTask(bot, null, r); cancelMission(bot, p, r, true); say(p, bot, "置いた分を残して、建築を中断しました。", true); return; } const mine = findBotEntity(p.id);
  if (!mine || mine.id !== bot.id) { say(p, bot, "……今は中断を受け付けられません。チャットで「やめて」と言ってください", true); return; }
  handleChatMessage(p, "やめて");
}
// 開発者メニューの入口 (/lize_dev)。見ている自分のリゼ、無ければ 8 ブロック以内で一番近い自分のリゼ。持ち主判定は既存の cb_owner。
function openDevMenuFor(p) {
  let bot = null;
  try { const hit = p.getEntitiesFromViewDirection?.({ maxDistance: 12 }) || []; for (const h of hit) { const e = h?.entity; if (e && e.typeId === BOT_ID) { bot = e; break; } } } catch {}
  if (!bot) { try { let best = null, bd = 9; for (const e of p.dimension.getEntities({ type: BOT_ID, location: p.location, maxDistance: 8 })) { const d = dist(e.location, p.location); if (d < bd && dp(e, "cb_owner", "") === p.id) { best = e; bd = d; } } bot = best; } catch {} }
  if (!bot) { try { p.sendMessage("§7[リゼ] 開発者メニュー: 近くに自分のリゼが見つかりません (8 ブロック以内)§r"); } catch {} return; }
  if (dp(bot, "cb_owner", "") !== p.id) { say(p, bot, "……持ち主は、あなたではありません", true); return; }
  openDevMenu(p, bot);
}
// v0.5.331: 右クリックの画面からの文字入力 (旧メニューの「文字で指示する」と同じ受け口)。入力はチャットと同じ処理 (handleChatMessage) へ。
//   開いた時と送る時に持ち主かを確かめる (宛先は話しかけた人のリゼ = findBotEntity なので、押されたリゼと一致する時だけ送る)。
function openTalkForm(p, bot) {
  if (!canCancelWork(p, bot)) return;
  const mf = new ModalFormData();
  mf.title("リゼに話しかける");
  mf.textField("チャットと同じ言葉で入力してください（例：鉄を10個集めて／ついてきて／今どうなってる？）", "ここに入力");
  mf.show(p).then((mres) => {
    if (mres.canceled) return;
    const text = (mres.formValues && mres.formValues[0]) ? String(mres.formValues[0]).trim() : "";
    if (!text) return;
    system.run(() => {
      try {
        if (!canCancelWork(p, bot)) { say(p, bot, "……持ち主は、あなたではありません", true); return; }
        const mine = findBotEntity(p.id); if (!mine || mine.id !== bot.id) { say(p, bot, "……今は受け付けられません。チャットでどうぞ", true); return; }
        handleChatMessage(p, text);
      } catch {}
    });
  }).catch(() => {});
}
// ANIM-01: 見た目の動き。見えている本体は身体 (SimulatedPlayer) の位置へ毎 tick 移して重ねているだけなので、
//   クライアントは「歩いている」と認識しない (速度を見る歩きアニメは動かない)。代わりに状態をエンティティのプロパティ
//   companion_bot:anim (idle / walk / work) として書き、RP のアニメーションコントローラーがそれを見て切り替える。
//   表示だけで、判断・移動には一切使わない。値が変わった時だけ書く。
//   work: 身体がブロックを壊している間 (r.bodyBreak) と、殴った直後 0.6 秒 / walk: 直近 0.25 秒に水平 0.03 以上動いた / それ以外 idle
function animStateOf(r, pos, nowMs) {
  const lp = r._animPos; r._animPos = { x: pos.x, z: pos.z };
  if (lp && Math.hypot(pos.x - lp.x, pos.z - lp.z) > 0.03) r._animMoveAt = nowMs;
  if (r.bodyBreak || nowMs - (r.lastSwingAt || 0) < 600) return "work";
  if (nowMs - (r._animMoveAt || 0) < 250) return "walk";
  return "idle";
}
function tickAnimState(bot, r) {
  const st = animStateOf(r, bot.location, Date.now());
  const lent = !!(r.body && r.body.custody); // EQUIP-BONES-01: 道具を身体へ貸している間は、リゼ自身の右手の描画を隠す (身体の手の道具と 2 本重ならない)
  if (lent !== r._animLent) { try { bot.setProperty("companion_bot:lent", lent); } catch {} r._animLent = lent; }
  if (st === r._animState) return;
  try { bot.setProperty("companion_bot:anim", st); r._animState = st; } catch { r._animState = st; }
}

// CAVE-EXPLORE-01 + REACH-ASSIST-01 (v0.5.336): 洞窟に出たら探索する / 目標に届かない時の行動を一本化する。
// 判断は cave_explore.js / reach_assist.js (純粋)。ここは見えているセルの読み取り・実行・記録だけ。記録は全部 noteFail の "cave:*" / "reach:*"。
import { CAVE, detectCave, decideEnter, caveLimits, nextGoal, notePath, torchCraftPlan, isOreId } from "./cave_explore.js";
import { REACH, diagnoseReach, noteReachProgress, PILLAR_BLOCKS } from "./reach_assist.js";
const CAVE_PROP = "lize:cave_explore";
function caveEnabled() { try { return world.getDynamicProperty(CAVE_PROP) !== false; } catch { return true; } }
system.afterEvents.scriptEventReceive.subscribe(({ id, message }) => { if (id !== "lize:cave") return; const on = !/off|0|false/i.test(String(message || "")); try { world.setDynamicProperty(CAVE_PROP, on); } catch {} console.warn(`[LIZE] cave explore ${on ? "ON" : "OFF"}`); }); // /scriptevent lize:cave on|off
function caveLog(bot, tag, msg) { try { noteFail(bot, tag, new Error(String(msg))); } catch {} try { console.warn(`[LIZE] ${tag} ${msg}`); } catch {} }
// 見えているセル: 自分から空気でつながった範囲とその壁。読めないセルは null (知覚原則: 見えていない所は使わない)
function caveCellAt(dim) { return (x, y, z) => { try { const b = dim.getBlock({ x, y, z }); return b ? b.typeId : null; } catch { return null; } }; }
function caveWantOre(step) { const t = String(step?.target || ""); return (id) => isOreId(id) && (id === t || /coal_ore/.test(id) || (t && id.includes(t.replace(/^minecraft:|raw_|_ore$/g, "")))); }
function caveInvCounts(bot) { const c = countInv(bot); let planks = 0; for (const k in c) if (/_planks$/.test(k)) planks += c[k]; return { torch: c["minecraft:torch"] || 0, coal: c["minecraft:coal"] || 0, charcoal: c["minecraft:charcoal"] || 0, stick: c["minecraft:stick"] || 0, planks, raw: c }; }
// たいまつの準備: 手持ちの石炭・棒・板材で作る (手で作れるレシピ)。足りなければ洞窟の石炭を優先して取る (caveWantOre が常に石炭を含む)
function cavePrepTorches(bot) {
  const inv = caveInvCounts(bot); const plan = torchCraftPlan(inv);
  if (plan.batches <= 0) { if (plan.why !== "enough") caveLog(bot, "cave:torch", `craft_skip why=${plan.why} have=${inv.torch}`); return inv.torch; }
  const cont = invOf(bot); if (!cont) return inv.torch;
  let sb = 0; for (let i = 0; i < plan.sticksBatches; i++) { const pk = Object.keys(inv.raw).find((k) => /_planks$/.test(k) && (caveInvCounts(bot).raw[k] || 0) >= 2); if (!pk || !takeFromInv(bot, pk, 2)) break; addTo(cont, "minecraft:stick", 4); sb++; }
  let made = 0; for (let i = 0; i < plan.batches; i++) { const fuel = (caveInvCounts(bot).coal > 0) ? "minecraft:coal" : "minecraft:charcoal"; if (!takeFromInv(bot, fuel, 1)) break; if (!takeFromInv(bot, "minecraft:stick", 1)) { addTo(cont, fuel, 1); break; } addTo(cont, "minecraft:torch", 4); made += 4; }
  caveLog(bot, "cave:torch", `craft made=${made} sticks_batches=${sb} have=${caveInvCounts(bot).torch}`);
  return caveInvCounts(bot).torch;
}
function cavePlaceTorch(bot, r, why) { const n = caveInvCounts(bot).torch; if (n <= 0) { caveLog(bot, "cave:torch", `place_skip why=no_torch at=${why}`); return false; } let ok = false; try { ok = placeTorch(bot, r, { x: { lightLevel: 0, torchCount: n } }); } catch {} caveLog(bot, "cave:torch", `place ${ok ? "ok" : "fail:" + (r.lastPlace?.reason || "?")} at=${why} left=${caveInvCounts(bot).torch}`); return ok; }
// 目標に届かない時の一本化した手当て。戻り値: "working" (手当て中、他の判断を止める) / "give_up" / null (届いている・見張り中)
function reachAssist(bot, owner, r, target, tag, needsAccess = false) {
  const now = Date.now(), tk = `${target.x},${target.y},${target.z}`;
  const d = Math.hypot(target.x + 0.5 - bot.location.x, target.y + 0.5 - bot.location.y, target.z + 0.5 - bot.location.z);
  const prevTries = r.reachWatch?.key === tk ? r.reachWatch.tries : 0;
  r.reachWatch = noteReachProgress(r.reachWatch, tk, d, now); r.reachWatch.tries = prevTries;
  const act = r.reachAct;
  if (act && act.key === tk) {
    if (act.kind === "walk") { const res = bodies.walkTo(bot, r, act.dest, { now: system.currentTick }); if (res.status === "arrived" || now - act.at > 12000 || res.status === "unavailable" || res.reason === "climb_budget") { caveLog(bot, "reach:walk_end", `${tag} ${tk} status=${res.status} ${now - act.at}ms`); r.reachAct = null; r.reachWatch = { key: tk, best: d, at: now, tries: r.reachWatch.tries }; } return "working"; }
    if (act.kind === "pillar") {
      if (act.done >= act.steps) { caveLog(bot, "reach:pillar_end", `${tag} ${tk} placed=${act.done}`); r.reachAct = null; r.reachWatch = { key: tk, best: d, at: now, tries: r.reachWatch.tries }; return "working"; }
      if (now - (act.lastAt || 0) < 500) return "working";
      const c = invOf(bot), inv = countInv(bot); const blk = PILLAR_BLOCKS.find((b) => (inv[b] || 0) > 0);
      const f = { x: Math.floor(bot.location.x), y: Math.floor(bot.location.y), z: Math.floor(bot.location.z) };
      let head = null; try { head = bot.dimension.getBlock({ x: f.x, y: f.y + 2, z: f.z }); } catch {}
      if (!blk || !c || !head || !(head.typeId === "minecraft:air" || head.typeId === "minecraft:cave_air")) { caveLog(bot, "reach:pillar_stop", `${tag} ${tk} why=${!blk ? "no_blocks" : "head_blocked"} placed=${act.done}`); r.reachAct = null; return "give_up"; }
      try { if (!moveStepTeleport(bot, r, { x: f.x + 0.5, y: f.y + 1, z: f.z + 0.5 }, null, "pillar")) throw new Error("teleport"); bodies.relocate(bot, r); const feet = bot.dimension.getBlock(f); if (takeFromInv(bot, blk, 1)) feet.setType(blk); act.done++; act.lastAt = now; caveLog(bot, "reach:pillar_step", `${tag} ${tk} block=${blk} y=${f.y} ${act.done}/${act.steps}`); } catch (e) { caveLog(bot, "reach:pillar_stop", `${tag} ${tk} why=api ${e?.message || e}`); r.reachAct = null; return "give_up"; }
      return "working";
    }
  }
  if (!r.reachWatch.stalled) return null;
  const inv = countInv(bot); let blocks = 0; for (const b of PILLAR_BLOCKS) blocks += inv[b] || 0;
  const visited = r.cave?.visitedXZ || null;
  const dg = diagnoseReach({ cellAt: caveCellAt(bot.dimension), feet: bot.location, target, inv: { blocks }, tries: r.reachWatch.tries, visited, needsAccess });
  caveLog(bot, `reach:${dg.kind}`, `${tag} ${tk} d=${d.toFixed(1)} ${dg.why}`);
  if (dg.kind === "reached") { r.reachWatch = { key: tk, best: d, at: now, tries: r.reachWatch.tries }; return null; }
  if (dg.kind === "on_leaves") { let ok = false; for (const c of dg.cells) { try { ok = breakForPath(bot, r, c) || ok; } catch {} } caveLog(bot, "reach:leaves_break", `${tag} ok=${ok}`); r.reachWatch = { key: tk, best: d, at: now, tries: r.reachWatch.tries + (ok ? 0 : 1) }; return ok ? "working" : "give_up"; }
  if (dg.kind === "pillar") { r.reachAct = { key: tk, kind: "pillar", steps: dg.steps, done: 0, at: now }; return "working"; }
  if (dg.kind === "move_under" || dg.kind === "nudge") { r.reachAct = { key: tk, kind: "walk", dest: dg.dest, at: now }; r.reachWatch.tries += dg.kind === "nudge" ? 1 : 0; return "working"; }
  r.reachWatch = null; return "give_up";
}
// mineFoundGate の手前の判断。null = 従来の判断へ渡す / ft = これを使う (MINE-FOUND-GATE を迂回)
function caveGate(bot, owner, r, step, ft) {
  if (step && step.type === "gather_block" && !r.mineLeg && !r.work && ft && ft.found && ft.kind === "block" && /_log$|_stem$|_wood$/.test(String(ft.typeId || ""))) { const ra = reachAssist(bot, owner, r, ft.loc, "wood"); return ra === "working" ? ft : null; } // v0.5.343 §5: 原木にも届かない時の手当て (葉の上から降りる) をつなぐ
  if (!step || step.type !== "gather_block" || !r.mineLeg || r.work) return null; if (r.oreBranchOnly && !r.cave || (typeof caveSurveySpent === "function" && caveSurveySpent(bot, r))) return null;
  const now = Date.now(), dim = bot.dimension, cellAt = caveCellAt(dim), want = caveWantOre(step);
  const pos = bot.location;
  // 探索していない時: 見えている鉱石に届かなければ手当てを先に試す (外すのは手当てが尽きてから = 従来の MINE-FOUND-GATE)
  if (!r.cave) {
    if (ft && ft.found && ft.kind === "block" && /_ore$|ancient_debris/.test(String(ft.typeId || ""))) { const ra = reachAssist(bot, owner, r, ft.loc, "mine"); if (ra === "working") return ft; }
    if (!caveEnabled() || now - (r.caveScanAt || 0) < CAVE.RESCAN_MS || now < (r.caveCoolUntil || 0)) return null;
    r.caveScanAt = now;
    const found = detectCave(cellAt, { x: pos.x, y: pos.y + 0.5, z: pos.z }, { ignore: caveOwnCells(r) }); // v0.5.340: 自分で掘った竪穴・坑道は洞窟に数えない (338 micro std: 自分の螺旋 span=4x26x5 を洞窟と判定して探索・帰還に時間を使った)
    if (!found.cave) { if (found.air >= CAVE.MIN_AIR / 2 && (r.caveLastWhy !== String(found.why).split(" ")[0])) { r.caveLastWhy = String(found.why).split(" ")[0]; /* v0.5.343: 理由の種類が変わった時だけ記録 (数値違いで毎回出ていた) */ caveLog(bot, "cave:skip", `not_cave ${found.why}`); } return null; }
    let hostiles = 0; try { hostiles = dim.getEntities({ location: pos, maxDistance: 16, families: ["monster"] }).length; } catch {}
    let hpPct = NaN; try { const h = bot.getComponent("minecraft:health"); hpPct = h.currentValue / h.effectiveMax; } catch {}
    let lava = false; try { lava = !!lavaNear(dim, { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) }); } catch {}
    let freeSlots = NaN; try { const c = invOf(bot); freeSlots = c.emptySlotsCount; } catch {}
    const torches = cavePrepTorches(bot);
    caveLog(bot, "cave:found", `at=${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)} air=${found.air} span=${found.span.join("x")} ores=${found.ores.length} lava=${found.lava} water=${found.water} frontier=${found.frontier.length}`);
    const dec = decideEnter(found, { enabled: true, hostiles, lavaNear: lava, hpPct, freeSlots, torches }, want);
    if (!dec.enter) { caveLog(bot, "cave:skip", dec.why); r.caveCoolUntil = now + 60000; return null; }
    if (typeof recordCaveEntry === "function") recordCaveEntry(r); r.cave = { entry: { x: pos.x, y: pos.y, z: pos.z }, startedAt: now, lastFindAt: null, shallow: dec.shallow, path: [{ x: pos.x, y: pos.y, z: pos.z }], visited: new Set(), visitedXZ: new Set(), skip: {}, goal: null, torchDist: 0, found: 0, mission: r.mission?.id ?? null };
    caveLog(bot, "cave:enter", `${dec.why} shallow=${dec.shallow} torches=${torches} R=${dec.shallow ? CAVE.SHALLOW_RADIUS : CAVE.RADIUS}`);
    cavePlaceTorch(bot, r, "entry");
    try { if (owner && (!r.caveSayAt || now - r.caveSayAt > 120000)) { r.caveSayAt = now; say(owner, bot, "洞窟を見つけたので、中を探してみます", true); } } catch {}
  }
  const st = r.cave;
  if (st.mission !== (r.mission?.id ?? null)) { caveLog(bot, "cave:return", "why=mission_changed"); r.cave = null; return null; }
  // 帰り道
  if (st.returning) {
    const wp = st.path[st.path.length - 1];
    if (!wp) { caveLog(bot, "cave:return", `done found=${st.found} ${Math.round((now - st.startedAt) / 1000)}s`); r.cave = null; r.caveCoolUntil = now + 120000; return null; }
    const res = bodies.walkTo(bot, r, wp, { now: system.currentTick });
    if (res.status === "arrived" || (st.wpAt && now - st.wpAt > 15000) || res.status === "unavailable" || res.reason === "climb_budget") { if (res.status !== "arrived") caveLog(bot, "cave:return", `waypoint_skip status=${res.status}`); st.path.pop(); st.wpAt = now; }
    if (!st.wpAt) st.wpAt = now;
    return { found: false, detail: { state: "unknown", via: "cave_return" } };
  }
  const lim = caveLimits(st, now);
  if (lim.stop) { caveLog(bot, "cave:return", `start why=${lim.why} found=${st.found} path=${st.path.length}`); st.returning = true; st.wpAt = now; return { found: false, detail: { state: "unknown", via: "cave_return" } }; }
  // 通った道の記録・たいまつ
  const before = st.path.length; notePath(st.path, pos);
  if (st.path.length > before) { st.torchDist += 2; st.visited.add(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`); st.visitedXZ.add(`${Math.floor(pos.x)},${Math.floor(pos.z)}`); }
  if (st.torchDist >= CAVE.TORCH_EVERY) { st.torchDist = 0; cavePlaceTorch(bot, r, `path#${st.path.length}`); }
  // 取れた鉱石を数える (作業が終わって対象が消えたら 1 件)
  if (st.goal && st.goal.kind === "ore") { const id = cellAt(st.goal.cell.x, st.goal.cell.y, st.goal.cell.z); if (id != null && !isOreId(id)) { st.found++; st.lastFindAt = now; caveLog(bot, "cave:collect", `${st.goal.typeId} at=${st.goal.cell.x},${st.goal.cell.y},${st.goal.cell.z} total=${st.found}`); st.goal = null; } }
  // 次の行き先 (見えている範囲だけ)
  if (!st.goal || now - (st.goalAt || 0) > 4000) {
    const found = detectCave(cellAt, { x: pos.x, y: pos.y + 0.5, z: pos.z });
    const g = nextGoal(st, found, pos, want);
    const gk = g.cell ? `${g.kind}:${g.cell.x},${g.cell.y},${g.cell.z}` : g.kind;
    if (gk !== st.goalKey) caveLog(bot, "cave:goal", `${gk}${g.typeId ? " " + g.typeId : ""}${g.d != null ? " d=" + g.d.toFixed(1) : ""}`);
    st.goal = g.kind === "none" ? null : g; st.goalKey = gk; st.goalAt = now;
    if (g.kind === "none") { caveLog(bot, "cave:return", `start why=explored found=${st.found}`); st.returning = true; st.wpAt = now; return { found: false, detail: { state: "unknown", via: "cave_return" } }; }
  }
  const g = st.goal; const gk = `${g.cell.x},${g.cell.y},${g.cell.z}`;
  const ra = reachAssist(bot, owner, r, g.cell, `cave_${g.kind}`);
  if (ra === "give_up") { st.skip[gk] = true; caveLog(bot, "cave:skip", `goal_unreachable ${g.kind} ${gk}`); if (g.kind === "ore" && typeof rejectCaveOre === "function") rejectCaveOre(bot, r, st, g, now); st.goal = null; return { found: false, detail: { state: "unknown", via: st.returning ? "cave_return" : "cave_skip" } }; }
  if (g.kind === "ore") return { found: true, kind: "block", loc: g.cell, typeId: g.typeId, detail: { state: "present", via: "cave" } };
  if (ra !== "working") {
    const res = bodies.walkTo(bot, r, { x: g.cell.x + 0.5, y: g.cell.y, z: g.cell.z + 0.5 }, { now: system.currentTick });
    if (res.status === "arrived") { st.visited.add(gk); st.visitedXZ.add(`${g.cell.x},${g.cell.z}`); caveLog(bot, "cave:frontier_reached", gk); st.goal = null; }
    else if (res.status === "unavailable" || res.reason === "climb_budget") { st.skip[gk] = true; caveLog(bot, "cave:skip", `walk_unavailable ${res.reason || ""}`); st.goal = null; }
  }
  return { found: false, detail: { state: "unknown", via: "cave_walk" } };
}

// v0.5.338 (329 残件 §3・§1形A・§4): 記録に基づく液体まわりの是正。
//  §3 狩り (1618/5647/3141 の 6 run): 牛は浅い水 (深さ 1) に立ったまま出てこず、hunt:water_wait → water_switch (45 秒外す) を繰り返し、
//     リゼ自身も浅瀬で liquid:stand_escape dest=none hunt を 5 秒ごとに出し続けていた (1618 r2: 3.5 ブロック先の牛を外したまま)。
//     プレイヤーは深さ 1 の水には普通に入って叩く → 獲物も自分も「浅い水」なら水扱いしない。
//  §1形A/§4: 地下 (竪穴・坑道) の stand_escape は半径 10 の乾いた床が無く dest=none を 60 回繰り返し (1234/1618/5647)、
//     区域移動は地下でも同じ高さの 40〜72 ブロック先 (岩の中) を選んで zone_arrive が全部 timeout (left=25〜64) だった。
//     → 地下では区域移動をせず、自分で通った道 (tunnelPath) の乾いた点へ戻る。
function waterCell(dim, x, y, z) { try { const id = dim.getBlock({ x, y, z })?.typeId || ""; return /(^|:)(flowing_)?water$/.test(id); } catch { return false; } }
function shallowWaterAt(dim, loc) {
  const x = Math.floor(loc.x), z = Math.floor(loc.z); let y = Math.floor(loc.y);
  if (!waterCell(dim, x, y, z)) { if (waterCell(dim, x, y - 1, z)) y = y - 1; else return false; }
  if (waterCell(dim, x, y + 1, z)) return false; // 水面より上も水 = 深い
  if (waterCell(dim, x, y - 1, z)) return false; // 深さ 2 以上
  try { const b = dim.getBlock({ x, y: y - 1, z }); return !!b && solidOfTypeId(b.typeId) && !b.isLiquid; } catch { return false; }
}
function huntShallowOk(bot, r, pos) {
  const hunting = (typeof isHuntChase === "function" && isHuntChase(r)) || (typeof isHuntStep === "function" && isHuntStep(r));
  return hunting && shallowWaterAt(bot.dimension, pos);
}
function tunnelDryBack(bot, r, pos, accept = () => true) {
  const path = r.tunnelPath || []; const dim = bot.dimension;
  for (let i = path.length - 1, n = 0; i >= 0 && n < 40; i--, n++) {
    const p = path[i]; if (Math.hypot(p.x - pos.x, p.y - pos.y, p.z - pos.z) > 24) continue;
    const c = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    if (accept(p) && dryStandOk(dim, c.x, c.y, c.z) && !standOnLiquid(dim, { x: c.x + 0.5, y: c.y, z: c.z + 0.5 })) { try { noteFail(bot, "liquid:tunnel_back", new Error(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)} -> ${c.x},${c.y},${c.z} back=${n}`)); } catch {} return { x: c.x + 0.5, y: c.y, z: c.z + 0.5 }; }
  }
  try { noteFail(bot, "liquid:tunnel_back_none", new Error(`path=${path.length}`)); } catch {}
  return null;
}

// v0.5.339 §1 形C: 帰り道 = 実際に歩いた足跡。338 diaset で exit_hold は「最後の記録点が 15 ブロック前後離れた所」から出ていた
//   (329 記録: cand 19,53,17 / from 21,38,19)。坑道・螺旋の掘削以外 (再利用竪穴の昇降・液体退避・持ち場の移動) では帰り道が記録されず、
//   帰りは離れた点へ岩越しの直線を引いて dig_failed → hold → 打ち切りになり、1 段ずつ上る歩き (climb) に一度も入らなかった。
//   ・地下で mining leg 中 (または帰り道がある間) は、立った新しいセルを足跡として積む。同じセルへ戻ったらそこから先を切る (行き戻りを消す)。
//   ・帰る時に最後の点が 2.5 より遠ければ、足跡の中で一番近い点まで道を切り詰め、その点へは経路探索で歩く (直線の検査はしない)。
function noteBreadcrumb(bot, r) {
  if (r.tunnelExiting || r.digUp?.why === "exit_hold") return;
  const p = bot.location; const c = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
  const path = r.tunnelPath || []; const last = path[path.length - 1];
  if (last && Math.floor(last.x) === c.x && Math.floor(last.y) === c.y && Math.floor(last.z) === c.z) return;
  if (!(r.mineLeg || path.length)) return;
  if (!(typeof isUnderground === "function" && isUnderground(bot, c))) return; // 地上の歩きは積まない (積むと地上で「帰り道」を戻り始める)
  try { if (!dryStandOk(bot.dimension, c.x, c.y, c.z)) return; } catch { return; }
  for (let i = path.length - 2, n = 0; i >= 0 && n < 80; i--, n++) { const q = path[i]; if (Math.floor(q.x) === c.x && Math.floor(q.y) === c.y && Math.floor(q.z) === c.z) { path.length = i + 1; return; } }
  r.tunnelPath = path; path.push({ x: c.x + 0.5, y: c.y, z: c.z + 0.5 }); if (path.length > 400) path.shift();
  r.crumbs = (r.crumbs || 0) + 1;
}
function exitRejoin(bot, r, p) {
  const path = r.tunnelPath; const last = path[path.length - 1];
  if (dist(p, last) <= 2.5) return false;
  let bi = -1, bd = Infinity; for (let i = path.length - 1; i >= 0; i--) { const d = dist(p, path[i]); if (d < bd) { bd = d; bi = i; } }
  const dropped = path.length - 1 - bi; const to = path[bi];
  try { noteFail(bot, "tunnel:exit_rejoin", new Error(`d_last=${dist(p, last).toFixed(1)} nearest=${bd.toFixed(1)} dropped=${dropped} to=${Math.floor(to.x)},${Math.floor(to.y)},${Math.floor(to.z)}`)); } catch {}
  if (bd <= 2.5) { path.length = bi + 1; return false; } // 足跡のすぐそば: 通常の 1 段ずつへ
  if (typeof excavationMoveTo === "function") { excavationMoveTo(bot, r, to, "tunnel_rejoin"); if (r.excWalk) { r.excWalk.breadcrumb = to; r.excWalk.rejoinIndex = bi; } }
  return true;
}

// v0.5.340 LIQUID-FOOTING-ONLY: 液体からの退避は「足場が要る時」だけにする。
//   338 の記録: 狩り std は開始直後に地面より 3 低い水たまりへ落ち、退避先 (上 3 まで) が無く stand_escape dest=none を最後まで繰り返した。
//   5647 は牛を 1〜2 回叩いた後、水場で water_wait / water_switch を繰り返して終わった。狩り・原木・移動は泳いで進めばよい。
//   残す退避: (1) 採掘・竪穴・坑道・ブロック破壊の最中 (足場が無いと掘れない) (2) 溶岩 (3) 溺れかけ (頭まで水が 8 秒続く / HP が半分未満)。
const LIQUID_FOOTING_ONLY = true;
const LIQ_DROWN_MS = 8000;
function liquidEscapeNeeded(bot, r, pos, now) {
  const dim = bot.dimension; const c = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
  let lava = false; try { lava = lavaNear(dim, c) || lavaNear(dim, { x: c.x, y: c.y - 1, z: c.z }); } catch {}
  if (lava) { r.liquidWhy = "lava"; return true; }
  const footing = !!(r.mineLeg || r.tunnel || r.spiral || r.tunnelExiting || r.d2Anchor || (r.work && r.work.loc && /stone|deepslate|_ore$|ancient_debris|cobble|tuff|granite|diorite|andesite|netherrack|obsidian/.test(String(r.work.typeId || "")))); // 原木・狩り・移動は足場不要 (泳いで進む)
  // 溺れかけたら採掘の足場より呼吸を優先する。
  let head = false; try { head = cellLiquidAt(dim, c.x, c.y + 1, c.z) === true; } catch {}
  if (head) { if (!r.headWetSince) r.headWetSince = now; } else r.headWetSince = 0;
  let hpLow = false; try { const h = bot.getComponent("minecraft:health"); hpLow = h.currentValue / h.effectiveMax < 0.5; } catch {}
  if ((r.headWetSince && now - r.headWetSince >= LIQ_DROWN_MS) || (hpLow && head)) {
    r.liquidWhy = "drown";
    if (!r.drownNoteAt || now - r.drownNoteAt > 10000) { r.drownNoteAt = now; try { noteFail(bot, "liquid:drown_escape", new Error(`${c.x},${c.y},${c.z} head_ms=${r.headWetSince ? now - r.headWetSince : 0} hp_low=${hpLow}`)); } catch {} }
    return true;
  }
  if (footing) { r.liquidWhy = "footing"; return true; } if (!r.swimNoteAt || now - r.swimNoteAt > 30000) { r.swimNoteAt = now; try { noteFail(bot, "liquid:swim_through", new Error(`${c.x},${c.y},${c.z} head=${head}`)); } catch {} }
  return false;
}
// 水の中から上がる先: 泳いで上がれるので上 4〜6 も探す (std 狩り: 水たまりの底 y=59・地面 62〜63)
function findDryStandUp(dim, near, radius = 10, accept = () => true) {
  const cx = Math.floor(near.x), cy = Math.floor(near.y), cz = Math.floor(near.z);
  for (let rr = 0; rr <= radius; rr++) {
    let best = null;
    for (let dx = -rr; dx <= rr; dx++) for (let dz = -rr; dz <= rr; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== rr) continue;
      for (const dy of [4, 5, 6]) { if (accept({ x: cx + dx + 0.5, y: cy + dy, z: cz + dz + 0.5 }) && dryStandOk(dim, cx + dx, cy + dy, cz + dz)) { const d = Math.hypot(dx, dz) + dy * 0.5; if (!best || d < best.d) best = { x: cx + dx + 0.5, y: cy + dy, z: cz + dz + 0.5, d }; break; } }
    }
    if (best) return { x: best.x, y: best.y, z: best.z };
  }
  return null;
}

// 自分が掘った・通った空間 (帰り道の各点の足元〜頭上 +2、とその周り 1 マス = 螺旋の段の掘り幅)。detectCave はこれを空気として数えない
function caveOwnCells(r) {
  const set = new Set();
  for (const p of r.tunnelPath || []) { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 3; dy++) set.add(`${x + dx},${y + dy},${z + dz}`); }
  try { const shafts = [...(Array.isArray(r.knownShafts) ? r.knownShafts : [])]; if (r.spiral && Number.isFinite(r.spiral.x0)) shafts.push({ x0: r.spiral.x0, z0: r.spiral.z0, y0: r.spiral.y0, bottom: r.spiral.y0 - Math.max(0, r.spiral.k || 0) }); for (const sh of shafts) { if (!Number.isFinite(sh.x0) || !Number.isFinite(sh.y0)) continue; const bot = Math.floor(Number.isFinite(sh.bottom) ? sh.bottom : sh.y0 - 64); for (let y = bot - 1; y <= sh.y0 + 3; y++) for (let x = sh.x0 - 1; x <= sh.x0 + 3; x++) for (let z = sh.z0 - 1; z <= sh.z0 + 3; z++) set.add(`${x},${y},${z}`); } } catch {} // 螺旋の 3x3 とその周り
  return set;
}

// v0.5.341 PLAYER-MOVES: プレイヤーがやる単純な一手を共通の道具にする (主人の方針 2026-12-02)。
//  P1 埋める: 潜る・掘る途中で水/溶岩に当たったら、持っている石・土で塞いで続ける (やり直し・場所替えの前に)。
//  P2 掘って上がる: 帰り道で止まったら (exit_hold 3 秒) / 地上へ出られない (8 秒) なら、上へ階段を掘る。
//  P3 はまったら上がる: 水たまり・穴で行き先が無ければ、足元に積んで上がる (水中) か階段を掘る。
//  P4 待たない: 帰り道の hold は 30 秒待ってから諦める → 3 秒で P2 へ。狩りの水待ち (45 秒外す) は v0.5.340 で廃止済み。
const FILL_BLOCKS = ["minecraft:cobblestone", "minecraft:cobbled_deepslate", "minecraft:dirt", "minecraft:stone", "minecraft:deepslate", "minecraft:andesite", "minecraft:diorite", "minecraft:granite", "minecraft:tuff", "minecraft:netherrack", "minecraft:gravel", "minecraft:sand"]; const PILLAR_WOOD = ["minecraft:oak_planks", "minecraft:spruce_planks", "minecraft:birch_planks", "minecraft:jungle_planks", "minecraft:acacia_planks", "minecraft:dark_oak_planks", "minecraft:mangrove_planks", "minecraft:cherry_planks", "minecraft:oak_log", "minecraft:spruce_log", "minecraft:birch_log", "minecraft:jungle_log", "minecraft:acacia_log", "minecraft:dark_oak_log", "minecraft:mangrove_log", "minecraft:cherry_log"]; // v0.5.351 §1: 積んで上がる時だけ、石・土が無ければ板材・原木も使う (350c c02: 原木を持って水の底にいたのに dig_up_skip no_block)。液体を塞ぐ時は使わない (作る材料を減らさないため)
const FILL_CAP_PER_LEG = 48;
function pickFillBlock(bot, allowWood = false) { const inv = countInv(bot); return FILL_BLOCKS.find((b) => (inv[b] || 0) > 0) || (allowWood ? PILLAR_WOOD.find((b) => (inv[b] || 0) > 0) : null) || null; }
function placeFill(bot, r, c, why, allowWood = false) {
  const blk = pickFillBlock(bot, allowWood); if (!blk) return false;
  try { const b = bot.dimension.getBlock(c); if (!b) return false; if (!takeFromInv(bot, blk, 1)) return false; b.setType(blk); r.fillCount = (r.fillCount || 0) + 1; return true; } catch { return false; }
}
// c とその周り 6 方向の液体セルを、手の届く範囲で塞ぐ。体のセル (足・頭) は塞がない。1 つでも塞げば true。
function fillLiquidNear(bot, r, c, why) {
  try {
    if ((r.fillCount || 0) >= FILL_CAP_PER_LEG) { if (!r.fillCapNoted) { r.fillCapNoted = true; noteFail(bot, "liquid:fill_cap", new Error(`${why} n=${r.fillCount}`)); } return false; }
    const dim = bot.dimension, p = bot.location, f = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    const body = new Set([`${f.x},${f.y},${f.z}`, `${f.x},${f.y + 1},${f.z}`]);
    const cells = [c, ...[[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(([dx, dy, dz]) => ({ x: c.x + dx, y: c.y + dy, z: c.z + dz }))];
    if (body.has(`${c.x},${c.y},${c.z}`)) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { cells.push({ x: f.x + dx, y: f.y - 1, z: f.z + dz }); cells.push({ x: f.x, y: f.y - 1, z: f.z }); }
    let filled = 0, liquid = 0, noBlock = false;
    for (const q of cells) {
      if (body.has(`${q.x},${q.y},${q.z}`)) continue;
      if (cellLiquidAt(dim, q.x, q.y, q.z) !== true) continue; liquid++;
      if (Math.hypot(q.x + 0.5 - p.x, q.y + 0.5 - (p.y + 1.6), q.z + 0.5 - p.z) > WORK_REACH + 0.5) continue;
      if (placeFill(bot, r, q, why)) filled++; else noBlock = !pickFillBlock(bot);
    }
    if (liquid) { try { noteFail(bot, "liquid:fill", new Error(`${why} at=${c.x},${c.y},${c.z} liquid=${liquid} filled=${filled}${noBlock ? " no_block" : ""} total=${r.fillCount || 0}`)); } catch {} }
    return filled > 0;
  } catch { return false; }
}
const passableId = (id) => !!id && !solidOfTypeId(id) && !/(^|:)(flowing_)?(water|lava)$/.test(id);
function idAt(dim, c) { try { return dim.getBlock(c)?.typeId ?? null; } catch { return null; } }
// 足元に積んで 1 段上がる (水中・穴の底)。頭上が塞がっていれば先に掘る。
function pillarUpStep(bot, r, why) {
  const dim = bot.dimension, p = bot.location, f = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
  const now = Date.now(); if (now - (r.pillarAt || 0) < 450) return "digging";
  const head = { x: f.x, y: f.y + 2, z: f.z }; const hid = idAt(dim, head);
  if (hid == null) return "fail";
  if (!passableId(hid) && !/water/.test(hid)) { if (/lava/.test(hid)) return "fail"; const ok = breakForPath(bot, r, head, { via: "dig_up" }); return ok || r.lastDigHold?.why === "body_breaking" ? "digging" : "fail"; }
  const blk = pickFillBlock(bot, true); if (!blk) { try { noteFail(bot, "move:pillar_no_block", new Error(why)); } catch {} return "fail"; }
  if (!moveStepTeleport(bot, r, { x: f.x + 0.5, y: f.y + 1, z: f.z + 0.5 }, null, "pillar_up")) return "fail";
  try { bodies.relocate(bot, r); } catch {}
  if (!placeFill(bot, r, f, why, true)) return "fail";
  r.pillarAt = now;
  try { noteFail(bot, "move:pillar_up", new Error(`${why} y=${f.y}->${f.y + 1} block=${blk}`)); } catch {}
  return "step";
}
// 上へ 1 段の階段を掘る。向きは前回の向き → 目標の方角 → 残りの順。溶岩の近くは避け、水は塞ぐ。
function digUpStep(bot, r) { if (typeof tickRecoveryPillar === "function" && (r.digUp.pillar || r.digUp.forcePillar)) return tickRecoveryPillar(bot, r);
  const dim = bot.dimension, p = bot.location, f = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }; const d = r.digUp;
  if (cellLiquidAt(dim, f.x, f.y, f.z) === true || cellLiquidAt(dim, f.x, f.y - 1, f.z) === true) return d.why === "exit_hold" ? "fail" : pillarUpStep(bot, r, d.why);
  const tw = d.toward; const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => ({ dx, dz, s: (d.dir && d.dir.dx === dx && d.dir.dz === dz ? 10 : 0) + (tw ? (dx * (tw.x - p.x) + dz * (tw.z - p.z)) / (Math.hypot(tw.x - p.x, tw.z - p.z) || 1) : 0) })).sort((a, b) => b.s - a.s);
  for (const { dx, dz } of dirs) {
    if (d.badDirs && d.badDirs[`${f.x},${f.y},${f.z},${dx},${dz}`] || (typeof rejectedClimbEdge === "function" && rejectedClimbEdge(bot, r, { x:f.x+dx, y:f.y+1, z:f.z+dz }))) continue;
    const cells = [{ x: f.x, y: f.y + 2, z: f.z }, { x: f.x + dx, y: f.y + 2, z: f.z + dz }, { x: f.x + dx, y: f.y + 1, z: f.z + dz }];
    if (cells.some((c) => lavaNear(dim, c))) continue;
    let wet = false; for (const c of cells) if (cellLiquidAt(dim, c.x, c.y, c.z) === true) wet = true;
    if (wet) { if (fillLiquidNear(bot, r, cells[2], "dig_up")) return "digging"; continue; }
    const floor = { x: f.x + dx, y: f.y, z: f.z + dz }; const fid = idAt(dim, floor);
    if (fid == null) continue;
    if (!solidOfTypeId(fid)) { if (cellLiquidAt(dim, floor.x, floor.y, floor.z) === true || passableId(fid)) { if (!placeFill(bot, r, floor, "dig_up_floor")) continue; } }
    let blocked = false;
    for (const c of cells) { const id = idAt(dim, c); if (id == null) { blocked = true; break; } if (passableId(id)) continue; const ok = breakForPath(bot, r, c, { via: "dig_up" }); if (ok || r.lastDigHold?.why === "body_breaking") { d.dir = { dx, dz }; return "digging"; } blocked = true; break; }
    if (blocked) { (d.badDirs ??= {})[`${f.x},${f.y},${f.z},${dx},${dz}`] = true; continue; }
    if (d.lastStepY === f.y && d.lastStepDir && d.lastStepDir.dx === dx && d.lastStepDir.dz === dz) { d.sameY = (d.sameY || 0) + 1; if (d.sameY >= 3) { (d.badDirs ??= {})[`${f.x},${f.y},${f.z},${dx},${dz}`] = true; d.sameY = 0; d.stuckN = (d.stuckN || 0) + 1; try { noteFail(bot, "move:dig_up_stuck", new Error(`${d.why} y=${f.y} dir=${dx},${dz} n=${d.stuckN}`)); } catch {} continue; } } else d.sameY = 0; // v0.5.343 §4: 段を出しても上がれていない (341 item39-3141: n=1〜8 が同じ y=41) → この向きを外す
    d.lastStepY = f.y; d.lastStepDir = { dx, dz };
    d.dir = { dx, dz };
    const dest = { x: f.x + dx + 0.5, y: f.y + 1, z: f.z + dz + 0.5 };
    if (d.steps === 0 || d.steps % 8 === 0) { try { noteFail(bot, "move:dig_up_step", new Error(`${d.why} n=${d.steps} y=${f.y}->${f.y + 1} dir=${dx},${dz}`)); } catch {} }
    if (typeof excavationMoveTo === "function") excavationMoveTo(bot, r, dest, "dig_up");
    return "step";
  }
  // 横に階段を作れない (周りが溶岩・壊せない): 真上へ積む
  return d.forcePillar = true; return typeof tickRecoveryPillar === "function" ? tickRecoveryPillar(bot, r) : pillarUpStep(bot, r, d.why);
}
function startDigUp(bot, r, why) {
  if (r.digUp) return true;
  if (!pickFillBlock(bot, true) && !(typeof isUnderground === "function" && isUnderground(bot, { x: Math.floor(bot.location.x), y: Math.floor(bot.location.y), z: Math.floor(bot.location.z) }))) { try { noteFail(bot, "move:dig_up_skip", new Error(`${why} no_block_not_underground`)); } catch {} return false; }
  let toward = null; try { const o = r.target; if (o) toward = { x: o.x, z: o.z }; } catch {}
  r.digUp = { why, at: Date.now(), y0: Math.floor(bot.location.y), steps: 0, fails: 0, toward, mid: r.mission?.id ?? null };
  try { noteFail(bot, "move:dig_up_start", new Error(`${why} y=${Math.floor(bot.location.y)}`)); } catch {}
  return true;
}
function tickDigUp(bot, r) {
  const d = r.digUp; if (!d) return false;
  const p = bot.location, c = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }; const dim = bot.dimension;
  const under = typeof isUnderground === "function" && isUnderground(bot, c); const wet = cellLiquidAt(dim, c.x, c.y, c.z) === true;
  let headOpen = true; for (let k = 2; k <= 6; k++) { const id = idAt(dim, { x: c.x, y: c.y + k, z: c.z }); if (id == null || solidOfTypeId(id)) { headOpen = false; break; } } // 頭上 5 マスが空いている (地中判定は「固いのが 2 つ以上」なので 1 枚残りで止まらないように)
  let sideOpen = 0; for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = idAt(dim, { x: c.x + dx, y: c.y + 1, z: c.z + dz }), b2 = idAt(dim, { x: c.x + dx, y: c.y + 2, z: c.z + dz }); if (passableId(a) && passableId(b2)) sideOpen++; } // 階段の切り欠きの中 (横が 1 方向だけ開いている) ではまだ終わらない
  const liquidDone = d.why === "liquid_no_dest" && !wet && dryStandOk(dim, c.x, c.y, c.z); // v0.5.343 §4: 水から上がる目的なら、乾いた足場に立てた時点で完了
  const done = liquidDone || !under && headOpen && sideOpen >= 2 && !wet && (d.steps > 0 || c.y > d.y0) && dryStandOk(dim, c.x, c.y, c.z);
  if (done || (d.mid ?? null) !== (r.mission?.id ?? null) && d.why !== "exit_hold") { try { noteFail(bot, "move:dig_up_done", new Error(`${d.why} ${done ? "surface" : "mission_changed"} y=${d.y0}->${c.y} steps=${d.steps} ${Math.round((Date.now() - d.at) / 1000)}s`)); } catch {} r.digUp = null; return false; }
  if (Date.now() - d.at > (d.why === "liquid_no_dest" ? 30000 : 240000) || d.fails > 40) { try { noteFail(bot, "move:dig_up_give_up", new Error(`${d.why} y=${d.y0}->${c.y} steps=${d.steps} fails=${d.fails} stuck=${d.stuckN || 0} under=${under} wet=${wet} head_open=${headOpen} side_open=${sideOpen}`)); } catch {} r.digUp = null; if (d.why === "exit_hold" && typeof queueRecoveryTerminal === "function" && (r.longtask || r.mission)) queueRecoveryTerminal(r, "climb_unreachable"); return false; }
  const res = digUpStep(bot, r); if (res === "fail") d.fails++; else if (res === "step") d.fails = 0;
  r.target = { x: p.x, y: p.y, z: p.z };
  return true;
}

// ---- (GPT 追加分: 行番号ピンを保つため末尾へ移動) ----
// ---- moved block (元の 1384 行目付近) ----
// Share approach selection across mining, placement and container access.
function rememberExposedVein(bot, r, work) {
  if (!work.typeId?.includes("_ore") && work.typeId !== "minecraft:ancient_debris") return;
  try {
    const dim = bot.dimension, now = Date.now();
    const previous = r.veinDimension === dim.id ? r.veinCands || [] : [];
    const { x, y, z } = work.loc;
    const pos = { x: x + 0.5, y: y + 0.5, z: z + 0.5 };
    const read = scanObsProvider(bot);
    // Only the six faces exposed by the completed break can add candidates.
    // 0-P S4 / FOV 第2単位: method:"dug" は掘削で露出した面6近傍だけ (掘ったセルの中心から見えるものに限る。見えていない鉱石は候補にしない)
    const exposed = veinNeighbors(work.loc, work.typeId, (p) => read(p.x, p.y, p.z)).filter((candidate) =>
      canObserve(read, pos, candidate.loc, { maxDist: 32 })
    ).map((candidate) => ({ ...candidate, method: "dug", at: now }));
    for (const candidate of filterBanned(exposed, r.mBanKey, r.mBanUntil, now)) {
      try { noteSurveyObservation(dim.id, candidate.loc, candidate.typeId); } catch {}
    }
    const unbroken = previous.filter(({ loc }) => loc.x !== x || loc.y !== y || loc.z !== z);
    r.veinCands = capVeinCands(filterBanned([...unbroken, ...exposed], r.mBanKey, r.mBanUntil, now), bot.location);
    r.veinDimension = dim.id;
  } catch {}
}

function interactionStand(bot, r, loc, mode, { reach, preferred, gate, variant = "", centerY = 0.5 }) {
  const read = digBlockAt(bot);
  const blocks = new Map();
  const at = (p) => {
    const id = `${p.x},${p.y},${p.z}`;
    if (!blocks.has(id)) blocks.set(id, read(p.x, p.y, p.z));
    return blocks.get(id);
  };
  const key = `${bot.dimension.id}:${mode}:${loc.x},${loc.y},${loc.z}:${variant}`;
  const approaches = r.interactionApproaches ??= new Map();
  const state = approaches.get(key) || { failed: new Map() };
  approaches.delete(key);
  approaches.set(key, state);
  if (approaches.size > 16) approaches.delete(approaches.keys().next().value);
  const now = Date.now();
  const foot = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
  const target = { x: loc.x + 0.5, y: loc.y + centerY, z: loc.z + 0.5 };
  const standPoint = (p) => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
  const inspect = (p) => {
    const point = standPoint(p);
    if (dist(point, target) > reach) return null;
    const feet = at(p), head = at({ ...p, y: p.y + 1 }), floor = at({ ...p, y: p.y - 1 });
    if (!feet || !head || !floor?.solid || feet.solid || head.solid ||
        [feet, head, floor].some((b) => b.liquid || /lava|magma|campfire|cactus|powder_snow|fire|sweet_berry_bush/.test(b.typeId))) return null;
    if (gate) {
      try { if (!gate((x, y, z) => at({ x, y, z }), point, p)) return null; }
      catch { return null; }
    }
    const stamp = [feet.typeId, head.typeId, floor.typeId, at(loc)?.typeId];
    for (const [dx, dz] of ACCESS.DIRS) {
      const beside = at({ x: p.x + dx, y: p.y, z: p.z + dz })?.typeId;
      if (beside === "minecraft:lava" || beside === "minecraft:flowing_lava") return null;
      stamp.push(beside, at({ x: p.x + dx, y: p.y + 1, z: p.z + dz })?.typeId,
        at({ x: p.x + dx, y: p.y - 1, z: p.z + dz })?.typeId);
    }
    return { point, stamp: stamp.join("|"), id: `${p.x},${p.y},${p.z}` };
  };
  if (state.active) {
    const here = inspect(foot(state.active.point));
    if (here && here.stamp === state.active.stamp) {
      const distance = dist(bot.location, here.point);
      if (distance < state.best - 0.5) { state.best = distance; state.progress = now; }
      if (distance < 0.6 || now - state.progress < 7000) return here.point;
      state.failed.set(here.id, { stamp: here.stamp, origin: { ...bot.location } });
    }
    state.active = null;
  }
  if (state.scanAt != null && now - state.scanAt < 900) return null;
  state.scanAt = now;
  const cells = [foot(bot.location)];
  if (preferred) cells.push(foot(preferred));
  for (const dy of [1, ...ACCESS.STAND_DY]) {
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
      cells.push({ x: loc.x + dx, y: loc.y + dy, z: loc.z + dz });
    }
  }
  const score = (p) => dist(bot.location, standPoint(p)) + Math.abs(bot.location.y - p.y) * 0.5;
  const preferredCell = preferred ? foot(preferred) : null;
  const priority = (p) => preferredCell && p.x === preferredCell.x && p.y === preferredCell.y && p.z === preferredCell.z ? 0 : 1;
  cells.sort((a, b) => priority(a) - priority(b) || score(a) - score(b));
  for (const p of cells) {
    const candidate = inspect(p);
    if (!candidate) continue;
    const failed = state.failed.get(candidate.id);
    if (failed?.stamp === candidate.stamp && dist(failed.origin, bot.location) < 3) continue;
    state.active = candidate;
    state.progress = now;
    state.best = dist(bot.location, candidate.point);
    return candidate.point;
  }
  return null;
}

function miningStand(bot, r, w) {
  const via = w.gateVia || "work";
  return interactionStand(bot, r, w.loc, "dig", {
    reach: WORK_REACH + 1, preferred: w.stand, variant: `${w.typeId}:${via}:${bestPickLevel(bot)}`,
    gate: (read, point, feetCell) => evaluateDig(read, { ...point, y: point.y + 1.6 }, w.loc,
      { reach: WORK_REACH, feetCell, via })?.action === "dig",
  });
}

function containerUnloaded(bot, loc) {
  try { return !bot.dimension.getBlock({ x: loc.x, y: loc.y, z: loc.z }); } catch { return true; }
}

function containerStand(bot, r, loc) {
  return interactionStand(bot, r, loc, "container", {
    reach: WITHDRAW_RANGE,
    gate: (_read, point) => canObserve(scanObsProvider(bot), { ...point, y: point.y + 1.6 }, loc, { maxDist: WITHDRAW_RANGE + 1 }),
  });
}
// ---- moved block (元の 3668 行目付近) ----
function selectVeinTarget(bot, r, sources) {
  try {
    if (r.veinDimension && r.veinDimension !== bot.dimension.id) r.veinCands = [];
    const blockSources = sources.filter((source) => source.kind === "block");
    if (blockSources.length && r.veinCands?.length) {
      const available = [], retained = [];
      const now = Date.now();
      for (const candidate of filterBanned(r.veinCands, r.mBanKey, r.mBanUntil, now)) {
        let typeId;
        try { typeId = bot.dimension.getBlock(candidate.loc)?.typeId; } catch {}
        if (!typeId) { retained.push(candidate); continue; }
        if (!veinSameResource(typeId, candidate.typeId)) continue;
        retained.push(candidate);
        if (blockSources.some((source) => veinSameResource(source.id, typeId))) {
          available.push({ ...candidate, typeId });
        }
      }
      r.veinCands = retained;
      const candidates = r.workBan ? filterWorkBanned(available, r.workBan, now) : available;
      return veinPickNearest(candidates, bot.location);
    }
  } catch {}
  return null;
}
// ---- moved block (元の 4522 行目付近) ----
const SUPPLY_TIMEOUT = 90000;

function supplyChestCandidates(bot, r) {
  const registry = r.warehouse;
  const boxes = (registry?.stockRules || []).filter((entry) => entry.supply).flatMap((entry) => {
    const key = canonicalKeyOf(registry, entry.key);
    const [dim, coords] = key.split("|");
    const [x, y, z] = (coords || "").split(",").map(Number);
    const role = resolveRole(registry, key);
    return dim === bot.dimension.id && !["excluded", "stale"].includes(role) && [x, y, z].every(Number.isFinite)
      ? [{ dim, x, y, z }] : [];
  }).sort((a, b) => dist(bot.location, a) - dist(bot.location, b));
  const home = homeOf(bot);
  if (home?.dim === bot.dimension.id && !boxes.some((box) => box.x === home.x && box.y === home.y && box.z === home.z)) {
    const role = resolveRole(registry, warehouseKeyOf(home.dim, home.x, home.y, home.z));
    if (!["excluded", "stale"].includes(role)) boxes.push({ x: home.x, y: home.y, z: home.z, dim: home.dim });
  }
  return boxes.slice(0, 6);
}

function nearbySupplyNeeds(bot, lt, item, count, forbidden) {
  const counts = countInv(bot);
  const legs = lt.legs?.slice(lt.legIdx, lt.legIdx + 3) || [];
  const materials = {};
  let smeltInput = 0;
  for (const leg of legs) {
    if (leg.type !== "craft" && leg.type !== "smelt") continue;
    const remaining = shrinkLegToRemain(leg, countOfGroup(counts, leg.item));
    if (!remaining) continue;
    for (const [id, amount] of Object.entries(remaining.needs)) {
      materials[id] = (materials[id] || 0) + amount;
      if (leg.type === "smelt") smeltInput += amount;
    }
  }
  if (smeltInput > 0) {
    const burn = FUEL_FALLBACK.reduce((sum, [id, value]) => {
      const members = id.startsWith("group:") ? (GROUPS[id] || []) : [id];
      const reserved = members.reduce((total, member) => total + (materials[member] || 0), 0);
      return sum + Math.max(0, countOfGroup(counts, id) + (item === id ? count : 0) - reserved) * value;
    }, 0);
    if (burn < smeltInput) {
      const [coal, value] = FUEL_FALLBACK[0];
      materials[coal] = Math.max(materials[coal] || 0, countOfGroup(counts, coal)) + Math.ceil((smeltInput - burn) / value);
    }
  }
  if (legs.some((leg) => leg.type === "gather" && mineLegForLeg(leg, bot))) {
    const torch = "minecraft:torch";
    materials[torch] = Math.max(8, materials[torch] || 0);
  }
  return Object.entries(materials).flatMap(([id, amount]) => {
    const have = countOfGroup(counts, id) + (id === item ? count : 0);
    return id.startsWith("minecraft:") && amount > have && !forbidden?.includes(id)
      ? [{ item: id, remaining: Math.min(64, amount - have) }] : [];
  }).slice(0, 4);
}

function startSupplyRecovery(bot, owner, r, lt, item, count, type, forbidden) {
  if (!item?.startsWith("minecraft:") || count <= 0 || forbidden?.includes(item)) return false;
  const key = `${lt.legIdx}:${type}:${item}`;
  if (lt.supplyTried?.includes(key)) return false;
  const boxes = supplyChestCandidates(bot, r);
  if (!boxes.length) return false;
  lt.supplyTried = [...(lt.supplyTried || []), key].slice(-24);
  lt.supplyRun = { item, count, type, boxes, extras: nearbySupplyNeeds(bot, lt, item, count, forbidden), index: 0, from: { ...bot.location, dim: bot.dimension.id }, stage: "fetch", startedAt: Date.now() };
  saveLongTask(bot, r);
  say(owner, bot, `${nameOfItem(item)}を${count}個、補給用の箱から探してきます。残りの作業は覚えています。`, true);
  return true;
}

function tickSupplyRecovery(bot, owner, r, lt, ctx) {
  const run = lt.supplyRun;
  if (!run) return false;
  if (safetyDanger(ctx)) return false;
  const now = Date.now();
  if (now - run.startedAt > SUPPLY_TIMEOUT || bot.dimension.id !== run.from.dim) {
    lt.supplyRun = null;
    saveLongTask(bot, r);
    return false;
  }
  if (run.stage === "return") {
    if (dist(bot.location, run.from) > 3) {
      r.target = run.from; r.moveAct = "follow"; return true;
    }
    lt.supplyRun = null;
    saveLongTask(bot, r);
    return false;
  }
  const box = run.boxes[run.index];
  if (!box || run.count <= 0) {
    if (dist(bot.location, run.from) > 3) {
      run.stage = "return"; run.startedAt = now; saveLongTask(bot, r); return true;
    }
    lt.supplyRun = null; saveLongTask(bot, r); return false;
  }
  const center = { x: box.x + 0.5, y: box.y + 0.5, z: box.z + 0.5 };
  if (dist(bot.location, center) > WITHDRAW_RANGE) {
    const approach = containerStand(bot, r, box);
    if (approach || containerUnloaded(bot, box)) {
      r.target = approach || center;
      run.blockedSince = null;
    } else {
      r.target = { ...bot.location };
      run.blockedSince ??= now;
      if (now - run.blockedSince >= 1000) {
        run.index++;
        run.blockedSince = null;
        saveLongTask(bot, r);
      }
    }
    r.moveAct = "follow";
    return true;
  }
  const result = runWithdraw(bot, r, { from: box, item: run.item, count: run.count });
  run.count = Math.max(0, run.count - (result?.detail?.taken || 0));
  run.blockedSince = null;
  // Additional supplies may come from a box already on the route.
  for (const extra of run.extras || []) {
    if (extra.remaining <= 0 || (invOf(bot)?.emptySlotsCount ?? 0) <= (run.count > 0 ? 1 : 0)) continue;
    if (isForbiddenWorkTarget(r.sessionForbids, extra.item, dropOfWorkTarget)) continue;
    const taken = runWithdraw(bot, r, { from: box, item: extra.item, count: extra.remaining });
    extra.remaining = Math.max(0, extra.remaining - (taken?.detail?.taken || 0));
  }
  run.index++;
  saveLongTask(bot, r);
  return true;
}

function holdForMissingStock(bot, owner, r, lt, item, amount) {
  if (lt.initiative || lt.sustainToolRemake || !item) return false;
  const counts = countInv(bot);
  const have = countOfGroup(counts, lt.target);
  const missing = Math.max(1, amount - countOfGroup(counts, item));
  lt.waitForStock = { item, amount, at: Date.now() };
  r.target = { ...bot.location };
  saveLongTask(bot, r);
  say(owner, bot, `${lt.name}は${have}/${lt.amount}個です。${nameOfItem(item)}を${missing}個渡してくれたら、同じ工程から続けます。`, true);
  return true;
}
// ---- moved block (元の 7597 行目付近) ----

import { advanceExploration, discoveryReport, explorationStatus, readExplorationLog, readExplorationRequest, restoreStructureCheckpoint, retryExplorationShore, startExploration, structureCheckpoint, STRUCTURES, updateExplorationLog } from "./structure_explore.js";
import { advanceExplorationBoat, EXPLORATION_BOAT, findStructureVoyage, launchExplorationBoat, planExplorationBoat, replanExplorationLanding, returnExplorationVoyage, stopExplorationBoat } from "./structure_voyage.js";

import { planStructureRoute, portalLeg, routeStep, scanTravelPortal, structureArrival, structureBlock } from "./structure_route.js";
import { expeditionCell, expeditionRelay, gatewayCrossed, gatewaySide, radialCandidates } from "./structure_expedition.js";

import { interiorLandmark, junctionTorchSpot } from "./structure_interior.js";

const structureCell = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
const structureCellKey = (p) => Object.values(structureCell(p)).join(",");

function planStructureDetour(bot, run, goal, approach = false, portal = false, allowEdits = true) {
  const banned = run.blockedSteps ??= new Set();
  const accepts = approach ? (p) => structureArrival(bot.dimension, run.id, p, goal) : undefined;
  const nether = bot.dimension.id === "minecraft:nether";
  const opts = { banned, isSolid: solidOfTypeId, accepts, portal,
    ...(nether && !portal ? { limit: 640, radius: 48 } : {}) };
  let steps = planStructureRoute(bot.dimension, bot.location, goal, opts);
  if (!steps && (approach || run.phase === "return") && allowEdits && run.edits < 18) {
    const dig = approach && run.terrain === "deep" && bestPickLevel(bot) > 0 ? Math.min(18 - run.edits, 6) : 0;
    const bridge = nether ? Math.min(4 - run.bridges, 18 - run.edits, structureBridgeBlocks(bot)) : 0;
    if (dig > 0 || bridge > 0) steps = planStructureRoute(bot.dimension, bot.location, goal, { ...opts, dig, bridge, caveOnly: dig > 0, bankedBridge: nether });
  }
  if (!steps) return false;
  run.walkRoute = { steps, at: Date.now(), portal };
  return true;
}

const STRUCTURE_BRIDGE_BLOCKS = ["minecraft:cobblestone", "minecraft:cobbled_deepslate"];
function pickStructureBridgeBlock(bot) {
  const items = countInv(bot);
  return STRUCTURE_BRIDGE_BLOCKS.find((id) => items[id] > 0);
}
function structureBridgeBlocks(bot) {
  const items = countInv(bot);
  return STRUCTURE_BRIDGE_BLOCKS.reduce((total, id) => total + (items[id] || 0), 0);
}

function markStructureJunction(bot, owner, r, run, previous, next) {
  if (run.terrain !== "deep" || !["cave", "approach", "interior"].includes(run.phase)) return;
  if ((run.torchesPlaced || 0) >= 12) return;
  const here = bot.location;
  const marked = run.torchJunctions ??= new Set();
  const key = structureCellKey(here);
  if (marked.has(key)) return;
  const light = r.lastCtx?.x?.lightLevel;
  if (!Number.isFinite(light) || light > 7) return;
  const torches = countInv(bot)["minecraft:torch"] || 0;
  if (torches <= 0 || isForbiddenWorkTarget(r.sessionForbids, "minecraft:torch", dropOfWorkTarget)) return;
  const spot = junctionTorchSpot(bot.dimension, here, next, previous, solidOfTypeId);
  if (!spot) return;
  const gate = evaluatePlace(digBlockAt(bot), { ...here, y: here.y + 1.6 }, spot, {
    reach: WORK_REACH, feetCell: structureCell(here), selfCells: bodyCells(here),
    ownerCells: owner.dimension.id === bot.dimension.id ? bodyCells(owner.location) : [],
    itemSolid: false, via: "torch",
  });
  if (gate.action !== "place") return;
  marked.add(key);
  if (placeTorch(bot, r, { x: { lightLevel: light, torchCount: torches } }, spot)) {
    run.torchesPlaced = (run.torchesPlaced || 0) + 1;
  }
}

function advanceStructureDetour(bot, owner, r, run) {
  const route = run.walkRoute;
  let step = route?.steps[0];
  if (!step) return false;
  const fail = () => {
    run.blockedSteps.add(structureCellKey(step.target));
    run.walkRoute = null;
    r.target = { ...bot.location };
    if (run.phase === "portal") {
      run.portalState.excluded.add(structureCellKey(run.portalState.portal));
      run.portalState.portal = null;
    } else if (run.phase === "gateway") {
      if (run.gateway.portal) run.gateway.excluded.add(expeditionCell(run.gateway.portal));
      run.gateway.portal = null;
      run.gateway.throwStand = null;
    } else run.legSince = 0;
    return true;
  };
  if (Date.now() - route.at > 6000) return fail();
  if (dist(bot.location, step.target) < 0.74) {
    route.steps.shift();
    if (run.phase === "approach" || run.phase === "search" || run.phase === "cave" || run.phase === "interior") run.path.push({ ...bot.location });
    route.at = Date.now();
    step = route.steps[0];
    if (!step) { run.walkRoute = null; return false; }
    markStructureJunction(bot, owner, r, run, run.path?.at(-2), step.target);
  }
  if (run.phase === "guide" && dist(bot.location, owner.location) > 12) {
    route.at = Date.now();
    r.target = { ...bot.location };
    return true;
  }
  const to = structureCell(step.target);
  const edge = routeStep(bot.dimension, structureCell(bot.location), to, {
    dig: !!step.dig && run.edits < 18,
    caveOnly: !!step.dig && run.terrain === "deep",
    bridge: step.place ? Math.min(4 - run.bridges, structureBridgeBlocks(bot)) : 0,
    bankedBridge: !!step.place,
    portal: route.portal,
  }, solidOfTypeId);
  if (!edge) return fail();
  if (edge.dig?.length || edge.place) {
    r.target = { ...bot.location };
    if (edge.dig?.length) {
      const c = edge.dig[0];
      if (breakForPath(bot, r, c, { via: "structure_route" })) {
        run.edits++;
        route.at = Date.now();
      } else if (r.lastDigHold?.why !== "body_breaking") return fail();
    } else {
      const material = pickStructureBridgeBlock(bot);
      const c = edge.place;
      if (!material || lavaNear(bot.dimension, c) || isForbiddenWorkTarget(r.sessionForbids, material, dropOfWorkTarget)) return fail();
      const here = bot.location;
      const gate = evaluatePlace(digBlockAt(bot), { ...here, y: here.y + 1.6 }, c, {
        reach: WORK_REACH, feetCell: structureCell(here), selfCells: bodyCells(here),
        ownerCells: owner.dimension.id === bot.dimension.id ? bodyCells(owner.location) : [],
        itemSolid: true, via: "build",
      });
      if (gate.action !== "place" || !takeFromInv(bot, material, 1)) return fail();
      try { bot.dimension.getBlock(c).setType(material); } catch {
        const inv = invOf(bot);
        if (!inv || addTo(inv, material, 1) > 0) bot.dimension.spawnItem(new ItemStack(material, 1), here);
        return fail();
      }
      run.edits++;
      run.bridges++;
      route.at = Date.now();
    }
    return true;
  }
  if (!route.portal && !routeStep(bot.dimension, to, structureCell(bot.location), {}, solidOfTypeId)) return fail();
  r.target = step.target;
  r.moveAct = "follow";
  return true;
}

function structureGatewayState(bot, side, returnText) {
  const here = { ...bot.location };
  const heading = (Math.round(Math.atan2(-here.x, here.z) / (Math.PI / 4)) + 8) % 8;
  return { side, origin: here, cursor: 0, excluded: new Set(), portal: null, returnText,
    relay: { origin: here, heading, range: side === "outer" ? 115 : 36, terrain: "land", reached: [] },
    nextRelay: null, relayAt: 0 };
}

function enterStructureGateway(bot, r, gateway) {
  const sim = r.body?.sim;
  const pearl = "minecraft:ender_pearl";
  const inventory = sim && invOf(sim);
  if (!inventory || typeof sim.lookAtBlock !== "function" || typeof sim.useItemInSlot !== "function") return "unavailable";
  const slot = Array.from({ length: Math.min(inventory.size, 9) }, (_, index) => index)
    .find((index) => !inventory.getItem(index));
  // The first crossing always keeps one pearl available for the return gateway.
  const reserve = r.structureRun?.gateway?.side === "outer" ? 1 : 0;
  if (slot === undefined || (countInv(bot)[pearl] || 0) <= reserve || !takeFromInv(bot, pearl, 1)) return "unavailable";
  let handed = false;
  try {
    sim.lookAtBlock(gateway);
    inventory.setItem(slot, new ItemStack(pearl, 1));
    handed = true;
    return sim.useItemInSlot(slot) ? "thrown" : "blocked";
  } catch (err) {
    noteFail(bot, "structure:gateway", err);
    return "blocked";
  } finally {
    // Once handed over, the existing SimulatedPlayer inventory transfer returns an unused pearl.
    if (!handed) {
      const container = invOf(bot);
      if (!container || addTo(container, pearl, 1) > 0) bot.dimension.spawnItem(new ItemStack(pearl, 1), bot.location);
    }
  }
}

function tickStructureGateway(bot, player, r, run, now) {
  const state = run.gateway;
  const here = bot.location;
  const dim = bot.dimension;
  if (gatewayCrossed(state.transitFrom, here, state.side)) {
    if (state.returnText) {
      if (player.dimension.id === dim.id) {
        finishStructureExploration(player, bot, r, "ゲートウェイで中央島に戻りました。" + state.returnText);
      } else {
        const leg = portalLeg(dim.id, player.dimension.id);
        if (!leg) { finishStructureExploration(player, bot, r, state.returnText); return true; }
        r.structureRun = { ...run, gateway: null, phase: "portal", walkRoute: null, deadline: now + 150000,
          portalState: { destination: player.dimension.id, ownerOrigin: player.dimension.id,
            returnText: state.returnText, origin: { ...here }, leg, cursor: 0, excluded: new Set(), portal: null } };
      }
    } else {
      const next = startExploration(run.travelRequest, {
        dimension: dim.id, ownerId: player.id, here, owner: here, log: explorationLog(bot, r, player.id), now,
      });
      if (!next.run) { finishStructureExploration(player, bot, r, next.text); return true; }
      r.structureRun = { ...next.run, offWorld: player.dimension.id !== dim.id, crossedGateway: true, edits: 0, bridges: 0 };
      say(player, bot, "外縁島に着きました。エンドシティの探索を再開します。", true);
    }
    r.target = { ...here };
    return true;
  }
  if (now >= run.deadline || (state.transitFrom && now - state.thrownAt > 8000 && !hasItem(bot, "minecraft:ender_pearl"))) {
    finishStructureExploration(player, bot, r, (state.returnText || "") + "使えるエンドゲートウェイを通れませんでした。");
    return true;
  }
  if (state.transitFrom) {
    if (now - state.thrownAt <= 8000) return true;
    state.transitFrom = null;
    state.excluded.add(expeditionCell(state.portal));
    state.portal = null;
    state.throwStand = null;
  }
  if (state.portal && structureBlock(dim, state.portal) !== "minecraft:end_gateway") {
    state.excluded.add(expeditionCell(state.portal));
    state.portal = null;
    state.throwStand = null;
    run.walkRoute = null;
  }
  if (advanceStructureDetour(bot, player, r, run)) return true;
  if (state.portal && state.throwStand && dist(here, state.throwStand) < 1.1) {
    const result = enterStructureGateway(bot, r, state.portal);
    if (result === "unavailable") {
      finishStructureExploration(player, bot, r, (state.returnText || "") + "ゲートウェイを通るには、投げられる身体とエンダーパールが必要です。外縁島へ出るときは帰りの分を含めて2個必要です。");
      return true;
    }
    if (result === "thrown") {
      state.transitFrom = { ...here };
      state.thrownAt = now;
      r.target = { ...here };
      return true;
    }
    state.excluded.add(expeditionCell(state.portal));
    state.portal = null;
    state.throwStand = null;
  }
  if (state.nextRelay) {
    if (dist(here, state.nextRelay) <= 2 || now - state.relayAt > 13000) {
      if (dist(here, state.nextRelay) <= 2) state.relay.reached.push({ ...here });
      state.origin = { ...here };
      state.cursor = 0;
      state.nextRelay = null;
    } else {
      r.target = state.nextRelay;
      r.moveAct = "follow";
      return true;
    }
  }
  const sample = scanTravelPortal(dim, state.origin, ["minecraft:end_gateway"], state.cursor, state.excluded);
  state.cursor = sample.cursor;
  if (sample.portal) {
    const gate = sample.portal;
    const center = { x: gate.x + 0.5, y: gate.y + 0.5, z: gate.z + 0.5 };
    for (const probe of radialCandidates(center, here, [2, 3, 4])) {
      const stand = structureAccessStand(bot, probe);
      if (!stand || dist(stand, center) > 5) continue;
      const eye = { ...stand, y: stand.y + 1.62 };
      const steps = Math.ceil(dist(eye, center) * 8);
      const clear = Array.from({ length: steps }, (_, step) => {
        const t = step / steps;
        return structureBlock(dim, { x: eye.x + (center.x - eye.x) * t, y: eye.y + (center.y - eye.y) * t,
          z: eye.z + (center.z - eye.z) * t });
      }).every((id) => ["minecraft:air", "minecraft:cave_air", "minecraft:end_gateway"].includes(id));
      if (!clear || (dist(here, stand) >= 1.1 && !planStructureDetour(bot, run, stand))) continue;
      state.portal = gate;
      state.throwStand = stand;
      return true;
    }
    state.excluded.add(expeditionCell(gate));
  }
  if (sample.done) {
    state.nextRelay = expeditionRelay(state.relay, here, (point) => structureAccessStand(bot, point));
    state.relayAt = now;
    if (!state.nextRelay) finishStructureExploration(player, bot, r, (state.returnText || "") + "周囲に通れるエンドゲートウェイがありませんでした。");
  }
  r.target = { ...here };
  return true;
}

function tickStructurePortal(bot, player, r, run, now) {
  const dim = bot.dimension;
  const state = run.portalState;
  if (dim.id !== run.dimension) {
    if (dim.id !== state.leg.to) {
      finishStructureExploration(player, bot, r, "ポータルの転送先が想定と違ったので、探索を中断しました。");
      return true;
    }
    if (dim.id === state.destination) {
      if (state.returnText) {
        finishStructureExploration(player, bot, r, `ポータルを通って戻りました。${state.returnText}`);
        return true;
      }
      if (run.id === "end_city" && gatewaySide(bot.location) === "central") {
        r.structureRun = { ...run, dimension: dim.id, phase: "gateway", walkRoute: null,
          gateway: structureGatewayState(bot, "outer"), deadline: now + 540000 };
        say(player, bot, "中央島に着きました。外縁島へ通じるゲートウェイを探します。", true);
        return true;
      }
      const next = startExploration(run.travelRequest, {
        dimension: dim.id, ownerId: player.id, here: bot.location, owner: bot.location,
        log: explorationLog(bot, r, player.id), now,
      });
      if (!next.run) { finishStructureExploration(player, bot, r, next.text); return true; }
      r.structureRun = { ...next.run, offWorld: state.ownerOrigin !== dim.id, edits: 0, bridges: 0 };
      r.target = { ...bot.location };
      say(player, bot, "目的の次元に着いたので、構造物の探索を再開します。", true);
      return true;
    }
    state.leg = portalLeg(dim.id, state.destination);
    state.origin = { ...bot.location };
    state.cursor = 0;
    state.excluded.clear();
    state.portal = null;
    state.enteredAt = null;
    run.walkRoute = null;
    run.blockedSteps = new Set();
    run.dimension = dim.id;
    run.deadline = now + 150000;
  }
  if (now >= run.deadline) {
    finishStructureExploration(player, bot, r, (state.returnText || "") + "使える起動済みポータルまで到達できませんでした。");
    return true;
  }
  if (state.portal && !state.leg.ids.includes(structureBlock(dim, state.portal))) {
    state.excluded.add(structureCellKey(state.portal));
    state.portal = null;
    run.walkRoute = null;
  }
  if (!state.portal) {
    const sample = scanTravelPortal(dim, state.origin, state.leg.ids, state.cursor, state.excluded);
    state.cursor = sample.cursor;
    if (!sample.portal) {
      if (sample.done) finishStructureExploration(player, bot, r, (state.returnText || "") + "周囲に起動済みポータルが見つかりませんでした。");
      return true;
    }
    state.portal = sample.portal;
    state.enteredAt = null;
    if (!planStructureDetour(bot, run, state.portal, false, true) &&
        dist(bot.location, { ...state.portal, x: state.portal.x + 0.5, z: state.portal.z + 0.5 }) > 1.5) {
      state.excluded.add(structureCellKey(state.portal));
      state.portal = null;
      return true;
    }
  }
  if (advanceStructureDetour(bot, player, r, run)) return true;
  state.enteredAt ??= now;
  if (now - state.enteredAt > 10000) {
    state.excluded.add(structureCellKey(state.portal));
    state.portal = null;
    return true;
  }
  r.target = { x: state.portal.x + 0.5, y: state.portal.y, z: state.portal.z + 0.5 };
  r.moveAct = "follow";
  return true;
}

function returnExplorationBoatItem(bot) {
  const cont = invOf(bot);
  if (!cont || addTo(cont, EXPLORATION_BOAT, 1) > 0) {
    bot.dimension.spawnItem(new ItemStack(EXPLORATION_BOAT, 1), bot.location);
  }
}

function tryStructureVoyage(bot, r, run) {
  const dim = bot.dimension;
  const sim = r.body?.sim;
  const foot = structureCell(bot.location);
  const route = dryStandOk(dim, foot.x, foot.y, foot.z) && findStructureVoyage(dim, bot.location, run.record.found);
  run.retryShore = !route;
  if (!route) return "ボートで安全に通れる水面は見つかりませんでした。";
  if (!sim) return "今はボートに乗るための身体を使えません。";
  try {
    const inv = countInv(bot);
    const tableLeg = { type: "craft", station: "table" };
    const forbidden = recomputeForbiddenIds([], r.sessionForbids, "craft");
    const tableNearby = !inv[EXPLORATION_BOAT] && !inv["minecraft:crafting_table"] && ensureStation(bot, r, tableLeg);
    const plan = planExplorationBoat(inv, tableNearby, forbidden);
    if (plan.reason) return `${plan.reason}。岸から確認した位置を報告します。`;
    for (const leg of plan.steps) {
      if (leg.station === "table" && !ensureStation(bot, r, leg)) return "岸で作業台を使える場所がありません。";
      const outcome = executeCraftLeg(invOf(bot), leg);
      if (!outcome.ok) {
        noteFail(bot, "structure:boat_craft", new Error(JSON.stringify(outcome)));
        return "ボートを作れませんでした。岸から確認した位置を報告します。";
      }
    }
    const voyage = launchExplorationBoat({
      dim, sim, route,
      consume: () => takeFromInv(bot, EXPLORATION_BOAT, 1),
      refund: () => returnExplorationBoatItem(bot),
      noteError: (err) => noteFail(bot, "structure:boat_launch", err),
    });
    if (!voyage) {
      run.retryShore = true;
      return "ボートを安全に出せませんでした。";
    }
    r.structureBoat = voyage;
    voyage.landing = { shore: { ...bot.location }, dock: route.launch };
    run.launchShore = { ...bot.location };
    run.voyage = true;
    r.target = { ...bot.location };
    return plan.steps.length ? "海にあるようです。ボートを作ったので、水面から近くを調べます。" : "持ってきたボートで水面から近くを調べます。";
  } catch (err) {
    noteFail(bot, "structure:boat_prepare", err);
    return "ボートを準備できませんでした。岸から確認した位置を報告します。";
  } finally {
    pickUpPlacedStation(bot, r);
  }
}

function tickStructureBoat(bot, r) {
  const voyage = r.structureBoat;
  if (!voyage) return;
  const run = r.structureRun;
  const owner = run ? getPlayer(run.ownerId) : null;
  if (run && !owner) {
    run.pauseOnLanding = true;
    voyage.noMoreDives = true;
    if (voyage.dive) voyage.dive.up = true;
    else if (!voyage.returning) returnExplorationVoyage(voyage);
  }
  const result = run && (!owner || owner.dimension.id === bot.dimension.id || run.offWorld) && r.body?.sim?.id === voyage.sim.id ?
    advanceExplorationBoat(voyage, bot.dimension, system.currentTick, run.record && { id: run.id, found: run.record.found, entranceOnly: run.shipEntranceOnly }) : "interrupted";
  if (result === "scouted" && owner) {
    say(owner, bot, "船の開口部を下見しました。息を整えてから同じ口で入ります。", true);
  }
  if (["sailing", "observed", "diving", "scouted", "breathing"].includes(result)) {
    if (result === "observed") {
      run.observedFromBoat = true;
      if (run.stopAfterDive && owner) finishStructureExploration(owner, bot, r, "浮上して探索を中止しました。ボートはその場にあります。");
    }
    return;
  }
  if (result === "blocked" && !voyage.returning) {
    returnExplorationVoyage(voyage);
    return;
  }
  if (result === "blocked" && (voyage.replans ?? 0) < 3) {
    voyage.replans = (voyage.replans ?? 0) + 1;
    const here = voyage.boat.location;
    const shore = voyage.landing?.shore || run.launchShore;
    const candidates = radialCandidates({ ...here, y: bot.location.y }, shore, [5, 10, 16, 22])
      .map((p) => structureAccessStand(bot, p)).filter(Boolean);
    const unique = [...new Map(candidates.map((p) => [expeditionCell(p), p])).values()];
    if (replanExplorationLanding(voyage, bot.dimension, unique)) return;
  }
  stopExplorationBoat(voyage);
  r.structureBoat = null;
  if (!run) return;
  run.voyage = false;
  if (result !== "docked") {
    const text = "水上の経路が塞がれたか、乗船を続けられませんでした。ボートはその場に残します。";
    if (owner) finishStructureExploration(owner, bot, r, text);
    else pauseStructureExpedition(bot, r);
    return;
  }
  // The boat remains alongside the landing for reuse by the player.
  const voyageReport = run.observedFromBoat ? "ボートで現地の水面まで行き、岸に戻りました。ボートは着岸地点にあります。" :
    "水上の経路を通れなかったので岸に戻りました。ボートは着岸地点にあります。";
  if (voyage.submerged && run.record) {
    run.record = { ...run.record, reached: true, submerged: true,
      ...(voyage.surfaced ? { surfaced: voyage.surfaced } : {}),
      ...(voyage.scout ? { shipOpening: voyage.scout.opening } : {}),
      ...(voyage.entered ? { shipInside: voyage.scout.inside } : {}) };
    saveStructureDiscovery(bot, r, run.ownerId, run.record);
    run.message = discoveryReport(run);
  }
  const now = Date.now();
  run.landing = { target: voyage.landing?.shore || run.launchShore, deadline: now + 14000, report: voyageReport };
  run.deadline = now + 150000;
}


function explorationLog(bot, r, ownerId) {
  if (r.explorationLog?.ownerId === ownerId) return r.explorationLog.records;
  let records = [], checkpoint;
  try {
    const stored = JSON.parse(dp(bot, "cb_structure_log", ""));
    if (stored.v === 1 && stored.ownerId === ownerId) {
      records = readExplorationLog(stored.records);
      checkpoint = stored.checkpoint;
    }
  } catch {}
  r.explorationLog = { ownerId, records, checkpoint };
  return records;
}

function saveStructureDiscovery(bot, r, ownerId, record) {
  const records = updateExplorationLog(explorationLog(bot, r, ownerId), record);
  r.explorationLog.records = records;
  writeStructureLog(bot, r);
}

function writeStructureLog(bot, r) {
  const { ownerId, records, checkpoint } = r.explorationLog;
  dps(bot, "cb_structure_log", JSON.stringify({ v: 1, ownerId, records, checkpoint }));
}

function noteStructureCheckpoint(bot, r, force = false) {
  const run = r.structureRun;
  const here = bot.location;
  const foot = structureCell(here);
  if (!run || r.structureBoat) return;
  if (dryStandOk(bot.dimension, foot.x, foot.y, foot.z)) run.safePoint = { ...here };
  else if (!force || !run.safePoint) return;
  if (!force && Date.now() - (run.checkpointAt || 0) < 15000) return;
  const checkpoint = structureCheckpoint(run);
  if (!checkpoint) return;
  run.checkpointAt = Date.now();
  explorationLog(bot, r, run.ownerId);
  r.explorationLog.checkpoint = checkpoint;
  writeStructureLog(bot, r);
}

function pauseStructureExpedition(bot, r) {
  if (!r.structureRun || r.structureRun.paused) return;
  r.structureRun.paused = true;
  r.structureRun.walkRoute = null;
  r.target = { ...bot.location };
  r.moveAct = "stay_anchor";
  noteStructureCheckpoint(bot, r, true);
}

function tickStructureOffline(bot, r) {
  const run = r.structureRun;
  if (r.structureBoat || run.paused) return;
  if (run.landing && Date.now() < run.landing.deadline && !completeStructureLanding(bot, r)) {
    r.target = run.landing.target;
    r.moveAct = "follow";
    return;
  }
  run.pauseOnLanding = false;
  pauseStructureExpedition(bot, r);
}

function completeStructureLanding(bot, r) {
  const run = r.structureRun;
  const landing = run.landing;
  const foot = structureCell(bot.location);
  if (!landing || dist(bot.location, landing.target) > 1.4 ||
      !dryStandOk(bot.dimension, foot.x, foot.y, foot.z)) return false;
  run.landing = null;
  if (run.record) {
    const here = { ...bot.location };
    const oldPath = run.record.path || [];
    run.record = { ...run.record, landing: here, approach: here,
      path: dist(here, run.launchShore) < 4 ? oldPath : [] };
    saveStructureDiscovery(bot, r, run.ownerId, run.record);
    run.message = discoveryReport(run);
  }
  return true;
}

function structureChunkReady(dim, point) {
  try { return dim.isChunkLoaded?.(point) !== false; } catch { return false; }
}

function restoreStructureTransit(bot, ownerId, saved, now) {
  if (!saved || saved.dimension !== bot.dimension.id || !saved.here || dist(bot.location, saved.here) > 6) return null;
  const feature = STRUCTURES.get(saved.id);
  if (!feature || !["portal", "gateway"].includes(saved.phase)) return null;
  const base = { id: saved.id, label: feature.label, dimension: saved.dimension, ownerId,
    startedAt: now, phase: saved.phase, travelRequest: saved.travelRequest, edits: 0, bridges: 0 };
  const excluded = new Set(Array.isArray(saved.excluded) ? saved.excluded.filter((id) => typeof id === "string").slice(-96) : []);
  if (saved.phase === "gateway" && ["outer", "central"].includes(saved.side)) {
    const gateway = structureGatewayState(bot, saved.side, saved.returnText);
    gateway.excluded = excluded;
    return { ...base, gateway };
  }
  const leg = portalLeg(saved.dimension, saved.destination);
  if (!leg) return null;
  return { ...base, portalState: { destination: saved.destination, ownerOrigin: saved.ownerOrigin,
    returnText: saved.returnText, origin: { ...bot.location }, leg, cursor: 0, excluded, portal: null } };
}

function resumeStructureExpedition(player, bot, r, now) {
  if (r.structureRun && !r.structureRun.paused) return "今の遠征を続けています。";
  if (r.mission?.status === "active" || advisorBusy(r) || r.advisorRun || r.work) return "今の作業を終えてから再開してください。";
  explorationLog(bot, r, player.id);
  const current = r.structureRun?.ownerId === player.id ? r.structureRun : null;
  const saved = r.explorationLog.checkpoint;
  const run = current || restoreStructureTransit(bot, player.id, saved, now) || restoreStructureCheckpoint(saved, {
    here: bot.location, dimension: bot.dimension.id, ownerId: player.id, now,
  });
  if (!run || run.dimension !== bot.dimension.id) return "この場所から再開できる遠征の記録がありません。";
  if (!structureChunkReady(bot.dimension, run.target || bot.location)) {
    return "進む先がまだ読み込まれていません。読み込まれたら「続き」と頼んでください。";
  }
  run.paused = false;
  run.deadline = now + (run.range > 112 || run.phase === "gateway" ? 540000 : 150000);
  if (run.shoreDeadline) run.shoreDeadline = run.deadline;
  run.legSince = now;
  run.bestDistance = Infinity;
  run.returnBlocked = new Set();
  run.checkedOutbound = undefined;
  r.structureRun = run;
  return "保存した地点から遠征を再開します。";
}

function finishStructureExploration(player, bot, r, text) {
  const run = r.structureRun;
  if (r.structureBoat) {
    stopExplorationBoat(r.structureBoat);
    r.structureBoat = null;
  }
  r.structureRun = null;
  if (run.phase !== "guide" && r.explorationLog?.ownerId === run.ownerId && r.explorationLog.checkpoint) {
    r.explorationLog.checkpoint = undefined;
    writeStructureLog(bot, r);
  }
  r.target = { ...bot.location };
  r.moveAct = "stay_anchor";
  if (run.phase !== "guide") r.lastStructureSearch = { id: run.id, dimension: run.dimension, heading: run.heading, ownerId: run.ownerId };
  if (r.initYieldedAct) {
    const cooldowns = { ...r.initCool };
    delete cooldowns[r.initYieldedAct];
    r.initCool = cooldowns;
    r.initLastAt = 0;
    r.initYieldedAct = null;
  }
  say(player, bot, text, true);
}

function handleStructureExploration(player, bot, r, raw, now) {
  const active = r.structureRun?.ownerId === player.id;
  const request = readExplorationRequest(raw, active);
  if (!request) return false;
  if (request.kind === "resume" || (request.resume && !request.id && active && r.structureRun.paused)) {
    say(player, bot, resumeStructureExpedition(player, bot, r, now), true);
  } else if (request.kind === "pause") {
    if (r.structureBoat) {
      r.structureRun.pauseOnLanding = true;
      r.structureBoat.noMoreDives = true;
      if (r.structureBoat.dive) r.structureBoat.dive.up = true;
      else if (!r.structureBoat.returning) returnExplorationVoyage(r.structureBoat);
      say(player, bot, "先に岸へ戻ってから遠征を一時停止します。", true);
    } else {
      pauseStructureExpedition(bot, r);
      say(player, bot, "遠征を一時停止しました。「続き」で再開できます。", true);
    }
  } else if (request.kind === "stop") {
    if (r.structureBoat?.dive) {
      r.structureBoat.dive.up = true;
      r.structureBoat.noMoreDives = true;
      r.structureRun.stopAfterDive = true;
      say(player, bot, "中止します。まず水面まで浮上します。", true);
    } else finishStructureExploration(player, bot, r, "構造物の探索・案内を中止しました。");
  } else if (request.kind === "status") {
    say(player, bot, explorationStatus(active ? r.structureRun : null), true);
  } else if (request.kind === "list") {
    const records = explorationLog(bot, r, player.id).slice(-8).reverse();
    const lines = records.map(({ id, dimension, found }) =>
      `${STRUCTURES.get(id).label}（${dimension.replace("minecraft:", "")}） X ${Math.floor(found.x)}、Y ${Math.floor(found.y)}、Z ${Math.floor(found.z)}`);
    say(player, bot, lines.length ? lines.join("\n") : "構造物の発見記録はまだありません。", true);
  } else if (request.kind === "clarify") {
    say(player, bot, request.text, true);
  } else if (r.structureRun || r.advisorRun || r.returnLatch || r.work || r.tunnelExiting || advisorBusy(r)) {
    say(player, bot, "今の作業が終わってから、もう一度頼んでください。「やめて」で中止できます。", true);
  } else if (player.dimension.id !== bot.dimension.id) {
    say(player, bot, "リゼと同じ次元で探索を頼んでください。", true);
  } else if (request.kind === "search" && typeof bot.dimension.getGeneratedStructures !== "function") {
    say(player, bot, "このワールドでは構造物情報を読み取れません。対応する統合版と Beta APIs が必要です。", true);
  } else {
    const unsafe = advisorSafety(buildContext(bot, player).ctx);
    if (unsafe) {
      say(player, bot, `${unsafe}、今は探索・案内に出られません。`, true);
      return true;
    }
    const feature = request.kind === "search" && STRUCTURES.get(request.id);
    const dim = bot.dimension.id;
    if (feature && !feature.dimensions.includes(dim)) {
      const destination = feature.dimensions[0];
      const leg = portalLeg(dim, destination);
      if (leg) {
        yieldInitiativeForAdvisor(player, bot, r);
        r.structureRun = { id: feature.id, label: feature.label, dimension: dim, ownerId: player.id,
          startedAt: now, deadline: now + 150000, phase: "portal", travelRequest: request,
          edits: 0, bridges: 0, portalState: { destination, ownerOrigin: player.dimension.id,
            origin: { ...bot.location }, leg, cursor: 0, excluded: new Set(), portal: null } };
        say(player, bot, "行き先の次元へ通じる、起動済みポータルを探します。", true);
        return true;
      }
    }
    if (feature?.id === "end_city" && dim === "minecraft:the_end" && gatewaySide(bot.location) === "central") {
      yieldInitiativeForAdvisor(player, bot, r);
      r.structureRun = { id: feature.id, label: feature.label, dimension: dim, ownerId: player.id,
        startedAt: now, deadline: now + 540000, phase: "gateway", travelRequest: request,
        edits: 0, bridges: 0, gateway: structureGatewayState(bot, "outer") };
      say(player, bot, "外縁島へ通じるエンドゲートウェイを探します。", true);
      return true;
    }
    const result = startExploration(request, {
      dimension: bot.dimension.id, ownerId: player.id, here: bot.location, owner: player.location,
      log: explorationLog(bot, r, player.id), previous: r.lastStructureSearch?.ownerId === player.id ? r.lastStructureSearch : null, now,
    });
    if (result.run) {
      yieldInitiativeForAdvisor(player, bot, r);
      r.structureRun = { ...result.run, edits: 0, bridges: 0 };
    }
    say(player, bot, result.text, true);
  }
  return true;
}

function structureAccessStand(bot, point) {
  const dim = bot.dimension;
  const { x, z } = structureCell(point);
  const y = Math.floor(groundY(dim, x, z, bot.location.y, bot.location.y));
  if (dryStandOk(dim, x, y, z)) return { x: x + 0.5, y, z: z + 0.5 };
  return findDryStand(dim, { x, y, z }, 2);
}

function chooseStructureShore(bot, found, tried) {
  if (tried.size >= 8) return null;
  const here = bot.location;
  const dim = bot.dimension;
  const foot = structureCell(here);
  if (!tried.has(expeditionCell(here)) && dryStandOk(dim, foot.x, foot.y, foot.z) &&
      findStructureVoyage(dim, here, found)) return { ...here };
  const probes = new Set();
  let planned = 0;
  for (const candidate of radialCandidates(here, found, [5, 10, 16, 22])) {
    const stand = structureAccessStand(bot, candidate);
    if (!stand) continue;
    const key = expeditionCell(stand);
    if (tried.has(key) || probes.has(key) || dist(stand, here) < 2) continue;
    if (Math.hypot(stand.x - found.x, stand.z - found.z) > 24) continue;
    probes.add(key);
    if (findStructureVoyage(dim, stand, found)) return stand;
    if (++planned >= 12) break;
  }
  return null;
}

function chooseStructureCave(bot, found, tried) {
  const dim = bot.dimension;
  const here = bot.location;
  if (here.y - found.y < 4 || tried.size >= 12) return null;
  const candidates = [];
  for (const probe of radialCandidates(here, found, [5, 10, 16, 22])) {
    const cell = structureCell(probe);
    for (let depth = 2; depth <= 12; depth += 2) {
      const y = Math.floor(here.y) - depth;
      const point = { x: cell.x + 0.5, y, z: cell.z + 0.5 };
      if (tried.has(expeditionCell(point)) || !dryStandOk(dim, cell.x, y, cell.z)) continue;
      let covered = false;
      for (let up = 2; up <= 6; up++) {
        const block = structureBlock(dim, { x: cell.x, y: y + up, z: cell.z });
        if (block && solidOfTypeId(block)) { covered = true; break; }
      }
      if (covered) candidates.push(point);
    }
  }
  candidates.sort((a, b) => dist(a, found) + dist(a, here) - dist(b, found) - dist(b, here));
  for (const candidate of candidates.slice(0, 8)) {
    if (planStructureRoute(dim, here, candidate, { isSolid: solidOfTypeId })) return candidate;
  }
  return null;
}

function inspectStructureInterior(bot, run, observeOnly) {
  const dim = bot.dimension;
  const here = bot.location;
  const found = run.record.found;
  const landmark = interiorLandmark(dim, here, run.interior, run.id, found);
  if (landmark) return { landmark };
  if (observeOnly) return null;
  const checked = run.interiorChecked ??= new Set();
  checked.add(structureCellKey(here));
  if (checked.size >= 18) return null;
  const entry = run.interiorEntry;
  const within = (point) => dist(entry, point) <= 24;
  const goal = { ...found, y: here.y };
  const steps = planStructureRoute(dim, here, goal, {
    isSolid: solidOfTypeId, radius: 15, limit: 320, within, banned: run.blockedSteps,
    accepts: (point) => {
      const gap = dist(point, here);
      return gap >= 4 && gap <= 9 && !checked.has(structureCellKey(point)) &&
        structureArrival(dim, run.id, point, found);
    },
  });
  if (!steps?.length) return null;
  const target = steps.at(-1).target;
  checked.add(structureCellKey(target));
  run.walkRoute = { steps, at: Date.now(), portal: false };
  return { target };
}

function tickStructureExploration(bot, player, r, ctx) {
  const run = r.structureRun;
  if (!run || run.ownerId !== player.id) return false;
  if (advisorBusy(r) || r.advisorRun || r.returnLatch) {
    finishStructureExploration(player, bot, r, "新しい指示を受けたので、構造物の探索・案内を中断しました。");
    return false;
  }
  const unsafe = advisorSafety(ctx);
  if (run.paused) {
    r.target = { ...bot.location };
    return !unsafe;
  }
  if (run.phase === "gateway") {
    if (!unsafe) noteStructureCheckpoint(bot, r);
    if (unsafe) {
      finishStructureExploration(player, bot, r, `${unsafe}、ゲートウェイの探索を中断します。`);
      return false;
    }
    return tickStructureGateway(bot, player, r, run, Date.now());
  }
  if (run.phase === "portal") {
    if (!unsafe && run.dimension === bot.dimension.id) noteStructureCheckpoint(bot, r);
    if (unsafe) { finishStructureExploration(player, bot, r, `${unsafe}、ポータルへの移動を中断しました。${run.portalState.returnText || ""}`); return false; }
    return tickStructurePortal(bot, player, r, run, Date.now());
  }
  if (player.dimension.id !== bot.dimension.id && !run.offWorld) {
    finishStructureExploration(player, bot, r, "次元が変わったので探索・案内を中断しました。");
    return false;
  }
  if (r.structureBoat) {
    const unsafe = advisorSafety(ctx);
    if (unsafe && r.structureBoat.dive) {
      r.structureBoat.dive.up = true;
      r.structureBoat.noMoreDives = true;
      return true;
    }
    if (unsafe) finishStructureExploration(player, bot, r, `${unsafe}、水上探索を中断します。ボートはその場に残します。`);
    return !unsafe;
  }
  if (run.landing && !unsafe) {
    const landing = run.landing;
    const cell = structureCell(bot.location);
    if (dist(bot.location, landing.target) <= 1.4 && dryStandOk(bot.dimension, cell.x, cell.y, cell.z)) {
      if (completeStructureLanding(bot, r)) say(player, bot, landing.report, true);
      if (run.pauseOnLanding) {
        run.pauseOnLanding = false;
        pauseStructureExpedition(bot, r);
        return true;
      }
    } else if (Date.now() >= landing.deadline) {
      finishStructureExploration(player, bot, r, "ボートは岸の近くにありますが、上陸できる足場まで戻れませんでした。");
      return true;
    } else {
      r.target = landing.target;
      r.moveAct = "follow";
      return true;
    }
  }
  const dim = bot.dimension;
  if (run.target && !structureChunkReady(dim, run.walkRoute?.steps[0]?.target || run.target)) {
    pauseStructureExpedition(bot, r);
    say(player, bot, "進む先が読み込まれていないので停止しました。「続き」で再試行できます。", true);
    return true;
  }
  if (!unsafe) noteStructureCheckpoint(bot, r);
  if (run.walkRoute) {
    if (unsafe || Date.now() >= run.deadline) run.walkRoute = null;
    else if (advanceStructureDetour(bot, player, r, run)) return true;
  }
  const previousRecord = run.record;
  const result = advanceExploration(run, {
    now: Date.now(), here: bot.location, owner: (run.offWorld && player.dimension.id !== dim.id) || (run.crossedGateway && gatewaySide(player.location) !== "outer") ? run.origin : player.location,
    ownerId: player.id, dimension: dim, unsafe,
    reachedAt: (here, found) => structureArrival(dim, run.id, here, found),
    interiorAt: (observeOnly) => inspectStructureInterior(bot, run, observeOnly),
    detour: (goal, approach, allowEdits) => planStructureDetour(bot, run, goal, approach, false, allowEdits),
    shoreAt: (found, tried) => chooseStructureShore(bot, found, tried),
    caveAt: run.terrain === "deep" ? (found, tried) => chooseStructureCave(bot, found, tried) : undefined,
    findEye() {
      try {
        return dim.getEntities({
          type: "minecraft:eye_of_ender_signal", location: player.location, maxDistance: 16, closest: 1,
        })[0]?.location;
      } catch {
        return null;
      }
    },
    standAt(point, terrain) {
      const x = Math.floor(point.x), z = Math.floor(point.z);
      const y = groundY(dim, x, z, point.y, bot.location.y);
      if (dryStandOk(dim, x, Math.floor(y), z)) return { x: x + 0.5, y: Math.floor(y), z: z + 0.5 };
      if (terrain === "land" || terrain === "sea" || terrain === "shore") {
        for (const offset of [8, -8, 16, -16]) {
          const refY = bot.location.y + offset;
          const floorY = Math.floor(groundY(dim, x, z, refY, refY));
          if (dryStandOk(dim, x, floorY, z)) return { x: x + 0.5, y: floorY, z: z + 0.5 };
        }
      }
      if (terrain === "deep" || terrain === "cavern") {
        const knownY = Math.floor(point.y);
        if (Math.abs(knownY - bot.location.y) <= 16 && dryStandOk(dim, x, knownY, z)) {
          return { x: x + 0.5, y: knownY, z: z + 0.5 };
        }
      }
      return findDryStand(dim, { x, y, z }, 2);
    },
  });
  if (run.record && run.record !== previousRecord) {
    saveStructureDiscovery(bot, r, player.id, run.record);
  }
  if (result.launch) {
    const text = tryStructureVoyage(bot, r, run);
    if (r.structureBoat) {
      say(player, bot, text, true);
      return true;
    }
    if (run.retryShore && retryExplorationShore(run, bot.location, Date.now(), (found, tried) => chooseStructureShore(bot, found, tried))) {
      r.target = run.target;
      say(player, bot, "ここから出航できないので、別の岸を試します。", true);
      return true;
    }
    run.message += text;
  }
  if (result.pause) {
    pauseStructureExpedition(bot, r);
    say(player, bot, result.text, true);
    return true;
  }
  if (result.done) {
    const text = run.offWorld && player.dimension.id !== dim.id
      ? result.text.replace(/^戻りました。/, "移動先の出発地点に戻りました。") : result.text;
    if (run.crossedGateway && run.phase === "return" && !unsafe &&
        (player.dimension.id !== dim.id || gatewaySide(player.location) !== "outer")) {
      r.structureRun = { ...run, phase: "gateway", walkRoute: null, blockedSteps: new Set(),
        deadline: Date.now() + 150000, gateway: structureGatewayState(bot, "central",
          text.replace(/^戻りました。/, "外縁島の出発地点に戻りました。")) };
      r.target = { ...bot.location };
      return true;
    }
    const back = run.offWorld && run.phase === "return" && !unsafe && portalLeg(dim.id, player.dimension.id);
    if (back) {
      const returnText = text;
      r.structureRun = { ...run, phase: "portal", walkRoute: null, blockedSteps: new Set(), deadline: Date.now() + 150000,
        portalState: { destination: player.dimension.id, ownerOrigin: player.dimension.id, returnText,
          origin: { ...bot.location }, leg: back, cursor: 0, excluded: new Set(), portal: null } };
      r.target = { ...bot.location };
      say(player, bot, "帰るための起動済みポータルを探します。", true);
      return true;
    }
    finishStructureExploration(player, bot, r, text);
    return !unsafe;
  }
  if (!run.walkRoute && !run.landing && ["search", "shore", "cave", "approach", "return"].includes(run.phase) &&
      result.target && dist(bot.location, result.target) > 1) {
    const key = expeditionCell(result.target);
    if (run.checkedOutbound !== key) {
      run.checkedOutbound = key;
      if (!planStructureDetour(bot, run, result.target)) {
        // Let the phase select a different relay, entrance, or beach on the next brain tick.
        if (run.phase === "return" && !run.target) {
          pauseStructureExpedition(bot, r);
          say(player, bot, "合流地点まで安全に戻れる道が見つかりません。「続き」で再試行できます。", true);
          return true;
        }
        run.legSince = 0;
        r.target = { ...bot.location };
        return true;
      }
    } else {
      // A completed route may stop short of the original floating-point center.
      r.target = { ...bot.location };
      return true;
    }
  }
  r.target = run.walkRoute ? { ...bot.location } : result.target;
  r.moveAct = "follow";
  if (result.text) say(player, bot, result.text, true);
  return true;
}

function buildConflictKey(pos, item) { return `${pos.x},${pos.y},${pos.z}:${item}`; }
function newBuildConflict(bot, owner, r, plan, pos, item) {
  const key = buildConflictKey(pos, item);
  if (plan.approvedConflicts?.includes(key)) return false;
  plan.conflictReview = key;
  r.target = { ...bot.location };
  say(owner, bot, `建築先の ${pos.x}, ${pos.y}, ${pos.z} に${nameOfItem(item)}があります。「重なる所は残して建てて」でここを残して続けます。`, true);
  return true;
}

function buildProgressReport(bot, plan, state) {
  const remaining = Object.create(null);
  let pending = 0, known = 0, first;
  for (const cell of plan.cells) {
    if (cell.skipCount) continue;
    const item = cell.item || resolveMaterialItem(cell.material);
    if (!item) continue;
    const pos = { x: plan.origin.x + (cell.dx ?? cell.x ?? 0), y: plan.origin.y + (cell.dy ?? cell.y ?? 0),
      z: plan.origin.z + (cell.dz ?? cell.z ?? 0) };
    const current = bot.dimension.id === plan.dim ? idAt(bot.dimension, pos) : undefined;
    if (current === item) { known++; continue; }
    first ??= pos;
    remaining[item] = (remaining[item] || 0) + 1;
    pending++;
  }
  const materials = Object.entries(remaining).slice(0, 5).map(([id, n]) => `${nameOfItem(id)}${n}個`).join("、");
  let supply = "";
  if (pending && state) {
    for (const box of supplyChestCandidates(bot, state)) {
      try {
        const cont = bot.dimension.getBlock(box)?.getComponent("minecraft:inventory")?.container;
        const contents = countsOf(cont);
        const rule = warehouseStockOf(state.warehouse, warehouseKeyOf(box.dim, box.x, box.y, box.z));
        if (!Object.keys(remaining).some((id) => warehouseAvailable(contents[id] || 0, rule, id) > 0)) continue;
        supply = `補給できる材料は ${box.x}, ${box.y}, ${box.z} の箱にあります。`;
        break;
      } catch {}
    }
  }
  return `${plan.name}は${known}箇所を確認済み。残り${pending}箇所。${first ? `次の位置は ${first.x}, ${first.y}, ${first.z}。残りの材料は${materials}。` : ""}${supply}`;
}

function cooperativeStand(bot, player, r, delivery) {
  if (bot.dimension.id !== player.dimension.id || dist(bot.location, player.location) > 12) return null;
  try {
    const loc = player.location;
    const view = player.getViewDirection();
    const feet = structureCell(loc);
    const blocked = (dx, dz) => solidOfTypeId(structureBlock(bot.dimension, { x: feet.x + dx, y: feet.y, z: feet.z + dz }) || "minecraft:air");
    const tool = player.getComponent("minecraft:equippable")?.getEquipment(EquipmentSlot.Mainhand)?.typeId || "";
    const mining = /_pickaxe$|_shovel$/.test(tool) && !!player.getBlockFromViewDirection({ maxDistance: 4 })?.block;
    const narrow = blocked(-1, 0) && blocked(1, 0) || blocked(0, -1) && blocked(0, 1);
    if (!delivery && !narrow && !mining) return null;
    const safe = (p) => {
      const cell = structureCell(p);
      return dryStandOk(bot.dimension, cell.x, cell.y, cell.z);
    };
    for (const p of workSideSpots(loc, view)) {
      if (!safe(p)) continue;
      if (delivery && (dist(p, loc) >= DELIVER_RANGE - 0.35 || workSideSpots(p, view).filter(safe).length < 2)) continue;
      return { x: Math.floor(p.x) + 0.5, y: Math.floor(p.y), z: Math.floor(p.z) + 0.5 };
    }
    return !delivery && narrow && safe(bot.location) ? { ...bot.location } : null;
  } catch { return null; }
}

function handleWorkCoordination(player, bot, r, raw, now) {
  const request = readWorkCoordination(raw);
  if (!request) return false;
  const speak = (message) => { say(player, bot, message, true); return true; };
  const lt = r.longtask, m = r.mission, build = r.buildPlan;
  if (request.kind === "report") {
    if (build) return speak(buildProgressReport(bot, build, r));
    if (lt) {
      const leg = lt.legs[lt.legIdx];
      const have = countOfGroup(countInv(bot), lt.target);
      const wait = lt.waitForStock;
      const detail = wait ? `補充待ちの品は${nameOfItem(wait.item)}です。` :
        lt.supplyRun ? `${nameOfItem(lt.supplyRun.item)}を補給しに行っています。` :
        leg ? `次の工程は${nameOfItem(leg.item)}。` : "納品の段階です。";
      return speak(`${lt.name}は${have}/${lt.amount}個。工程${Math.min(lt.legIdx, lt.legs.length)}/${lt.legs.length}。 ${detail}`);
    }
    if (m) return speak(explainDialogTask(activeTask(r), r.dialogMoveBlocked, true));
    return speak(r.workReport || "直近の作業報告はありません。");
  }
  if (request.kind === "supply" || request.kind === "reserve") {
    let block;
    try { block = player.getBlockFromViewDirection({ maxDistance: 8 })?.block; } catch {}
    if (!block || !isContainerBlock(block.typeId)) return speak("設定したいチェストを見ながら頼んでください。");
    const { x, y, z } = block.location;
    let key = warehouseKeyOf(player.dimension.id, x, y, z);
    let registry = r.warehouse || createWarehouseRegistry();
    key = canonicalKeyOf(registry, key);
    try {
      const container = block.getComponent("minecraft:inventory")?.container;
      if (container?.size > 27 && !registry.boxes.some((box) => box.key === key && box.pairKey)) {
        return speak("ラージチェストは、倉庫メニューで両側を登録してから設定してください。");
      }
    } catch { return speak("このチェストの中身を確認できませんでした。"); }
    const role = resolveRole(registry, key);
    if (role === "excluded" || role === "stale") return speak("その箱は除外中か、再確認が必要です。");
    if (!role) {
      const registration = registerBox(registry, { key, dim: player.dimension.id, role: "source" });
      if (!registration.ok) return speak("このチェストを登録できませんでした。");
      registry = registration.reg;
    }
    let item;
    if (request.kind === "reserve") {
      const target = parseOrder(`${request.item}を1個集めて`)?.target;
      item = target?.item || target?.block || ({"鉄": "minecraft:iron_ingot"}[request.item]);
      if (request.item === "鉄") item = "minecraft:iron_ingot";
      if (!item?.startsWith("minecraft:")) return speak("残す品の名前を具体的に教えてください。");
    }
    const updated = configureWarehouseStock(registry, key, request.kind === "supply" ? { supply: true } : { item, amount: request.amount });
    if (!updated) return speak("取り置きの設定を保存できませんでした。");
    r.warehouse = updated;
    saveWarehouse(bot, r);
    return speak(item ? `このチェストに${nameOfItem(item)}を${request.amount}個残します。` : "このチェストを補給用にしました。");
  }
  if (request.kind.startsWith("build_")) {
    const review = r.buildReview;
    if (!review && build?.conflictReview && build.dim === player.dimension.id) {
      if (request.kind === "build_keep") {
        build.approvedConflicts = [...(build.approvedConflicts || []), build.conflictReview];
        build.conflictReview = null;
        r.buildProgressAt = now;
        return speak("確認した場所は残して続けます。");
      }
      if (request.kind === "build_cancel") {
        cancelMission(bot, player, r, true);
        return speak("置いた分を残して、建築を中断しました。");
      }
      return speak("作業中の建築です。ずらす場合は建築を中断して、場所を指定し直してください。");
    }
    if (!review) return false;
    if (request.kind === "build_cancel") { r.buildReview = null; return speak("建築案を取り下げました。"); }
    if (review.dim !== player.dimension.id || now - review.at > 600000 || advisorBusy(r) || r.structureRun) {
      return speak("建築案の場所か作業状況が変わりました。もう一度建築を頼んでください。");
    }
    r.buildReview = null;
    const { name, cells, gatherFirst, win } = review;
    if (request.kind === "build_shift") {
      startBuild(bot, player, r, name, cells, { ...review.origin, x: review.origin.x + request.x, z: review.origin.z + request.z }, gatherFirst, win);
    } else {
      startBuild(bot, player, r, name, cells, review.origin, gatherFirst, win,
        review.conflicts.map(({ pos, typeId }) => buildConflictKey(pos, typeId)));
    }
    return true;
  }
  if (request.kind === "pause" || request.kind === "resume") {
    if (request.kind === "pause" && (r.structureRun || r.advisorRun)) return false;
    if (!lt && !m && !build) {
      const last = r.buildResume;
      if (request.kind === "resume" && last?.dim === player.dimension.id && !r.structureRun && !r.advisorRun) {
        startBuild(bot, player, r, last.name, last.cells, last.origin, true, last.window);
        return true;
      }
      return request.kind === "resume" ? speak("再開できる作業はありません。") : false;
    }
    const hold = request.kind === "pause";
    if (lt) {
      lt.userHold = hold;
      if (!hold && lt.supplyRun) lt.supplyRun.startedAt = now;
      saveLongTask(bot, r);
    }
    if (m) { m.userHold = hold; persistMission(bot, r, true); }
    if (build) {
      build.userHold = hold;
      if (hold) r.workReport = buildProgressReport(bot, build);
      else {
        r.buildProgressAt = now;
        r.buildStallSince = now;
        r.buildGatherProgSnap = null;
        r.buildGatherHw = null;
      }
    }
    r.target = { ...bot.location };
    return speak(hold ? "進み具合を残して待ちます。「作業再開」で続けます。" : "残りの作業を確認して続けます。");
  }
  if (r.structureRun || r.advisorRun || build || lt?.keepResult || lt?.setParts || lt?.placement || (lt?.phase === "deliver")) return false;
  const task = activeTask(r);
  if (!task || !["gather", "hunt"].includes(task.kind) || player.dimension.id !== bot.dimension.id) return false;
  const current = countOfGroup(countInv(bot), task.target);
  const step = m?.steps?.find((s) => s.target === task.target && ["gather_block", "hunt_entity"].includes(s.type));
  const gathered = lt ? Math.min(current, lt.amount) : Math.min(current, step?.have || 0);
  const amount = request.kind === "amount" ? (Number.isInteger(request.amount) ? request.amount + (request.remaining ? gathered : 0) : NaN) : gathered;
  if (!Number.isInteger(amount) || amount < 0 || amount > 2304) return false;
  if (request.kind === "amount" && amount > gathered) {
    applyMissionCorrection(player, bot, r, { correctionOfMission: { type: "amount", amount } });
    return true;
  }
  if (m) cancelMission(bot, player, r, true);
  if (lt) abortLongTask(bot, null, r);
  if (!amount) return speak("作業を切り上げました。渡せる分はまだ集まっていません。");
  r.longtask = { target: task.target, name: nameOfItem(task.target), amount, legs: [], legIdx: 0,
    phase: "deliver", returnTo: "owner", startedAt: now };
  saveLongTask(bot, r);
  return speak(`作業を切り上げ、${nameOfItem(task.target)}を${amount}個持って戻ります。`);
}

// ---- 統合時の是正 (v0.5.342) ----
// 走査結果の使い回し: 3 ブロック動くたびに全走査し直すと重い (ベンチは TPS 18.5 未満の run を無効にする)。
// 見えている対象のセルは使う直前に実物の種類で確かめているので、8 ブロックまでは使い回す。
const SCAN_ANCHOR_R = 8;
// 足りない品を渡してもらう待ちは 3 分まで。主人がいない・渡さない時に、中止の代わりに無期限に止まらないようにする。
const STOCK_WAIT_MAX_MS = 180000;
// 受け渡しの待ち合わせ場所へ 15 秒着けなければ、手渡しできる距離なら渡す (待ち合わせ場所に届かない地形で止まらない)。
function meetWaitOver(r) { const now = Date.now(); if (!r.meetWaitAt || now - r.meetWaitAt > 60000) r.meetWaitAt = now; return now - r.meetWaitAt > 15000; }

// v0.5.343 §1: 深い水の底で行き先が無い時 (341 hunt-std: 水深 16 の湖の底 y=43、hunt-5647: y=56 で頭まで水 72 秒) は、真上の水面へ泳いで上がる。
//   近くの岸 (水面の高さで半径 16) が見えればそこへ、無ければ水面の点へ。記録 liquid:swim_up。
function swimUpDest(bot, dim, pos, accept = () => true, floatOnly = false) {
  const x = Math.floor(pos.x), z = Math.floor(pos.z); let y = Math.floor(pos.y);
  let top = null; for (let k = 0; k <= 32; k++) { const w = cellLiquidAt(dim, x, y + k, z); if (w === true) continue; if (w === false && k > 0 && passableId(idAt(dim, { x, y: y + k, z }))) { top = y + k; } break; }
  if (top == null) { try { noteFail(bot, "liquid:swim_up_none", new Error(`${x},${y},${z}`)); } catch {} return null; }
  let shore = null; try { if (!floatOnly) shore = findDryStand(dim, { x: pos.x, y: top, z: pos.z }, 16, accept); } catch {}
  const dest = shore || { x: x + 0.5, y: top, z: z + 0.5 };
  try { noteFail(bot, "liquid:swim_up", new Error(`${x},${y},${z} surface=${top} ${shore ? `shore=${Math.floor(shore.x)},${Math.floor(shore.y)},${Math.floor(shore.z)}` : "float"}`)); } catch {}
  return accept(dest) ? dest : null;
}
// v0.5.343 §3: 潜り始めの足元の柱 (4x4x8) に水があって、乾いた起点へずれない (2 回試した) 時は、すぐ下の段が乾いていて塞ぐ石があれば潜り始める。
//   深い所の水は、掘る時に塞ぐ (v0.5.341 P1 spiral_cell)。341 iron10-3141: 同じ場所で dive_no_dry_start → retry を 11000 tick 繰り返した。
function diveStartWetProceed(bot, r, x, y, z) {
  if ((r.diveShifts || 0) < 2) return false;
  const dim = bot.dimension;
  for (const [dx, dy, dz] of [[0, 0, 0], [0, 1, 0], [0, -1, 0], [1, 0, 0], [0, 0, 1], [1, -1, 0], [0, -1, 1], [1, -1, 1]]) if (cellLiquidAt(dim, x + dx, y + dy, z + dz) !== false) return false;
  if (typeof pickFillBlock !== "function" || !pickFillBlock(bot)) return false;
  try { noteFail(bot, "branchmine:dive_start_wet_proceed", new Error(`at=${x},${y},${z} shifts=${r.diveShifts}`)); } catch {}
  r.diveShifts = 0;
  return true;
}
// v0.5.343 §1 (5647): 討伐後の受け渡しで「渡せる物が無い」が続く時 (落とした物が拾えていない)、同じ失敗を繰り返さず、言って終える。
function deliverNothingExit(bot, owner, r, m) {
  r.deliverNothingN = (r.deliverNothingN || 0) + 1;
  if (r.deliverNothingN < 3) return false;
  r.deliverNothingN = 0;
  try { noteFail(bot, "deliver:nothing_exit", new Error(`mission=${r.mission?.order?.target || "?"}`)); } catch {}
  const hunt = !!(m && Array.isArray(m.steps) && m.steps.some((st) => st && st.type === "hunt_entity"));
  try { say(owner, bot, hunt ? "倒しましたが、落とした物を拾えていなくて、渡せる物がありません。この指示は終わりにします" : "渡せる物が手元にありません。この指示は終わりにします", true); } catch {}
  try { cancelMission(bot, owner, r, true); } catch {}
  return true;
}

// v0.5.344 §2: 区域移動の行き先を探す高さ = 今いる所の水面 (水の中なら真上へたどった最初の水でないセル)。乾いていれば今の高さ。
function zoneBaseY(dim, pos) {
  const x = Math.floor(pos.x), z = Math.floor(pos.z), y = Math.floor(pos.y);
  if (cellLiquidAt(dim, x, y, z) !== true) return y;
  for (let k = 1; k <= 32; k++) { const w = cellLiquidAt(dim, x, y + k, z); if (w === true) continue; return w === false ? y + k : y; }
  return y;
}

// v0.5.344 §3: 地下で採掘の leg (mineLeg) をしている時は、地上の区画探索より、その場の分岐掘り (ブランチマイニング) を優先する。
//   343 iron10: 地下で鉱石が見つからないと区画探索の行き先 (地上 32〜96 先) が入り、帰り道で地上へ上がってから遠くの区画へ向かい no_path で止まっていた
//   (2718: 上る 3400 + 静止 2000 tick、3141: 上る 3200 + 静止 2000、1029: 上る 3000)。プレイヤーは鉱石の高さに降りたら、そこで横に掘り進む。
function undergroundPrefersBranch(bot, r) {
  const c = { x: Math.floor(bot.location.x), y: Math.floor(bot.location.y), z: Math.floor(bot.location.z) };
  const last = r.tunnelPath?.[r.tunnelPath.length - 1]; const nearPath = last && Math.hypot(last.x - c.x, last.y - c.y, last.z - c.z) < 6; if (!r.spiral && !nearPath && !(typeof isUnderground === "function" && isUnderground(bot, c))) return false;
  const key = `${r.mineLeg?.item || "?"}@${r.mineLeg?.depth ?? "?"}`;
  if (r.branchPreferKey !== key) { r.branchPreferKey = key; try { noteFail(bot, "mission:underground_prefers_branch", new Error(`${key} y=${c.y}`)); } catch {} }
  return true;
}

// v0.5.345: 地形候補の検出と、身体がその候補へ着けたかを別々に扱う。
function cellOfLiquidEscape(p) {
  return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
}
function liquidEscapeKey(p) {
  const c = cellOfLiquidEscape(p);
  return `${c.x},${c.y},${c.z}`;
}
function liquidEscapeEnd(bot, r, escape, pos, busy, now) {
  if (!busy) return "task_ended";
  if (dist(pos, escape.dest) < 1 && (!escape.swim || typeof cellOfLiquidEscape !== "function" || liquidEscapeKey(pos) === liquidEscapeKey(escape.dest))) {
    const c = cellOfLiquidEscape(pos);
    if (!escape.float || cellLiquidAt(bot.dimension, c.x, c.y + 1, c.z) === false) return "arrived";
  }
  const reason = r.simMove?.reason;
  if (r.body?.goalKey === liquidEscapeKey(escape.dest) && ["no_path", "no_progress", "unreachable"].includes(reason)) return reason;
  return now >= escape.until ? "timeout" : null;
}
function rejectLiquidDestination(bot, r, dest, why) {
  const recovery = r.liquidRecovery;
  if (!recovery) return;
  const key = liquidEscapeKey(dest);
  recovery.rejected.add(key);
  noteFail(bot, "liquid:escape_switch", new Error(`why=${why} dest=${key} attempt=${recovery.tries}`));
}
function chooseLiquidEscape(bot, owner, r, pos, now, huntChase) {
  const dim = bot.dimension, cell = cellOfLiquidEscape(pos);
  const submerged = cellLiquidAt(dim, cell.x, cell.y + 1, cell.z) === true;
  const accept = (p) => !r.liquidRecovery.rejected.has(liquidEscapeKey(p)) && (!submerged || typeof submergedEscapeGoal !== "function" || submergedEscapeGoal(pos, p));
  const findLocal = () => findDryStand(dim, pos, 10, accept) || findDryStandUp(dim, pos, 10, accept);
  // 真上へ抜けられるときは、横への経路探しを水面まで待つ。
  const float = submerged
    ? swimUpDest(bot, dim, pos, (p) => !r.liquidRecovery.rejected.has(liquidEscapeKey(p)), true)
    : null;
  if (float) return { point: float, float: true }; if (submerged && typeof adjacentBreathingGoal === "function") { const side = adjacentBreathingGoal(dim, pos, r.liquidRecovery.rejected); if (side) return { point: side, float: true }; } const local = findLocal(); if (local) return { point: local };
  const surface = zoneBaseY(dim, pos);
  const shore = findDryStand(dim, { ...pos, y: surface }, 16, accept);
  if (shore) return { point: shore };
  if (!huntChase && !isHuntStep(r)) {
    const zone = wetZoneRelocate(bot, owner, r, pos, now, accept);
    if (zone) return { point: zone, zone: true };
  }
  const back = tunnelDryBack(bot, r, pos, accept);
  if (back) return { point: back };
  return null;
}
function finishFailedLiquidEscape(bot, owner, r, recovery) {
  noteFail(bot, "liquid:escape_exhausted", new Error(`tries=${recovery.tries} dig=${recovery.dug} head_ms=${r.headWetSince ? Date.now() - r.headWetSince : 0}`));
  if (typeof startWaterExit === "function") return startWaterExit(bot, owner, r, recovery); r.liquidRecovery = null;
  r.mineLeg = null;
  r.target = { ...bot.location };
  if (r.capStall?.kind === "liquid") r.capStall = null;
  say(owner, bot, "水や溶岩から安全に抜け出せないので、この指示は中断します", true);
  if (r.longtask) abortLongTask(bot, owner, r);
  else cancelMission(bot, owner, r, true);
  return true;
}

// 採掘中の遠距離探索を移動層に渡す前に処理する。発見済みの対象や完了・帰還指示が優先。
function prepareUndergroundMining(bot, r, step, found, directive) {
  if (!r.mineLeg || step?.type !== "gather_block" || found.found || r.tunnelExiting) return false;
  if (directive.action !== "dig" && !(directive.action === "move" && directive.target?.type === "search")) return false;
  if (!undergroundPrefersBranch(bot, r) && !r.miningRedirect && !r.oreBranchOnly) return false;
  r.target = { ...(r.excWalk?.dest || bot.location) };
  r.moveAct = "follow";
  return true;
}

// 浅い砕屑層を横に掘り続ける丸石 leg だけ、掘って見えた前面に応じて既存の螺旋を深くする。
function deepenCobbleBranch(bot, r, leg, x, y, z) {
  if (leg.item !== "group:cobble" || !Number.isFinite(leg.depth)) return false;
  if (r.cobbleBranch?.leg !== leg) r.cobbleBranch = { leg, cell: "", streak: 0, shifts: 0 };
  const state = r.cobbleBranch;
  const cell = liquidEscapeKey(bot.location);
  if (state.cell === cell || state.shifts >= 3 || y < 4) return false;
  const face = [0, 1].map((dy) => idAt(bot.dimension, { x, y: y + dy, z }));
  if (face.some((id) => id == null)) return false;
  state.cell = cell;
  const loose = /^(minecraft:)(sand|red_sand|sandstone|red_sandstone|gravel|dirt)$/;
  const have = countOfGroup(countInv(bot), leg.item);
  state.streak = have === state.have && face.every((id) => loose.test(id)) ? state.streak + 1 : 0;
  state.have = have;
  if (state.streak < 4) return false;
  const depth = Math.max(0, y - 4);
  state.depth = depth;
  r.spiral = null;
  state.streak = 0;
  state.shifts++;
  r.target = { ...bot.location };
  noteFail(bot, "branchmine:cobble_stratum", new Error(`y=${y} depth=${depth} have=${have} face=${face.join("+")} shift=${state.shifts}`));
  return true;
}

function cobbleBranchDepth(r, leg) {
  return r.cobbleBranch?.leg === leg ? r.cobbleBranch.depth ?? null : null;
}

function caveOwnsMiningMove(bot, r) {
  const cave = r.cave;
  if (!r.caveReturnMove || !cave || !r.mineLeg || r.mission?.status !== "active" || cave.mission !== (r.mission.id ?? null)) return false;
  if (cave.returning && r.tunnelPath?.length && !cave.exitDeferredNoted) {
    cave.exitDeferredNoted = true;
    noteFail(bot, "tunnel:exit_deferred", new Error(`why=cave_return path=${r.tunnelPath.length}`));
  }
  return true;
}

// v0.5.346: 飛ばさず、実在庫から装備を用意して同じ工程に戻る。
function longTaskPickReady(bot, r, leg) {
  if (leg?.type !== "gather") return true;
  const level = Math.max(requiredLevelFor(leg.item), requiredPickLevel(leg.via || ""));
  if (!level || bestPickLevel(bot) >= level) return true;
  r.toolNeed = { reqLv: level, item: leg.item, at: Date.now() };
  r.work = null;
  r.target = { ...bot.location };
  noteFail(bot, "longtask:pick_prerequisite", new Error(`item=${leg.item} required=${level}`));
  return false;
}

function completedGatherLeg(bot, r, task) {
  const leg = task.legs[task.legIdx];
  if (!leg || !["gather", "hunt"].includes(leg.type)) return true;
  const have = countOfGroup(countInv(bot), leg.item);
  const need = leg.need || 1;
  if (have >= need) return true;
  noteFail(bot, "longtask:leg_retry_inventory", new Error(`leg=${task.legIdx} item=${leg.item} have=${have} need=${need}`));
  return false;
}

// 水面に出るまで横方向の目標に釣られて沈まないようにする。
function submergedEscapeGoal(pos, dest) {
  return dest.y >= pos.y && dest.y - pos.y <= 1.5 && Math.hypot(dest.x - pos.x, dest.z - pos.z) <= 2;
}

function startWaterExit(bot, owner, r, recovery) {
  r.excWalk = null; if (r.digUp?.why !== "liquid_no_dest") r.digUp = null; try { r.body?.sim?.stopMoving(); if (r.body) r.body.walk = null; } catch {} r.waterExit = { at: Date.now(), dim: bot.dimension.id, rejected: recovery.rejected, attempts: 0, origin: recovery.origin || { ...bot.location }, cause: recovery.cause || r.liquidWhy, toward: recovery.toward || r.target };
  r.liquidRecovery = null;
  if (r.capStall?.kind === "liquid") r.capStall = null;
  return tickWaterExit(bot, owner, r, Date.now());
}

function tickWaterExit(bot, owner, r, now) {
  const state = r.waterExit;
  const pos = bot.location;
  const dim = bot.dimension;
  if (state.dim !== dim.id) {
    r.waterExit = null;
    r.liquidEscape = null;
    return false;
  }
  const c = cellOfLiquidEscape(pos);
  if (typeof recoveryFooting === "function" ? recoveryFooting(dim, c) && (!r.body?.sim || r.body.sim.isOnGround === true) : dryStandOk(dim, c.x, c.y, c.z)) {
    r.waterExit = null;
    r.liquidEscape = null;
    r.waterExitOutcome = { at: now, dim: dim.id, task: r.longtask || r.mission };
    noteFail(bot, "liquid:recovery_resume", new Error(`kind=transit_or_recovered cause=${state.cause || "-"} attempts=${state.attempts}`)); if (typeof queueRecoveryTerminal === "function") queueRecoveryTerminal(r, "resume");
    return false;
  }
  const active = r.liquidEscape;
  if (active) {
    const end = liquidEscapeEnd(bot, r, active, pos, true, now);
    if (!end) return true;
    state.rejected.add(liquidEscapeKey(active.dest)); if (typeof queueRecoveryTerminal === "function") noteFail(bot, "liquid:recovery_result", new Error(`${end} dest=${liquidEscapeKey(active.dest)} at=${liquidEscapeKey(pos)}`));
    r.liquidEscape = null;
  }
  if (now - state.at < 16000 && state.attempts < 4) {
    let dest = (state.cause === "drown" && typeof adjacentBreathingGoal === "function" && adjacentBreathingGoal(dim, pos, state.rejected)) || (typeof recoveryTransitGoal === "function" && recoveryTransitGoal(bot,r,pos,state)) || (typeof recoverySwimGoal === "function" && recoverySwimGoal(bot, pos, state.rejected)) || (state.cause === "drown" && typeof waterBendGoal === "function" && waterBendGoal(dim, pos, state.rejected)) || waterExitNeighbor(dim, pos, state.rejected); if (dest && typeof liftRecoveryDest === "function") { const lifted = liftRecoveryDest(bot, dim, dest, state); if (lifted !== dest) { noteFail(bot, "liquid:recovery_dest_lifted", new Error(`from=${liquidEscapeKey(dest)} to=${lifted ? liquidEscapeKey(lifted) : "none"}`)); } if (!lifted) { state.rejected.add(liquidEscapeKey(dest)); } dest = lifted; }
    if (dest) {
      state.attempts++;
      r.liquidEscape = { dest, swim: true, until: Math.min(now + (dest.y - pos.y >= 2 ? 6500 : 3400), state.at + 16000) };
      r.simMove = null;
      noteFail(bot, "liquid:recovery_move", new Error(`attempt=${state.attempts} dest=${liquidEscapeKey(dest)}`));
      return true;
    }
  }
  noteFail(bot, "liquid:recovery_stop", new Error(`attempts=${state.attempts} kind=${state.origin && dist(pos,state.origin) >= 2 ? "moved_without_bank" : "immobile"} cause=${state.cause || "-"} reason=no_safe_exit`));
  r.waterExit = null;
  r.waterExitOutcome = { at: now, dim: dim.id, task: null };
  if (typeof queueRecoveryTerminal === "function") { queueRecoveryTerminal(r, "no_safe_exit"); return false; } say(owner, bot, "水から出られる道を確認できませんでした。ここで作業を中断します", true);
  if (r.longtask) abortLongTask(bot, owner, r);
  else if (r.mission) cancelMission(bot, owner, r, true);
  r.mineLeg = null;
  // 次の通常判断に移り、帰還不能なら別の合流地点を選ぶ。
  return false;
}

function waterExitNeighbor(dim, pos, rejected) {
  const c = cellOfLiquidEscape(pos);
  for (const [dx, dz] of [[1,0], [-1,0], [0,1], [0,-1]]) {
    const x = c.x + dx, z = c.z + dz;
    for (const y of [c.y + 1, c.y]) {
      const dest = { x: x + 0.5, y, z: z + 0.5 };
      if (rejected.has(liquidEscapeKey(dest))) continue;
      const foot = idAt(dim, { x, y, z }), head = idAt(dim, { x, y: y + 1, z });
      if (!foot || !head || /lava/.test(foot + head)) continue;
      if (y > c.y) {
        const above = idAt(dim, { ...c, y: c.y + 2 });
        if (!passableId(above) && !/water/.test(above || "")) continue;
      }
      if ((/water/.test(foot) || dryStandOk(dim, x, y, z)) &&
          (passableId(head) || /water/.test(head))) return dest;
    }
  }
  return null;
}

function redirectFailedReturn(bot, owner, r) {
  r.returnDetourMoving = false;
  const outcome = r.waterExitOutcome;
  if (!outcome || outcome.dim !== bot.dimension.id || Date.now() - outcome.at > 120000) {
    r.waterExitOutcome = null;
    return false;
  }
  const currentTask = r.longtask || r.mission;
  if (outcome.task && currentTask && outcome.task !== currentTask) return false;
  const step = r.mission?.steps?.[r.mission.currentStep];
  const returning = r.longtask?.phase === "deliver" || ["return", "deliver"].includes(step?.type) || r.returnLatch ||
    (!currentTask && !r.work && owner?.dimension?.id === bot.dimension.id);
  if (!returning) return false;
  if (outcome.detour) {
    const arrived = dist(bot.location, outcome.detour) <= 1;
    const reachedOwner = owner?.dimension?.id === bot.dimension.id && dist(bot.location, owner.location) <= DELIVER_RANGE;
    if (arrived && reachedOwner) { r.waterExitOutcome = null; return false; }
    if (arrived || Date.now() >= outcome.until || moveFailedFor(r, outcome.detour)) {
      noteFail(bot, "liquid:return_unreachable", new Error(arrived ? "alternate_reached" : "alternate_failed"));
      if (typeof queueRecoveryTerminal === "function") { queueRecoveryTerminal(r, "return_unreachable"); r.waterExitOutcome = null; return false; } say(owner, bot, "元の帰還点へ行けません。今いる場所まで迎えに来てください", true);
      if (r.longtask) abortLongTask(bot, owner, r);
      else if (r.mission) cancelMission(bot, owner, r, true);
      r.returnLatch = null;
      r.waterExitOutcome = null;
      return false;
    }
    r.target = outcome.detour;
    r.returnDetourMoving = true;
    return true;
  }
  if (!moveFailedFor(r, r.target) || r.simMove.reason !== "unreachable") return false;
  const failed = liquidEscapeKey(r.target);
  const accept = (point) => liquidEscapeKey(point) !== failed && dist(point, bot.location) > 1;
  const nearOwner = owner?.dimension?.id === bot.dimension.id &&
    findDryStand(bot.dimension, owner.location, 4, (p) => accept(p) && dist(p, owner.location) <= DELIVER_RANGE);
  const point = nearOwner || findDryStand(bot.dimension, bot.location, 8, accept);
  if (typeof returnDetourCapped === "function" && returnDetourCapped(bot, r)) return false; outcome.detour = point || { ...bot.location };
  outcome.until = Date.now() + 12000;
  r.simMove = null;
  noteFail(bot, "liquid:return_detour", new Error(`from=${failed} dest=${point ? liquidEscapeKey(point) : "none"}`));
  return redirectFailedReturn(bot, owner, r);
}

function moveFailedFor(r, goal) {
  return goal && r.body?.goalKey === liquidEscapeKey(goal) &&
    ["no_path", "no_progress", "unreachable", "climb_budget"].includes(r.simMove?.reason);
}

// 採掘工程内で同深度の遠距離移動に失敗した時だけ、方角を掘進へ渡す。
function miningNavigation(r) {
  const key = r.longtask?.legs?.[r.longtask.legIdx] || r.mission;
  if (!key || !r.mineLeg) return null;
  if (r.mineNavigation?.key !== key) r.mineNavigation = { key, exits: 0, caves: 0 };
  return r.mineNavigation;
}

function countMiningExit(r) {
  const nav = miningNavigation(r);
  if (nav) nav.exits++;
}
function recordCaveEntry(r) {
  const nav = miningNavigation(r);
  if (nav) nav.caves++;
}
function caveSurveySpent(bot, r) {
  const nav = miningNavigation(r);
  if (!nav || nav.caves < 2 || r.cave && r.cave.mission === (r.mission?.id ?? null)) return false;
  if (!nav.caveNoted) {
    nav.caveNoted = true;
    noteFail(bot, "cave:survey_cap", new Error(`visits=${nav.caves} item=${r.mineLeg.item}`));
  }
  r.cave = null;
  return true;
}

function redirectMiningSearch(bot, r, step, found, directive) {
  r.miningRedirect = false;
  if (step?.type !== "gather_block" || found.found || directive.action !== "move" || directive.target?.type !== "search") return;
  if (!r.mineLeg || !r.target || !sameDepthMiningGoal(bot, r.target)) return;
  const nav = miningNavigation(r);
  if (!nav || (nav.exits < 2 && !moveFailedFor(r, r.target))) return;
  setMiningHeading(bot, r, nav);
}

function sameDepthMiningGoal(bot, goal) {
  const pos = bot.location;
  return Math.abs(pos.y - goal.y) <= 2 && Math.hypot(pos.x - goal.x, pos.z - goal.z) >= 8 &&
    isUnderground(bot, cellOfLiquidEscape(pos));
}

function setMiningHeading(bot, r, nav) {
  const key = liquidEscapeKey(r.target);
  if (!r.mineDir || nav.goal !== key) {
    const x = r.target.x - bot.location.x, z = r.target.z - bot.location.z;
    r.mineDir = Math.abs(x) >= Math.abs(z) ? { x: Math.sign(x), z: 0 } : { x: 0, z: Math.sign(z) };
    nav.goal = key;
    noteFail(bot, "branchmine:search_heading", new Error(`goal=${key} exits=${nav.exits}`));
  }
  nav.depthLeg = r.mineLeg;
  nav.depth = Math.floor(bot.location.y);
  r.spiral = null;
  r.miningRedirect = true;
  r.tunnelExiting = false;
  r.tunnelExitHold = null;
}

function redirectMiningExit(bot, r) {
  const step = r.mission?.steps?.[r.mission.currentStep];
  if (r.mission?.status !== "active" || step?.type !== "gather_block" || !r.target) return false;
  const nav = miningNavigation(r);
  if (!nav || (nav.exits < 2 && !moveFailedFor(r, r.target))) return false;
  if (!sameDepthMiningGoal(bot, r.target)) return false;
  setMiningHeading(bot, r, nav);
  // 次の採掘判断まで、帰還先の上書きと同じ遠方の経路再発行を止める。
  r.target = { ...bot.location };
  return true;
}

function sampleMiningFace(bot, owner, r, leg, depth) {
  if (requiredLevelFor(leg.item) < 2 || !Number.isFinite(depth) || Math.abs(bot.location.y - depth) > 2) return false;
  const have = countOfGroup(countInv(bot), leg.item);
  if (r.branchFace?.leg !== leg) r.branchFace = { leg, have, broken: 0, relocations: 0 };
  const face = r.branchFace;
  face.sampling = true;
  const minBreaks = typeof miningFaceWindow === "function" ? miningFaceWindow(face, have) : 48; if (face.broken < minBreaks) return false;
  const gained = Math.max(0, have - face.have);
  const lowYield = typeof miningFaceWindow === "function" ? gained === 0 : gained * 48 < face.broken * 2;
  noteFail(bot, "branchmine:face_yield", new Error(`item=${leg.item} broken=${face.broken} gained=${gained} relocate=${lowYield && face.relocations < 4} window=${minBreaks} basis=${minBreaks === 24 ? "empty" : "yield"}`));
  face.broken = 0;
  face.have = have;
  if (!lowYield || face.relocations >= 4) return false;
  face.relocations++;
  face.sampling = false;
  const direction = r.mineDir;
  r.mineDir = face.relocations % 2 ? { x: direction.z, z: -direction.x } : { x: -direction.z, z: direction.x };
  r.resteerGuard = null;
  r.work = null;
  r.target = { ...bot.location };
  return true;
}

function abandonWoodWork(bot, r, work, why) {
  const target = work.main || work;
  if (!isTrunkType(target.typeId) && !/_leaves$/.test(target.typeId || "")) return false;
  if (!r.workBan) r.workBan = createWorkBanState();
  recordWorkBan(r.workBan, target.loc, target.typeId, Date.now());
  r.mTargetLoc = null;
  r.mTargetKey = "";
  r.mLock = null;
  r.work = null;
  r.workChain = null;
  r.workHoldLeg = null;
  r.target = { ...bot.location };
  r.reachWatch = null;
  r.reachAct = null;
  noteFail(bot, "work:wood_reselect", new Error(`why=${why} at=${liquidEscapeKey(target.loc)}`));
  return true;
}

function resolveWoodHold(bot, owner, r, work) {
  const target = work.main || work;
  if (!isTrunkType(target.typeId) && !/_leaves$/.test(target.typeId || "")) return false;
  const pos = bot.location;
  const high = target.loc.y - pos.y >= 3.5;
  const blocked = moveFailedFor(r, r.target);
  const key = liquidEscapeKey(target.loc);
  const action = r.reachAct?.key === key;
  if (!high && !blocked && !action) return false;
  const now = Date.now();
  if (!r.woodApproach || r.woodApproach.key !== key) r.woodApproach = { key, at: now };
  if (now - r.woodApproach.at >= 15000 || (blocked && !high && !action)) return abandonWoodWork(bot, r, work, "approach_failed");
  if (!action && r.reachWatch?.key !== key) {
    const distance = dist(pos, { x: target.loc.x + 0.5, y: target.loc.y + 0.5, z: target.loc.z + 0.5 });
    r.reachWatch = { key, best: distance, at: now - 15000, tries: 0 };
    noteFail(bot, "work:wood_access", new Error(`dy=${(target.loc.y - pos.y).toFixed(1)} at=${key}`));
  }
  const res = reachAssist(bot, owner, r, target.loc, "wood", true);
  if (res === "give_up") return abandonWoodWork(bot, r, work, "reach_give_up");
  if (res !== "working") return false;
  r.woodReachMove = r.reachAct?.kind === "walk";
  r.target = r.woodReachMove ? r.reachAct.dest : { ...bot.location };
  return true;
}

function redirectClimb(bot, r, walk) {
  if (r.work && abandonWoodWork(bot, r, r.work, "climb_budget")) return true; if (typeof beginClimbDetour === "function" && beginClimbDetour(bot, r, walk)) return true;
  if (walk.reason === "tunnel_return") {
    r.tunnelExiting = false;
    r.tunnelExitHold = null;
    if (startDigUp(bot, r, "exit_hold")) return true;
  }
  if (r.mineLeg && retryMineLeg(bot, r, r.mineLeg, "climb_budget")) return true;
  r.target = { ...bot.location };
  noteFail(bot, "move:climb_replan", new Error(walk.reason));
  return true;
}

function rejectCaveOre(bot, r, cave, goal, now) {
  if (!r.workBan) r.workBan = createWorkBanState();
  recordWorkBan(r.workBan, goal.cell, goal.typeId, now, 300000);
  pruneWorkBans(r.workBan, now);
  if (r.mTargetLoc && liquidEscapeKey(r.mTargetLoc) === liquidEscapeKey(goal.cell)) {
    r.mTargetLoc = null;
    r.mTargetKey = "";
    r.mLock = null;
  }
  cave.oreRouteFailures = (cave.oreRouteFailures || 0) + 1;
  if (cave.oreRouteFailures >= 2) {
    cave.returning = true;
    cave.wpAt = now;
    caveLog(bot, "cave:return", `start why=ore_route_cap found=${cave.found} path=${cave.path.length}`);
  }
}

// 退避層の結果は通常の判断ループで一度だけ確定する。
function queueRecoveryTerminal(r, reason) {
  r.recoveryTerminal = { reason, mission: r.mission, task: r.longtask };
}

function consumeRecoveryTerminal(bot, owner, r) {
  const result = r.recoveryTerminal;
  if (!result) return false;
  r.recoveryTerminal = null;
  if (result.mission !== r.mission || result.task !== r.longtask) return false;
  r.excWalk = null;
  r.tunnelExiting = false;
  r.moveAct = null;
  if (result.reason === "resume") {
    r.liquidSince = null;
    r.headWetSince = 0; r.target = null; r.simMove = null; r.excavationMove = null;
  } else {
    if (r.longtask) abortLongTask(bot, owner, r);
    if (r.mission) cancelMission(bot, owner, r, true);
    r.returnLatch = null;
    r.mineLeg = null; r.tunnelPath = []; r.tunnelExitHold = null; r.liquidEscape = null; r.liquidRecovery = null; r.excavationMove = null;
    r.work = null;
    r.digUp = null;
    r.target = null;
    const text = result.reason === "return_unreachable" ? "帰還できず中断しました" : result.reason === "climb_unreachable" ? "坑道を上がれず中断しました" : "水から上がれず中断しました";
    r.recoveryStatus = { text, until: Date.now() + 30000 };
    say(owner, bot, text, true);
  }
  noteFail(bot, "mission:recovery_terminal", new Error(`reason=${result.reason} task=${!!result.task} mission=${!!result.mission}`));
  return true;
}

// 体・頭・支持面の実測で復帰を判断する。隣接水は足場の成立に影響しない。
function recoveryFooting(dim, c) {
  const floor = { ...c, y: c.y - 1 };
  const below = idAt(dim, floor);
  return !!below && solidOfTypeId(below) && cellLiquidAt(dim, floor.x, floor.y, floor.z) === false &&
    passableId(idAt(dim, c)) && passableId(idAt(dim, { ...c, y: c.y + 1 }));
}

function recoverySwimGoal(bot, pos, rejected) {
  const dim = bot.dimension;
  const c = cellOfLiquidEscape(pos);
  for (const y of [c.y + 1, c.y]) {
    for (const [dx, dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const p = { x:c.x+dx, y, z:c.z+dz };
      const dest = { x:p.x+0.5, y, z:p.z+0.5 };
      if (rejected.has(liquidEscapeKey(dest)) || !recoveryFooting(dim, p)) continue;
      const above = idAt(dim, { ...c, y:c.y+2 });
      if (y === c.y || passableId(above) || /water/.test(above || "")) return dest;
    }
  }
  let highest = null;
  for (let dy = 1; dy <= 8; dy++) {
    const p = { x:c.x, y:c.y+dy, z:c.z };
    const foot = idAt(dim, p), head = idAt(dim, { ...p, y:p.y+1 });
    if ((!passableId(foot) && !/water/.test(foot || "")) || (!passableId(head) && !/water/.test(head || ""))) break;
    if (Math.abs(p.y - pos.y) < 1) continue;
    const dest = { x:p.x+0.5, y:p.y, z:p.z+0.5 };
    if (!rejected.has(liquidEscapeKey(dest))) highest = dest;
    if (passableId(foot) && passableId(head)) break;
  }
  return highest;
}

function tickOreLegBudget(bot, owner, r, task, terminalOnly = false) {
  if (task.userHold || task.waitForStock || task.supplyRun || task.phase === "deliver") return false;
  const leg = task.legs[task.legIdx];
  if (leg?.type !== "gather" || !Number.isFinite(leg.depth) || requiredLevelFor(leg.item) < 2) return false;
  if (r.oreBudgetTask !== task) {
    r.oreBudgetTask = task;
    r.oreBudgets = new WeakMap();
  }
  let budget = r.oreBudgets.get(leg);
  const tick = system.currentTick;
  const have = countOfGroup(countInv(bot), leg.item);
  if (!budget || have > budget.have) {
    budget = { have, tick, stage: 0 };
    r.oreBudgets.set(leg, budget);
  }
  const elapsed = tick - budget.tick;
  r.oreBranchOnly = budget.stage > 0;
  if (elapsed >= 20000) {
    noteFail(bot, "branchmine:leg_no_yield_stop", new Error(`item=${leg.item} have=${have} ticks=${elapsed}`));
    abortLongTask(bot, owner, r);
    if (r.mission) cancelMission(bot, owner, r, true);
    r.cave = null;
    r.work = null;
    r.excWalk = null;
    r.digUp = null;
    r.tunnelExiting = false;
    r.target = null;
    say(owner, bot, "採掘場所を変えても必要な鉱石が増えなかったため、中断します", true);
    return true;
  }
  const switchAt = budget.stage === 0 ? 9000 : 15000;
  if (terminalOnly || budget.stage >= 2 || elapsed < switchAt) return false;
  budget.stage++;
  r.oreBranchOnly = true;
  r.cave = null;
  r.tunnelExiting = false;
  r.tunnelExitHold = null;
  r.tunnel = null;
  r.work = null;
  r.mTargetLoc = null;
  r.mTargetKey = "";
  r.mLock = null;
  if (!r.mineLeg) cancelMission(bot, owner, r, true);
  if (budget.stage === 2) {
    const dir = r.mineDir;
    if (dir) r.mineDir = { x:dir.z, z:-dir.x };
    r.branchFace = null;
  }
  noteFail(bot, "branchmine:leg_no_yield_switch", new Error(`item=${leg.item} have=${have} ticks=${elapsed} stage=${budget.stage}`));
  return false;
}

function miningFaceWindow(face, have) {
  // 346: 収量が観測された区間は48個の観測窓を維持し、空振りだけ早く見切る。
  return have > face.have ? 48 : 24;
}

function beginClimbDetour(bot, r, walk) {
  if (!["tunnel_return", "tunnel_rejoin", "dig_up", "branch_advance", "surface_exit"].includes(walk.reason)) return false;
  const c = cellOfLiquidEscape(bot.location);
  const leg = r.longtask?.legs?.[r.longtask.legIdx] || r.mineLeg || r.mission;
  const previous = r.climbDetour;
  const detour = previous?.dim === bot.dimension.id && previous.leg === leg ? previous : { dim: bot.dimension.id, leg, origin:c, edges:new Set(), failures:0 };
  r.climbDetour = detour;
  const from = cellOfLiquidEscape(walk.origin || c);
  const edge = liquidEscapeKey(from) + ">" + liquidEscapeKey(walk.dest);
  if (!detour.edges.has(edge)) detour.failures++;
  detour.edges.add(edge);
  r.tunnelExiting = false;
  r.tunnelExitHold = null;
  r.spiral = null; r.cave = null; r.caveReturnMove = false; r.work = null;
  r.target = { ...bot.location }; if (walk.reason !== "dig_up") { r.tunnelPath = []; r.tunnel = null; r.d2Anchor = null; }
  if (!r.digUp && !startDigUp(bot, r, "exit_hold")) { if (r.longtask || r.mission) queueRecoveryTerminal(r, "climb_unreachable"); return true; }
  r.digUp.why = "exit_hold"; if (detour.failures >= 4) r.digUp.forcePillar = true;
  noteFail(bot, "move:climb_detour", new Error(`reason=${walk.reason} rejected=${detour.edges.size} next=${r.digUp.forcePillar ? "pillar" : "stair"}`));
  return true;

}

function holdBranchForClimbDetour(bot, r) {
  if (r.recoveryTerminal?.reason === "climb_unreachable") return true;
  if (r.digUp && r.climbDetour?.dim === bot.dimension.id && dist(r.climbDetour.origin, bot.location) < 5) return true;
  return false;
}

function rejectedClimbEdge(bot, r, dest) {
  return r.climbDetour?.dim === bot.dimension.id && dist(r.climbDetour.origin, bot.location) < 5 &&
    r.climbDetour.edges.has(liquidEscapeKey(cellOfLiquidEscape(bot.location)) + ">" + liquidEscapeKey(dest));
}

function stalledWoodApproach(bot, r, w, wh, now) {
  const current = w.main || w;
  if (!isTrunkType(current.typeId) || !["approach", "out_of_reach", "dig_first_unbreakable"].includes(wh.lastWhy)) return false;
  const pos = bot.location;
  const distance = r.target ? dist(pos, r.target) : Infinity;
  const goal = r.target ? liquidEscapeKey(r.target) : null;
  if (!wh.woodProgress || wh.woodProgress.goal !== goal || distance + 0.35 < wh.woodProgress.best) {
    wh.woodProgress = { goal, best: distance, at: now };
    return false;
  }
  if (now - wh.woodProgress.at < 8000) return false;
  return abandonWoodWork(bot, r, w, "approach_no_progress");
}

// ---- moved block: v0.5.348 復路の実着地と工程への引き渡し ----
function isRecoveryAscent(reason, origin, dest) {
  return ["tunnel_return", "tunnel_rejoin", "dig_up", "surface_exit"].includes(reason) ||
    (reason === "branch_advance" && dest.y > origin.y + 0.5);
}

function finishRecoveryWalk(bot, r, walk) {
  if (walk.breadcrumb && r.tunnelPath) {
    if (walk.rejoinIndex != null && r.tunnelPath[walk.rejoinIndex] === walk.breadcrumb) r.tunnelPath.length = walk.rejoinIndex;
    else if (r.tunnelPath.at(-1) === walk.breadcrumb) r.tunnelPath.pop();
  }
  const returning = walk.reason === "tunnel_return" || walk.reason === "tunnel_rejoin";
  if (returning) r.exitSteps = (r.exitSteps || 0) + 1;
  if (!walk.origin || bot.location.y - walk.origin.y <= 0.5 || !isRecoveryAscent(walk.reason, walk.origin, walk.dest)) return;
  if (returning) r.exitClimbs = (r.exitClimbs || 0) + 1;
  if (walk.reason === "dig_up" && r.digUp) r.digUp.steps++;
  const stats = r.recoveryClimbs ??= {};
  stats[walk.reason] = (stats[walk.reason] || 0) + 1;
  noteFail(bot, "move:climb_landed", new Error(`via=${walk.reason} steps=${stats[walk.reason]} y=${Math.floor(walk.origin.y)}->${Math.floor(bot.location.y)}`));
}

function tickRecoveryPillar(bot, r) {
  const d = r.digUp;
  const dim = bot.dimension;
  const sim = r.body?.sim;
  if (!sim || typeof sim.jump !== "function") return "fail";
  const p = d.pillar;
  if (p) {
    const pos = sim.location;
    const sameColumn = Math.floor(pos.x) === p.cell.x && Math.floor(pos.z) === p.cell.z;
    if (!sameColumn || system.currentTick - p.tick > 24) { d.pillar = null; d.fails++; return "fail"; }
    if (!p.placed && pos.y >= p.cell.y + 1) {
      p.placed = placeRecoverySupport(bot, r, p.cell);
      if (!p.placed) { d.pillar = null; d.fails++; return "fail"; }
    }
    if (p.placed && sim.isOnGround === true && Math.floor(pos.y) === p.cell.y + 1 &&
        recoveryFooting(dim, cellOfLiquidEscape(pos))) {
      d.pillar = null;
      d.fails = 0;
      d.steps++;
      const stats = r.recoveryClimbs ??= {};
      stats.pillar = (stats.pillar || 0) + 1;
      noteFail(bot, "move:climb_landed", new Error(`via=pillar steps=${stats.pillar} y=${p.cell.y}->${Math.floor(pos.y)}`));
      return "step";
    }
    return "digging";
  }
  if (sim.isOnGround !== true) return "fail";
  const cell = cellOfLiquidEscape(sim.location);
  const head = { ...cell, y: cell.y + 2 };
  const id = idAt(dim, head);
  if (!id || !recoveryFooting(dim, cell) || lavaNear(dim, head) || !pickFillBlock(bot)) return "fail";
  if (!passableId(id)) {
    if (cellLiquidAt(dim, head.x, head.y, head.z) !== false) return "fail";
    return breakForPath(bot, r, head, { via:"dig_up" }) || r.lastDigHold?.why === "body_breaking" ? "digging" : "fail";
  }
  try { sim.stopMoving(); if (sim.jump() === false) return "fail"; }
  catch { return "fail"; }
  d.pillar = { cell, tick: system.currentTick, placed: false };
  return "digging";
}

function recordLegConsumption(bot, lt, used, work) {
  for (let i = lt.legIdx + 1; i < lt.legs.length; i++) {
    const pending = lt.legs[i];
    if (pending.peakHeld == null) continue;
    const n = countOfGroup(used, pending.item);
    if (!n) continue;
    pending.knownUsed = (pending.knownUsed || 0) + n;
    noteFail(bot, "longtask:leg_consumed", new Error(`item=${pending.item} count=${n} by=${work.type}:${work.item}`));
  }
}

function approachStationSite(bot, r, leg) {
  if (leg.station !== "table" || !hasItem(bot,"minecraft:crafting_table")) return false;
  const dim = bot.dimension;
  const pos = bot.location;
  const state = r.stationApproach?.leg === leg && r.stationApproach.dim === dim.id ? r.stationApproach :
    (r.stationApproach = { leg, dim:dim.id, rejected:new Set(), goal:null });
  if (state.goal) {
    if (dist(pos,state.goal) <= 0.7 || moveFailedFor(r,state.goal) || Date.now() - state.started >= 12000) {
      state.rejected.add(liquidEscapeKey(state.goal));
      state.goal = null;
    } else { r.target = state.goal; return true; }
  }
  if (state.rejected.size >= 3) return false;
  const from = cellOfLiquidEscape(pos);
  const neighbors = [[1,0],[-1,0],[0,1],[0,-1]];
  for (const radius of [1,2,3]) for (const [dx,dz] of neighbors) for (const dy of [0,1,-1]) {
    const c = { x:from.x+radius*dx, y:from.y+dy, z:from.z+radius*dz };
    const goal = { x:c.x+0.5, y:c.y, z:c.z+0.5 };
    if (state.rejected.has(liquidEscapeKey(goal)) || !recoveryFooting(dim,c) || lavaNear(dim,c)) continue;
    if (!neighbors.some(([sx,sz]) => idAt(dim,{ x:c.x+sx, y:c.y, z:c.z+sz }) === "minecraft:air" &&
        recoveryFooting(dim,{ x:c.x+sx, y:c.y, z:c.z+sz }))) continue;
    state.goal = goal;
    state.started = Date.now();
    noteFail(bot,"craft:station_approach",new Error(`table=held dest=${liquidEscapeKey(goal)} tries=${state.rejected.size+1}`));
    r.target = goal;
    return true;
  }
  return false;
}

function placeRecoverySupport(bot, r, cell) {
  const dim = bot.dimension;
  let block;
  try { block = dim.getBlock(cell); } catch { return false; }
  const item = pickFillBlock(bot);
  if (!item || block?.typeId !== "minecraft:air" || structureGuard(dim,cell) || !takeFromInv(bot,item,1)) return false;
  try {
    block.setType(item);
    if (idAt(dim,cell) === item) { r.fillCount = (r.fillCount || 0) + 1; return true; }
  } catch {}
  try { const rest = addTo(invOf(bot),item,1); if (rest > 0) dim.spawnItem(new ItemStack(item,rest),bot.location); } catch {}
  noteFail(bot,"move:pillar_place_failed",new Error(liquidEscapeKey(cell)));
  return false;
}

function recoveryTransitGoal(bot, r, pos, state) {
  if (!state.toward || state.cause === "lava" || state.cause === "drown") return null;
  const dim = bot.dimension;
  const c = cellOfLiquidEscape(pos);
  const head = idAt(dim,{ ...c, y:c.y+1 });
  if (!passableId(head)) return null;
  // At the surface, prefer a verified bank toward the interrupted target.
  let best = null;
  let score = Infinity;
  for (const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]) for (const dy of [0,1]) {
    const q = { x:c.x+dx, y:c.y+dy, z:c.z+dz };
    const goal = { x:q.x+0.5, y:q.y, z:q.z+0.5 };
    if (!recoveryFooting(dim,q) || lavaNear(dim,q) || state.rejected.has(liquidEscapeKey(goal))) continue;
    const d = Math.hypot(state.toward.x-goal.x,state.toward.z-goal.z);
    if (d < score) { score = d; best = goal; }
  }
  if (best) return best;
  const toward = state.toward;
  const currentDistance = Math.hypot(toward.x-pos.x,toward.z-pos.z);
  for (const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
    const q = { x:c.x+dx, y:c.y, z:c.z+dz };
    const goal = { x:q.x+0.5, y:q.y, z:q.z+0.5 };
    const d = Math.hypot(toward.x-goal.x,toward.z-goal.z);
    if (d >= currentDistance || d >= score || state.rejected.has(liquidEscapeKey(goal)) ||
        !/water/.test(idAt(dim,q) || "") || !passableId(idAt(dim,{ ...q, y:q.y+1 })) || lavaNear(dim,q)) continue;
    score = d;
    best = goal;
  }
  return best;
}

function huntItemIds(entity) {
  const ids = new Set();
  for (const entry of Object.values(SOURCING)) {
    for (const source of entry.sources || []) {
      if (source.kind === "entity" && source.id === entity && source.dropItem &&
          source.dropItem !== "minecraft:egg") ids.add(source.dropItem);
    }
  }
  return [...ids];
}

function huntRecovered(m, step, counts) {
  if (step?.type !== "hunt_entity" || m.order.legsOnly) return null;
  const loot = m.huntLoot ??= { baseline: { ...counts }, ids: huntItemIds(step.target), kills: 0, sites: [] };
  return loot.ids.reduce((n, id) => n + Math.max(0, (counts[id] || 0) - (loot.baseline[id] || 0)), 0);
}

function noteHuntLootDeath(r, dead) {
  const loot = r.mission?.huntLoot;
  if (!loot) return;
  loot.kills++;
  loot.ids = [...new Set([...loot.ids, ...huntItemIds(dead.typeId)])];
  try { loot.sites.push({ pos: { ...dead.location }, dim: dead.dimension.id }); } catch {}
  if (loot.sites.length > 8) loot.sites.shift();
  loot.deadline = Date.now() + 20000;
  loot.sawDrop = false;
}

function tickHuntPickup(bot, owner, r, m, step, obs, scan, ctx) {
  const loot = m.huntLoot;
  if (step?.type !== "hunt_entity" || !loot?.deadline || obs.huntRecovered >= step.need) return false;
  const sites = loot.sites.filter(s => s.dim === bot.dimension.id);
  const site = sites[sites.length - 1];
  const pos = bot.location;
  const item = sites.length && nearestMissionItem(scan?.items, e => {
    const type = itemTypeOf(e);
    return (!loot.ids.length || loot.ids.includes(type)) &&
      !m.order.constraints.forbiddenTargets.includes(type) &&
      sites.some(s => dist(e.location, s.pos) <= 6) && entityVisible(bot, e) &&
      !(r.takeBan && isTakeBanned(r.takeBan, e.id, type, Date.now()));
  }, r, pos);
  if (item) {
    const type = itemTypeOf(item);
    if (!loot.ids.length && type) loot.ids.push(type);
    loot.sawDrop = true;
    if (dist(pos, item.location) < 1.9) {
      pickupItemEntity(bot, owner, item, ctx);
      if (invOf(bot) && huntRecovered(m, step, countInv(bot)) >= step.need) return true;
      r.target = { ...pos };
    } else {
      r.target = huntPickupApproach(bot, r, m, item.location, 1.8);
    }
  } else if (site) {
    r.target = dist(pos, site.pos) > 1.4 ? huntPickupApproach(bot, r, m, site.pos, 2.5) : { ...pos };
  }
  if (Date.now() >= loot.deadline) {
    if (loot.kills >= step.need) {
      const reason = loot.sawDrop ? "observed_not_recovered" : "drop_not_observed";
      noteFail(bot, "hunt:recovery_stop", new Error(`reason=${reason} have=${obs.huntRecovered} need=${step.need}`));
      say(owner, bot, loot.sawDrop ? "獲物は倒しましたが、落とし物を必要な数まで回収できず中断しました" :
        "獲物は倒しましたが、落とし物を見つけられず中断しました", true);
      cancelMission(bot, owner, r, true);
      r.target = null;
      return true;
    }
    loot.deadline = 0;
    return false;
  }
  r.moveAct = "follow";
  if (r.huntPickupLogged !== loot.deadline) {
    r.huntPickupLogged = loot.deadline;
    persistMission(bot, r, true);
    noteFail(bot, "hunt:recovery_start", new Error(`kills=${loot.kills} have=${obs.huntRecovered} visible=${!!item} site_dist=${site ? dist(pos,site.pos).toFixed(1) : "-"}`));
  }
  persistMission(bot, r);
  return true;
}

function retryHuntReturn(bot, owner, r) {
  const m = r.mission;
  if (m?.order?.kind !== "hunt" || m.suspendReason !== "cannot_return") return null;
  const step = m.steps[m.currentStep];
  if (!["return", "deliver"].includes(step?.type)) return null;
  const rp = huntReturnPoint(bot, owner, m);
  const dim = bot.dimension;
  const count = m.huntReturnRetries || 0;
  if (rp && count < 2) {
    const used = m.huntReturnTried ??= [];
    const point = findDryStand(dim, rp, 4, p => dist(p, rp) <= 3.2 &&
      dist(p, bot.location) > 1 && !used.includes(liquidEscapeKey(p)) &&
      (!r.target || liquidEscapeKey(p) !== liquidEscapeKey(r.target)));
    if (point) {
      used.push(liquidEscapeKey(point));
      m.huntReturnRetries = count + 1;
      m.huntReturnGoal = { ...point, dim: dim.id };
      step.stallObs = 0;
      step.routeFrozenObs = 0;
      m.status = "active";
      m.suspendReason = null;
      m.suspendWaitSince = null;
      r.suspendNotified = false;
      r.simMove = null;
      noteFail(bot, "hunt:return_retry", new Error(`attempt=${m.huntReturnRetries} dest=${liquidEscapeKey(point)}`));
      persistMission(bot, r, true);
      return "hunt_retry";
    }
  }
  noteFail(bot, "hunt:return_stop", new Error(`attempts=${count}`));
  say(owner, bot, "獲物は回収しましたが、届け先へ戻れなかったため中断しました", true);
  cancelMission(bot, owner, r, true);
  r.target = null;
  return "hunt_stopped";
}

function adjacentBreathingGoal(dim, pos, rejected) {
  const c = cellOfLiquidEscape(pos);
  for (const dy of [1,0]) {
    for (const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const p = { x:c.x+dx, y:c.y+dy, z:c.z+dz };
      const head = { ...p, y:p.y+1 };
      const currentExit = idAt(dim, { ...c, y:p.y+1 });
      const foot = idAt(dim,p);
      if (rejected.has(liquidEscapeKey(p)) || lavaNear(dim,p) ||
          !(passableId(currentExit) || /water/.test(currentExit || "")) ||
          !(passableId(foot) || /water/.test(foot || "")) ||
          !passableId(idAt(dim,head)) || cellLiquidAt(dim,head.x,head.y,head.z) !== false) continue;
      return { x:p.x+.5, y:p.y, z:p.z+.5 };
    }
  }
  return null;
}

function tickToolPreparationDeadline(bot, owner, r, task) {
  const prep = task.toolPrepWatch;
  if (!prep) return false;
  if (bestPickLevel(bot) >= prep.level) { delete task.toolPrepWatch; saveLongTask(bot,r); return false; }
  if (task.userHold || task.waitForStock || Date.now() - prep.at < 180000) return false;
  noteFail(bot, "longtask:tool_prep_timeout", new Error(`item=${prep.item} leg=${task.legIdx}`));
  say(owner, bot, `${nameOfItem(prep.item)}を用意できなかったため、作業を中断しました`, true);
  return abortLongTask(bot, owner, r);
}

function depositHuntLoot(bot, owner, r, m) {
  const before = countInv(bot);
  r.justDeposited = false;
  execArrive(bot, owner, { act:"deposit" }, r.lastCtx || {}, null);
  if (!r.justDeposited) return;
  const after = countInv(bot);
  const loot = m.huntLoot;
  loot.delivered = (loot.delivered || 0) + loot.ids.reduce((n,id) => n + Math.max(0,(before[id] || 0)-(after[id] || 0)),0);
  if (loot.delivered >= m.order.amount) { r.deliveredFlag = true; r.deliverFail = false; }
  persistMission(bot, r, true);
}

function huntPickupApproach(bot, r, m, goal, range) {
  const dim = bot.dimension;
  const key = liquidEscapeKey(goal);
  if (r.huntPickupRoute?.mission !== m || r.huntPickupRoute?.key !== key ||
      r.huntPickupRoute?.dim !== dim.id) {
    r.huntPickupRoute = { mission:m, key, dim:dim.id, alternate:null, rejected:new Set() };
  }
  const route = r.huntPickupRoute;
  const current = route.alternate || goal;
  if (route.exhausted || !moveFailedFor(r,current)) return { ...current };
  route.rejected.add(liquidEscapeKey(current));
  if (route.rejected.size <= 2) {
    const next = findDryStand(dim, goal, 3, p => dist(p,goal) <= range &&
      dist(p,bot.location) > .5 && !route.rejected.has(liquidEscapeKey(p)));
    if (next) {
      route.alternate = next;
      noteFail(bot,"hunt:pickup_approach",new Error(`from=${key} dest=${liquidEscapeKey(route.alternate)}`));
      return route.alternate;
    }
  }
  // Preserve the normal failure state until the existing recovery deadline.
  route.exhausted = true;
  return { ...current };
}

function huntReturnPoint(bot, owner, m) {
  if (m.order.returnTo === "home") {
    const home = homeOf(bot);
    if (home?.dim === bot.dimension.id) return returnPoint(bot,owner,m);
  }
  if (owner?.dimension?.id === bot.dimension.id) return returnPoint(bot,owner,m);
  return null;
}

function currentHuntReturnGoal(bot, owner, m) {
  const goal = m?.huntReturnGoal;
  if (!goal) return null;
  const rp = huntReturnPoint(bot,owner,m);
  if (rp && (!goal.dim || goal.dim === bot.dimension.id) && dist(goal,rp) <= 3.2) return goal;
  m.huntReturnGoal = null;
  return null;
}

// Try a one-cell swim around a corner only after the nearby direct exits fail.
function waterBendGoal(dim, pos, rejected) {
  const here = cellOfLiquidEscape(pos);
  const wetOrAir = id => typeof id === "string" && (passableId(id) || /water/.test(id));
  for (const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
    const cell = { x:here.x+dx, y:here.y, z:here.z+dz };
    if (rejected.has(liquidEscapeKey(cell)) || lavaNear(dim,cell) ||
        !/water/.test(idAt(dim,cell) || "") ||
        !wetOrAir(idAt(dim,{ ...cell,y:cell.y+1 }))) continue;
    const exit = adjacentBreathingGoal(dim,cell,rejected);
    if (exit && liquidEscapeKey(exit) !== liquidEscapeKey(here)) {
      return { x:cell.x+.5,y:cell.y,z:cell.z+.5 };
    }
  }
  return null;
}

// ---- v0.5.351 ----
// §1-2: 水から出る時の移動先は、着いて立てる所に限る。水のセル (水面より下) が選ばれたら、その真上の水面の点へ持ち上げる。
//   350c c02: 復帰の目的地が 21,62 → 21,61 → 21,60 と水の中を下へ選び直し、どれも timeout で no_safe_exit。
function liftRecoveryDest(bot, dim, dest, state) {
  const c = { x: Math.floor(dest.x), y: Math.floor(dest.y), z: Math.floor(dest.z) };
  if (cellLiquidAt(dim, c.x, c.y, c.z) !== true) return dest;
  const top = zoneBaseY(dim, dest);
  if (!(top > c.y)) return null;
  const up = { x: c.x + 0.5, y: top, z: c.z + 0.5 };
  if (state?.rejected?.has?.(liquidEscapeKey(up))) return null;
  return up;
}
// §1-3: 帰還の迂回を 2 分に 3 回までにする。超えたら迂回をやめ、理由を記録して従来の終端 (中止・迎えの依頼) へ渡す。
//   350c c02: return_unreachable ×16 と return_detour ×16 を交互に繰り返した。
function returnDetourCapped(bot, r) {
  const now = Date.now(); const st = r.returnDetourCap && now - r.returnDetourCap.at < 120000 ? r.returnDetourCap : (r.returnDetourCap = { at: now, n: 0 });
  st.n++;
  if (st.n <= 3) return false;
  try { noteFail(bot, "liquid:return_detour_cap", new Error(`n=${st.n}`)); } catch {}
  r.waterExitOutcome = null; r.returnDetourMoving = false;
  return true;
}
// §2/§4: 帰り道 (tunnel exit / 掘り上がり) の最中でも、長期タスクの今の工程が「その場で済む作業」(作る・焼く) なら長期タスクを進める。
//   350 b08/b09/c05/c06 (鉄10標準): 石のツルハシが壊れ、作り直しの工程 (作業台を手持ち、丸石・棒もあり) に入ったのに、
//   帰り道の間は tickLongTask が呼ばれず、地上へ 48 ブロック掘り上がる途中で上限 (19,600 tick) を迎えた。準備の時計 (180 秒) は再投入で戻ってはいなかった。
//   作業が済んで次の工程が採掘に戻ったら、帰り道を止めてその場から続ける。記録 longtask:leg_during_exit / tunnel:exit_cancel。
function ltRunDuringExit(bot, owner, r, ctx) {
  const lt = r.longtask; const leg = lt?.legs?.[lt.legIdx];
  if (!leg || !(leg.type === "craft" || leg.type === "smelt")) return false;
  const station = leg.type === "smelt" ? "minecraft:furnace" : leg.station === "table" ? "minecraft:crafting_table" : null;
  if (station && !hasItem(bot, station)) return false;
  const before = lt.legIdx;
  try { noteFail(bot, "longtask:leg_during_exit", new Error(`leg=${before} ${leg.type}:${leg.item} y=${Math.floor(bot.location.y)}`)); } catch {}
  const consumed = tickLongTask(bot, owner, r, ctx);
  if (r.longtask && r.longtask.legIdx > before) {
    const next = r.longtask.legs?.[r.longtask.legIdx];
    if (next && (next.type === "gather" || next.type === "hunt")) { r.tunnelExiting = false; if (r.digUp?.why === "exit_hold") r.digUp = null; try { noteFail(bot, "tunnel:exit_cancel", new Error(`why=leg_resumed next=${next.item}`)); } catch {} }
  }
  return consumed;
}
