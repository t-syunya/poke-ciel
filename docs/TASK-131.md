# TASK-131 開発デモ: 型推定用の合成観測を用意する

## 目的と範囲

開発用デモの型推定で再利用できる合成観測を、既存の観測・判明情報スキーマを使って生成する。対象は `tests/fixtures/inference.ts`、`tests/e2e/inference-fixture.ts`、`tests/inference-fixture.test.ts`、README、本記録とする。実観測・ユーザー情報、ログイン、実API、永続保存、同期、Worker、新規依存は扱わない。

## 受入条件と設計

- 固定の合成個体とカタログから、技 `tackle` とHPのダメージ観測（100から50）を生成し、`observationSchema` と `revealedInfoSchema` で検証する。
- 判明した技・特性と、未観測の持ち物 `{kind:"unknown"}`・現在HP `null` を分離する。
- 環境統計は `null` とし、既存の統計適用では候補を除外せず、環境確率を `null`、区分を `unlisted` にする。
- 固定カタログと異なる `dataVersion` は `TypeError` で拒否する。
- 呼び出しごとにネストを含む独立した値を返し、入力した構築を変更しない。
- 既存のE2Eヘルパーは合成観測生成を再利用し、期限・候補展開・打切り・検証状態の既存挙動を維持する。

## 検証結果

2026年12月31日に現在の作業ツリーで次を確認した。

- `TMPDIR="$PWD/.cache/task131-tmp" ./node_modules/.bin/vitest run tests/inference-fixture.test.ts apps/web/src/demo/data.test.ts apps/web/src/demo/battles.test.ts --coverage.enabled=false` は3ファイル28件が成功した。スキーマ適合、判明情報と未観測の分離、統計欠損、版不一致、独立性、明示オプションを確認した。
- 変更した実装・試験3ファイルへの `./node_modules/.bin/biome check` と `node --run typecheck` は成功した。
- `TMPDIR="$PWD/.cache/task131-tmp" ./node_modules/.bin/playwright test tests/e2e/inference-product.spec.ts tests/e2e/inference-performance.spec.ts --project=chromium --list` は関連3件を認識した。
- 実ブラウザのE2EはローカルのTCP待受け制限があるため実行していない。既存CIの `make check-browser` に委ね、成功扱いとは記録しない。`make check` は親Runnerが実行する。

## 変更規模

比較元は HEAD `80cedd1`（PCIEL-112のmain反映）。追加・削除の合計は363行。内訳は実装・データ169行（共通fixture 91、E2E 20追加・58削除）、試験137行、文書・証跡57行（README 1、本記録27、Backlog原文29）。見積もり234行および300行の目安を超える主因は、E2E内の観測生成58行を共通fixtureへ移して追加と削除の両方に計上したことと、受入条件ごとの単体検証を137行追加したこと。別責務の追加はない。
