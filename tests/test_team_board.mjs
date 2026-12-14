// tests/test_team_board.mjs — Unit tests for lize_core/team_board.js (v1.7.11 E)

import assert from "node:assert/strict";
import {
  JOB_TTL_MS, JOB_COOLDOWN_MS, JOB_KEY_STALL_MS,
  setTeamBoardListener, postFact, getFact, dropFact,
  claimJob, progressJob, holderOf, releaseJob, releaseAllJobsForBot, jobMode, jobOpenMs,
  setTeamCounts, teamCount, claimSquadResource, isClaimedBySquadPeer,
  recordTeamLavaSeen, removeTeamLavaSeen, resetTeamBoard,
} from "../BP/scripts/lize_core/team_board.js";

function test(name, fn) {
  resetTeamBoard();
  setTeamBoardListener(null);
  fn();
  console.log(`PASS: ${name}`);
}

test("1. Claim job & prevent concurrent claim by another bot", () => {
  const events = [];
  setTeamBoardListener((ev, p) => events.push({ ev, ...p }));
  const t0 = 10000;
  assert.equal(claimJob("teamA", "portal.overworld", "bot1", t0), true);
  assert.equal(holderOf("teamA", "portal.overworld", t0 + 1000), "bot1");
  assert.equal(claimJob("teamA", "portal.overworld", "bot2", t0 + 1000), false);
  assert.equal(holderOf("teamA", "portal.overworld", t0 + 1000), "bot1");
  assert.equal(events.some((e) => e.ev === "team:job_claim" && e.bot === "bot1"), true);
});

test("2. Progress extends 90s TTL only when value increases; stalls expire after 90s", () => {
  const events = [];
  setTeamBoardListener((ev, p) => events.push({ ev, ...p }));
  const t0 = 10000;
  assert.equal(claimJob("teamA", "portal.overworld", "bot1", t0), true);

  // Same value (0) does NOT extend TTL
  assert.equal(progressJob("teamA", "portal.overworld", "bot1", 0, t0 + 50000, 0), false);
  // Higher value (5) extends TTL to t0 + 60000 + 90000
  assert.equal(progressJob("teamA", "portal.overworld", "bot1", 5, t0 + 60000, 0), true);
  assert.equal(holderOf("teamA", "portal.overworld", t0 + 100000), "bot1");
  assert.equal(events.some((e) => e.ev === "team:job_progress" && e.bot === "bot1"), true);

  // Stalling at 5 until t0 + 60000 + 90000 expires the lease
  assert.equal(progressJob("teamA", "portal.overworld", "bot1", 5, t0 + 140000, 0), false);
  assert.equal(holderOf("teamA", "portal.overworld", t0 + 60000 + JOB_TTL_MS), null);
  assert.equal(events.some((e) => e.ev === "team:job_expire" && e.bot === "bot1" && e.reason === "ttl_expired"), true);
});

test("3. Expired bot has 120s cooldown while peer can take over immediately", () => {
  const t0 = 10000;
  claimJob("teamA", "portal.overworld", "bot1", t0);
  const expAt = t0 + JOB_TTL_MS;
  assert.equal(holderOf("teamA", "portal.overworld", expAt), null);

  // bot1 blocked during 120s cooldown
  assert.equal(claimJob("teamA", "portal.overworld", "bot1", expAt + 1000), false);
  assert.equal(claimJob("teamA", "portal.overworld", "bot1", expAt + JOB_COOLDOWN_MS - 1), false);

  // bot2 can claim immediately
  assert.equal(claimJob("teamA", "portal.overworld", "bot2", expAt + 1000), true);
  assert.equal(holderOf("teamA", "portal.overworld", expAt + 1000), "bot2");
});

test("4. 3 failures switch jobMode to solo", () => {
  const events = [];
  setTeamBoardListener((ev, p) => events.push({ ev, ...p }));
  let t = 10000;
  for (let i = 1; i <= 3; i++) {
    assert.equal(jobMode("teamA", "portal.overworld"), "team");
    assert.equal(claimJob("teamA", "portal.overworld", `bot${i}`, t), true);
    t += JOB_TTL_MS;
    assert.equal(holderOf("teamA", "portal.overworld", t), null);
  }
  assert.equal(jobMode("teamA", "portal.overworld"), "solo");
  assert.equal(claimJob("teamA", "portal.overworld", "bot4", t + 1000), false);
  assert.equal(events.some((e) => e.ev === "team:job_solo" && e.job === "portal.overworld"), true);
});

test("5. 10-minute key-progress stall releases job even if mining value keeps increasing", () => {
  const events = [];
  setTeamBoardListener((ev, p) => events.push({ ev, ...p }));
  let t = 10000;
  assert.equal(claimJob("teamA", "portal.overworld", "bot1", t), true);
  // Keep increasing mined value every 60s, but keyValue (obsidian+frame) stays 0
  for (let i = 1; i <= 9; i++) {
    t += 60_000;
    assert.equal(progressJob("teamA", "portal.overworld", "bot1", i * 10, t, 0), true);
    assert.equal(holderOf("teamA", "portal.overworld", t), "bot1");
  }
  // At 10 minutes without keyValue increase -> expires with key_stall_10m
  t = 10000 + JOB_KEY_STALL_MS;
  assert.equal(holderOf("teamA", "portal.overworld", t), null);
  assert.equal(events.some((e) => e.ev === "team:job_expire" && e.reason === "key_stall_10m"), true);
});

