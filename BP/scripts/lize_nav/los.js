// lize_nav/los.js — Strict 3D DDA Line-of-Sight mining guard (zero wall-through breaking)

import { LOS_REACH } from "../config.js";
import { PASSABLE_RE, WATER_RE, AVOID_RE, hasAdjacentFluid } from "./blocks.js";

/**
 * Trace 3 vertical rays from eyePos to targetCell.
 * If occluded by a safe breakable block, returns { clear: false, occluder } so the bot breaks the front block first.
 */
export function resolveLineOfSightBreakCell(readId, eyePos, targetCell, opts = {}) {
  if (!readId || !eyePos || !targetCell) return { clear: false, blocked: true, reason: "invalid" };
  const tx = Math.floor(targetCell.x), ty = Math.floor(targetCell.y), tz = Math.floor(targetCell.z);
  const reach = opts.reach ?? LOS_REACH;
  const distCenter = Math.hypot(tx + 0.5 - eyePos.x, ty + 0.5 - eyePos.y, tz + 0.5 - eyePos.z);
  if (distCenter > reach + 0.4) {
    return { clear: false, blocked: true, reason: "out_of_reach" };
  }

  const samples = [
    [tx + 0.5, ty + 0.5, tz + 0.5],
    [tx + 0.5, ty + 0.82, tz + 0.5],
    [tx + 0.5, ty + 0.18, tz + 0.5],
  ];
  const underground = ty < 58;
  let firstBreakableOccluder = null;
  let sawProtected = false;

  for (const [sx, sy, sz] of samples) {
    const dx = sx - eyePos.x, dy = sy - eyePos.y, dz = sz - eyePos.z;
    const len = Math.hypot(dx, dy, dz) || 0.001;
    const step = 0.22;
    let occluded = false;
    for (let d = 0.22; d < len; d += step) {
      const px = Math.floor(eyePos.x + (dx / len) * d);
      const py = Math.floor(eyePos.y + (dy / len) * d);
      const pz = Math.floor(eyePos.z + (dz / len) * d);
      if (px === tx && py === ty && pz === tz) {
        return { clear: true, cell: { ...targetCell, x: tx, y: ty, z: tz } };
      }
      const id = readId(px, py, pz);
      if (!id || PASSABLE_RE.test(id) || WATER_RE.test(id)) continue;
      occluded = true;
      if (AVOID_RE.test(id) || (!opts?.ignoreFluidGuard && underground && hasAdjacentFluid(readId, px, py, pz, true))) {
        sawProtected = true;
      } else if (!firstBreakableOccluder) {
        firstBreakableOccluder = { x: px, y: py, z: pz, typeId: id };
      }
      break;
    }
    if (!occluded) {
      return { clear: true, cell: { ...targetCell, x: tx, y: ty, z: tz } };
    }
  }

  if (firstBreakableOccluder) {
    return { clear: false, occluder: firstBreakableOccluder };
  }
  return { clear: false, blocked: true, reason: sawProtected ? "protected_occluder" : "occluded" };
}

const FORTRESS_BLOCK_RE = /^minecraft:(nether_bricks|nether_brick|nether_brick_fence|nether_brick_stairs|nether_brick_slab)$/;
const WARPED_BLOCK_RE = /^minecraft:(warped_nylium|warped_stem|warped_wart_block)$/;
const BASTION_BLOCK_RE = /^minecraft:gilded_blackstone$/;

/**
 * Exact 3D DDA voxel traversal from eyePos along unit vector (dx, dy, dz) up to maxDist.
 * Returns ONLY the first non-passable block hit (never reads behind it).
 */
export function castFirstHitDDA(readId, eyePos, dx, dy, dz, maxDist = 48) {
  let vx = Math.floor(eyePos.x);
  let vy = Math.floor(eyePos.y);
  let vz = Math.floor(eyePos.z);

  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

  const tDeltaX = stepX !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = stepY !== 0 ? Math.abs(1 / dy) : Infinity;
  const tDeltaZ = stepZ !== 0 ? Math.abs(1 / dz) : Infinity;

  let tMaxX = stepX > 0 ? (vx + 1 - eyePos.x) * tDeltaX : stepX < 0 ? (eyePos.x - vx) * tDeltaX : Infinity;
  let tMaxY = stepY > 0 ? (vy + 1 - eyePos.y) * tDeltaY : stepY < 0 ? (eyePos.y - vy) * tDeltaY : Infinity;
  let tMaxZ = stepZ > 0 ? (vz + 1 - eyePos.z) * tDeltaZ : stepZ < 0 ? (eyePos.z - vz) * tDeltaZ : Infinity;

  let t = 0;
  const maxSteps = Math.ceil(maxDist * 3) + 4;
  for (let i = 0; i < maxSteps && t <= maxDist; i++) {
    if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
      t = tMaxX;
      tMaxX += tDeltaX;
      vx += stepX;
    } else if (tMaxY <= tMaxZ) {
      t = tMaxY;
      tMaxY += tDeltaY;
      vy += stepY;
    } else {
      t = tMaxZ;
      tMaxZ += tDeltaZ;
      vz += stepZ;
    }
    if (t > maxDist) break;
    const id = readId(vx, vy, vz);
    if (!id) return null; // unloaded chunk: stop ray
    if (PASSABLE_RE.test(id)) continue;
    return { x: vx, y: vy, z: vz, typeId: id, dist: t };
  }
  return null;
}

