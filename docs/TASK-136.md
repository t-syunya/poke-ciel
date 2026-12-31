# TASK-136 開発デモ｜選出画面で合成パーティから3体を選ぶ

## 目的と範囲

開発用デモの選出画面で、合成パーティの6枠から3体を選び、対戦を開始できるようにする。対象は `BattleWorkspace`、`battlePreparation`、合成構築、対応する単体・画面・E2E試験、README、本記録とする。初期表示の対戦中は維持し、再読込時はメモリ内のデモ記録を新しく作る。通常版の認証・保存・同期・計算Worker、公開API、DB、依存関係は変更しない。

## 設計

- 合成3場面の自軍を6枠にし、既存の合成個体と `alpha`・`beta` から独立した6体を構築する。既存の2種族だけで6枠を表すため、デモ専用ルール `syntheticdemo` では種族の重複だけを許可し、持ち物の重複は従来どおり禁止する。共有の `m04-catalog.json` は変更せず、`apps/web/src/demo/catalog.ts` が共有fixtureを検証して複製し、デモ専用カタログを構築する。デモの起動・部品例・対戦store・カタログ試験だけがこのカタログを使う。
- `selectDemoBattleMember` は選出時に現在の選出順へ追加し、解除時は残りの順番を1から詰める。4体目の選出は拒否し、元の入力を変更しない。選出処理と表示文言は `apps/web/src/demo/selection.ts` に置き、デモの起動エントリが `BattleSelectionPolicy` として渡す。通常版の `BattleWorkspace` はデモ処理を静的参照しない。
- `demoBattleStartBlockedReason` は未選出、選出順の重複、4体目、相手未入力、順序不正を判定する。`BattleEditorView` が選出規則を使うのは選出中の自軍だけで、開始不可の理由を表示しつつ入力を保持する。3体選出済みでは未選出枠の操作を無効にする。開始時は選出順1番を自軍の場へ反映し、対戦中は選出規則を使わず、既存の選出状態・選出順編集を維持する。
- 選出画面は本体の6枠一覧、選出操作、選出順表示、対戦開始ボタンを使う。初期表示は先頭の対戦中のままで、保存対戦一覧から選出前の場面を開く。

## 検証結果

2026年12月31日に現在の作業ツリーで次を確認した。

- `TMPDIR="$PWD/.cache/tmp" ./node_modules/.bin/vitest run apps/web/src/demo/data.test.ts apps/web/src/demo/battles.test.ts apps/web/src/demo/catalog.test.ts apps/web/src/battlePreparation.test.ts apps/web/src/BattleWorkspace.test.tsx --coverage.enabled=false` は5ファイル148件が成功した。共有fixtureを変更しないデモ専用カタログ、6枠の合成構築、先発順、解除後の繰上げ、4体目拒否、開始不可理由、相手解除後の入力保持と再入力、先発解除後の開始時に選出順1番を自軍の場へ反映し未選出個体が残らないこと、初期対戦中の既存選出編集を確認した。
- `node --run lint` は373ファイルを検査して成功し、`node --run typecheck` と `node --run build` も成功した。ビルドした `apps/web/dist` にデモ固有の開始不可文言、`syntheticdemo`、選出例外文言が含まれないことを確認した。
- 変更したE2E試験は `tests/e2e/demo-entry.spec.ts` の本番配信物検査にデモ固有文言と `syntheticdemo` の不在確認を追加し、選出試験に相手解除・再入力時の開始可否と選出保持を追加した。実ブラウザ試験はサンドボックスのTCP待受け制限があるため実行せず、CIの `make check-browser` に委ねる。選出操作の実ブラウザ結果は未確認である。
- `make check` はサンドボックスで試行した。`scripts/automation/check-scope.test.mjs` は `/private/tmp` にGitリポジトリを作れず失敗し、並列実行中の `tests/auth-spike.test.ts` は5秒でタイムアウトした。後者は単独実行で2件成功した。標準検証の最終判定は親Runnerの `make check` に委ねる。

## 差分

比較元は共有変更一覧と一致する `ad5be1b`。実装・データは共通の `BattleWorkspace.tsx` と、デモ側の `demo/catalog.ts`・`demo/battles.ts`・`demo/selection.ts`・`demo/start.ts`、部品例、対戦fixtureとする。共有の `m04-catalog.json` は比較元から変更しない。試験はカタログ・対戦store・準備・画面・E2Eの各層で、デモ専用カタログ、選出状態、対戦中の回帰、部品一覧の6枠対応、本番配信物への非混入を確認する。文書はREADME、本記録、Backlog原文とする。

実装・データは339行、試験は504行、文書は57行、合計900行である。主因は6枠の合成構築、デモ専用カタログと選出規則の開発エントリへの隔離、受入条件の単体・画面・E2E回帰、部品例のE2E調整とデモ選出のE2E追加、対戦中の既存操作を守る回帰試験の追加である。別責務の実装は含まない。
