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

現段階で実行できるローカル検証は `make check`。Git、Make、POSIX shellを使用する。アプリの起動、型検査、ブラウザテストの整備はP00-03で扱う。
