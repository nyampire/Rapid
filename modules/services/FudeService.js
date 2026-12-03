import { Tiler } from '@rapid-sdk/math';
import { utilStringQs } from '@rapid-sdk/util';

import { AbstractSystem } from '../core/AbstractSystem.js';
import { Graph, Tree, RapidDataset } from '../core/lib/index.js';
import { osmEntity, osmNode, osmWay } from '../osm/index.js';
import { utilFetchResponse } from '../util/index.js';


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
    this._started = true;
    return Promise.resolve();
  }


  /**
   * resetAsync
   */
  resetAsync() {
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
    return ds.tree.intersects(extent, ds.graph);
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
