// runtime/body_adapter.js — Physical SimulatedPlayer adapter (100% physical movement, strict LOS mining, ZERO traversal teleport)

import { CONFIG, STRICT_LOS_MINING } from "../config.js";
import { PASSABLE_RE, WATER_RE, LAVA_RE, resolveGroundSurfaceY, isSuffocatingBlockId, isActivePortalFrame } from "../lize_nav/blocks.js";
import { GoalBlock, GoalNear } from "../lize_nav/goals.js";
import { resolveLineOfSightBreakCell, scanLandmarkRays, scanRayFanSlice } from "../lize_nav/los.js";
import { createLizeNavState, resetLizeNav, advanceSearch } from "../lize_nav/pathfinder.js";
import { tickLizeNav, advanceMoveChain } from "../lize_nav/executor.js";
import {
  createTargetGateState, banTargetCell, isTargetBanned, pickScaffoldBlockId,
  bestToolSlotForBlock, equipBestToolInHotbar, moveToolToHotbar, requiredPickTierForBlock, inspectPickaxeHealth,
  ensureEmptyIdleSlot, ensureFreeSlot, addItemStacked, compactInventory, pickaxeTier, countLogs, countPlanks,
  updateEntityLayer, reportSquadBotPos, setMentalCell, markMentalBlocked, MM_AIR,
  assignSquadRole, formatRoleLabel, getSquadChest, setSquadChest, recordSquadChestContents,
  getSquadChestContents, aggregateSquadCounts, selectDeliverableSlots, selectChestDepositSlots,
  resolveTreelessBiomeNav, isBareHandTraverseBlock,
} from "../lize_core/trackers.js";
import { createDefaultTaskRunner, stepTaskRunner } from "../lize_core/task_runner.js";
import {
  isHostileType, pickSwordCraftRecipe, foodHealAmount, rayClear, hasCombatLineOfSight,
  computeCombatStrafeTarget, equipBestWeaponInHotbar, equipBestArmorOnSim, syncSimArmorDefense,
} from "../lize_core/combat.js";
import {
  setTeamBoardListener, postFact, getFact, dropFact,
  claimJob, holderOf, releaseJob, releaseAllJobsForBot, setTeamCounts, recordTeamLavaSeen,
} from "../lize_core/team_board.js";
import { parseGoalCommand, findVisibleLavaPour } from "../lize_core/tasks.js";
import { portalFrameCells, portalInnerCells, isStandable } from "../lize_core/catalog.js";

const BREAK_TIMEOUT_TICKS = 160;
const BAREHAND_BREAK_TIMEOUT_TICKS = 340;
const UNDERWATER_BAREHAND_BREAK_TIMEOUT_TICKS = 4200;
const SLOW_BREAK_RE = /(obsidian|ancient_debris)/;
export function breakTimeoutTicks(typeId, { allowBareHand = false, ignoreFluidGuard = false } = {}) {
  if (ignoreFluidGuard) return UNDERWATER_BAREHAND_BREAK_TIMEOUT_TICKS;
  if (allowBareHand) return BAREHAND_BREAK_TIMEOUT_TICKS;
  if (typeId && SLOW_BREAK_RE.test(typeId)) return 300;
  return BREAK_TIMEOUT_TICKS;
}
const BOT_TICKAREA_RADIUS_CHUNKS = 2;
const BOT_TICKAREA_MOVE_THRESHOLD = 20;
const UNBREAKABLE_RE = /(bedrock|barrier|command_block|end_portal_frame|end_portal|structure_block|jigsaw|reinforced_deepslate)/;
const EFFECTS = [
  ["saturation", 0],
];

function isWaterAt(dim, readId, x, y, z) {
  const id = readId(x, y, z);
  if (id && WATER_RE.test(id)) return true;
  try { return dim.getBlock?.({ x, y, z })?.isWaterlogged === true; } catch {}
  return false;
}

function consumeOneItem(cont, typeId, mc) {
  if (!cont || !typeId) return false;
  try {
    const ItemStack = mc?.ItemStack;
    for (let i = 0; i < cont.size; i++) {
      const it = cont.getItem(i);
      if (!it || it.typeId !== typeId) continue;
      if (it.amount > 1 && ItemStack) cont.setItem(i, new ItemStack(typeId, it.amount - 1));
      else cont.setItem(i, undefined);
      return true;
    }
  } catch {}
  return false;
}

function validSim(sim) {
  try {
    if (!sim) return false;
    return typeof sim.isValid === "function" ? sim.isValid() : sim.isValid !== false;
  } catch { return false; }
}

function isDeadSim(sim) {
  if (!validSim(sim)) return false;
  try {
    const hp = sim.getComponent?.("minecraft:health");
    return !!(hp && typeof hp.currentValue === "number" && hp.currentValue <= 0);
  } catch { return false; }
}

export function countBotInventory(sim, mc, equippedArmor = null) {
  const counts = {};
  if (!sim) return counts;
  try {
    const cont = sim.getComponent?.("minecraft:inventory")?.container;
    if (cont) {
      for (let i = 0; i < cont.size; i++) {
        const it = cont.getItem(i);
        if (it?.typeId) counts[it.typeId] = (counts[it.typeId] || 0) + (it.amount || 1);
      }
    }
    const store = equippedArmor || sim.__lizeEquippedArmor || null;
    if (store) {
      for (const sl of ["Head", "Chest", "Legs", "Feet", "Offhand"]) {
        const it = store[sl];
        if (it?.typeId) counts[it.typeId] = (counts[it.typeId] || 0) + (it.amount || 1);
      }
    }
    const eq = sim.getComponent?.("minecraft:equippable");
    const slots = mc?.EquipmentSlot ? [mc.EquipmentSlot.Mainhand, mc.EquipmentSlot.Head, mc.EquipmentSlot.Chest, mc.EquipmentSlot.Legs, mc.EquipmentSlot.Feet] : [];
    for (const sl of slots) {
      const it = eq?.getEquipment?.(sl);
      if (it?.typeId && (counts[it.typeId] || 0) === 0) counts[it.typeId] = it.amount || 1;
    }
  } catch {}
  return counts;
}

export function allocateBotIndex(bots) {
  const used = new Set();
  if (bots && typeof bots.values === "function") {
    for (const st of bots.values()) {
      if (Number.isInteger(st?.index) && st.index >= 0) used.add(st.index);
    }
  }
  let idx = 0;
  while (used.has(idx)) idx++;
  return idx;
}

export function findSafeSpawnPos(readId, origin, preferredAngle = 0, topBlockFn = null) {
  if (!origin) return null;
  const ox = Math.floor(origin.x);
  const oy = Math.floor(origin.y);
  const oz = Math.floor(origin.z);
  const isDryAir = (id) => !id || (PASSABLE_RE.test(id) && !WATER_RE.test(id) && !/lava/.test(id));
  const isDrySolid = (id) => !!id && !PASSABLE_RE.test(id) && !WATER_RE.test(id) && !/lava/.test(id);
  const checkDrySpot = (x, y, z) => isDrySolid(readId(x, y - 1, z)) && isDryAir(readId(x, y, z)) && isDryAir(readId(x, y + 1, z));
  const tryColumn = (x, z) => {
    for (const dy of [0, 1, -1, 2, -2, 3, -3, 4]) {
      if (checkDrySpot(x, oy + dy, z)) return { x: x + 0.5, y: oy + dy, z: z + 0.5 };
    }
    const sy = resolveGroundSurfaceY(readId, topBlockFn, x, z, oy);
    for (const syOff of [1, 2, 0]) {
      if (checkDrySpot(x, sy + syOff, z)) return { x: x + 0.5, y: sy + syOff, z: z + 0.5 };
    }
    for (let up = 5; up <= 20; up++) {
      if (checkDrySpot(x, oy + up, z)) return { x: x + 0.5, y: oy + up, z: z + 0.5 };
    }
    return null;
  };

  if (typeof readId === "function") {
    const px = Math.floor(origin.x + Math.cos(preferredAngle) * 2);
    const pz = Math.floor(origin.z + Math.sin(preferredAngle) * 2);
    const pref = tryColumn(px, pz);
    if (pref) return pref;
    for (let r = 0; r <= 6; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (r > 0 && Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const hit = tryColumn(ox + dx, oz + dz);
          if (hit) return hit;
        }
      }
    }
    // Surrounded by water: spawn cleanly at the water surface air layer instead of lake bottom
    for (let up = 0; up <= 32; up++) {
      const y = oy + up;
      if (WATER_RE.test(readId(ox, y - 1, oz) || "") && isDryAir(readId(ox, y, oz)) && isDryAir(readId(ox, y + 1, oz))) {
        return { x: ox + 0.5, y, z: oz + 0.5 };
      }
    }
  }
  return null;
}

function canFitOutput(cont, typeId, amount = 1, stackable = true, mc = null) {
  if (!cont) return false;
  if (stackable) {
    for (let i = 0; i < cont.size; i++) {
      const it = cont.getItem(i);
      if (it?.typeId === typeId && (it.amount || 1) + amount <= 64) return true;
    }
  }
  return ensureFreeSlot(cont, mc);
}

export function applyCraftRecipe(sim, recipe, mc) {
  try {
    const cont = sim?.getComponent?.("minecraft:inventory")?.container;
    const ItemStack = mc?.ItemStack;
    if (!cont || !ItemStack) return false;

    const countMatch = (re) => {
      let total = 0;
      for (let i = 0; i < cont.size; i++) {
        const it = cont.getItem(i);
        if (it && re.test(it.typeId)) total += (it.amount || 1);
      }
      return total;
    };

    const consumeMatch = (re, need) => {
      if (countMatch(re) < need) return false;
      let left = need;
      for (let i = 0; i < cont.size && left > 0; i++) {
        const it = cont.getItem(i);
        if (!it || !re.test(it.typeId)) continue;
        const take = Math.min(it.amount, left);
        if (it.amount > take) cont.setItem(i, new ItemStack(it.typeId, it.amount - take));
        else cont.setItem(i, undefined);
        left -= take;
      }
      return left === 0;
    };

    if (recipe === "planks" && countMatch(/(_log$|_stem$)/) >= 1 && canFitOutput(cont, "minecraft:oak_planks", 4, true, mc)) {
      consumeMatch(/(_log$|_stem$)/, 1); addItemStacked(cont, new ItemStack("minecraft:oak_planks", 4), mc); return true;
    }
    if (recipe === "chest" && countMatch(/_planks$/) >= 8 && canFitOutput(cont, "minecraft:chest", 1, true, mc)) {
      consumeMatch(/_planks$/, 8); addItemStacked(cont, new ItemStack("minecraft:chest", 1), mc); return true;
    }
    if (recipe === "sticks" && countMatch(/_planks$/) >= 2 && canFitOutput(cont, "minecraft:stick", 4, true, mc)) {
      consumeMatch(/_planks$/, 2); addItemStacked(cont, new ItemStack("minecraft:stick", 4), mc); return true;
    }
    if (recipe === "wooden_pickaxe" && countMatch(/_planks$/) >= 3 && countMatch(/^minecraft:stick$/) >= 2 && canFitOutput(cont, "minecraft:wooden_pickaxe", 1, false, mc)) {
      consumeMatch(/_planks$/, 3); consumeMatch(/^minecraft:stick$/, 2);
      addItemStacked(cont, new ItemStack("minecraft:wooden_pickaxe", 1), mc); moveToolToHotbar(cont, "minecraft:wooden_pickaxe"); return true;
    }
    if (recipe === "stone_pickaxe" && countMatch(/^minecraft:(cobblestone|cobbled_deepslate)$/) >= 3 && countMatch(/^minecraft:stick$/) >= 2 && canFitOutput(cont, "minecraft:stone_pickaxe", 1, false, mc)) {
      consumeMatch(/^minecraft:(cobblestone|cobbled_deepslate)$/, 3); consumeMatch(/^minecraft:stick$/, 2);
      addItemStacked(cont, new ItemStack("minecraft:stone_pickaxe", 1), mc); moveToolToHotbar(cont, "minecraft:stone_pickaxe"); return true;
    }
    if (recipe === "iron_pickaxe" && countMatch(/^minecraft:iron_ingot$/) >= 3 && countMatch(/^minecraft:stick$/) >= 2 && canFitOutput(cont, "minecraft:iron_pickaxe", 1, false, mc)) {
      consumeMatch(/^minecraft:iron_ingot$/, 3); consumeMatch(/^minecraft:stick$/, 2);
      addItemStacked(cont, new ItemStack("minecraft:iron_pickaxe", 1), mc); moveToolToHotbar(cont, "minecraft:iron_pickaxe"); return true;
    }
    if (recipe === "diamond_pickaxe" && countMatch(/^minecraft:diamond$/) >= 3 && countMatch(/^minecraft:stick$/) >= 2 && canFitOutput(cont, "minecraft:diamond_pickaxe", 1, false, mc)) {
      consumeMatch(/^minecraft:diamond$/, 3); consumeMatch(/^minecraft:stick$/, 2);
      addItemStacked(cont, new ItemStack("minecraft:diamond_pickaxe", 1), mc); moveToolToHotbar(cont, "minecraft:diamond_pickaxe"); return true;
    }
    if (recipe === "wooden_sword" && countMatch(/_planks$/) >= 2 && countMatch(/^minecraft:stick$/) >= 1 && canFitOutput(cont, "minecraft:wooden_sword", 1, false, mc)) {
      consumeMatch(/_planks$/, 2); consumeMatch(/^minecraft:stick$/, 1);
      addItemStacked(cont, new ItemStack("minecraft:wooden_sword", 1), mc); moveToolToHotbar(cont, "minecraft:wooden_sword"); return true;
    }
    if (recipe === "stone_sword" && countMatch(/^minecraft:(cobblestone|cobbled_deepslate)$/) >= 2 && countMatch(/^minecraft:stick$/) >= 1 && canFitOutput(cont, "minecraft:stone_sword", 1, false, mc)) {
      consumeMatch(/^minecraft:(cobblestone|cobbled_deepslate)$/, 2); consumeMatch(/^minecraft:stick$/, 1);
      addItemStacked(cont, new ItemStack("minecraft:stone_sword", 1), mc); moveToolToHotbar(cont, "minecraft:stone_sword"); return true;
    }
    if (recipe === "iron_sword" && countMatch(/^minecraft:iron_ingot$/) >= 2 && countMatch(/^minecraft:stick$/) >= 1 && canFitOutput(cont, "minecraft:iron_sword", 1, false, mc)) {
      consumeMatch(/^minecraft:iron_ingot$/, 2); consumeMatch(/^minecraft:stick$/, 1);
      addItemStacked(cont, new ItemStack("minecraft:iron_sword", 1), mc); moveToolToHotbar(cont, "minecraft:iron_sword"); return true;
    }
    if (recipe === "diamond_sword" && countMatch(/^minecraft:diamond$/) >= 2 && countMatch(/^minecraft:stick$/) >= 1 && canFitOutput(cont, "minecraft:diamond_sword", 1, false, mc)) {
      consumeMatch(/^minecraft:diamond$/, 2); consumeMatch(/^minecraft:stick$/, 1);
      addItemStacked(cont, new ItemStack("minecraft:diamond_sword", 1), mc); moveToolToHotbar(cont, "minecraft:diamond_sword"); return true;
    }
    if (recipe === "flint_and_steel" && countMatch(/^minecraft:iron_ingot$/) >= 1 && countMatch(/^minecraft:flint$/) >= 1 && canFitOutput(cont, "minecraft:flint_and_steel", 1, false, mc)) {
      consumeMatch(/^minecraft:iron_ingot$/, 1); consumeMatch(/^minecraft:flint$/, 1);
      addItemStacked(cont, new ItemStack("minecraft:flint_and_steel", 1), mc); return true;
    }
    if (recipe === "golden_boots" && countMatch(/^minecraft:gold_ingot$/) >= 4 && canFitOutput(cont, "minecraft:golden_boots", 1, false, mc)) {
      consumeMatch(/^minecraft:gold_ingot$/, 4); addItemStacked(cont, new ItemStack("minecraft:golden_boots", 1), mc); return true;
    }
    if (recipe === "blaze_powder" && countMatch(/^minecraft:blaze_rod$/) >= 1 && canFitOutput(cont, "minecraft:blaze_powder", 2, true, mc)) {
      consumeMatch(/^minecraft:blaze_rod$/, 1); addItemStacked(cont, new ItemStack("minecraft:blaze_powder", 2), mc); return true;
    }
    if (recipe === "ender_eye" && countMatch(/^minecraft:blaze_powder$/) >= 1 && countMatch(/^minecraft:ender_pearl$/) >= 1 && canFitOutput(cont, "minecraft:ender_eye", 1, true, mc)) {
      consumeMatch(/^minecraft:blaze_powder$/, 1); consumeMatch(/^minecraft:ender_pearl$/, 1);
      addItemStacked(cont, new ItemStack("minecraft:ender_eye", 1), mc); return true;
    }
    if (recipe === "smelt_iron" && countMatch(/^minecraft:raw_iron$/) >= 1) {
      const reservePlanks = countMatch(/^minecraft:stick$/) >= 2 ? 0 : 2;
      const hasCoal = countMatch(/^minecraft:(coal|charcoal)$/) >= 1;
      const hasPlanks = !hasCoal && countMatch(/_planks$/) >= 2 + reservePlanks;
      if ((hasCoal || hasPlanks) && canFitOutput(cont, "minecraft:iron_ingot", 1, true, mc)) {
        consumeMatch(/^minecraft:raw_iron$/, 1);
        if (hasCoal) consumeMatch(/^minecraft:(coal|charcoal)$/, 1);
        else consumeMatch(/_planks$/, 2);
        addItemStacked(cont, new ItemStack("minecraft:iron_ingot", 1), mc);
        return true;
      }
    }
    if (recipe === "diamond_armor_set" && countMatch(/^minecraft:diamond$/) >= 24 && ensureFreeSlot(cont, mc)) {
      consumeMatch(/^minecraft:diamond$/, 24);
      for (const piece of ["minecraft:diamond_helmet", "minecraft:diamond_chestplate", "minecraft:diamond_leggings", "minecraft:diamond_boots"]) {
        ensureFreeSlot(cont, mc);
        addItemStacked(cont, new ItemStack(piece, 1), mc);
      }
      return true;
    }
  } catch {}
  return false;
}

