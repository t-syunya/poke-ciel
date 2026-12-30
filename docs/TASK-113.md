# TASK-113 選出画面の幅別回帰と撮影手順

## 目的

PCIEL-56 の先行作業として、選出画面を1440・1050・650・390pxの同じChromium試験で確認し、選出と対戦開始の引継ぎ、横溢れ、重なりを検証する。4幅の画面画像をCI成果物に残し、ローカルとCIで再確認できる手順を記録する。

## 着手条件

2026年12月30日に現在のHEAD（`8dd6492`）と `git merge-base --is-ancestor` を照合し、PCIEL-40 と PCIEL-41 の分割PRがすべてmainへ反映済みであることを確認した。

- PCIEL-40: `docs/TASK-112.md` でDone、PR #96（`91bc79b2`）を確認した。
- PCIEL-41 分割1/4（`TASK-71`）: PR #75（`7b04174`）。
- PCIEL-41 分割2/4（`TASK-64`）: PR #60（`e396bb2`）。
- PCIEL-41 分割3/4（`TASK-79`）: PR #78（`f80cdbc`）。
- PCIEL-41 分割4/4（`TASK-102`）: PR #108（`b25f32e`）。

## 対象と対象外

対象は `tests/e2e/battle-workspace.spec.ts` の選出画面幅別回帰、4画像のCI成果物保存、本手順書とする。実画面では本体の選出・開始・認証・保存・同期・計算部品を使い、狭幅、長文、警告、手動操作を維持する。

対象外は後続の「対戦中の幅別回帰と比較結果を記録する」、本番実装、公開API、DBスキーマ、認証方式、本番依存、モック処理の移植とする。`docs/REQUIREMENTS.md` と `docs/DECISIONS.md` に従い、これらを変更しない。

## 幅別検証契約

- 既存のChromium試験「構築から準備し、幅別の選出・開始と日本語検索・実Worker比較・端末一覧復元を操作する」で、1440・1050・650・390pxを順に切り替える。
- 各幅で選出画面を表示し、自分の6枠と相手の6枠が重ならないこと、計算欄を開いた場合は自分の6枠・相手の6枠・中央列・仮想カードが重ならないこと、各領域と文書全体が横へ溢れないことを判定する。同じ試験で選出、相手入力、対戦開始、開始後の選出・選出順引継ぎ、Undo、再読込を確認する。対戦開始を拒否して選出を保持する失敗系は既存の「対戦開始時のルール違反を拒否し、選出・入力・Undoを保持して再読込と保存済み対戦の復元を確認する」で確認する。
- 4画像は各幅の選出画面を `test.info().outputPath()` で保存し、名前を `task-113-1440.png`、`task-113-1050.png`、`task-113-650.png`、`task-113-390.png` とする。試験が最後まで成功した場合だけ、4画像を `test-results/task-113-screenshots/` へコピーする。失敗した試行の画像は `test-results/**` に残す。

## 撮影と取得手順

- ローカルでは対象の作業ツリーで `node --run build` を成功させてから、関連Chromium試験だけを実行する。例: `node --run test:e2e -- tests/e2e/battle-workspace.spec.ts --project=chromium --grep "幅別の選出"`。通常版のプレビューサーバーは事前ビルドの成果物を配信するため、ビルドを省かない。
- 実行後は `test-results/task-113-screenshots/task-113-*.png` に4画像が揃い、各ファイル名が1440・1050・650・390pxと一致することを確認する。
- CIでは `Checks / check` の `make check-browser` が同じ試験を実行する。成功時は `task-113-screenshots` 成果物として `test-results/task-113-screenshots/task-113-*.png` を保存し、Actionsの実行結果から取得する。ローカルでは `gh run download <run-id> -n task-113-screenshots` でも取得できる。
- プレビューサーバーのTCP待受けが制限され、`listen EPERM` などでChromiumを実行できない場合は、根拠と未確認点を記録してPR CIの `make check-browser` へ委譲し、成功扱いにしない。D1（`node --run test:d1`）と `make check` は親RunnerまたはCIへ委譲する。

## モック基準

配置と配色は、指定コミット `3befe9541212c3d0af871fb9193dee600966a4a4` の `apps/web/src/mock/MockWorkspace.tsx` と `mock.css` を参照する。本体部品と既存トークンを使い、固定値、合成データ、独自のモック処理は移植しない。長い日本語は折り返し、狭幅でも警告と手動操作を維持する。

## 未確認事項と実行結果

- 対象ファイルの `biome check`、リポジトリ全体の `node --run lint`、`node --run typecheck`、`git diff --check` は成功した。
- `node_modules/.bin/playwright test tests/e2e/battle-workspace.spec.ts --project=chromium --list` は16件を認識し、対象試験を含むことを確認した。
- `node --run build` は成功した。既存の500kB超チャンク警告がある。
- ビルド後に `node_modules/.bin/playwright test tests/e2e/battle-workspace.spec.ts --project=chromium --grep "幅別の選出"` を実行したが、プレビューサーバー起動時に `listen EPERM: operation not permitted 127.0.0.1` で停止し、試験本体は実行されなかった。4画像の生成と成功時の専用ディレクトリへのコピーは未確認であり、実画面の目視と画面差分も未確認である。PR CI の `make check-browser` へ委譲し、成功時に `task-113-screenshots` から4画像を取得する。
- D1 は変更対象外であり、`make check` は親Runnerの標準検証へ委ねる。いずれも未実行であり、成功扱いにしない。

## 差分内訳

mainとの差分はCI設定7行、試験93行（追加84・削除9）、文書（本ファイルとBacklogタスク）とする。総差分は追加170行・削除9行で、着手時の見積もりを下回る。試験は既存の幅別シナリオへ各幅の選出・開始・Undo操作、撮影、横溢れ判定、成功時だけの成果物コピーを追加して再利用した。実装、依存関係、API、DB、認証は追加しない。
