# M03 製品環境の構築前契約

保護されたホストのローカル入口は `scripts/deploy/host.mjs`。
信頼済みホスト起動時に `createProtectedDeploymentHost({ directory, acquire, fetch })`
を構築し、返された関数に `{ environment, sha, runId }` だけを渡す。
directoryは既存の絶対パスの隔離staging親ディレクトリ。
acquireは環境保護・分散排他から得た `{ granted: true, environment, sha, runId,
readEvidence, readArtifact, plan, apply, release }` を返す必要がある。
readEvidence/readArtifactは対象の認証済み記録と不変成果物を取得する。
planは実stagingのvariablesFileから保存planを作り、applyは渡された同一planだけを
lease有効性の原子的照合とともに適用する。releaseは調整権限だけを解放してtrueを返し、
trafficを再開しない。任意JSONを承認記録にする実装や、呼出者指定adapterは接続しない。
既定の外部transport・CLI・credentialsはなく、実ホスト設定と本番公開は保留。
ローカル統合試験は `TMPDIR="$PWD/node_modules/.cache/m03-tmp" node --test scripts/deploy/evidence.test.mjs`。
再現結果と信頼境界は [M03受入照合](../../docs/M03-current-validation.md#保護されたcdホスト入口のローカル接続)を参照。

配信用Workerは物理媒体の履歴消去を未確認の一時API/cleanupを常に拒否する。
一時bindingや確認済みを称する環境変数の追加では解除できない。
独立一時DBのローカル試験は `createApi` / `createWorker` を明示的に使用する。

本ディレクトリは未適用。Terraform CLI/provider は今回の環境では検証していない。
実 plan・apply・secret投入・OAuth設定・公開には接続先と費用の別承認が必要。
既存スパイクのリソース/stateをimport・流用しない。

`main.tf` は新規の長期D1、非公開R2 data、非公開R2 backupのみを定義する。
`worker.tf` はビルド済み単一ESMとPWA Assetsを同じ製品Workerへ接続する。
API優先、DB/DATA/ASSETS、公開client IDとorigin、bundle hash照合、Assets全ファイルの
hash変更検知を定義した。workerとstorageは同じ環境名・stateで管理する。
workers.devとpreviewは無効、custom domain/routeは作成しない。
cronは既定で無効。`database_backup` を明示した場合のみ、日次UTC cronと
BACKUP/保持期間/清掃許可のbindingを一括定義する。applyは別承認。
secret値は入力せず `keep_bindings = ["secret_text"]` で別途投入した値を維持する。
初回はsecret未投入のためAPI利用不可。認証・到達性確認前に公開しない。

WorkerをこのTerraformで管理する環境へWrangler deployを重ねて実行しない。
既存の `publishProductRelease` は別の公開方式。
Terraform用のローカル接続は `publishTerraformRelease` を使う（後述）。
二重管理を避けるため、その環境でのコード・Assets更新はTerraformに一本化する。
Wranglerはbundle生成・dry-runにのみ使える。公開方式の切替は別レビューとする。
ビルド済みbundleとAssetsは秘密値を含まない、レビュー済みの不変ディレクトリを使用する。
plan後のファイル変更を許可せず、sourceや開発用distを直接参照しない。

### ローカル成果物の展開

`scripts/deploy/terraform.mjs` の `stageTerraformRelease` は
`{ artifact, hash, environment, sha, directory }` を受け取る。directoryには
既存の絶対パスを指定する。成果物を最初の非同期処理前にコピーし、全体SHA-256・
版・対象環境・SHA・ファイル構成を検証してから、その配下に毎回新しい専用
ディレクトリを作る。既存ファイルは上書きしない。Worker・全Assets・原本release.jsonを
保存し、最後に `release.tfvars.json` を書き、その絶対パスを返す。
tfvarsは現行worker.tfのWorker hash/path、Assets path、origin、公開client IDと
environmentを含む。account_id・資格情報・stateの接続先は含めない。
ファイルは読取り専用で作成するが、所有者による変更を防ぐ隔離はホストの責務。
途中失敗は伝播し、自動再試行・自動削除・plan/apply・ネットワーク操作は行わない。

現行Terraformは単一ESMのみのため、複数moduleを持つ成果物は書込み前に拒否する。
databaseBackupは `database_backup = { cron, retention_ms, prune_expired }` へ転記し、
未指定ならnull、pruneExpired省略ならfalseにする。保持期間は文字列のまま保持し、
正の安全整数を超える値を拒否する。originとclient IDもTerraformの
制約へ照合する。3環境のバイト一致、再試行時の別ディレクトリ作成、hash/環境/SHA/
非対応設定の書込み前拒否、3環境のbackup設定保持・不正policy拒否、
待機中の入力変更は `node --test scripts/deploy/terraform.test.mjs`
で検証する。この試験は `check:automation` と必須CIのmake経路に含まれる。

この関数は公開承認を判定しない。公開ホストには、承認とCIの認証、隔離先とstateの
保護、planによる既存binding IDと変更内容の照合、plan後の成果物固定、apply直前の
main再照合と排他を接続する必要がある。展開を最終main照合後に挟んではいけない。
保護されたCDへの接続は未完了で、ローカル展開の成功はapply許可を意味しない。

### Terraform用の公開前検証接続

`publishTerraformRelease` は既存publisherと同じ環境/SHA/runId/証跡/成果物/
GitHub読取adapterに加え、`directory`、`plan`、`apply` を明示注入する。
公開承認と全受入証跡・成果物hashを先に検査し、新規ディレクトリへの展開後に
`plan(release)` を待つ。planはbinding ID・state・変更内容を検査し、承認済みの
保存planを表す非null handleを返す。その後にCIと最終mainを再照合し、
同じreleaseパスとhandleを `apply(release, savedPlan)` へ同期的に渡す。
plan以降にmainが変わる、plan失敗/欠落、CI失敗の場合はapplyしない。
apply失敗は伝播し、自動再試行しない。ローカル環境lockはplanからapply終了まで保持する。

既定のCLI・transport・認証情報取得はなく、今回の試験は合成adapterだけを使用する。
実plan/applyを起動するホスト接続、共有stateの分散排他、承認の失効確認、展開先の
変更防止は未実装。plan adapterに渡すartifactは検証済み原本の別コピーであり、
adapterによる変更が最終publisherのバイト列へ反映されない。ホストは保存planと
ファイルの不変性を保証し、applyで再plan・別成果物読取りを行わない。
`scripts/deploy/evidence.test.mjs` で3環境の展開→plan→main照合→applyの順序、
同一handle、失敗停止、承認/hash/bundle不備、失敗後のlock解放を検証する。

追加の必須変数は `worker_bundle`（絶対パス）、`worker_bundle_sha256`（hex SHA-256）、
`assets_directory`（絶対パス）、`origin`（HTTPS origin）、
`oauth_client_ids = { discord = "公開ID", google = "公開ID" }`。
PWAのindex.html/sw.js/manifest.webmanifestが欠けた場合、hash不一致、
originへのpath混入、空client IDをplan時に拒否する。

固定CLI/providerが利用可能なホストでのローカル検証（今回未実行）:

```sh
cd infra/product
terraform fmt -check -recursive
terraform init -backend=false
terraform validate
# 各環境でworkspaceを選択し、同じ試験を実行する。mockのplanだけでapplyはしない。
terraform workspace select -or-create development
TF_VAR_environment=development terraform test
# staging / productionでもworkspaceとTF_VAR_environmentを一致させて繰り返す。
```

`tests/worker.tftest.hcl` はCloudflare providerをmock化し、分離名・API優先・
非公開preview・secret非入力・binding集合と、不正hash/不完全PWA/origin/ID/環境の
拒否を照合する。合成fixtureは製品bundleではなく実行/公開禁止。
Terraform CLIがnative環境にないため、この試験と新定義のvalidate/3環境planは未実行。
旧 `data/product-plan-result.txt` はstorage-onlyの証跡で、このWorker定義の証拠ではない。

Workerとstorageは `prevent_destroy`、環境名は明示必須、同名workspaceの事前条件で
development/staging/productionのstate混在を拒否する。
Time Travelを持つD1とbackupへ一時観測・推定・環境参照を保存しない。
一時媒体と物理削除の設計が確定するまで一時情報の保存は有効にしない。

承認後の担当者向け再現順序（今回未実行）:

1. 固定Terraform 1.13.5と既存採用のCloudflare provider 5.29.0を用意する。
2. このディレクトリで `terraform init`。対象環境と同名のworkspaceを選択する。
3. `terraform validate`、対象account_idとenvironmentを明示して `terraform plan`。
   3環境の新規作成数・既存変更なし・名前分離・費用をレビューする。applyは別承認。
4. 承認後の新規環境output `worker_bindings` に `origin`、`discordClientId`、
   `googleClientId` を加え、`scripts/deploy/config.mjs` の `workerConfig` で
   非秘密のWrangler設定を生成する。出力先はこのディレクトリ内とする。
   `AUTH_SECRET`、`DISCORD_CLIENT_SECRET`、`GOOGLE_CLIENT_SECRET` は生成設定へ渡さない。
   secretは承認済みの環境へ別経路で投入する。Terraform stateへsecret値を保存しない。
   定期バックアップを設定する場合だけ `databaseBackup: { cron, retentionMs }` を
   明示する。UTC日次cronと保持期間をレビューし、BACKUP binding/trigger/変数を
   一括生成する。未指定時は無効。生成は実資源の変更を行わない。
   世代清掃も接続する場合は、削除承認・排他運用を別途レビューした後にだけ
   `pruneExpired: true` を同じpolicyへ加える。省略時は清掃しない。
   保存・再読取りに成功した新世代を保護し、期限切れ世代だけを清掃する。
5. Worker/Static Assetsは上記設定の同一origin。`/api/*` はWorker優先でSPAへ流さない。
   データDBは `DB`、R2は `DATA`、静的配信は `ASSETS`。
   新規D1へのmigration適用前にDDLをレビューする。既存DBには適用しない。
6. 実OAuth・保持・隔離復元・費用/CPU/RPO/RTOとmain再検証の証跡を揃える。
   `scripts/deploy/gate.mjs` は環境・SHAを固定した全証跡と公開承認を要求する。
   この純粋関数に渡すJSONだけで実際の承認を証明できない。

Workerの構築・Assets upload・secret投入・実公開を実行するCDは未実装。
現行の `Checks / check` を維持し、追加ロジックの単体試験は `make check` に含める。
`scripts/deploy/evidence.mjs` の `collectMainEvidence` は、明示したrunIdとexpectedShaを
固定repositoryのGitHub REST APIで照合する読取専用関数。外部接続が承認された担当者が
認証済みfetch transportを渡す。CLIや自動起動、secret読取は追加していない。
mainを前後で取得し、ci.ymlのworkflow ID、push/main、同一repository/head SHA、
成功runとattempt、check jobと必須D1/browser stepの成功を確認する。
途中の再実行・head更新、HTTP失敗、欠落/分割job応答を拒否する。
CIの固定step名が付く前のrunは受理しない。workflow変更時はcollectorもレビューする。
戻り値はverifyReleaseのmain部分だけに使用する。artifact/hash、環境別の外部受入、
費用レビュー、公開承認は別の信頼済み経路が必要。現在のmainが将来も同じであることや
GitHub側の保護設定までは保証しない。公開直前の再照合を行うpublisherは引き続き必要。
今回の試験は注入したHTTP応答によるもので、実GitHubへの接続は行っていない。
共有Runnerは変更しない。現状のpreflight関数をデプロイ実績として扱わない。

`scripts/deploy/publish.mjs` の `publishVerifiedRelease` は公開ホスト向けの実行関数。
自動起動・CLI・既定transport・資格情報取得・実upload実装は持たない。
保護された環境の承認と環境別受入を認証する `readEvidence`、成果物を読む
`readArtifact`、GitHub読取 `fetch`、実行する `publish` を担当者が明示注入する。
公開承認と全受入の不備は外部読取前に拒否し、成果物をコピーしてSHA-256を照合した後、
mainとCIをcollectorで再取得する。最終head取得後に別の非同期処理を挟まず、
検証したバイト列・hash・環境・SHAをpublisherへ渡す。実行失敗は伝播し自動再公開しない。
注入adapterは信頼境界であり、任意JSONの承認認定や別artifactへの差替えを許さない。
ローカルの環境別lockだけを持つ。複数process/Runner間の排他、承認の失効検知、
head読取と外部切替の間の競合防止は公開ホストの保護機構で別途保証する必要がある。
実CD接続は未実装で公開は保留。単体試験では合成adapterだけを呼び、外部操作は行わない。

### Worker/Assets成果物と公開adapterのローカル接続

`scripts/deploy/bundle.mjs` は設定生成と公開前検証の間を接続する。
ビルド担当ホストで、レビュー済みTerraform出力に基づく `workerConfig` の入力、
対象SHA、Wranglerでbundle済みのESM出力、PWA buildのAssetsをまとめる。
`createReleaseBundle({ version: 1, sha, bindings, modules, assets })` は
各ファイルを `{ path, base64 }` として受け取り、ファイル順序を正規化したJSONの
Bufferを返す。modulesのentryは `worker.mjs`、Assetsには `index.html`、`sw.js`、
`manifest.webmanifest` が必須。残りのimport/chunkもビルドホストが全件含める。
ビルドホストの責務である依存閉包や実行可能性は、この形式検証だけでは証明しない。
秘密値はbindingsへ渡さず、ソースやAssetsにも含めない。

信頼済みCIはこのBuffer全体のSHA-256をartifact証跡に記録する。
公開ホストは `publishProductRelease` に既存 `publishVerifiedRelease` と同じ
environment/expectedSha/runId/readEvidence/readArtifact/fetch、および `deploy` を渡す。
hash照合・CI/main再読取後、同じBufferから版・環境・SHA・ファイル構成を再検査し、
生成configとmodules/assetsをdeployへ渡す。configのmainは `./modules/worker.mjs`、
assets.directoryは `./assets`。migrationは自動適用しない。
公開ホストは新規の隔離ディレクトリにこの内容だけを展開し、別経路のaccount/secretと
承認済みtransportで実行する必要がある。現在のsource/distを読み直して差し替えない。
パス逸脱・dotfile・重複・ファイル/ディレクトリ衝突を大小文字違いも含めて拒否する。
シンボリックリンクや既存ファイルを含む場所へ展開しない。
bundle自体はファイルシステムやCLI、外部サービスを操作しない。

再現は `node --test scripts/deploy/evidence.test.mjs`。3環境、順序の正規化、
正常adapter接続、hashが正しくても環境/SHA不一致・不正bundleはdeploy未呼出し、
未知版・欠落・不正パス・秘密値の拒否を検証する。既存の公開承認とmain/CI/hashの
異常系も維持する。これらは合成adapterのローカル試験であり、Wranglerへの実接続・
分散排他・実公開の証跡ではない。Worker/AssetsのTerraformと保護された公開ホストの
接続は引き続き未完了。公開は保留する。

保持と復旧の制限:

- R2 snapshot adapterは合成masterだけを受け付け、利用条件不明の実データを昇格しない。
- 古いmasterはcontent hashで保持し、ポインタ切替失敗時は旧正常版を維持する。
- `Snapshots.restoreInto(destination)` は合成masterの隔離コピーを実装する。
  別バケットかつlatest未公開が条件で、内容hashを保ち、全内容の再検証後に
  latestを条件付き作成する。途中失敗時には公開せず再試行可能。
  current破損時は再検証できたpreviousだけを復元する。
  バックアップjob・世代清掃・D1を含む製品全体の隔離復元は未実装。
- DB export復元、実サービスの媒体消去、暫定RPO24時間/RTO60分は未検証。
- 障害時は新規公開を止め、前ビルドと検証済みmanifestへ戻す方針。
  データ復旧を開始する前に別環境へ隔離し、所有者・版・墓標・期限を照合する実装が必要。

保守停止の設定は `workerConfig` 入力の `databaseMaintenance`（省略時false、booleanのみ）。
成果物のhash対象に含まれ、展開時にはTerraform変数 `database_maintenance` へ渡す。
trueの場合だけWorkerへ `DATABASE_MAINTENANCE="true"` をbindする。
新規APIは503/no-store/Retry-After: 60、定期処理は例外で停止し、DB/R2に触れない。
静的Assetsは提供を続ける。不正な実行時設定は停止扱いとなる。
falseへ戻す設定生成も可能だが、実環境での停止・再開は実施していない。
本設定は旧Worker版への配布確認や開始済み処理の排出を保証しない。
両DBの書込み停止確認→処理排出→墓標再照合→切替を保護ホストで完結する接続は残る。
Terraform mockに停止時bindingの試験を追加したが、今回CLIは未実行。
