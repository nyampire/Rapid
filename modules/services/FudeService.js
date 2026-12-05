import { Extent, Tiler, geomPolygonContainsPolygon, geomPolygonIntersectsPolygon } from '@rapid-sdk/math';
import { utilStringQs } from '@rapid-sdk/util';

import { AbstractSystem } from '../core/AbstractSystem.js';
import { Graph, Tree, RapidDataset } from '../core/lib/index.js';
import { osmEntity, osmJoinWays, osmNode, osmWay } from '../osm/index.js';
import { utilFetchResponse, utilFudeIsFarmland, utilFudeFarmland, utilFudeClassify } from '../util/index.js';


const FUDE_API_URL = 'https://rapid.nyampire.info/api/mapwithai/fude';  // Production: nyampire/rapid_plateau_api

// ズーム 16 のタイルは約 0.0055 度四方で、窓口の bbox の制限 (0.02 度) に収まる。
const TILEZOOM = 16;

// 窓口に求める筆の最大数。窓口の既定値と同じ。
const FUDE_LIMIT = 2000;

/**
 * 筆を表示し始めるズーム。値は試行の地域で決め直す。
 * 比べるのは `context.viewport.transform.zoom` である。
 * `PLATEAU_BUILDINGS_MINZOOM` と同じく、緯度の補正でずれないためである。
 */
export const FUDE_MINZOOM = 16;

const MAX_MERCATOR_LAT = 85.0511287798066;

// 1 枚の筆を覆うタイルの数の上限。これを超えるのは筆としてありえない大きさで、
// 座標が壊れている。待っても状態が変わらないので、隠さずに判定へ進める。
const MAX_TILES_PER_FUDE = 64;

/**
 * 筆の way の OSM の ID の範囲。窓口の way の ID は `-(10^13)` 以下である。
 * 窓口 (nyampire/rapid_plateau_api) の `FUDE_WAY_ID_OFFSET` と同じ値。
 */
export const FUDE_WAY_ID_OFFSET = 10 ** 13;


/**
 * `FudeService`
 * Connects to the Fude Polygon (筆ポリゴン, farmland parcel) API
 * (nyampire/rapid_plateau_api).
 *
 * Datums it emits carry `__service__ = 'fude'`.
 *
 * Events available:
 *   `loadedData`
 */
export class FudeService extends AbstractSystem {

  /**
   * @constructor
   * @param  `context`  Global shared application context
   */
  constructor(context) {
    super(context);
    this.id = 'fude';

    this._tiler = new Tiler().zoomRange(TILEZOOM);
    this._datasets = {};
    this._deferred = new Set();

    // 上限で切られた応答の警告は、サービスごとに 1 回だけ出す。
    this._truncationWarned = false;

    // 重なりの判定の結果。Map(筆の way の id -> 'hidden'|'large'|'partial'|'none'|'unknown')
    this._overlap = new Map();
    // 直前の判定のとき、OSM のレイヤーが消えていたか。切り替わったら記憶を消す。
    this._osmWasOff = false;
  }


  /**
   * initAsync
   */
  initAsync() {
    return this.resetAsync();
  }


  /**
   * startAsync
   */
  startAsync() {
    if (this._started) return Promise.resolve();
    this._started = true;

    // OSM のデータが入ったときと、農地を含む編集が確定したときに、判定をやり直す。
    const editor = this.context.systems.editor;
    if (editor) {
      editor.on('merge', () => this._invalidateOverlapCache());
      editor.on('stablechange', difference => {
        if (!this._differenceTouchesFarmland(difference)) return;
        this._invalidateOverlapCache();
      });
    }

    return Promise.resolve();
  }


  /**
   * resetAsync
   */
  resetAsync() {
    this._overlap.clear();

    for (const handle of this._deferred) {
      window.cancelIdleCallback(handle);
      this._deferred.delete(handle);
    }

    for (const ds of Object.values(this._datasets)) {
      if (ds.cache?.inflight) {
        Object.values(ds.cache.inflight).forEach(controller => this._abortRequest(controller));
      }
      ds.lastv = null;
      ds.graph = new Graph();
      ds.tree = new Tree(ds.graph);
      ds.cache = {
        inflight: {},
        loaded: new Set(),           // Set(tileID)
        seen: new Set()              // Set(entityID)
      };
    }

    return Promise.resolve();
  }


