# TASK-86 指定ルールとフォルムで習得技を絞る

## 目的と範囲

PCIEL-36 の分割 2/5 として、個体編集の技候補を指定ルールと種族・フォルムの習得技で絞る。対象は `CollectionManager` と対応する単体・Chromium 試験、仕様記録に限定する。公開 API・DB・保存形式・認証・同期・計算処理・依存関係は変更しない。

## 契約

- ルール未指定（未定義、空欄、「未選択」）では `catalog.moves` 全件を自由選択できる。
- 指定ルールの参加種族に対象フォルムが含まれ、習得データがある場合は、`catalog.moves` を習得技で絞り、カタログ順を保つ。
- 種族・フォルムまたは検査ルールIDを変更すると候補を更新し、選択済みの技値は保持する。
- 候補外になった選択済みの技は、絞り込み前のカタログ名に「選択対象外」を添えて表示し、未知IDと名称欠損だけ「名称不明」とする。候補一覧には戻さない。
- ルールまたはフォルムのデータがない場合、対象外フォルム、習得技データなし、絞り込み結果0件は全技へ戻さず理由を表示する。
- 検査ルールIDは既存の未保存入力として扱い、新規登録と保存済み個体編集の両方で候補に反映する。個体の切替・破棄・保存時は初期化する。

## 検証

- `apps/web/src/CollectionManager.test.tsx` と `apps/web/src/collectionReview.test.ts`: 2ファイル29件成功。未指定3種、習得技の絞り込み順、失敗6条件の理由と選択値保持、候補外の既知技名、未知ID、名称欠損の表示、種族・ルール変更時の更新を確認した。
- `node_modules/.bin/biome check apps/web/src/CollectionManager.tsx apps/web/src/CollectionManager.test.tsx tests/e2e/collection-manager.spec.ts`: 3ファイルを確認し成功。
- `node --run typecheck` と `node --run build`: 成功。ビルドには既存の500kB超チャンク警告がある。
- `playwright test --list tests/e2e/collection-manager.spec.ts`: 27件を認識。追加シナリオ3件は、指定ルール・未指定ルールの候補と選択値保持、保存済み個体編集でのルール指定後のフォルム変更、候補外の表示、メモ保持、ルール解除後の全候補復帰を確認する。
- Chromium実行は `listen EPERM: operation not permitted 127.0.0.1` でプレビューサーバーを起動できず、未実行である。対象シナリオはPRのCIにある `make check-browser` へ委譲する。
- `make check` 全体は親Runnerの標準検証へ委ねる。API・DBを変更していないため `node --run test:d1` は対象外とする。

## 変更規模

比較元は `dc5f1be`。実装86行（`CollectionManager`）、試験251行（単体163、Chromium88）、文書・証跡60行（`docs/M04.md` 4、本記録27、Backlog 29）で、追加・削除の合計は397行となる。習得技の絞り込みに加え、セルフレビューで判明した候補外技の表示上の回帰を修正し、未知ID・名称欠損の区別と保存済み個体編集の同一画面での状態遷移を回帰試験で確認するため、見積もり263行を超えた。新たな責務は追加していない。
