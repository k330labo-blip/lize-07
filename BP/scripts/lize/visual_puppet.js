// lize/visual_puppet.js — Option A visual layer: SimulatedPlayer handles physics/mining/inventory;
// lize:lize renders model, true-player held items, armor, animations, and Tier 1+2 display-only gestures

import { CONFIG } from "../config.js";
import { bestDisplayToolId } from "../lize_core/trackers.js";
import { clearSimPhysicalArmor } from "../lize_core/combat.js";
import { gazeRotation, GAZE_PITCH_MIN, GAZE_PITCH_MAX } from "./gestures/gaze_math.js";
import { applyDeliverBowPitch, isDeliverBowActive, shouldDeliverBow } from "./gestures/deliverbow_math.js";
import { applyNodPitch, isNodActive, shouldNod } from "./gestures/nod_math.js";
import { createHeedState, noteHeed, sampleHeed, applyHeedYaw, applyHeedPitch } from "./gestures/heed_math.js";
import { createOrderLookState, noteOrderAccepted, sampleOrderLook } from "./gestures/orderlook_math.js";
import { createEnderavertState, noteEnderavert, sampleEnderavert, wrapEnderavertYawDeg } from "./gestures/enderavert_math.js";
import { noteBreathCold, breathColdOffset, breathColdParticleCount } from "./gestures/breath_cold_math.js";
import { createBubblebreathState, stepBubblebreath, bubblebreathOffset, BUBBLEBREATH_PARTICLE_ID } from "./gestures/bubblebreath_math.js";
import { createIdleState, noteIdle, sampleIdle } from "./gestures/idle_math.js";
import { createNightwatchState, noteNightwatch, sampleNightwatch } from "./gestures/nightwatch_math.js";
import { createShiverState, noteShiverSample, applyShiverYaw, isShiverActive } from "./gestures/shiver_math.js";
import { createHomebowState, noteHomeArrival, sampleHomebow } from "./gestures/homebow_math.js";
import { createDustoffState, noteWorkFinished, sampleDustoff } from "./gestures/dustoff_math.js";
import { darkEntryInit, lightBandOf, noteDarkEntry, applyDarkEntry } from "./gestures/darkentry_math.js";
import { applyFlinchPitch, isFlinchActive, shouldFlinch } from "./gestures/flinch_math.js";
import { applyLookbackYaw, isLookbackActive, shouldLookback } from "./gestures/lookback_math.js";
import { createSleepwatchState, noteSleepwatch, sampleSleepwatch } from "./gestures/sleepwatch_math.js";
import { createHomesightState, noteHomesight, sampleHomesight } from "./gestures/homesight_math.js";
import { createRainShelterState, noteRainShelter, sampleRainShelter } from "./gestures/rainshelter_math.js";
import { createWakestretchState, noteWakestretch, wakestretchCurrent } from "./gestures/wakestretch_math.js";

const COLD_BIOME_RE = /(snow|ice|frozen|jagged_peaks|frozen_peaks|grove|snowy_taiga|snowy_plains|snowy_slopes)/i;

function isEntityValid(entity) {
  try {
    return !!entity && (typeof entity.isValid === "function" ? entity.isValid() : entity.isValid !== false);
  } catch {
    return false;
  }
}

function clampPitch(deg) {
  return Math.max(GAZE_PITCH_MIN, Math.min(GAZE_PITCH_MAX, deg));
}

function inferDayPhase(timeOfDay) {
  if (typeof timeOfDay !== "number" || !Number.isFinite(timeOfDay)) return undefined;
  const t = ((timeOfDay % 24000) + 24000) % 24000;
  return (t >= 13000 && t < 23000) ? "night" : "day";
}

function createGestureState() {
  return {
    deliverBowAt: null,
    lastDeliverBowAt: null,
    nodAt: null,
    lastNodAt: null,
    heed: createHeedState(),
    orderLook: createOrderLookState(),
    enderavert: createEnderavertState(),
    coldBreath: { fireCount: 0, coldSinceMs: null, nextDueAtMs: null, lastFiredAtMs: null, wasEligible: false },
    bubbleBreath: createBubblebreathState(),
    idle: createIdleState(),
    nightwatch: createNightwatchState(),
    shiver: createShiverState(),
    homebow: createHomebowState(),
    dustoff: createDustoffState(),
    darkEntry: darkEntryInit(),
    flinchAt: null,
    lastFlinchAt: null,
    lookbackAt: null,
    lastLookbackAt: null,
    prevOwnerDist: null,
    sleepwatch: createSleepwatchState(),
    homesight: createHomesightState(),
    rainShelter: createRainShelterState(),
    wakestretch: createWakestretchState(),
    idleSinceMs: null,
    blocksBroken: 0,
    lastAmbientSampleAt: 0,
    gazeHint: null, // { target: "owner"|"owner_face"|"threat", untilMs }
  };
}

