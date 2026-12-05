// work_stall_math.js — 掘削作業 (r.work) の無音固着への番犬の純粋核 (WORK-STALL-WATCHDOG-01, v0.5.365)。
//
// 問題 (s363-a a00 の実測): 草ブロック1個・left=1 の作業が 200 秒超にわたり完了も失敗もせず、
// 失敗記録すら出なかった。作業が存在する限り上流 (洞窟セッション等) の再評価が止まる経路があり、
// 「下流の固着が失敗として上流に返らない」ことが本質だった。固着の機構自体は証跡では未確認のため、
// ここでは機構を推測せず「同一作業が上限まで進捗ゼロ」の検出だけを担う (解放と記録は呼び出し側)。
//
// 進捗の定義: 対象 (セル+typeId) が同じ作業について、
//   - 残量 (left) が減った
//   - 作業者の位置が前回進捗時点から 1 ブロック以上動いた
// のどちらか。対象が変わった場合と、残量が増えた場合 (同じセルへの新規作業) は新しい作業として数え直す。
// 純粋 JS: now は引数で受ける。例外を投げない。不正な観測は「進捗あり (番犬を発火させない)」側へ倒す。

export const WORK_STALL_LIMIT_MS = 90000; // 校正値: 既存の上限類 (作業 hold 枯渇 30s / workBan 60s / 洞窟の鉱石停滞 60s) と桁を揃え、正当な保持 (接近・遮蔽解決) を誤って畳まない側に置く

export function noteWorkProgress(state, obs, now) {
  if (!obs || typeof obs.key !== "string" || !obs.key || !Number.isFinite(now)) return { state: state || null, stalled: false };
  const left = Number.isFinite(obs.left) ? obs.left : null;
  const x = +obs.x || 0, y = +obs.y || 0, z = +obs.z || 0;
  if (!state || state.key !== obs.key || (left != null && state.left != null && left > state.left)) {
    return { state: { key: obs.key, left, x, y, z, progressAt: now }, stalled: false };
  }
  let progressed = false;
  if (left != null && state.left != null && left < state.left) progressed = true;
  if (Math.hypot(x - state.x, y - state.y, z - state.z) >= 1) progressed = true;
  if (progressed) return { state: { key: obs.key, left, x, y, z, progressAt: now }, stalled: false };
  return { state, stalled: now - state.progressAt > WORK_STALL_LIMIT_MS };
}
