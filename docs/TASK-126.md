# TASK-126 開発デモ: 対戦画面のレイアウト設定を通常利用と分離する

## 目的と範囲

開発用デモの対戦画面で列幅を変更しても、通常画面の端末保存設定を読み書きしないようにする。対象は `BattleColumns`、`BattleEditorView`、`BattleWorkspace` と関連する単体試験、本記録である。既存の対戦UIと狭幅時の折り返しを再利用し、公開API、DB、認証、同期、依存関係は変更しない。

## 受入条件と設計

受入条件は、デモ内の列幅変更はその場だけに反映し、通常の保存済み設定を読み書きせず、狭幅時も本体の折り返しを使用することである。

|項目|設計|
|---|---|
|デモ限定の幅|`BattleColumns` は `persistLayout=false` の間、端末設定を読み込まず、変更を `localStorage` へ保存せず、コンポーネント内の状態だけで幅を保持する。|
|端末保存の非変更|`BattleWorkspace` は `localBattle` がある場合だけ `BattleEditorView` に `persistLayout={false}` を渡す。デモでは `localStorage` の `getItem` と `setItem` を呼ばず、既存の端末保存値を変更しない。|
|再初期化|デモの列幅は独立した状態であり、再マウントまたは再初期化後は手持ち25%、推定25%から開始する。端末設定の保存値はそのまま残る。|
|通常画面|`persistLayout` の既定値は `true` とし、`BattleColumns` が既存の `readBattleLayout` と `saveBattleLayout` を通じて保存設定を復元・保存する。|
|狭幅|既存の `battlePresentationStyles.ts` にある `max-width: 1050px` の2列と `max-width: 650px` の1列をデモでも適用し、専用のレイアウト分岐は置かない。|

## 検証結果

2026年12月31日に現在の作業ツリーで関連単体試験を実行した。

`TMPDIR="$PWD/.cache/task126-tmp" ./node_modules/.bin/vitest run apps/web/src/BattleColumns.test.tsx apps/web/src/battleLayout.test.ts apps/web/src/styles.test.ts apps/web/src/BattleWorkspace.test.tsx --coverage.enabled=false` は4ファイル94件が成功した。デモ相当の `persistLayout=false` で幅変更・再初期化後も `getItem` と `setItem` が呼ばれず、保存値が変わらないこと、通常時の保存と復元、2列・1列への折り返しを確認した。

`./node_modules/.bin/biome check apps/web/src/BattleColumns.test.tsx` と `node --run typecheck` は成功した。比較元は `725f96e` で、今回の差分は実装0行（分離実装は比較元に既に含まれる）、試験62行、文書62行（仕様33行・Backlog 29行）、合計124行である。

|検証項目|実行者|結果|
|---|---|---|
|`make check`|親Runner|実行後に記入|

## 未確認事項

- 実ブラウザでの狭幅表示は目視確認していない。2列・1列への切り替えは既存CSSの規則で確認しており、専用のブラウザ試験は追加していない。
