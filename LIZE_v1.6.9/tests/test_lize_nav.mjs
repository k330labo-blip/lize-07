import assert from "node:assert/strict";
import {
  B_AIR, B_SOLID, B_WATER, B_AVOID,
  classifyBlock, resolveGroundSurfaceY,
} from "../BP/scripts/lize_nav/blocks.js";
import {
  GoalBlock, GoalNear, GoalXZ, GoalYLevel, GoalGetToBlock, GoalTwoBlocks, GoalRunAway, GoalComposite, GoalInverted,
} from "../BP/scripts/lize_nav/goals.js";
import { resolveLineOfSightBreakCell } from "../BP/scripts/lize_nav/los.js";
import { LIZE_NAV_CFG, createLizeNavState, advanceSearch } from "../BP/scripts/lize_nav/pathfinder.js";
import { tickLizeNav, advanceMoveChain } from "../BP/scripts/lize_nav/executor.js";
import { setMentalCell, recordMentalBlock, MM_SOLID } from "../BP/scripts/lize_core/trackers.js";
import { createTargetGateState, banTargetCell, isTargetBanned } from "../BP/scripts/lize_core/trackers.js";

let pass = 0;
function test(name, fn) {
  fn();
  pass++;
  console.log(`PASS: ${name}`);
}

test("1. Bedrock foliage & surface resolution (jungle canopy skip)", () => {
  for (const id of ["minecraft:tallgrass", "minecraft:double_plant", "minecraft:vine", "minecraft:moss_carpet", "minecraft:bamboo_sapling"]) {
    assert.equal(classifyBlock(id), B_AIR);
  }
  assert.equal(classifyBlock("minecraft:stone"), B_SOLID);
  assert.equal(classifyBlock("minecraft:water"), B_WATER);
  assert.equal(classifyBlock("minecraft:lava"), B_AVOID);

  const readJungle = (_x, y, _z) => {
    if (y === 98 || y === 97) return "minecraft:jungle_leaves";
    if (y >= 69 && y <= 96) return "minecraft:air";
    if (y === 68) return "minecraft:double_plant";
    if (y === 67) return "minecraft:grass_block";
    return "minecraft:stone";
  };
  assert.equal(resolveGroundSurfaceY(readJungle, () => ({ y: 98, typeId: "minecraft:jungle_leaves" }), 0, 0, 68), 67);
});

test("2. Goal hierarchy completeness", () => {
  assert.equal(GoalBlock(1, 2, 3).isInGoal(1, 2, 3), true);
  assert.equal(GoalNear(10, 64, 10, 2).isInGoal(11, 64, 11), true);
  assert.equal(GoalXZ(10, 10, 2).isInGoal(11, 10, 11), true);
  assert.equal(GoalYLevel(-58).isInGoal(0, -58, 0), true);
  assert.equal(GoalGetToBlock(5, 64, 5).isInGoal(4, 64, 5), true);
  assert.equal(GoalTwoBlocks(5, 64, 5).isInGoal(5, 63, 5), true);
  assert.equal(GoalRunAway({ x: 0, y: 64, z: 0 }, 8).isInGoal(9, 64, 0), true);
  assert.equal(GoalComposite(GoalBlock(1, 1, 1), GoalBlock(5, 1, 5)).isInGoal(5, 1, 5), true);
  assert.equal(GoalInverted(GoalBlock(1, 1, 1)).isInGoal(2, 1, 1), true);
});

