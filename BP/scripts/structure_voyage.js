import { recipeFor } from "./recipes.js";
import { structureArrival } from "./structure_route.js";

export const EXPLORATION_BOAT = "minecraft:oak_boat";
const TABLE = "minecraft:crafting_table";
const PLANKS = "minecraft:oak_planks";
const LOG = "minecraft:oak_log";
const MAX_VOYAGE = 24;

const gap = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const blockId = (dim, x, y, z) => {
  try { return dim.getBlock({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) })?.typeId; }
  catch { return undefined; }
};

function clearWater(dim, x, y, z) {
  return blockId(dim, x, y - 1, z) === "minecraft:water" &&
    blockId(dim, x, y, z) === "minecraft:air" && blockId(dim, x, y + 1, z) === "minecraft:air";
}

function hullFits(dim, x, y, z) {
  for (const dx of [-0.69, 0.69]) for (const dz of [-0.69, 0.69]) {
    if (!clearWater(dim, x + dx, y, z + dz)) return false;
  }
  return clearWater(dim, x, y, z);
}

function clearLane(dim, from, to) {
  const steps = Math.max(1, Math.ceil(gap(from, to) * 2));
  for (let n = 0; n <= steps; n++) {
    const t = n / steps;
    if (!hullFits(dim, from.x + (to.x - from.x) * t, from.y, from.z + (to.z - from.z) * t)) return false;
  }
  return true;
}

function waterPath(dim, launch, destination) {
  if (clearLane(dim, launch, destination)) return [destination];
  const queue = [{ point: launch, parent: null, length: 0 }];
  const seen = new Set();
  for (let i = 0; i < queue.length && i < 620; i++) {
    const node = queue[i];
    if (gap(node.point, destination) <= 2.5 && clearLane(dim, node.point, destination)) {
      const path = [destination];
      for (let n = node; n.parent; n = n.parent) path.push(n.point);
      return path.reverse();
    }
    for (const [dx, dz] of [[0, 2], [2, 0], [0, -2], [-2, 0]]) {
      const point = { x: node.point.x + dx, y: launch.y, z: node.point.z + dz };
      const key = `${point.x},${point.z}`;
      if (seen.has(key) || node.length >= 44 || gap(launch, point) > MAX_VOYAGE + 6) continue;
      seen.add(key);
      if (clearLane(dim, node.point, point)) queue.push({ point, parent: node, length: node.length + 2 });
    }
  }
  return null;
}

export function findStructureVoyage(dim, shore, found) {
  if (gap(shore, found) < 4 || gap(shore, found) > MAX_VOYAGE) return null;
  for (const dy of [0, -1, 1, -2, 2]) {
    const y = Math.floor(shore.y) + dy;
    const destination = { x: Math.floor(found.x) + 0.5, y, z: Math.floor(found.z) + 0.5 };
    if (found.y > y || !hullFits(dim, destination.x, y, destination.z)) continue;
    for (let offset = 1; offset <= 3; offset++) {
      const length = gap(shore, destination);
      const launch = { x: shore.x + (destination.x - shore.x) * offset / length, y,
        z: shore.z + (destination.z - shore.z) * offset / length };
      if (!hullFits(dim, launch.x, launch.y, launch.z)) continue;
      const path = waterPath(dim, launch, destination);
      if (path) return { launch, destination, path };
    }
  }
  return null;
}

function craftStep(item, count = 1) {
  const recipe = recipeFor(item);
  return { type: "craft", item, station: recipe.station, need: recipe.out * count,
    needs: Object.fromEntries(Object.entries(recipe.inputs).map(([id, n]) => [id, n * count])) };
}

export function planExplorationBoat(inv, tableNearby, forbidden = []) {
  if (forbidden.includes(EXPLORATION_BOAT)) return { reason: "ボートは使わない約束です" };
  if (inv[EXPLORATION_BOAT] > 0) return { steps: [] };
  const boat = craftStep(EXPLORATION_BOAT);
  const table = tableNearby || inv[TABLE] > 0 ? null : craftStep(TABLE);
  const required = boat.needs[PLANKS] + (table?.needs[PLANKS] || 0);
  const logs = Math.max(0, Math.ceil((required - (inv[PLANKS] || 0)) / recipeFor(PLANKS).out));
  const steps = [...(logs ? [craftStep(PLANKS, logs)] : []), ...(table ? [table] : []), boat];
  if (steps.some((step) => forbidden.includes(step.item) || Object.keys(step.needs).some((id) => forbidden.includes(id)))) {
    return { reason: "使わない約束の材料・設備が必要です" };
  }
  if (logs > (inv[LOG] || 0)) return { reason: `ボート用のオークの板材が足りません（作業台込みで板材が${required}枚必要です）` };
  return { steps };
}

