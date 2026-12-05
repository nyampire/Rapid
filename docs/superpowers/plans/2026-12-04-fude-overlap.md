# 筆と既存の農地の重なりの判定 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 筆ごとに既存の OSM の農地との重なりを判定し、区画ほどの面と重なる筆を隠し、大きな面の中の筆と一部だけ重なる筆には、選んだときの欄で重なりを示す。

**Architecture:** 判定の計算（面積の比と覆われる割合）は、グラフを知らない純粋な関数として `modules/util/fude_overlap.js` に置く。`FudeService` が、表示範囲の OSM の農地を集めて判定を呼び、結果を筆の id ごとに記憶して、`getData()` で隠す筆を外す。`UiRapidInspector` は `FudeService.overlapOf()` を読んで、タグの一覧の上に重なりの説明を出す。

**Tech Stack:** Rapid (ES modules, d3, PixiJS)、polyclip-ts、Karma + Mocha + chai。

**Spec:** nyampire/rapid_plateau_api の `docs/superpowers/specs/2026-12-03-fude-polygon-design.md` の「Rapid（Rapid のリポジトリ）」の節。前の計画は `docs/superpowers/plans/2026-12-03-fude-display.md`。

## ブランチ

`feature/fude-overlap` は `feature/fude-display`（PR #75）から分けた。
#75 が `fude/main` に入ったあと、この PR も `fude/main` に向ける。

## しきい値の根拠（富山市で測った値）

富山市の筆 92,862 筆と、2026-08-19 の PBF から切り出した富山市の範囲の農地 5,553 面（`landuse=farmland`、`orchard`、`meadow`、`paddy`）を重ねて測った。
筆の面積の中央値は 904 m²、90 パーセンタイルは 2,857 m² である。

既存の面と重なる筆 18,421 筆を、重なる面の面積と筆の面積の比（以下、大きさの比）で分けた。
覆われる割合は、筆の面積のうち既存の面に覆われる割合である。

| 大きさの比 | 覆われる割合 0.5 以上の筆 | 既存の面の面積の中央値 | IoU の中央値 |
|---|---|---|---|
| 1.5 未満 | 361 | 1,516 m² | 0.83 |
| 1.5〜3 | 754 | 4,538 m² | 0.41 |
| 3〜5 | 1,171 | 7,960 m² | 0.24 |
| 5〜10 | 2,757 | 14,562 m² | 0.13 |
| 10 以上 | 13,002 | 47,512 m² | 0.03 |

比が 3 未満の面は、1 枚から 3 枚ほどの区画を描いたものである。
これを「区画ほどの面」とし、筆を隠す側に入れる。
この規則で分けると、隠す筆 1,123、大きな面の中の筆 16,927、一部だけ重なる筆 170、覆われる割合が 0.1 未満で重ならないとみなす筆 201 になる。
覆われる割合が 0.1 未満の重なりは、隣の区画の描き方のずれでできる細い重なりとみなす。

これらの値は仮のもので、試行の地域で決め直す（設計の「作る人に任せること」）。
ダッシュボードの「追加済み」の数え方は、同じ値と同じ規則を使う。

## Global Constraints

- 筆の処理は、筆のための独立したファイルに置く。upstream のファイル（`UiRapidInspector.js`、`data/core.yaml` など）への変更は、呼び出しと文言の追加にとどめる。
- 既存の OSM の農地とみなすタグ: `landuse` が `farmland`、`orchard`、`meadow`、`paddy` のどれか。
- しきい値: `FUDE_PARCEL_SIZE_RATIO = 3`、`FUDE_HIDE_COVERAGE = 0.5`、`FUDE_TOUCH_COVERAGE = 0.1`。名前を付けた定数として `modules/util/fude_overlap.js` から書き出す。
- 判定の結果は次の 5 つ。`'hidden'`、`'large'`、`'partial'`、`'none'`、`'unknown'`。
- 筆は引き続き追加できない。`_fudeDisplayOnlyDisabled()` は変えない。
- 面積は経緯度の平面の面積（靴ひも公式）で求めてよい。判定は同じ場所の面積の比だけを使うので、緯度による縮みは打ち消される。
- 試験は `npm run build:bundle:modern:dev` のあとに `npm run test:browser` で動かす（Karma は `dist/rapid.js` を読む）。
- 英語の文言は `data/core.yaml` に書き、`npm run build:data` で `data/l10n/core.en.json` を作り直す。日本語は `data/l10n/core.ja.json` を手で直す。
- コミットメッセージに `Co-Authored-By` の行を付けない。

