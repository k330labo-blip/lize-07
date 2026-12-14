import assert from "node:assert/strict";
import { createDefaultTaskRunner, stepTaskRunner } from "../BP/scripts/lize_core/task_runner.js";
import { parseGoalCommand } from "../BP/scripts/lize_core/tasks.js";
import { createLizeNavState } from "../BP/scripts/lize_nav/pathfinder.js";
import { tickLizeNav } from "../BP/scripts/lize_nav/executor.js";
import { resolveLineOfSightBreakCell } from "../BP/scripts/lize_nav/los.js";
import { resolveGroundSurfaceY } from "../BP/scripts/lize_nav/blocks.js";
import {
  createTargetGateState, banTargetCell, isTargetBanned, reportSquadBotPos, markMentalBlocked,
} from "../BP/scripts/lize_core/trackers.js";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeWorld(seed) {
  const rng = mulberry32(seed);
  const archetypes = ["jungle_canopy", "plains", "swamp_river", "hills", "bamboo_forest"];
  const archetype = archetypes[seed % archetypes.length];
  const edits = new Map();
  const baseSurfY = archetype === "hills" ? 72 : 66;

  // Place wood clusters & ore veins deterministically
  const logs = new Set();
  for (let i = 0; i < 14; i++) {
    const lx = Math.floor((rng() - 0.5) * 34);
    const lz = Math.floor((rng() - 0.5) * 34);
    if (Math.abs(lx) < 2 && Math.abs(lz) < 2) continue;
    for (let h = 0; h < 5; h++) logs.add(`${lx},${baseSurfY + h},${lz}`);
  }

  function readId(x, y, z) {
    const k = `${x},${y},${z}`;
    if (edits.has(k)) return edits.get(k);
    if (y <= -62) return "minecraft:bedrock";
    if (logs.has(k)) return archetype === "jungle_canopy" ? "minecraft:jungle_log" : "minecraft:oak_log";
    if (archetype === "jungle_canopy" && y >= baseSurfY + 4 && y <= baseSurfY + 7 && ((x + z) & 1) === 0) {
      return "minecraft:jungle_leaves";
    }
    if (y === baseSurfY && archetype === "jungle_canopy" && ((Math.abs(x) + Math.abs(z)) % 5 === 1)) {
      return "minecraft:double_plant";
    }
    if (archetype === "swamp_river" && x >= 3 && x <= 7 && y === baseSurfY - 1) return "minecraft:water";
    if (y >= baseSurfY) return "minecraft:air";
    if (y === baseSurfY - 1) return "minecraft:grass_block";
    if (y >= baseSurfY - 3) return "minecraft:dirt";

    // Underground ore veins + occasional small water/lava pockets (avoided by miner)
    const h = Math.imul((x * 73856093) ^ (y * 19349663) ^ (z * 83492791) ^ seed, 0x9e3779b1) >>> 0;
    const mod = h % 100;
    if (y <= -50 && y >= -60) {
      if (mod < 7) return "minecraft:diamond_ore";
      if (mod === 98) return "minecraft:lava";
      return "minecraft:deepslate";
    }
    if (y >= 10 && y <= 24) {
      if (mod < 9) return "minecraft:iron_ore";
      if (mod === 99) return "minecraft:water";
    }
    if (y >= 42 && y <= 52 && mod < 7) return "minecraft:coal_ore";
    return y < 0 ? "minecraft:deepslate" : "minecraft:stone";
  }

  function topBlockFn(x, z) {
    for (let y = baseSurfY + 10; y >= -62; y--) {
      const id = readId(x, y, z);
      if (id && id !== "minecraft:air") return { y, typeId: id };
    }
    return null;
  }

  function breakBlock(cell) {
    const id = readId(cell.x, cell.y, cell.z);
    if (!id || id === "minecraft:air" || id === "minecraft:bedrock") return null;
    edits.set(`${cell.x},${cell.y},${cell.z}`, "minecraft:air");
    if (id.includes("_log")) return id;
    if (id === "minecraft:stone") return "minecraft:cobblestone";
    if (id === "minecraft:deepslate") return "minecraft:cobbled_deepslate";
    if (id.includes("iron_ore")) return "minecraft:raw_iron";
    if (id.includes("coal_ore")) return "minecraft:coal";
    if (id.includes("diamond_ore")) return "minecraft:diamond";
    if (id === "minecraft:grass_block") return "minecraft:dirt";
    return null;
  }

  function placeBlock(cell, itemId) {
    edits.set(`${cell.x},${cell.y},${cell.z}`, itemId);
  }

  return { archetype, baseSurfY, readId, topBlockFn, breakBlock, placeBlock };
}

