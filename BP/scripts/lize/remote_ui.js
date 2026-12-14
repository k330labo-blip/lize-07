// lize/remote_ui.js — Original LIZE-07 Remote UX, Swarm Control, Inventory Inspector & Bookmark Travel GUI

import { CONFIG, MAX_BOTS } from "../config.js";
import { handleCommandTokens } from "../runtime/commands.js";
import { classifyWarehouseItem, categoryLabelOf } from "./warehouse_categories.js";
import { recallOwnerBotsToPlayer } from "./remote_recall.js";
import { EQUIP_SLOT_DEFS, armorSlotOf, syncSimArmorDefense } from "../lize_core/combat.js";
import { addItemStacked, ensureEmptyIdleSlot } from "../lize_core/trackers.js";

export const REMOTE_ITEM_ID = "lize:lize_remote";
const REMOTE_ICON = "textures/items/lize_remote";

export function giveRemoteIfMissing(player, mc) {
  if (!player || !mc?.ItemStack) return false;
  try {
    const cont = player.getComponent?.("minecraft:inventory")?.container;
    if (!cont) return false;
    for (let i = 0; i < cont.size; i++) {
      if (cont.getItem(i)?.typeId === REMOTE_ITEM_ID) return false;
    }
    cont.addItem(new mc.ItemStack(REMOTE_ITEM_ID, 1));
    return true;
  } catch {
    return false;
  }
}

function ownerBotsOf(manager, ownerId) {
  return [...(manager?.bots?.values?.() || [])].filter((b) => b.ownerId === ownerId);
}

function formatSwarmBody(manager, playerId) {
  const list = manager?.listStatus?.(playerId) || [];
  if (!list.length) {
    return "現在召喚されているリゼはいません。\n\n操作ヒント: 通常右クリック＝周囲20マスにリゼがいれば連打で追加召喚 ／ 20マス以上離れていればワープ呼び出し ／ しゃがみ＋右クリック＝この協調メニュー";
  }
  const lines = list.map((b) => `・${b.name}${b.role ? `(${b.role})` : ""} [${b.label}] (${b.pos})`);
  return `稼働中 (${list.length} / ${MAX_BOTS} 体):\n${lines.join("\n")}\n\n操作ヒント: 通常右クリック＝周囲20マスにリゼがいれば連打で追加召喚 ／ 20マス以上離れていればワープ呼び出し ／ しゃがみ＋右クリック＝この協調メニュー`;
}

export function formatBotInventorySummary(botState) {
  const counts = {};
  try {
    const cont = botState?.sim?.getComponent?.("minecraft:inventory")?.container;
    if (cont) {
      for (let i = 0; i < cont.size; i++) {
        const it = cont.getItem(i);
        if (it?.typeId) counts[it.typeId] = (counts[it.typeId] || 0) + (it.amount || 1);
      }
    }
  } catch {}
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return "現在、所持アイテムはありません。";
  const byCat = new Map();
  for (const [id, n] of entries.slice(0, 18)) {
    const cls = classifyWarehouseItem(id);
    const catKey = cls.category || cls.guessCandidate || "other";
    const label = categoryLabelOf(catKey) || "その他";
    if (!byCat.has(label)) byCat.set(label, []);
    byCat.get(label).push(`${id.replace(/^minecraft:/, "")}: ${n}個`);
  }
  const lines = [];
  for (const [label, items] of byCat.entries()) {
    lines.push(`§e【${label}】§r ${items.join(" / ")}`);
  }
  return `所持アイテム（カテゴリ別）:\n${lines.join("\n")}`;
}

