// unsupported_intent.js — 0-C7 (cycle1337): 未対応の依頼が知識説明・計算・別作業へ流れて
// 「受理されたのか判断できない」状態になるのを防ぐ純粋核。意図の形 (座標三つ組+移動動詞、
// 条件節+動詞のみの後続、容器+出し入れ動詞、手持ち+受け渡し動詞、案内+目的地) だけで判定し、
// 対応する実行経路が無いものは「何ができないか」をその場で返すための分類を返す。
// 純粋: @minecraft/server を import しない。例外を投げない。迷ったら null (従来経路) へ倒す。
// 判定材料として parseOrder の結果 (parsedKind / hasTarget) を任意で受け取る:
// 注文として成立している発話 (材料メンションのある条件付き注文など) はゲート対象にしない。

function s(v) { return typeof v === "string" ? v : ""; }

const COORD_TRIPLE_RE = /-?\d{1,6}[\s,、]+-?\d{1,6}[\s,、]+-?\d{1,6}/;
const MOVE_VERB_RE = /来て|来い|行って|移動して|向かって|集合して/;
// R08 (P5): 座標三つ組の抽出。COORD_TRIPLE_RE は整数部だけに一致するため抽出には流用しない。
const COORD_EXTRACT_RE = /(-?\d+(?:\.\d+)?)[\s,、]+(-?\d+(?:\.\d+)?)[\s,、]+(-?\d+(?:\.\d+)?)/;
export function extractCoordOrder(text) {
  try {
    const t = s(text);
    if (!t) return null;
    if (/[？?]/.test(t) || /教えて|ですか/.test(t)) return null;
    const m = COORD_EXTRACT_RE.exec(t);
    if (!m) return null;
    const after = t.slice(m.index + m[0].length);
    const vm = MOVE_VERB_RE.exec(after);
    if (!vm) return null;
    const x = Number(m[1]), y = Number(m[2]), z = Number(m[3]);
    if (![x, y, z].every((v) => Number.isFinite(v))) return null;
    const rest = (t.slice(0, m.index) + after.slice(vm.index + vm[0].length)).replace(/^(座標|へ|まで|に|、|。|\s)+/, "").trim();
    return { x, y, z, rest };
  } catch { return null; }
}
const COND_PREFIX_RE = /たら|なったら|になったら|降ったら|やんだら|止んだら|れば|ている間|てる間/; // P5-R06
const COND_ACTION_RE = /戻って|帰って|帰還|来て|待って|寝て|休んで/;
const CONTAINER_RE = /チェスト|倉庫|トラップチェスト|樽|バレル|シュルカー/;
const TRANSFER_VERB_RE = /出して|取り出して|取出して|入れて|しまって|預けて|移して/;
const HELD_RE = /手持ち|持っている|持ってる/;
const HANDOVER_RE = /渡して|渡す|ちょうだい|頂戴/;
const GUIDE_RE = /案内して|案内し|連れて行って|連れてって|連れていって/;
const GUIDE_DEST_RE = /まで|拠点|家|座標|村|入口|出口/;
// 0-C7 追加 (cycle1532, A05 実測確定): 「<容器>から<品目>を持ってきて」は parseOrder が
// 容器自体を主対象にする誤受理になる。役割の組 (容器+から+後段の品目句+運搬動詞) で
// 前段ゲートにする。質問形・仮定形は 0-C1 の領分として対象外。
const FETCH_VERB_RE = /持ってきて|持って来て|持ってくる|持って来る|取ってきて|取り出して|取出して/;
const SOURCE_FROM_RE = /(?:チェスト|トラップチェスト|倉庫|樽|バレル|シュルカー(?:ボックス)?)から(.+)/;
// P5-R09 FARM-GATE-01 (0-O5/0-C7): 農地・畑の自動建設・耕作・植え付けは未実装で、図面にも畑は無い。
// 「畑を作って」は parseOrder で build 化し行き止まりになるため、注文成立でも止める前段ゲートにする。
const FARM_TARGET_RE = /(農地|畑|農場)/;
const FARM_VERB_RE = /(作って|作れ|作る|建てて|建てる|耕して|耕す)/;
const FARM_NEG_RE = /(しないで|しない|するな|作るな|建てるな|耕すな|作らないで|耕さないで)/;

