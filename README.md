# PokéCiel ― すべての対戦に、智慧を

ポケモンチャンピオンズの対戦中に、自分の構築と相手の候補を比較する日本語Webアプリ。シングル対戦から開発する。

## 開発を始める

[基本設計](docs/overview.md)と[決定事項](docs/DECISIONS.md)を読んでから、[Phase 00](docs/PHASE00.md)の依存表で着手できる検証を選ぶ。P00-01は開発環境の調査、P00-13は利用規約の確認で、それぞれ独立して進められる。実機のHP表示と外部データの取得条件は未検証。

- [要件と受入条件](docs/REQUIREMENTS.md)
- [構成とデータ設計](docs/architecture.md)
- [開発ロードマップ](docs/ROADMAP.md)
- [ゲーム・大会利用規約の確認記録](docs/game-tournament-terms.md)
- [Backlog.mdとPlaneの連携手順](docs/backlog.md)
- [初期化確認・Notion掲載先とID対応](docs/P00-02.md)
- [Runnerの運用手順](docs/automation.md)

開発基盤の構成・起動・検証手順と未完了事項は[P00-03](docs/P00-03.md)を参照。Node 24.11.1、pnpm 10.24.0、Git、Make、POSIX shellを使用する。依存導入後、`pnpm dev` で起動する。

### 開発用デモ

`pnpm dev` の起動先で `/demo.html` を直接開く。合成データ専用のページで、本体のカタログ形式に沿って日本語名・技・能力・タイプ相性を整合させたカタログと、双方が攻撃できる固定の対戦を使い、本体スキーマとカタログ参照で検証する。本体の `BattleWorkspace` に対戦の初期状態を渡して表示し、読み出しと保存はメモリ内のデモ記録で扱う。編集順序と競合拒否もメモリ内で処理し、閉じたストアは再利用しない。通常画面は従来どおりIndexedDBへ保存する。
デモの選出場面は6枠から3体を選出順に選び、解除後は順番を詰める。未選出・重複・4体目・相手未入力では開始できない。
カタログ版と対戦の版が一致しない場合や、カタログ・対戦の必須データが欠ける場合は明示的に失敗し、実API・実データへ切り替えない。
型推定用の合成観測は `tests/fixtures/inference.ts` で生成し、既存の観測・判明情報スキーマに適合した技とHPを使う。判明した技・特性と未観測の持ち物・現在HPを分離し、環境統計が欠損した場合は不明として扱う。固定の合成個体とIDだけを使い、実観測・ユーザー情報は使わない。
合成個体の画像には、本体の画像台帳と同じ固定URLを使う。手持ちはアイコンURL、対面はアートワークURLを使い、画像は同梱しない。未登録のフォルムや通信失敗時は `PokemonFrame` の既存フォールバックで名前と記号を表示し、旧画像を残さない。
デモの推定処理では、`apps/web/src/demo/inference.ts` から既存の本体推定Workerへ合成観測を渡し、環境統計を取得せず、実APIへ接続しない。推定根拠の画面表示は後続で扱う。
デモの対戦計算では、本体の `BattleCalculation` と計算Workerを共用し、双方の計算対象と技の切替後に与・被ダメージを再計算する。計算中と失敗時は結果を表示しない。
通常画面のログインとオフライン準備は起動しない。初期化に失敗したらエラーを表示し、通常画面には切り替えない。
デモ専用のコードとデータは `apps/web/src/demo/` に置く。旧モック520行は移植しない。本番ビルドでの参照は禁止する。

### 開発用部品一覧

`pnpm install` の後、`pnpm dev` を実行し、表示されたローカルURLの `/components.html` を開く。開発用の合成データを使って、本体の共通部品を表示する。
部品名と状態の一覧に、本体と同じスタイルの `button` の通常・無効と、`WorkspaceNavigation` の画面切り替えを表示する。
個体カード `PokemonFrame` は、満タン・残り1・瀕死・HP不明・長い名前・画像欠損の6状態を表示する。
`PartySelection` は空・選出途中・3体選出、`BattlefieldPreview` は交代後の対面を表示する。
`BattleDamageDisplay` は通常範囲・計算中・未対応・失敗・未検証警告の5状態を合成入力で表示する。
`BattleStateFields` は実際の状態・仮想条件・未観測の天候・壁・HPを本体の入力部品で比較する。
`BattleWorkspace` は読み取り専用とメモリ内保存の2状態を、計算対象を選択・保存対戦を再読込しても計算Workerを起動しない合成入力で表示する。
`OpponentInference` は判明情報・未観測・推定中・候補あり・候補なしを合成入力で表示する。
例を追加するときは、`apps/web/src/components/examples/` の独立ファイルに `ComponentExample` を定義し、`examples/index.ts` の `componentExamples` に登録する。登録順と状態名の期待値を `ComponentCatalog.test.tsx` と `tests/e2e/component-catalog.spec.ts` に合わせて更新し、合成入力と本体の固定画像URLだけを使う。
通常画面からこのページへの導線は置かない。本番ビルドとPWAには含めない。
読み込みに失敗した場合は「部品一覧を開始できませんでした。」と表示し、通常画面には切り替えない。
全例の1440px・390px表示、キーボード操作、長文の折り返し、横溢れは `make check-browser` の Chromium 試験で確認する。

calcとShowdown Champions Modの比較結果・対応範囲・再現手順は[P00-04](docs/P00-04.md)を参照。

Champions Battle Dataの実応答照合・統計の限界・利用条件・更新失敗試作は[P00-06](docs/P00-06.md)を参照。

ブラウザを含む全検証は `make check-browser`。CI の必須ジョブもこれを実行する。
公開前の `make check` はlint・型・ソケット不要の単体・マスター監査・buildを実行する。
[P00-09](docs/P00-09.md)のD1統合は `node --run test:d1` で別途実行し、
CIでも必須とする。Miniflareのローカル待受けが必要なため通常ホストで検証する。

### 作業記録の検証範囲

PRで `docs/TASK-番号.md` と `backlog/tasks/task-番号 - 件名.md` の追加・編集だけなら、必須の check では差分と make check を確認し、D1・ブラウザ試験と画像収集を省きます。直下の `tests/e2e/*.spec.ts` を含む場合はブラウザ試験も実行します。その他の変更、削除、比較不能時、main とマージキューでは全件実行します。画像が必要な作業では実際にブラウザ試験を実行した結果を参照してください。

手元の make check は、Looperの公開前レビューで直前に合格したツリーから作業記録だけを更新した場合に限り、必須文書と差分の再確認に絞ります。
