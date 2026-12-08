// Unit E: selection and chopping stay with their existing callers.
export function logApproachSpec(loc, typeId, taskId = null) {
  const cell = { x: Math.floor(loc.x), y: Math.floor(loc.y), z: Math.floor(loc.z) };
  return { key: `log:${cell.x},${cell.y},${cell.z}:${typeId}`, req: {
    ownerId: "log_leg", taskId, target: { kind: "block", cell, expected: typeId, evidence: "observed" },
    arrival: "work_ready", policy: { allowDig: true, allowPlace: true, allowSwim: true, allowDrop: true, maxBlocks: 32, maxBreaks: 64, protect: [typeId] },
  } };
}

// A search waypoint is an intention, not evidence of traversable terrain.
export function logSearchApproachSpec(pos, taskId = null) {
  return { key: `log_search:${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`, req: {
    ownerId: "log_leg", taskId, target: { kind: "position", pos: { ...pos }, evidence: "intent" }, arrival: "occupy", tolerance: 1,
    policy: { allowDig: true, allowPlace: true, allowSwim: true, allowDrop: true, maxBlocks: 32, maxBreaks: 64 },
  } };
}
