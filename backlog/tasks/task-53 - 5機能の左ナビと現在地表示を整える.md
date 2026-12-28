---
id: TASK-53
title: 5機能の左ナビと現在地表示を整える
status: To Do
assignee: []
created_date: '2026-12-27T14:49:58Z'
labels: []
dependencies: []
ordinal: 53000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
<div><p>着手条件　PCIEL-43 の完了とmain反映を確認する。</p><div><div><p>検証方針（従来の実行場所指定に優先）　make checkはローカルで実施。サンドボックスでTCP待受け等が制限される場合、既存CIのcheckで実行されるChromium（make check-browser）・D1（node --run test:d1）はPRのCIに委ねる。該当試験を整備し、委託対象・理由・未確認点を記録すれば実装報告は完了可。実行制限だけで停止せず、未実行を成功扱いしない。実際の失敗やCI対象外の必須検証は免除しない。マージには対象HEADのcheck成功が必須。</p><div><p>PCIEL-38 の分割 2/2。先行 PCIEL-43 完了後。</p><h3>目的と受入条件</h3><p>5機能の左ナビと現在地表示を整える。TabとEnter/Spaceで往復。現在地とフォーカスが見え、未保存入力を保持。狭幅も操作可能。</p><p>対象 WorkspaceNavigation・App と対応する試験・仕様。docs/REQUIREMENTS.md、docs/DECISIONS.mdに従う。ほかの分割項目、公開・課金・依存追加は対象外。</p><h3>範囲と制約</h3><p>デザイン基準は https://github.com/t-syunya/poke-ciel/tree/3befe9541212c3d0af871fb9193dee600966a4a4/apps/web/src/mock の MockWorkspace.tsx と mock.css。配置・配色を優先し、狭幅や長い日本語は折り返す。</p><p>本体の認証、同期、保存、計算、推定、画像台帳を使用。mockの合成データ、固定数値、独自の終了・リセット処理は移植しない。API・DB・依存追加・計算式変更・公開は対象外。</p><p>行動候補は対象外。既存の手動更新、仮想比較と判明情報の分離、未検証警告を維持する。PR #30 のmain反映後に着手。PR #31 のマージは不要。</p><p>make check と関連するChromium試験を実施し、各条件の根拠、画面差分、未確認事項を記録する。</p><h3>検証と差分見積もり</h3><p>上記の正常・境界・失敗条件を関連試験または照合記録で確認。make check と該当するChromium・D1試験の結果、未確認点を残す。失敗時は元データを保持。</p><h3>共通UIの受入条件</h3><p>WorkspaceNavigationに現在地と切替操作を渡し、認証なしの単体試験でキーボード切替と選択表示を確認。</p><p>既存部品を優先し、必要な表示のみ値と操作を渡して再利用可能にする。認証・通信・保存の追加やデモ専用分岐は対象外。既存の試験・見積もり内で照合し、追加の独立変更は再分割。カタログ実装は後続。</p><p>1件1PR。小さく完結できる場合は100行を目標に、試験込みで300行前後を分割検討の目安にする。実装前と修正前に総量を確認し、別責務は先取りしない。既存の合成データと操作手順を再利用し、判定表は単体、状態遷移は画面、接続はE2Eに分担する。必要な回帰試験は残し、超過時は内訳と理由を報告する。</p><h3>PR全体の見積もり</h3><p>実装・設定・データ 94行、テスト 93行、文書・証跡 14行、レビュー修正の余裕 35行。合計 236行。mainとの差分で追加と削除を合算し、生成物も含める。</p><h3>Automation</h3><p>Repository: https://github.com/t-syunya/poke-ciel</p></div></div></div></div>

<!-- loop-work-item:ecdf08b6-0168-464b-8c0e-f8b5cc249659 -->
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
