import { INTERIOR_LABELS } from "./structure_interior.js";
import { expeditionCell, expeditionRelay, recoveryLeg } from "./structure_expedition.js";
// Vanilla structure IDs exposed by Dimension.getGeneratedStructures.
const OVERWORLD = "minecraft:overworld";
const NETHER = "minecraft:nether";
const END = "minecraft:the_end";
const entries = [
  ["village", "村", /村(?!人|民|長)|\bvillage\b/i, "land"],
  ["shipwreck", "沈没船", /沈没船|難破船|\bshipwreck\b|^船$|船(?=を?探)/i, "sea"],
  ["ancient_city", "古代都市", /古代都市|ancient[_ ]city/i, "deep"],
  ["stronghold", "要塞（エンドポータル）", /エンド(?:要塞|ポータル)|地下要塞|ストロングホールド|\bstronghold\b|^要塞$/i, "deep"],
  ["bastion_remnant", "砦の遺跡", /ピグリン(?:要塞|の?砦)|砦の遺跡|バスティオン|bastion(?:[_ ]remnant)?/i, "cavern", [NETHER]],
  ["fortress", "ネザー要塞", /ネザー(?:の)?要塞|\bfortress\b/i, "cavern", [NETHER]],
  ["end_city", "エンドシティ", /エンド(?:の)?(?:シティ|シップ|船)|end[_ ]city/i, "land", [END]],
  ["mineshaft", "廃坑", /廃坑|廃鉱|\bmineshaft\b/i, "deep"],
  ["monument", "海底神殿", /海底神殿|海の神殿|\bmonument\b/i, "sea"],
  ["temple", "寺院・小屋（統合版の寺院グループ）", /寺院|砂漠の(?:神殿|ピラミッド)|ピラミッド|ジャングル(?:の)?神殿|イグルー|魔女の小屋|沼地の小屋|\btemple\b/i, "land"],
  ["mansion", "森の洋館", /洋館|\bmansion\b/i, "land"],
  ["buried_treasure", "埋もれた宝", /(?:埋もれた|埋まった|埋蔵)宝|宝の地図|buried[_ ]treasure/i, "shore"],
  ["ruins", "海底遺跡", /海底遺跡|海の遺跡|\b(?:ocean[_ ])?ruins\b/i, "sea"],
  ["pillager_outpost", "ピリジャーの前哨基地", /前哨基地|pillager[_ ]outpost/i, "land"],
  ["ruined_portal", "荒廃したポータル", /(?:荒廃した|壊れた|崩壊した|廃)ポータル|ruined[_ ]portal/i, "cavern", [OVERWORLD, NETHER]],
  ["trail_ruins", "旅路の遺跡", /旅路の遺跡|トレイル遺跡|trail[_ ]ruins/i, "shore"],
  ["trial_chambers", "試練の間", /試練の間|トライアルチャンバー|trial[_ ]chambers?/i, "deep"],
];

export const STRUCTURES = new Map(entries.map(([id, label, alias, terrain, dimensions = [OVERWORLD]]) =>
  [id, { id, label, alias, terrain, dimensions }]));
const DIM_NAMES = { [OVERWORLD]: "オーバーワールド", [NETHER]: "ネザー", [END]: "エンド" };
const DIRECTIONS = ["南", "南西", "西", "北西", "北", "北東", "東", "南東"];
const VECTORS = [[0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1]];
const MAX_RECORDS = 32;
const MAX_SAVED_STEPS = 12;
const SEARCH_MS = 150000;
const WALK_MS = 14000;
const MAX_WAYPOINTS = 24;
const MAX_RANGE = 112;
const MAX_EXPEDITION_RANGE = 512;
const RELAY_LIMIT = 96;
const horizontal = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const position = ({ x, y, z }) => ({ x, y, z });
const coords = ({ x, y, z }) => `X ${Math.floor(x)}、Y ${Math.floor(y)}、Z ${Math.floor(z)}`;
const finitePosition = (point) => point && ["x", "y", "z"].every((axis) => Number.isFinite(point[axis]));

function direction(from, to) {
  return DIRECTIONS[(Math.round(Math.atan2(from.x - to.x, to.z - from.z) / (Math.PI / 4)) + 8) % 8];
}

