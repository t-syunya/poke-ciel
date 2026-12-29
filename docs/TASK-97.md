# TASK-97 統合確認: 個体登録のレギュレーション検査を自動化する

## 目的と範囲

個体登録・編集のレギュレーション候補と自動検査について、分割実装を現在の
`origin/main`（`8046b8c`）で統合確認する。対象HEADも `8046b8c` で、
`origin/main` と一致している。子タスクの実装を再実行せず、関連する受入条件、
呼び出し経路、仕様、試験、検証結果だけを照合する。

公開API、DBスキーマ、認証、同期形式、保存形式、計算処理、依存関係は変更しない。

## 着手条件と統合対象

- PCIEL-35 は、`docs/TASK-74.md` が TASK-43 `576e3ef`、TASK-52 `08cc9f3`、
  TASK-72 `e59b793` の3コミットを対応づけている。3件とも対象HEADの祖先で、同記録は
  main反映済みとしているが、Plane上の完了状態は未確認としている。
- PCIEL-61 は、Backlogの TASK-80 とコミット `dc5f1be` が PCIEL-61 として一致する。
  コミットは対象HEADの祖先である。Plane上の完了状態はローカル資料で未確認である。
- PCIEL-62〜64 は、TASK-87、TASK-91、TASK-95 が先行条件として言及するだけで、
  これらを実装または完了させた子タスクとPRをローカル資料から一意に確定できない。
  対応関係、完了状態、全変更のmain反映は未確認とする。
- PCIEL-65 は、Backlogの TASK-95 が先行作業と位置づけ、対応コミット `4a8e067` は
  対象HEADの祖先である。TASK-96 `8046b8c` も祖先だが、TASK-96 の記録は
  PCIEL-36 の分割5/5であり、PCIEL-65 全体の完了・main反映とは確定できない。
- TASK-57 `9fbf45a`、TASK-80 `dc5f1be`、TASK-86 `ce55f51`、TASK-87 `acd0427`、
  TASK-89 `77d4768`、TASK-91 `27664b0`、TASK-93 `d13aa5c` は対象HEADの祖先である。
  ただし、これらと PCIEL-61〜65 の全対応、および親子全PRの反映完了は上記の理由で
  未確認である。未確認の対応を推定で補わない。
- Backlog の状態はPlaneの完了状態を示さないため、完了状態の根拠には使わない。

したがって、PCIEL-62〜64 と PCIEL-65 の完了・反映条件をローカル資料で確認できず、
「全子PR反映後に関連条件を照合する」着手条件は未確認である。本記録では統合確認を
完了と判定しない。

## 受入条件の照合

### 現行契約と旧記述の関係

タスク本文の全体要件には「指定時の違反で保存を止める」とあるが、分割後の
`TASK-93` は PCIEL-169 の本人決定として「指定ルール違反は警告し、保存・同期を
許可する」と明記し、`docs/M04.md` も同じ契約に更新済みである。本統合確認は、
後続の明示決定を現行契約として照合し、旧記述を未解消の不一致とは扱わない。

### ルール任意、候補絞り込み、自動検査

- `ruleSpeciesScope` はルールIDが未定義、空欄、`未選択` のとき `unrestricted` とし、
  特性・技・持ち物の候補をカタログ全域へ戻す。特性は種族・フォルムの候補を先頭に
  置きつつ、残りの候補も保持する。技は全件を選択できるが、`moveChoicesForIndividual`
  が `catalog.moves` をそのまま返すため、種族・フォルムの習得技を先に提示しない。
  既存fixtureの alpha は習得技が `tackle`、`outsidemove` で、カタログ順では非習得技の
  `bodyslam` が `outsidemove` より先になる。試験もこの順序を期待している。指定時は
  ルール対象種族、フォルムの習得技、許可持ち物、フォルム必須持ち物で絞り、
  候補外へのフォールバックをしない。
- 未指定時に全件を自由選択できることと、習得技を先に提示することを別条件として
  照合する。後者を撤回した明示的な決定はローカル資料にないため、受入条件は未達と
  記録する。子タスクの実装はこの証跡PRで変更しない。
- 入力変更時は `CollectionManager` の effect が指定ルールで再検査し、
  `individualViolationFields` の対応付けで該当入力の近くに理由を表示する。
  個体専用の検査欄・検査ボタン・検査結果欄は表示せず、`CollectionReview` は
  パーティ操作だけに使う。未知の理由は入力へ割り当てない。
