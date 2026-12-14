// runtime/commands.js — Bedrock 1.21.90+ custom slash commands (/lize, /lize_goto) + chat fallback

import { CONFIG, MAX_BOTS, VERSION } from "../config.js";

function helpMessage() {
  return [
    `§b[LIZE v${VERSION}]`,
    `§f/lize_spawn [n]          §7- Spawn 1..${MAX_BOTS} physical bots`,
    `§f/lize_get <item> [n]     §7- Gather wood/cobble/iron/diamond/ダイヤフル/obsidian/netherite`,
    `§f/lize_beat               §7- Run full 3-dim Ender Dragon autonomous run`,
    `§f/lize_goto <x> <y> <z>    §7- LIZE pathfind to coordinates`,
    `§f/lize_follow | /lize_stop§7- Follow player or stop all tasks`,
    `§f/lize_deliver | /lize_chest§7- Deliver items to player or register/store in shared chest`,
    `§f/lize_cmd xray on|off        §7- Toggle 24m underground ore guidance (LOS preserved)`,
    `§f/lize_status | /lize_despawn §7- Inspect bots or remove them`,
    `§f/lize_remote             §7- Get Lize Remote Control UI item`,
    `§f/lize <text>             §7- Talk to Lize or give Japanese/English orders`,
    `§f/lize_cmd <text>             §7- Shorthand (e.g. /lize_cmd ダイヤフル, /lize_cmd spawn3)`,
  ].join("\n");
}

export function handleCommandTokens(player, tokens, { manager, giveRemote = null } = {}) {
  if (!player || !tokens?.length) return helpMessage();
  const sub = String(tokens[0] || "").toLowerCase();
  const rest = tokens.slice(1);

  if (sub === "help" || sub === "?") return helpMessage();

  if (sub === "remote") {
    if (typeof giveRemote === "function") {
      const added = giveRemote(player);
      return added ? "§b[リゼ] リモコンを渡しました。右クリックでメニューを開けます。" : "§7[リゼ] すでにリモコンを持っています。";
    }
    return "§e[リゼ] リモコン付与機能が有効ではありません。";
  }

  const spawnMatch = sub === "spawn" ? null : sub.match(/^spawn(\d+)$/);
  if (sub === "spawn" || spawnMatch) {
    const rawCount = spawnMatch ? spawnMatch[1] : (rest[0] || "1");
    const req = Math.max(1, Math.min(MAX_BOTS, parseInt(rawCount, 10) || 1));
    const cur = [...manager.bots.values()].filter((b) => b.ownerId === player.id).length;
    const allow = Math.max(0, Math.min(req, MAX_BOTS - cur));
    let spawned = 0;
    for (let i = 0; i < allow; i++) {
      if (manager.spawnBot(player)) spawned++;
    }
    return `§a[LIZE] Spawned ${spawned} bot(s) (active=${cur + spawned}/${MAX_BOTS}).`;
  }

  if (sub === "despawn" || sub === "clear") {
    const n = manager.despawnAll(player.id);
    return `§e[LIZE] Despawned ${n} bot(s).`;
  }

  if (sub === "stop" || sub === "cancel") {
    const n = manager.stopAll(player.id);
    return `§e[LIZE] Stopped ${n} bot(s).`;
  }

  if (sub === "xray") {
    const arg = String(rest[0] || "").toLowerCase();
    if (arg === "on" || arg === "true") CONFIG.XRAY_ORE_SCAN = true;
    else if (arg === "off" || arg === "false") CONFIG.XRAY_ORE_SCAN = false;
    else CONFIG.XRAY_ORE_SCAN = !CONFIG.XRAY_ORE_SCAN;
    return `§b[LIZE] XRAY_ORE_SCAN = ${CONFIG.XRAY_ORE_SCAN} (LOS mining still strictly enforced).`;
  }

  if (sub === "status") {
    const list = manager.listStatus(player.id);
    if (!list.length) return "§7[LIZE] No active bots. Use /lize_spawn 1";
    return list.map((b) => `§f${b.name}${b.role ? `(${b.role})` : ""} §a[${b.label}] §7(${b.pos}) goal=${b.goal}`).join("\n");
  }

  if (sub === "chest" || sub === "deposit") {
    const reg = manager.registerChestNearPlayer?.(player);
    const cur = [...manager.bots.values()].filter((b) => b.ownerId === player.id).length;
    if (cur === 0) manager.spawnBot(player);
    manager.setGoalAll(player.id, "deposit_chest");
    return reg
      ? `§a[LIZE] 共有チェスト (${reg.x}, ${reg.y}, ${reg.z}) を登録し、格納を開始しました。`
      : "§a[LIZE] 共有チェストを作成・設置して格納を開始しました。";
  }

  if (sub === "goto" || sub === "follow" || sub === "come" || sub === "beat" || sub === "get" || sub === "deliver") {
    const cur = [...manager.bots.values()].filter((b) => b.ownerId === player.id).length;
    if (cur === 0) manager.spawnBot(player);
    const goalText = sub === "get" ? rest.join(" ") : [sub, ...rest].join(" ");
    const res = manager.setGoalAll(player.id, goalText);
    if (!res.ok) return `§c[LIZE] Unknown goal: "${goalText}"`;
    return `§a[LIZE] Dispatched ${res.count} bot(s) -> ${res.spec.kind}${res.spec.need ? ` x${res.spec.need}` : ""}`;
  }

  // Allow direct Japanese or English shorthand like `/lize_cmd ダイヤフルくれ`
  const cur = [...manager.bots.values()].filter((b) => b.ownerId === player.id).length;
  if (cur === 0) manager.spawnBot(player);
  const direct = manager.setGoalAll(player.id, tokens.join(" "));
  if (direct.ok) return `§a[LIZE] Dispatched ${direct.count} bot(s) -> ${direct.spec.kind}`;
  return helpMessage();
}