function soleRider(ride, sim) {
  const riders = ride.getRiders();
  return riders.length === 1 && riders[0].id === sim.id;
}

// The item becomes a vanilla boat. Only this expedition's newly placed boat is ever controlled.
export function launchExplorationBoat({ dim, sim, route, consume, refund, noteError }) {
  if (!sim || gap(sim.location, route.launch) > 3.2 ||
      Math.abs(sim.location.y - route.launch.y) > 2 ||
      !((route.path || [route.destination]).every((point, i, path) =>
        clearLane(dim, i ? path[i - 1] : route.launch, point)))) return null;
  if (!consume()) return null;
  let boat, ride;
  try {
    boat = dim.spawnEntity("minecraft:boat", route.launch);
    ride = boat.getComponent("minecraft:rideable");
    if (ride?.getRiders().length === 0 && ride.addRider(sim) && soleRider(ride, sim)) {
      sim.stopMoving();
      return { boat, ride, sim, route,
        outbound: [...(route.path || [route.destination])], visited: [route.launch], inbound: [],
        returning: false, best: Infinity, bestAt: 0 };
    }
  } catch (err) {
    noteError(err);
  }
  // If placement happened, refund only once removal is confirmed. A boat with another rider remains usable.
  if (boat) {
    try {
      ride?.ejectRider(sim);
      if (!ride || ride.getRiders().length > 0) return null;
      boat.remove();
    } catch (err) {
      noteError(err);
      return null;
    }
  }
  refund();
  return null;
}

export function stopExplorationBoat(voyage) {
  if (voyage.restoreBreathing) {
    try { voyage.sim.addEffect("water_breathing", voyage.restoreBreathing.duration, {
      amplifier: voyage.restoreBreathing.amplifier, showParticles: false,
    }); } catch {}
    voyage.restoreBreathing = null;
  }
  try { voyage.ride.ejectRider(voyage.sim); } catch {}
  if (voyage.dive) {
    try { voyage.sim.stopMoving(); } catch {}
    try { voyage.sim.jump(); } catch {}
  }
}

export function returnExplorationVoyage(voyage) {
  voyage.returning = true;
  voyage.inbound = [...voyage.visited].reverse();
  voyage.best = Infinity;
}

function diveColumn(dim, boat, found, id, excluded) {
  if (!found || boat.y - found.y < 2 || boat.y - found.y > 10) return null;
  for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, -2], [2, -2], [-2, 2]]) {
    const point = { x: Math.floor(boat.x) + dx + 0.5, y: found.y, z: Math.floor(boat.z) + dz + 0.5 };
    if (excluded.has(`${point.x},${point.z}`)) continue;
    for (let y = found.y; y < Math.floor(boat.y); y++) {
      const id = blockId(dim, point.x, y, point.z);
      if (id !== "minecraft:water") { point.y = Infinity; break; }
    }
    if (Number.isFinite(point.y) && structureArrival(dim, id, point, found, true)) return point;
  }
  return null;
}

function nextDiveStation(voyage, dim, objective) {
  const surface = voyage.route.destination;
  const excluded = voyage.diveStations ??= new Set();
  for (const [dx, dz] of [[4, 0], [0, 4], [-4, 0], [0, -4], [4, 4], [-4, -4], [4, -4], [-4, 4]]) {
    const point = { x: surface.x + dx, y: surface.y, z: surface.z + dz };
    const key = `${point.x},${point.z}`;
    if (excluded.has(key) || !diveColumn(dim, point, objective.found, objective.id, voyage.diveColumns)) continue;
    excluded.add(key);
    if (clearLane(dim, { ...voyage.boat.location, y: surface.y }, point)) return point;
  }
  return null;
}

function breath(sim) {
  try { return sim.getComponent("minecraft:breathable")?.airSupply; } catch { return undefined; }
}

export function shipOpening(dim, entry, found) {
  const wall = /(?:_planks|_log|_stairs|_slab)$/;
  const water = "minecraft:water";
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const opening = { x: entry.x + dx, y: entry.y, z: entry.z + dz };
    const inside = { x: opening.x + dx, y: opening.y, z: opening.z + dz };
    const wet = [opening, inside].every((p) =>
      blockId(dim, p.x, p.y, p.z) === water && blockId(dim, p.x, p.y + 1, p.z) === water);
    if (!wet || !structureArrival(dim, "shipwreck", inside, found, true)) continue;
    const jamb = [-1, 1].some((side) => wall.test(blockId(dim, opening.x + dz * side, opening.y, opening.z + dx * side) || ""));
    const roof = wall.test(blockId(dim, inside.x, inside.y + 2, inside.z) || "");
    if (jamb && roof) return { opening, inside };
  }
  return null;
}