export function detectUnsupportedIntent(text, opts = {}) {
  try {
    const t = s(text);
    if (!t) return null;
    const parsedKind = opts && typeof opts.parsedKind === "string" ? opts.parsedKind : null;
    const hasTarget = !!(opts && opts.hasTarget);
    const hasOrder = !!parsedKind && parsedKind !== "clarify" && hasTarget;

    // 手持ちの受け渡し: parseOrder が採集に化けるため、注文成立でも優先して止める
    if (HELD_RE.test(t) && HANDOVER_RE.test(t)) {
      return { kind: "hand_over_held", missing: "手持ちの物を渡す指定", reply: "それはまだできません。手持ちの物を渡す指定は、文字指示では未対応です" };
    }
    // 出典容器からの取り出し (cycle1532): 注文が「成立」してしまうため hasOrder より前に止める。
    // 条件: 容器直後の「から」、後段に品目句 (を/数量を含む句)、同一句内の運搬動詞、質問・仮定でないこと
    {
      const m = SOURCE_FROM_RE.exec(t);
      if (m && FETCH_VERB_RE.test(t) && !/[？?]/.test(t) && !/たら|れば|なら/.test(t)) {
        const rest = m[1];
        if (/(を|個|スタック|本|枚|粒|匹)/.test(rest) || rest.replace(/を|持って.+|取って.+|取り出して|取出して/g, "").length >= 1) {
          return { kind: "chest_transfer", missing: "チェストの出し入れ", reply: "それはまだできません。チェストの出し入れは、文字指示では未対応です。集めた物の入庫は自動で行います" };
        }
      }
    }
    // 案内 (先導): escort (追随) として受理されてしまうため、注文成立でも止める
    if (GUIDE_RE.test(t) && GUIDE_DEST_RE.test(t)) {
      return { kind: "guide_to", missing: "目的地への案内", reply: "それはまだできません。目的地への案内は未対応です。ついてくることはできます" };
    }
    // 案内 (目的地なし, 0-C7 cyc2363 A04): 「案内して」単独・「連れて行って」単独を escort 追随として
    // 誤受理せず未対応を明示する。定義・否定・仮定形は 0-C1 の領分としてゲート対象にしない。
    if (GUIDE_RE.test(t) && !/(しないで|するな|って何|とは|教えて)/.test(t) && !/^(もし|仮に)/.test(t)) {
      return { kind: "guide_to", missing: "目的地への案内", reply: "それはまだできません。目的地への案内は未対応です。ついてくることはできます" };
    }
    // 指定座標への移動: 座標は数の組であって計算式ではない。質問形は対象外
    if (COORD_TRIPLE_RE.test(t) && MOVE_VERB_RE.test(t) && !/[？?]/.test(t) && !/教えて|ですか/.test(t)) {
      return { kind: "goto_coord", missing: "指定した座標への移動", reply: "それはまだできません。指定した座標への移動は、文字指示では未対応です" };
    }
    // 農地・畑の作成・耕作 (P5-R09 FARM-GATE-01): 質問形・否定形は 0-C1 の領分として発火しない
    if (FARM_TARGET_RE.test(t) && FARM_VERB_RE.test(t) && !/(教えて|方法|どう|？|\?)/.test(t) && !FARM_NEG_RE.test(t)) {
      return { kind: "farm_create", missing: "農地・畑の自動建設", reply: "それはまだできません。農地や畑の自動建設・耕作・植え付けは未対応です" };
    }
    // 以下は注文として成立していない発話だけを対象にする (成立した注文は壊さない)
    if (hasOrder) return null;
    // 条件節 + 動詞のみの後続 (「夜になったら拠点に戻って」): 条件付きの帰還・移動の予約は未対応。
    // 材料メンションのある条件付き注文は parseOrder が condition 付きで成立させるため、ここには来ない
    if (parsedKind !== "return_home" && COND_PREFIX_RE.test(t) && COND_ACTION_RE.test(t) && !hasTarget) { // P5-R06
      return { kind: "cond_action_only", missing: "条件が来たら動く予約", reply: "それはまだできません。条件が来たら動く予約は、文字指示では未対応です" };
    }
    // チェスト等の出し入れ: 実行部は内部にあるが、文字指示から到達する経路が無い
    if (CONTAINER_RE.test(t) && TRANSFER_VERB_RE.test(t)) {
      return { kind: "chest_transfer", missing: "チェストの出し入れ", reply: "それはまだできません。チェストの出し入れは、文字指示では未対応です。集めた物の入庫は自動で行います" };
    }
    return null;
  } catch { return null; }
}