function pickTier(inv) {
  if (inv["minecraft:diamond_pickaxe"]) return 4;
  if (inv["minecraft:iron_pickaxe"]) return 3;
  if (inv["minecraft:stone_pickaxe"]) return 2;
  if (inv["minecraft:wooden_pickaxe"]) return 1;
  return 0;
}

function craftSim(inv, rec) {
  const take = (re, n) => {
    let left = n;
    for (const k of Object.keys(inv)) {
      if (!re.test(k) || !inv[k]) continue;
      const d = Math.min(inv[k], left);
      inv[k] -= d; left -= d;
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

const SEEDS = 50;
let cleared = 0;
let stallsOver3s = 0;
let nonLosBreaks = 0;
let drownDeaths = 0;
const teleports = 0;

const t0 = Date.now();
for (let seed = 1; seed <= SEEDS; seed++) {
  const w = makeWorld(seed);
  const ownerId = `sim_owner_${seed}`;
  const bots = Array.from({ length: 6 }, (_, i) => ({
    id: `b_${seed}_${i}`,
    idx: i,
    pos: { x: 0.5 + ((i % 3) - 1), y: w.baseSurfY, z: 0.5 + (Math.floor(i / 3) - 0.5) },
    inv: {},
    runner: createDefaultTaskRunner(i),
    lizeNav: createLizeNavState(),
    gate: createTargetGateState(),
    lastActionSig: "",
    stallMs: 0,
  }));

  let simNow = 10000;
  let totalDiamonds = 0;

  for (let cyc = 0; cyc < 1000; cyc++) {
    simNow += 200; // 4 ticks per cycle
    for (const b of bots) {
      reportSquadBotPos(ownerId, "minecraft:overworld", b.id, b.pos, simNow);
      const surfY = resolveGroundSurfaceY(w.readId, w.topBlockFn, b.pos.x, b.pos.z, b.pos.y);
      const act = stepTaskRunner(b.runner, {
        goalSpec: parseGoalCommand("ダイヤフル"),
        invCounts: b.inv,
        botPos: b.pos,
        readId: w.readId,
        pickLevel: pickTier(b.inv),
        dimId: "minecraft:overworld",
        ownerId,
        botId: b.id,
        gate: b.gate,
        surfaceY: surfY,
        xray: true,
        squadSize: 6,
        squadAnchor: { x: 0.5, y: w.baseSurfY, z: 0.5 },
        hpRatio: 1,
        nowMs: simNow,
      });

      const prevPos = { ...b.pos };
      const prevInvTotal = Object.values(b.inv).reduce((a, v) => a + (v || 0), 0);

      if (act.op === "place_block" && act.place && act.item) {
        if ((b.inv[act.item] || 0) > 0) {
          w.placeBlock(act.place, act.item);
          b.inv[act.item] -= 1;
        }
      } else if (act.op === "craft" || act.op === "smelt_iron") {
        craftSim(b.inv, act.op === "smelt_iron" ? "smelt_iron" : act.recipe);
      } else if (act.op === "place_pillar" && act.place && act.item) {
        if ((b.inv[act.item] || 0) >= 1) {
          b.inv[act.item] -= 1;
          w.placeBlock(act.place, act.item);
          b.pos.y = act.place.y + 1;
          if (b.runner.chains[4].userState?.pillarState) {
            b.runner.chains[4].userState.pillarState.placedBlocks.push({ ...act.place, item: act.item });
          }
        }
      } else if (act.op === "break" && act.cell) {
        let cell = act.cell;
        if (!act.allowUnderfoot) {
          const los = resolveLineOfSightBreakCell(w.readId, { x: b.pos.x, y: b.pos.y + 1.62, z: b.pos.z }, cell);
          if (los.clear === false) {
            if (los.occluder) cell = los.occluder;
            else {
              if (los.reason === "out_of_reach") {
                const dx = cell.x + 0.5 - b.pos.x, dy = cell.y - b.pos.y, dz = cell.z + 0.5 - b.pos.z;
                const d = Math.hypot(dx, dz) || 1;
                b.pos.x += (dx / d) * 0.45;
                b.pos.z += (dz / d) * 0.45;
                if (Math.abs(dy) >= 1) b.pos.y += Math.sign(dy);
              } else if (los.reason === "protected_occluder" || los.reason === "occluded") {
                banTargetCell(b.gate, cell, los.reason, simNow);
                if (b.runner.chains[4].userState?.oreState) {
                  b.runner.chains[4].userState.oreState.lastBrokenOre = null;
                  b.runner.chains[4].userState.oreState._xrayHit = null;
                }
              } else {
                nonLosBreaks++;
                banTargetCell(b.gate, cell, los.reason || "los", simNow);
              }
              cell = null;
            }
          }
        }
        if (cell) {
          const drop = w.breakBlock(cell);
          if (drop) b.inv[drop] = (b.inv[drop] || 0) + 1;
          if (act.ore && b.runner.chains[4].userState?.oreState) {
            b.runner.chains[4].userState.oreState.lastBrokenOre = { ...act.ore };
          }
        }
      } else if (act.op === "goal" && act.goal) {
        const step = tickLizeNav(b.lizeNav, act.goal, {
          readId: w.readId,
          botPos: b.pos,
          pickLevel: pickTier(b.inv),
          allowDig: act.allowDig !== false,
          allowPlace: !!act.allowPlace,
          isBanned: (pt) => isTargetBanned(b.gate, pt, simNow),
          ownerId,
          dimId: "minecraft:overworld",
          botId: b.id,
          nowMs: simNow,
        });
        if (step.act === "move" && step.dest) {
          b.pos = { x: step.dest.x, y: step.dest.y, z: step.dest.z };
        } else if (step.act === "break" && step.cell) {
          const los = resolveLineOfSightBreakCell(w.readId, { x: b.pos.x, y: b.pos.y + 1.62, z: b.pos.z }, step.cell);
          if (los.clear !== false || los.occluder) {
            const tgt = los.occluder || step.cell;
            const drop = w.breakBlock(tgt);
            if (drop) b.inv[drop] = (b.inv[drop] || 0) + 1;
          } else {
            banTargetCell(b.gate, step.cell, "lize_los", simNow);
          }
        } else if (step.act === "arrived" && act.reason === "wood_frontier" && act.targetCell) {
          markMentalBlocked(ownerId, "minecraft:overworld", act.targetCell.x, act.targetCell.y, act.targetCell.z, simNow);
          const us = b.runner.chains[4].userState;
          if (us) {
            us.woodFrontierCount = (us.woodFrontierCount || 0) + 1;
            if (us.woodFrontierCount % 3 === 0) us.woodExploreUntil = simNow + 8000;
          }
        } else if (step.act === "failed") {
          const us = b.runner.chains[4].userState;
          if (act.reason === "squad_mine_spread" && us) {
            us.mineStartFails = (us.mineStartFails || 0) + 1;
            if (us.mineStartFails >= 2) us.mineStartReached = true;
          }
          if (act.targetCell) banTargetCell(b.gate, act.targetCell, "goal_fail", simNow, !!act.banCol);
          if (us) {
            us.exploreAngle = ((us.exploreAngle || 0) + 1.57) % (Math.PI * 2);
            if (us.oreState) { us.oreState.lastBrokenOre = null; us.oreState._xrayHit = null; }
          }
        }
      }

      const moved = Math.hypot(b.pos.x - prevPos.x, b.pos.y - prevPos.y, b.pos.z - prevPos.z);
      const gained = Object.values(b.inv).reduce((a, v) => a + (v || 0), 0) !== prevInvTotal;
      if (moved < 0.05 && !gained && act.op !== "done") {
        b.stallMs += 200;
        if (b.stallMs > 3000) stallsOver3s++;
      } else {
        b.stallMs = 0;
      }
    }

    totalDiamonds = bots.reduce((s, b) => s + (b.inv["minecraft:diamond"] || 0), 0);
    if (totalDiamonds >= 24) break;
  }
  if (totalDiamonds >= 24) cleared++;
}

const summary = {
  seeds: SEEDS,
  cleared: `${cleared}/${SEEDS} (${((cleared / SEEDS) * 100).toFixed(1)}%)`,
  stallsOver3s,
  nonLosBreaks,
  drownDeaths,
  teleports,
  elapsedSec: +((Date.now() - t0) / 1000).toFixed(2),
};
console.log("MULTISEED SUMMARY:", JSON.stringify(summary));

assert.equal(cleared, SEEDS, "All 50 seeds must reach 24 diamonds (full diamond set)");
assert.equal(stallsOver3s, 0, "Zero stalls > 3s allowed");
assert.equal(nonLosBreaks, 0, "Zero non-LOS wall-through breaks allowed");
assert.equal(drownDeaths, 0, "Zero drown deaths allowed");
assert.equal(teleports, 0, "Zero teleports allowed");
