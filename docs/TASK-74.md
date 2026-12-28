# TASK-74 統合確認: 個体登録をポケモン選択から始め、詳細をポップアップで編集する

## 目的と範囲

PCIEL-34 の日本語検索を土台にした個体登録・編集の分割実装を、現在の `origin/main`
（`67a7a07`）で統合確認する。対象HEADも `67a7a07` で、`origin/main` と一致している。
関連する子タスクの実装は次の4コミットで履歴に含まれ、いずれも対象HEADの祖先であることを
ローカルGit履歴で確認した。

### Plane IDと子タスク・反映コミットの対応

| Plane ID / 分割 | 子タスクと根拠 | 反映コミット | 確認結果 |
| --- | --- | --- | --- |
| PCIEL-59 | `TASK-60` の説明は「PCIEL-59 は PR #53（`08cc9f3`）でmainに反映済み」と記録する | `08cc9f3` | 完了・main反映として記録済み。対象HEADに含まれる |
| PCIEL-35 分割 1/3 | `TASK-43`（所属ボックスID入力の廃止） | `576e3ef` | main反映済み。Plane上の完了状態は未確認 |
| PCIEL-35 分割 2/3 | `TASK-52`（特性候補の絞り込み） | `08cc9f3` | main反映済み。Plane上の完了状態は未確認 |
| PCIEL-35 分割 3/3 | `TASK-72`（詳細入力ダイアログとフォーカス復帰） | `e59b793` | main反映済み。Plane上の完了状態は未確認 |
| PCIEL-60 | `TASK-60` の説明は `20dce41` を「PCIEL-60 の先行作業」と位置づける | `20dce41` | 先行作業のみmain反映済み。PCIEL-60全体の完了・main反映は未確認 |
| PCIEL-58 | 対応する子タスクとPRをローカル資料で特定できない。`TASK-52` の着手条件への記載だけを確認 | 未確認 | 完了・main反映は未確認 |
| PCIEL-34 | 直接の対応記録はない。日本語検索を含む実装は `TASK-31`、PR #30、`fa5427f`（merge `2b2a25f`）にある | 対応未確認 | `fa5427f` は対象HEADに含まれるが、PCIEL-34の完了・main反映とは対応づけられない |

このため、4コミットの対象HEADへの反映は確認できたが、着手条件のうち PCIEL-34 と
PCIEL-60 の完了、および PCIEL-58 の反映はローカル資料から確認できない。リポジトリ内
Backlogの `status: To Do` はPlaneの完了状態を示さないため、完了の根拠には使わない。

本タスクでは子実装を再実装せず、受入条件の照合と検証証跡の記録だけを行う。
実装、テスト、スキーマ、公開API、依存関係は変更しない。

## 受入条件の照合結果

### 新規登録の選択順序とダイアログ

- 新規個体では `speciesSearchFirst` と `speciesSearchOnly` により、最初は種族・フォルムの日本語検索だけを表示する。種族を確定すると `registrationDialog.open` が有効になり、アクセシブル名「個体の詳細入力」のネイティブ `<dialog>` を `showModal()` で開く。検索中と種族未確定時はダイアログを表示しない（`apps/web/src/CollectionManager.tsx:648-653`、`:1243-1260`、`:1273-1318`）。
- `CatalogChoice` は候補のクリックまたは確定キーで選択し、IME 変換中の Enter では確定しない（`apps/web/src/CatalogChoice.tsx:96-118`、`:137-151`）。確定後のダイアログには選んだ種族・フォルム名、既存の詳細入力、合法性検査、保存・取消を表示する。
- 取消と Escape は登録せず、詳細ダイアログを閉じて検索欄へフォーカスを戻す。保存成功時は選択中の個体を保存し、新しいIDの空の下書きを用意して検索欄へフォーカスを戻す。保存中は閉じる操作を拒否し、保存失敗時は下書きとエラーを保持する（`apps/web/src/CollectionManager.tsx:1024-1066`、`:1219-1242`、`:1288-1318`）。
- 特性候補は `abilityChoicesForSpecies` で選択中の種族・フォルムが持つ候補に限定し、`changeSpecies` は新しい候補に残る特性だけを保持して、無効になった特性を解除する。候補が0件のときは「特性候補はありません。」を表示する（`apps/web/src/CollectionManager.tsx:148-177`、`:198-209`、`:264-320`）。種族・フォルムを未選択へ戻して検索段階に戻る場合だけ、未保存の特性を再確定用に保持する（`:293-307`）。
- 回帰根拠は単体試験 `apps/web/src/CollectionManager.test.tsx:500`、`:537`、`:589`、`:727` と、画面遷移・フォーカス・フォルム変更を確認する E2E `tests/e2e/collection-manager.spec.ts:509`、`:619`、`:842`、`:1843`、`:2029` および `tests/e2e/catalog-selection.spec.ts:119` にある。

