# TASK-92 統合確認: 構築選択・選出・対戦再開の画面を統一する

## 目的と範囲

CHG-001 rev.2 の selection と共通UIの受入条件を、構築選択から選出、対戦開始、
保存対戦の再開まで一続きの対戦ワークスペースとして照合する。確認対象HEADは
`58163d7`（検証時のmain）とし、デザイン基準は
`3befe9541212c3d0af871fb9193dee600966a4a4` の `MockWorkspace.tsx` と `mock.css` とする。

子タスクの実装をやり直さず、現在の実装・仕様・試験と子タスクの証跡を照合する。
認証、同期、保存形式、計算、推定、画像台帳、API、DB、依存関係、計算式、公開は変更しない。

## 着手条件と統合対象

- `PCIEL-39` は、手元の Backlog で分割1/4〜4/4が TASK-63、TASK-67、TASK-76、TASK-84と
  記録されている。対応PRと main 反映コミットは #59 `9b6e6d5`、#69 `aff137b`、
  #81 `ebc7690`、#88 `6d47904` で、4件とも対象HEAD `58163d7` の first-parent 履歴に
  含まれる。各 `docs/TASK-*.md` には変更内容と実行済みの個別検証が記録されている。
- `PCIEL-51` は、許可された手元の `docs/` と `backlog/` に対応PRや完了・main反映を示す
  記録がない。TASK-92本文の分割先 `PCIEL-49〜51` は Backlog の `PCIEL-40` 分割
  （TASK-61、TASK-70、TASK-75）と一致せず、TASK-58 も `PCIEL-69` の先行作業と
  記載されている。このため `PCIEL-51` の完了・main反映は未確認であり、実装内容の照合結果とは
  分けて、着手条件を満たしたとは扱わない。
- 実装対象の照合では、PR #30 のマージ `2b2a25f`、TASK-58の `5012a7d`（#58）、
  TASK-61の `4a94f5f`（#63）、TASK-70の `50e8581`（#74）、TASK-75の `3086276`（#80）が、
  いずれも対象HEADの first-parent 履歴に含まれることを確認した。TASK-75 は独立した
  `docs/TASK-75.md` を持たないが、Backlogの要件、仕様 `docs/battle-workspace-flow.md` の
  更新、画面試験とE2Eで実装内容を確認できる。

## 受入条件の照合

### selection: 状態の区別、選出中の計算、明示開始、再読込・Undo

- `battlePreparationStep` は、editor未選択を `build-unselected`、準備中で相手6枠と自分の選出が
  未着手なら `opponent-empty`、それ以外の準備中を `selection`、開始後と終了後を `null` とする。
  状態は保存値ではなく表示中の `candidate ?? saved?.editor` から導出し、準備案内は端末保存の
  初期化完了後かつ手動操作・候補選択が可能なときだけ表示する
  （`apps/web/src/BattleWorkspace.tsx:1265`、`:1293`、`:1716`）。
- 選出中の「選出中の計算を表示」は `<details>` の開閉状態を中央列と仮想条件の `hidden` に連動させる。
  閉じても `BattleCalculation` と選出入力はアンマウントせず、開閉や計算対象の切替だけでは
  editorを変更しない（`apps/web/src/BattleWorkspace.tsx:1023`、`:1084`、`:1147`）。
- 「対戦開始」は `activateBattle` を呼ぶ明示操作1経路で、`activateBattle` は `status` だけを
  `active` にする。相手枠・選出・選出順は保持され、開閉・計算対象切替・画面切替では開始しない
  （`apps/web/src/BattleWorkspace.tsx:1070`、`packages/domain/src/battle.ts:454`）。
- 保存対戦の再読込は保存済み `BattleEditor` をそのまま表示し、同じ対戦を開き直すときだけ
  選出中計算の開閉と計算対象を初期表示へ戻す。Undo/Redoは保存済みの対戦状態を戻し、
  `data-phase`、対戦ID表示、対戦中・選出中の日本語表示も同じ `battle.status` から決まる
  （`apps/web/src/BattleWorkspace.tsx:998`、`:1016`、`:1045`、`:2109`、`:2265`）。
- 仕様は `docs/battle-workspace-flow.md:8` から `:46` に、選出途中、計算開閉、明示開始、
  再読込、Undo/Redo、終了確認の契約を記載しており、実装と一致する。

### 共通UI: 共通の個体表示と処理の分離

