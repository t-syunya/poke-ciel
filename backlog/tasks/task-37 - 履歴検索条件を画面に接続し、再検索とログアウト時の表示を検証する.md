---
id: TASK-37
title: 履歴検索条件を画面に接続し、再検索とログアウト時の表示を検証する
status: To Do
assignee: []
created_date: '2026-12-16T00:38:17Z'
labels: []
dependencies: []
ordinal: 37000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
<div><h3>目的と受入条件</h3><p>PCIEL-77 分割 3/3。先行 PCIEL-147。最新mainから開始し、旧Runの未公開差分は不要。</p><p>apps/web履歴画面・tests/e2eと関連仕様。日時・勝敗・構築・相手・ルール・タグの既存検索条件を利用し日時の形式・時差・範囲外・逆転を検証。日時両端、空、詳細、再検索、画面離脱とログアウトで古い応答が画面に戻らないことをChromiumで遅延を入れて確認。本人の一覧から詳細までと既存の認証切替試験を統合確認。</p><h3>範囲・検証</h3><p>本人分離・同意撤回・7日削除を維持。既存カーソルと欠損行はPCIEL-140・144で別管理。固定IDの非公開プレビュー限定。実データ・公開・集計利用前に両件を解消。AGENTS.md、DB、公開API、認証方式変更は対象外。ローカルmake check必須。サンドボックスで待受不能な場合のみ既存CI checkのChromium・D1に委託可。理由・試験・未確認点を記録し実装完了可。実失敗は免除せずCI合格必須。</p><p>実装65、試験85、仕様・生成物38、計188行。単独検証できる一つの動作と回帰試験を同一PRに含める。追加＋削除の目標100行、上限300行。超過見込みは検証を削らず再分割。</p><h3>Automation</h3><p>Repository: https://github.com/t-syunya/poke-ciel</p></div>

<!-- loop-work-item:ed10fa62-c222-47ce-9aa2-757952722610 -->
<!-- SECTION:DESCRIPTION:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [ ] #1 すべての受入条件を満たした
- [ ] #2 必要なテストを追加・更新した
- [ ] #3 テストが成功した
- [ ] #4 適用可能なLint・型チェックが成功した
- [ ] #5 セルフレビューを完了した
- [ ] #6 関連する仕様書を更新した
- [ ] #7 スコープ外の変更が含まれていない
<!-- DOD:END -->
