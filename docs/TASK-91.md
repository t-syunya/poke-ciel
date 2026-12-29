# TASK-91 個体入力欄の近くに違反理由を表示する

## 目的と範囲

個体の既存の合法性検査で得た違反理由を、指定ルールのときだけ対応する入力項目の近くへ表示する。専用の検査操作、検査結果の表示、保存時の判定は維持し、保存時に違反を拒否する変更や検査操作の廃止は含めない。

対象は `apps/web/src/CollectionManager.tsx`、`CollectionReview.tsx`、`collectionReviewModel.ts`、`CatalogChoice.tsx`、`NatureChoice.tsx` と対応試験・仕様記録に限定する。未保存入力、保存済みデータ、公開API、DBスキーマ、認証、同期、計算処理、依存関係は変更しない。

## 契約

- 個体の合法性検査結果のうち、`Species unavailable` は種族・フォルム、`Nature unavailable` は性格、`Ability unavailable` は特性、`Item unavailable` と `Required form item` は持ち物、`Level` はレベル、`Moves unavailable` と `Move combination` は技、`Stat points` は能力配分へ割り当てる。
- 検査ルールIDが未定義、空欄、または「未選択」のときは、理由があっても項目へ割り当てない。未知の理由も項目へ割り当てない。
- 項目の理由は既存の検査結果にある文字列を維持し、同じ項目の複数理由は「 / 」で連結する。対応する入力には `aria-describedby` と `aria-invalid` を付け、近傍の段落から理由を参照する。
- 入力値または検査ルールを編集すると、項目別の理由を消す。再検査が成功した場合だけ新しい結果を表示し、非同期処理の古い応答は採用しない。

## 検証

- `TMPDIR="$PWD/.cache/task91-tmp" node_modules/.bin/vitest run apps/web/src/collectionReview.test.ts apps/web/src/CollectionManager.test.tsx apps/web/src/CatalogChoice.test.tsx apps/web/src/NatureChoice.test.tsx apps/web/src/SyncStatus.test.tsx --coverage.enabled=false`: 5 ファイル 89 件成功。
- `TMPDIR="$PWD/.cache/task91-tmp" node_modules/.bin/biome check`（変更した実装・試験 8 ファイル）: 成功。
- `TMPDIR="$PWD/.cache/task91-tmp" node --run typecheck`: 成功。
- `TMPDIR="$PWD/.cache/task91-tmp" node --run build`: 成功。既存の 500 kB 超チャンク警告あり。
- `TMPDIR="$PWD/.cache/task91-tmp" node_modules/.bin/playwright test tests/e2e/collection-manager.spec.ts --project=chromium --list`: 28 件を認識。対象シナリオは、未指定時の項目別理由なし、指定時の理由表示、ルール・入力編集後の消去を確認するよう更新した。
- Chromium 実行は、ビルド前は `The directory "dist" does not exist`、ビルド後はプレビューサーバー起動時に `listen EPERM: operation not permitted 127.0.0.1` で停止した。実ブラウザ操作は未確認であり、PR の CI が実行する `make check-browser` へ委ねる。API・DB を変更しないため `node --run test:d1` は対象外とし、`make check` 全体は親 Runner の標準検証へ委ねる。

## 変更規模

比較元は `77d4768`。実装5ファイルは追加225・削除52の277行、試験3ファイルは追加187・削除1の188行、文書2ファイルは追加35行で、合計500行である。ARIA属性を入出力へ伝える処理、通常編集と登録ダイアログの2経路、全理由の判定表、編集失効の画面状態を扱うため見積もりを上回った。新しい責務は追加していない。
