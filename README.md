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

`pnpm dev` の起動先で `/demo.html` を直接開く。合成データ専用の入口で、現段階では起動確認のみ行う。
通常画面のログインとオフライン準備は起動しない。初期化に失敗したらエラーを表示し、通常画面には切り替えない。
デモ専用のコードとデータは `apps/web/src/demo/` に置く。本番ビルドでの参照は禁止する。

### 開発用部品一覧

`pnpm dev` の起動先で `/components.html` を直接開く。開発用の合成データを使って、本体の共通部品を表示する。
通常画面からこのページへの導線は置かない。本番ビルドとPWAには含めない。
読み込みに失敗した場合は「部品一覧を開始できませんでした。」と表示し、通常画面には切り替えない。

calcとShowdown Champions Modの比較結果・対応範囲・再現手順は[P00-04](docs/P00-04.md)を参照。

Champions Battle Dataの実応答照合・統計の限界・利用条件・更新失敗試作は[P00-06](docs/P00-06.md)を参照。

ブラウザを含む全検証は `make check-browser`。CI の必須ジョブもこれを実行する。
公開前の `make check` はlint・型・ソケット不要の単体・マスター監査・buildを実行する。
[P00-09](docs/P00-09.md)のD1統合は `node --run test:d1` で別途実行し、
CIでも必須とする。Miniflareのローカル待受けが必要なため通常ホストで検証する。
