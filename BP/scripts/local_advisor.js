import { kataToHira } from "./understanding.js";
import { LOCAL_ADVISOR_WEIGHTS as W } from "./local_advisor_weights.js";

const layer = (row, matrix) => matrix[0].map((_, j) => row.reduce((sum, value, i) => sum + value * matrix[i][j], 0));
const softmax = (scores) => {
  const max = Math.max(...scores);
  const exps = scores.map((score) => Math.exp(score - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((value) => value / sum);
};

function tokenIds(normalized) {
  const chars = ["^", ...normalized.replace(/[\p{P}\p{Z}\s]/gu, ""), "$"];
  const ids = [];
  for (let i = 0; i + 1 < chars.length && i < W.length; i++) {
    let hash = 2166136261;
    hash = Math.imul(hash ^ chars[i].codePointAt(0), 16777619);
    hash = Math.imul(hash ^ chars[i + 1].codePointAt(0), 16777619);
    ids.push((hash >>> 0) % W.vocab);
  }
  return ids;
}

export function rankAdvisorTopics(question) {
  const normalized = kataToHira(question.slice(0, 160).normalize("NFKC").toLowerCase()).trim();
  const x = tokenIds(normalized).map((id, i) => W.embedding[id].map((value, j) => value + W.position[i][j]));
  const q = x.map((row) => layer(row, W.query));
  const k = x.map((row) => layer(row, W.key));
  const v = x.map((row) => layer(row, W.value));
  const pooled = new Float64Array(W.width);
  const scale = 1 / Math.sqrt(W.width);
  for (let i = 0; i < x.length; i++) {
    const attention = softmax(k.map((row) => row.reduce((sum, value, j) => sum + q[i][j] * value, 0) * scale));
    const z = x[i].map((value, j) => v.reduce((sum, row, a) => sum + attention[a] * row[j], value));
    const hidden = layer(z, W.feed).map((value) => Math.max(0, value));
    const output = layer(hidden, W.project);
    for (let j = 0; j < pooled.length; j++) pooled[j] += (output[j] + z[j]) / x.length;
  }
  const logits = layer(pooled, W.head).map((value, i) => value + W.bias[i]);
  return softmax(logits).map((score, i) => ({ topic: W.labels[i], score })).sort((a, b) => b.score - a.score);
}

const ANCHORS = {
  hostiles: /ぞんび|すけるとん|くりーぱー|もんすたー|敵|くもが|すぽーん|湧く|湧いて/u,
  lighting: /暗|照明|光源|松明|たいまつ|らんたん|明るさ|湧き潰し/u,
  lava: /溶岩|まぐま|ようがん/u,
  navigation: /帰り道|迷子|出口|帰路|段差|目印|道が塞|道を戻|合流/u,
  inventory: /持ち物|いんべんとり|空き枠|空きすろっと|満杯|収納|荷物|ちぇすと/u,
  smelting: /かまど|精錬|溶鉱炉|燃料|焼け/u,
  farming: /畑|作物|育た|小麦|農場|収穫|耕地/u,
  redstone: /れっどすとーん|赤石|回路|ぴすとん|ほっぱー|りぴーたー|信号|こんぱれーたー/u,
};

const COMBINED_CHECKS = {
  "hostiles+lighting": "敵を見かけた場所と、最初に現れた場所を分けると、照明を見直す位置を絞れます。",
  "lava+navigation": "帰り道を探すときは、溶岩側を近道にせず、確認済みの床を目印にしてください。",
  "inventory+smelting": "焼き上がりの出口が詰まっていれば、先に受け側の空きと中身を見ましょう。",
  "redstone+smelting": "自動式なら、かまどの出力の有無と、下のホッパーが信号で止まっていないかを別々に確認してください。",
};

// 話題 → 提案できる行動。対象を変える行動 (place_torch / tend_furnace) も含む (記号決定 2026-12-05)。
// clear_path は話題だけでは決めず、「道が塞がっている」旨の相談の時だけ makeLocalAdvice 側で足す。
const ACTION_BY_TOPIC = {
  hostiles: ["inspect_surroundings"], lighting: ["inspect_surroundings", "place_torch"],
  lava: ["inspect_surroundings"], navigation: ["inspect_route"], inventory: ["inspect_inventory"],
  smelting: ["inspect_workstation", "tend_furnace"], farming: ["inspect_workstation"], redstone: ["inspect_workstation"],
};
const FOLLOW_UP = /^(?:じゃあ|では|なら|それなら)[、,\s]*(?:どう(?:する|すればいい|したらいい)|次は|何を見ればいい)[?？。！!\s]*$/u;

function explain(topic, ctx, state) {
  const invKnown = ctx.x?.obs?.inv === "ok";
  const danger = ctx.danger ?? {};
  switch (topic) {
    case "hostiles":
      return [
        danger.visualCount > 0 ? "私から見える範囲に敵がいます。まず距離を取って、遮蔽物のある場所から様子を見ましょう。" :
          "まず、すでに来ている敵と、新しく湧く場所を分けて考えましょう。",
        "入ってくる敵なら入口や塀の隙間、湧く敵なら暗い床や屋根を確認してください。",
      ];
    case "lighting":
      return [
        invKnown && Number.isInteger(ctx.x?.torchCount) && ctx.x.torchCount > 0 ? `私の手持ちには松明が${ctx.x.torchCount}本あります。` :
          "明るさは、松明の本数より置きたい床まで光が届くかを見て判断します。",
        "角・段差・壁の裏から見ていきましょう。光源を置いても敵が来るなら、別の場所から入ってくる可能性もあります。",
      ];
    case "lava":
      return [
        danger.ownerLavaNear === true || danger.lavaNear === true ? "近くの溶岩を検知しました。まず掘るのを止め、足場が確かな側に下がりましょう。" :
          "溶岩が関係しているなら、まず掘る手を止め、戻れる足場を残してください。",
        "流れが止まるまで近寄らず、行き先と戻り道の両方に安全な床があるか確認しましょう。",
      ];
    case "navigation":
      return [
        ctx.home?.registered === true && ctx.home.dimensionSame === false ? "拠点は登録されていますが、今とは別の次元です。まず元の次元に戻る経路が必要です。" :
          ctx.home?.registered === true ? "帰る場所は登録されています。分かれ道では、最後に覚えている目印から戻れるかを見ましょう。" :
            "まず戻りたい場所か、最後に確実に覚えている目印を一つ決めましょう。",
        "視界の届かない道の先は確認が必要です。通れる幅、床、段差を手前から見ていくのがよさそうです。",
      ];
    case "inventory": {
      const { used, size } = ctx.inv ?? {};
      const known = invKnown && Number.isInteger(used) && Number.isInteger(size) && used >= 0 && size > 0 && used <= size;
      return [
        known ? `私の持ち物はあと${size - used}枠です。` : "私の持ち物の空き枠は、いま確認できていません。",
        ctx.home?.chestFull === true ? "拠点の収納がいっぱいです。回収する前に入れ先を確保しましょう。" :
          "拾えないのか、チェストに入らないのかを切り分けましょう。同じ品のスタックと、収納側の空き枠を別々に見てください。",
      ];
    }
    case "smelting":
      return [
        "どこで止まっているか、かまどの材料・燃料・出力の3枠を順番に見ましょう。",
        "かまど・溶鉱炉・燻製器では、焼ける物が違います。自動式なら、取り込み側だけでなく焼き上がりを受ける側も確認してください。",
      ];
    case "farming":
      return [
        "育ち方は作物ごとに違います。まず種類と、育っていない部分だけ条件が違うかを確認しましょう。",
        "耕地なら水、光、植えた場所の条件を見ます。しばらく離れていた畑なら、プレイヤーの近くで時間を置くと切り分けられます。",
      ];
    case "redstone":
      return [
        "入力から出力へ、一段ずつ信号が通っているか見ましょう。",
        "ホッパーなら向き・受け側の空き・信号によるロックの順。信号線なら、反応が消える最初の場所を見つけると原因を絞れます。",
      ];
    default:
      return [];
  }
}

export function makeLocalAdvice(question, ctx, state, priorTopics = []) {
  const normalized = kataToHira(question.slice(0, 160).normalize("NFKC").toLowerCase()).trim();
  const matches = Object.entries(ANCHORS).flatMap(([topic, pattern]) => {
    const match = pattern.exec(normalized);
    return match ? [{ topic, index: match.index }] : [];
  }).sort((a, b) => a.index - b.index);
  const ranked = rankAdvisorTopics(normalized);
  const primary = ranked[0];
  const anchored = matches.map(({ topic }) => topic);
  const topics = FOLLOW_UP.test(normalized) ? priorTopics.filter((topic) => Object.hasOwn(ANCHORS, topic)).slice(0, 2) :
    anchored.length ? [...anchored].sort((a, b) =>
      a === "lava" ? -1 : b === "lava" ? 1 : Number(b === primary.topic) - Number(a === primary.topic)).slice(0, 2) : [];
  if (!topics.length) return { topics, ranked, text: "どこで何が起きて、どの段階で困ったか教えてもらえますか？ ブロックや道具の名前が分かると絞れます。", actionKinds: [] };

  const continued = FOLLOW_UP.test(normalized);
  const parts = topics.flatMap((topic, i) => {
    const lines = explain(topic, ctx, state);
    return i === 0 ? (continued ? lines.slice(1) : lines) : lines.slice(1);
  });
  const combined = COMBINED_CHECKS[[...topics].sort().join("+")];
  if (combined) parts.push(combined);
  if (state.mission?.status === "suspended" && /保留|進まない|止まった/u.test(normalized)) {
    parts.unshift("頼まれた作業は保留中です。何が引っかかっているか、次の確認から始めましょう。");
  }
  const danger = ctx.danger ?? {};
  let actionKinds = [];
  if (!(danger.safetyCount > 0 || danger.lavaNear === true || danger.ownerLavaNear === true)) {
    actionKinds = [...new Set(topics.flatMap((topic) => ACTION_BY_TOPIC[topic]))];
    // place_torch は松明の所持が観測で確認できた時だけ提案する (無い物を提案しない)
    if (!(ctx.x?.obs?.inv === "ok" && Number.isInteger(ctx.x?.torchCount) && ctx.x.torchCount > 0)) {
      actionKinds = actionKinds.filter((kind) => kind !== "place_torch");
    }
    // clear_path (掘る) は「道が塞がっている」相談の時だけ。対象の選定は実行時に観測したブロックに限る
    if (topics.includes("navigation") && /塞|ふさが|通れない|通れな/u.test(normalized)) actionKinds.push("clear_path");
  }
  return { topics, ranked, text: parts.join(" "), actionKinds };
}