export function registerCommands({ mc, system, world, manager, giveRemote = null, sayToLize = null }) {
  try {
    const CPL = mc.CommandPermissionLevel;
    const CPT = mc.CustomCommandParamType;
    const CCS = mc.CustomCommandStatus;
    if (CPL && CPT && CCS && system.beforeEvents?.startup) {
      system.beforeEvents.startup.subscribe((ev) => {
        try {
          const INT = CPT.Integer ?? CPT.String;
          const runPlayerCommand = (origin, tokens) => {
            const src = origin?.sourceEntity;
            if (!src || src.typeId !== "minecraft:player") {
              return { status: CCS.Failure, message: "Player only command." };
            }
            system.run(() => {
              try {
                const msg = handleCommandTokens(src, tokens, { manager, giveRemote });
                if (msg) src.sendMessage(msg);
              } catch {}
            });
            return { status: CCS.Success };
          };
          const registerTyped = (name, description, mandatoryParameters, optionalParameters, toTokens) => {
            ev.customCommandRegistry.registerCommand({
              name,
              description,
              permissionLevel: CPL.Any,
              mandatoryParameters,
              optionalParameters,
            }, (origin, ...args) => runPlayerCommand(origin, toTokens(args)));
          };

          // Integer-typed commands so unquoted numbers (1, 24, 100 -50) never trigger syntax errors
          registerTyped(
            "lize:lize_spawn",
            "Spawn 1..6 physical LIZE bots",
            [],
            [{ name: "count", type: INT }],
            ([count]) => ["spawn", String(count ?? 1)],
          );
          registerTyped(
            "lize:lize_get",
            "Gather target resource or gear",
            [{ name: "item", type: CPT.String }],
            [{ name: "count", type: INT }],
            ([item, count]) => (count != null ? ["get", String(item), String(count)] : ["get", String(item)]),
          );
          registerTyped(
            "lize:lize_goto",
            "Pathfind bots physically to coordinates",
            [{ name: "x", type: INT }, { name: "y", type: INT }, { name: "z", type: INT }],
            [],
            ([x, y, z]) => ["goto", String(x), String(y), String(z)],
          );

          // Zero-arg quick commands
          for (const [cmd, desc, sub] of [
            ["lize:lize_beat", "Run full 3-dim Ender Dragon autonomous run", "beat"],
            ["lize:lize_status", "Show active bot status", "status"],
            ["lize:lize_stop", "Stop all bot tasks", "stop"],
            ["lize:lize_despawn", "Remove all spawned bots", "despawn"],
            ["lize:lize_follow", "Follow commanding player", "follow"],
            ["lize:lize_remote", "Give Lize Remote control item", "remote"],
            ["lize:lize_deliver", "Deliver gathered items to player", "deliver"],
            ["lize:lize_chest", "Register nearby chest and deposit items", "chest"],
          ]) {
            registerTyped(cmd, desc, [], [], () => [sub]);
          }

          // Text shorthand command (e.g. /lize_cmd ダイヤフル, /lize_cmd spawn3, /lize_cmd xray off)
          registerTyped(
            "lize:lize_cmd",
            "Control standalone LIZE bots",
            [{ name: "arg1", type: CPT.String }],
            [{ name: "arg2", type: CPT.String }, { name: "arg3", type: CPT.String }],
            (args) => args.filter((a) => a != null && String(a).trim().length > 0).flatMap((a) => String(a).trim().split(/\s+/)),
          );

          // Natural-language LIZE conversation & order command
          ev.customCommandRegistry.registerCommand({
            name: "lize:lize",
            description: "Talk to Lize or issue natural-language instructions",
            permissionLevel: CPL.Any,
            mandatoryParameters: [{ name: "arg1", type: CPT.String }],
            optionalParameters: [{ name: "arg2", type: CPT.String }, { name: "arg3", type: CPT.String }],
          }, (origin, ...args) => {
            const src = origin?.sourceEntity;
            if (!src || src.typeId !== "minecraft:player") {
              return { status: CCS.Failure, message: "Player only command." };
            }
            const text = args.filter((a) => a != null && String(a).trim().length > 0).map((a) => String(a).trim()).join(" ");
            system.run(() => {
              try {
                if (typeof sayToLize === "function") sayToLize(src, text);
                else {
                  const msg = handleCommandTokens(src, text.split(/\s+/), { manager, giveRemote });
                  if (msg) src.sendMessage(msg);
                }
              } catch {}
            });
            return { status: CCS.Success };
          });
        } catch {}
      });
    }
  } catch {}

  try {
    if (world.afterEvents?.chatSend) {
      world.afterEvents.chatSend.subscribe((ev) => {
        const msg = String(ev.message || "").trim();
        if (!/^([!#\/])(lize_goto|lize_cmd|lize)\b/i.test(msg)) return;
        const player = ev.sender;
        const parts = msg.slice(1).trim().split(/\s+/);
        const cmd = parts.shift()?.toLowerCase();
        if (cmd === "lize" && typeof sayToLize === "function") {
          system.run(() => { try { sayToLize(player, parts.join(" ")); } catch {} });
          return;
        }
        if (cmd === "lize_goto" && parts[0]?.toLowerCase() !== "goto" && parts[0]?.toLowerCase() !== "stop" && parts[0]?.toLowerCase() !== "help") {
          parts.unshift("goto");
        }
        system.run(() => {
          try {
            const reply = handleCommandTokens(player, parts, { manager, giveRemote });
            if (reply) player.sendMessage(reply);
          } catch {}
        });
      });
    }
  } catch {}
}