## 判定の規則

筆 1 枚について、外接矩形が重なる農地の面ごとに、大きさの比 `sr = 面の面積 / 筆の面積` と覆われる割合 `cov = 交差の面積 / 筆の面積` を求める。

- `sr < FUDE_PARCEL_SIZE_RATIO` の面の `cov` の合計が `FUDE_HIDE_COVERAGE` 以上なら `'hidden'`。
- そうでなく、`sr >= FUDE_PARCEL_SIZE_RATIO` の面の `cov` の合計が `FUDE_HIDE_COVERAGE` 以上なら `'large'`。
- そうでなく、すべての面の `cov` の合計が `FUDE_TOUCH_COVERAGE` 以上なら `'partial'`。
- どれでもなければ `'none'`。

区画ほどの面を合計で見るのは、1 枚の筆が 2 枚の小さな面に分けて描かれている場合も隠すためである。
富山市では、最大の 1 面で見た場合と比べて隠す筆が 5 筆増えるだけだった。

`FudeService` の側で決める結果は次の 2 つ。

- OSM のレイヤーが消えているときは、判定せずに全部の筆を出し、結果を `'unknown'` とする。PLATEAU と同じ扱いで、筆を見るだけの使い方を止めないため。
- 筆を覆う OSM のタイル（ズーム 16）がまだ読み込まれていないときは、その筆を出さない。読み込みの前に出すと、あとで隠れる筆が一瞬見え、次の計画で追加ができるようになったときに二重登録の入口になるため。

## Review Focus

1. マルチポリゴンの農地（大きな農地に多い）。外環が複数ある relation、穴のある relation を、穴を差し引いた面として扱う。穴の中の筆は重ならない。Task 1 と Task 2 に試験を置く。
2. メンバーが読み込み切れていない relation。表示範囲の端にかかる大きな農地で起きる。例外を出さず、組み立てられた閉じた環だけで判定する。Task 2 に試験を置く。
3. 同じ農地が、タグの付いた way と、その way を外環に持つ relation の両方で届く場合。二重に数えると、小さな面の `cov` の合計が倍になり、隠すべきでない筆が隠れる。relation の外環のメンバーの way は材料から外す。Task 2 に試験を置く。
4. OSM の農地を編集したあとの判定の記憶。既存の面を消したり動かしたりしたら判定をやり直す。農地を含まない編集では記憶を残す。Task 2 に試験を置く。
5. 壊れた形（3 点未満の環、Polyclip が例外を出す形）。その面だけを材料から外し、ほかの面での判定を続ける。Task 1 に試験を置く。

---

### Task 1: 重なりの判定の純粋な関数

**Files:**
- Create: `modules/util/fude_overlap.js`
- Modify: `modules/util/index.js`（`plateau_height_warning.js` の行の近くに書き出しを足す）
- Test: `test/browser/util/fude_overlap.test.js`

