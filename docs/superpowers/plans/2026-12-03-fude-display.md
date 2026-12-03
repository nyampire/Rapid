# 筆ポリゴンを Rapid に表示する 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** API の筆の窓口から筆ポリゴンを読み、URL で指定したときだけ、建物とは別の層として Rapid の地図に表示する。

**Architecture:** `PlateauService` に倣った新しいサービス `FudeService`（`modules/services/FudeService.js`）が、ズーム 16 のタイルごとに筆の窓口から OSM XML を取得し、自分のグラフに入れる。データセット `fudeJapan` は `hidden: true` で層の一覧に出さず、URL の `#datasets=` に書いたときだけ有効になる。`PixiLayerRapid` は `fude` のサービスの分岐で、筆の way を面として描く。この計画では筆を OSM に追加させない。既存の農地との重なりの判定、changeset の分け方、追加の操作は次の計画で扱う。

**Tech Stack:** Rapid（JavaScript、PixiJS）、ブラウザのテストは Karma（`npm run test:browser`）、文言は `data/core.yaml` と `data/l10n/core.ja.json`。

**Spec:** `nyampire/rapid_plateau_api` の `docs/superpowers/specs/2026-12-03-fude-polygon-design.md`（ブランチ `fude/main`）。Rapid の節と、インポートの段取りの 4（試行）を読むこと。

## Global Constraints

- 筆の窓口: `GET {FUDE_API_URL}?bbox=minLon,minLat,maxLon,maxLat&limit=N`。既定の `FUDE_API_URL` は `https://rapid.nyampire.info/api/mapwithai/fude`。URL の `#fude_api_url=` で差し替えられるようにする（`#plateau_api_url=` と同じ形）。
- 窓口の制約: bbox の幅と高さは 0.02 度まで（超えると 400）。`limit` は既定 2000、最大 5000。応答ヘッダの `X-Fude-Truncated` が `true` なら、上限で切られている。
- 筆の way の ID は `-(10**13 + id)`、ノードは `-(10**17 + id*10000 + i)`。PLATEAU の ID と重ならないので、ID の付け替えはしない。
- 筆の way のタグ: 田は `landuse=farmland`、`farmland=paddy`、`crop=rice`。畑は `landuse=farmland`。どちらにも内部のタグ `fude:polygon_uuid` と `fude:issue_year` が付く。この計画ではタグを変えずにそのまま持つ。
- データセットの ID は `fudeJapan`、サービスの ID は `fude`。データに付ける印は `__service__ = 'fude'`。
- 試行の間は層の一覧に出さない（設計の段取りの 4）。`hidden: true` にし、`RapidSystem` の既定で有効にするデータセットにも、メニューに載せるデータセットにも入れない。
- 表示を始めるズームは `FUDE_MINZOOM = 16`。値は試行の地域で決め直す（設計の「作る人に任せること」）。比べるのは `context.viewport.transform.zoom` で、`PLATEAU_BUILDINGS_MINZOOM` と同じ理由（緯度の補正でずれない）による。
- 筆の処理は独立したファイルに置き、upstream のファイル（`RapidSystem.js`、`PixiLayerRapid.js`、`UiRapidInspector.js`）への変更は、サービスを並べる行と分岐の追加にとどめる。
- 筆を OSM に追加させない。`UiRapidInspector` の追加の操作は、筆では押せない状態にする。
- 英語の文言は `data/core.yaml` に書き、`npm run build:data` で `data/l10n/core.en.json` を作り直す。日本語は `data/l10n/core.ja.json` を直接直す。
- コミットメッセージに `Co-Authored-By` の行を付けない。

## Review Focus

- 窓口が 400 や 500 を返す、または届かないとき、地図の操作は続けられ、そのタイルは取得済みにしない（次に地図を動かしたときに取り直す）。Task 1 のテストで、失敗した応答のあとに `cache.loaded` にタイルが入らないことを確かめる。
- 1 枚のタイルで筆が上限に達したとき（`X-Fude-Truncated: true`）、返った筆は表示し、コンソールに警告を 1 回出す。Task 1 のテストで確かめる。
- タイルの境目にかかる筆は、隣のタイルでも同じ ID で返る。2 回目は捨てて、グラフに 1 本だけ残す。Task 1 のテストで確かめる。
- `#datasets=` に `fudeJapan` が無い利用者には、筆の窓口へ 1 回も要求を出さない。Task 2 のテストで、`fudeJapan` が有効でないときに `loadTiles` が呼ばれないことを確かめる。
- 筆を選んで追加のボタンやキーを押しても、編集に入らない。Task 3 のテストで確かめる。

