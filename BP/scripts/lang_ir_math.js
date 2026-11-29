// lang_ir_math.js — Phase5 R01 U1: understanding.tokens から作る単一中間表現 (IR) と
// 現行 parseOrder 結果との比較の純粋核。記録のみで読み手を持たない (読み手化は U2 以降)。
// id 解決の正は order_parser 側に残す: tokens.materials[].id は短縮形であり完全 id へはここで確定しない。
export const LANG_IR_VERSION = 1;

export function buildLangIR(und) {
  try {
    const t = und?.tokens; if (!t) return null;
    return {
      v: LANG_IR_VERSION,
      normalized: typeof und.normalized === "string" ? und.normalized : null,
      materials: (Array.isArray(t.materials) ? t.materials : []).map((m) => ({ id: m?.id ?? null, name: m?.name ?? null, matched: m?.matched ?? null })),
      numbers: (Array.isArray(t.numbers) ? t.numbers : []).map((n) => ({ value: (typeof n?.value === "number" && Number.isFinite(n.value)) ? n.value : null, text: n?.text ?? null })),
      verbs: (Array.isArray(t.verbs) ? t.verbs : []).map((v) => ({ verb: v?.verb ?? null, tag: v?.tag ?? null })),
      constraints: (Array.isArray(t.constraints) ? t.constraints : []).map((c) => ({ kind: c?.kind ?? null, value: c?.value ?? null })),
      negations: Array.isArray(t.negations) ? t.negations : [],
      hasReference: und?.features?.hasReference === true,
      isQuestion: und?.features?.isQuestion === true,
      isOrder: und?.features?.isOrder === true,
    };
  } catch { return null; }
}

// R01 U3b: IR から候補抽出の材料 (matched 文字列・数値・出現順) だけを取り出す純粋核。
// id 解決はしない (解決の正は order_parser の scanMentions)。IR 側に id 変換表は作らない。
export function irCandidateHints(ir) {
  try {
    if (!ir || typeof ir !== "object") return null;
    const mats = (Array.isArray(ir.materials) ? ir.materials : []).map((m) => (typeof m?.matched === "string" && m.matched) ? m.matched : null).filter(Boolean);
    const nums = (Array.isArray(ir.numbers) ? ir.numbers : []).map((n) => (typeof n?.value === "number" && Number.isFinite(n.value)) ? n.value : null).filter((v) => v !== null);
    if (!mats.length && !nums.length) return null;
    return { mats, nums };
  } catch { return null; }
}

export function compareLangIR(ir, parsed) {
  try {
    if (!ir || typeof ir !== "object") return { agree: false, diffs: [{ cls: "other", detail: "invalid_input" }] };
    if (!parsed) return { agree: false, diffs: [{ cls: "other", detail: "parsed_null" }] };
    const diffs = [];
    // 素材: 短縮 id と完全 id は直接比較しない。name/matched で対応が取れなければ dict_id。
    const tgt = parsed.target || null;
    const tgtName = tgt?.name ?? null;
    const tgtId = typeof tgt === "string" ? tgt : (tgt?.item || tgt?.block || tgt?.entity || null);
    if ((ir.materials || []).length && tgtId) {
      const hit = ir.materials.some((m) => (tgtName && (m.name === tgtName || m.matched === tgtName)) || (m.matched && String(tgtId).includes(String(m.matched))) || (m.name && String(tgtId).includes(String(m.name))));
      if (!hit) diffs.push({ cls: "dict_id", detail: "material_unmatched" });
    }
    if (typeof parsed.amount === "number" && Number.isFinite(parsed.amount) && (ir.numbers || []).length) {
      if (!ir.numbers.some((n) => n.value === parsed.amount)) diffs.push({ cls: "amount", detail: "amount_unmatched" });
    }
    const pNeg = Array.isArray(parsed.negations) ? parsed.negations.length : 0;
    if ((ir.negations || []).length !== pNeg) diffs.push({ cls: "negation", detail: "negation_count" });
    return { agree: diffs.length === 0, diffs };
  } catch { return { agree: false, diffs: [{ cls: "other", detail: "exception" }] }; }
}
