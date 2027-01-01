# TASK-147 通常版とデモの通信・保存・ビルドの分離を検証する

## 目的と範囲

開発用デモと通常版の間で、端末保存、通信、画像、ビルド成果物、PWAキャッシュが分離されることを回帰検証する。実装、公開API、DB、認証、同期、本番配信は変更しない。

## 追加・更新した検証

- `tests/e2e/demo-entry.spec.ts` の一連操作試験で、通常版が使うlocalStorage値とIndexedDBの代表レコードを先に保存し、選出・計算・推定・終了・次戦開始後に全保存内容が完全一致することを確認する。あわせて「手持ちのカラム幅」の初期値がデモの既定値25で、スライダー変更が表示に反映されることを確認し、通常版の保存値31を読み書きしない。
- 同じ試験で全要求を記録し、`/api`・認証・同期・通常画面・`sw.js` の要求がなく、外部要求は固定版のPokeAPI画像URLだけであることを確認する。全画像要求はオリジンを問わず、`pokeApiSprites.json`のアイコン・アートワーク許可IDから作った固定URL集合と照合する。Service Workerの未登録・未制御も確認する。
- 選出・対戦中・次戦開始後の全画像URLを固定ホスト・固定リビジョン・固定ディレクトリ・許可IDに限定した。終了画面では画像が存在する場合に固定URLかどうかを検査し、既存の画像遮断時フォールバック試験は維持した。
- 成果物検査に、`apps/web/dist/.vite/manifest.json` と `sw.js` の `ASSETS` にデモが含まれないこと、出力パスに`demo`を含まないことを追加した。
- `scripts/pwa/shell.test.mjs` で、Viteの`moduleParsed`がデモと部品一覧の開発用パスを拒否し、本番の入口と計算入口を通すことを確認する。
- `README.md` に、通常版の保存値・要求分離と固定画像URLの検証内容を追記した。

## 先行作業の照合

PR #150〜#159で、選出、対戦開始、計算・推定、終了、次戦開始、リセット・再読込が順に導入された。PR #159の照合済みheadは`8e20b6e`で、現在の基準HEAD `8e9a2d5` に統合E2Eと`docs/TASK-146.md`の記録が含まれる。先行記録では単体・画面試験は5ファイル51件、E2Eは統合試験を含む21件と認識され、実ブラウザ結果はCI委託とされていた。今回の確認でも同じ統合E2Eを再利用し、重複実装は行っていない。

## 検証結果

2027年1月1日に現在の作業ツリーで次を確認した。

- 整形: `biome check tests/e2e/demo-entry.spec.ts scripts/pwa/shell.test.mjs` が成功した。
- 型: `node --run typecheck` が成功した。
- 単体・画面: `vitest run apps/web/src/demo apps/web/src/BattleWorkspace.test.tsx --coverage.enabled=false` は6ファイル146件が成功した。
- PWA: `node --experimental-strip-types --test scripts/pwa/shell.test.mjs` は18件が成功した。
- ビルド: `node --run build` が成功し、既存の500 kB超チャンク警告だけが残った。`apps/web/dist` のmanifestと`sw.js`の`ASSETS`にデモはない。
- E2E認識: `playwright test tests/e2e/demo-entry.spec.ts --project=chromium --list` は22件を認識した。追加した固定画像URL判定の試験を含む。
- 実ブラウザ: 固定画像URL判定と一連操作試験の実行は、プレビューサーバー起動時の `listen EPERM: operation not permitted 127.0.0.1` で停止した。未実行を成功扱いせず、`make check-browser` のCI実行へ委ねる。
- `make check` は親Runnerの標準検証に委ねる。実装と公開API・DBを変更していないため、D1試験は対象外である。

## 未確認事項

- サンドボックス制限により、追加した固定画像URL判定、通常保存値の前後比較、全要求の分離、ビルド成果物・PWA除外のChromium実行結果は未確認である。
- 親Runnerの`make check`とCIの`make check-browser`の結果は未確認である。

## 差分

比較元は作業開始時のHEAD `8e9a2d5`。実装・設定・データは0行、試験は`tests/e2e/demo-entry.spec.ts`と`scripts/pwa/shell.test.mjs`、文書は`README.md`と本記録である。既存の統合操作・画像モック・Worker制御・ビルド成果物検査を拡張し、新しい実装や依存は追加していない。
