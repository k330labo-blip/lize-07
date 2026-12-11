// runtime/body_adapter.js — Physical SimulatedPlayer adapter (100% physical movement, strict LOS mining, ZERO traversal teleport)

import { CONFIG, STRICT_LOS_MINING } from "../config.js";
import { PASSABLE_RE, WATER_RE, resolveGroundSurfaceY, isSuffocatingBlockId } from "../lize_nav/blocks.js";
import { GoalNear } from "../lize_nav/goals.js";
import { resolveLineOfSightBreakCell } from "../lize_nav/los.js";
import { createLizeNavState, resetLizeNav, advanceSearch } from "../lize_nav/pathfinder.js";
import { tickLizeNav, advanceMoveChain } from "../lize_nav/executor.js";
import {
  createTargetGateState, banTargetCell, isTargetBanned, pickScaffoldBlockId,
  bestToolSlotForBlock, equipBestToolInHotbar, moveToolToHotbar, requiredPickTierForBlock, inspectPickaxeHealth,
  ensureEmptyIdleSlot, ensureFreeSlot, addItemStacked, compactInventory, pickaxeTier, countLogs, countPlanks,
  updateEntityLayer, reportSquadBotPos, setMentalCell, markMentalBlocked, MM_AIR,
  assignSquadRole, formatRoleLabel, getSquadChest, setSquadChest, recordSquadChestContents,
  getSquadChestContents, aggregateSquadCounts, selectDeliverableSlots, selectChestDepositSlots,
  resolveTreelessBiomeNav,
} from "../lize_core/trackers.js";
import { createDefaultTaskRunner, stepTaskRunner } from "../lize_core/task_runner.js";
import {
  isHostileType, pickSwordCraftRecipe, foodHealAmount,
  computeCombatStrafeTarget, equipBestWeaponInHotbar, equipBestArmorOnSim, syncSimArmorDefense,
} from "../lize_core/combat.js";
import { parseGoalCommand } from "../lize_core/tasks.js";

