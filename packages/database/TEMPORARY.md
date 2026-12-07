# 一時データのローカル保持試験

## 作成・編集・終了・importの冪等同期（2026-12-03追記）

以下の旧記録に対し、この追記を優先する。
空の独立DBへ `0000_temporary.sql`、`0001_mutations.sql` の順で適用する。
既存利用者DBの変更・本番適用は行っていない。長期DBのmigration列には入れない。
新しい `POST /api/temporary/:battleId/sync` は次の契約を受理する。

```json
{"schemaVersion":1,"mutationId":"00000000-0000-4000-8000-000000000002","baseRevision":0,"operation":"finish"}
```

operationはcreate、edit、finish、import。createとeditは共通一時payloadを必須とする。
createはbaseRevision=0のみ許可し、成功応答はrevision=0。所有者・時刻はサーバー由来。
新規行と要求hashを同一batchで作成し、同一要求の再送では元のrevisionを返す。
既存行や墓標を上書きせず、他対戦でのmutationId再利用も新規行作成前に拒否する。
importはpayloadの代わりに版付き `envelope` を必須とし、battleId・ownerId・
revisionを要求/sessionに、最終編集・終了時刻を保存済み権威metadataに照合する。
期限前なら終了済み・放置30日以後の対戦も復元できるが、最終編集・終了時刻を
更新しない。新規作成・墓標からの復活は許可しない。
その他の項目は拒否する。所有者と時刻は承認済みsessionとサーバーから取得する。
成功は200 `{id,revision}`。同一mutationId/要求の再送では同じ応答を返し、
期限を更新しない。異なる要求、他所有者、競合、期限・墓標は409。
未認証401、停止/Origin拒否403、不正契約400、DB不備503。
requestはcanonical JSONのSHA-256だけを保存し、payloadは複製しない。
CASに適合する冪等記録のINSERTと編集/終了/import UPDATEをD1 batchで実行し、
SQLエラー時は双方をrollbackする。期限清掃の墓標UPDATEと同じtransaction内の
triggerで当該対戦のhash記録を削除する。媒体履歴の物理消去を保証する仕組みではない。
成功応答前と既存成功の再送時にもlive envelopeを再照合する。

再現: `node --experimental-strip-types --test scripts/database/temporary-sync.test.mjs`。
SQLite/Hono単体とD1統合追加の範囲・結果はdocs/M03.md参照。
既存の手動create/edit/finish/importは以前の契約のまま。
端末保存・同期接続、offline期限制御は引き続き未完了。

`temporary-migrations/0000_temporary.sql` は長期DBと別の空のDB専用。
製品のmigration列へ追加しない。認証・構築・冪等記録を保存しない。
観測・推定・参照環境を同じpayloadに閉じ込め、期限消去でまとめて除去する。
このDDLは既存DBへ適用しておらず、Workerのbindingにも接続していない。

`TemporaryBattles(db, now)` の `create(ownerId,id,payload)`、
`edit(ownerId,id,baseRevision,payload)`、`finish(ownerId,id,baseRevision)` は
ローカル保存adapterの書込み入口。時刻は注入したサーバー時計から取得し、
payload内の時刻を保持期限に利用しない。createはrevision 0、編集と終了は
所有者・revision・未削除・未終了・放置30日未満を単一SQLで照合する。
終了はpayloadと最終編集時刻を保持し、終了時刻だけを固定する。
時刻逆行・期限丁度・古いrevisionでの再送・他所有者・墓標は更新しない。
成功は `{id,revision}`、CAS不成立はnull、不正入力/adapter応答は例外。
再送時に成功応答を復元する冪等記録はなく、古いrevisionの再試行はnullとなる。
JSON payloadと一時同期リクエストはUTF-8で1MiB以下とし、版付き業務スキーマ検証と承認認証は
呼出側の責務。現段階では製品API・端末同期・importへ公開接続していない。

観測の保存推定は `lzw1:` で識別する可逆圧縮文字列として保持する。
JSONの重複部分木を辞書化し、UTF-8の16-bit LZWで圧縮する。読取時は従来の
非圧縮結果も受け付け、展開後に同じ候補・根拠・等価グループ・版の契約を検証する。
圧縮入力は1MiB、展開は16MiBで制限する。最大4096訪問も元候補を間引かない。
既存の一時DBには `0002_inference_capacity.sql` を適用する。移行は観測と同期の
冪等記録を保持し、失効時に記録を消すトリガーを再作成する。長期DBの64KiB上限は維持する。

