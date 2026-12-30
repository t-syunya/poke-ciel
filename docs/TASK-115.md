# TASK-115 管理画面と自由計算の広幅・狭幅回帰

## 目的と対象範囲

PCIEL-57 の先行作業として、管理画面と自由計算の主要操作、長文の折返し、保存エラーを1440px・390pxで確認する。後続の環境統計とデータ管理の広幅・狭幅回帰は含めない。

対象は `tests/e2e/collection-manager.spec.ts`、`tests/e2e/free-calculation.spec.ts`、成功時の `task-115-screenshots` 成果物、本記録とする。本体の認証・同期・保存・計算部品と合成カタログを使い、公開API、DBスキーマ、認証方式、本番実装、依存関係は変更しない。

## 着手条件

Plane で PCIEL-41 と PCIEL-166 がともに Done であることを確認した。
各タスクに記録された PR と GitHub の main へのマージ結果は次のとおり。

- PCIEL-41（管理画面などの統合確認、`docs/TASK-112.md`）は #122（`8dd6492`）。
- PCIEL-166（選出画面の幅別回帰と撮影手順、`docs/TASK-113.md`）は #123（`8dc7008`）。

両コミットが作業開始時の基点 `8dc7008` に含まれることを `git merge-base --is-ancestor` で確認した。

## 検証契約

- 管理画面は既存の「TASK-115 管理画面の日本語候補登録・編集は…」で1440px・390pxの新規登録、長文メモ、ローカル保存失敗、入力保持、再試行、編集を確認する。既存の広幅・狭幅判定と横溢れ検査を再利用する。
- 自由計算は「TASK-115 自由計算の主要操作・長文の折り返し・下書き保存の再試行」で1440px・390pxを確認する。長い種族・技・特性・持ち物名、実Workerによる攻撃ランク変更とリフレクター、攻守入替、折返し、横溢れ、下書き保存失敗時の入力保持、再試行、再読込を検証する。
- 撮影は既存の `test.info().outputPath()` 手順を使い、`task-115-management-wide.png`、`task-115-management-narrow.png`、`task-115-calculation-wide.png`、`task-115-calculation-narrow.png` を保存する。CI成功時は `task-115-screenshots` として取得する。

## モックとの画面差分

配置と配色はコミット `3befe9541212c3d0af871fb9193dee600966a4a4` の `MockWorkspace.tsx` と `mock.css` を参照する。ナビ `#202536`、背景 `#f7f8fc`、強調 `#5750c7`、カード `#ffffff`、罫線 `#d1d5e5`、フォーカス `#8981ed` の共通トークンを使う。既存の12remナビ、800px以下での折返し、自由計算の広幅3列・狭幅縦積みを維持し、モックのグラデーションと254px固定ナビは採用しない。モックの合成データと固定値は製品へ移植しない。

## 検証結果

- 関連単体: `CollectionManager.test.tsx`、`CollectionManager.review.test.tsx`、`collectionReview.test.ts`、`freeCalculationModel.test.ts`、`freeCalculationPresentation.test.ts`、`CalculationCorrections.test.tsx` の6ファイル71件が成功した。
- 静的確認: 変更したテストとCI設定の `biome check`、リポジトリ全体の `node --run typecheck`、`node --run build` が成功した。ビルドには既存の500kB超チャンク警告がある。
- E2E認識: 対象2ファイルで55件、うち `TASK-115` 指定で管理2件・自由計算2件の計4件を認識した。
- Chromium実行: プレビューサーバー起動時に `listen EPERM: operation not permitted 127.0.0.1` で停止したため、実ブラウザ操作と画像確認は未実行である。PR CI の `make check-browser` に委譲し、失敗した試行の画像だけでなく成功時の4画像も `task-115-screenshots` から確認する。
- `make check` は親Runnerの標準検証、D1 は変更対象外のためローカル未実行とする。いずれも成功扱いにしない。

## 差分内訳

比較元は `8dc7008`。本記録とBacklogを除く差分は、CI成果物設定7行、試験159行（追加146・削除13）である。管理画面は既存の広幅・狭幅シナリオを再利用し、自由計算だけ新しい回帰を追加した。実装・API・DB・認証・本番依存の変更はない。