export function readExplorationRequest(raw, active) {
  const text = raw.normalize("NFKC").trim().replace(/^(?:リゼ|LIZE(?:-07)?)[、,\s:]+/i, "");
  if (active && /^(?:探索中止|やめて|ストップ|止まって|中止|もういい)[。!！\s]*$/.test(text)) return { kind: "stop" };
  if (/^(?:遠征の?)?(?:続き|再開)(?:して|お願い)?[。!！\s]*$/.test(text)) return { kind: "resume" };
  if (active && /^(?:一時停止|遠征を休んで|探索を一時停止)[。!！\s]*$/.test(text)) return { kind: "pause" };
  if (/^(?:探索|捜索)(?:の)?(?:状況|進捗|報告)[?？。\s]*$/.test(text)) return { kind: "status" };
  if (/^(?:探索記録|発見一覧|探索一覧)[?？。\s]*$/.test(text)) return { kind: "list" };
  const expedition = /遠征|長距離/.test(text);
  const explicit = /^(?:探索|捜索|案内)\s*[: ]/.test(text);
  const more = /前(?:に|回)|さっき|別の|もっと近い|ほか|他の|続き|次は/.test(text);
  const guide = /案内|連れて(?:い|行)って|連れてって/.test(text);
  const interior = /ブレイズ(?:の)?スポナー/.test(text) ? "blaze_spawner" :
    /ポータル(?:の)?部屋/.test(text) ? "portal_room" : /内部|中まで|中を調べ/.test(text) ? "inside" : undefined;
  const entranceOnly = /入口(?:まで|を|は)/.test(text);
  const search = !!interior || entranceOnly || expedition || /探して|探しに|探せる|探索|捜索|どこ(?:に|？|\?|$)|近い(?:所|場所)?(?:は|ある)|見つけて/.test(text);
  if (/^(?:相談|提案|訂正)[：:]/.test(text)) return null;
  if (!explicit && !search && !guide && !more && !/^探索の続き/.test(text) && !/エンダーアイ.*(?:追|反応)/.test(text)) return null;
  if (/探さないで|探しに行かないで|案内しないで|探してほしくない/.test(text)) return null;
  const target = text.replace(/^(?:探索|捜索|案内)\s*[: ]+/, "");
  const matchingText = target.replace(/エンド(?:シップ|船)/g, "エンドシティ").replace(/(?:海|海岸)の船/g, "沈没船");
  const eye = /エンダーアイ/.test(text) && /追|探|反応/.test(text);
  const types = [...STRUCTURES.values()].filter((entry) => entry.alias.test(matchingText));
  if (!types.length && interior === "blaze_spawner") types.push(STRUCTURES.get("fortress"));
  if (!types.length && interior === "portal_room") types.push(STRUCTURES.get("stronghold"));
  if (!types.length && !eye && /(^|[、\s])要塞(?:を|まで|は|って|どこ)/.test(target)) return { kind: "clarify", text: "要塞はエンドポータルの要塞、ネザー要塞、ピグリンの砦のどれですか？" };
  if (types.length > 1 || (eye && types.length && types[0].id !== "stronghold")) return { kind: "clarify", text: "一度に一か所ずつ探します。どの構造物から始めますか？" };
  if ((interior === "blaze_spawner" && types[0]?.id !== "fortress") ||
      (interior === "portal_room" && types[0]?.id !== "stronghold")) return { kind: "clarify", text: "どの構造物の内部を探すか確認してください。" };
  const onward = /探索の続き|次は(?:その先|向こう岸|[東西南北])|そっちの続き/.test(text);
  const refer = /(?:さっき|前回|前に見つけた|そこ|そっち|それ)/.test(text);
  if (!types.length && !explicit && !onward && !eye && !(guide && (refer || /^(?:じゃあ|じゃ|では)?[、,\s]*案内して/.test(text)))) return null;
  if (explicit && !types.length && !guide && !eye) return { kind: "clarify", text: "探す構造物を教えてください。たとえば「村を探して」や「探索: 古代都市」です。" };
  if (!guide && !search && !onward && !eye && !(more && types.length)) return null;
  const cap = /([0-9]{1,5})\s*(?:ブロック|マス)(?:以内|まで|より遠)/.exec(text);
  const wantedDirection = /(?:^|[、,\s])(?:次は)?(北東|北西|南東|南西|北|東|南|西)(?:側|へ|を|の|に)/.exec(target);
  return {
    kind: guide ? "guide" : "search",
    id: eye ? "stronghold" : types[0]?.id,
    eye,
    interior,
    shipEntranceOnly: entranceOnly && types[0]?.id === "shipwreck",
    noBoat: /(?:ボート|舟|船)なし|(?:ボート|舟|船)は使わないで/.test(text),
    alternate: !guide && more && /前(?:に|回)|別の|もっと近い|ほか|他の/.test(text),
    closer: /もっと近|より近/.test(text),
    resume: onward || /続き/.test(text),
    range: cap ? Math.max(1, Math.min(MAX_EXPEDITION_RANGE, Number(cap[1]))) : /遠(?:すぎ|かったら|いなら)/.test(text) ? 40 : expedition ? MAX_EXPEDITION_RANGE : MAX_RANGE,
    heading: wantedDirection ? DIRECTIONS.indexOf(wantedDirection[1]) : undefined,
  };
}