`TemporaryBattles.read(ownerId,id,now)` は所有者とUTC期限を確認し、
now省略時は注入したサーバー時計を使う。不正なID・所有者・時刻はDB参照前に拒否し、
最終編集または終了が読取時刻より未来ならpayload返却前に例外とする。
放置予定時刻effectiveFinishedAtが未来であることは正常で、この検査とは区別する。
返却するfinishedAtはDB原本（未終了はnull）のまま保持する。放置時の計算上の
終了時刻はeffectiveFinishedAtへ分離し、原本metadataのCAS照合に混入させない。
掃除前でも失効payloadを返さない。`sweepTemporary(store,now)` は100件ずつ
metadataを走査し、revisionと元の時刻をSQLで再確認してpayloadをNULLにする。
payloadなしの墓標は残し、同IDのINSERTによる復活を拒否する。
掃除失敗は例外として呼出元に返す。
読取の欠落応答はnullだけを許可する。返却行のID・所有者が要求と異なる場合、
revision・削除時刻が不正な場合はpayloadを返さず例外とする。生存行のpayloadは
文字列JSONを必須とし、null/object等を暗黙にJSONへ変換しない。
期限切れ・墓標のpayloadは解析せず返却しない。
DBの `UPDATE ... RETURNING id` はnullだけをCAS不成立として扱い、削除成功には
要求したIDと一致する行を必須とする。undefined、scalar、配列、欠落/別ID等の
不正応答は例外で停止する。adapterの破損を削除成功として集計しない。
清掃adapterの返却値はboolean必須。trueは削除成功、falseはCAS不成立を表す。
欠落・数値・object等は清掃失敗として例外を返し、後続レコードへ進まない。
既に完了した削除は巻き戻さないため、再試行時は墓標を除外する。
metadata走査は各ページで `success: true` と100件以下のresults配列を必須とする。
成功状態の欠落・不正値・失敗・件数超過・疎配列・不正ID・重複・順序逆転を
そのページの清掃前に拒否する。前ページのcursor以下も拒否し、同じページを
返すadapterによる無限走査を防ぐ。順序はSQLite BINARYと同じUTF-8バイト順。
ページ内の所有者・revision・未削除状態・終了順序と時刻の安全整数範囲も、
最初の行を清掃へ渡す前に検証する。後方の不正行による同ページの部分清掃を防ぐ。
後続ページの失敗より前に完了した清掃は巻き戻さず、再実行は既存の墓標を除外する。
`apps/api/src/worker.mjs` の `scheduled` は独立した `TEMPORARY_DB` bindingを
必須とし、未指定・`DB`と同一オブジェクトなら拒否する。
清掃は明示した `TEMPORARY_CLEANUP_CRON` とイベントのcronが一致する場合だけ実行する。
cronの欠落・空文字・未知の値、バックアップと清掃の同一cron設定は、媒体に触れる前に
拒否する。古いtriggerの配信を清掃要求と解釈しない。設定生成で清掃を有効にはしない。
イベントの予定時刻ではなく
実行時のUTC時刻で掃除し、障害を成功扱いにしない。同じ物理DBを別binding名にする
誤設定はこのオブジェクト比較だけでは検出できず、構築時の別途検査が必要。
cron登録・binding構築は未実施。本番媒体の保持条件が解決するまで有効にしない。

空DB用DDLでもrevisionと時刻の整数性を検査する。最終編集時刻は
`Number.MAX_SAFE_INTEGER - 37日` 以下、終了時刻は最終編集以上・放置30日以下、
削除時刻は非負の安全整数に限定する。破損した一件によって保持走査全体が
時刻検証で停止する事態を保存時に防ぐ。既存DBを修復するmigrationではない。

期限は手動編集のサーバー受理時刻から放置30日、終了から7日。
読取・heartbeat・再送・掃除・復元は時刻を更新しない。
`temporaryLifetime` は時刻の破損と整数overflowを拒否する。
`mayRestoreTemporary` は現行の権威metadataに照合する復元前の判定であり、
backup自身のmetadataを権威に使ってはならない。所有者・ID・revision・時刻が
違うsnapshot、失効・削除済み・権威不在は拒否する。現行原本の最終編集または
終了時刻がnowより未来の場合も拒否し、DB adapterの復元契約と揃える。
未終了対戦の計算上の放置予定時刻が未来であることは許可する。
復元はrevisionを1つ進めるため、共通判定でも最大安全整数のrevisionを拒否する。
最大安全整数の直前からの復元は許可し、到達後も期限内の読取りは可能とする。
復元job自体は未実装。
ローカルadapterの `restore(ownerId,snapshot)` は現行の所有者・ID・revision・
最終編集/終了時刻・未削除状態・期限を単一UPDATEで照合する。欠落行をINSERTしない。
時刻は注入したサーバー時計を使い、未来のmetadata、不正payload、期限丁度以降を拒否する。
成功はrevisionを1つ進め、時刻を保持する。未終了・放置後・終了済みとも保持期限を
延長せず、編集や清掃や別の復元との競合はnullで拒否する。入力不正とadapter応答破損は
例外とする。所有者認証と業務payloadの検証は呼出側の責務であり、製品API・端末import・
媒体復元jobへは未接続。これは消去済み行を再作成する機能ではない。
復元元にも `deletedAt: null` と有効なID・所有者・revisionを要求する。
墓標や削除状態の欠落したsnapshotを、現行metadataとの時刻一致だけで許可しない。

再現: `node --run check:storage`。SQLiteの独立DBとD1互換adapterで正常系、
期限丁度、走査中編集、墓標制約、205件のページ境界を検証する。
`node --run test:d1` には独立した2つのローカルD1を用いる試験を追加した。
この試験は待受け可能な環境が必要で、媒体履歴の消去を証明しない。

本番有効化は保留。D1 Time Travelの履歴保持は独立DBにしても残る。
7日物理消去に適合する媒体・履歴ポリシーの決定と実測が必要。
長期R2/backupへこのDBを複写しない。ローカルDB/outbox/Undo/Worker cacheへの
同じ期限判定の接続、共有環境objectの生存参照管理、隔離復元・backup job、
長期データの30日ゴミ箱は未実装である。