export function openBookmarkMenu(player, { ui, manager, memory } = {}) {
  if (!player || !ui?.ActionFormData || !manager || !memory) return;
  const list = memory.listBookmarks(player.id);
  const form = new ui.ActionFormData().title("記憶している場所へ移動");
  if (!list.length) {
    form.body("まだ名前付きの場所は記憶されていません。\nチャットで「ここを拠点として覚えて」と話しかけると登録できます。").button("閉じる");
    form.show(player).catch(() => {});
    return;
  }
  form.body(`登録済み (${list.length} 件) — タップすると全員で向かいます。`);
  for (const bm of list.slice(0, 12)) {
    form.button(`${bm.name} (${bm.x}, ${bm.y}, ${bm.z})`, REMOTE_ICON);
  }
  form.button("閉じる");
  form.show(player).then((res) => {
    if (!res || res.canceled) return;
    const picked = list[res.selection];
    if (!picked) return;
    if (!ownerBotsOf(manager, player.id).length) manager.spawnBot?.(player);
    manager.setGoalAll?.(player.id, `goto ${picked.x} ${picked.y} ${picked.z}`);
    player.sendMessage(`§b<リゼ隊>§r 記憶している「${picked.name}」(${picked.x}, ${picked.y}, ${picked.z}) へ向かいます。`);
  }).catch(() => {});
}

export function handleQuickRemoteUse(player, { manager } = {}) {
  if (!player || !manager) return false;
  const all = ownerBotsOf(manager, player.id);
  if (!all.length) {
    const first = manager.spawnBot?.(player);
    if (!first) {
      try { player.sendMessage("§b<リゼ>§r 今は召喚できませんでした。少し開けた場所で、もう一度お願いします。"); } catch {}
    }
    return !!first;
  }

  const pDim = player.dimension?.id || "minecraft:overworld";
  const pLoc = player.location;
  const hasNear20 = !!pLoc && all.some((b) => {
    try {
      const bDim = b.sim?.dimension?.id || pDim;
      const bLoc = b.sim?.location;
      if (!bLoc || bDim !== pDim) return false;
      return Math.hypot(bLoc.x - pLoc.x, bLoc.y - pLoc.y, bLoc.z - pLoc.z) <= 20;
    } catch {
      return false;
    }
  });

  if (hasNear20) {
    if (all.length >= MAX_BOTS) {
      try { player.sendMessage(`§b<リゼ隊>§r すでに最大数（${MAX_BOTS}体）まで召喚済みです（しゃがみ＋右クリックで協調メニューを開けます）。`); } catch {}
      return true;
    }
    const added = manager.spawnBot?.(player);
    if (added) {
      try { player.sendMessage(`§b<リゼ隊>§r ${added.name} を追加召喚しました（現在 ${all.length + 1} / ${MAX_BOTS} 体）。`); } catch {}
    } else {
      try { player.sendMessage("§b<リゼ隊>§r 追加召喚できませんでした。周囲を開けて再度お試しください。"); } catch {}
    }
    return true;
  }

  if (!pLoc) return false;
  const { moved, total } = recallOwnerBotsToPlayer(player, manager);
  if (moved > 0) {
    try { player.sendMessage(`§b<リゼ隊>§r 20マス以上離れていたため、${moved}/${total} 体をワープで呼び出しました。`); } catch {}
  } else {
    try { player.sendMessage("§b<リゼ隊>§r そちらへは今はワープできませんでした。少し開けた場所で再度お試しください。"); } catch {}
  }
  return true;
}