  /**
   * getAvailableDatasets
   * @return {Array<RapidDataset>}
   */
  getAvailableDatasets() {
    const fudeJapan = new RapidDataset(this.context, {
      id: 'fudeJapan',
      conflated: false,
      service: 'fude',
      hidden: true,       // 試行の間は層の一覧に出さない
      // 試行の間は 'japan' だけにする。公開するときに 'farmland' (と rapid_menu.category.farmland の訳) を足す。
      // 隠したデータセットのカテゴリーもカタログの絞り込みに出るため。
      categories: new Set(['japan']),
      dataUsed: ['MAFF Fude Polygon'],
      itemUrl: 'https://opendata.fude.maff.go.jp/',
      color: '#ffd54f',
      labelStringID: 'rapid_menu.fudeJapan.label',
      descriptionStringID: 'rapid_menu.fudeJapan.description'
    });

    return [fudeJapan];
  }


  /**
   * loadTiles
   * Schedule any data requests needed to cover the current map view
   * @param   {string}  datasetID
   */
  loadTiles(datasetID) {
    if (this._paused) return;

    let ds = this._datasets[datasetID];

    if (!ds) {
      const graph = new Graph();
      ds = {
        id: datasetID,
        graph: graph,
        tree: new Tree(graph),
        cache: {
          inflight: {},
          loaded: new Set(),
          seen: new Set()
        },
        lastv: null
      };
      this._datasets[datasetID] = ds;
    }

    const { graph, tree, cache } = ds;
    const locations = this.context.systems.locations;

    const viewport = this.context.viewport;
    if (ds.lastv === viewport.v) return;
    ds.lastv = viewport.v;

    const tiles = this._tiler.getTiles(viewport).tiles;

    for (const k of Object.keys(cache.inflight)) {
      const wanted = tiles.find(tile => tile.id === k);
      if (!wanted) {
        this._abortRequest(cache.inflight[k]);
        delete cache.inflight[k];
      }
    }

    for (const tile of tiles) {
      if (cache.loaded.has(tile.id) || cache.inflight[tile.id]) continue;

      const corners = tile.wgs84Extent.polygon().slice(0, 4);
      const tileBlocked = corners.every(loc => locations.blocksAt(loc).length);
      if (tileBlocked) {
        cache.loaded.add(tile.id);
        continue;
      }

      const resource = this._tileURL(ds, tile.wgs84Extent);
      const controller = new AbortController();
      fetch(resource, { signal: controller.signal })
        .then(response => {
          // utilFetchResponse が本文を読み切るので、ヘッダは先に読む。
          if (response.ok && response.headers.get('X-Fude-Truncated') === 'true') {
            this._warnTruncated();
          }
          return utilFetchResponse(response);
        })
        .then(xml => {
          delete cache.inflight[tile.id];
          if (!xml) return;
          this._parseXML(ds, xml, tile, (err, result) => {
            if (err) return;

            graph.rebase(result, [graph], true);
            tree.rebase(result, true);

            cache.loaded.add(tile.id);

            const gfx = this.context.systems.gfx;
            gfx.deferredRedraw();
            this.emit('loadedData');
          });
        })
        .catch(e => {
          delete cache.inflight[tile.id];
          if (e.name === 'AbortError') return;
          console.error(e);  // eslint-disable-line no-console
        });

      cache.inflight[tile.id] = controller;
    }
  }


  /**
   * getData
   * Get already-loaded entities that appear in the current map view
   * @param   {string} datasetID
   * @return  {Array}  osmEntity[]
   */
  getData(datasetID) {
    const ds = this._datasets[datasetID];
    if (!ds || !ds.tree || !ds.graph) return [];

    const extent = this.context.viewport.visibleExtent();
    const entities = ds.tree.intersects(extent, ds.graph);
    return this._applyOverlap(entities, ds.graph);
  }


