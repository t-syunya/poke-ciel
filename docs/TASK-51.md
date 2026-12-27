# TASK-51 履歴取り込み時のIDと参照をメモリ上で張り替える

`packages/history/src/import-json.ts` の `remapHistoryIds` は、検査済みの
`HistoryExport` を複製し、履歴取込で使う新UUIDへメモリ上で張り替える。
DB、公開API、画面、同期層への書込は行わない。入力は終了済み対戦だけの
版付き履歴として再検証し、元の値とネストした値を変更しない。

| 対象 | 対応規則 | 失敗条件 |
|---|---|---|
| 対戦ID | 各対戦を一意な新UUIDへ張り替える | 既存IDとの衝突、生成IDの重複、大小文字差を含む対戦ID重複 |
| パーティID | 同じ旧パーティIDを同じ新UUIDへ解決する | 不正UUID、生成IDの衝突・重複 |
| メンバーID | 同じ旧メンバーIDを同じ新UUIDへ解決し、判明情報の `pokemonId` を対応付ける | 参照欠落・不一致、同一対戦内の重複、生成IDの衝突・重複 |
| 開始時構築ID | 同じ旧構築IDを同じ新UUIDへ解決する | 生成IDの衝突・重複 |

新IDは呼び出し側の生成関数から取得し、未指定時は `crypto.randomUUID` を使う。
生成結果はUUIDとして検証し、入力に存在する旧IDや別対象へ割り当て済みの新IDと
一致した場合は再利用しない。空の履歴では生成関数を呼ばず、空の履歴を返す。
成功時は既存契約どおり開始日時降順・同日時は新ID昇順に正規化し、ID以外の値は保持する。

## 検証

`tests/history-import-remap.test.ts` が正常系、空履歴、共有IDの対応維持、
参照欠落・重複、生成ID衝突、不正UUID、入力不変、出力の分離を確認する。
依存パッケージ未導入の環境では、Nodeの型ストリップ実行と最小のVitest互換ランナーで
同ファイル6件、既存の履歴JSON検査・書き出し・検索試験63件、ドメイン契約24件が成功した。
`make check`は実行したが、`pnpm`と`node_modules`がなく、lintで`biome: command not found`となり
停止した。Biome、型検査、Vitest全体、buildは未実行であり、親Runnerの`make check`とPR CIで確認する。
画面、DB、公開APIの変更はないためChromium・D1の追加試験はない。