export function readExplorationLog(records) {
  if (!Array.isArray(records)) return [];
  return records.filter((record) =>
    STRUCTURES.get(record?.id)?.dimensions.includes(record.dimension) &&
    finitePosition(record.found) && finitePosition(record.approach) &&
    Number.isFinite(record.at)).slice(-MAX_RECORDS).map(({ id, dimension, found, approach, at, path, reached, submerged, entrance, landing, surfaced, shipOpening, shipInside, interiorKind, landmark, landmarkStand }) => ({
      id, dimension, found: position(found), approach: position(approach), at, reached: reached === true, submerged: submerged === true,
      ...(Object.hasOwn(INTERIOR_LABELS, interiorKind) ? { interiorKind } : {}),
      ...Object.fromEntries(Object.entries({ entrance, landing, surfaced, shipOpening, shipInside, landmark, landmarkStand }).filter(([, p]) => finitePosition(p)).map(([k, p]) => [k, position(p)])),
      path: Array.isArray(path) ? path.filter(finitePosition).slice(-MAX_SAVED_STEPS).map(position) : [],
    }));
}

function remember(log, record) {
  return [...log.filter((prior) => !(prior.id === record.id && prior.dimension === record.dimension &&
    distance(prior.found, record.found) <= 24)), record].slice(-MAX_RECORDS);
}

function depthOffsets(terrain) {
  if (terrain === "deep") return [0, -8, -16, 8, -24, -32, -40, -48, -56, -64, -72, -80, -88, -96, -104, -112];
  if (terrain === "sea") return [0, -4, -8, -14, -20, -28, -36, 4, -44];
  if (terrain === "shore") return [0, -2, -4, -6, -10, -14, 4, 8];
  if (terrain === "cavern") return [0, -6, 6, -12, 12, -20, 20, -32, 32, -48, 48];
  return [0, 4, -4, 8, -8, 16, -16];
}

function scanOffsets(terrain) {
  const offsets = [];
  const stride = terrain === "shore" ? 2 : 6;
  const radius = terrain === "shore" ? 6 : 12;
  for (const y of depthOffsets(terrain)) {
    for (let x = -radius; x <= radius; x += stride) {
      for (let z = -radius; z <= radius; z += stride) offsets.push({ x, y, z });
    }
  }
  offsets.sort((a, b) => Math.hypot(a.x, a.y * 0.4, a.z) - Math.hypot(b.x, b.y * 0.4, b.z));
  return offsets;
}

function survey(run, dim, here) {
  if (!run.scanAnchor || distance(here, run.scanAnchor) >= 6) {
    run.scanAnchor = position(here);
    run.cursor = 0;
  }
  const anchor = run.scanAnchor;
  for (let n = 0; n < 36 && run.cursor < run.offsets.length; n++) {
    const offset = run.offsets[run.cursor++];
    const point = { x: Math.floor(anchor.x) + offset.x, y: Math.floor(anchor.y) + offset.y, z: Math.floor(anchor.z) + offset.z };
    if (horizontal(run.origin, point) > run.range) continue;
    if (run.exclude.some((prior) => distance(prior.found, point) <= 40)) continue;
    try {
      if (dim.isChunkLoaded?.(point) === false) continue;
      const found = dim.getGeneratedStructures(point);
      run.samples++;
      if (found.includes(`minecraft:${run.id}`) || found.includes(run.id)) return point;
    } catch {
      // Unloaded chunks and out-of-range heights give no observation.
    }
  }
  return null;
}

