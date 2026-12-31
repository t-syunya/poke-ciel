# TASK-141 開発デモ｜選出を引き継いで対戦を開始する

## 目的と範囲

開発用デモの選出画面から、明示した1回の開始操作で対戦へ移り、自分の選出順・相手枠・先発を引き継ぐ。開始の連打と保存失敗を画面側で扱い、開始確認を含むデモの保存はメモリ内に限定する。対象は `BattleWorkspace`、`battlePreparation`、関連する単体・画面・E2E試験、README、本記録とする。

通常版の認証・同期・端末保存・開始復旧は変更しない。デモは合成データとメモリ内の記録だけを使い、実API、IndexedDB、localStorageへ切り替えない。公開API、DB、依存関係は変更しない。

## 設計

- `battlePreparation` の `activateSelectedBattle` は preparing 状態だけを受け付け、選出順1の自軍を `latest.activeSlots.own`、相手は既存の場を優先し、なければ選出順1または最初の相手枠を `latest.activeSlots.opponent` へ設定する。自軍の選出順と相手枠は変更しない。
- `BattleWorkspace` は選択ポリシー付きの開始で上記の遷移を使い、通常版は従来どおり `activateBattle` の結果と保存失敗後の再試行を維持する。`BattleEditorView` は開始処理中フラグで連打を拒否し、デモの開始保存が失敗した場合は保存済みの preparing 対戦へ表示を戻す。競合時は未保存入力を保持して既存の競合解消へ進む。
- デモの開始はメモリ内の `DemoBattleStore` だけへ保存する。開始確認用の端末キャッシュは追加せず、開始後も localStorage と IndexedDB は空のままとする。

## 受入条件との対応

|受入条件|対応と検証|
|---|---|
|明示した開始操作で自分の順序・相手枠・先発が一致する|`activateSelectedBattle` と開始後も残る選出順・相手枠を、単体・画面・E2E試験で確認する。|
|連打で二重開始せず、失敗時は選出を保持する|画面試験で開始中フラグと保存失敗時の preparing 復帰を確認し、画面回帰試験で通常版の開始済み入力と再試行の維持を確認する。開始保存の連打と復旧はE2E試験で確認する。|
|開始確認の端末保存もメモリ限定|開始処理は `DemoBattleStore` のみを使う。単体試験で localStorage 操作がないこと、E2E試験で localStorage と IndexedDB が空であることを確認する。|

## 検証結果

2027年1月1日に現在の作業ツリーで次を確認した。

- 関連単体・画面: `TMPDIR=/private/tmp/loop-ai-yNRVpe/writing ./node_modules/.bin/vitest run apps/web/src/demo/data.test.ts apps/web/src/demo/battles.test.ts apps/web/src/demo/catalog.test.ts apps/web/src/battlePreparation.test.ts apps/web/src/BattleWorkspace.test.tsx --coverage.enabled=false` は5ファイル156件が成功した。
- 静的・ビルド: `node --run typecheck`、`./node_modules/.bin/biome check`（変更した6ファイル）、`node --run build` は成功した。
- Chromium: `playwright test tests/e2e/demo-entry.spec.ts --list` は13件、`playwright test tests/e2e/battle-workspace.spec.ts --list` は16件を認識した。開始保存の失敗・再試行・復元を含む対象E2Eの実行はサンドボックスのTCP待受け制限（`listen EPERM`）で中止したため、CIの `make check-browser` に委ねる。実ブラウザでの開始操作と保存失敗からの復旧は未確認である。
- `make check` は親Runnerの標準検証に委ねる。

## 差分

比較元は `7cab726`（PCIEL-116のmain反映後）。追加と削除の合算は、実装81行（`BattleWorkspace.tsx` 48行、`battlePreparation.ts` 33行）、試験542行（`BattleWorkspace.test.tsx` 240行、`battlePreparation.test.ts` 134行、`battle-workspace.spec.ts` 54行、`demo-entry.spec.ts` 114行）、文書65行（README 2行、本記録34行、Backlog 29行）で、合計688行である。見積もり270行を418行上回る。主因は、開始の状態遷移を単体、保存失敗と連打および通常版の再試行維持を画面、操作・保存制限・通常版の開始保存失敗からの復旧をE2Eで回帰確認する試験追加である。さらに、開始保存の失敗前に追加したUndoで選出を変更せず、保存失敗時に候補を保持して再試行前の操作を抑止する回帰試験を含む。別責務の実装や既存テストの置換は含まない。
