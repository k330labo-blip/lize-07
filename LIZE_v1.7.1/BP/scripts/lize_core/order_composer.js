// lize_core/order_composer.js — Constraint extraction, multi-step order queue splitting & catalog-driven intent parsing

import { parseJapaneseAmount, lookupCatalogEntry, BLOCK_CATALOG, MOB_CATALOG, RECIPE_CATALOG, ARMOR_SET_PIECES } from "./catalog.js";
import { parseGoalCommand } from "./tasks.js";

const CONSTRAINT_PATTERNS = [
  { key: "ignore", re: /(?:敵を無視して|モンスターを無視して|戦わずに|戦闘なしで|敵はスルーして|無視して)/g },
  { key: "aggressive", re: /(?:敵を倒しながら|倒しながら|敵を倒しつつ|積極的に戦って)/g },
  { key: "flee", re: /(?:危なくなったら逃げて|安全第一で|無理しないで|死なないように)/g },
];

const SPLIT_RE = /(?:してから|てから|でから|したあとで?|たあとで?|た後で?|そのあとで?|その後で?|それから|そして|、次に|次に)/;
const HUNT_VERB_RE = /(?:倒して|討伐|狩って|狩り|退治|一掃|やっつけて|キル|hunt|kill)/i;
const CRAFT_VERB_RE = /(?:作って|つくって|クラフト|焼いて|精錬して|製作|生成|craft|smelt)/i;
const GATHER_VERB_RE = /(?:集めて|掘って|採掘|取って|とって|切って|伐採|確保|調達|くれ|ください|ちょうだい|欲しい|ほしい|get|mine)/i;

export function extractConstraint(text) {
  let clean = String(text || "").normalize("NFKC").trim();
  let constraint = null;
  for (const p of CONSTRAINT_PATTERNS) {
    if (p.re.test(clean)) {
      constraint = p.key;
      clean = clean.replace(p.re, " ");
    }
    p.re.lastIndex = 0;
  }
  clean = clean.replace(/^[\s、,，]+|[\s、,，]+$/g, "").replace(/\s+/g, " ");
  return { constraint, clean };
}

function parseSingleClause(clause, constraint = null) {
  const s = String(clause || "").trim();
  if (!s) return null;

  const isHunt = HUNT_VERB_RE.test(s);
  const isCraft = CRAFT_VERB_RE.test(s);
  const isGather = GATHER_VERB_RE.test(s);
  const deliver = /(くれ|ください|ちょうだい|渡して|持ってきて|届けて)/.test(s);
  const preferSource = isHunt ? "mob" : (isCraft ? "recipe" : null);

  // Check catalog first for specific items/mobs/recipes that parseGoalCommand doesn't specialize
  const cat = lookupCatalogEntry(s, preferSource);
  const needFromAmount = parseJapaneseAmount(s, null);

  if (cat) {
    if (cat.source === "armor_set" && ARMOR_SET_PIECES[cat.id]) {
      return {
        kind: "armor_set",
        targetId: cat.id,
        pieces: ARMOR_SET_PIECES[cat.id],
        label: cat.label,
        deliver,
        constraint,
        raw: s,
      };
    }
    if (cat.source === "mob" && (isHunt || isGather || /羊毛|革|肉|骨|糸|エンダーパール|ブレイズロッド|火薬|スライムボール/.test(s))) {
      const info = MOB_CATALOG[cat.id];
      return {
        kind: "hunt",
        targetId: cat.id,
        mobs: info.mobs,
        dropItem: isHunt ? null : info.dropItem,
        need: needFromAmount || (isHunt ? 3 : 4),
        label: info.label,
        deliver,
        constraint,
        raw: s,
      };
    }
    if (cat.source === "recipe" && RECIPE_CATALOG[cat.id] && (isCraft || isGather || deliver)) {
      const defaultN = cat.id === "minecraft:torch" ? 16 : (cat.id === "minecraft:glass" || cat.id === "minecraft:bread" ? 8 : 1);
      return {
        kind: "craft",
        targetId: cat.id,
        need: needFromAmount || defaultN,
        label: cat.label,
        deliver,
        constraint,
        raw: s,
      };
    }
    // Check legacy parseGoalCommand for classic high-priority ores/wood/diamond_armor/dragon/goto/follow
    const legacy = parseGoalCommand(s);
    if (legacy && !(cat.source === "block" && cat.id !== legacy.targetId && cat.alias.length >= 3)) {
      if (needFromAmount && legacy.need) legacy.need = needFromAmount;
      if (constraint) legacy.constraint = constraint;
      return legacy;
    }
    if (cat.source === "block" && BLOCK_CATALOG[cat.id] && (isGather || isCraft || deliver || needFromAmount !== null)) {
      const info = BLOCK_CATALOG[cat.id];
      return {
        kind: "collect_block",
        targetId: cat.id,
        blocks: info.blocks,
        yHint: info.yHint,
        need: needFromAmount || 16,
        label: info.label,
        deliver,
        constraint,
        raw: s,
      };
    }
  }

  const fallback = parseGoalCommand(s);
  if (fallback) {
    if (needFromAmount && fallback.need) fallback.need = needFromAmount;
    if (constraint) fallback.constraint = constraint;
    return fallback;
  }
  return null;
}

export function parseOrderQueue(rawText) {
  const { constraint, clean } = extractConstraint(rawText);
  if (!clean) return [];
  const stripped = clean.replace(/^(リゼ|りぜ|lize)[、,，:：\s　]*/i, "").trim();
  if (!stripped) return [];

  const parts = stripped.split(SPLIT_RE).map((p) => p.replace(/^[\s、,，]+|[\s、,，]+$/g, "")).filter(Boolean);
  const queue = [];
  for (const part of parts.slice(0, 4)) {
    const spec = parseSingleClause(part, constraint);
    if (spec) queue.push(spec);
  }
  return queue;
}
