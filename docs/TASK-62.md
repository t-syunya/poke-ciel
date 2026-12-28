# TASK-62 対戦画面を広幅で3列に配置する

## 目的と範囲

PCIEL-45 の先行作業として、1440pxの既存対戦画面を「手持ち・場と技・推定」の3列に揃える。表示順と操作対象の一致を確認し、既存の狭幅表示、幅設定の保存、計算・推定の内容は変更しない。中幅と狭幅で2列から1列へ折り返す後続作業は含めない。

## 配置と操作対象

- 1000px超では左から「自分のパーティ（手持ち）」「場・HP・技とダメージ」「相手の型推定と環境統計モック（推定）」を1行目の3列に置き、相手の判明情報を1〜2列目の下段に置く。既存のグリッド列幅と1000px以下の縦積み条件は変更しない。
- DOM順と領域ナビ順を `own → center → mock → known` に揃え、広幅での視覚順と読み上げ・フォーカス順を一致させた。各領域のID、移動リンク、操作内容は維持している。1000px以下では既存CSSの `order` により `own → center → known → mock` の縦積みを維持する。
- カラム幅スライダーの表示と `aria-label` を「手持ち」「推定」に変更し、左スライダーが1列目、右スライダーが3列目を操作することを明示した。端末保存キー `poke-ciel:battle-columns:v1`、保存値 `{ own, opponent }`、範囲15〜35、中央40%以上の制約は維持する。
- 推定モック欄は下段と結合せず1行目だけに置く。既存の `align-items: start` と合わせ、右列の外枠を下段の高さまで伸ばさない。

## モックとの画面差分

配置と配色の参照元は、指定コミット `3befe9541212c3d0af871fb9193dee600966a4a4` の `MockWorkspace.tsx` と `mock.css` とする。左に手持ち、中央に場と技、右に推定、その下の1〜2列目に判明情報を置く構成は一致する。

一方、製品では既存の6枠選出・手動状態・仮想比較・キャッシュ取得状態をそのまま表示する。モックの合成候補、固定数値、行動候補、独自の終了・リセット操作は移植していない。画像枠は既存のプレースホルダーと権利未確認表示を維持し、モック以外の共通配色や狭幅ナビの差分は `docs/TASK-59.md` の記録から変更していない。

## 検証

- 関連単体: `node_modules/.bin/vitest run apps/web/src/BattleColumns.test.tsx apps/web/src/BattleWorkspace.test.tsx apps/web/src/battleLayout.test.ts apps/web/src/BattlePresentation.test.tsx apps/web/src/styles.test.ts --coverage.enabled=false` は5ファイル41件成功。DOM順、領域ナビ順、スライダーと列の対応、保存形式、狭幅用CSSの回帰を含む。
- 整形・型・ビルド: 変更したTypeScript6ファイルの `biome check`、`node --run typecheck`、`node --run build`、`git diff --check` は成功。ビルドには既存の500kB超チャンク警告がある。
- Chromium回帰: `tests/e2e/battle-workspace.spec.ts` に、1440pxでのDOM順・3列の座標・下段配置・領域ナビ順・幅スライダー操作、390pxでの縦積み順と横スクロールなしを追加した。実行時は `task-62-desktop.png` と `task-62-narrow.png` を保存する。
- この環境ではローカル待受けが `listen EPERM` となり、Chromiumもバンドル不足で起動できないため、追加したChromium回帰は未実行である。CIの `make check-browser` と親Runnerの `make check` に委ね、実画面の目視・スクリーンショット生成は未確認とする。未実行の検証を成功としては扱わない。

差分は比較元 `6b24f37` に対して、実装464行、テスト159行、文書（本ファイル）を含む。実装の大部分は既存のパーティ入出力JSXをDOM順に合わせて移動したもので、新しい機能や計算変更はない。