function pickArmorBySlot(simCont) {
  const out = { Head: null, Chest: null, Legs: null, Feet: null };
  if (!simCont) return out;
  const counts = new Set();
  for (let i = 0; i < simCont.size; i++) {
    const tid = simCont.getItem(i)?.typeId;
    if (tid) counts.add(tid);
  }
  const pickFirst = (list) => list.find((id) => counts.has(id)) || null;
  out.Head = pickFirst(["minecraft:netherite_helmet", "minecraft:diamond_helmet", "minecraft:iron_helmet", "minecraft:golden_helmet"]);
  out.Chest = pickFirst(["minecraft:netherite_chestplate", "minecraft:diamond_chestplate", "minecraft:iron_chestplate", "minecraft:golden_chestplate"]);
  out.Legs = pickFirst(["minecraft:netherite_leggings", "minecraft:diamond_leggings", "minecraft:iron_leggings", "minecraft:golden_leggings"]);
  out.Feet = pickFirst(["minecraft:netherite_boots", "minecraft:diamond_boots", "minecraft:iron_boots", "minecraft:golden_boots"]);
  return out;
}

const MIRROR_SIM_SLOTS = [
  0, 1, 2, 3, 4, 5, 6, 7,
  9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27,
];

function itemSig(it) {
  return it?.typeId ? `${it.typeId}:${it.amount || 1}` : "";
}

function cloneItem(it, mc) {
  if (!it?.typeId) return undefined;
  if (typeof it.clone === "function") {
    try { return it.clone(); } catch {}
  }
  return mc?.ItemStack ? new mc.ItemStack(it.typeId, it.amount || 1) : it;
}

export function syncPuppetInventory(puppet, sim, mc, rec, now = Date.now()) {
  if (!puppet || !sim || !rec) return;
  if (now - (rec.invSyncAt || 0) < 200) return;
  rec.invSyncAt = now;
  try {
    const pCont = puppet.getComponent?.("minecraft:inventory")?.container;
    const sCont = sim.getComponent?.("minecraft:inventory")?.container;
    if (!pCont || !sCont) return;
    const count = Math.min(pCont.size, MIRROR_SIM_SLOTS.length);
    if (!rec.lastMirror) {
      rec.lastMirror = new Array(count).fill("");
      for (let i = 0; i < count; i++) {
        const sIt = sCont.getItem(MIRROR_SIM_SLOTS[i]);
        pCont.setItem(i, cloneItem(sIt, mc));
        rec.lastMirror[i] = itemSig(sIt);
      }
      return;
    }
    for (let i = 0; i < count; i++) {
      const sSlot = MIRROR_SIM_SLOTS[i];
      const pIt = pCont.getItem(i);
      const sIt = sCont.getItem(sSlot);
      const pSig = itemSig(pIt);
      const sSig = itemSig(sIt);
      const prev = rec.lastMirror[i] || "";
      if (pSig !== prev) {
        sCont.setItem(sSlot, cloneItem(pIt, mc));
        rec.lastMirror[i] = pSig;
      } else if (sSig !== prev) {
        pCont.setItem(i, cloneItem(sIt, mc));
        rec.lastMirror[i] = sSig;
      }
    }
  } catch {}
}

const PUPPET_REPLACEITEM_SLOTS = Object.freeze({
  Mainhand: "slot.weapon.mainhand",
  Offhand: "slot.weapon.offhand",
  Head: "slot.armor.head",
  Chest: "slot.armor.chest",
  Legs: "slot.armor.legs",
  Feet: "slot.armor.feet",
});

function applyPuppetSlotEquipment(puppet, eq, slotName, typeId, mc) {
  let applied = false;
  const cmdSlot = PUPPET_REPLACEITEM_SLOTS[slotName];
  if (cmdSlot && typeof puppet?.runCommand === "function") {
    try {
      const itemArg = typeId ? `${typeId} 1` : "air";
      puppet.runCommand(`replaceitem entity @s ${cmdSlot} 0 ${itemArg}`);
      applied = true;
    } catch {}
  }
  if (eq && typeof eq.setEquipment === "function" && mc?.EquipmentSlot && mc?.ItemStack) {
    try {
      const slotKey = mc.EquipmentSlot[slotName] ?? slotName;
      eq.setEquipment(slotKey, typeId ? new mc.ItemStack(typeId, 1) : undefined);
      applied = true;
    } catch {}
  }
  return applied;
}