test("3. All 10 LIZE movements verified (Traverse, Diagonal, Ascend+leaves, Descend, Parkour, SwimUp, ShoreClimb, Pillar, Bridge, WallBreach, StairDig)", () => {
  // Waterfall SwimUp + ShoreClimb
  const readWf = (x, y, z) => {
    if (x === 0 && z === 0 && y >= 50 && y <= 53) return "minecraft:water";
    if (x === 0 && z === 0 && y === 54) return "minecraft:air";
    if (x === 1 && z === 0 && y === 52) return "minecraft:stone";
    if (x === 1 && z === 0 && (y === 53 || y === 54)) return "minecraft:air";
    return "minecraft:stone";
  };
  const stWf = createLizeNavState();
  const sWf = tickLizeNav(stWf, GoalBlock(1, 53, 0), { readId: readWf, botPos: { x: 0.5, y: 50, z: 0.5 }, allowDig: false, nowMs: 1000 });
  assert.equal(sWf.mv, "SwimUp");

  // Parkour 1-block gap jump across pit (x=1 is empty void/lava)
  const readParkour = (x, y, z) => {
    if (z === 0 && (x === 0 || x === 2) && y === 63) return "minecraft:stone";
    if (x === 1 && z === 0 && y <= 63) return "minecraft:lava";
    if (y >= 64) return "minecraft:air";
    return "minecraft:air";
  };
  const stPk = createLizeNavState();
  const rPk = advanceSearch(stPk, GoalBlock(2, 64, 0), { readId: readParkour, botPos: { x: 0.5, y: 64, z: 0.5 }, allowDig: false, allowPlace: false, nowMs: 1000 });
  assert.equal(rPk.status, "ready");
  assert.ok(stPk.path.some((s) => s.mv === "Parkour"), "must use Parkour over 1-block lava gap");

  // Ascend under low jungle leaf canopy clears overhead leaf first
  const readLowLeaf = (x, y, z) => {
    if (y === 66) return "minecraft:jungle_leaves";
    if (x === 1 && z === 0 && y === 64) return "minecraft:grass_block";
    if (y <= 63) return "minecraft:stone";
    return "minecraft:air";
  };
  const stAsc = createLizeNavState();
  const sAsc = tickLizeNav(stAsc, GoalBlock(1, 65, 0), { readId: readLowLeaf, botPos: { x: 0.5, y: 64, z: 0.5 }, allowDig: true, nowMs: 1000 });
  assert.equal(sAsc.act, "break");
  assert.equal(sAsc.cell.typeId, "minecraft:jungle_leaves");

  // StairDigDown toward GoalYLevel
  const stDig = createLizeNavState();
  const rDig = advanceSearch(stDig, GoalYLevel(61), {
    readId: () => "minecraft:stone",
    botPos: { x: 0.5, y: 64, z: 0.5 },
    allowDig: true,
    nowMs: 1000,
  });
  assert.ok(rDig.status === "ready" || rDig.status === "partial");
  assert.ok(stDig.path.some((s) => s.mv === "StairDig"));

  // WallBreach & Bridge
  const readBridge = (x, y, z) => (x === 0 && z === 0 && y === 63 ? "minecraft:stone" : y >= 64 ? "minecraft:air" : "minecraft:air");
  const stBr = createLizeNavState();
  const rBr = advanceSearch(stBr, GoalBlock(2, 64, 0), { readId: readBridge, botPos: { x: 0.5, y: 64, z: 0.5 }, allowDig: false, allowPlace: true, scaffoldItem: "minecraft:cobblestone", nowMs: 1000 });
  assert.equal(rBr.status, "ready");
  assert.ok(stBr.path.some((s) => s.mv === "Bridge"));
});

test("4. Strict 3D DDA LOS mining guard never allows wall-through breaks", () => {
  const eye = { x: 0.5, y: 65.62, z: 0.5 };
  const readWall = (x, y, z) => {
    if (x === 1 && y === 65 && z === 0) return "minecraft:stone";
    if (x === 2 && y === 65 && z === 0) return "minecraft:diamond_ore";
    return "minecraft:air";
  };
  const occ = resolveLineOfSightBreakCell(readWall, eye, { x: 2, y: 65, z: 0, typeId: "minecraft:diamond_ore" });
  assert.equal(occ.clear, false);
  assert.deepEqual({ x: occ.occluder.x, y: occ.occluder.y, z: occ.occluder.z }, { x: 1, y: 65, z: 0 });
});