export function openSwarmMenu(player, { ui, manager, sayToLize = null } = {}) {
  if (!player || !ui?.ActionFormData || !manager) return;
  const cur = ownerBotsOf(manager, player.id);
  const form = new ui.ActionFormData()
    .title("リゼ・コントロール")
    .body(formatSwarmBody(manager, player.id))
    .button(`リゼを追加召喚する（現在 ${cur.length} / ${MAX_BOTS} 体）`, REMOTE_ICON)
    .button("全員に同じ指示を出す", REMOTE_ICON)
    .button("全員をここへ集合させる", REMOTE_ICON)
    .button("全員ついてくる", REMOTE_ICON)
    .button("全員ここで待機", REMOTE_ICON)
    .button("集めたアイテムを届けてもらう", REMOTE_ICON)
    .button("リゼを回収する", REMOTE_ICON);

  form.show(player).then((res) => {
    if (!res || res.canceled) return;
    if (res.selection === 0) {
      if (ownerBotsOf(manager, player.id).length >= MAX_BOTS) {
        player.sendMessage(`§b<リゼ隊>§r 最大数（${MAX_BOTS}体）に達しています。`);
        return;
      }
      const added = manager.spawnBot?.(player);
      if (added) player.sendMessage(`§b<リゼ隊>§r ${added.name} を召喚しました。`);
      return;
    }

    if (res.selection === 1) {
      if (!ui?.ModalFormData) return;
      const mf = new ui.ModalFormData()
        .title("全リゼへ指示を出す")
        .textField("全員で協力して行う作業を入力（例：ダイヤフル作って／鉄を20個集めて／原木を集めて）", "ここに入力");
      mf.show(player).then((mr) => {
        if (!mr || mr.canceled) return;
        const text = String(mr.formValues?.[0] || "").trim();
        if (!text) return;
        if (typeof sayToLize === "function") {
          sayToLize(player, text);
        } else {
          const msg = handleCommandTokens(player, text.split(/\s+/), { manager });
          if (msg) player.sendMessage(msg);
        }
      }).catch(() => {});
      return;
    }

    const nowList = ownerBotsOf(manager, player.id);
    if (!nowList.length) {
      player.sendMessage("§b<リゼ>§r まだリゼが召喚されていません。まず追加召喚してください。");
      return;
    }

    if (res.selection === 2) {
      const { moved, total } = recallOwnerBotsToPlayer(player, manager);
      if (moved > 0) {
        player.sendMessage(`§b<リゼ隊>§r ${moved}/${total} 体があなたの元へ集合しました。`);
      } else {
        player.sendMessage("§b<リゼ隊>§r 安全な着地場所が見つからず集合できませんでした。少し開けた場所で再度お試しください。");
      }
      return;
    }
    if (res.selection === 3) {
      manager.setGoalAll?.(player.id, "follow");
      player.sendMessage(`§b<リゼ隊>§r 全 ${nowList.length} 体、ついていきます。`);
      return;
    }
    if (res.selection === 4) {
      manager.stopAll?.(player.id);
      player.sendMessage(`§b<リゼ隊>§r 全 ${nowList.length} 体、その場で待機します。`);
      return;
    }
    if (res.selection === 5) {
      manager.setGoalAll?.(player.id, "deliver");
      player.sendMessage(`§b<リゼ隊>§r 全 ${nowList.length} 体、集めたアイテムをあなたの元へお届けに向かいます。`);
      return;
    }
    if (res.selection === 6) {
      const sub = new ui.ActionFormData()
        .title("リゼを回収する")
        .body(`現在 ${nowList.length} 体稼働中です。`)
        .button("1体だけ回収する", REMOTE_ICON)
        .button("全員を解散する", REMOTE_ICON);
      sub.show(player).then((sr) => {
        if (!sr || sr.canceled) return;
        if (sr.selection === 0) {
          const removedName = manager.despawnOne?.(player.id);
          if (removedName) player.sendMessage(`§b<リゼ隊>§r ${removedName} を回収しました。`);
          else player.sendMessage("§b<リゼ>§r 回収できるリゼがいません。");
        } else if (sr.selection === 1) {
          const n = manager.despawnAll?.(player.id) || 0;
          player.sendMessage(`§b<リゼ隊>§r 全 ${n} 体を解散しました。`);
        }
      }).catch(() => {});
    }
  }).catch(() => {});
}

function shortItemName(typeId) {
  return typeId ? String(typeId).replace(/^minecraft:/, "") : "（なし）";
}

