# TASK-79 環境統計の表示を統一する

## 目的と範囲

PCIEL-41 の分割 3/4 として、環境統計の結果表示を共通カードと状態表示へそろえる。
対象は `apps/web/src/MetaStatistics.tsx`、共通CSS、対応する単体・CSS・Chromium試験、
関連仕様に限定する。認証・同期・保存・計算・推定・画像台帳、API・DB・依存関係は
変更しない。

デザイン基準はコミット `3befe9541212c3d0af871fb9193dee600966a4a4` の
`apps/web/src/mock/MockWorkspace.tsx` と `mock.css` とする。モックの合成データ、
固定数値、独自の終了・リセット処理は移植しない。

## 表示契約

- 統計取得は `MetaLookup` と `MetaStatistics` に残し、`MetaContent` は確定した
  `MetaResult` だけを受け取る表示部品として再利用する。
- `MetaContent` はサマリーと6カテゴリを `.ui-card` の共通カードで表示する。
  利用不可も同じカード内の状態として表示し、候補を除外しない既存文言を維持する。
- `fresh` は「正常」、`stale` は「旧正常版」の状態表示で区別する。カテゴリの
  `data-state` は、空配列を `unpublished`、欠損フラグがあり項目を含む場合を
  `missing`、それ以外を `fresh` とする。
- 欠損カテゴリは「欠損あり」と該当項目の「割合不明」、未掲載カテゴリは
  「掲載データなし」を表示する。実データの0%は `fresh` カテゴリ内の0%行として
  維持し、未掲載の0%や0件へ読み替えない。
- カテゴリカードは広幅で2列、800px以下で1列にし、`min-width: 0` と
  `overflow-wrap: anywhere` で長い日本語や識別子を折り返す。共通フォーカスと
  無効状態の規則は上書きしない。

## モックとの画面差分

基準モックのカード、余白、影、強調色、狭幅での縦積みを共通テーマのトークンと
`.ui-card` へ対応付けた。製品側では既存の版・種族・取得日・集計日・帰属・
未掲載注意・旧正常版の案内を維持し、統計の取得と対戦参照操作は変更しない。
実ブラウザでのスクリーンショット取得と目視比較は、プレビューサーバーの待受け制限に
より今回未実施である。

## 検証

- 対象単体・CSS: `node_modules/.bin/vitest run apps/web/src/MetaStatistics.test.tsx apps/web/src/styles.test.ts --coverage.enabled=false` は2ファイル12件成功。共通カード、状態トーン、正常・欠損・未掲載の状態、0%行、旧版、利用不可、2列・1列と折り返し、取得処理の分離を確認した。
- 整形・型・ビルド: 変更したTypeScript/TSX/CSS 5ファイルの `biome check`、`node --run typecheck`、`node --run build`、`git diff --check` は成功した。ビルドには既存の500kB超チャンク警告がある。
- Chromium一覧: `playwright test tests/e2e/meta-statistics.spec.ts --list` は1件を認識した。既存の合成データと操作を再利用し、1440px・390pxのカード配置、長い日本語の折り返し、状態区別を同じ試験へ追加した。
- Chromium実行: `playwright test tests/e2e/meta-statistics.spec.ts` はプレビューサーバー起動時に `listen EPERM: operation not permitted 127.0.0.1` で停止し、試験本体は未実行である。この環境制限のため、PRのCIにある `make check-browser` へ委託する。実ブラウザでの表示・操作・画面差分は未確認であり、成功扱いにはしない。
- D1: API・DBを変更していないため対象外とする。`make check` 全体は親Runnerの標準検証に委ねる。

## 変更規模

比較元は `refs/remotes/origin/main` の `67a7a07` とする。追加・削除合計は実装194行
（`MetaStatistics` 115、共通CSS 79）、試験248行（単体113、CSS 49、Chromium 86）、
仕様5行と本記録である。実装は共通カード、広幅・狭幅の切替、4種類の状態トーンを
1つの表示責務として追加しているため見積もりを上回るが、300行未満で別責務はない。
試験は状態の到達可能性を判定表として単体へ、カード配置と折り返しをChromiumへ
分けたため増えている。既存の作業ツリーにあった未追跡のBacklogタスク票は変更していない。
