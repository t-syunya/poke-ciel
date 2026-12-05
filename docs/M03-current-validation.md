# M03 再試行の受入照合（2026-12-05）

2026-12-06の最新ローカル判定・今回の検証は [M03最終照合](M03-acceptance.md)。
本書の過去の未完了判定は当時の記録として保持し、現状は最終照合表を参照する。

## 今回の受入範囲と実環境ゲートの照合

P00-14 ADR-030の未確認媒体は**構築**ブロッカーであり、所有者の決定によりM03では構築しない。M03ローカル判定では、未確認媒体で一時APIとcronが有効にならないこと、承認済み保存面ごとに論理期限・隔離・再送拒否・復元拒否の実装と試験があることを照合する。媒体の7日物理消去を保証したとは表明しない。PCIEL-28とM10の実環境ゲートを保持する。M03-05のローカル実装に具体的な不足があれば、該当の保存面・入口・入力・期待値・実際を特定し、そのケースを実装して検証する。媒体が未選定であることだけを理由にローカル作業を再度停止しない。ホストの現行D1 6件・Chromium 43件・Terraform 3環境各11件に成功。新規送信結果不明の原本についての所有者判断も完了した。

12月6日ホスト検証。現行infra/product全体を一時コピーし、Terraform 1.13.5・Cloudflare provider 5.29.0を使用した。worker.tfのdatabase_maintenance条件式の偽分岐欠落を修正。backend無効でinit・validate成功。development/staging/productionの独立workspace各々でTF_VAR_environmentを一致させ、実際のterraform testをmock providerで実行して各11件、計33件が合格した。apply・Cloudflareリソース作成は行っていない。旧storage-only plan記録とは別の検証である。

## 2026-12-06 再試行: 製品ledgerの送信権transaction

取得済みorigin/mainは `aef161fbb415a516983bce379c81d7f631975a6b`。
AGENTS.md、README、ROADMAP、M03冒頭の所有者判断、M00/P00-14と差分を確認し、
既存変更を保持した。外部fetch・依存追加・利用者DB操作・共有Runner変更・
commit/push/PR・公開・課金は行っていない。

`scripts/sync/temporary-local.test.mjs` のledger試験でIDB注入adapterの
request成功イベントを発火し、製品 `TemporaryRejections.claimCreate` を直接検証した。
TemporaryLocal用fixtureの代替claim実装だけに依存しない検証である。
readyからunknownへのcommit失敗では原本が残り再取得できること、成功後は
再openしても自動/明示の双方で二重取得できないこと、欠落行・別対戦・未知statusを
取得できないことを確認する。400/404/409/410/422は自動取得を拒否し、明示再試行のみ
許可する。保存recordにpayloadはない。注入adapter単体と実IDB排他証明は区別する。
セルフレビューでcommit完了までclaimを返さないこと、rollback時のready維持、
unknownの再open拒否、既存close/abort試験の維持を照合した。
公開API・DDL・認証方式・製品設計は変更していない。

再現: `TMPDIR="$PWD/node_modules/.cache/m03-tmp" node --run check:sync` と
同TMPDIRの `make check`。最終はいずれも終了0。lint122ファイル、型検査、
Vitest86件、storage181件、sync208件、domain15件、master4件、HP5件、
infra8件、capacity4件、automation60件とbuildが成功した。
同期行99.09%、domain100%で90%ゲートを維持した。
ログ: `node_modules/.cache/m03-current-sync.log` と
`node_modules/.cache/m03-current-retry.log`。途中の書式指摘は手修正し再検証した。
D1統合・browserはnative UDS制限のため今回未実行、親の固定標準検証待ち。
nativeにTerraform CLIはないが、上記の新規ホスト検証記録（validate・3環境mock計33件）
を保持し、今回のnative実行成功とは扱わない。リモートCI・外部接続は行っていない。

M03-01〜08の既存成果物は保持する。M03-05のbackup分離・期限拒否・
終端権威/CAS清掃・応答不明create隔離も保持するが、全保存面の保持保証と媒体履歴の
未解決条件を本単体成功で完了に置き換えない。P00-14 ADR-030の媒体構成は
構築ブロッカーのまま。閉じた端末の物理消去をローカル合格条件に追加せず、
実環境試験はPCIEL-28とする所有者判断に従う。
媒体未確認の配信用一時API/cron有効化拒否と公開保留を維持する。M03全体は未完了。

## 2026-12-06 応答不明createの永続隔離

取得済みorigin/mainは `aef161fbb415a516983bce379c81d7f631975a6b`。
同refとの差分、AGENTS.md、README、M00/P00-14とM03冒頭の所有者判断を照合した。
既存変更とmain固有のM01/M02を保持し、外部fetch・依存追加・利用者DB操作・
共有Runner変更・commit/push/PR・公開・課金は行っていない。

`temporary-local.mjs` は既存の所有者別payload-free ledgerへ、enqueue前のreadyと
POST前のunknownを記録する。`TemporaryRejections.claimCreate` はreadwrite transactionで
ready/確定拒否からunknownへの変更を原子的に行い、同じ要求の二重取得を拒否する。
unknownはHTTP送信より先にcommitするため、
切断・再起動・不正ACK・503・ACK後の権威取得失敗でも原本を自動再送しない。
旧createでledgerがない場合も推測で送信しない。確定拒否は従来の拒否記録へ置換し、
既存の明示比較・採用経路を維持する。編集/終了の同一wire再送は変更しない。
隔離したcreateは比較やrefresh/readのpayload表示を拒否し、原本を保持する。
画面は送信前に検証済み新規JSON下書きを隠し、隔離と明示破棄の案内を表示する。
本人確認付き既存破棄tokenと原本CASを使い、他所有者のcreate破棄を拒否する。
API・DDL・認証・依存は追加変更していない。

単体は再接続/再open、旧create、ledger保存失敗、503/不正ACK、比較/読取拒否、
破棄transaction中断、別所有者、並行原本置換、権威照会後のcache/outbox変更・logoutを検査。
セルフレビューで、POST前の永続化順、payload非保存、要求全体のhash、logout、
表示直前の両store再照合、失敗時原本保持と編集/終了の再送維持を照合した。
既存実IDBの新規作成試験を隔離・再起動・明示破棄に更新し、
観測/推定の正常作成と推定編集の応答消失再送を分けた。
browser試験定義は追加実装の実行成功とは扱わない。

再現: workspace内TMPDIRで `make check`。終了0、lint122ファイル、型検査、
Vitest86件、storage181件、sync208件、domain15件、master4件、HP5件、infra8件、
capacity4件、automation60件とbuildが成功。domain/syncの90%行ゲートを維持。
ログ: `node_modules/.cache/m03-20261206-check.log`。
`node --run test:e2e -- --list` は43件/9ファイルを列挙しただけで実行していない。
実IDBの2接続による送信権取得の試験定義も含む。
D1/browserはnative UDS制限のため親の固定標準検証待ち。
Terraform CLI・リモートCI・実OAuth・実Cloudflare保持/復旧は今回未実行。

M03-01〜04/06〜08の既存成果物は保持し、M03-05の応答不明create隔離を追加した。
全受入の完了判定は行わない。媒体保持設計・3環境plan等のタスク固有の根拠を含む
全体照合は残る。閉じた端末の物理消去をローカル合格条件に追加せず、
実環境試験はPCIEL-28へ分離するM03冒頭の判断に従う。
媒体未確認の配信用一時API/cronの有効化拒否と公開保留は維持する。