export function applyCatalogRecipe(sim, targetId, recipe, mc) {
  try {
    const cont = sim?.getComponent?.("minecraft:inventory")?.container;
    const ItemStack = mc?.ItemStack;
    if (!cont || !ItemStack || !targetId || !recipe?.inputs) return false;

    const matchKey = (inId, tid) => {
      if (inId === "minecraft:oak_log") return /(_log$|_stem$)/.test(tid);
      if (inId === "minecraft:oak_planks") return /_planks$/.test(tid);
      if (inId === "minecraft:cobblestone") return tid === "minecraft:cobblestone" || tid === "minecraft:cobbled_deepslate";
      if (inId === "minecraft:coal") return tid === "minecraft:coal" || tid === "minecraft:charcoal";
      if (inId === "minecraft:wool") return /_wool$|^minecraft:wool$/.test(tid);
      return tid === inId;
    };
    const countKey = (inId) => {
      let tot = 0;
      for (let i = 0; i < cont.size; i++) {
        const it = cont.getItem(i);
        if (it?.typeId && matchKey(inId, it.typeId)) tot += (it.amount || 1);
      }
      return tot;
    };
    const consumeKey = (inId, need) => {
      let left = need;
      for (let i = 0; i < cont.size && left > 0; i++) {
        const it = cont.getItem(i);
        if (!it?.typeId || !matchKey(inId, it.typeId)) continue;
        const take = Math.min(it.amount || 1, left);
        if ((it.amount || 1) > take) cont.setItem(i, new ItemStack(it.typeId, (it.amount || 1) - take));
        else cont.setItem(i, undefined);
        left -= take;
      }
      return left === 0;
    };

    for (const [inId, req] of Object.entries(recipe.inputs)) {
      if (countKey(inId) < req) return false;
    }
    let fuelKind = null;
    if (recipe.kind === "smelt") {
      const reservePlanks = countKey("minecraft:stick") >= 2 ? 0 : 2;
      if (countKey("minecraft:coal") >= 1) fuelKind = "coal";
      else if (countKey("minecraft:oak_planks") >= 2 + reservePlanks) fuelKind = "planks";
      else return false;
    }
    const outAmt = recipe.out || 1;
    const stackable = !/(_pickaxe|_axe|_shovel|_hoe|_sword|_helmet|_chestplate|_leggings|_boots|shield|bucket|shears|bow|flint_and_steel|bed|boat)$/.test(targetId);
    if (!canFitOutput(cont, targetId, outAmt, stackable, mc)) return false;

    for (const [inId, req] of Object.entries(recipe.inputs)) consumeKey(inId, req);
    if (fuelKind === "coal") consumeKey("minecraft:coal", 1);
    else if (fuelKind === "planks") consumeKey("minecraft:oak_planks", 2);
    addItemStacked(cont, new ItemStack(targetId, outAmt), mc);
    return true;
  } catch {
    return false;
  }
}

export function craftSquadDiamondArmor(sim, squad, mc) {
  if (applyCraftRecipe(sim, "diamond_armor_set", mc)) return true;
  try {
    const ItemStack = mc?.ItemStack;
    const targetCont = sim?.getComponent?.("minecraft:inventory")?.container;
    if (!ItemStack || !targetCont) return false;
    const dimId = sim.dimension?.id || "minecraft:overworld";
    const containers = [];
    let total = 0;
    for (const member of (squad || [])) {
      const mSim = member?.sim || member;
      if (!mSim || (mSim.dimension?.id || dimId) !== dimId) continue;
      const c = mSim.getComponent?.("minecraft:inventory")?.container;
      if (!c) continue;
      containers.push(c);
      for (let i = 0; i < c.size; i++) {
        const it = c.getItem(i);
        if (it?.typeId === "minecraft:diamond") total += (it.amount || 1);
      }
    }
    if (total < 24) return false;
    let left = 24;
    for (const c of containers) {
      for (let i = 0; i < c.size && left > 0; i++) {
        const it = c.getItem(i);
        if (it?.typeId !== "minecraft:diamond") continue;
        const take = Math.min(it.amount || 1, left);
        if ((it.amount || 1) > take) c.setItem(i, new ItemStack("minecraft:diamond", (it.amount || 1) - take));
        else c.setItem(i, undefined);
        left -= take;
      }
    }
    for (const piece of ["minecraft:diamond_helmet", "minecraft:diamond_chestplate", "minecraft:diamond_leggings", "minecraft:diamond_boots"]) {
      ensureFreeSlot(targetCont, mc);
      addItemStacked(targetCont, new ItemStack(piece, 1), mc);
    }
    return true;
  } catch {
    return false;
  }
}