function searchPoint(run, standAt, here) {
  if (run.range > MAX_RANGE) {
    const point = expeditionRelay(run, here, standAt);
    run.next = point ? run.next + 1 : RELAY_LIMIT;
    return point;
  }
  while (run.next < MAX_WAYPOINTS) {
    const i = run.next++;
    const radius = Math.min(run.range, (run.eyeHeading ? 12 : 16) * (1 + Math.floor(i / 4)));
    const turns = run.eyeHeading ? [0, 1, 7, 0, 0, 2, 6, 0] : [0, 1, 7, 2, 6, 3, 5, 4];
    const [x, z] = VECTORS[(run.heading + turns[i % 8]) % 8];
    const scale = radius / Math.hypot(x, z);
    const point = standAt({
      x: run.origin.x + x * scale,
      y: run.origin.y,
      z: run.origin.z + z * scale,
    }, run.terrain);
    if (point && horizontal(run.origin, point) <= run.range + 1) return point;
  }
  return null;
}

function setLeg(run, target, here, now) {
  run.target = target;
  run.legSince = now;
  run.bestDistance = target ? distance(here, target) : Infinity;
}

function legStalled(run, here, now) {
  const gap = distance(here, run.target);
  if (gap < run.bestDistance - 1) {
    run.bestDistance = gap;
    run.legSince = now;
  }
  return now - run.legSince >= WALK_MS;
}

function rememberPath(run) {
  return run.path.slice(-MAX_SAVED_STEPS).map(({ x, y, z }) => ({
    x: Math.floor(x) + 0.5, y: Math.floor(y), z: Math.floor(z) + 0.5,
  }));
}

export function discoveryReport(run) {
  const { found, reached } = run.record;
  const side = horizontal(run.origin, found) >= 2 ? `${direction(run.origin, found)}側` : "出発地点の近く";
  const depth = run.record.approach.y - found.y;
  const route = reached ? (run.record.shipInside ? "下見した開口部から中に入り、同じ口から浮上しました。" : run.record.submerged ? "潜って構造物のすぐそばまで到達しました。" : "構造物のそばの足場まで到達しました。") : depth >= 6
    ? `確認地点から約${Math.round(depth)}ブロック下です。入口までの通り道はまだ分かりません。`
    : "入口までの通り道はまだ分かりません。";
  const access = [run.record.landmark && `${INTERIOR_LABELS[run.record.interiorKind]}を ${coords(run.record.landmarkStand)} から確認しました。対象は ${coords(run.record.landmark)}。`,
    run.record.shipOpening && `船体の開口部は ${coords(run.record.shipOpening)}。`,
    run.record.entrance && `通れた洞窟口は ${coords(run.record.entrance)}。`,
    run.record.surfaced && `浮上地点は ${coords(run.record.surfaced)}。`,
    run.record.landing && `上陸した浜は ${coords(run.record.landing)}。`].filter(Boolean).join("");
  return `${run.label}の生成位置を${side}で確認しました（${coords(found)}）。${route}${access}「案内して」で確認地点まで案内できます。`;
}

function startReturn(run, message, now) {
  run.phase = "return";
  run.message = message;
  run.deadline = now + (run.range > MAX_RANGE ? 540000 : SEARCH_MS);
  run.legSince = now;
  run.target = null;
}

function finish(run, text) {
  return { done: true, text, record: run.record };
}

