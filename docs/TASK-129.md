# TASK-129 部品カタログ: 判明・未観測・推定中と候補の有無の比較

開発専用の `/components.html` に、本体の `BattleStateFields` と `OpponentInference` を使った合成例を追加する。
実API・認証・同期・永続保存・Worker・実推定には接続せず、通常画面の認証・保存・同期を変更しない。

## 表示

`BattleStateFields` は既存の「実際の状態」「仮想条件」に「未観測」を追加する。未観測では天候・フィールド・全壁を `null`、全個体の最大HPと現在HPを `null` とし、天候と壁は「不明」、HP入力は空、HPゲージなしで表示する。

`OpponentInference` は次の5状態を合成入力で表示する。候補は `inferenceResultSchema` を通した合成結果を使い、候補なしと未観測を別の表示にする。

|状態|合成入力|期待する表示|
|---|---|---|
|判明情報|技 `fakeout`・`knockoff`、特性 `intimidate`、持ち物 `null`、推定結果なし|技・特性は「判明」、持ち物は「判明・なし」、推定結果なし|
|未観測|技なし、特性・持ち物なし、推定状態 `idle`|技・特性・持ち物は「未判明」、推定結果なし。「推定候補なし」は出さない|
|推定中|推定状態 `loading`|「推定結果を読み込み中です。」|
|候補あり|候補1件（ガオガエン、持ち物 `null`、weight 0.75、listed true）|推定タグ、持ち物なし、近似スコア75%、環境確率「未取得」|
|候補なし|`ready` で候補0件|「推定候補なし。」。未観測の「未判明」は出さない|

`BattleStateFields` の仮想条件変更はその例のローカル状態だけに反映し、実際の状態・未観測・他の例を変更しない。

## 制約

- 開発専用の `/components.html` に限定し、本番ビルドとPWAへ含めない。
- 本体の既存部品と `workspaceStyles` を再利用し、共通部品・共通スタイル・依存関係を追加しない。
- 合成データのみを使い、実通信・実Worker起動・ログイン・永続保存・同期なし。画像の新規参照もない。

## 検証

- `TMPDIR="$PWD/.cache/task129-tmp" ./node_modules/.bin/vitest run apps/web/src/components/ComponentCatalog.test.tsx apps/web/src/BattlePresentation.test.tsx --coverage.enabled=false` は2ファイル24件成功（ComponentCatalog 16件、BattlePresentation 8件）。
- 変更した5ファイルの `biome check` と `node --run typecheck`、`node --run build` は成功した。ビルドには既存の500 kB超チャンク警告がある。`apps/web/dist` に部品一覧の文言・入口は含まれない。
- `TMPDIR="$PWD/.cache/task129-tmp" ./node_modules/.bin/playwright test tests/e2e/component-catalog.spec.ts --project=chromium --list` は7件を認識した。
- 実ブラウザのE2EはサンドボックスのTCP待受け制限があるため実行しない。`make check-browser` で `tests/e2e/component-catalog.spec.ts` を確認する。未実行を成功扱いにしない。
- `make check` は親Runnerの標準検証に委ねる。API・DBを変更しないためD1試験は対象外。

## 変更規模

比較元は HEAD `0d658db`（PCIEL-182のmain反映コミット）。実装は156行（合成例130、未観測状態24、登録2）、試験は203行（単体103、E2E 100）、文書は70行（本記録38、README 3、Backlog 29）で、合計429行。見積もり216行を超える主因は、スキーマ検証を通す合成候補データ130行と、状態差・非伝播・判明情報不変を単体とE2Eで確認する203行。既存部品の変更はない。
