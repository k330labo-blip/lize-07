// lize/sfx_layer.js — Non-interfering LIZE Sound Effects Layer (hookBus-only, exception-safe)

import { CONFIG } from "../config.js";
import { createSfxState, sfxDigHit, sfxDigBreak, sfxPlace, sfxPickup, playAt } from "./sfx.js";
import { createRainPatterState, noteRainPatterTick } from "./gestures/rainpatter_math.js";

export function attachLizeSfx({ hooks } = {}) {
  const states = new Map();     // botId -> sfx state
  const rainStates = new Map(); // botId -> rainpatter state

  function getState(botId) {
    const k = botId || "default";
    let st = states.get(k);
    if (!st) {
      st = createSfxState();
      states.set(k, st);
    }
    return st;
  }

  function getRainState(botId) {
    const k = botId || "default";
    let st = rainStates.get(k);
    if (!st) {
      st = createRainPatterState();
      rainStates.set(k, st);
    }
    return st;
  }

  function enabled() {
    return !!(CONFIG.LIZE_ENABLED && CONFIG.LIZE_SFX);
  }

  if (hooks) {
    hooks.on("mine:start", (p) => {
      if (!enabled() || !p?.dim) return;
      try {
        const loc = p.cell || p.loc;
        if (loc) sfxDigHit(getState(p.id), p.dim, loc, p.typeId, Date.now());
      } catch {}
    });

    hooks.on("mine:done", (p) => {
      if (!enabled() || !p?.dim) return;
      try {
        const loc = p.cell || p.loc;
        if (loc) sfxDigBreak(p.dim, loc, p.typeId);
      } catch {}
    });

    hooks.on("craft:done", (p) => {
      if (!enabled() || !p?.dim || !p?.loc) return;
      try {
        sfxPlace(p.dim, p.loc, "minecraft:crafting_table");
      } catch {}
    });

    hooks.on("deliver:done", (p) => {
      if (!enabled() || !p?.dim || !p?.loc || !(p.count > 0)) return;
      try {
        sfxPickup(getState(p.id), p.dim, p.loc, Date.now());
      } catch {}
    });

    hooks.on("chest:registered", (p) => {
      if (!enabled() || !p?.dim || !p?.pos) return;
      try {
        sfxPlace(p.dim, p.pos, "minecraft:chest");
      } catch {}
    });

    hooks.on("chest:deposited", (p) => {
      if (!enabled() || !p?.dim || !p?.loc || !(p.count > 0)) return;
      try {
        sfxPlace(p.dim, p.loc, "minecraft:chest");
      } catch {}
    });

    hooks.on("bot:brain_tick", (p) => {
      if (!enabled() || !p?.dim || !p?.sp || !p?.obs) return;
      try {
        const o = p.obs;
        const r = noteRainPatterTick(getRainState(p.id), {
          nowMs: p.nowMs || Date.now(),
          isRaining: o.isRaining,
          exposedToSky: o.exposedToSky,
          dimension: o.dimId,
          inWater: !!o.inWater,
          inCombat: (o.visibleHostiles || 0) > 0,
        });
        if (r?.fired) {
          playAt(p.dim, "liquid.water", p.sp, { volume: r.volume, pitch: r.pitch, jitter: false });
        }
      } catch {}
    });

    hooks.on("bot:despawned", (p) => {
      if (p?.id) {
        states.delete(p.id);
        rainStates.delete(p.id);
      }
    });
  }

  return { getState, getRainState };
}
