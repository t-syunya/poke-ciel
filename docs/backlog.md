# 新規プロジェクトでの仕様管理

GitHubの「Use this template」で作成し、clone先で次を実行する。macOS・Linuxとも開発ツール用のnpmと、そのグローバルbinに通ったPATHが必要。アプリの依存には追加しない。

```sh
make install-backlog
backlog --version
make init-backlog
backlog config get projectName
```

公式CLIが生成した backlog/config.yml を配布する。clone直後からDoDが有効になり、毎回initウィザードや指示生成を実行せずに済む。初回のみディレクトリ名を設定する。表示名を変える場合は backlog config set projectName "表示名" を使う。空のディレクトリはGitに保存されず、レコード作成時に生成される。ツール更新時はMakefileの固定版を変更し、一時cloneで以下の操作を再確認する。

## 仕様の置き場所

READMEは起動方法、docs/overview.mdは目的・制約、docs/architecture.mdは現行構成を扱う。機能・非機能要件、API、データモデル、機能別の詳細設計は継続して参照する単位で backlog/docs/ にまとめる。templates/spec.md は設問の例として使う。判断の背景・選択・影響は backlog/decisions/ に残す。個別の受入条件・計画・検証結果は backlog/tasks/ のタスクに集約し、他の文書からはIDまたはリンクで参照する。Notionは個人Wiki・調査・横断知識に使う。

```sh
backlog instructions overview
backlog doc create "検索仕様" --type specification
backlog doc update DOC-1 --content "検索結果は登録日順で表示する。"
backlog decision create "登録日順を採用" --context "新着を先に確認したい" --decision "登録日の降順" --status accepted
backlog task create "検索順を変更" --ac "最新の登録が先頭に表示される"
backlog task edit TASK-1 --plan "並べ替えを変更し、日付の異なる2件で確認する"
backlog task TASK-1 --plain
backlog task edit TASK-1 --check-ac 1 --check-dod 1 --final-summary "変更内容と実際の検証結果を記録"
```

IDは各コマンドが返した値を使う。タスクはYAMLメタデータとMarkdown本文を持つ。チェックは1始まりで、実際に確認できた項目だけを更新する。共通DoDはconfigの definition_of_done に追加でき、新規タスクにコピーされる。タスク固有分は作成時の --dod で追加する。

## PlaneとRunner

Planeで起票・優先順位・依存・進捗を管理し、AutomationのSpecからGit上のタスクを参照する。CodexはAGENTS.mdに従い、Runnerが要求した完了報告形式を守る。自動コミット・リモート操作・他ブランチのタスク参照は無効。仕様と実装は同一ブランチでレビューし、人間がマージする。

将来のAdapterは作業ツリーのconfig存在とCLIバージョンを確認し、未導入リポジトリの初期化は明示的な移行操作とする。Plane UUIDとBacklog ID・対象リポジトリの対応を永続化し、再試行時はUUIDから既存レコードを取得する。独立worktreeでの同時採番は同一IDを生じ得る。採番と対応記録をリポジトリ単位で直列化し、後続worktreeから先行タスクが見える基準コミットを定める必要がある。作成後・対応記録前の停止も照合対象とする。仕様・AC・結果をCLIから読み、検証証跡と突合してPRへ渡す。マージ確認とPlane更新はRunner側の既存責務とする。

既存案件は個別の移行PRでCLI版と設定を揃え、既存AGENTS.mdへ必要な規則を統合する。対象機能を一つ選び、現行仕様をGitへ移してNotionにはリンクを残す。CLI・DoD・CIを確認してから対象を広げる。

公式資料: [固定版README](https://github.com/MrLesk/Backlog.md/tree/v1.57.4)
