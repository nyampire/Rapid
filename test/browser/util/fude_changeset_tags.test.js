describe('utilFudeDataUsed', () => {
  it('年度を付ける', () => {
    expect(Rapid.utilFudeDataUsed({ 'fude:issue_year': '2025' })).to.eql(['MAFF Fude Polygon 2025']);
  });
  it('年度が無ければ年度を付けない', () => {
    expect(Rapid.utilFudeDataUsed({})).to.eql(['MAFF Fude Polygon']);
  });
  it('4 桁の数字でない年度は使わない', () => {
    expect(Rapid.utilFudeDataUsed({ 'fude:issue_year': '20x5' })).to.eql(['MAFF Fude Polygon']);
  });
});

describe('utilFudeYearsUsed', () => {
  it('年度を昇順に重複なく返す', () => {
    const r = Rapid.utilFudeYearsUsed(['MAFF Fude Polygon 2025', 'esri', 'MAFF Fude Polygon 2024', 'MAFF Fude Polygon 2025']);
    expect(r).to.eql({ used: true, years: ['2024', '2025'] });
  });
  it('年度の無い値も筆を使ったと数える', () => {
    expect(Rapid.utilFudeYearsUsed(['MAFF Fude Polygon'])).to.eql({ used: true, years: [] });
  });
  it('筆を使っていなければ used が false', () => {
    expect(Rapid.utilFudeYearsUsed(['Plateau Buildings'])).to.eql({ used: false, years: [] });
  });
});

describe('utilApplyFudeSourceTags', () => {
  const REF = 'https://wiki.openstreetmap.org/wiki/JA:Import/Catalogue/JP_MAFF_farmland_import';

  it('年度ごとに source を足し、source_ref を入れる', () => {
    const sources = new Set();
    const tags = {};
    Rapid.utilApplyFudeSourceTags(sources, tags, ['2024', '2025']);
    expect([...sources]).to.eql(['MAFF japan, Fude dataset 2024', 'MAFF japan, Fude dataset 2025']);
    expect(tags.source_ref).to.equal(REF);
  });
  it('年度が無ければ年度なしの値を 1 つ足す', () => {
    const sources = new Set();
    Rapid.utilApplyFudeSourceTags(sources, {}, []);
    expect([...sources]).to.eql(['MAFF japan, Fude dataset']);
  });
  it('前の描画で入れた年度の値を除いてから足し直す', () => {
    const sources = new Set(['MAFF japan, Fude dataset 2023']);
    Rapid.utilApplyFudeSourceTags(sources, {}, ['2025']);
    expect([...sources]).to.eql(['MAFF japan, Fude dataset 2025']);
  });
  it('マッパーが書いた source と source_ref を残す', () => {
    const sources = new Set(['survey']);
    const tags = { source_ref: 'https://example.com/note' };
    Rapid.utilApplyFudeSourceTags(sources, tags, ['2025']);
    expect([...sources]).to.include('survey');
    expect(tags.source_ref).to.equal('https://example.com/note');
  });
});

describe('utilClearFudeSourceTags', () => {
  it('筆の値と自分で入れた source_ref だけを消す', () => {
    const sources = new Set(['survey', 'MAFF japan, Fude dataset 2025', 'MAFF japan, Fude dataset']);
    const tags = {};
    Rapid.utilApplyFudeSourceTags(sources, tags, ['2025']);
    Rapid.utilClearFudeSourceTags(sources, tags);
    expect([...sources]).to.eql(['survey']);
    expect(tags.source_ref).to.equal(undefined);

    const tags2 = { source_ref: 'https://example.com/note' };
    Rapid.utilClearFudeSourceTags(new Set(), tags2);
    expect(tags2.source_ref).to.equal('https://example.com/note');
  });
});

describe('筆と PLATEAU の出典の順序', () => {
  const PLATEAU_SOURCE_REF = 'https://wiki.openstreetmap.org/wiki/MLIT_PLATEAU/imports_outline';

  it('筆を取り消して PLATEAU だけになると、source_ref は PLATEAU の値になる', () => {
    // 前の送信の画面で筆の値が入ったまま、筆を取り消して PLATEAU だけを使った状態
    const sources = new Set(['MAFF japan, Fude dataset 2025']);
    const tags = { source_ref: Rapid.FUDE_SOURCE_REF };

    // commit.js の updateSessionChangesetTags と同じ順: 筆を使っていなければ先に消し、PLATEAU を入れる
    Rapid.utilClearFudeSourceTags(sources, tags);
    Rapid.utilApplyPlateauSourceTags(sources, tags);

    expect(tags.source_ref).to.equal(PLATEAU_SOURCE_REF);
    expect([...sources].some(v => v.startsWith(Rapid.FUDE_SOURCE))).to.be.false;
  });
});
