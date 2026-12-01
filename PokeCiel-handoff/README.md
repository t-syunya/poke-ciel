# PokéCiel 開発引き継ぎパッケージ
**PokéCiel ― すべての対戦に、智慧を**

基本設計v1.0 / 2026-12-01。12ステップの会話で確定した事項を統合した開発入力。実装済みのコードではない。

| ファイル | 役割 |
|---|---|
| DESIGN.md | 12ステップ統合仕様 |
| REQUIREMENTS.md | 機能・非機能・受入条件 |
| ARCHITECTURE.md | 構造、DB、計算、同期、保持、インフラ |
| DECISIONS.md | ADR素材、旧案の撤回、未確定事項 |
| ROADMAP.md | Module・依存・リリース |
| PHASE00.md | 詳細技術検証タスク |
| BOOTSTRAP.md | 現行テンプレートを使う初期化手順 |
| CODEX_PROMPT.md | Codexに貼り付ける指示 |

## 使用方法
ZIPを展開し、Codex Desktopで既存プロジェクトテンプレートを扱える作業環境の新規スレッドを開く。展開ディレクトリをCodexに参照させ、CODEX_PROMPT.mdを送る。既存のrepoを上書きしない。テンプレートやRunnerの実物は本パッケージでは未検証のためCodexが最初に確認する。

確定事項はDESIGNとDECISIONS、実装候補・数値目標はREQUIREMENTS/ARCHITECTUREを参照。最新決定優先。具体DDL/API、ライブラリバージョン、外部データ利用条件、実機精度、費用、既存連携の可否はPhase00で確認。GitHub/Plane/Notion/Cloudflareへの実際の変更は本パッケージでは行っていない。
