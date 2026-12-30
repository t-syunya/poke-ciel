# M06 中断書込みの回復案

## 公開待ちの清掃保護（2026-12-07）

`0002_meta_publication_reservations.sql` は、日次公開・種族参照登録の開始前に
呼出し固有のSQL予約を記録する。清掃は予約されたhashを除外し、headのCAS・
参照の日時照合付き更新と予約解除は `D1.batch` 相当の単一transactionで行う。
正常終了・競合・例外では自分の予約だけを解除する。合成SQLite試験だけに適用し、
本番bindingや既存保存先には適用していない。永続構成にはこのmigrationが必要。
プロセス停止で残った公開予約は、保存済みtokenを停止確認portへ渡して回収する。
新規tokenは `meta/publications/<UUID>` で呼出しを識別する。portのtrueは、
その呼出しが再起動後も含め今後I/O・公開処理を実行しない証明を意味する。
object_keyのput停止だけでは呼出し停止の証明にならない。未確認・確認例外では
予約を残し、確認後に解除して通常のhead・対戦参照保護付き清掃を行う。
時間だけで失効させない。本番の停止証明実装と媒体の保持上限保証は引き続き別ゲート。

## 日次・認証HTTP結合（2026-12-06、最新）

停止確認portを注入した合成構成では `create` / `createSpecies` が承認済みの
`recover` を使う。既存Worker日次入口から本文なし/不正本文の準備行を新keyへ
回復し、認証付きGETへ配信する。予約作成/CAS直後の再読取りでも所有keyを照合し、
競合相手のkeyにはputしない。停止確認portがない既定構成は従来どおり。

翌日は取得日時が違うため、前日の中断hashを再生成するとは限らない。
cleanupは準備行も列挙し、停止確認portがtrueの場合だけhash/key/stateのCASで
deletingに移す。本文欠落・経過時間から停止を推測しない。並行公開でreadyに
なった行はCASに失敗し、head/参照保護の通常清掃に従う。確認例外は他の対象の
清掃後に通知する。退役済み旧keyも従来どおり停止確認後に清掃する。

`tests/meta-durable.test.ts` にWorker→回復→認証HTTP（本文なし/不正本文）、
二instanceの同一予約回復競合、予約直後のkey置換、翌日の異なるhashの取得後の
旧準備行清掃を追加。旧正常head、previous、no-store、未認証401、停止確認前の
在庫維持と確認後の清掃を検証する。本番の停止証明と媒体履歴の保持保証は未解消。
以下の過去記録の「日次/HTTP結合・競合専用試験は未完了」は本節で更新する。

## 承認後の実装状況（2026-12-06）

本節を以下の承認前記録より優先する。追加DDLの合成SQLite/R2実装は承認済み。
`0001_meta_write_attempts.sql` は試行在庫とSQL triggerを追加し、予約作成、
キー切替と旧試行退役を同じSQL statementのtransactionで記録する。
`DurableMetaStorage.recover` は検証済み本文を新keyへ書き、旧keyのCAS公開を失効する。
停止確認portのない呼出しは拒否する。cleanupは退役試行についてportがtrueを
返した場合だけbucket→SQLの順で削除し、確認例外・削除例外では在庫を残す。
既定構成に停止確認実装は追加しない。migrationはインメモリ試験だけに適用した。

実SQLiteの追加2試験で遅延put、停止確認前後、確認例外、削除失敗と再試行、
SQL trigger失敗時の切替/退役の原子的rollback、旧正常head維持を確認した。
ただし回復のWorker日次/HTTP結合、二instance回復競合の専用試験、
本文なし/不正本文の全パターンは未完了。保持上限と本番の停止証明も未解消。
以下は設計要求の記録であり、全項目の実装完了を意味しない。

## 問題と承認対象

`DurableMetaStorage.createObject` は所有者のputが完了した失敗を回収できるが、
プロセス中断で完了不明となったpreparing行は保護し続ける。
経過時間だけで削除すると、削除後に遅延putが本文を作り、在庫外に残る。
安全な回復には、書込みの世代の失効と旧書込み先の追跡が必要。