function ensureVirtualArmor(botState) {
  if (!botState) return { Head: null, Chest: null, Legs: null, Feet: null, Offhand: null };
  if (!botState.equippedArmor) {
    botState.equippedArmor = botState.sim?.__lizeEquippedArmor || { Head: null, Chest: null, Legs: null, Feet: null, Offhand: null };
  }
  if (botState.sim) botState.sim.__lizeEquippedArmor = botState.equippedArmor;
  return botState.equippedArmor;
}

function readBotEquipItem(botState, slotKey, mc) {
  try {
    const sim = botState?.sim;
    if (slotKey === "Mainhand") {
      const cont = sim?.getComponent?.("minecraft:inventory")?.container;
      if (!cont) return null;
      const idx = (Number.isInteger(sim?.selectedSlotIndex) && sim.selectedSlotIndex < 8) ? sim.selectedSlotIndex : 0;
      return cont.getItem(idx) || null;
    }
    const store = ensureVirtualArmor(botState);
    return store[slotKey] || null;
  } catch {
    return null;
  }
}

function writeBotEquipItem(botState, slotKey, itemStack, mc) {
  try {
    const sim = botState?.sim;
    if (slotKey === "Mainhand") {
      const cont = sim?.getComponent?.("minecraft:inventory")?.container;
      if (!cont) return false;
      const idx = (Number.isInteger(sim?.selectedSlotIndex) && sim.selectedSlotIndex < 8) ? sim.selectedSlotIndex : 0;
      cont.setItem(idx, itemStack || undefined);
      botState.displayToolId = itemStack?.typeId || null;
      try { ensureEmptyIdleSlot(sim, cont); } catch {}
      return true;
    }
    const store = ensureVirtualArmor(botState);
    store[slotKey] = itemStack || null;
    syncSimArmorDefense(sim, store, mc);
    return true;
  } catch {
    return false;
  }
}

export function openBotEquipmentMenu(player, botState, { ui, mc } = {}) {
  if (!player || !botState?.sim || !ui?.ActionFormData) return;
  const sim = botState.sim;
  let hpText = "";
  try {
    const h = sim.getComponent?.("minecraft:health");
    if (h?.effectiveMax > 0) hpText = `体力: ${Math.round((h.currentValue / h.effectiveMax) * 100)}%
`;
  } catch {}

  const form = new ui.ActionFormData()
    .title(`${botState.name || "リゼ"} の装備`)
    .body(`${hpText}スロットを選ぶと、あなたの持ち物から装備を着脱できます。（通常右クリックで27スロットの持ち物を直接開けます）`);

  for (const def of EQUIP_SLOT_DEFS) {
    const cur = readBotEquipItem(botState, def.key, mc);
    form.button(`${def.label}: ${shortItemName(cur?.typeId)}`, REMOTE_ICON);
  }
  form.button("閉じる");

  form.show(player).then((res) => {
    if (!res || res.canceled || res.selection >= EQUIP_SLOT_DEFS.length) return;
    const def = EQUIP_SLOT_DEFS[res.selection];
    const cur = readBotEquipItem(botState, def.key, mc);
    const pCont = player.getComponent?.("minecraft:inventory")?.container;
    if (!pCont) return;

    const candidates = [];
    for (let i = 0; i < pCont.size; i++) {
      const it = pCont.getItem(i);
      if (!it?.typeId) continue;
      if (armorSlotOf(it.typeId) === def.key) {
        candidates.push({ slot: i, item: it });
      }
    }

    const sub = new ui.ActionFormData()
      .title(`${botState.name || "リゼ"} — ${def.label}`)
      .body(`現在の装備: ${shortItemName(cur?.typeId)}`);
    const actions = [];
    if (cur?.typeId) {
      sub.button("外して受け取る");
      actions.push({ kind: "unequip" });
    }
    for (const cand of candidates.slice(0, 12)) {
      sub.button(`装備する: ${shortItemName(cand.item.typeId)}`, REMOTE_ICON);
      actions.push({ kind: "equip", cand });
    }
    sub.button("戻る");

    sub.show(player).then((sr) => {
      if (!sr || sr.canceled || sr.selection >= actions.length) return;
      const act = actions[sr.selection];
      if (act.kind === "unequip") {
        const rem = addItemStacked(pCont, cur, mc);
        if (rem) {
          player.sendMessage("§b<リゼ>§r あなたのインベントリがいっぱいで外せませんでした。");
          return;
        }
        writeBotEquipItem(botState, def.key, undefined, mc);
        player.sendMessage(`§b<リゼ>§r ${def.label}の ${shortItemName(cur.typeId)} を外してお返ししました。`);
        return;
      }
      if (act.kind === "equip") {
        const { slot, item } = act.cand;
        const toWear = typeof item.clone === "function"
          ? item.clone()
          : (mc?.ItemStack ? new mc.ItemStack(item.typeId, 1) : item);
        if ((item.amount || 1) > 1 && mc?.ItemStack) {
          pCont.setItem(slot, new mc.ItemStack(item.typeId, item.amount - 1));
          toWear.amount = 1;
        } else {
          pCont.setItem(slot, undefined);
        }
        if (cur?.typeId) {
          addItemStacked(pCont, cur, mc);
        }
        writeBotEquipItem(botState, def.key, toWear, mc);
        player.sendMessage(`§b<リゼ>§r ${def.label}に ${shortItemName(item.typeId)} を装備しました。`);
      }
    }).catch(() => {});
  }).catch(() => {});
}

