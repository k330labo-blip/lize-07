import { VERSION } from "../BP/scripts/config.js";
import { pickPortalSite, isStandable } from "../BP/scripts/lize_core/catalog.js";
import { scanLandmarkRays, scanRayFanSlice } from "../BP/scripts/lize_nav/los.js";
import { classifyEntityKind, isHostileType, isNeutralType, isAnimalType } from "../BP/scripts/lize_core/entity_kinds.js";
import { NetherStageTask, EyePrepTask, ROD_POWDER_TARGET, PEARL_TARGET, EYES_DONE } from "../BP/scripts/lize_core/nether_tasks.js";
import { clearSimPhysicalArmor } from "../BP/scripts/lize_core/combat.js";
import { resetTeamBoard, setTeamCounts, holderOf, recordTeamLavaSeen, getFact, postFact } from "../BP/scripts/lize_core/team_board.js";
import { portalFrameCells, portalInnerCells } from "../BP/scripts/lize_core/catalog.js";
function semverGte(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return true;
}

import { B_SOLID, classifyBlock } from "../BP/scripts/lize_nav/blocks.js";
import { WATER_RE, isSuffocatingBlockId, isDownwardBubbleColumn } from "../BP/scripts/lize_nav/blocks.js";
import { resolveLineOfSightBreakCell } from "../BP/scripts/lize_nav/los.js";
import { resetResourceMemory } from "../BP/scripts/lize/resource_memory.js";
import { createHomesightState, noteHomesight } from "../BP/scripts/lize/gestures/homesight_math.js";
import { createWakestretchState, noteWakestretch } from "../BP/scripts/lize/gestures/wakestretch_math.js";
import { createLizeMemory } from "../BP/scripts/lize/bookmarks.js";
import { formatBotInventorySummary } from "../BP/scripts/lize/remote_ui.js";
import { createIdleState } from "../BP/scripts/lize/gestures/idle_math.js";
import { createNightwatchState } from "../BP/scripts/lize/gestures/nightwatch_math.js";
import { createShiverState } from "../BP/scripts/lize/gestures/shiver_math.js";
import { createHomebowState, noteHomeArrival } from "../BP/scripts/lize/gestures/homebow_math.js";
import { createDustoffState, noteWorkFinished } from "../BP/scripts/lize/gestures/dustoff_math.js";
import { darkEntryInit } from "../BP/scripts/lize/gestures/darkentry_math.js";
import { attachLizeSfx } from "../BP/scripts/lize/sfx_layer.js";
import { computeGestureRotation } from "../BP/scripts/lize/visual_puppet.js";
import { voiceLine } from "../BP/scripts/lize/speech_voice.js";
import { createAffect, observe, planUtterance, noteSaid, serializeAffect, restoreAffect } from "../BP/scripts/lize/affect.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createDefaultTaskRunner, stepTaskRunner, WorldSurvivalChain, FoodChain } from "../BP/scripts/lize_core/task_runner.js";
import { findSafeRecallPos } from "../BP/scripts/lize/remote_recall.js";
import { createLizeNavState, advanceSearch } from "../BP/scripts/lize_nav/pathfinder.js";
import { GoalBlock } from "../BP/scripts/lize_nav/goals.js";
import { createBotManager, applyCraftRecipe, applyCatalogRecipe, craftSquadDiamondArmor, allocateBotIndex, findSafeSpawnPos, breakTimeoutTicks } from "../BP/scripts/runtime/body_adapter.js";
import { parseOrderQueue } from "../BP/scripts/lize_core/order_composer.js";
import { parseJapaneseAmount, RECIPE_CATALOG } from "../BP/scripts/lize_core/catalog.js";
import { findVisibleLavaPour, createUserTaskState, resolveTaskTree, parseGoalCommand, findNearestVisibleLog, CollectWoodTask, BranchMineOreTask, CataloguedResourceTask, BeatMinecraftTask, DeliverToPlayerTask, DepositToChestTask, SquadSupportTask , CraftCatalogTask } from "../BP/scripts/lize_core/tasks.js";
import { createOreMinerState, stepBranchMiner, stepStripMine, targetYForOre, findNearestOre, pickAdjacentVeinOre } from "../BP/scripts/lize_core/branch_miner.js";
import { isBareHandTraverseBlock, createTargetGateState, isTargetBanned, banTargetCell, bestToolSlotForBlock, equipBestToolInHotbar, moveToolToHotbar, requiredPickTierForBlock, inspectPickaxeHealth, ensureFreeSlot, addItemStacked, compactInventory, ensureEmptyIdleSlot, assignSquadRole, setSquadChest, getSquadChest, aggregateSquadCounts, selectDeliverableSlots, SQUAD_ROLES, resolveTreelessBiomeNav, reportSquadBotPos } from "../BP/scripts/lize_core/trackers.js";
import { resolveNextTaskFromInventory } from "../BP/scripts/lize_core/tasks.js";
import { attachLizeVisualPuppet, syncPuppetInventory } from "../BP/scripts/lize/visual_puppet.js";
import { handleLizeChat, attachLizeDialogue } from "../BP/scripts/lize/dialogue.js";
import { handleQuickRemoteUse, openSwarmMenu, openBotEquipmentMenu } from "../BP/scripts/lize/remote_ui.js";
import { decideCombatAction, computeCombatStrafeTarget, equipBestWeaponInHotbar, equipBestArmorOnSim, pickSwordCraftRecipe, armorDefenseTotal, armorResistanceAmplifier, syncSimArmorDefense, hasCombatLineOfSight , pickCombatThreat } from "../BP/scripts/lize_core/combat.js";
import { createEventHookBus } from "../BP/scripts/runtime/hooks.js";
import { handleCommandTokens, registerCommands } from "../BP/scripts/runtime/commands.js";

let pass = 0;
function test(name, fn) {
  fn();
  pass++;
  console.log(`PASS: ${name}`);
}

test("1. Priority chains: FallSaveMLG(100) > WorldSurvival(75) > MobDefense(50) > Food(40) > UserTask(10)", () => {
  const runner = createDefaultTaskRunner(0);
  const aMlg = stepTaskRunner(runner, {
    goalSpec: parseGoalCommand("diamond"),
    invCounts: { "minecraft:water_bucket": 1 },
    botPos: { x: 0.5, y: 80, z: 0.5 },
    readId: () => "minecraft:air",
    fallDist: 6, vy: -0.7, inWater: false,
  });
  assert.notEqual(aMlg.op, "mlg_water", "MLG setType(water_bucket) must stay disabled in v1.7.1");

  // Jungle foliage at head/feet must NOT false-trigger WorldSurvivalChain
  const aFoliage = stepTaskRunner(runner, {
    goalSpec: parseGoalCommand("diamond"),
    invCounts: {},
    botPos: { x: 0.5, y: 68, z: 0.5 },
    readId: (x, y, z) => (y === 69 && x === 0 && z === 0 ? "minecraft:double_plant" : y <= 67 ? "minecraft:grass_block" : "minecraft:air"),
    surfaceY: 68,
  });
  assert.equal(aFoliage.chain, "UserTaskChain");

  // Solid stone at head MUST trigger suffocation escape
  const aSuff = stepTaskRunner(runner, {
    goalSpec: parseGoalCommand("diamond"),
    invCounts: {},
    botPos: { x: 0.5, y: 40, z: 0.5 },
    readId: (x, y, z) => (y === 41 && x === 0 && z === 0 ? "minecraft:stone" : "minecraft:air"),
  });
  assert.equal(aSuff.chain, "WorldSurvivalChain");
  assert.equal(aSuff.op, "break");

  // Creeper flee preempts food & user tasks
  const aCreep = stepTaskRunner(runner, {
    goalSpec: parseGoalCommand("diamond"),
    invCounts: { "minecraft:cooked_beef": 3 },
    hpRatio: 0.5,
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: (_x, y) => (y <= 63 ? "minecraft:stone" : "minecraft:air"),
    nearestCreeper: { id: "c1", x: 3, y: 64, z: 0, dist: 2.5 },
  });
  assert.equal(aCreep.chain, "MobDefenseChain");
  assert.equal(aCreep.goal.kind, "GoalRunAway");
});

test("2. Recursive CataloguedResourceTask & squad spread timeout + 24-diamond armor goal", () => {
  // Surface stockpile wood (<8 woodEq) -> CollectWoodTask
  const aWood = resolveTaskTree(CataloguedResourceTask("ダイヤフルくれ"), {
    botPos: { x: 0.5, y: 68, z: 0.5 },
    readId: (x, y, z) => (x === 2 && z === 0 && y === 68 ? "minecraft:jungle_log" : y <= 67 ? "minecraft:grass_block" : "minecraft:air"),
    invCounts: {},
    pickLevel: 0,
    surfaceY: 68,
    userState: createUserTaskState(0),
    gate: createTargetGateState(),
  });
  assert.equal(aWood.op, "break");

  // Pit escape from Y=16 stays within +-10 window
  const aPit = resolveTaskTree(CollectWoodTask("原木採取"), {
    botPos: { x: 0.5, y: 16, z: 0.5 },
    readId: () => "minecraft:stone",
    invCounts: {},
    surfaceY: 68,
    dimId: "minecraft:overworld",
    userState: createUserTaskState(0),
    gate: createTargetGateState(),
  });
  assert.equal(aPit.reason, "wood_exit_pit");
  assert.ok(aPit.goal.y <= 26);

  // Squad spread timeout transitions into branch mining
  const us = createUserTaskState(1);
  resolveTaskTree(BranchMineOreTask("minecraft:diamond_ore", 3, "ダイヤ採掘"), {
    botPos: { x: 0.5, y: 68, z: 0.5 },
    readId: (_x, y) => (y <= 67 ? "minecraft:stone" : "minecraft:air"),
    invCounts: { "minecraft:iron_pickaxe": 1 },
    pickLevel: 3,
    surfaceY: 68,
    squadSize: 4,
    squadAnchor: { x: 0.5, y: 68, z: 0.5 },
    userState: us,
    nowMs: 1000,
  });
  const afterTimeout = resolveTaskTree(BranchMineOreTask("minecraft:diamond_ore", 3, "ダイヤ採掘"), {
    botPos: { x: 0.5, y: 68, z: 0.5 },
    readId: (_x, y) => (y <= 67 ? "minecraft:stone" : "minecraft:air"),
    invCounts: { "minecraft:iron_pickaxe": 1 },
    pickLevel: 3,
    surfaceY: 68,
    squadSize: 4,
    squadAnchor: { x: 0.5, y: 68, z: 0.5 },
    userState: us,
    nowMs: 17000,
  });
  assert.notEqual(afterTimeout.reason, "squad_mine_spread");

  // Diamond armor requires 24 diamonds
  const needMore = resolveTaskTree(CataloguedResourceTask("ダイヤフル"), {
    botPos: { x: 0.5, y: -58, z: 0.5 },
    readId: () => "minecraft:deepslate",
    invCounts: { "minecraft:iron_pickaxe": 1, "minecraft:diamond": 20 },
    pickLevel: 3,
    surfaceY: 64,
    userState: createUserTaskState(0),
    gate: createTargetGateState(),
  });
  assert.equal(needMore.op, "break");
  const done24 = resolveTaskTree(CataloguedResourceTask("ダイヤフル"), {
    botPos: { x: 0.5, y: -58, z: 0.5 },
    readId: () => "minecraft:deepslate",
    invCounts: { "minecraft:iron_pickaxe": 1, "minecraft:diamond": 24 },
    pickLevel: 3,
    surfaceY: 64,
    userState: createUserTaskState(0),
    gate: createTargetGateState(),
  });
  assert.equal(done24.op, "done");
});

test("3. Branch miner Overworld + Nether optimal Y, blocked_hazard safety & 4-way escape", () => {
  assert.equal(targetYForOre("minecraft:diamond_ore"), -53);
  assert.equal(targetYForOre("minecraft:obsidian"), -54);
  assert.equal(targetYForOre("minecraft:iron_ore"), 16);
  assert.equal(targetYForOre("minecraft:ancient_debris", { dimId: "minecraft:nether" }), 15);
  assert.equal(targetYForOre("minecraft:nether_gold_ore", { dimId: "minecraft:nether" }), 15);

  const st = createOreMinerState(0);
  const resHaz = stepBranchMiner(st, {
    readId: (x, y, z) => (x === 5 && y === 16 && z === 0 ? "minecraft:iron_ore" : x === 1 && y === 17 && z === 0 ? "minecraft:lava" : "minecraft:stone"),
    botPos: { x: 0.5, y: 16, z: 0.5 },
    targetId: "minecraft:iron_ore",
    pickLevel: 2,
    xray: true,
    nowMs: 1000,
  });
  assert.notEqual(resHaz.action, "mine_visible");
  assert.ok(resHaz.hazardOre);
});

