// lize/dialogue.js — LIZE Tier 2 Non-Interfering Dialogue, Affect, Voice, Grounded QA, Chat Tools, Gate & Memory Layer

import { CONFIG } from "../config.js";
import {
  createAffect, advance, noteEvent, observe, planUtterance, noteSaid,
  gazeHint, serializeAffect, restoreAffect,
} from "./affect.js";
import { lookupAll } from "./knowledge/index.js";
import { detectLatestTopic, pickHonestyLine } from "./knowledge/world_honesty.js";
import { voiceLine } from "./speech_voice.js";
import { answerQuestion } from "./grounded_qa.js";
import { readDialogRequest, explainDialogTask } from "./dialog_task.js";
import { tryTool } from "./chat_tools.js";
import { classifyNonCommand } from "./chat_gate.js";
import { createLizeMemory, parseBookmarkIntent } from "./bookmarks.js";
import { genSpeech } from "./gen_speech.js";
import { classifyWarehouseItem, categoryLabelOf } from "./warehouse_categories.js";
import { rememberObservedResource, getResourceMemoryStats } from "./resource_memory.js";
import { parseGoalCommand } from "../lize_core/tasks.js";
import { parseOrderQueue } from "../lize_core/order_composer.js";

const SAY_PREFIX = "§b<リゼ>§r ";
const AFFECT_DP_KEY = "lize:lize_affect_v1";
const AFFECT_SAVE_INTERVAL_MS = 15000;

const ADDRESSED_RE = /(リゼ|りぜ|lize)/i;
const STOP_RE = /^(止まって|とまって|ストップ|やめて|中止|停止|待って|待機)/;
const DESPAWN_RE = /^(解散|戻って|消えて|片付けて|バイバイ|ばいばい|さようなら)/;
const STATUS_RE = /(状況|今何してる|なにってる|何してる|どこにいる|どこに居る|元気|調子|ステータス)/;
const GREET_RE = /(おはよう|こんにちは|こんばんは|ありがとう|助かる|助かった|すごい|えらい|おつかれ|お疲れ|よろしく)/;
const QUESTION_RE = /(\?|？|ってなに|って何|って誰|ってだれ|って|とは|教えて|おしえて|どうやって|なぜ|どうして|意味|作り方|レシピ|特徴|違い|見分け方|どうやる|どうすれば|なんですか|何ですか|いくつ|何個|何時|どれくらい|いるの|あるの|大丈夫|何スタック|確率|期待値)/;
const ORDER_VERB_RE = /(を作って|作って|をとって|取って|を掘って|掘って|を集めて|集めて|をちょうだい|ちょうだい|くれ|ください|お願い|してほしい|討伐|ついてきて)/;

const MOB_NAMES_JP = {
  creeper: "クリーパー",
  "minecraft:creeper": "クリーパー",
  zombie: "ゾンビ",
  "minecraft:zombie": "ゾンビ",
  skeleton: "スケルトン",
  "minecraft:skeleton": "スケルトン",
  spider: "クモ",
  "minecraft:spider": "クモ",
  enderman: "エンダーマン",
  "minecraft:enderman": "エンダーマン",
  witch: "ウィッチ",
  "minecraft:witch": "ウィッチ",
  blaze: "ブレイズ",
  "minecraft:blaze": "ブレイズ",
  pillager: "ピリジャー",
  "minecraft:pillager": "ピリジャー",
  drowned: "ドラウンド",
  "minecraft:drowned": "ドラウンド",
};

function localizeMobName(typeId) {
  if (!typeId) return null;
  const key = String(typeId);
  return MOB_NAMES_JP[key] || MOB_NAMES_JP[key.replace(/^minecraft:/, "")] || null;
}

function normalizeBiomeTag(biomeId) {
  const b = String(biomeId || "").toLowerCase();
  if (!b) return undefined;
  if (/(snow|ice|frozen|grove|peaks)/.test(b)) return "snow";
  if (/(desert|badlands|mesa)/.test(b)) return "desert";
  if (/jungle/.test(b)) return "jungle";
  if (/(ocean|beach|river)/.test(b)) return "ocean";
  if (/swamp|mangrove/.test(b)) return "swamp";
  if (/savanna/.test(b)) return "savanna";
  if (/taiga/.test(b)) return "taiga";
  if (/forest|birch|cherry|dark_forest/.test(b)) return "forest";
  if (/mushroom/.test(b)) return "mushroom";
  if (/plains|meadow|sunflower/.test(b)) return "plains";
  if (/mountain|hills|stony/.test(b)) return "mountain";
  return undefined;
}

function normalizeDimTag(dimId) {
  const d = String(dimId || "").toLowerCase();
  if (d.includes("nether")) return "nether";
  if (d.includes("end")) return "end";
  if (d.includes("overworld")) return "overworld";
  return undefined;
}