AGENTS.mdの「公開API、DBスキーマ、認証方式の変更、本番依存の追加、復旧困難な変更は実行前に確認する」
に従い、以下の追加DDLは未実装。既存承認は0000系列の3テーブルまでで、
新しい表を含まない。承認対象は独立した合成SQLite/R2構成での実装・検証のみ。
本番binding、公開API、依存、外部取得、既存データへのmigration適用は含めない。

## 提案する保存契約

- 独立migration `0001_meta_write_attempts.sql` で `meta_write_attempts` を追加。
  `object_key`を主キー、`object_hash`、`created_at`、`retired_at`を保持する。
  退役先は現行object行の削除後も追跡する必要があり、CASCADE削除しない。
- put前に試行をSQLへ記録する。put先は試行固有のimmutable key。
  既存のhead・参照保護を維持する。
- 回復時は旧object_keyとpreparing状態のCASで旧世代を失効し、旧試行を退役する。
  新keyの予約と旧試行の退役は原子的SQL処理とする。
  遅延した旧所有者はkeyを含むCASに失敗し、readyへ公開できない。
- 旧試行の削除は、ホストがその試行への書込み終了を確認した場合だけ行う。
  内部注入portで試行ごとのquiescence（以後のputがないこと）を問い合わせる。
  時間経過・getでの欠落・別instanceの不在だけでは確認済みにしない。
  合成試験では保留中putのPromiseを制御してこの契約を検証する。
- 確認不能・照会例外では旧試行を残し、次回の日次処理で再試行する。
  delete失敗も追跡行を残す。SQL削除はbucket削除成功後。
  確認不能時の保持期間上限は保証できないため、本番有効化条件は未解消。
- 既定構成に確認済みを返す実装や固定タイムアウトを追加しない。
  本番でのwriter停止証明と媒体履歴の期限保証は別の設計・実測ゲートとする。

## 実装後に必要な検証

1. 中断した本文なし/不正本文の新世代への回復と旧正常headの維持。
2. 回復と競合する遅延putが公開できず、追跡対象に残ること。
3. writer停止確認前には削除せず、確認後に本文と追跡行を清掃すること。
4. 二instanceの回復競合、SQL切替失敗、bucket削除失敗、確認port例外の再試行。
5. 最新＋前正常版・生存対戦参照・7日期限の既存保護を維持すること。
6. 実SQLite、既存Worker日次入口、認証HTTP入口までの合成結合。

これは実装済み成果や保持保証ではない。承認後も上記のコード・試験が揃うまで
M06-04/05を完了扱いにしない。


日次取得の再試行期限を保持するため、独立した合成DBには
`0003_meta_retry_at.sql` も適用する。429/503のRetry-Afterが待機予算を
超えた場合はheadのretry_atへ保存し、24時間経過後も指定期限までは取得しない。

## D1・R2の7日削除と再試行（2026-12-30）

D1の一時保存は独立した `TEMPORARY_DB` の `temporary_battles` に置く。
終了時は `finishTemporarySet` が終了時刻を記録し、payload内の `expiresAt` を終了+7日を
上限として短縮する。既存の期限が終了+7日より早ければ延長しない。保存済み推定
（`savedInference`）はpayloadから直ちに除く。長期対戦の終了記録から
`reconcileBattleRetirement` を適用する経路も同じく `savedInference` を除き、既存の
payload期限を終了+7日以下に短縮する。観測は同じpayloadに残り、`temporaryLifetime` の
終了+7日ちょうどから読取不可かつ清掃対象となり、編集・終了・復元も拒否する。
独立した `inferenceResultSchema` のpayloadは終了時に推定として除去せず、payload内の
`expiresAt`（終了+7日を上限とし、既存が早ければその期限）まで生存して、期限到達時に
読取不可かつ清掃対象となる。
`TemporaryBattles.expire` は所有者・revision・元日時をCASしてpayloadをNULLにし、
payloadを持たない墓標を残す。冪等記録は墓標更新のtriggerで同じtransaction内に消す。
清掃対象の列挙・SQL実行の例外や不正な応答は清掃失敗として例外にし、未清掃の行を
次回の清掃で再試行する。列挙後の並行編集などでCASの条件が一致しない場合は `false` を
返し、`sweepTemporary` が未削除として集計する正常な競合回避として扱う。

