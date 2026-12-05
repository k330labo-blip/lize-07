// hunt_math.js — HUNT 系是正の純粋核 (cyc2385 統合, v0.5.126)
// HUNT-ANIMAL-PROGRESS-01 (cyc2384 A14・BLOCKER): 討伐計上が敵対限定の門の内側にあり、
// 牛・羊・豚・鶏を倒しても missionKills が永遠に増えず no_progress 中断になった。
// 是正の単一の正: 計上可否は「現行 hunt ステップの対象指定」で決める。
//   - 種別指定 (target が実体ID): その種別の死亡なら敵対でなくても数える。
//   - 汎用指定 ("hostile" または未指定): 従来どおり敵対の死亡だけを数える
//     (HUNT-SUBST-01 の種別照合・汎用形の回帰ガードを維持する)。
// 純粋関数のみ。例外は投げない。

// HUNT-VILLAGER-01: 村人は旧ID "minecraft:villager" と現行ID "minecraft:villager_v2" の
// 2つの typeId を持つ (辞書・注文の正は "villager")。種別照合では同一種として扱う。
// ゾンビ村人 (minecraft:zombie_villager) は別種であり、ここには含めない。
const HUNT_TYPE_VARIANTS = [["minecraft:villager", "minecraft:villager_v2"]];
function normHuntTypeId(id) { return typeof id === "string" && id ? (id.includes(":") ? id : "minecraft:" + id) : null; }
/** 狩猟の種別照合 (名前空間の補完と世代IDの等価を含む)。 */
export function huntTypeMatches(target, typeId) {
  try {
    const a = normHuntTypeId(target), b = normHuntTypeId(typeId);
    if (!a || !b) return false;
    if (a === b) return true;
    for (const g of HUNT_TYPE_VARIANTS) if (g.includes(a) && g.includes(b)) return true;
    return false;
  } catch { return false; }
}

// HUNT-NODROP-01 (v0.5.364): ドロップを持たない種別の明示定義。
// 根拠は実データ: BDS バニラ BP の loot_tables/entities/ に村人・行商人の
// ルートテーブルは存在せず (どちらも minecraft:loot を持たない)、倒しても何も落とさない。
// 行商人のラマは対象外: その実体定義は loot_tables/entities/llama.json
// (leather 0-2) を参照するドロップ持ちであり、従来どおり回収で数える。
// ゾンビ村人は rotten_flesh のドロップ持ちで別種 (照合でも一致しない)。
const HUNT_NO_DROP_TYPES = ["minecraft:villager", "minecraft:wandering_trader"];
/** その種別がドロップを持たないか (世代IDの等価込み)。 */
export function huntHasNoDrops(typeId) {
  try {
    if (!typeId || typeof typeId !== "string") return false;
    return HUNT_NO_DROP_TYPES.some((t) => huntTypeMatches(t, typeId));
  } catch { return false; }
}

/**
 * 死亡実体を現行 hunt ステップの進捗として数えてよいか。
 * @param {string|null|undefined} stepTarget hunt_entity ステップの target
 * @param {string|null|undefined} deadTypeId 死亡実体の typeId
 * @param {boolean} deadHostile 死亡実体が敵対か (GVC集合/monster族)
 */
export function huntKillCounts(stepTarget, deadTypeId, deadHostile) {
  try {
    if (!deadTypeId || typeof deadTypeId !== "string") return false;
    if (stepTarget && stepTarget !== "hostile") return huntTypeMatches(stepTarget, deadTypeId);
    return !!deadHostile;
  } catch { return false; }
}

/**
 * 走査候補 (hostiles/animals 等の実体配列) から typeId 一致の最寄りを返す。
 * HUNT-NEAREST-01 (cyc2384 A14 副次): 種別指定の選択が走査順 .find で最寄りでなかった是正。
 * entities: [{typeId, location}], selfPos: {x,y,z}。無ければ null。
 */
// HUNT-CREDIT-01 (0-N7, cyc2453): 討伐帰属。段1 damageSource の Bot 一致、段2 被弾台帳 (TTL 30秒・上限32件)。
export const HUNT_LEDGER_TTL_MS = 30000;
export const HUNT_LEDGER_MAX = 32;
export function huntCredit(input) {
  try {
    const i = input || {};
    if (!huntKillCounts(i.stepTarget, i.deadTypeId, i.deadHostile)) return { credit: false, via: null };
    if (i.attackerId && i.botId && i.attackerId === i.botId) return { credit: true, via: "damageSource" };
    const now = typeof i.now === "number" ? i.now : Date.now();
    if (typeof i.ledgerAt === "number" && now - i.ledgerAt >= 0 && now - i.ledgerAt <= HUNT_LEDGER_TTL_MS) return { credit: true, via: "ledger" };
    return { credit: false, via: null };
  } catch { return { credit: false, via: null }; }
}
export function noteHuntHit(ledger, entityId, now) {
  try {
    if (!(ledger instanceof Map) || !entityId) return ledger;
    const t = typeof now === "number" ? now : Date.now();
    for (const [k, v] of ledger) if (typeof v !== "number" || t - v > HUNT_LEDGER_TTL_MS) ledger.delete(k);
    ledger.delete(entityId); ledger.set(entityId, t); // 再打撃で挿入順も最新化する (上限切りで最新の関与が落ちないように)
    while (ledger.size > HUNT_LEDGER_MAX) { const oldest = ledger.keys().next().value; if (oldest === undefined) break; ledger.delete(oldest); }
    return ledger;
  } catch { return ledger; }
}
export function huntLedgerHitAt(ledger, entityId, now) {
  try {
    if (!(ledger instanceof Map) || !entityId) return null;
    const t = typeof now === "number" ? now : Date.now();
    const at = ledger.get(entityId);
    if (typeof at !== "number") return null;
    if (t - at > HUNT_LEDGER_TTL_MS || t - at < 0) { if (t - at > HUNT_LEDGER_TTL_MS) ledger.delete(entityId); return null; }
    return at;
  } catch { return null; }
}
export function nearestEntityOfType(entities, typeId, selfPos) {
  try {
    if (!Array.isArray(entities) || !typeId || !selfPos) return null;
    let best = null, bestD = Infinity;
    for (const e of entities) {
      if (!e || !huntTypeMatches(typeId, e.typeId) || !e.location) continue; // S304-004 (v0.5.312): 素の "cow" でも一致させる / HUNT-VILLAGER-01: 世代ID (villager_v2) も同一種として一致させる
      const dx = e.location.x - selfPos.x, dy = e.location.y - selfPos.y, dz = e.location.z - selfPos.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) { bestD = d; best = e; }
    }
    return best;
  } catch { return null; }
}
