# M03 端末の権威確認付き期限処理（2026-12-05）

最新の所有者判断に基づく保存面ごとのローカル受入判定は
[M03最終照合](M03-acceptance.md) を参照。以下は実装経緯と当時の残条件の記録。

17:55 親ホストで再起動後清掃を含む同一スナップショットを検証。node --run test:d1とmake check-browserがともに成功し全617件合格（ローカルD1/R2 6件、実Chromium 42件）。期限を確定できない新規作成原本に対する自動破棄は所有者判断待ち。停止端末での物理消去は未確認とし、本番有効化の保留を維持する。

今回の変更はM03-05の一部。M03全体は未完了、公開保留。
取得済み `refs/remotes/origin/main` は
`aef161fbb415a516983bce379c81d7f631975a6b`。
README、AGENTS.md、M00/P00-14、承認済みM03変更境界と同refとの差分を確認した。
main固有のM01/M02は再実装せず、既存変更を保持した。
外部fetch、依存追加、利用者DB操作、共有Runner変更、公開・課金は行っていない。

## 実装・検証・セルフレビュー

`packages/sync/src/temporary-local.mjs` の `retireExpiredBattle` は
envelopes/outboxを同一snapshotで読み、既知の版・所有者・対戦ID・要求形式を検証する。
終了後7日、放置30日と保持7日、payload内部期限の最小値で候補を抽出する。
時計は候補の抽出にしか使わず、認証済みの既存retirement APIが返す
payloadなしの期限切れ/削除情報を必要とする。revisionが各原本以上であることを確認し、
二つのstoreの書込transaction内で原本の一致を再検査してから同時削除する。
成功後はメモリー上の比較・破棄確認能力を失効する。

`flushPending` はキャッシュとoutboxのキーを列挙し、再送判定後に接続する。
再送失敗だけでは削除しない。createはサーバー由来の保持metadataを持たないため、
既存の明示確認経路を維持する。旧契約、不正要求、他所有者、新しいrevision、
単なる404、offline、認証失効、他タブの書換え、transaction失敗では原本を保持する。
内部期限到達だけではサーバー終端情報を得られない場合も保持する。
実利用者の保存済みデータの移行・削除は実行していない。

`scripts/sync/temporary-local.test.mjs` に5試験を追加した。
edit/finishとcache単独、期限直前/丁度/超過、放置期限、内部期限と墓標、
create結果不明、旧形式、404/offline、不正権威、commit失敗、並行書換え、logout、
古いoutboxの再出現でもpayloadを送らず再清掃することを検査する。
内部期限試験の削除権威は明示したサーバー墓標であり、内部期限だけの削除証明ではない。
注入IDB adapterによる単体で、実IndexedDBの媒体消去証明とは区別する。
既存check:syncの90%行カバレッジゲートと必須CIの検出対象に含まれる。

再現（書込可能なTMPDIRを指定）:

```sh
TMPDIR="$PWD/node_modules/.cache/m03-tmp" node --run check:sync
TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check
```

最終実行結果は [今回の検証記録](M03-current-validation.md) 冒頭を参照。
セルフレビューで時計と権威の分離、createの保持、原本CAS、IDB内のHTTP不使用、
logout後の遅延処理拒否、削除失敗時の原本維持を確認した。

## 保存面と残条件

| 保存面 | 現存成果物と今回の判定 |
|---|---|
| 独立一時D1 | temporary.mjs/temporary-sync.mjs、独立DDL、期限読取・墓標・CAS・冪等hash清掃のSQLite試験を保持。今回実D1未実行 |
| 長期D1 | resources.mjs/backup.mjsの一時情報流入拒否とbackup許可リストを保持。今回DB操作なし |
| R2長期backup | storage/databaseのbackup・hash・隔離復元試験を保持。一時payloadを長期backupへ複写しない |
| 端末envelopes/outbox | 権威確認付きの原子的削除を追加。旧形式・createは自動削除しない |
| メモリーの比較能力 | 成功時に比較/確認tokenを破棄。表示面の既存期限非表示を保持 |
| 配信用一時媒体 | worker.mjsの一時API/cron有効化拒否を保持。物理消去未確認のまま本番有効化しない |

開いている一時storeは未同期0件の定期同期でもretireCachedで清掃する。
再送はせず、キーだけを列挙し、同じ終端権威・原本CASを使う。
再起動した端末の未開封storeも、認証確認後の未同期0件tickで短命の保守接続を開き、
retireCachedを実行する。編集用接続は取得せず、成功・失敗・遅延openのすべてで閉じる。
open/要求前後の世代照合とsignalによりlogoutを越えた処理・ready通知を防ぐ。
未同期がある接続のflush、またはローカルfactoryの
flushPending呼出しではcache単独も処理する。終了情報未受信、offline/閉じた端末、
旧形式原本、createの保持期限、媒体履歴全体の期限保証も未完了。
実媒体の物理消去は未確認。実OAuthと実Cloudflare復旧はPCIEL-28、
本番構築・公開・課金は別途承認を維持する。

M03-01〜04/06の既存契約・React/Hono/認証・同期・D1・Terraform成果物、
M03-07のホストによる通常旧版往復確認、M03-08のローカル保護CD入口は保持する。
既存根拠はM03.mdとM03-current-validation.md参照。
本変更はM03-05の全保存面保持を完結せず、M03全体の完了根拠にはしない。
