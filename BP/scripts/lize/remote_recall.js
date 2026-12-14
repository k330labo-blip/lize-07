// lize/remote_recall.js — Safe teleport recall strictly for LIZE Remote (>20m quick-use & swarm "gather here")
// Autonomous LIZE traversal remains 100% physical (zero teleport).

import { B_AIR, B_SOLID, classifyBlock } from "../lize_nav/blocks.js";

const RECALL_OFFSETS = [
  [0, 0], [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [1, -1], [-1, 1], [-1, -1],
  [2, 0], [-2, 0], [0, 2], [0, -2],
];
const RECALL_DYS = [0, 1, -1, 2, -2];

function isSafeLanding(readId, x, y, z) {
  const floor = classifyBlock(readId(x, y - 1, z));
  const feet = classifyBlock(readId(x, y, z));
  const head = classifyBlock(readId(x, y + 1, z));
  return floor === B_SOLID && feet === B_AIR && head === B_AIR;
}

export function findSafeRecallPos(readId, centerLoc, angleRad = 0) {
  if (!readId || !centerLoc) return null;
  const prefX = Math.floor(centerLoc.x + Math.cos(angleRad) * 2);
  const prefY = Math.floor(centerLoc.y);
  const prefZ = Math.floor(centerLoc.z + Math.sin(angleRad) * 2);

  for (const dy of RECALL_DYS) {
    if (isSafeLanding(readId, prefX, prefY + dy, prefZ)) {
      return { x: prefX + 0.5, y: prefY + dy, z: prefZ + 0.5 };
    }
  }

  const cx = Math.floor(centerLoc.x), cy = Math.floor(centerLoc.y), cz = Math.floor(centerLoc.z);
  for (const dy of RECALL_DYS) {
    for (const [dx, dz] of RECALL_OFFSETS) {
      if (isSafeLanding(readId, cx + dx, cy + dy, cz + dz)) {
        return { x: cx + dx + 0.5, y: cy + dy, z: cz + dz + 0.5 };
      }
    }
  }
  return null;
}

function makeDimReadId(dim) {
  return (x, y, z) => {
    try { return dim.getBlock({ x, y, z })?.typeId || null; }
    catch { return null; }
  };
}

export function recallOwnerBotsToPlayer(player, manager) {
  if (!player?.location || !player?.dimension || !manager?.bots) {
    return { moved: 0, total: 0 };
  }
  const owned = [...manager.bots.values()].filter((st) => st && st.ownerId === player.id);
  const total = owned.length;
  if (!total) return { moved: 0, total: 0 };

  const dim = player.dimension;
  const readId = makeDimReadId(dim);
  let moved = 0;

  owned.forEach((st, idx) => {
    try {
      const sim = st.sim;
      if (!sim || typeof sim.teleport !== "function") return;
      const dest = findSafeRecallPos(readId, player.location, idx * 1.8);
      if (!dest) return;
      sim.teleport(dest, { dimension: dim });
      manager.onBotRecalled?.(st.id);
      moved++;
    } catch {}
  });

  return { moved, total };
}
