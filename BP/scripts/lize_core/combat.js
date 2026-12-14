// lize_core/combat.js — Pure combat targeting, weapon/armor ranking, strafing & equipment helpers

import { GoalNear, GoalRunAway } from "../lize_nav/goals.js";
import { PASSABLE_RE, WATER_RE, LAVA_RE } from "../lize_nav/blocks.js";
import { addItemStacked } from "./trackers.js";
import { isHostileType as isHostileExact, isRangedHostile as isRangedExact, normalizeEntityId } from "./entity_kinds.js";

const WEAPON_RANK_MAP = Object.freeze({
  "minecraft:netherite_sword": 100,
  "minecraft:diamond_sword": 90,
  "minecraft:trident": 86,
  "minecraft:mace": 84,
  "minecraft:iron_sword": 80,
  "minecraft:netherite_axe": 78,
  "minecraft:diamond_axe": 74,
  "minecraft:stone_sword": 70,
  "minecraft:iron_axe": 68,
  "minecraft:golden_sword": 62,
  "minecraft:wooden_sword": 60,
  "minecraft:stone_axe": 58,
  "minecraft:netherite_pickaxe": 52,
  "minecraft:diamond_pickaxe": 50,
  "minecraft:iron_pickaxe": 46,
  "minecraft:stone_pickaxe": 42,
  "minecraft:wooden_pickaxe": 38,
});

const FOOD_HEAL_MAP = Object.freeze({
  "minecraft:cooked_beef": 8,
  "minecraft:cooked_porkchop": 8,
  "minecraft:cooked_mutton": 6,
  "minecraft:cooked_chicken": 6,
  "minecraft:bread": 5,
  "minecraft:baked_potato": 5,
  "minecraft:apple": 4,
  "minecraft:carrot": 3,
  "minecraft:sweet_berries": 2,
  "minecraft:beef": 3,
  "minecraft:porkchop": 3,
  "minecraft:mutton": 2,
  "minecraft:rabbit": 3,
});

export const EQUIP_SLOT_DEFS = Object.freeze([
  { key: "Head", label: "頭" },
  { key: "Chest", label: "胸" },
  { key: "Legs", label: "脚" },
  { key: "Feet", label: "足" },
  { key: "Mainhand", label: "右手" },
  { key: "Offhand", label: "左手" },
]);

export function isHostileType(typeId) {
  return isHostileExact(typeId);
}

export function isRangedHostile(typeId) {
  return isRangedExact(typeId);
}

export function weaponRankOf(typeId) {
  if (!typeId) return 0;
  if (WEAPON_RANK_MAP[typeId]) return WEAPON_RANK_MAP[typeId];
  if (/_sword$/.test(typeId)) return 65;
  if (/_axe$/.test(typeId)) return 55;
  if (/_pickaxe$/.test(typeId)) return 40;
  return 0;
}

export function armorSlotOf(typeId) {
  if (!typeId) return null;
  const base = String(typeId).toLowerCase().split(":").pop();
  if (/_helmet$|_cap$|_skull$|_head$|carved_pumpkin/.test(base)) return "Head";
  if (/_chestplate$|^elytra$/.test(base)) return "Chest";
  if (/_leggings$/.test(base)) return "Legs";
  if (/_boots$/.test(base)) return "Feet";
  if (base === "shield" || base === "totem_of_undying") return "Offhand";
  if (weaponRankOf(typeId) > 0 || /bow$|crossbow$|shovel$|hoe$|shears$/.test(base)) return "Mainhand";
  return null;
}

export function armorRankOf(typeId) {
  if (!typeId) return 0;
  if (typeId.includes("netherite_")) return 6;
  if (typeId.includes("diamond_")) return 5;
  if (typeId.includes("iron_")) return 4;
  if (typeId.includes("chainmail_")) return 3;
  if (typeId.includes("golden_")) return 2;
  if (typeId.includes("leather_") || typeId.includes("turtle_")) return 1;
  return 0;
}

export function foodHealAmount(typeId) {
  return FOOD_HEAL_MAP[typeId] || 4;
}

export function pickSwordCraftRecipe(invCounts = {}) {
  if (!invCounts) return null;
  for (const tid of Object.keys(invCounts)) {
    if (/_sword$/.test(tid) && (invCounts[tid] || 0) > 0) return null;
  }
  const sticks = invCounts["minecraft:stick"] || 0;
  if (sticks < 1) return null;
  if ((invCounts["minecraft:iron_ingot"] || 0) >= 5) return "iron_sword";
  const cobble = (invCounts["minecraft:cobblestone"] || 0) + (invCounts["minecraft:cobbled_deepslate"] || 0);
  if (cobble >= 6) return "stone_sword";
  return null;
}

