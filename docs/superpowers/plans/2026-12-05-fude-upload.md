# 筆を OSM に送れるようにする Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 筆を OSM に追加できるようにする。筆を含む編集は筆と既存の農地の面だけの changeset で送り、changeset に筆の出典のタグを付け、`fude:` で始まる内部のタグは OSM に送らない。

**Architecture:** changeset のタグの組み立ては、PLATEAU の `modules/util/plateau_changeset_tags.js` に倣った純粋な関数として `modules/util/fude_changeset_tags.js` に置く。筆の年度は、受け入れの annotation の `dataUsed` に `MAFF Fude Polygon <年度>` として残し、送信の画面が `editor.sourcesUsed()` から読む。混ざった編集の判定は `FudeService.hasMixedEdits()` に置き、送信の画面は `getUploadBlockerMessage()` の 1 か所でそれを呼ぶ。

**Tech Stack:** Rapid (ES modules, d3)、Karma + Mocha + chai。

**Spec:** nyampire/rapid_plateau_api の `docs/superpowers/specs/2026-12-03-fude-polygon-design.md` の「Rapid（Rapid のリポジトリ）」の節。前の計画は `docs/superpowers/plans/2026-12-04-fude-overlap.md`。changeset のタグの値は、wiki の改訂の下書き（`JA:Import/Catalogue/JP MAFF farmland import`）の「Changeset Tags」の案。

## ブランチ

`feature/fude-upload` は `feature/fude-overlap`（PR #76）から分けた。
#75 と #76 が `fude/main` に入ったあと、この PR も `fude/main` に向ける。

## この計画で決めたこと

- `fude:` で始まるタグは、受け入れの時点で外す。送信の時点で外すと、送る前の編集の画面に内部のタグが見え、マッパーが手で書き換えられるため。
- 年度は、タグを外す前に、受け入れの annotation の `dataUsed` に移す。annotation は取り消しとやり直し、編集の保存と復元で残るので、changeset を組み立てるときまで年度が残る。
- changeset の `source` は年度ごとに `MAFF japan, Fude dataset <年度>` を足す。`source_ref` は wiki のページの URL。PLATEAU と違い、道具の名前（`RapiD_Plateau_JP`）は足さない。wiki の下書きの案に無いため。
- 筆を含む編集とは、差分に、筆の窓口の ID の範囲（way の ID が `-(10^13)` 以下）の way が作られていることを指す。
- 筆と一緒に送ってよい編集は、既存の農地の面と、その面の点の編集だけとする。
- OSM のレイヤーを消していて重なりを判定できない筆（`'unknown'`）は、追加を止める。理由は PLATEAU と同じ `'osm-layer-off'` を使う。重なりを確かめずに追加すると、二重登録になり得るため。
- 大きな面の中の筆（`'large'`）と一部だけ重なる筆（`'partial'`）は、そのまま追加できる。既存の面を切り取る操作と、最初の追加のときの方針の確認は、次の計画で足す。

## Global Constraints

- 筆の処理は、筆のための独立したファイルに置く。upstream のファイル（`commit.js`、`UiRapidInspector.js`、`rapid_accept_feature.js`、`data/core.yaml`）への変更は、呼び出しと文言の追加と、筆の停止を外すことにとどめる。
- changeset のタグの値:
  - `source`: `MAFF japan, Fude dataset <年度>`（年度は筆の `fude:issue_year`。年度が無い筆は `MAFF japan, Fude dataset`）
  - `source_ref`: `https://wiki.openstreetmap.org/wiki/JA:Import/Catalogue/JP_MAFF_farmland_import`
- annotation の `dataUsed` の値: `MAFF Fude Polygon <年度>`。年度が無いときは `MAFF Fude Polygon`。年度は 4 桁の数字のときだけ使う。
- 筆の way の ID の範囲: OSM の ID が `-(10^13)` 以下。API の `FUDE_WAY_ID_OFFSET = 10**13` と同じ値で、名前を付けた定数 `FUDE_WAY_ID_OFFSET` として書く。
- 既存の農地とみなすタグは、前の計画の `utilFudeIsFarmland`（`landuse` が `farmland`、`orchard`、`meadow`、`paddy`）を使う。
- 試験は `npm run build:bundle:modern:dev` のあとに `npm run test:browser` で動かす。
- 英語の文言は `data/core.yaml` に書き、`npm run build:data` で `data/l10n/core.en.json` を作り直す。日本語は `data/l10n/core.ja.json` を手で直す。
- コミットメッセージに `Co-Authored-By` の行を付けない。

