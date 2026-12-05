# M03 最終ローカル受入照合（2026-12-06）

対象: PCIEL-4 / `67bc7b22-fd34-49e9-a806-fe3fafa1e985`。
依存は [M00](M00.md)、設計は [P00-14](P00-14.md) と
[architecture](architecture.md)、承認済み変更境界は [M03](M03.md)。
M03-01〜08は設計用の子IDであり、外部のタスク登録・状態更新は行っていない。

本書をローカル実装の現時点の照合表とする。M03.md、M03-current-validation.md、
M03-retention-validation.mdには再試行時点の未完了記録が残る。解消の根拠は下表と
各文書冒頭の所有者判断・ホスト検証記録を参照し、過去の判定を現状に再適用しない。

## 判定範囲

所有者判断に従い、M03はローカル実装・試験で判定する。実OAuth・実Cloudflare復旧は
PCIEL-28へ、実環境の媒体保持・構築はP00-14 ADR-030とM10のゲートへ分離する。
未確認媒体で配信用一時API/cronを有効化しないことはM03の実装条件である。
閉じた端末の物理消去をローカル合格条件に追加しない。
応答不明createは原本を隔離し、再表示・自動再送せず、本人の明示破棄まで保持する。
これらの条件を物理消去保証や実公開の許可へ読み替えない。

## 子タスク・成果物・検証の照合

| 子タスク | 完成したローカル実装 | 正常・異常・境界の根拠 |
|---|---|---|
| M03-01 共通契約 | `packages/domain/src/index.ts` の版付き契約・一時envelope。既存main契約を利用 | `scripts/domain/contracts.test.mjs`: 版・不正入力・revision・期限。今回15件成功、行100% |
| M03-02 React/Hono・認証 | `apps/api/src/{app,auth,worker}.mjs`、`AuthControls.tsx`。同一origin、Discord/Google、招待・承認・停止、DB-session、所有者検査、過負荷制御 | `scripts/database/resources.test.mjs` の401/403/他者404、origin・session・並行上限試験。`tests/auth-d1.test.ts` の製品セッション試験。今回SQLite単体成功、D1は既存ホスト6件成功記録を保持 |
| M03-03 同期 | `packages/sync/src`、`SyncStatus.tsx`、`TemporaryInfo.tsx`、`DiscardTemporaryPending.tsx`。所有者別IDB/outbox、revision・冪等・リース、競合比較/再保存/権威採用、応答不明createの永続隔離 | `scripts/sync/*.test.mjs`: rollback・再open・遅延応答/logout・期限・旧token・原本CAS・claim commit失敗。今回208件成功、行99.09%。`tests/e2e/temporary-*.spec.ts` に実IDB・2接続・再起動・明示破棄試験 |
| M03-04 D1 | `packages/database/migrations` と `temporary-migrations`、`resources.mjs`、`temporary{,-sync}.mjs`。長期/一時DB分離、所有者条件、CAS/batch、冪等記録、墓標 | `scripts/database/{resources,temporary,temporary-sync}.test.mjs`: FK/CHECK・同時更新・重複/異payload・期限丁度・batch失敗。今回単体成功。D1実行は今回未実施 |
| M03-05 R2・保持/復元 | `packages/storage/src` と `packages/database/src/{backup,backup-job,cutover}.mjs`。認証配信、hash/manifest、旧正常版維持、長期backup許可リスト、一時payload除外、空の隔離先への復元と墓標再照合。端末は終端権威/CASで清掃 | `scripts/storage/*.test.mjs`、`scripts/database/{backup,cutover}.test.mjs`、`scripts/sync/temporary-local.test.mjs`: 期限±1ms/丁度、破損、失効参照、復元拒否、offline時原本保持、再出現outbox、transaction中断。`scripts/database/resources.test.mjs` は手動binding/確認を称する設定でも配信用一時API/cronがstorage参照前に拒否されることを検査。今回成功 |
| M03-06 Terraform | `infra/product/{main,worker}.tf`、README、`scripts/deploy/{config,bundle,terraform}.mjs`。3環境・独立state/workspace、D1/R2/Worker/Assets、秘密値を成果物へ入れない契約 | 今回`check:infra` 8件と`check:automation`内の成果物/3環境staging試験成功。`infra/product/tests/worker.tftest.hcl`。既存12月6日ホスト記録はTerraform 1.13.5/provider 5.29.0でvalidateと3環境各11件、計33件成功。今回CLI未実行、applyなし |
| M03-07 PWA | `apps/web/public`、`shellGate.ts`、`shellUpdates.ts`、`ConnectionStatus.tsx`。shell限定cache、offline表示、更新同意・他タブlock・未同期保護、旧shell互換 | `scripts/pwa/*.test.mjs` とWeb単体が今回成功。`tests/e2e/{smoke,legacy-sync,pwa-discovery}.spec.ts`。既存12月5日17:24ホスト記録で通常経路の実旧版往復、未同期原本一致、現行復帰時同一mutation再送を確認。バイパスでの成功とは区別 |
| M03-08 CI/CD | `.github/workflows/ci.yml` がD1と`make check-browser`を必須実行。`scripts/deploy/{gate,evidence,publish,host,terraform}.mjs` は保護ホスト入口、固定head/成果物hash/承認・CI再照合、保存plan、失敗停止を接続 | `scripts/deploy/*.test.mjs` を含む今回automation60件成功。3環境の合成adapter接続、承認失効・main変更・不正成果物・排他/解放失敗を検証。外部transport・本番保護設定と公開は別途承認 |