## 今回の再照合: 実IndexedDBの期限清掃回帰試験

取得済み `refs/remotes/origin/main` は
`aef161fbb415a516983bce379c81d7f631975a6b`。
同refとの差分、AGENTS.md、README、ROADMAP、M00、P00-14と承認済み境界を確認した。
main固有のM01/M02は再実装せず、既存変更を保持した。外部fetch、依存追加、
実利用者データ操作、共有Runner変更、commit/push/PR、公開・課金は行っていない。

`tests/e2e/temporary-cache.spec.ts` の既存実IDB試験へ、edit/finishの期限清掃を追加した。
終了後7日の1ms前は要求なし、期限丁度では通常404だけで削除しないこと、
終端権威取得後もoutbox削除時にtransactionを中断するとenvelopes/outboxの両原本が
再接続後も一致すること、再試行で両方を削除し反復で要求しないことを検査する。
HTTPは合成応答であり、製品retireExpiredBattleと実IndexedDBを接続する試験定義。
今回、ブラウザ本体は実行しておらず、成功したとは扱わない。
セルフレビューで合成所有者ごとの隔離、プロトタイプ注入のfinallyでの復帰、
削除前後の両storeの照合、再送を認めない要求先と要求数の検査を確認した。
設計は既存architecture.mdの終端権威/CAS・原子的清掃から変更していない。

最終コードの `TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
lint122ファイル、型検査、Vitest86件、storage181件、sync206件、domain15件、
master4件、HP5件、infra8件、capacity4件、automation60件とbuildが成功した。
domain100%・sync99.06%で90%行ゲートを維持。
ログ: `node_modules/.cache/m03-retry-validation.log`。
同TMPDIRで `node --run test:e2e -- --list` は終了0、9ファイル42件を検出した。
列挙は実行成功の証拠ではない。追加ケースは既存必須CIのmake check-browserで実行する。
native UDS制限のためD1統合とbrowserは親の固定標準検証待ち。
Terraform CLI・リモートCI・実OAuth・外部復旧は今回実行していない。

現在の照合（下記の過去記録より優先）:

| 子タスク | 現存成果物と残条件 |
|---|---|
| M03-01 | domain契約・版付き一時envelope、正常/異常/境界試験と90%ゲート |
| M03-02 | React/Hono、AuthControls、招待承認制DB-session、所有者/停止検査。実OAuthはPCIEL-28 |
| M03-03 | 所有者別IDB/outbox、同一wire再送、revision/リース/競合解決。create終端衝突の明示採用も実装済み |
| M03-04 | 長期/独立一時DDL、CAS/batch、冪等記録、SQLite単体。D1統合の今回実行は親待ち |
| M03-05 | R2 backup/隔離復元、期限読取拒否と終端権威付き端末清掃あり。全保存面/offline・閉じた端末・旧形式/create・媒体履歴の保持保証は未完了 |
| M03-06 | infra/productの3環境構成、成果物照合、mock plan定義。今回Terraform CLI未実行 |
| M03-07 | manifest/SW、更新同意/lock/未同期保護、通常旧版往復の既存ホスト記録を保持。今回browser未実行 |
| M03-08 | 必須CI、固定head/成果物/承認ゲート、保護CDホスト入口と合成adapter試験。外部公開は保留 |

M03全体は未完了。P00-14 ADR-030が定めるTime Travelを含む媒体の7日物理消去と
offline/閉じた端末の全保存面保持保証を、オンライン時の論理清掃や合成試験で代替しない。
媒体構成・保持方式の未解決条件はM00/P00-11由来の構築ブロッカー。
配信用一時API/cronの有効化拒否を維持する。解消には要件を満たす媒体設計と
端末保持方式の確定、およびその方式に対応する実装・検証が必要である。
今回の試験追加や親の標準検証成功だけでM03完了とはしない。

## 再起動後の未開封キャッシュの清掃開始

取得済みrefs/remotes/origin/mainはaef161fbb415a516983bce379c81d7f631975a6b。
git statusと同refとの差分、README、AGENTS.md、M00/P00-14、承認済み変更境界を確認した。
main固有のM01/M02を再実装せず、既存変更を保持した。外部fetch/操作・依存追加・
利用者DB操作・共有Runner変更・commit/push/PR・公開・課金は行っていない。

SyncSession.tickは認証後・未同期0件で編集用一時storeがなければ、短命の保守接続を開く。
既存retireCachedによるキー列挙・終端権威/revision/CAS検査を利用し、自動再送しない。
成功/失敗/遅延openをfinallyで閉じ、世代変化後は清掃と要求・ready通知を拒否する。
401/403ではsessionを隠す。保守接続は編集用のtemporaryOpeningを占有しない。
開いている編集用storeの既存清掃経路を維持する。

scripts/sync/session.test.mjsに4件追加。再起動後の反復、編集接続/再送なし、
open失敗・清掃失敗後の回復とclose、未認証/停止/認証障害でopenなし、
open/要求前/応答待機中のlogout、401、重複tick抑止を検査する。
既存temporary-localの期限直前/丁度/超過・古いoutbox・原本CAS試験は維持する。
注入adapterによる単体であり、実IndexedDB媒体消去の証拠ではない。
セルフレビュー: 既存終端権威/CASの再利用、編集接続との分離、全await後の世代検査、
保守接続のclose、公開API/DDL/認証方式/依存の不変更を照合した。
設計はarchitecture.mdとM03-retention-validation.mdに反映した。
追加試験は既存check:syncと必須CIのmake check-browser経路で検出する。

再現: TMPDIRをworkspace内node_modules/.cache/m03-tmpに指定してmake check。
単独はnode --run check:sync。最終make checkは終了0、lint122ファイル、型検査、
Vitest86件、storage181件、sync206件、domain15件、master4件、HP5件、infra8件、
capacity4件、automation60件とbuildが成功。同期行99.06%、domain100%で90%ゲートを維持。
最終ログは同cache内m03-restart-check.log。Git/Makeのxcrun cache権限診断はあるが終了0。
初回の試験書式指摘は手修正した。D1/実browserはnative UDS制限で今回未実行。
Terraform CLI・リモートCI・外部接続も今回未実行。

M03-01〜04/06/07/08の既存成果物と過去ホスト記録を保持する。
M03-05のoffline/閉じた端末・旧形式/create・媒体履歴全体の保持保証は未完了。
実媒体消去は未確認、配信用一時APIの有効化拒否と本番公開保留は維持する。
実OAuth/実Cloudflare復旧はPCIEL-28。M03全体は未完了。

## 開いている一時storeの未同期0件時の清掃

取得済みorigin/mainはaef161fbb415a516983bce379c81d7f631975a6b。
同refとの差分、README、AGENTS.md、M00/P00-14、M03の承認済み境界を確認し、
既存変更を保持した。main固有のM01/M02を再実装せず、外部fetchや公開はしていない。

TemporaryLocal.retireCachedはキーだけを列挙し、既存retireExpiredBattleへ渡す。
SyncSession.tickは認証確認後、未同期0件でも開いているstoreに対して実行する。
flushPendingは呼ばず、別タブで新規に作られた要求も再送しない。
正常な繰返し、期限直前/丁度、offline/401時の原本保持、失敗後の回復、
処理中の重複tick抑止、logout後のready抑止を計3件の追加試験で検査する。
セルフレビューでは既存の終端権威/CASの再利用、generation検査、
認証・公開API・DDL・依存の不変更を確認した。設計はarchitecture.mdに反映。

再現: TMPDIRをworkspace内node_modules/.cache/m03-tmpにしてmake check。
単独はnode --run check:sync。最終make checkは終了0、lint122ファイル、型検査、
Vitest86件、storage181件、sync202件、domain15件、master4件、HP5件、infra8件、
capacity4件、automation60件とbuildが成功。同期行99.05%、domain100%で90%ゲートを維持。
最終結果は同cache内m03-cache-check.logに保存した。
初回の書式指摘は手修正した。D1/実browser、Terraform CLI、リモートCIは今回未実行。
既存CIのcheck:sync検出経路を利用し、共有Runnerは変更していない。

未開封storeは今回も自動で開かない。再起動、offline/閉じた端末、旧形式/create、
媒体履歴の全保持保証は未完了。実媒体消去は未確認、本番有効化・公開・課金は保留。
実OAuth/Cloudflare復旧は既存PCIEL-28分離を維持する。M03全体は未完了。

## 端末原本の権威確認付き期限処理

成果物・保存面の対応表・正常/異常/境界・セルフレビュー・残条件は
[M03端末保持](M03-retention-validation.md) を参照。
`temporary-local.mjs` にサーバー終端情報と原本CASによるenvelopes/outboxの
原子的清掃を追加し、既存flushPendingへ接続した。新規API/DDL/依存は追加していない。
対象の5試験を追加し、内部期限の直前/丁度/超過と古いoutboxの再出現も検査した。

最終コードで `TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
lint122ファイル、型検査、Vitest86件、storage181件、sync199件、domain15件、
master4件、HP5件、infra8件、capacity4件、automation60件、buildと差分検査が成功。
同期行カバレッジ99.04%、domain100%、両90%ゲートは維持した。
ログ: `node_modules/.cache/m03-retire-check.log`。
初回のimport順序/書式指摘は手修正した。未同期0件でも開いたstoreを再送する試行は
既存session試験を待機させたため取り消し、最終の全単体で再検証した。
未同期0件のcache清掃開始は未実装として残す。成功した検証で代替しない。
Git/Makeのxcrun cache権限診断はあるが終了0。D1統合・実browserはUDS制限のため
今回未実行。Terraform CLI・リモートCI・外部接続も今回未実行。