const BREAK_TIMEOUT_TICKS = 160;
const BAREHAND_BREAK_TIMEOUT_TICKS = 340;
const UNBREAKABLE_RE = /(bedrock|barrier|command_block|end_portal_frame|end_portal|structure_block|jigsaw|reinforced_deepslate)/;
const EFFECTS = [
  ["saturation", 0],
  ["resistance", 1],
];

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
    const ok = typeof sim.isValid === "function" ? sim.isValid() : sim.isValid !== false;
    if (!ok) return false;
    const hp = sim.getComponent?.("minecraft:health");
    if (hp && typeof hp.currentValue === "number" && hp.currentValue <= 0) return false;
    return true;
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
  return {
    x: Math.floor(origin.x + Math.cos(preferredAngle) * 2) + 0.5,
    y: oy,
    z: Math.floor(origin.z + Math.sin(preferredAngle) * 2) + 0.5,
  };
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
      const hasCoal = countMatch(/^minecraft:(coal|charcoal)$/) >= 1;
      const hasPlanks = !hasCoal && countMatch(/_planks$/) >= 2;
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
      if (countKey("minecraft:coal") >= 1) fuelKind = "coal";
      else if (countKey("minecraft:oak_planks") >= 2) fuelKind = "planks";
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
  const bots = new Map(); // id -> state

  function makeReadId(dim) {
    return (x, y, z) => { try { return dim.getBlock({ x, y, z })?.typeId || null; } catch { return null; } };
  }

  function spawnBot(owner, requestedGoal = null) {
    if (!gt || typeof gt.spawnSimulatedPlayer !== "function") return null;
    const idx = allocateBotIndex(bots);
    const angle = (idx % 6) * (Math.PI / 3);
    const readId = owner?.dimension ? makeReadId(owner.dimension) : null;
    const topBlockFn = owner?.dimension?.getTopmostBlock ? (x, z) => owner.dimension.getTopmostBlock({ x, z }) : null;
    const safeLoc = owner?.location ? findSafeSpawnPos(readId, owner.location, angle, topBlockFn) : null;
    const pos = safeLoc ? { ...safeLoc, dimension: owner.dimension } : null;
    if (!pos) return null;
    const botName = CONFIG.LIZE_ENABLED ? (idx === 0 ? "リゼ" : `リゼ-${idx + 1}`) : `LIZE-${idx + 1}`;
    const sim = gt.spawnSimulatedPlayer(pos, botName, mc.GameMode.Survival);
    for (const [ef, amp] of EFFECTS) {
      try { sim.addEffect?.(ef, 20 * 60 * 10, { amplifier: amp, showParticles: false }); } catch {}
    }
    try { ensureEmptyIdleSlot(sim, sim.getComponent?.("minecraft:inventory")?.container); } catch {}
    const state = {
      id: sim.id,
      index: idx,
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
    };
    sim.__lizeEquippedArmor = state.equippedArmor;
    bots.set(sim.id, state);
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

  function cleanupDeadBot(id, reason = "despawn") {
    const st = bots.get(id);
    if (!st) return false;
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
    bots.delete(id);
    try { gt?.removeSimulatedPlayer?.(st.sim); } catch {}
    if (reason === "death") {
      st.benchDeaths = (st.benchDeaths || 0) + 1;
      try {
        console.warn(`[LIZE_BENCH] ${JSON.stringify({ ev: "death", tick: system?.currentTick ?? 0, bot: st.name, goal: st.rawGoal || "", deaths: st.benchDeaths })}`);
      } catch {}
    }
    hooks?.emit("bot:despawned", { id, name: st.name, ownerId: st.ownerId, reason });
    return true;
  }

  function handleEntityDie(entity) {
    if (!entity?.id) return false;
    if (bots.has(entity.id)) return cleanupDeadBot(entity.id, "death");
    for (const [id, st] of bots.entries()) {
      if (st.sim === entity || st.sim?.id === entity.id) {
        return cleanupDeadBot(id, "death");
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
      try { setMentalCell(st.ownerId, dim.id, ab.cell.x, ab.cell.y, ab.cell.z, MM_AIR, Date.now()); } catch {}
      hooks?.emit("mine:done", { id: st.id, cell: ab.cell, loc: ab.cell, dim, typeId: ab.origType });
      if (ab.ore && st.runner?.chains?.[4]?.userState?.oreState) {
        st.runner.chains[4].userState.oreState.lastBrokenOre = { ...ab.ore };
      }
      // Collect drops near broken block (radius 5.0m + remember cell for 2s delayed-spawn pickup)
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

    // 1. Supervise active block break
    if (st.activeBreak) {
      const ab = st.activeBreak;
      const curType = readId(ab.cell.x, ab.cell.y, ab.cell.z);
      if (!curType || curType !== ab.origType) {
        finishBreak(st, dim, "done");
      } else if (curTick - ab.startTick > (ab.allowBareHand ? BAREHAND_BREAK_TIMEOUT_TICKS : BREAK_TIMEOUT_TICKS)) {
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
      } catch {}
    }

    // 3a. LIZE physical water buoyancy rule: legitimate SimulatedPlayer 3D swim up when submerged
    const feetW = WATER_RE.test(readId(Math.floor(sp.x), Math.floor(sp.y), Math.floor(sp.z)) || "");
    const headW = WATER_RE.test(readId(Math.floor(sp.x), Math.floor(sp.y + 1), Math.floor(sp.z)) || "");
    const inWater = feetW || headW;
    if (inWater) {
      if (!st.inWaterSince) st.inWaterSince = now;
    } else {
      if (st.inWater) {
        try { sim.stopSwimming?.(); } catch {}
      }
      st.inWaterSince = 0;
    }
    st.inWater = inWater;
    st.headSubmerged = headW;
    if (headW) {
      try { sim.swim?.(); } catch {}
      try { sim.lookAtLocation?.({ x: sp.x, y: sp.y + 8, z: sp.z }); } catch {}
      try { sim.moveRelative?.(0, 1, 1); } catch {}
      try { sim.jump?.(); } catch {}
      return;
    }
    if (inWater) {
      try { sim.jump?.(); } catch {}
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
    if (!inWater && needJump && sim.isOnGround === true) {
      try { sim.jump?.(); } catch {}
    }
  }

  function driveMotion2Tick() {
    const now = Date.now();
    const curTick = system?.currentTick ?? 0;
    for (const [id, st] of bots.entries()) {
      if (!validSim(st.sim)) { cleanupDeadBot(id, "invalid"); continue; }
      stepMotionBot(st, now, curTick);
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
    if (!opts?.allowBareHand && reqTier > 0 && eq.pickTier < reqTier) {
      hooks?.emit("tool:missing", { id: st.id, block: origType, reqTier, haveTier: eq.pickTier });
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
      startTick: system?.currentTick ?? 0,
    };
    hooks?.emit("mine:start", { id: st.id, cell: target, loc: target, dim, typeId: origType });
    return true;
  }

  function driveBrain4Tick(worldObj) {
    const now = Date.now();
    const ownerMap = new Map();
    try {
      for (const p of worldObj.getAllPlayers()) ownerMap.set(p.id, p);
    } catch {}

    const squadByOwner = new Map();
    for (const [id, st] of [...bots.entries()]) {
      if (!validSim(st.sim)) { cleanupDeadBot(id, "invalid"); continue; }
      if (!squadByOwner.has(st.ownerId)) squadByOwner.set(st.ownerId, []);
      squadByOwner.get(st.ownerId).push(st);
    }

    const squadTotalByOwnerDim = new Map();
    for (const [oid, list] of squadByOwner.entries()) {
      if (list.length < 2) continue;
      const byDim = new Map();
      for (const b of list) {
        const dId = b.sim?.dimension?.id || "minecraft:overworld";
        if (!byDim.has(dId)) byDim.set(dId, []);
        byDim.get(dId).push(countBotInventory(b.sim, mc));
      }
      for (const [dId, invList] of byDim.entries()) {
        squadTotalByOwnerDim.set(`${oid}:${dId}`, aggregateSquadCounts(invList, getSquadChestContents(oid, dId)));
      }
    }

    for (const st of bots.values()) {
      if (!validSim(st.sim)) continue;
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
          if (tookDamage || inLavaB || suffoB || subB) {
            abortBreak = true;
          } else {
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
      const myIdx = Math.max(0, squad.indexOf(st));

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

      const feetB = readId(Math.floor(sp.x), Math.floor(sp.y), Math.floor(sp.z));
      const headB = readId(Math.floor(sp.x), Math.floor(sp.y) + 1, Math.floor(sp.z));
      const inWater = WATER_RE.test(feetB || "") || WATER_RE.test(headB || "");
      if (headB && WATER_RE.test(headB)) { if (!st.subSince) st.subSince = now; } else st.subSince = 0;

      let nearbyEntities = [];
      let nearestCreeper = null, nearestHostile = null, ownerThreat = null, nearestEnderman = null, visibleHostiles = 0, blazes = [], nearestPiglin = null, nearestHoglin = null;
      const ownerLocSameDim = (owner?.location && owner.dimension?.id === dimId) ? owner.location : null;
      try {
        nearbyEntities = dim.getEntities({ location: sp, maxDistance: 16 }) || [];
        updateEntityLayer(st.ownerId, dimId, nearbyEntities, now);
        for (const e of nearbyEntities) {
          if (!e || e.id === sim.id) continue;
          const tid = String(e.typeId || "");
          const d = Math.hypot(e.location.x - sp.x, e.location.y - sp.y, e.location.z - sp.z);
          if (tid === "minecraft:enderman" && d <= 16 && (!nearestEnderman || d < nearestEnderman.dist)) {
            nearestEnderman = { id: e.id, typeId: tid, x: e.location.x, y: e.location.y, z: e.location.z, dist: d };
          }
          if (tid.includes("creeper") && d <= 12) {
            visibleHostiles++;
            if (!nearestCreeper || d < nearestCreeper.dist) {
              nearestCreeper = { id: e.id, typeId: tid, x: e.location.x, y: e.location.y, z: e.location.z, dist: d, entity: e };
            }
          } else if (isHostileType(tid) && d <= 12) {
            visibleHostiles++;
            const rec = { id: e.id, typeId: tid, x: e.location.x, y: e.location.y, z: e.location.z, dist: d, entity: e };
            if (!nearestHostile || d < nearestHostile.dist) {
              nearestHostile = rec;
            }
            if (ownerLocSameDim && tid !== "minecraft:enderman") {
              const dOwner = Math.hypot(e.location.x - ownerLocSameDim.x, e.location.y - ownerLocSameDim.y, e.location.z - ownerLocSameDim.z);
              if (dOwner <= 5.0 && (!ownerThreat || dOwner < ownerThreat.ownerDist)) {
                ownerThreat = { ...rec, ownerDist: dOwner };
              }
            }
          }
          if (dimId === "minecraft:nether") {
            if (tid === "minecraft:blaze") blazes.push({ id: e.id, x: e.location.x, y: e.location.y, z: e.location.z, dist: d, entity: e });
            else if (tid === "minecraft:piglin" && (!nearestPiglin || d < nearestPiglin.dist)) nearestPiglin = { id: e.id, x: e.location.x, y: e.location.y, z: e.location.z, dist: d };
            else if (tid === "minecraft:hoglin" && (!nearestHoglin || d < nearestHoglin.dist)) nearestHoglin = { id: e.id, x: e.location.x, y: e.location.y, z: e.location.z, dist: d };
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
      const act = stepTaskRunner(st.runner, {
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
        inWaterMs: st.inWaterSince ? now - st.inWaterSince : 0,
        submergedMs: st.subSince ? now - st.subSince : 0,
        vy: sim.getVelocity?.()?.y ?? 0,
        nearestCreeper,
        nearestHostile,
        ownerThreat,
        nearbyEntities,
        bannedCombatEntities: st.bannedCombatEntities,
        combatConstraint: st.goalSpec?.constraint || null,
        blazes,
        nearestPiglin,
        nearestHoglin,
        nowMs: now,
      });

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
      const headSubmerged = !!(headB && WATER_RE.test(headB));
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
          const tHp = target.getComponent?.("minecraft:health")?.currentValue ?? null;
          const tLoc = target.location || act.targetPos;
          const tDist = tLoc ? Math.hypot(tLoc.x - sp.x, (tLoc.y ?? sp.y) - sp.y, tLoc.z - sp.z) : 0;
          if (!st.combatTrack || st.combatTrack.entityId !== tId) {
            st.combatTrack = { entityId: tId, bestDist: tDist, lastHp: tHp, lastProgressAt: now };
          } else {
            const hpDropped = tHp !== null && st.combatTrack.lastHp !== null && tHp < st.combatTrack.lastHp - 0.1;
            if (hpDropped || tDist < st.combatTrack.bestDist - 0.8) {
              if (tHp !== null) st.combatTrack.lastHp = tHp;
              st.combatTrack.bestDist = Math.min(st.combatTrack.bestDist, tDist);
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
          try { sim.lookAtEntity?.(target); sim.attackEntity?.(target); } catch {}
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

      if (act.op === "place_block" && act.place && act.item) {
        st.phyDest = null;
        try {
          const b = dim.getBlock(act.place);
          if (b && (LAVA_RE.test(b.typeId || "") || PASSABLE_RE.test(b.typeId || ""))) {
            const cont = sim.getComponent?.("minecraft:inventory")?.container;
            if (!cont || consumeOneItem(cont, act.item, mc)) {
              b.setType(act.item);
            }
          }
        } catch {}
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

      if (act.op === "break" && act.cell) {
        st.phyDest = null;
        st.phyMv = "";
        if (executeLosBreak(st, act.cell, { allowUnderfoot: !!act.allowUnderfoot, ore: act.ore, allowBareHand: !!act.allowBareHand, ignoreFluidGuard: !!act.ignoreFluidGuard })) continue;
        // Not in reach/LOS -> path toward block physically via LIZE
        const g = GoalNear(act.cell.x, act.cell.y, act.cell.z, 2);
        const step = tickLizeNav(st.lizeNav, g, { readId, botPos: sp, pickLevel: pickaxeTier(invCounts), allowDig: true, allowPlace: false, isBanned: (pt) => isTargetBanned(st.gate, pt, now), ownerId: st.ownerId, dimId, botId: st.id, nowMs: now });
        if (step.act === "move" && step.dest) { st.phyDest = { ...step.dest }; st.phyJump = !!step.jump; st.phyMv = step.mv || ""; st.phyAt = now; }
        else if (step.act === "break" && step.cell) executeLosBreak(st, step.cell);
        continue;
      }

      if (act.op === "goal" && act.goal) {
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
        st.lastGoal = act.goal;
        st.lastGoalOpts = { allowDig: act.allowDig !== false, allowPlace: !!act.allowPlace };
        const step = tickLizeNav(st.lizeNav, act.goal, {
          readId,
          botPos: sp,
          pickLevel: pickaxeTier(invCounts),
          allowDig: act.allowDig !== false,
          allowPlace: !!act.allowPlace,
          scaffoldItem: pickScaffoldBlockId(invCounts),
          isBanned: (pt) => isTargetBanned(st.gate, pt, now),
          ownerId: st.ownerId,
          dimId,
          botId: st.id,
          nowMs: now,
        });
        if (step.act === "move" && step.dest) {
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
    const now = Date.now();
    for (const [id, st] of [...bots.entries()]) {
      if (!validSim(st.sim)) { cleanupDeadBot(id, "invalid"); continue; }
      if (st.headSubmerged) {
        try {
          st.sim.swim?.();
          const loc = st.sim.location;
          const dest = st.phyDest;
          st.sim.lookAtLocation?.({ x: dest ? dest.x : loc.x, y: loc.y + 4.5, z: dest ? dest.z : loc.z });
          st.sim.moveRelative?.(0, 1, 1);
          st.sim.jump?.();
        } catch {}
      } else if (st.inWater) {
        try { st.sim.jump?.(); } catch {}
      }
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

  return {
    spawnBot,
    registerChestNearPlayer,
    cleanupDeadBot,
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