  /**
   * overlapOf
   * 直前の `getData()` で決めた、筆と既存の農地の重なりの種類を返す。
   * @param   {string}  entityID  筆の way の id
   * @return  {'hidden'|'large'|'partial'|'none'|'unknown'|undefined}  まだ判定していない筆では undefined
   */
  overlapOf(entityID) {
    return this._overlap.get(entityID);
  }


  /**
   * _applyOverlap
   * 既存の OSM の農地と重なる筆を外し、判定の結果を覚える。
   *
   * - OSM のレイヤーが消えているときは判定の材料が無い。全部の筆を出し、結果を 'unknown' とする。
   *   筆を見るだけの使い方を止めないためである。
   * - 筆を覆う OSM のタイルが読み込まれていないときは、その筆を出さない。
   *   読み込みの前に出すと、あとで隠れる筆が一瞬見えるため。
   * - 閉じていない way は描かれないので、判定せずに残す。
   * - ノードは外さない。
   *
   * @param   {Array}  entities
   * @param   {Graph}  fudeGraph
   * @return  {Array}  絞り込んだ entities
   */
  _applyOverlap(entities, fudeGraph) {
    const off = this._osmLayerOff();
    if (off !== this._osmWasOff) {
      this._osmWasOff = off;
      this._invalidateOverlapCache();
    }

    const closedWays = entities.filter(e => e.type === 'way' && e.isClosed());

    if (off) {
      for (const way of closedWays) this._overlap.set(way.id, 'unknown');
      return entities;
    }

    const osmGraph = this.context.systems.editor?.staging?.graph;
    if (!osmGraph) {
      for (const way of closedWays) this._overlap.set(way.id, 'unknown');
      return entities;
    }

    // 取得済みの一覧は OsmService の持ち物で、上流を取り込んだときに形が変わりうる。
    // 読めないときは、全部の筆を判定に進める。
    const loaded = this.context.services?.osm?._tileCache?.loaded;
    const tilesKnown = (loaded instanceof Set);

    const hide = new Set();
    const pending = [];   // 判定する筆

    for (const way of closedWays) {
      if (this._overlap.has(way.id)) continue;

      if (tilesKnown) {
        let ids = null;
        try {
          ids = this._osmTileIDsCovering(way.extent(fudeGraph));
        } catch (e) {
          ids = null;   // メンバーの node が graph に無い way など
        }
        if (ids && !ids.every(id => loaded.has(id))) {
          hide.add(way.id);   // 材料がそろっていない。結果は覚えない
          continue;
        }
      }
      pending.push(way);
    }

    if (pending.length) {
      // 判定する筆の範囲に入る農地を、1 回だけ集める。
      let extent = null;
      for (const way of pending) {
        try {
          const e = way.extent(fudeGraph);
          extent = extent ? extent.extend(e) : new Extent(e.min, e.max);
        } catch (err) {
          // 範囲が取れない筆は、範囲に足さない
        }
      }
      const farmlands = extent ? this._farmlandsInView(extent, osmGraph) : [];

      for (const way of pending) {
        let result = 'none';
        try {
          const ring = way.nodes.map(nodeID => fudeGraph.entity(nodeID).loc);
          if (ring.length >= 4) result = utilFudeClassify(ring, farmlands);
        } catch (err) {
          result = 'none';   // node が足りない筆は、隠す根拠が無い
        }
        this._overlap.set(way.id, result);
      }
    }

    return entities.filter(entity => {
      if (entity.type !== 'way') return true;
      if (hide.has(entity.id)) return false;
      return this._overlap.get(entity.id) !== 'hidden';
    });
  }


  /**
   * _farmlandsInView
   * 範囲（判定する筆を覆う範囲）にある既存の OSM の農地を集める。
   *
   * 農地は 2 通りで届く。
   * 単純な農地はタグの付いた閉じた way で、穴のある農地は type=multipolygon の relation である。
   * relation の外環のメンバーの way は、relation の形に含まれるので way としては集めない。
   * 二重に数えると、覆う割合が実際より大きくなる。
   * ただし、面を 1 つも作らなかった relation の外環の way は、way として集める。
   * relation は外環ごとに面を作り、穴は面から差し引く。
   * メンバーの一部しか読み込まれていない relation は `_partialMultipolygon` で形を作る。
   *
   * @param   {Extent}  extent
   * @param   {Graph}   osmGraph
   * @return  {Array}
   */
  _farmlandsInView(extent, osmGraph) {
    const entities = this.context.systems.editor.intersects(extent);
    const farmlands = [];
    const outerWayIDs = new Set();

    const isRing = ring => Array.isArray(ring) && ring.length >= 4 &&
      ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];

