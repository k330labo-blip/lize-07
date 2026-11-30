import { kataToHira } from "./understanding.js";

export const FEATURE_COUNT = 512;

export function intentFeatures(text) {
  const clean = kataToHira(text.slice(0, 256).normalize("NFKC").toLowerCase())
    .replace(/[\p{P}\p{Z}\s]/gu, (char) => char === "-" ? "-" : "");
  if (!clean) return [];
  const chars = ["^", ...clean, "$"];
  const bins = new Map();
  for (const width of [2, 3]) {
    for (let i = 0; i + width <= chars.length; i++) {
      let hash = 2166136261;
      for (let j = i; j < i + width; j++) {
        hash = Math.imul(hash ^ chars[j].codePointAt(0), 16777619);
      }
      const index = (hash >>> 0) % FEATURE_COUNT;
      bins.set(index, (bins.get(index) || 0) + 1);
    }
  }
  const norm = Math.sqrt([...bins.values()].reduce((sum, value) => sum + value ** 2, 0));
  return [...bins].map(([index, value]) => [index, value / norm]);
}

export function intentNgramScores(features, model) {
  const scores = model.labels.map((label) => ({ label, score: 0 }));
  for (const [classIndex, vector] of model.examples) {
    let score = 0;
    for (const [index, value] of features) score += value * (vector[index] ?? 0);
    scores[classIndex].score = Math.max(scores[classIndex].score, score);
  }
  return scores;
}

export function intentLinearScores(features, model) {
  return model.labels.map((label, i) => {
    let score = model.bias[i];
    const weights = model.weights[i];
    for (const [index, value] of features) score += weights[index] * value;
    return { label, score };
  });
}

export function rankIntent(scores, limits, hasFeatures = true) {
  const [first, second] = scores.sort((a, b) => b.score - a.score);
  const margin = first.score - second.score;
  const reason = !hasFeatures ? "empty" : first.score < limits.score ? "low_score" :
    margin <= limits.margin ? "small_margin" : null;
  return { candidate: reason ? null : first.label, reason, top: [first, second], margin };
}

export function probeIntents(text, model, clock) {
  const started = clock();
  const features = intentFeatures(text);
  const prepared = clock();
  const ngram = rankIntent(intentNgramScores(features, model), model.limits.ngram, features.length > 0);
  const matched = clock();
  const linear = rankIntent(intentLinearScores(features, model), model.limits.linear, features.length > 0);
  const finished = clock();
  return {
    ngram, linear,
    ms: {
      features: elapsed(prepared, started),
      ngram: elapsed(matched, prepared),
      linear: elapsed(finished, matched),
      total: elapsed(finished, started),
    },
  };
}
function elapsed(last, first) {
  return Math.max(0, last - first);
}

export function createIntentDiagnostics(model, { clock, clockSource, log }) {
  let mode = "off";
  const recent = [];

  function write(event, fields) {
    log("[LIZE INTENT] " + JSON.stringify({ event, clock: clockSource, ...fields }));
  }

  function configure(command) {
    if (["on", "hud", "off"].includes(command)) {
      mode = command;
      write("mode", { mode });
      return;
    }
    if (command === "reset") {
      recent.length = 0;
      write("reset", { mode });
      return;
    }
    if (command !== "stats") return;
    const ms = Object.fromEntries(["features", "ngram", "linear", "total", "replyPath"].map((name) => {
      const sorted = recent.map((sample) => sample[name]).filter(Number.isFinite).sort((a, b) => a - b);
      const percentile = (q) => sorted[Math.ceil(q * sorted.length) - 1] ?? null;
      return [name, { p50: percentile(0.5), p95: percentile(0.95), max: sorted.at(-1) ?? null }];
    }));
    write("stats", { mode, samples: recent.length, ms });
  }

  function observe(player, text, parsed, winner, prediction, reply, replyMs) {
    if (mode === "off" || parsed || winner) return;
    try {
      const result = prediction ?? probeIntents(text, model, clock);
      if (Number.isFinite(replyMs)) result.ms.replyPath = replyMs;
      if (recent.length === 256) recent.shift();
      recent.push(result.ms);
      write("sample", { ...result, reply: reply?.category ?? null });
      if (mode === "hud") {
        const ms = result.ms;
        const value = (n) => n.toFixed(2);
        player.sendMessage(
          `[LIZE 言語診断] 合計 ${value(ms.total)} ms（前処理 ${value(ms.features)} / n-gram ${value(ms.ngram)} / 線形 ${value(ms.linear)}）` +
          ` n-gram=${result.ngram.candidate ?? "見送り"}・線形=${result.linear.candidate ?? "見送り"}` +
          (Number.isFinite(ms.replyPath) ? ` ／ 返答判定 ${value(ms.replyPath)} ms` : "")
        );
      }
    } catch {
      // 診断失敗時も通常の会話と指示処理を続ける。
    }
  }

  return { configure, observe };
}
