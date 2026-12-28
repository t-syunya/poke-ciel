# TASK-61 構築選択から相手入力までの空状態を区別する

## 実装

- `apps/web/src/BattleWorkspace.tsx` に、表示中の editor から準備状態を判定する
  `battlePreparationStep` を追加した。未選択は `構築未選択`、準備中で相手6枠が空かつ
  自分の選出が未着手なら `相手未入力`、それ以外は `選出途中` とする。
- 各状態は既存の操作欄の上に共通カードで表示し、次に行う操作を文言で示す。状態や
  次の操作を保存する項目は追加せず、`candidate ?? saved?.editor` から表示時に導出する。
  そのため画面切り替え、Undo、再読込後の復元でも既存の保存内容と入力途中の値を維持する。
  状態が変わったことを補助技術へ通知するため、案内領域は `aria-live="polite"` のライブ領域にする。
- `apps/web/src/styles.css` に共通の白いカード、強調色の左罫線、折り返し規則を追加した。
  `docs/battle-workspace-flow.md` に3状態と復帰時の保持を追記した。

## 検証結果

- `node_modules/.bin/vitest run apps/web/src/BattleWorkspace.test.tsx`: 34件成功。
- `node_modules/.bin/vitest run apps/web/src/styles.test.ts apps/web/src/BattleWorkspace.test.tsx`: 37件成功。
- `node_modules/.bin/biome check`（変更4ファイル）とTypeScriptのルート・Web型検査: 成功。
- `playwright test --list tests/e2e/battle-workspace.spec.ts`: 9件を認識。
- 該当Chromium試験は `listen EPERM 127.0.0.1:45173` でプレビューを起動できず、試験本体を実行できなかった。PRのCIにある `make check-browser` へ委託し、実際の画面表示・狭幅・操作後の保持は未確認とする。
- `make check` は親Runnerの標準検証に委ねる。API・DBを変更していないため、D1試験は対象外とする。

## 画面差分と範囲

画面差分は既存の操作欄より前に共通テーマの案内カードを追加し、状態名と次の操作を本文中に置く点だけである。実ブラウザのスクリーンショット比較は上記の待受け制限で未実施。基準モックの合成データ・固定値・デモ用の終了やリセットは移植していない。

比較元は `refs/remotes/origin/main` の `292c865`。変更は `BattleWorkspace`、対戦画面の共通CSS、対応試験、仕様・証跡に限定し、API・DB・認証・同期・保存形式・計算式・推定・画像台帳・依存関係は変更していない。