## 今回の再現・結果

### 2026-12-06 Runner再開時の照合

Runner取得済み `refs/remotes/origin/main` は
`aef161fbb415a516983bce379c81d7f631975a6b`。README、AGENTS.md、M00、
ROADMAPと上表を再照合し、staged/unstaged双方の既存実装を保持した。
M01/M02の成果物は同refとの差分なし。追加fetch、依存追加、外部操作、公開はしていない。
今回、新しい実装上の不足は特定されず、機能を重複実装していない。

`TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
lint179ファイル、型検査、Vitest229件、storage187件、sync211件、domain15件、
master監査4件とcatalog/sources28件、HP5件、infra8件、capacity4件、
automation60件、PWA buildが成功した。sync行99.10%、domain100%。
ログは `node_modules/.cache/m03-resume-check.log`。
同TMPDIRの `node --run test:e2e -- --list` は54件/12ファイルを検出したのみ。
D1統合・Chromium本体はnative UDS制限により今回未実行。
Terraform CLIは利用できず、既存のホストvalidate・3環境計33件の記録を保持する。
これらを今回の実行成功とは報告しない。リモートCIも未実行。

セルフレビューでは認証再確認前の非表示・送信拒否、下書き期限丁度の失効、
POST前のunknown commitと所有者別隔離、配信用Workerの未確認一時媒体の拒否、
必須CIのD1/browser接続を確認した。上表のローカル実装判定を維持し、
実OAuth/実復旧はPCIEL-28、実媒体保持/構築はP00-14/M10のゲートに残す。
共有Runner変更・既存利用者データ操作・commit/push/merge/deploy・課金は行っていない。

### 2026-12-06 既存worktreeの再検証

取得済み `refs/remotes/origin/main` は
`aef161fbb415a516983bce379c81d7f631975a6b`。同refとの差分、README、
AGENTS.md、M00/P00-14と承認済み変更境界を再照合した。
`packages/battle-engine`、`scripts/master`、`docs/M01.md`、`docs/M02.md` は
同refとの差分なし。既存のstaged/unstaged変更を保持し、再実装していない。
外部fetchは行わず、Runnerが取得済みのrefを比較対象とした。

`TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
lint179ファイル、型検査、Vitest229件、storage187件、sync211件、domain15件、
master監査4件とcatalog/sources28件、HP5件、infra8件、capacity4件、
automation60件とPWA buildが成功した。sync行99.10%、domain100%。
ログは `node_modules/.cache/m03-this-retry-check.log`（生成物）。
Git/Makeのxcrun cache権限診断はあったが、検証は終了0。
`node --run test:e2e -- --list` は54件/12ファイルを検出しただけで、
Chromium実行の成功を示さない。

セルフレビューでは未保存下書きと永続要求の分離、認証再確認までの非表示と
送信拒否、遅延照合による権限復活拒否、期限丁度での下書き失効を確認した。
正常・異常・境界の追加試験は既存の `temporaryView.test.ts` と
`tests/e2e/temporary-auth.spec.ts` 等に含まれる。
製品実装の変更は既存worktreeに保持し、今回の追記は検証記録のみ。
D1統合・Chromiumはnative UDS制限により今回未実行で、親の固定標準検証待ち。
Terraform CLI、リモートCI、実OAuth、実Cloudflare復旧は今回未実行。
上表の過去ホスト記録とは区別する。実環境ゲートと公開保留を維持し、
依存追加、外部操作、利用者データ変更、共有Runner変更、commit/push/PR、
merge、deploy、課金は行っていない。

### 2026-12-06 native最終再確認

取得済み `refs/remotes/origin/main` は引き続き
`aef161fbb415a516983bce379c81d7f631975a6b`。同refとの差分と既存の
staged/unstaged変更を確認し、M01/M02を再実装せず保持した。外部fetchは行わない。
承認済みAPI・DDL・認証・envelopeの境界を拡張していない。

認証確認503時の非表示保持、再確認前の送信拒否、所有者変更時の破棄、
遅延照合による権限復活拒否、下書きの期限丁度での失効をセルフレビューした。
永続enqueue完了前の下書きと、commit後の保存済み要求の復旧を区別する。
`tests/e2e/smoke.spec.ts` の警告文のassertion4箇所を手動で整形し、
既存の試験内容は維持した。

