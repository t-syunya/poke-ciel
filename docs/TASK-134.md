# TASK-134 開発入口で本体の対戦画面に合成状態を渡す

## 目的と範囲

開発用の `/demo.html` から、合成対戦と対応カタログを本体の `BattleWorkspace` に渡して表示する。対象は `apps/web/src/demo/start.ts`、`tests/e2e/demo-entry.spec.ts`、`README.md`、本記録とする。公開API、DB、認証、通常画面の保存・同期、依存関係は変更しない。

## 設計

- `start` は合成データとメモリ内のデモ記録を初期化し、先頭の対戦とカタログから `prepareInitialBattle` で `BattleWorkspaceInitialState` を作る。
- 成功時は本体の `BattleWorkspace` に `initialBattle` と `localBattle` を渡して描画する。共有の `styles.css` を読み込み、デモ専用の対戦画面やスタイルは追加しない。
- `session` にはメソッドを持たない空オブジェクトを渡し、`owner="demo"` とする。`BattleWorkspace` は `initialBattle` と `localBattle` の指定時、IDB・同期・クラウド復元・推定取得を実行せず、手動編集をメモリ内のデモ記録へ保存する。
- 合成データ、対戦記録、カタログ、初期状態のいずれかの初期化に失敗した場合は描画前に例外を送出し、デモ記録を閉じる。`demo.html` の既存処理が「デモを開始できませんでした。」を表示し、通常画面や実API・実保存へ切り替えない。
- `battleSync` と通常の認証・保存経路は変更しない。通常版の未ログイン表示とログイン要件も維持する。

## 検証結果

2026年12月31日に `refs/remotes/origin/main`（`f8de513`）を統合した現在の作業ツリーで次を確認した。

- `TMPDIR="$PWD/.cache/task134-tmp" ./node_modules/.bin/vitest run apps/web/src/BattleWorkspace.test.tsx apps/web/src/battlePreparation.test.ts apps/web/src/demo/battles.test.ts apps/web/src/demo/catalog.test.ts apps/web/src/demo/data.test.ts apps/web/src/demo/inference.test.ts --coverage.enabled=false` は6ファイル142件が成功した。初期状態表示、メモリ内保存、デモデータ検証、実保存・同期の非実行、推定Workerへの合成観測の受け渡しを含む。
- `TMPDIR="$PWD/.cache/task134-tmp" ./node_modules/.bin/biome check apps/web/src/demo/start.ts tests/e2e/demo-entry.spec.ts apps/web/src/demo/inference.ts apps/web/src/demo/inference.test.ts` と `cd apps/web && node --run typecheck` は成功した。`node --run build` も成功し、既存の500 kB超チャンク警告だけが残る。本番ビルドにデモ画面は含まれない。
- `tests/e2e/demo-entry.spec.ts` に、未ログインでの本体 `BattleWorkspace` 初期表示、メモリ内編集、開始処理・合成データ・対戦記録・カタログの初期化失敗時の停止、デモからのAPI等の要求ゼロ、通常版のログイン表示維持、本番配信物からの除外を確認する契約を置いた。
- `TMPDIR="$PWD/.cache/task134-tmp" ./node_modules/.bin/playwright test tests/e2e/demo-entry.spec.ts --project=chromium --list` は7件を認識した。`--list` を外した実行では、サンドボックスのローカル待受け制限により Web サーバー起動時に `listen EPERM: operation not permitted 127.0.0.1` となり、ブラウザ試験を開始できなかった。実ブラウザ結果は未確認であり、待受け可能な CI の `make check-browser` または親 Runner に委ねる。

## 変更範囲

比較元は `refs/remotes/origin/main`（`f8de513`）。実装は `apps/web/src/demo/start.ts`、試験は `tests/e2e/demo-entry.spec.ts`、文書は `README.md` と本記録とする。既存の合成データ、初期状態、`BattleWorkspace`、メモリ内デモ記録を再利用し、`battleSync` や公開APIは変更していない。競合した推定Workerの試験は、本体 `BattleWorkspace` の表示を待ってから推定Workerへ合成観測を渡す内容を確認する形で統合した。
