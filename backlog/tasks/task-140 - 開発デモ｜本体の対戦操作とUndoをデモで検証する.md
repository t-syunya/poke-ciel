---
id: TASK-140
title: 開発デモ｜本体の対戦操作とUndoをデモで検証する
status: To Do
assignee: []
created_date: '2026-12-31T15:34:53Z'
labels: []
dependencies: []
ordinal: 140000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
<div><p>着手条件　PCIEL-114 の完了とmain反映を確認する。</p><div><div><p>検証方針（従来の実行場所指定に優先）　make checkはローカルで実施。サンドボックスでTCP待受け等が制限される場合、既存CIのcheckで実行されるChromium（make check-browser）・D1（node --run test:d1）はPRのCIに委ねる。該当試験を整備し、委託対象・理由・未確認点を記録すれば実装報告は完了可。実行制限だけで停止せず、未実行を成功扱いしない。実際の失敗やCI対象外の必須検証は免除しない。マージには対象HEADのcheck成功が必須。</p><div><p>開発用デモ v1。PCIEL-114 のmain反映後。UI刷新完了（PCIEL-42）が前提。</p><h3>目的・対象</h3><p>本体の対戦操作とUndoをデモで検証する。対象は BattleWorkspace・BattlePresentation、tests/e2e/battle-workspace.spec.ts 相当 と対応する試験・仕様。</p><h3>受入条件</h3><p>HP・場・判明情報を手動で変更し訂正とUndoができる。仮想変更を判明情報に混ぜない。画面の操作と保存エラー表示は本体を共用し、失敗時の入力を維持する。</p><h3>検証</h3><p>ChromiumでHPの0・満タン、天候変更、訂正とUndo、仮想比較前後の判明情報、メモリ保存失敗時の入力保持を照合。make check と関連試験の結果・差分実績をPRに記録。</p><h3>制約</h3><p>本体のUI・ドメインを再利用。合成データ限定。通常の認証・保存・同期は維持し、失敗時にも実API・実データへ切り替えない。モック専用UIの移植、公開API・DB変更、依存追加、デプロイは対象外。</p><p>1件1PR。小さく完結できる場合は100行を目標に、試験込みで300行前後を分割検討の目安にする。実装前と修正前に総量を確認し、別責務は先取りしない。既存の合成データと操作手順を再利用し、判定表は単体、状態遷移は画面、接続はE2Eに分担する。必要な回帰試験は残し、超過時は内訳と理由を報告する。</p><h3>PR全体の見積もり</h3><p>実装・設定・データ 65行、テスト 150行、文書・証跡 14行、レビュー修正の余裕 35行。合計 264行。mainとの差分で追加と削除を合算し、生成物も含める。</p><h3>Automation</h3><p>Repository: https://github.com/t-syunya/poke-ciel</p></div></div></div></div>

<!-- loop-work-item:34b9e39e-5465-4e49-ba65-3935e1fced9b -->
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