## Review Focus

1. 筆を受け入れたあとに取り消したとき。changeset の `source` から筆の値が消え、`source_ref` も、自分で入れた値だけが消える。マッパーが書いた値は残る。Task 1 に試験を置く。
2. 受け入れた筆の形をマッパーが直したとき。筆の way に新しく足した点（小さな負の ID、タグなし）は、筆と一緒に送ってよい。Task 3 に試験を置く。
3. 農地と道路が共有する点を動かしたとき。点の親に農地でない way があれば、混ざった編集として止める。Task 3 に試験を置く。
4. 筆の点の ID は `-(10^17)` を超える大きさで、JavaScript の数の精度を超える。受け入れた筆の osmChange で、ID の文字列が 1 桁も変わらない。Task 2 に試験を置く。
5. `fude:issue_year` が無い筆（古い API の応答）。`dataUsed` は `MAFF Fude Polygon`、`source` は `MAFF japan, Fude dataset` になり、例外を出さない。Task 1 と Task 2 に試験を置く。

---

### Task 1: changeset のタグを組み立てる関数

**Files:**
- Create: `modules/util/fude_changeset_tags.js`
- Modify: `modules/util/index.js`（書き出しの追加）
- Test: `test/browser/util/fude_changeset_tags.test.js`

**Interfaces:**
- Produces:
  - 定数 `FUDE_DATA_USED = 'MAFF Fude Polygon'`、`FUDE_SOURCE = 'MAFF japan, Fude dataset'`、`FUDE_SOURCE_REF`（Global Constraints の URL）。
  - `utilFudeDataUsed(tags: Object) -> string[]`: 筆のタグから annotation の `dataUsed` を作る。
  - `utilFudeYearsUsed(dataUsed: Iterable<string>) -> {used: boolean, years: string[]}`: `editor.sourcesUsed().data` から、筆を使ったかと、使った年度（昇順、重複なし）を取り出す。
  - `utilApplyFudeSourceTags(sources: Set<string>, tags: Object, years: string[])`: `sources` から前に入れた筆の値を除いてから、年度ごとの値を足す。`tags.source_ref` が空なら `FUDE_SOURCE_REF` を入れる。
  - `utilClearFudeSourceTags(sources: Set<string>, tags: Object)`: 筆の値を `sources` から除き、`tags.source_ref` が `FUDE_SOURCE_REF` のときだけ消す。

- [ ] **Step 1: 失敗する試験を書く**

```js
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
  it('年度ごとに source を足し、source_ref を入れる', ...);       // years ['2024','2025'] → 2 つの値と FUDE_SOURCE_REF
  it('年度が無ければ年度なしの値を 1 つ足す', ...);                // years [] → 'MAFF japan, Fude dataset'
  it('前の描画で入れた年度の値を除いてから足し直す', ...);         // sources に 2023 の値 → years ['2025'] で 2023 が消える
  it('マッパーが書いた source と source_ref を残す', ...);         // sources に 'survey'、tags.source_ref に別の URL
});

describe('utilClearFudeSourceTags', () => {
  it('筆の値と自分で入れた source_ref だけを消す', ...);           // 'survey' と、別の URL の source_ref は残る
});
```

- [ ] **Step 2: 試験が落ちることを確かめる**

Run: `npm run build:bundle:modern:dev && npm run test:browser`
Expected: 追加した試験が、関数が無いことで落ちる。

- [ ] **Step 3: `modules/util/fude_changeset_tags.js` に関数を書き、`modules/util/index.js` から書き出す**

筆の `source` の値かどうかは、値が `FUDE_SOURCE` と等しいか、`FUDE_SOURCE + ' '` で始まるかで判定する。

- [ ] **Step 4: 試験が通ることを確かめる**

Run: `npm run build:bundle:modern:dev && npm run test:browser`
Expected: すべて通る。

- [ ] **Step 5: コミットする**

```bash
git add modules/util/fude_changeset_tags.js modules/util/index.js test/browser/util/fude_changeset_tags.test.js
git commit -m "feat(fude): 筆の出典を changeset のタグにする関数を足す"
```

### Task 2: 筆を追加できるようにする

