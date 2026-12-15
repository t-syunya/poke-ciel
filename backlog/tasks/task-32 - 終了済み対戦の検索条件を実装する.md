---
id: TASK-32
title: 終了済み対戦の検索条件を実装する
status: To Do
assignee: []
created_date: '2026-12-15T12:19:08Z'
labels: []
dependencies: []
ordinal: 32000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
<div><p>PCIEL-10 の分割 1/20。先行 PCIEL-4、PCIEL-6、PCIEL-8 完了後。</p><h3>目的と受入条件</h3><p>終了済み対戦の検索条件を実装する。日時両端・勝敗・構築・相手・ルール・タグで抽出。逆転期間と未終了を除き原本不変。</p><p>対象 packages/history と対応する試験・仕様。docs/REQUIREMENTS.md、docs/DECISIONS.mdに従う。ほかの分割項目、公開・課金・依存追加は対象外。</p>FR-21/22/24/25。Run 164の未公開差分を参照し該当部分のみ移植。元の作業場所を変更せず、一括再実行禁止。本人分離・同意撤回・7日削除を維持。DB・公開APIの変更は承認範囲を確認し、不明時は保留。<h3>検証と差分見積もり</h3><p>上記の正常・境界・失敗条件を関連試験または照合記録で確認。make check と該当するChromium・D1試験の結果、未確認点を残す。失敗時は元データを保持。</p><p>実装 74、検証 60、仕様・証跡 8、計 142 行。PR全体の追加＋削除で目標100行・上限300行。生成物も含め、超過見込みなら検証を削らず再分割。</p><h3>Automation</h3><p>Repository: https://github.com/t-syunya/poke-ciel</p></div>

<!-- loop-work-item:0dc4efec-e1e6-4f29-872c-bfcc83b5eaa8 -->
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