function beginDive(voyage, point, objective, now, opening) {
  const { boat, ride, sim } = voyage;
  const effect = sim.getEffect?.("water_breathing");
  if (effect && typeof sim.removeEffect === "function") {
    voyage.restoreBreathing ??= { duration: effect.duration, amplifier: effect.amplifier };
    sim.removeEffect("water_breathing");
  }
  const velocity = boat.getVelocity();
  boat.applyImpulse({ x: -velocity.x, y: 0, z: -velocity.z });
  ride.ejectRider(sim);
  voyage.dive = { point, at: now, id: objective.id, found: objective.found, up: false, opening, entranceOnly: objective.entranceOnly, stage: "column" };
}

function tickDive(voyage, dim, now) {
  const { sim, ride, boat, dive } = voyage;
  const pos = sim.location;
  if (sim.dimension.id !== dim.id) return "interrupted";
  const air = breath(sim);
  const top = voyage.route.destination.y;
  const reserve = Math.max(100, Math.ceil((top - pos.y) * 10 + gap(pos, dive.point) * 12 + 35));
  if (!dive.up && (!Number.isFinite(air) || air <= reserve || now - dive.at >= 100 ||
      blockId(dim, dive.point.x, dive.point.y, dive.point.z) !== "minecraft:water")) {
    if (!Number.isFinite(air) || air <= reserve) voyage.noMoreDives = true;
    dive.up = true;
  }
  if (!dive.up && dive.stage === "column") {
    if (gap(pos, dive.point) > 0.8) {
      sim.moveToLocation({ ...dive.point, y: top }, 1);
      sim.jump();
      return "diving";
    }
    if (Math.abs(pos.y - dive.point.y) > 0.8) {
      sim.moveToLocation(dive.point, 1);
      return "diving";
    }
    if (structureArrival(dim, dive.id, pos, dive.found, true)) {
      voyage.submerged = true;
      if (dive.opening) dive.stage = "opening";
      else {
        const opening = dive.id === "shipwreck" && shipOpening(dim, dive.point, dive.found);
        if (opening) voyage.scout = { point: dive.point, ...opening };
        dive.up = true;
      }
    } else dive.up = true;
  }
  if (!dive.up && dive.opening) {
    const p = dive.stage === "opening" ? dive.opening.opening : dive.opening.inside;
    if ([dive.opening.opening, dive.opening.inside].some((cell) =>
      [0, 1].some((dy) => blockId(dim, cell.x, cell.y + dy, cell.z) !== "minecraft:water"))) {
      dive.up = true;
    } else if (Math.hypot(gap(pos, p), pos.y - p.y) <= 0.72) {
      if (dive.stage === "opening") dive.stage = "inside";
      else { voyage.entered = true; dive.up = true; }
    } else {
      sim.moveToLocation(p, 1);
      return "diving";
    }
    if (!dive.up) return "diving";
  }
  if (now - dive.at > 240) {
    sim.jump();
    return "interrupted";
  }
  if (gap(pos, boat.location) <= 2.6 && pos.y >= top - 1.35 && ride.getRiders().length === 0 && ride.addRider(sim)) {
    voyage.surfaced = { ...pos };
    voyage.dive = null;
    if (voyage.scout && !voyage.entered && !dive.opening && !dive.entranceOnly && !voyage.noMoreDives) {
      voyage.breatheUntil = now + 20;
      voyage.breatheDeadline = now + 100;
      return "scouted";
    }
    if (!voyage.submerged && !voyage.noMoreDives && voyage.diveColumns.size < 3 && breath(sim) > 200) {
      voyage.outbound.push({ ...boat.location, y: top });
      voyage.best = Infinity;
      return "sailing";
    }
    returnExplorationVoyage(voyage);
    return "observed";
  }
  if (dive.opening && gap(pos, dive.point) > 0.7 && pos.y < top - 1.35) {
    const via = gap(pos, dive.opening.inside) < 0.9 ? dive.opening.opening : dive.point;
    sim.moveToLocation(via, 1);
    return "diving";
  }
  const exit = pos.y < top - 1.35 ? dive.point : boat.location;
  sim.moveToLocation({ x: exit.x, y: top, z: exit.z }, 1);
  sim.jump();
  return "diving";
}

