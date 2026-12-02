import { routeStep, structureArrival, structureBlock } from "./structure_route.js";

export const INTERIOR_LABELS = Object.freeze({
  blaze_spawner: "ブレイズスポナー候補",
  portal_room: "エンドポータル部屋",
  inside: "構造物の内部",
});

const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const stand = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
const invisible = new Set(["minecraft:air", "minecraft:cave_air", "minecraft:torch", "minecraft:wall_torch"]);

export function interiorLandmark(dim, here, kind, structureId, found) {
  const at = stand(here);
  if (kind === "inside") {
    const roof = structureBlock(dim, { ...at, y: at.y + 2 });
    return gap(here, found) >= 4 && roof && !invisible.has(roof) &&
      structureArrival(dim, structureId, here, found) ? at : null;
  }
  const eye = { ...here, y: here.y + 1.55 };
  const matching = kind === "portal_room"
    ? /^(?:minecraft:)(?:end_portal_frame|end_portal)$/
    : /^(?:minecraft:)(?:mob_spawner|spawner)$/;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
    const candidate = { x: at.x + dx, y: at.y + dy, z: at.z + dz };
    if (!matching.test(structureBlock(dim, candidate) || "")) continue;
    try {
      if (!dim.getGeneratedStructures(candidate).some((id) => id === structureId || id === `minecraft:${structureId}`)) continue;
    } catch { continue; }
    const center = { x: candidate.x + 0.5, y: candidate.y + 0.5, z: candidate.z + 0.5 };
    const steps = Math.ceil(gap(eye, center) * 5);
    let visible = true;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const p = { x: eye.x + (center.x - eye.x) * t, y: eye.y + (center.y - eye.y) * t,
        z: eye.z + (center.z - eye.z) * t };
      const block = structureBlock(dim, p);
      if (!invisible.has(block) && !matching.test(block || "")) { visible = false; break; }
    }
    if (visible) return candidate;
  }
  return null;
}

export function junctionTorchSpot(dim, here, next, last, isSolid) {
  const at = stand(here);
  const nextCell = stand(next);
  const lastCell = last && stand(last);
  const exits = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) =>
    ({ x: at.x + dx, y: at.y, z: at.z + dz })).filter((p) =>
    routeStep(dim, at, p, {}, isSolid) && routeStep(dim, p, at, {}, isSolid) &&
    structureBlock(dim, p) === "minecraft:air");
  if (exits.length < 3) return null;
  return exits.find((p) => (p.x !== nextCell.x || p.z !== nextCell.z) &&
    (!lastCell || p.x !== lastCell.x || p.z !== lastCell.z)) || null;
}
