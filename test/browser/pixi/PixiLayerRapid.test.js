describe('PixiLayerRapid', () => {
  // `osmWay#geometry()` calls `isArea()`, which consults `osmAreaKeys`.
  // That map is normally populated by `PresetSystem.init()` at app boot;
  // these mock-based tests never boot a real context, so we seed it here.
  // Same pattern as `test/unit/osm/way.test.js` and
  // `test/browser/validations/mismatched_geometry.js`.
  let _savedAreaKeys;

  before(() => {
    _savedAreaKeys = Rapid.osmAreaKeys;
    Rapid.osmSetAreaKeys({ building: {}, 'building:part': {} });
  });

  after(() => {
    Rapid.osmSetAreaKeys(_savedAreaKeys);
  });

  function makeScene() {
    const gfx = {
      scene: null,
      deferredRedraw() {},
      immediateRedraw() {}
    };
    const context = { services: {}, systems: { gfx: gfx } };
    // `PixiLayerRapid` subscribes to `layerchange` in its constructor
    // (it repaints PLATEAU candidates when the OSM layer is toggled).
    // The real scene is an EventEmitter; this mock records handlers and can
    // replay them via `emit`, following the same shape as
    // `test/browser/ui/UiRapidInspector.js`'s `MockScene`.
    const _handlers = {};
    const scene = {
      gfx: gfx,
      context: context,
      groups: new Map([['basemap', null]]),
      on(type, fn) { (_handlers[type] ??= []).push(fn); return this; },
      emit(type) { for (const fn of _handlers[type] ?? []) fn(); }
    };
    gfx.scene = scene;
    return scene;
  }

  describe('#_plateauRenderables', () => {
    function makeWay(graph, id, coords, tags) {
      let g = graph;
      const nodeIds = [];
      for (let i = 0; i < coords.length; i++) {
        const nodeId = id + '-n' + i;
        nodeIds.push(nodeId);
        g = g.replace(Rapid.osmNode({ id: nodeId, loc: coords[i] }));
      }
      nodeIds.push(nodeIds[0]);
      const way = Rapid.osmWay({ id, nodes: nodeIds, tags: tags || {} });
      g = g.replace(way);
      return { graph: g, way };
    }

    // memberTags defaults to untagged, matching real data: importer-produced
    // member ways of a courtyard relation carry no tags of their own.
    function makeCourtyard(graph, memberTags) {
      let g = graph;
      const o = makeWay(g, 'w_outer', [[0,0], [1,0], [1,1], [0,1]], memberTags);
      g = o.graph;
      const i = makeWay(g, 'w_inner', [[0.4,0.4], [0.6,0.4], [0.6,0.6], [0.4,0.6]], memberTags);
      g = i.graph;
      const relation = Rapid.osmRelation({
        id: 'r_mp',
        tags: { type: 'multipolygon', building: 'yes' },
        members: [
          { id: 'w_outer', type: 'way', role: 'outer' },
          { id: 'w_inner', type: 'way', role: 'inner' }
        ]
      });
      g = g.replace(relation);
      return { graph: g, outer: o.way, inner: i.way, relation };
    }

    it('renders a courtyard relation as one polygon', () => {
      const mp = makeCourtyard(new Rapid.Graph());
      const layer = new Rapid.PixiLayerRapid(makeScene(), 'rapid');
      const out = layer._plateauRenderables(
        [mp.outer, mp.inner, mp.relation], mp.graph
      );
      const ids = out.polygons.map(e => e.id);
      expect(ids).to.include('r_mp');
    });

    it('does not also render the member ways of a courtyard relation', () => {
      // Member ways here must carry an area-suggesting tag (unlike every other
      // fixture in this file). If they were left untagged, `osmWay#geometry()`
      // would already return 'line' for them (isArea() needs
      // tagSuggestingArea() !== null — see modules/osm/way.js), so
      // `_plateauRenderables` would skip them for being non-area regardless of
      // whether the member-way exclusion guard exists. That would make this
      // assertion pass even with the guard deleted, proving nothing. Tagging
      // the member ways as `building: 'yes'` makes them area-geometry ways
      // that only the guard keeps out, so the test actually exercises it.
      const mp = makeCourtyard(new Rapid.Graph(), { building: 'yes' });
      const layer = new Rapid.PixiLayerRapid(makeScene(), 'rapid');
      const out = layer._plateauRenderables(
        [mp.outer, mp.inner, mp.relation], mp.graph
      );
      const ids = out.polygons.map(e => e.id);
      expect(ids).to.not.include('w_outer', 'outer が二重に描かれる');
      expect(ids).to.not.include('w_inner', 'inner が単独で描かれる');
    });

    it('still renders a plain building way', () => {
      let g = new Rapid.Graph();
      const b = makeWay(g, 'w_plain', [[10,10], [11,10], [11,11], [10,11]], { building: 'yes' });
      g = b.graph;
      const layer = new Rapid.PixiLayerRapid(makeScene(), 'rapid');
      const out = layer._plateauRenderables([b.way], g);
      expect(out.polygons.map(e => e.id)).to.include('w_plain');
    });

    it('does not render a type=building relation, only its member ways', () => {
      // type=building は outline と parts を個別に描く現在の方式を変えない。
      let g = new Rapid.Graph();
      const o = makeWay(g, 'w_outline', [[20,20], [21,20], [21,21], [20,21]], { building: 'yes' });
      g = o.graph;
      const p = makeWay(g, 'w_part', [[20.2,20.2], [20.8,20.2], [20.8,20.8], [20.2,20.8]], { 'building:part': 'yes' });
      g = p.graph;
      const rel = Rapid.osmRelation({
        id: 'r_b',
        tags: { type: 'building', building: 'yes' },
        members: [
          { id: 'w_outline', type: 'way', role: 'outline' },
          { id: 'w_part', type: 'way', role: 'part' }
        ]
      });
      g = g.replace(rel);
      const layer = new Rapid.PixiLayerRapid(makeScene(), 'rapid');
      const out = layer._plateauRenderables([o.way, p.way, rel], g);
      const ids = out.polygons.map(e => e.id);
      expect(ids).to.include('w_outline');
      expect(ids).to.include('w_part');
      expect(ids).to.not.include('r_b');
    });
  });


  describe('#_fudeRenderables', () => {
    function layer() {
      return new Rapid.PixiLayerRapid(makeScene(), 'rapid');
    }

    function makeFudeWay(id, tags) {
      const nodeIDs = ['a', 'b', 'c', 'd', 'a'].map(n => id + '-' + n);
      return Rapid.osmWay({ id, nodes: nodeIDs, tags: tags || { landuse: 'farmland' } });
    }

    it('renders a closed fude way as a polygon', () => {
      const way = makeFudeWay('w-1');
      const out = layer()._fudeRenderables([way], () => false);
      expect(out.polygons).to.eql([way]);
    });

    it('skips fude ways that were accepted or ignored', () => {
      const way = makeFudeWay('w-1');
      const out = layer()._fudeRenderables([way], e => e.id === 'w-1');
      expect(out.polygons).to.be.empty;
    });

    it('skips open ways', () => {
      const way = Rapid.osmWay({ id: 'w-2', nodes: ['a', 'b', 'c'], tags: { landuse: 'farmland' } });
      const out = layer()._fudeRenderables([way], () => false);
      expect(out.polygons).to.be.empty;
    });

    it('skips nodes', () => {
      const node = Rapid.osmNode({ id: 'n-1', loc: [0, 0] });
      const out = layer()._fudeRenderables([node], () => false);
      expect(out.polygons).to.be.empty;
    });
  });


  describe('fude dataset rendering', () => {
    function setup(zoom, enabled) {
      const scene = makeScene();
      const calls = { loadTiles: 0, polygons: null };
      const way = Rapid.osmWay({ id: 'w-1', nodes: ['a', 'b', 'c', 'a'], tags: { landuse: 'farmland' } });
      scene.context.viewport = { transform: { zoom: zoom } };
      scene.context.systems.rapid = { acceptIDs: new Set(), ignoreIDs: new Set() };
      scene.context.services.fude = {
        started: true,
        startAsync() { return Promise.resolve(); },
        graph() { return new Rapid.Graph(); },
        loadTiles() { calls.loadTiles++; },
        getData() { return [way]; }
      };
      const empty = { getChildByLabel() { return null; }, addChild() {} };
      scene.groups = new Map([['basemap', empty], ['points', empty]]);
      const layer = new Rapid.PixiLayerRapid(scene, 'rapid');
      layer.renderPolygons = (c, ds, g, f, v, z, data) => { calls.polygons = data.polygons; };
      layer.renderLines = () => {};
      layer.renderPoints = () => {};
      const dataset = { id: 'fudeJapan', service: 'fude', added: true, enabled: enabled, conflated: false };
      return { layer, dataset, calls, way };
    }

    it('does not load fude tiles below FUDE_MINZOOM', () => {
      const { layer, dataset, calls } = setup(15.9, true);
      layer.renderDataset(dataset, 1, null, 16);
      expect(calls.loadTiles).to.equal(0);
    });

    it('does not load fude tiles when fudeJapan is not enabled', () => {
      const { layer, dataset, calls } = setup(18, false);
      layer.renderDataset(dataset, 1, null, 18);
      expect(calls.loadTiles).to.equal(0);
    });

    it('loads and renders fude ways at FUDE_MINZOOM', () => {
      const { layer, dataset, calls, way } = setup(Rapid.FUDE_MINZOOM, true);
      layer.renderDataset(dataset, 1, null, 16);
      expect(calls.loadTiles).to.equal(1);
      expect(calls.polygons).to.eql([way]);
    });
  });


  describe('_addBlocked 塗り直しの判定', () => {
    // コンストラクタは `_addBlocked` に直前の可否をキャッシュし、`layerchange` の
    // たびに値が反転したときだけ `dirtyLayer()` を呼ぶ。`layerchange` はどの
    // レイヤーの切り替えでも発生するため、可否が変わらない切り替えでは
    // 塗り方の変わらない他のデータセットまで作り直さないための間引きである。

    // `enabled = true` (コンストラクタが設定する) の setter が
    // `context.services` に載っている各サービスの `startAsync()` を呼ぶため、
    // mock にもそれを生やしておく。
    function mockPlateauService(blocked) {
      return { isAddBlocked: () => blocked, startAsync: () => Promise.resolve() };
    }

    it('dirties the layer on the first change (null → true)', () => {
      const scene = makeScene();
      scene.context.services.plateau = mockPlateauService(true);
      const layer = new Rapid.PixiLayerRapid(scene, 'rapid');

      let calls = 0;
      layer.dirtyLayer = () => { calls++; };
      scene.emit('layerchange');

      expect(calls).to.eql(1);
      expect(layer._addBlocked).to.be.true;
    });

    it('does not dirty the layer when the value stays the same (true → true)', () => {
      const scene = makeScene();
      scene.context.services.plateau = mockPlateauService(true);
      const layer = new Rapid.PixiLayerRapid(scene, 'rapid');
      scene.emit('layerchange');  // null → true, dirties once

      let calls = 0;
      layer.dirtyLayer = () => { calls++; };
      scene.emit('layerchange');  // true → true

      expect(calls).to.eql(0);
    });

    it('dirties the layer again when the value flips back (true → false)', () => {
      const scene = makeScene();
      scene.context.services.plateau = mockPlateauService(true);
      const layer = new Rapid.PixiLayerRapid(scene, 'rapid');
      scene.emit('layerchange');  // null → true

      scene.context.services.plateau.isAddBlocked = () => false;
      let calls = 0;
      layer.dirtyLayer = () => { calls++; };
      scene.emit('layerchange');  // true → false

      expect(calls).to.eql(1);
      expect(layer._addBlocked).to.be.false;
    });
  });

  describe('#_polygonFill', () => {
    function layer() {
      const scene = makeScene();
      scene.context.services.plateau = {
        isAddBlocked: () => false, startAsync: () => Promise.resolve()
      };
      return new Rapid.PixiLayerRapid(scene, 'rapid');
    }

    it('fills a building without a warning plainly', () => {
      const fill = layer()._polygonFill(0xD500F9, false, { tags: {} });
      expect(fill.pattern).to.be.undefined;
    });

    it('fills a building with a height warning with dots', () => {
      const fill = layer()._polygonFill(0xD500F9, false, { heightWarnings: ['needle'] });
      expect(fill.pattern).to.eql('dots');
    });

    it('prefers the construction stripes while adding is blocked', () => {
      const fill = layer()._polygonFill(0xD500F9, true, { heightWarnings: ['needle'] });
      expect(fill.pattern).to.eql('construction');
    });
  });
});