test("6. Dead bot immediately releases held jobs for peer takeover", () => {
  const events = [];
  setTeamBoardListener((ev, p) => events.push({ ev, ...p }));
  const t0 = 10000;
  assert.equal(claimJob("teamA", "portal.overworld", "bot1", t0), true);
  assert.equal(releaseAllJobsForBot("teamA", "bot1", "death", t0 + 5000), 1);
  assert.equal(holderOf("teamA", "portal.overworld", t0 + 5000), null);
  assert.equal(jobMode("teamA", "portal.overworld"), "team");
  assert.equal(claimJob("teamA", "portal.overworld", "bot2", t0 + 5000), true);
  assert.equal(events.some((e) => e.ev === "team:job_expire" && e.reason === "death"), true);
});

test("7. Facts, job done, cross-dim team totals, lava.seen & unified squad claims", () => {
  const events = [];
  setTeamBoardListener((ev, p) => events.push({ ev, ...p }));
  postFact("teamA", "portal.overworld", { x: 10, y: 64, z: 20 }, { by: "bot1", now: 1000 });
  assert.deepEqual(getFact("teamA", "portal.overworld")?.value, { x: 10, y: 64, z: 20 });
  assert.equal(events.some((e) => e.ev === "team:fact" && e.key === "portal.overworld"), true);
  assert.equal(dropFact("teamA", "portal.overworld"), true);
  assert.equal(getFact("teamA", "portal.overworld"), null);

  claimJob("teamA", "portal.overworld", "bot1", 1000);
  assert.equal(releaseJob("teamA", "portal.overworld", "bot1", { done: true, reason: "portal_lit", now: 2000 }), true);
  assert.equal(events.some((e) => e.ev === "team:job_done" && e.reason === "portal_lit"), true);

  setTeamCounts("teamA", { "minecraft:diamond_pickaxe": 2, "minecraft:obsidian": 7 });
  assert.equal(teamCount("teamA", "minecraft:diamond_pickaxe"), 2);
  assert.equal(teamCount("teamA", "minecraft:obsidian"), 7);
  assert.equal(teamCount("teamA", "minecraft:blaze_rod"), 0);

  recordTeamLavaSeen("teamA", { x: 10, y: -53, z: 20 }, { by: "bot1", now: 3000 });
  recordTeamLavaSeen("teamA", { x: 11, y: -53, z: 20 }, { by: "bot2", now: 3100 }); // dedup within 3 blocks
  assert.equal(getFact("teamA", "lava.seen")?.value?.length, 1);
  assert.equal(removeTeamLavaSeen("teamA", { x: 10, y: -53, z: 20 }, { by: "bot1", now: 3200 }), true);
  assert.equal(getFact("teamA", "lava.seen"), null);

  claimSquadResource("teamA", "minecraft:overworld", "bot1", "ore", { x: 5, y: -50, z: 5 }, 6, 20000, 1000);
  assert.equal(isClaimedBySquadPeer("teamA", "minecraft:overworld", "bot2", "ore", { x: 7, y: -50, z: 5 }, 2000), true);
  assert.equal(isClaimedBySquadPeer("teamA", "minecraft:overworld", "bot1", "ore", { x: 7, y: -50, z: 5 }, 2000), false);
});

test("8. v1.7.12 jobOpenMs tracks open duration after expire/release and resets on claim", () => {
  const t0 = 10_000;
  assert.equal(jobOpenMs("teamA", "portal.overworld", t0), 0, "first open check starts clock at 0");
  assert.equal(jobOpenMs("teamA", "portal.overworld", t0 + 30_000), 30_000);
  assert.equal(jobOpenMs("teamA", "portal.overworld", t0 + 60_000), 60_000);

  assert.equal(claimJob("teamA", "portal.overworld", "bot1", t0 + 60_000), true);
  assert.equal(jobOpenMs("teamA", "portal.overworld", t0 + 70_000), 0, "held job has 0 open ms");

  assert.equal(releaseAllJobsForBot("teamA", "bot1", "death", t0 + 80_000), 1);
  assert.equal(jobOpenMs("teamA", "portal.overworld", t0 + 80_000), 0);
  assert.equal(jobOpenMs("teamA", "portal.overworld", t0 + 140_000), 60_000, "60s open after death release");
});

test("9. v1.7.12 gameMs (tick * 50) TTL works independently of wall-clock", () => {
  const tickMs = (tick) => tick * 50;
  assert.equal(claimJob("teamA", "portal.overworld", "bot1", tickMs(100)), true);
  // 1799 ticks later = 89,950ms < 90,000ms -> still held
  assert.equal(holderOf("teamA", "portal.overworld", tickMs(100 + 1799)), "bot1");
  // 1800 ticks later = 90,000ms -> expired
  assert.equal(holderOf("teamA", "portal.overworld", tickMs(100 + 1800)), null);
  assert.equal(jobOpenMs("teamA", "portal.overworld", tickMs(100 + 1800 + 1200)), 60_000);
});

console.log("ALL TEAM BOARD TESTS PASSED (9 tests)");
