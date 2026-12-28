# TASK-82 本人の有効なデータだけを隔離環境で復元する

## 目的と範囲

長期DBのバックアップ候補を隔離DBへ復元する経路で、候補検査を書込み前に接続し、所有者、参照、途中失敗時の原本保持を確認する。対象は `packages/database/src/backup.mjs`、`scripts/database/backup.test.mjs`、対応仕様である。DBスキーマ、公開API、依存関係は変更しない。実バックアップ、実D1、実R2、認証情報は扱わず、既存の合成データとインメモリ媒体を使う。

先行する TASK-78 の `scripts/capacity/model.mjs` にある `restoreSnapshot` は合成snapshotから期限切れの一時候補を除くモデルであり、製品バックアップ形式ではない。長期DBのarchiveは独立一時DBや一時payloadを含まないため、現行の復元経路はこのモデルを呼ばず、失効候補を選別しない。

## 候補検査の接続

`backupDatabase` は許可した4テーブルをD1 batchで読み、`validate` と `validateArchiveReferences` を通してから保存し、保存後も全バイトを再読取りして照合する。

`restoreDatabase` と `restoreDatabaseAgainstAuthority` は `restore`、`readArchive` を経て `restoreSnapshot` を呼ぶ。`readArchive` はhash、版、時刻、期限、テーブルと列、値型を確認し、`validateArchiveReferences` で主キー、テーブル間参照、制約、長期payload、その識別子、payload内参照を検査してからsnapshotを返す。したがって候補検査は隔離DBへの書込みより前に接続されている。`pruneExpiredDatabaseBackups` も毎ページと清掃前の保護世代に同じ検査を使う。

`temporary and unknown payloads cannot enter long-term backups, restores or pruning evidence` は、不正候補の保存・復元・清掃を拒否し、archive、元DB、清掃対象を変えないことを確認する。`expiry boundary, corrupt hash, unknown tables and broken references never partially restore` と `hash-valid schema violations cannot become recovery evidence or trigger writes` も、不正候補で隔離先へ書き込まないことを確認する。

## 所有者と参照

`validateArchiveReferences` は、`user.id`、`resource_access.user_id`、`resources.id`、`resource_mutations` の `(owner_id, mutation_id)` の文字列型と重複を拒否する。参照関係として、`resource_access.user_id` から `user.id`、`resources.owner_id` から `resource_access.user_id`、`resource_mutations.owner_id` から `resource_access.user_id`、`resource_mutations.resource_id` から `resources.id` を要求する。さらに冪等記録の `owner_id` が参照先resourceの `owner_id` と一致しなければ `backup_reference_invalid` とする。

`validateResourceReferences` は、各resourceの `payload.id` と `payload.revision` が行の `id` と `revision` に一致することを要求する。冪等記録では、通常更新の `payload.id` と `request.resourceId`、ライフサイクル記録の `request.resourceId` が行の `resource_id` に一致し、両形式の `request.mutationId` が行の `mutation_id` に一致する必要がある。対戦のrequestHash形式とcreate形式はmutationIdを持たないため、この照合から除く。さらに、個体の `boxId` が同じ所有者の `box` を指し、パーティの `slots` が同じ所有者の `individual` を指すことを要求する。参照元のresourceが生存中なら参照先も生存している必要がある。参照元が墓標なら参照先が墓標でも許す。対戦形式の冪等記録の参照先は `battle` であり、終了状態を表す記録の参照先は `finished` である必要がある。過去の `preparing`・`active` 記録は、参照先が現在 `finished` でも許す。存在しないID、別所有者、別kind、生存resourceから墓標への参照、resourceの行とpayloadのID・revisionの不一致、冪等記録の要求・payloadと行のresource_id・mutation_idの不一致、終了記録と参照先対戦状態の不一致は `backup_reference_invalid` になる。

`cross-owner mutation archives are rejected before backup, restore and pruning writes` は、実在する別所有者へ冪等記録を付け替えたarchiveを保存、復元、清掃のすべてで拒否し、保存先と隔離先を更新しないことを確認する。`mutation replay identities must match the stored resource before restore` は、行のresource_idと要求・応答・通常更新payloadの識別子が食い違う候補を拒否し、元DBとarchiveを保持して隔離先を空のままにすることを確認する。`mutation replay keys must match stored keys before backup, restore and pruning` は、通常更新とライフサイクル記録における要求側と行側のmutation_idの不一致を保存・復元・清掃前に拒否し、元DB、archive、隔離先を変えないことを確認する。`battle replay records must reference matching battles before backup, restore and pruning` は、requestHash形式とcreate形式の終了記録が対戦以外または進行中の対戦を指す候補を保存・復元・清掃前に拒否し、元DB、archive、隔離先を変えないことと、過去のactive記録が現在finishedの対戦を指す候補を許可することを確認する。`payload collection references require live same-owner targets while tombstones remain restorable` は、行とpayloadのID・revisionの不一致、別所有者または別resourceのpayloadへの差替え、個体とパーティの欠損・別所有者・別kind・墓標参照を空の隔離先で拒否し、元DB、archive、隔離先を変えないことと、墓標同士の参照が復元できることを確認する。

