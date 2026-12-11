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
  world.afterEvents?.entityDie?.subscribe((ev) => {
    if (ev?.deadEntity) botManager.handleEntityDie(ev.deadEntity);
  });
} catch {}

if (typeof system?.runInterval === "function") {
  system.run(() => {
    cleanupOrphanPuppets(world);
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
