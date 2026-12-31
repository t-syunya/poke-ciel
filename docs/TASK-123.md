# TASK-123 部品カタログ: 個体カード・HP・画像欠損の見本

開発専用の `/components.html` に、本体の `PokemonFrame` を使った個体カードの見本を追加する。
合成入力だけで表示し、通常版の認証・保存・同期・実API・デモ進行・Workerには接続しない。
公開API、DB、本番配信、依存関係は変更しない。

## 表示

最大HPを200とし、次の6状態を独立した例として並べる。

|状態|合成入力|期待する表示|
|---|---|---|
|満タン|`exact` の200、full|`HP: 200 / 200`、progressのvalueとmaxは200|
|残り1|`exact` の1|`HP: 1 / 200`、progress valueは1|
|瀕死|`exact` の0、fainted|`HP: 0 / 200`、progress valueは0|
|HP不明|`currentHp: null`|`HP: 不明`と`HPゲージ未確認`、progressなし|
|長い名前|長い合成名と満タンHP|名前を省略せず折り返す|
|画像欠損|登録済みの固定フォーム`garchomp`とカタログ内だけの`error`イベント|画像要素を消し、名前・`◇`・`画像を表示できません`を表示する|

登録済みの画像は `pokemonImage` が返す固定のPokeAPI Sprites URLだけを使う。画像欠損は登録済みURLの画像要素にその見本だけで`error`イベントを発火させ、外部サービスの障害なしに本体の失敗経路を再現する。画像応答はE2Eで成功に固定する。
カタログ起動時には本体の `workspaceStyles` を1回だけ適用し、個体カードの寸法・折返しを本体と揃える。

## 実装・試験・検証

- `apps/web/src/components/examples/pokemonFrame.tsx` に6状態の合成例を置き、`examples/index.ts` に登録する。画像欠損例は`garchomp`の固定URLを描画してマウント時に`error`を発火する。`apps/web/src/components/start.tsx` で本体のスタイルをカタログへ適用する。
- `ComponentCatalog.test.tsx` で6状態の順序、HP値とゲージ、0と不明の区別、長い名前、6件すべての固定URLと、画像失敗例が登録済みURLを持つことを確認する。
- `tests/e2e/component-catalog.spec.ts` で実ブラウザ上の6状態、本体スタイル、全画像を成功応答に固定した状態で対象例だけが画像を消して名前と`画像を表示できません`を表示し、他5例の画像が残ることを確認する。
- `TMPDIR="$PWD/.cache/task123-tmp" ./node_modules/.bin/vitest run apps/web/src/components/ComponentCatalog.test.tsx apps/web/src/BattlePresentation.test.tsx --coverage.enabled=false` は2ファイル13件が成功した。変更ファイルの `biome check`、`node --run typecheck`、`node --run build` は成功した。ビルドには既存の500 kB超チャンク警告がある。
- `playwright test tests/e2e/component-catalog.spec.ts --project=chromium --list` は2件を認識した。Chromium E2Eの実行はサンドボックスの127.0.0.1待受け制限（`listen EPERM`）により開始できない。実ブラウザの描画・レイアウトは未確認であり、PRのCIにある `make check-browser` へ委譲し、未実行を成功扱いにしない。
- `make check` は親Runnerが実行する。API・DBを変更しないため、D1試験はこのタスクの対象外とする。比較元は分岐元のmain相当`1caff5a`。Backlog原文を含む実差分は実装88行、試験190行、文書・タスク記録60行、合計338行。画像失敗経路のブラウザ再現をE2E、固定URLの確認を単体で分担する同一責務の増加であり、300行を超えるが1PRで継続する。
