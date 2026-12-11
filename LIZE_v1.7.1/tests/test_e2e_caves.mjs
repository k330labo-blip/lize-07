// tests/test_e2e_caves.mjs — Cave & lava-lake regression stress harness (Node pre-BDS check)
// Env vars: CAVES=4|8 SEEDS=60 NB=1 GOAL=ダイヤ NEED=3 CYC=6000 DIA=15 IRON=100 COAL=100 LAVA=3 TRACE=<seed>

import assert from "node:assert/strict";
import { createDefaultTaskRunner, stepTaskRunner } from "../BP/scripts/lize_core/task_runner.js";
import { parseGoalCommand } from "../BP/scripts/lize_core/tasks.js";
import { createTargetGateState, banTargetCell, isTargetBanned, markMentalBlocked, pickScaffoldBlockId } from "../BP/scripts/lize_core/trackers.js";
import { createLizeNavState } from "../BP/scripts/lize_nav/pathfinder.js";
import { tickLizeNav } from "../BP/scripts/lize_nav/executor.js";
import { resolveLineOfSightBreakCell } from "../BP/scripts/lize_nav/los.js";
import { LAVA_RE, PASSABLE_RE } from "../BP/scripts/lize_nav/blocks.js";

const CAVE_PCT = Number(process.env.CAVES ?? 8);
const LAVA_PCT = Number(process.env.LAVA ?? 3);
const SEEDS = Number(process.env.SEEDS ?? 60);
const NB = Number(process.env.NB ?? 1);
const GOAL = process.env.GOAL || "ダイヤ";
const NEED = Number(process.env.NEED ?? 3);
const CYC = Number(process.env.CYC ?? 6000);
const DIA_RATE = Number(process.env.DIA ?? 15);
const IRON_RATE = Number(process.env.IRON ?? 100);
const COAL_RATE = Number(process.env.COAL ?? 100);
const TRACE_SEED = Number(process.env.TRACE ?? 0);

function hash3(seed, x, y, z) {
  let h = (seed * 374761393 + x * 668265263 + y * 2147483647 + z * 1274126177) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967296;
}

function makeCaveWorld(seed) {
  const broken = new Map();
  const baseSurfY = 64 + Math.floor(hash3(seed, 1, 0, 1) * 4);
  const key = (x, y, z) => `${x},${y},${z}`;

  const readId = (x, y, z) => {
    const k = key(x, y, z);
    if (broken.has(k)) return broken.get(k);
    if (y <= -63) return "minecraft:bedrock";
    if (y > baseSurfY + 12) return "minecraft:air";
    const hTree = hash3(seed + 7, x, 0, z);
    if (y >= baseSurfY && y <= baseSurfY + 4 && hTree < 0.045 && (Math.abs(x) > 2 || Math.abs(z) > 2)) {
      return "minecraft:oak_log";
    }
    if (y >= baseSurfY) return "minecraft:air";
    if (y === baseSurfY - 1) return "minecraft:grass_block";
    if (y >= baseSurfY - 4) return "minecraft:dirt";

    // Lava lakes at y <= -55 (realistic Bedrock overworld lava sea)
    if (y <= -55) {
      const hLake = hash3(seed + 41, Math.floor(x / 4), Math.floor(y / 2), Math.floor(z / 4));
      if (hLake < 0.35) return "minecraft:lava";
    }

    // Caves & water/lava pockets underground (avoid spawn column x=0,z=0)
    if (y < baseSurfY - 6 && (Math.abs(x) > 1 || Math.abs(z) > 1)) {
      const hCave = hash3(seed + 53, Math.floor(x / 2), Math.floor(y / 2), Math.floor(z / 2));
      if (hCave < CAVE_PCT / 100) {
        if (y <= -54) return "minecraft:lava";
        if (y >= 8 && y <= 14 && hash3(seed + 59, Math.floor(x / 2), 0, Math.floor(z / 2)) < 0.35) return "minecraft:water";
        return "minecraft:air";
      }
      const hLava = hash3(seed + 67, x, y, z);
      if (hLava < LAVA_PCT / 1000) return "minecraft:lava";
    }

    // Realistic-density ores
    const rOre = hash3(seed + 19, x, y, z);
    if (y <= -48 && y >= -59 && rOre < DIA_RATE / 10000) return "minecraft:deepslate_diamond_ore";
    if (y >= 8 && y <= 28 && rOre < IRON_RATE / 10000) return "minecraft:iron_ore";
    if (y >= 32 && y <= 58 && rOre < COAL_RATE / 10000) return "minecraft:coal_ore";
    return y < 0 ? "minecraft:deepslate" : "minecraft:stone";
  };

  const breakBlock = (cell) => {
    const id = readId(cell.x, cell.y, cell.z);
    if (!id || id === "minecraft:air" || id === "minecraft:bedrock") return null;
    broken.set(key(cell.x, cell.y, cell.z), "minecraft:air");
    if (/_log$/.test(id)) return id;
    if (/diamond_ore/.test(id)) return "minecraft:diamond";
    if (/iron_ore/.test(id)) return "minecraft:raw_iron";
    if (/coal_ore/.test(id)) return "minecraft:coal";
    if (/deepslate/.test(id)) return "minecraft:cobbled_deepslate";
    if (/stone/.test(id)) return "minecraft:cobblestone";
    return id;
  };

  const placeBlock = (cell, typeId) => {
    const id = readId(cell.x, cell.y, cell.z);
    if (!id || LAVA_RE.test(id) || PASSABLE_RE.test(id)) {
      broken.set(key(cell.x, cell.y, cell.z), typeId);
      return true;
    }
    return false;
  };

  return { readId, breakBlock, placeBlock, baseSurfY };
}

