---
id: TASK-34
title: 対戦一覧の各リクエストで期待する本人と認証主体を照合する
status: To Do
assignee: []
created_date: '2026-12-15T14:30:32Z'
labels: []
dependencies: []
ordinal: 34000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
PCIEL-140の独立判定により、既存カーソルの変更は別タスク。今回の本人情報追加禁止は新規にIDをURL・ログに載せないこと。 分岐元からのカーソルは固定IDの非公開プレビューに限り継続可。preview/worker.mjsの固定本人とアクセス制限を維持する。実IDはログから回収できないため、実データ利用・公開範囲の変更前にはPCIEL-140の解消確認が必須。
<div><h3>目的と承認範囲</h3><p>PCIEL-77の先行修正。Run 188の重複指摘PCIEL-136〜139を統合。ユーザー承認済みの公開API変更はGET /api/resourcesで期待する本人を任意のリクエストヘッダーで受け取り、同じ要求の認証主体と照合する範囲。認証方式・DB・本番依存変更、履歴UI実装は対象外。</p><h3>受入条件</h3><p>既存のSyncSession.listCollectionでbattle取得時は最初のページから全ページで画面の本人を送る。サーバーは認証済み本人のみを取得主体とし、期待値が不一致・不正なら一覧を返さず拒否。未指定の既存クライアントと他種別の互換性を維持。本人情報をURLやログに追加しない。拒否時は結果を表示せず、既存のセッション保護を維持。前後の/api/meのみで判定しない。</p><p>本人一致・不一致、未指定、1ページ・次ページ、別タブでA→B→Aと切り替わり遅延応答が返る場合もBの履歴が渡らないことを合成データで検証。未マージのPCIEL-77のlistHistoryには依存せず、既存一覧APIと同期層で検証する。</p><h3>検証と見積もり</h3><p>apps/api/src/app.mjs、packages/sync/src/session.mjs、API・同期試験と関連仕様。実装25、試験55、仕様・生成物40、計120行。双方で一つの契約を検証。PR全体の追加＋削除で目標100行、上限300行。検証方針（従来の実行場所指定に優先）　make checkはローカルで実施。サンドボックスでTCP待受け等が制限される場合、既存CIのcheckで実行されるChromium（make check-browser）・D1（node --run test:d1）はPRのCIに委ねる。該当試験を整備し、委託対象・理由・未確認点を記録すれば実装報告は完了可。実行制限だけで停止せず、未実行を成功扱いしない。実際の失敗やCI対象外の必須検証は免除しない。マージには対象HEADのcheck成功が必須。</p><h3>Automation</h3><p>Repository: https://github.com/t-syunya/poke-ciel</p></div>

<!-- loop-work-item:bcfacf3a-22c3-438d-b1e4-e4cdfc227e77 -->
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
