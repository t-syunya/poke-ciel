# TASK-88 統合確認: 対戦中の場・技・ダメージ・型推定を3列に整理する

## 目的と範囲

CHG-001 rev.2 の battle・safety・inference・共通UIの受入条件を、統合済みの対戦画面で照合する。
初回の統合確認対象HEADは `6d47904`（検証時のmain）、初回の文書を実装した時点の比較元は `acd0427` とする。
前回の文書差分は `acd0427` を比較元とし、前回復旧後は `refs/remotes/origin/main`（`06264c3`、PR #90）を
比較元として tree `e690017` を確認対象とした。これらの記録は履歴として残す。今回の文書差分は
`refs/remotes/origin/main`（`77d4768`、PR #92、TASK-89）を比較元とし、tree `a8c9317` を確認対象とする。デザイン基準は
`3befe9541212c3d0af871fb9193dee600966a4a4` の `MockWorkspace.tsx` と `mock.css` とする。

## 着手条件と統合対象

- PCIEL-38 は、Backlogの TASK-44／53 に「PCIEL-38 の分割 1/2／2/2」とあり、各仕様の検証結果と main の PR #49（`771b2d4`）・PR #52（`5bb0dca`）が対応する。PR #30 は main の first-parent 履歴にあるマージコミット `2b2a25f` で、対象HEAD `6d47904` の祖先であることを確認した。
- PlaneのPCIEL-48はDoneで、完了記録の[PR #88](https://github.com/t-syunya/poke-ciel/pull/88)は2026年12月29日08:12 JSTにmainへマージされた。マージコミット `6d479047ee333a627b84e9be107fb8fc3415988e` は検証対象HEADそのもので、mainのCIも成功した。
- 統合対象は共通配色・ナビの TASK-44／53、3列と折返しの TASK-62／63、名前・画像・HPの TASK-66／67、状態と計算対象の TASK-58／61／70／73／75／76、推定・仮想条件の TASK-83／84である。子PRは main の first-parent 履歴にあり、すべて対象HEADの祖先である。対応は次のとおり。TASK-44 #49 `771b2d4`、TASK-53 #52 `5bb0dca`、TASK-58 #58 `5012a7d`、TASK-61 #63 `4a94f5f`、TASK-62 #56 `6b7ba00`、TASK-63 #59 `9b6e6d5`、TASK-66 #62 `a2a3fbe`、TASK-67 #69 `aff137b`、TASK-70 #74 `50e8581`、TASK-73 #71 `67a7a07`、TASK-75 #80 `3086276`、TASK-76 #81 `ebc7690`、TASK-83 #84 `f6558dc`、TASK-84 #88 `6d47904`。
- 復旧後の main は PR #90（`06264c3`、TASK-85）を含む。PR #90は履歴JSON取込の確認操作、候補保持、未保存時の更新抑止、取込中の編集ロック、本人・世代・ready照合を `BattleHistory`、`SyncStatus`、`SyncSession`、APIと関連試験へ追加した。対戦画面と共有する `SyncStatus` / `SyncSession` の更新安全性判定と排他制御も変わるが、差分照合では3列、仮想条件分離、計算表示、推定の対戦実装と関連試験に変更はない。共有部分の変更は TASK-85 の仕様と試験の範囲として扱い、本タスクで再実装しない。
- 現在の main は PR #92（`77d4768`、TASK-89）を含む。PR #92は `CollectionManager` の特性候補を指定ルールと種族・フォルムで絞り込み、画面実装・関連単体・E2E・仕様を変更した。変更は `apps/web/src/CollectionManager.tsx`、関連単体・E2E、`docs/M04.md`、`docs/TASK-89.md` とBacklog記録に限られ、対戦画面、計算・推定層、`packages/sync` に変更はない。差分照合では、3列、仮想条件分離、計算表示、推定の対戦実装と関連試験に変更がないことを確認した。したがって、TASK-89 の変更は本タスクの受入条件に影響しない。本タスクで再実装しない。
- 本タスクでは子実装を再実行せず、受入条件と証跡の照合だけを行う。成果物は本ファイルとBacklog記録だけで、実装・試験・設定・依存関係を変更しない。子PRの関連コミットの変更は `apps/web`、対戦E2E、CI設定、仕様・報告に限定され、`packages`、`apps/api`、`infra`、`package.json`、lockfileは変更されていない。

## 受入条件の照合

### battle

- `BattleWorkspace` は `BattleColumns` 内に `battle-own`、`battle-center`、
  `battle-side-column` を置く。対戦中は1051px以上で `battlePresentationStyles.ts` のグリッドが
  左から手持ち、場・技・与/被ダメージ、推定・仮想条件の3列になり、左ナビの右に表示する。
  判明情報の `.battle-known` は1〜2列目の下段に別枠で置く。選出中は右列を解除し、650px超で2列、650px以下で1列に固定する。選出中の計算開閉・対象切替・開始後への引継ぎは関連単体とE2Eで確認する。
- 計算対象は `resolveCalculationTargets` の同じ結果を `BattlefieldPreview` と
  `BattleCalculation` へ渡す。場の画像・名前・最新HPは選択メンバーのIDから参照し、
  中央の技行とダメージは同じ対象から計算する。選択変更後は旧対象の結果を破棄し、
  画像URLが変われば画像要素を差し替える。画像欠損時も `PokemonFrame` が名前と記号を残す。
- 関連単体: `BattleWorkspace.test.tsx` の配置・画像・HP・対象切替、`BattlePresentation.test.tsx` の
  名前・画像・欠損、`BattleColumns.test.tsx` と `battleLayout.test.ts` の列幅操作。関連E2Eには、
  1440pxの3列と下段配置、画像404、計算対象切替が含まれる。

### safety

- 実際の手動状態は `setLatestState` で `battle.latest` を更新し、仮想条件は
  `compareBattleState` で別の `editor.virtual` を更新する。天候・フィールド・壁・HP・
  現在の特性・持ち物の仮想変更は実状態、選出、開始時コピー、判明情報、推定表示、
  Undo/Redo履歴を変更しない。計算用の型仮定も画面内の仮定に限定し、判明情報へ保存しない。
- 手動HP訂正、判明情報の追記・訂正、「を場に出す」、Undo/Redo、終了確認の取消と確定は
  既存操作を維持する。終了確定時だけ最新状態・Undo/Redo・仮想を破棄し、結果と判明情報を残す。
- `BattleCalculation` は入力・仮定・全技展開・計算対象から作るfingerprintとカタログ参照が
  現在の描画と一致する結果だけを成功として渡す。計算中・失敗時は結果配列を持たず、
  各セルを `—` にする。未対応は「未対応・候補を除外しません」、未検証または部分対応は
  参考値警告を表示し、旧値や未検証警告の消失を防ぐ。
- 関連単体: `BattleWorkspace.test.tsx` の仮想分離・Undo/Redo・終了・旧値抑止・警告保持と、
  `BattleDamageDisplay.test.tsx` の全表示状態。

### inference

- 右列の `OpponentInference` は、表示中のactiveな対戦ID・版・対象個体・種族に一致する
  保存済み推定だけを表示し、仮想条件を参照しない。Observedな保存形式と直接保存の
  `InferenceResult` を扱い、不一致・遅延応答・期限切れは表示しない。
- 推定候補には「推定」、判明済み情報には「判明」、未確定には「未判明」を付けて区別する。
  候補の重みは探索済み候補内の近似スコアとして表示し、欠損した確率を0%や100%へ補完しない。
  環境確率が未取得なら「未取得」、未掲載なら「なし（未掲載）」とし、未探索・打切り・
  候補生成未完了・矛盾は警告する。右列と中央列にモックの行動候補や準備中の表示枠はない。
- 関連単体: `BattlePresentation.test.tsx` の候補・判明情報・欠損表示と、
  `BattleWorkspace.test.tsx` の保存形式・版／個体／種族照合・取得失敗・再確認・世代破棄。
  関連E2Eには推定候補と判明情報の分離、種族不一致の非表示、Observation結果の表示がある。

### 共通UI

- 手持ちと対面は `PokemonFrame`、場は `BattlefieldPreview`、技・与/被ダメージは
  `BattleCalculation` と `BattleDamageDisplay`、推定は `OpponentInference`、仮想条件は
  `BattleStateFields` を再利用する。列・カードの共通規則は `BattleColumns` の
  `battlePresentationStyles.ts` と `styles.css` が担い、モックの合成データや固定値、
  独自の終了・リセット処理は移植していない。

## デザイン基準との画面差分

- 基準モックは、左の手持ち、中央の場・技・ダメージ・相手の計算用型、右の推定・行動候補・
  相手の型、下段の判明情報を置く。製品は同じ3列と下段別枠を保ちつつ、行動候補を対象外とし、
  相手の計算用型は中央の既存計算用仮定を使う。右列は推定候補と仮想条件を縦に並べる。
- 右列の推定カード内にも判明済みの要約を置くため、下段の `.battle-known` と情報が重複する。
  別枠要件は満たすが、モックの情報配置より重複が残る。既存の青系・薄いカード配色と
  狭幅ナビは TASK-59 の共通UI差分を維持する。
- 長い日本語と識別子は `min-width: 0` と `overflow-wrap: anywhere` で折り返し、
  対戦中は1051px以上で3列、651〜1050pxで2列、650px以下で1列へ切り替える。
  選出中は650px超で2列、650px以下で1列となり、右列の推定カードは表示せず、計算開閉時の仮想条件を下段に置く。

## 検証結果

- 初回の統合確認時点（対象HEAD `6d47904`）の過去記録は次のとおり。
  - 関連単体: `TMPDIR="$PWD/node_modules/.cache/task-88-tmp" node_modules/.bin/vitest run apps/web/src/BattleColumns.test.tsx apps/web/src/BattleDamageDisplay.test.tsx apps/web/src/BattlePresentation.test.tsx apps/web/src/BattleWorkspace.test.tsx apps/web/src/battleCalculationModel.test.ts apps/web/src/battleLayout.test.ts apps/web/src/battleLocal.test.ts apps/web/src/battlePreparation.test.ts apps/web/src/battleSync.test.ts --coverage.enabled=false` は9ファイル162件成功。
  - ビルド: `node --run build` は成功。既存の500kB超チャンク警告がある。
  - Chromium一覧: `playwright test tests/e2e/battle-workspace.spec.ts --project=chromium --list` は14件を認識した。
  - Chromium実行: ビルド後に同じ対象を実行したが、プレビューサーバーが
    `listen EPERM: operation not permitted 127.0.0.1` で起動できず、試験本体は未実行である。
    実ブラウザでの表示・操作・画面画像は未確認とし、PR CIの `make check-browser` へ委譲する。
- 前回比較元 `acd0427` 時点の過去記録: 文書修正前に行われた親Runnerの `make check` は成功した
  （共有された検証結果）。文書修正後は親Runnerが再確認する。D1はMiniflareのローカル待受けを
  必要とするため、この実行環境で `node --run test:d1` を実行できない。READMEとCIで必須の
  D1検証はPR CIへ委譲する。
- 復旧後（比較元 `06264c3`、確認対象 tree `e690017`）: PR #90の差分は TASK-85 の実装・関連試験・
  仕様に限定され、対戦画面固有の3列、仮想条件分離、計算表示、推定の実装は変更されていないことを差分で照合した。
  親Runnerから共有された `make check` は成功（`status: passed`）だが、共有結果には実行コミット／treeが
  含まれず、tree `e690017` での実行とは断定できない。今回の変更は文書のみで、実装・試験は変更しない。
  対象HEADのPR CIはスキップされており、ChromiumとD1の結果は対象HEADのCI成功まで未確認である。
  マージには対象HEADのCI成功が必要である。
- 今回（比較元 `77d4768`、確認対象 tree `a8c9317`）: PR #92の差分を照合し、変更が TASK-89 の特性候補の
  実装・関連試験・仕様に限定され、対戦画面固有の3列、仮想条件分離、計算表示、推定の実装と関連試験に
  変更がないことを確認した。親Runnerから共有された `make check` は成功（`status: passed`）だが、
  共有結果には実行コミット／treeが含まれず、tree `a8c9317` での実行とは断定できない。
  今回の差分は文書2ファイルだけで、実装・試験の変更は含まない。対象HEADのPR CIはスキップされており、
  ChromiumとD1の結果は対象HEADのCI成功まで未確認である。マージには対象HEADのCI成功が必要である。

## 変更規模

初回の統合確認対象 `6d47904` から前回比較元 `acd0427` までは、PR #89により6ファイル、
追加591行・削除15行の差分がある。PR #89の差分は持ち物候補の実装・関連単体・E2Eと文書のみを変更し、
対戦画面の対象実装と関連試験は変更していない。
前回比較元 `acd0427` から復旧後の比較元 `refs/remotes/origin/main`（`06264c3`）までは、PR #90が13ファイルを変更し、
追加1,325行・削除43行の差分がある。内訳は TASK-85 の実装365行、試験905行、文書・証跡98行で、
履歴JSON取込を画面と同期層へ接続する機能とその境界試験である。PR #90の変更は main 由来で、
このタスクの変更には含めない。
前回の比較元 `refs/remotes/origin/main`（`06264c3`）に対する本タスクの変更は2ファイル
142行（`docs/TASK-88.md` 113行、Backlog記録29行）で、実装・試験・設定・依存関係の変更は含まない。
今回の比較元 `refs/remotes/origin/main`（`77d4768`）に対する本タスクの変更は2ファイル
152行（`docs/TASK-88.md` 123行、Backlog記録29行）で、実装・試験・設定・依存関係の変更は含まない。
