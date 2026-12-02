import { parseNumberToken } from "./amount_math.js";

export function readWorkCoordination(raw) {
  const text = raw.normalize("NFKC").trim().replace(/^リゼ[、,\s]+/, "").replace(/[。！!？?]+$/, "");
  if (/^(?:もう十分|もういい|それだけ持って帰って(?:きて)?|集めた分だけ持って帰って)$/.test(text)) return { kind: "finish" };
  if (/^(?:残りは(?:明日|あとで)|続きは(?:明日|あとで)|作業を一時停止)$/.test(text)) return { kind: "pause" };
  if (/^(?:作業再開|作業の続き|昨日の作業の続き)$/.test(text)) return { kind: "resume" };
  if (/^(?:作業報告|作業状況|どこから再開できる)$/.test(text)) return { kind: "report" };
  const amount = /^(もう|残りは)\s*([0-9]{1,4}|[一二三四五六七八九十]{1,4})個で(?:いい|大丈夫)(?:よ|です)?$/.exec(text);
  if (amount) return { kind: "amount", amount: parseNumberToken(amount[2]), remaining: amount[1] === "残りは" };
  if (/^(?:この)?チェストは補給用(?:にして)?$/.test(text)) return { kind: "supply" };
  const keep = /^(.{1,28}?)(?:は|を)\s*([0-9]{1,4}|[一二三四五六七八九十]{1,4})個(?:は)?残して$/.exec(text);
  if (keep) return { kind: "reserve", item: keep[1], amount: parseNumberToken(keep[2]) };
  if (/^(?:重なる所は残して建てて|重なるところは残して建てて|そのまま建てて)$/.test(text)) return { kind: "build_keep" };
  if (text === "建築案取消") return { kind: "build_cancel" };
  const shift = /^(?:([東西南北])に\s*([1-5])|([1-5])マス\s*([東西南北])に)(?:マス)?ずらして$/.exec(text);
  if (shift) {
    const direction = shift[1] || shift[4], n = Number(shift[2] || shift[3]);
    return { kind: "build_shift", x: direction === "東" ? n : direction === "西" ? -n : 0,
      z: direction === "南" ? n : direction === "北" ? -n : 0 };
  }
  return null;
}

export function buildConflicts(cells, origin, read, itemOf) {
  const conflicts = [];
  for (const cell of cells) {
    if (cell.skipCount) continue;
    const item = itemOf(cell);
    if (!item) continue;
    const pos = { x: Math.floor(origin.x) + (cell.dx ?? cell.x ?? 0),
      y: Math.floor(origin.y) + (cell.dy ?? cell.y ?? 0), z: Math.floor(origin.z) + (cell.dz ?? cell.z ?? 0) };
    const typeId = read(pos);
    if (typeId && typeId !== "minecraft:air" && typeId !== item && !BUILD_REPLACEABLE.test(typeId)) conflicts.push({ pos, typeId, item });
  }
  return conflicts;
}

export function workSideSpots(owner, view) {
  const length = Math.hypot(view.x, view.z);
  if (length < 0.01) return [];
  const x = view.x / length, z = view.z / length;
  return [1, -1].flatMap((side) => [2, 1].map((distance) =>
    ({ x: owner.x - x - side * z * distance, y: owner.y, z: owner.z - z + side * x * distance })));
}

// 草・花・雪の薄い層・水などはプレイヤーも気にせず上から置く。これを「重なり」にすると、主人の返事が無い時 (自発作業・ベンチ) に着工できず止まる。
export const BUILD_REPLACEABLE = /(^|:)(cave_air|void_air|short_grass|tall_grass|grass$|fern|large_fern|dead_bush|snow_layer|vine|glow_lichen|seagrass|tall_seagrass|water|flowing_water|[a-z_]*flower|dandelion|poppy|blue_orchid|allium|azure_bluet|[a-z_]*tulip|oxeye_daisy|cornflower|lily_of_the_valley|leaf_litter|bush)$/;
