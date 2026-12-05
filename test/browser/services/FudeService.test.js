describe('FudeService', () => {
  let _service;

  class MockEditSystem {
    constructor() {
      this._graph = new Rapid.Graph();
      this._baseGraph = new Rapid.Graph();
      this._difference = null;
      this._entities = [];
      this._listeners = new Map();   // Map(eventName -> Array(callback))
    }
    get staging() { return { graph: this._graph }; }
    get base() { return { graph: this._baseGraph }; }
    difference() { return this._difference; }
    intersects() { return this._entities; }
    on(eventName, callback) {
      if (!this._listeners.has(eventName)) this._listeners.set(eventName, []);
      this._listeners.get(eventName).push(callback);
      return this;
    }
    emit(eventName, ...args) {
      for (const callback of this._listeners.get(eventName) ?? []) {
        callback(...args);
      }
    }
  }

  class MockContext {
    constructor() {
      this.layers = new Map();   // Map(layerID -> { enabled })
      this.systems = {
        l10n: { t: id => id },
        assets: { getFileURL: path => path },
        locations: { blocksAt: () => [] },
        editor: new MockEditSystem(),
        gfx: { deferredRedraw() {}, immediateRedraw() {}, scene: { layers: this.layers } }
      };
      this.services = { osm: { _tileCache: { loaded: new Set() } } };
      this.viewport = new Rapid.sdk.Viewport();
      this.viewport.transform = { x: 0, y: 0, k: Rapid.sdk.geoZoomToScale(16) };
      this.viewport.dimensions = [1000, 1000];
    }
  }

  // 田の筆 1 枚: way -10000000000001、ノード 4 点（閉じた環）
  const PADDY_XML = `<osm version="0.6">
    <node id="-100000000000010000" lat="36.7320" lon="137.3090"/>
    <node id="-100000000000010001" lat="36.7320" lon="137.3095"/>
    <node id="-100000000000010002" lat="36.7324" lon="137.3095"/>
    <node id="-100000000000010003" lat="36.7324" lon="137.3090"/>
    <way id="-10000000000001">
      <nd ref="-100000000000010000"/><nd ref="-100000000000010001"/>
      <nd ref="-100000000000010002"/><nd ref="-100000000000010003"/>
      <nd ref="-100000000000010000"/>
      <tag k="landuse" v="farmland"/><tag k="farmland" v="paddy"/><tag k="crop" v="rice"/>
      <tag k="fude:polygon_uuid" v="00000000-0000-0000-0000-000000000001"/>
      <tag k="fude:issue_year" v="2026"/>
    </way>
  </osm>`;

  const parse = str => new DOMParser().parseFromString(str, 'text/xml');
  const flush = () => new Promise(resolve => { setTimeout(resolve, 100); });

  // _parseXML は requestIdleCallback で動くので、Promise に包む
  function parseXML(xml) {
    return new Promise((resolve, reject) => {
      const ds = _service._datasets.fudeJapan;
      _service._parseXML(ds, xml, {}, (err, result) => err ? reject(err) : resolve(result));
    });
  }

  // 筆の座標が画面の中央に来るように viewport を動かす
  function centerOnFude() {
    const viewport = _service.context.viewport;
    const k = Rapid.sdk.geoZoomToScale(16);
    viewport.transform = { x: 0, y: 0, k: k };
    const p = viewport.project([137.30925, 36.7322]);
    viewport.transform = { x: 500 - p[0], y: 500 - p[1], k: k };
  }

  // 筆を覆うズーム 16 の OSM のタイルを、読み込み済みにする
  function markTilesLoaded() {
    const graph = _service._datasets.fudeJapan.graph;
    const extent = graph.entity('w-10000000000001').extent(graph);
    for (const id of _service._osmTileIDsCovering(extent)) {
      _service.context.services.osm._tileCache.loaded.add(id);
    }
  }

  let _origHash, _origFetch, _origWarn;

  beforeEach(() => {
    _origHash = window.location.hash;
    _origFetch = window.fetch;
    _origWarn = console.warn;   // eslint-disable-line no-console
    _service = new Rapid.FudeService(new MockContext());
    return _service.initAsync().then(() => {
      // 初回の loadTiles でデータセットが作られる。取得を起こさないよう fetch を止めて作る
      window.fetch = () => new Promise(() => {});
      _service.loadTiles('fudeJapan');
      window.fetch = _origFetch;
      _service._datasets.fudeJapan.lastv = null;
      for (const c of Object.values(_service._datasets.fudeJapan.cache.inflight)) c.abort();
      _service._datasets.fudeJapan.cache.inflight = {};
    });
  });

  afterEach(() => {
    window.location.hash = _origHash;
    window.fetch = _origFetch;
    console.warn = _origWarn;   // eslint-disable-line no-console
  });


  describe('#getAvailableDatasets', () => {
    it('returns the fudeJapan dataset hidden from the catalog', () => {
      const datasets = _service.getAvailableDatasets();
      expect(datasets).to.have.length(1);
      const ds = datasets[0];
      expect(ds.id).to.eql('fudeJapan');
      expect(ds.service).to.eql('fude');
      expect(ds.hidden).to.be.true;
      expect(ds.conflated).to.be.false;
      expect(ds.categories.has('japan')).to.be.true;
      expect(ds.categories.has('farmland')).to.be.false;
    });
  });


  describe('#_tileURL', () => {
    const extent = { min: [137.3, 36.7], max: [137.31, 36.71] };

    it('builds the fude endpoint URL with bbox and limit', () => {
      const url = new URL(_service._tileURL(null, extent));
      expect(url.origin + url.pathname).to.eql('https://rapid.nyampire.info/api/mapwithai/fude');
      expect(url.searchParams.get('bbox')).to.eql('137.3,36.7,137.31,36.71');
      expect(url.searchParams.get('limit')).to.eql('2000');
    });

    it('uses #fude_api_url from the URL hash when present', () => {
      window.location.hash = '#fude_api_url=http://localhost:8000/api/mapwithai/fude';
      const url = _service._tileURL(null, extent);
      expect(url.startsWith('http://localhost:8000/api/mapwithai/fude?')).to.be.true;
      expect(url).to.contain('bbox=137.3%2C36.7%2C137.31%2C36.71');
    });
  });


  describe('#_parseXML', () => {
    it('parses a fude way with its tags and service metadata', async () => {
      const results = await parseXML(parse(PADDY_XML));
      const way = results.find(e => e.type === 'way');
      expect(way).to.exist;
      expect(way.id).to.eql('w-10000000000001');
      expect(way.tags).to.eql({
        landuse: 'farmland',
        farmland: 'paddy',
        crop: 'rice',
        'fude:polygon_uuid': '00000000-0000-0000-0000-000000000001',
        'fude:issue_year': '2026'
      });
      expect(way.__service__).to.eql('fude');
      expect(way.__datasetid__).to.eql('fudeJapan');
      expect(way.__fbid__).to.eql(way.id);
      expect(way.isClosed()).to.be.true;
      expect(results.filter(e => e.type === 'node')).to.have.length(4);
    });

    it('keeps only one copy of a fude that arrives in two tiles', async () => {
      const first = await parseXML(parse(PADDY_XML));
      const second = await parseXML(parse(PADDY_XML));
      expect(first.some(e => e.type === 'way')).to.be.true;
      expect(second.some(e => e.type === 'way')).to.be.false;
    });
  });


  describe('#loadTiles', () => {
    it('does not mark a tile loaded when the endpoint fails', async () => {
      const origError = console.error;   // eslint-disable-line no-console
      console.error = () => {};          // eslint-disable-line no-console
      window.fetch = () => Promise.resolve(new Response('boom', { status: 500, statusText: 'Server Error' }));
      try {
        _service.loadTiles('fudeJapan');
        await flush();
      } finally {
        console.error = origError;       // eslint-disable-line no-console, require-atomic-updates
      }
      expect(_service._datasets.fudeJapan.cache.loaded.size).to.eql(0);
    });

    it('warns once when the endpoint says the response was truncated', async () => {
      let warnCount = 0;
      console.warn = () => { warnCount++; };   // eslint-disable-line no-console
      window.fetch = () => Promise.resolve(new Response(PADDY_XML, {
        status: 200,
        headers: { 'Content-Type': 'application/xml', 'X-Fude-Truncated': 'true' }
      }));

      _service.loadTiles('fudeJapan');
      await flush();

      const ds = _service._datasets.fudeJapan;
      expect(ds.cache.loaded.size).to.be.above(1);   // 2 タイル以上が返っている
      expect(warnCount).to.eql(1);
      expect(_service.graph('fudeJapan').hasEntity('w-10000000000001')).to.exist;
    });
  });


  describe('#getData', () => {
    it('returns fude ways in the visible extent', async () => {
      const results = await parseXML(parse(PADDY_XML));
      const ds = _service._datasets.fudeJapan;
      ds.graph.rebase(results, [ds.graph], true);
      ds.tree.rebase(results, true);

      // 筆の座標が画面の中央に来るようにする
      centerOnFude();
      markTilesLoaded();

      const ways = _service.getData('fudeJapan').filter(e => e.type === 'way');
      expect(ways).to.have.length(1);
      expect(ways[0].id).to.eql('w-10000000000001');
    });
  });


  describe('既存の農地との重なり', () => {
    // 筆 (PADDY_XML) は経度 137.3090-137.3095、緯度 36.7320-36.7324 の長方形
    const FUDE_ID = 'w-10000000000001';

    // 農地の way を graph に足す。bounds は [minLon, minLat, maxLon, maxLat]
    function addFarmWay(graph, wayID, bounds, tags) {
      const [x0, y0, x1, y1] = bounds;
      const locs = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      const nodeIDs = locs.map((loc, i) => `${wayID}-n${i}`);
      locs.forEach((loc, i) => { graph = graph.replace(Rapid.osmNode({ id: nodeIDs[i], loc: loc })); });
      const way = Rapid.osmWay({ id: wayID, nodes: [...nodeIDs, nodeIDs[0]], tags: tags ?? { landuse: 'farmland' } });
      return { graph: graph.replace(way), way };
    }

    const COVERS_FUDE = [137.3088, 36.7319, 137.3097, 36.7325];   // 筆を全部覆う小さな面（比 2.7）
    const BIG = [137.30, 36.72, 137.32, 36.74];                    // 筆よりずっと大きな面
    const LEFT_30 = [137.3090, 36.7320, 137.30915, 36.7324];       // 筆の左 30% だけの小さな面

    function loadFude() {
      return parseXML(parse(PADDY_XML)).then(results => {
        const ds = _service._datasets.fudeJapan;
        ds.graph.rebase(results, [ds.graph], true);
        ds.tree.rebase(results, true);
        centerOnFude();
      });
    }

    function setOsm(graph, entities) {
      const editor = _service.context.systems.editor;
      editor._graph = graph;
      editor._entities = entities;
    }

    function fudeWays() {
      return _service.getData('fudeJapan').filter(e => e.type === 'way');
    }

    beforeEach(async () => {
      await _service.startAsync();
      await loadFude();
      markTilesLoaded();
    });


    it('区画ほどの農地と重なる筆を getData から外す', () => {
      const { graph, way } = addFarmWay(new Rapid.Graph(), 'w1', COVERS_FUDE);
      setOsm(graph, [way]);
      expect(fudeWays()).to.have.length(0);
      expect(_service.overlapOf(FUDE_ID)).to.eql('hidden');
    });

    it('外した筆のノードは残す', () => {
      const { graph, way } = addFarmWay(new Rapid.Graph(), 'w1', COVERS_FUDE);
      setOsm(graph, [way]);
      const entities = _service.getData('fudeJapan');
      expect(entities.filter(e => e.type === 'node')).to.have.length(4);
    });

    it('大きな農地の中の筆は残し、overlapOf が large を返す', () => {
      const { graph, way } = addFarmWay(new Rapid.Graph(), 'w1', BIG);
      setOsm(graph, [way]);
      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('large');
    });

    it('農地が無ければ none、少しだけ重なれば partial を返し、どちらも残す', () => {
      setOsm(new Rapid.Graph(), []);
      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('none');

      const { graph, way } = addFarmWay(new Rapid.Graph(), 'w1', LEFT_30);
      setOsm(graph, [way]);
      _service._invalidateOverlapCache();
      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('partial');
    });

    it('まだ判定していない筆では overlapOf が undefined を返す', () => {
      expect(_service.overlapOf(FUDE_ID)).to.be.undefined;
    });

    it('OSM のタイルが読み込まれていない筆は出さず、結果を覚えない', () => {
      _service.context.services.osm._tileCache.loaded.clear();
      setOsm(new Rapid.Graph(), []);
      expect(fudeWays()).to.have.length(0);
      expect(_service.overlapOf(FUDE_ID)).to.be.undefined;

      markTilesLoaded();
      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('none');
    });

    it('OSM のレイヤーが消えていれば全部の筆を出し、overlapOf が unknown を返す', () => {
      const { graph, way } = addFarmWay(new Rapid.Graph(), 'w1', COVERS_FUDE);
      setOsm(graph, [way]);
      _service.context.services.osm._tileCache.loaded.clear();
      _service.context.layers.set('osm', { enabled: false });

      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('unknown');

      // レイヤーを戻したら、判定し直す
      _service.context.layers.set('osm', { enabled: true });
      markTilesLoaded();
      expect(fudeWays()).to.have.length(0);
      expect(_service.overlapOf(FUDE_ID)).to.eql('hidden');
    });

    it('relation の外環のメンバーの way を二重に数えない', () => {
      // 筆の左 30% の way と、同じ形の relation。二重に数えると 0.6 で hidden になる
      let { graph, way } = addFarmWay(new Rapid.Graph(), 'w1', LEFT_30);
      const rel = Rapid.osmRelation({
        id: 'r1',
        tags: { type: 'multipolygon', landuse: 'farmland' },
        members: [{ id: way.id, type: 'way', role: 'outer' }]
      });
      graph = graph.replace(rel);
      setOsm(graph, [way, rel]);

      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('partial');
    });

    it('relation の穴は面から差し引く', () => {
      // 筆を全部覆う外環に、筆の位置の穴を開ける。覆う割合は 0 になる
      let r = addFarmWay(new Rapid.Graph(), 'w1', COVERS_FUDE, {});
      r = addFarmWay(r.graph, 'w2', [137.3089, 36.73195, 137.30965, 36.73245], {});
      const rel = Rapid.osmRelation({
        id: 'r1',
        tags: { type: 'multipolygon', landuse: 'farmland' },
        members: [{ id: 'w1', type: 'way', role: 'outer' }, { id: 'w2', type: 'way', role: 'inner' }]
      });
      setOsm(r.graph.replace(rel), [rel]);

      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('none');
    });

    it('メンバーが欠けた relation で例外を出さない', () => {
      const rel = Rapid.osmRelation({
        id: 'r1',
        tags: { type: 'multipolygon', landuse: 'farmland' },
        members: [{ id: 'w-missing', type: 'way', role: 'outer' }]
      });
      setOsm(new Rapid.Graph().replace(rel), [rel]);

      expect(() => _service.getData('fudeJapan')).to.not.throw();
      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('none');
    });

    it('relation は外環ごとに判定する', () => {
      // 区画ほどの外環が 2 つ。面積を合わせると比 5.4 で large になるが、筆を覆う外環だけで見れば hidden
      let r = addFarmWay(new Rapid.Graph(), 'w1', COVERS_FUDE, {});
      r = addFarmWay(r.graph, 'w2', [137.3100, 36.7319, 137.3109, 36.7325], {});
      const rel = Rapid.osmRelation({
        id: 'r1',
        tags: { type: 'multipolygon', landuse: 'farmland' },
        members: [{ id: 'w1', type: 'way', role: 'outer' }, { id: 'w2', type: 'way', role: 'outer' }]
      });
      setOsm(r.graph.replace(rel), [rel]);

      expect(fudeWays()).to.have.length(0);
      expect(_service.overlapOf(FUDE_ID)).to.eql('hidden');
    });

    // 開いた way を足す。locs の点を順に結ぶ
    function addOpenWay(graph, wayID, locs, nodeIDs) {
      locs.forEach((loc, i) => { graph = graph.replace(Rapid.osmNode({ id: nodeIDs[i], loc: loc })); });
      const way = Rapid.osmWay({ id: wayID, nodes: nodeIDs, tags: {} });
      return { graph: graph.replace(way), way };
    }

    it('メンバーが欠けた relation では、読み込んだ way で閉じない外環を使わない', () => {
      // 筆を覆う長方形の外環を 2 本に分け、3 辺の way だけを読み込む。無理に閉じると筆を全部覆う
      const [x0, y0, x1, y1] = COVERS_FUDE;
      const { graph, way } = addOpenWay(new Rapid.Graph(), 'w1',
        [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], ['n0', 'n1', 'n2', 'n3']);
      const rel = Rapid.osmRelation({
        id: 'r1',
        tags: { type: 'multipolygon', landuse: 'farmland' },
        members: [{ id: 'w1', type: 'way', role: 'outer' }, { id: 'w-missing', type: 'way', role: 'outer' }]
      });
      setOsm(graph.replace(rel), [way, rel]);

      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('none');
    });

    it('メンバーが欠けた relation では、外環の無い穴を農地として数えない', () => {
      const r = addFarmWay(new Rapid.Graph(), 'w2', COVERS_FUDE, {});
      const rel = Rapid.osmRelation({
        id: 'r1',
        tags: { type: 'multipolygon', landuse: 'farmland' },
        members: [{ id: 'w-missing', type: 'way', role: 'outer' }, { id: 'w2', type: 'way', role: 'inner' }]
      });
      setOsm(r.graph.replace(rel), [r.way, rel]);

      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('none');
    });

    it('メンバーが欠けた relation でも、読み込んだ way で閉じる外環とその穴は使う', () => {
      // 筆を覆う閉じた外環に、筆の位置の穴。もう 1 つの外環は欠けている
      let r = addFarmWay(new Rapid.Graph(), 'w1', COVERS_FUDE, {});
      r = addFarmWay(r.graph, 'w2', [137.3089, 36.73195, 137.30965, 36.73245], {});
      const rel = Rapid.osmRelation({
        id: 'r1',
        tags: { type: 'multipolygon', landuse: 'farmland' },
        members: [
          { id: 'w1', type: 'way', role: 'outer' },
          { id: 'w-missing', type: 'way', role: 'outer' },
          { id: 'w2', type: 'way', role: 'inner' }
        ]
      });
      setOsm(r.graph.replace(rel), [rel]);
      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('none');   // 穴が筆を抜く

      // 穴が無ければ、閉じた外環で hidden になる
      const rel2 = Rapid.osmRelation({
        id: 'r2',
        tags: { type: 'multipolygon', landuse: 'farmland' },
        members: [{ id: 'w1', type: 'way', role: 'outer' }, { id: 'w-missing', type: 'way', role: 'outer' }]
      });
      setOsm(r.graph.replace(rel2), [rel2]);
      _service._invalidateOverlapCache();
      expect(fudeWays()).to.have.length(0);
      expect(_service.overlapOf(FUDE_ID)).to.eql('hidden');
    });

    it('面を作らなかった relation の外環の way は、way として数える', () => {
      // 農地のタグの付いた閉じた way w1 が、欠けた relation の外環のメンバーになっている。
      // w1 の端に開いた way w3 がつながるので、読み込んだ way では閉じた外環ができない
      let r = addFarmWay(new Rapid.Graph(), 'w1', COVERS_FUDE);
      const start = r.graph.entity('w1-n0').loc;
      r = addOpenWay(r.graph, 'w3', [start, [137.3080, 36.7310]], ['w1-n0', 'n9']);
      const rel = Rapid.osmRelation({
        id: 'r1',
        tags: { type: 'multipolygon', landuse: 'farmland' },
        members: [
          { id: 'w1', type: 'way', role: 'outer' },
          { id: 'w3', type: 'way', role: 'outer' },
          { id: 'w-missing', type: 'way', role: 'outer' }
        ]
      });
      const w1 = r.graph.entity('w1');
      setOsm(r.graph.replace(rel), [w1, r.way, rel]);

      expect(fudeWays()).to.have.length(0);
      expect(_service.overlapOf(FUDE_ID)).to.eql('hidden');
    });

    it('農地以外のタグの面は材料にしない', () => {
      const { graph, way } = addFarmWay(new Rapid.Graph(), 'w1', COVERS_FUDE, { landuse: 'residential' });
      setOsm(graph, [way]);
      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('none');
    });

    it('農地を含む編集のあとに判定をやり直す', () => {
      setOsm(new Rapid.Graph(), []);
      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('none');

      const { graph, way } = addFarmWay(new Rapid.Graph(), 'w1', COVERS_FUDE);
      setOsm(graph, [way]);
      const difference = {
        changes: new Map([[way.id, { base: undefined, head: way }]]),
        complete: () => new Map()
      };
      _service.context.systems.editor.emit('stablechange', difference);

      expect(fudeWays()).to.have.length(0);
      expect(_service.overlapOf(FUDE_ID)).to.eql('hidden');
    });

    it('OSM のデータの取り込み (merge) のあとに判定をやり直す', () => {
      setOsm(new Rapid.Graph(), []);
      expect(fudeWays()).to.have.length(1);

      const { graph, way } = addFarmWay(new Rapid.Graph(), 'w1', COVERS_FUDE);
      setOsm(graph, [way]);
      _service.context.systems.editor.emit('merge');

      expect(fudeWays()).to.have.length(0);
    });

    it('農地を含まない編集では判定の記憶を残す', () => {
      setOsm(new Rapid.Graph(), []);
      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('none');

      const { graph, way } = addFarmWay(new Rapid.Graph(), 'w1', COVERS_FUDE);
      setOsm(graph, [way]);
      const building = Rapid.osmWay({ id: 'w2', tags: { building: 'yes' } });
      const difference = {
        changes: new Map([[building.id, { base: undefined, head: building }]]),
        complete: () => new Map([[building.id, building]])
      };
      _service.context.systems.editor.emit('stablechange', difference);

      // 記憶が残るので、農地が足されていても結果は変わらない
      expect(fudeWays()).to.have.length(1);
      expect(_service.overlapOf(FUDE_ID)).to.eql('none');
    });

    it('resetAsync で判定の記憶を消す', async () => {
      setOsm(new Rapid.Graph(), []);
      _service.getData('fudeJapan');
      expect(_service.overlapOf(FUDE_ID)).to.eql('none');
      await _service.resetAsync();
      expect(_service.overlapOf(FUDE_ID)).to.be.undefined;
    });
  });


  describe('#hasMixedEdits', () => {
    const FUDE_WAY = 'w-10000000000001';
    const FUDE_NODES = ['n-100000000000010000', 'n-100000000000010001', 'n-100000000000010002', 'n-100000000000010003'];
    const FARM_TAGS = { landuse: 'farmland', farmland: 'paddy' };

    // 筆の way と点を作る（受け入れのあとの形。fude: のタグは無い）
    function fudeEntities() {
      const nodes = FUDE_NODES.map((id, i) => Rapid.osmNode({ id: id, loc: [137.309 + (i % 2) * 0.0005, 36.732 + Math.floor(i / 2) * 0.0004] }));
      const way = Rapid.osmWay({ id: FUDE_WAY, nodes: [...FUDE_NODES, FUDE_NODES[0]], tags: FARM_TAGS });
      return [...nodes, way];
    }

    // 既存の OSM のデータ: 農地の面 w1 と道路 w2。点 n2 を両方が共有する
    function osmBase() {
      return new Rapid.Graph([
        Rapid.osmNode({ id: 'n1', loc: [137.30, 36.73] }),
        Rapid.osmNode({ id: 'n2', loc: [137.31, 36.73] }),
        Rapid.osmNode({ id: 'n3', loc: [137.31, 36.74] }),
        Rapid.osmNode({ id: 'n4', loc: [137.32, 36.74] }),
        Rapid.osmWay({ id: 'w1', nodes: ['n1', 'n2', 'n3', 'n1'], tags: { landuse: 'farmland' } }),
        Rapid.osmWay({ id: 'w2', nodes: ['n2', 'n4'], tags: { highway: 'residential' } }),
        Rapid.osmWay({ id: 'w3', nodes: ['n3', 'n4'], tags: { building: 'yes' } })
      ]);
    }

    function setEdits(base, head) {
      const editor = _service.context.systems.editor;
      editor._baseGraph = base;
      editor._graph = head;
      editor._difference = new Rapid.Difference(base, head);
    }

    function addFude(graph) {
      return fudeEntities().reduce((g, e) => g.replace(e), graph);
    }

    it('筆だけの編集では false', () => {
      const base = osmBase();
      setEdits(base, addFude(base));
      expect(_service.hasMixedEdits()).to.be.false;
    });

    it('筆と既存の農地の面の変更だけなら false', () => {
      const base = osmBase();
      let head = addFude(base);
      head = head.replace(base.entity('w1').update({ tags: { landuse: 'meadow' } }));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.false;
    });

    it('筆に新しく足した点（小さな負の ID、タグなし）は false', () => {
      const base = osmBase();
      let head = addFude(base);
      const added = Rapid.osmNode({ id: 'n-1', loc: [137.3092, 36.7319] });
      const way = head.entity(FUDE_WAY);
      head = head.replace(added).replace(way.addNode(added.id, 1));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.false;
    });

    it('筆と建物の編集が混ざれば true', () => {
      const base = osmBase();
      let head = addFude(base);
      head = head.replace(base.entity('w3').update({ tags: { building: 'house' } }));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.true;
    });

    it('筆とタグ付きの点の作成が混ざれば true', () => {
      const base = osmBase();
      let head = addFude(base);
      head = head.replace(Rapid.osmNode({ id: 'n-1', loc: [137.33, 36.75], tags: { amenity: 'bench' } }));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.true;
    });

    it('筆と、親の無いタグなしの点の作成が混ざれば true', () => {
      const base = osmBase();
      let head = addFude(base);
      head = head.replace(Rapid.osmNode({ id: 'n-1', loc: [137.33, 36.75] }));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.true;
    });

    it('農地の面だけに属する点を動かすのは false', () => {
      const base = osmBase();
      let head = addFude(base);
      head = head.replace(base.entity('n1').move([137.301, 36.731]));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.false;
    });

    it('農地と道路が共有する点を動かせば true', () => {
      const base = osmBase();
      let head = addFude(base);
      head = head.replace(base.entity('n2').move([137.311, 36.731]));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.true;
    });

    it('農地の面から点を消すのは false（変更の前のグラフの親を見る）', () => {
      const base = new Rapid.Graph([
        Rapid.osmNode({ id: 'n1', loc: [137.30, 36.73] }),
        Rapid.osmNode({ id: 'n2', loc: [137.31, 36.73] }),
        Rapid.osmNode({ id: 'n3', loc: [137.31, 36.74] }),
        Rapid.osmNode({ id: 'n4', loc: [137.30, 36.74] }),
        Rapid.osmWay({ id: 'w1', nodes: ['n1', 'n2', 'n3', 'n4', 'n1'], tags: { landuse: 'farmland' } })
      ]);
      let head = addFude(base);
      head = head.replace(base.entity('w1').update({ nodes: ['n1', 'n2', 'n4', 'n1'] }));
      head = head.remove(base.entity('n3'));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.false;
    });

    // 農地の multipolygon r1 の外環 w5（タグなし）と、経路の relation r2 のメンバー w6（タグなし）
    function relationBase() {
      return new Rapid.Graph([
        Rapid.osmNode({ id: 'n1', loc: [137.30, 36.73] }),
        Rapid.osmNode({ id: 'n2', loc: [137.31, 36.73] }),
        Rapid.osmNode({ id: 'n3', loc: [137.31, 36.74] }),
        Rapid.osmNode({ id: 'n4', loc: [137.32, 36.74] }),
        Rapid.osmNode({ id: 'n5', loc: [137.33, 36.74] }),
        Rapid.osmWay({ id: 'w5', nodes: ['n1', 'n2', 'n3', 'n1'] }),
        Rapid.osmWay({ id: 'w6', nodes: ['n4', 'n5'] }),
        Rapid.osmRelation({ id: 'r1', tags: { type: 'multipolygon', landuse: 'farmland' }, members: [{ id: 'w5', type: 'way', role: 'outer' }] }),
        Rapid.osmRelation({ id: 'r2', tags: { type: 'route', route: 'hiking' }, members: [{ id: 'w6', type: 'way', role: '' }] })
      ]);
    }

    it('農地の multipolygon の、タグの無い外環の way の変更は false', () => {
      const base = relationBase();
      let head = addFude(base);
      head = head.replace(base.entity('w5').update({ nodes: ['n1', 'n2', 'n3', 'n4', 'n1'] }));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.false;
    });

    it('農地の multipolygon の、タグの無い外環の点を動かしても false', () => {
      const base = relationBase();
      let head = addFude(base);
      head = head.replace(base.entity('n2').move([137.311, 36.731]));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.false;
    });

    it('タグの無い way でも、農地でない relation のメンバーなら true', () => {
      const base = relationBase();
      let head = addFude(base);
      head = head.replace(base.entity('w6').update({ nodes: ['n4', 'n5', 'n3'] }));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.true;
    });

    it('筆を含まない編集では、何が混ざっていても false', () => {
      const base = osmBase();
      let head = base.replace(base.entity('w3').update({ tags: { building: 'house' } }));
      head = head.replace(Rapid.osmNode({ id: 'n-1', loc: [137.33, 36.75], tags: { amenity: 'bench' } }));
      head = head.replace(base.entity('n2').move([137.311, 36.731]));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.false;
    });

    it('小さな負の ID の農地の way の作成は筆とみなさない', () => {
      const base = osmBase();
      let head = base.replace(Rapid.osmWay({ id: 'w-1', nodes: ['n1', 'n3', 'n4', 'n1'], tags: FARM_TAGS }));
      head = head.replace(base.entity('w3').update({ tags: { building: 'house' } }));
      setEdits(base, head);
      expect(_service.hasMixedEdits()).to.be.false;
    });

    it('差分が読めないときは false を返し、例外を出さない', () => {
      const warnings = [];
      console.warn = (...args) => warnings.push(args);   // eslint-disable-line no-console
      const editor = _service.context.systems.editor;
      editor._difference = null;
      expect(_service.hasMixedEdits()).to.be.false;

      editor._difference = { changes: 'broken' };
      expect(() => _service.hasMixedEdits()).not.to.throw();
      expect(_service.hasMixedEdits()).to.be.false;

      editor.difference = () => { throw new Error('boom'); };
      expect(() => _service.hasMixedEdits()).not.to.throw();
      expect(_service.hasMixedEdits()).to.be.false;
      expect(warnings.length).to.be.greaterThan(0);
    });
  });


  describe('#hasFudeEdits', () => {
    const FUDE_WAY = 'w-10000000000001';
    const FUDE_NODES = ['n-100000000000010000', 'n-100000000000010001', 'n-100000000000010002'];

    function fudeEntities() {
      const nodes = FUDE_NODES.map((id, i) => Rapid.osmNode({ id: id, loc: [137.309 + i * 0.0005, 36.732 + (i % 2) * 0.0004] }));
      const way = Rapid.osmWay({ id: FUDE_WAY, nodes: [...FUDE_NODES, FUDE_NODES[0]], tags: { landuse: 'farmland' } });
      return [...nodes, way];
    }

    function setEdits(base, head) {
      const editor = _service.context.systems.editor;
      editor._baseGraph = base;
      editor._graph = head;
      editor._difference = new Rapid.Difference(base, head);
    }

    it('筆の way を作れば true', () => {
      const base = new Rapid.Graph();
      setEdits(base, fudeEntities().reduce((g, e) => g.replace(e), base));
      expect(_service.hasFudeEdits()).to.be.true;
    });

    it('筆を作ってから消せば false', () => {
      const base = new Rapid.Graph();
      const entities = fudeEntities();
      let head = entities.reduce((g, e) => g.replace(e), base);
      head = entities.reduce((g, e) => g.remove(e), head);
      setEdits(base, head);
      expect(_service.hasFudeEdits()).to.be.false;
    });

    it('小さな負の ID の農地の way だけなら false', () => {
      const base = new Rapid.Graph();
      const nodes = ['n-1', 'n-2', 'n-3'].map((id, i) => Rapid.osmNode({ id: id, loc: [137.30 + i * 0.001, 36.73 + (i % 2) * 0.001] }));
      const way = Rapid.osmWay({ id: 'w-1', nodes: ['n-1', 'n-2', 'n-3', 'n-1'], tags: { landuse: 'farmland' } });
      setEdits(base, [...nodes, way].reduce((g, e) => g.replace(e), base));
      expect(_service.hasFudeEdits()).to.be.false;
    });

    it('差分が読めないときは false', () => {
      _service.context.systems.editor._difference = null;
      expect(_service.hasFudeEdits()).to.be.false;
    });
  });

  describe('#resetAsync', () => {
    it('clears the loaded graph', async () => {
      const results = await parseXML(parse(PADDY_XML));
      const ds = _service._datasets.fudeJapan;
      ds.graph.rebase(results, [ds.graph], true);
      ds.tree.rebase(results, true);
      centerOnFude();
      markTilesLoaded();
      expect(_service.getData('fudeJapan')).to.not.be.empty;

      await _service.resetAsync();
      expect(_service.getData('fudeJapan')).to.be.empty;
    });
  });
});