function pickTier(inv) {
  if ((inv["minecraft:diamond_pickaxe"] || 0) > 0) return 4;
  if ((inv["minecraft:iron_pickaxe"] || 0) > 0) return 3;
  if ((inv["minecraft:stone_pickaxe"] || 0) > 0) return 2;
  if ((inv["minecraft:wooden_pickaxe"] || 0) > 0) return 1;
  return 0;
}

function applyCraft(inv, rec) {
  const take = (re, n) => {
    let left = n;
    for (const k of Object.keys(inv)) {
      if (!re.test(k) || !inv[k]) continue;
      const d = Math.min(inv[k], left);
      inv[k] -= d;
      left -= d;
      if (left <= 0) break;
    }
    return left === 0;
  };
  if (rec === "planks" && take(/_log$/, 1)) { inv["minecraft:oak_planks"] = (inv["minecraft:oak_planks"] || 0) + 4; return true; }
  if (rec === "sticks" && take(/_planks$/, 2)) { inv["minecraft:stick"] = (inv["minecraft:stick"] || 0) + 4; return true; }
  if (rec === "wooden_pickaxe" && take(/_planks$/, 3) && take(/^minecraft:stick$/, 2)) { inv["minecraft:wooden_pickaxe"] = (inv["minecraft:wooden_pickaxe"] || 0) + 1; return true; }
  if (rec === "stone_pickaxe" && take(/^minecraft:(cobblestone|cobbled_deepslate)$/, 3) && take(/^minecraft:stick$/, 2)) { inv["minecraft:stone_pickaxe"] = (inv["minecraft:stone_pickaxe"] || 0) + 1; return true; }
  if (rec === "iron_pickaxe" && take(/^minecraft:iron_ingot$/, 3) && take(/^minecraft:stick$/, 2)) { inv["minecraft:iron_pickaxe"] = (inv["minecraft:iron_pickaxe"] || 0) + 1; return true; }
  if (rec === "smelt_iron" && take(/^minecraft:raw_iron$/, 1) && (take(/^minecraft:(coal|charcoal)$/, 1) || take(/_planks$/, 2))) { inv["minecraft:iron_ingot"] = (inv["minecraft:iron_ingot"] || 0) + 1; return true; }
  return false;
}

let cleared = 0;
let finalStalled = 0;
let lavaPlugs = 0;
const t0 = Date.now();
const goalSpec = parseGoalCommand(`${GOAL} ${NEED}`) || parseGoalCommand(GOAL);