**Interfaces:**
- Produces:
  - `FUDE_PARCEL_SIZE_RATIO`、`FUDE_HIDE_COVERAGE`、`FUDE_TOUCH_COVERAGE`（数値）
  - `utilFudeIsFarmland(tags: Object?) -> boolean`
  - `utilFudePolygonsArea(polygons: Array<Array<ring>>) -> number`: 各ポリゴンは `[外環, 穴, ...]`、環は `[[lon, lat], ...]`。外環の面積の和から穴の面積を引く。向きによらず絶対値で数える。
  - `utilFudeFarmland(id: string, polygons) -> {id, polygons, area, bbox: {minX, minY, maxX, maxY}}`: 判定の材料を 1 つ作る。面積が 0 以下なら null。
  - `utilFudeClassify(fudeRing: ring, farmlands: Array) -> 'hidden'|'large'|'partial'|'none'`: 上の「判定の規則」のとおり。外接矩形が重ならない面は Polyclip を呼ばずに飛ばす。Polyclip が例外を出した面は飛ばす。

- [ ] **Step 1: 失敗する試験を書く**

`test/browser/util/fude_overlap.test.js` に `describe('utilFudeClassify', ...)` を置く。
正方形を作る小さな関数 `sq(x0, y0, size)` を試験の中に置き、筆は `sq(137.3, 36.7, 0.001)` を基準にする。

```js
it('区画ほどの面にほぼ覆われる筆は hidden', () => {
  const f = Rapid.utilFudeFarmland('w1', [[sq(137.3, 36.7, 0.001)]]);
  expect(Rapid.utilFudeClassify(fude, [f])).to.equal('hidden');
});
it('大きさの比が 3 以上の面に含まれる筆は large', () => {
  const f = Rapid.utilFudeFarmland('w1', [[sq(137.299, 36.699, 0.003)]]);  // 面積の比 9
  expect(Rapid.utilFudeClassify(fude, [f])).to.equal('large');
});
it('2 枚の小さな面に半分ずつ覆われる筆は hidden', ...);   // 各 cov 0.5 未満、合計 0.5 以上
it('一部だけ重なる筆は partial', ...);                      // cov 0.3、sr 1
it('覆われる割合が 0.1 未満なら none', ...);                // cov 0.05
it('重なる面が無ければ none', ...);
it('穴の中の筆は重ならない', ...);                          // 大きな外環の穴が筆を囲む → none
it('外環が 2 つの relation は両方の外環で判定する', ...);    // 2 つ目の外環が筆を含む → large
it('壊れた面は飛ばして、ほかの面で判定を続ける', ...);       // 2 点の環の面と、筆を覆う面 → hidden
```

`utilFudeIsFarmland` は、`farmland`、`orchard`、`meadow`、`paddy` で true、`landuse=residential`、`landuse` 無し、`undefined` で false になることを試す。
`utilFudeFarmland` は、面積 0 の面で null を返すことを試す。

- [ ] **Step 2: 試験が落ちることを確かめる**

Run: `npm run build:bundle:modern:dev && npm run test:browser`
Expected: `utilFudeClassify` などが未定義で落ちる。

- [ ] **Step 3: `modules/util/fude_overlap.js` を書き、`modules/util/index.js` から書き出す**

交差は `Polyclip.intersection([fudeRing], polygon)` を農地のポリゴンごとに呼び、返った MultiPolygon の面積を `utilFudePolygonsArea` で数える。
しきい値の定数には、富山市で測った値であることと、試行で決め直すことをコメントで書く。

- [ ] **Step 4: 試験が通ることを確かめる**

Run: `npm run build:bundle:modern:dev && npm run test:browser`
Expected: 新しい試験がすべて通り、既存の試験も通る。

- [ ] **Step 5: コミットする**

```bash
git add modules/util/fude_overlap.js modules/util/index.js test/browser/util/fude_overlap.test.js
git commit -m "feat(fude): 筆と既存の農地の重なりを判定する関数を足す"
```

### Task 2: `FudeService` で判定して隠す

**Files:**
- Modify: `modules/services/FudeService.js`
- Test: `test/browser/services/FudeService.test.js`

