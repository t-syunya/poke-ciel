# TASK-145 開発デモ｜対戦終了と次の対戦をデモ内で完結させる

## 目的と範囲

開発用デモで、本体の終了確認から対戦を終了し、選出前の状態から次の固定対戦を開始できるようにする。対象は `BattleWorkspace`、`DemoEntry`、関連する単体・画面・E2E試験、README、本記録とする。

通常版の認証・同期・端末保存・実履歴は変更しない。デモは合成データとメモリ内の記録だけを使い、実API、IndexedDB、localStorageへ切り替えず、失敗時も実データへフォールバックしない。

## 設計

- `BattleWorkspace` と `BattleEditorView` に任意の `onNextBattle` を追加する。終了済みの対戦サマリー下に「選出から次の対戦を始める」を表示するが、保存中・未保存候補あり・処理中は表示しない。終了保存の完了後だけ次の対戦へ進める。
- `DemoEntry` は `onNextBattle` で「選出前」の固定シナリオIDを `store.reset` へ渡し、`loadScene` で別keyのワークスペースとして再読み込みする。連続操作は既存の要求番号で古い結果を破棄する。
- 終了確認には既存の `window.confirm` と `finishBattle` を使う。取消時は `apply` を呼ばず、終了理由・タグ・メモと Undo/Redo・仮想条件を保持する。確定時は `dispatchEdit` の楽観表示と直列保存を使い、同じ終了済み状態への二重の確定操作を保存しない。
- 次戦の再読み込みでは旧ワークスペースを破棄し、推定Workerを停止して再開始する。計算結果・合成観測・仮想条件と遅延中のWorker応答を引き継がず、更新先はメモリ内のデモ記録だけとする。
- 新規battle IDは発行せず、既存の固定3対戦IDを使う。初期表示は従来どおり対戦中で、再読込時にストアを再作成する。

## 受入条件との対応

|受入条件|対応|確認根拠|
|---|---|---|
|本体の終了確認で取消なら入力を保持する|既存の確認取消で `apply` を呼ばず、フォーム値・Undo/Redo・仮想条件を維持する。|`BattleWorkspace.test.tsx` の終了取消試験。追加E2EはCI委託。|
|確定後は終了状態を表示する|終了確定で終了済みサマリーへ切り替え、保存完了後に次戦ボタンを表示する。|`BattleWorkspace.test.tsx` の確定・連打試験と終了サマリー既存試験。追加E2EはCI委託。|
|選出から次の対戦を始められる|次戦ボタンで選出前シナリオを `reset` して再読み込みし、3体選出と対戦開始まで進む。|`DemoEntry.test.tsx` の次戦読込試験、`BattleWorkspace.test.tsx` の選出開始試験。追加E2EはCI委託。|
|前の結果・観測を引き継がず実履歴も更新しない|別key再マウントと推定Workerの停止・再開始、デモストアだけへの保存、固定IDの再利用を確認する。|`DemoEntry.test.tsx`、`BattleWorkspace.test.tsx`。追加E2EはCI委託。|
|終了取消、確定の二重操作、再開時の初期状態を検証する|取消時の入力保持、確定連打で終了保存が1回であること、次戦が選出中・仮想なし・結果なしで開始することを確認する。|単体・画面試験101件。追加E2EはCI委託。|
|通常版の認証・同期・保存を維持し、失敗時も実データへ切り替えない|既存のデモ用 `localBattle` 経路だけを変更し、通常版の終了・履歴処理は変更しない。|既存 `BattleWorkspace.test.tsx` 92件と `apps/web/src/demo` 48件が成功。|

## 検証結果

2027年1月1日に現在の作業ツリーで次を確認した。

- 単体・画面: `apps/web/src/demo/DemoEntry.test.tsx` 9件と `apps/web/src/BattleWorkspace.test.tsx` 92件、合計101件が成功した。`apps/web/src/demo` 全体は5ファイル48件が成功した。
- 静的: 変更した実装・試験5ファイルの `biome check` が成功した。
- 型・ビルド: `node --run typecheck` と `node --run build` が成功した。検証生成物は作業ツリーから削除した。
- Playwright: `demo-entry.spec.ts` は19件を認識し、追加した終了・次戦試験も一覧に含まれた。親RunnerのChromium実行では、`勝敗` の `<select>` と入力後の `メモ` の `<textarea>` を内包する `<label>` に `getByLabel` を当てたため要素を取得できず、追加E2Eがタイムアウトした。`勝敗` は `getByRole("combobox", { name: "勝敗" })`、`メモ` は `getByRole("textbox", { name: "メモ" })` に修正した。修正後の実ブラウザ再実行は親Runner/CIに委ね、成功扱いしない。
- `make check`: 親Runnerの標準検証に委ねる。D1は実API・DBを変更していないため対象外である。

## 未確認事項

- Chromium上での終了取消、確定、連打、次戦開始、旧結果・旧計算条件の非引継ぎの実ブラウザ結果。
- 実ブラウザで次戦開始後に遅延した旧Worker応答が画面へ反映されないこと。画面状態とWorker停止・再開始は単体・画面試験で確認している。

## 差分

比較元は作業開始時の `bc84fc1`（PCIEL-119のmain反映後）。追加と削除の合算は、実装32行（`BattleWorkspace.tsx` 24行、`DemoEntry.tsx` 8行）、試験509行（`BattleWorkspace.test.tsx` 238行、`DemoEntry.test.tsx` 25行、`demo-entry.spec.ts` 246行）、文書1行（README）と本記録の合計で、見積もり257行を上回る。主因は、確定の二重操作をフックモックの画面試験と実ブラウザ向けE2Eの両方で確認し、終了取消時の入力・仮想保持、次戦への別key再読込、旧計算結果とWorker条件の非引継ぎを既存の制御基盤で検証したことである。対象は同一の終了・次戦責務に限定し、新規battle IDや通常版の履歴・保存処理は変更していない。
