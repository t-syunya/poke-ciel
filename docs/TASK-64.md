# TASK-64 自由計算の表示を統一する

## 目的と範囲

自由計算画面の配置・配色を既存の共通UIと基準モックへそろえる。対象は `apps/web/src/FreeCalculation.tsx`、共通CSS、関連試験と本仕様とする。認証・同期・保存・計算・推定・画像台帳の処理、API・DB・計算式・依存関係は変更しない。

デザイン基準はコミット `3befe9541212c3d0af871fb9193dee600966a4a4` の `apps/web/src/mock/MockWorkspace.tsx` と `mock.css` とする。合成データ、固定数値、独自の終了・リセット操作、デモ専用分岐は移植しない。

## 表示契約

- 広幅では「攻撃側」「防御側と計算条件」「計算結果」を左から3列に置き、下段に「育成・構築支援」を全幅で置く。1100px以下では2列、800px以下では1列へ折り返す。
- 各領域は白いカード、共通の罫線・角丸・影・余白で表示し、`min-width: 0` と `overflow-wrap: anywhere` で長い日本語を折り返す。入力、選択肢、表、ボタンは狭幅でも横へあふれさせない。
- 画面上部にデータ版・エンジン、端末下書きの状態、保存・破棄操作、登録個体の読込、ルール選択を置く。既存の保存失敗メッセージ、再試行、確認付き破棄、下書き版選択を維持する。
- 計算中は結果欄に「計算中」、Worker失敗時は既存のエラー表示、計算結果が未対応の場合は「数値未対応」を表示する。未検証警告と `CalculationCorrections` は維持する。
- 旧データ版の下書きを選んだ場合も、版・復元メッセージ・入力値を保持し、同じ3列／1列の配置で操作できる。
- `CatalogChoice`、`NatureChoice`、`CalculationCorrections`、`PlanningSupport`、共通CSSの入力・フォーカス・無効規則を再利用し、同じ計算を重複実装しない。既存の手動更新、仮想比較と判明情報の分離は変更しない。
- ページ見出しは `WorkspaceNavigation` 側に1つだけ表示し、自由計算内の重複した見出しを外す。履歴比較で埋め込む場合のみ指定見出しを残す。

## モックとの画面差分

配置と配色は基準モックの「左・中央・右・下段」の構成を自由計算の入力と結果へ対応付けた。モックの合成候補、固定数値、対戦終了・リセット操作は使用しない。共通ナビゲーションと共通カードの既存差分は変えていない。

## 検証

- 関連Vitest: `styles.test.ts`、`SyncStatus.test.tsx`、`freeCalculationPresentation.test.ts`、`freeCalculationModel.test.ts`、`CalculationCorrections.test.tsx`、`PlanningSupport.interaction.test.tsx` の6ファイル51件が成功した。CSSクラス・3列／2列／1列の切り替え・表の折り返し、共通フォーカス／無効規則を上書きしないこと、既存の自由計算・保存・表示を確認した。
- 型・整形・ビルド: `node --run typecheck`、変更5ファイルの `biome check`、`node --run build` が成功した。ビルドには既存の500kB超チャンク警告がある。`git diff --check` も成功した。
- Chromium試験: `tests/e2e/free-calculation.spec.ts` に1440px／390pxの配置、横スクロールなし、スクリーンショット保存、保存失敗時の更新抑止を広幅・狭幅で確認する試験を追加した。`tests/e2e/catalog-selection.spec.ts` の旧版下書き復元を広幅・狭幅で確認するよう更新した。`playwright test --list` は両ファイル10件を認識した。
- この環境ではプレビューサーバー起動時に `listen EPERM 127.0.0.1:45173` となるため、Chromium実試験は実行していない。PRのCIにある `make check-browser` へ委託し、実行時に `task-64-desktop.png` と `task-64-narrow.png` を保存する。実ブラウザの目視・画面画像比較は未確認である。
- `make check` 全体は親Runnerの標準検証に委ねる。D1はAPI・DBを変更していないため対象外である。

## 変更規模

比較元は `292c865` とする。追加・削除合計は実装622行（`FreeCalculation` 470、`styles.css` 152）、試験435行（`styles.test` 71、Chromium 364）、文書33行で、合計1090行。`FreeCalculation` の470行はカード分割に伴う既存JSXの再インデントが大半で、空白無視では71追加・21削除となり、計算ロジックの変更はない。試験は広幅・狭幅の配置、保存失敗時の更新抑止、旧版復元を各層で確認するため元の見積もりを上回る。別責務の追加はない。
