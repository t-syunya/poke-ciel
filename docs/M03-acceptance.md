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
