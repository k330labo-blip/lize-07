const directions = [[0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1]];
const turns = [0, 1, -1, 2, -2, 3, -3, 4];
export const expeditionCell = (p) => [p.x, p.y, p.z].map(Math.floor).join(",");
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export function expeditionRelay(run, here, standAt) {
  const tried = run.triedRelays ??= new Set();
  const remaining = run.range - flat(here, run.origin);
  for (const length of [18, 12, 6]) {
    for (const turn of turns) {
      const [x, z] = directions[(run.heading + turn + 8) % 8];
      const scale = Math.min(length, Math.max(6, remaining)) / Math.hypot(x, z);
      const point = standAt({ x: here.x + x * scale, y: here.y, z: here.z + z * scale }, run.terrain);
      if (!point || flat(here, point) < 4 || flat(run.origin, point) > run.range) continue;
      const key = expeditionCell(point);
      if (tried.has(key) || run.reached.some((prior) => flat(prior, point) < 5)) continue;
      tried.add(key);
      return point;
    }
  }
  return null;
}

export function radialCandidates(here, objective, radii) {
  const angle = Math.atan2(objective.z - here.z, objective.x - here.x);
  return radii.flatMap((radius) => turns.map((turn) => {
    const theta = angle + turn * Math.PI / 4;
    return { x: here.x + Math.cos(theta) * radius, y: here.y, z: here.z + Math.sin(theta) * radius };
  }));
}

export function gatewaySide(point) {
  const radius = Math.hypot(point.x, point.z);
  return radius <= 240 ? "central" : radius >= 700 ? "outer" : null;
}

export function gatewayCrossed(from, to, side) {
  return !!from && gatewaySide(to) === side && flat(from, to) >= 256;
}

export function recoveryLeg(here, checkpoints, blocked, canRoute) {
  const candidates = [...checkpoints].reverse().filter((point) =>
    !blocked.has(expeditionCell(point)) && Math.hypot(point.x - here.x, point.y - here.y, point.z - here.z) > 1);
  for (const point of candidates.slice(0, 8)) {
    if (canRoute(point)) return point;
  }
  return null;
}
