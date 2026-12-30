# 長期D1の隔離バックアップ関数

`src/backup.mjs` は管理用実行関数。HTTPには公開しない。
依存追加、DDL変更、既存データへの適用は不要。

`src/backup-job.mjs` の `runDatabaseBackup(env, event, now)` をWorkerのscheduled入口に
接続した。管理者が `DATABASE_BACKUP_CRON` を明示し、イベントのcronと一致した場合だけ
長期DBを保存する。`DB` / `BACKUP` と正整数文字列の `BACKUP_RETENTION_MS` が必要。
`runDatabaseBackup` は設定とbindingを検査した後、`backupDatabase` を呼ぶ。
一時DBとの同一binding、通常data bucketとの同一bindingは拒否する。
物理リソースの別名参照まで検出するものではないため構築時の照合が必要。
設定生成へ `databaseBackup: { cron, retentionMs }` を明示するとBACKUP binding、
triggers.crons、DATABASE_BACKUP_CRON、BACKUP_RETENTION_MSを一緒に生成する。
cronはUTCの日次 `分 時 * * *`（0–59分、0–23時）、retentionMsは正の安全整数文字列。
未指定ならbinding・trigger・変数を生成しない。不完全な指定は拒否する。
保持期間の決定・実cron登録は構築前レビューが必要で、生成だけでは登録されない。
世代IDと期限はscheduledTimeに固定し、遅延再試行で期限を延長しない。
期限丁度、未来/不正イベント、保持期間の欠落・overflowを拒否する。
同内容の再試行は成功するが、DB更新後の再試行は世代上書きを拒否する。
その場合は運用側で失敗を確認し、新しい予定時刻のイベントで次世代を作る。

`backupDatabase(db, privateBackupBucket, generationId, now, expiresAt)` は
D1 batchの同一transactionでuser/resource_access/resources/resource_mutationsを
読み、版1・時刻・SHA-256付きの世代を条件付き新規書込みする。
同一内容の再試行は成功し、異なる内容で同じ世代を上書きしない。
新規保存・同内容再試行とも保存先を再読取りし、サイズと全バイトの一致を確認してから
成功を返す。消失・破損・読取り失敗では成功扱いしない。破損世代を自動上書き・削除せず、
管理者の調査対象として保持する。再読取り成功後の媒体耐久性は実サービス検証が必要。
全選択列で行を整列し、同じ所有者の冪等記録の挿入順にも依存しない。
D1 batchの失敗結果・結果欠落は保存/復元の成功として返さない。
session、OAuth account/token、verification、招待、リース、独立一時DBは含めない。
終了済み対戦の作成記録もサーバー受理時刻とともに保存する。
`0002_battle_retirement.sql` の反映済みフラグはアーカイブに含めず、復元先では
既定値の未反映として終了処理を再実行する。終了期限は保存された受理時刻から計算する。
構築と長期判明情報、所有者、revision、墓標、冪等記録を保持する。

