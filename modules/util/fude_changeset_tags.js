// 筆ポリゴン（農林水産省）を取り込んだ編集の changeset タグ。
// annotation の dataUsed に年度つきで残し、changeset を組み立てるときに
// source と source_ref へ戻す。
export const FUDE_DATA_USED = 'MAFF Fude Polygon';
export const FUDE_SOURCE = 'MAFF japan, Fude dataset';
export const FUDE_SOURCE_REF = 'https://wiki.openstreetmap.org/wiki/JA:Import/Catalogue/JP_MAFF_farmland_import';

const YEAR_RE = /^\d{4}$/;


/** 筆の source の値か（年度なし、または「値 + 空白 + 年度」） */
function isFudeSource(value) {
  return value === FUDE_SOURCE || (typeof value === 'string' && value.startsWith(FUDE_SOURCE + ' '));
}


/**
 * utilFudeDataUsed
 * 筆のタグから annotation の dataUsed を作る。年度は 4 桁の数字のときだけ使う。
 * @param  {Object}   tags
 * @return {string[]}
 */
export function utilFudeDataUsed(tags) {
  const year = tags && tags['fude:issue_year'];
  if (typeof year === 'string' && YEAR_RE.test(year)) {
    return [`${FUDE_DATA_USED} ${year}`];
  }
  return [FUDE_DATA_USED];
}


/**
 * utilFudeYearsUsed
 * editor.sourcesUsed().data から、筆を使ったかと使った年度（昇順、重複なし）を取り出す。
 * @param  {Iterable<string>} dataUsed
 * @return {{used: boolean, years: string[]}}
 */
export function utilFudeYearsUsed(dataUsed) {
  let used = false;
  const years = new Set();
  for (const value of dataUsed || []) {
    if (value === FUDE_DATA_USED) {
      used = true;
    } else if (typeof value === 'string' && value.startsWith(FUDE_DATA_USED + ' ')) {
      used = true;
      const year = value.slice(FUDE_DATA_USED.length + 1);
      if (YEAR_RE.test(year)) years.add(year);
    }
  }
  return { used, years: [...years].sort() };
}


/**
 * utilFudeRemoveDataUsed
 * data_used の値から、筆の値（年度なしと年度つき）を除く。
 * 差分に筆が無いのに annotation だけが残っているときに使う。
 * @param  {Iterable<string>} values
 * @return {string[]}
 */
export function utilFudeRemoveDataUsed(values) {
  const result = [];
  for (const value of values || []) {
    if (value === FUDE_DATA_USED) continue;
    if (typeof value === 'string' && value.startsWith(FUDE_DATA_USED + ' ')) continue;
    result.push(value);
  }
  return result;
}


/**
 * utilApplyFudeSourceTags
 * sources から前に入れた筆の値を除いてから、年度ごとの値を足す。
 * source_ref が空のときだけ FUDE_SOURCE_REF を入れる。コミット画面は描画のたびに呼ぶ。
 * @param {Set<string>} sources
 * @param {Object}      tags
 * @param {string[]}    years
 */
export function utilApplyFudeSourceTags(sources, tags, years) {
  for (const value of [...sources]) {
    if (isFudeSource(value)) sources.delete(value);
  }
  if (years && years.length) {
    for (const year of years) sources.add(`${FUDE_SOURCE} ${year}`);
  } else {
    sources.add(FUDE_SOURCE);
  }
  if (!tags.source_ref) {
    tags.source_ref = FUDE_SOURCE_REF;
  }
}


/**
 * utilClearFudeSourceTags
 * 筆を使わなくなった（取り消した）ときに、筆の値と自分で入れた source_ref だけを消す。
 * @param {Set<string>} sources
 * @param {Object}      tags
 */
export function utilClearFudeSourceTags(sources, tags) {
  for (const value of [...sources]) {
    if (isFudeSource(value)) sources.delete(value);
  }
  if (tags.source_ref === FUDE_SOURCE_REF) {
    delete tags.source_ref;
  }
}
