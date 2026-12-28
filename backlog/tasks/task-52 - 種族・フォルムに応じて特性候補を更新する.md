---
id: TASK-52
title: 種族・フォルムに応じて特性候補を更新する
status: To Do
assignee: []
created_date: '2026-12-27T14:25:59Z'
labels: []
dependencies: []
ordinal: 52000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
<div><p>着手条件　PCIEL-58 の完了とmain反映を確認する。</p><div><div><p>検証方針（従来の実行場所指定に優先）　make checkはローカルで実施。サンドボックスでTCP待受け等が制限される場合、既存CIのcheckで実行されるChromium（make check-browser）・D1（node --run test:d1）はPRのCIに委ねる。該当試験を整備し、委託対象・理由・未確認点を記録すれば実装報告は完了可。実行制限だけで停止せず、未実行を成功扱いしない。実際の失敗やCI対象外の必須検証は免除しない。マージには対象HEADのcheck成功が必須。</p><div><p>PCIEL-35 の分割 2/3。先行 PCIEL-58 完了後。</p><h3>目的と受入条件</h3><p>種族・フォルムに応じて特性候補を更新する。候補限定、変更時に有効な選択を保持し無効な選択だけ解除。候補ゼロを表示。36の未指定緩和は後続。</p><p>対象 CollectionManager と対応する試験・仕様。docs/REQUIREMENTS.md、docs/DECISIONS.mdに従う。ほかの分割項目、公開・課金・依存追加は対象外。</p>PCIEL-34のmain反映後。既存の保存形式・未保存入力を維持。対象外の画面とDBは変更しない。<h3>検証と差分見積もり</h3><p>上記の正常・境界・失敗条件を関連試験または照合記録で確認。make check と該当するChromium・D1試験の結果、未確認点を残す。失敗時は元データを保持。</p><p>1件1PR。小さく完結できる場合は100行を目標に、試験込みで300行前後を分割検討の目安にする。実装前と修正前に総量を確認し、別責務は先取りしない。既存の合成データと操作手順を再利用し、判定表は単体、状態遷移は画面、接続はE2Eに分担する。必要な回帰試験は残し、超過時は内訳と理由を報告する。</p><h3>PR全体の見積もり</h3><p>実装・設定・データ 75行、テスト 96行、文書・証跡 14行、レビュー修正の余裕 35行。合計 220行。mainとの差分で追加と削除を合算し、生成物も含める。</p><h3>Automation</h3><p>Repository: https://github.com/t-syunya/poke-ciel</p></div></div></div></div>

<!-- loop-work-item:9ee0b15f-f6be-4027-b87f-d5890388d6b3 -->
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