export function syncPuppetEquipment(puppet, sim, mc, rec, opts = {}) {
  if (!puppet || !sim) return;
  try {
    const simCont = sim.getComponent?.("minecraft:inventory")?.container;
    const eq = puppet.getComponent?.("minecraft:equippable");
    const canCommand = typeof puppet.runCommand === "function";
    const canEq = !!(eq && typeof eq.setEquipment === "function" && mc?.EquipmentSlot && mc?.ItemStack);
    if (!simCont || (!canCommand && !canEq)) return;

    const selItem = (Number.isInteger(sim.selectedSlotIndex) && sim.selectedSlotIndex !== 8)
      ? simCont.getItem(sim.selectedSlotIndex)
      : null;
    const toolId = selItem?.typeId || opts?.displayToolId || bestDisplayToolId(simCont) || null;
    if (toolId !== rec.lastToolId) {
      applyPuppetSlotEquipment(puppet, eq, "Mainhand", toolId, mc);
      rec.lastToolId = toolId;
    }

    const virtualArmor = opts?.equippedArmor || sim.__lizeEquippedArmor || null;
    const fallbackArmor = virtualArmor ? null : pickArmorBySlot(simCont);
    rec.lastArmor ||= { Head: null, Chest: null, Legs: null, Feet: null, Offhand: null };
    for (const sl of ["Head", "Chest", "Legs", "Feet", "Offhand"]) {
      let tid = null;
      if (virtualArmor) {
        tid = virtualArmor[sl]?.typeId || null;
      } else if (fallbackArmor && sl !== "Offhand") {
        tid = fallbackArmor[sl] || null;
      }
      if (tid !== rec.lastArmor[sl]) {
        applyPuppetSlotEquipment(puppet, eq, sl, tid, mc);
        rec.lastArmor[sl] = tid;
      }
    }
  } catch {}
}

export function cleanupOrphanPuppets(world, keepEntityIds = null) {
  if (!world || typeof world.getDimension !== "function") return 0;
  let removed = 0;
  for (const dimId of ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]) {
    try {
      const dim = world.getDimension(dimId);
      const list = dim?.getEntities?.({ type: "lize:lize" }) || [];
      for (const e of list) {
        if (keepEntityIds && e?.id && keepEntityIds.has(e.id)) continue;
        try { e.remove?.(); removed++; } catch {}
      }
    } catch {}
  }
  return removed;
}

