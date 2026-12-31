# TASK-124 開発デモ: 対戦カタログを合成データから供給する

## 目的と範囲

開発用デモの対戦画面で使うカタログと対戦サンプルを、本体のカタログ形式に沿った
合成データだけで供給する。対象は対戦用カタログ、`battleCalculationModel`、テスト用データ、
対応する試験と本記録とする。

実API・実データへは接続せず、初期化や検証に失敗しても切り替えない。通常の認証・保存・同期、
公開API、DB、依存関係は変更しない。旧モック520行は資料として扱い、丸ごと移植しない。

## 受入条件

- 合成カタログは日本語名・技・能力・タイプ相性を整合させ、本体のカタログ形式で提供する。
- 対戦サンプルでは自分側と相手側の双方が攻撃でき、両方向の有効な計算入力にできる。
- カタログと対戦の版が一致しない場合や、カタログ・対戦の必須データや参照先が欠ける場合は、
  補完せず明示的に失敗する。
- 初期化や検証に失敗しても、実API・実データへ切り替えない。
- 旧モック520行は移植しない。本体の UI・ドメインと既存の合成データを再利用する。

## 検証結果

2026年12月31日に現在の作業ツリーで次を確認した。

- `TMPDIR="$PWD/test-results/tmp" ./node_modules/.bin/vitest run apps/web/src/demo/catalog.test.ts apps/web/src/demo/battles.test.ts apps/web/src/demo/data.test.ts apps/web/src/battleCalculationModel.test.ts` は4ファイル44件、統合確認の `BattleWorkspace.test.tsx` と `BattleColumns.test.tsx` は2ファイル83件すべて成功した。日本語名・参照・タイプ相性、双方の計算入力、版不一致・種族・技・特性の参照欠損と攻撃技欠損、独立コピー、実API等への非接続を確認した。
- 今回変更したファイルへの `biome check`、および `node --run typecheck` は成功した。
- `make check` は親Runnerが実行する。標準検証を重複実行しない。
- `make check-browser` と `node --run test:d1` は、ローカルのTCP待受制限があるため実行していない。既存CIの該当検査へ委ね、成功扱いとは記録しない。

差分は比較元 `origin/main`（`0aca34d`）に対して、実装・データ83行、試験327行、文書・仕様64行、合計474行（追加・削除を合算）。内訳は実装・データが `battleCalculationModel.ts`、`battles-v1.mjs`、`battles.ts`、`catalog.ts`、試験が `battles.test.ts`、`catalog.test.ts`、文書が `README.md`、本記録、Backlog原文29行である。前回の記録は修正前の比較元 `5b81766` に対する348行の実績であり、最終差分には対戦参照の検証と、版不一致・参照欠損・境界値の回帰試験を各受入条件へ対応づけるための追加分を含む。旧モックの移植や別責務は含まない。
