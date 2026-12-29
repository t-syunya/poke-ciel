# TASK-93 個体保存時に指定ルール違反を警告し専用検査操作を廃止する

## 目的と範囲

個体の指定ルール違反は警告し、保存・同期を許可する。個体入力欄の近くに違反理由を表示し、個体専用の検査欄・検査ボタン・検査結果欄を廃止する。入力形式と能力配分の必須検査、パーティの開始時コピーと対戦開始の制限は維持する。

対象は `CollectionManager`、`CollectionReview`、入力検査モデルと対応する単体・Chromium 試験、仕様記録に限定する。保存形式、公開API、DBスキーマ、認証、計算処理、依存関係は変更しない。同期処理は、検索用と入力検査用の並行したカタログ取得が逆順に完了しても、保存済みの最新カタログを古い応答で上書きしないよう、カタログ書込みを順序制御するために変更する。

## 契約

- 個体の指定ルールは入力フォームの通常の「ルール」欄で指定する。新規登録の詳細ダイアログでは取消・Escape時に下書きと指定ルールを保持し、明示的な破棄・保存成功時に初期化する。保存済み個体編集の取消では初期化する。
- 個体の入力値またはルールを変更すると再検査し、指定ルールがある場合だけ違反理由を対応する入力項目の近くへ表示する。ルール未指定では再検査せず、項目別の違反理由を表示しない。
- 入力変更直後は旧理由を消し、非同期検査の古い応答は採用しない。再検査に失敗した場合は旧理由を復元せず、未保存の入力を保持する。
- 個体保存時は指定ルールを再検査し、判定結果に応じた警告を保存結果に表示する。`illegal` だけをルール違反として表示し、`unsupported` は指定ルールを確認できない警告として区別する。ルール違反や `unsupported` だけでは保存・同期を拒否しない。ルール未指定でも保存できる。
- 入力時・保存時の検査で端末の保存版を使用した場合は、その旨を入力案内または保存結果に表示する。
- 入力形式と能力配分の必須検査は維持し、失敗時は入力を保持して修正後の再試行を許可する。
- 個体には専用の検査欄・個体検査ボタン・検査結果欄を表示しない。パーティの開始時コピー確認と、ルール未指定・非合法な構築に対する開始時コピー・対戦開始の制限は維持する。
- 項目の理由は `Species unavailable` を種族・フォルム、`Nature unavailable` を性格、`Ability unavailable` を特性、`Item unavailable` と `Required form item` を持ち物、`Level` をレベル、`Moves unavailable` と `Move combination` を技、`Stat points` を能力配分へ割り当てる。未知の理由は項目へ割り当てない。

## 検証

- `TMPDIR="$PWD/.cache/task93-tmp" node_modules/.bin/vitest run apps/web/src/CollectionManager.review.test.tsx apps/web/src/CollectionManager.test.tsx apps/web/src/collectionReview.test.ts --coverage.enabled=false`: 3ファイル44件成功。入力検査のメモ編集・ビルド変更・下書き切替・検索カタログ再取得時のキャッシュ更新と取得失敗時の理由消去、判定表、ルール未指定・指定、項目別理由、ルール欄の表示条件、開始時コピー制限を確認した。
- `TMPDIR="$PWD/.cache/task93-tmp" node_modules/.bin/vitest run apps/web/src/SyncStatus.test.tsx --coverage.enabled=false`: 1ファイル56件成功。競合画面の既存回帰を確認した。
- `node --experimental-strip-types --test scripts/sync/session.test.mjs`: 成功。カタログ取得が逆順に完了しても最新の応答を保存し、取得失敗時に直前の成功版を保持する同期回帰を確認した。
- `node_modules/.bin/biome check`（変更した実装・試験）: 成功。
- `TMPDIR="$PWD/.cache/task93-tmp" node --run typecheck`: 成功。
- `TMPDIR="$PWD/.cache/task93-tmp" node --run build`: 成功。既存の500 kB超チャンク警告あり。
- `TMPDIR="$PWD/.cache/task93-tmp" node_modules/.bin/playwright test tests/e2e/collection-manager.spec.ts --project=chromium --list`: Chromium向け36件を認識。個体の専用検査UI不存在、入力・保存時の自動再検査、初回カタログ要求の保留中の入力変更後に最新入力で違反理由を表示すること、取得失敗時の入力保持、修正後の再試行、メモ編集で再取得しないこと、未対応ルールの区別、保存版利用時の通知、詳細ダイアログ内での保存版通知、検索と検査の双方が保存版となる経路、作成競合で自動検査を案内しない経路、配分不明時の保存拒否と修正後再試行を追加・更新した。パーティの開始時コピーと同一入力での再検査は維持した。
- Chromium実行はプレビューサーバー起動時に `listen EPERM: operation not permitted 127.0.0.1` となり実行できなかった。PRのCIが実行する `make check-browser` へ委譲し、実ブラウザ操作は未確認とする。
- API・DBを変更しないため `node --run test:d1` は対象外である。標準検証 `make check` は親Runnerへ委ねる。

## 変更規模

比較元は `58163d7`。実装4ファイルは393行（追加258、削除135）、試験5ファイルは1,102行（追加960、削除142）、文書は `docs/M04.md`、本記録、Backlogタスクである。入力検査キャッシュの下書き限定・検索カタログ成功時の無効化と、同期層のカタログ書込み順序制御を加えた。個体専用検査を使う既存Chromiumシナリオを自動再検査・保存時再検査へ書き換え、古い応答破棄、保存時失敗、未対応ルール、保存版利用、詳細ダイアログ、作成競合、パーティ再検査の回帰を追加したため、試験を中心に見積もりを上回った。新しい責務は追加していない。
