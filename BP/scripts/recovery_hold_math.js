// recovery_hold_math.js — RESUME-HELD-01 (v0.5.386): 退避終端で未所有の採取注文を破棄せず保留するための純粋核。
// 副作用なし (@minecraft・時刻・乱数・世界を読まない)。main.js は観測済みの値だけを渡す。
// MAX_RESUMES は設計値で、段階5の校正対象 (実測値ではない)。
export const RECOVERY_HOLD = Object.freeze({ MAX_RESUMES: 2 });

// 現在の注文が採取注文なら {item, need, via}、そうでなければ null。
// longtask があれば現在 leg だけを見る (子ミッションの step は leg の写し)。採取 leg の条件は
// phase が legs (または未設定)・道具の作り直しでない・leg.type が "gather"・sustain でない。
// 単発 mission は現在 step が gather_block。legsOnly で longtask が無いものは建築などの工程なので対象外。
export function gatherOrderLeg(longtask, mission) {
  if (longtask) {
    if (longtask.sustainToolRemake || (longtask.phase && longtask.phase !== "legs")) return null;
    const leg = longtask.legs?.[longtask.legIdx ?? 0];
    if (!leg || leg.sustain || leg.type !== "gather" || !leg.item) return null;
    return { item: leg.item, need: leg.need || 1, via: leg.via || null };
  }
  if (!mission || mission.order?.legsOnly) return null;
  const step = mission.steps?.[mission.currentStep];
  if (!step || step.type !== "gather_block" || !step.target) return null;
  return { item: step.target, need: step.need || 1, via: null };
}

// 退避終端の消費分岐の分類。action: "resume" (復帰の通知) / "protect" (採取セッション所有の保護経路) /
// "hold" (保留へ退避) / "discard" (現行の破棄。why = not_gather | cap | slot)
export function recoveryHoldDecision({ reason = null, owned = false, leg = null, resumes = 0, slotsFree = false } = {}) {
  if (reason === "resume") return { action: "resume", why: null };
  if (owned) return { action: "protect", why: null };
  if (!leg) return { action: "discard", why: "not_gather" };
  if ((resumes || 0) >= RECOVERY_HOLD.MAX_RESUMES) return { action: "discard", why: "cap" };
  if (!slotsFree) return { action: "discard", why: "slot" };
  return { action: "hold", why: null };
}

// 保留から自動再開してよいか。supervisor の 'safe' (HP 既知・50% 以上・危険距離 6 以上) に、
// 乾いた足場への接地と所有者の present を足したもの。読めない値は不成立 (fail-closed)。
export function recoveryResumeReady(input = {}) {
  return recoveryResumeBlockers(input).length === 0;
}

// RESUME-HELD-02 (v0.5.387): 再開の不成立理由キー (成立なら [])。順序は固定。
export function recoveryResumeBlockers({ grounded = false, hpKnown = false, hpPct = null, dangerDist = null, ownerPresent = false } = {}) {
  const out = [];
  if (!grounded) out.push("not_grounded");
  if (!(hpKnown === true && hpPct >= 0.5)) out.push("hp");
  if (!((dangerDist ?? 0) >= 6)) out.push("danger");
  if (!ownerPresent) out.push("owner_absent");
  return out;
}
