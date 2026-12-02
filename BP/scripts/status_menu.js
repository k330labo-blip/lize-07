// status_menu.js — 右クリックの GUI (プレイヤー向け): 作業状況の確認と中断だけ。
// 純粋 JS: @minecraft/* を import しない。main.js が既存のタスク状態から作った「スナップショット」を受け取り、
// 表示文・ボタン・タスクの同一性キーを返す。状態は持たない (新規の状態管理なし)。
//
// スナップショット (main.js の workSnapshotOf が作る。全て既存の状態の写し):
//   { exploration: { key, text } | undefined,
//     advisor: { id, label } | null,
//     longtask: { key, initiative, targetName, amount, leg: { type, itemName, have, need } | null } | null,
//     mission:  { key, initiative, status, stepType, targetName, have, need, suspendText } | null,
//     sustain:  { kind: "branch" | "pit" } | null,
//     pending:  boolean,               // 条件付きの指示を待っている
//     moveText: string | null }        // 移動が止まっている理由 (既存の dialog_task の文言)
//
// 「作業中」は、チャットの「やめて」で畳める対象があること (GATE-CANCEL-3STATE-01 と同じ範囲) と、
// 提案実行 (advisorRun。「やめて」で止まる) に揃える。中断の実行は既存の「やめて」の経路へ渡す。

export const STATUS_TITLE = "リゼ";
export const IDLE_TEXT = "待機中";

function count(have, need) {
  return Number.isInteger(have) && Number.isInteger(need) && have >= 0 && need > 0 ? `（${Math.min(have, need)} / ${need}）` : "";
}

const LEG_VERB = { gather: "集めています", craft: "作っています", smelt: "焼いています" };

// 今の作業を短い日本語 1〜2 行で表す。作業が無ければ null。
export function describeWork(snap) {
  if (!snap) return null;
  if (snap.exploration) return snap.exploration;
  if (snap.build) return snap.build;
  if (snap.advisor) {
    return { key: `advisor:${snap.advisor.id}`, text: `提案の行動を実行しています（${snap.advisor.label || "確認"}）` };
  }
  const lt = snap.longtask;
  if (lt) {
    const who = lt.initiative ? "自分の判断で、" : "";
    const leg = lt.leg;
    let text;
    if (leg && leg.itemName) {
      const verb = LEG_VERB[leg.type] || "準備しています";
      text = `${who}${leg.itemName}を${verb}${leg.type === "gather" ? count(leg.have, leg.need) : ""}`;
      if (lt.targetName && lt.targetName !== leg.itemName) text += `\n目標: ${lt.targetName}${Number.isInteger(lt.amount) && lt.amount > 0 ? ` ×${lt.amount}` : ""}`;
    } else text = `${who}${lt.targetName || "頼まれた物"}を用意しています`;
    return { key: lt.key, text: withReason(text, snap) };
  }
  const m = snap.mission;
  if (m) {
    const who = m.initiative ? "自分の判断で、" : "";
    const name = m.targetName || "頼まれた物";
    let text;
    switch (m.stepType) {
      case "gather_block": text = `${who}${name}を集めています${count(m.have, m.need)}`; break;
      case "hunt_entity": text = `${who}${name}を狩っています${count(m.have, m.need)}`; break;
      case "side_collect": text = `${who}${name}を拾っています${count(m.have, m.need)}`; break;
      case "return": case "deliver": case "report": text = `${name}を届けに戻っています`; break;
      case "goto_area": text = `${who}指定の場所へ移動しています`; break;
      default: text = `${who}${name}の指示を進めています`;
    }
    if (m.status === "suspended") text += `\n保留中: ${m.suspendText || "理由を確認できていません"}`;
    return { key: m.key, text: m.status === "suspended" ? text : withReason(text, snap) };
  }
  if (snap.sustain) return { key: `sustain:${snap.sustain.kind}`, text: snap.sustain.kind === "pit" ? "露天掘りをしています" : "ブランチマイニングをしています" };
  if (snap.pending) return { key: "pending", text: "条件付きの指示の、始める時を待っています" };
  return null;
}

function withReason(text, snap) {
  return snap.moveText ? `${text}\n${snap.moveText}` : text;
}

// フォームの中身。canCancel = 既存の操作権限 (持ち主か) で中断できるか。
//   待機中: 「待機中」+「閉じる」1 個 (ActionForm はボタン 0 個だと閉じる手段が × だけになるため、閉じる操作として 1 個置く)
//   作業中・権限あり: 作業の説明 +「作業を中断」1 個 (閉じるのは × / 戻る)
//   作業中・権限なし: 作業の説明 +「閉じる」1 個 (中断ボタンは出さない)
//   v0.5.331: 持ち主には「話しかける」(文字で指示・会話。チャットと同じ処理) も置く。持ち主以外には出さない
//   (handleChatMessage は話しかけた人のリゼへ届くため、他人のリゼの画面から出すと宛先がずれる)。
export function buildStatusView(snap, canCancel) {
  const w = describeWork(snap);
  const talk = canCancel ? [{ id: "talk", label: "話しかける" }] : [];
  if (!w) return { title: STATUS_TITLE, body: IDLE_TEXT, key: null, buttons: [...talk, { id: "close", label: "閉じる" }] };
  return { title: STATUS_TITLE, body: w.text, key: w.key, buttons: canCancel ? [{ id: "cancel", label: "作業を中断" }, ...talk] : [{ id: "close", label: "閉じる" }] };
}

// 「作業を中断」を押した時の判定。押した時点の状態で、表示した時と同じタスクがまだ動いているか。
//   "cancel": 中断してよい / "refresh": 終わった・切り替わった → 中断せず最新の状態を表示し直す / "denied": 権限が無い
export function decideCancel({ shownKey, snapNow, canCancelNow }) {
  if (!canCancelNow) return "denied";
  const w = describeWork(snapNow);
  if (!w || !shownKey || w.key !== shownKey) return "refresh";
  return "cancel";
}
