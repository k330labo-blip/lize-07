// lize_nav/goals.js — Full LIZE Goal hierarchy

export function GoalBlock(x, y, z) {
  const gx = Math.floor(x), gy = Math.floor(y), gz = Math.floor(z);
  return {
    kind: "GoalBlock",
    key: `gb:${gx},${gy},${gz}`,
    x: gx, y: gy, z: gz,
    isInGoal: (cx, cy, cz) => cx === gx && cy === gy && cz === gz,
    heuristic: (cx, cy, cz) => Math.abs(gx - cx) + Math.abs(gz - cz) + Math.abs(gy - cy) * 1.35,
  };
}

export function GoalNear(x, y, z, range = 2) {
  const gx = Math.floor(x), gy = Math.floor(y), gz = Math.floor(z);
  const r2 = range * range;
  return {
    kind: "GoalNear",
    key: `gn:${gx},${gy},${gz}:${range}`,
    x: gx, y: gy, z: gz, range,
    isInGoal: (cx, cy, cz) => ((cx - gx) ** 2 + (cy - gy) ** 2 + (cz - gz) ** 2) <= r2,
    heuristic: (cx, cy, cz) => Math.max(0, Math.hypot(gx - cx, gz - cz) - range) + Math.abs(gy - cy) * 1.2,
  };
}

export function GoalXZ(x, z, range = 2) {
  const gx = Math.floor(x), gz = Math.floor(z);
  const r2 = range * range;
  return {
    kind: "GoalXZ",
    key: `gxz:${gx},${gz}:${range}`,
    x: gx, z: gz, range,
    isInGoal: (cx, _cy, cz) => ((cx - gx) ** 2 + (cz - gz) ** 2) <= r2,
    heuristic: (cx, _cy, cz) => Math.max(0, Math.hypot(gx - cx, gz - cz) - range),
  };
}

export function GoalYLevel(targetY) {
  const gy = Math.floor(targetY);
  return {
    kind: "GoalYLevel",
    key: `gy:${gy}`,
    y: gy,
    isInGoal: (_cx, cy) => Math.abs(cy - gy) <= 1,
    heuristic: (_cx, cy) => Math.abs(gy - cy) * 1.6,
  };
}

export function GoalGetToBlock(x, y, z) {
  const gx = Math.floor(x), gy = Math.floor(y), gz = Math.floor(z);
  return {
    kind: "GoalGetToBlock",
    key: `ggb:${gx},${gy},${gz}`,
    x: gx, y: gy, z: gz,
    isInGoal: (cx, cy, cz) => {
      const dx = Math.abs(cx - gx), dz = Math.abs(cz - gz);
      const dy = cy - gy;
      return (dx + dz <= 1 && dy >= -1 && dy <= 1) || (dx === 0 && dz === 0 && Math.abs(dy) <= 2);
    },
    heuristic: (cx, cy, cz) => Math.max(0, Math.abs(gx - cx) + Math.abs(gz - cz) - 1) + Math.abs(gy - cy) * 1.25,
  };
}

export function GoalTwoBlocks(x, y, z) {
  const gx = Math.floor(x), gy = Math.floor(y), gz = Math.floor(z);
  return {
    kind: "GoalTwoBlocks",
    key: `gtb:${gx},${gy},${gz}`,
    x: gx, y: gy, z: gz,
    isInGoal: (cx, cy, cz) => cx === gx && cz === gz && (cy === gy || cy === gy - 1),
    heuristic: (cx, cy, cz) => Math.abs(gx - cx) + Math.abs(gz - cz) + Math.min(Math.abs(gy - cy), Math.abs(gy - 1 - cy)) * 1.3,
  };
}

export function GoalRunAway(fromPos, minDist = 8) {
  const fx = Math.floor(fromPos.x), fy = Math.floor(fromPos.y), fz = Math.floor(fromPos.z);
  return {
    kind: "GoalRunAway",
    key: `gra:${fx},${fy},${fz}:${minDist}`,
    x: fx, y: fy, z: fz, minDist,
    isInGoal: (cx, _cy, cz) => Math.hypot(cx - fx, cz - fz) >= minDist,
    heuristic: (cx, _cy, cz) => Math.max(0, minDist - Math.hypot(cx - fx, cz - fz)),
  };
}

export function GoalComposite(...goals) {
  const list = goals.filter(Boolean);
  return {
    kind: "GoalComposite",
    key: `gcomp:${list.map((g) => g.key).join("|")}`,
    goals: list,
    isInGoal: (cx, cy, cz) => list.some((g) => g.isInGoal(cx, cy, cz)),
    heuristic: (cx, cy, cz) => {
      let best = Infinity;
      for (const g of list) {
        const h = g.heuristic(cx, cy, cz);
        if (h < best) best = h;
      }
      return best === Infinity ? 0 : best;
    },
  };
}

export function GoalInverted(goal) {
  return {
    kind: "GoalInverted",
    key: `ginv:${goal?.key || "none"}`,
    inner: goal,
    isInGoal: (cx, cy, cz) => (goal ? !goal.isInGoal(cx, cy, cz) : true),
    heuristic: (cx, cy, cz) => (goal ? Math.max(0, 12 - goal.heuristic(cx, cy, cz)) : 0),
  };
}