終了後の参照更新が成功した場合、R2側の環境参照はSQLの `battle_meta_refs.expires_at` を
終了+7日として無効にする。終了APIの参照更新は失敗しても終了処理を巻き戻さず、定期修復も
対戦権威を参照できない間は更新できないため、終了+7日のSQL期限は参照更新成功時の値である。
更新に失敗した場合は終了前の長い期限が残り得るが、権威照合付きの読取はその間も参照を
拒否し、定期修復または退役照合で終了+7日へ更新する。
`DurableMetaStorage.cleanup` は期限切れ参照を削除し、参照もheadも持たない
`meta_objects` を `deleting` にしてからR2 objectを削除し、最後にSQL在庫を削除する。
R2削除やSQL削除に失敗した行は `deleting` のまま `cleanup` が例外を返し、
再公開・再作成を禁じて次回の清掃で再試行する。オブジェクト削除に失敗した対象以外の清掃は続ける。
対戦権威が障害中でも期限切れ参照は削除するが、R2削除失敗を成功扱いしない。

`scripts/storage/retention.test.mjs` と `tests/meta-durable.test.ts` は注入した
storage/portの失敗による例外・再試行・削除順を確認する。`scripts/database/temporary.test.mjs`
はD1向けadapterの期限policyとCASを、`tests/auth-d1.test.ts` は隔離Miniflare D1の
期限ちょうどと墓標を確認する。追加した隔離Miniflare試験
「D1 and R2 erase observation and environment references at the exact seven-day finish boundary」
は、独立D1/R2で直接終了と長期対戦の失敗後再試行による推定除去、7日直前の観測・独立推定・
環境参照の生存、7日到達時の読取拒否と清掃後のD1/R2削除、生存レコードの保持を確認する。
7日直前の生存確認は、元の期限が終了+7日より遅い合成データに対する結果である。終了反映の
失敗後に修復する経路と削除済み参照の復活拒否は、`tests/meta-durable.test.ts` の
「repairs durable finish propagation including recovery after expiry」を含む既存試験で
確認する。socketを開けない検証環境では追加試験を実行できず、socket許可環境の
`node --run test:d1` に委ねる。本番D1/R2の実媒体保持・物理消去は未確認で、実環境には
接続していない。

## バックアップと復元の棚卸し（2026-12-30、最新）

scheduled入口は `runDatabaseBackup` から `backupDatabase` を呼び、明示された隔離
`DB` / `BACKUP` の長期4表（`user`、`resource_access`、`resources`、
`resource_mutations`）だけを保存する。独立した一時DB、`session`、OAuth
account/token、verification、invitations、resource_leasesは保存しない。
通常復元は `restoreDatabase`、権威照合付き復元は `restoreDatabaseAgainstAuthority`、
期限切れ世代の清掃は `pruneExpiredDatabaseBackups` とする。
両復元経路は共通の `readArchive` でhash・版・期限・許可リストを検査する。
hash等が正しくても `now >= expiresAt` は復元先への書込みや権威DBの照合前に拒否する。

`scripts/database/backup.test.mjs` の
「expired scheduled backups never restore or resurrect deleted resources at the seven-day boundary」
は、7日保持のscheduled世代を対象にする。期限内は長期4表だけを復元でき、期限丁度とその直後は
両復元経路とも拒否され、復元先・現行DB・archiveは変更されない。archiveにない一時DB・session等は
復元されず、期限切れbackupから清掃済み一時データを戻さない。期限内の古い世代による
削除済みresourceの復活は、
別の権威照合試験が現在の墓標と不一致なarchiveを書込み前に拒否することを確認する。
本節の証跡はメモリbucketとインメモリSQLiteによるローカル隔離試験に限り、
実D1/R2媒体、実環境、実cron登録、清掃の本番有効化は未確認である。