const LANDMARK_YAW_STEPS = 32;
const LANDMARK_PITCHES_RAD = [-15 * Math.PI / 180, 10 * Math.PI / 180];

/**
 * Cast 64 rays (32 horizontal x 2 pitch: -15deg, +10deg), max length 48.
 * Inspects only the first solid block hit per ray (zero X-ray).
 */
export function scanLandmarkRays(readId, eyePos, opts = {}) {
  if (!readId || !eyePos) return { fortress: null, warped: null, bastion: null, raysCast: 0 };
  const maxDist = opts.maxDist ?? 48;
  const wantFortress = opts.wantFortress !== false;
  const wantWarped = opts.wantWarped !== false;
  const wantBastion = opts.wantBastion !== false;

  let fortress = null, warped = null, bastion = null;
  let raysCast = 0;

  for (const pitch of LANDMARK_PITCHES_RAD) {
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    for (let i = 0; i < LANDMARK_YAW_STEPS; i++) {
      const yaw = (i * 2 * Math.PI) / LANDMARK_YAW_STEPS;
      const dx = Math.cos(yaw) * cosP;
      const dy = sinP;
      const dz = Math.sin(yaw) * cosP;
      raysCast++;
      const hit = castFirstHitDDA(readId, eyePos, dx, dy, dz, maxDist);
      if (!hit) continue;
      if (wantFortress && FORTRESS_BLOCK_RE.test(hit.typeId)) {
        if (!fortress || hit.dist < fortress.dist) fortress = { x: hit.x, y: hit.y, z: hit.z, typeId: hit.typeId, dist: hit.dist };
      } else if (wantWarped && WARPED_BLOCK_RE.test(hit.typeId)) {
        if (!warped || hit.dist < warped.dist) warped = { x: hit.x, y: hit.y, z: hit.z, typeId: hit.typeId, dist: hit.dist };
      } else if (wantBastion && BASTION_BLOCK_RE.test(hit.typeId)) {
        if (!bastion || hit.dist < bastion.dist) bastion = { x: hit.x, y: hit.y, z: hit.z, typeId: hit.typeId, dist: hit.dist };
      }
    }
  }
  return { fortress, warped, bastion, raysCast };
}

/**
 * B-4 / C: Cast 1 of 4 slices (16 rays = 8 yaw x 2 pitch, maxDist 36).
 * Only inspects the first non-passable block hit per ray (zero X-ray).
 */
export function scanRayFanSlice(readId, eyePos, sliceIndex = 0, opts = {}) {
  if (!readId || !eyePos) return { fortress: null, warped: null, bastion: null, lava: [], gravel: [], raysCast: 0 };
  const maxDist = opts.maxDist ?? 36;
  const slice = ((sliceIndex | 0) % 4 + 4) % 4;
  const wantFortress = opts.wantFortress !== false;
  const wantWarped = opts.wantWarped !== false;
  const wantBastion = opts.wantBastion !== false;
  const wantLava = !!opts.wantLava;
  const wantGravel = !!opts.wantGravel;
  const isSourceLava = typeof opts.isSourceLava === "function" ? opts.isSourceLava : null;

  let fortress = null, warped = null, bastion = null;
  const lava = [];
  const gravel = [];
  const lavaSeen = new Set();
  const gravelSeen = new Set();
  let raysCast = 0;

  for (const pitch of LANDMARK_PITCHES_RAD) {
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    for (let k = 0; k < 8; k++) {
      const yawIdx = k * 4 + slice;
      const yaw = (yawIdx * 2 * Math.PI) / LANDMARK_YAW_STEPS;
      const dx = Math.cos(yaw) * cosP;
      const dy = sinP;
      const dz = Math.sin(yaw) * cosP;
      raysCast++;
      const hit = castFirstHitDDA(readId, eyePos, dx, dy, dz, maxDist);
      if (!hit) continue;
      if (wantLava && hit.typeId === "minecraft:lava") {
        const key = `${hit.x},${hit.y},${hit.z}`;
        if (!lavaSeen.has(key) && (!isSourceLava || isSourceLava(hit.x, hit.y, hit.z))) {
          lavaSeen.add(key);
          lava.push({ x: hit.x, y: hit.y, z: hit.z, dist: hit.dist });
        }
      } else if (wantGravel && hit.typeId === "minecraft:gravel") {
        const key = `${hit.x},${hit.y},${hit.z}`;
        if (!gravelSeen.has(key)) {
          gravelSeen.add(key);
          gravel.push({ x: hit.x, y: hit.y, z: hit.z, dist: hit.dist });
        }
      } else if (wantFortress && FORTRESS_BLOCK_RE.test(hit.typeId)) {
        if (!fortress || hit.dist < fortress.dist) fortress = { x: hit.x, y: hit.y, z: hit.z, typeId: hit.typeId, dist: hit.dist };
      } else if (wantWarped && WARPED_BLOCK_RE.test(hit.typeId)) {
        if (!warped || hit.dist < warped.dist) warped = { x: hit.x, y: hit.y, z: hit.z, typeId: hit.typeId, dist: hit.dist };
      } else if (wantBastion && BASTION_BLOCK_RE.test(hit.typeId)) {
        if (!bastion || hit.dist < bastion.dist) bastion = { x: hit.x, y: hit.y, z: hit.z, typeId: hit.typeId, dist: hit.dist };
      }
    }
  }
  return { fortress, warped, bastion, lava, gravel, raysCast };
}
