# TASK-50 履歴JSONを保存前に検査する

`packages/history/src/import-json.ts` の `parseHistoryJson` は、
`export-json.ts` が書き出す `schemaVersion: 1`, `kind: "history-export"` の
版付き履歴JSONを、保存・取込前に検査する。書込処理、DB、公開API、画面は変更しない。
終了済み対戦だけを `battleSchema` で検証し、開始日時降順・同日時はID昇順へ
正規化して新しい値を返す。入力を変更せず、既存の書き出し結果との往復を保つ。

| 検査 | 受理する境界 | 拒否する入力 |
|---|---|---|
| JSON形式と上限 | UTF-8で1,048,576 bytesまで、空の履歴 | 構文破損、+1 byte、非文字列 |
| 版 | ルート・対戦・構築・判明情報が現行版 | 未知版、欠落 |
| 一意性 | 異なる対戦ID | JSONオブジェクトキー重複、同一対戦ID（大小文字差を含む） |
| 長期保存契約 | 終了済み対戦と既知の全項目 | 非終了対戦、未知キー、ネストした推定混入 |

JSONオブジェクトの重複キーは、エスケープ後に同じ名前になる代表例も含めて拒否する。
推定・観測・所有者・仮想計算の情報は、ルートと対戦内の未知キーとして拒否し、
入力を書き換えて除去しない。失敗時は入力を保持する。

## 検証

`tests/history-import.test.ts` が上表の正常・境界・失敗条件と、入力および既存値が
変化しないことを確認する。Vitestで同ファイルの50件が成功した。
`TMPDIR="$PWD/.cache/tmp" make check` は終了コード0で、lint、型検査、
Vitest 57ファイル658件、各Node単体検証、buildが成功した。
書込処理、DB、公開API、画面は変更しないため、対応するChromium・D1試験は追加していない。
`make check-browser` と `test:d1` は未実行であり、PRのCIで確認する。