    for (const entity of entities) {
      if (entity.type !== 'relation') continue;
      if (entity.tags?.type !== 'multipolygon') continue;
      if (!utilFudeIsFarmland(entity.tags)) continue;

      let polygons = [];
      try {
        const raw = entity.isComplete(osmGraph) ? entity.multipolygon(osmGraph) : this._partialMultipolygon(entity, osmGraph);
        polygons = raw
          .map(rings => rings.filter(isRing))
          .filter(rings => rings.length && isRing(rings[0]));
      } catch (e) {
        polygons = [];   // node が欠けた relation
      }

      // 外環ごとに面を作る。外環を合わせた面積で比べると、区画ほどの外環を束ねた relation が大きな農地に見えるため
      let produced = false;
      for (let i = 0; i < polygons.length; i++) {
        const farmland = utilFudeFarmland(`${entity.id}#${i}`, [polygons[i]]);
        if (farmland) {
          farmlands.push(farmland);
          produced = true;
        }
      }

      // 面を作らなかった relation の外環の way は、way として数える。外すと、どちらでも数えられない
      if (produced) {
        for (const m of entity.members ?? []) {
          if (m.type === 'way' && (m.role || 'outer') === 'outer') outerWayIDs.add(m.id);
        }
      }
    }

    // relation を先に見て outerWayIDs を決めてから、way を集める
    for (const entity of entities) {
      if (entity.type !== 'way') continue;
      if (!utilFudeIsFarmland(entity.tags)) continue;
      if (outerWayIDs.has(entity.id)) continue;

      let ring = null;
      try {
        if (entity.isClosed()) ring = entity.nodes.map(nodeID => osmGraph.entity(nodeID).loc);
      } catch (e) {
        ring = null;
      }
      if (!isRing(ring)) continue;

      const farmland = utilFudeFarmland(entity.id, [[ring]]);
      if (farmland) farmlands.push(farmland);
    }