export function rayClear(readId, x0, y0, z0, x1, y1, z1) {
  const dist = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  if (dist <= 0.6) return true;
  const steps = Math.min(28, Math.max(2, Math.ceil(dist * 2.5)));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const bx = Math.floor(x0 + (x1 - x0) * t);
    const by = Math.floor(y0 + (y1 - y0) * t);
    const bz = Math.floor(z0 + (z1 - z0) * t);
    const id = readId(bx, by, bz);
    if (id && !PASSABLE_RE.test(id) && !WATER_RE.test(id)) return false;
  }
  return true;
}

export function hasCombatLineOfSight(readId, botPos, target) {
  if (typeof readId !== "function" || !botPos || !target) return true;
  const ty = target.y ?? botPos.y;
  // 2-ray check (head + torso) prevents false blocks on 1-block slopes while strictly blocking floor/wall hits
  return rayClear(readId, botPos.x, botPos.y + 1.5, botPos.z, target.x, ty + 1.5, target.z)
    || rayClear(readId, botPos.x, botPos.y + 1.1, botPos.z, target.x, ty + 0.7, target.z);
}

export function pickCombatThreat(ctx) {
  const inEnd = ctx.dimId === "minecraft:the_end";
  const nowMs = ctx.nowMs || Date.now();
  const ra = ctx.recentAttacker;
  if (ra && ra.typeId !== "minecraft:player" && ra.dist <= 4.5 && !(inEnd && ra.typeId === "minecraft:enderman")) {
    return { ...ra, isRecentAttacker: true };
  }
  const banned = ctx.bannedCombatEntities;
  const allowTarget = (t) => {
    if (!t) return false;
    if (t.typeId === "minecraft:ghast") return false;
    if (t.typeId === "minecraft:hoglin") return false;
    if (t.typeId === "minecraft:enderman" && !t.provoked) return false;
    if (t.typeId === "minecraft:enderman" && !t.alreadyEngaged && (ctx.hpRatio ?? 1) < 0.7) return false;
    if (inEnd && t.typeId === "minecraft:enderman") return false;
    if (banned && t.id && (banned.get(t.id) || 0) > nowMs) return false;
    const hDist = Math.hypot((t.x ?? 0) - ctx.botPos.x, (t.z ?? 0) - ctx.botPos.z);
    const dy = Math.abs((t.y ?? 0) - ctx.botPos.y);
    if (!(hDist <= 2.5 && dy <= 1.5) && !hasCombatLineOfSight(ctx.readId, ctx.botPos, t)) return false;
    return true;
  };

  const h = allowTarget(ctx.nearestHostile) ? ctx.nearestHostile : null;
  const ot = allowTarget(ctx.ownerThreat) ? ctx.ownerThreat : null;
  const meleeRange = ctx.combatConstraint === "aggressive" ? 9.0 : 5.5;
  const rangedRange = ctx.combatConstraint === "aggressive" ? 12.0 : 10.0;

  const hRange = h ? (h.typeId === "minecraft:blaze" ? 16.0 : (isRangedHostile(h.typeId) ? rangedRange : meleeRange)) : 0;
  const hActive = h && h.dist <= hRange ? h : null;
  const otActive = ot && ot.dist <= 12.0 ? ot : null;

  if (hActive && otActive) {
    return hActive.dist <= otActive.dist ? hActive : otActive;
  }
  return hActive || otActive || null;
}