export function computeGestureRotation(baseRot, sp, obs, g, now, activeBreak, moving = false) {
  let rot = { x: Number.isFinite(baseRot?.x) ? baseRot.x : 0, y: Number.isFinite(baseRot?.y) ? baseRot.y : 0 };
  if (!g || !sp || activeBreak) return rot;

  const isIdle = !moving && !activeBreak;
  if (isIdle) {
    if (g.idleSinceMs === null) g.idleSinceMs = now;
  } else {
    g.idleSinceMs = null;
  }
  const idleSustainedMs = g.idleSinceMs !== null ? Math.max(0, now - g.idleSinceMs) : 0;

  // 1. Affect gaze hint (owner or threat)
  if (g.gazeHint && now <= g.gazeHint.untilMs && obs) {
    const tgt = (g.gazeHint.target === "owner" || g.gazeHint.target === "owner_face")
      ? obs.ownerPos
      : (obs.nearestCreeper || obs.nearestHostile || null);
    if (tgt) {
      const gr = gazeRotation(sp, { x: tgt.x, y: tgt.y + 1.4, z: tgt.z });
      if (gr) rot = gr;
    }
  }

  // 2. Enderman gaze aversion (POLISH-ANIM-ENDERAVERT-01)
  try {
    const em = obs?.nearestEnderman || null;
    if (em && g.enderavert) {
      const gr = gazeRotation(sp, { x: em.x, y: em.y + 2.5, z: em.z });
      const relYaw = gr ? wrapEnderavertYawDeg(gr.y - rot.y) : undefined;
      noteEnderavert(g.enderavert, {
        hasTarget: true,
        dist: em.dist,
        relYawDeg: relYaw,
        inWater: !!obs.inWater,
        nowMs: now,
      }, now);
    } else if (g.enderavert?.active) {
      noteEnderavert(g.enderavert, { hasTarget: false, nowMs: now }, now);
    }
    const ea = g.enderavert ? sampleEnderavert(g.enderavert, now) : null;
    if (ea?.active) {
      rot = {
        x: clampPitch(rot.x + (ea.gazePitchDeg || 0)),
        y: wrapEnderavertYawDeg(rot.y + (ea.gazeYawOffsetDeg || 0)),
      };
    }
  } catch {}

  // 3. Order accepted look + nod (POLISH-ANIM-ORDERLOOK-01)
  try {
    const ol = g.orderLook ? sampleOrderLook(g.orderLook, now) : null;
    if (ol?.active) {
      if (obs?.ownerPos) {
        const gr = gazeRotation(sp, { x: obs.ownerPos.x, y: obs.ownerPos.y + 1.5, z: obs.ownerPos.z });
        if (gr) rot = gr;
      }
      rot = { x: clampPitch(rot.x + (ol.pitchDeg || 0)), y: rot.y };
    }
  } catch {}

  // 4. Heed chat turn (POLISH-ANIM-HEED-01)
  try {
    const hd = g.heed ? sampleHeed(g.heed, now) : null;
    if (hd?.active) {
      rot = {
        x: applyHeedPitch(rot.x, hd.gazePitchDeg),
        y: applyHeedYaw(rot.y, hd.gazeYawOffsetDeg),
      };
    }
  } catch {}

  // 5. Deliver bow, chest deposit nod, homebow & post-mining dustoff
  if (g.deliverBowAt !== null && isDeliverBowActive(g.deliverBowAt, now)) {
    rot = { x: applyDeliverBowPitch(rot.x, now - g.deliverBowAt), y: rot.y };
  }
  if (g.nodAt !== null && isNodActive(g.nodAt, now)) {
    rot = { x: applyNodPitch(rot.x, now - g.nodAt), y: rot.y };
  }
  try {
    const hb = g.homebow ? sampleHomebow(g.homebow, now) : null;
    if (hb?.active) rot = { x: clampPitch(rot.x + hb.pitchDeg), y: rot.y };
  } catch {}
  try {
    const df = g.dustoff ? sampleDustoff(g.dustoff, now) : null;
    if (df?.active) rot = { x: clampPitch(rot.x + df.pitchDeg), y: wrapEnderavertYawDeg(rot.y + df.yawDeg) };
  } catch {}

  // 6. Tier 2 ambient observations (throttled to ~250ms)
  if (now - (g.lastAmbientSampleAt || 0) >= 250) {
    g.lastAmbientSampleAt = now;
    try {
      if (g.idle) {
        let ownerYawRel = null;
        if (obs?.ownerPos) {
          const gr = gazeRotation(sp, { x: obs.ownerPos.x, y: obs.ownerPos.y + 1.5, z: obs.ownerPos.z });
          if (gr) ownerYawRel = wrapEnderavertYawDeg(gr.y - rot.y);
        }
        noteIdle(g.idle, {
          idle: isIdle,
          mode: obs?.ownerPos && (obs.ownerDist ?? 99) <= 8 ? "owner_wait" : "free",
          ownerYawRelDeg: ownerYawRel,
          inWater: !!obs?.inWater,
          inCombat: (obs?.visibleHostiles || 0) > 0,
        }, now);
      }
      if (g.nightwatch && obs) {
        noteNightwatch(g.nightwatch, {
          phase: inferDayPhase(obs.timeOfDay),
          idleSustainedMs,
          inCombat: (obs.visibleHostiles || 0) > 0,
          inWater: !!obs.inWater,
          nowMs: now,
        });
      }
      if (g.shiver && obs) {
        noteShiverSample(g.shiver, {
          cold: COLD_BIOME_RE.test(obs.biomeId || ""),
          busy: activeBreak,
          moving,
          suppressed: (obs.visibleHostiles || 0) > 0 || !!obs.inWater,
          nowMs: now,
        });
      }
      if (g.darkEntry && obs) {
        const approxLight = sp.y < 52 ? 5 : (inferDayPhase(obs.timeOfDay) === "night" ? 7 : 13);
        const res = noteDarkEntry(g.darkEntry, {
          band: lightBandOf(approxLight),
          inCombat: (obs.visibleHostiles || 0) > 0,
          inWater: !!obs.inWater,
          nowMs: now,
        });
        if (res?.state) g.darkEntry = res.state;
      }
      if (g.wakestretch) {
        noteWakestretch(g.wakestretch, {
          idle: isIdle,
          inCombat: (obs?.visibleHostiles || 0) > 0,
          inWater: !!obs?.inWater,
        }, now);
      }
      if (g.homesight && obs && typeof obs.homeDist === "number") {
        noteHomesight(g.homesight, {
          distHome: obs.homeDist,
          homeRegistered: !!obs.homePos,
          dimensionSame: true,
          suppressed: (obs.visibleHostiles || 0) > 0,
        }, now);
      }
      if (g.sleepwatch && obs) {
        noteSleepwatch(g.sleepwatch, {
          ownerSleeping: !!obs.ownerSleeping,
          ownerDist: obs.ownerDist,
          suppressed: (obs.visibleHostiles || 0) > 0 || !!obs.inWater,
          nowMs: now,
        });
      }
      if (g.rainShelter && obs) {
        noteRainShelter(g.rainShelter, {
          isRaining: !!obs.isRaining,
          exposedToSky: !!obs.exposedToSky,
          idle: isIdle,
          inCombat: (obs.visibleHostiles || 0) > 0,
          inWater: !!obs.inWater,
          shelterYawDeg: 30,
          nowMs: now,
        });
      }
      if (obs && typeof obs.ownerDist === "number") {
        if (shouldLookback({
          prevDist: g.prevOwnerDist,
          dist: obs.ownerDist,
          lastFiredMs: g.lastLookbackAt,
          nowMs: now,
          moving,
          danger: (obs.visibleHostiles || 0) > 0,
          inWater: !!obs.inWater,
        })) {
          g.lookbackAt = now;
          g.lastLookbackAt = now;
        }
        g.prevOwnerDist = obs.ownerDist;
      }
    } catch {}
  }

  // 7. Apply Tier 2 ambient gaze overlays (darkentry, nightwatch, idle, shiver)
  try {
    if (g.darkEntry) {
      const de = applyDarkEntry(rot.x, rot.y, g.darkEntry, now);
      rot = { x: de.pitch, y: wrapEnderavertYawDeg(de.yaw) };
    }
  } catch {}
  try {
    const nw = g.nightwatch ? sampleNightwatch(g.nightwatch, now) : null;
    if (nw?.active) {
      rot = { x: clampPitch(rot.x + nw.pitchDeg), y: wrapEnderavertYawDeg(rot.y + nw.yawDeg) };
    }
  } catch {}
  try {
    const idl = g.idle ? sampleIdle(g.idle, now) : null;
    if (idl?.active) {
      rot = {
        x: clampPitch(rot.x + (idl.gazePitchDeg || 0)),
        y: wrapEnderavertYawDeg(rot.y + (idl.gazeYawRelDeg || 0)),
      };
    }
  } catch {}
  try {
    if (g.shiver?.startedAtMs != null && isShiverActive(g.shiver.startedAtMs, now)) {
      rot = { x: rot.x, y: applyShiverYaw(rot.y, now - g.shiver.startedAtMs) };
    }
  } catch {}
  try {
    if (g.flinchAt !== null && isFlinchActive(g.flinchAt, now)) {
      rot = { x: applyFlinchPitch(rot.x, now - g.flinchAt), y: rot.y };
    }
  } catch {}
  try {
    if (g.lookbackAt !== null && isLookbackActive(g.lookbackAt, now) && obs?.ownerPos) {
      const gr = gazeRotation(sp, { x: obs.ownerPos.x, y: obs.ownerPos.y + 1.5, z: obs.ownerPos.z });
      if (gr) rot = { x: rot.x, y: applyLookbackYaw(rot.y, gr.y, now - g.lookbackAt) };
    }
  } catch {}
  try {
    const sw = g.sleepwatch ? sampleSleepwatch(g.sleepwatch, now) : null;
    if (sw?.active) rot = { x: clampPitch(rot.x + sw.pitchDeg), y: rot.y };
  } catch {}
  try {
    const hs = g.homesight ? sampleHomesight(g.homesight, now) : null;
    if (hs?.active) rot = { x: clampPitch(rot.x + hs.pitchDeg), y: rot.y };
  } catch {}
  try {
    const rs = g.rainShelter ? sampleRainShelter(g.rainShelter, now) : null;
    if (rs?.active) rot = { x: clampPitch(rot.x + (rs.pitchDeg || 0)), y: wrapEnderavertYawDeg(rot.y + (rs.yawDeg || 0)) };
  } catch {}
  try {
    const ws = g.wakestretch ? wakestretchCurrent(g.wakestretch, now) : null;
    if (ws?.active) rot = { x: clampPitch(rot.x + ws.pitchDeg), y: wrapEnderavertYawDeg(rot.y + ws.yawDeg) };
  } catch {}

  return rot;
}