function countByRegex(invCounts, re) {
  let total = 0;
  if (!invCounts || typeof invCounts !== "object") return 0;
  for (const [k, v] of Object.entries(invCounts)) {
    if (re.test(k) && Number.isFinite(v)) total += v;
  }
  return total;
}

export function buildGroundedQaCtx({ player, manager, world, affectState } = {}) {
  const bots = [...(manager?.bots?.values?.() || [])].filter((b) => !player || b.ownerId === player.id);
  const primary = bots[0] || null;
  const obs = primary?.lastObs || null;
  const invCounts = obs?.invCounts || null;

  let timeOfDay;
  try {
    const tod = world?.getTimeOfDay?.();
    if (typeof tod === "number" && Number.isFinite(tod)) timeOfDay = tod;
  } catch {}

  let env = undefined;
  if (typeof timeOfDay === "number") {
    const t = ((timeOfDay % 24000) + 24000) % 24000;
    env = {
      isDawn: t >= 23000 || t < 1000,
      isDusk: t >= 11000 && t < 13000,
      isNight: t >= 13000 && t < 23000,
    };
  }

  const dimId = obs?.dimId || primary?.sim?.dimension?.id || player?.dimension?.id;
  const sp = obs?.sp || primary?.sim?.location || player?.location || null;

  let ownerHpPct = obs?.ownerHpPct;
  if (typeof ownerHpPct !== "number" && player) {
    try {
      const h = player.getComponent?.("minecraft:health");
      if (h?.effectiveMax > 0) ownerHpPct = h.currentValue / h.effectiveMax;
    } catch {}
  }

  const nearestThreat = obs?.nearestCreeper || obs?.nearestHostile || null;
  const mode = !primary ? "stay" : (!primary.goalSpec ? "stay" : primary.goalSpec.kind === "follow" ? "follow" : "work");

  const x = {
    timeOfDay,
    items: invCounts || undefined,
    biome: normalizeBiomeTag(obs?.biomeId),
    dim: normalizeDimTag(dimId),
    homePos: obs?.homePos || undefined,
    homeDist: typeof obs?.homeDist === "number" ? obs.homeDist : undefined,
    torchCount: invCounts ? countByRegex(invCounts, /torch$/) : undefined,
    woodCount: invCounts ? countByRegex(invCounts, /(_log|_stem)$/) : undefined,
    stoneCount: invCounts ? countByRegex(invCounts, /(cobblestone|cobbled_deepslate|minecraft:stone)$/) : undefined,
    hostilesNear: typeof obs?.visibleHostiles === "number" ? obs.visibleHostiles : undefined,
    hostileDist: typeof nearestThreat?.dist === "number" ? nearestThreat.dist : undefined,
    hostileType: nearestThreat?.typeId ? localizeMobName(nearestThreat.typeId) || nearestThreat.typeId : undefined,
    ownerDist: typeof obs?.ownerDist === "number" ? obs.ownerDist : undefined,
    ownerHpPct: typeof ownerHpPct === "number" ? ownerHpPct : undefined,
    mode,
  };

  const inv = invCounts ? {
    foodCount: countByRegex(invCounts, /(bread|cooked_|apple|carrot|potato|steak|porkchop|mutton|chicken|salmon|cod|melon|berry|stew|soup)/),
    valuableCount: countByRegex(invCounts, /(diamond|emerald|netherite|ancient_debris|totem_of_undying|elytra)/),
  } : undefined;

  const self = {
    hpPct: typeof obs?.hpRatio === "number" ? obs.hpRatio : undefined,
    pos: sp ? { x: sp.x, y: sp.y, z: sp.z } : undefined,
    y: typeof sp?.y === "number" ? sp.y : undefined,
    inWater: typeof obs?.inWater === "boolean" ? obs.inWater : undefined,
    stuck: false,
  };

  return { x, env, inv, self, affect: affectState || undefined };
}


function pickCasualGenTopic(clean) {
  if (/コーヒー|珈琲|休憩|一休み|お茶/.test(clean)) return "coffee";
  if (/眠い|ねむい|おやすみ|寝よう|寝る/.test(clean)) return "sleep_invite";
  if (/ただいま|帰ってきた|戻ったよ/.test(clean)) return "welcome_back";
  if (/疲れた|つかれた|しんどい|大変/.test(clean)) return "worry";
  if (/雨だね|降ってきた|いい天気|晴れた/.test(clean)) return "weather_comment";
  return null;
}