export function decideCombatAction(ctx) {
  if (!ctx?.botPos) return null;
  const hpRatio = ctx.hpRatio ?? 1;

  // 1. Absolute creeper avoidance (hysteresis: start <= 6.5, clear >= 10.0, run to 11m)
  const cr = ctx.nearestCreeper;
  const crWasFleeing = !!ctx.userState?.creeperFleeActive;
  if (cr && (cr.dist <= 6.5 || (crWasFleeing && cr.dist < 10.0))) {
    if (ctx.userState) ctx.userState.creeperFleeActive = true;
    return {
      priority: 50,
      op: "goal",
      goal: GoalRunAway(cr, 11),
      allowDig: false,
      allowPlace: false,
      hookEvent: "combat:creeper",
      reason: "creeper_flee",
      label: "クリーパー回避",
    };
  }
  if (ctx.userState) ctx.userState.creeperFleeActive = false;

  // 1b. Zombie Pigman: prioritize retreating over counterattacking (avoids aggroing the whole pack)
  const raNorm = normalizeEntityId(ctx.recentAttacker?.typeId);
  if ((raNorm === "zombie_pigman" || raNorm === "zombified_piglin") && hpRatio < 0.5) {
    return {
      priority: 50,
      op: "goal",
      goal: GoalRunAway(ctx.recentAttacker, 14),
      allowDig: false,
      allowPlace: false,
      reason: "zpiglin_flee",
      label: "ゾンビピグリン離脱",
    };
  }

  // 1c. Hoglin avoidance with 10s cap per hoglin & 3-in-30s avoidArea (B-3)
  const hog = (ctx.nearestHostile?.typeId === "minecraft:hoglin" ? ctx.nearestHostile : null) || ctx.nearestHoglin || null;
  const recentIsHoglin = ctx.recentAttacker?.typeId === "minecraft:hoglin" && ctx.recentAttacker.dist <= 4.5;
  if (hog && hog.dist <= 8.0 && !recentIsHoglin) {
    const nowMs = ctx.nowMs || Date.now();
    const us = ctx.userState;
    let allowFlee = true;
    if (us) {
      us.hoglinFlee = us.hoglinFlee || { id: null, startAt: 0, events: [], givenUp: new Map() };
      const hf = us.hoglinFlee;
      if (hog.id && (hf.givenUp.get(hog.id) || 0) > nowMs) {
        allowFlee = false;
      } else {
        if (hf.id !== hog.id || nowMs - hf.lastAt > 3000) {
          hf.id = hog.id;
          hf.startAt = nowMs;
          hf.events = hf.events.filter((t) => nowMs - t <= 30_000);
          hf.events.push(nowMs);
          if (hf.events.length >= 3) {
            us.avoidAreas = (us.avoidAreas || []).filter((a) => a.until > nowMs);
            us.avoidAreas.push({ x: Math.floor(ctx.botPos.x), z: Math.floor(ctx.botPos.z), radius: 32, until: nowMs + 300_000 });
            if (us.netherExplore) us.netherExplore.angle = (us.netherExplore.angle + Math.PI / 2) % (Math.PI * 2);
            hf.events = [];
          }
        }
        hf.lastAt = nowMs;
        if (nowMs - hf.startAt >= 10_000) {
          if (hog.id) hf.givenUp.set(hog.id, nowMs + 60_000);
          allowFlee = false;
        }
      }
    }
    if (allowFlee) {
      return {
        priority: 50,
        op: "goal",
        goal: GoalRunAway(hog, 10),
        allowDig: false,
        allowPlace: false,
        reason: "hoglin_flee",
        label: "ホグリン回避",
      };
    }
  }

  const threat = pickCombatThreat(ctx);
  if (!threat) return null;

  // 2. Low-HP tactical retreat (skip when locked in melee with recent attacker <= 3.1m)
  const lockedInMelee = !!(ctx.recentAttacker && ctx.recentAttacker.typeId !== "minecraft:player" && ctx.recentAttacker.dist <= 3.1);
  const fleeThreshold = ctx.combatConstraint === "flee" ? 0.65 : 0.4;
  if (hpRatio < fleeThreshold && threat.dist <= 9.0 && !lockedInMelee && threat.typeId !== "minecraft:enderman") {
    return {
      priority: 50,
      op: "goal",
      goal: GoalRunAway(threat, 10),
      allowDig: false,
      allowPlace: false,
      reason: "low_hp_flee",
      label: "退避中",
    };
  }

  // If user explicitly ordered "ignore enemies", skip engaging after creeper/low-HP safety checks
  if (ctx.combatConstraint === "ignore") return null;

  // 3. Melee engage or approach
  const strikeReach = threat.typeId === "minecraft:blaze" ? 4.2 : 3.1;
  if (threat.dist <= strikeReach) {
    return {
      priority: 50,
      op: "attack",
      entity: threat.entity,
      entityId: threat.id,
      targetPos: threat,
      jumpAttack: false,
      hookEvent: "combat:attack",
      label: "迎撃中",
    };
  }
  let approachY = threat.y;
  if (threat.typeId === "minecraft:blaze" && typeof ctx.readId === "function") {
    const tx = Math.floor(threat.x), ty = Math.floor(threat.y), tz = Math.floor(threat.z);
    for (let dy = 0; dy <= 10; dy++) {
      const below = ctx.readId(tx, ty - dy - 1, tz);
      if (below && !PASSABLE_RE.test(below)) {
        if (!LAVA_RE.test(below)) approachY = ty - dy;
        break;
      }
    }
  }
  return {
    priority: 50,
    op: "goal",
    goal: GoalNear(threat.x, approachY, threat.z, 2),
    targetEntityId: threat.id || null,
    allowDig: false,
    allowPlace: false,
    reason: "combat_approach",
    label: "迎撃接近",
  };
}

