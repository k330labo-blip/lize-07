import { parseNumberToken } from "./amount_math.js";

const ACTIVE = new Set(["active", "suspended"]);
const REPORTED = /[「」『』“”"]|(?:と|って)(?:言われ|言って|ゆうて|言う|聞いた|書いて|伝えて)/u;
const STOPPED = String.raw`(?:まだ)?(?:戻って(?:こない|きてない|きてへん)|戻らない|帰って(?:こない|きてない|きてへん)|帰れない|止まっ(?:た|てる|てんの)|(?:どこで)?(?:引っかか|ひっかか)って(?:る|んの)|(?:先へ)?進(?:まない|めない|んでない|んでへん)|来ない|終わ(?:らない|ってない))`;
const WHY = new RegExp(String.raw`^(?:(?:さっきの(?:作業|注文)?|それ|作業|リゼ)(?:は|って|、)?\s*)?(?:(?:なんで|なぜ|どうして|なんでやろ)[、\s]*${STOPPED}|${STOPPED}(?:のは|んは)?(?:なんで|なぜ|どうして))(?:(?:の|ん|かな|ですか|んや|んやろ))?$`, "u");
const STATUS = /^(?:さっきの(?:作業|注文|指示|やつ)?|その(?:作業|注文|指示|やつ)|今の(?:作業|注文|指示)|頼んでた(?:作業|注文)?)(?:は|って|、)?\s*(?:どう(?:なった|なってる|した)|ど(?:こ|の辺)まで(?:進んだ|いった|来た)|(?:もう)?終わっ(?:た|てる)|まだ途中|進み具合|どんな感じ)(?:の|ん|かな|ですか|んやろ)?$/u;
const FOLLOWUP = /^(?:じゃあ|じゃ|ほな|それじゃ|では|それなら|なら|それで)[、,\s]*(?:どう(?:する|したら(?:いい|ええ)|すれば(?:いい|ええ)|したらええん)|次(?:は|はどうする|は何する|何する|どうする)|何(?:から|を)(?:見れば|見たら|確認すれば|確認したら)(?:いい|ええ)|どこ(?:を|から)(?:見たら|確認したら)(?:いい|ええ)|そのあと(?:は|どうする))(?:の|ん|かな|んやろ)?$/u;
const COUNT_PREFIX = String.raw`(?:(?:訂正[:\s]*|やっぱ(?:り|し)?[、,\s]*)?(?:その|今の(?:注文|指示)?(?:は|を)?|さっきの(?:注文|指示)?(?:は|を)?)[、,\s]*|訂正[:\s]*|やっぱ(?:り|し)?[、,\s]*)`;
const COUNT = String.raw`(半分|[0-9]{1,4}|(?:[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九]))(?:個|本|枚|つ)?`;
const AMOUNT = new RegExp(String.raw`^${COUNT_PREFIX}${COUNT}(?:[、\s]*(?:に(?:して(?:くれ|ほしい)?|変えて|減らして)?|で(?:お願い(?:ね)?|頼む(?:わ)?|(?:いい|ええ)(?:よ|で|わ)?|大丈夫(?:よ|やで)?)?))?$`, "u");
const TARGET_NAME = String.raw`[ぁ-んァ-ヶ一-龯ーa-zA-Z0-9_]{1,28}`;
const TARGET = new RegExp(String.raw`^(?:訂正[:\s]*|やっぱ(?:り|し)?[、,\s]*)(?:(${TARGET_NAME})(?:じゃなくて|やなくて|ではなく)[、,\s]*)?(${TARGET_NAME})(?:に(?:して|変更して|変えて|切り替えて)|で(?:頼む(?:わ)?|お願い(?:ね)?))$`, "u");

const THREAT = String.raw`(?:危な(?:かっ|くなっ)たら|危なそう(?:なら|だったら)|危険(?:なら|そうなら|を感じたら)|(?:敵|モブ)が(?:来|出|近づい|寄ってき)たら)`;
const RETURN_TO = String.raw`(?:(?:私|俺|僕)のところ(?:に|へ)|こっち(?:に|へ)|(?:拠点|うち|家)(?:に|へ))?`;
const RETREAT = new RegExp(String.raw`^${THREAT}[、,\s]*(?:無理(?:せず|せんと)[、,\s]*)?${RETURN_TO}(?:戻って(?:きて)?|帰って(?:きて)?|引き返して|戻っておいで)(?:ね|な|よ|ください|くれ)?$`, "u");
const THREAT_PUNCTUATION = new RegExp(String.raw`(${THREAT}|無理せず|無理せんと)[、,]\s*(?=(?:無理|私の|俺の|僕の|こっち|拠点|うち|家|戻|帰|引き返))`, "gu");
const TORCH = /^(?:帰り(?:道|がけ)?に|帰る(?:途中|ついで)に|戻る途中(?:で|に)|帰り際に)\s*(?:暗い(?:とこ(?:ろ)?|場所)(?:に|があったら))?(?:松明|たいまつ)(?:を|も)?(?:1本|一本)?(?:置いといて|置いて(?:きて)?|立てて(?:きて)?|置いておいて)(?:ね|な|よ|ください|くれ)?$/u;
const CONDITION_SIGNAL = new RegExp(String.raw`(?:${THREAT}|危ないから|もう危ない).*(?:戻|帰|引き返)|(?:帰り|帰る|戻る).*(?:松明|たいまつ)`, "u");

const MOVE_TEXT = {
  no_path: "今いるところから進める経路が見つかっていません。",
  unreachable: "何度か経路を探しましたが、行き先まで進めませんでした。",
  no_progress: "進み始めましたが、途中で先へ進めなくなりました。",
  api_error: "移動の処理でエラーが出たため、進めていません。",
  body_unavailable: "移動に必要な身体を準備できていません。",
  api_unavailable: "移動に必要な機能が使えない状態です。",
};
const STOP_TEXT = {
  target_not_found: "頼まれた対象を見つけられませんでした。",
  no_progress: "作業の進捗が止まったため保留しています。",
  cannot_reach_area: "指定された場所までたどり着けませんでした。",
  cannot_return: "帰り道を通れず、帰還が止まっています。",
  cannot_recover: "体力が十分に回復するまで作業を保留しています。",
  inv_unreadable: "持ち物の状態を確認できず、作業を保留しています。",
  hostile_stuck: "敵が近くにいて、先へ進めませんでした。",
};

export function activeTask(state) {
  const lt = state.longtask;
  if (lt && !lt.initiative && Number.isFinite(lt.startedAt) && !lt.sustainToolRemake) {
    return { key: `long:${lt.startedAt}:${lt.target}`, kind: "gather", target: lt.target, amount: lt.amount,
      phase: lt.phase, status: state.mission?.status ?? "active", reason: state.mission?.suspendReason };
  }
  const mission = state.mission;
  if (!mission || !mission.id || !ACTIVE.has(mission.status) || mission.order?.initiative) return null;
  const order = mission.order ?? {};
  const step = mission.steps?.[mission.currentStep];
  return { key: `mission:${mission.id}`, kind: order.kind, target: order.target, amount: order.amount,
    phase: step?.type, status: mission.status, reason: mission.suspendReason, have: step?.have, need: step?.need };
}

export function readDialogRequest(raw) {
  if (typeof raw !== "string" || raw.length > 240) return null;
  const text = raw.normalize("NFKC").trim();
  if (REPORTED.test(text)) return null;
  const control = /^(指示確認|指示実行|指示案取消)[:\s]+([a-z0-9-]{1,40})$/u.exec(text);
  if (control) return { kind: control[1], id: control[2] };
  const addressed = text.replace(/^(?:リゼ|りぜ)[、,\s]+/u, "");
  const phrase = addressed.replace(/[?!。…\s]+$/u, "");
  const amount = AMOUNT.exec(phrase);
  if (amount) {
    const value = amount[1] === "半分" ? "half" : parseNumberToken(amount[1]);
    if (value !== null) return { kind: "correct_amount", amount: value };
  }
  const target = TARGET.exec(phrase);
  if (target && !/(?:半分|ない|不要|中止|やめて|なし)/u.test(target[2])) {
    return target[1] ? { kind: "correct_target", target: target[2], previousTarget: target[1] } :
      { kind: "correct_target", target: target[2] };
  }
  if (WHY.test(phrase)) return { kind: "why" };
  if (STATUS.test(phrase)) return { kind: "status" };
  if (FOLLOWUP.test(phrase)) return { kind: "followup", text: "じゃあどうする?" };
  const explicit = /^条件付き(?:依頼|指示)?[:\s]+(.+)$/u.exec(addressed);
  const clauses = (explicit?.[1] ?? addressed).replace(THREAT_PUNCTUATION, "$1")
    .split(/[。!、,;\n]+/u).map((s) => s.trim()).filter(Boolean);
  if (!explicit && !clauses.slice(1).some((s) => RETREAT.test(s) || TORCH.test(s) || CONDITION_SIGNAL.test(s))) return null;
  if (clauses.length < 2 || clauses.length > 3) return { kind: "unsupported_conditions" };
  let retreat = null, torch = false;
  for (const clause of clauses.slice(1)) {
    if (!retreat && RETREAT.test(clause)) retreat = /(?:拠点|うち|家)(?:に|へ)/u.test(clause) ? "home" : "owner";
    else if (!torch && TORCH.test(clause)) torch = true;
    else return { kind: "unsupported_conditions" };
  }
  return { kind: "conditional", primary: clauses[0], retreat, torch };
}

export function explainDialogTask(task, movement, sameTask) {
  if (!task) return "いま状況を確認できる指示はありません。どの作業のことか教えてください。";
  if (task.status === "suspended") return STOP_TEXT[task.reason] ?? "その作業はいま保留中です。理由を特定できる記録は見つかっていません。";
  if (sameTask && movement?.status === "blocked" && Object.hasOwn(MOVE_TEXT, movement.reason)) return MOVE_TEXT[movement.reason];
  if (task.phase === "return" || task.phase === "deliver") return "頼まれた品を届ける段階です。";
  if (task.phase === "gather_block" && Number.isInteger(task.have) && Number.isInteger(task.need) && task.have >= 0 && task.need > 0) {
    return `集める工程は、${task.need}個のうち${task.have}個まで進んでいます。`;
  }
  return "指示は進行中です。いま確認できる停止理由はありません。";
}

export function validDialogDraft(draft, context) {
  if (!draft || !Number.isFinite(context.now) || !Number.isFinite(draft.at) ||
      context.now < draft.at || context.now - draft.at >= 60_000 ||
      draft.id !== context.id || draft.owner !== context.owner || draft.dimension !== context.dimension ||
      draft.taskKey !== context.taskKey) return false;
  return true;
}

export function safetyDanger(ctx) {
  return ctx.x?.selfInLava === true || ctx.danger?.lavaNear === true || ctx.danger?.ownerLavaNear === true ||
    Number.isFinite(ctx.danger?.safetyNearestDist) && ctx.danger.safetyNearestDist < 7;
}

export function currentPolicyStep(policy, task, ctx, dimension) {
  if (!policy || !task || policy.taskKey !== task.key || policy.dimension !== dimension ||
      ![null, "owner", "home"].includes(policy.retreat) || typeof policy.torch !== "boolean") return "clear";
  if (policy.retreat && safetyDanger(ctx)) return "retreat";
  if (policy.torch && (task.phase === "return" || task.phase === "deliver") &&
      !safetyDanger(ctx) && ctx.x?.obs?.scan === "ok" && ctx.x?.obs?.inv === "ok" && ctx.x?.torchCount > 0) return "torch";
  return "continue";
}
