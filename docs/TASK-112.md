# TASK-112 統合確認: 個体・パーティ管理、自由計算、環境統計、データ管理の表示を統一する

## 目的と範囲

個体・パーティ管理、自由計算、環境統計、データ管理について、共通スタイルと表示部品の利用、
データ取得処理との分離、既存の操作維持を統合確認する。対象は現在の作業ツリーだが、子タスクの
実装と個別試験をやり直さず、既存の仕様、試験、子タスクの証跡を照合する。API、DB、認証、
同期、保存形式、計算、推定、画像台帳、依存関係は変更しない。

デザイン基準はコミット `3befe9541212c3d0af871fb9193dee600966a4a4` の
`apps/web/src/mock/MockWorkspace.tsx` と `mock.css` の配置・配色とする。モックの合成データ、
固定値、独自の終了・リセット処理、デモ専用分岐は使用しない。

## 子タスクの証跡

作業ツリーの仕様と試験では、個体管理を `TASK-65`、パーティ管理を `TASK-71`・`TASK-108`、
自由計算を `TASK-64`・`TASK-56`、環境統計を `TASK-79`、データ管理を `TASK-102`、
共通ナビと外枠を `TASK-59` の記録で確認できる。各記録は個別の対象ファイル、実装内容、
実行済み検証、Chromium 実行の制約を保持している。

2026年12月30日、Plane の完了記録と GitHub のマージ履歴を照合した。前提の5件はすべて Done。
括弧内は main のマージコミットで、いずれも確認対象の HEAD（0fb196ac）に含まれる。
照合には Plane の各タスクに記録された PR と `git merge-base --is-ancestor` を使った。

- PCIEL-55 データ管理 #108（b25f32e8）
- PCIEL-40 構築選択・選出・対戦再開 #96（91bc79b2）
- PCIEL-52 パーティ管理 #75（7b04174e）
- PCIEL-53 自由計算 #60（e396bb2b）
- PCIEL-37 通常画面の日本語化 #120（0fb196ac）

検索候補の PR #30（2b2a25f8）も同じ手順で main への反映を確認した。

分割後の環境統計は、`TASK-79` が PCIEL-41 の分割 3/4、PR #78（`f80cdbc`）と記録しており、
同コミットが確認対象の HEAD に含まれることも確認した。ただし、PCIEL-54 と PR #78・`TASK-79`
を正式に対応づける記録は、許可された手元資料では確認できない。このため PCIEL-54 の完了・
main 反映は未確認とし、PCIEL-52〜55 の全子 PR が反映済みとは判定しない。

## 受入条件の照合

### 共通スタイル

- 4画面は共通の `styles.css` を読み込み、ナビ `#202536`、背景 `#f7f8fc`、強調 `#5750c7`、
  カード `#ffffff`、罫線 `#d1d5e5`、フォーカス `#8981ed` の共通トークンを使う。
  入力、ボタン、無効状態、フォーカス、エラー、折り返しは全体規則を共有し、画面別CSSで
  上書きしない（`apps/web/src/styles.css:1`、`:30`、`:66`、`:73`、`:128`、`:396`）。
- 管理、自由計算、環境統計、データ管理の外枠は `WorkspaceNavigation` の
  `.workspace-panel.ui-card` に入る（`apps/web/src/WorkspaceNavigation.tsx:72`）。
  環境統計のサマリーとカテゴリ、データ管理の同期状態と保存済み構築は `.ui-card`、
  状態表示は `.ui-status` と `data-tone` を使う（`apps/web/src/MetaStatistics.tsx:22`、
  `apps/web/src/SyncStatus.tsx:81`、`:84`）。
- 自由計算の4領域とデータ管理の内側の競合カードは、役割固有のクラスで配置するが、
  共通トークン、罫線、角丸、余白、フォーカス、無効状態、折り返しの規則を共有する
  （`apps/web/src/styles.css:240`、`:425`）。管理の個体詳細ダイアログも共通トークンと
  共通の操作・エラー規則を使う（`apps/web/src/styles.css:136`）。
- 環境統計は広幅2列、データ管理の競合一覧は広幅2列で、どちらも800px以下で1列になる。
  自由計算は利用可能幅1100px以下で2列、800px以下で1列になる。各カードは `min-width: 0` と
  `overflow-wrap: anywhere` を持ち、長い日本語を横へ溢れさせない。

### 表示部品とデータ取得の分離

- `CatalogChoice` と `NatureChoice` は、個体・パーティ管理と自由計算で共有部品として
  使う。両部品は値とコールバックを受け取り、カタログ取得や保存を実行しない
  （`apps/web/src/CatalogChoice.tsx:39`、`apps/web/src/NatureChoice.tsx:4`）。
- `CollectionFields` は個体・パーティ管理とデータ管理の競合修正で共有し、props の値と変更操作だけを
  扱う（`apps/web/src/CollectionManager.tsx:573`、`apps/web/src/SyncStatus.tsx:162`）。
  `CollectionCatalogEditor` はカタログ取得を持つ機能部品であり、表示専用の共通部品へ移していない。
- `MetaContent` は確定済みの `MetaResult` だけを受け取り、取得処理を持たない。取得は
  `MetaLookup`・`MetaStatistics` と構築支援側に残す（`apps/web/src/MetaStatistics.tsx:15`、
  `:122`、`apps/web/src/PlanningSupport.tsx:50`）。構築支援は同じ `MetaContent` を再利用する。
- `DataManagementStatus` は状態値と再試行コールバックだけを受け取り、同期処理を持たない。
  同期処理は `SyncStatus` に残す（`apps/web/src/SyncStatus.tsx:36`、`:81`）。
  共通表示へデータ取得処理を持ち込んでいない。