**Files:**
- Modify: `modules/ui/UiRapidInspector.js`（`_fudeDisplayOnlyDisabled` を外す、`_osmLayerOffDisabled` に筆を足す、`acceptFeature` の `dataUsed`）
- Modify: `modules/actions/rapid_accept_feature.js`（`removeMetadata` で `fude:` のタグを外す）
- Modify: `data/core.yaml`、`data/l10n/core.en.json`、`data/l10n/core.ja.json`（`disabled_fude_display_only` と `disabled_fude_display_only_flash` を消す）
- Test: `test/browser/ui/UiRapidInspector.js`、`test/browser/actions/rapid_accept_feature.test.js`（新規）

**Interfaces:**
- Consumes: Task 1 の `utilFudeDataUsed`。前の計画の `FudeService.overlapOf(entityID)`。
- Produces: 受け入れた筆の way は、`fude:` のタグを持たず、ID は筆の窓口の ID のまま（`w-1000000000xxxx`）。受け入れの annotation の `dataUsed` は `utilFudeDataUsed(datum.tags)`。

- [ ] **Step 1: 失敗する試験を書く**

`test/browser/ui/UiRapidInspector.js` の `describe('fude candidates')` を書き換える。

```js
it('筆を追加できる', () => {          // overlapOf が 'none' → isAcceptFeatureDisabled() が null
});
it('大きな面の中の筆も追加できる', () => {   // overlapOf が 'large' → null
});
it('重なりを判定できない筆は osm-layer-off で止める', () => {  // overlapOf が 'unknown' → 'osm-layer-off'
});
it('受け入れの annotation の dataUsed に年度を入れる', () => {  // datum.tags['fude:issue_year'] = '2025' → 'MAFF Fude Polygon 2025'
});
```

`test/browser/actions/rapid_accept_feature.test.js` を新しく作る。

```js
it('fude: で始まるタグを外し、ほかのタグは残す', () => {
  // 外部のグラフ: way w-10000000000001（landuse=farmland、farmland=paddy、crop=rice、fude:polygon_uuid、fude:issue_year）と
  // node n-100000000000000000 から n-100000000000000003
  // → 受け入れたあとの way のタグは { landuse: 'farmland', farmland: 'paddy', crop: 'rice' }
});
it('筆の大きな負の ID を 1 桁も変えずに osmChange に書く', () => {
  // 受け入れたグラフの差分から osmChangeJXON を作り、create の node の '@id' に
  // '-100000000000000003' がそのまま含まれる
});
```

- [ ] **Step 2: 試験が落ちることを確かめる**

Run: `npm run build:bundle:modern:dev && npm run test:browser`
Expected: 追加した試験が落ちる。osmChange の試験は、今のままでも通るかもしれない。通った場合は、精度の問題が無いことの確認として残す。

- [ ] **Step 3: 実装する**

- `_fudeDisplayOnlyDisabled` と、`fude-display-only` を扱う箇所をすべて消す（`grep -n "fude-display-only\|_fudeDisplayOnlyDisabled\|fude_display_only" modules` で 0 件になる）。
- `_osmLayerOffDisabled` で、`datum.__service__ === 'fude'` かつ `context.services.fude?.overlapOf?.(datum.id) === 'unknown'` のときに `'osm-layer-off'` を返す。
- `acceptFeature` の annotation で、筆のときは `dataUsed: utilFudeDataUsed(datum.tags)` にする。`editor.perform` の前に読む。
- `removeMetadata` で、`entity.tags` のキーのうち `fude:` で始まるものを消す。

- [ ] **Step 4: 試験が通ることを確かめる**

Run: `npm run build:data && npm run build:bundle:modern:dev && npm run test:browser`
Expected: すべて通る。

- [ ] **Step 5: コミットする**

```bash
git add modules/ui/UiRapidInspector.js modules/actions/rapid_accept_feature.js data/core.yaml data/l10n/core.en.json data/l10n/core.ja.json test/browser/ui/UiRapidInspector.js test/browser/actions/rapid_accept_feature.test.js
git commit -m "feat(fude): 筆を追加できるようにし、内部のタグを外して年度を残す"
```

### Task 3: 混ざった編集の送信を止め、changeset に出典を付ける

**Files:**
- Modify: `modules/services/FudeService.js`（`hasMixedEdits` と `FUDE_WAY_ID_OFFSET`）
- Modify: `modules/ui/commit.js`（`getUploadBlockerMessage` と `updateSessionChangesetTags` の呼び出し）
- Modify: `data/core.yaml`、`data/l10n/core.en.json`、`data/l10n/core.ja.json`（`commit.fude_mixed_message`）
- Modify: `docs/fude.ja.md`
- Test: `test/browser/services/FudeService.test.js`