**Interfaces:**
- Consumes: Task 1 の `utilFudeIsFarmland`、`utilFudeFarmland`、`utilFudeClassify`。
- Produces:
  - `FudeService.overlapOf(entityID: string) -> 'hidden'|'large'|'partial'|'none'|'unknown'|undefined`: 直前の `getData()` で決めた結果。まだ判定していない筆では undefined。
  - `getData(datasetID)` は、`'hidden'` の筆と、OSM のタイルが読み込まれていない筆を外して返す。ノードは外さない。

- [ ] **Step 1: 失敗する試験を書く**

既存の `MockContext` に、`systems.editor`（`staging.graph`、`intersects(extent)`、`on()`）と `services.osm._tileCache.loaded`、`scene.layers.get('osm')?.enabled` に当たるものを足す。
OSM のレイヤーの有無の調べ方は、`PlateauService._osmLayerOff()` と同じものを使う。

```js
it('区画ほどの農地と重なる筆を getData から外す', ...);
it('大きな農地の中の筆は残し、overlapOf が large を返す', ...);
it('OSM のタイルが読み込まれていない筆は出さない', ...);
it('OSM のレイヤーが消えていれば全部の筆を出し、overlapOf が unknown を返す', ...);
it('relation の外環のメンバーの way を二重に数えない', ...);  // 小さな way と同じ形の relation。cov 0.3 ずつで、二重に数えると hidden になる配置
it('メンバーが欠けた relation で例外を出さない', ...);
it('農地を含む編集のあとに判定をやり直す', ...);              // stablechange に農地の way を含む差分を渡す → 次の getData で再判定
it('農地を含まない編集では判定の記憶を残す', ...);
```

- [ ] **Step 2: 試験が落ちることを確かめる**

Run: `npm run build:bundle:modern:dev && npm run test:browser`
Expected: 追加した試験が落ちる。

- [ ] **Step 3: `FudeService` に判定を足す**

次のメソッドを足す。どれも `PlateauService` の同名に近いメソッドを手本にし、筆のファイルの中に書く（PLATEAU のファイルを読み込まない）。

- `_farmlandsInView() -> Array`: `editor.intersects(visibleExtent)` から農地を集める。`type=multipolygon` の relation は `relation.multipolygon(graph)` で組み立て、閉じていない環を捨てる。relation の外環のメンバーの way は、way として集めない。
- `_osmLoadedFor(entity, graph) -> boolean`: 筆の外接矩形を覆うズーム 16 の OSM のタイルが、すべて `services.osm._tileCache.loaded` にあるか。
- `_differenceTouchesFarmland(difference) -> boolean`: `PlateauService._differenceTouchesBuilding` の建物の判定を `utilFudeIsFarmland` に置き換えたもの。
- `_invalidateOverlapCache()`: 結果の記憶を消す。

`startAsync()` で、`editor.on('merge')` と、農地を含む `editor.on('stablechange')` のときに `_invalidateOverlapCache()` を呼ぶ。
結果の記憶は `Map(筆の way の id -> 結果)` とし、`resetAsync()` でも消す。
農地を集めるのは `getData()` の 1 回の呼び出しにつき 1 回にする。

- [ ] **Step 4: 試験が通ることを確かめる**

Run: `npm run build:bundle:modern:dev && npm run test:browser`
Expected: すべて通る。

- [ ] **Step 5: コミットする**

```bash
git add modules/services/FudeService.js test/browser/services/FudeService.test.js
git commit -m "feat(fude): 既存の農地と重なる筆を隠し、重なりの種類を覚える"
```

### Task 3: 選んだときの欄に重なりを出す

**Files:**
- Create: `modules/ui/fude_overlap_notice.js`
- Modify: `modules/ui/UiRapidInspector.js`（筆のときに呼ぶ 1 か所だけ）
- Modify: `css/80_app.css`（`.plateau-height-warning` の近く）
- Modify: `data/core.yaml`、`data/l10n/core.en.json`（生成）、`data/l10n/core.ja.json`
- Test: `test/browser/ui/UiRapidInspector.js`