### 維持する操作

- 日本語候補選択ではかな・半角・部分一致、名称欠損時と未知値の「名称不明」表示を
  個体・パーティ管理、自由計算で共有する。名称欠損や未知IDの保存値を置換しない。
- 登録・保存では個体・パーティ管理で保存失敗後も入力と下書きを保持し、同じ内容で再試行できる。
  自由計算は下書き保存失敗時に更新を抑止し、再保存または確認付き破棄まで入力と版を保持する。
- 下書き復元では保存済みの旧版下書きと登録個体の読込みで入力を独立コピーし、元データを変更しない。
- 環境統計では利用不可、正常、旧版、カテゴリの欠損、未掲載を区別する。旧正常版の警告と
  欠損・割合不明を維持し、未掲載を0%や0件へ読み替えない。
- 同期失敗からの再試行ではログイン要、同期中、同期失敗、要確認、同期待ち、同期済みを区別し、
  再試行中の重複送信を防ぐ。HTTP 503 など認証状態を維持する一時的な通信失敗では端末の
  未同期データと一時情報の下書きを保持する。401・403 ではログイン要へ移行して
  `TemporaryInfo` を取り外すため、未保存入力の保持は保証しない。

## デザイン基準との画面差分

- 基準モックのグラデーションは採用せず、共通トークンの単色で統一している。ナビ幅も254px固定と
  ラベル非表示にせず、全機能を残す12remと800px以下の折り返しを採用する。
- 自由計算とデータ管理の内側の領域は、外枠の `.ui-card` に対して配置用・競合比較用の専用クラスを
  持つ。共通の配色、罫線、状態色、入力、フォーカス、折り返しは使うが、すべての入れ子を同じ
  カード寸法にしない。
- 個体・パーティ管理の一覧と詳細入力はモックにない製品機能であり、共通入力、共通エラー、
  日本語候補、6枠・能力配分の既存構造を維持する。操作の結果はモックの合成データではない。
- 実ブラウザでの画像取得と目視の画素比較は、後記の待受け制限により未実施である。

## 検証結果

- 対象単体・CSS: 次のコマンドで14ファイル216件が成功した。日本語候補、名称欠損、登録・保存、
  下書き復元、統計の欠損・旧版・未掲載、同期失敗の再試行、共通CSS、表示と取得の分離を確認した。
  `TMPDIR="$PWD/.cache/task112-tmp" node_modules/.bin/vitest run apps/web/src/CollectionManager.test.tsx apps/web/src/CollectionManager.review.test.tsx apps/web/src/CatalogChoice.test.tsx apps/web/src/NatureChoice.test.tsx apps/web/src/collectionReview.test.ts apps/web/src/freeCalculationModel.test.ts apps/web/src/freeCalculationPresentation.test.ts apps/web/src/CalculationCorrections.test.tsx apps/web/src/MetaStatistics.test.tsx apps/web/src/PlanningSupport.test.tsx apps/web/src/PlanningSupport.interaction.test.tsx apps/web/src/SyncStatus.test.tsx apps/web/src/App.test.tsx apps/web/src/styles.test.ts --coverage.enabled=false`
- 標準検証: `TMPDIR="$PWD/.cache/task112-tmp" make check` は終了コード0。Biome 338ファイル、
  型検査、Vitest 65ファイル908件、ストレージ・同期・ドメイン・マスター・HP・計画・推論・容量・
  自動化の各検査、本番ビルドが成功した。ビルドには既存の500 kB超チャンク警告がある。
  実行環境では `xcrun` のキャッシュ作成警告が出たが、コマンドの終了コードは0だった。
- Chromium一覧: 対象5ファイル（`collection-manager.spec.ts`、`catalog-selection.spec.ts`、
  `free-calculation.spec.ts`、`meta-statistics.spec.ts`、`data-management.spec.ts`）で61件、
  共通UIの `common-ui.spec.ts` で2件を認識した。
- Chromium実行: 関連試験を実行すると、プレビューサーバーが
  `listen EPERM: operation not permitted 127.0.0.1` で起動できず、試験本体は未実行だった。
  PR CI の `make check-browser` に委託し、実ブラウザでの操作と画面確認は未確認とする。
  D1 の統合試験は隔離したデータベースを使うため、PR CI の D1 integration（`node --run test:d1`）に委ねる。ローカルでは未実行。
- PCIEL-37 は管理上 Done、PR #120（`0fb196ac`）は確認対象の HEAD に含まれる。一方、
  `docs/TASK-110.md` は、正常時と旧版時の両方で `MetaContent` が `result.version` の
  SHA-256 ダイジェストを通常表示するため、通常画面の日本語化が未完了だと記録している。
  現行の `apps/web/src/MetaStatistics.tsx:38` にも同じ通常表示が残る。したがって
  PCIEL-37 の完了記録と成果物の判定は一致せず、解消を示す正式な根拠がないため、
  統合確認の前提は満たしていない。日本語化の実装修正はこの証跡の対象外である。

## セルフレビューと変更規模

4画面の受入条件、共通表示部品の入力、子タスクの証跡、試験結果を照合した。共通UIの実装は
確認できたが、PCIEL-54 の正式対応が未確認であり、PCIEL-37 の完了記録と現行の環境統計表示も
一致しない。このため全子 PR の反映と着手条件を満たしたとは判定せず、統合確認は未完了とする。
実装、試験、設定、依存関係は変更せず、本記録と `docs/TASK-102.md` の保証範囲だけを修正した。
既存の未実行 Chromium と上記の不一致を成功扱いにしていない。