export function startExploration(request, { dimension, ownerId, here, owner, log, previous, now }) {
  const id = request.id || previous?.id || [...log].reverse().find((place) => place.dimension === dimension)?.id;
  const feature = STRUCTURES.get(id);
  if (!feature) return { text: "どの構造物ですか？ たとえば「村を探して」と頼めます。" };
  if (!feature.dimensions.includes(dimension)) return { text: `${feature.label}を探すには、リゼと一緒に${feature.dimensions.map((dim) => DIM_NAMES[dim]).join("か")}へ移動してください。` };
  const known = log.filter((record) => record.id === id && record.dimension === dimension)
    .sort((a, b) => horizontal(owner, a.found) - horizontal(owner, b.found));
  const base = { id, dimension, ownerId, origin: position(here), startedAt: now, deadline: now + (request.range > MAX_RANGE ? 540000 : SEARCH_MS), label: feature.label, terrain: feature.terrain, legSince: now };
  if (request.kind === "guide") {
    const record = request.interior ? known.find((item) => item.interiorKind === request.interior && item.landmarkStand) : known[0];
    if (!record) return { text: `この次元で見つけた${feature.label}の記録がありません。先に探索を頼んでください。` };
    const access = (request.interior && record.landmarkStand) || record.landing || record.entrance || record.approach;
    const pathToAccess = (record.path || []);
    const entry = pathToAccess.findIndex((point) => distance(point, access) <= 2);
    const steps = [...(entry < 0 ? (record.landing || record.entrance ? [] : pathToAccess) : pathToAccess.slice(0, entry))
      .filter((point) => distance(point, access) > 2), access];
    const nearest = steps.reduce((best, point, i) => distance(here, point) < distance(here, steps[best]) ? i : best, 0);
    const path = steps.slice(nearest);
    return { run: { ...base, phase: "guide", target: path.shift(), path, destination: record, landmarkGuide: Boolean(request.interior), bestDistance: Infinity },
      text: `${feature.label}を確認した場所まで案内します。私についてきてください。` };
  }
  const range = request.closer && known.length ? Math.min(request.range, Math.max(0, horizontal(owner, known[0].found) - horizontal(owner, here) - 1)) : request.range;
  if (range < 1) return { text: `${feature.label}はすでにすぐそばで記録しています。` };
  const resumed = request.resume && previous?.id === id && previous.dimension === dimension ? previous : null;
  const heading = request.heading ?? (resumed ? (resumed.heading + 2) % 8 : 0);
  return { run: { ...base, phase: "search", next: 0, range, heading, offsets: scanOffsets(feature.terrain),
    eyeUntil: request.eye ? now + 15000 : 0, interior: request.interior, shipEntranceOnly: request.shipEntranceOnly, noBoat: request.noBoat, cursor: 0, samples: 0, reached: [], path: [position(here)], exclude: request.alternate ? known : [] },
    text: request.eye ? "私の近くでエンダーアイを投げてください。飛んだ方角を手がかりに要塞を探します。" :
      `${feature.label}を探してきます。出発地点から${Math.floor(range)}ブロックまで。` };
}

function nextAccess(run, found, select) {
  const tried = run.accessTried ??= new Set();
  const point = select?.(found, tried);
  if (!point || horizontal(run.origin, point) > run.range || tried.has(expeditionCell(point))) return null;
  tried.add(expeditionCell(point));
  return point;
}

export function retryExplorationShore(run, here, now, shoreAt) {
  if (run.shoreDeadline && now >= run.shoreDeadline) return false;
  const shore = nextAccess(run, run.record.found, shoreAt);
  if (!shore) return false;
  run.phase = "shore";
  run.deadline = run.shoreDeadline ?? run.deadline;
  setLeg(run, shore, here, now);
  return true;
}

function startShoreApproach(run, here, now, shoreAt) {
  if (run.terrain !== "sea" || run.noBoat || !shoreAt) return null;
  const landing = nextAccess(run, run.record.found, shoreAt);
  if (!landing) return null;
  const atShore = distance(here, landing) <= 1;
  run.shoreDeadline ??= run.deadline;
  if (atShore) startReturn(run, discoveryReport(run), now);
  else {
    run.phase = "shore";
    setLeg(run, landing, here, now);
  }
  return { target: atShore ? position(here) : run.target, launch: atShore };
}

function beginInterior(run, here, now) {
  if (!run.interior || run.terrain === "sea") return null;
  run.phase = "interior";
  run.interiorEntry = position(here);
  run.interiorDeadline = now + 90000;
  run.deadline = Math.max(run.deadline, run.interiorDeadline);
  run.target = null;
  return { target: position(here) };
}

