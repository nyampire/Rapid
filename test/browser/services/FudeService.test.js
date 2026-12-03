describe('FudeService', () => {
  let _service;

  class MockContext {
    constructor() {
      this.systems = {
        l10n: { t: id => id },
        assets: { getFileURL: path => path },
        locations: { blocksAt: () => [] },
        gfx: { deferredRedraw() {}, immediateRedraw() {} }
      };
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

      const ways = _service.getData('fudeJapan').filter(e => e.type === 'way');
      expect(ways).to.have.length(1);
      expect(ways[0].id).to.eql('w-10000000000001');
    });
  });


  describe('#resetAsync', () => {
    it('clears the loaded graph', async () => {
      const results = await parseXML(parse(PADDY_XML));
      const ds = _service._datasets.fudeJapan;
      ds.graph.rebase(results, [ds.graph], true);
      ds.tree.rebase(results, true);
      centerOnFude();
      expect(_service.getData('fudeJapan')).to.not.be.empty;

      await _service.resetAsync();
      expect(_service.getData('fudeJapan')).to.be.empty;
    });
  });
});
