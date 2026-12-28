# TASK-65 個体管理の入力と保存失敗時の表示

## 目的と範囲

個体の新規登録と編集で、既存の日本語検索部品と共通の失敗表示を使う。保存に失敗しても下書きと入力値を保持し、同じ内容で再試行できるようにする。パーティ管理の編集・保存失敗表示は後続タスクの対象とし、変更しない。

## 入力と表示

- 種族・フォルム、性格、特性、持ち物、技には既存の `CatalogChoice` または `NatureChoice` を使い、日本語名を優先する。名称が欠けた項目と未知IDは表示上「名称不明」とし、保存IDと絞り込み外の既存値は変更しない。
- 能力配分のラベルは「HP」「攻撃」「防御」「特攻」「特防」「素早さ」とする。カタログ利用時の案内は日本語候補からの選択を示す。カタログを取得できない間は、種族・フォルムと特性を変更せず保存済みIDを保持すること、持ち物と技はIDで手入力できること、新規登録では種族を選ぶためにカタログ取得が必要なことを示す。
- 個体の保存・操作失敗は `role="alert"` で表示し、成功・情報は `output` のままにする。保存失敗時は新規登録・編集とも `CollectionCatalogEditor` の入力、下書き、IDを保持し、同じ内容で再試行できる。
- 個体編集でカタログ取得に失敗した場合も入力を保持して再試行でき、取得後は未知IDを「名称不明」と表示する。

## 変更しない契約

公開API、DBスキーマ、認証、同期、端末保存形式、計算と合法性検査の契約は変更しない。パーティ・ボックス管理の入力、文言、失敗時の `output` 表示は変更しない。

## モックとの画面差分

配置・配色は指定コミット `3befe9541212c3d0af871fb9193dee600966a4a4` の `apps/web/src/mock/mock.css` と製品の `apps/web/src/styles.css` を照合した。ナビ `#202536`、背景 `#f7f8fc`、強調 `#5750c7`、カード `#ffffff`、枠 `#d1d5e5`、フォーカス `#8981ed`、影は共通トークンを使う。製品では既存の12remナビと800px以下の折り返し、白いカード、長い日本語の `overflow-wrap: anywhere` を維持し、モックのグラデーションと254px固定ナビは採用しない。

個体管理の入力画面はモックにない製品機能であり、既存の共通カード、入力、ボタン、`CollectionCatalogEditor`、6能力の配分欄を使う。モックでは `.note.error` の文字色だけだが、製品では支援技術へ通知するため、既存の赤い `role="alert"` 共通規則で枠と背景も表示する。

## 検証

| 種別 | 対象 | 確認内容 |
|---|---|---|
| 単体 | `CollectionManager.test.tsx`、`CatalogChoice.test.tsx`、`NatureChoice.test.tsx`、`SyncStatus.test.tsx` | 日本語候補、名称欠損・未知IDの「名称不明」表示、能力配分ラベル、既存の選択・編集・同期回帰 |
| Chromium | `tests/e2e/collection-manager.spec.ts`、`tests/e2e/catalog-selection.spec.ts` | 新規登録・編集の日本語候補、広幅1440px・狭幅390pxでの長文折り返しと横溢れなし、ローカル保存失敗時のalert・入力/ID保持・同内容再試行、カタログ取得失敗時の案内・保持とID手入力、個体操作とパーティ・ボックスの通知種別 |

## 検証結果

- `make check` は修正前の時点で成功していた。今回の修正後は `node --run lint`、`node --run typecheck`、対象単体4ファイル40件が成功した。全体 `make check` は親Runnerが再実行する。
- Playwrightは対象2ファイルで23件を検出した。ローカルChromium実行はプレビューサーバー起動時の `listen EPERM: operation not permitted 127.0.0.1:45173` で停止したため、実ブラウザ操作とスクリーンショット取得はPRのChromium CIへ委託する。取得画像の目視確認は未確認である。
- 回帰試験は広幅・狭幅の初期表示と登録・編集の保存失敗表示を `task-65-wide.png`、`task-65-narrow.png`、`task-65-create-error-wide.png`、`task-65-create-error-narrow.png`、`task-65-edit-error-wide.png`、`task-65-edit-error-narrow.png` に保存する。CIの成功時にも `task-65-screenshots` 成果物として取得できるようにした。

## 差分内訳

比較元は取り込み済みmain側の `e396bb2`。Backlogタスクファイル取込29行を除く追加・削除合計は457行で、実装43行（`CatalogChoice.tsx`1行、`CollectionManager.tsx`42行）、CI設定7行（`ci.yml`）、単体試験15行（`CollectionManager.test.tsx`）、Chromium試験353行（collection-manager 349行、catalog-selection 4行）、本文書39行である。取込込みは486行となる。見積もりとの差は登録と編集の双方について広幅・狭幅の各試験で候補選択、端末保存失敗、入力保持と再試行を登録から編集まで一連に確認し、カタログ取得失敗時の新規・編集とID手入力の回帰試験、成功時にも取得できる画面証跡を追加したためである。別責務の変更は含めない。
