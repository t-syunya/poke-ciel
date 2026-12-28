# TASK-81 履歴JSONの出力と取込プレビューを表示する

対戦履歴画面の検索結果から、既存の `exportHistoryJson` で版付き履歴JSONを保存できる。JSONには現在の検索条件に一致した本人の終了済み対戦だけを含め、空結果も `schemaVersion: 1` の空配列として出力する。
画面のファイル選択は、ファイルのサイズを確認した後、`arrayBuffer()` の内容を fatal UTF-8 として復号し、`parseHistoryJson` でローカル検査する。成功時に「取込候補: N件」、形式・版・項目の不正時に「履歴JSONを読み込めません。」を表示する。1,048,576 bytesを超えるファイルは読込前に拒否し、上限と検索条件を絞って出力し直す方法を表示する。取消で表示を消し、連続選択時は最新の結果だけを反映する。
保存・確認操作、`/api/history/import` への要求、DB・API・認証・一時推定の保存形式は変更しない。プレビューと取消のどちらでも通信せず、本人限定・7日削除・原本保持を維持する。

## 検証

- `apps/web/src/SyncStatus.test.tsx`: JSON出力（絞り込み・空・取得中/失敗時の非表示）、取込プレビュー（成功・0件・不正JSON・不正UTF-8・正当な置換文字・上限ちょうど・上限超過の専用案内・取消・連続選択の成功/失敗）、書込要求ゼロ。
- `./node_modules/.bin/vitest run apps/web/src/SyncStatus.test.tsx`: 33件成功。
- `node --run typecheck`（`apps/web`）、Biome check: 成功。
- `make check`: lint、型検査、Vitest 62ファイル757件、各Node単体検証、buildが成功。
- `make check-browser` と `test:d1` は未実行。