**Interfaces:**
- Consumes: Task 1 の `utilFudeYearsUsed`、`utilApplyFudeSourceTags`、`utilClearFudeSourceTags`。前の計画の `utilFudeIsFarmland`。
- Produces: `FudeService.hasMixedEdits() -> boolean`: `editor.difference()` に筆の way の作成があり、かつ筆と一緒に送ってよくない編集があれば true。

一緒に送ってよい編集は、次のどれかに当たる地物の作成、変更、削除とする。

- way と relation: 変更の前か後のタグが `utilFudeIsFarmland` に当たる。
- node: 変更の前と後のどちらにもタグが無く、変更の後のグラフと前のグラフで親の way が 1 本以上あり、親の way がすべて農地のタグを持つ。

- [ ] **Step 1: 失敗する試験を書く**

```js
describe('hasMixedEdits', () => {
  it('筆だけの編集では false', ...);
  it('筆と既存の農地の面の変更だけなら false', ...);
  it('筆に新しく足した点（小さな負の ID、タグなし）は false', ...);
  it('筆と建物の編集が混ざれば true', ...);
  it('筆とタグ付きの点の作成が混ざれば true', ...);
  it('農地と道路が共有する点を動かせば true', ...);
  it('筆を含まない編集では、何が混ざっていても false', ...);
  it('差分が読めないときは false を返し、例外を出さない', ...);   // 送信を止めるのは確かに混ざっているときだけ
});
```

- [ ] **Step 2: 試験が落ちることを確かめる**

Run: `npm run build:bundle:modern:dev && npm run test:browser`
Expected: 追加した試験が落ちる。

- [ ] **Step 3: 実装する**

- `FudeService.hasMixedEdits()` を書く。親の way は、変更の後の `editor.staging.graph` と、変更の前の `editor.base.graph` の両方で `parentWays(node)` を見る。
- `commit.js` の `getUploadBlockerMessage()` で、エラーの確認のあと、コメントの確認の前に、`context.services.fude?.hasMixedEdits?.()` が true なら `l10n.t('commit.fude_mixed_message')` を返す。
- `commit.js` の `updateSessionChangesetTags()` で、`used.data` から `utilFudeYearsUsed` で筆の使用を読み、使っていれば `utilApplyFudeSourceTags`、使っていなければ `utilClearFudeSourceTags` を呼ぶ。PLATEAU の処理の直後に置く。
- 文言:
  - en: `Fude polygon edits must be uploaded in their own changeset. Undo either the Fude polygons or the other edits before uploading.`
  - ja: `筆を含む編集は、ほかの編集と別の changeset で送ります。筆か、ほかの編集のどちらかを取り消してから送ってください。`
- `docs/fude.ja.md` の冒頭の「OSM に追加することはまだできません」を直し、「OSM に送る」の節を足す。changeset のタグ、`fude:` のタグを外すこと、混ざった編集を止めること、OSM のレイヤーを消しているときは追加できないことを書く。

- [ ] **Step 4: 試験が通ることを確かめる**

Run: `npm run build:data && npm run build:bundle:modern:dev && npm run test:browser && npm run lint`
Expected: 試験がすべて通り、lint のエラーが 0。

- [ ] **Step 5: コミットする**

```bash
git add modules/services/FudeService.js modules/ui/commit.js data/core.yaml data/l10n/core.en.json data/l10n/core.ja.json docs/fude.ja.md test/browser/services/FudeService.test.js
git commit -m "feat(fude): 筆と農地以外の編集が混ざった送信を止め、changeset に筆の出典を付ける"
```

### 手元での確認（コントローラが行う）

手元の Rapid と手元の API（富山市）で、次のことを確かめる。OSM への送信はしない。

- 筆を選んで追加でき、追加した way のタグに `fude:` が無い。
- 送信の画面の changeset のタグに `source=MAFF japan, Fude dataset <年度>` と `source_ref` が入る。追加を取り消すと消える。
- 筆と建物の編集を混ぜると、送信のボタンが押せず、理由の文言が出る。
- 送信の画面の「変更をダウンロード」で得た osmChange で、筆の点の ID が窓口の ID と同じ。

実際の OSM への送信（大きな負の ID を OSM の API が受け付けるか）は、ここでは確かめない。
試行の最初の送信で利用者が確かめる。
