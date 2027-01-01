# TASK-148 開発デモ｜起動手順と場面別の確認方法を記録する

## 目的と範囲

開発用デモの起動手順と場面別の確認方法を README に記録する。対象は README と本記録である。デモの実装、公開API、DB、認証、同期、本番配信、依存関係は変更しない。

## 記録した内容

- 起動は `pnpm install` の後、`pnpm dev` を実行し、表示されたローカルURL（既定は `http://localhost:5173/`）の `/demo.html` を開く。開発サーバーだけが配信し、初期場面は「対戦中」である。
- 「デモ場面」で「選出前」「対戦中」「終盤」を切り替える。「対戦中」「終盤」では計算対象・技の切替、HP・天候・判明情報の手動変更、仮想条件の作成と変更、推定候補と根拠の確認を行う。「選出前」では6枠から3体を選出順に選び、相手を入力して「対戦開始」を押す。
- 終了は「対戦終了」で勝敗・理由・タグ・メモを入力して確定し、「選出から次の対戦を始める」で「選出前」から再開する。「リセット」は選択中の場面だけをメモリ内の初期値へ戻し、Undo履歴・仮想条件・合成観測と遅延中のWorker応答を破棄する。再読込すると「対戦中」の初期値へ戻る。
- 保存範囲はページ内のメモリ内記録だけで、localStorage・IndexedDB・実API・同期へ書き込まない。編集順序と競合拒否もメモリ内で処理し、通常版の保存値へ影響しない。
- 画像の通信先は `https://raw.githubusercontent.com/PokeAPI/sprites/d7b009d97244ac1454f6ef44ed808ad5b9f8edab/sprites/pokemon/` の固定URLだけである。手持ちは `versions/generation-ix/champions/icons`、対面は `other/official-artwork` を使い、画像は同梱しない。未登録や通信失敗時は `PokemonFrame` の既存フォールバックで名前と記号を表示する。
- 合成データは `tests/fixtures/m04-catalog.json`、`tests/fixtures/domain/individual-v1.json`、`apps/web/src/demo/battles-v1.mjs` の固定3対戦、`tests/fixtures/inference.ts` の合成観測だけを使い、実データ・実観測・ユーザー情報は使わない。開発環境専用で、本番ビルドとPWAには含めない。計算と推定には本体の別々のWorkerを使う。

## 手順の再現と検証結果

2027年1月1日に現在の作業ツリーで次を確認した。

- 整形: `./node_modules/.bin/biome check apps/web/src/demo` は13ファイルを確認して成功した。`README.md` と本記録はBiomeの対象外である。
- 型: `node --run typecheck` が成功した。
- 単体・画面: `TMPDIR="$PWD/.cache/task148-unit-tmp" ./node_modules/.bin/vitest run apps/web/src/demo apps/web/src/BattleWorkspace.test.tsx --coverage.enabled=false` は6ファイル146件が成功した。
- PWA・分離: `node --experimental-strip-types --test scripts/pwa/shell.test.mjs` は18件が成功した。
- ビルド: `node --run build` が成功し、既存の500 kB超チャンク警告だけが残った。`apps/web/dist` の manifest と `sw.js` にデモの画面・識別子・固定battle IDは含まれない。
- E2E認識: `TMPDIR="$PWD/.cache/task148-e2e-tmp" ./node_modules/.bin/playwright test tests/e2e/demo-entry.spec.ts --project=chromium --list` は22件を認識した。選出、仮想条件、リセット、再読込、終了・次戦、通常版の保存値・要求分離、固定画像URL、本番配信物への非混入を含む。
- 別セッションでの手順再現: 開発サーバーを `node apps/web/node_modules/vite/bin/vite.js apps/web --host 127.0.0.1 --port 5173` で起動すると、サンドボックスのTCP待受け制限により `listen EPERM: operation not permitted 127.0.0.1:5173` で失敗した。実ブラウザでの再現は未確認であり、既存の `tests/e2e/demo-entry.spec.ts` を `make check-browser` のCI実行で確認する。
- `make check` は親Runnerで実行し、成功した。このPRは `README.md` を含み、`scripts/automation/check-scope.mjs` の記録専用判定に該当しないため、CIでは `D1 integration`（`node --run test:d1`）と `make check-browser` の対象になる。D1試験はローカルで未実施であり、サンドボックスのTCP待受け制限により既存CIへ委ねたが、CIの実行結果は未確認である。

## 未確認事項

- サンドボックスのTCP待受け制限により、開発サーバー起動と実ブラウザでの手順再現は未確認である。
- CIの `D1 integration` と `make check-browser` の結果は未確認である。

## 差分

比較元は作業開始時の `origin/main`（`df68cd2`）。文書・記録は `README.md`、本記録、Backlogのタスクファイルの3ファイルで71行、実装・設定・データ・試験は0行である。既存の合成データ・操作手順・回帰試験を再利用し、新しい実装や依存は追加していない。