export function advanceExploration(run, { now, here, owner, dimension, ownerId, unsafe, standAt, findEye, shoreAt, caveAt, reachedAt = (p, found) => distance(p, found) <= 5, detour, interiorAt }) {
  if (run.dimension !== dimension.id || run.ownerId !== ownerId) return finish(run, "同じ次元で合流してから、もう一度頼んでください。");
  if (run.phase === "interior") {
    const reached = interiorAt?.(!!unsafe || now >= run.interiorDeadline);
    if (reached?.landmark) {
      run.record = { ...run.record, interiorKind: run.interior, landmark: reached.landmark,
        landmarkStand: position(here), path: rememberPath(run) };
    }
    if (!reached?.landmark && !unsafe && reached?.target && now < run.interiorDeadline) {
      setLeg(run, reached.target, here, now);
      return { target: run.target };
    }
    const note = run.record.landmark ? "" : `${INTERIOR_LABELS[run.interior]}までの通れる道は確認できませんでした。`;
    startReturn(run, discoveryReport(run) + note, now);
  }
  if (unsafe) return finish(run, `${unsafe}、${run.label}の探索・案内を中断します。${run.record ? discoveryReport(run) : run.message || ""}`);
  if (run.phase === "guide") {
    if (now >= run.deadline) return finish(run, `安全に案内できる場所までたどり着けませんでした。記録した位置は ${coords(run.destination.found)} です。`);
    if (distance(here, owner) > 12) {
      const text = run.waiting ? undefined : "ここで待っています。私についてきてください。";
      run.waiting = true;
      return { target: position(here), text };
    }
    if (run.waiting) setLeg(run, run.target, here, now);
    run.waiting = false;
    if (distance(here, run.target) <= 3) {
      if (run.path.length) setLeg(run, run.path.shift(), here, now);
      else if (distance(owner, run.target) <= 4) return finish(run,
        run.landmarkGuide ? `${INTERIOR_LABELS[run.destination.interiorKind]}を確認した足場に着きました。対象は ${coords(run.destination.landmark)} です。` :
          `${run.label}を確認した場所に着きました。構造物の位置は ${coords(run.destination.found)} です。`);
    }
    if (distance(here, run.target) > 3 && legStalled(run, here, now)) {
      if (detour?.(run.target)) {
        setLeg(run, run.target, here, now);
        return { target: run.target };
      }
      return finish(run,
      `記録した道が途中で通れなくなりました。構造物の位置は ${coords(run.destination.found)} です。`);
    }
    return { target: run.target };
  }
  if ((run.phase === "search" || run.phase === "approach" || run.phase === "cave" || run.phase === "shore") && distance(here, run.path.at(-1)) >= 6) {
    run.path.push(position(here));
  }
  if (run.phase === "shore") {
    if (distance(here, run.target) <= 1) {
      run.record = { ...run.record, approach: position(here), path: rememberPath(run) };
      run.shoreDeadline ??= run.deadline;
      startReturn(run, discoveryReport(run), now);
      return { target: position(here), launch: true };
    }
    if (now >= run.deadline || legStalled(run, here, now)) {
      if (now < run.deadline && detour?.(run.target)) {
        setLeg(run, run.target, here, now);
        return { target: run.target };
      }
      const next = now < run.deadline && nextAccess(run, run.record.found, shoreAt);
      if (next) {
        setLeg(run, next, here, now);
        return { target: run.target };
      }
      startReturn(run, discoveryReport(run) + "船を出せる岸までは歩けませんでした。", now);
    } else {
      return { target: run.target };
    }
  }
  if (run.phase === "cave") {
    const found = run.record.found;
    if (reachedAt(here, found)) run.phase = "approach";
    else if (distance(here, run.target) <= 1.1 || legStalled(run, here, now)) {
      if (now < run.deadline && distance(here, run.target) <= 1.1 && detour?.(found, true)) {
        run.entranceCandidate = position(here);
        run.phase = "approach";
        setLeg(run, found, here, now);
        return { target: run.target };
      }
      const entrance = now < run.deadline && nextAccess(run, found, caveAt);
      if (entrance) {
        setLeg(run, entrance, here, now);
        return { target: run.target };
      }
      startReturn(run, discoveryReport(run), now);
    } else if (now >= run.deadline) startReturn(run, discoveryReport(run), now);
    else return { target: run.target };
  }
  if (run.phase === "approach") {
    if (reachedAt(here, run.record.found)) {
      run.record = { ...run.record, approach: position(here), path: rememberPath(run), reached: true, ...(run.entranceCandidate ? { entrance: run.entranceCandidate } : {}) };
      const inside = beginInterior(run, here, now);
      if (inside) return inside;
      startReturn(run, discoveryReport(run), now);
    } else if (now >= run.deadline || distance(here, run.target) <= 1 || legStalled(run, here, now)) {
      const shore = now < run.deadline && startShoreApproach(run, here, now, shoreAt);
      if (shore) return shore;
      if (now < run.deadline && detour?.(run.record.found, true, false)) {
        setLeg(run, run.record.found, here, now);
        return { target: run.target };
      }
      const entrance = now < run.deadline && nextAccess(run, run.record.found, caveAt);
      if (entrance) {
        run.phase = "cave";
        setLeg(run, entrance, here, now);
        return { target: run.target };
      }
      if (now < run.deadline && detour?.(run.record.found, true)) {
        setLeg(run, run.record.found, here, now);
        return { target: run.target };
      }
      startReturn(run, discoveryReport(run), now);
    } else {
      return { target: run.target };
    }
  }
  let eyeReport;
  if (run.phase === "search" && run.eyeUntil) {
    const eye = findEye?.();
    if (eye && horizontal(eye, owner) > 2) {
      run.heading = DIRECTIONS.indexOf(direction(owner, eye));
      run.eyeHeading = true;
      run.eyeUntil = 0;
      eyeReport = `エンダーアイが${DIRECTIONS[run.heading]}へ飛びました。その方角を調べます。`;
    } else if (now < run.eyeUntil) {
      return { target: position(here) };
    } else {
      run.eyeUntil = 0;
      eyeReport = "エンダーアイの方角が分からなかったので、近くから探索します。";
    }
  }
  if (run.phase === "search") {
    const found = survey(run, dimension, here);
    if (found) {
      const reached = reachedAt(here, found);
      run.record = {
        id: run.id, dimension: run.dimension, found, approach: position(here), at: now,
        path: rememberPath(run), reached,
      };
      if (reached) {
        const inside = beginInterior(run, here, now);
        if (inside) return inside;
      }
      const nearby = reached ? null : standAt(found, run.terrain);
      if (nearby && distance(nearby, found) <= 5 && horizontal(run.origin, nearby) <= run.range) {
        run.phase = "approach";
        setLeg(run, nearby, here, now);
        return { target: run.target };
      }
      const shore = !reached && startShoreApproach(run, here, now, shoreAt);
      if (shore) return shore;
      if (!reached && detour?.(found, true, false)) {
        run.phase = "approach";
        setLeg(run, found, here, now);
        return { target: run.target };
      }
      const entrance = !reached && nextAccess(run, found, caveAt);
      if (entrance) {
        run.phase = "cave";
        setLeg(run, entrance, here, now);
        return { target: run.target };
      }
      if (!reached && detour?.(found, true)) {
        run.phase = "approach";
        setLeg(run, found, here, now);
        return { target: run.target };
      }
      startReturn(run, discoveryReport(run), now);
    } else if (now >= run.deadline || (!run.target && run.next >= (run.range > MAX_RANGE ? RELAY_LIMIT : MAX_WAYPOINTS))) {
      const places = [...new Set(run.reached.map((point) => direction(run.origin, point)))];
      const coverage = places.length ? `${places.join("・")}の到達地点${run.reached.length}か所` : "出発地点の周辺";
      const message = run.samples ? `${coverage}を調べましたが、${run.label}は見つかりませんでした。` :
        "探索中に構造物情報を読み取れませんでした。";
      startReturn(run, message, now);
    } else {
      if (run.target && distance(here, run.target) <= 3) {
        run.reached.push(position(here));
        run.target = null;
      }
      if (run.target && legStalled(run, here, now)) {
        if (detour?.(run.target)) setLeg(run, run.target, here, now);
        else run.target = null;
      }
      if (!run.target && run.cursor >= run.offsets.length) {
        setLeg(run, searchPoint(run, standAt, here), here, now);
      }
      return { target: run.target || position(here), text: eyeReport };
    }
  }
  if (distance(here, owner) <= 4) return finish(run, `戻りました。${run.message}`);
  if (now >= run.deadline) return finish(run, `合流できませんでした。${run.message}`);
  if (run.target && distance(here, run.target) <= 1) run.target = null;
  else if (run.target && legStalled(run, here, now)) {
    if (detour?.(run.target)) setLeg(run, run.target, here, now);
    else {
      const blocked = run.returnBlocked ??= new Set();
      blocked.add(expeditionCell(run.target));
      const checkpoint = recoveryLeg(here, run.path, blocked, (point) => detour?.(point) === true);
      if (!checkpoint) return { pause: true, target: position(here), text: "帰り道が塞がれました。ここまでの記録を保存したので「続き」で再試行できます。" };
      run.path.splice(run.path.lastIndexOf(checkpoint) + 1);
      setLeg(run, checkpoint, here, now);
    }
  }
  if (!run.target) {
    while (run.path.length && distance(here, run.path.at(-1)) <= 1) run.path.pop();
    if (run.path.length) setLeg(run, run.path.pop(), here, now);
  }
  return { target: run.target || position(owner) };
}

