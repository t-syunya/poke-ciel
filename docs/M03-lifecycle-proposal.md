# M03 一時情報の共通契約変更案（承認済み・一部実装）

## 現在の状態（2026-12-03、今回の再試行）

最新追記: 同じsync APIでoperation=create、baseRevision=0とpayloadを受理する。
新規行と要求hashをbatch保存し、同一要求の再送は元のrevision=0を返す。
既存行/墓標は置換しない。下記のcreate未実装は過去記録であり、端末接続は引き続き残件。

最新追記: `POST /api/temporary/:battleId/sync` はedit/finishに加えてimportを受理する。
版付きenvelopeの権威metadataをSQL CASで照合し、payload更新と要求hashをbatch保存する。
同一要求の再送は元の成功応答を返し、最終編集/終了時刻を変更しない。
下記の「冪等な同期応答記録は未接続」は手動importの過去記録として読む。
一時createの冪等化と端末保存/同期は引き続き未実装。最新検証はM03.md冒頭を参照。

長期Resources APIの旧revealedInfo保存・同期を409で拒否し、既存の期限情報なし
payloadはread/leaseから404で隔離した。共通旧契約と保存原本は変更しない。
これは長期APIへの流入遮断であり、端末保存・backupの媒体保持・冪等な一時同期の
完了ではない。検証と残件はM03.md冒頭を参照。

作成・編集APIも接続した。`POST /api/temporary/:battleId/create` はpayloadのみ、
`POST /api/temporary/:battleId/edit` はpayloadとrevisionのみを受理する。
所有者・編集時刻はサーバー由来とし、独立DBの既存CASと版付き契約で検証する。
冪等な同期応答記録・端末保存面は未接続。最新検証はM03.md冒頭を参照。

最新の追加実装: `POST /api/temporary/:battleId/import` を版付き契約と
`TemporaryBattles.restoreEnvelope` に接続した。既存権威metadataのCASでのみ復元し、
期限や終了時刻を更新しない。端末保存面・製品書込/同期は引き続き未完了。
以下のimport未接続の記録よりこの追記を優先する。検証はM03.md冒頭を参照。

所有者から本提案の共通契約・同期API・新規DDL・端末保存形式変更の承認を受領した。
以下の「未承認」「承認までは実装しない」は提案時点の記録であり、現在の停止理由ではない。
依存追加・外部操作・既存利用者データの移行/削除・公開・課金は引き続き対象外。

`packages/domain/src/index.ts` に `temporaryEnvelopeSchema` と
`assertTemporaryEnvelopeLive` を実装した。payload は既存の判明情報・観測・推定結果の
いずれかとし、墓標はnullだけを許可する。観測のbattleId一致、内部expiresAtの上限、
安全整数の保持期間、所有者・未来時刻・期限丁度を検査する。
型検査で使う `TemporaryEnvelope` もexportする。

`TemporaryBattles.readEnvelope` と `GET /api/temporary/:battleId` を接続した。
認証・承認済みsessionの所有者で独立一時DBを読み、長期DBへのfallbackを禁止する。
サーバー側metadataからenvelopeを投影し、読取処理内で時計の最大値を維持する。
期限切れ/墓標/他所有者は404、旧payloadや破損した保存契約は秘匿した503となる。
既存payloadを補完・移行・削除しない。

これは読取経路の実装であり、製品の一時情報書込・同期・終了・import、IndexedDB隔離、
offline表示制限への接続は未完了。既存長期資源の判明情報経路も未切替である。
下記の受入検証をすべて完了したとは扱わない。検証結果はM03.md冒頭を参照。

2026-12-03。今回の承認は docs/M03.md の製品Hono API・新規DDL・
Discord/Google招待承認制DBセッションの変更境界に適用した。
この文書は追加判断用の具体案であり、実装済みの受入証拠ではない。

## 現状と変更が必要な理由

`packages/domain/src/index.ts` の `revealedInfoSchema` は対戦ID・保持期限を
持たない。`packages/sync/src/index.mjs` の状態とoutboxにも権威ある
対戦終了時刻がなく、`temporaryLifetime` を適用する情報が足りない。
独立一時DBだけの期限判定では、端末の保存済み判明情報を対戦終了後7日で
非表示・消去し、旧端末からの再送やimportによる復活を拒否する要件を満たさない。

既存 `TemporaryBattles` は所有者・revision・編集時刻・終了時刻を同じSQLで
照合する一方、製品同期の共通契約とは未接続である。
クライアントのローカル時計やimport内の時刻だけで期限を更新してはならない。

## 提案する変更境界

- 共通契約に版付き一時情報envelopeを追加する。フィールドは `schemaVersion`、
  `battleId`、`ownerId`、`revision`、`lastAcceptedEditAt`、`finishedAt`、
  `deletedAt`、`payload` とする。時刻はサーバーUTCミリ秒の安全整数、
  `finishedAt` と `deletedAt` は未設定時null。IDとpayloadは既存schemaで検査する。
- 一時情報の同期・読取・終了・importは独立一時DBに接続する。所有者はsession由来とし、
  envelopeのownerを信用しない。保存済みmetadataとのCASと期限検査を同じSQLで行う。
  読取にも期限判定を適用し、期限丁度は拒否する。既存長期資源へ一時情報を書かない。
- IndexedDBの一時状態と未送信情報には同じmetadataを保存する。読取・送信・更新前に
  期限を検査する。終了未受信や時計変更のあるoffline端末は期限保証を断定せず、
  権威metadataの再取得まで一時情報を表示・再送しない。cleanup成功と媒体消去を区別する。
- 既存の期限情報なし一時payloadは自動補完しない。原本を変更せず隔離し、
  製品画面・送信・importへの流入を止める。既存利用者データの移行・削除実行は対象外。
- 旧版の未送信buildは同じmutationIdのpayloadを書き換えない。旧版を扱う
  互換送信経路と現行版の冪等記録の照合方針を別途実装し、応答不明時は保持する。
  一時情報の契約変更だけで旧版build移行やrollbackの完了とはしない。

## 承認後の受入検証

共通schemaの欠落・未知版・不正時刻・所有者不一致、終了後7日の直前/丁度/超過、
未終了30日境界、offline・時計後退・終了通知遅延、旧端末再送、importと終了/cleanupの
競合を試験する。期限拒否で時刻・revision・既存payloadを更新しないことを確認する。
SQLite単体と注入IDB試験に加え、D1統合と実IndexedDBのtransaction rollbackを
既存CIへ追加する。native sandboxで実行できない統合結果を成功とは記録しない。

## 必要な判断と残る境界

AGENTS.md は「公開API、DBスキーマ、認証方式の変更」は実行前確認を要求する。
共通domain契約への一時情報envelope追加と、それに伴う製品同期API・新規DDL・
端末保存形式の変更を追加承認の対象とする。承認まではこの変更を実装しない。
依存追加・外部操作・既存利用者データの移行/削除実行・共有Runner変更・公開・
本番構築・課金は本提案に含めない。

保護された切替/CDホストの接続、旧版未送信build移行/rollbackも引き続き未完了。
実OAuthとCloudflare実復旧はPCIEL-28に分離する既存方針を維持する。
本提案の承認だけでM03全体を完了とは判定しない。
