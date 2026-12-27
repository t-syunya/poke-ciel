---
id: TASK-38
title: 履歴から当時版と最新版を比較する
status: To Do
assignee: []
created_date: '2026-12-24T13:10:47Z'
labels: []
dependencies: []
ordinal: 38000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
<div><p>100行は目標、300行は分割を検討する目安。同一責務の実装・レビュー修正・回帰試験は300行を超えても同じPRで継続可。行数だけで停止・再分割・承認要求をせず、検証を省かない。</p><div><p>検証方針（従来の実行場所指定に優先）　make checkはローカルで実施。サンドボックスでTCP待受け等が制限される場合、既存CIのcheckで実行されるChromium（make check-browser）・D1（node --run test:d1）はPRのCIに委ねる。該当試験を整備し、委託対象・理由・未確認点を記録すれば実装報告は完了可。実行制限だけで停止せず、未実行を成功扱いしない。実際の失敗やCI対象外の必須検証は免除しない。マージには対象HEADのcheck成功が必須。</p><div><p>PCIEL-10 の分割 3/20。先行 PCIEL-77 完了後。</p><h3>目的と受入条件</h3><p>履歴から当時版と最新版を比較する。版欠損時の代用を防ぎ仮想編集は独立コピー。期限切れ推定は再現しない。</p><p>対象 HistoryCalculation・FreeCalculation と対応する試験・仕様。docs/REQUIREMENTS.md、docs/DECISIONS.mdに従う。ほかの分割項目、公開・課金・依存追加は対象外。</p>FR-21/22/24/25。Run 164の未公開差分は任意の参考資料。参照できない場合は探し回らず、現在のmain・既存実装と本件の受入条件に基づいて実装・検証する。参照不可だけを理由に停止しない。元の作業場所を変更せず、一括再実行禁止。本人分離・同意撤回・7日削除を維持。DB・公開APIの変更は承認範囲を確認し、不明時は保留。<h3>検証と差分見積もり</h3><p>上記の正常・境界・失敗条件を関連試験または照合記録で確認。make check と該当するChromium・D1試験の結果、未確認点を残す。失敗時は元データを保持。</p><p>実装 112、検証 62、仕様・証跡 8、計 182 行。PR全体の追加＋削除で目標100行、分割検討の目安300行。</p><h3>Automation</h3><p>Repository: https://github.com/t-syunya/poke-ciel</p></div></div></div>

<!-- loop-work-item:fee192c6-6f26-4076-8123-89db5afc3e36 -->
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
