# TASK-89 指定ルールと種族で特性候補を絞り込む

## 目的と範囲

PCIEL-36 の分割 3/5 として、個体編集の特性候補を指定ルールと種族・フォルムで絞り込む。対象は `CollectionManager` と対応する単体・Chromium 試験、仕様記録に限定する。公開 API・DB・保存形式・認証・同期・計算処理・依存関係は変更しない。

## 契約

- ルール未指定（未定義、空欄、「未選択」）では `catalog.abilities` 全件を候補にし、選択中の種族・フォルムが持つ特性を先頭に、各グループ内はカタログ順を保つ。
- 指定ルールでは、指定ルールが存在し、選択中の種族・フォルムが `rule.species` に含まれるときだけ、その種族・フォルムの `abilities` に含まれる特性をカタログ順で候補にする。
- 種族・フォルムまたは検査ルールを変更しても、選択済みの特性 ID を自動置換・解除しない。候補外の既知特性は日本語名に「選択対象外」を添え、名称欠損と未知 ID は「名称不明」とする。
- 指定ルールのデータなし、対象外フォルム、種族・フォルムデータなし、特性データなし、候補 0 件では全特性へフォールバックせず理由を表示し、選択済み ID を保持する。
- 技・持ち物・特性の共通処理としてルールと種族のスコープ判定を利用し、持ち物と特性は種族・ルール切替と未指定復帰で候補と選択値を同期する。

## 検証

- `TMPDIR="$PWD/.cache/task89-tmp" node_modules/.bin/vitest run apps/web/src/CollectionManager.test.tsx apps/web/src/collectionReview.test.ts apps/web/src/CatalogChoice.test.tsx --coverage.enabled=false`: 3 ファイル 45 件成功。未指定 3 値、指定ルールのカタログ順、種族・ルール切替、候補外と未知 ID の表示、失敗 6 条件、持ち物との同時遷移、未指定復帰を確認した。
- `TMPDIR="$PWD/.cache/task89-tmp" node_modules/.bin/biome check apps/web/src/CollectionManager.tsx apps/web/src/CollectionManager.test.tsx tests/e2e/collection-manager.spec.ts`: 3 ファイル成功。
- `TMPDIR="$PWD/.cache/task89-tmp" node --run typecheck`: 成功。
- `TMPDIR="$PWD/.cache/task89-tmp" node --run build`: 成功。既存の 500 kB 超チャンク警告あり。
- `node_modules/.bin/playwright test tests/e2e/collection-manager.spec.ts --project=chromium --list`: 28 件を認識。保存済み個体編集の特性・持ち物遷移と、新規個体保存の指定ルール時特性候補を追加・更新した。
- Chromium 実行はプレビューサーバー起動時に `Error: listen EPERM: operation not permitted 127.0.0.1` となり、試験本体を実行できなかった。PR の CI が実行する `make check-browser` に委譲し、実ブラウザ操作は未確認とする。
- API・DB を変更していないため `node --run test:d1` は対象外である。`make check` 全体は親 Runner の標準検証へ委ねる。

## 変更規模

比較元は `06264c3`。実装は `apps/web/src/CollectionManager.tsx` の 144 行（追加 110、削除 34）、試験は `CollectionManager.test.tsx` の 244 行と `tests/e2e/collection-manager.spec.ts` の 44 行の計 288 行、仕様・検証記録は `docs/M04.md` と本記録の 29 行、Backlog 記録は 29 行で、合計 490 行である。共通スコープ判定への整理を含め、特性の正常系・失敗条件・持ち物連動・未指定復帰を単体と Chromium 試験で分担するため、見積もりを上回る試験量とした。新たな機能責務は追加していない。
