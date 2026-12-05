describe('actionRapidAcceptFeature (fude)', () => {
  const NODE_IDS = [0, 1, 2, 3].map(i => `n-10000000000000000${i}`);

  function makeExternalGraph() {
    const nodes = [[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001]]
      .map((loc, i) => Rapid.osmNode({ id: NODE_IDS[i], loc }));
    const way = Rapid.osmWay({
      id: 'w-10000000000001',
      nodes: [...nodes.map(n => n.id), nodes[0].id],
      tags: {
        landuse: 'farmland',
        farmland: 'paddy',
        crop: 'rice',
        'fude:polygon_uuid': 'abc',
        'fude:issue_year': '2025'
      }
    });
    return new Rapid.Graph([...nodes, way]);
  }

  it('fude: で始まるタグを外し、ほかのタグは残す', () => {
    const ext = makeExternalGraph();
    const graph = Rapid.actionRapidAcceptFeature('w-10000000000001', ext, {})(new Rapid.Graph());
    expect(graph.entity('w-10000000000001').tags).to.eql({ landuse: 'farmland', farmland: 'paddy', crop: 'rice' });
  });

  it('外部のグラフの筆のタグは変えない', () => {
    const ext = makeExternalGraph();
    Rapid.actionRapidAcceptFeature('w-10000000000001', ext, {})(new Rapid.Graph());
    expect(ext.entity('w-10000000000001').tags['fude:issue_year']).to.eql('2025');
  });

  it('筆の大きな負の ID を 1 桁も変えずに osmChange に書く', () => {
    const ext = makeExternalGraph();
    const base = new Rapid.Graph();
    const head = Rapid.actionRapidAcceptFeature('w-10000000000001', ext, {})(base);
    const diff = new Rapid.Difference(base, head);
    const jxon = Rapid.osmChangeset().osmChangeJXON({
      created: diff.created(), modified: diff.modified(), deleted: diff.deleted()
    });
    const nodes = jxon.osmChange.create.node;
    const ids = nodes.map(n => n['@id']);
    expect(ids).to.include('-100000000000000003');
    expect(ids.every(id => typeof id === 'string')).to.be.true;
    expect(jxon.osmChange.create.way[0]['@id']).to.eql('-10000000000001');
  });
});
