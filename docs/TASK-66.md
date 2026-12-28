# TASK-66 対戦の手持ちと対面で名前・画像の参照先をそろえる

## 目的と範囲

PCIEL-46 の先行作業として、手持ち6枠と対面2枠が同じ対戦メンバーの種族IDから名前と画像を解決するようにする。対象切替時に旧画像を残さず、画像欠損時は代替名と記号を表示する。HP入力、Undo追従、計算、保存、同期、画像台帳、公開APIは変更しない。

## 実装

- `BattlePresentation.tsx` の `pokemonName` を手持ち・対面・「を場に出す」で共有し、カタログ名、種族ID、`未知のポケモン` の順に解決する。
- `PokemonFrame` は `pokemonImages.ts` の台帳から用途別URLを選び、画像要素をURLごとに付け替える。手持ちは `icon`、対面は `artwork` のままとする。
- 既存の代替名、プレースホルダー、遅延読込、参照元を送らない設定を維持する。

## 検証

- 関連単体: `node_modules/.bin/vitest run apps/web/src/BattlePresentation.test.tsx apps/web/src/BattleWorkspace.test.tsx apps/web/src/pokemonImages.test.ts --coverage.enabled=false` は3ファイル40件成功。名前解決、用途別URL、画像欠損、A→B→欠損の切替を含む。
- 整形・型: 変更した TypeScript 5ファイルの `biome check` と `node --run typecheck` は成功。`git diff --check` も成功。
- Chromium回帰: `tests/e2e/battle-workspace.spec.ts` に正常画像、要素差し替え、404時の代替名を検証する1件を追加し、`playwright test --list` は10件を認識した。試験丙の対面画像だけに404を返し、切替操作前に応答待ちを登録して404応答を確認する。各切替後に対面欄を画面内へ戻し、遅延読込を待つ。親Runnerの外でChromiumの該当試験1件が成功した。
- 画面差分: 同試験は試験甲の正常表示、試験乙への切替後、試験丙の画像が404となった後に対面領域を撮影し、`task-66-opponent-image.png`、`task-66-opponent-image-switched.png`、`task-66-opponent-image-missing.png` を保存する。指定モック `3befe9541212c3d0af871fb9193dee600966a4a4` の相手側見出しと横並びの配置を照合した。3枚とも220×206で、見出しはピンク系、画像枠は左、名前は右。404時も代替名と説明が枠内に収まる。色の完全一致や実画像の絵柄は検証していない。
- 差分: 比較元 `e396bb2`。実装28行、テスト306行、文書21行、Backlog29行の総計384行。テスト増は独立したChromium回帰のroute・fixture準備と画面証跡を含むためで、計算・保存・APIの責務は追加していない。
