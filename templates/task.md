# <具体的な変更を表すタスク名>

## 目的

このタスクで実現する動作と理由。

## 実装範囲

- 変更すること:
- 変更しないこと:

## 完了条件の参照先

AutomationのSpecに、受入条件を持つBacklogタスクのGitHub URLを指定する。PlaneのUUIDとBacklog IDは個別に扱う。

## 依存関係

前提タスクのID、または「なし」。IDを書く場合はPlaneのblocked_byにも登録する。

## 実行・公開の承認

- このタスクの自動実装・検証: 未承認
- Runnerによるcommit・push・Task単位のPR作成: 未承認
- RunnerによるPlane状態・説明欄の更新: 未承認

ユーザーの承認後に対象と範囲を記録する。ラベル付与は承認後に行う。

## Automation

Repository: https://github.com/OWNER/REPOSITORY
Spec: https://github.com/OWNER/REPOSITORY/blob/BRANCH/backlog/tasks/TASK_FILE.md

この欄はPlaneの説明へ見出しと値を含めて転記する。OWNER・REPOSITORY・BRANCH・TASK_FILE.mdは実在する値へ置換する。TaskをModuleへ所属させ、Repository・Specが共通ならModule側のAutomation欄へ設定してもよい。
