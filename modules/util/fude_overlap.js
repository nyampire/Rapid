import * as Polyclip from 'polyclip-ts';


// 以下のしきい値は、富山市の筆と既存の OSM の農地を測って決めた。
// 試行の結果を見て決め直すことがある。

// 農地の面が筆に対して何倍以上大きければ、区画ではなく大きな農地とみなすか。
export const FUDE_PARCEL_SIZE_RATIO = 3;

// 筆がこの割合以上覆われたら、筆を隠す（または大きな農地の中として扱う）。
export const FUDE_HIDE_COVERAGE = 0.5;

// 筆がこの割合以上覆われたら、一部が重なっているとみなす。
export const FUDE_TOUCH_COVERAGE = 0.1;

const FARMLAND_VALUES = new Set(['farmland', 'orchard', 'meadow', 'paddy']);


/**
 * utilFudeIsFarmland
 * 既存の OSM の農地とみなすタグかどうかを返す。
 * @param   {Object?} tags
 * @return  {boolean}
 */
export function utilFudeIsFarmland(tags) {
  return !!tags && FARMLAND_VALUES.has(tags.landuse);
}


// 環の面積（経緯度の平面での靴ひも公式、絶対値）
function ringArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return Math.abs(sum) / 2;
}


/**
 * utilFudePolygonsArea
 * ポリゴンの配列の面積の和。各ポリゴンは `[外環, 穴, ...]`。
 * 外環の面積の和から穴の面積を引く。向きによらず絶対値で数える。
 * @param   {Array<Array<Array>>} polygons
 * @return  {number}
 */
export function utilFudePolygonsArea(polygons) {
  let total = 0;
  for (const rings of polygons ?? []) {
    for (let i = 0; i < rings.length; i++) {
      const a = ringArea(rings[i]);
      total += (i === 0) ? a : -a;
    }
  }
  return total;
}


/**
 * utilFudeFarmland
 * 判定の材料を 1 つ作る。面積が 0 以下なら null を返す。
 * @param   {string} id
 * @param   {Array<Array<Array>>} polygons
 * @return  {Object?}  `{ id, polygons, area, bbox }`
 */
export function utilFudeFarmland(id, polygons) {
  const area = utilFudePolygonsArea(polygons);
  if (!(area > 0)) return null;

  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const rings of polygons) {
    for (const [x, y] of rings[0] ?? []) {
      if (x < bbox.minX) bbox.minX = x;
      if (y < bbox.minY) bbox.minY = y;
      if (x > bbox.maxX) bbox.maxX = x;
      if (y > bbox.maxY) bbox.maxY = y;
    }
  }
  return { id, polygons, area, bbox };
}


function ringBBox(ring) {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const [x, y] of ring) {
    if (x < b.minX) b.minX = x;
    if (y < b.minY) b.minY = y;
    if (x > b.maxX) b.maxX = x;
    if (y > b.maxY) b.maxY = y;
  }
  return b;
}


/**
 * utilFudeClassify
 * 筆 1 枚が既存の農地にどれだけ覆われるかで分類する。
 *  - 小さな面（大きさの比が FUDE_PARCEL_SIZE_RATIO 未満）の覆う割合の合計が FUDE_HIDE_COVERAGE 以上: 'hidden'
 *  - 大きな面の覆う割合の合計が FUDE_HIDE_COVERAGE 以上: 'large'
 *  - すべての面の合計が FUDE_TOUCH_COVERAGE 以上: 'partial'
 *  - それ以外: 'none'
 * 外接矩形が重ならない面は Polyclip を呼ばずに飛ばす。Polyclip が例外を出した面も飛ばす。
 *
 * @param   {Array}  fudeRing   筆の外環（閉じた `[lon, lat]` の配列）
 * @param   {Array}  farmlands  utilFudeFarmland が返した材料の配列
 * @return  {'hidden'|'large'|'partial'|'none'}
 */
export function utilFudeClassify(fudeRing, farmlands) {
  const fudeArea = ringArea(fudeRing);
  if (!(fudeArea > 0)) return 'none';
  const fb = ringBBox(fudeRing);

  let small = 0;
  let large = 0;
  let total = 0;

  for (const farmland of farmlands ?? []) {
    const b = farmland.bbox;
    if (b.maxX < fb.minX || b.minX > fb.maxX || b.maxY < fb.minY || b.minY > fb.maxY) continue;

    let inter = 0;
    try {
      for (const polygon of farmland.polygons) {
        inter += utilFudePolygonsArea(Polyclip.intersection([fudeRing], polygon));
      }
    } catch (e) {
      continue;   // 壊れた面は飛ばす
    }

    const cov = inter / fudeArea;
    const sr = farmland.area / fudeArea;
    total += cov;
    if (sr < FUDE_PARCEL_SIZE_RATIO) small += cov;
    else large += cov;
  }

  if (small >= FUDE_HIDE_COVERAGE) return 'hidden';
  if (large >= FUDE_HIDE_COVERAGE) return 'large';
  if (total >= FUDE_TOUCH_COVERAGE) return 'partial';
  return 'none';
}