export function attachLizeRemoteUI({ mc, ui, world, system, manager, sayToLize = null } = {}) {
  try {
    world?.afterEvents?.itemUse?.subscribe((ev) => {
      if (!CONFIG.LIZE_ENABLED || !CONFIG.LIZE_REMOTE_UI) return;
      const player = ev?.source;
      if (!player || player.typeId !== "minecraft:player") return;
      if (ev?.itemStack?.typeId !== REMOTE_ITEM_ID) return;

      system?.run?.(() => {
        if (player.isSneaking) {
          openSwarmMenu(player, { ui, manager, sayToLize });
        } else {
          handleQuickRemoteUse(player, { manager });
        }
      });
    });
  } catch {}

  // Plan B: Sneak + Right-Click on Lize (without remote) opens explicit 6-slot equipment form;
  // normal right-click opens the native 27-slot Minecraft container directly.
  try {
    world?.afterEvents?.playerInteractWithEntity?.subscribe((ev) => {
      if (!CONFIG.LIZE_ENABLED || !CONFIG.LIZE_REMOTE_UI) return;
      const player = ev?.player;
      const tgt = ev?.target;
      if (!player || player.typeId !== "minecraft:player" || !tgt || !player.isSneaking) return;

      try {
        const cont = player.getComponent?.("minecraft:inventory")?.container;
        const held = cont?.getItem(player.selectedSlotIndex ?? 0);
        if (held?.typeId === REMOTE_ITEM_ID) return;
      } catch {}

      let botState = manager?.bots?.get?.(tgt.id) || null;
      if (!botState && tgt.typeId === "lize:lize") {
        let best = null, bestD = 3.0;
        for (const st of ownerBotsOf(manager, player.id)) {
          try {
            if (st.sim?.dimension?.id !== tgt.dimension?.id) continue;
            const d = Math.hypot(st.sim.location.x - tgt.location.x, st.sim.location.y - tgt.location.y, st.sim.location.z - tgt.location.z);
            if (d < bestD) { bestD = d; best = st; }
          } catch {}
        }
        botState = best;
      }
      if (!botState || botState.ownerId !== player.id) return;

      system?.run?.(() => {
        openBotEquipmentMenu(player, botState, { ui, mc });
      });
    });
  } catch {}
}