取得済みmainは `aef161fbb415a516983bce379c81d7f631975a6b`。
main固有のM01/M02は再実装せず、既存変更を保持した。fetch・依存追加・外部操作・
実利用者データ操作・共有Runner変更・公開・課金は行っていない。
M03-05の全保存面/offline・閉じた端末/旧形式/createの保持保証、媒体履歴は未完了。
M03全体は未完了。実OAuth/実Cloudflare復旧のPCIEL-28分離と本番有効化保留を維持する。

## 保護されたCDホスト入口のローカル接続

`scripts/deploy/host.mjs` の `createProtectedDeploymentHost` はホスト起動時の
信頼済み設定としてstaging directory・保護機構のacquire・GitHub読取transportを固定する。
返す入口はenvironment/sha/runIdだけを受理し、呼出者のevidence・artifact・adapterを拒否する。
acquireの権限はgranted=trueと環境/SHA/run IDの完全一致を要求する。
ホスト側の権限から承認/受入記録・成果物読取・plan/applyを取得し、実際の
`publishTerraformRelease` へ接続する。既存のhash照合、ディスクstaging、
保存plan作成後の承認再取得、CI attempt/main再照合、同じplanの適用を通る。
要求を固定し、同じ環境の入口をlease解放完了まで直列化する。
失敗時もlease解放を試み、適用と解放の両失敗はAggregateErrorで保持する。
解放成功には明示trueを要求し、応答不明のapplyを自動再試行/rollbackしない。

信頼境界: acquireはホスト側の環境保護と分散排他を実装し、readEvidenceは認証済みの
承認/受入記録を読む必要がある。applyはleaseの有効性を原子的に確認して保存planだけを
適用する契約である。この信頼済み実装を依頼本文や任意JSONから生成しない。
repoには外部transportの既定値、credentials、CLI呼出し、稼働中の公開入口を追加しない。
したがってローカル入口の接続と、本番の保護機構設定・外部公開は区別する。

`scripts/deploy/evidence.test.mjs` のローカル統合試験は、3環境で実stagingした
Worker/hash/tfvarsと保存planの同一性、最後のmain照合後のdispatchを確認する。
不正要求、adapter注入、権限の欠落/異環境/異SHA/異run、承認撤回、成果物差替え、
適用時のlease失効、解放中の二重要求、適用/解放の両失敗、解放ACK欠落、
要求変更とacquire失敗後の回復を検査する。plan/applyは合成adapterであり、
Terraform CLIや外部リソースを実行しない。既存check:automation/必須CIへ接続済み。

セルフレビューで信頼済み設定と呼出入力の分離、await前の要求/能力固定、
権限再照合と最終main読取の順序、保存plan同一性、lease解放までの直列化を確認した。
同一プロセスのSetは分散保護の代替ではなく、実ホストの設定確認は未実施である。
M03-08の「ローカル入口が未接続」は本実装で更新する。下記の過去記録とは区別する。
本番接続・公開は保留し、M03-05の全保存面/offline期限処理・媒体履歴は引き続き未完了。
M03全体は未完了。実媒体消去未確認・実OAuth/実Cloudflare復旧のPCIEL-28分離を維持する。
最終コードで `TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
lint122ファイル、型検査、Vitest86件、storage181件、sync194件、domain15件、
master4件、HP5件、infra8件、capacity4件、automation60件、domain/syncの
90%行カバレッジゲート、buildと差分検査が成功した。
ログは `node_modules/.cache/m03-final-check.log`。ホスト入口の追加7試験は
automation60件に含まれる。単独再現はworkspace内TMPDIRを指定した
`node --test scripts/deploy/evidence.test.mjs`。D1統合/実browserは今回未実行。

## 配信用入口での未確認媒体の有効化拒否

取得済み `refs/remotes/origin/main` は `aef161fbb415a516983bce379c81d7f631975a6b`。
AGENTS.md、README、M00/P00-14、ROADMAP、承認済み変更境界と同refとの差分を確認した。
main側のM01/M02追加を再実装せず、既存変更を保持した。fetch、依存追加、
外部操作、既存利用者データ操作、公開、本番構築、課金は行っていない。

M03-05: `apps/api/src/worker.mjs` のdefault exportを `createDeploymentWorker` に接続した。
生成設定が一時bindingを出さないだけでは、手動binding追加による有効化を防げなかった。
配信用入口は `/api/temporary` と配下の全methodを503/no-store/retryable=falseで拒否し、
認証やDBに触れない。媒体確認を称する環境変数では解除できない。
配信Workerのcronは明示した長期backupだけを既存の保守停止・policy検査へ渡し、
一時cleanup・不明/欠落trigger・両用途の同一cronをstorageアクセス前に拒否する。
物理消去を保証するadapterがない現状では、この配信境界を解除しない。

ローカル `createApi` / `createWorker` は保持する。一時cleanupのSQLite試験は
明示的なローカルfactoryを使い、正常・期限境界・CAS・障害の検査内容を維持した。
`scripts/database/resources.test.mjs` はdefault exportと注入factoryの双方で
全method・import/sync/retirement・不正cron・有効化を称する環境変数を検査する。
DB getterとAPI factoryでアクセスなしを確認し、長期API・Assets・backup保守停止の
委譲も確認する。実媒体の消去成功や、全保存面の期限消去の証拠とは扱わない。

再現: `node --experimental-strip-types --test scripts/database/resources.test.mjs`
は26件成功。`TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
ログは `node_modules/.cache/m03-media-unit.log` と `m03-media-check.log`。
初回の書式指摘を手修正し、一時cleanup試験をローカルfactoryへ明示接続した後に
全体を再検証した。ホスト入口追加後の最終差分も上節のmake checkで成功した。
セルフレビューで配信用defaultの接続、API prefix境界、設定による解除の不在、
cleanupと長期backupの分離、既存SQLite試験の検査維持を照合した。
設計はarchitecture.mdへ反映し、新規試験は既存check:storage/必須CIで検出する。