for (let seed = 1; seed <= SEEDS; seed++) {
  const w = makeCaveWorld(seed);
  const ownerId = `cave_owner_${seed}`;
  const bots = Array.from({ length: NB }, (_, i) => ({
    id: `cb_${seed}_${i}`,
    idx: i,
    pos: { x: 0.5 + i, y: w.baseSurfY, z: 0.5 },
    inv: {},
    runner: createDefaultTaskRunner(i),
    lizeNav: createLizeNavState(),
    gate: createTargetGateState(),
    lastScore: 0,
    lastProgressCyc: 0,
  }));

  let reached = false;
  for (let cyc = 0; cyc < CYC; cyc++) {
    const simNow = 100000 + cyc * 200;
    for (const b of bots) {
      const act = stepTaskRunner(b.runner, {
        goalSpec,
        botPos: b.pos,
        readId: w.readId,
        invCounts: b.inv,
        pickLevel: pickTier(b.inv),
        gate: b.gate,
        ownerId,
        botId: b.id,
        dimId: "minecraft:overworld",
        surfaceY: w.baseSurfY,
        xray: true,
        nowMs: simNow,
        hpRatio: 1,
        squadSize: NB,
      });

      if (TRACE_SEED === seed && cyc % 150 === 0) {
        console.log("TRACE", { seed, cyc, pos: [Math.floor(b.pos.x), Math.floor(b.pos.y), Math.floor(b.pos.z)], op: act.op, reason: act.reason, dia: b.inv["minecraft:diamond"] || 0, iron: b.inv["minecraft:iron_ingot"] || 0 });
      }

      if (act.op === "craft" || act.op === "smelt_iron") {
        applyCraft(b.inv, act.op === "smelt_iron" ? "smelt_iron" : act.recipe);
      } else if (act.op === "place_block" && act.place && act.item) {
        if ((b.inv[act.item] || 0) > 0 && w.placeBlock(act.place, act.item)) {
          b.inv[act.item] -= 1;
          lavaPlugs++;
        }
      } else if (act.op === "break" && act.cell) {
        const los = resolveLineOfSightBreakCell(w.readId, { x: b.pos.x, y: b.pos.y + 1.62, z: b.pos.z }, act.cell);
        const tgt = los.clear ? los.cell : los.occluder;
        if (tgt) {
          const drop = w.breakBlock(tgt);
          if (drop) b.inv[drop] = (b.inv[drop] || 0) + 1;
          if (act.ore && b.runner.chains[4].userState?.oreState) {
            b.runner.chains[4].userState.oreState.lastBrokenOre = { ...act.ore };
          }
        } else {
          banTargetCell(b.gate, act.cell, "los_blocked", simNow);
        }
      } else if (act.op === "goal" && act.goal) {
        const step = tickLizeNav(b.lizeNav, act.goal, {
          readId: w.readId,
          botPos: b.pos,
          pickLevel: pickTier(b.inv),
          allowDig: act.allowDig !== false,
          allowPlace: !!act.allowPlace,
          scaffoldItem: pickScaffoldBlockId(b.inv),
          isBanned: (pt) => isTargetBanned(b.gate, pt, simNow),
          ownerId,
          dimId: "minecraft:overworld",
          botId: b.id,
          nowMs: simNow,
        });
        if (step.act === "move" && step.dest) {
          b.pos = { x: step.dest.x, y: step.dest.y, z: step.dest.z };
        } else if (step.act === "place" && step.place && step.item) {
          if ((b.inv[step.item] || 0) > 0 && w.placeBlock(step.place, step.item)) {
            b.inv[step.item] -= 1;
            if (step.dest) b.pos = { x: step.dest.x, y: step.dest.y, z: step.dest.z };
          }
        } else if (step.act === "break" && step.cell) {
          const los = resolveLineOfSightBreakCell(w.readId, { x: b.pos.x, y: b.pos.y + 1.62, z: b.pos.z }, step.cell);
          const tgt = los.clear ? los.cell : los.occluder;
          if (tgt) {
            const drop = w.breakBlock(tgt);
            if (drop) b.inv[drop] = (b.inv[drop] || 0) + 1;
          } else {
            banTargetCell(b.gate, step.cell, "lize_los", simNow);
          }
        } else if (step.act === "arrived" && act.reason === "wood_frontier" && act.targetCell) {
          markMentalBlocked(ownerId, "minecraft:overworld", act.targetCell.x, act.targetCell.y, act.targetCell.z, simNow);
        } else if (step.act === "failed") {
          if (act.targetCell) banTargetCell(b.gate, act.targetCell, "goal_fail", simNow, !!act.banCol);
          const us = b.runner.chains[4].userState;
          if (us) us.exploreAngle = ((us.exploreAngle || 0) + 1.57) % (Math.PI * 2);
        }
      }

      const score = (b.inv["minecraft:diamond"] || 0) * 1000
        + (b.inv["minecraft:iron_ingot"] || 0) * 50
        + (b.inv["minecraft:raw_iron"] || 0) * 20
        + Math.max(0, w.baseSurfY - Math.floor(b.pos.y));
      if (score > b.lastScore) {
        b.lastScore = score;
        b.lastProgressCyc = cyc;
      }
    }

    const totalDia = bots.reduce((s, b) => s + (b.inv["minecraft:diamond"] || 0), 0);
    if (totalDia >= NEED) { reached = true; break; }
  }
  if (reached) {
    cleared++;
  } else {
    const stalled = bots.every((b) => (CYC - b.lastProgressCyc) >= 1500); // 1500 cyc = 5 min
    if (stalled) finalStalled++;
  }
}

const summary = {
  cavesPct: CAVE_PCT,
  lavaPct: LAVA_PCT,
  seeds: SEEDS,
  bots: NB,
  needDiamonds: NEED,
  cleared: `${cleared}/${SEEDS} (${((cleared / SEEDS) * 100).toFixed(1)}%)`,
  finalStalled5m: `${finalStalled}/${SEEDS} (${((finalStalled / SEEDS) * 100).toFixed(1)}%)`,
  lavaPlugs,
  elapsedSec: +((Date.now() - t0) / 1000).toFixed(2),
};
console.log("CAVE STRESS SUMMARY:", JSON.stringify(summary));
assert.ok(cleared / SEEDS >= 0.85, `Cave stress reach rate too low: ${summary.cleared}`);
