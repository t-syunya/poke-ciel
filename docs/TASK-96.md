# TASK-96 開始判定を選出画面に接続し違反時は選出を保持する

## 目的と範囲

「対戦開始」の明示操作時だけ、固定したカタログと対戦ルールで自軍の開始時構築を再検査する。違反・未対応・カタログ不在では開始せず、選出・相手入力・Undoを保持する。適合時だけ対戦を開始し、保存済み対戦の復元には開始判定を課さない。

対象は `apps/web/src/BattleWorkspace.tsx` と画面・E2E試験に限定する。保存形式、DB、公開API、計算処理、依存関係は変更しない。

## 動作条件

- 判定は既存の `checkBattleStart` と `checkTeam` を使い、`battle.versions.rulesetId` の固定ルールを適用する。
- `legal` と `unrestricted` だけを開始可能とし、`illegal` と `unsupported` は理由を表示して editor を変更しない。
- 判定不能でも editor を変更せず、再操作時に最新の editor とカタログで再判定する。
- 保存済み active 対戦と、開始操作なしの preparing 復元は判定しない。

## 検証

- `apps/web/src/BattleWorkspace.test.tsx` 79件、`apps/web/src/battlePreparation.test.ts` 15件、`scripts/domain/battle.test.mjs` 4件が成功した。
- 変更3ファイルの `biome check`、ルートと `apps/web` の `tsc --noEmit` が成功した。
- `playwright test tests/e2e/battle-workspace.spec.ts --list` は15件を認識した。Chromium実行はプレビュー起動時の `listen EPERM` で停止し、CIの `make check-browser` に委ねる。
- `make check` 全体は親Runnerの標準検証に委ねる。API・DBを変更しないため `node --run test:d1` は対象外とする。

変更規模は追加280行・削除5行の計285行である（実装29追加・5削除、画面試験84追加、E2E試験144追加、本記録23追加）。