M03-01共通契約、02 React/Hono・認証、03同期、04 D1、06 Terraformの現存成果物は
M03.mdの子タスク表を参照。M03-07通常往復は下記のホスト確認記録を保持する。
M03-05の全保存面/offline期限処理・媒体履歴、M03-08の保護されたCDホスト接続は
未完了であり、M03全体を完了とはしない。D1統合・browserはnative UDS制限のため
今回未実行。Terraform CLI・リモートCIも今回未実行。実OAuth/実Cloudflare復旧は
PCIEL-28の既存方針を維持し、実媒体の物理消去は未確認、本番有効化は保留する。

## 今回の更新確認中の復帰通知保持

取得済み `refs/remotes/origin/main` は `aef161fbb415a516983bce379c81d7f631975a6b`。
AGENTS.md、README、M00/P00-14、M03の受入表と同refとの差分を照合した。
main固有のM01/M02は再実装せず、既存変更を保持した。追加fetch・依存追加・
外部操作・既存利用者データ操作・共有Runner変更・公開・課金は行っていない。

`apps/web/src/shellUpdates.ts` は確認中のonline/visibility通知を一回の保留確認へ
まとめる。進行中の確認が失敗しても、その間の再接続を失わない。直列に実行し、
完了時のoffline・非表示・停止で保留確認を抑止する。イベントなしの失敗だけでは
再試行しない。更新同意、対戦/outbox/他タブの適用条件は維持する。
`shellUpdates.test.ts` に成功時の通知集約と完了時の4状態の回帰試験を追加し、
既存の失敗試験も再接続イベント後の自動再確認を検査するよう更新した。

単体8件成功。最終コードで
`TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
lint121ファイル、型検査、Vitest86件、各Node単体・カバレッジゲート・buildが成功。
ログは `node_modules/.cache/m03-pending-discovery-check.log`。
初回の書式指摘を手修正して全体を再実行した。セルフレビューで通知の集約、
並列実行の防止、停止後の遅延完了、無通知時の失敗ループ防止を確認した。
設計をarchitecture.mdへ反映し、既存必須CIの単体検出経路を維持した。

子タスクの現存成果物はM03.mdの受入表を参照。下記のホスト確認済みPWA往復は
保持する。本変更のブラウザ・D1統合、Terraform CLI、リモートCIは今回未実行。
M03-05の全保存面/offline期限管理・媒体履歴とM03-08の保護されたCDホスト接続が
未完了であり、M03全体は未完了。実OAuth/実Cloudflare復旧はPCIEL-28の既存方針、
実媒体の物理消去未確認・本番有効化保留も維持する。

## 今回の起動済み待機Worker監視

取得済み `refs/remotes/origin/main` は `aef161fbb415a516983bce379c81d7f631975a6b`。
README、AGENTS.md、M00、P00-14、承認済み変更境界と差分を確認し、既存変更を保持した。
mainのM01/M02は再実装していない。外部操作・依存追加・公開は行っていない。

`apps/web/src/shellUpdates.ts` はinstallingに加えてwaitingのstatechangeも監視する。
installerなしで再起動しても待機版の消失を画面へ通知する。イベントごとに現在の
Worker集合を再取得し、置換されたWorkerの監視を解除する。同一Workerの二重監視と
停止後の通知を防ぐ。更新同意や実行lockの条件は変更しない。
`shellUpdates.test.ts` に置換・消失・停止と重複の2件を追加した。
`tests/e2e/pwa-discovery.spec.ts` にinstallerなしの待機版消失の回帰試験を追加し、
既存ブラウザ用Worker代替も実API同様EventTargetにした。ブラウザ試験は今回未実行。

個別単体は `TMPDIR="$PWD/node_modules/.cache/m03-tmp" node --run test -- apps/web/src/shellUpdates.test.ts`
で7件成功。最終コードで `TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
lint121ファイル、型検査、Vitest85件、storage179件、sync194件、domain15件、
master4件、HP5件、infra8件、capacity4件、automation53件、カバレッジゲート、buildと
差分検査が成功した。ログは `node_modules/.cache/m03-retry-check.log`。
追加ブラウザ試験の初回書式指摘を手修正して全体を再実行した。
TMPDIRなしの個別試験は権限制限で起動できず、上記の書込可能なTMPDIRで再実行した。
セルフレビューではinstallingからwaitingへの移動、旧Workerの遅延通知、監視解除を照合した。
設計をarchitecture.mdへ反映した。実ブラウザ・D1統合・Terraform CLI・リモートCIは
今回未実行であり、単体成功で代替しない。
下記17:24のホストによる通常PWA往復の確認記録を保持する。本修正のブラウザ試験とは
区別する。M03-05の全保存面/offline期限管理と媒体履歴、M03-08の保護されたCDホスト接続
は残件であり、M03全体は未完了。実OAuth・実Cloudflare復旧はPCIEL-28の方針を維持する。

17:24 修正後のホスト実証でPWAの通常往復を確認した。未同期0件・単一タブで同意すると同じタブが実旧版に切替わり、旧版から再オープンで現行へ復帰した。複数タブ時は拒否し、2枚目を閉じると同意が成功した。未同期1件の適用ボタンは無効で、タブを閉じ旧版を開いても同一IndexedDBのstate/outboxは全項目一致。現行復帰後は同じmutation IDとpayloadを再送した。バイパスなし、同一localhost/実Chromium、APIはローカル模擬。M03-07の通常往復とそのデータ保護はホスト確認済み。残条件はM03-05と08を優先する。

M03の判定範囲（所有者承認済み）：実OAuth・実Cloudflare復旧はPCIEL-28へ分離し、M03はローカル検証で判定する。媒体履歴については、一時payloadの長期バックアップ混入防止、期限切れの再送・import・復元拒否、物理消去を担保できない実媒体の有効化拒否をローカル試験で示す。実媒体上の物理消去は未確認と明記し、確認前の本番有効化は保留する。CDも保護された入口と拒否・許可経路をローカルで試験し、本番配信は行わない。