test("4. BeatMinecraftTask 3-dim stages + EventHookBus + ZERO traversal teleport", () => {
  const us = createUserTaskState(0);
  const nBlaze = resolveTaskTree(BeatMinecraftTask("beat"), {
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: (x, y, _z) => (y >= 64 ? "minecraft:air" : (x === 2 ? "minecraft:lava" : "minecraft:nether_brick")),
    invCounts: { "minecraft:diamond_pickaxe": 1 },
    equippedIds: ["minecraft:golden_boots"],
    pickLevel: 4,
    dimId: "minecraft:nether",
    fortressPos: { x: 3, y: 64, z: 0 },
    userState: us,
  });
  assert.equal(nBlaze.op, "goal");
  assert.equal(nBlaze.label, "要塞巡回");

  const eFight = resolveTaskTree(BeatMinecraftTask("beat"), {
    botPos: { x: 2.5, y: 64, z: 2.5 },
    readId: (_x, y) => (y <= 63 ? "minecraft:end_stone" : "minecraft:air"),
    invCounts: { "minecraft:bow": 1, "minecraft:arrow": 16 },
    dimId: "minecraft:the_end",
    dragonAlive: true,
    dragonPerched: false,
    crystals: [{ id: "c1", x: 20, y: 90, z: 0, caged: false, dist: 30 }],
    breathClouds: [{ x: 2.5, y: 64, z: 2.5, r: 3.5 }],
    userState: us,
  });
  assert.equal(eFight.label, "ブレス回避");

  const bus = createEventHookBus();
  let seen = 0;
  bus.on("mine:done", (p) => { if (p.ok) seen++; });
  bus.emit("mine:done", { ok: true });
  assert.equal(seen, 1);

  const bodyAdapterSrc = fs.readFileSync(path.resolve("BP/scripts/runtime/body_adapter.js"), "utf8");
  assert.equal(/\.teleport\s*\(/.test(bodyAdapterSrc), false, "physical runtime must contain ZERO .teleport calls");
});

test("v1.0.1 custom command parameter types & handlers (unquoted integers + shorthands)", () => {
  const dispatched = [];
  let spawned = 0;
  const bots = new Map();
  const mockManager = {
    bots,
    spawnBot(player) {
      spawned++;
      const id = `b${spawned}`;
      bots.set(id, { id, ownerId: player.id, currentGoalSpec: null, activeTask: null, body: { location: { x: 0, y: 64, z: 0 } } });
      return true;
    },
    setGoalAll(ownerId, raw) {
      dispatched.push(raw);
      return { ok: true, count: bots.size, spec: { kind: raw } };
    },
    stopAll() { return bots.size; },
    despawnAll() { const n = bots.size; bots.clear(); return n; },
    listStatus() { return [{ name: "LIZE-1", label: "idle", pos: "0,64,0", goal: "-" }]; },
  };
  const owner = { id: "p1", typeId: "minecraft:player", sendMessage() {} };
  assert.match(handleCommandTokens(owner, ["spawn3"], { manager: mockManager }), /Spawned 3/);
  assert.equal(bots.size, 3);
  assert.match(handleCommandTokens(owner, ["get", "diamond", "24"], { manager: mockManager }), /Dispatched 3/);
  assert.match(handleCommandTokens(owner, ["goto", "100", "64", "-50"], { manager: mockManager }), /Dispatched 3/);
  assert.match(handleCommandTokens(owner, ["ダイヤフル"], { manager: mockManager }), /Dispatched 3/);
  assert.match(handleCommandTokens(owner, ["status"], { manager: mockManager }), /LIZE-1/);
  assert.match(handleCommandTokens(owner, ["stop"], { manager: mockManager }), /Stopped 3/);
  assert.match(handleCommandTokens(owner, ["despawn"], { manager: mockManager }), /Despawned 3/);

  const registered = new Map();
  let startupCb = null;
  const mockMc = {
    CommandPermissionLevel: { Any: "Any" },
    CustomCommandParamType: { String: "String", Integer: "Integer" },
    CustomCommandStatus: { Success: 0, Failure: 1 },
  };
  const mockSystem = {
    beforeEvents: { startup: { subscribe(cb) { startupCb = cb; } } },
    run(fn) { fn(); },
  };
  registerCommands({ mc: mockMc, system: mockSystem, world: {}, manager: mockManager });
  startupCb({
    customCommandRegistry: {
      registerCommand(def, cb) { registered.set(def.name, { def, cb }); },
    },
  });
  assert.equal(registered.get("lize:lize_spawn").def.optionalParameters[0].type, "Integer");
  assert.equal(registered.get("lize:lize_get").def.optionalParameters[0].type, "Integer");
  assert.deepEqual(
    registered.get("lize:lize_goto").def.mandatoryParameters.map((p) => p.type),
    ["Integer", "Integer", "Integer"],
  );
  const res = registered.get("lize:lize_spawn").cb({ sourceEntity: owner }, 2);
  assert.equal(res.status, 0);
  assert.equal(bots.size, 2);
});

test("6. v1.1.0 hotbar forced swap & tool tier guard", () => {
  const slots = new Array(36).fill(undefined);
  slots[0] = { typeId: "minecraft:dirt", amount: 16 };
  slots[14] = { typeId: "minecraft:iron_pickaxe", amount: 1 };
  const swaps = [];
  const cont = {
    size: 36,
    getItem(i) { return slots[i]; },
    setItem(i, v) { slots[i] = v; },
    swapItems(a, b) { swaps.push([a, b]); const tmp = slots[a]; slots[a] = slots[b]; slots[b] = tmp; },
  };
  const sim = { selectedSlotIndex: 4 };
  const eq = equipBestToolInHotbar(sim, cont, "minecraft:deepslate_diamond_ore");
  assert.deepEqual(swaps, [[14, 0]]);
  assert.equal(sim.selectedSlotIndex, 0);
  assert.equal(eq.typeId, "minecraft:iron_pickaxe");
  assert.equal(eq.pickTier, 3);
  assert.equal(requiredPickTierForBlock("minecraft:deepslate_diamond_ore"), 3);
  assert.equal(requiredPickTierForBlock("minecraft:stone"), 1);

  slots[20] = { typeId: "minecraft:stone_pickaxe", amount: 1 };
  const dest = moveToolToHotbar(cont, "minecraft:stone_pickaxe");
  assert.ok(dest >= 0 && dest <= 8);
});

test("7. v1.1.0 direct pickaxe remake, underground no-wood-hijack, durability & ensureFreeSlot", () => {
  const aIron = resolveNextTaskFromInventory(parseGoalCommand("diamond"), { "minecraft:iron_ingot": 3, "minecraft:stick": 2 });
  assert.equal(aIron.recipe, "iron_pickaxe");

  const aStone = resolveNextTaskFromInventory(parseGoalCommand("iron"), { "minecraft:cobblestone": 3, "minecraft:stick": 2 });
  assert.equal(aStone.recipe, "stone_pickaxe");

  const aBackup = resolveNextTaskFromInventory(
    parseGoalCommand("diamond"),
    { "minecraft:iron_pickaxe": 1, "minecraft:iron_ingot": 3, "minecraft:stick": 2 },
    { pickLowDurability: true },
  );
  assert.equal(aBackup.recipe, "iron_pickaxe");

  const task = CataloguedResourceTask("diamond");
  const underAct = resolveTaskTree(task, {
    pickLevel: 0,
    dimId: "minecraft:overworld",
    botPos: { x: 0, y: -58, z: 0 },
    surfaceY: 64,
    invCounts: { "minecraft:iron_ingot": 3, "minecraft:stick": 2 },
    userState: createUserTaskState(0),
  });
  assert.equal(underAct.recipe, "iron_pickaxe");

  const durSlots = new Array(36).fill(undefined);
  durSlots[0] = {
    typeId: "minecraft:iron_pickaxe",
    amount: 1,
    getComponent(id) { return id === "minecraft:durability" ? { maxDurability: 250, damage: 235 } : null; },
  };
  const h = inspectPickaxeHealth({ size: 36, getItem: (i) => durSlots[i] });
  assert.equal(h.bestTier, 3);
  assert.equal(h.lowDurability, true);

  const fullSlots = Array.from({ length: 36 }, () => ({ typeId: "minecraft:cobbled_deepslate", amount: 64 }));
  const fullCont = {
    size: 36,
    get emptySlotsCount() { return fullSlots.filter((x) => !x).length; },
    getItem(i) { return fullSlots[i]; },
    setItem(i, v) { fullSlots[i] = v; },
  };
  assert.equal(ensureFreeSlot(fullCont), true);
  assert.ok(fullCont.emptySlotsCount >= 1);
});

test("8. v1.1.0 LIZE Phase 1 visual puppet sync lifecycle", () => {
  const bus = createEventHookBus();
  const { puppets } = attachLizeVisualPuppet({ hooks: bus });
  const spawned = [];
  let removed = false;
  const puppetEntity = {
    dimension: { id: "minecraft:overworld" },
    nameTag: "",
    props: {},
    teleported: [],
    isValid() { return !removed; },
    setProperty(k, v) { this.props[k] = v; },
    teleport(loc, opts) { this.teleported.push({ loc, opts }); },
    remove() { removed = true; },
  };
  const dim = {
    id: "minecraft:overworld",
    spawnEntity(typeId, loc) { spawned.push({ typeId, loc }); return puppetEntity; },
  };
  const sim = {
    id: "sim1",
    location: { x: 1.5, y: 64, z: 2.5 },
    selectedSlotIndex: 0,
    nameTag: "リゼ",
    effects: [],
    addEffect(name) { this.effects.push(name); },
    getRotation() { return { x: 0, y: 90 }; },
    getComponent() { return { container: { getItem: (i) => (i === 0 ? { typeId: "minecraft:iron_pickaxe" } : null) } }; },
  };
  bus.emit("bot:spawned", { id: "sim1", sim, dim, label: "待機中", name: "リゼ" });
  assert.equal(spawned[0].typeId, "lize:lize");
  assert.ok(sim.effects.includes("invisibility"));
  assert.equal(puppets.size, 1);

  bus.emit("bot:motion_tick", { id: "sim1", sim, dim, sp: sim.location, activeBreak: true, moving: false, label: "ダイヤ採掘", name: "リゼ" });
  assert.equal(puppetEntity.props["lize:anim"], "work");
  assert.equal(puppetEntity.props["lize:lent"], false);
  assert.equal(puppetEntity.nameTag, "リゼ [ダイヤ採掘]");
  assert.equal(puppetEntity.teleported.length, 1);

  bus.emit("bot:despawned", { id: "sim1" });
  assert.equal(removed, true);
  assert.equal(puppets.size, 0);
});

test("9. v1.2.0 true-player held-item & armor alignment + idle hand empty", () => {
  const slots = new Array(36).fill(undefined);
  slots[0] = { typeId: "minecraft:iron_pickaxe", amount: 1 };
  slots[8] = { typeId: "minecraft:dirt", amount: 5 };
  slots[12] = { typeId: "minecraft:diamond_chestplate", amount: 1 };
  const cont = {
    size: 36,
    get emptySlotsCount() { return slots.filter((x) => !x).length; },
    getItem(i) { return slots[i]; },
    setItem(i, v) { slots[i] = v; },
    swapItems(a, b) { const t = slots[a]; slots[a] = slots[b]; slots[b] = t; },
  };
  const mockMc = {
    EquipmentSlot: { Mainhand: "Mainhand", Head: "Head", Chest: "Chest", Legs: "Legs", Feet: "Feet" },
    ItemStack: class MockStack { constructor(id, amt = 1) { this.typeId = id; this.amount = amt; } },
  };
  const sim = {
    id: "sim2",
    location: { x: 0.5, y: 64, z: 0.5 },
    selectedSlotIndex: 0,
    nameTag: "",
    addEffect() {},
    getRotation() { return { x: 0, y: 0 }; },
    getComponent(id) { return id === "minecraft:inventory" ? { container: cont } : null; },
  };
  assert.equal(ensureEmptyIdleSlot(sim, cont), true);
  assert.equal(sim.selectedSlotIndex, 8);
  assert.equal(slots[8], undefined);

  const bus = createEventHookBus();
  attachLizeVisualPuppet({ hooks: bus, mc: mockMc });
  const equipped = {};
  const puppetEntity = {
    dimension: { id: "minecraft:overworld" },
    nameTag: "",
    props: {},
    isValid() { return true; },
    setProperty(k, v) { this.props[k] = v; },
    teleport() {},
    remove() {},
    getComponent(id) {
      return id === "minecraft:equippable"
        ? { setEquipment(sl, item) { equipped[sl] = item?.typeId || null; } }
        : null;
    },
  };
  const dim = { id: "minecraft:overworld", spawnEntity: () => puppetEntity };
  bus.emit("bot:spawned", { id: "sim2", sim, dim, label: "待機中", name: "リゼ" });
  assert.equal(equipped.Mainhand, "minecraft:iron_pickaxe");
  assert.equal(equipped.Chest, "minecraft:diamond_chestplate");

  bus.emit("bot:visual_tick", { id: "sim2", sim, dim, sp: sim.location, activeBreak: false, moving: true, label: "移動中", name: "リゼ" });
  assert.equal(puppetEntity.props["lize:anim"], "walk");
  assert.equal(puppetEntity.props["lize:lent"], false);

  bus.emit("bot:visual_tick", { id: "sim2", sim, dim, sp: sim.location, activeBreak: true, moving: false, label: "ダイヤ採掘", name: "リゼ" });
  assert.equal(puppetEntity.props["lize:anim"], "work");
  assert.equal(puppetEntity.props["lize:lent"], false);
});

test("10. v1.2.0 LIZE Phase 2 dialogue, knowledge QA & natural orders", () => {
  const bots = new Map();
  let stopped = 0;
  const mockManager = {
    bots,
    spawnBot(player) {
      const id = `b${bots.size + 1}`;
      bots.set(id, { id, ownerId: player.id, name: "リゼ", label: "待機中" });
      return bots.get(id);
    },
    setGoalAll(_oid, raw) {
      const spec = parseGoalCommand(raw);
      return spec ? { ok: true, count: bots.size, spec } : { ok: false, count: 0 };
    },
    listStatus() { return [...bots.values()].map((b) => ({ name: b.name, label: b.label, pos: "0,64,0" })); },
    stopAll() { stopped += bots.size; return bots.size; },
    despawnAll() { const n = bots.size; bots.clear(); return n; },
  };
  const player = { id: "p1", typeId: "minecraft:player" };
  const aff = createAffect(1000);

  const r1 = handleLizeChat(player, "リゼ、ダイヤフル作って", { manager: mockManager, affectState: aff, nowMs: 2000, direct: false });
  assert.match(r1, /ダイヤフル装備/);
  assert.equal(bots.size, 1);

  const r2 = handleLizeChat(player, "今の状況は？", { manager: mockManager, affectState: aff, nowMs: 3000, direct: false });
  assert.match(r2, /待機中/);

  const r3 = handleLizeChat(player, "木のツルハシって？", { manager: mockManager, affectState: aff, nowMs: 4000, direct: true });
  assert.match(r3, /棒2本/);

  const r4 = handleLizeChat(player, "ありがとう", { manager: mockManager, affectState: aff, nowMs: 5000, direct: true });
  assert.match(r4, /お役に立てて/);

  const r5 = handleLizeChat(player, "止まって", { manager: mockManager, affectState: aff, nowMs: 6000, direct: false });
  assert.match(r5, /待機しますね/);
  assert.equal(stopped, 1);
});

test("11. v1.6.1 restored LIZE-07 quick remote UX (summon, multi-summon <20m, safe warp recall >20m)", () => {
  const bots = new Map();
  const recalledIds = [];
  const msgs = [];
  const dim = {
    id: "minecraft:overworld",
    getBlock: ({ y }) => ({ typeId: y <= 63 ? "minecraft:grass_block" : "minecraft:air" }),
  };
  const player = {
    id: "p1",
    dimension: dim,
    location: { x: 0.5, y: 64, z: 0.5 },
    sendMessage(m) { msgs.push(m); },
  };
  const manager = {
    bots,
    spawnBot(p) {
      const id = `b${bots.size + 1}`;
      const sim = {
        id,
        dimension: dim,
        location: { x: 2, y: 64, z: 2 },
        teleport(dest) { this.location = { ...dest }; },
      };
      const st = {
        id,
        ownerId: p.id,
        name: bots.size === 0 ? "リゼ" : `リゼ-${bots.size + 1}`,
        sim,
      };
      bots.set(id, st);
      return st;
    },
    onBotRecalled(id) { recalledIds.push(id); },
  };

  assert.equal(handleQuickRemoteUse(player, { manager }), true);
  assert.equal(bots.size, 1);

  assert.equal(handleQuickRemoteUse(player, { manager }), true);
  assert.equal(bots.size, 2);
  assert.match(msgs[msgs.length - 1], /追加召喚/);

  for (const st of bots.values()) st.sim.location = { x: 100, y: 64, z: 100 };
  assert.equal(handleQuickRemoteUse(player, { manager }), true);
  assert.equal(recalledIds.length, 2);
  for (const st of bots.values()) {
    assert.ok(Math.hypot(st.sim.location.x - 0.5, st.sim.location.z - 0.5) <= 4, "bot should warp near owner");
  }
  assert.match(msgs[msgs.length - 1], /ワープで呼び出しました/);
});

test("12. v1.3.0 Phase 3 DeliverToPlayerTask, selectDeliverableSlots & deliver command", () => {
  const g1 = parseGoalCommand("ダイヤフルくれ");
  assert.equal(g1.kind, "diamond_armor");
  assert.equal(g1.deliver, true);

  const g2 = parseGoalCommand("渡して");
  assert.equal(g2.kind, "deliver");

  const farAct = resolveTaskTree(DeliverToPlayerTask({ originalKind: "diamond_armor" }), {
    botPos: { x: 0, y: 64, z: 0 },
    ownerPos: { x: 15, y: 64, z: 0 },
    dimId: "minecraft:overworld",
    ownerDimId: "minecraft:overworld",
  });
  assert.equal(farAct.op, "goal");
  assert.equal(farAct.reason, "deliver_to_player");

  const nearAct = resolveTaskTree(DeliverToPlayerTask({ originalKind: "diamond_armor" }), {
    botPos: { x: 14, y: 64, z: 0 },
    ownerPos: { x: 15, y: 64, z: 0 },
    dimId: "minecraft:overworld",
    ownerDimId: "minecraft:overworld",
  });
  assert.equal(nearAct.op, "deliver_to_player");

  const mockCont = {
    size: 5,
    items: [
      { typeId: "minecraft:iron_pickaxe", amount: 1 },
      { typeId: "minecraft:diamond_helmet", amount: 1 },
      { typeId: "minecraft:diamond_chestplate", amount: 1 },
      { typeId: "minecraft:diamond", amount: 4 },
      { typeId: "minecraft:torch", amount: 16 },
    ],
    getItem(i) { return this.items[i] || null; },
  };
  const armorPicks = selectDeliverableSlots(mockCont, { originalKind: "diamond_armor" });
  assert.equal(armorPicks.length, 3);
  const genericPicks = selectDeliverableSlots(mockCont, { kind: "deliver" });
  assert.equal(genericPicks.some((p) => p.typeId === "minecraft:iron_pickaxe"), false);
  assert.equal(genericPicks.some((p) => p.typeId === "minecraft:torch"), false);
  assert.equal(genericPicks.some((p) => p.typeId === "minecraft:diamond"), true);
});

test("13. v1.3.0 Phase 3 Squad role split, shared chest & DepositToChestTask", () => {
  const spec = parseGoalCommand("ダイヤフル");
  assert.equal(assignSquadRole(0, 3, spec, true), SQUAD_ROLES.MINER);
  assert.equal(assignSquadRole(1, 3, spec, true), SQUAD_ROLES.SUPPORT);
  assert.equal(assignSquadRole(2, 3, spec, true), SQUAD_ROLES.MINER);
  assert.equal(assignSquadRole(0, 1, spec, true), SQUAD_ROLES.ALL);

  const supPlace = resolveTaskTree(SquadSupportTask(spec), {
    botPos: { x: 0, y: 64, z: 0 },
    surfaceY: 64,
    dimId: "minecraft:overworld",
    ownerId: "owner_p3",
    invCounts: { "minecraft:chest": 1, "minecraft:oak_log": 10 },
    pickLevel: 2,
    readId: () => "minecraft:air",
  });
  assert.equal(supPlace.op, "place_squad_chest");

  const reg = setSquadChest("owner_p3", "minecraft:overworld", { x: 1, y: 64, z: 0 }, 1000);
  assert.equal(getSquadChest("owner_p3", "minecraft:overworld").x, 1);

  const depFar = resolveTaskTree(DepositToChestTask(), {
    botPos: { x: 20, y: 64, z: 0 },
    ownerId: "owner_p3",
    dimId: "minecraft:overworld",
    squadChest: reg,
  });
  assert.equal(depFar.op, "goal");
  assert.equal(depFar.reason, "deposit_chest");

  const depNear = resolveTaskTree(DepositToChestTask(), {
    botPos: { x: 2, y: 64, z: 0 },
    ownerId: "owner_p3",
    dimId: "minecraft:overworld",
    squadChest: reg,
  });
  assert.equal(depNear.op, "deposit_chest");

  const total = aggregateSquadCounts(
    [{ "minecraft:diamond": 8 }, { "minecraft:diamond": 6 }, { "minecraft:diamond": 4 }],
    { "minecraft:diamond": 6 },
  );
  assert.equal(total["minecraft:diamond"], 24);
  const sqDone = resolveTaskTree(CataloguedResourceTask(spec), {
    invCounts: { "minecraft:diamond": 8, "minecraft:iron_pickaxe": 1 },
    squadInvCounts: total,
    pickLevel: 3,
    botPos: { x: 0, y: -58, z: 0 },
    surfaceY: 64,
  });
  assert.equal(sqDone.op, "done");
});

test("14. v1.3.1 wood scan budget/cache, anchored wood_explore & X-ray scan budget", () => {
  // (a) No-wood world: budgeted per-tick readId & 0 readId during miss cache
  let reads = 0;
  const emptyRead = (_x, y, _z) => { reads++; return y < 64 ? "minecraft:grass_block" : "minecraft:air"; };
  const us = createUserTaskState(0);
  const botPos = { x: 6.1, y: 64, z: -2.5 };
  let maxSingleCallReads = 0;
  for (let i = 0; i < 6; i++) {
    reads = 0;
    const hit = findNearestVisibleLog(emptyRead, botPos, 20, null, { cache: (us.woodScanCache ||= {}), nowMs: 1000 + i * 200 });
    assert.equal(hit, null);
    if (reads > maxSingleCallReads) maxSingleCallReads = reads;
  }
  // Old unbudgeted scan was ~19,600 reads every 200ms; budgeted far scan caps each call well below 6,000
  assert.ok(maxSingleCallReads < 6000, `maxSingleCallReads too high: ${maxSingleCallReads}`);
  // Once scan finishes, subsequent call within 1600ms miss cache must do 0 reads
  reads = 0;
  findNearestVisibleLog(emptyRead, { x: 6.8, y: 64, z: -2.5 }, 20, null, { cache: us.woodScanCache, nowMs: 2400 });
  assert.equal(reads, 0, `Expected 0 reads during miss cache, got ${reads}`);

  // (b) Near-wood normal case: immediate hit on first call, 1 read during hit cache
  const nearTreeRead = (x, y, z) => {
    reads++;
    if (x === 9 && z === -2 && y >= 64 && y <= 67) return "minecraft:oak_log";
    return y < 64 ? "minecraft:grass_block" : "minecraft:air";
  };
  const cache2 = {};
  reads = 0;
  const h1 = findNearestVisibleLog(nearTreeRead, botPos, 20, null, { cache: cache2, nowMs: 5000 });
  assert.ok(h1 && h1.x === 9, "Near log must be found immediately");
  reads = 0;
  const h2 = findNearestVisibleLog(nearTreeRead, { x: 6.3, y: 64, z: -2.5 }, 20, null, { cache: cache2, nowMs: 5200 });
  assert.ok(h2 && h2.x === 9);
  assert.equal(reads, 1, `Hit cache should verify with 1 read, got ${reads}`);

  // (c) wood_explore goal stays anchored instead of sliding every step
  const us3 = createUserTaskState(0);
  us3.woodExploreUntil = 999999;
  const a1 = resolveTaskTree(CollectWoodTask("初期原木確保"), { botPos: { x: 6.1, y: 64, z: -2.5 }, readId: emptyRead, surfaceY: 64, dimId: "minecraft:overworld", userState: us3, nowMs: 1000 });
  const a2 = resolveTaskTree(CollectWoodTask("初期原木確保"), { botPos: { x: 7.5, y: 64, z: -2.5 }, readId: emptyRead, surfaceY: 64, dimId: "minecraft:overworld", userState: us3, nowMs: 1200 });
  assert.equal(a1.goal.key, a2.goal.key, "wood_explore GoalXZ must stay anchored across steps");

  // (d) X-ray findNearestOre budgets far shells when scanState is supplied
  const scanState = { nextR: 1, complete: true };
  const stoneRead = () => "minecraft:stone";
  const orePart = findNearestOre(stoneRead, { x: 0, y: -58, z: 0 }, "minecraft:diamond", 3, { xray: true, maxR: 24, scanState });
  assert.equal(orePart.partial, true, "Far X-ray scan should yield partial before scanning full R=24 in one tick");
  assert.ok(scanState.nextR > 6 && scanState.nextR <= 24);
});

test("15. v1.3.2 treeless biome detection, nearest forest navigation & cache", () => {
  let closestCalls = 0;
  const mockDim = {
    getBiome() { return { id: "minecraft:desert" }; },
    findClosestBiome(_origin, biomeId) {
      closestCalls++;
      if (biomeId === "minecraft:forest") return { x: 80, y: 64, z: 0 };
      return null;
    },
  };
  const sandRead = (_x, y, _z) => (y < 64 ? "minecraft:sand" : "minecraft:air");
  const cache = {};
  const nav1 = resolveTreelessBiomeNav(mockDim, { x: 0, y: 64, z: 0 }, sandRead, cache, 1000);
  assert.equal(nav1.biomeId, "minecraft:desert");
  assert.ok(nav1.treelessBiomeDir);
  assert.equal(nav1.treelessBiomeDir.targetX, 80);
  assert.ok(nav1.treelessBiomeDir.x > 0.99);

  // Cache hit within 8000ms and <16m movement -> 0 extra API calls
  const before = closestCalls;
  const nav2 = resolveTreelessBiomeNav(mockDim, { x: 5, y: 64, z: 0 }, sandRead, cache, 3000);
  assert.equal(closestCalls, before);
  assert.equal(nav2.treelessBiomeDir.targetX, 80);

  // Wooded biome skips forest search
  const forestDim = { getBiome: () => ({ id: "minecraft:birch_forest" }), findClosestBiome: () => { throw new Error("should not call"); } };
  const nav3 = resolveTreelessBiomeNav(forestDim, { x: 0, y: 64, z: 0 }, sandRead, {}, 1000);
  assert.equal(nav3.treelessBiomeDir, null);

  // CollectWoodTask anchors biome_nav goal and respects biomeNavBlockedUntil
  const us = createUserTaskState(0);
  const act1 = resolveTaskTree(CollectWoodTask("初期原木確保"), {
    botPos: { x: 0, y: 64, z: 0 },
    readId: sandRead,
    surfaceY: 64,
    dimId: "minecraft:overworld",
    userState: us,
    treelessBiomeDir: nav1.treelessBiomeDir,
    nowMs: 1000,
  });
  assert.equal(act1.reason, "biome_nav");
  assert.equal(act1.label, "森林バイオームへ移動");
  const act2 = resolveTaskTree(CollectWoodTask("初期原木確保"), {
    botPos: { x: 2, y: 64, z: 0 },
    readId: sandRead,
    surfaceY: 64,
    dimId: "minecraft:overworld",
    userState: us,
    treelessBiomeDir: nav1.treelessBiomeDir,
    nowMs: 1200,
  });
  assert.equal(act1.goal.key, act2.goal.key, "biome_nav goal must stay anchored");

  us.biomeNavBlockedUntil = 20000;
  const actFallback = resolveTaskTree(CollectWoodTask("初期原木確保"), {
    botPos: { x: 2, y: 64, z: 0 },
    readId: sandRead,
    surfaceY: 64,
    dimId: "minecraft:overworld",
    userState: us,
    treelessBiomeDir: nav1.treelessBiomeDir,
    nowMs: 5000,
  });
  assert.equal(actFallback.reason, "wood_explore");
});


test("16. v1.4.0 Tier 1 AFFECT-01 full loop & DynamicProperty persistence", () => {
  const dpStore = new Map();
  const messages = [];
  const player = { id: "p_aff", typeId: "minecraft:player", location: { x: 0, y: 64, z: 0 }, sendMessage: (m) => messages.push(m) };
  const world = {
    getAllPlayers: () => [player],
    getDynamicProperty: (k) => dpStore.get(k),
    setDynamicProperty: (k, v) => dpStore.set(k, v),
  };
  const bus = createEventHookBus();
  const dlg = attachLizeDialogue({ hooks: bus, world, manager: { bots: new Map() } });

  // Simulate baseline -> owner hurt + close creeper -> warn_owner
  const t0 = 100000;
  bus.emit("bot:brain_tick", {
    id: "b1", ownerId: "p_aff", nowMs: t0,
    obs: { visibleHostiles: 0, ownerHpPct: 1.0, ownerDist: 4, homeDist: 30 },
  });
  bus.emit("bot:brain_tick", {
    id: "b1", ownerId: "p_aff", nowMs: t0 + 1000,
    obs: {
      visibleHostiles: 2,
      nearestCreeper: { typeId: "minecraft:creeper", x: 3, y: 64, z: 0, dist: 3 },
      ownerHpPct: 0.45,
      ownerDist: 4,
      homeDist: 30,
    },
  });
  assert.ok(messages.length >= 1, "AFFECT-01 should warn owner on close danger");
  assert.ok(dpStore.has("lize:lize_affect_v1"), "AFFECT-01 should persist to DynamicProperty");

  // Restore into a fresh affect instance and verify state survives reload
  const rawSaved = JSON.parse(dpStore.get("lize:lize_affect_v1"));
  const restored = restoreAffect(rawSaved["p_aff"], t0 + 2000);
  assert.ok(restored && typeof restored.tension === "number" && restored.tension > 0);

  // Verify direct affect warn_owner -> 5s quiet -> check_safe
  const a = createAffect(0);
  observe(a, { visibleHostiles: 0, ownerHpPct: 1.0, ownerDist: 4 }, 500);
  observe(a, { visibleHostiles: 2, visibleNearestDist: 3, visibleCause: "minecraft:creeper", ownerTargeted: true, ownerHpPct: 0.5, ownerDist: 4 }, 1000);
  const warn = planUtterance(a, { now: 1000, chatAgoMs: 60000, lastAnySayAgoMs: 60000, questionOpen: false, bond: 50, names: () => "クリーパー" });
  assert.equal(warn?.topic, "warn_owner");
  noteSaid(a, warn, 1000);
  observe(a, { visibleHostiles: 0, ownerHpPct: 0.5, ownerDist: 4 }, 8000);
  const safe = planUtterance(a, { now: 10000, chatAgoMs: 60000, lastAnySayAgoMs: 9000, questionOpen: false, bond: 50, names: () => "クリーパー" });
  assert.equal(safe?.topic, "check_safe");
});

test("17. v1.4.0 Tier 1 VOICE-01, World Honesty & Grounded QA", () => {
  // VOICE-01 preserves factual numbers while rephrasing
  const v = voiceLine("鉄を4個集めます", { hour: 21, bond: 80 }, () => 0.5, {});
  assert.ok(typeof v.text === "string" && v.text.includes("鉄") && v.text.includes("4"));

  const player = { id: "p_qa", typeId: "minecraft:player", location: { x: 10, y: 64, z: 10 }, dimension: { id: "minecraft:overworld" } };
  const bot = {
    id: "b_qa", ownerId: "p_qa", name: "リゼ", label: "採掘中", goalSpec: { kind: "diamond", need: 6 },
    lastObs: {
      invCounts: { "minecraft:diamond": 5, "minecraft:oak_log": 12, "minecraft:torch": 16 },
      biomeId: "minecraft:snowy_taiga",
      dimId: "minecraft:overworld",
      sp: { x: 10, y: -54, z: 10 },
      hpRatio: 0.9,
      ownerHpPct: 0.85,
      ownerDist: 4,
      visibleHostiles: 0,
      homePos: { x: 0, y: 64, z: 0 },
      homeDist: 14,
    },
  };
  const manager = { bots: new Map([["b_qa", bot]]), listStatus: () => [{ name: "リゼ", label: "採掘中", pos: "10,-54,10" }] };
  const world = { getTimeOfDay: () => 6000 }; // noon (12:00)

  // World Honesty on outside news
  const honesty = handleLizeChat(player, "リゼ、今日の株価は？", { manager, world, direct: true });
  assert.ok(honesty && /(株価|市場|相場|記録|分かりません)/.test(honesty), `unexpected honesty reply: ${honesty}`);

  // Grounded QA: time of day
  const timeAns = handleLizeChat(player, "リゼ、今何時？", { manager, world, direct: true });
  assert.ok(timeAns && /12|正午|昼/.test(timeAns), `unexpected time QA: ${timeAns}`);

  // Grounded QA: inventory count
  const invAns = handleLizeChat(player, "リゼ、ダイヤいくつ持ってる？", { manager, world, direct: true });
  assert.ok(invAns && invAns.includes("5"), `unexpected inventory QA: ${invAns}`);

  // Static encyclopedia question must NOT be hijacked by grounded QA or order parser
  const wikiAns = handleLizeChat(player, "リゼ、木のツルハシって？", { manager, world, direct: true });
  assert.ok(wikiAns && wikiAns.includes("ツルハシ"), `unexpected wiki QA: ${wikiAns}`);
});

test("18. v1.4.0 Tier 1 dialog_task quantity adjustment & SFX hook layer", () => {
  const bot = { id: "b_adj", ownerId: "p_adj", name: "リゼ", label: "ダイヤ採掘", goalSpec: { kind: "diamond", need: 8 } };
  const manager = {
    bots: new Map([["b_adj", bot]]),
    updateGoalNeed(ownerId, updater) {
      if (bot.ownerId !== ownerId) return { ok: false };
      const prev = bot.goalSpec.need;
      const next = Math.max(1, Math.floor(typeof updater === "function" ? updater(prev, bot.goalSpec) : updater));
      bot.goalSpec = { ...bot.goalSpec, need: next };
      return { ok: true, updated: 1, prevNeed: prev, nextNeed: next, spec: bot.goalSpec };
    },
  };
  const player = { id: "p_adj", typeId: "minecraft:player", location: { x: 0, y: 64, z: 0 } };
  const rHalf = handleLizeChat(player, "やっぱり半分にして", { manager, direct: true });
  assert.ok(rHalf && rHalf.includes("4個"), `half adjust failed: ${rHalf}`);
  assert.equal(bot.goalSpec.need, 4);

  const rTen = handleLizeChat(player, "訂正 10個にして", { manager, direct: true });
  assert.ok(rTen && rTen.includes("10個"), `explicit adjust failed: ${rTen}`);
  assert.equal(bot.goalSpec.need, 10);

  // SFX layer fires sound events via hookBus safely
  const bus = createEventHookBus();
  attachLizeSfx({ hooks: bus });
  const played = [];
  const dim = { playSound: (id, loc, opts) => played.push({ id, loc, opts }) };
  bus.emit("mine:start", { id: "b_adj", dim, cell: { x: 1, y: 64, z: 1 }, typeId: "minecraft:oak_log" });
  bus.emit("mine:done", { id: "b_adj", dim, cell: { x: 1, y: 64, z: 1 }, typeId: "minecraft:oak_log" });
  bus.emit("craft:done", { id: "b_adj", dim, loc: { x: 1, y: 64, z: 1 }, recipe: "iron_pickaxe" });
  bus.emit("deliver:done", { id: "b_adj", dim, loc: { x: 1, y: 64, z: 1 }, count: 4 });
  assert.equal(played.length, 4);
  assert.equal(played[0].id, "hit.wood");
  assert.equal(played[1].id, "dig.wood");
  assert.equal(played[3].id, "random.pop");
});

test("19. v1.4.0 Tier 1 visual puppet gestures & one-way dependency invariant", () => {
  const bus = createEventHookBus();
  const { puppets } = attachLizeVisualPuppet({ hooks: bus });
  const particles = [];
  const puppetEntity = {
    dimension: { id: "minecraft:overworld" },
    nameTag: "",
    props: {},
    teleported: [],
    isValid: () => true,
    setProperty(k, v) { this.props[k] = v; },
    teleport(loc, opts) { this.teleported.push({ loc, opts }); },
    remove() {},
  };
  const dim = {
    id: "minecraft:overworld",
    spawnEntity: () => puppetEntity,
    spawnParticle: (id, loc) => particles.push({ id, loc }),
  };
  const sim = {
    id: "sim_g",
    location: { x: 0, y: 64, z: 0 },
    nameTag: "",
    addEffect() {},
    getRotation: () => ({ x: 0, y: 0 }),
    getComponent: () => ({ container: { size: 36, getItem: () => null } }),
  };
  bus.emit("bot:spawned", { id: "sim_g", ownerId: "p_g", sim, dim, label: "待機中", name: "リゼ" });
  bus.emit("deliver:done", { id: "sim_g", ownerId: "p_g", count: 3 });
  bus.emit("bot:visual_tick", {
    id: "sim_g", ownerId: "p_g", sim, dim, sp: sim.location, activeBreak: false, moving: false,
    label: "待機中", name: "リゼ",
    obs: { biomeId: "minecraft:snowy_taiga", inWater: false, headSubmerged: false, ownerPos: { x: 0, y: 64, z: 3 } },
  });
  // Deliver bow tilts pitch downward (>0) on puppet without touching sim
  const lastRot = puppetEntity.teleported[puppetEntity.teleported.length - 1]?.opts?.rotation;
  assert.ok(lastRot && lastRot.x >= 0, `expected valid puppet rotation, got ${JSON.stringify(lastRot)}`);
  assert.equal(puppets.size, 1);

  // Pure computeGestureRotation check with active deliverBow & nod
  const g = { deliverBowAt: 1000, nodAt: null, heed: null, orderLook: null, enderavert: null, gazeHint: null };
  const bowed = computeGestureRotation({ x: 0, y: 0 }, { x: 0, y: 64, z: 0 }, null, g, 1250, false);
  assert.ok(bowed.x > 5, `deliverBow should tilt pitch > 5 deg, got ${bowed.x}`);

  // One-way dependency invariant: lize_nav/* and lize_core/* must NEVER import lize/*
  for (const dir of ["BP/scripts/lize_nav", "BP/scripts/lize_core"]) {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".js")) continue;
      const body = fs.readFileSync(`${dir}/${file}`, "utf8");
      assert.ok(!body.includes("../lize/"), `${dir}/${file} must not import lize/*`);
    }
  }
});


test("20. v1.5.0 Tier 2 Chat Tools calculator & Chat Gate non-command guard", () => {
  let goalCalls = 0;
  let stopCalls = 0;
  const bot = { id: "b_t2", ownerId: "p_t2", name: "リゼ", label: "採掘中", goalSpec: { kind: "diamond", need: 3 } };
  const manager = {
    bots: new Map([["b_t2", bot]]),
    setGoalAll: () => { goalCalls++; return { ok: true, count: 1, spec: { kind: "diamond", need: 3 } }; },
    stopAll: () => { stopCalls++; return 1; },
  };
  const player = { id: "p_t2", typeId: "minecraft:player", location: { x: 0, y: 64, z: 0 } };

  // Chat Tools: stack conversions & probability
  const s1 = handleLizeChat(player, "リゼ、3スタック何個？", { manager, direct: true });
  assert.ok(s1 && s1.includes("192"), `expected 192, got: ${s1}`);
  const s2 = handleLizeChat(player, "リゼ、128個何スタック？", { manager, direct: true });
  assert.ok(s2 && s2.includes("2スタック"), `expected 2スタック, got: ${s2}`);
  const s3 = handleLizeChat(player, "リゼ、1/16の確率で32回当たる確率は？", { manager, direct: true });
  assert.ok(s3 && s3.includes("%"), `expected percentage, got: ${s3}`);

  // Chat Gate: quotes, hypotheticals, and negations must NEVER trigger commands
  handleLizeChat(player, "リゼ、「ダイヤ掘って」と言われた", { manager, direct: true });
  handleLizeChat(player, "リゼ、もし止まってと言ったらどうなる", { manager, direct: true });
  handleLizeChat(player, "リゼ、ダイヤ掘らないで", { manager, direct: true });
  assert.equal(goalCalls, 0, "Chat Gate must block quoted/hypothetical/negated goal orders");
  assert.equal(stopCalls, 0, "Chat Gate must block hypothetical stop");
});

test("21. v1.5.0 Tier 2 World Memory & Named Landmark Bookmarks persistence", () => {
  const dp = new Map();
  const world = {
    getDynamicProperty: (k) => dp.get(k),
    setDynamicProperty: (k, v) => dp.set(k, v),
  };
  const mem = createLizeMemory({ world });
  const goals = [];
  const bot = { id: "b_bm", ownerId: "p_bm", name: "リゼ", label: "待機中" };
  const manager = {
    bots: new Map([["b_bm", bot]]),
    setGoalAll: (oid, cmd) => { goals.push(cmd); return { ok: true, count: 1, spec: parseGoalCommand(cmd) }; },
  };
  const player = { id: "p_bm", typeId: "minecraft:player", location: { x: 120.4, y: 64, z: -80.2 }, dimension: { id: "minecraft:overworld" } };

  const rSave = handleLizeChat(player, "ここを拠点として覚えて", { manager, memory: mem, direct: true });
  assert.ok(rSave && rSave.includes("拠点") && rSave.includes("120"), `save failed: ${rSave}`);

  const rWhere = handleLizeChat(player, "拠点どこ？", { manager, memory: mem, direct: true });
  assert.ok(rWhere && rWhere.includes("120") && rWhere.includes("-81"), `where failed: ${rWhere}`);

  const rList = handleLizeChat(player, "覚えている場所を教えて", { manager, memory: mem, direct: true });
  assert.ok(rList && rList.includes("拠点"), `list failed: ${rList}`);

  const rGoto = handleLizeChat(player, "拠点へ行って", { manager, memory: mem, direct: true });
  assert.ok(rGoto && rGoto.includes("拠点"), `goto failed: ${rGoto}`);
  assert.equal(goals[0], "goto 120 64 -81");

  // Reload from DynamicProperty and verify bookmark survives
  const memReloaded = createLizeMemory({ world });
  const bm = memReloaded.getBookmark("p_bm", "拠点");
  assert.ok(bm && bm.x === 120 && bm.y === 64 && bm.z === -81);

  const rDel = handleLizeChat(player, "拠点を忘れて", { manager, memory: memReloaded, direct: true });
  assert.ok(rDel && rDel.includes("消去"), `delete failed: ${rDel}`);
  assert.equal(memReloaded.getBookmark("p_bm", "拠点"), null);
});