現行関数はarchive全体を隔離DBへ戻し、`user_id` を指定した抽出や選択復元を受け付けない。所有者列と参照を保つことでデータの混在を防ぐが、特定の本人分だけを復元する機能はこの経路にない。認可と承認停止の製品API上の分離は、このバックアップ単体では検証しない。

## 失敗時の原本保持

復元経路はbucketを読むだけで、archiveを書き換えたり削除したりしない。候補検査の失敗は `restoreSnapshot` の前で終わり、隔離DBへbatchを送らない。`restoreSnapshot` は全テーブルの空検査と全行のINSERTを1回のbatchにまとめ、すべての応答が明示的な成功でなければ `restore_write_failed` とする。

`mid-batch restore failure rolls back every allowlisted table and preserves source and archive bytes` は、`resource_mutations` のINSERTで失敗させ、先行して書き込まれた `user`、`resource_access`、`resources` を含む4テーブルがrollbackされ、元DBとarchiveのバイト列が変わらず、原因を除いた後に復元できることを確認する。`failed archive write can retry and auth-only targets remain untouched` は、保存途中の例外で世代を作らず再試行でき、認証用行だけがある隔離先への復元が失敗しても既存行を残すことを確認する。`backup verifies persisted bytes and preserves corrupt generations for investigation` は、検証に失敗した破損世代を上書き・削除しないことを確認する。

## 7日削除の維持

`tables` は `user`、`resource_access`、`resources`、`resource_mutations` だけを含み、一時対戦の独立した `temporary_battles` を含まない。`validateLongTermPayloads` は、resourcesと冪等記録のpayloadから長期契約にない推定・観測などの一時情報を拒否する。`scheduled backup uses explicit isolated bindings, fixed expiry and immutable retries` は、長期DBと一時DBへの同一bindingを拒否する。`Worker routes only the explicitly selected backup cron without touching temporary storage` は、選択したバックアップcronだけを実行することを確認する。したがって、バックアップ復元によって7日で削除される一時候補が復活する経路はこの実装にない。

## 検証

- `node --experimental-strip-types --test scripts/database/backup.test.mjs`: 101件成功。追加したpayload参照18ケース、冪等記録5ケース、対戦参照5ケースと途中失敗rollbackを確認した。
- `node --run check:storage`: 267件成功。変更後に関連ストレージ試験群を確認した。
- `node --run check:capacity`: 6件成功。先行する `restoreSnapshot` の期限境界と参照整合を確認した。
- `node_modules/.bin/biome check packages/database/src/backup.mjs scripts/database/backup.test.mjs`: 成功。
- `node --run typecheck`: 成功。
- `git diff --check`: 成功。
- `TMPDIR=<書込み可能な一時領域> make check`: 成功。サンドボックスの一時領域制限を回避して標準検証全体を確認した。

## 未確認点

- Chromium（`make check-browser`）はUI変更がないため対象外、`node --run test:d1` は認証用D1試験で今回の変更経路を含まないため実行しない。実D1のbatch途中失敗と応答消失後のcommit状態、実R2の媒体耐久性は未確認である。
- `resources.last_mutation` と対応する `resource_mutations` の対応はバックアップ検査に含まれない。
- 本人IDを指定した抽出・選択復元は実装されていない。現行の分離は所有者列と参照の保持、および越境参照の拒否である。
- 7日削除の実運用、実媒体からの物理消去、実バックアップの取扱いは対象外である。

## 変更範囲

比較元は現在のHEAD `ebc7690` とする。実装はpayload内参照と識別子の検査、冪等記録の検査を追加し、テストは参照整合、識別子・revisionの不一致、途中失敗時のrollbackを回帰する。レビュー修正では既存の合成fixtureを製品の保存契約に合わせ、通常更新とライフサイクルのmutation_id照合、対戦終了記録の参照先種別・状態検査を追加した。無関係だった推定WorkerのE2E差分は提出対象から除外した。仕様・証跡は `docs/TASK-82.md` と `packages/database/BACKUP.md` を更新しており、別責務は含まない。