---

### Task 1: 筆を読むサービス

**Files:**
- Create: `modules/services/FudeService.js`
- Modify: `modules/services/index.js`（`PlateauService` と同じ形で書き出し、`services.available.set('fude', FudeService)` を足す）
- Test: `test/browser/services/FudeService.test.js`

**Interfaces:**
- Produces:
  - `export const FUDE_MINZOOM = 16`（`modules/services/index.js` からも書き出す）
  - `class FudeService extends AbstractSystem`、`this.id = 'fude'`
  - `getAvailableDatasets(): RapidDataset[]`。返すのは `fudeJapan` の 1 件で、`service: 'fude'`、`hidden: true`、`conflated: false`、`categories: new Set(['farmland', 'japan'])`、`color: '#ffd54f'`、`labelStringID: 'rapid_menu.fudeJapan.label'`、`descriptionStringID: 'rapid_menu.fudeJapan.description'`、`dataUsed: ['MAFF Fude Polygon']`、`itemUrl: 'https://opendata.fude.maff.go.jp/'`
  - `loadTiles(datasetID: string): void`、`getData(datasetID: string): osmEntity[]`、`graph(datasetID: string): Graph | undefined`、`resetAsync(): Promise`
  - 作る entity に `__fbid__`（entity の ID）、`__service__ = 'fude'`、`__datasetid__` を付ける。

- [ ] **Step 1: 失敗するテストを書く**

`test/browser/services/FudeService.test.js` を、`test/browser/services/PlateauService.test.js` の `MockContext` に倣って作る。XML はテストの中で `new DOMParser().parseFromString(...)` で作る。

```js
describe('FudeService', () => {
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

  describe('#getAvailableDatasets', () => {
    it('returns the fudeJapan dataset hidden from the catalog', () => {
      const [ds] = _service.getAvailableDatasets();
      expect(ds.id).to.eql('fudeJapan');
      expect(ds.service).to.eql('fude');
      expect(ds.hidden).to.be.true;
    });
  });

  describe('#_tileURL', () => {
    it('builds the fude endpoint URL with bbox and limit', () => { /* 既定の URL、bbox の 4 値の順、limit=2000 */ });
    it('uses #fude_api_url from the URL hash when present', () => { /* window.location.hash を書き換えて確かめ、テストの最後に元へ戻す */ });
  });

  describe('#_parseXML', () => {
    it('parses a fude way with its tags and service metadata', () => {
      // way の tags が landuse/farmland/crop/fude:polygon_uuid/fude:issue_year の 5 つ
      // way.__service__ === 'fude'、way.__datasetid__ === 'fudeJapan'
      // way.isClosed() が true
    });
    it('keeps only one copy of a fude that arrives in two tiles', () => {
      // 同じ XML を 2 回 _parseXML に渡し、2 回目の結果に way が含まれないこと
    });
  });

  describe('#loadTiles', () => {
    it('does not mark a tile loaded when the endpoint fails', async () => {
      // window.fetch を 500 を返す偽物に差し替え、loadTiles のあと cache.loaded.size === 0
    });
    it('warns once when the endpoint says the response was truncated', async () => {
      // X-Fude-Truncated: true の応答を 2 タイル分返し、console.warn が 1 回だけ呼ばれる
      // 返った筆は graph に入っている
    });
  });

  describe('#getData', () => {
    it('returns fude ways in the visible extent', () => { /* 範囲内の way が返る */ });
  });

  describe('#resetAsync', () => {
    it('clears the loaded graph', () => { /* reset のあと getData が空 */ });
  });
});
```

`/* */` の中は、そのテストが確かめることの指定である。そこに書いた値と条件で assert を書く。

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `npx karma start karma.conf.cjs --single-run --grep FudeService`（`--grep` が効かない設定なら `npm run test:browser`）
Expected: FAIL（`Rapid.FudeService is not a constructor`）

- [ ] **Step 3: `FudeService` を実装する**

`PlateauService` の `loadTiles`、`resetAsync`、`_parseXML`、`_parseEntity`、`_getLoc`、`_getNodes`、`_getTags`、`_getVisible` に倣う。PLATEAU にしかない処理（重なりの判定、relation、代表点、高さの警告、行政区画の範囲、hover の強調）は持ち込まない。違うところは次のとおり。

