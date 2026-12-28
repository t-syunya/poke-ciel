# TASK-78 `restoreSnapshot` の保持・除外契約

## 目的と範囲

`scripts/capacity/model.mjs` の `restoreSnapshot` が、合成 backup の snapshot から復元結果を作るときに、何を保持し、何を除外するかを定める。対象は合成 backup に対する `restoreSnapshot` の候補除外だけであり、復元先 DB や R2 への書き込み、製品 API や DB の変更を含まない。

## 契約

`now < expiresAt` の一時レコードと、そこから参照される R2 オブジェクトを保持する。`now >= expiresAt` の一時レコードを除外し、復元後に生存する一時レコードから参照されない R2 オブジェクトも除外する。共有参照は、生存する参照が残る限り保持する。battle 履歴は保持する。期限が正しく一致する失効済み一時レコードは、参照先の R2 オブジェクトが欠損していても失敗させず除外する。生存する一時レコードが参照する R2 オブジェクトが欠損している場合、孤児の一時レコードがある場合、期限不一致がある場合、`snapshot.version` が `1` でない場合、`now` または `finishedAt` が0以上の安全な整数でない場合、期限計算が安全整数の範囲を超える場合は失敗させる。元の snapshot は変更しない。

## 実装とテスト

| 条件 | 実装 | テスト |
|---|---|---|
| `now < expiresAt` を保持する | `restoreSnapshot` は `expiry <= now` のときだけ一時レコードを除外するため満たす。 | `restore preserves live references and does not mutate the backup` が期限の1ミリ秒前を確認する。 |
| 失効した一時レコードを除外し、共有参照を保持する | 生存する一時レコードで `temporary` を絞り、その結果から `objects` を作るため満たす。 | `exact expiry and late restore purge temporary data but retain revealed facts` が期限ちょうどと30日後に `temporary` と `objects` が空になることを確認する。`同じスナップショットで期限到達した一時情報だけを除外し、共有参照と長期データを保持する` が、失効側だけを除外し、生存側と共有参照を保持することを確認する。 |
| battle 履歴を保持する | `battles` をそのまま保持するため満たす。 | 同じ試験が `revealed` の保持を確認する。 |
| 失効済み参照の欠損を許容する | 期限切れ判定を R2 オブジェクトの存在確認より先に行うため満たす。 | `期限切れの参照欠損は無視し、生存参照の欠損は失敗する` が、失効参照の参照先欠損は除外し、生存参照の欠損は失敗させることを確認する。 |
| 不整合な入力を失敗させる | 生存参照の欠損、孤児、期限不一致、`version` が `1` でない場合、不正な `now` と `finishedAt`、期限計算のオーバーフローを検証するため満たす。`battle` の `id` 重複も失敗させる。 | `restore fails closed on corrupt version, expiry, orphan and missing object` が `version`、期限不一致、孤児、生存参照の欠損、`battle` の `id` 重複を確認する。`restoreSnapshot` の不正な `now` や `finishedAt` は直接確認せず、`expiresAt` の不正値を確認する。 |
| 元の snapshot を変更しない | `structuredClone` で戻り値全体を作り、入力を変更しないため満たす。 | `restore preserves live references and does not mutate the backup` が、生存参照の戻り値を変更しても入力が変わらないことを確認する。`期限切れの参照欠損は無視し、生存参照の欠損は失敗する` が、失効時に元の snapshot が変わらないことを確認する。 |
