# TASK-130 部品カタログ: 部品一覧の回帰確認と追加手順

## 目的と対象範囲

開発専用の `/components.html` に並ぶ全9例を、広幅1440px・狭幅390pxで回帰確認する。
例の起動方法と追加方法をREADMEに明記し、画面証跡をCI成果物として回収できるようにする。

対象は `tests/e2e/component-catalog.spec.ts`、`apps/web/src/components/examples/battleWorkspace.tsx`、
`BattleCalculation.tsx`、`BattleWorkspace.tsx`、`README.md`、`.github/workflows/ci.yml`、本記録とする。本体の既定動作、公開API、DB、認証、保存、同期、本番配信、依存関係は変更しない。

## 起動と例の追加

依存導入後に `pnpm dev` を実行し、表示されたローカルURLの `/components.html` を開く。
ページは開発用の合成データだけを使い、通常画面から導線を置かず、本番ビルドとPWAに含めない。

例を追加するときは、`apps/web/src/components/examples/` の独立ファイルに
`ComponentExample` を定義し、`examples/index.ts` の `componentExamples` へ登録する。
登録順と状態名の期待値を `ComponentCatalog.test.tsx` と
`tests/e2e/component-catalog.spec.ts` に合わせて更新する。入力は合成データに限定し、
画像は本体の固定URLだけを使う。

## 回帰確認

- `tests/e2e/component-catalog.spec.ts` で、1440x900と390x844の各幅について9例・全状態が表示されることを確認する。`BattleWorkspace` は読み取り専用・メモリ内保存の両領域が準備完了してから計測し、計算対象の選択・保存対戦の再読込・最大HP保存後も実Worker、実API、永続保存を使わないことを確認する。
- 本体の固定URL画像が読み込まれていること、ページと各例・状態・プレビューに横溢れがないこと、長い個体名が折り返されることを確認する。
- 表示中で有効な操作要素を集計し、Tabで全要素へ到達できること、代表操作として `PartySelection` をSpaceで選出し、`WorkspaceNavigation` をEnterで切り替えられることを確認する。無効化は親fieldsetを含むブラウザの判定に従い、折りたたみの`summary`も対象に含める。
- 各幅の全体画像を `task-130-catalog-1440.png` と `task-130-catalog-390.png` として `test.info().outputPath()` に保存する。
- CI成功時は上記2画像を `task-130-screenshots` 成果物として保存し、`gh run download <run-id> -n task-130-screenshots` で回収する。マージ前に対象HEADの `Checks / check` 成功と2画像の内容を確認する。

## 制約

- 開発環境専用の `/components.html` に限定し、本番配信とPWAには含めない。
- 既存のReact・Viteで本体と同じ表示部品とスタイルを使い、入力は合成データだけを使う。
- 表示例はデモ進行や実Workerの起動に依存せず、実API、ログイン、永続保存、同期には接続しない。
- 画像は本体の固定URLだけを使い、画像欠損時は名前を表示する。
- 通常画面の認証・同期・保存は変更せず、部品一覧の読み込み失敗時も実データへ切り替えない。

## 検証結果

- `vitest run apps/web/src/battleCalculationModel.test.ts apps/web/src/components/ComponentCatalog.test.tsx apps/web/src/BattleWorkspace.test.tsx --coverage.enabled=false` は115件成功した。
- 変更したTypeScript 5ファイルの `biome check`、ルートとWebの `tsc --noEmit`、`vite build` は成功した。ビルドには既存の500 kB超チャンク警告がある。
- `apps/web/components.html` から `components/start.tsx`、`components/examples/` をたどる表示経路は、合成入力と固定画像URLだけを使い、実API、ログイン、永続保存、同期へ接続しないことをソース確認した。
- 本番配信・PWAに含まれないことは、`apps/web/vite.config.ts` が開発用ファイルの参照をビルド時に拒否し、PWAのキャッシュ対象をビルド生成物から作る設定であることと、`node --run build` が成功したことで確認した。
- `playwright test tests/e2e/component-catalog.spec.ts --project=chromium --list` は10件を認識した。
- 実ブラウザ試験はWebサーバー起動時に `listen EPERM: operation not permitted 127.0.0.1` で停止し、試験本体の実行と画面画像の生成は未実行である。PR CIの `make check-browser` に委譲し、実行後に `task-130-screenshots` の2画像を確認する。未実行を成功扱いにはしない。
- `make check` は親Runnerが実行する。変更スコープは `full` のため、PR CIでは `node --run test:d1` も実行対象になるが、このタスクはAPI・DBを変更しない。D1試験はサンドボックスでは実行せず、PR CIに委譲する。

## 変更規模

比較元はmain取り込み後の `origin/main` `c901dc3`（当初の分岐元は `5422a9a`）。実差分は487行（追加450・削除37）。内訳はCI設定7行、README 8行（追加5・削除3）、実装13行（`BattleCalculation`・`BattleWorkspace`・カタログ例）、試験379行（単体19、E2E 360）、本記録51行、Backlog取込29行。
見積もり207行と目安300行を超えるが、同じ受入条件の実装と回帰試験に限定している。超過は2幅の画面証跡・全状態可視・遅延画像・キーボード・API/Worker/永続保存なしに加え、9例への追随、`BattleWorkspace`の非同期完了待ち、計算対象選択・保存対戦再読込後のWorker未起動、最大HP保存後のAPI／ストレージ検査、読み取り専用のfieldset・`:disabled`・`summary`を含むTab検証による。本体の既定動作、依存関係、公開API・DBは変更していない。
