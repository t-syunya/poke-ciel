# TASK-58 選出・開始・再開の日本語化

選出・対戦開始・保存再開の画面状態を日本語で表示し、入力不足と保存対戦の復元失敗を
日本語で案内する。内部の `battle.status`、`data-phase`、保存形式、同期APIは変更しない。

## 受入条件と確認方法

| 受入条件 | 確認内容 |
|---|---|
| 画面状態の日本語表示 | `tests/e2e/battle-workspace.spec.ts` の構築準備試験で、選出時に「選出中」、開始後と保存再開後に「対戦中」と表示され、`data-phase` がそれぞれ `preparing`、`active` のままであることを確認する。 |
| 空IDで「開く」 | 同じ試験で、構築IDと保存対戦IDが空のまま「開く」を押すと「構築IDまたは保存対戦IDを入力してください。」を表示し、APIへの読み取り・作成・保存要求が発生せず、編集画面を開かないことを確認する。端末の読み取り・保存を呼び出さないことは `BattleWorkspace.test.tsx` で確認する。 |
| 保存対戦の復元失敗 | 保存中試験で、操作可能な対戦中に理由とメモを入力し、存在しない保存対戦IDを404で拒否すると「保存した対戦を復元できませんでした。保存対戦ID・接続状態を確認してください。保存済みのデータと未保存の入力は保持しています。」が表示され、入力値が残ることを確認する。終了後の再読込でも同じ案内と「終了: unknown」の保持を確認する。未保存入力時は対戦を開く欄が無効であることを `BattleWorkspace.test.tsx` で確認する。 |
| 端末読取・保存失敗の区別 | 構築準備後に端末読取を失敗させても対戦中の理由・メモと表示中の対戦を保持し、既存の操作・保存失敗案内を表示する。クラウド取得後の端末保存競合では既存の「別タブとの競合」を含む案内と表示中の対戦を維持する。これらを `BattleWorkspace.test.tsx` と構築準備試験で確認する。 |

既存の正常・境界・失敗シナリオへ確認を追加し、新しいE2E試験は増やしていない。

## 変更文書

- `docs/battle-workspace-flow.md`: 日本語の状態表示、内部値の維持、空IDと復元失敗時の仕様、E2Eの確認範囲を追記した。
- `docs/TASK-58.md`: 本報告を追加した。

## 検証

- `node_modules/.bin/biome check apps/web/src/BattleWorkspace.tsx apps/web/src/BattleWorkspace.test.tsx tests/e2e/battle-workspace.spec.ts`: 成功。
- `TMPDIR="$PWD/node_modules/.cache/task-58-tmp" node_modules/.bin/vitest run apps/web/src/BattleWorkspace.test.tsx`: 36件成功。
- `node_modules/.bin/tsc --noEmit -p tsconfig.json`: 成功。
- 標準検証の `make check` は、最終差分に対して親Runnerが実行する。
- Chromium E2Eの対象2件は、プレビューサーバーの起動が `listen EPERM 127.0.0.1:45173` で停止し、実行できなかった。最終差分では一時領域を作業領域内に置いて再実行したが、同じエラーで停止した。テストの記述とBiome・型検査までは確認しており、Chromium実行はPRの `make check-browser` または `node --run test:e2e -- tests/e2e/battle-workspace.spec.ts --project=chromium` に委ねる。