**Interfaces:**
- Consumes: Task 2 の `FudeService.overlapOf(entityID)`。
- Produces: `uiFudeOverlapNotice($parent, kind, l10n, before)`: `kind` が `'large'`、`'partial'`、`'unknown'` のときだけ、`.fude-overlap-notice` の欄を `before` の要素の前に描く。それ以外では古い欄を消して何も描かない。

文言（キーは `fude_overlap_notice.*`）:

| キー | 英語 | 日本語 |
|---|---|---|
| `large` | This parcel lies inside a larger existing farmland area in OSM. | この筆は、OSM にある大きな農地の面の中にあります。 |
| `partial` | This parcel partly overlaps an existing farmland area in OSM. | この筆は、OSM にある農地の面と一部重なっています。 |
| `unknown` | The OSM layer is off, so overlaps with existing farmland were not checked. | OSM のレイヤーが消えているため、既存の農地との重なりを確かめていません。 |

- [ ] **Step 1: 失敗する試験を書く**

`UiRapidInspector` の試験に、筆の datum と `overlapOf` を返す偽の `fude` サービスを渡して、次を確かめる。

```js
it('large の筆を選ぶと .fude-overlap-notice に large の文言が出る', ...);
it('none の筆では .fude-overlap-notice を描かない', ...);
it('PLATEAU の候補では .fude-overlap-notice を描かない', ...);
```

- [ ] **Step 2: 試験が落ちることを確かめる**

Run: `npm run build:bundle:modern:dev && npm run test:browser`
Expected: 追加した試験が落ちる。

- [ ] **Step 3: 欄の関数と呼び出しと文言を足す**

`UiRapidInspector` では、`renderHeightWarning` を呼んでいる箇所の隣で、`datum.__service__ === 'fude'` のときだけ `uiFudeOverlapNotice` を呼ぶ。
見た目は `.plateau-height-warning` に揃える。

- [ ] **Step 4: 試験と文言の生成を確かめる**

Run: `npm run build:data && npm run build:bundle:modern:dev && npm run test:browser && npm run lint`
Expected: 試験がすべて通り、lint のエラーが 0。

- [ ] **Step 5: コミットする**

```bash
git add modules/ui/fude_overlap_notice.js modules/ui/UiRapidInspector.js css/80_app.css data/core.yaml data/l10n/core.en.json data/l10n/core.ja.json test/browser/ui/UiRapidInspector.js
git commit -m "feat(fude): 選んだ筆が既存の農地と重なるときに説明を出す"
```

### Task 4: 説明書きと手元での確認

**Files:**
- Modify: `docs/fude.ja.md`

- [ ] **Step 1: `docs/fude.ja.md` に「既存の農地との重なり」の節を足す**

判定の規則、3 つのしきい値と富山市で測った根拠の要約、隠す筆と印を付ける筆、読み込み前の筆を出さないことを書く。

- [ ] **Step 2: 手元の Rapid と手元の API で確かめる**

富山市の次の場所で、`#datasets=fudeJapan&fude_api_url=http://127.0.0.1:8000/api/mapwithai/fude` を付けて開く。

- 区画ごとに描かれた農地が多い場所（`#map=18.00/36.5987/137.1911`。隠れるはずの筆が 15 筆集まる）: 既存の面と同じ区画の筆が出ないこと。
- 大きな農地の中の場所（`#map=17.00/36.6891/137.1763`。1 つの面に筆 306 筆が含まれる）: 筆が出て、選ぶと large の説明が出ること。
- OSM のレイヤーを消したとき: 全部の筆が出て、unknown の説明が出ること。

- [ ] **Step 3: コミットする**

```bash
git add docs/fude.ja.md
git commit -m "docs(fude): 既存の農地との重なりの判定を書く"
```