test("22. v1.5.0 Tier 2 Ambient Visual Polish & Rain Patter SFX", () => {
  // Homebow & dustoff pitch overlays via computeGestureRotation
  const hbRes = noteHomeArrival(createHomebowState(), { nowMs: 1000, deposited: true });
  assert.equal(hbRes.fired, true);
  const dfRes = noteWorkFinished(createDustoffState(), { nowMs: 1000, blocksBroken: 12, workKind: "mine" });
  assert.equal(dfRes.fired, true);

  const g = {
    deliverBowAt: null, nodAt: null, heed: null, orderLook: null, enderavert: null, gazeHint: null,
    idle: createIdleState(), nightwatch: createNightwatchState(), shiver: createShiverState(),
    homebow: hbRes.state, dustoff: dfRes.state, darkEntry: darkEntryInit(),
    idleSinceMs: null, lastAmbientSampleAt: 0,
  };
  const rot = computeGestureRotation(
    { x: 0, y: 0 },
    { x: 0, y: 64, z: 0 },
    { biomeId: "minecraft:snowy_taiga", timeOfDay: 16000, inWater: false, visibleHostiles: 0 },
    g,
    1450,
    false,
    false,
  );
  assert.ok(rot.x > 10, `homebow+dustoff should tilt pitch > 10 deg, got ${rot.x}`);

  // Rain patter SFX fires after arming + first delay when raining & exposed to sky
  const bus = createEventHookBus();
  attachLizeSfx({ hooks: bus });
  const sounds = [];
  const dim = { playSound: (id, loc, opts) => sounds.push({ id, loc, opts }) };
  const baseObs = { isRaining: true, exposedToSky: true, dimId: "minecraft:overworld", inWater: false, visibleHostiles: 0 };
  bus.emit("bot:brain_tick", { id: "b_rain", dim, sp: { x: 0, y: 64, z: 0 }, obs: baseObs, nowMs: 1000 });
  bus.emit("bot:brain_tick", { id: "b_rain", dim, sp: { x: 0, y: 64, z: 0 }, obs: baseObs, nowMs: 1200 });
  bus.emit("bot:brain_tick", { id: "b_rain", dim, sp: { x: 0, y: 64, z: 0 }, obs: baseObs, nowMs: 3000 });
  assert.ok(sounds.some((s) => s.id === "liquid.water"), "rainpatter should play soft liquid.water sound");
});

test("23. v1.5.0 Tier 2 Remote UI inventory summary & strict invariants", () => {
  const slots = [
    { typeId: "minecraft:diamond", amount: 12 },
    { typeId: "minecraft:iron_pickaxe", amount: 1 },
    { typeId: "minecraft:cobblestone", amount: 64 },
  ];
  const bot = { sim: { getComponent: () => ({ container: { size: 3, getItem: (i) => slots[i] } }) } };
  const txt = formatBotInventorySummary(bot);
  assert.ok(txt.includes("cobblestone: 64個") && txt.includes("diamond: 12個"), `unexpected summary: ${txt}`);

  // Re-verify zero .teleport( in body_adapter.js
  const ba = fs.readFileSync("BP/scripts/runtime/body_adapter.js", "utf8");
  assert.equal((ba.match(/\.teleport\(/g) || []).length, 0);
});


test("24. v1.6.0 Tier 3 gen_speech casual conversation & categorized inventory summary", () => {
  const bot = {
    id: "b_t3", ownerId: "p_t3", name: "リゼ", label: "待機中",
    lastObs: { invCounts: { "minecraft:diamond": 6, "minecraft:oak_log": 16, "minecraft:bread": 4 } },
    sim: {
      getComponent: () => ({
        container: {
          size: 3,
          getItem: (i) => ([
            { typeId: "minecraft:diamond", amount: 6 },
            { typeId: "minecraft:oak_log", amount: 16 },
            { typeId: "minecraft:bread", amount: 4 },
          ][i]),
        },
      }),
    },
  };
  const manager = { bots: new Map([["b_t3", bot]]) };
  const player = { id: "p_t3", typeId: "minecraft:player", location: { x: 0, y: 64, z: 0 } };

  const c1 = handleLizeChat(player, "リゼ、コーヒー飲もう", { manager, direct: true });
  assert.ok(c1 && c1.startsWith("§b<リゼ>§r ") && c1.length > 12, `unexpected coffee reply: ${c1}`);

  const c2 = handleLizeChat(player, "リゼ、ただいま", { manager, direct: true });
  assert.ok(c2 && c2.startsWith("§b<リゼ>§r ") && c2.length > 12, `unexpected welcome_back reply: ${c2}`);

  const catChat = handleLizeChat(player, "リゼ、持ち物をカテゴリ別に教えて", { manager, direct: true });
  assert.ok(catChat && catChat.includes("カテゴリ別"), `unexpected categorized chat: ${catChat}`);

  const uiSummary = formatBotInventorySummary(bot);
  assert.ok(uiSummary.includes("【") && uiSummary.includes("diamond: 6個"), `unexpected categorized UI summary: ${uiSummary}`);
});

test("25. v1.6.0 Tier 3 opportunistic resource memory via mine:done", () => {
  resetResourceMemory();
  const bus = createEventHookBus();
  const bot = { id: "b_rm", ownerId: "p_rm", name: "リゼ", label: "採掘中" };
  const manager = { bots: new Map([["b_rm", bot]]) };
  const player = { id: "p_rm", typeId: "minecraft:player", location: { x: 0, y: 64, z: 0 }, sendMessage() {} };
  attachLizeDialogue({ hooks: bus, world: { getAllPlayers: () => [player] }, manager });

  bus.emit("mine:done", { id: "b_rm", dim: { id: "minecraft:overworld" }, cell: { x: 20, y: -54, z: 10 }, typeId: "minecraft:deepslate_diamond_ore" });
  const r = handleLizeChat(player, "リゼ、見つけた資源を教えて", { manager, direct: true });
  assert.ok(r && r.includes("1箇所"), `expected 1 remembered resource spot, got: ${r}`);
});

test("26. v1.6.0 Tier 3 micro-gestures (homesight, wakestretch) & strict invariants", () => {
  const hs = createHomesightState();
  const r1 = noteHomesight(hs, { distHome: 6, homeRegistered: true, dimensionSame: true, suppressed: false }, 1000);
  assert.equal(r1.fired, true);

  const ws = createWakestretchState();
  noteWakestretch(ws, { idle: true }, 0);
  const r2 = noteWakestretch(ws, { idle: false }, 65000);
  assert.equal(r2.fired, true);

  const g = {
    deliverBowAt: null, nodAt: null, heed: null, orderLook: null, enderavert: null, gazeHint: null,
    homesight: hs, wakestretch: ws, lastAmbientSampleAt: 999999,
  };
  const rot = computeGestureRotation({ x: 0, y: 0 }, { x: 0, y: 64, z: 0 }, null, g, 1300, false, false);
  assert.ok(rot.x > 4, `homesight should tilt pitch > 4 deg, got ${rot.x}`);

  // Strict invariants: zero .teleport( in body_adapter.js & zero lize/* imports in core
  const ba = fs.readFileSync("BP/scripts/runtime/body_adapter.js", "utf8");
  assert.equal((ba.match(/\.teleport\(/g) || []).length, 0);
  for (const dir of ["BP/scripts/lize_nav", "BP/scripts/lize_core"]) {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".js")) continue;
      const body = fs.readFileSync(`${dir}/${file}`, "utf8");
      assert.ok(!body.includes("../lize/"), `${dir}/${file} must not import lize/*`);
    }
  }
});

test("27. v1.6.1 death puppet sync + orphan GC, safe remote recall & LIZE water surfacing", () => {
  const bus = createEventHookBus();
  const puppetLayer = attachLizeVisualPuppet({ hooks: bus });
  const removedEntities = [];
  const activePuppet = { id: "pup_active", dimension: { id: "minecraft:overworld" }, isValid: () => true, remove() { removedEntities.push(this.id); }, setProperty() {}, teleport() {} };
  const orphanPuppet = { id: "pup_orphan", dimension: { id: "minecraft:overworld" }, isValid: () => true, remove() { removedEntities.push(this.id); } };
  let simValid = true;
  let simHp = 20;
  let simJumps = 0;
  let simKbs = 0;
  const sim = {
    id: "sim_d",
    dimension: {
      id: "minecraft:overworld",
      spawnEntity: () => activePuppet,
      getBlock: ({ y }) => ({ typeId: y <= 63 ? "minecraft:water" : "minecraft:air" }),
      getEntities: () => [activePuppet, orphanPuppet],
    },
    location: { x: 0.5, y: 62, z: 0.5 },
    isValid: () => simValid,
    getComponent: (k) => (k === "minecraft:health" ? { currentValue: simHp } : null),
    jump() { simJumps++; },
    applyKnockback() { simKbs++; },
    addEffect() {},
    stopMoving() {},
    stopBreakingBlock() {},
  };
  const removedSims = [];
  const mgr = createBotManager({
    mc: {},
    gt: { removeSimulatedPlayer: (s) => removedSims.push(s.id) },
    system: { currentTick: 10 },
    hooks: bus,
  });
  mgr.bots.set("sim_d", {
    id: "sim_d", ownerId: "p1", name: "リゼ", sim, lizeNav: createLizeNavState(),
    phyDest: null, activeBreak: null, label: "待機中",
  });
  bus.emit("bot:spawned", { id: "sim_d", ownerId: "p1", sim, dim: sim.dimension, label: "待機中", name: "リゼ" });

  // Always-float rule: even with phyDest=null (idle/replanning) in water, driveMotion2Tick calls sim.jump()
  mgr.driveMotion2Tick();
  assert.ok(simJumps >= 1 || simKbs >= 1, "bot must float/ascend in water even when phyDest is null");

  // Orphan GC removes orphanPuppet while keeping activePuppet
  const fakeWorld = { getDimension: (id) => (id === "minecraft:overworld" ? sim.dimension : { getEntities: () => [] }) };
  const gcCount = puppetLayer.reconcilePuppets(fakeWorld, new Set(mgr.bots.keys()));
  assert.equal(gcCount, 1);
  assert.ok(removedEntities.includes("pup_orphan"));
  assert.ok(!removedEntities.includes("pup_active"));

  // entityDie cleans up BOTH sim and activePuppet
  assert.equal(mgr.handleEntityDie(sim), true);
  assert.equal(mgr.bots.size, 0);
  assert.ok(removedSims.includes("sim_d"));
  assert.ok(removedEntities.includes("pup_active"));

  // Open-water WorldSurvivalChain triggers at submergedMs >= 4000 with underwater_surface
  const wsc = WorldSurvivalChain();
  const openWaterRead = (_x, y, _z) => (y <= 63 ? "minecraft:water" : "minecraft:air");
  assert.equal(wsc.getPriority({ botPos: { x: 0.5, y: 60, z: 0.5 }, readId: openWaterRead, submergedMs: 800 }), -1);
  assert.equal(wsc.getPriority({ botPos: { x: 0.5, y: 60, z: 0.5 }, readId: openWaterRead, submergedMs: 4500 }), 75);
  const surfAct = wsc.onTick({ botPos: { x: 0.5, y: 60, z: 0.5 }, readId: openWaterRead, submergedMs: 4500 });
  assert.equal(surfAct.reason, "underwater_surface");

  // LIZE pathfinder prefers surfacing (SwimUp) over diving along deep riverbed
  const riverRead = (x, y, _z) => {
    if (y <= 59) return "minecraft:sand";
    if (x >= 1 && x <= 5 && y <= 62) return "minecraft:water";
    if ((x <= 0 || x >= 6) && y <= 62) return "minecraft:grass_block";
    return "minecraft:air";
  };
  const bst = createLizeNavState();
  advanceSearch(bst, GoalBlock(6, 63, 0), {
    readId: riverRead,
    botPos: { x: 1.5, y: 60, z: 0.5 },
    maxPerTick: 400,
    maxTotal: 400,
  });
  assert.ok(bst.path.length > 0, "should find river crossing path");
  assert.equal(bst.path[0].mv, "SwimUp", `expected SwimUp first from riverbed, got ${bst.path[0].mv}`);

  // Safe recall rejects lava and finds dry land
  const safeRead = (x, y, z) => {
    if (y === 63) return (x === 2 && z === 0) ? "minecraft:lava" : "minecraft:stone";
    return y < 63 ? "minecraft:stone" : "minecraft:air";
  };
  const dest = findSafeRecallPos(safeRead, { x: 0.5, y: 64, z: 0.5 }, 0);
  assert.ok(dest && !(Math.floor(dest.x) === 2 && Math.floor(dest.z) === 0), "must avoid lava landing");
});