export function attachLizeVisualPuppet({ hooks, system, mc } = {}) {
  const puppets = new Map(); // simId -> { entity, ownerId, lastPos, lastRot, lastAnim, lastTag, lastLent, lastToolId, lastArmor, invisAt, gestures }
  const warnedErrKeys = new Set();
  function warnOncePuppetErr(where, err) {
    const msg = String(err?.message || err || "");
    const key = `${where}:${msg}`;
    if (warnedErrKeys.has(key)) return;
    warnedErrKeys.add(key);
    console.warn(`[LIZE_ERR] ${where}: ${msg}`);
  }

  function applySimInvisibility(sim) {
    try { sim.addEffect?.("invisibility", 20 * 60 * 60, { amplifier: 0, showParticles: false }); } catch (err) { warnOncePuppetErr("applySimInvisibility.invisibility", err); }
    try { sim.triggerEvent?.("lize:become_bot"); } catch (err) { warnOncePuppetErr("applySimInvisibility.become_bot", err); }
    try { sim.nameTag = ""; } catch {}
    clearSimPhysicalArmor(sim, mc);
  }

  function removePuppet(simId) {
    const rec = puppets.get(simId);
    if (!rec) return;
    puppets.delete(simId);
    try { if (isEntityValid(rec.entity)) rec.entity.remove?.(); } catch {}
  }

  function spawnPuppetFor(id, sim, dim, label = "待機中", name = "リゼ", ownerId = null, equipOpts = null) {
    if (!sim || !dim || typeof dim.spawnEntity !== "function") return null;
    try {
      const loc = sim.location;
      const entity = dim.spawnEntity("lize:lize", loc);
      const tag = `${name || "リゼ"} [${label || "待機中"}]`;
      try { entity.nameTag = tag; } catch {}
      try { entity.setProperty?.("lize:anim", "idle"); } catch {}
      try { entity.setProperty?.("lize:lent", false); } catch {}
      const rec = {
        entity,
        ownerId,
        lastPos: loc ? { x: loc.x, y: loc.y, z: loc.z } : null,
        lastRot: { x: 0, y: 0 },
        lastAnim: "idle",
        lastTag: tag,
        lastLent: false,
        lastToolId: undefined,
        lastArmor: { Head: null, Chest: null, Legs: null, Feet: null, Offhand: null },
        invisAt: Date.now(),
        gestures: createGestureState(),
      };
      syncPuppetEquipment(entity, sim, mc, rec, equipOpts || {});
      puppets.set(id, rec);
      return rec;
    } catch {
      return null;
    }
  }

  function emitBreathParticles(dim, sp, rot, obs, g, now) {
    if (!dim || typeof dim.spawnParticle !== "function" || !sp || !obs || !g) return;
    try {
      const cold = COLD_BIOME_RE.test(obs.biomeId || "");
      if (noteBreathCold(g.coldBreath, { cold, inWater: !!obs.inWater, submerged: !!obs.headSubmerged }, now)) {
        const off = breathColdOffset(rot.y);
        const cnt = breathColdParticleCount(g.coldBreath.fireCount);
        for (let i = 0; i < cnt; i++) {
          try {
            dim.spawnParticle("minecraft:basic_smoke_particle", {
              x: sp.x + off.x,
              y: sp.y + 1.45 + off.y,
              z: sp.z + off.z,
            });
          } catch {}
        }
      }
    } catch {}

    try {
      const res = stepBubblebreath(g.bubbleBreath, { inWater: !!obs.headSubmerged }, now);
      if (res?.fired) {
        const off = bubblebreathOffset(rot.y);
        for (let i = 0; i < (res.particleCount || 1); i++) {
          try {
            dim.spawnParticle(BUBBLEBREATH_PARTICLE_ID, {
              x: sp.x + off.x,
              y: sp.y + off.y,
              z: sp.z + off.z,
            });
          } catch {}
        }
      }
    } catch {}
  }

  function syncPuppetFrame(p) {
    if (!p?.id || !p?.sim || !p?.dim) return;
    if (!CONFIG.LIZE_ENABLED || !CONFIG.LIZE_VISUAL_PUPPET) {
      removePuppet(p.id);
      return;
    }
    const now = Date.now();
    let rec = puppets.get(p.id);
    if (!rec || !isEntityValid(rec.entity) || rec.entity.dimension?.id !== p.dim.id) {
      removePuppet(p.id);
      applySimInvisibility(p.sim);
      rec = spawnPuppetFor(p.id, p.sim, p.dim, p.label || "待機中", p.name || "リゼ", p.ownerId || null, {
        equippedArmor: p.equippedArmor || p.st?.equippedArmor || p.sim?.__lizeEquippedArmor || null,
        displayToolId: p.displayToolId || p.st?.displayToolId || null,
      });
      if (!rec) return;
    }
    if (p.ownerId && !rec.ownerId) rec.ownerId = p.ownerId;

    if (now - rec.invisAt >= 30000) {
      applySimInvisibility(p.sim);
      rec.invisAt = now;
    } else {
      try { if (p.sim.nameTag) p.sim.nameTag = ""; } catch {}
    }

    const sp = p.sp || p.sim.location;
    const horiz = (sp && rec.lastPos) ? Math.hypot(sp.x - rec.lastPos.x, sp.z - rec.lastPos.z) : 0;
    const isMoving = !!(p.moving || horiz > 0.04);
    const isActionSwing = !!(p.activeBreak || p.activeCombatSwing);

    if (sp) {
      let rot = { x: 0, y: 0 };
      try { rot = p.sim.getRotation?.() || rot; } catch {}
      if (CONFIG.LIZE_GESTURES) {
        rot = computeGestureRotation(rot, sp, p.obs, rec.gestures, now, isActionSwing, isMoving);
        emitBreathParticles(p.dim, sp, rot, p.obs, rec.gestures, now);
      }
      rec.lastRot = rot;
      try { rec.entity.teleport?.(sp, { rotation: rot, dimension: p.dim }); } catch {}
      rec.lastPos = { x: sp.x, y: sp.y, z: sp.z };
    }

    syncPuppetInventory(rec.entity, p.sim, mc, rec, now);
    syncPuppetEquipment(rec.entity, p.sim, mc, rec, {
      equippedArmor: p.equippedArmor || p.st?.equippedArmor || p.sim?.__lizeEquippedArmor || null,
      displayToolId: p.displayToolId || p.st?.displayToolId || null,
    });

    const anim = isActionSwing ? "work" : (isMoving ? "walk" : "idle");
    if (anim !== rec.lastAnim) {
      try { rec.entity.setProperty?.("lize:anim", anim); } catch {}
      rec.lastAnim = anim;
    }

    if (rec.lastLent !== false) {
      try { rec.entity.setProperty?.("lize:lent", false); } catch {}
      rec.lastLent = false;
    }

    const tag = `${p.name || "リゼ"} [${p.label || "待機中"}]`;
    if (tag !== rec.lastTag) {
      try { rec.entity.nameTag = tag; } catch {}
      rec.lastTag = tag;
    }
  }

  if (hooks) {
    hooks.on("bot:spawned", (p) => {
      if (!CONFIG.LIZE_ENABLED || !CONFIG.LIZE_VISUAL_PUPPET) return;
      if (!p?.id || !p?.sim || !p?.dim) return;
      applySimInvisibility(p.sim);
      removePuppet(p.id);
      spawnPuppetFor(p.id, p.sim, p.dim, p.label || "待機中", p.name || "リゼ", p.ownerId || null, {
        equippedArmor: p.equippedArmor || p.st?.equippedArmor || p.sim?.__lizeEquippedArmor || null,
        displayToolId: p.displayToolId || p.st?.displayToolId || null,
      });
    });

    hooks.on("bot:visual_tick", syncPuppetFrame);
    hooks.on("bot:motion_tick", syncPuppetFrame);

    hooks.on("combat:creeper", (p) => {
      if (!CONFIG.LIZE_GESTURES || !p?.id) return;
      const rec = puppets.get(p.id);
      if (!rec) return;
      const now = Date.now();
      if (shouldFlinch({ typeId: "minecraft:creeper", distance: 4, appeared: true, lastFiredMs: rec.gestures.lastFlinchAt, nowMs: now })) {
        rec.gestures.flinchAt = now;
        rec.gestures.lastFlinchAt = now;
      }
    });

    hooks.on("mine:done", (p) => {
      const rec = p?.id ? puppets.get(p.id) : null;
      if (rec) rec.gestures.blocksBroken = (rec.gestures.blocksBroken || 0) + 1;
    });

    hooks.on("goal:done", (p) => {
      if (!CONFIG.LIZE_GESTURES || !p?.id) return;
      const rec = puppets.get(p.id);
      if (!rec) return;
      const now = Date.now();
      const kind = p.goal?.kind === "wood" ? "chop" : "mine";
      const res = noteWorkFinished(rec.gestures.dustoff, {
        nowMs: now,
        blocksBroken: rec.gestures.blocksBroken || 0,
        workKind: kind,
      });
      if (res?.state) rec.gestures.dustoff = res.state;
      rec.gestures.blocksBroken = 0;
    });

    hooks.on("deliver:done", (p) => {
      if (!CONFIG.LIZE_GESTURES || !p?.id) return;
      const rec = puppets.get(p.id);
      if (!rec) return;
      const now = Date.now();
      if (shouldDeliverBow({ delivered: (p.count || 0) > 0, suppressed: false, lastFiredMs: rec.gestures.lastDeliverBowAt, nowMs: now })) {
        rec.gestures.deliverBowAt = now;
        rec.gestures.lastDeliverBowAt = now;
      }
    });

    hooks.on("chest:deposited", (p) => {
      if (!CONFIG.LIZE_GESTURES || !p?.id) return;
      const rec = puppets.get(p.id);
      if (!rec) return;
      const now = Date.now();
      if (shouldNod({ moved: p.count || 0, lastFiredMs: rec.gestures.lastNodAt, nowMs: now })) {
        rec.gestures.nodAt = now;
        rec.gestures.lastNodAt = now;
      }
      const hb = noteHomeArrival(rec.gestures.homebow, { nowMs: now, deposited: (p.count || 0) > 0 });
      if (hb?.state) rec.gestures.homebow = hb.state;
    });

    hooks.on("lize:chat_heard", (p) => {
      if (!CONFIG.LIZE_GESTURES || !p?.ownerId) return;
      const now = p.nowMs || Date.now();
      const ploc = p.player?.location || null;
      for (const rec of puppets.values()) {
        if (rec.ownerId !== p.ownerId || !rec.lastPos || !ploc) continue;
        const dist = Math.hypot(ploc.x - rec.lastPos.x, ploc.y - rec.lastPos.y, ploc.z - rec.lastPos.z);
        const gr = gazeRotation(rec.lastPos, { x: ploc.x, y: ploc.y + 1.5, z: ploc.z });
        if (!gr) continue;
        const relYaw = wrapEnderavertYawDeg(gr.y - (rec.lastRot?.y || 0));
        noteHeed(rec.gestures.heed, { spoken: true, dist, relYawDeg: relYaw, nowMs: now });
      }
    });

    hooks.on("lize:order_accepted", (p) => {
      if (!CONFIG.LIZE_GESTURES || !p?.ownerId) return;
      const now = p.nowMs || Date.now();
      const ploc = p.player?.location || null;
      for (const rec of puppets.values()) {
        if (rec.ownerId !== p.ownerId || !rec.lastPos || !ploc) continue;
        const dist = Math.hypot(ploc.x - rec.lastPos.x, ploc.y - rec.lastPos.y, ploc.z - rec.lastPos.z);
        const res = noteOrderAccepted(rec.gestures.orderLook, { nowMs: now, dist, suppressed: false, danger: false, falling: false });
        if (res?.state) rec.gestures.orderLook = res.state;
      }
    });

    hooks.on("lize:gaze_hint", (p) => {
      if (!CONFIG.LIZE_GESTURES || !p?.id || !p?.gaze) return;
      const rec = puppets.get(p.id);
      if (!rec) return;
      rec.gestures.gazeHint = { target: p.gaze, untilMs: (p.nowMs || Date.now()) + 3000 };
    });

    hooks.on("bot:respawn", (p) => {
      if (p?.sim) applySimInvisibility(p.sim);
    });
    hooks.on("bot:despawned", (p) => {
      if (p?.id) removePuppet(p.id);
    });
  }

  function reconcilePuppets(world, activeBotIds) {
    if (activeBotIds) {
      for (const simId of [...puppets.keys()]) {
        if (!activeBotIds.has(simId)) removePuppet(simId);
      }
    }
    const keepIds = new Set();
    for (const [simId, rec] of [...puppets.entries()]) {
      if (!isEntityValid(rec?.entity)) {
        puppets.delete(simId);
        continue;
      }
      if (rec.entity?.id) keepIds.add(rec.entity.id);
    }
    return cleanupOrphanPuppets(world, keepIds);
  }

  return { puppets, removePuppet, reconcilePuppets };
}
