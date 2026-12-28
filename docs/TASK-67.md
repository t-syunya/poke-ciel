# TASK-67 手持ちと対面のHP表示を訂正・Undoに追従させる

## 目的と範囲

手持ち6枠・相手6枠の個体カードと実際の場のカードが、同じ対戦メンバーIDから名前・画像・HPを表示するようにする。選択切替、HPの手動訂正、Undo/Redoの後も両者の表示を一致させ、画像欠損時は名前を残す。保存、同期、計算、推定、API、DB、依存関係は変更しない。

## 実装

- `BattlePresentation.tsx` の `PokemonFrame` に任意の `hp` と `hpLabel` を追加し、`hpPresentation` の結果からHP文言とゲージを描画する。`BattlefieldPreview` も同じ部品を使い、既存の `自分の現在HP`・`相手の現在HP` を維持する。
- `BattleWorkspace.tsx` の手持ち6枠と相手6枠は、各メンバーIDに一致する `battle.latest.pokemon` の行を毎回参照する。手動訂正とUndo/Redoで `battle.latest` が変われば、カードと対面表示が同時に更新される。空枠はHPを表示しない。
- 個体カードのゲージには `自分の枠1の現在HP` や `相手の枠1の現在HP` のように一意な名前を付ける。
- `battlePresentationStyles.ts` で `.pokemon-frame` とHP行・ゲージを折り返し、狭幅でも横へあふれないようにする。
- 画像解決と名前解決はTASK-66の `pokemonName`・`pokemonImage` をそのまま使う。

## 検証

| 受入条件 | 根拠 |
|---|---|
| 手持ちと対面の名前・HP・画像が選択切替に追従する | `BattlePresentation.test.tsx` の画像参照試験で手持ち用アイコンと対面用アートワークを確認した。`BattleWorkspace.test.tsx` の選択切替試験で2個体の手持ちを用意して場に出す対象を切り替えた後も、個体カードと対面表示の名前・HPが一致し、対面表示が切替後のアートワークを参照することを確認した。 |
| 手動訂正とUndo/Redoに追従する | 同じ単体試験で正確HPを180から90へ訂正し、カードと対面表示がともに90/180となり、Undoで180/180、Redoで90/180へ戻ることを確認した。E2Eシナリオにもカードと対面表示のHP確認を追加した。 |
| 満タン・瀕死・不明・画像欠損を区別する | `BattlePresentation.test.tsx` で200/200、0/200、不明と画像未提供を確認した。`tests/e2e/battle-workspace.spec.ts` の対面切替では200/200、0/150、不明と画像404時の名前・プレースホルダーを確認する。 |
| 既存のHP表示契約を維持する | `node --run check:hp` が7件成功した。 |

### 実行結果

- 対象単体: `vitest run apps/web/src/BattlePresentation.test.tsx apps/web/src/BattleWorkspace.test.tsx --coverage.enabled=false` は2ファイル51件成功。
- 整形・型・ビルド: 変更したTypeScript 6ファイルの `biome check`、ルートと `apps/web` の型チェック、`node --run build`、`git diff --check` は成功。ビルドには既存の500kB超チャンク警告がある。
- Chromium: `playwright test --list` は `battle-workspace.spec.ts` の10件を認識した。ビルド後に関連2件を実行したが、プレビューサーバーが `listen EPERM: operation not permitted 127.0.0.1` で停止し、試験本体は未実行である。CIの `make check-browser` と親Runnerの標準検証に委ねる。
- 標準検証の `make check` は親Runnerが実行する。

差分は比較元 `5012a7d` に対して、実装50行、試験265行、文書66行（仕様・報告37行、Backlog29行）の合計381行。実装は既存部品の再利用で見積もりより少なく、試験は2個体の選択切替、満タン・瀕死・不明、画像欠損、訂正、Undo/Redoを実データで通す準備を含むため増えている。保存・同期・計算・APIの責務は追加していない。