- 保存時は `individualSaveReview` が指定ルールを再検査し、`savedMessage` が
  `illegal` の違反警告、`unsupported` の確認不能警告、端末保存版の利用を区別して
  保存結果へ表示する。形式不正と努力値配分の必須検査は保存前に拒否し、入力を保持する。
- 種族・フォルムやルールの変更で候補を再計算し、選択済みの値は黙って置換しない。
  習得技やルールデータが欠ける場合は理由を表示し、全技候補へフォールバックしない。
  カタログ取得失敗時は既存のID手入力経路を維持し、全候補の選択肢を表示しない。

### 保存形式と対戦開始

- 個体の永続形式は `individualSchema` のままで、ルール欄は個体へ保存しない。
  候補・検査・警告の追加で既存データ形式は変わっていない。
- 対戦開始は `BattleWorkspace` の明示操作から `checkBattleStart` を呼び、
  `battle.versions.rulesetId` の固定ルールで `checkTeam` を再実行する。
  `legal` だけを許可し、対戦側のルールが未指定で `unrestricted` になる場合も
  開始可能とする。`illegal` と `unsupported` は選出・入力を保持して拒否する。
  保存済み対戦の復元自体には開始判定を課さない。復元した準備中対戦でも、明示的な
  対戦開始操作時には再検査する。この TASK-96 の契約に合わせ、`docs/M04.md` の
  旧記述を更新した。

## 検証結果

- 必須ローカル検証: `TMPDIR="$PWD/.cache/task97-tmp" make check` は終了コード0で成功した。
  Biome 335ファイル、型チェック、Vitest 64ファイル831件、各Node検証、本番ビルドを
  含む。ビルドには既存の500 kB超チャンク警告がある。
- 関連単体・画面試験: `TMPDIR="$PWD/.cache/task97-tmp" node_modules/.bin/vitest run
  apps/web/src/CollectionManager.review.test.tsx apps/web/src/CollectionManager.test.tsx
  apps/web/src/collectionReview.test.ts apps/web/src/CatalogChoice.test.tsx
  apps/web/src/NatureChoice.test.tsx apps/web/src/battlePreparation.test.ts
  apps/web/src/BattleWorkspace.test.tsx tests/battle-stats.test.ts --coverage.enabled=false`
  は8ファイル154件成功。候補の更新・保持、未指定時の自由選択、指定時の違反理由、
  入力検査キャッシュ、検査関数の判定、形式・配分検査、開始時再検査を確認した。
  この集合は、個体保存ボタンから `individualSaveReview` を再実行する接続や、保存失敗
  時の入力保持・再試行を実操作では確認していない。同接続は
  `apps/web/src/CollectionManager.tsx:1446-1477`、`:1510-1535` のコード照合で確認し、
  実操作の回帰は `tests/e2e/collection-manager.spec.ts:2580`、`:2649` のシナリオに
  ある。ただしChromiumで未実行のため、保存操作からの再検査、失敗時の保持、再試行は
  PRのCI確認待ちとする。
- ドメイン・カタログ判定: `TMPDIR="$PWD/.cache/task97-tmp"
  node --experimental-strip-types --test scripts/domain/battle.test.mjs` は4件成功。
  `TMPDIR="$PWD/.cache/task97-tmp" node --test scripts/master/catalog.test.mjs` は29件成功。
- Chromium一覧: `TMPDIR="$PWD/.cache/task97-tmp" node_modules/.bin/playwright test
  tests/e2e/collection-manager.spec.ts tests/e2e/battle-workspace.spec.ts
  --project=chromium --list` は51件を認識した。個体の自動再検査、未指定時の自由選択、
  指定ルールの候補、開始時拒否と選出保持のシナリオを含む。
- Chromium実行: 関連シナリオを実行したが、プレビューサーバーが
  `listen EPERM: operation not permitted 127.0.0.1` で起動できず、試験本体は実行されなかった。
  実ブラウザ操作はPRのCIにある `make check-browser` へ委譲し、未実行を成功扱いしない。
- D1: API・DB・スキーマを変更しないため本タスクの個別対象外とする。PR CIの
  `node --run test:d1` は未確認とする。

## 変更範囲

本タスクの成果物はこの統合確認記録と、TASK-96 の現行契約に合わせた
`docs/M04.md` の開始判定記述の2ファイルである。これにBacklogのTASK-97記録1ファイルを
加える。比較元 `8046b8c` からのPR全体は文書3ファイル、追加154行・削除3行
（合算157行）である。内訳は統合確認の成果物2ファイルが追加125行・削除3行、
Backlog記録が追加29行・削除0行である。実装、試験、スキーマ、公開API、依存関係は
変更しない。