export function explorationStatus(run) {
  if (!run) return "今は構造物の探索や案内をしていません。";
  if (run.paused) return "遠征を中断しています。「続き」で再開できます。";
  if (run.phase === "gateway") return "エンドゲートウェイを探しています。";
  if (run.phase === "portal") return "起動済みポータルを探しています。";
  if (run.landing) return "ボートから降りて、岸の足場に戻っています。";
  if (run.voyage) return `${run.label}の位置をボートで確認中です。`;
  if (run.phase === "return") return `${run.label}の探索を終えて帰還中です。`;
  if (run.phase === "guide") return `${run.label}の確認地点へ案内中です。`;
  if (run.phase === "shore") return `${run.label}を確認するため、ボートを出せる岸へ移動中です。`;
  if (run.phase === "interior") return `${INTERIOR_LABELS[run.interior]}を探しています。`;
  if (run.phase === "cave") return "別の洞窟口を調べています。";
  if (run.phase === "approach") return `${run.label}に近づける道を確認中です。`;
  return `${run.label}を探索中です。今までに${run.reached.length}か所に足を運びました。`;
}

export function updateExplorationLog(log, record) {
  return record ? remember(log, record) : log;
}

export function structureCheckpoint(run) {
  if (!run) return undefined;
  if (run.phase === "portal" || run.phase === "gateway") {
    const state = run.phase === "portal" ? run.portalState : run.gateway;
    return { id: run.id, dimension: run.dimension, phase: run.phase, here: run.safePoint,
      travelRequest: run.travelRequest, destination: state.destination, ownerOrigin: state.ownerOrigin,
      side: state.side, returnText: state.returnText, excluded: [...(state.excluded || [])].slice(-96) };
  }
  if (!["search", "cave", "approach", "shore", "return", "interior"].includes(run.phase)) return undefined;
  const ids = (set) => [...(set || [])].slice(-96);
  return { id: run.id, dimension: run.dimension, phase: run.phase, heading: run.heading, range: run.range,
    origin: run.origin, here: run.safePoint, target: run.target, next: run.next, samples: run.samples,
    crossedGateway: run.crossedGateway, offWorld: run.offWorld, noBoat: run.noBoat, shipEntranceOnly: run.shipEntranceOnly, edits: run.edits, bridges: run.bridges,
    record: run.record, interior: run.interior, interiorEntry: run.interiorEntry, entranceCandidate: run.entranceCandidate, message: run.message,
    path: (run.path.length > 72 ? [run.path[0], ...run.path.slice(-71)] : run.path).filter(finitePosition), reached: run.reached.slice(-48),
    interiorChecked: ids(run.interiorChecked), accessTried: ids(run.accessTried), triedRelays: ids(run.triedRelays), blockedSteps: ids(run.blockedSteps) };
}

