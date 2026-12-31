# TASK-118 開発デモ: 対戦サンプルデータの型検証

## 目的と範囲

開発用デモで使う固定の合成個体・構築を、本体のドメインスキーマと検証済みカタログで
確認し、初期化ごとに独立したコピーを返す。対象は `apps/web/src/demo/`、
`tests/fixtures/domain/individual-v1.json`、`tests/fixtures/m04-catalog.json`、
対応する単体試験と本記録である。

PR #31 の `3befe954` は資料としてだけ参照し、モックのUIや合成データは移植しない。
実ユーザーのID・データは読み込まない。通常の認証・保存・同期、公開API、DBスキーマ、
本番依存は変更しない。

## 実装

- `tests/fixtures/domain/individual-v1.json` に、種族 `alpha`、特性 `pressure`、
  持ち物 `choiceband`、技 `tackle`・`bodyslam` を参照する固定の合成個体と構築を置く。
- `apps/web/src/demo/data.ts` の `validateDemoData` は、既存の `verifyCatalog`、
  `individualSchema`、`checkTeam` でカタログの完全性、個体・構築スキーマ、カタログ参照を
  検証する。参照切れやルール違反は `TypeError` にする。
- `createDemoData` は固定fixtureと `m04-catalog` を検証し、新しいカタログと個体を返す。
  各呼び出しで検証処理が値を複製するため、返却値を編集しても原本と次の返却値は変わらない。
- デモ起点は初期化に成功した場合だけ既存の準備完了文言を表示し、読み込み・初期化の
  失敗時は通常画面へ切り替えず、既存の失敗表示を使う。

## 受入条件の確認

- 固定の合成個体・構築を既存スキーマで検証する。
- 初期化ごとに独立したコピーを返す。
- PR #31 の `3befe954` は資料に限定し、実ユーザーのID・データを読み込まない。

## 検証結果

2026年12月31日に現在の作業ツリーで次を確認した。

- `TMPDIR="$PWD/test-results/tmp" ./node_modules/.bin/vitest run apps/web/src/demo/data.test.ts`
  は7件すべて成功した。正常な構築、カタログと個体のスキーマ不正、種族・特性・持ち物・技の
  参照切れ、fixture原本と再初期化結果の不変性を確認した。
- `./node_modules/.bin/biome check` は変更した実装・試験・fixtureを対象に成功し、修正は
  不要だった。
- `node --run typecheck` は成功した。
- `./node_modules/.bin/playwright test --list tests/e2e/demo-entry.spec.ts` は4件を認識した。
  成功・読み込み失敗・初期化失敗時のデモ起動と、通常起動・本番配信物への非混入を対象と
  する。初期化失敗は `start.ts` を正常に読み込ませ、`createDemoData` だけを拒否して画面遷移と
  実APIへの非切替を確認する。

`pnpm` コマンドは作業環境から起動できなかったため、同等のローカルCLIを `node` から直接
実行した。正式な `make check` は親Runnerが対象HEADで実行する。

## 未確認事項

- 実ブラウザでの `demo-entry.spec.ts` は、ローカルのTCP待受け制限があるため実行していない。
  `make check-browser` をPR CIへ委譲し、成功結果と画面表示はCIで確認する。