`restoreDatabase(bucket, generationId, quarantineDb, now)` と
`restoreDatabaseAgainstAuthority(..., currentDb)` は共通の `readArchive` でhash、版、期限、
テーブル/列許可リスト、値型を確認し、検証済みsnapshotだけを復元する。
hash等が正しくても `now >= expiresAt` は、復元先への書込みや権威DBの照合より前に拒否する。
保存前とarchive読取り時には主キー型・重複・参照整合性も検査する。
冪等記録の所有者は参照先resourceの所有者と一致する必要がある。
別所有者の有効なID同士でも拒否し、保存先への書込み・復元先batch・世代削除へ進まない。
この検査はDB制約や復元時のtransaction検査を置き換えない。
テーブル間の参照と冪等記録の所有者に加え、payload内の個体 `boxId` とパーティ `slots` を、存在・所有者・kind・生存条件で検査する。削除済みresource自身の参照先には墓標も許す。`resources.last_mutation` の参照先は検査しない。
各resourceのpayload.idとrevisionは行のidとrevisionに一致する。通常更新では要求のresourceId・mutationIdが行のresource_id・mutation_idに一致し、要求payload.idが行のresource_idに一致する。ライフサイクル記録では要求のresourceId・mutationIdが行のresource_id・mutation_idに一致する。対戦のrequestHash形式とcreate形式はmutationIdを持たないため、行とのmutationId照合から除く。対戦形式の記録の参照先はbattleであり、終了状態を表す記録の参照先はfinishedである必要がある。過去のpreparing・active記録は、参照先が現在finishedでも許す。これらの不一致は `backup_reference_invalid` として保存・復元・清掃の前に拒否する。
さらに新規DDLのNOT NULL、emailの一意性、承認状態とrole、revisionの範囲、
payload/冪等応答のJSONを保存・読取・清掃前に共通検査する。
不正な復旧用世代を残して他世代を削除しない。nullable列と
revision 0と最大安全整数は有効で、SQLiteへの隔離復元も試験する。
resources.payloadはlongTermResourceSchema（build・個体・ボックス・パーティ・対戦）、
resource_mutations.requestは互換mutation契約の長期payload（旧buildは検証時に移行）と
trash/restoreの厳密な記録形式のみを許可する。応答もresourceIdとrevisionだけの成功応答に限定し、
要求との一致を検査する。未知版・未知属性・JSON scalar・旧revealedInfoは
`backup_long_term_payload_required`で世代全体を拒否する。墓標のpayloadも検査する。
テーブル分離だけでは旧データ内の一時情報を除外できないため、保存・隔離復元・
世代清掃の共通検査に適用する。hashが正しくても例外にしない。
旧世代の内容の補完・書換え・自動移行・削除はしない。旧データが存在するDBの
定期backupも停止するため、別途承認された移行方針が必要になる。
SQLiteの型変換を全て再現する検査ではなく、数値文字列のrevisionは拒否する。
実媒体での復元成功や将来のmigration互換性を証明するものではない。
レビュー済みmigrationとFK有効化済みの空の隔離先を管理者が渡す。
同一batch内の空DB検査とINSERTにより、非空DBやFK/unique/CHECK違反では
全体rollbackする。認証アカウントの再接続は別途レビューが必要で、
復元先を製品公開する機能ではない。hashは破損検出であり署名ではない。
復元対象はarchive全体で、本人IDを指定した抽出・選択復元は行わない。
`scripts/capacity/model.mjs` の `restoreSnapshot` は合成snapshot用の候補除外モデルであり、この復元経路へ接続しない。

`restoreDatabaseAgainstAuthority(bucket, generationId, quarantineDb, now, currentDb)`
は現行DBの墓標を読取り、同じIDの保存行について所有者・revision・削除時刻が
完全一致しなければ、隔離先への書込み前に `restore_tombstone_conflict` で拒否する。
保存時点後の削除、墓標の更新、所有者の不一致を古いarchiveで巻き戻さない。
現行DB省略・隔離先と同じbinding・読取り失敗・不完全/不正応答も拒否する。
archiveに存在しないIDの墓標は新規データを復元しないため拒否理由にしない。
既存 `restoreDatabase` はarchive自体の検査用の隔離復元に限定する。
両関数とも本番切替や認証アカウント再接続を行わない。

`verifyRestoredTombstones(quarantineDb, currentDb)` は隔離復元後の読取り専用の
再照合。復元先の実際の行と、呼出し時点の現行DBの墓標を比較する。
復元後に現行DBで削除されたIDが復元先に残っていれば拒否する。所有者・revision・
削除時刻は完全一致が必要。切替前照合では復元先に存在しないIDの墓標も
`restore_tombstone_missing` で拒否する。切替で墓標を失うと旧端末がそのIDを再作成
できるため、現行の全墓標を保持した新しい世代から隔離復元し直す。
archiveの隔離復元時点の検査とは区別する。
現行側の空ID・空所有者・重複ID・null行も不正応答として拒否する。
同一binding、失敗/不完全なbatch結果、不正な復元先metadataは拒否する。
payloadを返さず、どちらのDBも更新せず、公開許可tokenも発行しない。
管理者は両DBの書込みを停止してから呼び、実際の切替まで停止を維持する必要がある。
本関数自体は書込み停止・binding切替・分散排他を実行しない。

