# TASK-135 開発デモ: 選出前・対戦中・終盤の初期データ

## 目的と範囲

開発用デモで切り替える選出前・対戦中・終盤の初期データを、既存の合成個体とカタログから独立した3場面として定義する。対象は `apps/web/src/demo/battles-v1.mjs`、`apps/web/src/demo/battles.ts`、対応する単体試験、本記録とする。後続タスクの画面切り替え接続、実API、認証、同期、永続保存、公開API、DB、依存関係は変更しない。

## 設計

- 場面の順序は、初期表示にする対戦中、選出前、終盤とする。対戦中は双方の判明技に `tackle` と `bodyslam` を持ち、満タンHPで技比較できる。
- 選出前は `preparing`、双方の選出不明、有効枠なし、HP未入力とする。対戦中は双方を選出順1にし、有効枠と最大HP155、現在HP155を一致させる。終盤は選出と有効枠を対戦中と同じにし、現在HPを自分31・相手47まで減らす。
- 3場面は生成関数ごとに新しい配列とオブジェクトを作り、合成個体の構築も複製する。1場面を保存しても他の場面と固定データは変化しない。
- `validateDemoBattles` は、選出前の有効枠が空であること、対戦中の有効枠が双方1件であることを確認する。終了済みの対戦は初期データとして拒否する。

## 検証結果

2026年12月31日に現在の作業ツリーで次を確認した。

- `TMPDIR="$PWD/.cache/task135-tmp" ./node_modules/.bin/vitest run apps/web/src/demo/battles.test.ts apps/web/src/demo/catalog.test.ts apps/web/src/demo/data.test.ts apps/web/src/battlePreparation.test.ts apps/web/src/battleCalculationModel.test.ts --coverage.enabled=false` は5ファイル77件が成功した。3場面の順序、HPと選出の整合、2技、状態別の有効枠検証、場面ごとの保存の非干渉を確認した。
- `TMPDIR="$PWD/.cache/task135-tmp" ./node_modules/.bin/vitest run apps/web/src/BattleWorkspace.test.tsx --coverage.enabled=false -t "合成対戦の初期状態|デモ保存先で読込"` は2件が成功し、79件を名前指定で除外した。先頭の対戦中を使う既存のデモ表示と保存が維持されることを確認した。
- 変更した3ファイルへの `./node_modules/.bin/biome check` と `node --run typecheck` は成功した。
- `node --run build` は成功した。既存の500 kB超チャンク警告は残り、ビルド成果物にデモの起動処理や識別子が混入しないことを確認した。
- `node --test scripts/pwa/shell.test.mjs` は17件が成功した。
- `./node_modules/.bin/playwright test tests/e2e/demo-entry.spec.ts tests/e2e/component-catalog.spec.ts --project=chromium --list` は2ファイル13件を認識した。

## 未確認事項

- Chromiumで動かす `demo-entry.spec.ts` と `component-catalog.spec.ts` は、ローカルのTCP待受け制限があるため実行していない。既存CIの `make check-browser` に委ね、成功扱いとは記録しない。
- 正式な `make check` は親Runnerが対象HEADで実行する。
