// main.js — Standalone LIZE entrypoint

import * as mc from "@minecraft/server";
import * as ui from "@minecraft/server-ui";
import * as gt from "@minecraft/server-gametest";
import { world, system } from "@minecraft/server";
import { BRAIN_INTERVAL_TICKS, MOTION_INTERVAL_TICKS, VERSION } from "./config.js";
import { createEventHookBus } from "./runtime/hooks.js";
import { createBotManager } from "./runtime/body_adapter.js";
import { registerCommands } from "./runtime/commands.js";
import { attachLizeVisualPuppet, cleanupOrphanPuppets } from "./lize/visual_puppet.js";
import { attachLizeRemoteUI, giveRemoteIfMissing } from "./lize/remote_ui.js";
import { attachLizeDialogue } from "./lize/dialogue.js";
import { attachLizeSfx } from "./lize/sfx_layer.js";

export const hookBus = createEventHookBus();
export const botManager = createBotManager({ mc, gt, system, hooks: hookBus });

const puppetLayer = attachLizeVisualPuppet({ hooks: hookBus, system, mc });
attachLizeSfx({ hooks: hookBus });
const { sayToLize, memory } = attachLizeDialogue({ hooks: hookBus, world, system, manager: botManager });
attachLizeRemoteUI({ mc, ui, world, system, manager: botManager, sayToLize, memory });
registerCommands({ mc, system, world, manager: botManager, giveRemote: (p) => giveRemoteIfMissing(p, mc), sayToLize });

try {
  world.afterEvents?.worldLoad?.subscribe(() => cleanupOrphanPuppets(world));
} catch {}

try {
  world.afterEvents?.entityHurt?.subscribe((ev) => {
    if (ev?.hurtEntity) botManager.handleEntityHurt(ev);
  });
} catch {}

const mainWarnedErrs = new Set();
function warnOnceMainErr(where, err) {
  const msg = String(err?.message || err || "");
  const key = `${where}:${msg}`;
  if (mainWarnedErrs.has(key)) return;
  mainWarnedErrs.add(key);
  console.warn(`[LIZE_ERR] ${where}: ${msg}`);
}

try {
  world.afterEvents?.playerSpawn?.subscribe((ev) => {
    const p = ev?.player;
    if (!p || botManager.bots.has(p.id)) return;
    try { p.triggerEvent?.("lize:become_human"); } catch (err) { warnOnceMainErr("playerSpawn.become_human", err); }
  });
} catch (err) { warnOnceMainErr("playerSpawn.subscribe", err); }

try {
  world.afterEvents?.entityDie?.subscribe((ev) => {
    const de = ev?.deadEntity;
    if (!de) return;
    botManager.handleEntityDie(de, ev.damageSource);
    const tid = String(de.typeId || "");
    if (tid === "minecraft:enderman" || tid === "minecraft:blaze") {
      try {
        const dPos = de.location ? [Math.floor(de.location.x), Math.floor(de.location.y), Math.floor(de.location.z)] : null;
        const dDim = de.dimension;
        const killer = ev.damageSource?.damagingEntity?.name || ev.damageSource?.damagingEntity?.typeId || null;
        const cause = ev.damageSource?.cause || "unknown";
        const tick0 = system?.currentTick ?? 0;
        const locSnap = de.location ? { x: de.location.x, y: de.location.y, z: de.location.z } : null;
        const emitKill = (items, picked = null) => {
          console.warn(`[LIZE_KILL] ${JSON.stringify({ tick: tick0, entity: tid, killer, damageCause: cause, pos: dPos, items, picked })}`);
        };
        if (dDim && locSnap && typeof system?.runTimeout === "function") {
          system.runTimeout(() => {
            const items = [];
            const tracked = [];
            try {
              const ents = dDim.getEntities({ location: locSnap, maxDistance: 6, type: "minecraft:item" }) || [];
              for (const it of ents) {
                const st = it.getComponent?.("minecraft:item")?.itemStack;
                if (st?.typeId) {
                  items.push({ id: st.typeId, amount: st.amount || 1 });
                  tracked.push({ ent: it, id: st.typeId });
                }
              }
            } catch {}
            if (tracked.length === 0) {
              emitKill(items, false);
              return;
            }
            let checks = 0;
            const watchPickup = () => {
              checks++;
              const anyPicked = tracked.some((tr) => !tr.ent?.isValid);
              if (anyPicked || checks >= 5) {
                let picker = null;
                if (anyPicked) {
                  try {
                    const nearP = dDim.getEntities({ location: locSnap, maxDistance: 8, type: "minecraft:player" }) || [];
                    if (nearP.length > 0) picker = nearP[0].name || nearP[0].typeId;
                  } catch {}
                }
                emitKill(items, anyPicked ? (picker || true) : false);
                return;
              }
              system.runTimeout(watchPickup, 20);
            };
            system.runTimeout(watchPickup, 20);
          }, 25);
        } else {
          emitKill([], false);
        }
      } catch {}
    }
  });
} catch {}

try {
  system.afterEvents?.scriptEventReceive?.subscribe((ev) => {
    const id = ev?.id || "";
    const msg = String(ev?.message || "").trim();
    if (id === "lize:bench_freeze") botManager.benchFreeze(msg);
    else if (id === "lize:bench_unfreeze") botManager.benchUnfreeze(msg);
    else if (id === "lize:bench_kill") botManager.benchKill(msg);
  });
} catch (err) { warnOnceMainErr("scriptEventReceive.subscribe", err); }

if (typeof system?.runInterval === "function") {
  system.run(() => {
    cleanupOrphanPuppets(world);
    for (const p of world.getAllPlayers?.() || []) {
      if (!p || botManager.bots.has(p.id)) continue;
      try { p.triggerEvent?.("lize:become_human"); } catch (err) { warnOnceMainErr("init.become_human", err); }
    }
  });

  system.runInterval(() => {
    botManager.emitVisual1Tick();
  }, 1);

  system.runInterval(() => {
    botManager.driveMotion2Tick();
  }, MOTION_INTERVAL_TICKS);

  system.runInterval(() => {
    botManager.driveBrain4Tick(world);
  }, BRAIN_INTERVAL_TICKS);

  system.runInterval(() => {
    puppetLayer?.reconcilePuppets?.(world, new Set(botManager.bots.keys()));
  }, 40);
}

let hasBiomeApi = false;
try {
  const ow = world.getDimension?.("minecraft:overworld");
  hasBiomeApi = typeof ow?.findClosestBiome === "function" || typeof ow?.getBiome === "function";
} catch {}
const diag = {
  version: VERSION,
  serverApi: !!mc?.world,
  gametestApi: typeof gt?.register === "function" || typeof gt?.spawnSimulatedPlayer === "function" || !!gt,
  chatSendBefore: typeof world?.beforeEvents?.chatSend?.subscribe === "function",
  chatSendAfter: typeof world?.afterEvents?.chatSend?.subscribe === "function",
  customCommands: typeof system?.beforeEvents?.startup?.subscribe === "function",
  biomeApi: hasBiomeApi,
};
console.warn(`[LIZE_DIAG] ${JSON.stringify(diag)}`);
console.warn(`[LIZE] v${VERSION} initialized (physical motion + strict LOS + LIZE Tier 3 ready)`);