- タイルのズームは 16（`new Tiler().zoomRange(16)`）。ズーム 16 のタイルは約 0.0055 度四方で、窓口の 0.02 度の制限に収まる。
- 取得は `fetch` のあと `X-Fude-Truncated` を読んでから `utilFetchResponse` に渡す。`true` のときは、サービスの中で 1 回だけ `console.warn` を出す（2 回目以降は出さない）。
- 失敗した応答は `console.error` に出し、`cache.loaded` に入れない。`AbortError` は何も出さない。
- relation は来ないので、`_parseEntity` は node と way だけを扱う。

- [ ] **Step 4: テストが通ることを確かめる**

Run: Step 2 と同じ
Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add modules/services/FudeService.js modules/services/index.js test/browser/services/FudeService.test.js
git commit -m "feat(fude): 筆の窓口から筆ポリゴンを読むサービスを足す"
```

---

### Task 2: URL で指定したときだけ筆の層を描く

**Files:**
- Modify: `modules/core/RapidSystem.js`（`startAsync` の `services` に `fude` を足す。既定の `_addedDatasetIDs` と `_enabledDatasetIDs` は変えない）
- Modify: `modules/pixi/PixiLayerRapid.js`（`supported` と `enabled` の setter のサービスの並びに `fude` を足し、`renderDataset` に `fude` の分岐を足す）
- Modify: `data/core.yaml`、`data/l10n/core.en.json`（`npm run build:data` で作り直す）、`data/l10n/core.ja.json`
- Test: `test/browser/core/RapidSystem.test.js`、`test/browser/pixi/PixiLayerRapid.test.js`

**Interfaces:**
- Consumes: Task 1 の `FudeService`、`FUDE_MINZOOM`
- Produces: `PixiLayerRapid#_fudeRenderables(entities: osmEntity[], isAcceptedOrIgnored: Function): {polygons: osmWay[]}`

- [ ] **Step 1: 失敗するテストを書く**

`RapidSystem.test.js` の `#startAsync defaults` に足す。

```js
it('puts fudeJapan in the catalog but not on the menu by default', () => {
  // startAsync のあと catalog.has('fudeJapan') が true
  // datasets（メニューに載っているもの）に fudeJapan が無い
});
it('enables fudeJapan when the URL lists it in #datasets', () => {
  // _hashchange に datasets=fudeJapan を渡すと、datasets.get('fudeJapan') があり enabled
});
```

`PixiLayerRapid.test.js` に足す。

```js
describe('#_fudeRenderables', () => {
  it('renders a closed fude way as a polygon', () => { /* polygons に way が 1 本 */ });
  it('skips fude ways that were accepted or ignored', () => { /* isAcceptedOrIgnored が true の way は入らない */ });
  it('skips nodes', () => { /* node は polygons に入らない */ });
});
describe('fude dataset rendering', () => {
  it('does not load fude tiles below FUDE_MINZOOM', () => {
    // transform.zoom を 15.9 にして renderDataset を呼び、service.loadTiles が呼ばれない
  });
  it('does not load fude tiles when fudeJapan is not enabled', () => {
    // dataset.enabled が false のとき service.loadTiles が呼ばれない
  });
});
```

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `npm run test:browser`
Expected: 足したテストが FAIL

- [ ] **Step 3: 実装する**

`renderDataset` の `plateau` の分岐のあとに `fude` の分岐を足す。`context.viewport.transform.zoom < FUDE_MINZOOM` なら何もせずに戻り、そうでなければ `service.loadTiles(datasetID)` のあと `this._fudeRenderables(service.getData(datasetID), isAcceptedOrIgnored).polygons` を `data.polygons` に入れる。`_fudeRenderables` は閉じた way だけを返す。

文言は次のとおり。

| キー | 英語（`data/core.yaml`） | 日本語（`core.ja.json`） |
|---|---|---|
| `rapid_menu.fudeJapan.label` | `MAFF Fude Polygons (trial)` | `筆ポリゴン（試行）` |
| `rapid_menu.fudeJapan.description` | `Farmland parcels from Japan's Ministry of Agriculture, Forestry and Fisheries. Shown only when listed in the URL during the trial.` | `農林水産省の筆ポリゴン（田と畑の区画）です。試行の間は、URL で指定したときだけ表示します。` |

- [ ] **Step 4: テストが通ることを確かめる**

