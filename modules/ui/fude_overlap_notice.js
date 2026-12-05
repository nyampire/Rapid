/**
 * uiFudeOverlapNotice
 * 選んだ筆ポリゴンが、OSM にある農地と重なっているときの説明を描く。
 * 描き直しのたびに作り直すので、古い欄は残らない。
 *
 * @param {d3-selection} $parent  描く先
 * @param {string?}      kind     `FudeService.overlapOf` の結果。'large'、'partial'、'unknown' のときだけ描く
 * @param {Object}       l10n     翻訳の仕組み
 * @param {string?}      before   この CSS セレクタの要素の前に置く
 */
export function uiFudeOverlapNotice($parent, kind, l10n, before) {
  $parent.selectAll('.fude-overlap-notice').remove();
  if (kind !== 'large' && kind !== 'partial' && kind !== 'unknown') return;

  const $notice = before
    ? $parent.insert('div', before)
    : $parent.append('div');

  $notice
    .attr('class', 'fude-overlap-notice')
    .attr('role', 'status')
    .append('p')
    .text(l10n.t(`fude_overlap_notice.${kind}`));
}
