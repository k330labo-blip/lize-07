// Bounded searches over loaded blocks. All edits are returned as actions for the runtime to recheck.
const AIR = new Set(["minecraft:air", "minecraft:cave_air"]);
const walkThrough = (id) => AIR.has(id) || id === "minecraft:torch" || id === "minecraft:wall_torch";
const PORTALS = new Set(["minecraft:portal", "minecraft:nether_portal", "minecraft:end_portal"]);
const DIG = /^minecraft:(?:stone|deepslate|dirt|grass_block|netherrack|andesite|diorite|granite|tuff)$/;
const UNSAFE_FLOOR = /air$|water|lava|fire|magma|cactus|powder_snow|campfire|portal|leaves|gravel|sand$|ladder|vine|torch|rail|carpet|snow_layer/;
const CARDINAL = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const key = (p) => `${p.x},${p.y},${p.z}`;
const cell = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
const stand = (p) => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const gap = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z);
const above = (p, dy) => ({ ...p, y: p.y + dy });

export function structureBlock(dim, p) {
  try { return dim.getBlock(cell(p))?.typeId; } catch { return undefined; }
}

export function structureArrival(dim, id, here, found, submerged = false) {
  if (!found || Math.hypot(here.x - found.x, here.z - found.z) > 16) return false;
  const p = cell(here);
  const inside = (q) => {
    try {
      const ids = dim.getGeneratedStructures(q);
      return ids.includes(id) || ids.includes(`minecraft:${id}`);
    } catch { return false; }
  };
  if (submerged) {
    if (Math.abs(p.y - found.y) > 3 || !inside(p)) return false;
    const material = id === "shipwreck" ? /planks|_log$|_stairs$|_slab$/ :
      id === "monument" ? /prismarine|sea_lantern/ : /sandstone|stone_brick|terracotta|magma/;
    return [[0, 0], ...CARDINAL].some(([dx, dz]) => [-1, 0, 1].some((dy) =>
      material.test(structureBlock(dim, { x: p.x + dx, y: p.y + dy, z: p.z + dz }) || "")));
  }
  const feet = structureBlock(dim, p), head = structureBlock(dim, above(p, 1));
  const floor = structureBlock(dim, above(p, -1));
  if (!walkThrough(feet) || !AIR.has(head) || !floor || UNSAFE_FLOOR.test(floor)) return false;
  if (id === "village") {
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
      const q = { x: p.x + dx, y: p.y, z: p.z + dz };
      if (/_door$|_bed$|bell$/.test(structureBlock(dim, q) || "") && inside(q)) return true;
    }
    return false;
  }
  return inside(p) || inside(above(p, -1)) && Math.abs(p.y - found.y) < 3 &&
    !["stronghold", "ancient_city", "mineshaft", "trial_chambers"].includes(id);
}

export function routeStep(dim, from, to, permit, isSolid) {
  const read = (p) => structureBlock(dim, p);
  const feet = read(to), head = read(above(to, 1)), floor = read(above(to, -1));
  const dy = to.y - from.y;
  if (gap(from, to) > 2 || !feet || !head || !floor) return null;
  if (dy > 0 && !AIR.has(read(above(from, 2)))) return null;
  const swept = dy < 0 ? read(above(to, 2)) : "minecraft:air";
  const supported = !UNSAFE_FLOOR.test(floor) && isSolid(floor);
  if (supported && AIR.has(swept) && (AIR.has(head) || permit.portal && PORTALS.has(head)) && (walkThrough(feet) || permit.portal && PORTALS.has(feet))) {
    return { target: stand(to), cost: 1 };
  }
  if (supported && permit.dig && dy <= 0) {
    if (permit.caveOnly) {
      const dx = to.x - from.x, dz = to.z - from.z;
      const opens = [1, 2, 3].some((n) => {
        const p = { x: to.x + dx * n, y: to.y, z: to.z + dz * n };
        const base = read(above(p, -1));
        return AIR.has(read(p)) && AIR.has(read(above(p, 1))) && !!base &&
          !UNSAFE_FLOOR.test(base) && isSolid(base);
      });
      if (!opens) return null;
    }
    const ceiling = read(above(to, dy < 0 ? 3 : 2));
    const neighbors = CARDINAL.flatMap(([dx, dz]) => [0, 1].map((y) => read({ x: to.x + dx, y: to.y + y, z: to.z + dz })));
    const cuts = [[swept, above(to, 2)], [head, above(to, 1)], [feet, to]].filter(([id]) => !AIR.has(id));
    if (cuts.length && cuts.every(([id]) => DIG.test(id)) &&
        ceiling && (AIR.has(ceiling) || !UNSAFE_FLOOR.test(ceiling)) &&
        neighbors.every((id) => id && !/water|lava/.test(id))) {
      return { target: stand(to), dig: cuts.map(([, p]) => p), cost: 8 };
    }
  }
  if (dy === 0 && permit.bridge && AIR.has(feet) && AIR.has(head) && AIR.has(floor)) {
    const beneath = read(above(to, -2));
    if (!beneath || /lava|water|fire/.test(beneath)) return null;
    if (permit.bankedBridge) {
      const dx = to.x - from.x, dz = to.z - from.z;
      if (Math.abs(dx) + Math.abs(dz) !== 1) return null;
      for (let n = 1; n <= permit.bridge; n++) {
        const q = { x: to.x + dx * n, y: to.y, z: to.z + dz * n };
        const deck = read(above(q, -1));
        const clearance = read(above(q, -2));
        if (!walkThrough(read(q)) || !AIR.has(read(above(q, 1))) || !deck || !clearance ||
            /lava|water|fire/.test(clearance)) return null;
        if (isSolid(deck) && !UNSAFE_FLOOR.test(deck)) {
          return { target: stand(to), place: above(to, -1), cost: 9 + n };
        }
        if (!AIR.has(deck)) return null;
      }
      return null;
    }
    return { target: stand(to), place: above(to, -1), cost: 9 };
  }
  return null;
}