Run: `npm run lint && npm run test:browser`
Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add modules/core/RapidSystem.js modules/pixi/PixiLayerRapid.js data/core.yaml data/l10n/core.en.json data/l10n/core.ja.json test/browser/core/RapidSystem.test.js test/browser/pixi/PixiLayerRapid.test.js
git commit -m "feat(fude): URL で指定したときだけ筆の層を描く"
```

---

### Task 3: 筆を OSM に追加させない

**Files:**
- Modify: `modules/ui/UiRapidInspector.js`
- Modify: `data/core.yaml`、`data/l10n/core.en.json`、`data/l10n/core.ja.json`
- Test: `test/browser/ui/UiRapidInspector.js`

**Interfaces:**
- Consumes: Task 1 の `__service__ = 'fude'`
- Produces: `UiRapidInspector#isAcceptFeatureDisabled()` が筆で `'fude-display-only'` を返す

- [ ] **Step 1: 失敗するテストを書く**

```js
describe('fude candidates', () => {
  it('reports fude-display-only for a fude datum', () => {
    // datum.__service__ = 'fude' のとき isAcceptFeatureDisabled() === 'fude-display-only'
  });
  it('does not enter an edit when accepting a fude datum', () => {
    // acceptFeature を呼んでも editor.perform が呼ばれず、flash に disabled_fude_display_only_flash の文言が出る
  });
  it('keeps the existing reasons for plateau candidates', () => {
    // __service__ = 'plateau' で isAddBlocked() が true なら 'osm-layer-off' のまま
  });
});
```

- [ ] **Step 2: テストが失敗することを確かめる**

Run: `npm run test:browser`
Expected: 足したテストが FAIL

- [ ] **Step 3: 実装する**

`isAcceptFeatureDisabled()` の最初で、`this.datum?.__service__ === 'fude'` なら `'fude-display-only'` を返す。`'osm-layer-off'` を見ている箇所（ボタンの説明、flash、「この地物のみ追加」）に、同じ形で `'fude-display-only'` の文言を足す。判定の処理は新しい関数 1 つにまとめ、`'osm-layer-off'` の判定の並びは変えない。

| キー | 英語 | 日本語 |
|---|---|---|
| `rapid_inspector.option_accept.disabled_fude_display_only` | `Fude polygons cannot be added yet. They are shown for review only.` | `筆ポリゴンはまだ追加できません。確認のための表示です。` |
| `rapid_inspector.option_accept.disabled_fude_display_only_flash` | `Fude polygons cannot be added yet.` | `筆ポリゴンはまだ追加できません。` |

- [ ] **Step 4: テストが通ることを確かめる**

Run: `npm run lint && npm run test:browser`
Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add modules/ui/UiRapidInspector.js data/core.yaml data/l10n/core.en.json data/l10n/core.ja.json test/browser/ui/UiRapidInspector.js
git commit -m "feat(fude): 筆を選んでも追加できないようにする"
```

---

### Task 4: 手元の Rapid で筆が表示されることを確かめる

**Files:**
- Create: `docs/fude.ja.md`（筆の層の出し方）

- [ ] **Step 1: 手元の API を起動する**

API のリポジトリで、富山市の筆を入れた DB を使う。

```bash
DATABASE_URL=postgresql:///osmfj_plateau_local python -m uvicorn osmfj_plateau_api:app --host 127.0.0.1 --port 8000
```

- [ ] **Step 2: 手元の Rapid を起動して開く**

Run: `npm start`
開く URL: `http://127.0.0.1:8080/#map=17.00/36.7323/137.3099&datasets=fudeJapan&fude_api_url=http://127.0.0.1:8000/api/mapwithai/fude`
Expected: 地図に筆の面が描かれ、API のログに `GET /api/mapwithai/fude?bbox=...` が 200 で並ぶ。ズームを 15 に下げると新しい要求が出ない。層の一覧（Rapid のデータセットのカタログ）に筆ポリゴンが出ない。

- [ ] **Step 3: 筆を選んで追加できないことを確かめる**

Expected: 筆をクリックすると右の欄にタグ（`landuse=farmland` など）が出て、追加のボタンは押せない見た目で、押すと「筆ポリゴンはまだ追加できません。」が出る。

- [ ] **Step 4: 出し方を文書に書いてコミットする**

Step 2 の URL の形（`datasets=fudeJapan` と `fude_api_url`）と、表示を始めるズーム 16 を書く。

```bash
git add docs/fude.ja.md
git commit -m "docs(fude): 筆の層の出し方を書く"
```
