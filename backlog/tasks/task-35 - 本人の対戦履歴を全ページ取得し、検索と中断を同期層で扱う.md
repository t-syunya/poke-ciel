---
id: TASK-35
title: 本人の対戦履歴を全ページ取得し、検索と中断を同期層で扱う
status: To Do
assignee: []
created_date: '2026-12-15T23:05:52Z'
labels: []
dependencies: []
ordinal: 35000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
<div><h3>目的と受入条件</h3><p>PCIEL-77 分割 1/3。先行 PCIEL-76・136。最新mainから開始し、旧Runの未公開差分は不要。</p><p>packages/sync/src/session.mjs・型定義と同期試験。既存listCollectionとPCIEL-76の検索を再利用。PCIEL-136で承認・マージ済みのX-Expected-Ownerと403処理を全ページで利用し、APIは変更しない。成功時のみ本人の終了済み結果を返す。空・複数ページ・本人変更・ログアウト・遅延・不正応答・後続ページ失敗で部分結果や他人の履歴を返さない。呼出側の中止後は次ページ取得を止める。原本不変。既存のAPI照合試験を維持し、実API経由と遅延を合成データで検証。UIは後続。</p><h3>範囲・検証</h3><p>本人分離・同意撤回・7日削除を維持。既存カーソルと欠損行はPCIEL-140・144で別管理。固定IDの非公開プレビュー限定。実データ・公開・集計利用前に両件を解消。AGENTS.md、DB、公開API、認証方式変更は対象外。ローカルmake check必須。サンドボックスで待受不能な場合のみ既存CI checkのChromium・D1に委託可。理由・試験・未確認点を記録し実装完了可。実失敗は免除せずCI合格必須。</p><p>実装55、試験78、仕様・生成物36、計169行。単独検証できる一つの動作と回帰試験を同一PRに含める。追加＋削除の目標100行、上限300行。超過見込みは検証を削らず再分割。</p><h3>Automation</h3><p>Repository: https://github.com/t-syunya/poke-ciel</p></div>

<!-- loop-work-item:fd2cc435-4cc4-4aa0-a6b2-0cb97a2f15a9 -->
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