`src/cutover.mjs` の `cutoverRestoredDatabase({ environment, currentDb,
restoredDb, acquire })` は管理専用の実行順序を接続する。HTTPには公開しない。
保護ホストの `acquire` が操作承認と物理DBの独立性を確認し、分散fenceを取得する。
返すオブジェクトには次の非同期メソッドが必要で、全て厳密な `true` の応答が必要。

1. `stop()` は現行・復元先の全書込み元を停止する。
2. `drain()` は既に受付けた要求、旧Worker版、cron、管理接続の完了を確認する。
3. `assertStopped()` は両DBの停止とfenceの保持を確認する。
4. 関数が実際の両DBで `verifyRestoredTombstones` を実行し、resource_accessの全行一致と、復元ユーザー全員のGoogle/Discord連携が現行DBの同一ユーザー・provider・accountIdに一致することを確認する。不一致・読取り失敗では切替も再開もしない。
5. `assertStopped()` を再実行し、照合待機中のfence喪失を検査する。
6. `switch()` はfenceの有効性を原子的に確認して復元先へ切り替える。
7. `resume()` は切替先を確認してから書込みを再開する。
8. 成否にかかわらず `release()` は調停だけを解放し、停止設定は変更しない。

失敗後に自動再開や逆方向の切替は行わない。切替応答の消失時は切替済みか不明なため、
保護ホストが停止を維持して現状を確認する。解放失敗は成功にせず、先行失敗と重なれば
AggregateErrorの両エラーを保持する。同環境の並行実行は解放完了まで拒否するが、
このローカルlockだけでは他プロセスを制御しない。各メソッドの期限、writer一覧、
分散fenceと原子的切替、停止継続は信頼されたホストが実装する。
通常の復元直後はaccountが空なので切替を拒否する。認証再接続の運用は未実装であり、
この検査を満たすまで停止を維持する。
未確認のadapterやユーザー指定JSONを承認証跡として渡してはならない。
既定adapter・CLI・資格情報・外部実行は追加していない。保護ホスト接続は未完了。

単体再現: `node --test scripts/database/cutover.test.mjs`。
正常な3環境の順序、墓標欠落/更新、各phaseの不確かな応答・例外、照合中のfence喪失、
解放失敗、並行操作と明示再試行を確認する。`backup.test.mjs` では実SQLiteの隔離復元後、
排出中に現行DBで確定した削除を検出し、切替/再開せず両DBを保持することを確認する。
これらはローカル試験であり、実D1の排出・分散排他・実切替の検証ではない。

停止の製品側設定としてWorkerの `DATABASE_MAINTENANCE="true"` を実装した。
API全体（認証/sessionの更新を含む）とscheduled入口の双方で、bindingに触れる前に
新規処理を拒否する。未設定/厳密な `"false"` だけが通常動作で、不正値は停止する。
静的画面は提供する。設定は `workerConfig` の `databaseMaintenance: true` から
成果物へ含め、Terraform変数 `database_maintenance` まで保持できる。
設定変更の実適用は行っていない。この設定だけでは旧Worker版や既に受付けた処理を
停止しない。全書込み元・両DBの停止と開始済み処理の排出を確認する保護ホスト接続は
未実装であり、墓標照合や実切替を自動許可する根拠にしてはならない。

照合は現行DBの読取り時点の検査であり、別DB間のtransactionではない。
照合後の削除との競合は防げないため、本番切替には書込み停止または再照合を含む
別途承認済みの手順が必要。呼出し側が渡すDBの物理的な独立性・最新性は保証できない。
旧端末/importの全経路への接続や、保存済み冪等応答の公開可否判定も未完了。

