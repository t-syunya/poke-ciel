# 合成マスターのローカルバックアップ

`src/backup.mjs` は管理接続専用の実行関数で、HTTPには公開しない。
外部実行・bucket構築・定期実行登録は行っていない。

`backupSyntheticMaster(source, backup, id)` は独立した非公開bucketへ
検証済みcurrent/previousだけを `backups/<id>/master/` 以下に複写する。
idは英数字から始まる英数字・ハイフン・underscoreの1〜64文字。
成功済みidは上書きしない。途中失敗は同idで再試行できる。
hash・manifest・固定の合成マスターschemaを検証し、最後に条件付きで
archiveのlatestを作る。任意キー列挙やDB exportは行わない。
観測・推定・環境参照・所有者資源・認証情報は対象外。

latestの保存成功応答後にも保存先を再読取りし、current/previousが予定したhashと
一致すること、両世代のmanifest・payload・schemaが正常なことを検証する。
通常配信のstale fallbackはこの完了判定に使わない。latestの消失・差替え、
current/previousの破損、読取失敗はbackup/隔離復元/昇格の成功として返さない。
失敗した保存先を自動削除・上書きしない。latestがない場合は同idで再試行できるが、
latestが残った失敗は調査が必要。検査後の媒体耐久性や並行更新は保証しない。

`restoreSyntheticBackup(backup, id, destination)` は別の未公開bucketへ
復元する。既存latestがある保存先、同じbucketオブジェクトは拒否する。
破損したcurrentは検証済みpreviousへfallbackする。両方破損・初回欠落は失敗。
稼働中bucketへの切替処理は含まない。呼出元は物理的に独立したbindingを
与える必要があり、別名bindingが同一物理bucketを指す誤設定は検出できない。

再現: `node --run check:storage`。メモリadapterで世代分離、復元、
元データ不変、私的キーの除外、不正id、上書き拒否、途中失敗と再試行、
破損archiveの復元非公開を確認する。実R2の耐久性・RPO/RTOは未確認。
製品全体の長期データbackup、期限付き情報の隔離復元、保存面全体の
期限適用、保持世代の運用設計・スケジューラは引き続き未実装。
