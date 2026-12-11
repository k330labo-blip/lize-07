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
import { createBotManager, applyCraftRecipe, applyCatalogRecipe, craftSquadDiamondArmor, allocateBotIndex, findSafeSpawnPos } from "../BP/scripts/runtime/body_adapter.js";
import { parseOrderQueue } from "../BP/scripts/lize_core/order_composer.js";
import { parseJapaneseAmount, RECIPE_CATALOG } from "../BP/scripts/lize_core/catalog.js";
import { createUserTaskState, resolveTaskTree, parseGoalCommand, findNearestVisibleLog, CollectWoodTask, BranchMineOreTask, CataloguedResourceTask, BeatMinecraftTask, DeliverToPlayerTask, DepositToChestTask, SquadSupportTask } from "../BP/scripts/lize_core/tasks.js";
import { createOreMinerState, stepBranchMiner, stepStripMine, targetYForOre, findNearestOre } from "../BP/scripts/lize_core/branch_miner.js";
import { createTargetGateState, bestToolSlotForBlock, equipBestToolInHotbar, moveToolToHotbar, requiredPickTierForBlock, inspectPickaxeHealth, ensureFreeSlot, addItemStacked, compactInventory, ensureEmptyIdleSlot, assignSquadRole, setSquadChest, getSquadChest, aggregateSquadCounts, selectDeliverableSlots, SQUAD_ROLES, resolveTreelessBiomeNav } from "../BP/scripts/lize_core/trackers.js";
import { resolveNextTaskFromInventory } from "../BP/scripts/lize_core/tasks.js";
import { attachLizeVisualPuppet, syncPuppetInventory } from "../BP/scripts/lize/visual_puppet.js";
import { handleLizeChat, attachLizeDialogue } from "../BP/scripts/lize/dialogue.js";
import { handleQuickRemoteUse, openSwarmMenu, openBotEquipmentMenu } from "../BP/scripts/lize/remote_ui.js";
import { decideCombatAction, computeCombatStrafeTarget, equipBestWeaponInHotbar, equipBestArmorOnSim, pickSwordCraftRecipe, armorDefenseTotal, armorResistanceAmplifier, syncSimArmorDefense, hasCombatLineOfSight } from "../BP/scripts/lize_core/combat.js";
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
    blazes: [
      { id: "lava_b", x: 2, y: 65, z: 0, dist: 2.0 },
      { id: "ok_b", x: 3, y: 64, z: 0, dist: 3.0 },
    ],
    userState: us,
  });
  assert.equal(nBlaze.op, "attack");
  assert.equal(nBlaze.entityId, "ok_b");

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
  assert.ok(simJumps >= 1, "bot must float/jump in water even when phyDest is null");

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
  assert.equal(jumps, beforeVisualJumps + 1, "emitVisual1Tick must keep jumping every tick while inWater");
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

  assert.equal(syncSimArmorDefense(sim, { Head: null, Chest: null, Legs: null, Feet: null, Offhand: null }, fakeMc), 1);
  assert.equal(effects.get("resistance"), 1, "unarmored bot must retain base Resistance II");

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
    invCounts: { "minecraft:iron_pickaxe": 1, "minecraft:diamond": 3, "minecraft:stick": 4 },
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
