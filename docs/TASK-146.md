# TASK-146 デモで選出から終了・再開までの操作を通す

## 目的と範囲

開発用の合成場面を使い、選出・計算・推定・終了・次戦開始までをChromiumの1本のE2E試験で通す。個別の判定表や境界・失敗例は既存の単体・画面・E2E試験を再利用し、実装、公開API、DB、認証、同期、永続保存、本番配信は変更しない。

## 追加した試験

- `tests/e2e/demo-entry.spec.ts` に、選出前の場面で3体を選出順に選び、対戦開始後に選出順・双方のダメージ計算・推定候補と合成観測を確認する試験を追加した。
- 同じ試験で、終了確認の確定後に結果・理由・タグ・メモを表示し、「選出から次の対戦を始める」で選出前へ戻り、前の結果を表示せず3体を選び直して次の対戦を開始することを確認する。
- 一連の操作で、`/api/`、通常画面の `main`・`shellGate`、`sw.js` を要求せず、`localStorage` とIndexedDBへ書き込まないことを確認する。
- 既存の「通常起動と本番の配信物にデモを含めない」試験が、`apps/web/dist` の `.js`・`.html`・`.json`・`.webmanifest`・`.css` と `sw.js` を走査し、デモの画面・合成データ・固定battle IDが含まれないことを確認する。
- `README.md` に、合成場面の一連の操作と本番ビルド・PWAへの混入確認をChromiumのE2E試験で行うことを記録した。

## 検証結果

2027年1月1日に現在の作業ツリーで次を確認した。

- `./node_modules/.bin/biome check tests/e2e/demo-entry.spec.ts` は成功した。`README.md` と本記録はBiomeの対象外である。
- `node --run typecheck` は成功した。
- `TMPDIR="$PWD/.cache/task146-unit-tmp" ./node_modules/.bin/vitest run apps/web/src/demo --coverage.enabled=false` は5ファイル51件が成功した。
- `node --experimental-strip-types --test scripts/pwa/shell.test.mjs` は17件が成功した。
- `node --run build` は成功し、既存の500 kB超チャンク警告だけが残った。`apps/web/dist` にデモ題名・`demo.html`・`src/demo/`・合成battle IDの参照がないことを確認した。
- `TMPDIR="$PWD/.cache/task146-e2e-tmp" ./node_modules/.bin/playwright test tests/e2e/demo-entry.spec.ts --project=chromium --list` は21件を認識し、追加した統合試験を含んだ。
- 統合試験の実ブラウザ実行は、ビルド前は配信物未生成、ビルド後はWebサーバー起動時の `listen EPERM: operation not permitted 127.0.0.1` で停止した。実ブラウザ結果は未確認であり、CIの `make check-browser` または親Runnerに委ねる。成功としては扱わない。
- `git diff --check` は成功した。
- `make check` は親Runnerの標準検証に委ねる。実装と公開API・DBは変更していないため、D1試験の対象外である。

## 未確認事項

- 追加したChromium統合試験の実ブラウザ結果。
- 親Runnerの `make check` とCIの `make check-browser` の結果。

## 差分

比較元は作業開始時の `origin/main`（`99ae038`）。実装・設定・データは0行、試験は `tests/e2e/demo-entry.spec.ts` の追加164行・削除1行（既存の混入試験の拡張子条件1行を更新）、文書は `README.md` の追加1行と本記録で、既存の合成場面・画像モック・推定Worker観測・判定表を再利用した。
