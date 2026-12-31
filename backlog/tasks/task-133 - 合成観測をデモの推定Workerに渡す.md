---
id: TASK-133
title: 合成観測をデモの推定Workerに渡す
status: To Do
assignee: []
created_date: '2026-12-31T09:18:30Z'
labels: []
dependencies: []
ordinal: 133000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
<div><p>着手条件　PCIEL-120 の完了とmain反映を確認する。</p><h3>PCIEL-121 の先行作業</h3><p>本体推定処理に合成入力を渡し、未対応時の候補保持と実API・統計fetchゼロを検証。画面表示は後続へ残す。</p><p>先行PRの反映後に着手。後続の「デモで推定根拠を表示し切り替え後の古い結果を捨てる」は含めない。</p><h3>検証と制約</h3><p>開発用の合成データのみ。本体部品・処理を共用。実API・認証・同期・永続保存・本番配信・実データへの切替は禁止。画像は本体台帳の固定URLに限定。画面はChromium、入口はbuild・PWAの混入も検証。 正常例と境界・失敗例を確認。docs/REQUIREMENTS.md と docs/DECISIONS.md に従う。公開API・DBスキーマ・認証方式の変更、本番依存追加、外部公開・課金は承認範囲に含めない。</p><p>検証方針（従来の実行場所指定に優先）　make checkはローカルで実施。サンドボックスでTCP待受け等が制限される場合、既存CIのcheckで実行されるChromium（make check-browser）・D1（node --run test:d1）はPRのCIに委ねる。該当試験を整備し、委託対象・理由・未確認点を記録すれば実装報告は完了可。実行制限だけで停止せず、未実行を成功扱いしない。実際の失敗やCI対象外の必須検証は免除しない。マージには対象HEADのcheck成功が必須。</p><p>1件1PR。小さく完結できる場合は100行を目標に、試験込みで300行前後を分割検討の目安にする。実装前と修正前に総量を確認し、別責務は先取りしない。既存の合成データと操作手順を再利用し、判定表は単体、状態遷移は画面、接続はE2Eに分担する。必要な回帰試験は残し、超過時は内訳と理由を報告する。</p><h3>PR全体の見積もり</h3><p>実装・設定・データ 90行、テスト 113行、文書・証跡 14行、レビュー修正の余裕 35行。合計 252行。mainとの差分で追加と削除を合算し、生成物も含める。</p><h3>Automation</h3><p>Repository: https://github.com/t-syunya/poke-ciel</p></div>

<!-- loop-work-item:ff36930f-3bb3-43de-ac99-61aac72d8cce -->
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
