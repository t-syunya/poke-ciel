# TASK-63 対戦画面を中幅と狭幅で2列から1列に折り返す

## 目的と範囲

PCIEL-39 の分割 1/4 として、TASK-62 で広幅3列にした対戦画面を、中幅2列・狭幅1列へ段階的に折り返す。対象は `BattleColumns`、対戦欄CSS、領域移動ナビ、対応する試験とする。計算、推定、保存、同期、認証、画像台帳は変更しない。

## 配置

- 1051px以上では、左から「手持ち」「場・技」「推定」の3列を維持し、判明情報を左・中央の下段に置く。
- 651〜1050pxでは2列とし、「手持ち」「場・技」を1行目、推定を全幅の2行目、判明情報を全幅の3行目に置く。
- 650px以下では1列とし、「手持ち」「場・技」「推定」「判明情報」の順に縦積みする。
- 選出中は651px以上で「手持ち」と「相手の判明情報・入力」を2列、650px以下で1列に積み、計算欄を開いた場合は両パーティ欄の下へ置く。
- DOM順、視覚順、領域移動リンク順は全幅で「手持ち → 場・技 → 推定 → 判明情報」に揃える。幅変更はCSSだけで行い、入力要素を作り直さず、入力値とフォーカスを保持する。
- 列と操作部品は `min-width: 0` と `overflow-wrap: anywhere` を維持し、長い日本語や長い識別子でも横へあふれさせない。

## デザイン基準との差分

配置の基準は `3befe9541212c3d0af871fb9193dee600966a4a4` の `MockWorkspace.tsx` と `mock.css` とする。1050px以下で「手持ち」と中央を2列、右側の推定と下段の判明情報を全幅にする構成に合わせた。製品側の既存ナビ幅、6枠入力、手動状態、実際と仮想の分離、モック・未接続表示は維持する。

## 検証

- 関連単体: `node_modules/.bin/vitest run apps/web/src/BattleColumns.test.tsx apps/web/src/BattleWorkspace.test.tsx apps/web/src/styles.test.ts apps/web/src/battleLayout.test.ts apps/web/src/BattlePresentation.test.tsx --coverage.enabled=false` は5ファイル43件成功。1051px・1050px・650pxの境界、3列・2列・1列の主要CSS規則、選出画面の2列・1列と計算欄の行指定、旧1000px条件と並べ替えの不在、領域ナビ順、幅設定の保存を含む。
- 整形・型・ビルド: 変更した5ファイルの `biome check`、`node --run typecheck`、`node --run build`、`git diff --check` は成功。ビルドには既存の500kB超チャンク警告がある。
- Chromium回帰: `tests/e2e/battle-workspace.spec.ts` に、1440pxと1051pxの3列、1050pxの2列と全幅2・3行目、650pxと390pxの1列順、長い種族IDを場に出した状態での横溢れと名前・操作部品の交差なし、選出中の計算欄を開閉した各幅での2列・1列配置と重なりなし、幅変更前後のフォーカスと入力値保持を追加した。`playwright test --list` は9件を認識した。
- この検証環境ではプレビューサーバーの待受けが `listen EPERM: operation not permitted 127.0.0.1:45173` となり、Chromium試験本体は実行できなかった。PRのCIにある `make check-browser` と親Runnerの検証へ委ね、実ブラウザでの表示・画面差分・スクリーンショット取得は未確認とする。撮影記録はタスク指定に従い PCIEL-56 で扱う。D1は変更対象外であり、標準CIの `node --run test:d1` は親RunnerまたはCIへ委ねる。`make check` 全体も同じく親Runnerへ委ねる。