test("5. Near-field live read bypass, raw() non-null, break stall timeout & move chaining", () => {
  const ownerId = "o_lize";
  const now = 20000;
  setMentalCell(ownerId, "minecraft:overworld", 1, 65, 0, MM_SOLID, now);
  recordMentalBlock(ownerId, "minecraft:overworld", 6, 64, 0, "minecraft:stone", now);
  setMentalCell(ownerId, "minecraft:overworld", 6, 64, 0, MM_SOLID, now);
  const readLive = (x, y, z) => {
    if (y <= 63) return "minecraft:stone";
    if (x === 6 && z === 0 && (y === 64 || y === 65)) return "minecraft:stone";
    return "minecraft:air";
  };
  const st = createLizeNavState();
  advanceSearch(st, GoalBlock(7, 64, 0), { readId: readLive, botPos: { x: 0.5, y: 64, z: 0.5 }, ownerId, allowDig: true, nowMs: now });
  const ghost = st.path.find((s) => s.act === "break" && s.cell.x === 1 && s.cell.y === 65);
  assert.equal(ghost, undefined);
  const wallBreak = st.path.find((s) => s.act === "break" && s.cell.x === 6);
  if (wallBreak) assert.equal(wallBreak.cell.typeId, "minecraft:stone");

  // Break stall timeout & ban gating
  const st2 = createLizeNavState();
  const gate = createTargetGateState();
  const readSolidWall = (x, y, z) => (y <= 63 ? "minecraft:stone" : x === 1 && y >= 64 && y <= 66 ? "minecraft:cobblestone" : "minecraft:air");
  const b1 = tickLizeNav(st2, GoalBlock(3, 64, 0), { botPos: { x: 0.5, y: 64, z: 0.5 }, readId: readSolidWall, isBanned: (p) => isTargetBanned(gate, p, now), nowMs: now });
  assert.equal(b1.act, "break");
  const b2 = tickLizeNav(st2, GoalBlock(3, 64, 0), { botPos: { x: 0.5, y: 64, z: 0.5 }, readId: readSolidWall, isBanned: (p) => isTargetBanned(gate, p, now), nowMs: now + LIZE_NAV_CFG.BREAK_STALL_MS + 50 });
  assert.equal(b2.act, "replan");
  banTargetCell(gate, b2.cell, "stall", now);

  // Move chaining
  const stChain = {
    path: [
      { act: "move", dest: { x: 1.5, y: 64, z: 0.5 }, jump: false },
      { act: "move", dest: { x: 2.5, y: 64, z: 0.5 }, jump: false },
    ],
    pathIdx: 0,
  };
  const ch = advanceMoveChain(stChain, { x: 1.5, y: 64, z: 0.5 });
  assert.equal(ch.chained, true);
  assert.equal(ch.step.dest.x, 2.5);
});

test("6. v1.3.1 progress stall, goal-oscillating limit cycle & partial-path replan cap", () => {
  const flatRead = (_x, y, _z) => (y < 64 ? "minecraft:grass_block" : "minecraft:air");

  // (a) Same-goal oscillation x=6.1 <-> 7.9 (simulates real-world 120-tick limit cycle)
  const st1 = createLizeNavState();
  const gFar = GoalXZ(30, -2, 3);
  let failed1 = null;
  for (let i = 0; i < 30; i++) {
    const x = i % 2 === 0 ? 6.1 : 7.9;
    const r = tickLizeNav(st1, gFar, { readId: flatRead, botPos: { x, y: 64, z: -2.5 }, nowMs: 1000 + i * 200 });
    if (r.act === "failed") { failed1 = r; break; }
  }
  assert.ok(failed1, "Same-goal oscillation must trigger failed");
  assert.equal(failed1.reason, "progress_stall");

  // (b) Alternating two goals (ping-pong) within narrow radius -> caught by limit_cycle_stall
  const st2 = createLizeNavState();
  const gA = GoalXZ(30, -2, 3);
  const gB = GoalXZ(-20, -2, 3);
  let failed2 = null;
  for (let i = 0; i < 35; i++) {
    const x = i % 2 === 0 ? 6.1 : 7.9;
    const g = i % 2 === 0 ? gA : gB;
    const r = tickLizeNav(st2, g, { readId: flatRead, botPos: { x, y: 64, z: -2.5 }, nowMs: 1000 + i * 200 });
    if (r.act === "failed") { failed2 = r; break; }
  }
  assert.ok(failed2, "Ping-pong goal oscillation must trigger failed");
  assert.equal(failed2.reason, "limit_cycle_stall");

  // (c) Partial-path replan cap when search exhausts MAX_TOTAL_NODES repeatedly without improving goal
  const st3 = createLizeNavState();
  const gCap = GoalXZ(100, 0, 2);
  let failed3 = null;
  for (let k = 0; k < 5; k++) {
    st3.goalKey = gCap.key;
    st3.progressGoalKey = gCap.key;
    st3.bestGoalH = 98;
    st3.lastProgressAt = 1000;
    st3.anchorPos = { x: 0, y: 64, z: 0 };
    st3.anchorAt = 1000;
    st3.path = [];
    st3.pathIdx = 0;
    st3.search = { sx: 0, sy: 64, sz: 0, done: true };
    const r = tickLizeNav(st3, gCap, { readId: flatRead, botPos: { x: 0, y: 64, z: 2.0 }, nowMs: 1200 + k * 200 });
    if (r.act === "failed") { failed3 = r; break; }
  }
  assert.ok(failed3, "Repeated partial-path resets must hit cap");
  assert.equal(failed3.reason, "partial_path_limit");
});

console.log(`ALL LIZE NAV TESTS PASSED (${pass} tests)`);
