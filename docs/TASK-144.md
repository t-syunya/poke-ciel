# TASK-144 デモで推定根拠を表示し切り替え後の古い結果を捨てる

## 目的と範囲

開発用デモの型推定で、本体の推定Workerが返した候補と観測ごとの適用根拠を本体の表示部品に表示する。場面変更・リセット・保存対戦の表示切替・アンマウント・再確認では旧実行を停止し、遅延した成功・失敗応答を新しい表示へ反映しない。仮想編集で判明情報を変更しない。対象は `apps/web/src/BattlePresentation.tsx`、`apps/web/src/BattleWorkspace.tsx`、`apps/web/src/demo/DemoEntry.tsx`、関連試験、README、本記録とする。

実API・統計取得・認証・同期・永続保存・本番配信・実データへの切り替え・公開API・DB・依存関係は変更しない。先行PRで接続済みの合成観測と推定Workerをそのまま使い、計算Workerとは別に扱う。

## 設計

- `OpponentInference` は、結果がある場合に「観測ごとの適用根拠・未検証状態」を折りたたみ表示する。根拠の理由は既存の `inferenceReason` で日本語化し、未検証・未対応でも候補を除外しない。旧形式の根拠なしと評価対象なしを区別する。
- `BattleWorkspace` はデモから渡す外部の推定状態を、保存済み推定の内部取得状態より優先して `BattleEditorView` へ渡す。外部推定指定時は保存済み推定の内部取得を開始しない。デモの合成観測は現在の対戦相手とID・版・種族が一致しないため、明示した外部推定だけ対戦一致検査を飛ばす。対戦中以外では結果を表示せず、判明情報には現在の対戦相手を使う。
- `DemoEntry` は推定状態を `loading`・`ready`・`unavailable` で管理する。開始時に旧結果を消し、実行世代を更新する。成功応答は候補と根拠を表示し、Workerエラーまたは失敗通知は再確認可能な状態にする。再確認は旧実行を停止して新しく開始する。
- リセット・場面変更・保存対戦の表示切替・アンマウントでは、旧実行を停止して実行世代を進める。`runObservationInference` の停止処理に加え、`DemoEntry` でも旧世代の成功・失敗コールバックを無視する。

## 受入条件との対応

|受入条件|対応|
|---|---|
| 合成観測から本体の推定Workerで候補・根拠を表示する | `runDemoInference` の結果を `DemoEntry` が受け取り、`BattleWorkspace` 経由で `OpponentInference` に候補と根拠を表示する。 |
| 統計の直接fetchを含む実API要求なし | 推定処理はデモのメモリ内カタログだけを読み、環境統計取得関数を渡さない。単体試験で `fetch` 未使用を確認し、E2Eに `/api/` 要求ゼロの確認を置いた。 |
| 未対応で候補除外せず | UIはWorker結果の候補をそのまま表示する。未対応ルールセットでも保存構築の候補が残る既存単体試験を維持する。 |
| 中断・場面変更で旧結果を破棄 | リセット・場面変更・保存対戦の切替・アンマウントで停止し、実行世代が古い成功・失敗応答を無視する。開始時は旧結果を消す。 |
| 仮想編集で判明情報を変更しない | 既存の `BattleEditorView` は実際の状態と仮想条件を分離し、外部推定でも判明情報に現在の対戦相手を使う。既存画面試験を維持する。 |
| 失敗時も実データへ切り替えない | Workerエラー・失敗は `unavailable` として再確認を表示し、通常版や実APIへ切り替えない。 |

## 検証結果

2027年1月1日に現在の作業ツリーで次を確認した。

- 単体・画面試験: `TMPDIR="$PWD/.cache/task144-vitest" ./node_modules/.bin/vitest run apps/web/src/BattlePresentation.test.tsx apps/web/src/BattleWorkspace.test.tsx apps/web/src/demo/DemoEntry.test.tsx apps/web/src/demo/inference.test.ts --coverage.enabled=false` は4ファイル121件が成功した。根拠の本文表示と候補保持、外部推定の優先と再確認、成功・失敗・旧応答破棄、仮想編集との非干渉、未対応時の候補保持、理由名 `__proto__` のフォールバックを確認した。
- 静的検証: 今回変更した3ファイルの `./node_modules/.bin/biome check`、`node --run typecheck`、`cd apps/web && node --run typecheck`、`git diff --check 5e358af` が成功した。既存の実装7ファイルは前回の `biome check` と型チェックを成功済みである。
- ビルド: `node --run build` が成功した。既存の500 kB超チャンク警告は残るが、`apps/web/dist` に `demo.html`、`DemoEntry`、`createDemoBattleStore`、`runDemoInference` の参照は含まれない。
- Playwright: `demo-entry.spec.ts` は19件を認識した。親RunnerのLima実行では18件が成功し、推定Worker試験は待機中の古いスナップショットを参照したため失敗した。修正後はページから最新状態を再取得して照合する。ローカル実行は開発サーバー起動時に `listen EPERM: operation not permitted 127.0.0.1` となり、ブラウザを開始できなかった。今回追加した「環境参照なし」表示の確認を含む修正後の実ブラウザ実行は未確認であり、成功扱いにせずPRのCIによる `make check-browser` に委ねる。
- `make check`: 親Runnerの標準検証に委ねる。

未確認事項は修正した推定Worker試験の再実行による候補・根拠・「環境参照なし」表示、場面切替時の旧結果非表示、リセット後の新結果表示である。実API・永続保存・通常画面の実装は変更していないため、D1試験は対象外である。

## 差分

比較元は `5e358af`。追加と削除の合算は、実装176行（`BattlePresentation.tsx` 23、`BattleWorkspace.tsx` 47、`DemoEntry.tsx` 102、`inferencePresentation.ts` 4）、試験750行（`BattlePresentation.test.tsx` 154、`BattleWorkspace.test.tsx` 192、`DemoEntry.test.tsx` 232、`demo-entry.spec.ts` 172）、文書・記録74行（README 2、本記録43、Backlog原文29）である。本記録とBacklog原文を含む合計1000行で、見積もり262行を738行上回る。以前記録した753行は競合解消前の `bc84fc1` に対する比較の中間集計である。

主因は画面状態の遷移、Workerの成功・失敗・取消の遅延応答、仮想編集との分離、既存の保存済み推定との優先関係を単体・画面・E2Eの各層で確認したことと、Chromiumで実時間の切替・失敗復帰を検証するWorker制御を追加したことである。競合解消後は、候補IDの照合、保存対戦切替時の旧結果破棄、理由名 `__proto__` のフォールバック、E2Eの「環境参照なし」表示を確認する回帰試験を追加した。実装は外部推定の受け渡しと実行世代による破棄に限定し、通常版の認証・同期・保存、実API、DB、依存関係は変更していない。
