# TASK-132 合成対戦から本体対戦画面の初期状態を組み立てる

## 目的と範囲

合成対戦の保存行と対応するカタログを、本体の `BattleWorkspace` が表示できる初期状態へ変換する。対象は `battlePreparation`、`BattleWorkspace`、対応する単体試験、本記録とする。開発用の開始処理から画面へ渡す接続、実API、認証、同期、永続保存、公開API、DB、依存関係は変更しない。

## 設計

- `prepareInitialBattle` は合成対戦の行と `BattleCatalog` を受け取り、`BattleWorkspaceInitialState` を返す。行は `parseBattleEditor` と ID・履歴の検証を通し、カタログは複製して返す。
- 既存の `opponentBaseline` と `battleCalculations` を使い、カタログ版、対応エンジン版、計算対象の種族、入力最大HPと計算用構築の一致を確認する。最新状態、対象枠、対象HP行などが欠ける場合は初期状態を作らない。
- `BattleWorkspace` の `initialBattle` に初期状態を渡すと、保存行、種族、カタログ、技・特性・持ち物を最初の表示に使う。IDB の通常復元、クラウド同期、推定取得、端末のレイアウト設定保存は実行しない。
- 開発用の開始処理 `apps/web/src/demo/start.ts` は変更せず、後続タスクへ接続を残す。

## 検証結果

2026年12月31日に現在の作業ツリーで次を確認した。

- `TMPDIR="$PWD/.cache/task132-tmp" ./node_modules/.bin/vitest run apps/web/src/BattleWorkspace.test.tsx apps/web/src/battlePreparation.test.ts apps/web/src/components/ComponentCatalog.test.tsx --coverage.enabled=false` は3ファイル126件が成功した。正常な初期状態、データ版不一致・未対応エンジン版・種族・最大HP・対象・HP行の欠損、入力元との独立、初期表示、復元・同期・認証の非実行を確認した。
- 変更したファイルの `./node_modules/.bin/biome check` と `node --run typecheck` は成功した。
- `node --run build` は成功した。既存の500 kB超チャンク警告は残る。通常ビルドにデモ用の起動処理は追加していない。
- `components.html` の部品一覧に `BattleWorkspace` の読み取り専用・メモリ内保存の2状態を追加し、`tests/e2e/component-catalog.spec.ts` で合成初期状態の表示と編集可否を確認する。Chromium E2E はサンドボックスのTCP待受け制限で起動できなかったため、CIまたは親Runnerの `make check-browser` に委ねる。開発用の開始処理から画面へ渡す接続は追加していない。

## 差分

比較元は `80cedd1`。実装は `battlePreparation.ts`、`BattleWorkspace.tsx`、`components/examples/battleWorkspace.tsx`、試験は `battlePreparation.test.ts`、`BattleWorkspace.test.tsx`、`ComponentCatalog.test.tsx`、`tests/e2e/component-catalog.spec.ts`、文書は本記録とBacklog原文とする。見積もり237行に対して、正常系と対象・HP・版・欠損の回帰を単体で分け、Chromium確認用の部品例とE2Eを追加したため試験が増える。別責務の実装は含めない。