export function advanceExplorationBoat(voyage, dim, now, objective) {
  const { boat, ride, sim, route } = voyage;
  try {
    if (boat.dimension.id !== dim.id) return "interrupted";
    if (voyage.dive) return tickDive(voyage, dim, now);
    if (!soleRider(ride, sim)) return "interrupted";
    if (voyage.breatheUntil) {
      const scout = voyage.scout;
      if (!voyage.noMoreDives && now < voyage.breatheDeadline && (now < voyage.breatheUntil || breath(sim) < 260)) return "breathing";
      voyage.breatheUntil = null;
      const opening = !voyage.noMoreDives && objective && breath(sim) >= 260 && shipOpening(dim, scout.point, objective.found);
      if (opening && gap(opening.opening, scout.opening) < 0.1) {
        beginDive(voyage, scout.point, objective, now, opening);
        return "diving";
      }
      returnExplorationVoyage(voyage);
      return "observed";
    }
    const pos = boat.location;
    const points = voyage.returning ? voyage.inbound : voyage.outbound;
    let goal = points[0];
    if (!goal) return "docked";
    let remaining = gap(pos, goal);
    if (remaining <= (points.length === 1 ? 1.15 : 0.4)) {
      points.shift();
      voyage.best = Infinity;
      if (!voyage.returning) voyage.visited.push(goal);
      if (!points.length) {
        if (voyage.returning) return "docked";
        const canDive = objective && !voyage.noMoreDives && typeof sim.moveToLocation === "function" &&
          typeof sim.jump === "function" && breath(sim) > 200;
        const tried = voyage.diveColumns ??= new Set();
        const point = canDive && tried.size < 3
          ? diveColumn(dim, { ...pos, y: route.destination.y }, objective.found, objective.id, tried) : null;
        if (point) {
          tried.add(`${point.x},${point.z}`);
          beginDive(voyage, point, objective, now);
          return "diving";
        }
        const alternative = canDive && tried.size < 3 && (voyage.diveStations?.size ?? 0) < 3
          ? nextDiveStation(voyage, dim, objective) : null;
        if (alternative) {
          voyage.outbound.push(alternative);
          return "sailing";
        }
        returnExplorationVoyage(voyage);
        return "observed";
      }
      goal = points[0];
      remaining = gap(pos, goal);
    }
    if (remaining < voyage.best - 0.25) {
      voyage.best = remaining;
      voyage.bestAt = now;
    }
    if (now - voyage.bestAt > 100 || Math.abs(pos.y - goal.y) > 1.5) return "blocked";
    const dx = (goal.x - pos.x) / remaining, dz = (goal.z - pos.z) / remaining;
    const look = Math.min(2.25, remaining);
    const from = { x: pos.x, y: goal.y, z: pos.z };
    if (!clearLane(dim, from, { x: pos.x + dx * look, y: goal.y, z: pos.z + dz * look })) return "blocked";
    const speed = remaining < 3 ? 0.12 : 0.23;
    const velocity = boat.getVelocity();
    boat.applyImpulse({ x: dx * speed - velocity.x, y: 0, z: dz * speed - velocity.z });
    return "sailing";
  } catch {
    return "interrupted";
  }
}

// A landing is usable only when the hull can reach a point close to a checked dry stand.
export function replanExplorationLanding(voyage, dim, shores) {
  const tried = voyage.failedLandings ??= new Set();
  const previous = voyage.landing?.shore;
  const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  if (previous) tried.add(key(previous));
  const here = { ...voyage.boat.location, y: voyage.route.launch.y };
  for (const shore of shores.slice(0, 16)) {
    if (tried.has(key(shore)) || gap(here, shore) > 28 || Math.abs(shore.y - here.y) > 1) continue;
    const length = gap(here, shore);
    if (length < 1) continue;
    for (const offset of [1, 2, 2.75]) {
      if (offset >= length) break;
      const dock = { x: shore.x + (here.x - shore.x) * offset / length,
        y: here.y, z: shore.z + (here.z - shore.z) * offset / length };
      if (!hullFits(dim, dock.x, dock.y, dock.z)) continue;
      const path = waterPath(dim, here, dock);
      if (!path) continue;
      voyage.landing = { shore, dock };
      voyage.inbound = path;
      voyage.returning = true;
      voyage.best = Infinity;
      return true;
    }
  }
  return false;
}
