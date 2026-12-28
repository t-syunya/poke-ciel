# TASK-73 中央列の場と双方の技を選択対象に合わせる

## 目的と範囲

PCIEL-47の先行作業として、中央列の計算対象で選んだ自分・相手のメンバーに、場の表示と自分・相手双方の技行を一致させる。計算対象の切替では対戦の保存内容、実際の場、選出、判明情報、Undo履歴を変更しない。既存の計算結果、通常・急所、未検証警告、未対応技の保持を維持し、計算待ち・失敗時の旧値抑止は扱わない。公開API、DB、認証、依存関係は変更しない。

## 実装

- `battleCalculationModel.ts` に、対戦メンバーに存在しない計算対象を空文字へ正規化する `resolveCalculationTargets` を追加した。
- `BattleWorkspace.tsx` の `BattleEditorView` で計算対象と実際の場への追従状態を管理する。初期状態と「を場に出す」操作後は `battle.latest.activeSlots` に追従し、計算対象のボタンで選んだ側だけ追従を解除する。手動の場変更をUndo/Redoで戻しても、追従中の側は復元後の `activeSlots` を使い、明示選択した側は選択を保つ。
- `BattlePresentation.tsx` の `BattlefieldPreview` は任意の `targets` を受け取る。指定時は領域名と見出しを計算対象と明示し、実際の場と異なる側には `activeSlots` のメンバー名または「未選択」を併記する。未指定時は従来の「実際の場」と `activeSlots` を使う。
- `BattleCalculation.tsx` は計算対象を親から受け取る制御部品にし、ボタン押下時だけ親の状態を変更する。計算モデル、Worker、結果fingerprint、警告表示は変更しない。
- 合成対戦の単体試験で、対象切替後の場・双方の技行・HP、実際の対戦内容の不変、`を場に出す` との連動、手動変更とUndo/Redoへの追従、明示選択した対象の保持、対象を置換した後に旧表示と比較を閉じることを確認する。E2Eでは2対2の合成対戦で同じ表示を確認し、切替前後の中央列を撮影する。長い表示名で双方を切り替えた390px幅では、中央列と内容の横方向のはみ出しがないこと、対象名と実際の場の併記、双方の技行、手動の場変更を確認する。
- 成功したCIから `task-73-target-before.png` と `task-73-target-after.png` を `task-73-screenshots` 成果物として取得できるようにした。

## 検証

| 受入条件 | 根拠 |
|---|---|
| 対面変更時に双方の技と場の表示が一致する | `BattleWorkspace.test.tsx` で計算対象を自分側・相手側の順に切り替え、場の名前・画像・HPと `battleCalculations` の双方の技IDが同じ対象へ変わることを確認した。`tests/e2e/battle-workspace.spec.ts` には実画面上の与ダメージ・被ダメージ行と「計算対象の場」「実際の場」の区別を確認する合成対戦試験を追加した。 |
| 既存の計算結果と警告を維持する | Worker実行や `Results` の表示処理は変更していない。対象単体68件に加え、E2E試験でダメージ範囲と「未検証の条件を含みます。計算結果は参考値です。」を確認する。 |
| 計算対象の切替で保存内容と手動操作を変えない | 単体試験で対象切替前後のeditorが一致し、E2Eで対象切替後もUndoが無効のままであることを確認する。手動の場変更はUndo/Redoで実際の場・HP・技表示へ戻り、HP訂正のUndo後も明示選択した計算対象を保つ。 |
| 境界・失敗例を確認する | 単体試験で計算対象のメンバーを置換した後、旧対象を表示せず比較を閉じ、空になった側を再選択できることを確認した。カタログ未取得時の手動変更とUndo/Redo、選択対象と実際の場が異なる場合の領域名・メンバー名、未選択時の表示も確認する。E2Eでは長い表示名で双方を切り替えた390px幅の中央列について、横方向のはみ出し、併記、技行、手動操作を確認する。 |
| 関連仕様を更新する | `docs/battle-workspace-flow.md` に、中央列の場と双方の技が計算対象へ従い、保存状態とUndo履歴を変更しない契約を追記した。 |

### 実行結果

- 対象単体: `TMPDIR="$PWD/.cache/task-73" node_modules/.bin/vitest run apps/web/src/BattleWorkspace.test.tsx apps/web/src/battleCalculationModel.test.ts apps/web/src/BattlePresentation.test.tsx --coverage.enabled=false` は3ファイル68件成功。
- 型・整形: `node --run typecheck` と、変更したTypeScriptファイルの `biome check` は成功。`git diff --check` も成功。
- E2E一覧: `TMPDIR="$PWD/.cache/task-73" node_modules/.bin/playwright test tests/e2e/battle-workspace.spec.ts --list` は11件を認識した。
- Chromium: 追加した合成対戦1件（長い表示名を使った390px幅を含む）を実行したが、プレビューサーバーが `listen EPERM: operation not permitted 127.0.0.1` で停止し、試験本体は未実行。`make check-browser` はPRのCIと親Runnerに委ねる。CI成功時は `task-73-target-before.png` と `task-73-target-after.png` を `task-73-screenshots` 成果物として保存する。作業環境ではスクリーンショット未生成のため、画像による配置・配色と画面差分の目視確認は未実施。
- 標準検証: `make check` は親Runnerが実行する。

比較元は `aff137b`。実装・設定は追加130行・削除37行の計167行、試験は追加847行・削除35行の計882行、文書・タスク記録は追加73行・削除1行の計74行、合計1123行である。実装は`BattlePresentation.tsx`と`BattleWorkspace.tsx`で計算対象の表示名と実際の場への追従を分けて管理し、`.github/workflows/ci.yml`でTASK-73の画面証跡を成功時に保存する。試験は2対2の合成対戦fixtureを使い、対象切替、手動「を場に出す」、Undo/Redo、カタログ未取得、対象消失、長い表示名と390px幅、双方の技行・HP・警告、画面証跡を同じ責務の回帰試験として確認する。保存・APIの責務は追加していない。