上記TMPDIRで `make check` は終了0。lint123ファイル、型検査、Vitest91件、
storage187件、sync211件、domain15件、master4件、HP5件、infra8件、
capacity4件、automation60件とPWA buildが成功。sync行99.10%、domain100%。
ログは `node_modules/.cache/m03-current-native-check.log`。
`node --run test:e2e -- --list` は52件/10ファイルを列挙したのみ。
D1統合・Chromium実行はUDS制限により親の固定標準検証待ちで、今回成功とはしない。
Terraform CLI・リモートCI・実OAuth・外部復旧も今回未実行。
過去ホスト記録と今回の結果を区別し、PCIEL-28/M10の実環境ゲートと公開保留を維持する。

### 2026-12-06 再試行の追加照合

既存変更を保持し、取得済みorigin/main `aef161fbb415a516983bce379c81d7f631975a6b`
との差分を再確認した。外部fetch・公開操作は行っていない。
今回の既存差分は一時情報の未保存編集と永続要求の分離である。
`SyncSession.saveTemporary` はenqueue commit後・flush前に保存通知を行い、
`TemporaryView` と `TemporaryInfo` はcommit前の失敗なら下書きを保持する。
commit後は永続要求の復旧経路を使う。認証確認503では非表示で保持し、
再確認まで送信を無効にし、所有者変更では破棄する。
`temporaryView.test.ts` に権限停止後の遅延照合成功/失敗が下書きから送信権限を
復活させない回帰試験を追加した。設計記述も現在の保持動作へ更新した。

`TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check` は終了0。
lint123ファイル、型検査、Vitest91件（表示controller50件）、storage187件、
sync211件、domain15件、master4件、HP5件、infra8件、capacity4件、
automation60件とPWA build成功。同期行99.10%、domain100%。
ログは `node_modules/.cache/m03-retry-check.log`。
`node --run test:e2e -- --list` は52件/10ファイルを検出しただけで実行成功ではない。
新規 `temporary-auth.spec.ts` と既存 `temporary-create.spec.ts` の追加ケースを含む。
D1統合・Chromiumの今回実行はnative UDS制限のため親の標準検証待ち。
Terraform CLI・実OAuth・外部サービス検証は今回実行していない。
上表の過去ホスト記録と今回の結果を区別し、公開保留と既存の実環境ゲートを保持する。

取得済み `refs/remotes/origin/main` は
`aef161fbb415a516983bce379c81d7f631975a6b`。
`git status --short` と同refの差分を確認した。main側にのみ存在するM01/M02を
削除変更として実装したものではなく、今回再実装・巻戻しは行っていない。
既存のM03実装・追加テストを保持し、今回の変更は最終照合と文書導線の整理である。

```sh
mkdir -p node_modules/.cache/m03-tmp
TMPDIR="$PWD/node_modules/.cache/m03-tmp" make check
```

今回終了0。lint122ファイル、ルート/Web型検査、Vitest86件、storage181件、
sync208件、domain15件、master4件、HP5件、infra8件、capacity4件、automation60件、
PWA buildが成功。domain/syncの90%行ゲートを維持した。
実行ログは `node_modules/.cache/m03-final-check.log`（生成物、コミット対象外）。
Git/Makeのxcrun cache権限診断はあるが終了0。

D1/ChromiumはnativeのUDS制限のため今回実行していない。既存の12月6日ホスト記録
（D1/R2 6件・Chromium43件）を、今回のnative成功とは区別して保持する。
Terraformの上記ホスト記録も今回の実行結果ではない。
親の固定標準検証とリモートCIの今回差分に対する成功は未確認。

## セルフレビュー・引継ぎ

設計更新はarchitecture.md、DBのBOOTSTRAP.md/TEMPORARY.md/BACKUP.md、
infra/product/README.mdと上表へ照合した。API/DDL/認証と一時envelopeは承認済みの
境界内。所有者隔離、期限延長拒否、権威と端末時計の分離、原子的保存/清掃、
POST前のunknown commit、復元時の墓標再確認、未確認媒体の有効化拒否を確認した。
単体adapter試験を実IDB・D1・物理媒体消去の証明に置き換えていない。

M03のローカル実装・試験成果物は上表で照合済みであり、親の必須検証へ引き渡す。
本番の媒体履歴・電源断中端末の物理消去、OAuth疎通、CPU・費用・実RPO/RTO、
実サービス復旧、外部transportと保護環境設定は未確認のまま公開ゲートに残す。
実OAuth/実復旧はPCIEL-28、媒体・構築はM10/P00-14を参照する。
依存追加、外部操作、利用者データ変更、共有Runner変更、commit/push/PR、
merge、deploy、課金は行っていない。公開保留を維持する。

### PR #19 と main の統合照合
12月6日、PR #19 の 480aeed と main の aef161f を統合した予行で、認証・同期修正と警告表示の期待値を含めて Chromium 54件、同期211件、Vitest 228件、D1統合6件が成功した。GitHubの公開ブランチのCI結果は別途照合する。
