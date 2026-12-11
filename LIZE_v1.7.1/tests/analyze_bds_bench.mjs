// tests/analyze_bds_bench.mjs — Phase 0 real-BDS startup check & 60-run benchmark aggregator
// Usage: node tests/analyze_bds_bench.mjs <bds_log_1.txt> [bds_log_2.txt ...]
// Computes:
//   1. Startup diagnostic ([LIZE_DIAG]) verification
//   2. Diamond >= NEED reach rate within TIME_LIMIT_TICKS (default 24000 = 20 min) + 95% Wilson CI
//   3. Death count
//   4. Final-state stall rate (unreached AND no progress in final STALL_WINDOW_TICKS = 6000 = 5 min)

import fs from "node:fs";

const NEED = Number(process.env.NEED || 3);
const TIME_LIMIT_TICKS = Number(process.env.LIMIT_TICKS || 24000);
const STALL_WINDOW_TICKS = Number(process.env.STALL_WINDOW_TICKS || 6000);

function wilson95(k, n) {
  if (n <= 0) return { low: 0, high: 0 };
  const z = 1.959963984540054;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return {
    low: +(Math.max(0, center - half) * 100).toFixed(1),
    high: +(Math.min(1, center + half) * 100).toFixed(1),
  };
}

export function analyzeBdsLogs(files) {
  const diags = [];
  const runs = new Map();

  for (const file of files) {
    const text = fs.readFileSync(file, "utf-8");
    for (const line of text.split(/\r?\n/)) {
      const dIdx = line.indexOf("[LIZE_DIAG]");
      if (dIdx >= 0) {
        try { diags.push({ file, ...JSON.parse(line.slice(dIdx + 11).trim()) }); } catch {}
      }
      const bIdx = line.indexOf("[LIZE_BENCH]");
      if (bIdx >= 0) {
        try {
          const ev = JSON.parse(line.slice(bIdx + 12).trim());
          const key = `${file}::${ev.bot || "bot"}`;
          let rec = runs.get(key);
          if (!rec) {
            rec = {
              key,
              file,
              bot: ev.bot || "bot",
              firstTick: ev.tick ?? 0,
              lastTick: ev.tick ?? 0,
              maxDiamonds: 0,
              reachedTick: null,
              deaths: 0,
              lastProgressTick: ev.lastProgressTick ?? (ev.tick ?? 0),
            };
            runs.set(key, rec);
          }
          const t = ev.tick ?? rec.lastTick;
          if (t < rec.firstTick) rec.firstTick = t;
          if (t > rec.lastTick) rec.lastTick = t;
          if (ev.ev === "death") {
            rec.deaths = Math.max(rec.deaths + 1, ev.deaths || 0);
          } else {
            const elapsed = t - rec.firstTick;
            const d = ev.diamonds || 0;
            if (d > rec.maxDiamonds) rec.maxDiamonds = d;
            if (d >= NEED && elapsed <= TIME_LIMIT_TICKS && rec.reachedTick === null) {
              rec.reachedTick = elapsed;
            }
            if ((ev.lastProgressTick ?? 0) > rec.lastProgressTick) {
              rec.lastProgressTick = ev.lastProgressTick;
            }
            if ((ev.deaths || 0) > rec.deaths) rec.deaths = ev.deaths;
          }
        } catch {}
      }
    }
  }

  const list = [...runs.values()];
  const total = list.length;
  const reached = list.filter((r) => r.reachedTick !== null).length;
  const totalDeaths = list.reduce((s, r) => s + r.deaths, 0);
  const stalled = list.filter((r) => r.reachedTick === null && (r.lastTick - r.lastProgressTick) >= STALL_WINDOW_TICKS).length;

  return {
    diagCount: diags.length,
    latestDiag: diags[diags.length - 1] || null,
    runs: total,
    needDiamonds: NEED,
    reached,
    reachRatePct: total > 0 ? +((reached / total) * 100).toFixed(1) : 0,
    wilson95Pct: wilson95(reached, total),
    totalDeaths,
    deathsPerRun: total > 0 ? +(totalDeaths / total).toFixed(2) : 0,
    stalled,
    stallRatePct: total > 0 ? +((stalled / total) * 100).toFixed(1) : 0,
    passCriteria: {
      reachGe90: total > 0 && (reached / total) >= 0.9,
      stallLe10: total > 0 && (stalled / total) <= 0.1,
    },
  };
}

if (process.argv[1] && process.argv[1].endsWith("analyze_bds_bench.mjs")) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.log("Usage: node tests/analyze_bds_bench.mjs <bds_log_1.txt> [bds_log_2.txt ...]");
    process.exit(0);
  }
  const res = analyzeBdsLogs(files);
  console.log(JSON.stringify(res, null, 2));
}
