const INSPECTIONS = new Set(["inspect_surroundings", "inspect_route", "inspect_inventory", "inspect_workstation"]);

export function buildLocalActionProposal({ id, ownerId, botId, dimensionId, now, actionKinds }) {
  if (!id || !ownerId || !botId || !dimensionId || !Number.isFinite(now) || !Array.isArray(actionKinds)) return null;
  const kinds = [...new Set(actionKinds.filter((kind) => INSPECTIONS.has(kind)))].slice(0, 2);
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
      proposal.actions.some((action) => !action || !INSPECTIONS.has(action.kind))) return null;
  return buildLocalActionProposal({
    id, ownerId, botId, dimensionId, now: proposal.createdAt, actionKinds: proposal.actions.map((action) => action.kind),
  });
}