    return farmlands;
  }


  /**
   * _partialMultipolygon
   * メンバーの一部しか読み込まれていない multipolygon の形を、読み込んだ way だけで作る。
   * `osmRelation.multipolygon()` は、閉じない外環を無理に閉じ、外環の無い穴を外環として返す。
   * そのまま使うと、弦で切った形や、穴（集落や池など）を農地として数えてしまう。
   * ここでは、つないだ way の始まりと終わりが同じ node の外環だけを使う。
   * 穴も閉じたものだけを使い、入る外環が無い穴は捨てる。
   *
   * @param   {osmRelation}  relation
   * @param   {Graph}        osmGraph
   * @return  {Array}  `multipolygon()` と同じ形の `[[外環, 穴, ...], ...]`
   */
  _partialMultipolygon(relation, osmGraph) {
    const members = relation.members ?? [];
    const closedRings = sequences => sequences
      .filter(seq => {
        const nodes = seq.nodes;
        return nodes.length >= 4 && nodes[0].id === nodes[nodes.length - 1].id;
      })
      .map(seq => seq.nodes.map(node => node.loc));

    const outers = closedRings(osmJoinWays(members.filter(m => (m.role || 'outer') === 'outer'), osmGraph));
    const inners = closedRings(osmJoinWays(members.filter(m => m.role === 'inner'), osmGraph));

    const result = outers.map(outer => [outer]);
    for (const inner of inners) {
      let o = outers.findIndex(outer => geomPolygonContainsPolygon(outer, inner));
      if (o === -1) o = outers.findIndex(outer => geomPolygonIntersectsPolygon(outer, inner, false));
      if (o !== -1) result[o].push(inner);
    }
    return result;
  }


  /**
   * _osmLayerOff
   * OSM のレイヤーが消えているかどうか。
   * レイヤーを消すと、編集システムの中に OSM のデータが入らない。
   * 重なりを確かめる材料が無いので、判定せずに筆を出す。
   * @return {boolean}  レイヤーが消えていれば true
   */
  _osmLayerOff() {
    const layer = this.context.systems.gfx?.scene?.layers?.get('osm');
    return !!(layer && layer.enabled === false);
  }


  /**
   * _osmTileXYAt
   * 緯度経度からズーム `TILEZOOM` のタイル番号を求める。標準の Web Mercator の XYZ と同じ。
   * @param   {Array}  loc  [lon, lat]
   * @return  {Array}  [x, y]
   */
  _osmTileXYAt(loc) {
    const n = Math.pow(2, TILEZOOM);
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    const lon = clamp(loc[0], -180, 180);
    const lat = clamp(loc[1], -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
    const latRad = lat * Math.PI / 180;

    const x = clamp(Math.floor((lon + 180) / 360 * n), 0, n - 1);
    const mercY = Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI;
    const y = clamp(Math.floor((1 - mercY) / 2 * n), 0, n - 1);

    return [x, y];
  }


  /**
   * _osmTileIDsCovering
   * 範囲を覆うズーム 16 のタイルの id を全部返す。
   * 枚数が `MAX_TILES_PER_FUDE` を超えるときと数えられないときは null を返す。
   * @param   {Extent}  extent
   * @return  {Array?}
   */
  _osmTileIDsCovering(extent) {
    const [minLon, minLat] = extent.min;
    const [maxLon, maxLat] = extent.max;

    const [xMin, yMin] = this._osmTileXYAt([minLon, maxLat]);   // 北西の角
    const [xMax, yMax] = this._osmTileXYAt([maxLon, minLat]);   // 南東の角

    const count = (xMax - xMin + 1) * (yMax - yMin + 1);
    if (!Number.isFinite(count) || count > MAX_TILES_PER_FUDE) return null;

    const ids = [];
    for (let y = yMin; y <= yMax; y++) {
      for (let x = xMin; x <= xMax; x++) {
        ids.push(`${x},${y},${TILEZOOM}`);
      }
    }
    return ids;
  }


  /**
   * _differenceTouchesFarmland
   * 編集の差分に既存の農地が含まれるかどうか。
   * 農地が含まれない編集では判定の結果が変わらないので、記憶を残す。
   * 差分の形は上流のファイルの持ち物なので、読めないときは記憶を消す側に倒す。
   * 変わった地物そのものを先に見て、親をたどる重い `complete()` は後に置く。
   * @param   {Difference}  difference
   * @return  {boolean}     農地が含まれれば true
   */
  _differenceTouchesFarmland(difference) {
    if (!difference) return true;

    try {
      for (const change of difference.changes.values()) {
        if (utilFudeIsFarmland(change?.head?.tags)) return true;
        if (utilFudeIsFarmland(change?.base?.tags)) return true;
      }
      // 農地の node だけを動かした場合は、親の way と relation に農地が現れる。
      for (const entity of difference.complete().values()) {
        if (utilFudeIsFarmland(entity?.tags)) return true;
      }
      return false;
    } catch (e) {
      return true;
    }
  }


  /**
   * hasMixedEdits
   * 編集に筆の way の作成があり、かつ筆と一緒に送ってよくない編集があるかどうか。
   *
   * 一緒に送ってよいのは、次のどれかに当たる地物の作成、変更、削除である。
   * - way と relation: 変更の前か後のタグが農地。
   * - node: 変更の前と後のどちらにもタグが無く、変更の後と前のグラフの親の way を合わせて
   *   1 本以上あり、親の way がすべて、変更の前か後のタグで農地。
   *
   * 差分の形は上流のファイルの持ち物なので、読めないときは false を返す。
   * 送信を止めるのは、確かに混ざっているときだけにするためである。
   * @return {boolean}  混ざっていれば true
   */
  hasMixedEdits() {
    try {
      const editor = this.context.systems.editor;
      const changes = editor?.difference?.()?.changes;
      if (!(changes instanceof Map)) {
        console.warn('FudeService.hasMixedEdits: could not read the edit difference');  // eslint-disable-line no-console
        return false;
      }
      if (!this.hasFudeEdits()) return false;

      const headGraph = editor.staging?.graph;
      const baseGraph = editor.base?.graph;
      if (!headGraph || !baseGraph) return false;

      for (const change of changes.values()) {
        if (!this._canUploadWithFude(change, headGraph, baseGraph)) return true;
      }
      return false;
    } catch (e) {
      console.warn('FudeService.hasMixedEdits: failed to check the edits', e);  // eslint-disable-line no-console
      return false;
    }
  }


  /**
   * hasFudeEdits
   * 編集の差分に、筆の way の作成があるかどうか。
   * 筆の way は、OSM の ID が `-(10^13)` 以下の way である。
   * 筆を追加したあとに消した場合は、差分に残らないので false になる。
   * 差分が読めないときは false を返す。
   * @return {boolean}  筆の way の作成があれば true
   */
  hasFudeEdits() {
    try {
      const changes = this.context.systems.editor?.difference?.()?.changes;
      if (!(changes instanceof Map)) return false;

      for (const change of changes.values()) {
        if (!change?.base && change?.head?.type === 'way' && this._isFudeWayID(change.head.id)) return true;
      }
      return false;
    } catch (e) {
      return false;
    }
  }


  /**
   * _isFudeWayID
   * 筆の窓口の ID の範囲の way か。
   * @param   {string}  entityID  例: 'w-10000000000001'
   * @return  {boolean}
   */
  _isFudeWayID(entityID) {
    const osmID = Number(osmEntity.id.toOSM(entityID));
    return Number.isFinite(osmID) && osmID <= -FUDE_WAY_ID_OFFSET;
  }


  /**
   * _canUploadWithFude
   * 差分の 1 件が、筆と一緒に送ってよい編集か。
   * @param   {Object}  change     `{ base, head }`
   * @param   {Graph}   headGraph  変更の後のグラフ
   * @param   {Graph}   baseGraph  変更の前のグラフ
   * @return  {boolean}
   */
  _canUploadWithFude(change, headGraph, baseGraph) {
    const { base, head } = change;
    const entity = head ?? base;

    if (entity.type === 'relation') {
      return utilFudeIsFarmland(head?.tags) || utilFudeIsFarmland(base?.tags);
    }

    if (entity.type === 'way') {
      return this._isFarmlandWay([head, base], headGraph, baseGraph);
    }

    if (entity.type !== 'node') return false;

    const hasTags = e => !!e && Object.keys(e.tags ?? {}).length > 0;
    if (hasTags(base) || hasTags(head)) return false;

    // 親の way の id ごとに、変更の後と前の版を集める
    const parents = new Map();   // Map(wayID -> Array(way))
    const collect = (graph, node) => {
      if (!node) return;
      for (const way of graph.parentWays(node)) {
        if (!parents.has(way.id)) parents.set(way.id, []);
        parents.get(way.id).push(way);
      }
    };
    collect(headGraph, head ?? base);
    collect(baseGraph, base ?? head);

    if (!parents.size) return false;
    for (const versions of parents.values()) {
      if (!this._isFarmlandWay(versions, headGraph, baseGraph)) return false;
    }
    return true;
  }


  /**
   * _isFarmlandWay
   * 既存の農地の面の way か。
   * way の変更の後か前のタグが農地であるか、農地の relation のメンバーであれば農地とみなす。
   * タグの無い multipolygon の外環の way を、農地の面の一部として扱うためである。
   * 親の relation は、変更の後と前のグラフの和集合で見る。
   * 農地でない relation（経路など）のメンバーであることは、農地の根拠にしない。
   * @param   {Array}  versions   同じ way の、変更の後と前の版（無い版は undefined）
   * @param   {Graph}  headGraph  変更の後のグラフ
   * @param   {Graph}  baseGraph  変更の前のグラフ
   * @return  {boolean}
   */
  _isFarmlandWay(versions, headGraph, baseGraph) {
    const ways = versions.filter(Boolean);
    if (ways.some(way => utilFudeIsFarmland(way.tags))) return true;
    if (!ways.length) return false;

    const way = ways[0];
    const relations = [...headGraph.parentRelations(way), ...baseGraph.parentRelations(way)];
    return relations.some(relation => utilFudeIsFarmland(relation.tags));
  }


  /**
   * _invalidateOverlapCache
   * 重なりの判定の記憶を消す。次の `getData()` で判定し直す。
   */
  _invalidateOverlapCache() {
    this._overlap.clear();
  }


  /**
   * graph
   * @param   {string} datasetID
   * @return  {Graph|undefined}
   */
  graph(datasetID) {
    return this._datasets[datasetID]?.graph;
  }


  /**
   * _warnTruncated
   * 窓口が上限で切った応答を返したことを、1 回だけ知らせる。
   */
  _warnTruncated() {
    if (this._truncationWarned) return;
    this._truncationWarned = true;
    console.warn('Fude API response was truncated at the limit; some parcels are not shown.');  // eslint-disable-line no-console
  }


  _abortRequest(controller) {
    controller.abort();
  }


  /**
   * _tileURL
   * Build a Fude API URL for the given extent.
   */
  _tileURL(dataset, extent) {
    const bbox = `${extent.min[0]},${extent.min[1]},${extent.max[0]},${extent.max[1]}`;
    const params = new URLSearchParams({ bbox: bbox, limit: String(FUDE_LIMIT) });
    // Support runtime override via URL hash, e.g.
    //   #fude_api_url=http://localhost:8000/api/mapwithai/fude
    const customUrl = utilStringQs(window.location.hash).fude_api_url;
    const fudeUrl = customUrl || FUDE_API_URL;
    return `${fudeUrl}?${params.toString()}`;
  }


  // ---- XML parsing helpers (modelled on PlateauService) -------------------

  _getLoc(attrs) {
    const lon = attrs.lon?.value;
    const lat = attrs.lat?.value;
    return [ parseFloat(lon), parseFloat(lat) ];
  }


  _getNodes(xml) {
    const elems = Array.from(xml.getElementsByTagName('nd'));
    return elems.map(elem => 'n' + elem.attributes.ref.value);
  }


  _getTags(xml) {
    const elems = Array.from(xml.getElementsByTagName('tag'));
    const tags = {};
    for (const elem of elems) {
      const attrs = elem.attributes;
      const k = (attrs.k.value ?? '').trim();
      const v = (attrs.v.value ?? '').trim();
      if (k && v) {
        tags[k] = v;
      }
    }
    return tags;
  }


  _getVisible(attrs) {
    return (!attrs.visible || attrs.visible.value !== 'false');
  }


  _parseNode(obj, uid) {
    const attrs = obj.attributes;
    return new osmNode({
      id: uid,
      visible: this._getVisible(attrs),
      loc: this._getLoc(attrs),
      tags: this._getTags(obj)
    });
  }


  _parseWay(obj, uid) {
    const attrs = obj.attributes;
    return new osmWay({
      id: uid,
      visible: this._getVisible(attrs),
      tags: this._getTags(obj),
      nodes: this._getNodes(obj)
    });
  }


  _parseXML(dataset, xml, tile, callback) {
    if (!xml || !xml.childNodes) {
      return callback({ message: 'No XML', status: -1 });
    }

    const root = xml.childNodes[0];
    const children = root.childNodes;

    const handle = window.requestIdleCallback(() => {
      this._deferred.delete(handle);
      const results = [];

      for (const child of children) {
        const result = this._parseEntity(dataset, tile, child);
        if (result) results.push(result);
      }

      callback(null, results);
    });

    this._deferred.add(handle);
  }


  /**
   * _parseEntity
   * 筆の窓口は node と way だけを返す（relation は来ない）。
   */
  _parseEntity(dataset, tile, element) {
    const cache = dataset.cache;

    const type = element.nodeName;
    if (!['node', 'way'].includes(type)) return null;

    const entityID = osmEntity.id.fromOSM(type, element.attributes.id.value);
    if (cache.seen.has(entityID)) return null;

    const entity = (type === 'node')
      ? this._parseNode(element, entityID)
      : this._parseWay(element, entityID);

    cache.seen.add(entityID);

    const metadata = {
      __fbid__: entityID,
      __service__: 'fude',
      __datasetid__: dataset.id
    };

    return Object.assign(entity, metadata);
  }
}
