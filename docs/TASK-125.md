# TASK-125 部品カタログ: パーティ選出と対面の比較

開発専用の `/components.html` に、パーティ選出と交代後の対面を確認する合成例を追加する。
本体の既存部品とスタイルを再利用し、認証・実API・永続保存・同期・Workerには接続しない。

## 表示と操作

### PartySelection

例名を `PartySelection` とする。手持ちは6枠とし、次の3状態を独立した例として表示する。

|状態|選出数|内容|
|---|---|---|
|空|0|6枠すべて未選出|
|選出途中|2|2体を選出し、選出順1・2を表示する|
|3体選出|3|3体を選出し、選出順1・2・3を表示する|

`PartySelection` は本体と同じ6枠、`PokemonFrame`、選出要約、スタイルを使う。選出と解除は、操作した例のローカル状態だけを変更する。

- 選出順は1〜3とし、4体目は選出できない。
- 解除した場合は、次に選出した個体へ空いた選出順を使う。
- 選出・解除のたびに結果を `<output aria-live="polite">` で通知する。
- 各状態と `BattlefieldPreview` の状態は互いに独立し、操作結果を共有しない。

### BattlefieldPreview

例名を `BattlefieldPreview` とし、状態「交代後」を表示する。合成の対戦データで交代後の選出済み個体を設定し、本体の `BattlefieldPreview` と `PokemonFrame` を使って自分と相手の対面を表示する。選出操作や他の例の状態とは接続しない。

## 受入条件

- `PartySelection` が「空」「選出途中」「3体選出」を表示し、それぞれ0体・2体・3体の選出状態と6枠を示す。
- `BattlefieldPreview` が「交代後」の自分と相手の対面を示す。
- 選択と解除の結果は、操作した例だけに反映され、他の例や実際の対戦データを変更しない。
- 選出順1〜3、4体目の不可、解除後の空いた選出順の再利用、各操作の通知を確認できる。
- 画像は本体の固定URLだけを使い、画像欠損時も名前を表示する。

## 制約

- 開発専用の `/components.html` に限定し、通常画面への導線、本番配信、PWAには含めない。
- 合成データだけを使い、実ユーザーのデータを読み込まない。
- 本体の既存部品と `workspaceStyles` を再利用し、専用の共通部品や共通スタイルを追加しない。
- 画像は `pokemonImage` が返す固定URLだけを使い、画像欠損時も名前を表示する。
- 認証・実API・永続保存・同期・Workerに接続せず、公開API・DB・依存関係を変更しない。

## 実装・試験・検証

- `apps/web/src/components/examples/partySelection.tsx` と `battlefieldPreview.tsx` に合成例を置き、`examples/index.ts` に登録する。
- `ComponentCatalog.test.tsx` で状態、6枠、選出数、選出順、固定画像URLを確認し、既存`BattlePresentation.test.tsx`で画像欠損時の名前表示を確認する。
- `tests/e2e/component-catalog.spec.ts` で実ブラウザ上の状態、選出と解除の局所反映、4体目の不可、解除後の空き順の再利用、通知、例同士の独立、本体スタイル、交代後の対面を確認する。
- `TMPDIR="$PWD/.cache/task125-tmp" ./node_modules/.bin/vitest run apps/web/src/components/ComponentCatalog.test.tsx apps/web/src/BattlePresentation.test.tsx --coverage.enabled=false` は2ファイル16件が成功した。
- 変更した6ファイルの `biome check`、ルートとWebの `node --run typecheck`、`cd apps/web && node --run build` は成功した。ビルドには既存の500 kB超チャンク警告がある。
- `playwright test tests/e2e/component-catalog.spec.ts --project=chromium --list` は4件を認識した。実ブラウザ実行はWebサーバー起動時の `listen EPERM: operation not permitted 127.0.0.1` で開始できなかった。Chromium E2Eは未実行であり、`make check-browser` とPRのCIへ委譲する。
- `make check` は親Runnerが実行する。API・DBを変更しないため、D1試験はこのタスクの対象外とする。
- 比較元は分岐元のmain相当`49fefe1`。Backlog原文を含む実差分は、実装367行、試験264行、文書・タスク記録84行、合計715行。本体の選出要約を共有して表示スタイルを調整し、固定画像6種とスキーマ検証付き合成Battle、操作可能な3状態、独立確認用のE2Eおよび回帰試験を追加した結果、見積もり245行を超えた。1PRの同一責務として継続する。
