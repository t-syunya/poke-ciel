# 初期管理者の作成

これは管理者承認済みの新規製品環境だけに適用する運用手順。
今回の実装作業では実行しない。既存環境の復旧や管理者追加には使用しない。
API、Worker起動処理、migrationから自動実行しない。

1. 対象環境、DB識別子、運用担当者、招待先、期限の承認を記録する。
   `0000_auth.sql`、`0001_resources.sql` が対象の新規DBに適用済みであることを確認する。
   DB操作にはその環境専用の認可済み管理接続を使い、共有Runnerは変更しない。
2. 管理接続のD1互換adapterを `db` として、
   `src/bootstrap.mjs` の `inviteInitialAdmin(db, email, expiresAt)` を呼ぶ。
   `expiresAt` は未来のUTC epoch ms。招待先は承認された安全な入力から渡し、
   メール、接続情報、cookie、SQL bind値をログへ出さない。
   管理者が既にいる場合、重複招待の場合、期限丁度の場合は失敗する。
3. 招待された本人が製品OAuthからDiscordまたはGoogleでログインする。
   検証済みemailと有効な招待を要求する既存hookにより、pending/memberが作成される。
   OAuthが失敗した場合はここで停止する。DBへのuser/session直接挿入で代替しない。
4. 運用担当者が対象ユーザーのIDと本人確認結果を照合し、
   `approveInitialAdmin(db, userId)` を呼ぶ。
   検証済みemailのpending/memberのみをapproved/adminに変更する。
   単一条件付きUPDATEで、並行呼出しも管理者1名だけが成功する。
   停止中の管理者も再初期化を阻止する。エラー後に条件を外して再実行しない。
5. 本人の既存DBセッションで `/api/me` と管理操作の認可を確認する。
   追加の招待・承認は通常の管理APIを利用する。
   承認記録には環境・時刻・成功/失敗だけを残し、認証情報は残さない。

外部DB接続を行うCLIは提供しない。この手順の実接続・OAuth確認は、
別途承認された環境で運用担当者が実施する必要がある。
ローカルの正常/異常/境界/並行初期化は
`node --run check:storage` のSQLite試験で再現できる。