ホストで実旧版と現行版を同一localhost上で通常の発見・全タブ閉鎖・再オープンにより往復できた（バイパスなし）。旧画面でIndexedDBのstate/outboxは全項目一致し、現行復帰で同じmutation IDが再送された。未同期1件なら更新ボタンは無効。残る実障害は未同期0件・単一タブでの同意適用。SWのclients.matchAllは1件でevent.source.idと一致、排他Web Lockも存在したがheld.clientIdとServiceWorker Client.idは異なる名前空間で別値だった。等値を必須にして常にactivation-blockedになる。要求元・排他ロック・他タブ保護を維持する修正と実Chromium試験を下記で追加した。ブラウザでの修正後の検証は未実行。

## 今回のPWA更新ロック所有確認の修正

取得済み refs/remotes/origin/main は aef161fbb415a516983bce379c81d7f631975a6b。
同refとの差分とREADME・AGENTS.md・M00依存、承認済み変更境界を確認した。
mainのM01/M02を再実装せず、既存変更を保持した。追加fetch・依存追加・
外部操作・利用者データ操作・共有Runner変更・公開・課金は行っていない。

apps/web/src/shellGate.ts は排他実行lockの取得後、試行ごとのUUIDを持つ
所有確認lockを同じページで取得する。ConnectionStatus.tsx はその名前を
待機Workerへ送る。vite.config.ts の生成Workerは、二つのlockのclientIdを
Web Locksの名前空間内で比較する。ServiceWorker Client.idとの直接比較を廃止し、
要求元が唯一のwindowである検査は維持する。失敗時は所有確認lockと排他lockを
解放して共有lockへ戻し、結果不明時は両lockと私的画面停止を維持する。
この仕組みは同一originの協調する製品コードを前提とし、同一originの悪意ある
スクリプトに対する認証境界ではない。旧shellの文字列だけの要求では強制更新しない。

scripts/pwa/shell.test.mjs の生成Worker試験は、SWとは異なるclientIdでの
成功、別所有者・共有lock・欠落・不正な所有確認・複数windowを検査する。
apps/web/src/shellGate.test.ts は実Node Web Locksで同一所有者・解放・
次試行のUUID変更を検査する。tests/e2e/pwa-discovery.spec.ts に実Workerを
待機させて同意適用するChromium試験を追加した。これは今回未実行であり、
旧版往復やrollback全体の成功証拠ではない。既存必須CIの検出経路に含まれる。

再現: TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check は終了0。
lint121ファイル、型検査、Vitest83件、storage179件、sync194件、domain15件、
master4件、HP5件、infra8件、capacity4件、automation53件、
カバレッジゲート・build・差分検査が成功した。
ログ: node_modules/.cache/m03-owner-check.log。
セルフレビューでは異なるID名前空間、lock取得失敗時の回復、明示拒否と
結果不明の区別、対戦・outbox・他タブの既存保護を確認した。
architecture.mdへ設計を反映した。

M03-01〜04/06の既存成果物を保持する。M03-05の全保存面/offline期限管理と
媒体履歴、M03-07の通常更新経路の旧build往復・旧版UIの同意とoutbox保護、
M03-08の保護されたCDホスト接続は残件。M03全体は未完了。
ブラウザ・D1統合はnative UDS/待受け制限により今回未実行。
Terraform CLI・リモートCIも未実行。実OAuth・実Cloudflare復旧は既存の
PCIEL-28分離方針を維持する。親の標準検証成功で残実装の完了を代替しない。

## 今回の旧版shellのディスク組立

取得済み `refs/remotes/origin/main` は今回 `aef161fbb415a516983bce379c81d7f631975a6b`
へ更新されている。`git status --short` と同refとの差分を確認し、既存変更を保持した。
以前の6ddaa7c2との照合は下記の過去記録である。mainのM02コードは再実装せず、
ROADMAPにmainのM02参照と所有者決定を保持した。追加fetchは行っていない。
M00、README、AGENTS.mdと二つの承認済み変更境界を再確認した。

`scripts/pwa/stage-legacy-shell.mjs` は信頼済み・不変の公開archiveを読み、
既存 `prepareLegacyShell` の結果を新規outputへ保存する。配信・外部操作は行わない。
原本は変更せず、既存outputを拒否する。入力内への出力、symlink、特殊ファイル、
private export等を拒否する。I/O失敗時は途中のoutputを残し、成功応答前に配信しない。
archiveやoutputを他プロセスが変更しないローカル組立を前提とする。

再現（親ディレクトリは事前に存在し、NEW_OUTPUTは未作成であること）:
`node --experimental-strip-types scripts/pwa/stage-legacy-shell.mjs ARCHIVE NEW_OUTPUT`。
ARCHIVEはindex.htmlとassetsのみの信頼済み旧build。HTML/JS自体の安全性審査は行わない。
このCLIを既存公開adapterや外部ホストへ自動接続しない。

正常・既存出力・不正入力・リンク・入力/出力重複・CLI引数と失敗秘匿を追加試験した。
`node --experimental-strip-types --test scripts/pwa/legacy-shell.test.mjs` は6件成功。
既存 `check:storage` / 必須CIの対象に含まれる。
最終コードで `TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
lint121ファイル、型検査、Vitest82件、storage178件、sync194件、domain15件、
master4件、HP5件、infra8件、capacity4件、automation53件、カバレッジゲートと
buildが成功した。ログ: `node_modules/.cache/m03-stage-check.log`。
初回の書式指摘を手修正し、全体検証を再実行した。
セルフレビューでは書込先の排他的作成、原本保持、失敗時に成功を返さないことを照合した。
architecture.mdへ組立の責務と制限を追記した。

M03-01共通契約、02 React/Hono・認証、03同期、04 D1、06 Terraformの既存成果物を保持。
M03-05の全保存面/offline期限処理と媒体履歴、07の通常更新での旧build往復・
旧版UIの更新同意とoutbox保護、08の保護されたCDホスト接続は未完了である。
今回のディスク組立だけではM03-07またはM03全体を完了にしない。
ブラウザ/D1統合はnativeのUDS/待受け制限により今回未実行。
Terraform CLI・リモートCIも今回未実行。実OAuth・実Cloudflare復旧はPCIEL-28の
既存方針を維持する。依存追加、既存利用者データの操作、共有Runner変更、
commit/push/PR/公開/デプロイ/課金は行っていない。

## 今回の旧版公開shellのローカル組立

取得済み `refs/remotes/origin/main` は
`6ddaa7c29e59ac168fcc458ac48fc9a1adcdeedd`。AGENTS.md、README、ROADMAP、
M00依存と承認済み変更境界を確認し、既存変更を保持した。
mainのM01固有差分は再実装していない。追加fetch、依存追加、外部操作、
利用者データ操作、共有Runner変更、commit/push/PR/公開/課金は行っていない。

`scripts/pwa/legacy-shell.mjs` の `prepareLegacyShell(files)` は、
旧版の `index.html` と `assets/` のバイト列Mapから、別の公開成果物Mapを作る。
旧版HTML/assetは変更せず、現行生成器のSWと公開manifest/iconを付ける。
SWのない旧distをそのまま配信して現行SWを残す問題に対する組立処理である。
現行の同意・Web Locks・複数タブ・前版cache保持方針を共有する。
API/private export、既存SW、source map、上位パス、空assetを拒否する。
入出力のバイト列はコピーし、archiveの上書き・端末DB操作・外部配信を行わない。

再現: `node --experimental-strip-types --test scripts/pwa/legacy-shell.test.mjs`。
3件成功。生成SWのinstallをVMで実行し、旧版HTML/JSと必要な全公開assetが
存在すること、入力不変性、コピー分離、順序に依存しない版識別、HTML/JS/パス変更での
版変更、不正入力拒否を確認した。既存 `check:storage` に追加し必須CIへ接続した。
`TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は書式手修正後に終了0。
ログ: `node_modules/.cache/m03-legacy-shell-check.log`。
これはVM/単体検証であり、実ブラウザ更新の成功証拠ではない。

