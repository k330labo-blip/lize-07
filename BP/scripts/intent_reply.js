import { kataToHira } from "./understanding.js";

const UNSUITABLE = /[?？「」『』]|って言|と言|わけじゃ|わけでは|せんといて|しないで|要ら|いらな|やめ|(?:な|無)くて|(?:し|来|こ|い|き|待た|動か)ない|(?:^|[、。])でも|けど|お願い.*(?:電話|調べ)|(?:なら|れば|たら).{0,10}(?:ありがたい|助かる)/u;
const THANKS = /(?:おおきに|恩に着る|ありがた(?:い|かった)|助か(?:る|った|りました)|おかげで.{0,16}(?:間に合った|片づいた|終わった|間に合いました))(?:[ねよわなあ]|[！!。\s])*$/u;
const DIRECT_REQUEST = /(?:して|来て|きて|きな|おいで|進もう|歩いて|追いかけて|いて|待ってて|きーぷして|してくれへん)(?:[よねな]|[！!。\s])*$/u;
const FOLLOW_WORD = /後ろ|後を|一緒|ついて|追いかけ|同行|離れず/u;
const WAIT_WORD = /待機|待って|そのまま|ここにいて|そこにいて|その位置|その場|残って/u;

export function prepareIntentReply(text) {
  const normalized = kataToHira(text.slice(0, 256).normalize("NFKC")).trim();
  if (!normalized || UNSUITABLE.test(normalized)) return null;
  if (THANKS.test(normalized) && !/(?:お礼|感謝|ありがた).{0,12}(?:伝え|書い|言って)|別の人|以外の人/u.test(normalized)) return "rei_thanks";
  if (!DIRECT_REQUEST.test(normalized)) return null;
  const follow = FOLLOW_WORD.test(normalized);
  const wait = WAIT_WORD.test(normalized);
  if (follow === wait) return null;
  return follow ? "call_follow_me" : "rei_wait";
}

export function chooseIntentReply(cue, prediction, bond, text = "") {
  if (!cue) return null;
  if (cue === "rei_thanks") {
    const agreement = prediction?.linear.top[0]?.label === cue && prediction?.ngram.top[0]?.label === cue;
    const directThanks = /(?:おおきに|恩に着る)(?:[ねよな！!。\s])*$/u.test(text);
    if (prediction?.linear.candidate !== cue && !agreement && !directThanks) return null;
    const relief = /(?:間に合った|間に合いました)/u.test(text);
    const reply = relief ? "間に合ってよかったです。お疲れさまでした。" :
      bond >= 60 ? "そう言ってもらえると、私もうれしいです。また呼んでくださいね。" :
        "役に立てたならよかったです。また必要なときは呼んでください。";
    return { source: "intent_reply", category: "rei_thanks", act: "say_only", text: reply };
  }
  if (prediction?.linear.candidate !== cue) return null;
  const reply = cue === "call_follow_me" ? "私も一緒についていけばいいですか？" : "この場所で待っていればいいですか？";
  return { source: "intent_reply", category: "intent_clarify", act: "say_only", text: reply };
}