全量メモリ読取のため小規模向けであり、16MiB超のarchiveは拒否する。
実cron登録、世代清掃の運用有効化、ストリーム化、実D1/R2統合、RPO/RTO実測、
本番切替手順への再照合の接続、アカウント再接続は未実装/未検証。
この関数だけで製品全体のbackup要件は完了しない。

`pruneExpiredDatabaseBackups(bucket, protectedGenerationId, now)` は
長期DB世代清掃関数。HTTPには公開しない。レビュー済み非公開backup
bucketと、期限内の復旧用世代を指定する。`database/` の全ページを列挙し、各世代の
hash・版・列許可リスト・保存時刻・期限を復元と同じ規則で検証する。期限丁度から
削除対象とし、未期限世代と他prefixは保持する。破損・未知のkey・重複・cursor循環・
一覧からの復旧用世代欠落・読取失敗は、削除開始前に拒否する。全走査後にも復旧用
世代を再確認する。削除失敗は成功と報告せず伝播し、部分削除後も明示再試行できる。

清掃前には全世代の主キー（冪等記録は所有者とmutation IDの組）について
文字列型・重複を検査し、user→resource_access→resourcesと冪等記録の
所有者・resource参照の欠落も拒否する。復旧用世代の最終再読取りにも適用する。
hashが正しいだけの参照不整合archiveを残して他世代を削除しないための検査であり、
全DB制約や実復元成功の証明ではない。既存の隔離復元試験と媒体検証は引き続き必要。

実行には別途の削除承認と排他運用が必要。R2 deleteはetag条件を持たず、走査後の
外部上書きや復旧用世代の削除との競合を防げない。bucketの物理的独立性、媒体履歴、
法的保持や実媒体消去を保証しない。今回はメモリbucketのみで検証し、既存データの
削除・外部実行・保持期間決定・運用有効化は行っていない。

定期入口への接続は `databaseBackup: { cron, retentionMs, pruneExpired: true }` を
設定生成へ明示すると有効化できる。boolean以外は生成前に拒否する。
Workerは `BACKUP_PRUNE_EXPIRED` が文字列 `"true"` の場合だけ、新世代の保存・
再読取り検証後にその世代を保護して清掃する。省略/`"false"` は従来の保存のみ、
他の値はDB/R2アクセス前に拒否する。設定生成・ローカル試験は運用有効化ではない。
保持期間・削除承認・排他のレビュー前には有効化しない。
保存失敗時は清掃せず、清掃失敗時もジョブは失敗する。DB内容が変わっていなければ
同じscheduledTimeで清掃を再試行できる。DB更新済みなら既存世代との内容不一致を
拒否するため、新しい予定時刻のバックアップで回復する。部分削除はrollbackしない。

再現: `node --test scripts/database/backup.test.mjs`。
SQLiteの実制約とtransaction、メモリbucketで正常復元・再試行・既存先拒否・
期限境界・破損・未知テーブル・参照不整合rollbackを検証する。
`expired scheduled backups never restore or resurrect deleted resources at the seven-day boundary`
は、7日保持のscheduled世代を対象にする。期限内は長期4表だけを復元でき、期限丁度とその直後は
両復元経路とも拒否され、復元先・現行DB・archiveは変更されない。除外表は復元されず、
期限内のarchiveにない独立一時DBやsession等も復元されない。期限切れ世代は `readArchive` で
拒否し、権威照合付き復元は現在の墓標と不一致な古い世代を書込み前に拒否するため、
清掃済み一時データや削除済みデータを復活させない。削除済み長期resourceは墓標として保持される。
この証跡はメモリbucketとインメモリSQLiteによるローカル隔離試験に限り、実D1/R2媒体と実環境は
未確認である。
本番資源、外部資格情報は使わない。`check:storage`から標準検証にも含まれる。
