# 筆ポリゴンの層の出し方（試行）

農林水産省の筆ポリゴン（田と畑の区画）を、Rapid の地図に表示する層です。
試行の間は層の一覧に出さず、URL で指定したときだけ表示します。
筆を選ぶことはできますが、OSM に追加することはまだできません。

## 表示する

URL のハッシュの `datasets` に `fudeJapan` を書きます。

```
https://<Rapid の URL>/#map=17.00/36.7323/137.3099&datasets=fudeJapan
```

ほかのデータセットと一緒に出すときは、`datasets=plateauJapan,fudeJapan` のようにカンマで区切ります。
`datasets` を書くと既定のデータセットは有効にならないので、使うものをすべて並べます。

筆はズーム 16 以上で取得し、描きます。
この値は仮のもので、試行の地域で決め直します。

## 手元の API を使う

`fude_api_url` で、筆を読む窓口を差し替えられます。

```
http://127.0.0.1:8080/#map=17.00/36.7323/137.3099&datasets=fudeJapan&fude_api_url=http://127.0.0.1:8000/api/mapwithai/fude
```

窓口は `nyampire/rapid_plateau_api` の `GET /api/mapwithai/fude` です。
窓口が 1 回に返す筆の数には上限があり、上限で切られたときはブラウザのコンソールに警告が 1 回出ます。