セルフレビュー: 旧アーカイブは信頼済み公開buildを前提とし、任意HTML/JSの安全性を
検証する処理ではない。組立結果の永続staging/配信adapterと実旧build往復の
ブラウザ試験はまだ接続していない。旧版UIの更新同意・outbox保護を保証しない。
API・DDL・認証・端末DB版は変更しない。設計をarchitecture.mdへ追記した。

M03-01〜04/06の既存成果物と未実行のD1/ブラウザ検証を保持する。
M03-05の全保存面/offline期限処理と媒体履歴、M03-07の通常更新経路による旧版往復、
M03-08の保護されたCDホスト接続は未完了である。
今回の組立関数と単体成功だけでは、M03全体を完了とは判定しない。
今回のD1統合・ブラウザはnative UDS/待受け制限のため親の標準検証待ち。
Terraform CLI、リモートCIは今回未実行。実OAuth・実Cloudflare復旧はPCIEL-28に従う。

通常経路のPWA rollbackについて：保存済み旧版（6ddaa7c2）のdistにはindex.htmlとassetsのみがありsw.jsが存在しない。通常更新で現行SWが残ることを以前のホスト照合で再現した。旧版成果物を通常の更新手順で配信できるローカルの実装と試験を優先する。保持中のoutbox・更新承認・複数タブ保護を維持し、DevToolsバイパスを成功扱いしない。

## 今回の公開準備後の承認再確認

既存変更を保持して取得済み `refs/remotes/origin/main`
`6ddaa7c29e59ac168fcc458ac48fc9a1adcdeedd` と比較した。
main側のM01固有実装は再実装していない。AGENTS.md、README、ROADMAP、
M00と承認済み二つの変更境界を確認した。追加fetch、依存追加、外部操作、
既存データ操作、共有Runner変更、commit/push/PR/公開/課金は行っていない。

`scripts/deploy/publish.mjs` は成果物取得・任意の準備処理の完了後に、
信頼済みadapterから承認・検証記録を再取得する。初回の承認snapshotだけで
時間のかかるplan後に進まない。承認撤回・別SHA/環境・検証失敗・成果物hash変更・
再取得失敗なら最終CI照合とpublish/applyを呼ばない。
準備adapter省略時も再取得し、失敗時には環境のローカルlockを解放する。
最終main読取とdispatchの間に追加の非同期処理は置かない。

`scripts/deploy/evidence.test.mjs` に4件を追加した。承認/検証/成果物の6種の変更、
取得失敗後の再試行、準備adapterなしの成果物取得中撤回、
development/staging/productionの保存plan作成中撤回を検査する。
注入adapterによる単体試験であり、外部CIやTerraform applyの実行証拠ではない。
正常系の既存公開試験も再実行した。