test("28. v1.6.3 craft pre-check/stack-merge, squad diamond armor pool, label sync, puppet 2-way inv & 7-btn GUI", () => {
  class FakeItemStack {
    constructor(typeId, amount = 1) {
      this.typeId = typeId;
      this.amount = amount;
    }
  }
  const fakeMc = { ItemStack: FakeItemStack };
  function makeContainer(size, initial = []) {
    const slots = new Array(size).fill(null);
    for (let i = 0; i < initial.length; i++) slots[i] = initial[i] ? new FakeItemStack(initial[i].typeId, initial[i].amount) : null;
    return {
      size,
      get emptySlotsCount() { return slots.filter((s) => !s).length; },
      getItem: (i) => slots[i] || null,
      setItem: (i, it) => { slots[i] = it ? new FakeItemStack(it.typeId, it.amount) : null; },
      addItem: (it) => {
        for (let i = 0; i < size; i++) {
          if (slots[i] && slots[i].typeId === it.typeId && slots[i].amount + it.amount <= 64) {
            slots[i].amount += it.amount;
            return undefined;
          }
        }
        for (let i = 0; i < size; i++) {
          if (!slots[i]) {
            slots[i] = new FakeItemStack(it.typeId, it.amount);
            return undefined;
          }
        }
        return it;
      },
      _slots: slots,
    };
  }
  function makeSim(id, slots) {
    const cont = makeContainer(36, slots);
    return {
      id,
      dimension: { id: "minecraft:overworld" },
      location: { x: 0, y: 64, z: 0 },
      isValid: () => true,
      nameTag: "",
      getComponent: (k) => (k === "minecraft:inventory" ? { container: cont } : null),
      _cont: cont,
    };
  }

  // (a) applyCraftRecipe pre-check: missing fuel must NOT consume raw_iron
  const simNoFuel = makeSim("s_nf", [{ typeId: "minecraft:raw_iron", amount: 5 }]);
  const okNoFuel = applyCraftRecipe(simNoFuel, "smelt_iron", fakeMc);
  assert.equal(okNoFuel, false, "smelt without coal must fail");
  assert.equal(simNoFuel._cont.getItem(0)?.amount, 5, "raw_iron must NOT be consumed on failed smelt");

  // (b) applyCraftRecipe stack-merge: 0 empty slots but existing iron_ingot < 64 still succeeds
  const fullSlots = Array.from({ length: 36 }, (_, i) => {
    if (i === 0) return { typeId: "minecraft:raw_iron", amount: 3 };
    if (i === 1) return { typeId: "minecraft:coal", amount: 3 };
    if (i === 2) return { typeId: "minecraft:iron_ingot", amount: 4 };
    return { typeId: "minecraft:cobblestone", amount: 64 };
  });
  const simFull = makeSim("s_full", fullSlots);
  assert.equal(simFull._cont.emptySlotsCount, 0);
  const okMerge = applyCraftRecipe(simFull, "smelt_iron", fakeMc);
  assert.equal(okMerge, true, "smelt should succeed by merging into existing iron_ingot stack");
  assert.equal(simFull._cont.getItem(2)?.amount, 5);

  // (c) craftSquadDiamondArmor pools 6 bots x 4 diamonds = 24 -> crafts full armor set
  const squad = Array.from({ length: 6 }, (_, i) => ({
    id: `sq_${i}`,
    sim: makeSim(`sq_${i}`, [{ typeId: "minecraft:diamond", amount: 4 }]),
  }));
  const craftedArmor = craftSquadDiamondArmor(squad[0].sim, squad, fakeMc);
  assert.equal(craftedArmor, true, "should pool 24 diamonds across 6 bots and craft all 4 armor pieces");
  const leaderTypes = squad[0].sim._cont._slots.filter(Boolean).map((s) => s.typeId);
  for (const piece of ["minecraft:diamond_helmet", "minecraft:diamond_chestplate", "minecraft:diamond_leggings", "minecraft:diamond_boots"]) {
    assert.ok(leaderTypes.includes(piece), `missing ${piece}`);
  }

  // (d) syncPuppetInventory 2-way sync (bot -> puppet, then player takes from puppet -> bot)
  const simInv = makeSim("s_sync", [{ typeId: "minecraft:diamond", amount: 7 }]);
  const pupCont = makeContainer(27, []);
  const puppet = { getComponent: (k) => (k === "minecraft:inventory" ? { container: pupCont } : null) };
  const rec = { lastInvSyncAt: 0 };
  syncPuppetInventory(puppet, simInv, fakeMc, rec, 1000);
  assert.equal(pupCont.getItem(0)?.typeId, "minecraft:diamond");
  assert.equal(pupCont.getItem(0)?.amount, 7);
  // Player takes 4 diamonds from puppet slot 0 (leaving 3)
  pupCont.setItem(0, new FakeItemStack("minecraft:diamond", 3));
  syncPuppetInventory(puppet, simInv, fakeMc, rec, 1500);
  assert.equal(simInv._cont.getItem(0)?.amount, 3, "player edit in puppet container must sync back to sim");

  // (e) BP/entities/lize.json has native 27-slot inventory, 0.6x1.8 collision_box, no duplicate lize family
  const lizeEntity = JSON.parse(fs.readFileSync("BP/entities/lize.json", "utf8"));
  const comps = lizeEntity["minecraft:entity"].components;
  assert.deepEqual(comps["minecraft:type_family"].family, ["lize", "humanoid"]);
  assert.deepEqual(comps["minecraft:collision_box"], { width: 0.6, height: 1.8 });
  assert.equal(comps["minecraft:inventory"].inventory_size, 27);
  assert.equal(comps["minecraft:inventory"].private, false);

  // (f) openSwarmMenu has exactly 7 buttons and no X-ray button
  const buttons = [];
  const fakeUi = {
    ActionFormData: class {
      title() { return this; }
      body() { return this; }
      button(label) { buttons.push(label); return this; }
      show() { return Promise.resolve({ canceled: true }); }
    },
  };
  openSwarmMenu(
    { id: "p_gui", sendMessage() {} },
    { ui: fakeUi, manager: { bots: new Map(), listStatus: () => [] } },
  );
  assert.equal(buttons.length, 7, `expected 7 remote menu buttons, got ${buttons.length}: ${buttons.join(", ")}`);
  assert.ok(!buttons.some((b) => /x-?ray/i.test(b)), "X-ray button must be removed from remote GUI");

  // (g) body_adapter.js emits no goal:done on deliver_to_player / deposit_chest & zero .teleport(
  const ba = fs.readFileSync("BP/scripts/runtime/body_adapter.js", "utf8");
  assert.equal((ba.match(/\.teleport\(/g) || []).length, 0);
  assert.ok(ba.includes('setBotLabel(st, "手渡し完了")'), "deliver_to_player must update label to 手渡し完了");
});


test("29. v1.6.4 no underwater_air_pocket, deep shore surfacing, ceiling dig-up, flowing water penalty & ShoreClimb push", () => {
  // (a) underwater_air_pocket is completely removed from task_runner.js and body_adapter.js
  const tr = fs.readFileSync("BP/scripts/lize_core/task_runner.js", "utf8");
  const ba = fs.readFileSync("BP/scripts/runtime/body_adapter.js", "utf8");
  assert.ok(!tr.includes("underwater_air_pocket"), "underwater_air_pocket must be removed from task_runner.js");
  assert.ok(!ba.includes("underwater_air_pocket"), "underwater_air_pocket must be removed from body_adapter.js");

  // (b) Deep open water (15m deep) with dry shore at surface targets shore & never places dirt
  const wsc = WorldSurvivalChain();
  const deepWithShore = (x, y, z) => {
    if (y <= 63 && x === 0 && z === 0) return "minecraft:water";
    if (y === 62 && x === 2 && z === 0) return "minecraft:grass_block";
    if (y <= 61 && x === 1 && z === 0) return "minecraft:dirt";
    if (y >= 63 && x === 2 && z === 0) return "minecraft:air";
    return y <= 63 ? "minecraft:water" : "minecraft:air";
  };
  assert.equal(wsc.getPriority({ botPos: { x: 0.5, y: 49, z: 0.5 }, readId: deepWithShore, submergedMs: 4500 }), 75);
  const deepAct = wsc.onTick({ botPos: { x: 0.5, y: 49, z: 0.5 }, readId: deepWithShore, submergedMs: 4500 });
  assert.equal(deepAct.op, "goal");
  assert.equal(deepAct.reason, "underwater_surface");
  assert.equal(deepAct.allowDig, true, "allowDig should enable after submergedMs >= 2000");
  assert.equal(deepAct.allowPlace, true, "allowPlace should enable after submergedMs >= 2000");
  assert.equal(Math.floor(deepAct.goal.x), 2, "should target nearest dry shore at x=2");

  // (c) Fully sealed underwater cave digs up through ceiling instead of placing dirt
  const sealedCave = (_x, y, _z) => (y <= 51 ? "minecraft:water" : "minecraft:stone");
  const digAct = wsc.onTick({ botPos: { x: 0.5, y: 50, z: 0.5 }, readId: sealedCave, submergedMs: 3000 });
  assert.equal(digAct.op, "break");
  assert.equal(digAct.reason, "underwater_dig_up");
  assert.equal(digAct.cell.y, 52);

  // (d) Pathfinder avoids flowing_water (higher cost) in favor of calm water
  const splitRiver = (x, y, z) => {
    if (y <= 62) return "minecraft:stone";
    if (y === 63) {
      if (x === 0 && z === 0) return "minecraft:water";
      if (x === 1 && z === 0) return "minecraft:flowing_water";
      if (x >= 0 && x <= 2 && z === 1) return "minecraft:water";
      if (x === 2 && z === 0) return "minecraft:water";
      return "minecraft:stone";
    }
    return "minecraft:air";
  };
  const nav = createLizeNavState();
  advanceSearch(nav, GoalBlock(2, 63, 0), { readId: splitRiver, botPos: { x: 0.5, y: 63, z: 0.5 }, maxPerTick: 200, maxTotal: 200 });
  assert.ok(nav.path.length > 0, "should find path across river");

  // (e) 1-tick buoyancy jump in emitVisual1Tick & ShoreClimb +0.75m overshoot in stepMotionBot
  let jumps = 0;
  let lastMove = null;
  const sim = {
    id: "sim_sc",
    dimension: {
      id: "minecraft:overworld",
      getBlock: ({ x, y }) => {
        if (x === 0 && y === 63) return { typeId: "minecraft:flowing_water" };
        if (x === 1 && y === 63) return { typeId: "minecraft:grass_block" };
        return { typeId: "minecraft:air" };
      },
    },
    location: { x: 0.5, y: 63.2, z: 0.5 },
    isValid: () => true,
    jump() { jumps++; },
    lookAtLocation() {},
    moveToLocation(loc) { lastMove = loc; },
  };
  const mgr = createBotManager({ mc: {}, gt: {}, system: { currentTick: 1 }, hooks: createEventHookBus() });
  mgr.bots.set("sim_sc", {
    id: "sim_sc", ownerId: "p1", name: "リゼ", sim, lizeNav: createLizeNavState(),
    phyDest: { x: 1.5, y: 64, z: 0.5 }, phyJump: true, phyMv: "ShoreClimb", phyAt: Date.now(),
    inWater: true, activeBreak: null, label: "水面浮上",
  });
  mgr.driveMotion2Tick();
  assert.ok(lastMove && lastMove.x > 2.0, `ShoreClimb must overshoot bank edge (>2.0), got ${lastMove?.x}`);
  const beforeVisualJumps = jumps;
  mgr.emitVisual1Tick();
  assert.equal(jumps, beforeVisualJumps, "emitVisual1Tick must not duplicate swim/jump control");
});


test("30. v1.6.5 addItemStacked, compactInventory & ensureFreeSlot auto-compaction", () => {
  class FakeItemStack {
    constructor(typeId, amount = 1) { this.typeId = typeId; this.amount = amount; }
  }
  const fakeMc = { ItemStack: FakeItemStack };
  function makeCont(size, initial = []) {
    const slots = new Array(size).fill(null);
    for (let i = 0; i < initial.length; i++) slots[i] = initial[i] ? new FakeItemStack(initial[i].typeId, initial[i].amount) : null;
    return {
      size,
      getItem: (i) => slots[i] || null,
      setItem: (i, it) => { slots[i] = it ? new FakeItemStack(it.typeId, it.amount) : null; },
      _slots: slots,
    };
  }

  // (a) addItemStacked merges 10 separate cobblestone x1 pickups into a single slot (skipping idle slot 8)
  const c1 = makeCont(36, []);
  for (let k = 0; k < 10; k++) {
    const rem = addItemStacked(c1, new FakeItemStack("minecraft:cobblestone", 1), fakeMc);
    assert.equal(rem, undefined);
  }
  assert.equal(c1.getItem(0)?.typeId, "minecraft:cobblestone");
  assert.equal(c1.getItem(0)?.amount, 10);
  assert.equal(c1.getItem(1), null, "must not fragment into slot 1");
  assert.equal(c1.getItem(8), null, "must keep idle slot 8 empty");

  // (b) compactInventory merges 17 fragmented cobble x1 + cobble x8 + 3 raw_iron x1 into 2 slots
  const frag = [
    { typeId: "minecraft:cobblestone", amount: 8 },
    ...Array.from({ length: 17 }, () => ({ typeId: "minecraft:cobblestone", amount: 1 })),
    ...Array.from({ length: 3 }, () => ({ typeId: "minecraft:raw_iron", amount: 1 })),
  ];
  const c2 = makeCont(27, frag);
  const freed = compactInventory(c2, fakeMc);
  assert.equal(freed, 19, `expected 19 slots freed, got ${freed}`);
  const nonEmpty = c2._slots.filter(Boolean);
  assert.equal(nonEmpty.length, 2);
  assert.equal(nonEmpty.find((s) => s.typeId === "minecraft:cobblestone")?.amount, 25);
  assert.equal(nonEmpty.find((s) => s.typeId === "minecraft:raw_iron")?.amount, 3);

  // (c) ensureFreeSlot compacts fragmented full inventory WITHOUT dropping items
  const fullFrag = Array.from({ length: 27 }, () => ({ typeId: "minecraft:cobblestone", amount: 1 }));
  const c3 = makeCont(27, fullFrag);
  assert.equal(ensureFreeSlot(c3, fakeMc), true);
  const totalCobble = c3._slots.filter(Boolean).reduce((a, b) => a + b.amount, 0);
  assert.equal(totalCobble, 27, "ensureFreeSlot should compact rather than discard cobblestone");

  // (d) applyCraftRecipe stacks crafted planks/sticks via addItemStacked (never calling cont.addItem)
  const c4 = makeCont(36, [
    { typeId: "minecraft:oak_log", amount: 2 },
    { typeId: "minecraft:oak_planks", amount: 4 },
  ]);
  const sim4 = { getComponent: () => ({ container: c4 }) };
  assert.equal(applyCraftRecipe(sim4, "planks", fakeMc), true);
  assert.equal(c4.getItem(1)?.amount, 8, "crafted planks must stack into existing planks slot");
});


test("31. v1.6.6 combat system (creeper/low-HP/ranged/owner-guard/strafe/weapon/armor/sword/eat) & Plan B equip UI", () => {
  class FakeItemStack {
    constructor(typeId, amount = 1) { this.typeId = typeId; this.amount = amount; }
  }
  const fakeMc = {
    ItemStack: FakeItemStack,
    EquipmentSlot: { Head: "Head", Chest: "Chest", Legs: "Legs", Feet: "Feet", Mainhand: "Mainhand", Offhand: "Offhand" },
  };
  const basePos = { x: 0, y: 64, z: 0 };

  // (a) Creeper <= 6.5m -> absolute flee
  const aCreep = decideCombatAction({
    botPos: basePos, hpRatio: 1,
    nearestCreeper: { id: "c1", typeId: "minecraft:creeper", x: 5, y: 64, z: 0, dist: 5.0 },
  });
  assert.equal(aCreep?.reason, "creeper_flee");

  // (b) Low HP < 0.40 with hostile <= 9m -> tactical retreat
  const aLow = decideCombatAction({
    botPos: basePos, hpRatio: 0.3,
    nearestHostile: { id: "z1", typeId: "minecraft:zombie", x: 4, y: 64, z: 0, dist: 4.0 },
  });
  assert.equal(aLow?.reason, "low_hp_flee");

  // (c) Ranged hostile (skeleton) at 8m -> active approach
  const aSkel = decideCombatAction({
    botPos: basePos, hpRatio: 1,
    nearestHostile: { id: "sk1", typeId: "minecraft:skeleton", x: 8, y: 64, z: 0, dist: 8.0 },
  });
  assert.equal(aSkel?.reason, "combat_approach");

  // (d) Owner guard threat at 7m -> active approach; <= 3.1m -> attack
  const aGuard = decideCombatAction({
    botPos: basePos, hpRatio: 1,
    ownerThreat: { id: "z2", typeId: "minecraft:zombie", x: 2.5, y: 64, z: 0, dist: 2.5, ownerDist: 2.0 },
  });
  assert.equal(aGuard?.op, "attack");

  // (e) Hit-and-strafe spacing: <2.0m steps back, 2.5m crit-jumps
  const sClose = computeCombatStrafeTarget({ x: 0, y: 64, z: 0 }, { x: 1.2, y: 64, z: 0 }, 0);
  assert.ok(sClose && sClose.dest.x < 0, `expected backstep x<0, got ${sClose?.dest?.x}`);
  assert.equal(sClose.jump, false);
  const sOpt = computeCombatStrafeTarget({ x: 0, y: 64, z: 0 }, { x: 2.6, y: 64, z: 0 }, 0);
  assert.equal(sOpt?.jump, true);

  // (f) equipBestWeaponInHotbar picks diamond_sword over stone_pickaxe & moves from backpack to hotbar
  const slots = new Array(36).fill(null);
  slots[0] = new FakeItemStack("minecraft:stone_pickaxe", 1);
  slots[15] = new FakeItemStack("minecraft:diamond_sword", 1);
  slots[16] = new FakeItemStack("minecraft:iron_chestplate", 1);
  slots[17] = new FakeItemStack("minecraft:diamond_helmet", 1);
  const worn = {};
  const cont = {
    size: 36,
    getItem: (i) => slots[i] || null,
    setItem: (i, it) => { slots[i] = it || null; },
  };
  const eq = {
    getEquipment: (k) => worn[k] || null,
    setEquipment: (k, it) => { worn[k] = it || null; },
  };
  const sim = {
    id: "sim_c", selectedSlotIndex: 8,
    getComponent: (k) => (k === "minecraft:inventory" ? { container: cont } : k === "minecraft:equippable" ? eq : null),
  };
  const bestW = equipBestWeaponInHotbar(sim);
  assert.equal(bestW, "minecraft:diamond_sword");
  assert.ok(sim.selectedSlotIndex >= 0 && sim.selectedSlotIndex < 9);
  assert.equal(cont.getItem(sim.selectedSlotIndex)?.typeId, "minecraft:diamond_sword");

  // (g) equipBestArmorOnSim equips into virtual armor store & keeps sim physical equippable empty (zero floating armor)
  const eqCount = equipBestArmorOnSim(sim, fakeMc);
  assert.equal(eqCount, 2);
  assert.equal(sim.__lizeEquippedArmor?.Head?.typeId, "minecraft:diamond_helmet");
  assert.equal(sim.__lizeEquippedArmor?.Chest?.typeId, "minecraft:iron_chestplate");
  assert.equal(worn.Head || null, null);
  assert.equal(worn.Chest || null, null);

  // (h) pickSwordCraftRecipe & sword crafting
  assert.equal(pickSwordCraftRecipe({ "minecraft:iron_ingot": 5, "minecraft:stick": 1 }), "iron_sword");
  assert.equal(pickSwordCraftRecipe({ "minecraft:iron_sword": 1, "minecraft:iron_ingot": 10, "minecraft:stick": 2 }), null);
  const cSw = new Array(36).fill(null);
  cSw[0] = new FakeItemStack("minecraft:cobblestone", 6);
  cSw[1] = new FakeItemStack("minecraft:stick", 2);
  const simSw = { getComponent: () => ({ container: { size: 36, getItem: (i) => cSw[i], setItem: (i, it) => { cSw[i] = it || null; } } }) };
  assert.equal(applyCraftRecipe(simSw, "stone_sword", fakeMc), true);
  assert.ok(cSw.some((s) => s?.typeId === "minecraft:stone_sword"));

  // (i) Plan B openBotEquipmentMenu shows all 6 equipment slots + Close button
  const equipBtns = [];
  const fakeUi = {
    ActionFormData: class {
      title() { return this; }
      body() { return this; }
      button(label) { equipBtns.push(label); return this; }
      show() { return Promise.resolve({ canceled: true }); }
    },
  };
  openBotEquipmentMenu({ id: "p_eq" }, { name: "リゼ", sim }, { ui: fakeUi, mc: fakeMc });
  assert.equal(equipBtns.length, 7, `expected 6 equip slots + Close, got ${equipBtns.length}`);
  assert.ok(equipBtns[0].includes("頭: diamond_helmet"), `unexpected Head label: ${equipBtns[0]}`);
});


test("32. v1.6.7 catalog blocks/mobs/~100 recipes, multi-step order queue, constraints & free-slot QA", () => {
  class FakeItemStack {
    constructor(typeId, amount = 1) { this.typeId = typeId; this.amount = amount; }
  }
  const fakeMc = { ItemStack: FakeItemStack };

  // (a) Amount parsing: 3スタック=192, 半スタック=32
  assert.equal(parseJapaneseAmount("砂を3スタック掘って"), 192);
  assert.equal(parseJapaneseAmount("松明を半スタック作って"), 32);

  // (b) Catalog-driven multi-step order queue + constraint extraction
  const q1 = parseOrderQueue("敵を無視して砂を30個掘ってからガラスを16個焼いて");
  assert.equal(q1.length, 2, `expected 2 queue steps, got ${q1.length}`);
  assert.equal(q1[0].kind, "collect_block");
  assert.equal(q1[0].targetId, "minecraft:sand");
  assert.equal(q1[0].need, 30);
  assert.equal(q1[0].constraint, "ignore");
  assert.equal(q1[1].kind, "craft");
  assert.equal(q1[1].targetId, "minecraft:glass");
  assert.equal(q1[1].need, 16);
  assert.equal(q1[1].constraint, "ignore");

  // (c) Mob hunting & armor set orders
  const qHunt = parseOrderQueue("牛を5頭狩って");
  assert.equal(qHunt[0]?.kind, "hunt");
  assert.equal(qHunt[0]?.need, 5);
  const qIronArmor = parseOrderQueue("鉄フル装備を作って");
  assert.equal(qIronArmor[0]?.kind, "armor_set");
  assert.equal(qIronArmor[0]?.pieces?.length, 4);

  // (d) Constraint "ignore" skips non-creeper combat while still fleeing creepers
  const ignoredZ = decideCombatAction({
    botPos: { x: 0, y: 64, z: 0 }, hpRatio: 1, combatConstraint: "ignore",
    nearestHostile: { id: "z1", typeId: "minecraft:zombie", x: 2, y: 64, z: 0, dist: 2.0 },
  });
  assert.equal(ignoredZ, null, "ignore constraint must skip engaging zombie");
  const creepFlee = decideCombatAction({
    botPos: { x: 0, y: 64, z: 0 }, hpRatio: 1, combatConstraint: "ignore",
    nearestCreeper: { id: "c1", typeId: "minecraft:creeper", x: 3, y: 64, z: 0, dist: 3.0 },
  });
  assert.equal(creepFlee?.reason, "creeper_flee", "ignore constraint must still flee creeper");

  // (e) CraftCatalogTask recursively resolves missing torch -> stick -> planks, then crafts via applyCatalogRecipe
  const runner = createDefaultTaskRunner(0);
  const actCraft = stepTaskRunner(runner, {
    goalSpec: { kind: "craft", targetId: "minecraft:torch", need: 4, label: "松明" },
    invCounts: { "minecraft:coal": 1, "minecraft:stick": 1 },
    botPos: { x: 0, y: 64, z: 0 },
    readId: () => "minecraft:air",
  });
  assert.equal(actCraft.op, "craft_catalog");
  assert.equal(actCraft.targetId, "minecraft:torch");

  const slots = new Array(36).fill(null);
  slots[0] = new FakeItemStack("minecraft:coal", 2);
  slots[1] = new FakeItemStack("minecraft:stick", 2);
  const simC = { getComponent: () => ({ container: { size: 36, getItem: (i) => slots[i], setItem: (i, it) => { slots[i] = it || null; } } }) };
  assert.equal(applyCatalogRecipe(simC, "minecraft:torch", RECIPE_CATALOG["minecraft:torch"], fakeMc), true);
  assert.ok(slots.some((s) => s?.typeId === "minecraft:torch" && s.amount === 4));

  // (f) HuntMobTask engages matching mob in nearbyEntities
  const actHunt = stepTaskRunner(createDefaultTaskRunner(0), {
    goalSpec: { kind: "hunt", targetId: "minecraft:cow", mobs: ["minecraft:cow"], need: 3, label: "牛" },
    invCounts: {},
    botPos: { x: 0, y: 64, z: 0 },
    nearbyEntities: [{ id: "cow_1", typeId: "minecraft:cow", location: { x: 2.0, y: 64, z: 0 } }],
    readId: () => "minecraft:air",
  });
  assert.equal(actHunt.op, "attack");
  assert.equal(actHunt.entityId, "cow_1");

  // (g) Free-slot QA in dialogue.js
  const bot = {
    id: "b_qa", ownerId: "p_qa", name: "リゼ", label: "採掘中",
    sim: { getComponent: () => ({ container: { size: 36, getItem: (i) => (i < 6 ? { typeId: "minecraft:stone", amount: 1 } : null) } }) },
  };
  const reply = handleLizeChat({ id: "p_qa", typeId: "minecraft:player" }, "リゼ、空き枠いくつ？", { manager: { bots: new Map([["b_qa", bot]]) }, direct: true });
  assert.ok(reply && reply.includes("30 / 36"), `expected 30 / 36 free slots, got: ${reply}`);
});

console.log(`ALL LIZE CORE TESTS PASSED (${pass} tests)`);


test("33. v1.6.8 unified puppet armor/tool sync, resistance defense & lowest missing bot number reuse", () => {
  // (a) allocateBotIndex reuses lowest missing index (e.g., Lize-3 dies -> next spawn is Lize-3, never Lize-12)
  const botsMap = new Map([
    ["b1", { index: 0, name: "リゼ" }],
    ["b2", { index: 1, name: "リゼ-2" }],
    ["b4", { index: 3, name: "リゼ-4" }],
    ["b5", { index: 4, name: "リゼ-5" }],
  ]);
  assert.equal(allocateBotIndex(botsMap), 2);
  botsMap.set("b3", { index: 2, name: "リゼ-3" });
  assert.equal(allocateBotIndex(botsMap), 5);
  botsMap.delete("b1"); // 1st bot dies -> index 0 reused
  assert.equal(allocateBotIndex(botsMap), 0);

  // (b) Armor defense points & resistance amplifier mapping
  const fullDiamond = {
    Head: { typeId: "minecraft:diamond_helmet" },
    Chest: { typeId: "minecraft:diamond_chestplate" },
    Legs: { typeId: "minecraft:diamond_leggings" },
    Feet: { typeId: "minecraft:diamond_boots" },
    Offhand: null,
  };
  assert.equal(armorDefenseTotal(fullDiamond), 20);
  assert.equal(armorResistanceAmplifier(20), 3);
  assert.equal(armorResistanceAmplifier(15), 2);
  assert.equal(armorResistanceAmplifier(11), 1);
  assert.equal(armorResistanceAmplifier(7), 0);
  assert.equal(armorResistanceAmplifier(0), -1);

  // (c) syncSimArmorDefense clears sim physical armor and applies/removes resistance
  const physWorn = { Head: { typeId: "minecraft:diamond_helmet" }, Chest: null, Legs: null, Feet: null, Offhand: null };
  const effects = new Map();
  const sim = {
    id: "sim33",
    location: { x: 0.5, y: 64, z: 0.5 },
    selectedSlotIndex: 8,
    nameTag: "",
    addEffect(name, _dur, opts) { effects.set(name, opts?.amplifier ?? 0); },
    removeEffect(name) { effects.delete(name); },
    getRotation() { return { x: 0, y: 45 }; },
    getComponent(id) {
      if (id === "minecraft:equippable") {
        return {
          getEquipment: (k) => physWorn[k] || null,
          setEquipment: (k, v) => { physWorn[k] = v || null; },
        };
      }
      if (id === "minecraft:inventory") {
        return { container: { size: 36, getItem: () => null, setItem: () => {} } };
      }
      return null;
    },
  };
  const fakeMc = {
    EquipmentSlot: { Mainhand: "Mainhand", Head: "Head", Chest: "Chest", Legs: "Legs", Feet: "Feet", Offhand: "Offhand" },
    ItemStack: class { constructor(typeId, amount = 1) { this.typeId = typeId; this.amount = amount; } },
  };
  assert.equal(syncSimArmorDefense(sim, fullDiamond, fakeMc), 3);
  assert.equal(physWorn.Head, null);
  assert.equal(effects.get("resistance"), 3);

  assert.equal(syncSimArmorDefense(sim, { Head: null, Chest: null, Legs: null, Feet: null, Offhand: null }, fakeMc), -1);
  assert.equal(effects.has("resistance"), false, "unarmored bot must remove resistance (H)");

  // (d) Visual puppet renders virtual armor & displayToolId, swings during activeCombatSwing, never sets lize:lent=true
  const bus = createEventHookBus();
  attachLizeVisualPuppet({ hooks: bus, mc: fakeMc });
  const puppetEquipped = {};
  const puppetEntity = {
    dimension: { id: "minecraft:overworld" },
    nameTag: "",
    props: {},
    isValid() { return true; },
    setProperty(k, v) { this.props[k] = v; },
    teleport() {},
    remove() {},
    getComponent(id) {
      return id === "minecraft:equippable"
        ? { setEquipment(sl, it) { puppetEquipped[sl] = it?.typeId || null; } }
        : null;
    },
  };
  const dim = { id: "minecraft:overworld", spawnEntity: () => puppetEntity };
  bus.emit("bot:spawned", { id: "sim33", sim, dim, label: "待機中", name: "リゼ-3", equippedArmor: fullDiamond, displayToolId: "minecraft:diamond_sword" });
  bus.emit("bot:visual_tick", {
    id: "sim33", sim, dim, sp: sim.location,
    activeBreak: false, activeCombatSwing: true, moving: false,
    equippedArmor: fullDiamond, displayToolId: "minecraft:diamond_sword",
    label: "戦闘中", name: "リゼ-3",
  });
  assert.equal(puppetEquipped.Head, "minecraft:diamond_helmet");
  assert.equal(puppetEquipped.Mainhand, "minecraft:diamond_sword");
  assert.equal(puppetEntity.props["lize:anim"], "work");
  assert.equal(puppetEntity.props["lize:lent"], false);
});


test("34. v1.6.9 custom entity replaceitem equipment sync when puppet has no EntityEquippableComponent", () => {
  const bus = createEventHookBus();
  attachLizeVisualPuppet({ hooks: bus, mc: {} });
  const cmds = [];
  const puppetEntity = {
    dimension: { id: "minecraft:overworld" },
    nameTag: "",
    props: {},
    isValid() { return true; },
    setProperty(k, v) { this.props[k] = v; },
    teleport() {},
    remove() {},
    runCommand(c) { cmds.push(c); },
    getComponent() { return undefined; }, // Real Bedrock custom entity returns undefined for minecraft:equippable!
  };
  const dim = { id: "minecraft:overworld", spawnEntity: () => puppetEntity };
  const armor = {
    Head: { typeId: "minecraft:diamond_helmet" },
    Chest: { typeId: "minecraft:diamond_chestplate" },
    Legs: null,
    Feet: null,
    Offhand: null,
  };
  const sim = {
    id: "sim34",
    location: { x: 1.5, y: 64, z: 1.5 },
    selectedSlotIndex: 8,
    nameTag: "",
    __lizeEquippedArmor: armor,
    addEffect() {},
    getRotation() { return { x: 0, y: 0 }; },
    getComponent(id) {
      if (id === "minecraft:inventory") return { container: { size: 36, getItem: () => null } };
      return null;
    },
  };
  bus.emit("bot:spawned", { id: "sim34", sim, dim, label: "待機中", name: "リゼ", equippedArmor: armor, displayToolId: "minecraft:iron_pickaxe" });
  assert.ok(cmds.includes("replaceitem entity @s slot.weapon.mainhand 0 minecraft:iron_pickaxe 1"));
  assert.ok(cmds.includes("replaceitem entity @s slot.armor.head 0 minecraft:diamond_helmet 1"));
  assert.ok(cmds.includes("replaceitem entity @s slot.armor.chest 0 minecraft:diamond_chestplate 1"));

  const beforeTick = cmds.length;
  bus.emit("bot:visual_tick", { id: "sim34", sim, dim, sp: sim.location, activeBreak: false, moving: false, equippedArmor: armor, displayToolId: "minecraft:iron_pickaxe", label: "待機中", name: "リゼ" });
  assert.equal(cmds.length, beforeTick, "unchanged equipment must emit 0 replaceitem commands");

  // Unequip helmet -> emits air replaceitem
  armor.Head = null;
  bus.emit("bot:visual_tick", { id: "sim34", sim, dim, sp: sim.location, activeBreak: false, moving: false, equippedArmor: armor, displayToolId: "minecraft:iron_pickaxe", label: "待機中", name: "リゼ" });
  assert.ok(cmds.includes("replaceitem entity @s slot.armor.head 0 air"));
});


test("35. v1.7.0 Step 1 BDS fixes: no false beat_minecraft done, safe land/surface spawn, combat LOS/ban & ocean swim", () => {
  // (a) BeatMinecraftTask with 6 raw_iron + stone pickaxe must NOT emit op:"done"
  const dragonTask = BeatMinecraftTask("beat_minecraft");
  const readAir = () => "minecraft:air";
  const rIron = resolveTaskTree(dragonTask, {
    invCounts: { "minecraft:stone_pickaxe": 1, "minecraft:raw_iron": 6, "minecraft:coal": 2, "minecraft:cobblestone": 10, "minecraft:stick": 4 },
    pickLevel: 2,
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: readAir,
    dimId: "minecraft:overworld",
    userState: createUserTaskState(0),
  });
  assert.notEqual(rIron?.op, "done", "6 raw_iron must never prematurely finish beat_minecraft");
  assert.equal(rIron?.op, "smelt_iron");

  const rDia = resolveTaskTree(dragonTask, {
    invCounts: { "minecraft:iron_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:diamond": 3, "minecraft:stick": 4 },
    pickLevel: 3,
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: readAir,
    dimId: "minecraft:overworld",
    userState: createUserTaskState(0),
  });
  assert.notEqual(rDia?.op, "done", "3 diamond must craft diamond_pickaxe, not finish beat_minecraft");
  assert.equal(rDia?.op, "craft");
  assert.equal(rDia?.recipe, "diamond_pickaxe");

  // (b) findSafeSpawnPos avoids lake bottom & picks dry shore or water surface
  const lakeWithShore = (x, y, z) => {
    if (x === 3 && z === 0) return y <= 63 ? "minecraft:grass_block" : "minecraft:air";
    if (y <= 55) return "minecraft:dirt";
    if (y <= 62) return "minecraft:water";
    return "minecraft:air";
  };
  const shorePos = findSafeSpawnPos(lakeWithShore, { x: 0.5, y: 56, z: 0.5 }, 0);
  assert.equal(shorePos.x, 3.5);
  assert.equal(shorePos.y, 64);

  const openOcean = (_x, y, _z) => (y <= 55 ? "minecraft:sand" : y <= 62 ? "minecraft:water" : "minecraft:air");
  const surfPos = findSafeSpawnPos(openOcean, { x: 0.5, y: 56, z: 0.5 }, 0);
  assert.equal(surfPos.y, 63, "open ocean must spawn at surface y=63, never lake bottom y=56");

  // (c) Combat LOS ignores hostiles behind solid cave walls & bans unreachable entities
  const wallBetween = (x, y, z) => (x === 3 && y >= 63 && y <= 66 && z === 0 ? "minecraft:stone" : "minecraft:air");
  assert.equal(hasCombatLineOfSight(wallBetween, { x: 0.5, y: 64, z: 0.5 }, { x: 5.5, y: 64, z: 0.5 }), false);
  const actWall = decideCombatAction({
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: wallBetween,
    hpRatio: 1,
    nearestHostile: { id: "z_wall", typeId: "minecraft:zombie", x: 5.5, y: 64, z: 0.5, dist: 5.0 },
  });
  assert.equal(actWall, null, "hostile behind wall must be ignored");

  const actClear = decideCombatAction({
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: readAir,
    hpRatio: 1,
    nearestHostile: { id: "z_open", typeId: "minecraft:zombie", x: 5.0, y: 64, z: 0.5, dist: 4.5 },
  });
  assert.equal(actClear?.reason, "combat_approach");
  assert.equal(actClear?.targetEntityId, "z_open");

  const banned = new Map([["z_open", Date.now() + 10000]]);
  const actBanned = decideCombatAction({
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: readAir,
    hpRatio: 1,
    bannedCombatEntities: banned,
    nearestHostile: { id: "z_open", typeId: "minecraft:zombie", x: 5.0, y: 64, z: 0.5, dist: 4.5 },
  });
  assert.equal(actBanned, null, "banned combat entity must be skipped");

  // (d) WorldSurvivalChain triggers at 1600ms & swims horizontally in open ocean at surface
  const wsc = WorldSurvivalChain();
  const oceanCtx = {
    botPos: { x: 0.5, y: 61, z: 0.5 },
    readId: openOcean,
    submergedMs: 1600,
    userState: { exploreAngle: 0 },
  };
  assert.equal(wsc.getPriority(oceanCtx), 75);
  const swimAct = wsc.onTick(oceanCtx);
  assert.equal(swimAct.reason, "ocean_swim");
});

test("36. v1.7.0 P1-P5 refined BDS log-milestone fixes", () => {
  // P1: findSafeSpawnPos with topBlockFn avoids cave/lake and lands on dry surface
  const caveAndDry = (x, y, z) => {
    if (x === 2 && z === 0) return y <= 70 ? "minecraft:grass_block" : "minecraft:air";
    return y <= 60 ? "minecraft:stone" : (y <= 64 ? "minecraft:water" : "minecraft:air");
  };
  const topFn = (x, z) => (x === 2 && z === 0 ? { x, y: 70, z, typeId: "minecraft:grass_block" } : { x, y: 64, z, typeId: "minecraft:water" });
  const p1Pos = findSafeSpawnPos(caveAndDry, { x: 0.5, y: 50, z: 0.5 }, 0, topFn);
  assert.equal(p1Pos.x, 2.5);
  assert.equal(p1Pos.y, 71);

  // P2: suffocation prefers soft block over stone & emits allowBareHand: true
  const wsc = WorldSurvivalChain();
  const suffoRead = (x, y, z) => {
    if (x === 0 && y === 65 && z === 0) return "minecraft:stone";
    if (x === 1 && y === 65 && z === 0) return "minecraft:dirt";
    return "minecraft:stone";
  };
  const suffoCtx = { botPos: { x: 0.5, y: 64, z: 0.5 }, readId: suffoRead, submergedMs: 0, inWaterMs: 0, userState: {} };
  assert.equal(wsc.getPriority(suffoCtx), 75);
  const suffoAct = wsc.onTick(suffoCtx);
  assert.equal(suffoAct.op, "break");
  assert.equal(suffoAct.allowBareHand, true);
  assert.equal(suffoAct.cell.x, 1, "must prefer adjacent soft dirt at head height over stone");

  // P2/P3: ignoreFluidGuard lets underwater_dig_up break ceiling adjacent to water while default blocks it
  const ceilWater = (x, y, z) => {
    if (x === 0 && (y === 52 || y === 53) && z === 0) return "minecraft:dirt";
    if (y <= 52) return "minecraft:water";
    return "minecraft:air";
  };
  const losDefault = resolveLineOfSightBreakCell(ceilWater, { x: 0.5, y: 50.62, z: 0.5 }, { x: 0, y: 53, z: 0 });
  assert.equal(losDefault.blocked, true, "default LOS guard must block fluid-adjacent occluder below sea level");
  const losEscape = resolveLineOfSightBreakCell(ceilWater, { x: 0.5, y: 50.62, z: 0.5 }, { x: 0, y: 53, z: 0 }, { ignoreFluidGuard: true });
  assert.equal(losEscape.occluder?.y, 52, "ignoreFluidGuard must allow breaking fluid-adjacent occluder for underwater escape");

  // P3: underwater ceiling <= fy+4 emits direct op:break with allowBareHand + ignoreFluidGuard
  const uwCaveCeil = (_x, y, _z) => (y <= 51 ? "minecraft:water" : y <= 53 ? "minecraft:dirt" : "minecraft:air");
  const uwCeilCtx = { botPos: { x: 0.5, y: 50, z: 0.5 }, readId: uwCaveCeil, submergedMs: 900, inWaterMs: 900, userState: {} };
  assert.equal(wsc.getPriority(uwCeilCtx), 75, "ceilingBlocked triggers at submergedMs >= 800");
  const uwCeilAct = wsc.onTick(uwCeilCtx);
  assert.equal(uwCeilAct.op, "break");
  assert.equal(uwCeilAct.reason, "underwater_dig_up");
  assert.equal(uwCeilAct.allowBareHand, true);
  assert.equal(uwCeilAct.ignoreFluidGuard, true);

  // P3: surface stranded (inWater && !headSubmerged) triggers at inWaterMs >= 3000 & finds shore up to 24m
  const farShoreRead = (x, y, z) => {
    if (x >= 20 && z === 0) return y <= 63 ? "minecraft:grass_block" : "minecraft:air";
    if (x === 19 && z === 0 && y <= 61) return "minecraft:dirt";
    if (y <= 62) return "minecraft:water";
    return "minecraft:air";
  };
  const surfaceWaitCtx = { botPos: { x: 0.5, y: 62.5, z: 0.5 }, readId: farShoreRead, submergedMs: 0, inWaterMs: 2000, userState: {} };
  assert.equal(wsc.getPriority(surfaceWaitCtx), -1, "surface inWater < 3000ms must not trigger");
  const surfaceTrigCtx = { botPos: { x: 0.5, y: 62.5, z: 0.5 }, readId: farShoreRead, submergedMs: 0, inWaterMs: 3200, userState: {} };
  assert.equal(wsc.getPriority(surfaceTrigCtx), 75, "surface inWater >= 3000ms must trigger");
  const shoreAct = wsc.onTick(surfaceTrigCtx);
  assert.equal(shoreAct.reason, "underwater_surface");
  assert.equal(shoreAct.goal.x, 20, "must find dry shore at 20m within 24m radius");

  // P4: findNearestVisibleLog finds elevated log at dy=+9 within r<=8
  const tallLogRead = (x, y, z) => {
    if (x === 5 && z === 0 && y === 73) return "minecraft:oak_log";
    return y < 64 ? "minecraft:grass_block" : "minecraft:air";
  };
  const tallHit = findNearestVisibleLog(tallLogRead, { x: 0.5, y: 64, z: 0.5 }, 20);
  assert.ok(tallHit && tallHit.x === 5 && tallHit.y === 73, "must find elevated log at dy=+9");

  // P4: CollectWoodTask bans stalled log column after 8s of zero progress
  const woodTask = CollectWoodTask(4);
  const us = createUserTaskState(0);
  const stuckLogRead = (x, y, z) => {
    if (x === 7 && z === 0 && y >= 64 && y <= 66) return "minecraft:oak_log";
    return y < 64 ? "minecraft:grass_block" : "minecraft:air";
  };
  const gate = createTargetGateState();
  const a0 = woodTask.resolve({ botPos: { x: 0.5, y: 64, z: 0.5 }, readId: stuckLogRead, invCounts: {}, userState: us, gate, nowMs: 10000 });
  assert.equal(a0.op, "goal");
  assert.equal(a0.targetCell?.x, 7);
  const a1 = woodTask.resolve({ botPos: { x: 0.5, y: 64, z: 0.5 }, readId: stuckLogRead, invCounts: {}, userState: us, gate, nowMs: 18500 });
  assert.equal(a1.reason, "wood_explore", "stalled log column must be banned after 8s and switch to wood_explore");

  // P5: 2-ray melee LOS blocks floor-through cave enemy at dist<=3.1m while allowing 1-block slope
  const floorBetween = (x, y, z) => (y === 63 ? "minecraft:stone" : "minecraft:air");
  const actBelow = decideCombatAction({
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: floorBetween,
    hpRatio: 1,
    nearestHostile: { id: "z_cave", typeId: "minecraft:zombie", x: 0.5, y: 61.5, z: 0.5, dist: 2.5 },
  });
  assert.equal(actBelow, null, "melee enemy beneath solid floor must be blocked by 2-ray LOS");

  const slopeStep = (x, y, z) => (x === 2 && y === 64 && z === 0 ? "minecraft:grass_block" : (y < 64 ? "minecraft:grass_block" : "minecraft:air"));
  const actSlope = decideCombatAction({
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: slopeStep,
    hpRatio: 1,
    nearestHostile: { id: "z_slope", typeId: "minecraft:zombie", x: 2.5, y: 65, z: 0.5, dist: 2.24 },
  });
  assert.equal(actSlope?.op, "attack", "1-block slope enemy must still be attackable via upper ray");
});

test("37. v1.7.1 loop fixes (water pass, lava plug, y=-53, persistent hazardCols, macro stall) & survival fixes (stone/iron pick, raw meat, base resistance)", () => {
  // (a) Water does NOT block underground strip mining (only lava does)
  const waterWorld = (x, y, z) => (x === 1 && y === 11 && z === 0 ? "minecraft:water" : "minecraft:stone");
  const smWater = stepStripMine(waterWorld, { x: 0.5, y: 11, z: 0.5 }, 0, -53, { scaffoldItem: "minecraft:cobblestone" });
  assert.notEqual(smWater.action, "rotate_dir", "shallow water must not trigger hazard rotation");

  // (b) Exposed lava is plugged with cobblestone when scaffoldItem is available
  const lavaWorld = (x, y, z) => (x === 1 && y === -53 && z === 0 ? "minecraft:lava" : "minecraft:deepslate");
  const smLava = stepStripMine(lavaWorld, { x: 0.5, y: -53, z: 0.5 }, 0, -53, { scaffoldItem: "minecraft:cobblestone" });
  assert.equal(smLava.action, "plug_lava");
  assert.equal(smLava.place.x, 1);
  assert.equal(smLava.item, "minecraft:cobblestone");

  // (c) Persistent hazardCols + horizontal relocation on blocked column & 45s macro stall relocation
  const allLava = (x, y, z) => ((x === 0 && z === 0) ? "minecraft:air" : "minecraft:lava");
  const us = createUserTaskState(0);
  const bm = BranchMineOreTask("minecraft:diamond_ore", 3, "ダイヤ採掘");
  const esc1 = bm.resolve({ botPos: { x: 0.5, y: -53, z: 0.5 }, readId: allLava, invCounts: {}, userState: us, nowMs: 10000 });
  assert.equal(esc1.reason, "mine_escape_hazard");
  assert.equal(us.hazardCols.has("0,0"), true, "blocked column must be stored persistently in hazardCols");
  const esc2 = bm.resolve({ botPos: { x: 0.5, y: -53, z: 0.5 }, readId: allLava, invCounts: {}, userState: us, nowMs: 11000 });
  assert.equal(esc2.reason, "relocate_hazard_mine", "2nd hazard escape must relocate horizontally");
  assert.ok(us.mineRelocateGoal, "mineRelocateGoal must be set");

  // 45s macro stall watch triggers horizontal relocation even if strip mine is still digging
  const us2 = createUserTaskState(0);
  const plainRock = () => "minecraft:deepslate";
  bm.resolve({ botPos: { x: 0.5, y: -53, z: 0.5 }, readId: plainRock, invCounts: {}, userState: us2, nowMs: 1000 });
  const macroEsc = bm.resolve({ botPos: { x: 0.5, y: -53, z: 0.5 }, readId: plainRock, invCounts: {}, userState: us2, nowMs: 47000 });
  assert.equal(macroEsc.reason, "macro_stall_relocate", "45s without macro progress must relocate work site");

  // (d) bestToolSlotForBlock conserves iron pickaxe on stone/deepslate by preferring stone pickaxe
  const invItems = [
    { typeId: "minecraft:iron_pickaxe", amount: 1 },
    { typeId: "minecraft:stone_pickaxe", amount: 1 },
  ];
  const fakeCont = { size: 9, getItem: (i) => invItems[i] || null };
  assert.equal(bestToolSlotForBlock(fakeCont, "minecraft:stone"), 1, "stone must prefer stone_pickaxe over iron_pickaxe");
  assert.equal(bestToolSlotForBlock(fakeCont, "minecraft:deepslate"), 1, "deepslate must prefer stone_pickaxe over iron_pickaxe");
  assert.equal(bestToolSlotForBlock(fakeCont, "minecraft:diamond_ore"), 0, "diamond_ore must use iron_pickaxe");
  assert.equal(bestToolSlotForBlock(fakeCont, "minecraft:iron_ore"), 0, "iron_ore must use best eligible pickaxe");

  // (e) FoodChain eats raw beef/porkchop/mutton/rabbit, excludes raw chicken, and does not hunt underground
  const fc = FoodChain();
  const eatBeef = fc.onTick({ hpRatio: 0.5, invCounts: { "minecraft:beef": 2 }, botPos: { x: 0.5, y: 64, z: 0.5 }, surfaceY: 64 });
  assert.equal(eatBeef?.op, "eat");
  assert.equal(eatBeef?.item, "minecraft:beef");
  const skipChicken = fc.getPriority({ hpRatio: 0.5, invCounts: { "minecraft:chicken": 3 }, botPos: { x: 0.5, y: -53, z: 0.5 }, surfaceY: 64 });
  assert.equal(skipChicken, -1, "raw chicken must not be eaten (Hunger debuff) and underground hunting must not trigger");
});


test("38. v1.7.2 water/kelp/bubble/shore/ceiling/branch-water/biome/creeper/progressWatch fixes", () => {
  // (a) Exact WATER_RE, suffocation safety for kelp/seagrass, and downward bubble column
  assert.equal(WATER_RE.test("minecraft:water"), true);
  assert.equal(WATER_RE.test("minecraft:kelp"), true);
  assert.equal(WATER_RE.test("minecraft:seagrass"), true);
  assert.equal(WATER_RE.test("minecraft:bubble_column"), true);
  assert.equal(WATER_RE.test("minecraft:waterlily"), false, "waterlily must NOT match WATER_RE");
  assert.equal(WATER_RE.test("minecraft:dried_kelp_block"), false, "dried_kelp_block must NOT match WATER_RE");
  assert.equal(isSuffocatingBlockId("minecraft:kelp"), false, "kelp must NOT trigger suffocation");
  assert.equal(isSuffocatingBlockId("minecraft:seagrass"), false, "seagrass must NOT trigger suffocation");
  assert.equal(isSuffocatingBlockId("minecraft:bubble_column"), false, "bubble_column must NOT trigger suffocation");

  const bubbleWorld = (x, y, z) => {
    if (x === 0 && y === 10 && z === 0) return "minecraft:bubble_column";
    if (x === 0 && y === 9 && z === 0) return "minecraft:magma";
    if (x === 1 && y === 10 && z === 0) return "minecraft:bubble_column";
    if (x === 1 && y === 9 && z === 0) return "minecraft:soul_sand";
    return "minecraft:water";
  };
  assert.equal(isDownwardBubbleColumn(bubbleWorld, 0, 10, 0), true);
  assert.equal(isDownwardBubbleColumn(bubbleWorld, 1, 10, 0), false);

  // (b) 3-state water controller: open ceiling floats with applyKnockback, stone ceiling does NOT applyKnockback & keeps horizontal move
  const makeWaterBot = (ceilingId, feetId = "minecraft:water", headId = "minecraft:water") => {
    let kbCalls = 0, swimCalls = 0, stopSwimCalls = 0, moves = 0;
    const sim = {
      id: "sim_w",
      dimension: {
        id: "minecraft:overworld",
        getBlock: ({ y }) => {
          if (y === 50) return { typeId: feetId };
          if (y === 51) return { typeId: headId };
          if (y === 52) return { typeId: ceilingId };
          return { typeId: "minecraft:air" };
        },
      },
      location: { x: 0.5, y: 50, z: 0.5 },
      isOnGround: false,
      isValid: () => true,
      getVelocity: () => ({ x: 0, y: -0.02, z: 0 }),
      applyKnockback() { kbCalls++; },
      swim() { swimCalls++; },
      stopSwimming() { stopSwimCalls++; },
      jump() {},
      lookAtLocation() {},
      moveToLocation() { moves++; },
    };
    const mgr = createBotManager({ mc: {}, gt: {}, system: { currentTick: 1 }, hooks: createEventHookBus() });
    mgr.bots.set("sim_w", {
      id: "sim_w", ownerId: "p1", name: "リゼ", sim, lizeNav: createLizeNavState(),
      phyDest: { x: 3.5, y: 50, z: 0.5 }, phyAt: Date.now(), inWater: false, activeBreak: null, label: "浮上",
    });
    mgr.driveMotion2Tick();
    return { kbCalls, swimCalls, stopSwimCalls, moves, st: mgr.bots.get("sim_w"), mgr };
  };

  const openRes = makeWaterBot("minecraft:water");
  assert.equal(openRes.kbCalls, 1, "headW + !isOnGround + open ceiling must applyKnockback");
  assert.equal(openRes.moves, 1, "headW must still drive horizontal phyDest move");

  const ceilRes = makeWaterBot("minecraft:stone");
  assert.equal(ceilRes.kbCalls, 0, "headW under stone ceiling must NOT applyKnockback");
  assert.equal(ceilRes.moves, 1, "headW under ceiling must still swim horizontally toward exit");

  const surfRes = makeWaterBot("minecraft:air", "minecraft:seagrass", "minecraft:air");
  assert.equal(surfRes.swimCalls, 1, "feetW && !headW must keep swim() active");
  assert.equal(surfRes.stopSwimCalls, 0, "surface must NOT call stopSwimming()");

  // (c) Deep vertical bank (pool depth 3) is skipped by findNearestDryShore -> falls back to ocean_swim
  const wsc = WorldSurvivalChain();
  const deepPool = (x, y, z) => {
    if (x === 2 && y <= 63 && z === 0) return y <= 62 ? "minecraft:stone" : "minecraft:air";
    return y <= 62 ? "minecraft:water" : "minecraft:air";
  };
  const poolAct = wsc.onTick({ botPos: { x: 0.5, y: 62, z: 0.5 }, readId: deepPool, submergedMs: 0, inWaterMs: 4000 });
  assert.equal(poolAct.reason, "ocean_swim", "deep vertical shore with no shallow approach must fall back to ocean_swim");

  // (d) Branch miner plugs/avoids deep head-height water & downward bubble column
  const deepCaveWater = (x, y, z) => (x === 1 && (y === 11 || y === 12) && z === 0 ? "minecraft:water" : "minecraft:stone");
  const smDeep = stepStripMine(deepCaveWater, { x: 0.5, y: 11, z: 0.5 }, 0, 11, { scaffoldItem: "minecraft:cobblestone" });
  assert.equal(smDeep.action, "plug_lava");
  assert.equal(smDeep.reason, "deep_water");

  // (e) TREELESS_BIOME_RE does not treat plains/river/meadow as treeless
  const plainsDim = { getBiome: () => "minecraft:plains", findClosestBiome: () => ({ x: 100, y: 64, z: 0 }) };
  const plainNav = resolveTreelessBiomeNav(plainsDim, { x: 0.5, y: 64, z: 0.5 }, () => "minecraft:grass_block", {}, 1000);
  assert.equal(plainNav.treelessBiomeDir, null, "plains must not trigger treeless biome redirect");

  // (f) Creeper hysteresis: start <= 6.5, stay fleeing at 8.5, clear >= 10.0, GoalRunAway radius 11
  const usCr = createUserTaskState(0);
  const f1 = decideCombatAction({ botPos: { x: 0, y: 64, z: 0 }, nearestCreeper: { id: "c1", x: 6, y: 64, z: 0, dist: 6.0 }, userState: usCr });
  assert.equal(f1.reason, "creeper_flee");
  assert.equal(f1.goal.minDist, 11);
  const f2 = decideCombatAction({ botPos: { x: 0, y: 64, z: 0 }, nearestCreeper: { id: "c1", x: 8.5, y: 64, z: 0, dist: 8.5 }, userState: usCr });
  assert.equal(f2.reason, "creeper_flee", "creeper flee must persist below 10.0m");
  const f3 = decideCombatAction({ botPos: { x: 0, y: 64, z: 0 }, nearestCreeper: { id: "c1", x: 10.5, y: 64, z: 0, dist: 10.5 }, userState: usCr });
  assert.equal(f3, null, "creeper flee must clear at >= 10.0m");

  // (g) Unified progressWatch covers wood gathering & skips follow
  const runner = createDefaultTaskRunner(0);
  const woodWorld = (_x, y) => (y < 64 ? "minecraft:grass_block" : "minecraft:air");
  stepTaskRunner(runner, { rawGoal: "beat_minecraft", botPos: { x: 0.5, y: 64, z: 0.5 }, readId: woodWorld, invCounts: {}, nowMs: 1000 });
  const reloc = stepTaskRunner(runner, { rawGoal: "beat_minecraft", botPos: { x: 0.5, y: 64, z: 0.5 }, readId: woodWorld, invCounts: {}, nowMs: 47000 });
  assert.equal(reloc.reason, "progress_relocate", "45s stall during wood/explore must relocate");
});


test("39. v1.7.3 surface height hold, ocean_swim wall/stall rotation & underwater_exit target exit cell", () => {
  // (a) Surface height hold: sp.y=62.5 (!isOnGround) nudges up, sp.y=62.75 or isOnGround=true does not
  const testSurf = (y, isOnGround) => {
    let kbCalls = 0, swimCalls = 0;
    const sim = {
      id: "sim_s",
      dimension: {
        id: "minecraft:overworld",
        getBlock: ({ y: by }) => ({ typeId: by <= 62 ? "minecraft:water" : "minecraft:air" }),
      },
      location: { x: 0.5, y, z: 0.5 },
      isOnGround,
      isValid: () => true,
      getVelocity: () => ({ x: 0, y: 0, z: 0 }),
      applyKnockback() { kbCalls++; },
      swim() { swimCalls++; },
      stopSwimming() {},
      jump() {},
      lookAtLocation() {},
      moveToLocation() {},
    };
    const mgr = createBotManager({ mc: {}, gt: {}, system: { currentTick: 1 }, hooks: createEventHookBus() });
    mgr.bots.set("sim_s", {
      id: "sim_s", ownerId: "p1", name: "リゼ", sim, lizeNav: createLizeNavState(),
      phyDest: null, inWater: true, activeBreak: null, label: "陸地探索遊泳",
    });
    mgr.driveMotion2Tick();
    return { kbCalls, swimCalls };
  };
  assert.equal(testSurf(62.5, false).kbCalls, 1, "low surface float (62.5) must nudge upward");
  assert.equal(testSurf(62.75, false).kbCalls, 0, "high surface float (62.75) must not nudge");
  assert.equal(testSurf(62.0, true).kbCalls, 0, "grounded in shallow water must not nudge");

  // (b) ocean_swim rotates away from vertical wall & rotates after 2s stall
  const wsc = WorldSurvivalChain();
  const wallEast = (x, y, z) => {
    if (x >= 2 && y <= 63) return "minecraft:stone";
    return y <= 62 ? "minecraft:water" : "minecraft:air";
  };
  const us = createUserTaskState(0);
  us.exploreAngle = 0; // East toward wall
  const osAct = wsc.onTick({ botPos: { x: 1.3, y: 62.6, z: 0.5 }, readId: wallEast, submergedMs: 0, inWaterMs: 4000, userState: us, nowMs: 1000 });
  assert.equal(osAct.reason, "ocean_swim");
  assert.ok(us.exploreAngle !== 0, "ocean_swim must rotate exploreAngle away from wall ahead");

  // 2s stall rotation in open water
  const openWater = (_x, y) => (y <= 62 ? "minecraft:water" : "minecraft:air");
  const us2 = createUserTaskState(0);
  us2.exploreAngle = 0;
  wsc.onTick({ botPos: { x: 0.5, y: 62.6, z: 0.5 }, readId: openWater, submergedMs: 0, inWaterMs: 4000, userState: us2, nowMs: 1000 });
  wsc.onTick({ botPos: { x: 0.5, y: 62.6, z: 0.5 }, readId: openWater, submergedMs: 0, inWaterMs: 4000, userState: us2, nowMs: 3200 });
  assert.ok(us2.exploreAngle > 0, "ocean_swim must rotate exploreAngle after 2s without horizontal progress");

  // (c) underwater_exit targets exit cell (not 1-step waypoint) with tight range=0.5
  const ceilRoom = (x, y, z) => {
    if (y < 80) return "minecraft:stone";
    if (y <= 82) return "minecraft:water";
    if (x <= 0 && y === 83) return "minecraft:stone";
    return "minecraft:air";
  };
  const exitAct = wsc.onTick({ botPos: { x: -1.5, y: 80, z: 0.5 }, readId: ceilRoom, submergedMs: 2500, inWaterMs: 2500, userState: {} });
  assert.equal(exitAct.reason, "underwater_exit");
  assert.ok(exitAct.goal.x >= 1, `underwater_exit must target open air exit x>=1, got ${exitAct.goal.x}`);
  assert.equal(exitAct.goal.range, 0.5);
});


test("40. v1.7.4 shallow stopSwimming, escape break resilience, underwater_exit targetCell/skip, fluid break guard, safe spawn null & unloaded solid", () => {
  // (a) Unloaded block classifies as B_SOLID
  assert.equal(classifyBlock(null), B_SOLID);
  assert.equal(classifyBlock(undefined), B_SOLID);

  // (b) findSafeSpawnPos returns null when surrounded completely by solid stone
  const allStone = () => "minecraft:stone";
  assert.equal(findSafeSpawnPos(allStone, { x: 0.5, y: 90, z: 0.5 }, 0), null);

  // (c) Shallow water (feet=water, head=air, below=sand) calls stopSwimming and NO applyKnockback
  let kbCalls = 0, stopSwims = 0, swims = 0;
  const simShallow = {
    id: "sim_sh",
    dimension: {
      id: "minecraft:overworld",
      getBlock: ({ y }) => ({ typeId: y <= 61 ? "minecraft:sand" : y === 62 ? "minecraft:water" : "minecraft:air" }),
    },
    location: { x: 0.5, y: 62.5, z: 0.5 },
    isOnGround: false,
    isValid: () => true,
    getVelocity: () => ({ x: 0, y: 0, z: 0 }),
    applyKnockback() { kbCalls++; },
    swim() { swims++; },
    stopSwimming() { stopSwims++; },
    jump() {},
    lookAtLocation() {},
    moveToLocation() {},
  };
  const mgr = createBotManager({ mc: {}, gt: {}, system: { currentTick: 1 }, hooks: createEventHookBus() });
  mgr.bots.set("sim_sh", {
    id: "sim_sh", ownerId: "p1", name: "リゼ", sim: simShallow, lizeNav: createLizeNavState(),
    phyDest: null, inWater: true, activeBreak: null, label: "岸へ脱出",
  });
  mgr.driveMotion2Tick();
  assert.equal(stopSwims, 1, "shallow water must call stopSwimming to land");
  assert.equal(kbCalls, 0, "shallow water must NOT call applyKnockback");
  assert.equal(swims, 0, "shallow water must NOT call swim()");

  // (d) underwater_exit sets targetCell and skips banned exits, falling back to underwater_dig_up
  const wsc = WorldSurvivalChain();
  const ceilRoom = (x, y, z) => {
    if (y < 80) return "minecraft:stone";
    if (y <= 82) return "minecraft:water";
    if (x <= 0 && y === 83) return "minecraft:stone";
    return "minecraft:air";
  };
  const gate = createTargetGateState();
  const exit1 = wsc.onTick({ botPos: { x: -1.5, y: 80, z: 0.5 }, readId: ceilRoom, submergedMs: 2500, inWaterMs: 2500, gate, nowMs: 1000 });
  assert.equal(exit1.reason, "underwater_exit");
  assert.ok(exit1.targetCell, "underwater_exit must include targetCell for ban tracking");

  // (e) Escape break (allowBareHand or ignoreFluidGuard) is NOT aborted by tookDamage
  let stopBreaks = 0;
  const simEsc = {
    id: "sim_esc",
    dimension: {
      id: "minecraft:overworld",
      getBlock: ({ y }) => ({ typeId: y <= 51 ? "minecraft:water" : "minecraft:stone" }),
      getEntities: () => [],
    },
    location: { x: 0.5, y: 50, z: 0.5 },
    isValid: () => true,
    getComponent: (k) => (k === "minecraft:health" ? { currentValue: 16, effectiveMax: 20 } : null),
    stopBreakingBlock() { stopBreaks++; },
  };
  const mgrEsc = createBotManager({ mc: {}, gt: {}, system: { currentTick: 10 }, hooks: createEventHookBus() });
  mgrEsc.bots.set("sim_esc", {
    id: "sim_esc", ownerId: "p1", name: "リゼ", sim: simEsc, lizeNav: createLizeNavState(),
    gate: createTargetGateState(), runner: createDefaultTaskRunner(0),
    lastHpRatio: 1.0, subSince: Date.now() - 3000,
    activeBreak: { cell: { x: 0, y: 52, z: 0 }, origType: "minecraft:stone", allowBareHand: true, ignoreFluidGuard: true, startTick: 1 },
  });
  mgrEsc.driveBrain4Tick({ getAllPlayers: () => [] });
  assert.equal(stopBreaks, 0, "escape break with allowBareHand/ignoreFluidGuard must NOT abort on damage");
  assert.ok(mgrEsc.bots.get("sim_esc").activeBreak, "activeBreak must stay active");
});

test("41. v1.7.5 follow-bot tickingarea, underwater break 4200t timeout, 2-block shore priority & progressWatch null-boundary avoidance", () => {
  // (a) Follow-bot tickingarea lifecycle: add on motion, move >= 20 updates, dim change cleans old dim, despawn removes
  const cmds = [];
  const makeDim = (id) => ({
    id,
    getBlock: () => ({ typeId: "minecraft:stone" }),
    getEntities: () => [],
    runCommand(cmd) { cmds.push({ dim: id, cmd }); },
  });
  let dimCur = makeDim("minecraft:overworld");
  const simTa = {
    id: "sim_ta",
    dimension: dimCur,
    location: { x: 2.5, y: 65, z: 3.5 },
    isValid: () => true,
    getComponent: () => null,
    setVelocity() {},
    stopSwimming() {},
  };
  const mgrTa = createBotManager({
    mc: { world: { getDimension: (id) => makeDim(id) } },
    gt: {},
    system: { currentTick: 10 },
    hooks: createEventHookBus(),
  });
  mgrTa.bots.set("sim_ta", {
    id: "sim_ta", index: 0, ownerId: "p1", name: "リゼ", sim: simTa,
    lizeNav: createLizeNavState(), gate: createTargetGateState(), runner: createDefaultTaskRunner(0),
    tickArea: null,
  });
  mgrTa.driveMotion2Tick();
  assert.ok(cmds.some((c) => c.dim === "minecraft:overworld" && c.cmd === "tickingarea add circle 2 65 3 2 lize_bot_0"), "must add tickingarea around bot");
  const countAfterInit = cmds.length;
  simTa.location = { x: 10.5, y: 65, z: 3.5 }; // moved 8 blocks (<20) -> no update
  mgrTa.driveMotion2Tick();
  assert.equal(cmds.length, countAfterInit, "must not churn tickingarea for small moves (<20m)");
  simTa.location = { x: 30.5, y: 65, z: 3.5 }; // moved 28 blocks (>=20) -> remove + add
  mgrTa.driveMotion2Tick();
  assert.ok(cmds.slice(countAfterInit).some((c) => c.cmd === "tickingarea remove lize_bot_0"), "must remove old tickingarea before re-adding");
  assert.ok(cmds.slice(countAfterInit).some((c) => c.cmd === "tickingarea add circle 30 65 3 2 lize_bot_0"), "must re-add tickingarea at new pos");
  // Dimension change cleans old dimension
  const beforeNether = cmds.length;
  simTa.dimension = makeDim("minecraft:nether");
  simTa.location = { x: 30.5, y: 65, z: 3.5 };
  mgrTa.driveMotion2Tick();
  assert.ok(cmds.slice(beforeNether).some((c) => c.dim === "minecraft:overworld" && c.cmd === "tickingarea remove lize_bot_0"), "must remove old dim tickingarea on dim change");
  assert.ok(cmds.slice(beforeNether).some((c) => c.dim === "minecraft:nether" && c.cmd === "tickingarea add circle 30 65 3 2 lize_bot_0"), "must add new dim tickingarea");
  // Despawn cleans tickingarea
  const beforeDespawn = cmds.length;
  mgrTa.despawnOne("p1");
  assert.ok(cmds.slice(beforeDespawn).some((c) => c.dim === "minecraft:nether" && c.cmd === "tickingarea remove lize_bot_0"), "despawn must remove bot tickingarea");

  // (b) ignoreFluidGuard underwater break does NOT time out at 400 ticks (4200t limit)
  let timedOut = 0;
  const hooksUw = createEventHookBus();
  hooksUw.on("mine:done", (p) => { if (p?.status === "timeout") timedOut++; });
  const simUw = {
    id: "sim_uw",
    dimension: {
      id: "minecraft:overworld",
      getBlock: ({ y }) => ({ typeId: y <= 81 ? "minecraft:water" : "minecraft:stone" }),
      getEntities: () => [],
    },
    location: { x: 0.5, y: 80, z: 0.5 },
    isValid: () => true,
    getComponent: () => null,
    lookAtBlock() {},
  };
  const mgrUw = createBotManager({ mc: {}, gt: {}, system: { currentTick: 400 }, hooks: hooksUw });
  mgrUw.bots.set("sim_uw", {
    id: "sim_uw", index: 0, ownerId: "p1", name: "リゼ", sim: simUw,
    lizeNav: createLizeNavState(), gate: createTargetGateState(), runner: createDefaultTaskRunner(0),
    activeBreak: { cell: { x: 0, y: 82, z: 0 }, origType: "minecraft:stone", allowBareHand: true, ignoreFluidGuard: true, startTick: 1 },
  });
  mgrUw.driveMotion2Tick();
  assert.equal(timedOut, 0, "underwater ceiling break must not timeout at 400 ticks");
  assert.ok(mgrUw.bots.get("sim_uw").activeBreak, "activeBreak must remain active at 400 ticks");

  // (c) findNearestDryShore prefers 2-block-connected shore over isolated 1-block pillar
  const wscShore = createDefaultTaskRunner(0).chains[1];
  const shoreMap = (x, y, z) => {
    if (y < 62) return "minecraft:stone";
    if (y === 62) {
      if (x === 2 && z === 0) return "minecraft:dirt"; // isolated 1-block pillar at r=2
      if ((x === 4 || x === 5) && z === 0) return "minecraft:dirt"; // 2-block-connected shore at r=4
      return "minecraft:water";
    }
    return "minecraft:air";
  };
  const shorePick = wscShore.onTick({ botPos: { x: 0.5, y: 62, z: 0.5 }, readId: shoreMap, submergedMs: 2500, inWaterMs: 2500, nowMs: 1000 });
  assert.equal(shorePick.reason, "underwater_surface");
  assert.equal(shorePick.targetCell.x, 4, "must prefer 2-block-connected shore over isolated 1-block pillar");

  // (d) progressWatch avoids unloaded (null) boundary direction when a loaded direction exists
  const runnerPw = createDefaultTaskRunner(0);
  runnerPw.chains[4].userState.exploreAngle = 0;
  const readNoNorth = (x, y, z) => (x < 0 ? null : (y >= 64 ? "minecraft:air" : "minecraft:grass_block"));
  stepTaskRunner(runnerPw, { rawGoal: "beat_minecraft", botPos: { x: 0.5, y: 64, z: 0.5 }, readId: readNoNorth, invCounts: {}, nowMs: 1000 });
  const pwRes = stepTaskRunner(runnerPw, { rawGoal: "beat_minecraft", botPos: { x: 0.5, y: 64, z: 0.5 }, readId: readNoNorth, invCounts: {}, nowMs: 47000 });
  assert.equal(pwRes.reason, "progress_relocate");
  assert.ok(pwRes.goal.x >= 0, "progressWatch relocate must avoid unloaded null direction");
});

test("42. v1.7.6 version bump, ev_enc suffocation_step/ignoreFluidGuard, shoreWatch timeout, water-bucket obsidian & build_portal", () => {
  assert.ok(semverGte(VERSION, "1.7.6"));

  // (a) ev_enc breakthrough: adjacent open air pocket at head height triggers suffocation_step instead of digging stone
  const wscEv = createDefaultTaskRunner(0).chains[1];
  const evRoom = (x, y, z) => {
    if (y === 83 && x === 1 && z === 0) return "minecraft:air";
    if (y === 82) return "minecraft:water";
    if (y === 83) return "minecraft:stone";
    return "minecraft:air";
  };
  const stepPocket = wscEv.onTick({ botPos: { x: 0.9, y: 82.4, z: 0.5 }, readId: evRoom, submergedMs: 4000, inWaterMs: 4000, nowMs: 1000 });
  assert.equal(stepPocket.reason, "suffocation_step");
  assert.equal(stepPocket.goal.x, 1);

  // When no adjacent air pocket exists and bot is in water, suffocation_escape passes ignoreFluidGuard: true
  const evClosed = (x, y, z) => (y === 83 ? "minecraft:stone" : (y === 82 ? "minecraft:water" : "minecraft:air"));
  const brkEsc = wscEv.onTick({ botPos: { x: 0.5, y: 82.4, z: 0.5 }, readId: evClosed, submergedMs: 4000, inWaterMs: 4000, nowMs: 1000 });
  assert.equal(brkEsc.reason, "suffocation_escape");
  assert.equal(brkEsc.ignoreFluidGuard, true);

  // (b) shoreWatch bans a shore after 20s and moves on
  const gateSw = createTargetGateState();
  const usSw = {};
  const shore2Map = (x, y, z) => {
    if (y < 62) return "minecraft:stone";
    if (y === 62 && (x === 2 || x === 3) && z === 0) return "minecraft:dirt";
    if (y === 62) return "minecraft:water";
    return "minecraft:air";
  };
  const s1 = wscEv.onTick({ botPos: { x: 0.5, y: 62, z: 0.5 }, readId: shore2Map, submergedMs: 3000, inWaterMs: 3000, gate: gateSw, userState: usSw, nowMs: 1000 });
  assert.equal(s1.reason, "underwater_surface");
  assert.equal(s1.targetCell.x, 2);
  const s2 = wscEv.onTick({ botPos: { x: 0.5, y: 62, z: 0.5 }, readId: shore2Map, submergedMs: 25000, inWaterMs: 25000, gate: gateSw, userState: usSw, nowMs: 22000 });
  assert.ok(isTargetBanned(gateSw, { x: 2, y: 62, z: 0 }, 22000), "stuck shore must be banned after 20s");
  assert.notEqual(s2.targetCell?.x, 2, "must switch away from timed-out shore");

  // (c) BeatMinecraftTask: pour_water on lava -> flint_and_steel -> build_portal -> knownPortalPos
  const bm = BeatMinecraftTask("beat_minecraft");
  const lavaMap = (x, y, z) => {
    if (x === 2 && y === -54 && z === 0) return "minecraft:lava";
    if (x === 2 && y === -53 && z === 0) return "minecraft:air";
    return y < -54 ? "minecraft:deepslate" : "minecraft:air";
  };
  const pourAct = bm.resolve({
    botPos: { x: 0.5, y: -53, z: 0.5 },
    readId: lavaMap,
    pickLevel: 4,
    invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:water_bucket": 1, "minecraft:oak_log": 6 },
    dimId: "minecraft:overworld",
  });
  assert.equal(pourAct.op, "pour_water");

  const portalAct = bm.resolve({
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: (_x, y) => (y < 64 ? "minecraft:stone" : "minecraft:air"),
    pickLevel: 4,
    invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:obsidian": 10, "minecraft:flint_and_steel": 1 },
    dimId: "minecraft:overworld",
  });
  assert.equal(portalAct.op, "build_portal");

  // (d) body_adapter build_portal execution sets obsidian frame & portal block
  const placed = new Map();
  placed.set("3,63,-2", "minecraft:stone");
  const simBp = {
    id: "sim_bp",
    dimension: {
      id: "minecraft:overworld",
      getBlock: ({ x, y, z }) => ({
        typeId: placed.get(`${x},${y},${z}`) || "minecraft:air",
        setType(id) { placed.set(`${x},${y},${z}`, id); },
      }),
      getEntities: () => [],
    },
    location: { x: 3.5, y: 64, z: -1.5 },
    isValid: () => true,
    getComponent: () => null,
  };
  const mgrBp = createBotManager({ mc: {}, gt: {}, system: { currentTick: 10 }, hooks: createEventHookBus() });
  const runnerBp = createDefaultTaskRunner(0);
  runnerBp.chains[4].onTick = () => ({ op: "build_portal", pos: { x: 2, y: 64, z: 0 }, label: "ポータル建築" });
  runnerBp.chains[4].getPriority = () => 10;
  mgrBp.bots.set("sim_bp", {
    id: "sim_bp", index: 0, ownerId: "p1", name: "リゼ", sim: simBp,
    lizeNav: createLizeNavState(), gate: createTargetGateState(), runner: runnerBp,
    goalSpec: { kind: "dragon" }, rawGoal: "beat_minecraft",
  });
  mgrBp.driveBrain4Tick({ getAllPlayers: () => [] });
  assert.equal(placed.get("3,65,0"), "minecraft:portal", "build_portal must light portal block");
  assert.equal(placed.get("2,65,0"), "minecraft:obsidian", "build_portal must place obsidian frame");
  assert.deepEqual(mgrBp.bots.get("sim_bp").knownPortalPosByDim["minecraft:overworld"], { x: 3, y: 65, z: 0 });
});

test("43. v1.7.7 bucket/flint_and_steel CraftCatalogTask, flint catalog, obsidian break timeout, surface water_explore, task:none hook & build_portal mining", () => {
  assert.ok(semverGte(VERSION, "1.7.7"));

  // (a) BeatMinecraftTask with diamond_pickaxe & no bucket must NOT return op:none; chains into CraftCatalogTask
  const bm = BeatMinecraftTask("beat_minecraft");
  const rBucket = resolveTaskTree(bm, {
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: () => "minecraft:air",
    pickLevel: 4,
    invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:iron_ingot": 3 },
    dimId: "minecraft:overworld",
  });
  assert.equal(rBucket.op, "craft_catalog");
  assert.equal(rBucket.targetId, "minecraft:bucket");

  const rNeedIron = resolveTaskTree(bm, {
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: () => "minecraft:air",
    pickLevel: 4,
    invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:raw_iron": 1 },
    dimId: "minecraft:overworld",
  });
  assert.notEqual(rNeedIron.op, "none");
  assert.equal(rNeedIron.op, "goal");

  // (b) 10 obsidian + no flint_and_steel + no flint -> gravel collection via BLOCK_CATALOG["minecraft:flint"]
  const rFlint = resolveTaskTree(bm, {
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: () => "minecraft:air",
    pickLevel: 4,
    invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:obsidian": 10, "minecraft:iron_ingot": 1 },
    dimId: "minecraft:overworld",
  });
  assert.notEqual(rFlint.op, "none");
  assert.equal(rFlint.op, "goal");

  // (c) Surface water search with no water in radius 12 uses water_explore GoalXZ instead of falling through to obsidian branch mine
  const rWater = bm.resolve({
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: () => "minecraft:air",
    surfaceY: 64,
    pickLevel: 4,
    invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:bucket": 1 },
    dimId: "minecraft:overworld",
    userState: { exploreAngle: 0 },
  });
  assert.equal(rWater.op, "goal");
  assert.equal(rWater.reason, "water_explore");

  // (d) Per-block breakTimeoutTicks gives 300t for obsidian/crying_obsidian/ancient_debris and 160t for stone
  assert.equal(breakTimeoutTicks("minecraft:obsidian"), 300);
  assert.equal(breakTimeoutTicks("minecraft:crying_obsidian"), 300);
  assert.equal(breakTimeoutTicks("minecraft:ancient_debris"), 300);
  assert.equal(breakTimeoutTicks("minecraft:stone"), 160);
  assert.equal(breakTimeoutTicks("minecraft:obsidian", { allowBareHand: true }), 340);

  // (e) task:none hook fires when active goal resolves to op: "none"
  const hooks = createEventHookBus();
  const noneEvs = [];
  hooks.on("task:none", (p) => noneEvs.push(p));
  const simN = {
    id: "sim_none",
    dimension: { id: "minecraft:overworld", getBlock: () => ({ typeId: "minecraft:air" }), getEntities: () => [] },
    location: { x: 0.5, y: 64, z: 0.5 },
    isValid: () => true,
    getComponent: () => null,
  };
  const mgrN = createBotManager({ mc: {}, gt: {}, system: { currentTick: 10 }, hooks });
  const runnerN = createDefaultTaskRunner(0);
  runnerN.chains[4].onTick = () => ({ op: "none" });
  runnerN.chains[4].getPriority = () => 10;
  mgrN.bots.set("sim_none", {
    id: "sim_none", index: 0, ownerId: "p1", name: "リゼ", sim: simN, label: "作業中",
    lizeNav: createLizeNavState(), gate: createTargetGateState(), runner: runnerN,
    goalSpec: { kind: "dragon" }, rawGoal: "beat_minecraft",
  });
  mgrN.driveBrain4Tick({ getAllPlayers: () => [] });
  assert.equal(noneEvs.length, 1);
  assert.equal(mgrN.bots.get("sim_none").label, "停止:作業中");

  // (f) build_portal mines solid blocks in frame/inner instead of overwriting with setType
  const solidMap = new Map([["2,65,0", "minecraft:dirt"], ["3,63,-2", "minecraft:stone"]]);
  let startedBreak = false;
  const simBpSolid = {
    id: "sim_bp_solid",
    dimension: {
      id: "minecraft:overworld",
      getBlock: ({ x, y, z }) => ({
        typeId: solidMap.get(`${x},${y},${z}`) || "minecraft:air",
        setType(id) { solidMap.set(`${x},${y},${z}`, id); },
      }),
      getEntities: () => [],
    },
    location: { x: 3.5, y: 64, z: -1.5 },
    isValid: () => true,
    getComponent: () => null,
    breakBlock() { startedBreak = true; return true; },
    startBreakBlock() { startedBreak = true; return true; },
  };
  const mgrBpS = createBotManager({ mc: {}, gt: {}, system: { currentTick: 10 }, hooks: createEventHookBus() });
  const runnerBpS = createDefaultTaskRunner(0);
  runnerBpS.chains[4].onTick = () => ({ op: "build_portal", pos: { x: 2, y: 64, z: 0 }, label: "ポータル建築" });
  runnerBpS.chains[4].getPriority = () => 10;
  mgrBpS.bots.set("sim_bp_solid", {
    id: "sim_bp_solid", index: 0, ownerId: "p1", name: "リゼ", sim: simBpSolid,
    lizeNav: createLizeNavState(), gate: createTargetGateState(), runner: runnerBpS,
    goalSpec: { kind: "dragon" }, rawGoal: "beat_minecraft",
  });
  mgrBpS.driveBrain4Tick({ getAllPlayers: () => [] });
  assert.equal(startedBreak, true, "build_portal must break solid frame block instead of overwriting");
  assert.equal(solidMap.get("2,65,0"), "minecraft:dirt");
});

test("44. v1.7.8 shore GoalBlock (A), wood 60s straight-explore (B), 2t advanceSearch fix & LIZE_ERR (C), portal ctx/nav/site/ban (D), hurt/die hooks (E)", () => {
  assert.ok(semverGte(VERSION, "1.7.8"));

  // (A) Shore escape uses GoalBlock so adjacent same-Y dry shore is NOT already in goal
  const wsc = createDefaultTaskRunner(0).chains[1];
  const shallowPool = (x, y, z) => {
    if (y < 62) return "minecraft:stone";
    if (y === 62 && x === 1 && z === 0) return "minecraft:dirt";
    if (y === 62) return "minecraft:water";
    return "minecraft:air";
  };
  const shAct = wsc.onTick({ botPos: { x: 0.5, y: 62, z: 0.5 }, readId: shallowPool, submergedMs: 3500, inWaterMs: 3500, nowMs: 1000 });
  assert.equal(shAct.reason, "underwater_surface");
  assert.equal(shAct.goal.isInGoal(0, 62, 0), false, "adjacent water cell must not satisfy shore GoalBlock");
  assert.equal(shAct.goal.isInGoal(1, 63, 0) || shAct.goal.isInGoal(1, 62, 0), true, "standing on shore cell must satisfy GoalBlock");

  // (B) CollectWoodTask sets woodExploreUntil after 60s without seeing logs
  const usW = createUserTaskState(0);
  const woodTask = CollectWoodTask("原木採取");
  woodTask.resolve({ botPos: { x: 0.5, y: 64, z: 0.5 }, readId: () => "minecraft:air", ownerId: "o1", dimId: "minecraft:overworld", userState: usW, nowMs: 1000 });
  assert.equal(usW.lastLogSeenAt, 1000);
  woodTask.resolve({ botPos: { x: 0.5, y: 64, z: 0.5 }, readId: () => "minecraft:air", ownerId: "o1", dimId: "minecraft:overworld", userState: usW, nowMs: 62000 });
  assert.ok(usW.woodExploreUntil >= 122000, "60s without logs must force straight woodExploreUntil");

  // (C) stepMotionBot advanceSearch actually expands search without ReferenceError on dimId
  const hooksC = createEventHookBus();
  const simC = {
    id: "sim_c",
    dimension: { id: "minecraft:overworld", getBlock: ({ y }) => ({ typeId: y < 64 ? "minecraft:stone" : "minecraft:air" }), getEntities: () => [] },
    location: { x: 0.5, y: 64, z: 0.5 },
    isValid: () => true,
    getComponent: () => null,
  };
  const mgrC = createBotManager({ mc: {}, gt: {}, system: { currentTick: 2 }, hooks: hooksC });
  const navC = createLizeNavState();
  const gC = GoalBlock(5, 64, 0);
  advanceSearch(navC, gC, { readId: (x, y) => (y < 64 ? "minecraft:stone" : "minecraft:air"), botPos: { x: 0.5, y: 64, z: 0.5 }, maxPerTick: 1 });
  const expBefore = navC.search.expanded;
  mgrC.bots.set("sim_c", {
    id: "sim_c", index: 0, ownerId: "p1", name: "リゼ", sim: simC,
    lizeNav: navC, gate: createTargetGateState(), runner: createDefaultTaskRunner(0),
    lastGoal: gC, lastGoalOpts: { allowDig: false, allowPlace: false },
  });
  mgrC.driveMotion2Tick();
  assert.ok(navC.search.expanded > expBefore, "2-tick driveMotion2Tick must advance search");

  // (D-1) knownPortalPos passed to BeatMinecraftTask ctx and cleared if block is no longer portal
  const bm = BeatMinecraftTask("beat_minecraft");
  const usP = createUserTaskState(0);
  const flatFloor = (_x, y) => (y < 64 ? "minecraft:stone" : "minecraft:air");
  const bp1 = bm.resolve({ botPos: { x: 0.5, y: 64, z: 0.5 }, readId: flatFloor, pickLevel: 4, invCounts: { "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:obsidian": 10, "minecraft:flint_and_steel": 1 }, dimId: "minecraft:overworld", userState: usP });
  const bp2 = bm.resolve({ botPos: { x: 5.5, y: 64, z: 3.5 }, readId: flatFloor, pickLevel: 4, invCounts: { "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:obsidian": 10, "minecraft:flint_and_steel": 1 }, dimId: "minecraft:overworld", userState: usP });
  assert.deepEqual(bp1.pos, bp2.pos, "D-3: portalSite must remain fixed when bot moves");
  // Partial frame (3 placed, 7 in inv) must stay on build_portal
  const s0 = bp1.pos;
  const partialRead = (x, y, z) => (y < 64 ? "minecraft:stone" : ((y === s0.y && (x === s0.x + 1 || x === s0.x + 2) && z === s0.z) || (x === s0.x && y === s0.y + 1 && z === s0.z) ? "minecraft:obsidian" : "minecraft:air"));
  const bpPartial = bm.resolve({ botPos: { x: 0.5, y: 64, z: 0.5 }, readId: partialRead, pickLevel: 4, invCounts: { "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:obsidian": 7, "minecraft:flint_and_steel": 1 }, dimId: "minecraft:overworld", userState: usP });
  assert.equal(bpPartial.op, "build_portal", "D-3: partial portal frame with 7 remaining obsidian must continue build_portal");

  // (D-2) pathfinder allows entering portal cell ONLY when goal matches portal cell
  const portalWorld = (x, y, z) => {
    if (y < 64) return "minecraft:stone";
    if (x === 2 && (y === 64 || y === 65) && z === 0) return "minecraft:portal";
    return "minecraft:air";
  };
  const navEnter = createLizeNavState();
  const rEnter = advanceSearch(navEnter, GoalBlock(2, 64, 0), { readId: portalWorld, botPos: { x: 0.5, y: 64, z: 0.5 }, maxPerTick: 200, maxTotal: 400 });
  assert.equal(rEnter.status, "ready", "D-2: pathfinder must allow entering goal portal cell");
  const navBypass = createLizeNavState();
  advanceSearch(navBypass, GoalBlock(4, 64, 0), { readId: portalWorld, botPos: { x: 0.5, y: 64, z: 0.5 }, maxPerTick: 400, maxTotal: 600 });
  assert.ok(!navBypass.path.some((p) => p.dest && Math.floor(p.dest.x) === 2 && Math.floor(p.dest.z) === 0), "D-2: non-goal path must still avoid portal cell");

  // (E) handleEntityHurt emits bot:hurt and handleEntityDie includes cause/attacker
  const hooksE = createEventHookBus();
  const hurts = [], deaths = [], despawns = [];
  hooksE.on("bot:hurt", (p) => hurts.push(p));
  hooksE.on("bot:died", (p) => deaths.push(p));
  hooksE.on("bot:despawned", (p) => despawns.push(p));
  const simE = {
    id: "sim_e",
    dimension: { id: "minecraft:overworld" },
    location: { x: 0, y: 64, z: 0 },
    isValid: () => true,
    getComponent: (k) => (k === "minecraft:health" ? { currentValue: 12 } : null),
  };
  const mgrE = createBotManager({ mc: {}, gt: {}, system: { currentTick: 50 }, hooks: hooksE });
  mgrE.bots.set("sim_e", { id: "sim_e", index: 0, ownerId: "p1", name: "リゼ", sim: simE, gate: createTargetGateState() });
  mgrE.handleEntityHurt({ hurtEntity: simE, damageSource: { cause: "entityAttack", damagingEntity: { typeId: "minecraft:zombie" } } });
  assert.equal(hurts.length, 1);
  assert.equal(hurts[0].cause, "entityAttack");
  assert.equal(hurts[0].attacker, "minecraft:zombie");
  assert.equal(hurts[0].hp, 12);
  mgrE.handleEntityDie(simE, { cause: "entityExplosion", damagingEntity: { typeId: "minecraft:creeper" } });
  assert.equal(deaths.length, 1);
  assert.equal(deaths[0].cause, "entityExplosion");
  assert.equal(despawns[0].attacker, "minecraft:creeper");

  // (F Option 1 + H) unarmored removes resistance (never addEffect with -1) & refreshes saturation; armored applies resistance
  const effectsAdded = [], effectsRemoved = [];
  const simF = {
    addEffect(name, dur, opts) { effectsAdded.push({ name, dur, opts }); },
    removeEffect(name) { effectsRemoved.push(name); },
    getComponent: () => null,
  };
  assert.equal(syncSimArmorDefense(simF, {}, null), -1);
  assert.ok(!effectsAdded.some((e) => e.name === "resistance"), "H: must not call addEffect(resistance) when unarmored");
  assert.ok(effectsRemoved.includes("resistance"), "H: must call removeEffect(resistance) when unarmored");
  assert.ok(effectsAdded.some((e) => e.name === "saturation"), "F: saturation must be refreshed");
  assert.ok(syncSimArmorDefense(simF, { Chest: { typeId: "minecraft:iron_chestplate" } }, null) >= 0);
  assert.ok(effectsAdded.some((e) => e.name === "resistance" && e.opts.amplifier >= 0), "H: armored bot must get resistance");
});


test("45. v1.7.9 K1 become_bot in applySimInvisibility & iron_chestplate/iron_helmet before diamond_pickaxe", () => {
  // (A-3) applySimInvisibility triggers lize:become_bot and logs once on failure
  const hooksK = createEventHookBus();
  const simEvents = [];
  const puppetMock = {
    isValid: () => true,
    teleport() {},
    setRotation() {},
    setProperty() {},
    triggerEvent() {},
    getComponent: () => null,
  };
  const simK = {
    id: "sim_k",
    location: { x: 0.5, y: 64, z: 0.5 },
    dimension: { id: "minecraft:overworld", spawnEntity: () => puppetMock, getEntities: () => [] },
    isValid: () => true,
    addEffect() {},
    triggerEvent(ev) { simEvents.push(ev); },
    getComponent: () => null,
  };
  attachLizeVisualPuppet({ hooks: hooksK, system: { currentTick: 1 }, mc: {} });
  hooksK.emit("bot:spawned", { id: "sim_k", name: "リゼ", index: 0, ownerId: "p1", sim: simK, dim: simK.dimension, label: "待機中" });
  assert.ok(simEvents.includes("lize:become_bot"), "applySimInvisibility must trigger lize:become_bot on spawn");

  // Error logging once when triggerEvent throws
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...a) => warns.push(a.join(" "));
  const simErr = {
    id: "sim_k_err",
    location: { x: 0.5, y: 64, z: 0.5 },
    dimension: { id: "minecraft:overworld", spawnEntity: () => puppetMock, getEntities: () => [] },
    isValid: () => true,
    addEffect() {},
    triggerEvent() { throw new Error("boom_become_bot"); },
    getComponent: () => null,
  };
  hooksK.emit("bot:spawned", { id: "sim_k_err", name: "リゼ-2", index: 1, ownerId: "p1", sim: simErr, dim: simErr.dimension, label: "待機中" });
  hooksK.emit("bot:tick", { id: "sim_k_err", sim: simErr, dim: simErr.dimension, nowMs: Date.now() + 31000, invisReapply: true });
  console.warn = origWarn;
  const errLines = warns.filter((w) => w.includes("applySimInvisibility.become_bot"));
  assert.equal(errLines.length, 1, "warnOncePuppetErr must log triggerEvent failure once");

  // (B) BeatMinecraftTask crafts iron_chestplate then iron_helmet before diamond_pickaxe/portal
  const bm = BeatMinecraftTask("beat_minecraft");
  const us = createUserTaskState(0);
  const a1 = resolveTaskTree(bm, {
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: () => "minecraft:air",
    pickLevel: 3,
    invCounts: { "minecraft:iron_pickaxe": 1, "minecraft:iron_ingot": 13, "minecraft:diamond": 3, "minecraft:stick": 4 },
    dimId: "minecraft:overworld",
    userState: us,
  });
  assert.equal(a1?.op, "craft_catalog");
  assert.equal(a1?.targetId, "minecraft:iron_chestplate");

  const a2 = resolveTaskTree(bm, {
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: () => "minecraft:air",
    pickLevel: 3,
    invCounts: { "minecraft:iron_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_ingot": 5, "minecraft:diamond": 3, "minecraft:stick": 4 },
    dimId: "minecraft:overworld",
    userState: us,
  });
  assert.equal(a2?.op, "craft_catalog");
  assert.equal(a2?.targetId, "minecraft:iron_helmet");

  const a3 = resolveTaskTree(bm, {
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: () => "minecraft:air",
    pickLevel: 3,
    invCounts: { "minecraft:iron_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:diamond": 3, "minecraft:stick": 4 },
    dimId: "minecraft:overworld",
    userState: us,
  });
  assert.equal(a3?.op, "craft");
  assert.equal(a3?.recipe, "diamond_pickaxe");
});

