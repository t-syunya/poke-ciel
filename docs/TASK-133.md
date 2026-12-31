# TASK-133 合成観測をデモの推定Workerに渡す

## 目的と範囲

開発用デモの型推定で、既存の合成観測を本体の推定処理と推定Workerへ渡す。対象は
`apps/web/src/demo/inference.ts`、対応する単体試験、README、本記録とする。推定根拠の画面表示と、
切り替え後に古い結果を捨てる処理は後続へ残す。

実API・認証・同期・永続保存・本番配信・実データへの切り替えは扱わない。公開API、DBスキーマ、
認証方式、本番依存は変更しない。

## 実装

- `runDemoInference` は `createSyntheticInference` の観測と判明情報を既存スキーマで受け取り、
  固定のデモ用 `TemporaryEnvelope` に包んで既存の `runObservationInference` へ渡す。
- カタログはデモのメモリストアから観測と同じ dataVersion で読み込み、推定Workerは既存の
  `startInferenceWorker` を使う。環境統計の読み込み関数は渡さず、実APIや統計取得を呼ばない。
- 未対応のルールセットでも、本体の推定Workerが保存時の候補を保持する既存動作をそのまま使う。
- 画面表示、デモ開始処理への接続、後続の古い結果破棄は追加しない。

## 受入条件の確認

- 本体推定処理に合成入力を渡す: 推定結果へ合成観測のIDが届き、未検証観測として候補が残ることを
  単体試験で確認した。
- 未対応時の候補保持: 未対応のルールセットでは保存構築1件が候補に残り、探索範囲が
  `saved-build`、打切り理由が `generation-visit-limit` になることを確認した。
- 実API・統計fetchゼロ: 推定を完走させても `fetch` が呼ばれず、結果の `metaVersion` が
  `null` になることを確認した。
- 画面表示は後続: デモ画面と開始処理は変更していない。

## 検証結果

2026年12月31日に現在の作業ツリーで次を確認した。

- `TMPDIR="$PWD/.cache/task133-tmp" ./node_modules/.bin/vitest run apps/web/src/demo/inference.test.ts --coverage.enabled=false`
  は2件が成功した。
- `TMPDIR="$PWD/.cache/task133-tmp" ./node_modules/.bin/vitest run apps/web/src/demo/data.test.ts apps/web/src/demo/battles.test.ts apps/web/src/demo/catalog.test.ts apps/web/src/demo/inference.test.ts tests/inference-fixture.test.ts --coverage.enabled=false`
  は5ファイル37件が成功した。
- 変更した実装・試験への `./node_modules/.bin/biome check` と `node --run typecheck` は成功した。
- `node --run build` は成功した。既存の500 kB超チャンク警告はあるが、`apps/web/dist` の13ファイルに
  `demo.html` やデモ推定コードの混入はなかった。
- `TMPDIR="$PWD/.cache/task133-pw" ./node_modules/.bin/playwright test tests/e2e/demo-entry.spec.ts --project=chromium --list`
  は5件を認識した。実ブラウザの実行はローカルのTCP待受け制限があるため行わず、既存CIの
  `make check-browser` に委ねる。同試験はデモ入口の分離と本番配信物への非混入を対象にしている。
- `make check` は親Runnerの標準検証に委ねる。API・DBを変更しないためD1試験は対象外である。

## 変更規模

比較元は HEAD `ebfa89d`。実装46行、試験155行、文書51行（README 1、本記録50）、Backlog原文29行で、
合計281行である。画面表示や別責務は含まない。
