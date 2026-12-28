# TASK-87 指定ルールで持ち物候補を絞り込む

## 目的と範囲

PCIEL-62 の完了後に、個体編集フォームの持ち物候補を指定ルールで絞り込む。対象は `CollectionManager` と対応する単体・Chromium 試験、仕様記録に限定する。特性候補の絞り込み、公開API・DBスキーマ・認証・同期・保存形式・計算処理は変更しない。

## 契約

- ルール未指定（未定義、空欄、「未選択」）では `catalog.items` 全件をカタログ順で候補にする。
- 指定ルールでは、選択中の種族・フォルムがルールの参加種族に含まれ、ルールの持ち物データがある場合だけ候補を絞る。候補はカタログ順を保つ。
- フォルムに必須持ち物がある場合は、ルール許可と必須持ち物の交差だけを候補にし、必須候補の表示名に「必須」を添える。名称欠損は「名称不明」とする。
- 種族・フォルムまたは検査ルールを変更すると候補を更新し、選択済みの持ち物は自動置換しない。候補外の既知持ち物は日本語名に「選択対象外」を添え、フォルムの必須持ち物でもある場合は「必須・選択対象外」とする。候補一覧には戻さない。未知IDと名称欠損は「名称不明」とする。
- 指定ルールのデータなし、対象外フォルム、種族・フォルムデータなし、持ち物データ欠損、候補0件では全件へフォールバックせず理由を表示し、選択済みIDを保持する。
- 検査ルールIDは既存の未保存入力として扱い、新規登録と保存済み個体編集の両方で候補に反映する。

## 検証

- `TMPDIR="$PWD/.cache/task87-tmp" node_modules/.bin/vitest run apps/web/src/CollectionManager.test.tsx apps/web/src/collectionReview.test.ts apps/web/src/CatalogChoice.test.tsx --coverage.enabled=false`: 3ファイル41件成功。未指定3値、ルール許可と必須持ち物の交差、カタログ順、必須・候補外・名称不明の表示、ルール不明・対象外での既知必須持ち物の表示、検索後も保つカタログ順、失敗6条件、種族・ルール変更時の更新とID保持、既存の候補選択回帰を確認した。
- `node_modules/.bin/biome check apps/web/src/CollectionManager.tsx apps/web/src/CollectionManager.test.tsx tests/e2e/collection-manager.spec.ts`: 3ファイルを確認し成功。
- `node --run typecheck`: 成功。`node --run build`: 成功。500kB超の既存チャンク警告あり。
- `node_modules/.bin/playwright test --list tests/e2e/collection-manager.spec.ts`: 28件を認識。既存の未保存編集シナリオを持ち物候補に対応させ、保存済み個体編集のルール指定・フォルム変更・解除で候補と選択値の遷移を確認する1件を追加した。
- Chromium実行はプレビューサーバー起動時に `listen EPERM: operation not permitted 127.0.0.1` となり、未実行である。PRのCIが実行する `make check-browser` に委譲し、実ブラウザでの画面操作は未確認とする。
- API・DBを変更していないため `node --run test:d1` は対象外である。`make check` 全体は親Runnerの標準検証へ委ねる。

## 変更規模

比較元は `ce55f51`。実装は `apps/web/src/CollectionManager.tsx` の113行（追加103、削除10）、試験は `CollectionManager.test.tsx` の326行と `tests/e2e/collection-manager.spec.ts` の107行、合計546行、文書は `docs/M04.md` と本記録である。未指定・指定・失敗・保持の各境界を確認し、単体では判定と状態、Chromium試験では画面操作の遷移を分担するため、見積もりを上回る試験量とした。新たな機能責務は追加していない。