test("46. v1.7.10 portal stand/mine-first/reset/verify (A,B), underwater no-jump break (C), pickLevel<4 armor gate (D), markMentalBlocked (E), water combat LOS (F)", () => {
  assert.ok(semverGte(VERSION, "1.7.10"));

  // (A-4) Shared portalFrameCells / portalInnerCells
  const fCells = portalFrameCells({ x: 10, y: 64, z: 20 });
  const iCells = portalInnerCells({ x: 10, y: 64, z: 20 });
  assert.equal(fCells.length, 10);
  assert.equal(iCells.length, 6);

  // (D) pickLevel >= 4 skips iron armor and goes straight to bucket (p1_portal standard gear)
  const bm = BeatMinecraftTask();
  const us = createUserTaskState(0);
  const p1Act = resolveTaskTree(bm, {
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: () => "minecraft:air",
    pickLevel: 4,
    invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_ingot": 8, "minecraft:flint": 2 },
    dimId: "minecraft:overworld",
    userState: us,
  });
  assert.equal(p1Act?.op, "craft_catalog");
  assert.equal(p1Act?.targetId, "minecraft:bucket");

  // (F) hasCombatLineOfSight passes through water (drowned), still blocks through stone
  const waterWorld = (x, y, z) => (x === 2 ? "minecraft:water" : "minecraft:air");
  assert.equal(hasCombatLineOfSight(waterWorld, { x: 0.5, y: 64, z: 0.5 }, { x: 4.5, y: 64, z: 0.5 }), true);
  const stoneWorld = (x, y, z) => (x === 2 ? "minecraft:stone" : "minecraft:air");
  assert.equal(hasCombatLineOfSight(stoneWorld, { x: 0.5, y: 64, z: 0.5 }, { x: 4.5, y: 64, z: 0.5 }), false);

  // (A-1/A-2/B/C) BodyAdapter integration: build_portal & underwater ceiling break
  const hooks = createEventHookBus();
  const emitted = [];
  hooks.on("portal:verify_failed", (p) => emitted.push({ ev: "portal:verify_failed", ...p }));
  hooks.on("portal:cleared", (p) => emitted.push({ ev: "portal:cleared", ...p }));
  const blocks = new Map();
  const bKey = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  const setB = (x, y, z, id) => blocks.set(bKey(x, y, z), id);
  // Floor at y=63 around portal site (10,64,20) and standing spot (11,64,18)
  for (let x = 8; x <= 15; x++) for (let z = 16; z <= 24; z++) setB(x, 63, z, "minecraft:stone");
  // Place solid rock inside inner cell (11,65,20) to verify mine-before-place (A-2)
  setB(11, 65, 20, "minecraft:stone");
  let allowPortalPlace = false;
  const mockDim = {
    id: "minecraft:overworld",
    getBlock(pos) {
      const k = bKey(pos.x, pos.y, pos.z);
      return {
        typeId: blocks.get(k) || "minecraft:air",
        setType(t) {
          if (t === "minecraft:portal" && !allowPortalPlace) return; // simulate failed portal formation
          blocks.set(k, t);
        },
      };
    },
    getEntities() { return []; },
    runCommand() {},
  };
  const invSlots = new Array(36).fill(null);
  invSlots[0] = { typeId: "minecraft:diamond_pickaxe", amount: 1 };
  invSlots[1] = { typeId: "minecraft:obsidian", amount: 10 };
  invSlots[2] = { typeId: "minecraft:flint_and_steel", amount: 1 };
  let jumped = 0, knocked = 0, stoppedSwim = 0, brokeCells = [];
  const mockSim = {
    id: "sim_1710",
    name: "リゼ",
    isValid: () => true,
    isOnGround: true,
    dimension: mockDim,
    location: { x: 11.5, y: 64, z: 18.5 }, // standing spot (px+1, py, pz-2)
    selectedSlotIndex: 0,
    getComponent(cid) {
      if (cid === "minecraft:inventory") {
        return {
          container: {
            size: 36,
            getItem: (i) => invSlots[i],
            setItem: (i, it) => { invSlots[i] = it; },
          },
        };
      }
      if (cid === "minecraft:health") return { currentValue: 20, effectiveMax: 20 };
      return null;
    },
    getVelocity: () => ({ x: 0, y: 0, z: 0 }),
    addEffect() {},
    removeEffect() {},
    stopMoving() {},
    stopSwimming() { stoppedSwim++; },
    jump() { jumped++; },
    applyKnockback() { knocked++; },
    lookAtBlock() {},
    lookAtLocation() {},
    moveToLocation() {},
    breakBlock(cell) { brokeCells.push(cell); return true; },
    stopBreakingBlock() {},
  };
  const mockMc = { ItemStack: class { constructor(id, amt) { this.typeId = id; this.amount = amt; } } };
  const mockWorld = { getAllPlayers: () => [], getDimension: () => mockDim };
  const mgr = createBotManager({ mc: mockMc, gt: {}, system: { currentTick: 100 }, hooks, world: mockWorld });
  const st = {
    id: "sim_1710",
    ownerId: "owner_1",
    name: "リゼ",
    index: 0,
    sim: mockSim,
    runner: createDefaultTaskRunner(0),
    lizeNav: createLizeNavState(),
    gate: createTargetGateState(),
    goalSpec: { kind: "dragon" },
    rawGoal: "beat_minecraft",
    label: "",
  };
  st.runner.chains[4].userState.portalSite = { x: 10, y: 64, z: 20 };
  mgr.bots.set("sim_1710", st);

  // Step 1 (A-2): inner stone at (11,65,20) must be mined FIRST with ZERO obsidian placed
  mgr.driveBrain4Tick(mockWorld);
  assert.equal(brokeCells.length, 1);
  assert.deepEqual({ x: brokeCells[0].x, y: brokeCells[0].y, z: brokeCells[0].z }, { x: 11, y: 65, z: 20 });
  assert.equal(invSlots[1].amount, 10, "No obsidian placed while inner solid remains");

  // Clear activeBreak and stone, then test B verify_failed (flint_and_steel NOT consumed!)
  st.activeBreak = null;
  setB(11, 65, 20, "minecraft:air");
  mgr.driveBrain4Tick(mockWorld);
  assert.ok(!invSlots[1], "All 10 obsidian placed once 16 cells clear");
  assert.equal(invSlots[2]?.amount, 1, "flint_and_steel preserved on portal verify failure");
  assert.equal(st.knownPortalPosByDim?.["minecraft:overworld"], undefined);
  assert.ok(emitted.some((e) => e.ev === "portal:verify_failed"), "portal:verify_failed emitted");

  // Now allow portal placement -> verify succeeds, flint_and_steel consumed, knownPortalPos recorded
  allowPortalPlace = true;
  mgr.driveBrain4Tick(mockWorld);
  assert.ok(!invSlots[2], "flint_and_steel consumed on portal verify success");
  assert.deepEqual(st.knownPortalPosByDim?.["minecraft:overworld"], { x: 11, y: 65, z: 20 });

  // Remove portal block -> next driveBrain4Tick emits portal:cleared
  setB(11, 65, 20, "minecraft:air");
  mgr.driveBrain4Tick(mockWorld);
  assert.equal(st.knownPortalPosByDim?.["minecraft:overworld"], null);
  assert.ok(emitted.some((e) => e.ev === "portal:cleared"), "portal:cleared emitted");

  // (C) Underwater ceiling break (headW + activeBreak.ignoreFluidGuard) must NOT jump or knockback
  setB(11, 64, 18, "minecraft:water");
  setB(11, 65, 18, "minecraft:water");
  setB(11, 66, 18, "minecraft:stone");
  st.activeBreak = { cell: { x: 11, y: 66, z: 18 }, origType: "minecraft:stone", allowBareHand: true, ignoreFluidGuard: true, startTick: 100 };
  jumped = 0; knocked = 0; stoppedSwim = 0;
  mgr.driveMotion2Tick();
  assert.equal(jumped, 0, "No jump during underwater ignoreFluidGuard break");
  assert.equal(knocked, 0, "No upward knockback during underwater ignoreFluidGuard break");
  assert.ok(stoppedSwim >= 1, "stopSwimming called to settle on floor");
});