function summarizeInvByCategory(invCounts) {
  if (!invCounts || typeof invCounts !== "object") return null;
  const entries = Object.entries(invCounts).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return "現在、所持アイテムはありません。";
  const byCat = new Map();
  for (const [id, n] of entries.slice(0, 16)) {
    const cls = classifyWarehouseItem(id);
    const key = cls.category || cls.guessCandidate || "other";
    const lbl = categoryLabelOf(key) || "その他";
    byCat.set(lbl, (byCat.get(lbl) || 0) + n);
  }
  const parts = [...byCat.entries()].map(([lbl, total]) => `${lbl}${total}個`);
  return `所持品をカテゴリ別にまとめると、${parts.join("、")}です。`;
}

function applyVoice(text, voiceCtx = {}, lastVoice = {}) {
  if (!text) return text;
  try {
    const res = voiceLine(text, voiceCtx, Math.random, lastVoice);
    if (res?.id && res.idx >= 0) lastVoice[res.id] = res.idx;
    return res?.text || text;
  } catch {
    return text;
  }
}

function formatGoalReply(spec) {
  if (!spec) return "ご指示を受け付けました。";
  switch (spec.kind) {
    case "diamond_armor": return "ダイヤフル装備ですね。ブランチマイニングで必要分を揃えてきます。";
    case "dragon": return "エンダードラゴン討伐まで、全工程を進めていきますね。";
    case "follow": return "はい、おそばについていきますね。";
    case "deliver": return "集めたアイテムを持って、今そちらへ向かいますね。";
    case "deposit_chest": return "共有チェストへアイテムを格納してきますね。";
    case "goto": return `指定座標 (${spec.x}, ${spec.y ?? "~"}, ${spec.z}) へ向かいます。`;
    case "diamond": return `ダイヤモンドを${spec.need || 3}個集めてきます。`;
    case "iron": return `鉄資源を${spec.need || 6}個集めてきます。`;
    case "gold": return `金資源を${spec.need || 4}個集めてきます。`;
    case "coal": return `石炭を${spec.need || 8}個確保してきます。`;
    case "cobble": return `丸石を${spec.need || 16}個採掘してきます。`;
    case "wood": return `原木を${spec.need || 8}本確保してきます。`;
    case "ore": return `${spec.label || spec.targetId}を${spec.need || 4}個集めてきます。`;
    case "collect_block": return `${spec.label || "素材"}を${spec.need || 16}個集めてきますね。`;
    case "hunt": return `${spec.label || "ターゲット"}の討伐・確保に向かいますね（目標${spec.need || 3}）。`;
    case "craft": return `${spec.label || "アイテム"}を${spec.need || 1}個作成しますね。不足素材も揃えます。`;
    case "armor_set": return `${spec.label || "防具一式"}を揃えて作成しますね。`;
    default: return "はい、作業に取りかかりますね。";
  }
}

function normalizeNaturalOrder(text) {
  let s = String(text || "").trim();
  s = s.replace(/^(リゼ|りぜ|lize)[、,，:：\s　]*/i, "").trim();
  s = s.replace(/(をして|を作って|作って|をとって|取って|を掘って|掘って|を集めて|集めて|をちょうだい|ちょうだい|くれ|ください|お願い|お願いします|してほしい)$/g, "").trim();
  return s;
}

