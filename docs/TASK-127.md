# TASK-127 部品カタログ: 技と与被ダメージの状態一覧

開発専用の `/components.html` に、本体の `BattleDamageDisplay` を使った与ダメージ・被ダメージの表示例を追加する。
合成入力だけを使い、実Workerや本体の計算を起動・置換せず、認証・実API・永続保存・同期には接続しない。

## 表示

例名を `BattleDamageDisplay` とし、見出しを「表示例: 実際の状態で計算」とする。与ダメージ「10まんボルト」通常と被ダメージ「フレアドライブ」急所の2行を次の5状態で表示する。

|状態|合成入力|期待する表示|
|---|---|---|
|通常範囲|検証済みの成功結果|与ダメージ `185–211`、被ダメージ `42–56`|
|計算中|計算中|両行の数値を `—` にし、「計算中」を表示する|
|未対応|未対応結果|両行に「未対応・候補を除外しません」を表示する|
|失敗|失敗|再試行案内を出し、両行の数値を `—` にして通常範囲の旧値を残さない|
|未検証警告|未検証の部分結果|与ダメージ `170–196`、被ダメージ `36–48` と参考値の警告を表示する|

## 制約

- 開発専用の `/components.html` に限定し、通常画面への導線、本番配信、PWAには含めない。
- 本体の既存部品と `workspaceStyles` を再利用し、専用の共通部品や共通スタイルを追加しない。
- 合成データだけを使い、表示例であることを明示して、本体の計算結果を置き換えない。
- 認証・実API・永続保存・同期・Workerに接続せず、公開API・DB・依存関係を変更しない。

## 実装・試験・検証

- `apps/web/src/components/examples/battleDamageDisplay.tsx` に5状態の合成例を置き、`examples/index.ts` に登録する。
- `ComponentCatalog.test.tsx` で登録順、5状態、技名、通常・急所、ダメージ範囲、計算中、未対応、失敗時の数値抑止、未検証警告を確認する。
- `tests/e2e/component-catalog.spec.ts` で実ブラウザ上の一覧、各状態の表示、警告を確認する。
- `TMPDIR="$PWD/.cache/task127-tmp" ./node_modules/.bin/vitest run apps/web/src/components/ComponentCatalog.test.tsx apps/web/src/BattleDamageDisplay.test.tsx --coverage.enabled=false` は2ファイル17件が成功した。
- 変更したコード・試験4ファイルの `biome check`、ルートとWebの `typecheck` は成功した。
- `TMPDIR="$PWD/.cache/task127-tmp" ./node_modules/.bin/playwright test tests/e2e/component-catalog.spec.ts --project=chromium --list` は5件を認識した。実ブラウザ実行はWebServerが参照するビルド成果物を用意せず、サンドボックスのTCP待受け制限もあるためPRのCIへ委譲し、`make check-browser` で確認する。未実行を成功扱いにはしない。
- `make check` は親Runnerが実行する。アプリ実装を含むため `scripts/automation/check-scope.mjs` は `full` と判定し、既存PR CIではD1試験も実行対象になる。D1試験はサンドボックスで実行できないためPRのCI（`node --run test:d1`）へ委譲し、未確認とする。
- 親の先行変更を除くこのタスクの実差分は、実装92行、試験154行、文書64行（README 1行、`docs/TASK-127.md` 34行、Backlog 29行）、合計310行。見積もり234行と300行前後の目安を超えるが、実装は見積もり93行以内で、超過は試験154行（見積もり92行）とBacklog記録を含む文書64行（見積もり14行）による。