export function createBotManager({ mc, gt, system, hooks }) {
  const bots = new Map();
  if (hooks?.emit) setTeamBoardListener((ev, payload) => hooks.emit(ev, payload)); // id -> state
  const seenErrs = new Set();
  function warnOnceErr(where, err) {
    const msg = String(err?.message || err || "unknown").slice(0, 80);
    const key = `${where}:${msg}`;
    if (seenErrs.has(key)) return;
    seenErrs.add(key);
    console.warn("[LIZE_ERR]", where, msg);
  }
  const pendingGoalsByOwner = new Map(); // ownerId -> goalText

  function makeReadId(dim) {
    return (x, y, z) => { try { return dim.getBlock({ x, y, z })?.typeId || null; } catch { return null; } };
  }

  function spawnBot(owner, requestedGoal = null) {
    if (!gt || typeof gt.spawnSimulatedPlayer !== "function") return null;
    const idx = allocateBotIndex(bots);
    const angle = (idx % 6) * (Math.PI / 3);
    const readId = owner?.dimension ? makeReadId(owner.dimension) : null;
    const topBlockFn = owner?.dimension?.getTopmostBlock ? (x, z) => owner.dimension.getTopmostBlock({ x, z }) : null;
    const effGoal = requestedGoal || (owner?.id ? pendingGoalsByOwner.get(owner.id) : null) || null;
    const safeLoc = owner?.location ? findSafeSpawnPos(readId, owner.location, angle, topBlockFn) : null;
    if (!safeLoc) {
      const retries = owner?._lizeSpawnRetry || 0;
      if (owner && retries < 10 && system?.runTimeout) {
        owner._lizeSpawnRetry = retries + 1;
        if (owner.id && !pendingGoalsByOwner.has(owner.id)) pendingGoalsByOwner.set(owner.id, effGoal);
        system.runTimeout(() => {
          try { if (typeof owner?.isValid === "function" ? owner.isValid() !== false : owner?.isValid !== false) spawnBot(owner, pendingGoalsByOwner.get(owner.id) || null); } catch {}
        }, 5);
      }
      return null;
    }
    if (owner) { owner._lizeSpawnRetry = 0; if (owner.id) pendingGoalsByOwner.delete(owner.id); }
    requestedGoal = effGoal;
    const pos = { ...safeLoc, dimension: owner.dimension };
    const botName = CONFIG.LIZE_ENABLED ? (idx === 0 ? "リゼ" : `リゼ-${idx + 1}`) : `LIZE-${idx + 1}`;
    const sim = gt.spawnSimulatedPlayer(pos, botName, mc.GameMode.Survival);
    try {
      if (owner.dimension?.id === "minecraft:overworld" && typeof sim.setSpawnPoint === "function") {
        sim.setSpawnPoint({ dimension: owner.dimension, x: Math.floor(safeLoc.x), y: Math.floor(safeLoc.y), z: Math.floor(safeLoc.z) });
      }
    } catch {}
    for (const [ef, amp] of EFFECTS) {
      try { sim.addEffect?.(ef, 20 * 60 * 10, { amplifier: amp, showParticles: false }); } catch {}
    }
    try { ensureEmptyIdleSlot(sim, sim.getComponent?.("minecraft:inventory")?.container); } catch {}
    const state = {
      id: sim.id,
      index: idx,
      slotIndex: idx,
      ownerId: owner.id,
      name: botName,
      sim,
      runner: createDefaultTaskRunner(idx),
      lizeNav: createLizeNavState(),
      gate: createTargetGateState(),
      goalSpec: requestedGoal ? parseGoalCommand(requestedGoal) : null,
      goalQueue: [],
      rawGoal: requestedGoal || "",
      phyDest: null,
      phyJump: false,
      phyMv: "",
      phyAt: 0,
      inWater: false,
      inWaterSince: 0,
      headSubmerged: false,
      replanBackoffUntil: 0,
      bannedCombatEntities: new Map(),
      provokedIds: new Map(),
      netherLandmarks: {},
      lastPortalPosByDim: {},
      deadAtTick: null,
      respawnCount: 0,
      combatTrack: null,
      lastHpRatio: 1,
      benchLastLogTick: 0,
      benchLastProgressTick: 0,
      benchLastScore: 0,
      benchDeaths: 0,
      lastGoal: null,
      lastGoalOpts: null,
      activeBreak: null,
      breakSuspect: 0,
      breakSuspectResetAt: 0,
      subSince: 0,
      label: "待機中",
      activeChain: "",
      role: "all",
      biomeNavCache: {},
      lastObs: null,
      equippedArmor: { Head: null, Chest: null, Legs: null, Feet: null, Offhand: null },
      displayToolId: null,
      lastAttackAt: 0,
      tickArea: null,
    };
    sim.__lizeEquippedArmor = state.equippedArmor;
    bots.set(sim.id, state);
    syncBotTickingArea(state);
    hooks?.emit("bot:spawned", { id: sim.id, name: state.name, index: idx, ownerId: owner.id, sim, dim: sim.dimension, label: state.label, equippedArmor: state.equippedArmor, displayToolId: state.displayToolId });
    return state;
  }

  function setBotLabel(st, label) {
    if (!st || !label) return;
    st.label = label;
    try { st.sim.nameTag = `${st.name} [${label}]`; } catch {}
  }

  function collectNearbyDrops(sim, dim, center, radius = 5.0) {
    try {
      const cont = sim?.getComponent?.("minecraft:inventory")?.container;
      if (!cont || !dim || !center) return 0;
      let picked = 0;
      for (const e of dim.getEntities({ location: center, maxDistance: radius, type: "minecraft:item" })) {
        const it = e?.getComponent?.("minecraft:item")?.itemStack;
        if (!it) continue;
        let rem = addItemStacked(cont, it, mc);
        if (rem && ensureFreeSlot(cont, mc)) rem = addItemStacked(cont, rem, mc);
        if (!rem) {
          try { e.remove(); } catch {}
          picked++;
        }
      }
      return picked;
    } catch {
      return 0;
    }
  }

  function clearBotTickingArea(st) {
    const ta = st?.tickArea;
    if (!ta) return;
    try {
      const dim = mc?.world?.getDimension?.(ta.dimId) || st.sim?.dimension;
      dim?.runCommand?.(`tickingarea remove ${ta.name}`);
    } catch {}
    st.tickArea = null;
  }

  function syncBotTickingArea(st) {
    const sim = st?.sim;
    const dim = sim?.dimension;
    const sp = sim?.location;
    if (!dim?.runCommand || !sp) return;
    const dimId = dim.id || "minecraft:overworld";
    const fx = Math.floor(sp.x), fy = Math.floor(sp.y), fz = Math.floor(sp.z);
    const ta = st.tickArea;
    if (ta && ta.dimId === dimId && Math.hypot(fx - ta.x, fz - ta.z) < BOT_TICKAREA_MOVE_THRESHOLD) return;
    const name = `lize_bot_${st.index}`;
    if (ta) {
      try {
        const oldDim = mc?.world?.getDimension?.(ta.dimId) || dim;
        oldDim?.runCommand?.(`tickingarea remove ${ta.name}`);
      } catch {}
    }
    try {
      dim.runCommand(`tickingarea add circle ${fx} ${fy} ${fz} ${BOT_TICKAREA_RADIUS_CHUNKS} ${name}`);
      st.tickArea = { name, dimId, x: fx, z: fz };
    } catch {}
  }

  function cleanupDeadBot(id, reason = "despawn", deathInfo = null) {
    const st = bots.get(id);
    if (!st) return false;
    clearBotTickingArea(st);
    if (reason === "death" && st.equippedArmor && mc?.ItemStack) {
      try {
        const dim = st.sim?.dimension;
        const loc = st.sim?.location;
        if (dim && loc && typeof dim.spawnItem === "function") {
          for (const sl of ["Head", "Chest", "Legs", "Feet", "Offhand"]) {
            const it = st.equippedArmor[sl];
            if (it?.typeId) {
              const stack = typeof it.clone === "function" ? it.clone() : new mc.ItemStack(it.typeId, it.amount || 1);
              dim.spawnItem(stack, loc);
              st.equippedArmor[sl] = null;
            }
          }
        }
      } catch {}
    }
    if (reason === "death" && st.deadAtTick != null) return false;
    const gameNow = (typeof system?.currentTick === "number") ? system.currentTick * 50 : Date.now();
    releaseAllJobsForBot(st.ownerId, id, reason, gameNow);
    const cause = deathInfo?.cause || st.lastHurt?.cause || null;
    const attacker = deathInfo?.attacker || st.lastHurt?.attacker || null;
    let dPos = null, dDim = null;
    try {
      const l = st.sim?.location;
      if (l) dPos = { x: Math.floor(l.x), y: Math.floor(l.y), z: Math.floor(l.z) };
      dDim = st.sim?.dimension?.id || null;
    } catch {}
    if (reason === "death") {
      st.benchDeaths = (st.benchDeaths || 0) + 1;
      if (dPos && dDim) {
        st.deathRecord = { pos: dPos, dim: dDim, cause, atGameMs: gameNow };
      }
      try {
        console.warn(`[LIZE_BENCH] ${JSON.stringify({ ev: "death", tick: system?.currentTick ?? 0, bot: st.name, goal: st.rawGoal || "", deaths: st.benchDeaths, cause, attacker, pos: dPos ? [dPos.x, dPos.y, dPos.z] : null, dim: dDim })}`);
      } catch {}
      hooks?.emit("bot:died", { id, name: st.name, ownerId: st.ownerId, cause, attacker, pos: dPos, dim: dDim });
      if (CONFIG.RESPAWN_ON_DEATH && typeof st.sim?.respawn === "function") {
        st.deadAtTick = system?.currentTick ?? 0;
        st.phyDest = null;
        st.activeBreak = null;
        try { st.sim.stopMoving?.(); st.sim.stopBreakingBlock?.(); } catch {}
        return true;
      }
    }
    bots.delete(id);
    try { gt?.removeSimulatedPlayer?.(st.sim); } catch {}
    hooks?.emit("bot:despawned", { id, name: st.name, ownerId: st.ownerId, reason, cause, attacker });
    return true;
  }

  function respawnDeadBot(st, curTick) {
    try {
      st.sim.respawn();
    } catch (err) {
      warnOnceErr("respawnDeadBot", err);
      return false;
    }
    st.deadAtTick = null;
    st.respawnCount = (st.respawnCount || 0) + 1;
    const slot = Number.isInteger(st.slotIndex) ? st.slotIndex : (st.index || 0);
    st.runner = createDefaultTaskRunner(slot);
    st.lizeNav = createLizeNavState();
    st.gate = createTargetGateState();
    st.equippedArmor = { Head: null, Chest: null, Legs: null, Feet: null, Offhand: null };
    st.activeBreak = null;
    st.phyDest = null;
    st.phyJump = false;
    st.phyMv = "";
    st.combatTrack = null;
    st.portalWatch = null;
    st.bannedCombatEntities = new Map();
    st.provokedIds = new Map();
    st.lastHpRatio = 1;
    for (const [ef, amp] of EFFECTS) {
      try { st.sim.addEffect?.(ef, 20 * 60 * 10, { amplifier: amp, showParticles: false }); } catch {}
    }
    try { syncSimArmorDefense(st.sim, st.equippedArmor); } catch {}
    const pos = st.sim?.location || { x: 0, y: 0, z: 0 };
    const dimId = st.sim?.dimension?.id || "minecraft:overworld";
    try {
      console.warn(`[LIZE_BENCH] ${JSON.stringify({ ev: "respawn", tick: curTick, bot: st.name, n: st.respawnCount, pos: [Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)], dim: dimId })}`);
    } catch {}
    hooks?.emit("bot:respawn", { id: st.id, name: st.name, ownerId: st.ownerId, sim: st.sim, n: st.respawnCount, pos, dimId });
    return true;
  }

  function handleEntityHurt(ev) {
    const entity = ev?.hurtEntity;
    if (!entity?.id) return false;
    let st = bots.get(entity.id);
    let id = entity.id;
    if (!st) {
      for (const [bid, bst] of bots.entries()) {
        if (bst.sim === entity || bst.sim?.id === entity.id) { st = bst; id = bid; break; }
      }
    }
    if (!st) return false;
    const cause = ev?.damageSource?.cause || "unknown";
    const attacker = ev?.damageSource?.damagingEntity?.typeId || null;
    const attackerId = ev?.damageSource?.damagingEntity?.id || null;
    let hp = null;
    try { hp = entity.getComponent?.("minecraft:health")?.currentValue ?? null; } catch {}
    const hurtNow = Date.now();
    st.lastHurt = { cause, attacker, attackerId, hp, tick: system?.currentTick ?? 0, at: hurtNow };
    if (cause === "suffocation" && hurtNow - (st.lastSuffDiagAt || 0) >= 5000) {
      st.lastSuffDiagAt = hurtNow;
      try {
        const sp = st.sim?.location;
        const dim = st.sim?.dimension;
        if (sp && dim) {
          const fx = Math.floor(sp.x), fy = Math.floor(sp.y), fz = Math.floor(sp.z);
          const feet = dim.getBlock({ x: fx, y: fy, z: fz })?.typeId || null;
          const head = dim.getBlock({ x: fx, y: fy + 1, z: fz })?.typeId || null;
          console.warn(`[LIZE_SUFF_DIAG] ${JSON.stringify({
            tick: system?.currentTick ?? 0,
            bot: st.name,
            pos: [fx, fy, fz],
            feet,
            head,
            lastBreak: st.lastBreakCell || null,
            activeBreak: st.activeBreak ? { cell: st.activeBreak.cell, origType: st.activeBreak.origType } : null,
          })}`);
        }
      } catch {}
    }
    hooks?.emit("bot:hurt", { id, cause, attacker, hp });
    return true;
  }

  function handleEntityDie(entity, damageSource = null) {
    if (!entity?.id) return false;
    const deathInfo = damageSource ? { cause: damageSource.cause || "unknown", attacker: damageSource.damagingEntity?.typeId || null } : null;
    if (bots.has(entity.id)) return cleanupDeadBot(entity.id, "death", deathInfo);
    for (const [id, st] of bots.entries()) {
      if (st.sim === entity || st.sim?.id === entity.id) {
        return cleanupDeadBot(id, "death", deathInfo);
      }
    }
    return false;
  }

  function onBotRecalled(id) {
    const st = bots.get(id);
    if (!st || !validSim(st.sim)) return false;
    st.goalSpec = null;
    st.rawGoal = "";
    st.phyDest = null;
    st.activeBreak = null;
    setBotLabel(st, "集合完了");
    resetLizeNav(st.lizeNav);
    try { st.sim.stopMoving?.(); } catch {}
    try { st.sim.stopBreakingBlock?.(); } catch {}
    hooks?.emit("bot:visual_tick", {
      id: st.id,
      st,
      sim: st.sim,
      dim: st.sim.dimension,
      sp: st.sim.location,
      activeBreak: false,
      moving: false,
      label: st.label,
      name: st.name,
      ownerId: st.ownerId,
      obs: st.lastObs,
    });
    return true;
  }

  function despawnOne(ownerId = null) {
    let target = null;
    for (const [id, st] of bots.entries()) {
      if (ownerId && st.ownerId !== ownerId) continue;
      target = [id, st];
    }
    if (!target) return null;
    const [id, st] = target;
    clearBotTickingArea(st);
    try { st.sim.stopMoving?.(); } catch {}
    try { st.sim.disconnect?.(); } catch {}
    bots.delete(id);
    hooks?.emit("bot:despawned", { id, name: st.name });
    return st.name;
  }

  function despawnAll(ownerId = null) {
    let removed = 0;
    for (const [id, st] of bots.entries()) {
      if (ownerId && st.ownerId !== ownerId) continue;
      clearBotTickingArea(st);
      try { st.sim.stopMoving?.(); } catch {}
      try { st.sim.disconnect?.(); } catch {}
      bots.delete(id);
      removed++;
      hooks?.emit("bot:despawned", { id, name: st.name });
    }
    return removed;
  }

  function setGoalAll(ownerId, goalText) {
    const spec = parseGoalCommand(goalText);
    if (!spec) return { ok: false, count: 0 };
    let count = 0;
    for (const st of bots.values()) {
      if (ownerId && st.ownerId !== ownerId) continue;
      st.goalSpec = spec;
      st.goalQueue = [];
      st.rawGoal = goalText;
      resetLizeNav(st.lizeNav);
      st.phyDest = null;
      st.activeBreak = null;
      const us = st.runner?.chains?.[4]?.userState;
      if (us) { us.mineStartReached = false; us.mineStartPos = null; us.mineStartAt = 0; us.mineStartFails = 0; us.woodExploreGoal = null; us.woodScanCache = null; us.biomeNavGoal = null; us.biomeNavBlockedUntil = 0; us.huntKills = 0; us.hazardCols = new Set(); us.hazardEscapeStreak = 0; us.mineRelocateGoal = null; us.progressWatch = null; }
      count++;
      hooks?.emit("task:changed", { id: st.id, goal: spec });
    }
    if (count === 0 && ownerId && pendingGoalsByOwner.has(ownerId)) {
      pendingGoalsByOwner.set(ownerId, goalText);
      return { ok: true, count: 0, spec, pending: true };
    }
    return { ok: count > 0, count, spec };
  }

  function setGoalQueueAll(ownerId, specs) {
    if (!Array.isArray(specs) || !specs.length) return { ok: false, count: 0 };
    let count = 0;
    const first = specs[0];
    const rest = specs.slice(1);
    for (const st of bots.values()) {
      if (ownerId && st.ownerId !== ownerId) continue;
      st.goalSpec = { ...first };
      st.goalQueue = rest.map((q) => ({ ...q }));
      st.rawGoal = first.raw || "";
      resetLizeNav(st.lizeNav);
      st.phyDest = null;
      st.activeBreak = null;
      const us = st.runner?.chains?.[4]?.userState;
      if (us) { us.mineStartReached = false; us.mineStartPos = null; us.mineStartAt = 0; us.mineStartFails = 0; us.woodExploreGoal = null; us.woodScanCache = null; us.biomeNavGoal = null; us.biomeNavBlockedUntil = 0; us.huntKills = 0; }
      count++;
      hooks?.emit("task:changed", { id: st.id, goal: first, queueLen: rest.length });
    }
    return { ok: count > 0, count, spec: first, queueLen: rest.length };
  }

  function updateGoalNeed(ownerId, updater) {
    let updated = 0;
    let prevNeed = null;
    let nextNeed = null;
    let lastSpec = null;
    for (const st of bots.values()) {
      if (ownerId && st.ownerId !== ownerId) continue;
      if (!st.goalSpec || typeof st.goalSpec !== "object") continue;
      const cur = Number.isFinite(st.goalSpec.need) && st.goalSpec.need > 0 ? st.goalSpec.need : null;
      if (cur === null && !["diamond", "iron", "gold", "coal", "cobble", "wood", "ore"].includes(st.goalSpec.kind)) continue;
      const base = cur ?? 4;
      const rawNext = typeof updater === "function" ? updater(base, st.goalSpec) : updater;
      const clamped = Number.isFinite(rawNext) ? Math.max(1, Math.min(256, Math.floor(rawNext))) : null;
      if (clamped === null) continue;
      prevNeed = base;
      nextNeed = clamped;
      st.goalSpec = { ...st.goalSpec, need: clamped };
      lastSpec = st.goalSpec;
      updated++;
      hooks?.emit("task:changed", { id: st.id, goal: st.goalSpec });
    }
    return { ok: updated > 0, updated, prevNeed, nextNeed, spec: lastSpec };
  }

  function stopAll(ownerId) {
    let count = 0;
    for (const st of bots.values()) {
      if (ownerId && st.ownerId !== ownerId) continue;
      st.goalSpec = null;
      st.goalQueue = [];
      st.rawGoal = "";
      st.phyDest = null;
      st.activeBreak = null;
      resetLizeNav(st.lizeNav);
      try { st.sim.stopMoving?.(); } catch {}
      try { st.sim.stopBreakingBlock?.(); } catch {}
      setBotLabel(st, "待機中");
      count++;
    }
    return count;
  }

  function finishBreak(st, dim, status) {
    const ab = st.activeBreak;
    st.activeBreak = null;
    if (!ab) return;
    if (status !== "done") {
      try { st.sim.stopBreakingBlock?.(); } catch {}
      st.breakSuspect++;
      if (st.breakSuspect >= 3) st.breakSuspectResetAt = Date.now() + 8000;
    } else {
      st.breakSuspect = 0;
      st.lastBreakDoneAt = Date.now();
      st.minedCount = (st.minedCount || 0) + 1;
      try { setMentalCell(st.ownerId, dim.id, ab.cell.x, ab.cell.y, ab.cell.z, MM_AIR, Date.now()); } catch {}
      hooks?.emit("mine:done", { id: st.id, cell: ab.cell, loc: ab.cell, dim, typeId: ab.origType });
      if (ab.ore && st.runner?.chains?.[4]?.userState?.oreState) {
        st.runner.chains[4].userState.oreState.lastBrokenOre = { ...ab.ore };
      }
      // Collect drops near broken block (radius 5.0m + remember cell for 2s delayed-spawn pickup)
      st.lastBreakCell = { x: ab.cell.x, y: ab.cell.y, z: ab.cell.z, typeId: ab.origType, tick: system?.currentTick ?? 0 };
      const dropCenter = { x: ab.cell.x + 0.5, y: ab.cell.y + 0.5, z: ab.cell.z + 0.5 };
      st.lastBrokenPos = { ...dropCenter, at: Date.now() };
      collectNearbyDrops(st.sim, dim, dropCenter, 5.0);
    }
    try { ensureEmptyIdleSlot(st.sim, st.sim.getComponent?.("minecraft:inventory")?.container); } catch {}
  }

  function stepMotionBot(st, now, curTick) {
    const sim = st.sim;
    const dim = sim.dimension;
    const readId = makeReadId(dim);
    const sp = sim.location;
    const fxM = Math.floor(sp.x), fyM = Math.floor(sp.y), fzM = Math.floor(sp.z);
    syncBotTickingArea(st);

    // 0. Unified 3-state water controller (runs even during activeBreak)
    const feetW = isWaterAt(dim, readId, fxM, fyM, fzM);
    const headW = isWaterAt(dim, readId, fxM, fyM + 1, fzM);
    const inWater = feetW || headW;
    if (inWater) {
      if (!st.inWaterSince) st.inWaterSince = now;
    } else {
      if (st.inWater) {
        try { sim.stopSwimming?.(); } catch {}
      }
      st.inWaterSince = 0;
    }
    if (headW) { if (!st.subSince) st.subSince = now; } else st.subSince = 0;
    st.inWater = inWater;
    st.headSubmerged = headW;
    if (headW) {
      if (st.activeBreak?.ignoreFluidGuard) {
        try { sim.stopSwimming?.(); } catch {}
      } else if (sim.isOnGround === true) {
        try { sim.stopSwimming?.(); } catch {}
        try { sim.jump?.(); } catch {}
      } else {
        const aboveId = readId(fxM, fyM + 2, fzM);
        const headOpen = !aboveId || PASSABLE_RE.test(aboveId) || WATER_RE.test(aboveId);
        const vy = sim.getVelocity?.()?.y ?? 0;
        if (headOpen && vy < 0.14) {
          try { sim.applyKnockback({ x: 0, z: 0 }, 0.18); } catch {
            try { sim.applyKnockback(0, 1, 0, 0.18); } catch {}
          }
        }
      }
    } else if (feetW) {
      const belowId = readId(fxM, fyM - 1, fzM);
      const isShallowFloor = !!belowId && !PASSABLE_RE.test(belowId) && !WATER_RE.test(belowId);
      if (isShallowFloor) {
        try { sim.stopSwimming?.(); } catch {}
      } else {
        try { sim.swim?.(); } catch {}
        if (!sim.isOnGround) {
          const vy = sim.getVelocity?.()?.y ?? 0;
          if (sp.y < fyM + 0.68 && vy < 0.08) {
            try { sim.applyKnockback({ x: 0, z: 0 }, 0.10); } catch {
              try { sim.applyKnockback(0, 1, 0, 0.10); } catch {}
            }
          }
        }
      }
    }

    // 1. Supervise active block break
    if (st.activeBreak) {
      const ab = st.activeBreak;
      const curType = readId(ab.cell.x, ab.cell.y, ab.cell.z);
      if (!curType || curType !== ab.origType) {
        finishBreak(st, dim, "done");
      } else if (curTick - ab.startTick > breakTimeoutTicks(ab.origType, ab)) {
        finishBreak(st, dim, "timeout");
        banTargetCell(st.gate, ab.cell, "break_timeout", now);
        resetLizeNav(st.lizeNav);
      } else {
        try { sim.lookAtBlock?.(ab.cell); } catch {}
      }
      return;
    }

    // 2. Keep idle SimulatedPlayer hand empty (slot 8) so only puppet rightItem shows
    try {
      const cont = sim.getComponent?.("minecraft:inventory")?.container;
      if (cont && (sim.selectedSlotIndex !== 8 || cont.getItem(8))) {
        ensureEmptyIdleSlot(sim, cont);
      }
    } catch {}

    // 3. Time-sliced LIZE search advance
    if (st.lizeNav?.search && !st.lizeNav.search.done && st.lastGoal) {
      try {
        const inv = countBotInventory(sim, mc);
        advanceSearch(st.lizeNav, st.lastGoal, {
          readId,
          botPos: sp,
          pickLevel: pickaxeTier(inv),
          allowDig: st.lastGoalOpts?.allowDig !== false,
          allowPlace: !!st.lastGoalOpts?.allowPlace,
          scaffoldItem: pickScaffoldBlockId(inv),
          isBanned: (pt) => isTargetBanned(st.gate, pt, now),
          ownerId: st.ownerId,
          dimId: dim.id,
          botId: st.id,
          nowMs: now,
        });
      } catch (err) { warnOnceErr("stepMotionBot.advanceSearch", err); }
    }

    // 3b. Drive continuous physical movement toward phyDest
    if (!st.phyDest) return;
    if (now - (st.phyAt || 0) > 2500) {
      st.phyDest = null;
      st.phyMv = "";
      return;
    }

    const chain = advanceMoveChain(st.lizeNav, sp);
    if (chain.chained) {
      if (chain.step?.dest) {
        st.phyDest = { ...chain.step.dest };
        st.phyJump = !!chain.step.jump;
        st.phyMv = chain.step.mv || "";
        st.phyAt = now;
      } else {
        st.phyDest = null;
        st.phyMv = "";
        return;
      }
    }

    const dest = st.phyDest;
    let moveTarget = dest;
    if (inWater && st.phyMv === "ShoreClimb") {
      const dx = dest.x - sp.x, dz = dest.z - sp.z, h = Math.hypot(dx, dz);
      if (h > 0.05) {
        moveTarget = { x: dest.x + (dx / h) * 0.75, y: dest.y, z: dest.z + (dz / h) * 0.75 };
      }
    }
    try { sim.lookAtLocation?.(moveTarget); } catch {}
    try { sim.moveToLocation?.(moveTarget); } catch {}
    let needJump = st.phyJump || dest.y > sp.y + 0.3;
    if (!needJump && sim.isOnGround === true) {
      const dx = dest.x - sp.x, dz = dest.z - sp.z, h = Math.hypot(dx, dz) || 1;
      const fx = Math.floor(sp.x + (dx / h) * 0.95), fz = Math.floor(sp.z + (dz / h) * 0.95), fy = Math.floor(sp.y);
      const f0 = readId(fx, fy, fz), f1 = readId(fx, fy + 1, fz), f2 = readId(fx, fy + 2, fz);
      if (f0 && !PASSABLE_RE.test(f0) && (!f1 || PASSABLE_RE.test(f1)) && (!f2 || PASSABLE_RE.test(f2))) {
        needJump = true;
      }
    }
    if (needJump && !headW && sim.isOnGround === true) {
      if (inWater) { try { sim.stopSwimming?.(); } catch {} }
      try { sim.jump?.(); } catch {}
    }
  }

  function driveMotion2Tick() {
    const now = Date.now();
    const curTick = system?.currentTick ?? 0;
    for (const [id, st] of bots.entries()) {
      if (st.deadAtTick != null) continue;
      if (isDeadSim(st.sim)) { cleanupDeadBot(id, "death", { cause: st.lastHurt?.cause || null, attacker: st.lastHurt?.attacker || null }); continue; }
      if (!validSim(st.sim)) { cleanupDeadBot(id, "invalid"); continue; }
      if (st.benchFrozen) continue;
      try {
        const spS = st.sim.location;
        const dimS = st.sim.dimension;
        if (spS && dimS) {
          const fx = Math.floor(spS.x), fy = Math.floor(spS.y), fz = Math.floor(spS.z);
          const fId = dimS.getBlock({ x: fx, y: fy, z: fz })?.typeId || "";
          const hId = dimS.getBlock({ x: fx, y: fy + 1, z: fz })?.typeId || "";
          const bId = dimS.getBlock({ x: fx, y: fy - 1, z: fz })?.typeId || "";
          const badF = LAVA_RE.test(fId) || /fire/.test(fId);
          const badH = LAVA_RE.test(hId) || /fire/.test(hId);
          const badB = !bId || PASSABLE_RE.test(bId) || LAVA_RE.test(bId) || /fire/.test(bId);
          if (!badF && !badH && !badB) {
            st.safePosRing = st.safePosRing || [];
            st.safePosRing.push({ x: fx, y: fy, z: fz });
            if (st.safePosRing.length > 25) st.safePosRing.shift();
            st.lastSafePos = st.safePosRing[0];
          }
        }
      } catch {}
      try { stepMotionBot(st, now, curTick); } catch (err) { warnOnceErr("stepMotionBot", err); }
      hooks?.emit("bot:motion_tick", {
        id: st.id,
        st,
        sim: st.sim,
        dim: st.sim.dimension,
        sp: st.sim.location,
        activeBreak: !!st.activeBreak,
        activeCombatSwing: (now - (st.lastAttackAt || 0)) <= 450,
        equippedArmor: st.equippedArmor,
        displayToolId: st.displayToolId,
        moving: !!st.phyDest,
        label: st.label,
        name: st.name,
        ownerId: st.ownerId,
        obs: st.lastObs,
      });
    }
  }

  function executeLosBreak(st, cell, opts = null) {
    const sim = st.sim;
    const dim = sim.dimension;
    const sp = sim.location;
    const now = Date.now();
    const readId = makeReadId(dim);
    let target = { x: Math.floor(cell.x), y: Math.floor(cell.y), z: Math.floor(cell.z), typeId: cell.typeId };

    if (STRICT_LOS_MINING && !opts?.allowUnderfoot) {
      const los = resolveLineOfSightBreakCell(readId, { x: sp.x, y: sp.y + 1.62, z: sp.z }, target, { ignoreFluidGuard: !!opts?.ignoreFluidGuard });
      if (los && los.clear === false) {
        if (los.occluder) target = los.occluder;
        else {
          if (los.reason !== "out_of_reach") banTargetCell(st.gate, target, los.reason || "los_blocked", now);
          return false;
        }
      }
    }

    const origType = readId(target.x, target.y, target.z);
    if (!origType || PASSABLE_RE.test(origType)) return true;
    if (isActivePortalFrame(readId, target.x, target.y, target.z)) {
      if (now - (st.lastPortalGuardLogAt || 0) >= 5000) {
        st.lastPortalGuardLogAt = now;
        try {
          console.warn(`[LIZE_PORTAL_GUARD] ${JSON.stringify({ tick: system?.currentTick ?? 0, bot: st.name, cell: [target.x, target.y, target.z], typeId: origType })}`);
        } catch {}
      }
      banTargetCell(st.gate, target, "active_portal_frame", now);
      return false;
    }
    if (origType === "minecraft:portal" || origType === "minecraft:end_portal" || origType === "minecraft:end_gateway") {
      banTargetCell(st.gate, target, "portal_block", now);
      return false;
    }
    if (WATER_RE.test(origType) || LAVA_RE.test(origType)) return false;
    if (!opts?.ignoreFluidGuard && !st.inWater) {
      const hasAdjWater = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]
        .some(([dx, dy, dz]) => WATER_RE.test(readId(target.x + dx, target.y + dy, target.z + dz) || ""));
      if (hasAdjWater) {
        banTargetCell(st.gate, target, "adjacent_water_guard", now);
        return false;
      }
    }
    if (!opts?.ignoreFluidGuard) {
      const hasAdjLava = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]
        .some(([dx, dy, dz]) => LAVA_RE.test(readId(target.x + dx, target.y + dy, target.z + dz) || ""));
      if (hasAdjLava) {
        banTargetCell(st.gate, target, "adjacent_lava_guard", now);
        return false;
      }
    }

    if (st.breakSuspect >= 3) {
      if (now < st.breakSuspectResetAt) return false;
      st.breakSuspect = 0;
    }

    let eq = { slot: 0, typeId: null, pickTier: 0 };
    try {
      const cont = sim.getComponent?.("minecraft:inventory")?.container;
      if (cont) eq = equipBestToolInHotbar(sim, cont, origType);
    } catch {}
    if (UNBREAKABLE_RE.test(origType)) return false;
    const reqTier = requiredPickTierForBlock(origType);
    const bareHandAllowed = !!opts?.allowBareHand || (!opts?.ore && !opts?.collectPurpose && isBareHandTraverseBlock(origType));
    if (!bareHandAllowed && reqTier > 0 && eq.pickTier < reqTier) {
      hooks?.emit("tool:missing", { id: st.id, block: origType, reqTier, haveTier: eq.pickTier });
      if (opts?.ascendLabel === "水探索浮上") {
        try { console.warn(`[LIZE_ASCEND_DIAG] ${JSON.stringify({ tick: system?.currentTick ?? 0, bot: st.name, cell: [target.x, target.y, target.z], typeId: origType, reason: "tool:missing", reqTier, haveTier: eq.pickTier })}`); } catch {}
      }
      return false;
    }
    try { sim.stopMoving?.(); } catch {}
    try { sim.lookAtBlock?.(target); } catch {}
    let ok = false;
    try { ok = sim.breakBlock(target) !== false; } catch { ok = false; }
    if (!ok) return false;
    try {
      const c = sim.getComponent?.("minecraft:inventory")?.container;
      const held = c && Number.isInteger(sim.selectedSlotIndex) ? c.getItem(sim.selectedSlotIndex) : null;
      if (held?.typeId) st.displayToolId = held.typeId;
    } catch {}
    st.activeBreak = {
      cell: target,
      origType,
      ore: opts?.ore || null,
      allowBareHand: !!opts?.allowBareHand,
      ignoreFluidGuard: !!opts?.ignoreFluidGuard,
      startTick: system?.currentTick ?? 0,
    };
    hooks?.emit("mine:start", { id: st.id, cell: target, loc: target, dim, typeId: origType });
    return true;
  }

  function driveBrain4Tick(worldObj) {
    try {
    const now = Date.now();
    const ownerMap = new Map();
    try {
      for (const p of worldObj.getAllPlayers()) ownerMap.set(p.id, p);
    } catch {}

    const curBrainTick = system?.currentTick ?? 0;
    const squadByOwner = new Map();
    for (const [id, st] of [...bots.entries()]) {
      if (st.deadAtTick != null) {
        if (curBrainTick - st.deadAtTick >= 40) respawnDeadBot(st, curBrainTick);
        continue;
      }
      if (isDeadSim(st.sim)) { cleanupDeadBot(id, "death", { cause: st.lastHurt?.cause || null, attacker: st.lastHurt?.attacker || null }); continue; }
      if (!validSim(st.sim)) { cleanupDeadBot(id, "invalid"); continue; }
      if (!squadByOwner.has(st.ownerId)) squadByOwner.set(st.ownerId, []);
      squadByOwner.get(st.ownerId).push(st);
    }

    const squadTotalByOwnerDim = new Map();
    const squadObsByOwnerDim = new Map();
    const squadPEByOwnerDim = new Map();
    for (const [oid, list] of squadByOwner.entries()) {
      const byDim = new Map();
      const allInvList = [];
      let anyInNether = false;
      for (const b of list) {
        const dId = b.sim?.dimension?.id || "minecraft:overworld";
        if (dId === "minecraft:nether") anyInNether = true;
        const invC = countBotInventory(b.sim, mc);
        allInvList.push(invC);
        if (list.length >= 2) {
          if (!byDim.has(dId)) byDim.set(dId, []);
          byDim.get(dId).push(invC);
          const odKey = `${oid}:${dId}`;
          if (!squadObsByOwnerDim.has(odKey)) squadObsByOwnerDim.set(odKey, []);
          squadObsByOwnerDim.get(odKey).push({ id: b.id, obs: invC["minecraft:obsidian"] || 0 });
          if (!squadPEByOwnerDim.has(odKey)) squadPEByOwnerDim.set(odKey, []);
          squadPEByOwnerDim.get(odKey).push({ id: b.id, pe: (invC["minecraft:ender_pearl"] || 0) + (invC["minecraft:ender_eye"] || 0) });
        }
      }
      if (list.length >= 2) {
        for (const [dId, invList] of byDim.entries()) {
          squadTotalByOwnerDim.set(`${oid}:${dId}`, aggregateSquadCounts(invList, getSquadChestContents(oid, dId)));
        }
      }
      const allChests = {};
      for (const dKey of ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]) {
        for (const [k, v] of Object.entries(getSquadChestContents(oid, dKey))) {
          allChests[k] = (allChests[k] || 0) + (v || 0);
        }
      }
      const teamTotals = aggregateSquadCounts(allInvList, allChests);
      setTeamCounts(oid, teamTotals);
      if (anyInNether && curBrainTick > 0 && curBrainTick - (driveBrain4Tick._lastNetherLogTick || 0) >= 600) {
        driveBrain4Tick._lastNetherLogTick = curBrainTick;
        const nPayload = {
          ev: "nether:totals",
          tick: curBrainTick,
          rods: teamTotals["minecraft:blaze_rod"] || 0,
          powder: teamTotals["minecraft:blaze_powder"] || 0,
          pearls: teamTotals["minecraft:ender_pearl"] || 0,
          eyes: teamTotals["minecraft:ender_eye"] || 0,
        };
        try { console.warn(`[LIZE_BENCH] ${JSON.stringify(nPayload)}`); } catch {}
        hooks?.emit("nether:totals", nPayload);
      }
    }

    for (const st of bots.values()) {
      if (st.deadAtTick != null) continue;
      if (!validSim(st.sim)) continue;
      if (st.benchFrozen) continue;
      if (st.activeBreak) {
        let abortBreak = false;
        try {
          const spB = st.sim.location;
          const dimB = st.sim.dimension;
          const readB = makeReadId(dimB);
          const fB = readB(Math.floor(spB.x), Math.floor(spB.y), Math.floor(spB.z));
          const hB = readB(Math.floor(spB.x), Math.floor(spB.y) + 1, Math.floor(spB.z));
          let hpB = 1;
          const hc = st.sim.getComponent?.("minecraft:health");
          if (hc?.effectiveMax > 0) hpB = hc.currentValue / hc.effectiveMax;
          const tookDamage = hpB < (st.lastHpRatio ?? 1) - 0.01;
          st.lastHpRatio = hpB;
          const inLavaB = LAVA_RE.test(fB || "") || LAVA_RE.test(hB || "");
          const suffoB = isSuffocatingBlockId(hB || "") && !st.activeBreak.allowBareHand;
          const subB = !!(hB && WATER_RE.test(hB)) && st.subSince && (now - st.subSince >= 1000) && !st.activeBreak.ignoreFluidGuard;
          let nearCreeperB = false;
          const isEscapeBreak = !!(st.activeBreak.allowBareHand || st.activeBreak.ignoreFluidGuard);
          if ((tookDamage && !isEscapeBreak) || inLavaB || suffoB || subB) {
            abortBreak = true;
          } else if (!isEscapeBreak) {
            const entsB = dimB.getEntities({ location: spB, maxDistance: 6 }) || [];
            for (const eb of entsB) {
              if (eb && eb.id !== st.sim.id && String(eb.typeId || "").includes("creeper")) { nearCreeperB = true; break; }
            }
            if (nearCreeperB) abortBreak = true;
          }
          if (abortBreak) {
            try { st.sim.stopBreakingBlock?.(); } catch {}
            st.activeBreak = null;
          }
        } catch {}
        if (!abortBreak) continue;
      }
      const sim = st.sim;
      const dim = sim.dimension;
      const dimId = dim.id;
      const sp = sim.location;
      const readId = makeReadId(dim);
      const owner = ownerMap.get(st.ownerId) || null;
      if (now - (st.lastCompactAt || 0) >= 5000) {
        st.lastCompactAt = now;
        try {
          const cont = sim.getComponent?.("minecraft:inventory")?.container;
          if (cont) compactInventory(cont, mc);
        } catch {}
      }
      const invCounts = countBotInventory(sim, mc);
      const squad = squadByOwner.get(st.ownerId) || [st];
      const myIdx = Number.isInteger(st.slotIndex) ? st.slotIndex : (Number.isInteger(st.index) ? st.index : Math.max(0, squad.indexOf(st)));

      reportSquadBotPos(st.ownerId, dimId, st.id, sp, now);

      // Collect nearby loose item drops (and recent mined block cell for 1-2 tick delayed Bedrock spawns)
      collectNearbyDrops(sim, dim, sp, 4.5);
      if (st.lastBrokenPos && now - st.lastBrokenPos.at <= 2000) {
        collectNearbyDrops(sim, dim, st.lastBrokenPos, 5.0);
      } else {
        st.lastBrokenPos = null;
      }

      const topFn = dim?.["getTopmost" + "Block"]
        ? (tx, tz) => { try { const b = dim["getTopmost" + "Block"]({ x: tx, z: tz }); return b ? { y: b.location.y, typeId: b.typeId } : null; } catch { return null; } }
        : null;
      const surfY = dimId === "minecraft:overworld" ? resolveGroundSurfaceY(readId, topFn, sp.x, sp.z, sp.y) : Math.floor(sp.y);

      let hpRatio = 1;
      try { const h = sim.getComponent?.("minecraft:health"); if (h?.effectiveMax > 0) hpRatio = h.currentValue / h.effectiveMax; } catch {}
      st.lastHpRatio = hpRatio;
      const benchTick = system?.currentTick ?? 0;
      const benchScore = (invCounts["minecraft:diamond"] || 0) * 1000 + (invCounts["minecraft:iron_ingot"] || 0) * 50 + (invCounts["minecraft:raw_iron"] || 0) * 20 + countLogs(invCounts) * 5 + Math.max(0, 64 - Math.floor(sp.y));
      if (benchScore > (st.benchLastScore || 0)) {
        st.benchLastScore = benchScore;
        st.benchLastProgressTick = benchTick;
      }
      if (st.goalSpec && benchTick - (st.benchLastLogTick || 0) >= 100) {
        st.benchLastLogTick = benchTick;
        try {
          console.warn(`[LIZE_BENCH] ${JSON.stringify({
            ev: "tick",
            tick: benchTick,
            bot: st.name,
            goal: st.rawGoal || "",
            pos: [Math.floor(sp.x), Math.floor(sp.y), Math.floor(sp.z)],
            diamonds: invCounts["minecraft:diamond"] || 0,
            iron: (invCounts["minecraft:iron_ingot"] || 0) + (invCounts["minecraft:raw_iron"] || 0),
            logs: countLogs(invCounts),
            deaths: st.benchDeaths || 0,
            lastProgressTick: st.benchLastProgressTick || 0,
          })}`);
        } catch {}
      }

      const fxB = Math.floor(sp.x), fyB = Math.floor(sp.y), fzB = Math.floor(sp.z);
      const feetW_B = isWaterAt(dim, readId, fxB, fyB, fzB);
      const headW_B = isWaterAt(dim, readId, fxB, fyB + 1, fzB);
      const inWater = feetW_B || headW_B;
      if (headW_B) { if (!st.subSince) st.subSince = now; } else st.subSince = 0;

      if (st.pendingPourCheck && (typeof system?.currentTick === "number" ? (benchTick - st.pendingPourCheck.tick >= 20) : (now - st.pendingPourCheck.at >= 1000))) {
        const pc = st.pendingPourCheck;
        st.pendingPourCheck = null;
        const dirs6 = [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
        const around6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
          .map(([ox, oy, oz]) => readId(pc.cell.x + ox, pc.cell.y + oy, pc.cell.z + oz));
        const pourAfter = readId(pc.cell.x, pc.cell.y, pc.cell.z);
        const lavaAfter = pc.lavaCell ? readId(pc.lavaCell.x, pc.lavaCell.y, pc.lavaCell.z) : null;
        const madeObs = dirs6.some(([ox, oy, oz]) => readId(pc.cell.x + ox, pc.cell.y + oy, pc.cell.z + oz) === "minecraft:obsidian")
          || lavaAfter === "minecraft:obsidian";
        if ((st.pourDiagCount || 0) < 20) {
          st.pourDiagCount = (st.pourDiagCount || 0) + 1;
          let outcome = "other";
          if (madeObs) outcome = "obsidian";
          else if (lavaAfter === "minecraft:cobblestone" || around6.includes("minecraft:cobblestone")) outcome = "cobblestone";
          else if (lavaAfter === "minecraft:stone" || around6.includes("minecraft:stone")) outcome = "stone";
          else if (lavaAfter === "minecraft:lava") outcome = "lava";
          try {
            console.warn(`[LIZE_POUR_DIAG] ${JSON.stringify({
              tick: benchTick,
              bot: st.name,
              pourCell: [pc.cell.x, pc.cell.y, pc.cell.z],
              lavaCell: pc.lavaCell ? [pc.lavaCell.x, pc.lavaCell.y, pc.lavaCell.z] : null,
              lavaTypeBefore: pc.lavaTypeId ?? null,
              liquidDepth: pc.liquidDepth ?? null,
              pourRel: pc.pourRel || "unknown",
              pourAfter,
              lavaAfter,
              around6,
              outcome,
            })}`);
          } catch {}
        }
        if (!madeObs && st.gate) {
          banTargetCell(st.gate, pc.cell, "pour_no_obsidian", now);
          if (pc.lavaCell) banTargetCell(st.gate, pc.lavaCell, "pour_no_obsidian", now);
        }
      }

      let nearbyEntities = [];
      let nearestCreeper = null, nearestHostile = null, ownerThreat = null, nearestEnderman = null, recentAttacker = null, visibleHostiles = 0, blazes = [], endermen = [], nearestHoglin = null;
      const recentAttackerId = (st.lastHurt?.attackerId && now - (st.lastHurt.at || 0) <= 3000) ? st.lastHurt.attackerId : null;
      const ownerLocSameDim = (owner?.location && owner.dimension?.id === dimId) ? owner.location : null;
      if (!st.provokedIds) st.provokedIds = new Map();
      for (const [pid, until] of st.provokedIds.entries()) {
        if (now > until) st.provokedIds.delete(pid);
      }
      st._emDiagRaw = 0; st._emDiagBest = null;
      try {
        nearbyEntities = dim.getEntities({ location: sp, maxDistance: 16 }) || [];
        updateEntityLayer(st.ownerId, dimId, nearbyEntities, now);
        for (const e of nearbyEntities) {
          if (!e || e.id === sim.id) continue;
          const tid = String(e.typeId || "");
          const d = Math.hypot(e.location.x - sp.x, e.location.y - sp.y, e.location.z - sp.z);
          const isProvoked = st.provokedIds.has(e.id);
          if (recentAttackerId && e.id === recentAttackerId && tid !== "minecraft:player") {
            recentAttacker = { id: e.id, typeId: tid, x: e.location.x, y: e.location.y, z: e.location.z, dist: d, entity: e, provoked: isProvoked };
          }
          if (tid === "minecraft:enderman" && d <= 16) {
            const emVis = hasCombatLineOfSight(readId, sp, e.location);
            st._emDiagRaw = (st._emDiagRaw || 0) + 1;
            const emDy = Math.abs(e.location.y - sp.y);
            if (!st._emDiagBest || d < st._emDiagBest.dist) {
              st._emDiagBest = { dist: +d.toFixed(1), dy: +emDy.toFixed(1), los: emVis };
            }
            const emEngaged = isProvoked || st.combatTrack?.entityId === e.id;
            if (emVis) {
              const emRec = { id: e.id, typeId: tid, x: e.location.x, y: e.location.y, z: e.location.z, dist: d, provoked: isProvoked, alreadyEngaged: emEngaged };
              endermen.push(emRec);
              if (!nearestEnderman || d < nearestEnderman.dist) nearestEnderman = emRec;
            }
            if (isProvoked && d <= 16) {
              const recEm = { id: e.id, typeId: tid, x: e.location.x, y: e.location.y, z: e.location.z, dist: d, entity: e, provoked: true };
              if (!nearestHostile || d < nearestHostile.dist) nearestHostile = recEm;
            }
          }
          if (tid === "minecraft:blaze" && dimId === "minecraft:nether") {
            const blVis = hasCombatLineOfSight(readId, sp, e.location);
            blazes.push({ id: e.id, x: e.location.x, y: e.location.y, z: e.location.z, dist: d, visible: blVis, entity: e });
          }
          if (tid === "minecraft:hoglin" && dimId === "minecraft:nether" && (!nearestHoglin || d < nearestHoglin.dist)) {
            nearestHoglin = { id: e.id, typeId: tid, x: e.location.x, y: e.location.y, z: e.location.z, dist: d };
          }
          const hostileLimit = tid === "minecraft:blaze" ? 16 : 12;
          if (tid.includes("creeper") && d <= 12) {
            visibleHostiles++;
            if (!nearestCreeper || d < nearestCreeper.dist) {
              nearestCreeper = { id: e.id, typeId: tid, x: e.location.x, y: e.location.y, z: e.location.z, dist: d, entity: e };
            }
          } else if (isHostileType(tid) && d <= hostileLimit) {
            visibleHostiles++;
            let blazeCapped = false;
            if (tid === "minecraft:blaze" && squad.length >= 2 && myIdx <= 2) {
              const j0 = `blaze:${e.id}:0`, j1 = `blaze:${e.id}:1`;
              const h0 = holderOf(st.ownerId, j0, now);
              const h1 = holderOf(st.ownerId, j1, now);
              if (h0 !== st.id && h1 !== st.id) {
                if (!h0) claimJob(st.ownerId, j0, st.id, now);
                else if (!h1) claimJob(st.ownerId, j1, st.id, now);
                else blazeCapped = true;
              }
            }
            const skipProactive = tid === "minecraft:ghast"
              || tid === "minecraft:hoglin"
              || blazeCapped
              || (tid === "minecraft:blaze" && !hasCombatLineOfSight(readId, sp, e.location));
            const rec = { id: e.id, typeId: tid, x: e.location.x, y: e.location.y, z: e.location.z, dist: d, entity: e, provoked: isProvoked, alreadyEngaged: isProvoked || st.combatTrack?.entityId === e.id };
            if (!skipProactive && (!nearestHostile || d < nearestHostile.dist)) {
              nearestHostile = rec;
            }
            if (ownerLocSameDim && tid !== "minecraft:enderman" && tid !== "minecraft:ghast" && tid !== "minecraft:hoglin") {
              const dOwner = Math.hypot(e.location.x - ownerLocSameDim.x, e.location.y - ownerLocSameDim.y, e.location.z - ownerLocSameDim.z);
              if (dOwner <= 5.0 && (!ownerThreat || dOwner < ownerThreat.ownerDist)) {
                ownerThreat = { ...rec, ownerDist: dOwner };
              }
            }
          }
        }
      } catch {}

      if (now - (st.lastArmorSyncAt || 0) >= 1500) {
        st.lastArmorSyncAt = now;
        equipBestArmorOnSim(sim, mc, st.equippedArmor);
        if (st.goalSpec?.kind !== "diamond_armor") {
          const swRecipe = pickSwordCraftRecipe(invCounts);
          if (swRecipe) applyCraftRecipe(sim, swRecipe, mc);
        }
      }

      const squadRole = assignSquadRole(myIdx, squad.length, st.goalSpec, !!CONFIG.SQUAD_ROLE_SPLIT);
      st.role = squadRole;
      const biomeNav = dimId === "minecraft:overworld"
        ? resolveTreelessBiomeNav(dim, sp, readId, (st.biomeNavCache ||= {}), now)
        : { biomeId: "", treelessBiomeDir: null };
      st.knownPortalPosByDim = st.knownPortalPosByDim || {};
      st.lastPortalPosByDim = st.lastPortalPosByDim || {};
      let knownPortalPos = st.knownPortalPosByDim[dimId] || null;
      if (knownPortalPos) {
        while (readId(knownPortalPos.x, knownPortalPos.y - 1, knownPortalPos.z) === "minecraft:portal") {
          knownPortalPos = { x: knownPortalPos.x, y: knownPortalPos.y - 1, z: knownPortalPos.z };
          st.knownPortalPosByDim[dimId] = knownPortalPos;
        }
        st.lastPortalPosByDim[dimId] = knownPortalPos;
        const kpId = readId(knownPortalPos.x, knownPortalPos.y, knownPortalPos.z);
        if (kpId !== null && kpId !== "minecraft:portal") {
          const prevPos = knownPortalPos;
          st.knownPortalPosByDim[dimId] = null;
          knownPortalPos = null;
          warnOnceErr("knownPortalPos.cleared", `cleared ${prevPos.x},${prevPos.y},${prevPos.z} readBack=${kpId}`);
          hooks?.emit("portal:cleared", { id: st.id, pos: prevPos, readBack: kpId });
        }
      } else if (dimId === "minecraft:nether") {
        const fxP = Math.floor(sp.x), fyP = Math.floor(sp.y), fzP = Math.floor(sp.z);
        let bestPortal = null;
        for (let r = 0; r <= 6; r++) {
          for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
              for (let dy = -2; dy <= 3; dy++) {
                const pxC = fxP + dx, pyC = fyP + dy, pzC = fzP + dz;
                if (readId(pxC, pyC, pzC) === "minecraft:portal") {
                  const hasObsBelow = readId(pxC, pyC - 1, pzC) === "minecraft:obsidian";
                  if (hasObsBelow) {
                    bestPortal = { x: pxC, y: pyC, z: pzC };
                    break;
                  }
                  if (!bestPortal || pyC < bestPortal.y) {
                    bestPortal = { x: pxC, y: pyC, z: pzC };
                  }
                }
              }
              if (bestPortal && readId(bestPortal.x, bestPortal.y - 1, bestPortal.z) === "minecraft:obsidian") break;
            }
            if (bestPortal && readId(bestPortal.x, bestPortal.y - 1, bestPortal.z) === "minecraft:obsidian") break;
          }
          if (bestPortal && readId(bestPortal.x, bestPortal.y - 1, bestPortal.z) === "minecraft:obsidian") break;
        }
        if (bestPortal) {
          knownPortalPos = bestPortal;
          st.knownPortalPosByDim[dimId] = knownPortalPos;
          st.lastPortalPosByDim[dimId] = knownPortalPos;
          if (squad.length >= 2) postFact(st.ownerId, "portal.nether", knownPortalPos, { by: st.id, now });
        }
      }
      if (!knownPortalPos && squad.length >= 2) {
        const factKey = dimId === "minecraft:nether" ? "portal.nether" : "portal.overworld";
        const pf = getFact(st.ownerId, factKey);
        if (pf?.value) {
          const fp = pf.value;
          st.lastPortalPosByDim[dimId] = fp;
          const fpId = readId(fp.x, fp.y, fp.z);
          if (fpId === "minecraft:portal") {
            knownPortalPos = fp;
            st.knownPortalPosByDim[dimId] = fp;
          } else if (fpId === null) {
            knownPortalPos = fp; // unloaded: trust until loaded & verified
          } else {
            dropFact(st.ownerId, factKey);
          }
        }
      }
      let netherPortalRelightSite = null;
      if (dimId === "minecraft:nether" && !knownPortalPos) {
        const refP = st.lastPortalPosByDim[dimId] || (squad.length >= 2 ? getFact(st.ownerId, "portal.nether")?.value : null);
        if (refP) {
          const candOrigins = [];
          for (const dyO of [-1, -2, -3]) {
            for (const dO of [-1, -2]) {
              candOrigins.push({ x: refP.x + dO, y: refP.y + dyO, z: refP.z, axis: "x" });
              candOrigins.push({ x: refP.x, y: refP.y + dyO, z: refP.z + dO, axis: "z" });
            }
          }
          const refLoaded = readId(refP.x, refP.y, refP.z) !== null;
          if (!refLoaded) {
            netherPortalRelightSite = candOrigins[0];
          } else {
            for (const orig of candOrigins) {
              if (portalFrameCells(orig).every(([cx, cy, cz]) => readId(cx, cy, cz) === "minecraft:obsidian")) {
                netherPortalRelightSite = orig;
                break;
              }
            }
          }
        }
      }
      // B-4: Visible-only landmark scan in Nether (rotating 1 bot per 40 ticks, 64 rays x 48 blocks)
      let fortressPos = null, warpedPos = null, bastionPos = null;
      if (dimId === "minecraft:nether") {
        const useBoard = squad.length >= 2;
        if (!st.netherLandmarks) st.netherLandmarks = {};
        const getLm = (k) => (useBoard ? (getFact(st.ownerId, k)?.value || null) : (st.netherLandmarks[k] || null));
        const setLm = (k, v) => {
          if (useBoard) postFact(st.ownerId, k, v, { by: st.id, now });
          else st.netherLandmarks[k] = v;
        };
        const delLm = (k) => {
          if (useBoard) dropFact(st.ownerId, k);
          else delete st.netherLandmarks[k];
        };
        const verifyMap = {
          "fortress.nether": /^(minecraft:)?nether_brick/,
          "warped.nether": /^(minecraft:)?warped_(nylium|stem|wart_block)$/,
          "bastion.nether": /^(minecraft:)?gilded_blackstone$/,
        };
        for (const [k, re] of Object.entries(verifyMap)) {
          const fp = getLm(k);
          if (fp && Math.hypot(fp.x - sp.x, fp.y - sp.y, fp.z - sp.z) <= 16 && readId(fp.x, fp.y, fp.z) !== null) {
            let found = false;
            for (let dx = -3; dx <= 3 && !found; dx++) {
              for (let dy = -3; dy <= 3 && !found; dy++) {
                for (let dz = -3; dz <= 3 && !found; dz++) {
                  const bid = readId(fp.x + dx, fp.y + dy, fp.z + dz);
                  if (bid && re.test(bid)) found = true;
                }
              }
            }
            if (!found) delLm(k);
          }
        }
        // Visible blaze registers fortress.nether at ground below blaze
        if (!getLm("fortress.nether")) {
          const visBlaze = blazes.find((b) => b.visible);
          if (visBlaze) {
            let gy = Math.floor(visBlaze.y);
            for (let d = 0; d <= 12; d++) {
              const bid = readId(Math.floor(visBlaze.x), gy - d, Math.floor(visBlaze.z));
              if (bid && !PASSABLE_RE.test(bid) && !LAVA_RE.test(bid)) { gy = gy - d + 1; break; }
            }
            setLm("fortress.nether", { x: Math.floor(visBlaze.x), y: gy, z: Math.floor(visBlaze.z) });
          }
        }
        // B-4: Split ray fan (16 rays x 36 blocks, 1 slice per 10 ticks, 4 slices = 40 ticks)
        if (!getLm("fortress.nether") || !getLm("warped.nether")) {
          const netherSquad = squad.filter((b) => b.sim?.dimension?.id === "minecraft:nether");
          const slotInNether = netherSquad.indexOf(st);
          const turnKey = `${st.ownerId}:lm`;
          driveBrain4Tick._lmState = driveBrain4Tick._lmState || new Map();
          const lms = driveBrain4Tick._lmState.get(turnKey) || { lastTick: -10, slice: 0, calls: 0 };
          const activeSlot = netherSquad.length > 0 ? (Math.floor(benchTick / 40) % netherSquad.length) : 0;
          if (slotInNether === activeSlot && benchTick - lms.lastTick >= 10) {
            const t0 = Date.now();
            const found = scanRayFanSlice(readId, { x: sp.x, y: sp.y + 1.62, z: sp.z }, lms.slice, { maxDist: 36 });
            const ms = Date.now() - t0;
            lms.lastTick = benchTick;
            lms.calls++;
            if (lms.calls % 200 === 1) {
              try { console.warn(`[LIZE_RAYFAN] ${JSON.stringify({ tick: benchTick, dim: dimId, slice: lms.slice, rays: found.raysCast, maxDist: 36, ms })}`); } catch {}
            }
            lms.slice = (lms.slice + 1) % 4;
            driveBrain4Tick._lmState.set(turnKey, lms);
            if (found.fortress && !getLm("fortress.nether")) setLm("fortress.nether", found.fortress);
            if (found.warped && !getLm("warped.nether")) setLm("warped.nether", found.warped);
            if (found.bastion && !getLm("bastion.nether")) setLm("bastion.nether", found.bastion);
          }
        }
        fortressPos = getLm("fortress.nether");
        warpedPos = getLm("warped.nether");
        bastionPos = getLm("bastion.nether");
      } else if (dimId === "minecraft:overworld") {
        // Overworld split ray fan: visible source lava (underground) & visible gravel (all Y, zero X-ray)
        const owSquad = squad.filter((b) => b.sim?.dimension?.id === "minecraft:overworld");
        const slotOw = owSquad.indexOf(st);
        const turnKey = `${st.ownerId}:ow_lava`;
        driveBrain4Tick._lmState = driveBrain4Tick._lmState || new Map();
        const lms = driveBrain4Tick._lmState.get(turnKey) || { lastTick: -10, slice: 0, calls: 0 };
        const activeSlot = owSquad.length > 0 ? (Math.floor(benchTick / 40) % owSquad.length) : 0;
        if (slotOw === activeSlot && benchTick - lms.lastTick >= 10) {
          const t0 = Date.now();
          const isSrcLava = (lx, ly, lz) => {
            try { return dim.getBlock({ x: lx, y: ly, z: lz })?.permutation?.getState?.("liquid_depth") === 0; } catch { return false; }
          };
          const found = scanRayFanSlice(readId, { x: sp.x, y: sp.y + 1.62, z: sp.z }, lms.slice, {
            maxDist: 36, wantFortress: false, wantWarped: false, wantBastion: false,
            wantLava: sp.y < 0, wantGravel: true, isSourceLava: isSrcLava,
          });
          const ms = Date.now() - t0;
          lms.lastTick = benchTick;
          lms.calls++;
          if (lms.calls % 200 === 1) {
            try { console.warn(`[LIZE_RAYFAN] ${JSON.stringify({ tick: benchTick, dim: dimId, slice: lms.slice, rays: found.raysCast, maxDist: 36, ms, lavaHits: found.lava.length, gravelHits: (found.gravel || []).length })}`); } catch {}
          }
          lms.slice = (lms.slice + 1) % 4;
          driveBrain4Tick._lmState.set(turnKey, lms);
          if (found.lava.length > 0) {
            const cur = getFact(st.ownerId, "lava.overworld")?.value || [];
            const next = [...cur];
            for (const lv of found.lava) {
              if (!next.some((p) => Math.hypot(p.x - lv.x, p.y - lv.y, p.z - lv.z) <= 3)) {
                next.push({ x: lv.x, y: lv.y, z: lv.z });
                if (next.length > 8) next.shift();
              }
            }
            if (next.length !== cur.length) {
              postFact(st.ownerId, "lava.overworld", next, { by: st.id, now });
            }
          }
          if (found.gravel && found.gravel.length > 0) {
            const curG = getFact(st.ownerId, "gravel.overworld")?.value || [];
            const nextG = [...curG];
            for (const gv of found.gravel) {
              if (!nextG.some((p) => Math.hypot(p.x - gv.x, p.y - gv.y, p.z - gv.z) <= 3)) {
                nextG.push({ x: gv.x, y: gv.y, z: gv.z });
                if (nextG.length > 8) nextG.shift();
              }
            }
            if (nextG.length !== curG.length) {
              postFact(st.ownerId, "gravel.overworld", nextG, { by: st.id, now });
            }
          }
        }
      }
      // B-2: Periodically record visible source lava (Overworld, y < 20, every 40 ticks, radius 12, LOS required)
      if (dimId === "minecraft:overworld" && sp.y < 20 && benchTick - (st.lastLavaMemScanTick ?? -40) >= 40) {
        st.lastLavaMemScanTick = benchTick;
        const visHit = findVisibleLavaPour(readId, sp, st.gate, now, { maxRadius: 12 });
        if (visHit?.lavaCell && visHit?.pourCell) {
          let ld = undefined;
          try { ld = dim.getBlock(visHit.lavaCell)?.permutation?.getState?.("liquid_depth"); } catch {}
          if (ld === 0) {
            const usMem = st.runner?.chains?.[4]?.userState;
            if (usMem) {
              usMem.lavaSeen = usMem.lavaSeen || [];
              const lx = Math.floor(visHit.lavaCell.x), ly = Math.floor(visHit.lavaCell.y), lz = Math.floor(visHit.lavaCell.z);
              if (!usMem.lavaSeen.some((p) => Math.hypot(p.x - lx, p.y - ly, p.z - lz) <= 3)) {
                usMem.lavaSeen.push({
                  x: lx, y: ly, z: lz,
                  pour: { x: Math.floor(visHit.pourCell.x), y: Math.floor(visHit.pourCell.y), z: Math.floor(visHit.pourCell.z) },
                  at: now,
                });
                while (usMem.lavaSeen.length > 16) usMem.lavaSeen.shift();
              }
            }
            if (squad.length >= 2) {
              recordTeamLavaSeen(st.ownerId, visHit.lavaCell, { by: st.id, now, pour: visHit.pourCell });
            }
          }
        }
      }
      // B-3: Diagnostic-only obsidian lava visibility log (NEVER used in decision logic)
      const curPickLv = pickaxeTier(invCounts);
      if (dimId === "minecraft:overworld" && curPickLv >= 4 && (invCounts["minecraft:obsidian"] || 0) < 10 && !knownPortalPos
        && (st.goalSpec?.kind === "beat_minecraft" || st.rawGoal === "beat_minecraft")
        && benchTick - (st.lastObsDiagTick || 0) >= 200) {
        st.lastObsDiagTick = benchTick;
        let nearestLavaDist = null, nearestLavaVisible = false, nearestLavaDy = null, nearestLavaSource = null;
        const dirsDiag = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
        for (let r = 1; r <= 24 && nearestLavaDist === null; r++) {
          for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
              if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
              for (let dy = -8; dy <= 8; dy++) {
                const lx = fxB + dx, ly = fyB + dy, lz = fzB + dz;
                if (readId(lx, ly, lz) !== "minecraft:lava") continue;
                const d = Math.hypot(lx + 0.5 - sp.x, ly + 0.5 - sp.y, lz + 0.5 - sp.z);
                if (nearestLavaDist === null || d < nearestLavaDist) {
                  nearestLavaDist = +d.toFixed(1);
                  nearestLavaDy = ly - fyB;
                  try {
                    const ld = dim.getBlock({ x: lx, y: ly, z: lz })?.permutation?.getState?.("liquid_depth");
                    nearestLavaSource = ld === 0;
                  } catch { nearestLavaSource = null; }
                  nearestLavaVisible = dirsDiag.some(([ox, oy, oz]) => {
                    const pid = readId(lx + ox, ly + oy, lz + oz);
                    return pid && PASSABLE_RE.test(pid) && rayClear(readId, sp.x, sp.y + 1.5, sp.z, lx + ox + 0.5, ly + oy + 0.5, lz + oz + 0.5);
                  });
                }
              }
            }
          }
        }
        const usDiag = st.runner?.chains?.[4]?.userState;
        const lavaSeenCount = (usDiag?.lavaSeen?.length || 0) + (squad.length >= 2 ? (getFact(st.ownerId, "lava.seen")?.value?.length || 0) : 0);
        try {
          console.warn(`[LIZE_OBS_DIAG] ${JSON.stringify({ tick: benchTick, bot: st.name, pos: [fxB, fyB, fzB], nearestLavaDist, nearestLavaVisible, nearestLavaDy, nearestLavaSource, lavaSeenCount })}`);
        } catch {}
      }
      const gameMs = (typeof system?.currentTick === "number") ? system.currentTick * 50 : now;
      let maxPeerObsidian = 0;
      const peerObsList = squadObsByOwnerDim.get(`${st.ownerId}:${dimId}`);
      if (peerObsList) {
        for (const entry of peerObsList) {
          if (entry.id !== st.id && entry.obs > maxPeerObsidian) maxPeerObsidian = entry.obs;
        }
      }
      let maxPeerPearlEyes = 0;
      const peerPEList = squadPEByOwnerDim.get(`${st.ownerId}:${dimId}`);
      if (peerPEList) {
        for (const entry of peerPEList) {
          if (entry.id !== st.id && entry.pe > maxPeerPearlEyes) maxPeerPearlEyes = entry.pe;
        }
      }
      // 2-1: Direct lava escape without pathfinding when feet or head is in lava
      const feetInLava = LAVA_RE.test(readId(fxB, fyB, fzB) || "");
      const headInLava = LAVA_RE.test(readId(fxB, fyB + 1, fzB) || "");
      if (feetInLava || headInLava) {
        let escPos = st.lastSafePos ? { x: st.lastSafePos.x + 0.5, y: st.lastSafePos.y, z: st.lastSafePos.z + 0.5 } : null;
        if (!escPos) {
          for (let dy = 1; dy <= 6 && !escPos; dy++) {
            for (const [ox, oz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const below = readId(fxB + ox, fyB + dy - 1, fzB + oz);
              const b0 = readId(fxB + ox, fyB + dy, fzB + oz);
              const b1 = readId(fxB + ox, fyB + dy + 1, fzB + oz);
              if (below && !PASSABLE_RE.test(below) && !LAVA_RE.test(below)
                && (!b0 || PASSABLE_RE.test(b0)) && (!b1 || PASSABLE_RE.test(b1))) {
                escPos = { x: fxB + ox + 0.5, y: fyB + dy, z: fzB + oz + 0.5 };
                break;
              }
            }
          }
        }
        if (escPos) {
          st.phyDest = escPos;
          st.phyJump = true;
          st.phyMv = "LavaEscapeDirect";
          st.phyAt = now;
          try { sim.lookAtLocation?.(escPos); sim.moveToLocation?.(escPos); sim.jump?.(); } catch {}
          setBotLabel(st, "溶岩脱出");
          continue;
        }
      }

      // 2-4: 25-tick drop pickup wait after blaze/enderman kill when no enemy <8m
      const nearThreat8m = (nearestHostile && nearestHostile.dist <= 8) || (nearestCreeper && nearestCreeper.dist <= 8) || (recentAttacker && recentAttacker.dist <= 8);
      if (st.dropWaitUntil && benchTick < st.dropWaitUntil && !nearThreat8m) {
        if (st.dropWaitPos) {
          st.phyDest = { x: st.dropWaitPos.x, y: st.dropWaitPos.y, z: st.dropWaitPos.z };
          st.phyJump = false;
          st.phyMv = "DropWait";
          st.phyAt = now;
          collectNearbyDrops(sim, dim, st.dropWaitPos, 6.0);
        }
        continue;
      }

      // 2-2: 60-tick <2m horizontal stall tracker -> 40-tick allowDig fallback
      if (!st.horizProgressCheck) {
        st.horizProgressCheck = { x: sp.x, z: sp.z, tick: benchTick };
      } else if (Math.hypot(sp.x - st.horizProgressCheck.x, sp.z - st.horizProgressCheck.z) >= 2.0) {
        st.horizProgressCheck = { x: sp.x, z: sp.z, tick: benchTick };
      } else if (benchTick - st.horizProgressCheck.tick >= 60) {
        st.forceDigUntilTick = benchTick + 40;
        st.horizProgressCheck.tick = benchTick;
      }

      // 1-3: Check nearby coal ore only when needing fuel in Overworld
      let hasNearbyCoalOre = undefined;
      if (dimId === "minecraft:overworld" && (invCounts["minecraft:coal"] || 0) + (invCounts["minecraft:charcoal"] || 0) === 0
        && countLogs(invCounts) === 0 && countPlanks(invCounts) < 4) {
        if (!st.coalOreCheckCache || benchTick - st.coalOreCheckCache.tick >= 40) {
          let foundCoal = false;
          for (let dx = -10; dx <= 10 && !foundCoal; dx += 2) {
            for (let dz = -10; dz <= 10 && !foundCoal; dz += 2) {
              for (let dy = -5; dy <= 5; dy++) {
                const bid = readId(fxB + dx, fyB + dy, fzB + dz);
                if (bid === "minecraft:coal_ore" || bid === "minecraft:deepslate_coal_ore") { foundCoal = true; break; }
              }
            }
          }
          st.coalOreCheckCache = { tick: benchTick, val: foundCoal };
        }
        hasNearbyCoalOre = st.coalOreCheckCache.val;
      }
      const isSourceLavaFn = (lx, ly, lz) => {
        try { return dim.getBlock({ x: lx, y: ly, z: lz })?.permutation?.getState?.("liquid_depth") === 0; } catch { return false; }
      };
      const getLiquidDepthFn = (lx, ly, lz) => {
        try { const d = dim.getBlock({ x: lx, y: ly, z: lz })?.permutation?.getState?.("liquid_depth"); return typeof d === "number" ? d : null; } catch { return null; }
      };

      const equippedIds = Object.values(st.equippedArmor || {}).map((it) => it?.typeId).filter(Boolean);
      const act = stepTaskRunner(st.runner, {
        gameMs,
        botIndex: myIdx,
        equippedIds,
        maxPeerObsidian,
        maxPeerPearlEyes,
        knownPortalPos,
        netherPortalRelightSite,
        fortressPos,
        warpedPos,
        bastionPos,
        lastSafePos: st.lastSafePos || null,
        noPathStreak: st.noPathStreak || 0,
        deathRecord: st.deathRecord || null,
        goalSpec: st.goalSpec,
        rawGoal: st.rawGoal,
        invCounts,
        squadInvCounts: squad.length >= 2 ? (squadTotalByOwnerDim.get(`${st.ownerId}:${dimId}`) || null) : null,
        squadRole,
        squadChest: getSquadChest(st.ownerId, dimId),
        pickLowDurability: inspectPickaxeHealth(sim.getComponent?.("minecraft:inventory")?.container).lowDurability,
        botPos: sp,
        readId,
        pickLevel: pickaxeTier(invCounts),
        dimId,
        ownerId: st.ownerId,
        botId: st.id,
        gate: st.gate,
        surfaceY: surfY,
        biomeId: biomeNav.biomeId,
        treelessBiomeDir: biomeNav.treelessBiomeDir,
        xray: !!CONFIG.XRAY_ORE_SCAN,
        squadSize: squad.length,
        squadAnchor: owner?.location || sp,
        ownerPos: owner?.location || null,
        ownerDimId: owner?.dimension?.id || null,
        hpRatio,
        inWater,
        headSubmerged: headW_B,
        inWaterMs: st.inWaterSince ? now - st.inWaterSince : 0,
        submergedMs: st.subSince ? now - st.subSince : 0,
        lastBreakDoneAt: st.lastBreakDoneAt || 0,
        vy: sim.getVelocity?.()?.y ?? 0,
        nearestCreeper,
        nearestHostile,
        ownerThreat,
        recentAttacker,
        minedCount: st.minedCount || 0,
        nearbyEntities,
        bannedCombatEntities: st.bannedCombatEntities,
        combatConstraint: st.goalSpec?.constraint || null,
        blazes,
        endermen,
        nearestHoglin,
        isSourceLava: isSourceLavaFn,
        getLiquidDepth: getLiquidDepthFn,
        hasNearbyCoalOre,
        checkNetherGearLoss: true,
        nowMs: now,
      });
      if (act.noReturn) warnOnceErr("nether.no_return", `no return portal/flint for ${st.name}`);
      if (st.deathRecord && st.deathRecord.dim === dimId) {
        const drD = Math.hypot(st.deathRecord.pos.x - sp.x, st.deathRecord.pos.y - sp.y, st.deathRecord.pos.z - sp.z);
        const drAge = gameMs - (st.deathRecord.atGameMs || 0);
        if (drD <= 2.2 || drAge > 240_000 || drD > 64) st.deathRecord = null;
      }
      if (act.ascendDiag && benchTick - (st.lastAscendDiagTick || 0) >= 100) {
        st.lastAscendDiagTick = benchTick;
        try { console.warn(`[LIZE_ASCEND_DIAG] ${JSON.stringify({ tick: benchTick, bot: st.name, ...act.ascendDiag })}`); } catch {}
      }
      const isEmPatrolZero = dimId === "minecraft:nether" && act.label === "森内巡回" && (st._emDiagRaw || 0) === 0 && benchTick - (st.lastEmDiagZeroTick || 0) >= 200;
      if (dimId === "minecraft:nether" && ((benchTick - (st.lastEmDiagTick || 0) >= 20 && (st._emDiagRaw > 0 || act.label === "エンダーマン狩り")) || isEmPatrolZero)) {
        st.lastEmDiagTick = benchTick;
        if (isEmPatrolZero) st.lastEmDiagZeroTick = benchTick;
        try {
          console.warn(`[LIZE_EM_DIAG] ${JSON.stringify({
            tick: benchTick, bot: st.name, rawCount: st._emDiagRaw || 0, visCount: endermen.length,
            nearestDist: st._emDiagBest?.dist ?? null, nearestDy: st._emDiagBest?.dy ?? null,
            nearestLos: st._emDiagBest?.los ?? null, picked: act.label === "エンダーマン狩り",
          })}`);
        } catch {}
      }

      st.activeChain = act.chain || "";
      if (act.label && act.label !== st.label) {
        setBotLabel(st, act.label);
      }
      if (act.hookEvent) hooks?.emit(act.hookEvent, { id: st.id, act });

      let ownerHpPct = null;
      let ownerDist = null;
      if (owner) {
        try {
          const oh = owner.getComponent?.("minecraft:health");
          if (oh?.effectiveMax > 0) ownerHpPct = oh.currentValue / oh.effectiveMax;
        } catch {}
        if (owner.location && owner.dimension?.id === dimId) {
          ownerDist = Math.hypot(owner.location.x - sp.x, owner.location.y - sp.y, owner.location.z - sp.z);
        }
      }
      const sqChest = getSquadChest(st.ownerId, dimId);
      const homeDist = sqChest ? Math.hypot(sqChest.x - sp.x, sqChest.y - sp.y, sqChest.z - sp.z) : null;
      const headSubmerged = headW_B;
      let timeOfDay;
      try { const t = worldObj?.getTimeOfDay?.(); if (typeof t === "number" && Number.isFinite(t)) timeOfDay = t; } catch {}
      let isRaining;
      try { const w = dim?.getWeather?.(); if (typeof w === "string") isRaining = w === "Rain" || w === "Thunder"; } catch {}
      const exposedToSky = dimId === "minecraft:overworld" ? sp.y >= surfY - 1 : false;
      st.lastObs = {
        timeOfDay,
        isRaining,
        exposedToSky,
        ownerPos: owner?.location ? { x: owner.location.x, y: owner.location.y, z: owner.location.z } : null,
        ownerSleeping: !!owner?.isSleeping,
        ownerHpPct,
        ownerDist,
        hpRatio,
        inWater,
        headSubmerged,
        submergedMs: st.subSince ? now - st.subSince : 0,
        biomeId: biomeNav.biomeId || "",
        visibleHostiles,
        nearestHostile: nearestHostile ? { typeId: nearestHostile.typeId, x: nearestHostile.x, y: nearestHostile.y, z: nearestHostile.z, dist: nearestHostile.dist } : null,
        nearestCreeper: nearestCreeper ? { typeId: nearestCreeper.typeId || "minecraft:creeper", x: nearestCreeper.x, y: nearestCreeper.y, z: nearestCreeper.z, dist: nearestCreeper.dist } : null,
        nearestEnderman,
        invCounts,
        homePos: sqChest ? { x: sqChest.x, y: sqChest.y, z: sqChest.z } : null,
        homeDist,
        dimId,
        sp: { x: sp.x, y: sp.y, z: sp.z },
        nowMs: now,
      };
      hooks?.emit("bot:brain_tick", {
        id: st.id,
        ownerId: st.ownerId,
        name: st.name,
        sim,
        dim,
        dimId,
        sp,
        owner,
        worldObj,
        goalSpec: st.goalSpec,
        label: st.label,
        activeChain: st.activeChain,
        obs: st.lastObs,
        nowMs: now,
      });

      if (!act || act.op === "none" || act.op === "hold") {
        st.phyDest = null;
        if ((!act || act.op === "none") && st.goalSpec && st.goalSpec.kind !== "idle") {
          const prevLbl = st.label || "";
          if (!prevLbl.startsWith("停止:")) setBotLabel(st, `停止:${prevLbl || st.goalSpec.kind}`);
          if (now - (st.lastTaskNoneAt || 0) >= 5000) {
            st.lastTaskNoneAt = now;
            hooks?.emit("task:none", { id: st.id, goal: st.goalSpec.kind || st.rawGoal || "", label: prevLbl, chain: st.activeChain || "", dim, loc: sp });
          }
        }
        continue;
      }

      if (act.op === "done") {
        // Never allow a sub-task completion (e.g. iron/diamond) to prematurely terminate a dragon run
        if (st.goalSpec?.kind === "dragon" && act.goalKind !== "dragon") {
          continue;
        }
        if (st.goalSpec?.kind === "diamond_armor") craftSquadDiamondArmor(sim, squad, mc);
        if (Array.isArray(st.goalQueue) && st.goalQueue.length > 0) {
          const nextSpec = st.goalQueue.shift();
          st.goalSpec = nextSpec;
          st.rawGoal = nextSpec.raw || "";
          st.phyDest = null;
          resetLizeNav(st.lizeNav);
          const us = st.runner?.chains?.[4]?.userState;
          if (us) us.huntKills = 0;
          setBotLabel(st, nextSpec.label || "次工程");
          hooks?.emit("task:changed", { id: st.id, goal: nextSpec, queueLen: st.goalQueue.length });
          continue;
        }
        const canAutoDeliver = !!st.goalSpec && (
          st.goalSpec.deliver ||
          (CONFIG.AUTO_DELIVER_ON_DONE && !["goto", "follow", "dragon", "deliver", "deposit_chest"].includes(st.goalSpec.kind))
        );
        if (canAutoDeliver && owner) {
          st.goalSpec = {
            kind: "deliver",
            originalKind: st.goalSpec.kind,
            targetId: st.goalSpec.targetId || null,
            need: st.goalSpec.need || null,
            raw: st.rawGoal,
          };
          st.phyDest = null;
          resetLizeNav(st.lizeNav);
          hooks?.emit("deliver:start", { id: st.id, name: st.name, goal: st.goalSpec });
          continue;
        }
        hooks?.emit("goal:done", { id: st.id, name: st.name, goal: st.goalSpec, act });
        st.goalSpec = null;
        st.rawGoal = "";
        st.phyDest = null;
        resetLizeNav(st.lizeNav);
        try { sim.stopMoving?.(); } catch {}
        setBotLabel(st, "完了");
        try { owner?.sendMessage?.(`§a[${st.name}] 目標を達成しました (${act.label || "完了"})`); } catch {}
        continue;
      }

      if (act.op === "deliver_to_player") {
        st.phyDest = null;
        resetLizeNav(st.lizeNav);
        let deliveredCount = 0;
        try {
          const cont = sim.getComponent?.("minecraft:inventory")?.container;
          const ownerCont = owner?.getComponent?.("minecraft:inventory")?.container;
          const ItemStack = mc?.ItemStack;
          const dropPos = owner?.location ? { x: owner.location.x, y: owner.location.y + 0.5, z: owner.location.z } : sp;
          if (cont && ItemStack) {
            const picks = selectDeliverableSlots(cont, st.goalSpec);
            for (const p of picks) {
              const stack = new ItemStack(p.typeId, p.take);
              let leftover = stack;
              if (ownerCont) {
                leftover = ownerCont.addItem(stack) || null;
              }
              if (leftover && typeof dim.spawnItem === "function") {
                dim.spawnItem(leftover, dropPos);
              }
              if (p.take >= p.amount) cont.setItem(p.slot, undefined);
              else cont.setItem(p.slot, new ItemStack(p.typeId, p.amount - p.take));
              deliveredCount += p.take;
            }
            const dKind = st.goalSpec?.originalKind || st.goalSpec?.kind;
            if (dKind === "diamond_armor" || dKind === "armor_set") {
              const armorRe = dKind === "diamond_armor"
                ? /^minecraft:diamond_(helmet|chestplate|leggings|boots)$/
                : new RegExp(`^minecraft:${st.goalSpec?.material || "iron"}_(helmet|chestplate|leggings|boots)$`);
              const store = st.equippedArmor;
              if (store) {
                let removedAny = false;
                for (const sl of ["Head", "Chest", "Legs", "Feet"]) {
                  const worn = store[sl];
                  if (worn?.typeId && armorRe.test(worn.typeId)) {
                    const stack = new ItemStack(worn.typeId, 1);
                    let leftover = ownerCont ? (ownerCont.addItem(stack) || null) : stack;
                    if (leftover && typeof dim.spawnItem === "function") dim.spawnItem(leftover, dropPos);
                    store[sl] = null;
                    deliveredCount += 1;
                    removedAny = true;
                  }
                }
                if (removedAny) syncSimArmorDefense(sim, store, mc);
              }
            }
          }
        } catch {}
        hooks?.emit("deliver:done", { id: st.id, ownerId: st.ownerId, name: st.name, count: deliveredCount, goal: st.goalSpec, dim, loc: sp });
        st.goalSpec = null;
        st.rawGoal = "";
        try { sim.stopMoving?.(); } catch {}
        setBotLabel(st, "手渡し完了");
        try {
          owner?.sendMessage?.(
            deliveredCount > 0
              ? `§a[${st.name}] アイテム（計${deliveredCount}個）をお届けしました！`
              : `§a[${st.name}] お届け完了しました。`
          );
        } catch {}
        continue;
      }

      if (act.op === "deliver_to_bot" && act.targetId) {
        st.phyDest = null;
        const targetSt = bots.get(act.targetId);
        if (targetSt && targetSt.deadAtTick == null && validSim(targetSt.sim) && targetSt.sim.dimension?.id === dimId) {
          const tsp = targetSt.sim.location;
          if (tsp && Math.hypot(tsp.x - sp.x, tsp.y - sp.y, tsp.z - sp.z) <= 3.0) {
            const wantSet = new Set(Array.isArray(act.items) ? act.items : []);
            let movedTotal = 0;
            const movedItems = {};
            try {
              const srcCont = sim.getComponent?.("minecraft:inventory")?.container;
              const dstCont = targetSt.sim.getComponent?.("minecraft:inventory")?.container;
              if (srcCont && dstCont) {
                for (let i = 0; i < srcCont.size; i++) {
                  const it = srcCont.getItem(i);
                  if (!it?.typeId || (wantSet.size > 0 && !wantSet.has(it.typeId))) continue;
                  const amt = it.amount || 1;
                  const stackToSend = mc?.ItemStack ? new mc.ItemStack(it.typeId, amt) : { typeId: it.typeId, amount: amt };
                  const rem = addItemStacked(dstCont, stackToSend, mc);
                  const leftAmt = rem && typeof rem.amount === "number" ? rem.amount : (rem ? amt : 0);
                  const moved = Math.max(0, amt - leftAmt);
                  if (moved > 0) {
                    movedTotal += moved;
                    movedItems[it.typeId] = (movedItems[it.typeId] || 0) + moved;
                    if (moved >= amt) srcCont.setItem(i, undefined);
                    else srcCont.setItem(i, mc?.ItemStack ? new mc.ItemStack(it.typeId, amt - moved) : { typeId: it.typeId, amount: amt - moved });
                  }
                  if (leftAmt > 0) break; // target inventory full
                }
              }
            } catch (err) { warnOnceErr("deliver_to_bot", err); }
            if (movedTotal > 0) {
              hooks?.emit("deliver:bot", { from: st.id, to: targetSt.id, items: movedItems, total: movedTotal });
            }
          }
        }
        continue;
      }

      if (act.op === "place_squad_chest" && act.place) {
        st.phyDest = null;
        try {
          const b = dim.getBlock(act.place);
          if (b && PASSABLE_RE.test(b.typeId || "")) {
            b.setType("minecraft:chest");
            const cont = sim.getComponent?.("minecraft:inventory")?.container;
            const ItemStack = mc?.ItemStack;
            if (cont && ItemStack) {
              for (let i = 0; i < cont.size; i++) {
                const it = cont.getItem(i);
                if (it?.typeId === "minecraft:chest") {
                  if ((it.amount || 1) > 1) cont.setItem(i, new ItemStack("minecraft:chest", it.amount - 1));
                  else cont.setItem(i, undefined);
                  break;
                }
              }
            }
            setSquadChest(st.ownerId, dimId, act.place, now);
            hooks?.emit("chest:registered", { id: st.id, ownerId: st.ownerId, pos: act.place, dim });
          }
        } catch {}
        continue;
      }

      if (act.op === "deposit_chest" && act.chestPos) {
        st.phyDest = null;
        let deposited = 0;
        try {
          const cb = dim.getBlock(act.chestPos);
          const chestCont = cb?.getComponent?.("minecraft:inventory")?.container;
          const cont = sim.getComponent?.("minecraft:inventory")?.container;
          const ItemStack = mc?.ItemStack;
          if (chestCont && cont && ItemStack) {
            const picks = selectChestDepositSlots(cont, st.goalSpec);
            for (const p of picks) {
              const rem = chestCont.addItem(new ItemStack(p.typeId, p.take));
              const put = p.take - (rem?.amount || 0);
              if (put > 0) {
                deposited += put;
                if (put >= p.amount) cont.setItem(p.slot, undefined);
                else cont.setItem(p.slot, new ItemStack(p.typeId, p.amount - put));
              }
            }
            const chestCounts = {};
            for (let i = 0; i < chestCont.size; i++) {
              const ci = chestCont.getItem(i);
              if (ci?.typeId) chestCounts[ci.typeId] = (chestCounts[ci.typeId] || 0) + (ci.amount || 1);
            }
            recordSquadChestContents(st.ownerId, dimId, chestCounts, now);
          }
        } catch {}
        hooks?.emit("chest:deposited", { id: st.id, ownerId: st.ownerId, name: st.name, count: deposited, dim, loc: act.chestPos || sp });
        if (st.goalSpec?.kind === "deposit_chest") {
          st.goalSpec = null;
          st.rawGoal = "";
          resetLizeNav(st.lizeNav);
          try { sim.stopMoving?.(); } catch {}
          setBotLabel(st, "格納完了");
          try { owner?.sendMessage?.(`§a[${st.name}] 共有チェストへ${deposited}個のアイテムを格納しました。`); } catch {}
        }
        continue;
      }

      if (act.op === "craft_catalog" && act.targetId && act.recipe) {
        st.phyDest = null;
        if (applyCatalogRecipe(sim, act.targetId, act.recipe, mc)) {
          st.craftFails = 0;
          hooks?.emit("craft:done", { id: st.id, recipe: act.targetId, dim, loc: sp });
        } else {
          st.craftFails = (st.craftFails || 0) + 1;
          if (st.craftFails >= 3) st.craftFails = 0;
        }
        continue;
      }

      if (act.op === "craft" || act.op === "smelt_iron") {
        const rec = act.op === "smelt_iron" ? "smelt_iron" : act.recipe;
        st.phyDest = null;
        if (applyCraftRecipe(sim, rec, mc)) {
          st.craftFails = 0;
          hooks?.emit("craft:done", { id: st.id, recipe: rec, dim, loc: sp });
        } else {
          st.craftFails = (st.craftFails || 0) + 1;
          if (st.craftFails >= 3) {
            if (CONFIG.DEBUG_LOG) console.warn(`[LIZE] craft/smelt failed x${st.craftFails}: ${rec}`);
            st.craftFails = 0;
          }
        }
        continue;
      }

      if (act.op === "eat" && act.item) {
        st.phyDest = null;
        if (now - (st.lastEatAt || 0) >= 1500) {
          try {
            const cont = sim.getComponent?.("minecraft:inventory")?.container;
            const ItemStack = mc?.ItemStack;
            if (cont && ItemStack) {
              for (let i = 0; i < cont.size; i++) {
                const it = cont.getItem(i);
                if (it?.typeId === act.item) {
                  if ((it.amount || 1) > 1) cont.setItem(i, new ItemStack(it.typeId, it.amount - 1));
                  else cont.setItem(i, undefined);
                  const h = sim.getComponent?.("minecraft:health");
                  if (h && typeof h.setCurrentValue === "function") {
                    const nextHp = Math.min(h.effectiveMax || 20, (h.currentValue || 0) + foodHealAmount(act.item));
                    h.setCurrentValue(nextHp);
                  }
                  st.lastEatAt = now;
                  hooks?.emit("bot:ate", { id: st.id, item: act.item, dim, loc: sp });
                  break;
                }
              }
            }
          } catch {}
        }
        continue;
      }

      if (act.op === "attack" && (act.entity || act.entityId)) {
        const target = act.entity || nearbyEntities.find((e) => e?.id === act.entityId) || null;
        if (target) {
          const tId = target.id || act.entityId;
          const tType = String(target.typeId || "");
          const tHp = target.getComponent?.("minecraft:health")?.currentValue ?? null;
          const tLoc = target.location || act.targetPos;
          const isFloating = tType === "minecraft:blaze" || tType === "minecraft:ghast" || tType === "minecraft:phantom";
          const dH = tLoc ? Math.hypot(tLoc.x - sp.x, tLoc.z - sp.z) : 0;
          const dY = tLoc ? ((tLoc.y ?? sp.y) - sp.y) : 0;
          const d3 = tLoc ? Math.hypot(tLoc.x - sp.x, dY, tLoc.z - sp.z) : 0;
          const trackDist = isFloating ? dH : d3;
          if (!st.combatTrack || st.combatTrack.entityId !== tId) {
            st.combatTrack = { entityId: tId, bestDist: trackDist, lastHp: tHp, lastProgressAt: now };
          } else {
            const hpDropped = tHp !== null && st.combatTrack.lastHp !== null && tHp < st.combatTrack.lastHp - 0.1;
            if (hpDropped || trackDist < st.combatTrack.bestDist - 0.8) {
              if (tHp !== null) st.combatTrack.lastHp = tHp;
              st.combatTrack.bestDist = Math.min(st.combatTrack.bestDist, trackDist);
              st.combatTrack.lastProgressAt = now;
            } else if (now - st.combatTrack.lastProgressAt >= 6000) {
              st.bannedCombatEntities.set(tId, now + 20000);
              st.combatTrack = null;
              st.phyDest = null;
              continue;
            }
          }
          const wId = equipBestWeaponInHotbar(sim);
          if (wId) st.displayToolId = wId;
          const canSwing = !(st.lastAttackTargetId === tId && benchTick - (st.lastAttackTick || 0) < 10);
          let atkRet = null;
          const onGround = !!sim.isOnGround;
          try {
            sim.lookAtEntity?.(target);
            if (canSwing) {
              atkRet = sim.attackEntity?.(target);
              st.lastAttackTargetId = tId;
              st.lastAttackTick = benchTick;
            }
          } catch {}
          if (canSwing && (tType === "minecraft:blaze" || tType === "minecraft:enderman")) {
            const swingTick = system?.currentTick ?? 0;
            const logSwing = (hpAfter) => {
              try {
                console.warn(`[LIZE_SWING] ${JSON.stringify({
                  tick: swingTick, bot: st.name, target: tType,
                  d3: +d3.toFixed(2), dH: +dH.toFixed(2), dY: +dY.toFixed(2),
                  ret: atkRet ?? null, hpBefore: tHp, hpAfter, onGround, jumped: false,
                })}`);
              } catch {}
            };
            if (typeof system?.runTimeout === "function") {
              system.runTimeout(() => {
                let hpAfter = null;
                try { hpAfter = target?.isValid ? (target.getComponent?.("minecraft:health")?.currentValue ?? null) : 0; } catch {}
                logSwing(hpAfter);
                if (hpAfter === 0 || (hpAfter !== null && hpAfter <= 0)) {
                  st.dropWaitUntil = (system?.currentTick ?? swingTick) + 25;
                  st.dropWaitPos = tLoc || sp;
                }
              }, 2);
            } else {
              logSwing(null);
            }
          }
          if (String(target.typeId || "") === "minecraft:enderman") {
            if (!st.provokedIds) st.provokedIds = new Map();
            st.provokedIds.set(tId, now + 30_000);
          }
          st.lastAttackAt = now;
          try { ensureEmptyIdleSlot(sim, sim.getComponent?.("minecraft:inventory")?.container); } catch {}
          const strafe = computeCombatStrafeTarget(sp, target.location || act.targetPos, now);
          if (strafe?.dest) {
            st.phyDest = strafe.dest;
            st.phyJump = !!strafe.jump;
            st.phyMv = "CombatStrafe";
            st.phyAt = now;
          } else {
            st.phyDest = null;
          }
        } else {
          st.phyDest = null;
        }
        continue;
      }

      if (act.op === "scoop_water" && act.cell) {
        st.phyDest = null;
        if (st.pendingPourCheck) continue;
        try {
          const cont = sim.getComponent?.("minecraft:inventory")?.container;
          const b = dim.getBlock(act.cell);
          if (cont && b && b.typeId === "minecraft:water" && consumeOneItem(cont, "minecraft:bucket", mc)) {
            b.setType("minecraft:air");
            if (mc?.ItemStack) addItemStacked(cont, new mc.ItemStack("minecraft:water_bucket", 1), mc);
          }
        } catch {
          if (st.gate) banTargetCell(st.gate, act.cell, "scoop_failed", now);
        }
        continue;
      }

      if (act.op === "pour_water" && act.cell) {
        st.phyDest = null;
        if (st.pendingPourCheck) continue;
        try {
          let lavaTypeId = null;
          let liquidDepth = undefined;
          if (act.lavaCell) {
            const lb = dim.getBlock(act.lavaCell);
            lavaTypeId = lb?.typeId || null;
            try { liquidDepth = lb?.permutation?.getState?.("liquid_depth"); } catch {}
            if (typeof liquidDepth === "number" && liquidDepth !== 0) {
              if ((st.lavaSkipDiagCount || 0) < 20) {
                st.lavaSkipDiagCount = (st.lavaSkipDiagCount || 0) + 1;
                try {
                  console.warn(`[LIZE_LAVA_SKIP] ${JSON.stringify({ tick: benchTick, bot: st.name, lavaCell: [act.lavaCell.x, act.lavaCell.y, act.lavaCell.z], liquidDepth })}`);
                } catch {}
              }
              if (st.gate) banTargetCell(st.gate, act.lavaCell, "lava_not_source", now);
              continue;
            }
          }
          const pourRel = act.lavaCell ? (act.cell.y > act.lavaCell.y ? "above" : "side") : "unknown";
          const cont = sim.getComponent?.("minecraft:inventory")?.container;
          const b = dim.getBlock(act.cell);
          if (cont && b && PASSABLE_RE.test(b.typeId || "") && consumeOneItem(cont, "minecraft:water_bucket", mc)) {
            b.setType("minecraft:water");
            if (mc?.ItemStack) addItemStacked(cont, new mc.ItemStack("minecraft:bucket", 1), mc);
            const dirs6 = [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
            const madeObsNow = dirs6.some(([ox, oy, oz]) => readId(act.cell.x + ox, act.cell.y + oy, act.cell.z + oz) === "minecraft:obsidian")
              || (act.lavaCell && readId(act.lavaCell.x, act.lavaCell.y, act.lavaCell.z) === "minecraft:obsidian");
            if (!madeObsNow) {
              const hasAdjLava = dirs6.some(([ox, oy, oz]) => readId(act.cell.x + ox, act.cell.y + oy, act.cell.z + oz) === "minecraft:lava")
                || (act.lavaCell && readId(act.lavaCell.x, act.lavaCell.y, act.lavaCell.z) === "minecraft:lava");
              if (hasAdjLava) {
                st.pendingPourCheck = { cell: act.cell, lavaCell: act.lavaCell || null, lavaTypeId, liquidDepth: liquidDepth ?? null, pourRel, tick: benchTick, at: now };
              } else if (st.gate) {
                banTargetCell(st.gate, act.cell, "pour_no_obsidian", now);
                if (act.lavaCell) banTargetCell(st.gate, act.lavaCell, "pour_no_obsidian", now);
              }
            }
          } else if (st.gate) {
            banTargetCell(st.gate, act.cell, "pour_invalid", now);
            if (act.lavaCell) banTargetCell(st.gate, act.lavaCell, "pour_invalid", now);
          }
        } catch {
          if (st.gate) banTargetCell(st.gate, act.cell, "pour_failed", now);
          if (act.lavaCell && st.gate) banTargetCell(st.gate, act.lavaCell, "pour_failed", now);
        }
        continue;
      }

      if (act.op === "build_portal" && act.pos) {
        st.phyDest = null;
        const px = Math.floor(act.pos.x), py = Math.floor(act.pos.y), pz = Math.floor(act.pos.z);
        const frame = portalFrameCells({ x: px, y: py, z: pz });
        const inner = portalInnerCells({ x: px, y: py, z: pz });
        const resetPortalSite = (reason) => {
          const us = st.runner?.chains?.find((c) => c?.userState)?.userState;
          if (us) {
            us.portalSite = null;
            if (!act.relightOnly) {
              us.portalSiteBans = (us.portalSiteBans || []).filter((b) => b && b.until > now);
              us.portalSiteBans.push({ x: px, y: py, z: pz, until: now + 60_000 });
              if (us.portalSiteBans.length > 8) us.portalSiteBans.shift();
            }
          }
          st.portalWatch = null;
          warnOnceErr("build_portal.reset_site", `${reason} at ${px},${py},${pz}`);
        };
        const sig = [...frame, ...inner].map(([x, y, z]) => readId(x, y, z) || "").join("|");
        const siteKey = `${px},${py},${pz}`;
        if (!st.portalWatch || st.portalWatch.siteKey !== siteKey || st.portalWatch.sig !== sig) {
          st.portalWatch = { siteKey, sig, at: now };
        } else if (now - st.portalWatch.at >= 30000) {
          resetPortalSite("stall_30s");
          continue;
        }
        if (inner.some(([ix, iy, iz]) => { const id = readId(ix, iy, iz); return !!(id && (WATER_RE.test(id) || LAVA_RE.test(id))); })) {
          resetPortalSite("inner_fluid");
          continue;
        }
        const isZAxis = act.pos?.axis === "z";
        const standCands = (isZAxis
          ? [{ x: px - 2, y: py, z: pz + 1 }, { x: px + 2, y: py, z: pz + 1 }]
          : [{ x: px + 1, y: py, z: pz - 2 }, { x: px + 1, y: py, z: pz + 2 }]
        ).filter((c) => isStandable(readId, c));
        if (standCands.length === 0) {
          resetPortalSite("no_stand_spot");
          continue;
        }
        const stand = standCands.length === 1 ? standCands[0]
          : (Math.hypot(standCands[0].x + 0.5 - sp.x, standCands[0].z + 0.5 - sp.z) <= Math.hypot(standCands[1].x + 0.5 - sp.x, standCands[1].z + 0.5 - sp.z) ? standCands[0] : standCands[1]);
        if (Math.floor(sp.x) !== stand.x || Math.floor(sp.y) !== stand.y || Math.floor(sp.z) !== stand.z) {
          const gP = GoalBlock(stand.x, stand.y, stand.z);
          const stepP = tickLizeNav(st.lizeNav, gP, { readId, botPos: sp, pickLevel: pickaxeTier(invCounts), allowDig: true, allowPlace: true, isBanned: (pt) => isTargetBanned(st.gate, pt, now), ownerId: st.ownerId, dimId, botId: st.id, nowMs: now });
          if (stepP.act === "break" && stepP.cell) {
            executeLosBreak(st, stepP.cell);
          } else if (stepP.act === "move" && stepP.dest) {
            st.phyDest = { ...stepP.dest }; st.phyJump = !!stepP.jump; st.phyMv = stepP.mv || ""; st.phyAt = now;
          }
          continue;
        }
        try {
          const cont = sim.getComponent?.("minecraft:inventory")?.container;
          const missingFrame = frame.filter(([x, y, z]) => readId(x, y, z) !== "minecraft:obsidian").length;
          if (!cont || (invCounts["minecraft:obsidian"] || 0) >= missingFrame) {
            let blocked = false;
            for (const [fxB, fyB, fzB] of frame) {
              const curId = readId(fxB, fyB, fzB);
              if (curId === "minecraft:obsidian") {
                if (st.gate) banTargetCell(st.gate, { x: fxB, y: fyB, z: fzB }, "portal_frame", now);
                continue;
              }
              if (!curId) { blocked = true; break; }
              if (!PASSABLE_RE.test(curId) && !WATER_RE.test(curId) && !LAVA_RE.test(curId)) {
                executeLosBreak(st, { x: fxB, y: fyB, z: fzB, typeId: curId });
                blocked = true;
                break;
              }
            }
            if (!blocked) {
              for (const [ix, iy, iz] of inner) {
                const curId = readId(ix, iy, iz);
                if (!curId) { blocked = true; break; }
                if (curId !== "minecraft:air" && curId !== "minecraft:portal") {
                  executeLosBreak(st, { x: ix, y: iy, z: iz, typeId: curId });
                  blocked = true;
                  break;
                }
              }
            }
            if (!blocked) {
              for (const [fxB, fyB, fzB] of frame) {
                if (readId(fxB, fyB, fzB) === "minecraft:obsidian") continue;
                if (!cont || consumeOneItem(cont, "minecraft:obsidian", mc)) {
                  dim.getBlock({ x: fxB, y: fyB, z: fzB })?.setType?.("minecraft:obsidian");
                  if (st.gate) banTargetCell(st.gate, { x: fxB, y: fyB, z: fzB }, "portal_frame", now);
                }
              }
            }
            if (!blocked && frame.every(([x, y, z]) => readId(x, y, z) === "minecraft:obsidian")) {
              if (!cont || (invCounts["minecraft:flint_and_steel"] || 0) >= 1) {
                const pPos = isZAxis ? { x: px, y: py + 1, z: pz + 1 } : { x: px + 1, y: py + 1, z: pz };
                dim.getBlock(pPos)?.setType?.("minecraft:portal");
                const readBack = readId(pPos.x, pPos.y, pPos.z);
                if (readBack === "minecraft:portal") {
                  if (cont) consumeOneItem(cont, "minecraft:flint_and_steel", mc);
                  st.knownPortalPosByDim = st.knownPortalPosByDim || {};
                  st.knownPortalPosByDim[dimId] = pPos;
                  st.lastPortalPosByDim = st.lastPortalPosByDim || {};
                  st.lastPortalPosByDim[dimId] = pPos;
                  const pFactKey = dimId === "minecraft:nether" ? "portal.nether" : "portal.overworld";
                  if (squad.length >= 2) {
                    postFact(st.ownerId, pFactKey, pPos, { by: st.id, now: gameMs });
                    if (dimId === "minecraft:overworld") {
                      releaseJob(st.ownerId, "portal.overworld", st.id, { done: true, reason: "portal_lit", now: gameMs });
                    }
                  }
                  if (missingFrame === 0 || act.relightOnly || dimId === "minecraft:nether") {
                    hooks?.emit("portal:relit", { id: st.id, dimId, pos: pPos });
                  }
                } else {
                  warnOnceErr("build_portal.verify", `expected minecraft:portal at ${pPos.x},${pPos.y},${pPos.z}, got ${readBack}`);
                  hooks?.emit("portal:verify_failed", { id: st.id, pos: pPos, readBack });
                }
              }
            }
          }
        } catch (err) { warnOnceErr("build_portal", err); }
        continue;
      }

      if (act.op === "place_block" && act.place && act.item) {
        st.phyDest = null;
        try {
          const b = dim.getBlock(act.place);
          const bid = b?.typeId || "";
          if (b && (LAVA_RE.test(bid) || WATER_RE.test(bid) || PASSABLE_RE.test(bid) || b.isWaterlogged === true)) {
            const cont = sim.getComponent?.("minecraft:inventory")?.container;
            if (!cont || consumeOneItem(cont, act.item, mc)) {
              b.setType(act.item);
              if (act.reason === "plug_lava") {
                hooks?.emit("lava:plug", { id: st.id, pos: act.place, item: act.item });
              }
            }
          }
          const afterId = dim.getBlock(act.place)?.typeId || "";
          if (afterId !== act.item && st.gate) {
            banTargetCell(st.gate, act.place, "place_failed", now);
          }
        } catch {
          if (st.gate) banTargetCell(st.gate, act.place, "place_failed", now);
        }
        continue;
      }

      if ((act.op === "place_pillar" || act.op === "place_torch") && act.place && act.item) {
        st.phyDest = null;
        try {
          if (act.op === "place_pillar" && sim.isOnGround === true) sim.jump?.();
          const b = dim.getBlock(act.place);
          if (b && PASSABLE_RE.test(b.typeId || "")) b.setType(act.item);
          if (act.op === "place_pillar" && st.runner?.activeChain?.userState?.pillarState) {
            st.runner.activeChain.userState.pillarState.placedBlocks.push({ ...act.place, item: act.item });
          }
        } catch {}
        continue;
      }

      if (act.op === "flint_gravel_cycle") {
        st.phyDest = null;
        try {
          const cont = sim.getComponent?.("minecraft:inventory")?.container;
          let placedCell = null;
          for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const cx = fxB + ox, cy = fyB, cz = fzB + oz;
            const cur = readId(cx, cy, cz);
            const below = readId(cx, cy - 1, cz);
            if (cur && PASSABLE_RE.test(cur) && !WATER_RE.test(cur) && !LAVA_RE.test(cur)
              && below && !PASSABLE_RE.test(below) && !WATER_RE.test(below) && !LAVA_RE.test(below)) {
              const b = dim.getBlock({ x: cx, y: cy, z: cz });
              if (b && (!cont || consumeOneItem(cont, "minecraft:gravel", mc))) {
                b.setType("minecraft:gravel");
                placedCell = { x: cx, y: cy, z: cz };
                break;
              }
            }
          }
          if (placedCell) {
            executeLosBreak(st, placedCell, { collectPurpose: true, allowBareHand: true });
            const usF = st.runner?.chains?.[4]?.userState;
            if (usF) usF.flintGravelTries = (usF.flintGravelTries || 0) + 1;
          }
        } catch {}
        continue;
      }

      if (act.op === "break" && act.cell) {
        st.phyDest = null;
        st.phyMv = "";
        if (executeLosBreak(st, act.cell, { allowUnderfoot: !!act.allowUnderfoot, ore: act.ore, allowBareHand: !!act.allowBareHand, ignoreFluidGuard: !!act.ignoreFluidGuard, ascendLabel: act.label })) continue;
        // Not in reach/LOS -> path toward block physically via LIZE
        const g = GoalNear(act.cell.x, act.cell.y, act.cell.z, 2);
        const step = tickLizeNav(st.lizeNav, g, { readId, botPos: sp, pickLevel: pickaxeTier(invCounts), allowDig: true, allowPlace: false, isBanned: (pt) => isTargetBanned(st.gate, pt, now), ownerId: st.ownerId, dimId, botId: st.id, nowMs: now });
        if (step.act === "move" && step.dest) { st.phyDest = { ...step.dest }; st.phyJump = !!step.jump; st.phyMv = step.mv || ""; st.phyAt = now; }
        else if (step.act === "break" && step.cell) executeLosBreak(st, step.cell);
        continue;
      }

      if (act.op === "goal" && act.goal) {
        if (act.enterPortalCell) {
          const ep = act.enterPortalCell;
          const dH = Math.hypot(ep.x + 0.5 - sp.x, ep.z + 0.5 - sp.z);
          const dY = Math.abs(ep.y - sp.y);
          if (dH <= 2.5 && dY <= 2) {
            const dest = { x: ep.x + 0.5, y: ep.y, z: ep.z + 0.5 };
            st.phyDest = dest;
            st.phyJump = ep.y > sp.y + 0.3;
            st.phyMv = "PortalDirect";
            st.phyAt = now;
            try { sim.lookAtLocation?.(dest); sim.moveToLocation?.(dest); } catch {}
            if (benchTick - (st.lastPortalEnterLogTick || 0) >= 20) {
              st.lastPortalEnterLogTick = benchTick;
              try {
                console.warn(`[LIZE_PORTAL_ENTER] ${JSON.stringify({
                  tick: benchTick, bot: st.name, cell: [ep.x, ep.y, ep.z],
                  typeId: readId(ep.x, ep.y, ep.z), dist: +dH.toFixed(2), result: "direct_move",
                })}`);
              } catch {}
            }
            continue;
          }
        }
        if (act.reason === "approach_lava" && act.targetCell) {
          const lKey = `${act.targetCell.x},${act.targetCell.y},${act.targetCell.z}`;
          const lDist = Math.hypot(act.targetCell.x + 0.5 - sp.x, act.targetCell.y + 0.5 - sp.y, act.targetCell.z + 0.5 - sp.z);
          if (!st.lavaApproachTrack || st.lavaApproachTrack.key !== lKey) {
            st.lavaApproachTrack = { key: lKey, bestDist: lDist, lastProgressAt: now };
          } else if (lDist < st.lavaApproachTrack.bestDist - 0.8) {
            st.lavaApproachTrack.bestDist = lDist;
            st.lavaApproachTrack.lastProgressAt = now;
          } else if (now - st.lavaApproachTrack.lastProgressAt >= 15000) {
            if (st.gate) {
              banTargetCell(st.gate, act.targetCell, "lava_approach_15s", now);
              if (act.lavaCell) banTargetCell(st.gate, act.lavaCell, "lava_approach_15s", now);
            }
            st.lavaApproachTrack = null;
            st.phyDest = null;
            resetLizeNav(st.lizeNav);
            continue;
          }
        } else {
          st.lavaApproachTrack = null;
        }
        if (act.reason === "combat_approach" && act.targetEntityId) {
          const tId = act.targetEntityId;
          const tDist = Math.hypot((act.goal.x ?? sp.x) - sp.x, (act.goal.y ?? sp.y) - sp.y, (act.goal.z ?? sp.z) - sp.z);
          if (!st.combatTrack || st.combatTrack.entityId !== tId) {
            st.combatTrack = { entityId: tId, bestDist: tDist, lastHp: null, lastProgressAt: now };
          } else if (tDist < st.combatTrack.bestDist - 0.8) {
            st.combatTrack.bestDist = tDist;
            st.combatTrack.lastProgressAt = now;
          } else if (now - st.combatTrack.lastProgressAt >= 6000) {
            st.bannedCombatEntities.set(tId, now + 20000);
            st.combatTrack = null;
            st.phyDest = null;
            resetLizeNav(st.lizeNav);
            continue;
          }
        }
        if (now < (st.replanBackoffUntil || 0) && !(st.lizeNav?.path?.length > 0)) {
          continue;
        }
        const effAllowDig = (act.allowDig !== false) || (benchTick < (st.forceDigUntilTick || 0));
        st.lastGoal = act.goal;
        st.lastGoalOpts = { allowDig: effAllowDig, allowPlace: !!act.allowPlace };
        const step = tickLizeNav(st.lizeNav, act.goal, {
          readId,
          botPos: sp,
          pickLevel: pickaxeTier(invCounts),
          allowDig: effAllowDig,
          allowPlace: !!act.allowPlace,
          scaffoldItem: pickScaffoldBlockId(invCounts),
          isBanned: (pt) => isTargetBanned(st.gate, pt, now),
          ownerId: st.ownerId,
          dimId,
          botId: st.id,
          nowMs: now,
        });
        if (step.act === "move" && step.dest) {
          st.noPathStreak = 0;
          st.phyDest = { ...step.dest };
          st.phyJump = !!step.jump;
          st.phyMv = step.mv || "";
          st.phyAt = now;
        } else if (step.act === "break" && step.cell) {
          st.phyDest = null;
          if (!executeLosBreak(st, step.cell)) {
            banTargetCell(st.gate, step.cell, "lize_break_fail", now);
            resetLizeNav(st.lizeNav);
          }
        } else if (step.act === "place" && step.place && step.item) {
          st.phyDest = null;
          try {
            if (step.mv === "Pillar" && sim.isOnGround === true) sim.jump?.();
            const blk = dim.getBlock(step.place);
            if (blk && PASSABLE_RE.test(blk.typeId || "")) blk.setType(step.item);
          } catch {}
        } else if (step.act === "arrived" && act.reason === "wood_frontier" && act.targetCell) {
          st.phyDest = null;
          markMentalBlocked(st.ownerId, dimId, act.targetCell.x, act.targetCell.y, act.targetCell.z, now);
          const us = st.runner?.chains?.[4]?.userState;
          if (us) {
            us.woodFrontierCount = (us.woodFrontierCount || 0) + 1;
            if (us.woodFrontierCount % 3 === 0) us.woodExploreUntil = now + 8000;
          }
        } else if (step.act === "failed") {
          st.phyDest = null;
          st.replanBackoffUntil = now + 1500;
          if (act.targetEntityId && st.bannedCombatEntities) {
            st.bannedCombatEntities.set(act.targetEntityId, now + 10000);
          }
          if (step.reason === "no_path") st.noPathStreak = (st.noPathStreak || 0) + 1;
          hooks?.emit("stuck:replan", { id: st.id, reason: step.reason, goal: act.goal });
          const us = st.runner?.chains?.[4]?.userState;
          if (act.reason === "squad_mine_spread" && us) {
            us.mineStartFails = (us.mineStartFails || 0) + 1;
            if (us.mineStartFails >= 2) us.mineStartReached = true;
            else {
              const ang = (us.exploreAngle || 0) + us.mineStartFails * 1.57;
              us.mineStartPos = { x: Math.floor(sp.x + Math.cos(ang) * 10) + 0.5, y: Math.floor(sp.y), z: Math.floor(sp.z + Math.sin(ang) * 10) + 0.5 };
            }
          }
          if (act.targetCell) banTargetCell(st.gate, act.targetCell, "goal_failed", now, !!act.banCol);
          if (act.lavaCell) banTargetCell(st.gate, act.lavaCell, "goal_failed", now);
          if (step.cell) banTargetCell(st.gate, step.cell, step.reason || "break_stall", now, !!act.banCol);
          if (us) {
            us.exploreAngle = ((us.exploreAngle || 0) + 1.57) % (Math.PI * 2);
            us.woodExploreGoal = null;
            us.biomeNavGoal = null;
            if (act.reason === "biome_nav") us.biomeNavBlockedUntil = now + 10000;
            if (us.oreState) {
              us.oreState.lastBrokenOre = null;
              us.oreState._xrayHit = null;
              us.oreState.dirIdx = ((us.oreState.dirIdx || 0) + 1) % 4;
            }
          }
        }
      }
    }
    } catch (err) { warnOnceErr("driveBrain4Tick", err); }
  }

  function listStatus(ownerId = null) {
    const out = [];
    for (const st of bots.values()) {
      if (ownerId && st.ownerId !== ownerId) continue;
      const pos = validSim(st.sim) ? st.sim.location : null;
      out.push({
        name: st.name,
        label: st.label,
        role: formatRoleLabel(st.role),
        chain: st.activeChain,
        goal: st.rawGoal || "-",
        pos: pos ? `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}` : "offline",
      });
    }
    return out;
  }

  function emitVisual1Tick() {
    try {
    const now = Date.now();
    for (const [id, st] of [...bots.entries()]) {
      if (st.deadAtTick != null) continue;
      if (isDeadSim(st.sim)) { cleanupDeadBot(id, "death", { cause: st.lastHurt?.cause || null, attacker: st.lastHurt?.attacker || null }); continue; }
      if (!validSim(st.sim)) { cleanupDeadBot(id, "invalid"); continue; }
      hooks?.emit("bot:visual_tick", {
        id: st.id,
        st,
        sim: st.sim,
        dim: st.sim.dimension,
        sp: st.sim.location,
        activeBreak: !!st.activeBreak,
        activeCombatSwing: (now - (st.lastAttackAt || 0)) <= 450,
        equippedArmor: st.equippedArmor,
        displayToolId: st.displayToolId,
        moving: !!st.phyDest,
        label: st.label,
        name: st.name,
        ownerId: st.ownerId,
        obs: st.lastObs,
      });
    }
    } catch (err) { warnOnceErr("emitVisual1Tick", err); }
  }

  function registerChestNearPlayer(player) {
    if (!player?.location || !player?.dimension) return null;
    const dim = player.dimension;
    const px = Math.floor(player.location.x), py = Math.floor(player.location.y), pz = Math.floor(player.location.z);
    for (let r = 0; r <= 4; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          for (let dy = -1; dy <= 2; dy++) {
            try {
              const b = dim.getBlock({ x: px + dx, y: py + dy, z: pz + dz });
              if (b && /chest$/.test(b.typeId || "")) {
                return setSquadChest(player.id, dim.id, { x: px + dx, y: py + dy, z: pz + dz }, Date.now());
              }
            } catch {}
          }
        }
      }
    }
    return null;
  }

  function findBotByNameOrId(nameOrId) {
    const q = String(nameOrId || "").trim();
    if (!q) return null;
    if (bots.has(q)) return [q, bots.get(q)];
    for (const [id, st] of bots.entries()) {
      if (st.name === q || st.sim?.name === q || st.sim?.id === q) return [id, st];
    }
    return null;
  }

  function benchFreeze(nameOrId) {
    const hit = findBotByNameOrId(nameOrId);
    if (!hit) return false;
    const [, st] = hit;
    st.benchFrozen = true;
    st.phyDest = null;
    st.activeBreak = null;
    resetLizeNav(st.lizeNav);
    try { st.sim?.stopMoving?.(); } catch {}
    try { st.sim?.stopBreakingBlock?.(); } catch {}
    setBotLabel(st, "凍結中(bench)");
    return true;
  }

  function benchUnfreeze(nameOrId) {
    const hit = findBotByNameOrId(nameOrId);
    if (!hit) return false;
    const [, st] = hit;
    st.benchFrozen = false;
    setBotLabel(st, "再開(bench)");
    return true;
  }

  function benchKill(nameOrId) {
    const hit = findBotByNameOrId(nameOrId);
    if (!hit) return false;
    const [id, st] = hit;
    try {
      if (typeof st.sim?.kill === "function") {
        st.sim.kill();
        if (bots.has(id)) cleanupDeadBot(id, "death", { cause: "bench_kill", attacker: null });
        return true;
      }
    } catch (err) { warnOnceErr("benchKill", err); }
    return cleanupDeadBot(id, "death", { cause: "bench_kill", attacker: null });
  }

  return {
    spawnBot,
    benchFreeze,
    benchUnfreeze,
    benchKill,
    registerChestNearPlayer,
    cleanupDeadBot,
    executeLosBreak,
    handleEntityHurt,
    handleEntityDie,
    onBotRecalled,
    despawnOne,
    despawnAll,
    setGoalAll,
    setGoalQueueAll,
    updateGoalNeed,
    stopAll,
    driveMotion2Tick,
    driveBrain4Tick,
    emitVisual1Tick,
    listStatus,
    get bots() { return bots; },
  };
}
