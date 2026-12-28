# TASK-76 与被ダメージの表示と計算待ち・失敗時の旧値抑止

## 目的と範囲

中央列の計算結果で、現在の計算対象と入力に対応する与ダメージ・被ダメージだけを表示する。
計算中・失敗・未対応の表示で旧値を残さず、未検証結果の警告を保持する。表示を計算呼出しから
分離して再利用可能にする。対象は対戦計算UI、対応する試験と仕様に限定し、API・DB・認証・
同期・保存・計算式・依存関係・公開は変更しない。

## 実装

- `BattleDamageDisplay.tsx` に、技行と `calculating` / `failed` / `complete` の状態だけを
  受け取る表示部品を追加した。計算中と失敗では結果配列を持たないため旧値を表示せず、
  未対応、ダメージ範囲、未検証警告を既存文言のまま描画する。
- `BattleCalculation.tsx` の Worker 実行部は、入力、相手仮定、全技展開、計算対象から作る
  fingerprint とカタログ参照が現在の描画と一致する結果だけを `complete` として渡す。
  不一致、未完了、失敗ではそれぞれ計算中または失敗状態を表示部品へ渡す。
- `BattleDamageDisplay.test.tsx` で計算中、失敗、範囲集計、未検証警告、未対応、技行なしの
  部品契約を確認する。`BattleWorkspace.test.tsx` で対象やカタログ参照の変更後、再計算失敗・
  未対応時の旧値抑止、未検証成功警告の保持、計算対象・判明技の変更後に要求内容と各行の
  与被範囲が一致する成功遷移を確認する。

## 受入条件の確認

| 条件 | 根拠 |
|---|---|
| 対象変更後の与被結果が現在の対象と一致する | `BattleCalculation.tsx` の fingerprint に計算対象を含め、不一致時は計算中として結果を渡さない。`BattleWorkspace.test.tsx` の対象切替試験で旧範囲 `120–340` が消えることを確認した。 |
| 計算中・失敗・未対応で旧値を抑止する | 表示状態を判別共用体にし、計算中・失敗では結果配列を渡さない。部品試験で各セル `—`、失敗 alert、未対応文言を確認し、画面遷移試験で旧範囲が残らないことを確認した。 |
| 未検証警告を保持する | `BattleDamageDisplay.test.tsx` で未検証 success と partial の alert を確認し、`BattleWorkspace.test.tsx` で計算完了後も参考値警告が残ることを確認した。 |
| 表示を計算呼出しから分離する | Worker と fingerprint 管理は `BattleCalculation.tsx` の `Results` に残し、`BattleDamageDisplay.tsx` は表示用の行・状態だけを受け取る。部品試験は Worker を呼ばずに全状態を描画する。 |
| 関連仕様を更新する | `docs/battle-workspace-flow.md` に、対象・入力変更後の旧値抑止、失敗・未対応、未検証警告、表示部品分離の契約を追記した。 |

## 画面差分と実画面確認

中央列のダメージ表の配置・配色は変更しない。計算中は各行の旧範囲を消して「—」を表示し、
失敗時は旧範囲を消して「計算できませんでした。」のalertを表示する。未対応の行は「未対応・候補を除外しません」と表示する。
計算成功時だけ、現在の対象・技に対応する与ダメージ・被ダメージの範囲を表示する。
実ブラウザでの配色・折り返し・画面画像は、ローカルの待受け制限により未確認であり、
PR CIのChromium試験で確認する。

## 実行結果

- 対象単体: `TMPDIR="$PWD/.cache/task-76" node_modules/.bin/vitest run apps/web/src/BattleDamageDisplay.test.tsx apps/web/src/BattleWorkspace.test.tsx apps/web/src/battleCalculationModel.test.ts --coverage.enabled=false` は3ファイル89件成功。
- 整形・型: 変更したTypeScript 4ファイルの `biome check` と `node --run typecheck` は成功。`node --run build` も既存の500kB超チャンク警告だけで成功した。
- Chromium一覧: `playwright test tests/e2e/battle-workspace.spec.ts --list` は11件を認識した。関連する「計算対象を切り替えると中央列の場と双方の技が追従し、Undoを増やさない」を実行したが、プレビューサーバーが `listen EPERM: operation not permitted 127.0.0.1` で停止し、試験本体と画面画像は未確認。PR CIの `Checks / check` ジョブにある `make check-browser` がこの試験を実行する。
- D1: API・DB・認証・同期を変更しないためタスク固有の対象外とする。ローカルのD1結合試験は未実行で、成功扱いにしない。PR CIの `Checks / check` ジョブは標準として `node --run test:d1` を実行する。
- 標準検証: `make check` は親Runnerが実行する。

## 差分内訳

比較元は `refs/remotes/origin/main`（`3086276`）とする。着手時点の `8636a96` は基準に
含めない。今回の回帰試験追加後は、実装182行
（`BattleCalculation.tsx` 99行、`BattleDamageDisplay.tsx` 83行）、試験435行
（部品試験118行、画面回帰試験317行）、文書65行（仕様8行、本記録57行）、Backlog29行の
合計711行である。表示処理の既存実装を部品へ移した削除67行に加え、対象や判明技、カタログ参照を変更した後の
要求内容、技行ごとの与被範囲、待機中の旧値抑止、失敗・未対応・未検証警告を各部品と状態遷移で
確認する回帰試験を含むため見積もりを超えるが、すべて同一責務の実装・試験・仕様記録である。
