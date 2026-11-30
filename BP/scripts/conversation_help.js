import { kataToHira } from "./understanding.js";

const QUOTED_OR_MIXED = /[「」『』]|って(?:言|聞)|(?:と|って)言われ|(?:あと|ついでに|それから)[、,]/u;
const MISSION_STATUS = /^(?:今|いま)?(?:の)?(?:頼んだ|頼んでた|頼んでいた|さっきの)?(?:その)?(?:作業|注文|仕事|頼みごと)(?:の)?(?:は|って|、)?(?:今|いま)?(?:どうなってる|どうなった|どこまで進んだ|どこまでいった|どんな感じ|進んでる|もう終わった|まだ途中|進み具合)(?:の|ん|かな|ですか)?$/u;
const INVENTORY = /^(?:りぜの|そっちの|今の|いまの)?(?:手持ち|持ち物|荷物|いんべんとり)(?:は|に|の|って|、)?(?:もう|まだ|あと|どれくらい|どのくらい)?(?:空いてる|空き(?:枠)?(?:ある|いくつ)|何枠(?:ある|空いてる)|入る|いっぱい|満杯)(?:の|ん|かな|ですか)?$/u;
const HOME = /^(?:りぜの|私たちの|うちの)?(?:拠点|帰る場所|帰り先)(?:は|って|、)?(?:もう|まだ|ちゃんと)?(?:登録(?:してある|済み|されてる|できてる)|決まってる|覚えてる)(?:の|ん|かな|ですか)?$/u;
const HELP = /^(?:うーん|ええと)?[、, ]*(?:これ|それ|ここ|このへん|次)(?:って|は|を|、)?[ ]*(?:どうしたら(?:いい|ええ)|どうすればいい|どう進めたらいい|何から(?:やれば|始めたら)いい)(?:の|ん|かな|ですか)?$/u;
const SETBACK = /^(?:(?:うわ|また|せっかく|もう)[、, ]*){0,2}(?:迷子になった|道に迷った|道がわからなくなった|帰り道がわからない|持ち物をなくした|荷物を落とした|アイテムが消えた|あいてむが消えた)(?:わ|よ|かも|んだけど|んやけど)?$/u;

function reply(category, text) {
  return { source: "intent_reply", category, act: "say_only", text };
}

export function answerConversationHelp(raw, ctx, state) {
  if (raw.length > 256 || QUOTED_OR_MIXED.test(raw)) return null;
  const text = kataToHira(raw.normalize("NFKC")).trim()
    .replace(/^りぜ[、, ]+/u, "").replace(/[?？。！!…\s]+$/u, "");

  if (MISSION_STATUS.test(text)) {
    const mission = state.mission;
    if (mission?.status === "suspended" || state.longtask?.phase === "suspended" || state.sustain?.phase === "suspended") {
      return reply("intent_work_status", "頼まれた作業は、いま保留中です。");
    }
    if (mission?.status === "active") {
      const step = mission.steps?.[mission.currentStep];
      if (step?.type === "gather_block" && Number.isInteger(step.have) && Number.isInteger(step.need) &&
          step.have >= 0 && step.need > 0 && step.have <= step.need) {
        return reply("intent_work_status", `いま集めている分は、${step.need}個のうち${step.have}個まで進みました。`);
      }
      return reply("intent_work_status", "いまも頼まれた作業を進めています。");
    }
    if (state.longtask?.phase === "deliver") {
      return reply("intent_work_status", "いま、頼まれた品を届けるところです。");
    }
    if (state.longtask || state.buildPlan || state.sustain || state.work) {
      return reply("intent_work_status", "引き受けた作業は、まだ途中です。");
    }
    return reply("intent_work_status", "いま引き受けている作業はありません。どの作業のことか教えてもらえますか？");
  }
  if (INVENTORY.test(text)) {
    const { used, size } = ctx.inv ?? {};
    if (ctx.x?.obs?.inv !== "ok" || !Number.isInteger(used) || !Number.isInteger(size) || used < 0 || size <= 0 || used > size) {
      return reply("intent_inventory_status", "いまは持ち物の空き枠を確認できません。");
    }
    const free = size - used;
    return reply("intent_inventory_status", free ? `私の持ち物は、空き枠があと${free}つあります。` : "私の持ち物は、空き枠がありません。");
  }
  if (HOME.test(text)) {
    if (ctx.home?.registered === true) return reply("intent_home_status", "はい、帰る場所は登録されています。");
    if (ctx.home?.registered === false) return reply("intent_home_status", "帰る場所はまだ登録されていません。");
  }
  if (SETBACK.test(text)) {
    const lostPath = /迷|帰り道/u.test(text);
    return reply("intent_setback", lostPath ?
      "道がわからなくなったんですね。戻りたい場所か、最後に覚えている目印を教えてもらえますか？" :
      "それは困りましたね。何を、どのあたりでなくしたか覚えていますか？");
  }
  if (HELP.test(text)) {
    return reply("intent_help_clarify", "一緒に考えましょう。何をしたいかと、いま困っているところを教えてもらえますか？");
  }
  return null;
}