export function handleLizeChat(
  player,
  rawText,
  { manager, affectState, world, hooks, memory, recentHonesty, lastVoice, nowMs = Date.now(), direct = false } = {}
) {
  if (!player) return null;
  const raw = String(rawText || "").trim();
  if (!raw) return null;
  if (!direct && /^[!/#]/.test(raw)) return null;

  const ownerBots = [...(manager?.bots?.values?.() || [])].filter((b) => b.ownerId === player.id);
  const hasBots = ownerBots.length > 0;
  const addressed = ADDRESSED_RE.test(raw);
  const clean = normalizeNaturalOrder(raw);
  if (!clean) {
    if (direct || addressed) {
      hooks?.emit?.("lize:chat_heard", { ownerId: player.id, player, nowMs });
      return `${SAY_PREFIX}はい、お呼びですか？ 何かお手伝いしましょうか。`;
    }
    return null;
  }

  // Advance affect clock quietly
  if (affectState) {
    try { advance(affectState, nowMs, { ownerDist: 4, visibleHostiles: 0 }); } catch {}
  }

  // Chat Gate (0-C1): quoted, hypothetical, or negated directives must NOT fire bot commands
  const nonCmdReason = classifyNonCommand(raw);
  const isCommandBlocked = (nonCmdReason === "quote_hearsay" || nonCmdReason === "negated" || nonCmdReason === "conditional")
    || /(?:ないで|するな|ちゃだめ|てはだめ|ほしくない)(?:ね|よ|ください|くれ|。|$)/.test(raw);

  const dReq = isCommandBlocked ? null : readDialogRequest(raw);
  const bmIntent = memory ? parseBookmarkIntent(raw) : null;
  const isQuestion = QUESTION_RE.test(raw) && !ORDER_VERB_RE.test(raw);
  const parsedQueue = (isQuestion || isCommandBlocked) ? [] : parseOrderQueue(raw);
  const parsedOrder = parsedQueue[0] || ((isQuestion || isCommandBlocked) ? null : (parseGoalCommand(clean) || parseGoalCommand(raw)));
  const looksDirectIntent = addressed || direct || (hasBots && (
    (!isCommandBlocked && (STOP_RE.test(clean) || DESPAWN_RE.test(clean))) ||
    STATUS_RE.test(clean) || !!parsedOrder || !!dReq || !!bmIntent
  ));
  if (!looksDirectIntent) return null;

  hooks?.emit?.("lize:chat_heard", { ownerId: player.id, player, nowMs });

  const voiceCtx = {};
  try {
    const tod = world?.getTimeOfDay?.();
    if (typeof tod === "number" && Number.isFinite(tod)) {
      voiceCtx.hour = Math.floor((((tod % 24000) + 24000 + 6000) % 24000) / 1000);
    }
  } catch {}
  const say = (txt) => `${SAY_PREFIX}${applyVoice(txt, voiceCtx, lastVoice || {})}`;

  // 0. If the user uttered a quoted/hypothetical/negated directive directly to Lize, acknowledge without acting
  if (isCommandBlocked && (STOP_RE.test(clean) || DESPAWN_RE.test(clean) || parseGoalCommand(clean) || parseGoalCommand(raw))) {
    return say("お話として受け取りました。実際に動かす時は、そのまま指示してくださいね。");
  }

  // 1. Stop / Cancel
  if (!isCommandBlocked && STOP_RE.test(clean)) {
    const n = manager?.stopAll?.(player.id) || 0;
    return n > 0
      ? say("わかりました。今の作業を止めて、その場で待機しますね。")
      : say("今はまだ動いている機体がいません。必要になったら呼んでくださいね。");
  }

  // 2. Despawn / Recall
  if (!isCommandBlocked && DESPAWN_RE.test(clean)) {
    const n = manager?.despawnAll?.(player.id) || 0;
    return n > 0
      ? say("了解です。いったん戻りますね。また必要な時にリモコンで呼んでください。")
      : say("すでに全員戻っていますよ。");
  }

  // 2.5. World Memory & Named Landmark Bookmarks
  if (bmIntent && memory && CONFIG.LIZE_MEMORY) {
    if (bmIntent.kind === "save" && bmIntent.name) {
      if (!player.location) return say("現在地の座標を確認できませんでした。");
      const saved = memory.saveBookmark(player.id, bmIntent.name, player.location, player.dimension?.id || "minecraft:overworld", nowMs);
      if (saved) {
        return say(`「${saved.name}」を (${saved.x}, ${saved.y}, ${saved.z}) として記憶しました。`);
      }
    }
    if (bmIntent.kind === "delete" && bmIntent.name) {
      const ok = memory.deleteBookmark(player.id, bmIntent.name);
      return ok
        ? say(`「${bmIntent.name}」の記憶を消去しました。`)
        : say(`「${bmIntent.name}」という場所は記録に見つかりませんでした。`);
    }
    if (bmIntent.kind === "list") {
      const list = memory.listBookmarks(player.id);
      const st = memory.worldMem?.stats?.();
      if (!list.length) {
        const extra = st && st.visited > 0 ? `（探索済みチャンク: ${st.visited}件）` : "";
        return say(`まだ名前付きの場所は覚えていません。「ここを拠点として覚えて」のように教えてください。${extra}`);
      }
      const lines = list.slice(0, 8).map((b) => `・${b.name}: (${b.x}, ${b.y}, ${b.z})`);
      return `${SAY_PREFIX}覚えている場所はこちらです。\n§7${lines.join("\n")}`;
    }
    if (bmIntent.kind === "where" && bmIntent.name) {
      const bm = memory.getBookmark(player.id, bmIntent.name);
      if (bm) {
        const distTxt = player.location && (player.dimension?.id || "minecraft:overworld") === bm.dimId
          ? `（ここから約${Math.round(Math.hypot(bm.x - player.location.x, bm.y - player.location.y, bm.z - player.location.z))}ブロック）`
          : "";
        return say(`「${bm.name}」は (${bm.x}, ${bm.y}, ${bm.z}) です${distTxt}。`);
      }
    }
    if (bmIntent.kind === "goto" && bmIntent.name && !isCommandBlocked && manager) {
      const bm = memory.getBookmark(player.id, bmIntent.name);
      if (bm) {
        if (ownerBots.length === 0) manager.spawnBot?.(player);
        const res = manager.setGoalAll?.(player.id, `goto ${bm.x} ${bm.y} ${bm.z}`);
        if (res?.ok) {
          hooks?.emit?.("lize:order_accepted", { ownerId: player.id, player, nowMs });
          return say(`記憶している「${bm.name}」(${bm.x}, ${bm.y}, ${bm.z}) へ向かいますね。`);
        }
      }
    }
  }

  // 3. In-flight Task Quantity Adjustment / Why-Status Inquiry (dialog_task.js)
  if (dReq?.kind === "correct_amount" && hasBots && typeof manager?.updateGoalNeed === "function") {
    const updater = dReq.amount === "half"
      ? (cur) => Math.max(1, Math.floor(cur / 2))
      : () => dReq.amount;
    const res = manager.updateGoalNeed(player.id, updater);
    if (res?.ok) {
      hooks?.emit?.("lize:order_accepted", { ownerId: player.id, player, nowMs });
      return say(`了解です。目標の数を${res.nextNeed}個に変更しました。`);
    }
    return say("今進めている作業には、個数の設定がありません。新しい目標を教えてくださいね。");
  }

  if ((dReq?.kind === "why" || dReq?.kind === "status") && hasBots) {
    const primary = ownerBots[0];
    const task = primary?.goalSpec
      ? {
          key: `goal:${primary.id}`,
          kind: primary.goalSpec.kind,
          target: primary.goalSpec.targetId || primary.goalSpec.kind,
          amount: primary.goalSpec.need,
          phase: primary.goalSpec.kind === "deliver" ? "deliver" : "gather_block",
          status: "active",
        }
      : null;
    const base = explainDialogTask(task, null, true);
    const qRem = primary?.goalQueue?.length ? `／残り工程${primary.goalQueue.length}件` : "";
    const labelSuffix = primary?.label ? `（現在: ${primary.label}${qRem}）` : "";
    return say(`${base}${labelSuffix}`);
  }

  // 3.5. Inventory free-slot / fullness check
  if (hasBots && /(空き枠|空きスロット|インベントリ.*(空|いっぱい|満杯)|持ち物.*(空|いっぱい|満杯))/.test(clean)) {
    const primary = ownerBots[0];
    const cont = primary?.sim?.getComponent?.("minecraft:inventory")?.container;
    if (cont) {
      let empty = 0;
      for (let i = 0; i < cont.size; i++) if (!cont.getItem(i)) empty++;
      return say(`${primary.name}の空き枠は現在 ${empty} / ${cont.size} スロットです。`);
    }
  }

  // 4. Status & Mood report
  if (STATUS_RE.test(clean)) {
    const list = manager?.listStatus?.(player.id) || [];
    const mood = affectState && affectState.tension >= 0.5
      ? "周囲を警戒しています"
      : (affectState && affectState.relief >= 0.6 ? "落ち着いて順調です" : "安定して稼働中です");
    if (!list.length) return say(`${mood}。現在は待機中で、まだ召喚されていません。`);
    const lines = list.map((b) => `${b.name}: [${b.label}] (${b.pos})`);
    return `${SAY_PREFIX}${mood}。\n§7${lines.join(" / ")}`;
  }

  // 5. Natural-language Action / Resource Order (single or multi-step queue)
  if (parsedOrder && manager) {
    const activeCount = ownerBots.length;
    if (activeCount === 0) manager.spawnBot?.(player);
    let res = null;
    if (parsedQueue.length > 0 && typeof manager.setGoalQueueAll === "function") {
      res = manager.setGoalQueueAll(player.id, parsedQueue);
    } else {
      const goalCmd = /(くれ|ください|ちょうだい|渡して|持ってきて|届けて)/.test(raw) ? raw : clean;
      res = manager.setGoalAll?.(player.id, goalCmd) || manager.setGoalAll?.(player.id, raw);
    }
    if (res?.ok) {
      hooks?.emit?.("lize:order_accepted", { ownerId: player.id, player, nowMs });
      const baseReply = formatGoalReply(res.spec);
      const qNote = parsedQueue.length > 1 ? `（全${parsedQueue.length}工程を順番に進めます）` : "";
      const cNote = res.spec?.constraint === "ignore" ? "敵は極力無視して進みます。"
        : res.spec?.constraint === "flee" ? "安全第一で進めます。"
        : res.spec?.constraint === "aggressive" ? "周囲の敵を倒しながら進みます。" : "";
      return say(`${baseReply}${qNote}${cNote ? " " + cNote : ""}`);
    }
  }

  // 6. World Honesty (latest real-world news / outside events)
  const latestCat = detectLatestTopic(raw);
  if (latestCat) {
    const used = Array.isArray(recentHonesty) ? recentHonesty : [];
    const line = pickHonestyLine(latestCat, used);
    if (Array.isArray(recentHonesty)) {
      recentHonesty.push(line);
      if (recentHonesty.length > 4) recentHonesty.shift();
    }
    return say(line);
  }

  // 7. Chat Tools Calculator (stacks, gear cost, probability, distance, arithmetic)
  const qaCtx = buildGroundedQaCtx({ player, manager, world, affectState });
  const toolHit = tryTool(clean, qaCtx) || tryTool(raw, qaCtx);
  if (toolHit) {
    return say(toolHit);
  }

  // 9.5. Tier 3 Resource Memory & Categorized Inventory queries
  if (/(見つけた|覚えている|記憶してる)資源|さっきの鉱石/.test(clean)) {
    const st = getResourceMemoryStats(player.id);
    if (!st || !st.total) return say("まだ記録している資源スポットはありません。採掘や探索を進めながら覚えていきますね。");
    const cats = Object.entries(st.byCategory || {}).map(([k, v]) => `${k}:${v}箇所`).join("、");
    return say(`現在、${st.total}箇所の資源スポットを記録しています（${cats}）。`);
  }
  if (/(持ち物|インベントリ).*(分類|カテゴリ)|カテゴリ別/.test(clean)) {
    const primary = ownerBots[0];
    const summary = summarizeInvByCategory(primary?.lastObs?.invCounts);
    if (summary) return say(summary);
  }

  // 8. Grounded QA (live inventory, time, HP, hostiles, home, biome, dimension)
  const qaHit = answerQuestion(clean, qaCtx) || answerQuestion(raw, qaCtx);
  if (qaHit) {
    return say(qaHit);
  }

  // 9. Greetings / Thanks / Praise
  if (GREET_RE.test(clean)) {
    if (affectState) try { noteEvent(affectState, { kind: "task_success", key: `greet:${Math.floor(nowMs / 10000)}` }, nowMs); } catch {}
    if (/ありがとう|助か/.test(clean)) return say("お役に立ててよかったです。またいつでも頼ってくださいね。");
    if (/おつかれ|お疲れ|すごい|えらい/.test(clean)) return say("ありがとうございます。そう言っていただけると、とても励みになります。");
    if (/おはよう/.test(clean)) return say("おはようございます。今日も安全第一で進めましょう。");
    if (/こんばんは/.test(clean)) return say("こんばんは。夜の作業も周囲を警戒して進めますね。");
    return say("はい、よろしくお願いいたします。");
  }

  // 10. Knowledge Base Q&A
  const hit = lookupAll(clean) || lookupAll(raw);
  if (hit?.entry?.answer) {
    return say(hit.entry.answer);
  }

  // 11. Tier 3 Rich Casual Conversation (gen_speech.js) when directly spoken to
  if (direct || addressed) {
    const genTopic = pickCasualGenTopic(clean) || "idle_thought";
    const line = genSpeech({ bond: 55, hour: voiceCtx.hour ?? 12, x: qaCtx.x, env: qaCtx.env }, genTopic);
    return say(line);
  }
  return null;
}

export function attachLizeDialogue({ hooks, world, system, manager } = {}) {
  const affects = new Map();     // ownerId -> affect state
  const cooldowns = new Map();   // `${ownerId}:${topic}` -> untilMs
  const lastChatAt = new Map();  // ownerId -> ms
  const lastSayAt = new Map();   // ownerId -> ms
  const recentHonesty = [];      // last 4 honesty lines
  const lastVoice = {};          // ruleId -> last variant idx
  const memory = createLizeMemory({ world });
  let lastSavedAt = 0;

  // Restore persisted affect states from world DynamicProperty (best-effort)
  function loadPersistedAffects(now = Date.now()) {
    try {
      const raw = world?.getDynamicProperty?.(AFFECT_DP_KEY);
      if (typeof raw !== "string" || !raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      for (const [oid, data] of Object.entries(parsed)) {
        affects.set(oid, restoreAffect(data, now));
      }
    } catch {}
  }

  function savePersistedAffects(now = Date.now(), force = false) {
    if (!force && now - lastSavedAt < AFFECT_SAVE_INTERVAL_MS) return;
    if (typeof world?.setDynamicProperty !== "function") return;
    try {
      const out = {};
      for (const [oid, st] of affects.entries()) {
        out[oid] = serializeAffect(st);
      }
      const json = JSON.stringify(out);
      if (json.length <= 30000) {
        world.setDynamicProperty(AFFECT_DP_KEY, json);
        lastSavedAt = now;
      }
    } catch {}
  }

  loadPersistedAffects(Date.now());

  function getAffect(ownerId, now = Date.now()) {
    const k = ownerId || "solo";
    let st = affects.get(k);
    if (!st) { st = createAffect(now); affects.set(k, st); }
    return st;
  }

  function findPlayer(ownerId) {
    if (!ownerId || !world?.getAllPlayers) return null;
    try {
      for (const p of world.getAllPlayers()) {
        if (p.id === ownerId) return p;
      }
    } catch {}
    return null;
  }

  function findOwnerForBot(botId) {
    const b = manager?.bots?.get?.(botId);
    return b?.ownerId || null;
  }

  function speakTopic(ownerId, topic, cooldownMs, text, now = Date.now()) {
    if (!CONFIG.LIZE_ENABLED || !CONFIG.LIZE_DIALOGUE || !ownerId || !text) return false;
    const ck = `${ownerId}:${topic}`;
    if ((cooldowns.get(ck) || 0) > now) return false;
    const p = findPlayer(ownerId);
    if (!p) return false;
    cooldowns.set(ck, now + cooldownMs);
    lastSayAt.set(ownerId, now);
    try { p.sendMessage(text); return true; } catch { return false; }
  }

  if (hooks) {
    hooks.on("bot:spawned", (p) => {
      const oid = p?.ownerId;
      speakTopic(oid, "spawned", 5000, `${SAY_PREFIX}作業補助機、LIZE-07です。……リゼ、と呼んでください。準備できています。`);
    });

    hooks.on("bot:brain_tick", (p) => {
      if (!CONFIG.LIZE_ENABLED || !p?.ownerId || !p?.obs) return;
      const oid = p.ownerId;
      const now = p.nowMs || Date.now();
      const o = p.obs;

      // Passive world memory recording (read-only, throttled flush)
      if (CONFIG.LIZE_MEMORY && o.sp) {
        try {
          memory.worldMem.recordVisit(o.sp, o.dimId || "minecraft:overworld");
          memory.flushWorldMemory(now, false);
        } catch {}
      }

      if (!CONFIG.LIZE_DIALOGUE) return;
      const st = getAffect(oid, now);
      const threat = o.nearestCreeper || o.nearestHostile || null;
      try {
        observe(st, {
          visibleHostiles: o.visibleHostiles || 0,
          visibleNearestDist: threat ? threat.dist : undefined,
          visibleCause: threat ? threat.typeId : undefined,
          ownerTargeted: !!(threat && o.ownerDist != null && o.ownerDist <= 8 && threat.dist <= 10),
          ownerHpPct: o.ownerHpPct,
          ownerDist: o.ownerDist,
          atHome: o.homeDist != null && o.homeDist <= 12,
          homeDist: o.homeDist,
        }, now);

        const gh = gazeHint(st, now);
        if (gh) {
          hooks.emit("lize:gaze_hint", { id: p.id, ownerId: oid, gaze: gh, nowMs: now });
        }

        const chatAgoMs = now - (lastChatAt.get(oid) || 0);
        const lastAnySayAgoMs = now - (lastSayAt.get(oid) || 0);
        const u = planUtterance(st, {
          now,
          chatAgoMs,
          lastAnySayAgoMs,
          questionOpen: false,
          bond: 50,
          names: localizeMobName,
        });
        if (u?.text) {
          const voiced = applyVoice(u.text, {}, lastVoice);
          if (speakTopic(oid, `affect_${u.intent}`, 4000, `${SAY_PREFIX}${voiced}`, now)) {
            noteSaid(st, u, now);
          }
        }
        savePersistedAffects(now, false);
      } catch {}
    });

    hooks.on("mine:done", (p) => {
      const tid = String(p?.typeId || "");
      const oidAll = findOwnerForBot(p?.id);
      if (CONFIG.LIZE_MEMORY && oidAll && p?.cell && tid) {
        try { rememberObservedResource(oidAll, p.dim?.id || "minecraft:overworld", p.cell, tid, Date.now(), p.id); } catch {}
      }
      if (!/(diamond_ore|ancient_debris|emerald_ore)/.test(tid)) return;
      const oid = findOwnerForBot(p?.id);
      const itemLabel = tid.includes("diamond") ? "ダイヤモンド鉱石" : tid.includes("ancient_debris") ? "古代の残骸" : "エメラルド鉱石";
      speakTopic(oid, `rare_${tid}`, 20000, `${SAY_PREFIX}${itemLabel}を見つけました。安全を確認して回収しますね。`);
    });

    hooks.on("craft:done", (p) => {
      const rec = String(p?.recipe || "");
      if (!/^(iron_pickaxe|diamond_pickaxe|diamond_armor_set|ender_eye)$/.test(rec)) return;
      const oid = findOwnerForBot(p?.id);
      const label = rec === "iron_pickaxe" ? "鉄のツルハシ"
        : rec === "diamond_pickaxe" ? "ダイヤのツルハシ"
        : rec === "diamond_armor_set" ? "ダイヤ防具一式"
        : "エンダーアイ";
      speakTopic(oid, `craft_${rec}`, 10000, `${SAY_PREFIX}${label}のクラフトを完了しました。`);
    });

    hooks.on("tool:missing", (p) => {
      const oid = findOwnerForBot(p?.id);
      speakTopic(oid, "tool_missing", 15000, `${SAY_PREFIX}ツルハシが足りなくなったので、手持ちの資材で作り直しますね。`);
    });

    hooks.on("combat:creeper", (p) => {
      const oid = findOwnerForBot(p?.id);
      const now = Date.now();
      if (oid) {
        try { noteEvent(getAffect(oid, now), { kind: "danger_seen", key: `creeper:${Math.floor(now / 4000)}`, cause: "creeper" }, now); } catch {}
      }
      if (CONFIG.LIZE_MEMORY) {
        try {
          const b = manager?.bots?.get?.(p?.id);
          if (b?.lastObs?.sp) memory.worldMem.recordDanger(b.lastObs.sp, b.lastObs.dimId || "minecraft:overworld", "creeper");
        } catch {}
      }
      speakTopic(oid, "creeper", 12000, `${SAY_PREFIX}クリーパーを確認しました。安全距離を取って回避します。`, now);
    });

    hooks.on("deliver:start", (p) => {
      const oid = findOwnerForBot(p?.id);
      speakTopic(oid, "deliver_start", 5000, `${SAY_PREFIX}目標分の確保ができたので、今そちらへお届けに向かいますね。`);
    });

    hooks.on("deliver:done", (p) => {
      const oid = p?.ownerId || findOwnerForBot(p?.id);
      const n = p?.count || 0;
      const msg = n > 0
        ? `${SAY_PREFIX}お待たせしました！集めたアイテム（${n}個）をお渡ししましたよ。`
        : `${SAY_PREFIX}お届け完了しました。`;
      speakTopic(oid, "deliver_done", 3000, msg);
    });

    hooks.on("chest:registered", (p) => {
      const oid = p?.ownerId || findOwnerForBot(p?.id);
      if (CONFIG.LIZE_MEMORY && p?.pos) {
        try { memory.worldMem.recordContainer(p.pos, p.dim?.id || "minecraft:overworld", "shared_chest"); } catch {}
      }
      speakTopic(oid, "chest_reg", 5000, `${SAY_PREFIX}共有チェストを設置しました。これから資源をまとめていきますね。`);
    });

    hooks.on("chest:deposited", (p) => {
      const oid = p?.ownerId || findOwnerForBot(p?.id);
      if ((p?.count || 0) > 0) {
        speakTopic(oid, "chest_dep", 8000, `${SAY_PREFIX}共有チェストへ${p.count}個のアイテムを格納しました。`);
      }
    });

    hooks.on("goal:done", (p) => {
      const oid = findOwnerForBot(p?.id);
      const now = Date.now();
      if (oid) {
        try {
          noteEvent(getAffect(oid, now), { kind: "task_success", key: `goal:${now}` }, now);
          savePersistedAffects(now, true);
          if (CONFIG.LIZE_MEMORY) memory.flushWorldMemory(now, true);
        } catch {}
      }
      speakTopic(oid, "goal_done", 3000, `${SAY_PREFIX}お待たせしました。ご依頼の作業が完了しましたよ。`, now);
    });
  }

  function sayToLize(player, text) {
    if (!player) return null;
    const now = Date.now();
    lastChatAt.set(player.id, now);
    const reply = handleLizeChat(player, text, {
      manager,
      affectState: getAffect(player.id, now),
      world,
      hooks,
      memory,
      recentHonesty,
      lastVoice,
      nowMs: now,
      direct: true,
    });
    if (reply) {
      lastSayAt.set(player.id, now);
      try { player.sendMessage(reply); } catch {}
    }
    return reply;
  }

  try {
    world?.afterEvents?.chatSend?.subscribe((ev) => {
      if (!CONFIG.LIZE_ENABLED || !CONFIG.LIZE_DIALOGUE) return;
      const player = ev?.sender;
      if (!player || player.typeId !== "minecraft:player") return;
      const now = Date.now();
      lastChatAt.set(player.id, now);
      const reply = handleLizeChat(player, ev.message, {
        manager,
        affectState: getAffect(player.id, now),
        world,
        hooks,
        memory,
        recentHonesty,
        lastVoice,
        nowMs: now,
        direct: false,
      });
      if (reply) {
        lastSayAt.set(player.id, now);
        system?.run?.(() => {
          try { player.sendMessage(reply); } catch {}
        });
      }
    });
  } catch {}

  return { sayToLize, getAffect, savePersistedAffects, memory };
}
