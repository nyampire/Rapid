describe('utilFudeIsFarmland', () => {
  it('農地のタグで true', () => {
    for (const v of ['farmland', 'orchard', 'meadow', 'paddy']) {
      expect(Rapid.utilFudeIsFarmland({ landuse: v })).to.be.true;
    }
  });
  it('農地でないタグ、タグ無し、undefined で false', () => {
    expect(Rapid.utilFudeIsFarmland({ landuse: 'residential' })).to.be.false;
    expect(Rapid.utilFudeIsFarmland({ building: 'yes' })).to.be.false;
    expect(Rapid.utilFudeIsFarmland(undefined)).to.be.false;
  });
});


describe('utilFudePolygonsArea / utilFudeFarmland', () => {
  function sq(x0, y0, size) {
    return [[x0, y0], [x0 + size, y0], [x0 + size, y0 + size], [x0, y0 + size], [x0, y0]];
  }

  it('外環の面積から穴の面積を引く', () => {
    const area = Rapid.utilFudePolygonsArea([[sq(0, 0, 4), sq(1, 1, 2)]]);
    expect(area).to.be.closeTo(12, 1e-9);
  });
  it('向きによらず絶対値で数える', () => {
    const cw = sq(0, 0, 2).reverse();
    expect(Rapid.utilFudePolygonsArea([[cw]])).to.be.closeTo(4, 1e-9);
  });
  it('面積 0 の面は null', () => {
    expect(Rapid.utilFudeFarmland('w1', [[[[0, 0], [1, 1], [0, 0]]]])).to.be.null;
  });
  it('id、面積、外接矩形を持つ', () => {
    const f = Rapid.utilFudeFarmland('w1', [[sq(1, 2, 3)]]);
    expect(f.id).to.equal('w1');
    expect(f.area).to.be.closeTo(9, 1e-9);
    expect(f.bbox).to.eql({ minX: 1, minY: 2, maxX: 4, maxY: 5 });
  });
});


describe('utilFudeClassify', () => {
  function sq(x0, y0, size) {
    return [[x0, y0], [x0 + size, y0], [x0 + size, y0 + size], [x0, y0 + size], [x0, y0]];
  }
  const rect = (x0, y0, w, h) => [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h], [x0, y0]];
  const fude = sq(137.3, 36.7, 0.001);

  it('区画ほどの面にほぼ覆われる筆は hidden', () => {
    const f = Rapid.utilFudeFarmland('w1', [[sq(137.3, 36.7, 0.001)]]);
    expect(Rapid.utilFudeClassify(fude, [f])).to.equal('hidden');
  });
  it('大きさの比が 3 以上の面に含まれる筆は large', () => {
    const f = Rapid.utilFudeFarmland('w1', [[sq(137.299, 36.699, 0.003)]]);  // 面積の比 9
    expect(Rapid.utilFudeClassify(fude, [f])).to.equal('large');
  });
  it('2 枚の小さな面に半分ずつ覆われる筆は hidden', () => {
    const a = Rapid.utilFudeFarmland('a', [[rect(137.3, 36.7, 0.0005, 0.001)]]);
    const b = Rapid.utilFudeFarmland('b', [[rect(137.3005, 36.7, 0.0005, 0.001)]]);
    expect(Rapid.utilFudeClassify(fude, [a, b])).to.equal('hidden');
  });
  it('一部だけ重なる筆は partial', () => {
    const f = Rapid.utilFudeFarmland('w1', [[rect(137.3, 36.7, 0.0003, 0.001)]]);  // cov 0.3、sr 0.3
    expect(Rapid.utilFudeClassify(fude, [f])).to.equal('partial');
  });
  it('覆われる割合が 0.1 未満なら none', () => {
    const f = Rapid.utilFudeFarmland('w1', [[rect(137.3, 36.7, 0.00005, 0.001)]]);  // cov 0.05
    expect(Rapid.utilFudeClassify(fude, [f])).to.equal('none');
  });
  it('重なる面が無ければ none', () => {
    const f = Rapid.utilFudeFarmland('w1', [[sq(137.4, 36.8, 0.001)]]);
    expect(Rapid.utilFudeClassify(fude, [f])).to.equal('none');
    expect(Rapid.utilFudeClassify(fude, [])).to.equal('none');
  });
  it('穴の中の筆は重ならない', () => {
    const f = Rapid.utilFudeFarmland('w1', [[sq(137.29, 36.69, 0.03), sq(137.299, 36.699, 0.003)]]);
    expect(Rapid.utilFudeClassify(fude, [f])).to.equal('none');
  });
  it('外環が 2 つの relation は両方の外環で判定する', () => {
    const f = Rapid.utilFudeFarmland('r1', [[sq(137.0, 36.0, 0.01)], [sq(137.299, 36.699, 0.003)]]);
    expect(Rapid.utilFudeClassify(fude, [f])).to.equal('large');
  });
  it('壊れた面は飛ばして、ほかの面で判定を続ける', () => {
    const broken = { id: 'bad', polygons: [[[[137.3, 36.7], [137.3005, 36.7005]]]], area: 1e-6, bbox: { minX: 137.3, minY: 36.7, maxX: 137.3005, maxY: 36.7005 } };
    const good = Rapid.utilFudeFarmland('w1', [[sq(137.3, 36.7, 0.001)]]);
    expect(Rapid.utilFudeClassify(fude, [broken, good])).to.equal('hidden');
  });
});