test("47. v1.7.11 lava ban/visible/memory (A/B), fuel wood reserve (C), recentAttacker combat (D), 6-bot team portal/diamond cap (F/G/H)", () => {
  assert.ok(semverGte(VERSION, "1.7.11"), "VERSION must be >= 1.7.11");
  resetTeamBoard();

  // A: Banned lava cell is skipped in BeatMinecraftTask
  {
    const gate = createTargetGateState();
    const nowMs = 50000;
    const pourPos = { x: 4, y: -52, z: 0 };
    banTargetCell(gate, pourPos, "lava_approach_15s", nowMs);
    const readId = (x, y, z) => {
      if (x === 4 && y === -53 && z === 0) return "minecraft:lava";
      if (x === 4 && y === -52 && z === 0) return "minecraft:air";
      return "minecraft:deepslate";
    };
    const task = BeatMinecraftTask("beat_minecraft");
    const res = task.resolve({
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:water_bucket": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId, pickLevel: 4, dimId: "minecraft:overworld", gate, nowMs, squadSize: 1,
    });
    assert.notEqual(res.op, "pour_water", "banned lava pour cell must not be picked");
    assert.notEqual(res.reason, "approach_lava", "banned lava must not trigger approach_lava");
  }

  // B-1: Visible lava at r=18 with clear LOS is found; behind solid wall is NOT found (no X-ray)
  {
    const readVisible = (x, y, z) => {
      if (x === 18 && y === -53 && z === 0) return "minecraft:lava";
      if (y === -52 || y === -51) return "minecraft:air";
      return "minecraft:deepslate";
    };
    const readWalled = (x, y, z) => {
      if (x === 18 && y === -53 && z === 0) return "minecraft:lava";
      if (x === 18 && y === -52 && z === 0) return "minecraft:air";
      return "minecraft:deepslate";
    };
    const task = BeatMinecraftTask("beat_minecraft");
    const hitVis = task.resolve({
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:water_bucket": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId: readVisible, pickLevel: 4, dimId: "minecraft:overworld", nowMs: 50000, squadSize: 1,
    });
    assert.equal(hitVis.reason, "approach_lava", "visible lava at r=18 should be approached");

    const hitWall = task.resolve({
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:water_bucket": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId: readWalled, pickLevel: 4, dimId: "minecraft:overworld", nowMs: 50000, squadSize: 1,
    });
    assert.notEqual(hitWall.reason, "approach_lava", "wall-occluded lava at r=18 must NOT be found (no X-ray)");
  }

  // B-2: Remembered lava in userState.lavaSeen is revisited when no visible lava nearby
  {
    const userState = { lavaSeen: [{ x: 30, y: -53, z: 0 }] };
    const readId = (x) => (Math.abs(x) > 25 ? null : "minecraft:deepslate");
    const task = BeatMinecraftTask("beat_minecraft");
    const res = task.resolve({
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:water_bucket": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId, pickLevel: 4, dimId: "minecraft:overworld", userState, nowMs: 50000, squadSize: 1,
    });
    assert.equal(res.reason, "revisit_lava", "unloaded remembered lava should be revisited");
  }

  // C: Smelting never burns last 2 planks when sticks < 2
  {
    const subNoFuel = resolveNextTaskFromInventory(
      { kind: "pickaxe", level: 3 },
      { "minecraft:stone_pickaxe": 1, "minecraft:raw_iron": 3, "minecraft:oak_planks": 2, "minecraft:cobblestone": 10 }
    );
    assert.equal(subNoFuel.action, "gather_ore", "must mine coal instead of burning last 2 planks");
    assert.equal(subNoFuel.targetId, "minecraft:coal");

    const subWithReserve = resolveNextTaskFromInventory(
      { kind: "pickaxe", level: 3 },
      { "minecraft:stone_pickaxe": 1, "minecraft:raw_iron": 3, "minecraft:oak_planks": 4, "minecraft:cobblestone": 10 }
    );
    assert.equal(subWithReserve.action, "smelt_iron", "4 planks allows burning 2 while reserving 2");

    const catNoFuel = CraftCatalogTask({ targetId: "minecraft:iron_ingot", need: 1 }).resolve({
      invCounts: { "minecraft:raw_iron": 1, "minecraft:oak_planks": 2 },
    });
    assert.equal(catNoFuel.kind, "CataloguedResourceTask", "CraftCatalogTask smelt must mine coal instead of burning last 2 planks");
    assert.equal(catNoFuel.goal.kind, "coal");
  }

  // D-2 & D-3: Recent attacker bypasses LOS/ban & suppresses low_hp_flee within 3.1m
  {
    const banned = new Map([["z1", 999999]]);
    const solidWall = () => "minecraft:stone";
    const ra = { id: "z1", typeId: "minecraft:polar_bear", x: 2.0, y: -52, z: 0.5, dist: 2.0 };
    const picked = pickCombatThreat({
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId: solidWall,
      bannedCombatEntities: banned,
      recentAttacker: ra,
      nowMs: 50000,
    });
    assert.equal(picked?.id, "z1", "recent attacker <= 4.5m must bypass LOS & ban (even neutral mob)");

    const actMelee = decideCombatAction({
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId: solidWall,
      hpRatio: 0.25,
      recentAttacker: ra,
      nowMs: 50000,
    });
    assert.equal(actMelee?.op, "attack", "must fight back instead of low_hp_flee when recent attacker <= 3.1m");
  }

  // F, G, H: 6-bot team portal single-holder, 2-diamond-pick cap & team lava.seen
  {
    resetTeamBoard();
    setTeamCounts("owner1", { "minecraft:diamond_pickaxe": 2 });
    const readPlain = () => "minecraft:deepslate";
    const task = BeatMinecraftTask("beat_minecraft");
    const nowMs = 60000;

    const r1 = task.resolve({
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:water_bucket": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId: readPlain, pickLevel: 4, dimId: "minecraft:overworld",
      ownerId: "owner1", botId: "b1", squadSize: 6, nowMs,
    });
    assert.equal(holderOf("owner1", "portal.overworld", nowMs), "b1", "b1 should claim portal.overworld");
    assert.notEqual(r1.label, "金ブーツ作成", "holder proceeds with portal work");

    const r2 = task.resolve({
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:golden_boots": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId: readPlain, pickLevel: 4, dimId: "minecraft:overworld",
      ownerId: "owner1", botId: "b2", squadSize: 6, nowMs,
    });
    // v1.8.0 B-1: non-holder with golden_boots & without holder pos holds
    assert.equal(r2.op, "hold", "non-holder with golden_boots without holder pos holds");

    const r3 = task.resolve({
      invCounts: { "minecraft:iron_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:golden_boots": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId: readPlain, pickLevel: 3, dimId: "minecraft:overworld",
      ownerId: "owner1", botId: "b3", squadSize: 6, nowMs,
    });
    assert.equal(r3.op, "hold", "3rd bot without diamond pick skips diamond mining & holds when team has 2 (v1.7.12 C-2)");

    recordTeamLavaSeen("owner1", { x: 40, y: -53, z: 0 }, { by: "b2", now: nowMs });
    const r1TeamLava = task.resolve({
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:water_bucket": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId: (x) => (Math.abs(x) > 25 ? null : "minecraft:deepslate"),
      pickLevel: 4, dimId: "minecraft:overworld",
      ownerId: "owner1", botId: "b1", squadSize: 6, nowMs: nowMs + 1000,
    });
    assert.equal(r1TeamLava.reason, "revisit_lava", "holder uses team shared lava.seen");
  }

  // v1.7.11_1 (1-1, 1-2, 1-3)
  {
    // 1-1: Non-holder with golden_boots & no holder pos returns op: "hold" (never op: "none")
    resetTeamBoard();
    setTeamCounts("owner2", { "minecraft:diamond_pickaxe": 2 });
    const task = BeatMinecraftTask("beat_minecraft");
    const nowMs = 70000;
    task.resolve({
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:water_bucket": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId: () => "minecraft:deepslate", pickLevel: 4, dimId: "minecraft:overworld",
      ownerId: "owner2", botId: "b1", squadSize: 6, nowMs,
    });
    const rHold = task.resolve({
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:golden_boots": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId: () => "minecraft:deepslate", pickLevel: 4, dimId: "minecraft:overworld",
      ownerId: "owner2", botId: "b2", squadSize: 6, nowMs,
    });
    assert.equal(rHold.op, "hold", "waiting non-holder must return op: 'hold', not 'none'");

    // 1-2: Player recentAttacker is ignored (never counter-attacks owner/peers)
    const pThreat = pickCombatThreat({
      botPos: { x: 0.5, y: 64, z: 0.5 },
      readId: () => "minecraft:air",
      recentAttacker: { id: "p1", typeId: "minecraft:player", x: 2.0, y: 64, z: 0.5, dist: 1.5 },
      nowMs: 70000,
    });
    assert.equal(pThreat, null, "minecraft:player must never be picked via recentAttacker");
  }
});

test("48. v1.7.12 dragon before SUPPORT (C-1), maxPeerObsidian & gameMs (C-3/C-4) [B-1 expose sub-test removed in v1.7.13]", () => {

  // C-1: SUPPORT role still enters BeatMinecraftTask for dragon goal
  {
    resetTeamBoard();
    const runner = createDefaultTaskRunner();
    const act = stepTaskRunner(runner, {
      goalSpec: { kind: "dragon", raw: "beat_minecraft" },
      rawGoal: "beat_minecraft",
      squadRole: SQUAD_ROLES.SUPPORT,
      squadSize: 6,
      ownerId: "ownerC1",
      botId: "b2",
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:water_bucket": 1 },
      botPos: { x: 0.5, y: 64, z: 0.5 },
      readId: () => "minecraft:air",
      pickLevel: 4,
      dimId: "minecraft:overworld",
      nowMs: 20_000,
      gameMs: 20_000,
    });
    assert.notEqual(act.label, "支援・原木確保", "SUPPORT bot on dragon goal must not be hijacked by SquadSupportTask");
  }

  // C-4: maxPeerObsidian lets highest-obsidian bot claim first; 60s open fallback lets peer claim
  {
    resetTeamBoard();
    setTeamCounts("ownerC4", { "minecraft:diamond_pickaxe": 2 });
    const task = BeatMinecraftTask("beat_minecraft");
    const readPlain = () => "minecraft:deepslate";

    // Low-obsidian bot checks at t=1000 when peer has 9 obsidian -> cannot claim yet
    const rLow0 = task.resolve({
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:golden_boots": 1, "minecraft:obsidian": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 }, readId: readPlain, pickLevel: 4, dimId: "minecraft:overworld",
      ownerId: "ownerC4", botId: "b2", squadSize: 6, nowMs: 1000, gameMs: 1000, maxPeerObsidian: 9,
    });
    assert.equal(holderOf("ownerC4", "portal.overworld", 1000), null, "lower-obsidian bot defers when job just opened");
    assert.equal(rLow0.op, "hold");

    // 60s later in gameMs -> lower-obsidian bot can claim as fallback
    task.resolve({
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:obsidian": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 }, readId: readPlain, pickLevel: 4, dimId: "minecraft:overworld",
      ownerId: "ownerC4", botId: "b2", squadSize: 6, nowMs: 61_000, gameMs: 61_000, maxPeerObsidian: 9,
    });
    assert.equal(holderOf("ownerC4", "portal.overworld", 61_000), "b2", "after 60s open fallback, peer can claim");
  }
});

test("49. v1.7.13 active portal frame guard (A), arrived lavaSeen immediate drop (B-3), close-range LOS bypass (C), falling block stair_up guard (D)", () => {
  // A: Obsidian adjacent to minecraft:portal is never chosen as ore/obsidian target OR pathfinder break
  {
    const readPortalWorld = (x, y, z) => {
      if (y < 64) return "minecraft:netherrack";
      if (x === 2 && y === 64 && z === 0) return "minecraft:obsidian";
      if (x === 2 && y === 65 && z === 0) return "minecraft:obsidian";
      if (x === 2 && y === 64 && z === 1) return "minecraft:portal";
      if (x === 2 && y === 65 && z === 1) return "minecraft:portal";
      return "minecraft:air";
    };
    const oreRes = findNearestOre(readPortalWorld, { x: 0.5, y: 64, z: 0.5 }, "minecraft:obsidian", 4, { xray: true, maxR: 6 });
    assert.equal(oreRes.hit, null, "obsidian adjacent to portal must not be selected by scanNearestOre");
    const veinHit = pickAdjacentVeinOre(readPortalWorld, { x: 1, y: 64, z: 0 }, "minecraft:obsidian", 4);
    assert.equal(veinHit, null, "obsidian adjacent to portal must not be selected by pickAdjacentVeinOre");

    // Pathfinder must not break the portal frame wall at x=2 to reach (4, 64, 0)
    const wallWorld = (x, y, z) => {
      if (y < 64) return "minecraft:netherrack";
      if (x === 2 && (y === 64 || y === 65) && Math.abs(z) <= 4) return "minecraft:obsidian";
      if (x === 2 && (y === 64 || y === 65) && z === 0) return "minecraft:obsidian";
      if (x === 3 && (y === 64 || y === 65) && Math.abs(z) <= 4) return "minecraft:portal";
      if (Math.abs(z) > 4 && (y === 64 || y === 65)) return "minecraft:bedrock";
      return "minecraft:air";
    };
    const nav = createLizeNavState();
    const goal = GoalBlock(5, 64, 0);
    for (let i = 0; i < 12; i++) {
      advanceSearch(nav, goal, { readId: wallWorld, botPos: { x: 0.5, y: 64, z: 0.5 }, allowDig: true, allowPlace: false, pickLevel: 4, nowMs: 1000 + i * 50 });
    }
    const breaksPortalFrame = (nav.path || []).some((step) => step.act === "break" && step.cell && step.cell.x === 2 && (step.cell.y === 64 || step.cell.y === 65));
    assert.equal(breaksPortalFrame, false, "pathfinder must never plan to break an active portal frame obsidian");
  }

  // B-3: Arrived within 4.5m of pour cell without visible lava -> drop record immediately, do NOT stall in revisit_lava
  {
    resetTeamBoard();
    const userState = {
      lavaSeen: [{ x: 3, y: -52, z: 0, pour: { x: 2, y: -52, z: 0 }, at: 10_000 }],
    };
    const readNoPour = (x, y, z) => {
      if (x === 3 && y === -52 && z === 0) return "minecraft:lava"; // behind wall (not visible)
      return "minecraft:deepslate";
    };
    const task = BeatMinecraftTask("beat_minecraft");
    const act = task.resolve({
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:water_bucket": 1 },
      botPos: { x: 0.5, y: -52, z: 0.5 },
      readId: readNoPour, pickLevel: 4, dimId: "minecraft:overworld",
      userState, squadSize: 1, nowMs: 11_000,
    });
    assert.equal(userState.lavaSeen.length, 0, "arrived unpourable lavaSeen record must be dropped immediately");
    assert.notEqual(act.reason, "revisit_lava", "must not return revisit_lava when already arrived");
  }

  // C: Close zombie (hDist <= 2.5, |dy| <= 1.5) is picked even when LOS is blocked by a solid block
  {
    const threat = pickCombatThreat({
      botPos: { x: 0.5, y: -49, z: 0.5 },
      readId: () => "minecraft:deepslate", // solid wall blocking LOS
      nearestHostile: { id: "z2", typeId: "minecraft:zombie", x: 2.5, y: -50, z: 0.5, dist: 2.24 },
      nowMs: 50_000,
    });
    assert.ok(threat && threat.id === "z2", "zombie within hDist<=2.5 & |dy|<=1.5 must be targeted even if LOS is blocked");
  }

  // D: Ascending staircase (stair_up) rotates direction when gravel is directly above target cell
  {
    const readGravelAbove = (x, y, z) => {
      if (x === 0 && y === -47 && z === 0) return "minecraft:gravel"; // directly above (0, -48, 0) = by + 2
      if (x === 0 && y === -48 && z === 0) return "minecraft:deepslate";
      if (y < -50) return "minecraft:deepslate";
      return "minecraft:air";
    };
    const step = stepStripMine(readGravelAbove, { x: 0.5, y: -50, z: 0.5 }, 0, -40);
    assert.equal(step.action, "rotate_dir", "stair_up must rotate_dir when gravel is directly above dig cell");
    assert.equal(step.reason, "falling_block_above");
  }
});

test("50. v1.8.0 pickPortalSite (A-1), obsidianMode (A-2), golden boots (B-1), NetherStageTask (B-2), DDA rays (B-4), combat (B-5), EyePrepTask (B-6), no unimplemented ops (B-10)", () => {
  // A-1: platform edge picks standable candidate; banned site skipped; no candidate -> null & search goal
  const edgeWorld = (x, y, z) => {
    if (y === 79 && x >= 0 && x <= 8 && z >= -4 && z <= 4) return "minecraft:stone";
    return "minecraft:air";
  };
  const edgeSite = pickPortalSite(edgeWorld, { x: 7.6, y: 80, z: -2.5 });
  assert.ok(edgeSite, "A-1: must find standable site near platform edge");
  assert.ok(
    isStandable(edgeWorld, { x: edgeSite.x + 1, y: edgeSite.y, z: edgeSite.z - 2 }) ||
    isStandable(edgeWorld, { x: edgeSite.x + 1, y: edgeSite.y, z: edgeSite.z + 2 }),
    "A-1: chosen site must have standable spot"
  );
  const edgeSite2 = pickPortalSite(edgeWorld, { x: 7.6, y: 80, z: -2.5 }, {
    isBanned: (s) => s.x === edgeSite.x && s.y === edgeSite.y && s.z === edgeSite.z,
  });
  assert.ok(edgeSite2 && (edgeSite2.x !== edgeSite.x || edgeSite2.z !== edgeSite.z), "A-1: banned site must not be re-selected");
  assert.equal(pickPortalSite(() => "minecraft:air", { x: 0.5, y: 80, z: 0.5 }), null, "A-1: air-only world returns null");
  const noSiteAct = BeatMinecraftTask("beat_minecraft").resolve({
    botPos: { x: 0.5, y: 80, z: 0.5 }, readId: () => "minecraft:air", pickLevel: 4,
    invCounts: { "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1, "minecraft:obsidian": 10, "minecraft:flint_and_steel": 1 },
    dimId: "minecraft:overworld", userState: createUserTaskState(0),
  });
  assert.equal(noSiteAct.op, "goal");
  assert.equal(noSiteAct.label, "ポータル用地探し");

  // A-2: obsidianMode skips lava_ahead & lava_side, keeps next-col floor lava guard; non-obsidianMode unchanged
  const lavaAheadWorld = (x, y, z) => {
    if (x === 2 && y === -57 && z === 0) return "minecraft:lava"; // 2 blocks ahead
    if (x === 1 && y === -57 && z === 1) return "minecraft:lava"; // side of next col
    return "minecraft:deepslate";
  };
  const smObs = stepStripMine(lavaAheadWorld, { x: 0.5, y: -57, z: 0.5 }, 0, -57, { scaffoldItem: "minecraft:cobblestone", obsidianMode: true });
  assert.equal(smObs.action, "dig", "A-2: obsidianMode must dig instead of plug_lava/rotate_dir on lava_ahead/lava_side");
  const smNormal = stepStripMine(lavaAheadWorld, { x: 0.5, y: -57, z: 0.5 }, 0, -57, { scaffoldItem: "minecraft:cobblestone", obsidianMode: false });
  assert.ok(smNormal.action === "plug_lava" || smNormal.action === "rotate_dir", "A-2: normal mode keeps lava_ahead guard");
  const lavaFloorNext = (x, y, z) => (x === 1 && y === -58 && z === 0 ? "minecraft:lava" : "minecraft:deepslate");
  const smFloor = stepStripMine(lavaFloorNext, { x: 0.5, y: -57, z: 0.5 }, 0, -57, { scaffoldItem: "minecraft:cobblestone", obsidianMode: true });
  assert.ok(smFloor.action === "plug_lava" || smFloor.action === "rotate_dir", "A-2: obsidianMode still protects next-col floor lava");

  // B-1: golden boots kept physically in Nether, cleared in Overworld
  const eqState = { Feet: { typeId: "minecraft:golden_boots" } };
  const makeMockSim = (dimId) => ({
    dimension: { id: dimId },
    __lizeEquippedArmor: { Head: null, Chest: null, Legs: null, Feet: { typeId: "minecraft:golden_boots" }, Offhand: null },
    getComponent: (k) => k === "minecraft:equippable" ? {
      getEquipment: (sl) => eqState[sl] || null,
      setEquipment: (sl, v) => { eqState[sl] = v; },
    } : null,
    addEffect() {}, removeEffect() {},
  });
  clearSimPhysicalArmor(makeMockSim("minecraft:nether"));
  assert.equal(eqState.Feet?.typeId, "minecraft:golden_boots", "B-1: Nether keeps physical golden_boots");
  clearSimPhysicalArmor(makeMockSim("minecraft:overworld"));
  assert.equal(eqState.Feet, undefined, "B-1: Overworld clears physical golden_boots");
  syncSimArmorDefense(makeMockSim("minecraft:nether"), { Feet: { typeId: "minecraft:golden_boots" } });
  assert.equal(eqState.Feet?.typeId, "minecraft:golden_boots", "B-1: syncSimArmorDefense re-equips golden_boots in Nether");

  // B-2: NetherStageTask group split, cross-group help, return, revert on total drop
  resetTeamBoard();
  setTeamCounts("nOwner", { "minecraft:blaze_rod": 0, "minecraft:ender_pearl": 0 });
  const nt = NetherStageTask();
  const baseNether = { botPos: { x: 0.5, y: 64, z: 0.5 }, readId: () => "minecraft:air", dimId: "minecraft:nether", ownerId: "nOwner", squadSize: 6, nowMs: 1000 };
  const b0 = nt.resolve({ ...baseNether, botIndex: 0, userState: createUserTaskState(0) });
  assert.equal(b0.label, "要塞探索", "B-2: bot 0 is blaze group");
  const b3 = nt.resolve({ ...baseNether, botIndex: 3, userState: createUserTaskState(3) });
  assert.equal(b3.label, "森探索", "B-2: bot 3 is pearl group");
  // Blaze target met -> bot 0 helps pearl group
  setTeamCounts("nOwner", { "minecraft:blaze_rod": 7, "minecraft:ender_pearl": 0 });
  const b0Help = nt.resolve({ ...baseNether, botIndex: 0, userState: createUserTaskState(0) });
  assert.equal(b0Help.label, "森探索", "B-2: blaze group helps pearl group when rods done");
  // Both targets met -> return via knownPortalPos
  setTeamCounts("nOwner", { "minecraft:blaze_rod": 7, "minecraft:ender_pearl": 14 });
  const bRet = nt.resolve({ ...baseNether, botIndex: 0, knownPortalPos: { x: 10, y: 64, z: 10 }, userState: createUserTaskState(0) });
  assert.equal(bRet.label, "ネザー帰還", "B-2: returns when both targets met");
  // Total drops (e.g. death) -> resumes gathering
  setTeamCounts("nOwner", { "minecraft:blaze_rod": 5, "minecraft:ender_pearl": 14 });
  const bResume = nt.resolve({ ...baseNether, botIndex: 0, knownPortalPos: { x: 10, y: 64, z: 10 }, userState: createUserTaskState(0) });
  assert.equal(bResume.label, "要塞探索", "B-2: resumes gathering when total drops");

  // B-4: DDA ray bundle stops at first solid wall (never sees nether_bricks behind wall)
  const occludedFortress = (x, y, z) => {
    if (x === 5) return "minecraft:netherrack"; // solid wall at x=5
    if (x === 10) return "minecraft:nether_bricks"; // hidden behind wall
    return "minecraft:air";
  };
  const scanBlocked = scanLandmarkRays(occludedFortress, { x: 0.5, y: 65.62, z: 0.5 });
  assert.equal(scanBlocked.fortress, null, "B-4: must NOT see nether_bricks behind netherrack wall");
  const openFortress = (x, y, z) => (x === 10 && Math.abs(y - 65) <= 4 && Math.abs(z) <= 4 ? "minecraft:nether_bricks" : "minecraft:air");
  const scanOpen = scanLandmarkRays(openFortress, { x: 0.5, y: 65.62, z: 0.5 });
  assert.ok(scanOpen.fortress && scanOpen.fortress.x === 10, "B-4: sees visible nether_bricks");

  // B-5: ghast ignored, hoglin flees <= 8m, blaze approaches ground below
  const ghastThreat = pickCombatThreat({
    botPos: { x: 0.5, y: 64, z: 0.5 }, readId: () => "minecraft:air",
    nearestHostile: { id: "g1", typeId: "minecraft:ghast", x: 5, y: 70, z: 0, dist: 7.8 },
  });
  assert.equal(ghastThreat, null, "B-5: ghast must not be proactively targeted");
  const hogFlee = decideCombatAction({
    botPos: { x: 0.5, y: 64, z: 0.5 }, readId: () => "minecraft:air",
    nearestHoglin: { id: "h1", typeId: "minecraft:hoglin", x: 5, y: 64, z: 0, dist: 5.0 },
  });
  assert.equal(hogFlee?.label, "ホグリン回避", "B-5: hoglin within 8m triggers flee");
  const blazeApproach = decideCombatAction({
    botPos: { x: 0.5, y: 64, z: 0.5 },
    readId: (_x, y) => (y <= 63 ? "minecraft:nether_bricks" : "minecraft:air"),
    nearestHostile: { id: "bl1", typeId: "minecraft:blaze", x: 6.5, y: 69, z: 0.5, dist: 7.8 },
  });
  assert.equal(blazeApproach?.goal?.y, 64, "B-5: floating blaze approach targets ground below blaze");


  // B-5 (1): unprovoked enderman closer than real hostile must NOT mask the real hostile
  {
    let lastAct = null;
    const simB5 = {
      id: "sim_b5",
      dimension: {
        id: "minecraft:nether",
        getBlock: ({ x, y, z }) => ({ typeId: y < 64 ? "minecraft:nether_bricks" : "minecraft:air" }),
        getEntities: () => [
          { id: "e_unprov", typeId: "minecraft:enderman", location: { x: 2.5, y: 64, z: 0.5 }, getComponent: () => null },
          { id: "z_real", typeId: "minecraft:wither_skeleton", location: { x: 4.5, y: 64, z: 0.5 }, getComponent: () => null },
        ],
      },
      location: { x: 0.5, y: 64, z: 0.5 },
      isValid: () => true,
      getComponent: () => null,
      lookAtEntity() {}, attackEntity() {}, stopMoving() {},
    };
    const mgrB5 = createBotManager({ mc: {}, gt: {}, system: { currentTick: 20 }, hooks: createEventHookBus() });
    const runnerB5 = createDefaultTaskRunner(0);
    const origPrio = runnerB5.chains[2].getPriority;
    runnerB5.chains[2].getPriority = (c) => { lastAct = c.nearestHostile; return origPrio(c); };
    mgrB5.bots.set("sim_b5", {
      id: "sim_b5", index: 0, slotIndex: 0, ownerId: "pB5", name: "リゼ", sim: simB5,
      lizeNav: createLizeNavState(), gate: createTargetGateState(), runner: runnerB5,
      goalSpec: { kind: "dragon" }, rawGoal: "beat_minecraft",
      bannedCombatEntities: new Map(), provokedIds: new Map(), equippedArmor: {},
      netherLandmarks: {}, netherPortalFrameByDim: {},
    });
    mgrB5.driveBrain4Tick();
    assert.equal(lastAct?.id, "z_real", "B-5 (1): unprovoked enderman must not mask wither_skeleton behind it");
  }

  // B-6: EyePrepTask eyes.maker claim, handover, deliver_to_bot, EYES_DONE hold
  resetTeamBoard();
  setTeamCounts("eOwner", { "minecraft:blaze_rod": 7, "minecraft:ender_pearl": 14, "minecraft:ender_eye": 0 });
  const ep = EyePrepTask();
  const m1 = ep.resolve({
    botPos: { x: 0.5, y: 64, z: 0.5 }, dimId: "minecraft:overworld", ownerId: "eOwner", botId: "b1", squadSize: 6,
    invCounts: { "minecraft:ender_pearl": 10, "minecraft:blaze_powder": 4 }, maxPeerPearlEyes: 4, nowMs: 1000, gameMs: 1000,
  });
  assert.equal(m1.op, "craft");
  assert.equal(m1.recipe, "ender_eye", "B-6: highest pearl+eye bot claims eyes.maker and crafts ender_eye");
  reportSquadBotPos("eOwner", "minecraft:overworld", "b1", { x: 1.5, y: 64, z: 0.5 }, 1000);
  const m2 = ep.resolve({
    botPos: { x: 0.5, y: 64, z: 0.5 }, dimId: "minecraft:overworld", ownerId: "eOwner", botId: "b2", squadSize: 6,
    invCounts: { "minecraft:ender_pearl": 4, "minecraft:blaze_powder": 2 }, maxPeerPearlEyes: 10, nowMs: 1000, gameMs: 1000,
  });
  assert.equal(m2.op, "deliver_to_bot", "B-6: non-holder within 2.5m delivers materials to eyes.maker");
  assert.equal(m2.targetId, "b1");
  setTeamCounts("eOwner", { "minecraft:ender_eye": EYES_DONE });
  const mDone = ep.resolve({
    botPos: { x: 0.5, y: 64, z: 0.5 }, dimId: "minecraft:overworld", ownerId: "eOwner", botId: "b1", squadSize: 6,
    invCounts: { "minecraft:ender_eye": 12 }, nowMs: 2000, gameMs: 2000,
  });
  assert.equal(mDone.op, "hold");
  assert.equal(mDone.label, "アイ準備完了");

  // B-10: no unimplemented ops returned in Overworld, Nether, or End
  const forbiddenOps = new Set(["throw_eye", "fill_end_frame", "shoot_target", "trade_gold_piglin", "equip_gold"]);
  const statesB10 = [
    { dimId: "minecraft:overworld", invCounts: { "minecraft:ender_eye": 12 }, botPos: { x: 0.5, y: 64, z: 0.5 }, readId: () => "minecraft:air", userState: createUserTaskState(0) },
    { dimId: "minecraft:nether", invCounts: { "minecraft:gold_ingot": 8 }, botPos: { x: 0.5, y: 64, z: 0.5 }, readId: () => "minecraft:air", userState: createUserTaskState(0) },
    { dimId: "minecraft:the_end", invCounts: { "minecraft:bow": 1, "minecraft:arrow": 16 }, botPos: { x: 0.5, y: 64, z: 0.5 }, readId: () => "minecraft:air", dragonAlive: true, crystals: [{ id: "c1", x: 10, y: 70, z: 0, caged: false, dist: 12 }], userState: createUserTaskState(0) },
  ];
  for (const stB of statesB10) {
    const a = resolveTaskTree(BeatMinecraftTask("beat_minecraft"), stB);
    assert.equal(forbiddenOps.has(a?.op), false, `B-10: must never return unimplemented op ${a?.op}`);
  }
});

test("51. v1.8.1 idempotent death (A-1), deliver_to_bot conservation (A-2), entity_kinds (A-4), adjacent_lava_guard & portal guard (A-3/A-5-1), warped forest patrol no ping-pong (B-2), ray fan (B-4/C)", () => {
  assert.equal(semverGte(VERSION, "1.8.1"), true, "VERSION must be >= 1.8.1");

  // A-1: idempotent cleanupDeadBot("death") emits bot:died once; hp<=0 routes to "death" not "invalid"
  {
    const hooks = createEventHookBus();
    const diedEvents = [];
    const despawnEvents = [];
    hooks.on("bot:died", (e) => diedEvents.push(e));
    hooks.on("bot:despawned", (e) => despawnEvents.push(e));
    const simDead = {
      id: "sim_a1",
      dimension: { id: "minecraft:nether", getBlock: () => ({ typeId: "minecraft:air" }), getEntities: () => [] },
      location: { x: 1.5, y: 64, z: 1.5 },
      isValid: () => true,
      getComponent: (k) => k === "minecraft:health" ? { currentValue: 0 } : null,
      stopMoving() {},
      respawn() {},
    };
    const mgr = createBotManager({ mc: {}, gt: {}, system: { currentTick: 100 }, hooks });
    mgr.bots.set("sim_a1", {
      id: "sim_a1", index: 0, slotIndex: 0, ownerId: "o1", name: "リゼ", sim: simDead,
      lizeNav: createLizeNavState(), gate: createTargetGateState(), runner: createDefaultTaskRunner(0),
      goalSpec: { kind: "dragon" }, rawGoal: "beat_minecraft",
      bannedCombatEntities: new Map(), provokedIds: new Map(), equippedArmor: {},
      netherLandmarks: {}, netherPortalFrameByDim: {},
    });
    // driveBrain4Tick sees validSim===true && hp<=0 -> must trigger "death", NOT "invalid"
    mgr.driveBrain4Tick();
    assert.equal(diedEvents.length, 1, "A-1: hp<=0 must emit bot:died");
    assert.equal(despawnEvents.length, 0, "A-1: hp<=0 must NOT emit bot:despawned(invalid)");
    // Calling cleanupDeadBot("death") a second time must be idempotent
    mgr.cleanupDeadBot("sim_a1", "death", { cause: "lava" });
    assert.equal(diedEvents.length, 1, "A-1: second cleanupDeadBot(death) must not double-emit bot:died");
  }

  // A-2: deliver_to_bot item conservation (normal transfer + full target preserves sender)
  {
    class MockItemStack {
      constructor(typeId, amount = 1) { this.typeId = typeId; this.amount = amount; this.maxAmount = 64; }
    }
    const makeContainer = (size, initial = []) => {
      const slots = new Array(size).fill(undefined);
      initial.forEach((it, i) => { slots[i] = it; });
      return {
        size,
        getItem: (i) => slots[i],
        setItem: (i, v) => { slots[i] = v; },
        addItem: (stack) => {
          for (let i = 0; i < size; i++) {
            if (!slots[i]) { slots[i] = new MockItemStack(stack.typeId, stack.amount); return undefined; }
          }
          return stack;
        },
        _slots: slots,
      };
    };
    const countOf = (c, id) => c._slots.reduce((s, it) => s + (it && it.typeId === id ? it.amount : 0), 0);

    const srcCont = makeContainer(4, [new MockItemStack("minecraft:blaze_powder", 6), new MockItemStack("minecraft:ender_pearl", 4)]);
    const dstCont = makeContainer(4, [new MockItemStack("minecraft:ender_pearl", 2)]);
    const makeSim = (id, cont) => ({
      id,
      dimension: { id: "minecraft:overworld", getBlock: () => ({ typeId: "minecraft:air" }), getEntities: () => [] },
      location: { x: 0.5, y: 64, z: 0.5 },
      isValid: () => true,
      getComponent: (k) => k === "minecraft:inventory" ? { container: cont } : (k === "minecraft:health" ? { currentValue: 20 } : null),
      stopMoving() {},
    });
    const hooks = createEventHookBus();
    const deliverEvents = [];
    hooks.on("deliver:bot", (e) => deliverEvents.push(e));
    const mgr = createBotManager({ mc: { ItemStack: MockItemStack }, gt: {}, system: { currentTick: 50 }, hooks });
    const runnerSender = createDefaultTaskRunner(1);
    runnerSender.chains.forEach((ch) => { ch.getPriority = () => 0; });
    runnerSender.chains[runnerSender.chains.length - 1].getPriority = () => 10;
    runnerSender.chains[runnerSender.chains.length - 1].onTick = () => ({
      op: "deliver_to_bot", targetId: "b_dst", items: ["minecraft:blaze_powder", "minecraft:ender_pearl"],
    });
    const runnerDst = createDefaultTaskRunner(0);
    runnerDst.chains.forEach((ch) => { ch.getPriority = () => 0; });
    mgr.bots.set("b_src", {
      id: "b_src", index: 1, slotIndex: 1, ownerId: "o2", name: "リゼ-2", sim: makeSim("b_src", srcCont),
      lizeNav: createLizeNavState(), gate: createTargetGateState(), runner: runnerSender,
      goalSpec: { kind: "dragon" }, rawGoal: "beat_minecraft",
      bannedCombatEntities: new Map(), provokedIds: new Map(), equippedArmor: {},
      netherLandmarks: {}, netherPortalFrameByDim: {},
    });
    mgr.bots.set("b_dst", {
      id: "b_dst", index: 0, slotIndex: 0, ownerId: "o2", name: "リゼ", sim: makeSim("b_dst", dstCont),
      lizeNav: createLizeNavState(), gate: createTargetGateState(), runner: runnerDst,
      goalSpec: { kind: "dragon" }, rawGoal: "beat_minecraft",
      bannedCombatEntities: new Map(), provokedIds: new Map(), equippedArmor: {},
      netherLandmarks: {}, netherPortalFrameByDim: {},
    });
    mgr.driveBrain4Tick();
    assert.equal(countOf(srcCont, "minecraft:blaze_powder"), 0, "A-2: sender powder moved");
    assert.equal(countOf(dstCont, "minecraft:blaze_powder"), 6, "A-2: recipient received exact powder count");
    assert.equal(countOf(srcCont, "minecraft:ender_pearl"), 0, "A-2: sender pearls moved");
    assert.equal(countOf(dstCont, "minecraft:ender_pearl"), 6, "A-2: recipient pearls conserved (2+4=6)");
    assert.equal(deliverEvents.length, 1);

    // Full destination: sender must NOT lose items
    const srcFull = makeContainer(2, [new MockItemStack("minecraft:blaze_powder", 5)]);
    const dstFull = makeContainer(1, [new MockItemStack("minecraft:cobblestone", 64)]);
    mgr.bots.get("b_src").sim = makeSim("b_src", srcFull);
    mgr.bots.get("b_dst").sim = makeSim("b_dst", dstFull);
    mgr.driveBrain4Tick();
    assert.equal(countOf(srcFull, "minecraft:blaze_powder"), 5, "A-2: full recipient must not consume sender items");
  }

  // A-4: Entity classification table (single source of truth)
  {
    assert.equal(classifyEntityKind("minecraft:piglin"), "neutral", "A-4: piglin is neutral, NOT animal");
    assert.equal(isAnimalType("minecraft:piglin"), false, "A-4: piglin must not match animal");
    assert.equal(classifyEntityKind("minecraft:pig"), "animal", "A-4: pig is still animal");
    assert.equal(classifyEntityKind("minecraft:zombie_pigman"), "neutral", "A-4: zombie_pigman is neutral, NOT hostile");
    assert.equal(classifyEntityKind("minecraft:zombified_piglin"), "neutral", "A-4: zombified_piglin is neutral, NOT hostile");
    assert.equal(isHostileType("minecraft:zombie_pigman"), false, "A-4: zombie_pigman is not hostile");
    assert.equal(isHostileType("minecraft:zombified_piglin"), false, "A-4: zombified_piglin is not hostile");
    assert.equal(isNeutralType("minecraft:zombie_pigman"), true);
    assert.equal(isHostileType("minecraft:zombie"), true, "A-4: zombie remains hostile");
    assert.equal(isHostileType("minecraft:blaze"), true, "A-4: blaze remains hostile");
  }

  // A-3 & A-5-1: portal block protection & adjacent_lava_guard (no lavaSeen recording)
  {
    resetTeamBoard();
    const worldBlocks = (x, y, z) => {
      if (x === 0 && y === 64 && z === 2) return "minecraft:netherrack";
      if (x === 0 && y === 64 && z === 3) return "minecraft:lava"; // adjacent to (0,64,2)
      if (x === 1 && y === 64 && z === 0) return "minecraft:portal";
      return "minecraft:air";
    };
    const simGuard = {
      id: "sim_g",
      dimension: {
        id: "minecraft:nether",
        getBlock: ({ x, y, z }) => ({ typeId: worldBlocks(x, y, z) }),
        getEntities: () => [],
      },
      location: { x: 0.5, y: 64, z: 0.5 },
      isValid: () => true,
      getComponent: () => null,
      stopMoving() {},
    };
    const mgr = createBotManager({ mc: {}, gt: {}, system: { currentTick: 20 }, hooks: createEventHookBus() });
    const st = {
      id: "sim_g", index: 0, slotIndex: 0, ownerId: "oG", name: "リゼ", sim: simGuard,
      lizeNav: createLizeNavState(), gate: createTargetGateState(), runner: createDefaultTaskRunner(0),
      goalSpec: { kind: "dragon" }, rawGoal: "beat_minecraft",
      bannedCombatEntities: new Map(), provokedIds: new Map(), equippedArmor: {},
      netherLandmarks: {}, netherPortalFrameByDim: {},
    };
    const resPortal = mgr.executeLosBreak(st, { x: 1, y: 64, z: 0 });
    assert.equal(resPortal, false, "A-3: must refuse to break minecraft:portal");
    assert.equal(isTargetBanned(st.gate, { x: 1, y: 64, z: 0 }, Date.now()), true, "A-3: portal cell must be banned");

    const resLava = mgr.executeLosBreak(st, { x: 0, y: 64, z: 2 });
    assert.equal(resLava, false, "A-5-1: must refuse to break block adjacent to lava");
    assert.equal(isTargetBanned(st.gate, { x: 0, y: 64, z: 2 }, Date.now()), true, "A-5-1: cell must be banned");
    assert.equal(getFact("oG", "lava.seen"), null, "A-5-1: adjacent_lava_guard must NEVER record to lava.seen (no X-ray)");
    assert.equal(getFact("oG", "lava.overworld"), null, "A-5-1: adjacent_lava_guard must NEVER record to lava.overworld");
  }

  // B-2: After arriving within 10m of warpedPos, NetherStageTask patrols ("森内巡回") and does NOT ping-pong back to "歪んだ森へ移動"
  {
    resetTeamBoard();
    setTeamCounts("oW", { "minecraft:blaze_rod": 7, "minecraft:ender_pearl": 0 });
    const warpedPos = { x: 100, y: 64, z: 100 };
    const nt = NetherStageTask();
    const uState = createUserTaskState(3);
    // Arrive within 10m of warpedPos -> marks warpedArrived = true and returns "森内巡回"
    const a1 = nt.resolve({
      botPos: { x: 104, y: 64, z: 100 }, readId: () => "minecraft:air", warpedPos,
      dimId: "minecraft:nether", ownerId: "oW", botIndex: 3, squadSize: 6, nowMs: 2000, userState: uState,
    });
    assert.equal(a1.label, "森内巡回", "B-2: within 10m of warpedPos enters 森内巡回");
    // Move to patrol circle perimeter (16m away from warpedPos) -> must STAY in "森内巡回", never revert to "歪んだ森へ移動"
    const a2 = nt.resolve({
      botPos: { x: 116, y: 64, z: 100 }, readId: () => "minecraft:air", warpedPos,
      dimId: "minecraft:nether", ownerId: "oW", botIndex: 3, squadSize: 6, nowMs: 3000, userState: uState,
    });
    assert.equal(a2.label, "森内巡回", "B-2: at 16m patrol radius must NOT ping-pong back to 歪んだ森へ移動");
  }

  // B-4 & C: split ray fan slice (16 rays x 36 blocks, 4 slices cover 360 deg, detects source lava only)
  {
    const caveLava = (x, y, z) => (x === 15 && (y === -56 || y === -57) && Math.abs(z) <= 1 ? "minecraft:lava" : "minecraft:air");
    let found = null;
    for (let s = 0; s < 4; s++) {
      const r = scanRayFanSlice(caveLava, { x: 0.5, y: -52.38, z: 0.5 }, s, {
        wantNether: false, wantLava: true, isSourceLava: () => true,
      });
      assert.equal(r.raysCast, 16, "B-4: each slice casts 16 rays");
      if (r.lava && r.lava.length) found = r.lava[0];
    }
    assert.ok(found && found.x === 15, "C: 4-slice ray fan finds visible source lava at 15m");
  }
});

test("52. v1.8.2 portal non-suffocating (1-1), bare-hand traverse (1-2-1), fuel fallback (1-3), source-only lava & lock (1-4), flint gravel cycle (1-5), combat HP & food55 (2-5)", () => {
  // 1-1: portal, end_portal, end_gateway must NOT be suffocating
  assert.equal(isSuffocatingBlockId("minecraft:portal"), false, "1-1: portal must not suffocate");
  assert.equal(isSuffocatingBlockId("minecraft:end_portal"), false, "1-1: end_portal must not suffocate");
  assert.equal(isSuffocatingBlockId("minecraft:end_gateway"), false, "1-1: end_gateway must not suffocate");
  assert.equal(isSuffocatingBlockId("minecraft:stone"), true, "1-1: solid stone must still suffocate");

  // 1-2-1: bare-hand traverse blocks vs hard blocks
  assert.equal(isBareHandTraverseBlock("minecraft:netherrack"), true);
  assert.equal(isBareHandTraverseBlock("minecraft:dirt"), true);
  assert.equal(isBareHandTraverseBlock("minecraft:iron_ore"), false);

  {
    const worldBlocks = (x, y, z) => {
      if (x === 0 && y === 64 && z === 1) return "minecraft:netherrack";
      if (x === 1 && y === 64 && z === 0) return "minecraft:iron_ore";
      return "minecraft:air";
    };
    let toolMissingCount = 0;
    const hooks = createEventHookBus();
    hooks.on("tool:missing", () => { toolMissingCount++; });
    const simBare = {
      id: "sim_bare",
      dimension: {
        id: "minecraft:nether",
        getBlock: ({ x, y, z }) => ({ typeId: worldBlocks(x, y, z) }),
        getEntities: () => [],
      },
      location: { x: 0.5, y: 64, z: 0.5 },
      isValid: true,
      getComponent: () => null,
      stopMoving() {},
      lookAtBlock() {},
      breakBlock: () => true,
    };
    const mgr = createBotManager({ mc: {}, gt: {}, system: { currentTick: 10 }, hooks });
    const st = {
      id: "sim_bare", index: 0, slotIndex: 0, ownerId: "oBare", name: "リゼ", sim: simBare,
      lizeNav: createLizeNavState(), gate: createTargetGateState(), runner: createDefaultTaskRunner(0),
      goalSpec: { kind: "dragon" }, rawGoal: "beat_minecraft",
      bannedCombatEntities: new Map(), provokedIds: new Map(), equippedArmor: {},
      netherLandmarks: {}, netherPortalFrameByDim: {},
    };
    const okNether = mgr.executeLosBreak(st, { x: 0, y: 64, z: 1 });
    assert.equal(okNether, true, "1-2-1: bare-hand traverse break of netherrack must succeed");
    assert.equal(toolMissingCount, 0);
    st.activeBreak = null;
    const failOre = mgr.executeLosBreak(st, { x: 1, y: 64, z: 0 });
    assert.equal(failOre, false, "1-2-1: iron_ore without pickaxe must still fail");
    assert.equal(toolMissingCount, 1);
  }

  // 1-3: Fuel fallback when hasNearbyCoalOre === false -> switches to wood fuel ("燃料原木確保")
  {
    const us = createUserTaskState(0);
    const task = CraftCatalogTask({ targetId: "minecraft:iron_ingot", need: 1 });
    const res = resolveTaskTree(task, {
      invCounts: { "minecraft:raw_iron": 3, "minecraft:iron_pickaxe": 1, "minecraft:furnace": 1 },
      pickLevel: 3,
      botPos: { x: 0.5, y: 1, z: 0.5 },
      surfaceY: 64,
      readId: () => "minecraft:air",
      dimId: "minecraft:overworld",
      hasNearbyCoalOre: false,
      userState: us,
    });
    assert.ok(res && /原木|木材/.test(res.label || ""), `1-3: expected wood fuel fallback, got ${res?.label}`);

    // Overworld surface fuel gate before going underground for diamonds
    const dragonTask = BeatMinecraftTask("beat_minecraft");
    const rGate = resolveTaskTree(dragonTask, {
      invCounts: { "minecraft:iron_pickaxe": 1, "minecraft:iron_chestplate": 1, "minecraft:iron_helmet": 1 },
      pickLevel: 3,
      botPos: { x: 0.5, y: 64, z: 0.5 },
      surfaceY: 64,
      readId: () => "minecraft:air",
      dimId: "minecraft:overworld",
      userState: createUserTaskState(0),
    });
    assert.equal(rGate?.label, "原木採取", "1-3: surface fuelUnits < 4 must gather wood before going underground");
  }

  // 1-4: findVisibleLavaPour prefers source lava (liquid_depth === 0) and lavaTarget persists across LOS breaks
  {
    const readLava = (x, y, z) => {
      if ((x === 3 && y === -54 && z === 0) || (x === 6 && y === -54 && z === 0)) return "minecraft:lava";
      return "minecraft:air";
    };
    const hit = findVisibleLavaPour(readLava, { x: 0.5, y: -54, z: 0.5 }, null, 1000, {
      isSourceLava: (x, y, z) => x === 6 && y === -54 && z === 0,
      getLiquidDepth: (x, y, z) => (x === 3 ? 6 : x === 6 ? 0 : null),
    });
    assert.ok(hit && hit.lavaCell.x === 6, "1-4: must prefer source lava (x=6) over flowing lava (x=3)");

    const usL = createUserTaskState(0);
    usL.lavaTarget = {
      lavaCell: { x: 8, y: -54, z: 0 },
      pourCell: { x: 8, y: -53, z: 0 },
      until: 50_000,
    };
    const rLocked = resolveTaskTree(BeatMinecraftTask("beat_minecraft"), {
      invCounts: { "minecraft:diamond_pickaxe": 1, "minecraft:water_bucket": 1, "minecraft:golden_boots": 1 },
      pickLevel: 4,
      botPos: { x: 0.5, y: -54, z: 0.5 },
      surfaceY: 64,
      readId: (x, y, z) => (x === 8 && y === -54 && z === 0 ? "minecraft:lava" : x === 4 && y === -53 && z === 0 ? "minecraft:stone" : "minecraft:air"),
      dimId: "minecraft:overworld",
      isSourceLava: (x, y, z) => x === 8 && y === -54 && z === 0,
      nowMs: 10_000,
      userState: usL,
    });
    assert.equal(rLocked?.label, "溶岩接近", "1-4: locked lavaTarget must hold 溶岩接近 even when LOS is momentarily blocked");
  }

  // 1-5: flint_gravel_cycle when holding gravel (<30 tries) & scanRayFanSlice wantGravel
  {
    const usG = createUserTaskState(0);
    const rFlint = resolveTaskTree(CraftCatalogTask({ targetId: "minecraft:flint_and_steel", need: 1 }), {
      invCounts: { "minecraft:iron_ingot": 1, "minecraft:gravel": 3 },
      pickLevel: 3,
      botPos: { x: 0.5, y: 64, z: 0.5 },
      readId: () => "minecraft:air",
      dimId: "minecraft:overworld",
      userState: usG,
    });
    assert.equal(rFlint?.op, "flint_gravel_cycle", "1-5: holding gravel must emit flint_gravel_cycle");

    const rf = scanRayFanSlice((x, y, z) => (x === 6 && y === 64 && z === 0 ? "minecraft:gravel" : "minecraft:air"), { x: 0.5, y: 65.62, z: 0.5 }, 0, {
      wantFortress: false, wantWarped: false, wantBastion: false, wantGravel: true,
    });
    assert.ok(Array.isArray(rf.gravel) && rf.gravel.some((g) => g.x === 6), "1-5: scanRayFanSlice wantGravel detects visible gravel");
  }

  // 2-5: Enderman skip below 70% HP, FoodChain priority 55 at <45% HP in Nether, no jumpAttack
  {
    resetTeamBoard();
    setTeamCounts("oCombat", { "minecraft:blaze_rod": 7, "minecraft:ender_pearl": 0 });
    const ntC = NetherStageTask();
    const emLow = ntC.resolve({
      botPos: { x: 100.5, y: 64, z: 100.5 }, readId: () => "minecraft:air",
      warpedPos: { x: 100, y: 64, z: 100 }, dimId: "minecraft:nether",
      ownerId: "oCombat", botIndex: 3, squadSize: 6, hpRatio: 0.65,
      endermen: [{ id: "em1", typeId: "minecraft:enderman", x: 102.5, y: 64, z: 100.5, dist: 2 }],
      nowMs: 2000, userState: createUserTaskState(3),
    });
    assert.notEqual(emLow?.op, "attack", "2-5: unprovoked enderman must be skipped when hpRatio < 0.7");

    const emHigh = ntC.resolve({
      botPos: { x: 100.5, y: 64, z: 100.5 }, readId: () => "minecraft:air",
      warpedPos: { x: 100, y: 64, z: 100 }, dimId: "minecraft:nether",
      ownerId: "oCombat", botIndex: 3, squadSize: 6, hpRatio: 0.85,
      endermen: [{ id: "em1", typeId: "minecraft:enderman", x: 102.5, y: 64, z: 100.5, dist: 2 }],
      nowMs: 3000, userState: createUserTaskState(3),
    });
    assert.equal(emHigh?.op, "attack", "2-5: enderman attacked when hpRatio >= 0.7");
    assert.ok(!emHigh.jumpAttack, "2-5: jumpAttack must be removed");

    const blAct = decideCombatAction({
      botPos: { x: 0.5, y: 64, z: 0.5 },
      readId: () => "minecraft:air",
      hpRatio: 0.9,
      nearestHostile: { id: "bl1", typeId: "minecraft:blaze", x: 2.5, y: 64, z: 0.5, dist: 2 },
    });
    assert.equal(blAct?.op, "attack");
    assert.ok(!blAct.jumpAttack, "2-5: blaze attack must not set jumpAttack");

    assert.equal(FoodChain().getPriority({ hpRatio: 0.4, dimId: "minecraft:nether", invCounts: { "minecraft:cooked_beef": 2 } }), 55, "2-5: FoodChain priority 55 when hpRatio < 0.45 even in Nether");
  }
});