export function restoreStructureCheckpoint(saved, { here, dimension, ownerId, now }) {
  if (!saved || saved.dimension !== dimension || !finitePosition(saved.origin) ||
      !finitePosition(saved.here) || distance(here, saved.here) > 6 ||
      !["search", "cave", "approach", "shore", "return", "interior"].includes(saved.phase)) return null;
  const result = startExploration({ kind: "search", id: saved.id, heading: saved.heading,
    range: Math.min(MAX_EXPEDITION_RANGE, Math.max(1, saved.range || MAX_RANGE)), noBoat: saved.noBoat, shipEntranceOnly: saved.shipEntranceOnly, interior: saved.interior },
  { here, owner: here, dimension, ownerId, log: [], now });
  if (!result.run) return null;
  const record = readExplorationLog([saved.record])[0];
  if (["cave", "approach", "shore", "interior"].includes(saved.phase) && !record) return null;
  const points = (input) => Array.isArray(input) ? input.filter(finitePosition).slice(-72) : [];
  const keys = (input) => new Set(Array.isArray(input) ? input.filter((k) => typeof k === "string").slice(-96) : []);
  const run = { ...result.run, phase: saved.phase, origin: saved.origin, safePoint: saved.here,
    interiorEntry: finitePosition(saved.interiorEntry) ? saved.interiorEntry : here, interiorDeadline: now + 90000,
    next: saved.next || 0, samples: saved.samples || 0, record, message: saved.message,
    path: points(saved.path), reached: points(saved.reached), crossedGateway: !!saved.crossedGateway, offWorld: !!saved.offWorld,
    edits: saved.edits || 0, bridges: saved.bridges || 0, entranceCandidate: saved.entranceCandidate,
    interiorChecked: keys(saved.interiorChecked), accessTried: keys(saved.accessTried), triedRelays: keys(saved.triedRelays), blockedSteps: keys(saved.blockedSteps) };
  if (!run.path.length) run.path.push(position(here));
  if (finitePosition(saved.target)) setLeg(run, saved.target, here, now);
  else if (["cave", "approach", "shore"].includes(run.phase)) run.phase = "search";
  return run;
}