export function computeCombatStrafeTarget(botPos, targetPos, nowMs = Date.now()) {
  if (!botPos || !targetPos) return null;
  const dx = targetPos.x - botPos.x;
  const dz = targetPos.z - botPos.z;
  const h = Math.hypot(dx, dz);
  if (h < 0.05) return null;
  const ux = dx / h;
  const uz = dz / h;
  const dir = Math.floor(nowMs / 1200) % 2 === 0 ? 1 : -1;
  const px = -uz * dir;
  const pz = ux * dir;

  if (h < 2.0) {
    // Too close: backstep + strafe to dodge counter-hits
    return {
      dest: { x: botPos.x - ux * 1.4 + px * 0.85, y: botPos.y, z: botPos.z - uz * 1.4 + pz * 0.85 },
      jump: false,
    };
  }
  if (h <= 3.1) {
    // Optimal melee range: light strafe + crit jump
    return {
      dest: { x: botPos.x + ux * 0.35 + px * 0.65, y: botPos.y, z: botPos.z + uz * 0.35 + pz * 0.65 },
      jump: true,
    };
  }
  return {
    dest: { x: targetPos.x, y: targetPos.y, z: targetPos.z },
    jump: false,
  };
}

export function equipBestWeaponInHotbar(sim) {
  try {
    const cont = sim?.getComponent?.("minecraft:inventory")?.container;
    if (!cont) return null;
    let bestSlot = -1;
    let bestRank = 0;
    let bestId = null;
    for (let i = 0; i < cont.size; i++) {
      const it = cont.getItem(i);
      const r = weaponRankOf(it?.typeId);
      if (r > bestRank) {
        bestRank = r;
        bestSlot = i;
        bestId = it.typeId;
      }
    }
    if (bestSlot < 0) return null;
    if (bestSlot >= 9) {
      let targetSlot = 0;
      for (let h = 0; h < 8; h++) {
        if (!cont.getItem(h)) { targetSlot = h; break; }
      }
      if (typeof cont.swapItems === "function") {
        cont.swapItems(bestSlot, targetSlot, cont);
      } else {
        const prev = cont.getItem(targetSlot);
        const w = cont.getItem(bestSlot);
        cont.setItem(targetSlot, w);
        cont.setItem(bestSlot, prev);
      }
      bestSlot = targetSlot;
    }
    sim.selectedSlotIndex = bestSlot;
    return bestId;
  } catch {
    return null;
  }
}

const ARMOR_DEFENSE_POINTS = Object.freeze({
  "minecraft:leather_helmet": 1,
  "minecraft:golden_helmet": 2,
  "minecraft:chainmail_helmet": 2,
  "minecraft:iron_helmet": 2,
  "minecraft:turtle_helmet": 2,
  "minecraft:diamond_helmet": 3,
  "minecraft:netherite_helmet": 3,
  "minecraft:leather_chestplate": 3,
  "minecraft:golden_chestplate": 5,
  "minecraft:chainmail_chestplate": 5,
  "minecraft:iron_chestplate": 6,
  "minecraft:diamond_chestplate": 8,
  "minecraft:netherite_chestplate": 8,
  "minecraft:leather_leggings": 2,
  "minecraft:golden_leggings": 3,
  "minecraft:chainmail_leggings": 4,
  "minecraft:iron_leggings": 5,
  "minecraft:diamond_leggings": 6,
  "minecraft:netherite_leggings": 6,
  "minecraft:leather_boots": 1,
  "minecraft:golden_boots": 1,
  "minecraft:chainmail_boots": 1,
  "minecraft:iron_boots": 2,
  "minecraft:diamond_boots": 3,
  "minecraft:netherite_boots": 3,
});

export function armorDefensePointsOf(typeId) {
  if (!typeId) return 0;
  if (ARMOR_DEFENSE_POINTS[typeId]) return ARMOR_DEFENSE_POINTS[typeId];
  const slot = armorSlotOf(typeId);
  if (slot === "Chest") return 4;
  if (slot === "Legs") return 3;
  if (slot === "Head" || slot === "Feet") return 2;
  return 0;
}

export function armorDefenseTotal(equippedArmor) {
  if (!equippedArmor) return 0;
  let total = 0;
  for (const sl of ["Head", "Chest", "Legs", "Feet"]) {
    total += armorDefensePointsOf(equippedArmor[sl]?.typeId);
  }
  return total;
}