再現: `TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
lint118ファイル、型検査、Vitest82件、storage172件、sync194件、domain15件、
master4件、HP5件、infra8件、capacity4件、automation53件、
domain/syncの90%カバレッジゲート、buildが成功した。
ログは `node_modules/.cache/m03-approval-check.log`。`git diff --check` も終了0。
初回の追加テスト書式指摘は手修正し、全体検証を再実行した。
今回D1統合・ブラウザはnativeのUDS/待受け制限により未実行で親の標準検証待ち。
Terraform CLI・リモートCI・実OAuth・実復旧は今回実行していない。

セルフレビュー: 公開API、DDL、認証方式、端末DB版、依存を変更しない。
再取得した記録と成果物はsnapshot化する。再確認後の失効に対する原子的な検査、
分散排他、保護された環境への接続は引き続きホストの責務であり未実装。
本修正で保護されたCD接続を完了したとは扱わない。設計をarchitecture.mdへ反映した。

| 子タスク | 今回終了時の受入照合 |
|---|---|
| M03-01 共通契約 | 既存契約と承認済みenvelopeを維持。domain15件と型検査成功 |
| M03-02 React/Hono・認証 | 既存API/DB-session/所有者検査を維持。Vitest/SQLite単体成功、D1統合は親待ち |
| M03-03 同期 | 既存冪等同期・競合・明示撤回を維持。sync194件成功、実IndexedDBは親待ち |
| M03-04 D1 | 既存DDL/CAS/batchを維持。storage単体成功、D1統合は親待ち |
| M03-05 R2・保持/復元 | backup/隔離復元の既存単体成功。全保存面/offline期限管理と媒体履歴は未完了 |
| M03-06 Terraform | 既存3環境定義とinfra8件成功。CLIは今回未実行、実構築・課金なし |
| M03-07 PWA | 既存更新同意・lockと単体成功。通常更新経路の旧build往復/rollbackは未完了 |
| M03-08 CI/CD | 今回の再確認と4件の回帰試験を必須CI内のcheck:automationへ接続。保護されたCDホスト接続は未完了 |

M03全体は未完了。M03-05/07/08の残実装を標準検証の成功や過去のホスト記録で
代替しない。実OAuth・実Cloudflare復旧は既存方針どおりPCIEL-28で扱う。
以下は以前の検証記録であり、今回の実行結果とは区別する。

## 今回の期限切れ・墓標との作成競合の明示採用

取得済み `refs/remotes/origin/main` は
`6ddaa7c29e59ac168fcc458ac48fc9a1adcdeedd`。差分を照合し、main側のM01を
再実装せず既存変更を保持した。README、AGENTS.md、ROADMAP、M00と二つの承認済み
変更境界に従った。追加fetch・依存導入・外部操作・利用者データ操作・公開はしていない。

M03-03の作成競合について、所有者限定の
`GET /api/temporary/:battleId/retirement` を追加した。
`TemporaryBattles.readRetirement` はpayloadをSELECTせず、所有者・revision・
保持時刻を検査し、期限到達または墓標のある行だけをmetadataで返す。
存続中・不明・他所有者は404。通常の一時情報GETの404契約は変更しない。
独立一時DBを要求し、承認済み認証・no-store・異常時の秘匿を既存middlewareで適用する。
DDL・端末DB版・依存は変更しない。

`TemporaryLocal.prepareRetiredCreate` は原要求の正確な再送で409拒否を確認し、
終了metadataを取得する。拒否台帳・通常の404・応答不明だけでは確認tokenを発行しない。
`DiscardTemporaryPending.tsx` の「作成競合の期限・墓標を確認」から明示確認し、
`discardPending` がサーバーmetadata・原要求hash・cacheの再照合後、cacheとoutboxを
同じtransactionで取り除く。サーバーに対する削除・置換・期限更新は行わない。
tokenはpayloadを保持しない。所有者不一致・未知版・新しいcacheは保持する。
通常の「保留要求の破棄」は引き続きcacheを変更しない。

正常・期限直前/丁度・墓標・所有者/承認/独立binding・不正metadata・応答不明・
原要求変更・cache変更・取消し・close・期限到達・transaction abortを単体検証に追加した。
`tests/e2e/temporary-retirement.spec.ts` は製品UIと実IndexedDBの二種類の終了状態、
確認後のrevision変更での原本保持、再確認後の撤回を検査する。
この追加ブラウザ試験はnativeのUDS/待受け制限により未実行。
ローカルTMPDIR指定の `playwright test --list tests/e2e/temporary-retirement.spec.ts` は
2件の検出に成功した。これはブラウザ実行の成功ではない。

再現: `TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check`。
最終実行は終了0。lint118ファイル、型検査、Vitest82件、storage172件、sync194件、
domain15件、master4件、HP5件、infra8件、capacity4件、automation49件、buildが成功した。
sync行カバレッジ99.00%、domain100%で両90%ゲートに合格した。
`git diff --check` も終了0。ログは `node_modules/.cache/m03-retirement-check.log`。
これはSQLite・注入adapterの単体検証であり、実D1/IndexedDBの成功証拠ではない。
ブラウザとD1統合は親の標準検証待ち。Terraform CLI・リモートCIは今回未実行。
実OAuth・実Cloudflare復旧は既存方針どおりPCIEL-28で扱う。

セルフレビュー: 比較画面へ期限切れpayloadを戻さず、正確な拒否と終了状態を別々に
確認する。変更後に追加のmutationIdを作らず、既存の対戦を上書きしない。
端末からの撤回は明示操作時だけであり、履歴媒体の物理消去や分散transactionは保証しない。
GET後のサーバー変更との分散排他は保証しない。サーバーの既存createは同じIDの行や墓標を
置き換えず、importも既存権威CASを必要とする。

| 子タスク | 現在の受入照合 |
|---|---|
| M03-01 共通契約 | 承認済みenvelopeと既存契約を利用。domain単体・型検査に接続 |
| M03-02 React/Hono・認証 | 製品APIの認証と所有者検査を新経路にも適用。単体検証追加 |
| M03-03 同期 | 作成拒否と終了metadataに基づく明示撤回を実装。追加実IDB試験は親待ち |
| M03-04 D1 | 新経路はmetadataのみSELECT。SQLite境界/異常試験追加。D1統合は親待ち |
| M03-05 R2・保持/復元 | 既存成果物を保持。全保存面/offline期限管理と媒体履歴は未完了 |
| M03-06 Terraform | 既存3環境構成と単体試験を保持。今回はCLI未実行、実構築・課金は対象外 |
| M03-07 PWA | 既存更新同意・実行lockを保持。通常更新経路の旧build往復/rollbackは未完了 |
| M03-08 CI/CD | 新単体/E2Eは既存必須CIの検出対象。保護されたCDホスト接続は未完了 |

M03全体は未完了。上記の未実装を親の標準検証や過去のホスト記録で代替しない。
以下は以前の照合であり、今回変更した作成競合の状態は本節を優先する。

## 今回の競合置換transactionの権威再検査

既存変更を保持し、取得済み `refs/remotes/origin/main`
`6ddaa7c29e59ac168fcc458ac48fc9a1adcdeedd` と比較した。
main固有のM01は再実装していない。AGENTS.md、README、ROADMAP、
M00依存と承認済み変更境界を確認した。追加fetch・依存追加・外部操作・
既存利用者データ操作・共有Runner変更・公開は行っていない。

`TemporaryLocal.resolveConflict` は置換要求を保存するtransaction内で
cacheも読み、所有者・対戦ID・版・墓標・revisionとpayloadを検査する。
比較後に別接続が保存した墓標や新版を無視して新しいmutationIdを生成・送信する
経路を閉じた。検査失敗はtransactionをabortし、元要求とcacheを保持する。
最終cache読取でも比較取消し・close・書込期限を再検査する。
API・DDL・認証方式・端末DB版の変更はない。

`scripts/sync/temporary-local.test.mjs` にedit/finish各8種類のcache照合と、
最終読取中の取消し・close・期限到達各2種類を追加した。
対象単体86件成功。これは注入adapter検証であり実IndexedDBの証拠ではない。
再現: `node --experimental-strip-types --test scripts/sync/temporary-local.test.mjs`。
ログは `node_modules/.cache/m03-replacement-unit.log`。

最終差分で `TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
lint117ファイル、型検査、Vitest82件、storage170件、sync189件、domain15件、
master4件、HP5件、infra8件、capacity4件、automation49件、
domain/syncの90%カバレッジゲート、buildが成功した。
`git diff --check` も終了0。ログは `node_modules/.cache/m03-replacement-check.log`。
初回の書式指摘と文書末尾の空行を手修正して全体検証を再実行した。
Git/Makeのxcrunキャッシュ権限診断はあるが、上記検証は終了0だった。

セルフレビュー: cache検査と要求置換を同じtransactionで行い、検査失敗時には
追加POSTを行わず原要求を保持する。commit後の別接続変更や分散排他は保証しない。
M03-01〜08の下記照合と残件を維持する。期限切れ/墓標とのcreate競合の権威採用、
全保存面/offline期限管理と媒体履歴、通常更新経路の旧build往復/rollback、
保護されたCDホスト接続は未完了であり、M03全体は未完了。
実OAuth・実Cloudflare復旧は既存方針どおりPCIEL-28へ分離する。
今回D1統合・ブラウザ・Terraform CLI・リモートCIは未実行。

16:43 ホスト検証の更新：拒否後の未同期件数・警告の維持、作成失敗後の比較・再送、キャッシュfixtureと観測セレクターを修正した。CI=true make check-browserが成功し、実Chromium全35件が合格（再現した10件を含む）。D1/R2ローカル統合6件合格。以下の検証記録中の9件・10件のブラウザ失敗は解消した。次は期限・復旧・CDの残る実装へ進む。

## 今回の競合比較と端末キャッシュの再照合

取得済み `refs/remotes/origin/main`
`6ddaa7c29e59ac168fcc458ac48fc9a1adcdeedd` と差分を確認した。
既存変更を保持し、main固有のM01は再実装していない。README、AGENTS.md、
ROADMAP、M00依存、M03の受入表と二つの承認済み変更境界を確認した。
追加fetch・依存追加・外部操作・利用者データ操作・共有Runner変更・公開は行っていない。

M03-03: `TemporaryLocal.compareConflict` は比較開始時のcacheを保持し、
拒否要求とサーバー版のhash計算後、cache/outboxを同じ読取transactionで照合する。
別接続の更新・除去、既存の墓標・未知版・所有者/対戦ID不一致・GETより新しいrevision・
同revision異payloadを検出すると比較tokenを発行しない。読取commit後にも期限、
接続close、比較取消しを検査する。要求・cache・サーバー原本を変更せず、
拒否された要求の正確な再送による比較証明を維持する。

`scripts/sync/temporary-local.test.mjs` は既存cacheの正常/異常24組、
hash待機中の4種の変更、最終読取の期限/close/commit失敗/取消しを追加した。
対象単体84件成功。注入adapterの検証であり、実IndexedDB検証とは区別する。
`tests/e2e/temporary-comparison-cache.spec.ts` は製品UIと別の実IDB接続で、
競合GET待機中の墓標・未知版・新版を検査する3件を追加した。
この追加ブラウザ試験はnativeのUDS/待受け制限のため未実行。
既存のCI必須経路 `make check-browser` に含まれる。
上記16:43のホスト結果は今回の追加試験の実行証拠ではない。

