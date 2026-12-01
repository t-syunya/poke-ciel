# Loopとの接続と運用

## 役割

| 対象 | 管理するもの |
| --- | --- |
| このリポジトリ | 仕様、実装、開発ルール、検証コマンド |
| Plane | Work Item、Module、State、Label、正式な依存関係 |
| 共通loop-engineering | タスク選択、Codex実行、検証、レビュー、公開、SQLiteによる復旧 |
| ユーザー | 実行・公開範囲の承認、仕様判断、agent:autoのPRマージ |

## 初回セットアップ

1. 共通RunnerのREADMEに従い、Node.js 22.9以降、対応するCodex CLI、認証済みGitHub CLI、Plane API v1を準備する。現在のRunnerのローカル検証はmacOSの`sandbox-exec`が必要。
2. 対象リポジトリを`~/Projects/<owner>/<repo>`へcloneする。GitHub URLの指定だけではRunnerはcloneしない。
3. **共通Runner側の**`.env`へ`PLANE_BASE_URL`、`PLANE_API_KEY`、`PLANE_WORKSPACE_SLUG`を設定する。初回は`MAX_PARALLEL_TASKS=1`とする。認証情報を対象リポジトリへコピーしない。
4. PlaneでReady、In Progress、Review、Blocked、Done、CancelledのStateと、`agent:auto`、`agent:autopilot`、`agent:manual`、`risk:high`の4種類のLabelを揃える。既存Projectでも不足分を確認し、`agent:autopilot`だけを欠かさない。
5. タスクをModuleに所属させる。[タスク書式](../templates/task.md)のAutomation欄へRepositoryとSpecを記載する。不足分はModuleの説明から補われ、Task側の指定が優先される。
6. 完了条件と依存関係を具体化する。依存は本文だけでなく正式なblocked_byへ登録する。
7. ユーザーが対象タスク・接続先・外部更新範囲を承認した後、対象1件だけに運用に応じて`agent:auto`または`agent:autopilot`を付け、Readyにする。`agent:manual`や`risk:high`を付けたタスクは選択されない。

## 自動実行ラベルの使い分け

| Label | 動作 |
| --- | --- |
| `agent:auto` | 実装・検証・PR作成・レビュー修正・合格通知まで。マージはユーザーが行う。 |
| `agent:autopilot` | 上記に加え、既存のCI・レビュー等の条件を満たしたらRunnerが自動マージし、Doneへ同期する。 |
| `agent:manual` | 自動実行の対象外。 |
| `risk:high` | 自動実行の対象外。 |

Labelの用意とタスクへの付与は別操作。テンプレートをコピーするだけではPlaneのLabelは作成されない。
自動マージまで承認したタスクにだけ`agent:autopilot`を付ける。実装エージェント自身は直接マージしない。

## 公開を保留した試験

以下は共通Runnerのディレクトリで実行する。`PROJECT_ID`は試験対象のPlane Project IDまたは識別子へ置き換える。

```sh
npm start -- status
npm start -- --project PROJECT_ID --no-publish
```

`--no-publish`でもPlane更新、Codex実行、ローカル変更、検証、GitHub状態の照会は行う。commit・push・PR作成は保留する。`--once`もdry-runではない。既存Runnerと重複起動しない。

後述の検証の契約を満たしてから、小さな試験タスクで接続を確認する。まず実装と検証が完了し、公開待ちになることを確認する。現在のRunnerはこのテンプレートの`make check`を自動実行しないため、そのまま試験を開始しない。

## PRまでの試験

1. 公開するタスクとbranch、commit・push・PR作成・Plane更新の範囲について承認を得る。
2. 他のタスクが選択されないよう、試験専用Project内で対象1件だけが自動実行対象になっていることを確認する。
3. `Ctrl+C`または`make down`でRunnerを止め、同じProjectを`--no-publish`なしで起動する。
4. ローカル検証とセルフレビューが成功し、対象TaskのPRが作成され、PlaneがReviewになることを確認する。
5. PRの差分とCIを確認する。`agent:auto`はユーザーがマージする。`agent:autopilot`はRunnerが既存の合格条件を確認して自動マージする。どちらも実マージ後にPlaneがDoneへ同期されることを確認する。

認証、仕様、完了条件、検証が不足している場合は停止理由を解消する。公開待ちや実行失敗をDoneとして扱わない。

## 検証の契約

このテンプレートは`make check`を検証の入口とする。Python・Node.js・Swiftなど、採用した技術の検証コマンドをMakefileから呼び出す。CIにも各技術の実行環境と依存パッケージの準備を追加する。

**共通Runnerはまだこの契約に未対応。** 現在は`package.json`の`test`、`lint`、`typecheck`、`build`、`check`だけを自動実行し、Makefile・pytestなどは検出しない。初期テンプレートには`package.json`を含めていないため、ローカル検証がスキップされる。この状態を検証成功と判断せず、Runner側で`make check`の実行、必要な実行環境・依存準備、sandboxの対応を整えてから`agent:auto`を有効にする。今回のテンプレート変更はRunner本体を変更しない。

Node.jsを選ぶ場合は、npm scriptsの検証を利用できる。Runnerはlockfileがあれば`npm ci --ignore-scripts`、なければ`npm install --ignore-scripts`で準備する。インストール時のlifecycle scriptを必要とする構成は別途検証する。Pythonなどの依存準備へこの処理が適用されるわけではない。

検証はworktreeと一時領域への書き込みを前提とする。既存の共有認証情報や外部ネットワークが必要な検証はそのまま利用できない。現在のmacOS sandboxのlocalhost許可は厳密なループバック限定ではなく、自機のLANアドレスへの接続やwildcard待ち受けに制約があるため、共通RunnerのREADMEを確認して利用環境を判断する。

## 停止と復旧

```sh
# 共通Runner側で実行
make down
npm start -- status
npm start -- dashboard
```

ダッシュボードは既定で`http://127.0.0.1:4173`。`make down`はダッシュボードを停止しない。Runner停止時の実行は次回起動時に既存の復旧処理で確認される。

失敗したタスクは自動で繰り返し実行されない。停止理由と既存worktreeの変更を確認し、通常Runnerを止めてから必要に応じて再判定する。

```sh
npm start -- retry RUN_ID
```

`retry`は同じworktreeで実装・検証を再実行し、commit・push・PR作成はしない。再実行にはPlaneがIn Progressで、`agent:auto`とModule・Repositoryが有効である必要がある。worktree不整合やPR公開後などは、停止理由に沿って個別に復旧する。SQLite、branch、worktreeを削除してやり直さない。

## テンプレートから除外するもの

APIキー、`.env`、SQLite、実行履歴、ログ、worktree、特定案件のProject/Module ID、個人の絶対パス。Runner本体の更新は共通リポジトリで行う。