export function armorResistanceAmplifier(defensePoints) {
  if (!Number.isFinite(defensePoints) || defensePoints <= 0) return -1;
  if (defensePoints >= 18) return 3; // ~80% DR (diamond/netherite full set)
  if (defensePoints >= 13) return 2; // ~60% DR (iron full set)
  if (defensePoints >= 8) return 1;  // ~40% DR (gold/chainmail set)
  return 0;                          // ~20% DR (leather / partial)
}

export function clearSimPhysicalArmor(sim, mc = null, equippedArmor = null) {
  try {
    const eq = sim?.getComponent?.("minecraft:equippable");
    if (!eq || typeof eq.setEquipment !== "function") return;
    const inNether = sim?.dimension?.id === "minecraft:nether";
    const store = equippedArmor || sim?.__lizeEquippedArmor || null;
    const keepGoldFeet = inNether && store?.Feet?.typeId === "minecraft:golden_boots";
    for (const sl of ["Head", "Chest", "Legs", "Feet", "Offhand"]) {
      if (sl === "Feet" && keepGoldFeet) continue;
      const sk = mc?.EquipmentSlot?.[sl] ?? sl;
      try {
        if (typeof eq.getEquipment === "function" && !eq.getEquipment(sk)) continue;
        eq.setEquipment(sk, undefined);
      } catch {}
    }
  } catch {}
}

export const BASE_RESISTANCE_AMP = -1;

export function syncSimArmorDefense(sim, equippedArmor, mc = null) {
  if (!sim) return -1;
  clearSimPhysicalArmor(sim, mc, equippedArmor);
  if (sim?.dimension?.id === "minecraft:nether" && equippedArmor?.Feet?.typeId === "minecraft:golden_boots") {
    try {
      const eq = sim?.getComponent?.("minecraft:equippable");
      const sk = mc?.EquipmentSlot?.Feet ?? "Feet";
      if (eq && typeof eq.setEquipment === "function") {
        const curFeet = typeof eq.getEquipment === "function" ? eq.getEquipment(sk) : null;
        if (curFeet?.typeId !== "minecraft:golden_boots") {
          const stack = typeof equippedArmor.Feet.clone === "function"
            ? equippedArmor.Feet.clone()
            : (mc?.ItemStack ? new mc.ItemStack("minecraft:golden_boots", 1) : equippedArmor.Feet);
          eq.setEquipment(sk, stack);
        }
      }
    } catch {}
  }
  const pts = armorDefenseTotal(equippedArmor);
  const amp = Math.max(BASE_RESISTANCE_AMP, armorResistanceAmplifier(pts));
  try {
    if (amp >= 0) {
      sim.addEffect?.("resistance", 20 * 60 * 10, { amplifier: amp, showParticles: false });
    } else {
      sim.removeEffect?.("resistance");
    }
    sim.addEffect?.("saturation", 20 * 60 * 10, { amplifier: 0, showParticles: false });
  } catch {}
  return amp;
}

export function equipBestArmorOnSim(sim, mc = null, equippedArmor = null) {
  let equipped = 0;
  try {
    const cont = sim?.getComponent?.("minecraft:inventory")?.container;
    if (!cont) return 0;
    const store = equippedArmor || (sim.__lizeEquippedArmor ||= { Head: null, Chest: null, Legs: null, Feet: null, Offhand: null });

    for (const slotName of ["Head", "Chest", "Legs", "Feet"]) {
      const cur = store[slotName] || null;
      const rankFor = (tid) => (slotName === "Feet" && tid === "minecraft:golden_boots") ? 10 : armorRankOf(tid);
      const curRank = rankFor(cur?.typeId);
      let bestIdx = -1;
      let bestRank = curRank;
      let bestItem = null;
      for (let i = 0; i < cont.size; i++) {
        const it = cont.getItem(i);
        if (!it?.typeId || armorSlotOf(it.typeId) !== slotName) continue;
        const r = rankFor(it.typeId);
        if (r > bestRank) {
          bestRank = r;
          bestIdx = i;
          bestItem = it;
        }
      }
      if (bestIdx >= 0 && bestItem) {
        const toWear = typeof bestItem.clone === "function"
          ? bestItem.clone()
          : (mc?.ItemStack ? new mc.ItemStack(bestItem.typeId, 1) : bestItem);
        cont.setItem(bestIdx, undefined);
        if (cur?.typeId) {
          addItemStacked(cont, cur, mc);
        }
        store[slotName] = toWear;
        equipped++;
      }
    }
    syncSimArmorDefense(sim, store, mc);
  } catch {}
  return equipped;
}
