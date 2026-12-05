const INSPECTIONS = new Set(["inspect_surroundings", "inspect_route", "inspect_inventory", "inspect_workstation"]);
// 対象を変える行動 (記号決定 2026-12-05): 掘る (clear_path)・置く (place_torch)・物を動かす (tend_furnace)。
// 確認・安全・調停の契約は確認系と同じ。実行は main.js 側の既存経路 (breakForPath / placeTorch / moveItems) に限る。
const CHANGING = new Set(["place_torch", "tend_furnace", "clear_path"]);
const PROPOSABLE = new Set([...INSPECTIONS, ...CHANGING]);

export function buildLocalActionProposal({ id, ownerId, botId, dimensionId, now, actionKinds }) {
  if (!id || !ownerId || !botId || !dimensionId || !Number.isFinite(now) || !Array.isArray(actionKinds)) return null;
  const kinds = [...new Set(actionKinds.filter((kind) => PROPOSABLE.has(kind)))].slice(0, 2);
  if (!kinds.length) return null;
  return {
    version: 1, id, ownerId, botId, dimensionId, createdAt: now, expiresAt: now + 60_000,
    status: "proposed", requiresOwnerConfirmation: true, requiresFreshSafetyCheck: true,
    movement: "simmove_surface", actions: kinds.map((kind) => ({ kind })),
  };
}

export function reviewLocalActionProposal(proposal, { id, ownerId, botId, dimensionId, now }) {
  if (!proposal || proposal.version !== 1 || proposal.status !== "proposed" ||
      proposal.requiresOwnerConfirmation !== true || proposal.requiresFreshSafetyCheck !== true ||
      proposal.movement !== "simmove_surface" ||
      !Number.isFinite(now) || !Number.isFinite(proposal.createdAt) ||
      proposal.expiresAt !== proposal.createdAt + 60_000 ||
      now < proposal.createdAt || now >= proposal.expiresAt ||
      proposal.id !== id || proposal.ownerId !== ownerId || proposal.botId !== botId ||
      proposal.dimensionId !== dimensionId || !Array.isArray(proposal.actions) ||
      !proposal.actions.length || proposal.actions.length > 2 ||
      proposal.actions.some((action) => !action || !PROPOSABLE.has(action.kind))) return null;
  return buildLocalActionProposal({
    id, ownerId, botId, dimensionId, now: proposal.createdAt, actionKinds: proposal.actions.map((action) => action.kind),
  });
}