export function planStructureRoute(dim, here, goal, { banned = new Set(), isSolid, dig = 0, bridge = 0, portal = false, caveOnly = false, bankedBridge = false, accepts, limit = 420, radius = 38, within } = {}) {
  const start = cell(here), end = cell(goal);
  const blocks = new Map();
  const cached = {
    getBlock(p) {
      const k = key(p);
      if (!blocks.has(k)) blocks.set(k, structureBlock(dim, p));
      return { typeId: blocks.get(k) };
    },
  };
  const open = [{ p: start, cost: 0, dig, bridge, parent: null }];
  const scores = new Map();
  for (let count = 0; open.length && count < limit; count++) {
    open.sort((a, b) => b.cost + gap(b.p, end) - a.cost - gap(a.p, end));
    const node = open.pop();
    if (node.parent && (accepts ? accepts(node.p) : key(node.p) === key(end))) {
      const path = [];
      for (let n = node; n.parent; n = n.parent) path.push(n.edge);
      return path.reverse();
    }
    for (const [dx, dz] of CARDINAL) for (const dy of [0, 1, -1]) {
      const p = { x: node.p.x + dx, y: node.p.y + dy, z: node.p.z + dz };
      if (gap(start, p) > radius || banned.has(key(p)) || (within && !within(p))) continue;
      const edge = routeStep(cached, node.p, p, { dig: node.dig, bridge: node.bridge, portal, caveOnly, bankedBridge }, isSolid);
      if (!edge) continue;
      if (!portal && !edge.dig && !edge.place && !node.edge?.dig && !node.edge?.place &&
          !routeStep(cached, p, node.p, {}, isSolid)) continue;
      const remainingDig = node.dig - (edge.dig?.length || 0);
      const remainingBridge = node.bridge - (edge.place ? 1 : 0);
      if (remainingDig < 0 || remainingBridge < 0) continue;
      const cost = node.cost + edge.cost;
      const state = `${key(p)}:${remainingDig}:${remainingBridge}`;
      if ((scores.get(state) ?? Infinity) <= cost) continue;
      scores.set(state, cost);
      open.push({ p, cost, dig: remainingDig, bridge: remainingBridge, parent: node, edge });
    }
  }
  return null;
}

export function portalLeg(from, target) {
  const overworld = "minecraft:overworld", nether = "minecraft:nether", end = "minecraft:the_end";
  if (from === target) return null;
  if (from === overworld && target === end) return { ids: ["minecraft:end_portal"], to: end };
  if (from === overworld && target === nether) return { ids: ["minecraft:portal", "minecraft:nether_portal"], to: nether };
  if (from === nether) return { ids: ["minecraft:portal", "minecraft:nether_portal"], to: overworld };
  if (from === end) return { ids: ["minecraft:end_portal"], to: overworld };
  return null;
}

const PORTAL_COLUMNS = [];
for (let radius = 0; radius <= 20; radius++) {
  for (let x = -radius; x <= radius; x++) for (let z = -radius; z <= radius; z++) {
    if (Math.max(Math.abs(x), Math.abs(z)) === radius) PORTAL_COLUMNS.push([x, z]);
  }
}

export function scanTravelPortal(dim, here, ids, cursor, excluded) {
  const depth = 25;
  const total = PORTAL_COLUMNS.length * depth;
  const origin = cell(here);
  let index = cursor;
  for (let n = 0; n < 512 && index < total; n++) {
    const [dx, dz] = PORTAL_COLUMNS[Math.floor(index / depth)];
    const layer = index++ % depth;
    const dy = layer === 0 ? 0 : Math.ceil(layer / 2) * (layer % 2 ? 1 : -1);
    const p = { x: origin.x + dx, y: origin.y + dy, z: origin.z + dz };
    if (!excluded.has(key(p)) && ids.includes(structureBlock(dim, p))) return { cursor: index, portal: p };
  }
  return { cursor: index, done: index >= total };
}