再現: `node --experimental-strip-types --test scripts/sync/temporary-local.test.mjs`。
全体検証は `TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check`。
最終実行は終了0。lint117ファイル、型検査、Vitest82件、storage170件、
sync187件、domain15件、master4件、HP5件、infra8件、capacity4件、
automation49件、カバレッジゲート、buildが成功した。
sync行カバレッジ98.98%、domain100%。`git diff --check` も終了0。
初回の追加E2Eの書式指摘は手修正し、全体検証を再実行した。
ログは `node_modules/.cache/m03-compare-unit.log` と `m03-compare-check.log`。
今回D1統合・追加ブラウザ・Terraform CLI・リモートCIは未実行。
セルフレビュー: 読取専用の追加照合であり、API・DDL・認証方式・端末DB版を変更しない。
同じtransaction完了後の別接続の変更や分散排他を保証しない。
期限切れ/墓標のサーバー版採用を実装したことにはならない。

| 子タスク | 今回終了時の受入判定 |
|---|---|
| M03-01 共通契約 | 既存契約と承認済みenvelopeを利用。標準checkで検証 |
| M03-02 React/Hono・認証 | 既存実装を保持。実OAuthは既存方針どおりPCIEL-28へ分離 |
| M03-03 同期 | 上記の比較失効を追加。期限切れ/墓標とのcreate競合の権威採用は残件 |
| M03-04 D1 | 既存DDL/CAS/batchを保持。今回D1統合は未実行 |
| M03-05 R2・保持/復元 | 既存adapter/backup/隔離復元を保持。全保存面/offline期限管理と媒体履歴は残件 |
| M03-06 Terraform | 既存3環境構成を保持。今回Terraform CLIは未実行。実構築・課金は対象外 |
| M03-07 PWA | 既存更新同意・実行lockを保持。通常更新経路の旧build往復/rollbackは残件 |
| M03-08 CI/CD | 追加試験を既存check経路へ接続。保護されたCDホスト接続は残件。公開保留 |

M03全体は未完了。標準checkの成功を残実装の完了証拠にはしない。

## 今回の照合と再送警告の回帰検証

既存変更を保持し、取得済みorigin/main
`6ddaa7c29e59ac168fcc458ac48fc9a1adcdeedd`、AGENTS.md、README、ROADMAP、
M00、M03の子タスク照合表と承認済み変更境界を確認した。追加fetch・外部操作・
依存追加・公開は行っていない。以下の過去記録にある未完了条件は引き続き残る。

`TemporaryInfo.tsx` の定期処理は `TemporaryView.verify` で現在の表示だけを
再検証する。失敗した送信後にGETが200でも、警告を消して成功表示に置き換えない。
明示確認または成功した書込みからの再表示は許可する。
`temporaryView.test.ts` に、拒否後の3回の定期照合が追加読取をせず警告を維持し、
明示確認で再表示する単体試験を追加した。`temporary-replay.spec.ts` は409/410の
明示再送後も15秒間警告を維持し、情報を表示せず追加送信しないことを検査する。
後者は今回未実行であり、単体試験の成功とは区別する。

`TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
lint116ファイル、型検査、Vitest82件、storage170件、sync184件、domain15件、
master4件、HP5件、infra8件、capacity4件、automation49件、buildが成功した。
sync行カバレッジ98.96%、domain100%。初回の追加試験の書式指摘は手修正した。
実行ログは `node_modules/.cache/m03-retry-current.log`。
D1統合とブラウザはnativeの待受け/UDS制限により未実行。

セルフレビュー: 定期GETとmutationの成功ACKを区別し、期限・権威変更時は
既存verify/checkで表示を失効することを確認した。API・DDL・認証方式は変更しない。
M03-01〜08の既存照合表とM00依存は維持する。期限切れ/墓標のcreate衝突解決、
全保存面/offline期限管理と媒体履歴、通常経路の旧build往復/rollback、
保護されたCDホスト接続は未完了であり、M03全体は未完了と判定する。
実OAuth・実Cloudflare復旧はPCIEL-28の分離方針を維持する。

## 以前の検証記録

ホスト再現（12月5日16時台）：D1/R2統合6件成功。実Chromiumでは一時情報の作成競合（GET 404後に未同期件数が見えない）、再送競合（409後のGET 200で警告が消える）、観測フォーム（攻撃側の状態異常select待ち）が失敗。ブラウザで状態遷移とアクセシブル名を照合して修正する。temporary-cacheの追加モジュールのroute欠落を補った。

次の実装は、期限切れまたは墓標のあるレコードと一時createが衝突したときの解決を、既存のAPI・保存・画面経路まで通す。続けて保存期限、PWAの旧build往復、保護されたCDのローカル検証を進める。既存テストの再実行だけで再試行を終えない。実OAuth・実Cloudflare復旧はPCIEL-28で扱う。

今回の再試行では既存の変更を保持した。取得済み
`refs/remotes/origin/main`（`6ddaa7c29e59ac168fcc458ac48fc9a1adcdeedd`）
との差分を確認し、main固有のM01実装は再実装していない。
追加fetch、依存追加、外部操作、データ移行・削除、公開は行っていない。
今回の追加修正は拒否台帳の進行中transactionのclose時取消しである。
`packages/sync/src/temporary-rejections.mjs` は処理中のtransactionを追跡し、
logout/versionchangeでabortする。DB接続のcloseだけで未commit書込みが
後からcommitされることを防ぐ。完了・失敗時には追跡を解除する。
`scripts/sync/temporary-local.test.mjs` で書込み開始後のclose、abortによる
失敗、既存台帳の保持と追跡解除を検査した。注入adapterの試験であり、
実IndexedDBの成功証拠とは扱わない。

再現コマンドは `TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check`。
終了コード0。lint116ファイル、型検査、Vitest81件、storage170件、sync184件、
domain15件、master4件、HP5件、infra8件、capacity4件、automation49件、
domain/syncの90%行カバレッジゲート、buildが成功した。
今回の再実行も終了0。対象単体81件成功。
実行ログは `node_modules/.cache/m03-ledger-check.log` と
`node_modules/.cache/m03-ledger-unit.log`。
これらは単体・注入adapter検証であり、実D1・実IndexedDBの成功証拠ではない。

`docs/M03.md` のM03-01〜08受入照合を確認した。共通契約、React/Hono・認証、
D1、R2、Terraform、同期、PWA、CIの実装と試験は既存変更に存在するが、
期限切れ/墓標とのcreate衝突の権威採用、全保存面/offline期限管理と媒体履歴、
通常更新経路の旧build往復/rollback、保護されたCDホスト接続は未完了である。
既存試験の成功だけではこれらの実装を証明できない。

D1統合とブラウザはnative sandboxのUDS/待受け制限により今回未実行。
Terraform CLI、リモートCI、実OAuth、実Cloudflare復旧も今回未実行。
実OAuth・実復旧をPCIEL-28へ分離する既存方針は変更しない。
M00依存と承認済み変更境界を確認した。API・DDL・依存は変更せず、
拒否台帳の接続終了時取消しをarchitecture.mdへ反映した。
共有Runner変更、本番構築・課金、公開の承認を本検証で代替しない。

セルフレビューでは上記の成果物と未実装・未検証を区別した。
M03全体の判定は未完了。親の標準検証が成功しても、残る実装要件を
満たしたことにはならない。