- 選出中と対戦中の手持ち・相手枠、および中央列の対面表示は、いずれも
  `BattlePresentation.tsx` の `PokemonFrame` を使う
  （`apps/web/src/BattleWorkspace.tsx:771`、`apps/web/src/BattlePresentation.tsx:24`、`:127`）。
  一覧は画像用途を省略して既定のアイコンを、中央列は `use="artwork"` を指定する。
  HPラベルは一覧が「自分の枠Nの現在HP」「相手の枠Nの現在HP」、中央列が
  「自分の現在HP」「相手の現在HP」（計算対象の表示時は接頭語「計算対象の」付き）である。
  名前は共通の `pokemonName`、HPは共通の `hpPresentation` で解釈し、画像欠損時も名前を残す。
- 選出と開始後は同じ `ownSection` と `knownSection` を状態別に表示する。個体表示部品は
  表示用の値だけを受け取り、開始・再開・終了の処理を持たない。開始・終了は
  `BattleEditorView`、保存対戦の再開は `BattleWorkspace` の読込処理が担当する
  （`apps/web/src/BattleWorkspace.tsx:752`、`:1075`、`:1234`、`:2098`）。

## デザイン基準との画面差分

- 選出中は構築選択から相手入力までの準備案内カードを操作欄の前に置き、状態名と次の操作を
  表示する。モックの合成データや独自のリセット操作は使わず、保存済み対戦と手動入力を表示する。
- 選出中の計算は明示的に開いたときだけ、仮想条件とともにパーティ入力の下へ表示する。
  選出中は推定カードを隠し、650px以下では1列へ折り返す。長い日本語は `overflow-wrap: anywhere`
  で折り返す（`apps/web/src/BattleWorkspace.tsx:999`、`:1009`、`apps/web/src/styles.css:165`）。
- 実ブラウザのスクリーンショット取得は後記の待受け制限で実施できていない。配置・配色は
  子タスク TASK-61・70・75の仕様、CSS、画面試験で照合した範囲に限り、目視の画素比較は未確認とする。

## 検証結果

- 関連単体・画面・保存・ドメイン試験は、次のコマンドで8ファイル154件が成功し、失敗は0件だった。
  `TMPDIR="$PWD/.cache/task92-agent-tmp" ./node_modules/.bin/vitest run apps/web/src/BattleWorkspace.test.tsx apps/web/src/BattlePresentation.test.tsx apps/web/src/battleCalculationModel.test.ts apps/web/src/BattleDamageDisplay.test.tsx apps/web/src/CalculationCorrections.test.tsx apps/web/src/battlePreparation.test.ts apps/web/src/battleLocal.test.ts tests/battle-workspace.test.ts`
  準備3状態、選出保持、計算開閉、開始1回の保存、選出順の引継ぎ、
  再読込、Undo、共通個体表示、開始・再開・終了の分離を含む。
- ビルド: `TMPDIR="$PWD/.cache/task92-tmp" node --run build` は成功。既存の500kB超チャンク警告がある。
- Chromium一覧: `TMPDIR="$PWD/.cache/task92-tmp" node_modules/.bin/playwright test tests/e2e/battle-workspace.spec.ts --project=chromium --list`
  は14件を認識した。既存の主要E2Eは構築選択、3状態、計算開閉、明示開始、再読込、Undo、
  終了、画像・HP表示を確認する。
- Chromium実行: ビルド後に同じ対象の主要シナリオを実行したが、プレビューサーバーが
  `listen EPERM: operation not permitted 127.0.0.1` で起動できず、ブラウザ試験本体は未実行である。
  実ブラウザ操作と画面画像はPRのCIにある `make check-browser` へ委譲し、未実行を成功扱いにしない。
- D1: API・DB・スキーマを変更しないため本タスクの個別対象外とする。PR CIの `node --run test:d1` は未確認である。
- `make check`: 親Runnerが修正前の対象HEADに対して実行した標準検証は成功した。
  この結果はlint・型・単体・ビルドを含む標準検証の成功として記録し、ブラウザを起動できない
  ため未確認の Chromium 実行・D1 試験とは区別する。文書修正後の対象HEADについては、
  親Runnerが改めて標準検証を実行する。

## 変更規模

比較元 `58163d7` に対する本タスクの変更は `docs/TASK-92.md` と Backlog 記録だけである。
実装・設定・依存関係の変更は0行、既存試験の変更も0行。子タスクで整備された試験が受入条件を
カバーしているため、統合確認タスクで追加・更新する試験はない。