### 所属ボックスID入力の廃止と保存時の保持

- 個体フォームの `CollectionFields` に `boxId` 入力はなく、新規個体は `newCollection` が `boxId: null` で作成する（`apps/web/src/CollectionManager.tsx:52-69`、`:236-466`）。
- 保存済み個体の編集では `loadCollection` または `loadLocalCollection` の payload を複製し、`boxId` を変更しないまま `saveCollectionLocally` へ渡す。クラウド編集は `CollectionManager.tsx:883-890`、`:1092-1104`、端末編集は `:784-793`、`:1092-1104` で確認できる。
- 所属の設定・移動・解除は一覧の既存管理操作だけが担当し、`moveIndividual` を通じて `boxId` だけを更新する（`apps/web/src/CollectionManager.tsx:620-641`、`:833-876`、`packages/domain/src/collection.ts:28-30`）。
- 単体試験 `apps/web/src/CollectionManager.test.tsx:312` は新規下書きの `boxId: null` と、保存済み個体の所属IDを表示・変更しないことを確認する。E2E `tests/e2e/collection-manager.spec.ts:904` は既存所属を残した編集保存、`:1027` は一覧からの設定・移動・解除、`:409` は新規保存の未所属を確認する。

### 既存データ形式の維持

関連する子タスクのコミットは `packages/domain`、`apps/api`、DBスキーマ、公開APIを変更していない。
`boxId` は従来どおり「UUID または null」で、個体の保存形式は維持されている（`docs/M04.md:33`）。
現在の仕様は `docs/M04.md:1280`（所属入力の廃止）、`:1294`（特性候補）、`:1300`（二段階入力）、
`:1308`（詳細入力ダイアログ）に整合し、旧記述の更新も済んでいる。

## 検証結果

- 対象単体回帰: `TMPDIR="$PWD/.cache/task-74" node_modules/.bin/vitest run apps/web/src/CollectionManager.test.tsx apps/web/src/CatalogChoice.test.tsx apps/web/src/collectionReview.test.ts --coverage.enabled=false` は3ファイル29件成功。
- 必須ローカル検証: `TMPDIR="$PWD/.cache/task-74" make check` は終了コード0で成功した。Biome 332ファイル、型チェック、Vitest 62ファイル744件、各Node検証、本番ビルドを含む。
- E2E一覧確認: `TMPDIR="$PWD/.cache/task-74" node_modules/.bin/playwright test tests/e2e/collection-manager.spec.ts tests/e2e/catalog-selection.spec.ts --project=chromium --list` は29件を認識した。
- Chromium実行: 同じ対象ファイルを実行したが、プレビューサーバーが `listen EPERM: operation not permitted 127.0.0.1` で起動できず、試験本体は実行されなかった。実ブラウザ上の操作・フォーカス・画面遷移の実行はPRのCIにある `make check-browser` へ委託し、未実行を成功扱いにしない。
- D1: API・DB・スキーマを変更していないため本タスクの個別対象外だが、PR CIの `node --run test:d1` は未確認とする。

## 変更範囲

本タスクで追加した成果物はこの統合確認文書だけである。子タスクの実装・テスト・仕様は既存のまま維持し、
スコープ外の変更を含まない。
